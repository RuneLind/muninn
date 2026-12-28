/** Who sees the notes that wait for `fag`, on the page and on the route: four people, on an invented wiki. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { __setAuthPolicyForTest } from "../../auth/policy.ts";
import type { Config } from "../../config.ts";
import { LIBRARY_FOLDERS, LIBRARY_PAGES } from "../../test/start-wiki.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { __forgetOpenNotesForTest } from "../../wiki/open-notes.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetStartSearchForTest } from "../../wiki/start-search-service.ts";
import { __resetWikiCacheForTest, getWikiIndex, lastWikiIndex } from "../../wiki/store.ts";
import { createDashboardRoutes } from "../routes.ts";

const KEYS = ["WIKI_EXTRA", "WIKI_DIR", "WIKI_READONLY_ROOTS", "MUNINN_BOTS_DIR"] as const;
let before: (string | undefined)[] = [];
let base = "";
const START = { wiki: "library", folders: LIBRARY_FOLDERS, heading: "What do you want to know?", openNote: "Not settled" };
const setBot = async (startPage: unknown) => {
  await mkdir(path.join(base, "bots/ola"), { recursive: true });
  await writeFile(path.join(base, "bots/ola/CLAUDE.md"), "You are kind.");
  await writeFile(path.join(base, "bots/ola/config.json"), JSON.stringify({ startPage }));
};

beforeEach(async () => {
  before = KEYS.map((k) => process.env[k]);
  base = await realpath(await testTempDir(path.join(tmpdir(), "muninn-start-side-")));
  for (const wiki of ["library", "harbour"]) {
    for (const [rel, raw] of Object.entries(LIBRARY_PAGES)) {
      await mkdir(path.dirname(path.join(base, wiki, rel)), { recursive: true });
      await writeFile(path.join(base, wiki, rel), raw);
    }
  }
  // Outside the folders the box searches: the notes are looked for in the whole wiki.
  await writeFile(path.join(base, "library/notes/Shelf.md"), "# Shelf\n\n> [!warning] Shelf time — not settled\n> Seven days or ten.\n");
  await setBot(START);
  delete process.env.WIKI_DIR;
  process.env.MUNINN_BOTS_DIR = path.join(base, "bots");
  process.env.WIKI_EXTRA = `harbour=${base}/harbour,library=${base}/library`;
  process.env.WIKI_READONLY_ROOTS = `${base}/library,${base}/harbour`;
  __setReadonlyWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  __forgetOpenNotesForTest();
});
afterEach(async () => {
  __setAuthPolicyForTest(null);
  await __resetStartSearchForTest();
  KEYS.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  __setReadonlyWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  await rm(base, { recursive: true, force: true });
});

const GROUPS = new Map([["fag", new Set(["F000001"])], ["utvikler", new Set(["U000002"])]]);
/** `ident` undefined: nobody signs in, and the instance's owner is in `fag`. */
function appAs(ident: string | null | undefined, role: "user" | "admin" = "user"): Hono {
  __setAuthPolicyForTest(ident === undefined ? null : { mode: "local", authenticating: true });
  const outer = new Hono();
  outer.use("*", async (c, next) => {
    if (ident !== undefined) {
      c.set("role", role);
      c.set("identity", { userId: "u", name: "Kari", navIdent: ident, oid: null, role } as never);
    }
    await next();
  });
  const config = { dashboardPort: 3010, profile: "nais", wikiQuizBanks: { byWiki: new Map([["library", `${base}/quiz`]]) }, wikiAnswers: { wikis: new Set(), groups: GROUPS, owner: "Kari (F000001)" } };
  outer.route("/", createDashboardRoutes(config as unknown as Config));
  return outer;
}
const notes = async (app: Hono, wiki = "library") => {
  const res = await app.request(`/api/wiki/open-notes?wiki=${wiki}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const side = async (app: Hono, wiki = "library") =>
  JSON.parse(/window\.__WIKI_START_SIDE__ = (.*);\n/.exec(await (await app.request(`/wiki?wiki=${wiki}`)).text())![1]!);

const told = async (app: Hono, wiki: string) => /window\.__WIKI_LANGUAGE__ = (.*);\n/.exec(await (await app.request(`/wiki?wiki=${wiki}`)).text())?.[1];

describe("who sees the notes", () => {
  test.each(["user", "admin"] as const)("somebody in fag, as %s: the page is told to ask, and the route answers", async (role) => {
    const app = appAs("f000001", role);
    expect(await side(app)).toEqual({ openNote: "Not settled", quiz: true });
    expect(await notes(app)).toEqual({ status: 200, body: { notes: 1, pages: [{ relPath: "notes/Shelf.md", title: "Shelf", topics: ["Shelf time"] }] } });
  });

  test.each([
    ["a developer", "U000002", "user"],
    ["somebody in no group", "X000003", "user"],
    ["an admin in no group", "X000003", "admin"],
    ["a session without an ident", null, "user"],
    ["an instance where nobody logs in", undefined, "user"],
  ] as const)("%s: the page asks for nothing, and the route says 403 with no page in it", async (_who, ident, role) => {
    const app = appAs(ident, role);
    expect(await side(app)).toEqual({ openNote: null, quiz: false });
    const { status, body } = await notes(app);
    expect([status, body.code]).toEqual([403, "not_in_group"]);
    expect(JSON.stringify(body)).not.toContain("Shelf");
  });

  test.each([["the notes", "F000001", 200], ["the refusal", "U000002", 403]] as const)("the browser never stores %s", async (_what, ident, status) => {
    const res = await appAs(ident).request("/api/wiki/open-notes?wiki=library");
    expect([res.status, res.headers.get("Cache-Control")]).toEqual([status, "no-store"]);
  });
});

describe("the wikis", () => {
  test("one without a quiz: somebody in fag gets the notes, and the page does not ask for quiz numbers", async () => {
    await setBot({ ...START, wiki: "harbour" });
    expect(await side(appAs("F000001"), "harbour")).toEqual({ openNote: "Not settled", quiz: false });
  });

  /** The language the page is served with, and the one its article's answer has. */
  const both = async (app: Hono, wiki: string, page: string) => {
    const res = await app.request(`/api/wiki/page?wiki=${wiki}&relPath=${encodeURIComponent(page)}`);
    return [await told(app, wiki), JSON.stringify(((await res.json()) as { reader?: { language?: string } }).reader?.language)];
  };

  test("the page is told each wiki's own language, with the panel or without, and the article's answer has the same", async () => {
    for (const wiki of ["library", "harbour"]) {
      await writeFile(path.join(base, wiki, ".wiki-reader.json"), '{"language":"no"}');
      await getWikiIndex({ root: path.join(base, wiki), refresh: true });
    }
    const app = appAs("X000003");
    expect([await told(app, "library"), await told(app, "harbour")]).toEqual(['"no"', '"no"']);
    const root = path.join(base, "library");
    expect(await both(app, "library", "notes/Shelf.md")).toEqual(['"no"', '"no"']);
    await writeFile(path.join(root, ".wiki-reader.json"), '{"language":"en"}');
    const [frame, article] = await both(app, "library", "notes/Shelf.md");
    expect(frame).toBe(article);
    await getWikiIndex({ root, refresh: true });
    expect(await both(app, "library", "notes/Shelf.md")).toEqual(['"en"', '"en"']);
  });

  test("a wiki whose folder is gone keeps the language it had; one never read is in English", async () => {
    await writeFile(path.join(base, "harbour/.wiki-reader.json"), '{"language":"no"}');
    const app = appAs("X000003");
    __resetWikiCacheForTest();
    expect(await told(app, "harbour")).toBe('"no"');
    await rename(path.join(base, "harbour"), path.join(base, "away"));
    expect(await getWikiIndex({ root: path.join(base, "harbour"), refresh: true })).toBeNull();
    expect(await (await app.request("/api/wiki/pages?wiki=harbour")).json()).toMatchObject({ error: "wiki directory not found" });
    expect(await told(app, "harbour")).toBe('"no"');
    __resetWikiCacheForTest();
    expect(await told(app, "harbour")).toBe('"en"');
  });

  const FIVE_MINUTES = 5 * 60 * 1000;
  /** `harbour`, in Norwegian. It has a log: without one, serving the page builds the index for the picker's date. */
  const norwegianHarbour = async () => {
    const root = path.join(base, "harbour");
    await writeFile(path.join(root, ".wiki-reader.json"), '{"language":"no"}');
    await writeFile(path.join(root, "log.md"), "# Log\n\n## [2026-01-02] note | Zq\n");
    return root;
  };
  test.each([
    ["read by the index and never served", "no", null],
    ["changed, and read anew by the index alone", "en", async (_app: Hono, root: string) => {
      await writeFile(path.join(root, ".wiki-reader.json"), '{"language":"en"}');
      await getWikiIndex({ root, refresh: true });
    }],
    ["taken away, and read anew by the index alone", "en", async (_app: Hono, root: string) => {
      await rm(path.join(root, ".wiki-reader.json"));
      await getWikiIndex({ root, refresh: true });
    }],
    ["taken away, and read by a served page alone", "en", async (app: Hono, root: string) => {
      await rm(path.join(root, ".wiki-reader.json"));
      lastWikiIndex(root)!.scannedAt -= FIVE_MINUTES;
      expect(await told(app, "harbour")).toBe('"en"');
    }],
  ] as const)("a wiki whose folder is gone has the language last read: %s", async (_how, language, change) => {
    const root = await norwegianHarbour();
    const app = appAs("X000003");
    __resetWikiCacheForTest();
    await getWikiIndex({ root });
    if (change) {
      expect(await told(app, "harbour")).toBe('"no"');
      await change(app, root);
    }
    await rm(root, { recursive: true });
    expect(await getWikiIndex({ root, refresh: true })).toBeNull();
    expect(await told(app, "harbour")).toBe(`"${language}"`);
  });

  test("an index over five minutes old does not say the language: the frame has its article's", async () => {
    const root = await norwegianHarbour();
    await getWikiIndex({ root, refresh: true });
    await writeFile(path.join(root, ".wiki-reader.json"), '{"language":"en"}');
    const app = appAs("X000003");
    expect(await told(app, "harbour")).toBe('"no"');
    lastWikiIndex(root)!.scannedAt -= FIVE_MINUTES;
    expect(await told(app, "harbour")).toBe('"en"');
  });

  test("a wiki that takes its setting away is in English", async () => {
    const file = path.join(base, "harbour/.wiki-reader.json");
    await writeFile(file, '{"language":"no"}');
    __resetWikiCacheForTest();
    const app = appAs("X000003");
    expect(await told(app, "harbour")).toBe('"no"');
    await rm(file);
    await getWikiIndex({ root: path.join(base, "harbour"), refresh: true });
    expect(await told(app, "harbour")).toBe('"en"');
    __resetWikiCacheForTest();
    expect(await told(app, "harbour")).toBe('"en"');
  });

  test("one no bot names has no panel and no notes; one that is not served is not found", async () => {
    const app = appAs("F000001");
    expect(await side(app, "harbour")).toBeNull();
    expect(await notes(app, "harbour")).toMatchObject({ status: 404, body: { code: "no_open_note" } });
    expect(await notes(app, "nowhere")).toMatchObject({ status: 404, body: { code: "no_wiki" } });
  });

  test("the pane waits for a page to be selected only on a wiki with no panel", async () => {
    const app = appAs("X000003");
    const line = "Select a page to see its connections.";
    const page = async (wiki: string) => (await app.request(`/wiki?wiki=${wiki}`)).text();
    expect(await page("harbour")).toContain(`<div class="wiki-conn-body" id="connBody">\n        <div class="wiki-conn-empty">${line}</div>\n      </div>`);
    expect(await page("library")).not.toContain(line);
  });

  test("a block without the words: what is new, and no notes", async () => {
    await setBot({ ...START, openNote: undefined });
    const app = appAs("F000001");
    expect(await side(app)).toEqual({ openNote: null, quiz: true });
    expect(await notes(app)).toMatchObject({ status: 404, body: { code: "no_open_note" } });
  });
});
