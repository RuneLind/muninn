/**
 * Typed text that holds a number the scanner refuses is stored nowhere and
 * reaches no model (`input-scan.ts`), at every route that takes typed text,
 * against the REAL test database, the real message pipeline and a stub
 * OpenAI-compatible model.
 *
 * Own `bun test` link: `setupTestDb` truncates the tables, and `mock.module`
 * keeps the embedding model's native module out (it panics Bun at exit).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { SCANNED_NUMBER, SCANNED_REASON, SCANNER_FIXTURE, SCANNER_THROWS_ON } from "../test/input-scanner-fixture.ts";
import { getDb } from "../db/client.ts";
import { ensureUser } from "../db/users.ts";
import { createThread, getOrCreateWikiThread } from "../db/threads.ts";
import { discoverAllBots } from "../bots/config.ts";
import type { DiscussEngine } from "../wiki/discuss-engine.ts";
import type { Identity } from "../auth/introspect.ts";
import type { Config } from "../config.ts";
import { hasPendingMessage } from "./pending-messages.ts";
import { chatState } from "./state.ts";
import { activityLog } from "../observability/activity-log.ts";

mock.module("../ai/embeddings.ts", () => ({ warmupEmbeddings: async () => {}, generateEmbedding: async () => null }));
const { createChatRoutes } = await import("./routes.ts");
const { inputScanBootLine } = await import("./input-scan.ts");
const { registerJiraRoutes } = await import("../dashboard/routes/jira-routes.ts");
const { registerResearchRoutes } = await import("../dashboard/routes/research-routes.ts");

setupTestDb();

const BOT = "havnebot";
const USER = "kari";
/** The number as typed, and how the model or a column could hold it. */
const TYPED = "Saken:\nhun har 000000 12345, hva nå?";
const HIT = /000000 ?12345/;
let root = "";
let model: ReturnType<typeof Bun.serve>;
let modelSaw: string[] = [];
let discussed: unknown[] = [];
const asks: { question: string; history: unknown[]; preflightError?: string | null; preflightCode?: string }[] = [];
const prior = { bots: process.env.MUNINN_BOTS_DIR, jira: process.env.JIRA_BOT };

beforeAll(async () => {
  await activityLog.loadFromDb(); // turns on its write to activity_log
  model = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      modelSaw.push(await req.text());
      const line = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
      return new Response(
        line({ model: "stub", choices: [{ delta: { content: "Svar." } }] }) + line({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  root = testTempDirSync(join(tmpdir(), "muninn-input-scan-"));
  mkdirSync(join(root, BOT));
  writeFileSync(join(root, BOT, "CLAUDE.md"), "En testbot.");
  writeFileSync(join(root, BOT, "config.json"), JSON.stringify({ connector: "openai-compat", model: "stub", baseUrl: `http://127.0.0.1:${model.port}/v1` }));
  process.env.MUNINN_BOTS_DIR = root;
  process.env.JIRA_BOT = BOT;
});

afterAll(async () => {
  await model.stop(true);
  for (const [k, v] of [["MUNINN_BOTS_DIR", prior.bots], ["JIRA_BOT", prior.jira]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  modelSaw = [];
  discussed = [];
  asks.length = 0;
  await ensureUser({ id: USER, username: USER, platform: "web" });
});

function app(scanner: string | null, role: "user" | "admin" = "user") {
  const config = {
    profile: "nais",
    claudeModel: "stub",
    claudeTimeoutMs: 10_000,
    tracingEnabled: true,
    knowledgeApiUrl: "http://127.0.0.1:1",
    wikiAnswers: { wikis: new Set(), owner: null, scanner, groups: new Map() },
  } as unknown as Config;
  const engine = {
    start: async (o: { body: unknown }) => (discussed.push(o.body), { refused: true, status: 409, body: { error: "stub" } }),
  } as unknown as DiscussEngine;
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("identity", { userId: USER, displayName: USER, navIdent: null, oid: null, provider: "entra", expiresAt: null } satisfies Identity);
    c.set("role", role);
    await next();
  });
  a.route("/chat", createChatRoutes(discoverAllBots(), config, { discussEngine: engine }));
  registerJiraRoutes(a, config);
  registerResearchRoutes(a, config, {
    getFactcheck: async () => null,
    stream: (c, o) => (asks.push(o), c.json({})),
  });
  return a;
}

const send = (a: Hono, path: string, body: unknown, method = "POST") =>
  a.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Every table holding the number in any column, by the whole row as text. */
async function tablesWithNumber(): Promise<string[]> {
  const sql = getDb();
  const tables = await sql<{ t: string }[]>`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`;
  expect(tables.length).toBeGreaterThan(20);
  const hits: string[] = [];
  for (const { t } of tables) if ((await sql`SELECT 1 FROM ${sql(t)} x WHERE x::text ~ '000000 ?12345' LIMIT 1`).length) hits.push(t);
  return hits;
}
const countRows = async () => {
  const [r] = await getDb()`SELECT (SELECT count(*) FROM messages)::int AS messages, (SELECT count(*) FROM activity_log)::int AS activity_log,
    (SELECT count(*) FROM traces)::int AS traces, (SELECT count(*) FROM threads)::int AS threads, (SELECT count(*) FROM jira_drafts)::int AS jira_drafts`;
  return { ...r };
};

async function until(ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await Bun.sleep(20);
  }
  throw new Error("not reached in 4 s");
}
const answered = async () => (await getDb()`SELECT 1 FROM messages WHERE role = 'assistant'`).length > 0
  && (await getDb()`SELECT 1 FROM traces WHERE parent_id IS NULL AND status = 'ok'`).length > 0;

const conversation = async () => (await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER, username: USER })).id;

