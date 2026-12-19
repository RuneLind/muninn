import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { getDb } from "../../db/client.ts";
import { upsertFeedback } from "../../db/message-feedback.ts";
import { createThread } from "../../db/threads.ts";
import { activityLog } from "../../observability/activity-log.ts";
import { createZoneMiddleware } from "../../auth/zone-middleware.ts";
import { resolveAuthConfig, type AuthConfig } from "../../auth/mode.ts";
import { __resetAuditDedupForTest } from "../../auth/audit.ts";
import { __setAuthPolicyForTest } from "../../auth/policy.ts";
import type { AuthRole } from "../../auth/role.ts";
import type { Identity } from "../../auth/introspect.ts";
import { createDashboardRoutes } from "../routes.ts";
import { assembleUsageReport, firstLine, USAGE_DEPS, type UsageReport } from "../usage-report.ts";
import { renderUsagePage } from "../views/usage-page.ts";

setupTestDb();
beforeAll(async () => {
  await activityLog.loadFromDb(); // the audit row persists only after this
});
beforeEach(() => {
  __resetAuditDedupForTest();
  __setAuthPolicyForTest({ mode: "entra" });
});
afterEach(() => __setAuthPolicyForTest(null));

const CONFIG = { profile: "nais", chatTextRetention: { days: 90, refused: null }, tracingRetentionDays: 7 } as Config;
const LOCAL = resolveAuthConfig({ MUNINN_AUTH: "local", MUNINN_LOCAL_TOKEN: "a-sufficiently-long-secret", MUNINN_LOCAL_USER: "op", MUNINN_ADMIN_IDENTS: "A123456", MUNINN_ALLOWED_ORIGINS: "https://example.test" });
const ENTRA: AuthConfig = { ...LOCAL, mode: "entra", local: null };

/** The pod's route set behind the real zone middleware, as one signed-in role. */
function appAs(role: AuthRole, userId = "op"): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("role", role);
    c.set("identity", { userId, displayName: userId, navIdent: null, oid: null, provider: "entra", expiresAt: null } as Identity);
    await next();
  });
  app.use("*", createZoneMiddleware(ENTRA, { wikiReadSlice: true }));
  app.route("/", createDashboardRoutes(CONFIG));
  return app;
}

const EVIL = `<img src=x onerror=alert(1)> & "quoted"`;

const NAME = "Kari Testperson";
const THREAD_NAME = "Case 4711 for Ola";

/** One voted-down turn by `owner`, between an earlier and a later one in its thread.
 *  Returns every id and text of the thread but the rated question and answer. */
async function votedTurn(owner: string, question: string, answer: string): Promise<{ id: string; hidden: string[] }> {
  const thread = await createThread(owner, "bot1", THREAD_NAME);
  const ids: string[] = [];
  const add = async (role: string, content: string, secondsAgo: number) => {
    const [row] = await getDb()`INSERT INTO messages (user_id, username, bot_name, role, content, thread_id, created_at)
      VALUES (${owner}, ${NAME}, 'bot1', ${role}, ${content}, ${thread.id}, now() - make_interval(secs => ${secondsAgo})) RETURNING id`;
    ids.push(row!.id as string);
    return row!.id as string;
  };
  const around = ["earlier question", "earlier answer", "later question", "later answer"];
  await add("user", around[0]!, 30);
  await add("assistant", around[1]!, 25);
  await add("user", question, 20);
  const id = await add("assistant", answer, 15);
  await add("user", around[2]!, 10);
  await add("assistant", around[3]!, 5);
  await upsertFeedback({ messageId: id, userId: owner, source: "web", value: -1 });
  return { id, hidden: [owner, NAME, thread.id, THREAD_NAME, ...ids, ...around] };
}

async function auditRows(want: number): Promise<{ text: string; metadata: Record<string, unknown> }[]> {
  for (let i = 0; i < 60; i++) {
    const rows = await getDb()`SELECT text, metadata FROM activity_log WHERE metadata ? 'audit' ORDER BY created_at`;
    if (rows.length >= want) return rows as never;
    await Bun.sleep(25); // `push` writes fire-and-forget
  }
  throw new Error(`fewer than ${want} audit rows`);
}

