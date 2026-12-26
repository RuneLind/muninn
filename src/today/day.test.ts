/** The day put together from made-up rows: no database, no wiki folder, no model. */
import { describe, expect, test } from "bun:test";
import type { QueuedAlert } from "../db/held-alerts.ts";
import type { AddedSourcePage } from "../db/wiki-proposals.ts";
import type { SlideLine } from "../summaries/slide-text.ts";
import { assembleDay, rememberVectors, type DayRequest, type DaySources } from "./day.ts";

const oslo = (text: string, offset = "+02:00") => Date.parse(`${text}:00${offset}`);
const NOW = oslo("2026-06-10T14:00");

type Lines = Record<number, string[]>;
interface World extends Partial<DaySources> {
  rows?: AddedSourcePage[];
  pages?: Record<string, string>;
  slidesOf?: Record<string, Lines>;
  queued?: QueuedAlert[];
  waiting?: string[];
}
const line = (text: string, i: number): SlideLine => [text, 100, 100 + i * 40, 500, 30];

/** Rows are kept by time, as the database does it. */
const world = ({ rows = [], pages = {}, slidesOf = {}, queued = [], waiting = [], ...over }: World = {}): DaySources => ({
  owner: async () => ({ userId: "u1", timeZone: "Europe/Oslo" }),
  saves: async (_, from, to) => rows.filter((r) => r.addedAt >= from && r.addedAt < to),
  page: async (path) => pages[path.replace("/wiki/", "")] ?? null,
  slides: async (_, id) => new Map(Object.entries(slidesOf[id] ?? {}).map(([sec, lines]) => [Number(sec), lines.map(line)])),
  alerts: async (_, __, from, to) => queued.filter((r) => r.queuedAt >= from && r.queuedAt < to),
  drafts: async () => waiting,
  problems: async () => 0,
  embed: async (text) => VECTORS[text.split(":")[0]!] ?? null,
  ...over,
});
const day = (w: World, over: Partial<DayRequest> = {}) => assembleDay({ bot: { name: "harbourbot", wikiDir: "/wiki" }, now: NOW, newsDays: 90, ...over }, world(w));

let ids = 0;
const saved = (name: string, over: Partial<AddedSourcePage> & { url?: string } = {}): AddedSourcePage => ({
  targetPath: `sources/${name}.md`, addedAt: NOW - 3_600_000, status: "applied",
  doc: { collection: "videos", docId: `harbour/${name}.md`, title: `${name} as it was called`, url: over.url ?? `https://www.youtube.com/watch?v=${name.padEnd(11, "_")}` }, ...over,
});
const page = (name: string, text = `A page about ${name}.`) => ({ [`sources/${name}.md`]: `---\ntitle: ${name}\n---\n\n${text}\n` });
const alert = (over: Partial<QueuedAlert>): QueuedAlert => ({
  id: ++ids, claimedAt: 0, botName: "harbourbot", userId: "u1", watcherId: null, watcherType: "x", watcherName: "X", alertId: `a${ids}`, sender: null, subject: null,
  headline: null, url: null, score: null, urgency: "low", body: "", queuedAt: NOW - 60_000, attempts: 0, placement: null, ...over,
});
/** Headlines that begin with the same word are one story. */
const VECTORS: Record<string, number[]> = { Cranes: [1, 0, 0], Tides: [0, 1, 0], Lamps: [0, 0, 1] };
const post = (headline: string, over: Partial<QueuedAlert> = {}) => alert({ headline, url: `https://x.com/keeper${ids}/status/${ids + 100}`, score: 0.5, ...over });

describe("which day", () => {
  const today = saved("Cranes");
  test("today once something saved today has a page, else yesterday", async () => {
    expect((await day({ rows: [today], pages: page("Cranes") })).day).toBe("2026-06-10");
    expect((await day({ rows: [today] })).day).toBe("2026-06-09");
    expect((await day({ rows: [{ ...today, status: "draft" }], pages: page("Cranes") })).day).toBe("2026-06-09");
    expect((await day({})).day).toBe("2026-06-09");
  });
  test("the day asked for, never past today, and only a real date", async () => {
    const asked = async (wanted: string) => (await day({}, { wanted })).day;
    expect(await asked("2026-06-01")).toBe("2026-06-01");
    expect(await asked("2027-01-01")).toBe("2026-06-10");
    for (const wanted of ["2026-02-30", "2026-13-01", "yesterday", "", "0099-01-01", "2026-06-01T10:00"]) expect(await asked(wanted)).toBe("2026-06-09");
  });
  test("the days beside it", async () => {
    expect(await day({}, { wanted: "2026-06-10" })).toMatchObject({ today: true, previous: "2026-06-09", next: null });
    expect(await day({}, { wanted: "2026-06-09" })).toMatchObject({ today: false, next: { day: "2026-06-10", today: true } });
    expect(await day({}, { wanted: "2026-03-01" })).toMatchObject({ previous: "2026-02-28", next: { day: "2026-03-02", today: false } });
  });
});

