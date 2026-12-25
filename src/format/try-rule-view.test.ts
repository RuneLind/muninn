/**
 * `<TryRule>` as drawn: the picture against the rule, what the browser's part
 * shows for each stop, the page's size, and every other surface, which has the
 * tables. `e2e/wiki-try-rule.spec.ts` drives it with a real mouse and keys.
 */

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { DISCUSS_TEXT_SKIP } from "../dashboard/views/components/wiki-discuss-text.ts";
import { peekParts } from "../dashboard/views/components/wiki-ref-links.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { questionRenderOptionsFor, renderWikiHtml } from "../wiki/render.ts";
import { formatEmailHtml } from "./email-format.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { formatNumber, tryRuleReader, wireTryRules, type NumberFormat, type TryRuleData } from "./try-rule-paint.ts";
import { textWidthPx } from "./system-map-view.ts";
import { packSeries, tryRuleViewHtml } from "./try-rule-view.ts";

// Invented rules only: a parcel service and a library.

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const block = (title: string, rule: string[], head: string, examples: string[]) => `<TryRule${title && ` title="${title}"`}>\n\n${table("Name | Rule", rule)}\n\n${table(head, examples)}\n\n</TryRule>\n`;
const PARCEL_RULE = ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"];
const PARCEL_EXAMPLES = ["A small box | 5 kg | | $15", "Last year | 5 kg | $4 | $20", "A heavy box | 18 kg | | $40"];
const PARCEL = block("What does the parcel cost?", PARCEL_RULE, "Example | Weight | Price per kg | Postage", PARCEL_EXAMPLES);
const LATE = block(
  "Hva koster en sen bok?",
  ["Dager | 0–60 dager", "Gebyr per dag | 1,50 kr", "Fridager | 2 dager", "Tak | 50 kr", "**Gebyr** | det laveste av Gebyr per dag × (Dager − Fridager) og Tak, minst 0"],
  "Eksempel | Dager | Gebyr",
  ["Åtte dager for sent | 10 dager | 12 kr", "Innen fristen | 1 dager | 0 kr", "To måneder | 60 dager | 50 kr"],
);
const BAD = PARCEL.replace("| $20 |", "| $21 |");

