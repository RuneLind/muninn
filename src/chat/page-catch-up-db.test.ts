/**
 * The served /chat page against the REAL chat state, WebSocket handler, chat
 * routes, turn pipeline and test database: what the reader sees when the
 * connection is lost, when a thread read and a live message cross, and when a
 * request the page needs fails. Only the model service, `/api/users` and the
 * browser's sockets are stand-ins.
 *
 * Its own process: it mocks the embedding module.
 * Never hand a DOM node to `expect`: printing one on a failure takes gigabytes and crashes Bun.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { Hono } from "hono";
import type { ServerWebSocket } from "bun";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "../db/client.ts";
import { createConnector } from "../db/connectors.ts";
import { getOrCreateWikiThread, switchThread } from "../db/threads.ts";
import { finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } from "../db/wiki-discuss-turns.ts";
import { chatState } from "./state.ts";
import { createChatRoutes } from "./routes.ts";
import { chatWebSocket, wsDataFor, type ChatWsData } from "./ws.ts";
import { chatWikiMirror } from "./wiki-mirror.ts";
import { setPendingMessage } from "./pending-messages.ts";
import { renderChatPage } from "./views/page.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupTestDb();

const USER = "kari";
const BOT = "ivar";
const config = { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000, knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await ok()) return;
    await sleep(5);
  }
  throw new Error(`never happened: ${what}`);
}

// ── The model service: every request waits for the test to write its answer ──

interface ModelTurn { say: (text: string) => void; end: () => void }
let modelTurns: ModelTurn[] = [];
let model: ReturnType<typeof Bun.serve>;
let bot: BotConfig;
let html = "";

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
  bot = { name: BOT, dir: "/nonexistent", persona: "You are Ivar.", telegramAllowedUserIds: [], slackAllowedUserIds: [], connector: "openai-compat", baseUrl: `http://127.0.0.1:${model.port}/v1`, model: "m", toolsDisabled: true, prompts: {} } as unknown as BotConfig;
  html = await renderChatPage();
});
afterAll(() => void model.stop(true));
beforeEach(() => {
  chatState.clear();
  modelTurns = [];
});

// ── The page ──────────────────────────────────────────────────────────────

interface Call { method: string; url: string; body: Record<string, unknown> | undefined }
interface PageOptions {
  url?: string;
  storage?: Record<string, string>;
  users?: { userId: string; username: string }[];
  /** An answer of the test's own in place of the server's. */
  answer?: (call: Call) => Response | undefined;
}
type WsEvent = { type: string; message?: { sender: string } };

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const p of open.splice(0)) p.close();
});

