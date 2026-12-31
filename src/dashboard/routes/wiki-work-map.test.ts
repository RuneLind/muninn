import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import {
  __setModelWikiRootsForTest,
  __setReadonlyWikiRootsForTest,
  __setWikiReadonlyForTest,
  isReadonlyWikiRoot,
  WIKI_MODEL_ROOT_REASON,
} from "../../wiki/readonly.ts";
import { __resetWorkMapRunsForTest, type WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import type { WorkMapAttempt, WorkMapState } from "../../wiki/work-map/state.ts";
import { fileStateStore } from "../../wiki/work-map/state.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFileState } from "../../wiki/work-map/earlier.ts";
import { applyPreviewFile } from "../../wiki/work-map/write.ts";
import type { PreviewEffort } from "../../wiki/work-map/earlier-preview.ts";
import { FILES, fresh, garden, gets, type Garden } from "../../test/rest-garden.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { fixtureTheme, fixtureThemeMap } from "../../test/theme-map-fixture.ts";
import { loggedOn } from "../../test/logged.ts";
import { getWikiIndex, lastWikiIndex } from "../../wiki/store.ts";
import path from "node:path";
import { registerWikiAreasRoute, registerWikiEffortsRoute, registerWikiWorkMapRoutes, WORK_MAP_REFRESH_COOLDOWN_MS } from "./wiki-work-map.ts";

const NOW = 1_800_000_000_000;

afterEach(() => {
  __setWikiReadonlyForTest();
  __resetWorkMapRunsForTest();
});

function setup(over: Partial<WorkMapRunDeps> = {}, state: WorkMapState | null = null) {
  let modelCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const recorded: WorkMapAttempt[] = [];
  const deps: WorkMapRunDeps = {
    config: { workMapWikis: ["mimir"], workMapModel: "m", schedulerEnabled: true, profile: "default" },
    now: () => NOW,
    registry: () => [{ name: "mimir", root: "/w/mimir", source: "extra" } as never, { name: "other", root: "/w/other", source: "extra" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs: {
      urlConfigured: true,
      ledger: async () => {
        await gate;
        return { ok: false, reason: "cold" };
      },
      sessions: async () => ({ memo: null, timedOut: false }),
      rebuildIndex: async () => null,
    },
    readText: async () => null,
    model: async () => {
      modelCalls++;
      return { text: "{}" };
    },
    state: {
      read: async () => state,
      record: async (_w, a) => {
        recorded.push(a);
        return { wiki: "mimir", attempts: recorded };
      },
    },
    ...over,
  };
  const app = new Hono();
  registerWikiWorkMapRoutes(app, {} as Config, () => deps);
  registerWikiAreasRoute(app, {} as Config, false, () => deps);
  const post = (q: string, json = true) =>
    app.request(`/api/wiki/work-map/refresh?${q}`, { method: "POST", headers: json ? { "content-type": "application/json" } : {}, body: json ? "{}" : "" });
  return { app, post, modelCalls: () => modelCalls, release, recorded };
}

describe("POST /api/wiki/work-map/refresh", () => {
  test("403 with no model call: readonly instance, scheduler off, unlisted wiki, readonly root, nais", async () => {
    const cases: [() => void, Partial<WorkMapRunDeps>, string][] = [
      [() => __setWikiReadonlyForTest(true), {}, "wiki=mimir"],
      [() => {}, { config: { workMapWikis: ["mimir"], workMapModel: "m", schedulerEnabled: false, profile: "default" } }, "wiki=mimir"],
      [() => {}, {}, "wiki=other"],
      [() => {}, { isReadonlyRoot: () => true }, "wiki=mimir"],
      [() => {}, { config: { workMapWikis: ["mimir"], workMapModel: "m", schedulerEnabled: true, profile: "nais" } }, "wiki=mimir"],
    ];
    for (const [arrange, over, q] of cases) {
      arrange();
      const s = setup(over);
      const res = await s.post(q);
      expect(res.status).toBe(403);
      expect(s.modelCalls()).toBe(0);
      expect(s.recorded).toEqual([]);
      __setWikiReadonlyForTest();
    }
  });

  test("a WIKI_MODEL_ROOTS root is still refused, with the model sentence; an unlisted read-only root keeps the old one", async () => {
    __setReadonlyWikiRootsForTest(["/w/mimir"]);
    __setModelWikiRootsForTest(["/w/mimir"]);
    try {
      const s = setup({ isReadonlyRoot: isReadonlyWikiRoot });
      const res = await s.post("wiki=mimir");
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: WIKI_MODEL_ROOT_REASON, readonly: true });
      expect(s.modelCalls()).toBe(0);
      __setModelWikiRootsForTest([]);
      const old = await setup({ isReadonlyRoot: isReadonlyWikiRoot }).post("wiki=mimir");
      expect(old.status).toBe(403);
      expect(((await old.json()) as { error: string }).error).toContain("never sent to a model");
    } finally {
      __setModelWikiRootsForTest();
      __setReadonlyWikiRootsForTest();
    }
  });

  test("415 for a non-JSON POST, 400 without a wiki, 404 for an unknown one", async () => {
    const s = setup();
    expect((await s.post("wiki=mimir", false)).status).toBe(415);
    expect((await s.post("")).status).toBe(400);
    expect((await s.post("wiki=nope")).status).toBe(404);
  });

  test("202 starts a run; a second POST joins it", async () => {
    const s = setup();
    const first = await s.post("wiki=mimir");
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ joined: false, startedAt: NOW });
    const second = await s.post("wiki=mimir");
    expect(await second.json()).toEqual({ joined: true, startedAt: NOW });
    s.release();
  });

  test("429 within 10 minutes of a success unless force=1; the 429 is not an attempt", async () => {
    const recent: WorkMapState = { wiki: "mimir", lastSuccessAt: NOW - 60_000, attempts: [{ at: NOW - 60_000, outcome: "ok" }] };
    const s = setup({}, recent);
    const res = await s.post("wiki=mimir");
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ lastSuccessAt: NOW - 60_000, retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - 60_000 });
    expect(s.recorded).toEqual([]);
    const forced = await s.post("wiki=mimir&force=1");
    expect(forced.status).toBe(202);
    s.release();
  });
});

