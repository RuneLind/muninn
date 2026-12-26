/**
 * One {@link StartIndex} per wiki for the box on its first page. Built on
 * demand, one at a time, and again only when a page in the searched folders
 * or the wiki's language changed; the old one answers meanwhile.
 */
import { join } from "node:path";
import { DEFAULT_QUESTION_LANGUAGE } from "../format/question-labels.ts";
import { getLog } from "../logging.ts";
import { loggedError } from "../observability/logged-error.ts";
import { displayTitleOf } from "./core/wiki-filter.ts";
import { buildStartIndex, type StartHit, type StartIndex, type StartPage } from "./start-search.ts";
import type { WikiIndex, WikiPageMeta } from "./store.ts";

const log = getLog("wiki", "start-search");

/** After a build that failed or missed a page, how long until the next try. */
const RETRY_MS = 30_000;

interface Held {
  /** The wiki index the pages were last compared with: a changed page gives a new one. */
  seen?: WikiIndex;
  /** The pages `index` was built from, and those a build is running for. */
  builtFrom?: string;
  building?: string;
  index?: StartIndex;
  failedAt?: number;
  wanted: string;
}

const byRoot = new Map<string, Held>();
let queue: Promise<void> = Promise.resolve();

/** The markdown pages in the folders; a culled page is not shown anywhere else either. */
export function pagesIn(index: Pick<WikiIndex, "pages">, folders: readonly string[]): WikiPageMeta[] {
  const prefixes = folders.map((f) => `${f}/`.normalize("NFC").toLowerCase());
  return index.pages.filter(
    (p) => /\.mdx?$/i.test(p.relPath) && !p.culled && prefixes.some((f) => p.relPath.normalize("NFC").toLowerCase().startsWith(f)),
  );
}

const namesOf = (p: WikiPageMeta) => [...new Set([p.title, displayTitleOf(p), p.name, ...p.aliases])];

function startPageOf(root: string, p: WikiPageMeta): StartPage {
  return {
    relPath: p.relPath,
    title: displayTitleOf(p),
    names: namesOf(p),
    read: async () => {
      try {
        return await Bun.file(join(root, p.relPath)).text();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
  };
}

const languageOf = (index: WikiIndex) => index.readerConfig?.language ?? DEFAULT_QUESTION_LANGUAGE;

/** The index to answer from now, or null while the first is built. Starts a build when one is due. */
export function startIndexFor(index: WikiIndex, folders: readonly string[]): StartIndex | "failed" | null {
  let held = byRoot.get(index.root);
  if (!held) byRoot.set(index.root, (held = { wanted: "" }));
  const inFolders = folders.join("\0");
  if (held.seen !== index || !held.wanted.startsWith(`${inFolders}\n`)) {
    const pages = pagesIn(index, folders).map((p) => `${p.relPath}\0${p.mtimeMs}\0${namesOf(p).join("\0")}`);
    held.wanted = `${inFolders}\n${languageOf(index)}\n${pages.join("\n")}`;
    held.seen = index;
  }
  const recentlyFailed = held.failedAt !== undefined && Date.now() - held.failedAt < RETRY_MS;
  if (held.builtFrom !== held.wanted && held.building === undefined && !recentlyFailed) startBuild(held, index, folders);
  if (held.index?.pages) return held.index;
  // An index with no page is a wrong setting: «no page fits» would send the reader off to try other words.
  return recentlyFailed || (held.index && held.building === undefined) ? "failed" : null;
}

function startBuild(held: Held, index: WikiIndex, folders: readonly string[]): void {
  const from = held.wanted;
  held.building = from;
  queue = queue.then(async () => {
    const started = performance.now();
    try {
      const built = await buildStartIndex(pagesIn(index, folders).map((p) => startPageOf(index.root, p)), undefined, languageOf(index));
      if (built.missed > 0 && built.pages === 0) throw new Error(`none of ${built.missed} pages is there`);
      // The one with the fewest pages missing answers. Built with one missing, it is not the last
      // word: the folder can be back in a moment with the same times.
      if (!held.index || built.missed <= held.index.missed) held.index = built;
      if (built.missed === 0) held.builtFrom = from;
      held.failedAt = built.missed === 0 ? undefined : Date.now();
      log.info("Search for the first page of {root} built: {pages} pages, {missed} missing, {passages} passages, {ms} ms, longest step {step} ms", {
        root: index.root,
        pages: built.pages,
        missed: built.missed,
        passages: built.passages,
        ms: Math.round(performance.now() - started),
        step: Math.round(built.longestStepMs),
      });
    } catch (err) {
      held.failedAt = Date.now();
      log.error("Search for the first page of {root} not built: {error}", { root: index.root, error: loggedError(err) });
    } finally {
      held.building = undefined;
    }
  });
}

export type StartAnswer = { state: "ready"; pages: StartHit[] } | { state: "building" } | { state: "failed" };

export function startSearch(index: WikiIndex, folders: readonly string[], q: string): StartAnswer {
  const ready = startIndexFor(index, folders);
  if (ready === null) return { state: "building" };
  return ready === "failed" ? { state: "failed" } : { state: "ready", pages: ready.search(q) };
}

/** Tests only: forget every index, once a running build is over. */
export async function __resetStartSearchForTest(): Promise<void> {
  await queue;
  byRoot.clear();
}
