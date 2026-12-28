/**
 * A connector the instance cannot run: left out of the page's menu, refused by the routes that store a
 * choice, and a thread that has one from before says so. And what the chat routes tell a role `user`.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { getChatPreferences } from "../db/chat-preferences.ts";
import { getDb } from "../db/client.ts";
import * as connectors from "../db/connectors.ts";
import { createThread, getThreadById } from "../db/threads.ts";
import { setupTestDb } from "../test/setup-db.ts";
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

  test("tells role `user` no address, folder or connector type", async () => {
    const told = await listed("user");
    expect(told.connectors).toEqual([{ id: ids["openai-compat"], name: "the openai-compat", model: "m" }]);
    for (const key of ["dir", "connector", "baseUrl"]) expect([key, key in told.bots[0]!]).toEqual([key, false]);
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

  test("is not refused on a personal instance, where the login can be the CLI's", async () => {
    env({});
    const { id } = await createThread(USER, BOT, "loans");
    for (const t of ["claude-cli", "copilot-sdk"] as const) expect((await send(null, "PATCH", `threads/${id}/connector`, { connectorId: ids[t] })).status).toBe(200);
  });
});

describe("a bot whose own model cannot run", () => {
  const dead = { ...bot, connector: "claude-cli" } as BotConfig;
  const says = (error: string) => [400, { error, code: "connector_unavailable" }];
  const OTHERS = says("Botens vanlige modell kan ikke brukes her. Velg en annen modell i chatten, øverst i listen over samtaler.");
  const NONE = says("Ingen av modellene kan brukes her. En administrator må rette det.");
  const message = async (threadId: string) => {
    const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
    const res = await send("user", "POST", `conversations/${conv.id}/messages`, { text: "Hei", threadId }, dead);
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

test("role `user` gets no trace with a message, and no waterfall on the page's stream", async () => {
  const { id } = await createThread(USER, BOT, "loans");
  const conv = await chatState.findOrCreateBotConversation({ botName: BOT, userId: USER });
  const trace = crypto.randomUUID();
  await getDb()`INSERT INTO messages (user_id, bot_name, thread_id, role, content, platform, trace_id) VALUES (${USER}, ${BOT}, ${id}, 'assistant', 'Hei', 'web', ${trace})`;
  const read = async (role: "user" | "admin") =>
    ((await (await app(role).request(`/chat/conversations/${conv.id}/messages?threadId=${id}`)).json()) as { messages: { traceId?: string }[] }).messages;
  expect((await read("user")).map((m) => "traceId" in m)).toEqual([false]);
  expect((await read("admin")).map((m) => m.traceId)).toEqual([trace]);

  const first = async (role: "user" | "admin") => {
    const reader = (await app(role).request("/chat/events")).body!.getReader();
    let text = "";
    for (let i = 0; i < 2; i++) {
      const got = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 300))]);
      if (got?.value) text += new TextDecoder().decode(got.value);
    }
    await reader.cancel();
    return [...text.matchAll(/^event: (.*)$/gm)].map((m) => m[1]);
  };
  expect(await first("user")).toEqual(["agent_status"]);
  expect(await first("admin")).toEqual(["agent_status", "request_progress"]);
});
