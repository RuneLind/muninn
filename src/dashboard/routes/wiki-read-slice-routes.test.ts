import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { registerWikiReadRoutes } from "./wiki-routes.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest, __setWikiIndexAnswerConfigForTest } from "../../wiki/store.ts";
import { __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { fixtureThemeMap } from "../../test/theme-map-fixture.ts";
import { __resetWorkMapListingCacheForTest } from "../../wiki/work-map/listing.ts";

/**
 * The wiki READ slice's own rules, at the route level:
 *
 *  - under the slice (`nais`) only a wiki whose root is read-only is served —
 *    a writable registered wiki is unknown to every read route and absent from
 *    the `/wiki` picker; `default` serves both (the control);
 *  - under the slice an HTTP `?refresh=1` is honoured at most once per root per
 *    `WIKI_HTTP_REFRESH_MIN_INTERVAL_MS`; `default` honours every one.
 *
 * The provenance context is injected with the ledger unconfigured and no huginn,
 * so no assertion depends on what listens on this machine.
 */
describe("wiki read slice — routes", () => {
  let ro: string;
  let rw: string;
  let prevExtra: string | undefined;
  let prevDir: string | undefined;
  const PAGE = "---\ntype: concept\n---\n# Widgets\n\nThe device ships 4M units.\n";

  const provenanceCtx = {
    sessionLedger: {
      urlConfigured: false,
      baseUrl: "http://127.0.0.1:1",
      fetchSessions: async () => { throw new Error("no ledger"); },
      fetchMerges: async () => { throw new Error("no ledger"); },
    },
    knowledgeApiUrl: "http://127.0.0.1:1",
    publicUrl: null,
  } as unknown as Parameters<typeof registerWikiReadRoutes>[2];

  function appFor(profile: "default" | "nais"): Hono {
    const app = new Hono();
    app.onError((err, c) => c.json({ error: String(err) }, 500));
    registerWikiReadRoutes(app, { profile, dashboardPort: 3010 } as Config, provenanceCtx);
    return app;
  }

  beforeEach(async () => {
    ro = await testTempDir(path.join(tmpdir(), "wiki-slice-ro-"));
    rw = await testTempDir(path.join(tmpdir(), "wiki-slice-rw-"));
    await Bun.write(path.join(ro, "Widgets.md"), PAGE);
    await Bun.write(path.join(rw, "Widgets.md"), PAGE);
    await Bun.write(path.join(ro, "x.html"), "<p>explainer</p>");
    await Bun.write(path.join(rw, "x.html"), "<p>explainer</p>");
    prevExtra = process.env.WIKI_EXTRA;
    prevDir = process.env.WIKI_DIR;
    // The writable wiki FIRST, so a bare request's default would be it if the
    // slice did not filter the registry.
    process.env.WIKI_EXTRA = `rwwiki=${rw},rowiki=${ro}`;
    delete process.env.WIKI_DIR;
    __setWikiReadonlyForTest(false);
    __setReadonlyWikiRootsForTest([ro]);
    __resetWikiRegistryForTest();
    __resetWikiCacheForTest();
  });

  afterEach(async () => {
    __setReadonlyWikiRootsForTest();
    __setWikiReadonlyForTest();
    if (prevExtra === undefined) delete process.env.WIKI_EXTRA;
    else process.env.WIKI_EXTRA = prevExtra;
    if (prevDir === undefined) delete process.env.WIKI_DIR;
    else process.env.WIKI_DIR = prevDir;
    __resetWikiRegistryForTest();
    __resetWikiCacheForTest();
    await rm(ro, { recursive: true, force: true });
    await rm(rw, { recursive: true, force: true });
  });

  const reads = (wiki: string) => [
    `/api/wiki/page?wiki=${wiki}&name=Widgets`,
    `/api/wiki/page/provenance?wiki=${wiki}&name=Widgets`,
    `/api/wiki/related?wiki=${wiki}&name=Widgets`,
    `/api/wiki/decision-chain?wiki=${wiki}&name=Widgets`,
    `/api/wiki/ref?wiki=${wiki}&name=Widgets&ids=D1`,
    `/api/wiki/html?wiki=${wiki}&relPath=x.html`,
    `/api/wiki/graph?wiki=${wiki}&scope=wiki&level=1&depth=0`,
  ];

  test("nais: a writable wiki is unknown to every read route", async () => {
    const app = appFor("nais");
    const unknown = reads("no-such-wiki");
    for (const [i, url] of reads("rwwiki").entries()) {
      const res = await app.request(url);
      expect(`${url} → ${res.status}`).toBe(`${url} → 404`);
      const says = await res.text();
      expect(says, url).toContain("no wiki configured for that name");
      expect(says, url).toBe(await (await app.request(unknown[i]!)).text());
    }
    const listing = (await (await app.request("/api/wiki/pages?wiki=rwwiki")).json()) as { pages: unknown[]; error?: string };
    expect(listing.pages).toEqual([]);
    expect(listing.error).toBe("no wiki configured for that name");
  });

  describe("what waits on the owner", () => {
    const answers = { wikis: new Set(["rowiki"]), owner: "Kari (A123456)", groups: new Map([["utvikler", new Set(["A123456"])]]) };
    const WAITS = '---\ntitle: Waits\n---\n\n<NextMoves>\n\n<Lane kind="waiting" since="2026-09-30">\n\n- O1\n\n</Lane>\n\n</NextMoves>\n\n<Question id="O1" to="utvikler">\n\nWhich?\n\n</Question>\n';

    const appWithAnswers = (profile: "default" | "nais") => {
      const app = new Hono();
      registerWikiReadRoutes(app, { profile, dashboardPort: 3010, wikiAnswers: answers } as unknown as Config, provenanceCtx);
      return app;
    };

    beforeEach(async () => {
      await Bun.write(path.join(ro, "Waits.md"), WAITS);
      await Bun.write(path.join(ro, "Linker.md"), "---\ntitle: Linker\n---\n\nSee [[Waits]].\n");
      // One commit holds both pages, so Linker's `movedWith` carries a Waits row.
      for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "seed"]]) {
        const proc = Bun.spawn(["git", "-C", ro, "-c", "user.email=f@example.com", "-c", "user.name=f", "-c", "commit.gpgsign=false", ...args], { stdout: "ignore", stderr: "ignore" });
        if ((await proc.exited) !== 0) throw new Error(`git ${args[0]} failed`);
      }
      __setWikiIndexAnswerConfigForTest(answers);
      __resetWikiCacheForTest();
    });
    afterEach(() => __setWikiIndexAnswerConfigForTest(null));

    const movedWithOfLinker = async (app: Hono) => {
      const body = (await (await app.request("/api/wiki/page?wiki=rowiki&name=Linker")).json()) as { movedWith: { relPath: string }[] };
      return body.movedWith.map((m) => m.relPath);
    };

    // Comparing a page's `q-for` line with a count says which group the owner is
    // in, and the slice serves no work map to read one.
    test("nais: no response carries it, on any row shape", async () => {
      const app = appWithAnswers("nais");
      expect(await movedWithOfLinker(app)).toContain("Waits.md");
      for (const url of [
        "/api/wiki/pages?wiki=rowiki",
        "/api/wiki/page?wiki=rowiki&name=Waits",
        "/api/wiki/page?wiki=rowiki&name=Linker",
        "/api/wiki/related?wiki=rowiki&name=Linker",
      ]) {
        const res = await app.request(url);
        const text = await res.text();
        expect(`${url} → ${res.status}`).toBe(`${url} → 200`);
        expect(text, url).toContain("Waits");
        for (const field of ["movesWaiting", "waitingSince", "waitsCounted"]) expect(text.includes(field), `${url} ${field}`).toBe(false);
      }
    });

    test("default: the listing carries it for the card, and no other row does", async () => {
      const app = appWithAnswers("default");
      expect(await movedWithOfLinker(app)).toContain("Waits.md");
      const listing = (await (await app.request("/api/wiki/pages?wiki=rowiki")).json()) as {
        waitsCounted: boolean;
        pages: { relPath: string; movesWaiting?: number; waitingSince?: string }[];
      };
      expect(listing.waitsCounted).toBe(true);
      const row = listing.pages.find((p) => p.relPath === "Waits.md")!;
      expect(row.movesWaiting).toBe(1);
      expect(row.waitingSince).toBe("2026-09-30");
      for (const url of ["/api/wiki/page?wiki=rowiki&name=Waits", "/api/wiki/page?wiki=rowiki&name=Linker"]) {
        const text = await (await app.request(url)).text();
        expect(text.includes("movesWaiting"), url).toBe(false);
      }
    });
  });

  test("nais: the read-only wiki is served, and a bare listing defaults to it", async () => {
    const app = appFor("nais");
    expect((await app.request("/api/wiki/page?wiki=rowiki&name=Widgets")).status).toBe(200);
    expect((await app.request("/api/wiki/html?wiki=rowiki&relPath=x.html")).status).toBe(200);
    expect((await app.request("/api/wiki/related?wiki=rowiki&name=Widgets")).status).toBe(200);
    expect((await app.request("/api/wiki/decision-chain?wiki=rowiki&name=Widgets")).status).toBe(200);
    expect((await app.request("/api/wiki/ref?wiki=rowiki&name=Widgets&ids=D1")).status).toBe(200);
    const bare = (await (await app.request("/api/wiki/pages")).json()) as { pages: { relPath: string }[] };
    expect(bare.pages.map((p) => p.relPath).sort()).toEqual(["Widgets.md", "x.html"]);
  });

  test("nais: the /wiki picker lists only the read-only wiki", async () => {
    const html = await (await appFor("nais").request("/wiki")).text();
    expect(html).toContain("rowiki");
    expect(html).not.toContain("rwwiki");
  });

  test("nais: no registered read-only wiki ⇒ nothing is served, not the store's fallback root", async () => {
    __setReadonlyWikiRootsForTest([]);
    const app = appFor("nais");
    const bare = (await (await app.request("/api/wiki/pages")).json()) as { pages: unknown[]; error?: string };
    expect(bare.pages).toEqual([]);
    expect(bare.error).toBe("no wiki configured for that name");
  });

  describe("the WIKI_DIR override under the slice", () => {
    // Only the writable wiki is registered, so the registry offers no default:
    // what a bare request serves is decided by the override alone.
    beforeEach(() => {
      process.env.WIKI_EXTRA = `rwwiki=${rw}`;
      __resetWikiRegistryForTest();
    });

    test("nais: a WRITABLE WIKI_DIR is not served", async () => {
      process.env.WIKI_DIR = rw;
      const bare = (await (await appFor("nais").request("/api/wiki/pages")).json()) as { pages: unknown[]; error?: string };
      expect(bare.pages).toEqual([]);
      expect(bare.error).toBe("no wiki configured for that name");
      expect((await appFor("nais").request("/api/wiki/page?name=Widgets")).status).toBe(404);
    });

    test("nais: a read-only WIKI_DIR is served", async () => {
      process.env.WIKI_DIR = ro;
      const bare = (await (await appFor("nais").request("/api/wiki/pages")).json()) as { pages: { relPath: string }[] };
      expect(bare.pages.map((p) => p.relPath).sort()).toEqual(["Widgets.md", "x.html"]);
      expect((await appFor("nais").request("/api/wiki/page?name=Widgets")).status).toBe(200);
    });
  });

  test("areasWiki: the full listing carries it from the reader config, the read slice's listing never does", async () => {
    await Bun.write(path.join(ro, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "areas" } }));
    __resetWikiCacheForTest();
    const full = (await (await appFor("default").request("/api/wiki/pages?wiki=rowiki")).json()) as Record<string, unknown>;
    expect(full.areasWiki).toBe(true);
    __resetWikiCacheForTest();
    const slice = (await (await appFor("nais").request("/api/wiki/pages?wiki=rowiki")).json()) as Record<string, unknown>;
    expect((slice.pages as unknown[]).length).toBeGreaterThan(0);
    expect("areasWiki" in slice).toBe(false);
  });

  test("the areas page line (P5): the full page route carries it, the read slice's never does", async () => {
    await Bun.write(path.join(ro, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "areas" } }));
    await Bun.write(
      path.join(ro, ".work-map.json"),
      JSON.stringify({
        version: 1, kind: "areas", runAtMs: 2, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "w", runAtMs: 1 }, snapshotAt: null,
        areas: [], wholeWiki: [], pageJira: { "Widgets.md": [{ key: "DEMO-1", summary: "Task", status: "Open" }] }, warnings: [],
      }),
    );
    __resetWikiCacheForTest();
    const full = (await (await appFor("default").request("/api/wiki/page?wiki=rowiki&relPath=Widgets.md")).json()) as Record<string, unknown>;
    expect((full.areas as { issues: unknown[] }).issues).toHaveLength(1);
    __resetWikiCacheForTest();
    const slice = (await (await appFor("nais").request("/api/wiki/page?wiki=rowiki&relPath=Widgets.md")).json()) as Record<string, unknown>;
    expect(typeof slice.html).toBe("string");
    expect("areas" in slice).toBe(false);
  });

  describe("the areas map on the read slice (P6a)", () => {
    const OWNER = "Ada Tester (T000001)";
    // A marker string in each map, so a response that served one shows it.
    const AREAS = {
      version: 1, kind: "areas", runAtMs: 1_800_000_000_000, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "w", runAtMs: 1_799_990_000_000 }, snapshotAt: null,
      areas: [{ id: "alpha", name: "AREAS-MARKER", pages: ["Widgets.md"], efforts: [], epics: [], issues: [], people: [], log: [] }],
      wholeWiki: [], pageJira: {}, warnings: [],
    };
    const WORK = {
      version: 1, wiki: "rowiki", runAtMs: 1_800_000_000_001, model: "m",
      coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 14, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
      summary: "WORK-MARKER", needsYou: [], themes: [], efforts: [], retired: [], loose: [],
    };
    const THEMES = fixtureThemeMap({ summary: "THEMES-MARKER" });

    const appWithOwner = (profile: "default" | "nais") => {
      const app = new Hono();
      registerWikiReadRoutes(app, { profile, dashboardPort: 3010, wikiAnswers: { wikis: new Set(), owner: OWNER } } as unknown as Config, provenanceCtx);
      return app;
    };
    const putMap = async (root: string, map: unknown) => {
      await Bun.write(path.join(root, ".work-map.json"), JSON.stringify(map));
      __resetWorkMapListingCacheForTest();
      __resetWikiCacheForTest();
    };
    afterEach(() => __resetWorkMapListingCacheForTest());

    test("nais: GET /api/wiki/areas serves an areas map by its own kind, with no .wiki-reader.json, and without «Without me»", async () => {
      await putMap(ro, AREAS);
      const res = await appWithOwner("nais").request("/api/wiki/areas?wiki=rowiki");
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["jiraBrowseUrl", "map"]);
      expect((body.map as { areas: { name: string }[] }).areas.map((a) => a.name)).toEqual(["AREAS-MARKER"]);
      expect(body.jiraBrowseUrl).toBeNull();
    });

    test("nais: a work or themes map is never served, and a writable wiki is unknown", async () => {
      const app = appWithOwner("nais");
      for (const [kind, map, marker] of [["work", WORK, "WORK-MARKER"], ["themes", THEMES, "THEMES-MARKER"]] as const) {
        await putMap(ro, map);
        const res = await app.request("/api/wiki/areas?wiki=rowiki");
        const text = await res.text();
        expect(`${kind} → ${res.status}`).toBe(`${kind} → 200`);
        expect(JSON.parse(text), kind).toEqual({ map: null, jiraBrowseUrl: null });
        expect(text.includes(marker), kind).toBe(false);
      }
      await putMap(rw, AREAS);
      const res = await app.request("/api/wiki/areas?wiki=rwwiki");
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("AREAS-MARKER");
    });

    test("nais: the listing marks an areas map (kind from the map, no areasWiki), and never a work or themes map", async () => {
      const app = appWithOwner("nais");
      const listing = async () => (await (await app.request("/api/wiki/pages?wiki=rowiki")).json()) as Record<string, unknown>;
      await putMap(ro, AREAS);
      const areas = await listing();
      expect(areas.workMap).toEqual({ runAt: AREAS.runAtMs, kind: "areas" });
      expect("areasWiki" in areas).toBe(false);
      for (const [kind, map] of [["work", WORK], ["themes", THEMES]] as const) {
        await putMap(ro, map);
        expect(`${kind} → ${JSON.stringify((await listing()).workMap)}`).toBe(`${kind} → undefined`);
      }
    });

    test("default (control): the GET keeps «Without me», and the listing marks every kind as before", async () => {
      const app = appWithOwner("default");
      await putMap(ro, AREAS);
      const body = (await (await app.request("/api/wiki/areas?wiki=rowiki")).json()) as Record<string, unknown>;
      expect(body.withoutMe).toBe("Ada Tester");
      expect(body.map).not.toBeNull();
      const listing = async () => ((await (await app.request("/api/wiki/pages?wiki=rowiki")).json()) as Record<string, unknown>).workMap;
      expect(await listing()).toEqual({ runAt: AREAS.runAtMs, kind: "areas" });
      await putMap(ro, WORK);
      expect(await listing()).toEqual({ runAt: WORK.runAtMs });
      await putMap(ro, THEMES);
      expect(await listing()).toEqual({ runAt: THEMES.runAtMs, kind: "themes" });
    });
  });

  test("the listing says that a wiki has a page map, and not on nais, which has no `/wiki/map`", async () => {
    await Bun.write(path.join(ro, ".page-map.json"), "{}");
    const marked = async (app: Hono) => ((await (await app.request("/api/wiki/pages?wiki=rowiki")).json()) as { pageMap?: true }).pageMap;
    expect([await marked(appFor("default")), await marked(appFor("nais"))]).toEqual([true, undefined]);
  });

  test("default (control): both wikis are served and listed", async () => {
    const app = appFor("default");
    expect((await app.request("/api/wiki/page?wiki=rwwiki&name=Widgets")).status).toBe(200);
    expect((await app.request("/api/wiki/page?wiki=rowiki&name=Widgets")).status).toBe(200);
    const html = await (await app.request("/wiki")).text();
    expect(html).toContain("rwwiki");
    expect(html).toContain("rowiki");
  });

  const relPaths = async (app: Hono, url: string) =>
    ((await (await app.request(url)).json()) as { pages: { relPath: string }[] }).pages.map((p) => p.relPath);

  test("nais: a second ?refresh=1 inside the interval is answered from the cache", async () => {
    const app = appFor("nais");
    await relPaths(app, "/api/wiki/pages?wiki=rowiki&refresh=1");
    await Bun.write(path.join(ro, "New.md"), "# New\n");
    const second = await relPaths(app, "/api/wiki/pages?wiki=rowiki&refresh=1");
    expect(second).not.toContain("New.md");
  });

  test("default (control): every ?refresh=1 rescans", async () => {
    const app = appFor("default");
    await relPaths(app, "/api/wiki/pages?wiki=rowiki&refresh=1");
    await Bun.write(path.join(ro, "New.md"), "# New\n");
    expect(await relPaths(app, "/api/wiki/pages?wiki=rowiki&refresh=1")).toContain("New.md");
  });
});
