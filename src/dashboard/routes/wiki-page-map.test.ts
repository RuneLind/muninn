import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { testTempDir } from "../../test/temp-dir.ts";
import { appendOpened, openedLogPath } from "../../utils/opened-log.ts";
import { INDEX_TIMEOUT_MS } from "../../wiki/find-everywhere.ts";
import { REFRESH_PAUSE_MS } from "../../wiki/list-refresh.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest, __setWikiIndexBuilderForTest, __wikiIndexBuildsStartedForTest as builds, getWikiIndex, lastWikiIndex, type WikiIndex, type WikiPageMeta } from "../../wiki/store.ts";
import { readFileState } from "../../wiki/work-map/earlier.ts";
import { gardenMap } from "../../wiki/work-map/page-map-fixture.ts";
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH, type PageMapAnswer, type PageMapCard, type PageMapError, type PageMapOpened } from "../../wiki/work-map/page-map-types.ts";
import { PAGE_MAP_FILE, serializePageMap, type PageMap } from "../../wiki/work-map/page-map.ts";
import { FIND_NAMES_PATH, registerWikiFindNamesRoute } from "./wiki-find-names.ts";
import { wikiListRefresher } from "./wiki-list-refresher.ts";
import { firstWikiHasMap, registerWikiPageMapRoutes, WIKI_PAGE_MAP_LOG_DIR, type PageMapRouteDeps } from "./wiki-page-map.ts";

const HOUR = 3_600_000;
const NOON = Date.parse("2026-06-20T10:00:00Z");
const NEW = "sources/trees-20.md";
const VIDEO = "video000001";

let root: string;
let frames: string;
/** What the next reading of the wiki finds, how long it takes (`until`: not before that), and when it says it was made. */
let disk: { pages: WikiPageMeta[]; ms: number; age: number; fail: boolean; until?: Promise<void> };
let events: string[];

const meta = (relPath: string, title: string, url?: string) => ({ relPath, title, tags: [], aliases: [], type: "source", created: "2026-05-01", ...(url ? { url } : {}) }) as unknown as WikiPageMeta;
const all = (map: PageMap) => map.pages.map((l) => meta(l.path, l.title));

beforeEach(async () => {
  root = await testTempDir(path.join(tmpdir(), "page-map-route-"));
  frames = await testTempDir(path.join(tmpdir(), "page-map-frames-"));
  disk = { pages: all(gardenMap()), ms: 0, age: 0, fail: false };
  events = [];
  __resetWikiCacheForTest();
  __setWikiRegistryForTest([{ name: "Garden", root, source: "extra" }]);
  __setWikiIndexBuilderForTest(async (r) => {
    events.push("reading");
    const found = disk.pages;
    await Bun.sleep(disk.ms);
    await disk.until;
    if (disk.fail) throw new Error("the disk is away");
    return { pages: found, backlinks: new Map(), outgoing: new Map(), scannedAt: Date.now() - disk.age, root: r } as unknown as WikiIndex;
  });
});
afterEach(() => {
  __setWikiIndexBuilderForTest(null);
  __resetWikiCacheForTest();
  __resetWikiRegistryForTest();
});

/** Save the map, with the file's time so long ago. */
async function save(map: PageMap | string, ago = 0) {
  const file = path.join(root, PAGE_MAP_FILE);
  await writeFile(file, typeof map === "string" ? map : serializePageMap(map));
  const at = new Date(Date.now() - ago);
  await utimes(file, at, at);
}
/** The index as it was read so long ago, and nothing counted yet. */
async function lastRead(age: number, pages = disk.pages, of = root) {
  const next = disk;
  disk = { pages, ms: 0, age, fail: false };
  const index = (await getWikiIndex({ root: of }))!;
  index.startedAt! -= age;
  disk = next;
  events = [];
  read0 = builds();
}
let read0 = 0;
const readings = () => builds() - read0;

function serve(deps: PageMapRouteDeps = {}) {
  const app = new Hono();
  const lines: (PageMapOpened & { at: number })[] = [];
  registerWikiPageMapRoutes(app, { profile: "default" }, { framesRoot: frames, now: () => NOON, pauseMs: 60_000, append: async (l, at) => void lines.push({ ...l, at }), ...deps });
  const get = async (query = "wiki=garden") => {
    const res = await app.request(`${PAGE_MAP_PATH}?${query}`);
    const body = (await res.json()) as PageMapAnswer & Partial<PageMapError>;
    events.push("answer");
    return { status: res.status, body };
  };
  const card = async (relPath: string) => {
    const res = await app.request(`${PAGE_MAP_CARD_PATH}?wiki=garden&relPath=${encodeURIComponent(relPath)}`);
    return { status: res.status, body: (await res.json()) as PageMapCard & { error?: string } };
  };
  return { app, get, card, lines };
}
async function write(rel: string, text = "A page.\n") {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
}
/** The garden's map with one page more, which came last night. */
function withNew(gone?: string): PageMap {
  const map = gardenMap();
  map.pages.push({ path: NEW, title: "New", at: [0.1, 0.12], area: "trees", place: "trees-2", day: "2026-06-19", ...(gone ? { gone } : {}) });
  return map;
}

