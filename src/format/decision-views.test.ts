import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import path from "node:path";
import { formatWebHtml } from "../web/web-format.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { parseBlocks } from "./markdown-ast.ts";
import { CHAIN_VIEW_MIN, STATE_LOOKS, STRIP_VIEW_MIN, answerFirstOrder, pageDecisionData, viewSlot } from "./decision-views.ts";
import { decisionViewsCss } from "./component-styles.ts";
import { DC_VIEW_CLASS, READER_ONLY_ATTR } from "./reader-lens.ts";
import { PEEK_SKIP, PEEK_STRIP_SELECTOR } from "../dashboard/views/components/wiki-ref-links.ts";

// A synthetic plan page in the real pages' shape: a NextMoves brief, a
// DecisionLog with three closed questions, and a five-row PR ledger.

const NEXT = ["<NextMoves>", "", '<Lane kind="you">', "", "1. Run it.", "", "</Lane>", "", "</NextMoves>", ""].join("\n");
const STATUS = ["<StatusRows>", "", "- **Status:** in flight.", "", "</StatusRows>", ""].join("\n");
const LOG = [
  "<DecisionLog>",
  "",
  "- **O1** — Which store? Closed 2026-10-01 (D1).",
  "- **O2** — Which shape? Closed 2026-10-02 (D2).",
  "- **O3** — Which key? Closed 2026-10-03 (D3).",
  "- **D1** — Use the flat file.",
  "- **D2** — ~~Rows per item.~~ Reversed, superseded by D3.",
  "- **D3** — One row per group.",
  "",
  "</DecisionLog>",
  "",
].join("\n");
const LEDGER = [
  "**PR ledger.**",
  "",
  "| PR | State | Decisions |",
  "|---|---|---|",
  "| 1 — store | merged [#11](https://example.test/pull/11) | D1 |",
  "| 2 — rows | dropped | D2 |",
  "| 3 — groups | open | D3 |",
  "| 4 — docs | planned | D3 |",
  "",
].join("\n");
const PAGE = ["# Plan", "", NEXT, "## Decisions", "", LOG, LEDGER].join("\n");