async function openPage(opts: PageOptions = {}) {
  const win = new Window({ url: opts.url ?? "http://localhost/chat", settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  let script = "";
  win.document.write(html
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<script[^>]*src=[^>]*><\/script>/g, "")
    .replace(/<script>([\s\S]*?)<\/script>/g, (_, s: string) => { script += s; return ""; }));
  for (const [k, v] of Object.entries(opts.storage ?? {})) win.localStorage.setItem(k, v);

  const app = new Hono();
  app.get("/api/users", (c) => c.json({ users: opts.users ?? [{ userId: USER, username: "Kari" }] }));
  app.route("/chat", createChatRoutes([bot], config, {}));

  const calls: Call[] = [];
  let closed = false;
  const page = {
    calls,
    /** A thread read the server has answered but the page has not got yet. */
    heldReads: [] as (() => void)[],
    holdReads: false,
    /** Live frames kept back, in order. */
    holdFrame: null as ((e: WsEvent) => boolean) | null,
    heldFrames: [] as (() => void)[],
    sockets: [] as { drop: () => void; open: boolean }[],
    /** While false, a new socket fails before it opens. */
    serverUp: true,
    $: (s: string) => win.document.querySelector(s) as unknown as HTMLElement | null,
    all: (s: string) => [...win.document.querySelectorAll(s)] as unknown as HTMLElement[],
    bubbles: () => [...win.document.querySelectorAll("#chatMessages .msg .msg-body")].map((e) => e.textContent.trim()),
    thinking: () => !!win.document.querySelector(".typing-indicator") || win.document.querySelector("#chatStatus")!.textContent !== "",
    box: () => win.document.querySelector("#chatInput") as unknown as HTMLTextAreaElement,
    storage: win.localStorage,
    send(text: string) {
      page.box().value = text;
      (page.$("#chatSend") as unknown as { onclick: () => void }).onclick();
    },
    pickThread: (id: string) => (page.$(`.thread-item[data-id="${id}"]`) as unknown as { onclick: () => void }).onclick(),
    pickModel(id: string) {
      const d = page.$("#connectorDropdown") as unknown as HTMLSelectElement;
      d.value = id;
      d.dispatchEvent(new win.Event("change") as unknown as Event);
    },
    reads: () => calls.filter((c) => c.method === "GET" && c.url.includes("/messages?thread=")),
    drop: () => page.sockets.at(-1)!.drop(),
    reconnected: (n: number) => until(`socket ${n}`, () => page.sockets.length === n && page.sockets[n - 1]!.open),
    close: () => { closed = true; for (const s of page.sockets) if (s.open) s.drop(); void win.happyDOM.close(); },
  };
  open.push(page);

  const pageFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const call: Call = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    if (closed) return new Promise(() => {});
    calls.push(call);
    const res = opts.answer?.(call) ?? await app.request(url, init);
    if (page.holdReads && call.method === "GET" && url.includes("/messages?thread=")) {
      await res.clone().text(); // the read is taken now
      await new Promise<void>((r) => page.heldReads.push(r));
    }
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
    alert: () => {},
    confirm: () => true,
    marked: undefined,
    // A second of the page is ten milliseconds here.
    setTimeout: (fn: () => void, ms = 0) => setTimeout(() => { if (!closed) fn(); }, ms / 100),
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
      if (["document", "location", "history", "navigator", "localStorage", "sessionStorage", "Node", "NodeFilter", "HTMLElement", "Element", "DOMParser", "Event", "CustomEvent", "MutationObserver"].includes(k)) return w[k];
      if (k === "addEventListener" || k === "getComputedStyle") return (w[k] as (...a: unknown[]) => unknown).bind(win);
      return names[k];
    },
    set(t, k: string, v) { t[k] = v; return true; },
  });
  new Function("sandbox", `with (sandbox) { (function () { ${script} })(); }`)(sandbox);
  return page;
}

/** The page with the given thread open and connected. */
async function openThread(threadId: string, opts: PageOptions = {}) {
  const page = await openPage({ ...opts, url: `http://localhost/chat?bot=${BOT}&thread=${threadId}` });
  await until("the thread is open and read", () => page.sockets[0]?.open === true && !page.box().disabled && page.reads().length > 0);
  await sleep(20);
  return page;
}

const plainThread = (name = "work") => switchThread(USER, BOT, name);
const wikiThread = () => getOrCreateWikiThread(USER, BOT, "harbour", "notes/harbour.md", (s) => `wiki: harbour${s}`);
const stored = async (threadId: string, role: string) =>
  (await getDb()`SELECT count(*)::int AS n FROM messages WHERE thread_id = ${threadId} AND role = ${role}`)[0]!.n as number;

