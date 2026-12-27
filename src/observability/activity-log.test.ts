/**
 * **This file gets its OWN `&& bun test <file>` link in both `test` and
 * `test:unit`** (package.json) — the placement is load-bearing and invisible
 * from the file alone. It calls `mock.module("../logging.ts")`, which
 * invalidates the real logger for the WHOLE `bun test` process graph, so any
 * other file sharing the chunk that asserts on emitted log records sees none.
 * Measured: with this file in `test:unit`'s first chunk,
 * `wiki-readonly.test.ts`'s "a route refusal is logged" failed
 * (`expect(hit).toBeDefined()` → undefined) while passing alone — the trap
 * `watchers/runner.test.ts` documents, in the logging direction.
 */

import { describe, test, expect, mock, beforeEach, setSystemTime } from "bun:test";
import type { ActivityEvent } from "../types.ts";

const saveActivity = mock((_: Partial<ActivityEvent>) => Promise.resolve());

// Mock the DB module before importing activity-log
mock.module("../db/activity.ts", () => ({
  saveActivity,
  getRecentActivity: mock(() => Promise.resolve([])),
}));

// Mock the logging module
mock.module("../logging.ts", () => ({
  getLog: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  }),
}));

// Re-import to get a fresh module with mocks applied
const { activityLog, computeStats } = await import("./activity-log.ts");

function ev(extra: Partial<ActivityEvent>): ActivityEvent {
  return {
    id: crypto.randomUUID(),
    type: "message_out",
    timestamp: Date.now(),
    text: "x",
    ...extra,
  };
}

// Note: ActivityLog is a singleton with no reset method. Tests are written
// to be order-independent by measuring existing state before asserting.

