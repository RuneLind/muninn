/** The day put together from made-up rows: no database, no wiki folder, no model. One test reads slide files. */
import { afterEach, describe, expect, jest, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlertRef } from "../db/done-alerts.ts";
import type { QueuedAlert } from "../db/held-alerts.ts";
import type { SentAlerts } from "../db/messages.ts";
import type { AddedSourcePage } from "../db/wiki-proposals.ts";
import { loadSlideText, type SlideLine } from "../summaries/slide-text.ts";
import { loggedOn } from "../test/logged.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { fixtureTheme, fixtureThemeMap } from "../test/theme-map-fixture.ts";
import type { WikiIndex } from "../wiki/store.ts";
import type { ShelfAsk } from "./shelf.ts";
import { assembleDay, rememberVectors, sharedWhileRunning, type DayRequest, type DaySources } from "./day.ts";

const oslo = (text: string, offset = "+02:00") => Date.parse(`${text}:00${offset}`);
const NOW = oslo("2026-06-10T14:00");
const DAY = 24 * 3_600_000;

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
  doneAlerts: async () => [],
  drafts: async () => waiting,
  failedRuns: async () => 0,
  lateWatchers: async () => 0,
  embed: async (text) => VECTORS[text.split(":")[0]!] ?? null,
  themeMap: async () => null,
  lastIndex: () => null,
  index: async () => null,
  shelf: async () => null,
  ...over,
});
const day = (w: World, over: Partial<DayRequest> = {}) => assembleDay({ bot: { name: "harbourbot", wikiDir: "/wiki" }, collection: "quay", now: NOW, newsDays: 90, ...over }, world(w));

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

const mailAlert = (sender: string | null, subject: string | null, over: Partial<QueuedAlert> = {}) => alert({ watcherType: "email", sender, subject, ...over });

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

