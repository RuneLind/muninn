import { describe, expect, test } from "bun:test";
import { buildBlindFiles, type BlindAnswer } from "./blind.ts";

const arms = ["flash", "pro", "sonnet", "argon"];
const answers: BlindAnswer[] = ["Q1", "Q2", "Q3"].flatMap((q) =>
  arms.map((arm) => ({ questionId: q, questionText: `Oppdiktet spørsmål ${q}?`, arm, answer: `Svar ${arms.indexOf(arm) + 1} på ${q}`, failed: arm === "pro" && q === "Q2" })),
);

describe("buildBlindFiles", () => {
  test("every answer appears once under a letter, and the key maps each letter back to its arm", () => {
    const { review, key } = buildBlindFiles(answers, 42);
    for (const a of answers.filter((x) => !x.failed)) expect(review.split(a.answer)).toHaveLength(2);
    expect(review).toContain("_(no answer: the run failed)_");
    expect(review).not.toMatch(/flash|sonnet|argon|\bpro\b/);
    for (const q of ["Q1", "Q2", "Q3"]) {
      for (const arm of arms) {
        const row = key.split("\n").find((l) => l.startsWith(`| ${q} |`) && l.endsWith(`| ${arm} |`))!;
        const letter = row.split("|")[2]!.trim();
        const block = review.split(`### ${q} ${letter}\n\n`)[1]!.split("\n")[0]!;
        expect(block).toBe(arm === "pro" && q === "Q2" ? "_(no answer: the run failed)_" : `Svar ${arms.indexOf(arm) + 1} på ${q}`);
      }
    }
  });

  test("the same seed gives the same files; the order is shuffled per question", () => {
    expect(buildBlindFiles(answers, 7)).toEqual(buildBlindFiles(answers, 7));
    const orders = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const key = buildBlindFiles(answers, seed).key;
      orders.add(key.split("\n").filter((l) => l.startsWith("| Q1 |")).map((l) => l.split("|")[3]!.trim()).join(","));
    }
    expect(orders.size).toBeGreaterThan(1);
  });
});
