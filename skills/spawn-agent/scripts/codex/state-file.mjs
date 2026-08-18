// scripts/agents/codex/state-file.mjs
//
// State file for persistent sessions (start/send/status/stop).
//
// Structural difference from opencode's state-file.mjs: opencode keeps a
// detached `opencode serve` process alive between invocations, so its state
// file tracks a `pid`/`port` to reconnect to. `codex app-server` has no
// long-lived server mode reachable across separate process invocations (see
// README.md § 5) — every subcommand here spawns its own ephemeral
// `codex app-server` child over stdio and lets it exit when the turn is
// done. What actually persists a "session" across invocations is codex's own
// on-disk thread history (`~/.codex/sessions/.../rollout-*.jsonl`),
// resumable by `threadId` via `thread/resume`. So this state file tracks
// `threadId` (plus the settings needed to reproduce the same thread/turn
// context) instead of a pid/port — there is no `isPidAlive` here because
// there is no process whose liveness would be meaningful to check.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorLog } from './logging.mjs';

export const STATE_DIR = path.join(os.tmpdir(), 'codex-state');

export function ensureStateDir() {
  if (!fs.existsSync(STATE_DIR)) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
  }
  return STATE_DIR;
}

export function statePathFor(name) {
  return path.join(STATE_DIR, `${name}.json`);
}

export function logPathFor(name) {
  return path.join(STATE_DIR, `${name}.log`);
}

export function readState(name) {
  const p = statePathFor(name);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (error) {
    errorLog(`state file ${p} is corrupt`, error);
    return null;
  }
}

export function writeState(name, data) {
  ensureStateDir();
  fs.writeFileSync(statePathFor(name), JSON.stringify(data, null, 2));
}

export function deleteState(name) {
  try {
    fs.unlinkSync(statePathFor(name));
  } catch {
    // it already didn't exist, nothing to do.
  }
}
