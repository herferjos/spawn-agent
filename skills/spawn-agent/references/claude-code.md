# claude-code harness

CLI wrapper around the `claude` CLI (Agent SDK) to run Claude Code subagent sessions
out-of-process. Provides a stable, scriptable interface for:

- **Background sessions**: Start persistent sessions, send messages, check status, stop
- **One-shot tasks**: Run a task non-interactively and exit (`run`)

## Why

The `claude` CLI is designed for interactive use. This harness gives you:

- Clean subcommand interface (`start`, `send`, `status`, `stop`, `run`)
- Consistent JSON output for scripting (`--output-format json`)
- Session management without interactive terminal
- Stable API for CI/CD, automation, and agent orchestration

## Install

```bash
# Make executable (optional, can also run with node)
chmod +x scripts/claude-code/index.mjs

# Or add to PATH
ln -s "$(pwd)/scripts/claude-code/index.mjs" /usr/local/bin/claude-code
```

Requires: `claude` CLI installed and authenticated (`claude --version` works).

## Required invocation contract

For every task command (`start`, `send`, `run`), always provide all five options:

- `--cwd <absolute-project-path>` — project working directory. The wrapper uses it as the
  subprocess `cwd`; it is not optional.
- `--model <full-id>` — full model ID, never an alias. The wrapper has no model default. Without
  this flag, Claude Code selects its version/account/settings default, which can change.
- `--agent <name>` — explicit agent. Agent names depend on the Claude Code installation. Verify
  them with `claude agents --json`; common built-ins include `Explore`, `general-purpose`, and
  `Plan`. `CodeReview` is not a universal built-in.
- `--effort <level>` — required effort: `low`, `medium`, `high`, `xhigh`, or `max`.
- `--permission-mode bypassPermissions` — most permissive mode. Use only in a trusted workspace.

`status` and `stop` are session-management commands and do not need these task options.

Canonical one-shot command:

```bash
node scripts/claude-code/index.mjs run \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Review the project and report concrete bugs, risks, and missing tests" \
  --output-format json
```

`claude-sonnet-4-6` is a full model ID. Never use aliases such as `sonnet`; replace it with the
full model ID required by the installation. Use an absolute `--cwd` path.

Background session example:

```bash
SESSION=$(node scripts/claude-code/index.mjs start \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Explore the codebase")

node scripts/claude-code/index.mjs send \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --session "$SESSION" \
  --prompt "Find all TODO comments"

node scripts/claude-code/index.mjs status --session "$SESSION"
node scripts/claude-code/index.mjs stop --session "$SESSION"
```

## Subcommands

### `start` — Start a background session

```bash
claude-code start --cwd <absolute-path> --model <full-id> --agent <name> \
  --effort <level> --permission-mode bypassPermissions --prompt "..."
```

Options:

| Flag                                  | Description                                              |
| ------------------------------------- | -------------------------------------------------------- |
| `--prompt <text>`                     | Initial prompt for the session                           |
| `--agent <name>`                      | Required agent; verify names with `claude agents --json` |
| `--model <full-id>`                   | Required full model ID, never an alias                   |
| `--effort <level>`                    | Required: `low`, `medium`, `high`, `xhigh`, or `max`     |
| `--permission-mode bypassPermissions` | Required most-permissive mode                            |
| `--allowed-tools <list>`              | Comma-separated tools to auto-allow (Read,Edit,Bash)     |
| `--cwd <absolute-path>`               | Required working directory                               |
| `--output-format json`                | Output session ID as JSON                                |

Output: Session ID (plain text or JSON `{ "sessionId": "..." }`)

### `send` — Send a message to a running session

```bash
claude-code send --cwd <absolute-path> --model <full-id> --agent <name> \
  --effort <level> --permission-mode bypassPermissions --session <id> --prompt <text>
```

Options:

| Flag                   | Description                                 |
| ---------------------- | ------------------------------------------- |
| `--session <id>`       | Session ID (required)                       |
| `--prompt <text>`      | Message to send (required unless `--stdin`) |
| `--stdin`              | Read prompt from stdin                      |
| `--resume`             | Resume session if stopped                   |
| `--output-format json` | Output result as JSON                       |

### `status` — Check session status

```bash
claude-code status --session <id> [--output-format json]
```

Output: Session info (JSON from `claude agents --json`)

### `stop` — Stop a session

```bash
claude-code stop --session <id>
```

Output: `ok`

### `run` — One-shot task (non-interactive)

```bash
claude-code run --cwd <absolute-path> --model <full-id> --agent <name> \
  --effort <level> --permission-mode bypassPermissions --prompt <text>
```

Options:

| Flag                                                                                                 | Description                             |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `--prompt <text>`                                                                                    | Task prompt (required unless `--stdin`) |
| `--stdin`                                                                                            | Read prompt from stdin                  |
| `--cwd`, `--model`, `--agent`, `--effort`, `--permission-mode`, `--allowed-tools`, `--output-format` | Same as `start`                         |
| `--max-turns <n>`                                                                                    | Maximum agentic turns                   |
| `--append-system-prompt <text>`                                                                      | Additional system prompt                |
| `--bare`                                                                                             | Skip auto-discovery (faster startup)    |

Output: Task result (plain text or JSON `{ "result": "..." }`)

## Global options

All subcommands accept:

- `--cwd <absolute-path>` — Required for `start`, `send`, and `run`; subprocess working directory
- `--model <full-id>` — Required full model ID for `start`, `send`, and `run`; no wrapper default
- `--agent <name>` — Required for `start`, `send`, and `run`; must exist in Claude Code
- `--effort <level>` — Required for `start`, `send`, and `run`
- `--permission-mode bypassPermissions` — Required for `start`, `send`, and `run`
- `--allowed-tools <list>` — Tools to auto-allow
- `--output-format <fmt>` — `text` (default), `json`, `stream-json`
- `--max-turns <n>` — Max agentic turns
- `--append-system-prompt <text>` — Extra system prompt
- `--bare` — Optional; skip hooks, skills, plugins, MCP, and `CLAUDE.md` discovery

## Examples

### CI/CD: Review a PR diff

```bash
git diff origin/main...HEAD | node scripts/claude-code/index.mjs run --stdin \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Review this diff for bugs and security issues" \
  --output-format json \
  --allowed-tools Read,Grep,Glob
```

### Background agent: Long-running investigation

```bash
SESSION=$(node scripts/claude-code/index.mjs start \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Investigate the flaky test in tests/auth.test.ts")

# Poll for completion (pseudo-code)
while true; do
  STATUS=$(claude-code status --session "$SESSION" --output-format json)
  if echo "$STATUS" | jq -e '.status == "completed"'; then
    break
  fi
  sleep 30
done

node scripts/claude-code/index.mjs send \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --session "$SESSION" \
  --prompt "Summarize findings"
node scripts/claude-code/index.mjs stop --session "$SESSION"
```

### Pipe input

```bash
cat error.log | node scripts/claude-code/index.mjs run --stdin \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Explain this error"
```

Do not use `--stdin` without a real pipe. The wrapper closes Claude's stdin automatically for
normal `--prompt` calls. This prevents Claude's three-second "no stdin data received" timeout.

### Subagent

```bash
node scripts/claude-code/index.mjs start \
  --cwd /Users/herferjos/Projects/klonay \
  --model claude-sonnet-4-6 \
  --agent Explore \
  --effort high \
  --permission-mode bypassPermissions \
  --prompt "Review the changes in feature/auth"
```

Use an agent returned by `claude agents --json`; do not assume `CodeReview` exists.

## JSON output

Use `--output-format json` for machine-readable output:

```bash
# start
{ "sessionId": "abc123", "raw": "Session started: abc123" }

# send / run
{ "result": "The task completed successfully..." }

# status
{ "id": "abc123", "name": "...", "status": "running", "model": "...", ... }

# stop
ok
```

## Integration with opencode harness

This harness mirrors the `opencode` harness interface (`scripts/opencode/`) so
orchestration scripts can swap between them:

```bash
# Same subcommands and JSON shapes; Claude task options are explicit
opencode run --prompt "task"
claude-code run --cwd /absolute/project --model claude-sonnet-4-6 --agent Explore \
  --effort high --permission-mode bypassPermissions --prompt "task"
```

## Troubleshooting

| Issue                               | Fix                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `claude: command not found`         | Install Claude Code: `curl -fsSL https://claude.ai/install.sh \| bash` |
| `Authentication required`           | Run `claude` once interactively to log in, or set `ANTHROPIC_API_KEY`  |
| `Session not found`                 | Session may have expired; start a new one                              |
| `--agent '<name>' not found`        | Check names with `claude agents --json`; use an installed agent        |
| `--cwd is required`                 | Add the absolute project path to every task command                    |
| `--model is required`               | Add a full Claude model ID, such as `claude-sonnet-4-6`                |
| `--effort is required`              | Add `--effort high` (or another supported level)                       |
| `--permission-mode ... is required` | Use `--permission-mode bypassPermissions` for task commands            |
| `Permission denied`                 | Confirm `bypassPermissions`; otherwise use `--allowed-tools`           |
| Slow startup                        | Use `--bare` to skip auto-discovery; it is optional, not a stdin fix   |
| `no stdin data received`            | Use `--prompt` without `--stdin`, or pipe actual data with `--stdin`   |

## Files

```
scripts/claude-code/
├── index.mjs       # CLI entrypoint
├── cli.mjs         # Argument parsing & usage
├── logging.mjs     # Shared logging & output
├── commands.mjs    # Command implementations
└── README.md       # This file
```