/** For a test that waits for work to be done: a busy machine is slow, and bun's own limit is five seconds. */
const LONG = 60_000;
async function until(done: () => boolean) {
  const end = Date.now() + LONG / 2;
  while (!done()) {
    if (Date.now() > end) throw new Error(`waited too long for ${done}`);
    await Bun.sleep(2);
  }
}

/** The pause of the clock that the map and the find box share (`pauseMs: undefined`), held in each test of a group until `runOut`. */
function holdPause() {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  let begun = 0;
  const held = new Map<unknown, () => void>();
  beforeEach(() => {
    begun = 0;
    held.clear();
    globalThis.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== REFRESH_PAUSE_MS) return real.set(f, ms, ...rest);
      const timer = { unref() {} };
      begun++;
      held.set(timer, f);
      return timer;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((timer: never) => void (held.delete(timer) || real.clear(timer))) as typeof clearTimeout;
  });
  afterEach(() => void Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear }));
  return {
    /** How often a pause was begun, how many are going on, and how many readings there were. */
    state: () => ({ begun, going: held.size, readings: readings() }),
    /** Let the pause run out, and wait for the end of all it starts. */
    async runOut() {
      const ends = [...held.values()];
      held.clear();
      for (const end of ends) end();
      await until(() => !wikiListRefresher.busy());
    },
  };
}

describe("when the answer waits for the wiki to be read", () => {
  const pause = holdPause();

  test("no index yet: it waits, and two questions at once are one reading", async () => {
    await save(gardenMap());
    disk.ms = 40;
    const { get } = serve();
    const answers = await Promise.all([get(), get()]);
    expect(answers.map((a) => [a.status, a.body.pages.length])).toEqual([[200, 24], [200, 24]]);
    expect(builds()).toBe(1);
  });

  test("an old index: it answers at once from that, and the wiki is read after the answer, when the questions have stopped", async () => {
    await save(gardenMap(), 3 * HOUR);
    await lastRead(2 * HOUR);
    disk.pages = disk.pages.map((p) => ({ ...p, title: `${p.title}, today` }));
    disk.ms = 40;
    const { get } = serve({ pauseMs: undefined });
    expect((await get()).body.pages[0]!.title).toBe("bread 01");
    expect(pause.state()).toEqual({ begun: 1, going: 1, readings: 0 });
    await pause.runOut();
    expect(events).toEqual(["answer", "reading"]);
    expect((await get()).body.pages[0]!.title).toBe("bread 01, today");
    expect(readings()).toBe(1);
  }, LONG);

  test("a new index is not read again", async () => {
    await save(gardenMap(), HOUR);
    await lastRead(1000);
    await serve({ pauseMs: undefined }).get();
    expect(pause.state()).toEqual({ begun: 1, going: 1, readings: 0 });
    await pause.runOut();
    expect(readings()).toBe(0);
  }, LONG);

  test("the morning after: the file is newer than the index, which knows every page in it. No waiting", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR, all(withNew()));
    const { body } = await serve().get();
    expect([body.pages.length, readings()]).toEqual([25, 0]);
  });

  test("an index older than the file that lacks one of its pages: it waits for a reading that starts now, and answers with the page", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR);
    disk.pages = all(withNew());
    disk.ms = 40;
    await write(NEW);
    const { get, card } = serve();
    const [one, two, first] = await Promise.all([get(), get(), card(NEW)]);
    expect([one.body.pages.length, two.body.pages.length, first.status, readings()]).toEqual([25, 25, 200, 1]);
  });

  test("the same with an index the cache still counts as new: the reading is a fresh one", async () => {
    await save(withNew());
    await lastRead(60_000);
    disk.pages = all(withNew());
    expect((await serve().get()).body.pages).toHaveLength(25);
    expect(readings()).toBe(1);
  });

  test("a page that came with a new map while the wiki was being read: it waits for a reading that starts now, once", async () => {
    await save(gardenMap(), HOUR);
    disk.ms = 60;
    const reading = getWikiIndex({ root });
    await Bun.sleep(20);
    disk.pages = all(withNew());
    await save(withNew());
    await reading;
    read0 = builds();
    const { get } = serve();
    for (let i = 0; i < 2; i++) expect([(await get()).body.pages.length, readings()]).toEqual([25, 1]);
  });

  test("no list, and a reading that began before the map was saved: its list lacks the page, so one more is waited for", async () => {
    disk.ms = 60;
    const reading = getWikiIndex({ root });
    await Bun.sleep(20);
    disk.pages = all(withNew());
    await save(withNew());
    const { get } = serve();
    const answers = await Promise.all([get(), get()]);
    expect([...answers.map((a) => a.body.pages.length), builds()]).toEqual([25, 25, 2]);
    await reading;
  });

  test("no list, and a map with a page the wiki lacks: one reading, also when another began it or the file has a time that has not come", async () => {
    for (const [running, ago] of [[false, 0], [true, HOUR], [false, -HOUR]] as const) {
      __resetWikiCacheForTest();
      await save(withNew(), ago);
      disk.ms = 30;
      read0 = builds();
      if (running) void getWikiIndex({ root });
      const { get } = serve();
      for (let i = 0; i < 2; i++) expect([running, ago, (await get()).body.pages.length, readings()]).toEqual([running, ago, 24, 1]);
    }
  });

  test("each version of the file gets a wait of its own", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR);
    disk.fail = true;
    const { get } = serve();
    for (let i = 0; i < 2; i++) expect([(await get()).body.pages.length, readings()]).toEqual([24, 1]);
    disk = { ...disk, fail: false, pages: all(withNew()) };
    await save(withNew(), HOUR / 2);
    expect([(await get()).body.pages.length, readings()]).toEqual([25, 2]);
  });

  test("a page with the mark of one that is gone is not waited for", async () => {
    await save(withNew("2026-06-20"), HOUR);
    await lastRead(2 * HOUR);
    expect((await serve().get()).body.pages).toHaveLength(24);
    expect(readings()).toBe(0);
  });

  test("an index newer than the file is not waited for: the page went after the night", async () => {
    await save(withNew(), HOUR);
    await lastRead(60_000);
    expect((await serve().get()).body.pages).toHaveLength(24);
    expect(readings()).toBe(0);
  });

  test("a file with a time that has not come, and a page the wiki lacks: one reading, and not one for each question", async () => {
    await save(withNew(), -HOUR);
    await lastRead(HOUR);
    const { get } = serve();
    for (let i = 0; i < 3; i++) expect((await get()).body.pages).toHaveLength(24);
    expect(readings()).toBe(1);
  }, LONG);

  test("a reading that fails: the old list answers", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR);
    disk.fail = true;
    expect(await serve().get()).toMatchObject({ status: 200, body: { waiting: 0 } });
  });

  test("a card is a question too: it moves the reading", async () => {
    await save(gardenMap(), 3 * HOUR);
    await lastRead(2 * HOUR);
    const { get, card } = serve({ pauseMs: undefined });
    await get();
    await card("sources/trees-01.md");
    expect(pause.state()).toEqual({ begun: 2, going: 1, readings: 0 });
    await pause.runOut();
    expect(readings()).toBe(1);
  }, LONG);
});

