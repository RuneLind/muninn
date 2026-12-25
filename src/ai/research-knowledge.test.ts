import { test, expect, describe, mock, beforeEach } from "bun:test";
import type { HaikuResult } from "../scheduler/executor.ts";

// Force the CLI Haiku backend so the spawnHaiku mock below is actually exercised.
// Without this the dev's ambient .env (HAIKU_BACKEND / ANTHROPIC_API_KEY) makes
// the decomposer hit a real backend, bypassing the mock — flaky + env-sensitive.
process.env.HAIKU_BACKEND = "cli";

interface MockHaikuResult {
  result: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  /** The real union, not `string`: a per-test override may omit it (as on
   *  `HaikuResult`), but a value production can never emit — pinning a span
   *  attribute that cannot occur — is a compile error. */
  backend?: HaikuResult["backend"];
}
const mockSpawnHaiku = mock((): Promise<MockHaikuResult> => Promise.resolve({
  result: '{"subQuestions": ["What is BUC 02?"], "rationale": "Single lookup"}',
  inputTokens: 10,
  outputTokens: 10,
  model: "claude-haiku-4-5-20251001",
  // Production `spawnHaiku` tags every CLI result "cli", and the decomposer
  // forwards it onto the span — a mock that omits it makes the span's backend
  // field untestable here for a reason that exists only in the mock.
  backend: "cli",
}));

type FetchResult = { results?: unknown[]; bestScore?: number; lowConfidence?: boolean; traceId?: string };
const mockFetch = mock(
  (_baseUrl: string, _path: string, _options?: unknown): Promise<FetchResult> =>
    Promise.resolve({ results: [] }),
);

mock.module("../scheduler/executor.ts", () => ({
  spawnHaiku: mockSpawnHaiku,
  DEFAULT_MODEL: "claude-haiku-4-5-20251001",
  HAIKU_TIMEOUT_MS: 60_000,
  // Imported transitively too (haiku-direct.ts → the non-CLI backends' output
  // ceiling). A module factory REPLACES the module, so every named export a
  // consumer in the graph imports has to appear here or the import fails.
  HAIKU_DEFAULT_MAX_TOKENS: 4096,
  // trackUsage is imported transitively (haiku-direct.ts) — stub it so the
  // partial module mock doesn't drop the export and break the import.
  trackUsage: () => {},
}));

// Taken before the mock below replaces the module's exports.
const realKnowledgeApi = { ...(await import("./knowledge-api-client.ts")) };
mock.module("./knowledge-api-client.ts", () => ({
  fetchKnowledgeApi: mockFetch,
  KnowledgeApiError: realKnowledgeApi.KnowledgeApiError,
}));

// Spans are CAPTURED, not discarded — and `tracingEnabled` is true below for the
// same reason: the attribute rule being right is worth nothing if nothing
// attaches it, and that wiring is invisible to both tsc and the pure test.
const savedSpans: Array<{ name: string; attributes?: Record<string, unknown> }> = [];
mock.module("../db/traces.ts", () => ({
  saveSpan: async (params: { name: string; attributes?: Record<string, unknown> }) => { savedSpans.push(params); },
  updateSpan: async () => {},
}));

// Spread the REAL module rather than replacing it: `mock.module` swaps the whole
// registry entry, so a two-key stub silently deletes every other export for this
// process — and `research-knowledge.ts` reaches `config.ts` transitively through
// the Haiku router, which reads `resolveProfile`. That failure surfaces as
// `SyntaxError: Export named '…' not found`, from a module this file never
// mentions, the moment an unrelated PR adds an export.
const realConfig = await import("../config.ts");
mock.module("../config.ts", () => ({
  ...realConfig,
  // ON, so the span-wiring case below observes a real `addChildSpan`.
  loadConfig: () => ({ tracingEnabled: true }),
}));

const { loggedOn } = await import("../test/logged.ts");
const { researchKnowledge, mergeHit, decomposeSpanAttributes, formatResearchResultText } = await import("./research-knowledge.ts");

interface RawHit {
  collection: string;
  id: string;
  relevance: number;
  title?: string;
  url?: string;
}

function hit(collection: string, id: string, relevance: number, extra: Partial<RawHit> = {}): RawHit {
  return { collection, id, relevance, title: `${collection}/${id}`, ...extra };
}

beforeEach(() => {
  mockSpawnHaiku.mockClear();
  mockFetch.mockClear();
});

