/**
 * The `/wiki/gardener` lint group labels. Pure and DOM-free so a test can load
 * it (`wiki-gardener-browser.ts` touches `document` at import time).
 */
// TYPE-ONLY: a value import from the lint engine would drag `node:path` + `Bun.file`
// into the browser bundle. The limits module is dependency-free.
import type { LintCheck } from "../../../wiki/lint.ts";
import { DRAFT_LANE_MAX_DAYS } from "../../../wiki/lint-drift-limits.ts";

// Grouped display order + labels. `Record<LintCheck, string>` so a check added to
// the engine cannot compile without a label here — `renderLint` iterates THIS map,
// so an unlabelled check renders nothing at all, findings and count included.
export const LINT_LABELS: Record<LintCheck, string> = {
  "broken-link": "Broken links",
  orphan: "Orphan pages",
  "stale-updated": "Unusable updated: (missing / unparseable / future)",
  "missing-sources": "Missing sources",
  "index-truncation": "Truncated wikilinks (unclosed [[)",
  "nested-annotation": "Markup nested inside a wikilink",
  "unrendered-fact-mark": "Fact-check marks that render as literal markup",
  "stem-collision": "Same-stem pages (one is hidden from the wiki)",
  "question-block": "Question blocks the DecisionLog cannot close",
  "question-no-lane": "Open question cards no waiting lane holds",
  "question-no-recommendation": "Open question cards with no recommendation",
  "question-no-card": "Open questions on a live plan with no card",
  "role-key": "Lane roles and question targets outside roleKeys",
  "case-board-labels": "<CaseBoard labels=> entries that name no case status",
  "effort-unknown": "effort: values that name no effort in the work map",
  "effort-label": "effort_label: values no effort reads (a second label, no effort:, or another effort's name)",
  "log-kind": "log.md entries whose kind is outside logKinds",
  "plan-not-folded": "Shipped plans that name no durable page (folded_into)",
  "cross-page-id-unlinked": "Ids another page defines, named with no link to it",
  "step-query-missing-case": "Next-move steps whose query card lacks a case they name",
  "cross-wiki-dead-path": "Paths into another wiki that name no page there",
  "sister-one-way": "sister: twins whose own sister: does not name the page back",
  "ledger-row-state": "PR ledger rows the strip cannot read a state from",
  "plan-no-ledger": "Plans with two or more PRs and no PR ledger on the page",
  "chain-close-conflict": "Decisions whose «Lukker» the question's own close contradicts",
  "chart-table": "<Chart> tables the chart cannot draw, or draws with a note",
  "rule-tree": "<RuleTree> lists the tree cannot read: untoned outcomes, cases on two leaves",
  glossary: "<Glossary> lists with no term, a term twice, or an item with no term",
  "text-diagram": "Drawings in plain code fences that a mermaid diagram could draw",
  "diagram-svg": "<Diagram> and <Steps> files and pictures that are missing, empty, drop parts, or use unstyled classes",
  "steps-focus": "<Steps> steps naming a focus id the diagram does not define",
  "system-map": "<SystemMap> edge tables the map cannot read: no From/To, an unknown status, a wrong row with no evidence",
  story: "<Story> tables the reader cannot draw: a path with an unknown step, too many steps or cases, a name too long",
  "try-rule": "<TryRule> tables the reader cannot draw: a rule that does not give an example, a number no example tries, a row it cannot read",
  "question-visit": "Visits in <Question> cards the reader shows as a table (a step naming no row, a wrong count or total, a second visit), and needs that are no row",
  "system-map-drift": "<SystemMap> rows that disagree with the repos pages' links, and names that resolve to no page",
  "same-work-no-link": "Same work, no link between the pages",
  "series-unnamed": "Linked pages that declare no series:",
  "series-inconsistent": "Half-written series: (spelling, label, or a missing member)",
  "draft-lane-stale": `Draft lanes older than ${DRAFT_LANE_MAX_DAYS} days`,
  "loose-sql": "SQL fences outside a <Query>",
  "case-table": "Case tables with statuses and no <CaseBoard>",
  "long-page-no-fold": "Long pages with no <Fold>",
  "decision-first-sentence": "DecisionLog first sentences over 160 chars",
  "status-row-long": "<StatusRows> rows over 160 chars",
  "status-tones": "<StatusRows> tones entries it cannot use",
  "status-tile-long": "<StatusRows> tiles with a first part over 24 chars",
  "missing-tldr": "Pages with no In short box (<Tldr>) under the title",
  "tldr-no-more": "In short boxes with no <More>",
  "state-outside-home": "PR, release or Jira state written outside its home",
  "state-not-owner": "State of a key another page owns",
  "state-owns-unread": "owns: entries that name no key",
  "component-value": "Component values the renderer falls back on",
  "component-attr": "Component attributes the renderer drops",
  "check-placement": "<Check> tags that are malformed or not the last thing on a you step's first line",
  "page-chain": "<PageChain> bodies that are not a list of page links",
  "status-line": "Status words beside a plan link that disagree with its plan_status",
  "genre-missing": "Live report pages with no genre: key",
  "genre-picture": "Report pages whose first screen lacks their genre's picture, or whose genre: is not a slug",
};

/** A group's heading: its label, plus `(info)` when every finding in it carries
 *  `severity: "info"` — the suffix is read off the findings, never the label. */
export function lintGroupLabel(check: LintCheck, findings: readonly { severity?: "info" }[]): string {
  const info = findings.length > 0 && findings.every((f) => f.severity === "info");
  return info ? `${LINT_LABELS[check]} (info)` : LINT_LABELS[check];
}
