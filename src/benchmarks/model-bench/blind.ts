/**
 * The blind review file: per question, run 1 of every arm under a letter
 * shuffled per question, and the key that maps letters back to arms in a
 * second file. Rune grades each answer before opening the key: right / partly
 * right / wrong and grounded or not, or point by point when the question has
 * findings.
 */

import type { BenchQuestion } from "./spec.ts";

export interface BlindAnswer {
  questionId: string;
  questionText: string;
  /** Material every model got with the question: a draft's analysis. */
  given?: string;
  /** The points the answer is graded on; empty for a question graded as a whole. */
  findings?: string[];
  arm: string;
  answer: string;
  failed: boolean;
}

/** The blind file's answers: run 1 of every question and arm, with what each model was given. */
export function blindAnswers(
  records: ReadonlyArray<{ questionId: string; arm: string; run: number; warmup: boolean; answer: string; failed: boolean }>,
  questions: readonly BenchQuestion[],
): BlindAnswer[] {
  const byId = new Map(questions.map((q) => [q.id, q]));
  return records.filter((r) => !r.warmup && r.run === 1).map((r) => {
    const q = byId.get(r.questionId)!;
    return { questionId: q.id, questionText: q.text, given: q.draft?.analysis, findings: q.findings, arm: r.arm, answer: r.answer, failed: r.failed };
  });
}

/** mulberry32: a small seeded generator, so a round's shuffle can be reproduced from its seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function buildBlindFiles(answers: BlindAnswer[], seed: number): { review: string; key: string } {
  const rand = seededRandom(seed);
  const questions = [...new Map(answers.map((a) => [a.questionId, a])).values()];
  const review: string[] = [
    "# Blind review",
    "",
    "Mark each answer: right / partly right / wrong, and grounded in the pages it cites or not.",
    "An answer with a line per finding: write hit, partly or missed on each, and the number of wrong claims.",
    "Letters are shuffled per question. Do not open the key file before grading.",
    "",
  ];
  const key: string[] = ["# Key", "", `Shuffle seed: ${seed}`, "", "| Question | Letter | Arm |", "|---|---|---|"];
  for (const { questionId: id, questionText: text, given, findings = [] } of questions) {
    const theirs = shuffle(answers.filter((a) => a.questionId === id), rand);
    if (theirs.length > LETTERS.length) throw new Error(`question ${id}: more arms than letters`);
    review.push(`## ${id}`, "", `> ${text.replace(/\n/g, "\n> ")}`, "");
    if (given) review.push("Given to every model:", "", `> ${given.replace(/\n/g, "\n> ")}`, "");
    if (findings.length > 0) review.push("Findings:", "", ...findings.map((f, i) => `${i + 1}. ${f}`), "");
    const grade = findings.length > 0 ? [...findings.map((_, i) => `F${i + 1}: `), "Wrong claims: "] : ["Grade: "];
    theirs.forEach((a, i) => {
      const letter = LETTERS[i]!;
      review.push(`### ${id} ${letter}`, "", a.failed ? "_(no answer: the run failed)_" : a.answer.trim(), "", ...grade.flatMap((g) => [g, ""]));
      key.push(`| ${id} | ${letter} | ${a.arm} |`);
    });
  }
  return { review: review.join("\n"), key: key.join("\n") + "\n" };
}