test("a failed lookup logs the question and the model's reply, on nais only their length", async () => {
  const lookup = async () => {
    mockSpawnHaiku.mockResolvedValueOnce({ result: "Ola Nordmann, not JSON", inputTokens: 1, outputTokens: 1, model: "m" });
    mockFetch.mockRejectedValueOnce(new Error("no answer for Ola Nordmann"));
    await researchKnowledge({ question: "Hva med Ola Nordmann?", botName: "testbot", knowledgeApiUrl: "http://huginn" });
  };
  const open = await loggedOn("default", lookup);
  expect(open).toContain("raw=Ola Nordmann, not JSON");
  expect(open).toContain("subQuestion=Hva med Ola Nordmann? error=no answer for Ola Nordmann");
  const log = await loggedOn("nais", lookup);
  expect(log).toContain("raw=(22 characters)");
  expect(log).toContain("subQuestion=(21 characters) error=Error src/ai/research-knowledge.test.ts:");
  expect(log).not.toContain("Nordmann");
});

test("on nais the line tells a knowledge search that answered 500 from one that cannot be reached", async () => {
  const api = Bun.serve({ port: 0, fetch: () => Response.json({ detail: "no index for Ola Nordmann" }, { status: 500 }) });
  const lookup = () => {
    mockFetch.mockImplementationOnce(realKnowledgeApi.fetchKnowledgeApi as never);
    return researchKnowledge({ question: "Hva med Ola Nordmann?", botName: "testbot", knowledgeApiUrl: `http://127.0.0.1:${api.port}` });
  };
  const answered = await loggedOn("nais", lookup);
  await api.stop(true);
  const unreachable = await loggedOn("nais", lookup);
  expect(answered).toMatch(/error=KnowledgeApiError 502 500 src\/ai\/knowledge-api-client\.ts:\d+ /);
  expect(unreachable).toMatch(/error=KnowledgeApiError 503 src\/ai\/knowledge-api-client\.ts:\d+ /);
  expect(answered + unreachable).not.toContain("Nordmann");
});

describe("mergeHit", () => {

  test("dedupes by (collection, id) and unions provenance", () => {
    const merged = new Map();
    mergeHit(merged, hit("w", "a", 0.5), "sub-1");
    mergeHit(merged, hit("w", "a", 0.8), "sub-2");
    expect(merged.size).toBe(1);
    const entry = merged.get("w\x00a");
    expect(entry?.viaSubQuestion).toEqual(["sub-1", "sub-2"]);
    // Higher relevance wins
    expect(entry?.relevance).toBe(0.8);
  });

  test("ignores malformed hits", () => {
    const merged = new Map();
    mergeHit(merged, { collection: "w" } as any, "sub-1");
    mergeHit(merged, { id: "a" } as any, "sub-1");
    mergeHit(merged, {} as any, "sub-1");
    expect(merged.size).toBe(0);
  });
});

describe("researchKnowledge passthrough", () => {
  test("single sub-question → exactly one /api/search call", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["What is BUC 02?"], "rationale": "Single lookup"}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockResolvedValueOnce({
      results: [hit("wiki", "buc-02", 0.92, { url: "https://example/buc-02" })],
      bestScore: 0.92,
    });

    const result = await researchKnowledge({
      question: "What is BUC 02?",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.decomposition.passthrough).toBe(true);
    expect(result.decomposition.subQuestions).toEqual(["What is BUC 02?"]);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.viaSubQuestion).toEqual(["What is BUC 02?"]);
    expect(result.subSearches).toHaveLength(1);
    expect(result.subSearches[0]?.bestScore).toBe(0.92);
  });
});

