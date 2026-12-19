/**
 * The fill from the map's git history (`earlier-history.ts`), over a scratch
 * repo: several maps in order, a commit that removed the map, the last step to
 * the stored map, an entry a nightly run wrote first, and the table's counts.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { addToEarlier, nightlyChange, emptyEarlierList, type EarlierList } from "./earlier.ts";
import { earlierFromHistory, earlierTable, earlierTableText, mapsFromGit } from "./earlier-history.ts";
import { WORK_MAP_VERSION, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE } from "./write.ts";

const map = (runAtMs: number, efforts: Record<string, (string | [string, string])[]>): WorkMap => ({
  version: WORK_MAP_VERSION, wiki: "garden", runAtMs, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: Object.entries(efforts).map(([id, pages]) => ({
    id, name: id, aliases: [], oneLine: "", state: "active" as const, why: "", confidence: 1, next: "", related: [], daily: [],
    pages: pages.map((p) => (typeof p === "string" ? { id: p, role: "plan" as const } : { id: p[0], role: "report" as const, derivedFrom: p[1] })),
  })),
});
const ids = (l: EarlierList) => Object.fromEntries(l.entries.map((e) => [e.id, e.pages.map((p) => p.id)]));

describe("mapsFromGit and the replay", () => {
  test("the wiki in a repo's subfolder, commits out of run order, a removed map, a broken one", async () => {
    const repo = testTempDirSync(path.join(tmpdir(), "earlier-history-"));
    const root = path.join(repo, "data/wiki");
    mkdirSync(root, { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    git("init", "-q");
    const commit = (content: string | null) => {
      const file = path.join(root, WORK_MAP_FILE);
      if (content === null) rmSync(file);
      else writeFileSync(file, content);
      git("add", "-A");
      git("commit", "-q", "-m", "night");
    };
    commit(JSON.stringify(map(2, { pond: ["pond.md"], shed: ["rake.md"] })));
    commit(JSON.stringify(map(1, { pond: ["pond.md", ["fish.md", "pond.md"]] })));
    commit("{broken");
    commit(JSON.stringify(map(3, { shed: ["rake.md"], gate: ["gate.md"] })));
    commit(null);
    const history = await mapsFromGit(root);
    expect(history.maps.map((m) => m.runAtMs)).toEqual([1, 2, 3]);
    expect(history.skipped).toBe(1);

    // The last step: gate was in the last committed map and is gone from the stored one.
    const stored = map(9, { shed: ["rake.md"] });
    const replayed = earlierFromHistory(history.maps, stored);
    expect(ids(replayed)).toEqual({ pond: ["fish.md", "pond.md"], gate: ["gate.md"] });
    expect(replayed.edges).toEqual([{ id: "pond", from: [["fish.md", "pond.md"]] }]);

    // A nightly run wrote first: its entry wins, history fills in the rest.
    const nightly = nightlyChange(emptyEarlierList(), map(8, { pier: ["pond.md"] }), stored);
    expect(ids(addToEarlier(nightly, stored, replayed))).toEqual({ pier: ["pond.md"], pond: ["fish.md"], gate: ["gate.md"] });
  });

  test("a folder outside git is an error, not an empty history", async () => {
    const dir = testTempDirSync(path.join(tmpdir(), "earlier-history-none-"));
    await expect(mapsFromGit(dir)).rejects.toThrow("git log failed");
  });
});

describe("earlierTable", () => {
  const list: EarlierList = {
    version: 1,
    entries: [
      { id: "old", name: "Old", state: "shipped", oneLine: "", pages: ["a.md", "b.md", "c.md", "gone.md"].map((id) => ({ id, role: "plan", source: "map" })) },
      { id: "newer", name: "New | er", state: "active", oneLine: "", pages: [{ id: "d.md", role: "plan", source: "map" }] },
      { id: "lost", name: "Lost", state: "active", oneLine: "", pages: [{ id: "gone2.md", role: "plan", source: "map" }] },
      { id: "shed", name: "Shed", state: "active", oneLine: "", pages: [{ id: "e.md", role: "plan", source: "map" }] },
    ],
    edges: [{ id: "old", from: [["b.md", "a.md"], ["c.md", "a.md"], ["gone.md", "a.md"]] }],
  };
  const day = (d: number) => Date.UTC(2026, 9, d, 12);
  const pages = [
    { relPath: "A.md", gitTouchedMs: day(3) },
    { relPath: "b.md", gitTouchedMs: day(4) },
    { relPath: "c.md", culled: true, gitTouchedMs: day(20) },
    { relPath: "d.md", workedMs: day(6), gitTouchedMs: day(9) },
    { relPath: "e.md" },
  ];

  test("counts the pages the wiki shows, splits by living effort, newest work first", () => {
    const t = earlierTable(list, map(1, { shed: ["rake.md"] }), pages);
    expect(t.earlier).toEqual([
      { id: "newer", name: "New | er", pages: 1, edges: 0, lastWork: "2026-10-06" },
      { id: "old", name: "Old", pages: 2, edges: 1, lastWork: "2026-10-04" },
    ]);
    expect(t.living).toEqual([{ id: "shed", name: "Shed", pages: 1, edges: 0, lastWork: null }]);
    expect(earlierTableText("Earlier efforts", t.earlier).split("\n").slice(0, 5)).toEqual([
      "## Earlier efforts: 2 efforts, 3 pages, 1 edges", "", "| Id | Name | Pages | Edges drawn | Last work day |", "|---|---|---|---|---|", "| newer | New \\| er | 1 | 0 | 2026-10-06 |",
    ]);
  });
});
