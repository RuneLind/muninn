/**
 * `railEffortIndex`: a page the map does not list, in a folder named after a
 * page it does, joins that page's effort (melosys-kode-wiki, 2026-12-13: 131
 * unlisted control reports under a plan's folder filled Activity and no
 * effort fold formed).
 */
import { describe, expect, test } from "bun:test";
import { foldedEffortIds, railEffortIndex } from "./wiki-effort-rail.ts";
import { railEffortsIndex } from "./wiki-work-map-cache.ts";
import { setWorkMapRunAt } from "./wiki-shell-state.ts";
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
const page = (relPath: string, effort?: string) => ({ relPath, name: relPath, title: relPath, type: "plan", ...(effort ? { effort } : {}) }) as unknown as WikiListing;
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
].map((r) => page(r));

describe("railEffortIndex: a plan's folder joins the plan's effort", () => {
  const idx = railEffortIndex(MAP, PAGES, 1, { folders: true });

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

describe("railEffortIndex: where the folder rule does not apply (review of #987)", () => {
  test("off unless asked: the head card's call places no folder page", () => {
    expect(railEffortIndex(MAP, PAGES, 1).has("plans/kmd/kontroll/kw-a-r3.md")).toBe(false);
  });

  test("the rail's cached index asks for it", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ map: MAP }), { status: 200 })) as unknown as typeof fetch;
    try {
      setWorkMapRunAt(1);
      railEffortsIndex(1, PAGES, (u) => u, () => {});
      await new Promise((r) => setTimeout(r, 0));
      expect(railEffortsIndex(1, PAGES, (u) => u, () => {})?.get("plans/kmd/kontroll/kw-a-r3.md")?.id).toBe("kmd");
    } finally {
      globalThis.fetch = realFetch;
      setWorkMapRunAt(null);
    }
  });

  test("a page declaring another known effort stays out of the folder's fold, moved out by the join or not", () => {
    // `moved.md` is map-listed in kmd and declares retired `gone`: the join
    // takes it out of kmd and places it nowhere, and the folder must not take
    // it back. `declared-other.md` is unlisted and older than the run, naming
    // live `top`: the join ignores it, and so does the folder.
    const map = {
      ...(MAP as object),
      efforts: [
        effort("kmd", [{ id: "plans/kmd.mdx", role: "plan" }, { id: "plans/kmd/moved.md", role: "log" }]),
        effort("top", [{ id: "overview.md", role: "reference" }]),
      ],
      retired: [{ id: "gone", name: "Gone", lastActive: 0, weekly: [] }],
    } as unknown as AnyWorkMap;
    const pages = ["plans/kmd.mdx", "overview.md"].map((r) => page(r));
    pages.push(page("plans/kmd/moved.md", "gone"), page("plans/kmd/declared-other.md", "top"));
    const plain = railEffortIndex(map, pages, 1);
    expect(plain.has("plans/kmd/moved.md")).toBe(false); // the join did move it out
    const idx = railEffortIndex(map, pages, 1, { folders: true });
    expect(idx.has("plans/kmd/moved.md")).toBe(false);
    expect(idx.has("plans/kmd/declared-other.md")).toBe(false);
  });

  test("a page declaring the owner's effort, or a slug the map does not know, takes the folder's effort", () => {
    const pages = [...PAGES, page("plans/kmd/declares-kmd.md", "kmd"), page("plans/kmd/typo.md", "kmdd")];
    const idx = railEffortIndex(MAP, pages, 1, { folders: true });
    expect(idx.get("plans/kmd/declares-kmd.md")?.id).toBe("kmd");
    expect(idx.get("plans/kmd/typo.md")?.id).toBe("kmd");
  });

  test("a themes map never claims a folder", () => {
    const themes = {
      version: 1, kind: "themes", wiki: "w", runAtMs: 1, model: "m",
      coverage: { activeSources: 0, hubs: 0, driftHubs: 0, placed: 0, digestChars: 0, windowDays: 28, warnings: [] },
      summary: "", needsYou: [], themes: [], retired: [], loose: [],
      efforts: [{ id: "t", name: "T", aliases: [], oneLine: "", state: "new", pages: [{ id: "concepts/foo.md", role: "source" }], takeaway: "", disagreement: "", weekly: [], related: [] }],
    } as unknown as AnyWorkMap;
    const idx = railEffortIndex(themes, [page("concepts/foo.md"), page("concepts/foo/bar.md")], 1, { folders: true });
    expect(idx.has("concepts/foo/bar.md")).toBe(false);
  });
});
