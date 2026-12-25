import { describe, expect, test } from "bun:test";
import { parseCaseBoard, CASEBOARD_MAX_CASES } from "./case-board.ts";
import { caseLimitState, caseLimitTicks, readCaseLimit, stackMarks, type CaseLimit } from "./case-limit.ts";
import { formatEmailHtml } from "./email-format.ts";
import type { PageFileResult } from "./query-block.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { checkPageText, pageTextFiles } from "../wiki/lint.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { writeFile } from "node:fs/promises";
import { testTempDir } from "../test/temp-dir.ts";
import path from "node:path";
import { Window } from "happy-dom";

// Invented cases only: a lending library.
const YAML = [
  "- {id: LIB-1, status: ok, days: 3, kort: Home early}",
  "- {id: LIB-2, status: ok, days: 14}",
  '- {id: LIB-3, status: wrong, days: 15, kort: "a < b & c"}',
  "- {id: LIB-4, status: wait, days: 40}",
  "- {id: LIB-5, status: wrong, days: 21}",
  '- {id: LIB-6, status: ok, days: "9"}',
  "- {id: LIB-7, status: hold}",
  "",
].join("\n");
const tag = (attrs = 'number="days" limit="14" unit="days"') => `<CaseBoard src="loans.yaml" view="limit" ${attrs} labels="ok:came back in time,wrong:came back late,wait:still out" />`;
const LIMIT = tag();
const files = (text = YAML) => new Map<string, PageFileResult>([["loans.yaml", { ok: true, text }]]);
const reader = (md: string, text?: string, language: "en" | "no" = "en") => renderWikiHtml(md, () => undefined, { views: true, files: files(text), language });
/** The text the page shows: what is `hidden` left out. */
function text(html: string, sel = "body"): string {
  const d = new Window().document;
  d.body.innerHTML = html;
  d.querySelectorAll("[hidden]").forEach((el) => el.remove());
  return d.querySelector(sel)!.textContent;
}
const side = (html: string, s: string) => text(html, `[data-cbl-side="${s}"]`);

function board(yaml: string) {
  const b = parseCaseBoard(yaml);
  if (!b.ok) throw new Error(b.reason);
  return b;
}
const values = (vs: (number | string)[]) => vs.map((v, i) => `- {id: L${i}, status: ok, n: ${v}}`).join("\n");
const read = (vs: (number | string)[], limit: string) => readCaseLimit(board(values(vs)), { number: "n", limit }, "en") as CaseLimit;

describe("a case's numbers", () => {
  test("only a real, finite number of a field the board does not read as text", () => {
    const b = board('- {id: 7, status: ok, note: 3, days: 2.5, text: "4", inf: .inf, nan: .nan, yes: true, list: [1], hex: 0x10}\n');
    expect([...b.cases[0]!.numbers]).toEqual([["days", 2.5], ["hex", 16]]);
  });
});

describe("the axis and the step", () => {
  test("whole numbers move by whole steps, and the axis starts at 0", () => {
    const { config } = read([3, 14, 40], "14");
    expect(config).toEqual({ lo: 0, hi: 40, step: 1, dec: 0, half: 0.5, language: "en" });
    expect(caseLimitTicks(config)).toEqual([0, 10, 20, 30, 40]);
  });
  test.each([
    ["below zero", [-7, 2, 5], "0", { lo: -7, hi: 5, step: 1 }],
    ["decimals", [0.4, 1.2, 3.7], "2", { lo: 0, hi: 3.7, step: 0.05 }],
    ["a limit between the round steps", [0.4, 1.2, 37], "2.35", { lo: 0, hi: 37, step: 0.05 }],
    ["large whole numbers", [1000, 40_000, 90_000], "2000", { lo: 0, hi: 90_000, step: 200 }],
    ["a limit past the highest number stays where the page put it", [1, 2, 3], "9", { lo: 0, hi: 9, step: 1 }],
    ["only zeros", [0, 0, 0], "0", { lo: 0, hi: 1, step: 1 }],
  ])("%s", (_n, vs, limit, want) => {
    const { config } = read(vs, limit);
    expect(config).toMatchObject(want);
    // The slider can stand on the page's own limit.
    expect(Math.abs((Number(limit) - config.lo) / config.step - Math.round((Number(limit) - config.lo) / config.step))).toBeLessThan(1e-6);
  });
  test("a case on the limit is not over it, and its mark stands left of the line", () => {
    const { config } = read([13, 14, 15], "14");
    const s = caseLimitState(config, [13, 14, 15].map((v) => ({ v, status: "ok" })), 14);
    expect([s.under.total, s.over.total]).toEqual(["2 cases", "1 case"]);
    expect(s.x).toBeCloseTo((15 / 16) * 100, 2);
  });
  test("Norwegian writes a decimal comma and a space for thousands", () => {
    const { config } = read([0.5, 1200, 3], "1");
    expect(caseLimitState({ ...config, language: "no" }, [], 1200.5).value).toBe("1\u00a0200,5");
  });
});

describe("the marks", () => {
  const overlaps = (xs: number[], width: number) => {
    const s = stackMarks(xs, width);
    return xs.some((x, i) => xs.some((y, j) => j > i && Math.abs(x - y) * (width / 100) < s.size && Math.abs(s.levels[i]! - s.levels[j]!) * s.step < s.size));
  };
  test("no mark covers another, at both widths", () => {
    const xs = [0, 0, 0, 1, 2, 2, 3, 50, 50.5, 51, 100];
    for (const w of [520, 240]) expect(overlaps(xs, w)).toBe(false);
  });
  test("a pile too tall is pushed together: every case keeps a step of its own, within the height", () => {
    const s = stackMarks(Array.from({ length: CASEBOARD_MAX_CASES }, () => 0), 520);
    expect(new Set(s.levels).size).toBe(CASEBOARD_MAX_CASES);
    expect(s.height).toBeLessThanOrEqual(244);
  });
});

