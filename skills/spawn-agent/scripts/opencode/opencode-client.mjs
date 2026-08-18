// scripts/agents/opencode/opencode-client.mjs
//
// HTTP client helpers for the `opencode serve` API: spawning the server
// process, creating sessions, and sending prompts/permission responses.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { log, debugLog, errorLog } from './logging.mjs';

// ---------------------------------------------------------------------------
// 1. Start `opencode serve` (inline for `run`, detached for `start`)
// ---------------------------------------------------------------------------

export async function waitForServerReady(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/doc`);
      if (res.ok) return true;
    } catch {
      // server isn't accepting connections yet, keep waiting.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// `run` mode: child process TIED to this Node process (stdio piped, only
// shown via stderr with --debug). When this script exits or receives a
// signal, the child is killed explicitly (see cleanup() in cmdRun).
export function spawnInlineServer({ bin, port, dir }) {
  log(`starting "${bin} serve" at http://127.0.0.1:${port} (cwd=${dir})...`);
  const child = spawn(
    bin,
    ['serve', '--port', String(port), '--hostname', '127.0.0.1'],
    {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  child.on('error', (error) => {
    errorLog(`could not launch binary "${bin}"`, error);
  });

  child.stdout?.on('data', (chunk) => {
    debugLog(`[opencode serve stdout] ${chunk.toString().trimEnd()}`);
  });
  child.stderr?.on('data', (chunk) => {
    debugLog(`[opencode serve stderr] ${chunk.toString().trimEnd()}`);
  });

  return child;
}

// `start` mode: DETACHED child process (`detached: true` + `unref()`) that
// stays alive after this Node process exits. stdout/stderr of the
// `opencode serve` process is redirected to a log file (never to this
// script's own console) so failed startups can be debugged without
// polluting anything. The fd is opened in 'a' (append) mode and closed in
// the parent process right after spawning: on POSIX the child already
// received its own duplicated descriptor at spawn time, so closing the
// parent's copy doesn't affect the child and avoids leaving the fd open
// unnecessarily in this process.
export function spawnDetachedServer({ bin, port, dir, logFilePath }) {
  const fd = fs.openSync(logFilePath, 'a');
  let child;
  try {
    child = spawn(
      bin,
      ['serve', '--port', String(port), '--hostname', '127.0.0.1'],
      {
        cwd: dir,
        stdio: ['ignore', fd, fd],
        detached: true,
      },
    );
  } finally {
    fs.closeSync(fd);
  }
  child.unref();
  return child;
}

// ---------------------------------------------------------------------------
// 2. Create a session
// ---------------------------------------------------------------------------

export async function createSession(baseUrl) {
  const res = await fetch(`${baseUrl}/session`, { method: 'POST' });
  if (!res.ok) {
    const body = await res.text().catch(() => '<could not read body>');
    throw new Error(`POST /session returned ${res.status}: ${body}`);
  }
  const data = await res.json();
  debugLog('POST /session response:', JSON.stringify(data));
  const id = data?.id ?? data?.sessionID ?? data?.session?.id;
  if (!id) {
    throw new Error(
      `POST /session did not return a recognizable id. Raw response: ${JSON.stringify(data)}`,
    );
  }
  return id;
}

export async function fetchSessionInfo(baseUrl, sessionId) {
  const res = await fetch(`${baseUrl}/session/${sessionId}`);
  if (!res.ok) {
    const body = await res.text().catch(() => '<could not read body>');
    throw new Error(
      `GET /session/${sessionId} returned ${res.status}: ${body}`,
    );
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// 3. Send a prompt (turn)
// ---------------------------------------------------------------------------
//
// Design decision: we use `prompt_async` (POST /session/:id/prompt_async)
// instead of the synchronous variant `POST /session/:id/message`. Reason:
// the synchronous endpoint would block this script until the full response
// is ready, giving us no opportunity to read and respond to pending
// permission events that may arrive mid-execution via the SSE stream. With
// the async variant the server responds 204 immediately and all content
// (text, tool calls, permissions) gets processed in parallel by listening on
// GET /event.
export async function sendPromptAsync(
  baseUrl,
  sessionId,
  providerID,
  modelID,
  promptText,
) {
  const body = {
    providerID,
    modelID,
    parts: [{ type: 'text', text: promptText }],
  };
  debugLog('POST prompt_async body:', JSON.stringify(body));
  const res = await fetch(`${baseUrl}/session/${sessionId}/prompt_async`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => '<could not read body>');
    throw new Error(
      `POST /session/${sessionId}/prompt_async returned ${res.status}: ${text}`,
    );
  }
  debugLog('prompt_async accepted, status', String(res.status));
}

// ---------------------------------------------------------------------------
// 4. Respond to a pending permission
// ---------------------------------------------------------------------------
//
// NOTE: the exact enum for `response` is not confirmed in the public
// documentation consulted. We try "once" first (a one-off approval, not
// permanent) as the most conservative value. If the real server uses a
// different enum (e.g. "allow"/"deny" or "always"/"reject"), this POST will
// fail or be ignored — check the raw response with --debug and adjust here.
export async function respondToPermission(
  baseUrl,
  sessionId,
  permissionId,
  response,
) {
  const url = `${baseUrl}/session/${sessionId}/permissions/${permissionId}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ response }),
    });
    debugLog(`POST ${url} -> ${res.status}`);
    if (!res.ok) {
      const text = await res.text().catch(() => '<could not read body>');
      log(
        `WARNING: permission response "${response}" for ${permissionId} returned ${res.status}: ${text}. ` +
          'The "response" enum is not confirmed; check with --debug.',
      );
    }
  } catch (error) {
    errorLog(`failed responding to permission ${permissionId}`, error);
  }
}
