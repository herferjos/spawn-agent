// scripts/agents/claude-code/logging.mjs
//
// Shared logging utilities for the claude-code harness.
// Keeps stdout clean for machine-readable output (JSON, session IDs),
// routes all human-readable logs to stderr.

export const args = {
  help: false,
  session: null,
  cwd: process.cwd(),
  cwdProvided: false,
  model: null,
  effort: null,
  permissionMode: null,
  allowedTools: null,
  outputFormat: 'text',
  maxTurns: null,
  appendSystemPrompt: null,
  bare: false,
  prompt: null,
  agent: null,
  resume: false,
  stdin: false,
};

export function setArgs(parsed) {
  Object.assign(args, parsed);
}

const LEVELS = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

let currentLevel = LEVELS.info;

export function setLogLevel(level) {
  currentLevel = LEVELS[level] ?? LEVELS.info;
}

function log(level, ...msg) {
  if (LEVELS[level] >= currentLevel) {
    const prefix =
      level === 'error' ? 'ERROR: ' : level === 'warn' ? 'WARN: ' : '';
    process.stderr.write(`${prefix}${msg.map(String).join(' ')}\n`);
  }
}

export const debugLog = (...msg) => log('debug', ...msg);
export const infoLog = (...msg) => log('info', ...msg);
export const warnLog = (...msg) => log('warn', ...msg);
export const errorLog = (...msg) => log('error', ...msg);

// Write machine-readable output to stdout (for piping, JSON, session IDs)
export function writeOutput(data) {
  process.stdout.write(`${data}\n`);
}

export function writeJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}