describe("the map and the box that finds pages, on one server", () => {
  const pause = holdPause();
  let field: string;
  beforeEach(async () => {
    field = await testTempDir(path.join(tmpdir(), "page-map-field-"));
    __setWikiRegistryForTest([{ name: "Garden", root, source: "extra" }, { name: "Field", root: field, source: "extra" }]);
    await save(gardenMap(), 3 * HOUR);
  });
  /** Both as the server registers them, so with what they share there. */
  function both() {
    const { app, get } = serve({ pauseMs: undefined });
    registerWikiFindNamesRoute(app);
    return { map: async () => expect((await get()).status).toBe(200), type: async () => expect((await app.request(`${FIND_NAMES_PATH}?q=`)).status).toBe(200) };
  }
  const isRead = (of: string) => Date.now() - lastWikiIndex(of)!.scannedAt < HOUR;

  test("typing in the box puts off the reading the map asked for, and both wikis are read when it stops", async () => {
    await lastRead(2 * HOUR, [], field);
    await lastRead(2 * HOUR);
    const { map, type } = both();
    await map();
    await type();
    expect(pause.state()).toEqual({ begun: 2, going: 1, readings: 0 });
    await pause.runOut();
    expect([readings(), isRead(root), isRead(field)]).toEqual([2, true, true]);
  }, LONG);

  test("a click on the map puts off the reading the box asked for, also when the map's own wiki is new", async () => {
    await lastRead(2 * HOUR, [], field);
    await lastRead(1000);
    const { map, type } = both();
    await type();
    await map();
    expect(pause.state()).toEqual({ begun: 2, going: 1, readings: 0 });
    await pause.runOut();
    expect([readings(), isRead(field)]).toEqual([1, true]);
  }, LONG);

  test("a question that waits for a reading puts off the others when it comes, not when it is answered", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR, [], field);
    await lastRead(2 * HOUR);
    const { map, type } = both();
    await type();
    let end = () => {};
    disk = { ...disk, pages: all(withNew()), until: new Promise((r) => (end = r)) };
    const answer = map();
    await until(() => readings() > 0);
    expect(pause.state()).toEqual({ begun: 2, going: 1, readings: 1 });
    end();
    await answer;
    expect(pause.state()).toEqual({ begun: 2, going: 1, readings: 1 });
    expect(isRead(field)).toBe(false);
    await pause.runOut();
    expect([readings(), isRead(root), isRead(field)]).toEqual([2, true, true]);
  }, LONG);

  test("the map alone asks for its own wiki, and no other", async () => {
    await lastRead(2 * HOUR, [], field);
    await lastRead(2 * HOUR);
    await both().map();
    expect(pause.state()).toEqual({ begun: 1, going: 1, readings: 0 });
    await pause.runOut();
    expect([readings(), isRead(root), isRead(field)]).toEqual([1, true, false]);
  }, LONG);
});

