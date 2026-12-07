import { test, expect, describe } from "bun:test";
import { buildCustomAgents, accumulateInputTokens, resolveCopilotModelId, copilotSessionTools } from "./copilot-sdk.ts";
import type { BotConfig } from "../../bots/config.ts";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { testTempDirSync } from "../../test/temp-dir.ts";

function makeBotDir(serena?: object[]): { botsDir: string; botDir: string; cleanup: () => void } {
  const botsDir = testTempDirSync(join(tmpdir(), "bots-test-"));
  const botDir = join(botsDir, "testbot");
  mkdirSync(botDir);
  if (serena) {
    writeFileSync(join(botDir, "config.json"), JSON.stringify({ serena }));
  }
  return { botsDir, botDir, cleanup: () => rmSync(botsDir, { recursive: true }) };
}

function baseBotConfig(dir: string): BotConfig {
  return {
    name: "testbot",
    dir,
    persona: "Test persona",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
  };
}

describe("buildCustomAgents", () => {

  test("only includes agents for the matching bot name", () => {
    const botsDir = testTempDirSync(join(tmpdir(), "bots-test-"));
    const botDir = join(botsDir, "mybot");
    const otherDir = join(botsDir, "otherbot");
    mkdirSync(botDir);
    mkdirSync(otherDir);
    writeFileSync(join(botDir, "config.json"), JSON.stringify({}));
    writeFileSync(join(otherDir, "config.json"), JSON.stringify({
      serena: [{ name: "s1", displayName: "Other", projectPath: "/other", port: 9121 }],
    }));
    try {
      const result = buildCustomAgents({ ...baseBotConfig(botDir), name: "mybot" });
      expect(result).toEqual([]);
    } finally {
      rmSync(botsDir, { recursive: true });
    }
  });
});

describe("resolveCopilotModelId", () => {
  const catalog = ["claude-sonnet-4.6", "claude-haiku-4.5", "claude-opus-4.6", "gpt-5-mini"];

  test("maps dash version suffix to Copilot's dotted id", () => {
    // The bug this guards against: connectors-table rows store Anthropic-style
    // ids (claude-opus-4-6), which Copilot silently swaps for its default model.
    expect(resolveCopilotModelId("claude-opus-4-6", catalog)).toEqual({
      id: "claude-opus-4.6",
      mapped: true,
      known: true,
    });
    expect(resolveCopilotModelId("claude-haiku-4-5", catalog)).toEqual({
      id: "claude-haiku-4.5",
      mapped: true,
      known: true,
    });
  });
});

describe("accumulateInputTokens", () => {
  test("tracks the peak across turns, not the sum (cumulative context)", () => {
    // A real agent loop: each turn's inputTokens is the full context resent that
    // turn, so it monotonically grows. The total must be the last/biggest turn.
    const turns = [1200, 1850, 2600]; // grows as tool results accumulate
    let total = 0;
    for (const t of turns) total = accumulateInputTokens(total, t);
    expect(total).toBe(2600); // NOT 5650 (the old `+=` over-count)
  });
});

describe("copilotSessionTools", () => {
  test("toolsDisabled drops MCP servers and custom agents and excludes every tool source", () => {
    // A bot WITH a .mcp.json and a serena entry, so both would otherwise be passed.
    const { botDir, cleanup } = makeBotDir([
      { name: "serena-api", displayName: "Backend API", projectPath: "/src/api", port: 9121 },
    ]);
    writeFileSync(join(botDir, ".mcp.json"), JSON.stringify({ mcpServers: { gmail: { command: "x" } } }));
    try {
      const plain = copilotSessionTools(baseBotConfig(botDir));
      expect(Object.keys(plain.mcpServers ?? {})).toEqual(["gmail"]);
      expect(plain.customAgents).toHaveLength(1);

      const fenced = copilotSessionTools({ ...baseBotConfig(botDir), toolsDisabled: true, excludedTools: ["Write"] });
      expect(fenced.mcpServers).toBeUndefined();
      expect(fenced.customAgents).toBeUndefined();
      // Source-qualified patterns bind whatever Copilot names its built-ins.
      for (const pattern of ["builtin:*", "mcp:*", "custom:*"]) expect(fenced.excludedTools).toContain(pattern);
      expect(fenced.excludedTools).toContain("Write");
    } finally {
      cleanup();
    }
  });
});