describe("researchKnowledge fan-out", () => {
  test("multiple sub-questions → parallel searches, merged results", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["a-q", "b-q", "c-q"], "rationale": "fan-out"}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockImplementation((_baseUrl: string, path: string) => {
      if (path.includes("a-q")) return Promise.resolve({ results: [hit("wiki", "doc-a", 0.9)] });
      if (path.includes("b-q")) return Promise.resolve({ results: [hit("wiki", "doc-b", 0.8)] });
      if (path.includes("c-q")) return Promise.resolve({ results: [hit("wiki", "doc-c", 0.7)] });
      return Promise.resolve({ results: [] });
    });

    const result = await researchKnowledge({
      question: "compare a, b, and c",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result.decomposition.passthrough).toBe(false);
    expect(result.results).toHaveLength(3);
    // Sorted by relevance descending
    expect(result.results.map((r) => r.id)).toEqual(["doc-a", "doc-b", "doc-c"]);
    // Provenance tagged correctly
    expect(result.results.find((r) => r.id === "doc-a")?.viaSubQuestion).toEqual(["a-q"]);
    expect(result.results.find((r) => r.id === "doc-b")?.viaSubQuestion).toEqual(["b-q"]);
  });

  test("dedupe across sub-questions unions provenance", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["q1", "q2"], "rationale": "fan-out"}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    // Both sub-queries return the same doc; q2 has higher relevance
    mockFetch
      .mockResolvedValueOnce({ results: [hit("wiki", "shared", 0.6), hit("wiki", "only-q1", 0.5)] })
      .mockResolvedValueOnce({ results: [hit("wiki", "shared", 0.9), hit("wiki", "only-q2", 0.7)] });

    const result = await researchKnowledge({
      question: "double-covered question",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(result.results).toHaveLength(3);
    const shared = result.results.find((r) => r.id === "shared");
    expect(shared?.relevance).toBe(0.9);
    expect(shared?.viaSubQuestion).toEqual(["q1", "q2"]);
  });

  test("bounded fan-out — 5+ sub-questions get clamped to 4 searches", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["a", "b", "c", "d", "e", "f"], "rationale": "too many"}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockResolvedValue({ results: [] });

    const result = await researchKnowledge({
      question: "way too many parts",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(result.decomposition.subQuestions).toHaveLength(4);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  test("one sub-search failure doesn't abort the others", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["good", "bad"], "rationale": "fan-out"}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockImplementation((_baseUrl: string, path: string) => {
      if (path.includes("good")) return Promise.resolve({ results: [hit("wiki", "ok", 0.5)] });
      return Promise.reject(new Error("upstream boom"));
    });

    const result = await researchKnowledge({
      question: "one good, one bad",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(result.results).toHaveLength(1);
    expect(result.subSearches.find((s) => s.subQuestion === "bad")?.error).toBe("upstream boom");
    expect(result.subSearches.find((s) => s.subQuestion === "good")?.resultCount).toBe(1);
  });

  test("passes collections + limit through to /api/search", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"subQuestions": ["q"], "rationale": ""}',
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockResolvedValue({ results: [] });

    await researchKnowledge({
      question: "q",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
      collections: ["wiki", "jira-issues"],
      limit: 5,
    });

    const firstCall = mockFetch.mock.calls[0];
    expect(firstCall).toBeDefined();
    const calledPath = firstCall![1];
    expect(calledPath).toContain("collection=wiki");
    expect(calledPath).toContain("collection=jira-issues");
    expect(calledPath).toContain("limit=5");
  });
});

// The RULE, tested directly; the WIRING is pinned separately below. `passthrough`
// and `rationale` cannot separate a decomposer that gave up from one that
// correctly took the cheap single-lookup path: the valid path sets `passthrough`
// too, and the two `malformed` sites carry whatever rationale the MODEL wrote.
// Without `degraded` on the span, a decomposition that lost its entire fan-out
// renders on /traces like a healthy lookup — and a pod is not a place where
// anyone runs the smoke probe.
describe("decomposeSpanAttributes", () => {
  const base = { subQuestions: ["a"], rationale: "r", haikuMs: 1, passthrough: true };

  test("a degradation and the backend that ran are both recorded", () => {
    expect(decomposeSpanAttributes("q", { ...base, degraded: "malformed", backend: "vertex" }))
      .toEqual({ question: "q", subQuestions: ["a"], rationale: "r", passthrough: true, degraded: "malformed", backend: "vertex" });
  });

  // Omitted, not falsified: a healthy result has no degradation, and a chain
  // that threw outright has no backend to name.
  test("absent fields are omitted rather than written as undefined", () => {
    const attrs = decomposeSpanAttributes("q", { ...base, passthrough: false, subQuestions: ["a", "b"] });
    expect(Object.keys(attrs).sort()).toEqual(["passthrough", "question", "rationale", "subQuestions"]);
  });
});

