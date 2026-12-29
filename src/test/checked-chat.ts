/**
 * The chat page for a bot whose answers are checked against an invented wiki:
 * the real pipeline, tool server, check, routes, page and database. Only the
 * model service is a stand-in.
 *
 * As with `chat-page.ts`, a file that uses it mocks the embedding module and
 * runs in its own process.
 */
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { disconnectAll } from "../ai/mcp-tool-caller.ts";
import type { Identity } from "../auth/introspect.ts";
import { chatState, type ChatEvent } from "../chat/state.ts";
import { sourceCheckQueue, type SourceCheckUpdate } from "../core/source-check.ts";
import { getDb } from "../db/client.ts";
import { __setModelWikiRootsForTest, __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../wiki/store.ts";
import { BOT, bot, conversation, setupChatPage, until, USER, type Page } from "./chat-page.ts";
import { startSourceModel, type ModelRequest, type SourceModel } from "./fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, ROOMS, writeLibrary } from "./library-wiki.ts";
import { testTempDirSync } from "./temp-dir.ts";

export const SETTING = { tools: [LIBRARY_TOOL] };
export const config = { profile: "default", claudeModel: "m", claudeTimeoutMs: 20_000 } as never;
export let model: SourceModel;
/** Everything the chat state sends, in order. */
export let events: ChatEvent[] = [];

/** Ends what `hold` holds. */
let letGo = () => {};

export function setupCheckedChat(): void {
  let root = "";
  let unsubscribe = () => {};
  setupChatPage(async () => {
    root = testTempDirSync(path.join(tmpdir(), "muninn-source-checks-"));
    const { wiki, botDir } = writeLibrary(root, BOT);
    writeFileSync(path.join(wiki, "concepts/Desk.html"), "<title>The desk</title>\n<p>The desk is open until five.</p>\n");
    writeFileSync(path.join(wiki, "concepts/Long.md"), `The desk is open until five. ${"All are welcome. ".repeat(1_200)}`);
    __setWikiRegistryForTest([{ name: LIBRARY, root: wiki, source: "extra" }]);
    // As on the pod: read-only, and open to the bot's own model only.
    __setReadonlyWikiRootsForTest([wiki]);
    __setModelWikiRootsForTest([wiki]);
    model = await startSourceModel();
    return { dir: botDir, baseUrl: model.baseUrl, model: "own-model", toolsDisabled: false, answerSources: SETTING };
  });
  beforeAll(() => void (unsubscribe = chatState.subscribe((e) => void events.push(e))));
  beforeEach(() => {
    Object.assign(model, { requests: [], rules: [LOANS, ROOMS], gate: null, fail: null });
    bot.answerSources = SETTING;
    bot.hivemind = undefined;
    events = [];
  });
  // A check of one test must not write into the tables of the next.
  afterEach(async () => {
    letGo();
    await checksOver();
    __setModelWikiRootsForTest([path.join(root, LIBRARY)]);
    await reset(); // captureLog's
  });
  afterAll(async () => {
    unsubscribe();
    await disconnectAll();
    model.stop();
    __setReadonlyWikiRootsForTest();
    __setModelWikiRootsForTest();
    __resetWikiRegistryForTest();
    __resetWikiCacheForTest();
    rmSync(root, { recursive: true, force: true });
  });
}

/** The queue's own `waitForPending` looks every 100 ms only. */
export const checksOver = () => until("the checks are over", () => sourceCheckQueue.stats().active + sourceCheckQueue.stats().queued === 0);

export async function chatApp(identity?: Identity): Promise<Hono> {
  const { createChatRoutes } = await import("../chat/routes.ts");
  const a = new Hono();
  if (identity) a.use("*", async (c, next) => {
    c.set("identity", identity);
    c.set("role", "user");
    await next();
  });
  return a.route("/chat", createChatRoutes([bot], config, {}));
}
export async function ask(text: string, threadId: string, extra: object = {}): Promise<void> {
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER, username: "Kari" });
  const res = await (await chatApp()).request(`/chat/conversations/${conv.id}/messages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, threadId, skipExtractions: true, ...extra }),
  });
  expect(res.status).toBe(202);
}
const told = () => events.filter((e): e is ChatEvent & { type: "source_check" } => e.type === "source_check");
/** How each check began and ended; the steps between are in {@link steps}. */
export const checks = () => told().filter((e) => !e.step);
export const steps = () => told().flatMap((e) => e.step ?? []);
export const states = () => checks().map((e) => e.state);
export const ended = (n = 1) => until(`${n} checks ended`, () => states().filter((s) => s !== "running").length >= n);
export const rows = () => getDb()`SELECT * FROM answer_source_checks ORDER BY created_at`;
export const answerRows = (threadId: string) => getDb()`SELECT id, content, trace_id FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' ORDER BY created_at`;
export interface ReadRow { id: string; text: string; sender: string; failure?: boolean; sourceCheck?: Omit<SourceCheckUpdate, "messageId" | "state"> & { state: string; elapsedMs?: number } }
export const read = async (threadId: string, query = ""): Promise<ReadRow[]> =>
  ((await (await (await chatApp()).request(`/chat/conversations/${await conversation()}/messages?thread=${threadId}${query}`)).json()) as { messages: ReadRow[] }).messages;

/** Holds the requests of these kinds until the returned function is called. */
export function hold(...kinds: ModelRequest["kind"][]): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  model.gate = (r) => (kinds.includes(r.kind) ? promise : undefined);
  return (letGo = resolve);
}

export const LOANS_SIGNS = ["", "1", "1", "2", "!", "?", "3"];
export const signs = (page: Page) => page.all("#chatMessages .src-slot").map((s) => s.dataset.sign ?? "");
export const notes = (page: Page) => page.all("#chatMessages .msg-source-note").map((n) => n.dataset.state);
export const noteText = (page: Page) => page.$("#chatMessages .msg-source-note")!.firstChild!.textContent;
export const shows = (page: Page, ...want: string[]) => until(`the note says ${want}`, () => notes(page).join() === want.join());

/** What muninn logs in the rest of this test, from this level up and with these words in the message. */
export async function captureLog(lowestLevel: "info" | "error", words = ""): Promise<LogRecord[]> {
  const lines: LogRecord[] = [];
  await configure({
    sinks: { lines: (r) => void (String(r.rawMessage).includes(words) && lines.push(r)) },
    loggers: [{ category: ["muninn"], sinks: ["lines"], lowestLevel }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "fatal" }],
    reset: true,
  });
  return lines;
}
