/**
 * Wiki-linter watcher checker — report-only.
 *
 * A weekly sibling of the wiki-gardener that runs the lint engine
 * (`src/wiki/lint.ts`) over the bot's knowledge wiki and, when there are
 * findings, emits ONE summarizing alert pointing the reviewer at
 * `/wiki/gardener` (which hosts the Lint findings section). It NEVER writes to
 * the wiki or the DB — findings are transient, recomputed on demand.
 *
 * `runChecker` (runner.ts) passes the full `BotConfig` through, so this checker
 * only needs the bot's `wikiDir`. Like the gardener, a bot with no `wikiDir` is
 * skipped (returns []).
 */

import type { Watcher, WatcherAlert } from "../types.ts";
import type { BotConfig } from "../bots/config.ts";
import { getWikiIndex } from "../wiki/store.ts";
import { getWikiRegistry } from "../wiki/registry-memo.ts";
import type { CrossWikiRegistryEntry } from "../wiki/cross-wiki-targets.ts";
import { lintWiki, LINT_CHECKS, type LintCheck } from "../wiki/lint.ts";
import { todayOslo } from "../utils/date-hash.ts";
import { isReadonlyWikiRoot, isWikiReadonly } from "../wiki/readonly.ts";
import {
  seedLintProposals,
  DEFAULT_LINT_PROPOSAL_DEPS,
} from "../gardener/lint-proposals.ts";
import { getLog } from "../logging.ts";

const log = getLog("watchers", "wiki-linter");

/**
 * Human labels + pluralization for the one-line alert summary. `Record<LintCheck, …>`
 * so a new check cannot compile without one — an unlabelled check would alert with
 * an empty sentence ("Wiki lint:  — review at …") while findings piled up.
 */
