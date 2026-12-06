import { test, expect } from "bun:test";
import type { ResearchHit } from "../ai/research-knowledge.ts";
import {
  assessCoverage,
  buildCitations,
  buildRetrievalQuestion,
  buildSynthesisUserPrompt,
  citedIndices,
  coverageMessage,
  renderHistoryBlock,
  renderSourcesBlock,
  LOW_CONFIDENCE_MESSAGE,
  NO_HITS_MESSAGE,
  DEFAULT_MAX_SOURCES,
  MAX_HISTORY_TURNS,
  SYNTHESIS_SYSTEM_PROMPT,
  buildSynthesisSystemPrompt,
  type ResearchTurn,
} from "./answer.ts";

function hit(over: Partial<ResearchHit> = {}): ResearchHit {
  return {
    collection: "anthropic-summaries",
    id: "ai/claude-code/Claude Code overview.md",
    title: "Claude Code overview.md",
    url: "https://docs.anthropic.com/en/docs/claude-code/overview",
    relevance: 0.91,
    matchedChunks: [{ content: "Claude Code is Anthropic's agentic command-line coding tool." }],
    viaSubQuestion: ["what is claude code"],
    ...over,
  };
}

// --- assessCoverage: the honest relevance floor (gates on Huginn's raw-score
// `lowConfidence` signal, not the rank-based `relevance` value) ---

test("assessCoverage: zero merged hits → no_hits", () => {
  expect(assessCoverage({ hitCount: 0, subSearches: [] })).toBe("no_hits");
  expect(assessCoverage({ hitCount: 0, subSearches: [{ resultCount: 0 }] })).toBe("no_hits");
});

test("assessCoverage: a confident sub-search with results → answer", () => {
  expect(
    assessCoverage({ hitCount: 3, subSearches: [{ resultCount: 3, lowConfidence: false }] }),
  ).toBe("answer");
  // lowConfidence absent is treated as confident.
  expect(assessCoverage({ hitCount: 2, subSearches: [{ resultCount: 2 }] })).toBe("answer");
});

test("assessCoverage: results exist but every result-bearing sub-search is weak → low_confidence", () => {
  expect(
    assessCoverage({
      hitCount: 2,
      subSearches: [
        { resultCount: 2, lowConfidence: true },
        { resultCount: 0, lowConfidence: false }, // empty sub-search doesn't count as confident
      ],
    }),
  ).toBe("low_confidence");
});

test("assessCoverage: one confident angle among weak ones is enough to answer", () => {
  expect(
    assessCoverage({
      hitCount: 4,
      subSearches: [
        { resultCount: 1, lowConfidence: true },
        { resultCount: 3, lowConfidence: false },
      ],
    }),
  ).toBe("answer");
});

test("assessCoverage: hits present but all sub-searches returned nothing → no_hits", () => {
  // Defensive: merged count and per-search counts disagree (shouldn't happen, but
  // we never want to claim coverage with no result-bearing sub-search to judge).
  expect(
    assessCoverage({ hitCount: 2, subSearches: [{ resultCount: 0, lowConfidence: true }] }),
  ).toBe("no_hits");
});

// --- buildSynthesisSystemPrompt / SYNTHESIS_SYSTEM_PROMPT ------------------

// Regression pin: the /research (Learning Center) prompt must stay byte-for-byte
// identical after the refactor extracted the shared rules body. If this fails,
// the extraction changed the /research behavior — not allowed.
const LC_SYNTHESIS_PROMPT_PIN = `You answer questions about Anthropic and the Claude ecosystem for a personal learning center, using ONLY the numbered sources provided in the user message.

Rules:
- Ground every claim in the sources. After each claim, cite the source(s) you used with bracketed numbers like [1] or [2][3]. Cite the specific source, not a range.
- Do NOT use any tools or outside knowledge — answer solely from the provided sources.
- If the sources do not actually answer the question, say so plainly in one sentence instead of guessing. Never invent details, URLs, or version numbers.
- This may be a follow-up in an ongoing conversation. When a "Conversation so far" block is present, use it ONLY to resolve what the new question refers to (pronouns, "that", "it") — still ground every claim in the numbered sources, never cite or treat the prior turns as fact.
- Be concise and direct. Use markdown: short paragraphs, bullet points for lists, **bold** for key terms. Lead with the answer, not a preamble.

You may optionally use a few presentational block components to highlight structure. They are seasoning, not scaffolding — use at most 2-3 in an answer (only a genuine side-by-side comparison justifies more), and never wrap the whole answer in them. When in doubt, leave them out and write plain markdown.
- <Callout tone="info|good|warn|bad" title="...">…</Callout> — a caveat, a TL;DR, or a highlighted note.
- <Verdict value="yes|no">short label</Verdict> — a direct yes/no judgment.
- <ComparisonTable>…</ComparisonTable> — wraps a normal markdown pipe table (its own lines between the tags) when the answer compares options side by side.
- <Pill tone="rec|warn">label</Pill> — a small status/tag chip. <Figure caption="...">…</Figure> — a captioned block. <FileRef path="src/x.ts" /> — a file-path reference.
Grammar (strict — break it and the tag renders as visible text): put each opening and closing tag on its own line, flush to the left margin; never place a tag inside a sentence, a list item, or a paragraph (they are block-level only). Use double-quoted attribute values. Keep [n] citations in the surrounding prose, not inside the tags.`;

test("SYNTHESIS_SYSTEM_PROMPT is byte-for-byte unchanged (regression pin)", () => {
  expect(SYNTHESIS_SYSTEM_PROMPT).toBe(LC_SYNTHESIS_PROMPT_PIN);
});

/**
 * The sibling of the tool-text fix: `/api/research/ask` shows a HUMAN the canned
 * "this topic may simply not be indexed yet" whenever `hitCount === 0`, without
 * ever reading whether the sub-searches actually reached huginn. With a dead
 * `KNOWLEDGE_API_URL` that is the same confident falsehood, one surface over.
 */
test("every sub-search failing is unreachable, not no_hits", () => {
  expect(assessCoverage({
    hitCount: 0,
    subSearches: [{ resultCount: 0, error: "Knowledge API unreachable" }],
  })).toBe("unreachable");
});

test("nothing retrieved and SOME sub-search failed is unreachable — we cannot claim it is unindexed", () => {
  expect(assessCoverage({
    hitCount: 0,
    subSearches: [{ resultCount: 0, error: "timeout" }, { resultCount: 0 }],
  })).toBe("unreachable");
});

test("a genuinely empty corpus is still no_hits", () => {
  // The discriminator: a change that always reported unreachable passes the two
  // above and fails here.
  expect(assessCoverage({ hitCount: 0, subSearches: [{ resultCount: 0 }] })).toBe("no_hits");
});

test("hits that came back are unaffected by an unrelated sub-search failure", () => {
  expect(assessCoverage({
    hitCount: 2,
    subSearches: [{ resultCount: 2 }, { resultCount: 0, error: "timeout" }],
  })).toBe("answer");
});

test("an unclassified coverage verdict never claims the corpus is unindexed", () => {
  // Same unreachable-`default:` shape as the decline bar: a default returning
  // NO_HITS_MESSAGE — "may simply not be indexed yet" — passed the whole suite.
  const msg = coverageMessage("from_the_future" as never);
  expect(msg).not.toMatch(/indexed/i);
  expect(msg).toMatch(/could not reach/i);
});
