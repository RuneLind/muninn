/**
 * The three looks at a summary's points: which of them did the reader have before?
 * Each look is another model, stricter than the one before it, and sees only what
 * that one left. Folding away something new is the worse mistake.
 *
 * Pure: the model is handed in. Every answer is counted, and one that is missing,
 * doubled, unknown, cut or no JSON is asked for once more and then fails the whole
 * comparison. It never becomes a verdict.
 */
import { answerStop, endedCut, type AnswerStop } from "../../ai/answer-stop.ts";
import type { HaikuResult } from "../../scheduler/executor.ts";
import type { OlderPoint } from "../../db/summary-points.ts";
import type { PointVerdict } from "../../db/summary-verdicts.ts";
import { todayOslo } from "../../utils/date-hash.ts";
import { toPromptLine } from "../../utils/prompt-fence.ts";

// Word for word the prompts the measured prototype used, but for the line in the third that begins «A fact about one version».
// Measured twice on all 81 folded points of 141 saves, that line only shows more: 65 of the 71 hidden before stay hidden.
// Changing a prompt means measuring again.
const FIRST = `You compare the points of a NEW summary with points from OLDER summaries in the same person's library. The person wants to know which points they already have.
For each NEW point you get up to four OLD points (a, b, c, d), each with the day it was saved. Decide:
- "same": everything the new point says that is worth knowing stands in ONE old point: the same fact about the same thing, with the same numbers, names and direction. Other words, and detail that does not matter, are fine.
- "part": one old point says the main thing, but the new point adds something worth knowing (a number, a name, a cause, a result, a later date).
- "new": no old point says it. The same subject, the same kind of advice or the same words about something else is NOT enough.
- "opens": the new point says nothing of its own: it only introduces a list, a table or a picture.
Be strict with "same": the reader will skip that point. If a number, a name, a version or a yes/no differs, it is not the same.
For "part", copy the words of the new point that are new, exactly as written, in "add" (one to three pieces, each at most 12 words).
For an old point about a person's own opinion or work, the new point must be about the same person to be the same.
Answer with a JSON array only, one object for each new point, in order: [{"i":1,"v":"part","o":"b","add":["over 30,000 in September"]}]. Leave out "o" for "new" and "opens".`;

const SECOND = `You compare pairs of short texts for a person who has read and remembers the EARLIER one. How much of the LATER text is news to them?
same: everything that matters in it was already said (other words, a different small example, or a line with no content of its own).
part: the earlier text made the SAME claim or gave the SAME advice, about the same thing, and the later adds something worth knowing: a number, a name, a condition, a reason, a next step.
new: the later text says something else. Being about the same subject, tool, person or kind of thing is NOT enough. The same claim about a different product, model or person is new. If you cannot state in one short sentence what both of them claim, it is new.
Answer with JSON only: [{"n":1,"both":"the one claim they share, or empty","v":"same|part|new","add":["exact words copied from LATER that are the news"]}]. "add" only for part, at most two pieces of 2 to 12 words each, copied letter for letter.`;

const THIRD = `A page hides a LATER text from a reader when the reader already has it in an EARLIER text. Hiding is only right when nothing worth knowing is lost. For each pair, go through what LATER says, piece by piece: each claim, number, name, cause, condition, advice, example and who said it. Look for each piece in EARLIER.
hide: every piece worth knowing stands in EARLIER. Other words, a rounded number or a throwaway aside do not matter.
part: EARLIER makes the same claim, but at least one piece worth knowing is missing there.
new: the main thing LATER says is not in EARLIER, even when both are about the same subject.
A fact about one version, model or release of a product is only in EARLIER when EARLIER is about that same one. If it is about another one, or the titles do not tell which, do not hide. General advice and remarks about the recording itself need no such match.
Name the missing piece before you decide. When in doubt, do not hide.
Answer with JSON only: [{"n":1,"missing":"what would be lost, or empty","v":"hide|part|new","add":["exact words copied from LATER that are missing in EARLIER"]}]. "add" only for part: one or two pieces of 2 to 12 words each, copied letter for letter.`;

export type LookNumber = 1 | 2 | 3;
/** `place`: where in the video a point is said (`places.ts`). Asked and counted as a look is. */
export type Asked = LookNumber | "place";

export interface Look {
  look: Asked;
  model: string;
  system: string;
  /** Points in one call. */
  batch: number;
}

