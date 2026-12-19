/**
 * An invented wiki for the tests of the run over the rest: a work map, an
 * earlier list made by the real writers (the history change, then the series
 * script's), and pages no effort holds. On disk, so the preview and the list
 * are read and written as the script does.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import type { WikiPageMeta } from "../wiki/store.ts";
import { EARLIER_COPY_FILE, EARLIER_FILE, parseEarlierList, type EarlierList } from "../wiki/work-map/earlier.ts";
import { EARLIER_PREVIEW_FILE, serializePreview, type EarlierPreview, type PreviewEntry } from "../wiki/work-map/earlier-preview.ts";
import { placeByScript, type PlacingIndex } from "../wiki/work-map/placing.ts";
import { WORK_MAP_VERSION, type WorkMap } from "../wiki/work-map/schema.ts";
import { WORK_MAP_FILE, writeEarlierFile, writePreviewFile } from "../wiki/work-map/write.ts";
import { testTempDirSync } from "./temp-dir.ts";

export const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 9, 20, 12);
/** The stored map's run; every page is older unless it says so. */
export const RUN = NOW - DAY / 2;

export type Page = WikiPageMeta & { links?: string[] };
let nth = 0;
/** Pages are created in the order they are made, a day apart. */
export const page = (relPath: string, over: Partial<WikiPageMeta> & { links?: string[] } = {}): Page =>
  ({
    relPath, name: path.basename(relPath).replace(/\.\w+$/, ""), title: `T ${path.basename(relPath).replace(/\.\w+$/, "")}`, type: "plan", aliases: [], tags: [], domain: "ai",
    gitCreatedMs: RUN - (900 - nth++) * DAY, gitTouchedMs: RUN - 90 * DAY, ...over,
  }) as Page;
export const indexOf = (pages: readonly Page[]): PlacingIndex => ({
  pages,
  outgoing: new Map(pages.map((p) => [normalizeRelPath(p.relPath), (p.links ?? []).map(normalizeRelPath)])),
});

export const effort = (id: string, pages: string[], over: Partial<WorkMap["efforts"][number]> = {}): WorkMap["efforts"][number] => ({
  id, name: `The ${id}`, aliases: [], oneLine: `${id} stands here.`, state: "active", why: "", confidence: 1, next: "", related: [], daily: [],
  pages: pages.map((p) => ({ id: p, role: "plan" })), ...over,
});
export const mapOf = (efforts: WorkMap["efforts"], over: Partial<WorkMap> = {}): WorkMap => ({
  version: WORK_MAP_VERSION, wiki: "garden", runAtMs: RUN, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], efforts, loose: [], ...over,
});

/**
 * shed is living, with one earlier page (rake). pond is an earlier effort of
 * two pages with a tree. dam is a series of two, so an effort by the script.
 * The rest, a to f, is in no effort. moat is only retired.
 */
export const PAGES: readonly Page[] = [
  page("plans/shed.md"),
  page("plans/rake.md"),
  page("plans/pond.md"),
  page("plans/fish.md", { links: ["plans/pond.md"] }),
  page("plans/dam.md", { series: "dam" }),
  page("archive/dam-report.md", { series: "dam", links: ["plans/dam.md"] }),
  page("plans/a.md"),
  page("plans/b.md", { links: ["plans/a.md"] }),
  page("archive/c.md", { links: ["plans/shed.md", "plans/rake.md"] }),
  page("archive/d.md", { links: ["plans/fish.md", "plans/pond.md"] }),
  page("blogs/e.html"),
  page("plans/f.md", { links: ["plans/b.md"] }),
];
export const MAP = mapOf([effort("shed", ["plans/shed.md"])], { retired: [{ id: "moat", name: "Moat", lastActive: 0 }] });

/** A new effort of the preview, or pages for an existing one. */
export const gets = (id: string, pages: string[], over: Partial<PreviewEntry> = {}): PreviewEntry => ({
  id, name: `${id} name`, state: "quiet", oneLine: `${id} line.`, pages: pages.map((p) => ({ id: p, role: "plan", source: "run" })), from: [], ...over,
});
export const fresh = (id: string, pages: string[], over: Partial<PreviewEntry> = {}): PreviewEntry => gets(id, pages, { new: true, ...over });
export const previewOf = (...entries: PreviewEntry[]): EarlierPreview => ({ version: 1, runAtMs: NOW, model: "m", entries });

const quiet = { commit: null, isReadonly: () => false, isReadonlyRoot: () => false, commitMessage: "" } as const;

export interface Garden {
  root: string;
  file: (name: string) => string | null;
  put: (name: string, text: string) => void;
  list: () => EarlierList;
  preview: (...entries: PreviewEntry[]) => Promise<void>;
  write: typeof quiet & { wikiDir: string };
}

/** The wiki on disk. `placed: false` stops before the series script. */
export async function garden(opts: { placed?: boolean; map?: WorkMap; pages?: readonly Page[] } = {}): Promise<Garden> {
  const root = testTempDirSync(path.join(tmpdir(), "rest-garden-"));
  const map = opts.map ?? MAP;
  const pages = opts.pages ?? PAGES;
  const put = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  };
  for (const p of pages) put(p.relPath, p.relPath.endsWith(".html") ? `<h1>${p.title}</h1><p>About ${p.name}.</p>` : `# ${p.title}\n\nAbout ${p.name}.\n`);
  put(WORK_MAP_FILE, `${JSON.stringify(map, null, 1)}\n`);
  const write = { ...quiet, wikiDir: root };
  const change = async (f: Parameters<typeof writeEarlierFile>[0]["change"]) => {
    const out = await writeEarlierFile({ ...write, change: f });
    if (out.outcome !== "written") throw new Error(JSON.stringify(out));
  };
  await change((list) => ({
    ...list,
    entries: [
      { id: "shed", name: "The shed", state: "active", oneLine: "shed stands here.", pages: [{ id: "plans/rake.md", role: "plan", source: "map" }] },
      { id: "pond", name: "The pond", state: "quiet", oneLine: "Dug and filled.", pages: [{ id: "plans/pond.md", role: "plan", source: "map" }, { id: "plans/fish.md", role: "report", source: "map" }] },
    ],
    edges: [{ id: "pond", from: [["plans/fish.md", "plans/pond.md"]] }],
  }));
  if (opts.placed !== false) await change((list, stored) => placeByScript(list, stored!, indexOf(pages), NOW).list);
  const file = (name: string) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), "utf8") : null);
  return {
    root, file, put, write,
    list: () => parseEarlierList(file(EARLIER_FILE)!)!,
    preview: async (...entries) => {
      const out = await writePreviewFile({ ...write, content: serializePreview(previewOf(...entries)), replace: true });
      if (out.outcome !== "written") throw new Error(JSON.stringify(out));
    },
  };
}

/** The files a script may leave or take. */
export const FILES = { list: EARLIER_FILE, copy: EARLIER_COPY_FILE, map: WORK_MAP_FILE, preview: EARLIER_PREVIEW_FILE } as const;
