import { test, expect, beforeEach, describe, mock } from "bun:test";
import { agentStatus } from "../observability/agent-status.ts";
import type { Config } from "../config.ts";
import type { Tracer } from "../tracing/index.ts";
import type { BotConfig } from "../bots/config.ts";
import type { ResearchHit, ResearchKnowledgeResult } from "../ai/research-knowledge.ts";
import type { AnswerEvent } from "./ask.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

// --- Module mocks (registered before the dynamic import below) ---
// Retrieval and the Claude synthesis call are mocked so the orchestration runs
// without a live Huginn or a `claude` spawn. Behaviour is driven by the mutable
// vars below, reset to a happy-path default in beforeEach.

let mockResults: ResearchHit[] = [];
let mockSubSearchError: string | null = null;
let mockLowConfidence = false;
let researchThrows: string | null = null;
let lastResearchOpts: Record<string, unknown> | null = null;

let claudeThrows: string | null = null;
let claudeAnswer = "";
let lastUserPrompt = "";
let lastSystemPrompt = "";
let lastToolSurface: unknown;

function makeHit(over: Partial<ResearchHit> = {}): ResearchHit {
  return {
    collection: "anthropic-summaries",
    id: "ai/claude-code/Claude Code overview.md",
    title: "Claude Code overview.md",
    url: "https://docs.anthropic.com/en/docs/claude-code/overview",
    relevance: 0.92,
    matchedChunks: [{ content: "Claude Code is an agentic CLI coding tool." }],
    viaSubQuestion: ["q"],
    ...over,
  };
}

mock.module("../ai/research-knowledge.ts", () => ({
  researchKnowledge: async (opts: Record<string, unknown>): Promise<ResearchKnowledgeResult> => {
    lastResearchOpts = opts;
    if (researchThrows) throw new Error(researchThrows);
    return {
      results: mockResults,
      decomposition: { subQuestions: ["q"], rationale: "passthrough", passthrough: true, haikuMs: 5 },
      subSearches: [{ subQuestion: "q", durationMs: 10, resultCount: mockResults.length, lowConfidence: mockLowConfidence, ...(mockSubSearchError ? { error: mockSubSearchError } : {}) }],
      traceId: "trace-123",
    };
  },
}));

mock.module("../ai/one-shot.ts", () => ({
  executeOneShot: async (
    prompt: string,
    _c: unknown,
    _b: unknown,
    opts?: { systemPrompt?: string; toolSurface?: unknown; onProgress?: (e: { type: string; text: string }) => void },
  ) => {
    lastUserPrompt = prompt;
    lastSystemPrompt = opts?.systemPrompt ?? "";
    lastToolSurface = opts?.toolSurface;
    if (claudeThrows) throw new Error(claudeThrows);
    opts?.onProgress?.({ type: "text_delta", text: claudeAnswer });
    return { result: claudeAnswer, model: "claude-answer-test", outputTokens: 30, inputTokens: 12, wallClockMs: 4 };
  },
  // summarizer-shared imports this too (the thinking-budget capability gate) —
  // mirror the real rule rather than hardcoding, so the mock can't drift.
  connectorCapabilities: (b: { connector?: string }) => {
    const isClaude = (b.connector ?? "claude-cli") === "claude-cli" || b.connector === "claude-sdk";
    return { supportsExtraDirs: isClaude, supportsThinkingBudget: isClaude };
  },
}));

const { streamResearchAnswer } = await import("./ask.ts");

const config = { knowledgeApiUrl: "http://kb.test", tracingEnabled: true } as unknown as Config;

/** Recording tracer with a fixed id — avoids DB span writes and lets the tests
 *  assert the ask's own trace id (which retrieval now shares via traceContext). */
function fakeTracer() {
  const spans: Array<{ op: string; label?: string; attrs?: Record<string, unknown> }> = [];
  const tracer = {
    traceId: "ask-trace-1",
    get context() { return { traceId: "ask-trace-1", parentId: "root-1" }; },
    start(label: string, attrs?: Record<string, unknown>) { spans.push({ op: "start", label, attrs }); return "s"; },
    end(label: string, attrs?: Record<string, unknown>) { spans.push({ op: "end", label, attrs }); return 1; },
    finish(status: "ok" | "error", attrs?: Record<string, unknown>) { spans.push({ op: "finish:" + status, attrs }); },
    addChildSpan() { return "c"; },
    addSubSpan() { return "s"; },
  } as unknown as Tracer;
  return { tracer, spans };
}
const bot = { name: "jarvis", dir: "/tmp/jarvis", connector: "claude-cli" } as unknown as BotConfig;

async function collect(
  question: string,
  history?: Array<{ question: string; answer: string }>,
  tracer?: Tracer,
): Promise<AnswerEvent[]> {
  const events: AnswerEvent[] = [];
  await streamResearchAnswer({ question, config, botConfig: bot, history, tracer: tracer ?? fakeTracer().tracer }, (e) => {
    events.push(e);
  });
  return events;
}

beforeEach(() => {
  mockResults = [makeHit(), makeHit({ collection: "wiki", id: "concepts/mcp.md", title: "MCP", url: undefined, relevance: 0.6 })];
  mockLowConfidence = false;
  mockSubSearchError = null;
  researchThrows = null;
  claudeThrows = null;
  lastResearchOpts = null;
  claudeAnswer = "Claude Code is an agentic CLI [1]. It supports MCP servers [2].";
  lastUserPrompt = "";
  lastSystemPrompt = "";
  lastToolSurface = undefined;
});

