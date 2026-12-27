/**
 * `/usage`, its JSON and the conversation page over the pod's route set, behind
 * the real zone middleware and the real ownership guard.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { getDb } from "../../db/client.ts";
import { upsertFeedback } from "../../db/message-feedback.ts";
import { createThread } from "../../db/threads.ts";
import { activityLog } from "../../observability/activity-log.ts";
import { createZoneMiddleware } from "../../auth/zone-middleware.ts";
import type { AuthConfig } from "../../auth/mode.ts";
import { __resetAuditDedupForTest } from "../../auth/audit.ts";
import { __setAuthPolicyForTest } from "../../auth/policy.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { Identity } from "../../auth/introspect.ts";
import { createChatRoutes } from "../../chat/routes.ts";
import { createDashboardRoutes } from "../routes.ts";
import { assembleUsageReport, conversationHref, USAGE_DEPS, type UsageReport } from "../usage-report.ts";
import { renderConversationPage, renderUsagePage } from "../views/usage-page.ts";

setupTestDb();
beforeAll(async () => {
  await activityLog.loadFromDb(); // the audit row persists only after this
});
beforeEach(() => {
  __resetAuditDedupForTest();
  __setAuthPolicyForTest({ mode: "entra", authenticating: true });
});
afterEach(() => __setAuthPolicyForTest(null));

const CONFIG = { profile: "nais", chatTextRetention: { days: 90, refused: null }, tracingRetentionDays: 7 } as Config;
const ENTRA = { mode: "entra", local: null, allowedOrigins: [] } as unknown as AuthConfig;

/** The pod's routes behind the real zone middleware, as one signed-in person; null is an instance with auth off. */
function appAs(role: AuthRole | null, userId = "op"): Hono {
  const app = new Hono();
  if (role) {
    app.use("*", async (c, next) => {
      c.set("role", role);
      c.set("identity", { userId, displayName: userId, navIdent: null, oid: null, provider: "entra", expiresAt: null } as Identity);
      await next();
    });
    app.use("*", createZoneMiddleware(ENTRA, { wikiReadSlice: true }));
  }
  app.route("/chat", createChatRoutes([], CONFIG));
  app.route("/", createDashboardRoutes(CONFIG));
  return app;
}
const read = async (path: string, app = appAs("admin")) => (await app.request(path)).text();

const EVIL = `<img src=x onerror=alert(1)> & "quoted" [link](javascript:alert(2))`;

interface Planted { id: string; threadId: string; questionId: string; threadName: string }
/** One voted-down turn by `owner`. */
async function votedTurn(owner: string, question = "Q", answer = "A", bot = "bot1"): Promise<Planted> {
  const threadName = `case of ${crypto.randomUUID()}`;
  const thread = await createThread(owner, bot, threadName);
  const add = async (role: string, content: string, secondsAgo: number) =>
    (await getDb()`INSERT INTO messages (user_id, username, bot_name, role, content, thread_id, created_at)
      VALUES (${owner}, ${`${owner} Nameson`}, ${bot}, ${role}, ${content}, ${thread.id}, now() - make_interval(secs => ${secondsAgo})) RETURNING id`)[0]!.id as string;
  const questionId = await add("user", question, 10);
  const id = await add("assistant", answer, 5);
  await upsertFeedback({ messageId: id, userId: owner, source: "web", value: -1 });
  return { id, threadId: thread.id, questionId, threadName };
}

async function auditRows(want: number): Promise<unknown[][]> {
  let rows: Record<string, Record<string, unknown>>[] = [];
  for (let i = 0; i < 60; i++) {
    rows = (await getDb()`SELECT metadata FROM activity_log WHERE metadata ? 'audit'`) as never;
    if (rows.length >= want) break;
    await Bun.sleep(25); // `push` writes fire-and-forget
  }
  return rows.map(({ metadata: m }) => [m!.audit, m!.reader, m!.route, m!.owner ?? null, m!.kind ?? null]).sort();
}