describe("a reading of the wiki that does not end", () => {
  /** The limits as they are here: with an old list, and with none. */
  const BOUND = 200, FIRST_BOUND = 600;
  const SHORT: Record<number, number> = { [INDEX_TIMEOUT_MS]: BOUND, 20_000: FIRST_BOUND };
  const real = globalThis.setTimeout;
  let end: () => void;
  /** The limit of each wait that was begun. */
  let waits: number[];
  beforeEach(() => {
    waits = [];
    globalThis.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) => {
      if (SHORT[ms!]) waits.push(ms!);
      return real(f, SHORT[ms!] ?? ms, ...rest);
    }) as typeof setTimeout;
    disk.until = new Promise((r) => (end = r));
  });
  afterEach(() => {
    globalThis.setTimeout = real;
    end();
  });
  const late = <T>(answer: Promise<T>) => Promise.race([answer, Bun.sleep(BOUND * 5).then(() => "still waiting" as const)]);

  test("the old list answers when the wait runs out, the next question does not wait again, and a reading that ends later is used", async () => {
    await save(withNew(), HOUR);
    await lastRead(2 * HOUR);
    disk.pages = all(withNew());
    await write("sources/trees-01.md");
    const { get, card } = serve();
    const pages = async () => {
      const got = await late(get());
      return got === "still waiting" ? got : [got.status, got.body.pages.length];
    };
    expect(await pages()).toEqual([200, 24]);
    expect(await late(card("sources/trees-01.md"))).toMatchObject({ status: 200 });
    expect(await pages()).toEqual([200, 24]);
    expect([waits, readings()]).toEqual([[INDEX_TIMEOUT_MS], 1]);
    end();
    await Bun.sleep(20);
    expect(await pages()).toEqual([200, 25]);
    expect([waits, readings()]).toEqual([[INDEX_TIMEOUT_MS], 1]);
  });

  test("with no list a reading that takes longer than the old list's limit is waited for", async () => {
    await save(gardenMap());
    real(end, BOUND * 2);
    expect(await late(serve().get())).toMatchObject({ status: 200, body: { wiki: "Garden" } });
    expect([waits, builds()]).toEqual([[20_000], 1]);
  });

  test("with no list it is 503 with `loading` when the wait runs out, at once for the next question, and the map when the reading has ended", async () => {
    await save(gardenMap());
    await write("sources/trees-01.md");
    const { get, card } = serve();
    const loading = { status: 503, body: { error: "The wiki is still being read.", loading: true } };
    expect(await late(get())).toEqual(loading as never);
    const next = Date.now();
    expect(await late(get())).toEqual(loading as never);
    expect(await late(card("sources/trees-01.md"))).toEqual(loading as never);
    expect(Date.now() - next).toBeLessThan(FIRST_BOUND / 2);
    expect([waits, builds()]).toEqual([[20_000], 1]);
    end();
    await Bun.sleep(20);
    expect(await late(get())).toMatchObject({ status: 200 });
    expect([waits, builds()]).toEqual([[20_000], 1]);
  });

  test("a first reading that ends in an error is 503 without `loading`, also when the wait ran out before it, and the next question tries again", async () => {
    await save(gardenMap());
    disk.fail = true;
    const { get } = serve();
    const failed = { status: 503, body: { error: "The pages of this wiki cannot be read." } };
    real(end, 20);
    expect(await late(get())).toEqual(failed as never);
    disk.until = new Promise((r) => (end = r));
    expect(await late(get())).toMatchObject({ body: { loading: true } });
    end();
    await Bun.sleep(20);
    expect(await late(get())).toEqual(failed as never);
    disk.fail = false;
    expect(await late(get())).toMatchObject({ status: 200 });
    expect(builds()).toBe(4);
  });

  test("no list, and the second reading does not end: the first one's list answers", async () => {
    const first = getWikiIndex({ root });
    await Bun.sleep(20);
    await save(withNew());
    const answer = serve().get();
    await Bun.sleep(20);
    end();
    disk.until = new Promise((r) => (end = r));
    disk.pages = all(withNew());
    const got = await late(answer);
    expect(got === "still waiting" ? got : [got.status, got.body.pages.length, builds()]).toEqual([200, 24, 2]);
    await first;
  });
});

