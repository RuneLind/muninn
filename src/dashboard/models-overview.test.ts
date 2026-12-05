import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { WikiRegistryEntry } from "../wiki/registry.ts";
import type { Watcher } from "../types.ts";
import {
  assembleModelsOverview,
  _internalsForTest,
  type ModelsOverviewDeps,
  type HaikuUsageRow,
  type ChatModelRow,
} from "./models-overview.ts";
import { _resetSnapshotForTests } from "../db/role-overrides.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { __setModelWikiRootsForTest, __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../wiki/readonly.ts";

/** Minimal BotConfig factory — only the fields the overview reads. */
function bot(name: string, over: Partial<BotConfig> = {}): BotConfig {
  return {
    name,
    dir: `/bots/${name}`,
    persona: "",
    telegramAllowedUserIds: [],
    slackAllowedUserIds: [],
    ...over,
  } as BotConfig;
}

function watcher(name: string, type: Watcher["type"], config: Record<string, unknown> = {}, botName = "jarvis"): Watcher {
  return {
    id: `w-${name}`,
    userId: "u1",
    botName,
    name,
    type,
    config,
    intervalMs: 3600_000,
    enabled: true,
    lastRunAt: null,
    lastSuccessAt: null,
    lastNotifiedIds: [],
    forceNextRun: false,
    createdAt: 0,
    updatedAt: 0,
  };
}

function deps(over: Partial<ModelsOverviewDeps> & {
  bots?: BotConfig[];
  watchers?: Watcher[];
  haiku?: HaikuUsageRow[];
  chat?: ChatModelRow[];
  wikiRegistry?: WikiRegistryEntry[];
}): ModelsOverviewDeps {
  return {
    discoverBots: over.discoverBots ?? (() => over.bots ?? []),
    getWatchers: over.getWatchers ?? (async () => over.watchers ?? []),
    getHaikuUsage: over.getHaikuUsage ?? (async () => over.haiku ?? []),
    getChatModels: over.getChatModels ?? (async () => over.chat ?? []),
    getWikiRegistry: over.getWikiRegistry ?? (() => over.wikiRegistry ?? []),
    getHostname: over.getHostname ?? (() => "test-host"),
  };
}

/** Minimal WikiRegistryEntry factory. */
function wiki(
  name: string,
  source: WikiRegistryEntry["source"] = "bot",
  synthesisBot?: string,
): WikiRegistryEntry {
  return { name, root: `/wikis/${name}`, source, ...(synthesisBot ? { synthesisBot } : {}) };
}