describe("what came today, on yesterday's page", () => {
  const at = (time: string) => oslo(`2026-06-10T${time}`);
  const storm = mailAlert("Ann", "Storm", { urgency: "high", queuedAt: at("08:00") });
  const came = async (w: World, over: Partial<DayRequest> = {}) => {
    const { day: shown, cameToday } = await day(w, over);
    return [shown, cameToday && [cameToday.urgent, cameToday.mails, cameToday.others]];
  };
  test("an urgent mail of this morning is counted until a save of today has its page, and only when no day was asked for", async () => {
    const queued = [storm];
    expect(await came({ queued }, { now: at("10:00") })).toEqual(["2026-06-09", [1, 0, 0]]);
    expect(await came({ queued, rows: [saved("Cranes", { status: "draft", addedAt: at("11:00") })] }, { now: at("11:05") })).toEqual(["2026-06-09", [1, 0, 0]]);
    expect(await came({ queued, rows: [saved("Cranes", { addedAt: at("11:00") })], pages: page("Cranes") }, { now: at("12:05") })).toEqual(["2026-06-10", null]);
    expect(await came({ queued }, { wanted: "2026-06-09" })).toEqual(["2026-06-09", null]);
    expect(await came({ queued }, { wanted: "2026-06-10" })).toEqual(["2026-06-10", null]);
    expect(await came({ queued }, { wanted: "tomorrow" })).toEqual(["2026-06-09", [1, 0, 0]]);
  });
  const everyKind: World = {
    queued: [
      storm, mailAlert("Ann", "Berth 4"), mailAlert("Bo", "Berth 5", { id: 801 }), alert({ watcherType: "news", watcherName: "News", body: "One." }), alert({ id: 802, watcherType: "news", watcherName: "News", body: "Two." }),
      mailAlert("GitHub <notifications@github.com>", "[quay/harbour] Run failed: CI - main (abc1234)"), post("Tides: high"), alert({ body: "a block" }), alert({ watcherType: "anthropic", headline: "Overview" }),
      mailAlert("Cy", "Of yesterday", { queuedAt: NOW - DAY }), post("Cranes: of yesterday", { queuedAt: NOW - DAY }),
    ],
    sent: [
      { id: "m1", watcherType: "email", content: "Mail\n 🔴 **Fra:** Di — Flood\n\n 🔴 **Fra:** Ed — Fire\n\n **Fra:** Fi — Calm", createdAt: at("09:00") }, { id: "m2", watcherType: "x", content: "X\n One", createdAt: at("09:00") },
      { id: "m3", watcherType: "email", content: "Mail\n **Fra:** Gi — Of yesterday too", createdAt: NOW - DAY },
    ],
    doneAlerts: async () => ["held:801", "held:802", "sent:m1:1"],
  };
  test("it is what today's own page lists, without what is done, failed test runs and news; and the shown day has none of it", async () => {
    const { alerts: today } = await day(everyKind, { wanted: "2026-06-10" });
    expect([today.urgent.length, today.mails.length, today.others.length, today.failedRuns]).toEqual([2, 2, 1, 1]);
    expect(await came(everyKind)).toEqual(["2026-06-09", [2, 2, 1]]);
    const { shelf: _a, cameToday: _b, ...shown } = await day(everyKind);
    const { shelf: _c, cameToday: _d, ...asked } = await day(everyKind, { wanted: "2026-06-09" });
    expect(shown).toEqual(asked);
    expect([shown.news!.fresh.map((s) => s.headline), shown.alerts.mails.map((m) => m.text)]).toEqual([["Cranes: of yesterday"], ["Of yesterday", "Of yesterday too"]]);
  });
  test("one that is done, only failed test runs, or only news: nothing came", async () => {
    const nothing: Awaited<ReturnType<typeof came>> = ["2026-06-09", [0, 0, 0]];
    expect(await came({ queued: [{ ...storm, id: 803 }], doneAlerts: async () => ["held:803"] })).toEqual(nothing);
    expect(await came({ queued: [everyKind.queued![5]!] })).toEqual(nothing);
    expect(await came({ queued: everyKind.queued!.slice(6) })).toEqual(nothing);
  });
  test("the day changes at the owner's midnight", async () => {
    const [late, early] = [mailAlert("Ann", "Late", { queuedAt: oslo("2026-06-09T23:55") }), mailAlert("Bo", "Early", { queuedAt: oslo("2026-06-10T00:05") })];
    const w = { queued: [late, early] };
    expect(await came(w, { now: oslo("2026-06-10T00:10") })).toEqual(["2026-06-09", [0, 1, 0]]);
    expect(await came({ queued: [late] }, { now: oslo("2026-06-09T23:58") })).toEqual(["2026-06-08", [0, 1, 0]]);
    expect(await came(w, { now: oslo("2026-06-10T23:50") })).toEqual(["2026-06-09", [0, 1, 0]]);
  });
  test("what could be read is counted, and a bot with no default user has nothing of today", async () => {
    const broken = async () => { throw new Error("away"); };
    expect(await came({ ...everyKind, alerts: broken })).toEqual(["2026-06-09", [1, 1, 0]]);
    expect(await came({ ...everyKind, alerts: broken, sentAtOnce: broken })).toEqual(["2026-06-09", [0, 0, 0]]);
    expect(await came({ ...everyKind, owner: broken })).toEqual(["2026-06-09", [0, 0, 0]]);
    expect(await came({ ...everyKind, doneAlerts: broken })).toEqual(["2026-06-09", [3, 3, 2]]);
    expect(await came({ ...everyKind, owner: async () => ({ userId: null, timeZone: "Europe/Oslo" }) })).toEqual(["2026-06-09", null]);
  });
  test("a story of eight days ago is told for yesterday and new today", async () => {
    const line = post("Cranes: first", { queuedAt: oslo("2026-06-02T12:00"), placement: "line" });
    const told = async (queuedAt: number, over: World) => (await day({ queued: [line, post("Cranes: again", { queuedAt })], ...over })).news!.told.length;
    expect(await told(NOW - DAY, {})).toBe(1);
    expect(await told(NOW, { rows: [saved("Cranes")], pages: page("Cranes") })).toBe(0);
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
        page: async (path) => { if (/Tides|Quays/.test(path)) throw secret(path); return pages[path.replace("/wiki/", "")]!; },
        slides: (source, id, _, failed) => loadSlideText(source, id, root, failed),
      }, { wanted: "2026-06-10" });
    });
    const all = [got!.saves!.lead!, ...got!.saves!.also].map(({ title, noPage, slide }) => ({ title, noPage, slide: slide?.second }));
    expect(all.toSorted((a, b) => a.title.localeCompare(b.title))).toEqual([
      { title: "Cranes", noPage: null, slide: undefined },
      { title: "Kites", noPage: null, slide: undefined },
      { title: "Lamps", noPage: null, slide: 5 },
      { title: "Quays as it was called", noPage: "gone", slide: undefined },
      { title: "Tides as it was called", noPage: "gone", slide: undefined },
    ]);
    const said = log.split("\n").filter((l) => l.includes("could not be read"));
    expect(said).toEqual([expect.stringContaining("4 page(s) or slide file(s) of the day's saves could not be read: ")]);
    // The two pages failed in one place, so they are one kind; a slide file is read elsewhere.
    expect(said[0]!.match(/Error EACCES|SyntaxError/g)!.sort()).toEqual(["Error EACCES", "Error EACCES", "SyntaxError"]);
    expect(log).not.toMatch(new RegExp([...names, "wiki/", root].join("|")));
  });
  test("a save that waits for its page has none to read, and the log says nothing of it", async () => {
    const read: string[] = [];
    const log = await loggedOn("default", async () => {
      const { saves } = await day({ rows: [saved("Cranes"), saved("Tides", { status: "draft" })], page: async (path) => (read.push(path), page("Cranes")["sources/Cranes.md"]!) }, { wanted: "2026-06-10" });
      expect(saves!.also).toMatchObject([{ relPath: null, noPage: "waiting" }]);
    });
    expect(read).toEqual(["/wiki/sources/Cranes.md"]);
    expect(log).not.toContain("could not be read");
  });
  test("a stored title, link or id that is no text costs only itself", async () => {
    const odd = (name: string, doc: object) => saved(name, { doc: { ...saved(name).doc!, ...doc } });
    const rows = [odd("Cranes", { docId: 7 }), { ...odd("Tides", { title: 1984 }), status: "draft" as const }, odd("Lamps", { url: 7 })];
    const { saves } = await day({ rows, pages: { ...page("Cranes"), ...page("Lamps") }, slidesOf: { Cranes_____: { 5: ["Light", "one"] } } }, { wanted: "2026-06-10" });
    expect(saves!.lead).toMatchObject({ title: "Cranes", slide: { second: 5 } });
    expect(saves!.also.map(({ title, url }) => ({ title, url }))).toEqual([{ title: "Lamps", url: null }, { title: "Tides", url: "https://www.youtube.com/watch?v=Tides______" }]);
  });
  test.each([["an object that cannot be made text", { toString: null }], ["a number", 7], ["an array", ["https://www.youtube.com/watch?v=Cranes_____"]], ["null", null]])("a stored link that is %s: the save stands without a link", async (_, url) => {
    const bad = (name: string) => saved(name, { doc: { ...saved(name).doc!, url: url as never } });
    const { saves } = await day({ rows: [bad("Cranes"), { ...bad("Tides"), status: "draft" }], pages: page("Cranes"), slidesOf: { Cranes_____: { 5: ["Light", "one"] } } }, { wanted: "2026-06-10" });
    expect(saves!.lead).toMatchObject({ title: "Cranes", url: null, slide: null });
    expect(saves!.also).toMatchObject([{ title: "Tides as it was called", url: null, slide: null }]);
  });
  test("a stored title of spaces is no title, and spaces around a link do not count", async () => {
    const row = saved("Tides", { status: "draft", doc: { ...saved("Tides").doc!, title: "  ", url: " https://www.youtube.com/watch?v=Tides______ " } });
    expect((await day({ rows: [row], slidesOf: { Tides______: { 5: ["Low tide", "one"] } } }, { wanted: "2026-06-10" })).saves!.also)
      .toMatchObject([{ title: "Tides", url: "https://www.youtube.com/watch?v=Tides______", slide: { second: 5 } }]);
  });
  test("a save filed under entertainment does not lead, however many figures it has", async () => {
    const fun = saved("Lamps", { doc: { ...saved("Lamps").doc!, docId: "entertainment/Lamps.md" } });
    const rows = [fun, saved("Cranes")];
    const slides = { 5: ["Light", "one"] };
    const got = await day({ rows, pages: { ...page("Lamps", `Lamps burn. ${twenty}`), ...page("Cranes") }, slidesOf: { Lamps______: slides, Cranes_____: slides } }, { wanted: "2026-06-10" });
    expect(got.saves!.lead!.title).toBe("Cranes");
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
  test("a story that is new for its version has the headline that names it", async () => {
    const { fresh, told } = await news([
      post("Cranes: Crane 6.4 is up", { queuedAt: yesterday, placement: "line" }), post("Cranes: they lift", { score: 0.9 }), post("Cranes: Crane 6.5 is up", { score: 0.2 }),
    ]);
    expect([fresh.map((s) => [s.headline, s.posts]), told]).toEqual([[["Cranes: Crane 6.5 is up", 2]], []]);
  });
  test("such a story stands where its best post would", async () => {
    const { fresh } = await news([
      post("Cranes: Crane 6.4 is up", { queuedAt: yesterday, placement: "line" }), post("Cranes: Crane 6.5 is up", { score: 0.2 }), post("Cranes: they lift", { score: 0.9 }),
      post("Tides: high", { score: 0.5 }), post("Tides: low", { score: 0.4 }),
    ]);
    expect(fresh.map((s) => s.headline)).toEqual(["Cranes: Crane 6.5 is up", "Tides: high"]);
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
    expect(await kept("2026-03-12", { sent: [{ id: "m", watcherType: "email", content: "Mail\n One", createdAt: then }] })).toBe(90);
  });
});

