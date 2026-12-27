/** `alertDigest.bestSave` through the digest step: the real test database, made-up pages and slides, a stand-in for Telegram. */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrammyError, HttpError, type Api, type InputFile } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import { getDb } from "../db/client.ts";
import * as heldAlerts from "../db/held-alerts.ts";
import * as messages from "../db/messages.ts";
import { upsertUserSettings } from "../db/user-settings.ts";
import { saveWatcher } from "../db/watchers.ts";
import * as proposals from "../db/wiki-proposals.ts";
import type { InsertWikiProposalParams, WikiProposalSourceDoc } from "../db/wiki-proposals.ts";
import { SHUTDOWN_TICK_WAIT_MS } from "../scheduler/runner.ts";
import { VIMEO_FRAME_SOURCE, YOUTUBE_FRAME_SOURCE } from "../summaries/frames.ts";
import { readSlideText, type ReadLine } from "../summaries/slide-text.ts";
import { activityLog } from "../observability/activity-log.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { loggedOn } from "../test/logged.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import * as saves from "../today/saves.ts";
import { BEST_SAVE_LIMIT_MS } from "./best-save.ts";
import { COMPARE_LIMIT_MS } from "./digest-stories.ts";
import { sendDueDigests, type DigestStepResult } from "./digest-sender.ts";

setupTestDb();

const USER = "4242";
/** Comes after {@link USER} in a tick. */
const OTHER = "4343";
/** Local time in Oslo. */
const june = (day: number, clock: string) => Date.parse(`2026-06-${String(day).padStart(2, "0")}T${clock}:00+02:00`);
const NOW = june(10, "13:00");

let root: string;
let wikiDir: string;
let botNo = 0;
let botName: string;
const bot = (alertDigest: Partial<BotConfig["alertDigest"]> = { bestSave: true }) =>
  ({ name: botName, dir: "/nonexistent", persona: "", wikiDir, alertDigest: { slots: ["08:00", "13:00", "20:00"], ...alertDigest } }) as BotConfig;

interface Sent { photo?: string; text: string; silent: boolean }
let sent: Sent[];
let photo: (signal?: AbortSignal) => Promise<void>;
/** Runs when the photo has arrived, before the call has its answer. */
let arrived: () => void;
let message: () => void;
let activity: string[];
afterAll(activityLog.subscribe((e) => activity.push(`${e.botName} ${e.userId} ${e.type}: ${e.text}`)));
const api = {
  sendMessage: async (_: string, text: string, opts?: { disable_notification?: boolean }) => {
    message();
    return { message_id: 700 + sent.push({ text, silent: opts?.disable_notification === true }) };
  },
  sendPhoto: async (_: string, file: InputFile, opts: { caption: string; disable_notification?: boolean }, signal?: AbortSignal) => {
    await photo(signal);
    for await (const _chunk of (await file.toRaw()) as AsyncIterable<Uint8Array>); // as grammY does when it sends
    const message_id = 700 + sent.push({ photo: (file as unknown as { filename: string }).filename, text: opts.caption, silent: opts.disable_notification === true });
    arrived();
    return { message_id };
  },
} as unknown as Api;
const refusal = (error_code = 400) => new GrammyError("Call failed!", { ok: false, error_code, description: "invented" }, "sendMessage", {});
/** As grammY gives a call without an answer it can read. */
const noAnswer = (inner: Error) => new HttpError("Network request failed!", inner);
const socketError = (code: string) => noAnswer(Object.assign(new Error("invented"), { code }));

beforeEach(() => {
  const dir = testTempDirSync(join(tmpdir(), "muninn-best-save-"));
  [root, wikiDir] = [join(dir, "frames"), join(dir, "wiki")];
  botName = `harbourbot${++botNo}`; // what the step remembers is by bot
  sent = [];
  activity = [];
  photo = async () => {};
  arrived = () => {};
  message = () => {};
});
const spies: { mockRestore(): void }[] = [];
afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

