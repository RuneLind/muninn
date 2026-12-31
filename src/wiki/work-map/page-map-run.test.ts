import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { link, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import type { Config } from "../../config.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { isWikiWriteArtifact, takeWikiWriteLock } from "../lockfile.ts";
import { readFileState } from "./earlier.ts";
import { realLoopDeps, startWorkMapLoop, stopWorkMapLoop, PAGE_MAP_BOUND_MS, PAGE_MAP_TRIES_PER_DAY, WORK_MAP_TICK_MS, type WorkMapLoopDeps } from "./loop.ts";
import { gardenMap, gardenVector, indexOf, pagesOf } from "./page-map-fixture.ts";
import { PAGE_MAP_FILE, parsePageMap, serializePageMap, type PageMap } from "./page-map.ts";
import type { MapPage } from "./page-map-place.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../registry-memo.ts";
import { runPageMap, type PageMapDeps, type PageMapResult } from "./page-map-run.ts";
import { __resetWorkMapRunsForTest } from "./run.ts";
import { tmpPrefixOf, writePageMapFile } from "./write.ts";

const HOUR = 3_600_000;
/** 07:00 in Oslo, past the default hour. */
const MORNING = Date.parse("2026-06-01T05:00:00Z");
const NEW: MapPage = { path: "sources/trees-03b.md", title: "trees 03b", day: "2026-06-01" };

let records: LogRecord[] = [];
const listen = () => configure({ reset: true, sinks: { mem: (r) => void records.push(r) }, loggers: [{ category: "muninn", lowestLevel: "info", sinks: ["mem"] }, { category: ["logtape", "meta"], lowestLevel: "fatal", sinks: [] }] });
const said = (part: string) => records.map((r) => r.message.join("")).filter((m) => m.includes(part));

afterEach(async () => {
  await stopWorkMapLoop(10);
  __resetWorkMapRunsForTest();
  __resetWikiRegistryForTest();
  records = [];
  await reset();
});

/** A wiki on disk with a map, and the run's deps with a stub model that counts. */
async function garden(pages: MapPage[] = [...pagesOf(gardenMap()), NEW]) {
  const root = await testTempDir(path.join(tmpdir(), "page-map-"));
  await mkdir(path.join(root, "sources"), { recursive: true });
  const file = path.join(root, PAGE_MAP_FILE);
  await writeFile(file, serializePageMap(gardenMap()));
  const asked: string[] = [];
  const commits: string[][] = [];
  const w: { pages: MapPage[] } = { pages };
  const deps: PageMapDeps = {
    now: () => MORNING,
    index: async () => indexOf(w.pages),
    readText: async (abs) => `# ${path.basename(abs)}`,
    readStored: readFileState,
    embed: async (text) => (asked.push(text), gardenVector(text)),
    write: (opts) => writePageMapFile({ ...opts, isReadonly: () => false, isReadonlyRoot: () => false, commit: async (_dir, paths) => (commits.push(paths), { committed: true }) }),
  };
  const run = (over: Partial<PageMapDeps> = {}, signal = new AbortController().signal) => runPageMap({ name: "garden", root }, { ...deps, ...over }, signal);
  const read = () => readFile(file, "utf8");
  return { root, file, w, deps, asked, commits, run, read };
}

describe("a night", () => {
  test("a new page is placed and committed; the next run makes no vectors and writes nothing, but commits what was left", async () => {
    const g = await garden();
    expect(await g.run()).toMatchObject({ outcome: "ok", placed: 1, vectors: 25, written: true });
    const map = parsePageMap(await g.read())!;
    expect(map.pages.find((p) => p.path === NEW.path)).toMatchObject({ area: "trees", place: "trees-1", day: "2026-06-01" });
    expect(map.pages.filter((p) => p.path !== NEW.path)).toEqual(gardenMap().pages);
    g.asked.length = 0;
    const text = await g.read();
    expect(await g.run()).toMatchObject({ outcome: "ok", placed: 0, vectors: 0, written: false });
    expect(g.asked).toEqual([]);
    expect(await g.read()).toBe(text);
    expect(g.commits).toEqual([[PAGE_MAP_FILE], [PAGE_MAP_FILE]]);
    expect(readdirSync(g.root).sort()).toEqual([PAGE_MAP_FILE, "sources"]);
  });

  test("a day later than today, or none, is today", async () => {
    const g = await garden([...pagesOf(gardenMap()), { ...NEW, day: "2062-06-01" }, { ...NEW, path: "sources/trees-04b.md", title: "b", day: "" }]);
    await g.run();
    expect(parsePageMap(await g.read())!.pages.filter((p) => p.day === "2026-06-01")).toHaveLength(2);
  });

  test("more than 20 pages gone: marked, saved, no vectors, said", async () => {
    await listen();
    const g = await garden([...pagesOf(gardenMap()).slice(0, 3), NEW]);
    expect(await g.run()).toMatchObject({ outcome: "ok", held: true, goneToday: 21, placed: 0, vectors: 0, written: true });
    expect(await g.run()).toMatchObject({ outcome: "ok", held: true, written: false });
    expect(g.asked).toEqual([]);
    expect(said("21 pages are gone")).toHaveLength(2);
  });

  test("the only new page cannot be read, or gets no vector: it waits, and the rest of the night is saved", async () => {
    await listen();
    // Silent for the new page, the model is asked for one more old one.
    for (const [over, vectors] of [
      [{ readText: async (abs: string) => (abs.includes("03b") ? null : "text") }, 1],
      [{ embed: async (t: string) => (t.includes("03b") ? null : gardenVector(t)) }, 2],
    ] as const) {
      const [first, second, ...rest] = pagesOf(gardenMap());
      const moved = { ...first!, path: `life/${first!.path}` };
      const g = await garden([moved, ...rest, NEW]);
      const line = async (p: string) => parsePageMap(await g.read())!.pages.find((l) => l.path === p);
      expect(await g.run(over)).toMatchObject({ outcome: "ok", placed: 0, noVector: 1, vectors, goneToday: 1, written: true });
      expect(g.commits).toEqual([[PAGE_MAP_FILE]]);
      expect((await line(second!.path))!.gone).toBe("2026-06-01");
      expect(await line(NEW.path)).toBeUndefined();
      // The day after, the page that moved has a new title too, and stands where it stood.
      g.w.pages = [{ ...moved, title: "Another title" }, ...rest, NEW];
      expect(await g.run(over)).toMatchObject({ outcome: "ok" });
      expect(await line(moved.path)).toEqual({ ...gardenMap().pages[0]!, path: moved.path, title: "Another title" });
    }
    expect(said("(1 could not be read)")).toHaveLength(2);
    expect(said("(0 could not be read)")).toHaveLength(2);
  });

  test("the page came while the vectors were made: another machine's line is kept", async () => {
    const g = await garden();
    const theirs = gardenMap();
    theirs.pages.push({ ...theirs.pages[0]!, path: NEW.path, title: NEW.title, at: [9, 9] });
    const out = await g.run({ embed: async (text) => (await writeFile(g.file, serializePageMap(theirs)), gardenVector(text)) });
    expect(out).toMatchObject({ outcome: "ok", placed: 0, written: false });
    expect(parsePageMap(await g.read())!.pages.find((p) => p.path === NEW.path)!.at).toEqual([9, 9]);
    // Nor is anything placed when theirs holds too many pages that are not here.
    const h = await garden();
    const more = gardenMap();
    for (let i = 0; i < 21; i++) more.pages.push({ ...more.pages[0]!, path: `concepts/theirs-${i}.md`, title: `Theirs ${i}` });
    expect(await h.run({ embed: async (text) => (await writeFile(h.file, serializePageMap(more)), gardenVector(text)) })).toMatchObject({ outcome: "ok", placed: 0, held: true });
    expect(parsePageMap(await h.read())!.pages).toHaveLength(45);
  });

  test("a change made while the write waits for the lock is kept", async () => {
    const g = await garden();
    const held = await takeWikiWriteLock(g.root);
    if (!held.ok || !held.lock) throw new Error("the lock was not free");
    let waits = false;
    const night = g.run({ write: (o) => ((waits = true), g.deps.write!(o)) });
    await until(() => waits);
    // Long enough for a read that does not wait.
    await Bun.sleep(100);
    const theirs = gardenMap();
    theirs.pages[0] = { ...theirs.pages[0]!, at: [9, 9] };
    await writeFile(g.file, serializePageMap(theirs));
    held.lock.release();
    expect(await night).toMatchObject({ outcome: "ok", placed: 1, written: true });
    expect(parsePageMap(await g.read())!.pages.find((p) => p.path === theirs.pages[0]!.path)!.at).toEqual([9, 9]);
    expect(await g.read()).toContain(NEW.path);
  });

  test("the map is replaced by a rename, never written over", async () => {
    const g = await garden();
    const before = await g.read();
    // A second name for the old file: a write into the file itself would show in it.
    const old = path.join(g.root, "old.txt");
    await link(g.file, old);
    expect(await g.run()).toMatchObject({ placed: 1, written: true });
    expect(await g.read()).not.toBe(before);
    expect(await readFile(old, "utf8")).toBe(before);
  });
});

describe("a model that is silent for new pages", () => {
  const many = (n: number): MapPage[] => Array.from({ length: n }, (_, i) => ({ ...NEW, path: `sources/trees-new-${i}.md`, title: `new ${i}` }));
  /** Answers the first `n` questions and no more. */
  const dies = (n: number, asked: { n: number }) => async (t: string) => (++asked.n <= n ? gardenVector(t) : null);
  const DOWN = { outcome: "failed", reason: "the embedding model gave no vectors" } as const;

  test("it dies after its first answer, or after some new pages: failed, nothing written, and not asked for every new page", async () => {
    for (const [fresh, answers, questions] of [[1, 1, 23], [40, 1, 27], [40, 4, 30]] as const) {
      const g = await garden([...pagesOf(gardenMap()), ...many(fresh)]);
      const before = await g.read();
      const asked = { n: 0 };
      expect(await g.run({ embed: dies(answers, asked) })).toEqual(DOWN);
      expect(asked.n).toBe(questions);
      expect(await g.read()).toBe(before);
      expect(g.commits).toEqual([]);
    }
  });

  test("the old pages that come next get no vector either, on any night: the model is asked on, and the night is saved", async () => {
    const g = await garden([...pagesOf(gardenMap()).slice(0, 23), NEW]);
    const embed = async (t: string) => (/03b|^bread 0[2-9]/.test(t) ? null : gardenVector(t));
    expect(await g.run({ embed })).toMatchObject({ outcome: "ok", placed: 0, noVector: 1, vectors: 2, goneToday: 1, written: true });
  });

  test("a map with one page: that page is asked for once more", async () => {
    for (const [embed, out] of [
      [async (t: string) => (t.includes("03b") ? null : gardenVector(t)), { outcome: "ok", placed: 0, noVector: 1 }],
      [dies(1, { n: 0 }), DOWN],
    ] as const) {
      const map = gardenMap();
      const g = await garden([pagesOf(map)[0]!, NEW]);
      await writeFile(g.file, serializePageMap({ ...map, pages: map.pages.slice(0, 1) }));
      expect(await g.run({ embed })).toMatchObject(out);
    }
  });

  test("a map with one page and a dozen silent new ones: the next new page is still placed", async () => {
    const map = gardenMap();
    const g = await garden([...many(12), pagesOf(map)[0]!, NEW]);
    await writeFile(g.file, serializePageMap({ ...map, pages: map.pages.slice(0, 1) }));
    const embed = async (t: string) => (t.startsWith("new ") ? null : gardenVector(t));
    expect(await g.run({ embed })).toMatchObject({ outcome: "ok", placed: 1, noVector: 12, vectors: 2 });
  });

  test("a row starts again after an answer, from an old page or a new one", async () => {
    // Five silent new pages and an old one that answers; then it dies: five more, and 21 old.
    const g = await garden([...pagesOf(gardenMap()), ...many(40)]);
    let asked = 0;
    expect(await g.run({ embed: async (t) => (++asked <= 7 && !t.startsWith("new ") ? gardenVector(t) : null) })).toEqual(DOWN);
    expect(asked).toBe(1 + 5 + 1 + 5 + 21);
    // Four silent, one placed, four silent: the one old page is not asked until the end, where it is not needed.
    const map = gardenMap();
    const h = await garden([...many(4), pagesOf(map)[0]!, NEW, ...many(8).slice(4)]);
    await writeFile(h.file, serializePageMap({ ...map, pages: map.pages.slice(0, 1) }));
    asked = 0;
    expect(await h.run({ embed: async (t) => (asked++, t.startsWith("new ") ? null : gardenVector(t)) })).toMatchObject({ outcome: "ok", placed: 1, noVector: 8 });
    expect(asked).toBe(10);
  });

  test("a dozen new pages that never get a vector do not keep the one after them waiting", async () => {
    const g = await garden([...many(12), ...pagesOf(gardenMap()), NEW]);
    const embed = async (t: string) => (t.startsWith("new ") ? null : gardenVector(t));
    expect(await g.run({ embed })).toMatchObject({ outcome: "ok", placed: 1, noVector: 12, vectors: 25 });
    expect(await g.read()).toContain(NEW.path);
  });

  test("the pages that could not be read are counted apart when another was placed", async () => {
    await listen();
    const [unread, silent] = many(2);
    const g = await garden([...pagesOf(gardenMap()), unread!, silent!, NEW]);
    const over = { readText: async (abs: string) => (abs.includes("new-0") ? null : `# ${path.basename(abs)}`), embed: async (t: string) => (t.startsWith("new 1") ? null : gardenVector(t)) };
    expect(await g.run(over)).toMatchObject({ outcome: "ok", placed: 1, noVector: 2 });
    expect(said("2 new page(s) got no vector (1 could not be read)")).toHaveLength(1);
  });

  test("a stop while it is silent ends the asking: at the first old pages, at the new ones, and at the old ones after them", async () => {
    for (const [answers, stopAt] of [[0, 3], [1, 4], [1, 9]] as const) {
      const g = await garden([...pagesOf(gardenMap()), ...many(40)]);
      const before = await g.read();
      const ac = new AbortController();
      const asked = { n: 0 };
      const embed = dies(answers, asked);
      expect(await g.run({ embed: async (t) => (asked.n + 1 === stopAt && ac.abort(), embed(t)) }, ac.signal)).toEqual({ outcome: "aborted" });
      expect(asked.n).toBe(stopAt);
      expect(await g.read()).toBe(before);
      expect(g.commits).toEqual([]);
    }
  });
});

describe("the file a night writes can be read the next night", () => {
  type Meta = { relPath?: string; title?: string; created?: unknown; gitCreatedMs?: number };
  const withNew = (meta: Meta) => async () => {
    const index = indexOf([...pagesOf(gardenMap()), NEW]);
    Object.assign(index.pages.at(-1)!, { created: undefined }, meta);
    return index;
  };

  test("a day that is not in the calendar is no day: the page gets the day of its first commit, else today", async () => {
    const commit = Date.parse("2026-05-20T10:00:00Z");
    for (const [meta, day] of [
      [{ created: "2026-02-30", gitCreatedMs: commit }, "2026-05-20"],
      [{ created: "2026-02-30" }, "2026-06-01"],
      [{ created: "2026-02-29T08:00:00Z" }, "2026-06-01"],
      [{ created: "2026-04-31 or so", gitCreatedMs: commit }, "2026-05-20"],
      [{ created: "2026-05-04T23:30:00Z", gitCreatedMs: commit }, "2026-05-04"],
      [{ created: "last May", gitCreatedMs: commit }, "2026-05-20"],
      [{ gitCreatedMs: 1e20 }, "2026-06-01"],
      [{ gitCreatedMs: Date.parse("0150-01-01T12:00:00Z") }, "2026-06-01"],
    ] as const) {
      const g = await garden();
      expect([meta, await g.run({ index: withNew(meta) })]).toMatchObject([meta, { outcome: "ok", placed: 1 }]);
      expect([meta, parsePageMap(await g.read())?.pages.find((p) => p.path === NEW.path)?.day]).toEqual([meta, day]);
      expect(await g.run({ index: withNew(meta) })).toMatchObject({ outcome: "ok", placed: 0, written: false });
    }
  });

  test("whatever its title and its path hold", async () => {
    for (const meta of [{ title: "" }, { title: "a\nb\u2028\"\\" }, { title: "half \ud83d" }, { title: "__proto__" }, { relPath: 'sources/a "b" \ufffd.md' }, { relPath: "sources/İ\u0307.MD".replace("MD", "md") }]) {
      const g = await garden();
      const index = withNew({ created: NEW.day, ...meta });
      expect([meta, await g.run({ index })]).toMatchObject([meta, { outcome: "ok", placed: 1, written: true }]);
      expect([meta, await g.run({ index })]).toMatchObject([meta, { outcome: "ok", placed: 0, written: false }]);
    }
  });

  test("the writer saves nothing that would not be read: the run is failed, with the reason, and the old file stays", async () => {
    const g = await garden();
    const before = await g.read();
    const bad = (map: PageMap): PageMap => ({ ...map, pages: map.pages.map((p) => (p.path === NEW.path ? { ...p, day: "2026-02-30" } : p)) });
    expect(await g.run({ write: (o) => g.deps.write!({ ...o, change: (m) => bad(o.change(m)) }) })).toEqual({
      outcome: "failed",
      reason: `writing ${PAGE_MAP_FILE} failed: the new map would not be read again`,
    });
    expect(await g.read()).toBe(before);
    expect(readdirSync(g.root).sort()).toEqual([PAGE_MAP_FILE, "sources"]);
    expect(g.commits).toEqual([]);
  });
});

describe("nothing is written", () => {
  const links: [string, string[]][] = [[NEW.path, ["sources/bread-01.md"]]];

  test("the model gives null for every page, or for more than 20 old ones", async () => {
    for (const embed of [async () => null, async (t: string) => (/03b|trees 0[1-3]/.test(t) ? gardenVector(t) : null), async (t: string) => (t.includes("03b") ? gardenVector(t) : null)]) {
      const g = await garden();
      const before = await g.read();
      expect(await g.run({ embed, index: async () => indexOf(g.w.pages, links) })).toEqual({ outcome: "failed", reason: "the embedding model gave no vectors" });
      expect(await g.read()).toBe(before);
      expect(g.commits).toEqual([]);
    }
  });

  test("a dead model is asked 21 times, not once for each new page, also when a new page cannot be read", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...NEW, path: `sources/trees-new-${i}.md`, title: `new ${i}` }));
    const g = await garden([...pagesOf(gardenMap()), ...many]);
    let asked = 0;
    const failed = { outcome: "failed", reason: "the embedding model gave no vectors" } as const;
    expect(await g.run({ embed: async () => (asked++, null) })).toEqual(failed);
    expect(asked).toBe(21);
    const h = await garden();
    const before = await h.read();
    expect(await h.run({ embed: async () => null, readText: async (abs) => (abs.includes("03b") ? null : "text") })).toEqual(failed);
    expect(await h.read()).toBe(before);
  });

  test("old page files that cannot be read are not put on the model", async () => {
    for (const [isBad, reason] of [
      [(abs: string) => !abs.includes("03b"), "no page with a place could be read"],
      [(abs: string) => /bread|trees-0[1-9]\./.test(abs), "21 pages with a place could not be read"],
    ] as const) {
      const g = await garden();
      const before = await g.read();
      expect(await g.run({ readText: async (abs) => (isBad(abs) ? null : `# ${path.basename(abs)}`) })).toEqual({ outcome: "failed", reason });
      expect(await g.read()).toBe(before);
    }
    // Both at once: each is named.
    const g = await garden();
    const embed = async (t: string) => (t.startsWith("bread") ? null : gardenVector(t));
    expect(await g.run({ embed, readText: async (abs) => (/trees-0[1-9]\./.test(abs) ? null : "text") })).toEqual({ outcome: "failed", reason: "the embedding model gave no vectors, and 9 pages with a place could not be read" });
  });

  test("null for one new page: the others are placed and it waits; null for one old page is no hindrance", async () => {
    await listen();
    const other = { ...NEW, path: "sources/bread-05b.md", title: "bread 05b" };
    const g = await garden([...pagesOf(gardenMap()), NEW, other]);
    const embed = async (t: string) => (t.includes("03b") || t.startsWith("trees 09") ? null : gardenVector(t));
    expect(await g.run({ embed, index: async () => indexOf(g.w.pages, links) })).toMatchObject({ outcome: "ok", placed: 1, noVector: 1 });
    const paths = parsePageMap(await g.read())!.pages.map((p) => p.path);
    expect(paths).toContain(other.path);
    expect(paths).not.toContain(NEW.path);
    expect(said("got no vector")).toHaveLength(1);
  });

  test("a vector with a number that is none counts as no vector, for new pages and old", async () => {
    for (const bad of [NaN, Infinity]) {
      const broken = (is: RegExp) => async (t: string) => (is.test(t) ? [bad, 0, 0, 0] : gardenVector(t));
      const g = await garden([...pagesOf(gardenMap()), NEW, { ...NEW, path: "sources/bread-05b.md", title: "bread 05b" }]);
      expect(await g.run({ embed: broken(/03b/) })).toMatchObject({ outcome: "ok", placed: 1, noVector: 1, vectors: 25 });
      const h = await garden();
      expect(await h.run({ embed: broken(/^trees 09/) })).toMatchObject({ outcome: "ok", placed: 1, vectors: 24 });
      const k = await garden();
      const before = await k.read();
      expect(await k.run({ embed: broken(/./) })).toEqual({ outcome: "failed", reason: "the embedding model gave no vectors" });
      expect(await k.read()).toBe(before);
    }
  });

  test("a stop while the file is read inside the lock: nothing is written, and no temporary file is left", async () => {
    const g = await garden();
    const before = await g.read();
    const ac = new AbortController();
    const readFile = async (abs: string) => (ac.abort(), readFileState(abs));
    await g.run({ write: (o) => g.deps.write!({ ...o, readFile }) }, ac.signal);
    expect(await g.read()).toBe(before);
    expect(readdirSync(g.root).filter(isWikiWriteArtifact)).toEqual([]);
    expect(g.commits).toEqual([]);
  });

  test("the file does not parse, cannot be read or is missing: it stays as it was, also when that happens during the run", async () => {
    for (const text of ["{", "{}", serializePageMap(gardenMap()).replace('"version": 1', '"version": 2')]) {
      const g = await garden();
      await writeFile(g.file, text);
      expect(await g.run()).toMatchObject({ outcome: "failed" });
      expect(await g.read()).toBe(text);
      const late = await garden();
      expect(await late.run({ embed: async (t) => (await writeFile(late.file, text), gardenVector(t)) })).toMatchObject({ outcome: "failed" });
      expect(await late.read()).toBe(text);
    }
    const g = await garden();
    const before = await g.read();
    expect(await g.run({ readStored: async () => ({ kind: "error", reason: "EACCES" }) as never })).toMatchObject({ outcome: "failed" });
    expect(await g.run({ write: (opts) => g.deps.write!({ ...opts, readFile: async () => ({ kind: "error", reason: "EACCES" }) as never }) })).toMatchObject({ outcome: "failed" });
    expect(await g.read()).toBe(before);
    await Bun.file(g.file).delete();
    expect(await g.run()).toEqual({ outcome: "failed", reason: `there is no ${PAGE_MAP_FILE}` });
    expect(existsSync(g.file)).toBe(false);
    const late = await garden();
    expect(await late.run({ embed: async (t) => (await Bun.file(late.file).delete().catch(() => {}), gardenVector(t)) })).toMatchObject({ outcome: "failed" });
    expect(existsSync(late.file)).toBe(false);
    expect([...g.commits, ...late.commits]).toEqual([]);
  });

  test("the writer itself refuses a file that is there and does not read, whatever the change wants", async () => {
    const g = await garden();
    let asked = 0;
    const write = (over: object) => writePageMapFile({ wikiDir: g.root, commitMessage: "m", isReadonly: () => false, isReadonlyRoot: () => false, commit: null, change: () => (asked++, gardenMap()), ...over });
    await writeFile(g.file, "{");
    expect(await write({})).toMatchObject({ outcome: "error" });
    expect(await write({ readFile: async () => ({ kind: "error", reason: "EACCES" }) })).toMatchObject({ outcome: "error" });
    expect(asked).toBe(0);
    expect(await g.read()).toBe("{");
  });

  test("a read-only wiki, a read-only instance and a wiki with no index", async () => {
    const g = await garden();
    const before = await g.read();
    const refused = (over: object) => g.run({ write: (o) => writePageMapFile({ ...o, isReadonly: () => false, isReadonlyRoot: () => false, commit: null, ...over }) });
    expect(await refused({ isReadonlyRoot: () => true })).toMatchObject({ outcome: "failed" });
    expect(await refused({ isReadonly: () => true })).toMatchObject({ outcome: "failed" });
    expect(await g.run({ index: async () => null })).toMatchObject({ outcome: "failed" });
    expect(await g.read()).toBe(before);
  });

  test("a stop halfway through the vectors, and one right before the write", async () => {
    for (const stopAt of [1, 10, 25]) {
      const g = await garden();
      const before = await g.read();
      const ac = new AbortController();
      let n = 0;
      expect(await g.run({ embed: async (t) => (++n === stopAt && ac.abort(), gardenVector(t)) }, ac.signal)).toEqual({ outcome: "aborted" });
      expect(n).toBe(stopAt);
      expect(await g.read()).toBe(before);
      expect(g.commits).toEqual([]);
      expect(readdirSync(g.root).filter(isWikiWriteArtifact)).toEqual([]);
    }
  });

  test("the temporary file has the page map's own name, and a sweep of the wiki skips it", () => {
    expect(tmpPrefixOf(PAGE_MAP_FILE)).toBe(`${PAGE_MAP_FILE}.`);
    expect(isWikiWriteArtifact(`${tmpPrefixOf(PAGE_MAP_FILE)}1.x.tmp`)).toBe(true);
  });

  test("a write that fails leaves the old file and no temporary one", async () => {
    const g = await garden();
    const before = await g.read();
    expect(await g.run({ write: (o) => g.deps.write!({ ...o, writeFile: async () => Promise.reject(new Error("full")) }) })).toMatchObject({ outcome: "failed" });
    expect(await g.read()).toBe(before);
  });
});

