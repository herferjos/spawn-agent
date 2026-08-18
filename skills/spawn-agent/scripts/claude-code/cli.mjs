// scripts/agents/claude-code/cli.mjs
//
// Argument parsing and usage text for the claude-code harness.

export const KNOWN_SUBCOMMANDS = ['start', 'send', 'status', 'stop', 'run'];

export const USAGE = `Usage: claude-code <subcommand> [options]

Subcommands:
  start    Start a new background Claude Code session
  send     Send a message to a running session
  status   Check status of a session
  stop     Stop a running session
  run      Run a one-shot task (non-interactive, exits when done)

Global options:
  --help, -h           Show this help
  --session <id>       Session ID (required for send, status, stop)
  --cwd <absolute-path>  Working directory (required for start, send, run)
  --model <full-id>    Full model ID, not alias (required for start, send, run)
  --effort <level>     Effort: low, medium, high, xhigh, max (required for task commands)
  --permission-mode <mode>  Permission mode (must be bypassPermissions for task commands)
  --allowed-tools <list>    Comma-separated tools to auto-allow (e.g., Read,Edit,Bash)
  --output-format <fmt>     Output format: text, json, stream-json (default: text)
  --max-turns <n>      Maximum agentic turns (default: unlimited)
  --append-system-prompt <text>  Additional system prompt
  --bare               Skip auto-discovery of hooks, skills, plugins, MCP, CLAUDE.md (optional)

task options (required for start, send, run):
  --cwd <absolute-path>  Project working directory
  --model <full-id>    Full model ID, not alias
  --agent <name>       Installed agent (check with claude agents --json)
  --effort <level>     Effort: low, medium, high, xhigh, max
  --permission-mode bypassPermissions  Most permissive mode

start options:
  --prompt <text>      Initial prompt for the session

send options:
  --prompt <text>      Message to send (required)
  --resume             Resume session if stopped (default: false)

run options:
  --prompt <text>      Task prompt (required)
  --stdin              Read prompt from stdin instead of --prompt

Task commands reject missing --cwd, full --model, --agent, --effort, or
--permission-mode bypassPermissions. status and stop only manage sessions.
`;

function parseArgs(argv) {
  const args = {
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

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--session' && i + 1 < argv.length) {
      args.session = argv[++i];
    } else if (arg === '--cwd' && i + 1 < argv.length) {
      args.cwd = argv[++i];
      args.cwdProvided = true;
    } else if (arg === '--model' && i + 1 < argv.length) {
      args.model = argv[++i];
    } else if (arg === '--effort' && i + 1 < argv.length) {
      args.effort = argv[++i];
    } else if (arg === '--permission-mode' && i + 1 < argv.length) {
      args.permissionMode = argv[++i];
    } else if (arg === '--allowed-tools' && i + 1 < argv.length) {
      args.allowedTools = argv[++i];
    } else if (arg === '--output-format' && i + 1 < argv.length) {
      args.outputFormat = argv[++i];
    } else if (arg === '--max-turns' && i + 1 < argv.length) {
      args.maxTurns = parseInt(argv[++i], 10);
    } else if (arg === '--append-system-prompt' && i + 1 < argv.length) {
      args.appendSystemPrompt = argv[++i];
    } else if (arg === '--bare') {
      args.bare = true;
    } else if (arg === '--prompt' && i + 1 < argv.length) {
      args.prompt = argv[++i];
    } else if (arg === '--agent' && i + 1 < argv.length) {
      args.agent = argv[++i];
    } else if (arg === '--resume') {
      args.resume = true;
    } else if (arg === '--stdin') {
      args.stdin = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return args;
}

export { parseArgs };
