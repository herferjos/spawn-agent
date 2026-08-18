// scripts/agents/codex/codex-event-stream.mjs
//
// JSON-RPC notification/server-request dispatch and per-turn orchestration:
// reacting to `item/*` progress notifications, answering
// `item/commandExecution/requestApproval` / `item/fileChange/requestApproval`
// / `item/tool/requestUserInput` (and, best-effort, the less-confirmed
// `item/permissions/requestApproval` and legacy `applyPatchApproval` /
// `execCommandApproval`) server-initiated requests, and driving one full
// turn (turn/start -> wait for turn/completed -> return the final
// agentMessage text). See README.md § 5 for what is confirmed vs. not about
// each of these shapes.

import { createInterface } from 'node:readline';
import {
  log,
  debugLog,
  errorLog,
  progressLog,
  rl,
  setRl,
  setStreamStartTime,
} from './logging.mjs';
import { turnStart } from './codex-client.mjs';

// ---------------------------------------------------------------------------
// 1. Real questions to the user (--on-question ask): reading from stdin
// ---------------------------------------------------------------------------

export function askUserViaStdin(questionText) {
  if (!rl) {
    setRl(createInterface({ input: process.stdin, output: process.stderr }));
  }
  process.stderr.write(`\n[codex] QUESTION FROM THE ASSISTANT:\n${questionText}\n> `);
  return new Promise((resolve) => {
    rl.question('', (answer) => resolve(answer));
  });
}

// ---------------------------------------------------------------------------
// 2. Approval decisions
// ---------------------------------------------------------------------------
//
// CONFIRMED (live round-trip test against codex 0.147.0, see README.md § 5):
// `item/commandExecution/requestApproval` and `item/fileChange/requestApproval`
// arrive as JSON-RPC REQUESTS from the server (not notifications) and expect
// a response shaped `{ decision: <enum> }`. Decision enum values, taken from
// the app-server's own generated schema
// (`codex app-server generate-json-schema`):
//   - commandExecution: "accept" | "acceptForSession" |
//     { acceptWithExecpolicyAmendment: {...} } |
//     { applyNetworkPolicyAmendment: {...} } | "decline" | "cancel"
//   - fileChange: "accept" | "acceptForSession" | "decline" | "cancel"
// This harness only ever sends the plain string decisions ("accept" /
// "decline"); the amendment-object variants are not used (an amendment
// changes future approval behavior for the whole thread/session, out of
// scope for a "one-off subagent turn" harness).
async function respondCommandOrFileApproval({ conn, id, description, auto, onApproval }) {
  if (auto) {
    progressLog(`auto-approving "${description}" (id=${id}) with decision="accept"`, {
      always: true,
    });
    conn.respond(id, { decision: 'accept' });
    return;
  }
  if (onApproval === 'ask') {
    const answer = await askUserViaStdin(
      `Pending approval: ${description}\n(type a decision, e.g. "accept"/"decline", blank = accept)`,
    );
    const decision = answer.trim() || 'accept';
    conn.respond(id, { decision });
    progressLog(`approval resolved (user decision="${decision}"): ${description}`, {
      always: true,
    });
    return;
  }
  progressLog(`auto-declining "${description}" (id=${id}) with decision="decline"`, {
    always: true,
  });
  conn.respond(id, { decision: 'decline' });
}

// UNCONFIRMED response shape (see README.md § 5): `PermissionsRequestApprovalResponse`
// is NOT the simple `{ decision }` enum the other two use — its schema shows
// `{ permissions, scope, strictAutoReview }`, and this harness never
// observed the server actually send this request type in testing (only
// `item/commandExecution/requestApproval` and `item/fileChange/requestApproval`
// fired for the prompts tried). Best-effort: echo back the requested
// `permissions` unchanged with a conservative `scope: "once"` guess, and log
// loudly so a real occurrence is easy to notice and fix.
async function respondPermissionsApproval({ conn, id, params, auto }) {
  log(
    `WARNING: received "item/permissions/requestApproval" (id=${id}) — this harness's handling of it is UNCONFIRMED (see README.md § 5). Responding best-effort. Raw params: ${JSON.stringify(params)}`,
  );
  if (!auto) {
    conn.respondError(id, -32000, 'permissions approval declined (--no-auto, unconfirmed handler)');
    return;
  }
  try {
    conn.respond(id, { permissions: params?.permissions ?? {}, scope: 'once' });
  } catch (error) {
    errorLog('failed responding to item/permissions/requestApproval', error);
  }
}