const CHECK_SUMMARY: Record<LintCheck, { one: string; many: string }> = {
  "broken-link": { one: "broken link", many: "broken links" },
  orphan: { one: "orphan", many: "orphans" },
  "stale-updated": { one: "stale updated:", many: "stale updated:" },
  "missing-sources": { one: "missing Sources", many: "missing Sources" },
  "index-truncation": { one: "truncated wikilink", many: "truncated wikilinks" },
  "nested-annotation": { one: "nested annotation", many: "nested annotations" },
  "unrendered-fact-mark": { one: "unrendered fact mark", many: "unrendered fact marks" },
  "stem-collision": { one: "stem collision", many: "stem collisions" },
  "question-block": { one: "question block problem", many: "question block problems" },
  "question-no-lane": { one: "card in no waiting lane", many: "cards in no waiting lane" },
  "question-no-recommendation": { one: "card with no recommendation", many: "cards with no recommendation" },
  "question-no-card": { one: "open question with no card", many: "open questions with no card" },
  "role-key": { one: "unknown role key", many: "unknown role keys" },
  "case-board-labels": { one: "unusable CaseBoard attribute", many: "unusable CaseBoard attributes" },
  "effort-unknown": { one: "unknown declared effort", many: "unknown declared efforts" },
  "effort-label": { one: "misplaced effort label", many: "misplaced effort labels" },
  "log-kind": { one: "log entry with an unlisted kind", many: "log entries with an unlisted kind" },
  "plan-not-folded": { one: "shipped plan that names no durable page", many: "shipped plans that name no durable page" },
  "cross-page-id-unlinked": { one: "id from another page with no link to it", many: "ids from another page with no link to them" },
  "step-query-missing-case": { one: "step whose query lacks a case it names", many: "steps whose query lacks a case they name" },
  "cross-wiki-dead-path": { one: "dead path into another wiki", many: "dead paths into another wiki" },
  "sister-one-way": { one: "one-way sister: twin", many: "one-way sister: twins" },
  "ledger-row-state": { one: "PR ledger row with no readable state", many: "PR ledger rows with no readable state" },
  "plan-no-ledger": { one: "plan with two or more PRs and no PR ledger", many: "plans with two or more PRs and no PR ledger" },
  "chain-close-conflict": { one: "contradicted «Lukker» close", many: "contradicted «Lukker» closes" },
  "chart-table": { one: "chart table problem", many: "chart table problems" },
  "rule-tree": { one: "rule tree problem", many: "rule tree problems" },
  glossary: { one: "glossary problem", many: "glossary problems" },
  "text-diagram": { one: "text drawing", many: "text drawings" },
  "diagram-svg": { one: "diagram picture problem", many: "diagram picture problems" },
  "steps-focus": { one: "step naming an unknown focus id", many: "steps naming unknown focus ids" },
  "system-map": { one: "system map table problem", many: "system map table problems" },
  story: { one: "story problem", many: "story problems" },
  "try-rule": { one: "problem in a rule to try", many: "problems in rules to try" },
  "question-visit": { one: "problem in a card's visit", many: "problems in cards' visits" },
  "system-map-drift": { one: "system map drift", many: "system map drifts" },
  "same-work-no-link": { one: "unlinked pair", many: "unlinked pairs" },
  "series-unnamed": { one: "unnamed series", many: "unnamed series" },
  "series-inconsistent": { one: "inconsistent series", many: "inconsistent series" },
  "draft-lane-stale": { one: "stale draft lane", many: "stale draft lanes" },
  "loose-sql": { one: "page with loose SQL", many: "pages with loose SQL" },
  "case-table": { one: "case table without a CaseBoard", many: "case tables without a CaseBoard" },
  "long-page-no-fold": { one: "long page with no Fold", many: "long pages with no Fold" },
  "decision-first-sentence": { one: "long decision first sentence", many: "long decision first sentences" },
  "status-row-long": { one: "long status row", many: "long status rows" },
  "status-tones": { one: "status tones entry", many: "status tones entries" },
  "status-tile-long": { one: "long tile value", many: "long tile values" },
  "missing-tldr": { one: "page with no In short box", many: "pages with no In short box" },
  "tldr-no-more": { one: "In short box with no More", many: "In short boxes with no More" },
  "state-outside-home": { one: "state line outside its home", many: "state lines outside their home" },
  "state-not-owner": { one: "state of a key another page owns", many: "states of keys other pages own" },
  "state-owns-unread": { one: "owns: entry that names no key", many: "owns: entries that name no key" },
  "component-value": { one: "component value that falls back", many: "component values that fall back" },
  "component-attr": { one: "dropped component attribute", many: "dropped component attributes" },
  "check-placement": { one: "misplaced or malformed check", many: "misplaced or malformed checks" },
  "page-chain": { one: "page chain that is not a list of links", many: "page chains that are not lists of links" },
  "status-line": { one: "stale status line", many: "stale status lines" },
  "genre-missing": { one: "report page with no genre", many: "report pages with no genre" },
  "genre-picture": { one: "genre picture missing from the first screen", many: "genre pictures missing from the first screen" },
};

/** Iterates the ENGINE's own list, never a re-typed order: `summarizeCounts` walks
 *  the checks, not the label map, so a hand-maintained copy missing a new check
 *  produced the empty sentence even with the map above fully typed. */
function summarizeCounts(counts: Record<LintCheck, number>): string {
  const parts: string[] = [];
  for (const check of LINT_CHECKS) {
    const n = counts[check];
    if (n <= 0) continue;
    const label = CHECK_SUMMARY[check]!;
    parts.push(`${n} ${n === 1 ? label.one : label.many}`);
  }
  return parts.join(", ");
}

/** The one seam this checker writes through, injectable so a test can assert
 *  THAT it ran — the seeder's answer is counts, and every outcome it can report
 *  on a clean wiki is zero. */
export interface WikiLinterDeps {
  seed: typeof seedLintProposals;
  /** The wikis checks 31-32 read; absent ⇒ `getWikiRegistry()`. A test names
   *  its own: the real registry holds every bot wiki on the machine. */
  registry?: () => readonly CrossWikiRegistryEntry[];
}

