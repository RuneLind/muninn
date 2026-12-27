import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { paintPackage, readPackage } from "../dashboard/views/components/wiki-package-picture.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../wiki/render.ts";
import { formatEmailHtml } from "./email-format.ts";
import { parseBlocks } from "./markdown-ast.ts";
import { parseQuestions } from "./question.ts";
import { readQuestionTable } from "./question-table.ts";
import { packageNeeds, rowReader } from "./question-visit.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";

// An invented library only.

const PACK = (rows: string[] = ROWS, extra = "Needs") => [`| Part | Price | Moments changed | ${extra} | A | B |`, "|---|---|---|---|---|---|", ...rows, "| **All** | $9 | 3 | | | |"].join("\n");
const ROWS = ["| 1 Button | $2 | 1 | | ✓ | ✓ |", "| 2 Message, by post | $3 | 2 | 1 | | ✓ |", "| 3 Lamp | $4 | 0 | | | |"];
const HEAD = "| Step | Who | Today | With it | Row |\n|---|---|---|---|---|";
const STEPS = ["| Reserves a book | The reader | Calls the library | Presses a button | 1 |", "| Hears that it is ready | The reader | Nothing | Gets a message | 2 |", "| Finds the book | The librarian | Walks to the shelf | — | |", "| Fetches it | The reader | Asks at the desk | Shows the message | 2 Message, by post |"];
const VISIT = (steps: string[] = STEPS, head = HEAD) => [head, ...steps].join("\n");
const LIST = "- **A — The button:** why\n- **B — Both:** why";
const card = (...parts: string[]) => `<Question id="O1" choices="A|B">\n\n**What do we buy?**\n\n${parts.join("\n\n")}\n\n**Recommendation: A.** why\n\n</Question>\n`;

const render = (md: string, language?: "no") =>
  renderWikiHtml(md, () => undefined, { wiki: "fixture", question: questionRenderOptionsFor(md, language ? ({ language } as never) : null, true, null), views: true });
const doc = (html: string) => {
  const d = new Window().document;
  d.body.innerHTML = `<div class="wiki-article">${html}</div>`;
  return d as unknown as Document;
};
const texts = (d: ParentNode, sel: string) => [...d.querySelectorAll(sel)].map((e) => e.textContent!.replace(/\s+/g, " ").trim());
const why = (md: string, language?: "no") => {
  const d = doc(render(md, language));
  expect(d.querySelectorAll(".qv").length).toBe(0);
  return d.querySelector(".qv-why")?.textContent ?? null;
};
const lists = (d: ParentNode) => ["on", "off"].map((l) => [d.querySelector(`[data-qv-count="${l}"]`)!.textContent, ...texts(d, `[data-qv-list="${l}"]:not([hidden])`)]);

