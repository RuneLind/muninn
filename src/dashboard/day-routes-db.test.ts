/** Where `/` is the day and where it stays the old page, by profile, role and bots, and what the menu says there. */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import * as embeddings from "../ai/embeddings.ts";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import { discoverAllBots } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { getBotDefaultUser, setBotDefaultUser } from "../db/chat-preferences.ts";
import * as client from "../db/client.ts";
import { saveMessage } from "../db/messages.ts";
import { _resetSnapshotForTests } from "../db/role-overrides.ts";
import { saveSpan, updateSpan } from "../db/traces.ts";
import { getUserSettings } from "../db/user-settings.ts";
import { getAllWatchers, saveWatcher } from "../db/watchers.ts";
import { insertWikiProposal, type InsertWikiProposalParams } from "../db/wiki-proposals.ts";
import { makeMessage, makeWatcher } from "../test/fixtures.ts";
import { holdLock, within } from "../test/held-lock.ts";
import { loggedOn } from "../test/logged.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { fixtureThemeMap } from "../test/theme-map-fixture.ts";
import * as days from "../today/day.ts";
import { daySources } from "../today/day.ts";
import * as links from "../wiki/cross-wiki.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { __resetWikiCacheForTest } from "../wiki/store.ts";
import { assembleAttention } from "./home-attention.ts";
import { createDashboardRoutes } from "./routes.ts";
import { __setBotsForTest } from "./routes/wiki-gardener-routes.ts";
import { renderNav } from "./views/shared-styles.ts";

setupTestDb();
const { getDb } = client;

let bots: string;
const wikis = testTempDirSync(path.join(tmpdir(), "muninn-day-wikis-"));
const before = process.env.MUNINN_BOTS_DIR;

function addBot(name: string, wiki: boolean): void {
  mkdirSync(path.join(bots, name), { recursive: true });
  writeFileSync(path.join(bots, name, "CLAUDE.md"), "# a bot\n");
  const wikiDir = path.join(wikis, name);
  if (wiki) mkdirSync(path.join(wikiDir, "sources"), { recursive: true });
  writeFileSync(path.join(bots, name, "config.json"), JSON.stringify(wiki ? { wikiDir } : {}));
}

beforeEach(() => {
  bots = testTempDirSync(path.join(tmpdir(), "muninn-day-bots-"));
  process.env.MUNINN_BOTS_DIR = bots;
  _resetSnapshotForTests({ SUMMARIZER_BOT: "harbour" });
  addBot("harbour", true);
  addBot("meadow", true);
  addBot("plain", false);
});
afterEach(() => {
  __resetWikiRegistryForTest();
  __setAuthPolicyForTest(null);
  _resetSnapshotForTests();
  if (before === undefined) delete process.env.MUNINN_BOTS_DIR;
  else process.env.MUNINN_BOTS_DIR = before;
});

