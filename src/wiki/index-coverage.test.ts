import { test, expect, describe } from "bun:test";
import {
  computeIndexCoverage,
  buildIndexCoverageResponse,
  type CollectionPatterns,
  type CoverageListing,
} from "./index-coverage.ts";

describe("computeIndexCoverage", () => {
  test("basic membership: indexed vs missing", () => {
    const pages = ["concepts/A.md", "concepts/B.md", "concepts/C.md"];
    const cov = computeIndexCoverage(pages, [["concepts/A.md", "concepts/C.md"]]);
    expect(cov.totalMd).toBe(3);
    expect(cov.indexed).toBe(2);
    expect(cov.missing).toEqual(["concepts/B.md"]);
    expect(cov.ghosts).toEqual([]);
    expect(cov.htmlPages).toBe(0);
  });

  test("NFD (macOS file) vs NFC (huginn id) match — no false missing+ghost pair", () => {
    // "Blåbær" — å + æ. Compose one form for the page, the other for the id.
    const nfc = "concepts/Blåbær.md".normalize("NFC");
    const nfd = "concepts/Blåbær.md".normalize("NFD");
    expect(nfc).not.toBe(nfd); // sanity: the two byte forms genuinely differ
    const cov = computeIndexCoverage([nfd], [[nfc]]);
    expect(cov.indexed).toBe(1);
    expect(cov.missing).toEqual([]);
    expect(cov.ghosts).toEqual([]);
  });

  test("missing and ghosts are sorted", () => {
    const pages = ["z.md", "a.md", "m.md"];
    const cov = computeIndexCoverage(pages, [["ghost-b.md", "ghost-a.md"]]);
    expect(cov.missing).toEqual(["a.md", "m.md", "z.md"]);
    expect(cov.ghosts).toEqual(["ghost-a.md", "ghost-b.md"]);
  });
});

describe("computeIndexCoverage — excludePattern / includePattern partition", () => {
  // Mirrors huginn's `wiki` manifest reader block.
  const wikiPatterns: CollectionPatterns = {
    includePatterns: [".*"],
    excludePatterns: ["^index\\.md$", "^log\\.md$", "^CLAUDE\\.md$", "^plans/.*"],
  };

  test("exclude patterns demote meta pages to excludedByRule, not missing", () => {
    const pages = ["concepts/A.md", "index.md", "log.md", "plans/README.md"];
    const cov = computeIndexCoverage(pages, [["concepts/A.md"]], [wikiPatterns]);
    expect(cov.indexed).toBe(1);
    expect(cov.missing).toEqual([]); // meta pages are NOT actionable gaps
    expect(cov.excludedByRule).toEqual(["index.md", "log.md", "plans/README.md"]);
    expect(cov.totalMd).toBe(4);
  });
});

describe("buildIndexCoverageResponse", () => {
  const pages = ["concepts/A.md", "concepts/B.md", "blogs/Ex.html"];

  test("suppresses coverage fields when ANY collection listing failed", () => {
    const listings: CoverageListing[] = [
      { ids: ["concepts/A.md"] },
      { ids: [], error: { source: "wiki-life", collection: "wiki-life", error: "unreachable" } },
    ];
    const res = buildIndexCoverageResponse(["wiki", "wiki-life"], pages, listings);
    expect(res.totalMd).toBeNull();
    expect(res.indexed).toBeNull();
    expect(res.missing).toBeNull();
    expect(res.excludedByRule).toBeNull();
    expect(res.ghosts).toBeNull();
    // htmlPages stays (a page-index fact, independent of collections).
    expect(res.htmlPages).toBe(1);
    expect(res.errors).toEqual([
      { source: "wiki-life", collection: "wiki-life", error: "unreachable" },
    ]);
  });
});