const resolve = (() => undefined) as Parameters<typeof renderWikiHtml>[1];
const reader = (md: string, opts: Partial<Parameters<typeof renderWikiHtml>[2] & object> = {}) => renderWikiHtml(md, resolve, { wiki: "fixture", views: true, readerShapes: true, ...opts });
const open = (html: string) => {
  const d = new Window().document;
  d.body.innerHTML = `<div class="wiki-article">${html}</div>`;
  return d as unknown as Document;
};
const all = (root: ParentNode, sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const words = (root: ParentNode, sel: string) => all(root, sel).map((e) => e.textContent!.replaceAll("\u00a0", " "));
const dataOf = (root: ParentNode) => JSON.parse(root.querySelector<HTMLElement>("[data-try-rule]")!.dataset.tryRule!) as TryRuleData;

describe("numbers as they are read", () => {
  const f = (o: Partial<NumberFormat>): NumberFormat => ({ d: 2, pre: "", post: "", dec: ".", grp: ",", trim: false, ...o });
  test.each([
    [1500n, f({ pre: "$" }), "$15"],
    [1650n, f({ pre: "$" }), "$16.50"],
    [123456789n, f({ pre: "$" }), "$1,234,567.89"],
    [-5n, f({ pre: "$" }), "−$0.05"],
    [550n, f({ post: " kg", trim: true }), "5.5 kg"],
    [1000n, f({ d: 0, grp: "" }), "1000"],
    [0n, f({}), "0"],
  ] as const)("%d", (n, format, want) => {
    expect(formatNumber(n, format)).toBe(want);
  });
  test("a series comes back as it was packed", () => {
    for (const values of [[0, 3, 6, 9, 9, 9, 2], [7], [-4, 4, 12, 11], [5, 5, 5], [9007199254740993, 1]]) {
      const data: TryRuleData = { v: [[0, packSeries(values.map(BigInt))]], f: [f({ d: 0 })], s: [], t: [], e: [], n: "" };
      expect(tryRuleReader(data, formatNumber).stops).toEqual(values);
    }
    expect(packSeries([0n, 3n, 6n, 9n, 9n, 9n, 2n])).toBe("0 3*3 0*2 -7");
    expect(packSeries([null, null, 4n, 6n, null, 8n, 10n])).toBe("? ? 4 2 ? 2*2");
  });
});

describe("the picture", () => {
  test("a part that would divide by 0 has no value there, and no point in its line", () => {
    const s = open(reader(`<TryRule>\n\n| Name | Rule |\n|---|---|\n| Days | 0–20 |\n| **Fee** | 10 / (the higher of Days and 5) |\n\n| Example | Days | Fee |\n|---|---|---|\n| None | 0 | 2 |\n| Ten | 10 | 1 |\n\n</TryRule>\n`)).querySelector("section.vc.try")!;
    expect(words(s, ".try-why")).toEqual(["5 decides: 5. Days would have given –."]);
    expect(s.innerHTML).not.toContain("NaN");
    const { show } = tryRuleReader(dataOf(s), formatNumber);
    const days = dataOf(s).v.findIndex((_, k) => show(k, 0) === "–");
    expect(show(days, dataOf(s).e[1]![0])).toBe("1");
  });
  test("opens on the first example: the sentence, the fields, the lines and the slider say the same", () => {
    const s = open(reader(PARCEL)).querySelector("section.vc.try")!;
    expect(s.getAttribute("aria-label")).toBe("What does the parcel cost?");
    expect(words(s, ".try-big > span")).toEqual(["Weight 5 kg", "Postage $15"]);
    expect(words(s, ".try-why")).toEqual(["By weight decides: $3 × 5 kg. Ceiling would have given $40."]);
    const now = s.querySelector('.try-draw[data-try-set="0"]')!;
    expect(words(now, ".try-name")).toEqual(["By weight", "Ceiling"]);
    expect(words(now, ".try-name.try-now")).toEqual(["By weight"]);
    expect(all(now, ".try-field").map((e) => e.getAttribute("style"))).toEqual(["left:0%;width:66.7%", "left:66.7%;width:33.3%"]);
    expect(all(now, ".try-part").filter((p) => p.closest(".try-area"))).toHaveLength(2);
    // Up to $40 along the weight, then level: 40 of 60 on an axis of 1000.
    expect(now.querySelector(".try-line")!.getAttribute("d")).toBe("M0 1000L667 333L1000 333");
    expect([now.querySelector(".try-hair")!, now.querySelector(".try-dot")!].map((e) => e.getAttribute("style"))).toEqual(["left:25%", "left:25%;top:75%"]);
    // The border comes first; the middle needs a wider area, so it does not stand at a phone's 270 px with it.
    expect(words(now, ".try-under span")).toEqual(["13.3 kg", "0 kg", "20 kg", "10 kg"]);
    expect(words(s, '.try-foot[data-try-set="0"] li')).toEqual(["0 kg to 13.3 kg: By weight", "13.3 kg to 20 kg: Ceiling"]);
    const slider = s.querySelector<HTMLInputElement>("label input[type=range]")!;
    expect(["min", "max", "value", "aria-valuetext"].map((a) => slider.getAttribute(a)!.replaceAll("\u00a0", " "))).toEqual(["0", "20", "5", "5 kg, Postage $15"]);
    expect(slider.closest("label")!.textContent).toBe("Weight");
    expect(all(s, ".try-example").map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["A small box", "true"], ["Last year", "false"], ["A heavy box", "false"]]);
  });

  test.each([
    ["Discount | 0–100 %", "20 %", "$16", ["0", "100", "20"]],
    ["Discount | 2–8 %", "5 %", "$4", ["2", "8", "5"]],
    ["Discount | 0–8.5 %", "5 %", "$4", ["0", "8.5", "5"]],
    ["Discount | 0–50 000 kr", "20 000 kr", "$1,600,000", ["0", "50000", "20000"]],
  ])("the slider's ends are in the numbers its stops count in: %s", (range, x, answer, want) => {
    const s = open(reader(block("", [range, "Price | $80", "**Saved** | Price × Discount"], "Example | Discount | Saved", [`A sale | ${x} | ${answer}`]))).querySelector("section.try")!;
    const slider = s.querySelector("input")!;
    expect(["min", "max", "value"].map((a) => slider.getAttribute(a)!)).toEqual(want);
    const { stops } = tryRuleReader(dataOf(s), formatNumber);
    expect([stops[0], stops.at(-1)].map(String)).toEqual(want.slice(0, 2));
  });

  test("each set of numbers has a picture of its own, and one shows", () => {
    const s = open(reader(PARCEL)).querySelector("section.try")!;
    expect(all(s, ".try-draw").map((e) => e.hidden)).toEqual([false, true]);
    // $4 for a kilo: the ceiling is reached at 10 kg.
    expect(all(s, '.try-draw[data-try-set="1"] .try-field').map((e) => e.getAttribute("style"))).toEqual(["left:0%;width:50%", "left:50%;width:50%"]);
  });

  test("in Norwegian, with a field where the rule gives nothing", () => {
    const s = open(reader(LATE, { language: "no" })).querySelector("section.try")!;
    expect(words(s, ".try-big > span")).toEqual(["Dager 10 dager", "Gebyr 12 kr"]);
    expect(words(s, ".try-why")).toEqual(["Gebyr per dag × (Dager − Fridager) bestemmer: 1,50 kr × (10 dager − 2 dager). Tak ville gitt 50 kr."]);
    expect(words(s, ".try-list li")).toEqual(["0 dager til 2 dager: Gebyr 0 kr", "2 dager til 35,3 dager: Gebyr per dag × (Dager − Fridager)", "35,3 dager til 60 dager: Tak"]);
    // A name with no room over its field is left out there, and the list shows on every screen.
    expect(words(s, ".try-name")[0]).toBe("");
    expect(s.querySelector(".try-list")!.className).toBe("try-list");
    expect([...words(s, ".vc-btn"), ...words(s, ".try-examples > span")]).toEqual(["Tegning", "Tabell", "Eksempler:"]);
  });

  test("one stretch of 0 that two parts give in turn: each stop says the part that decides there", () => {
    const s = open(reader(block("", ["Days | 0–20", "Up | Days − 15", "Down | 5 − Days", "**Fee** | the lower of Up and Down, at least 0"], "Example | Days | Up | Down | Fee", ["Early | 2 | -13 | 3 | 0", "Late | 18 | 3 | -13 | 0"]))).querySelector("section.try")!;
    expect(words(s, ".try-list li")).toEqual(["0 to 20: Fee 0"]);
    const r = tryRuleReader(dataOf(s), formatNumber);
    expect([2, 10, 11, 18].map((stop) => [r.field(0, stop), r.sentence(0, stop)])).toEqual([
      [0, "Up decides: 2 − 15. Down would have given 3."],
      [0, "Up decides: 10 − 15. Down would have given 0."],
      [0, "Down decides: 5 − 11. Up would have given 0."],
      [0, "Down decides: 5 − 18. Up would have given 3."],
    ]);
  });

  test("the answer's line has the answer at a border, also where a part with no stop of its own decides", () => {
    const s = open(reader(block("", ["Days | 0–20", "Low | Days × 10", "Middle | Days × 5 + 24.4", "**Fee** | the lower of Low and (the lower of Middle and 49)"], "Example | Days | Middle | Fee", ["Early | 2 | 34.4 | 20", "Late | 18 | 114.4 | 49"]))).querySelector("section.try")!;
    expect(words(s, ".try-list li")).toEqual(["0 to 4.9: Low", "4.9 to 20: 49"]);
    // Low ends at 4.88 with 48.8, and 49 begins at 4.92: the line goes by 48.8.
    expect(s.querySelector(".try-line")!.getAttribute("d")).toBe("M0 1000L244 390L250 388L1000 388");
  });

  test("a rule with no «lower of» has one field, one line and no names of lines", () => {
    const s = open(reader(block("", ["Books | 0–12", "Each | $4", "**To pay** | Each × Books"], "Example | Books | To pay", ["Two | 2 | $8"]))).querySelector("section.try")!;
    expect(s.getAttribute("aria-label")).toBe("Try the rule");
    expect(words(s, ".try-why")).toEqual(["Worked out as $4 × 2."]);
    expect([all(s, ".try-field").length, all(s, ".try-area path").length, all(s, ".try-ends, .try-foot").length]).toEqual([1, 1, 0]);
  });

  test("a line far above the answer is cut at the top, and the answer keeps its room", () => {
    const s = open(reader(block("", ["Books | 0–100", "Each | $400", "Most | $100", "By book | Each × Books / 100", "**To pay** | the lower of By book and Most"], "Example | Books | To pay", ["Two | 2 | $8", "All | 100 | $100"]))).querySelector("section.try")!;
    expect(words(s, ".try-side span").at(-1)).toBe("$150");
    expect(all(s, ".try-area .try-part").map((p) => p.getAttribute("d"))).toEqual(["M0 1000L375 0", "M0 333L1000 333"]);
  });

  test("a hostile name is text wherever it is written", () => {
    const raw = `"><img src=x onerror=a()> & 'q'`;
    const s = open(reader(block(raw.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;"), [`${raw} W | 0–20 kg`, `${raw} P | $3`, `**${raw} A** | ${raw} P × ${raw} W`], `E | ${raw} W | ${raw} A`, [`${raw} E | 5 kg | $15`]))).querySelector("section.try")!;
    all(s, ".vc-table").forEach((e) => e.remove());
    expect(all(s, "img, [onerror]").map((e) => e.tagName)).toEqual([]);
    expect(s.querySelector(".vc-caption")!.textContent).toBe(raw);
    expect(s.querySelector(".try-example")!.textContent).toBe(`${raw} E`);
    expect(dataOf(s).n).toBe(`${raw} A`);
  });

  test("two rules on a page share no id, and a glossary leaves them alone", () => {
    const d = open(reader(`# Post\n\n${PARCEL}\n${LATE}\nThe postage.\n\n<Glossary>\n\n- **Postage:** what it costs\n\n</Glossary>\n`));
    expect(all(d, "section.try")).toHaveLength(2);
    expect(all(d, "section.try [id], section.try [for], section.try .gl-mark")).toEqual([]);
  });

  test("everything the reader adds is marked, and the rest is the two tables as written", () => {
    for (const md of [PARCEL, BAD]) {
      const d = open(reader(md));
      all(d, `[${READER_ONLY_ATTR}]`).forEach((e) => e.remove());
      expect(d.body.textContent!.replace(/\s+/g, "")).toBe(open(reader(md, { views: false })).body.textContent!.replace(/\s+/g, ""));
    }
  });

  test("right after the status it is the page's picture: decided cards go under it", () => {
    const md = `<StatusRows>\n\n- **Status:** in-flight\n\n</StatusRows>\n\n${PARCEL}\nMore.\n\n<Question id="O1" choices="A|B">\n\n**Box or bag?**\n\n</Question>\n\n<DecisionLog>\n\n- **O1** — Box or bag? Closed 2026-10-03 (D1).\n- **D1** — Box.\n\n</DecisionLog>\n`;
    const html = reader(md, { question: questionRenderOptionsFor(md, null, true, null) });
    expect(html.indexOf("next-moves")).toBeGreaterThan(html.indexOf('<section class="vc try"'));
    expect(html.indexOf("next-moves")).toBeLessThan(html.indexOf("More."));
  });

  test("a text rendered while a page is drawn does not take the picture from the page's next rule", () => {
    let nested = "";
    const html = formatWebHtml(`${PARCEL}\n${LATE}`, {
      views: true,
      tryRuleView: (input) => {
        nested ||= formatWebHtml(PARCEL);
        return tryRuleViewHtml(input);
      },
    });
    expect([html.split('class="vc try"').length - 1, nested.includes("vc try")]).toEqual([2, false]);
  });

  test("text before the two tables and after them stays on the page, in its place", () => {
    const html = reader(PARCEL.replace("| Name | Rule |", "Read this first.\n\n| Name | Rule |").replace("\n</TryRule>", "\nAnd this after.\n\n</TryRule>"));
    const at = ["Read this first.", '<section class="vc try"', "</section>", "And this after."].map((t) => html.indexOf(t));
    expect([at.includes(-1), at]).toEqual([false, [...at].sort((a, b) => a - b)]);
  });

  /** A rule whose texts differ in length from stop to stop, in both parts, with an example's own number and a 0 that both parts give in turn. */
  const WIDE = [
    block("", ["Weight | 0–100 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"], "Example | Weight | Price per kg | Postage", ["Small | 9.5 kg | | $28.50", "Large | 18 kg | | $40", "Dear | 2 kg | $11.25 | $22.50"]),
    block("", ["Days | 0–20", "Up | Days − 15", "Down | 5 − Days", "**Fee** | the lower of Up and Down, at least 0"], "Example | Days | Up | Down | Fee", ["Early | 2 | -13 | 3 | 0", "Late | 18 | 3 | -13 | 0"]),
    // The dearest day is an early one, with as many signs as the last day's $1.50 and one digit more.
    block("", ["Days | 0–200", "**Price** | the higher of ($1000 − $10 × Days) and $1.50"], "Example | Days | Price", ["Early | 5 | $950", "Late | 150 | $1.50"]),
    LATE,
  ];
  test("the room over the picture is for the widest numbers and the longest sentence at any stop", () => {
    // Numbers of equal width, as they are drawn.
    const px = (t: string) => textWidthPx(t.replace(/\d/g, "0"), 12);
    for (const md of WIDE) {
      const s = open(reader(md)).querySelector("section.try")!;
      const data = dataOf(s);
      const r = tryRuleReader(data, formatNumber);
      const pairs = all(s, ".try-big-room").map((p) => all(p, "b").map((b) => px(b.textContent!)));
      const sentences = all(s, "div.try-room .try-fit:last-child p").map((p) => p.textContent!.split(" ").map(px));
      const missing = data.s.flatMap(({ a }, set) =>
        r.stops.flatMap((_, stop) => {
          const [x, y] = [r.show(0, stop), r.show(a, stop)];
          const words = r.sentence(set, stop).split(" ").map(px);
          return [
            ...(pairs.some((p) => p[0]! >= px(x) && p[1]! >= px(y)) ? [] : [`${x}, ${y}`]),
            ...(sentences.some((of) => of.length === words.length && of.every((w, i) => w >= words[i]!)) ? [] : [r.sentence(set, stop)]),
          ];
        }),
      );
      expect(missing.slice(0, 3)).toEqual([]);
      // Nor is there room for a sentence no stop has: each is one of them, but for its numbers.
      const shape = (t: string) => t.replace(/[−\d.,]+/g, "0");
      const real = new Set(data.s.flatMap((_, set) => r.stops.map((_, stop) => shape(r.sentence(set, stop)))));
      expect(all(s, "div.try-room .try-fit:last-child p").map((p) => shape(p.textContent!)).filter((t) => !real.has(t))).toEqual([]);
    }
  });

  test("names at the right end stand apart where the lines end close, at the bottom and at the top", () => {
    const tops = (rule: string[], examples: string[]) => {
      const s = open(reader(block("", rule, "Example | Weight | Postage", examples))).querySelector(".try-draw")!;
      return all(s, ".try-ends span").map((e) => Number(/top:(-?\d+)px/.exec(e.getAttribute("style")!)![1]));
    };
    const low = tops(["Weight | 0–20 kg", "Price | $100", "A | Price × (1 − Weight / 20 kg)", "B | $1", "**Postage** | the higher of A and B"], ["Light | 5 kg | $75", "Heavy | 20 kg | $1"]);
    const high = tops(["Weight | 0–20 kg", "Price | $5", "Cap | $99", "A | Price × Weight", "**Postage** | the lower of A and Cap"], ["Light | 5 kg | $25", "Heavy | 20 kg | $99"]);
    // A line of names is 15 px high, and the picture 190.
    for (const [a, b] of [low, high] as [number, number][]) expect([b - a >= 15, a >= 0, b <= 200]).toEqual([true, true, true]);
  });

  test("the list goes only where each border's number stands under the picture", () => {
    // At 50 % and 55.5 %: the names have room, the two numbers do not.
    const s = open(reader(block("", ["Weight | 0–200 000 kg", "A | $1 × Weight", "B | $50 000 + $0.50 × Weight", "C | $105 500", "**Postage** | the lower of A and (the lower of B and C)"], "Example | Weight | Postage", ["One | 50 000 kg | $50 000", "Two | 105 000 kg | $102 500", "Three | 180 000 kg | $105 500"]))).querySelector("section.try")!;
    expect(words(s, ".try-name")).toEqual(["A", "B", "C"]);
    expect([all(s, ".try-border").length, s.querySelector(".try-list")!.className]).toEqual([1, "try-list"]);
  });

  test("twelve examples that each change a number keep the page small", () => {
    const examples = Array.from({ length: 12 }, (_, i) => {
      const [x, rate] = [9000 + i * 3100, i === 11 ? 7.5 : 6 + i / 10];
      return `Example ${i + 1} of 12 | ${x} kr | ${i === 11 ? "" : `${rate.toFixed(1)} %`} | ${Math.floor(Math.min((x * rate) / 100, 0.4 * Math.max(0, x - 11000)) + 1e-9)} kr`;
    });
    const html = reader(block("A loan", ["Loan | 0–80 000 kr", "Free | 11 000 kr", "Rate | 7.5 %", "Interest | Rate × Loan", "Roof | 40 % × (Loan − Free), at least 0", "**To pay** | the lower of Interest and Roof, rounded down"], "Example | Loan | Rate | To pay", examples));
    expect(all(open(html), ".try-draw")).toHaveLength(12);
    expect(html.length).toBeLessThan(60_000);
    expect(Bun.gzipSync(html).length).toBeLessThan(6_000);
  });
});

describe("the names over the fields", () => {
  // Invented names of one to seven words, long and short words in every order the counter gives.
  const EN = ["by", "neighbourhood", "price", "a", "reimbursement", "year", "of", "administrative", "fee", "in", "maximum"];
  const NO = ["per", "foreldrebetaling", "sats", "i", "studentmedlemmer", "år", "og", "kontingent", "gebyr", "på", "høyeste"];
  const names = [EN, NO].flatMap((words, l) => Array.from({ length: 21 }, (_, i) => `N${l}${i} ${Array.from({ length: i % 7 }, (_, k) => words[(i * 5 + k * (3 + (i % 4))) % words.length]).join(" ")}`.trim()));
  const width = (text: string) => textWidthPx(text, 12);
  /** The lines `name` takes as a browser fills them; a word wider than the line counts as two too many. */
  const lines = (name: string, room: number) => {
    let [count, line] = [1, ""];
    for (const word of name.split(" ")) {
      if (width(word) > room) return 3;
      const longer = line ? `${line} ${word}` : word;
      if (width(longer) > room) [count, line] = [count + 1, word];
      else line = longer;
    }
    return count;
  };

  test("the width a name asks for gives it two lines, and it asks for no more than that", () => {
    expect(new Set(names.map((n) => n.split(" ").length)).size).toBe(7);
    const wrong: { over: string[]; more: string[] } = { over: [], more: [] };
    for (const name of [...names, "Maximum reimbursement per year", "Høyeste foreldrebetaling per år", "Discounted neighbourhood price"]) {
      const s = open(reader(PARCEL.replaceAll("Ceiling", name))).querySelector('.try-draw[data-try-set="0"]')!;
      const style = all(s, ".try-name")[1]!.getAttribute("style")!;
      const [share, need] = [/width:([\d.]+)%/, /--try-need:(\d+)px/].map((r) => Number(r.exec(style)![1])) as [number, number];
      const room = (area: number) => (area * share) / 100 - 6;
      if (lines(name, room(need + 1)) !== (name.includes(" ") ? 2 : 1)) wrong.over.push(name);
      if (lines(name, room(need - 2)) !== 3) wrong.more.push(name);
    }
    expect(wrong).toEqual({ over: [], more: [] });
  });
});

describe("a rule with a fault", () => {
  test("the reader has the title, the two tables and why, in the wiki's language", () => {
    const d = open(reader(BAD));
    expect(all(d, "section.vc")).toEqual([]);
    expect(all(d, "table")).toHaveLength(2);
    expect(words(d, ".try-title")).toEqual(["What does the parcel cost?"]);
    expect(words(d, ".try-fault")).toEqual(["Not drawn: the example «Last year» says «Postage» is $21, and the rule gives $20."]);
    expect(words(open(reader(BAD, { language: "no" })), ".try-fault")).toEqual(["Tegnes ikke: eksempelet «Last year» sier at «Postage» er $21, og regelen gir $20."]);
    expect(words(open(reader(PARCEL.replace("**Postage**", "Postage"))), ".try-fault")[0]).toStartWith("Not drawn: this rule has no row in bold");
  });
});

describe("the browser's part", () => {
  /** A page with its listeners, as the reader and an exported file set them. */
  const wired = (md: string, language: "en" | "no" = "en") => {
    const d = open(reader(md, { language }));
    wireTryRules(d, tryRuleReader, formatNumber);
    const w = d.defaultView as unknown as { Event: typeof Event; KeyboardEvent: typeof KeyboardEvent };
    const at = (s: Element) => ({ says: words(s, ".try-big b"), why: words(s, ".try-why")[0], note: s.querySelector<HTMLElement>(".try-note")!.hidden ? null : words(s, "[data-try-changed]")[0], on: words(s, '.try-example[aria-pressed="true"]') });
    return {
      d,
      at,
      drag: (s: Element, value: string) => {
        const slider = s.querySelector<HTMLInputElement>("input.try-slider")!;
        slider.value = value;
        slider.dispatchEvent(new w.Event("input", { bubbles: true }));
      },
      key: (s: Element, key: string, held: KeyboardEventInit = {}) => s.querySelector("input.try-slider")!.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held })),
      press: (s: Element, name: string) => all(s, "button").find((b) => b.textContent === name)!.click(),
    };
  };

  test("the slider shows the nearest stop, in that rule only", () => {
    const { d, at, drag } = wired(`${PARCEL}\n${LATE}`);
    const [parcel, late] = all(d, "section.try") as [HTMLElement, HTMLElement];
    const before = at(late);
    drag(parcel, "13.7");
    expect(at(parcel)).toEqual({ says: ["14 kg", "$40"], why: "Ceiling decides: $40. By weight would have given $42.", note: null, on: [] });
    expect(parcel.querySelector<HTMLInputElement>("input.try-slider")!.value).toBe("14");
    expect(words(parcel, ".try-draw:not([hidden]) .try-now")).toEqual(["Ceiling", ""]);
    expect(at(late)).toEqual(before);
  });

  test("an example with a number of its own says so until another example or the button ends it", () => {
    const { d, at, drag, press } = wired(PARCEL);
    const s = d.querySelector("section.try")!;
    press(s, "Last year");
    expect(at(s)).toEqual({ says: ["5 kg", "$20"], why: "By weight decides: $4 × 5 kg. Ceiling would have given $40.", note: "with Price per kg $4, as in “Last year”", on: ["Last year"] });
    expect(all(s, ".try-draw").map((e) => e.hidden)).toEqual([true, false]);
    expect(s.querySelector(".try-say")!.getAttribute("aria-live")).toBe("polite");
    // Dragging keeps it, and is not read out at each stop: the slider says its own value.
    drag(s, "6");
    expect(s.querySelector(".try-say")!.getAttribute("aria-live")).toBe("off");
    expect(at(s)).toMatchObject({ says: ["6 kg", "$24"], note: "with Price per kg $4, as in “Last year”", on: [] });
    press(s, "Use the rule's own numbers");
    expect(at(s)).toEqual({ says: ["6 kg", "$18"], why: "By weight decides: $3 × 6 kg. Ceiling would have given $40.", note: null, on: [] });
    press(s, "Last year");
    press(s, "A heavy box");
    expect(at(s)).toMatchObject({ says: ["18 kg", "$40"], note: null, on: ["A heavy box"] });
  });

  test("the keys go one stop, a tenth of the way, and to the ends", () => {
    const { d, at, key } = wired(PARCEL);
    const s = d.querySelector("section.try")!;
    const go = (...keys: string[]) => {
      keys.forEach((k) => key(s, k));
      return at(s).says[0];
    };
    expect([go("ArrowRight"), go("ArrowLeft", "ArrowLeft"), go("PageUp"), go("End"), go("ArrowUp"), go("Home"), go("ArrowDown")]).toEqual(["6 kg", "4 kg", "6 kg", "20 kg", "20 kg", "0 kg", "0 kg"]);
    expect(s.querySelector("input.try-slider")!.getAttribute("aria-valuetext")!.replaceAll("\u00a0", " ")).toBe("0 kg, Postage $0");
  });

  test("a key with Ctrl, Cmd or Alt is the browser's", () => {
    const { d, at, key } = wired(PARCEL);
    const s = d.querySelector("section.try")!;
    // `dispatchEvent` gives false for a key that was taken.
    expect([{ ctrlKey: true }, { metaKey: true }, { altKey: true }, {}].map((held) => [key(s, "ArrowRight", held), at(s).says[0]])).toEqual([[true, "5 kg"], [true, "5 kg"], [true, "5 kg"], [false, "6 kg"]]);
  });

  test("of two examples with the same numbers only the one that was pressed is marked", () => {
    const twins = block("", PARCEL_RULE, "Example | Weight | Price per kg | Postage", ["Last year | 5 kg | $4 | $20", "The year before | 5 kg | $4 | $20", "A small box | 5 kg | | $15", "A heavy box | 18 kg | | $40"]);
    const { d, at, press } = wired(twins);
    const s = d.querySelector("section.try")!;
    expect(at(s).on).toEqual(["Last year"]);
    press(s, "The year before");
    expect(at(s).on).toEqual(["The year before"]);
  });

  test("a rule in the small window a link shows is left alone", () => {
    const { d, at, press, drag } = wired(PARCEL);
    const s = d.querySelector("section.try")!;
    const before = at(s);
    const peek = d.createElement("div");
    peek.className = "wiki-ref-peek";
    s.replaceWith(peek);
    peek.append(s);
    press(s, "A heavy box");
    drag(s, "14");
    expect(at(s)).toEqual(before);
  });

  test("at every example it says what the server drew, and what the table says", () => {
    for (const [md, language, says] of [[PARCEL, "en", ["$15", "$20", "$40"]], [LATE, "no", ["12 kr", "0 kr", "50 kr"]]] as const) {
      const { d, at, press } = wired(md, language);
      const s = d.querySelector("section.try")!;
      const dot = () => s.querySelector(".try-dot")!.getAttribute("style")!.match(/[\d.]+(?=%)/g)!.map((n) => Number(n).toFixed(1));
      const drawn = [at(s), dot()];
      expect(all(s, ".try-example").map((b) => (press(s, b.textContent!), at(s).says[1]!))).toEqual([...says]);
      press(s, all(s, ".try-example")[0]!.textContent!);
      expect([at(s), dot()]).toEqual(drawn);
    }
  });
});

