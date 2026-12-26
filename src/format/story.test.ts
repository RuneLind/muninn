/**
 * `<Story>`: what is read from its two tables and what refuses them, the
 * reader's drawing measured on its rendered SVG (`inspectStory` knows nothing
 * of the layout), and every other surface, which has the tables.
 */

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { DISCUSS_TEXT_SKIP } from "../dashboard/views/components/wiki-discuss-text.ts";
import { ID_NOUN_CLASS, peekParts } from "../dashboard/views/components/wiki-ref-links.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { inspectStory, STORIES, type TestStory } from "../test/story-geometry.ts";
import { formatWebHtml, readerCellText } from "../web/web-format.ts";
import { FACT_CHIP_CLASS } from "../wiki/core/live-facts-chip.ts";
import { checkStories } from "../wiki/lint-story.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../wiki/render.ts";
import { formatEmailHtml } from "./email-format.ts";
import { parseBlocks, componentBlocks } from "./markdown-ast.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { readStory, STORY_BUTTON_GAP, STORY_BUTTON_X } from "./story.ts";
import { storyCss } from "./story-view.ts";
import { layoutStory, STORY_BADGE_R, STORY_WIDTH, type StoryLayout } from "./story-layout.ts";
import { textWidthPx } from "./system-map-view.ts";

// Invented stories only.

const table = (head: string, rows: string[]) => [`| ${head} |`, "|---|---|---|", ...rows.map((r) => `| ${r} |`)].join("\n");
const STEPS = ["Boil | You | You boil the water.", "Steep | The pot | The tea steeps.", "Pour | You | You pour a cup."];
const CASES = ["Tea | Boil → Steep → Pour | You wait four minutes.", "Hot water | Boil → Pour | You wait for nothing."];
const block = (steps = STEPS, cases = CASES, title = "A cup of tea") =>
  `<Story${title && ` title="${title}"`}>\n\n${table("Step | Who | What happens", steps)}\n\n${table("Case | Path | In short", cases)}\n\n</Story>\n`;
const markdown = (s: TestStory) =>
  block(s.steps.map((x) => `${x.name} | ${x.who} | ${x.name} happens.`), s.cases.map((c) => `${c.name} | ${c.path.join(" → ")} | ${c.name}, in short.`), s.title);

const pages = new Map([["tea-pot", { name: "tea-pot", relPath: "plans/tea-pot.mdx", title: "The pot" }]]);
const resolve = ((t: string) => pages.get(t.trim().toLowerCase())) as unknown as Parameters<typeof renderWikiHtml>[1];
const reader = (md: string, opts: Partial<Parameters<typeof renderWikiHtml>[2] & object> = {}) => renderWikiHtml(md, resolve, { wiki: "fixture", views: true, readerShapes: true, ...opts });
const doc = (html: string) => {
  const d = new Window().document;
  d.body.innerHTML = `<div class="wiki-article">${html}</div>`;
  return d as unknown as Document;
};
const all = (root: ParentNode, sel: string) => [...root.querySelectorAll(sel)];
const num = (el: Element, a: string) => Number(el.getAttribute(a));
/** The parts of `sel` that `storyCss` shows while case `c` is chosen. */
const shown = (root: ParentNode, sel: string, c: number) => all(root, sel).filter((e) => (e.getAttribute("data-st-on") ?? "").split(" ").includes(String(c)));

/** The drawing in `section`, read back from its SVG; a line's ends are the boxes it touches. */
function drawn(section: Element): StoryLayout {
  const svg = section.querySelector("svg.st-svg")!;
  const boxes = all(svg, ".st-box").map((g) => {
    const r = g.querySelector("rect")!;
    const lines = all(g, ":scope > text").map((t) => ({ text: t.textContent!, y: num(t, "y") }));
    return { name: lines.map((l) => l.text).join(" "), lane: 0, col: 0, x: num(r, "x"), y: num(r, "y"), w: num(r, "width"), h: num(r, "height"), lines };
  });
  const lanes = all(svg, ".st-lane").map((r, i) => {
    const t = all(svg, ".st-who")[i]!;
    return { name: t.textContent!, y: num(r, "y"), h: num(r, "height"), textX: num(t, "x"), textY: num(t, "y") };
  });
  for (const b of boxes) b.lane = lanes.findIndex((l) => b.y >= l.y && b.y < l.y + l.h);
  const paths = all(svg, ".st-lines path").map((p) => p.getAttribute("d")!);
  const near = (a: number, b: number) => Math.abs(a - b) < 1.5;
  const edges = Array.from({ length: paths.length / 2 }, (_, i) => {
    const [d, head] = [paths[2 * i]!, paths[2 * i + 1]!];
    const [x1, y1] = d.match(/[-\d.]+/g)!.map(Number);
    const tip = head.match(/[-\d.]+/g)!.map(Number);
    const from = boxes.find((b) => near(b.x + b.w, x1!) && near(b.y + b.h / 2, y1!));
    const to = boxes.find((b) => near(b.x, tip[2]!) && near(b.y + b.h / 2, tip[3]!));
    return { from: from?.name ?? "?", to: to?.name ?? "?", d, head };
  });
  const textPx = Number(/--st-text:(\d+)px/.exec(svg.getAttribute("style") ?? "")?.[1]);
  return { width: num(svg, "width"), height: num(svg, "height"), textPx, boxes, lanes, edges };
}