/** The loop on a clock of its own; `real` waits for work that reads files. */
function clock(root: string, pageMaps: WorkMapLoopDeps["pageMaps"], run: WorkMapLoopDeps["run"] = async () => ({ outcome: "ok", map: {} as never, written: true }), start = MORNING) {
  let now = start;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let id = 0;
  const maps: number[] = [];
  const deps: WorkMapLoopDeps = {
    now: () => now,
    setTimer: (fn, ms) => (timers.push({ at: now + ms, fn, id: ++id }), id),
    clearTimer: (h) => void (timers = timers.filter((t) => t.id !== h)),
    awakeFor: () => Infinity,
    readText: async () => null,
    readState: async () => null,
    run: (wiki, signal) => (maps.push(now), run(wiki, signal)),
    registry: () => [{ name: "garden", root, source: "bot" } as never, { name: "locked", root: "/w/locked", source: "bot" } as never, { name: "bare", root: "/w/bare", source: "bot" } as never],
    isReadonly: () => false,
    isReadonlyRoot: (r) => r === "/w/locked",
    pageMaps,
  };
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const t = timers.sort((a, b) => a.at - b.at)[0];
      if (!t || t.at > until) break;
      timers.shift();
      now = t.at;
      t.fn();
      await Bun.sleep(0);
    }
    now = until;
  };
  return { deps, maps, advance, now: () => now };
}
const config = { schedulerEnabled: true, workMapWikis: ["garden"], workMapHour: 5, profile: "default" as const, pageMapWikis: ["garden"] };
const until = async (is: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 400 && !(await is()); i++) await Bun.sleep(5);
};
const OK: PageMapResult = { outcome: "ok", placed: 0, noVector: 0, vectors: 0, goneToday: 0, held: false, written: false };

