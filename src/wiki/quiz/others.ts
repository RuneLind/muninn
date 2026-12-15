/**
 * What the others said (plan muninn-fag-quiz, D13): under a Kontroll question,
 * the other members' stored verdicts on the question's current hash, counted
 * per verdict (or per picked option on a «fag must decide» question) and split
 * into `fag` and everyone else, plus their comments with name and group(s).
 *
 * Info only: D8's counting (`fagObjections`, `evaluateQuiz`, the export) does
 * not read it. The route sends it to a member of an answer group only (D6).
 */
import type { WikiQuizVerdict } from "../../db/wiki-quiz-verdicts.ts";
import { authorKeyOf } from "../../db/wiki-answers.ts";
import { authorGroupsOf, type AnswerGroups } from "../../format/question.ts";
import { QUIZ_CONFIRMING_GROUP, quizVerdictKey } from "./evaluate.ts";

/** One count line: a verdict, or on a «fag must decide» question a pick (`option`). */
export interface QuizOthersCount {
  verdict: string;
  option: number | null;
  /** Rows by a `fag` member: they confirm or block (D8). */
  fag: number;
  /** Rows by everyone else: advice. */
  other: number;
}

export interface QuizOthersComment {
  name: string;
  /** The author's answer groups now; empty when they are in none. */
  groups: string[];
  verdict: string;
  option: number | null;
  comment: string;
  savedAt: number;
}

export interface QuizOthers {
  counts: QuizOthersCount[];
  /** Newest first; a row with an empty comment is counted but not listed. */
  comments: QuizOthersComment[];
}

const VERDICT_ORDER = ["stemmer", "feil", "bred", "usikker"];
const rank = (v: string) => {
  const i = VERDICT_ORDER.indexOf(v);
  return i < 0 ? VERDICT_ORDER.length : i;
};

/**
 * The others' rows per question version, keyed by {@link quizVerdictKey}.
 * `viewerKey` ({@link authorKeyOf} of the viewer, or null when there is no
 * author) leaves the viewer's own row out. The caller looks a question up by
 * its current hash, so rows on an earlier hash are never read. A version with
 * no other row has no entry.
 */
export function quizOthersByQuestion(rows: readonly WikiQuizVerdict[], groups: AnswerGroups, viewerKey: string | null): Map<string, QuizOthers> {
  const out = new Map<string, QuizOthers>();
  for (const r of rows) {
    if (viewerKey !== null && authorKeyOf(r.author) === viewerKey) continue;
    const k = quizVerdictKey(r.bankFile, r.questionId, r.questionHash);
    let o = out.get(k);
    if (!o) out.set(k, (o = { counts: [], comments: [] }));
    const authorGroups = authorGroupsOf(r.author.navIdent, groups);
    const isFag = authorGroups.includes(QUIZ_CONFIRMING_GROUP);
    let c = o.counts.find((x) => x.verdict === r.verdict && x.option === r.pickedOption);
    if (!c) o.counts.push((c = { verdict: r.verdict, option: r.pickedOption, fag: 0, other: 0 }));
    if (isFag) c.fag++;
    else c.other++;
    if (r.comment.trim() !== "") {
      o.comments.push({ name: r.author.name, groups: authorGroups, verdict: r.verdict, option: r.pickedOption, comment: r.comment, savedAt: r.updatedAt });
    }
  }
  for (const o of out.values()) {
    o.counts.sort((a, b) => rank(a.verdict) - rank(b.verdict) || (a.option ?? -1) - (b.option ?? -1));
    o.comments.sort((a, b) => b.savedAt - a.savedAt);
  }
  return out;
}