/** A turn on a chat or a wiki thread, started and ended by the test. */
interface Turn { delta: (text: string) => Promise<void>; end: (answer: string) => Promise<void> }
async function startTurn(page: Awaited<ReturnType<typeof openPage>>, kind: "chat" | "wiki", threadId: string, question: string): Promise<Turn> {
  if (kind === "chat") {
    const n = modelTurns.length;
    const conv = await chatState.botConversationId(USER, BOT);
    const app = new Hono().route("/chat", createChatRoutes([bot], config, {}));
    const res = await app.request(`/chat/conversations/${conv}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: question, threadId, skipExtractions: true }),
    });
    expect(res.status).toBe(202);
    await until("the model is asked", () => modelTurns.length > n);
    const m = modelTurns[n]!;
    return {
      delta: async (t) => { m.say(t); await sleep(30); },
      end: async (answer) => {
        const before = await stored(threadId, "assistant");
        m.say(answer);
        m.end();
        await until("the answer is stored and the turn over", async () =>
          (await stored(threadId, "assistant")) > before && !chatState.getConversation(conv)!.threadStatus?.[threadId]);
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
    delta: async (t) => { mirror.delta(t); await sleep(30); },
    end: async (answer) => {
      await finishDiscussTurn(started.id, { endState: "done", answer });
      const id = await storeDiscussAssistantMessage(started.id, answer);
      mirror.answer({ id, text: answer, model: null, endState: "done" });
    },
  };
}

// ── The tests ─────────────────────────────────────────────────────────────

for (const kind of ["chat", "wiki"] as const) {
  const thread = () => (kind === "chat" ? plainThread() : wikiThread());

  describe(`a ${kind} thread`, () => {
    test("the connection drops during a turn and the turn ends: the answer is there once, and nothing says Thinking", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(page, kind, t.id, "When does it open?");
      await turn.delta("At ");
      page.serverUp = false;
      page.drop();
      await turn.end("At six.");
      page.serverUp = true;
      await until("connected again", () => page.sockets.at(-1)!.open);
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
      expect(page.thinking()).toBe(false);
      expect(!!page.$(".msg-streaming")).toBe(false);
      expect(page.all(".msg-bot .msg-feedback").length).toBe(1);
    });

    test("the connection drops and comes back while the turn runs: the answer comes once", async () => {
      const t = await thread();
      const page = await openThread(t.id);
      const turn = await startTurn(page, kind, t.id, "When does it open?");
      page.drop();
      await page.reconnected(2);
      await sleep(30);
      expect(page.thinking()).toBe(kind === "chat");
      await turn.end("At six.");
      await until("the answer", () => page.bubbles().length === 2);
      await sleep(30);
      expect(page.bubbles().length).toBe(2);
      expect(page.thinking()).toBe(false);
    });

    for (const by of ["opening the thread", "a reconnect"] as const) {
      /** The page with a turn running on the thread, and a read of the thread about to start. */
      const readStarts = async (page: Awaited<ReturnType<typeof openPage>>, threadId: string) => {
        const n = page.reads().length;
        if (by === "opening the thread") page.pickThread(threadId);
        else {
          page.drop();
          await page.reconnected(page.sockets.length + 1);
        }
        await until("the read is sent", () => page.reads().length > n);
      };

      test(`${by}: a read taken before the answer was stored lands after it: the answer stays, once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(page, kind, t.id, "When does it open?");
        page.holdReads = true;
        await readStarts(page, t.id);
        await until("the read is held", () => page.heldReads.length === 1);
        page.holdReads = false;
        await turn.end("At six.");
        await until("the live answer", () => page.bubbles().at(-1)!.includes("At six."));
        page.heldReads[0]!();
        await sleep(50);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });

      test(`${by}: a read that holds the answer lands before the live event: the answer is there once`, async () => {
        const t = await thread();
        const page = await openThread(t.id);
        const turn = await startTurn(page, kind, t.id, "When does it open?");
        page.holdFrame = (e) => e.type === "message" || (page.heldFrames.length > 0 && e.type !== "snapshot");
        await turn.end("At six.");
        await until("the live answer is held", () => page.heldFrames.length > 0);
        const n = page.reads().length;
        const convId = await chatState.botConversationId(USER, BOT);
        if (by === "opening the thread") page.pickThread(t.id);
        else {
          const late = chatState.getConversation(convId)!.messages.at(-1)!;
          page.heldFrames = [];
          page.holdFrame = null;
          page.drop();
          await page.reconnected(2);
          await until("the catch-up drew it", () => page.bubbles().length === 2);
          // The new connection was up before the event was published.
          page.heldFrames = [() => chatState.addMessage(convId, late)];
        }
        await until("a read", () => page.reads().length > n);
        await until("the read drew it", () => page.bubbles().length === 2);
        page.holdFrame = null;
        for (const f of page.heldFrames) f();
        await sleep(30);
        expect(page.bubbles()).toEqual(["When does it open?", expect.stringContaining("At six.")]);
        expect(page.thinking()).toBe(false);
      });
    }
  });
}

