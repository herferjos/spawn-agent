// scripts/agents/codex/cli.mjs
//
// Argument parsing, usage text, and small validation helpers shared by the
// `run`/`send` subcommands.

export const KNOWN_SUBCOMMANDS = ['start', 'send', 'status', 'stop', 'run'];

export function parseArgs(argv) {
  const args = {
    name: undefined,
    model: undefined,
    dir: undefined,
    prompt: undefined,
    sandbox: undefined,
    approvalPolicy: undefined,
    auto: true,
    onApproval: 'ask',
    onQuestion: 'ask',
    timeout: 300,
    debug: false,
    progress: true,
    bin: 'codex',
  };
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--name':
        args.name = argv[++i];
        break;
      case '--model':
        args.model = argv[++i];
        break;
      case '--dir':
        args.dir = argv[++i];
        break;
      case '--prompt':
        args.prompt = argv[++i];
        break;
      case '--sandbox':
        args.sandbox = argv[++i];
        break;
      case '--approval-policy':
        args.approvalPolicy = argv[++i];
        break;
      case '--auto':
        args.auto = true;
        break;
      case '--no-auto':
        args.auto = false;
        break;
      case '--on-approval':
        args.onApproval = argv[++i];
        break;
      case '--on-question':
        args.onQuestion = argv[++i];
        break;
      case '--timeout':
        args.timeout = Number.parseInt(argv[++i], 10);
        break;
      case '--debug':
        args.debug = true;
        break;
      case '--progress':
        args.progress = true;
        break;
      case '--no-progress':
        args.progress = false;
        break;
      case '--bin':
        args.bin = argv[++i];
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        positional.push(arg);
        break;
    }
  }

  // Prompt can come as --prompt or as a trailing positional argument.
  if (!args.prompt && positional.length > 0) {
    args.prompt = positional.join(' ');
  }

  return args;
}

export const USAGE = `Usage: node scripts/agents/codex/index.mjs <subcommand> [options]

Subcommands:
  start   --name <id> --dir <path> [--sandbox <mode>] [--approval-policy <policy>] [--model <id>] [--bin codex]
  send    --name <id> --prompt "<text>" [--timeout 300] [--debug] [--no-progress] [--auto|--no-auto] [--on-approval ask|deny] [--on-question ask|deny]
  status  --name <id>
  stop    --name <id>
  run     --dir <path> --prompt "<text>" [options] (one-shot mode)

Common options:
  --model <id>                     Codex model id, e.g.: gpt-5.6-terra (omit to use codex's own config default).
  --dir <path>                     Project working directory (thread cwd).
  --name <id>                      Persistent session identifier (start/send/status/stop).
  --prompt <text>                  Prompt (or pass it as the last positional argument).
  --sandbox <mode>                 read-only | workspace-write | danger-full-access (start/run; omit for codex's own default).
  --approval-policy <policy>       untrusted | on-request | never (start/run; omit for codex's own default).
  --auto / --no-auto               Auto-approve item/commandExecution and item/fileChange requests (default: --auto).
  --on-approval <ask|deny>         With --no-auto: prompt on stdin, or auto-decline (default: ask).
  --on-question <ask|deny>         What to do with item/tool/requestUserInput prompts (default: ask).
  --timeout <seconds>              Timeout for one turn (default: 300).
  --debug                          Dumps raw JSON-RPC lines and startup logs to stderr.
  --progress / --no-progress       Short progress lines to stderr (default: --progress).
  --bin <path>                     Path to the codex binary (default: "codex").

Multi-turn example:
  node scripts/agents/codex/index.mjs start --name demo --dir /path/to/project
  node scripts/agents/codex/index.mjs send --name demo --prompt "remember the number 42"
  node scripts/agents/codex/index.mjs send --name demo --prompt "what number did I tell you before?"
  node scripts/agents/codex/index.mjs status --name demo
  node scripts/agents/codex/index.mjs stop --name demo
`;

export function usageExit(subcommand, missing) {
  process.stderr.write(
    `Error: missing required arguments for "${subcommand}": ${missing.join(', ')}\n\n`,
  );
  process.stderr.write(USAGE);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Flag validation shared by run/send/start
// ---------------------------------------------------------------------------

const VALID_SANDBOX = ['read-only', 'workspace-write', 'danger-full-access'];
const VALID_APPROVAL_POLICY = ['untrusted', 'on-request', 'never'];

export function validateSandboxOrExit(sandbox) {
  if (sandbox !== undefined && !VALID_SANDBOX.includes(sandbox)) {
    process.stderr.write(
      `Error: --sandbox must be one of ${VALID_SANDBOX.join(', ')}, got: ${sandbox}\n`,
    );
    process.exit(1);
  }
}

export function validateApprovalPolicyOrExit(approvalPolicy) {
  if (approvalPolicy !== undefined && !VALID_APPROVAL_POLICY.includes(approvalPolicy)) {
    process.stderr.write(
      `Error: --approval-policy must be one of ${VALID_APPROVAL_POLICY.join(', ')}, got: ${approvalPolicy}\n`,
    );
    process.exit(1);
  }
}

export function validateOnApprovalOrExit(onApproval) {
  if (!['ask', 'deny'].includes(onApproval)) {
    process.stderr.write(
      `Error: --on-approval must be "ask" or "deny", got: ${onApproval}\n`,
    );
    process.exit(1);
  }
}

export function validateOnQuestionOrExit(onQuestion) {
  if (!['ask', 'deny'].includes(onQuestion)) {
    process.stderr.write(
      `Error: --on-question must be "ask" or "deny", got: ${onQuestion}\n`,
    );
    process.exit(1);
  }
}