describe("the map's answer", () => {
  test("a list that was waited for is let go when the wiki has been read again", async () => {
    // Eight servers, since the collector may miss one list that a register still points at.
    const lists: WeakRef<WikiIndex>[] = [], servers: ReturnType<typeof serve>[] = [];
    await save(withNew(), HOUR);
    const old = disk.pages;
    disk.pages = all(withNew());
    for (let i = 0; i < 8; i++) {
      __resetWikiCacheForTest();
      await lastRead(2 * HOUR, old);
      const server = serve();
      servers.push(server);
      expect((await server.get()).body.pages).toHaveLength(25);
      expect(readings()).toBe(1);
      lists.push(new WeakRef(lastWikiIndex(root)!));
    }
    await getWikiIndex({ root, refresh: true });
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(5);
      Bun.gc(true);
    }
    expect(lists.filter((l) => l.deref()).length).toBeLessThan(4);
    for (const { get } of servers) expect((await get()).status).toBe(200);
  }, LONG);

  test("is kept until the index, the file or the day changes", async () => {
    await save(gardenMap(), HOUR);
    await lastRead(1000);
    let now = NOON;
    const { get } = serve({ now: () => now });
    const title = async () => (await get()).body.pages[0]!.title;
    expect(await title()).toBe("bread 01");
    // Changed in the index that is there, which no reading does: seen only when the answer is made again.
    const index = (await getWikiIndex({ root }))!;
    index.pages[0] = { ...index.pages[0]!, title: "Rye", created: "2026-06-21" };
    now += HOUR;
    expect(await title()).toBe("bread 01");
    now += 24 * HOUR;
    const next = (await get()).body;
    expect([next.pages[0]!.title, next.newSince, next.newCount]).toEqual(["Rye", "2026-06-08", 1]);
    index.pages[0] = { ...index.pages[0]!, title: "Oats" };
    const map = gardenMap();
    map.areas[0]!.name = "Woods";
    await save(map, HOUR);
    const { body } = await get();
    expect([body.pages[0]!.title, body.areas[0]!.name]).toEqual(["Oats", "Woods"]);
    disk.pages = [meta("sources/bread-01.md", "Read again")];
    await getWikiIndex({ root, refresh: true });
    expect(await title()).toBe("Read again");
  });

  test("the day is Oslo's, also in the hours when it is still yesterday in UTC", async () => {
    await save(gardenMap());
    expect((await serve({ now: () => Date.parse("2026-06-19T22:30:00Z") }).get()).body.newSince).toBe("2026-06-07");
  });

  test("500 when it cannot be drawn, and the next question tries again with the same pages", async () => {
    await save(gardenMap());
    await lastRead(1000);
    const page = lastWikiIndex(root)!.pages[0]!;
    let fail = true;
    Object.defineProperty(page, "aliases", { get: () => { if (fail) throw new Error("no names"); return []; } });
    const { get } = serve();
    expect(await get()).toMatchObject({ status: 500, body: { error: "The map could not be drawn." } });
    fail = false;
    expect((await get()).status).toBe(200);
    expect(readings()).toBe(0);
  });

  test("goes packed to a browser that takes it", async () => {
    await save(gardenMap());
    const res = await serve().app.request(`${PAGE_MAP_PATH}?wiki=garden`, { headers: { "accept-encoding": "gzip" } });
    expect([res.headers.get("content-encoding"), res.headers.get("cache-control")]).toEqual(["gzip", "no-store"]);
    const text = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())));
    expect((JSON.parse(text) as PageMapAnswer).pages).toHaveLength(24);
  });

  test("without a wiki it is the one /wiki opens, and says its name", async () => {
    await save(gardenMap());
    expect(await serve().get("")).toMatchObject({ status: 200, body: { wiki: "Garden" } });
  });

  test("404 for a wiki that is not there and one with no map, and a wiki without a map is not read", async () => {
    const { get } = serve();
    expect(await get("wiki=nobody")).toMatchObject({ status: 404, body: { error: "No wiki is configured for that name." } });
    expect(await get()).toMatchObject({ status: 404, body: { error: "This wiki has no map." } });
    expect(builds()).toBe(0);
  });

  test("503 for a map that does not parse or cannot be read, until it can; 404 again when the file goes", async () => {
    const { get } = serve();
    await save("{");
    expect(await get()).toMatchObject({ status: 503, body: { error: "The map of this wiki cannot be read." } });
    await rm(path.join(root, PAGE_MAP_FILE));
    await mkdir(path.join(root, PAGE_MAP_FILE));
    expect((await get()).status).toBe(503);
    await rm(path.join(root, PAGE_MAP_FILE), { recursive: true });
    await save(gardenMap());
    expect((await get()).status).toBe(200);
    await rm(path.join(root, PAGE_MAP_FILE));
    expect((await get()).status).toBe(404);
  });

  test("503 when one read of the map fails, and the map at the next question; one that does not parse is read once", async () => {
    await save(gardenMap());
    let reads = 0, fail = true;
    const { get } = serve({ readMapFile: async (file) => (reads++, fail ? { kind: "error", reason: "too many open files" } : readFileState(file)) });
    expect((await get()).status).toBe(503);
    fail = false;
    expect((await get()).status).toBe(200);
    await save("{");
    reads = 0;
    for (let i = 0; i < 2; i++) expect((await get()).status).toBe(503);
    expect(reads).toBe(1);
  });

  test("503 when a new version of the map cannot be read after a good one, and the new map at the next question", async () => {
    await save(gardenMap(), HOUR);
    await lastRead(1000, all(withNew()));
    let fail = false;
    const { get } = serve({ readMapFile: async (file) => (fail ? { kind: "error", reason: "too many open files" } : readFileState(file)) });
    expect((await get()).body.pages).toHaveLength(24);
    fail = true;
    await save(withNew());
    for (let i = 0; i < 2; i++) expect(await get()).toMatchObject({ status: 503, body: { error: "The map of this wiki cannot be read." } });
    fail = false;
    expect((await get()).body.pages).toHaveLength(25);
  });

  test("503 when the wiki itself cannot be read", async () => {
    await save(gardenMap());
    disk.fail = true;
    const { get } = serve();
    expect(await get()).toMatchObject({ status: 503, body: { error: "The pages of this wiki cannot be read." } });
    disk.fail = false;
    expect((await get()).status).toBe(200);
  });
});