async function expectNothingKept(before: unknown): Promise<void> {
  await Bun.sleep(100);
  expect(await tablesWithNumber()).toEqual([]);
  expect(await countRows()).toEqual(before as never);
  expect(modelSaw).toEqual([]);
  expect(discussed).toEqual([]);
}

// A real number comes out, with no condition; only what was misread may be rewritten.
const WHAT_TO_DO = {
  line: "Et fødselsnummer, D-nummer eller H-nummer må tas ut av teksten. Tidspunkter, kontonumre og lister med tall kan ved en feil bli lest som et slikt nummer. Er det tilfellet her, kan du fjerne tallene på linjen eller skrive dem på en annen måte.",
  lines: "Fødselsnumre, D-numre og H-numre må tas ut av teksten. Tidspunkter, kontonumre og lister med tall kan ved en feil bli lest som et slikt nummer. Er det tilfellet her, kan du fjerne tallene på linjene eller skrive dem på en annen måte.",
};

async function expectRefused(res: Response, line: number): Promise<void> {
  const body = (await res.json()) as { code: string; error: string; reasons: string[] };
  expect([res.status, body.code]).toEqual([422, "scanner_refused"]);
  expect(body.reasons).toEqual([`linje ${line}: ${SCANNED_REASON}`]);
  // The line and the kind of number come first, then what to do.
  expect(body.error).toBe(`Linje ${line}: ${SCANNED_REASON}. Teksten ble stoppet, og ingenting er lagret eller sendt. ${WHAT_TO_DO.line}`);
  expect(body.error).not.toMatch(HIT);
}

