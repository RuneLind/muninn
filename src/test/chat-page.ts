/**
 * The served /chat page against the REAL chat state, WebSocket handler, chat
 * routes, turn pipeline and test database. Only the model service, `/api/users`,
 * the browser's sockets and its clock are stand-ins.
 *
 * A file that uses it mocks the embedding module, so it needs its own process.
 * Never hand a DOM node to `expect`: printing one on a failure takes gigabytes and crashes Bun.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn } from "bun:test";
import { Window } from "happy-dom";
import { Hono } from "hono";
import type { ServerWebSocket } from "bun";
import { setupTestDb } from "./setup-db.ts";
import { getDb } from "../db/client.ts";
import * as messagesDb from "../db/messages.ts";
import { getOrCreateWikiThread, switchThread } from "../db/threads.ts";
import { finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } from "../db/wiki-discuss-turns.ts";
import { chatState } from "../chat/state.ts";
import { createChatRoutes } from "../chat/routes.ts";
import { chatWebSocket, wsDataFor, type ChatWsData } from "../chat/ws.ts";
import { chatWikiMirror } from "../chat/wiki-mirror.ts";
import { renderChatPage } from "../chat/views/page.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";

export const USER = "kari";
export const BOT = "ivar";
/** A second bot of the same server. */
export const BOT2 = "liv";
const config = { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 800; i++) {
    if (await ok()) return;
    await sleep(5);
  }
  throw new Error(`never happened: ${what}`);
}

// ── The model service: every request waits for the test to write its answer ──

export interface ModelTurn { say: (text: string) => void; end: () => void }
export const modelTurns: ModelTurn[] = [];
let model: ReturnType<typeof Bun.serve>;
export let bot: BotConfig;
let bots: BotConfig[];
let html = "";

/** Registers the hooks of a file that uses the page. `own` changes the bot, and runs before the tests. */
export function setupChatPage(own: () => Partial<BotConfig> | Promise<Partial<BotConfig>> = () => ({})): void {
  setupTestDb();

  beforeAll(async () => {
    model = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch: () => new Response(new ReadableStream({
        start(c) {
          const send = (s: string) => c.enqueue(new TextEncoder().encode(`data: ${s}\n\n`));
          modelTurns.push({
            say: (text) => send(JSON.stringify({ choices: [{ delta: { content: text } }] })),
            end: () => {
              send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
              send("[DONE]");
              c.close();
            },
          });
        },
      }), { headers: { "content-type": "text/event-stream" } }),
    });
    bot = { name: BOT, dir: "/nonexistent", persona: "You are Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "openai-compat", baseUrl: `http://127.0.0.1:${model.port}/v1`, model: "m", toolsDisabled: true, prompts: {}, ...(await own()) } as unknown as BotConfig;
    bots = [bot, { ...bot, name: BOT2 }];
    html = await renderChatPage();
  });
  afterAll(() => void model.stop(true));
  beforeEach(() => {
    chatState.clear();
    modelTurns.length = 0;
  });
  afterEach(async () => {
    await releaseInserts();
    for (const p of open.splice(0)) p.close();
    // Or the next test's TRUNCATE meets their queries, which can end in a deadlock.
    await Promise.race([Promise.allSettled(serving.keys()), sleep(3000)]);
    const left = [...serving.values()];
    serving.clear();  // or every later test of the file waits for them too
    if (left.length) throw new Error(`the routes still had not answered 3 s after the test: ${left.join(", ")}`);
  });
}

// ── The page ──────────────────────────────────────────────────────────────

export interface Call { method: string; url: string; body: Record<string, unknown> | undefined }
export interface PageOptions {
  url?: string;
  storage?: Record<string, string>;
  session?: Record<string, string>;
  /** The browser refuses the page its sessionStorage. */
  noSession?: boolean;
  /** What `/api/users` lists. */
  users?: { userId: string; username: string }[];
  /** An answer of the test's own in place of the server's; "hang" never answers,
   *  until the page's own time limit ends it; a promise of nothing holds the
   *  request back, and then the server answers. */
  answer?: (call: Call) => Response | Promise<Response | undefined> | "hang" | undefined;
  /** The page's first socket fails until the test says otherwise. */
  serverDown?: boolean;
  /** The page's clock stands still, and moves by `pass` and `wake` only. */
  stoppedClock?: boolean;
}
type WsEvent = { type: string; message?: { sender: string; text?: string } };

