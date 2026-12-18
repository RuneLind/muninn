import { describe, expect, test } from "bun:test";
import type { BenchQuestion } from "./spec.ts";
import { blindAnswers, buildBlindFiles, type BlindAnswer } from "./blind.ts";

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

  test("a question with findings lists them once and gives each answer a line per finding; one without keeps one grade line", () => {
    const mixed = answers.map((a) => (a.questionId === "Q1" ? { ...a, findings: ["Årsaken", "Rettingen"] } : a));
    const { review } = buildBlindFiles(mixed, 1);
    const q1 = review.slice(review.indexOf("## Q1"), review.indexOf("## Q2"));
    expect(q1).toContain("Findings:\n\n1. Årsaken\n2. Rettingen\n");
    expect(q1.match(/^F1: $/gm)).toHaveLength(arms.length);
    expect(q1.match(/^F2: $/gm)).toHaveLength(arms.length);
    expect(q1.match(/^Wrong claims: $/gm)).toHaveLength(arms.length);
    expect(q1).not.toContain("Grade: ");
    const q2 = review.slice(review.indexOf("## Q2"), review.indexOf("## Q3"));
    expect(q2.match(/^Grade: $/gm)).toHaveLength(arms.length);
    expect(q2).not.toContain("Findings:");
  });

  test("material given with the question is shown once, above the answers", () => {
    const given = answers.map((a) => (a.questionId === "Q1" ? { ...a, given: "Oppdiktet analyse.\n\n## Årsak" } : a));
    const { review } = buildBlindFiles(given, 1);
    expect(review.split("Oppdiktet analyse.")).toHaveLength(2);
    expect(review.indexOf("Oppdiktet analyse.")).toBeLessThan(review.indexOf("### Q1 "));
    expect(review.match(/^Given to every model:$/gm)).toHaveLength(1);
    expect(review).toContain("> Oppdiktet analyse.\n> \n> ## Årsak\n");
  });
});

describe("blindAnswers", () => {
  test("run 1 only, no warm-up, each with its question's findings and the analysis the model was given", () => {
    const question = (over: Partial<BenchQuestion>): BenchQuestion =>
      ({ id: "Q1", text: "t1", kind: "question", findings: [], runs: 2, dateDependent: false, folder: "main", ...over });
    const questions = [question({}), question({ id: "C1", text: "t2", kind: "jira-draft", findings: ["f"], draft: { analysis: "A", template: "bug", depth: "skisse" } })];
    const record = (questionId: string, run: number, warmup = false) => ({ questionId, arm: "x", run, warmup, answer: `${questionId}/${run}`, failed: false });
    const out = blindAnswers([record("Q1", 1, true), record("Q1", 1), record("Q1", 2), record("C1", 1)], questions);
    expect(out).toEqual([
      { questionId: "Q1", questionText: "t1", given: undefined, findings: [], arm: "x", answer: "Q1/1", failed: false },
      { questionId: "C1", questionText: "t2", given: "A", findings: ["f"], arm: "x", answer: "C1/1", failed: false },
    ]);
  });
});
