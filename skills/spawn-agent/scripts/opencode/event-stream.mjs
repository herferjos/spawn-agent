// scripts/agents/opencode/event-stream.mjs
//
// SSE event stream consumption and per-turn orchestration: reading
// GET /event, dispatching permission/text/tool events, and driving one full
// turn (send prompt -> wait for step-finish reason="stop" -> return text).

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
import { sendPromptAsync, respondToPermission } from './opencode-client.mjs';

// ---------------------------------------------------------------------------
// 1. Real questions to the user (--on-question ask): reading from stdin
// ---------------------------------------------------------------------------

export function askUserViaStdin(questionText) {
  if (!rl) {
    setRl(createInterface({ input: process.stdin, output: process.stderr }));
  }
  process.stderr.write(
    `\n[opencode] QUESTION FROM THE ASSISTANT:\n${questionText}\n> `,
  );
  return new Promise((resolve) => {
    rl.question('', (answer) => resolve(answer));
  });
}

// ---------------------------------------------------------------------------
// 2. SSE event stream — basic manual parsing
// ---------------------------------------------------------------------------
//
// Expected format (standard SSE): `data: {...}\n\n` lines separating events.
// We accumulate text across chunks because an event can arrive split across
// several network chunks, and we only process complete lines terminated in
// '\n'.
//
// Each call opens a NEW connection to GET /event: only events from that
// point onward arrive, never the history of previous turns (confirmed in
// real tests against a server with previous turns already processed) — that
// is why `send` can open its own connection on every turn without dragging
// in text from past turns.
export async function consumeEventStream(baseUrl, signal, onEvent) {
  const res = await fetch(`${baseUrl}/event`, {
    headers: { accept: 'text/event-stream' },
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(
      `GET /event returned ${res.status} or has no readable body`,
    );
  }
  setStreamStartTime(Date.now());

  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIndex).trimEnd();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line.startsWith('data:')) continue;
      const jsonText = line.slice('data:'.length).trim();
      if (!jsonText) continue;
      let payload;
      try {
        payload = JSON.parse(jsonText);
      } catch (error) {
        debugLog('SSE line is not valid JSON, ignored:', jsonText);
        continue;
      }
      debugLog('raw SSE event:', JSON.stringify(payload));
      try {
        const shouldStop = await onEvent(payload);
        if (shouldStop) return;
      } catch (error) {
        errorLog('error processing SSE event', error);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Orchestration of event processing for ONE turn
// ---------------------------------------------------------------------------
//
// Text accumulation (confirmed shape, see README's API-shape-notes section):
// the relevant top-level event is always `"message.part.updated"`, with the
// real sub-type in `event.properties.part.type`. A response can chain
// SEVERAL messages (distinct `messageID`s, with `parentID` when tool calls
// are involved: a first message that ends in `step-finish` with `reason:
// "tool-calls"`, followed by another message with the final text response
// that ends in `step-finish` with `reason: "stop"`). That's why a single
// global buffer isn't enough: we keep `textByMessage: Map<messageID,
// Map<partID, text>>`, updating each `partID`'s entry with the most recent
// `part.text` every time a `message.part.updated` of type `"text"` arrives
// (the text already arrives complete on every update, no need to accumulate
// the `message.part.delta` events, which are ignored for this purpose). When
// the `step-finish` with `reason === "stop"` arrives, we take that event's
// `messageID` (`event.properties.part.messageID`) and concatenate, in
// insertion order, the text parts registered for that same `messageID` —
// normally just one. If there are none, the final result is an empty string
// and the existing "no text detected" warning is logged.
export function makeEventHandler({
  baseUrl,
  sessionId,
  onFinalText,
  auto,
  onQuestion,
}) {
  // messageID -> Map<partID, text> (most recent complete text for each
  // "text"-type part, in the internal Map's insertion order).
  const textByMessage = new Map();
  // callID -> last tool status seen, so we don't print a progress line for
  // every intermediate update of the same tool call (only the first time it
  // is seen and on each status transition).
  const toolStatusByCallId = new Map();

  function extractType(event) {
    return event?.type ?? event?.event ?? event?.name;
  }

  function extractProps(event) {
    return event?.properties ?? event?.data ?? event?.payload ?? event ?? {};
  }

  return async function handleEvent(event) {
    const type = extractType(event);
    const props = extractProps(event);

    if (type === 'server.connected') {
      log('connected to the opencode server event stream');
      return false;
    }

    // Pending-permission-type events. The exact event name is not
    // confirmed; we cover several plausible shapes seen in community
    // discussions/opencode PRs.
    const looksLikePermission =
      typeof type === 'string' && type.toLowerCase().includes('permission');
    if (looksLikePermission) {
      const permissionId =
        props?.permissionID ??
        props?.permissionId ??
        props?.id ??
        props?.permission?.id;
      const permissionSessionId =
        props?.sessionID ?? props?.sessionId ?? sessionId;
      const description =
        props?.title ??
        props?.description ??
        props?.tool ??
        JSON.stringify(props);

      if (!permissionId) {
        log(
          `WARNING: permission event without a recognizable id, ignored. Payload: ${JSON.stringify(event)}`,
        );
        return false;
      }

      progressLog(`pending permission: ${description} (id=${permissionId})`);

      const isQuestionType =
        typeof (props?.kind ?? props?.type) === 'string' &&
        ['question', 'plan_enter', 'plan_exit'].includes(
          props?.kind ?? props?.type,
        );

      if (isQuestionType && onQuestion === 'ask' && !auto) {
        askUserViaStdin(`${description}`).then((answer) => {
          respondToPermission(
            baseUrl,
            permissionSessionId,
            permissionId,
            answer,
          );
          progressLog(
            `permission resolved (user response="${answer}"): ${description}`,
            { always: true },
          );
        });
        return false;
      }
      if (isQuestionType && onQuestion === 'deny') {
        progressLog(
          `auto-denying question (--on-question deny): ${description}`,
          { always: true },
        );
        respondToPermission(baseUrl, permissionSessionId, permissionId, 'deny');
        return false;
      }

      if (auto) {
        progressLog(
          `auto-approving permission "${description}" (id=${permissionId}) with response="once"`,
          { always: true },
        );
        await respondToPermission(
          baseUrl,
          permissionSessionId,
          permissionId,
          'once',
        );
      } else if (onQuestion === 'ask') {
        const answer = await askUserViaStdin(
          `Pending permission: ${description}\n(type a response, e.g. "once"/"deny")`,
        );
        await respondToPermission(
          baseUrl,
          permissionSessionId,
          permissionId,
          answer || 'once',
        );
        progressLog(
          `permission resolved (user response="${answer || 'once'}"): ${description}`,
          { always: true },
        );
      } else {
        progressLog(
          `auto-denying permission (--no-auto and --on-question deny): ${description}`,
          { always: true },
        );
        await respondToPermission(
          baseUrl,
          permissionSessionId,
          permissionId,
          'deny',
        );
      }
      return false;
    }

    // From here on, confirmed shape (see README's API-shape-notes section):
    // the relevant event is always "message.part.updated", with the real
    // sub-type in event.properties.part.type (kebab-case). We ignore
    // "message.part.delta" for final-text accumulation (the complete text
    // always also arrives in a later "message.part.updated"), but it still
    // gets dumped under --debug via consumeEventStream's raw dump.
    if (type === 'message.part.updated') {
      const part = props?.part;
      if (!part) return false;
      const partType = part.type;

      if (partType === 'step-start') {
        progressLog(
          `step-start${part.messageID ? ` messageID=${part.messageID}` : ''}`,
        );
        return false;
      }

      if (partType === 'text') {
        const messageID = part.messageID;
        const partID = part.id;
        if (messageID && partID && typeof part.text === 'string') {
          let partsForMessage = textByMessage.get(messageID);
          if (!partsForMessage) {
            partsForMessage = new Map();
            textByMessage.set(messageID, partsForMessage);
          }
          // The text already arrives complete on every update (it's not a
          // delta), so we overwrite instead of concatenating.
          partsForMessage.set(partID, part.text);
        }
        return false;
      }

      if (partType === 'tool') {
        const toolName = part.tool ?? 'tool';
        const status = part.state?.status;
        const callId = part.callID;
        const lastStatus = callId ? toolStatusByCallId.get(callId) : undefined;
        // We only print a progress line the first time we see this callID
        // or when its status changes (pending -> running ->
        // completed/error), to avoid one line per identical intermediate
        // update.
        if (!callId || lastStatus !== status) {
          if (callId) toolStatusByCallId.set(callId, status);
          debugLog(`tool use detected: ${toolName} (${status ?? 'no status'})`);
          progressLog(`tool: ${toolName}${status ? ` (${status})` : ''}`);
        }
        return false;
      }

      if (partType === 'step-finish') {
        const reason = part.reason;
        const messageID = part.messageID;
        debugLog(
          `step-finish with reason="${reason}" messageID="${messageID}"`,
        );
        progressLog(`step-finish${reason ? ` reason=${reason}` : ''}`);
        if (reason === 'stop') {
          const partsForMessage = textByMessage.get(messageID);
          let finalText = '';
          let sawAnyText = false;
          if (partsForMessage && partsForMessage.size > 0) {
            finalText = Array.from(partsForMessage.values()).join('');
            sawAnyText = true;
          }
          onFinalText(sawAnyText ? finalText : '');
          return true; // signal to stop consuming the stream
        }
        // reason === "tool-calls" or another value: intermediate step (a
        // chained message may follow, with parentID pointing to this one),
        // keep listening.
        return false;
      }

      // "reasoning" or another sub-type not relevant to the final output.
      return false;
    }

    // "message.part.delta": incremental text fragments. Not needed for
    // final accumulation (see comment above), so ignored here; --debug
    // already dumps them raw if granular progress needs to be seen.
    if (type === 'message.part.delta') {
      return false;
    }

    // Any other unrecognized event type is ignored except in debug mode
    // (already dumped above via debugLog before reaching here).
    return false;
  };
}

// One full turn: opens its own SSE connection, sends the prompt, waits for
// step-finish with reason="stop" (or timeout), closes the connection, and
// returns the final text. Reused by `run` (ephemeral server) and `send`
// (against a persistent server already started with `start`).
export async function runOneTurn({
  baseUrl,
  sessionId,
  providerID,
  modelID,
  promptText,
  timeoutSec,
  auto,
  onQuestion,
}) {
  let resolveFinal;
  const finalTextPromise = new Promise((resolve) => {
    resolveFinal = resolve;
  });

  const handleEvent = makeEventHandler({
    baseUrl,
    sessionId,
    onFinalText: (text) => resolveFinal(text),
    auto,
    onQuestion,
  });

  const controller = new AbortController();

  // We start consuming the event stream BEFORE sending the prompt, so we
  // don't miss events that might arrive right at the start.
  const streamPromise = consumeEventStream(
    baseUrl,
    controller.signal,
    handleEvent,
  ).catch((error) => {
    errorLog('the SSE event stream ended with an error', error);
    resolveFinal(undefined);
  });

  await sendPromptAsync(baseUrl, sessionId, providerID, modelID, promptText);
  log('prompt sent, waiting for the assistant response...');

  let timeoutTimer;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutTimer = setTimeout(() => {
      reject(
        new Error(
          `${timeoutSec}s timeout reached without receiving step_finish with reason="stop"`,
        ),
      );
    }, timeoutSec * 1000);
  });

  try {
    const finalText = await Promise.race([finalTextPromise, timeoutPromise]);
    if (finalText === undefined || finalText === '') {
      log(
        'WARNING: no accumulated final text was detected (possible mismatch in the expected event shape, check with --debug).',
      );
    }
    return finalText ?? '';
  } finally {
    clearTimeout(timeoutTimer);
    try {
      controller.abort();
    } catch {
      // ignore
    }
    await streamPromise.catch(() => {});
  }
}