const open: { close: () => void }[] = [];
/** Requests the routes are still working on. */
const serving = new Map<Promise<Response>, string>();
export async function openPage(opts: PageOptions = {}) {
  const win = new Window({ url: opts.url ?? "http://localhost/chat", settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  let script = "";
  win.document.write(html
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<script[^>]*src=[^>]*><\/script>/g, "")
    .replace(/<script>([\s\S]*?)<\/script>/g, (_, s: string) => { script += s; return ""; }));
  const opened = script.replace("var conversations = {};", "var conversations = window.conversationsForTest = {};");
  if (opened === script) throw new Error("the page's conversations are declared in another way: fix this hook");
  for (const [k, v] of Object.entries(opts.storage ?? {})) win.localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(opts.session ?? {})) win.sessionStorage.setItem(k, v);
  if (opts.noSession) {
    const denied = (): never => { throw new DOMException("denied", "SecurityError"); };
    // `fs` is read by the header's own script, which a browser runs apart from the page's.
    Object.defineProperty(win, "sessionStorage", { value: { getItem: (k: string) => (k === "fs" ? null : denied()), setItem: denied, removeItem: denied } });
  }
  Object.defineProperty(win.location, "reload", { value: () => void page.reloads++ });

  const app = new Hono();
  app.get("/api/users", (c) => c.json({ users: opts.users ?? [{ userId: USER, username: "Kari" }] }));
  app.route("/chat", createChatRoutes(bots, config, {}));

  const serve = (url: string, request: RequestInit) => {
    const res = Promise.resolve(app.request(url, request));
    serving.set(res, `${request.method ?? "GET"} ${url}`);
    return res.finally(() => serving.delete(res));
  };

  const calls: Call[] = [];
  let closed = false;
  // The stopped clock, in page milliseconds.
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const timer = (fn: () => void, ms: number) => {
    const t = { at: now + ms, fn };
    timers.push(t);
    return t;
  };
  const takeDue = (upTo: number) => {
    const due = timers.filter((t) => t.at <= upTo).toSorted((a, b) => a.at - b.at);
    timers = timers.filter((t) => t.at > upTo);
    return due;
  };
  /** Requests the page waits for, but for those a test holds or lets hang. */
  let busy = 0;
  const settled = async () => {
    for (let quiet = 0; quiet < 3; ) {
      await sleep(1);
      quiet = busy ? 0 : quiet + 1;
    }
  };
  const page = {
    calls,
    settled,
    /** So many seconds go by on a stopped clock: each timer goes off at its time, and what it asks for is answered. */
    async pass(seconds: number) {
      const end = now + seconds * 1000;
      await settled();
      for (;;) {
        const next = Math.min(end, ...timers.map((t) => t.at));
        now = next;
        for (const t of takeDue(next)) {
          t.fn();
          await settled();
        }
        if (next === end && !timers.some((t) => t.at <= end)) return;
      }
    },
    /** The tab slept for so long: all that was due goes off at once, before anything is answered. */
    async wake(seconds: number) {
      now += seconds * 1000;
      for (const t of takeDue(now)) t.fn();
      await settled();
    },
    /** A thread read the server has answered but the page has not got yet. */
    heldReads: [] as (() => void)[],
    holdReads: false,
    /** Answers kept back after the server has given them, in order. */
    holdAnswer: null as ((c: Call) => boolean) | null,
    heldAnswers: [] as (() => void)[],
    /** What the page gets for an answer the server has given: another, or, when it throws, none. */
    instead: null as ((c: Call) => Response | undefined) | null,
    /** Thread reads the page has got. */
    landed: 0,
    /** Live frames kept back, in order. */
    holdFrame: null as ((e: WsEvent) => boolean) | null,
    heldFrames: [] as (() => void)[],
    sockets: [] as { drop: () => void; open: boolean }[],
    /** While false, a new socket fails before it opens and its probe of `/chat/me` is not answered. Every other request
     *  still is, also the `/chat/me` the page starts with. */
    serverUp: !opts.serverDown,
    /** The time limits of requests that hung, in page milliseconds. */
    limits: [] as number[],
    /** Requests the page has no answer to yet. */
    out: 0,
    /** Every request but `held` is answered, and what the page does with the answers is done. */
    async quiet(held = 0) {
      const until = Date.now() + 4000;
      for (let calm = 0; calm < 4; calm = page.out === held ? calm + 1 : 0) {
        if (Date.now() > until) throw new Error(`never quiet: ${page.out} requests are out, not ${held}; the last ones: ${calls.slice(-5).map((c) => `${c.method} ${c.url}`).join(", ")}`);
        await sleep(5);
      }
    },
    /** Times the page has asked to be loaded again. */
    reloads: 0,
    storage: win.localStorage,
    session: () => Object.fromEntries(Object.entries({ ...win.sessionStorage })) as Record<string, string>,
    $: (s: string) => win.document.querySelector(s) as unknown as HTMLElement | null,
    all: (s: string) => [...win.document.querySelectorAll(s)] as unknown as HTMLElement[],
    /** What the page keeps of a conversation's messages. */
    kept: () => Object.values((sandbox.conversationsForTest ?? {}) as Record<string, { messages: { text: string }[] }>).flatMap((c) => c.messages.map((m) => m.text)),
    /** The running text the page keeps, of every thread and turn. */
    keptText: () => Object.values((sandbox.conversationsForTest ?? {}) as Record<string, { turnText?: Record<string, Record<string, string>> }>).flatMap((c) => Object.values(c.turnText ?? {}).flatMap(Object.values)),
    bubbles: () => [...win.document.querySelectorAll("#chatMessages .msg .msg-body")].map((e) => e.textContent.trim()),
    thinking: () => !!win.document.querySelector(".typing-indicator") || win.document.querySelector("#chatStatus")!.textContent !== "",
    box: () => win.document.querySelector("#chatInput") as unknown as HTMLTextAreaElement,
    send(text: string) {
      page.box().value = text;
      (page.$("#chatSend") as unknown as { onclick: () => void }).onclick();
    },
    pickThread: (id: string) => (page.$(`.thread-item[data-id="${id}"]`) as unknown as { onclick: () => void }).onclick(),
    /** Picks a value in one of the page's selectors. */
    choose(selector: string, value: string) {
      const el = page.$(selector) as unknown as HTMLSelectElement;
      el.value = value;
      el.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
    },
    reads: () => calls.filter((c) => c.method === "GET" && c.url.includes("/messages?thread=")),
    drop: () => page.sockets.at(-1)!.drop(),
    reconnected: (n: number) => until(`socket ${n}`, () => page.sockets.length === n && page.sockets[n - 1]!.open),
    close: () => { closed = true; for (const s of page.sockets) if (s.open) s.drop(); void win.happyDOM.close(); },
  };
  open.push(page);

  const pageFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    busy++;
    page.out++;
    let waiting = true;
    const held = () => { if (waiting) { waiting = false; busy--; } };
    try {
      return await answered(url, init, held);
    } finally {
      held();
      page.out--;
    }
  };
  const answered = async (url: string, init: RequestInit | undefined, held: () => void): Promise<Response> => {
    const call: Call = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    if (closed) { held(); return new Promise(() => {}); }
    calls.push(call);
    const { signal, ...request } = (init ?? {}) as Omit<RequestInit, "signal"> & { signal?: { ms: number } };
    // The socket's probe fails with it, or the page gives up on a long outage. The other
    // routes answer all the same: a test that needs one to fail does it with `answer`.
    if (!page.serverUp && page.sockets.length > 0 && url === "/chat/me") throw new TypeError("fetch failed");
    const own = opts.answer?.(call);
    if (own === "hang") {
      held();
      if (!signal) return new Promise(() => {});
      page.limits.push(signal.ms);
      if (opts.stoppedClock) await new Promise<void>((r) => timer(r, signal.ms));
      else await sleep(signal.ms / 100);
      throw new DOMException("timed out", "TimeoutError");
    }
    const given = await own ?? await serve(url, request);
    const res = page.instead?.(call) ?? given;
    if (page.holdReads && call.method === "GET" && url.includes("/messages?thread=")) {
      await res.clone().text(); // the read is taken now
      held();
      await new Promise<void>((r) => page.heldReads.push(r));
    }
    if (page.holdAnswer?.(call)) {
      await res.clone().text();
      held();
      await new Promise<void>((r) => page.heldAnswers.push(r));
    }
    if (call.method === "GET" && url.includes("/messages?thread=")) page.landed++;
    if (closed) held();
    return closed ? new Promise(() => {}) : res;
  };

  class PageSocket {
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    constructor() {
      if (closed) return;
      const entry = { open: false, drop: () => {} };
      page.sockets.push(entry);
      const ws = { data: wsDataFor({ identity: null, role: null }), close: () => {}, send: (data: string) => {
        const deliver = () => { if (entry.open) this.onmessage?.({ data }); };
        if (page.holdFrame?.(JSON.parse(data))) page.heldFrames.push(deliver);
        else deliver();
      } } as unknown as ServerWebSocket<ChatWsData>;
      entry.drop = () => {
        entry.open = false;
        chatWebSocket.close(ws);
        this.onclose?.({ code: 1006 });
      };
      setTimeout(() => {
        if (closed) return;
        if (!page.serverUp) return this.onclose?.({ code: 1006 });
        entry.open = true;
        this.onopen?.();
        chatWebSocket.open(ws);
      }, 0);
    }
    close() {}
  }

  const own: Record<string, unknown> = {
    fetch: pageFetch,
    WebSocket: PageSocket,
    EventSource: class { readyState = 1; addEventListener() {} close() {} },
    SharedWorker: undefined,
    BroadcastChannel: undefined,
    AbortSignal: { timeout: (ms: number) => ({ ms }) },
    alert: () => {},
    confirm: () => true,
    marked: undefined,
    // A second of the page is ten milliseconds here.
    ...(opts.stoppedClock ? { clearTimeout: (t: unknown) => { timers = timers.filter((x) => x !== t); clearTimeout(t as Timer); } } : {}),
    setTimeout: (fn: () => void, ms = 0) => opts.stoppedClock && ms ? timer(fn, ms) : setTimeout(() => { if (!closed) fn(); }, ms / 100),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  };
  const w = win as unknown as Record<string, unknown>;
  const names: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;
  const sandbox: Record<string, unknown> = new Proxy(own, {
    has: (_, k) => typeof k === "string",
    get(t, k: string) {
      if (typeof k !== "string") return undefined;
      if (k === "window" || k === "globalThis" || k === "self") return sandbox;
      if (k in t) return t[k];
      // Language built-ins are the test's own; everything of the browser's is the window's.
      if (["document", "location", "history", "navigator", "localStorage", "sessionStorage", "Node", "NodeFilter", "HTMLElement", "Element", "DOMParser", "Event", "CustomEvent", "MutationObserver", "ResizeObserver"].includes(k)) return w[k];
      if (["addEventListener", "getComputedStyle", "matchMedia"].includes(k)) return (w[k] as (...a: unknown[]) => unknown).bind(win);
      return names[k];
    },
    set(t, k: string, v) { t[k] = v; return true; },
  });
  new Function("sandbox", `with (sandbox) { (function () { ${opened} })(); }`)(sandbox);
  return page;
}

