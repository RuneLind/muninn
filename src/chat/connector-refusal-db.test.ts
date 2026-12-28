/**
 * A connector the instance cannot run: left out of the page's menu, refused by the routes that store a
 * choice, and a thread that has one from before says so. And what the chat routes tell a role `user`.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { getChatPreferences } from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import * as connectors from "../db/connectors.ts";
import { birthDevRun, insertHandoff } from "../db/dev-runs.ts";
import { createThread, getThreadById } from "../db/threads.ts";
import { agentStatus } from "../observability/agent-status.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { createChatRoutes } from "./routes.ts";
import { chatState } from "./state.ts";

setupTestDb();
const USER = "kari", BOT = "ivar";
const ENV = ["MUNINN_PROFILE", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_VERTEX", "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;
const before = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const env = (values: Partial<Record<(typeof ENV)[number], string>>) => {
  for (const k of ENV) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
};
const TYPES = ["claude-cli", "claude-sdk", "copilot-sdk", "openai-compat"] as const;
type Type = (typeof TYPES)[number];
let ids: Record<Type, string>;

beforeEach(async () => {
  env({ MUNINN_PROFILE: "nais" });
  await getDb()`INSERT INTO users (id, username, platform) VALUES (${USER}, 'Kari', 'web') ON CONFLICT DO NOTHING`;
  ids = {} as typeof ids;
  for (const t of TYPES) {
    const [row] = await getDb()`INSERT INTO connectors (name, connector_type, model, base_url) VALUES (${`the ${t}`}, ${t}, 'm', 'http://127.0.0.1:1/v1') RETURNING id`;
    ids[t] = row!.id as string;
  }
});
afterEach(() => env(before));

const bot = { name: BOT, dir: "/somewhere/ivar", persona: "", connector: "openai-compat", baseUrl: "http://127.0.0.1:1/v1", model: "m", prompts: {} } as unknown as BotConfig;
function app(role: "user" | "admin" | null, b: BotConfig = bot) {
  const a = new Hono();
  if (role) a.use("*", async (c, next) => {
    c.set("identity", { userId: USER, displayName: "Kari", navIdent: null, oid: "o", provider: "entra", expiresAt: null });
    c.set("role", role);
    await next();
  });
  return a.route("/chat", createChatRoutes([b], { profile: "nais" } as unknown as Config, {}));
}
const send = (role: "user" | "admin" | null, method: string, path: string, body: object, b?: BotConfig) =>
  app(role, b).request(`/chat/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const listed = async (role: "user" | "admin" | null, b?: BotConfig) =>
  (await (await app(role, b).request("/chat/bots")).json()) as { connectorsUnread?: boolean; bots: Record<string, unknown>[]; connectors: Record<string, unknown>[] };
const names = async (role: "user" | "admin" | null) => (await listed(role)).connectors.map((c) => c.name);

describe("the menu", () => {
  test("on the shared instance holds what its environment can run, for everybody", async () => {
    for (const role of ["user", "admin", null] as const) expect(await names(role)).toEqual(["the openai-compat"]);
    env({ MUNINN_PROFILE: "nais", GH_TOKEN: "t", ANTHROPIC_API_KEY: "k" });
    expect(await names("user")).toEqual(["the claude-sdk", "the copilot-sdk", "the openai-compat"]);
  });

  test("on a personal instance holds all but the one whose connector refuses every turn", async () => {
    env({});
    expect(await names(null)).toEqual(["the claude-cli", "the copilot-sdk", "the openai-compat"]);
    env({ CLAUDE_CODE_OAUTH_TOKEN: "k" });
    expect(await names(null)).toEqual(["the claude-cli", "the claude-sdk", "the copilot-sdk", "the openai-compat"]);
  });

  test("tells role `user` no address, folder, connector type or size of the window", async () => {
    const told = await listed("user");
    expect(told.connectors).toEqual([{ id: ids["openai-compat"], name: "the openai-compat", model: "m" }]);
    for (const key of ["dir", "connector", "baseUrl", "contextWindow"]) expect([key, key in told.bots[0]!]).toEqual([key, false]);
    expect((await listed("admin")).bots[0]).toMatchObject({ dir: "/somewhere/ivar", connector: "openai-compat", baseUrl: "http://127.0.0.1:1/v1" });
  });
});

const NO = { error: "Modellen the copilot-sdk kan ikke brukes her. Velg en annen modell øverst i listen over samtaler, eller start en ny samtale.", code: "connector_unavailable" };

describe("a connector that cannot run", () => {
  const refused = async (res: Response) => expect([res.status, await res.json()]).toEqual([400, NO]);

  test("is refused for a thread, for a new one and as the choice kept for the bot", async () => {
    const { id } = await createThread(USER, BOT, "loans");
    for (const role of ["user", "admin", null] as const) {
      await refused(await send(role, "PATCH", `threads/${id}/connector`, { connectorId: ids["copilot-sdk"] }));
      await refused(await send(role, "POST", "threads", { userId: USER, botName: BOT, name: "new", connectorId: ids["copilot-sdk"] }));
      await refused(await send(role, "PUT", `preferences/${USER}/${BOT}/connector`, { connectorId: ids["copilot-sdk"] }));
    }
    expect((await getThreadById(id))!.connectorId ?? null).toBeNull();
    expect((await getChatPreferences(USER, BOT)).preferredConnectorId).toBeNull();
    expect((await getDb()`SELECT id FROM threads WHERE name = 'new'`)).toHaveLength(0);
    expect((await send("user", "PATCH", `threads/${id}/connector`, { connectorId: ids["openai-compat"] })).status).toBe(200);
  });

  test("that a thread has from before: the message is refused with the reason, and nothing is stored", async () => {
    const { id } = await createThread(USER, BOT, "old", undefined, ids["copilot-sdk"]);
    const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
    await refused(await send("user", "POST", `conversations/${conv.id}/messages`, { text: "Hei", threadId: id }));
    expect(await getDb()`SELECT id FROM messages WHERE thread_id = ${id}`).toHaveLength(0);
  });

  test("the bot's own is the way out when no other runs", async () => {
    await getDb()`DELETE FROM connectors WHERE connector_type = 'openai-compat'`;
    const { id } = await createThread(USER, BOT, "old", undefined, ids["copilot-sdk"]);
    const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
    await refused(await send("user", "POST", `conversations/${conv.id}/messages`, { text: "Hei", threadId: id }));
  });

  test("is not refused on a personal instance, where the login can be the CLI's", async () => {
    env({});
    const { id } = await createThread(USER, BOT, "loans");
    for (const t of ["claude-cli", "copilot-sdk"] as const) expect((await send(null, "PATCH", `threads/${id}/connector`, { connectorId: ids[t] })).status).toBe(200);
  });
});

describe("a bot whose own model cannot run", () => {
  const dead = { ...bot, connector: "claude-cli" } as BotConfig;
  const says = (error: string) => [400, { error, code: "connector_unavailable" }];
  const OTHERS = says("Standardmodellen kan ikke brukes her. Velg en annen modell i chatten, øverst i listen over samtaler, eller start en ny samtale der.");
  const NONE = says("Ingen av modellene kan brukes her. En administrator må rette det.");
  const message = async (threadId: string, b = dead) => {
    const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
    const res = await send("user", "POST", `conversations/${conv.id}/messages`, { text: "Hei", threadId }, b);
    return [res.status, await res.json()];
  };
  const noOtherRuns = () => getDb()`DELETE FROM connectors WHERE connector_type = 'openai-compat'`;

  test("refuses the message before it is stored, and says who can do something", async () => {
    const { id } = await createThread(USER, BOT, "loans");
    expect(await message(id)).toEqual(OTHERS);
    await noOtherRuns();
    const unread = spyOn(connectors, "listConnectors").mockRejectedValue(new Error("no such table"));
    expect(await message(id)).toEqual(OTHERS);
    unread.mockRestore();
    expect(await message(id)).toEqual(NONE);
    const { id: old } = await createThread(USER, BOT, "old", undefined, ids["copilot-sdk"]);
    expect(await message(old)).toEqual(NONE);
    expect(await getDb()`SELECT id FROM messages`).toHaveLength(0);
  });

  test("one that names none has the CLI's", async () => {
    const { id } = await createThread(USER, BOT, "loans");
    expect(await message(id, { ...bot, connector: undefined } as BotConfig)).toEqual(OTHERS);
  });

  test("refuses a question from a wiki's first page, and makes no conversation", async () => {
    const res = await send("user", "POST", "questions", { bot: BOT, text: "Hei?" }, dead);
    expect([res.status, await res.json()]).toEqual(OTHERS);
    expect(await getDb()`SELECT id FROM threads`).toHaveLength(0);
  });

  test("is marked in the list the page reads, for role `user` too", async () => {
    for (const role of ["user", "admin"] as const) {
      expect((await listed(role, dead)).bots[0]!.connectorOff).toBe(true);
      expect("connectorOff" in (await listed(role)).bots[0]!).toBe(false);
    }
  });
});

test("a list of models that could not be read is not told as an empty one", async () => {
  expect("connectorsUnread" in (await listed("user"))).toBe(false);
  const read = spyOn(connectors, "listConnectors").mockRejectedValue(new Error("no such table"));
  try {
    expect(await listed("user")).toMatchObject({ connectors: [], connectorsUnread: true });
  } finally {
    read.mockRestore();
  }
});

test("role `user` gets no trace with a message", async () => {
  const { id } = await createThread(USER, BOT, "loans");
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
  const trace = crypto.randomUUID();
  await getDb()`INSERT INTO messages (user_id, bot_name, thread_id, role, content, platform, trace_id) VALUES (${USER}, ${BOT}, ${id}, 'assistant', 'Hei', 'web', ${trace})`;
  const read = async (role: "user" | "admin") =>
    ((await (await app(role).request(`/chat/conversations/${conv.id}/messages?threadId=${id}`)).json()) as { messages: { traceId?: string }[] }).messages;
  expect((await read("user")).map((m) => "traceId" in m)).toEqual([false]);
  expect((await read("admin")).map((m) => m.traceId)).toEqual([trace]);
});

test("role `user` hears on the page's stream that work goes on, and no model, tool or token count", async () => {
  /** The names of the frames and what is in them, from a turn that uses a tool. */
  const heard = async (role: "user" | "admin") => {
    agentStatus.clearRequest();
    const reader = (await app(role).request("/chat/events")).body!.getReader();
    let text = "";
    const reading = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += new TextDecoder().decode(value);
      }
    })();
    const until = async (part: string) => { for (const end = Date.now() + 3000; !text.includes(part) && Date.now() < end; ) await Bun.sleep(5); };
    await until("agent_status");
    await Bun.sleep(50); // The listeners come after the first frames.
    const id = agentStatus.startRequest(BOT, "receiving", "Kari", { userId: USER });
    agentStatus.setModel(id, "the-model");
    agentStatus.setForRequest(id, "calling_claude", "Look up");
    agentStatus.toolStart(id, "look_up", "Look up");
    agentStatus.updateUsage(id, { inputTokens: 11, outputTokens: 22 });
    agentStatus.completeRequest(id, {});
    agentStatus.set("saving_response", "Kari", undefined, { userId: USER });
    await until("saving_response");
    await Bun.sleep(50);
    await reader.cancel();
    await reading;
    agentStatus.clearRequest();
    agentStatus.set("idle", undefined, undefined, { userId: USER });
    return [...text.matchAll(/^event: (.*)\ndata: (.*)$/gm)].map((m) => [m[1], JSON.parse(m[2]!)] as const);
  };
  expect(await heard("user")).toEqual([["agent_status", { phase: "idle" }], ["agent_status", { phase: "calling_claude" }], ["agent_status", { phase: "saving_response" }]]);
  const admin = JSON.stringify(await heard("admin"));
  for (const part of ["request_progress", "the-model", "look_up", "Look up", "22"]) expect(admin).toContain(part);
});