describe("the day's bounds are the owner's midnight", () => {
  const names = async (wanted: string, times: Record<string, number>) => {
    const rows = Object.entries(times).map(([name, addedAt]) => saved(name, { addedAt }));
    const { saves } = await day({ rows, pages: Object.assign({}, ...Object.keys(times).map((n) => page(n))) }, { wanted, now: oslo("2026-12-01T12:00", "+01:00") });
    return [saves!.lead, ...saves!.also].filter(Boolean).map((s) => s!.title).sort();
  };
  test("23:59 and 00:01", async () => {
    const times = { Before: oslo("2026-06-08T23:59"), First: oslo("2026-06-09T00:01"), Last: oslo("2026-06-09T23:59"), After: oslo("2026-06-10T00:01") };
    expect(await names("2026-06-09", times)).toEqual(["First", "Last"]);
  });
  test("the day the clock goes forward is 23 hours, and the day it goes back 25", async () => {
    const spring = { Before: oslo("2026-03-28T23:59", "+01:00"), First: oslo("2026-03-29T00:01", "+01:00"), Last: oslo("2026-03-29T23:59"), After: oslo("2026-03-30T00:01") };
    expect(await names("2026-03-29", spring)).toEqual(["First", "Last"]);
    const autumn = { Before: oslo("2026-10-24T23:59"), First: oslo("2026-10-25T00:01"), Last: oslo("2026-10-25T23:59", "+01:00"), After: oslo("2026-10-26T00:01", "+01:00") };
    expect(await names("2026-10-25", autumn)).toEqual(["First", "Last"]);
  });
  test("another time zone, and Oslo's when the stored one is none", async () => {
    const at = { now: Date.parse("2026-06-10T22:30:00Z"), wanted: "2099-01-01" };
    const zone = async (timeZone: string) => (await day({ owner: async () => ({ userId: "u1", timeZone }) }, at)).day;
    expect(await zone("America/New_York")).toBe("2026-06-10");
    expect(await zone("Pacific/Auckland")).toBe("2026-06-11");
    expect(await zone("Harbour/Quay")).toBe("2026-06-11");
  });
});