// `item/tool/requestUserInput`: a genuine "question to the user" concept
// (distinct from the approval prompts above), CONFIRMED to exist in the
// app-server's generated schema (`ToolRequestUserInputParams`/`...Response`)
// though not observed live in this harness's testing. Response requires an
// `answers` array; the exact per-question answer shape is unconfirmed, so
// this harness answers with the raw text typed at the stdin prompt (or an
// empty string when auto-denying), one answer per question in order.
async function respondUserInput({ conn, id, params, onQuestion }) {
  const questions = Array.isArray(params?.questions) ? params.questions : [];
  if (onQuestion === 'deny') {
    progressLog(`auto-denying user-input request (--on-question deny, id=${id})`, {
      always: true,
    });
    conn.respond(id, { answers: questions.map(() => '') });
    return;
  }
  const answers = [];
  for (const question of questions) {
    const text = typeof question === 'string' ? question : JSON.stringify(question);
    // eslint-disable-next-line no-await-in-loop -- questions must be asked in order.
    const answer = await askUserViaStdin(text);
    answers.push(answer);
  }
  conn.respond(id, { answers });
  progressLog(`user-input request resolved (id=${id})`, { always: true });
}

// Legacy methods (`applyPatchApproval` / `execCommandApproval`): still
// present in the app-server's generated `ServerRequest` union alongside the
// newer `item/*` methods, but never observed live in this harness's testing
// (every prompt tried triggered the `item/*` variants instead — see
// README.md § 5). Their response shape uses a DIFFERENT decision enum
// ("approved", not "accept") per the generated schema. Handled defensively,
// best-effort, in case a different codex config ever routes through them.
async function respondLegacyApproval({ conn, id, method, auto, onApproval }) {
  log(
    `WARNING: received legacy approval method "${method}" (id=${id}) — UNCONFIRMED live, best-effort handling (see README.md § 5).`,
  );
  if (auto || onApproval === 'ask') {
    conn.respond(id, { decision: 'approved' });
  } else {
    conn.respond(id, { decision: 'denied' });
  }
}

// ---------------------------------------------------------------------------
// 3. Final-text extraction from a completed turn
// ---------------------------------------------------------------------------
//
// CONFIRMED shape (see README.md § 5): `turn/completed`'s `turn.items` is a
// "summary" view containing (at least) the turn's `agentMessage` items. An
// agent message's `phase` is `"commentary"` for intermediate remarks (e.g.
// "I'll run the requested command now") and `"final_answer"` for the actual
// response to the prompt — only the latter is the text a caller of this
// harness wants. If no `final_answer` item is present (unexpected), fall
// back to any agentMessage item rather than returning nothing silently.
function extractFinalText(turn) {
  if (!Array.isArray(turn?.items)) return '';
  const finals = turn.items.filter(
    (item) => item?.type === 'agentMessage' && item?.phase === 'final_answer',
  );
  if (finals.length > 0) return finals.map((item) => item.text ?? '').join('');
  const anyMessage = turn.items.filter((item) => item?.type === 'agentMessage');
  return anyMessage.map((item) => item.text ?? '').join('');
}

// ---------------------------------------------------------------------------
// 4. One full turn: send turn/start, dispatch notifications/server-requests
//    until turn/completed, return the final text.
// ---------------------------------------------------------------------------

