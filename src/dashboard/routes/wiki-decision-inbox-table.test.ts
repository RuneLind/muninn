/** The Your work board draws a card's table (`ParsedQuestion.drawBody`) wherever it stands. */
import { afterAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseBlocks } from "../../format/markdown-ast.ts";
import { parseQuestions } from "../../format/question.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { renderWikiHtml } from "../../wiki/render.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { readDecisionInbox, renderInboxBody, type InboxCard } from "./wiki-decision-inbox.ts";

const TABLE = "| What | A | B |\n|---|---|---|\n| Door | red | blue |";
const LIST = "- **A — Keep it:** why\n- **B — Change it:** why";
const REC = "**Recommendation: A.** why";
const inbox = (...parts: string[]) => {
  const [q] = parseQuestions(parseBlocks(`<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>`));
  return renderInboxBody(q!.drawBody, q!.choices);
};
const tables = (html: string | undefined) => (html?.match(/<table>/g) ?? []).length;

describe("a table on the board", () => {
  test("before the answers and after the recommendation: a table and the answer rows", () => {
    const before = inbox(TABLE, LIST, REC);
    expect(before.question).toBe("Paint the shed?");
    expect(tables(before.structured?.context)).toBe(1);
    expect(before.structured?.rows.map((r) => r.letter)).toEqual(["A", "B"]);
    const after = inbox(LIST, REC, TABLE);
    expect(tables(after.structured?.recommendation?.why)).toBe(1);
    expect(after.structured?.rows).toHaveLength(2);
  });
  test("between them: a table, and no answer rows", () => {
    const between = inbox(LIST, TABLE, REC);
    expect(between.structured).toBeNull();
    expect(tables(between.bodyHtml)).toBe(1);
  });
  test("two tables stay two", () => {
    expect(tables(inbox(TABLE, TABLE, LIST).bodyHtml)).toBe(2);
    expect(tables(inbox(`<Fold title="More">\n\n${TABLE}\n\n</Fold>`, TABLE, LIST).bodyHtml)).toBe(2);
  });
});

/** A package; `needs` are its cells under «Needs», one for each of the two rows. */
const pkg = (needs?: [string, string]) => {
  const cell = (s: string) => (needs ? ` ${s} |` : "");
  return `| Part | Price |${cell("Needs")} A | B |\n|---|---|${needs ? "---|" : ""}---|---|\n| 1 Spade | $20 |${cell(needs?.[0] ?? "")} ✓ | ✓ |\n| 2 Barrow | $60 |${cell(needs?.[1] ?? "")} | ✓ |\n| **Total** | $80 |${cell("")} | |`;
};
/** A visit; `row` is what its second step says under «Row». */
const visit = (row = "2") => `| Step | Who | Today | With it | Row |\n|---|---|---|---|---|\n| Digs | You | By hand | Fast | 1 |\n| Carries | Ann | In a bag | In one go | ${row} |`;
/** Another visit than {@link visit}, told apart by who carries. */
const otherVisit = () => visit().replaceAll("Ann", "Bob");
const fold = (...parts: string[]) => `<Fold title="More">\n\n${parts.join("\n\n")}\n\n</Fold>`;
const PROSE = "One sentence between the answers and the recommendation.";

