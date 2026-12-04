import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { COMPONENT_NAMES, INLINE_COMPONENT_NAMES, type ComponentName } from "../../../format/component-spec.ts";
import { renderWikiHtml } from "../../../wiki/render.ts";
import { sanitizeSvg } from "../../../wiki/diagram-svg.ts";
import { FULL_COLUMN, readingWidthCss } from "./wiki-reading-width.ts";

/**
 * Every block the reader renders sits either in the 78ch measure or in the
 * full column, on purpose. A new block that wraps code or a table and is left
 * out of `FULL_COLUMN` ends at the measure and scrolls sideways there.
 */

/** The top-level blocks that stay in the measure on purpose: prose and lists
 *  with a frame. A callout and a Historic can wrap any markdown, a table
 *  included: those stay in the measure as declared in the PR. */
const IN_MEASURE = [
  ".callout", // prose in a box; reaches past the edge by its own padding
  ".callout-resolved",
  ".meter", // a label and a bar
  "hr",
  "section.question", // an answer card: a question and its choices
  "section.historic", // dimmed prose kept as history
  "section.decision-log", // a list of decisions
  "section.gtl", // Timeline: a dated list
  "section.run-checklist", // a list of steps
  "div.glossary", // terms and their meanings
  "ul.checklist", // a list
  "details.fc-block", // the fact-check appendix: a list of claims
  "code.fileref", // one path
  "p.lane-plain-head", // Lane outside NextMoves: a plain heading line and its list
  "ul:not([class])",
  "p.dgm-unavailable", // a Diagram or Steps whose file is missing: one line
  "p.stp-unavailable",
  // A line-owning Fact: prose in a rail. A wide block it wraps reaches the
  // column through it ("the reading width's reach" below).
  "div.fc-mark-block",
] as const;

/** Components with no top-level block of their own: each renders inside its
 *  parent (`More` in `Tldr`). A `Lane` outside `<NextMoves>` is sampled: it
 *  renders a plain heading line and its list (IN_MEASURE). */
const NESTED_ONLY: readonly ComponentName[] = ["More"];