const CONFIG = { dashboardPort: 3010, chatTextRetention: { days: 30 } };
type Profile = "default" | "nais";
function app(profile: Profile = "default", role?: "user" | "admin", over: Partial<Config> = {}): Hono {
  const hono = new Hono();
  if (role) {
    hono.use("*", async (c, next) => {
      c.set("role", role);
      await next();
    });
  }
  hono.route("/", createDashboardRoutes({ ...CONFIG, profile, ...over } as unknown as Config));
  return hono;
}
const isDay = (html: string) => html.includes('<main class="day">');
const isOldPage = (html: string) => html.includes('data-section="schedules-watchers"');
/** The page one is on stands in the row and under «More». */
const menu = (html: string) => [...new Set([...(/<nav [^]*?<\/nav>/.exec(html)?.[0] ?? "").matchAll(/href="(\/(?:status)?)"[^>]*>([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`))];
const seed = async (botName: string, day: string, over: Partial<InsertWikiProposalParams> = {}) => {
  const doc = { collection: "videos", docId: `${botName}/${over.targetPath ?? "a"}`, title: `Saved by ${botName}`, url: "https://example.com/a" };
  const row = await insertWikiProposal({ botName, topicKey: `source:${day}${over.targetPath ?? "a"}`, kind: "source", mode: "create", targetPath: "sources/a.md", draft: "", sourceDocs: [doc], status: "draft", ...over });
  await getDb()`UPDATE wiki_proposals SET created_at = ${new Date(`${day}T10:00:00Z`)} WHERE id = ${row!.id}`;
};
const watcher = async (name: string, minutesAgo: number) => {
  const id = await saveWatcher(makeWatcher({ name, intervalMs: 60_000 }));
  await getDb()`UPDATE watchers SET last_run_at = now() - make_interval(mins => ${minutesAgo}), enabled = true WHERE id = ${id}`;
};
const lateWatcher = () => watcher("Harbour mail", 60);
const get = async (at: string, on = app()) => (await on.request(at)).text();

test("auth off, summaries served, and a bot with a wiki: `/` is the day and `/status` the old page", async () => {
  const [home, status] = [await get("/"), await get("/status")];
  expect([isDay(home), isOldPage(home), isDay(status), isOldPage(status)]).toEqual([true, false, false, true]);
  for (const html of [home, status, renderNav("traces")]) expect(menu(html)).toEqual(["/ Today", "/status Status"]);
  expect(home).toContain('href="/" class="nav-link active"');
  expect(status).toContain('href="/status" class="nav-link nav-current active"');
});

describe("everywhere else `/` is the old page, `/status` too, and the menu as it was", () => {
  const authOn = () => __setAuthPolicyForTest({ authenticating: true, mode: "entra" });
  const cases: [string, () => void, Profile, "admin" | undefined][] = [
    ["the nais profile", () => {}, "nais", undefined],
    ["the nais profile, an admin", authOn, "nais", "admin"],
    ["auth on, an admin", authOn, "default", "admin"],
    ["the saver has no wiki", () => _resetSnapshotForTests({ SUMMARIZER_BOT: "plain" }), "default", undefined],
    ["no bots", () => { process.env.MUNINN_BOTS_DIR = testTempDirSync(path.join(tmpdir(), "muninn-day-none-")); }, "default", undefined],
  ];
  test.each(cases)("%s", async (_, set, profile, role) => {
    set();
    for (const at of ["/", "/status"]) {
      const html = await get(at, app(profile, role));
      expect([at, isDay(html), isOldPage(html)]).toEqual([at, false, true]);
    }
    expect(menu(renderNav("dashboard", { profile, role }))).toEqual(["/ Dashboard"]);
  });
});

test("role `user` is sent to its own page, as before", async () => {
  __setAuthPolicyForTest({ authenticating: true, mode: "entra" });
  for (const [profile, to] of [["default", "/chat"], ["nais", "/wiki"]] as const) {
    const res = await app(profile, "user").request("/");
    expect([res.status, res.headers.get("location")]).toEqual([302, to]);
  }
});

test("`?bot=` picks another bot with a wiki, and one without gives the saver's day", async () => {
  for (const name of ["harbour", "meadow"]) await seed(name, "2026-06-09");
  const shown = async (query: string) => [...(await get(`/?day=2026-06-09${query}`)).matchAll(/Saved by (\w+)/g)].map((m) => m[1]);
  expect(await shown("")).toEqual(["harbour"]);
  expect(await shown("&bot=meadow")).toEqual(["meadow"]);
  expect(await shown("&bot=plain")).toEqual(["harbour"]);
  expect(await get("/?bot=meadow")).toMatch(/rel="prev" href="[^"]*&amp;bot=meadow"/);
  expect(await get("/?bot=plain")).not.toContain("bot=plain");
  // The name as the bot's folder has it.
  expect(await shown("&bot=Meadow")).toEqual(["harbour"]);
  expect(await get("/?bot=Meadow")).not.toContain("bot=Meadow");
});

test("who saves is asked anew for each page, and the menu asks without reading a file or logging", async () => {
  const on = app();
  const log = await loggedOn("default", async () => {
    for (const [saver, links] of [["harbour", 2], ["plain", 1], ["meadow", 2]] as const) {
      _resetSnapshotForTests({ SUMMARIZER_BOT: saver });
      expect(menu(await get("/status", on))).toHaveLength(links);
      expect(isDay(await get("/", on))).toBe(links === 2);
    }
    // The bots were read when the routes were made.
    process.env.MUNINN_BOTS_DIR = "/nowhere/at/all";
    expect(menu(renderNav("traces"))).toHaveLength(2);
    _resetSnapshotForTests({ SUMMARIZER_BOT: "nobody" });
    renderNav("traces");
  });
  expect(log).not.toMatch(/SUMMARIZER_BOT|MUNINN_BOTS_DIR/);
});

test("the page names the wiki as the reader does, and the bot as the drafts do", async () => {
  __setWikiRegistryForTest([{ name: "the-field", root: path.join(wikis, "meadow"), source: "bot" }, { name: "the-quay", root: path.join(wikis, "harbour"), source: "bot" }] as never);
  for (const [name, wiki, bot] of [["harbour", "the-quay", ""], ["meadow", "the-field", "bot=meadow"]] as const) {
    writeFileSync(path.join(wikis, name, "sources", "a.md"), "# A page\n\nText.\n");
    await seed(name, "2026-06-09", { status: "applied" });
    expect(await get(`/?day=2026-06-09&${bot}`)).toContain(`href="/wiki?wiki=${wiki}&amp;relPath=sources%2Fa.md"`);
    await seed(name, "2026-06-09", { targetPath: "sources/b.md" });
    expect(await get(`/?${bot}`)).toContain(`href="/wiki/gardener?bot=${name}"`);
  }
});

test("the state of muninn, and for how long news is kept, come from the database and the config", async () => {
  const itself = async () => (await get("/")).split("<h2>muninn itself</h2>")[1]!.split("</section>")[0]!;
  expect(await itself()).toContain("No run failed in the last 24 hours.");
  const id = crypto.randomUUID();
  await saveSpan({ id, traceId: crypto.randomUUID(), name: "work-map", kind: "root", startedAt: new Date() });
  await updateSpan(id, { status: "error", durationMs: 1 });
  await watcher("Tide posts", 0);
  await lateWatcher();
  const now = await itself();
  expect(now).toContain("1 run failed in the last 24 hours.");
  expect(now).toContain("One watcher is late.");
  await setBotDefaultUser("harbour", "u1");
  expect(await get("/?day=2024-06-09")).toContain("News is kept for 30 days.");
});

describe("the page from the shelf", () => {
  const wikiPage = (bot: string, name: string, created: string, text: string) =>
    writeFileSync(path.join(wikis, bot, "sources", `${name}.md`), `---\ntitle: ${name}\ntype: source\ncreated: ${created}\nurl: https://example.com/${encodeURIComponent(name)}\n---\n\n${text}\n`);
  /** This test's searches, told by their address: a search goes on behind its page, so one of an earlier test can still come. */
  let asked: string[] = [];
  let round = 0;
  let gate: Promise<void> = Promise.resolve();
  let open = () => {};
  const search = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname.startsWith(`/${round}/`)) asked.push(url.search);
      await gate;
      return Response.json({ results: [{ id: "sources/lead.md", relevance: 0.7 }, { id: "sources/older.md", relevance: 0.6 }] });
    },
  });
  afterAll(() => search.stop(true));
  const on = () => app("default", undefined, { knowledgeApiUrl: `http://127.0.0.1:${search.port}/${round}` });
  beforeEach(async () => {
    asked = [];
    round++;
    gate = Promise.resolve();
    __resetWikiCacheForTest();
    for (const bot of ["harbour", "meadow"]) {
      wikiPage(bot, "lead", "2026-06-09", "The day's lead.");
      wikiPage(bot, "older", "2026-02-12", `An older page of ${bot}.`);
      await seed(bot, "2026-06-09", { status: "applied", targetPath: "sources/lead.md" });
    }
    writeFileSync(path.join(bots, "harbour", "config.json"), JSON.stringify({ wikiDir: path.join(wikis, "harbour"), wikiCollections: ["quay", "field"] }));
  });
  afterEach(() => __setReadonlyWikiRootsForTest());
  /** The first load's search, and the read of the wiki before it, can take longer than a page waits. */
  const loaded = async (from: Hono) => {
    for (const until = Date.now() + 4_000; Date.now() < until; ) {
      const html = await get("/?day=2026-06-09", from);
      if (html.includes("From the shelf")) return html;
      await Bun.sleep(5);
    }
    throw new Error("the page from the shelf never came");
  };

  test("comes from the wiki's first collection, and is searched for once", async () => {
    const from = on();
    const html = await loaded(from);
    expect(html).toContain("An older page of harbour.");
    expect(html).toContain("Saved 12 February");
    await get("/?day=2026-06-09", from);
    expect(asked).toEqual(["?q=lead+%E2%80%94+The+day%27s+lead.&limit=10&collection=quay&rerank=false"]);
  });
  test("the rest of the page is sent before the answer", async () => {
    const from = on();
    await loaded(from);
    // Another day of the same process, so the wiki is read by now.
    await seed("harbour", "2026-06-08", { status: "applied", targetPath: "sources/lead.md", sourceDocs: [{ collection: "videos", docId: "again", title: "Again", url: "https://example.com/again" }] });
    gate = new Promise((resolve) => (open = resolve));
    // The page's wait for the shelf, one second, never runs out here, so only the answer ends it.
    const wait = setTimeout;
    const endless = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: []) => wait(run, ms && ms <= 1_000 ? 1e8 : ms, ...rest)) as typeof setTimeout);
    try {
      const res = await from.request("/?day=2026-06-08");
      expect(res.headers.get("content-type")).toBe("text/html; charset=UTF-8");
      const reader = res.body!.getReader();
      const piece = async () => new TextDecoder().decode((await reader.read()).value);
      const first = await piece();
      expect(first).toContain("The day&#39;s lead.");
      expect(first).not.toMatch(/From the shelf|muninn itself|<\/html>/);
      open();
      const rest = await piece();
      expect(rest).toContain("An older page of harbour.");
      expect(rest).toContain("</html>");
    } finally {
      endless.mockRestore();
      open();
    }
  });
  describe("when a part of the page cannot be drawn", () => {
    const SECRET = "the keeper's older page";
    const boom = () => { throw Object.assign(new TypeError(SECRET), { code: "E_DRAW" }); };
    /** A load of the day, with what went to the log and to the console. */
    const watched = async (from: Hono) => {
      const consoled = spyOn(console, "error").mockImplementation(() => {});
      let [status, html] = [0, ""];
      try {
        const log = await loggedOn("default", async () => {
          const res = await from.request("/?day=2026-06-09");
          [status, html] = [res.status, await res.text()];
        });
        return { status, html, log: log.split("\n").filter((l) => l.includes("shelf")), told: log, consoled: consoled.mock.calls.length };
      } finally {
        consoled.mockRestore();
      }
    };
    /** The day as it is, but for `over`. */
    const dayWith = (over: Partial<days.Day>) => {
      const real = days.assembleDay;
      return spyOn(days, "assembleDay").mockImplementation(async (...args) => ({ ...(await real(...args)), ...over }));
    };
    const wholeWithoutShelf = (got: Awaited<ReturnType<typeof watched>>) => {
      expect(got.status).toBe(200);
      expect(got.html).toContain("The day&#39;s lead.");
      expect(got.html).not.toContain("From the shelf");
      expect(got.html.split("muninn itself")).toHaveLength(2);
      expect(got.html).toEndWith("</html>");
      expect(got.log).toHaveLength(1);
      expect(got.log[0]).toContain("TypeError E_DRAW");
      expect(got.told).not.toContain(SECRET);
      expect(got.consoled).toBe(0);
    };

    test("the page from the shelf: the page ends without it, and one log line says the kind of error", async () => {
      const from = on();
      await loaded(from);
      const real = links.crossWikiHref;
      const drawn = spyOn(links, "crossWikiHref").mockImplementation((wiki, relPath) => (relPath === "sources/older.md" ? boom() : real(wiki, relPath)));
      try {
        wholeWithoutShelf(await watched(from));
      } finally {
        drawn.mockRestore();
      }
    });
    test("a shelf that fails, at once or late, though it never should", async () => {
      for (const shelf of [() => Promise.resolve().then(boom), () => Bun.sleep(20).then(boom)]) {
        const spy = dayWith({ get shelf() { return shelf(); } });
        try {
          wholeWithoutShelf(await watched(on()));
        } finally {
          spy.mockRestore();
        }
      }
    });
    test("a part that does not need the shelf: an ordinary error page, before anything is sent", async () => {
      // Below the shelf in the document, so it is sent with it.
      const spy = dayWith({ needs: [null as never] });
      try {
        const { status, html } = await watched(on());
        expect(status).toBe(500);
        expect(html).toBe("Internal Server Error");
      } finally {
        spy.mockRestore();
      }
    });
  });
  test("a wiki without a collection, and one that is closed, are not searched", async () => {
    // Read by now, so a page that searched would wait for the answer.
    for (const bot of ["harbour", "meadow"]) await daySources.index(path.join(wikis, bot));
    expect(await get("/?day=2026-06-09&bot=meadow", on())).toContain("muninn itself");
    __setReadonlyWikiRootsForTest([path.join(wikis, "harbour")]);
    expect(await get("/?day=2026-06-09", on())).toContain("muninn itself");
    expect(asked).toEqual([]);
  });
});

