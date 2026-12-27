/**
 * The overview's status (plan muninn-fag-quiz, P8): it must say what the
 * export and `scripts/quiz-confirm.ts` would do. Synthetic bank and idents.
 */
import { describe, expect, test } from "bun:test";
import type { WikiQuizVerdict } from "../../db/wiki-quiz-verdicts.ts";
import { QUIZ_FIXTURE_PAGE, quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { parseBankFile } from "./bank.ts";
import { evaluateQuiz } from "./evaluate.ts";
import { buildQuizExport, formatQuizExport } from "./export.ts";
import { buildQuizOverview } from "./overview.ts";

const GROUPS = new Map([
  ["fag", new Set(["F000001", "F000002"])],
  ["utvikler", new Set(["U000001"])],
]);
const hashOf = (id: string, over: Parameters<typeof quizBlock>[0] = { id }) => parseBankFile("h.md", quizBankFile([quizBlock({ ...over, id })])).questions[0]!.hash;

let n = 0;
const row = (questionId: string, questionHash: string, ident: string, over: Partial<WikiQuizVerdict> = {}): WikiQuizVerdict => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  revision: 1,
  wiki: "w",
  bankFile: "harbour.md",
  questionId,
  questionHash,
  verdict: "stemmer",
  pickedOption: null,
  comment: "",
  author: { userId: `u-${ident}`, oid: null, navIdent: ident, name: `P ${ident}` },
  createdAt: 1,
  updatedAt: 1,
  exportedAt: null,
  ...over,
});

async function overviewOf(blocks: string[], rows: WikiQuizVerdict[]) {
  const bank = parseBankFile("harbour.md", quizBankFile(blocks)).questions;
  const page = async () => QUIZ_FIXTURE_PAGE;
  const states = await evaluateQuiz(bank, page);
  return { bank, o: buildQuizOverview({ bank, states, rows, groups: GROUPS, storedObjections: new Map(), viewerKey: null }) };
}

describe("fix round 1 batch 1: the overview's status says what the export would", () => {
  test("finding 1: a «fag must decide» question for another audience is unruled, as the export says, even with two agreeing fag picks", async () => {
    const h = hashOf("x", { id: "x", fagDecides: true, audience: "utvikler" });
    const rows = [row("x", h, "F000001", { verdict: "usikker", pickedOption: 1 }), row("x", h, "F000002", { verdict: "usikker", pickedOption: 1 })];
    const { bank, o } = await overviewOf([quizBlock({ id: "x", fagDecides: true, audience: "utvikler" })], rows);
    expect(o.questions[0]!.next).toBe("unruled");
    // The export's own line for it.
    const exp = buildQuizExport({
      wiki: "w",
      exportedAt: 0,
      instance: { profile: "default", naisAppName: null, naisClusterName: null },
      rows: rows.map((r) => ({ ...r, authorName: r.author.name, authorGroups: ["fag"] })),
      bank,
      storedObjections: new Map(),
    });
    expect(formatQuizExport(exp)).toContain("who confirms utvikler questions is not ruled");
  });

  test("finding 2: a question confirmed on its hash stays confirmed when one more fag member says stemmer", async () => {
    const base = hashOf("c");
    const confirmed = quizBlock({ id: "c", confirmedHash: base });
    const h = parseBankFile("harbour.md", quizBankFile([confirmed])).questions[0]!.hash;
    const { o } = await overviewOf([confirmed], [row("c", h, "F000002")]);
    expect(o.questions[0]!.status).toBe("confirmed");
    expect(o.questions[0]!.next).toBe("confirmed");
  });

  test("finding 3: once the rows are exported, the waiting states say so (since the last export), never «no stemmer yet»", async () => {
    const hd = hashOf("d");
    const hp = hashOf("p", { id: "p", fagDecides: true });
    const at = 5;
    const { o } = await overviewOf(
      [quizBlock({ id: "d" }), quizBlock({ id: "p", fagDecides: true })],
      [
        row("d", hd, "F000001", { exportedAt: at }),
        row("p", hp, "F000001", { verdict: "usikker", pickedOption: 1, exportedAt: at }),
        row("p", hp, "F000002", { verdict: "usikker", pickedOption: 1, exportedAt: at }),
      ],
    );
    const [d, p] = o.questions;
    expect([d!.next, p!.next]).toEqual(["waiting", "no-pick"]);
    const { quizOverviewHtml } = await import("../../dashboard/views/components/wiki-quiz-overview.ts");
    const html = (lang: "no" | "en") =>
      quizOverviewHtml({ lang, state: { kind: "body", body: { state: "ok", wiki: "w", total: 2, questions: o.questions, people: o.people } }, kpi: null, open: {}, now: 0 });
    for (const lang of ["no", "en"] as const) {
      const out = html(lang);
      expect(out).not.toMatch(/fra fag ennå|from fag yet|>Venter på fag<|>Waiting for fag</);
      expect(out).toMatch(lang === "no" ? /siden siste eksport/ : /since the last export/);
    }
  });
});

