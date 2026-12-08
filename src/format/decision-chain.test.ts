import { describe, expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import { analyzeDecisionChains, lineageLine, type ChainAnalysis } from "./decision-chain.ts";
import { pageLedgers } from "./pr-ledger.ts";
import { splitFirstSentence, visibleText } from "./report-top.ts";

// Synthetic DecisionLogs and ledgers in the plan pages' shape. One fixture per
// edge phrase, in both languages; no text is copied from a real page.

const log = (...items: string[]): string => ["<DecisionLog>", "", ...items.map((i) => `- ${i}`), "", "</DecisionLog>", ""].join("\n");
const ledger = (header: string[], rows: string[][]): string =>
  ["**PR ledger.**", "", `| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`), ""].join("\n");

function analyze(md: string, linkText?: (i: number) => string): ChainAnalysis {
  const blocks = parseBlocks(md);
  return analyzeDecisionChains(blocks, pageLedgers(blocks, true), linkText ? { linkText } : {});
}
const lines = (md: string): string[] => analyze(md).chains.map(lineageLine);

// The reversal grammar's whole state space, LEAD × FOLLOWER × dim. Each cell's
// expectation comes from the rules, never from running the code:
//  - a lead qualifies when it is a `~~…~~` span opening the item that ends in
//    sentence punctuation (`.`, `!`, `?`, `…`, optionally then a closer);
//  - a follower is a reversal stem as a whole word, after skippable dashes,
//    punctuation, emphasis markers and opening brackets or quotes;
//  - reversed = whole-item strike OR dim OR (qualifying lead AND stem);
//  - the label is the struck lead when reversed and the lead qualifies, the
//    whole strike's inside for a whole-item strike, else the item's first
//    sentence as the label logic gives it.
describe("reversal grammar, enumerated", () => {
  const firstSentence = (md: string): string => {
    const split = splitFirstSentence(md);
    return visibleText(split ? split.first : md);
  };
  type Lead = { name: string; open: string; close: string; qualifies: boolean; whole?: boolean };
  const LEADS: Lead[] = [
    { name: "no strike", open: "", close: "Use the cache.", qualifies: false },
    { name: "strike .", open: "~~", close: "Use the cache.~~", qualifies: true },
    { name: "strike !", open: "~~", close: "Use the cache!~~", qualifies: true },
    { name: "strike ?", open: "~~", close: "Use the cache?~~", qualifies: true },
    { name: "strike …", open: "~~", close: "Use the cache…~~", qualifies: true },
    { name: "strike .»", open: "~~", close: "Use «the cache.»~~", qualifies: true },
    { name: "strike, 1 word", open: "~~", close: "Cache~~", qualifies: false },
    { name: "strike, 2+ words", open: "~~", close: "Use the cache~~", qualifies: false },
    { name: "whole-item strike", open: "~~", close: "Use the cache.", qualifies: false, whole: true },
    { name: "unclosed ~~", open: "~~", close: "Use the cache.", qualifies: false },
  ];
  const STEMS = ["snudd", "reversed", "superseded", "erstattet"];
  const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
  const FOLLOWERS: { text: string; stem: boolean }[] = [
    { text: "", stem: false },
    ...STEMS.flatMap((w) => [w, cap(w), w.toUpperCase()].map((t) => ({ text: ` ${t}`, stem: true }))),
    ...[" *Snudd*", " _Snudd_", " **Snudd**", " [Snudd](https://example.test/x)", " «Snudd»", ' "Reversed"', " “Reversed”", " (snudd)", " __Erstattet__"].map((text) => ({ text, stem: true })),
    { text: " Reversed because the load moved", stem: true },
    { text: " Kept as it was", stem: false },
    { text: " reversedly", stem: false },
    { text: " Snuddet", stem: false },
    { text: " Supersededness", stem: false },
    ...[" — snudd", " - Reversed", " – erstattet", ": Superseded"].map((text) => ({ text, stem: true })),
  ];
  const DIM = " Superseded by D9.";
  const REST = " Ny tekst her.";

  const cells: { item: string; reversed: boolean; by: string | null; label: string }[] = [];
  for (const lead of LEADS)
    for (const f of FOLLOWERS)
      for (const dim of [false, true]) {
        if (lead.whole) {
          // The whole item is one strike; dim's phrase sits inside it.
          const inner = `${lead.close}${f.text}${REST}${dim ? DIM : ""}`;
          cells.push({ item: `~~${inner}~~`, reversed: true, by: dim ? "D9" : null, label: firstSentence(inner) });
          continue;
        }
        const leadText = `${lead.open}${lead.close}`;
        const item = `${leadText}${f.text}${REST}${dim ? DIM : ""}`;
        const reversed = dim || (lead.qualifies && f.stem);
        const label = reversed && lead.qualifies ? firstSentence(leadText.slice(2, -2)) : firstSentence(item);
        cells.push({ item, reversed, by: dim ? "D9" : null, label });
      }

  test(`every cell reads by the rules (${LEADS.length} leads × ${FOLLOWERS.length} followers × 2 dim = ${LEADS.length * FOLLOWERS.length * 2} cells)`, () => {
    console.log(`reversal grammar cells: ${cells.length}`);
    const failed: string[] = [];
    for (const c of cells) {
      // A question closed by D1 keeps a non-reversed D1 in the chains.
      const chain = analyze(log("**O1** — Which? Closed 2026-10-01 (D1).", `**D1** — ${c.item}`)).chains.find((x) => x.decision === "D1");
      const got = { reversed: chain?.reversed !== null && chain !== undefined, by: chain?.reversed?.by ?? null, label: chain?.label };
      if (got.reversed !== c.reversed || got.by !== c.by || got.label !== c.label)
        failed.push(`${JSON.stringify(c.item)}: want ${JSON.stringify({ reversed: c.reversed, by: c.by, label: c.label })} got ${JSON.stringify(got)}`);
    }
    if (failed.length) console.log(`FAILED CELLS ${failed.length}/${cells.length}\n${failed.join("\n")}`);
    expect(failed).toEqual([]);
  });
});