describe("what was saved", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => i + 10).join(" ");
  test("the best save by its slide leads, and the slide opens the video there", async () => {
    const rows = [saved("Cranes"), saved("Tides"), saved("Lamps")];
    const { saves } = await day({
      rows, pages: { ...page("Cranes", `Cranes lift. ${twenty}`), ...page("Tides"), ...page("Lamps", `Lamps burn. ${twenty} 60 61 62 63`) },
      slidesOf: { Cranes_____: { 754: ["Lifting plan", "one", "two", "three"] }, Tides______: { 5: ["Low tide"] } },
    });
    expect(saves!.lead).toMatchObject({
      title: "Cranes", relPath: "sources/Cranes.md", url: "https://www.youtube.com/watch?v=Cranes_____",
      slide: { second: 754, picture: "/api/frames/youtube/Cranes_____/754.jpg", watch: "https://www.youtube.com/watch?v=Cranes_____&t=754s", headline: "Lifting plan" },
    });
    // A slide before none, though both are pages.
    expect(saves!.also.map((s) => s.title)).toEqual(["Tides", "Lamps"]);
  });
  test("with no slides the page with the most figures leads, also one that is no video; the newest of equals", async () => {
    const rows = [saved("Tides", { url: "https://example.com/tides" }), saved("Cranes"), saved("Lamps", { addedAt: NOW - 60_000 })];
    const many = { ...page("Tides", `Tides turn. ${twenty}`), ...page("Cranes"), ...page("Lamps") };
    expect((await day({ rows, pages: many })).saves!.lead).toMatchObject({ title: "Tides", slide: null });
    expect((await day({ rows, pages: { ...page("Cranes"), ...page("Tides"), ...page("Lamps") } })).saves!.lead!.title).toBe("Lamps");
  });
  test("a save with no page comes last and never leads", async () => {
    const rows = [saved("Waits", { status: "draft", addedAt: NOW - 1 }), saved("Refused", { status: "rejected" }), saved("Gone", { addedAt: NOW - 2 }), saved("Cranes"), saved("Tides", { addedAt: NOW - 7_200_000 })];
    const { saves } = await day({ rows, pages: { ...page("Cranes"), ...page("Tides"), ...page("Waits"), ...page("Refused") } }, { wanted: "2026-06-10" });
    expect(saves!.lead!.title).toBe("Cranes");
    expect(saves!.also.map(({ title, relPath, noPage }) => ({ title, relPath, noPage }))).toEqual([
      { title: "Tides", relPath: "sources/Tides.md", noPage: null },
      { title: "Waits as it was called", relPath: null, noPage: "waiting" },
      { title: "Gone as it was called", relPath: null, noPage: "gone" },
      { title: "Refused as it was called", relPath: null, noPage: "waiting" },
    ]);
    expect((await day({ rows: rows.slice(0, 2) }, { wanted: "2026-06-10" })).saves).toMatchObject({ lead: null, also: { length: 2 } });
  });
  test("a document drafted again after a refusal is one save", async () => {
    const again = saved("Cranes", { addedAt: NOW - 120_000 });
    const refused = { ...again, status: "rejected" as const, targetPath: "sources/Old.md" };
    for (const rows of [[{ ...refused, addedAt: NOW - 60_000 }, again], [again, { ...refused, addedAt: NOW - 180_000 }]]) {
      expect((await day({ rows, pages: page("Cranes") })).saves).toMatchObject({ lead: { title: "Cranes" }, also: [] });
    }
  });
  test("whole sentences, 420 characters for the lead and 190 for a card", async () => {
    const text = Array.from({ length: 20 }, (_, i) => `Sentence ${"abcdefghijklmnopqrst"[i]} is about forty characters long.`).join(" ");
    const { saves } = await day({ rows: [saved("Cranes"), saved("Tides")], pages: { ...page("Cranes", text), ...page("Tides", text) } });
    for (const [s, max] of [[saves!.lead!, 420], [saves!.also[0]!, 190]] as const) {
      expect(s.text.length).toBeLessThanOrEqual(max);
      expect(s.text.length).toBeGreaterThan(max - 50);
      expect(s.text).toEndWith("long.");
    }
  });
  test("a link that is not http(s) is dropped", async () => {
    const { saves } = await day({ rows: [saved("Waits", { status: "draft", url: "javascript:alert(1)" })] }, { wanted: "2026-06-10" });
    expect(saves!.also[0]!.url).toBeNull();
  });
});