describe("fix round 1 batch 2", () => {
  test("finding 4: the disagreement mark reads each row's own ident, as the export's fag count does", async () => {
    const hw = hashOf("w");
    const hz = hashOf("z");
    const rows = [
      // P's row on w has no ident (no group then); P's newest row elsewhere carries a fag ident.
      row("w", hw, "X", { verdict: "feil", author: { userId: "u-P", oid: null, navIdent: null, name: "P" }, updatedAt: 1 }),
      row("z", hz, "X", { author: { userId: "u-P", oid: null, navIdent: "F000002", name: "P" }, updatedAt: 9 }),
      row("w", hw, "F000001", { verdict: "stemmer" }),
    ];
    const { o } = await overviewOf([quizBlock({ id: "w" }), quizBlock({ id: "z" })], rows);
    const w = o.questions.find((q) => q.id === "w")!;
    expect([w.next, w.objections]).toEqual(["ready", 0]);
    expect(w.disagreement).toBe("advice");
  });
});

describe("fix round 2 batch 1", () => {
  const html = async (o: Awaited<ReturnType<typeof overviewOf>>["o"], lang: "no" | "en" = "no") =>
    (await import("../../dashboard/views/components/wiki-quiz-overview.ts")).quizOverviewHtml({
      lang,
      state: { kind: "body", body: { state: "ok", wiki: "w", total: o.total, questions: o.questions, people: o.people } },
      kpi: null,
      open: {},
      now: 0,
    });

  test("(a) a «fag must decide» count after an export says it is since the last export: one-pick, key-ready and split", async () => {
    const hp = hashOf("p", { id: "p", fagDecides: true });
    const pick = (ident: string, option: number, exportedAt: number | null = null) => row("p", hp, ident, { verdict: "usikker", pickedOption: option, exportedAt });
    const block = [quizBlock({ id: "p", fagDecides: true })];
    const o0 = (await overviewOf(block, [])).o;
    const cases: [WikiQuizVerdict[], (typeof o0)["questions"][number]["next"]][] = [
      [[pick("F000001", 1, 5), pick("F000002", 1)], "one-pick"],
      [[pick("F000001", 1), pick("F000002", 1)], "key-ready"],
      [[pick("F000001", 0), pick("F000002", 1)], "split"],
    ];
    for (const [rows, next] of cases) {
      const { o } = await overviewOf(block, rows);
      expect(o.questions[0]!.next).toBe(next);
      for (const lang of ["no", "en"] as const) {
        const chip = /data-quiz-next="[^"]+">([^<]+)</.exec(await html(o, lang))![1]!;
        expect(chip).toMatch(lang === "no" ? /siden siste eksport|ved neste eksport/ : /since the last export|at the next export/);
      }
    }
  });

  test("(f) the groups beside a row are that row's own, so they agree with the disagreement mark", async () => {
    const hw = hashOf("w");
    const hz = hashOf("z");
    const { o } = await overviewOf(
      [quizBlock({ id: "w" }), quizBlock({ id: "z" })],
      [
        row("w", hw, "X", { verdict: "feil", author: { userId: "u-P", oid: null, navIdent: null, name: "P" }, updatedAt: 1 }),
        row("z", hz, "X", { author: { userId: "u-P", oid: null, navIdent: "F000002", name: "P" }, updatedAt: 9 }),
        row("w", hw, "F000001", { verdict: "stemmer" }),
      ],
    );
    expect(o.questions.find((q) => q.id === "w")!.disagreement).toBe("advice");
    const why = /data-quiz-att="harbour.md#w"[\s\S]*?<span class="why">([^<]*)</.exec(await html(o))![1]!;
    expect(why).toContain("P (ingen gruppe): feil");
    expect(why).toContain("P F000001 (fag): stemmer");
  });
});