describe("POST /chat/conversations/:id/messages", () => {
  test("with no scanner a number is stored, traced and sent to the model, also on nais", async () => {
    const thread = await createThread(USER, BOT, "sak");
    const res = await send(app(null), `/chat/conversations/${await conversation()}/messages`, { text: TYPED, threadId: thread.id });
    expect(res.status).toBe(202);
    await until(answered);
    expect(modelSaw.some((b) => HIT.test(b))).toBe(true);
    expect(await tablesWithNumber()).toEqual(expect.arrayContaining(["activity_log", "messages", "prompt_snapshots"]));
    expect((await countRows()).traces).toBeGreaterThan(0);
  });

  test("with a scanner it is refused before anything is stored, shown or sent; the same text without it is answered", async () => {
    const thread = await createThread(USER, BOT, "sak");
    const conv = await conversation();
    const events: unknown[] = [];
    const stop = chatState.subscribe((e) => void events.push(e));
    const before = await countRows();
    const held = chatState.getConversation(conv)!.messages.length;
    const a = app(SCANNER_FIXTURE);
    await expectRefused(await send(a, `/chat/conversations/${conv}/messages`, { text: TYPED, threadId: thread.id }), 2);
    await expectNothingKept(before);
    expect(events).toEqual([]);
    expect(chatState.getConversation(conv)!.messages).toHaveLength(held);
    stop();

    const clean = "Saken:\nhva nå?";
    expect((await send(a, `/chat/conversations/${conv}/messages`, { text: clean, threadId: thread.id })).status).toBe(202);
    await until(answered);
    expect(modelSaw).toHaveLength(1);
    expect(await getDb()`SELECT content FROM messages WHERE role = 'user'`).toMatchObject([{ content: clean }]);
  });

  test("with many hits the sentence names the first three lines and says how many more there are", async () => {
    const conv = await conversation();
    const stopped = ". Teksten ble stoppet, og ingenting er lagret eller sendt. ";
    const said = async (hits: number) => {
      const res = await send(app(SCANNER_FIXTURE), `/chat/conversations/${conv}/messages`, { text: Array(hits).fill(SCANNED_NUMBER).join("\n") });
      const body = (await res.json()) as { error: string; reasons: string[] };
      return [...body.error.split(stopped), body.reasons.length];
    };
    const three = `Linje 1: ${SCANNED_REASON}; linje 2: ${SCANNED_REASON}; linje 3: ${SCANNED_REASON}`;
    expect(await said(1)).toEqual([`Linje 1: ${SCANNED_REASON}`, WHAT_TO_DO.line, 1]);
    expect(await said(3)).toEqual([three, WHAT_TO_DO.lines, 3]);
    expect(await said(4)).toEqual([`${three}; og 1 til`, WHAT_TO_DO.lines, 4]);
    // The scanner's own list stops at 20; the rest are counted.
    expect(await said(40)).toEqual([`${three}; og 37 til`, WHAT_TO_DO.lines, 20]);
  });

  test("two hits on one line speak of that one line", async () => {
    const twice = join(root, "twice.mjs");
    writeFileSync(twice, `export const scanAnswer = () => [{ reason: "linje 1: a" }, { reason: "linje 1: b" }];`);
    const res = await send(app(twice), `/chat/conversations/${await conversation()}/messages`, { text: "x" });
    expect(((await res.json()) as { error: string }).error).toEndWith(`sendt. ${WHAT_TO_DO.line}`);
  });

  test("a research prompt moves no research stage, and a wiki page's thread starts no turn", async () => {
    const a = app(SCANNER_FIXTURE);
    const conv = await conversation();
    const thread = await createThread(USER, BOT, "sak");
    await getDb()`INSERT INTO dev_runs (bot_name, user_id, issue_key, thread_id) VALUES (${BOT}, ${USER}, 'X-1', ${thread.id})`;
    const stage = () => getDb()`SELECT research_stage FROM dev_runs`.then((r) => r[0]!.research_stage);
    const was = await stage();
    const wiki = await getOrCreateWikiThread(USER, BOT, "havn", "a.md", (s) => `wiki: havn${s}`);
    const before = await countRows();
    await expectRefused(await send(a, `/chat/conversations/${conv}/messages`, { text: `<!-- prompt:investigate -->${SCANNED_NUMBER}`, threadId: thread.id }), 1);
    expect(await stage()).toBe(was);
    await expectRefused(await send(a, `/chat/conversations/${conv}/messages`, { text: TYPED, threadId: wiki.id }), 2);
    await expectNothingKept(before);
    await send(a, `/chat/conversations/${conv}/messages`, { text: "Hva nå?", threadId: wiki.id });
    expect(discussed).toHaveLength(1);
  });

  test("a scanner that cannot be loaded or throws is a 503, and neither the answer nor the log quotes the text", async () => {
    const records: LogRecord[] = [];
    await configure({ reset: true, sinks: { mem: (r) => void records.push(r) }, loggers: [{ category: [], sinks: ["mem"], lowestLevel: "debug" }] });
    try {
      const conv = await conversation();
      const before = await countRows();
      for (const [scanner, text] of [
        [join(root, "borte.ts"), "Hva nå?"],
        [SCANNER_FIXTURE, `${SCANNER_THROWS_ON} ${SCANNED_NUMBER}`],
      ] as const) {
        const res = await send(app(scanner), `/chat/conversations/${conv}/messages`, { text });
        const body = (await res.json()) as { code: string; error: string };
        expect([res.status, body.code]).toEqual([503, "scanner_unavailable"]);
        expect(body.error).toContain("Ingenting er lagret eller sendt");
        expect(body.error).not.toMatch(HIT);
      }
      await send(app(SCANNER_FIXTURE), `/chat/conversations/${conv}/messages`, { text: TYPED });
      await expectNothingKept(before);
      expect(records.length).toBeGreaterThan(0);
      expect(records.filter((r) => HIT.test(JSON.stringify([r.message, r.properties])))).toEqual([]);
    } finally {
      await reset();
    }
  });

  test("a text that is not a string, and a body that is not JSON, are 400 and quote nothing", async () => {
    const a = app(SCANNER_FIXTURE);
    const url = `/chat/conversations/${await conversation()}/messages`;
    expect((await send(a, url, { text: [SCANNED_NUMBER] })).status).toBe(400);
    const res = await a.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: `{"text": x${SCANNED_NUMBER}}` });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toMatch(HIT);
  });
});