describe("the name in bold", () => {
  const NAMES = ["**Postage**", "***Postage***", "_**Postage**_", "** Postage **", "**`Postage`**", "**[[box\\|Postage]]**", "**Post** **age**", "__Postage__", "`**Postage**`", "**Postage", "*Postage*", "**Postage** (all)", "**Post** and **age**"];
  test.each(NAMES)("%s is the answer exactly when the reader draws all of it in bold", (name) => {
    const md = block("", [...PARCEL_RULE.slice(0, -1), `${name} | the lower of By weight and Ceiling`], `Example | Weight | ${name}`, ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"]);
    const d = open(reader(md));
    const cell = all(d, "table")[0]!.querySelector("tr:last-child td")!;
    const bold = all(cell, "strong").map((e) => e.textContent).join("").replace(/\s/g, "") === cell.textContent!.replace(/\s/g, "");
    expect([name, all(d, "section.try").length === 1]).toEqual([name, bold]);
    if (!bold) expect(words(d, ".try-fault")[0]).toContain("has no row in bold");
  });
  test("a name with underscores beside the answer is no second answer", () => {
    const d = open(reader(block("", ["Weight | 0–20 kg", "__proto__ | $3", "**Postage** | __proto__ × Weight"], "Example | Weight | Postage", ["A small box | 5 kg | $15"])));
    expect(words(d, ".try-fault")).toEqual([]);
    expect(all(d, "section.try")).toHaveLength(1);
  });
});

describe("every other surface has the two tables", () => {
  test("a peek and Discuss leave the picture out and show the tables", () => {
    const d = open(reader(`## The post\n\n${PARCEL}`));
    const body = d.createElement("div");
    body.append(...peekParts(d.querySelector("h3")!).body);
    expect(all(body, "svg, button, input, .try, .try-plot, .vc-table")).toEqual([]);
    expect(all(body, "table")).toHaveLength(2);
    all(d, DISCUSS_TEXT_SKIP).forEach((e) => e.remove());
    expect(all(d, ".vc-table table")).toHaveLength(2);
    expect(d.body.textContent).not.toContain("would have given");
  });
  test("chat and email have tables, Telegram and Slack text; the last three have the title above", () => {
    const tables = (html: string) => html.split("<table").length - 1;
    expect([tables(formatWebHtml(PARCEL)), tables(formatEmailHtml(PARCEL))]).toEqual([2, 2]);
    expect(formatWebHtml(PARCEL)).not.toMatch(/try-|vc-/);
    for (const text of [formatTelegramHtml(PARCEL), formatSlackMrkdwn(PARCEL), formatEmailHtml(PARCEL)]) {
      expect(text.indexOf("What does the parcel cost?")).toBeGreaterThanOrEqual(0);
      expect(text.indexOf("What does the parcel cost?")).toBeLessThan(text.indexOf("Price per kg"));
      expect(text).toContain("the lower of By weight and Ceiling");
      expect(text).not.toMatch(/TryRule|try-/);
    }
    expect(formatTelegramHtml(PARCEL)).toStartWith("<b>What does the parcel cost?</b>\n");
    expect(formatSlackMrkdwn(PARCEL)).toStartWith("*What does the parcel cost?*\n");
    for (const out of [formatTelegramHtml(PARCEL.replace(/ title="[^"]*"/, "")), formatSlackMrkdwn(PARCEL.replace(/ title="[^"]*"/, ""))]) expect(out).not.toMatch(/undefined|<b><\/b>|\*\*/);
  });
  const titled = (title: string) => PARCEL.replace(/title="[^"]*"/, () => `title="${title}"`);
  const bare = PARCEL.replace(/ title="[^"]*"/, "");
  test("the title above the tables is the text the reader prints", () => {
    const heads = (title: string) => [
      /^<b>(.*)<\/b>\n/.exec(formatTelegramHtml(titled(title)))?.[1],
      /^\*(.*)\*\n/.exec(formatSlackMrkdwn(titled(title)))?.[1],
      /^<div[^>]*><strong>(.*?)<\/strong><\/div>/.exec(formatEmailHtml(titled(title)))?.[1],
    ];
    for (const title of ["A **bold** `code` title", "What does a [[box|parcel]] cost?", "***A*** [box](https://example.com) and [[Late]]", "What does <b>it</b> cost"]) {
      const shown = words(open(reader(titled(title))), ".vc-caption")[0]!;
      expect([title, ...heads(title)]).toEqual([title, shown, shown, shown]);
    }
  });
  test.each([" ", "", "** **"])("a title with no text is no heading: «%s»", (title) => {
    expect([formatTelegramHtml, formatSlackMrkdwn, formatEmailHtml].map((f) => f(titled(title)))).toEqual([formatTelegramHtml, formatSlackMrkdwn, formatEmailHtml].map((f) => f(bare)));
    expect(formatEmailHtml(bare)).toStartWith("<table");
  });
  test("what is left of markup in a title is text on each surface", () => {
    const quoted = titled("5 < 6 & <!channel> <img src=x onerror=go() 'a' _b &quot;b&quot; &lt;i&gt;");
    const [telegram, slack, email] = [formatTelegramHtml, formatSlackMrkdwn, formatEmailHtml].map((f) => f(quoted).split("\n")[0]!.split("</div>")[0]!);
    expect(telegram).toBe("<b>5 &lt; 6 &amp; &lt;img src=x onerror=go() 'a' _b &quot;b&quot; &lt;i&gt;</b>");
    expect(slack).toBe("*5 &lt; 6 &amp; &lt;img src=x onerror=go() 'a' \uFF3Fb \"b\" &lt;i&gt;*");
    expect(email).toEndWith("<strong>5 &lt; 6 &amp; &lt;img src=x onerror=go() 'a' _b &quot;b&quot; &lt;i&gt;</strong>");
  });
  test("the chat's bundle carries none of the view", async () => {
    const built = await Bun.build({ entrypoints: [new URL("../chat/views/components/web-format-browser.ts", import.meta.url).pathname], target: "browser" });
    const js = await built.outputs[0]!.text();
    expect(js).toContain("tryRuleView");
    expect(js).not.toMatch(/try-slider|Try the rule|the lower of/);
  });
});
