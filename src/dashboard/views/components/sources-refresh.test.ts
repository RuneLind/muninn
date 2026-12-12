import { describe, expect, test } from "bun:test";
import { decideSourcesRefresh, type SourcesRefreshState } from "./sources-refresh.ts";

const NOW = 10_000_000;
const base: SourcesRefreshState = { now: NOW, onScreen: true, inFlight: false, hasBody: true, settledAt: NOW - 1_000, failures: 0, running: false, idleMs: 300_000, trigger: "tick", sentAt: 0 };
const d = (o: Partial<SourcesRefreshState>) => decideSourcesRefresh({ ...base, ...o });

// One case per row of the table in sources-refresh.ts's header.
describe("the sources refresh table", () => {
  test("row 1: not on screen stops, whatever the trigger, the run or the age", () => {
    for (const trigger of ["tick", "mount", "reload", "run-answered", "adopt", "boot-line", "visible"] as const) {
      expect(d({ onScreen: false, trigger, running: true, settledAt: 0 })).toEqual({ act: "stop" });
    }
  });

  test("row 2: a forced trigger reads now, even with a fresh answer or a read in flight", () => {
    for (const trigger of ["reload", "run-answered", "adopt", "boot-line"] as const) {
      expect(d({ trigger, settledAt: NOW, inFlight: true })).toEqual({ act: "fetch" });
    }
  });

  test("row 3: a read in flight waits for its answer until it is 30 s old, then is aborted as a failed read", () => {
    expect(d({ inFlight: true, settledAt: 0, sentAt: NOW })).toEqual({ act: "wait-answer", inMs: 30_000 });
    expect(d({ inFlight: true, trigger: "mount", hasBody: false, sentAt: NOW - 10_000 })).toEqual({ act: "wait-answer", inMs: 20_000 });
    expect(d({ inFlight: true, sentAt: NOW - 29_999 })).toEqual({ act: "wait-answer", inMs: 1 });
    expect(d({ inFlight: true, sentAt: NOW - 30_000 })).toEqual({ act: "abort" });
    for (const trigger of ["tick", "mount", "tab-sync", "visible"] as const) {
      expect(d({ inFlight: true, trigger, running: true, sentAt: NOW - 30_001 })).toEqual({ act: "abort" });
    }
    // Row 2 still comes first: a forced read replaces the one in flight, however old.
    expect(d({ inFlight: true, trigger: "reload", sentAt: NOW - 60_000 })).toEqual({ act: "fetch" });
  });

  test("row 4: a soft trigger reads when there is no answer or it is 15 s old, else plans as usual", () => {
    for (const trigger of ["mount", "tab-sync", "visible"] as const) {
      expect(d({ trigger, hasBody: false, settledAt: NOW })).toEqual({ act: "fetch" });
      expect(d({ trigger, settledAt: NOW - 15_000 })).toEqual({ act: "fetch" });
      expect(d({ trigger, settledAt: NOW - 14_999 })).toEqual({ act: "poll", inMs: 300_000 - 14_999 });
    }
  });

  test("row 5: a run in flight reads at 4 s, 15 s after one failure, 60 s after two or more, and never stops", () => {
    expect(d({ running: true, settledAt: NOW })).toEqual({ act: "poll", inMs: 4_000 });
    expect(d({ running: true, settledAt: NOW - 4_000 })).toEqual({ act: "fetch" });
    expect(d({ running: true, settledAt: NOW, failures: 1 })).toEqual({ act: "poll", inMs: 15_000 });
    expect(d({ running: true, settledAt: NOW, failures: 2 })).toEqual({ act: "poll", inMs: 60_000 });
    expect(d({ running: true, settledAt: NOW, failures: 50 })).toEqual({ act: "poll", inMs: 60_000 });
    expect(d({ running: true, settledAt: NOW - 60_000, failures: 50 })).toEqual({ act: "fetch" });
  });

  test("row 6: idle after a failed read reads at 15 s, 60 s, then the idle interval", () => {
    expect(d({ failures: 1, settledAt: NOW })).toEqual({ act: "poll", inMs: 15_000 });
    expect(d({ failures: 2, settledAt: NOW })).toEqual({ act: "poll", inMs: 60_000 });
    expect(d({ failures: 3, settledAt: NOW })).toEqual({ act: "poll", inMs: 300_000 });
    expect(d({ failures: 9, settledAt: NOW, idleMs: 60_000 })).toEqual({ act: "poll", inMs: 60_000 });
  });

  test("row 7: idle reads at the idle interval, and at once when none was read yet", () => {
    expect(d({ settledAt: NOW })).toEqual({ act: "poll", inMs: 300_000 });
    expect(d({ settledAt: NOW, idleMs: 60_000 })).toEqual({ act: "poll", inMs: 60_000 });
    expect(d({ settledAt: NOW - 300_000 })).toEqual({ act: "fetch" });
    expect(d({ settledAt: 0, hasBody: false })).toEqual({ act: "fetch" });
  });

  test("carried by /models through toString: the text is self-contained and still decides", () => {
    const src = decideSourcesRefresh.toString();
    const copy = new Function(`return (${src});`)() as typeof decideSourcesRefresh;
    expect(copy({ ...base, running: true, settledAt: NOW })).toEqual({ act: "poll", inMs: 4_000 });
    expect(copy({ ...base, onScreen: false })).toEqual({ act: "stop" });
    expect(copy({ ...base, inFlight: true, sentAt: NOW - 30_000 })).toEqual({ act: "abort" });
  });
});
