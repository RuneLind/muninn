import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWikiIndex } from "./store.ts";
import {
  projectAtlas,
  HUB_MIN_INBOUND,
  TYPE_CAP_FULL,
  TYPE_CAP_TOP,
  MONTH_CAP,
} from "./atlas.ts";
import { testTempDir } from "../test/temp-dir.ts";

/** Write a wiki tree from a {relPath: content} map under a fresh temp dir. */
async function makeWiki(files: Record<string, string>): Promise<string> {
  const root = await testTempDir(path.join(tmpdir(), "wiki-atlas-"));
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await Bun.write(path.join(root, rel), content);
  }
  return root;
}

function source(opts: { title?: string; created?: string; pubDate?: string; body?: string; links?: string[] }): string {
  const fm = ["---", "type: source"];
  if (opts.title) fm.push(`title: "${opts.title}"`);
  if (opts.created) fm.push(`created: ${opts.created}`);
  fm.push("---", "");
  const lines = [fm.join("\n"), "# Heading", ""];
  if (opts.pubDate) lines.push(`Source: YouTube, ${opts.pubDate} — https://x`, "");
  if (opts.body) lines.push(opts.body, "");
  for (const l of opts.links ?? []) lines.push(`Links [[${l}]].`);
  return lines.join("\n");
}

describe("projectAtlas", () => {
  const roots: string[] = [];
  afterEach(async () => {
    while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  });
  const track = (r: string) => (roots.push(r), r);

  test("date-fallback chain: pubDate → created → mtime", async () => {
    const root = track(
      await makeWiki({
        // pubDate wins over created.
        "sources/Pub.md": source({ title: "Pub", created: "2026-01-01", pubDate: "2026-03-25" }),
        // no pubDate ⇒ created.
        "sources/Cre.md": source({ title: "Cre", created: "2026-02-10" }),
        // no pubDate, no created ⇒ mtime (whatever month the test runs in).
        "sources/Mt.md": source({ title: "Mt" }),
      }),
    );
    const atlas = projectAtlas(await buildWikiIndex(root));
    const byName = (n: string) => Object.values(atlas.nodes).find((x) => x.name === n)!;
    expect(byName("Pub").date).toBe("2026-03-25");
    expect(byName("Cre").date).toBe("2026-02-10");
    // Mt fell back to mtime — a real YYYY-MM-DD, just not one of the fixtures.
    expect(byName("Mt").date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Each dated source lands in the month matching its resolved date.
    expect(atlas.months["2026-03"]).toContain("sources/pub.md");
    expect(atlas.months["2026-02"]).toContain("sources/cre.md");
    expect(atlas.monthKeys).toEqual([...atlas.monthKeys].sort()); // ascending
  });

  test("links on a node are filtered to other picked relPaths only", async () => {
    const root = track(
      await makeWiki({
        "concepts/A.md": "---\ntype: concept\n---\n\nLinks [[B]] and [[Nope]].",
        "concepts/B.md": "---\ntype: concept\n---\n\nB.",
      }),
    );
    const atlas = projectAtlas(await buildWikiIndex(root));
    const a = atlas.nodes["concepts/a.md"]!;
    expect(a.links).toEqual(["concepts/b.md"]); // [[Nope]] resolves to nothing → dropped
  });

  test("custom ontology (mimir typeMap) + colliding stems in different folders stay distinct", async () => {
    const root = track(
      await makeWiki({
        ".wiki-reader.json": JSON.stringify({
          typeMap: { projects: "subsystem", plans: "plan" },
          typeLabels: { subsystem: "Subsystems", plan: "Plans" },
        }),
        // Two DIFFERENT pages sharing the stem `architecture.md`.
        "projects/muninn/architecture.md": "---\ntype: subsystem\n---\n\nMuninn architecture.",
        "projects/huginn/architecture.md": "---\ntype: subsystem\n---\n\nHuginn architecture.",
        "plans/roadmap.md": "---\ntype: plan\n---\n\nThe roadmap.",
      }),
    );
    const atlas = projectAtlas(await buildWikiIndex(root));
    // Custom types become columns with their configured labels (no standard type present).
    const keys = atlas.types.map((t) => t.key);
    expect(keys).toContain("subsystem");
    expect(keys).toContain("plan");
    expect(atlas.types.find((t) => t.key === "subsystem")!.label).toBe("Subsystems");
    // Colliding stems keep DISTINCT relPath-keyed nodes, each with its own name+desc.
    expect(atlas.nodes["projects/muninn/architecture.md"]!.desc).toBe("Muninn architecture.");
    expect(atlas.nodes["projects/huginn/architecture.md"]!.desc).toBe("Huginn architecture.");
    expect(atlas.nodes["projects/muninn/architecture.md"]!.name).toBe("architecture");
    expect(atlas.nodes["projects/huginn/architecture.md"]!.name).toBe("architecture");
    // …and the store's disambiguated title rides along, so the Atlas card, the
    // step panel and the cluster rail can show WHICH `architecture` a node is.
    expect(atlas.nodes["projects/muninn/architecture.md"]!.displayTitle).toBe("muninn/architecture");
    expect(atlas.nodes["projects/huginn/architecture.md"]!.displayTitle).toBe("huginn/architecture");
    // A unique stem carries none — the field is collision-scoped, like the store's.
    expect(atlas.nodes["plans/roadmap.md"]!.displayTitle).toBeUndefined();
  });

  test("projection purity: works from the cached index after the wiki dir is deleted", async () => {
    const root = await makeWiki({
      "sources/A.md": source({ title: "A", pubDate: "2026-03-25", body: "Prose." }),
      "concepts/C.md": "---\ntype: concept\n---\n\nConcept.",
    });
    const index = await buildWikiIndex(root);
    // Remove every page file — a pure projection must not touch disk.
    await rm(root, { recursive: true, force: true });
    const first = projectAtlas(index);
    const second = projectAtlas(index);
    expect(first).toEqual(second);
    expect(Object.keys(first.nodes).length).toBeGreaterThan(0);
    expect(first.types.map((t) => t.key)).toEqual(["source", "concept"]);
  });
});