test("role `user` whose page connects in the middle of a turn hears the phase, and nothing else", async () => {
  const opening = async (role: "user" | "admin") => {
    const id = agentStatus.startRequest(BOT, "calling_claude", "Kari", { userId: USER });
    agentStatus.setForRequest(id, "calling_claude", "Look up");
    const reader = (await app(role).request("/chat/events")).body!.getReader();
    const text = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    agentStatus.clearRequest();
    agentStatus.set("idle", undefined, undefined, { userId: USER });
    return JSON.parse(/^data: (.*)$/m.exec(text)![1]!);
  };
  expect(await opening("user")).toEqual({ phase: "calling_claude" });
  expect(await opening("admin")).toMatchObject({ phase: "calling_claude", detail: "Look up", username: "Kari" });
});

test("role `user` gets a thread with its model's name, and not its type or its model's id", async () => {
  const { id } = await createThread(USER, BOT, "loans", undefined, ids["openai-compat"]);
  const threads = async (role: "user" | "admin" | null) => {
    const get = async (path: string) => (await (await app(role).request(`/chat/${path}`)).json()) as { thread?: object; threads?: object[] };
    const paused = (await (await send(role, "PATCH", `threads/${id}/auto-respond`, { paused: false })).json()) as { thread: object };
    return [(await get(`threads/${id}`)).thread!, (await get(`threads/${USER}/${BOT}`)).threads![0]!, paused.thread];
  };
  for (const thread of await threads("user")) {
    expect(thread).toMatchObject({ id, connectorId: ids["openai-compat"], connectorName: "the openai-compat" });
    expect(Object.keys(thread).filter((k) => /connector(Type|Model)/.test(k))).toEqual([]);
  }
  for (const role of ["admin", null] as const) for (const thread of await threads(role)) expect(thread).toMatchObject({ connectorType: "openai-compat", connectorModel: "m" });
});