describe("who may read it", () => {
  test("role `user` is refused on the page and its data route, on the pod's route set", async () => {
    await votedTurn("user-one", "Q", "A");
    // The asker too: the operator's page is no back door to one's own chat.
    const app = appAs("user", "user-one");
    for (const path of ["/usage", "/api/usage"]) {
      const res = await app.request(path);
      expect(`${path} ${res.status}`).toBe(`${path} 403`);
      expect(await res.json()).toEqual({ error: "forbidden", reason: "admin-only route" });
    }
  });

  test("an admin reads both, and each visit is logged", async () => {
    await votedTurn("user-one", "Q", "A");
    const app = appAs("admin");
    for (const path of ["/usage", "/api/usage"]) expect(`${path} ${(await app.request(path)).status}`).toBe(`${path} 200`);
    expect((await auditRows(2)).map((r) => [r.metadata.audit, r.metadata.route]).sort()).toEqual([
      ["admin-collection-read", "/api/usage"], ["admin-collection-read", "/usage"],
    ]);
  });

  test("no page opens the conversation around a thumbs-down, for an admin either", async () => {
    const { id } = await votedTurn("user-one", "Q", "A");
    expect((await appAs("admin").request(`/usage/thumbs-down/${id}`)).status).toBe(404);
  });
});

describe("the page", () => {
  test("the page and its JSON hold the rated question and answer, and nothing else of the person or the thread", async () => {
    const { hidden } = await votedTurn("user-one", "the rated question", "the rated answer\nits second line");
    for (const path of ["/usage", "/api/usage"]) {
      const body = await (await appAs("admin").request(path)).text();
      expect(body).toContain("the rated question");
      expect(body).toContain("its second line");
      expect(hidden.filter((x) => body.includes(x)).map((x) => `${path}: ${x}`)).toEqual([]);
    }
  });

  test("escapes question and answer, cut and whole", async () => {
    await votedTurn("user-one", EVIL, `${EVIL}\n${EVIL}`);
    const html = await (await appAs("admin").request("/usage")).text();
    const safe = `&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot;`;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(`<div class="us-q">${safe}</div>`);
    expect(html).toContain(`<div class="us-a"><details><summary><span class="us-cut">${safe}</span></summary><div class="us-full">${safe}\n${safe}</div></details></div>`);
  });

  test("the data route carries the two texts, the bot and the day, and no id", async () => {
    await votedTurn("user-one", "<!-- research: x -->\n# Q line", "A line\na more");
    const report = (await (await appAs("admin").request("/api/usage")).json()) as UsageReport;
    expect(report.thumbsDown!.answers).toEqual([
      { botName: "bot1", votedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as never, question: "# Q line", answer: "A line\na more", noQuestion: null },
    ]);
    expect(report.users!.weeks.at(-1)!.users).toBe(1);
  });

  test("the page says what an admin sees and that the visit is logged", async () => {
    const html = await (await appAs("admin").request("/usage")).text();
    expect(html).toContain("An admin sees the one question and answer a person rated, not who asked and not the rest of the conversation. Where users sign in, a visit to this page is logged.");
  });

  test("an empty instance says there is nothing kept, and shows no number", async () => {
    const html = await (await appAs("admin").request("/usage")).text();
    expect(html).not.toContain(`class="us-num`);
    expect(html.match(/class="us-empty"/g)).toHaveLength(4);
    expect(html).toContain("Messages are deleted after 90 days.");
  });

  test("the pod's nav links it", async () => {
    expect(await (await appAs("admin").request("/usage")).text()).toContain(`<a href="/usage" class="nav-dropdown-item active">Usage</a>`);
  });
});

