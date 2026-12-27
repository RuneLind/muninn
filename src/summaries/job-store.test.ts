import { test, expect, describe, beforeEach } from "bun:test";
import { createJobStore, type JobEvent } from "./job-store.ts";
import { agentStatus } from "../observability/agent-status.ts";

type Status = "pending" | "working" | "complete" | "error";

function makeStore(completeReplacesText = false) {
  return createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    completeReplacesText,
  });
}

test("createJob stores base + vertical fields with defaults", () => {
  const store = makeStore();
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  expect(id).toMatch(/^[0-9a-f-]{36}$/);

  const job = store.getJob(id)!;
  expect(job.videoId).toBe("v1");
  expect(job.title).toBe("T");
  expect(job.url).toBe("u");
  expect(job.status).toBe("pending");
  expect(job.text).toBe("");
  expect(typeof job.createdAt).toBe("number");
});

test("getRecentJobs sorts newest-first and respects limit", () => {
  const store = makeStore();
  const id1 = store.createJob({ videoId: "v1", title: "A", url: "u" });
  store.getJob(id1)!.createdAt -= 1000; // make id1 older
  const id2 = store.createJob({ videoId: "v2", title: "B", url: "u" });
  store.createJob({ videoId: "v3", title: "C", url: "u" });

  const recent = store.getRecentJobs(10);
  const ids = recent.map((j) => j.id);
  expect(ids.indexOf(id2)).toBeLessThan(ids.indexOf(id1));
  expect(store.getRecentJobs(2).length).toBe(2);
});

test("pub/sub delivers status/text/category/similar events", () => {
  const store = makeStore();
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  const events: JobEvent<Status>[] = [];
  store.subscribe(id, (e) => events.push(e));

  store.updateStatus(id, "working");
  store.appendText(id, "Hello ");
  store.appendText(id, "world");
  store.setCategory(id, "ai/general");
  store.setSimilar(id, [{ title: "S", url: "su" }]);

  expect(events).toEqual([
    { type: "status", status: "working" },
    { type: "text_delta", text: "Hello " },
    { type: "text_delta", text: "world" },
    { type: "category", category: "ai/general" },
    { type: "similar", articles: [{ title: "S", url: "su" }] },
  ]);
  const job = store.getJob(id)!;
  expect(job.text).toBe("Hello world");
  expect(job.category).toBe("ai/general");
  expect(job.similar).toEqual([{ title: "S", url: "su" }]);
});

test("unsubscribe stops delivery but text still accumulates", () => {
  const store = makeStore();
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  const got: string[] = [];
  const unsub = store.subscribe(id, (e) => {
    if (e.type === "text_delta") got.push(e.text);
  });

  store.appendText(id, "before");
  unsub();
  store.appendText(id, "after");

  expect(got).toEqual(["before"]);
  expect(store.getJob(id)!.text).toBe("beforeafter");
});

test("a throwing subscriber does not break others", () => {
  const store = makeStore();
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  const got: string[] = [];
  store.subscribe(id, () => { throw new Error("boom"); });
  store.subscribe(id, (e) => { if (e.type === "text_delta") got.push(e.text); });

  store.appendText(id, "hello");
  expect(got).toEqual(["hello"]);
});

test("completeJob (default): bare complete event, text untouched", () => {
  const store = makeStore(false);
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  store.appendText(id, "chatter");
  const events: JobEvent<Status>[] = [];
  store.subscribe(id, (e) => { if (e.type === "complete") events.push(e); });

  store.completeJob(id, "Final summary", "ai/general");

  const job = store.getJob(id)!;
  expect(job.status).toBe("complete");
  expect(job.summary).toBe("Final summary");
  expect(job.category).toBe("ai/general");
  // text left as-is; the complete event carries no summary key.
  expect(job.text).toBe("chatter");
  expect(events).toEqual([{ type: "complete" }]);
});

test("completeJob (completeReplacesText): overwrites text + ships summary", () => {
  const store = makeStore(true);
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  store.appendText(id, "let me read frame 1...");
  let shipped: string | undefined;
  store.subscribe(id, (e) => { if (e.type === "complete") shipped = e.summary; });

  store.completeJob(id, "Clean summary", "ai/general");

  const job = store.getJob(id)!;
  expect(job.status).toBe("complete");
  expect(job.text).toBe("Clean summary");
  expect(shipped).toBe("Clean summary");
});

