import { test, expect, describe } from "bun:test";
import {
  buildSimilarQuery,
  buildSimilarSearchPath,
  firstBodyParagraph,
  resolveSimilarHits,
  stripComponentTags,
  type SimilarSearchHit,
} from "./similar.ts";
import type { WikiIndex, WikiPageMeta } from "./store.ts";

function meta(over: Partial<WikiPageMeta>): WikiPageMeta {
  return {
    name: "page",
    title: "Page",
    type: "concept",
    domain: "ai",
    tags: [],
    aliases: [],
    relPath: "page.md",
    ...over,
  };
}

/** Minimal fake index: resolve by name (lowercased), resolveRelPath by relPath. */
function fakeIndex(pages: WikiPageMeta[]): WikiIndex {
  const byName = new Map(pages.map((p) => [p.name.toLowerCase(), p]));
  const byRel = new Map(pages.map((p) => [p.relPath.toLowerCase(), p]));
  return {
    pages,
    outgoing: new Map(),
    backlinks: new Map(),
    resolve: (t: string) => byName.get(t.toLowerCase()),
    resolveRelPath: (rp: string) => byRel.get(rp.toLowerCase()),
    scannedAt: 0,
    root: "/tmp/fake",
  };
}

describe("firstBodyParagraph", () => {
  test("skips frontmatter and leading heading, returns first real paragraph", () => {
    const md = "---\ntype: concept\n---\n\n# Title\n\nThe first real paragraph.\n\nSecond.";
    expect(firstBodyParagraph(md)).toBe("The first real paragraph.");
  });
});

describe("buildSimilarQuery", () => {
  test("title + tags + first paragraph for a markdown page", () => {
    const q = buildSimilarQuery(
      meta({ title: "Wiki Gardener", tags: ["gardener", "wiki"] }),
      "# Wiki Gardener\n\nClusters recent summaries into draft pages.",
    );
    expect(q).toContain("Wiki Gardener");
    expect(q).toContain("gardener wiki");
    expect(q).toContain("Clusters recent summaries");
  });

  test("native .mdx body: component tags stripped from the query, prose kept", () => {
    const mdx = [
      "---",
      "title: The Drain Saga",
      "---",
      "",
      '<Callout tone="info" title="Note">',
      "Drains stall when the heartbeat stops.",
      "</Callout>",
    ].join("\n");
    const q = buildSimilarQuery(meta({ title: "The Drain Saga", tags: ["tracing"] }), mdx);
    // Prose survives; the JSX-ish component markup does not pollute the query.
    expect(q).toContain("Drains stall when the heartbeat stops.");
    expect(q).not.toContain("<Callout");
    expect(q).not.toContain("</Callout>");
    expect(q).not.toContain("tone=");
  });
});

describe("stripComponentTags", () => {
  test("removes open/close/self-closing whitelisted tags, keeps inner text", () => {
    expect(stripComponentTags('<Callout tone="warn">Careful</Callout>')).toBe("Careful");
    expect(stripComponentTags('Uses <FileRef path="src/x.ts"/> here.')).toBe("Uses  here.");
    expect(stripComponentTags("<ComparisonTable>\n| a | b |\n</ComparisonTable>")).toBe(
      "\n| a | b |\n",
    );
  });
});

describe("resolveSimilarHits", () => {
  const current = meta({ name: "current", relPath: "current.md", title: "Current" });
  const a = meta({ name: "cousin-a", relPath: "cousin-a.md", title: "Cousin A" });
  const b = meta({ name: "cousin-b", relPath: "sub/cousin-b.md", title: "Cousin B" });
  const index = fakeIndex([current, a, b]);

  test("happy path resolves hits, ordered by relevance desc", () => {
    const hits: SimilarSearchHit[] = [
      { collection: "wiki", id: "cousin-a.md", relevance: 0.6 },
      { collection: "wiki", id: "sub/cousin-b.md", relevance: 0.9 },
    ];
    const out = resolveSimilarHits(hits, index, current);
    expect(out.map((p) => p.name)).toEqual(["cousin-b", "cousin-a"]);
    expect(out[0]!.relPath).toBe("sub/cousin-b.md");
  });

  test("drops the current page (self)", () => {
    const hits: SimilarSearchHit[] = [
      { collection: "wiki", id: "current.md", relevance: 0.99 },
      { collection: "wiki", id: "cousin-a.md", relevance: 0.5 },
    ];
    const out = resolveSimilarHits(hits, index, current);
    expect(out.map((p) => p.name)).toEqual(["cousin-a"]);
  });

  test("drops a CULLED page, keeping the live hits in order", () => {
    const retired = meta({ name: "retired", relPath: "archive/retired.md", title: "Retired", culled: true });
    const withRetired = fakeIndex([current, a, b, retired]);
    const hits: SimilarSearchHit[] = [
      { collection: "wiki", id: "archive/retired.md", relevance: 0.95 },
      { collection: "wiki", id: "cousin-a.md", relevance: 0.5 },
    ];
    const out = resolveSimilarHits(hits, withRetired, current);
    expect(out.map((p) => p.name)).toEqual(["cousin-a"]);
  });

  test("a same-STEM sibling is not excluded as self — only the same relPath is", () => {
    // The self-exclusion matched on `name` too, so on a wiki with same-stem pages
    // (the memory wiki's 30 `MEMORY.md` hubs, mimir's `projects/*/architecture.md`)
    // every genuine cousin sharing the open page's stem was dropped from the rail.
    const sibling = meta({ name: "architecture", title: "architecture", relPath: "projects/huginn/architecture.md" });
    const open = meta({ name: "architecture", title: "architecture", relPath: "projects/yggdrasil/architecture.md" });
    const idx = fakeIndex([open, sibling]);
    const hits: SimilarSearchHit[] = [
      { collection: "wiki", id: "projects/huginn/architecture.md", relevance: 0.9 },
      { collection: "wiki", id: "projects/yggdrasil/architecture.md", relevance: 0.8 },
    ];
    const out = resolveSimilarHits(hits, idx, open);
    expect(out.map((p) => p.relPath)).toEqual(["projects/huginn/architecture.md"]);
  });

  test("carries the store's displayTitle so the rail can disambiguate", () => {
    const cousin = meta({
      name: "MEMORY",
      title: "MEMORY",
      relPath: "-Users-x-mimir/memory/MEMORY.md",
      displayTitle: "mimir/MEMORY",
    });
    const open = meta({ name: "MEMORY", title: "MEMORY", relPath: "-Users-x-muninn/memory/MEMORY.md" });
    const idx = fakeIndex([open, cousin]);
    const out = resolveSimilarHits(
      [{ collection: "wiki", id: "-Users-x-mimir/memory/MEMORY.md", relevance: 0.7 }],
      idx,
      open,
    );
    expect(out[0]!.displayTitle).toBe("mimir/MEMORY");
    expect(out[0]!.title).toBe("MEMORY"); // the plain title still rides along
  });
});
