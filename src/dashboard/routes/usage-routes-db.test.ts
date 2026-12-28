/**
 * `/usage`, its JSON and the conversation page over the pod's route set, behind
 * the real zone middleware and the real ownership guard.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { BotConfig } from "../../bots/config.ts";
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
import { chatState } from "../../chat/state.ts";
import { hivemindManager } from "../../hivemind/manager.ts";
import { createDashboardRoutes } from "../routes.ts";
import { assembleUsageReport, USAGE_DEPS, type UsageReport } from "../usage-report.ts";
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
  app.route("/chat", createChatRoutes([{ name: "bot1", dir: "/nowhere" } as BotConfig], CONFIG));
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
      const html = await read("/usage");
      expect([mode, html.includes("A visit to this page is logged"), html.includes("visits are logged")]).toEqual([mode, says, says]);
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
    const next = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(at.getTime() + 86_400_000); // a stored failure is proof from the day after it
    const href = `/usage/conversation/${t.threadId}?answer=${createHash("sha256").update(`usage-answer:${t.id}`).digest("hex").slice(0, 32)}#answer`;
    const r = JSON.parse(data) as UsageReport;
    expect(r.thumbsDown).toEqual({ total: 1, answers: [{ botName: "bot1", votedOn: day, conversation: href }] });
    expect([r.users!.from, r.turns!.from, r.turns!.failedFrom, r.tools!.from]).toEqual([day, day, next, day]);
    expect(html).toContain(`<a href="${href}" aria-label="Open the conversation with bot1, voted ${oslo({ day: "numeric", month: "short" }, "en-GB")}">Open</a>`);
    const conversation = await read(`/usage/conversation/${t.threadId}`);
    expect(conversation).toContain("the private question");
    expect(conversation).toMatch(/<article class="us-msg us-voted">\s*<h2 class="us-msg-head">Answer · [^<]*<span class="us-vote">/);
  });

  test("bot and tool names are escaped", async () => {
    await votedTurn("user-one", "Q", "A", EVIL);
    await getDb()`INSERT INTO traces (trace_id, parent_id, name, bot_name, attributes) VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, ${EVIL}, ${EVIL}, ${getDb().json({ toolName: "t", output: "[]" })})`;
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

  test("a long conversation links to its other pages", () => {
    const links = (page: number, pages: number) => [...renderConversationPage({ botName: "b", messages: [{ createdAt: 0 } as never], page, pages, votedPages: [], answerPage: null }, null).matchAll(/href="\?page=(\d+)"/g)].map((m) => m[1]);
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
    await getDb()`INSERT INTO traces (trace_id, parent_id, name, attributes) VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, 't', ${getDb().json({ toolName: "t", output: "[]" })})`;
    const html = await read("/usage");
    expect(html).toContain(`<a href="/usage" class="nav-item active" aria-current="page">Usage<`);
    const named = [...html.matchAll(/<table class="us-table" aria-labelledby="([^"]+)"/g)].map((m) => m[1]!);
    expect(named).toEqual(["users-h", "turns-h", "thumbs-down-h", "tools-h"]);
    for (const id of named) expect(html).toContain(`<h2 id="${id}">`);
    // The limits are in the header's panel, one line per part is above each table.
    const help = html.split(`id="pghdrHelp"`)[1]!.split("</div>")[0]!;
    for (const says of [
      "can have two user ids and then counts as two", "A chat turn that failed stores no tool calls", "Messages are deleted after 90 days",
      "their newest vote on an answer", "muninn was restarted in the middle of it", "a voice message could not be turned into text",
      "just before midnight and its failure after it", "older than the 7 days a trace is kept", "sent on to another agent",
    ]) expect([says, help.includes(says)]).toEqual([says, true]);
    expect(html).toContain("muninn-help-usage");
    const notes = [...html.matchAll(/<p class="us-sub">(.*?)<\/p>/g)].map((m) => m[1]!);
    expect(notes).toHaveLength(4);
    expect(notes.filter((n) => n.length > 160)).toEqual([]);
  });
});

describe("the link from a thumbs-down", () => {
  const T0 = Date.UTC(2026, 10, 2, 9); // 2 November, 10:00 in Oslo
  /** A thread of `user-one` whose messages are a minute apart; a content starting with "Q" is a question, a `👎` one is voted down. */
  async function talk(contents: string[]): Promise<string> {
    const { id } = await createThread("user-one", "bot1", `t ${crypto.randomUUID()}`);
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, thread_id, created_at)
      SELECT 'user-one', 'bot1', CASE WHEN c LIKE 'Q%' THEN 'user' ELSE 'assistant' END, c, ${id}, ${new Date(T0)}::timestamptz + (n - 1) * interval '1 minute'
      FROM unnest(${contents}::text[]) WITH ORDINALITY AS u(c, n)`;
    await getDb()`INSERT INTO message_feedback (message_id, user_id, source, value, updated_at)
      SELECT id, 'user-one', 'web', -1, created_at FROM messages WHERE thread_id = ${id} AND content LIKE '👎%'`;
    return id;
  }
  /** What the retention sweep leaves: the oldest `n` are gone. */
  const sweep = (threadId: string, n: number) =>
    getDb()`DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE thread_id = ${threadId} ORDER BY created_at LIMIT ${n})`;
  /** The links on `/usage`, the oldest vote first. */
  const links = async () => (JSON.parse(await read("/api/usage")) as UsageReport).thumbsDown!.answers.map((a) => a.conversation!).reverse();
  const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  /** The message a browser scrolls to: the one that holds the first element with the fragment's id. */
  async function landsOn(href: string): Promise<string | null> {
    const html = await read(href.split("#")[0]!);
    const at = html.indexOf(` id="${href.split("#")[1]}"`);
    if (at < 0) return null;
    const from = html.lastIndexOf("<article", at);
    return from < 0 ? "not a message" : text(html.slice(from, html.indexOf("</article>", at))).match(/(Q|👎 A|A)\d+/)![0];
  }
  const long = (n: number, voted: number[]) => Array.from({ length: n }, (_, i) => voted.includes(i + 1) ? `👎 A${i + 1}` : i % 2 ? `A${i + 1}` : `Q${i + 1}`);

  test("reaches its own answer after older messages are swept and newer ones added, or says the answer is gone", async () => {
    const id = await talk(long(8, [4, 6]));
    const [first, second] = await links();
    expect([await landsOn(first!), await landsOn(second!)]).toEqual(["👎 A4", "👎 A6"]);
    // Both votes are on the page, one of them is the link's.
    expect(await read(first!.split("#")[0]!)).toMatch(/^(?:(?!the answer you opened)[^])*👎 thumbs-down<\/span> · the answer you opened<\/h2>(?:(?!the answer you opened)[^])*👎 A4(?:(?!the answer you opened)[^])*$/);
    await sweep(id, 2);
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, thread_id) VALUES ('user-one', 'bot1', 'user', 'Q99', ${id})`;
    expect([await landsOn(first!), await landsOn(second!)]).toEqual(["👎 A4", "👎 A6"]);
    await sweep(id, 2);
    expect([await landsOn(first!), await landsOn(second!)]).toEqual([null, "👎 A6"]);
    expect(text(await read(first!.split("#")[0]!))).toContain("The answer you opened is not here any more: it is deleted, or its thumbs-down is taken back.");
    expect(await read(second!.split("#")[0]!)).not.toContain("not here any more");
    // The vote taken back instead of the answer deleted; another one still opens the conversation.
    await getDb()`INSERT INTO message_feedback (message_id, user_id, source, value) SELECT id, 'user-one', 'web', -1 FROM messages WHERE thread_id = ${id} AND content = 'A8'`;
    await getDb()`DELETE FROM message_feedback WHERE message_id = (SELECT id FROM messages WHERE thread_id = ${id} AND content = '👎 A6')`;
    expect(await landsOn(second!)).toBeNull();
    expect(text(await read(second!.split("#")[0]!))).toContain("not here any more");
    await getDb()`DELETE FROM message_feedback`;
    expect(text(await read(second!.split("#")[0]!))).toContain("The conversation or the answer is deleted, the vote is taken back, or the link is wrong.");
  });

  test("finds the page its answer is on, whatever page that was before", async () => {
    const id = await talk(long(210, [150, 204]));
    const [first, second] = await links();
    expect([await landsOn(first!), await landsOn(second!)]).toEqual(["👎 A150", "👎 A204"]);
    await sweep(id, 10);
    expect([await landsOn(first!), await landsOn(second!)]).toEqual(["👎 A150", "👎 A204"]);
  });

  test("no id a message brings is one of the page's own or another message's, and its own links still work", async () => {
    const ids = `<Fold id="m4" title="F">\nx\n</Fold>\n\n<Fold id="answer" title="F">\nx\n</Fold>\n\n<Fold id="themetoggle" title="F">\nx\n</Fold>\n\n<DecisionLog>\n- **m2** chosen\n- **D3** instead of [m2](#m2)\n</DecisionLog>`;
    await talk(["Q1", `A2 ${ids}`.replace(" ", "\n\n"), "Q3", `👎 A4\n\n${ids}`]);
    const [href] = await links();
    expect(await landsOn(href!)).toBe("👎 A4");
    const html = await read(href!.split("#")[0]!);
    const all = [...html.matchAll(/<[a-z][^>]*? id="([^"]*)"/g)].map((m) => m[1]!);
    expect(all.filter((x, i) => all.indexOf(x) !== i)).toEqual([]);
    const articles = html.split("<article").slice(1).map((a) => a.split("</article>")[0]!);
    const within = articles.map((a) => [...a.matchAll(/href="#([^"]*)"/g)].map((m) => a.includes(` id="${m[1]}"`)));
    expect(within).toEqual([[], [true, true, true], [], [true, true, true]]);
  });

  test("the page says from when its messages are, and claims no loss", async () => {
    const id = await talk(long(6, [6]));
    const [href] = await links();
    const page = async () => text(await read(href!.split("#")[0]!));
    const says = (time: string) => `The oldest message shown is from 2 Nov 2026 ${time}. Earlier messages, if there were any, are not shown here.`;
    expect(await page()).toContain(says("10:00"));
    // A row from before threads existed: /chat shows it in `main`, and nothing is deleted.
    await getDb()`UPDATE threads SET name = 'main' WHERE id = ${id}`;
    await getDb()`INSERT INTO messages (user_id, bot_name, role, content, created_at) VALUES ('user-one', 'bot1', 'user', 'old', ${new Date(T0 - 86_400_000)})`;
    expect(await page()).toContain(says("10:00"));
    expect(await page()).not.toContain("deleted");
    expect(await page()).not.toContain("Answers with a thumbs-down are on");
    expect((await page()).split("the answer you opened")).toHaveLength(2);
    await sweep(id, 3);
    expect(await page()).toContain(says("10:03"));
    const usage = text(await read("/usage"));
    expect(usage).not.toContain("the whole conversation");
    expect(usage).toContain("The link opens what is kept of the conversation, at that answer.");
  });

  test("a conversation of more than one page says which pages have a thumbs-down and where the opened answer is", async () => {
    const id = await talk(long(450, [204, 410]));
    const [first] = await links();
    const path = first!.split("#")[0]!;
    const base = `/usage/conversation/${id}`;
    const says = "The answer you opened is on page 2 . Answers with a thumbs-down are on page 2 and page 3 .";
    expect(text(await read(path))).toContain(says);
    const third = await read(path)
      .then((html) => [...html.matchAll(/<a href="([^"]*)">Newer messages/g)][0]![1]!.replaceAll("&amp;", "&"));
    const next = await read(base + third);
    expect(text(next)).toContain("Page 3 of 3");
    expect(text(next)).not.toContain("The oldest message shown"); // page 1 has older ones
    expect(text(next)).toContain(says);
    const back = next.match(/you opened is on <a href="([^"]*)"/)![1]!;
    expect(await landsOn(base + back)).toBe("👎 A204");
    const plain = text(await read(base));
    expect(plain).toContain("Page 1 of 3");
    expect(plain).toContain("Answers with a thumbs-down are on page 2 and page 3 .");
    expect(plain).not.toContain("you opened");
    expect(await read(`${base}?answer=`)).toBe(await read(base));
  });

  test("an answer that is no token of ours is the page for an answer that is gone, never an error", async () => {
    const id = await talk(long(6, [6]));
    const token = (await links())[0]!.match(/answer=([0-9a-f]{32})#/)![1]!;
    const open = async (answer: string) => {
      const res = await appAs("admin").request(`/usage/conversation/${id}?answer=${answer}`);
      return [answer, res.status, text(await res.text())];
    };
    const [, , gone] = await open("0".repeat(32));
    expect(gone).toContain("The answer you opened is not here any more");
    for (const answer of ["%00", `%00${token}`, "x", token.toUpperCase(), token.slice(1), `${token}0`, `${token}%0A`, `${token}%00`, encodeURIComponent(EVIL)]) {
      expect(await open(answer)).toEqual([answer, 200, gone!]);
    }
  });
});

