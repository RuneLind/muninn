/**
 * What `POST /api/wiki/remember` logs of a memory, here one saved without its
 * embedding. RUNS IN ITS OWN `bun test` PROCESS: it `mock.module`s the model
 * call, the embedding and two db modules, which the route has no seam for.
 */
import { expect, mock, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { Hono } from "hono";
import { testTempDirSync } from "../../test/temp-dir.ts";

const root = testTempDirSync(path.join(tmpdir(), "wiki-remember-log-"));
mkdirSync(path.join(root, "bots", "rembot"), { recursive: true });
writeFileSync(path.join(root, "bots", "rembot", "CLAUDE.md"), "Test bot.\n");
writeFileSync(path.join(root, "bots", "rembot", "config.json"), JSON.stringify({ connector: "copilot-sdk" }));
process.env.MUNINN_BOTS_DIR = path.join(root, "bots");

const saved: unknown[] = [];
const haiku = await import("../../ai/haiku-direct.ts");
mock.module("../../ai/haiku-direct.ts", () => ({
  ...haiku,
  callHaikuWithFallback: async () => ({ result: JSON.stringify({ content: "c", summary: "A distilled summary", tags: [] }), inputTokens: 1, outputTokens: 1, model: "m" }),
}));
const embeddings = await import("../../ai/embeddings.ts");
mock.module("../../ai/embeddings.ts", () => ({ ...embeddings, generateEmbedding: async () => null }));
const memories = await import("../../db/memories.ts");
mock.module("../../db/memories.ts", () => ({ ...memories, saveMemory: async (m: unknown) => (saved.push(m), "mem-1") }));
const prefs = await import("../../db/chat-preferences.ts");
mock.module("../../db/chat-preferences.ts", () => ({ ...prefs, getBotDefaultUser: async () => "u1" }));
const activity = await import("../../observability/activity-log.ts");
mock.module("../../observability/activity-log.ts", () => ({ ...activity, activityLog: { push: () => {} } }));

const { registerWikiRoutes } = await import("./wiki-routes.ts");
const { __setWikiRegistryForTest } = await import("../../wiki/registry-memo.ts");

test("no log line of a saved memory has its summary", async () => {
  __setWikiRegistryForTest([{ name: "rembot", root, source: "bot" }]);
  const app = new Hono();
  registerWikiRoutes(app, {} as Parameters<typeof registerWikiRoutes>[1]);
  const records: LogRecord[] = [];
  await configure({
    sinks: { capture: (r: LogRecord) => records.push(r) },
    loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "info" }],
    reset: true,
  });
  let status = 0;
  try {
    const res = await app.request("/api/wiki/remember?wiki=rembot", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "q", answer: "a" }),
    });
    status = res.status;
  } finally {
    await reset();
  }
  expect([status, saved.length]).toEqual([200, 1]);
  const said = records.map((r) => `${r.level} ${r.message.map(String).join("")} ${JSON.stringify(r.properties)}`);
  expect(said.filter((line) => line.includes("Wiki remember"))).toEqual([
    'warning Wiki remember: embedding returned null — saving without embedding {"bot":"rembot"}',
    'info Wiki remember: wiki=rembot bot=rembot user=u1 {"wiki":"rembot","bot":"rembot","user":"u1"}',
  ]);
  expect(said.join("\n")).not.toContain("distilled summary");
});