// Isolate env knobs the assembly reads.
const SAVED = { ...process.env };
beforeEach(() => {
  delete process.env.SUMMARIZER_BOT;
  delete process.env.RESEARCH_BOT;
  delete process.env.HAIKU_BACKEND;
  delete process.env.HAIKU_DIRECT_ENABLED;
  delete process.env.CLAUDE_MODEL;
  _resetSnapshotForTests();
});
afterEach(() => {
  // Restore KEY BY KEY. `process.env = {...}` replaces the runtime's magic env
  // object with a plain one, and every later `process.env.X = …` in the PROCESS
  // then writes to an ordinary property that never reaches `setenv` — so the
  // runtime stops seeing it. Harmless while this file was the only one in its
  // chunk; the moment it was registered in the `bun run test` chain it broke a
  // LATER file, `claude-usage-overview.test.ts`, whose `withTz` sets
  // `process.env.TZ` and depends on `Intl` picking it up. That failure names a
  // date arithmetic bug in a file this one does not import.
  for (const key of Object.keys(process.env)) {
    if (!(key in SAVED)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(SAVED)) {
    if (value !== undefined) process.env[key] = value;
  }
  _resetSnapshotForTests();
});

test("bot row: connector + model default origins when unset", async () => {
  const o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  const j = o.bots[0]!;
  expect(j.connector).toEqual({ value: "claude-cli", origin: "default" });
  expect(j.model.value).toBe("sonnet"); // CLAUDE_MODEL default
  expect(j.model.origin).toBe("default");
  // No connector, no haikuBackend, no env ⇒ cli floor, default origin.
  expect(j.haikuBackend.value).toBe("cli");
  expect(j.haikuBackend.origin).toBe("default");
});

test("bot row: config origins when set", async () => {
  const o = await assembleModelsOverview(
    "melosys",
    deps({ bots: [bot("melosys", { connector: "copilot-sdk", model: "claude-sonnet-4-6", thinkingMaxTokens: 16000 })] }),
  );
  const m = o.bots[0]!;
  expect(m.connector).toEqual({ value: "copilot-sdk", origin: "config" });
  expect(m.model).toEqual({ value: "claude-sonnet-4-6", origin: "config" });
  expect(m.thinkingMaxTokens).toBe(16000);
});

test("haikuBackend resolution origins mirror resolveBackendWithReason order", async () => {
  // 1. copilot-sdk connector ⇒ derived
  let o = await assembleModelsOverview("b", deps({ bots: [bot("b", { connector: "copilot-sdk" })] }));
  expect(o.bots[0]!.haikuBackend).toEqual({ value: "copilot", origin: "derived" });

  // 2. explicit per-bot haikuBackend ⇒ config
  o = await assembleModelsOverview("b", deps({ bots: [bot("b", { haikuBackend: "anthropic" })] }));
  expect(o.bots[0]!.haikuBackend).toEqual({ value: "anthropic", origin: "config" });

  // 3. HAIKU_BACKEND env trumps per-bot config ⇒ env
  process.env.HAIKU_BACKEND = "cli";
  o = await assembleModelsOverview("b", deps({ bots: [bot("b", { haikuBackend: "anthropic", connector: "copilot-sdk" })] }));
  expect(o.bots[0]!.haikuBackend).toEqual({ value: "cli", origin: "env" });
  delete process.env.HAIKU_BACKEND;

  // 4. legacy HAIKU_DIRECT_ENABLED ⇒ anthropic / legacy
  process.env.HAIKU_DIRECT_ENABLED = "1";
  o = await assembleModelsOverview("b", deps({ bots: [bot("b")] }));
  expect(o.bots[0]!.haikuBackend).toEqual({ value: "anthropic", origin: "legacy" });
});

test("research bot skips opus (non-opus rule); summarizer takes first discovered", async () => {
  const bots = [bot("capra", { model: "opus" }), bot("jarvis"), bot("melosys", { connector: "copilot-sdk" })];
  const o = await assembleModelsOverview("jarvis", deps({ bots }));
  const summarizer = o.roles.find((r) => r.role.startsWith("Summarizer"))!;
  const research = o.roles.find((r) => r.role.startsWith("Research"))!;
  const digest = o.roles.find((r) => r.role.startsWith("What's-new"))!;

  // Summarizer = first discovered (capra), no env ⇒ default.
  expect(summarizer.bot).toBe("capra");
  expect(summarizer.origin).toBe("default");

  // Research = first NON-opus (jarvis), not capra — a derivation, not a bare default.
  expect(research.bot).toBe("jarvis");
  expect(research.origin).toBe("derived");
  // What's-new digest now routes per-wiki — no single bot, points at Wiki synthesis.
  expect(digest.bot).toBeNull();
  expect(digest.origin).toBe("derived");
  expect(digest.note).toContain("Wiki synthesis");
});

test("summarizer TikTok constraint chip flips red for a non-CLI connector", async () => {
  // First-discovered summarizer is copilot-sdk ⇒ no --add-dir ⇒ constraint violated.
  const o = await assembleModelsOverview("melosys", deps({ bots: [bot("melosys", { connector: "copilot-sdk" })] }));
  const summarizer = o.roles.find((r) => r.role.startsWith("Summarizer"))!;
  expect(summarizer.noteOk).toBe(false);
  expect(summarizer.note).toContain("blocked");

  // A claude-cli summarizer satisfies it.
  const o2 = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  expect(o2.roles.find((r) => r.role.startsWith("Summarizer"))!.noteOk).toBe(true);
});

test("env overrides mark role origin as env", async () => {
  process.env.SUMMARIZER_BOT = "jarvis";
  process.env.RESEARCH_BOT = "jarvis";
  const o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis"), bot("capra", { model: "opus" })] }));
  expect(o.roles.find((r) => r.role.startsWith("Summarizer"))!.origin).toBe("env");
  expect(o.roles.find((r) => r.role.startsWith("Research"))!.origin).toBe("env");
  // The digest row no longer tracks the research bot — it's a static per-wiki pointer.
  expect(o.roles.find((r) => r.role.startsWith("What's-new"))!.origin).toBe("derived");
});

test("DB override marks role origin as override and beats env", async () => {
  process.env.SUMMARIZER_BOT = "jarvis";
  process.env.RESEARCH_BOT = "jarvis";
  _resetSnapshotForTests({ SUMMARIZER_BOT: "capra", RESEARCH_BOT: "capra", HAIKU_BACKEND: "anthropic" });
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis"), bot("capra", { model: "opus" })] }),
  );
  const summarizer = o.roles.find((r) => r.role.startsWith("Summarizer"))!;
  const research = o.roles.find((r) => r.role.startsWith("Research"))!;
  const haiku = o.roles.find((r) => r.role.startsWith("Global Haiku"))!;
  expect(summarizer.bot).toBe("capra");
  expect(summarizer.origin).toBe("override");
  expect(summarizer.overrideKey).toBe("SUMMARIZER_BOT");
  expect(research.bot).toBe("capra");
  expect(research.origin).toBe("override");
  expect(haiku.origin).toBe("override");
  expect(haiku.bot).toBe("anthropic");
  // Per-bot haiku backend column also reflects the override.
  expect(o.bots.find((b) => b.name === "jarvis")!.haikuBackend).toEqual({ value: "anthropic", origin: "override" });
});

test("env var naming a nonexistent bot is NOT labeled env — resolver fallback is surfaced", async () => {
  process.env.SUMMARIZER_BOT = "typo-bot";
  process.env.RESEARCH_BOT = "typo-bot";
  const o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  const summarizer = o.roles.find((r) => r.role.startsWith("Summarizer"))!;
  const research = o.roles.find((r) => r.role.startsWith("Research"))!;
  // The resolvers ignored the env var and fell back to jarvis.
  expect(summarizer.bot).toBe("jarvis");
  expect(summarizer.origin).toBe("default");
  expect(summarizer.noteOk).toBe(false);
  expect(summarizer.note).toContain("matches no bot");
  expect(research.origin).toBe("derived");
  expect(research.noteOk).toBe(false);
  expect(research.note).toContain("matches no bot");
  expect(o.roles.find((r) => r.role.startsWith("What's-new"))!.origin).toBe("derived");
});

