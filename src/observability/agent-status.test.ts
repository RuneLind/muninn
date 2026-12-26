import { describe, test, expect } from "bun:test";
import { agentStatus, type AgentPhase, type AgentStatus, type AgentRun, type RequestProgress } from "./agent-status.ts";

// The class is not exported, only the singleton. We'll test through the singleton
// but reset state between tests via clearRequest() and set("idle").

function resetTracker() {
  agentStatus.clearRequest();
  agentStatus.set("idle");
}

describe("AgentStatusTracker", () => {

  describe("subscribeAll() + throttle", () => {
    test("emits a snapshot on the first mutation, then throttles rapid ones", () => {
      resetTracker();
      const snaps: AgentRun[][] = [];
      const unsub = agentStatus.subscribeAll((runs) => snaps.push(runs));

      // First mutation emits immediately (lastAllNotifyAt starts at 0).
      agentStatus.startRequest("jarvis", "calling_claude", "alice");
      expect(snaps).toHaveLength(1);
      expect(snaps[0]!).toHaveLength(1);

      // A rapid second mutation is throttled (trailing timer, no sync emit).
      agentStatus.startRequest("jarvis", "running_watcher", undefined, { kind: "watcher" });
      expect(snaps).toHaveLength(1);

      unsub();
    });

    test("trailing emit flushes the final state with tools capped at 20", async () => {
      resetTracker();
      const snaps: AgentRun[][] = [];
      const unsub = agentStatus.subscribeAll((runs) => snaps.push(runs));

      const id = agentStatus.startRequest("jarvis", "calling_claude");
      for (let i = 0; i < 25; i++) agentStatus.toolStart(id, `tool_${i}`, `Tool ${i}`);

      // Wait past the throttle window for the trailing flush.
      await Bun.sleep(1100);
      const last = snaps[snaps.length - 1]!;
      const run = last.find((r) => r.requestId === id)!;
      expect(run.tools.length).toBe(20); // capped in the snapshot
      // getAll keeps the full, uncapped list.
      expect(agentStatus.getAll().find((r) => r.requestId === id)!.tools.length).toBe(25);

      unsub();
    });

    test("stops notifying after unsubscribe", () => {
      resetTracker();
      const snaps: AgentRun[][] = [];
      const unsub = agentStatus.subscribeAll((runs) => snaps.push(runs));
      unsub();
      agentStatus.startRequest("jarvis", "calling_claude");
      expect(snaps).toHaveLength(0);
    });
  });
});

test("a run carries the question it answers, and one of no question has none", () => {
  resetTracker();
  agentStatus.startRequest("jarvis", "receiving", "alice", { userId: "a", turnId: "question-1" });
  expect(agentStatus.getProgress("a")!.turnId).toBe("question-1");
  agentStatus.startRequest("jarvis", "receiving", "alice", { userId: "a" });
  expect("turnId" in agentStatus.getProgress("a")!).toBe(false);
});

