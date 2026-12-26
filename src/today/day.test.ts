/** The day put together from made-up rows: no database, no wiki folder, no model. One test reads slide files. */
import { afterEach, describe, expect, jest, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QueuedAlert } from "../db/held-alerts.ts";
import type { SentAlerts } from "../db/messages.ts";
import type { AddedSourcePage } from "../db/wiki-proposals.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { loggedOn } from "../test/logged.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { assembleDay, rememberVectors, type DayRequest, type DaySources } from "./day.ts";

const oslo = (text: string, offset = "+02:00") => Date.parse(`${text}:00${offset}`);
const NOW = oslo("2026-06-10T14:00");

type Lines = Record<number, string[]>;
interface World extends Partial<DaySources> {
  rows?: AddedSourcePage[];
  pages?: Record<string, string>;
  slidesOf?: Record<string, Lines>;
  queued?: QueuedAlert[];
  sent?: SentAlerts[];
  waiting?: string[];
}
const line = (text: string, i: number): SlideLine => [text, 100, 100 + i * 40, 500, 30];

/** Rows are kept by time, as the database does it. */
const world = ({ rows = [], pages = {}, slidesOf = {}, queued = [], sent = [], waiting = [], ...over }: World = {}): DaySources => ({
  owner: async () => ({ userId: "u1", timeZone: "Europe/Oslo" }),
  saves: async (_, from, to) => rows.filter((r) => r.addedAt >= from && r.addedAt < to),
  page: async (path) => pages[path.replace("/wiki/", "")] ?? null,
  slides: async (_, id) => new Map(Object.entries(slidesOf[id] ?? {}).map(([sec, lines]) => [Number(sec), lines.map(line)])),
  alerts: async (_, __, from, to) => queued.filter((r) => r.queuedAt >= from && r.queuedAt < to),
  sentAtOnce: async (_, __, from, to) => sent.filter((r) => r.createdAt >= from && r.createdAt < to),
  drafts: async () => waiting,
  failedRuns: async () => 0,
  lateWatchers: async () => 0,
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
    expect((await day({ owner: async () => { throw new Error("away"); } }, at)).day).toBe("2026-06-11");
  });
  test("the page is told the zone the day was made with", async () => {
    const told = async (timeZone: string) => (await day({ owner: async () => ({ userId: "u1", timeZone }) })).timeZone;
    expect(await told("Pacific/Auckland")).toBe("Pacific/Auckland");
    expect(await told("Harbour/Quay")).toBe("Europe/Oslo");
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
      slide: { second: 754, picture: "/api/frames/youtube/Cranes_____/754.jpg", watch: "https://www.youtube.com/watch?v=Cranes_____&t=754s" },
    });
    // A slide before none, though both are pages.
    expect(saves!.also.map((s) => s.title)).toEqual(["Tides", "Lamps"]);
  });
  test("with no slides the page with the most figures leads, also one that is no video; the newest of equals", async () => {
    const rows = [saved("Tides", { url: "https://example.com/tides" }), saved("Cranes"), saved("Lamps", { addedAt: NOW - 60_000 })];
    const many = { ...page("Tides", `Tides turn. ${twenty}`), ...page("Cranes"), ...page("Lamps") };
    expect((await day({ rows, pages: many })).saves!.lead).toMatchObject({ title: "Tides", slide: null });
    expect((await day({ rows, pages: { ...page("Cranes"), ...page("Tides"), ...page("Lamps") } })).saves!.lead!.title).toBe("Lamps");
    // A picture in a page is no text of a slide.
    expect((await day({ rows, pages: many, slidesOf: { Cranes_____: { 5: [] } } })).saves!.lead!.title).toBe("Tides");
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
  test("a save with no page keeps its slide", async () => {
    const rows = [saved("Waits", { status: "draft" }), saved("Gone")];
    const { saves } = await day({ rows, slidesOf: { Waits______: { 5: ["Low tide"] }, Gone_______: { 9: ["High tide"] } } }, { wanted: "2026-06-10" });
    expect(saves!.also.map((s) => [s.noPage, s.slide?.second])).toEqual([["waiting", 5], ["gone", 9]]);
  });
  // Root reads whatever the permissions say.
  test.skipIf(process.getuid?.() === 0)("a page or a slide file that cannot be read costs only itself, and the log has its kind and never a name", async () => {
    const names = ["Cranes", "Tides", "Lamps", "Kites", "Quays"];
    const rows = names.map((name) => saved(name));
    const pages = Object.assign({}, ...names.map((name) => page(name))) as Record<string, string>;
    const root = testTempDirSync(join(tmpdir(), "day-slides-"));
    const slideFile = (name: string, text: string) => {
      const dir = join(root, "youtube", name.padEnd(11, "_"));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "5.jpg"), "x");
      writeFileSync(join(dir, "text.json"), text);
      return join(dir, "text.json");
    };
    const good = JSON.stringify({ v: 1, slides: { 5: { bytes: 1, lines: ["Light", "one", "two"].map(line) } } });
    slideFile("Lamps", good);
    chmodSync(slideFile("Cranes", good), 0);
    slideFile("Kites", good.slice(0, -5));
    const secret = (path: string) => Object.assign(new Error(`EACCES: ${path}`), { code: "EACCES" });
    let got: Awaited<ReturnType<typeof day>>;
    const log = await loggedOn("default", async () => {
      got = await day({
        rows, pages,
        page: async (path) => { if (path.includes("Tides")) throw secret(path); return pages[path.replace("/wiki/", "")]!; },
        slides: (source, id, _, failed) => loadSlideText(source, id, root, failed),
      }, { wanted: "2026-06-10" });
    });
    const all = [got!.saves!.lead!, ...got!.saves!.also].map(({ title, noPage, slide }) => ({ title, noPage, slide: slide?.second }));
    expect(all.toSorted((a, b) => a.title.localeCompare(b.title))).toEqual([
      { title: "Cranes", noPage: null, slide: undefined },
      { title: "Kites", noPage: null, slide: undefined },
      { title: "Lamps", noPage: null, slide: 5 },
      { title: "Quays", noPage: null, slide: undefined },
      { title: "Tides as it was called", noPage: "gone", slide: undefined },
    ]);
    const said = log.split("\n").filter((l) => l.includes("could not be read"));
    expect(said).toEqual([expect.stringContaining("3 page(s) or slide file(s) of the day's saves could not be read: ")]);
    // Two of the three are of one kind.
    expect(said[0]!.match(/Error EACCES|SyntaxError/g)!.sort()).toEqual(["Error EACCES", "SyntaxError"]);
    expect(log).not.toMatch(new RegExp([...names, "wiki/", root].join("|")));
  });
  test("a stored title, link or id that is no text costs only itself", async () => {
    const odd = (name: string, doc: object) => saved(name, { doc: { ...saved(name).doc!, ...doc } });
    const rows = [odd("Cranes", { docId: 7 }), { ...odd("Tides", { title: 1984 }), status: "draft" as const }, odd("Lamps", { url: 7 })];
    const { saves } = await day({ rows, pages: { ...page("Cranes"), ...page("Lamps") }, slidesOf: { Cranes_____: { 5: ["Light", "one"] } } }, { wanted: "2026-06-10" });
    expect(saves!.lead).toMatchObject({ title: "Cranes", slide: { second: 5 } });
    expect(saves!.also.map(({ title, url }) => ({ title, url }))).toEqual([{ title: "Lamps", url: null }, { title: "Tides", url: "https://www.youtube.com/watch?v=Tides______" }]);
  });
  test("a title is plain text of at most 200 characters, cut at a word", async () => {
    const titles = async (title: string) => {
      const { saves } = await day({ rows: [saved("Cranes"), { ...saved("Waits"), status: "draft", doc: { ...saved("Waits").doc!, title } }], pages: { "sources/Cranes.md": `# ${title}\n\nText.\n` } }, { wanted: "2026-06-10" });
      return [saves!.lead!.title, saves!.also[0]!.title];
    };
    expect(await titles("**Cranes** that `lift`")).toEqual(["Cranes that lift", "Cranes that lift"]);
    expect(await titles("***")).toEqual(["***", "***"]);
    for (const title of await titles("harbour ".repeat(40))) {
      expect(title).toEndWith(" harbour…");
      expect(title.length).toBeWithin(190, 201);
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
    for (const url of ["javascript:alert(1)", "ftp://example.com/tides"]) {
      const { saves } = await day({ rows: [saved("Waits", { status: "draft", url })] }, { wanted: "2026-06-10" });
      expect(saves!.also[0]!.url).toBeNull();
    }
  });
});