describe("the drawing as rendered", () => {
  test.each(STORIES.map((s) => [s.title, s] as const))("%s: no line crosses a box and nothing is hard to read", (_, s) => {
    const section = doc(reader(markdown(s))).querySelector("section.st")!;
    expect(inspectStory(s, drawn(section), textWidthPx, STORY_BADGE_R)).toEqual({ gates: [], soft: [] });
  });

  test.each(STORIES.map((s) => [s.title, s] as const))("%s: each case has its own strong lines, numbers, list and text", (_, s) => {
    const section = doc(reader(markdown(s))).querySelector("section.st")!;
    const edges = drawn(section).edges;
    const strong = all(section, ".st-line");
    expect(strong.map((g) => all(g, "path").map((p) => p.getAttribute("d")!))).toEqual(edges.map((e) => [e.d, e.head]));
    s.cases.forEach((c, i) => {
      const lit = shown(section, ".st-line", i).map((g) => edges[strong.indexOf(g)]!);
      expect(lit.map((e) => `${e.from} → ${e.to}`).sort()).toEqual(c.path.slice(1).map((to, k) => `${c.path[k]} → ${to}`).sort());
      const name = (box: Element) => all(box, ":scope > text").map((t) => t.textContent).join(" ");
      const numbered = shown(section, ".st-num", i).map((g) => [g.querySelector("text")!.textContent, name(g.parentElement!)]);
      expect(numbered.sort()).toEqual(c.path.map((p, k) => [String(k + 1), p]));
      expect(shown(section, ".st-box", i).map(name).sort()).toEqual([...c.path].sort());
      expect(shown(section, ".st-step", i).map((li) => li.textContent)).toEqual(c.path.map((p) => `${p}${p.endsWith("?") ? "" : ":"} ${p} happens.`));
      expect(shown(section, ".st-say", i).map((p) => p.textContent)).toEqual([`${c.name}: ${c.name}, in short.`]);
    });
  });
});