const line = (t: string): ReadLine => ({ t, c: 1, b: [0.1, 0.1, 0.5, 0.05] });
/** A video's slides with their text, by second; the file's bytes do not matter. */
async function slides(id: string, text: Record<number, string[]>, source = YOUTUBE_FRAME_SOURCE): Promise<void> {
  const dir = join(root, source.name, id);
  await mkdir(dir, { recursive: true });
  for (const sec of Object.keys(text)) await Bun.write(join(dir, `${sec}.jpg`), "a picture");
  await readSlideText(source, id, async (paths) => paths.map((p) => text[Number(/(\d+)\.jpg$/.exec(p)![1])]!.map(line)), root);
}
interface Saved { at?: number; page?: string | null; text?: Record<number, string[]> | null; url?: string; docId?: string; over?: Partial<InsertWikiProposalParams> }
/** A save called `name`, of a YouTube video made from its name. */
async function save(name: string, { at = june(10, "12:00"), page = `# ${name}\n\nA page about ${name}.`, text = { 754: ["the tide"] }, url, docId = "harbour/a.md", over }: Saved = {}): Promise<void> {
  const id = name.padEnd(11, "_");
  if (text) await slides(id, text);
  if (page !== null) await Bun.write(join(wikiDir, "sources", `${name}.md`), page);
  const doc: WikiProposalSourceDoc = { collection: "videos", docId, title: name, url: url ?? `https://www.youtube.com/watch?v=${id}` };
  const row = await proposals.insertWikiProposal({ botName, topicKey: `source:${name}`, kind: "source", mode: "create", targetPath: `sources/${name}.md`, draft: "", sourceDocs: [doc], status: "applied", ...over });
  await getDb()`UPDATE wiki_proposals SET resolved_at = ${new Date(at)} WHERE id = ${row!.id}`;
}
async function told(source: string, at: number, content = "earlier"): Promise<void> {
  const id = await messages.saveMessage({ userId: USER, botName, role: "assistant", content, source });
  await getDb()`UPDATE messages SET created_at = ${new Date(at)} WHERE id = ${id}`;
}
/** One alert that waits at `now`. */
async function alert(now: number, userId = USER): Promise<void> {
  const w = makeWatcher({ userId, botName, name: "Harbour mail" });
  const id = await saveWatcher(w);
  await heldAlerts.holdAlerts({ ...w, id }, [{ id: `a${now}`, summary: "Berth 4", urgency: "low" }]);
  await getDb()`UPDATE held_alerts SET queued_at = ${new Date(now - 60_000)} WHERE watcher_id = ${id}`;
}
/** One alert that waits, and one digest step at `now`. Rows are stored as at `now`. */
async function digest(now = NOW, b = bot()): Promise<DigestStepResult> {
  await alert(now);
  return step(now, b);
}
async function step(now: number, b = bot()): Promise<DigestStepResult> {
  const result = await sendDueDigests(api, b, () => now, undefined, root);
  await getDb()`UPDATE messages SET created_at = ${new Date(now)} WHERE created_at > ${new Date(june(30, "00:00"))}`;
  return result;
}
/** What went out, in order: a photo by its page's title, the digest as "digest". */
const order = () => sent.map((s) => (s.photo ? /<b>(.*?)<\/b>/.exec(s.text)![1] : "digest"));
const stored = () => getDb()`SELECT * FROM messages WHERE source = 'watcher:best-save' ORDER BY created_at`;

