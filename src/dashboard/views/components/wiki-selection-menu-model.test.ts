/**
 * The selection menu's pure half (Discuss v2 PR 5): which actions a selection
 * gets, the key chips (the mentions route's own check and classifier), the
 * `Oppfølging` heading, where an inline card goes (in a happy-dom Window of
 * its own, no globals) and the mentions cards' markup.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  NOT_AS_WRITTEN,
  detectKeys,
  followHeading,
  historyHtml,
  inlineCardAnchor,
  inlineCardHtml,
  inlineTurnSub,
  keyKindsFrom,
  selBarHtml,
  selMenuHtml,
  selMenuItems,
  selMenuOffers,
  selTipHtml,
  selWhoFrom,
  selWhoHtml,
  whereElseHtml,
  type SelMenuInput,
} from "./wiki-selection-menu-model.ts";
import { renderWikiHtml } from "../../../wiki/render.ts";
import type { MentionsBody } from "../../../wiki/mentions.ts";

const input = (over: Partial<SelMenuInput>): SelMenuInput => ({ text: "The pier opens at six.", explainer: false, mentions: true, follow: false, keys: [], ...over });
const acts = (s: SelMenuInput) => selMenuItems(s).map((i) => (i.key ? `${i.act}:${i.key}` : i.act));

const body = (over: Partial<MentionsBody> = {}): MentionsBody => ({
  key: "MEL-1",
  kind: "case",
  files: [
    { relPath: "plans/a.mdx", title: "Plan A", lines: [{ n: 7, text: "  MEL-1 waits." }, { n: 9, text: "again MEL-1" }] },
    { relPath: "sql/q3.csv", title: null, lines: [{ n: 2, text: "MEL-1,open" }] },
  ],
  commits: [
    { sha: "abcdef1234", date: "2026-11-12T10:00:00+01:00", subject: "Add the case", files: ["plans/a.mdx"] },
    { sha: "1234567abc", date: "2026-11-01T10:00:00+01:00", subject: "First <mention>", files: ["sql/q3.csv"] },
  ],
  log: [{ date: "2026-11-04", kind: "note", line: "- MEL-1 is outside", n: 5 }],
  prs: [{ repo: "navikt/x", number: 3625, state: "merged", mergedAt: "2026-11-17T09:00:00Z", url: "https://github.com/navikt/x/pull/3625", stale: false }],
  totalLines: 4,
  totalFiles: 3,
  logTotalLines: 1,
  totalsAtLeast: false,
  truncated: false,
  ...over,
});

describe("Discuss v3 P1: the handoff item, Explain's tooltip and the who box", () => {
  test("the tooltip: the sentence, then «Runs as» with the model, the connector and «Change…»; «…» while pending; no line without an agent", () => {
    const who = { bot: "melosys", origin: "pinned" as const, connector: "copilot-sdk", model: "claude-sonnet-5.5" };
    const shown = (html: string) => new Window().document.createRange().createContextualFragment(html).textContent;
    expect(shown(selTipHtml(who, { state: "user", userId: "u", name: "Ola" }))).toBe("What this means, why it is here and what led to itRuns as Ola · claude-sonnet-5.5 · copilot-sdk · Change…");
    expect(shown(selTipHtml(who, { state: "pending" }))).toContain("Runs as … · claude-sonnet-5.5");
    expect(shown(selTipHtml(who, { state: "refused", text: "pick the user" }))).toContain("Runs as pick the user ·");
    expect(shown(selTipHtml(null, { state: "pending" }))).toContain("No bot answers here");
    expect(selTipHtml(null, { state: "pending" })).not.toContain("data-selwho-open");
    expect(shown(selTipHtml(undefined, { state: "pending" }))).toBe("What this means, why it is here and what led to it");
    expect(selTipHtml(who, { state: "user", userId: "u", name: "<b>" })).toContain("&lt;b&gt;");
  });
});

// #948 deleted the only test that held this card's escapes (architecture
// review 2026-12-07, F2). Commit subjects, log.md lines and the key are
// repository and wiki text; the card reaches the DOM by `innerHTML`.
const PIERS = "| Pier | Before | After |\n|---|---|---|\n| North | 6 | 7 |";
test.each([
  ["a plain table", PIERS, "table-box"],
  ["a table after a list", `- one\n\n${PIERS}`, "table-box"],
  ["<ComparisonTable>", `<ComparisonTable>\n\n${PIERS}\n\n</ComparisonTable>`, "tablewrap"],
  ["<Figure>", `<Figure caption="Piers">\n\n${PIERS}\n\n</Figure>`, "figure-body"],
  ["<DeltaTable>", `<DeltaTable>\n\n${PIERS}\n\n</DeltaTable>`, "dt-wrap"],
  ["a <ComparisonTable> in a <Fold>", `<Fold title="F">\n\n<ComparisonTable>\n\n${PIERS}\n\n</ComparisonTable>\n\n</Fold>`, "tablewrap"],
])("a card about text in %s goes under the box it slides in, not into it", (_name, md, box) => {
  const { document } = new Window();
  document.body.innerHTML = `<div class="wiki-article">${renderWikiHtml(md + "\n\nThe text after.", () => undefined, { readerShapes: true, views: true })}</div>`;
  const range = document.createRange();
  range.selectNodeContents(document.querySelector("td")!);
  const at = inlineCardAnchor(range as never, document.querySelector(".wiki-article") as never);
  expect((at.parent as Element).closest(".table-box, .tablewrap, .figure-body, .dt-wrap") === null).toBe(true);
  const before = (at.before ? at.before.previousSibling : at.parent.lastChild) as Element | null;
  expect(before?.className).toBe(box);
});

/** Boxes in each other round one table, and where its card stands: outside every box that slides, inside the part that hides with the table. */
const part = (cls: string, inner: string) => (cls === "details" ? `<details open><summary>F</summary><div class="fold-body">${inner}</div></details>` : `<div class="${cls}">${inner}</div>`);
test.each([
  [["figure-body", "vc-table tablewrap", "table-box"], "vc-table tablewrap"],
  [["tablewrap", "vc-table tablewrap", "table-box"], "vc-table tablewrap"],
  [["details", "vc-table tablewrap", "table-box"], "vc-table tablewrap"],
  [["figure-body", "details", "table-box"], "fold-body"],
  [["figure-body", "details", "tablewrap", "table-box"], "fold-body"],
  [["details", "figure-body", "table-box"], "fold-body"],
  [["details", "figure-body", "tablewrap", "table-box"], "fold-body"],
  [["figure-body", "tablewrap", "table-box"], "wiki-article"],
  [["dt-wrap"], "wiki-article"],
])("a card about a table in %j stands in %s", (boxes, parent) => {
  const { document } = new Window();
  document.body.innerHTML = `<div class="wiki-article">${boxes.reduceRight((inner, cls) => part(cls, inner), "<table><tr><td>one</td></tr></table>")}</div>`;
  const range = document.createRange();
  range.selectNodeContents(document.querySelector("td")!);
  expect((inlineCardAnchor(range as never, document.querySelector(".wiki-article") as never).parent as Element).className).toBe(parent);
});

