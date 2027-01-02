import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";

// The discovery functions resolve bots/ relative to the source file (../../bots from src/bots/).
// We create temporary bot directories directly inside bots/ (since discovery only reads
// direct children). All test directories use a _test_ prefix for easy cleanup.
const botsDir = resolve(import.meta.dir, "../../bots");

/** The warnings muninn logs while `run` runs, with their values filled in. */
async function captureWarnings(run: () => void): Promise<string[]> {
  const lines: string[] = [];
  await configure({
    sinks: { capture: (r: LogRecord) => { if (r.level === "warning") lines.push(r.message.join("")); } },
    loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
    reset: true,
  });
  try {
    run();
  } finally {
    await reset();
  }
  return lines;
}

/** Track all test directories for cleanup */
const createdDirs: string[] = [];

function setupTestBot(
  name: string,
  opts: {
    persona?: string;
    config?: Record<string, unknown>;
    configRaw?: string;
    noClaudeMd?: boolean;
    prompts?: Record<string, string>;
  } = {},
): string {
  const dir = join(botsDir, name);
  mkdirSync(dir, { recursive: true });
  createdDirs.push(dir);
  if (!opts.noClaudeMd) {
    writeFileSync(join(dir, "CLAUDE.md"), opts.persona ?? `Test persona for ${name}`);
  }
  if (opts.config) {
    writeFileSync(join(dir, "config.json"), JSON.stringify(opts.config));
  }
  if (opts.configRaw) {
    writeFileSync(join(dir, "config.json"), opts.configRaw);
  }
  if (opts.prompts) {
    const promptsDir = join(dir, "prompts");
    mkdirSync(promptsDir, { recursive: true });
    for (const [key, value] of Object.entries(opts.prompts)) {
      writeFileSync(join(promptsDir, `${key}.md`), value);
    }
  }
  return dir;
}

function cleanTestBots() {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  createdDirs.length = 0;
}

import { discoverAllBots, discoverActiveBots, resolveSummarizerBot, resolveResearchBot, resolveWikiSynthesisBot, type BotConfig, type ConnectorType } from "./config.ts";
import type { WikiRegistryEntry } from "../wiki/registry.ts";

function stubBot(name: string, overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    name,
    dir: `/tmp/${name}`,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    ...overrides,
  };
}