test("role `user` gets the state of their research, and not its trace, its tokens or the agents' notes", async () => {
  const { id } = await createThread(USER, BOT, "research");
  const run = await birthDevRun({ botName: BOT, userId: USER, issueKey: "LIB-1", threadId: id, analysisTraceId: crypto.randomUUID() });
  await insertHandoff({ runId: run.id, peerName: "peer", role: "build", correlationToken: "ct", peerId: "p1" });
  await getDb()`UPDATE dev_runs SET workplan_path = 'w', e2e_spec_path = 'e', spec_path = 's' WHERE id = ${run.id}`;
  await getDb()`INSERT INTO dev_run_events (run_id, peer_name, kind, text) VALUES (${run.id}, 'peer', 'discovery', 'a note')`;
  const read = async (role: "user" | "admin" | null) => (await app(role).request(`/chat/dev-run/by-thread/${id}`)).json();
  const told = await read("user");
  expect(told).toMatchObject({ run: { id: run.id, status: run.status, specPath: "s" }, handoffs: [{ peerName: "peer", role: "build" }] });
  expect(JSON.stringify(told)).not.toMatch(/analysisTraceId|workplanPath|e2eSpecPath|peerId|correlationToken|lastMessage|a note/);
  for (const role of ["admin", null] as const) {
    expect(await read(role)).toMatchObject({ run: { analysisTraceId: run.analysisTraceId, workplanPath: "w", e2eSpecPath: "e" }, handoffs: [{ correlationToken: "ct", peerId: "p1" }], events: [{ text: "a note" }] });
  }
});

test("role `user` gets a saved report and spec without the trace in its front matter; the file keeps it", async () => {
  const dir = testTempDirSync(join(tmpdir(), "muninn-saved-"));
  try {
    const file = "---\ntitle: Loans\nanalysis_trace_id: 11\ntags: a\n---\nanalysis_trace_id: in the text\n---\nanalysis_trace_id: after a line\n---\n";
    const bare = "Text\n---\nanalysis_trace_id: 11\n---\n";
    for (const kind of ["reports", "specs"]) {
      for (const [key, text] of [["LIB-1", file], ["LIB-2", bare]] as const) {
        await Bun.write(join(dir, kind, USER, `${key}.md`), text);
        const read = async (role: "user" | "admin" | null) =>
          ((await (await app(role, { ...bot, dir }).request(`/chat/${kind}/${BOT}/${USER}/${key}`)).json()) as { content: string }).content;
        expect(await read("user")).toBe(text === file ? file.replace("analysis_trace_id: 11\n", "") : bare);
        for (const role of ["admin", null] as const) expect(await read(role)).toBe(text);
        expect(await Bun.file(join(dir, kind, USER, `${key}.md`)).text()).toBe(text);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
