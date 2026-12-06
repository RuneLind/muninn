import { test, expect, describe } from "bun:test";
import { parseBlocks, type Block } from "./markdown-ast.ts";
import {
  CASEBOARD_MAX_CASES,
  caseCountParts,
  caseKort,
  caseNoteHead,
  caseStatusLabel,
  groupCases,
  parseCaseBoard,
  parseCaseLabels,
} from "./case-board.ts";
import { pageFileRefs, type PageFileResult } from "./query-block.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

const files = (entries: Record<string, PageFileResult>) => new Map(Object.entries(entries));
const board = (yaml: string) => formatWebHtml('<CaseBoard src="res/cases.yaml" />', { files: files({ "res/cases.yaml": { ok: true, text: yaml } }) });
const ok = (text: string) => {
  const b = parseCaseBoard(text);
  if (!b.ok) throw new Error(b.reason);
  return b;
};

const CASES = [
  "- id: MEL-1",
  "  status: none",
  "- id: MEL-2",
  "  status: hold",
  "  owner: Fag",
  "  note: Holdt **ute** til S4",
  "  refs: [Q-14, D6]",
  "- id: MEL-3",
  "  status: wait",
  "- id: MEL-4",
  "  status: hold",
  "- id: 545776",
  "  status: OK",
].join("\n");

describe("CaseBoard grammar", () => {

  test("a list of mappings parses; a numeric id is text; status is case-folded", () => {
    const b = ok(CASES);
    expect(b.cases.map((c) => [c.id, c.status])).toEqual([
      ["MEL-1", "none"],
      ["MEL-2", "hold"],
      ["MEL-3", "wait"],
      ["MEL-4", "hold"],
      ["545776", "ok"],
    ]);
    expect(b.cases[1]).toMatchObject({ owner: "Fag", note: "Holdt **ute** til S4", refs: ["Q-14", "D6"], anchor: "case-mel-2" });
    expect(b.counts).toEqual({ hold: 2, wait: 1, wrong: 0, none: 1, ok: 1, unknown: 0 });
  });

  test("a status outside the vocabulary, or none, is unknown and keeps what was written", () => {
    const b = ok("- id: A\n  status: blocked\n- id: B\n");
    expect(b.cases.map((c) => [c.status, c.rawStatus])).toEqual([["unknown", "blocked"], ["unknown", ""]]);
  });

  test("a single ref is a list of one; a non-scalar ref or note is dropped", () => {
    const b = ok("- id: A\n  status: ok\n  refs: Q-1\n  note: {x: 1}\n- id: B\n  status: ok\n  refs: [Q-2, [nested], {a: b}]\n");
    expect(b.cases[0]).toMatchObject({ refs: ["Q-1"], note: "" });
    expect(b.cases[1]!.refs).toEqual(["Q-2"]);
  });

  test("an entry without an id, or not a mapping, is skipped and counted; an empty id apart", () => {
    const b = ok("- id: A\n  status: ok\n- status: hold\n- just text\n- id: ''\n  status: hold\n- [1, 2]\n");
    expect(b.cases.map((c) => c.id)).toEqual(["A"]);
    expect(b.skipped).toBe(3);
    expect(b.emptyIds).toBe(1);
    expect(b.counts.hold).toBe(0);
  });

  test("past 500 cases the board shows 500 and the counts cover every case", () => {
    const yaml = Array.from({ length: 612 }, (_, i) => `- {id: C-${i}, status: ${i < 600 ? "none" : "hold"}}`).join("\n");
    const b = ok(yaml);
    expect(b.cases).toHaveLength(CASEBOARD_MAX_CASES);
    expect(b.total).toBe(612);
    expect(b.counts).toMatchObject({ none: 600, hold: 12 });
  });

  test("the count strip lists non-zero statuses in vocabulary order, unknown last", () => {
    expect(caseCountParts(ok(CASES).counts)).toEqual([[2, "hold"], [1, "wait"], [1, "none"], [1, "ok"]]);
    expect(caseCountParts(ok("- {id: A, status: x}\n- {id: B, status: wrong}").counts)).toEqual([[1, "wrong"], [1, "unknown"]]);
  });

  test("rows group by status in vocabulary order, file order within a group", () => {
    const groups = groupCases(ok(CASES).cases);
    expect(groups.map((g) => [g.status, g.cases.map((c) => c.id)])).toEqual([
      ["hold", ["MEL-2", "MEL-4"]],
      ["wait", ["MEL-3"]],
      ["none", ["MEL-1"]],
      ["ok", ["545776"]],
    ]);
  });
});