/** The cards of one page as the route serves them, by id. */
async function serve(bodies: Record<string, string[]>, choices: Record<string, string> = {}, question = "Paint the shed?", language?: "no"): Promise<Record<string, InboxCard>> {
  const root = await testTempDir(path.join(tmpdir(), "muninn-inbox-table-"));
  const page = Object.entries(bodies).map(([id, parts]) => `<Question id="${id}" choices="${choices[id] ?? "A|B"}">\n\n**${question}**\n\n${parts.join("\n\n")}\n\n</Question>\n`);
  await Bun.write(path.join(root, "plans/shed.mdx"), `---\ntitle: Shed\n---\n\n${page.join("\n")}`);
  if (language) await Bun.write(path.join(root, ".wiki-reader.json"), JSON.stringify({ language }));
  __resetWikiCacheForTest();
  const body = await readDecisionInbox({ name: "shed", root, source: "extra" }, {
    registry: () => [],
    workMapWikis: () => [],
    answerConfig: () => ({ wikis: new Set(["shed"]), owner: "Test Owner (T000001)", groups: new Map() }),
    answers: async () => [],
    git: async () => ({ ok: false, stdout: "", stderr: "no commits yet", exitCode: 128 }),
    now: Date.now,
  });
  return Object.fromEntries(body.cards.map((c) => [c.id, c]));
}
const shown = (c: InboxCard) => c.structured?.context ?? c.bodyHtml;
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const why = (html: string) => /<p class="q-note qv-why"[^>]*>([^<]*)<\/p>/.exec(html)?.[1] ?? null;

