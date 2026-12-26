/** Where `/` is the day and where it stays the old page, by profile, role and bots, and what the menu says there. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { __setAuthPolicyForTest } from "../auth/policy.ts";
import type { Config } from "../config.ts";
import { _resetSnapshotForTests } from "../db/role-overrides.ts";
import { insertWikiProposal } from "../db/wiki-proposals.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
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
  for (const name of ["harbour", "meadow"]) {
    const doc = { collection: "videos", docId: `${name}/a.md`, title: `Saved by ${name}`, url: "https://example.com/a" };
    await insertWikiProposal({ botName: name, topicKey: "source:a", kind: "source", mode: "create", targetPath: "sources/a.md", draft: "", sourceDocs: [doc], status: "draft" });
  }
  const shown = async (query: string) => {
    const html = await get(`/?day=2099-01-01${query}`);
    return [...html.matchAll(/Saved by (\w+)/g)].map((m) => m[1]);
  };
  expect(await shown("")).toEqual(["harbour"]);
  expect(await shown("&bot=meadow")).toEqual(["meadow"]);
  expect(await shown("&bot=plain")).toEqual(["harbour"]);
  expect(await get("/?bot=meadow")).toMatch(/rel="prev" href="[^"]*&amp;bot=meadow"/);
  expect(await get("/?bot=plain")).not.toContain("bot=plain");
});

test("links into the old page go to `/status`", async () => {
  const res = await app().request("/memsearch");
  expect(res.headers.get("location")).toBe("/status#memsearch");
});