/** A run that failed `hoursAgo`, a chat turn unless `over` says another; answers with its trace. */
async function saveFailed(hoursAgo: number, over: Partial<Parameters<typeof saveSpan>[0]> = {}): Promise<string> {
  const [id, traceId, startedAt] = [crypto.randomUUID(), crypto.randomUUID(), new Date(Date.now() - hoursAgo * 3_600_000)];
  await saveSpan({ id, traceId, name: "web_message", kind: "root", botName: "harbour", startedAt, ...over });
  await getDb()`UPDATE traces SET status = 'error', created_at = ${startedAt} WHERE id = ${id}`;
  return traceId;
}
const failedLines = async () => (await assembleAttention()).items.filter((i) => i.kind === "failed_run");

test("the card «Attention» has the failed runs of the last 24 hours, as the database holds them", async () => {
  const inside = await saveFailed(23, { botName: "harbour23" });
  await saveFailed(25, { botName: "harbour25" });
  expect((await failedLines()).map((i) => [i.text, i.actionHref])).toEqual([["Chat turn (harbour23) failed", `/traces#${inside}`]]);
});

test("no two lines of failures say the same: one name on two types of watcher is one, and an empty name is none", async () => {
  const watcher = (hoursAgo: number, type: string, attributes: Record<string, unknown> = {}) =>
    saveFailed(hoursAgo, { name: `watcher:${type}`, kind: "span", parentId: crypto.randomUUID(), attributes });
  const news = await watcher(1, "email", { watcherName: "Harbour news" });
  await watcher(2, "x", { watcherName: "Harbour news" });
  await watcher(3, "x", { watcherName: "Harbour news" });
  const unnamed = await watcher(4, "x", { watcherName: "" });
  await watcher(5, "x");

  const lines = await failedLines();
  const texts = lines.map((i) => i.text);
  expect(texts.filter((t, n) => texts.indexOf(t) !== n)).toEqual([]);
  expect(lines.map((i) => [i.text, i.times, i.actionHref])).toEqual([
    ['Watcher "Harbour news" (harbour) failed', 3, `/traces#${news}`],
    ['Watcher "x" (harbour) failed', 2, `/traces#${unnamed}`],
  ]);
});