describe("before the digest", () => {
  test("the slide first, without sound, then the digest, with sound; and one row a reaction can find", async () => {
    await save("Cranes");
    await digest();
    expect(sent).toEqual([
      { photo: "754.jpg", text: expect.stringMatching(/^<b>Cranes<\/b>\n\nA page about Cranes\.\n\n<a href=".*&amp;t=754s">Watch from 12:34<\/a>$/), silent: true },
      { text: expect.stringContaining("Berth 4"), silent: false },
    ]);
    expect([...(await stored())]).toEqual([expect.objectContaining({
      user_id: USER, bot_name: botName, role: "assistant", platform: "telegram", telegram_chat_id: USER, telegram_message_id: "701",
      content: "**Cranes**\n\nA page about Cranes.\n\n[Watch from 12:34](https://www.youtube.com/watch?v=Cranes_____&t=754s)",
    })]);
    expect((await stored())[0]!.thread_id).not.toBeNull();
  });

  test("a Vimeo video", async () => {
    await slides("123", { 5: ["the tide"] }, VIMEO_FRAME_SOURCE);
    await save("Cranes", { text: null, url: "https://vimeo.com/123" });
    await digest();
    expect(sent[0]).toMatchObject({ photo: "5.jpg", text: expect.stringContaining('href="https://vimeo.com/123#t=5s"') });
  });

  test("the best of several, on its best slide", async () => {
    await save("Tides", { at: june(10, "12:30") });
    await save("Cranes", { page: "# Cranes\n\n10 11 12 13 14 15 16 17", text: { 5: ["one"], 65: ["a b c", "one two", "three", "four", "five", "six"] } });
    await digest();
    expect(order()).toEqual(["Cranes", "digest"]);
    expect(sent[0]!.photo).toBe("65.jpg");
  });

  test("no alert waits: nothing, though there is a save", async () => {
    await save("Cranes");
    await step(NOW);
    expect(sent).toEqual([]);
  });

  test("in quiet hours neither goes out", async () => {
    await save("Cranes");
    await upsertUserSettings(USER, { quietStart: 12, quietEnd: 14 });
    await digest();
    expect(sent).toEqual([]);
  });

  test("quiet hours that begin while the step reads: neither", async () => {
    await save("Cranes");
    await upsertUserSettings(USER, { quietStart: 14, quietEnd: 15 });
    const times = [NOW];
    const w = makeWatcher({ userId: USER, botName });
    const id = await saveWatcher(w);
    await heldAlerts.holdAlerts({ ...w, id }, [{ id: "a", summary: "Berth 4", urgency: "low" }]);
    await getDb()`UPDATE held_alerts SET queued_at = ${new Date(NOW - 60_000)}`;
    await sendDueDigests(api, bot(), () => times.shift() ?? june(10, "14:00"), undefined, root);
    expect(sent).toEqual([]);
  });

  test("two steps at once send one photo, and it is first", async () => {
    await save("Cranes");
    photo = () => Bun.sleep(100);
    await Promise.all([digest(), digest(NOW + 1)]);
    expect(order()[0]).toBe("Cranes");
    expect(order().filter((s) => s === "Cranes")).toHaveLength(1);
  });

  const photosTo = async () => (await stored()).map((r) => r.user_id).sort();
  test("two owners of one bot: each gets the photo, and both are counted", async () => {
    await save("Cranes");
    await alert(NOW, OTHER);
    expect(await digest()).toMatchObject({ digests: 2, photos: 2 });
    expect(order()).toEqual(["Cranes", "digest", "Cranes", "digest"]);
    expect(await photosTo()).toEqual([USER, OTHER]);
  });
  test("a step for one owner while another's photo is on its way: each gets the photo", async () => {
    await save("Cranes");
    await alert(NOW, OTHER);
    const [onItsWay, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let asked = 0;
    photo = async () => {
      if (++asked === 2) return second.resolve();
      onItsWay.resolve();
      await Promise.race([second.promise, Bun.sleep(1000)]);
    };
    const first = step(NOW);
    await onItsWay.promise;
    const results = await Promise.all([first, digest()]);
    expect(results.map((r) => r.photos)).toEqual([1, 1]);
    expect(await photosTo()).toEqual([USER, OTHER]);
  });

  test.each<[string, Partial<NonNullable<BotConfig["alertDigest"]>> | undefined]>([["off", {}], ["false", { bestSave: false }]])("switched %s: no query and no photo", async (_, over) => {
    await save("Cranes");
    const queries = [spyOn(messages, "lastMessageAt"), spyOn(messages, "listMessagesSince"), spyOn(proposals, "listSourcePagesAdded")];
    spies.push(...queries);
    expect(await digest(NOW, bot(over))).toStrictEqual({ digests: 1, notices: 0, failed: 0 });
    expect(order()).toEqual(["digest"]);
    expect(activity.join()).not.toMatch(/best save/i);
    expect(queries.map((q) => q.mock.calls.length)).toEqual([0, 0, 0]);
  });
});

/** The step's own limit passes in 300 ms instead of 3 s. */
const shortLimit = () => {
  const real = globalThis.setTimeout;
  spies.push(spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === BEST_SAVE_LIMIT_MS ? 300 : ms, ...rest)) as typeof setTimeout));
};
/** Storing the photo's row does this first. */
const beforeRow = (wait: () => Promise<unknown>) => {
  const real = messages.saveMessage;
  spies.push(spyOn(messages, "saveMessage").mockImplementation(async (m) => { if (m.source === "watcher:best-save") await wait(); return real(m); }));
};

