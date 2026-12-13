/**
 * D4's placement check for a quiz bank (plan muninn-fag-quiz, P1). Node
 * built-ins only, through `root-forms.ts`: `scripts/preview-role.ts` imports
 * it, and Playwright specs import that script under Node, where `registry.ts`
 * (`import.meta.dir`) does not load.
 */
import path from "node:path";
import { rootForms } from "../root-forms.ts";

/**
 * D4: a bank lives beside the wiki, never in it, or its unconfirmed keys and
 * distractors reach the page list, the index and every model reader. Why
 * `bankDir` may not be served, or null. Refused at or under any of `wikiRoots`,
 * except under a dot-folder directly below a root named in `mirrorRoots`
 * (`WIKI_BUCKET_MIRRORS`): the pod's `<mirror>/.quiz`, whose only writer is the
 * mirror. A laptop root is a git-tracked wiki, where a `.quiz/` would be
 * committed and synced with it. Compared in every spelling {@link rootForms}
 * gives, so a symlinked path is the root it names.
 */
export function quizBankPlacementProblem(
  bankDir: string,
  wikiRoots: readonly string[],
  mirrorRoots: readonly string[] = [],
): string | null {
  const banks = rootForms(path.resolve(bankDir));
  const mirrors = new Set(mirrorRoots.flatMap((m) => rootForms(path.resolve(m))));
  for (const root of wikiRoots) {
    for (const r of rootForms(path.resolve(root))) {
      for (const b of banks) {
        const rel = path.relative(r, b);
        if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
        if (rel !== "" && mirrors.has(r) && rel.split(path.sep)[0]!.startsWith(".")) continue;
        return "the quiz bank is inside a wiki root: move it beside the wiki (only a bucket-mirror root may hold it in a dot-folder directly below the root)";
      }
    }
  }
  return null;
}