test("two equal messages that were sent twice both stay, live and after a reconnect", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  for (let i = 0; i < 2; i++) await (await startTurn(page, "chat", t.id, "Again?")).end("Yes.");
  await until("both live", () => page.bubbles().length === 4);
  page.drop();
  await page.reconnected(2);
  await until("the catch-up read", () => page.reads().length === 2);
  await sleep(30);
  expect(page.bubbles()).toEqual(["Again?", "Yes.", "Again?", "Yes."]);
});

test("an answer whose controls were lost with the connection gets them from the read", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  page.holdFrame = (e) => e.type === "response_meta";
  await (await startTurn(page, "chat", t.id, "One?")).end("First.");
  await until("the meta is on its way", () => page.heldFrames.length === 1 && page.bubbles().length === 2);
  expect(page.all(".msg-bot .msg-feedback").length).toBe(0);
  page.drop();
  await until("the controls", () => page.all(".msg-bot .msg-feedback").length === 1);
});

test("a message that was never stored stays in its place when the thread is opened again", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const conv = await chatState.botConversationId(USER, BOT);
  await (await startTurn(page, "chat", t.id, "One?")).end("First.");
  chatState.appendBotMessage(conv, "It went wrong.", t.id, { failure: true });
  await (await startTurn(page, "chat", t.id, "Two?")).end("Second.");
  await until("all live", () => page.bubbles().length === 5);
  const live = page.bubbles();
  page.pickThread(t.id);
  await until("read again", () => page.reads().length === 2 && page.all("[data-stale]").length === 0);
  expect(page.bubbles()).toEqual(live);
  expect(live[2]).toBe("It went wrong.");
});

test("a wiki turn that ends without an answer in the gap leaves no half answer", async () => {
  const t = await wikiThread();
  const page = await openThread(t.id);
  const turn = await startTurn(page, "wiki", t.id, "When does it open?");
  await turn.delta("At ");
  expect(!!page.$(".msg-streaming")).toBe(true);
  page.drop();
  await getDb()`UPDATE wiki_discuss_turns SET end_state = 'error', finished_at = now() WHERE thread_id = ${t.id}`;
  await page.reconnected(2);
  await until("the half answer is gone", () => page.$(".msg-streaming") === null);
  expect(page.bubbles()).toEqual(["When does it open?"]);
});