export async function runOneTurn({ conn, threadId, promptText, timeoutSec, auto, onApproval, onQuestion }) {
  setStreamStartTime(Date.now());

  let resolveFinal;
  const finalTextPromise = new Promise((resolve) => {
    resolveFinal = resolve;
  });

  const toolStatusByItemId = new Map();

  conn.setHandler((msg) => {
    // Server-initiated REQUEST: has both `id` and `method`.
    if (msg.id !== undefined && msg.method) {
      const { id, method, params } = msg;
      if (method === 'item/commandExecution/requestApproval') {
        const description = `exec: ${params?.command ?? params?.itemId ?? 'unknown command'}`;
        progressLog(`pending approval: ${description} (id=${id})`);
        respondCommandOrFileApproval({ conn, id, description, auto, onApproval }).catch((error) =>
          errorLog('error responding to commandExecution approval', error),
        );
        return;
      }
      if (method === 'item/fileChange/requestApproval') {
        const description = `file change (itemId=${params?.itemId ?? 'unknown'})`;
        progressLog(`pending approval: ${description} (id=${id})`);
        respondCommandOrFileApproval({ conn, id, description, auto, onApproval }).catch((error) =>
          errorLog('error responding to fileChange approval', error),
        );
        return;
      }
      if (method === 'item/permissions/requestApproval') {
        respondPermissionsApproval({ conn, id, params, auto }).catch((error) =>
          errorLog('error responding to permissions approval', error),
        );
        return;
      }
      if (method === 'item/tool/requestUserInput') {
        respondUserInput({ conn, id, params, onQuestion }).catch((error) =>
          errorLog('error responding to user-input request', error),
        );
        return;
      }
      if (method === 'applyPatchApproval' || method === 'execCommandApproval') {
        respondLegacyApproval({ conn, id, method, auto, onApproval }).catch((error) =>
          errorLog('error responding to legacy approval', error),
        );
        return;
      }
      // Unrecognized server-initiated request: respond with a JSON-RPC
      // error rather than leaving codex waiting forever on a reply.
      log(`WARNING: unhandled server request method "${method}" (id=${id}), replying with an error.`);
      conn.respondError(id, -32601, `unhandled server request method "${method}"`);
      return;
    }

    // Notification (method, no id).
    if (!msg.method) return;
    const { method, params } = msg;

    switch (method) {
      case 'turn/started':
        progressLog(`turn started${params?.turn?.id ? ` (turnId=${params.turn.id})` : ''}`);
        return;
      case 'item/started': {
        const item = params?.item;
        if (!item) return;
        if (item.id) toolStatusByItemId.set(item.id, item.type);
        if (item.type === 'commandExecution') {
          progressLog(`tool: exec "${item.command ?? ''}"`);
        } else if (item.type === 'fileChange') {
          progressLog(`tool: fileChange (${item.changes?.length ?? 0} file(s))`);
        } else if (item.type === 'reasoning') {
          progressLog('reasoning...');
        }
        return;
      }
      case 'item/completed': {
        const item = params?.item;
        if (!item) return;
        if (item.type === 'commandExecution') {
          progressLog(`tool: exec finished (exitCode=${item.exitCode ?? '?'})`);
        } else if (item.type === 'fileChange') {
          progressLog('tool: fileChange finished');
        } else if (item.type === 'agentMessage' && item.phase === 'commentary') {
          progressLog(`assistant: ${item.text}`);
        }
        return;
      }
      case 'turn/completed': {
        const turn = params?.turn;
        progressLog(`turn completed (status=${turn?.status ?? 'unknown'})`, { always: true });
        if (turn?.status && turn.status !== 'completed') {
          log(
            `WARNING: turn ended with status "${turn.status}"${turn.error ? `, error: ${JSON.stringify(turn.error)}` : ''}`,
          );
        }
        resolveFinal(extractFinalText(turn));
        return;
      }
      case 'error':
        errorLog('server-side "error" notification', JSON.stringify(params));
        return;
      case 'item/agentMessage/delta':
        // Incremental text fragments — not needed for final accumulation
        // (the complete text arrives on item/completed and turn/completed),
        // ignored here. Still dumped raw under --debug via makeConnection's
        // own debugLog of every incoming line.
        return;
      default:
        return;
    }
  });

  const turn = await turnStart(conn, { threadId, promptText });
  log(`turn sent (turnId=${turn.id}), waiting for the assistant response...`);

  let timeoutTimer;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutTimer = setTimeout(() => {
      reject(
        new Error(`${timeoutSec}s timeout reached without receiving "turn/completed"`),
      );
    }, timeoutSec * 1000);
  });

  try {
    const finalText = await Promise.race([finalTextPromise, timeoutPromise]);
    if (!finalText) {
      log(
        'WARNING: no final_answer agentMessage text was detected (possible mismatch in the expected shape, check with --debug).',
      );
    }
    return finalText ?? '';
  } finally {
    clearTimeout(timeoutTimer);
  }
}
