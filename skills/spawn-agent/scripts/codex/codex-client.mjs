// scripts/agents/codex/codex-client.mjs
//
// JSON-RPC client helpers for `codex app-server`: spawning the process,
// framing (send/receive), and the handful of request methods this harness
// actually calls (initialize, thread/start, thread/resume, thread/archive,
// turn/start). See README.md § 5 for what is confirmed vs. not.
//
// Transport (CONFIRMED against a real `codex` 0.147.0 binary): plain
// newline-delimited JSON over the child process's stdio — one JSON object
// per line, no `Content-Length` header framing (unlike LSP). There is no
// `"jsonrpc":"2.0"` field on the wire either; requests/responses/
// notifications match { id?, method?, params? } / { id, result } /
// { id, error } — see JSONRPCMessage in the app-server's own generated
// schema (`codex app-server generate-json-schema`).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { debugLog, errorLog, log } from './logging.mjs';

// ---------------------------------------------------------------------------
// 1. Spawn `codex app-server`
// ---------------------------------------------------------------------------
//
// Unlike opencode's HTTP server, `codex app-server` over stdio cannot be
// "reconnected to" from a later, separate process invocation — there is no
// persistent-across-invocations server mode here (README.md § 5 documents
// what was tried and why it wasn't used). Every subcommand in this harness
// therefore spawns its OWN ephemeral `codex app-server` child, tied to this
// Node process's lifetime, and kills it when done. What persists across
// invocations instead is codex's own on-disk thread/session history,
// resumed via `thread/resume` (CONFIRMED, see README.md § 5).

export function spawnCodexAppServer({ bin, cwd, logFilePath }) {
  const stdio = ['pipe', 'pipe', 'pipe'];
  let logFd = null;
  if (logFilePath) {
    logFd = fs.openSync(logFilePath, 'a');
  }
  const child = spawn(bin, ['app-server'], {
    cwd,
    stdio,
  });
  child.on('error', (error) => {
    errorLog(`could not launch binary "${bin}"`, error);
  });
  child.stderr?.on('data', (chunk) => {
    const text = chunk.toString();
    debugLog(`[codex app-server stderr] ${text.trimEnd()}`);
    if (logFd !== null) fs.writeSync(logFd, chunk);
  });
  child.on('exit', () => {
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {
        // already closed.
      }
    }
  });
  return child;
}

// ---------------------------------------------------------------------------
// 2. JSON-RPC connection: request/response correlation + a mutable handler
//    for everything that ISN'T a response to a call() we issued —
//    notifications (no `id`) and server-initiated requests (`id` + `method`,
//    e.g. approval prompts) alike. `setHandler` exists because the handler
//    naturally depends on state (threadId, the turn in flight) that isn't
//    known yet at spawn time; each subcommand builds it after thread/start
//    or thread/resume via codex-event-stream.mjs's makeMessageHandler().
// ---------------------------------------------------------------------------

export function makeConnection(child) {
  const pending = new Map();
  let nextId = 1;
  let handler = () => {};

  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      debugLog('non-JSON line on codex app-server stdout, ignored:', line);
      return;
    }
    debugLog('<-', JSON.stringify(msg));
    if (
      msg.id !== undefined &&
      (msg.result !== undefined || msg.error !== undefined) &&
      pending.has(msg.id)
    ) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        reject(
          new Error(
            `${msg.error.message ?? 'unknown error'} (code ${msg.error.code ?? '?'})`,
          ),
        );
      } else {
        resolve(msg.result);
      }
      return;
    }
    try {
      handler(msg);
    } catch (error) {
      errorLog('error in message handler', error);
    }
  });

  function call(method, params) {
    const id = nextId++;
    const line = JSON.stringify({ id, method, params });
    debugLog('->', line);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${line}\n`, (error) => {
        if (error) {
          pending.delete(id);
          reject(error);
        }
      });
    });
  }

  // Reply to a server-initiated REQUEST (approval prompts, user-input
  // prompts): echoes back whatever `id` the server sent, verbatim — the
  // server's own request-id counter is a separate namespace from our
  // `call()` ids above (CONFIRMED: the server's first request in testing
  // arrived with `id: 0`, colliding with nothing because we track it
  // independently).
  function respond(id, result) {
    const line = JSON.stringify({ id, result });
    debugLog('-> (respond)', line);
    child.stdin.write(`${line}\n`);
  }

  function respondError(id, code, message) {
    const line = JSON.stringify({ id, error: { code, message } });
    debugLog('-> (respondError)', line);
    child.stdin.write(`${line}\n`);
  }

  function setHandler(fn) {
    handler = fn;
  }

  return { call, respond, respondError, setHandler };
}

// ---------------------------------------------------------------------------
// 3. Handshake + thread lifecycle calls
// ---------------------------------------------------------------------------

export async function initialize(conn) {
  return conn.call('initialize', {
    clientInfo: { name: 'klonay-codex-agent', version: '0.1.0' },
  });
}

export async function threadStart(conn, { cwd, sandbox, approvalPolicy, model }) {
  const params = { cwd };
  if (sandbox) params.sandbox = sandbox;
  if (approvalPolicy) params.approvalPolicy = approvalPolicy;
  if (model) params.model = model;
  const result = await conn.call('thread/start', params);
  const threadId = result?.thread?.id;
  if (!threadId) {
    throw new Error(
      `thread/start did not return a recognizable thread id. Raw response: ${JSON.stringify(result)}`,
    );
  }
  return { threadId, thread: result.thread };
}

// CONFIRMED (see README.md § 5): resuming from a FRESH, otherwise-unrelated
// `codex app-server` process restores the full turn history from the
// on-disk rollout file, and the model retains conversational memory across
// the two processes.
export async function threadResume(conn, threadId) {
  const result = await conn.call('thread/resume', { threadId });
  const thread = result?.thread;
  if (!thread) {
    throw new Error(
      `thread/resume did not return a recognizable thread. Raw response: ${JSON.stringify(result)}`,
    );
  }
  return thread;
}

// Best-effort cleanup on `stop`; not required for correctness (there is no
// live process tied to the thread to begin with), so callers should treat
// failures here as non-fatal.
export async function threadArchive(conn, threadId) {
  return conn.call('thread/archive', { threadId });
}

export async function turnStart(conn, { threadId, promptText }) {
  const result = await conn.call('turn/start', {
    threadId,
    input: [{ type: 'text', text: promptText }],
  });
  const turn = result?.turn;
  if (!turn?.id) {
    throw new Error(
      `turn/start did not return a recognizable turn id. Raw response: ${JSON.stringify(result)}`,
    );
  }
  return turn;
}

// ---------------------------------------------------------------------------
// 4. Graceful shutdown of the ephemeral child process
// ---------------------------------------------------------------------------

export async function killChild(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const forceKillTimer = setTimeout(() => {
      if (child.exitCode === null) {
        log('codex app-server did not terminate in time, forcing SIGKILL');
        try {
          child.kill('SIGKILL');
        } catch (error) {
          errorLog('failed sending SIGKILL', error);
        }
      }
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(forceKillTimer);
      resolve();
    });
  });
}
