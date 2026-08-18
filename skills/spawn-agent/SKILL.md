---
name: spawn-agent
description: Use this skill to launch or drive an out-of-process coding-agent session (Claude Code, OpenAI Codex, or OpenCode) as a background subprocess, for delegating a subtask to another agent CLI, running a one-shot non-interactive task with real approval handling, or managing a long-lived multi-turn session, instead of shelling out to those CLIs directly.
---

# Spawn agent

Three peer Node CLI wrappers, one per target agent CLI (`claude-code`, `codex`, `opencode`), each exposing a stable, scriptable `start` / `send` / `status` / `stop` / `run` interface with real non-interactive approval and permission handling.

The underlying `claude`, `codex`, and `opencode` CLIs are built for interactive use: run them fully non-interactively and they auto-deny or otherwise mishandle permission prompts and questions, since there is no TTY to route them to. These wrappers avoid that by driving each tool's programmatic or server protocol instead of its plain one-shot mode: Agent SDK sessions for `claude-code`, `codex app-server` JSON-RPC for `codex`, and `opencode serve` HTTP+SSE for `opencode`. That lets each wrapper receive pending-approval requests as they happen and answer them for real, replicating the back-and-forth of an actual interactive session.

## Which tool to pick

- **`claude-code`**: default choice, use when delegating to a Claude Code subagent session.
- **`codex`**: use when the task specifically needs OpenAI Codex.
- **`opencode`**: use when the task specifically needs opencode's own models or routing.

Default to `claude-code` unless the task names a different tool.

## Invocation shape

```
node scripts/<tool>/index.mjs <subcommand> [options]
```

where `<tool>` is `claude-code`, `codex`, or `opencode`. All three share the same five subcommands, meaning the same thing across all of them:

- `start` — launch a background session and return a session identifier.
- `send` — send a turn (prompt) to a session already started, keeping its conversational memory.
- `status` — check whether a session is alive and what state it's in.
- `stop` — tear down a session.
- `run` — one-shot mode: create a session, send one prompt, print the result, exit. No state persisted.

Exact flags, required options, and worked examples differ per tool: read the relevant reference before invoking.

- `references/claude-code.md`
- `references/codex.md`
- `references/opencode.md`

Entry points:

- `scripts/claude-code/index.mjs`
- `scripts/codex/index.mjs`
- `scripts/opencode/index.mjs`

## Operational rule: backgrounding `send` / `run`

`send` and `run` calls can take a while (they wait for a full agent turn, including any tool use and approval round trips). Invoke them via the Bash tool with `run_in_background: true` rather than polling: Claude Code's own harness tracks the background process and delivers a completion notification automatically when it exits. `start`, `status`, and `stop` return quickly and do not need backgrounding.
