# spawn-agent

Launch and drive background coding-agent sessions (Claude Code, Codex, or OpenCode) as subprocesses, with real non-interactive approval and permission handling.

## What is this

This repository is an [Agent Plugin](https://agent-plugins.org/) (spec v1.0.0) bundling a single Agent Skill, `spawn-agent`. The skill gives an agent three peer Node CLI wrappers, one per target agent CLI (`claude-code`, `codex`, `opencode`), each exposing a stable `start` / `send` / `status` / `stop` / `run` interface for delegating work to another agent process out-of-band.

Because it is a plain Agent Plugin, it works with any client that supports the Agent Skills / Agent Plugins standard: ChatGPT, Codex CLI, Cursor, GitHub Copilot, Kiro, VS Code, and Claude Code (via a manual skill install, since Claude Code is not yet a native Agent Plugins launch client).

## Why

The `claude`, `codex`, and `opencode` CLIs are all built for interactive use. Run them fully non-interactively, and there is no TTY to route a permission prompt or a question to, so they auto-deny or otherwise mishandle it, breaking any task that legitimately needs a shell command, a file write, or a question answered mid-run. Bare non-interactive runs of these CLIs (`opencode run`, `codex exec`, and similar one-shot modes) share this same class of problem.

The wrappers in this skill avoid it by driving each tool's programmatic or server protocol instead of its plain one-shot mode, so pending-approval requests can be received as they happen and answered for real, replicating the back-and-forth of an actual interactive session.

## What's inside

| Tool | Wraps | Protocol |
| --- | --- | --- |
| `claude-code` | The `claude` CLI (Agent SDK) | Claude Agent SDK sessions |
| `codex` | The `codex` CLI (OpenAI Codex) | `codex app-server` JSON-RPC over stdio |
| `opencode` | The `opencode` CLI | `opencode serve` HTTP API with an SSE event stream |

Each wrapper's entry point is `skills/spawn-agent/scripts/<tool>/index.mjs`.

## Install

### As a generic Agent Plugin

Clone this repository and point your Agent Plugins client at the directory. Per the agent-plugins.org spec, a conformant client loads a plugin from a directory path; there is no registry or install command defined by the spec itself.

```bash
git clone https://github.com/herferjos/spawn-agent.git
```

### As a Claude Code or opencode skill

Neither Claude Code nor opencode load Agent Plugins natively yet; both instead expect a plain `<hostdir>/skills/<name>/SKILL.md` tree (`.claude/skills/...` or `.opencode/skills/...`). `install.mjs` wires that up for you:

```bash
git clone https://github.com/herferjos/spawn-agent.git
cd spawn-agent
node install.mjs --target /path/to/your/project        # auto-detects .claude / .opencode
node install.mjs --target /path/to/your/project --all   # or force both explicitly
```

Pass `--claude` or `--opencode` to target just one, `--copy` to copy the skill files instead of symlinking (for platforms without symlink support), and `--force` to overwrite an existing install. Run `node install.mjs --help` for the full option list.

Doing it by hand works too: symlink (or copy) `skills/spawn-agent` into `.claude/skills/spawn-agent` and/or `.opencode/skills/spawn-agent` under your project.

## Usage

Every wrapper shares the same invocation shape:

```
node skills/spawn-agent/scripts/<tool>/index.mjs <subcommand> [options]
```

where `<tool>` is `claude-code`, `codex`, or `opencode`, and `<subcommand>` is one of `start`, `send`, `status`, `stop`, or `run` (one-shot mode: create a session, send one prompt, print the result, exit).

Canonical one-shot examples, taken from each tool's reference doc:

**`claude-code`**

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

**`codex`**

```bash
node scripts/codex/index.mjs run \
  --dir /path/to/project \
  --sandbox workspace-write \
  --approval-policy untrusted \
  --prompt "do X"
```

**`opencode`**

```bash
node scripts/opencode/index.mjs run \
  --model anthropic/claude-sonnet-4-20250514 \
  --dir /path/to/project \
  --prompt "do X"
```

Full flag documentation, multi-turn examples, and protocol notes live in:

- `skills/spawn-agent/references/claude-code.md`
- `skills/spawn-agent/references/codex.md`
- `skills/spawn-agent/references/opencode.md`

## Requirements

- Node.js
- The `claude` CLI, installed and authenticated, to use the `claude-code` wrapper
- The `codex` CLI, installed and authenticated, to use the `codex` wrapper
- The `opencode` CLI, installed and authenticated, to use the `opencode` wrapper

Each underlying CLI manages its own credentials; see its own documentation to install and authenticate it.

## License

MIT, see [LICENSE](LICENSE).
