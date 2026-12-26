import { describe, test, expect, jest } from "bun:test";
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
  type Kind = "chat" | "watcher";
  /** A chat run is the reader's own; a watcher's has no owner. */
  const start = (kind: Kind = "chat", userId = kind === "chat" ? A : undefined) => agentStatus.startRequest("jarvis", "calling_claude", "x", { userId, kind });
  const end = (id: string) => agentStatus.completeRequest(id, { traceId: `trace-${id}` });
  const two: Kind[] = ["chat", "chat"];
  // The runs in the order they started, those that finish in the order they do, and the one shown: on the main
  // dashboard always the newest, on the reader's own page one that goes on before one that has finished.
  const cases: [string, Kind[], number[], { operator: number | null; own: number | null }][] = [
    ["no run", [], [], { operator: null, own: null }],
    ["one going", ["chat"], [], { operator: 0, own: 0 }],
    ["one finished", ["chat"], [0], { operator: 0, own: 0 }],
    ["two going", two, [], { operator: 1, own: 1 }],
    ["the later finished, the earlier going", two, [1], { operator: 1, own: 0 }],
    ["the earlier finished, the later going", two, [0], { operator: 1, own: 1 }],
    ["both finished, the later first", two, [1, 0], { operator: 1, own: 1 }],
    ["both finished, the earlier first", two, [0, 1], { operator: 1, own: 1 }],
    ["three, the middle one going", ["chat", "chat", "chat"], [2, 0], { operator: 2, own: 1 }],
    ["a watcher going, a later chat turn finished", ["watcher", "chat"], [1], { operator: 1, own: 1 }],
    ["a chat turn finished, a later watcher going", ["chat", "watcher"], [0], { operator: 1, own: 0 }],
  ];
  for (const viewer of [undefined, A]) for (const [name, kinds, finished, shown] of cases) {
    test(`${viewer ? "the reader's own page" : "the main dashboard"}: ${name}`, () => {
      resetTracker();
      const ids = kinds.map((kind) => start(kind));
      let last: AgentRun | null | undefined;
      const unsub = agentStatus.subscribeProgress((p) => { last = p && { ...p }; }, viewer);
      finished.forEach((i) => end(ids[i]!));
      unsub();
      const index = viewer ? shown.own : shown.operator;
      const want = index === null ? null : ids[index]!;
      expect(agentStatus.getProgress(viewer)?.requestId ?? null).toBe(want);
      if (finished.length) expect(last?.requestId ?? null).toBe(want);
      // The main dashboard's phase is what was set last, whatever goes on.
      agentStatus.set("idle", undefined, undefined, { userId: A });
      expect(agentStatus.get(viewer).phase).toBe(viewer && index !== null && !finished.includes(index) ? "calling_claude" : "idle");
      resetTracker();
    });
  }

  // A guard, green before the rule too: the owner filter comes before the choice of a run that goes on.
  test("another person's run that goes on is never shown in place of one's own finished one", () => {
    resetTracker();
    const [other, own] = [start("chat", "user-b"), start()];
    agentStatus.toolStart(other, "search", "Search", "b's words");
    const frames: string[] = [];
    const unsub = [agentStatus.subscribeProgress((p) => frames.push(JSON.stringify(p)), A), agentStatus.subscribe((s) => frames.push(JSON.stringify(s)), A)];
    agentStatus.set("calling_claude", "a", undefined, { userId: A });
    end(own);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    unsub.forEach((u) => u());
    expect(agentStatus.getProgress(A)!.requestId).toBe(own);
    expect(agentStatus.get(A)).toEqual({ phase: "idle" });
    expect(frames).toHaveLength(3);
    expect(frames.join()).not.toMatch(/user-b|b's words/);
    resetTracker();
  });

  test("the reader's phase is the going run's when another run of theirs ends, and idle when none goes on", () => {
    resetTracker();
    const [first, later] = [start(), start()];
    const own: AgentStatus[] = [], operator: AgentStatus[] = [];
    const unsub = [agentStatus.subscribe((s) => own.push(s), A), agentStatus.subscribe((s) => operator.push(s))];
    end(later);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    expect(agentStatus.get(A)).toMatchObject({ phase: "calling_claude", userId: A });
    end(first);
    agentStatus.set("idle", undefined, undefined, { userId: A });
    unsub.forEach((u) => u());
    expect(own.map((s) => s.phase)).toEqual(["calling_claude", "idle"]);
    expect(operator.map((s) => s.phase)).toEqual(["idle", "idle"]);
    resetTracker();
  });
});