test("watcher gate model: per-watcher config.model, else Haiku default", async () => {
  const watchers = [
    watcher("X Highlights", "x", { model: "claude-sonnet-4-6" }),
    watcher("Email", "email", {}),
    watcher("Wiki Linter", "wiki-linter", {}),
    watcher("Wiki Committer", "wiki-committer", {}),
  ];
  const o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")], watchers }));
  const x = o.pipeline.find((p) => p.job.startsWith("Watcher: X Highlights"))!;
  const email = o.pipeline.find((p) => p.job.startsWith("Watcher: Email"))!;
  const linter = o.pipeline.find((p) => p.job.startsWith("Watcher: Wiki Linter"))!;
  const committer = o.pipeline.find((p) => p.job.startsWith("Watcher: Wiki Committer"))!;

  expect(x.model).toEqual({ value: "claude-sonnet-4-6", origin: "config" });
  expect(email.model.origin).toBe("default"); // Haiku default
  expect(email.model.value).toContain("haiku");
  expect(linter.model.value).toBe("—"); // report-only, no AI
  expect(linter.model.origin).toBe("none");
  // The sweeper is a no-AI watcher, not a Haiku CLI job — no model, dedicated note.
  expect(committer.model).toEqual({ value: "—", origin: "none" });
  expect(committer.backend).toBe("none");
  expect(committer.note).toBe("commit sweeper (no AI)");
});

test("consolidation-gardener watcher: bot-connector backend + bot model, not CLI/Haiku", async () => {
  const watchers = [watcher("Consolidation Gardener", "consolidation-gardener", {})];
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis", { connector: "claude-sdk", model: "claude-sonnet-4-6" })], watchers }),
  );
  const cg = o.pipeline.find((p) => p.job.startsWith("Watcher: Consolidation Gardener"))!;
  // It drafts on the bot's OWN connector via executeOneShot — NOT the generic
  // "Claude CLI (Gmail MCP)" / "backend fixed to CLI" / HAIKU_DEFAULT_MODEL trio.
  expect(cg.backend).toBe("claude-sdk (bot connector)");
  expect(cg.model).toEqual({ value: "claude-sonnet-4-6", origin: "config" });
  expect(cg.note).toBe("synthesis draft: bot model");
  expect(cg.matchRecentName).toBe("consolidation-gardener");
});

test("actually-used column maps haiku_usage by source+bot and traces by bot", async () => {
  const haiku: HaikuUsageRow[] = [
    { source: "knowledge-decompose", botName: "jarvis", model: "claude-haiku-4-5-20251001" },
    { source: "memory", botName: "jarvis", model: "claude-haiku-4.5" },
    { source: "watcher-x", botName: "jarvis", model: "claude-sonnet-4-6" },
  ];
  const chat: ChatModelRow[] = [{ botName: "jarvis", model: "claude-sonnet-4-6" }];
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis")], watchers: [watcher("X", "x", {})], haiku, chat }),
  );

  // Bots table: chat + all haiku models aggregated for the bot.
  const j = o.bots[0]!;
  expect(j.usedChatModels).toEqual(["claude-sonnet-4-6"]);
  expect(j.usedHaikuModels).toContain("claude-haiku-4.5");
  expect(j.usedHaikuModels).toContain("claude-sonnet-4-6");

  // Pipeline: decomposer row shows its source's models; memory row shows the copilot id.
  const decomp = o.pipeline.find((p) => p.job.startsWith("research_knowledge"))!;
  expect(decomp.used).toEqual(["claude-haiku-4-5-20251001"]);
  const xw = o.pipeline.find((p) => p.job.startsWith("Watcher: X"))!;
  expect(xw.used).toEqual(["claude-sonnet-4-6"]);

  // Nothing recorded ⇒ empty array (rendered as "—").
  const goals = o.pipeline.find((p) => p.job.startsWith("Goal detector"))!;
  expect(goals.used).toEqual([]);
});

test("embeddings + gardener draft cap rows are present and fixed", async () => {
  const o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis", { model: "claude-sonnet-4-6" })] }));
  const emb = o.pipeline.find((p) => p.job.startsWith("Embeddings"))!;
  expect(emb.model.value).toBe(_internalsForTest().EMBEDDINGS_MODEL);
  expect(emb.model.origin).toBe("fixed");

  const draft = o.pipeline.find((p) => p.job.startsWith("Gardener drafts"))!;
  expect(draft.model.value).toBe("claude-sonnet-4-6"); // bot model
  expect(draft.note).toContain("8,000");
});

