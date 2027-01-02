/** Finding the points in the drawn text, the marks and the folds: on what marked makes of the same file `pointsOf` reads. */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { Marked } from "marked";
import { MAX_POINT_CHARS, pointsOf } from "../../../summaries/compare/points.ts";
import { escHtml } from "./escape.ts";
import { CUT_AT, findPoints, textBlocks } from "./sum-new-find.ts";
import { paint } from "./sum-new-paint.ts";
import { countsText, foldText, mostFrom, newShare, shortDay, type NewPoint, type OlderPointShown } from "./sum-new-words.ts";

const markdown = new Marked({ renderer: { html: (t) => escHtml(t.raw) } });
const A = "The harbour pump needs a new seal before the winter comes";
const B = "Every second boat in the harbour waits for the same crane";
const C = "The lighthouse keeper writes down each ship that goes by";
const D = "Nobody knows who painted the quay green in the first place";

function drawn(md: string): HTMLElement {
  const { document } = new Window();
  document.body.innerHTML = markdown.parse(md) as string;
  return document.body as unknown as HTMLElement;
}
const older = (more: Partial<OlderPointShown> = {}): OlderPointShown => ({
  source: "youtube", sourceName: "YouTube", docId: "harbour/Old.md", title: "Old", text: "An older point", author: "A. Keeper", day: "2026-10-21", ...more,
});
/** The points of `md` with these verdicts, in order; `part:words` marks the words as new. */
function judged(md: string, verdicts: string[]): NewPoint[] {
  const points = pointsOf(md);
  expect(points).toHaveLength(verdicts.length);
  return points.map((p, i) => {
    const [verdict, ...news] = verdicts[i]!.split(":");
    return { ...p, verdict: verdict as NewPoint["verdict"], news, older: verdict === "had" || verdict === "part" ? older() : null };
  });
}
const undone = (md: string, verdicts: string[]) => {
  const body = drawn(md);
  paint([body], judged(md, verdicts), true).undo();
  return body.innerHTML;
};
const folds = (el: Element) => [...el.querySelectorAll(".sum-new-fold")].map((f) => `${f.parentElement!.localName}>${f.localName}: ${f.textContent}`);

describe("finding the points in the text", () => {
  const places: Record<string, string> = {
    "a link, bold, italics and code": `- **The harbour** [pump](https://example.test/a_(b)) needs *a new* \`seal\` before winter comes`,
    "an emoji, also one of several signs": `- 1️⃣ 👩‍🚒 ⚓️ ${A}`,
    "an entity and an escaped sign": `${A} &amp; the pump\\_house &mdash; at &lt;40&gt; degrees`,
    "raw html, which the page shows as text": `${A} <b>and more</b>`,
    "a numbered line": `1. ${A}`,
    "a bullet drawn with a paragraph in it": `- ${A}\n\n- ${B}`,
    "two lines in one paragraph": `${A}\n${B}`,
    "a bullet under a bullet": `- ${A}\n  - ${B}\n  - ${C}`,
    "a text that is cut": `- ${`${A} `.repeat(20)}`,
    "struck out": `- ~~${A}~~ and so on`,
    "a line break by hand": `${A}  \n${B}`,
  };
  for (const [name, md] of Object.entries(places)) {
    test(name, () => {
      const points = pointsOf(md);
      const found = findPoints(textBlocks([drawn(md)]), points);
      expect(points.length).toBeGreaterThan(0);
      expect(found.map((f) => f.point)).toEqual(points);
    });
  }

  test("the same words twice: each has its own line, by the heading when one is gone", () => {
    const md = `## One\n\n- ${A}\n\n## Two\n\n- ${A}`;
    const both = findPoints(textBlocks([drawn(md)]), pointsOf(md));
    expect(both.map((f) => f.block.heading!.textContent)).toEqual(["One", "Two"]);
    const blocks = textBlocks([drawn(`- ${A}\n- ${A}`)]);
    expect(findPoints(blocks, pointsOf(md)).map((f) => blocks.indexOf(f.block))).toEqual([0, 1]);
    const edited = drawn(`## One\n\nShort.\n\n## Three\n\n- ${A}\n\n## Two\n\n- ${A}`);
    expect(findPoints(textBlocks([edited]), [pointsOf(md)[1]!])[0]!.block.heading!.textContent).toBe("Two");
  });

  test("a point that was edited away is not found, and the others are", () => {
    const md = `- ${A}\n- ${B}`;
    expect(findPoints(textBlocks([drawn(`- ${A} or not\n- ${B}`)]), pointsOf(md)).map((f) => f.point.text)).toEqual([B]);
  });

  test("a quote and a table are never points", () => {
    expect(textBlocks([drawn(`> ${A}\n\n| a | b |\n|---|---|\n| ${B} | ${C} |`)])).toEqual([]);
  });

  test("the cut is the one of the stored points", () => expect(CUT_AT).toBe(MAX_POINT_CHARS));
});