describe("the real sources", () => {
  test("a theme map is read, another kind and no file are none, and half a file is an error without its text", async () => {
    const file = path.join(wikis, "harbour", ".work-map.json");
    const map = JSON.stringify(fixtureThemeMap());
    const read = () => daySources.themeMap(path.join(wikis, "harbour"));
    expect(await read()).toBeNull();
    writeFileSync(file, map);
    expect((await read())!.efforts).toHaveLength(5);
    writeFileSync(file, map.slice(0, -20));
    expect(await read().catch((err) => [err.code, err.message])).toEqual(["unreadable", "no map in the map file"]);
    const coverage = { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] };
    writeFileSync(file, JSON.stringify({ version: 1, wiki: "w", runAtMs: 1, model: "m", coverage, summary: "", needsYou: [], efforts: [], themes: [], loose: [] }));
    expect(await read()).toBeNull();
    rmSync(file);
  });
  test("the wiki as it was last read, however old, without reading it", async () => {
    __resetWikiCacheForTest();
    const root = path.join(wikis, "harbour");
    expect(daySources.lastIndex(root)).toBeNull();
    const read = await daySources.index(root);
    const now = spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_000);
    expect(daySources.lastIndex(root)).toBe(read);
    now.mockRestore();
  });
  test("the owner's time zone, and Oslo's without an owner", async () => {
    expect(await daySources.owner("harbour")).toEqual({ userId: null, timeZone: "Europe/Oslo" });
    await setBotDefaultUser("harbour", "u1");
    await getDb()`INSERT INTO user_settings (user_id, timezone) VALUES ('u1', 'Pacific/Auckland')`;
    expect(await daySources.owner("harbour")).toEqual({ userId: "u1", timeZone: "Pacific/Auckland" });
  });
  test("the owner is one query, with what the two queries for the user and for their settings give", async () => {
    await getDb()`INSERT INTO user_settings (user_id, timezone) VALUES ('u1', 'Pacific/Auckland'), ('u2', 'Harbour/Quay'), ('u3', ''), ('', 'Asia/Kolkata')`;
    const got: unknown[] = [];
    for (const pinnedUserId of [null, "u1", "nobody"]) {
      __setAuthPolicyForTest({ authenticating: pinnedUserId !== null, mode: pinnedUserId === null ? "off" : "local", pinnedUserId });
      for (const stored of [null, "u1", "u2", "u3", "u4", ""]) {
        await getDb()`DELETE FROM bot_default_user`;
        await setBotDefaultUser("meadow", "u1");
        if (stored !== null) await setBotDefaultUser("harbour", stored);
        const userId = await getBotDefaultUser("harbour");
        const two = { userId, timeZone: userId === null ? "Europe/Oslo" : (await getUserSettings(userId)).timezone };
        const queries = spyOn(client, "getDb");
        const owner = await daySources.owner("harbour");
        const asked = queries.mock.calls.length;
        queries.mockRestore();
        expect([pinnedUserId, stored, asked, owner]).toEqual([pinnedUserId, stored, 1, two]);
        got.push(Object.values(owner).join(" "));
      }
    }
    expect(got.slice(0, 7)).toEqual([" Europe/Oslo", "u1 Pacific/Auckland", "u2 Harbour/Quay", "u3 ", "u4 Europe/Oslo", " Europe/Oslo", "u1 Pacific/Auckland"]);
  });
  describe("while tables do not answer", () => {
    const FIRST = ["owner", "saves", "alerts", "sentAtOnce", "doneAlerts"] as const;
    const lateWatchers = days.sharedWhileRunning(async () => (await getAllWatchers()).length);
    const load = (over: Partial<days.DaySources> = {}) => {
      const counting = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()] as const;
      const real: days.DaySources = {
        ...daySources, shelf: async () => null,
        failedRuns: () => (counting[0].resolve(null), daySources.failedRuns()),
        lateWatchers: () => (counting[1].resolve(null), lateWatchers()),
        drafts: (bot) => { const answer = daySources.drafts(bot); counting[2].resolve(answer); return answer; },
        ...over,
      };
      const answers = FIRST.map(() => Promise.withResolvers<unknown>());
      const sources = { ...real, ...Object.fromEntries(FIRST.map((name, i) => [name, (...args: unknown[]) => {
        const answer = (real[name] as (...args: unknown[]) => Promise<unknown>)(...args);
        answers[i]!.resolve(answer);
        return answer;
      }])) };
      const page = days.assembleDay({ bot: { name: "harbour", wikiDir: path.join(wikis, "harbour") }, collection: null, now: Date.parse("2026-06-10T12:00:00Z"), newsDays: 90 }, sources);
      return { page, onlyTheTwoHang: Promise.all(counting.map((c) => c.promise)), answered: async (names: readonly string[] = FIRST, ms = 1_000) => (await Promise.all(answers.map(async ({ promise }, i) => (!names.includes(FIRST[i]!) || (await within(promise, ms)).state === "resolved" ? [] : [FIRST[i]!])))).flat() };
    };
    const whole = { saves: { also: [{}] }, news: { fresh: [] }, failedRuns: 0, lateWatchers: 0, alerts: { mails: [{ text: "Berth 4" }], heldUnread: false, sentUnread: false, doneUnread: false } };
    beforeEach(async () => {
      await setBotDefaultUser("harbour", "u1");
      await seed("harbour", "2026-06-09");
      await getDb()`INSERT INTO held_alerts (bot_name, user_id, watcher_type, watcher_name, alert_id, subject, urgency, body, queued_at) VALUES ('harbour', 'u1', 'email', 'Mail', 'm1', 'Berth 4', 'low', '', '2026-06-09T12:00:00Z')`;
      // Only when all five connections are open does a new query go behind one that hangs.
      await Promise.all(Array.from({ length: 5 }, () => getDb()`SELECT pg_sleep(0.05)`));
    });
    test("two of them cost neither the owner, the saves nor the mails, at three loads within the same silence", async () => {
      const lock = await holdLock("traces, watchers");
      const loads: ReturnType<typeof load>[] = [];
      try {
        for (const nth of [1, 2, 3]) {
          const { answered, onlyTheTwoHang } = (loads.push(load()), loads.at(-1)!);
          // Named are those that had no answer after a second.
          expect([nth, await answered()]).toEqual([nth, []]);
          await onlyTheTwoHang;
        }
      } finally {
        await lock.release();
        for (const { page } of loads) expect(await page).toMatchObject(whole);
      }
    });
    test.each([0, 0.6])("with one free connection the owner, who needs %d seconds, the saves and the held alerts take it one after the other", async (seconds) => {
      const lock = await holdLock("traces");
      const others = Array.from({ length: 4 }, () => getDb()`SELECT count(*) FROM traces`.execute());
      const slowOwner = async () => ({ userId: (await getDb()`SELECT 'u1' AS id, pg_sleep(${seconds})`)[0]!.id, timeZone: "Europe/Oslo" });
      const { page, answered } = load(seconds > 0 ? { owner: slowOwner } : {});
      try {
        expect(await answered(["owner", "saves", "alerts"], 3_000)).toEqual([]);
      } finally {
        await lock.release();
        await Promise.all(others);
        expect(await page).toMatchObject(whole);
      }
    });
    test.each(["failedRuns", "lateWatchers"] as const)("%s, asked for when the pool is full for a moment and a query on another table hangs, is back at the next load", async (name) => {
      const lock = await holdLock("memories");
      const hangs = getDb()`SELECT count(*) FROM memories`.execute();
      const count = name === "failedRuns" ? daySources.failedRuns : lateWatchers;
      const stuck = Promise.withResolvers<{ answer: Promise<number> }>();
      const first = load({ [name]: async () => {
        // The other counts have answered by now, so these take the four free connections, and the count goes behind the one that hangs.
        await Bun.sleep(100);
        const full = Array.from({ length: 4 }, () => getDb()`SELECT pg_sleep(0.1)`.execute());
        const answer = count();
        void Promise.all(full).then(() => stuck.resolve({ answer }));
        return answer;
      } });
      const now = performance.now.bind(performance);
      const clock = spyOn(performance, "now");
      const pages = [first.page];
      try {
        expect((await within((await stuck.promise).answer, 100)).state).toBe("still waiting");
        // The first page has given up by then.
        clock.mockImplementation(() => now() + 5_000);
        pages.push(load().page);
        expect((await within(pages[1]!, 2_000)).state).toBe("resolved");
        expect(await pages[1]).toMatchObject(whole);
      } finally {
        clock.mockRestore();
        await lock.release();
        await Promise.all([hangs, ...pages]);
      }
    });
    test("two pages within the same silence leave one query on each table, not two", async () => {
      const waiting = async () => (await getDb()`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation IN ('traces'::regclass, 'watchers'::regclass)`)[0]!.n;
      const counted = spyOn(days.daySources, "drafts");
      const lock = await holdLock("traces, watchers");
      const on = app();
      const pages: Promise<string>[] = [];
      try {
        for (const nth of [1, 2]) {
          pages.push(get("/", on));
          // The counts are asked for together.
          while (counted.mock.calls.length < nth) await Bun.sleep(5);
          await Bun.sleep(100);
          expect([nth, await waiting()]).toEqual([nth, 2]);
        }
      } finally {
        await lock.release();
        counted.mockRestore();
        await Promise.all(pages);
      }
    });
  });
  test("drafts are those that wait, not the pages", async () => {
    await seed("harbour", "2026-06-09", { status: "applied" });
    await seed("harbour", "2026-06-09", { targetPath: "sources/b.md" });
    await seed("meadow", "2026-06-09", { targetPath: "sources/c.md" });
    expect(await daySources.drafts("harbour")).toEqual(["sources/b.md"]);
  });
  test("the drafts are those the review page lists as waiting: the bot's own and those of its wiki", async () => {
    await seed("harbour", "2026-06-07", { targetPath: "sources/own.md" });
    await seed("harbour", "2026-06-08", { wikiName: "harbour", kind: "synthesis", targetPath: "concepts/wiki.md" });
    // One that another bot wrote for this wiki, one this bot wrote for another wiki, and one that is answered.
    await seed("plain", "2026-06-09", { wikiName: "harbour", kind: "synthesis", targetPath: "concepts/by-another.md" });
    await seed("harbour", "2026-06-09", { wikiName: "field", kind: "synthesis", targetPath: "concepts/elsewhere.md" });
    await seed("harbour", "2026-06-09", { wikiName: "harbour", kind: "synthesis", targetPath: "concepts/answered.md", status: "rejected" });
    __setBotsForTest(discoverAllBots());
    try {
      const { proposals } = await (await app().request("/api/wiki/proposals?bot=harbour")).json() as { proposals: { status: string; targetPath: string }[] };
      const listed = proposals.filter((p) => p.status === "draft").map((p) => p.targetPath);
      expect(listed).toEqual(["concepts/by-another.md", "concepts/wiki.md", "sources/own.md"]);
      expect(await daySources.drafts("harbour")).toEqual(listed);
    } finally {
      __setBotsForTest(null);
    }
    expect(await get("/")).toContain("<b>3 wiki drafts to say yes or no to.</b>");
  });
  test("a headline's vector is remembered", async () => {
    const model = spyOn(embeddings, "generateEmbedding").mockResolvedValue([1]);
    for (let i = 0; i < 3; i++) await daySources.embed("a headline of this test");
    expect(model).toHaveBeenCalledTimes(1);
    model.mockRestore();
  });
});