describe("what is said and counted", () => {
  const line = () => `${botName} ${USER} system: Best save sent`;
  test("a photo and its digest, each once", async () => {
    await save("Cranes");
    expect(await digest()).toStrictEqual({ digests: 1, notices: 0, failed: 0, photos: 1 });
    expect(activity).toEqual([line(), `${botName} ${USER} system: Alert digest sent: 1 alert(s)`]);
  });
  test("a photo whose digest is refused", async () => {
    await save("Cranes");
    message = () => { throw refusal(); };
    expect(await digest()).toMatchObject({ digests: 0, photos: 1 });
    expect(await step(NOW + 60_000)).not.toHaveProperty("photos");
    expect(activity).toEqual([line()]);
  });
  test("two steps at once count it once", async () => {
    await save("Cranes");
    photo = () => Bun.sleep(200);
    const load = spyOn(messages, "lastMessageAt");
    spies.push(load);
    const results = await Promise.all([digest(), digest(NOW + 1)]);
    expect(load).toHaveBeenCalledTimes(1); // they did share the step
    expect(results.map((r) => r.photos ?? 0).sort()).toEqual([0, 1]);
    expect(activity.filter((a) => a === line())).toHaveLength(1);
  });
  test("its row is slow: it was sent, and that is counted and said", async () => {
    await save("Cranes");
    shortLimit();
    beforeRow(() => Bun.sleep(600));
    let result: DigestStepResult | undefined;
    const log = await loggedOn("default", async () => { result = await digest(); });
    expect(result!.photos).toBe(1);
    expect(activity).toContain(line());
    expect(log).toContain(`The best save sent to ${USER} is not stored yet: not done in 3 s`);
    expect(log).not.toMatch(/left out|may have arrived/);
    for (let i = 0; i < 100 && (await stored()).length === 0; i++) await Bun.sleep(50);
    expect(await stored()).toHaveLength(1);
  });
  test("its row cannot be stored: it is counted", async () => {
    await save("Cranes");
    beforeRow(() => Promise.reject(new Error("invented")));
    expect((await digest()).photos).toBe(1);
  });
});

describe("what counts as saved", () => {
  test.each<[string, Saved]>([
    ["no slides", { text: null }],
    ["no text on its slides", { text: { 754: [] } }],
    ["no page", { page: null }],
    ["a page that is only a draft", { over: { status: "draft" } }],
    ["a page of another kind", { over: { kind: "concept" } }],
    ["a page that was changed, not added", { over: { mode: "update" } }],
    ["a page in another wiki", { over: { wikiName: "harbour" } }],
    ["another bot's page", { over: { botName: "otherbot" } }],
    ["a link to no video", { url: "https://example.com/a" }],
    ["no link", { over: { sourceDocs: [] } }],
  ])("%s: only the digest, and nothing in the log", async (_, saved) => {
    await save("Cranes", saved);
    const log = await loggedOn("default", () => digest());
    expect(order()).toEqual(["digest"]);
    expect(log).not.toMatch(/best save|could not be read/i);
  });
  test("a page that is gone does not hide the next", async () => {
    await save("Tides", { page: null, text: { 3600: ["the tide"] } });
    await save("Cranes");
    await digest();
    expect(order()).toEqual(["Cranes", "digest"]);
  });
});

describe("the window", () => {
  const H = 3_600_000;
  test.each<[string, number | null, number, boolean]>([
    ["since the last digest", NOW - 5 * H, NOW - 5 * H + 1000, true],
    ["before the last digest", NOW - 5 * H, NOW - 5 * H - 1000, false],
    ["three days, when the last digest is older", NOW - 200 * H, NOW - 71 * H, true],
    ["not more than three days", NOW - 200 * H, NOW - 73 * H, false],
    ["24 hours with no digest before", null, NOW - 23 * H, true],
    ["not more than 24 hours then", null, NOW - 25 * H, false],
    ["nothing after now", null, NOW + 1000, false],
    ["the first moment is in it", june(10, "08:20"), june(10, "08:00"), true],
    ["now is not", null, NOW, false],
    ["from the slot of the last digest, not from when it was sent", june(10, "08:20"), june(10, "08:10"), true],
    ["not from before that slot", june(10, "08:20"), june(10, "07:59"), false],
  ])("%s", async (_, lastDigest, at, sentIt) => {
    if (lastDigest !== null) await told("watcher:digest", lastDigest);
    await told("watcher:health", NOW - 2 * H);
    await save("Cranes", { at });
    await digest();
    expect(order()).toEqual(sentIt ? ["Cranes", "digest"] : ["digest"]);
  });
  test("a page added while the digest was refused goes out in the next slot", async () => {
    await save("Cranes");
    message = () => { throw refusal(); };
    await digest();
    await save("Tides", { at: june(10, "13:05") });
    message = () => {};
    await step(june(10, "13:10"));
    await digest(june(10, "20:00"));
    expect(order()).toEqual(["Cranes", "digest", "Tides", "digest"]);
  });
  test("another bot's digest does not count", async () => {
    await told("watcher:digest", NOW - H);
    await getDb()`UPDATE messages SET bot_name = 'otherbot'`;
    await save("Cranes", { at: NOW - 3 * H });
    await digest();
    expect(order()).toEqual(["Cranes", "digest"]);
  });
});