describe("bot discovery", () => {
  beforeEach(() => {
    cleanTestBots();
  });

  afterEach(() => {
    cleanTestBots();
  });

  // ── discoverAllBots ──────────────────────────────────────────────────

  describe("discoverAllBots", () => {
    test("finds bots with CLAUDE.md", () => {
      setupTestBot("_test_alpha");
      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_alpha");
      expect(found).toBeDefined();
      expect(found!.persona).toContain("Test persona for _test_alpha");
    });

    test("skips directories without CLAUDE.md", () => {
      setupTestBot("_test_noclaude", { noClaudeMd: true, config: {} });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_noclaude");
      expect(found).toBeUndefined();
    });
  });

  describe("welcome.md", () => {
    const welcomeOf = (name: string) => discoverAllBots().find((b) => b.name === name)!.welcome;

    test("is read when it has text, and absent or blank is no welcome", () => {
      const dir = setupTestBot("_test_welcome");
      expect(welcomeOf("_test_welcome")).toBeUndefined();
      writeFileSync(join(dir, "welcome.md"), "  \n");
      expect(welcomeOf("_test_welcome")).toBeUndefined();
      writeFileSync(join(dir, "welcome.md"), "\n## Hei\n\nSpør i vei.\n");
      expect(welcomeOf("_test_welcome")).toBe("## Hei\n\nSpør i vei.");
    });

    test("one that cannot be read leaves the bot discovered without it", () => {
      const dir = setupTestBot("_test_welcome");
      mkdirSync(join(dir, "welcome.md"));
      expect(welcomeOf("_test_welcome")).toBeUndefined();
    });
  });

  // ── discoverActiveBots ───────────────────────────────────────────────

  describe("discoverActiveBots", () => {
    test("skips bots without platform tokens", () => {
      setupTestBot("_test_notoken");
      const bots = discoverActiveBots();
      const found = bots.find((b) => b.name === "_test_notoken");
      expect(found).toBeUndefined();
    });

    test("includes bots with Telegram token", () => {
      setupTestBot("_test_tgbot");
      process.env.TELEGRAM_BOT_TOKEN__TEST_TGBOT = "fake-token-123";
      process.env.TELEGRAM_ALLOWED_USER_IDS__TEST_TGBOT = "111,222";

      try {
        const bots = discoverActiveBots();
        const found = bots.find((b) => b.name === "_test_tgbot");
        expect(found).toBeDefined();
        expect(found!.telegramBotToken).toBe("fake-token-123");
        expect(found!.telegramAllowedUserIds).toEqual(["111", "222"]);
      } finally {
        delete process.env.TELEGRAM_BOT_TOKEN__TEST_TGBOT;
        delete process.env.TELEGRAM_ALLOWED_USER_IDS__TEST_TGBOT;
      }
    });
  });

  // ── config.json merging ──────────────────────────────────────────────

  describe("config.json merging", () => {

    test("loads prompts from prompts/<key>.md files", () => {
      setupTestBot("_test_prompts", {
        prompts: {
          jiraAnalysis: "Analyze this Jira task",
          investigateCode: "Look at the code",
          specGeneration: "Generate a test spec",
          specDomain: "Draft the domain spec",
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_prompts");
      expect(found).toBeDefined();
      expect(found!.prompts).toEqual({
        jiraAnalysis: "Analyze this Jira task",
        investigateCode: "Look at the code",
        specGeneration: "Generate a test spec",
        specDomain: "Draft the domain spec",
      });
    });

    test("ignores unknown prompt filenames", () => {
      setupTestBot("_test_unknownprompt", {
        prompts: {
          jiraAnalysis: "Real prompt",
          notARealKey: "Should be ignored",
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_unknownprompt");
      expect(found).toBeDefined();
      expect(found!.prompts).toEqual({ jiraAnalysis: "Real prompt" });
    });

    test("loads jiraAnalysis variants with label comment + fallback", () => {
      setupTestBot("_test_variants", {
        prompts: {
          jiraAnalysis: "Default analysis",
          "jiraAnalysis.coder": "<!-- label: Grundig kodeanalyse -->\nCoder body here",
          "jiraAnalysis.brief": "Brief body without label",
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_variants");
      expect(found).toBeDefined();
      expect(found!.prompts?.jiraAnalysis).toBe("Default analysis");

      const variants = found!.prompts?.jiraAnalysisVariants ?? [];
      // Sorted by id alphabetically: brief, coder
      expect(variants).toEqual([
        { id: "brief", label: "Brief", content: "Brief body without label" },
        { id: "coder", label: "Grundig kodeanalyse", content: "Coder body here" },
      ]);
    });

    test("reserves the \"default\" variant id (file cannot shadow the synthetic default)", () => {
      setupTestBot("_test_reserved", {
        prompts: {
          jiraAnalysis: "The default body",
          "jiraAnalysis.default": "Unreachable — should be skipped",
          "jiraAnalysis.coder": "Coder body",
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_reserved");
      expect(found!.prompts?.jiraAnalysis).toBe("The default body");
      expect(found!.prompts?.jiraAnalysisVariants).toEqual([
        { id: "coder", label: "Coder", content: "Coder body" },
      ]);
    });

    // The prompt-file allowlist used to be closed around the Jira flow: a
    // `share.md` / `share.slack.md` dropped in hit the "unknown prompt file" warn
    // branch and was discarded, which would have shipped the share feature dead.
    test("discovers share.md as a single prompt key", () => {
      setupTestBot("_test_share", { prompts: { share: "Our house share prompt" } });

      const found = discoverAllBots().find((b) => b.name === "_test_share");
      expect(found!.prompts).toEqual({ share: "Our house share prompt" });
    });

    test("discovers share.<id>.md variants, sorted, with label + fallback", () => {
      setupTestBot("_test_sharevariants", {
        prompts: {
          share: "Default share body",
          "share.slack": "<!-- label: Slack · dev + security -->\nSlack body",
          "share.kunde": "Kunde body without label",
        },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_sharevariants");
      expect(found!.prompts?.share).toBe("Default share body");
      expect(found!.prompts?.shareVariants).toEqual([
        { id: "kunde", label: "Kunde", content: "Kunde body without label" },
        { id: "slack", label: "Slack · dev + security", content: "Slack body" },
      ]);
    });

    test("both variant families are collected independently in one prompts/ dir", () => {
      setupTestBot("_test_bothvariants", {
        prompts: {
          "jiraAnalysis.coder": "Jira coder",
          "share.slack": "Share slack",
        },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_bothvariants");
      expect(found!.prompts?.jiraAnalysisVariants).toEqual([
        { id: "coder", label: "Coder", content: "Jira coder" },
      ]);
      expect(found!.prompts?.shareVariants).toEqual([
        { id: "slack", label: "Slack", content: "Share slack" },
      ]);
    });

    // Jira COMPOSER templates (`src/jira/`), distinct from the jiraAnalysis
    // reader flow above. Before this key existed, `jiraTemplate.bug.md` hit the
    // unknown-file branch and was warned about and DROPPED.
    test("discovers jiraTemplate.<id>.md variants, sorted, with label + fallback", () => {
      setupTestBot("_test_jiratemplates", {
        prompts: {
          "jiraTemplate.bug": "<!-- label: Bug (NAV) -->\nNAV bug body",
          "jiraTemplate.avvik": "Avvik body without label",
        },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_jiratemplates");
      expect(found!.prompts?.jiraTemplateVariants).toEqual([
        { id: "avvik", label: "Avvik", content: "Avvik body without label" },
        { id: "bug", label: "Bug (NAV)", content: "NAV bug body" },
      ]);
    });

    // `jiraTemplate` is deliberately NOT in SINGLE_PROMPT_KEYS — there is no bare
    // "the Jira template" concept, so a stray file must keep hitting the
    // unknown-file warn rather than loading into a field nothing reads. The
    // declared-but-never-assigned `jiraTemplate` field exists only as the
    // type-level anchor for the VARIANT_PROMPT_FIELDS key constraint.
    test("a bare jiraTemplate.md is NOT loaded — variant-only key", () => {
      setupTestBot("_test_jiratemplatebare", {
        prompts: { jiraTemplate: "Should be ignored", "share.slack": "Body" },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_jiratemplatebare");
      expect(found!.prompts?.jiraTemplate).toBeUndefined();
      expect(found!.prompts?.jiraTemplateVariants).toBeUndefined();
      // The rest of the dir still loads — an unknown file warns, it never aborts.
      expect(found!.prompts?.shareVariants).toEqual([{ id: "slack", label: "Slack", content: "Body" }]);
    });

    // Capture summary KINDS (`src/summaries/presets.ts`) — the third variant-only
    // key. Before it existed, `captureSummary.talk-notes.md` was warned about and
    // dropped like any unknown file.
    test("discovers captureSummary.<id>.md variants, sorted, with label + fallback", () => {
      setupTestBot("_test_capturekinds", {
        prompts: {
          "captureSummary.talk-notes": "<!-- label: Talk notes (ours) -->\n- One bullet per section",
          "captureSummary.brief": "Brief body without label",
        },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_capturekinds");
      expect(found!.prompts?.captureSummaryVariants).toEqual([
        { id: "brief", label: "Brief", content: "Brief body without label" },
        { id: "talk-notes", label: "Talk notes (ours)", content: "- One bullet per section" },
      ]);
    });

    // Adversarial review: an empty file is ABSENT, not an empty prompt. Kept, an
    // empty share.md replaced the shipped default with "" (`?? DEFAULT` keeps a
    // present-but-empty string) and the share flow ran instruction-free.
    test("a blank prompt file is treated as absent, not as an empty prompt", () => {
      setupTestBot("_test_blankprompt", {
        prompts: { share: "   \n\n\t\n", jiraAnalysis: "Real prompt" },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_blankprompt");
      expect(found!.prompts).toEqual({ jiraAnalysis: "Real prompt" });
      expect(found!.prompts?.share).toBeUndefined();
    });

    test("a blank variant file is skipped, label-only body included", () => {
      setupTestBot("_test_blankvariant", {
        prompts: {
          "share.empty": "\n  \n",
          "share.labelonly": "<!-- label: Nothing below -->\n   \n",
          "share.real": "Real body",
        },
      });

      const found = discoverAllBots().find((b) => b.name === "_test_blankvariant");
      expect(found!.prompts?.shareVariants).toEqual([
        { id: "real", label: "Real", content: "Real body" },
      ]);
    });

    test("loads restrictedTools from config.json", () => {
      setupTestBot("_test_restrict", {
        config: {
          restrictedTools: {
            "admin-tools": {
              description: "Admin only",
              allowedUsers: ["user-1"],
            },
          },
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_restrict");
      expect(found).toBeDefined();
      expect(found!.restrictedTools).toEqual({
        "admin-tools": {
          description: "Admin only",
          allowedUsers: ["user-1"],
        },
      });
    });
  });

  // ── connector validation ─────────────────────────────────────────────

  describe("connector validation", () => {

    test("strips invalid connector type (falls back to undefined)", () => {
      setupTestBot("_test_badconn", {
        config: { connector: "invalid-connector" },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_badconn");
      expect(found).toBeDefined();
      expect(found!.connector).toBeUndefined();
    });
  });

  // ── malformed config.json ────────────────────────────────────────────

  describe("malformed config.json", () => {
    test("handles invalid JSON gracefully (uses defaults)", () => {
      setupTestBot("_test_badjson", { configRaw: "not valid json {{{" });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_badjson");
      expect(found).toBeDefined();
      expect(found!.connector).toBeUndefined();
      expect(found!.model).toBeUndefined();
    });
  });

  // ── config.json scalar field type validation ─────────────────────────

  describe("config.json scalar field types", () => {
    test("drops wrong-typed scalar fields and falls back to defaults", () => {
      setupTestBot("_test_badtypes", {
        config: {
          model: 123, // should be string
          baseUrl: false, // should be string
          thinkingMaxTokens: "16000", // should be number
          timeoutMs: true, // should be number
          contextWindow: "32768", // should be number
          showWaterfall: "yes", // should be boolean
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_badtypes");
      expect(found).toBeDefined();
      expect(found!.model).toBeUndefined();
      expect(found!.baseUrl).toBeUndefined();
      expect(found!.thinkingMaxTokens).toBeUndefined();
      expect(found!.timeoutMs).toBeUndefined();
      expect(found!.contextWindow).toBeUndefined();
      expect(found!.showWaterfall).toBeUndefined();
    });

    test("keeps correctly-typed scalars, including falsy-but-valid 0 and false", () => {
      setupTestBot("_test_goodtypes", {
        config: {
          model: "sonnet",
          thinkingMaxTokens: 0, // 0 disables thinking — must NOT be dropped as falsy
          showWaterfall: false, // false must NOT be dropped as falsy
        },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_goodtypes");
      expect(found).toBeDefined();
      expect(found!.model).toBe("sonnet");
      expect(found!.thinkingMaxTokens).toBe(0);
      expect(found!.showWaterfall).toBe(false);
    });

    test("summaryCompare is on only for a real true", () => {
      for (const [name, config] of [["yes", { summaryCompare: true }], ["text", { summaryCompare: "true" }], ["none", {}]] as const)
        setupTestBot(`_test_compare_${name}`, { config });
      const bots = discoverAllBots();
      const of = (name: string) => bots.find((b) => b.name === `_test_compare_${name}`)!.summaryCompare;
      expect([of("yes"), of("text"), of("none")]).toEqual([true, undefined, undefined]);
    });

    test("keeps a valid effort level and drops an unknown one", () => {
      setupTestBot("_test_effort_ok", { config: { effort: "low" } });
      setupTestBot("_test_effort_bad", { config: { effort: "turbo" } });

      const bots = discoverAllBots();
      expect(bots.find((b) => b.name === "_test_effort_ok")!.effort).toBe("low");
      const bad = bots.find((b) => b.name === "_test_effort_bad");
      expect(bad).toBeDefined(); // the bot stays online
      expect(bad!.effort).toBeUndefined();
    });

    test("resolves wikiDir relative to the bot folder", () => {
      const dir = setupTestBot("_test_wikidir", {
        config: { wikiDir: "../../../huginn/huginn-jarvis/data/wiki" },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_wikidir");
      expect(found).toBeDefined();
      // Stored as an absolute path resolved against the bot's dir.
      expect(found!.wikiDir).toBe(resolve(dir, "../../../huginn/huginn-jarvis/data/wiki"));
    });

    test.each([
      [{ collections: ["youtube-summaries", "x-articles"] }, { collections: ["youtube-summaries", "x-articles"] }],
      [{ collections: ["youtube-summary", "x-articles", 7] }, { collections: ["x-articles"] }],
      [{ collections: ["youtube-summary"] }, undefined],
      [{ collections: [] }, undefined],
      [{ collections: "youtube-summaries" }, undefined],
      [{}, undefined],
      [["youtube-summaries"], undefined],
      [true, undefined],
      [null, undefined],
    ])("gardener.autoApply %j becomes %j, and the block's other keys stay", (autoApply, expected) => {
      setupTestBot("_test_autoapply", { config: { gardener: { lookbackDays: 3, autoApply } } });
      const found = discoverAllBots().find((b) => b.name === "_test_autoapply");
      expect(found!.gardener).toEqual({ lookbackDays: 3, ...(expected ? { autoApply: expected } : {}) });
    });

    test("drops a mistyped wikiAutoCommit.push but keeps the block", () => {
      setupTestBot("_test_autocommit_badpush", {
        config: { wikiAutoCommit: { push: "true" } },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_autocommit_badpush");
      expect(found).toBeDefined();
      // The bad sub-field is dropped; the block survives (push falls back to default-on).
      expect(found!.wikiAutoCommit).toEqual({});
    });

    test.each([
      [["20:00", "08:00", "13:00", "08:00"], { slots: ["08:00", "13:00", "20:00"] }],
      [["8:00", "24:00", "13:60", 13, null, "13:00"], { slots: ["13:00"] }],
      [["morning"], undefined],
      [[], undefined],
    ])("alertDigest.slots %j", (slots, kept) => {
      setupTestBot("_test_alertdigest", { config: { alertDigest: { slots } } });
      expect(discoverAllBots().find((b) => b.name === "_test_alertdigest")!.alertDigest).toEqual(kept);
    });

    test.each([[true, true], [false, undefined], ["true", undefined], [1, undefined], [null, undefined]])("alertDigest.oncePerStory %j", (oncePerStory, kept) => {
      setupTestBot("_test_alertdigest_once", { config: { alertDigest: { slots: ["08:00"], oncePerStory } } });
      expect(discoverAllBots().find((b) => b.name === "_test_alertdigest_once")!.alertDigest).toEqual({ slots: ["08:00"], ...(kept && { oncePerStory: kept }) });
    });

    test.each([[true, true], [false, undefined], ["true", undefined], [1, undefined], [null, undefined]])("alertDigest.bestSave %j", (bestSave, kept) => {
      setupTestBot("_test_alertdigest_best", { config: { alertDigest: { slots: ["08:00"], oncePerStory: true, bestSave } } });
      expect(discoverAllBots().find((b) => b.name === "_test_alertdigest_best")!.alertDigest).toEqual({ slots: ["08:00"], oncePerStory: true, ...(kept && { bestSave: kept }) });
    });

    test.each([["08:00"], [["08:00"]], [true], [null], [{}], [{ slots: "08:00" }]])("alertDigest %j is no switch", (alertDigest) => {
      setupTestBot("_test_alertdigest_bad", { config: { alertDigest, model: "kept" } });
      const found = discoverAllBots().find((b) => b.name === "_test_alertdigest_bad")!;
      expect([found.alertDigest, found.model]).toEqual([undefined, "kept"]);
    });

    const tools = ["search_wiki", "read_page"];
    test.each([
      [{ tools }, { tools }],
      [{ tools, model: "check-model" }, { tools, model: "check-model" }],
      [{ tools: [" search_wiki ", "search_wiki"] }, { tools: ["search_wiki"] }],
      [{ tools: ["mcp__wiki__Read-page.v2"] }, { tools: ["mcp__wiki__Read-page.v2"] }],
      [{ tools: ["søk_wiki", "wiki/read:page"] }, { tools: ["søk_wiki", "wiki/read:page"] }],
    ])("answerSources %j is kept", (answerSources, kept) => {
      setupTestBot("_test_sources", { config: { connector: "openai-compat", answerSources } });
      expect(discoverAllBots().find((b) => b.name === "_test_sources")!.answerSources).toEqual(kept);
    });

    test.each([
      ["openai-compat", { tools: [] }, "answerSources.tools"],
      ["openai-compat", {}, "answerSources.tools"],
      ["openai-compat", { tools: "search_wiki" }, "answerSources.tools"],
      ["openai-compat", { tools: ["search_wiki", 3] }, "answerSources.tools"],
      ["openai-compat", { tools: ["search_wiki", " "] }, "answerSources.tools"],
      ["openai-compat", { tools: ["search_wiki", "search wiki"] }, 'a comma or a space inside "search wiki": give each tool a name of its own in the list'],
      ["openai-compat", { tools: ["search_wiki,read_page", "a\tb"] }, '"search_wiki,read_page", "a\\tb"'],
      ["openai-compat", { tools, model: "" }, "answerSources.model"],
      ["openai-compat", { tools, modell: "x" }, "modell"],
      ["openai-compat", ["search_wiki"], "must be an object"],
      ["openai-compat", null, "must be an object"],
      ["openai-compat", true, "must be an object"],
      ["claude-cli", { tools }, "openai-compat"],
      ["claude-sdk", { tools }, "openai-compat"],
      [undefined, { tools }, "openai-compat"],
    ])("on %s, answerSources %j is refused by name and the bot stays", async (connector, answerSources, named) => {
      setupTestBot("_test_sources_bad", { config: { ...(connector ? { connector } : {}), answerSources, model: "kept" } });
      let found!: ReturnType<typeof discoverAllBots>[number];
      const lines = await captureWarnings(() => {
        found = discoverAllBots().find((b) => b.name === "_test_sources_bad")!;
      });
      expect([found.answerSources, found.model]).toEqual([undefined, "kept"]);
      const said = lines.filter((l) => l.includes("answerSources"));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(named);
    });

    test("drops unknown catalogKinds element values but keeps the valid ones", () => {
      setupTestBot("_test_autocommit_unknowncatalog", {
        config: { wikiAutoCommit: { catalogKinds: ["concept", "concpt", "source", "bogus"] } },
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_autocommit_unknowncatalog");
      expect(found).toBeDefined();
      // Unknown "concpt"/"bogus" removed; the valid kinds survive in order.
      expect(found!.wikiAutoCommit).toEqual({ catalogKinds: ["concept", "source"] });
    });
  });

  // ── environment variable parsing ─────────────────────────────────────

  describe("environment variable parsing", () => {
    test("parses comma-separated allowed user IDs with whitespace", () => {
      setupTestBot("_test_ids");
      process.env.TELEGRAM_BOT_TOKEN__TEST_IDS = "token-123";
      process.env.TELEGRAM_ALLOWED_USER_IDS__TEST_IDS = "  111 , 222 , 333  ";

      try {
        const bots = discoverActiveBots();
        const found = bots.find((b) => b.name === "_test_ids");
        expect(found).toBeDefined();
        expect(found!.telegramAllowedUserIds).toEqual(["111", "222", "333"]);
      } finally {
        delete process.env.TELEGRAM_BOT_TOKEN__TEST_IDS;
        delete process.env.TELEGRAM_ALLOWED_USER_IDS__TEST_IDS;
      }
    });

    test("handles empty allowed user IDs", () => {
      setupTestBot("_test_noids");

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_noids");
      expect(found).toBeDefined();
      expect(found!.telegramAllowedUserIds).toEqual([]);
      expect(found!.slackAllowedUserIds).toEqual([]);
    });
  });

  // ── persona loading ──────────────────────────────────────────────────

  describe("persona loading", () => {
    test("reads CLAUDE.md content as persona", () => {
      setupTestBot("_test_persona", {
        persona: "You are a helpful assistant named TestBot.\n\nBe concise.",
      });

      const bots = discoverAllBots();
      const found = bots.find((b) => b.name === "_test_persona");
      expect(found).toBeDefined();
      expect(found!.persona).toBe("You are a helpful assistant named TestBot.\n\nBe concise.");
    });
  });
});

describe("resolveSummarizerBot", () => {
  const prev = process.env.SUMMARIZER_BOT;
  afterEach(() => {
    if (prev === undefined) delete process.env.SUMMARIZER_BOT;
    else process.env.SUMMARIZER_BOT = prev;
  });

  test("falls back to the first bot when SUMMARIZER_BOT is unset", () => {
    delete process.env.SUMMARIZER_BOT;
    const bots = [stubBot("alpha"), stubBot("beta")];
    expect(resolveSummarizerBot(bots)?.name).toBe("alpha");
  });

  test("selects the named bot regardless of directory order (case-insensitive)", () => {
    process.env.SUMMARIZER_BOT = "BETA";
    const bots = [stubBot("alpha"), stubBot("beta")];
    expect(resolveSummarizerBot(bots)?.name).toBe("beta");
  });
});

describe("resolveResearchBot", () => {
  const prevResearch = process.env.RESEARCH_BOT;
  const prevSummarizer = process.env.SUMMARIZER_BOT;
  beforeEach(() => {
    delete process.env.RESEARCH_BOT;
    delete process.env.SUMMARIZER_BOT;
  });
  afterEach(() => {
    if (prevResearch === undefined) delete process.env.RESEARCH_BOT;
    else process.env.RESEARCH_BOT = prevResearch;
    if (prevSummarizer === undefined) delete process.env.SUMMARIZER_BOT;
    else process.env.SUMMARIZER_BOT = prevSummarizer;
  });

  test("RESEARCH_BOT pins a bot by name (case-insensitive), even an opus one", () => {
    process.env.RESEARCH_BOT = "CAPRA";
    const bots = [stubBot("capra", { model: "claude-opus-4-6" }), stubBot("jarvis", { model: "claude-sonnet-4-6" })];
    expect(resolveResearchBot(bots)?.name).toBe("capra");
  });

  test("prefers the first fast (non-opus) bot over a slow first-discovered opus bot", () => {
    // Mirrors prod discovery order: capra (opus) is first, jarvis (sonnet) second.
    const bots = [stubBot("capra", { model: "claude-opus-4-6" }), stubBot("jarvis", { model: "claude-sonnet-4-6" })];
    expect(resolveResearchBot(bots)?.name).toBe("jarvis");
  });

  test("picks any-connector bot by speed now that synthesis routes through executeOneShot", () => {
    // Connector no longer gates selection — the first non-opus bot wins, even a
    // copilot-sdk one. (Previously copilot/openai bots were skipped for the CLI.)
    const bots = [
      stubBot("melosys", { connector: "copilot-sdk", model: "claude-sonnet-4.6" }),
      stubBot("local", { connector: "openai-compat", model: "qwen3.5:35b" }),
      stubBot("jarvis", { model: "claude-sonnet-4-6" }),
    ];
    expect(resolveResearchBot(bots)?.name).toBe("melosys");
  });

  test("falls back to resolveSummarizerBot when every bot is a slow (opus) one", () => {
    process.env.SUMMARIZER_BOT = "opusB"; // last-resort summarizer pick honored
    const bots = [
      stubBot("opusA", { model: "claude-opus-4-6" }),
      stubBot("opusB", { model: "claude-opus-4-6" }),
    ];
    // No fast (non-opus) bot exists, so the summarizer fallback returns its pick.
    expect(resolveResearchBot(bots)?.name).toBe("opusB");
  });
});

describe("resolveWikiSynthesisBot", () => {
  const prevResearch = process.env.RESEARCH_BOT;
  const prevSummarizer = process.env.SUMMARIZER_BOT;
  beforeEach(() => {
    delete process.env.RESEARCH_BOT;
    delete process.env.SUMMARIZER_BOT;
  });
  afterEach(() => {
    if (prevResearch === undefined) delete process.env.RESEARCH_BOT;
    else process.env.RESEARCH_BOT = prevResearch;
    if (prevSummarizer === undefined) delete process.env.SUMMARIZER_BOT;
    else process.env.SUMMARIZER_BOT = prevSummarizer;
  });

  const wikiEntry = (
    name: string,
    source: WikiRegistryEntry["source"] = "bot",
    synthesisBot?: string,
  ): WikiRegistryEntry => ({
    name,
    root: `/wikis/${name}`,
    source,
    ...(synthesisBot ? { synthesisBot } : {}),
  });
  // Prod-like discovery order: capra (opus) first, then a fast jarvis + melosys.
  const bots = () => [
    stubBot("capra", { model: "claude-opus-4-6" }),
    stubBot("jarvis", { connector: "claude-sdk", model: "claude-sonnet-4-6" }),
    stubBot("melosys", { connector: "copilot-sdk", model: "claude-sonnet-4.6" }),
  ];

  test("owner-owned wiki whose owner is fast → the owning bot (owner)", () => {
    // Case-insensitive owner match (registry name IS the bot name).
    const res = resolveWikiSynthesisBot(wikiEntry("Jarvis"), bots());
    expect(res.origin).toBe("owner");
    expect(res.bot?.name).toBe("jarvis");
  });

  test("opus owner (capra) → research-bot fallback, never opus", () => {
    const res = resolveWikiSynthesisBot(wikiEntry("capra"), bots());
    expect(res.origin).toBe("fallback");
    expect(res.bot?.name).toBe("jarvis"); // first non-opus
  });

  test("standalone (extra) wiki → fallback", () => {
    const res = resolveWikiSynthesisBot(wikiEntry("mimir", "extra"), bots());
    expect(res.origin).toBe("fallback");
    expect(res.bot?.name).toBe("jarvis");
  });

  test("owner not among discovered bots → fallback", () => {
    const res = resolveWikiSynthesisBot(wikiEntry("ghost"), bots());
    expect(res.origin).toBe("fallback");
    expect(res.bot?.name).toBe("jarvis");
  });

  test("RESEARCH_BOT override still steers the fallback branch", () => {
    process.env.RESEARCH_BOT = "melosys";
    const res = resolveWikiSynthesisBot(wikiEntry("mimir", "extra"), bots());
    expect(res.origin).toBe("fallback");
    expect(res.bot?.name).toBe("melosys");
  });

  test("explicit pin beats the owner branch (case-insensitive)", () => {
    // jarvis wiki would owner-route to jarvis, but the pin wins → melosys.
    const res = resolveWikiSynthesisBot(wikiEntry("jarvis", "bot", "Melosys"), bots());
    expect(res.origin).toBe("pinned");
    expect(res.bot?.name).toBe("melosys");
  });

  test("pin to an opus bot works — bypasses the fast-gate (informed choice)", () => {
    // capra is opus (would fail owner fast-gate), but an explicit pin honors it.
    const res = resolveWikiSynthesisBot(wikiEntry("capra", "bot", "capra"), bots());
    expect(res.origin).toBe("pinned");
    expect(res.bot?.name).toBe("capra");
  });

  test("pin naming an unknown bot → warn + fall through to owner", () => {
    const res = resolveWikiSynthesisBot(wikiEntry("jarvis", "bot", "ghost"), bots());
    expect(res.origin).toBe("owner");
    expect(res.bot?.name).toBe("jarvis");
  });
});

// ── The reserved-variant-id warning must name a fix that actually works ──────

import { reservedVariantIdHint } from "./config.ts";
