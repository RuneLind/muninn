import { test, expect, describe, afterAll } from "bun:test";
import { mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import { createChatRoutes, researchStageForPrompt } from "./routes.ts";
import { chatState } from "./state.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { loadToolsForBot, __testing } from "../ai/connectors/openai-compat-tools.ts";
import { Hono } from "hono";
import { registerToolsRoutes } from "../dashboard/routes/tools-routes.ts";
import { disconnectAll } from "../ai/mcp-tool-caller.ts";

// The /specs endpoints persist the domain layer of a spec as a first-class
// artifact (Phase 0). They mirror /reports and share the path-traversal guards.
// Frontmatter enrichment is best-effort (DB call, try/caught) so these run
// without a DB — content with no leading `---` block is saved verbatim.

const tmpDirs: string[] = [];
async function appWithBot() {
  const dir = await testTempDir(join(tmpdir(), "muninn-spec-test-"));
  tmpDirs.push(dir);
  const bot = { name: "testbot", dir } as unknown as BotConfig;
  const app = createChatRoutes([bot], {} as unknown as Config);
  return { app, dir };
}
afterAll(async () => {
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true });
});

const jsonPost = (content: string) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ content }),
});

const jsonPostWith = (payload: Record<string, unknown>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(payload),
});

// Phase 5: the Investigate / Deep prompt markers drive the dev_run research_stage
// (server-authoritative) so the chat keys affordances off run state, not a count.
test("researchStageForPrompt maps the analysis-phase markers, ignores the rest", () => {
  expect(researchStageForPrompt("<!-- prompt:investigate -->find the code")).toBe("investigation");
  expect(researchStageForPrompt("<!-- prompt:deepAnalysis -->verify")).toBe("deep");
  // Other research markers + ordinary chat must not move the stage.
  expect(researchStageForPrompt("<!-- prompt:specDomain -->draft the spec")).toBeNull();
  expect(researchStageForPrompt("<!-- research:jira -->analyze")).toBeNull();
  expect(researchStageForPrompt("just a normal message")).toBeNull();
  // Marker must be at the start (mirrors the client's button prefix).
  expect(researchStageForPrompt("noise <!-- prompt:investigate -->")).toBeNull();
});

test("spec round-trip: POST saves, GET returns, HEAD reports existence", async () => {
  const { app, dir } = await appWithBot();
  const body = "# Domain spec\n\nForretningsregel: …";

  const post = await app.request("/specs/testbot/user_1/MELOSYS-123", jsonPost(body));
  expect(post.status).toBe(201);
  expect((await post.json()).path).toBe("specs/user_1/MELOSYS-123.md");
  expect(await readFile(join(dir, "specs", "user_1", "MELOSYS-123.md"), "utf8")).toBe(body);

  const get = await app.request("/specs/testbot/user_1/MELOSYS-123");
  expect(get.status).toBe(200);
  expect((await get.json()).content).toBe(body);

  expect((await app.request("/specs/testbot/user_1/MELOSYS-123", { method: "HEAD" })).status).toBe(200);
  expect((await app.request("/specs/testbot/user_1/MELOSYS-999", { method: "HEAD" })).status).toBe(404);
});

test("spec accepts the synthetic research-<8hex> issue key (chat-started research)", async () => {
  const { app } = await appWithBot();
  const post = await app.request("/specs/testbot/user_1/research-abcd1234", jsonPost("x"));
  expect(post.status).toBe(201);
});