test("wiki synthesis: owner-fast → owner, opus owner + standalone → fallback", async () => {
  const bots = [
    bot("capra", { model: "opus", connector: "copilot-sdk" }),
    bot("jarvis", { connector: "claude-sdk" }),
    bot("melosys", { connector: "copilot-sdk" }),
  ];
  const wikiRegistry = [
    wiki("jarvis", "bot"), // fast owner ⇒ owner
    wiki("melosys", "bot"), // fast owner ⇒ owner
    wiki("capra", "bot"), // opus owner ⇒ fallback (research bot)
    wiki("mimir", "extra"), // standalone ⇒ fallback
  ];
  const o = await assembleModelsOverview("jarvis", deps({ bots, wikiRegistry }));
  const rows = Object.fromEntries(o.wikiSynthesis.map((w) => [w.wiki, w]));

  expect(rows.jarvis).toMatchObject({ bot: "jarvis", origin: "owner", connector: "claude-sdk" });
  expect(rows.melosys).toMatchObject({ bot: "melosys", origin: "owner", connector: "copilot-sdk" });
  // Research fallback bot = first non-opus discovered = jarvis.
  expect(rows.capra).toMatchObject({ bot: "jarvis", origin: "fallback" });
  expect(rows.mimir).toMatchObject({ bot: "jarvis", origin: "fallback", source: "extra" });
});

test("wiki synthesis: RESEARCH_BOT override steers the fallback branch", async () => {
  process.env.RESEARCH_BOT = "melosys";
  const bots = [bot("jarvis"), bot("melosys", { connector: "copilot-sdk" })];
  const o = await assembleModelsOverview("jarvis", deps({ bots, wikiRegistry: [wiki("mimir", "extra")] }));
  expect(o.wikiSynthesis[0]).toMatchObject({ wiki: "mimir", bot: "melosys", origin: "fallback" });
});

test("wiki synthesis: explicit pin → pinned chip (beats owner-gate + fallback, no ignoredPin)", async () => {
  const bots = [
    bot("capra", { model: "opus", connector: "copilot-sdk" }),
    bot("jarvis", { connector: "claude-sdk" }),
    bot("melosys", { connector: "copilot-sdk" }),
  ];
  const wikiRegistry = [
    wiki("capra", "bot", "capra"), // opus owner pinned to itself ⇒ pinned (bypasses gate)
    wiki("melosys-kode-wiki", "extra", "melosys"), // standalone pinned ⇒ pinned, not fallback
  ];
  const o = await assembleModelsOverview("jarvis", deps({ bots, wikiRegistry }));
  const rows = Object.fromEntries(o.wikiSynthesis.map((w) => [w.wiki, w]));
  expect(rows.capra).toMatchObject({ bot: "capra", origin: "pinned", connector: "copilot-sdk", model: "opus" });
  expect(rows.capra!.ignoredPin).toBeUndefined();
  expect(rows["melosys-kode-wiki"]).toMatchObject({ bot: "melosys", origin: "pinned", source: "extra" });
});

test("wiki synthesis: pin matching no bot → ignoredPin note + owner/fallback routing", async () => {
  const bots = [bot("jarvis", { connector: "claude-sdk" }), bot("melosys", { connector: "copilot-sdk" })];
  const wikiRegistry = [
    wiki("jarvis", "bot", "ghost"), // bad pin on owner wiki ⇒ falls through to owner
    wiki("mimir", "extra", "ghost"), // bad pin on standalone ⇒ falls through to fallback
  ];
  const o = await assembleModelsOverview("jarvis", deps({ bots, wikiRegistry }));
  const rows = Object.fromEntries(o.wikiSynthesis.map((w) => [w.wiki, w]));
  expect(rows.jarvis).toMatchObject({ bot: "jarvis", origin: "owner", ignoredPin: "ghost" });
  expect(rows.mimir).toMatchObject({ bot: "jarvis", origin: "fallback", ignoredPin: "ghost" });
});

test("mismatch field: substring-tolerant, offending models listed", async () => {
  const { computeModelMismatch } = _internalsForTest();
  // Exact match ⇒ no mismatch.
  expect(computeModelMismatch("claude-sonnet-4-6", ["claude-sonnet-4-6"])).toEqual([]);
  // Bidirectional substring tolerance (id-shape drift): a date-suffixed id whose
  // prefix is the configured short id ⇒ no mismatch (used contains configured).
  expect(computeModelMismatch("claude-sonnet-4-6", ["claude-sonnet-4-6-20250219"])).toEqual([]);
  // …and the reverse (configured contains used).
  expect(computeModelMismatch("claude-haiku-4-5-full", ["claude-haiku-4-5"])).toEqual([]);
  // A genuinely different model ⇒ flagged.
  expect(computeModelMismatch("claude-sonnet-5", ["claude-opus-4", "claude-sonnet-5"])).toEqual(["claude-opus-4"]);
});

test("bot row carries mismatch + mismatchModels from the pure predicate", async () => {
  const chat: ChatModelRow[] = [
    { botName: "jarvis", model: "claude-sonnet-5" }, // matches configured
    { botName: "jarvis", model: "claude-opus-4" }, // diverges
  ];
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis", { model: "claude-sonnet-5" })], chat }),
  );
  const j = o.bots[0]!;
  expect(j.mismatch).toBe(true);
  expect(j.mismatchModels).toEqual(["claude-opus-4"]);

  // A bot whose only used model matches ⇒ no mismatch.
  const o2 = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis", { model: "claude-sonnet-5" })], chat: [{ botName: "jarvis", model: "claude-sonnet-5" }] }),
  );
  expect(o2.bots[0]!.mismatch).toBe(false);
  expect(o2.bots[0]!.mismatchModels).toEqual([]);
});