describe("which run is shown, with two at once", () => {
  const A = "user-a";
  const start = (userId?: string, kind: "chat" | "watcher" = "chat") => agentStatus.startRequest("jarvis", "calling_claude", "x", { userId, kind });
  const end = (id: string) => agentStatus.completeRequest(id, { traceId: `trace-${id}` });
  // The runs in the order they started, and those that finish, in the order they do: the one shown.
  const cases: [string, number, number[], number | null][] = [
    ["no run", 0, [], null],
    ["one going", 1, [], 0],
    ["one finished", 1, [0], 0],
    ["two going", 2, [], 1],
    ["the later finished, the earlier going", 2, [1], 0],
    ["the earlier finished, the later going", 2, [0], 1],
    ["both finished, the later first", 2, [1, 0], 1],
    ["both finished, the earlier first", 2, [0, 1], 1],
    ["three, the middle one going", 3, [2, 0], 1],
  ];
  for (const viewer of [undefined, A]) for (const [name, count, finished, shown] of cases) {
    test(`${viewer ? "the reader's own page" : "the main dashboard"}: ${name}`, () => {
      resetTracker();
      const ids = Array.from({ length: count }, () => start(A));
      let last: AgentRun | null | undefined;
      const unsub = agentStatus.subscribeProgress((p) => { last = p && { ...p }; }, viewer);
      finished.forEach((i) => end(ids[i]!));
      unsub();
      const want = shown === null ? null : ids[shown]!;
      expect(agentStatus.getProgress(viewer)?.requestId ?? null).toBe(want);
      if (finished.length) expect(last?.requestId ?? null).toBe(want);
      resetTracker();
    });
  }

  test("another person's run that goes on is never shown in place of one's own finished one", () => {
    resetTracker();
    const [other, own] = [start("user-b"), start(A)];
    agentStatus.toolStart(other, "search", "Search", "b's words");
    const frames: string[] = [];
    const unsub = [agentStatus.subscribeProgress((p) => frames.push(JSON.stringify(p)), A), agentStatus.subscribe((s) => frames.push(JSON.stringify(s)), A)];
    agentStatus.set("calling_claude", "a", undefined, { userId: A });
    end(own);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    unsub.forEach((u) => u());
    expect(agentStatus.getProgress(A)!.requestId).toBe(own);
    expect(agentStatus.get(A)).toEqual({ phase: "idle" });
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.join()).not.toMatch(/user-b|b's words/);
    expect(agentStatus.getProgress()!.requestId).toBe(other);
    resetTracker();
  });

  test("the phase is the going run's when another run of the reader ends, and idle when none goes on", () => {
    resetTracker();
    const [first, later] = [start(A), start(A)];
    const seen: AgentStatus[] = [];
    const unsub = [agentStatus.subscribe((s) => seen.push(s), A), agentStatus.subscribe((s) => seen.push(s))];
    end(later);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    expect(seen.map((s) => s.phase)).toEqual(["calling_claude", "calling_claude"]);
    expect(agentStatus.get(A)).toMatchObject({ phase: "calling_claude", userId: A });
    end(first);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    unsub.forEach((u) => u());
    expect(seen.slice(2).map((s) => s.phase)).toEqual(["idle", "idle"]);
    resetTracker();
  });
});

/**
 * PR A acceptance 1 + 2 — the single-pane waterfall and the phase pill are
 * per-viewer, and the operator surfaces are NOT.
 *
 * The two halves are one test suite on purpose. A filter applied globally —
 * inside `primaryRequest`, or on the tracker rather than the subscriber — passes
 * every "A does not see B" assertion below while emptying `/agents`, which is
 * exactly the shape this file has to be able to fail on.
 */