describe("the page", () => {
  const page = async (query = "?wiki=garden") => {
    const res = await serve().app.request(`/wiki/map${query}`);
    return { status: res.status, html: await res.text() };
  };

  test("asks for the map of its wiki before its script has come", async () => {
    await save(gardenMap());
    for (const query of ["?wiki=garden", ""]) {
      const { status, html } = await page(query);
      expect([status, html.includes('<canvas id="mapCanvas"')]).toEqual([200, true]);
      const head = html.slice(0, html.indexOf("<title>"));
      expect(head).toContain(`window.__PAGE_MAP__.asked = fetch("${PAGE_MAP_PATH}?wiki=Garden")`);
    }
  });

  test("says which wiki it is, to the tab and to the header's link, and an unknown one is none", async () => {
    const named = `window.__WIKI_NAME__ = "Garden"; window.__WIKI_ROOT__ = "";`;
    // With no map too: the way back is to that wiki.
    expect((await page()).html).toContain(named);
    await save(gardenMap());
    const { html } = await page();
    expect(html).toContain("<title>Map — Garden — Muninn</title>");
    expect(html).toContain(named);
    const odd = (await page("?wiki=%3C%2Fscript%3E%22")).html;
    expect(odd).not.toContain(`window.__WIKI_NAME__ = "`);
    expect(odd).toContain("<h1>The map of &lt;/script&gt;&quot;</h1>");
  });

  test("one with no map, one that cannot be read and one that is not there have a way back and no map", async () => {
    const said = async (query?: string) => {
      const { status, html } = await page(query);
      expect(html).not.toContain("<canvas");
      expect(html).not.toContain("__PAGE_MAP__");
      return [status, html.match(/<main[\s\S]*?<p>([^<]*)<\/p><p><a href="([^"]*)"/)!.slice(1)];
    };
    expect(await said()).toEqual([404, ["This wiki has no map.", "/wiki?wiki=Garden"]]);
    await save("{");
    expect(await said()).toEqual([503, ["The map of this wiki cannot be read.", "/wiki?wiki=Garden"]]);
    expect(await said("?wiki=%22%3E%3Cb%3E")).toEqual([404, ["No wiki is configured for that name.", "/wiki"]]);
  });
});

describe("whether the menu has the map", () => {
  test("is from memory while that is new, and the first question after a long wait is asked of the disk", async () => {
    const kept = firstWikiHasMap(60_000), short = firstWikiHasMap(20);
    expect([kept(), short()]).toEqual([false, false]);
    await save(gardenMap());
    await Bun.sleep(100);
    expect([kept(), short()]).toEqual([false, true]);
    await rm(path.join(root, PAGE_MAP_FILE));
    expect(kept()).toBe(false);
    await Bun.sleep(100);
    expect(short()).toBe(false);
  });

  test("is of the wiki that /wiki opens, also when that is another than before", async () => {
    const asks = firstWikiHasMap(60_000), other = await testTempDir(path.join(tmpdir(), "page-map-other-"));
    expect(asks()).toBe(false);
    await writeFile(path.join(other, PAGE_MAP_FILE), serializePageMap(gardenMap()));
    __setWikiRegistryForTest([{ name: "Other", root: other, source: "extra" }, { name: "Garden", root, source: "extra" }]);
    expect(asks()).toBe(true);
  });
});

