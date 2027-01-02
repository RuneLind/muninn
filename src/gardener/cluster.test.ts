import { test, expect, describe } from "bun:test";
import {
  parseClusters,
  filterClusters,
  gateResolvedClusters,
  partitionReservedTargets,
  excerptOf,
  buildClusterPrompt,
  summarizeClusterDrops,
  type ClusterDropEntry,
  type ResolvedCluster,
} from "./cluster.ts";
import type { Cluster, HarvestedDoc, ResolvedTarget } from "./types.ts";

function doc(key: string): HarvestedDoc {
  return { key, collection: "c", id: key, url: "", title: key, text: "body" };
}

describe("parseClusters", () => {
  test("parses valid clusters, dropping malformed", () => {
    const raw = JSON.stringify([
      { topicKey: "ctx-compaction", kind: "concept", domain: "ai", label: "Context Compaction", docIds: ["c/1", "c/2"], rationale: "why" },
      { topicKey: "", kind: "concept", domain: "ai", label: "no key", docIds: [] }, // dropped (no key)
      { topicKey: "bad-kind", kind: "widget", domain: "ai", label: "x", docIds: [] }, // dropped (kind)
      { topicKey: "bad-domain", kind: "concept", domain: "space", label: "x", docIds: [] }, // dropped (domain)
    ]);
    const clusters = parseClusters(raw)!;
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.topicKey).toBe("ctx-compaction");
    expect(clusters[0]!.docIds).toEqual(["c/1", "c/2"]);
  });

  test("an empty list is an answer: nothing to propose", () => {
    expect(parseClusters("[]")).toEqual([]);
  });

  test("null when the answer could not be read", () => {
    const entry = '{"topicKey":"a","kind":"concept","domain":"ai","label":"A","docIds":["c/1","c/2"]}';
    for (const raw of [
      "", // thinking took the whole answer
      "not json",
      `[${entry},{"topicKey":"b","kind":"conc`, // cut in the second entry
      '[{"topicKey":"a","kind":"concept","domain":"ai","label":"A","docIds":["c/1","c/', // cut in the first
      entry, // one object, no list
      '[{"name":"A","documents":["c/1"]}]', // other field names
    ]) {
      expect({ raw, clusters: parseClusters(raw) }).toEqual({ raw, clusters: null });
    }
  });
});

describe("filterClusters", () => {
  const base: Cluster = {
    topicKey: "t", kind: "concept", domain: "ai", label: "T", docIds: ["c/1", "c/2", "c/3"],
  };
  const validDocKeys = new Set(["c/1", "c/2", "c/3", "c/4"]);
  const opts = {
    validDocKeys,
    skipTopicKeys: new Set<string>(),
  };

  test("strips unknown docIds; the cluster survives (size is judged post-resolve)", () => {
    const c = { ...base, docIds: ["c/1", "c/2", "hallucinated"] };
    const { kept } = filterClusters([c], opts);
    expect(kept).toHaveLength(1); // NOT size-dropped here — 2 valid docs remain
    expect(kept[0]!.docIds).toEqual(["c/1", "c/2"]); // hallucinated id stripped
  });

  test("skips clusters whose topicKey is in skipTopicKeys (rejected or live)", () => {
    const { kept } = filterClusters([base], { ...opts, skipTopicKeys: new Set(["t"]) });
    expect(kept).toHaveLength(0);
  });

  test("dedupes repeated topicKeys within the run (first wins)", () => {
    const dup = { ...base, docIds: ["c/1", "c/2", "c/3", "c/4"] }; // larger, but second
    const { kept } = filterClusters([base, dup], opts);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.docIds).toEqual(base.docIds); // the FIRST occurrence survived
  });
});

describe("gateResolvedClusters (post-resolve: CREATE-only size floor + shared cap)", () => {
  const cluster = (topicKey: string, docIds: string[], kind: "concept" | "entity" = "concept"): Cluster => ({
    topicKey,
    kind,
    domain: "ai",
    label: topicKey,
    docIds,
  });
  const rc = (
    topicKey: string,
    docIds: string[],
    mode: "create" | "update",
  ): ResolvedCluster => {
    const target: ResolvedTarget =
      mode === "update"
        ? { mode: "update", targetPath: `concepts/${topicKey}.md`, existingRelPath: `concepts/${topicKey}.md` }
        : { mode: "create", targetPath: `concepts/${topicKey}.md` };
    return { cluster: cluster(topicKey, docIds), target };
  };
  const only = (dropped: ClusterDropEntry[], topicKey: string) =>
    dropped.find((d) => d.topicKey === topicKey)!;
  const opts = { minClusterSize: 3, maxProposalsPerRun: 3 };

  test("size: a CREATE cluster below minClusterSize is dropped", () => {
    const { kept, dropped } = gateResolvedClusters([rc("small", ["c/1", "c/2"], "create")], opts);
    expect(kept).toHaveLength(0);
    const entry = only(dropped, "small");
    expect(entry.reason).toBe("size");
    expect(entry.size).toBe(2);
    expect(entry.stripped).toBeUndefined(); // strip happened at the filter, not here
  });

  test("cap reservation: a 1-doc update survives a FULL cap that a larger create fills", () => {
    // max=1: largest-first alone would keep only the big create and evict the update.
    const { kept, dropped } = gateResolvedClusters(
      [rc("big", ["c/1", "c/2", "c/3", "c/4", "c/5"], "create"), rc("upd", ["c/1"], "update")],
      { ...opts, maxProposalsPerRun: 1 },
    );
    expect(kept.map((r) => r.cluster.topicKey)).toEqual(["upd"]); // reserved slot wins
    expect(only(dropped, "big").reason).toBe("cap");
  });
});

describe("partitionReservedTargets (resolve-time reserved-basename rejection)", () => {
  const cluster = (topicKey: string, kind: "concept" | "entity" = "entity"): Cluster => ({
    topicKey,
    kind,
    domain: "ai",
    label: topicKey,
    docIds: ["c/1"],
  });
  const rc = (topicKey: string, targetPath: string): ResolvedCluster => ({
    cluster: cluster(topicKey),
    target: { mode: "update", targetPath, existingRelPath: targetPath },
  });

  test("an entities/Claude.md update target is dropped as reserved-path", () => {
    const { kept, dropped } = partitionReservedTargets([rc("claude", "entities/Claude.md")]);
    expect(kept).toHaveLength(0);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]!.reason).toBe("reserved-path");
    expect(dropped[0]!.topicKey).toBe("claude");
    expect(dropped[0]!.size).toBe(1);
  });

  test("case-insensitive: entities/claude.mdx and a nested index.md are both reserved", () => {
    const { kept, dropped } = partitionReservedTargets([
      rc("claude-lc", "entities/claude.mdx"),
      rc("idx", "concepts/foo/index.md"),
    ]);
    expect(kept).toHaveLength(0);
    expect(dropped.map((d) => d.reason)).toEqual(["reserved-path", "reserved-path"]);
  });
});

describe("excerptOf", () => {
  test("strips frontmatter and headings", () => {
    const text = "---\ntype: concept\n---\n# Heading\n\nThe actual body sentence.";
    expect(excerptOf(text)).toBe("The actual body sentence.");
  });
});

describe("buildClusterPrompt", () => {
  test("includes doc ids and untrusted delimiter, plus rejected hint", () => {
    const prompt = buildClusterPrompt([doc("c/1")], { rejectedLabels: ["old-topic"] });
    expect(prompt).toContain("ID: c/1");
    expect(prompt).toContain("UNTRUSTED source material");
    expect(prompt).toContain("old-topic");
  });
});