describe("a reader hears of their own runs only", () => {
  const A = "user-a";
  /** Every call that changes a run, from its start until a timer has taken the finished one away. */
  const life: [string, (id: string) => void][] = [
    ["updateProgress", (id) => agentStatus.updateProgress(id, { done: 1, total: 2 })],
    ["setExpectedDuration", (id) => agentStatus.setExpectedDuration(id, 1000)],
    ["setSourcePage", (id) => agentStatus.setSourcePage(id, "/wiki")],
    ["setCancelRequested", (id) => agentStatus.setCancelRequested(id, true)],
    ["updatePhase", (id) => agentStatus.updatePhase(id, "saving_response")],
    ["setConnectorLabel", (id) => agentStatus.setConnectorLabel(id, "OpenAI")],
    ["setModel", (id) => agentStatus.setModel(id, "m")],
    ["setBotName", (id) => agentStatus.setBotName(id, "jarvis")],
    ["updateUsage", (id) => agentStatus.updateUsage(id, { inputTokens: 1, outputTokens: 1 })],
    ["toolStart", (id) => agentStatus.toolStart(id, "search", "Search")],
    ["toolEnd", (id) => agentStatus.toolEnd(id, "search", "Search")],
    ["completeRequest", (id) => agentStatus.completeRequest(id, {})],
    ["the timer", () => jest.advanceTimersByTime(30_000)],
  ];

  for (const [whose, id] of [["another person's", "user-b"], ["nobody's", undefined], ["their own", A]] as const) {
    test(`${whose} run, from its start to its end`, () => {
      resetTracker();
      jest.useFakeTimers();
      try {
        let mine: (string | null)[] = [], all = 0;
        const unsub = [agentStatus.subscribeProgress((p) => mine.push(p && p.requestId), A), agentStatus.subscribeProgress(() => all++)];
        const heard: Record<string, (string | null)[]> = {}, operator: Record<string, number> = {};
        const step = (name: string, call: () => void) => { mine = []; all = 0; call(); heard[name] = [...mine]; operator[name] = all; };
        let run = "";
        step("startRequest", () => { run = agentStatus.startRequest("jarvis", "receiving", "x", { userId: id }); });
        for (const [name, call] of life) step(name, () => call(run));
        const failed = agentStatus.startRequest("jarvis", "receiving", "x", { userId: id });
        step("clearRequest", () => agentStatus.clearRequest(failed));
        unsub.forEach((u) => u());
        const names = Object.keys(heard);
        const frame = (name: string) => (name === "the timer" || name === "clearRequest" ? null : run);
        expect(heard).toEqual(Object.fromEntries(names.map((n) => [n, id === A ? [frame(n)] : []])));
        // The main dashboard hears each of them, whoever's run it is.
        expect(operator).toEqual(Object.fromEntries(names.map((n) => [n, 1])));
      } finally {
        agentStatus.clearRequest();
        jest.useRealTimers();
      }
    });
  }

  test("clearing every run tells those who had one, and nobody else", () => {
    resetTracker();
    agentStatus.startRequest("jarvis", "receiving", "x", { userId: A });
    agentStatus.startRequest("jarvis", "receiving", "x", { userId: "user-c" });
    const frames: Record<string, unknown[]> = { a: [], b: [], c: [], all: [] };
    const unsub = [agentStatus.subscribeProgress((p) => frames.a!.push(p), A), agentStatus.subscribeProgress((p) => frames.b!.push(p), "user-b"), agentStatus.subscribeProgress((p) => frames.c!.push(p), "user-c"), agentStatus.subscribeProgress((p) => frames.all!.push(p))];
    agentStatus.clearRequest();
    unsub.forEach((u) => u());
    expect(frames).toEqual({ a: [null], b: [], c: [null], all: [null] });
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
    test("a run reaches its owner and the operator, not another viewer", () => {
      resetTracker();
      const seenA: (AgentRun | null)[] = [];
      const seenB: (AgentRun | null)[] = [];
      const seenAll: (AgentRun | null)[] = [];
      const unsubA = agentStatus.subscribeProgress((p) => seenA.push(p), A);
      const unsubB = agentStatus.subscribeProgress((p) => seenB.push(p), B);
      const unsubAll = agentStatus.subscribeProgress((p) => seenAll.push(p));

      const bRun = agentStatus.startRequest("jarvis", "calling_claude", "bob", { userId: B });
      unsubA(); unsubB(); unsubAll();

      expect(seenA).toEqual([]);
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
