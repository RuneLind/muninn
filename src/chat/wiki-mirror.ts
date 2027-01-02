/**
 * A wiki thread's turns in /chat (Discuss v2, PR 3). The Discuss engine
 * (`src/wiki/discuss-engine.ts`) sits below `src/chat/`, so each entry point
 * builds the mirror here and passes it in: the user message, the deltas, the
 * tool lines and the stored answer go to chat state with the thread's id, so a
 * popped-out /chat watches a pane turn live. No `status` event is published:
 * /chat shows no typing indicator for a wiki turn, only the streamed text and
 * tool lines, and learns from the thread read whether one still runs.
 *
 * Also /chat's own entry point: `POST /chat/conversations/:id/messages` on a
 * `kind = 'wiki'` thread runs {@link runWikiThreadTurnFromChat}, never
 * `processChatMessage`.
 */
import { getLog } from "../logging.ts";
import { toolLineText } from "../wiki/discuss-tool-line.ts";
import { getThreadById, type Thread } from "../db/threads.ts";
import { listAbandonedTurnMessages } from "../db/wiki-discuss-turns.ts";
import { parseDiscussBody, type DiscussEngine, type DiscussMirrorFactory, type DiscussRefusal } from "../wiki/discuss-engine.ts";
import { formatAnswerHtml } from "../web/answer-html.ts";
import { chatState } from "./state.ts";
import { loadChatConfig } from "./chat-config.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("chat", "wiki-thread");

/** The users /chat lists for a bot: the engine's check of a posted `userId`. */
export async function chatUsersFor(botName: string): Promise<{ id: string; name: string }[]> {
  return ((await loadChatConfig(botName))?.users ?? []).map((u) => ({ id: u.id, name: u.name }));
}

/** The turns this process mirrors and has not ended, by their question's message id. */
const mirrored = new Set<string>();

export function __forgetMirroredTurnsForTest(): void {
  mirrored.clear();
}

/**
 * Show the stored message of each turn that was closed as abandoned, as the
 * turn's own end would have: its process died, so no mirror does it. Left out:
 * a turn this process still runs (the machine slept past the bound) and ends
 * itself, one whose end the conversation holds (under its stored id, or its
 * turn when it could not be stored), and one the thread has a newer question
 * than: the message would stand below that question. The next read has it.
 */
export async function publishAbandonedTurns(turnIds: string[]): Promise<void> {
  for (const m of await listAbandonedTurnMessages(turnIds)) {
    const turnId = m.userMessageId;
    if (!turnId || mirrored.has(turnId)) continue;
    const convId = await chatState.botConversationId(m.userId, m.botName);
    if (chatState.conversationOwner(convId) !== m.userId) continue;
    const { messages } = chatState.getConversation(convId)!;
    if (messages.some((held) => held.id === m.id || held.turnId === turnId)) continue;
    const asked = messages.findLast((held) => held.sender === "user" && held.threadId === m.threadId);
    if (asked && asked.id !== turnId) continue;
    chatState.publishStreamClear(convId, m.threadId, turnId);
    chatState.addMessage(convId, { id: m.id, timestamp: Date.now(), sender: "bot", text: formatAnswerHtml(m.content), threadId: m.threadId, model: m.model, turnId });
  }
}

/** The mirror factory both entry points pass the engine. */
export function chatWikiMirror(): DiscussMirrorFactory {
  return async ({ userId, botName, threadId }) => {
    const conv = await chatState.findOrCreateBotConversation({ botName, userId });
    let turnId: string | undefined;
    // One mirror serves one turn. A connector can write on after its answer, and
    // nothing would take that text off the page again.
    let over = false;
    return {
      abandoned: publishAbandonedTurns,
      userMessage: (m) => {
        turnId = m.id;
        mirrored.add(m.id);
        chatState.addMessage(conv.id, { id: m.id, timestamp: m.createdAt, sender: "user", text: m.text, threadId });
      },
      delta: (text) => {
        if (!over) chatState.publishTextDelta(conv.id, text, threadId, turnId);
      },
      // The pane's words for the call (`label: detail`), which /chat's tool line splits.
      tool: (t) => {
        if (!over) chatState.publishToolStatus(conv.id, toolLineText(t), threadId, t.name, t.displayName, turnId);
      },
      answer: (m) => {
        over = true;
        if (turnId) mirrored.delete(turnId);
        chatState.publishStreamClear(conv.id, threadId, turnId);
        chatState.addMessage(conv.id, {
          id: m.id ?? crypto.randomUUID(), timestamp: Date.now(), sender: "bot", text: formatAnswerHtml(m.text), threadId, model: m.model, turnId,
          ...(m.id ? {} : { unstored: true as const }),
        });
      },
    };
  };
}

