import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { DISCUSS_TEXT_SKIP } from "../dashboard/views/components/wiki-discuss-text.ts";
import { PEEK_QUESTION_TABLE_CHROME, PEEK_STRIP_SELECTOR, peekParts } from "../dashboard/views/components/wiki-ref-links.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../wiki/render.ts";
import { PACKAGE_ATTR, QUESTION_TABLE_CHROME_CLASSES } from "./question-table-view.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";

// Invented cards only.

const HEAD = "| What | Before | A | B |\n|---|---|---|---|";
const TABLE = `${HEAD}\n| The door | red | Red | blue |\n| The roof | | tar | tiles |\n| The gate | open | | shut |`;
const card = (table = TABLE, tail = "**Recommendation: B.** why", choices = "A|B") =>
  `<Question id="O1" choices="${choices}">\n\n**Paint the shed?**\n\n${table}\n\n- **A — Keep it:** why\n- **B — Change it:** why\n\n${tail}\n\n</Question>\n`;

const pages = new Map([["paint-list", { name: "paint-list", relPath: "plans/paint-list.mdx", title: "Paint list" }]]);
const resolve = ((t: string) => pages.get(t.trim().toLowerCase())) as unknown as Parameters<typeof renderWikiHtml>[1];
const reader = (md: string, views = true) =>
  renderWikiHtml(md, resolve, { wiki: "fixture", question: questionRenderOptionsFor(md, null, true, null), views, readerShapes: views });
const doc = (html: string) => {
  const d = new Window().document;
  d.body.innerHTML = `<div class="wiki-article">${html}</div>`;
  return d as unknown as Document;
};
const boxes = (html: string) =>
  [...doc(html).querySelectorAll(".qt-box")].map((b) => ({
    name: b.querySelector(".qt-pick, .qt-name")!.textContent,
    tags: [...b.querySelectorAll(".qt-tag:not([hidden])")].map((t) => t.textContent),
    rows: [...b.querySelectorAll(".qt-row")].map((r) => [...r.children].map((c) => c.textContent).join(" | ")),
  }));