describe("who may read it", () => {
  test("role `user` is refused on all three addresses, also in the person's own conversation", async () => {
    const { threadId } = await votedTurn("user-one");
    const app = appAs("user", "user-one");
    for (const path of ["/usage", "/api/usage", `/usage/conversation/${threadId}`]) {
      const res = await app.request(path);
      expect(`${path} ${res.status}`).toBe(`${path} 403`);
      expect(await res.json()).toEqual({ error: "forbidden", reason: "admin-only route" });
    }
  });

  test("an admin reads all three, uncached, and each read is logged once: a conversation with its owner", async () => {
    const { threadId } = await votedTurn("user-one");
    const app = appAs("admin");
    const paths = ["/usage", "/api/usage", `/usage/conversation/${threadId}`];
    for (const path of [...paths, ...paths]) {
      const res = await app.request(path);
      expect([path, res.status, res.headers.get("cache-control")]).toEqual([path, 200, "no-store"]);
    }
    expect(await auditRows(3)).toEqual([
      ["admin-collection-read", "op", "/api/usage", null, null],
      ["admin-collection-read", "op", "/usage", null, null],
      ["admin-passthrough", "op", paths[2], "user-one", "thread"],
    ]);
  });

  test("a wrong id, an unknown one and a conversation without a thumbs-down are one 404, and log no read of anybody", async () => {
    const { threadId } = await votedTurn("user-one");
    await getDb()`DELETE FROM message_feedback`;
    const bodies = new Set<string>();
    for (const id of [threadId, crypto.randomUUID(), "nonsense"]) {
      const res = await appAs("admin").request(`/usage/conversation/${id}`);
      expect([res.status, res.headers.get("cache-control")]).toEqual([404, "no-store"]);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    await Bun.sleep(100);
    expect(await auditRows(0)).toEqual([]);
  });

  test("the page says a visit is logged only where one is", async () => {
    for (const [mode, says] of [["entra", true], ["local", false], ["off", false]] as const) {
      __setAuthPolicyForTest({ mode });
      expect([mode, (await read("/usage")).includes("A visit to this page is logged")]).toEqual([mode, says]);
    }
  });
});

describe("the page", () => {
  test("neither the page nor its JSON holds a person, a message or its time; the link leads to the conversation", async () => {
    const t = await votedTurn("user-one", "the private question", "the private answer");
    const at = new Date(Date.now() - 2 * 86_400_000);
    at.setUTCHours(8, 41, 23, 456);
    await getDb()`UPDATE messages SET created_at = ${at} WHERE id = ${t.questionId}`;
    await getDb()`UPDATE messages SET created_at = ${at}::timestamptz + interval '1 second' WHERE id = ${t.id}`;
    await getDb()`DELETE FROM message_feedback`; // its trigger stamps an update with now()
    await getDb()`INSERT INTO message_feedback (message_id, user_id, source, value, created_at, updated_at) VALUES (${t.id}, 'user-one', 'web', -1, ${at}, ${at})`;
    await getDb()`INSERT INTO messages (user_id, bot_name, role, source, content, created_at) VALUES ('user-one', 'bot1', 'assistant', 'failure:busy', 'the private failure', ${at})`;
    await getDb()`INSERT INTO traces (trace_id, parent_id, name, user_id, username, bot_name, created_at, attributes)
      VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, 'search', 'user-one', 'user-one Nameson', 'bot1', ${at}, ${getDb().json({ toolName: "search", input: "the private input", output: "x" })})`;
    const oslo = (opts: Intl.DateTimeFormatOptions, locale = "sv-SE") => new Intl.DateTimeFormat(locale, { timeZone: "Europe/Oslo", ...opts }).format(at);
    const clock = oslo({ hour: "2-digit", minute: "2-digit" });
    const secret = ["user-one", "Nameson", "the private", t.threadName, t.id, t.questionId, String(at.getTime()), at.toISOString().slice(0, 16)];
    const html = await read("/usage");
    const data = await read("/api/usage");
    expect(secret.filter((x) => html.includes(x) || data.includes(x))).toEqual([]);
    expect([html.replace(/as of [^<]*/, "").includes(clock), data.includes(clock)]).toEqual([false, false]);

    const day = oslo({ year: "numeric", month: "2-digit", day: "2-digit" });
    const href = `/usage/conversation/${t.threadId}#m2`;
    const r = JSON.parse(data) as UsageReport;
    expect(r.thumbsDown).toEqual({ total: 1, answers: [{ botName: "bot1", votedOn: day, conversation: href }] });
    expect([r.users!.from, r.turns!.from, r.turns!.failedFrom, r.tools!.from]).toEqual([day, day, day, day]);
    expect(html).toContain(`<a href="${href}" aria-label="Open the conversation with bot1, voted ${oslo({ day: "numeric", month: "short" }, "en-GB")}">Open</a>`);
    const conversation = await read(`/usage/conversation/${t.threadId}`);
    expect(conversation).toContain("the private question");
    expect(conversation).toMatch(/id="m2">\s*<h2 class="us-msg-head">Answer · [^<]*<span class="us-vote">/);
  });

  test("bot and tool names are escaped", async () => {
    await votedTurn("user-one", "Q", "A", EVIL);
    await getDb()`INSERT INTO traces (trace_id, parent_id, name, bot_name, attributes) VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, ${EVIL}, ${EVIL}, ${getDb().json({ toolName: "t", output: "x" })})`;
    const html = await read("/usage");
    expect(html).not.toContain("<img src=x");
    // The vote's cell and its link's name, the tool and its bot.
    expect(html.split("&lt;img src=x").length - 1).toBe(4);
  });

  test("the conversation page escapes every kind of message and the bot's name", async () => {
    const { threadId } = await votedTurn("user-one", EVIL, EVIL, EVIL);
    for (const [role, source] of [["peer", null], ["assistant", "failure:busy"], ["assistant", "watcher:email"]] as const) {
      await getDb()`INSERT INTO messages (user_id, bot_name, role, source, content, thread_id) VALUES ('user-one', 'b', ${role}, ${source}, ${EVIL}, ${threadId})`;
    }
    const html = await read(`/usage/conversation/${threadId}`);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain(`href="javascript:`);
    expect(html.split("&lt;img src=x").length - 1).toBe(6);
  });

  test("a long conversation links to its other pages, and a vote on a later page links there", () => {
    expect(conversationHref("t", 200)).toBe("/usage/conversation/t#m200");
    expect(conversationHref("t", 201)).toBe("/usage/conversation/t?page=2#m201");
    const links = (page: number, pages: number) => [...renderConversationPage({ botName: "b", messages: [], page, pages }, null).matchAll(/href="\?page=(\d+)"/g)].map((m) => m[1]);
    expect([links(1, 1), links(1, 3), links(2, 3), links(3, 3)]).toEqual([[], ["2", "2"], ["1", "3", "1", "3"], ["2", "2"]]);
  });

  test("an empty instance says there is nothing kept, and shows no number", async () => {
    const html = await read("/usage");
    expect(html).not.toContain(`class="us-num`);
    expect(html.match(/class="us-empty"/g)).toHaveLength(4);
    expect(html).toContain("Messages are deleted after 90 days.");
  });

  test("the pod's menu links it, every table has its heading as name, and the limits of the numbers are said", async () => {
    await votedTurn("user-one");
    await getDb()`INSERT INTO traces (trace_id, parent_id, name, attributes) VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, 't', ${getDb().json({ toolName: "t", output: "x" })})`;
    const html = await read("/usage");
    expect(html).toContain(`<a href="/usage" class="nav-dropdown-item active">Usage</a>`);
    const named = [...html.matchAll(/<table class="us-table" aria-labelledby="([^"]+)"/g)].map((m) => m[1]!);
    expect(named).toEqual(["users-h", "turns-h", "thumbs-down-h", "tools-h"]);
    for (const id of named) expect(html).toContain(`<h2 id="${id}">`);
    expect(html).toContain("can have two user ids and then counts as two");
    expect(html).toContain("A chat turn that failed stores no tool calls");
  });
});

describe("what a number may claim", () => {
  const DAY = 86_400_000;
  const START = Date.UTC(2026, 11, 20, 23); // Monday 21 December, 00:00 in Oslo
  const base: UsageReport = { generatedAt: START + 1.5 * DAY, messageDays: 90, traceDays: 7, users: null, turns: null, thumbsDown: { total: 0, answers: [] }, tools: { from: null, total: 0, tools: [] }, errors: [] };
  const render = (r: Partial<UsageReport>) => renderUsagePage({ ...base, ...r }, { role: null, logged: false });
  const day = (n: number, turns: number, failed: number) => ({ day: "", startsAt: START + n * DAY, endsAt: START + (n + 1) * DAY, turns, failed });
  const cells = (html: string, id: string) =>
    [...html.slice(html.indexOf(`id="${id}"`)).split("</section>")[0]!.matchAll(/<tr><th scope="row">.*?<\/tr>/g)]
      .map((m) => m[0].replace(/<\/t[dh]>/g, "|").replace(/<[^>]+>/g, "").trim());

  test("a day before the oldest message reads «no data», the day it falls on says since when, a later zero is 0", () => {
    const html = render({ turns: { from: "2026-12-19", failedFrom: "2026-12-20", days: [day(-3, 0, 0), day(-2, 4, 0), day(-1, 3, 0), day(0, 0, 0), day(1, 7, 1)] } });
    expect(cells(html, "turns")).toEqual([
      "Tue 22 Dec so far|7|1|",
      "Mon 21 Dec|0|0|",
      "Sun 20 Dec|3|0 since 20 Dec|",
      "Sat 19 Dec|4 since 19 Dec|no data|",
      "Fri 18 Dec|no data|no data|",
    ]);
    expect(html).toContain("Failed turns are known from 20 Dec 2026.");
    expect(render({ turns: { from: "2026-12-21", failedFrom: "2026-12-21", days: [] } })).not.toContain("Failed turns are known");
    const never = render({ turns: { from: "2026-12-19", failedFrom: null, days: [day(0, 5, 0)] } });
    expect(cells(never, "turns")).toEqual(["Mon 21 Dec|5|no data|"]);
    expect(never).toContain("It is not known since when this instance stores failed turns");
  });

  test("the same for weeks", () => {
    const week = (n: number, users: number) => ({ day: "", startsAt: START + n * 7 * DAY, endsAt: START + (n + 1) * 7 * DAY, users });
    expect(cells(render({ users: { from: "2026-12-16", weeks: [week(-2, 0), week(-1, 12), week(0, 0)] } }), "users"))
      .toEqual(["21 Dec – 27 Dec so far|0|", "14 Dec – 20 Dec|12 since 16 Dec|", "7 Dec – 13 Dec|no data|"]);
  });

  test("a tool with no stored result has no failed count; no bot and no real tool are said in words", () => {
    const tool = (tool: string | null, botName: string | null, calls: number, failed: number, empty: number, unknown: number, unjudged: number) => ({ tool, botName, calls, failed, empty, unknown, unjudged });
    const html = render({ tools: { from: "2026-12-21", total: 6, tools: [tool("a", "bot1", 3, 0, 2, 1, 1), tool("b", null, 2, 0, 0, 2, 2), tool("c", "bot1", 3, 1, 0, 2, 0), tool("d", "bot1", 1, 1, 0, 0, 0), tool("e", "bot1", 2, 0, 0, 2, 0), tool(null, "bot1", 1, 0, 0, 0, 0)] } });
    expect(cells(html, "tools")).toEqual(["a|bot1|3|0|2|1|", "b|none|2|no data|no data|2|", "c|bot1|3|1|no data|2|", "d|bot1|1|1|0|0|", "e|bot1|2|0|no data|2|", "a name that may be no tool|bot1|1|0|0|0|"]);
    expect(html).toContain("The oldest call here is from 21 Dec.");
  });

  test("a read that fails is named and says so; the others still show", async () => {
    const report = await assembleUsageReport(CONFIG, { ...USAGE_DEPS, getActiveUsersPerWeek: async () => { throw new Error("down"); } });
    expect([report.users, report.errors, report.tools]).toEqual([null, ["users"], { from: null, total: 0, tools: [] }]);
    expect(render(report).match(/This part could not be read/g)).toHaveLength(1);
  });
});

describe("whose vote it is", () => {
  const cast = async (who: string | null, role: AuthRole, messageId: string, value: 1 | -1 | null) => {
    const res = await appAs(who ? role : null, who ?? "").request("/chat/feedback", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId, value }),
    });
    return [res.status, await res.text()];
  };
  const stored = async () => (await getDb()`SELECT user_id, value FROM message_feedback`).map((r) => [r.user_id, r.value]);

  test("with logins only the person who asked votes: an admin gets a missing message's 404", async () => {
    const { id } = await votedTurn("user-one");
    await getDb()`DELETE FROM message_feedback`;
    const missing = await cast("user-one", "user", crypto.randomUUID(), -1);
    expect(missing[0]).toBe(404);
    for (const role of ["admin", "user"] as const) expect(await cast("op", role, id, -1)).toEqual(missing);
    expect(await stored()).toEqual([]);
    expect((await cast("user-one", "user", id, -1))[0]).toBe(200);
    expect(await cast("op", "admin", id, null)).toEqual(missing);
    expect(await stored()).toEqual([["user-one", -1]]);
    expect((await cast("user-one", "admin", id, null))[0]).toBe(200);
    expect(await stored()).toEqual([]);
  });

  test("with auth off, and for an instance's one pinned user, a vote works as before", async () => {
    const { id } = await votedTurn("user-one");
    __setAuthPolicyForTest({ mode: "local", authenticating: true, pinnedUserId: "op" });
    expect([(await cast("op", "admin", id, 1))[0], (await cast("op", "user", id, 1))[0]]).toEqual([200, 404]);
    __setAuthPolicyForTest(null);
    expect((await cast(null, "user", id, 1))[0]).toBe(200);
  });
});