const SAMPLES: Readonly<Record<string, string>> = {
  Callout: '<Callout tone="info">\nText.\n</Callout>',
  CalloutResolved: '<Callout resolved="2026-01-02">\nText.\n</Callout>',
  Figure: '<Figure caption="c">\n![a](x.png)\n</Figure>',
  FileRef: '<FileRef path="src/a.ts" />',
  ComparisonTable: "<ComparisonTable>\n| A | B |\n|---|---|\n| 1 | 2 |\n</ComparisonTable>",
  Meter: '<Meter value="3" max="10">Done</Meter>',
  Diff: "<Diff>\n```diff\n-a\n+b\n```\n</Diff>",
  FileTree: "<FileTree>\n```\nsrc/\n  a.ts\n```\n</FileTree>",
  Checklist: "<Checklist>\n- [x] one\n- [ ] two\n</Checklist>",
  AnnotatedCode: '<AnnotatedCode file="a.ts" lang="ts">\n```ts\nconst a = 1;\n```\n\nA note.\n</AnnotatedCode>',
  CodeTabs: '<CodeTabs>\n<Tab label="a">\n```ts\nx\n```\n</Tab>\n</CodeTabs>',
  CodeTabsFallback: "<CodeTabs>\ntext only\n</CodeTabs>",
  Tab: '<Tab label="a">\n```ts\nx\n```\n</Tab>',
  FactCheck: '<FactCheck date="2026-01-01" ok="1" warn="0" bad="0">\n1. claim\n</FactCheck>',
  // The block form of the inline `Fact`, around prose (the usual case) and around a table.
  FactProse: '<Fact n="1" v="ok">\nA claim that owns its line.\n</Fact>',
  FactTable: '<Fact n="1" v="ok">\n| A | B |\n|---|---|\n| 1 | 2 |\n</Fact>',
  Embed: '<Embed src="x.html" />',
  Fold: '<Fold title="t">\nbody\n</Fold>',
  Historic: '<Historic since="x">\nold\n</Historic>',
  NextMoves: '<NextMoves>\n<Lane kind="you" who="Me">\n- do it\n</Lane>\n</NextMoves>',
  Lane: '<Lane kind="you" who="Me">\n- do it\n</Lane>',
  Query: '<Query id="Q1" question="q" />',
  CaseBoard: '<CaseBoard src="c.yaml" />',
  DeltaTable: "<DeltaTable>\n| run | x |\n|---|---|\n| a | 1 |\n| b | 2 |\n</DeltaTable>",
  Tldr: "<Tldr>\n- one\n\n<More>\nmore\n</More>\n</Tldr>",
  Timeline: "<Timeline>\n- **2026-01-01** one\n</Timeline>",
  DecisionLog: "<DecisionLog>\n- **D1** one\n</DecisionLog>",
  RunChecklist: "<RunChecklist>\n- **R1** one\n</RunChecklist>",
  Question: '<Question id="D1" choices="a|b">\nWhich?\n</Question>',
  StatusRows: "<StatusRows>\n- **A:** b\n</StatusRows>",
  StatusTiles: '<StatusRows view="tiles">\n- **A:** b\n</StatusRows>',
  Chart: '<Chart kind="steps" x="Step">\n| Step | S |\n|---|---|\n| A | 1 |\n| B | 2 |\n</Chart>',
  RuleTree: '<RuleTree title="r">\n- if a\n  - then b\n</RuleTree>',
  Glossary: "<Glossary>\n- **term** — def\n</Glossary>",
  Diagram: '<Diagram src="./d.architecture.json" />',
  DiagramMissing: '<Diagram src="./missing.architecture.json" />',
  Steps: '<Steps src="./d.architecture.json" />',
  StepsMissing: '<Steps src="./missing.architecture.json" />',
  SystemMap: "<SystemMap>\n| From | To | Protocol |\n|---|---|---|\n| a | b | REST |\n</SystemMap>",
  fence: "```ts\nx\n```",
  mermaid: "```mermaid\ngraph TD; a-->b\n```",
  table: "| A | B |\n|---|---|\n| 1 | 2 |",
  rule: "---",
};

async function diagramFiles() {
  const json = JSON.stringify({ meta: { title: "T" }, components: [{ id: "a", label: "A" }] });
  const { svg } = await sanitizeSvg('<svg viewBox="0 0 10 10"><rect width="5" height="5"></rect></svg>');
  const picture = { svg, unknownElements: [], unknownAttrs: [], unknownClasses: [] };
  return new Map([["./d.architecture.json", { ok: true as const, text: json, svg: picture }]]);
}

describe("the reading width's block list", () => {
  test("a sample covers every block component", () => {
    const inline = new Set<string>(INLINE_COMPONENT_NAMES);
    const blocks = COMPONENT_NAMES.filter((n) => !inline.has(n) && !NESTED_ONLY.includes(n));
    expect(blocks.filter((n) => !(n in SAMPLES))).toEqual([]);
  });

  test("every top-level block the reader renders is in FULL_COLUMN or, on purpose, in the measure", async () => {
    const files = await diagramFiles();
    const doc = new Window().document;
    const full = FULL_COLUMN.join(", ");
    const measure = IN_MEASURE.join(", ");
    const unplaced: string[] = [];
    const wrongly: string[] = [];
    for (const [name, md] of Object.entries(SAMPLES)) {
      const box = doc.createElement("div");
      // `files` is typed for the route's loader; the diagram entry is all a sample reads.
      box.innerHTML = renderWikiHtml(md, () => undefined, { views: true, readerShapes: true, files: files as never });
      expect(box.children.length).toBeGreaterThan(0);
      for (const el of Array.from(box.children)) {
        const label = `${name}: ${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").trim().split(/\s+/).join(".")}`;
        const isFull = el.matches(full);
        if (!isFull && !el.matches(measure)) unplaced.push(label);
        if (isFull && el.matches(measure)) wrongly.push(label);
      }
    }
    expect(unplaced).toEqual([]);
    expect(wrongly).toEqual([]);
  });
});

