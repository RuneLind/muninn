import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { STEPS_CHROME_CLASSES, stepsViewHtml } from "./steps-block.ts";
import * as stepsFocus from "./steps-focus.ts";
const { stepFocusOf } = stepsFocus;
import { DIAGRAM_ID_MARK, type DiagramSvgResult, type PageFiles } from "./query-block.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { PEEK_STEPS_CHROME } from "../dashboard/views/components/wiki-ref-links.ts";
import { nextStepIndex } from "../dashboard/views/components/wiki-visuals.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";
import { loadPageFiles } from "../wiki/page-files.ts";
import { checkPageText } from "../wiki/lint.ts";
import { checkSteps } from "../wiki/lint-steps.ts";
import { checkDiagrams } from "../wiki/lint-diagram.ts";
import { testTempDir } from "../test/temp-dir.ts";

const M = DIAGRAM_ID_MARK;
const LIFE = {
  meta: {
    title: "Case life",
    views: [
      { id: "start", label: "Start", focus: ["new"], note: "Opened." },
      { id: "end", label: "End", focus: ["done"] },
    ],
  },
  lanes: [{ id: "main", label: "Main" }],
  states: ["new", "work", "done"].map((id, i) => ({ id, label: id, lane: "main", col: i + 1 })),
};
const svgOf = (svg: string): DiagramSvgResult => ({ svg, unknownElements: [], unknownAttrs: [], unknownClasses: [] });
const PICTURE = `<svg viewBox="0 0 1 1"><defs><marker id="${M}arrowhead"/></defs><g data-node-id="new"/><path marker-end="url(#${M}arrowhead)" data-edge-from="new" data-edge-to="work"/></svg>`;
const files = (svg: string | null = PICTURE): PageFiles =>
  new Map([["./s.lifecycle.json", { ok: true, text: JSON.stringify(LIFE), svg: svg === null ? { ...svgOf(""), svg: null, problem: "missing" } : svgOf(svg) }]]);
const LIST = ['<Steps src="./s.lifecycle.json">', "", "1. Opened `new`", "2. Worked `new`, `work`", "3. Closed", "", "</Steps>"].join("\n");

describe("class check B: the caption, every row (table)", () => {
  const para = (text: string) => ({ type: "paragraph" as const, text });
  const md = (items: string[]) => ['<Steps src="./s.lifecycle.json">', "", ...items, "", "</Steps>"].join("\n");
  const caps = (html: string) => [...html.matchAll(/data-stp-cap="([^"]*)"/g)].map((m) => m[1]);
  // [row, item lines, emitted data-stp-cap (escaped as written into the attribute)]
  const rows: [string, string[], string][] = [
    ["text then focus spans", ["1. Opened `new`"], "Opened"],
    ["only focus spans: the ids as written", ["1. `new`"], "new"],
    ["only focus spans, several", ["1. `new`, `work`"], "new, work"],
    ["a span mid-line stays text", ["1. Run `make` then wait `new`"], "Run make then wait"],
    ["the continuation paragraph holds the focus: the first keeps its spans as text", ["1. Fetch the `new`", "", "   It ends here `new`"], "Fetch the new"],
    ["no focus at all", ["1. Closed"], "Closed"],
    ['" & < are escaped in the attribute', ['1. Say "hi" & a < b `new`'], "Say &quot;hi&quot; &amp; a &lt; b"],
    ["entities decode, then are escaped again", ["1. Quote &quot;x&quot; &amp; y `new`"], "Quote &quot;x&quot; &amp; y"],
    ["a long text is emitted whole", [`1. ${"word ".repeat(80).trim()} \`new\``], "word ".repeat(80).trim()],
  ];
  for (const [row, items, want] of rows) {
    test(row, () => {
      const html = renderWikiHtml(md(items), () => undefined, { views: true, files: files() });
      expect(caps(html)).toEqual([want]);
    });
  }
  test("views-derived: «label — note», the label alone with no note; both escaped", () => {
    const life = { ...LIFE, meta: { title: "x", views: [{ id: "a", label: 'A "q"', focus: ["new"], note: "x & <y>" }, { id: "b", label: "B", focus: ["done"] }] } };
    const f: PageFiles = new Map([["./s.lifecycle.json", { ok: true, text: JSON.stringify(life), svg: svgOf(PICTURE) }]]);
    const html = renderWikiHtml('<Steps src="./s.lifecycle.json" />', () => undefined, { views: true, files: f });
    expect(caps(html)).toEqual(["A &quot;q&quot; — x &amp; &lt;y&gt;", "B"]);
  });
  test("stepItemCaption: only spans returns the item as written", () => {
    expect(stepsFocus.stepItemCaption("`new`", undefined)).toBe("`new`");
    expect(stepsFocus.stepItemCaption("`new`, `work`", [para("plain")])).toBe("`new`, `work`");
  });
});
