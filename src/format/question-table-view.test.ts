import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { PEEK_QUESTION_TABLE_CHROME, PEEK_STRIP_SELECTOR, peekParts } from "../dashboard/views/components/wiki-ref-links.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../wiki/render.ts";
import { QUESTION_TABLE_CHROME_CLASSES } from "./question-table-view.ts";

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

describe("a card stays as it was", () => {
  const plain = (md: string) => expect(reader(md)).not.toContain("qt-");
  test("a package, an overlong row, no table and a table for some answers", () => {
    plain(card("| Part | Price | A | B |\n|---|---|---|---|\n| Brush | $5–9 | ✓ | ✓ |"));
    plain(card(`${HEAD}\n| Door | red | red | blue | green |`));
    plain(card("Prose."));
    plain(card(TABLE, "x", "A|B|C"));
  });
  test("two answers the page shows alike share a column, so neither gets a box", () => {
    plain(card(TABLE, "x", "A|B|**B**"));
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