export const LOOKS: Record<LookNumber, Look> = {
  1: { look: 1, model: "claude-haiku-5-5", system: FIRST, batch: 30 },
  2: { look: 2, model: "claude-sonnet-5-6", system: SECOND, batch: 24 },
  3: { look: 3, model: "claude-opus-5-6", system: THIRD, batch: 15 },
};

/** A point whose nearest older one is less alike than this is new, and no model is asked:
 *  measured twice, 0.8621 loses none of 636 points that were had or new in part. */
export const ASK_FROM = 0.862;
/** An older point less alike than this is not shown to the first look. */
const SHOW_FROM = 0.855;
const LETTERS = "abcd";
/** So much of an older point the first look sees. */
const OLDER_CHARS = 380;

export interface PointToJudge {
  n: number;
  heading: string;
  text: string;
  /** Nearest first. */
  older: readonly OlderPoint[];
}

export interface SummaryPoints {
  title: string;
  author: string | null;
  /** YYYY-MM-DD. */
  day: string;
  points: readonly PointToJudge[];
}

export interface JudgedPoint {
  n: number;
  verdict: PointVerdict;
  /** Of a `part`: what is new, in the point's own words. Can be empty. */
  news: string[];
  /** The older point a `had` or `part` rests on. */
  older: OlderPoint | null;
}

export interface ModelQuestion extends Omit<Look, "batch"> {
  prompt: string;
  signal?: AbortSignal;
}
export type AskModel = (question: ModelQuestion) => Promise<HaikuResult>;

export type WrongAnswer = "cut" | "not-json" | "missing" | "doubled" | "no-such-point" | "no-such-verdict" | "no-such-letter" | "no-shared-claim";

/** What one look did, also when it failed under way. */
export interface LookReport {
  look: Asked;
  /** Points it was asked about. */
  points: number;
  calls: number;
  /** What was wrong with each answer that was asked for once more, or that failed the comparison. */
  wrong: WrongAnswer[];
  /** As the answers name them. */
  models: string[];
  backends: string[];
  /** Undefined, as the price is, when a call failed: nobody says what it used. */
  inputTokens?: number;
  outputTokens?: number;
  /** The largest single answer, its thinking with it. */
  largestAnswer: number;
  /** The slowest call. */
  slowestMs: number;
  /** Undefined, too, when a backend named no price. */
  costUsd?: number;
  stops: AnswerStop[];
}

/** Why a comparison failed, in words that hold nothing of a summary or an answer. */
export class ComparisonFailed extends Error {
  constructor(readonly code: string, text: string, options?: ErrorOptions) {
    super(text, options);
    this.name = "ComparisonFailed";
  }
}

export interface LookObserver {
  started(look: Asked, points: number): void;
  ended(report: LookReport, failed: boolean): void;
}

type Answer = Record<string, unknown>;
type Marked = { point: PointToJudge; verdict: "same" | "part" | "new" | "opens"; news: string[]; older: OlderPoint | null };

const chunks = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** The name a summary's file has, which is its title. */
export const titleOf = (docId: string) => docId.split("/").pop()!.replace(/\.md$/, "");

// Older texts are other people's words. Each stands on one line of its own, so none can begin a
// line that reads as the next point; the models have no tools, and only what is asked for is read back.
const shownOlder = (p: PointToJudge) => p.older.slice(0, LETTERS.length).filter((o) => o.similarity >= SHOW_FROM);

function firstPrompt(s: SummaryPoints, batch: readonly PointToJudge[]): string {
  const points = batch.map((p, k) => {
    const older = shownOlder(p).map(
      (o, m) => `   ${LETTERS[m]} (${todayOslo(o.savedAt)}, ${toPromptLine(o.author ?? o.collection)}) ${[...toPromptLine(o.text)].slice(0, OLDER_CHARS).join("")}`,
    );
    return `NEW ${k + 1}. [${toPromptLine(p.heading)}] ${toPromptLine(p.text)}\n${older.join("\n")}`;
  });
  return (
    `NEW SUMMARY: «${toPromptLine(s.title)}» by ${toPromptLine(s.author ?? "?")}, saved ${s.day}\n\n` +
    `${points.join("\n")}\n\nAnswer with the JSON array for points 1 to ${batch.length}.`
  );
}