describe("the marks", () => {
  const words = (md: string, news: string[]) => {
    const body = drawn(md);
    paint([body], judged(md, [["part", ...news].join(":")]), true);
    return [...body.querySelectorAll("mark")].map((m) => m.textContent.replace("new: ", ""));
  };
  test("the new words, through bold and with the signs at their ends", () => {
    expect(words(`- The harbour pays **$5 million** a year, or 12% of what it earns`, ["$5 million a year", "12%"])).toEqual(["$5 million", " a year", "12%"]);
  });
  test("whole words before a piece of one", () => {
    expect(words(`- He takes 15 g in the morning and then 5 g before he goes to bed`, ["5 g"])).toEqual(["5 g"]);
    const body = drawn(`- He takes 15 g in the morning and then 5 g before he goes to bed`);
    paint([body], judged(body.textContent.trim(), ["part:5 g"]), true);
    expect(body.querySelector("mark")!.previousSibling!.textContent).toEndWith("and then ");
  });
  const numbers: [text: string, news: string, before: string][] = [
    ["The disk of the harbour went from 1.5 GB to 5 GB in a year", "5 GB", "1.5 GB to "],
    ["A page of 1,500 tokens is now a page of 500 tokens", "500 tokens", "a page of "],
    ["The pump took 15 bar and the new one takes **1.5 bar** at most", "1.5 bar", ""],
    ["Version 1.5, then 5, and then 7 came to the harbour", "5", "Version 1.5, then "],
    ["The old one holds 5.5 litres and the other 5. It is a small one", "5", "the other "],
    ["The pump took 15 bar and the new one takes 1.5 🚤 bar at most", "1.5 bar", "takes "],
  ];
  for (const [text, news, before] of numbers) {
    test(`a number is never found inside another: «${news}» in «${text}»`, () => {
      const body = drawn(`- ${text}`);
      paint([body], judged(`- ${text}`, [`part:${news}`]), true);
      const marks = [...body.querySelectorAll("mark")];
      expect(marks.map((m) => m.textContent.replace("new: ", "").replace(" 🚤", ""))).toEqual([news]);
      expect(marks[0]!.previousSibling?.textContent ?? "").toEndWith(before);
    });
  }
  test("words that are not in the text", () => expect(words(`- ${A}`, ["a green door"])).toEqual([]));
  test("words that lie over each other, or in each other, are marked as one", () => {
    expect(words(`- ${A}`, ["pump needs a", "needs a new"])).toEqual(["pump needs a new"]);
    expect(words(`- ${A}`, ["needs a new seal before", "new seal"])).toEqual(["needs a new seal before"]);
    expect(words(`- ${A}`, ["seal before the", "harbour pump", "a new seal", "the winter"])).toEqual(["harbour pump", "a new seal before the winter"]);
    expect(words(`- The harbour **pump needs** a new seal before winter`, ["harbour pump", "pump needs a new"])).toEqual(["harbour ", "pump needs", " a new"]);
  });

  test("taken off again, the text is as it was", () => {
    const md = `*${D}*\n\n## One\n\n- **${A}**\n- ${B}\n  - ${C}\n\n1. ${A} once\n2. ${B} once\n3. ${C} once\n\n${D} twice\n${A} twice`;
    const body = drawn(md);
    const before = body.innerHTML;
    const painted = paint([body], judged(md, ["had", "part:pump needs", "had", "had", "had", "new", "had", "part:painted the", "new"]), true);
    // Nine points, two of them in one paragraph.
    expect(body.querySelectorAll(".sum-new-pt")).toHaveLength(8);
    painted.undo();
    expect(body.innerHTML).toBe(before);
    expect(body.querySelector("li")!.childNodes).toHaveLength(1);
  });

  test("a line that only introduces a list has no mark, and a point without a verdict is new", () => {
    const md = `${A}:\n\n- ${B}\n- ${C}`;
    const body = drawn(md);
    const points = judged(md, ["opens", "new", "new"]);
    points[1]!.verdict = null;
    paint([body], points, true);
    expect(body.querySelector("p")!.className).toBe("");
    expect(body.querySelectorAll("li.sum-new-new")).toHaveLength(2);
  });

  test("texts of others are written as text", () => {
    const md = `- ${A}`;
    const body = drawn(md);
    const points = judged(md, ["had"]);
    points[0]!.older = older({ text: "<img src=x>", title: '"><img>', author: "<b>", docId: null });
    paint([body], points, false);
    expect(body.querySelector("img, b, a")).toBeNull();
    expect(body.querySelector(".sum-new-old")!.textContent).toContain("<img src=x>");
  });
});

