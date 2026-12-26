import { test, expect, describe, beforeEach, afterEach, mock, setSystemTime } from "bun:test";

// Track all calls to saveSpan and updateSpan
const saveSpanCalls: Array<Record<string, unknown>> = [];
const updateSpanCalls: Array<{ id: string; params: Record<string, unknown> }> = [];

// Ordered log of DB write completions — lets the race regression test assert
// that an UPDATE only fires after its INSERT has resolved.
const writeOrder: string[] = [];
// When true, every saveSpan parks until a resolver in `pendingSaves` is fired,
// simulating an INSERT that lands on a slow pool connection.
let deferSaveSpan = false;
let pendingSaves: Array<() => void> = [];

mock.module("../db/traces.ts", () => ({
  saveSpan: async (params: Record<string, unknown>) => {
    saveSpanCalls.push(params);
    if (deferSaveSpan) {
      await new Promise<void>((resolve) => pendingSaves.push(resolve));
    }
    writeOrder.push("insert");
  },
  updateSpan: async (id: string, params: Record<string, unknown>) => {
    writeOrder.push("update");
    updateSpanCalls.push({ id, params });
  },
}));

// Default: tracing enabled
let tracingEnabledValue = true;
const realConfig = await import("../config.ts");
mock.module("../config.ts", () => ({
  ...realConfig,
  loadConfig: () => ({ tracingEnabled: tracingEnabledValue }),
}));

// Must import after mocks are set up
const { Tracer } = await import("./tracer.ts");

// end()/finish() now chain the UPDATE on the span's INSERT promise, so the
// UPDATE lands a microtask after the call returns rather than synchronously.
// Tests that assert on updateSpanCalls must flush the microtask queue first.
const flushWrites = () => Bun.sleep(0);

