import { describe, expect, test } from "bun:test";
import { DEFAULT_JIRA_ANALYSIS_PROMPT } from "../../jira/analysis-prompt.ts";
import { BUG_TEMPLATE } from "../../jira/templates.ts";
import { buildThreadTurnInstruction, isJiraTurnLine } from "../../jira/thread-draft.ts";
import type { BenchQuestion } from "./spec.ts";
import { BENCH_USERNAME, buildTurn, finishAnswer, sendTurn, type SendParams } from "./turn.ts";

const q = (over: Partial<BenchQuestion>): BenchQuestion =>
  ({ id: "C1", text: "Tittel: oppdiktet feil", kind: "question", findings: [], runs: 1, dateDependent: false, folder: "main", ...over });
const draft = q({ kind: "jira-draft", draft: { analysis: "Oppdiktet analyse.", template: "bug", depth: "skisse" } });

describe("buildTurn", () => {
  test("a question is sent as typed, with no history", () => {
    expect(buildTurn(q({}), undefined)).toEqual({ text: "Tittel: oppdiktet feil", history: [] });
  });

  test("an analysis is the pod's research prompt around the text: the default, or the bot's own", () => {
    const a = q({ kind: "analysis" });
    expect(buildTurn(a, undefined)).toEqual({
      text: `<!-- research:jira -->\n${DEFAULT_JIRA_ANALYSIS_PROMPT}\n\n---\n\nTittel: oppdiktet feil`, history: [],
    });
    expect(buildTurn(a, { jiraAnalysis: "Egen." }).text).toBe("<!-- research:jira -->\nEgen.\n\n---\n\nTittel: oppdiktet feil");
  });

  test("a Jira draft is the 🧾 turn after the symptom and the fixed analysis", () => {
    const turn = buildTurn(draft, undefined);
    expect(turn.history).toEqual([
      { role: "user", content: "Tittel: oppdiktet feil" },
      { role: "assistant", content: "Oppdiktet analyse." },
    ]);
    expect(turn.text).toBe("Lag Jira-sak (bug, skisse).");
    expect(isJiraTurnLine(turn.text)).toBe(true);
    expect(turn.turnInstruction).toBe(buildThreadTurnInstruction({ instruction: BUG_TEMPLATE, depth: "skisse" }));
  });

  test("an unknown template is refused with the ones the bot has", () => {
    const bad = { ...draft, draft: { ...draft.draft!, template: "epic" } };
    expect(() => buildTurn(bad, undefined)).toThrow(/C1: no Jira template "epic"; the bot has bug, story, task, spike/);
  });
});

describe("finishAnswer", () => {
  test("a draft loses a fence around all of it, and constructs Jira cannot paste are flagged", () => {
    const { answer, markdownFlags } = finishAnswer(draft, "```markdown\n## Symptom\n\n- [ ] krav\n```\n");
    expect(answer).toBe("## Symptom\n\n- [ ] krav");
    expect(markdownFlags!.length).toBeGreaterThan(0);
    expect(finishAnswer(draft, "## Symptom\n\nTekst.").markdownFlags).toEqual([]);
  });

  test("other answers are kept as they came, with no flags", () => {
    expect(finishAnswer(q({ kind: "analysis" }), "```\nx\n```\n")).toEqual({ answer: "```\nx\n```\n" });
  });
});

describe("sendTurn", () => {
  const send = async (question: BenchQuestion, userId: string) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    await sendTurn(
      buildTurn(question, undefined),
      { userId, threadId: "t1", botConfig: { name: "melosys" }, config: {}, say: async () => {}, setStatus: async () => {} } as unknown as SendParams,
      {
        saveMessage: async (p) => (calls.push(["save", { ...p }]), "m"),
        processMessage: async (p) => (calls.push(["send", { ...p }]), undefined),
      },
    );
    return calls;
  };

  test("a draft saves its history in order, then sends the turn with the template instruction", async () => {
    const calls = await send(draft, "u1");
    expect(calls.map(([what, p]) => [what, p.role, p.content ?? p.text, p.threadId])).toEqual([
      ["save", "user", "Tittel: oppdiktet feil", "t1"],
      ["save", "assistant", "Oppdiktet analyse.", "t1"],
      ["send", undefined, "Lag Jira-sak (bug, skisse).", "t1"],
    ]);
    expect(calls[2]![1]).toMatchObject({ turnInstruction: buildTurn(draft, undefined).turnInstruction!, skipExtractions: true, platform: "web" });
  });

  test("the name in the prompt is the same for every arm, so no answer can name its arm", async () => {
    const names = async (userId: string) => (await send(draft, userId)).map(([, p]) => p.username);
    expect(await names("modelbench-flash38-C1")).toEqual(await names("modelbench-neon-C1"));
    expect(await names("modelbench-neon-C1")).toEqual([BENCH_USERNAME, BENCH_USERNAME, BENCH_USERNAME]);
  });

  test("a caller cannot send another name: userIdentity is not a parameter", () => {
    // @ts-expect-error assemblePrompt prefers userIdentity over username
    const key: keyof SendParams = "userIdentity";
    expect(key as string).toBe("userIdentity");
  });
});