/** The second and the third look get the same pairs. */
function pairsPrompt(s: SummaryPoints, batch: readonly Marked[]): string {
  return batch
    .map(({ point, older }, k) => {
      const o = older!;
      return (
        `${k + 1}\nEARLIER (${toPromptLine(titleOf(o.docId))}, under «${toPromptLine(o.heading)}»): ${toPromptLine(o.text)}\n` +
        `LATER (${toPromptLine(s.title)}, under «${toPromptLine(point.heading)}»): ${toPromptLine(point.text)}`
      );
    })
    .join("\n\n");
}

/** The answers in the order of the points, or what is wrong with them. */
export function readAnswers(
  result: Pick<HaikuResult, "result" | "stop">,
  count: number,
  numberKey: "i" | "n",
  isRight: (answer: Answer, index: number) => WrongAnswer | null,
): Answer[] | WrongAnswer {
  if (result.stop === "cut") return "cut";
  let list: unknown;
  try {
    list = JSON.parse(/\[\s*(\{[\s\S]*\}\s*)?\]/.exec(result.result)?.[0] ?? "");
  } catch {
    return "not-json";
  }
  if (!Array.isArray(list)) return "not-json";
  const answers: Answer[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return "not-json";
    const given = (entry as Answer)[numberKey];
    const index = (typeof given === "string" && /^\d+$/.test(given) ? Number(given) : given) as number;
    if (!Number.isInteger(index) || index < 1 || index > count) return "no-such-point";
    if (answers[index - 1]) return "doubled";
    answers[index - 1] = entry as Answer;
  }
  for (let i = 0; i < count; i++) if (!answers[i]) return "missing";
  for (const [i, answer] of answers.entries()) {
    const wrong = isRight(answer, i);
    if (wrong) return wrong;
  }
  return answers;
}

const oneOf = (words: readonly string[]) => (answer: Answer): WrongAnswer | null =>
  words.includes(answer.v as string) ? null : "no-such-verdict";

const isBlank = (said: unknown): boolean => String(said ?? "").trim() === "";

/** The model's pieces that stand letter for letter in the point, each once. */
const newsIn = (answer: Answer, { point }: Marked): string[] => [
  ...new Set(
    (Array.isArray(answer.add) ? answer.add : []).filter(
      (w): w is string => typeof w === "string" && !isBlank(w) && w.isWellFormed() && point.text.includes(w),
    ),
  ),
];

/** One look over its points. `put` gets each point's answer once the whole batch is right. */
export async function runLook<T>(
  look: Look,
  items: readonly T[],
  ask: AskModel,
  opts: { signal?: AbortSignal; observer?: LookObserver },
  how: { prompt: (batch: readonly T[]) => string; key: "i" | "n"; isRight: (answer: Answer, item: T) => WrongAnswer | null; put: (item: T, answer: Answer) => void },
): Promise<LookReport | null> {
  if (items.length === 0) return null;
  const { batch: size, ...question } = look;
  const report: LookReport = {
    look: look.look, points: items.length, calls: 0, wrong: [], models: [], backends: [],
    inputTokens: 0, outputTokens: 0, largestAnswer: 0, slowestMs: 0, costUsd: 0, stops: [],
  };
  let failed = true;
  opts.observer?.started(look.look, items.length);
  try {
    for (const batch of chunks(items, size)) {
      const prompt = how.prompt(batch);
      const askOnce = async () => {
        opts.signal?.throwIfAborted();
        const start = performance.now();
        report.calls++;
        const result = await ask({ ...question, prompt, signal: opts.signal }).catch((err: unknown): HaikuResult => {
          // It can be paid for all the same, and the error does not say how much.
          report.inputTokens = report.outputTokens = report.costUsd = undefined;
          if (!endedCut(err)) throw err;
          return { result: "", stop: "cut", model: question.model, backend: "cli", inputTokens: 0, outputTokens: 0 };
        });
        addToReport(report, result, performance.now() - start);
        opts.signal?.throwIfAborted();
        const answers = readAnswers(result, batch.length, how.key, (a, i) => how.isRight(a, batch[i]!));
        if (typeof answers === "string") report.wrong.push(answers);
        return answers;
      };
      let answers = await askOnce();
      if (typeof answers === "string") answers = await askOnce();
      if (typeof answers === "string") throw new ComparisonFailed(answers, `${look.look === "place" ? "Places" : `Look ${look.look}`}: an answer for ${batch.length} points was wrong twice (${report.wrong.slice(-2).join(", then ")})`);
      for (const [i, item] of batch.entries()) how.put(item, answers[i]!);
    }
    failed = false;
    return report;
  } finally {
    opts.observer?.ended(report, failed);
  }
}

