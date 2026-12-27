/** `POST /api/wiki/start-search`, the box's data on the page, and `/` for role `user`, on an invented wiki. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { Hono } from "hono";
import type { AuthRole } from "../../auth/role.ts";
import type { Config } from "../../config.ts";
import { SCANNED_NUMBER, SCANNER_FIXTURE } from "../../test/input-scanner-fixture.ts";
import { loggedOn } from "../../test/logged.ts";
import { LIBRARY_FOLDERS, LIBRARY_PAGES } from "../../test/start-wiki.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import * as builder from "../../wiki/start-search.ts";
import * as service from "../../wiki/start-search-service.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { createDashboardRoutes } from "../routes.ts";
import { WIKI_ANSWER_BODY_LIMIT } from "./wiki-answers.ts";

const { __resetStartSearchForTest } = service;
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
  await reset();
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

  test("a body too big for a question is refused before it is read", async () => {
    const big = { wiki: "library", q: "fee", pad: "x".repeat(WIKI_ANSWER_BODY_LIMIT) };
    expect(await post(appAs(), big)).toMatchObject({ status: 413, body: { code: "too_large" } });
  });

  test("no line of the log has a word of the text, whatever becomes of it", async () => {
    const lines: string[] = [];
    await configure({
      sinks: { all: (r: LogRecord) => void lines.push(JSON.stringify([r.category, r.message, r.properties])) },
      loggers: [{ category: [], sinks: ["all"], lowestLevel: "trace" }],
      reset: true,
    });
    const app = appAs(null, { scanner: SCANNER_FIXTURE });
    const answers: (string | undefined)[] = [];
    const ask = async (q: string, wiki = "library") => {
      const { body } = await post(app, { wiki, q });
      answers.push(body.state ?? body.code);
    };
    await ask("zeppelin fee");
    await ready(app, "zeppelin fee");
    await ask("zeppelin fee");
    await ask(`zeppelin ${SCANNED_NUMBER}`);
    await ask("zeppelin ".repeat(40));
    await ask("zeppelin", "nowhere");
    await ask("zeppelin", "harbour");
    await setBot("ola", { ...START, folders: ["nothing"] });
    // The old index answers until the new one, which has no page, is built.
    for (let i = 0; i < 400 && (await post(app, { wiki: "library", q: "zeppelin fee" })).status !== 503; i++) await Bun.sleep(5);
    await ask("zeppelin fee");
    const broken = spyOn(service, "startSearch").mockImplementation(() => { throw new Error("broken"); });
    const printed = spyOn(console, "error").mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
    try {
      expect((await app.request("/api/wiki/start-search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wiki: "library", q: "zeppelin fee" }) })).status).toBe(500);
    } finally {
      broken.mockRestore();
      printed.mockRestore();
    }
    expect(answers).toEqual(["building", "ready", "scanner_refused", "too_long", "no_wiki", "no_start_page", "search_unavailable"]);
    // The log was on: it tells of the build and of the wrong folder.
    expect([lines.some((l) => l.includes("passages")), lines.some((l) => l.includes("has no page in"))]).toEqual([true, true]);
    expect(lines.filter((l) => l.includes("zeppelin"))).toEqual([]);
  });

  test.each(["default", "nais"] as const)("on %s, an index that fails has the error's text in the log only off the shared instance", async (profile) => {
    const app = appAs();
    const fails = () => { throw new RangeError("no place for zeppelin"); };
    const warm = spyOn(service, "startIndexFor").mockImplementation(fails);
    const build = spyOn(builder, "buildStartIndex").mockImplementation(fails);
    let log = "";
    try {
      log = await loggedOn(profile, async () => {
        expect((await app.request("/wiki?wiki=library")).status).toBe(200);
        for (let i = 0; i < 400 && warm.mock.results.length === 0; i++) await Bun.sleep(5);
        warm.mockRestore();
        await post(app, { wiki: "library", q: "zeppelin fee" });
        for (let i = 0; i < 400 && build.mock.results.length === 0; i++) await Bun.sleep(5);
        await Bun.sleep(0);
      });
    } finally {
      warm.mockRestore();
      build.mockRestore();
    }
    const said = profile === "nais" ? "RangeError src/dashboard/routes/wiki-start-search.test.ts:" : "no place for zeppelin";
    expect(log).toContain(`start search not warmed: ${said}`);
    expect(log).toMatch(new RegExp(`Search for the first page of .* not built: ${said}`));
    expect(log.includes("zeppelin")).toBe(profile === "default");
  });

  test("only JSON is taken: a page of another site cannot send it without asking first", async () => {
    expect((await post(appAs(), { wiki: "library", q: "fee" }, "text/plain")).status).toBe(415);
  });
});

describe("a setting that is wrong", () => {
  /** The warnings about a start block from here on. */
  const warnings = async () => {
    const lines: string[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => void (r.level === "warning" && r.message.join("").includes("startPage") && lines.push(r.message.join(""))) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }, { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" }],
      reset: true,
    });
    return lines;
  };
  const open = (app: Hono, wiki: string) => app.request(`/wiki?wiki=${wiki}`);

  test("a folder the wiki has no page in: the search says it does not work, and the log says why, once", async () => {
    // The folder is there on the disk, with nothing the wiki shows.
    await mkdir(path.join(base, "library", "concept"));
    await writeFile(path.join(base, "library", "concept", "plan.txt"), "late fee");
    await setBot("ola", { ...START, folders: ["concept"] });
    const lines = await warnings();
    const app = appAs();
    expect(await ready(app, "late fee")).toMatchObject({ status: 503, body: { code: "search_unavailable" } });
    expect(lines).toHaveLength(1);
    await open(app, "library");
    // The wiki's pages read again: still told of once.
    __resetWikiCacheForTest();
    await ready(app, "reservation");
    expect(lines).toEqual(['Bot "ola" config.json "startPage.folders": wiki "library" has no page in "concept", so the search finds nothing there']);

    // Put right: getting ready, which the box waits for, and then the pages.
    await setBot("ola", { ...START, folders: ["concepts"] });
    expect((await post(app, { wiki: "library", q: "late fee" })).body).toEqual({ state: "building" });
    expect((await ready(app, "late fee")).body.pages![0]!.relPath).toBe("concepts/Late fee.md");
  });

  test("one wrong folder of two is told of when the first page opens, and the rest is searched", async () => {
    await setBot("ola", { ...START, folders: ["concepts", "entitys"] });
    const lines = await warnings();
    const app = appAs();
    await open(app, "library");
    for (let i = 0; i < 400 && lines.length === 0; i++) await Bun.sleep(5);
    expect(lines).toEqual([expect.stringContaining('"startPage.folders": wiki "library" has no page in "entitys"')]);
    expect((await ready(app, "late fee")).body.pages![0]!.relPath).toBe("concepts/Late fee.md");
    expect(lines).toHaveLength(1);
  });

  test.each([["libary", "nais", "library"], ["workshop", "nais", "library"], ["libary", "default", "harbour"]] as const)(
    "wiki «%s» is not served on %s: no box, and the log says so once",
    async (wiki, profile, opened) => {
      // Registered but not read-only, so the pod does not serve it.
      process.env.WIKI_EXTRA += `,workshop=${base}/bots`;
      __resetWikiRegistryForTest();
      await setBot("ola", { ...START, wiki });
      const lines = await warnings();
      const app = appAs(null, { profile });
      for (let i = 0; i < 2; i++) await open(app, opened);
      expect(lines).toEqual([`Bot "ola" config.json "startPage.wiki": no wiki "${wiki}" is served here, so the box shows nowhere`]);
    },
  );

  test("`/` alone tells of a wiki that is not served", async () => {
    await setBot("ola", { ...START, wiki: "libary" });
    const lines = await warnings();
    await appAs("user").request("/");
    expect(lines).toHaveLength(1);
  });

  test("a right block gives no warning, also with the wiki's name in other letters", async () => {
    await setBot("ola", { ...START, wiki: "Library" });
    const lines = await warnings();
    const app = appAs();
    await open(app, "library");
    expect((await ready(app, "late fee")).status).toBe(200);
    expect(lines).toEqual([]);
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
    const warmed = spyOn(service, "startIndexFor");
    try {
      await app.request("/wiki?wiki=library&relPath=concepts%2FLate%20fee.md");
      await app.request("/wiki?wiki=library");
      for (let i = 0; i < 400 && warmed.mock.calls.length === 0; i++) await Bun.sleep(5);
      // The article was opened first, so its call would have come first.
      expect(warmed).toHaveBeenCalledTimes(1);
      const [index, folders] = warmed.mock.calls[0]!;
      for (let i = 0; i < 400 && warmed(index, folders) === null; i++) await Bun.sleep(5);
    } finally {
      warmed.mockRestore();
    }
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