describe("the boxes", () => {
  test("title, state before, changed cells and the recommendation", () => {
    expect(boxes(reader(card()))).toEqual([
      { name: "Before", tags: [], rows: ["The door | red", "The gate | open"] },
      { name: "A: Keep it", tags: [], rows: ["The door | Red", "The roof | tar"] },
      { name: "B: Change it", tags: ["Recommended"], rows: ["The door | blue | changed", "The roof | tiles", "The gate | shut | changed"] },
    ]);
  });
  test("ticks: an empty cell is a dash; no before column marks nothing", () => {
    expect(boxes(reader(card("| Part | A | B |\n|---|---|---|\n| Brush | ✓ | ✓ |\n| Ladder | | ✓ |", "Prose.")))).toEqual([
      { name: "A: Keep it", tags: [], rows: ["Brush | ✓", "Ladder | –"] },
      { name: "B: Change it", tags: [], rows: ["Brush | ✓", "Ladder | ✓"] },
    ]);
  });
  test("a row of ticks leaves the state before empty when it is", () => {
    const [before, a] = boxes(reader(card(`${HEAD}\n| Brush | | ✓ | |\n| Ladder | ✓ | | ✓ |`)));
    expect(before!.rows).toEqual(["Ladder | ✓"]);
    expect(a!.rows).toEqual(["Brush | ✓", "Ladder | – | changed"]);
  });
  test("a wikilink reads as its text in a title and in what counts as changed", () => {
    const md = card(`${HEAD}\n| Door | paint-list | [[paint-list]] | [[paint-list]] by hand |`).replace("Keep it", "Follow [[paint-list]]");
    const [, a, b] = boxes(reader(md));
    expect(a!.name).toBe("A: Follow paint-list");
    expect(a!.rows).toEqual(["Door | paint-list"]);
    expect(b!.rows[0]).toContain("changed");
  });
  test("a column of no answer keeps its text in a box nobody can pick", () => {
    const html = reader(card("| What | A | B | Note |\n|---|---|---|---|\n| Door | x | y | sticks |"));
    expect(boxes(html).at(-1)).toEqual({ name: "Note", tags: [], rows: ["Door | sticks"] });
    expect(doc(html).querySelectorAll(".qt-pick")).toHaveLength(2);
  });
  test("no box is marked or live from the server, and the table as written is under them", () => {
    const d = doc(reader(card()));
    for (const b of d.querySelectorAll(".qt-pick")) expect([b.getAttribute("aria-pressed"), b.getAttribute("aria-disabled")]).toEqual(["false", "true"]);
    expect(d.querySelectorAll(".qt-live, .qt-chosen")).toHaveLength(0);
    expect(d.querySelectorAll(".qt .vc-table table tr")).toHaveLength(4);
    for (const cls of QUESTION_TABLE_CHROME_CLASSES) expect(d.querySelector(`.qt > .${cls}`)!.hasAttribute("data-reader-only")).toBe(true);
    // The rest of the card is in its place, once.
    expect(d.querySelectorAll(".q-body li")).toHaveLength(2);
  });
  test("links and markup work in a cell, and names are escaped", () => {
    const html = reader(card("| What | A | B |\n|---|---|---|\n| [[paint-list]] | `x` & <b> | [[paint-list]] |"));
    const d = doc(html);
    expect(html).not.toContain("WIKIPAGELINK");
    expect(d.querySelectorAll(".qt-box a").length).toBe(3);
    expect(d.querySelector(".qt-box .qt-val b")).toBeNull();
    expect(d.querySelector(".qt-box .qt-val code")!.textContent).toBe("x");
  });
  test("text in angle brackets is on the page, so it is in its box and counts as changed", () => {
    expect(boxes(reader(card(`${HEAD}\n| Wait | <1 day> | <1 day> | <2 days> |\n| Type | List<String> | List<String> | List<Integer> |\n| Break | x | x<br>y | <https://example.com> |`)))).toEqual([
      { name: "Before", tags: [], rows: ["Wait | <1 day>", "Type | List<String>", "Break | x"] },
      { name: "A: Keep it", tags: [], rows: ["Wait | <1 day>", "Type | List<String>", "Break | x<br>y | changed"] },
      { name: "B: Change it", tags: ["Recommended"], rows: ["Wait | <2 days> | changed", "Type | List<Integer> | changed", "Break | https://example.com | changed"] },
    ]);
  });
  test("a fact-check mark, emphasis and extra spaces are no change", () => {
    const [, a, b] = boxes(reader(card(`${HEAD}\n| Wood | red oak | <Fact verdict="true" src="x">red oak</Fact> | **red**  oak |`)));
    expect([...a!.rows, ...b!.rows].join()).not.toContain("changed");
  });
  test("a cell that holds only an image is not empty", () => {
    const [before, a, b] = boxes(reader(card(`${HEAD}\n| Photo | ![](pics/old.png) | ![](pics/new.png) | |`)));
    expect(before!.rows).toHaveLength(1);
    expect(a!.rows).toHaveLength(1);
    expect(a!.rows[0]).toEndWith("| changed");
    expect(b!.rows).toEqual([]);
  });
  test("answers that differ only inside angle brackets each have their own column", () => {
    const html = reader(card("| What | List<String> | List<Integer> |\n|---|---|---|\n| Door | red | blue |", "x", "List<String>|List<Integer>"));
    expect(boxes(html)).toEqual([
      { name: "List<String>", tags: [], rows: ["Door | red"] },
      { name: "List<Integer>", tags: [], rows: ["Door | blue"] },
    ]);
    expect([...doc(html).querySelectorAll(".qt-answer")].map((b) => b.getAttribute("data-qt-choice"))).toEqual(["List<String>", "List<Integer>"]);
  });
  test("a bold or accented heading, and Norwegian words", () => {
    const md = `---\ntype: plan\n---\n\n${card(TABLE.replace("Before", "**Før**"))}`;
    const html = renderWikiHtml(md, resolve, { wiki: "f", question: questionRenderOptionsFor(md, { language: "no" } as never, true, null), views: true });
    expect(boxes(html)[0]!.name).toBe("Før");
    expect(html).toContain("endret");
    expect(html).toContain("Anbefalt");
  });
});

describe("a card the page moves", () => {
  test("in a NextMoves lane and in the settled lane: the boxes, each once", () => {
    const log = (tail: string) => `<DecisionLog>\n\n- **D1** — Done.\n- **O1** — Paint?${tail}\n\n</DecisionLog>\n`;
    const lanes = `<NextMoves>\n\n<Lane kind="waiting" who="Waiting on Kari">\n\n- Answer O1.\n\n</Lane>\n\n</NextMoves>\n\n`;
    for (const tail of ["", " Closed 2026-10-08 (D1)."]) {
      const d = doc(reader(`${lanes}${card()}\n${log(tail)}`));
      expect(d.querySelectorAll(".qt-answer")).toHaveLength(2);
      expect(d.querySelectorAll("section.question .q-body li")).toHaveLength(2);
      if (!tail) expect(d.querySelectorAll(".nm-qcard .qt-answer")).toHaveLength(2);
      if (tail) expect(d.querySelector(".q-row-title")!.textContent).toBe("Paint the shed?");
    }
  });
});