/** Every selector of the rules `readingWidthCss` emits (the `@property` lines have none). */
function widthSelectors(): string[] {
  const css = readingWidthCss().replace(/@property[^{]*\{[^}]*\}/g, "");
  return [...css.matchAll(/([^{}]+)\{[^}]*\}/g)].flatMap((m) => m[1]!.split(/,(?![^(]*\))/).map((s) => s.trim())).filter(Boolean);
}

describe("the reading width's reach", () => {
  // The Ask answer renders into the same `#articleWrap` as `.wiki-article
  // wiki-ask-article`; its sources and follow-up bar are siblings outside it,
  // so a measure on the answer alone would end its body short of them.
  const tree = (cls: string) =>
    `<div class="wiki-article-wrap"><div class="${cls}"><p>x</p><table></table><pre></pre>` +
    '<details class="fold"><summary>s</summary><div class="fold-body"><table></table><details class="fold"><div class="fold-body"><pre></pre></div></details></div></details></div></div>';

  function matched(cls: string): string[] {
    const doc = new Window().document;
    doc.body.innerHTML = tree(cls);
    const article = doc.querySelector(".wiki-article") as unknown as Element;
    const els = [article, ...Array.from(article.querySelectorAll("*"))];
    return widthSelectors().filter((sel) => els.some((el) => el.matches(sel)));
  }

  test("the rules reach a page article (control for the selector parse)", () => {
    const hits = matched("wiki-article lens-all");
    expect(hits.length).toBeGreaterThanOrEqual(6);
  });

  test("a line-owning Fact stays in the measure; a table or code it wraps takes the column (fix round 2)", () => {
    // The Fact form `renderWikiHtml` draws, at the top level and in a fold's body.
    const fact = (body: string) => `<div class="fc-mark fc-mark-block fc-mark-ok" data-fact="1">${body}<button class="fc-chip"></button></div>`;
    const doc = new Window().document;
    doc.body.innerHTML =
      '<div class="wiki-article-wrap"><div class="wiki-article lens-all">' +
      fact("A claim.") +
      fact("<table></table>") +
      fact("<pre></pre>") +
      `<details class="fold"><summary>s</summary><div class="fold-body">${fact("<table></table>")}</div></details></div></div>`;
    const css = readingWidthCss().replace(/@property[^{]*\{[^}]*\}/g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sels: m[1]!.split(/,(?![^(]*\))/).map((x) => x.trim()), body: m[2]! }));
    const by = (el: { matches(sel: string): boolean }, decl: string) => rules.some((r) => r.body.includes(decl) && r.sels.some((sel) => el.matches(sel)));
    const back = "margin-right: calc(-1 * var(--rw-extra))";
    const wide = "width: calc(100% + var(--rw-extra))";
    const FACT_BLOCK = ".fc-mark-block";
    const facts = Array.from(doc.querySelectorAll(FACT_BLOCK));
    expect(facts.length).toBe(4);
    for (const f of facts) expect(by(f, back)).toBe(false);
    const tables = Array.from(doc.querySelectorAll(`${FACT_BLOCK} > table`));
    expect(tables.length).toBe(2);
    for (const t of tables) expect([by(t, back), by(t, wide)]).toEqual([true, true]);
    expect(by(doc.querySelector(`${FACT_BLOCK} > pre`)!, back)).toBe(true);
  });

  test("no rule reaches an Ask answer or anything inside it", () => {
    expect(matched("wiki-article wiki-ask-article")).toEqual([]);
  });
});
