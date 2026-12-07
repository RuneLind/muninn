import { describe, expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import { analyzeDecisionChains, lineageLine, reversedItem, reversedRuling, type ChainAnalysis } from "./decision-chain.ts";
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

// D7 (mimir plan muninn-wiki-effort-line-and-page-chain): the new ruling of a
// reversed item, read after the reversal word. Synthetic text.
describe("reversedRuling", () => {
  test("skips the round clause and colon, takes the first sentence, never the struck lead or the next sentence", () => {
    const item = "~~Lampene skal ha blå skjerm.~~ Snudd i runde 6: Lampe L-1 skal ikke ha skjerm, bare pære. Står fast: Lampe L-2 beholder sin. Fag, 07.10 (runde 6).";
    expect(reversedRuling(item)).toBe("Lampe L-1 skal ikke ha skjerm, bare pære.");
  });

  test("stops at the who-and-when tail when the ruling is the item's last sentence", () => {
    expect(reversedRuling("~~Alt går via kø.~~ Snudd: Bare store jobber går via kø. Kari, 03.10.")).toBe("Bare store jobber går via kø.");
    expect(reversedRuling("~~Alt går via kø.~~ Snudd: Bare store jobber! Kari, 03.10 (runde 2).")).toBe("Bare store jobber!");
  });

  test("English words, a bold reversal word and «in round N og M»", () => {
    expect(reversedRuling("~~Use the queue.~~ **Reversed in round 2 and 3:** Only large jobs use the queue. Kept: the rest.")).toBe("Only large jobs use the queue.");
    expect(reversedRuling("~~Use the queue.~~ Superseded: Direct calls only.")).toBe("Direct calls only.");
  });

  test("null when the item is not reversed by a struck lead and a reversal word", () => {
    // A struck lead with no reversal word: reversalOf does not read it as reversed.
    expect(reversedRuling("~~Gammel regel.~~ Ny tekst uten ord. Ola, 01.09.")).toBeNull();
    expect(reversedRuling("Snudd i runde 6: ingen strek foran.")).toBeNull();
    expect(reversedRuling("~~Hele punktet er strøket.~~")).toBeNull();
    // A reversal word with nothing after it gives no ruling.
    expect(reversedRuling("~~Gammel regel.~~ Snudd.")).toBeNull();
  });
});

// Fix round 2 (PR #962): the plan's D7 rule. After the reversal word: the
// closer of an opener that sits right before the word (`**Snudd**`,
// `(Snudd)`, `«Snudd»`, once), an optional round clause matched exactly, one
// optional separator; then the first sentence as written, stopped at the date
// tail. Nothing else is skipped, and only a sentence opening «Står fast:» or
// «Kept:» (with the colon) is no ruling. Every expected value is a literal
// written by hand. Synthetic text.
describe("reversedItem: the enumerated reversal shapes", () => {
  const LEAD = "~~Lampene skal ha skjerm.~~";
  // The word with what may sit before it (every char REVERSAL_FOLLOWER_RE
  // admits) and the closer that pairs with an opener.
  const OPENERS: readonly (readonly [string, string])[] = [
    [" ", ""], [" — ", ""], [" – ", ""], [" - ", ""], [". ", ""], [", ", ""], [": ", ""], ["; ", ""], ["! ", ""], ["? ", ""],
    [" (", ")"], [" **", "**"], [" __", "__"], [" _", "_"], [" *", "*"], [" [", "]"], [" «", "»"], [' "', '"'], [" “", "”"], ["", ""],
  ];
  // A round clause the rule skips: exactly these shapes.
  const ROUNDS = [
    "", " i runde 6", " in round 2", " i runde 5 og 6", " in round 2 and 3", " in rounds 2 and 3", " i runde 4–6",
    " i fiksrunde 2", " in fix round 2", " in fix round 2 batch 1", " (runde 6)", " (round 2)", " (i runde 6)", ", i runde 6",
  ];
  const SEPS = [": ", ". ", " — ", " – ", " - ", "; ", ", ", " "];
  // The ruling-opening axis: each ruling as written, what follows it, and the
  // expected output (the first sentence as written, never shortened).
  const RULINGS: { text: string; next: string; want: string }[] = [
    { text: "Ingen skjerm.", next: " Står fast: Lampe L-2 beholder sin.", want: "Ingen skjerm." },
    { text: "Nei.", next: " Mer om det.", want: "Nei." },
    { text: "Se [[plans/a|A]].", next: " Mer.", want: "Se [[plans/a|A]]." },
    { text: "No queue.", next: " Kept: the rest.", want: "No queue." },
    { text: "Bruk **bare** pære, f.eks. L-1.", next: " Mer.", want: "Bruk **bare** pære, f.eks. L-1." },
    { text: "Grensen er 2.5 kW, se [regel 4.2](https://example.test/a.b) nå.", next: " Mer.", want: "Grensen er 2.5 kW, se [regel 4.2](https://example.test/a.b) nå." },
    { text: "Ingen skjerm", next: "", want: "Ingen skjerm" },
    // Emphasis and quotes that open the ruling are the ruling's own.
    { text: "**Ikke** skjerm.", next: " Står fast: L-2.", want: "**Ikke** skjerm." },
    { text: "__Ingen__ skjerm.", next: " Mer.", want: "__Ingen__ skjerm." },
    { text: "*Ingen* skjerm.", next: " Mer.", want: "*Ingen* skjerm." },
    { text: "_Kun_ store jobber går via kø!", next: "", want: "_Kun_ store jobber går via kø!" },
    { text: '"Ny" regel gjelder.', next: " Mer.", want: '"Ny" regel gjelder.' },
    { text: "«Ny» regel gjelder.", next: " Mer.", want: "«Ny» regel gjelder." },
    { text: "[[plans/a|A]] gjelder nå.", next: " Mer.", want: "[[plans/a|A]] gjelder nå." },
    // A clause with a colon, a date or a round that opens the ruling is the ruling's own.
    { text: "Med Jira: vi lager én oppgave per sak.", next: " Mer.", want: "Med Jira: vi lager én oppgave per sak." },
    { text: "under 18 år: ingen avgift.", next: " Mer.", want: "under 18 år: ingen avgift." },
    { text: "In prod: no queue.", next: " Kept: the rest.", want: "In prod: no queue." },
    { text: "12.10, ikke 01.10, er fristen.", next: " Mer.", want: "12.10, ikke 01.10, er fristen." },
    { text: "runde 3, ikke runde 2, avgjør.", next: " Mer.", want: "runde 3, ikke runde 2, avgjør." },
    // «Uendret», «Beholdt», «kept» with no colon open a ruling.
    { text: "Uendret pris, men ny kø.", next: " Mer.", want: "Uendret pris, men ny kø." },
    { text: "Beholdt navnet, ny kø.", next: " Mer.", want: "Beholdt navnet, ny kø." },
    { text: "kept the name but dropped the queue.", next: " Mer.", want: "kept the name but dropped the queue." },
    { text: "Står fast for L-1, ny for L-2.", next: " Mer.", want: "Står fast for L-1, ny for L-2." },
    // A number.
    { text: "2 sider: X gjelder.", next: " Mer.", want: "2 sider: X gjelder." },
  ];
  const TAILS = ["", " Fag, 07.10.", " Fag, 07.10 (runde 6)."];

  const cells: { item: string; want: string | null }[] = [];
  let n = 0;
  // Axis 1: the word and its surroundings, one ruling.
  for (const word of ["Snudd", "snudd", "Reversed", "reversed", "Superseded", "Erstattet", "SNUDD"])
    for (const [pre, close] of OPENERS)
      for (const sep of [": ", ". ", " — "])
        cells.push({ item: `${LEAD}${pre}${word}${close}${sep}Ingen skjerm. Står fast: L-2.`, want: "Ingen skjerm." });
  // Axis 2: opener × round × separator × ruling, a tail rotating through.
  for (const [pre, close] of OPENERS.filter(([p]) => p === " " || p.trim() !== "" && !/^[\s\-–—.,:;!?]+$/.test(p)))
    for (const word of pre === " " ? ["Snudd", "Reversed"] : ["Snudd"])
      for (const round of ROUNDS)
        for (const sep of SEPS) {
          // No separator reads only straight after the word.
          if (sep === " " && round !== "") continue;
          for (const r of RULINGS) {
            // A round then «, dd.mm» is no round clause: its own cells below.
            if (round && sep === ", " && /^\d/.test(r.text)) continue;
            // A sentence with no end mark can only close the item.
            const tail = /[.!?]$/.test(r.text) ? TAILS[n++ % TAILS.length]! : "";
            cells.push({ item: `${LEAD}${pre}${word}${close}${round}${sep}${r.text}${r.next}${tail}`, want: r.want });
          }
        }
  // Axis 3: the word inside emphasis that holds the round and colon too.
  for (const round of ROUNDS)
    for (const r of RULINGS)
      cells.push({ item: `${LEAD} **Snudd${round}:** ${r.text}${r.next}`, want: r.want });
  // Axis 3b: the emphasis or bracket closes after the round.
  for (const [pre, close] of OPENERS.filter(([, c]) => c !== ""))
    for (const round of ROUNDS)
      for (const sep of [": ", " — ", ". "])
        for (const r of RULINGS) cells.push({ item: `${LEAD}${pre}Snudd${round}${close}${sep}${r.text}${r.next}`, want: r.want });
  // Axis 4: no ruling text, only a tail or a kept sentence.
  for (const round of ROUNDS)
    for (const sep of [": ", ". ", " — ", ""])
      for (const after of ["", " …", " Fag, 07.10.", " Fag, 07.10 (runde 6).", " Står fast: L-2 beholder sin.", " Kept: the rest. Fag, 07.10.", " **Står fast:** L-2."]) {
        // A round run straight into the tail is no shape a page writes.
        if (sep === "" && round && after) continue;
        cells.push({ item: `${LEAD} Snudd${round}${sep}${after}`.trimEnd(), want: null });
      }

  test(`every cell gives the new ruling's first sentence (${cells.length} cells)`, () => {
    console.log(`reversal ruling cells: ${cells.length}`);
    const failed: string[] = [];
    for (const c of cells) {
      const got = reversedItem(c.item);
      if (got === null) failed.push(`${JSON.stringify(c.item)}: not read as reversed`);
      else if (got.ruling !== c.want) failed.push(`${JSON.stringify(c.item)}: want ${JSON.stringify(c.want)} got ${JSON.stringify(got.ruling)}`);
    }
    if (failed.length) console.log(`FAILED CELLS ${failed.length}/${cells.length}\n${failed.slice(0, 40).join("\n")}`);
    expect(failed).toEqual([]);
  });

  test("the reported shapes, one by one", () => {
    const ruling = (s: string) => reversedItem(s)?.ruling;
    expect(ruling("~~Lampene skal ha skjerm.~~ Snudd i runde 6: Ingen skjerm. Står fast: Lampe L-2 beholder sin. Fag, 07.10.")).toBe("Ingen skjerm.");
    expect(ruling("~~Alt går via kø.~~ Snudd: No queue. Kept: the rest.")).toBe("No queue.");
    expect(ruling("~~Gammel regel.~~ Snudd. Ny regel.")).toBe("Ny regel.");
    expect(ruling("~~Gammel regel.~~ Snudd — ny regel")).toBe("ny regel");
    expect(ruling("~~Gammel regel.~~ Snudd, i runde 6: X.")).toBe("X.");
    expect(ruling("~~Gammel regel.~~ Snudd i runde 6. X.")).toBe("X.");
    expect(ruling("~~Old rule.~~ Reversed in round 2; X.")).toBe("X.");
    expect(ruling("~~Gammel regel.~~ (Snudd): X.")).toBe("X.");
    expect(ruling("~~Gammel regel.~~ Snudd (runde 6): X.")).toBe("X.");
    expect(ruling("~~Gammel regel.~~ Erstattet i fiksrunde 2: Y")).toBe("Y");
    expect(ruling("~~Old rule.~~ Reversed in fix round 2 batch 1: Y.")).toBe("Y.");
    expect(ruling("~~Gammel regel.~~ Snudd — ny regel: alle må X.")).toBe("ny regel: alle må X.");
    // Defect 1: a char that begins the ruling is never stripped.
    expect(ruling("~~Gammel regel.~~ Snudd: **Ikke** X.")).toBe("**Ikke** X.");
    expect(ruling("~~Gammel regel.~~ Snudd: __Ingen__")).toBe("__Ingen__");
    expect(ruling('~~Gammel regel.~~ Snudd: "Ny" regel')).toBe('"Ny" regel');
    expect(ruling("~~Gammel regel.~~ Snudd: *Ingen* skjerm.")).toBe("*Ingen* skjerm.");
    // Defect 2: a qualifier that opens the ruling stays in it.
    expect(ruling("~~Gammel regel.~~ Snudd — Med Jira: vi lager én oppgave per sak.")).toBe("Med Jira: vi lager én oppgave per sak.");
    expect(ruling("~~Gammel regel.~~ Snudd — under 18 år: ingen avgift.")).toBe("under 18 år: ingen avgift.");
    expect(ruling("~~Old rule.~~ Reversed — In prod: no queue.")).toBe("In prod: no queue.");
    expect(ruling("~~Gammel regel.~~ Snudd — 2 sider: X gjelder.")).toBe("2 sider: X gjelder.");
    expect(ruling("~~Gammel regel.~~ Snudd. 12.10, ikke 01.10, er fristen.")).toBe("12.10, ikke 01.10, er fristen.");
    expect(ruling("~~Gammel regel.~~ Snudd — runde 3, ikke runde 2, avgjør.")).toBe("runde 3, ikke runde 2, avgjør.");
    // Defect 3: «Uendret», «Beholdt», «kept» with no colon open a ruling.
    expect(ruling("~~Gammel regel.~~ Snudd: Uendret pris, men ny kø.")).toBe("Uendret pris, men ny kø.");
    expect(ruling("~~Gammel regel.~~ Snudd: Beholdt navnet, ny kø.")).toBe("Beholdt navnet, ny kø.");
    expect(ruling("~~Old rule.~~ Reversed: kept the name but dropped the queue.")).toBe("kept the name but dropped the queue.");
  });

  // The accepted limit: only a round clause is skipped, so a free clause or a
  // date before the colon reads as part of the ruling.
  test("a free clause or a date after the word is not skipped", () => {
    const ruling = (s: string) => reversedItem(s)?.ruling;
    expect(ruling("~~Gammel regel.~~ Snudd etter plan-review runde 1: Y.")).toBe("etter plan-review runde 1: Y.");
    expect(ruling("~~Old rule.~~ Superseded by the class check (round 3): Y.")).toBe("by the class check (round 3): Y.");
    expect(ruling("~~Gammel regel.~~ Snudd av D5: Y.")).toBe("av D5: Y.");
    expect(ruling("~~Old rule.~~ Reversed after review: Y.")).toBe("after review: Y.");
    expect(ruling("~~Gammel regel.~~ Snudd 07.10: Y.")).toBe("07.10: Y.");
    expect(ruling("~~Gammel regel.~~ Snudd 2026-10-07: Y.")).toBe("2026-10-07: Y.");
    // A round clause followed by «, dd.mm» is not the round clause.
    expect(ruling("~~Gammel regel.~~ Snudd i runde 6, 07.10: ny regel gjelder.")).toBe("i runde 6, 07.10: ny regel gjelder.");
    expect(ruling("~~Gammel regel.~~ Snudd i runde 6, 12.10, ikke 01.10, er fristen. Mer.")).toBe("i runde 6, 12.10, ikke 01.10, er fristen.");
    expect(ruling("~~Gammel regel.~~ Snudd (runde 6), 12.10, ikke 01.10, er fristen.")).toBe("(runde 6), 12.10, ikke 01.10, er fristen.");
    // A round with no «i»/«in» outside brackets is the ruling's own.
    expect(ruling("~~Gammel regel.~~ Snudd runde 6: X.")).toBe("runde 6: X.");
    // A round clause runs into a separator, a closer or the end, or it is the ruling's own.
    expect(ruling("~~Gammel regel.~~ Snudd i runde 3 ble X avgjort.")).toBe("i runde 3 ble X avgjort.");
    // One separator only: a ruling that opens with a mark keeps it.
    expect(ruling("~~Gammel regel.~~ Snudd: .NET 8 er kravet.")).toBe(".NET 8 er kravet.");
    // «Uendret:» is no kept sentence; only «Står fast:» and «Kept:» are.
    expect(ruling("~~Gammel regel.~~ Snudd: Uendret: prisen står, køen går.")).toBe("Uendret: prisen står, køen går.");
    // A hyphen separates only with space on both sides.
    expect(ruling("~~Gammel regel.~~ Snudd -1 er grensen.")).toBe("-1 er grensen.");
    // A range is written with no space around its dash; a spaced dash is the separator.
    expect(ruling("~~Gammel regel.~~ Snudd i runde 6 – 12.10 er fristen.")).toBe("12.10 er fristen.");
  });

  test("only a tail: reversed with no ruling, and the tail is the item's who and when", () => {
    const r = reversedItem("~~Gammel regel.~~ Snudd: Ann, 03.04.");
    expect(r).toEqual({ ruling: null, when: expect.objectContaining({ who: "Ann", date: "03.04" }) });
    expect(reversedItem("~~Gammel regel.~~ Snudd i runde 2: Ola, 05.06 (runde 2).")?.when?.round).toBe("runde 2");
    // Not reversed (no struck lead, or no reversal word): null, as reversalOf reads it.
    expect(reversedItem("~~Gammel regel gjelder.~~ Ann, 03.04.")).toBeNull();
    expect(reversedItem("Snudd: ingen strek foran.")).toBeNull();
  });
});