describe("the news", () => {
  const news = async (queued: QueuedAlert[], over: World = {}) => (await day({ queued, ...over }, { wanted: "2026-06-10" })).news!;
  const yesterday = NOW - 24 * 3_600_000;

  test("posts are stories, the most posts first and the best-scored post's line; at most three accounts", async () => {
    const at = (name: string, n: number) => `https://x.com/${name}/status/${n}`;
    const { fresh, told } = await news([
      post("Tides: high", { url: at("tide", 1), score: 0.9 }),
      post("Cranes: a first look", { url: at("ann", 2), score: 0.4 }),
      post("Cranes: they lift", { url: at("bo", 3), score: 0.8 }),
      post("Cranes: again", { url: at("cy", 4), score: 0.3 }),
      post("Cranes: and again", { url: at("di", 5), score: null }),
      alert({ body: "a block with no headline" }),
    ]);
    expect(fresh).toEqual([
      { headline: "Cranes: they lift", url: at("bo", 3), posts: 4, accounts: ["bo", "ann", "cy"] },
      { headline: "Tides: high", url: at("tide", 1), posts: 1, accounts: ["tide"] },
    ]);
    expect(told).toEqual([]);
  });
  test("a story is told when a line of the seven days before had it", async () => {
    const queued = [post("Cranes: again"), post("Tides: new"), post("Lamps: new")];
    const before = (over: Partial<QueuedAlert>) => post("Cranes: first", { queuedAt: yesterday, placement: "line", ...over });
    const told = async (...earlier: QueuedAlert[]) => (await news([...earlier, ...queued])).told.map((s) => s.headline);
    expect(await told(before({}))).toEqual(["Cranes: again"]);
    expect(await told(before({ placement: "more" }))).toEqual([]);
    expect(await told(before({ queuedAt: oslo("2026-06-03T00:01") }))).toEqual(["Cranes: again"]);
    expect(await told(before({ queuedAt: oslo("2026-06-02T23:59") }))).toEqual([]);
    // A line of a message sent on the day itself is no earlier one.
    expect(await told(before({ queuedAt: NOW - 120_000 }))).toEqual([]);
  });
  test("without vectors the links decide", async () => {
    const url = "https://x.com/ann/status/1";
    const { fresh } = await news([post("Cranes: a", { url }), post("Cranes: b", { url }), post("Cranes: c")], { embed: async () => null });
    expect(fresh.map((s) => s.posts)).toEqual([2, 1]);
  });
  test("what Anthropic published, one link once", async () => {
    const url = "https://example.com/docs/en/files/overview";
    const { anthropic } = await news([
      alert({ watcherType: "anthropic", headline: "Overview", url }),
      alert({ watcherType: "anthropic", headline: "The same", url }),
      alert({ watcherType: "anthropic", headline: "No link", url: "javascript:alert(1)" }),
    ]);
    expect(anthropic).toEqual([{ headline: "Overview", url }, { headline: "No link", url: null }]);
  });
  test("mails by sender and subject; those about failed test runs are only counted", async () => {
    const mail = (sender: string | null, subject: string | null, body = "") => alert({ watcherType: "email", sender, subject, body });
    const failed = mail("GitHub <notifications@github.com>", "[quay/harbour] Run failed: CI - main (abc1234)");
    const { mails, failedRuns } = await news([mail('"Harbour Office" <office@example.com>', "Berth 4"), failed, failed, mail("<ann@example.com>", null, "**From** the _keeper_.")]);
    expect(mails).toEqual([{ sender: "Harbour Office", subject: "Berth 4" }, { sender: "ann@example.com", subject: "From the keeper." }]);
    expect(failedRuns).toBe(2);
  });
  test("a day with none, before and after its rows are deleted", async () => {
    const kept = async (wanted: string, queued: QueuedAlert[] = []) => (await day({ queued }, { wanted })).newsKeptDays;
    expect(await kept("2026-06-01")).toBeNull();
    expect(await kept("2026-03-13")).toBeNull();
    expect(await kept("2026-03-12")).toBe(90);
    expect(await kept("2026-03-12", [post("Tides", { queuedAt: oslo("2026-03-12T10:00", "+01:00") })])).toBeNull();
  });
});

test("the drafts that wait, by their pages' names, only on today and yesterday", async () => {
  const waiting = ["sources/Cranes at rest.mdx", "concepts/Tides.md"];
  const drafts = async (wanted: string) => (await day({ waiting }, { wanted })).drafts;
  expect(await drafts("2026-06-10")).toEqual(["Cranes at rest", "Tides"]);
  expect(await drafts("2026-06-09")).toHaveLength(2);
  expect(await drafts("2026-06-08")).toEqual([]);
});

describe("a source that fails costs its own part", () => {
  const broken = async () => { throw new Error("no answer"); };
  const full: World = { rows: [saved("Cranes")], pages: page("Cranes"), queued: [post("Tides: high")], waiting: ["a.md"] };
  const nulls = (d: Record<string, unknown>) => ["saves", "news", "drafts", "problems"].filter((k) => d[k] === null);
  test.each([
    ["saves", ["saves"]], ["page", ["saves"]], ["slides", ["saves"]], ["alerts", ["news"]], ["drafts", ["drafts"]], ["problems", ["problems"]], ["owner", []], ["embed", []],
  ] as const)("%s", async (source, gone) => {
    const got = await day({ ...full, [source]: broken }, { wanted: "2026-06-10" });
    expect(nulls(got as never)).toEqual([...gone]);
  });
  test("all of them, with no day asked for", async () => {
    const all = Object.fromEntries(["owner", "saves", "alerts", "drafts", "problems"].map((k) => [k, broken]));
    const got = await day(all);
    expect(got.day).toBe("2026-06-09");
    expect(nulls(got as never)).toHaveLength(4);
  });
});

test("a headline's vector is asked for once, and the one not used for longest goes first", async () => {
  const asked: string[] = [];
  const embed = rememberVectors(async (t) => (asked.push(t), t === "none" ? null : [1]), 2);
  for (const t of ["a", "b", "a", "c", "a", "b", "none", "none"]) await embed(t);
  expect(asked).toEqual(["a", "b", "c", "b", "none", "none"]);
});