describe("the picture", () => {
  const d = doc(render(card(PACK(), VISIT(), LIST)));
  test("a lane for each who, the steps in the table's order, the recommended row's steps filled", () => {
    expect([...d.querySelectorAll(".qv-lane")].map((l) => [l.getAttribute("aria-label"), ...texts(l, ".qv-name")])).toEqual([
      ["The reader", "Reserves a book", "Hears that it is ready", "Fetches it"],
      ["The librarian", "Finds the book"],
    ]);
    expect([...d.querySelectorAll<HTMLElement>("[data-qv-step]")].map((s) => s.getAttribute("style"))).toEqual(["grid-column:2", "grid-column:3", "grid-column:5", "grid-column:4"]);
    expect(texts(d, ".qv-step.qv-on")).toEqual(["Reserves a book changed"]);
  });
  test("one lane for a who written with other capitals, named as it is first written", () => {
    const d2 = doc(render(card(PACK(), VISIT(STEPS.map((s, i) => (i === 0 ? s : s.replace("The reader", "the Reader")))), LIST)));
    expect([...d2.querySelectorAll(".qv-lane")].map((l) => l.getAttribute("aria-label"))).toEqual(["The reader", "The librarian"]);
    expect(texts(d2, '[data-qv-item="1"] .qv-by')).toEqual(["The reader", "The reader"]);
  });
  test("two lists: today's text and the new one, and what stays", () => {
    expect(lists(d)).toEqual([
      ["1 of 4", "Reserves a book The reader Calls the library → Presses a button (changed by 1 Button)"],
      ["3 of 4", "Hears that it is ready The reader Nothing", "Finds the book The librarian Walks to the shelf", "Fetches it The reader Asks at the desk"],
    ]);
  });
  test("it follows the ticks: none, one, all, and back", () => {
    const picture = d.querySelector("section.qp")!;
    const pkg = readPackage(picture)!;
    const state = (body: string, live = true) => {
      paintPackage(picture, pkg, { choice: null, body }, live, "en");
      return [...lists(d).map((l) => l[0]), texts(d, ".qv-on.qv-step").length, texts(d, "[data-qv-none]:not([hidden])").length, ...texts(d, ".qp-needs p")];
    };
    expect(state("My own mix: nothing")).toEqual(["0 of 4", "4 of 4", 0, 1]);
    expect(state("My own mix: 2 Message, by post")).toEqual(["2 of 4", "2 of 4", 2, 0, "«2 Message, by post» needs «1 Button», which is not ticked. Tick it too"]);
    expect(state("My own mix: 2 Message, by post", false).at(-1)).toBe("«2 Message, by post» needs «1 Button», which is not ticked.");
    expect(state("My own mix: 1 Button · 2 Message, by post · 3 Lamp")).toEqual(["3 of 4", "1 of 4", 3, 0]);
    expect(state("")).toEqual(["1 of 4", "3 of 4", 1, 0]);
  });
  test("each change names the ticked rows that make it, by number when every row has its own, else by name", () => {
    /** What the lines of one list end with: as read out, and as seen. */
    const causes = (rows: string[], cell: string, body: string, language?: "no") => {
      const steps = [STEPS[0]!.replace("| 1 |", `| ${cell} |`), ...STEPS.slice(2, 3)];
      const head = language ? HEAD.replace("With it | Row", "Med det | Rad") : HEAD;
      const d2 = doc(render(card(PACK(rows.map((r) => r.replace(/ \| [12] \| /, " | | ")), "Note").replace("Moments changed", "Faults").replace("| $9 | 3 |", "| $9 | |"), VISIT(steps, head), LIST), language));
      const picture = d2.querySelector("section.qp")!;
      paintPackage(picture, readPackage(picture)!, { choice: null, body: `My own mix: ${body}` }, true, language ?? "en");
      return ["on", "off"].map((l) => {
        const text = d2.querySelector(`[data-qv-item="0"][data-qv-list="${l}"] .qv-text`)!;
        const heard = /\([^)]*\)$/.exec(text.textContent!)?.[0] ?? "";
        text.querySelectorAll(".qv-unseen").forEach((e) => e.remove());
        return [heard, /\([^)]*\)$/.exec(text.textContent!)?.[0] ?? ""];
      });
    };
    const NONE = ["", ""];
    expect(causes(ROWS, "1, 3", "1 Button · 3 Lamp")).toEqual([["(changed by 1 Button, 3 Lamp)", "(changed by 1, 3)"], NONE]);
    expect(causes(ROWS, "1, 3", "2 Message, by post · 3 Lamp")).toEqual([["(changed by 3 Lamp)", "(changed by 3)"], NONE]);
    expect(causes(ROWS, "1, 3", "nothing")).toEqual([NONE, NONE]);
    expect(causes(ROWS, "1, 3", "1 Button", "no")[0]).toEqual(["(endret av 1 Button)", "(endret av 1)"]);
    // One row with no number, or two with the same: a number alone would not say which.
    const named = (third: string) => [ROWS[0]!, ROWS[1]!, ROWS[2]!.replace("3 Lamp", third)];
    expect(causes(named("Lamp"), "1, Lamp", "1 Button · Lamp")[0]).toEqual(["(changed by 1 Button, Lamp)", "(changed by 1 Button, Lamp)"]);
    expect(causes(named("1 Lamp"), "1 Button, 1 Lamp", "1 Lamp")[0]).toEqual(["(changed by 1 Lamp)", "(changed by 1 Lamp)"]);
    expect(causes(named("2b: Lamp & co"), "2b", "2b: Lamp & co")[0]).toEqual(["(changed by 2b: Lamp & co)", "(changed by 2b)"]);
    // «2a» and «2A» are one number.
    const letters = [ROWS[0]!, ROWS[1]!.replace("2 Message, by post", "2a Message"), ROWS[2]!.replace("3 Lamp", "2A Lamp")];
    expect(causes(letters, "1", "1 Button")[0]).toEqual(["(changed by 1 Button)", "(changed by 1 Button)"]);
    // Markup that a name prints is text, in the part that is seen and in the rest.
    const TAG = "<img src=x>";
    expect(causes(named(`3 \`${TAG}\``), "3", `3 ${TAG}`)[0]).toEqual([`(changed by 3 ${TAG})`, "(changed by 3)"]);
    expect(causes(named(`\`${TAG}\``), TAG, TAG)[0]).toEqual([`(changed by ${TAG})`, `(changed by ${TAG})`]);
  });
  test("what a row needs is read out, the reason is the reader's own, and no word in either or in the steps is marked as a term", () => {
    // The recommended answer has row 2 and not row 1, which it needs.
    const lacking = PACK([ROWS[0]!.replace("✓ | ✓", " | ✓"), ROWS[1]!.replace(" | ✓ |", "✓ | ✓ |"), ROWS[2]!]);
    const terms = ["ticked", "stays", "picture", "Lamp"];
    const d2 = doc(render(`${card(lacking, VISIT(), VISIT(), LIST)}\n<Glossary>\n\n${terms.map((t) => `- **${t}:** a word`).join("\n")}\n\n</Glossary>\n`));
    expect([texts(d2, ".qp-needs"), texts(d2, ".qv").join().includes("Stays"), texts(d2, ".qv-why").join().includes("picture")]).toEqual([["«2 Message, by post» needs «1 Button», which is not ticked."], true, true]);
    expect(texts(d2, ".gl-mark .gl-term")).toEqual(["Lamp"]);
    expect(d2.querySelector(".qp-needs")!.getAttribute("role")).toBe("status");
    expect(d2.querySelector(".qv-why")!.hasAttribute(READER_ONLY_ATTR)).toBe(true);
  });
  test("one button for each row that is missing, and its name says which", () => {
    const rows = ["| 1 Button | $2 | 1 | | ✓ | ✓ |", "| 2 Message, by post | $3 | 2 | 1, 4 | | ✓ |", "| 3 Lamp | $2 | 0 | 1 | | |", "| 4 Shelf | $1 | 0 | 1 | | |", "| 5 Rug | $1 | 0 | 1 | | |"];
    const said = (body: string, language?: "no") => {
      const d2 = doc(render(card(PACK(rows, language ? "Trenger" : "Needs"), LIST), language));
      const picture = d2.querySelector("section.qp")!;
      paintPackage(picture, readPackage(picture)!, { choice: null, body }, true, language ?? "en");
      const buttons = [...d2.querySelectorAll("[data-qp-need]")];
      return [texts(d2, ".qp-needs p"), buttons.map((b) => [b.getAttribute("data-qp-need"), b.textContent, b.getAttribute("aria-label")])];
    };
    const one = ["0", "Tick it too", "Tick it too: 1 Button"];
    expect(said("My own mix: 2 Message, by post")).toEqual([
      ["«2 Message, by post» needs «1 Button», which is not ticked. Tick it too", "«2 Message, by post» needs «4 Shelf», which is not ticked. Tick it too"],
      [one, ["3", "Tick it too", "Tick it too: 4 Shelf"]],
    ]);
    expect(said("My own mix: 2 Message, by post · 3 Lamp")).toEqual([
      ["«2 Message, by post» and «3 Lamp» need «1 Button», which is not ticked. Tick it too", "«2 Message, by post» needs «4 Shelf», which is not ticked. Tick it too"],
      [one, ["3", "Tick it too", "Tick it too: 4 Shelf"]],
    ]);
    expect(said("My own mix: 3 Lamp · 4 Shelf · 5 Rug")).toEqual([["«3 Lamp», «4 Shelf» and «5 Rug» need «1 Button», which is not ticked. Tick it too"], [one]]);
    expect(said("Mitt eget utvalg: 3 Lamp · 4 Shelf", "no")).toEqual([["«3 Lamp» og «4 Shelf» trenger «1 Button», som ikke er krysset av. Kryss av den også"], [["0", "Kryss av den også", "Kryss av den også: 1 Button"]]]);
  });
  test("both tables stand under the picture, once", () => {
    expect(d.querySelectorAll("table")).toHaveLength(2);
    expect(d.querySelectorAll(".qp .vc-table table")).toHaveLength(2);
    expect(d.querySelectorAll(".qv-why")).toHaveLength(0);
  });
  test("links and markup work in a step, and text is escaped", () => {
    const html = render(card(PACK(), VISIT([STEPS[0]!.replace("Presses a button", "[Presses](https://example.com) <b>"), ...STEPS.slice(1)]), LIST));
    const now = doc(html).querySelector('[data-qv-item="0"] .qv-now')!;
    expect([now.querySelector("a")!.textContent, now.querySelector("b"), now.textContent]).toEqual(["Presses", null, "Presses <b>"]);
  });
  test("the visit first, words between, and Norwegian", () => {
    const no = PACK(ROWS, "Trenger").replace("Price", "Pris").replace("Moments changed", "Øyeblikk endret");
    const d2 = doc(render(card(VISIT(STEPS, HEAD.replace("Step | Who | Today | With it | Row", "Steg | Hvem | I dag | Med det | Rad")), "Between them.", no, LIST), "no"));
    expect([d2.querySelector(".qv-title")!.textContent, texts(d2, ".qv-h")]).toEqual(["Ett besøk, steg for steg", ["Endres 1 av 4", "Blir som i dag 3 av 4"]]);
    expect(d2.querySelectorAll("table")).toHaveLength(2);
    const said = d2.querySelector(".q-body")!.textContent!;
    expect(said.indexOf("Between them.")).toBeLessThan(said.indexOf("Velg en pakke"));
  });
  test("a step two rows change is one step: the box then says no sum of the rows' own counts", () => {
    const rows = [ROWS[0]!, ROWS[1]!.replace("| 2 | 1 |", "| 2 | |"), ROWS[2]!];
    const one = doc(render(card(PACK(rows), VISIT(), LIST)));
    expect(texts(one, ".qp-count")).toEqual(["1 of 3 moments changed"]);
    const shared = [ROWS[0]!, ROWS[1]!.replace("| 2 | 1 |", "| 3 | |"), ROWS[2]!];
    const steps = [STEPS[0]!.replace("| 1 |", "| 1, 2 |"), ...STEPS.slice(1)];
    const two = doc(render(card(PACK(shared).replace("| $9 | 3 |", "| $9 | 4 |"), VISIT(steps), LIST)));
    expect([texts(two, ".qp-count"), texts(two, ".qv-n")]).toEqual([[], ["1 of 4", "3 of 4"]]);
  });
});