describe("POST cooldown after a failed run", () => {
  test("429 within 10 minutes of a post-model failure unless force=1; not an attempt", async () => {
    const failed: WorkMapState = { wiki: "mimir", attempts: [{ at: NOW - 120_000, outcome: "failed", error: "zod" }] };
    const s = setup({}, failed);
    const res = await s.post("wiki=mimir");
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ lastFailedAt: NOW - 120_000, retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - 120_000 });
    expect(s.recorded).toEqual([]);
    expect(s.modelCalls()).toBe(0);
    expect((await s.post("wiki=mimir&force=1")).status).toBe(202);
    s.release();
  });

  test("a recent failure behind a newer refusal still cools down", async () => {
    const state: WorkMapState = {
      wiki: "mimir",
      attempts: [
        { at: NOW - 30_000, outcome: "refused", error: "cold" },
        { at: NOW - 120_000, outcome: "failed", error: "zod" },
      ],
    };
    const s = setup({}, state);
    const res = await s.post("wiki=mimir");
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ lastFailedAt: NOW - 120_000 });
    expect(s.modelCalls()).toBe(0);
  });

  test("a failure older than 10 minutes, or a refusal, does not cool down", async () => {
    const cases: WorkMapState[] = [
      { wiki: "mimir", attempts: [{ at: NOW - WORK_MAP_REFRESH_COOLDOWN_MS - 1, outcome: "failed", error: "zod" }] },
      { wiki: "mimir", attempts: [{ at: NOW - 60_000, outcome: "refused", error: "cold" }] },
    ];
    for (const state of cases) {
      const s = setup({}, state);
      expect((await s.post("wiki=mimir")).status).toBe(202);
      s.release();
      __resetWorkMapRunsForTest();
    }
  });
});

describe("POST cooldown with an unwritable state dir", () => {
  test("a success the store could not write still answers 429", async () => {
    const blocker = path.join(testTempDirSync("work-map-state-"), "file");
    writeFileSync(blocker, "x");
    const store = fileStateStore(path.join(blocker, "sub"));
    await expect(store.record("mimir", { at: NOW - 60_000, outcome: "ok" })).rejects.toThrow();
    const s = setup({ state: store });
    const res = await s.post("wiki=mimir");
    expect(res.status).toBe(429);
    expect(s.modelCalls()).toBe(0);
  });
});