test("why-chain: exactly one winning row, mirrors resolveBackendWithReason", async () => {
  // 1. Plain claude-cli bot ⇒ floor folds into the connector row.
  let o = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  let chain = o.bots[0]!.chain;
  expect(chain.filter((r) => r.wins)).toHaveLength(1);
  let winner = chain.find((r) => r.wins)!;
  expect(winner.source).toBe("connector");
  expect(winner.value).toBe("cli");
  // Legacy row absent when the flag is unset.
  expect(chain.some((r) => r.source === "legacy")).toBe(false);

  // 2. copilot-sdk bot ⇒ connector row wins with copilot.
  o = await assembleModelsOverview("b", deps({ bots: [bot("b", { connector: "copilot-sdk" })] }));
  winner = o.bots[0]!.chain.find((r) => r.wins)!;
  expect(winner.source).toBe("connector");
  expect(winner.value).toBe("copilot");

  // 3. per-bot config wins ⇒ config row.
  o = await assembleModelsOverview("b", deps({ bots: [bot("b", { haikuBackend: "anthropic" })] }));
  winner = o.bots[0]!.chain.find((r) => r.wins)!;
  expect(winner.source).toBe("config");
  expect(winner.value).toBe("anthropic");

  // 4. env wins + legacy row rendered when the flag is set.
  process.env.HAIKU_BACKEND = "cli";
  process.env.HAIKU_DIRECT_ENABLED = "1";
  o = await assembleModelsOverview("b", deps({ bots: [bot("b", { connector: "copilot-sdk" })] }));
  chain = o.bots[0]!.chain;
  expect(chain.find((r) => r.wins)!.source).toBe("env");
  expect(chain.some((r) => r.source === "legacy")).toBe(true);
});

test("degraded sources are collected, never thrown", async () => {
  const o = await assembleModelsOverview(
    "jarvis",
    deps({
      bots: [bot("jarvis")],
      getWatchers: async () => { throw new Error("db down"); },
      getHaikuUsage: async () => { throw new Error("no usage"); },
    }),
  );
  expect(o.errors).toBeDefined();
  expect(o.errors!.join(" ")).toContain("db down");
  expect(o.errors!.join(" ")).toContain("no usage");
  // Still renders the bot row.
  expect(o.bots).toHaveLength(1);
});

// ---------------------------------------------------------------------------
// Machine card — "which instance am I looking at?"
//
// The card is the ONLY surface where the env-only profile difference between the
// laptop and the Mac mini is readable, so every row on it has to be true. Each
// test below pins a way it was previously able to lie.
// ---------------------------------------------------------------------------

test("machine: the readonly row reflects what the SEAMS enforce, not just the env", async () => {
  // The card read `wikiReadonlyFromEnv()` while every write seam reads
  // `isWikiReadonly()` — so a test override (and any future hot toggle) made the
  // card state the opposite of what the instance actually does.
  __setWikiReadonlyForTest(true);
  try {
    const out = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
    expect(out.machine.wikiReadonly).toBe(true);
    expect(out.machine.wikiWriteOwner).toBe(false);
  } finally {
    __setWikiReadonlyForTest();
  }
  const back = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  expect(back.machine.wikiReadonly).toBe(false);
  expect(back.machine.wikiWriteOwner).toBe(true);
});

test("machine: modelRoots / readonlyRootsClosed split the matched read-only roots by the reader's predicate on the served root", async () => {
  __setReadonlyWikiRootsForTest(["/w/fag", "/w/memory"]);
  __setModelWikiRootsForTest(["/w/fag", "/w/not-readonly"]);
  try {
    const registry = [{ name: "fag", root: "/w/fag", source: "extra" as const }, { name: "memory", root: "/w/memory", source: "extra" as const }];
    const out = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")], wikiRegistry: registry }));
    expect(out.machine.readonlyRoots).toEqual(["/w/fag", "/w/memory"]);
    expect(out.machine.modelRoots).toEqual(["/w/fag"]);
    expect(out.machine.readonlyRootsClosed).toEqual(["/w/memory"]);
    expect(out.machine.modelRootsRefused.map((r) => r.root)).toEqual(["/w/not-readonly"]);
    expect(out.machine.modelRootsUnmatched).toEqual([]);
  } finally {
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
  }
  const back = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")] }));
  expect(back.machine.modelRoots).toEqual([]);
  expect(back.machine.modelRootsRefused).toEqual([]);
});

test("machine: a wiki served through a symlink is not model-allowed, and a model entry serving no wiki is unmatched", async () => {
  const base = await testTempDir(path.join(tmpdir(), "models-model-roots-"));
  try {
    const real = path.join(base, "real");
    const link = path.join(base, "link");
    await mkdir(real);
    await symlink(real, link);
    const ghost = path.join(base, "ghost");
    __setReadonlyWikiRootsForTest([real, ghost]);
    __setModelWikiRootsForTest([real, ghost]);
    // WIKI_EXTRA spells the root through the symlink: read-only (realpath-aware),
    // but the bot's tool, and so the reader, does not treat it as model-allowed.
    const out = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")], wikiRegistry: [{ name: "fag", root: link, source: "extra" }] }));
    expect(out.machine.modelRoots).toEqual([]);
    expect(out.machine.readonlyRootsClosed).toEqual([real]);
    expect(out.machine.modelRootsUnmatched).toEqual([real, ghost]);
  } finally {
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
    await rm(base, { recursive: true, force: true });
  }
});

