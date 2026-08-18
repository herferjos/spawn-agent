# codex

A Node CLI that drives the `codex` CLI (OpenAI Codex CLI,
https://github.com/openai/codex) in **app-server mode**
(`codex app-server`) via its JSON-RPC-over-stdio protocol, instead of using
`codex exec`. It has 5 subcommands: `start`, `send`, `status`, `stop`, `run`.

Invoke it as:

```
node scripts/codex/index.mjs <subcommand> [options]
```

## 1. What this is and why it exists

Going through `codex exec` directly (codex's one-shot, non-interactive mode,
analogous to `opencode run`) has the same class of problem opencode's
`scripts/opencode/README.md` documents for `opencode run`: with no
TTY to prompt, a non-interactive invocation has nowhere to route an approval
prompt to, so a task that legitimately needs the model to run a shell
command or write a file outside what's pre-approved has no way to get a
real answer.

Going through `codex app-server` instead lets this script: create a thread,
send a prompt as a turn, receive pending-approval requests as they happen
(`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`)
over the same JSON-RPC connection, and answer them for real — replicating
the back-and-forth of a real interactive `codex` session, without the
auto-deny problem.

**Structural difference from opencode's harness, upfront:** opencode
communicates over HTTP+SSE, so `opencode serve` can be started DETACHED and
reconnected to from a separate later process. `codex app-server` speaks
JSON-RPC over the child process's own stdio — there is no confirmed way to
reconnect to an already-running instance from a different process (see § 5
for what was tried). So every subcommand here spawns its own **ephemeral**
`codex app-server` child tied to that one Node invocation, and multi-turn
memory across separate `send` calls is provided by codex's own on-disk
thread persistence (`thread/resume`) instead of a live server process. See
§ 5 for the full detail and what is/isn't confirmed about this.

## 2. Subcommands reference

```
start   --name <id> --dir <path> [--sandbox <mode>] [--approval-policy <policy>] [--model <id>] [--bin codex]
send    --name <id> --prompt "<text>" [--timeout 300] [--debug] [--no-progress] [--auto|--no-auto] [--on-approval ask|deny] [--on-question ask|deny]
status  --name <id>
stop    --name <id>
run     --dir <path> --prompt "<text>" [options] (one-shot mode)
```

- **`start`** — Registers a session under a `--name` you choose (dir,
  sandbox, approval policy, model), and persists that to disk. Spawns
  **no process** and creates **no codex thread yet** — see § 5 for why: a
  codex thread only becomes durable/resumable after its first completed
  turn, so actually creating it is deferred to the first `send`.
- **`send`** — Sends one turn (prompt) to the session identified by
  `--name`. On the very first `send` for a session, this is what actually
  calls `thread/start` and persists the resulting `threadId`; every `send`
  after that calls `thread/resume` with that `threadId` (CONFIRMED to
  restore full conversational memory from a completely separate process —
  see § 5). Prints to stdout ONLY the final text of THAT turn (never the
  trace or previous turns).
- **`status`** — Reports whether a session has a thread yet and, if so,
  resumes it (read-only) to report turn count / thread status / last turn
  status.
- **`stop`** — Best-effort archives the thread on codex's side
  (`thread/archive`) if one was ever created, and deletes the local state
  file. There is no live process to kill (see § 5).
- **`run`** — "One-shot" mode: spawns an ephemeral `codex app-server`,
  creates a thread, sends one turn, waits for the response, prints it,
  kills the process, and exits. No state persisted.

### Common options

| Flag                        | Meaning                                                                 |
| ---------------------------- | ------------------------------------------------------------------------ |
| `--model <id>`               | Codex model id, e.g. `gpt-5.6-terra` (omit to use codex's own config default) |
| `--dir <path>`                | Project working directory (thread cwd)                                 |
| `--name <id>`                 | Persistent session identifier (start/send/status/stop)                 |
| `--prompt <text>`             | Prompt (or pass it as the last positional argument)                    |
| `--sandbox <mode>`            | `read-only` \| `workspace-write` \| `danger-full-access` (start/run; omit for codex's default) |
| `--approval-policy <policy>`  | `untrusted` \| `on-request` \| `never` (start/run; omit for codex's default) |
| `--auto` / `--no-auto`        | Auto-accept `item/commandExecution` and `item/fileChange` approval requests (default: `--auto`) |
| `--on-approval <ask\|deny>`   | With `--no-auto`: prompt on stdin for a decision, or auto-decline (default: `ask`) |
| `--on-question <ask\|deny>`   | What to do with `item/tool/requestUserInput` prompts (default: `ask`)  |
| `--timeout <seconds>`         | Timeout for one turn (default: 300)                                    |
| `--debug`                     | Dumps raw JSON-RPC lines and startup logs to stderr                    |
| `--progress` / `--no-progress`| Short progress lines to stderr (default: `--progress`)                 |
| `--bin <path>`                | Path to the codex binary (default: `"codex"`)                          |

## 3. Usage examples

### Multi-turn (start + several send + status + stop)

```
node scripts/codex/index.mjs start --name demo --dir /path/to/project
node scripts/codex/index.mjs send --name demo --prompt "remember the number 42"
node scripts/codex/index.mjs send --name demo --prompt "what number did I tell you before?"
node scripts/codex/index.mjs status --name demo
node scripts/codex/index.mjs stop --name demo
```

### One-shot (`run`)

```
node scripts/codex/index.mjs run \
  --dir /path/to/project \
  --sandbox workspace-write \
  --approval-policy untrusted \
  --prompt "do X"
```

## 4. stdout/stderr discipline

Hard rule across ALL subcommands: stdout never mixes progress/trace output
with the result. Same design as opencode's harness:

- In `send` and `run`, stdout carries ONLY the final text of the assistant's
  response (nothing else, this doesn't change with any flag). All
  operational info goes to stderr.
- In `start`, what's printed to stdout (a single JSON line with
  `name`/`threadId`, the latter `null` until the first `send`) is
  OPERATIONAL startup information, not "an assistant's response".
- In `status` and `stop`, stdout carries a human-readable plain-text
  summary/confirmation.

By default (`--progress`, on unless `--no-progress` is passed), `send` and
`run` write a compact line per relevant notification/request to stderr
(turn start/finish, tool use, pending approval and its resolution), like
`[+12s] tool: exec "npm test"`, so long-running turns visibly stay alive
without needing `--debug`. Use `--no-progress` for total silence until the
final result.

With `--debug`, every raw JSON-RPC line (both directions) is ALSO dumped to
stderr via `makeConnection`'s own logging, in addition to `codex app-server`'s
own stderr output. Lines that describe an ACTION taken by this script (e.g.
which decision was sent for an approval) are still printed even with
`--debug` on, same rationale as opencode's `progressLog` (see the comment
next to it in `logging.mjs`).

## 5. Protocol shape notes — what's confirmed vs. not confirmed

This section is the load-bearing one for this harness: `codex app-server`
is explicitly marked `[experimental]` and undocumented in prose, so
everything below was established either by generating the app-server's own
protocol schema (`codex app-server generate-json-schema` /
`generate-ts`, both real subcommands of the installed `codex` 0.147.0
binary — these emit the actual Rust-derived JSON Schema / TypeScript types
for every request/response/notification the server can send) or by
black-box testing: spawning the real binary, sending real JSON-RPC
messages, and inspecting real responses.

### 5.1 Transport — CONFIRMED

Plain **newline-delimited JSON** on the child process's stdio (spawn
`codex app-server` with piped stdio, one JSON object per line on each
side). No `Content-Length` header framing (unlike LSP), and no
`"jsonrpc":"2.0"` field on the wire. Verified by spawning the real binary
and sending a raw `initialize` request by hand.

### 5.2 Handshake and thread/turn lifecycle — CONFIRMED

Verified end to end against a real `codex` 0.147.0 binary, including the
full approval round trip:

1. `{id, method:"initialize", params:{clientInfo:{name, version}}}` →
   `{id, result:{userAgent, codexHome, platformFamily, platformOs}}`. No
   client `"initialized"` notification is required afterward (tested
   without sending one; thread/start worked immediately).
2. `{id, method:"thread/start", params:{cwd, sandbox?, approvalPolicy?, model?}}`
   → `{id, result:{thread:{id, ...}}}`. `sandbox` accepts
   `"read-only" | "workspace-write" | "danger-full-access"`; `approvalPolicy`
   accepts `"untrusted" | "on-request" | "never"` (also a `{granular:{...}}`
   object form exists in the schema, not used by this harness).
3. `{id, method:"turn/start", params:{threadId, input:[{type:"text", text}]}}`
   → `{id, result:{turn:{id, status:"inProgress", ...}}}`.
4. A stream of notifications follows (`method`, no `id`):
   `thread/started`, `thread/status/changed`, `turn/started`,
   `item/started`, `item/agentMessage/delta` (incremental text, ignorable —
   the complete text arrives on `item/completed` and again in
   `turn/completed`), `item/completed`, `thread/tokenUsage/updated`,
   `turn/diff/updated`, `hook/started`/`hook/completed`, and finally
   `turn/completed`.
5. `turn/completed`'s `params.turn.items` is a "summary" view of the turn's
   items. An `agentMessage` item's `phase` is `"commentary"` for
   intermediate remarks (e.g. "I'll run the requested command now") and
   `"final_answer"` for the actual response — this harness extracts only
   `phase:"final_answer"` text as the turn's result (falling back to any
   `agentMessage` item if none is marked `final_answer`, which was never
   observed in testing).
6. `thread/resume` (`{id, method:"thread/resume", params:{threadId}}` →
   `{id, result:{thread:{..., turns:[...]}}}`) **from a completely separate
   process** restores the full turn history and the model's conversational
   memory — verified with a "remember a secret word" / "what was the secret
   word" two-process test that returned the correct word.

### 5.3 A thread only becomes durable after its first completed turn — CONFIRMED

`thread/start` alone, with no turn ever sent, does **not** write a
resumable rollout file to disk (`~/.codex/sessions/.../rollout-*.jsonl`):
tested by calling `thread/start`, killing the process immediately, and
finding no rollout file on disk for that `threadId` — a subsequent
`thread/resume` for it fails with `"no rollout found for thread id ..."`
(JSON-RPC error code -32600). This is why `start` in this harness does not
eagerly call `thread/start` — see § 1 and `commands.mjs`'s `cmdStart`.

### 5.4 Approval round trip — CONFIRMED

`item/commandExecution/requestApproval` and `item/fileChange/requestApproval`
arrive as JSON-RPC **requests from the server** (both `id` and `method`
present, not a notification), mid-turn, and the turn stays blocked until
answered. Verified live: asked codex (sandbox `workspace-write`,
approval-policy `untrusted`) to create a file; a real
`item/fileChange/requestApproval` request arrived; this harness responded
`{id, result:{decision:"accept"}}`; the file was actually written and the
turn completed successfully with the file's content as expected. Decision
enum values (from the generated schema):

- `item/commandExecution/requestApproval` response: `"accept"` |
  `"acceptForSession"` | `{acceptWithExecpolicyAmendment:{...}}` |
  `{applyNetworkPolicyAmendment:{...}}` | `"decline"` | `"cancel"`.
- `item/fileChange/requestApproval` response: `"accept"` |
  `"acceptForSession"` | `"decline"` | `"cancel"`.

This harness only ever sends the plain `"accept"` / `"decline"` strings
(the amendment-object variants change future approval behavior for the
whole thread, out of scope for a one-off subagent turn).

The server's own request-id counter is a **separate namespace** from this
harness's own `call()` ids (the first server request observed in testing
had `id: 0`) — `codex-client.mjs`'s `makeConnection` tracks them
independently and just echoes back whatever `id` the server sent.

