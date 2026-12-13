/**
 * The quiz view's markup (plan muninn-fag-quiz, P1): Øv and Kontroll draw from
 * the GET body, Kontroll only for a viewer in a group, the key only after an
 * answer, and every text escaped.
 */
import { describe, expect, test } from "bun:test";
import { questionKey, quizPaneHtml, quizRailLinkHtml, type QuizBody, type QuizQuestionView, type QuizUi } from "./wiki-quiz.ts";

const q = (id: string, over: Partial<QuizQuestionView> = {}): QuizQuestionView => ({
  file: "harbour.md",
  id,
  topic: "Harbour",
  audience: "fag",
  question: `Question ${id} <b>?`,
  options: [
    { text: "Full fee", right: false },
    { text: "Short-stay fee", right: true, note: "Under six hours." },
  ],
  fagDecides: false,
  explanation: "First.\n\nSecond.",
  confluence: { status: "utdatert", quote: "old text", note: "Older page." },
  sources: [{ kind: "confluence", title: "Tariff", url: "https://example.org/t" }, { kind: "x", title: "Bad", url: "javascript:alert(1)" }],
  codeNote: "fees.kt",
  restsOn: { page: "concepts/Harbour fees.md", quote: "A ferry pays." },
  hash: "abc",
  status: "confirmed",
  ov: true,
  kontroll: false,
  ...over,
});

const ui = (over: Partial<QuizUi> = {}): QuizUi => ({
  lang: "no",
  mode: "ov",
  at: 0,
  picked: {},
  verdicts: {},
  comments: {},
  pageHref: (rel) => `/wiki?relPath=${encodeURIComponent(rel)}`,
  ...over,
});

const body = (groups: string[], questions: QuizQuestionView[]): QuizBody => ({ state: "ok", wiki: "w", groups, questions, skipped: 0 });

describe("quizPaneHtml", () => {
  test("Øv for a viewer in no group: no tabs, no status chip, the key hidden until an answer", () => {
    const html = quizPaneHtml({ kind: "body", body: body([], [q("a")]) }, ui());
    expect(html).not.toContain("data-quiz-mode=");
    expect(html).not.toContain("data-quiz-status");
    expect(html).toContain("Question a &lt;b&gt;?");
    expect(html).not.toContain("wiki-quiz-opt right");
    expect(html).not.toContain("Under six hours.");
  });

  test("an Øv answer shows right or wrong, the explanation, Confluence, sources and the page link; a non-http url is no link", () => {
    const first = q("a");
    const html = quizPaneHtml({ kind: "body", body: body([], [first]) }, ui({ picked: { [questionKey(first)]: 0 } }));
    expect(html).toContain("Ikke helt. Riktig svar er B.");
    expect(html).toContain("wiki-quiz-opt right");
    expect(html).toContain("wiki-quiz-opt wrong");
    expect(html).toContain("<p>First.</p><p>Second.</p>");
    expect(html).toContain("Confluence er utdatert.");
    expect(html).toContain('href="https://example.org/t"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="/wiki?relPath=concepts%2FHarbour%20fees.md"');
    expect(html).not.toContain("data-quiz-verdict");
  });

  test("Kontroll for a group member: tabs, status chips, and after an answer the verdict buttons", () => {
    const draft = q("d", { status: "draft", ov: false, kontroll: true });
    const b = body(["fag"], [q("a", { kontroll: true }), draft]);
    const before = quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll", at: 1 }));
    expect(before).toContain('data-quiz-mode="kontroll" aria-pressed="true"');
    expect(before).toContain('data-quiz-status="draft"');
    expect(before).not.toContain("data-quiz-verdict");
    const after = quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll", at: 1, picked: { [questionKey(draft)]: 1 } }));
    expect(after.match(/data-quiz-verdict=/g)?.length).toBe(4);
    expect(after).toContain("Vurderingen lagres ikke ennå");
  });

  test("a fag-decides question in Kontroll asks for a pick and a comment, no verdict", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [questionKey(d)]: 1 } }));
    expect(html).toContain("Fag må avgjøre hva regelen er");
    expect(html).toContain("Svaret ditt er fagets forslag til fasit.");
    expect(html).not.toContain("data-quiz-verdict");
    expect(html).toContain("data-quiz-comment");
  });

  test("states: loading, the bank not there yet, no quiz, failed", () => {
    expect(quizPaneHtml({ kind: "loading" }, ui())).toContain('data-quiz-state="loading"');
    expect(quizPaneHtml({ kind: "body", body: { state: "loading" } }, ui())).toContain('data-quiz-state="bank-loading"');
    expect(quizPaneHtml({ kind: "body", body: { state: "none" } }, ui())).toContain('data-quiz-state="none"');
    expect(quizPaneHtml({ kind: "failed", detail: "x" }, ui())).toContain("data-quiz-retry");
  });

  test("the Øv summary scores and lists the pages to read", () => {
    const a = q("a");
    const html = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ at: 1, picked: { [questionKey(a)]: 0 } }));
    expect(html).toContain("0 av 1 riktige");
    expect(html).toContain("Harbour fees");
  });
});

test("quizRailLinkHtml marks the open quiz", () => {
  expect(quizRailLinkHtml("/wiki?wiki=w&quiz=1", true, "en")).toContain('aria-current="page"');
  expect(quizRailLinkHtml("/wiki?wiki=w&quiz=1", false, "no")).toContain("Quiz");
});
