import { describe, expect, test } from "bun:test";
import { cardsNoLaneTakes, checkPageText, type LintFinding, type PageTextRef } from "./lint.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "./render.ts";
import { readPageText } from "./decision-triage/facts.ts";
import { decisionLogEntries, parseRecommendation } from "../format/question.ts";
import { parseBlocks } from "../format/markdown-ast.ts";
import { stripFrontmatter } from "./store.ts";

// Check 10b, the card shape. The parity half holds `question-no-lane` to the
// reader: for every synthetic page below, the open cards the check says no
// lane holds are exactly the open cards the reader's HTML draws outside every
// live waiting lane. Every fixture is synthetic.

const card = (id: string, body = "Which one?\n\n**Recommendation:** A") => [`<Question id="${id}" choices="A|B">`, "", body, "", "</Question>", ""];
const lane = (kind: string, items: string[], inner: string[] = []) => [`<Lane kind="${kind}" who="Owner">`, "", ...items, "", ...inner, "</Lane>", ""];
const moves = (...lanes: string[][]) => ["<NextMoves>", "", ...lanes.flat(), "</NextMoves>", ""];
const log = (...items: string[]) => ["<DecisionLog>", "", "- **D1** — A decision.", ...items, "", "</DecisionLog>", ""];
const page = (status: string | null, ...parts: string[][]) =>
  ["---", "title: A plan", "type: plan", ...(status ? [`plan_status: ${status}`] : []), "---", "", "# A plan", "", ...parts.flat()].join("\n");

/** Every case the rule names, one page each. */
const PAGES: Record<string, string> = {
  "a card in a Fold, named by a live waiting lane": page("proposed", moves(lane("waiting", ["- **O1** pick one"])), ["<Fold summary=\"More\">", "", ...card("O1"), "</Fold>", ""], log("- **O1** — Which?")),
  "a card no lane names": page("proposed", moves(lane("waiting", ["- a task"])), card("O1"), log("- **O1** — Which?")),
  "a done item takes no card": page("proposed", moves(lane("waiting", ["- [x] **O1** asked", "- [ ] **O2** ask"])), card("O1"), card("O2"), log("- **O1** — q", "- **O2** — q")),
  "a lane in a Historic section is not live": page(null, ["<Historic>", "", ...moves(lane("waiting", ["- **O1** q"])), "</Historic>", ""], card("O1"), log("- **O1** — q")),
  "a lane in a resolved Callout is not live": page(null, ["<Callout resolved=\"2026-01-02\">", "", ...moves(lane("waiting", ["- **O1** q"])), "</Callout>", ""], card("O1"), log("- **O1** — q")),
  "a Callout whose resolved is no date is live": page(null, ["<Callout resolved=\"soon\">", "", ...moves(lane("waiting", ["- **O1** q"])), "</Callout>", ""], card("O1"), log("- **O1** — q")),
  "a card written in a Historic lane": page(null, ["<Historic>", "", ...moves(lane("waiting", ["- **O1** q"], card("O1"))), "</Historic>", ""], log("- **O1** — q")),
  "a duplicated id stays where it is written": page(null, moves(lane("waiting", ["- **O1** q"], card("O1"))), card("O1"), log("- **O1** — q")),
  "a draft lane takes no card": page(null, moves(lane("draft", ["- **O1** q"])), card("O1"), log("- **O1** — q")),
  "a card in a later lane that names it stays": page(null, moves(lane("waiting", ["- **O1** q"]), lane("waiting", ["- **O1** q"], card("O1"))), log("- **O1** — q")),
  "a card in a waiting lane that does not name it": page(null, moves(lane("waiting", ["- a task"], card("O1"))), log("- **O1** — q")),
  "a decided card is not open": page(null, card("O1"), log("- **O1** — q Closed 2026-01-02 (D1).")),
  "a struck item closes the card": page(null, card("O1"), log("- ~~**O1** — q~~")),
  "a card with no log item is open": page(null, moves(lane("waiting", ["- **O7** q"])), card("O7"), card("O8")),
  "an id inside a wikilink names nothing": page(null, moves(lane("waiting", ["- see [[plans/other|O1]]"])), card("O1"), log("- **O1** — q")),
  "an id on a wider boundary names nothing": page(null, moves(lane("waiting", ["- **O10** q", "- **O1.1** q"])), card("O1"), log("- **O1** — q")),
  "the first of two lanes takes the card": page(null, moves(lane("waiting", ["- **O1** q"]), lane("waiting", ["- **O1** q"])), card("O1"), card("O2"), log("- **O1** — q", "- **O2** — q")),
  "a lane in a second NextMoves in a Fold": page(null, moves(lane("draft", ["- x"])), ["<Fold summary=\"Later\">", "", ...moves(lane("waiting", ["- **S2** q"])), "</Fold>", ""], card("S2"), card("S3"), log("- **S2** — q", "- **S3** — q")),
  "a card with no id": page(null, ["<Question choices=\"A|B\">", "", "No id?", "", "</Question>", ""], log()),
};