describe("CaseBoard YAML errors", () => {

  test("a top level that is not a list is refused", () => {
    expect(parseCaseBoard("cases:\n  - id: a\n")).toEqual({ ok: false, reason: "Expected a list of cases" });
    expect(parseCaseBoard("just text")).toEqual({ ok: false, reason: "Expected a list of cases" });
  });

  test("on the web the error degrades inside the block, the rest of the page renders", () => {
    const html = formatWebHtml('Før.\n\n<CaseBoard src="res/cases.yaml" />\n\nEtter.', {
      files: files({ "res/cases.yaml": { ok: true, text: "- id: a\n  status: [\n" } }),
    });
    expect(html).toContain('<section class="caseboard"><p class="cb-unavailable">YAML error: Unexpected token: cases.yaml</p></section>');
    expect(html).toContain("Før.");
    expect(html).toContain("Etter.");
  });
});

describe("CaseBoard on the web", () => {

  test("every file-derived string is escaped: id, owner, note, refs, the unknown status", () => {
    const html = board(
      [
        '- id: "<img src=x onerror=1>"',
        '  status: "<b>x\\""',
        '  owner: "<script>o</script>"',
        '  note: "<i>n</i> & [l](javascript:alert(1))"',
        '  refs: ["<r>"]',
      ].join("\n"),
    );
    expect(html).not.toMatch(/<img|<script|<i>|<r>|<b>|javascript:/);
    expect(html).toContain("&lt;img src=x onerror=1&gt;");
    expect(html).toContain('title="status: &lt;b&gt;x&quot;"');
    expect(html).toContain("&lt;script&gt;o&lt;/script&gt;");
    expect(html).toContain("&lt;i&gt;n&lt;/i&gt; &amp; l");
    expect(html).toContain('<span class="cb-ref">&lt;r&gt;</span>');
  });

  test("the loader collects src from CaseBoard and DeltaTable, at any depth, never from a fence", () => {
    const md = [
      '<Fold title="x">',
      "",
      '<CaseBoard src="a.yaml" />',
      "",
      "</Fold>",
      "",
      '<DeltaTable src="b.csv" />',
      "",
      "```mdx",
      '<CaseBoard src="fenced.yaml" />',
      "```",
    ].join("\n");
    expect(pageFileRefs(parseBlocks(md))).toEqual(["a.yaml", "b.csv"]);
  });
});

describe("CaseBoard on the text surfaces (no file read)", () => {
  const md = '<CaseBoard src="res/<cases>.yaml" />';
  test("telegram, slack and email name the file, escaped", () => {
    expect(formatTelegramHtml(md)).toBe("Cases: &lt;cases&gt;.yaml");
    expect(formatSlackMrkdwn(md)).toBe("Cases: `&lt;cases&gt;.yaml`");
    const mail = formatEmailHtml(md);
    expect(mail).toContain("Cases: &lt;cases&gt;.yaml");
    expect(mail).not.toContain("<cases>");
  });
});

describe("fix round 1: CaseBoard", () => {
  const rowIds = (html: string) => [...html.matchAll(/<div class="cb-row" id="([^"]+)"/g)].map((m) => m[1]);

  test("several YAML documents are reported as such", () => {
    expect(parseCaseBoard("- id: a\n---\n- id: b\n")).toEqual({ ok: false, reason: "Multiple YAML documents (---); use one list" });
    expect(parseCaseBoard("---\n- id: a\n")).toMatchObject({ ok: true, total: 1 });
    expect(parseCaseBoard("# head\n---\n- id: a\n")).toMatchObject({ ok: true, total: 1 });
  });

  test("a CaseBoard src must be .yaml or .yml", () => {
    const html = formatWebHtml('<CaseBoard src="runs.csv" />', { files: files({ "runs.csv": { ok: true, text: "- id: A\n" } }) });
    expect(html).toContain("File type not allowed: runs.csv");
    expect(html).not.toContain("cb-row");
  });
});

describe("fix round 2: CaseBoard", () => {

  test("a ... document end followed by more is several documents", () => {
    const several = { ok: false as const, reason: "Multiple YAML documents (---); use one list" };
    expect(parseCaseBoard("- id: a\n...\n- id: b\n")).toEqual(several);
    expect(parseCaseBoard("...\n- id: a\n")).toEqual(several);
    expect(parseCaseBoard("- id: a\n...\n# end\n\n")).toMatchObject({ ok: true, total: 1 });
  });

  test("an id that is a list or a mapping is skipped as having no id, not as empty", () => {
    expect(ok("- id: [1]\n- id: {a: 1}\n- id:\n")).toMatchObject({ skipped: 2, emptyIds: 1, total: 0 });
  });
});