describe("choose a package", () => {
  const PACK = "| Part | Price | Faults | Where | A | B |\n|---|---|---|---|---|---|\n| [[paint-list]] | $5–9 | 2 | the **red** shelf | ✓ | ✓ |\n| Ladder <2 m> | $60 | 4 | | | ✓ |\n| **Total** | $65–69 | 6 | | | ✓ |";
  const read = (html: string) => {
    const d = doc(html);
    return {
      answers: [...d.querySelectorAll(".qt-answer")].map((b) => b.textContent),
      rows: [...d.querySelectorAll(".qp-row")].map((r) => `${r.querySelector(".qp-tick")?.getAttribute("aria-pressed") ?? "no box"}: ${[...r.children].map((c) => c.textContent).filter(Boolean).join(" | ")}`),
      sum: [...d.querySelector(".qp-sum")!.children].map((p) => p.textContent),
    };
  };
  test("answers, rows, a total with no tick box, and the recommended rows' sum", () => {
    expect(read(reader(card(PACK, "**Recommendation: A.** why")))).toEqual({
      answers: ["A: Keep itRecommended", "B: Change it"],
      rows: ["true: paint-list | $5–9 | Faults 2 Where the red shelf", "false: Ladder <2 m> | $60 | Faults 4", "no box: Total | $65–69 | Faults 6"],
      sum: ["The recommended rows are ticked", "Price $5–9", "2 of 6 faults", "Left out Ladder <2 m>"],
    });
    expect(read(reader(card(PACK, "Prose."))).sum).toEqual(["Price $0", "0 of 6 faults", "Left out paint-listLadder <2 m>"]);
  });
  test("nothing is picked or live from the server; links work, names are escaped, the table is under it", () => {
    const html = reader(card(PACK));
    const d = doc(html);
    expect(html).not.toContain("WIKIPAGELINK");
    expect(d.querySelectorAll(".qt-live, .qt-chosen, .qt-pick[aria-pressed=true]")).toHaveLength(0);
    for (const b of d.querySelectorAll(".qt-pick, .qp-tick")) expect([b.getAttribute("aria-disabled"), b.getAttribute("tabindex")]).toEqual(["true", "-1"]);
    expect([...d.querySelectorAll(".qp-tick")].map((b) => b.getAttribute("aria-label"))).toEqual(["paint-list", "Ladder <2 m>"]);
    expect(d.querySelector(".qp-name a")!.textContent).toBe("paint-list");
    expect(d.querySelector(".qp-more strong")!.textContent).toBe("red");
    expect(d.querySelectorAll(".qt .vc-table table tr")).toHaveLength(4);
    expect([...d.querySelectorAll(".vc-btn")].map((b) => b.textContent)).toEqual(["Package", "Table"]);
    for (const cls of QUESTION_TABLE_CHROME_CLASSES) expect(d.querySelector(`.qt > .${cls}`)!.hasAttribute("data-reader-only")).toBe(true);
    const data = JSON.parse(d.querySelector(`[${PACKAGE_ATTR}]`)!.getAttribute(PACKAGE_ATTR)!);
    expect(data.rows.map((r: { name: string }) => r.name)).toEqual(["paint-list", "Ladder <2 m>"]);
  });
  test("the answers stand in the table's order, each with its own data", () => {
    const d = doc(reader(card("| Part | B | Price | A |\n|---|---|---|---|\n| Brush | ✓ | $5 | |\n| **Total** | | $5 | |")));
    expect([...d.querySelectorAll(".qt-answer")].map((b) => b.getAttribute("data-qt-choice"))).toEqual(["B", "A"]);
    expect(JSON.parse(d.querySelector(`[${PACKAGE_ATTR}]`)!.getAttribute(PACKAGE_ATTR)!)).toMatchObject({ answers: [{ name: "B", rows: [0] }, { name: "A", rows: [] }], recommended: 0 });
  });
  test("a linked choice is recommended and named as the page prints it", () => {
    const html = reader(card("| Part | Price | [[paint-list]] | B |\n|---|---|---|---|\n| Brush | $5 | ✓ | |\n| **Total** | $5 | | |", "**Recommendation: [[paint-list]].** why", "[[paint-list]]|B"));
    expect(read(html)).toMatchObject({ answers: ["paint-listRecommended", "B: Change it"], sum: ["The recommended rows are ticked", "Price $5", "Nothing is left out"] });
  });
  test("a glossary term is marked in a row, never in the sum, and leaves the data whole", () => {
    const html = reader(`${card(PACK)}\n<Glossary>\n\n- **Ladder:** steps to climb\n- **Left out:** not taken\n- **shelf:** a board\n\n</Glossary>\n`);
    const d = doc(html);
    expect([...d.querySelectorAll(".gl-term")].map((m) => m.closest(".qp-row") !== null)).toEqual([true, true]);
    expect(d.querySelectorAll(".qp-sum .gl-mark")).toHaveLength(0);
    expect(JSON.parse(d.querySelector(`[${PACKAGE_ATTR}]`)!.getAttribute(PACKAGE_ATTR)!).rows[1].name).toBe("Ladder <2 m>");
  });
  test("a preview and Discuss leave it out; chat, Telegram and Slack show the table", () => {
    const d = doc(reader(`## Paint\n\n${card(PACK)}`));
    const holder = d.createElement("div");
    holder.append(...(peekParts(d.querySelector(":is(h1, h2, h3, h4, h5)")!).body as Element[]));
    expect(holder.innerHTML).not.toMatch(/qp-|data-qp/);
    expect(holder.querySelectorAll("table tr")).toHaveLength(4);
    expect(d.querySelector(".qp-row")!.closest(DISCUSS_TEXT_SKIP)).not.toBeNull();
    expect(formatWebHtml(card(PACK))).not.toMatch(/qp-|qt-/);
    expect(formatTelegramHtml(card(PACK))).toMatch(/Ladder.*\|\s*\$60/);
    expect(formatSlackMrkdwn(card(PACK))).toMatch(/Ladder.*Price.*\$60/);
  });
});