const VOID = new Set(["br", "img", "hr", "input", "meta", "link", "wbr", "source", "col", "area", "base", "embed", "param", "track"]);

/** The ids of the open cards the HTML draws outside every live waiting lane:
 *  a `nm-lane nm-waiting` element with no `section.historic` or
 *  `details.callout-resolved` around it (`SETTLED_SECTION_SELECTOR`). */
function drawnOutsideLanes(html: string): string[] {
  const stack: { tag: string; cls: string }[] = [];
  const out: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const [, close, rawTag, attrs] = m;
    const tag = rawTag!.toLowerCase();
    if (close) {
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const cls = /\sclass="([^"]*)"/.exec(attrs!)?.[1] ?? "";
    const classes = cls.split(/\s+/);
    if (tag === "section" && classes.includes("question") && classes.includes("q-open")) {
      const settled = stack.some((e) => (e.tag === "section" && e.cls.split(/\s+/).includes("historic")) || (e.tag === "details" && e.cls.split(/\s+/).includes("callout-resolved")));
      const inLane = stack.some((e) => { const c = e.cls.split(/\s+/); return c.includes("nm-lane") && c.includes("nm-waiting"); });
      if (settled || !inLane) out.push(/data-question-id="([^"]*)"/.exec(attrs!)![1]!);
    }
    if (!VOID.has(tag) && !attrs!.trimEnd().endsWith("/")) stack.push({ tag, cls });
  }
  return out.sort();
}

const render = (md: string) => renderWikiHtml(md, () => undefined, { question: questionRenderOptionsFor(md, null, true, "Owner"), views: true, readerShapes: true });
const ref = (status?: string): PageTextRef => ({ relPath: "plans/a.mdx", ...(status ? { plan_status: status as PageTextRef["plan_status"] } : {}) });
const findings = (md: string, check: LintFinding["check"], status?: string) => checkPageText(ref(status), md, []).filter((f) => f.check === check);