describe("the block", () => {
  test("a hostile name of a story, step, lane or case is text wherever it is written", () => {
    // A cell prints `&lt;` as it stands, so an unescaped `&` shows too.
    const raw = `"><img src=x onerror=a()> & 'q' &lt;`;
    const md = block([`${raw} | ${raw} L | You.`, "Pour | You | You pour."], [`${raw} C | ${raw} → Pour | Short.`], raw.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;"));
    const s = doc(reader(md)).querySelector("section.st")!;
    all(s, ".vc-table").forEach((e) => e.remove());
    // As names: printing a DOM node in a failure takes minutes.
    expect(all(s, "img, [onerror]").map((e) => e.tagName)).toEqual([]);
    expect(s.getAttribute("aria-label")).toBe(raw);
    expect(s.querySelector(".vc-caption")!.textContent).toBe(raw);
    expect(drawn(s).boxes.map((b) => b.name)).toEqual([raw, "Pour"]);
    expect(all(s, ".st-who").map((t) => t.textContent)).toEqual([`${raw} L`, "You"]);
    expect(s.querySelector(".st-pick")!.textContent).toBe(`${raw} C`);
    expect(s.querySelector(".st-name")!.textContent).toBe(`${raw} C: `);
    expect(s.querySelector(".st-step strong")!.textContent).toBe(raw);
  });

  test("a step's number sits on its box's top left corner", () => {
    const boxes = all(doc(reader(markdown(STORIES[0]!))), ".st-box");
    expect(boxes).toHaveLength(8);
    for (const b of boxes) {
      const r = b.querySelector("rect")!;
      const [x, y] = [num(r, "x"), num(r, "y")];
      const numbers = all(b, ".st-num");
      expect(numbers.length).toBeGreaterThan(0);
      for (const g of numbers) {
        const [c, t] = [g.querySelector("circle")!, g.querySelector("text")!];
        expect([num(c, "cx"), num(c, "cy"), num(t, "x"), num(t, "y")]).toEqual([x, y, x, y + 4]);
      }
    }
  });

  test("opens on the first case, with a button per case and the tables one button away", () => {
    const d = doc(reader(block()));
    const s = d.querySelector("section.vc.st")!;
    expect(s.getAttribute("data-st-case")).toBe("0");
    expect(s.getAttribute("aria-label")).toBe("A cup of tea");
    expect(all(s, "button").map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Drawing", "true"], ["Table", "false"], ["Tea", "true"], ["Hot water", "false"]]);
    expect(all(s, ".vc-table table")).toHaveLength(2);
    expect(s.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  test("everything the reader adds is marked, and the rest is the two tables as written", () => {
    const md = `${block()}`;
    const s = doc(reader(md)).querySelector("section.st")!;
    all(s, `[${READER_ONLY_ATTR}]`).forEach((e) => e.remove());
    expect(s.textContent!.replace(/\s+/g, "")).toBe(doc(reader(md, { views: false })).body.textContent!.replace(/\s+/g, ""));
  });

  test("its own words follow the wiki's language", () => {
    const s = doc(reader(block(STEPS, CASES, ""), { language: "no" })).querySelector("section.st")!;
    expect([s.getAttribute("aria-label"), ...all(s, ".vc-btn").map((b) => b.textContent), s.querySelector(".st-cases")!.getAttribute("aria-label")]).toEqual(["Følg ett tilfelle", "Tegning", "Tabell", "Tilfelle"]);
  });

  test("cells are the page's own markdown, and names are compared as they print", () => {
    const steps = ["**Boil** | You | See [[tea-pot]] and `x`.", "Pour | You | You *pour*."];
    const html = reader(block(steps, ["Tea | Boil → **Pour** | Ask [[tea-pot]]."], "[[tea-pot]] &amp; <b>co</b>"));
    const s = doc(html).querySelector("section.st")!;
    expect(all(s, ".st-step a.wiki-link, .st-say a.wiki-link")).toHaveLength(2);
    expect(all(s, ".st-step em")).toHaveLength(1);
    expect(drawn(s).boxes.map((b) => b.name)).toEqual(["Boil", "Pour"]);
    expect(s.getAttribute("aria-label")).toBe("tea-pot & co");
    expect(html).not.toContain("\0");
  });

  test("the list follows the path, not the order of the first table", () => {
    const s = doc(reader(block([STEPS[2]!, STEPS[0]!, STEPS[1]!]))).querySelector("section.st")!;
    expect(shown(s, ".st-step", 0).map((li) => li.querySelector("strong")!.textContent)).toEqual(["Boil", "Steep", "Pour"]);
  });

  test("a fact-check mark in a cell stays on the table and out of the drawing's words", () => {
    const s = doc(reader(block([STEPS[0]!, STEPS[1]!, 'Pour | You | <Fact v="ok" n="1">You pour.</Fact>'], [CASES[0]!, 'Hot water | Boil → Pour | <Fact v="ok" n="2">No wait.</Fact>']))).querySelector("section.st")!;
    expect([all(s, ".st-plot .fc-mark, .st-plot .fc-chip").length, all(s, ".vc-table .fc-mark").length]).toEqual([0, 2]);
    expect(shown(s, ".st-say", 1)[0]!.textContent).toBe("Hot water: No wait.");
  });

  test("right after the status it is the page's picture: decided cards go under it", () => {
    const md = `<StatusRows>\n\n- **Status:** in-flight\n\n</StatusRows>\n\n${block()}\nMore.\n\n<Question id="O1" choices="A|B">\n\n**Green tea?**\n\n</Question>\n\n<DecisionLog>\n\n- **O1** — Green tea? Closed 2026-10-03 (D1).\n- **D1** — Black.\n\n</DecisionLog>\n`;
    const html = reader(md, { question: questionRenderOptionsFor(md, null, true, null) });
    expect(html.indexOf("next-moves")).toBeGreaterThan(html.indexOf("<section class=\"vc st\""));
    expect(html.indexOf("next-moves")).toBeLessThan(html.indexOf("More."));
  });

  test("prose around the tables keeps its place, and a comment between them is no prose", () => {
    const md = block().replace("<Story title=\"A cup of tea\">\n", "$&\nBefore it.\n").replace("| Case |", "<!-- the cases -->\n\n| Case |").replace("\n</Story>", "\nAfter it.\n\n</Story>");
    const html = reader(md);
    expect(html.indexOf("Before it.")).toBeLessThan(html.indexOf("<section"));
    expect(html.indexOf("After it.")).toBeGreaterThan(html.indexOf("</section>"));
    expect(html).toContain("<section");
  });

  test("two stories on a page share no id", () => {
    const d = doc(reader(`${block()}\n${block()}`));
    expect(all(d, "section.st")).toHaveLength(2);
    expect(all(d, "section.st [id], section.st [for]")).toEqual([]);
  });

  test("a glossary marks its terms in the text and leaves the story alone, whose first use may be in a case not shown", () => {
    const d = doc(reader(`# Tea\n\n${block()}\nPour it now.\n\n<Glossary>\n\n- **Pour:** tip the pot\n\n</Glossary>\n`));
    expect(all(d, "section.st .gl-mark")).toEqual([]);
    expect(all(d, ".gl-mark")).toHaveLength(1);
  });

  test("the rules name the classes the reader's own additions carry", () => {
    expect(storyCss(".x")).toContain(`.st-short :is(.${ID_NOUN_CLASS}, .${FACT_CHIP_CLASS}) { display: none; }`);
  });
});

describe("every other surface has the two tables", () => {
  test("a peek and Discuss leave the picture out and show the tables", () => {
    const d = doc(reader(`## The tea\n\n${block()}`));
    const body = d.createElement("div");
    body.append(...peekParts(d.querySelector("h3")!).body);
    expect(all(body, "svg, button, .st, .st-plot, .vc-table")).toEqual([]);
    expect(all(body, "table")).toHaveLength(2);
    all(d, DISCUSS_TEXT_SKIP).forEach((e) => e.remove());
    expect(all(d, ".vc-table table")).toHaveLength(2);
    expect(d.body.textContent).not.toContain("Hot water: ");
  });
  test("chat and email have tables, Telegram and Slack text", () => {
    const tables = (html: string) => html.split("<table").length - 1;
    expect(tables(formatWebHtml(block()))).toBe(2);
    expect(tables(formatEmailHtml(block()))).toBe(2);
    for (const text of [formatTelegramHtml(block()), formatSlackMrkdwn(block())]) {
      expect(text).toContain("You boil the water.");
      expect(text).toContain("Boil → Steep → Pour");
      expect(text).not.toContain("Story");
    }
    for (const out of [formatWebHtml(block()), formatEmailHtml(block())]) expect(out).not.toContain("st-");
  });
  test("the chat's bundle carries none of the view", async () => {
    const built = await Bun.build({ entrypoints: [new URL("../chat/views/components/web-format-browser.ts", import.meta.url).pathname], target: "browser" });
    const js = await built.outputs[0]!.text();
    expect(js).toContain("storyView");
    expect(js).not.toMatch(/st-pick|Follow one case|too-many-lanes/);
  });
});

describe("what is not drawn", () => {
  const faults = (md: string) => {
    const read = readStory(componentBlocks(parseBlocks(md), "Story")[0]!.children, readerCellText);
    return "faults" in read ? read.faults : [];
  };
  const letters = (n: number) => "abcde ".repeat(40).slice(0, n - 1) + "x";
  const wide = (n: number) => "W".repeat(n);
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `S${i} | You | It happens.`);
  const path = (n: number) => Array.from({ length: n }, (_, i) => `S${i}`).join(" → ");
  const oneTable = `<Story>\n\n${table("Step | Who | What", STEPS)}\n\n</Story>\n`;

  // [what is wrong, the page, the message, the row it is on]
  const refused: [string, string, RegExp, number?][] = [
    ["no table", "<Story>\n\nProse.\n\n</Story>\n", /needs two tables.* it has none/],
    ["one table", oneTable, /needs two tables.* it has 1: /],
    ["three tables", block().replace("</Story>", `${table("A | B | C", ["1 | 2 | 3"])}\n\n</Story>`), /it has 3/],
    ["text between the tables", block().replace("| Case |", "Then:\n\n| Case |"), /text between its two tables/],
    ["four columns", block().replace("| What happens |", "| What happens | Why |"), /the first table, the steps, has 4 columns.*step, who, what happens/],
    ["one column", `<Story>\n\n| Step |\n|---|\n| Boil |\n\n${table("Case | Path | In short", CASES)}\n\n</Story>\n`, /the first table, the steps, has 1 column, and it needs three/],
    ["two columns", block().replace("| Path | In short |", "| Path |"), /the second table, the cases, has 2 columns.*case, path, in short/],
    ["a row with two cells", block([STEPS[0]!, "Steep | The pot", STEPS[2]!]), /row 2 of the first table, the steps, has 2 cells/, 1],
    ["a row with four cells", block(STEPS, [CASES[0]!, `${CASES[1]} | more`]), /row 2 of the second table, the cases, has 4 cells/, 1],
    ["no step name", block([" | You | You boil.", ...STEPS.slice(1)]), /row 1 .* nothing in its column 1, step/, 0],
    ["no one who does it", block(["Boil | | You boil.", ...STEPS.slice(1)]), /column 2, who/, 0],
    ["no sentence", block(["Boil | You | ", ...STEPS.slice(1)]), /column 3, what happens/, 0],
    ["no case name", block(STEPS, [CASES[0]!, " | Boil → Pour | Short."]), /column 1, case/, 1],
    ["no path", block(STEPS, [CASES[0]!, "Hot water | | Short."]), /column 2, path/, 1],
    ["no short text", block(STEPS, [CASES[0]!, "Hot water | Boil → Pour | "]), /column 3, in short/, 1],
    ["two cases of one name", block(STEPS, [CASES[0]!, "Tea | Boil → Pour | Short."]), /two cases are called «Tea»/, 1],
    ["an arrow in a step's name", block(["Boil → heat | You | It boils."], ["Tea | Boil → heat | Short."]), /«Boil → heat» has an arrow/, 0],
    ["a path that ends in an arrow", block(STEPS, ["Tea | Boil → Steep → Pour → | Short."]), /«Tea» has an arrow with no step/, 0],
    ["91 characters in short", block(STEPS, [`Tea | Boil → Steep → Pour | ${letters(91)}`]), /«Tea» has 91 characters, and at most 90/, 0],
    ["76 characters of names", block(STEPS, [`${letters(70)} | Boil → Steep | Short.`, `${letters(6)} | Boil → Pour | Short.`]), /76 characters together, and at most 75/],
    ["names too wide", block(STEPS, [`${wide(70)} | Boil → Steep → Pour | Short.`]), /case names are too wide/],
    ["a short text too wide", block(STEPS, [CASES[0]!, `Hot water | Boil → Pour | ${wide(90)}`]), /«Hot water» is too wide/, 1],
    ["nine steps", block(rows(9), [`Tea | ${path(9)} | Short.`]), /has 9 steps, and at most 8/],
    ["six cases", block(STEPS, [CASES[0]!, ..."12345".split("").map((k) => `${k} | Boil → Pour | Short.`)]), /has 6 cases, and at most 5/],
    ["five lanes", block(["a", "b", "c", "d", "e"].map((s) => `${s} | ${s}${s} | It.`), ["Tea | a → b → c → d → e | Short."]), /needs 5 rows in the drawing, and at most 4/],
    ["two steps of one name", block([...STEPS, "Boil | You | Again."]), /two steps are called «Boil»/, 3],
    ["a step the first table lacks", block(STEPS, [CASES[0]!, "Hot water | Boil → Serve | Short."]), /«Hot water» names «Serve», which is no step/, 1],
    ["the wrong arrow", block(STEPS, [CASES[0]!, "Hot water | Boil -> Pour | Short."]), /«Boil -> Pour», which is no step.*with → between/, 1],
    ["a step twice in a path", block(STEPS, [CASES[0]!, "Hot water | Boil → Pour → Boil | Short."]), /«Hot water» goes through «Boil» more than once/, 1],
    ["a step in no path", block(STEPS, [CASES[1]!]), /no case goes through the step «Steep»/, 1],
    ["paths in a circle", block(STEPS, [CASES[0]!, "Back | Pour → Boil | Short."]), /in a circle, Boil → Steep → Pour → Boil/],
    ["a long word", block(["Overcomplicatedly | You | It."], ["Tea | Overcomplicatedly | Short."]), /«Overcomplicatedly» in a step's name is too long.*16 letters/, 0],
    ["a wide lane name", block([`Boil | ${wide(80)} | It.`], ["Tea | Boil | Short."]), /«W+» in the second column is wider/, 0],
    ["a step's name too wide for the drawing", block([`${"warm ".repeat(40)}| You | It.`], [`Tea | ${"warm ".repeat(40)}| Short.`]), /^the step's name «(warm ?)+» is too wide for the drawing, even on two lines: shorten it$/, 0],
    ["step names too wide together", block([..."ABCDEFGH"].map((c) => `${c}MMMMMMM | You | It.`), [`Tea | ${[..."ABCDEFGH"].map((c) => `${c}MMMMMMM`).join(" → ")} | Short.`]), /too wide together: shorten some of AMMMMMMM/],
  ];
  // An object, so that a missing row is not filled with test's `done`.
  test.each(refused.map(([name, md, message, row]) => ({ name, md, message, row })))("$name", ({ md, message, row }) => {
    const found = faults(md);
    expect(found.map((f) => f.message).join("\n")).toMatch(message);
    expect(found.find((f) => message.test(f.message))!.row).toBe(row);
    // The reader has the tables as written: the page it renders without views.
    expect(reader(md)).toBe(reader(md, { views: false }));
  });

  test("each fault is said once per case it is true of", () => {
    const md = block(STEPS, [CASES[0]!, "B | Boil → Serve | Short.", "C | Boil → Serve | Short."]);
    expect(faults(md).map((f) => [f.row, /names «Serve»/.test(f.message)])).toEqual([[1, true], [2, true]]);
  });

  const said = (md: string) => faults(md).map((f) => f.message);
  const two = (first: string, second: string, between = "\n\n") => `<Story>\n\n${first}${between}${second}\n\n</Story>\n`;
  const stepTable = table("Step | Who | What happens", STEPS);
  const caseTable = table("Case | Path | In short", CASES);

  test.each(["Boil -> Steep -> Pour", "Boil, Steep, Pour", "Boil ⟶ Steep ⟶ Pour", "boil → Steep → Pour"])("no step is called unused while a path holds an unknown one: %s", (written) => {
    const unknown = written.startsWith("boil") ? "boil" : written;
    expect(said(block(STEPS, [`Tea | ${written} | Short.`]))).toEqual([
      `the path of «Tea» names «${unknown}», which is no step in the first table: write the step's name letter for letter, with → between two steps`,
    ]);
  });

  const ONE = "needs two tables, first the steps and then the cases, and it has 1: part the two with a blank line, and give each at least one row under its heading";
  test.each([
    ["no blank line between the two", two(stepTable, caseTable, "\n"), ONE],
    ["the second has only its heading", two(stepTable, table("Case | Path | In short", [])), ONE],
    ["none", "<Story>\n\nProse.\n\n</Story>\n", "needs two tables, first the steps and then the cases, and it has none"],
  ])("the number of tables: %s", (_name, md, message) => {
    expect(said(md)).toEqual([message]);
  });

  const SWAPPED = "has its two tables in the wrong order: the steps come first, then the cases";
  test("two tables in the wrong order are one fault, on the first", () => {
    const md = two(caseTable, stepTable);
    const [first] = componentBlocks(parseBlocks(md), "Story")[0]!.children.filter((b) => b.type === "table");
    expect(faults(md).map((f) => [f.message, f.row, f.table?.line])).toEqual([[SWAPPED, undefined, (first as { line?: number }).line]]);
    // A case of one step has no arrow in its path.
    expect(said(two(table("Case | Path | In short", [CASES[0]!, "Cold | Boil | Short."]), stepTable))).toEqual([SWAPPED]);
  });
  test("an arrow in «who» is not a path: the tables are not called swapped", () => {
    const steps = ["Boil | You → me | It boils.", ...STEPS.slice(1)];
    expect(said(block(steps, ["Tea | Boil -> Steep | Short."])).join()).toStartWith("the path of «Tea» names «Boil -> Steep»");
    expect(said(block(["Boil | You → me | It boils."], ["Tea | Boil | Short."]))).toEqual([]);
    // Not even when it leads to a case's name, as long as the paths have arrows.
    expect(said(block(["Boil | You → Tea | It boils.", ...STEPS.slice(1)]))).toEqual([]);
  });
  // Each path in the first table leads to rows of the second, and not the other way too.
  const swapped = (steps: string[], cases: string[]) => said(two(table("Case | Path | In short", cases), table("Step | Who | What happens", steps)));
  test("a story whose «who» are its cases' names stands right", () => {
    expect(said(block(["Apply | Customer → Bank | It.", "Call | Bank → Customer | It."], ["Customer | Apply | Short.", "Bank | Call | Short."]))).toEqual([]);
    expect(said(block(["Apply | Customer → Bank | It.", "Call | Customer → Bank | It."], ["Bank | Apply -> Call | Short."]))).toEqual([
      "the path of «Bank» names «Apply -> Call», which is no step in the first table: write the step's name letter for letter, with → between two steps",
    ]);
  });
  test("swapped tables are named with arrows in the paths, with none, and with one in a «who»", () => {
    expect(swapped(STEPS, CASES)).toEqual([SWAPPED]);
    expect(swapped(STEPS, ["Tea | Boil | Short.", "Hot water | Pour | Short."])).toEqual([SWAPPED]);
    expect(swapped(["Boil | You → me | It.", "Pour | Tea → Hot water | It."], CASES.map((c) => c.replace(" → Steep", "")))).toEqual([SWAPPED]);
  });
  test("tables that read right in both orders are read as they stand", () => {
    const [a, b] = [["Tea | Boil | One.", "Milk | Warm | Two."], ["Boil | Tea | Three.", "Warm | Milk | Four."]];
    expect(said(block(a, b))).toEqual([]);
    expect(said(block(b, a))).toEqual([]);
  });
  test("a swapped story with another fault in its paths has the ordinary list", () => {
    for (const path of ["Boil → Stepe → Pour", "Boil -> Steep -> Pour", "Boil → Pour →"]) {
      const found = swapped(STEPS, [CASES[1]!, `Tea | ${path} | Short.`]);
      expect(found).toContain("the path of «Boil» names «You», which is no step in the first table: write the step's name letter for letter, with → between two steps");
      expect(found).not.toContain(SWAPPED);
    }
  });
  test("a cell that is missing or empty leads to no row, and a table with no rows to none", () => {
    const short = said(two(table("Case | Path | In short", [CASES[0]!, "Cold"]), stepTable));
    expect(short).toEqual(["row 2 of the first table, the steps, has 1 cell, and it needs three (a | inside a cell starts a new one)"]);
    expect(said(two(table("A | B | C", ["Tea | | Short."]), table("A | B | C", [" | You | It."])))).toHaveLength(2);
    const children = componentBlocks(parseBlocks(block()), "Story")[0]!.children;
    const first = children.findIndex((b) => b.type === "table");
    const read = readStory(children.map((b, i) => (i === first ? { ...b, rows: [] } as typeof b : b)), readerCellText);
    expect("faults" in read ? read.faults.map((f) => f.message) : []).toEqual(["the first table, the steps, has no rows"]);
  });

  test.each([["U+00AD", "\u00AD"], ["U+200B", "\u200B"], ["U+FEFF", "\uFEFF"], ["U+2060", "\u2060"], ["U+200E", "\u200E"], ["U+200F", "\u200F"]])("a character that does not print, %s, is dropped from names", (_name, c) => {
    const story = (steps: string[], cases = CASES) => readStory(componentBlocks(parseBlocks(block(steps, cases)), "Story")[0]!.children, readerCellText);
    const read = story([`Bo${c}il | Yo${c}u | It boils.`, ...STEPS.slice(1)]);
    if ("faults" in read) throw new Error(JSON.stringify(read.faults));
    expect(read.layout.boxes.map((b) => b.name)).toEqual(["Boil", "Steep", "Pour"]);
    expect(read.layout.lanes.map((l) => l.name)).toEqual(["You", "The pot"]);
    // At a cell's edge the space beside it goes too, and an accent after it joins its letter.
    expect("faults" in story([`Boil ${c} | You | It boils.`, ...STEPS.slice(1)])).toBe(false);
    expect("faults" in story([`Bre${c}\u0301w | You | It brews.`], ["Tea | Br\u00e9w | Short."])).toBe(false);
    expect(said(block([`${c} | You | It boils.`, ...STEPS.slice(1)]))).toEqual(["row 1 of the first table, the steps, has nothing in its column 1, step"]);
  });

  const DROPPED = [["U+00AD", "\u00AD"], ["U+200B", "\u200B"], ["U+FEFF", "\uFEFF"], ["U+2060", "\u2060"], ["U+200E", "\u200E"], ["U+200F", "\u200F"]] as const;
  test.each(DROPPED)("%s between two spaces leaves one space in a name", (_name, c) => {
    const read = readStory(componentBlocks(parseBlocks(block([`Hot ${c} water | The ${c} pot | It.`, "Steep | The pot | It."], [`Tea ${c} time | Hot water → Steep | Short.`])), "Story")[0]!.children, readerCellText);
    expect("faults" in read ? read.faults : [read.steps[0]!.name, read.cases[0]!.name, read.layout.lanes.map((l) => l.name)]).toEqual(["Hot water", "Tea time", ["The pot"]]);
  });
  test.each(DROPPED)("%s in a wikilink's label is dropped by the reader and the lint", (_name, c) => {
    const md = block([`[[tea-pot|Bo${c}il]] | You | It.`, `[[tea-pot|Hot ${c} water]] | You | It.`], ["Tea | Boil → Hot water | Short."]);
    expect(checkStories({ relPath: "notes/tea.mdx" }, md)).toEqual([]);
    expect(drawn(doc(reader(md)).querySelector("section.st")!).boxes.map((b) => b.name)).toEqual(["Boil", "Hot water"]);
  });
  test.each(DROPPED.flatMap(([name, c]) => [["code", "`", "`"], ["a pill", "<Pill>", "</Pill>"]].map(([kind, open, close]) => ({ name, c, kind, open, close }))))("$name in $kind does not change the width of «In short»", ({ c, open, close }) => {
    const sizes = Array.from({ length: 40 }, (_, i) => i + 30).map((n) => {
      const [plain, split] = ["", c].map((x) => {
        const inner = "mild".repeat(18).slice(0, n).replace(/.{4}/g, `$&${x}`);
        const read = readStory(componentBlocks(parseBlocks(block(STEPS, [`Tea | Boil → Steep → Pour | **mmmmmmmmmmmmmmmmmmmm** ${open}${inner}${close}`])), "Story")[0]!.children, readerCellText);
        return "faults" in read ? read.faults.map((f) => f.message).join() : read.shortPx;
      });
      expect([n, split]).toEqual([n, plain]);
      return plain;
    });
    // The lengths reach more than one size, and one that is refused.
    expect(new Set(sizes).size).toBeGreaterThan(2);
    expect(String(sizes.at(-1))).toContain("is too wide for its line");
  });

  test("a joiner that changes how text prints is kept", () => {
    const [family, zwnj] = ["👨\u200D👩\u200D👧\u200D👦", "Mi\u200Cx"];
    const read = readStory(componentBlocks(parseBlocks(block([`${family} | You | It.`, `${zwnj} | You | It.`], [`Tea | ${family} → ${zwnj} | Short.`])), "Story")[0]!.children, readerCellText);
    expect("faults" in read ? read.faults : read.steps.map((s) => s.name)).toEqual([family, zwnj]);
  });

  test.each([["U+200C", "\u200C"], ["U+200D", "\u200D"]])("a joiner with nothing to join, %s at the edge of a name, is dropped", (_name, c) => {
    const read = readStory(componentBlocks(parseBlocks(block([`${c}Boil | You${c} | It.`, `Hot${c} water | You | It.`], ["Tea | Boil → Hot water | Short."])), "Story")[0]!.children, readerCellText);
    expect("faults" in read ? read.faults : [read.steps.map((s) => s.name), read.layout.lanes.map((l) => l.name)]).toEqual([["Boil", "Hot water"], ["You"]]);
  });

  test("a joiner between two letters stays, whatever unseen sign stood beside it, and one of several", () => {
    for (const joiner of ["\u200C", "\u200D"]) {
      for (const beside of ["\u00AD", "\u200B", "\uFEFF", "\u2060", "\u200E", "\u200F", joiner]) {
        for (const [step, path] of [[`خانه${joiner}${beside}ها`, `خانه${joiner}ها`], [`خانه${joiner}ها`, `خانه${beside}${joiner}ها`]] as const) {
          const read = readStory(componentBlocks(parseBlocks(block([`${step} | You | It.`, "Steep | You | It."], [`Tea | ${path} → Steep | Short.`])), "Story")[0]!.children, readerCellText);
          expect("faults" in read ? read.faults : read.steps[0]!.name).toBe(`خانه${joiner}ها`);
        }
      }
      // At an edge or beside a space it joins nothing, also behind another unseen sign.
      const read = readStory(componentBlocks(parseBlocks(block([`Boil\u00AD${joiner} | You | It.`, `Hot \u200B${joiner}\u200Bwater | You | It.`], ["Tea | Boil → Hot water | Short."])), "Story")[0]!.children, readerCellText);
      expect("faults" in read ? read.faults : read.steps.map((s) => s.name)).toEqual(["Boil", "Hot water"]);
    }
  });

  test("the limits count characters as they print", () => {
    const family = "👨\u200D👩\u200D👧\u200D👦";
    const short = (n: number) => block(STEPS, [`Tea | Boil → Steep → Pour | ${family}${letters(n - 1)}`]);
    expect(said(short(90))).toEqual([]);
    expect(said(short(91))).toEqual(["the last cell of «Tea» has 91 characters, and at most 90 fit on its line above the drawing"]);
    const names = (n: number) => block(STEPS, [`${family}${letters(n - 1)} | Boil → Steep → Pour | Short.`]);
    expect(said(names(75))).toEqual([]);
    expect(said(names(76))).toEqual(["the case names have 76 characters together, and at most 75 fit on the line of buttons"]);
    const word = (n: number) => block([`${family}${"t".repeat(n - 1)} | You | It.`], [`Tea | ${family}${"t".repeat(n - 1)} | Short.`]);
    expect(said(word(16))).toEqual([]);
    expect(said(word(17))).toEqual([`the word «${family}${"t".repeat(16)}» in a step's name is too long for its box: at most 16 letters with up to five steps after each other, 13 with six, 10 with seven and 8 with eight`]);
  });

  test("at the limits it is drawn, each line at a size that fits the estimate", () => {
    const story = (names: string[], short: string) => readStory(componentBlocks(parseBlocks(block(STEPS, names.map((n, i) => `${n} | Boil → ${i ? "" : "Steep → "}Pour | ${short}`))), "Story")[0]!.children, readerCellText);
    // Five names, 75 characters: as many capitals as words in a table's cells have.
    const names = ["When Water Is", "MMMMMM hot now", "Someone waits W", "WWWWW more tea now", "Another pot wai"];
    expect(names.join("").length).toBe(75);
    const read = story(names, `Who ${letters(86)}`);
    if ("faults" in read) throw new Error(JSON.stringify(read.faults));
    const buttons = names.reduce((w, n) => w + textWidthPx(n, read.namePx) + STORY_BUTTON_X, 0) + 4 * STORY_BUTTON_GAP;
    expect(buttons).toBeLessThanOrEqual(STORY_WIDTH);
    expect(textWidthPx(`Who ${letters(86)}`, read.shortPx)).toBeLessThanOrEqual(STORY_WIDTH);
    expect([read.namePx, read.shortPx]).toEqual([11, 12]);
    const plain = story(["Tea"], "You wait.");
    expect("faults" in plain ? null : [plain.namePx, plain.shortPx]).toEqual([13, 14]);
    // Bold is wider, so it takes a smaller size.
    const bold = story(["Tea"], `**${letters(80)}**`);
    expect("faults" in bold ? null : bold.shortPx).toBeLessThan(13);
  });

  test("the space between two case buttons counts in their line's width", () => {
    const sizes = new Set<number>();
    let bySpace = 0;
    // Five names, a letter more each time.
    for (let n = 45; n <= 75; n++) {
      const names = Array.from({ length: 5 }, (_, i) => `${i}${"o".repeat(Math.floor((n + i) / 5) - 1)}`);
      const read = readStory(componentBlocks(parseBlocks(block(STEPS, names.map((c, i) => `${c} | Boil → ${i ? "" : "Steep → "}Pour | Short.`))), "Story")[0]!.children, readerCellText);
      if ("faults" in read) throw new Error(JSON.stringify(read.faults));
      const width = (px: number, spaces: number) => names.reduce((w, c) => w + textWidthPx(c, px) + STORY_BUTTON_X, 0) + spaces * STORY_BUTTON_GAP;
      const fits = (spaces: number) => [13, 12, 11].find((px) => width(px, spaces) <= STORY_WIDTH);
      expect({ n, px: read.namePx }).toEqual({ n, px: fits(4)! });
      sizes.add(read.namePx);
      bySpace += Number(fits(0) !== fits(4)) + Number(fits(5) !== fits(4));
    }
    expect([...sizes].length).toBeGreaterThan(1);
    // Some of them have another size for the space alone.
    expect(bySpace).toBeGreaterThan(1);
  });

  test("the letters the long-word message allows are the ones the layout takes", () => {
    const chain = (cols: number, letters: number) => {
      const names = [..."ABCDEFGH"].slice(0, cols - 1).concat("t".repeat(letters));
      return { steps: names.map((name) => ({ name, who: "You" })), cases: [{ name: "All", path: names }] };
    };
    const [message] = said(block(["Overcomplicatedly | You | It."], ["Tea | Overcomplicatedly | Short."]));
    const [five, six, seven, eight] = /at most (\d+) letters with up to five steps after each other, (\d+) with six, (\d+) with seven and (\d+) with eight$/.exec(message!)!.slice(1).map(Number);
    for (const [cols, max] of [[1, five], [5, five], [6, six], [7, seven], [8, eight]] as [number, number][]) {
      expect([cols, "problems" in layoutStory(chain(cols, max)), layoutStory(chain(cols, max + 1))]).toEqual([cols, false, { problems: [{ code: "long-word", subject: "t".repeat(max + 1) }] }]);
    }
  });

  // [the text, its size]: the letters alone fit at 14.
  test.each([
    ["Mmmm, we warm women when women swim now: list.till/fill.ill/lift.lit tilt.ill/fill.till.i", 14],
    ["Mmmm, we warm women when women swim now: `list.till/fill.ill/lift.lit` `tilt.ill/fill.till.i`", 12],
    ["Wait a week now, or two if it is with them, and then ask us again. Slow, long, all day", 14],
    ['Wait a week now, or two if it is with them, and then ask us again. <Pill tone="warn">Slow</Pill>, <Pill>long</Pill>, <Pill>all day</Pill>', 13],
    // A tag written as code is code, not a pill.
    ["Write `<Pill/><Pill/><Pill/><Pill/>` and the page shows it as you wrote it, not as pills.", 14],
  ] as const)("«In short» counts code and pills at their own width: %s", (short, px) => {
    const read = readStory(componentBlocks(parseBlocks(block(STEPS, [CASES[1]!, `Tea | Boil → Steep → Pour | ${short}`])), "Story")[0]!.children, readerCellText);
    expect("faults" in read ? read.faults : read.shortPx).toBe(px);
  });
});
