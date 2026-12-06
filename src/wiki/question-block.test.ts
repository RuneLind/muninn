import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWikiIndex } from "./store.ts";
import { lintWiki, type LintFinding } from "./lint.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "./render.ts";
import { parseToAttr } from "../format/question.ts";
import { testTempDir } from "../test/temp-dir.ts";

// The `<Question>` block's wiki half: the lint check, the `.wiki-reader.json`
// `language` key and the render option `/api/wiki/page` threads through
// `renderWikiHtml`. Every fixture is synthetic.

const NOW = Date.parse("2026-10-07T12:00:00Z");

let root: string;
const write = (rel: string, content: string) => Bun.write(path.join(root, rel), content);

beforeEach(async () => {
  root = await testTempDir(path.join(tmpdir(), "wiki-question-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function plan(questions: string[], logItems: string[]): string {
  return [
    "---",
    "title: A plan",
    "type: plan",
    "updated: 2026-10-01",
    'questions_to: ["Synne Testdal (X111111)", "Ola Nordmann"]',
    "---",
    "",
    ...questions.flatMap((q) => [q, "", "Question text?", "", "</Question>", ""]),
    "<DecisionLog>",
    "",
    "- **D99** — A decision.",
    ...logItems,
    "",
    "</DecisionLog>",
    "",
  ].join("\n");
}

async function questionFindings(): Promise<LintFinding[]> {
  const index = await buildWikiIndex(root);
  return (await lintWiki(index, { now: () => NOW })).findings.filter((f) => f.check === "question-block");
}

describe("fix round 1: renderWikiHtml", () => {
  test("a wikilink in choices= or to= stays text inside the card's data attributes", () => {
    const md = [
      '<Question id="O1" choices="[[Foo]]|B" to="[[Bar]] (X1)">',
      "",
      "Q?",
      "",
      "</Question>",
      "",
      "<DecisionLog>",
      "",
      "- **O1** — Q?",
      "",
      "</DecisionLog>",
    ].join("\n");
    const meta = (name: string) => ({ name, relPath: `${name.toLowerCase()}.md` }) as never;
    const html = renderWikiHtml(md, (t) => (t === "Foo" || t === "Bar" ? meta(t) : undefined), {
      question: { questionsTo: [], language: "en", answerable: false },
    });
    const tag = /<section class="question[^>]*>/.exec(html)?.[0] ?? "";
    expect(tag).toMatch(/^<section class="question q-open"(?: data-[a-z-]+="[^"<>]*")+>$/);
    expect(tag).toContain('data-question-choices="[[Foo]]|B"');
    expect(tag).toContain('data-question-to="[[Bar]]"');
    // Outside the tag the same link still renders as a link.
    expect(html).toContain('<div class="q-for"><span class="q-for-label">For</span> <a href="/wiki?relPath=bar.md" class="wiki-link"');
  });
});

// ── Fix round 2 ────────────────────────────────────────────────────────────

/** The 1-based line of the first line of `md` equal to `text`. */
const lineOfText = (md: string, text: string) => md.split("\n").indexOf(text) + 1;

describe("fix round 2: renderWikiHtml attributes", () => {
  const render = (tag: string) => {
    const md = [tag, "", "Q?", "", "</Question>", "", "<DecisionLog>", "", "- **O1** — Q?", "", "</DecisionLog>"].join("\n");
    const meta = (name: string) => ({ name, relPath: `${name.toLowerCase()}.md` }) as never;
    const html = renderWikiHtml(md, (t) => meta(t.split("|")[0]!), {
      question: { questionsTo: [], language: "en", answerable: false },
    });
    return /<section class="question[^>]*>/.exec(html)?.[0] ?? "";
  };

  test("a restored wikilink is escaped inside the attribute", () => {
    const tag = render('<Question id="O1" choices="[[A<b]]|B" to="[[C&d]] (X1)">');
    expect(tag).toMatch(/^<section class="question q-open"(?: data-[a-z-]+="[^"<>]*")+>$/);
    expect(tag).toContain('data-question-choices="[[A&lt;b]]|B"');
    expect(tag).toContain('data-question-to="[[C&amp;d]]"');
  });
});

// Arch review 2026-11-16 F49 fix round 1: the hash map is keyed by the raw
// parse's id, the card by the render's, where a wikilink is a sentinel.
describe("arch 11-16 F49: every answerable card carries its question hash", () => {
  test("a wikilinked id gets the hash the answer route computes, beside a plain one", () => {
    const md = [
      '<Question id="[[Foo]]" choices="A|B">',
      "",
      "Linked?",
      "",
      "</Question>",
      "",
      '<Question id="O2" choices="A|B">',
      "",
      "Plain?",
      "",
      "</Question>",
    ].join("\n");
    const opts = questionRenderOptionsFor(md, null, true, "Test Owner");
    const meta = (name: string) => ({ name, relPath: `${name.toLowerCase()}.md` }) as never;
    const html = renderWikiHtml(md, (t) => (t === "Foo" ? meta(t) : undefined), { question: opts });
    const answerable = [...html.matchAll(/<section class="question[^>]*data-wiki-answerable="true"[^>]*>/g)].map((m) => m[0]);
    expect(answerable.length).toBe(2);
    for (const tag of answerable) expect(tag).toMatch(/ data-question-hash="[0-9a-f]{64}"/);
    const linked = answerable.find((t) => t.includes('data-question-id="[[Foo]]"'))!;
    expect(linked).toContain(`data-question-hash="${opts.questionHashes!.get("[[Foo]]")}"`);
  });
});