export async function checkWikiLinter(
  watcher: Watcher,
  botConfig: BotConfig,
  deps: WikiLinterDeps = { seed: seedLintProposals },
): Promise<WatcherAlert[]> {
  const name = botConfig.name;
  if (!botConfig.wikiDir) {
    log.warn("Wiki-linter: bot \"{name}\" has no wikiDir configured — skipping", {
      botName: name,
      name,
    });
    return [];
  }

  const index = await getWikiIndex({ root: botConfig.wikiDir });
  if (!index) {
    log.warn("Wiki-linter: wiki not readable for \"{name}\" — skipping", { botName: name, name });
    return [];
  }

  const { findings, counts } = await lintWiki(index, { crossWiki: { registry: (deps.registry ?? getWikiRegistry)() } });

  // Check 8's findings carry a FIX, so the weekly pass also seeds the review
  // gate with them — the one thing this watcher writes, and only to the DB.
  //
  // Both read-only mechanisms refuse first: the mini must never fill the gate
  // with rows only the write owner can apply. A group already proposed — in any
  // status, a dismissal's `rejected` rows included — is skipped by the seeder,
  // so a weekly re-run does not re-propose what a reviewer said no to.
  //
  // **It runs even when this pass has NOTHING to propose, and before the
  // clean-wiki return.** The seeder's first rule is the SELF-HEAL, which retires
  // every live group whose key no current finding mints — so a wiki
  // whose fixable findings have all been fixed is EXACTLY the state where every
  // live group is superseded. The first cut skipped the call on
  // `fixable.length === 0` and claimed the opposite ("nothing that could have
  // superseded a live group either"), which left those cards live forever. The
  // cost of being wrong the other way is one indexed read per wiki per week.
  const fixable = findings.filter((f) => f.fix);
  if (isWikiReadonly() || isReadonlyWikiRoot(botConfig.wikiDir)) {
    log.info("Wiki-linter: read-only, not seeding lint proposals for \"{name}\"", {
      botName: name,
      name,
    });
  } else {
    try {
      const seeded = await deps.seed(fixable, {
        ...DEFAULT_LINT_PROPOSAL_DEPS,
        wikiDir: botConfig.wikiDir,
        wikiName: name,
        push: botConfig.wikiAutoCommit?.push ?? true,
      });
      if (seeded.proposed > 0 || seeded.staled > 0) {
        log.info(
          "Wiki-linter: proposed {proposed} lint fix group(s) ({rows} rows), retired {staled}, {claimed} page-claimed for \"{name}\"",
          {
            botName: name,
            name,
            proposed: seeded.proposed,
            rows: seeded.rows,
            staled: seeded.staled,
            claimed: seeded.claimed,
          },
        );
      }
    } catch (err) {
      // Best-effort: a seeding failure must never cost the report itself.
      log.warn("Wiki-linter: seeding lint proposals failed for \"{name}\": {error}", {
        botName: name,
        name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // An `info` finding is a suggestion: it stays on /wiki/gardener and never
  // reaches the alert, its count or its sentence.
  const alerting = findings.filter((f) => f.severity !== "info");
  if (alerting.length === 0) {
    log.info("Wiki-linter: no actionable findings for \"{name}\" ({info} info)", {
      botName: name,
      name,
      info: findings.length,
    });
    return [];
  }
  const alertCounts = { ...counts };
  for (const f of findings) if (f.severity === "info") alertCounts[f.check]--;

  const summary = `Wiki lint: ${summarizeCounts(alertCounts)} — review at /wiki/gardener`;
  log.info("Wiki-linter: {count} finding(s) for \"{name}\"", {
    botName: name,
    name,
    count: alerting.length,
  });

  // Per-run-stable dated id: at most one lint alert per day (a same-day re-run
  // dedups by id), a new report each subsequent weekly fire. The runner skips
  // content-hash dedup for this type so an identical count next week still
  // notifies (this type is on `dedupContentHash`'s per-type skip list in runner.ts).
  return [
    {
      id: `wiki-lint-${todayOslo(Date.now())}`,
      source: "wiki-linter",
      summary,
      urgency: "low",
    },
  ];
}