test("a deep link whose waiting message is sent while the thread is still being read: the card stays, once", async () => {
  const t = await plainThread("research");
  setPendingMessage(t.id, "<!-- research:jira -->\n# TEST-1 A task");
  const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}` });
  page.holdReads = true;
  await until("the card", () => page.all(".msg-research-card").length === 1 && modelTurns.length === 1);
  expect(page.heldReads.length).toBe(1);
  page.heldReads[0]!();
  await sleep(50);
  expect(page.all(".msg-research-card").length).toBe(1);
  expect(page.$("#chatMessages")!.textContent).toContain("TEST-1");
  expect(page.thinking()).toBe(true);
});

describe("one thread's status", () => {
  test("is not another's: an idle thread shows no Thinking, also after a reconnect, and the busy one shows it when opened", async () => {
    const [busy, idle] = [await plainThread("busy"), await plainThread("idle")];
    const page = await openThread(idle.id);
    const turn = await startTurn(page, "chat", busy.id, "A long one");
    await sleep(20);
    expect(page.thinking()).toBe(false);
    page.drop();
    await page.reconnected(2);
    await sleep(30);
    expect(page.thinking()).toBe(false);
    page.pickThread(busy.id);
    await until("the busy thread's status", () => page.thinking());
    page.pickThread(idle.id);
    await until("the idle thread's", () => !page.thinking());
    await turn.end("Done.");
  });

  test("an answer missed in the gap takes its half text with it when the next turn has begun", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    const first = await startTurn(page, "chat", t.id, "One?");
    await first.delta("Half of ");
    page.serverUp = false;
    page.drop();
    await first.end("one.");
    const second = await startTurn(page, "chat", t.id, "Two?");
    page.serverUp = true;
    await until("the catch-up", () => page.bubbles().length === 3 || page.$(".msg-streaming") === null);
    await second.delta("Text of two");
    expect(page.$(".msg-streaming")!.textContent).toBe("Text of two");
    expect(page.thinking()).toBe(true);
    await second.end(".");
    await until("both answers", () => page.bubbles().length === 4);
    expect(page.bubbles()).toEqual(["One?", expect.stringContaining("one."), "Two?", expect.stringContaining("Text of two")]);
  });

  test("a turn that ends elsewhere leaves the open thread's streaming text whole", async () => {
    const [other, here] = [await plainThread("other"), await plainThread("here")];
    const page = await openThread(here.id);
    const there = await startTurn(page, "chat", other.id, "One");
    const mine = await startTurn(page, "chat", here.id, "Two");
    await mine.delta("First half, ");
    await there.end("Done.");
    await mine.delta("second half");
    expect(page.$(".msg-streaming")!.textContent).toBe("First half, second half");
    await mine.end(".");
  });
});

describe("a server that restarted and no longer knows the conversation", () => {
  test("a turn the restart took leaves no Thinking", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await startTurn(page, "chat", t.id, "Are you there?");
    expect(page.thinking()).toBe(true);
    page.drop();
    chatState.clear();
    await page.reconnected(2);
    await until("the status is gone", () => !page.thinking());
    expect(page.bubbles()).toEqual(["Are you there?"]);
  });

  test("the page makes it again and sends the message once", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    chatState.clear();
    page.drop();
    await page.reconnected(2);
    await until("the catch-up has made it again", () => chatState.getConversations().length === 1);
    chatState.clear(); // and the send meets the same 404
    page.send("Are you there?");
    await until("the turn", () => modelTurns.length === 1);
    modelTurns[0]!.say("Yes.");
    modelTurns[0]!.end();
    await until("the answer", () => page.bubbles().length === 2);
    expect(page.bubbles()).toEqual(["Are you there?", "Yes."]);
    expect(await stored(t.id, "user")).toBe(1);
    expect(page.box().value).toBe("");
  });

  test("when that fails too, the text is back in the box with a reason", async () => {
    const t = await plainThread();
    let down = false;
    const page = await openThread(t.id, { answer: (c) => (down && c.method === "POST" && c.url === "/chat/conversations" ? new Response("no", { status: 500 }) : undefined) });
    chatState.clear();
    down = true;
    page.send("Are you there?");
    await until("the text is back", () => page.box().value === "Are you there?");
    expect(page.$("#chatTransientError")!.textContent).toContain("The message was not sent");
  });
});

describe("a model choice", () => {
  const setUp = async () => {
    await getDb()`DELETE FROM connectors`;
    const [a, b] = [await createConnector({ name: "Alpha", connectorType: "claude-cli", model: "alpha" }), await createConnector({ name: "Beta", connectorType: "claude-cli", model: "beta" })];
    const t = await plainThread();
    await getDb()`UPDATE threads SET connector_id = ${a.id} WHERE id = ${t.id}`;
    let refuse = false;
    const page = await openThread(t.id, { answer: (c) => (refuse && c.method === "PATCH" ? Response.json({ error: "no such connector" }, { status: 400 }) : undefined) });
    return { a, b, page, dropdown: () => (page.$("#connectorDropdown") as unknown as HTMLSelectElement).value, refuse: (on: boolean) => { refuse = on; } };
  };

  for (const pick of ["another model", "Bot default"] as const) {
    test(`${pick}, refused by the server: the dropdown and the chip go back, and the page says so`, async () => {
      const { a, b, page, dropdown, refuse } = await setUp();
      expect(dropdown()).toBe(a.id);
      refuse(true);
      page.pickModel(pick === "Bot default" ? "" : b.id);
      await until("the notice", () => page.$("#connectorNotice")!.textContent !== "");
      expect(dropdown()).toBe(a.id);
      expect(page.$(".thread-chip")!.textContent).toBe("Alpha");
      expect(page.calls.filter((c) => c.method === "PUT" && c.url.endsWith("/connector"))).toEqual([]);
      refuse(false);
      page.pickModel(b.id);
      await until("saved", () => page.$(".thread-chip")!.textContent === "Beta");
      expect(dropdown()).toBe(b.id);
      expect(page.$("#connectorNotice")!.hidden).toBe(true);
      expect(page.calls.filter((c) => c.method === "PUT" && c.url.endsWith("/connector")).map((c) => c.body)).toEqual([{ connectorId: b.id }]);
    });
  }
});

test("a remembered model the server refuses for a thread is named as not set", async () => {
  await getDb()`DELETE FROM connectors`;
  const a = await createConnector({ name: "Alpha", connectorType: "claude-cli", model: "alpha" });
  const t = await plainThread();
  const page = await openThread(t.id, {
    storage: { [`muninn-connector-${BOT}`]: a.id },
    answer: (c) => (c.method === "PATCH" ? Response.json({ error: "no such connector" }, { status: 400 }) : undefined),
  });
  page.send("Hello");
  await until("the notice", () => page.$("#connectorNotice")!.textContent !== "");
  expect(!!page.$(".thread-chip")).toBe(false);
});

describe("a start that fails", () => {
  for (const path of ["/chat/me", "/chat/bots"]) {
    test(`${path}: a notice whose «Try again» starts the page, and no user before it`, async () => {
      const t = await plainThread();
      let down = true;
      const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}`, answer: (c) => (down && c.url === path ? Response.json({ error: "down" }, { status: 503 }) : undefined) });
      const notice = page.$("#chatStartNotice")!;
      await until("the notice", () => !notice.hidden);
      expect(page.calls.filter((c) => c.url.includes("/api/users") || c.method !== "GET")).toEqual([]);
      expect(page.box().disabled).toBe(true);
      const again = notice.querySelector("button") as unknown as { onclick: () => void; disabled: boolean };
      again.onclick();
      await until("tried and failed again", () => !again.disabled);
      expect(notice.hidden).toBe(false);
      down = false;
      again.onclick();
      await until("the thread is open", () => !page.box().disabled);
      expect(notice.hidden).toBe(true);
      expect(page.sockets.length).toBe(1);
    });
  }
});

