import { describe, expect, test } from "bun:test";
import type { BotConfig } from "../../bots/config.ts";
import {
  WIKI_SOK_SURFACE, armBotConfig, parseArmsFile, parseQuestionFile, refuseUnknownCopilotArms,
  reportedModelsMatch, runFailure, runPlan, type BenchArm, type BenchQuestion,
} from "./spec.ts";
import type { ProxyRecord } from "./vertex-proxy.ts";

const base = {
  name: "melosys",
  dir: "/bench/bots/melosys",
  persona: "persona",
  telegramAllowedUserIds: [],
  slackAllowedUserIds: [],
  connector: "openai-compat",
  model: "google/gemini-2.5-flash",
  baseUrl: "REPLACE_ME_vertex_baseurl",
  thinkingMaxTokens: 16000,
} as BotConfig;

const copilot: BenchArm = { id: "sonnet", connector: "copilot-sdk", model: "claude-sonnet-5.5" };
const flash: BenchArm = { id: "flash", connector: "openai-compat", model: "google/gemini-2.5-flash" };

describe("arm bot configs", () => {
  test("a Copilot arm carries exactly the two wiki-sok tools as its { mcpTools } surface", () => {
    const cfg = armBotConfig(base, copilot, { vertexProxyUrl: "http://127.0.0.1:9" });
    expect(cfg.toolSurface).toEqual({ mcpTools: { "wiki-sok": ["fagwiki_sok", "fagwiki_les"] } });
    expect(cfg.connector).toBe("copilot-sdk");
    expect(cfg.model).toBe("claude-sonnet-5.5");
  });

  test("a Vertex arm carries no surface, and its baseUrl is the proxy", () => {
    const cfg = armBotConfig({ ...base, toolSurface: WIKI_SOK_SURFACE }, flash, { vertexProxyUrl: "http://127.0.0.1:9" });
    expect("toolSurface" in cfg).toBe(false);
    expect(cfg.connector).toBe("openai-compat");
    expect(cfg.baseUrl).toBe("http://127.0.0.1:9");
    expect(cfg.thinkingMaxTokens).toBe(16000);
  });

  test("a Vertex arm without the proxy is refused", () => {
    expect(() => armBotConfig(base, flash, { vertexProxyUrl: null })).toThrow(/proxy/);
  });

  test("the bot's name and folder are kept, so the refused folder runs under its own name", () => {
    const refused = { ...base, name: "melosys-refused", dir: "/bench/bots/melosys-refused" };
    const cfg = armBotConfig(refused, copilot, { vertexProxyUrl: null });
    expect(cfg.name).toBe("melosys-refused");
    expect(cfg.dir).toBe("/bench/bots/melosys-refused");
  });
});

describe("the model check", () => {
  test("a Copilot arm whose id is not in the catalog is refused", () => {
    expect(() => refuseUnknownCopilotArms([copilot, flash], ["claude-opus-5.5", "gpt-6.2-sol"])).toThrow(/sonnet \(claude-sonnet-5\.5\)/);
  });

  test("the dash form of a dotted id is refused too: no mapping", () => {
    const dashed = { ...copilot, model: "claude-sonnet-5-5" };
    expect(() => refuseUnknownCopilotArms([dashed], ["claude-sonnet-5.5"])).toThrow(/not in the catalog/);
  });

  test("Vertex arms are not checked against the Copilot catalog", () => {
    expect(() => refuseUnknownCopilotArms([copilot, flash], ["claude-sonnet-5.5"])).not.toThrow();
  });

  test("a run that reports another model, or none, does not match", () => {
    expect(reportedModelsMatch(copilot, ["claude-sonnet-5.5"])).toBe(true);
    expect(reportedModelsMatch(copilot, ["claude-sonnet-5.5", "gpt-6-luna"])).toBe(false);
    expect(reportedModelsMatch(copilot, ["gpt-6-luna"])).toBe(false);
    expect(reportedModelsMatch(copilot, [])).toBe(false);
  });

  test("Vertex matches with or without the publisher prefix, and not another model", () => {
    expect(reportedModelsMatch(flash, ["gemini-2.5-flash"])).toBe(true);
    expect(reportedModelsMatch(flash, ["google/gemini-2.5-flash"])).toBe(true);
    expect(reportedModelsMatch(flash, ["google/gemini-2.5-pro"])).toBe(false);
  });
});