test("machine: a root served both through its real path and a symlink is on both rows", async () => {
  const base = await testTempDir(path.join(tmpdir(), "models-model-both-"));
  try {
    const real = path.join(base, "real");
    const link = path.join(base, "link");
    await mkdir(real);
    await symlink(real, link);
    __setReadonlyWikiRootsForTest([real]);
    __setModelWikiRootsForTest([real]);
    const registry = [{ name: "fag", root: real, source: "extra" as const }, { name: "fag-link", root: link, source: "extra" as const }];
    const out = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")], wikiRegistry: registry }));
    expect(out.machine.modelRoots).toEqual([real]);
    expect(out.machine.readonlyRootsClosed).toEqual([real]);
  } finally {
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
    await rm(base, { recursive: true, force: true });
  }
});

test("machine: an unknown registry splits the read-only roots by the accepted WIKI_MODEL_ROOTS entries", async () => {
  __setReadonlyWikiRootsForTest(["/w/fag", "/w/memory"]);
  __setModelWikiRootsForTest(["/w/fag"]);
  try {
    const out = await assembleModelsOverview(
      "jarvis",
      deps({
        bots: [bot("jarvis")],
        getWikiRegistry: () => {
          throw new Error("WIKI_EXTRA is malformed");
        },
      }),
    );
    expect(out.machine.wikisKnown).toBe(false);
    expect(out.machine.modelRoots).toEqual(["/w/fag"]);
    expect(out.machine.readonlyRootsClosed).toEqual(["/w/memory"]);
    expect(out.machine.modelRootsUnmatched).toEqual([]);
  } finally {
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
  }
});

test("machine: a failed wiki registry renders as UNKNOWN, never as `none`", async () => {
  // `wikiRegistry` starts as `[]` and the catch only pushes to errors[], so a
  // registry that THREW rendered identically to an install with no wikis — the
  // reading that makes a readonly instance look harmless.
  const out = await assembleModelsOverview(
    "jarvis",
    deps({
      bots: [bot("jarvis")],
      getWikiRegistry: () => {
        throw new Error("WIKI_EXTRA is malformed");
      },
    }),
  );
  expect(out.machine.wikisKnown).toBe(false);
  expect(out.machine.wikis).toEqual([]);
  expect(out.errors?.some((e) => e.startsWith("wiki_registry:"))).toBe(true);
});

test("machine: a healthy registry is marked known", async () => {
  const out = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis")], wikiRegistry: [wiki("mimir", "extra")] }),
  );
  expect(out.machine.wikisKnown).toBe(true);
  expect(out.machine.wikis).toEqual([{ name: "mimir", source: "extra" }]);
});

test("machine: the wikis payload carries no on-disk root", async () => {
  // `root` was published on a reader-facing API and rendered nowhere — an
  // absolute filesystem path for free. (`listConnectorOptions`' `base_url` rule.)
  const out = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis")], wikiRegistry: [wiki("mimir", "extra")] }),
  );
  expect(JSON.stringify(out.machine)).not.toContain("/wikis/mimir");
  expect(Object.keys(out.machine.wikis[0]!).sort()).toEqual(["name", "source"]);
});

test("machine: bots distinguish DISCOVERED from actually polling", async () => {
  // `discoverAllBots` returns every bot folder; the process only starts the ones
  // with platform tokens ("Skipping bot X — no platform tokens"). On the mini
  // that is ALL of them, so a bare name list claimed bots that poll nothing.
  const out = await assembleModelsOverview(
    "jarvis",
    deps({
      bots: [
        bot("jarvis", { telegramBotToken: "t" }),
        bot("slackonly", { slackBotToken: "b", slackAppToken: "a" }),
        bot("halfslack", { slackBotToken: "b" }), // needs BOTH Slack tokens
        bot("tokenless"),
      ],
    }),
  );
  expect(out.machine.bots).toEqual([
    { name: "jarvis", polling: true },
    { name: "slackonly", polling: true },
    { name: "halfslack", polling: false },
    { name: "tokenless", polling: false },
  ]);
});

// ---------------------------------------------------------------------------
// Vertex — the Machine card's credential block
// ---------------------------------------------------------------------------

import { resolveVertexConfig, type VertexConfig } from "../config.ts";

/** `vertexInfo` reads `process.env`, so each case owns the six names outright.
 *  `src/test/preload.ts` already deletes them before any suite runs; this
 *  save/restore is what keeps ONE case from leaking into the next. */
function withVertexEnv<T>(env: Record<string, string>, fn: () => T): T {
  const names = [
    "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_VERTEX_PROJECT_ID", "ANTHROPIC_VERTEX_BASE_URL",
    "CLOUD_ML_REGION", "VERTEX_PROJECT_ID", "VERTEX_REGION", "VERTEX_REGION_CLAUDE_4_5_SONNET",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const n of names) { saved[n] = process.env[n]; delete process.env[n]; }
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  try {
    return fn();
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n]!;
    }
  }
}