describe("what a number may claim", () => {
  const DAY = 86_400_000;
  const START = Date.UTC(2026, 11, 13, 23); // Monday 14 December, 00:00 in Oslo
  const base: UsageReport = { generatedAt: START + 1.5 * DAY, messageDays: 90, traceDays: 7, users: null, turns: null, thumbsDown: { total: 0, answers: [] }, tools: { from: null, total: 0, tools: [] }, errors: [] };
  const day = (n: number, turns: number, failed: number) => ({ day: "", startsAt: START + n * DAY, endsAt: START + (n + 1) * DAY, turns, failed });
  const cells = (html: string, id: string) =>
    [...html.slice(html.indexOf(`id="${id}"`)).split("</section>")[0]!.matchAll(/<tr><td.*?<\/tr>/g)]
      .map((m) => m[0].replace(/<\/td>/g, "|").replace(/<[^>]+>/g, "").trim());

  test("a day before the oldest message reads «no data», the day it falls on says since when, a later zero is 0", () => {
    const from = START - DAY + 3_600_000 * 10;
    const html = renderUsagePage({ ...base, turns: { from, failedFrom: START - 30 * DAY, days: [day(-2, 0, 4), day(-1, 3, 0), day(0, 0, 0), day(1, 7, 1)] } }, null);
    expect(cells(html, "turns")).toEqual([
      "Tue 15 Dec so far|7|1|",
      "Mon 14 Dec|0|0|",
      "Sun 13 Dec|3 since 13 Dec 10:00|0|",
      "Sat 12 Dec|no data|4|",
    ]);
  });

  test("the same for weeks", () => {
    const week = (n: number, users: number) => ({ day: "", startsAt: START + n * 7 * DAY, endsAt: START + (n + 1) * 7 * DAY, users });
    const html = renderUsagePage({ ...base, users: { from: START - 7 * DAY, weeks: [week(-2, 0), week(-1, 12), week(0, 0)] } }, null);
    expect(cells(html, "users")).toEqual(["14 Dec – 20 Dec so far|0|", "7 Dec – 13 Dec|12|", "30 Nov – 6 Dec|no data|"]);
  });

  test("a tool with no stored result has no failed count", () => {
    const html = renderUsagePage({ ...base, tools: { from: START, total: 2, tools: [{ tool: "a", calls: 3, failed: 0, empty: 2, unknown: 1 }, { tool: "b", calls: 2, failed: 0, empty: 0, unknown: 2 }] } }, null);
    expect(cells(html, "tools")).toEqual(["a|3|0|2|1|", "b|2|no data|no data|2|"]);
  });

  test("a read that fails is named and says so; the others still show", async () => {
    const report = await assembleUsageReport(CONFIG, { ...USAGE_DEPS, getActiveUsersPerWeek: async () => { throw new Error("down"); } });
    expect([report.users, report.errors, report.tools]).toEqual([null, ["users"], { from: null, total: 0, tools: [] }]);
    const html = renderUsagePage(report, null);
    expect(html.match(/This part could not be read/g)).toHaveLength(1);
  });

  test("an answer with no question to show says why", () => {
    const row = { botName: "b", votedOn: "2026-12-15", question: null, answer: "A" };
    const html = renderUsagePage({ ...base, thumbsDown: { total: 3, answers: [
      { ...row, noQuestion: "proactive" }, { ...row, noQuestion: "peer" }, { ...row, noQuestion: "unknown" },
    ] } }, null);
    expect(cells(html, "thumbs-down")).toEqual([
      "15 Dec|b|The bot wrote first; there was no question.A|",
      "15 Dec|b|Another agent asked; its text is not shown.A|",
      "15 Dec|b|The question is deleted, or cannot be told with certainty.A|",
    ]);
  });

  test("the first line skips blank lines and heading marks, and is cut at 160 characters", () => {
    expect(firstLine("\n\n## Svar på spørsmålet\nmore")).toBe("Svar på spørsmålet");
    expect(firstLine("å".repeat(161))).toBe(`${"å".repeat(160)}…`);
    expect(firstLine("å".repeat(160))).toBe("å".repeat(160));
    expect(firstLine(" \n ")).toBe("");
  });
});
