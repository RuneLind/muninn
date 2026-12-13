/**
 * `railEffortIndex`: a page the map does not list, in a folder named after a
 * page it does, joins that page's effort (melosys-kode-wiki, 2026-12-13: 131
 * unlisted control reports under a plan's folder filled Activity and no
 * effort fold formed).
 */
import { describe, expect, test } from "bun:test";
import { foldedEffortIds, railEffortIndex } from "./wiki-effort-rail.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import type { WikiListing } from "./wiki-filter.ts";

const effort = (id: string, pages: { id: string; role: string; derivedFrom?: string }[]) => ({
  id, name: id.toUpperCase(), aliases: [], oneLine: "", state: "active", pages, why: "", confidence: 1, next: "", related: [], daily: [],
});
const MAP = {
  version: 1, wiki: "w", runAtMs: 1, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: [
    effort("kmd", [
      { id: "plans/kmd.mdx", role: "plan" },
      { id: "plans/kmd/kontroll/listed.md", role: "log", derivedFrom: "plans/kmd.mdx" },
    ]),
    effort("sub", [{ id: "plans/kmd/sub.md", role: "report" }]),
    effort("top", [{ id: "overview.md", role: "reference" }]),
  ],
} as unknown as AnyWorkMap;
const page = (relPath: string) => ({ relPath, name: relPath, title: relPath, type: "plan" }) as unknown as WikiListing;
const PAGES = [
  "plans/kmd.mdx",
  "plans/kmd/kontroll/listed.md",
  "plans/kmd/kontroll/kw-a-r3.md",
  "plans/kmd/sub.md",
  "plans/kmd/sub/deep.md",
  "plans/kmdx/other.md",
  "plans/loose.md",
  "overview.md",
  "overview/child.md",
  "overvie.md",
].map(page);

describe("railEffortIndex: a plan's folder joins the plan's effort", () => {
  const idx = railEffortIndex(MAP, PAGES, 1);

  test("an unlisted page under plans/<stem>/ joins the effort listing plans/<stem>.mdx, derived from it", () => {
    const e = idx.get("plans/kmd/kontroll/kw-a-r3.md");
    expect(e?.id).toBe("kmd");
    expect(e?.derivedFrom?.get("plans/kmd/kontroll/kw-a-r3.md")).toBe("plans/kmd.mdx");
    expect(e?.roles.has("plans/kmd/kontroll/kw-a-r3.md")).toBe(false);
  });

  test("the map's own listing wins over the folder", () => {
    expect(idx.get("plans/kmd/sub.md")?.id).toBe("sub");
    expect(idx.get("plans/kmd/kontroll/listed.md")?.roles.get("plans/kmd/kontroll/listed.md")).toBe("log");
  });

  test("the nearest listed folder owner wins", () => {
    expect(idx.get("plans/kmd/sub/deep.md")?.id).toBe("sub");
  });

  test("a top-level owner page takes its folder too", () => {
    expect(idx.get("overview/child.md")?.id).toBe("top");
  });

  test("no owner: a prefix-sharing folder, a loose page and a top-level page stay out", () => {
    expect(idx.has("plans/kmdx/other.md")).toBe(false);
    expect(idx.has("plans/loose.md")).toBe(false);
    expect(idx.has("overvie.md")).toBe(false);
  });

  test("Activity made only of unlisted folder pages now forms the plan's fold", () => {
    const activity = [page("plans/kmd/kontroll/kw-a-r3.md")].map((p) => ({ page: p }));
    expect([...foldedEffortIds(activity, idx)]).toEqual(["kmd"]);
  });
});