describe("question-no-lane: parity with the reader", () => {
  for (const [name, md] of Object.entries(PAGES)) {
    test(name, () => {
      expect(cardsNoLaneTakes(md).map((c) => c.id).sort()).toEqual(drawnOutsideLanes(render(md)));
    });
  }

  test("the cases cover both answers and every rule's outcome", () => {
    const expected: Record<string, string[]> = {
      "a card in a Fold, named by a live waiting lane": [],
      "a card no lane names": ["O1"],
      "a done item takes no card": ["O1"],
      "a lane in a Historic section is not live": ["O1"],
      "a lane in a resolved Callout is not live": ["O1"],
      "a Callout whose resolved is no date is live": [],
      "a card written in a Historic lane": ["O1"],
      "a duplicated id stays where it is written": ["O1"],
      "a draft lane takes no card": ["O1"],
      "a card in a later lane that names it stays": [],
      "a card in a waiting lane that does not name it": [],
      "a decided card is not open": [],
      "a struck item closes the card": [],
      "a card with no log item is open": ["O8"],
      "an id inside a wikilink names nothing": ["O1"],
      "an id on a wider boundary names nothing": ["O1"],
      "the first of two lanes takes the card": ["O2"],
      "a lane in a second NextMoves in a Fold": ["S3"],
      "a card with no id": [],
    };
    expect(Object.fromEntries(Object.entries(PAGES).map(([k, md]) => [k, cardsNoLaneTakes(md).map((c) => c.id)]))).toEqual(expected);
  });

  test("the finding names the card and its line", () => {
    const md = PAGES["a card no lane names"]!;
    const f = findings(md, "question-no-lane");
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toContain('<Question id="O1">');
    expect(md.split("\n")[f[0]!.line! - 1]).toBe('<Question id="O1" choices="A|B">');
  });

  test("a duplicated id's finding points at the card drawn outside, not the first", () => {
    const md = PAGES["a duplicated id stays where it is written"]!;
    const lines = md.split("\n");
    const tags = lines.flatMap((l, i) => (l.startsWith('<Question id="O1"') ? [i + 1] : []));
    expect(tags).toHaveLength(2);
    expect(findings(md, "question-no-lane").map((f) => f.line)).toEqual([tags[1]]);
  });
});

describe("the reader draws a card written in a later lane that names it in that lane", () => {
  // The take loop's `stays` guard: an earlier lane naming O1 too does not pull
  // the card out of the lane it is written in. The parity rows cannot see a
  // move between two lanes, both being inside a lane.
  test("the card stays in the second lane, not the first", () => {
    const named = (who: string, inner: string[] = []) => [`<Lane kind="waiting" who="${who}">`, "", "- **O1** q", "", ...inner, "</Lane>", ""];
    const html = render(page(null, moves(named("First"), named("Second", card("O1")))));
    const lanes = html.split('<details class="nm-lane').slice(1);
    const holders = lanes.filter((l) => l.includes('data-question-id="O1"')).map((l) => /data-who="([^"]*)"/.exec(l)?.[1]);
    expect(holders).toEqual(["Second"]);
  });
});

describe("question-no-recommendation", () => {
  const md = page(null, card("O1"), card("O2", "Which one?"), card("O2", "Which one?"), card("O3", "**Anbefaling:** B, fordi"), card("O4", "Which?\n\n**Recommendation:** a small fix"), card("O5", "Which?\n\n`**Recommendation:** A`"), card("O6", "Which?"), log("- **O6** — q Closed 2026-01-02 (D1)."));
  test("an open card the reader shows no recommendation on, once per id", () => {
    expect(findings(md, "question-no-recommendation").map((f) => f.message.match(/id="(\w+)"/)![1])).toEqual(["O2", "O4", "O5"]);
  });
  test("a card with no choices says so", () => {
    const noChoices = page(null, ['<Question id="O1">', "", "Which? **Recommendation:** A", "", "</Question>", ""], log("- **O1** — q"));
    expect(findings(noChoices, "question-no-recommendation")[0]!.message).toContain("no choices=");
  });
});

describe("question-no-card", () => {
  const md = page(
    null,
    card("O1"),
    log("- **O1** — has a card", "- **O2** — no card", "- **S3** — no card", "- ~~**O4** — struck~~", "- **O5** — q Closed 2026-01-02 (D1).", "- **R1** — a finding", "- **O2** — repeat"),
    ["- **O9** a plain bullet, not a log item", ""],
  );
  test("an open O or S log item with no card, on a proposed or in-flight plan", () => {
    for (const status of ["proposed", "in-flight"]) {
      const f = findings(md, "question-no-card", status);
      expect(f.map((x) => x.message.split(" ")[2])).toEqual(["O2", "S3"]);
      expect(md.split("\n")[f[0]!.line! - 1]).toBe("- **O2** — no card");
    }
  });
  test("no other status and no status is checked", () => {
    for (const status of [undefined, "ready", "shipped", "blocked"]) expect(findings(md, "question-no-card", status)).toEqual([]);
  });
  test("the line is the DecisionLog item's, not a lane item above it naming the id", () => {
    const named = page("proposed", moves(lane("waiting", ["- **O2** pick a library"])), log("- **O2** — Which library?"));
    const f = findings(named, "question-no-card", "proposed");
    expect(f).toHaveLength(1);
    expect(named.split("\n")[f[0]!.line! - 1]).toBe("- **O2** — Which library?");
  });
});

