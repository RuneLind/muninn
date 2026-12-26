import { test, expect } from "bun:test";
import {
  assembleAttention,
  countProblems,
  isWatcherStale,
  type AttentionDeps,
} from "./home-attention.ts";
import type { Watcher } from "../types.ts";
import type { RecentTraceRow } from "../db/agent-activity.ts";

const NOW = Date.parse("2026-07-21T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;

function watcher(over: Partial<Watcher> = {}): Watcher {
  return {
    id: "w1",
    userId: "u1",
    botName: "jarvis",
    name: "Email",
    type: "email",
    config: {},
    intervalMs: HOUR,
    enabled: true,
    lastRunAt: NOW - 10 * 60_000, // 10m ago (fresh)
    lastSuccessAt: null,
    lastNotifiedIds: [],
    forceNextRun: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function trace(over: Partial<RecentTraceRow> = {}): RecentTraceRow {
  return {
    traceId: "t1",
    name: "telegram_message",
    status: "ok",
    botName: "jarvis",
    startedAt: NOW - HOUR,
    durationMs: 1000,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    ...over,
  };
}

function deps(over: Partial<AttentionDeps> = {}): AttentionDeps {
  return {
    getWatchers: async () => [],
    getDraftCounts: async () => [],
    getWikiDraftCounts: async () => [],
    getRecentTraces: async () => [],
    ...over,
  };
}

// ── isWatcherStale ────────────────────────────────────────────────────────────

test("pure-interval watcher: fresh is not stale", () => {
  expect(isWatcherStale(watcher({ lastRunAt: NOW - HOUR }), NOW)).toBe(false);
});

test("pure-interval watcher: past 2×interval is stale", () => {
  // 1h interval, last ran 3h ago → 3h > 2h → stale.
  expect(isWatcherStale(watcher({ intervalMs: HOUR, lastRunAt: NOW - 3 * HOUR }), NOW)).toBe(true);
});

test("disabled watcher is never stale", () => {
  expect(isWatcherStale(watcher({ enabled: false, lastRunAt: NOW - 10 * DAY }), NOW)).toBe(false);
});

test("never-run watcher is not flagged (no baseline)", () => {
  expect(isWatcherStale(watcher({ lastRunAt: null }), NOW)).toBe(false);
});

test("hour-gated short-interval watcher is NOT stale from the interval floor", () => {
  // The real X Daily Digest: 5min interval but config.hour=12; last ran 56m ago.
  // Naive lastRunAt+2×5min would flag it — the day-floor rule must not.
  const w = watcher({ intervalMs: 5 * 60_000, config: { hour: 12 }, lastRunAt: NOW - 56 * 60_000 });
  expect(isWatcherStale(w, NOW)).toBe(false);
});

test("hour-gated watcher IS stale when overdue by >2 days", () => {
  const w = watcher({ intervalMs: 5 * 60_000, config: { hour: 12 }, lastRunAt: NOW - 3 * DAY });
  expect(isWatcherStale(w, NOW)).toBe(true);
});

test("bot-owned wiki: bot-keyed + wiki-keyed drafts for the same name coexist as distinct items", async () => {
  // Fix 3(b): a bot wiki (e.g. jarvis) can have BOTH bot-keyed gardener drafts and
  // wiki-keyed consolidation `synthesis` drafts. The two counters are disjoint, so
  // both surface — the bot-keyed one at /wiki/gardener, the wiki-keyed one at
  // ?wiki=jarvis. They must NOT collapse into one (no double-count).
  const overview = await assembleAttention(
    deps({
      getDraftCounts: async () => [{ bot: "jarvis", count: 2 }],
      getWikiDraftCounts: async () => [{ wiki: "jarvis", count: 3 }],
    }),
    NOW,
  );
  const drafts = overview.items.filter((i) => i.kind === "gardener_drafts");
  expect(drafts).toHaveLength(2);
  // Bot-keyed (single bot ⇒ unqualified /wiki/gardener).
  const botItem = drafts.find((i) => i.actionHref === "/wiki/gardener")!;
  expect(botItem.text).toContain("2 drafts");
  // Wiki-keyed for the SAME name links with ?wiki=jarvis.
  const wikiItem = drafts.find((i) => i.actionHref === "/wiki/gardener?wiki=jarvis")!;
  expect(wikiItem.text).toContain("3 drafts");
  expect(wikiItem.text).toContain("consolidation gardener");
});

test("wiki-keyed draft source degrades to errors[] without failing the page", async () => {
  const overview = await assembleAttention(
    deps({
      getWikiDraftCounts: async () => {
        throw new Error("registry down");
      },
      getDraftCounts: async () => [{ bot: "jarvis", count: 1 }],
    }),
    NOW,
  );
  expect(overview.errors!.join()).toContain("wiki-drafts");
  // The bot-keyed drafts still assembled.
  expect(overview.items.some((i) => i.kind === "gardener_drafts")).toBe(true);
});

test("old failed runs outside the 24h window are excluded", async () => {
  const overview = await assembleAttention(
    deps({
      getRecentTraces: async () => [
        trace({ status: "error", startedAt: NOW - 30 * HOUR }), // too old
      ],
    }),
    NOW,
  );
  expect(overview.items).toHaveLength(0);
});

test("never 5xx — a degraded source lands in errors[] and others still assemble", async () => {
  const overview = await assembleAttention(
    deps({
      getWatchers: async () => {
        throw new Error("db down");
      },
      getDraftCounts: async () => [{ bot: "jarvis", count: 1 }],
    }),
    NOW,
  );
  expect(overview.errors).toBeDefined();
  expect(overview.errors!.join()).toContain("watchers");
  // The healthy draft source still produced its item.
  expect(overview.items.some((i) => i.kind === "gardener_drafts")).toBe(true);
});

test("countProblems: drafts are no problem, and nothing found is only good news when every source was read", async () => {
  const broken = async () => { throw new Error("no answer"); };
  const count = async (over: Partial<AttentionDeps>) => countProblems(await assembleAttention(deps(over), NOW));
  const late = async () => [watcher({ lastRunAt: NOW - 3 * HOUR })];
  const drafts = async () => [{ bot: "harbourbot", count: 2 }];
  expect(await count({})).toBe(0);
  expect(await count({ getDraftCounts: drafts })).toBe(0);
  expect(await count({ getDraftCounts: drafts, getWatchers: late })).toBe(1);
  expect(await count({ getRecentTraces: broken, getWatchers: late })).toBe(1);
  await expect(count({ getRecentTraces: broken })).rejects.toThrow("not every source");
});

test("a late watcher links to the section of the status page", async () => {
  const { items } = await assembleAttention(deps({ getWatchers: async () => [watcher({ lastRunAt: NOW - 3 * HOUR })] }), NOW);
  expect(items.map((i) => i.actionHref)).toEqual(["/status#schedules-watchers"]);
});