describe("GET /api/wiki/work-map", () => {
  test("reads the map and, where organizable, the last attempt", async () => {
    const map = {
      version: 1,
      wiki: "mimir",
      runAtMs: NOW,
      model: "m",
      coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
      summary: "s",
      needsYou: [],
      themes: [],
      efforts: [],
      loose: [],
    };
    const state: WorkMapState = { wiki: "mimir", lastSuccessAt: NOW - 5, attempts: [{ at: NOW, outcome: "refused", error: "cold" }] };
    const s = setup({ readText: async (p) => (p === "/w/mimir/.work-map.json" ? JSON.stringify(map) : null) }, state);
    const body = await (await s.app.request("/api/wiki/work-map?wiki=mimir")).json();
    expect(body).toEqual({ wiki: "mimir", map, organizable: true, lastAttempt: { at: NOW, outcome: "refused", error: "cold" }, lastSuccessAt: NOW - 5 });
  });

  test("a preview beside a placed list: what it would add, worked out on the list and map as they are, with its time; what apply then writes is what was sent", async () => {
    const serve = async (g: Garden) => {
      const s = setup({ readText: async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null), readStored: readFileState, registry: () => [{ name: "mimir", root: g.root, source: "extra" } as never] });
      return (await (await s.app.request("/api/wiki/work-map?wiki=mimir")).json()) as Record<string, unknown> & { earlierPreview?: { efforts: PreviewEffort[] } };
    };
    const ENTRIES = [fresh("moss", ["plans/a.md", "plans/b.md"], { from: [["plans/b.md", "plans/a.md"]] }), gets("shed", ["archive/c.md", "plans/pond.md"])];
    const g = await garden();
    const plain = await serve(g);
    await g.preview(...ENTRIES);
    utimesSync(path.join(g.root, FILES.preview), 1_000, 1_000);
    const { previewAt, earlierPreview, ...rest } = await serve(g);
    // The list and the rest of the answer are what they were without it.
    expect(rest).toEqual(plain);
    expect(previewAt).toBe(1_000_000);
    expect(earlierPreview!.efforts).toEqual([
      { id: "moss", name: "moss name", oneLine: "moss line.", isNew: true, pages: [{ id: "plans/a.md", role: "plan" }, { id: "plans/b.md", role: "plan" }], from: [["plans/b.md", "plans/a.md"]] },
      // pond.md is in an entry: skipped.
      { id: "shed", name: "The shed", oneLine: "shed stands here.", isNew: false, pages: [{ id: "archive/c.md", role: "plan" }], from: [] },
    ]);
    expect((await applyPreviewFile(g.write)).additions!.efforts).toEqual(earlierPreview!.efforts);
    expect(Object.keys(await serve(g)).filter((k) => /preview/i.test(k))).toEqual([]);

    // Broken by an edit: said, with its time, and the list still served.
    g.put(FILES.preview, "{");
    const broken = await serve(g);
    expect(Object.keys(broken).filter((k) => /preview/i.test(k)).sort()).toEqual(["earlierPreviewError", "previewAt"]);
    expect(broken.earlierPreviewError).toContain("is not JSON");
    expect(broken.earlier).toBeDefined();

    // One that cannot be read at all: what is wrong, with no path of this machine.
    rmSync(path.join(g.root, FILES.preview));
    mkdirSync(path.join(g.root, FILES.preview));
    const unread = await serve(g);
    expect(String(unread.earlierPreviewError)).not.toContain(path.dirname(g.root));
    expect(unread.earlierPreviewError).toBe(".work-map-preview.json could not be read (EISDIR)");

    // No mark, or no list to add to: no preview.
    const unreadable = await garden();
    for (const f of [FILES.list, FILES.copy]) unreadable.put(f, "{");
    for (const h of [await garden({ placed: false }), unreadable]) {
      await h.preview(...ENTRIES);
      expect(Object.keys(await serve(h)).filter((k) => /preview/i.test(k))).toEqual(["previewAt"]);
    }
  });

  test("a work map carries the earlier list and its time; a list that cannot be read is earlierError beside the map", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "work-map-route-"));
    const map = { version: 1, wiki: "mimir", runAtMs: NOW, model: "m", coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] }, summary: "s", needsYou: [], themes: [], efforts: [], loose: [] };
    const put = (name: string, text: string) => writeFileSync(path.join(root, name), text);
    const get = async () => {
      const s = setup({ readText: async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null), readStored: readFileState, registry: () => [{ name: "mimir", root, source: "extra" } as never] });
      return (await (await s.app.request("/api/wiki/work-map?wiki=mimir")).json()) as Record<string, unknown>;
    };
    const keys = async () => Object.keys(await get()).filter((k) => k.startsWith("earlier"));
    put(".work-map.json", JSON.stringify(map));
    expect(await keys()).toEqual([]);

    const entries = [{ id: "pond", name: "Pond", state: "quiet", oneLine: "", pages: [{ id: "a.md", role: "plan", source: "map" }] }];
    const list = { version: 1, entries, edges: [{ id: "living", from: [["b.md", "c.md"]] }, { id: "pond", from: [["a.md", "b.md"]] }] };
    put(".work-map-earlier.json", JSON.stringify(list));
    utimesSync(path.join(root, ".work-map-earlier.json"), 1_000, 1_000);
    // Only an entry's own edges travel; the run's memory for living efforts stays home.
    expect(await get()).toMatchObject({ map, earlierAt: 1_000_000, earlier: { version: 1, entries, edges: [list.edges[1]] } });

    // A list with no entry is no list to the reader.
    put(".work-map-earlier.json", JSON.stringify({ ...list, entries: [] }));
    expect(await keys()).toEqual(["earlierAt"]);
    // The mark alone is sent: the rail's shelf goes by it (rail tabs PR 3).
    put(".work-map-earlier.json", JSON.stringify({ ...list, entries: [], placed: "2026-10-01" }));
    expect((await get()).earlier).toMatchObject({ placed: "2026-10-01", entries: [] });

    put(".work-map-earlier.json", "{");
    expect(await get()).toMatchObject({ map, earlierError: expect.stringContaining(".work-map-earlier.json does not parse") });
    put(".work-map-earlier.copy.json", JSON.stringify(list));
    expect(await keys()).toEqual(["earlierAt", "earlier"]);

    // A themes map answers none of it.
    put(".work-map.json", JSON.stringify({ version: 1, kind: "themes", wiki: "mimir", runAtMs: NOW, model: "m", coverage: { activeSources: 0, hubs: 0, driftHubs: 0, placed: 0, digestChars: 0, windowDays: 28, warnings: [] }, summary: "", needsYou: [], themes: [], efforts: [], retired: [], loose: [] }));
    expect((await get()).map).not.toBeNull();
    expect(await keys()).toEqual([]);
  });

  test("serves a themes map whole, never mapError; a themes map with a work shape is mapError", async () => {
    const map = {
      version: 1,
      kind: "themes",
      wiki: "kb",
      runAtMs: NOW,
      model: "m",
      coverage: { activeSources: 2, hubs: 1, driftHubs: 0, placed: 2, digestChars: 10, windowDays: 28, warnings: [] },
      summary: "s",
      needsYou: [{ title: "t", kind: "drift", why: "", action: "", pages: [], hubs: ["concepts/H.md"], count: 21 }],
      themes: [{ name: "AI & tech", efforts: ["t1"] }],
      efforts: [
        {
          id: "t1",
          name: "T",
          oneLine: "",
          state: "rising",
          domain: "ai",
          pages: [{ id: "sources/a.md", role: "source" }],
          hubs: [],
          readFirst: [],
          takeaway: "",
          disagreement: "",
          confidence: 1,
          related: [],
          weekly: [{ week: "2026-W44", start: "2026-10-26", count: 1 }],
          trend: { recent: 1, earlier: 0 },
        },
      ],
      retired: [],
      loose: ["sources/b.md"],
    };
    const s = setup({ readText: async (p) => (p === "/w/mimir/.work-map.json" ? JSON.stringify(map) : null) });
    const body = await (await s.app.request("/api/wiki/work-map?wiki=mimir")).json();
    expect(body.map).toEqual(map);
    expect(body.mapError).toBeUndefined();
    const bad = setup({ readText: async () => JSON.stringify({ ...map, coverage: { sessionsSinceMs: 0 } }) });
    expect((await (await bad.app.request("/api/wiki/work-map?wiki=mimir")).json()).mapError).toContain("could not be read");
  });
});