/**
 * A refusal from the pane's entry about the requester's own wiki thread (a
 * turn still running on it, or it was closed): /chat shows it as it shows a
 * refusal of its own send (a transient error event on the thread's owner's web
 * conversation; nothing is stored). The caller passes only a refusal the
 * engine marked `ownThread`. Addressed by the conversation's id, never created:
 * with no conversation in memory no /chat tab is showing the thread. PR 4.
 */
export async function publishWikiRefusal(threadId: string, message: string, reason?: string): Promise<void> {
  const thread = await getThreadById(threadId);
  if (!thread || thread.kind !== "wiki") return;
  const convId = await chatState.botConversationId(thread.userId, thread.botName);
  if (chatState.conversationOwner(convId) !== thread.userId) return;
  chatState.publishTransientError(convId, message, thread.id, reason);
}

/**
 * /chat's send on a wiki thread: an Explore turn on the engine, on the
 * thread's page or, for a trace thread, its key. The bot and
 * connector are the wiki's (`resolveWikiSynthesisBot`, D6): the body's
 * `connector` and the thread's `connector_id` are never read. A refusal is
 * published as a transient error event (never a stored row) and returned for
 * the route to answer; a started turn runs in the background, its events
 * reaching /chat through the mirror.
 */
export async function runWikiThreadTurnFromChat(opts: {
  engine: DiscussEngine;
  conversationId: string;
  thread: Thread;
  text: string;
  role: string;
  mirror?: DiscussMirrorFactory;
}): Promise<DiscussRefusal | { started: true; turnId: string }> {
  const { thread } = opts;
  const refused = (r: DiscussRefusal): DiscussRefusal => {
    // The refusal's reason rides along: /chat reads `closed` as the thread closed elsewhere.
    chatState.publishTransientError(opts.conversationId, r.body.error, thread.id, r.body.reason);
    return r;
  };
  // `wiki === ""` is the default root (the WIKI_DIR override, or a registry with
  // no default): what the engine stores when the pane names no wiki. Sent as no
  // wiki, it resolves the same way the pane's request did.
  if (thread.wiki === undefined || (!thread.relPath && !thread.traceKey)) {
    return refused({ refused: true, status: 409, body: { error: "this wiki thread has no page to discuss", reason: "no-page" } });
  }
  // The pane's body rules (the question's bound among them), as the pane would
  // send it; a trace thread (PR 6) sends its key, to the engine's trace branch.
  const target = thread.relPath ? { relPath: thread.relPath } : { traceKey: thread.traceKey };
  const body = parseDiscussBody({ wiki: thread.wiki || undefined, ...target, question: opts.text, discussionId: thread.id, mode: "explore" });
  if (typeof body === "string") return refused({ refused: true, status: 400, body: { error: body } });
  // `chat` on a trace thread too: `sent_from` counts where the reader typed.
  const started = await opts.engine.start({ role: opts.role, threadUser: thread.userId, mirror: opts.mirror ?? chatWikiMirror(), body, sentFrom: "chat" });
  if (started.refused) return refused(started);
  started
    // A failed turn's message, with the reason in it, reaches /chat through the mirror.
    .run(() => {})
    .catch((err) => log.error("wiki thread turn from /chat failed: {error}", { error: loggedError(err), threadId: thread.id }));
  return { started: true, turnId: started.turnId };
}