test("vertexInfo: nothing configured ⇒ null, so the card omits the block", () => {
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({}, () => {
    const errors: string[] = [];
    expect(vertexInfo(errors)).toBeNull();
    expect(errors).toEqual([]);
  });
});

test("vertexInfo: a DECLARED but not enabled Vertex still renders — that is the state worth showing", () => {
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({ VERTEX_PROJECT_ID: "p-1", VERTEX_REGION: "europe-north1" }, () => {
    const info = vertexInfo([]);
    expect(info).not.toBeNull();
    expect(info!.enabled).toBe(false);
    expect(info!.projectId).toBe("p-1");
    expect(info!.projectIdSource).toBe("VERTEX_PROJECT_ID");
  });
});

test("vertexInfo: an ENABLED instance reports the SDK's names as the source", () => {
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({
    CLAUDE_CODE_USE_VERTEX: "1",
    ANTHROPIC_VERTEX_PROJECT_ID: "sdk-name",
    CLOUD_ML_REGION: "europe-west1",
  }, () => {
    const info = vertexInfo([])!;
    expect(info.enabled).toBe(true);
    expect(info.projectId).toBe("sdk-name");
    expect(info.projectIdSource).toBe("ANTHROPIC_VERTEX_PROJECT_ID");
    expect(info.regionSource).toBe("CLOUD_ML_REGION");
    expect(info.perModelRegions).toEqual([]);
  });
});

test("vertexInfo: a per-model region override is CARRIED to the card", () => {
  // The card said `europe-north1` while every Sonnet 4.5 turn went elsewhere,
  // because this override beats CLOUD_ML_REGION in the SDK and nothing rendered
  // it. A non-global one is legal, so the row is the only signal there is.
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({
    CLAUDE_CODE_USE_VERTEX: "1",
    ANTHROPIC_VERTEX_PROJECT_ID: "p",
    CLOUD_ML_REGION: "europe-north1",
    VERTEX_REGION_CLAUDE_4_5_SONNET: "europe-west1",
  }, () => {
    const info = vertexInfo([])!;
    expect(info.region).toBe("europe-north1");
    expect(info.perModelRegions).toEqual([
      { name: "VERTEX_REGION_CLAUDE_4_5_SONNET", region: "europe-west1" },
    ]);
  });
});

test("vertexInfo: a refusing config DEGRADES the card instead of 5xx-ing the page", () => {
  // Unreachable on a booted instance — `loadConfig` refused at boot — but the
  // page is the one surface that must still render when the config is wrong.
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({ VERTEX_REGION: "global" }, () => {
    expect(() => resolveVertexConfig()).toThrow();
    const errors: string[] = [];
    expect(vertexInfo(errors)).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/vertex config: .*is refused/);
  });
});

test("vertexInfo: a PER-MODEL override ALONE still renders the block", () => {
  // The gate's `perModelRegions` clause has no other coverage: every case above
  // sets a project or a region too, which short-circuits the boolean before it
  // is reached — so deleting that clause left the suite green while re-hiding
  // the whole /models Vertex block for the one instance the row exists for.
  // This is the case with no region line for the override to contradict, which
  // is precisely when reporting it matters.
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({ VERTEX_REGION_CLAUDE_4_5_SONNET: "europe-west1" }, () => {
    const info = vertexInfo([]);
    expect(info).not.toBeNull();
    expect(info!.enabled).toBe(false);
    expect(info!.projectId).toBeNull();
    expect(info!.region).toBeNull();
    expect(info!.perModelRegions).toEqual([
      { name: "VERTEX_REGION_CLAUDE_4_5_SONNET", region: "europe-west1" },
    ]);
  });
});

test("vertexNoteKind: the four cases the card's sentence must tell apart", () => {
  // The rule lives here BECAUSE the view cannot be tested — `models-page.ts`
  // embeds its client JS in a template literal, so collapsing the note back to
  // one sentence failed no test at all. These are the shapes that reach it.
  const { vertexNoteKind } = _internalsForTest();
  // Not `as const`: `perModelRegions: []` would widen to `readonly []`, which
  // is not assignable to the mutable array on `VertexConfig`.
  const base: VertexConfig = {
    enabled: false, projectId: null, projectIdSource: null,
    region: null, regionSource: null, baseUrl: null, perModelRegions: [],
  };

  expect(vertexNoteKind({ ...base, enabled: true })).toBe("adc");
  expect(vertexNoteKind({ ...base, projectId: "p", region: "europe-north1" })).toBe("declared");
  // A base URL counts as the region half — a multi-region endpoint has no name.
  expect(vertexNoteKind({ ...base, projectId: "p", baseUrl: "https://x" })).toBe("declared");
  // ⚠️ The cases the old single sentence lied about: it claimed BOTH were set.
  expect(vertexNoteKind({ ...base, projectId: "p" })).toBe("partial");
  expect(vertexNoteKind({ ...base, region: "europe-north1" })).toBe("partial");
  expect(vertexNoteKind({ ...base, baseUrl: "https://x" })).toBe("partial");
  expect(vertexNoteKind({
    ...base, perModelRegions: [{ name: "VERTEX_REGION_CLAUDE_4_5_SONNET", region: "europe-west1" }],
  })).toBe("per-model-only");
});