### 5.5 What remains UNCONFIRMED

- **`item/permissions/requestApproval`** — present in the generated
  `ServerRequest` schema, but never observed live in this harness's
  testing (only `item/commandExecution/requestApproval` and
  `item/fileChange/requestApproval` fired for the prompts tried). Its
  response shape is notably NOT the simple `{decision}` enum the other two
  use — it's `{permissions, scope, strictAutoReview}` per the generated
  schema. `codex-event-stream.mjs`'s `respondPermissionsApproval` handles
  it best-effort (echoes back the requested `permissions` with a guessed
  `scope:"once"`) and logs a loud warning if it ever fires — check with
  `--debug` if you hit this in practice and adjust.
- **`item/tool/requestUserInput`** — confirmed to exist in the generated
  schema (`ToolRequestUserInputParams`/`...Response`, requires an
  `answers` array in response) as the genuine "question to the user"
  concept, but never observed live either. Handled via `--on-question`,
  answering with raw stdin text per question (or empty strings if
  `--on-question deny`) — the exact expected answer shape per question type
  is unconfirmed.
- **Legacy `applyPatchApproval` / `execCommandApproval`** — still present
  in the generated `ServerRequest` union alongside the newer `item/*`
  methods, never observed live (every approval-triggering prompt tried
  fired the `item/*` variant instead). Their response shape uses a
  DIFFERENT decision enum (`"approved"`/`"denied"`, not `"accept"`/
  `"decline"`) per the generated schema. Handled defensively in
  `codex-event-stream.mjs`'s `respondLegacyApproval`, logging a warning if
  it ever fires.