describe("formatWebHtml views gate", () => {
  test("views absent or false ⇒ no view HTML, byte-identical output", () => {
    const plain = formatWebHtml(PAGE, { reader: true });
    expect(plain).not.toContain(DC_VIEW_CLASS);
    expect(formatWebHtml(PAGE, { reader: true, views: false })).toBe(plain);
    expect(formatWebHtml(PAGE)).not.toContain(DC_VIEW_CLASS);
  });

  test("views: true ⇒ the question grid, the chain view and the strip, right after NextMoves, reader-only", () => {
    const html = formatWebHtml(PAGE, { reader: true, views: true });
    const chain = html.indexOf(`class="${DC_VIEW_CLASS} dc-chain" ${READER_ONLY_ATTR}`);
    const strip = html.indexOf(`class="${DC_VIEW_CLASS} dc-strip" ${READER_ONLY_ATTR}`);
    expect(chain).toBeGreaterThan(html.indexOf("Run it."));
    expect(strip).toBeGreaterThan(chain);
    expect(html.indexOf(">Decisions<")).toBeGreaterThan(strip);
    // The rest of the page renders exactly as without views.
    const without = formatWebHtml(PAGE, { reader: true });
    const grid = html.indexOf(`class="${DC_VIEW_CLASS} qg" ${READER_ONLY_ATTR}`);
    expect(grid).toBeGreaterThan(html.indexOf("Run it."));
    expect(chain).toBeGreaterThan(grid);
    const viewStart = html.lastIndexOf("<section", grid);
    const viewEnd = html.indexOf("</section>", strip) + "</section>".length;
    expect((html.slice(0, viewStart) + html.slice(viewEnd)).replace(/\n+/g, "\n")).toBe(without.replace(/\n+/g, "\n"));
  });

  test("newest chain first, the reversal struck with «Snudd» in Norwegian", () => {
    const html = formatWebHtml(PAGE, { reader: true, views: true, language: "no" });
    const rows = [...html.matchAll(/<div class="dc-row[^"]*">[\s\S]*?<summary>(D\d+)<\/summary>/g)].map((m) => m[1]);
    expect(rows).toEqual(["D3", "D2", "D1"]);
    expect(html).toContain('<details class="dc-node dc-d dc-struck" name="dc-chain"><summary>D2</summary><div class="dc-pop"><s>Rows per item.</s>');
    expect(html).toContain('<span class="dc-snudd">Snudd</span>');
    expect(html).toContain("Beslutningskjede");
  });

  test("a node's go-to link lands on the DecisionLog item's anchor", () => {
    const html = formatWebHtml(PAGE, { reader: true, views: true });
    for (const m of html.matchAll(/<a class="dc-go" href="#([^"]+)" data-dc-ref="([^"]+)">/g)) {
      expect(`${m[2]} → ${html.includes(`id="${m[1]}"`)}`).toBe(`${m[2]} → true`);
    }
  });

  test("the strip groups squares by the decision each row cites, with state classes", () => {
    const html = formatWebHtml(PAGE, { reader: true, views: true });
    const strip = html.slice(html.indexOf("dc-strip"));
    const phases = [...strip.matchAll(/<div class="dc-phase"><div class="dc-ph">[\s\S]*?>(D\d+)<\/a><\/div><div class="dc-prs">([\s\S]*?)<\/div><\/div>/g)].map(
      (m) => `${m[1]}: ${[...m[2]!.matchAll(/dc-s-([a-z-]+)"[^>]*>(\d+)</g)].map((x) => `${x[2]}=${x[1]}`).join(" ")}`,
    );
    expect(phases).toEqual(["D1: 1=merged", "D2: 2=dropped", "D3: 3=open 4=planned"]);
  });

  test("O2 floors: fewer than 3 chains or 4 strip rows ⇒ that view is absent", () => {
    expect(CHAIN_VIEW_MIN).toBe(3);
    expect(STRIP_VIEW_MIN).toBe(4);
    const twoChains = PAGE.replace("- **O3** — Which key? Closed 2026-10-03 (D3).\n", "").replace("| 3 — groups | open | D3 |\n| 4 — docs | planned | D3 |\n", "");
    const html = formatWebHtml(twoChains, { reader: true, views: true });
    expect(html).not.toContain(DC_VIEW_CLASS);
  });

  test("a ledger with no state column draws no strip", () => {
    const html = formatWebHtml(PAGE.replace("| PR | State | Decisions |", "| PR | Result | Decisions |"), { reader: true, views: true });
    expect(html).toContain("dc-chain");
    expect(html).not.toContain("dc-strip");
  });

  test("placement: after StatusRows with no NextMoves; nowhere with neither", () => {
    const withStatus = formatWebHtml(PAGE.replace(NEXT, STATUS), { reader: true, views: true });
    expect(withStatus.indexOf("dc-chain")).toBeGreaterThan(withStatus.indexOf("in flight."));
    expect(formatWebHtml(PAGE.replace(NEXT, ""), { reader: true, views: true })).not.toContain(DC_VIEW_CLASS);
    expect(viewSlot(parseBlocks(PAGE.replace(NEXT, "")))).toBe(-1);
  });
});

describe("renderWikiHtml passes views through", () => {
  const resolve = () => undefined;
  test("only with views: true", () => {
    expect(renderWikiHtml(PAGE, resolve)).not.toContain(DC_VIEW_CLASS);
    expect(renderWikiHtml(PAGE, resolve, { views: true })).toContain(DC_VIEW_CLASS);
  });

  test("the glance slate draws only when the caller says the plan is proposed", () => {
    const glance = ["### At a glance", "", "| PR | What |", "|---|---|", "| 1 | a |", "| 2 | b |", "| 3 | c |", "| 4 | d |", ""].join("\n");
    const page = (status: string) => ["---", `plan_status: ${status}`, "---", "# Plan", "", NEXT, glance].join("\n");
    expect(renderWikiHtml(page("proposed"), resolve, { views: true, proposedPlan: true })).toContain("dc-strip");
    expect(renderWikiHtml(page("shipped"), resolve, { views: true })).not.toContain(DC_VIEW_CLASS);
    // F12: the route reads `plan_status` off the index (comment-stripped); the
    // renderer no longer re-reads the frontmatter for it.
    expect(renderWikiHtml(page("shipped"), resolve, { views: true, proposedPlan: true })).toContain("dc-strip");
    expect(renderWikiHtml(page("proposed"), resolve, { views: true })).not.toContain(DC_VIEW_CLASS);
  });
});

// Fix round 1, batch 4 (F10): with no `decisionText`, the views read each
// wikilink sentinel as its `wikiLinkTexts` text, so an edge inside a label counts.
describe("F10: the views read a sentinel as its link text", () => {
  test("a PR named inside a link label is an edge", () => {
    const log = LOG.replace("- **D1** — Use the flat file.", "- **D1** — Use the \x00WIKIPAGELINK0\x00 shape.");
    const html = formatWebHtml(["# Plan", "", NEXT, log].join("\n"), { reader: true, views: true, wikiLinkTexts: ["PR 7 plan"] });
    expect([...html.matchAll(/<span class="dc-out [^"]*"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1])).toEqual(["PR 7"]);
  });
});

// Fix round 1, batch 4 (F11). Synthetic rows only.
describe("F11: tooltips and accessible names are plain text and carry the state", () => {
  const ledger = [
    "**PR ledger.**",
    "",
    "| PR | State | Decisions |",
    "|---|---|---|",
    "| 1 — A — api [#11](https://example.test/pull/11) | merged | D1 |",
    "| 2 — **rows** and `code` | dropped | D2 |",
    "| 3 — [[plans/foo|the store]] | open | D3 |",
    "| 4 — _docs_ | planned | D3 |",
    "",
  ].join("\n");
  const html = renderWikiHtml(["# Plan", "", NEXT, LOG, ledger].join("\n"), () => undefined, { views: true });

  test("a strip square's title and aria-label read links as their text and drop markers", () => {
    const squares = [...html.matchAll(/<span class="dc-pr [^"]*" role="img" title="([^"]*)" aria-label="([^"]*)">/g)];
    expect(squares.map((m) => m[1])).toEqual([
      "PR 1 · merged · A — api #11",
      "PR 2 · dropped · rows and code",
      "PR 3 · open · the store",
      "PR 4 · planned · docs",
    ]);
    expect(squares.map((m) => m[2])).toEqual(squares.map((m) => m[1]));
  });

  test("a chain output names its state in its accessible name, not by colour alone", () => {
    const outs = [...html.matchAll(/<span class="dc-out [^"]*"([^>]*)>([^<]*)<\/span>/g)].map((m) => `${m[2]}|${m[1]!.match(/aria-label="([^"]*)"/)?.[1]}|${/role="img"/.test(m[1]!)}`);
    expect(outs).toEqual(["PR 3|PR 3 · open|true", "PR 4|PR 4 · planned|true", "PR 2|PR 2 · dropped|true", "PR 1|PR 1 · merged|true"]);
  });
});

describe("the chat path never asks for views", () => {
  test("no formatWebHtml call under src/chat passes a views option", async () => {
    const root = path.join(import.meta.dir, "..", "chat");
    const offenders: string[] = [];
    for await (const rel of new Glob("**/*.ts").scan(root)) {
      if (rel.endsWith(".test.ts")) continue;
      const src = await Bun.file(path.join(root, rel)).text();
      if (/formatWebHtml\([^)]*views/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});

describe("peeks never show a view", () => {
  test("a peek copy strips the view class and skips a view sibling", () => {
    expect(PEEK_STRIP_SELECTOR.split(", ")).toContain(`.${DC_VIEW_CLASS}`);
    expect(PEEK_SKIP.split(", ")).toContain(`.${DC_VIEW_CLASS}`);
    const html = formatWebHtml(PAGE, { reader: true, views: true });
    for (const m of html.matchAll(/<section class="([^"]*)" data-reader-only/g)) expect(m[1]!.split(" ")).toContain(DC_VIEW_CLASS);
  });
});

// Fix round 1, batch 2. Synthetic rows only.
/** The strip's groups as `head: pr=state …`; a linked head is `→D8`. */
function stripGroups(html: string): string[] {
  const strip = html.slice(html.indexOf("dc-strip"));
  return [...strip.matchAll(/<div class="dc-phase"><div class="dc-ph">([\s\S]*?)<\/div><div class="dc-prs">([\s\S]*?)<\/div><\/div>/g)].map((m) => {
    const head = m[1]!.startsWith("<a") ? `→${m[1]!.replace(/<[^>]+>/g, "")}` : m[1]!;
    return `${head}: ${[...m[2]!.matchAll(/dc-s-([a-z-]+)"[^>]*>(\d+)</g)].map((x) => `${x[2]}=${x[1]}`).join(" ")}`;
  });
}

describe("F5: the strip draws a PR repeated across ledgers once, the first row winning", () => {
  test("ledgers {1,2,3,4} and {1,2} draw four squares", () => {
    const second = ["**PR ledger (old).**", "", "| PR | State | Decisions |", "|---|---|---|", "| 1 — store | dropped | D1 |", "| 2 — rows | merged [#12](https://example.test/pull/12) | D2 |", ""].join("\n");
    const page = PAGE + second;
    const html = formatWebHtml(page, { reader: true, views: true });
    expect(stripGroups(html)).toEqual(["→D1: 1=merged", "→D2: 2=dropped", "→D3: 3=open 4=planned"]);
  });
});

describe("F6: the strip groups as the chain does; an absent decision is plain text", () => {
  const log = [
    "<DecisionLog>",
    "",
    "- **D8** — Ship the reader first in PR 7.",
    "- **D10** — Then the writer in PR 9.",
    "",
    "</DecisionLog>",
    "",
  ].join("\n");
  const ledger = (rows: string[]) => ["**PR ledger.**", "", "| PR | State |", "|---|---|", ...rows, ""].join("\n");
  const rows = ["| 7 — reader | merged |", "| 9 — writer | open |", "| 11 — docs | planned |", "| 12 — tidy | planned |"];

  test("a row citing no decision sits under the decision whose prose names its PR", () => {
    const html = formatWebHtml(["# Plan", "", NEXT, log, ledger(rows)].join("\n"), { reader: true, views: true });
    expect(stripGroups(html)).toEqual(["→D8: 7=merged", "→D10: 9=open", "No decision: 11=planned 12=planned"]);
  });

  test("a row citing a decision the log lacks gets its id as plain text, no link", () => {
    const withD99 = rows.map((r) => (r.startsWith("| 11") ? "| 11 — docs | planned — per D99 |" : r));
    const html = formatWebHtml(["# Plan", "", NEXT, log, ledger(withD99)].join("\n"), { reader: true, views: true });
    expect(stripGroups(html)).toContain("D99: 11=planned");
    expect(html).not.toContain('data-dc-ref="D99"');
    // Every go-to link in the views lands on an anchor the page has.
    for (const m of html.matchAll(/<a class="dc-go" href="#([^"]+)" data-dc-ref="([^"]+)">/g)) {
      expect(`${m[2]} → ${html.includes(`id="${m[1]}"`)}`).toBe(`${m[2]} → true`);
    }
  });
});

// Fix round 1, batch 5 (F13–F15). Synthetic rows only; the layout itself is
// measured in a browser by e2e/wiki-decision-views.spec.ts.
describe("F13/F14: chain rows sit on one shared grid and read as a unit when narrow", () => {
  const css = decisionViewsCss(".s");
  /** The declarations of the first rule whose selector is exactly `sel`. */
  const rule = (sel: string, from = css) => from.match(new RegExp(`\\${sel.replace(/ /g, "\\s+")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  test("a row leaves out the cells it has nothing for: no empty question cell or arrow", () => {
    const log = ["<DecisionLog>", "", "- **O1** — Which? Closed 2026-10-01 (D1).", "- **D1** — One in PR 3.", "- **D2** — ~~Two.~~ Reversed.", "- **D3** — Ship the reader in PR 7.", "", "</DecisionLog>", ""].join("\n");
    const html = formatWebHtml(["# Plan", "", NEXT, "## Decisions", "", log].join("\n"), { reader: true, views: true });
    expect(html.match(/<div class="dc-row[ "]/g)?.length).toBe(3);
    expect(html).not.toMatch(/<span class="dc-arrow[^"]*" aria-hidden="true"><\/span>/);
    expect(html).not.toContain('<span class="dc-qs"></span>');
    expect(html).not.toContain('<span class="dc-outs"></span>');
    // D3: no question ⇒ the row opens on its decision; D2: neither questions
    // nor outputs ⇒ the decision cell alone.
    expect(html).toContain('<div class="dc-row"><span class="dc-dec"><details class="dc-node dc-d" name="dc-chain"><summary>D3</summary>');
    expect(html).toMatch(/<div class="dc-row dc-reversed"><span class="dc-dec">[\s\S]*?<span class="dc-snudd">Reversed<\/span><\/span><\/div>/);
  });

  // D10 (mimir plans/muninn-wiki-effort-line-and-page-chain): the chains wrap
  // into a grid of tiles instead of one chain per line; measured at 1440 and
  // 760 px in e2e/wiki-decision-views.spec.ts.
  test("each chain is a bordered tile, and the tiles wrap into a grid", () => {
    expect(rule(".s .dc-rows")).toMatch(/display:\s*grid/);
    expect(rule(".s .dc-rows")).toMatch(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(min\(15rem,\s*100%\),\s*1fr\)\)/);
    expect(rule(".s .dc-row")).toMatch(/display:\s*flex/);
    expect(rule(".s .dc-row")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(".s .dc-row")).toMatch(/border:\s*1px solid var\(--border-secondary\)/);
    expect(css).toMatch(/\.s \.dc-qs, \.s \.dc-dec, \.s \.dc-outs \{ display: contents; \}/);
    // No cell is pinned to a column any more.
    expect([".s .dc-qs", ".s .dc-a-q", ".s .dc-dec", ".s .dc-a-out", ".s .dc-outs"].some((s) => /grid-column/.test(rule(s)))).toBe(false);
  });

  test("the popover sits in a band its own row reserves, so it covers no other row", () => {
    expect(rule(".s .dc-pop")).toMatch(/position:\s*absolute/);
    expect(rule(".s .dc-pop")).toMatch(/bottom:\s*0\.3rem/);
    expect(rule(".s .dc-pop")).toMatch(/(?<![-\w])height:\s*var\(--dc-pop-h\)/);
    // A long label scrolls inside the band rather than spilling over the next row.
    expect(rule(".s .dc-pop")).toMatch(/overflow-y:\s*auto/);
    expect(rule(".s .dc-row")).toMatch(/position:\s*relative/);
    expect(rule(".s .dc-node")).not.toMatch(/position:/);
    expect(css).toMatch(/\.s \.dc-row:has\(\.dc-node\[open\]\)\s*\{[^}]*padding-bottom:\s*calc\(var\(--dc-pop-h\)/);
  });

  test("one node opens at a time: every node shares one exclusive details name", () => {
    const html = formatWebHtml(PAGE, { reader: true, views: true });
    const names = [...html.matchAll(/<details class="dc-node[^"]*"([^>]*)>/g)].map((m) => m[1]!.match(/name="([^"]*)"/)?.[1]);
    expect(names.length).toBeGreaterThan(3);
    expect(new Set(names)).toEqual(new Set(["dc-chain"]));
  });

  test("one long chain moves no other tile: tracks are equal and a tile may shrink", () => {
    expect(rule(".s .dc-rows")).toMatch(/1fr\)\)/);
    expect(rule(".s .dc-row")).toMatch(/min-width:\s*0/);
  });

  test("the narrow form reads the view's width, not the viewport's, and keeps the arrows", () => {
    expect(css).not.toContain("@media");
    expect(rule(".s .dc-view")).toMatch(/container:\s*dc-view\s*\/\s*inline-size/);
    const narrow = css.slice(css.indexOf("@container dc-view (max-width: 30rem)"));
    expect(narrow.length).toBeLessThan(css.length);
    expect(css).not.toMatch(/dc-arrow[^{]*\{[^}]*display:\s*none/);
  });
});

describe("F15: the strip legend lists each look once", () => {
  const css = decisionViewsCss(".s");

  test("the CSS draws exactly the STATE_LOOKS groups alike", () => {
    const stateRules = [...css.matchAll(/((?:\.s \.dc-s-[a-z-]+(?:, )?)+)\s*\{/g)].map((m) => [...m[1]!.matchAll(/dc-s-([a-z-]+)/g)].map((x) => x[1]).sort().join(","));
    expect(stateRules.sort()).toEqual(STATE_LOOKS.map((l) => [...l].sort().join(",")).sort());
  });

  test("look-alike states share one entry; only present states are named", () => {
    const ledger = ["**PR ledger.**", "", "| PR | State | Decisions |", "|---|---|---|", "| 1 — a | merged | D1 |", "| 2 — b | closed | D2 |", "| 3 — c | dropped | D2 |", "| 4 — d | planned | D3 |", "| 5 — e | optional | D3 |", "| 6 — f | open | D3 |", ""].join("\n");
    const html = formatWebHtml(["# Plan", "", NEXT, LOG, ledger].join("\n"), { reader: true, views: true });
    const keys = [...html.matchAll(/<span class="dc-key"><span class="dc-sw dc-s-([a-z-]+)" aria-hidden="true"><\/span>([^<]*)<\/span>/g)].map((m) => `${m[1]}=${m[2]}`);
    expect(keys).toEqual(["merged=merged", "closed=closed / dropped", "planned=planned / optional", "open=open"]);
  });

  test("a state repeated across rows is named once", () => {
    const ledger = ["**PR ledger.**", "", "| PR | State | Decisions |", "|---|---|---|", "| 1 — a | open | D1 |", "| 2 — b | open | D2 |", "| 3 — c | measurement | D2 |", "| 4 — d | open | D3 |", "| 5 — e | measurement | D3 |", ""].join("\n");
    const html = formatWebHtml(["# Plan", "", NEXT, LOG, ledger].join("\n"), { reader: true, views: true });
    const keys = [...html.matchAll(/<span class="dc-key"><span class="dc-sw dc-s-([a-z-]+)" aria-hidden="true"><\/span>([^<]*)<\/span>/g)].map((m) => `${m[1]}=${m[2]}`);
    expect(keys).toEqual(["open=open / measurement"]);
  });

  test("the swatch's base border comes before the state rules, so a state's look wins", () => {
    const sw = css.indexOf(".s .dc-sw {");
    expect(sw).toBeGreaterThan(-1);
    expect(sw).toBeLessThan(css.indexOf(".s .dc-s-"));
  });
});

// Fix round 2, batch 3 (M1, M2). Synthetic rows only.
describe("M1/M2: the strip's group is a decision the chain view shows the PR under", () => {
  // D3 and D4 both name PR 5 in prose; D2, the oldest, names it too but is reversed.
  const log = [
    "<DecisionLog>",
    "",
    "- **D2** — ~~Hold PR 5 back.~~ Reversed, superseded by D3.",
    "- **D3** — Build the reader in PR 5.",
    "- **D4** — Ship the reader with PR 5.",
    "",
    "</DecisionLog>",
    "",
  ].join("\n");
  const ledger = (rows: string[]) => ["**PR ledger.**", "", "| PR | State | Decisions |", "|---|---|---|", ...rows, ""].join("\n");
  const rest = ["| 7 — a | open | D3 |", "| 8 — b | planned | D4 |", "| 9 — c | planned | |"];

  test("a row citing no decision sits under the oldest unreversed decision naming its PR", () => {
    const html = formatWebHtml(["# Plan", "", NEXT, log, ledger(["| 5 — reader | merged | |", ...rest])].join("\n"), { reader: true, views: true });
    expect(stripGroups(html)).toEqual(["→D3: 5=merged 7=open", "→D4: 8=planned", "No decision: 9=planned"]);
  });

  test("a row citing an absent decision first sits under the first cited decision the log has", () => {
    const html = formatWebHtml(["# Plan", "", NEXT, log, ledger(["| 5 — reader | merged | D99, D3 |", ...rest])].join("\n"), { reader: true, views: true });
    expect(stripGroups(html)).toEqual(["→D3: 5=merged 7=open", "→D4: 8=planned", "No decision: 9=planned"]);
    expect(html).not.toContain('data-dc-ref="D99"');
  });
});

// Cleanup batch: the row's own cited decision outranks the oldest chain naming its PR.
describe("the strip prefers the row's cited decision over an older chain naming its PR", () => {
  // A second, older ledger has PR 5 citing D1, so D1's chain names PR 5 too
  // (a ledger row citing a decision suppresses the prose edge).
  const log = ["<DecisionLog>", "", "- **D1** — Build the reader.", "- **D4** — Ship the reader.", "", "</DecisionLog>", ""].join("\n");
  const ledger = (title: string, rows: string[]) => [`**${title}.**`, "", "| PR | State | Decisions |", "|---|---|---|", ...rows, ""].join("\n");

  test("a row citing D4 groups under D4, not the older unreversed D1", () => {
    const current = ledger("PR ledger", ["| 5 — reader | merged | D4 |", "| 7 — a | open | D1 |", "| 8 — b | planned | D1 |", "| 9 — c | planned | |"]);
    const old = ledger("PR ledger (old)", ["| 5 — reader | dropped | D1 |", "| 6 — x | dropped | D1 |"]);
    const page = ["# Plan", "", NEXT, log, current, old].join("\n");
    // Precondition: the older D1 is unreversed and its chain names PR 5.
    const d1 = pageDecisionData(parseBlocks(page)).analysis.chains.find((c) => c.decision === "D1");
    expect(d1?.reversed).toBeNull();
    expect(d1?.outputs.map((o) => o.number)).toContain(5);
    const html = formatWebHtml(page, { reader: true, views: true });
    expect(stripGroups(html)).toEqual(["→D4: 5=merged", "→D1: 7=open 8=planned 6=dropped", "No decision: 9=planned"]);
  });
});

describe("D23: answerFirstOrder's candidate and the views' mapped slot", () => {
  const TLDR = ["<Tldr>", "", "Short version.", "", "</Tldr>"].join("\n");
  const block = (word: string) => ["<NextMoves>", "", '<Lane kind="you">', "", `1. ${word} step.`, "", "</Lane>", "", "</NextMoves>"].join("\n");
  const order = (md: string, ...marks: string[]) => {
    const html = formatWebHtml(md, { reader: true, views: true });
    return marks.map((m) => html.indexOf(m));
  };

  test("a block on the line right after the box is the candidate: nothing moves, and a later block stays below it", () => {
    const md = [TLDR, block("FIRST"), "", block("SECOND"), "", "Prose after."].join("\n");
    expect(answerFirstOrder(parseBlocks(md))).toBeNull();
    const at = order(md, "FIRST step.", "SECOND step.");
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[1]).toBeGreaterThan(at[0]!);
  });

  test("a block that is already the first content after the box, past blank lines or comments, does not move", () => {
    expect(answerFirstOrder(parseBlocks([TLDR, "", block("FIRST"), "", block("SECOND")].join("\n")))).toBeNull();
    expect(answerFirstOrder(parseBlocks([TLDR, "", "<!-- a note -->", "", block("FIRST"), "", "Prose."].join("\n")))).toBeNull();
    // Content between the box and the block: it moves.
    const moved = answerFirstOrder(parseBlocks([TLDR, "", "Prose first.", "", block("FIRST")].join("\n")));
    expect(moved).not.toBeNull();
  });

  // The views read their slot on the authored order: after the blocks written
  // above the moved block (here the status rows), not after the moved block.
  test("the decision chain and the PR strip land where the block was written, not under the moved block", () => {
    const md = [TLDR, "", "Intro prose.", "", STATUS, NEXT, "After prose.", "", "## Decisions", "", LOG, LEDGER].join("\n");
    const at = order(md, 'class="tldr', "Run it.", "Intro prose.", "in flight.", "dc-chain", "dc-strip", "After prose.");
    expect(at.every((x) => x >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });

  test("with a lane-less block above the moved one, the views still follow the page's first block as written", () => {
    const empty = ["<NextMoves>", "", "Only an intro line.", "", "</NextMoves>", ""].join("\n");
    const md = [TLDR, "", empty, STATUS, NEXT, "After prose.", "", "## Decisions", "", LOG, LEDGER].join("\n");
    const at = order(md, "Run it.", "Only an intro line.", "dc-chain", "in flight.", "After prose.");
    expect(at.every((x) => x >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });
});

// D7 (mimir plan muninn-wiki-effort-line-and-page-chain): «Hva som er bestemt».
describe("«Hva som er bestemt»: the newest decisions in force as sentences", () => {
  const logOf = (...lists: string[][]) =>
    ["<DecisionLog>", "", ...lists.flatMap((l, i) => [...(i ? ["Mellomtekst.", ""] : []), ...l.map((x) => `- ${x}`), ""]), "</DecisionLog>", ""].join("\n");
  const page = (...logs: string[]) => ["# Plan", "", STATUS, ...logs].join("\n");
  const render = (md: string, language: "no" | "en" = "no") => formatWebHtml(md, { reader: true, views: true, language });
  const view = (html: string) => {
    const at = html.indexOf('class="dc-view dw-view"');
    if (at < 0) return null;
    const section = html.slice(at, html.indexOf("</section>", at));
    const rows = (part: string) =>
      [...part.matchAll(/<div class="dw-row" role="listitem">([\s\S]*?)<\/div>/g)].map((m) => ({
        id: /data-dc-ref="([^"]*)"/.exec(m[1]!)?.[1],
        text: /<span class="dw-text">([\s\S]*?)<\/span>(?:<span class="dw-when">|$)/.exec(m[1]!)?.[1]!.replace(/<[^>]+>/g, ""),
        when: /<span class="dw-when">([^<]*)<\/span>/.exec(m[1]!)?.[1] ?? null,
      }));
    const more = section.indexOf("<details");
    return {
      shown: rows(more < 0 ? section : section.slice(0, more)),
      folded: more < 0 ? [] : rows(section.slice(more)),
      summary: /<summary>([^<]*)<\/summary>/.exec(section)?.[1] ?? null,
      title: /<div class="dc-title">([^<]*)<\/div>/.exec(section)?.[1],
    };
  };
  const d = (n: number, who = "") => `**D${n}** — Valg nummer ${n} er tatt. Mer om valg ${n}.${who ? ` ${who}, 0${n}.10.` : ""}`;

  test("five rows newest first, the rest behind «Vis alle N gjeldende beslutninger», N counting the live rows", () => {
    const v = view(render(page(logOf([1, 2, 3, 4, 5, 6, 7].map((n) => d(n, "Ola"))))))!;
    expect(v.title).toBe("Hva som er bestemt");
    expect(v.shown.map((r) => r.id)).toEqual(["D7", "D6", "D5", "D4", "D3"]);
    expect(v.folded.map((r) => r.id)).toEqual(["D2", "D1"]);
    expect(v.summary).toBe("Vis alle 7 gjeldende beslutninger");
    expect(v.shown[0]).toEqual({ id: "D7", text: "Valg nummer 7 er tatt.", when: "Ola, 07.10" });
    // English words on an `en` wiki.
    const en = view(render(page(logOf([1, 2, 3, 4, 5, 6].map((n) => d(n)))), "en"))!;
    expect(en.title).toBe("What was decided");
    expect(en.summary).toBe("Show all 6 in force");
  });

  test("five or fewer: no <details>", () => {
    const v = view(render(page(logOf([1, 2, 3, 4, 5].map((n) => d(n))))))!;
    expect(v.shown).toHaveLength(5);
    expect(v.summary).toBeNull();
  });

  test("the order is authored order reversed over every list and every log joined", () => {
    const html = render(page(logOf([d(1), "**S1** — Et spørsmål?", d(2)], [d(3), d(4)]), "Tekst.\n", logOf([d(5), d(6)])));
    expect(view(html)!.shown.map((r) => r.id)).toEqual(["D6", "D5", "D4", "D3", "D2"]);
    expect(view(html)!.folded.map((r) => r.id)).toEqual(["D1"]);
  });

  test("a dimmed item is left out: a whole strike, a struck id, a superseded one", () => {
    const html = render(page(logOf([d(1), "~~**D2** — Strøket id.~~", "~~**D3**~~ — Strøket id alene.", "**D4** — Gammelt, superseded by D5.", d(5), d(6)])));
    expect(view(html)!.shown.map((r) => r.id)).toEqual(["D6", "D5", "D1"]);
  });

  // D13 (amends D7): a reversed item (a struck first sentence, then a reversal
  // word: the chain's own rule) is no decision in force and is left out.
  const REVERSED = [
    "~~Lampene skal ha blå skjerm.~~ Snudd i runde 6: Lampe L-1 skal ikke ha skjerm. Fag, 07.10 (runde 6).",
    "~~Use the queue.~~ Reversed: Only large jobs use the queue. Ann, 03.04.",
    "~~Use the queue.~~ Superseded by a direct call.",
    "~~Alt går via kø.~~ erstattet av direkte kall.",
    "~~Alt går via kø.~~ **Snudd:** Bare store jobber.",
    "~~Gammel regel.~~ Snudd.",
  ];
  test("a reversed item is left out, in every reversal shape", () => {
    const items = REVERSED.map((r, i) => `**D${i + 4}** — ${r}`);
    const v = view(render(page(logOf([d(1), d(2), d(3), ...items]))))!;
    expect(v.shown.map((r) => r.id)).toEqual(["D3", "D2", "D1"]);
    expect(v.folded).toEqual([]);
    expect(v.summary).toBeNull();
    // English wiki: the same rows.
    expect(view(render(page(logOf([d(1), d(2), d(3), ...items])), "en"))!.shown.map((r) => r.id)).toEqual(["D3", "D2", "D1"]);
  });

  test("«Vis alle N» and the threshold count only the rows left", () => {
    const items = REVERSED.slice(0, 2).map((r, i) => `**D${i + 7}** — ${r}`);
    const v = view(render(page(logOf([...[1, 2, 3, 4, 5, 6].map((n) => d(n)), ...items]))))!;
    expect(v.shown.map((r) => r.id)).toEqual(["D6", "D5", "D4", "D3", "D2"]);
    expect(v.folded.map((r) => r.id)).toEqual(["D1"]);
    expect(v.summary).toBe("Vis alle 6 gjeldende beslutninger");
    // Two in force and a reversed third: under the threshold, no view.
    expect(view(render(page(logOf([d(1), d(2), `**D3** — ${REVERSED[0]}`]))))).toBeNull();
  });

  const TIMING_BOUND = 500;
  test("a 50k-`*` run after a struck lead reads in linear time", () => {
    const html = page(logOf([d(1), d(2), d(3), `**D4** — ~~Old rule.~~ ${"*".repeat(50000)}`]));
    const t = performance.now();
    view(render(html));
    // Measured on the dev laptop: 10.3 s with the lazy opener-capturing
    // follower, ~50 ms with main's greedy one.
    expect(performance.now() - t).toBeLessThan(TIMING_BOUND);
  });

  test("a struck lead with no reversal word is not reversed (reversalOf's rule): the row reads the first sentence after the lead", () => {
    const v = view(render(page(logOf([d(1), d(2), "**D3** — ~~Gammel regel gjelder.~~ Ny regel gjelder nå. Mer tekst. Kari, 03.10."]))))!;
    expect(v.shown[0]).toEqual({ id: "D3", text: "Ny regel gjelder nå.", when: "Kari, 03.10" });
  });

  test("a struck lead with no reversal word and only a tail: the struck sentence, unstruck, and the tail as who and when", () => {
    const html = render(page(logOf([d(1), d(2), "**D3** — ~~Gammel regel gjelder.~~ Ann, 03.04."])));
    const v = view(html)!;
    expect(v.shown[0]).toEqual({ id: "D3", text: "Gammel regel gjelder.", when: "Ann, 03.04" });
    const at = html.indexOf("dw-view");
    expect(html.slice(at, html.indexOf("</section>", at))).not.toMatch(/<(?:s|del)>/);
  });

  test("the first LIVE item per id counts: a dimmed D1 then a restated live D1 keeps D1", () => {
    const v = view(render(page(logOf(["~~**D1** — Gammel D1.~~", "**D1** — Ny D1 gjelder.", d(2), d(3)]))))!;
    expect(v.shown.map((r) => r.id)).toEqual(["D3", "D2", "D1"]);
    expect(v.shown[2]!.text).toBe("Ny D1 gjelder.");
  });

  // Class check (muninn #962 round 3): every sequence of 1–3 items for one id,
  // each item dimmed, reversed, live or a struck lead with no reversal word
  // (in force), against an oracle written apart from `decidedRows`: the id's
  // row is its first item that is neither dimmed nor reversed, else no row.
  type Kind = "dim" | "rev" | "live" | "lead";
  type Row = { id: string; text: string; when: string | null };
  type Slot = { md: string; row: Row | null; d9: boolean };
  const KINDS: Kind[] = ["dim", "rev", "live", "lead"];
  const seqs: Kind[][] = [];
  const grow = (s: Kind[]) => {
    if (s.length) seqs.push(s);
    if (s.length < 3) for (const k of KINDS) grow([...s, k]);
  };
  grow([]);
  const d9 = (k: Kind, j: number): Slot => ({
    d9: true,
    md: {
      dim: `~~**D9** — Strøket nummer ${j}.~~`,
      rev: `**D9** — ~~Gammel nummer ${j}.~~ Snudd: Ny nummer ${j}.`,
      live: `**D9** — Gjeldende nummer ${j}.`,
      lead: `**D9** — ~~Eldre nummer ${j}.~~ Ann, 0${j}.04.`,
    }[k],
    row: k === "live" ? { id: "D9", text: `Gjeldende nummer ${j}.`, when: null } : k === "lead" ? { id: "D9", text: `Eldre nummer ${j}.`, when: `Ann, 0${j}.04` } : null,
  });
  const other = (n: number): Slot => ({ d9: false, md: d(n), row: { id: `D${n}`, text: `Valg nummer ${n} er tatt.`, when: null } });
  // Authored order: keep every other id's row and D9's first in-force slot, then reverse.
  const oracle = (slots: Slot[]): Row[] => {
    const rows: Row[] = [];
    let keptD9 = false;
    for (const s of slots) {
      if (!s.row) continue;
      if (s.d9) {
        if (keptD9) continue;
        keptD9 = true;
      }
      rows.push(s.row);
    }
    return rows.reverse();
  };
  test("the state space: one id's 1–3 items of every kind, in one log, split over two logs, and past five rows", () => {
    let cells = 0;
    const bad: string[] = [];
    for (const s of seqs) {
      const items = s.map((k, j) => d9(k, j + 1));
      const variants: [string, Slot[][]][] = [
        ["one log", [[other(1), items[0]!, other(2), ...items.slice(1), other(3)]]],
        ["two logs", [[other(1), items[0]!], [other(2), ...items.slice(1), other(3)]]],
        ["past five", [[other(1), items[0]!, other(2), other(3), ...items.slice(1), other(4), other(5), other(6)]]],
      ];
      for (const [name, logs] of variants) {
        cells++;
        const want = oracle(logs.flat());
        const v = view(render(page(...logs.map((l) => logOf(l.map((x) => x.md))))));
        const got = v ? [...v.shown, ...v.folded] : null;
        const summary = want.length > 5 ? `Vis alle ${want.length} gjeldende beslutninger` : null;
        if (JSON.stringify(got) !== JSON.stringify(want) || (v?.summary ?? null) !== summary)
          bad.push(`${name} [${s.join(", ")}]: D9 ${JSON.stringify(got?.find((r) => r.id === "D9")?.text ?? null)}, ${got?.length} rows; want ${JSON.stringify(want.find((r) => r.id === "D9")?.text ?? null)}, ${want.length} rows`);
      }
    }
    expect(seqs).toHaveLength(84);
    expect(cells).toBe(252);
    expect(bad).toEqual([]);
  });

  test("a row with no who and when shows the sentence alone", () => {
    const v = view(render(page(logOf([d(1), d(2), d(3)]))))!;
    expect(v.shown[0]).toEqual({ id: "D3", text: "Valg nummer 3 er tatt.", when: null });
    expect(render(page(logOf([d(1), d(2), d(3)])))).not.toContain('class="dw-when"');
  });

  test("draws at three live decisions; a dimmed one does not count; questions never count", () => {
    expect(view(render(page(logOf([d(1), d(2), "**S1** — Spørsmål?", "**O2** — Annet?"]))))).toBeNull();
    expect(view(render(page(logOf([d(1), d(2), "~~**D3** — Strøket.~~"]))))).toBeNull();
    expect(view(render(page(logOf([d(1), d(2), d(3)]))))).not.toBeNull();
  });

  test("directly above the chain view, in the views slot, reader-only; no slot ⇒ no view", () => {
    const md = [NEXT, LOG.replace("- **D3** — One row per group.", ["- **D3** — One row per group.", "- **D4** — Four.", "- **D5** — Five."].join("\n")), LEDGER].join("\n");
    const html = formatWebHtml(md, { reader: true, views: true });
    const dw = html.indexOf(`class="${DC_VIEW_CLASS} dw-view" ${READER_ONLY_ATTR}`);
    expect(dw).toBeGreaterThan(html.indexOf("Run it."));
    expect(html.indexOf(`class="${DC_VIEW_CLASS} dc-chain"`)).toBeGreaterThan(dw);
    expect(html.slice(dw, html.indexOf(`class="${DC_VIEW_CLASS} dc-chain"`))).not.toContain("<h");
    // The id links the item, retargeted like the chain's.
    expect(html).toMatch(/<a class="dc-go" href="#d5" data-dc-ref="D5">D5<\/a>/);
    // No NextMoves or StatusRows: no views slot, no view.
    expect(formatWebHtml(md.replace(NEXT, ""), { reader: true, views: true })).not.toContain("dw-view");
    // Never without views (chat).
    expect(formatWebHtml(md, { reader: true })).not.toContain("dw-view");
  });

  test("a sentence keeps its link: the wikilink sentinel renders as the link", () => {
    const md = page(logOf([d(1), d(2), "**D3** — Bruk [[plans/a|siden A]] fra nå. Mer."]));
    const html = renderWikiHtml(md, (t) => (t === "plans/a" ? ({ name: "a", relPath: "plans/a.mdx", title: "A" } as never) : undefined), { views: true });
    const at = html.indexOf("dw-view");
    expect(html.slice(at, html.indexOf("</section>", at))).toContain('data-relpath="plans/a.mdx">siden A</a> fra nå.');
  });
});