describe("the folds", () => {
  test("neighbours become one line inside their list, and what stands between them parts them", () => {
    const md = `- ${A}\n- ${B}\n- ${C}\n- ${D}`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had", "new", "had"]), true);
    expect(folds(body)).toEqual([`ul>li: ${foldText([A, B])}`, `ul>li: ${foldText([D])}`]);
    expect([...body.querySelector("ul")!.children].every((e) => e.localName === "li")).toBe(true);
    expect(body.querySelectorAll("li.sum-new-folded")).toHaveLength(3);
  });

  test("a press opens it, with the older point under each, and another closes it", () => {
    const md = `- ${A}\n- ${B}`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "new"]), true);
    const button = body.querySelector("button")!;
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(body.querySelectorAll(".sum-new-folded")).toHaveLength(0);
    expect(body.querySelector("details")!.hasAttribute("open")).toBe(true);
    button.click();
    expect(body.querySelectorAll(".sum-new-folded")).toHaveLength(1);
  });

  test("paragraphs and a whole list after them are one line, outside the list", () => {
    const md = `${A}\n\n${B}\n\n- ${C}\n- ${D}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${A} again`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had", "had", "had", "had"]), true);
    expect(undone(md, ["had", "had", "had", "had", "had"])).toBe(drawn(md).innerHTML);
    expect(folds(body)).toEqual([`body>div: ${foldText([A, B, C, D])}`, `body>div: ${foldText([`${A} again`])}`]);
  });

  test("a bullet with a new one under it stays, and its own are folded around the new one", () => {
    const md = `- ${A}\n  - ${B}\n  - ${C}\n- ${D}`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had", "new", "had"]), true);
    expect(body.querySelector("li")!.classList.contains("sum-new-folded")).toBe(false);
    expect(folds(body)).toEqual([`ul>li: ${foldText([B])}`, `ul>li: ${foldText([D])}`]);
  });

  test("a short line, a picture and a quote stay where they are", () => {
    const md = `- ${A}\n- Short.\n\n![a slide](https://example.test/s.jpg)\n\n> ${B}\n\n${C} ![pic](https://example.test/p.jpg)`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had"]), true);
    expect(folds(body)).toHaveLength(1);
    expect([...body.querySelectorAll("img, blockquote, li")].filter((e) => !e.closest(".sum-new-folded") && !e.matches(".sum-new-fold"))).toHaveLength(4);
  });

  test("a paragraph with a line in it that was not compared is neither folded nor told as had", () => {
    for (const other of ["Short line.", `[A link](https://example.test) opens this line, and ${B}`]) {
      const body = drawn(`${A}\n${other}`);
      const before = body.innerHTML;
      expect(paint([body], judged(A, ["had"]), true)).toMatchObject({ folds: 0 });
      expect(body.innerHTML).toBe(before);
    }
    const body = drawn(`${A}\nShort line.`);
    paint([body], judged(A, ["new"]), true);
    expect(body.querySelectorAll("p.sum-new-new")).toHaveLength(1);
  });

  test("a bullet with a heading in it stays, and its heading with it", () => {
    const md = `- ${A}\n\n  ### Of its own\n\n  - ${B}\n- ${C}`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had", "had"]), true);
    expect(body.querySelectorAll("[hidden] h3")).toHaveLength(0);
    expect(folds(body)).toEqual([`ul>li: ${foldText([B])}`, `ul>li: ${foldText([C])}`]);
  });

  test("a numbered list keeps its numbers", () => {
    const md = `3. ${A}\n4. ${B}\n5. ${C}`;
    const body = drawn(md);
    paint([body], judged(md, ["new", "had", "new"]), true);
    expect([...body.querySelectorAll("li:not(.sum-new-fold)")].map((l) => l.getAttribute("value"))).toEqual(["3", "4", "5"]);
  });

  test("a heading says that the reader had all of it, only over points of its own that are all folded", () => {
    const md = `## One\n\n- ${A}\n\n## Two\n\n- ${B}\n- ${C}\n\n### Three\n\n${D}\n\n## Four\n\n### Five\n\n${D} again`;
    const body = drawn(md);
    paint([body], judged(md, ["had", "had", "new", "had", "had"]), true);
    expect([...body.querySelectorAll("h2, h3")].map((h) => h.textContent)).toEqual(["One · you had all of it", "Two", "Three · you had all of it", "Four", "Five · you had all of it"]);
  });

  const left: Record<string, string> = {
    "a new point in a part of its own": `### More\n\n${B}`,
    "a table": "| a | b |\n|---|---|\n| 1 | 2 |",
    "a picture": "![a slide](https://example.test/s.jpg)",
    "a quote with a heading in it": `> ## Said\n>\n> ${B}`,
    "a short line": "Short line.",
    "a short bullet": "- Short.",
    "code": "```\nstart\n```",
  };
  for (const [name, more] of Object.entries(left)) {
    test(`a heading does not say it while there is ${name} under it`, () => {
      const md = `## One\n\n- ${A}\n\n${more}\n\n## Two\n\n${C}\n\n### Three\n\n${D}`;
      const body = drawn(md);
      const points = judged(md, pointsOf(md).map((p) => (p.text === B ? "new" : "had")));
      paint([body], points, true);
      expect(folds(body)).toHaveLength(3);
      expect([...body.querySelectorAll(".sum-new-all")].map((s) => s.parentElement!.firstChild!.textContent)).toEqual(["Two", "Three"]);
    });
  }

  test("nothing folds while everything is to be shown, nor in the lede", () => {
    const md = `${A}\n\n${B}`;
    const body = drawn(md);
    // It says that there is something to fold, which the switch is there for.
    expect(paint([body], judged(md, ["had", "had"]), false)).toMatchObject({ folds: 1 });
    expect(folds(body)).toEqual([]);
    const { document } = new Window();
    document.body.innerHTML = `<aside class="sum-tldr"><p>${A}</p></aside>`;
    const lede = document.querySelector("aside") as unknown as Element;
    for (const fold of [true, false]) {
      const painted = paint([lede], judged(A, ["had"]), fold);
      expect(painted.folds).toBe(0);
      if (fold) painted.undo();
    }
    expect(lede.querySelector(".sum-new-had")).not.toBeNull();
  });
});