describe("once", () => {
  const link = "[Watch from 0:05](https://www.youtube.com/watch?v=Cranes_____&t=5s)";
  test.each([[13, ["digest"]], [15, ["Cranes", "digest"]]])("sent %d days ago", async (days, expected) => {
    await told("watcher:best-save", NOW - days * 86_400_000, `**An older title**\n\n${link}`);
    await save("Cranes");
    await digest();
    expect(order()).toEqual(expected);
  });

  test("a refused digest: no photo on the next tries, and in the next slot the next best", async () => {
    await save("Cranes", { page: "# Cranes\n\n10 11 12" });
    await save("Tides");
    message = () => { throw refusal(); };
    await digest();
    await step(NOW + 60_000);
    expect(order()).toEqual(["Cranes"]);
    await step(june(10, "20:00"));
    expect(order()).toEqual(["Cranes", "Tides"]);
    message = () => {};
    await step(june(10, "20:01"));
    expect(order()).toEqual(["Cranes", "Tides", "digest"]);
  });

  test("the slot has had its digest: a second one brings no photo", async () => {
    await told("watcher:digest", june(10, "13:05"));
    await save("Cranes", { at: june(10, "13:07") });
    const w = makeWatcher({ userId: USER, botName });
    const id = await saveWatcher(w);
    await heldAlerts.holdAlerts({ ...w, id }, [{ id: "late", summary: "Berth 4", urgency: "low" }]);
    await getDb()`UPDATE held_alerts SET queued_at = ${new Date(NOW - 60_000)}`;
    await step(june(10, "13:10"));
    expect(order()).toEqual(["digest"]);
  });

  test("a row that cannot be written: said in the log, and not sent again", async () => {
    await save("Cranes");
    beforeRow(() => Promise.reject(new Error("invented")));
    message = () => { throw refusal(); };
    const log = await loggedOn("default", () => digest());
    expect(log).toContain("could not be stored: invented");
    message = () => {};
    await step(june(10, "20:00"));
    expect(order()).toEqual(["Cranes", "digest"]);
  });

  test("what is remembered without a row also ends after 14 days", async () => {
    await save("Cranes");
    beforeRow(() => Promise.reject(new Error("invented")));
    await digest();
    for (const day of [23, 25]) {
      await getDb()`UPDATE wiki_proposals SET resolved_at = ${new Date(june(day, "12:00"))}`;
      await digest(june(day, "13:00"));
    }
    expect(order()).toEqual(["Cranes", "digest", "digest", "Cranes", "digest"]);
  });

  test.each<[string, () => Error]>([
    ["Telegram refused it", refusal],
    ["Telegram asked for a wait", () => refusal(429)],
    ["nobody listens", () => socketError("ConnectionRefused")],
    ["no socket", () => socketError("FailedToOpenSocket")],
  ])("a photo that surely did not arrive goes with the next try: %s", async (_, error) => {
    await save("Cranes");
    photo = async () => { throw error(); };
    message = () => { throw error(); };
    const log = await loggedOn("default", async () => expect(await digest()).not.toHaveProperty("photos"));
    expect(log).toContain(`The best save for ${USER} is left out: `);
    expect(log).not.toMatch(/may have arrived|Cranes/);
    await step(NOW + 60_000);
    [photo, message] = [async () => {}, () => {}];
    await step(NOW + 120_000);
    expect(order()).toEqual(["Cranes", "digest"]);
  });

  test.each<[string, () => Error]>([
    ["the connection closed", () => socketError("ECONNRESET")],
    ["a 502 as a web page", () => noAnswer(new SyntaxError("invented"))],
    ["a 500 from Telegram", () => refusal(500)],
    ["a 502 from Telegram", () => refusal(502)],
  ])("a photo that may have arrived is not sent again: %s", async (_, error) => {
    await save("Cranes");
    arrived = () => { throw error(); };
    message = () => { throw error(); };
    const log = await loggedOn("default", async () => expect(await digest()).not.toHaveProperty("photos"));
    expect(log.match(new RegExp(`The best save for ${USER} may have arrived: `, "g"))).toHaveLength(1);
    expect(log).not.toMatch(/left out|Cranes/);
    expect(activity).toEqual([]);
    await step(NOW + 60_000);
    await step(NOW + 120_000);
    expect(order()).toEqual(["Cranes"]);
    message = () => {};
    await step(NOW + 180_000);
    expect(order()).toEqual(["Cranes", "digest"]);
  });
});

