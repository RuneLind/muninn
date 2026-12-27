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

test("only the email watcher is said to run on Gmail tools", async () => {
  const watchers = [watcher("Mail", "email"), watcher("Feed", "x"), watcher("Docs", "anthropic")];
  const { pipeline } = await assembleModelsOverview("jarvis", deps({ bots: [bot("jarvis")], watchers }));
  const backend = (name: string) => pipeline.find((r) => r.matchName === name)!.backend;
  expect([backend("Mail"), backend("Feed"), backend("Docs")]).toEqual(["Claude CLI (Gmail MCP)", "Claude CLI", "Claude CLI"]);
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
