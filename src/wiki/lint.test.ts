import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWikiIndex } from "./store.ts";
import { lintWiki, LINT_CHECKS, type LintFinding } from "./lint.ts";
import { SERIES_LINT_CHECKS } from "./lint-series.ts";
import { testTempDir } from "../test/temp-dir.ts";

/**
 * `stem-collision` — the continuous regression guard behind the apply path's
 * approve-time refusal. Its own describe because every fixture here is a PAIR of
 * files, and the shape it reports is one the shared fixture wiki deliberately
 * has none of.
 */
describe("lintWiki — stem-collision", () => {
  let root: string;
  const write = (rel: string, content: string) => Bun.write(path.join(root, rel), content);
  const md = (title: string, type: string) =>
    `---\ntype: ${type}\ntitle: ${title}\nupdated: 2026-06-01\n---\n\n# ${title}\n\nBody.\n`;

  async function stemFindings(): Promise<LintFinding[]> {
    const index = await buildWikiIndex(root);
    const { findings } = await lintWiki(index, { now: () => Date.parse("2026-06-20T12:00:00Z") });
    return findings.filter((f) => f.check === "stem-collision");
  }

  beforeEach(async () => {
    root = await testTempDir(path.join(tmpdir(), "wiki-lint-stem-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("cross-extension twin is reported, filed against the SHADOWED page", async () => {
    // The measured 2026-08-29 shape: a source page drafted as .mdx, an entity page
    // applied as .md. `.md` wins, so the .mdx is dropped from the index entirely.
    await write("sources/Aurora Ledger Protocol.mdx", md("Aurora Ledger Protocol", "source"));
    await write("entities/Aurora Ledger Protocol.md", md("Aurora Ledger Protocol", "entity"));

    const found = await stemFindings();
    expect(found.length).toBe(1);
    expect(found[0]!.relPath).toBe("sources/Aurora Ledger Protocol.mdx");
    expect(found[0]!.detail).toBe("entities/Aurora Ledger Protocol.md");
    expect(found[0]!.message).toContain("Aurora Ledger Protocol");
  });

  test("SAME-extension twins in two folders are NOT reported (a supported shape)", async () => {
    // `store.ts` keeps both and disambiguates them with a displayTitle prefix, so
    // neither is in `index.shadowed` at all. Counts per root live in
    // `src/watchers/CLAUDE.md`; the write-side guard allows the same shape.
    await write("concepts/Shared Stem.md", md("Shared Stem", "concept"));
    await write("entities/Shared Stem.md", md("Shared Stem", "entity"));
    expect(await stemFindings()).toEqual([]);
  });
});
