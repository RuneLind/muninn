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
const PROSE = "One sentence between the answers and the recommendation.";

/** The cards of one page as the route serves them, by id. */
async function serve(bodies: Record<string, string[]>, choices: Record<string, string> = {}): Promise<Record<string, InboxCard>> {
  const root = await testTempDir(path.join(tmpdir(), "muninn-inbox-table-"));
  const page = Object.entries(bodies).map(([id, parts]) => `<Question id="${id}" choices="${choices[id] ?? "A|B"}">\n\n**Paint the shed?**\n\n${parts.join("\n\n")}\n\n</Question>\n`);
  await Bun.write(path.join(root, "plans/shed.mdx"), `---\ntitle: Shed\n---\n\n${page.join("\n")}`);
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
    const c = await serve({ rows: [...parts, LIST, REC], prose: [...parts, LIST, PROSE, REC] });
    for (const [id, card] of Object.entries(c)) {
      const html = shown(card);
      expect([id, count(html, /<section /g), html.includes("first\n\n\nlast")]).toEqual([id, 1, true]);
      expect([id, html.replace(/<pre[^]*?<\/pre>/g, "code").match(/^\n|\n\n|\n<section |<\/section>\n|\n$/g) ?? []]).toEqual([id, []]);
    }
  });

  test("a wrong need and a second visit: the board says what the page says", async () => {
    const second = "Shown as a table and not as a picture: a card has one visit, and there is one above this.";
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
      // Laid open, the fold's steps would be drawn as this card's visit.
      foldedBesideNeeds: [pkg(["", "1"]), `<Fold title="More">\n\n${visit()}\n\n</Fold>`, LIST, REC],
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
