// scripts/agents/opencode/state-file.mjs
//
// State file for persistent sessions (start/send/status/stop).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorLog } from './logging.mjs';

export const STATE_DIR = path.join(os.tmpdir(), 'opencode-state');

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

export function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
