/**
 * The plan a session's TITLE names in another registered wiki (plan
 * `muninn-fag-wiki-areas`, P2): sessions that name one plan become one work
 * thread, keyed `plan:<wiki>:<relPath>` (`work-focus.ts`).
 *
 * The title's path tokens resolve through the cross-wiki reading
 * (`resolveCrossWikiPath`, the targets `crossWikiTargets` builds from the
 * registry), never by matching a wiki name in the text. A target here lists
 * that wiki's folders instead of building its index, and admits only a page
 * under `plans/`, in the spelling the reader's index holds (`planPageOf`), so
 * two spellings of one plan key one thread. The wiki's name is its registry
 * name; the title is the page's frontmatter `title:`, else its file stem.
 *
 * Imported lazily by `work-sessions.ts` (this module reaches `store.ts`, which
 * imports the memo).
 */

import { readdirSync, type Dirent } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveCrossWikiPath, type CrossWikiTarget } from "./cross-wiki.ts";
import { crossWikiTargets, type CrossWikiRegistryEntry } from "./cross-wiki-targets.ts";
import { isReservedBasename } from "./frontmatter-lists.ts";
import { parseFrontmatter, readWikiReaderConfig } from "./store.ts";
import { cleanSessionTitle, type WorkPlanRef } from "./work-focus.ts";

const PLANS_DIR = "plans/";

/** Path-shaped tokens in a title: a run without spaces, quotes or brackets
 *  ending in `.md`/`.mdx` (a trailing `,` `.` `:` or `)` is not part of it). */
const TITLE_PATH_RE = /[^\s`'"<>()[\]«»]+?\.mdx?(?![\w-])/gu;

export function titlePathTokens(title: string): string[] {
  return [...title.normalize("NFC").matchAll(TITLE_PATH_RE)].map((m) => m[0]);
}

/** A folder's entries, `null` when it cannot be read; one listing per folder
 *  per refresh. */
type ListDir = (dir: string) => Dirent[] | null;

function listDirMemo(): ListDir {
  const memo = new Map<string, Dirent[] | null>();
  return (dir) => {
    if (!memo.has(dir)) {
      let entries: Dirent[] | null;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        entries = null;
      }
      memo.set(dir, entries);
    }
    return memo.get(dir)!;
  };
}

const fold = (s: string): string => s.normalize("NFC").toLowerCase();

/**
 * The page lookup for one wiki: a token resolves to the relPath the wiki's own
 * page set holds, not to its own spelling. Each segment matches a folder entry
 * case- and NFC-insensitively and takes the entry's on-disk name, as the
 * reader's case-folding `resolveRelPath` does; `.md` beats `.mdx` for one stem
 * whichever the token wrote (the index's precedence). A dot or `node_modules`
 * folder and a path outside the reader config's `include` are no page. A
 * reserved bookkeeping page (`index`/`log`/`CLAUDE`) is never a plan, by
 * choice: the reader serves it (`plans/index.md` is a page), but it is no plan.
 */
function planPageOf(root: string, include: readonly string[], listDir: ListDir): CrossWikiTarget["page"] {
  const globs = include.map((p) => new Bun.Glob(p));
  return (rel) => {
    const segs = rel.split("/");
    if (segs.length < 2 || fold(segs[0]!) !== "plans") return undefined;
    const out: string[] = [];
    for (const seg of segs.slice(0, -1)) {
      const want = fold(seg);
      const hit = listDir(path.join(root, ...out))?.find((e) => e.isDirectory() && fold(e.name) === want);
      if (!hit || hit.name.startsWith(".") || hit.name === "node_modules") return undefined;
      out.push(hit.name);
    }
    const stem = fold(segs.at(-1)!.replace(/\.mdx?$/i, ""));
    const files = listDir(path.join(root, ...out)) ?? [];
    const file = [".md", ".mdx"]
      .map((ext) => files.find((e) => e.isFile() && fold(e.name) === stem + ext))
      .find((e) => e !== undefined);
    if (!file || file.name.startsWith(".") || isReservedBasename(file.name)) return undefined;
    const relPath = [...out, file.name].join("/");
    if (globs.length > 0 && !globs.some((g) => g.match(relPath))) return undefined;
    return { relPath, title: "" };
  };
}

async function planTitle(root: string, relPath: string): Promise<string> {
  const stem = path.basename(relPath).replace(/\.mdx?$/, "");
  try {
    const t = parseFrontmatter(await readFile(path.join(root, relPath), "utf8")).title;
    const title = typeof t === "string" ? cleanSessionTitle(t) : "";
    return title || stem;
  } catch {
    return stem;
  }
}

/**
 * Session id → the plan its title names (the first token in title order that
 * resolves to a plan page of another wiki). Sessions naming none are absent.
 */
export async function resolveSessionPlans(
  sessions: readonly { id: string; title: string }[],
  registry: readonly CrossWikiRegistryEntry[],
  ownRoot: string,
): Promise<Map<string, WorkPlanRef>> {
  const out = new Map<string, WorkPlanRef>();
  const tokens = new Map<string, string[]>();
  for (const s of sessions) {
    const t = titlePathTokens(s.title).filter((x) => x.toLowerCase().includes(PLANS_DIR));
    if (t.length) tokens.set(s.id, t);
  }
  if (!tokens.size) return out;
  const text = [...tokens.values()].flat().join("\n");
  const rootOf = new Map(registry.map((e) => [e.name, e.root] as const));
  const targets = await crossWikiTargets({
    registry,
    ownRoot,
    text,
    pageOf: async (e) => planPageOf(e.root, (await readWikiReaderConfig(e.root))?.include ?? [], listDirMemo()),
  });
  if (!targets.length) return out;
  const titles = new Map<string, Promise<string>>();
  for (const [id, list] of tokens) {
    for (const token of list) {
      const hit = resolveCrossWikiPath(token, targets);
      if (hit?.kind !== "page") continue;
      const root = rootOf.get(hit.wiki)!;
      const key = `${hit.wiki}\u0000${hit.page.relPath}`;
      if (!titles.has(key)) titles.set(key, planTitle(root, hit.page.relPath));
      out.set(id, { wiki: hit.wiki, relPath: hit.page.relPath, title: await titles.get(key)! });
      break;
    }
  }
  return out;
}