describe("a duplicated id's question-no-lane message", () => {
  test("says the id is on more than one card and to remove or rename the copy", () => {
    const f = findings(PAGES["a duplicated id stays where it is written"]!, "question-no-lane");
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toContain("more than one card");
    expect(f[0]!.message).toContain("remove or rename");
    expect(f[0]!.message).not.toContain("name it in one");
  });
  test("a card with a unique id keeps the lane advice", () => {
    expect(findings(PAGES["a card no lane names"]!, "question-no-lane")[0]!.message).toContain("name it in one");
  });
});

describe("check 10b reads one parse, the reader's (links parked)", () => {
  const close = "see [[x|Closed 2026-01-02 (D1)]]";
  const md = page("proposed", card("O1", "Which one?"), log(`- **O1** — q ${close}`, `- **O3** — q ${close}`));
  test("a close written inside a link label closes nothing in any of the three findings", () => {
    const ids = (check: LintFinding["check"]) => findings(md, check, "proposed").map((f) => /\b([OS]\d+)\b/.exec(f.message)![1]);
    expect(ids("question-no-lane")).toEqual(["O1"]);
    expect(ids("question-no-recommendation")).toEqual(["O1"]);
    expect(ids("question-no-card")).toEqual(["O3"]);
  });
  test("a card whose id holds a link still gets its line", () => {
    const linked = page(null, ['<Question id="[[x|O1]]" choices="A|B">', "", "Which?", "", "</Question>", ""], log());
    const f = findings(linked, "question-no-lane");
    expect(f).toHaveLength(1);
    expect(linked.split("\n")[f[0]!.line! - 1]).toBe('<Question id="[[x|O1]]" choices="A|B">');
  });
  test("a card whose id holds a link is named as written, not by the parked placeholder", () => {
    const linked = page(null, ['<Question id="[[x|O1]]" choices="A|B">', "", "Which?", "", "</Question>", ""], log());
    for (const check of ["question-no-lane", "question-no-recommendation"] as const) {
      const [f] = findings(linked, check);
      expect(f!.message).toContain('<Question id="[[x|O1]]">');
      expect(f!.message).not.toContain("\x00");
    }
  });
});