- **Cross-process persistence via a live daemon/socket — attempted, NOT
  used.** `codex app-server --listen unix://PATH` does start and accept
  connections (confirmed: the listening socket appears, `netstat`/`nc`-style
  connect succeeds), and `codex app-server proxy --sock PATH` (documented
  as "Proxy stdio bytes to the running app-server control socket") does
  spawn and stay alive without erroring. But neither a raw newline-JSON
  write to that unix socket nor going through `codex app-server proxy` ever
  produced a working `initialize` response within reasonable waiting time
  in this harness's testing — the control socket evidently speaks a
  different framing (`--ws-auth`/`--ws-token-*` flags on `app-server`
  strongly suggest a WebSocket-shaped protocol even over `unix://`, not
  plain JSON lines) that wasn't reverse-engineered in the time budgeted for
  this task. This harness deliberately does NOT use that path — it relies
  instead on the CONFIRMED `thread/resume`-from-a-fresh-process mechanism
  (§ 5.2 point 6) for cross-invocation persistence, which needs no live
  daemon at all. If a future revision wants a true low-latency persistent
  daemon (skipping the ~2-8s `codex app-server` cold-start on every `send`),
  this socket protocol is the place to pick the investigation back up.
- **`GET`-equivalent thread metadata for `status`** — `thread/resume`'s
  response shape is used tolerantly (`thread.turns.length`, `thread.model`,
  `thread.status.type`, last turn's `status`) without assuming every field
  is always present, the same tolerant-parsing spirit as opencode's
  `status` implementation.

### 5.6 Why `codex app-server` over `codex exec --json`, explicitly

The task that motivated this harness explicitly allows falling back to
`codex exec --json` (codex's one-shot, JSONL-to-stdout mode, structurally
the same non-interactive-auto-deny problem `opencode run` has) if
`app-server` proved too unstable to drive reliably. It did not: every
confirmed behavior in § 5.2–5.4 above, including the full approval round
trip, was reproduced reliably across multiple separate live test runs
against the real binary. `codex exec --json` was not adopted — it was not
needed. The only real shortfall found was the cross-process live-daemon
question in § 5.5, which doesn't block the core "answer real approval
prompts non-interactively" goal this harness exists for, since
`thread/resume` covers persistence instead.

## 6. How a Claude Code session should invoke this

The script itself has no notification hook into Claude Code — it's a plain
Node CLI, unaware of any harness. Don't try to add one.

- **`send` / `run`** (can take up to `--timeout` seconds, default 300s):
  invoke via the Bash tool with `run_in_background: true`. Claude Code's
  harness tracks the background process and delivers a task notification
  automatically when it exits — no polling needed, no script changes
  needed.
- **`start` / `status` / `stop`**: these return quickly, no backgrounding
  needed.
- For **live intermediate progress** (not just a final-result
  notification) during a long `send`/`run`: use the `Monitor` tool against
  the stderr of the actual running `send`/`run` process (the one
  backgrounded via the Bash tool), filtering for the `[+Ns] ...` progress
  lines `progressLog()` in `logging.mjs` emits when `--progress` is on
  (default). This is optional — a plain `run_in_background` completion
  notification is enough for most cases.
- **State files** live at `os.tmpdir()/codex-state/<name>.json` (`start`
  writes them, `send` updates them with the threadId on first use,
  `status`/`stop` read them) — check here if something seems stuck. `stop`
  cleans them up. Unlike opencode's state file, there is no `pid`/`port` to
  check liveness of — see § 5.

## 7. Requirements

- The `codex` binary installed and available on PATH (or use `--bin` to
  point at a specific path). Developed and tested against `codex-cli
  0.147.0`; the app-server protocol is explicitly `[experimental]` and
  unversioned in its wire format, so a materially different codex version
  may need the shapes in § 5 re-verified.
- A configured provider/API key (see `codex login` or the project's
  `~/.codex/config.toml`) — this script does not manage credentials.

## 8. File layout

| File                       | Contents                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.mjs`                 | Shebang, short header pointing here, argv/subcommand parsing entrypoint, `main()` dispatch. This is the file you actually invoke.                          |
| `cli.mjs`                   | `parseArgs`, `KNOWN_SUBCOMMANDS`, `USAGE` text, `usageExit`, and `--sandbox`/`--approval-policy`/`--on-approval`/`--on-question` validation helpers.        |
| `logging.mjs`                | `log`, `debugLog`, `errorLog`, `progressLog`, `elapsedSeconds`, plus the shared mutable runtime state (`args`, `streamStartTime`, `rl`) other modules read/write. |
| `state-file.mjs`             | `STATE_DIR`, `ensureStateDir`, `statePathFor`, `logPathFor`, `readState`, `writeState`, `deleteState`. No `isPidAlive` — see § 5/6.                          |
| `codex-client.mjs`           | `spawnCodexAppServer`, `makeConnection` (JSON-RPC framing + request/response correlation + server-request dispatch), `initialize`, `threadStart`, `threadResume`, `threadArchive`, `turnStart`, `killChild`. |
| `codex-event-stream.mjs`     | `askUserViaStdin`, the approval/user-input response helpers, `runOneTurn` (per-turn orchestration: dispatch notifications/server-requests until `turn/completed`, extract the final answer). |
| `commands.mjs`               | `cmdRun`, `cmdStart`, `cmdSend`, `cmdStatus`, `cmdStop` — the 5 subcommand implementations.                                                                  |
| `README.md`                  | This file.                                                                                                                                                  |