describe("what a number may claim", () => {
  const DAY = 86_400_000;
  const START = Date.UTC(2026, 11, 20, 23); // Monday 21 December, 00:00 in Oslo
  const base: UsageReport = { generatedAt: START + 1.5 * DAY, messageDays: 90, traceDays: 7, users: null, turns: null, thumbsDown: { total: 0, answers: [] }, tools: { from: null, total: 0, clean: 0, undecided: 0, tools: [] }, errors: [] };
  const render = (r: Partial<UsageReport>) => renderUsagePage({ ...base, ...r }, { role: null, logged: false });
  const day = (n: number, turns: number, failed: number) => ({ day: "", startsAt: START + n * DAY, endsAt: START + (n + 1) * DAY, turns, failed });
  const cells = (html: string, id: string) =>
    [...html.slice(html.indexOf(`id="${id}"`)).split("</section>")[0]!.matchAll(/<tr role="row"><th scope="row".*?<\/tr>/g)]
      .map((m) => m[0].replace(/<\/t[dh]>/g, "|").replace(/<[^>]+>/g, "").trim());

  test("a day before the oldest message reads «no data», its own day is no part of one, a later zero is 0", () => {
    const html = render({ turns: { from: "2026-12-19", failedFrom: "2026-12-20", days: [day(-3, 0, 0), day(-2, 4, 0), day(-1, 3, 0), day(0, 0, 0), day(1, 7, 1)] } });
    expect(cells(html, "turns")).toEqual([
      "Tue 22 Dec so far|7|1|",
      "Mon 21 Dec|0|0|",
      "Sun 20 Dec|3|0|",
      "Sat 19 Dec|4|no data|",
      "Fri 18 Dec|no data|no data|",
    ]);
    expect(html).toContain("Failed turns are known from 20 Dec 2026.");
    // A failure stored on the day of the upgrade: what failed before it that day is not known.
    const upgraded = render({ turns: { from: "2026-12-19", failedFrom: "2026-12-21", days: [day(-2, 5, 0), day(-1, 4, 1), day(0, 2, 0)] } });
    expect(cells(upgraded, "turns")).toEqual(["Mon 21 Dec|2|0|", "Sun 20 Dec|4|1 partly known|", "Sat 19 Dec|5|no data|"]);
    expect(upgraded).toContain("Failed turns are known from 21 Dec 2026.");
    expect(render({ turns: { from: "2026-12-21", failedFrom: "2026-12-21", days: [] } })).not.toContain("Failed turns are known");
    const never = render({ turns: { from: "2026-12-19", failedFrom: null, days: [day(0, 5, 0)] } });
    expect(cells(never, "turns")).toEqual(["Mon 21 Dec|5|no data|"]);
    expect(never).toContain("It is not known since when this instance stores failed turns");
  });

  test("the same for weeks", () => {
    const week = (n: number, users: number) => ({ day: "", startsAt: START + n * 7 * DAY, endsAt: START + (n + 1) * 7 * DAY, users });
    expect(cells(render({ users: { from: "2026-12-16", weeks: [week(-2, 0), week(-1, 12), week(0, 0)] } }), "users"))
      .toEqual(["21 Dec – 27 Dec so far|0|", "14 Dec – 20 Dec|12 since 16 Dec|", "7 Dec – 13 Dec|no data|"]);
    // A week whose Monday is the oldest day kept is whole; from Tuesday on it is not.
    expect(cells(render({ users: { from: "2026-12-14", weeks: [week(-1, 12)] } }), "users")).toEqual(["14 Dec – 20 Dec|12|"]);
    expect(cells(render({ users: { from: "2026-12-15", weeks: [week(-1, 12)] } }), "users")).toEqual(["14 Dec – 20 Dec|12 since 15 Dec|"]);
    // The deletion is in the middle of the first week, and the oldest row kept is from the second.
    expect(cells(render({ messageDays: 10, users: { from: "2026-12-07", weeks: [week(-2, 5), week(-1, 12)] } }), "users"))
      .toEqual(["14 Dec – 20 Dec|12|", "7 Dec – 13 Dec|5 partly deleted|"]);
  });

  test("a day the deletion has reached the middle of says so, and only that one", () => {
    const turns = { from: "2026-12-19", failedFrom: "2026-12-19", days: [day(-2, 4, 1), day(-1, 3, 0)] };
    expect(cells(render({ messageDays: 3, turns }), "turns")).toEqual(["Sun 20 Dec|3|0|", "Sat 19 Dec|4 partly deleted|1 partly deleted|"]);
    expect(cells(render({ messageDays: null, turns }), "turns")).toEqual(["Sun 20 Dec|3|0|", "Sat 19 Dec|4|1|"]);
  });

  test("every part of a table has its role, which the phone's layout would take away", () => {
    const html = render({ tools: { from: "2026-12-21", total: 1, clean: 0, undecided: 0, tools: [{ tool: "a", botName: "b", calls: 1, failed: 1, empty: 0, unknown: 0, unjudged: 0 }] } });
    const roles: Record<string, string> = {};
    const table = html.split(`id="tools"`)[1]!.match(/<table.*<\/table>/s)![0];
    for (const [, tag, attrs] of table.matchAll(/<(table|thead|tbody|tr|th|td)\b([^>]*)>/g)) {
      const key = `${tag}${attrs!.match(/ scope="\w+"/)?.[0] ?? ""}`;
      const role = attrs!.match(/ role="(\w+)"/)?.[1] ?? "none";
      if (roles[key] !== role) roles[key] = `${roles[key] ?? ""}${role}`; // two different ones on one tag are joined
    }
    expect(roles).toEqual({ table: "table", thead: "rowgroup", tbody: "rowgroup", tr: "row", 'th scope="col"': "columnheader", 'th scope="row"': "rowheader", td: "cell" });
  });

  test("links on one day are numbered from the day's first vote; a day's only link is not", () => {
    const vote = (votedOn: string, conversation: string | null = "/c") => ({ botName: "b", votedOn, conversation });
    const html = render({ thumbsDown: { total: 4, answers: [vote("2026-12-21"), vote("2026-12-21", null), vote("2026-12-21"), vote("2026-12-20")] } });
    expect([...html.matchAll(/<a href="\/c" aria-label="([^"]*)">([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([
      ["Open 3, the conversation with b, voted 21 Dec", "Open 3"], ["Open 1, the conversation with b, voted 21 Dec", "Open 1"], ["Open the conversation with b, voted 20 Dec", "Open"],
    ]);
  });

  test("tools with nothing failed and nothing empty are a number, not rows", () => {
    const tool = (tool: string, failed: number, empty: number, unknown: number) => ({ tool, botName: "b", calls: 5, failed, empty, unknown, unjudged: unknown });
    const says = (tools: ReturnType<typeof tool>[], total: number, clean: number, undecided: number) => {
      const html = render({ tools: { from: "2026-12-21", total, clean, undecided, tools } });
      return [cells(html, "tools").map((c) => c.split("|")[0]), html.split(`id="tools"`)[1]!.match(/<p class="us-sub">(.*?)<\/p>/)![1]];
    };
    expect(says([tool("a", 1, 0, 0), tool("b", 0, 1, 0), tool("c", 0, 0, 0)], 3, 1, 0)).toEqual([["a", "b"], "The last 7 days, since 21 Dec. 1 other tool had none."]);
    expect(says([tool("a", 1, 0, 0)], 1, 0, 0)[1]).toBe("The last 7 days, since 21 Dec.");
    expect(says([tool("a", 1, 0, 0)], 9, 2, 3)[1]).toBe("The last 7 days, since 21 Dec. The 1 with the most are shown, of 4. 2 other tools had none. For 3 more it is not known.");
    const none = render({ tools: { from: "2026-12-21", total: 1, clean: 1, undecided: 0, tools: [tool("c", 0, 0, 0)] } });
    expect(none).toContain(`<p class="us-empty">No tool call is known to have failed or returned nothing.</p>`);
  });

  test("a tool with no stored result has no failed count; no bot and no real tool are said in words", () => {
    const tool = (tool: string | null, botName: string | null, calls: number, failed: number, empty: number, unknown: number, unjudged: number) => ({ tool, botName, calls, failed, empty, unknown, unjudged });
    const html = render({ tools: { from: "2026-12-21", total: 6, clean: 0, undecided: 0, tools: [tool("a", "bot1", 3, 0, 2, 1, 1), tool("b", null, 2, 2, 0, 0, 0), tool("c", "bot1", 3, 1, 0, 2, 0), tool("d", "bot1", 1, 1, 0, 0, 0), tool("e", "bot1", 2, 0, 0, 2, 0), tool(null, "bot1", 1, 1, 0, 0, 0), tool("f", "bot1", 4, 0, 1, 3, 4)] } });
    expect(cells(html, "tools")).toEqual(["a|bot1|3|0|2|1|", "b|none|2|2|0|0|", "c|bot1|3|1|no data|2|", "d|bot1|1|1|0|0|", "a name that may be no tool|bot1|1|1|0|0|", "f|bot1|4|no data|1|3|"]);
    expect(html).toContain("A result counts as nothing when it is blank or only an empty list, or has a known tool's words for finding nothing, and as failed when it has a known tool's words for that; every other result without an error counts as answered, also one that found nothing and says so in another way.");
    // In a peer agent's thread a question cut off by a restart, or still running, does not count.
    expect(html).toContain("muninn was restarted in the middle of it, or a voice message");
    // Both limits of the failed turns: judged from the messages alone, and a 0 from before the restart.
    expect(html).toContain("On days older than the 7 days a trace is kept, who started a failed turn is worked out from the messages alone, which can miss one or count one too many.");
    expect(html).toContain("If muninn was started on the version that stores failed turns a day or more after its database was updated, a 0 from the days between can be false.");
    expect(html).toContain("In a thread with another agent a question counts only once the bot has answered it or failed, and of several sent before that only the last one does.");
  });

  test("a read that fails is named and says so; the others still show", async () => {
    const report = await assembleUsageReport(CONFIG, { ...USAGE_DEPS, getActiveUsersPerWeek: async () => { throw new Error("down"); } });
    expect([report.users, report.errors, report.tools]).toEqual([null, ["users"], { from: null, total: 0, clean: 0, undecided: 0, tools: [] }]);
    expect(render(report).match(/This part could not be read/g)).toHaveLength(1);
  });
});

