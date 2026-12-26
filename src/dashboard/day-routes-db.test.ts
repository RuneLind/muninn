/** Where `/` is the day and where it stays the old page, by profile, role and bots, and what the menu says there. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import * as embeddings from "../ai/embeddings.ts";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import type { Config } from "../config.ts";
import { setBotDefaultUser } from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import { _resetSnapshotForTests } from "../db/role-overrides.ts";
import { saveSpan, updateSpan } from "../db/traces.ts";
import { saveWatcher } from "../db/watchers.ts";
import { insertWikiProposal, type InsertWikiProposalParams } from "../db/wiki-proposals.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { loggedOn } from "../test/logged.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { daySources } from "../today/day.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { assembleAttention } from "./home-attention.ts";
import { createDashboardRoutes } from "./routes.ts";
import { renderNav } from "./views/shared-styles.ts";

setupTestDb();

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
function app(profile: Profile = "default", role?: "user" | "admin"): Hono {
  const hono = new Hono();
  if (role) {
    hono.use("*", async (c, next) => {
      c.set("role", role);
      await next();
    });
  }
  hono.route("/", createDashboardRoutes({ ...CONFIG, profile } as unknown as Config));
  return hono;
}
const isDay = (html: string) => html.includes('<main class="day">');
const isOldPage = (html: string) => html.includes('data-section="schedules-watchers"');
const menu = (html: string) => [...(/<nav>[^]*?<\/nav>/.exec(html)?.[0] ?? "").matchAll(/href="(\/(?:status)?)"[^>]*>([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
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
  expect(status).toContain('href="/status" class="nav-link active"');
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

describe("the real sources", () => {
  test("the owner's time zone, and Oslo's without an owner", async () => {
    expect(await daySources.owner("harbour")).toEqual({ userId: null, timeZone: "Europe/Oslo" });
    await setBotDefaultUser("harbour", "u1");
    await getDb()`INSERT INTO user_settings (user_id, timezone) VALUES ('u1', 'Pacific/Auckland')`;
    expect(await daySources.owner("harbour")).toEqual({ userId: "u1", timeZone: "Pacific/Auckland" });
  });
  test("drafts are those that wait, not the pages", async () => {
    await seed("harbour", "2026-06-09", { status: "applied" });
    await seed("harbour", "2026-06-09", { targetPath: "sources/b.md" });
    await seed("meadow", "2026-06-09", { targetPath: "sources/c.md" });
    expect(await daySources.drafts("harbour")).toEqual(["sources/b.md"]);
  });
  test("a headline's vector is remembered", async () => {
    const model = spyOn(embeddings, "generateEmbedding").mockResolvedValue([1]);
    for (let i = 0; i < 3; i++) await daySources.embed("a headline of this test");
    expect(model).toHaveBeenCalledTimes(1);
    model.mockRestore();
  });
});

test("links into the old page go to `/status`", async () => {
  const res = await app().request("/memsearch");
  expect(res.headers.get("location")).toBe("/status#memsearch");
  await lateWatcher();
  expect((await assembleAttention()).items).toContainEqual(expect.objectContaining({ kind: "stale_watcher", actionHref: "/status#schedules-watchers" }));
});