describe("a card stays as it was", () => {
  const plain = (md: string) => expect(reader(md)).not.toContain("qt-");
  test("an overlong row, no table and a table for some answers", () => {
    plain(card(`${HEAD}\n| Door | red | red | blue | green |`));
    plain(card("Prose."));
    plain(card(TABLE, "x", "A|B|C"));
  });
  test("two answers the page shows alike share a column, so neither gets a box", () => {
    plain(card(TABLE, "x", "A|B|**B**"));
  });
  test("an answer's heading twice, or two columns for the state before", () => {
    plain(card("| What | A | A | B |\n|---|---|---|---|\n| Door | x | y | z |"));
    plain(card("| What | Before | Today | A | B |\n|---|---|---|---|---|\n| Door | x | y | z | w |"));
  });
  test("in chat, and on a render without the reader's views", () => {
    expect(formatWebHtml(card())).not.toContain("qt-");
    expect(formatWebHtml(card())).toContain("<table>");
    expect(reader(card(), false)).not.toContain("qt-");
  });
  test("Telegram shows pipe rows and Slack a labelled line per row", () => {
    const tg = formatTelegramHtml(card());
    expect(tg).toMatch(/The door\s*\|\s*red\s*\|\s*Red\s*\|\s*blue/);
    const slack = formatSlackMrkdwn(card());
    expect(slack).not.toContain("|---");
    expect(slack).toMatch(/The door.*Before.*red.*B.*blue/);
    // Slack drops a cell with no heading, as the writer's check says.
    expect(formatSlackMrkdwn(card(`${HEAD}\n| Door | red | red | blue | green |`))).not.toContain("green");
  });
});

