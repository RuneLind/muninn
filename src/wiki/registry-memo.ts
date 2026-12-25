/**
 * Process-wide memoized wiki registry. The pure builder lives in `registry.ts`
 * (no bot discovery, no env parsing at import) so route logic stays unit-testable;
 * this thin wrapper is the ONE place that runs `discoverAllBots()` + parses
 * `WIKI_EXTRA` and caches the result. The registry is static until restart, so
 * building it once avoids re-running discovery + re-logging config/env-validation
 * warnings on every /api/wiki request. Shared by the wiki reader routes, the
 * gardener routes (filtering to `source === "bot"`), citation enrichment, and the
 * /models overview — one memo, not four.
 */

import { discoverAllBots } from "../bots/config.ts";
import { getLog } from "../logging.ts";
import { buildWikiRegistry, resolveConfiguredPath, type WikiRegistryEntry } from "./registry.ts";
import path from "node:path";
import { isModelWikiRoot, isReadonlyWikiRoot, modelWikiRoots, readonlyWikiRoots, sameWikiRoot } from "./readonly.ts";

const log = getLog("wiki", "registry");

let cachedRegistry: WikiRegistryEntry[] | null = null;

/** The full wiki registry (bot wikis + `WIKI_EXTRA` standalone wikis), memoized.
 *  The `WIKI_READONLY_ROOTS` predicate is threaded in for the presentational
 *  `readonly` flag ONLY — every enforcement point calls `isReadonlyWikiRoot` on
 *  the root it already holds, so this memo is never the guard. */
export function getWikiRegistry(): WikiRegistryEntry[] {
  if (cachedRegistry) return cachedRegistry;
  cachedRegistry = buildWikiRegistry({
    bots: discoverAllBots(),
    extra: process.env.WIKI_EXTRA,
    isReadonlyRoot: isReadonlyWikiRoot,
  });
  // A `WIKI_READONLY_ROOTS` entry matching no registered wiki means someone
  // edited one var and not the other. It fails CLOSED for that entry (it names a
  // root nothing writes) and leaves every matching entry enforced, so this is a
  // diagnostic — but a LOUD one, because the silent reading is "the guard is on"
  // when nothing is guarded.
  //
  // It lives HERE, not in the pure builder, because the comparison has to be the
  // realpath-aware one. The builder's own normalize-only `sameRoot` warned for
  // every symlinked root — on macOS `/tmp` is a symlink to `/private/tmp`, so a
  // wiki registered at `/tmp/w` was flagged "matches no registered wiki root"
  // while its entry carried `readonly: true`: the diagnostic contradicting the
  // guard it exists to describe.
  for (const root of unmatchedReadonlyWikiRoots(cachedRegistry, readonlyWikiRoots())) {
    log.warn(
      "WIKI_READONLY_ROOTS: {root} matches no registered wiki root — nothing is guarded by that entry (check WIKI_EXTRA / a bot's wikiDir)",
      { root },
    );
  }
  // An accepted `WIKI_MODEL_ROOTS` entry no wiki is served at does nothing: no text
  // changes, and the source check of a chat answer (`src/answer-sources/`) leaves
  // the pages of that root out, as those of any closed one. Most often `WIKI_EXTRA`
  // names the root through a symlink or another real path (`~` there is expanded,
  // so it never causes this).
  for (const root of unmatchedModelWikiRoots(cachedRegistry)) {
    log.warn(
      "WIKI_MODEL_ROOTS: {root} matches no registered wiki root spelled the same way — no wiki shows the model-allowed texts for it (check WIKI_EXTRA / a bot's wikiDir)",
      { root },
    );
  }
  return cachedRegistry;
}

/** The accepted `WIKI_MODEL_ROOTS` entries no registered wiki is model-allowed
 *  through: no entry's root passes `isModelWikiRoot` and resolves to it. Drives
 *  the warn above and the `/models` Machine card's warn row. */
export function unmatchedModelWikiRoots(entries: WikiRegistryEntry[]): string[] {
  return modelWikiRoots().filter(
    (root) => !entries.some((e) => isModelWikiRoot(e.root) && path.resolve(e.root) === root),
  );
}

/** The configured read-only roots that match NO entry in this registry — the
 *  drift between `WIKI_READONLY_ROOTS` and `WIKI_EXTRA`/`wikiDir`. Drives the
 *  warn above and the `/models` Machine card's matched-vs-unmatched split, so
 *  the log line and the card can never disagree about which entry is inert. */
export function unmatchedReadonlyWikiRoots(
  entries: WikiRegistryEntry[],
  roots: string[],
): string[] {
  return roots.filter((root) => !entries.some((e) => sameWikiRoot(e.root, root)));
}

/**
 * The registered wiki whose ROOT is this path — the `WIKI_DIR` env override's
 * missing half.
 *
 * `resolveWikiRequest` answers `{envOverride: true, entry: undefined}` for a bare
 * request under that variable: the override names a DIRECTORY, and the registry
 * is keyed by NAME. But the override routinely points at a root the registry
 * already holds (its own default is jarvis's `wikiDir`), and a surface that has
 * to hand a wiki NAME to its own client — the gardener gate, whose group verbs
 * refuse a request naming no wiki — then has none to hand.
 *
 * Realpath-aware through the shared `sameWikiRoot`, like every other root
 * comparison here: on macOS a `/tmp` wiki and its `/private/tmp` spelling are one
 * root. A blank path, or one no entry matches, answers `undefined` — the override
 * is then a root nothing in the registry names, which is what it says it is.
 */
export function findWikiByRoot(
  entries: WikiRegistryEntry[],
  rawRoot: string | undefined,
): WikiRegistryEntry | undefined {
  const raw = rawRoot?.trim();
  if (!raw) return undefined;
  const root = resolveConfiguredPath(raw);
  return entries.find((e) => sameWikiRoot(e.root, root));
}

/** Test-only: drop the memoized registry so a test can re-derive it from a
 *  freshly-set `WIKI_EXTRA` (mirrors `__resetWikiCacheForTest` in the store). */
export function __resetWikiRegistryForTest(): void {
  cachedRegistry = null;
}

/** Test-only: pin a fabricated registry so a route test can exercise a BOT wiki
 *  without real bot discovery (`WIKI_EXTRA` can only register standalone wikis).
 *  Cleared by {@link __resetWikiRegistryForTest}. */
export function __setWikiRegistryForTest(entries: WikiRegistryEntry[]): void {
  cachedRegistry = entries;
}