describe("the other alerts", () => {
  const marked = async (over: World) => (await day(over, { wanted: "2026-06-10" })).alerts;
  /** Without the refs, which have a test of their own. */
  const alerts = async (over: World) => {
    const a = await marked(over);
    const bare = <T extends { ref: AlertRef }>(all: T[]) => all.map(({ ref: _, ...rest }) => rest);
    return { ...a, urgent: bare(a.urgent), mails: bare(a.mails), others: bare(a.others) };
  };
  const none = { urgent: [], mails: [], failedRuns: 0, others: [], unlisted: 0, heldUnread: false, sentUnread: false, doneUnread: false };
  const message = (watcherType: string, content: string, ago = 60_000, id = "m"): SentAlerts => ({ id, watcherType, content: `Header\n${content}`, createdAt: NOW - ago });

  test("held mails by sender and subject; those about failed test runs are only counted, unless they are urgent", async () => {
    const failed = mailAlert("GitHub <notifications@github.com>", "[quay/harbour] Run failed: CI - main (abc1234)");
    const queued = [mailAlert("Tide Office", "Storm", { urgency: "high" }), { ...failed, urgency: "high" as const }, mailAlert('"Harbour Office" <office@example.com>', "Berth 4"), failed, failed, mailAlert("<ann@example.com>", null, { body: "**Fra:** Ann — about the _keeper_" }), mailAlert(null, null, { body: "**From** nobody" }), mailAlert(null, "Berth 5", { body: "**Fra:** Bo — about the keys" })];
    expect(await alerts({ queued })).toEqual({
      ...none, failedRuns: 2,
      urgent: [{ sender: "Tide Office", text: "Storm" }, { sender: "GitHub", text: "[quay/harbour] Run failed: CI - main (abc1234)" }],
      mails: [{ sender: "Harbour Office", text: "Berth 4" }, { sender: "ann@example.com", text: "about the keeper" }, { sender: "", text: "From nobody" }, { sender: "Bo", text: "Berth 5" }],
    });
  });
  test("mails sent at once: the urgent ones apart, the others all listed, also one about a failed test run, in the order they came", async () => {
    const sent = [
      message("email", " 🔴 **Fra:** Harbour Office — Storm at **nine**\n\n 🟡 **From:** Ann (quay) — Berth 4 is free\n\n **Fra:** GitHub — [quay/harbour] PR run failed: CI"),
      message("email", " 🟡 **Fra:** GitHub — [quay/harbour] Run failed: Deploy to prod\n\n 🔴 **Fra:** GitHub — Run failed: CI\n\n No sender here", 30_000),
    ];
    expect(await alerts({ sent, queued: [mailAlert("Tide Office", "High water", { queuedAt: NOW - 45_000 })] })).toEqual({
      ...none,
      urgent: [{ sender: "Harbour Office", text: "Storm at nine" }, { sender: "GitHub", text: "Run failed: CI" }],
      mails: [
        { sender: "Ann (quay)", text: "Berth 4 is free" }, { sender: "GitHub", text: "[quay/harbour] PR run failed: CI" }, { sender: "Tide Office", text: "High water" },
        { sender: "GitHub", text: "[quay/harbour] Run failed: Deploy to prod" }, { sender: "", text: "No sender here" },
      ],
    });
  });
  const sentMails = (...mails: string[]) => alerts({ sent: [message("email", mails.map((m) => ` ${m}`).join("\n\n"))] });
  test("a sender is shown without an address, unless there is nothing else", async () => {
    const { mails } = await sentMails("**Fra:** Harbour Office <post@example.org> — Storm at nine", '**Fra:** "Ann" <ann@example.org> — Berth 4', "**Fra:** <bo@example.org> — Berth 5", "**Fra:** cy@example.org — Berth 6",
      '**Fra:** "" <di@example.org> — Berth 7', "**Fra:** Harbour <ed@example.org> (via Tide) — Berth 8", "**Fra:** <fi@example.org> (via Tide) — Berth 9");
    expect(mails.map((m) => m.sender)).toEqual(["Harbour Office", "Ann", "bo@example.org", "cy@example.org", "di@example.org", "Harbour (via Tide)", "fi@example.org"]);
  });
  test.each([
    ["Ann <a@b.example>, Bo <c@b.example>", "Ann, Bo"], ["<a@b.example> Harbour", "Harbour"], ["<> <a@b.example>", "a@b.example"], ["<a@b.example>, <c@b.example>", "a@b.example"],
    ["<a@b.example>, Bo <c@b.example>", "Bo"], ["Harbour<a@b.example>", "Harbour"], ["< a >", "a"], ['"Harbour, North" <a@b.example>', "Harbour, North"], ["Harbour <a@b.example", "Harbour a@b.example"],
    ["a@b.example, c@b.example", "a@b.example, c@b.example"], ["<>", ""], ['""', ""], ["  ", ""], ["", ""],
  ])("a held mail's sender %p is %p", async (raw, name) => {
    expect((await alerts({ queued: [mailAlert(raw, "Berth 4")] })).mails).toEqual([{ sender: name, text: "Berth 4" }]);
  });
  test("the sender ends at the first dash, long or short", async () => {
    expect((await sentMails("**Fra:** Harbour Office — Storm at nine — and at ten", "**Fra:** Ann – Berth 4", "**Fra:** Bo-Tide — High water")).mails)
      .toEqual([{ sender: "Harbour Office", text: "Storm at nine — and at ten" }, { sender: "Ann", text: "Berth 4" }, { sender: "Bo-Tide", text: "High water" }]);
  });
  test("the oldest messages are HTML and are read as the others", async () => {
    expect(await sentMails("🔴 <b>Fra:</b> Harbour Office — Storm at <b>nine</b>", "<b>From:</b> Tide <tide@example.org> — High water", "<b>Fra:</b> GitHub — PR CI failed", "**Fra:** Ann — the <b> tag")).toEqual({
      ...none, urgent: [{ sender: "Harbour Office", text: "Storm at nine" }],
      mails: [{ sender: "Tide", text: "High water" }, { sender: "GitHub", text: "PR CI failed" }, { sender: "Ann", text: "the <b> tag" }],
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
  test("one marked as done is left out, alone among those of its message; a mark that cannot be read leaves all in", async () => {
    const queued = [mailAlert("Ann", "Berth 4", { id: 901 }), mailAlert("Bo", "Berth 5", { id: 902 }), alert({ id: 903, watcherType: "news", watcherName: "News", body: "One." }), alert({ id: 904, watcherType: "news", watcherName: "News", body: "Two." })];
    const sent = [message("email", " 🔴 **Fra:** Cy — Storm\n\n 🔴 **Fra:** Di — Flood\n\n **Fra:** Ed — Calm", 90_000, "m1"), message("email", " 🔴 **Fra:** Fi — Fog", 80_000, "m2")];
    const refs = async (doneAlerts?: DaySources["doneAlerts"]) => {
      const { urgent, mails, others } = await marked({ queued, sent, ...(doneAlerts && { doneAlerts }) });
      return [urgent, mails, others].map((all) => all.map((a) => a.ref));
    };
    const all = [["sent:m1:0", "sent:m1:1", "sent:m2:0"], ["sent:m1:2", "held:901", "held:902"], ["held:903", "held:904"]];
    expect(await refs()).toEqual(all as AlertRef[][]);
    expect(await refs(async () => ["sent:m1:0", "held:901", "held:904"])).toEqual([["sent:m1:1", "sent:m2:0"], ["sent:m1:2", "held:902"], ["held:903"]]);
    expect(await refs(async () => { throw new Error("away"); })).toEqual(all as AlertRef[][]);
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
      expect(got.alerts).toEqual({ ...none, heldUnread: true, sentUnread: true, doneUnread: true });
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
    ...(["saves", "news", "drafts", "failedRuns", "lateWatchers"] as const).filter((k) => d[k] === null), ...(["heldUnread", "sentUnread", "doneUnread"] as const).filter((k) => d.alerts[k]),
  ];
  const cases = [
    ["saves", ["saves"]], ["page", []], ["slides", []], ["alerts", ["news", "heldUnread"]], ["sentAtOnce", ["sentUnread"]], ["doneAlerts", ["doneUnread"]], ["drafts", ["drafts"]],
    ["failedRuns", ["failedRuns"]], ["lateWatchers", ["lateWatchers"]], ["owner", ["news", "heldUnread", "sentUnread", "doneUnread"]], ["themeMap", []],
  ] as const;
  afterEach(() => void jest.useRealTimers());

  // The reader of slides never throws: what it does instead is tested with the saves.
  test.each(cases.filter(([source]) => source !== "slides"))("%s, and the log has the error's kind, never its text", async (source, gone) => {
    const log = await loggedOn("default", async () => expect(unread(await day({ ...full, [source]: broken }, { wanted: "2026-06-10" }))).toEqual([...gone]));
    expect(log).toContain("could not be read: Error 57014");
    expect(log).not.toContain(SECRET);
  });
  /** The day, and after how many ms of a stopped clock it was there. */
  const timed = async (w: World, over: Partial<DayRequest> = {}, shelf = false) => {
    jest.useFakeTimers();
    let done = false;
    const got = day(w, over).then(async (d) => ({ ...d, older: shelf ? await d.shelf : null })).finally(() => (done = true));
    const settle = async () => { for (let i = 0; i < 300; i++) await Promise.resolve(); };
    let ms = 0;
    for (await settle(); !done && ms < 30_000; ms += 50) {
      jest.advanceTimersByTime(50);
      await settle();
    }
    if (!done) throw new Error("there is no page after 30 seconds");
    return { ms, day: await got };
  };
  const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  /** The source `name` of `w` as it is, but `ms` later. */
  const slow = (w: World, name: keyof DaySources, ms: number): World => {
    const real = world(w)[name] as (...args: unknown[]) => unknown;
    return { ...w, [name]: async (...args: unknown[]) => after(ms, await real(...args)) };
  };
  const ends = { owner: 3_500, page: 5_000, slides: 5_000, drafts: 5_000, failedRuns: 5_000, lateWatchers: 5_000 } as Record<string, number>;

  test.each(cases)("%s, which never answers: the page goes on without it, and the log says so", async (source, gone) => {
    const log = await loggedOn("default", async () => {
      const got = await timed({ ...full, [source]: never }, { wanted: "2026-06-10" });
      expect([got.ms, unread(got.day)]).toEqual([ends[source] ?? 4_500, [...gone]]);
    });
    expect(log).toContain("could not be read: Error late");
  });
  test("when none of them answers the page is there within five seconds", async () => {
    const all = Object.fromEntries(["owner", "saves", "alerts", "sentAtOnce", "doneAlerts", "drafts", "failedRuns", "lateWatchers", "themeMap", "page", "slides", "embed"].map((k) => [k, never]));
    for (const wanted of [undefined, "2026-06-10"]) {
      const got = await timed(all, { wanted });
      expect(got.ms).toBe(5_000);
      expect(unread(got.day)).toHaveLength(8);
    }
    // The database answers, and the disk and the model do not.
    const files = await timed({ ...full, rows: [saved("Cranes"), saved("Tides", { addedAt: NOW - DAY })], queued: [post("Tides: high", { queuedAt: NOW - DAY }), post("Cranes: up", { queuedAt: NOW - DAY })], page: never, slides: never, embed: never });
    expect(files.ms).toBe(5_000);
    expect(files.day).toMatchObject({ day: "2026-06-09", news: { compared: false, fresh: { length: 2 } }, saves: { also: [{ noPage: "gone" }] } });
  });
  describe("one that takes three seconds loses nothing", () => {
    const yesterday = { rows: [saved("Lamps", { addedAt: NOW - DAY }), saved("Tides", { status: "draft" })], queued: [post("Tides: high", { queuedAt: NOW - DAY }), mailAlert("Ann", "Berth 4", { queuedAt: NOW - DAY }), mailAlert("Bo", "Storm", { urgency: "high" })], sent: [{ id: "m", watcherType: "email", content: "Mail\n One", createdAt: NOW - DAY }] };
    const today = { ...yesterday, rows: [saved("Cranes"), ...yesterday.rows] };
    const pages = { ...page("Cranes"), ...page("Lamps") };
    const slidesOf = { Cranes_____: { 5: ["Low tide", "one"] }, Lamps______: { 5: ["Low tide", "one"] }, Tides______: { 5: ["Low tide", "one"] } };
    const names = ["owner", "saves", "page", "slides", "alerts", "sentAtOnce", "doneAlerts", "drafts", "failedRuns", "lateWatchers", "themeMap"] as const;
    test.each(names)("%s", async (name) => {
      for (const over of [yesterday, today]) {
        const w: World = { ...over, pages, slidesOf, waiting: ["a.md"], failedRuns: async () => 2, lateWatchers: async () => 1, doneAlerts: async () => ["sent:m:0"] };
        const { shelf: _, ...quick } = await day(w);
        const got = await timed(slow(w, name, 3_000));
        expect(got.ms).toBe(3_000);
        expect(got.day).toMatchObject(quick);
      }
    });
  });
  const ALERTS = ["alerts", "sentAtOnce", "doneAlerts"] as const;
  const COUNTS = ["drafts", "failedRuns", "lateWatchers"] as const;
  test("the owner is asked for first, then the saves, the mails and the counts, and what is late holds up the rest only for a time", async () => {
    /** When each was asked for, in ms, when all take 100 but for the owner, and for `late`, which never answer. */
    const asked = async (late: readonly string[], ownerMs = 100) => {
      const at: [string, number][] = [];
      const w = Object.fromEntries((["owner", "saves", ...ALERTS, ...COUNTS] as const).map((name) => [name, async (...args: unknown[]) => {
        at.push([name, performance.now()]);
        return late.includes(name) ? never() : after(name === "owner" ? ownerMs : 100, await (world(full)[name] as (...args: unknown[]) => unknown)(...args));
      }]));
      const lost = unread((await timed(w)).day);
      return { ...Object.fromEntries(at.map(([name, ms]) => [name, Math.round(ms - at[0]![1])])), lost };
    };
    const from = (saves: number, alerts: number, counts: number) => ({ owner: 0, saves, ...Object.fromEntries([...ALERTS.map((name) => [name, alerts]), ...COUNTS.map((name) => [name, counts])]) });
    expect(await asked([])).toEqual({ ...from(100, 200, 300), lost: [] });
    expect(Object.keys(await asked([]))).toEqual(["owner", "saves", ...ALERTS, "lateWatchers", "drafts", "failedRuns", "lost"]);
    expect(await asked([], 3_000)).toEqual({ ...from(3_000, 3_100, 3_200), lost: [] });
    expect(await asked(["owner"])).toEqual({ ...Object.fromEntries([["owner", 0], ["saves", 3_500], ...COUNTS.map((name) => [name, 3_600] as const)]), lost: ["news", "heldUnread", "sentUnread", "doneUnread"] });
    expect(await asked(["saves"])).toEqual({ ...from(100, 2_400, 2_500), lost: ["saves"] });
    expect(await asked(["saves"], 3_000)).toEqual({ ...from(3_000, 3_250, 3_350), lost: ["saves"] });
    expect(await asked(["alerts"])).toEqual({ ...from(100, 200, 450), lost: ["news", "heldUnread"] });
    expect(await asked(["sentAtOnce"])).toEqual({ ...from(100, 200, 450), lost: ["sentUnread"] });
    expect(await asked(["doneAlerts"])).toEqual({ ...from(100, 200, 450), lost: ["doneUnread"] });
  });
  test("the held alerts, those sent at once and the marks can be slow at the same time", async () => {
    const got = await timed(ALERTS.reduce((w, name) => slow(w, name, 3_000), full));
    expect([got.ms, unread(got.day)]).toEqual([3_000, []]);
  });
  test("the owner and the saves can be slow at the same time, and the saves are those of the day in the owner's time zone", async () => {
    const zones = [["Pacific/Kiritimati", "+14:00", "2026-06-10T00:30"], ["Etc/GMT+12", "-12:00", "2026-06-10T23:30"]] as const;
    for (const [timeZone, offset, now] of zones) {
      const at = (name: string, time: string) => saved(name, { addedAt: oslo(time, offset) });
      const names = ["Old", "Before", "First", "Last"];
      const w: World = {
        owner: async () => ({ userId: "u1", timeZone }), pages: Object.assign({}, ...names.map((n) => page(n))),
        rows: [at("Old", "2026-05-20T00:01"), at("Before", "2026-06-08T23:59"), at("First", "2026-06-09T00:01"), at("Last", "2026-06-09T23:59"), at("New", "2026-06-10T00:01")],
      };
      for (const [wanted, shown] of [[undefined, ["First", "Last"]], ["2026-06-09", ["First", "Last"]], ["2026-06-08", ["Before"]], ["2026-05-20", ["Old"]], ["2099-01-01", ["New as it was called"]]] as const) {
        const { saves } = (await timed(slow(slow(w, "owner", 2_000), "saves", 2_000), { wanted, now: oslo(now, offset) })).day;
        expect([timeZone, wanted, saves && [saves.lead, ...saves.also].flatMap((s) => s?.title ?? []).sort()]).toEqual([timeZone, wanted, [...shown]]);
      }
    }
  });
  test("the page from the shelf has what is left of the five seconds, and half a second when nothing is", async () => {
    const found = { relPath: "sources/Old.md", url: "https://example.com/old", saved: "2026-02-01", because: null, page: { text: "Old.", slide: null, title: "Old" } };
    const shelf = (ms: number) => (() => after(ms, found)) as unknown as DaySources["shelf"];
    const wanted = { wanted: "2026-06-10" };
    expect((await timed({ ...full, shelf: shelf(3_000) }, wanted, true)).day.older).toMatchObject({ title: "Old" });
    expect(await timed({ ...full, shelf: never }, wanted, true)).toMatchObject({ ms: 5_000, day: { older: null } });
    const late = (ms: number) => timed({ ...full, shelf: shelf(ms), slides: never }, wanted, true);
    expect(await late(400)).toMatchObject({ ms: 5_400, day: { older: { title: "Old" } } });
    expect(await late(600)).toMatchObject({ ms: 5_500, day: { older: null } });
  });
  test("all of them, with no day asked for, and the saves are asked for once", async () => {
    let asked = 0;
    const all = Object.fromEntries(["owner", "alerts", "sentAtOnce", "drafts", "failedRuns", "lateWatchers"].map((k) => [k, broken]));
    const got = await day({ ...all, saves: () => (asked++, broken()) });
    expect(got.day).toBe("2026-06-09");
    expect(unread(got)).toHaveLength(8);
    expect(asked).toBe(1);
  });
});

describe("beside the day", () => {
  const RUN_AT = oslo("2026-06-10T04:00");
  const wiki = (scannedAt = RUN_AT) => ({ scannedAt, resolveRelPath: (relPath: string) => ({ relPath, created: "2026-06-09" }) }) as unknown as WikiIndex;
  const map = fixtureThemeMap({ runAtMs: RUN_AT, efforts: [fixtureTheme("tides")] });
  const beside = async (over: World, wanted = "2026-06-10") => {
    const { follows, needs } = await day({ themeMap: async () => map, lastIndex: () => wiki(), ...over }, { wanted });
    return [follows?.themes.length ?? 0, needs.length];
  };

  test("the themes of the wiki's map, and what it needs only on today and yesterday", async () => {
    expect(await beside({})).toEqual([1, 2]);
    expect(await beside({}, "2026-06-09")).toEqual([1, 2]);
    // The day before has themes with pages of its own, but the map says how the wiki is now.
    expect(await beside({ lastIndex: () => ({ ...wiki(), resolveRelPath: () => ({ relPath: "a.md", created: "2026-06-08" }) }) as unknown as WikiIndex }, "2026-06-08")).toEqual([1, 0]);
  });
  test("no map, or one that cannot be read: nothing of it, and the log has the kind of error", async () => {
    expect(await beside({ themeMap: async () => null })).toEqual([0, 0]);
    const log = await loggedOn("default", async () => expect(await beside({ themeMap: async () => { throw Object.assign(new Error("the keeper's map"), { code: "unreadable" }); } })).toEqual([0, 0]));
    expect(log).toContain("The day's theme map could not be read: Error unreadable");
    expect(log).not.toContain("keeper");
  });
  test("a wiki that was read before the map was made, or never, is read anew behind the page", async () => {
    let read = 0;
    const index = async () => (read++, null);
    for (const last of [null, wiki(RUN_AT - 1)]) expect(await beside({ index, lastIndex: () => last })).toEqual([0, 0]);
    expect(read).toBe(2);
    expect(await beside({ index, lastIndex: () => wiki(RUN_AT) })).toEqual([1, 2]);
    // One that never ends, and one that fails, cost nothing.
    for (const never of [() => new Promise<never>(() => {}), async () => { throw new Error("away"); }]) expect(await beside({ index: never, lastIndex: () => null })).toEqual([0, 0]);
    expect(read).toBe(2);
  });
});

describe("the page from the shelf", () => {
  const found = { relPath: "sources/Old.md", url: "https://www.youtube.com/watch?v=Old________", saved: "2026-02-01", because: null };
  /** The day's shelf when the search gives `found`, and what was asked for. */
  const from = async (over: World) => {
    const asked: ShelfAsk[] = [];
    const got = await day({
      shelf: async (ask, read) => {
        asked.push(ask);
        const page = await read(found.relPath, found.url);
        return page && { ...found, because: ask.lead === null ? ask.headlines[0]! : null, page };
      }, ...over,
    }, { wanted: "2026-06-10" });
    return { asked, quiet: got.quiet, saves: got.saves, shelf: await got.shelf };
  };
  const text = Array.from({ length: 20 }, (_, i) => `Sentence ${"abcdefghijklmnopqrst"[i]} is about forty characters long.`).join(" ");
  const old = page("Old", text);
  const stories = [post("Tides: high"), post("Cranes: up"), post("Lamps: told before"), post("Lamps: first", { queuedAt: NOW - 24 * 3_600_000, placement: "line" })];

  test("with a lead: asked for by its page, and shown with its slide and at most 170 characters", async () => {
    const { asked, quiet, shelf } = await from({ rows: [saved("Cranes")], pages: { ...page("Cranes"), ...old }, slidesOf: { Old________: { 5: ["Low tide", "one"] } }, queued: stories });
    expect(asked).toEqual([{ botName: "harbourbot", wikiDir: "/wiki", collection: "quay", day: "2026-06-10", lead: "sources/Cranes.md", headlines: ["Tides: high", "Cranes: up"] }]);
    expect(quiet).toBe(false);
    expect(shelf).toMatchObject({ title: "Old", relPath: "sources/Old.md", saved: "2026-02-01", because: null, slide: { second: 5, picture: "/api/frames/youtube/Old________/5.jpg", watch: "https://www.youtube.com/watch?v=Old________&t=5s" } });
    expect(shelf!.text).toEndWith("long.");
    expect(shelf!.text.length).toBeWithin(120, 171);
  });
  test("a quiet day: nothing saved, or nothing that has a page yet; asked for by the new stories, at most 420 characters", async () => {
    for (const rows of [[], [saved("Waits", { status: "draft" })]]) {
      const { asked, quiet, shelf } = await from({ rows, pages: old, queued: stories });
      expect(asked).toMatchObject([{ lead: null, headlines: ["Tides: high", "Cranes: up"] }]);
      expect(quiet).toBe(true);
      expect(shelf).toMatchObject({ because: "Tides: high", slide: null });
      expect(shelf!.text.length).toBeWithin(370, 421);
    }
  });
  test("no quiet day when the saves, or the page of one, cannot be read: nothing is asked for", async () => {
    for (const over of [{ saves: async () => { throw new Error("away"); } }, { rows: [saved("Gone"), saved("Waits", { status: "draft" })] }]) expect(await from({ queued: stories, ...over })).toMatchObject({ asked: [], quiet: false, shelf: null });
  });
  test("the page does not wait for it", async () => {
    let come = () => {};
    const got = await day({ rows: [saved("Cranes")], pages: { ...page("Cranes"), ...old }, shelf: (_, read) => new Promise((resolve) => (come = () => void read(found.relPath, found.url).then((page) => resolve(page && { ...found, page })))) }, { wanted: "2026-06-10" });
    expect(got.saves!.lead!.title).toBe("Cranes");
    come();
    expect(await got.shelf).toMatchObject({ title: "Old" });
  });
  test("a file that is gone, or cannot be read, is no page, and the log has the error's kind", async () => {
    const rows = [saved("Cranes")];
    expect((await from({ rows, pages: page("Cranes") })).shelf).toBeNull();
    const log = await loggedOn("default", async () => {
      expect((await from({ rows, pages: page("Cranes"), page: async (path) => { if (path.includes("Old")) throw Object.assign(new Error(path), { code: "EACCES" }); return page("Cranes")["sources/Cranes.md"]!; } })).shelf).toBeNull();
    });
    expect(log).toContain("A page or a slide file from the shelf could not be read: Error EACCES");
    expect(log).not.toContain("Old");
  });
  test.each([
    ["Source: YouTube, 2026-01-10 — https://www.youtube.com/watch?v=Old________", "The tide turns."],
    ["URL: https://example.com/a.b Date: 2026-01-10 (a talk)", "The tide turns."],
    ["[A talk](https://example.com/a) says that the tide turns.", "A talk says that the tide turns."],
    ["The tide turns at https://example.com/a. It does.", "The tide turns at https://example.com/a. It does."],
    ["A list without a full stop", "A list without a full stop"],
  ])("a first paragraph that only says where it is from is no first sentence: %s", async (first, shown) => {
    expect((await from({ rows: [saved("Cranes")], pages: { ...page("Cranes"), ...page("Old", `${first}\n\nThe tide turns.`) } })).shelf!.text).toBe(shown);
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

describe("a count that is shared", () => {
  afterEach(() => void jest.useRealTimers());
  test("a count that runs is shared by all who ask, and is made again afterwards, also after an error", async () => {
    let made = 0;
    let fails = false;
    const count = sharedWhileRunning(async () => { const nth = ++made; await Promise.resolve(); if (fails) throw new Error("away"); return nth; });
    expect(await Promise.all([count(), count()])).toEqual([1, 1]);
    fails = true;
    expect((await Promise.allSettled([count(), count()])).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    fails = false;
    expect(await count()).toBe(3);
  });
  test("a count that runs for four seconds is asked for once more, not twice, and its late answer leaves the newer one shared", async () => {
    jest.useFakeTimers();
    const answers: ((n: number) => void)[] = [];
    const count = sharedWhileRunning(() => new Promise<number>((resolve) => answers.push(resolve)));
    const asked = async (ms: number) => { jest.advanceTimersByTime(ms); const answer = count(); return [answers.length, answer] as const; };
    const old = [count(), (await asked(3_950))[1]];
    expect(answers).toHaveLength(1);
    const [made, newer] = await asked(50);
    expect(made).toBe(2);
    const [most, third] = await asked(3_950);
    expect([most, (await asked(50))[0]]).toEqual([2, 2]);
    answers[0]!(1);
    expect(await Promise.all(old)).toEqual([1, 1]);
    const [again, newest] = await asked(0);
    expect(again).toBe(3);
    answers[1]!(2);
    expect(await Promise.all([newer, third])).toEqual([2, 2]);
    const [still, same] = await asked(0);
    expect(still).toBe(3);
    answers[2]!(3);
    expect(await Promise.all([newest, same])).toEqual([3, 3]);
  });
});
