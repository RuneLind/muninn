import { test, expect, beforeEach, mock } from "bun:test";
import type { Config } from "../config.ts";
import type { BotConfig, ConnectorType } from "../bots/config.ts";

// Capture what resolveConnector was handed and what the resolved connector was
// called with, so we can assert the dispatch/adapter behaviour without spawning
// anything real.
let resolvedWith: BotConfig | undefined;
let connectorArgs:
  | { prompt: string; config: unknown; botConfig: BotConfig; systemPrompt?: string; onProgress?: unknown }
  | undefined;

mock.module("./connector.ts", () => ({
  resolveConnector: (botConfig: BotConfig) => {
    resolvedWith = botConfig;
    return async (
      prompt: string,
      config: unknown,
      bot: BotConfig,
      systemPrompt?: string,
      onProgress?: unknown,
    ) => {
      connectorArgs = { prompt, config, botConfig: bot, systemPrompt, onProgress };
      return { result: "ok", outputTokens: 1, inputTokens: 1, wallClockMs: 1 };
    };
  },
}));

const { executeOneShot, connectorCapabilities } = await import("./one-shot.ts");

const config = { claudeModel: "sonnet", claudeTimeoutMs: 120_000 } as unknown as Config;

function stubBot(over: Partial<BotConfig> = {}): BotConfig {
  return { name: "b", dir: "/tmp/b", persona: "", telegramAllowedUserIds: [], slackAllowedUserIds: [], ...over } as BotConfig;
}

beforeEach(() => {
  resolvedWith = undefined;
  connectorArgs = undefined;
});

test("connectorCapabilities: claude-cli and claude-sdk (and the unset default) can run a { read } surface", () => {
  expect(connectorCapabilities(stubBot()).supportsExtraDirs).toBe(true); // unset ⇒ claude-cli
  expect(connectorCapabilities(stubBot({ connector: "claude-cli" })).supportsExtraDirs).toBe(true);
  expect(connectorCapabilities(stubBot({ connector: "claude-sdk" })).supportsExtraDirs).toBe(true);
  for (const c of ["copilot-sdk", "openai-compat"] as ConnectorType[]) {
    expect(connectorCapabilities(stubBot({ connector: c })).supportsExtraDirs).toBe(false);
  }
});

test("connectorCapabilities: only claude-cli / claude-sdk expose web tools", () => {
  expect(connectorCapabilities(stubBot()).supportsWebTools).toBe(true); // unset ⇒ claude-cli
  expect(connectorCapabilities(stubBot({ connector: "claude-cli" })).supportsWebTools).toBe(true);
  expect(connectorCapabilities(stubBot({ connector: "claude-sdk" })).supportsWebTools).toBe(true);
  for (const c of ["copilot-sdk", "openai-compat"] as ConnectorType[]) {
    expect(connectorCapabilities(stubBot({ connector: c })).supportsWebTools).toBe(false);
  }
});

test("empty prompt throws before the connector runs (unresolved template variable)", async () => {
  const bot = stubBot({ connector: "claude-cli" });
  await expect(executeOneShot("   ", config, bot, { toolSurface: "bot" })).rejects.toThrow(/empty prompt/);
  expect(connectorArgs).toBeUndefined(); // never dispatched
});
