import { describe, expect, test } from "bun:test";
import { AnswerInterruptedError, ModelTimeoutError } from "../ai/connectors/openai-compat-errors.ts";
import { runFailure, type FailedSpan } from "./run-outcome.ts";

const span = (over: Partial<FailedSpan> = {}): FailedSpan =>
  ({ id: "s1", parentId: "root", name: "watcher:email", error: "invented", sleptMs: null, ...over });
const HOUR = 3_600_000;
const TIMEOUT = "Haiku timed out after 4170ms (budget 60000ms)";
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
    'Watcher "Mail: harbour" timed out after 180000ms',
    "the pass timed out after 900000 ms",
    "timed out after 45000ms",
    new AnswerInterruptedError(40, new ModelTimeoutError(300_000)).message,
  ])("%s", (error) => {
    expect(runFailure([span({ error, sleptMs: HOUR })], null)!.kind).toBe("slept");
    expect(runFailure([span({ error })], null)!.kind).toBe("failed");
    // A sleep before the run does not explain why it ran out of time.
    expect(runFailure([span({ error })], HOUR)!.kind).toBe("failed");
  });

  test("another failure stays a failure, also when the machine slept", () => {
    for (const error of ["Call to 'sendMessage' failed! (502: Bad Gateway)", "The upstream timed out", null]) {
      expect(runFailure([span({ error, sleptMs: HOUR })], null)!.kind).toBe("failed");
    }
  });
});

test("a call that was awake for its whole budget timed out by itself, whatever the span slept before it", () => {
  // The mail check makes two calls in one span: the sleep was in the first, this is the second.
  for (const [awake, kind] of [[60_012, "failed"], [60_000, "failed"], [59_500, "failed"], [58_000, "slept"]] as const) {
    expect(runFailure([span({ error: `Haiku timed out after ${awake}ms (budget 60000ms)`, sleptMs: HOUR })], null)!.kind).toBe(kind);
  }
});

