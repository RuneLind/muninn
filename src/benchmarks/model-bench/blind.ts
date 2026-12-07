/**
 * The blind review file: per question, run 1 of every arm under a letter
 * shuffled per question, and the key that maps letters back to arms in a
 * second file. Rune grades each answer right / partly right / wrong and
 * grounded or not before opening the key.
 */

export interface BlindAnswer {
  questionId: string;
  questionText: string;
  arm: string;
  answer: string;
  failed: boolean;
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
  const questions = [...new Map(answers.map((a) => [a.questionId, a.questionText])).entries()];
  const review: string[] = [
    "# Blind review",
    "",
    "Mark each answer: right / partly right / wrong, and grounded in the pages it cites or not.",
    "Letters are shuffled per question. Do not open the key file before grading.",
    "",
  ];
  const key: string[] = ["# Key", "", `Shuffle seed: ${seed}`, "", "| Question | Letter | Arm |", "|---|---|---|"];
  for (const [id, text] of questions) {
    const theirs = shuffle(answers.filter((a) => a.questionId === id), rand);
    if (theirs.length > LETTERS.length) throw new Error(`question ${id}: more arms than letters`);
    review.push(`## ${id}`, "", `> ${text.replace(/\n/g, "\n> ")}`, "");
    theirs.forEach((a, i) => {
      const letter = LETTERS[i]!;
      review.push(`### ${id} ${letter}`, "", a.failed ? "_(no answer: the run failed)_" : a.answer.trim(), "", "Grade: ", "");
      key.push(`| ${id} | ${letter} | ${a.arm} |`);
    });
  }
  return { review: review.join("\n"), key: key.join("\n") + "\n" };
}