describe("the picture", () => {
  const html = reader(LIMIT);
  test("the count on each side, by status, in the page's own words", () => {
    expect(side(html, "under")).toBe("14 days or less: 2 cases…0 still out✕0 came back late✓2 came back in time");
    expect(side(html, "over")).toBe("Over 14 days: 3 cases…1 still out✕2 came back late✓0 came back in time");
  });
  test("a mark per case with the number, lowest first, and the rows stay", () => {
    expect([...html.matchAll(/cbl-mark"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "LIB-1: came back in time, 3 days", "LIB-2: came back in time, 14 days", "LIB-3: came back late, 15 days", "LIB-5: came back late, 21 days", "LIB-4: still out, 40 days",
    ]);
    expect(html).toContain('data-cb-say="LIB-3 — came back late, 15 days: a &lt; b &amp; c"');
    expect(html.match(/class="cb-row"/g)).toHaveLength(7);
  });
  test("a case without the number is counted and named; text that looks like a number is none", () => {
    expect(text(html)).toContain("2 cases have no number: LIB-6, LIB-7");
  });
  test("Norwegian words on a Norwegian wiki", () => {
    const no = text(reader(tag('number="days" limit="14" unit="dager"'), undefined, "no"));
    for (const words of ["14 dager eller mindre: 2 saker", "Over 14 dager: 3 saker", "2 saker mangler tall"]) expect(no).toContain(words);
  });
  test("its links follow a second board's renamed rows", () => {
    const two = reader(`${LIMIT}\n\n${LIMIT}\n`);
    const hrefs = [...two.matchAll(/class="cbl-ref" href="#([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.filter((h) => h.startsWith("case-lib-4"))).toEqual(["case-lib-4", "case-lib-4-2"]);
    for (const h of hrefs) expect(two).toContain(`<div class="cb-row" id="${h}">`);
    expect([...two.matchAll(/class="cbl"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual(["Cases by days: loans.yaml", "Cases by days: loans.yaml (2)"]);
  });
});

describe("no picture: the reader and the lint give one reason", () => {
  const many = values(Array.from({ length: CASEBOARD_MAX_CASES + 1 }, (_, i) => i));
  test.each([
    ["no number=", tag('limit="14"'), YAML, "number= is missing: the name of the field that holds the number"],
    ["no limit=", tag('number="days"'), YAML, "limit= is missing: where the line stands at first"],
    ["a limit in words", tag('number="days" limit="two weeks"'), YAML, 'limit="two weeks" is not a number'],
    ["a number no case has", tag('number="weeks" limit="2"'), YAML, 'no case has a number in "weeks"'],
    ["two cases", LIMIT, "- {id: a, days: 1}\n- {id: b, days: 2}\n", 'only 2 cases have a number in "days", and the picture needs 3'],
    ["too many cases", tag('number="n" limit="2"'), many, "the file has 501 cases, and the board draws at most 500"],
    ["an empty file", LIMIT, "[]\n", 'no case has a number in "days"'],
  ])("%s", (_n, md, yaml, why) => {
    const html = reader(md, yaml);
    expect(html).not.toContain('class="cbl"');
    expect(text(html)).toContain(`No picture, only the rows: ${why}`);
    const found = checkPageText({ relPath: "plans/c.mdx" }, `# Loans\n\n${md}\n`, [], files(yaml)).filter((f) => f.check === "case-board-labels");
    expect(found.map((f) => [f.line, f.message])).toEqual([[3, `<CaseBoard view="limit">: ${why}; the reader shows the rows alone`]]);
  });
  test("a board that is drawn has no finding, and a file the lint did not read is no reason", () => {
    const lint = (md: string, f?: ReturnType<typeof files>) => checkPageText({ relPath: "plans/c.mdx" }, md, [], f).filter((x) => x.check === "case-board-labels");
    expect(lint(LIMIT, files())).toEqual([]);
    expect(lint(LIMIT)).toEqual([]);
    expect(lint(tag('number="days"'))).toHaveLength(1);
  });
  test("a .md page's file is read for the lint too, since the reader draws it there", async () => {
    const dir = await testTempDir("case-limit-");
    await writeFile(path.join(dir, "loans.yaml"), "- {id: a, days: 1}\n");
    const page = { relPath: "c.md" };
    expect(checkPageText(page, LIMIT, [], await pageTextFiles(dir, page, LIMIT)).filter((f) => f.check === "case-board-labels")).toHaveLength(1);
  });
  test("a board with no picture takes no ordinal from the next one", () => {
    const html = reader(`${tag('limit="1"')}\n\n${LIMIT}\n`);
    expect(html).toContain('aria-label="Cases by days: loans.yaml"');
  });
});

describe("off the reader a limit board is its rows", () => {
  const rows = LIMIT.replace(' view="limit" number="days" limit="14" unit="days"', "");
  const surfaces: [string, (s: string) => string][] = [
    ["web chat", (s) => formatWebHtml(s, { files: files() })],
    ["web with views and no renderer", (s) => formatWebHtml(s, { views: true, files: files() })],
    ["the reader without views", (s) => renderWikiHtml(s, () => undefined, { files: files() })],
    ["telegram", formatTelegramHtml],
    ["slack", formatSlackMrkdwn],
    ["email", formatEmailHtml],
  ];
  test.each(surfaces)("%s is byte for byte the rows", (_n, fmt) => {
    expect(rows).not.toContain("limit");
    expect(fmt(LIMIT)).toBe(fmt(rows));
  });
});