describe("GET /api/wiki/areas", () => {
  test("an unreadable map file is mapError; no file, or a map of another kind, is a bare map: null", async () => {
    const body = async (text: string | null) =>
      (await (await setup({ readText: async (p) => (p === "/w/mimir/.work-map.json" ? text : null) }).app.request("/api/wiki/areas?wiki=mimir")).json()) as Record<string, unknown>;
    expect(await body(null)).toEqual({ map: null, withoutMe: null, jiraBrowseUrl: null });
    expect(await body(JSON.stringify({ version: 1, kind: "themes" }))).toMatchObject({ map: null, mapError: ".work-map.json could not be read" });
    expect(await body("{ not json")).toEqual({ map: null, withoutMe: null, jiraBrowseUrl: null, mapError: ".work-map.json could not be read" });
    // A readable map of another kind is no areas map, and no error either.
    const work = { version: 1, wiki: "mimir", runAtMs: NOW, model: "m", coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] }, summary: "", needsYou: [], themes: [], efforts: [], retired: [], loose: [] };
    expect(await body(JSON.stringify(work))).toEqual({ map: null, withoutMe: null, jiraBrowseUrl: null });
  });
});

describe("GET /api/wiki/efforts (rail tabs slice 5)", () => {
  const FILE = {
    version: 1, runAtMs: NOW, placed: "2026-01-02",
    efforts: [{ id: "alpha", name: "Alpha", state: "active", pages: [{ id: "plans/a.mdx", role: "plan" }, { id: "plans/b.mdx", role: "report", derivedFrom: "plans/a.mdx" }] }],
    earlier: {
      entries: [{ id: "gamma", name: "Gamma", state: "shipped", parent: "alpha", lastWork: "2025-11-20", pages: [{ id: "archive/g.mdx", role: "plan", source: "map" }] }],
      edges: [],
    },
  };
  const AREAS = {
    version: 1, kind: "areas", runAtMs: 1, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "w", runAtMs: 1 },
    snapshotAt: "2026-01-01T06:00:00Z", areas: [], wholeWiki: [], unplaced: [], pageJira: {}, warnings: [],
  };
  const app = (files: Record<string, string>, readSliceOnly = false, isReadonlyRoot = () => true) => {
    const a = new Hono();
    registerWikiEffortsRoute(a, {} as Config, readSliceOnly, () => ({ ...setupDeps(files), isReadonlyRoot }));
    return a;
  };
  const setupDeps = (files: Record<string, string>): WorkMapRunDeps => ({
    config: { workMapWikis: [], workMapModel: "m", schedulerEnabled: false, profile: "nais" },
    now: () => NOW,
    registry: () => [{ name: "notes", root: "/w/notes", source: "extra" } as never],
    inputs: { urlConfigured: false, ledger: async () => ({ ok: false, reason: "x" }), sessions: async () => ({ memo: null, timedOut: false }), rebuildIndex: async () => null },
    readText: async (p) => files[p] ?? null,
    model: async () => ({ text: "{}" }),
    state: { read: async () => null, record: async () => ({ wiki: "notes", attempts: [] }) },
  });
  const get = async (a: Hono, q = "wiki=notes") => {
    const res = await a.request(`/api/wiki/efforts?${q}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  test("answers in the work-map GET's shape: no prose, no activity, lastWork on the entry, organizable false", async () => {
    const { status, body } = await get(app({ "/w/notes/.efforts.json": JSON.stringify(FILE), "/w/notes/.work-map.json": "{ a work map the slice never reads" }));
    expect(status).toBe(200);
    expect(body.organizable).toBe(false);
    const map = body.map as { runAtMs: number; efforts: Record<string, unknown>[]; needsYou: unknown[]; themes: unknown[]; summary: string };
    expect(map.runAtMs).toBe(NOW);
    expect(map.needsYou).toEqual([]);
    expect(map.themes).toEqual([]);
    expect(map.summary).toBe("");
    expect(map.efforts).toEqual([
      { id: "alpha", name: "Alpha", state: "active", pages: FILE.efforts[0]!.pages, aliases: [], oneLine: "", why: "", confidence: 0, next: "", related: [], daily: [] },
    ]);
    expect(body.earlier).toEqual({ version: 1, placed: "2026-01-02", entries: [{ ...FILE.earlier.entries[0], oneLine: "" }], edges: [] });
  });

  test("no file is map: null; one that does not parse is mapError; an areas map answers map: null", async () => {
    expect((await get(app({}))).body).toEqual({ wiki: "notes", map: null, organizable: false });
    expect((await get(app({ "/w/notes/.efforts.json": JSON.stringify({ ...FILE, version: 2 }) }))).body).toEqual({ wiki: "notes", map: null, mapError: ".efforts.json could not be read", organizable: false });
    expect((await get(app({ "/w/notes/.efforts.json": JSON.stringify(FILE), "/w/notes/.work-map.json": JSON.stringify(AREAS) }))).body).toEqual({ wiki: "notes", map: null, organizable: false });
  });

  test("400 without a wiki, 404 for an unknown one, and on the read slice for a root that is not read-only", async () => {
    const files = { "/w/notes/.efforts.json": JSON.stringify(FILE) };
    expect((await get(app(files), "")).status).toBe(400);
    expect((await get(app(files), "wiki=nope")).status).toBe(404);
    expect((await get(app(files, true, () => false))).status).toBe(404);
    expect((await get(app(files, true, () => true))).status).toBe(200);
  });
});

/** A readable map of a wiki that has efforts and no themes. */
const EFFORTS = { version: 1, wiki: "garden", runAtMs: NOW, model: "m", coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] }, summary: "", needsYou: [], themes: [], efforts: [], retired: [], loose: [] };

describe("GET /api/wiki/theme-facts", () => {
  const VIDEO = "aaaaaaaaaaa";
  const SAID = "Harbour kites need a steady wind more than they need a long tail.";
  /** A wiki whose map holds the theme `kites` and a retired one; one of the pages has a video with slides. */
  function themes(role?: string, map: unknown = fixtureThemeMap({
    efforts: [fixtureTheme("kites", { pages: ["one", "two", "gone"].map((n) => ({ id: `sources/${n}.md`, role: "source" as const })) }), fixtureTheme("calm", { pages: [{ id: "sources/declares.md", role: "source" }] })],
    retired: [{ id: "old", name: "Old", lastActive: NOW, weekly: [], members: [] }],
  })) {
    const root = testTempDirSync(path.join(tmpdir(), "theme-route-"));
    const page = (more: string) => `---\ntitle: T\ntype: source\ncreated: 2026-10-01\n${more}---\n\nText.\n\n<Verdict>\n${SAID}\n</Verdict>\n`;
    mkdirSync(path.join(root, "sources"));
    writeFileSync(path.join(root, "sources/one.md"), page(`url: https://www.youtube.com/watch?v=${VIDEO}\n`));
    writeFileSync(path.join(root, "sources/two.md"), page(""));
    writeFileSync(path.join(root, "sources/declares.md"), page("effort: kites\n"));
    for (const id of ["moves", "fades", "life"]) writeFileSync(path.join(root, `sources/${id}.md`), page(`url: https://www.youtube.com/watch?v=${VIDEO}\n`));
    writeFileSync(path.join(root, ".work-map.json"), JSON.stringify(map));
    const framesRoot = testTempDirSync(path.join(tmpdir(), "theme-route-frames-"));
    mkdirSync(path.join(framesRoot, "youtube", VIDEO), { recursive: true });
    for (const second of [7, 30]) writeFileSync(path.join(framesRoot, "youtube", VIDEO, `${second}.jpg`), "picture");
    // Text on the later of the two only.
    writeFileSync(path.join(framesRoot, "youtube", VIDEO, "text.json"), JSON.stringify({ v: 1, slides: { 30: { bytes: 7, lines: [["A steady wind", 10, 10, 600, 40]] } } }));
    const app = new Hono<{ Variables: { role: string } }>();
    if (role) app.use(async (c, next) => (c.set("role", role), next()));
    const deps = { config: { workMapWikis: [] }, now: () => NOW, registry: () => [{ name: "garden", root, source: "extra" }], readText: (abs: string) => Bun.file(abs).text().catch(() => null) } as unknown as WorkMapRunDeps;
    registerWikiWorkMapRoutes(app as unknown as Hono, { profile: "default" } as Config, () => deps, {
      framesRoot,
      facts: { savedDocs: async () => new Map(), document: async () => ({}) },
    });
    return Object.assign((query: string) => app.request(`/api/wiki/theme-facts?${query}`), { root, map: () => app.request("/api/wiki/work-map?wiki=garden") });
  }

  test("each source the theme has in the wiki, also a page that names the theme itself while the map has it in another, with its video's slides", async () => {
    const res = await themes()("wiki=garden&id=kites");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sources: [
        { relPath: "sources/declares.md", found: SAID, from: "verdict" },
        { relPath: "sources/one.md", found: SAID, from: "verdict", slides: { src: "youtube", id: VIDEO, seconds: [7, 30], best: 30 } },
        { relPath: "sources/two.md", found: SAID, from: "verdict" },
      ],
      standIns: 0,
    });
  });

  test("the slides only for the role whose page shows them", async () => {
    const slides = async (role: string) => ((await (await themes(role)("wiki=garden&id=kites")).json()) as { sources: { slides?: unknown }[] }).sources.filter((s) => s.slides).length;
    expect(await slides("admin")).toBe(1);
    expect(await slides("user")).toBe(0);
  });

  describe("the map's own answer", () => {
    const mapOf = async (role?: string, map?: unknown) => (await (await themes(role, map).map()).json()) as { map: unknown; pictures?: unknown };

    test("has a picture for each theme that has one: only for the role whose page shows slides, and never for a work map", async () => {
      const pictures = { kites: { src: "youtube", id: VIDEO, second: 30 } };
      expect((await mapOf()).pictures).toEqual(pictures);
      expect((await mapOf("admin")).pictures).toEqual(pictures);
      const user = await mapOf("user");
      expect([user.map !== null, "pictures" in user, "pictures" in (await mapOf("admin", EFFORTS))]).toEqual([true, false, false]);
    });

    test("the pictures are picked in the card's order: a theme that moves before a fading one, and life last", async () => {
      const kept = { src: "youtube", id: VIDEO, second: 30 };
      const all = [["life", { domain: "life" }], ["fades", { state: "fading" }], ["moves", {}]] as const;
      // The three share the one video there is.
      const picked = async (left: number) => {
        const efforts = all.slice(0, left).map(([id, over]) => fixtureTheme(id, { pages: [{ id: `sources/${id}.md`, role: "source" }], ...over }));
        return (await mapOf(undefined, fixtureThemeMap({ efforts, retired: [] }))).pictures;
      };
      expect(await picked(3)).toEqual({ moves: kept });
      expect(await picked(2)).toEqual({ fades: kept });
      expect(await picked(1)).toEqual({ life: kept });
    });

    test("the page index is the one that is there, however old", async () => {
      const ask = themes();
      const index = (await getWikiIndex({ root: ask.root }))!;
      index.scannedAt -= 3_600_000;
      expect(((await (await ask.map()).json()) as { pictures: unknown }).pictures).toHaveProperty("kites");
      expect(lastWikiIndex(ask.root) === index).toBe(true);
    });

    test("when the picking fails the map comes without pictures, with one warning", async () => {
      const ask = themes();
      const index = (await getWikiIndex({ root: ask.root }))!;
      Object.defineProperty(index, "pages", { get: () => { throw new Error("no pages"); } });
      let body: { map: unknown } | undefined;
      const logged = await loggedOn("default", async () => void (body = (await (await ask.map()).json()) as { map: unknown }));
      expect([body!.map !== null, "pictures" in body!]).toEqual([true, false]);
      expect(logged.split("\n").filter((l) => l.includes("could not be picked"))).toEqual(["The pictures for the themes of garden could not be picked: no pages {"]);
    });
  });

  describe("the themes' stories", () => {
    const turn = { id: "t1", day: "2026-10-01", head: "Tails lose", text: "A steady wind won.", sources: ["sources/moves.md"], addedAt: NOW };
    const story = (over: object = {}) => ({ turns: [turn], read: ["sources/one.md"], at: NOW, model: "m", ...over });
    const FILE = { version: 1, stories: { kites: story(), calm: story({ turns: [], none: "All agree." }), sails: story({ left: "2026-10-01" }) } };
    const withStories = (role?: string, text = JSON.stringify(FILE), map?: unknown) => {
      const ask = themes(role, map);
      writeFileSync(path.join(ask.root, ".theme-stories.json"), text);
      return ask;
    };
    type Body = { map: unknown; stories?: unknown; storiesAt?: number };
    const mapOf = async (ask: ReturnType<typeof themes>) => (await (await ask.map()).json()) as Body;

    // With sign-in only an admin reaches the route (`decideZone`); this is what the handler answers when it is asked.
    test("come with the map for each theme in it, the same whether the route is asked as admin or as user: the turns or the reason, when they were written and by whom", async () => {
      for (const role of ["admin", "user"]) {
        const { stories, storiesAt } = await mapOf(withStories(role));
        expect(stories).toEqual({ kites: { turns: [turn], at: NOW, model: "m" }, calm: { turns: [], none: "All agree.", at: NOW, model: "m" } });
        expect(storiesAt).toBeGreaterThan(0);
      }
    });

    test("no file, or another kind of map: no field", async () => {
      for (const ask of [themes(), withStories(undefined, undefined, EFFORTS)]) {
        const body = await mapOf(ask);
        expect([body.map !== null, "stories" in body, "storiesAt" in body]).toEqual([true, false, false]);
      }
    });

    test("a file that cannot be read: the map without them, and one warning for that file", async () => {
      const ask = withStories(undefined, "{ not json");
      let body: Body | undefined;
      const logged = await loggedOn("default", async () => {
        await ask.map();
        body = await mapOf(ask);
        expect((await ask("wiki=garden&id=kites")).status).toBe(200);
      });
      expect([body!.map !== null, "stories" in body!, body!.storiesAt! > 0]).toEqual([true, false, true]);
      expect(logged.split("\n").filter((l) => l.includes("without their stories"))).toEqual(["The themes of garden are shown without their stories: .theme-stories.json could not be read {"]);
    });

    test("the slide of each turn comes with the facts, also from a source outside the theme, and only for the role whose page shows slides", async () => {
      const turnsOf = async (role: string, id = "kites") => ((await (await withStories(role)(`wiki=garden&id=${id}`)).json()) as { turns?: unknown }).turns;
      expect(await turnsOf("admin")).toEqual({ t1: { src: "youtube", id: VIDEO, seconds: [7, 30], best: 30, relPath: "sources/moves.md" } });
      expect(await turnsOf("user")).toBeUndefined();
      expect(await turnsOf("admin", "calm")).toBeUndefined();
    });
  });

  test("400 without a wiki or with an empty id; 404 for an unknown wiki, theme, retired theme or another kind of map", async () => {
    const ask = themes();
    const status = async (query: string) => (await ask(query)).status;
    expect([await status("id=kites"), await status(""), await status("wiki=garden&id=")]).toEqual([400, 400, 400]);
    expect(await status("wiki=nowhere")).toBe(404);
    expect((await themes(undefined, EFFORTS)("wiki=garden")).status).toBe(404);
    expect([await status("wiki=nowhere&id=kites"), await status("wiki=garden&id=sails"), await status("wiki=garden&id=old")]).toEqual([404, 404, 404]);
    expect((await themes(undefined, { version: 1 })("wiki=garden&id=kites")).status).toBe(404);
  });

  test("one log line for an opening with the wiki and the theme, none for the same page asking again", async () => {
    const ask = themes("admin");
    const logged = await loggedOn("default", async () => {
      await ask("wiki=garden&id=kites");
      await ask("wiki=garden&id=kites&again=1");
      await ask("wiki=garden&id=sails");
    });
    const lines = logged.split("\n").filter((l) => l.startsWith("The page of theme"));
    expect(lines).toEqual(["The page of theme kites in garden was opened {"]);
    expect(logged).toContain('wiki: "garden"');
    expect(logged).not.toContain("role");
  });

  test("without an id it answers nothing and logs one line, with the wiki and not the reader; a wiki without themes has no such page", async () => {
    const answers: unknown[] = [];
    const logged = await loggedOn("default", async () => {
      for (const role of ["admin", "user"]) answers.push(await (await themes(role)("wiki=garden")).json());
      answers.push((await themes("admin", EFFORTS)("wiki=garden")).status);
    });
    expect(answers).toEqual([{}, {}, 404]);
    expect(logged.split("\n").filter((l) => l.includes("opened"))).toEqual(Array(2).fill("The start page of the themes wiki garden was opened {"));
    expect(logged).not.toContain("role");
  });
});