describe("in the loop", () => {
  test("the theme map fails, or throws, with no stories set: the page is placed", async () => {
    for (const themeMap of [async () => ({ outcome: "failed", reason: "x" }) as const, async () => Promise.reject(new Error("boom"))]) {
      const g = await garden();
      const h = clock(g.root, { wikis: ["Garden"], run: (_w, signal) => g.run({}, signal) }, themeMap);
      startWorkMapLoop(config, { deps: h.deps });
      await h.advance(WORK_MAP_TICK_MS);
      await until(async () => (await g.read()).includes(NEW.path));
      expect(h.maps).toHaveLength(1);
      expect(parsePageMap(await g.read())!.pages).toHaveLength(25);
      await stopWorkMapLoop(1_000);
    }
  });

  test("the placing throws: the theme map runs as before; three failures and no more that day", async () => {
    await listen();
    let tries = 0;
    const h = clock("/w/garden", { wikis: ["garden"], run: async () => (tries++, Promise.reject(new Error("no model"))) });
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(12 * HOUR);
    expect(tries).toBe(PAGE_MAP_TRIES_PER_DAY);
    expect(said("nothing was placed: no model")).toHaveLength(3);
    expect(h.maps).toHaveLength(12);
    // The next day, but not before its hour.
    await h.advance(9 * HOUR);
    expect(tries).toBe(PAGE_MAP_TRIES_PER_DAY);
    await h.advance(3 * HOUR);
    expect(tries).toBeGreaterThan(PAGE_MAP_TRIES_PER_DAY);
  });

  test("a placing that never ends is given up after its bound, said, and tried again at the next checks, three times that day", async () => {
    await listen();
    const signals: AbortSignal[] = [];
    let bare = 0;
    const h = clock("/w/garden", { wikis: ["garden", "bare"], run: (wiki, signal) => (wiki === "bare" ? (bare++, Promise.resolve(OK)) : (signals.push(signal), new Promise(() => {}))) });
    startWorkMapLoop({ ...config, workMapWikis: ["garden", "bare"] }, { deps: h.deps });
    const gaveUp = () => said("Page map of garden: nothing was placed: it was given up after 15 minutes");
    await h.advance(WORK_MAP_TICK_MS + PAGE_MAP_BOUND_MS - 1);
    expect([gaveUp().length, signals.map((s) => s.aborted), bare]).toEqual([0, [false], 0]);
    await h.advance(1);
    expect([gaveUp().length, signals.map((s) => s.aborted), bare]).toEqual([1, [true], 1]);
    await h.advance(12 * HOUR);
    expect(signals).toHaveLength(PAGE_MAP_TRIES_PER_DAY);
    expect(gaveUp()).toHaveLength(PAGE_MAP_TRIES_PER_DAY);
    expect(h.maps).toHaveLength(26);
    await stopWorkMapLoop(10);
    // A stop ends the wait: nothing is said about it afterwards.
    records = [];
    const stopped = clock("/w/garden", { wikis: ["garden"], run: () => new Promise(() => {}) });
    startWorkMapLoop(config, { deps: stopped.deps });
    await stopped.advance(WORK_MAP_TICK_MS);
    await stopWorkMapLoop(10);
    await stopped.advance(PAGE_MAP_BOUND_MS);
    expect(gaveUp()).toEqual([]);
  });

  test("a run that was given up and wakes later writes nothing, at the model or inside the lock", async () => {
    for (const where of ["model", "lock"]) {
      const g = await garden();
      const before = await g.read();
      let wake = () => {};
      let asleep = false;
      const sleep = () => new Promise<void>((r) => ((asleep = true), (wake = r)));
      let done: Promise<PageMapResult> | null = null;
      const over: Partial<PageMapDeps> =
        where === "model"
          ? { embed: async (t) => (t.includes("03b") && (await sleep()), gardenVector(t)) }
          : { write: (o) => g.deps.write!({ ...o, readFile: async (abs) => (await sleep(), readFileState(abs)) }) };
      const h = clock(g.root, { wikis: ["garden"], run: (_w, signal) => (done ??= g.run(over, signal)) });
      startWorkMapLoop(config, { deps: h.deps });
      await h.advance(WORK_MAP_TICK_MS);
      await until(() => asleep);
      await h.advance(PAGE_MAP_BOUND_MS);
      wake();
      await done;
      expect(await g.read()).toBe(before);
      expect(g.commits).toEqual([]);
      await stopWorkMapLoop(1_000);
    }
  });

  test("once a day when it went well, after a failure at the next hourly check, and never for a wiki it does not name", async () => {
    const at: number[] = [];
    const outcomes: PageMapResult[] = [{ outcome: "failed", reason: "locked" }];
    // 03:59 in Oslo.
    const h = clock("/w/garden", { wikis: ["garden"], run: async () => (at.push(h.now()), outcomes.shift() ?? OK) }, undefined, MORNING - 3 * HOUR - 60_000);
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(20 * HOUR);
    expect(at).toEqual([MORNING - 2 * HOUR, MORNING - HOUR]);
    await h.advance(24 * HOUR);
    expect(at).toHaveLength(3);
    await stopWorkMapLoop(10);
    const other = clock("/w/garden", { wikis: ["bare"], run: async () => (at.push(0), OK) });
    startWorkMapLoop(config, { deps: other.deps });
    await other.advance(3 * HOUR);
    expect(at).toHaveLength(3);
  });

  test("the wikis are those of WIKI_PAGE_MAPS", () => {
    const real = realLoopDeps({ ...config, pageMapWikis: ["garden"], themeStoryWikis: ["stories"], workMapWikis: ["work"] } as unknown as Config);
    expect(real.pageMaps!.wikis).toEqual(["garden"]);
  });

  test("what the loop runs for a wiki is the placing", async () => {
    // Every page is gone, so the real model is not asked.
    const g = await garden();
    __setWikiRegistryForTest([{ name: "garden", root: g.root, source: "extra" }]);
    const { run } = realLoopDeps({ ...config, themeStoryWikis: [] } as unknown as Config).pageMaps!;
    expect(await run("garden", new AbortController().signal)).toMatchObject({ outcome: "ok", held: true, goneToday: 24, written: true });
    expect(parsePageMap(await g.read())!.pages.every((p) => p.gone)).toBe(true);
    expect(await run("nobody", new AbortController().signal)).toMatchObject({ outcome: "failed" });
  });

  test("while the theme map hangs, the placing is started and tried again", async () => {
    const at: number[] = [];
    const h = clock("/w/garden", { wikis: ["garden"], run: async () => (at.push(h.now() - MORNING), { outcome: "failed", reason: "x" }) }, () => new Promise(() => {}));
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(HOUR + WORK_MAP_TICK_MS);
    expect(h.maps).toHaveLength(1);
    expect(at).toEqual([WORK_MAP_TICK_MS, HOUR + WORK_MAP_TICK_MS]);
  });

  test("not before the machine has been awake for two minutes, at the start and after a sleep", async () => {
    const at: number[] = [];
    let woke = MORNING;
    const h = clock("/w/garden", { wikis: ["garden"], run: async () => (at.push(h.now() - woke), { outcome: "failed", reason: "x" }) });
    h.deps.awakeFor = () => h.now() - woke;
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(HOUR);
    expect(at).toEqual([2 * 60_000]);
    woke = h.now() + 90_000;
    await h.advance(10 * 60_000);
    expect(at).toEqual([2 * 60_000, 150_000]);
  });

  test("a run that ends after midnight counts for the day it began: the next morning has its own", async () => {
    const at: number[] = [];
    let end = () => {};
    // The first check is at 23:55 in Oslo.
    const start = Date.parse("2026-06-01T21:54:00Z");
    const h = clock("/w/garden", { wikis: ["garden"], run: () => (at.push(h.now() - start) > 1 ? Promise.resolve(OK) : new Promise((r) => (end = () => r(OK)))) }, undefined, start);
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(11 * 60_000);
    end();
    await h.advance(8 * HOUR);
    expect(at).toEqual([WORK_MAP_TICK_MS, 6 * HOUR + WORK_MAP_TICK_MS]);
  });

  test("the first of two wikis is done for the day: the second still gets its next try", async () => {
    const ran: string[] = [];
    const h = clock("/w/garden", { wikis: ["garden", "bare"], run: async (wiki) => (ran.push(wiki), wiki === "bare" ? { outcome: "failed", reason: "x" } : OK) });
    startWorkMapLoop({ ...config, workMapWikis: ["garden", "bare"] }, { deps: h.deps });
    await h.advance(HOUR + WORK_MAP_TICK_MS);
    expect(ran).toEqual(["garden", "bare", "bare"]);
  });

  test("the stop waits for a write that has begun, and nothing is written after it", async () => {
    const g = await garden();
    let inside = false;
    const slow = (o: Parameters<typeof writePageMapFile>[0]) =>
      g.deps.write!({
        ...o,
        writeFile: async (abs, content) => {
          inside = true;
          await Bun.sleep(50);
          await writeFile(abs, content);
        },
      });
    const h = clock(g.root, { wikis: ["garden"], run: (_w, signal) => g.run({ write: slow }, signal) });
    startWorkMapLoop(config, { deps: h.deps });
    await h.advance(WORK_MAP_TICK_MS);
    await until(() => inside);
    await stopWorkMapLoop(5_000);
    expect(parsePageMap(await g.read())!.pages).toHaveLength(25);
    expect(g.commits).toEqual([]);

    const early = await garden();
    const before = await early.read();
    let asked = 0;
    const e = clock(early.root, { wikis: ["garden"], run: (_w, signal) => early.run({ embed: async (t) => (asked++, await Bun.sleep(1), gardenVector(t)) }, signal) });
    startWorkMapLoop(config, { deps: e.deps });
    await e.advance(WORK_MAP_TICK_MS);
    await until(() => asked > 3);
    await stopWorkMapLoop(5_000);
    const then = asked;
    expect(then).toBeLessThan(25);
    await Bun.sleep(30);
    expect(asked).toBe(then);
    expect(await early.read()).toBe(before);
  });
});