test("vertexInfo carries the note kind onto the card payload", () => {
  const { vertexInfo } = _internalsForTest();
  withVertexEnv({ VERTEX_PROJECT_ID: "p-1" }, () => {
    // Project only, Vertex off — legal (the completeness refusals are gated on
    // `enabled`), and the exact shape that used to render a false sentence.
    expect(vertexInfo([])!.note).toBe("partial");
  });
});

test("VERTEX_NOTE_TEXT: every kind has a sentence, and none claims more than its kind knows", () => {
  // ⚠️ The prose used to live in the view, where rewriting a sentence to
  // something plainly false failed NO test — a template literal is covered only
  // by "does it parse". These assertions are what that guard could not give.
  const { VERTEX_NOTE_TEXT, vertexNoteKind } = _internalsForTest();
  const kinds = ["adc", "declared", "partial", "per-model-only"] as const;
  for (const k of kinds) expect(VERTEX_NOTE_TEXT[k].length).toBeGreaterThan(20);

  // ⚠️ EXACT strings, deliberately. Two weaker shapes have already failed here:
  // substring greps passed two plainly-false rewrites, and the vocabulary
  // denylist that replaced them passed a third ("no further configuration is
  // required") while REJECTING true sentences that happened to contain the word
  // "already". These are four short operator-facing claims about a deployment;
  // a change to any of them should have to be a deliberate edit of this test,
  // which is exactly what a change-detector gives.
  expect(VERTEX_NOTE_TEXT).toEqual({
    adc: "CLAUDE_CODE_USE_VERTEX — the claude-sdk connector authenticates with ADC, no ANTHROPIC_API_KEY needed",
    declared: "a project and a region or base URL are set but CLAUDE_CODE_USE_VERTEX is not — the SDK still uses an Anthropic credential",
    partial: "partly configured and CLAUDE_CODE_USE_VERTEX is not set — switching it on needs ANTHROPIC_VERTEX_PROJECT_ID and CLOUD_ML_REGION; a base URL does not substitute for the region",
    "per-model-only": "only a per-model region override is set — no project, no region, and CLAUDE_CODE_USE_VERTEX is not on",
  });

  // `declared` is reachable with a base URL and NO region name (the EU
  // multi-region shape), so a flat "region is set" contradicts the target row
  // rendered directly below it.
  const base: VertexConfig = {
    enabled: false, projectId: "p", projectIdSource: "VERTEX_PROJECT_ID",
    region: null, regionSource: null, baseUrl: "https://aiplatform.eu.rep.googleapis.com",
    perModelRegions: [],
  };
  expect(vertexNoteKind(base)).toBe("declared");
  expect(VERTEX_NOTE_TEXT.declared).toContain("base URL");

  // The two claims the exact strings above encode, spelled out so a future edit
  // reads WHY the wording is what it is rather than only that it changed.
  // `partial` must not promise the target row shows the gap (false for two of
  // its three shapes), and it must name the SDK's own variables, since a base
  // URL does not satisfy the region requirement `resolveVertexConfig` enforces.
  expect(VERTEX_NOTE_TEXT.partial).not.toMatch(/target row/i);
  expect(VERTEX_NOTE_TEXT.partial).toContain("CLOUD_ML_REGION");
  expect(VERTEX_NOTE_TEXT.partial).toContain("does not substitute");

  // Only `adc` may claim Vertex is on; the other three must say it is not.
  expect(VERTEX_NOTE_TEXT.adc).toContain("CLAUDE_CODE_USE_VERTEX —");
  for (const k of ["declared", "partial", "per-model-only"] as const) {
    expect(VERTEX_NOTE_TEXT[k]).toMatch(/CLAUDE_CODE_USE_VERTEX is not/);
  }
});

test("youtube-discovery watcher: the Haiku router label names the watcher bot's backend (fix round 1 batch 6)", async () => {
  const watchers = [watcher("YouTube Discovery", "youtube-discovery", {})];
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis", { connector: "claude-sdk", haikuBackend: "anthropic" })], watchers }),
  );
  const yd = o.pipeline.find((p) => p.job.startsWith("Watcher: YouTube Discovery"))!;
  expect(yd.backend).toBe("Haiku router (anthropic)");
  expect(yd.matchRecentName).toBe("youtube-discovery");
});

test("youtube-discovery watcher on another bot: the label is that bot's backend, not the selected bot's (fix round 2 batch 6)", async () => {
  const watchers = [watcher("YouTube Discovery", "youtube-discovery", {}, "other")];
  const o = await assembleModelsOverview(
    "jarvis",
    deps({ bots: [bot("jarvis", { connector: "copilot-sdk" }), bot("other", { connector: "claude-sdk", haikuBackend: "anthropic" })], watchers }),
  );
  const yd = o.pipeline.find((p) => p.job.startsWith("Watcher: YouTube Discovery"))!;
  expect(yd.backend).toBe("Haiku router (anthropic)");
});