describe("ActivityLog", () => {
  test("forgetThread drops that thread's message events from the ring, and nothing else", () => {
    const of = (threadId?: string) => (threadId ? { metadata: { threadId } } : {});
    const gone = [activityLog.push("message_in", "t1 in", of("t1")), activityLog.push("message_out", "t1 out", of("T1"))];
    const kept = [
      activityLog.push("message_in", "t2 in", of("t2")),
      activityLog.push("message_in", "no thread"),
      activityLog.push("system", "t1 system", of("t1")),
    ];
    activityLog.forgetThread("t1");
    const ids = activityLog.getAll().map((e) => e.id);
    expect(gone.filter((e) => ids.includes(e.id))).toEqual([]);
    expect(kept.filter((e) => ids.includes(e.id))).toHaveLength(3);
  });

  describe("push()", () => {
    test("adds events and returns them", () => {
      const event = activityLog.push("message_in", "Hello from Alice", {
        username: "alice",
        botName: "jarvis",
      });

      expect(event.id).toBeDefined();
      expect(event.type).toBe("message_in");
      expect(event.text).toBe("Hello from Alice");
      expect(event.username).toBe("alice");
      expect(event.botName).toBe("jarvis");
      expect(event.timestamp).toBeNumber();
    });

    test("assigns unique IDs to each event", () => {
      const e1 = activityLog.push("message_in", "First");
      const e2 = activityLog.push("message_in", "Second");
      expect(e1.id).not.toBe(e2.id);
    });

    test("saves the event as it is, its id and time included", async () => {
      await activityLog.loadFromDb(); // turns on the write
      const event = activityLog.push("message_out", "Saved", { userId: "u1", username: "alice", botName: "bot1", durationMs: 5, costUsd: 0.1, metadata: { totalMs: 5 } });
      expect(saveActivity.mock.lastCall![0]).toEqual(event);
    });

    test("events of one moment get rising times, and a clock set back by more than a second is followed", () => {
      try {
        const now = Date.now() + 60_000;
        setSystemTime(now);
        expect([1, 2, 3].map((n) => activityLog.push("system", `Burst ${n}`).timestamp)).toEqual([now, now + 1, now + 2]);
        setSystemTime(now - 600);
        expect(activityLog.push("system", "Set back a little").timestamp).toBe(now + 3);
        setSystemTime(now - 1_100);
        expect(activityLog.push("system", "Set back by more than a second").timestamp).toBe(now - 1_100);
      } finally {
        setSystemTime();
      }
    });
  });

  describe("getRecent()", () => {
    test("returns last N events", () => {
      // Push events with unique prefix so we can identify them
      const prefix = `recent-test-${Date.now()}`;
      for (let i = 0; i < 5; i++) {
        activityLog.push("message_in", `${prefix}-${i}`);
      }

      const recent = activityLog.getRecent(3);
      expect(recent).toHaveLength(3);
      // Should contain our last 3 pushed events (most recent last)
      expect(recent[2]!.text).toBe(`${prefix}-4`);
      expect(recent[1]!.text).toBe(`${prefix}-3`);
      expect(recent[0]!.text).toBe(`${prefix}-2`);
    });

    test("defaults to 50 events", () => {
      const recent = activityLog.getRecent();
      expect(recent.length).toBeLessThanOrEqual(50);
    });
  });

  describe("getAll()", () => {
    test("returns a copy of all events", () => {
      const initialCount = activityLog.getAll().length;
      activityLog.push("system", "Test event");

      const all = activityLog.getAll();
      expect(all.length).toBe(initialCount + 1);

      // Should be a copy, not the internal array
      all.push({
        id: "fake",
        type: "system",
        timestamp: Date.now(),
        text: "injected",
      });
      expect(activityLog.getAll().length).toBe(initialCount + 1);
    });
  });

  describe("subscribe()", () => {
    test("notifies subscriber on new events", () => {
      const received: ActivityEvent[] = [];
      const unsub = activityLog.subscribe((e) => received.push(e));

      activityLog.push("message_in", "Subscribed event");

      expect(received).toHaveLength(1);
      expect(received[0]!.text).toBe("Subscribed event");

      unsub();
    });

    test("returns unsubscribe function that stops notifications", () => {
      const received: ActivityEvent[] = [];
      const unsub = activityLog.subscribe((e) => received.push(e));

      activityLog.push("message_in", "Before unsub");
      unsub();
      activityLog.push("message_in", "After unsub");

      expect(received).toHaveLength(1);
      expect(received[0]!.text).toBe("Before unsub");
    });

    test("supports multiple subscribers", () => {
      const received1: ActivityEvent[] = [];
      const received2: ActivityEvent[] = [];
      const unsub1 = activityLog.subscribe((e) => received1.push(e));
      const unsub2 = activityLog.subscribe((e) => received2.push(e));

      activityLog.push("system", "Multi-subscriber event");

      expect(received1).toHaveLength(1);
      expect(received2).toHaveLength(1);

      unsub1();
      unsub2();
    });
  });

  describe("ring buffer", () => {
    test("discards oldest events when exceeding 500", () => {
      // First, note how many events already exist
      const existingCount = activityLog.getAll().length;
      const toAdd = 500 - existingCount + 10; // exceed by 10

      for (let i = 0; i < toAdd; i++) {
        activityLog.push("system", `Buffer event ${i}`);
      }

      const all = activityLog.getAll();
      expect(all.length).toBe(500);

      // The oldest events should have been discarded
      // The last event should be the most recent one we pushed
      expect(all[all.length - 1]!.text).toBe(`Buffer event ${toAdd - 1}`);
    });
  });

  describe("stats", () => {
    test("calculates stats from events", () => {
      const stats = activityLog.stats;
      expect(stats).toHaveProperty("messagesToday");
      expect(stats).toHaveProperty("avgResponseTime");
      expect(stats).toHaveProperty("totalCost");
      expect(stats).toHaveProperty("totalEvents");
      expect(typeof stats.messagesToday).toBe("number");
      expect(typeof stats.avgResponseTime).toBe("number");
      expect(typeof stats.totalCost).toBe("number");
      expect(typeof stats.totalEvents).toBe("number");
      expect(stats.totalEvents).toBeGreaterThan(0);
    });

    test("counts messages from today", () => {
      // Push a message_in event (today)
      activityLog.push("message_in", "Today's message");
      const stats = activityLog.stats;
      expect(stats.messagesToday).toBeGreaterThanOrEqual(1);
    });

    test("calculates average response time from message_out events with durationMs", () => {
      activityLog.push("message_out", "Response 1", { durationMs: 100 });
      activityLog.push("message_out", "Response 2", { durationMs: 300 });

      const stats = activityLog.stats;
      expect(stats.avgResponseTime).toBeGreaterThan(0);
    });

    test("sums total cost from all events", () => {
      activityLog.push("message_out", "Costly response", { costUsd: 0.05 });

      const stats = activityLog.stats;
      expect(stats.totalCost).toBeGreaterThanOrEqual(0.05);
    });
  });

  describe("computeStats (pure)", () => {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const yesterday = todayStart - 12 * 60 * 60 * 1000; // before todayStart

    test("totalCost only sums today's events, not all-time", () => {
      const events = [
        ev({ timestamp: yesterday, costUsd: 1.0 }),
        ev({ timestamp: todayStart + 1000, costUsd: 0.25 }),
        ev({ timestamp: todayStart + 2000, costUsd: 0.75 }),
      ];
      const stats = computeStats(events, todayStart);
      // Yesterday's $1.00 must be excluded.
      expect(stats.totalCost).toBeCloseTo(1.0, 6);
      expect(stats.totalEvents).toBe(3); // totalEvents still all-time
    });

    test("totalCost is 0 when no events fall on today", () => {
      const events = [ev({ timestamp: yesterday, costUsd: 5.0 })];
      const stats = computeStats(events, todayStart);
      expect(stats.totalCost).toBe(0);
    });

    test("messagesToday counts only today's message_in events", () => {
      const events = [
        ev({ type: "message_in", timestamp: yesterday }),
        ev({ type: "message_in", timestamp: todayStart + 1000 }),
        ev({ type: "message_in", timestamp: todayStart + 2000 }),
      ];
      expect(computeStats(events, todayStart).messagesToday).toBe(2);
    });

    test("avgResponseTime averages durationMs across all message_out events", () => {
      const events = [
        ev({ type: "message_out", durationMs: 100 }),
        ev({ type: "message_out", durationMs: 300 }),
      ];
      expect(computeStats(events, todayStart).avgResponseTime).toBe(200);
    });
  });
});
