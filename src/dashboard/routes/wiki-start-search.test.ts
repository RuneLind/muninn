/** `POST /api/wiki/start-search`, the box's data on the page, and `/` for role `user`, on an invented wiki. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { AuthRole } from "../../auth/role.ts";
import type { Config } from "../../config.ts";
import { SCANNED_NUMBER, SCANNER_FIXTURE } from "../../test/input-scanner-fixture.ts";
import { LIBRARY_FOLDERS, LIBRARY_PAGES } from "../../test/start-wiki.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetStartSearchForTest } from "../../wiki/start-search-service.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { createDashboardRoutes } from "../routes.ts";

const KEYS = ["WIKI_EXTRA", "WIKI_DIR", "WIKI_READONLY_ROOTS", "MUNINN_BOTS_DIR"] as const;
let before: (string | undefined)[] = [];
let base = "";

const setBot = async (name: string, startPage: unknown) => {
  await mkdir(path.join(base, "bots", name), { recursive: true });
  await writeFile(path.join(base, "bots", name, "CLAUDE.md"), "You are kind.");
  await writeFile(path.join(base, "bots", name, "config.json"), JSON.stringify({ startPage }));
};
const START = { wiki: "library", folders: LIBRARY_FOLDERS, heading: "What do you want to know?", note: "No names", examples: ["due date"] };

beforeEach(async () => {
  before = KEYS.map((k) => process.env[k]);
  base = await realpath(await testTempDir(path.join(tmpdir(), "muninn-start-search-")));
  for (const wiki of ["library", "harbour"]) {
    for (const [rel, raw] of Object.entries(LIBRARY_PAGES)) {
      await mkdir(path.dirname(path.join(base, wiki, rel)), { recursive: true });
      await writeFile(path.join(base, wiki, rel), raw);
    }
  }
  await setBot("ola", START);
  delete process.env.WIKI_DIR;
  process.env.MUNINN_BOTS_DIR = path.join(base, "bots");
  process.env.WIKI_EXTRA = `harbour=${base}/harbour,library=${base}/library`;
  process.env.WIKI_READONLY_ROOTS = `${base}/library,${base}/harbour`;
  __setReadonlyWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
});
afterEach(async () => {
  await __resetStartSearchForTest();
  KEYS.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  __setReadonlyWikiRootsForTest();
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  await rm(base, { recursive: true, force: true });
});

function appAs(role: AuthRole | null = null, opts: { profile?: Config["profile"]; scanner?: string } = {}): Hono {
  const outer = new Hono();
  outer.use("*", async (c, next) => {
    if (role) c.set("role", role);
    await next();
  });
  outer.route("/", createDashboardRoutes({ dashboardPort: 3010, profile: opts.profile ?? "nais", wikiAnswers: { wikis: new Set(), groups: new Map(), scanner: opts.scanner } } as unknown as Config));
  return outer;
}
const post = async (app: Hono, body: unknown, type = "application/json") => {
  const res = await app.request("/api/wiki/start-search", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as { state?: string; code?: string; pages?: { relPath: string; title: string; heading: string; html: string }[] } };
};
const ready = async (app: Hono, q: string) => {
  for (let i = 0; i < 400; i++) {
    const answer = await post(app, { wiki: "library", q });
    if (answer.body.state !== "building") return answer;
    await Bun.sleep(5);
  }
  throw new Error("never ready");
};

describe("the search route", () => {
  test("building first, then at most four pages with path, title, heading and lines", async () => {
    const app = appAs();
    expect((await post(app, { wiki: "library", q: "late fee" })).body).toEqual({ state: "building" });
    const { status, body } = await ready(app, "How long does a reserved book wait on the shelf?");
    expect(status).toBe(200);
    expect(body.pages!.length).toBeLessThanOrEqual(4);
    expect(body.pages![0]).toEqual({ relPath: "concepts/Reservation.md", title: "Reservation", heading: "Pick-up shelf", html: expect.stringContaining("<mark>reserved</mark>") });
  });

  test("404 for a wiki no block names and for one that is not served", async () => {
    const app = appAs();
    expect(await post(app, { wiki: "harbour", q: "fee" })).toMatchObject({ status: 404, body: { code: "no_start_page" } });
    expect(await post(app, { wiki: "nowhere", q: "fee" })).toMatchObject({ status: 404, body: { code: "no_wiki" } });
    await setBot("ola", { ...START, folders: "concepts" });
    expect(await post(app, { wiki: "library", q: "fee" })).toMatchObject({ status: 404, body: { code: "no_start_page" } });
  });

  test("300 characters pass and 301 do not, counted as a reader counts them", async () => {
    const app = appAs();
    expect((await post(app, { wiki: "library", q: "📚".repeat(300) })).status).toBe(200);
    expect(await post(app, { wiki: "library", q: "x".repeat(301) })).toMatchObject({ status: 400, body: { code: "too_long" } });
  });

  test("a text the scanner refuses is stopped, whatever the wiki", async () => {
    const app = appAs(null, { scanner: SCANNER_FIXTURE });
    for (const wiki of ["library", "harbour"]) {
      const refused = await post(app, { wiki, q: `fee for ${SCANNED_NUMBER}` });
      expect(refused).toMatchObject({ status: 422, body: { code: "scanner_refused" } });
      expect(JSON.stringify(refused.body)).not.toContain(SCANNED_NUMBER);
    }
    expect((await ready(app, "late fee")).status).toBe(200);
  });

  test.each([[null], [[]], ["x"], [{ wiki: "library" }], [{ wiki: "library", q: 1 }], [{ q: "fee" }], [{ wiki: "", q: "fee" }]])("%j is a bad request", async (body) => {
    expect(await post(appAs(), body)).toMatchObject({ status: 400, body: { code: "bad_request" } });
  });

  test("only JSON is taken: a page of another site cannot send it without asking first", async () => {
    expect((await post(appAs(), { wiki: "library", q: "fee" }, "text/plain")).status).toBe(415);
  });
});

describe("the page and the way to it", () => {
  const startOf = async (app: Hono, wiki: string) => {
    const html = await (await app.request(`/wiki?wiki=${wiki}`)).text();
    return JSON.parse(/window\.__WIKI_START__ = (.*);\n/.exec(html)![1]!);
  };

  test("a read-only wiki with a block gets the box and the bot's name; another wiki gets none", async () => {
    const app = appAs("user");
    expect(await startOf(app, "library")).toEqual({ heading: START.heading, note: START.note, examples: START.examples, bot: "ola" });
    expect(await startOf(app, "harbour")).toBeNull();
    expect(await startOf(app, "nowhere")).toBeNull();
  });

  test("opening the first page builds the index before anybody types; opening an article does not", async () => {
    const app = appAs("user");
    await app.request("/wiki?wiki=library&relPath=concepts%2FLate%20fee.md");
    await Bun.sleep(50);
    expect((await post(app, { wiki: "library", q: "fee" })).body.state).toBe("building");
    await __resetStartSearchForTest();
    await app.request("/wiki?wiki=library");
    await Bun.sleep(100);
    expect((await post(app, { wiki: "library", q: "fee" })).body.state).toBe("ready");
  });

  test("`/` sends role `user` to the block's wiki by name, and as before without one that is served", async () => {
    const to = async (role: AuthRole, profile: Config["profile"]) => (await appAs(role, { profile }).request("/")).headers.get("location");
    expect(await to("user", "nais")).toBe("/wiki?wiki=library");
    // Role `user` reads no wiki on the full profile.
    expect(await to("user", "default")).toBe("/chat");
    await setBot("ola", { ...START, wiki: "nowhere" });
    expect(await to("user", "nais")).toBe("/wiki");
  });
});