describe("which rows a cell names", () => {
  const PARTS = ["1 Button", "2. Message", "2b: Lamp", "Shelf"];
  const TRIO = ["Message", "Email", "message, email", "3 Lamp"];
  const DOTS = ["1.1 Button", "1.2 Message", "1.2.3) Lamp"];
  // What the cell names, in its order: a row, or «?» with what was said for none, «??» for several.
  const CASES: [string, string[], string, string[]][] = [
    ["nothing, or a dash", PARTS, "", []],
    ["a dash", PARTS, "—", []],
    ["whole names and numbers, each row once", PARTS, "Shelf, 1, 2, 1 Button", ["Shelf", "1 Button", "2. Message"]],
    ["a number is not the start of a longer one", ["1 Button", "10 Message"], "10, 1", ["10 Message", "1 Button"]],
    ["a number with a letter", PARTS, "2B", ["2b: Lamp"]],
    ["a number with a capital letter in the row", ["2B Lamp"], "2b", ["2B Lamp"]],
    ["a number with the sign after it", PARTS, "2., 1), 2b:", ["2. Message", "1 Button", "2b: Lamp"]],
    ["a number in parts", DOTS, "1.1, 1.2, 1.2.3, 1.2.", ["1.1 Button", "1.2 Message", "1.2.3) Lamp"]],
    ["1 is not 1.2", ["Button", "1.2 Message"], "1", ["?1"]],
    ["1 beside 1.5", ["1 Button", "1.5 Message"], "1", ["1 Button"]],
    ["1.2 is not 1.2.3", ["1.2.3 Lamp"], "1.2", ["?1.2"]],
    ["1 is not 1.12kg", ["1.12kg Flour"], "1", ["?1"]],
    ["1 is not 1.1, 1.5kg, 1:30, 1-2 or 1/2", ["1.1 Button", "1.5kg Flour", "1:30 Slot", "1-2 Lamp", "1/2 Rug"], "1", ["?1"]],
    ["1 is not 1:30", ["1:30 Slot"], "1", ["?1"]],
    ["1 is not 1/2", ["1/2 Rug"], "1", ["?1"]],
    ["a sign with no space after it", ["1.Button", "2)Message"], "1, 2", ["1.Button", "2)Message"]],
    ["capitals do not matter", PARTS, "shelf, 1 BUTTON", ["Shelf", "1 Button"]],
    ["the one written exactly so wins", ["Button", "button"], "button", ["button"]],
    ["and with none written so it is several", ["Button", "button"], "BUTTON", ["??BUTTON"]],
    ["a number two rows have", ["1 Button", "1) Message"], "1", ["??1"]],
    ["a whole name before a number", ["2 Message", "2"], "2", ["2"]],
    ["the longest name wins", ["Button", "Button, big", "big"], "Button, big, Button, Lamp", ["Button, big", "Button", "?Lamp"]],
    ["the longest name wins, in other capitals too", ["Button", "Button, Big, red"], "1, button, big, RED, Button", ["?1", "Button, Big, red", "Button"]],
    ["the start of a longer name is no row", ["Button", "Button, big, red"], "Button, big", ["Button", "?big"]],
    ["several, for a name with a comma", ["Button, big", "button, big"], "BUTTON, big, 7", ["??BUTTON, big", "?7"]],
    ["the start of a name does not take the row after it", ["a, a, b", "a"], "a, a, a, b", ["a", "a, a, b"]],
    ["two rows written exactly so win over a longer one", TRIO, "Message, Email", ["Message", "Email"]],
    ["and the longer one when that is written exactly so", TRIO, "message, email", ["message, email"]],
    ["two ways in other capitals is several", TRIO, "MESSAGE, EMAIL", ["??MESSAGE, EMAIL"]],
    ["two ways, and only half of it written exactly so", TRIO, "Message, email", ["??Message, email"]],
    ["a doubt leaves the names beside it", TRIO, "3, MESSAGE, EMAIL, 3 lamp", ["3 Lamp", "??MESSAGE, EMAIL"]],
    ["a number does not take the exact names beside it", TRIO, "Message, Email, 3", ["Message", "Email", "3 Lamp"]],
    ["a name in other capitals that is also a number", ["2b", "2B Lamp"], "2B", ["??2B"]],
    ["two rows with one name", ["Lamp", "Lamp"], "Lamp", ["??Lamp"]],
    ["the longest name does not leave the rest unread", ["a", "a, b", "b, c"], "a, b, c", ["a", "b, c"]],
    ["a space before the comma", PARTS, "1 , 2", ["1 Button", "2. Message"]],
    ["a space before the comma in the row's own name", ["Button , big", "Lamp"], "Button, big, Lamp", ["Button , big", "Lamp"]],
    ["a name that begins inside another is no way of its own", ["a, b", "c", "b, c"], "A, b, c", ["a, b", "c"]],
    ["a number with a sign is not the row that is the number alone", ["1", "1 Button"], "1.", ["??1."]],
  ];
  for (const [name, names, cell, expected] of CASES) {
    test(name, () => {
      const { rows, unknown } = rowReader(names)(cell);
      const inOrder = [...rows.map((r) => names[r]!), ...unknown.map((u) => `${u.why === "none" ? "?" : "??"}${u.said}`)];
      expect(inOrder.sort()).toEqual([...expected].sort());
      expect(rows.map((r) => names[r]!)).toEqual(expected.filter((e) => !e.startsWith("?")));
    });
  }
  test("20 commas are read, and 21 are too many for any names", () => {
    const cell = (commas: number) => Array(commas + 1).fill("a").join(", ");
    for (const names of [["a"], ["a", `${"a, ".repeat(15)}b`]]) {
      expect(rowReader(names)(cell(20))).toEqual({ rows: [0], unknown: [] });
      expect(rowReader(names)(cell(21))).toEqual({ rows: [], unknown: [{ said: "21", why: "long" }] });
    }
  });
  test("a name that nearly fits from every comma is quick", () => {
    const names = [`${"a, ".repeat(1500)}b`, ...Array.from({ length: 99 }, (_, i) => `Part ${i}`)];
    const read = rowReader(names);
    const cell = Array(1501).fill("a").join(", ");
    const start = performance.now();
    for (const _ of names) read(cell);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe("a table with no picture says why", () => {
  const NOT = "Shown as a table and not as a picture: ";
  const step = (i: number, from: string, to: string) => VISIT(STEPS.map((s, k) => (k === i ? s.replace(from, to) : s)));
  const row = (i: number, from: string, to: string) => PACK(ROWS.map((s, k) => (k === i ? s.replace(from, to) : s)));
  // Two rows change the first step: three steps change, and the rows added up are four.
  const SHARED = (total: string) => PACK([ROWS[0]!, ROWS[1]!.replace("| 2 | 1 |", "| 3 | |"), ROWS[2]!]).replace("| $9 | 3 |", `| $9 | ${total} |`);
  const SHARED_VISIT = step(0, "| 1 |", "| 1, 2 |");
  const CASES: [string, string, string][] = [
    ["a name that is no row", card(PACK(), step(0, "| 1 |", "| 7 |"), LIST), "the step «Reserves a book» names «7», which is no row of the package"],
    ["the total is no row", card(PACK(), step(0, "| 1 |", "| All |"), LIST), "the step «Reserves a book» names «All», which is no row of the package"],
    ["a number two rows begin with", card(PACK([ROWS[0]!, ROWS[1]!, ROWS[2]!.replace("3 Lamp", "1 Lamp")], "Note"), VISIT(), LIST), "the step «Reserves a book» names «1», which fits more than one row: «1 Button» or «1 Lamp»"],
    ["a count that is more", card(row(0, "| $2 | 1 |", "| $2 | 2 |"), VISIT(), LIST), "the row «1 Button» says 2 under «Moments changed», and the steps give 1"],
    ["a count that is empty", card(row(0, "| $2 | 1 |", "| $2 | |"), VISIT(), LIST), "the row «1 Button» says 0 under «Moments changed», and the steps give 1"],
    ["a row, and a dash for the new text", card(PACK(), step(0, "Presses a button", "—"), LIST), "the step «Reserves a book» has a row under «Row», and no new text under «With it»"],
    ["a row, and no new text", card(PACK(), step(0, "Presses a button", ""), LIST), "the step «Reserves a book» has a row under «Row», and no new text under «With it»"],
    ["a row, and a dash in both columns", card(PACK(), step(0, "Calls the library | Presses a button", "— | —"), LIST), "the step «Reserves a book» has a row under «Row», and no new text under «With it»"],
    ["a row, and today's text again", card(PACK(), step(0, "Presses a button", "**Calls**  the [library](https://example.com)"), LIST), "the step «Reserves a book» has a row under «Row», and the same text under «Today» and «With it»"],
    ["a name that can be read in two ways", card(PACK([ROWS[0]!, ROWS[1]!, ROWS[2]!.replace("3 Lamp", "message, by"), ROWS[2]!.replace("3 Lamp", "Message"), ROWS[2]!.replace("3 Lamp", "By")], "Note").replace("$9", "$17"), step(0, "| 1 |", "| MESSAGE, BY |"), LIST), "the step «Reserves a book» names «MESSAGE, BY», which fits more than one row: «message, by» or «Message» + «By»"],
    ["too many commas under Row", card(PACK(), step(0, "| 1 |", `| 1${", 1".repeat(21)} |`), LIST), "the step «Reserves a book» has 21 commas under «Row», and 20 is the most"],
    ["too many commas under Needs", card(row(1, "| 2 | 1 |", `| 2 | 1${", 1".repeat(21)} |`), VISIT(), LIST), "the row «2 Message, by post» has 21 commas under «Needs», and 20 is the most"],
    ["new text, and no row", card(PACK(), step(2, "| — | |", "| Finds it lit | |"), LIST), "the step «Finds the book» has new text under «With it», and no row under «Row» that changes it"],
    ["new text, and a dash for the row", card(PACK(), step(2, "| — | |", "| Finds it lit | — |"), LIST), "the step «Finds the book» has new text under «With it», and no row under «Row» that changes it"],
    ["a comma too many under Row", card(PACK(), step(0, "| 1 |", "| 1, |"), LIST), "the step «Reserves a book» has a comma too many under «Row»"],
    ["a comma too many under Needs", card(row(1, "| 2 | 1 |", "| 2 | 1,, |"), VISIT(), LIST), "the row «2 Message, by post» has a comma too many under «Needs»"],
    ["a wrong total", card(PACK().replace("| $9 | 3 |", "| $9 | 9 |"), VISIT(), LIST), "the total «All» says 9 under «Moments changed», and 3 would be right"],
    ["a total that is no number", card(PACK().replace("| $9 | 3 |", "| $9 | many |"), VISIT(), LIST), "the total «All» says many under «Moments changed», and 3 would be right"],
    ["a wrong total, when two rows share a step", card(SHARED("9"), SHARED_VISIT, LIST), "the total «All» says 9 under «Moments changed», and right would be 3, the steps that change, or 4, the rows added up"],
    ["one step", card(PACK(), VISIT(STEPS.slice(0, 1)), LIST), "it has fewer than two steps"],
    ["31 steps", card(PACK(), VISIT(Array(31).fill(STEPS[2]!)), LIST), "it has 31 steps, and 30 is the most"],
    ["no who", card(PACK(), step(2, "The librarian", ""), LIST), "the step «Finds the book» does not say who does it"],
    ["no name", card(PACK(), step(2, "Finds the book", ""), LIST), "step 3 has no name"],
    ["a need that is no row", card(row(1, "| 2 | 1 |", "| 2 | a ladder |"), VISIT(), LIST), "the row «2 Message, by post» needs «a ladder», which is no row of the package"],
    ["a need of itself", card(row(1, "| 2 | 1 |", "| 2 | 2 |"), VISIT(), LIST), "the row «2 Message, by post» needs itself"],
    ["a cell too many", card(PACK(), step(2, "| — | |", "| — | | x |"), LIST), "the step «Finds the book» has more cells than there are headings"],
    ["a cell too many, and no name", card(PACK(), step(2, "Finds the book | The librarian | Walks to the shelf | — | |", " | The librarian | Walks to the shelf | — | | x |"), LIST), "step 3 has more cells than there are headings"],
    ["no package", card("| Part | A | B |\n|---|---|---|\n| Lamp | red | blue |", VISIT(), LIST), "the card has no package to tick: a table with ✓ under the answers, one price for each row and a total"],
    ["no answer table at all", card(VISIT(), LIST), "the card has no package to tick: a table with ✓ under the answers, one price for each row and a total"],
  ];
  for (const [name, md, reason] of CASES) {
    test(name, () => {
      expect(why(md)).toBe(`${NOT}${reason}.`);
      const d = doc(render(md));
      // The table stands on the page, right above the reason, and the package keeps its picture.
      expect(d.querySelector(".qv-why")!.previousElementSibling!.querySelector("table") ?? d.querySelector(".qv-why")!.previousElementSibling!.matches("table")).toBeTruthy();
      expect(d.querySelectorAll(".qp")).toHaveLength(name.startsWith("no package") || name.startsWith("no answer") ? 0 : 1);
    });
  }
  test("in Norwegian", () => {
    expect(why(card(PACK(), step(0, "| 1 |", "| 7 |"), LIST), "no")).toBe("Vist som tabell og ikke som tegning: steget «Reserves a book» viser til «7», som ikke er en rad i pakken.");
  });
  test("in Norwegian: a step that contradicts itself, and a cell too many", () => {
    const head = HEAD.replace("With it | Row", "Med det | Rad");
    const said = (i: number, from: string, to: string) => why(card(PACK(), step(i, from, to).replace(HEAD, head), LIST), "no")!.replace("Vist som tabell og ikke som tegning: ", "");
    expect(said(0, "Presses a button", "—")).toBe("steget «Reserves a book» har en rad under «Rad», og ingen ny tekst under «Med det».");
    expect(said(0, "Presses a button", "Calls the library")).toBe("steget «Reserves a book» har en rad under «Rad», og samme tekst under «Today» og «Med det».");
    expect(said(2, "| — | |", "| Finds it lit | |")).toBe("steget «Finds the book» har ny tekst under «Med det», og ingen rad under «Rad» som endrer det.");
    expect(said(2, "| — | |", "| — | | x |")).toBe("steget «Finds the book» har flere celler enn det er overskrifter.");
  });
  test("in Norwegian: the total, and a comma too many", () => {
    const said = (...parts: string[]) => why(card(...parts, LIST), "no")!.replace("Vist som tabell og ikke som tegning: ", "");
    expect(said(PACK().replace("| $9 | 3 |", "| $9 | 9 |"), VISIT())).toBe("summen «All» sier 9 under «Moments changed», og 3 ville vært riktig.");
    expect(said(SHARED("9"), SHARED_VISIT)).toBe("summen «All» sier 9 under «Moments changed», og riktig ville vært 3, stegene som endres, eller 4, radene lagt sammen.");
    expect(said(PACK(), step(0, "| 1 |", "| 1, |"))).toBe("steget «Reserves a book» har et komma for mye under «Row».");
    expect(said(row(1, "| 2 | 1 |", "| 2 | 1, |"), VISIT())).toBe("raden «2 Message, by post» har et komma for mye under «Needs».");
    expect(said(PACK(), step(0, "| 1 |", `| 1${", 1".repeat(21)} |`))).toBe("steget «Reserves a book» har 21 komma under «Row», og 20 er det meste.");
    expect(said(PACK([ROWS[0]!, ROWS[1]!, ROWS[2]!.replace("3 Lamp", "1 Lamp")], "Note"), VISIT())).toBe("steget «Reserves a book» viser til «1», som passer på flere rader: «1 Button» eller «1 Lamp».");
  });
  test("a total may be the steps that change, the rows added up, or nothing", () => {
    for (const total of ["3", "4", "**4**", "", "—"]) expect([total, doc(render(card(SHARED(total), SHARED_VISIT, LIST))).querySelectorAll(".qv").length]).toEqual([total, 1]);
  });
  test("a visit after the first says so under its own table, and the first is read as before", () => {
    const second = `${NOT}this card already has a visit, so this table is not drawn.`;
    const other = VISIT(STEPS.slice(0, 2));
    const both = doc(render(card(PACK(), VISIT(), other, "Between.", other, LIST)));
    expect([both.querySelectorAll(".qv").length, ...texts(both, ".qv-why")]).toEqual([1, second, second]);
    for (const p of both.querySelectorAll(".qv-why")) expect(p.previousElementSibling!.textContent).toContain("Hears that it is ready");
    expect(both.querySelectorAll("table")).toHaveLength(4);
    const broken = doc(render(card(PACK(), step(0, "| 1 |", "| 7 |"), VISIT(), LIST)));
    expect([broken.querySelectorAll(".qv").length, ...texts(broken, ".qv-why")]).toEqual([0, `${NOT}the step «Reserves a book» names «7», which is no row of the package.`, second]);
    expect(texts(doc(render(card(PACK(), VISIT(), other, LIST), "no")), ".qv-why")).toEqual(["Vist som tabell og ikke som tegning: kortet har alt et besøk, så denne tabellen blir ikke tegnet."]);
  });
  test("both visits before the package: the drawn one stands below the other, and the sentence points nowhere", () => {
    const d = doc(render(card(VISIT(), VISIT(STEPS.slice(0, 2)), PACK(), LIST)));
    const order = [...d.querySelectorAll(".qv-why, .qv")].map((e) => (e.matches(".qv") ? "drawn" : e.textContent));
    expect(order).toEqual([`${NOT}this card already has a visit, so this table is not drawn.`, "drawn"]);
  });
  test("a wrong need beside a visit with a fault of its own: the visit's reason is the one that is shown", () => {
    const d = doc(render(card(row(1, "| 2 | 1 |", "| 2 | 1, 9 |"), VISIT(STEPS.slice(0, 1)), LIST)));
    expect(texts(d, ".qv-why")).toEqual([`${NOT}it has fewer than two steps.`]);
  });
  test("a step with no row and the same text in both columns is drawn", () => {
    expect(doc(render(card(PACK(), step(2, "| — | |", "| **Walks** to the shelf | |"), LIST))).querySelectorAll(".qv-step")).toHaveLength(4);
  });
  test("30 steps are drawn", () => {
    expect(doc(render(card(PACK(ROWS, "Note").replace("Moments changed", "Faults"), VISIT(Array(30).fill(STEPS[2]!)), LIST))).querySelectorAll(".qv-step")).toHaveLength(30);
  });
});

describe("what is left as it was", () => {
  test("another table, and one after the answers, is no visit", () => {
    for (const parts of [[PACK(), VISIT(STEPS, HEAD.replace("Row", "Note")), LIST], [PACK(), VISIT(STEPS.map((s) => `${s} x |`), "| Step | Who | Today | With it | Row | Note |\n|---|---|---|---|---|---|"), LIST], [PACK(), LIST, VISIT()]]) {
      const d = doc(render(card(...parts)));
      expect([d.querySelectorAll(".qv, .qv-why").length, d.querySelectorAll(".qp").length, d.querySelectorAll("table").length]).toEqual([0, 1, 2]);
    }
  });
  test("a column Needs that holds words is only text, and with rows it works without a visit", () => {
    expect(doc(render(card(PACK([ROWS[0]!, ROWS[1]!.replace("| 2 | 1 |", "| 2 | a ladder |"), ROWS[2]!]), LIST))).querySelectorAll(".qp-needs").length).toBe(0);
    expect(doc(render(card(PACK(), LIST))).querySelectorAll(".qp-needs").length).toBe(1);
  });
  test("without a visit: a wrong need beside a right one is said under the package, and the right one works", () => {
    const needs = (a: string, b: string, c: string) => PACK([ROWS[0]!.replace("| 1 | |", `| 1 | ${a} |`), ROWS[1]!.replace("| 2 | 1 |", `| 2 | ${b} |`), ROWS[2]!.replace("| 0 | |", `| 0 | ${c} |`)]);
    const read = (table: string, language?: "no") => {
      const d = doc(render(card(table, LIST), language));
      return [readPackage(d.querySelector("section.qp")!)!.needs ?? null, texts(d, ".qp + .qv-why"), d.querySelectorAll(".qv-why").length];
    };
    expect(read(needs("", "1", "9"))).toEqual([[[], [0], []], ["The row «3 Lamp» needs «9», which is no row of the package."], 1]);
    expect(read(needs("", "1, 9", ""), "no")).toEqual([[[], [0], []], ["Raden «2 Message, by post» trenger «9», som ikke er en rad i pakken."], 1]);
    expect(read(needs("", "1,", ""))).toEqual([[[], [0], []], ["The row «2 Message, by post» has a comma too many under «Needs»."], 1]);
    expect(read(needs("", "1, 2", ""))).toEqual([[[], [0], []], ["The row «2 Message, by post» needs itself."], 1]);
    expect(read(needs("", "2", ""))).toEqual([null, ["The row «2 Message, by post» needs itself."], 1]);
    // A cell too long to read is no words when it names a row, and is needed for nothing.
    const long = (name: string) => Array(22).fill(name).join(", ");
    expect(read(needs("", long("1"), ""))).toEqual([null, ["The row «2 Message, by post» has 21 commas under «Needs», and 20 is the most."], 1]);
    expect(read(needs("", long("a rope"), ""))).toEqual([null, [], 0]);
    // A name that fits several rows is no words either.
    const twice = PACK([ROWS[0]!, ROWS[1]!.replace("| 2 | 1 |", "| 2 | LAMP |"), ROWS[2]!.replace("3 Lamp", "Lamp"), "| lamp | $0 | 0 | | | |"]);
    expect(read(twice)).toEqual([null, ["The row «2 Message, by post» needs «LAMP», which fits more than one row: «Lamp» or «lamp»."], 1]);
    // No cell names a row: words, and a number that is none.
    expect(read(needs("", "a ladder, a rope,", "9"))).toEqual([null, [], 0]);
    expect(read(needs("", "1", "2"))).toEqual([[[], [0], [1]], [], 0]);
  });
  test("120 rows that need themselves: a hundred are told, and how many more, in both languages", () => {
    const rows = Array.from({ length: 120 }, (_, i) => `| ${i + 1} Part | $1 | 0 | ${i + 1} | ✓ | ✓ |`);
    const { faults } = packageNeeds(readQuestionTable(parseBlocks(PACK(rows).replace("$9 | 3", "$120 | ")), ["A", "B"], (raw) => raw), (raw) => raw);
    expect([faults.length, faults[99]!.en]).toEqual([101, "the row «100 Part» needs itself"]);
    expect([faults[100]!.en, faults[100]!.no]).toEqual(["more mistakes under «Needs»: 20", "flere feil under «Needs»: 20"]);
  });
  test("the visit adds nothing to the card's other parts", () => {
    const body = (md: string) => {
      const d = doc(render(md));
      d.querySelectorAll(".qv, .vc-table table:nth-of-type(2)").forEach((e) => e.remove());
      return [d.querySelector(".qt-boxes")!.outerHTML, d.querySelector(".qp-rows")!.outerHTML, d.querySelector(".qp-sum")!.outerHTML, d.querySelector(".q-body ul:last-of-type")!.outerHTML];
    };
    expect(body(card(PACK(), VISIT(), LIST))).toEqual(body(card(PACK(), LIST)));
  });
  test("chat, Telegram, Slack and email show the tables as tables", () => {
    const md = card(PACK(), VISIT(), LIST);
    expect(formatWebHtml(md).match(/<table/g)).toHaveLength(2);
    expect(formatWebHtml(md)).not.toContain("qv");
    for (const out of [formatTelegramHtml(md), formatSlackMrkdwn(md), formatEmailHtml(md)]) {
      expect(out).toContain("Walks to the shelf");
      expect(out).not.toContain("qv");
    }
  });
  test("the hashed text holds the table, so a card that gets one is a new wording", () => {
    const hash = (md: string) => parseQuestions(parseBlocks(md))[0]!.hashInput;
    expect(hash(card(PACK(), VISIT(), LIST))).toContain("Walks to the shelf");
  });
});