describe("what is no turn", () => {
  test("a `>` message to a peer agent, sent as the chat sends it; a question in the same thread is one", async () => {
    const thread = await createThread("user-one", "bot1", "peer:ns/a-peer");
    await getDb()`INSERT INTO messages (user_id, username, bot_name, role, content, thread_id, from_peer_id, created_at) VALUES ('user-one', 'a-peer', 'bot1', 'peer', 'hello', ${thread.id}, 'peer-1', now() - interval '1 second')`;
    const sent: unknown[] = [];
    const client = spyOn(hivemindManager, "getClient").mockReturnValue({ isConnected: true, sendMessage: (...a: unknown[]) => { sent.push(a[1]); return true; } } as never);
    try {
      const conversation = chatState.createConversation({ type: "web", botName: "bot1", userId: "user-one", username: "One" });
      const res = await appAs("user", "user-one").request(`/chat/conversations/${conversation.id}/messages`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "> a-peer look at this", threadId: thread.id }),
      });
      expect([res.status, sent]).toEqual([202, ["look at this"]]);
    } finally {
      client.mockRestore();
    }
    const today = async () => { const r = JSON.parse(await read("/api/usage")) as UsageReport; return [r.turns!.days.at(-1)!.turns, r.users!.weeks.at(-1)!.users]; };
    expect(await today()).toEqual([0, 1]);
    await getDb()`INSERT INTO messages (user_id, username, bot_name, role, content, thread_id, created_at) VALUES ('user-one', 'One', 'bot1', 'user', 'Q', ${thread.id}, now() + interval '1 millisecond'), ('user-one', 'One', 'bot1', 'assistant', 'A', ${thread.id}, now() + interval '2 milliseconds')`;
    expect(await today()).toEqual([1, 1]);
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
