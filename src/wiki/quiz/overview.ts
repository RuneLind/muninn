/**
 * The fag quiz's overview (plan muninn-fag-quiz, P8, D15): per question, the
 * status the next export would give it and every member's row with name and
 * groups; per person, how far they are. Pure: rows and bank in, view data out.
 *
 * The status is not counted here: it is {@link buildQuizExport}'s, run over the
 * same rows the export route reads (the unexported ones, plus the `fag`
 * objections stored from earlier exports), so the overview cannot drift from
 * the export. There is no score: an ordinary question's row holds no pick (D7).
 * A person is an index into `people`: the reply carries no ident, user id or
 * oid field. A name is the one stored with the row, which falls back to the
 * NAV ident, or the oid, when the login token had no name claim
 * (`src/auth/introspect.ts`).
 */
import type { WikiQuizVerdict } from "../../db/wiki-quiz-verdicts.ts";
import { authorKeyOf } from "../../db/wiki-answers.ts";
import { authorGroupsOf, type AnswerGroups } from "../../format/question.ts";
import type { QuizQuestion } from "./bank.ts";
import { QUIZ_CONFIRMING_GROUP, quizVerdictKey, type QuizQuestionState, type QuizStatus } from "./evaluate.ts";
import { buildQuizExport, type QuizStoredObjection } from "./export.ts";

/** What the next export makes of a question, one word. */
export type QuizOverviewNext =
  /** Ordinary: a `fag` objection in this export, stored from an earlier one, or in the bank (D8). */
  | "objection"
  /** Ordinary: meets D8, the next export marks it. */
  | "ready"
  /** Ordinary: confirmed in the bank on its current hash, no objection: a further `stemmer` changes nothing. */
  | "confirmed"
  /** Ordinary: no `fag` `stemmer` in the next export (rows already exported are not counted again). */
  | "waiting"
  /** «Fag must decide»: `fag` members picked different options (D9: sent to Rune). */
  | "split"
  /** «Fag must decide»: two or more `fag` members agree, none differs (D9). */
  | "key-ready"
  /** «Fag must decide»: one `fag` member picked; it needs one more. */
  | "one-pick"
  /** «Fag must decide»: no `fag` pick in the next export (rows already exported are not counted again). */
  | "no-pick"
  /** Audience other than `fag`, «fag must decide» or not: who confirms it is not ruled (D3). */
  | "unruled";

export interface QuizOverviewRow {
  /** Index into {@link QuizOverview.people}. */
  person: number;
  verdict: string;
  /** The pick, on a «fag must decide» question only (D7). */
  option: number | null;
  comment: string;
  savedAt: number;
  /** Saved on the question's current hash. */
  current: boolean;
  /** The author's answer groups by this row's own ident, as the export counts it; sorted. */
  groups: string[];
}

export interface QuizOverviewQuestion {
  file: string;
  id: string;
  hash: string;
  topic: string;
  question: string;
  audience: string;
  fagDecides: boolean;
  /** The options' text, on a «fag must decide» question only: its picks are named by them. */
  options: string[];
  /** The bank status `evaluateQuiz` gives it (the GET's). */
  status: QuizStatus;
  /** What the next export and `quiz-confirm` make of it; they never read the page. */
  next: QuizOverviewNext;
  /** Its `rests_on` page no longer holds the quote (`status` page-changed): out of Øv, whatever `next` says. */
  pageChanged: boolean;
  /** The next export's D8 counts: `fag` rows on the current hash. */
  stemmer: number;
  objections: number;
  /** `fag` objections stored from earlier exports, on the current hash. */
  storedObjections: number;
  bankObjection: boolean;
  /** D9: distinct `fag` authors per option on the current hash, in the next export. */
  picks: { option: number; authors: number }[];
  /** P7's rule over every row on the current hash: `fag` members differ, or only someone outside fag does. */
  disagreement: "fag" | "advice" | null;
  /** Every stored row on this question, any hash, newest first. */
  rows: QuizOverviewRow[];
}

