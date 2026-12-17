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

  test("(b) confirmed on its hash but its page no longer holds the quote: page-changed, needing attention, never «bekreftet»", async () => {
    const base = hashOf("c");
    const confirmed = quizBlock({ id: "c", confirmedHash: base });
    const bank = parseBankFile("harbour.md", quizBankFile([confirmed])).questions;
    const states = await evaluateQuiz(bank, async () => "A page without the quote.");
    const o = buildQuizOverview({ bank, states, rows: [row("c", bank[0]!.hash, "F000002")], groups: GROUPS, storedObjections: new Map(), viewerKey: null });
    expect(o.questions[0]!.status).toBe("page-changed");
    expect(o.questions[0]!.next).toBe("page-changed");
    const out = await html(o);
    expect(out).toContain('data-quiz-att="harbour.md#c"');
    expect(/data-quiz-kpi="confirmed"[^>]*><span class="v">(\d+)/.exec(out)![1]).toBe("0");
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
