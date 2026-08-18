// scripts/agents/codex/logging.mjs
//
// Logging helpers — everything operational goes to stderr, never to stdout.
// They depend on args.debug/args.progress for THIS invocation (one process =
// one subcommand), so it is safe to keep this state at module level.
//
// Shared mutable runtime state
// -----------------------------------------------------------------------
// `args`, `streamStartTime`, and `rl` are read and/or written from several
// modules (cli.mjs / codex-event-stream.mjs / commands.mjs /
// codex-client.mjs). To preserve the original module-level-mutable-state
// pattern without a broad context-passing refactor, they live here as either
// a mutable object (`args`, mutated in place via `setArgs`) or an ESM live
// binding with a setter (`streamStartTime`, `rl`) — importers see up-to-date
// values because ES module named imports are live references back to this
// module's bindings.

export const args = {};

export function setArgs(parsed) {
  Object.assign(args, parsed);
}

// Moment when the current turn (thread/start or thread/resume + turn/start)
// began; base for the `[+Ns]` in each progress line. Reset on every call to
// runOneTurn() (each `send` spawns its own ephemeral codex app-server
// process for its one turn), because what matters is "how long has THIS
// turn been alive", not the process.
export let streamStartTime = null;

export function setStreamStartTime(value) {
  streamStartTime = value;
}

// readline interface used by askUserViaStdin (codex-event-stream.mjs) to
// prompt the user for real questions (--on-question ask). Created lazily on
// first use; referenced elsewhere (e.g. commands.mjs) to close it on exit.
export let rl = null;

export function setRl(instance) {
  rl = instance;
}

export function log(...parts) {
  process.stderr.write(`[codex] ${parts.join(' ')}\n`);
}

export function debugLog(...parts) {
  if (args.debug) {
    process.stderr.write(`[codex:debug] ${parts.join(' ')}\n`);
  }
}

export function errorLog(context, error) {
  const message =
    error instanceof Error ? error.stack || error.message : String(error);
  process.stderr.write(`[codex:error] ${context}: ${message}\n`);
}

export function elapsedSeconds() {
  if (streamStartTime === null) return 0;
  return Math.max(0, Math.floor((Date.now() - streamStartTime) / 1000));
}

// --progress + --debug combined design decision: when --debug is on, the raw
// JSON of EVERY incoming JSON-RPC message is already dumped in full (see
// `debugLog` inside consumeMessages), so a short progress line that only
// describes "which message arrived" would be duplicate noise of the same
// data — it gets skipped. Lines that describe an ACTION taken by this script
// (e.g. which concrete decision was sent for an approval request), on the
// other hand, are NOT in that raw incoming-message dump — they are a
// decision made by us, not API data — so those are marked `always: true` and
// still print with --debug. With --no-progress neither kind is printed.
export function progressLog(message, { always = false } = {}) {
  if (!args.progress) return;
  if (args.debug && !always) return;
  process.stderr.write(`[+${elapsedSeconds()}s] ${message}\n`);
}
