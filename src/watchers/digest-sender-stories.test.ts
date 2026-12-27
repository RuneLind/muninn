/** `oncePerStory` through the digest step, on the real test database with a fake Telegram and a made-up model, on invented alerts. */
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import { getDb } from "../db/client.ts";
import * as heldAlerts from "../db/held-alerts.ts";
import type { AlertToHold } from "../db/held-alerts.ts";
import { saveWatcher } from "../db/watchers.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { sendDueDigests } from "./digest-sender.ts";

setupTestDb();

const bot = (over: Partial<BotConfig> = {}) =>
  ({ name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00", "13:00", "20:00"] }, ...over }) as BotConfig;
/** Local time in Oslo. */
const june = (day: number, clock: string) => Date.parse(`2026-06-${String(day).padStart(2, "0")}T${clock}:00+02:00`);

let sent: { text: string }[];
const api = { sendMessage: async (_: string, text: string) => ({ message_id: 700 + sent.push({ text }) }) } as unknown as Api;
beforeEach(() => void (sent = []));

const alert = (id: string, over: Partial<AlertToHold> = {}): AlertToHold => ({ id, summary: `Berth ${id}`, urgency: "low", ...over });
/** `holdAlerts` stamps the real time, so `queued_at` is set after it. */
async function hold(queuedAt: number, alerts: AlertToHold[], over: Parameters<typeof makeWatcher>[0]): Promise<void> {
  const w = makeWatcher({ userId: "4242", botName: "harbourbot", name: "Harbour mail", ...over });
  const id = await saveWatcher(w);
  await heldAlerts.holdAlerts({ ...w, id }, alerts);
  await getDb()`UPDATE held_alerts SET queued_at = ${new Date(queuedAt)} WHERE watcher_id = ${id}`;
}
/** Collect the step's warnings and errors, until `reset()`. */
function logInto(lines: string[]): Promise<void> {
  const sink = (r: LogRecord) => void lines.push(r.message.map(String).join(""));
  return configure({
    reset: true, sinks: { sink },
    loggers: [{ category: ["muninn", "watchers", "digest"], sinks: ["sink"], lowestLevel: "warning" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" }],
  });
}
const rows = () => getDb()`SELECT * FROM held_alerts ORDER BY id`;
const states = async () => (await rows()).map((r) => [r.alert_id, r.sent_at !== null, r.failed_at !== null, r.claimed_at !== null, r.attempts]);

describe("a story is told once", () => {
  const slots = ["08:00", "13:00", "20:00"];
  const ONCE = bot({ alertDigest: { slots, oncePerStory: true } });
  /** Headlines with the same first word are alike. */
  const byFirstWord = async (text: string) => ["crane", "tide", "berth"].map((w) => Number(text.toLowerCase().startsWith(w)));
  const post = (id: string, headline: string, over: Partial<AlertToHold> = {}) => alert(id, { headline, url: `https://example.com/${id}`, ...over });
  const slot = async (time: string, posts: AlertToHold[], { b = ONCE, embed = byFirstWord as Parameters<typeof sendDueDigests>[3], day = 10, type = "x" as string } = {}) => {
    const now = june(day, time);
    await hold(now - 60_000, posts, { type } as Parameters<typeof makeWatcher>[0]);
    return sendDueDigests(api, b, () => now, embed);
  };
  const placements = async () => (await rows()).map((r) => r.placement);
  /** Move what has been sent to this many days before the 10th at 13:00. */
  const sentDaysAgo = (days: number) => getDb()`UPDATE held_alerts SET sent_at = ${new Date(june(10, "13:00") - days * 86_400_000)}`;
  let logged: string[];
  beforeEach(async () => {
    logged = [];
    await logInto(logged);
  });
  afterEach(() => reset());

  test("another post about it is left out of the next message, with a word", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    await slot("13:00", [post("b", "Crane now standing"), post("c", "Tide is high")]);
    expect(sent[1]!.text).toContain("Tide is high");
    expect(sent[1]!.text).not.toContain("Crane");
    expect(sent[1]!.text).toEndWith("Left out: 1 story you have had before");
    expect(await placements()).toEqual(["line", "repeat", "line"]);
    expect(logged).toEqual([]);
  });

  test("a new version is a line again", async () => {
    await slot("08:00", [post("a", "Crane 6.4 is up")]);
    await slot("13:00", [post("b", "Crane 6.5 is up"), post("c", "Crane 6.4 is standing")]);
    expect(sent[1]!.text).toMatch(/Crane 6\.5 is up[\s\S]*Left out: 1 story you have had before$/);
    expect(await placements()).toEqual(["line", "line", "repeat"]);
  });

  test("a new version is the line of its story, in the best post's place, also when another post of the story was a line the same day", async () => {
    await slot("08:00", [post("a", "Crane 6.4 is up")]);
    await slot("13:00", [post("a2", "Cranes stand", { url: "https://example.com/a", score: 0.9 }), post("b", "Crane 6.5 is up", { score: 0.2 }), post("c", "Tide is high", { score: 0.5 })]);
    expect(sent.at(-1)!.text).toMatch(/example\.com\/b">Crane 6\.5 is up<\/a> \(2 posts\)\n.*Tide is high<\/a>$/);
    expect(await placements()).toEqual(["line", "repeat", "line", "line"]);
  });

  test("a link that was any watcher's line earlier that day has been told, and the other post about it too", async () => {
    await slot("08:00", [post("a", "Crane is up")], { type: "anthropic" });
    await slot("13:00", [post("b", "Crane now standing", { score: 0.9 }), post("c", "Crane stands", { url: "https://example.com/a" }), post("d", "Tide is high")]);
    expect(await placements()).toEqual(["line", "repeat", "repeat", "line"]);
    expect(sent[1]!.text).toEndWith("Left out: 1 story you have had before");
  });

  test("without the switch it is a line again", async () => {
    await slot("08:00", [post("a", "Crane is up")], { b: bot() });
    await slot("13:00", [post("b", "Crane now standing")], { b: bot() });
    expect(sent[1]!.text).toContain("Crane now standing");
    expect(await placements()).toEqual(["line", "line"]);
  });

  for (const [days, told] of [[6, true], [8, false]] as const) {
    test(`a line from ${days} days ago ${told ? "told" : "no longer counts as telling"} it`, async () => {
      await slot("08:00", [post("a", "Crane is up")]);
      await sentDaysAgo(days);
      await slot("13:00", [post("b", "Crane now standing")]);
      expect(await placements()).toEqual(["line", told ? "repeat" : "line"]);
      expect(sent.length).toBe(told ? 1 : 2);
    });
  }

  for (const placement of ["more", "repeat"]) {
    test(`a post that was only «${placement}» has not told it`, async () => {
      await slot("08:00", [post("a", "Crane is up")]);
      await getDb()`UPDATE held_alerts SET placement = ${placement}`;
      await slot("13:00", [post("b", "Crane now standing")]);
      expect(await placements()).toEqual([placement, "line"]);
    });
  }

  test("only stories told before: nothing is sent and the rows are closed", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    expect(await slot("13:00", [post("b", "Crane now standing"), post("c", "Crane at last")])).toEqual({ digests: 0, notices: 0, failed: 0 });
    expect(sent.length).toBe(1);
    expect((await states()).map((s) => s.slice(1, 3))).toEqual([[true, false], [true, false], [true, false]]);
  });

  test("no X post due: the model is not asked", async () => {
    let asked = 0;
    const embed = async () => (asked++, [1]);
    await slot("08:00", [post("a", "Crane is up"), post("b", "Tide is high")], { type: "news", embed });
    expect([asked, sent.length]).toEqual([0, 1]);
  });

  /** Two posts about one story and an old one by its link: links alone still find the last. */
  const withoutVectors = async (embed: Parameters<typeof sendDueDigests>[3]) => {
    await slot("08:00", [post("a", "Crane is up")]);
    await sentDaysAgo(2);
    const result = await slot("13:00", [post("b", "Crane now standing"), post("c", "Tide is high"), post("d", "Mast", { url: "https://example.com/a" })], { embed });
    expect(result).toEqual({ digests: 1, notices: 0, failed: 0 });
    expect(sent[1]!.text).toMatch(/Crane now standing[\s\S]*Tide is high[\s\S]*Left out: 1 story/);
    expect(await placements()).toEqual(["line", "line", "line", "repeat"]);
    expect((await states()).map((s) => s.slice(1))).toEqual(Array.from({ length: 4 }, () => [true, false, true, 0]));
  };
  for (const [name, embed] of [["throws", async () => { throw new Error("invented"); }], ["gives null", async () => null]] as const) {
    test(`a model that ${name} costs the comparison, never the message`, async () => {
      await withoutVectors(embed);
      expect(logged).toEqual([expect.stringContaining("links alone")]);
    });
  }

  test("a model that never answers is given up after 5 seconds", async () => {
    const real = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: []) => real(fn, ms === 5_000 ? 0 : ms, ...args)) as typeof setTimeout);
    await withoutVectors(() => new Promise(() => {})).finally(() => spy.mockRestore());
    expect(logged).toEqual([expect.stringContaining("no answer from the model in 5 s")]);
  });

  test("earlier lines that cannot be read cost their stories, never the message, and today's links still count", async () => {
    await slot("08:00", [post("a", "Crane is up")]);
    const read = spyOn(heldAlerts, "listPostsListedSince").mockRejectedValue(new Error("invented"));
    const result = await slot("13:00", [post("b", "Crane now standing"), post("c", "Tide is high", { url: "https://example.com/a" })]).finally(() => read.mockRestore());
    expect([result.failed, sent.length, logged]).toEqual([0, 2, [expect.stringContaining("could not be read")]]);
    expect(await placements()).toEqual(["line", "line", "repeat"]);
    expect(sent[1]!.text).toEndWith("Left out: 1 story you have had before");
  });
});