describe("the other routes that take typed text", () => {
  test("a thread's name and description, a conversation's channel name, a pause reason", async () => {
    const a = app(SCANNER_FIXTURE);
    const thread = await createThread(USER, BOT, "sak");
    const before = await countRows();
    const open = chatState.getConversations().length;
    await expectRefused(await send(a, "/chat/threads", { botName: BOT, name: `Om ${SCANNED_NUMBER}` }), 1);
    await expectRefused(await send(a, "/chat/threads", { botName: BOT, name: "Om", description: TYPED }), 2);
    await expectRefused(await send(app(SCANNER_FIXTURE, "admin"), "/chat/conversations", { type: "slack_channel", botName: BOT, channelName: SCANNED_NUMBER }), 1);
    await expectRefused(await send(a, "/chat/conversations", { type: "web", botName: BOT, username: `Kari ${SCANNED_NUMBER}` }), 1);
    await expectRefused(await send(a, `/chat/threads/${thread.id}/auto-respond`, { paused: true, reason: SCANNED_NUMBER }, "PATCH"), 1);
    expect(chatState.getConversations()).toHaveLength(open);
    await expectNothingKept(before);
    expect((await send(a, "/chat/threads", { botName: BOT, name: "Om", description: "Noe" })).status).toBe(201);
  });

  test("the Jira draft's steer: refused as typed, and as the one line it is stored as", async () => {
    const thread = await createThread(USER, BOT, "sak");
    const before = await countRows();
    const draft = (extra: string) => send(app(SCANNER_FIXTURE), "/api/jira/draft/from-thread", { threadId: thread.id, template: "bug", depth: "skisse", extra });
    await expectRefused(await draft(TYPED), 2);
    // No line of the steer holds the number; the stored turn line joins them.
    await expectRefused(await draft("kort, 000000\n12345"), 1);
    await expectNothingKept(before);
    expect((await draft("kort")).status).toBe(200);
    await until(answered);
  });

  test("the research hand-off leaves no thread and no pending message; the research question is not streamed", async () => {
    const a = app(SCANNER_FIXTURE, "admin");
    await createThread(USER, BOT, "main");
    const before = await countRows();
    const chat = (body: object) => send(a, "/api/research/chat", { bot: BOT, userId: USER, title: "Sak", text: "Les saken", ...body });
    await expectRefused(await chat({ text: TYPED }), 2);
    await expectRefused(await chat({ title: `Sak ${SCANNED_NUMBER}` }), 1);
    await expectRefused(await chat({ description: SCANNED_NUMBER }), 1);
    await expectNothingKept(before);
    const started = (await (await chat({})).json()) as { threadId: string };
    expect(hasPendingMessage(started.threadId)).toBe(true);

    const ask = (q: string, history?: unknown) => a.request(`/api/research/ask?bot=${BOT}&q=${encodeURIComponent(q)}${history ? `&history=${encodeURIComponent(JSON.stringify(history))}` : ""}`);
    await ask(TYPED);
    await ask("Og så?", [{ q: "Hva koster kai?", a: "Svar" }, { q: TYPED, a: "Svar" }]);
    await ask("Hva nå?");
    // The assistant's own earlier answer, replayed: nothing the user typed or can remove.
    await ask("Og så?", [{ q: "Hva nå?", a: TYPED }]);
    expect(asks.map((o) => (o.preflightError ?? "").includes(SCANNED_REASON))).toEqual([true, false, false, false]);
    expect(asks.map((o) => o.preflightCode)).toEqual(["scanner_refused", undefined, undefined, undefined]);
    expect(asks[3]!.question).toBe("Og så?");
    expect(asks[3]!.history).toHaveLength(1);
    // An earlier question that is stopped now is not the new one's fault: it is left out, the rest go on.
    expect(asks[1]!.question).toBe("Og så?");
    expect(asks[1]!.history).toEqual([{ question: "Hva koster kai?", answer: "Svar" }]);
    asks.length = 0;
    await ask("Og så?", [{ q: SCANNER_THROWS_ON, a: "Svar" }]);
    expect(asks[0]!.preflightCode).toBe("scanner_unavailable");
  });
});

