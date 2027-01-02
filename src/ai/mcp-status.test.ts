import { test, expect, describe, beforeEach } from "bun:test";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  getMcpStatus,
  getCachedMcpStatus,
  invalidateMcpStatus,
  findCriticalDown,
  preflightMcpForRequest,
  parseCollectionsResult,
  parseCollectionsMarkdown,
  _resetMcpStatusCache,
  type McpServerStatus,
} from "./mcp-status.ts";
import type { BotConfig } from "../bots/config.ts";
import { loggedOn } from "../test/logged.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

function makeBot(dir: string, opts: Partial<BotConfig> = {}): BotConfig {
  return {
    name: opts.name ?? "test-bot",
    dir,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    ...opts,
  };
}

function makeBotDir(mcp: object | null): string {
  const dir = testTempDirSync(join(tmpdir(), "mcp-status-"));
  if (mcp !== null) {
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify(mcp));
  }
  return dir;
}

describe("mcp-status", () => {
  beforeEach(() => {
    _resetMcpStatusCache();
  });

  describe("getMcpStatus", () => {

    test("classifies http entry without url as down (probe fails)", async () => {
      // An http entry pointing at a port that should refuse — fast failure.
      const dir = makeBotDir({
        mcpServers: {
          dead: { type: "http", url: "http://127.0.0.1:1/mcp" },
        },
      });
      try {
        const bot = makeBot(dir, {
          name: "down-bot",
          mcpStatus: { critical: ["dead"] },
        });
        const result = await getMcpStatus(bot);
        expect(result).toHaveLength(1);
        expect(result[0]!.name).toBe("dead");
        expect(result[0]!.status).toBe("down");
        expect(result[0]!.critical).toBe(true);
        expect(result[0]!.errorMessage).toBeDefined();
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    test("an address that is not valid is not in the panel's error or the log", async () => {
      const dir = makeBotDir({ mcpServers: {
        h: { type: "http", url: "http://mcp.test:nokkelen/a" }, s: { type: "sse", url: "mcp.test/a?key=nokkelen" },
      } });
      let result: McpServerStatus[] = [];
      const log = await loggedOn("default", async () => void (result = await getMcpStatus(makeBot(dir))));
      expect(result.map((r) => r.errorMessage).sort()).toEqual(["invalid url for http", "invalid url for sse"]);
      expect(log).toContain("MCP h probe failed for test-bot: invalid url for http");
      expect(log + JSON.stringify(result)).not.toMatch(/nokkelen|mcp\.test/);
    });

    test("uses cache within TTL", async () => {
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, {
          name: "cache-bot",
          mcpStatus: { cacheTtlMs: 60_000 },
        });
        const first = await getMcpStatus(bot);
        const firstTime = first[0]!.lastCheckedMs;
        // Second call within TTL should not re-probe — same lastCheckedMs.
        const second = await getMcpStatus(bot);
        expect(second[0]!.lastCheckedMs).toBe(firstTime);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    test("force option re-probes even when cache is fresh", async () => {
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, { name: "force-bot" });
        const first = await getMcpStatus(bot);
        // Wait one ms so timestamp definitely differs
        await new Promise((r) => setTimeout(r, 5));
        const second = await getMcpStatus(bot, { force: true });
        expect(second[0]!.lastCheckedMs).toBeGreaterThan(first[0]!.lastCheckedMs);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    test("concurrent calls share a single in-flight probe", async () => {
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, { name: "concurrent-bot" });
        const [a, b] = await Promise.all([getMcpStatus(bot), getMcpStatus(bot)]);
        // Same probe — same timestamp.
        expect(a[0]!.lastCheckedMs).toBe(b[0]!.lastCheckedMs);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });
  });

  describe("getMcpStatus TTL", () => {
    test("re-probes after the TTL passes, serving the cache until then", async () => {
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, {
          name: "ttl-bot",
          mcpStatus: { cacheTtlMs: 50 },
        });
        const first = await getMcpStatus(bot);
        // Fresh cache → same array instance returned, no re-probe.
        expect(await getMcpStatus(bot)).toBe(first);
        await new Promise((r) => setTimeout(r, 70));
        // Expired → a new probe produces a new result array.
        expect(await getMcpStatus(bot)).not.toBe(first);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });
  });

  describe("parseCollectionsResult", () => {

    test("parses huginn-style { name, document_count } array", () => {
      const result = {
        content: [
          {
            type: "text",
            text: JSON.stringify([
              { name: "wiki", document_count: 1234 },
              { name: "x-feed", document_count: 9871 },
            ]),
          },
        ],
      };
      expect(parseCollectionsResult(result)).toEqual([
        { name: "wiki", documentCount: 1234 },
        { name: "x-feed", documentCount: 9871 },
      ]);
    });

    test("falls through to text content when structuredContent is not array-shaped", () => {
      // Regression test: huginn returns structuredContent: { result: "<markdown>" }
      // which is NOT an array. The parser must fall through to `content`.
      const md = "**Loaded collections:**\n\n- **wiki**: 65 documents, 710 embeddings";
      const result = {
        content: [{ type: "text", text: md }],
        structuredContent: { result: md },
        isError: false,
      };
      expect(parseCollectionsResult(result)).toEqual([
        { name: "wiki", documentCount: 65 },
      ]);
    });

    test("parses markdown stuffed into structuredContent.result", () => {
      const md = "- **wiki**: 12 documents\n- **x-feed**: 7 documents";
      const result = {
        content: [],
        structuredContent: { result: md },
      };
      expect(parseCollectionsResult(result)).toEqual([
        { name: "wiki", documentCount: 12 },
        { name: "x-feed", documentCount: 7 },
      ]);
    });
  });

  describe("parseCollectionsMarkdown (huginn-style fallback)", () => {

    test("handles inline bullets on a single line (no newlines)", () => {
      // Some MCP servers serialize the entire response on one line.
      // Regression test for the live failure where the muninn panel showed
      // "Could not parse collections from response" even though MCP debug
      // showed the same data parsing fine when newline-separated.
      const text = "**Loaded collections:** - **nav-wiki**: 65 documents, 710 embeddings (updated: 2026-04-28T06:24:16+00:00) - **melosys-confluence-v3**: 270 documents, 2447 embeddings - **jira-issues**: 2189 documents, 8965 embeddings";
      expect(parseCollectionsMarkdown(text)).toEqual([
        { name: "nav-wiki", documentCount: 65 },
        { name: "melosys-confluence-v3", documentCount: 270 },
        { name: "jira-issues", documentCount: 2189 },
      ]);
    });
  });

  describe("findCriticalDown", () => {
    test("returns only servers that are critical AND down", () => {
      const servers: McpServerStatus[] = [
        { name: "a", displayName: "A", status: "ok", lastCheckedMs: 0, critical: true },
        { name: "b", displayName: "B", status: "down", lastCheckedMs: 0, critical: true },
        { name: "c", displayName: "C", status: "down", lastCheckedMs: 0, critical: false },
        { name: "d", displayName: "D", status: "ok", lastCheckedMs: 0, critical: false },
      ];
      expect(findCriticalDown(servers).map((s) => s.name)).toEqual(["b"]);
    });
  });

  describe("preflightMcpForRequest", () => {
    test("emits intent for each critical-down server", async () => {
      const dir = makeBotDir({
        mcpServers: {
          yggdrasil: { type: "http", url: "http://127.0.0.1:1/mcp" },
          gmail: { type: "http", url: "http://127.0.0.1:1/mcp" },
        },
      });
      try {
        const bot = makeBot(dir, {
          name: "preflight-bot",
          mcpStatus: { critical: ["yggdrasil"] },
        });
        const events: Array<{ type: string; text: string }> = [];
        const result = await preflightMcpForRequest(bot, (e) => events.push(e));
        expect(result).toHaveLength(1);
        expect(result[0]!.name).toBe("yggdrasil");
        expect(events).toHaveLength(1);
        expect(events[0]!.text).toContain("Yggdrasil");
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    test("emits nothing when no critical servers are down", async () => {
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, {
          name: "all-noncritical-bot",
          mcpStatus: { critical: [] },
        });
        const events: Array<{ type: string; text: string }> = [];
        const result = await preflightMcpForRequest(bot, (e) => events.push(e));
        expect(result).toEqual([]);
        expect(events).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true });
      }
    });

    test("does not probe when bot declares no critical servers", async () => {
      // Per-request preflight is a hot path. With no critical servers there
      // is nothing to warn about, so we should skip the probe entirely.
      const dir = makeBotDir({
        mcpServers: { dead: { type: "http", url: "http://127.0.0.1:1/mcp" } },
      });
      try {
        const bot = makeBot(dir, { name: "no-probe-bot" });
        await preflightMcpForRequest(bot);
        expect(getCachedMcpStatus("no-probe-bot")).toBeNull();
      } finally {
        rmSync(dir, { recursive: true });
      }
    });
  });
});