describe("a package's picture on the board", () => {
  afterAll(() => __resetWikiCacheForTest());

  test("a visit or a «Needs» that names rows gives the picture, whether the card splits into rows or not", async () => {
    const c = await serve({
      visit: [pkg(), visit(), LIST, REC],
      needs: [pkg(["", "1"]), LIST, REC],
      needsProse: [pkg(["", "1"]), LIST, PROSE, REC],
      needsVisit: [pkg(["", "1"]), visit(), LIST, REC],
    });
    for (const [id, card] of Object.entries(c)) {
      const html = shown(card);
      expect([id, count(html, /<section /g), count(html, /class="qp-needs"/g), count(html, /class="qv"/g), card.pictureLanguage]).toEqual([id, 1, id === "visit" ? 0 : 1, id.toLowerCase().includes("visit") ? 1 : 0, "en"]);
      expect(card.structured === null).toBe(id === "needsProse");
    }
  });

  test("a visit that is not drawn is a table with the page's own sentence right under it", async () => {
    const bodies = {
      pack: [pkg(), visit("9"), "Then this.", LIST, REC],
      packNeeds: [pkg(["", "1"]), visit("9"), LIST, REC],
      packProse: [pkg(), visit("9"), LIST, PROSE, REC],
      packSameText: [pkg(), visit().replace("In a bag", "**In one go**"), LIST, REC],
      badNeeds: [pkg(["", "7"]), visit(), LIST, REC],
      noPackage: ["First this.", visit(), "Then this.", LIST, REC],
      noPackageProse: [visit(), LIST, PROSE, REC],
      answerTable: [TABLE, visit(), LIST, REC],
    };
    const c = await serve(bodies);
    for (const [id, parts] of Object.entries(bodies)) {
      const page = renderWikiHtml(`<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>`, () => undefined, { wiki: "shed", views: true, question: { questionsTo: [], language: "en", answerable: true } });
      const html = shown(c[id]!);
      expect([id, why(html)]).toEqual([id, why(page)]);
      expect(why(html)).toStartWith("Shown as a table and not as a picture: ");
      expect(html).toMatch(/In one go[^]*<\/table>(<\/div>)?\s*<p class="q-note qv-why"/);
      expect(count(html, /qv-why/g)).toBe(1);
      // Only a package has rows to tick: an answer table stays a table.
      const isPackage = id.startsWith("pack") || id === "badNeeds";
      expect([id, count(html, /<section /g), c[id]!.pictureLanguage !== undefined]).toEqual([id, isPackage ? 1 : 0, isPackage]);
      expect(c[id]!.structured === null).toBe(id.endsWith("Prose"));
      // The list of answers stands in the text only when the board has no rows for them.
      expect([id, html.includes("Keep it:</strong>")]).toEqual([id, id.endsWith("Prose")]);
      if (id === "noPackage") expect(html.replace(/<[^>]*>/g, "").trim()).toMatch(/^First this\.[^]*Then this\.$/);
    }
  });

  test("no blank lines around the picture or the lists: the board shows every line end; code keeps its own", async () => {
    const code = "```\nfirst\n\n\nlast\n```";
    const parts = ["Before it.", pkg(["", "1"]), "Between.", visit(), "- one\n- two", "After it.", code];
    // An empty quote is no box either.
    const c = await serve({ rows: [...parts, LIST, REC], prose: [...parts, LIST, PROSE, REC], quote: [">", ...parts, ">", LIST, REC] });
    for (const [id, card] of Object.entries(c)) {
      const html = shown(card);
      expect([id, count(html, /<section /g), html.includes("first\n\n\nlast")]).toEqual([id, 1, true]);
      expect([id, html.replace(/<pre[^]*?<\/pre>/g, "code").match(/^\n|\n\n|\n<section |<\/section>\n|\n$/g) ?? []]).toEqual([id, []]);
      expect([id, count(html, /<blockquote/g)]).toEqual([id, 0]);
    }
  });

  test("a wrong need and a second visit: the board says what the page says", async () => {
    const second = "Shown as a table and not as a picture: this card already has a visit, so this table is not drawn.";
    const c = await serve({
      wrongNeed: [pkg(["", "1, 9"]), LIST, REC],
      needsItself: [pkg(["", "2"]), LIST, REC],
      second: [pkg(), visit(), visit(), LIST, REC],
    });
    const read = Object.entries(c).map(([id, card]) => [id, why(shown(card)), count(shown(card), /<section /g), count(shown(card), /class="qv"/g), card.pictureLanguage]);
    expect(read.sort()).toEqual([
      ["needsItself", "The row «2 Barrow» needs itself.", 1, 0, "en"],
      ["second", second, 1, 1, "en"],
      ["wrongNeed", "The row «2 Barrow» needs «9», which is no row of the package.", 1, 0, "en"],
    ]);
  });

  test("on a Norwegian wiki the picture and the reason are in Norwegian, and the card says so", async () => {
    const c = await serve({ drawn: [pkg(), visit(), LIST, REC], fault: [pkg(), visit("9"), LIST, REC], need: [pkg(["", "1, 9"]), LIST, REC] }, {}, undefined, "no");
    expect(Object.values(c).map((card) => card.pictureLanguage)).toEqual(["no", "no", "no"]);
    expect([shown(c.drawn!).includes("Ett besøk, steg for steg"), shown(c.drawn!).includes("One visit")]).toEqual([true, false]);
    expect(why(shown(c.fault!))).toBe("Vist som tabell og ikke som tegning: steget «Carries» viser til «9», som ikke er en rad i pakken.");
    expect(why(shown(c.need!))).toBe("Raden «2 Barrow» trenger «9», som ikke er en rad i pakken.");
  });

  describe("the board draws the page's package and visit, whatever other tables the card or its folds hold", () => {
    const SECOND = "this card already has a visit, so this table is not drawn";
    const UNKNOWN = "the step «Carries» names «9», which is no row of the package";
    /** The parts; then tables with rows to tick, visits drawn and the reasons, on both. */
    const CASES: Record<string, [parts: string[], packages: number, visits: number, reasons: string[]]> = {
      secondInFold: [[pkg(), visit(), fold(otherVisit()), LIST, REC], 1, 1, []],
      secondInFoldFirst: [[fold(otherVisit()), pkg(), visit(), LIST, REC], 1, 1, []],
      secondInFoldBetween: [[pkg(), fold(otherVisit()), visit(), LIST, REC], 1, 1, []],
      sameVisitInFold: [[fold(visit()), pkg(), visit(), LIST, REC], 1, 1, []],
      foldInFold: [[pkg(), fold("Words.", fold(otherVisit())), visit(), LIST, REC], 1, 1, []],
      visitFirstAndFold: [[visit(), fold(otherVisit()), pkg(), LIST, REC], 1, 1, []],
      foldAfterAnswers: [[pkg(), visit(), LIST, REC, fold(otherVisit())], 1, 1, []],
      foldRightAfterAnswers: [[pkg(), visit(), LIST, fold(otherVisit()), REC], 1, 1, []],
      ordinaryInFold: [[pkg(), fold("| Day | Rain |\n|---|---|\n| One | much |"), visit(), LIST, REC], 1, 1, []],
      answerTableInFold: [[fold(TABLE), pkg(), visit(), LIST, REC], 1, 1, []],
      packageInFoldFirst: [[fold(pkg(["", "9, 1"]).replace("Barrow", "Ladder")), pkg(), visit(), LIST, REC], 1, 1, []],
      packageInFoldAfter: [[pkg(["", "1"]), visit(), fold(pkg().replace("Barrow", "Ladder")), LIST, REC], 1, 1, []],
      answersInFold: [[pkg(), fold(LIST), visit(), LIST, REC], 1, 1, []],
      onlyAnswersInFold: [[pkg(), fold(LIST), visit(), REC], 1, 1, []],
      secondBesideFold: [[pkg(), visit(), otherVisit(), fold(otherVisit()), LIST, REC], 1, 1, [SECOND]],
      bothBeforePackage: [[visit(), otherVisit(), fold(otherVisit()), pkg(), LIST, REC], 1, 1, [SECOND]],
      brokenAndGoodInFold: [[pkg(), visit("9"), fold(otherVisit()), LIST, REC], 1, 0, [UNKNOWN]],
      brokenAfterGoodInFold: [[fold(otherVisit()), pkg(), visit("9"), LIST, REC], 1, 0, [UNKNOWN]],
      needsAndVisitInFold: [[pkg(["", "1"]), fold(visit()), LIST, REC], 1, 0, []],
    };
    test("each card, on the page and on the board", async () => {
      const c = await serve(Object.fromEntries(Object.entries(CASES).map(([id, [parts]]) => [id, parts])));
      const read = (html: string) => ({
        drawn: [count(html, /<section class="vc qt qp"/g), count(html, /class="qv"/g), [...html.matchAll(/qv-why"[^>]*>Shown as a table and not as a picture: ([^<]*)\.</g)].map((m) => m[1]!)],
        // The rows to tick, and the steps with their lists: the same, not only as many.
        same: [/data-qp="[^"]*"/.exec(html)?.[0], /<div class="qv"[^]*?(?=<div class="vc-table)/.exec(html)?.[0]?.replace(/\s+/g, " ")],
      });
      const page = Object.entries(CASES).map(([id, [parts]]) => [id, read(renderWikiHtml(`<Question id="O1" choices="A|B">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>`, () => undefined, { wiki: "shed", views: true, question: { questionsTo: [], language: "en", answerable: false } }))] as const);
      const board = Object.keys(CASES).map((id) => [id, read(shown(c[id]!))] as const);
      const want = Object.entries(CASES).map(([id, [, ...drawn]]) => [id, drawn]);
      expect(page.map(([id, r]) => [id, r.drawn])).toEqual(want);
      expect(board.map(([id, r]) => [id, r.drawn])).toEqual(want);
      expect(board.map(([id, r]) => [id, ...r.same])).toEqual(page.map(([id, r]) => [id, ...r.same]));
      expect(page.filter(([, r]) => r.same[1]?.includes("Carries")).length).toBe(want.length - 3);
      expect(Object.values(c).filter((card) => card.pictureLanguage !== "en")).toEqual([]);
    });
    test("a table in a fold stands on the board as a table, with no word under it", async () => {
      const { a } = await serve({ a: [pkg(), visit(), fold(otherVisit()), LIST, REC] });
      const after = shown(a!).split("</section>").at(-1)!;
      expect([count(after, /<table>/g), count(after, /Bob/g), count(after, /<p /g)]).toEqual([1, 1, 0]);
    });
    test("plain tables when the page has no package and the board would find one in a fold", async () => {
      const c = await serve({ after: [visit(), fold(pkg()), LIST, REC], before: [fold(pkg(["", "1"])), visit(), LIST, REC] });
      for (const [id, card] of Object.entries(c)) expect([id, count(shown(card), /<table>/g), count(shown(card), /<section|qv-why/g), card.pictureLanguage]).toEqual([id, 2, 0, undefined]);
    });
  });

  describe("what stands beside the card's own package and visit, wherever it stands", () => {
    const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const page = (parts: string[], choices = "A|B", question = "Paint the shed?") => renderWikiHtml(`<Question id="O1" choices="${choices}">\n\n**${question}**\n\n${parts.join("\n\n")}\n\n</Question>`, () => undefined, { wiki: "shed", views: true, question: { questionsTo: [], language: "en", answerable: false } });
    /** What a person sees of the picture: the boxes in order, the recommended one, the rows with what they need and add up to, the steps, and each reason with the table over it. */
    const picture = (html: string) => ({
      // An answer table that is no package has boxes on the page alone.
      boxes: !html.includes("data-qp=") ? [] : [...html.matchAll(/class="qt-pick"[^>]*>([^<]*)<[^]*?<span class="qt-tags">([^]*?)<\/span><\/div>/g)].map((m) => [m[1]!, words(m[2]!)]),
      data: /data-qp="([^"]*)"/.exec(html)?.[1] ?? "",
      plot: words(/<div class="qp-rows"[^]*?(?=<div class="vc-table)/.exec(html)?.[0] ?? ""),
      steps: count(html, /data-qv-step=/g),
      reasons: [...html.matchAll(/qv-why"[^>]*>([^<]*)</g)].map((m) => [m[1]!, words(html.slice(0, m.index).split("<table>").at(-1)!)]),
    });
    /** All the board shows of a card, its answer rows and the text after them included. */
    const all = (c: InboxCard) => [shown(c), ...(c.structured?.rows.flatMap((r) => [r.label, r.why]) ?? []), c.structured?.recommendation?.why ?? ""].join("\n");
    const tableTexts = (html: string) => [...html.matchAll(/<table>[^]*?<\/table>/g)].map((m) => words(m[0])).sort();
    const sun = (rows = "| x | y |", heads = "| Sun | Moon |") => `${heads}\n|---|---|\n${rows}`;
    const OTHER_WORDS = "- **A — Other:** x\n- **B — Else:** y";
    const BESIDE: Record<string, string> = {
      ordinary: sun(),
      comparison: TABLE,
      otherPackage: pkg(["", "1"]).replace("Barrow", "Ladder"),
      samePackage: pkg(),
      sameVisit: visit(),
      otherVisit: otherVisit(),
      wrongVisit: visit("9"),
      onlyBlankRows: sun("| | |"),
      oneBlankRow: sun("| x | y |\n| | |\n| z | w |"),
      oneColumn: "| Sun |\n|---|\n| x |",
      emptyHeadings: sun("| x | y |", "| | |"),
      escapedBar: sun("| x \\| z | y |"),
      codeBar: sun("| `x \\| z` | y |"),
      link: sun("| [[sky|The sky]] | y |"),
      fenceOfThree: `\`\`\`\n${sun()}\n\`\`\``,
      fenceOfFour: `\`\`\`\`md\n\`\`\`\n${sun()}\n\`\`\`\n\`\`\`\``,
      quote: `> Said once.\n>\n${sun().replace(/^/gm, "> ")}`,
      listWithTable: `- one\n\n${sun().replace(/^/gm, "  ")}`,
      answersInOtherWords: OTHER_WORDS,
      answersInTheSameWords: LIST,
      oneAnswer: "- **A** is what we do today.\n- Something else.",
    };
    const WRAP: Record<string, (x: string) => string> = { fold, foldInFold: (x) => fold("Words.", fold(x)), callout: (x) => `<Callout type="note">\n\n${x}\n\n</Callout>`, direct: (x) => x };
    const PLACE: Record<string, (x: string, own: string[]) => string[]> = {
      before: (x, own) => [x, "Between them.", ...own, LIST, REC],
      between: (x, own) => [own[0]!, x, ...own.slice(1), LIST, REC],
      after: (x, own) => [...own, x, "After it.", LIST, REC],
      afterAnswers: (x, own) => [...own, LIST, REC, x],
    };

    /** Page against board; the parts of each card by id. */
    async function same(cards: Record<string, string[]>, choices = "A|B", plainOnBoard: string[] = []) {
      const c = await serve(cards, Object.fromEntries(Object.keys(cards).map((id) => [id, choices])));
      const pages = Object.entries(cards).map(([id, parts]) => [id, page(parts, choices)] as const);
      expect(pages.filter(([id]) => count(all(c[id]!), /<section|qv-why/g) === 0).map(([id]) => id)).toEqual(plainOnBoard);
      const drawn = pages.filter(([id]) => !plainOnBoard.includes(id));
      expect(drawn.map(([id]) => [id, picture(shown(c[id]!))])).toEqual(drawn.map(([id, html]) => [id, picture(html)]));
      return { c, pages };
    }

    // The card's list of answers now stands before the visit, so the page has a package alone.
    const ALONE = ["answersInOtherWords-before", "answersInOtherWords-between", "answersInTheSameWords-before", "answersInTheSameWords-between", "oneAnswer-before", "oneAnswer-between"];
    for (const [where, wrap] of Object.entries(WRAP)) {
      test(`${where}: the page's picture, and every other table once`, async () => {
        const places = Object.entries(PLACE).filter(([place]) => where === "direct" || where === "fold" || place === "between");
        const cards = Object.fromEntries(Object.entries(BESIDE).flatMap(([what, x]) => places.map(([place, put]) => [`${what}-${place}`, put(wrap(x), [pkg(), visit()])])));
        const { c, pages } = await same(cards, "A|B", where === "direct" ? ALONE : []);
        // Of a table that stands after the answers the board draws the text behind the recommendation, as on any card.
        const before = pages.filter(([id]) => !id.endsWith("afterAnswers"));
        expect(before.map(([id]) => [id, tableTexts(all(c[id]!))])).toEqual(before.map(([id, html]) => [id, tableTexts(html)]));
        for (const [id] of before) for (const once of ["Between them.", "After it.", "Words.", "Said once.", "Something else.", "is what we do today."]) {
          if (cards[id]!.join("\n").includes(once)) expect([id, once, all(c[id]!).split(once).length - 1]).toEqual([id, once, 1]);
        }
        // Nothing in a fold or a callout changes the card's own two.
        if (where !== "direct") {
          const read = pages.map(([id, html]) => [id, picture(html).steps, picture(html).boxes, picture(html).reasons]);
          expect(read).toEqual(pages.map(([id]) => [id, 2, [["A: Keep it", "Recommended"], ["B: Change it", ""]], []]));
        }
      });
    }

    test("a package whose rows need each other, and own tables with links, bars, code and empty cells", async () => {
      const { c } = await same({
        needs: [fold(OTHER_WORDS), pkg(["", "1"]), LIST, REC],
        needsBlank: [pkg(["", "1"]), fold(BESIDE.onlyBlankRows!), fold(BESIDE.fenceOfFour!), LIST, REC],
        wrongNeed: [pkg(["", "1, 9"]), fold(OTHER_WORDS), fold(pkg()), LIST, PROSE, REC],
        link: [pkg().replace("Barrow", "[[barrow|A *b* cart]]"), visit().replace("In a bag", "[[bag|Bag \\| sack]]"), LIST, REC],
        bar: [pkg(["", "1"]).replace("Barrow", "Cart \\| sled"), visit().replace("By hand", "`a \\| b`"), LIST, REC],
        marks: [pkg().replace("1 Spade", "**1 Spade**").replace("Barrow", "`Barrow`"), visit().replace("By hand", ""), LIST, REC],
        firstLineNoQuestion: [visit("9"), pkg(), LIST, REC],
      });
      expect(shown(c.link!)).toContain("A *b* cart");
      expect(c.link!.packageRows).toEqual(["1 Spade", "2 A *b* cart"]);
    });

    test("the recommendation is the page's own, in a fold or in the question line too", async () => {
      const { c } = await same({ fold: [pkg(), visit(), fold("**Recommendation: B.** then"), LIST, REC], last: [pkg(), visit(), LIST, REC, fold("**Recommendation: B.** then")] });
      expect(Object.entries(c).map(([id, card]) => [id, picture(shown(card)).boxes.map(([, tag]) => tag)]).sort()).toEqual([["fold", ["", "Recommended"]], ["last", ["Recommended", ""]]]);
      const asked = "Recommendation: B. Do you agree?";
      const { a } = await serve({ a: [pkg(), visit(), LIST, REC] }, {}, asked);
      const boxes = picture(page([pkg(), visit(), LIST, REC], "A|B", asked)).boxes;
      expect(boxes.map(([, tag]) => tag)).toEqual(["", "Recommended"]);
      expect(picture(shown(a!)).boxes).toEqual(boxes);
    });

    test("answers that are links keep their own name in the boxes", async () => {
      const answers = "[[red|Red]]|[[blue|Blue]]";
      const linked = (s: string) => s.replace("| A | B |", "| [[red|Red]] | [[blue|Blue]] |");
      const { c } = await same({ a: [linked(pkg()), fold(sun()), visit(), "Pick one.", "**Recommendation: [[red|Red]].** why"] }, answers);
      expect([...shown(c.a!).matchAll(/data-qt-choice="([^"]*)"/g)].map((m) => m[1]!)).toEqual(c.a!.choices);
    });

    test("a link before the picture is its text, and markup in that text is no markup", async () => {
      const link = "[[x|<b onclick=1>Bold</b> & co]]";
      const { a } = await serve({ a: [`See ${link}.`, pkg(["", "1"]).replace("1 Spade", `1 ${link}`), LIST, REC] });
      const html = shown(a!);
      expect([count(html, /<section /g), count(html, /<b\b/g), html.includes("See &lt;b onclick=1&gt;Bold&lt;/b&gt; &amp; co.")]).toEqual([1, 0, true]);
    });

    test("what stands under a point before the answers stays there, on a card with no rows for them", async () => {
      const { a } = await serve({ a: [pkg(["", "1"]), `- Note first.\n  - Under it.\n${LIST}`, PROSE, REC] });
      expect([count(shown(a!), /<section /g), a!.structured]).toEqual([1, null]);
      expect(words(shown(a!).split("</section>")[1]!)).toStartWith("Note first. Under it. A — Keep it: why B — Change it: why");
      expect(count(shown(a!), /Under it\./g)).toBe(1);
    });

    test("a list in front of the answers' own rows stays on the board", async () => {
      const { c } = await same({
        oneList: [pkg(), visit(), `- Note first.\n${LIST}`, REC],
        twoLists: [pkg(), visit(), "- Note first.", fold(LIST), REC],
        foldList: [pkg(), visit(), fold("- Note first."), LIST, REC],
      });
      for (const [id, card] of Object.entries(c)) expect([id, card.structured?.rows.length, all(card).split("Note first.").length - 1, all(card).split("Keep it").length - 1]).toEqual([id, 2, 1, id === "twoLists" ? 1 : 3]);
    });

    test("what stands before the picture reads as on a card without one: no line end inside a paragraph, a point or a quote", async () => {
      const text = ["One line\nand its rest.\n\nNext one.", "## A  heading", "- a point\n  goes on\n  - and under\n    it too\n- last", "> said\n> so"];
      const c = await serve({ with: [...text, pkg(["", "1"]), LIST, REC], without: [...text, pkg(), LIST, REC] });
      const lead = (id: string) => shown(c[id]!).split(id === "with" ? "<section " : "<table>")[0]!.trim();
      expect(lead("with")).toBe(lead("without").replace(/<div[^>]*>$/, "").trim());
      expect(lead("with")).toContain("One line and its rest.");
      const { more } = await serve({ more: ["- a point\n\n  and more\n  here", pkg(["", "1"]), LIST, REC] });
      expect(shown(more!)).toContain("<li>a point<p>and more here</p></li>");
    });

    test("a package or a visit after the answers' rows, or answers under a point in a list: plain tables", async () => {
      const cards = { after: [LIST, REC, pkg(["", "1"])], visitFirst: [visit(), LIST, REC, pkg()], visitAfterFold: [pkg(), fold(LIST), REC, visit()], nested: [pkg(), visit(), `- Pick:\n${LIST.replace(/^/gm, "  ")}`, REC], halfNested: [pkg(), visit(), "- Pick:\n  - **A — Keep it:** why\n- **B — Change it:** why", REC], numbered: [pkg(), visit(), `1. **A — Any day:** so\n${LIST.replace(/^/gm, "   ")}`, REC] };
      const c = await serve(cards);
      for (const [id, parts] of Object.entries(cards)) {
        expect([id, count(all(c[id]!), /<section|qv-why/g), c[id]!.pictureLanguage]).toEqual([id, 0, undefined]);
        expect([id, tableTexts(all(c[id]!))]).toEqual([id, tableTexts(page(parts))]);
        if (id === "numbered") expect(words(all(c[id]!))).toContain("A — Any day: so");
      }
    });
  });

  test("every other kind of card is served as it was, byte for byte", async () => {
    const kinds: Record<string, string[]> = {
      yesNo: ["Do it?"],
      text: ["Say what you think."],
      choices: [LIST, REC],
      choicesProse: [LIST, PROSE, REC],
      table: [TABLE, LIST, REC],
      tableAfter: [LIST, TABLE, REC],
      package: [pkg(), LIST, REC],
      packageIntro: ["First this.", pkg(), "Then this.", LIST],
      packageProse: [pkg(), LIST, PROSE, REC],
      packageAfter: [LIST, pkg(), REC],
      needsEmpty: [pkg(["", ""]), LIST, REC],
      needsText: [pkg(["", "a dry day"]), LIST, REC],
      otherTable: ["| Step | Who | Today |\n|---|---|---|\n| Digs | You | By hand |", pkg(), LIST, REC],
      folded: [`<Fold title="More">\n\n${pkg(["", "1"])}\n\n${visit("9")}\n\n</Fold>`, LIST, REC],
      foldedVisit: [pkg(), `<Fold title="More">\n\n${visit("9")}\n\n</Fold>`, LIST, REC],
      foldedVisitOnly: [`<Fold title="More">\n\n${visit()}\n\n</Fold>`, LIST, REC],
    };
    const choices: Record<string, string> = { yesNo: "yes|no", text: "" };
    const c = await serve(kinds, choices);
    expect(Object.keys(c).sort()).toEqual(Object.keys(kinds).sort());
    for (const [id, parts] of Object.entries(kinds)) {
      const [q] = parseQuestions(parseBlocks(`<Question id="O1" choices="${choices[id] ?? "A|B"}">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>`));
      const { question, bodyHtml, structured } = c[id]!;
      expect([id, { question, bodyHtml, structured }]).toEqual([id, renderInboxBody(q!.drawBody, q!.choices)]);
      expect([id, "pictureLanguage" in c[id]!, count(shown(c[id]!), /qv-why|<section/g)]).toEqual([id, false, 0]);
    }
  });
});