describe("auth off: the user the page opens as", () => {
  const users = [{ userId: "anna", username: "Anna" }, { userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }];
  const openAs = async (stored: string | null, linked: string | null, dbDefault: string | null) => {
    await plainThread();
    const page = await openPage({
      users,
      url: `http://localhost/chat?${linked ? `bot=${BOT}&user=${linked}` : ""}`,
      storage: stored ? { [`muninn-chat-user-${BOT}`]: stored } : {},
      answer: (c) => (c.url.endsWith("/default-user") ? Response.json({ userId: dbDefault }) : undefined),
    });
    await until("a user", () => page.calls.some((c) => c.url.includes("/chat/threads/")));
    return [(page.$("#userSelector") as unknown as HTMLSelectElement).value, page.storage.getItem(`muninn-chat-user-${BOT}`)];
  };
  test("a stored or linked id that is not in the list gives the default user", async () => {
    expect(await openAs("gone", null, USER)).toEqual([USER, USER]);
    expect(await openAs(null, "gone", USER)).toEqual([USER, USER]);
  });
  test("a stored id in the list wins, and with no default in the list it is the first", async () => {
    expect((await openAs("olav", null, USER))[0]).toBe("olav");
    expect((await openAs("gone", null, "gone-too"))[0]).toBe("anna");
  });
});

