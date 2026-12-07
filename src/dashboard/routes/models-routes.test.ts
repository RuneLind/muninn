import { test, expect, beforeEach, afterEach } from "bun:test";
import { Hono } from "hono";
import type { BotConfig } from "../../bots/config.ts";
import { registerModelsRoutes } from "./models-routes.ts";
import type { ModelsOverviewDeps } from "../models-overview.ts";

function bot(name: string, over: Partial<BotConfig> = {}): BotConfig {
  return {
    name,
    dir: `/bots/${name}`,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    ...over,
  } as BotConfig;
}

const DEPS: ModelsOverviewDeps = {
  discoverBots: () => [bot("jarvis"), bot("melosys", { connector: "copilot-sdk" })],
  getWatchers: async () => [],
  getHaikuUsage: async () => [],
  getChatModels: async () => [],
  getWikiRegistry: () => [],
  getHostname: () => "test-host",
};

// Isolate env knobs the assembly reads (Bun auto-loads the developer's .env,
// where e.g. HAIKU_DIRECT_ENABLED may be set).
const SAVED = { ...process.env };
beforeEach(() => {
  delete process.env.SUMMARIZER_BOT;
  delete process.env.RESEARCH_BOT;
  delete process.env.HAIKU_BACKEND;
  delete process.env.HAIKU_DIRECT_ENABLED;
  delete process.env.CLAUDE_MODEL;
});
afterEach(() => {
  // Key by key, NOT `process.env = { ...SAVED }`: that replaces the runtime's
  // magic env object with a plain one, after which every later
  // `process.env.X = …` in the PROCESS never reaches `setenv` and the runtime
  // stops seeing it. It broke a `withTz` two files away the moment a sibling
  // carrying the same line was registered in the `bun run test` chain.
  for (const key of Object.keys(process.env)) {
    if (!(key in SAVED)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(SAVED)) {
    if (value !== undefined) process.env[key] = value;
  }
});

function appWith(deps: ModelsOverviewDeps): Hono {
  const app = new Hono();
  registerModelsRoutes(app, deps);
  return app;
}

// ---- Edit endpoints: validation (400) paths (no DB / no file writes) -------

async function post(app: Hono, path: string, body: unknown) {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

test("POST /api/models/role rejects an unknown role", async () => {
  const { status, body } = await post(appWith(DEPS), "/api/models/role", { role: "NOPE", value: "jarvis" });
  expect(status).toBe(400);
  expect(body.error).toContain("unknown role");
});

test("POST /api/models/role rejects a bot-role value naming no discovered bot", async () => {
  // discoverAllBots() reads the real bots/ dir; "definitely-not-a-bot" won't match.
  const { status, body } = await post(appWith(DEPS), "/api/models/role", {
    role: "SUMMARIZER_BOT",
    value: "definitely-not-a-bot",
  });
  expect(status).toBe(400);
  expect(body.error).toContain("no bot named");
});

test("POST /api/models/bot-config rejects an unknown editable field", async () => {
  const { status, body } = await post(appWith(DEPS), "/api/models/bot-config", {
    bot: "jarvis",
    field: "timeoutMs",
    value: 999,
  });
  expect(status).toBe(400);
  expect(body.error).toContain("Unknown editable field");
});
