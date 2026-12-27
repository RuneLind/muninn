import { test, expect } from "bun:test";
import {
  assembleAttention,
  isWatcherStale,
  type AttentionDeps,
} from "./home-attention.ts";
import type { Watcher } from "../types.ts";
import type { FailedRunsRow } from "../db/agent-activity.ts";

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

function failed(over: Partial<FailedRunsRow> = {}): FailedRunsRow {
  return { kind: "chat", watcherName: null, botName: "harbour", times: 1, traceId: "t1", lastAt: NOW - HOUR, ...over };
}

function deps(over: Partial<AttentionDeps> = {}): AttentionDeps {
  return {
    getWatchers: async () => [],
    getDraftCounts: async () => [],
    getWikiDraftCounts: async () => [],
    getFailedRuns: async () => [],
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

test("equal failures are one item with how many times, linked to the newest trace, and a single one has no number", async () => {
  const { items } = await assembleAttention(
    deps({
      getFailedRuns: async () => [
        failed({ times: 6, traceId: "newest-chat" }),
        failed({ kind: "watcher:email", traceId: "only-email", lastAt: NOW - 2 * HOUR }),
        failed({ botName: null, times: 2, traceId: "no-bot", lastAt: NOW - 3 * HOUR }),
      ],
    }),
    NOW,
  );
  const line = { kind: "failed_run", tone: "error", actionLabel: "Trace →" } as const;
  expect(items).toStrictEqual([
    { ...line, text: "Chat turn (harbour) failed", times: 6, actionHref: "/traces#newest-chat" },
    { ...line, text: "Watcher email (harbour) failed", actionHref: "/traces#only-email" },
    { ...line, text: "Chat turn failed", times: 2, actionHref: "/traces#no-bot" },
  ]);
});

test("a failed watcher is named as the late one is, and by its type when its run carries no name", async () => {
  const { items } = await assembleAttention(
    deps({
      getFailedRuns: async () => [failed({ kind: "watcher:x", watcherName: "Harbour news" }), failed({ kind: "watcher:x" })],
    }),
    NOW,
  );
  expect(items.map((i) => i.text)).toEqual(['Watcher "Harbour news" (harbour) failed', "Watcher x (harbour) failed"]);
});

test("at most five failures are listed, in the order they came", async () => {
  const rows = [1, 2, 3, 4, 5, 6].map((n) => failed({ kind: `watcher:w${n}`, traceId: `t${n}` }));
  const { items } = await assembleAttention(deps({ getFailedRuns: async () => rows }), NOW);
  expect(items.map((i) => i.actionHref)).toEqual(["/traces#t1", "/traces#t2", "/traces#t3", "/traces#t4", "/traces#t5"]);
});

test("a failed read of the failures lands in errors[] and the others still assemble", async () => {
  const { items, errors } = await assembleAttention(
    deps({
      getFailedRuns: async () => {
        throw new Error("db down");
      },
      getDraftCounts: async () => [{ bot: "harbour", count: 1 }],
    }),
    NOW,
  );
  expect(errors).toEqual(["traces: db down"]);
  expect(items.map((i) => i.kind)).toEqual(["gardener_drafts"]);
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