test("a card about a query's result goes under its box, and one about a chart's table stays in the part that hides with it", () => {
  const { document } = new Window();
  document.body.innerHTML = `<div class="wiki-article"><div class="query-table-wrap"><table><tr><td>one</td></tr></table></div><section class="vc"><div class="vc-plot"></div><div class="vc-table tablewrap"><div class="table-box"><table><tr><td>two</td></tr></table></div></div></section></div>`;
  const parents = [...document.querySelectorAll("td")].map((td) => {
    const range = document.createRange();
    range.selectNodeContents(td);
    return (inlineCardAnchor(range as never, document.querySelector(".wiki-article") as never).parent as Element).className;
  });
  expect(parents).toEqual(["wiki-article", "vc-table tablewrap"]);
});

describe("the History card escapes what the repository and the wiki wrote", () => {
  const hostile = body({
    key: "<img src=x onerror=alert(1)>",
    commits: [{ sha: "abcdef1234", date: "2026-11-12T10:00:00+01:00", subject: "Add <img src=x onerror=alert(1)>", files: [] }],
    log: [{ date: "2026-11-04", kind: "note", line: "- see <script>alert(1)</script>", n: 5 }],
  });

  test("a commit subject and a log.md line render as text", () => {
    const html = historyHtml(hostile);
    expect(html.match(/class="wiki-sel-ev"/g)).toHaveLength(2);
    expect(html).not.toMatch(/<img|<script/);
  });

  test("the empty card escapes the key", () => {
    expect(historyHtml({ ...hostile, commits: [], log: [] })).not.toContain("<img");
  });
});
