/**
 * The plan a session's TITLE names in another registered wiki (plan
 * `muninn-fag-wiki-areas`, P2): sessions that name one plan become one work
 * thread, keyed `plan:<wiki>:<relPath>` (`work-focus.ts`).
 *
 * The title's path tokens resolve through the cross-wiki reading
 * (`resolveCrossWikiPath`, the targets `crossWikiTargets` builds from the
 * registry), never by matching a wiki name in the text. A target here looks
 * pages up on disk instead of building that wiki's index, and admits only a
 * page under `plans/`. A token spelled `.md` whose file is `.mdx` (or the
 * reverse) resolves to the file that exists. The wiki's name is its registry
 * name; the title is the page's frontmatter `title:`, else its file stem.
 *
 * Imported lazily by `work-sessions.ts` (this module reaches `store.ts`, which
 * imports the memo).
 */

import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveCrossWikiPath, type CrossWikiTarget } from "./cross-wiki.ts";
import { crossWikiTargets, type CrossWikiRegistryEntry } from "./cross-wiki-targets.ts";
import { parseFrontmatter } from "./store.ts";
import { cleanSessionTitle, type WorkPlanRef } from "./work-focus.ts";

const PLANS_DIR = "plans/";

/** Path-shaped tokens in a title: a run without spaces, quotes or brackets
 *  ending in `.md`/`.mdx` (a trailing `,` `.` `:` or `)` is not part of it). */
const TITLE_PATH_RE = /[^\s`'"<>()[\]«»]+?\.mdx?(?![\w-])/gu;

export function titlePathTokens(title: string): string[] {
  return [...title.normalize("NFC").matchAll(TITLE_PATH_RE)].map((m) => m[0]);
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The page lookup for one wiki: a plan page that exists on disk, the other
 *  Markdown extension tried when the written one does not. */
function planPageOf(root: string): CrossWikiTarget["page"] {
  return (rel) => {
    if (!rel.startsWith(PLANS_DIR)) return undefined;
    const alt = rel.endsWith(".mdx") ? rel.slice(0, -1) : rel.endsWith(".md") ? `${rel}x` : null;
    for (const r of alt === null ? [rel] : [rel, alt]) {
      if (isFile(path.join(root, r))) return { relPath: r, title: "" };
    }
    return undefined;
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
    const t = titlePathTokens(s.title).filter((x) => x.includes(PLANS_DIR));
    if (t.length) tokens.set(s.id, t);
  }
  if (!tokens.size) return out;
  const text = [...tokens.values()].flat().join("\n");
  const rootOf = new Map(registry.map((e) => [e.name, e.root] as const));
  const targets = await crossWikiTargets({
    registry,
    ownRoot,
    text,
    pageOf: async (e) => planPageOf(e.root),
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