describe("the knowledge_decompose span actually carries it", () => {
  // The rule above is only useful if `researchKnowledge` attaches it. Nothing
  // else would notice a call site that went back to the old four-field literal:
  // tsc accepts it, and the pure test passes either way.
  test("a degraded decomposition reaches the span", async () => {
    savedSpans.length = 0;
    mockSpawnHaiku.mockResolvedValueOnce({
      result: '{"sub_questions": ["a", "b"], "rationale": "Two focused queries."}',
      inputTokens: 10, outputTokens: 10, model: "claude-haiku-4-5-20251001", backend: "cli" as const,
    });
    mockFetch.mockResolvedValueOnce({ results: [] });

    await researchKnowledge({ question: "original", botName: "testbot", knowledgeApiUrl: "http://huginn" });

    const span = savedSpans.find((sp) => sp.name === "knowledge_decompose");
    expect(span?.attributes).toMatchObject({ passthrough: true, degraded: "malformed", backend: "cli" });
  });
});

describe("researchKnowledge degradation paths", () => {
  test("Haiku decompose failure → falls back to passthrough on the original question", async () => {
    mockSpawnHaiku.mockRejectedValueOnce(new Error("haiku exploded"));
    mockFetch.mockResolvedValueOnce({ results: [hit("wiki", "fallback", 0.5)] });

    const result = await researchKnowledge({
      question: "original",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(result.decomposition.passthrough).toBe(true);
    expect(result.decomposition.subQuestions).toEqual(["original"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("malformed Haiku JSON → falls back to passthrough", async () => {
    mockSpawnHaiku.mockResolvedValueOnce({
      result: "not json at all",
      inputTokens: 10,
      outputTokens: 10,
      model: "claude-haiku-4-5-20251001",
    });
    mockFetch.mockResolvedValueOnce({ results: [] });

    const result = await researchKnowledge({
      question: "original",
      botName: "testbot",
      knowledgeApiUrl: "http://huginn",
    });

    expect(result.decomposition.passthrough).toBe(true);
    expect(result.decomposition.subQuestions).toEqual(["original"]);
  });
});

/**
 * A5 of the Vertex/nais slate: with `KNOWLEDGE_API_URL` pointing nowhere, the
 * bot must SAY it has no source search rather than answer confidently without
 * one. The tool text is the only channel that reaches the model, and it used to
 * end a transport failure and a genuinely empty corpus with the same sentence
 * ("No results across N sub-questions"). The house precedent is `JiraCoverage`,
 * which separates `no_hits` from `unreachable` for exactly this reason.
 */
describe("formatResearchResultText — unreachable vs empty", () => {
  const decomposition = (subQuestions: string[], passthrough = true) => ({
    subQuestions,
    rationale: "test",
    passthrough,
    haikuMs: 1,
  });

  test("every sub-search failing reads as UNAVAILABLE, not as an empty corpus", () => {
    const text = formatResearchResultText({
      results: [],
      decomposition: decomposition(["What is X?"]),
      subSearches: [{ subQuestion: "What is X?", durationMs: 30000, resultCount: 0, error: "connect ECONNREFUSED 127.0.0.1:8321" }],
      traceId: "t",
    });
    expect(text).toMatch(/UNAVAILABLE/i);
    // The discriminator: it must not be reported as "we looked and found nothing".
    expect(text).not.toContain("No results across");
    // And it must tell the model what to do instead of answering unsourced.
    expect(text).toMatch(/conversation/i);
  });

  test("a genuinely empty corpus still reads as no results, and never claims unavailability", () => {
    const text = formatResearchResultText({
      results: [],
      decomposition: decomposition(["What is X?"]),
      subSearches: [{ subQuestion: "What is X?", durationMs: 190, resultCount: 0, bestScore: 0 }],
      traceId: "t",
    });
    expect(text).toContain("No results across");
    expect(text).not.toMatch(/UNAVAILABLE/i);
  });

  test("a partial failure with ZERO results is still not an empty corpus", () => {
    // The gap the first pass left: the "Partial" banner sat AFTER the
    // `results.length === 0` early return, so 1-of-2 failing with nothing
    // retrieved fell through to the verbatim pre-fix sentence. A flapping
    // huginn and a per-sub-search timeout both land here.
    const text = formatResearchResultText({
      results: [],
      decomposition: decomposition(["A", "B"], false),
      subSearches: [
        { subQuestion: "A", durationMs: 30000, resultCount: 0, error: "connect ECONNREFUSED" },
        { subQuestion: "B", durationMs: 200, resultCount: 0, bestScore: 0 },
      ],
      traceId: "t",
    });
    expect(text).toMatch(/1 of 2/);
    expect(text).toMatch(/incomplete|did not reach/i);
    // Not a TOTAL outage either — one sub-search did reach the knowledge base.
    expect(text).not.toMatch(/UNAVAILABLE/i);
  });
});