describe("Tracer", () => {
  beforeEach(() => {
    saveSpanCalls.length = 0;
    updateSpanCalls.length = 0;
    writeOrder.length = 0;
    deferSaveSpan = false;
    pendingSaves = [];
    tracingEnabledValue = true;
    // Reset the cached _tracingEnabled by creating fresh tracers
    // The module-level cache is set once; we re-import or accept it.
  });

  describe("construction", () => {
    test("creates root span on construction", () => {
      const before = Date.now();
      new Tracer("test-request", { botName: "testbot", userId: "user-1" });

      expect(saveSpanCalls).toHaveLength(1);
      const root = saveSpanCalls[0]!;
      expect(root.name).toBe("test-request");
      expect(root.kind).toBe("root");
      expect(root.botName).toBe("testbot");
      expect(root.userId).toBe("user-1");
      expect(root.parentId).toBeNull();
      expect(root.traceId).toBeDefined();
      expect(root.id).toBeDefined();
      expect((root.startedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    });

    test("a trace opened after the fact starts when the work did, and counts that time", async () => {
      const startedAt = Date.now() - 5000;
      const t = new Tracer("late", { startedAt });
      expect((saveSpanCalls[0]!.startedAt as Date).getTime()).toBe(startedAt);
      t.finish("error");
      await Bun.sleep(1);
      expect(updateSpanCalls[0]!.params.durationMs).toBeGreaterThanOrEqual(5000);
      expect(updateSpanCalls[0]!.params.durationMs).toBeLessThan(9000);
    });

    test("uses provided traceId for child tracers", () => {
      const parentTraceId = "parent-trace-123";
      const tracer = new Tracer("child-task", {
        traceId: parentTraceId,
        parentId: "parent-span-456",
      });

      expect(tracer.traceId).toBe(parentTraceId);
      const root = saveSpanCalls.at(-1)!;
      expect(root.traceId).toBe(parentTraceId);
      expect(root.parentId).toBe("parent-span-456");
      expect(root.kind).toBe("span"); // not "root" when parentId is provided
    });

    test("sets platform and username in root span", () => {
      new Tracer("telegram-msg", {
        botName: "jarvis",
        userId: "u1",
        username: "alice",
        platform: "telegram",
      });

      const root = saveSpanCalls[0]!;
      expect(root.username).toBe("alice");
      expect(root.platform).toBe("telegram");
    });
  });

  describe("sleep", () => {
    // Moves `Date.now()` and leaves `performance.now()`, as a sleeping Mac does.
    const sleepFor = (ms: number) => setSystemTime(new Date(Date.now() + ms));
    const attrs = () => updateSpanCalls.map((c) => c.params.attributes);
    afterEach(() => { setSystemTime(); });

    test("the root and an open step say how long the machine slept, beside their own attributes", async () => {
      const t = new Tracer("run");
      t.start("step");
      sleepFor(600_000);
      t.end("step", { count: 1 });
      t.finish("ok", { type: "email" });
      await flushWrites();
      const about = expect.closeTo(600_000, -3);
      expect(attrs()).toEqual([{ count: 1, sleptMs: about }, { type: "email", sleptMs: about }]);
      for (const c of updateSpanCalls) expect(c.params.durationMs).toBeLessThan(5_000);
    });

    test("a run that failed says it too", async () => {
      const t = new Tracer("run");
      sleepFor(600_000);
      t.error("timed out");
      await flushWrites();
      expect(attrs()).toEqual([{ error: "timed out", sleptMs: expect.any(Number) }]);
    });

    test("a sleep after the end, before the row is written, is not in it", async () => {
      const t = new Tracer("run");
      t.start("step");
      t.end("step");
      t.finish("ok");
      sleepFor(600_000); // both updates still wait for their insert
      await flushWrites();
      expect(attrs()).toEqual([undefined, undefined]);
    });

    test("a step that opened after the sleep has no sleep of its own", async () => {
      const t = new Tracer("run");
      sleepFor(600_000);
      t.start("step");
      t.end("step");
      await flushWrites();
      expect(attrs()).toEqual([undefined]);
    });

    test("a step that opens after a sleep in its run is stored with that sleep", () => {
      const t = new Tracer("run");
      t.start("first", { count: 1 });
      sleepFor(600_000);
      t.start("second", { count: 2 });
      expect(saveSpanCalls.slice(1).map((c) => c.attributes)).toEqual([{ count: 1 }, { count: 2, sleptBeforeMs: expect.closeTo(600_000, -3) }]);
    });

    test("no sleep, a clock set 2 s forward and an earlier start time say nothing", async () => {
      new Tracer("plain").finish("ok");
      const t = new Tracer("nudged");
      sleepFor(2_000);
      t.finish("ok");
      new Tracer("late", { startedAt: Date.now() - 3_600_000 }).finish("ok");
      await flushWrites();
      expect(attrs()).toEqual([undefined, undefined, undefined]);
    });

    test("a finished tool step gets no mark", async () => {
      const t = new Tracer("run");
      t.start("step");
      sleepFor(600_000);
      saveSpanCalls.length = 0;
      t.addSubSpan(t.addChildSpan("step", "tool", 50, { toolId: "a" }), "stage", 10, { stage: "b" });
      expect(saveSpanCalls.map((c) => c.attributes)).toEqual([{ toolId: "a" }, { stage: "b" }]);
    });
  });

  test("the root span is stored with the attributes it was opened with", () => {
    new Tracer("run", { attributes: { watcherName: "Harbour mail" } });
    expect(saveSpanCalls[0]!.attributes).toEqual({ watcherName: "Harbour mail" });
  });

  describe("span creation with start()", () => {
    test("creates child span under root", () => {
      const tracer = new Tracer("request");
      saveSpanCalls.length = 0; // clear root span

      tracer.start("claude");

      expect(saveSpanCalls).toHaveLength(1);
      const span = saveSpanCalls[0]!;
      expect(span.name).toBe("claude");
      expect(span.kind).toBe("span");
      expect(span.traceId).toBe(tracer.traceId);
      expect(span.parentId).toBeDefined(); // root span id
      expect(span.startedAt).toBeInstanceOf(Date);
    });

    test("includes attributes in span", () => {
      const tracer = new Tracer("request");
      saveSpanCalls.length = 0;

      tracer.start("claude", { model: "sonnet", inputTokens: 5000 });

      const span = saveSpanCalls[0]!;
      expect(span.attributes).toEqual({ model: "sonnet", inputTokens: 5000 });
    });
  });

  describe("span completion with end()", () => {
    test("updates span with duration and ok status", async () => {
      const tracer = new Tracer("request");
      tracer.start("claude");

      // Small delay to ensure non-zero duration
      await Bun.sleep(5);

      const durationMs = tracer.end("claude");
      await flushWrites();

      expect(durationMs).toBeGreaterThan(0);
      expect(updateSpanCalls).toHaveLength(1);
      const update = updateSpanCalls[0]!;
      expect(update.params.status).toBe("ok");
      expect(update.params.durationMs).toBeGreaterThan(0);
      expect(typeof update.params.durationMs).toBe("number");
    });

    test("end() with status \"error\" carries error status on the span update", async () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      tracer.end("claude", { error: "boom" }, "error");
      await flushWrites();

      expect(updateSpanCalls).toHaveLength(1);
      expect(updateSpanCalls[0]!.params.status).toBe("error");
      expect(updateSpanCalls[0]!.params.attributes).toEqual({ error: "boom" });
    });

    test("end() with an { error } attribute but no status stays ok (status is never inferred)", async () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      tracer.end("claude", { error: "boom" });
      await flushWrites();

      expect(updateSpanCalls[0]!.params.status).toBe("ok");
    });

    test("includes attributes in span end", async () => {
      const tracer = new Tracer("request");
      tracer.start("claude");

      await Bun.sleep(1);
      tracer.end("claude", { outputTokens: 1000 });
      await flushWrites();

      const update = updateSpanCalls[0]!;
      expect(update.params.attributes).toEqual({ outputTokens: 1000 });
    });
  });

  describe("parent-child span nesting", () => {
    test("child spans share the same traceId", () => {
      const tracer = new Tracer("request");
      saveSpanCalls.length = 0;

      tracer.start("prompt_build");
      tracer.start("claude");

      expect(saveSpanCalls).toHaveLength(2);
      expect(saveSpanCalls[0]!.traceId).toBe(tracer.traceId);
      expect(saveSpanCalls[1]!.traceId).toBe(tracer.traceId);
    });

    test("child spans have root as parentId", () => {
      const tracer = new Tracer("request");
      // The root span's id is saveSpanCalls[0].id
      const rootId = saveSpanCalls[0]!.id;
      saveSpanCalls.length = 0;

      tracer.start("child-1");
      tracer.start("child-2");

      expect(saveSpanCalls[0]!.parentId).toBe(rootId);
      expect(saveSpanCalls[1]!.parentId).toBe(rootId);
    });

    test("addChildSpan creates completed span under a parent span", () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      saveSpanCalls.length = 0;

      tracer.addChildSpan("claude", "tool:Read", 150, { toolName: "Read" });

      expect(saveSpanCalls).toHaveLength(1);
      const child = saveSpanCalls[0]!;
      expect(child.name).toBe("tool:Read");
      expect(child.durationMs).toBe(150);
      expect(child.kind).toBe("span");
      expect(child.attributes).toEqual({ toolName: "Read" });
    });

    test("addChildSpan uses root span if parent label not found", () => {
      const tracer = new Tracer("request");
      const rootId = saveSpanCalls[0]!.id;
      saveSpanCalls.length = 0;

      tracer.addChildSpan("nonexistent", "orphan-tool", 100);

      expect(saveSpanCalls).toHaveLength(1);
      expect(saveSpanCalls[0]!.parentId).toBe(rootId);
    });

    test("the persisted span and the child-offset anchor share one start time", () => {
      // Two `new Date()` reads in `start()` could straddle a millisecond, so the
      // span written to the DB and the span children are anchored to disagreed by
      // 1 ms. Green on a developer's machine either way; it surfaced as a CI-only
      // failure of the test below.
      const tracer = new Tracer("request");
      tracer.start("claude");
      const persisted = (saveSpanCalls[1]!.startedAt as Date).getTime();
      saveSpanCalls.length = 0;

      // A zero offset makes the child's start the anchor itself.
      tracer.addChildSpan("claude", "tool:Write", 200, undefined, 0);
      expect((saveSpanCalls[0]!.startedAt as Date).getTime()).toBe(persisted);
    });

    test("addChildSpan with startOffsetMs sets correct start time", () => {
      const tracer = new Tracer("request");
      tracer.start("claude");

      // Capture the parent span's start time
      const parentStart = saveSpanCalls[1]!.startedAt as Date;
      saveSpanCalls.length = 0;

      tracer.addChildSpan("claude", "tool:Write", 200, undefined, 5000);

      const child = saveSpanCalls[0]!;
      const childStart = child.startedAt as Date;
      expect(childStart.getTime()).toBe(parentStart.getTime() + 5000);
    });

    test("addChildSpan without startOffsetMs anchors so the bar ends at 'now'", () => {
      // Regression: an undefined startOffsetMs used to anchor the span at the
      // parent's startedAt, which made tool spans render at the very left of
      // the waterfall. Fallback now matches addSubSpan: end edge at Date.now().
      const tracer = new Tracer("request");
      tracer.start("claude");
      saveSpanCalls.length = 0;

      const before = Date.now();
      tracer.addChildSpan("claude", "tool:Read", 200);
      const after = Date.now();

      const child = saveSpanCalls[0]!;
      const childStart = (child.startedAt as Date).getTime();
      expect(childStart).toBeGreaterThanOrEqual(before - 200);
      expect(childStart).toBeLessThanOrEqual(after - 200);
    });

    test("addChildSpan returns the new span id matching the saved span", () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      saveSpanCalls.length = 0;

      const id = tracer.addChildSpan("claude", "tool:Read", 50);

      expect(typeof id).toBe("string");
      expect(id.length).toBeGreaterThan(0);
      expect(saveSpanCalls[0]!.id).toBe(id);
    });

    test("addSubSpan nests under an arbitrary parent span id", () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      const toolSpanId = tracer.addChildSpan("claude", "tool:knowledge-search", 500);
      saveSpanCalls.length = 0;

      const stageId = tracer.addSubSpan(toolSpanId, "rerank.ce", 200, { collection: "x" });

      expect(saveSpanCalls).toHaveLength(1);
      const stage = saveSpanCalls[0]!;
      expect(stage.id).toBe(stageId);
      expect(stage.parentId).toBe(toolSpanId);
      expect(stage.name).toBe("rerank.ce");
      expect(stage.durationMs).toBe(200);
      expect(stage.attributes).toEqual({ collection: "x" });
    });

    test("addSubSpan honors parentStartedAt and startOffsetMs", () => {
      const tracer = new Tracer("request");
      const parentStart = new Date("2026-01-01T00:00:00Z");
      saveSpanCalls.length = 0;

      tracer.addSubSpan("parent-uuid", "stage", 30, undefined, {
        parentStartedAt: parentStart,
        startOffsetMs: 100,
      });

      const stage = saveSpanCalls[0]!;
      const start = stage.startedAt as Date;
      expect(start.getTime()).toBe(parentStart.getTime() + 100);
    });
  });

  describe("events", () => {
    test("creates event span with zero duration", () => {
      const tracer = new Tracer("request");
      saveSpanCalls.length = 0;

      tracer.event("user-message-received", { messageLength: 42 });

      expect(saveSpanCalls).toHaveLength(1);
      const ev = saveSpanCalls[0]!;
      expect(ev.name).toBe("user-message-received");
      expect(ev.kind).toBe("event");
      expect(ev.durationMs).toBe(0);
      expect(ev.attributes).toEqual({ messageLength: 42 });
    });
  });

  describe("finish", () => {
    test("finishes root span with ok status", async () => {
      const tracer = new Tracer("request");

      await Bun.sleep(2);
      tracer.finish();
      await flushWrites();

      expect(updateSpanCalls).toHaveLength(1);
      const update = updateSpanCalls[0]!;
      expect(update.params.status).toBe("ok");
      expect(update.params.durationMs).toBeGreaterThan(0);
    });

    test("finishes root span with error status", async () => {
      const tracer = new Tracer("request");
      tracer.finish("error", { reason: "timeout" });
      await flushWrites();

      expect(updateSpanCalls).toHaveLength(1);
      const update = updateSpanCalls[0]!;
      expect(update.params.status).toBe("error");
      expect(update.params.attributes).toEqual({ reason: "timeout" });
    });

    test("finish includes attributes", async () => {
      const tracer = new Tracer("request");
      tracer.finish("ok", { inputTokens: 3000, outputTokens: 500 });
      await flushWrites();

      const update = updateSpanCalls[0]!;
      expect(update.params.attributes).toEqual({
        inputTokens: 3000,
        outputTokens: 500,
      });
    });
  });

  describe("error", () => {
    test("finishes with error status and Error message", async () => {
      const tracer = new Tracer("request");
      tracer.error(new Error("Something went wrong"));
      await flushWrites();

      expect(updateSpanCalls).toHaveLength(1);
      const update = updateSpanCalls[0]!;
      expect(update.params.status).toBe("error");
      expect(update.params.attributes).toEqual({
        error: "Something went wrong",
      });
    });
  });

  describe("timing delegation", () => {
    test("totalMs returns elapsed time since construction", async () => {
      const tracer = new Tracer("request");
      await Bun.sleep(5);
      const total = tracer.totalMs();
      expect(total).toBeGreaterThan(0);
    });

    test("summary returns timing marks", async () => {
      const tracer = new Tracer("request");
      tracer.start("prompt_build");
      await Bun.sleep(2);
      tracer.end("prompt_build");

      tracer.start("claude");
      await Bun.sleep(2);
      tracer.end("claude");

      const summary = tracer.summary();
      expect(summary.prompt_build).toBeGreaterThan(0);
      expect(summary.claude).toBeGreaterThan(0);
    });

    test("formatTelegram returns formatted timing string", async () => {
      const tracer = new Tracer("request");
      tracer.start("claude");
      await Bun.sleep(2);
      tracer.end("claude");

      const formatted = tracer.formatTelegram({
        inputTokens: 3000,
        outputTokens: 500,
      });
      expect(formatted).toContain("total");
      expect(formatted).toContain("claude");
      expect(formatted).toContain("3.0k in");
      expect(formatted).toContain("500 out");
    });
  });

  describe("insert/update ordering (span-attr race)", () => {
    test("end() UPDATE waits for start() INSERT even on a zero-duration span", async () => {
      // Simulate the production race: the INSERT lands on a slow pool
      // connection while start→end runs with ~0ms between them. The UPDATE
      // (carrying attributes) must not fire before the INSERT resolves,
      // otherwise it updates 0 rows and the attributes are silently lost.
      deferSaveSpan = true;
      const tracer = new Tracer("request");
      tracer.start("resolve");
      tracer.end("resolve", { creates: 3, updates: 1 });

      // Synchronously after end(): the INSERT is still parked, so the UPDATE
      // must not have run yet.
      expect(updateSpanCalls).toHaveLength(0);
      expect(writeOrder).toEqual([]);

      // Land all parked INSERTs, then flush the chained microtasks.
      pendingSaves.forEach((r) => r());
      await Bun.sleep(5);

      // The UPDATE ran after the span's INSERT, and carries the attributes.
      const spanUpdate = updateSpanCalls.find(
        (u) => u.params.attributes && (u.params.attributes as Record<string, unknown>).creates === 3,
      );
      expect(spanUpdate).toBeDefined();
      expect(spanUpdate!.params.attributes).toEqual({ creates: 3, updates: 1 });
      // Every update in the ordered log is preceded by at least one insert.
      const firstUpdate = writeOrder.indexOf("update");
      expect(firstUpdate).toBeGreaterThan(-1);
      expect(writeOrder.slice(0, firstUpdate)).toContain("insert");
    });

    test("finish() root UPDATE waits for the root INSERT", async () => {
      deferSaveSpan = true;
      const tracer = new Tracer("request");
      tracer.finish("ok", { inputTokens: 10 });

      // Root INSERT still parked → root UPDATE must not have run.
      expect(updateSpanCalls).toHaveLength(0);

      pendingSaves.forEach((r) => r());
      await Bun.sleep(5);

      expect(updateSpanCalls).toHaveLength(1);
      expect(writeOrder).toEqual(["insert", "update"]);
      expect(updateSpanCalls[0]!.params.attributes).toEqual({ inputTokens: 10 });
    });
  });
});