describe("runFailure", () => {
  const ok = { arm: copilot, answered: true, answer: "Svar", sayOutput: "", reportedModels: ["claude-sonnet-5.5"], proxyRecords: [] };
  const record = (over: Partial<ProxyRecord>): ProxyRecord => ({
    tag: "t", status: 200, ms: 1, models: ["gemini-2.5-flash"], promptTokens: 1, completionTokens: 1,
    reasoningTokens: null, totalTokens: 2, finishReasons: ["stop"], ...over,
  });

  test("a run that answered with the arm's model passes", () => {
    expect(runFailure(ok)).toBeUndefined();
  });

  test("a run whose reported model differs is marked failed", () => {
    expect(runFailure({ ...ok, reportedModels: ["gpt-6-luna"] })).toMatch(/reported model gpt-6-luna is not the arm's claude-sonnet-5.5/);
  });

  test("a run with no result (a session the read-back refused) is failed, with what was said", () => {
    expect(runFailure({ ...ok, answered: false, sayOutput: "the { mcpTools } session holds tools it was not given" }))
      .toMatch(/no result: the \{ mcpTools \} session holds/);
  });

  test("openai-compat's answer when the tool loop runs out of turns is a failure, not an answer", () => {
    expect(runFailure({ ...ok, arm: flash, reportedModels: ["gemini-2.5-flash"], answer: "(Exceeded maximum tool call turns)" }))
      .toMatch(/tool-turn limit/);
  });

  test("an error inside a 200 stream fails the run", () => {
    expect(runFailure({ ...ok, arm: flash, reportedModels: ["gemini-2.5-flash"], proxyRecords: [record({ error: "stream error: RESOURCE_EXHAUSTED" })] }))
      .toMatch(/RESOURCE_EXHAUSTED/);
  });

  test("an empty answer and a failed Vertex request are failures", () => {
    expect(runFailure({ ...ok, answer: "  " })).toBe("empty answer");
    expect(runFailure({ ...ok, arm: flash, proxyRecords: [record({ status: 429, error: "quota" })] })).toMatch(/429/);
  });
});

describe("the input files", () => {
  test("a question file parses with defaults", () => {
    const qs = parseQuestionFile({ questions: [{ id: "Q1", text: "Hva er en oppdiktet regel?" }, { id: "P3", text: "x", kind: "question", findings: [], runs: 2, folder: "refused" }] });
    expect(qs).toEqual([
      { id: "Q1", text: "Hva er en oppdiktet regel?", kind: "question", findings: [], runs: 1, dateDependent: false, folder: "main" },
      { id: "P3", text: "x", kind: "question", findings: [], runs: 2, dateDependent: false, folder: "refused" },
    ]);
  });

  test("bad question files are refused", () => {
    expect(() => parseQuestionFile({ questions: [] })).toThrow(/non-empty/);
    expect(() => parseQuestionFile({ questions: [{ id: "Q1", text: "a" }, { id: "Q1", text: "b" }] })).toThrow(/twice/);
    expect(() => parseQuestionFile({ questions: [{ id: "Q1", text: "a", kind: "question", findings: [], runs: 0 }] })).toThrow(/runs/);
    expect(() => parseQuestionFile({ questions: [{ id: "Q1", text: "a", folder: "other" }] })).toThrow(/folder/);
  });

  test("an arms file parses, and bad arms are refused", () => {
    expect(parseArmsFile({ arms: [{ id: "flash", connector: "openai-compat", model: "m", usdPerMTok: { input: 0.3, output: 2.5 } }] }))
      .toEqual([{ id: "flash", connector: "openai-compat", model: "m", usdPerMTok: { input: 0.3, output: 2.5 } }]);
    expect(() => parseArmsFile({ arms: [{ id: "x", connector: "claude-cli", model: "m" }] })).toThrow(/connector/);
    expect(() => parseArmsFile({ arms: [{ id: "Bad Id", connector: "copilot-sdk", model: "m" }] })).toThrow(/id/);
  });
});

describe("runPlan", () => {
  const q = (id: string, folder: "main" | "refused", runs = 1): BenchQuestion => ({ id, text: id, kind: "question", findings: [], runs, dateDependent: false, folder });

  test("each bench folder in use gets one unscored warm-up before its scored runs", () => {
    const plan = runPlan([q("Q1", "main", 2), q("P3", "refused")], true);
    expect(plan.map((s) => `${s.q.id}/${s.run}${s.warmup ? "w" : ""}`)).toEqual(["Q1/0w", "P3/0w", "Q1/1", "Q1/2", "P3/1"]);
  });

  test("no warm-up when turned off, and none for a folder no question uses", () => {
    expect(runPlan([q("Q1", "main")], true).filter((s) => s.warmup)).toHaveLength(1);
    expect(runPlan([q("Q1", "main"), q("P3", "refused")], false).filter((s) => s.warmup)).toHaveLength(0);
  });
});

describe("question kinds", () => {
  const parse = (o: object) => parseQuestionFile({ questions: [{ id: "C1", text: "t", ...o }] });
  const draft = { analysis: "a", template: "bug", depth: "skisse" };

  test("kind defaults to question; findings and a draft are kept", () => {
    expect(parse({})[0]).toMatchObject({ kind: "question", findings: [] });
    expect(parse({})[0]).not.toHaveProperty("draft");
    expect(parse({ kind: "analysis", findings: ["f1"] })[0]).toMatchObject({ kind: "analysis", findings: ["f1"] });
    expect(parse({ kind: "jira-draft", draft })[0]).toMatchObject({ kind: "jira-draft", draft });
    expect(parse({ kind: "jira-draft", draft: { ...draft, depth: "ingen" } })[0]!.draft!.depth).toBe("ingen");
  });

  test("an unknown kind, an incomplete draft, a draft on another kind and empty findings are refused", () => {
    expect(() => parse({ kind: "analyse" })).toThrow(/kind must be/);
    expect(() => parse({ kind: "jira-draft" })).toThrow(/draft.analysis is missing/);
    expect(() => parse({ kind: "jira-draft", draft: { ...draft, template: " " } })).toThrow(/draft.template is missing/);
    expect(() => parse({ kind: "jira-draft", draft: { ...draft, depth: "dyp" } })).toThrow(/draft.depth must be/);
    expect(() => parse({ kind: "jira-draft", draft: { ...draft, depth: "full" } })).toThrow(/draft.depth must be/);
    expect(() => parse({ kind: "analysis", draft })).toThrow(/draft is only for/);
    expect(() => parse({ findings: ["f1", " "] })).toThrow(/findings must be/);
    expect(() => parse({ findings: "f1" })).toThrow(/findings must be/);
  });
});