describe("slept, case 2: no network, and the machine slept since the tick before", () => {
  test.each([
    NO_NETWORK,
    "Claude error: API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    "getaddrinfo EAI_AGAIN api.example.com",
    "connect ENETUNREACH 192.0.2.1:443",
    "connect EHOSTUNREACH 192.0.2.1:443",
    "connect ENETDOWN 192.0.2.1:443",
    "getaddrinfo ENOTFOUND api.example.com",
    "getaddrinfo ENOTFOUND",
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    "API Error: No internet route — check your connection or VPN (ENETUNREACH)",
    "Claude exited with code 1: API Error: Unable to connect to API (EHOSTUNREACH)",
    "API Error: Unable to connect to API (EAI_AGAIN)",
    "API Error: Unable to connect to API (ENETDOWN)",
    "Claude error: API Error: Unable to connect to API (ConnectionRefused)",
    "Claude Agent SDK error: API Error: Unable to connect to API (ConnectionRefused)",
    "Claude Haiku exited with code 1: API Error: Unable to connect to API (ENOTFOUND)\n",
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

describe("a text that only mentions a timeout or the network is not explained", () => {
  test.each([
    'Claude Haiku exited with code 1: MCP server "gmail" connection timed out after 30000ms\nInvalid API key · Please run /login',
    'Claude Haiku exited with code 1: MCP server "gmail" connection timed out after 30000ms',
    "Haiku timed out after 4170ms (budget 60000ms)\nCall to 'sendMessage' failed! (403: Forbidden)",
    "Claude exited with code 1: MCP server knowledge: getaddrinfo ENOTFOUND kb.internal\nCredit balance is too low",
    "Claude exited with code 1: API Error: Unable to connect to API (ENOTFOUND)\nCredit balance is too low",
    "Network request for 'sendMessage' failed!\nCall to 'sendMessage' failed! (403: Forbidden)",
    "Not logged in\nClaude timed out after 300000ms",
    "Not logged in: Timeout after 60000ms waiting for session.idle",
    "Timeout after 60000ms waiting for session.idle\nNot logged in",
    "getaddrinfo ENOTFOUND kb.internal\nCredit balance is too low",
    "MCP server knowledge: getaddrinfo ENOTFOUND kb.internal",
    // The CLI's certificate and sign-in errors open like the ones about the network.
    "Claude error: API Error: Unable to connect to API: Self-signed certificate detected (DEPTH_ZERO_SELF_SIGNED_CERT)",
    "Claude error: API Error: Unable to connect to API: sign in to network or proxy. The address redirected the request (RedirectRefused)",
    "Claude error: API Error: Unable to connect to API (EPROTO)",
    "Claude error: API Error: Connection refused — a firewall or proxy may be blocking it (ConnectionRefused)",
    "Claude Agent SDK error: API Error: Unable to connect to API (ENOTFOUND); Credit balance is too low",
    "Claude Agent SDK error: Credit balance is too low; API Error: Unable to connect to API (ENOTFOUND)",
    "Not logged in. API Error: Unable to connect to API (ENOTFOUND)",
    "Claude timed out after 300000ms; Credit balance is too low",
    "getaddrinfo ENOTFOUND kb.internal; Credit balance is too low",
    "Not logged in; Claude timed out after 300000ms",
    "Timeout after 60000ms waiting for session.idle; Not logged in",
    "The upstream timed out after a while",
    "Timeout after a while",
    "API Error: Unable to connect to API: sign in first (ENOTFOUND)",
    "API Error: Credit balance is too low; can't reach the API server (ENOTFOUND)",
    "API Error: Credit balance is too low\nCan't reach the API server (ENOTFOUND)",
    "connect ENETDOWNISH 192.0.2.1:443",
    "The page says: Network request for 'sendMessage' failed!",
  ])("%s", (error) => {
    expect(runFailure([span({ error, sleptMs: HOUR, sleptBeforeMs: HOUR })], HOUR)!.kind).toBe("failed");
  });
});

test("one real failure beside a sleep makes the run failed, and names both steps once", () => {
  const slept = span({ error: TIMEOUT, sleptMs: HOUR });
  const twice = span({ id: "s3", error: TIMEOUT, sleptMs: HOUR });
  expect(runFailure([slept, twice], null)).toEqual({ kind: "slept", own: false, steps: ["watcher:email"] });
  expect(runFailure([slept, span({ id: "s2", name: "watcher:x" })], null)).toEqual({ kind: "failed", own: false, steps: ["watcher:email", "watcher:x"] });
});

describe("a sleep has to explain every failure in the run", () => {
  const CLAUDE = "Claude timed out after 300000ms";
  const root = (over: Partial<FailedSpan> = {}) => span({ id: "root", parentId: null, name: "work-map", error: CLAUDE, sleptMs: HOUR, ...over });
  const step = (over: Partial<FailedSpan> = {}) => span({ id: "c", name: "claude", error: CLAUDE, ...over });

  test("the run and the step in it timed out over the sleep", () => {
    for (const failed of [[root(), step({ sleptMs: HOUR })], [step({ sleptMs: HOUR }), root()]]) {
      expect(runFailure(failed, null)).toEqual({ kind: "slept", own: true, steps: [] });
    }
  });

  test("the sleep came before the step that ran out of time: that timeout is real", () => {
    expect(runFailure([root(), step()], null)).toEqual({ kind: "failed", own: true, steps: [] });
  });

  test("a failure further in counts, also when the step around it is ok", () => {
    expect(runFailure([root(), span({ id: "g", parentId: "an ok step", name: "tool" })], null)!.kind).toBe("failed");
  });

  test("a run that failed without a text is what its steps say", () => {
    const silent = root({ error: null });
    expect(runFailure([silent, step({ sleptMs: HOUR })], null)).toEqual({ kind: "slept", own: true, steps: [] });
    expect(runFailure([silent, step()], null)!.kind).toBe("failed");
    expect(runFailure([silent], null)!.kind).toBe("failed");
  });

  test("a step without a text is not explained, beside one that is", () => {
    expect(runFailure([span({ error: TIMEOUT, sleptMs: HOUR }), span({ id: "s2", error: null, sleptMs: HOUR })], HOUR)!.kind).toBe("failed");
  });

  test("a step inside a failed step is not named beside it", () => {
    expect(runFailure([span({ id: "w", error: TIMEOUT, sleptMs: HOUR }), step({ parentId: "w", sleptMs: HOUR })], null))
      .toEqual({ kind: "slept", own: false, steps: ["watcher:email"] });
  });
});

test("no network: the sleep may be before the tick, before the step or during it", () => {
  const failed = (over: Partial<FailedSpan>) => runFailure([span({ error: NO_NETWORK, ...over })], null)!.kind;
  expect([failed({ sleptBeforeMs: HOUR }), failed({ sleptMs: HOUR }), failed({})]).toEqual(["slept", "slept", "failed"]);
  // Not so for a timeout: the time that ran out is the step's own.
  expect(runFailure([span({ error: TIMEOUT, sleptBeforeMs: HOUR })], null)!.kind).toBe("failed");
});

test("a mark that is not a number above 0 is no sleep", () => {
  for (const mark of [0, -5, "3600000", undefined, {}]) {
    expect(runFailure([span({ error: TIMEOUT, sleptMs: mark })], null)!.kind).toBe("failed");
    expect(runFailure([span({ error: NO_NETWORK })], mark)!.kind).toBe("failed");
  }
});
