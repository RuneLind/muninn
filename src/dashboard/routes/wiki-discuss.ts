/**
 * `POST /api/wiki/discuss` — Discuss's wiki agent, the pane's entry point
 * (mimir plans muninn-wiki-discuss, muninn-wiki-discuss-v2). Body: the
 * handoff's (`{wiki, relPath, question, selection?, before?, after?, atStart?,
 * atEnd?, edge?, heading?}`) plus `discussionId?` (the page's live wiki
 * thread), `mode?` (`explore` | `edit`), `userId?`, and Discuss v3 P2's
 * `originTurnId?` (a card's follow-up), `held?` (a card's first turn's
 * DOM-order passage) and `sentFrom?` (`card` | `tab`), read by
 * `parseDiscussBody`; the body bound is `DISCUSS_BODY_MAX`. Answers an SSE stream: `turn`, `status`, `delta`,
 * `tool`, then `done` or `app_error`, then `end` (heartbeats between).
 *
 * The preflight and the turn are the Discuss engine's
 * (`src/wiki/discuss-engine.ts`), which /chat's send route runs too for a
 * `kind = 'wiki'` thread. Here: 403 role · 415 not JSON · 413 body too large ·
 * 400 a malformed body, then the engine's ladder, every refusal JSON before
 * the stream. The route builds the /chat mirror (`chatWikiMirror`), so a
 * popped-out /chat watches the pane's turn live.
 *
 * The turn runs to its end and is stored whether or not its reader is still
 * there: nothing in it reads the request's abort signal, and the stream's
 * writes are guarded. In the `wiki` route group, which `MUNINN_PROFILE=nais`
 * drops; admin-only by the zone model's default-deny too.
 *
 * Also here: «Continue in Claude Code» (`/api/wiki/discuss/continue`), the
 * page's thread read (`GET /api/wiki/discuss/thread`) and «Start over»
 * (`POST /api/wiki/discuss/thread/close`).
 */