describe("«Done» on what waits", () => {
  const post = async (body: unknown, on = app()) => (await on.request("/api/day/done", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
  const urgentMail = (botName = "harbour") => saveMessage(makeMessage({ userId: "u1", botName, role: "assistant", source: "watcher:email", content: "Mail\n 🔴 **Fra:** Ann — Storm\n\n 🔴 **Fra:** Bo — Flood" }));
  const marks = async () => (await getDb()`SELECT 1 FROM done_alerts`).length;

  test("the one alert leaves the page, its neighbour in the message stays, and «Undo» brings it back", async () => {
    await setBotDefaultUser("harbour", "u1");
    const ref = `sent:${await urgentMail()}:0`;
    const shown = async () => { const html = await get(`/?day=${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}`); return ["Storm", "Flood"].filter((t) => html.includes(t)); };
    expect(await get(`/?day=9999-01-01`)).toContain(`data-ref="${ref}"`);
    expect(await shown()).toEqual(["Storm", "Flood"]);
    expect(await post({ bot: "harbour", ref, done: true })).toBe(200);
    expect(await shown()).toEqual(["Flood"]);
    expect(await post({ bot: "harbour", ref, done: false })).toBe(200);
    expect(await shown()).toEqual(["Storm", "Flood"]);
  });
  test("a mail held for a digest leaves the page too, and comes back", async () => {
    await setBotDefaultUser("harbour", "u1");
    const [row] = await getDb()`INSERT INTO held_alerts (bot_name, user_id, watcher_type, watcher_name, alert_id, subject, urgency, body) VALUES ('harbour', 'u1', 'email', 'Mail', 'a1', 'Berth 4', 'low', '') RETURNING id`;
    const ref = `held:${row!.id}`;
    const shown = async () => (await get("/?day=9999-01-01")).includes("Berth 4");
    expect(await get("/?day=9999-01-01")).toContain(`data-ref="${ref}"`);
    for (const done of [true, false]) {
      expect(await post({ bot: "harbour", ref, done })).toBe(200);
      expect(await shown()).toBe(!done);
    }
  });
  test("refused, with nothing written: a body that is not one, another bot's alert, a bot without a day, no owner, and where `/` is the old page", async () => {
    const ref = `sent:${await urgentMail()}:0`;
    expect(await post({ bot: "harbour", ref, done: true })).toBe(404);
    for (const bot of ["harbour", "meadow", "plain"]) await setBotDefaultUser(bot, "u1");
    for (const body of [null, "x", {}, { bot: "harbour", ref: "held:x", done: true }, { bot: "harbour", ref }, { ref, done: true }]) expect(await post(body)).toBe(400);
    expect(await post({ bot: "meadow", ref, done: true })).toBe(404);
    // `/?bot=plain` shows the saver's day, but a mark names its own bot.
    expect(await post({ bot: "plain", ref: `sent:${await urgentMail("plain")}:0`, done: true })).toBe(404);
    expect(await post({ bot: "harbour", ref, done: true }, app("nais"))).toBe(404);
    __setAuthPolicyForTest({ authenticating: true, mode: "entra" });
    expect(await post({ bot: "harbour", ref, done: true }, app("default", "admin"))).toBe(404);
    expect(await marks()).toBe(0);
  });
});

test("links into the old page go to `/status`", async () => {
  const res = await app().request("/memsearch");
  expect(res.headers.get("location")).toBe("/status#memsearch");
  await lateWatcher();
  expect((await assembleAttention()).items).toContainEqual(expect.objectContaining({ kind: "stale_watcher", actionHref: "/status#schedules-watchers" }));
});