describe("a catch-up leaves alone", () => {
  test("a draft in the box, the thread the reader is in, and a thread they have left", async () => {
    const [left, here] = [await plainThread("left"), await plainThread("here")];
    const page = await openThread(left.id);
    const turn = await startTurn(page, "chat", left.id, "For the left one");
    page.serverUp = false;
    page.drop();
    await turn.end("LEFT-ANSWER");
    page.holdReads = true;
    page.serverUp = true;
    await until("the catch-up read is held", () => page.heldReads.length === 1);
    page.holdReads = false;
    page.pickThread(here.id);
    page.box().value = "half a thought";
    await sleep(20);
    page.heldReads[0]!();
    await sleep(30);
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
    expect(page.$("#chatMessages")!.textContent).not.toContain("LEFT-ANSWER");
    page.drop();
    await until("again", () => page.sockets.at(-1)!.open);
    await sleep(30);
    expect(page.box().value).toBe("half a thought");
    expect(page.$(".thread-item.active")!.dataset.id).toBe(here.id);
  });

  test("a pending spec review; and a spec that landed in the gap opens the review", async () => {
    const t = await plainThread("research");
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at) VALUES
      (${USER}, ${BOT}, 'user', ${"<!-- research:jira -->\n# TEST-1 A task"}, 'web', ${t.id}, now() - interval '2 minutes'),
      (${USER}, ${BOT}, 'assistant', 'The analysis', 'web', ${t.id}, now() - interval '1 minute')`;
    (bot as { prompts?: Record<string, string> }).prompts = { specDomain: "Draft the domain spec" };
    const page = await openThread(t.id);
    await until("the buttons", () => page.all(".research-actions button").some((b) => b.textContent!.includes("Generate Spec")));
    (page.all(".research-actions button").find((b) => b.textContent!.includes("Generate Spec")) as unknown as { onclick: () => void }).onclick();
    await until("the turn", () => modelTurns.length === 1);
    page.serverUp = false;
    page.drop();
    modelTurns[0]!.say("The spec");
    modelTurns[0]!.end();
    await until("stored", async () => (await stored(t.id, "assistant")) === 2);
    page.serverUp = true;
    const review = () => page.all(".research-actions button").some((b) => b.textContent!.includes("Approve Spec"));
    await until("the review", review);
    const sockets = page.sockets.length;
    page.drop();
    await page.reconnected(sockets + 1);
    await sleep(50);
    expect(review()).toBe(true);
  });
});

test("a connection that keeps dropping while the read is slow has one read out, then sends the one it owes", async () => {
  const t = await plainThread();
  const page = await openThread(t.id);
  const before = page.reads().length;
  page.holdReads = true;
  for (let i = 0; i < 4; i++) {
    page.drop();
    await page.reconnected(page.sockets.length + 1);
    await sleep(10);
  }
  expect(page.reads().length).toBe(before + 1);
  page.holdReads = false;
  page.heldReads[0]!();
  await until("the owed read", () => page.reads().length === before + 2);
  await sleep(40);
  expect(page.reads().length).toBe(before + 2);
});

test("a catch-up read that fails is tried again; when it keeps failing the page says what is missing", async () => {
  const t = await plainThread();
  let failures = 0;
  const page = await openThread(t.id, { answer: (c) => (failures > 0 && c.url.includes("/messages?thread=") ? (failures--, new Response("no", { status: 502 })) : undefined) });
  await (await startTurn(page, "chat", t.id, "One")).end("First.");
  await until("live", () => page.bubbles().length === 2);
  const gap = async (question: string, answer: string, fails: number) => {
    const turn = await startTurn(page, "chat", t.id, question);
    page.serverUp = false;
    page.drop();
    await turn.end(answer);
    failures = fails;
    page.serverUp = true;
  };
  await gap("Two", "Second.", 2);
  await until("the second answer", () => page.bubbles().length === 4);
  expect(!!page.$("#chatTransientError")).toBe(false);
  await gap("Three", "Third.", 4);
  await until("the notice", () => page.$("#chatTransientError") !== null);
  expect(page.thinking()).toBe(false);
  page.drop();
  await until("the third answer", () => page.bubbles().length === 6);
  expect(!!page.$("#chatTransientError")).toBe(false);
});