describe("the words and numbers", () => {
  const c = (counted: number, had: number, part: number) => ({ counted, had, part, comparedAt: 0 });
  test("the share is what is all new of what is counted", () => {
    expect(newShare(c(17, 3, 11))).toBe(18);
    expect(newShare(c(30, 0, 0))).toBe(100);
    expect(newShare(c(4, 4, 0))).toBe(0);
    expect(newShare(c(0, 0, 0))).toBeNull();
    expect(newShare(c(400, 0, 1))).toBe(99);
    expect(newShare(c(400, 399, 0))).toBe(1);
  });
  test("the line with the three numbers", () => {
    expect(countsText(c(17, 3, 11))).toBe("3 of 17 points are new to your library, 11 are new in part, and 3 you had.");
    expect(countsText(c(20, 1, 0))).toBe("19 of 20 points are new to your library, and 1 you had.");
    expect(countsText(c(2, 0, 1))).toBe("1 of 2 points is new to your library, and 1 is new in part.");
    expect(countsText(c(30, 0, 0))).toBe("All 30 points are new to your library.");
  });
  test("a fold names the first words of each, and is cut", () => {
    expect(foldText(["Version 6.3 is out: it is fast", "Go on, then"])).toBe("2 points you had: Version 6.3 is out; Go on");
    expect(foldText(["a".repeat(100)])).toBe(`1 point you had: ${"a".repeat(90)}…`);
  });
  test("a day has its year when it is another one", () => {
    expect(shortDay("2026-10-21", new Date("2026-12-30"))).toBe("21 Oct");
    expect(shortDay("2026-10-21", new Date("2027-01-02T12:00"))).toBe("21 Oct 2026");
  });
  test("where it came from: the most first, and a page that is gone by its name", () => {
    const p = (o: OlderPointShown | null) => ({ n: 0, heading: "", text: "", verdict: "part" as const, news: [], older: o });
    const gone = older({ docId: null, title: "Gone" });
    expect(mostFrom([p(older()), p(gone), p(null), p(gone)]).map((f) => [f.older.title, f.points])).toEqual([["Gone", 2], ["Old", 1]]);
  });
});
