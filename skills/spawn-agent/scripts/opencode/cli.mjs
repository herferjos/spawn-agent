// scripts/agents/opencode/cli.mjs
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
    auto: true,
    onQuestion: 'ask',
    port: undefined,
    timeout: 300,
    debug: false,
    progress: true,
    bin: 'opencode',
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
      case '--auto':
        args.auto = true;
        break;
      case '--no-auto':
        args.auto = false;
        break;
      case '--on-question':
        args.onQuestion = argv[++i];
        break;
      case '--port':
        args.port = Number.parseInt(argv[++i], 10);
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

export const USAGE = `Usage: node scripts/agents/opencode/index.mjs <subcommand> [options]

Subcommands:
  start   --name <id> --dir <path> [--port <n>] [--bin opencode]
  send    --name <id> --model <provider/model> --prompt "<text>" [--timeout 300] [--debug] [--no-progress]
  status  --name <id>
  stop    --name <id>
  run     --model <provider/model> --dir <path> --prompt "<text>" [options] (one-shot mode, unchanged)

Common options:
  --model <provider/model>    E.g.: anthropic/claude-sonnet-4-20250514
  --dir <path>                Project working directory.
  --name <id>                 Persistent session identifier (start/send/status/stop).
  --prompt <text>             Prompt (or pass it as the last positional argument).
  --auto / --no-auto          Auto-approve pending permissions (default: --auto).
  --on-question <ask|deny>    What to do with real questions to the user (default: ask).
  --port <n>                  opencode server port (start/run; default: random 4096-5095).
  --timeout <seconds>         Timeout for one turn (default: 300).
  --debug                     Dumps raw SSE events and startup logs to stderr.
  --progress / --no-progress  Short progress lines to stderr (default: --progress).
  --bin <path>                 Path to the opencode binary (default: "opencode").

Multi-turn example:
  node scripts/agents/opencode/index.mjs start --name demo --dir /path/to/project
  node scripts/agents/opencode/index.mjs send --name demo --model opencode/big-pickle --prompt "remember the number 42"
  node scripts/agents/opencode/index.mjs send --name demo --model opencode/big-pickle --prompt "what number did I tell you before?"
  node scripts/agents/opencode/index.mjs status --name demo
  node scripts/agents/opencode/index.mjs stop --name demo
`;

export function usageExit(subcommand, missing) {
  process.stderr.write(
    `Error: missing required arguments for "${subcommand}": ${missing.join(', ')}\n\n`,
  );
  process.stderr.write(USAGE);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// --model / --on-question validation (shared by run/send)
// ---------------------------------------------------------------------------

export function parseModelOrExit(model) {
  const [providerID, ...modelParts] = String(model).split('/');
  const modelID = modelParts.join('/');
  if (!providerID || !modelID) {
    process.stderr.write(
      `Error: --model must have the form "provider/model", got: ${model}\n`,
    );
    process.exit(1);
  }
  return { providerID, modelID };
}

export function validateOnQuestionOrExit(onQuestion) {
  if (!['ask', 'deny'].includes(onQuestion)) {
    process.stderr.write(
      `Error: --on-question must be "ask" or "deny", got: ${onQuestion}\n`,
    );
    process.exit(1);
  }
}