describe("a page's card", () => {
  const slides = async (id: string) => {
    const dir = path.join(frames, "youtube", id);
    await mkdir(dir, { recursive: true });
    const lines = (n: number) => Array.from({ length: n }, (_, i) => [`Words on the slide ${"abcdefgh"[i]}`, 10, 100 + i * 40, 500, 30]);
    for (const second of [5, 90]) await writeFile(path.join(dir, `${second}.jpg`), "picture");
    await writeFile(path.join(dir, "text.json"), JSON.stringify({ v: 1, slides: { 5: { bytes: 7, lines: lines(4) }, 90: { bytes: 7, lines: lines(8) } } }));
    return dir;
  };
  const SENTENCE = "An oak gives shade to the whole of a small garden.";

  beforeEach(async () => {
    await save(gardenMap());
    await write("sources/trees-01.md", `# Oaks\n\n${SENTENCE} And more.\n`);
    await write("sources/trees-02.md", `# Elms\n\n${SENTENCE}\n`);
    disk.pages = disk.pages.map((p) => (p.relPath === "sources/trees-01.md" ? { ...p, url: `https://www.youtube.com/watch?v=${VIDEO}` } : p));
  });

  test("the first lines, and the best slide of the page's own video", async () => {
    await slides(VIDEO);
    const { card } = serve();
    expect(await card("sources/trees-01.md")).toEqual({ status: 200, body: { path: "sources/trees-01.md", first: SENTENCE, picture: { src: "youtube", id: VIDEO, second: 90 } } });
    expect(await card("sources/trees-02.md")).toEqual({ status: 200, body: { path: "sources/trees-02.md", first: SENTENCE } });
  });

  test("a video with no slides, and slides whose text does not read, are a card with no picture", async () => {
    const { card } = serve();
    expect((await card("sources/trees-01.md")).body).toEqual({ path: "sources/trees-01.md", first: SENTENCE });
    await writeFile(path.join(await slides(VIDEO), "text.json"), "{");
    expect((await card("sources/trees-01.md")).body).toEqual({ path: "sources/trees-01.md", first: SENTENCE });
  });

  test("a look for a slide that throws is a card with no picture", async () => {
    // Without a folder to look in, every look throws.
    const { card } = serve({ framesRoot: null as never });
    expect(await card("sources/trees-01.md")).toEqual({ status: 200, body: { path: "sources/trees-01.md", first: SENTENCE } });
  });

  test("no picture for a viewer who may not see slides", async () => {
    await slides(VIDEO);
    const app = new Hono<{ Variables: { role: string } }>();
    app.use("*", async (c, next) => {
      c.set("role", "user");
      await next();
    });
    app.route("/", serve().app);
    const res = await app.request(`${PAGE_MAP_CARD_PATH}?wiki=garden&relPath=sources/trees-01.md`);
    expect(await res.json()).toEqual({ path: "sources/trees-01.md", first: SENTENCE });
  });

  test("404 for a page that is not on the map, a path out of the wiki and one from the root; 400 without a path", async () => {
    await write("plans/secret.md", `${SENTENCE}\n`);
    await write("sources/new.md", `${SENTENCE}\n`);
    disk.pages.push(meta("plans/secret.md", "Secret"), meta("sources/new.md", "New"));
    const { app, card } = serve();
    const outside = path.join(root, "sources/trees-01.md");
    for (const bad of ["plans/secret.md", "sources/new.md", "sources/gone.md", "../sources/trees-01.md", `../${path.basename(root)}/sources/trees-01.md`, outside, "../../../etc/hosts", PAGE_MAP_FILE]) {
      expect([bad, await card(bad)]).toEqual([bad, { status: 404, body: { error: "No page with that path is on the map." } as never }]);
    }
    expect((await app.request(`${PAGE_MAP_CARD_PATH}?wiki=garden`)).status).toBe(400);
  });

  test("404 for a page on the map that has since been taken out of the lists", async () => {
    disk.pages = disk.pages.map((p) => (p.relPath === "sources/trees-02.md" ? { ...p, culled: true } : p));
    expect((await serve().card("sources/trees-02.md")).status).toBe(404);
  });

  test("404 for a page the old list still has and the disk has not; an empty page is a card with no text", async () => {
    const { card } = serve();
    expect((await card("sources/trees-02.md")).status).toBe(200);
    await rm(path.join(root, "sources/trees-02.md"));
    expect(await card("sources/trees-02.md")).toEqual({ status: 404, body: { error: "No page with that path is on the map." } as never });
    await write("sources/trees-02.md", "");
    expect(await card("sources/trees-02.md")).toEqual({ status: 200, body: { path: "sources/trees-02.md", first: "" } });
  });

  test("404 for a page on the map that is gone from the wiki", async () => {
    disk.pages = disk.pages.filter((p) => p.relPath !== "sources/trees-02.md");
    expect((await serve().card("sources/trees-02.md")).status).toBe(404);
  });
});

