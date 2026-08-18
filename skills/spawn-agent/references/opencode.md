# opencode

A Node CLI that drives the `opencode` CLI (https://github.com/anomalyco/opencode, docs at
https://opencode.ai/docs) in **server mode** (`opencode serve`) via its HTTP API, instead of using
`opencode run`. It has 5 subcommands: `start`, `send`, `status`, `stop`, `run`.

Invoke it as:

```
node scripts/opencode/index.mjs <subcommand> [options]
```

## 1. What this is and why it exists

Going through `opencode run` directly has two known problems that make it unsuitable for
non-interactive, permission-requiring, or long agentic tasks:

- `opencode run` in a non-interactive context **auto-denies** `question` / `plan_enter` /
  `plan_exit` permission requests (see opencode issue
  [#13851](https://github.com/anomalyco/opencode/issues/13851)), which breaks any task that needs
  real permissions or questions answered mid-run.
- `opencode run --format json` has known **event-loss bugs** (issues
  [#31435](https://github.com/anomalyco/opencode/issues/31435),
  [#26855](https://github.com/anomalyco/opencode/issues/26855),
  [#2923](https://github.com/anomalyco/opencode/issues/2923)), so it isn't reliable for parsing
  the full trace of a run.

Going through `opencode serve` + its HTTP API instead lets this script: create a session, send the
prompt, receive pending-permission events over the event stream, and respond to those permissions
for real via `POST /session/:id/permissions/:permissionID` — replicating the back-and-forth of a
real interactive session, without either of the problems above.

## 2. Subcommands reference

```
start   --name <id> --dir <path> [--port <n>] [--bin opencode]
send    --name <id> --model <provider/model> --prompt "<text>" [--timeout 300] [--debug] [--no-progress]
status  --name <id>
stop    --name <id>
run     --model <provider/model> --dir <path> --prompt "<text>" [options] (one-shot mode)
```

- **`start`** — Launches a DETACHED `opencode serve` (stays alive after this Node process exits),
  creates a session, and persists its state (pid/port/sessionId/...) to disk under a `--name` you
  choose. Meant for long-lived, persistent chat sessions you'll send multiple turns to via `send`.
- **`send`** — Sends one turn (prompt) to a session already started with `start`, identified by
  `--name`. The model remembers the context of previous turns (it's the same opencode session).
  Prints to stdout ONLY the final text of THAT turn (never the trace or previous turns) and exits
  the Node process WITHOUT killing the server.
- **`status`** — Checks whether the `--name` server is still alive and the basic state of its
  session (busy/idle, title, etc. if the payload carries it).
- **`stop`** — Stops the `--name` server (SIGTERM, with SIGKILL fallback) and deletes its state
  file.
- **`run`** — "One-shot" mode (this script's ORIGINAL behavior before it had subcommands): starts
  an ephemeral server, creates a session, sends a prompt, waits for the response, prints it, kills
  the server, and exits.

### Common options

| Flag                           | Meaning                                                     |
| ------------------------------ | ----------------------------------------------------------- |
| `--model <provider/model>`     | E.g. `anthropic/claude-sonnet-4-20250514`                   |
| `--dir <path>`                 | Project working directory                                   |
| `--name <id>`                  | Persistent session identifier (start/send/status/stop)      |
| `--prompt <text>`              | Prompt (or pass it as the last positional argument)         |
| `--auto` / `--no-auto`         | Auto-approve pending permissions (default: `--auto`)        |
| `--on-question <ask\|deny>`    | What to do with real questions to the user (default: `ask`) |
| `--port <n>`                   | opencode server port (start/run; default: random 4096-5095) |
| `--timeout <seconds>`          | Timeout for one turn (default: 300)                         |
| `--debug`                      | Dumps raw SSE events and startup logs to stderr             |
| `--progress` / `--no-progress` | Short progress lines to stderr (default: `--progress`)      |
| `--bin <path>`                 | Path to the opencode binary (default: `"opencode"`)         |

## 3. Usage examples

### Multi-turn (start + several send + status + stop)

```
node scripts/opencode/index.mjs start --name demo --dir /path/to/project
node scripts/opencode/index.mjs send --name demo --model opencode/big-pickle --prompt "remember the number 42"
node scripts/opencode/index.mjs send --name demo --model opencode/big-pickle --prompt "what number did I tell you before?"
node scripts/opencode/index.mjs status --name demo
node scripts/opencode/index.mjs stop --name demo
```

### One-shot (`run`)

```
node scripts/opencode/index.mjs run \
  --model anthropic/claude-sonnet-4-20250514 \
  --dir /path/to/project \
  --prompt "do X"
```

## 4. stdout/stderr discipline

Hard rule across ALL subcommands: stdout never mixes progress/trace output with the result.

- In `send` and `run`, stdout carries ONLY the final text of the assistant's response (nothing
  else, this doesn't change with any flag). All operational info goes to stderr.
- In `start`, what's printed to stdout (a single JSON line with `name`/`port`/`pid`/`sessionId`)
  is NOT "an assistant's response" — it's operational startup information the calling process
  needs in order to do `send`/`status`/`stop` afterwards, so it makes sense for it to go to
  stdout here (unlike `send`/`run`, where stdout is only the model's response text).
- In `status` and `stop`, stdout carries a human-readable plain-text summary/confirmation (also
  not "an assistant's response").

By default (`--progress`, on unless `--no-progress` is passed), `send` and `run` write a compact
line per relevant SSE stream event to stderr (step start/finish, tool use, pending permission and
its resolution), like `[+12s] tool: read_file`, so long-running sessions visibly stay alive without
needing `--debug`. Use `--no-progress` for total silence until the final result.

With `--debug`, every raw SSE event is ALSO dumped to stderr (`JSON.stringify`) to inspect the
API's real shape. With `--debug` on, the short progress lines that describe an INCOMING event are
skipped (the same event's raw JSON is already more complete); lines that describe an ACTION taken
by the script are still printed. See the comment next to `progressLog` in `logging.mjs` for detail.

## 5. API shape notes — what's confirmed vs. not confirmed

The SSE event shape relevant to step-start/step-finish/text/tool is ALREADY CONFIRMED against a
real opencode instance (v1.17.20). In tested cases, the relevant top-level event is always
`"message.part.updated"` (with `"message.part.delta"` for incremental text fragments, ignorable
for final accumulation because the complete text always also arrives in a later
`"message.part.updated"` with `part.text` already complete). The real sub-type lives in
`event.properties.part.type`, in kebab-case: `"step-start"`, `"step-finish"`, `"text"`, `"tool"`,
`"reasoning"`. The step-finish reason lives in `event.properties.part.reason` (e.g. `"stop"` or
`"tool-calls"`), and a response can chain several messages (distinct `messageID`s, the second with
`parentID` pointing to the first) when tool calls are involved: only the `step-finish` with
`reason === "stop"` marks the real end of the response.

Also CONFIRMED (via `send` subcommand validation): opening a new SSE connection against a server
with previously processed turns does not deliver events from earlier turns — only events from the
point that connection opens — and the opencode session DOES remember conversational context across
separate `send` calls (previous-turn memory intact via the reused `sessionId`).

What remains UNCONFIRMED: the exact event name and enum for "pending permission" (what's the event
name? what are the valid `response` values in `POST /session/:id/permissions/:permissionID` —
`"once"`/`"allow"`/`"deny"`/`"always"`/`"reject"`?). It's still the original heuristic
(best-effort, tolerant parsing + `--debug`). The exact shape of `GET /session/:id` (used by
`status`) is also unconfirmed: parsed tolerantly, showing whatever is available without assuming
specific fields.

## 6. How a Claude Code session should invoke this

The script itself has no notification hook into Claude Code — it's a plain Node CLI, unaware of
any harness. Don't try to add one.

- **`send` / `run`** (can take up to `--timeout` seconds, default 300s): invoke via the Bash tool
  with `run_in_background: true`. Claude Code's harness tracks the background process and delivers
  a task notification automatically when it exits — no polling needed, no script changes needed.
- **`start` / `status` / `stop`**: these return quickly, no backgrounding needed.
- For **live intermediate progress** (not just a final-result notification) during a long
  `send`/`run`: use the `Monitor` tool against the stderr of the actual running `send`/`run`
  process (the one backgrounded via the Bash tool), filtering for the `[+Ns] ...` progress lines
  `progressLog()` in `logging.mjs` emits when `--progress` is on (default). This is optional — a
  plain `run_in_background` completion notification is enough for most cases. The session's log
  file (`logPathFor(name)` from `state-file.mjs`, at `os.tmpdir()/opencode-state/<name>.log`) does
  **not** receive these progress lines — it only captures `opencode serve`'s raw stdout/stderr, so
  it's useful for diagnosing a failed or stuck `start`, not for tracking live progress.
- **State files** live at `os.tmpdir()/opencode-state/<name>.json` (`start` writes them,
  `send`/`status`/`stop` read them) — check here if something seems stuck. `stop` cleans them up.

## 7. Requirements

- The `opencode` binary installed and available on PATH (or use `--bin` to point at a specific
  path).
- A configured provider/API key (see `opencode auth login` or the project's `opencode.json`) —
  this script does not manage credentials.

## 8. File layout

| File                  | Contents                                                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.mjs`           | Shebang, short header pointing here, argv/subcommand parsing entrypoint, `main()` dispatch. This is the file you actually invoke.                                 |
| `cli.mjs`             | `parseArgs`, `KNOWN_SUBCOMMANDS`, `USAGE` text, `usageExit`, `parseModelOrExit`, `validateOnQuestionOrExit`.                                                      |
| `logging.mjs`         | `log`, `debugLog`, `errorLog`, `progressLog`, `elapsedSeconds`, plus the shared mutable runtime state (`args`, `streamStartTime`, `rl`) other modules read/write. |
| `state-file.mjs`      | `STATE_DIR`, `ensureStateDir`, `statePathFor`, `logPathFor`, `readState`, `writeState`, `deleteState`, `isPidAlive`.                                              |
| `opencode-client.mjs` | `waitForServerReady`, `spawnInlineServer`, `spawnDetachedServer`, `createSession`, `fetchSessionInfo`, `sendPromptAsync`, `respondToPermission`.                  |
| `event-stream.mjs`    | `askUserViaStdin`, `consumeEventStream`, `makeEventHandler`, `runOneTurn`.                                                                                        |
| `commands.mjs`        | `cmdRun`, `cmdStart`, `cmdSend`, `cmdStatus`, `cmdStop` — the 5 subcommand implementations.                                                                       |
| `README.md`           | This file.                                                                                                                                                        |