/** The page with the given thread open and connected. */
export async function openThread(threadId: string, opts: PageOptions = {}) {
  const page = await openPage({ ...opts, url: `http://localhost/chat?bot=${BOT}&thread=${threadId}` });
  await until("the thread is open and read", () => page.sockets[0]?.open === true && !page.box().disabled && page.landed > 0 && page.landed === page.reads().length && page.all("[data-stale]").length === 0);
  await (opts.stoppedClock ? page.settled() : sleep(20));
  return page;
}

export const plainThread = (name = "work") => switchThread(USER, BOT, name);
export const wikiThread = () => getOrCreateWikiThread(USER, BOT, "harbour", "notes/harbour.md", (s) => `wiki: harbour${s}`);
export const stored = async (threadId: string, role: string) =>
  (await getDb()`SELECT count(*)::int AS n FROM messages WHERE thread_id = ${threadId} AND role = ${role}`)[0]!.n as number;

export type Page = Awaited<ReturnType<typeof openPage>>;

/** A turn on a chat or a wiki thread, started and ended by the test. */
export interface Turn { delta: (text: string) => Promise<void>; end: (answer: string) => Promise<void> }
export async function startTurn(kind: "chat" | "wiki", threadId: string, question: string): Promise<Turn> {
  if (kind === "chat") {
    const n = modelTurns.length;
    const conv = await chatState.botConversationId(USER, BOT);
    const app = new Hono().route("/chat", createChatRoutes(bots, config, {}));
    const res = await app.request(`/chat/conversations/${conv}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: question, threadId, skipExtractions: true }),
    });
    expect(res.status).toBe(202);
    await until("the model is asked", () => modelTurns.length > n);
    const m = modelTurns[n]!;
    const started = chatState.getConversation(conv)!.messages.findLast((x) => x.sender === "user" && x.threadId === threadId)!;
    return {
      delta: async (t) => {
        // What the server holds of the turn's text is on its way to the page in the same step.
        const text = () => chatState.getConversation(conv)!.turnText?.[threadId]?.[started.id] ?? "";
        const before = text();
        m.say(t);
        await until("the text is told", () => text() !== before);
        await sleep(0);
      },
      end: async (answer) => {
        const before = await stored(threadId, "assistant");
        m.say(answer);
        m.end();
        await until("the answer is stored and the turn over", async () =>
          (await stored(threadId, "assistant")) > before && !(started.id in (chatState.getConversation(conv)!.threadStatus?.[threadId] ?? {})));
      },
    };
  }
  const mirror = await chatWikiMirror()({ userId: USER, botName: BOT, threadId });
  const started = await startDiscussTurn({
    discussionId: threadId, threadId, wiki: "harbour", relPath: "notes/harbour.md", pageHash: "h", selection: null, question, location: null,
    userMessage: { userId: USER, botName: BOT, content: question }, botName: BOT, connector: "claude-sdk", model: null, surface: null,
  }, { staleRunningMs: 60_000 });
  mirror.userMessage({ id: started.userMessageId!, text: question, createdAt: Date.now() });
  return {
    delta: async (t) => { mirror.delta(t); await sleep(0); },
    end: async (answer) => {
      await finishDiscussTurn(started.id, { endState: "done", answer });
      const id = await storeDiscussAssistantMessage(started.id, answer);
      mirror.answer({ id, text: answer, model: null, endState: "done" });
    },
  };
}

export const conversation = () => chatState.botConversationId(USER, BOT);
/** What stands in the message list, top to bottom: a message's text, or what a running turn shows. */
export const order = (page: Page) => [...(page.$("#chatMessages")!.children as unknown as HTMLElement[])].map((el) =>
  el.classList.contains("typing-indicator") ? "(dots)"
    : el.classList.contains("tool-activity") ? "(tools)"
      : `${el.classList.contains("msg-streaming") ? "~" : ""}${(el.querySelector(".msg-body") ?? el).textContent!.trim()}`);

/** The question whose turn started last in the thread: its id names the turn. */
export const newestTurn = async (threadId: string) =>
  Object.keys(chatState.getConversation(await conversation())!.threadStatus![threadId]!).at(-1)!;

/** Cuts the page off while `gap` runs, and lets it connect again. */
export async function cutOff(page: Page, gap: () => Promise<unknown>): Promise<void> {
  page.serverUp = false;
  page.drop();
  await gap();
  page.serverUp = true;
}

let releaseInserts = async () => {};
/**
 * Holds back every message a turn saves until the returned function is called, or the test ends.
 * Not with a table lock: the driver can queue the page's read behind the blocked insert on one connection.
 */
export async function holdInserts(): Promise<() => Promise<void>> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const save = messagesDb.saveMessage;
  const spy = spyOn(messagesDb, "saveMessage").mockImplementation(async (msg) => { await held; return save(msg); });
  return (releaseInserts = async () => { release(); spy.mockRestore(); });
}
