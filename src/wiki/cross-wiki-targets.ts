/**
 * The wikis a page's cross-wiki paths may lead into, built from a registry
 * (`cross-wiki.ts` holds the reading; this holds the I/O).
 *
 * The caller passes the registry it may read from: the page route passes its
 * read scope, so a path into a wiki the request may not open never links.
 * Another wiki's index is fetched only when one of its root spellings occurs
 * in the page text, so a page that names no other wiki costs one small
 * `.wiki-reader.json` read per registered wiki, memoized for a minute.
 */

import { displayTitleOf } from "./core/wiki-filter.ts";
import { normalizeSpelling, rootTails, type CrossWikiTarget } from "./cross-wiki.ts";
import { sameWikiRoot } from "./readonly.ts";
import { getWikiIndex, readWikiReaderConfig, rootAliasesFromReaderText, type WikiIndex } from "./store.ts";
import { getLog } from "../logging.ts";

const log = getLog("wiki", "cross-wiki");

export interface CrossWikiRegistryEntry {
  name: string;
  root: string;
}

const ALIAS_TTL_MS = 60_000;
const aliasMemo = new Map<string, { at: number; aliases: string[] }>();

async function rootAliasesOf(root: string, now: number): Promise<string[]> {
  const hit = aliasMemo.get(root);
  if (hit && now - hit.at < ALIAS_TTL_MS) return hit.aliases;
  const aliases = (await readWikiReaderConfig(root))?.rootAliases ?? [];
  aliasMemo.set(root, { at: now, aliases });
  return aliases;
}

/** For tests: forget every memoized `rootAliases` read. */
export function clearCrossWikiAliasMemo(): void {
  aliasMemo.clear();
}

/** The error last logged per target root, so a wiki that keeps failing is
 *  logged once per failure, not on every page open that names it. */
const failing = new Map<string, string>();

/** Another wiki's index, or null when building it throws (EACCES, a stale
 *  mount): a page depends on its own wiki only, so that wiki's paths stay
 *  plain code and the page still opens. */
async function targetIndex(
  e: CrossWikiRegistryEntry,
  getIndex: (root: string) => Promise<WikiIndex | null>,
): Promise<WikiIndex | null> {
  try {
    const index = await getIndex(e.root);
    failing.delete(e.root);
    return index;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (failing.get(e.root) !== error) {
      failing.set(e.root, error);
      log.warn("cross-wiki: the index of {wiki} failed; its paths stay plain code: {error}", { wiki: e.name, root: e.root, error });
    }
    return null;
  }
}

/** Each registered wiki's root tail and its normalized aliases. */
async function spellingParts(
  registry: readonly CrossWikiRegistryEntry[],
  now: number,
  readerText?: (root: string) => Promise<string | null>,
): Promise<Map<string, { tail: string; aliases: string[] }>> {
  const tails = rootTails(registry);
  const out = new Map<string, { tail: string; aliases: string[] }>();
  for (const e of registry) {
    const raw = readerText ? rootAliasesFromReaderText(await readerText(e.root)) : await rootAliasesOf(e.root, now);
    const aliases = raw.map(normalizeSpelling).filter(Boolean);
    out.set(e.name, { tail: normalizeSpelling(tails.get(e.name)!), aliases });
  }
  return out;
}

/** Every registered wiki's root spellings: its root's tail, then its aliases. */
export async function crossWikiSpellings(
  registry: readonly CrossWikiRegistryEntry[],
  now: number = Date.now(),
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const [name, { tail, aliases }] of await spellingParts(registry, now)) {
    out.set(name, [...new Set([tail, ...aliases].filter(Boolean))]);
  }
  return out;
}

/** `rootTail`: the root and its tail, when the tail must name the root (D8);
 *  omitted, every spelling takes any prefix. */
export function targetFromIndex(
  wiki: string,
  spellings: readonly string[],
  index: WikiIndex,
  rootTail?: CrossWikiTarget["rootTail"],
): CrossWikiTarget {
  return {
    wiki,
    spellings,
    ...(rootTail ? { rootTail } : {}),
    page: (rel) => {
      const meta = index.resolveRelPath(rel);
      return meta ? { relPath: meta.relPath, title: displayTitleOf(meta) } : undefined;
    },
  };
}

/**
 * The targets for one page: every wiki in `registry` but the page's own whose
 * spelling occurs in `text` (the page's markdown, frontmatter included, so a
 * `sister:` path counts). `text: null` takes every other wiki: the lint and
 * the sweep read a whole wiki, not one page.
 */
export async function crossWikiTargets(opts: {
  registry: readonly CrossWikiRegistryEntry[];
  /** The page's own wiki root; a path into it is not a cross-wiki path. */
  ownRoot: string;
  text: string | null;
  getIndex?: (root: string) => Promise<WikiIndex | null>;
  /** The page lookup per wiki, in place of its index (`work-plans.ts` reads
   *  the files themselves); null leaves the wiki out. */
  pageOf?: (e: CrossWikiRegistryEntry) => Promise<CrossWikiTarget["page"] | null>;
  /** A wiki root's `.wiki-reader.json` text, read for its `rootAliases` in place
   *  of the file (unmemoized): a dry run's `--config` stands in this way. */
  readerText?: (root: string) => Promise<string | null>;
}): Promise<CrossWikiTarget[]> {
  const getIndex = opts.getIndex ?? ((root: string) => getWikiIndex({ root }));
  const parts = await spellingParts(opts.registry, Date.now(), opts.readerText);
  const text = opts.text?.normalize("NFC").replace(/\\/g, "/") ?? null;
  const out: CrossWikiTarget[] = [];
  for (const e of opts.registry) {
    if (sameWikiRoot(e.root, opts.ownRoot)) continue;
    const { tail, aliases } = parts.get(e.name)!;
    const mine = [...new Set([tail, ...aliases].filter(Boolean))];
    if (text !== null && !mine.some((s) => text.includes(`${s}/`))) continue;
    // A tail that is also an alias takes any prefix, as the alias does.
    const rootTail = tail && !aliases.includes(tail) ? { tail, root: e.root } : undefined;
    if (opts.pageOf) {
      const page = await opts.pageOf(e);
      if (page) out.push({ wiki: e.name, spellings: mine, ...(rootTail ? { rootTail } : {}), page });
      continue;
    }
    const index = await targetIndex(e, getIndex);
    if (index) out.push(targetFromIndex(e.name, mine, index, rootTail));
  }
  return out;
}