describe("the count of openings", () => {
  beforeEach(() => save(gardenMap()));
  const post = (app: Hono, body: string, type = "application/json") => app.request(PAGE_MAP_OPENED_PATH, { method: "POST", headers: { "content-type": type }, body });

  test("a line has the time and the wiki by its own name, and nothing else", async () => {
    const { app, lines } = serve();
    expect((await post(app, '{"wiki":"garden","page":"x"}')).status).toBe(204);
    expect(lines).toEqual([{ at: NOON, wiki: "Garden" }]);
  });

  describe("without a name", () => {
    const was = process.env.WIKI_DIR;
    beforeEach(() => void delete process.env.WIKI_DIR);
    afterEach(() => {
      if (was === undefined) delete process.env.WIKI_DIR;
      else process.env.WIKI_DIR = was;
    });

    test("is 400 and not counted where the wikis have names", async () => {
      const { app, lines } = serve();
      for (const name of ["", " \t"]) expect([name, (await post(app, JSON.stringify({ wiki: name }))).status]).toEqual([name, 400]);
      expect(lines).toEqual([]);
    });

    test("counts under WIKI_DIR, whose one wiki has none: what the page sends is one line", async () => {
      process.env.WIKI_DIR = root;
      const dir = path.join(frames, "one"), file = openedLogPath(dir);
      const { app } = serve({ append: (l, at) => appendOpened(dir, { ...l }, at) });
      const html = await (await app.request("/wiki/map")).text();
      const { wiki } = JSON.parse(html.match(/window\.__PAGE_MAP__ = (\{.*?\});/)![1]!) as { wiki: string };
      expect((await post(app, JSON.stringify({ wiki }))).status).toBe(204);
      expect(await readFile(file, "utf8")).toBe('{"at":"2026-06-20T10:00:00.000Z","wiki":""}\n');
      // Still a body that must say it, and a wiki that is there.
      for (const bad of ["{}", '{"wiki":3}', '{"wiki":"nobody"}']) expect([bad, (await post(app, bad)).status]).toEqual([bad, 400]);
      await rm(path.join(root, PAGE_MAP_FILE));
      expect((await post(app, JSON.stringify({ wiki }))).status).toBe(404);
      expect((await readFile(file, "utf8")).split("\n")).toHaveLength(2);
    });
  });

  test("a wiki with no map is 404 and one whose map cannot be read 503, and neither is counted", async () => {
    const { app, lines } = serve();
    await rm(path.join(root, PAGE_MAP_FILE));
    expect((await post(app, '{"wiki":"garden"}')).status).toBe(404);
    await save("{");
    expect((await post(app, '{"wiki":"garden"}')).status).toBe(503);
    expect(lines).toEqual([]);
  });

  test("a body over 4 KB is 413 before it is read, with and without a length, and not counted", async () => {
    const { app, lines } = serve();
    const [head, tail] = ['{"wiki":"garden","more":"', '"}'];
    for (const length of [true, false]) {
      let pulled = 0;
      // A right body of two million bytes, a thousand at a time.
      const stream = new ReadableStream<Uint8Array>({
        pull(ctl) {
          ctl.enqueue(new TextEncoder().encode(pulled === 0 ? head : pulled > 2000 ? tail : "x".repeat(1000)));
          if (pulled++ > 2000) ctl.close();
        },
      });
      const headers = { "content-type": "application/json", ...(length ? { "content-length": String(head.length + 2_000_000 + tail.length) } : {}) };
      const res = await app.request(PAGE_MAP_OPENED_PATH, { method: "POST", headers, body: stream });
      expect([length, res.status]).toEqual([length, 413]);
      expect(pulled).toBeLessThan(10);
    }
    const body = (bytes: number) => `${head}${"x".repeat(bytes - head.length - tail.length)}${tail}`;
    const sent = async (bytes: number) => (await app.request(PAGE_MAP_OPENED_PATH, { method: "POST", headers: { "content-type": "application/json", "content-length": String(bytes) }, body: body(bytes) })).status;
    expect([await sent(4096), await sent(4097)]).toEqual([204, 413]);
    expect(lines).toHaveLength(1);
  });

  test("a body that is not right is 400, one that is not JSON 415, and neither is counted", async () => {
    const { app, lines } = serve();
    for (const bad of ["{", "null", "[]", '"garden"', "{}", '{"wiki":3}', '{"wiki":"nobody"}']) expect([bad, (await post(app, bad)).status]).toEqual([bad, 400]);
    expect((await post(app, '{"wiki":"garden"}', "text/plain")).status).toBe(415);
    expect(lines).toEqual([]);
  });

  test("by itself it writes to the folder of its setting, one line for each opening, and nothing under the home folder", async () => {
    const home = openedLogPath(path.join(homedir(), ".muninn", "page-map"));
    const state = () => (existsSync(home) ? statSync(home).size : null);
    const before = state();
    expect(WIKI_PAGE_MAP_LOG_DIR).toBe(process.env.WIKI_PAGE_MAP_LOG_DIR!);
    try {
      const { app } = serve({ append: undefined });
      for (let i = 0; i < 2; i++) expect((await post(app, '{"wiki":"garden"}')).status).toBe(204);
      expect(await readFile(openedLogPath(WIKI_PAGE_MAP_LOG_DIR), "utf8")).toBe('{"at":"2026-06-20T10:00:00.000Z","wiki":"Garden"}\n'.repeat(2));
    } finally {
      await rm(WIKI_PAGE_MAP_LOG_DIR, { recursive: true, force: true });
    }
    expect(state()).toBe(before);
  });

  test("500 when the line cannot be written", async () => {
    const { app } = serve({ append: () => Promise.reject(new Error("the disk is full")) });
    expect((await post(app, '{"wiki":"garden"}')).status).toBe(500);
  });
});