import path from "node:path";
import type { Context, Hono, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { authMode } from "../../auth/policy.ts";
import { discoverAllBots } from "../../bots/config.ts";
import {
  getDiscussTurn,
  listClosedThreadMessages,
  listDiscussTurns,
  listPageOneShotTurns,
  listThreadMessagesWithTurns,
  markDiscussTurnHandedOver,
} from "../../db/wiki-discuss-turns.ts";
import { closeWikiThread, countClosedWikiThreads, getLiveWikiThread, getLiveWikiTraceThread, getThreadById, listClosedWikiThreads } from "../../db/threads.ts";
import { parseMentionKey } from "../../wiki/mention-key.ts";
import { mentionsKind } from "../../wiki/mentions.ts";
import { sha256 } from "../../utils/date-hash.ts";
import { DISCUSS_BODY_MAX } from "../../wiki/discuss-bounds.ts";
import { renderContinuePrompt } from "../../wiki/discuss-prompt.ts";
import {
  createDiscussEngine,
  discussUserPostable,
  parseDiscussBody,
  resolveDiscussBot,
  resolveDiscussBotHere,
  sharedDiscussEngine,
  TRACE_AUTH_REFUSAL,
  type DiscussEngine,
  type DiscussEngineDeps,
  type DiscussMirrorFactory,
} from "../../wiki/discuss-engine.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { getWikiIndex, readWikiText, resolveWikiRoot } from "../../wiki/store.ts";
import { chatWikiMirror, chatUsersFor, publishWikiRefusal } from "../../chat/wiki-mirror.ts";
import { requireJsonRequest } from "./json-request.ts";
import { isValidUuid } from "./route-utils.ts";
import { egressRefusal } from "./wiki-egress.ts";
import { WIKI_MENTIONS_PATH } from "./wiki-mentions.ts";

export {
  COPILOT_DISCUSS_TOOLS,
  copilotDiscussReach,
  DISCUSS_CONNECTOR_GRACE_MS,
  DISCUSS_HEARTBEAT_MS,
  DISCUSS_MAX_INFLIGHT,
  DISCUSS_STALE_RUNNING_MS,
  DISCUSS_SWEEP_MS,
  DiscussTurnTimeout,
  discussSurfaceKind,
  parseDiscussBody,
  startDiscussTurnSweep,
  stopDiscussTurnSweep,
  type DiscussBody,
  type DiscussStore,
} from "../../wiki/discuss-engine.ts";
export { wikiAgentRulesRefusal } from "../../wiki/discuss-agent.ts";

export const WIKI_DISCUSS_PATH = "/api/wiki/discuss";
/** «Continue in Claude Code» (P3): `{turnId}` → `{prompt, handedOverAt}`. */
export const WIKI_DISCUSS_CONTINUE_PATH = "/api/wiki/discuss/continue";
/** The page's wiki thread: `?wiki&relPath&userId?`. */
export const WIKI_DISCUSS_THREAD_PATH = "/api/wiki/discuss/thread";
/** «Start over»: `{threadId}` closes the live thread. */
export const WIKI_DISCUSS_THREAD_CLOSE_PATH = "/api/wiki/discuss/thread/close";
/** «Earlier discussions» bounds on the thread read: the newest closed threads,
 *  and the first messages of each (30 turns). A count bound, not a size bound:
 *  answers have no length cap. On the dev DB (2026-11-25, 4 turns) answers
 *  averaged 1,457 chars, which puts a full read near 10 × 30 × 1.5k ≈ 0.5 MB
 *  of answers, questions not counted. The payload says what it leaves out. */
export const DISCUSS_EARLIER_THREADS_MAX = 10;
export const DISCUSS_EARLIER_MESSAGES_MAX = 60;

export interface DiscussRouteDeps extends DiscussEngineDeps {
  /** The engine; default a new one over these deps, or the process's shared
   *  engine when no deps are given (so the cap covers /chat's entry too). */
  engine?: DiscussEngine;
  /** The /chat mirror; default `chatWikiMirror()`, null for none. */
  mirror?: DiscussMirrorFactory | null;
  /** Publishes a pane refusal on its thread to /chat (PR 4); default
   *  `publishWikiRefusal` when `mirror` is the default too, else none. */
  refusalMirror?: ((threadId: string, message: string, reason?: string) => Promise<void>) | null;
  /** The continue route's reads and its one write; default the DB's. */
  continueStore?: { get: typeof getDiscussTurn; list: typeof listDiscussTurns; handedOver: typeof markDiscussTurnHandedOver };
}

/** A turn's ledger row goes out once, on the first of its two messages (the
 *  tab builds a turn from the row, whichever message carries it). */
function turnOnFirstMessage<M extends { turn: { id: string } | null }>(messages: M[]): M[] {
  const sent = new Set<string>();
  return messages.map((m) => {
    if (!m.turn || !sent.has(m.turn.id)) {
      if (m.turn) sent.add(m.turn.id);
      return m;
    }
    return { ...m, turn: null };
  });
}

export function registerWikiDiscussRoute(app: Hono, config: Config, deps: DiscussRouteDeps = {}): void {
  const log = deps.log ?? getLog("wiki", "discuss");
  const chatUsers = deps.chatUsers ?? chatUsersFor;
  const engine =
    deps.engine ?? (Object.keys(deps).length === 0 ? sharedDiscussEngine(config, { chatUsers }) : createDiscussEngine(config, { ...deps, chatUsers }));
  const mirror = deps.mirror === undefined ? chatWikiMirror() : deps.mirror;
  const refusalMirror = deps.refusalMirror !== undefined ? deps.refusalMirror : deps.mirror === undefined ? publishWikiRefusal : null;

  const admin = async (c: Context, next: Next) => {
    if ((c.get("role") ?? "admin") !== "admin") return c.json({ error: "Discuss's wiki agent is for admins" }, 403);
    await next();
  };
  const gate = async (c: Context, next: Next) => {
    if ((c.get("role") ?? "admin") !== "admin") return c.json({ error: "Discuss's wiki agent is for admins" }, 403);
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    await next();
  };
  const limit = bodyLimit({
    maxSize: DISCUSS_BODY_MAX,
    onError: (c) => c.json({ error: `request body is larger than ${DISCUSS_BODY_MAX} bytes`, code: "too_large" }, 413),
  });

  app.post(WIKI_DISCUSS_PATH, gate, limit, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "body is not valid JSON" }, 400);
    }
    const body = parseDiscussBody(raw);
    if (typeof body === "string") return c.json({ error: body }, 400);

    // Where the reader typed it (migration 095): a key's turn is the Trace
    // card's, whatever the body says; else the body's `card`/`tab`, null when
    // it names none (a reader tab opened before the restart sends none).
    const sentFrom = body.traceKey !== undefined ? "trace" : (body.sentFrom ?? null);
    const started = await engine.start({ role: c.get("role") ?? "admin", body, sentFrom, ...(mirror ? { mirror } : {}) });
    if (started.refused) {
      // A popped-out /chat on this thread shows the refusal as /chat's own
      // entry does (a transient error event; nothing is stored). Only one the
      // engine marks as about the requester's own thread (`ownThread`: busy or
      // closed, after the thread was checked as theirs on this bot and page);
      // never one raised before that check, whose text the request controls.
      if (refusalMirror && started.ownThread) {
        await refusalMirror(started.ownThread, started.body.error, started.body.reason).catch((err) => log.warn("discuss refusal mirror failed: {error}", { error: String(err) }));
      }
      return c.json(started.body, started.status);
    }

    try {
      return streamSSE(c, async (stream) => {
        let gone = false;
        const emit = (event: string, data: unknown) => {
          if (gone) return;
          stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => {
            gone = true;
          });
        };
        const heartbeat = setInterval(() => emit("heartbeat", {}), 30_000);
        try {
          stream.onAbort(() => {
            gone = true;
            clearInterval(heartbeat);
            started.readerLeft();
          });
          await started.run(emit);
          if (!gone) await stream.writeSSE({ event: "end", data: "{}" }).catch(() => {});
        } finally {
          started.release();
          clearInterval(heartbeat);
        }
      });
    } catch (err) {
      started.release();
      throw err;
    }
  });

  // «Continue in Claude Code» (P3): the prompt that takes the discussion on to
  // Claude Code up to this turn, and the turn's `handed_over_at`. No model is
  // called; it carries the discuss route's guards anyway (admin, JSON, the
  // wiki's egress prologue), since it marks a row and hands a model-written
  // answer on. Refusals: 403 role · 415 · 413 · 400 body · 404 unknown turn ·
  // 404 the turn's wiki is not configured here · 403 `readonly` · 409 the turn
  // is still running · 500. A trace turn (no page) gets a prompt that names its
  // key, the wiki's root and how to list the key's mentions again.
  const contStore = deps.continueStore ?? { get: getDiscussTurn, list: listDiscussTurns, handedOver: markDiscussTurnHandedOver };
  const smallLimit = bodyLimit({
    maxSize: 1024,
    onError: (c) => c.json({ error: "request body is larger than 1024 bytes", code: "too_large" }, 413),
  });
  app.post(WIKI_DISCUSS_CONTINUE_PATH, gate, smallLimit, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "body is not valid JSON" }, 400);
    }
    const turnId = (raw as { turnId?: unknown } | null)?.turnId;
    if (typeof turnId !== "string" || !isValidUuid(turnId)) return c.json({ error: "turnId must be a uuid" }, 400);
    try {
      const turn = await contStore.get(turnId.toLowerCase());
      if (!turn) return c.json({ error: "no discuss turn with that id", reason: "unknown-turn" }, 404);
      const { entry, unknownWiki } = resolveWikiRequest(getWikiRegistry(), turn.wiki, undefined, process.env.WIKI_DIR);
      if (unknownWiki) return c.json({ error: `no wiki configured for "${turn.wiki}"` }, 404);
      const egress = egressRefusal(c, entry, unknownWiki);
      if (egress) return egress;
      if (turn.endState === "running") return c.json({ error: "the turn is still running; hand it over once it has ended", reason: "running" }, 409);
      const turns = (await contStore.list(turn.discussionId)).filter((t) => t.seq <= turn.seq);
      const pagePath = turn.relPath === null ? null : path.join(path.resolve(resolveWikiRoot(entry?.root)), turn.relPath);
      // A turn's lines were placed on the page it was stored with: against
      // another text they would name other lines of the file the prompt points at.
      const live = pagePath === null ? null : await readWikiText(pagePath).then(sha256, () => null);
      const trace =
        turn.traceKey === null
          ? null
          : {
              wiki: turn.wiki,
              root: path.resolve(resolveWikiRoot(entry?.root)),
              key: turn.traceKey,
              mentionsUrl: `${new URL(c.req.url).origin}${WIKI_MENTIONS_PATH}?wiki=${encodeURIComponent(turn.wiki)}&key=${encodeURIComponent(turn.traceKey)}`,
              // The mentions' own test, so the prompt's commands search the key the way the payload does.
              wholeKey: mentionsKind(turn.traceKey, await getWikiIndex({ root: entry?.root })) !== null,
            };
      const prompt = renderContinuePrompt({
        path: pagePath,
        trace,
        turns: turns.map((t) => ({ seq: t.seq, selection: t.selection, location: t.location, question: t.question, answer: t.answer, endState: t.endState, pageChanged: live !== t.pageHash })),
      });
      const marked = await contStore.handedOver(turn.id);
      log.info("discuss turn handed over on {wiki} {relPath}", { wiki: turn.wiki, relPath: turn.relPath, turnId: turn.id, seq: turn.seq, chars: prompt.length });
      return c.json({ prompt, chars: prompt.length, handedOverAt: marked?.handedOverAt ?? null });
    } catch (err) {
      log.error("discuss continue failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "could not build the prompt" }, 500);
    }
  });

  // The page's wiki thread (PR 4's pane reads it): the live thread, its
  // messages each joined to its ledger row (so an edit card has its turn id),
  // the page's closed threads («Earlier discussions»: the newest
  // DISCUSS_EARLIER_THREADS_MAX, each with its first DISCUSS_EARLIER_MESSAGES_MAX
  // messages and its total, `closedTotal` counting them all) and its old
  // one-shot turns (`thread_id IS NULL`, read-only). Calls no model, so no egress
  // prologue. Refusals: 403 role · 400 query · 404 unknown wiki or page · 503
  // `no-bot` · 422 `no-user` / `unknown-user` (the engine's user rule) · 500.
  // Beside `userId`: `userName` (its /chat name), `userChoosable` and `users`
  // (the bot's /chat users, empty unless choosable), for the tab's «as <name> ▾».
  // `?who=1` is the light read: those fields, `bot`, the live thread's id and
  // (since Discuss v3 P5) its messages with their turns; no closed list or one-shot turns.
  // `?closed=1` is the list-only read: `userId`, `bot`, `closed` (no messages) and `closedTotal`.
  //
  // `?traceKey=` in place of `relPath` reads a key's live trace thread (PR 6,
  // the Trace view): the thread and its messages; a trace has no closed list
  // or one-shot turns. 404 `trace-off` while `MUNINN_AUTH` is not `off`, then
  // 400 a bad key (the mentions route's rules).
  app.get("/api/wiki/discuss/thread", admin, async (c) => {
    const traceQ = c.req.query("traceKey");
    if (traceQ !== undefined) return traceThreadRead(c, traceQ);
    const relPathQ = c.req.query("relPath");
    if (!relPathQ?.trim() || relPathQ.length > 1024) return c.json({ error: "relPath is required" }, 400);
    const postedUser = c.req.query("userId");
    try {
      const { entry, unknownWiki, wiki } = resolveWikiRequest(getWikiRegistry(), c.req.query("wiki"), undefined, process.env.WIKI_DIR);
      if (unknownWiki) return c.json({ error: `no wiki configured for "${wiki || "(none)"}"` }, 404);
      const index = await getWikiIndex({ root: entry?.root });
      const meta = index?.resolveRelPath(relPathQ);
      if (!meta) return c.json({ error: `no wiki page for relPath "${relPathQ}"` }, 404);
      // Memoized when discovery is not injected: the light read runs on every
      // page navigation (`resolveDiscussBotHere`).
      const bot = (deps.bots ? resolveDiscussBot(entry, deps.bots()) : resolveDiscussBotHere(entry))?.bot;
      if (!bot) return c.json({ error: "no bot answers on this wiki here", reason: "no-bot" }, 503);
      const who = await engine.resolveUser(bot.name, postedUser || undefined);
      if ("refused" in who) return c.json(who.body, who.status);
      const wikiName = entry?.name ?? "";
      // The light read (Discuss v3 P1): the user fields (`userPostable`
      // among them, as on the full read), for the reader's «Runs as» line
      // before any turn, and the live thread's id. Since P5 also that thread's
      // messages with their turns (the Explained tab and the ✨ marks need
      // them on every page open), still without the closed list and the
      // one-shot turns, which can be large.
      if (c.req.query("who") === "1") {
        const live = await (deps.threads?.live ?? getLiveWikiThread)(who.userId, bot.name, wikiName, meta.relPath);
        const messages = live ? turnOnFirstMessage(await (deps.threads?.messages ?? listThreadMessagesWithTurns)(live.id)) : [];
        return c.json({ userId: who.userId, ...whoFields(who), thread: live ? { id: live.id } : null, bot: bot.name, messages });
      }
      // The list-only read (Discuss v3 P4): the page's closed threads without
      // their messages, for /chat's «Earlier discussions», which opens each one
      // in /chat itself. The same user rule and bounds as the full read.
      if (c.req.query("closed") === "1") {
        const [closed, closedTotal] = await Promise.all([
          listClosedWikiThreads(who.userId, bot.name, wikiName, meta.relPath, DISCUSS_EARLIER_THREADS_MAX),
          countClosedWikiThreads(who.userId, bot.name, wikiName, meta.relPath),
        ]);
        return c.json({
          userId: who.userId,
          bot: bot.name,
          closed: closed.map((t) => ({ id: t.id, name: t.name, createdAt: t.createdAt, closedAt: t.closedAt ?? null })),
          closedTotal,
        });
      }
      const thread = await getLiveWikiThread(who.userId, bot.name, wikiName, meta.relPath);
      const [messages, closed, closedTotal, oneShot] = await Promise.all([
        thread ? listThreadMessagesWithTurns(thread.id) : Promise.resolve([]),
        listClosedWikiThreads(who.userId, bot.name, wikiName, meta.relPath, DISCUSS_EARLIER_THREADS_MAX),
        countClosedWikiThreads(who.userId, bot.name, wikiName, meta.relPath),
        listPageOneShotTurns(wikiName, meta.relPath),
      ]);
      // «Earlier discussions» shows each closed thread's exchanges, read-only
      // (PR 4): role and content only, bounded, with each thread's total.
      const closedMessages = await listClosedThreadMessages(
        closed.map((t) => t.id),
        DISCUSS_EARLIER_MESSAGES_MAX,
      );
      const live = turnOnFirstMessage(messages);
      return c.json({
        userId: who.userId,
        ...whoFields(who),
        bot: bot.name,
        thread: thread ? { id: thread.id, name: thread.name, createdAt: thread.createdAt } : null,
        messages: live,
        closed: closed.map((t) => {
          const m = closedMessages.get(t.id) ?? { messages: [], total: 0 };
          return { id: t.id, name: t.name, createdAt: t.createdAt, closedAt: t.closedAt ?? null, messages: m.messages, messageTotal: m.total };
        }),
        closedTotal,
        oneShot,
      });
    } catch (err) {
      log.error("discuss thread read failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "could not read the thread" }, 500);
    }
  });

  /** The thread's user by name, whether the engine would take that id if it
   *  were posted (`userPostable`, from `resolveUser`'s own list whatever the
   *  auth mode: the client's only source for posting it), and whether the
   *  reader may choose another: only with `MUNINN_AUTH=off`, where the pane's
   *  `userId` picks the thread. On an authenticating instance no user list is
   *  sent and no picker shows. */
  function whoFields(who: { userId: string; username: string | null; users: { id: string; name: string }[] }): { userName: string | null; userPostable: boolean; userChoosable: boolean; users: { id: string; name: string }[] } {
    const choosable = (deps.authMode ?? authMode)() === "off";
    return { userName: who.username, userPostable: discussUserPostable(who.users, who.userId), userChoosable: choosable, users: choosable ? who.users : [] };
  }

  async function traceThreadRead(c: Context, raw: string): Promise<Response> {
    // Absent where a trace turn is refused: an instance that authenticates.
    if ((deps.authMode ?? authMode)() !== "off") return c.json(TRACE_AUTH_REFUSAL, 404);
    const key = parseMentionKey(raw);
    if ("error" in key) return c.json({ error: `traceKey: ${key.error}` }, 400);
    try {
      const { entry, unknownWiki, wiki } = resolveWikiRequest(getWikiRegistry(), c.req.query("wiki"), undefined, process.env.WIKI_DIR);
      if (unknownWiki) return c.json({ error: `no wiki configured for "${wiki || "(none)"}"` }, 404);
      const bot = resolveDiscussBot(entry, (deps.bots ?? discoverAllBots)())?.bot;
      if (!bot) return c.json({ error: "no bot answers on this wiki here", reason: "no-bot" }, 503);
      const postedUser = c.req.query("userId");
      const who = await engine.resolveUser(bot.name, postedUser || undefined);
      if ("refused" in who) return c.json(who.body, who.status);
      const thread = await getLiveWikiTraceThread(who.userId, bot.name, entry?.name ?? "", key.key);
      const messages = thread ? await listThreadMessagesWithTurns(thread.id) : [];
      const live = turnOnFirstMessage(messages);
      return c.json({ userId: who.userId, ...whoFields(who), bot: bot.name, traceKey: key.key, thread: thread ? { id: thread.id, name: thread.name, createdAt: thread.createdAt } : null, messages: live, closed: [], closedTotal: 0, oneShot: [] });
    } catch (err) {
      log.error("discuss trace thread read failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "could not read the thread" }, 500);
    }
  }

  // «Start over»: close the page's live thread; it stays readable and
  // deletable under «Earlier discussions». Refusals: 403 role · 415 · 413 ·
  // 400 body · 404 not a live wiki thread · 409 `busy` a turn still running on
  // it (the engine's own busy rule) · 500.
  app.post(WIKI_DISCUSS_THREAD_CLOSE_PATH, gate, smallLimit, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "body is not valid JSON" }, 400);
    }
    const threadId = (raw as { threadId?: unknown } | null)?.threadId;
    if (typeof threadId !== "string" || !isValidUuid(threadId)) return c.json({ error: "threadId must be a uuid" }, 400);
    try {
      const thread = await getThreadById(threadId.toLowerCase());
      if (!thread || thread.kind !== "wiki" || thread.closedAt !== undefined) return c.json({ error: "no live wiki thread with that id", reason: "unknown-thread" }, 404);
      // Closing mid-turn would leave the answer landing in a closed thread.
      // Checked, not locked: a turn started between this read and the close
      // still runs into the closed thread, as before this check.
      if (await engine.turnRunning(thread.id)) {
        return c.json({ error: "a turn is still running on this discussion; start over once it has ended", reason: "busy" }, 409);
      }
      const closed = await closeWikiThread(thread.id);
      log.info("discuss thread closed on {wiki} {relPath}", { wiki: thread.wiki, relPath: thread.relPath, threadId: thread.id, closed });
      return c.json({ closed });
    } catch (err) {
      log.error("discuss thread close failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "could not close the thread" }, 500);
    }
  });
}