describe("viewer-scoped reads", () => {
  const A = "user-a";
  const B = "user-b";

  describe("getProgress(viewer)", () => {
    test("returns only the viewer's own run", () => {
      resetTracker();
      const aRun = agentStatus.startRequest("jarvis", "calling_claude", "alice", { userId: A });
      const bRun = agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      agentStatus.setModel(bRun, "claude-opus-5");

      expect(agentStatus.getProgress(A)!.requestId).toBe(aRun);
      expect(agentStatus.getProgress(B)!.requestId).toBe(bRun);
      // The concrete leak the plan names: B's model on A's waterfall.
      expect(agentStatus.getProgress(A)!.model).toBeUndefined();
      expect(agentStatus.getProgress(A)!.username).toBe("alice");
    });

    test("is null for a viewer with nothing in flight, even while others run", () => {
      resetTracker();
      agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      expect(agentStatus.getProgress(A)).toBeNull();
    });

    test("an ownerless background run is invisible to every viewer", () => {
      resetTracker();
      // `watcher` is a WATERFALL_KIND, so before the filter this was the primary
      // slot on every chat page — someone else's cron job rendered as your turn.
      agentStatus.startRequest("jarvis", "running_watcher", "email", { kind: "watcher" });
      expect(agentStatus.getProgress(A)).toBeNull();
      expect(agentStatus.getProgress()).not.toBeNull();
    });

    test("no viewer ⇒ the unfiltered operator view is unchanged", () => {
      resetTracker();
      agentStatus.startRequest("jarvis", "calling_claude", "alice", { userId: A });
      const bRun = agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      // Most-recently-started wins, exactly as before.
      expect(agentStatus.getProgress()!.requestId).toBe(bRun);
    });
  });

  describe("subscribeProgress(fn, viewer)", () => {
    test("each subscriber is notified with its own view of the same mutation", () => {
      resetTracker();
      const seenA: (AgentRun | null)[] = [];
      const seenB: (AgentRun | null)[] = [];
      const seenAll: (AgentRun | null)[] = [];
      const unsubA = agentStatus.subscribeProgress((p) => seenA.push(p), A);
      const unsubB = agentStatus.subscribeProgress((p) => seenB.push(p), B);
      const unsubAll = agentStatus.subscribeProgress((p) => seenAll.push(p));

      const bRun = agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      unsubA(); unsubB(); unsubAll();

      expect(seenA).toEqual([null]);
      expect(seenB[0]!.requestId).toBe(bRun);
      expect(seenAll[0]!.requestId).toBe(bRun);
    });
  });

  describe("the phase indicator", () => {
    test("a viewer sees only their own phase", () => {
      resetTracker();
      agentStatus.set("calling_claude", "bob", "searching", { userId: B });

      expect(agentStatus.get(B).phase).toBe("calling_claude");
      expect(agentStatus.get(B).detail).toBe("searching");
      expect(agentStatus.get(A).phase).toBe("idle");
      // The operator's global slot still reflects whatever is happening.
      expect(agentStatus.get().phase).toBe("calling_claude");
    });

    test("idle for a user clears that user, not everyone", () => {
      resetTracker();
      agentStatus.set("calling_claude", "alice", undefined, { userId: A });
      agentStatus.set("calling_claude", "bob", undefined, { userId: B });
      agentStatus.set("idle", undefined, undefined, { userId: A });

      expect(agentStatus.get(A).phase).toBe("idle");
      expect(agentStatus.get(B).phase).toBe("calling_claude");
    });

    test("a scoped subscriber hears its own turns and no one else's", () => {
      resetTracker();
      const seenA: AgentStatus[] = [];
      const seenAll: AgentStatus[] = [];
      const unsubA = agentStatus.subscribe((s) => seenA.push(s), A);
      const unsubAll = agentStatus.subscribe((s) => seenAll.push(s));

      agentStatus.set("calling_claude", "bob", undefined, { userId: B });
      agentStatus.set("running_watcher", "email");            // no owner at all
      agentStatus.set("saving_response", "alice", undefined, { userId: A });
      unsubA(); unsubAll();

      expect(seenA.map((s) => s.phase)).toEqual(["saving_response"]);
      expect(seenAll.map((s) => s.phase)).toEqual([
        "calling_claude", "running_watcher", "saving_response",
      ]);
    });

    test("setForRequest resolves the owner from the run", () => {
      resetTracker();
      const id = agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      agentStatus.setForRequest(id, "calling_claude", "Searching knowledge");

      expect(agentStatus.get(B).detail).toBe("Searching knowledge");
      expect(agentStatus.get(A).phase).toBe("idle");
    });
  });

  describe("the operator registry is NOT filterable", () => {
    test("getAll / snapshotAll carry every run regardless of owner", () => {
      // Synchronous on purpose: the throttled `subscribeAll` fan-out has its own
      // test above, and asserting it here as well would only buy a `Bun.sleep`
      // racing the 1 s throttle.
      resetTracker();
      agentStatus.startRequest("jarvis", "calling_claude", "alice", { userId: A });
      agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      agentStatus.startRequest("jarvis", "running_watcher", "email", { kind: "watcher" });

      expect(agentStatus.getAll()).toHaveLength(3);
      expect(agentStatus.snapshotAll()).toHaveLength(3);
    });
  });
});
