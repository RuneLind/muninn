import { describe, expect, test } from "bun:test";
import { runFailure, type FailedSpan } from "./run-outcome.ts";

const span = (over: Partial<FailedSpan> = {}): FailedSpan =>
  ({ id: "s1", parentId: "root", name: "watcher:email", error: "invented", sleptMs: null, ...over });
const HOUR = 3_600_000;
const TIMEOUT = "Haiku timed out after 60012ms (budget 60000ms)";
const NO_NETWORK = "Network request for 'sendMessage' failed!";

test("a run with no failed span has no failure", () => {
  expect(runFailure([], HOUR)).toBeNull();
});

test("a run that failed itself, and one that is ok with a failed step", () => {
  expect(runFailure([span({ id: "root", parentId: null, name: "work-map" })], null)).toEqual({ kind: "failed", own: true, steps: [] });
  expect(runFailure([span()], null)).toEqual({ kind: "failed", own: false, steps: ["watcher:email"] });
});

describe("slept, case 1: the timeout was reached and the machine slept during the run", () => {
  test.each([
    TIMEOUT,
    "Claude timed out after 300000ms",
    "Claude Agent SDK timed out after 180000ms",
    'Watcher "Harbour mail" timed out after 180000ms',
    "Timeout after 60000ms waiting for session.idle",
  ])("%s", (error) => {
    expect(runFailure([span({ error, sleptMs: HOUR })], null)!.kind).toBe("slept");
    expect(runFailure([span({ error })], null)!.kind).toBe("failed");
    // A sleep before the run does not explain why it ran out of time.
    expect(runFailure([span({ error })], HOUR)!.kind).toBe("failed");
  });

  test("another failure stays a failure, also when the machine slept", () => {
    for (const error of ["Call to 'sendMessage' failed! (502: Bad Gateway)", "The upstream timed out", NO_NETWORK, null]) {
      expect(runFailure([span({ error, sleptMs: HOUR })], null)!.kind).toBe("failed");
    }
  });
});

describe("slept, case 2: no network, and the machine slept since the tick before", () => {
  test.each([
    NO_NETWORK,
    "Claude error: API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    "getaddrinfo EAI_AGAIN api.example.com",
    "connect ENETUNREACH 192.0.2.1:443",
  ])("%s", (error) => {
    expect(runFailure([span({ error })], HOUR)!.kind).toBe("slept");
    expect(runFailure([span({ error })], null)!.kind).toBe("failed");
  });

  test("an answer that was no, or a local service that is down, is not the network", () => {
    for (const error of ["Call to 'sendMessage' failed! (403: Forbidden)", "connect ECONNREFUSED 127.0.0.1:8321", "Unable to connect. Is the computer able to access the url?"]) {
      expect(runFailure([span({ error })], HOUR)!.kind).toBe("failed");
    }
  });
});

test("one real failure beside a sleep makes the run failed, and names both steps once", () => {
  const slept = span({ error: TIMEOUT, sleptMs: HOUR });
  const twice = span({ id: "s3", error: TIMEOUT, sleptMs: HOUR });
  expect(runFailure([slept, twice], null)).toEqual({ kind: "slept", own: false, steps: ["watcher:email"] });
  expect(runFailure([slept, span({ id: "s2", name: "watcher:x" })], null)).toEqual({ kind: "failed", own: false, steps: ["watcher:email", "watcher:x"] });
});

test("a step inside a failed step is not counted beside it: the outer one says why", () => {
  const root = span({ id: "root", parentId: null, name: "work-map", error: "Claude timed out after 300000ms", sleptMs: HOUR });
  const inner = span({ id: "c", parentId: "root", name: "claude", error: "Claude timed out after 300000ms" });
  expect(runFailure([root, inner], null)).toEqual({ kind: "slept", own: true, steps: [] });
  expect(runFailure([inner, root], null)).toEqual({ kind: "slept", own: true, steps: [] });
  expect(runFailure([span({ id: "w", error: TIMEOUT, sleptMs: HOUR }), span({ id: "t", parentId: "w", name: "tool" })], null))
    .toEqual({ kind: "slept", own: false, steps: ["watcher:email"] });
});

test("a mark that is not a number above 0 is no sleep", () => {
  for (const mark of [0, -5, "3600000", undefined, {}]) {
    expect(runFailure([span({ error: TIMEOUT, sleptMs: mark })], null)!.kind).toBe("failed");
    expect(runFailure([span({ error: NO_NETWORK })], mark)!.kind).toBe("failed");
  }
});
