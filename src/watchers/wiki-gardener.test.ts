import { test, expect, describe } from "bun:test";
import {
  buildGardenerSeams,
  stampDraftClaudeSpan,
  buildWeeklyGardenerRun,
  weeklyConsumedWithDismissed,
} from "./wiki-gardener.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";
import type { Tracer } from "../tracing/index.ts";
import type { ClusterDropEntry, ClusterDropTally } from "../gardener/cluster.ts";
import { harvestDocs } from "../gardener/harvest.ts";

const CONFIG = {} as Config;

function ctx(wikiCollections?: string[], tracer?: Tracer) {
  const botConfig = {
    name: "jarvis",
    connector: "claude-cli",
    wikiDir: "/tmp/wiki",
    wikiCollections,
  } as unknown as BotConfig;
  return { botConfig, config: CONFIG, apiUrl: "http://localhost:8321", wikiDir: "/tmp/wiki", tracer };
}

describe("buildGardenerSeams — searchRelated threading (silent no-op regression)", () => {

  test("omits searchRelated when wikiCollections is unset", () => {
    const seams = buildGardenerSeams(ctx(undefined));
    expect(seams.searchRelated).toBeUndefined();
  });

  test("omits searchRelated when wikiCollections is empty / all-blank", () => {
    expect(buildGardenerSeams(ctx([])).searchRelated).toBeUndefined();
    expect(buildGardenerSeams(ctx(["", "  "])).searchRelated).toBeUndefined();
  });
});

describe("buildGardenerSeams.callDraft — thinking controls", () => {

  test("drafts with no tools: the summaries ride in the prompt", async () => {
    const surfaces: unknown[] = [];
    const seams = buildGardenerSeams({
      ...ctx(["wiki"]),
      oneShot: (async (_p: string, _c: Config, _b: BotConfig, opts: { toolSurface: unknown }) => {
        surfaces.push(opts.toolSurface);
        return { result: "draft", model: "m", inputTokens: 0, outputTokens: 0, numTurns: 1 };
      }) as never,
    });
    await seams.callDraft("prompt", 1_000);
    expect(surfaces).toEqual(["none"]);
  });
});

describe("buildGardenerSeams — room for the two list answers", () => {
  test("both calls raise the answer's limit and the time it takes to write that much", async () => {
    const asked: Record<string, unknown>[] = [];
    const seams = buildGardenerSeams({
      ...ctx(),
      haiku: (async (_p: string, { source, maxTokens, timeoutMs }: Record<string, unknown>) => {
        asked.push({ source, maxTokens, timeoutMs });
        return { result: "[]", model: "m", inputTokens: 0, outputTokens: 0 };
      }) as never,
    });
    await seams.callCluster("p");
    await seams.callDocPageMap("p");
    expect(asked).toEqual([
      { source: "wiki_gardener_cluster", maxTokens: 32_000, timeoutMs: 180_000 },
      { source: "wiki_gardener_map", maxTokens: 32_000, timeoutMs: 180_000 },
    ]);
  });
});

describe("buildWeeklyGardenerRun", () => {
  const dropped = [{ topicKey: "tides", reason: "cap", size: 3 }] as ClusterDropEntry[];
  const tally = { clusters_dropped: 1, clusters_dropped_cap: 1 } as ClusterDropTally;

  test("keeps what could not be read, and leaves the field out of an ordinary run", () => {
    const run = buildWeeklyGardenerRun(tally, 2, dropped, ["new topics"], 42);
    expect(run).toEqual({
      finishedAt: 42, clustersFound: 3, kept: 2, dropped: 1, dropTally: tally,
      evictedTopics: [{ topicKey: "tides", reason: "cap", size: 3 }], unread: ["new topics"],
    });
    expect(buildWeeklyGardenerRun(tally, 2, dropped, [], 42)).not.toHaveProperty("unread");
  });
});

describe("buildGardenerSeams.fetchDoc — the weekly harvest's body", () => {
  test("a fenced summary is harvested with its fence and without the transcript appendix", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).searchParams.has("raw")
          ? new Response("---\ntitle: Routing\n---\n\n# Routing\n\n```yaml\nplanning: opus-5\n```\n\n## Transcript\n\nspoken words", {
              headers: { "content-type": "text/markdown; charset=utf-8" },
            })
          : Response.json({ text: "# Routing\n\n## Transcript\n\nspoken words", metadata: { url: "https://youtu.be/r" } }),
    });
    try {
      const seams = buildGardenerSeams({ ...ctx(["wiki"]), apiUrl: `http://127.0.0.1:${server.port}` });
      const docs = await harvestDocs(
        ["youtube-summaries"],
        { listDocs: async () => [{ id: "ai/Routing.md" }], fetchDoc: seams.fetchDoc },
        { lookbackDays: 14, consumed: new Set(), now: Date.now() },
      );
      expect(docs).toHaveLength(1);
      expect(docs[0]!.text).toContain("```yaml\nplanning: opus-5\n```");
      expect(docs[0]!.text).not.toContain("spoken words");
    } finally {
      server.stop(true);
    }
  });
});

/**
 * The weekly path's prune seam (PR 2). `consumedDocIds` is the ONLY exclusion the
 * weekly run has, so the dismissed set has to ride in there — otherwise a doc
 * dismissed today gets clustered by the very next weekly run.
 */
describe("weeklyConsumedWithDismissed — the weekly harvest exclusion (PR 2)", () => {
  const consumed = (): Promise<Set<string>> =>
    Promise.resolve(new Set(["youtube-summaries/applied.md"]));

  test("unions the dismissed keys into the consumed set", async () => {
    const set = await weeklyConsumedWithDismissed("jarvis", consumed, async () => [
      "youtube-summaries/junk.md",
      "x-articles/hype.md",
    ]);
    expect([...set].sort()).toEqual([
      "x-articles/hype.md",
      "youtube-summaries/applied.md",
      "youtube-summaries/junk.md",
    ]);
  });

  test("an absent / malformed / erroring snapshot degrades to the plain consumed set", async () => {
    for (const load of [
      async () => null,
      async () => ({ nope: true }),
      async () => ["ok/key.md", 42, ""],
      async () => {
        throw new Error("db down");
      },
    ]) {
      const set = await weeklyConsumedWithDismissed("jarvis", consumed, load as () => Promise<unknown>);
      expect(set.has("youtube-summaries/applied.md")).toBe(true);
      // Only well-formed string keys are ever added.
      expect([...set].every((k) => typeof k === "string" && k.length > 0)).toBe(true);
    }
  });
});
