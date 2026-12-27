/**
 * A page that is told that a check of an answer runs, and not how it ends: the
 * served page (`chat-page.ts`), the real thread reads and tables, and a clock
 * the test moves. T is the moment the check's time is up.
 *
 * As with `chat-page.ts`, a file that uses it mocks the embedding module and
 * runs in its own process.
 */
import { afterEach, beforeEach, expect, spyOn } from "bun:test";
import { SOURCE_CHECK_LIMIT_MS } from "../answer-sources/limits.ts";
import { chatState } from "../chat/state.ts";
import * as checksDb from "../db/answer-source-checks.ts";
import { saveMessage } from "../db/messages.ts";
import { answerClaims, formatAnswerHtml } from "../web/answer-html.ts";
import { BOT, conversation, openThread, setupChatPage, USER, type Page, type PageOptions } from "./chat-page.ts";

/** From the answer to T, in seconds: what the check may use, and its result's way here. */
export const LIMIT = SOURCE_CHECK_LIMIT_MS / 1000 + 5;
const TEXT = "The desk is open until eight in the evening.";
export const CHECKING = "Checking the answer against the wiki …";
export const CHECKED = "Checked against the wiki. What has no mark is not checked.";
export const FAILED = "Could not check the answer against the wiki.";
export const OTHER = "Not checked against the wiki: the answer also uses other sources.";
export const NOT = "Not checked against the wiki.";

/** What a thread read gets for an answer; `undefined` is the server's own. */
type Answer = () => ReturnType<NonNullable<PageOptions["answer"]>>;
export const wire: { reads: Answer; threadList: Answer } = { reads: () => undefined, threadList: () => undefined };
export const down = () => new Response("down", { status: 503 });
export const noNetwork = () => Promise.reject(new TypeError("fetch failed"));
let marksRead: ReturnType<typeof spyOn> | undefined;
export const marksUnreadable = () => void (marksRead = spyOn(checksDb, "getAnswerSourceMarks").mockRejectedValue(new Error("connection lost")));
export const marksReadable = () => marksRead?.mockRestore();

export function setupUnheardCheck(): void {
  setupChatPage(() => ({ answerSources: { tools: ["library_read"] } }));
  beforeEach(() => void (wire.reads = wire.threadList = () => undefined));
  afterEach(marksReadable);
}

export const open = (threadId: string) => openThread(threadId, { stoppedClock: true, answer: (c) => (c.url.includes("/messages?thread=") ? wire.reads() : c.url.startsWith(`/chat/threads/${USER}/`) ? wire.threadList() : undefined) });
/** An answer comes live, and its check begins. */
export async function answer(page: Page, threadId: string | null): Promise<string> {
  const conv = await conversation();
  const id = await saveMessage({ userId: USER, botName: BOT, role: "assistant", content: TEXT, platform: "web", ...(threadId ? { threadId } : {}) });
  chatState.appendBotMessage(conv, formatAnswerHtml(TEXT, { sourceSlots: true }), threadId, { messageId: id });
  chatState.publishSourceCheck(conv, { messageId: id, state: "running" }, threadId);
  await page.settled();
  return id;
}
export type End = "done" | "failed" | "left_out" | "none";
/** The check ends on the server; with `lost`, its event gets no further than the page's door. */
export async function end(page: Page, id: string, threadId: string | null, state: End, lost = true): Promise<void> {
  if (state !== "none") {
    const claims = answerClaims(TEXT).map((c, n) => ({ n, text: c.text, mark: "none" }));
    await checksDb.insertAnswerSourceCheck({ messageId: id, questionId: null, earlierId: null, state, reason: state === "left_out" ? "other_source" : state === "failed" ? "first_call" : null, claims: state === "done" ? claims : null, model: "m", ms: 1, claimsVersion: 1 });
  }
  if (lost) page.holdFrame = (e) => e.type === "source_check";
  chatState.publishSourceCheck(await conversation(), { messageId: id, state: state === "left_out" ? "left-out" : state, marks: state === "done" ? [{ mark: "none" }] : undefined }, threadId);
  page.holdFrame = null;
}
/** Every line on the screen, also in what stands there until a read lands. */
export const lines = (page: Page) => page.all("#chatMessages .msg-source-note").map((n) => n.firstChild!.textContent);

/** What the lines say at T, 10 and 60 seconds later, and how many reads went out from T on. */
export async function atTheEnd(page: Page, at: Record<number, () => unknown> = {}): Promise<[string, string, string, number]> {
  const before = page.reads().length;
  const seen: Record<number, string> = {};
  let now = -1;
  for (const second of [...new Set([0, 10, 60, ...Object.keys(at).map(Number)])].toSorted((a, b) => a - b)) {
    await page.pass(second - now);
    now = second;
    await at[second]?.();
    await page.settled();
    seen[second] = lines(page).join(" | ");
  }
  return [seen[0]!, seen[10]!, seen[60]!, page.reads().length - before];
}
/** The answer is there, its check has ended in `state` without the page, and T is a second away. */
export async function secondBefore(threadId: string, state: End | "running" = "done"): Promise<{ page: Page; id: string }> {
  const page = await open(threadId);
  const id = await answer(page, threadId);
  expect(lines(page)).toEqual([CHECKING]);
  if (state !== "running") await end(page, id, threadId, state);
  await page.pass(LIMIT - 1);
  expect(lines(page)).toEqual([CHECKING]);
  return { page, id };
}

export function refuse(times: number): void {
  wire.reads = () => (times-- > 0 ? down() : undefined);
}
