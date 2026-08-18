// scripts/agents/codex/commands.mjs
//
// The 5 subcommand implementations: run, start, send, status, stop.
//
// Structural note (see README.md § 5 for the full rationale): unlike
// opencode's `start` (spawns a DETACHED `opencode serve` that outlives this
// process), `codex app-server` has no confirmed way to be reconnected to
// from a separate later process invocation. So EVERY subcommand that talks
// to codex here spawns its own ephemeral, non-detached `codex app-server`
// child, tied to this Node process, and kills it before exiting. `start`
// itself spawns nothing — a thread only becomes durable/resumable after its
// first COMPLETED turn (CONFIRMED), so it just records the settings needed
// to create the thread later; the actual `thread/start` call happens lazily
// on the first `send`. Every `send` after that uses a fresh ephemeral
// process, resuming the same thread by id (`thread/resume`, CONFIRMED to
// restore full conversational memory from a completely separate process).
// There is no `pid`/`port` to report or check liveness of — the state file
// just maps `--name` to a `threadId` (possibly still `null`) plus the
// settings needed to create/resume the thread.

import { args, log, debugLog, errorLog, rl } from './logging.mjs';
import {
  usageExit,
  validateSandboxOrExit,
  validateApprovalPolicyOrExit,
  validateOnApprovalOrExit,
  validateOnQuestionOrExit,
} from './cli.mjs';
import {
  statePathFor,
  readState,
  writeState,
  deleteState,
} from './state-file.mjs';
import {
  spawnCodexAppServer,
  makeConnection,
  initialize,
  threadStart,
  threadResume,
  threadArchive,
  killChild,
} from './codex-client.mjs';
import { runOneTurn } from './codex-event-stream.mjs';

function validateCommonFlagsOrExit() {
  validateSandboxOrExit(args.sandbox);
  validateApprovalPolicyOrExit(args.approvalPolicy);
  validateOnApprovalOrExit(args.onApproval);
  validateOnQuestionOrExit(args.onQuestion);
}

// ---------------------------------------------------------------------------
// Subcommand: run (one-shot — spawn, thread/start, one turn, kill, exit)
// ---------------------------------------------------------------------------