describe("fix round 2 batch 2", () => {
  test("(c) a stale confirmed: (another hash) with a new fag stemmer is ready: quiz-confirm confirms it on the new hash", async () => {
    const block = quizBlock({ id: "s", confirmedHash: "0000000000000000" });
    const h = parseBankFile("harbour.md", quizBankFile([block])).questions[0]!.hash;
    const { o } = await overviewOf([block], [row("s", h, "F000001")]);
    expect([o.questions[0]!.status, o.questions[0]!.next]).toEqual(["stale", "ready"]);
  });
});

describe("class check, round 3 on the overview's next: the whole state space against quiz-confirm's order", () => {
  type Bank = "none" | "confirmed-current" | "confirmed-stale" | "objection-current" | "objection-stale";
  type Rows = "none" | "stemmer" | "feil" | "utvikler-feil";
  const STALE = "0000000000000000";

  /** quiz-confirm's order for an ordinary question (src/wiki/quiz/confirm.ts), written out. */
  const oracle = (audience: string, bank: Bank, rows: Rows, stored: boolean): string => {
    if (audience !== "fag") return "unruled";
    if (rows === "feil" || stored) return "objection";
    if (bank === "objection-current") return "objection";
    if (bank === "confirmed-current") return "confirmed";
    if (rows === "stemmer") return "ready";
    return "waiting";
  };

  test("ordinary questions: next is quiz-confirm's outcome, ready matches the export's MEETS D8, and the page is its own flag", async () => {
    let cases = 0;
    for (const audience of ["fag", "utvikler"] as const)
      for (const bankState of ["none", "confirmed-current", "confirmed-stale", "objection-current", "objection-stale"] as Bank[])
        for (const rowState of ["none", "stemmer", "feil", "utvikler-feil"] as Rows[])
          for (const stored of [false, true])
            for (const pageOk of [true, false]) {
              const plain = hashOf("q", { id: "q", audience });
              const block = quizBlock({
                id: "q",
                audience,
                ...(bankState === "confirmed-current" ? { confirmedHash: plain } : bankState === "confirmed-stale" ? { confirmedHash: STALE } : {}),
                ...(bankState === "objection-current" ? { objectionHash: plain } : bankState === "objection-stale" ? { objectionHash: STALE } : {}),
              });
              const bank = parseBankFile("harbour.md", quizBankFile([block])).questions;
              const h = bank[0]!.hash;
              expect(h).toBe(plain);
              const rows: WikiQuizVerdict[] = [];
              if (rowState === "stemmer") rows.push(row("q", h, "F000001", { verdict: "stemmer" }));
              if (rowState === "feil") rows.push(row("q", h, "F000001", { verdict: "feil" }));
              if (rowState === "utvikler-feil") rows.push(row("q", h, "U000001", { verdict: "feil" }));
              if (stored) rows.push(row("q", h, "F000002", { verdict: "bred", exportedAt: 5 }));
              // The route's stored objections: exported fag feil/bred on the current hash.
              const storedObjections = new Map(stored ? [[`harbour.md#q@${h}`, { count: 1, verdict: "bred" as const }]] : []);
              const objected = new Set(stored || rowState === "feil" ? [`harbour.md#q@${h}`] : []);
              const states = await evaluateQuiz(bank, async () => (pageOk ? QUIZ_FIXTURE_PAGE : "A page without the quote."), objected);
              const o = buildQuizOverview({ bank, states, rows, groups: GROUPS, storedObjections, viewerKey: null });
              const q = o.questions[0]!;
              const label = `${audience}/${bankState}/${rowState}/stored=${stored}/page=${pageOk}`;
              expect(`${label} → ${q.next}`).toBe(`${label} → ${oracle(audience, bankState, rowState, stored)}`);
              expect(`${label} page → ${q.pageChanged}`).toBe(`${label} page → ${!pageOk}`);
              // Parity with the export: ready exactly when it MEETS D8 and the bank is not confirmed on this hash.
              const exp = buildQuizExport({
                wiki: "w",
                exportedAt: 0,
                instance: { profile: "default", naisAppName: null, naisClusterName: null },
                rows: rows.filter((r) => r.exportedAt === null).map((r) => ({ ...r, authorName: r.author.name, authorGroups: r.author.navIdent?.startsWith("F") ? ["fag"] : ["utvikler"] })),
                bank,
                storedObjections,
              });
              const meets = exp.questions[0]?.meetsD8 ?? false;
              expect(`${label} ready=${q.next === "ready"}`).toBe(`${label} ready=${meets && bankState !== "confirmed-current"}`);
              cases++;
            }
    expect(cases).toBe(160);
  });

  test("«fag must decide»: audience first, then picks counted in the next export only; never pageChanged", async () => {
    // P8b (D17): option null is «usikker» with no pick, which counts for nothing.
    type Pick = [ident: string, option: number | null, exported?: boolean];
    const cases: [audience: "fag" | "utvikler", picks: Pick[], next: string][] = [
      ["fag", [], "no-pick"],
      ["fag", [["F000001", null]], "no-pick"],
      ["fag", [["F000001", null], ["F000002", null]], "no-pick"],
      ["fag", [["F000001", 1], ["F000002", null]], "one-pick"],
      ["fag", [["F000001", 1], ["F000002", 1], ["U000001", null]], "key-ready"],
      ["fag", [["F000001", 0], ["F000002", null], ["U000001", 1]], "one-pick"],
      ["fag", [["U000001", 1]], "no-pick"],
      ["fag", [["F000001", 1]], "one-pick"],
      ["fag", [["F000001", 1], ["F000002", 1]], "key-ready"],
      ["fag", [["F000001", 0], ["F000002", 1]], "split"],
      ["fag", [["F000001", 1, true], ["F000002", 1]], "one-pick"],
      ["fag", [["F000001", 1, true], ["F000002", 1, true]], "no-pick"],
      ["fag", [["F000001", 1], ["F000002", 1], ["U000001", 0]], "key-ready"],
      ["utvikler", [["F000001", 1], ["F000002", 1]], "unruled"],
      ["utvikler", [["F000001", 0], ["F000002", 1]], "unruled"],
    ];
    for (const pageOk of [true, false])
      for (const [audience, picks, next] of cases) {
        const block = quizBlock({ id: "p", fagDecides: true, audience });
        const bank = parseBankFile("harbour.md", quizBankFile([block])).questions;
        const h = bank[0]!.hash;
        const rows = picks.map(([ident, option, exported]) => row("p", h, ident, { verdict: "usikker", pickedOption: option, exportedAt: exported ? 5 : null }));
        const states = await evaluateQuiz(bank, async () => (pageOk ? QUIZ_FIXTURE_PAGE : "No quote."));
        const q = buildQuizOverview({ bank, states, rows, groups: GROUPS, storedObjections: new Map(), viewerKey: null }).questions[0]!;
        expect(`${audience} ${JSON.stringify(picks)} → ${q.next} page=${q.pageChanged}`).toBe(`${audience} ${JSON.stringify(picks)} → ${next} page=false`);
      }
  });

  test("P8b (D17): a person's «usikker» with no pick counts as usikker, not as a pick, and sides with no one", async () => {
    const hp = hashOf("p", { id: "p", fagDecides: true });
    const { o } = await overviewOf(
      [quizBlock({ id: "p", fagDecides: true })],
      [row("p", hp, "F000001", { verdict: "usikker", pickedOption: null }), row("p", hp, "F000002", { verdict: "usikker", pickedOption: 1 })],
    );
    const by = Object.fromEntries(o.people.map((p) => [p.name, [p.judged, p.picks, p.verdicts.usikker]]));
    expect(by).toEqual({ "P F000001": [1, 0, 1], "P F000002": [1, 1, 0] });
    const q = o.questions[0]!;
    expect([q.next, q.disagreement, q.rows.map((r) => r.option).sort()]).toEqual(["one-pick", null, [1, null]]);
  });

  test("the view: a page that lost its quote shows its own chip in the table and the attention list, whatever next says; the comments show each row's own groups", async () => {
    const { quizOverviewHtml } = await import("../../dashboard/views/components/wiki-quiz-overview.ts");
    const base = hashOf("c");
    const block = quizBlock({ id: "c", confirmedHash: base });
    const bank = parseBankFile("harbour.md", quizBankFile([block, quizBlock({ id: "u", audience: "utvikler" })])).questions;
    const states = await evaluateQuiz(bank, async () => "No quote.");
    const o = buildQuizOverview({
      bank,
      states,
      rows: [
        row("c", bank[0]!.hash, "X", { verdict: "stemmer", comment: "fine", updatedAt: 1, author: { userId: "u-P", oid: null, navIdent: null, name: "P" } }),
        // P's newest row carries a fag ident: the person is fag, this comment's row is not.
        row("u", bank[1]!.hash, "X", { verdict: "stemmer", updatedAt: 9, author: { userId: "u-P", oid: null, navIdent: "F000002", name: "P" } }),
      ],
      groups: GROUPS,
      storedObjections: new Map(),
      viewerKey: null,
    });
    expect(o.questions.map((q) => [q.id, q.next, q.pageChanged])).toEqual([
      ["c", "confirmed", true],
      ["u", "unruled", true],
    ]);
    for (const lang of ["no", "en"] as const) {
      const out = quizOverviewHtml({
        lang,
        state: { kind: "body", body: { state: "ok", wiki: "w", total: o.total, questions: o.questions, people: o.people } },
        kpi: null,
        open: { "harbour.md#c": true },
        now: 0,
      });
      const want = lang === "no" ? "Siden har ikke sitatet lenger: ute av Øv" : "The page no longer holds the quote: out of Practice";
      for (const id of ["c", "u"]) {
        const att = new RegExp(`data-quiz-att="harbour.md#${id}"[\\s\\S]*?</li>`).exec(out)![0];
        expect(att).toContain(`data-quiz-page-changed>${want}<`);
        expect(att).not.toMatch(/<span class="wiki-quiz-chip[^"]*"><\/span>/);
        const tableRow = new RegExp(`data-quiz-ov-row="harbour.md#${id}"[\\s\\S]*?</tr>`).exec(out)![0];
        expect(tableRow).toContain(`data-quiz-page-changed>${want}<`);
      }
      // The comment's author: this row's own groups (none), not the person's.
      const detail = /data-quiz-ov-detail="harbour.md#c"[\s\S]*?<\/tr>/.exec(out)![0];
      expect(detail).toMatch(lang === "no" ? /\(ingen gruppe\)/ : /\(no group\)/);
    }
  });
});