/** Tab and comma: JSON escapes the one and writes the other between list items, so the number is whole only in the value. */
const NOT_STRINGS = [["000000\t12345"], ["000000", "12345"], { a: "000000\t12345" }, 5, true];

describe("a body the route does not expect", () => {
  for (const scanner of [SCANNER_FIXTURE, null]) {
    test(`a typed field that is no string is 400 and stored nowhere (${scanner ? "scanner set" : "no scanner"})`, async () => {
      const a = app(scanner, "admin");
      const thread = await createThread(USER, BOT, "main");
      const conv = await conversation();
      const before = await countRows();
      const open = chatState.getConversations().length;
      const wrong: string[] = [];
      for (const v of NOT_STRINGS) {
        for (const [field, path, body, method] of [
          ["text", `/chat/conversations/${conv}/messages`, {}, "POST"],
          ["name", "/chat/threads", { botName: BOT }, "POST"],
          ["description", "/chat/threads", { botName: BOT, name: "Om" }, "POST"],
          ["channelName", "/chat/conversations", { type: "slack_channel", botName: BOT }, "POST"],
          ["username", "/chat/conversations", { type: "slack_dm", botName: BOT }, "POST"],
          ["reason", `/chat/threads/${thread.id}/auto-respond`, { paused: true }, "PATCH"],
          ["title", "/api/research/chat", { bot: BOT, text: "Les" }, "POST"],
          ["text", "/api/research/chat", { bot: BOT }, "POST"],
          ["description", "/api/research/chat", { bot: BOT, text: "Les" }, "POST"],
          ["extra", "/api/jira/draft/from-thread", { threadId: thread.id, template: "bug", depth: "skisse" }, "POST"],
        ] as const) {
          const res = await send(a, path, { ...body, [field]: v }, method);
          if (res.status !== 400) wrong.push(`${path} ${field}=${JSON.stringify(v)} → ${res.status}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(chatState.getConversations()).toHaveLength(open);
      await expectNothingKept(before);
      // Absent, null and empty are what the page sends for nothing typed.
      for (const description of [undefined, null, ""]) {
        expect((await send(a, "/chat/threads", { botName: BOT, name: `Om ${String(description)}`, description })).status).toBe(201);
      }
    });
  }
});

describe("the text the scanner is given", () => {
  const thread = (a: Hono, description: string) => send(a, "/chat/threads", { botName: BOT, name: `t${crypto.randomUUID().slice(0, 8)}`, description });

  test("keeps a number findable behind a long run of marks", async () => {
    const before = await countRows();
    // Without its last mark, the reference would take in the number's first digits.
    const held = `${"\u0301".repeat(30)}&#0065\u0301${SCANNED_NUMBER}`;
    await expectRefused(await thread(app(SCANNER_FIXTURE), held), 1);
    await expectNothingKept(before);
  });

  test("is the text as typed", async () => {
    const seen: string[] = [];
    Object.assign(globalThis, { inputScanSaw: seen });
    const scanner = join(root, "seen.ts");
    writeFileSync(scanner, "export const scanAnswer = (text) => (globalThis.inputScanSaw.push(text), []);");
    const texts = [`a${"\u0301\u0316".repeat(40)}b`, `<${"\u0301".repeat(240)}>`, "\uff9e".repeat(40), "&#769;".repeat(40), " Blåbær\r\n\t".normalize("NFD")];
    for (const text of texts) expect((await thread(app(scanner), text)).status).toBe(201);
    expect(seen.filter((t) => !/^t[0-9a-f]{8}$/.test(t))).toEqual(texts);
  });

  test("may hold 20 000 characters; one more is 413 and nothing is kept, also when two fields hold them", async () => {
    const a = app(SCANNER_FIXTURE, "admin");
    const conv = await conversation();
    const most = "a".repeat(20_000);
    expect((await thread(a, most.slice(9))).status).toBe(201); // the name is 9 characters
    await expectRefused(await thread(a, `${"a".repeat(19_979)}\n${SCANNED_NUMBER}`), 2);
    const before = await countRows();
    for (const [path, body] of [
      [`/chat/conversations/${conv}/messages`, { text: `${most}a` }],
      // Counted in UTF-16 units: each of these is two.
      [`/chat/conversations/${conv}/messages`, { text: "\u{16d67}".repeat(10_001) }],
      ["/chat/threads", { botName: BOT, name: "Om", description: most.slice(1) }],
      ["/chat/conversations", { type: "slack_channel", botName: BOT, channelName: `${most}a` }],
      ["/api/research/chat", { bot: BOT, title: "Sak", text: most }],
    ] as const) {
      const res = await send(a, path, body);
      const answer = (await res.json()) as { code: string; error: string };
      expect([path, res.status, answer.code]).toEqual([path, 413, "text_too_long"]);
      expect(answer.error).toMatch(/^Teksten er for lang: \d{1,2} \d{3} tegn\. Grensen er 20 000 tegn, omtrent seks fulle sider\. Ingenting er lagret eller sendt\. Del teksten opp, og send én del om gangen\.$/);
    }
    await expectNothingKept(before);
    expect((await thread(app(null), `${most}a`)).status).toBe(201);
  });
});

test("the boot line warns on nais when nothing scans the chat, and is information otherwise", () => {
  const boot = (profile: "nais" | "default", scanner: string | null) =>
    inputScanBootLine({ profile, wikiAnswers: { wikis: new Set(), owner: null, scanner, groups: new Map() } } as unknown as Config);
  expect(boot("nais", null)).toEqual({ level: "warn", line: expect.stringContaining("not scanned") });
  expect(boot("default", null)).toEqual({ level: "info", line: expect.stringContaining("not scanned") });
  expect(boot("nais", SCANNER_FIXTURE)).toEqual({ level: "info", line: expect.stringContaining("is scanned") });
});