test("failJob sets error state and publishes error event", () => {
  const store = makeStore();
  const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
  let msg: string | undefined;
  store.subscribe(id, (e) => { if (e.type === "error") msg = e.message; });

  store.failJob(id, "kaboom");

  const job = store.getJob(id)!;
  expect(job.status).toBe("error");
  expect(job.error).toBe("kaboom");
  expect(msg).toBe("kaboom");
});

test("mutations on unknown job id are no-ops", () => {
  const store = makeStore();
  // none of these should throw
  store.updateStatus("ghost", "complete");
  store.appendText("ghost", "x");
  store.setCategory("ghost", "c");
  store.setSimilar("ghost", []);
  store.completeJob("ghost", "s", "c");
  store.failJob("ghost", "e");
  expect(store.getJob("ghost")).toBeUndefined();
});

test("TTL cleanup timer evicts expired jobs and keeps fresh ones", async () => {
  // Tiny TTL + interval (test-only override) so the real setInterval sweep runs.
  const store = createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    ttlMs: 20,
    inFlightTtlMs: 20,
    cleanupIntervalMs: 10,
  });

  const oldId = store.createJob({ videoId: "old", title: "T", url: "u" });
  store.getJob(oldId)!.createdAt -= 1000; // already well past the 20ms TTL

  // Wait for a couple of sweep intervals.
  await new Promise((r) => setTimeout(r, 60));

  expect(store.getJob(oldId)).toBeUndefined();

  // A fresh job survives sweeps — generous TTL so slow CI can't cross the
  // eviction boundary while we wait for the sweep to run.
  const survivorStore = createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    ttlMs: 10_000,
    cleanupIntervalMs: 10,
  });
  const freshId = survivorStore.createJob({ videoId: "fresh", title: "T", url: "u" });
  await new Promise((r) => setTimeout(r, 30));
  expect(survivorStore.getJob(freshId)).toBeDefined();
});

test("an IN-FLIGHT job outlives the terminal TTL; a settled one does not", async () => {
  // The reason the two ages are separate: a long video capture's own budgets
  // sum past an hour, and reaping it mid-run silently no-ops every later
  // updateStatus/appendText/completeJob against a deleted row.
  const store = createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    ttlMs: 20,
    inFlightTtlMs: 10_000,
    cleanupIntervalMs: 10,
  });

  const running = store.createJob({ videoId: "running", title: "T", url: "u" });
  const settled = store.createJob({ videoId: "settled", title: "T", url: "u" });
  store.completeJob(settled, "summary", "ai/claude-code");
  store.getJob(running)!.createdAt -= 1000; // past ttlMs, well inside inFlightTtlMs
  store.getJob(settled)!.createdAt -= 1000;

  await new Promise((r) => setTimeout(r, 60));

  expect(store.getJob(running)).toBeDefined();
  expect(store.getJob(running)!.status).toBe("pending");
  expect(store.getJob(settled)).toBeUndefined();
  // Left running, it is reaped nine seconds from now, and the warning lands in whatever test of another file listens then.
  store.completeJob(running, "summary", "ai/claude-code");
});

test("an in-flight job IS reaped once it outruns the in-flight grace, and its stream is told", async () => {
  // NB the branch coverage lives in the test ABOVE (a job past ttlMs but
  // inside inFlightTtlMs). This one covers the far end — the reap still
  // happens, and it announces itself on the stream — and would pass under a
  // bug that ignored the grace, since the job is past both ages.
  const store = createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    ttlMs: 20,
    inFlightTtlMs: 40,
    cleanupIntervalMs: 10,
  });

  const stuck = store.createJob({ videoId: "stuck", title: "T", url: "u" });
  const events: Array<{ type: string }> = [];
  store.subscribe(stuck, (e) => events.push(e));
  store.getJob(stuck)!.createdAt -= 1000; // past BOTH ages
  await new Promise((r) => setTimeout(r, 60));

  expect(store.getJob(stuck)).toBeUndefined();
  // A browser holding the SSE stream must learn the job is gone, or it spins.
  expect(events.map((e) => e.type)).toContain("error");
});