describe("a glossary term", () => {
  const WORDS =
    "<Glossary>\n\n- **flange:** the flat rim of a pipe\n- **Changed:** not as it was\n- **Recommended:** what we would do\n- **Table:** rows and columns\n- **Side by side:** next to each other\n- **Heading:** the first column's name\n- **Leads to:** ends in\n- **Press save:** keep it\n\n</Glossary>\n";
  const HEADS = "| Heading | Before | A | B |\n|---|---|---|---|";
  const FLANGE = `${HEADS}\n| Pipe | glue | uses the flange | a flange and glue |`;
  const PLAIN = `${HEADS}\n| Pipe | glue | glue | tape |`;
  /** Each mark as `key in place`, in page order. */
  const marks = (html: string) =>
    [...doc(html).querySelectorAll(".gl-term")].map((m) => {
      const box = m.closest(".qt-box");
      const where = box ? (box.getAttribute("data-qt-choice") ?? "plain box") : m.closest(".vc-table") ? "table" : m.closest(".vc") ? "chart or label" : m.closest(".q-body") ? "card" : "page";
      return `${m.getAttribute("data-gl-key")} in ${where}`;
    });
  test("the first use is marked in its box, never in the table under it, and later prose has none", () => {
    const html = reader(`## Pipes\n\n${card(FLANGE)}\nThe flange again.\n\n${WORDS}`);
    expect(marks(html)).toEqual(["flange in A"]);
    expect(html.match(/id="gl-tip-/g)).toHaveLength(1);
    // The box's text, the definition aside, is what it was.
    const d = doc(html);
    d.querySelectorAll(".gl-tip").forEach((t) => t.remove());
    expect(d.querySelector('[data-qt-choice="A"] .qt-val')!.textContent).toBe("uses the flange");
  });
  test("a use before the card takes the mark; one in the state before is marked there", () => {
    expect(marks(reader(`## Pipes\n\nA flange first.\n\n${card(FLANGE)}\n${WORDS}`))).toEqual(["flange in page"]);
    expect(marks(reader(`${card(`${HEADS}\n| Pipe | a flange | glue | tape |`)}\n${WORDS}`))).toEqual(["flange in plain box"]);
  });
  test("a word only the hidden table prints, or only the picture's own labels, takes no mark", () => {
    // «Heading» heads the first column, which no box shows: the prose after it gets the mark.
    expect(marks(reader(`${card(PLAIN)}\nA heading, a table, side by side, changed and recommended. It leads to a press: press save.\n\n${WORDS}`))).toEqual([
      "heading in page", "table in page", "side by side in page", "changed in page", "recommended in page", "leads to in page", "press save in page",
    ]);
    expect(marks(reader(`${card(PLAIN)}\n${WORDS}`))).toEqual([]);
  });
  test("a term in an answer's name is no mark inside the button", () => {
    const html = reader(`${card(FLANGE).replace("Keep it", "Keep the flange")}\n${WORDS}`);
    expect(doc(html).querySelectorAll("button .gl-mark")).toHaveLength(0);
    expect(marks(html)).toEqual(["flange in A"]);
  });
  test("a chart takes none, as before, and neither does a card in chat", () => {
    const chart = `<Chart kind="bars" value="Length">\n\n| Part | Length |\n|---|---|\n| flange | 4 |\n| pipe | 9 |\n\n</Chart>\n`;
    const html = reader(`${chart}\nThe flange.\n\n${WORDS}`);
    expect(html).toContain('class="vc-plot"');
    expect(marks(html)).toEqual(["flange in page"]);
    expect(formatWebHtml(`${card(FLANGE)}\n${WORDS}`)).not.toContain("gl-");
  });
  test("Discuss, Explain and a preview read the card without the mark", () => {
    const d = doc(reader(`## Pipes\n\n${card(FLANGE)}\n${WORDS}`));
    const holder = d.createElement("div");
    holder.append(...(peekParts(d.querySelector(":is(h1, h2, h3, h4, h5)")!).body as Element[]));
    expect(holder.querySelector("table")!.textContent).toContain("uses the flange");
    expect(holder.innerHTML).not.toContain("gl-");
    const mark = d.querySelector(".gl-mark")!;
    expect(mark.closest(`[${READER_ONLY_ATTR}]`)).not.toBeNull();
    expect(mark.closest(DISCUSS_TEXT_SKIP)).not.toBeNull();
  });
});

describe("a hover preview", () => {
  test("drops the picture and shows the table", () => {
    expect([...PEEK_QUESTION_TABLE_CHROME]).toEqual([...QUESTION_TABLE_CHROME_CLASSES]);
    for (const cls of QUESTION_TABLE_CHROME_CLASSES) expect(PEEK_STRIP_SELECTOR.split(", ")).toContain(`.${cls}`);
    const d = doc(`${reader(`## Paint\n\n${card()}`)}`);
    const heading = d.querySelector(":is(h1, h2, h3, h4, h5)")!;
    const holder = d.createElement("div");
    holder.append(...(peekParts(heading).body as Element[]));
    expect(holder.querySelectorAll(".qt-box, .qt-head, .vc-table")).toHaveLength(0);
    expect(holder.querySelectorAll("table tr")).toHaveLength(4);
    // What the chart's CSS hides a table by is gone, so the table shows.
    expect(holder.querySelector("table")!.closest(".vc")).toBeNull();
  });
});
