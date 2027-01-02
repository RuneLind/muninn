/**
 * The weekly run from the check to the saved record, with a fake document service, a fake model and the
 * test database. Own link in the chains: `mock.module`, and the service's address is read at import.
 */
import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { WeeklyGardenerRun } from "../gardener/backlog.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";

const today = new Date().toISOString();
const service = Bun.serve({
  port: 0,
  fetch: (req) => {
    const { pathname } = new URL(req.url);
    if (!pathname.endsWith("/documents")) return Response.json({ text: "# Tides\n\nA text about tides." });
    const documents = [1, 2, 3].map((n) => ({ id: `sea/Tides ${n}.md`, date: today, modified: today, category: "sea" }));
    return Response.json({ documents: pathname.includes("youtube") ? documents : [] });
  },
});
afterAll(() => service.stop(true));
process.env.KNOWLEDGE_API_URL = `http://localhost:${service.port}`;
process.env.DATABASE_URL = TEST_DATABASE_URL; // `loadConfig` requires one

let answer = "";
const real = await import("../ai/haiku-direct.ts");
mock.module("../ai/haiku-direct.ts", () => ({
  ...real,
  callHaikuWithFallback: async () => ({ result: answer, model: "m", inputTokens: 0, outputTokens: 0 }),
}));
const { checkWikiGardener } = await import("./wiki-gardener.ts");
const { getWatcherById, getWatcherSnapshot, saveWatcher } = await import("../db/watchers.ts");
const { WIKI_GARDENER_WEEKLY_RUN_KEY } = await import("../gardener/backlog.ts");

setupTestDb();

const wikiDir = testTempDirSync(path.join(tmpdir(), "muninn-gardener-run-"));
mkdirSync(path.join(wikiDir, "concepts"));
writeFileSync(path.join(wikiDir, "concepts", "Ferns.md"), "---\ntitle: Ferns\ntype: concept\n---\n# Ferns\n");
const bot = { name: "harbourbot", connector: "claude-cli", wikiDir } as unknown as BotConfig;

async function weeklyRun(modelAnswer: string) {
  answer = modelAnswer;
  const id = await saveWatcher({ userId: "u1", botName: "harbourbot", name: "Gardener", type: "wiki-gardener", config: {} });
  const end = await checkWikiGardener((await getWatcherById(id))!, bot).catch((err: Error) => err.message);
  return { end, saved: (await getWatcherSnapshot(id, WIKI_GARDENER_WEEKLY_RUN_KEY)) as WeeklyGardenerRun };
}

test("answers that were cut end the run in an error, and the saved run names them", async () => {
  const { end, saved } = await weeklyRun('[{"topicKey":"tides","kind":"conc');
  expect(end).toBe("the model gave no readable answer about new topics and existing pages to update");
  expect(saved.unread).toEqual(["new topics", "existing pages to update"]);
});

test("empty lists are a quiet week", async () => {
  const { end, saved } = await weeklyRun("[]");
  expect(end).toEqual([]);
  expect(saved).toMatchObject({ clustersFound: 0, kept: 0 });
  expect(saved).not.toHaveProperty("unread");
});