test("happy path: emits phase → sources → deltas → done with cited indices", async () => {
  const events = await collect("What is Claude Code and does it support MCP?");
  const types = events.map((e) => e.type);

  expect(types[0]).toBe("phase");
  expect(types).toContain("sources");
  expect(types).toContain("delta");
  expect(types[types.length - 1]).toBe("done");

  const sources = events.find((e) => e.type === "sources") as Extract<AnswerEvent, { type: "sources" }>;
  expect(sources.citations).toHaveLength(2);
  expect(sources.citations[0]!.badge).toBe("Claude");
  expect(sources.traceId).toBe("trace-123");

  const done = events.find((e) => e.type === "done") as Extract<AnswerEvent, { type: "done" }>;
  expect(done.noHits).toBe(false);
  expect(done.lowConfidence).toBe(false);
  expect(done.answer).toContain("agentic CLI");
  expect(done.cited).toEqual([1, 2]);
});

test("the synthesis call declares no tools: the sources ride in the prompt", async () => {
  await collect("What is Claude Code?");
  expect(lastUserPrompt).not.toBe("");
  expect(lastToolSurface).toBe("none");
});

test("follow-up: prior turns fold into the retrieval query AND the synthesis prompt", async () => {
  await collect("Does it support MCP?", [
    { question: "What is Claude Code?", answer: "An agentic CLI tool." },
  ]);
  // Retrieval query is contextualized so the decomposer can resolve "it".
  const retrievalQ = lastResearchOpts!.question as string;
  expect(retrievalQ).toContain("What is Claude Code?");
  expect(retrievalQ).toContain("Does it support MCP?");
  // Synthesis prompt carries the conversation block + the follow-up.
  expect(lastUserPrompt).toContain("Conversation so far");
  expect(lastUserPrompt).toContain("A1: An agentic CLI tool.");
  expect(lastUserPrompt).toContain("Follow-up question: Does it support MCP?");
});

test("no hits: skips the Claude call and answers with the honest fallback", async () => {
  mockResults = [];
  const events = await collect("something not indexed");
  expect(lastUserPrompt).toBe(""); // executeOneShot never called
  const done = events.find((e) => e.type === "done") as Extract<AnswerEvent, { type: "done" }>;
  expect(done.noHits).toBe(true);
  expect(done.lowConfidence).toBe(false);
  expect(done.answer.toLowerCase()).toContain("couldn't find");
  expect(done.cited).toEqual([]);
});

test("low confidence: weak-but-nonzero retrieval declines synthesis but still shows the sources", async () => {
  // Documents came back, but Huginn flagged every sub-search lowConfidence —
  // the honest relevance floor declines rather than grounding on weak neighbours.
  mockLowConfidence = true;
  const events = await collect("a loosely-related off-topic question");

  // Sources still ride out so the reader can open and judge the weak matches.
  const sources = events.find((e) => e.type === "sources") as Extract<AnswerEvent, { type: "sources" }>;
  expect(sources.citations).toHaveLength(2);

  expect(lastUserPrompt).toBe(""); // no Claude synthesis call spent
  const done = events.find((e) => e.type === "done") as Extract<AnswerEvent, { type: "done" }>;
  expect(done.noHits).toBe(true);
  expect(done.lowConfidence).toBe(true);
  expect(done.answer.toLowerCase()).toContain("don't confidently cover");
  expect(done.cited).toEqual([]);
});

test("an unreachable knowledge base declines as UNREACHABLE, on the wire and not just in the prose", async () => {
  // The seam finding-2 named: every coverage test above drives the pure function,
  // so nothing pinned that `ask.ts` passes `subSearches` through with diagnostics
  // intact. A refactor that projected the array before `assessCoverage` would
  // restore the lie with the unit tests still green.
  mockResults = [];
  mockSubSearchError = "Knowledge API unreachable";
  const events = await collect("hva er 25%-regelen?");

  expect(lastUserPrompt).toBe(""); // no synthesis call spent on an outage
  const done = events.find((e) => e.type === "done") as Extract<AnswerEvent, { type: "done" }>;
  // The answer must not claim anything about what the corpus holds…
  expect(done.answer).not.toMatch(/indexed/i);
  expect(done.answer).toMatch(/could not reach/i);
  // …and the FLAG must carry it, or the UI renders "The wiki had nothing on this."
  expect(done.unreachable).toBe(true);
  expect(done.lowConfidence).toBe(false);
  // …and as the REASON itself, so a verdict added later does not have to grow a
  // fourth boolean that every consumer must learn about separately.
  expect(done.declineReason).toBe("unreachable");
});

test("retrieval failure surfaces as a single error event, never throws", async () => {
  researchThrows = "huginn down";
  const events = await collect("q");
  const err = events.find((e) => e.type === "error") as Extract<AnswerEvent, { type: "error" }>;
  expect(err).toBeTruthy();
  // The sentence, never the error: it names hosts and paths.
  expect(err.message).toBe("Something went wrong. Try again.");
  expect(events.some((e) => e.type === "done")).toBe(false);
});

test("only a failed model call is told as the model service's failure", async () => {
  const NETWORK = "fetch failed"; // `down` when it comes from the model call
  const message = (events: AnswerEvent[]) => events.flatMap((e) => (e.type === "error" ? [e.message] : []));
  claudeThrows = NETWORK;
  // Not `noAnswer`: half an answer may stand on the page, and it stays there.
  expect((await collect("q")).at(-1)).toEqual({ type: "error", message: "The model service is not responding right now. Try again in a little while." });
  claudeThrows = null;
  researchThrows = NETWORK;
  expect(message(await collect("q"))).toEqual(["Something went wrong. Try again."]);
  researchThrows = null;
  const events: AnswerEvent[] = [];
  await streamResearchAnswer({ question: "q", config, botConfig: bot, tracer: fakeTracer().tracer }, (e) => {
    if (e.type === "done") throw new Error(NETWORK);
    events.push(e);
  });
  expect(message(events)).toEqual(["Something went wrong. Try again."]);
});