/** Undefined when one of them is: a sum without it would be read as the whole. */
export const sumTold = (numbers: readonly (number | undefined)[]): number | undefined =>
  numbers.reduce((sum, n) => (sum === undefined || n === undefined ? undefined : sum + n), 0);

function addToReport(report: LookReport, r: HaikuResult, ms: number): void {
  if (!report.models.includes(r.model)) report.models.push(r.model);
  if (r.backend && !report.backends.includes(r.backend)) report.backends.push(r.backend);
  report.inputTokens = sumTold([report.inputTokens, r.inputTokens]);
  report.outputTokens = sumTold([report.outputTokens, r.outputTokens]);
  report.largestAnswer = Math.max(report.largestAnswer, r.outputTokens);
  report.slowestMs = Math.max(report.slowestMs, Math.round(ms));
  report.costUsd = sumTold([report.costUsd, r.costUsd]);
  report.stops.push(r.stop ?? answerStop(undefined));
}

export const isAsked = (p: PointToJudge): boolean => (p.older[0]?.similarity ?? -1) >= ASK_FROM;

/** All three looks over one summary. Throws {@link ComparisonFailed}, or what `ask` threw. */
export async function judgePoints(
  summary: SummaryPoints,
  ask: AskModel,
  opts: { signal?: AbortSignal; observer?: LookObserver } = {},
): Promise<{ points: JudgedPoint[]; looks: LookReport[] }> {
  const marked: Marked[] = summary.points.map((point) => ({ point, verdict: "new", news: [], older: null }));
  const looks: LookReport[] = [];

  const first = await runLook(LOOKS[1], marked.filter((m) => isAsked(m.point)), ask, opts, {
    prompt: (batch) => firstPrompt(summary, batch.map((m) => m.point)),
    key: "i",
    isRight: (a, { point }) =>
      oneOf(["same", "part", "new", "opens"])(a) ??
      ((a.v === "same" || a.v === "part") && !letterOf(a, point) ? "no-such-letter" : null),
    put(m, a) {
      m.verdict = a.v as Marked["verdict"];
      if (m.verdict === "same" || m.verdict === "part") m.older = letterOf(a, m.point);
      if (m.verdict === "part") m.news = newsIn(a, m);
    },
  });

  const pairs = { prompt: (batch: readonly Marked[]) => pairsPrompt(summary, batch), key: "n" } as const;
  const second = await runLook(LOOKS[2], marked.filter((m) => m.older), ask, opts, {
    ...pairs,
    isRight: (a) => oneOf(["same", "part", "new"])(a) ?? (a.v !== "new" && isBlank(a.both) ? "no-shared-claim" : null),
    put(m, a) {
      m.verdict = a.v as Marked["verdict"];
      const news = newsIn(a, m);
      // The first look's words stand when this one names none that are in the text.
      if (news.length) m.news = news;
    },
  });

  const third = await runLook(LOOKS[3], marked.filter((m) => m.verdict === "same"), ask, opts, {
    ...pairs,
    isRight: oneOf(["hide", "part", "new"]),
    put(m, a) {
      m.news = newsIn(a, m);
      // «hide» beside words for what would be lost contradicts itself, and folding away news is the worse mistake.
      if (a.v !== "hide") m.verdict = a.v as "part" | "new";
      else if (!isBlank(a.missing) || !isBlank(a.add)) m.verdict = "part";
    },
  });

  for (const report of [first, second, third]) if (report) looks.push(report);
  return {
    looks,
    points: marked.map(({ point, verdict, news, older }) => ({
      n: point.n,
      verdict: verdict === "same" ? "had" : verdict,
      news: verdict === "part" ? news : [],
      older: verdict === "same" || verdict === "part" ? older : null,
    })),
  };
}

function letterOf(answer: Answer, point: PointToJudge): OlderPoint | null {
  const shown = shownOlder(point);
  const at = typeof answer.o === "string" && answer.o.length === 1 ? LETTERS.indexOf(answer.o) : -1;
  return shown[at] ?? null;
}