describe("it never costs a digest", () => {
  const broken = () => Promise.reject(new Error("invented"));
  test.each<[string, () => unknown]>([
    ["the last digest cannot be read", () => spies.push(spyOn(messages, "lastMessageAt").mockImplementation(broken))],
    ["the earlier photos cannot be read", () => spies.push(spyOn(messages, "listMessagesSince").mockImplementation(broken))],
    ["the saves cannot be read", () => spies.push(spyOn(proposals, "listSourcePagesAdded").mockImplementation(broken))],
    ["Telegram refuses the photo", () => (photo = () => Promise.reject(refusal()))],
  ])("%s: one warning without the title, and the digest", async (_, breakIt) => {
    await save("Cranes");
    await breakIt();
    const log = await loggedOn("default", () => digest());
    expect(order()).toEqual(["digest"]);
    expect(log.match(/is left out/g)).toHaveLength(1);
    expect(log).not.toContain("Cranes");
  });

  test("the picture goes away before it is read: one warning, no call to Telegram, and nothing noted as sent", async () => {
    await save("Cranes");
    const picture = join(root, "youtube", "Cranes_____", "754.jpg");
    const real = saves.loadSaves;
    const load = spyOn(saves, "loadSaves").mockImplementation(async (...a) => { const found = await real(...a); await rm(picture); return found; });
    spies.push(load);
    let asked = 0;
    photo = async () => void asked++;
    message = () => { throw refusal(); };
    const log = await loggedOn("default", () => digest());
    expect(asked).toBe(0);
    expect(log.match(/is left out/g)).toHaveLength(1);
    expect(log).not.toContain("Cranes");
    load.mockRestore();
    await slides("Cranes".padEnd(11, "_"), { 754: ["the tide"] });
    message = () => {};
    await step(NOW + 60_000);
    expect(order()).toEqual(["Cranes", "digest"]);
  });

  test("pages that cannot be read cost only themselves: one warning for all, without a title", async () => {
    for (const name of ["Tides", "Locks"]) {
      await save(name, { page: null });
      await mkdir(join(wikiDir, "sources", `${name}.md`), { recursive: true });
    }
    await save("Cranes");
    const log = await loggedOn("default", () => digest());
    expect(order()).toEqual(["Cranes", "digest"]);
    expect(log.match(/could not be read/g)).toHaveLength(1);
    expect(log).toContain("2 page(s) of saved videos could not be read: EISDIR ");
    expect(log).not.toMatch(/Tides|Locks/);
  });

  test("the limit leaves a shutdown time for the digest", () => expect(BEST_SAVE_LIMIT_MS + COMPARE_LIMIT_MS).toBeLessThanOrEqual(SHUTDOWN_TICK_WAIT_MS - 2000));

  test.each<[string, boolean]>([["ends when it is given up", true], ["ignores that", false]])("Telegram never answers and the call %s: the digest after the limit, one warning, no second photo", async (_, heeds) => {
    await save("Cranes");
    shortLimit();
    let asked = 0;
    photo = (signal) => {
      asked++;
      return new Promise((_, reject) => heeds && signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    };
    message = () => { throw refusal(); };
    const started = performance.now();
    const log = await loggedOn("default", async () => expect(await digest()).not.toHaveProperty("photos"));
    expect(performance.now() - started).toBeWithin(290, 2000);
    expect(log.match(/may have arrived: not done in 3 s/g)).toHaveLength(1);
    expect(log).not.toContain("left out");
    message = () => {};
    await step(june(10, "20:00"));
    expect(order()).toEqual(["digest"]);
    expect(asked).toBe(1);
  });

  test("a database that answers after the limit: no photo then", async () => {
    await save("Cranes");
    shortLimit();
    const real = proposals.listSourcePagesAdded;
    spies.push(spyOn(proposals, "listSourcePagesAdded").mockImplementation(async (...a) => { await Bun.sleep(400); return real(...a); }));
    expect(await loggedOn("default", () => digest())).toContain("is left out: not done in 3 s");
    await Bun.sleep(400);
    expect(order()).toEqual(["digest"]);
  });

  test("a bot without a wiki", async () => {
    await digest(NOW, { ...bot(), wikiDir: undefined });
    expect(order()).toEqual(["digest"]);
  });
});