/** Anchors `l0`…`l8`, each list holding 10 aliases of the one before, padded
 *  to 545 bytes: ~1.2·10^8 copies of the `l0` case when every alias is copied,
 *  a few dozen nodes when each anchor is. */
function aliasBombYaml(): string {
  const lines = ["- &l0 {id: MEL-1, status: ok}"];
  for (let i = 1; i < 9; i++) lines.push(`- &l${i} [${Array(10).fill(`*l${i - 1}`).join(",")}]`);
  lines.push("- {id: MEL-2, status: wait, note: *l7}");
  const y = lines.join("\n") + "\n";
  return y + "#".padEnd(544 - y.length, "#") + "\n";
}

describe("fix round 2 (A2 #896): nested YAML aliases", () => {
  test("a 545-byte file of 9 levels of 10 nested aliases parses in under 100 ms", () => {
    const yaml = aliasBombYaml();
    expect(yaml.length).toBe(545);
    const t0 = performance.now();
    const b = parseCaseBoard(yaml);
    const ms = performance.now() - t0;
    expect(b).toMatchObject({ ok: true, total: 2, skipped: 8 });
    expect(ms).toBeLessThan(100);
  });

  test("a parse result that refers to itself still reads (each object is cleaned once)", () => {
    const b = parseCaseBoard("x", () => {
      const top: unknown[] = [{ id: "A\0B", status: "ok" }];
      top.push(top);
      return top;
    });
    expect(b).toMatchObject({ ok: true, total: 1, skipped: 1 });
    if (b.ok) expect(b.cases[0]!.id).toBe("AB");
  });

  test("a __proto__ key stays an own field of the cleaned copy", () => {
    const b = parseCaseBoard("- {id: A, __proto__: {status: ok}}\n");
    expect(b).toMatchObject({ ok: true, total: 1 });
    if (b.ok) expect(b.cases[0]!.status).toBe("unknown");
  });
});

describe("compact line and labels (D42)", () => {
  test("kort: is read as text, a block scalar flattened to one line", () => {
    const b = parseCaseBoard("- id: A\n  status: ok\n  kort: |\n    Første linje\n    andre linje\n");
    expect(b.ok && b.cases[0]!.kort).toBe("Første linje andre linje");
    const none = parseCaseBoard("- {id: A, status: ok}\n");
    expect(none.ok && none.cases[0]!.kort).toBe("");
  });

  // The fallback chain: kort:, else the note's first bold span, else nothing.
  const chain: [string, string, string][] = [
    ["Holdt ute (D7).", "2025 · **Holdt ute for godt** (D6).", "Holdt ute (D7)."],
    ["", "2025 · **Holdt ute for godt** (D6). **Andre** fet.", "Holdt ute for godt"],
    ["", "2025 · ingen fet tekst", ""],
    ["", "", ""],
    ["", "** ikke fet** her", ""],
  ];

  test("the note's head is the text before the first « · »", () => {
    expect(caseNoteHead("Person 1404, 2025 · Vedtak · mer")).toBe("Person 1404, 2025");
    expect(caseNoteHead("Ingen skilletegn her")).toBe("");
    expect(caseNoteHead(" · starter med skille")).toBe("");
  });

  test("labels=: status keys, case-folded; bad entries kept apart", () => {
    const { labels, bad } = parseCaseLabels("hold:holdt ute, WAIT : venter,wrong:feil årsavregning,none:ikke kandidat,bogus:x,ok,:tom,ok:");
    expect(labels).toEqual({ hold: "holdt ute", wait: "venter", wrong: "feil årsavregning", none: "ikke kandidat" });
    expect(bad).toEqual(["bogus:x", "ok", ":tom", "ok:"]);
    expect(parseCaseLabels(undefined)).toEqual({ labels: {}, bad: [], duplicates: [] });
    expect(caseStatusLabel("hold", labels)).toBe("holdt ute");
    expect(caseStatusLabel("ok", labels)).toBe("ok");
    expect(caseStatusLabel("unknown", labels)).toBe("unknown");
  });

  const yaml = [
    "- id: A",
    "  status: hold",
    '  note: "Person 1, 2025 · Vedtak · **Holdt ute** (D7). Mer"',
    '  kort: "Holdt ute av lista (D7)."',
    "  refs: [D7]",
    "- id: B",
    "  status: ok",
    '  note: "2024 · **På lista.**"',
  ].join("\n");
  const render = (attrs: string, reader: boolean) =>
    formatWebHtml(`<CaseBoard src="c.yaml"${attrs} />`, { reader, files: files({ "c.yaml": { ok: true, text: yaml } }) });
});