export interface QuizOverviewPerson {
  name: string;
  /** Answer groups now (`WIKI_ANSWER_GROUPS`), sorted; empty when in none. */
  groups: string[];
  /** The viewer. */
  you: boolean;
  /** Questions with a row on their current hash. */
  judged: number;
  /** Their newest save on a question in the bank (ms). */
  lastActive: number;
  /** Verdicts on ordinary questions' current hashes. */
  verdicts: { stemmer: number; feil: number; bred: number; usikker: number };
  /** Picks on «fag must decide» questions' current hashes. */
  picks: number;
}

export interface QuizOverview {
  /** Questions in the bank: «judged n of N». */
  total: number;
  questions: QuizOverviewQuestion[];
  /** `fag` first, then by name. */
  people: QuizOverviewPerson[];
}

const side = (fagDecides: boolean, verdict: string, option: number | null): string | null =>
  fagDecides ? (option !== null ? String(option) : null) : verdict === "stemmer" ? "+" : verdict === "feil" || verdict === "bred" ? "-" : null;

/**
 * Build the overview. `rows`: every stored row of the wiki; `storedObjections`:
 * the `fag` objections from earlier exports, as the export route passes them;
 * `viewerKey`: {@link authorKeyOf} of the viewer, or null.
 */
export function buildQuizOverview(input: {
  bank: readonly QuizQuestion[];
  states: ReadonlyMap<QuizQuestion, QuizQuestionState>;
  rows: readonly WikiQuizVerdict[];
  groups: AnswerGroups;
  storedObjections: ReadonlyMap<string, QuizStoredObjection>;
  viewerKey: string | null;
}): QuizOverview {
  const bankByKey = new Map(input.bank.map((q) => [`${q.file}#${q.id}`, q]));
  const rows = input.rows.filter((r) => bankByKey.has(`${r.bankFile}#${r.questionId}`));
  // Each author's groups now, from the newest row's NAV ident.
  const groupsOf = new Map<string, string[]>();
  for (const r of [...rows].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const k = authorKeyOf(r.author);
    if (!groupsOf.has(k)) groupsOf.set(k, [...authorGroupsOf(r.author.navIdent, input.groups)].sort());
  }
  const authorGroups = (r: WikiQuizVerdict) => groupsOf.get(authorKeyOf(r.author))!;

  // The next export, exactly as the export route builds it.
  const exp = buildQuizExport({
    wiki: "",
    exportedAt: 0,
    instance: { profile: "", naisAppName: null, naisClusterName: null },
    rows: rows
      .filter((r) => r.exportedAt === null)
      .map((r) => ({
        id: r.id,
        revision: r.revision,
        bankFile: r.bankFile,
        questionId: r.questionId,
        questionHash: r.questionHash,
        verdict: r.verdict,
        pickedOption: r.pickedOption,
        comment: "",
        authorName: "",
        // The row's own ident, as the export route reads it.
        authorGroups: authorGroupsOf(r.author.navIdent, input.groups),
        updatedAt: r.updatedAt,
      })),
    bank: input.bank,
    storedObjections: input.storedObjections,
  });
  const nextByKey = new Map(exp.questions.map((q) => [`${q.file}#${q.id}`, q]));

  // People: one per author key, the newest row's name.
  const byPerson = new Map<string, WikiQuizVerdict[]>();
  for (const r of rows) {
    const k = authorKeyOf(r.author);
    byPerson.set(k, [...(byPerson.get(k) ?? []), r]);
  }
  const personKeys = [...byPerson.keys()];
  const nameOf = (k: string) => byPerson.get(k)!.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).author.name;
  const isFagKey = (k: string) => groupsOf.get(k)!.includes(QUIZ_CONFIRMING_GROUP);
  personKeys.sort((a, b) => Number(isFagKey(b)) - Number(isFagKey(a)) || nameOf(a).localeCompare(nameOf(b), "nb") || a.localeCompare(b));
  const index = new Map(personKeys.map((k, i) => [k, i]));

  const people: QuizOverviewPerson[] = personKeys.map((k) => {
    const own = byPerson.get(k)!;
    const current = own.filter((r) => r.questionHash === bankByKey.get(`${r.bankFile}#${r.questionId}`)!.hash);
    const verdicts = { stemmer: 0, feil: 0, bred: 0, usikker: 0 };
    let picks = 0;
    for (const r of current) {
      // D17: a «fag must decide» row with no pick is an «usikker», not a pick.
      if (bankByKey.get(`${r.bankFile}#${r.questionId}`)!.fagDecides && r.pickedOption !== null) picks++;
      else if (r.verdict in verdicts) verdicts[r.verdict as keyof typeof verdicts]++;
    }
    return {
      name: nameOf(k),
      groups: groupsOf.get(k)!,
      you: k === input.viewerKey,
      judged: current.length,
      lastActive: Math.max(...own.map((r) => r.updatedAt)),
      verdicts,
      picks,
    };
  });

  const questions: QuizOverviewQuestion[] = input.bank.map((q) => {
    const e = nextByKey.get(`${q.file}#${q.id}`);
    const stemmer = e?.stemmer ?? 0;
    const objections = e?.objections ?? 0;
    const storedObjections = input.storedObjections.get(quizVerdictKey(q.file, q.id, q.hash))?.count ?? 0;
    const bankObjection = q.objection?.hash === q.hash;
    const picks = (e?.picks ?? []).map((p) => ({ option: p.option, authors: p.authors }));
    const status = input.states.get(q)?.status ?? "draft";
    // quiz-confirm's order (src/wiki/quiz/confirm.ts): audience first (D3), then the «fag must decide»
    // branch (D9), then D8: an objection (this export's, stored, or in the bank), already confirmed on
    // this hash (left alone), a fag stemmer (confirmed at the next export), else waiting. The page is
    // not read there; it is `pageChanged`.
    const next: QuizOverviewNext =
      q.audience !== QUIZ_CONFIRMING_GROUP
        ? "unruled"
        : q.fagDecides
          ? picks.length === 0
            ? "no-pick"
            : picks.length > 1
              ? "split"
              : picks[0]!.authors >= 2
                ? "key-ready"
                : "one-pick"
          : objections > 0 || storedObjections > 0 || bankObjection
            ? "objection"
            : q.confirmed?.hash === q.hash
              ? "confirmed"
              : e?.meetsD8
                ? "ready"
                : "waiting";
    const mine = rows.filter((r) => r.bankFile === q.file && r.questionId === q.id);
    const fagSides = new Set<string>();
    const allSides = new Set<string>();
    for (const r of mine) {
      if (r.questionHash !== q.hash) continue;
      const s = side(q.fagDecides, r.verdict, r.pickedOption);
      if (s === null) continue;
      allSides.add(s);
      // The row's own ident, as the export's fag count reads it.
      if (authorGroupsOf(r.author.navIdent, input.groups).includes(QUIZ_CONFIRMING_GROUP)) fagSides.add(s);
    }
    return {
      file: q.file,
      id: q.id,
      hash: q.hash,
      topic: q.topic,
      question: q.question,
      audience: q.audience,
      fagDecides: q.fagDecides,
      options: q.fagDecides ? q.options.map((o) => o.text) : [],
      status,
      next,
      pageChanged: status === "page-changed",
      stemmer,
      objections,
      storedObjections,
      bankObjection,
      picks,
      disagreement: fagSides.size > 1 ? "fag" : allSides.size > 1 ? "advice" : null,
      rows: mine
        .map((r) => ({
          person: index.get(authorKeyOf(r.author))!,
          verdict: r.verdict,
          option: r.pickedOption,
          comment: r.comment,
          savedAt: r.updatedAt,
          current: r.questionHash === q.hash,
          groups: [...authorGroupsOf(r.author.navIdent, input.groups)].sort(),
        }))
        .sort((a, b) => b.savedAt - a.savedAt),
    };
  });

  return { total: input.bank.length, questions, people };
}
