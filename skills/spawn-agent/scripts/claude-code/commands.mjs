// scripts/agents/claude-code/commands.mjs
//
// Command implementations for the claude-code harness.
// Each command maps to a `claude` CLI invocation.

import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import {
  args,
  writeOutput,
  writeJson,
  infoLog,
  errorLog,
  debugLog,
} from './logging.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireTaskOptions(command) {
  if (!args.cwdProvided) {
    throw new Error(`--cwd is required for ${command}`);
  }
  if (!isAbsolute(args.cwd)) {
    throw new Error(`--cwd must be an absolute path for ${command}`);
  }
  if (!args.model) {
    throw new Error(`--model full ID is required for ${command}`);
  }
  if (!/^claude-[a-z0-9][a-z0-9.-]*$/.test(args.model)) {
    throw new Error(
      `--model must be a full Claude model ID, not an alias for ${command}`,
    );
  }
  if (!args.effort) {
    throw new Error(`--effort is required for ${command}`);
  }
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(args.effort)) {
    throw new Error(`Invalid --effort for ${command}: ${args.effort}`);
  }
  if (!args.agent) {
    throw new Error(`--agent is required for ${command}`);
  }
  if (args.permissionMode !== 'bypassPermissions') {
    throw new Error(
      `--permission-mode bypassPermissions is required for ${command}`,
    );
  }
}

function buildClaudeArgs(baseArgs = []) {
  const cliArgs = [...baseArgs];

  if (args.agent) {
    cliArgs.push('--agent', args.agent);
  }
  if (args.model) {
    cliArgs.push('--model', args.model);
  }
  if (args.effort) {
    cliArgs.push('--effort', args.effort);
  }
  if (args.permissionMode) {
    cliArgs.push('--permission-mode', args.permissionMode);
  }
  if (args.allowedTools) {
    cliArgs.push('--allowed-tools', args.allowedTools);
  }
  if (args.outputFormat && args.outputFormat !== 'text') {
    cliArgs.push('--output-format', args.outputFormat);
  }
  if (args.maxTurns) {
    cliArgs.push('--max-turns', String(args.maxTurns));
  }
  if (args.appendSystemPrompt) {
    cliArgs.push('--append-system-prompt', args.appendSystemPrompt);
  }
  if (args.bare) {
    cliArgs.push('--bare');
  }

  return cliArgs;
}

function runClaude(cliArgs, input = null) {
  return new Promise((resolve, reject) => {
    const cmd = 'claude';
    const fullArgs = buildClaudeArgs(cliArgs);

    debugLog('running:', cmd, fullArgs.join(' '));

    const child = spawn(cmd, fullArgs, {
      cwd: args.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';

    if (input) {
      child.stdin.write(input);
    }
    // Close stdin when no --stdin input is being sent. Otherwise Claude waits
    // for piped input and can exit after its three-second stdin timeout.
    child.stdin.end();

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (err) => {
      reject(new Error(`Failed to spawn claude: ${err.message}`));
    });

    child.on('close', (code) => {
      if (code !== 0) {
        const err = new Error(`claude exited with code ${code}: ${stderr}`);
        err.code = code;
        err.stderr = stderr;
        err.stdout = stdout;
        reject(err);
      } else {
        resolve({ stdout, stderr, code });
      }
    });
  });
}

// ---------------------------------------------------------------------------
// start — Start a new background session
// ---------------------------------------------------------------------------

export async function cmdStart() {
  requireTaskOptions('start');

  const cliArgs = ['--bg'];

  if (args.prompt) {
    cliArgs.push(args.prompt);
  }

  const { stdout } = await runClaude(cliArgs);

  // Extract session ID from output (format: "backgrounded · <id> (status)")
  const match = stdout.match(/backgrounded\s*[·•]\s*(\S+)/);
  const sessionId = match ? match[1] : stdout.trim();

  if (args.outputFormat === 'json') {
    writeJson({ sessionId, raw: stdout.trim() });
  } else {
    writeOutput(sessionId);
  }

  infoLog(`Started session: ${sessionId}`);
}

// ---------------------------------------------------------------------------
// send — Send a message to a running session
// ---------------------------------------------------------------------------

export async function cmdSend() {
  requireTaskOptions('send');

  if (!args.session) {
    throw new Error('--session is required for send');
  }

  let prompt = args.prompt;
  if (!prompt && args.stdin) {
    prompt = await readStdin();
  }
  if (!prompt) {
    throw new Error('--prompt or --stdin is required for send');
  }

  const cliArgs = ['--resume', args.session];

  if (args.resume) {
    cliArgs.push('--continue');
  }

  cliArgs.push('-p', prompt);

  const { stdout } = await runClaude(cliArgs);

  if (args.outputFormat === 'json') {
    writeJson({ result: stdout.trim() });
  } else {
    writeOutput(stdout.trim());
  }
}

// ---------------------------------------------------------------------------
// status — Check status of a session
// ---------------------------------------------------------------------------

export async function cmdStatus() {
  if (!args.session) {
    throw new Error('--session is required for status');
  }

  const cliArgs = ['agents', '--json'];
  const { stdout } = await runClaude(cliArgs);

  let sessions;
  try {
    sessions = JSON.parse(stdout.trim());
  } catch {
    throw new Error('Failed to parse claude agents output');
  }

  const session = sessions.find(
    (s) => s.id === args.session || s.name === args.session,
  );

  if (!session) {
    throw new Error(`Session not found: ${args.session}`);
  }

  if (args.outputFormat === 'json') {
    writeJson(session);
  } else {
    writeOutput(JSON.stringify(session, null, 2));
  }
}

// ---------------------------------------------------------------------------
// stop — Stop a running session
// ---------------------------------------------------------------------------

export async function cmdStop() {
  if (!args.session) {
    throw new Error('--session is required for stop');
  }

  const cliArgs = ['stop', args.session];
  await runClaude(cliArgs);

  infoLog(`Stopped session: ${args.session}`);
  writeOutput('ok');
}

// ---------------------------------------------------------------------------
// run — Run a one-shot task (non-interactive)
// ---------------------------------------------------------------------------

export async function cmdRun() {
  requireTaskOptions('run');

  let prompt = args.prompt;
  if (!prompt && args.stdin) {
    prompt = await readStdin();
  }
  if (!prompt) {
    throw new Error('--prompt or --stdin is required for run');
  }

  const cliArgs = ['-p', prompt];

  const { stdout } = await runClaude(cliArgs);

  if (args.outputFormat === 'json') {
    writeJson({ result: stdout.trim() });
  } else {
    writeOutput(stdout.trim());
  }
}

// ---------------------------------------------------------------------------
// Stdin helper
// ---------------------------------------------------------------------------

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      resolve(data.trim());
    });
  });
}