test("spec rejects path-traversal-ish issueKey / userId and unknown bot", async () => {
  const { app } = await appWithBot();
  // lowercase / non-Jira-non-synthetic issue key
  expect((await app.request("/specs/testbot/user_1/lowercase-1", jsonPost("x"))).status).toBe(400);
  // userId with a space (decoded from %20) fails VALID_USER_ID
  expect((await app.request("/specs/testbot/bad%20id/MELOSYS-1", jsonPost("x"))).status).toBe(400);
  // unknown bot
  expect((await app.request("/specs/nope/user_1/MELOSYS-1", jsonPost("x"))).status).toBe(404);
  // missing content
  const noContent = await app.request("/specs/testbot/user_1/MELOSYS-1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(noContent.status).toBe(400);
});

test("spec POST accepts an optional dev_run status and saves regardless of the DB", async () => {
  // The dev_run link is best-effort (try/caught) — with no DB initialized here
  // the save must still succeed and write the file. (The link itself is covered
  // by linkSpecToDevRun in the db test group.)
  const { app, dir } = await appWithBot();
  const post = await app.request(
    "/specs/testbot/user_1/MELOSYS-200",
    jsonPostWith({ content: "domain spec", status: "spec_approved" }),
  );
  expect(post.status).toBe(201);
  expect(await readFile(join(dir, "specs", "user_1", "MELOSYS-200.md"), "utf8")).toBe("domain spec");
});

test("spec POST rejects an unknown status before writing the file", async () => {
  const { app, dir } = await appWithBot();
  const post = await app.request(
    "/specs/testbot/user_1/MELOSYS-201",
    jsonPostWith({ content: "x", status: "bogus" }),
  );
  expect(post.status).toBe(400);
  // file must NOT have been written
  await expect(readFile(join(dir, "specs", "user_1", "MELOSYS-201.md"), "utf8")).rejects.toBeDefined();
});

// ── `GET /bots`'s `jiraBot` ──────────────────────────────────────────────────
//
// The chat page renders «Lag Jira-sak» only on the bot this field names, so the
// field has to agree with the resolver `/api/jira/*` actually 503s on. That is
// the LIVE discovery (`discoverAllBots`), not the token-gated list captured at
// process start and handed to `createChatRoutes` — a bot folder with no Telegram
// token resolved for the routes and not for this payload.
//
// `bots/jarvis/` is the one bot folder checked into the repo, so it is present in
// any checkout; `testbot` (the caller's list) is present in NEITHER discovery.
describe("GET /bots — jiraBot", () => {
  const prev = process.env.JIRA_BOT;
  afterAll(() => {
    if (prev === undefined) delete process.env.JIRA_BOT;
    else process.env.JIRA_BOT = prev;
  });

  test("names the LIVE-discovered bot, not one from the caller's startup list", async () => {
    process.env.JIRA_BOT = "jarvis";
    const { app } = await appWithBot();
    const body = (await (await app.request("/bots")).json()) as { jiraBot: string | null };
    expect(body.jiraBot).toBe("jarvis");
  });

  test("is null when JIRA_BOT names nothing discovered — the control then never renders", async () => {
    process.env.JIRA_BOT = "testbot";
    const { app } = await appWithBot();
    const body = (await (await app.request("/bots")).json()) as { jiraBot: string | null };
    // `testbot` IS in the list this router was constructed with. Resolving from
    // that list answered "testbot" for a name every /api/jira/* route 503s on.
    expect(body.jiraBot).toBeNull();
  });
});

// A fresh browser opens /chat on this bot, so it must not be the folder the disk happens to give first.
describe("GET /bots — firstBot", () => {
  const prev = process.env.SUMMARIZER_BOT;
  afterAll(() => {
    if (prev === undefined) delete process.env.SUMMARIZER_BOT;
    else process.env.SUMMARIZER_BOT = prev;
  });
  const firstBot = async () => {
    const config = { claudeModel: "m", knowledgeApiUrl: "http://127.0.0.1:1" } as unknown as Config;
    const bots = ["trial", "main"].map((name) => ({ name, dir: "/nonexistent", prompts: {} })) as unknown as BotConfig[];
    const app = createChatRoutes(bots, config, {});
    return ((await (await app.request("/bots")).json()) as { firstBot: string | null }).firstBot;
  };

  test("is the bot SUMMARIZER_BOT names", async () => {
    process.env.SUMMARIZER_BOT = "Main";
    expect(await firstBot()).toBe("main");
  });

  test("is the first in the list when the setting is missing or names a bot that is not here", async () => {
    delete process.env.SUMMARIZER_BOT;
    expect(await firstBot()).toBe("trial");
    process.env.SUMMARIZER_BOT = "gone";
    expect(await firstBot()).toBe("trial");
  });
});

/**
 * PR A acceptance 3, id half — a web conversation is addressable forever.
 *
 * `POST /chat/conversations` used to mint `crypto.randomUUID()` for every type,
 * and the chat page takes this route on a user's first turn with a bot. That
 * shell was unreachable after a restart (`hydrateFromDb` rebuilds conversations
 * under the deterministic id and can never produce a UUID) and unreachable
 * in-process from any off-band broadcaster, all of which address
 * `botConversationId(userId, botName)`.
 */
describe("POST /conversations — web conversations get the deterministic id", () => {
  test("the created id is the one hydrateFromDb and every broadcaster compute", async () => {
    const { app } = await appWithBot();
    const res = await app.request("/conversations", jsonPostWith({
      type: "web", botName: "testbot", userId: "u-det-1", username: "alice",
    }));

    expect(res.status).toBe(201);
    const { conversation } = await res.json();
    expect(conversation.id).toBe(await chatState.botConversationId("u-det-1", "testbot"));
    expect(conversation.type).toBe("web");
    expect(conversation.userId).toBe("u-det-1");
    expect(conversation.username).toBe("alice");
  });

  test("a second POST returns the same conversation rather than a second shell", async () => {
    const { app } = await appWithBot();
    const first = await (await app.request("/conversations", jsonPostWith({
      type: "web", botName: "testbot", userId: "u-det-2", username: "alice",
    }))).json();
    const second = await (await app.request("/conversations", jsonPostWith({
      type: "web", botName: "testbot", userId: "u-det-2", username: "alice",
    }))).json();

    expect(second.conversation.id).toBe(first.conversation.id);
    expect(chatState.getConversations().filter((c) => c.userId === "u-det-2")).toHaveLength(1);
  });

  test("non-web types keep their random shells", async () => {
    // Telegram/Slack conversations are addressed only by the live object — there
    // is no `<user>:<bot>:<platform>` id anyone computes for them here.
    const { app } = await appWithBot();
    const a = await (await app.request("/conversations", jsonPostWith({
      type: "telegram_dm", botName: "testbot", userId: "u-det-3", username: "alice",
    }))).json();
    const b = await (await app.request("/conversations", jsonPostWith({
      type: "telegram_dm", botName: "testbot", userId: "u-det-3", username: "alice",
    }))).json();

    expect(a.conversation.id).not.toBe(b.conversation.id);
  });
});

describe("POST /mcp-status/:botName/refresh and the openai-compat failed-server cache", () => {
  afterAll(() => __testing.reset());

  test("a refresh makes a server that failed to load due, so the next turn loads it with no notice", async () => {
    const { app, dir } = await appWithBot();
    // A port nothing listens on, so the route's own status probe fails fast.
    await writeFile(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { "wiki-sok": { type: "http", url: "http://127.0.0.1:9/mcp" } } }));
    const bot = { name: "testbot", dir } as unknown as BotConfig;
    let failing = true;
    __testing.reset();
    __testing.setClock(() => 1_000_000); // inside the retry interval for the whole test
    __testing.setIsConnected(() => !failing);
    __testing.setConnect(async () => {
      if (failing) throw new Error("Connection closed");
      return { tools: [{ name: "search", inputSchema: { type: "object" } }] };
    });

    expect((await loadToolsForBot(bot)).failedServers).toEqual(["wiki-sok"]);
    failing = false; // the server is fixed
    expect((await loadToolsForBot(bot)).failedServers).toEqual(["wiki-sok"]);

    const res = await app.request("/mcp-status/testbot/refresh", { method: "POST" });
    expect(res.status).toBe(200);
    const r = await loadToolsForBot(bot);
    expect(r.failedServers).toEqual([]);
    expect(r.openaiTools.map((t) => t.function.name)).toEqual(["search"]);
  });
});