describe("question-no-recommendation: parity with decision triage", () => {
  // Triage's own path from page text to a card's recommendation, as
  // `gatherCardFacts` takes it: `readPageText`, the first card of the id,
  // `parseRecommendation` over its body and choices.
  const triageRecommendation = (md: string, id: string): string | null => {
    const q = readPageText("plans/a.mdx", md).page.questions.find((x) => x.id === id);
    return q ? parseRecommendation(q.body, q.choices) : null;
  };
  /** The ids of the cards the reader draws open. */
  const drawnOpen = (md: string): string[] =>
    [...render(md).matchAll(/<section\s[^>]*class="[^"]*\bq-open\b[^"]*"[^>]*>/g)].map((m) => /data-question-id="([^"]*)"/.exec(m[0])![1]!);
  const linkCard = (id: string, recommendation: string) => [`<Question id="${id}" choices="[[x|A]]|B">`, "", "Which one?", "", `**Recommendation:** ${recommendation}`, "", "</Question>", ""];
  const close = "see [[x|Closed 2026-01-02 (D1)]]";
  const CASES: Record<string, string> = {
    "a plain card with a recommendation": page(null, card("O1"), log("- **O1** — q")),
    "a plain card with none": page(null, card("O1", "Which one?"), log("- **O1** — q")),
    "a choice and its recommendation as the same wiki link": page(null, linkCard("O1", "[[x|A]]"), log("- **O1** — q")),
    "a choice as a link, the recommendation as its plain label": page(null, linkCard("O1", "A"), log("- **O1** — q")),
    "a recommendation in Norwegian": page(null, card("O1", "Hvilken?\n\n**Anbefaling:** B, fordi"), log("- **O1** — q")),
    "a recommendation that names no choice": page(null, card("O1", "Which one?\n\n**Recommendation:** C"), log("- **O1** — q")),
    "a close inside a link label in the DecisionLog": page("proposed", card("O1", "Which one?"), log(`- **O1** — q ${close}`, `- **O3** — q ${close}`)),
    "a card whose id holds a link": page(null, ['<Question id="[[x|O1]]" choices="A|B">', "", "**Recommendation:** A", "", "</Question>", ""], ['<Question id="[[x|O2]]" choices="A|B">', "", "Which?", "", "</Question>", ""], log()),
  };
  for (const [name, md] of Object.entries(CASES)) {
    test(name, () => {
      const open = drawnOpen(md);
      expect(open.length).toBeGreaterThan(0);
      const lint = findings(md, "question-no-recommendation", "proposed").map((f) => /id="([^"]+)"/.exec(f.message)![1]);
      expect(lint).toEqual(open.filter((id) => triageRecommendation(md, id) === null));
    });
  }
  test("the cases cover both answers", () => {
    const answers = Object.values(CASES).map((md) => findings(md, "question-no-recommendation").length > 0);
    expect(answers).toContain(true);
    expect(answers).toContain(false);
    expect(findings(CASES["a choice and its recommendation as the same wiki link"]!, "question-no-recommendation")).toEqual([]);
  });
});

describe("question-no-card's line is the line of the entry the parser picked", () => {
  // Frontmatter and a wiki link above the log: the parse runs on the body with
  // links parked, the line is reported against the raw page.
  const open = (...parts: string[][]) => page("proposed", ["See [[plans/other|the other plan]] first.", ""], ...parts);
  const PAGES_2: Record<string, string> = {
    "a one-line log above a multi-line one": open(["<DecisionLog>- **O2** — first</DecisionLog>", ""], log("- **O2** — second")),
    "a Fold inside the log above the real item": open(["<DecisionLog>", "", "- **D1** — A decision.", "", "<Fold summary=\"Older\">", "", "- **O2** — folded", "", "</Fold>", "", "- **O2** — real", "", "</DecisionLog>", ""]),
    "an item the parser reads no id in above the real item": open(log("- **O2**x weird", "- **O2** — real")),
    "a sub-item above the real top-level item": open(["<DecisionLog>", "", "- **D1** — A decision.", "  - **O2** — nested", "- **O2** — real", "", "</DecisionLog>", ""]),
    "a lane item above the log": open(moves(lane("waiting", ["- **O2** pick a library"])), log("- **O2** — real")),
    "a log item in a code fence above the real log": open(["```", "<DecisionLog>", "- **O2** — fenced", "</DecisionLog>", "```", ""], log("- **O2** — real")),
    "two logs": open(log("- **O1** — other"), log("- **O2** — real")),
    "a log inside Historic": open(["<Historic since=\"2026-01-01\">", "", ...log("- **O2** — real"), "</Historic>", ""]),
  };
  for (const [name, md] of Object.entries(PAGES_2)) {
    test(name, () => {
      const first = decisionLogEntries(parseBlocks(stripFrontmatter(md))).find((e) => e.id === "O2")!;
      const f = findings(md, "question-no-card", "proposed").filter((x) => x.message.includes(" O2 "));
      expect(f).toHaveLength(1);
      expect(f[0]!.line).toBeDefined();
      const at = md.split("\n")[f[0]!.line! - 1]!;
      expect(at).toContain("**O2**");
      expect(at).toContain(first.itemText);
    });
  }
});