const mailAlert = (sender: string | null, subject: string | null, over: Partial<QueuedAlert> = {}) => alert({ watcherType: "email", sender, subject, ...over });

describe("the news", () => {
  const news = async (queued: QueuedAlert[], over: World = {}) => (await day({ queued, ...over }, { wanted: "2026-06-10" })).news!;
  const yesterday = NOW - 24 * 3_600_000;
  const at = (name: string, n: number) => `https://x.com/${name}/status/${n}`;

  test("posts are stories, the most posts first and the best-scored post's line; at most three accounts", async () => {
    const { fresh, told, compared } = await news([
      post("Tides: high", { url: at("tide", 1), score: 0.9 }),
      post("Cranes: a first look", { url: at("ann", 2), score: 0.4 }),
      post("Cranes: they lift", { url: at("bo", 3), score: 0.8 }),
      post("Cranes: again", { url: at("cy", 4), score: 0.3 }),
      post("Cranes: and again", { url: at("di", 5), score: null }),
    ]);
    expect(fresh).toEqual([
      { headline: "Cranes: they lift", url: at("bo", 3), posts: 4, accounts: ["bo", "ann", "cy"] },
      { headline: "Tides: high", url: at("tide", 1), posts: 1, accounts: ["tide"] },
    ]);
    expect([told, compared]).toEqual([[], true]);
  });
  test("of stories with as many posts the best score is first", async () => {
    const scored = async (...scores: number[]) => (await news([post("Tides: high", { score: scores[0] }), post("Cranes: up", { score: scores[1] }), post("Lamps: on", { score: scores[2] })])).fresh.map((s) => s.headline.split(":")[0]);
    expect(await scored(0.2, 0.9, 0.5)).toEqual(["Cranes", "Lamps", "Tides"]);
    expect(await scored(0.9, 0.5, 0.2)).toEqual(["Tides", "Cranes", "Lamps"]);
  });
  test("a post that two watchers found is one post, and an account is named once", async () => {
    const { fresh } = await news([
      post("Tides: high", { url: at("tide", 1) }), post("Tides: higher", { url: `${at("tide", 1)}?utm_source=quay` }), post("Tides: highest", { url: at("tide", 1) }),
      post("Cranes: up", { url: at("ann", 2) }), post("Cranes: down", { url: at("ann", 3) }),
      post("Lamps: on", { url: at("i", 4) }),
    ]);
    expect(fresh.map((s) => [s.headline.split(":")[0], s.posts, s.accounts])).toEqual([["Cranes", 2, ["ann"]], ["Tides", 1, ["tide"]], ["Lamps", 1, []]]);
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
  test("the seven days before begin at midnight, also when the clock was changed since", async () => {
    const told = async (wanted: string, line: number, now: number) => {
      const queued = [post("Cranes: first", { queuedAt: line, placement: "line" }), post("Cranes: again", { queuedAt: now })];
      return (await day({ queued }, { wanted, now })).news!.told.length;
    };
    const [spring, autumn] = [oslo("2026-04-01T12:00"), oslo("2026-10-28T12:00", "+01:00")];
    expect(await told("2026-04-01", oslo("2026-03-24T23:30", "+01:00"), spring)).toBe(0);
    expect(await told("2026-04-01", oslo("2026-03-25T00:30", "+01:00"), spring)).toBe(1);
    expect(await told("2026-10-28", oslo("2026-10-20T23:30"), autumn)).toBe(0);
    expect(await told("2026-10-28", oslo("2026-10-21T00:30"), autumn)).toBe(1);
  });
  test("an earlier line without a headline tells no story", async () => {
    const url = at("ann", 1);
    const bare = (over: Partial<QueuedAlert>) => alert({ url, placement: "line", queuedAt: yesterday, ...over });
    expect((await news([bare({}), post("Cranes: up", { url })])).told).toEqual([]);
    expect((await news([bare({ watcherType: "anthropic", headline: "Cranes: up" }), post("Cranes: up", { url })])).told).toEqual([]);
    expect((await news([bare({ headline: "Something else" }), post("Cranes: up", { url })])).told).toHaveLength(1);
  });
  test("a post queued at midnight belongs to the day that begins", async () => {
    const midnight = post("Cranes: at midnight", { queuedAt: oslo("2026-06-10T00:00"), placement: "line" });
    const of = async (wanted: string) => (await day({ queued: [midnight] }, { wanted })).news!;
    expect(await of("2026-06-10")).toMatchObject({ fresh: [{ headline: "Cranes: at midnight" }], told: [] });
    expect((await of("2026-06-09")).fresh).toEqual([]);
    // The day the clock goes back has 25 hours.
    const last = [post("Tides: in the last hour", { queuedAt: oslo("2026-10-25T23:30", "+01:00") })];
    expect((await day({ queued: last }, { wanted: "2026-10-25", now: oslo("2026-10-27T12:00", "+01:00") })).news!.fresh).toHaveLength(1);
  });
  test("without vectors the links decide, and the page is told so", async () => {
    const url = "https://x.com/ann/status/1";
    const three = [post("Cranes: a", { url }), post("Cranes: b", { url }), post("Cranes: c")];
    const log = await loggedOn("default", async () => {
      const got = await news(three, { embed: async (text) => { throw new Error(`no vector for ${text}`); } });
      expect(got.fresh.map((s) => s.posts)).toEqual([1, 1]);
      expect(got.compared).toBe(false);
    });
    expect(log).toContain("The day's headlines were not compared: Error");
    expect(log).not.toMatch(/Cranes|Alert digest/);
  });
  test("what Anthropic published, one link once however it is written", async () => {
    const url = "https://example.com/docs/en/files/overview";
    const { anthropic } = await news([
      alert({ watcherType: "anthropic", headline: "Overview", url }),
      alert({ watcherType: "anthropic", headline: "The same", url: "http://www.example.com/docs/en/files/overview/?utm_source=quay" }),
      alert({ watcherType: "anthropic", headline: "No link", url: "javascript:alert(1)" }),
    ]);
    expect(anthropic).toEqual([{ headline: "Overview", url }, { headline: "No link", url: null }]);
  });
  test("a headline is plain text of at most 200 characters", async () => {
    const long = `**Cranes:** ${"harbour ".repeat(40)}`;
    const { fresh, anthropic } = await news([post(long, { url: "https://x.com/ann/status/7" }), alert({ watcherType: "anthropic", headline: long })], { embed: async () => [1] });
    for (const { headline } of [fresh[0]!, anthropic[0]!]) {
      expect(headline).toStartWith("Cranes: harbour ");
      expect(headline).toEndWith(" harbour…");
      expect(headline.length).toBeWithin(190, 201);
    }
  });
  test("a day whose rows are deleted by now says how long they are kept", async () => {
    const kept = async (wanted: string, over: World = {}) => (await day(over, { wanted })).newsKeptDays;
    expect(await kept("2026-06-01")).toBeNull();
    expect(await kept("2026-03-13")).toBeNull();
    expect(await kept("2026-03-12")).toBe(90);
    const then = oslo("2026-03-12T10:00", "+01:00");
    expect(await kept("2026-03-12", { queued: [post("Tides", { queuedAt: then })] })).toBeNull();
    // Messages can be kept for longer, and are no news.
    expect(await kept("2026-03-12", { sent: [{ watcherType: "email", content: "Mail\n One", createdAt: then }] })).toBe(90);
  });
});

describe("the other alerts", () => {
  const alerts = async (over: World) => (await day(over, { wanted: "2026-06-10" })).alerts;
  const none = { urgent: [], mails: [], failedRuns: 0, others: [], unlisted: 0, heldUnread: false, sentUnread: false };
  const message = (watcherType: string, content: string, ago = 60_000): SentAlerts => ({ watcherType, content: `Header\n${content}`, createdAt: NOW - ago });

  test("held mails by sender and subject; those about failed test runs are only counted", async () => {
    const failed = mailAlert("GitHub <notifications@github.com>", "[quay/harbour] Run failed: CI - main (abc1234)");
    const queued = [mailAlert("Tide Office", "Storm", { urgency: "high" }), mailAlert('"Harbour Office" <office@example.com>', "Berth 4"), failed, failed, mailAlert("<ann@example.com>", null, { body: "**Fra:** Ann — about the _keeper_" }), mailAlert(null, null, { body: "**From** nobody" }), mailAlert(null, "Berth 5", { body: "**Fra:** Bo — about the keys" })];
    expect(await alerts({ queued })).toEqual({
      ...none, failedRuns: 2,
      urgent: [{ sender: "Tide Office", text: "Storm" }],
      mails: [{ sender: "Harbour Office", text: "Berth 4" }, { sender: "ann@example.com", text: "about the keeper" }, { sender: "", text: "From nobody" }, { sender: "Bo", text: "Berth 5" }],
    });
  });
  test("mails sent at once: the urgent ones apart, the failed test runs by their words, in the order they came", async () => {
    const sent = [
      message("email", " 🔴 **Fra:** Harbour Office — Storm at **nine**\n\n 🟡 **From:** Ann (quay) — Berth 4 is free\n\n **Fra:** GitHub — [quay/harbour] PR run failed: CI"),
      message("email", " 🟡 **Fra:** GitHub — [quay/harbour] Run failed: Deploy to prod\n\n 🔴 **Fra:** GitHub — Run failed: CI\n\n No sender here", 30_000),
    ];
    expect(await alerts({ sent, queued: [mailAlert("Tide Office", "High water", { queuedAt: NOW - 45_000 })] })).toEqual({
      ...none, failedRuns: 1,
      urgent: [{ sender: "Harbour Office", text: "Storm at nine" }, { sender: "GitHub", text: "Run failed: CI" }],
      mails: [
        { sender: "Ann (quay)", text: "Berth 4 is free" }, { sender: "Tide Office", text: "High water" },
        { sender: "GitHub", text: "[quay/harbour] Run failed: Deploy to prod" }, { sender: "", text: "No sender here" },
      ],
    });
  });
  const sentMails = (...mails: string[]) => alerts({ sent: [message("email", mails.map((m) => ` ${m}`).join("\n\n"))] });
  test.each([
    "GitHub — PR CI failed", "Quay — ci fail", "Quay — the PR-CI fails", "Quay — CI is failing", "Quay — CI failure on main", "Quay — CI failures on main", "Quay — CI-feil i harbour", "GitHub — CI feilet på main", "Quay — CI feiler", "Quay — CI feila", "Quay — CI feilede", "GitHub — CI er rød", "GitHub — CI rødt på main", "GitHub — CI is red",
    "GitHub — PR run failed", "GitHub — both runs failed", "GitHub — en kjøring feilet", "Quay — [quay/harbour] kjøringen feilet", "GitHub — to kjøringer feilet", "GitHub — kjøringene feilet", "GitHub — the workflow failed", "GitHub — the test failed", "GitHub — tests failed on main", "GitHub — testene feilet",
    "GitHub — typecheck fail", "GitHub — the build failed", "GitHub — et bygg feilet", "GitHub — bygget feilet", "GitHub — test job failed", "GitHub — a job failed", "GitHub — 10 jobs failed", "GitHub — en jobb feilet", "GitHub — jobben feilet",
    "GitHub — CI-kjøring feilet for «Lamps»", "Ann Pier — CI-kjøringen for harbour-PR-en «Move the crane: north, then south» (5e6eca4) feilet", 'Ann Pier — CI for "Fix the lamp." failed', "Ann Pier — CI for “Fix the lamp.” failed", "GitHub — tests (north, south) failed",
    "Quay — [quay-2.0/harbour-4.io] run failed", "Quay — «Lamps» [quay/harbour] run failed", "[quay/release-lamps] Run failed: CI - main (abc1234)", "GitHub — PR run failed: CI - Publish the tide table (abc1234)", "[quay/harbour] PR run failed: CI - Release the lock (abc1234)",
    "GitHub — typecheck + test failed on main branch", "GitHub — harbour typecheck/test and lint failures", "GitHub — CI failed after the last run passed", "GitHub — CI failed on pådeploy", "GitHub — test_lamps failed",
    "Ann <notifications@github.com> — PR run failed: Lamps", "Tide Office <post@github.com> — The test failed", "no-reply@release.example.org — CI failed", "Tide <post@release.example.org> — CI failed",
  ])("a sent mail about a failed test run: %s", async (text) => expect(await sentMails(`**Fra:** ${text}`)).toEqual({ ...none, failedRuns: 1 }));
  test.each([
    ["GitHub", "Review requested: Fix failing tests"], ["GitHub", "PR merged: Fix CI failures"], ["GitHub", "CI passed, 0 failures"], ["GitHub", "CI passes again after the failed run"], ["GitHub", "CI fixed after three failed runs"],
    ["GitHub", "CI passed after a failure"], ["GitHub", "CI is passing after a failure"], ["GitHub", "The tests pass after a failure"], ["GitHub", "Fix CI failures"], ["GitHub", "Ann fixes CI failures"], ["GitHub", "CI bestått etter en feil"], ["GitHub", "CI er grønn etter en feil"], ["GitHub", "CI er grønt etter en feil"], ["GitHub", "CI is green after a failure"],
    ["GitHub", "No CI failures this week"], ["GitHub", "Ingen CI-feil"], ["GitHub", "CI har 0 feil"], ["GitHub", "CI passed on main"], ["GitHub", "CI has no failsafe"],
    ["GitHub", "New workflow; it failed"], ["GitHub", "New workflow, it failed"], ["GitHub", "New workflow. It failed"], ["GitHub", "New workflow! It failed"], ["GitHub", "New workflow? It failed"], ["GitHub", "New workflow: it failed"], ["GitHub", "A failing workflow"], ["GitHub", "The lamp «CI failed» is new"], ["GitHub", "Your payment failed"],
    ["GitHub", "Release build failed on main"], ["GitHub", "Deploy workflow failed on main"], ["GitHub", "Publishing after the tests failed"], ["GitHub", "Utrullingen av bygget feilet"], ["GitHub", "Deploykjøringen feilet"], ["GitHub", "The release failed in CI"], ["GitHub", "CI job deploy_quay failed"], ["GitHub", "CI job quay_deploy failed"], ["GitHub", "CI - deploy job failed"],
    ["", "[quay/harbour] Run failed: Deploy to prod"], ["", "[quay/harbour] Run failed: Deploy - main (abc1234)"], ["GitHub", "CI failed: Deployment to quay"],
    ["Reading List", "New paper: CI and why it fails"], ["CI Weekly", "Why builds fail"], ["Test/Co", "Payment failed"], ["Pay Office", "Payroll run and/or test failed"], ["Pay Office", "Payroll run failed for you"], ["Quay", "The run failed in quay/harbour"], ["Quay", "The run failed, see https://github.com/quay"],
    ["post@ci.example.org", "The pump failed"], ["Quay", "Påci feilet"], ["GitHub", "testså feilet"], ["GitHub", "tests åfeil"], ["GitHub", "tests feilå"], ["GitHub", "CI2 failed"], ["Quay", "The run in [quay/harbour] failed"], ["Quay", "[harbour] The run failed"],
  ])("a sent mail about something else: %s — %s", async (sender, text) => expect(await sentMails(`**Fra:** ${sender && `${sender} — `}${text}`)).toEqual({ ...none, mails: [{ sender, text }] }));
  test("an address says only whether a mail is GitHub's", async () => {
    for (const mail of ["Tide <post@ci.example.org> — The pump failed", "Tide Office <post@github.com> — Payment failed, build minutes paused"]) expect((await sentMails(`**Fra:** ${mail}`)).failedRuns).toBe(0);
  });
  test("a sender is shown without an address, unless there is nothing else", async () => {
    const { mails } = await sentMails("**Fra:** Harbour Office <post@example.org> — Storm at nine", '**Fra:** "Ann" <ann@example.org> — Berth 4', "**Fra:** <bo@example.org> — Berth 5", "**Fra:** cy@example.org — Berth 6",
      '**Fra:** "" <di@example.org> — Berth 7', "**Fra:** Harbour <ed@example.org> (via Tide) — Berth 8");
    expect(mails.map((m) => m.sender)).toEqual(["Harbour Office", "Ann", "bo@example.org", "cy@example.org", "di@example.org", "Harbour (via Tide)"]);
  });
  test("the oldest messages are HTML and are read as the others", async () => {
    expect(await sentMails("🔴 <b>Fra:</b> Harbour Office — Storm at <b>nine</b>", "<b>From:</b> Tide <tide@example.org> — High water", "<b>Fra:</b> GitHub — PR CI failed", "**Fra:** Ann — the <b> tag")).toEqual({
      ...none, failedRuns: 1, urgent: [{ sender: "Harbour Office", text: "Storm at nine" }],
      mails: [{ sender: "Tide", text: "High water" }, { sender: "Ann", text: "the <b> tag" }],
    });
  });
  test("a long text is cut at a word, a long sender too, and what another watcher found", async () => {
    const long = "harbour ".repeat(40);
    const { mails, others } = await alerts({ queued: [mailAlert(long, long), alert({ watcherType: "news", body: long })], sent: [message("email", ` **Fra:** Bo — ${long}`, 30_000)] });
    for (const text of [mails[0]!.sender, mails[0]!.text, mails[1]!.text, others[0]!.text]) {
      expect(text).toEndWith(" harbour…");
      expect(text.length).toBeWithin(150, 161);
    }
  });
  test("what another watcher found, by its name and the first sentence", async () => {
    const queued = [alert({ watcherType: "wiki-linter", watcherName: "Page check", body: "**Two pages** have no links. A third has one." }), alert({ watcherType: "news", watcherName: "Harbour news", headline: "The quay opens", body: "More." })];
    expect(await alerts({ queued })).toEqual({ ...none, others: [{ from: "Page check", text: "Two pages have no links." }, { from: "Harbour news", text: "The quay opens" }] });
  });
  test("what the page cannot list is counted: a post without a headline, and what other watchers sent at once", async () => {
    const queued = [alert({ body: "a block" }), alert({ watcherType: "anthropic", headline: " " }), post("Tides: high"), alert({ watcherType: "anthropic", headline: "Overview" })];
    const sent = [message("x", " **All posts**\n\n- one\n- two"), message("wiki-linter", " One\n\n Two")];
    expect((await alerts({ queued, sent })).unlisted).toBe(5);
  });
  test("they are asked for the bot's owner, and without an owner nobody's are shown", async () => {
    const asked: unknown[] = [];
    const spy: World = {
      alerts: async (bot, user) => (asked.push([bot, user]), [mailAlert("Ann", "Theirs")]),
      sentAtOnce: async (bot, user) => (asked.push([bot, user]), [message("email", " Theirs")]),
    };
    expect((await alerts(spy)).mails).toHaveLength(2);
    expect(asked).toEqual([["harbourbot", "u1"], ["harbourbot", "u1"]]);
    for (const owner of [async () => ({ userId: null, timeZone: "Europe/Oslo" }), async () => { throw new Error("no answer"); }]) {
      const got = await day({ ...spy, owner }, { wanted: "2026-06-10" });
      expect(got.news).toBeNull();
      expect(got.alerts).toEqual({ ...none, heldUnread: true, sentUnread: true });
    }
    expect(asked).toHaveLength(2);
  });
});

test("the drafts that wait, by their pages' names, only on today and yesterday", async () => {
  const waiting = ["sources/Cranes at rest.mdx", "concepts/Tides.md", "concepts/Cranes at rest.md"];
  const drafts = async (wanted: string) => (await day({ waiting }, { wanted })).drafts;
  expect(await drafts("2026-06-10")).toEqual([{ name: "Cranes at rest", drafts: 2 }, { name: "Tides", drafts: 1 }]);
  expect(await drafts("2026-06-09")).toHaveLength(2);
  expect(await drafts("2026-06-08")).toEqual([]);
});

describe("a source that fails costs its own part", () => {
  const SECRET = "the keeper's letter";
  const broken = async () => { throw Object.assign(new Error(SECRET), { code: "57014" }); };
  const never = () => new Promise<never>(() => {});
  const full: World = { rows: [saved("Cranes")], pages: page("Cranes"), queued: [post("Tides: high")], waiting: ["a.md"] };
  const unread = (d: Awaited<ReturnType<typeof day>>) => [
    ...(["saves", "news", "drafts", "failedRuns", "lateWatchers"] as const).filter((k) => d[k] === null), ...(["heldUnread", "sentUnread"] as const).filter((k) => d.alerts[k]),
  ];
  const cases = [
    ["saves", ["saves"]], ["page", []], ["slides", []], ["alerts", ["news", "heldUnread"]], ["sentAtOnce", ["sentUnread"]], ["drafts", ["drafts"]],
    ["failedRuns", ["failedRuns"]], ["lateWatchers", ["lateWatchers"]], ["owner", ["news", "heldUnread", "sentUnread"]],
  ] as const;
  afterEach(() => void jest.useRealTimers());

  // The reader of slides never throws: what it does instead is tested with the saves.
  test.each(cases.filter(([source]) => source !== "slides"))("%s, and the log has the error's kind, never its text", async (source, gone) => {
    const log = await loggedOn("default", async () => expect(unread(await day({ ...full, [source]: broken }, { wanted: "2026-06-10" }))).toEqual([...gone]));
    expect(log).toContain("could not be read: Error 57014");
    expect(log).not.toContain(SECRET);
  });
  test.each(cases)("%s, which has not answered after four seconds, and the log says so", async (source, gone) => {
    const log = await loggedOn("default", async () => {
      jest.useFakeTimers();
      let done = false;
      const got = day({ ...full, [source]: never }, { wanted: "2026-06-10" }).finally(() => (done = true));
      const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };
      await settle();
      jest.advanceTimersByTime(3_999);
      await settle();
      expect(done).toBe(false);
      jest.advanceTimersByTime(1);
      await settle();
      expect(done).toBe(true);
      expect(unread(await got)).toEqual([...gone]);
    });
    expect(log).toContain("could not be read: Error late");
  });
  test("all of them, with no day asked for, and the saves are asked for once", async () => {
    let asked = 0;
    const all = Object.fromEntries(["owner", "alerts", "sentAtOnce", "drafts", "failedRuns", "lateWatchers"].map((k) => [k, broken]));
    const got = await day({ ...all, saves: () => (asked++, broken()) });
    expect(got.day).toBe("2026-06-09");
    expect(unread(got)).toHaveLength(7);
    expect(asked).toBe(1);
  });
});

describe("a headline's vector", () => {
  test("is asked for once, and the one not used for longest goes first", async () => {
    const asked: string[] = [];
    const embed = rememberVectors(async (t) => (asked.push(t), t === "none" ? null : [1]), 2);
    for (const t of ["a", "b", "a", "c", "a", "b", "none", "none"]) await embed(t);
    expect(asked).toEqual(["a", "b", "c", "b", "none", "none"]);
  });
  test("is kept for hundreds of headlines", async () => {
    let asked = 0;
    const embed = rememberVectors(async () => (asked++, [1]));
    for (let i = 0; i < 1_000; i++) await embed(`headline ${i % 500}`);
    expect(asked).toBe(500);
  });
  test("is asked for once by two pages at a time, and again after an error", async () => {
    let asked = 0;
    let fails = true;
    const embed = rememberVectors(async () => { asked++; await Promise.resolve(); if (fails) throw new Error("no model"); return [1]; });
    const both = () => Promise.allSettled([embed("a"), embed("a")]);
    expect((await both()).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(asked).toBe(1);
    fails = false;
    expect((await both()).map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(asked).toBe(2);
  });
});