test("the PRODUCTION in-flight bound clears the largest vertical's budget sum", async () => {
  // Nothing else exercises the default constants — every other test overrides
  // both — so a revert of IN_FLIGHT_TTL_MS to a value under the X-video worst
  // case would be invisible to the suite. X video at its 3h cap sums to
  // 25 680s (see the constant's comment); this pins that it survives.
  const store = createJobStore<Status, { videoId: string }>({
    subsystem: "test",
    label: "Test",
    initialStatus: "pending",
    cleanupIntervalMs: 10, // the ONLY override — ttls are production values
  });
  const HOUR = 3_600_000;

  const xWorstCase = store.createJob({ videoId: "x", title: "T", url: "u" });
  const stuck = store.createJob({ videoId: "stuck", title: "T", url: "u" });
  const settled = store.createJob({ videoId: "done", title: "T", url: "u" });
  store.completeJob(settled, "summary", "ai/claude-code");
  store.getJob(xWorstCase)!.createdAt -= 25_680_000;
  store.getJob(stuck)!.createdAt -= 12 * HOUR + 60_000;
  store.getJob(settled)!.createdAt -= 1.5 * HOUR;

  await new Promise((r) => setTimeout(r, 60));

  expect(store.getJob(xWorstCase)).toBeDefined();
  expect(store.getJob(stuck)).toBeUndefined();
  expect(store.getJob(settled)).toBeUndefined();
});

describe("subscribe: one reader's unsubscribe is scoped to that reader", () => {
  /**
   * The SSE route calls its unsubscribe TWICE on every disconnect — once from
   * `stream.onAbort`, once after its `while (alive)` loop exits, up to a second
   * later. A second reader that arrived in that window created a NEW subscriber
   * set under the same job id, and the stale closure's second call — seeing its
   * own (now empty) set — deleted the map entry holding it. The new reader then
   * received its state replay and not one live event.
   */
  test("a stale unsubscribe called twice does not unregister a LATER subscriber", () => {
    const store = makeStore();
    const id = store.createJob({ videoId: "v1", title: "T", url: "u" });

    const first: string[] = [];
    const second: string[] = [];
    const unsubFirst = store.subscribe(id, (e) => first.push(e.type));
    unsubFirst(); // the route's onAbort call
    const unsubSecond = store.subscribe(id, (e) => second.push(e.type));
    unsubFirst(); // the SAME route's post-loop call, up to a second later

    store.appendText(id, "x");
    store.updateStatus(id, "working");

    expect(second).toEqual(["text_delta", "status"]);
    expect(first).toEqual([]);
    unsubSecond();
  });

  test("closing one of two live readers leaves the other receiving", () => {
    const store = makeStore();
    const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
    const a: string[] = [];
    const b: string[] = [];
    const unsubA = store.subscribe(id, (e) => a.push(e.type));
    store.subscribe(id, (e) => b.push(e.type));

    unsubA();
    unsubA(); // idempotent — the route's second call
    store.appendText(id, "x");

    expect(a).toEqual([]);
    expect(b).toEqual(["text_delta"]);
  });

  test("the second reader can still unsubscribe itself afterwards", () => {
    const store = makeStore();
    const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
    const got: string[] = [];
    const unsubFirst = store.subscribe(id, () => {});
    unsubFirst();
    const unsubSecond = store.subscribe(id, (e) => got.push(e.type));
    unsubFirst();
    unsubSecond();

    store.appendText(id, "x");
    expect(got).toEqual([]);
  });
});

test("completeJob with a not-saved answer: still complete, on the job and on the event; null adds nothing", () => {
  const notSaved = { mayHaveWritten: false, message: "Invented: not saved." };
  for (const replaces of [true, false]) {
    const store = makeStore(replaces);
    const events: JobEvent<Status>[] = [];
    const finish = (answer: typeof notSaved | null) => {
      const id = store.createJob({ videoId: "v1", title: "T", url: "u" });
      store.subscribe(id, (e) => void events.push(e));
      store.completeJob(id, "S", "ai/general", answer);
      return store.getJob(id)!;
    };
    const job = finish(notSaved);
    expect([job.status, job.notSaved, job.error]).toEqual(["complete", notSaved, undefined]);
    expect("notSaved" in finish(null)).toBe(false);
    const summary = replaces ? { summary: "S" } : {};
    expect(events).toEqual([{ type: "complete", ...summary, notSaved }, { type: "complete", ...summary }]);
  }
});
