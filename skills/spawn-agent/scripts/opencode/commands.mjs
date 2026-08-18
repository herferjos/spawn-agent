// scripts/agents/opencode/commands.mjs
//
// The 5 subcommand implementations: run, start, send, status, stop.

import { args, log, debugLog, errorLog, rl } from './logging.mjs';
import {
  usageExit,
  parseModelOrExit,
  validateOnQuestionOrExit,
} from './cli.mjs';
import {
  STATE_DIR,
  ensureStateDir,
  statePathFor,
  logPathFor,
  readState,
  writeState,
  deleteState,
  isPidAlive,
} from './state-file.mjs';
import {
  waitForServerReady,
  spawnInlineServer,
  spawnDetachedServer,
  createSession,
  fetchSessionInfo,
} from './opencode-client.mjs';
import { runOneTurn } from './event-stream.mjs';

// ---------------------------------------------------------------------------
// Subcommand: run (one-shot — original behavior, unchanged)
// ---------------------------------------------------------------------------

export async function cmdRun() {
  const missing = [];
  if (!args.model) missing.push('--model');
  if (!args.dir) missing.push('--dir');
  if (!args.prompt) missing.push('--prompt (or positional argument)');
  if (missing.length > 0) usageExit('run', missing);

  validateOnQuestionOrExit(args.onQuestion);
  const { providerID, modelID } = parseModelOrExit(args.model);

  const port = args.port ?? 4096 + Math.floor(Math.random() * 1000);
  const baseUrl = `http://127.0.0.1:${port}`;

  let serverProcess = null;
  let cleanedUp = false;

  async function killServer() {
    if (
      !serverProcess ||
      serverProcess.killed ||
      serverProcess.exitCode !== null
    )
      return;
    log('stopping opencode serve (SIGTERM)...');
    serverProcess.kill('SIGTERM');
    await new Promise((resolve) => {
      const forceKillTimer = setTimeout(() => {
        if (serverProcess && serverProcess.exitCode === null) {
          log('opencode serve did not terminate in time, forcing SIGKILL');
          try {
            serverProcess.kill('SIGKILL');
          } catch (error) {
            errorLog('failed sending SIGKILL', error);
          }
        }
        resolve();
      }, 2000);
      serverProcess.once('exit', () => {
        clearTimeout(forceKillTimer);
        resolve();
      });
    });
  }

  async function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    await killServer();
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
    serverProcess = spawnInlineServer({ bin: args.bin, port, dir: args.dir });

    const startupTimeoutMs = 15000;
    const ready = await waitForServerReady(baseUrl, startupTimeoutMs);
    if (!ready) {
      throw new Error(
        `opencode serve did not respond at ${baseUrl}/doc after ${startupTimeoutMs}ms. ` +
          'Is the binary installed? Does --bin point to the correct binary? Run with --debug to see the process stdout/stderr.',
      );
    }
    log('opencode server ready');

    const sessionId = await createSession(baseUrl);
    log(`session created: ${sessionId}`);

    const finalText = await runOneTurn({
      baseUrl,
      sessionId,
      providerID,
      modelID,
      promptText: args.prompt,
      timeoutSec: args.timeout,
      auto: args.auto,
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
// Subcommand: start (detached persistent server)
// ---------------------------------------------------------------------------

export async function cmdStart() {
  const missing = [];
  if (!args.name) missing.push('--name');
  if (!args.dir) missing.push('--dir');
  if (missing.length > 0) usageExit('start', missing);

  const existing = readState(args.name);
  if (existing && isPidAlive(existing.pid)) {
    process.stderr.write(
      `Error: a session "${args.name}" is already alive (pid ${existing.pid}, port ${existing.port}). ` +
        `Use "stop --name ${args.name}" first, or choose a different --name.\n`,
    );
    process.exit(1);
  }
  if (existing) {
    log(
      `state file for "${args.name}" pointed to a pid ${existing.pid} that is no longer alive, replacing it.`,
    );
  }

  const port = args.port ?? 4096 + Math.floor(Math.random() * 1000);
  const baseUrl = `http://127.0.0.1:${port}`;
  ensureStateDir();
  const logFilePath = logPathFor(args.name);

  log(
    `starting "${args.bin} serve" DETACHED at ${baseUrl} (cwd=${args.dir}), log at ${logFilePath}...`,
  );
  const child = spawnDetachedServer({
    bin: args.bin,
    port,
    dir: args.dir,
    logFilePath,
  });

  const startupTimeoutMs = 15000;
  const ready = await waitForServerReady(baseUrl, startupTimeoutMs);
  if (!ready) {
    errorLog(
      'startup failed',
      `opencode serve did not respond at ${baseUrl}/doc after ${startupTimeoutMs}ms. Check the log: ${logFilePath}`,
    );
    try {
      process.kill(child.pid, 'SIGKILL');
    } catch {
      // may already be dead.
    }
    process.exit(1);
  }
  log('opencode server ready');

  let sessionId;
  try {
    sessionId = await createSession(baseUrl);
  } catch (error) {
    errorLog('could not create the initial session', error);
    try {
      process.kill(child.pid, 'SIGKILL');
    } catch {
      // ignore
    }
    process.exit(1);
  }
  log(`session created: ${sessionId}`);

  writeState(args.name, {
    name: args.name,
    pid: child.pid,
    port,
    dir: args.dir,
    bin: args.bin,
    sessionId,
    startedAt: new Date().toISOString(),
  });

  // Only stdout write: startup confirmation JSON line. This is OPERATIONAL
  // information (so whoever invoked this script can chain
  // `send`/`status`/`stop`), not "an assistant's response" — that's why it
  // goes to stdout in this subcommand (unlike `send`/`run`, where stdout is
  // only the model's response text).
  process.stdout.write(
    `${JSON.stringify({ name: args.name, port, pid: child.pid, sessionId })}\n`,
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Subcommand: send (one turn against an already-started persistent session)
// ---------------------------------------------------------------------------

export async function cmdSend() {
  const missing = [];
  if (!args.name) missing.push('--name');
  if (!args.model) missing.push('--model');
  if (!args.prompt) missing.push('--prompt (or positional argument)');
  if (missing.length > 0) usageExit('send', missing);

  validateOnQuestionOrExit(args.onQuestion);
  const { providerID, modelID } = parseModelOrExit(args.model);

  const state = readState(args.name);
  if (!state) {
    process.stderr.write(
      `Error: session "${args.name}" does not exist (${statePathFor(args.name)} not found). Run "start --name ${args.name} --dir <path>" first.\n`,
    );
    process.exit(1);
  }
  if (!isPidAlive(state.pid)) {
    process.stderr.write(
      `Error: session "${args.name}" has a pid (${state.pid}) that is no longer alive (did the server stop?). Run "start --name ${args.name} --dir ${state.dir}" to restart it.\n`,
    );
    process.exit(1);
  }

  const baseUrl = `http://127.0.0.1:${state.port}`;
  log(
    `sending turn to session "${args.name}" (pid=${state.pid}, port=${state.port}, sessionId=${state.sessionId})...`,
  );

  try {
    const finalText = await runOneTurn({
      baseUrl,
      sessionId: state.sessionId,
      providerID,
      modelID,
      promptText: args.prompt,
      timeoutSec: args.timeout,
      auto: args.auto,
      onQuestion: args.onQuestion,
    });

    // Only stdout write: ONLY the final text of THIS turn. The server is NOT
    // killed (unlike `run`), it stays alive for future `send` calls.
    process.stdout.write(`${finalText}\n`);
    if (rl) rl.close();
    process.exit(0);
  } catch (error) {
    errorLog('failed sending the turn', error);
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

  if (!isPidAlive(state.pid)) {
    process.stdout.write(
      `${args.name}: process not found (did it stop?) — pid ${state.pid} is not alive. State file at ${statePathFor(args.name)}\n`,
    );
    process.exit(1);
  }

  const baseUrl = `http://127.0.0.1:${state.port}`;
  let summary = `status: unknown (could not query /session/${state.sessionId})`;
  try {
    const info = await fetchSessionInfo(baseUrl, state.sessionId);
    debugLog('GET /session/:id response:', JSON.stringify(info));
    // GET /session/:id shape not formally confirmed: tolerant extraction of
    // whatever is available, without assuming specific fields.
    const title = info?.title ?? info?.session?.title;
    const busy = info?.busy ?? info?.status ?? info?.session?.busy;
    const cost = info?.cost ?? info?.session?.cost ?? info?.time?.cost;
    const parts = [];
    parts.push(
      `status: ${busy === true ? 'busy' : busy === false ? 'idle' : (busy ?? 'idle/unknown')}`,
    );
    if (title) parts.push(`title: "${title}"`);
    if (cost !== undefined) parts.push(`accumulated cost: ${cost}`);
    summary = parts.join(' — ');
  } catch (error) {
    debugLog(
      'could not get session info:',
      error instanceof Error ? error.message : String(error),
    );
    summary =
      'status: alive, but could not query session detail (check with --debug)';
  }

  process.stdout.write(
    `${args.name}: alive (pid ${state.pid}, port ${state.port}) — session ${state.sessionId} — ${summary}\n`,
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
    process.stdout.write(
      `Warning: no state file for "${args.name}", nothing to stop.\n`,
    );
    process.exit(0);
  }

  if (!isPidAlive(state.pid)) {
    process.stdout.write(
      `Warning: the process for "${args.name}" (pid ${state.pid}) was no longer alive. Cleaning up the orphaned state file.\n`,
    );
    deleteState(args.name);
    process.exit(0);
  }

  log(`stopping session "${args.name}" (pid ${state.pid}, SIGTERM)...`);
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (error) {
    errorLog(`failed sending SIGTERM to pid ${state.pid}`, error);
  }

  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (isPidAlive(state.pid)) {
    log(`pid ${state.pid} did not terminate in time, forcing SIGKILL`);
    try {
      process.kill(state.pid, 'SIGKILL');
    } catch (error) {
      errorLog(`failed sending SIGKILL to pid ${state.pid}`, error);
    }
  }

  deleteState(args.name);
  process.stdout.write(
    `${args.name}: stopped (pid ${state.pid}) and state file removed.\n`,
  );
  process.exit(0);
}