export async function cmdRun() {
  const missing = [];
  if (!args.dir) missing.push('--dir');
  if (!args.prompt) missing.push('--prompt (or positional argument)');
  if (missing.length > 0) usageExit('run', missing);
  validateCommonFlagsOrExit();

  let child = null;
  let cleanedUp = false;

  async function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    await killChild(child);
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      log(`received signal ${signal}, cleaning up...`);
      errorLog('exiting with error', `terminated by signal ${signal}`);
      await cleanup();
      process.exit(1);
    });
  }
  process.on('uncaughtException', async (error) => {
    errorLog('uncaught exception', error);
    await cleanup();
    process.exit(1);
  });
  process.on('unhandledRejection', async (error) => {
    errorLog('unhandled promise rejection', error);
    await cleanup();
    process.exit(1);
  });

  try {
    log(`starting "${args.bin} app-server" (cwd=${args.dir})...`);
    child = spawnCodexAppServer({ bin: args.bin, cwd: args.dir });
    const conn = makeConnection(child);

    const initResult = await initialize(conn);
    debugLog('initialize result:', JSON.stringify(initResult));
    log('codex app-server ready');

    const { threadId } = await threadStart(conn, {
      cwd: args.dir,
      sandbox: args.sandbox,
      approvalPolicy: args.approvalPolicy,
      model: args.model,
    });
    log(`thread created: ${threadId}`);

    const finalText = await runOneTurn({
      conn,
      threadId,
      promptText: args.prompt,
      timeoutSec: args.timeout,
      auto: args.auto,
      onApproval: args.onApproval,
      onQuestion: args.onQuestion,
    });

    // Only stdout write for the whole subcommand: the final response.
    process.stdout.write(`${finalText}\n`);

    if (rl) rl.close();
    await cleanup();
    process.exit(0);
  } catch (error) {
    errorLog('fatal failure', error);
    await cleanup();
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Subcommand: start (creates a thread, records its id; no live process)
// ---------------------------------------------------------------------------

export async function cmdStart() {
  const missing = [];
  if (!args.name) missing.push('--name');
  if (!args.dir) missing.push('--dir');
  if (missing.length > 0) usageExit('start', missing);
  validateCommonFlagsOrExit();

  const existing = readState(args.name);
  if (existing) {
    process.stderr.write(
      `Error: a session "${args.name}" already exists (threadId ${existing.threadId}). ` +
        `Use "stop --name ${args.name}" first, or choose a different --name.\n`,
    );
    process.exit(1);
  }

  // CONFIRMED (see README.md § 5): a codex thread only becomes durable
  // (resumable by a later, separate process via `thread/resume`) once it
  // has at least one COMPLETED turn — `thread/start` alone does not write a
  // rollout file to disk. So `start` here does NOT call `thread/start` at
  // all: it just validates arguments and records the settings needed to
  // create the thread later. The actual `thread/start` call (and the
  // threadId it returns) happens lazily on the FIRST `send`, which then
  // persists that threadId back into the state file for every subsequent
  // `send` to `thread/resume`. This is a deliberate, honest adaptation to
  // codex's real persistence behavior, not a corner cut — no process is
  // spawned here at all.
  writeState(args.name, {
    name: args.name,
    threadId: null,
    dir: args.dir,
    bin: args.bin,
    sandbox: args.sandbox,
    approvalPolicy: args.approvalPolicy,
    model: args.model,
    createdAt: new Date().toISOString(),
  });

  log(
    `session "${args.name}" registered (dir=${args.dir}); the codex thread itself will be created on the first "send" (see README.md § 5).`,
  );
  // Only stdout write: startup confirmation JSON line, operational
  // information rather than "an assistant's response" — same rationale as
  // opencode's `start` (see its README.md § 4). `threadId` is null here on
  // purpose (not created yet); it becomes non-null after the first `send`.
  process.stdout.write(`${JSON.stringify({ name: args.name, threadId: null })}\n`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Subcommand: send (one turn against an existing thread, resumed fresh)
// ---------------------------------------------------------------------------

export async function cmdSend() {
  const missing = [];
  if (!args.name) missing.push('--name');
  if (!args.prompt) missing.push('--prompt (or positional argument)');
  if (missing.length > 0) usageExit('send', missing);
  validateOnApprovalOrExit(args.onApproval);
  validateOnQuestionOrExit(args.onQuestion);

  const state = readState(args.name);
  if (!state) {
    process.stderr.write(
      `Error: session "${args.name}" does not exist (${statePathFor(args.name)} not found). Run "start --name ${args.name} --dir <path>" first.\n`,
    );
    process.exit(1);
  }

  let child = null;
  try {
    child = spawnCodexAppServer({ bin: state.bin ?? args.bin, cwd: state.dir });
    const conn = makeConnection(child);
    await initialize(conn);

    let threadId = state.threadId;
    if (!threadId) {
      // First `send` for this session: the thread was never actually
      // created by `start` (see README.md § 5) — create it now.
      log(`no thread yet for session "${args.name}", creating it now (first send)...`);
      const created = await threadStart(conn, {
        cwd: state.dir,
        sandbox: state.sandbox,
        approvalPolicy: state.approvalPolicy,
        model: state.model,
      });
      threadId = created.threadId;
      writeState(args.name, { ...state, threadId });
      log(`thread created: ${threadId}`);
    } else {
      log(
        `resuming thread for session "${args.name}" (threadId=${threadId}, dir=${state.dir})...`,
      );
      await threadResume(conn, threadId);
      log('thread resumed, sending turn...');
    }

    const finalText = await runOneTurn({
      conn,
      threadId,
      promptText: args.prompt,
      timeoutSec: args.timeout,
      auto: args.auto,
      onApproval: args.onApproval,
      onQuestion: args.onQuestion,
    });

    // Only stdout write: ONLY the final text of THIS turn.
    process.stdout.write(`${finalText}\n`);
    await killChild(child);
    if (rl) rl.close();
    process.exit(0);
  } catch (error) {
    errorLog('failed sending the turn', error);
    await killChild(child);
    if (rl) rl.close();
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Subcommand: status
// ---------------------------------------------------------------------------

export async function cmdStatus() {
  if (!args.name) usageExit('status', ['--name']);

  const state = readState(args.name);
  if (!state) {
    process.stdout.write(
      `${args.name}: state file not found (was it ever started with "start"?) at ${statePathFor(args.name)}\n`,
    );
    process.exit(1);
  }

  if (!state.threadId) {
    process.stdout.write(
      `${args.name}: registered (dir=${state.dir}), no thread created yet — send a prompt with "send" first.\n`,
    );
    process.exit(0);
  }

  let child = null;
  let summary = 'status: unknown (could not resume the thread)';
  try {
    child = spawnCodexAppServer({ bin: state.bin ?? args.bin, cwd: state.dir });
    const conn = makeConnection(child);
    await initialize(conn);
    const thread = await threadResume(conn, state.threadId);
    debugLog('thread/resume response:', JSON.stringify(thread));
    const turnCount = Array.isArray(thread?.turns) ? thread.turns.length : 0;
    const lastTurn = turnCount > 0 ? thread.turns[turnCount - 1] : undefined;
    const parts = [`turns: ${turnCount}`];
    if (thread?.model) parts.push(`model: ${thread.model}`);
    if (thread?.status?.type) parts.push(`thread status: ${thread.status.type}`);
    if (lastTurn?.status) parts.push(`last turn status: ${lastTurn.status}`);
    summary = parts.join(' — ');
  } catch (error) {
    debugLog(
      'could not resume the thread for status:',
      error instanceof Error ? error.message : String(error),
    );
    summary = 'status: could not resume the thread (check with --debug)';
  } finally {
    await killChild(child);
  }

  process.stdout.write(
    `${args.name}: threadId ${state.threadId} (dir=${state.dir}) — ${summary}\n`,
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Subcommand: stop
// ---------------------------------------------------------------------------

export async function cmdStop() {
  if (!args.name) usageExit('stop', ['--name']);

  const state = readState(args.name);
  if (!state) {
    process.stdout.write(`Warning: no state file for "${args.name}", nothing to stop.\n`);
    process.exit(0);
  }

  // Best-effort: archive the thread on codex's side too, if one was ever
  // actually created (see README.md § 5 — `start` no longer creates it
  // eagerly). Non-fatal if it fails — there is no live process/resource
  // this harness owns beyond the local state file, so a failed archive does
  // not block cleanup.
  let child = null;
  if (state.threadId) {
    try {
      child = spawnCodexAppServer({ bin: state.bin ?? args.bin, cwd: state.dir });
      const conn = makeConnection(child);
      await initialize(conn);
      await threadArchive(conn, state.threadId);
      log(`thread ${state.threadId} archived`);
    } catch (error) {
      debugLog(
        'could not archive the thread (non-fatal):',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      await killChild(child);
    }
  }

  deleteState(args.name);
  process.stdout.write(
    `${args.name}: stopped (threadId ${state.threadId}) and state file removed.\n`,
  );
  process.exit(0);
}