test("the boot warning: one line for each wiki that can never get its pages placed, with the reason", async () => {
  await listen();
  const g = await garden();
  const { deps } = clock(g.root, undefined);
  const boot = async (over: object) => {
    records = [];
    startWorkMapLoop({ ...config, ...over }, { deps });
    await Bun.sleep(20);
    await stopWorkMapLoop(10);
    return said("WIKI_PAGE_MAPS");
  };
  expect(await boot({})).toEqual([]);
  expect(await boot({ pageMapWikis: [], schedulerEnabled: false })).toEqual([]);
  const cases: [object, string][] = [
    [{ workMapWikis: [] }, "loop is off (WORK_MAP_WIKIS is not set)"],
    [{ schedulerEnabled: false }, "loop is off (SCHEDULER_ENABLED is off)"],
    [{ profile: "nais" }, "loop is off (the profile is nais)"],
    [{ workMapWikis: ["bare"] }, "WORK_MAP_WIKIS does not list"],
    [{ pageMapWikis: ["nobody", "Nobody"] }, "is not a registered wiki"],
    [{ workMapWikis: ["locked"], pageMapWikis: ["locked"] }, "is read-only"],
    [{ workMapWikis: ["bare"], pageMapWikis: ["bare"] }, `has no ${PAGE_MAP_FILE}`],
  ];
  for (const [over, reason] of cases) {
    const lines = await boot(over);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(reason);
  }
  for (const text of ["{", serializePageMap(gardenMap()).replace('"day":"2026-05-01"', '"day":"2026-05-01","gone":"2026-99-99"')]) {
    await writeFile(g.file, text);
    expect(await boot({})).toEqual([expect.stringContaining("cannot be read")]);
  }
});
