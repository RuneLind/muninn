import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env as embeddingEnv } from "@huggingface/transformers";
import { Hono } from "hono";
import { createMessageHandler } from "../../bot/handler.ts";
import { discoverAllBots } from "../../bots/config.ts";
import { createChatRoutes } from "../../chat/routes.ts";
import { chatState } from "../../chat/state.ts";
import { ensureUser } from "../../db/users.ts";
import { finishDiscussTurn, startDiscussTurn, storeDiscussAssistantMessage } from "../../db/wiki-discuss-turns.ts";
import { createSlackMessageHandler } from "../../slack/handler.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { EXPLAIN_QUESTION } from "../../wiki/discuss-bounds.ts";
import { threadUserMessage } from "../../wiki/discuss-engine.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __setModelWikiRootsForTest, __setReadonlyWikiRootsForTest } from "../../wiki/readonly.ts";
import type { Config } from "../../config.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { getDb } from "../../db/client.ts";
import { upsertFeedback } from "../../db/message-feedback.ts";
import { createThread, ensureDefaultThread, getOrCreateWikiThread } from "../../db/threads.ts";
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
    const [row] = await getDb()`INSERT INTO messages (user_id, username, bot_name, role, content, typed, thread_id, created_at)
      VALUES (${owner}, ${NAME}, 'bot1', ${role}, ${content}, ${role === "user" ? true : null}, ${thread.id}, now() - make_interval(secs => ${secondsAgo})) RETURNING id`;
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
    await votedTurn("user-one", "# Q line<!-- unseen -->", "A line\na more");
    const report = (await (await appAs("admin").request("/api/usage")).json()) as UsageReport;
    expect(report.thumbsDown!.answers).toEqual([
      { botName: "bot1", votedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as never, question: "# Q line", answer: "A line\na more", noQuestion: null },
    ]);
    expect(report.users!.weeks.at(-1)!.users).toBe(1);
  });

  test("the page says what an admin sees and that the visit is logged", async () => {
    const html = await (await appAs("admin").request("/usage")).text();
    expect(html).toContain("An admin sees the question a person typed and the answer they rated, not who asked and not the rest of the conversation. Where users sign in, a visit to this page is logged.");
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
    const from = "2026-12-13";
    const html = renderUsagePage({ ...base, turns: { from, failedFrom: "2026-11-14", days: [day(-2, 0, 4), day(-1, 3, 0), day(0, 0, 0), day(1, 7, 1)] } }, null);
    expect(cells(html, "turns")).toEqual([
      "Tue 15 Dec so far|7|1|",
      "Mon 14 Dec|0|0|",
      "Sun 13 Dec|3 since 13 Dec|0|",
      "Sat 12 Dec|no data|4|",
    ]);
  });

  test("the same for weeks", () => {
    const week = (n: number, users: number) => ({ day: "", startsAt: START + n * 7 * DAY, endsAt: START + (n + 1) * 7 * DAY, users });
    const html = renderUsagePage({ ...base, users: { from: "2026-12-09", weeks: [week(-2, 0), week(-1, 12), week(0, 0)] } }, null);
    expect(cells(html, "users")).toEqual(["14 Dec – 20 Dec so far|0|", "7 Dec – 13 Dec|12 since 9 Dec|", "30 Nov – 6 Dec|no data|"]);
  });

  test("a tool with no stored result has no failed count", () => {
    const html = renderUsagePage({ ...base, tools: { from: "2026-12-14", total: 2, tools: [{ tool: "a", calls: 3, failed: 0, empty: 2, unknown: 1 }, { tool: "b", calls: 2, failed: 0, empty: 0, unknown: 2 }] } }, null);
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
    const html = renderUsagePage({ ...base, thumbsDown: { total: 4, answers: [
      { ...row, noQuestion: "proactive" }, { ...row, noQuestion: "peer" }, { ...row, noQuestion: "composed" }, { ...row, noQuestion: "unknown" },
    ] } }, null);
    expect(cells(html, "thumbs-down")).toEqual([
      "15 Dec|b|The bot wrote first; there was no question.A|",
      "15 Dec|b|Another agent asked; its text is not shown.A|",
      "15 Dec|b|The product wrote this text; it is not shown.A|",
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

/** The real write paths: the routes and handlers that store a user row, a bot on
 *  a stub model endpoint, the vote route and the page. Invented people only. */
describe("what the person typed", () => {
  const ASKER = "user-one";
  const OTHERS_TEXT = "Reporter: Ola Testesen\nComment by Per: the customer called twice";
  const COMPOSED = "The product wrote this text; it is not shown.";
  const UNKNOWN = "The question is deleted, or cannot be told with certainty.";
  const saved = { bots: process.env.MUNINN_BOTS_DIR, jira: process.env.JIRA_BOT };
  let root = "";
  let model: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    embeddingEnv.allowRemoteModels = embeddingEnv.allowLocalModels = false; // no model download
    model = Bun.serve({
      port: 0,
      fetch: () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "the bot's answer" } }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
    });
    root = testTempDirSync(join(tmpdir(), "muninn-usage-typed-"));
    mkdirSync(join(root, "bots", "bot1"), { recursive: true });
    mkdirSync(join(root, "harbour"), { recursive: true });
    writeFileSync(join(root, "harbour", "a.md"), "---\ntitle: Harbour\n---\n\nIt opens at six.\n");
    writeFileSync(join(root, "bots", "bot1", "CLAUDE.md"), "A persona.");
    writeFileSync(join(root, "bots", "bot1", "config.json"), JSON.stringify({ connector: "openai-compat", model: "stub", baseUrl: `http://127.0.0.1:${model.port}/v1` }));
    process.env.MUNINN_BOTS_DIR = join(root, "bots");
    process.env.JIRA_BOT = "bot1";
    __setWikiRegistryForTest([{ name: "harbour", root: join(root, "harbour"), source: "extra", synthesisBot: "bot1" }]);
    __setReadonlyWikiRootsForTest([]);
    __setModelWikiRootsForTest([join(root, "harbour")]);
  });
  afterAll(() => {
    for (const [name, v] of [["MUNINN_BOTS_DIR", saved.bots], ["JIRA_BOT", saved.jira]] as const) {
      if (v === undefined) delete process.env[name];
      else process.env[name] = v;
    }
    __resetWikiRegistryForTest();
    __setReadonlyWikiRootsForTest(undefined);
    __setModelWikiRootsForTest(undefined);
    model.stop(true);
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await ensureUser({ id: ASKER, username: NAME, platform: "web" });
    await ensureDefaultThread(ASKER, "bot1");
  });

  const WRITE_CONFIG = { ...CONFIG, profile: "default", claudeModel: "stub", claudeTimeoutMs: 5000, knowledgeApiUrl: "http://127.0.0.1:1" } as Config;
  /** Every route, as a signed-in person, or nobody with auth off. */
  function site(userId: string | null, role: AuthRole = "user"): (path: string, body?: unknown) => Promise<Response> {
    const app = new Hono();
    app.use("*", async (c, next) => {
      if (userId) {
        c.set("role", role);
        c.set("identity", { userId, displayName: userId, navIdent: null, oid: null, provider: "entra", expiresAt: null } as Identity);
      }
      await next();
    });
    app.route("/chat", createChatRoutes(discoverAllBots(), WRITE_CONFIG));
    app.route("/", createDashboardRoutes(WRITE_CONFIG));
    return async (path, body) => app.request(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }
  const json = async (res: Response) => {
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    return JSON.parse(text) as Record<string, string>;
  };
  async function answerIn(threadId: string): Promise<string> {
    for (let i = 0; i < 200; i++) {
      const [row] = await getDb()`SELECT id FROM messages WHERE thread_id = ${threadId} AND role = 'assistant' AND source IS NULL ORDER BY created_at DESC LIMIT 1`;
      if (row) return row.id as string;
      await Bun.sleep(25);
    }
    throw new Error("the bot never answered");
  }
  /** /chat's own send, then the answer it got. `typed` is what the page says of its box. */
  async function send(threadId: string, text: string, typed?: boolean): Promise<string> {
    const conv = await chatState.findOrCreateBotConversation({ botName: "bot1", userId: ASKER });
    await json(await site(ASKER)(`/chat/conversations/${conv.id}/messages`, { text, threadId, skipExtractions: true, ...(typed === undefined ? {} : { typed }) }));
    return answerIn(threadId);
  }
  const pendingOf = async (threadId: string) => (await json(await site(ASKER)(`/chat/pending/${threadId}`))).text!;
  const vote = async (messageId: string) => json(await site(ASKER)("/chat/feedback", { messageId, value: -1 }));
  /** The vote, then both bodies an admin gets: the question cell, and nothing of `hidden`. */
  async function questionAfterVote(messageId: string, hidden: string[]): Promise<string> {
    await vote(messageId);
    const html = await (await appAs("admin").request("/usage")).text();
    const data = await (await appAs("admin").request("/api/usage")).text();
    for (const body of [html, data]) expect(hidden.filter((x) => body.includes(x) || body.includes(JSON.stringify(x).slice(1, -1)))).toEqual([]);
    return html.match(/<div class="us-q">(.*?)<\/div><div class="us-a">/s)![1]!.replace(/<[^>]+>/g, "");
  }

  test("a question typed in /chat is shown", async () => {
    const t = await createThread(ASKER, "bot1", "a");
    expect(await questionAfterVote(await send(t.id, "What opens at six?", true), [])).toBe("What opens at six?");
  });

  test("a Jira research turn shows neither the bot's prompt nor the issue", async () => {
    const { threadId } = await json(await site(ASKER)("/api/research/chat", { bot: "bot1", title: "ABC-1 A case", text: OTHERS_TEXT }));
    const seed = await pendingOf(threadId!);
    expect(seed).toContain("Ola Testesen");
    const shown = await questionAfterVote(await send(threadId!, seed, false), ["Ola Testesen", "the customer called twice", "Comment by Per"]);
    expect(shown).toBe(COMPOSED);
  });

  test("an Ask answer taken to chat shows neither the quoted answer nor the seed", async () => {
    const { threadId } = await json(await site(ASKER)("/api/wiki/ask/chat?wiki=harbour", { question: "When does it open?", answer: "An earlier answer naming Ola Testesen." }));
    const seed = await pendingOf(threadId!);
    expect(seed).toContain("Ola Testesen");
    expect(await questionAfterVote(await send(threadId!, seed, false), ["Ola Testesen", "When does it open?"])).toBe(COMPOSED);
  });

  test("a Jira draft turn's own line is not shown", async () => {
    const t = await createThread(ASKER, "bot1", "a");
    await json(await site(ASKER)("/api/jira/draft/from-thread", { threadId: t.id, template: "bug", depth: "skisse", extra: "leave out Ola Testesen" }));
    expect(await questionAfterVote(await answerIn(t.id), ["Ola Testesen", "Lag Jira-sak ("])).toBe(COMPOSED);
  });

  test("a research button's prompt is not shown, whatever the page says of it", async () => {
    const t = await createThread(ASKER, "bot1", "a");
    expect(await questionAfterVote(await send(t.id, "<!-- prompt:investigate -->Investigate what Ola Testesen wrote", true), ["Ola Testesen"])).toBe(COMPOSED);
    expect((await getDb()`SELECT typed FROM messages WHERE role = 'user'`).map((r) => r.typed)).toEqual([false]);
  });

  test("a send that does not say who wrote it shows no question", async () => {
    const t = await createThread(ASKER, "bot1", "a");
    expect(await questionAfterVote(await send(t.id, "Text of unknown origin"), ["unknown origin"])).toBe(UNKNOWN);
  });

  test("rows from before the field: no question, and a marked one says the product wrote it", async () => {
    const { id } = await votedTurn(ASKER, "a plain old row", "A");
    await getDb()`UPDATE messages SET typed = NULL`;
    expect(await questionAfterVote(id, ["a plain old row"])).toBe(UNKNOWN);
    await getDb()`UPDATE messages SET content = ${"<!-- research:jira -->\nthe old prompt"} WHERE content = 'a plain old row'`;
    expect(await questionAfterVote(id, ["the old prompt"])).toBe(COMPOSED);
  });

  test("a Discuss turn shows the bare question, not the selected text; a button's question says so", async () => {
    const wiki = await getOrCreateWikiThread(ASKER, "bot1", "harbour", "a.md", (s) => `harbour${s}`);
    const discuss = async (question: string, typed?: boolean) => {
      const selection = "A passage about Ola Testesen";
      const t = await startDiscussTurn({
        discussionId: wiki.id, threadId: wiki.id, wiki: "harbour", relPath: "a.md", pageHash: "h", selection, question, location: null,
        botName: "bot1", connector: "claude-cli", model: null, surface: {},
        userMessage: { userId: ASKER, botName: "bot1", content: threadUserMessage(question, selection), ...(typed === undefined ? {} : { typed }) },
      }, { staleRunningMs: 60_000 });
      const id = (await storeDiscussAssistantMessage(t.id, "the bot's answer"))!;
      await finishDiscussTurn(t.id, { endState: "done", answer: "the bot's answer" });
      return id;
    };
    const hidden = ["Ola Testesen", "&gt; A passage"];
    expect(await questionAfterVote(await discuss("Is this still so?"), hidden)).toBe("Is this still so?");
    expect(await questionAfterVote(await discuss(EXPLAIN_QUESTION), [...hidden, EXPLAIN_QUESTION])).toBe(COMPOSED);
    expect(await questionAfterVote(await discuss("a seed left in the box", false), [...hidden, "a seed left"])).toBe(COMPOSED);
  });

  const bodyWithVoteOf = async (userId: string): Promise<string> => {
    const [row] = await getDb()`SELECT id FROM messages WHERE user_id = ${userId} AND role = 'assistant' ORDER BY created_at DESC LIMIT 1`;
    await json(await site(userId)("/chat/feedback", { messageId: row!.id, value: -1 }));
    return (await appAs("admin").request("/api/usage")).text();
  };

  test("Telegram: what was typed is shown; a forwarded or an inline bot's message is not", async () => {
    const telegram = (text: string, extra: object = {}) => createMessageHandler(WRITE_CONFIG, discoverAllBots()[0]!)({
      message: { text, ...extra }, from: { id: 7, first_name: "Kari" }, chat: { id: 7 },
      reply: async () => ({ message_id: 1 }), replyWithChatAction: async () => {}, api: { sendMessage: async () => ({ message_id: 2 }), editMessageText: async () => {}, deleteMessage: async () => {} },
    } as never);
    await telegram("When does it open?");
    expect(await bodyWithVoteOf("7")).toContain("When does it open?");
    await telegram("Ola's own words", { forward_origin: { type: "user" } });
    expect(await bodyWithVoteOf("7")).not.toContain("Ola's own words");
    await telegram("from an inline bot", { via_bot: { id: 9 } });
    expect(await bodyWithVoteOf("7")).not.toContain("from an inline bot");
  });

  test("Slack: what was typed is shown", async () => {
    const t = await createThread(ASKER, "bot1", "a");
    await createSlackMessageHandler(WRITE_CONFIG, { ...discoverAllBots()[0]!, slackAllowedUserIds: [] })({ text: "When does it open?", userId: ASKER, username: "kari", platform: "slack_dm", threadId: t.id, say: async () => {}, setStatus: async () => {} } as never);
    expect(await bodyWithVoteOf(ASKER)).toContain("When does it open?");
  });

  test("a vote is cast only by the person whose answer it is: anyone else gets a missing message's 404", async () => {
    const { id } = await votedTurn(ASKER, "the private question", "the private answer");
    const stored = async () => (await getDb()`SELECT user_id, value FROM message_feedback`).map((r) => [r.user_id, r.value]);
    await getDb()`DELETE FROM message_feedback`;
    const cast = async (who: string | null, role: AuthRole, messageId: string, value: 1 | -1 | null) => {
      const res = await site(who, role)("/chat/feedback", { messageId, value });
      return [res.status, await res.text()];
    };
    const missing = await cast(ASKER, "user", crypto.randomUUID(), -1);
    expect(missing[0]).toBe(404);
    for (const role of ["admin", "user"] as const) expect(await cast("op", role, id, -1)).toEqual(missing);
    expect(await stored()).toEqual([]);
    expect(await (await appAs("admin").request("/usage")).text()).not.toContain("the private");

    expect((await cast(ASKER, "user", id, -1))[0]).toBe(200);
    expect(await cast("op", "admin", id, null)).toEqual(missing);
    expect(await stored()).toEqual([[ASKER, -1]]);
    expect((await cast(ASKER, "admin", id, null))[0]).toBe(200);
    expect(await stored()).toEqual([]);
  });

  test("with auth off, and for an instance's one pinned user, a vote works as before", async () => {
    const { id } = await votedTurn(ASKER, "Q", "A");
    const status = async (who: string | null, role: AuthRole) => (await site(who, role)("/chat/feedback", { messageId: id, value: 1 })).status;
    __setAuthPolicyForTest({ mode: "local", pinnedUserId: "op" });
    expect([await status("op", "admin"), await status("op", "user")]).toEqual([200, 404]);
    __setAuthPolicyForTest(null);
    expect(await status(null, "user")).toBe(200);
  });
});

describe("when a person wrote", () => {
  test("no body holds a clock time or the stored time of a row: the oldest of each is a day", async () => {
    const at = new Date(Date.now() - 2 * 86_400_000);
    at.setUTCHours(8, 41, 23, 456); // 09:41 or 10:41 in Oslo
    const { id } = await votedTurn("user-one", "Q", "A");
    await getDb()`UPDATE messages SET created_at = ${at}`;
    await getDb()`UPDATE message_feedback SET created_at = ${at}, updated_at = ${at} WHERE message_id = ${id}`;
    await getDb()`INSERT INTO activity_log (type, user_id, username, bot_name, text, created_at) VALUES ('error', 'user-one', 'x', 'bot1', 'failed', ${at})`;
    await getDb()`INSERT INTO traces (id, trace_id, parent_id, name, kind, started_at, created_at, attributes)
      VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, 't', 'span', ${at}, ${at}, ${getDb().json({ toolName: "t", output: "x" })})`;
    const oslo = (opts: Intl.DateTimeFormatOptions, locale = "sv-SE") => new Intl.DateTimeFormat(locale, { timeZone: "Europe/Oslo", ...opts }).format(at);
    const localDay = oslo({ year: "numeric", month: "2-digit", day: "2-digit" });
    const data = await (await appAs("admin").request("/api/usage")).text();
    const html = await (await appAs("admin").request("/usage")).text();
    const exact = [oslo({ hour: "2-digit", minute: "2-digit" }), String(at.getTime()), at.toISOString(), at.toISOString().slice(0, 16)];
    expect([data, html.replace(/as of [^<]*/, "")].map((body) => exact.filter((x) => body.includes(x)))).toEqual([[], []]);
    const r = JSON.parse(data) as UsageReport;
    expect([r.users!.from, r.turns!.from, r.turns!.failedFrom, r.tools!.from]).toEqual([localDay, localDay, localDay, localDay] as never);
    expect(html).toContain(`since ${oslo({ day: "numeric", month: "short" }, "en-GB")}</span>`);
  });
});
