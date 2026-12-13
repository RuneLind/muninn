/**
 * The spellings of a wiki root a containment check matches on. A leaf module
 * (node built-ins only) so a Playwright spec, loaded under Node, can reach
 * `rootForms` without `registry.ts`, whose `import.meta.dir` is Bun-only.
 * `readonly.ts` re-exports it.
 */
import path from "node:path";
import { realpathSync } from "node:fs";

/** Trailing-separator-free, `.`/`..`-free form of an absolute path. The registry
 *  and this list are both written by hand, so `~/.claude/projects/` and
 *  `~/.claude/projects` must not be two different roots. */
export function normalizeRoot(p: string): string {
  const n = path.normalize(p);
  return n.length > 1 && n.endsWith(path.sep) ? n.slice(0, -1) : n;
}

/**
 * The symlink-resolved form. A path that does not exist (yet) is resolved
 * through its deepest existing ancestor, so `/tmp/w` → `/private/tmp/w` on macOS
 * holds before `w` is created: `currentRoots()` (in `readonly.ts`) memoizes these forms on first
 * call, and a root created after that call (the bucket mirror's, which starts
 * empty) must still match its `/private/tmp` spelling. Null only when no
 * ancestor resolves. A relative path resolves against the process cwd; wiki
 * roots are absolute, since the registry and this list both go through
 * `resolveConfiguredPath`. Carried ALONGSIDE the normalized form (never instead
 * of it) for two reasons: a root configured through a symlink must still match the registry
 * entry that named the real path (`wikiWriteQueueKey` takes the same precaution
 * for the same reason), and on a case-insensitive filesystem `realpathSync`
 * returns the canonical on-disk casing — which is what makes a case-only
 * difference match there and correctly NOT match on a case-sensitive one.
 */
export function realRoot(p: string): string | null {
  const tail: string[] = [];
  let cur = p;
  for (;;) {
    try {
      const real = realpathSync(cur);
      return normalizeRoot(tail.length ? path.join(real, ...tail.reverse()) : real);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** Every spelling of one configured root we are willing to match on: the
 *  normalized form and, when it differs, the symlink-resolved one. Exported
 *  for containment checks that must agree with `sameWikiRoot` (`readonly.ts`). */
export function rootForms(resolved: string): string[] {
  const norm = normalizeRoot(resolved);
  const real = realRoot(norm);
  return real && real !== norm ? [norm, real] : [norm];
}
