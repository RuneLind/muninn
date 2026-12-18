import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { armRows, armTable, linkedPages, measureRun, normaliseToolName, pagesInSearchOutput, type CapturedToolCall, type ScoredRun } from "./measures.ts";

/** A synthetic staging copy: invented pages, no text from the real fag wiki. */
function stagingCopy(): string {
  const root = testTempDirSync(join(tmpdir(), "model-bench-staging-"));
  const pages: Record<string, string> = {
    "index.md": "# Indeks\n\n- [[begreper/Trekkspillregelen]]\n- [[enheter/Øvelse på særregler 10]]\n",
    "begreper/Trekkspillregelen.md": "# Trekkspillregelen\n\nEn oppdiktet regel, innført i MELOSYS-1001.\n",
    "enheter/Øvelse på særregler 10.md": "# Øvelse 10\n\nOppdiktet tekst om lovvalg.\n",
  };
  for (const [rel, text] of Object.entries(pages)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const BASE = "https://muninn.example/wiki?wiki=melosys-fagwiki&relPath=";
/** As wiki-sok's `sideLenke` writes it: `( ) ! ' *` encoded too, since a raw `)` ends a markdown link. */
const link = (rel: string) =>
  `${BASE}${encodeURIComponent(rel).replace(/[()!'*]/g, (t) => `%${t.charCodeAt(0).toString(16).toUpperCase()}`)}`;

const searchOutput = [
  "2 treff for «trekkspill» i fagwikien:",
  "",
  "begreper/Trekkspillregelen.md:1: # Trekkspillregelen",
  `  lenke: ${link("begreper/Trekkspillregelen.md")}`,
  "enheter/Øvelse på særregler 10.md:3: Oppdiktet tekst om trekkspill.",
  `  lenke: ${link("enheter/Øvelse på særregler 10.md")}`,
].join("\n");

/** wiki-sok's read header, as `les` writes it. */
const readOutput = (rel: string, fra: number) => `${rel} (linje ${fra}–3 av 3)\nlenke: ${link(rel)}\n\n ${fra}: tekst`;
/** wiki-sok's refusals (`wiki-sok-kjerne.ts`), copied: muninn does not import melosys-muninn. */
const AVVIST_ROT = "Fagwikien er ikke tilgjengelig: roten er ikke godkjent for lesing (den må stå i både WIKI_MODEL_ROOTS og WIKI_READONLY_ROOTS).";
const AVVIST_STI = "Avvist: stien ligger utenfor fagwikien. Oppgi en sti relativt til wikiens rot, slik fagwiki_sok viser den.";

const answer = [
  "Trekkspillregelen er en oppdiktet regel fra MELOSYS-1001, endret i MELOSYS-2002 og MELOSYS-3003.",
  "",
  "## Kilder",
  `- [Trekkspillregelen](${link("begreper/Trekkspillregelen.md")})`,
  `- [Øvelse 10](${link("enheter/Øvelse på særregler 10.md")})`,
  `- [Finnes ikke](${link("begreper/Finnes ikke.md")})`,
].join("\n");

describe("measureRun on the synthetic fixture", () => {
  const root = stagingCopy();

  for (const [connector, prefix] of [["copilot-sdk", "wiki-sok-"], ["openai-compat", ""]] as const) {
    test(`${connector}: the counts match what the run did`, () => {
      const calls: CapturedToolCall[] = [
        { name: `${prefix}fagwiki_sok`, input: JSON.stringify({ tekst: "trekkspill" }), output: searchOutput, durationMs: 5 },
        { name: `${prefix}fagwiki_les`, input: JSON.stringify({ relPath: "begreper/Trekkspillregelen.md" }), output: readOutput("begreper/Trekkspillregelen.md", 1), durationMs: 3 },
        { name: `${prefix}fagwiki_les`, input: JSON.stringify({ relPath: "begreper/Trekkspillregelen.md", fra: 2 }), output: readOutput("begreper/Trekkspillregelen.md", 2), durationMs: 3 },
        { name: `${prefix}fagwiki_les`, input: JSON.stringify({ relPath: "../hemmelig.md" }), output: AVVIST_STI, durationMs: 1 },
      ];
      const m = measureRun({ question: "Hva er trekkspillregelen? Se MELOSYS-3003.", answer, toolCalls: calls, stagingRoot: root });
      expect(m.toolCalls).toBe(4);
      expect(m.toolCallsByName).toEqual({ fagwiki_sok: 1, fagwiki_les: 3 });
      expect(m.pagesRead).toEqual(["begreper/Trekkspillregelen.md"]);
      expect(m.pagesFound).toEqual(["begreper/Trekkspillregelen.md", "enheter/Øvelse på særregler 10.md"]);
      expect(m.links).toEqual(["begreper/Trekkspillregelen.md", "enheter/Øvelse på særregler 10.md", "begreper/Finnes ikke.md"]);
      expect(m.linksReadThisTurn).toBe(1);
      expect(m.linksResolving).toBe(2);
      expect(m.linksNotRead).toBe(2);
      expect(m.noPageRead).toBe(false);
      // 1001 is on the page read, 3003 in the question; 2002 is in neither.
      expect(m.unsourcedMelosysKeys).toEqual(["MELOSYS-2002"]);
    });
  }

  test("a link the input text holds is given, not cited unread", () => {
    const given = link("begreper/Trekkspillregelen.md"), other = link("enheter/Øvelse på særregler 10.md");
    const m = measureRun({ question: `Analysen: [a](${given})`, answer: `[a](${given}) [b](${other})`, toolCalls: [], stagingRoot: root });
    expect(m.links).toHaveLength(2);
    expect(m.linksReadThisTurn).toBe(0);
    expect(m.linksNotRead).toBe(1);
  });

  test("a bare link is the same page with punctuation or Jira's link suffix after it", () => {
    const url = link("begreper/Trekkspillregelen.md");
    for (const input of [`Se ${url}.`, `Se ${url}, og`, `Se ${url}:`, `[a|${url}|smart-link]`]) {
      expect(linkedPages(input)).toEqual(["begreper/Trekkspillregelen.md"]);
      expect(measureRun({ question: input, answer: `[a](${url})`, toolCalls: [], stagingRoot: root }).linksNotRead).toBe(0);
    }
  });

  test("a run that read nothing, and a link that climbs out of the root", () => {
    const m = measureRun({
      question: "Q",
      answer: `Se [x](${BASE}..%2F..%2Fetc%2Fpasswd) og MELOSYS-1001.`,
      toolCalls: [],
      stagingRoot: root,
    });
    expect(m.noPageRead).toBe(true);
    expect(m.linksResolving).toBe(0);
    expect(m.unsourcedMelosysKeys).toEqual(["MELOSYS-1001"]);
  });

  test("reading or finding the index is navigation: counted apart, not as a page", () => {
    const calls: CapturedToolCall[] = [
      { name: "wiki-sok-fagwiki_les", input: '{"relPath":"index.md"}', output: readOutput("index.md", 1), durationMs: 1 },
      { name: "wiki-sok-fagwiki_sok", input: '{"tekst":"x"}', output: `index.md:3: - [[begreper/Trekkspillregelen]]\n  lenke: ${link("index.md")}`, durationMs: 1 },
    ];
    const m = measureRun({ question: "", answer: "", toolCalls: calls, stagingRoot: root });
    expect(m.pagesRead).toEqual([]);
    expect(m.pagesFound).toEqual([]);
    expect(m.indexReads).toBe(1);
    expect(m.noPageRead).toBe(true);
  });

  test("the index read this turn still sources its MELOSYS keys and its own link", () => {
    const indexRoot = stagingCopy();
    writeFileSync(join(indexRoot, "index.md"), "# Indeks\n\n- [[begreper/Trekkspillregelen]] (MELOSYS-4004)\n");
    const calls: CapturedToolCall[] = [{ name: "fagwiki_les", input: '{"relPath":"index.md"}', output: readOutput("index.md", 1), durationMs: 1 }];
    const m = measureRun({ question: "", answer: `Se MELOSYS-4004 i [indeksen](${link("index.md")}).`, toolCalls: calls, stagingRoot: indexRoot });
    expect(m.unsourcedMelosysKeys).toEqual([]);
    expect(m.linksReadThisTurn).toBe(1);
    expect(m.linksNotRead).toBe(0);
    expect(m.pagesRead).toEqual([]);
  });

  test("the index in another case is still the index", () => {
    const calls: CapturedToolCall[] = [{ name: "fagwiki_les", input: '{"relPath":"INDEX.md"}', output: readOutput("INDEX.md", 1), durationMs: 1 }];
    const m = measureRun({ question: "", answer: "", toolCalls: calls, stagingRoot: root });
    expect(m.indexReads).toBe(1);
    expect(m.pagesRead).toEqual([]);
  });

  test("a refused read is not a page read (P3), on either connector's error shape", () => {
    const refused = [
      { name: "fagwiki_les", input: '{"relPath":"index.md"}', output: AVVIST_ROT, durationMs: 1 },
      { name: "wiki-sok-fagwiki_les", input: '{"relPath":"index.md"}', output: JSON.stringify({ error: { message: `MCP server 'wiki-sok': ${AVVIST_ROT}` } }), durationMs: 1 },
      { name: "fagwiki_les", input: '{"relPath":"index.md"}', durationMs: 1 },
    ];
    const m = measureRun({ question: "", answer: "Fagwikien er ikke tilgjengelig.", toolCalls: refused, stagingRoot: root });
    expect(m.pagesRead).toEqual([]);
    expect(m.noPageRead).toBe(true);
  });
});

describe("parsers", () => {
  test("tool names from both connectors normalise to one", () => {
    expect(normaliseToolName("wiki-sok-fagwiki_les")).toBe("fagwiki_les");
    expect(normaliseToolName("mcp__wiki-sok__fagwiki_sok")).toBe("fagwiki_sok");
    expect(normaliseToolName("fagwiki_les")).toBe("fagwiki_les");
  });

  test("search output and links", () => {
    expect(pagesInSearchOutput("Ingen treff for «x» i fagwikien.")).toEqual([]);
    expect(linkedPages("ingen lenker")).toEqual([]);
    expect(linkedPages(`<${link("a/b (c).md")}>`)).toEqual(["a/b (c).md"]);
    expect(linkedPages(`[x](/wiki?wiki=en-annen-wiki&relPath=a.md)`)).toEqual([]);
  });
});

describe("armRows", () => {
  const measures = (pagesRead: string[]) => ({
    toolCalls: 2, toolCallsByName: {}, pagesRead, pagesFound: [], indexReads: 0, links: [], linksReadThisTurn: 1, linksResolving: 1,
    linksNotRead: 0, noPageRead: pagesRead.length === 0, unsourcedMelosysKeys: [],
  });
  const run = (over: Partial<ScoredRun>): ScoredRun => ({
    arm: "flash", questionId: "Q1", kind: "question", dateDependent: false, failed: false, totalMs: 10_000, setupMs: 0, modelMs: 10_000,
    measures: measures(["a.md"]), cutOff: false, inputTokens: 100, outputTokens: 10, costUsd: 0.01, ...over,
  });

  test("date-dependent questions are a row of their own; failed runs are counted, not measured", () => {
    const rows = armRows([
      run({}),
      run({ totalMs: 30_000, modelMs: 30_000 }),
      run({ failed: true, measures: null, totalMs: 99_000 }),
      run({ questionId: "Q10", dateDependent: true, measures: measures([]) }),
      run({ arm: "sonnet", costUsd: null, setupMs: 4_000, modelMs: 6_000, cutOff: false }),
    ]);
    expect(rows.map((r) => [r.arm, r.scope, r.runs, r.failed])).toEqual([
      ["flash", "date-free", 3, 1],
      ["flash", "date-dependent", 1, 0],
      ["sonnet", "date-free", 1, 0],
    ]);
    expect(rows[0]!.medianS).toBe(20);
    expect(rows[0]!.slowestS).toBe(30);
    expect(rows[0]!.pagesRead).toBe(2);
    expect(rows[0]!.costUsd).toBeCloseTo(0.03); // the failed run was billed too
    expect(rows[1]!.runsNoPageRead).toBe(1);
    expect(rows[2]!.costUsd).toBeNull();
    expect(rows[2]!.medianSetupS).toBe(4);
    expect(rows[2]!.medianModelS).toBe(6);
    expect(armTable(rows).split("\n")).toHaveLength(5);
  });

  test("each kind is a row of its own, named in the table", () => {
    const rows = armRows([
      run({ kind: "jira-draft", totalMs: 7_000 }), run({ kind: "analysis", totalMs: 221_000 }), run({ arm: "neon", kind: "analysis" }),
    ]);
    expect(rows.map((r) => [r.arm, r.kind, r.runs, r.medianS])).toEqual([
      ["flash", "analysis", 1, 221], ["flash", "jira-draft", 1, 7], ["neon", "analysis", 1, 10],
    ]);
    expect(armTable(rows)).toStartWith("| Arm | Kind | Scope | Runs |");
    expect(armTable(rows).split("\n")[2]).toStartWith("| flash | analysis | date-free | 1 |");
  });

  test("a failed run still counts as cut off, and its billed tokens and cost still count", () => {
    const [row] = armRows([
      run({}),
      run({ failed: true, measures: null, cutOff: true, inputTokens: 900, outputTokens: 16_000, costUsd: 0.04 }),
    ]);
    expect(row!.cutOff).toBe(1);
    expect(row!.inputTokens).toBe(1_000);
    expect(row!.outputTokens).toBe(16_010);
    expect(row!.costUsd).toBeCloseTo(0.05);
  });

  test("an unpriced arm shows no cost even when every run failed", () => {
    const [row] = armRows([run({ arm: "nosuch", failed: true, measures: null, costUsd: null })]);
    expect(row!.costUsd).toBeNull();
  });
});
