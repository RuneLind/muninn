import { describe, expect, test } from "bun:test";
import { renderWikiHtml } from "../wiki/render.ts";
import { checkPageText } from "../wiki/lint.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { GATE_BAR_AFTER_HEADERS, FUNNEL_OF_HEADERS } from "./chart-block.ts";
import { CHART_CHROME_CLASSES, CHART_WORDS, chartViewHtml, stepsAxisDecimals, stepsLabelIndexes, stepsLabelParts, STEPS_X_LABELS_MAX } from "./chart-view.ts";
import { headerKey } from "./delta-table.ts";
import { PEEK_CHART_CHROME } from "../dashboard/views/components/wiki-ref-links.ts";

// Invented pages only.

const reader = (md: string, language?: "en" | "no") =>
  renderWikiHtml(md, () => undefined, { views: true, ...(language ? { language } : {}) } as never);

const chart = (open: string, rows: string[], extra: string[] = []) => [open, "", ...rows, "", ...extra, "</Chart>", ""].join("\n");

const gate = (rows: string[]) =>
  chart('<Chart kind="gate" caption="Gates" bar="Bar" pass="Pass" hold="Hold">', ["| Slice | Bar | Pass | Hold |", "|---|---|---|---|", ...rows]);

/** The text of each element with `cls`, in order. */
const texts = (html: string, cls: string) =>
  [...html.matchAll(new RegExp(`class="${cls}[^"]*"[^>]*>([^<]*)<`, "g"))].map((m) => m[1]);

describe("value cell ids", () => {
  const log = (ids: string[]) => ["<DecisionLog>", "", ...ids.map((id) => `- **${id}** — Decided.`), "", "</DecisionLog>", ""];

  test("only decision and question ids link, in gap and gate alike", () => {
    const g = reader([...log(["D7", "S4", "X12"]), gate(["| a | 2 | 3 (D7, X12) | 2 (S4) |"])].join("\n"));
    expect(g).toContain('3 (<a class="dc-go" href="#d7" data-dc-ref="D7">D7</a>, X12)');
    expect(g).toContain('2 (<a class="dc-go" href="#s4" data-dc-ref="S4">S4</a>)');
    const gap = reader(
      [...log(["D3"]), chart('<Chart kind="gap" value="Now" target="Goal" gap="Gap">', ["| I | Now | Goal | Gap |", "|---|---|---|---|", "| a | 1 (D3) | 4 | 3 |"])].join("\n"),
    );
    expect(gap).toContain('1 (<a class="dc-go" href="#d3" data-dc-ref="D3">D3</a>)');
  });

  test("an id the page's DecisionLog does not have stays plain text", () => {
    const g = reader([...log(["D7"]), gate(["| a | 2 | 3 (D7, D9) | 2 (S4) |"])].join("\n"));
    expect(g).toContain('3 (<a class="dc-go" href="#d7" data-dc-ref="D7">D7</a>, D9)');
    expect(g).toContain("2 (S4)");
    const noLog = reader(chart('<Chart kind="funnel">', ["| Step | Count | Of |", "|---|---|---|", "| all | 40 (D2) | |", "| kept | 10 (S1) | 40 |"]));
    expect(noLog).toContain("40 (D2)");
    expect(noLog).toContain("10 (S1)");
    expect(noLog).not.toContain('class="dc-go"');
  });

  test("an id links only when the rendered log carries its anchor", () => {
    const md = [
      "<DecisionLog>",
      "",
      "- **[[other|D7]]** — Decided.",
      "- **D3** — Decided.",
      "",
      "</DecisionLog>",
      "",
      gate(["| a | 2 | 3 (D7) | 2 (D3) |"]),
    ].join("\n");
    const out = reader(md);
    // The D7 item's id is a link to another page, so the log renders no `d7` anchor.
    expect(out).not.toContain('id="d7"');
    expect(out).toContain("3 (D7)");
    expect(out).toContain('2 (<a class="dc-go" href="#d3" data-dc-ref="D3">D3</a>)');
    const ids = new Set([...out.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    expect([...out.matchAll(/class="dc-go" href="#([^"]+)"/g)].map((m) => m[1]).filter((a) => !ids.has(a))).toEqual([]);
  });

  test("a link points at its DecisionLog item's final anchor", () => {
    const md = [
      '<Query id="D7" question="Q">',
      "",
      "Body.",
      "",
      "</Query>",
      "",
      "<DecisionLog>",
      "",
      "- **D7** — Decided.",
      "",
      "</DecisionLog>",
      "",
      gate(["| a | 2 | 3 (D7) | 2 |"]),
    ].join("\n");
    const out = reader(md);
    expect(out).toContain('id="d7-2"');
    expect(out).toContain('<a class="dc-go" href="#d7-2" data-dc-ref="D7">D7</a>');
  });
});

describe("gate pills", () => {

  // A ledger whose slate and GitHub numbers differ: slate 16 is merged, the
  // row linking GitHub PR 16 is slate 3 and open; GitHub PR 20 is slate 5.
  const ledger = ["## PR ledger", "", "| PR | What | State |", "|---|---|---|", "| 16 | a | merged |", "| 3 — [#16](https://example.test/o/r/pull/16) | b | open |", "| 5 — [#20](https://example.test/o/r/pull/20) | c | open |", ""];
  const pills = (out: string) => [...out.matchAll(/<span class="dc-pr dc-s-([a-z-]+) vc-pill"[^>]*aria-label="([^"]*)"/g)].map((m) => [m[1], m[2]]);

  test("a link-only first cell matches the ledger row with that link, not the slate with that number", () => {
    const out = reader([...ledger, gate(["| [#16](https://example.test/o/r/pull/16) | 2 | 3 | 3 |"])].join("\n"));
    expect(pills(out)).toEqual([["open", "PR 16 · open"]]);
  });

  test("a slate matches only the ledger row with that slate; a link no ledger row carries gets no pill", () => {
    const out = reader([...ledger, gate(["| 16 — a | 2 | 3 | 3 |", "| [#9](https://example.test/o/r/pull/9) | 2 | 3 | 3 |", "| 20 — c | 2 | 3 | 3 |", "| 3 — [#16](https://example.test/o/r/pull/16) | 2 | 3 | 3 |"])].join("\n"));
    expect(pills(out)).toEqual([["merged", "PR 16 · merged"], ["open", "PR 3 · open"]]);
  });
});