describe("POST /api/mcp/connect (dashboard) and the openai-compat failed-server cache", () => {
  const savedBotsDir = process.env.MUNINN_BOTS_DIR;
  afterAll(async () => {
    __testing.reset();
    await disconnectAll();
    if (savedBotsDir === undefined) delete process.env.MUNINN_BOTS_DIR;
    else process.env.MUNINN_BOTS_DIR = savedBotsDir;
  });

  test("a successful connect makes the bot's cached failure due, so its next turn has the tools", async () => {
    const botsDir = await testTempDir(join(tmpdir(), "muninn-tools-route-"));
    tmpDirs.push(botsDir);
    const name = `toolsroute${crypto.randomUUID().slice(0, 8)}`;
    const dir = join(botsDir, name);
    await mkdir(dir);
    await writeFile(join(dir, "CLAUDE.md"), "test bot");
    const sdk = (sub: string) => JSON.stringify(Bun.resolveSync(`@modelcontextprotocol/sdk/${sub}`, import.meta.dir));
    await writeFile(join(dir, "server.ts"), [
      `import { McpServer } from ${sdk("server/mcp.js")};`,
      `import { StdioServerTransport } from ${sdk("server/stdio.js")};`,
      `const s = new McpServer({ name: "t", version: "1" });`,
      `s.tool("ping", async () => ({ content: [{ type: "text", text: "pong" }] }));`,
      `await s.connect(new StdioServerTransport());`,
    ].join("\n"));
    await writeFile(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { srv: { command: process.execPath, args: [join(dir, "server.ts")] } } }));
    process.env.MUNINN_BOTS_DIR = botsDir;
    const bot = { name, dir } as unknown as BotConfig;

    __testing.reset(); // the real connection check: only the route's connect makes "srv" connected
    __testing.setClock(() => 1_000_000); // inside the retry interval for the whole test
    let failing = true;
    __testing.setConnect(async () => {
      if (failing) throw new Error("Connection closed");
      return { tools: [{ name: "ping", inputSchema: { type: "object" } }] };
    });
    expect((await loadToolsForBot(bot)).failedServers).toEqual(["srv"]);
    failing = false;

    const app = new Hono();
    registerToolsRoutes(app);
    const res = await app.request("/api/mcp/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bot: name, server: "srv" }),
    });
    expect(res.status).toBe(200);
    const r = await loadToolsForBot(bot);
    expect(r.failedServers).toEqual([]);
    expect(r.openaiTools.map((t) => t.function.name)).toEqual(["ping"]);
  }, 20_000);
});
