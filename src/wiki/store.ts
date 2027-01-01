/**
 * Knowledge-wiki read side — scans the huginn-jarvis Obsidian wiki on disk and
 * builds an in-memory index: page metadata (frontmatter), outgoing links
 * ([[wikilinks]] + relative markdown links), and inverted backlinks, keyed by
 * relPath. Powers the dashboard `/wiki` reader page.
 *
 * Like `src/summaries/author-scores.ts`, the wiki is a sibling-checkout file
 * dependency: default path `../huginn/huginn-jarvis/data/wiki` relative to the
 * muninn repo root, overridable with `WIKI_DIR`. A missing/unreadable directory
 * degrades to null (one warn, not one per request) — the page then shows an
 * empty state instead of taking the dashboard down.
 */

import { parsePrGrammar, type PrGrammar } from "./pr-grammar.ts";
import { parseKeyKinds, type KeyKind } from "./key-kinds.ts";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { readdir, stat } from "node:fs/promises";
import { getLog } from "../logging.ts";
import { changed } from "../utils/log-on-change.ts";
import { resolveServingProfile, resolveWikiAnswerConfig } from "../config.ts";
import type { AnswerGroups } from "../format/question.ts";
import { wikiToolsRegistered } from "../dashboard/route-groups.ts";
import {
  folderTypeOf,
  isMetaStem,
  pageStemOf,
  sanitizeColorToken,
} from "./core/wiki-filter.ts";
import {
  parseActivityWeights,
  type ActivityWeights,
} from "../dashboard/views/components/wiki-activity-rank.ts";
import { parseCullLabels, type CullLabels } from "../dashboard/views/components/wiki-cull-view.ts";
import { parseQuestionLanguage, type QuestionLanguage } from "../format/question-labels.ts";
import { parseDefaultLens, parseIdLabels, type IdLabels, type StoredLens } from "../format/reader-lens.ts";
import { parseRoleKeys } from "../format/lane-roles.ts";
import { parseStatePhrases, type StatePhrasesConfig } from "../format/state-phrases.ts";
import { parseLogKinds, type LogKindsConfig } from "./lint-log-kind.ts";
import { parseFoldCheck, type FoldCheckConfig } from "./lint-fold.ts";
import {
  ATTR_RE,
  COMPONENT_TAG_SOURCE,
  inProtectedRegion,
  markdownCodeRegions,
  parseBlocks,
} from "../format/markdown-ast.ts";
import { linksAndImages, replaceLinksOutsideCode, replaceWholeLinks, replaceWikilinkInners } from "../format/linear-scan.ts";
import { diagramSiblingRelPath, pageFileRefKinds } from "../format/query-block.ts";
import { parseEmbedAttrs, resolveEmbedRelPath } from "../format/embed.ts";
import { buildWikiGitDates, type MetadataFilterOutcome, type TouchRecord } from "./git-dates.ts";
import { isLivingPage, resolveStatusLineHits, statusLineCandidates, type StatusLineCandidate, type StatusLineHit } from "./stale.ts";
import { isMarkdownWikiPath, splitFrontmatter } from "./page-text.ts";
import { normalizeSpelling } from "./cross-wiki.ts";
import { isReadonlyWikiRoot, WIKI_READONLY_ROOTS_ENV } from "./readonly.ts";
import { normalizeJiraKey } from "./provenance.ts";
import { normalizeRelPath } from "./rel-path.ts";
import { aliasTopDirs, aliasWorkedPaths } from "./alias-ref.ts";
import { extractWikilinks } from "./wikilinks.ts";
import { readFrontmatterLists, readStringScalar, resolveRelatedEntries, type RelatedEntry } from "./frontmatter-lists.ts";
import { extractNextMoves, waitOwnerFrom, waitsOnOwner } from "./next-moves.ts";
import {
  inferIssues,
  parseTrackersConfig,
  type IssueKeyEntry,
  type IssueRef,
  type TrackerConfig,
} from "./trackers/index.ts";
import { buildIssueKeyIndex } from "./trackers/rows.ts";
import {
  kickWorkedLedgerRefresh,
  normalizeWorkedPath,
  workedLedgerFor,
} from "./worked-ledger.ts";
import { kickWorkSessionsRefresh, workSessionsFor, workSessionsIdentityFor } from "./work-sessions.ts";
import { computeWorkFocus, type IndexWork, type PageWork, type WorkPageInput } from "./work-focus.ts";
import { buildWorkEvidence } from "./work-evidence.ts";
import { parseWorkMapReaderConfig, type WorkMapKind } from "./work-map/kind.ts";
import { parseWhatsNewReaderConfig, type WhatsNewMode } from "./whats-new-config.ts";
import { loggedError } from "../observability/logged-error.ts";

const log = getLog("wiki", "store");

/**
 * A wiki page's type. The reader ships a built-in five-type ontology
 * (source/concept/entity/analysis/note) plus `explainer` for standalone `.html`,
 * but a wiki can introduce its own type strings via an optional `.wiki-reader.json`
 * (`typeMap`/`typeLabels`) — mimir's folders (projects/plans/archive/…) ARE its
 * ontology. So the field is a plain `string`; the values above are just the
 * defaults `typeFromFrontmatter` falls back to and the labels the reader ships.
 */
export type WikiPageType = string;

/**
 * Optional per-wiki type ontology, read from `.wiki-reader.json` at the wiki root.
 * `typeMap` maps a first-path-segment (folder) to a page type; `typeLabels` gives
 * a human label for a (usually custom) type. Both default to `{}` — an absent or
 * malformed file degrades to the built-in five-type behavior (never offline).
 */
export interface WikiReaderConfig {
  typeMap: Record<string, string>;
  typeLabels: Record<string, string>;
  /**
   * Optional glob allow-list scoping the SCAN, relative to the wiki root.
   * Absent/empty ⇒ scan everything the standard filters leave (today's
   * behaviour, byte-identical). Present ⇒ a page is kept when it matches ANY
   * entry (union, not intersection — an all-must-match rule has no useful
   * spelling for "these two subtrees").
   *
   * Entries are normalized: surrounding whitespace trimmed, a leading `./`
   * stripped (a `./`-prefixed glob is the same intent as the bare one, and
   * `Bun.Glob` matches the scan's relative paths, which carry no `./`, so the
   * prefixed spelling would match nothing while looking correct), and blank
   * entries dropped rather than invalidating the whole list.
   *
   * It exists for a root muninn does not own the layout of: `~/.claude/projects`
   * holds 289 markdown files under per-project `memory/` dirs worth reading, plus
   * a growing pile of `<uuid>/session-memory/summary.md` and
   * `tool-results/artifact-*.html` strays that would otherwise arrive as ten
   * identically-named `summary` pages.
   *
   * **This is cosmetics, and that is why it may live in this file** while the
   * read-only guard may not: losing the config re-admits the strays, which is
   * visible and harmless, whereas a guard that degrades to absent degrades to
   * writable. See `WIKI_READONLY_ROOTS` in `readonly.ts`.
   */
  include: string[];
  /**
   * Frontmatter keys tried, in order, as the page title when the page carries no
   * `title:`. Absent/empty ⇒ today's behaviour byte-for-byte (a title-less page
   * is titled by its filename stem). Dotted keys work, since they are just keys
   * in the parsed map (`"metadata.name"`).
   *
   * Opt-in per wiki rather than a global `name:` fallback for a measured reason:
   * `~/.claude/projects` files carry `name:` and no `title:` (155 of 289 differ
   * from the stem; a 156th carries `name: ""` and keeps the stem), but so do 7
   * pages spread across the five other registered roots — two of them
   * melosys-kode-wiki archive plans whose `name:` drops the date prefix the
   * filename carries. A global fallback would retitle those and,
   * because `buildWikiIndex` registers `meta.title` into `byKey`, quietly change
   * what a `[[wikilink]]` in someone else's wiki resolves to. Opt-in makes the
   * blast radius on a wiki that does not ask for it exactly zero.
   */
  titleFrom: string[];
  /**
   * Type given to a page no other rule typed — it replaces the final `note`
   * fallback in {@link typeFromFrontmatter}, and ONLY that fallback: an authored
   * `type:`/`metadata.type:`, a `typeMap` folder hit and the four standard folder
   * names all still win ahead of it. Absent/blank ⇒ `note`, i.e. today's
   * behaviour byte for byte.
   *
   * It exists because `note` is one of two types `atlas.ts` refuses a column
   * (`EXCLUDED_TYPES`), so an untyped page is invisible on the Atlas tab and
   * indistinguishable from every other untyped page on the type facet. On the
   * `memory` wiki that is 32 pages: the 30 per-project `MEMORY.md` hubs (no
   * frontmatter at all) plus two strays. Naming them something the wiki chooses
   * — `memory-index` — buys them a facet bucket and an Atlas column; naming them
   * `note` buys nothing.
   */
  defaultType: string;
  /**
   * Display labels for the wiki's first-path-segment folders — the folder facet's
   * option text and the disambiguator {@link stemDisplayTitle} prefixes a
   * colliding stem with. `{}` ⇒ folders render under their own names.
   *
   * For a wiki muninn does not own the layout of: `~/.claude/projects`' folders
   * are Claude Code's mangled project dirs
   * (`-Users-rune-source-private-muninn`), which are unreadable as facet options
   * and useless as a disambiguator. Entries here are exact folder names; folders
   * with no entry fall back to {@link deriveFolderLabels}' common-prefix strip.
   */
  folderLabels: Record<string, string>;
  /**
   * How this wiki names the PROJECT a page belongs to — the declaration behind
   * {@link resolveProject} and the reader's Project facet. `null` ⇒ no rule ⇒
   * every page's `project` is undefined and the listing's `projects` map is `{}`,
   * which is what any wiki shipping no `project` key gets.
   *
   * A wiki's project structure lives in its LAYOUT, and no two wikis spell it the
   * same way, so muninn learns it from this declaration and never from a
   * hardcoded folder name. Every sub-field is optional and independently
   * validated: a wrong-typed sub-field is warned about and DROPPED (the rest of
   * the rule stands), while a `project` that isn't an object at all drops the
   * whole rule — the same validate-warn-degrade shape as `typeMap`/`include`
   * above. Per-field rather than whole-rule because the fields are independent
   * rules, not one setting: a typo'd `aliases` should not silently retire the
   * folder rules that were working.
   */
  project: WikiProjectRule | null;
  /**
   * Weights for the page rail's **Activity** ranking — how loudly a newly
   * created page, and a change to an old or much-linked one, count. Always a
   * COMPLETE set: a wiki declaring no `activity` block, a partial one, or a bad
   * value for one knob gets {@link DEFAULT_ACTIVITY_WEIGHTS} in its place, so no
   * consumer has to merge. See {@link parseActivityWeights} for the per-knob
   * validate-warn-degrade rule and `wiki-activity-rank.ts` for what each does.
   */
  activity: ActivityWeights;
  /**
   * The issue trackers this wiki's pages refer to (`src/wiki/trackers/`). Empty
   * on every wiki whose file declares none — and then no page carries `issues`,
   * so stamped `jira:` lines keep exactly today's facet and strip behaviour.
   * Optional so hand-built configs stay valid; `readWikiReaderConfig` always
   * sets it.
   */
  trackers?: TrackerConfig[];
  /**
   * The words the reader uses for a culled page (`cullLabels`): the rail
   * toggle, the banner prefix, the marker and the successor lead-in. Always
   * RESOLVED — each field validated on its own and the default standing in for
   * a missing or bad one ({@link parseCullLabels}). Optional so hand-built
   * configs stay valid; `readWikiReaderConfig` always sets it.
   */
  cullLabels?: CullLabels;
  /**
   * The language an answer card's labels use (`language`: `en` or `no`,
   * default `en`) — "Stilt til" and "Åpent" on a Norwegian wiki. A bad value
   * warns and falls back to `en`. Optional so hand-built configs stay valid;
   * `readWikiReaderConfig` always sets it.
   */
  language?: QuestionLanguage;
  /**
   * How pages in OTHER wikis spell this wiki's root in a path (`rootAliases`):
   * `["huginn-nav/wiki"]` makes `huginn-nav/wiki/concepts/X.md` a path into
   * this wiki wherever its root lies on the serving machine (`cross-wiki.ts`).
   * `/`-separated, no leading or trailing `/`. The registered root's own tail
   * is always a spelling; this adds to it. Absent ⇒ none. A value that is not
   * a list of strings warns and is ignored.
   */
  rootAliases?: string[];
  /**
   * The full names of the page's ids (`idLabels`, D12): prefix letters →
   * `{one, other}`, e.g. `{"D": {"one": "Beslutning", "other": "beslutninger"}}`.
   * `{}` ⇒ ids show bare. A bad entry warns and is dropped. Optional so
   * hand-built configs stay valid; `readWikiReaderConfig` always sets it.
   */
  idLabels?: IdLabels;
  /**
   * The lens a viewer with no stored choice opens this wiki in (`defaultLens`:
   * `overview` or `all`, aliases `oversikt`/`alt`). `WIKI_DEFAULT_LENS` beats
   * it (D24). Null ⇒ All. `agent` is refused: a default never starts the
   * Agent lens.
   */
  defaultLens?: StoredLens | null;
  /**
   * The role keys a `<Lane role=>` and a role entry in `to=`/`questions_to:`
   * may name (`roleKeys`, D32): `WIKI_ANSWER_GROUPS` keys with no members and
   * no idents. The linter checks against it and «Se som rolle» lists it. A bad
   * entry warns and is dropped. Optional so hand-built configs stay valid;
   * `readWikiReaderConfig` always sets it.
   */
  roleKeys?: string[];
  /**
   * The state lint's words (`statePhrases`, living-facts D10): `{phrases,
   * taskWords}`. Null ⇒ the two state checks do not run. A malformed block
   * warns and is null; a bad entry warns and is dropped
   * ({@link parseStatePhrases}). Optional so hand-built configs stay valid;
   * `readWikiReaderConfig` always sets it.
   */
  statePhrases?: StatePhrasesConfig | null;
  /** The kinds a `log.md` entry may carry (`logKinds`, lint check 27). Null or
   *  absent ⇒ the check does not run. */
  logKinds?: LogKindsConfig | null;
  /** The day from which a shipped plan must name its durable page
   *  (`foldCheck`, lint check 28). Null or absent: not checked. */
  foldCheck?: FoldCheckConfig | null;
  /**
   * The heading names whose sections the `system-map-drift` lint reads for
   * links between `repos/` pages (`systemMapLinkHeadings`). Undefined ⇒ the
   * default list (`SYSTEM_MAP_LINK_HEADINGS_DEFAULT`, `lint-system-map.ts`).
   * A set list REPLACES the default. A bad entry warns and is dropped; a list
   * left empty warns and is ignored.
   */
  systemMapLinkHeadings?: string[];
  /**
   * The work map's kind for this wiki (`workMap: {"kind": "themes"}`,
   * `work-map/kind.ts`). Absent ⇒ `work`. A bad block or kind warns and reads
   * as `work`. Optional so hand-built configs stay valid;
   * `readWikiReaderConfig` always sets it.
   */
  workMap?: { kind: WorkMapKind };
  /**
   * Which digest the What's new card builds (`whatsNew: {"mode": "batch"}`,
   * `whats-new-config.ts`). Absent ⇒ `default`. A bad block or mode warns and
   * reads as `default`. Optional so hand-built configs stay valid;
   * `readWikiReaderConfig` always sets it.
   */
  whatsNew?: { mode: WhatsNewMode };
  /**
   * How the wiki's short PR forms resolve (`prGrammar`, living facts PR 3b,
   * `pr-grammar.ts`): the owner, the aliases and the `noProd` repos. Null or
   * absent ⇒ the live chips mark only owner-qualified forms (a pull URL,
   * `owner/repo#n`). A bad field warns and is dropped.
   */
  prGrammar?: PrGrammar | null;
  /**
   * Key kinds the `trackers` cannot express (`keys: [{name, pattern}]`,
   * `key-kinds.ts`), e.g. case numbers `MEL-\d+`. They classify a key's kind
   * on the mentions route and never gate a search. A bad entry warns and is
   * dropped. Optional so hand-built configs stay valid.
   */
  keys?: KeyKind[];
  /**
   * Discuss (mimir plan muninn-wiki-discuss): `"discuss": {"handoff": true}`
   * offers «Ask Claude Code» in the reader, which copies a prompt naming the
   * page's path and the passage's lines. Absent ⇒ off. A bad block or value
   * warns and reads as off. Cosmetic, so it may live here: losing the file
   * hides two controls that call no model.
   *
   * `"repos": [...]` lists the repos the wiki agent (P2b) may read a snapshot
   * of, by name (`DECISION_TRIAGE_REPO_ROOTS` finds the checkout). It fails
   * closed: absent, malformed or a file that does not parse puts no repo in
   * reach.
   */
  discuss?: { handoff: boolean; repos?: string[] };
}

/** `.wiki-reader.json`'s `discuss` block: `{handoff: boolean, repos?: string[]}`,
 *  else off with a warning. `repos` keeps only safe repo names; a bad list
 *  warns and is dropped (no repo in reach). */
export function parseDiscussReaderConfig(raw: unknown): { handoff: boolean; repos?: string[]; warning?: string } {
  if (raw === undefined) return { handoff: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { handoff: false, warning: "is not an object — ignoring it" };
  const o = raw as Record<string, unknown>;
  const warnings: string[] = [];
  let repos: string[] | undefined;
  if (o.repos !== undefined) {
    if (!Array.isArray(o.repos)) warnings.push("repos is not a list of repo names — no repo is in reach");
    else {
      repos = [];
      for (const r of o.repos) {
        if (typeof r === "string" && /^[\w.-]+$/.test(r.trim()) && r.trim() !== "." && r.trim() !== "..") {
          if (!repos.includes(r.trim())) repos.push(r.trim());
        } else warnings.push(`repos entry ${JSON.stringify(r)} is not a repo name — dropped`);
      }
    }
  }
  const h = o.handoff;
  let handoff = false;
  if (h !== undefined && typeof h !== "boolean") warnings.push("handoff is not true or false — ignoring it");
  else handoff = h === true;
  return { handoff, ...(repos ? { repos } : {}), ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
}

/** A heading's text with one trailing parenthetical dropped, trimmed:
 *  «External integrations (all mocked)» → «External integrations». Here, not
 *  in `lint-system-map.ts` (which re-exports it), so the parse below can use it
 *  without an import cycle. */
export function linkHeadingName(text: string): string {
  return text.trim().replace(/\s*\([^()]*\)\s*$/, "").trim();
}

/** `systemMapLinkHeadings`: a list of non-blank strings, trimmed. Undefined
 *  when absent or null, not a list, or empty after the bad entries are dropped.
 *  An entry with no name left once its parenthetical is dropped («(mock)»)
 *  is a bad entry: it would match every heading that is only a parenthetical. */
export function parseSystemMapLinkHeadings(raw: unknown): { headings: string[] | undefined; warnings: string[] } {
  if (raw === undefined || raw === null) return { headings: undefined, warnings: [] };
  if (!Array.isArray(raw)) return { headings: undefined, warnings: ["is not a list of heading names — using the default"] };
  const warnings: string[] = [];
  const headings: string[] = [];
  for (const h of raw) {
    if (typeof h !== "string" || !h.trim()) {
      warnings.push(`entry ${JSON.stringify(h)} is not a heading name — dropped`);
      continue;
    }
    if (!linkHeadingName(h)) {
      warnings.push(`entry ${JSON.stringify(h)} names no heading once its parenthetical is dropped — dropped`);
      continue;
    }
    if (!headings.includes(h.trim())) headings.push(h.trim());
  }
  if (headings.length === 0) return { headings: undefined, warnings: [...warnings, "names no heading — using the default"] };
  return { headings, warnings };
}

/**
 * A wiki's own answer to "which project does this page belong to", read from
 * `.wiki-reader.json`'s `project` key. Six independent rules, applied in the
 * fixed precedence {@link resolveProject} documents — most structural first
 * (where the file SITS), least structural last (what it happens to be tagged).
 */
export interface WikiProjectRule {
  /** First path segments under which the SECOND segment is a project directory:
   *  `<folder>/<project>/<page>` (≥3 segments). Two segments — a file directly in
   *  the folder — is not a match and falls through. */
  pathFolders: string[];
  /** The folder holding one page PER project, named after it: `<folder>/<project>`.
   *  Those stems are ONE of the two sources of the wiki's KNOWN project set,
   *  which rules 3 and 5 check against (the other is `pathFolders`' project
   *  directories — see {@link collectKnownProjects}). `""` ⇒ no such folder. */
  pageFolder: string;
  /** First path segments where the project is a `-`-separated PREFIX of the file
   *  stem (`<folder>/<project>-<rest>`). Only a KNOWN project matches, longest
   *  first, so a wiki knowing both `quill` and `quill-press` reads
   *  `quill-press-rollout` as the latter. */
  filePrefixFolders: string[];
  /** Frontmatter keys tried in order; the first with a value wins. A string, or
   *  an array's first NON-BLANK element. Values pass through
   *  {@link WikiProjectRule.aliases}. */
  frontmatter: string[];
  /** Whether a page's FIRST tag may name its project. Guarded — see rule 5 in
   *  {@link resolveProject}: an unknown tag resolves to nothing rather than
   *  minting a one-page facet value out of whatever a page was tagged. */
  tagFallback: boolean;
  /** Short name → project name (`{"pomme": "pomme-core"}` in the shape of the
   *  declaration, though the names are the wiki's own). Applied to frontmatter
   *  values and tags, i.e. the two rules whose input is authored free text
   *  rather than a directory the filesystem already agrees on. Keys and values
   *  are trimmed; an entry with a blank key or value is dropped. */
  aliases: Record<string, string>;
}

/**
 * The plan-status lifecycle vocabulary — where a plan page stands.
 *
 * Read from the frontmatter key **`plan_status`**, deliberately NOT the bare
 * `status`: `melosys-kode-wiki` (a registered wiki, mounted via `WIKI_EXTRA`)
 * already carries `status:` on 75 pages with an entirely unrelated vocabulary
 * (`untracked`, `deleted-from-source`, `resolved`, free prose…). Taking `status`
 * would hijack that key and mislabel every one of those pages.
 */
export const PLAN_STATUS_VALUES = [
  "proposed",
  "ready",
  "in-flight",
  "blocked",
  "shipped",
  "superseded",
  "abandoned",
] as const;
export type PlanStatus = (typeof PLAN_STATUS_VALUES)[number];

/** A page's `plan_status:` as the index keeps it: the comment-stripped,
 *  trimmed scalar when it is a {@link PLAN_STATUS_VALUES} entry, else none. */
export function readPlanStatus(fm: Record<string, string | string[]>): PlanStatus | undefined {
  const v = fm.plan_status;
  const raw = typeof v === "string" ? stripTrailingComment(v.trim()).trim() : "";
  return (PLAN_STATUS_VALUES as readonly string[]).includes(raw) ? (raw as PlanStatus) : undefined;
}

/** Whether a plan has open follow-ups. Absent ⇒ treated as `none` by consumers. */
export const PLAN_FOLLOWUPS_VALUES = ["open", "none"] as const;
export type PlanFollowups = (typeof PLAN_FOLLOWUPS_VALUES)[number];

/** The validated `followups:` value, read as {@link parsePlanFields} reads it:
 *  exact-case `open`/`none`, a trailing comment stripped; anything else is
 *  undefined. Exported for `scripts/wiki-check.ts`, which has no index. */
export function readFollowups(fm: Record<string, string | string[]>): PlanFollowups | undefined {
  const v = fm.followups;
  const raw = typeof v === "string" ? stripTrailingComment(v.trim()).trim() : "";
  return (PLAN_FOLLOWUPS_VALUES as readonly string[]).includes(raw) ? (raw as PlanFollowups) : undefined;
}

/** `status_date` SHAPE gate — an ISO calendar day, nothing looser. Shape only:
 *  it admits `2026-99-99` / `2026-02-31`, which `isCalendarDay` then rejects. */
const STATUS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True when `raw` is a REAL calendar day, not merely `YYYY-MM-DD`-shaped.
 *
 * The shape gate alone admits `2026-99-99`, `2026-02-31` and `0000-00-00`. That
 * matters downstream: a consumer comparing these for staleness gets
 * `new Date("2026-99-99")` ⇒ `Invalid Date` ⇒ a `NaN` comparator ⇒ a
 * non-deterministic sort, with the aggregated warn below reporting zero drops so
 * nothing points at the offending file. So an impossible day is dropped AND
 * counted here, exactly like any other invalid value.
 *
 * The check is a round-trip: JS rolls out-of-range date parts over (Feb 31 ⇒
 * Mar 3), so a day that comes back out of `Date` unchanged is a day that exists.
 * `setUTCFullYear` rather than the `Date.UTC(y, …)` constructor — the latter
 * remaps years 0–99 onto 1900+y and would reject a legitimate `0099-01-01`.
 */
function isCalendarDay(raw: string): boolean {
  if (!STATUS_DATE_RE.test(raw)) return false;
  const y = Number(raw.slice(0, 4));
  const m = Number(raw.slice(5, 7));
  const d = Number(raw.slice(8, 10));
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * YAML block-scalar indicators. `parseFrontmatter` is line-oriented with no
 * block-scalar support: given `status_note: >` + indented continuation lines it
 * reads the value as the single character `">"` and never looks at the body. A
 * literal `>` / `|` then passes the `typeof === "string"` check and ships to both
 * `/api/wiki/pages` and `/api/wiki/page` as the page's status note. The body is
 * unrecoverable at this layer (the parser dropped those lines), so the honest
 * outcome is to treat the indicator as an absent note rather than to invent one.
 */
const YAML_BLOCK_SCALAR_INDICATORS = new Set([">", "|", ">-", "|-", ">+", "|+"]);

/**
 * Strip a trailing YAML comment (whitespace + `#` + the rest of the line) from a
 * hand-written scalar. Applied to the three VALIDATED plan fields only — they are
 * two enums and an ISO date, none of which can legitimately contain `#`, and the
 * plan authoring contract tells humans to type these keys by hand, so
 * `plan_status: shipped   # already merged` is a realistic authoring shape that
 * would otherwise fail the enum and be dropped.
 *
 * Deliberately NOT applied to `status_note`: a note legitimately says
 * "blocked on #399", and the documented contract for it is "quote the value".
 * That asymmetry is the whole reason this is a helper and not a parser change.
 */
function stripTrailingComment(raw: string): string {
  const i = raw.search(/\s#/);
  return i === -1 ? raw : raw.slice(0, i).trim();
}

/** A scalar AS WRITTEN on its line (before `parseFrontmatter` unquotes it), read
 *  as YAML reads it: a quoted value is what its quotes hold, `#` kept, with only
 *  a comment after the closing quote dropped; an unquoted value drops a trailing
 *  `# comment`, and a value that is only a comment (`genre: # later`) is empty.
 *  Unquoted at most once. For lint check 26's `genre:` and `tags:`. */
export function readCommentedScalar(raw: string): string {
  const t = raw.trim();
  const q = t[0];
  if (q === '"' || q === "'") {
    const end = t.indexOf(q, 1);
    const rest = end < 0 ? "" : t.slice(end + 1);
    return end > 0 && (rest === "" || /^\s+#/.test(rest)) ? t.slice(1, end).trim() : t;
  }
  return t.startsWith("#") ? "" : stripTrailingComment(t);
}

/** The value of the last top-level `key:` line that has one, as written: the
 *  parser's own last-wins rule, before its unquote loses whether a `#` sat
 *  inside quotes. */
export function writtenValue(frontmatter: string, key: string): string | undefined {
  let v: string | undefined;
  for (const line of frontmatter.split("\n")) {
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.replace(/\r$/, ""));
    if (m && m[1] === key && m[2]!.trim()) v = m[2]!.trim();
  }
  return v;
}

/** A frontmatter `status_date` as the index reads it — comment-stripped,
 *  trimmed and a real `YYYY-MM-DD` day — or undefined. The one reading of the
 *  field: the reader's item dates (D20) take it from here too. */
export function readStatusDate(v: string | string[] | undefined): string | undefined {
  const raw = typeof v === "string" ? stripTrailingComment(v.trim()).trim() : "";
  return isCalendarDay(raw) ? raw : undefined;
}

/** How many offending relPaths the aggregated warn names before collapsing the
 *  rest into a "+N more" count (precedent: the gardener's `evictedTopics`). */
const PLAN_DROP_SAMPLE_CAP = 5;

/**
 * What fraction of a wiki's pages may be missing from git history — while ALSO not
 * being dirty, i.e. with no innocent explanation — before the index build warns that
 * the git date walk has probably stopped matching `relPath`.
 *
 * 10%. Measured across all four registered wikis at build time: mimir 0/387, jarvis
 * 0/952, capra 0/70, huginn-nav 0/540 — the healthy state is exactly zero, so the
 * headroom is entirely for gitignored-but-indexed pages, not for normal churn. The
 * bug this is sized against (a `core.quotePath` regression) dropped 32% of
 * huginn-nav.
 */
const GIT_DATE_MISS_WARN_RATE = 0.1;

/**
 * What fraction of the rows the WORKED ledger returned must match a page in this
 * index before the build warns that the path spellings have stopped lining up.
 *
 * A RATE, and over the RETURNED rows rather than over the pages, for the reason
 * `GIT_DATE_MISS_WARN_RATE`'s docblock gives one axis over: an absolute count of
 * unmatched rows carries no signal at all here, because a healthy refresh leaves
 * a row for every page that has since been renamed or deleted. The plan measured
 * that overhead at ~15% of the set on the mini's ledger and put the healthy band
 * at 75–90%; THIS PR did not reproduce it — the laptop's ledger is thin enough
 * that mimir matched 12 of 12 returned rows — so treat the band as the plan's
 * figure rather than as a property of every host.
 *
 * 50% is the floor between that band and the failure it is sized for: a root
 * whose ledger spelling differs (a symlink, a worktree, a second checkout)
 * matches ~0%, not 60%. Gated on a NON-EMPTY answer, like its git sibling — a
 * ledger that holds nothing for this root yet is the ordinary state of a wiki
 * nobody has written with an agent, not a keying bug.
 */
const WORKED_MATCH_WARN_RATE = 0.5;

/** Roots currently sitting under the rate. Warned ONCE each, then silent until
 *  the rate recovers — see {@link workedMatchWarnDue}. */
const workedMatchWarned = new Set<string>();

/**
 * Should this build warn that the worked ledger's paths stopped matching — and
 * RECORD that it did?
 *
 * Its own exported predicate rather than an inline comparison, for the reason
 * every threshold in this repo ends up one: a test has to be able to drive it at
 * the boundary, and the log line it guards is not assertable from a unit test
 * (an unconfigured logger is a silent no-op).
 *
 * It is THROTTLED per root, because the condition it reports is durable while
 * the caller is not: the index rebuilds every 5 minutes and on every
 * `?refresh=1`, so a mis-keyed root warned on every build (measured: 5 builds,
 * 5 identical warns). The first sighting warns; later builds are silent until
 * the rate RECOVERS, which clears the root so a second onset is reported again.
 *
 * ⚠️ `returned` counts every `.md`/`.mdx` upstream knows about under the root
 * and cannot see the reader's `include` globs, so a wiki that scopes its scan
 * can sit under the floor legitimately. Zero returned rows is NOT low — that is
 * the ordinary state of a wiki nobody has written with an agent.
 */
export function workedMatchWarnDue(root: string, matched: number, returned: number): boolean {
  if (returned <= 0) return false;
  if (matched / returned >= WORKED_MATCH_WARN_RATE) {
    workedMatchWarned.delete(root);
    return false;
  }
  if (workedMatchWarned.has(root)) return false;
  workedMatchWarned.add(root);
  return true;
}

/** Test-only: forget which roots have already warned about their match rate. */
export function __resetWorkedMatchWarnsForTest(): void {
  workedMatchWarned.clear();
}

/**
 * Per-index-build tally of frontmatter values REJECTED by the plan-status
 * validators. Aggregated into ONE warn at the end of the build rather than one
 * per page: a backfill writes these fields into ~145 files at once against a
 * 5-minute index TTL, and a per-page warn would flood the log. Counts alone are
 * not actionable on a 385-page wiki, so the tally also carries a capped sample of
 * the offending `relPath`s.
 */
interface PlanFieldDropTally {
  planStatus: number;
  statusDate: number;
  followups: number;
  /** Number of PAGES with at least one drop (≠ `planStatus + …`, which counts
   *  fields — one page can contribute three). Drives the "+N more" tail. */
  pages: number;
  /** Every offending relPath, in read-completion order until the warn sorts them and names the first `PLAN_DROP_SAMPLE_CAP`. */
  paths: string[];
}

/**
 * Parse the four plan-status frontmatter fields, dropping any value that fails
 * its validator so an invalid value NEVER reaches a consumer as-is.
 *
 * Validation is strict (exact enum member / real ISO calendar day) — a lenient
 * `Proposed`, a `2026-7-1`, or an impossible `2026-02-31` is dropped and counted,
 * not silently normalized. `status_note` is free prose with no vocabulary, so it
 * has no validator and can never be a drop; it is emptiness-trimmed, and a bare
 * YAML block-scalar indicator is treated as absent (see
 * `YAML_BLOCK_SCALAR_INDICATORS`).
 *
 * **What `drops` does and does not see.** It counts a field only when
 * `parseFrontmatter` handed us a value for that key. The frontmatter parser skips
 * any line whose value reads as empty (`if (!raw) continue`), so a key written as
 * bare `plan_status:` — or as `plan_status:` followed by a YAML block SEQUENCE,
 * whose `  - shipped` line the key regex doesn't match either — never reaches this
 * function and is indistinguishable from an absent key: **0 drops**. Whereas
 * `plan_status: ""` (an empty QUOTED string) and `plan_status: [shipped]` (an
 * inline array) DO arrive, fail their validator, and count as 1 drop each. So the
 * tally is partly a function of quoting style, not purely of how many fields are
 * broken. Fixing that means changing `parseFrontmatter`, which title/tags/accent
 * share — out of scope here; this docblock is the contract instead.
 */
function parsePlanFields(
  fm: Record<string, string | string[]>,
  relPath: string,
  drops: PlanFieldDropTally,
): Pick<WikiPageMeta, "plan_status" | "status_date" | "followups" | "status_note"> {
  let counted = false;
  const drop = (field: "planStatus" | "statusDate" | "followups") => {
    drops[field]++;
    if (counted) return;
    counted = true;
    drops.pages++;
    drops.paths.push(relPath);
  };
  const plan_status = readPlanStatus(fm);
  if (fm.plan_status !== undefined && plan_status === undefined) drop("planStatus");

  let status_date: string | undefined;
  if (fm.status_date !== undefined) {
    status_date = readStatusDate(fm.status_date);
    if (status_date === undefined) drop("statusDate");
  }

  let followups: PlanFollowups | undefined;
  if (fm.followups !== undefined) {
    followups = readFollowups(fm);
    if (followups === undefined) drop("followups");
  }

  return { plan_status, status_date, followups, status_note: readStatusNote(fm) };
}

/** A page's `status_note:` as the index keeps it: trimmed, NOT comment-stripped
 *  (see `stripTrailingComment`: a note may say "#399"), a bare block-scalar
 *  indicator read as absent. */
export function readStatusNote(fm: Record<string, string | string[]>): string | undefined {
  const rawNote = typeof fm.status_note === "string" ? fm.status_note.trim() : "";
  return YAML_BLOCK_SCALAR_INDICATORS.has(rawNote) ? undefined : rawNote || undefined;
}

/**
 * WHY a page folds under another, in the pairing pass's own precedence order:
 *
 *  - `stem` — the same bare stem in the same folder (`x.html` beside `x.mdx`).
 *  - `suffix` — `x-prototype.html` / `x-prototype-2.html` beside a page at `x`.
 *  - `link` — the markdown page EMBEDS it (`<Embed src="./child.html">`, or
 *    `<Diagram src="./child.architecture.json">`, whose html sibling it draws).
 *  - `superseded` — the child's frontmatter names its successor in
 *    `superseded_by:`. The only rule that makes a MARKDOWN page a child.
 */
export type PairedBy = "stem" | "suffix" | "link" | "superseded";

export interface WikiPageMeta {
  /** Canonical page name — the filename stem; what [[wikilinks]] resolve against. */
  name: string;
  title: string;
  /**
   * Disambiguated title for the READER's row/card/rail surfaces, set only on a
   * page whose stem is shared with another page in this wiki AND whose `title` is
   * just that stem (see `stemDisplayTitle`). Absent everywhere else.
   *
   * Deliberately a SECOND field rather than a rewrite of `title`: `title` is
   * registered into `byKey` (so it decides what a `[[wikilink]]` resolves to),
   * is what `renderWikiHtml`'s `stripTitle` compares the page's leading `# H1`
   * against, and is what the Similar query is built from. Rewriting it would
   * move all three for a purely cosmetic gain — measured on mimir, the twelve
   * colliding pages' H1s would have stopped being stripped and rendered twice.
   */
  displayTitle?: string;
  type: WikiPageType;
  /** Which wiki subtree the page lives in: the root AI wiki or the life/ split. */
  domain: "ai" | "life";
  tags: string[];
  aliases: string[];
  created?: string;
  updated?: string;
  /** External URL for source pages (YouTube video, X article, …). */
  url?: string;
  /**
   * Short prose summary. Explainers sniff it from the head `<meta
   * name="description">`; native blog `.mdx` pages read it from frontmatter
   * `description`; other markdown pages leave it undefined. For explainers it
   * feeds the Similar endpoint's query (blog pages use their full body there);
   * renders as the article subtitle for `type: blog` pages.
   */
  description?: string;
  /**
   * Validated CSS color token from a page's frontmatter `accent` — the article's
   * brand color for `type: blog` pages (tints headings/links/callouts in the
   * reader). Sanitized at parse time via `sanitizeColorToken`: only a strict
   * `#hex` / `rgb()` / `hsl()` token survives; anything else is dropped, so a
   * malformed value never reaches the client's `<style>` sink. Undefined when
   * absent or rejected.
   */
  accent?: string;
  /** Dark-theme counterpart of `accent` (frontmatter `accentDark`), same
   *  sanitization. Undefined ⇒ the light `accent` is used in both themes. */
  accentDark?: string;
  /** Path relative to the wiki root — unique even when stems collide. */
  relPath: string;
  /**
   * File mtime (epoch ms). The only recency signal wikis that carry no
   * frontmatter (mimir, melosys-kode-wiki) have — without it every page there
   * sorts as undated. Undefined when the file couldn't be stat'd.
   */
  mtimeMs?: number;
  /**
   * File birthtime (epoch ms) — when the file was CREATED, as opposed to last
   * touched. The "Recently added" signal for frontmatter-less wikis: a sweep
   * that edits many pages bumps every mtime but leaves birthtimes alone, so
   * genuinely new pages stay distinguishable. Undefined when the file couldn't
   * be stat'd or the filesystem doesn't track birthtime (reported as ≤ 0).
   */
  birthtimeMs?: number;
  /**
   * Creation time from GIT (epoch ms) — the commit that first introduced this path,
   * rename-aware. The durable "Recently added" signal: unlike `birthtimeMs` it
   * survives a `git mv`, a re-clone, and a sweep that rewrites files via
   * temp-file+rename (all three reset birthtime for every file they touch — see
   * `src/wiki/git-dates.ts`). Undefined when the wiki isn't in a git repo, git is
   * unavailable, the walk timed out, or the page is untracked (a brand-new file has
   * no history yet — its birthtime is honest, so nothing is lost).
   *
   * Doubles as the **"git knows this page"** discriminator for the update signal:
   * its presence is what tells `pageTimeMs` that this page's mtime is a checkout
   * artifact rather than its only evidence. Safe because both maps come from one
   * walk and `created` is a superset of `touched` by construction.
   */
  gitCreatedMs?: number;
  /**
   * Last-update time from GIT (epoch ms) — the most recent NON-SWEEP commit to touch
   * this path, rename-aware. The durable "Recently updated" signal: unlike `mtimeMs`
   * it is not moved by a mass edit, which is why mimir's 2026-07-31 backfill made all
   * 148 plans read as edited today. Undefined on the same degrade paths as
   * `gitCreatedMs`, PLUS the real case of a page every one of whose commits was a
   * sweep (19 of mimir's 151 plans) — which `pageTimeMs` folds back onto the creation
   * date rather than treating as undated. See `src/wiki/git-dates.ts`.
   */
  gitTouchedMs?: number;
  /**
   * WORKED-ON time (epoch ms) — the newest write to this page by an AGENT SESSION,
   * read out of claude-usage's `session_files` ledger and stamped from a warm memo
   * (`src/wiki/worked-ledger.ts`). The third date axis, beside the two git ones.
   *
   * Absent for FOUR reasons, none of them an error: the ledger holds no write for
   * the page (a human edited it in an editor, or it predates the backfill), every
   * write it holds came from a BULK PASS and was discounted whole upstream, the
   * memo has not warmed yet (the index never waits on it), or this instance is not
   * pointed at a claude-usage. "Absent" is a first-class answer exactly as it is
   * for `gitTouchedMs` on a page whose every commit was a sweep — the sort mode
   * falls back per page rather than inventing a date.
   *
   * It moves ORDER, never IDENTITY: `seriesDateSignal` and everything derived from
   * it (the series head, the newest plan, `lint-series.ts`'s proposed head,
   * `related.ts`'s panel order) are untouched, because a network-derived field that
   * is absent on a cold memo would make a write decision nondeterministic.
   */
  workedMs?: number;
  /**
   * WORK facts for the last 8 days (`work-focus.ts`): this page's per-session
   * events and its state (F, T, T0). Absent on a page no in-window session
   * wrote, and on every page when no sessions memo is warm (D11). Rides the
   * hot listing and the single-page `meta`; `toListing` strips it from the
   * backlink, outgoing and related rows.
   */
  work?: PageWork;
  /**
   * INDEX-ONLY (`toListing` strips them on every caller): the Jira keys the
   * page's `owns:` names (`readOwns`), and its `related:` entries resolved to
   * pages (`resolveRelatedEntries`), with the entries that named no page or
   * several counted. All absent on a page without the key. The work-thread
   * evidence (`work-evidence.ts`) reads them.
   */
  owns?: string[];
  related?: string[];
  relatedSkipped?: number;
  relatedAmbiguous?: number;
  /**
   * True when `git status` reports this page dirty (modified / untracked) — the ONLY
   * condition under which its mtime still means something. A clean file's mtime is a
   * checkout or sweep artifact; a dirty file's mtime is an edit git hasn't recorded
   * yet, and is the one signal a purely history-based ranking would lose. Absent
   * (never `false`) otherwise, including on every degrade path.
   */
  gitDirty?: boolean;
  /**
   * Publication date (`YYYY-MM-DD`) parsed from the body's `Source: …, YYYY-MM-DD`
   * line — the day the referenced source was published (distinct from the
   * frontmatter `created`/`updated`, which are when the wiki page was written).
   * Only source-style pages carry a `Source:` line (168/501 jarvis sources);
   * undefined otherwise. Extracted in `buildWikiIndex`'s existing read pass (the
   * body is already in hand) and consumed by the Atlas month-bucketing chain
   * (`pubDate → created → mtime`). See `extractPubDate`.
   */
  pubDate?: string;
  /**
   * First prose line of the body — the Atlas node blurb. The first non-empty line
   * after the frontmatter that is NOT a heading, list item, blockquote, horizontal
   * rule, HTML comment, or the `Source:` line, with `[[wikilinks]]`/`[md](links)`
   * flattened to their display text so no raw markup/YAML leaks into the UI.
   * Extracted in `buildWikiIndex`'s read pass; undefined when the page has no prose
   * line. Explainers carry no `desc` (they take the early return) — the Atlas
   * projection coalesces `desc ?? description` for them. See `extractDesc`.
   */
  desc?: string;
  /**
   * Plan lifecycle state, from the frontmatter key `plan_status` (NOT `status` —
   * see `PLAN_STATUS_VALUES`). Wiki-agnostic among FRONTMATTER pages: any `.md`
   * or `.mdx` page of any wiki may carry it, though in practice only mimir's
   * `plans/` pages do. Standalone `.html` explainers never carry it — they have no
   * frontmatter and take `buildExplainerMeta`'s early return, which never calls
   * `parsePlanFields`. An unrecognized value is dropped at parse time (⇒
   * undefined), never passed through.
   */
  plan_status?: PlanStatus;
  /**
   * The project this page belongs to — the reader's Project facet value. Resolved
   * by {@link resolveProject} from the wiki's OWN `project` declaration in
   * `.wiki-reader.json`; undefined on every wiki that ships no such declaration,
   * and on any page inside one that no rule matched. Explainer `.html` pages get
   * it too, from the path rules only (they have no frontmatter and no wiki tags).
   *
   * Deliberately NOT stripped by `toListing`: the Project facet is a LISTING
   * facet, so the hot `/api/wiki/pages` payload is exactly where it has to be.
   * One short string per page.
   */
  project?: string;
  /**
   * WHICH AGENT SESSIONS WROTE THIS PAGE — the frontmatter `sessions:` flow list,
   * verbatim and in file order (arrival order, never sorted). Each entry is
   * `provider:id` (`claude-code:<uuid>`, `opencode:ses_…`) or a bare id.
   *
   * Written ONLY by claude-usage's `wiki-stamp` CLI — muninn reads them and never
   * writes them (see `provenance.ts`). Absent, not `[]`, on a page carrying none:
   * these four keys are absent from all but a handful of pages, and an empty
   * array per page is payload on the hot listing that says nothing.
   *
   * STRIPPED by `toListing` unless `includeProvenance` is passed, i.e. it reaches
   * the single-page response and not `/api/wiki/pages`. A session id is ~45 bytes
   * and a stamped page accumulates them; nothing in a LIST renders them.
   */
  sessions?: string[];
  /** `sessions_backfilled: YYYY-MM-DD` — the marker saying the `sessions` list
   *  came from a history sweep rather than from live stamps. Only a pass that
   *  APPENDS an id removes it. Page-route only, like `sessions`. */
  sessionsBackfilled?: string;
  /**
   * Jira keys this page serves — the frontmatter `jira:` flow list, normalized
   * to trimmed UPPERCASE at parse time so a page's spelling and a query's cannot
   * disagree. Not shape-filtered: a value that is not a key shape is a typo worth
   * seeing in the facet, not one worth hiding.
   *
   * Deliberately NOT stripped by `toListing` — the Jira facet is a LISTING facet
   * (the twin of `project`), so the hot payload is exactly where it belongs.
   */
  jira?: string[];
  /** Pull requests this page's work landed as — the frontmatter `prs:` flow list,
   *  `owner/repo#number`, verbatim. Page-route only, like `sessions`. */
  prs?: string[];
  /**
   * The issues this page relates to — stamped, declared or inferred — with
   * EVERY relation per key, strongest first (`src/wiki/trackers/`). Set only on
   * a wiki whose `.wiki-reader.json` names a tracker, and absent, not `[]`, on a
   * page carrying none. Bookkeeping pages (`index`, `log`, `CLAUDE`) are never
   * inferred from.
   *
   * Demoted refs (`link`/`mention` only) live here and reach the single-page
   * payload only: `toListing` ships a compact copy WITHOUT them on the hot
   * listing.
   */
  issues?: IssueRef[];
  /**
   * Every PR this page names — DERIVED, page-route only, like `links`.
   *
   * The authored `prs:` list merged with what the BODY names, normalized to one
   * spelling (`owner/repo#n`, what `PR_COORDINATE` parses) and deduped. Computed
   * in `buildWikiIndex`'s existing read pass, where the body is already in hand;
   * see {@link pagePrRefs} for the three shapes and {@link PR_REF_REPOS} for the
   * bare prose form's known-repo gate.
   *
   * Derived rather than authored because `prs:` is stamped on **0** of mimir's
   * 379 narrative pages while the bodies name PRs constantly — the signal is in
   * the prose, and the frontmatter is the exception.
   *
   * STRIPPED by `toListing` on every caller and opted in by NONE: it is the
   * input to `computeRelated` (`src/wiki/related.ts`), which runs server-side on
   * the single-page route and returns the `related[]` rows; the raw list is a
   * dozen refs per page that no LIST renders. Absent, not `[]`, on a page naming
   * none.
   */
  prRefs?: string[];
  /** When `plan_status` was last affirmed (`YYYY-MM-DD`). A value that isn't that
   *  exact shape — or is that shape but not a real calendar day, e.g. `2026-02-31`
   *  — is dropped at parse time. See `isCalendarDay`. */
  status_date?: string;
  /** Whether the plan has open follow-ups. Absent ⇒ consumers treat it as `none`;
   *  an unrecognized value is dropped at parse time (also ⇒ absent). */
  followups?: PlanFollowups;
  /**
   * WAITING ON YOU — the number of open steps in the page body's
   * `<NextMoves>` `you` lanes (`src/wiki/next-moves.ts`). DERIVED, never
   * authored: the steps live once, in the body, and there is no frontmatter
   * flag (a legacy `owner_actions:` key is ignored). Absent, not 0, on a page
   * with no such item. Rides the listing (the `/wiki` ✋ chip and row flag).
   */
  movesYou?: number;
  /**
   * DECISIONS WAITING — the open `<Question>` ids that ask `WIKI_ANSWER_OWNER` and
   * that a `waiting` lane of the owner's names: a `role` the owner is in, a `who`
   * naming the owner, or neither (`waitsOnOwner`, `next-moves.ts`). Derived at index
   * time and absent, not 0, on a page with none or with no owner configured; the
   * listing's `waitsCounted` says whether it applies to this wiki. Only
   * `/api/wiki/pages` serves it, and not on the read slice (`toListing`).
   */
  movesWaiting?: number;
  /** The oldest parsed `since=` (`YYYY-MM-DD`) among the lanes holding a counted
   *  id. Absent when none of them carries a date. */
  waitingSince?: string;
  /**
   * SERIES — the piece of work this page belongs to, from the frontmatter key
   * `series:`. One authored slug per member, spread over folders and stems: the
   * signal the rail's name heuristics (families, months) cannot see, and the one
   * the reader writes when the work is not one folder and not one stem.
   *
   * Authored, never derived. A grouping a page can fall out of because another
   * page was edited is not a grouping anyone can return to, which is why this is
   * a key rather than a link-graph cluster.
   *
   * Read with `superseded_by`'s tolerance — a scalar, or the first entry of a
   * flow list — and trimmed; anything else is ignored. Case is kept as written:
   * the key is compared verbatim, so `Wiki-Provenance` and `wiki-provenance` are
   * two series, which a lint reports (campaign 2, PR C) rather than this parse
   * silently merging.
   *
   * Deliberately NOT stripped by `toListing`: the rail groups by it on the hot
   * listing, exactly as it facets by `project`. One short string per page.
   */
  series?: string;
  /**
   * The series' display NAME, from `series_label:` — carried by the HEAD page
   * only, so renaming a series is one edit and never breaks the key its members
   * share. Absent on every other member; the rail falls back to the key.
   *
   * On the listing for `series`' reason: the fold's label would otherwise need a
   * second fetch per series to find the one page carrying it.
   */
  seriesLabel?: string;
  /**
   * DECLARED EFFORT — the work-map effort this page names in frontmatter
   * `effort:` (plan `muninn-wiki-work-map`, P6). Read with `series:`'
   * tolerance (a list reads as its first entry); kept as written, so the work
   * map's run and lint judge it against `EFFORT_ID_RE` themselves. Rides the
   * listing, so the reader's `joinWorkMap` places a page declared after the run.
   */
  effort?: string;
  /**
   * The declared effort's authored NAME (`effort_label:`, plan
   * `muninn-wiki-effort-names` P2), and the proposal Keep turned down
   * (`effort_label_declined:`). Read like `series_label:`. The head page of an
   * effort (`effortHead`, `work-map/ids.ts`) carries them; the reader's join
   * shows the label at once, and the next run keeps it.
   */
  effortLabel?: string;
  effortLabelDeclined?: string;
  /**
   * ATTACHMENTS — the pages that fold under this one in the reader's rail, as
   * wiki-relative paths in the order the pairing pass found them. Absent (never
   * `[]`) on a page that adopted nothing, which is almost every page of every
   * wiki: an empty array per page is listing payload that says nothing.
   *
   * A child keeps its own row identity — its own `relPath`, pin, Activity glyph
   * and page route — so this is a RENDERING relation, not containment. See
   * {@link pairAttachments} for the four rules and what each one costs.
   */
  children?: string[];
  /** The relPath of the page this one folds under, set on a CHILD. Absent on a
   *  page that pairs with nothing. Exactly one parent: the first rule that
   *  matches wins, and the pass is one level deep (a child never collects
   *  children of its own). */
  parent?: string;
  /** WHICH rule paired this page with its {@link parent} — what the rail says on
   *  hover. Absent exactly when `parent` is. */
  pairedBy?: PairedBy;
  /**
   * CULLED — the page is retired: frontmatter `signal: none` (only the value
   * `none` is read; `signal: high` is ignored), or on an `.html` page a
   * `<meta name="wiki-signal" content="none">` inside the sniffed head prefix.
   *
   * This is the EFFECTIVE value: an attachment child paired by rules 1–3 (its
   * same-stem `.html` twin, a `-prototype`, an embedded page) inherits its
   * parent's cull, since it is part of that page (`pairAttachments`). Every
   * consumer reads this one field. Absent (never `false`) on a live page.
   *
   * A culled page leaves Activity, Similar, Related, tracker plan coverage and
   * the lint's finding subjects, but stays in the link graph, the series census,
   * Connections and the issue graph. Named `culled` because `retire` already
   * names the gardener backlog tail and a superseded series member.
   */
  culled?: true;
  /** The raw frontmatter `type`, carried ONLY when it is `source-stub` (huginn's
   *  Jira/Confluence pointer pages, which resolve to `type: source` through the
   *  `sources/` folder, so `type` cannot tell them apart). Activity and the start
   *  view's Timeline leave such a page out; search and the page list keep it. */
  rawType?: string;
  /** Frontmatter `summary` of a `source-stub` page (a Jira issue's summary).
   *  Index-only: it reaches the reader through `displayTitle`, so `toListing`
   *  strips it. */
  summary?: string;
  /** The page's `signal-reason:` (an `.html` page's `wiki-signal-reason` meta),
   *  or its parent's when the cull is inherited. Single-page payload only. */
  cullReason?: string;
  /** The page `superseded_by:` names, resolved to its relPath in ANY folder
   *  through `index.resolve` (the pairing pass reads the same value, but only
   *  for a same-folder successor). Absent when unset or unresolvable.
   *  Single-page payload only. */
  supersededBy?: string;
  /** One line of free prose qualifying the status. No vocabulary, so nothing to
   *  validate — only an empty value (or a bare YAML block-scalar indicator, whose
   *  body the frontmatter parser never read) is dropped. Deliberately NOT stripped
   *  from `toListing`: `/api/wiki/page` builds its `meta` from the same call, so a
   *  strip would put it out of reach of every client that renders it.
   *
   *  **Unescaped by design** — it reaches `/api/wiki/pages` and `/api/wiki/page`
   *  as the author typed it. No consumer renders it yet; the FIRST one that does
   *  owns the escaping, at its own sink (HTML text vs attribute vs `<style>` want
   *  different escapes, so escaping it here would be both wrong and lossy). */
  status_note?: string;
}

/** One authored step of a curated Atlas trail: a page reference (a wikilink
 *  target — name/alias/path, resolved against the index at projection time) plus
 *  an optional per-step note. The `resolved` flag is added by the Atlas projection,
 *  not stored here. */
export interface WikiTrailStep {
  page: string;
  note?: string;
}

/** A curated Atlas trail — an ordered walk through the wiki. Read from the wiki
 *  root's optional `trails.json` (an array of these) by the TTL-cached index build.
 *  A wiki with no `trails.json` simply has no trails. */
export interface WikiTrail {
  title: string;
  blurb?: string;
  steps: WikiTrailStep[];
}

export interface WikiIndex {
  pages: WikiPageMeta[];
  /** This build had an owner to count `movesWaiting` for (`waitOwnerFrom`), so an
   *  absent count means 0 rather than «not counted». */
  waitOwnerSet?: boolean;
  /**
   * Outgoing link targets per page, keyed by normalized lowercased relPath
   * (`normalizeRelPath`); values are target relPaths in the same form.
   * relPath-keyed (not name-keyed) so same-stem pages in different folders
   * (e.g. mimir's three projects/<x>/architecture.md) keep distinct link sets.
   */
  outgoing: Map<string, string[]>;
  /** Inverted index: relPaths of pages whose content links TO this relPath. */
  backlinks: Map<string, string[]>;
  /** Resolve a wikilink target (name or alias, case-insensitive) to a page. */
  resolve: (target: string) => WikiPageMeta | undefined;
  /** Resolve a relPath (as stored in the graph's keys/values) back to its page. */
  resolveRelPath: (relPath: string) => WikiPageMeta | undefined;
  scannedAt: number;
  /** When the reading of the disk began (`scannedAt` is when it ended): a file saved
   *  after this may be missing. `getWikiIndex` always sets it. */
  startedAt?: number;
  root: string;
  /**
   * Parsed `.wiki-reader.json` (per-wiki type ontology) for this root, or null
   * when the wiki has no config file. Optional so hand-built test indexes and
   * older callers stay valid; `buildWikiIndex` always sets it.
   */
  readerConfig?: WikiReaderConfig | null;
  /**
   * Effective display label per first-path-segment folder (`deriveFolderLabels`:
   * the wiki's own `folderLabels` entries, then the common-prefix strip for the
   * rest). Empty for every wiki whose folders need neither. Optional so hand-built
   * test indexes stay valid; `buildWikiIndex` always sets it.
   */
  folderLabels?: Record<string, string>;
  /**
   * Curated Atlas trails parsed from the wiki root's optional `trails.json`, read
   * once per index build (inherits the 5-min TTL). Empty array when the wiki has
   * no trails file or it's malformed. Optional so hand-built test indexes stay
   * valid; `buildWikiIndex` always sets it.
   */
  trails?: WikiTrail[];
  /**
   * Pages DROPPED from `pages` by the same-stem precedence rule below (`.md` >
   * `.mdx` > `.html`), each with the page that displaced it. Recorded because the
   * drop is otherwise invisible to every consumer — the page is simply gone from
   * the index — and the linter's `stem-collision` check has no other way to see the
   * one shape that actually breaks: a wikilink target that resolves to a different
   * page than the file the reader expects, with the loser unreachable in the reader.
   * Empty on a healthy wiki. Optional so hand-built test indexes stay valid;
   * `buildWikiIndex` always sets it.
   *
   * **Deterministic**: sorted by `relPath`, and each entry's `shadowedBy` is picked
   * from a relPath-sorted scan — a human reads this through the linter, and an
   * attribution that flips between builds is a bug report nobody can reproduce.
   */
  shadowed?: ShadowedPage[];
  /**
   * Words in each markdown page's body outside its links (`proseWordCount`),
   * keyed like `outgoing`. Related work's index-shape cut reads it
   * (`src/wiki/strength.ts`). Optional so hand-built test indexes stay valid;
   * `buildWikiIndex` always sets it.
   */
  proseWords?: Map<string, number>;
  /**
   * How much of this wiki the WORKED axis covers, as of this build: `matched`
   * pages carry a `workedMs`, out of `total` scanned, from `returned` rows the
   * ledger sent. Absent when no memo was warm (never fetched, or nothing has
   * landed yet) — which is a different answer from `matched: 0`, and the reason
   * this is optional rather than a zeroed object.
   *
   * It rides `/api/wiki/pages` so the client can HIDE the Worked-on sort option on
   * a wiki the ledger has nothing authored for — the plan measured capra as that
   * shape (93% of its pages carry a write row, every one of them a bulk pass).
   * Offering the mode there is offering a relabelled "Recently updated", and this
   * is the ONE place that figure is stated.
   *
   * `asOfMs` is when the ledger answered (`WorkedLedgerMemo.answeredAt`). The
   * Activity rank sets an update aside for an older worked date only when the
   * update predates it, so an edit made after the ledger answered is not judged.
   */
  workedCoverage?: { matched: number; total: number; returned: number; asOfMs: number };
  /**
   * The work threads (`work-focus.ts`) as of the sessions memo's answer, and
   * the window they cover. Absent when no sessions memo is warm (D11).
   */
  work?: IndexWork;
  /**
   * `tracker:key` → every page related to that key, with its relations and
   * whether it is a plan (`trackers/rows.ts`). Empty on a wiki with no tracker.
   * Optional so hand-built test indexes stay valid; `buildWikiIndex` always
   * sets it.
   */
  issueKeys?: Map<string, IssueKeyEntry>;
  /**
   * The Stale check's status-line hits (`stale.ts`), per page relPath, found
   * in the read pass's prefilter and resolved once the index is. Only pages
   * with a hit have an entry. Optional so hand-built test indexes stay valid.
   */
  statusLineHits?: Map<string, StatusLineHit[]>;
  /**
   * Every non-sweep commit per page (wiki-relative relPath, ascending), from
   * the one git walk — what *Moved with* groups by commit and what the stale
   * rules' `asOf` steps back through. Absent without git.
   */
  gitTouches?: Map<string, TouchRecord[]>;
  /**
   * Whether the metadata-only filter behind each page's `gitTouchedMs` ran to
   * completion on this build (`WikiGitDates.metadataFilter`). Absent without
   * git. The work map records a degraded walk in its coverage.
   */
  gitMetadataFilter?: MetadataFilterOutcome;
}

/** A page the same-stem precedence rule dropped, and the page that displaced it. */
export interface ShadowedPage {
  /** The dropped page's wiki-relative path. */
  relPath: string;
  /** The wiki-relative path of the higher-precedence same-stem page that won. */
  shadowedBy: string;
  /** The shared bare stem (the page `name`). */
  stem: string;
}

/** Canonical graph key for a page path: posix-normalized, lowercased relPath.
 *  Re-exported from `rel-path.ts`, which owns it so the worked-on ledger can
 *  share the spelling without importing this module back. */
export { normalizeRelPath };

/**
 * Stem-collision precedence rank for a page by file extension: `.md` (0) beats
 * `.mdx` (1) beats `.html`/explainer (2). Lower wins. Used to drop the losing
 * page when two DIFFERENT extensions share a stem (a `.md` and a same-stem `.mdx`
 * are one authoring mistake, not two pages).
 *
 * Exported because the gardener's write-side stem guard (`findStemTwin`,
 * `src/gardener/source-drafter.ts`) has to answer "would this write shadow, or be
 * shadowed by, an existing page?" — which is a question about THIS rule. A second
 * spelling of the ranking on the write side is exactly how a guard ends up inert
 * for the pair the read side actually drops.
 */
export function extRank(relPath: string): number {
  const l = relPath.toLowerCase();
  if (l.endsWith(".mdx")) return 1;
  if (l.endsWith(".md")) return 0;
  return 2; // .html explainer
}

/**
 * Canonical key for a page STEM comparison — Unicode **NFC** then lowercase.
 *
 * The NFC fold is not cosmetic: macOS writes decomposed (NFD) filenames while a
 * title typed on the same keyboard, or emitted by a model, is composed, so a
 * bare `.toLowerCase()` reads an on-disk `Blåbær.mdx` and a queried `Blåbær` as
 * two different stems — measured, and the same class `coverageKey`
 * (`index-coverage.ts`) already folds for the huginn↔disk comparison. Every stem
 * comparison in the shadow bookkeeping below and in the gardener's write-side
 * twin guard runs through this one function.
 *
 * NB the fold is deliberately NOT case-preserving-aware: two files whose stems
 * differ only in CASE are one stem here, which matches how `resolve()` and the
 * precedence rule have always behaved (and how APFS behaves by default).
 */
export function stemKey(stem: string): string {
  return stem.normalize("NFC").toLowerCase();
}

/**
 * The bare page stem for a wiki-relative path — the value `buildWikiIndex` stores
 * as `WikiPageMeta.name`. One spelling, because a caller that needs a stem for a
 * page the index has not built yet (the gardener's apply-time guard, working from
 * a proposal's `targetPath`) must derive it exactly as the index would; a re-typed
 * `/\.mdx?$/i` at the call site is a copy waiting to drift.
 */
export function wikiPageStem(relPath: string): string {
  return path.posix.basename(relPath).replace(/\.mdx?$/i, "");
}

/**
 * The pairing pass's identity for "this stem, in this folder" — the key every
 * rule below is scoped by, since an attachment is a page sitting BESIDE its
 * parent and a same-stem page one directory over is the shadow case instead.
 * `path.posix.dirname` answers `"."` for a root-level page, which is a folder
 * like any other here.
 */
function folderStemKey(relPath: string, stem?: string): string {
  return path.posix.dirname(relPath) + "\u0000" + stemKey(stem ?? pageStemOf(relPath));
}

/**
 * Is this a MARKDOWN wiki page (`.md` or `.mdx`)? Defined in `page-text.ts` and
 * re-exported here, beside {@link extRank}, which is the rule it qualifies — the
 * metadata-only rule in `git-dates.ts` needs it too, and this module imports that
 * one. Full rationale (including why the case fold is there): `page-text.ts`.
 */
export { isMarkdownWikiPath };


/**
 * Index of the FIRST DANGLING `[[` on `line`, or `-1` when every opener is
 * cleanly paired. Line-scoped by contract: pass one line.
 *
 * The ONE implementation shared by the writer (`truncateOneLiner`,
 * `src/gardener/wire.ts`, which backs its cut up to this offset) and the detector
 * (`checkIndexTruncation`, `src/wiki/lint.ts`, which reports it) — so the two
 * cannot disagree about what "dangling" means.
 *
 * An opener dangles when EITHER of two things is true, and both branches are
 * load-bearing:
 *
 *  1. **No `]]` follows it on the line.** This is the cross-line swallow: an
 *     `\[\[([^\]]+)\]\]` scan without a `\n` exclusion matches across the break
 *     and consumes the NEXT line's link.
 *  2. **Another `[[` intervenes before that `]]`.** The `]]` then closes a
 *     construct that STARTED at the inner opener as far as any reader is
 *     concerned, while `WIKILINK_RE` pairs it with the OUTER one and yields a
 *     phantom target (`[[Foo [[Bar]]` → target `Foo [[Bar`) — swallowing the real
 *     `[[Bar]]` link with it. Same damage as (1), confined to one line.
 *
 * Both used to be judged by `lastIndexOf("[[")` alone, which sees neither once a
 * LATER opener closes normally: on `…[[Unclosed junk …[[Real Page]] tail` the
 * last opener closes, so the writer shipped the dangling first one verbatim and
 * the detector reported nothing — measured, the exact shape this exists to stop.
 */
export function firstDanglingWikilinkOpen(line: string): number {
  let from = 0;
  for (;;) {
    const open = line.indexOf("[[", from);
    if (open === -1) return -1;
    const close = line.indexOf("]]", open + 2);
    if (close === -1) return open; // (1) runs past the line end
    const nested = line.indexOf("[[", open + 2);
    if (nested !== -1 && nested < close) return open; // (2) swallows an inner opener
    from = close + 2;
  }
}
/** An index older than this is built again by the next {@link getWikiIndex}. */
export const CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REL_PATH = "../huginn/huginn-jarvis/data/wiki";

/**
 * Resolve the wiki root to scan. An explicit `root` (a bot's configured
 * `wikiDir`) wins; otherwise fall back to today's behavior — the `WIKI_DIR` env
 * override, then the jarvis default. So a bare `/wiki` (no `?bot=`) is unchanged.
 *
 * Exported because the per-wiki read-only guards must key on the root that will
 * ACTUALLY be served, and `resolveWikiRequest` returns no registry entry for the
 * `WIKI_DIR` env-override shape — a guard keyed on the entry fails open there.
 */
export function resolveWikiRoot(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const override = process.env.WIKI_DIR;
  if (override && override.trim()) return override.trim();
  // import.meta.dir = <root>/src/wiki → repo root is two levels up.
  const repoRoot = path.resolve(import.meta.dir, "../../");
  return path.resolve(repoRoot, DEFAULT_REL_PATH);
}

/**
 * Parse the flat YAML-subset frontmatter used by the wiki (scalars, quoted
 * strings, and single-line inline arrays), plus ONE level of nesting emitted
 * with dotted keys (`metadata: ` + `  type: project` ⇒ `fm["metadata.type"]`).
 * Returns {} when the file has no leading `---` fence. Not a general YAML parser
 * — the wiki's generator only ever emits this shape.
 *
 * The nested level exists for `~/.claude/projects` (the `memory` wiki), whose
 * generator files `type`/`node_type` under a `metadata:` block: 213 of its 289
 * pages keep their type there, out of reach of a key regex anchored at column 0.
 * NB the nesting was only half of why those pages read as `note` — see
 * `typeFromFrontmatter`.
 *
 * **The rule, exactly — every clause is load-bearing:**
 *
 *   - **One level only.** A child of a child is depth ≥ 2 and is ignored, along
 *     with the depth-1 block-opener that would have parented it. Depth 1 is the
 *     indent of the block's FIRST child, so a file picks its own indent width.
 *   - **`parent.child`**, so a dotted key can never collide with a top-level one
 *     (the key regex admits no `.`, so `metadata.type:` at column 0 matches
 *     nothing and reaches no caller).
 *   - **Scalar values only.** A nested INLINE array (`  tags: [a, b]`) is
 *     dropped: no consumer reads a nested key today, so the minimum additive
 *     emission is the one that cannot surprise one.
 *   - **A block that contains an indented `- ` is a LIST, and the block ends
 *     there** — nothing more is emitted for it until the next column-0 key.
 *     Both measured leaks come from treating a list item as an unparsed line
 *     that leaves the block open: a scalar SIBLING of the list arrives as a
 *     child (`sources:` + `  - a` + `  extra: leaked` ⇒ `sources.extra`), and a
 *     list OF MAPPINGS arrives as last-wins children of the parent
 *     (`sources.url = w` for the second `- name:` entry; the same shape under
 *     `metadata:` yields a `metadata.type` that CHANGES the rendered type).
 *     Forward-only — a child emitted before the marker stands.
 *   - **A `#` comment line is skipped at any indent.** A column-0 `#` is not a
 *     dedent out of the block; reading it as one made `metadata:` + `# c` +
 *     `  type: project` parse to `{}`.
 *   - **Indentation is SPACES.** Indent is compared by character count, so a
 *     tab-led child would set `childIndent = 1` and drop every 2-space sibling
 *     after it as depth ≥ 2. A tab-led line is not a child at all.
 *   - **The parent key's own emission is UNCHANGED.** A value-less `sources:` /
 *     `metadata:` line stays dropped exactly as before (`if (!raw) continue`),
 *     and only its scalar children are ADDED. This is the clause that keeps the
 *     change additive: `lint.ts`'s `checkMissingSources` reads `fm.sources` to
 *     decide whether a concept page cites anything, and `huginn-nav/wiki` has
 *     117 pages carrying a `sources:` block — a nested MAPPING (an `umbrella:`
 *     inline array plus `jira:`/`code:` lists of flow mappings), which survives
 *     unread through the scalar-only, inline-array and list clauses together.
 *     Making the parent truthy would silently retire a live finding on all 117.
 *
 * One emitted shape is landed-as-is: an indented prose CONTINUATION containing a
 * `word:` under a value-less key (`description:` + `  Note: x` ⇒
 * `description.Note`). 0 occurrences measured across the six registered roots.
 *
 * The nine non-test callers read named keys only (`type`/`title`/`sources`/
 * `updated`/`tags`/`url`/`date`/the plan fields) — `lint.ts` (×2),
 * `gardener/{apply,draft,source-drafter,synthesis-drafter,runner}.ts`,
 * `plans/source.ts`, `scripts/backfill-wiki-pubdates.ts` (×2) and this file — so
 * nothing enumerates the map and the nested keys are inert everywhere they are
 * not asked for by name.
 */
export function parseFrontmatter(content: string): Record<string, string | string[]> {
  // The fence detection is `splitFrontmatter` (`page-text.ts`) — ONE rule, shared
  // with `stripFrontmatter` below and with `git-dates.ts`'s metadata-only rule,
  // which is allowed to forgive a changed line only INSIDE this block.
  const body = splitFrontmatter(content).frontmatter;
  if (body === null) return {};

  const out: Record<string, string | string[]> = {};
  // The value-less top-level key whose children we are collecting, and the
  // indent that defines depth 1 for that block (set by its first child line —
  // the file picks its own indent width, and anything deeper than the first
  // child is depth ≥ 2).
  let parent: string | null = null;
  let childIndent: number | null = null;
  for (const rawLine of body.split("\n")) {
    // A CRLF file's every line ends in `\r`, which `.` does NOT match — so the
    // key regex below failed on every line and a CRLF page parsed to `{}`: no
    // type, no tags, no title, and (since the provenance keys landed) no
    // sessions or Jira keys either. It was cosmetic while every writer was
    // muninn's own; it is load-bearing now that an EXTERNAL process
    // (claude-usage's `wiki-stamp`) owns four of these keys and a page can
    // arrive from a Windows checkout or a CRLF-normalizing editor. Stripped per
    // LINE rather than from the whole document, so a lone `\r` inside a value is
    // left alone.
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    // A blank line neither closes a block nor parses. Nor does a comment, at ANY
    // indent: a column-0 `#` is not a dedent out of the block, and reading it as
    // one dropped every child after it (`metadata:` + `# c` + `  type: project`
    // parsed to `{}`).
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m) {
      const key = m[1]!;
      const raw = m[2]!.trim();
      // A value-less top-level key opens a nested block; a valued one closes any
      // block that was open. Either way its OWN emission is what it always was.
      parent = raw ? null : key;
      childIndent = null;
      if (!raw) continue;
      if (raw.startsWith("[") && raw.endsWith("]")) {
        out[key] = splitInlineArray(raw.slice(1, -1));
      } else {
        out[key] = unquote(raw);
      }
      continue;
    }
    if (parent !== null && /^ +-/.test(line)) {
      // A space-indented `- ` anywhere under the block proves the block is a
      // LIST, and a list is not a scalar: emit nothing more for it. Ending it
      // here is what stops the two measured leaks — a scalar sibling of the list
      // (`sources:` + `  - a` + `  extra: leaked` ⇒ `sources.extra`) and, worse,
      // the fields of a list OF MAPPINGS arriving as last-wins children of the
      // parent (`  - name: X` / `    url: u` / `  - name: Z` / `    url: w` ⇒
      // `sources.url = w`; the same shape under `metadata:` ⇒ a `metadata.type`
      // that CHANGES the page's rendered type). Forward-only: children emitted
      // before the marker stand, since each was a real scalar where it appeared.
      parent = null;
      childIndent = null;
      continue;
    }
    // Indentation is SPACES, deliberately: indent is compared by character
    // count, so a mixed tab/space block mis-measures (a `\t` child sets
    // childIndent = 1 and every 2-space sibling after it reads as depth ≥ 2 and
    // is dropped). A tab-led line is therefore not a child at all.
    const nested = parent === null ? null : line.match(/^( +)([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!nested) {
      // Anything else — a bare continuation, a non-key line — ends the block
      // unless it is space-indented, in which case it is an unparsed line
      // INSIDE the block and the scalar children around it still count.
      if (!line.startsWith(" ")) parent = null;
      continue;
    }
    const indent = nested[1]!.length;
    if (childIndent === null) childIndent = indent;
    if (indent !== childIndent) continue; // depth ≥ 2 (or a dedent we won't guess at)
    const raw = nested[3]!.trim();
    // Scalar only: a value-less child opens a depth-2 block (ignored by the
    // indent rule above) and an inline array is not a scalar.
    if (!raw || (raw.startsWith("[") && raw.endsWith("]"))) continue;
    out[`${parent}.${nested[2]!}`] = unquote(raw);
  }
  return out;
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * The items of an inline-array body, cut at its commas: each as written and as
 * read, without its quotes. A quote opens first in an item or in something
 * nested in it (`['x, y']`, `{a: 'x'}`, `{"a":"x"}`), or anywhere in an item
 * that began with one; elsewhere it is a letter, as in `Baker's Dozen`. YAML's
 * escapes inside quotes (`''`, `\"`) are not read.
 */
export function inlineArrayItems(body: string): { raw: string; value: string }[] {
  const items: { raw: string; value: string }[] = [];
  let raw = "", value = "", quote = "", quoted = false;
  let prev = ""; // the last character that is not a space; "closed" for a closing quote
  let opens: "first" | "nested" | "" = "first"; // what a quote here would be first in
  const end = () => {
    if (raw.trim()) items.push({ raw: raw.trim(), value: value.trim() });
    raw = value = prev = "";
    quoted = false;
    opens = "first";
  };
  for (const ch of body) {
    if (ch === "," && !quote) {
      end();
      continue;
    }
    raw += ch;
    if (ch === quote) {
      quote = "";
      prev = "closed";
    } else if (!quote && (ch === '"' || ch === "'") && (opens || quoted)) {
      quote = ch;
      quoted ||= opens === "first";
    } else {
      value += ch;
      if (quote) continue;
      if (ch.trim()) {
        opens = ch === "[" || ch === "{" || (ch === ":" && prev === "closed") ? "nested" : "";
        prev = ch;
      } else if (prev === ":") opens = "nested";
    }
  }
  end();
  return items;
}

/** What {@link inlineArrayItems} reads, empty items left out. */
export function splitInlineArray(body: string): string[] {
  return inlineArrayItems(body).map((i) => i.value).filter(Boolean);
}

/** Re-exported from the IO-free `wikilinks.ts`, which `frontmatter-lists.ts`
 *  reads too without importing this module. */
export { extractWikilinks } from "./wikilinks.ts";

/** Where each link sits on `content`, images included: the grammar
 *  {@link extractMarkdownLinks} reads, for callers that need a link's position
 *  (the Stale check's windows and edit checks). */
export function markdownLinkSpans(content: string): { start: number; end: number; image: boolean }[] {
  return linksAndImages(content).map(({ start, end }) => ({ start, end, image: content[start] === "!" }));
}

/**
 * Extract relative markdown link targets — `[text](target.md)`,
 * `[text](target.mdx)`, or `[text](target.html)` — from raw page content. Wikis
 * that use plain relative links instead of Obsidian [[wikilinks]] (e.g. mimir,
 * melosys-kode-wiki) join the same link graph through these, native `.mdx` pages
 * are first-class link targets, and relative `.html` links let markdown pages
 * backlink standalone explainers. Returns deduped, URL-decoded targets ending in
 * `.md`, `.mdx`, or `.html` (case-insensitive), with any `#anchor` fragment
 * stripped, still *relative to the linking page* (resolution happens in
 * `resolveMarkdownTargets`). Skips: images (`![...](...)`), absolute URLs / any
 * `scheme:` target (http:, https:, mailto:, …), absolute filesystem paths
 * (leading `/`), and targets that are neither `.md` nor `.html`. Like
 * `extractWikilinks`, this does not special-case fenced code blocks — matching
 * that function's behavior.
 */
export function extractMarkdownLinks(content: string): string[] {
  const targets = new Set<string>();
  for (const link of linksAndImages(content)) {
    if (content[link.start] === "!") continue; // leading '!' → image, not a link
    let target = link.target.trim();
    if (!target) continue;
    // Drop a link title: [text](url "title") → url
    const sp = target.search(/\s/);
    if (sp !== -1) target = target.slice(0, sp);
    // Strip an #anchor fragment; a bare same-page anchor (#foo) isn't a page link.
    const hash = target.indexOf("#");
    if (hash === 0) continue;
    if (hash > 0) target = target.slice(0, hash);
    if (!target) continue;
    // Ignore absolute URLs / any scheme: prefix and absolute filesystem paths.
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) continue;
    if (target.startsWith("/")) continue;
    let decoded = target;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      // Malformed %-escape — keep the raw form so a real .md link isn't lost.
    }
    const lower = decoded.toLowerCase();
    if (!lower.endsWith(".md") && !lower.endsWith(".mdx") && !lower.endsWith(".html")) continue;
    targets.add(decoded);
  }
  return [...targets];
}

/**
 * An `<Embed …>` tag OWNING one line, in the two spellings `tryParseComponent`
 * accepts for a childless `Embed`: self-closing (`… />`) and immediately closed
 * (`…></Embed>`). `Embed` is a BLOCK component, so nothing renders a mid-sentence
 * one, and the line must carry nothing else — `tryParseComponent` matches the
 * TRIMMED line and refuses a self-closing tag with any `rest`.
 *
 * Every part of that is a shape the first cut accepted and the renderer refuses,
 * each one a page folded away while the reader saw the embed's fallback line:
 *
 *  - **`/>` or `></Embed>`, never a bare `>`** — an open tag with no closing tag
 *    below it falls through as text.
 *  - **`[ \t]`, never `\s`, between and around the attributes** — `\s` crosses a
 *    newline, so `<Embed\n src="…" />` and a `>` on the next line both matched a
 *    tag the parser never sees, which is why
 *    `COMPONENT_TAG_SOURCE_SINGLE_LINE` exists at all.
 *  - **`$` after the tag** — trailing prose makes it not a block.
 *
 * Anchored per line through the `m` flag. The multi-line PAIRED form
 * (`<Embed …>` … `</Embed>` on a later line) renders and is deliberately NOT
 * matched: it pairs nothing, which is the safe direction (an unfolded row), and
 * no page in either live wiki spells it that way.
 */
const EMBED_TAG_RE =
  /^[ \t]*<Embed((?:[ \t]+[A-Za-z][\w-]*="[^"\n]*")*)[ \t]*(?:\/>|><\/Embed>)[ \t]*$/gm;

/**
 * The `.html` pages a markdown page EMBEDS, resolved to wiki-relative paths —
 * the input to the pairing pass's rule 3, and nothing else. It deliberately does
 * NOT feed `index.outgoing`: an embedded diagram is part of the page, while a
 * link to one is a citation, and folding every cited explainer under its citer
 * would move pages the author never attached.
 *
 * Three rules, each one a way a naive scan pairs something the reader never sees:
 *
 *  - **Frontmatter is not body** (`stripFrontmatter`) and **fenced and inline
 *    code is masked** (`markdownCodeRegions`), so a page DOCUMENTING this
 *    feature — a plan page quoting `<Embed src="./x.html">` in a fence, or in a
 *    frontmatter block scalar, whose lines really can start with the tag —
 *    adopts nothing. mimir's own plan pages carry such quotes.
 *  - **The attribute set goes through `parseEmbedAttrs`**, the server render's
 *    own gate: a scheme, a leading slash, a query, a non-`.html` target and a
 *    malformed `height` are all refused there, so a `src` the reader would
 *    render as its fallback line pairs nothing here either.
 *  - **The path is joined by `resolveEmbedRelPath`**, the same join the client
 *    does, `..` included — so a target escaping the wiki root (`null`) is
 *    dropped rather than clamped to something inside it.
 *
 * Returns normalized (lowercased) relPaths, deduped, in first-occurrence order.
 */
export function extractEmbedTargets(content: string, fromRelPath: string): string[] {
  if (!content.includes("<Embed")) return [];
  // The BODY, so a frontmatter block scalar quoting the tag cannot pair a page.
  const body = stripFrontmatter(content);
  const regions = markdownCodeRegions(body);
  const out: string[] = [];
  const seen = new Set<string>();
  EMBED_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EMBED_TAG_RE.exec(body)) !== null) {
    // The tag's own offset, not the line's: the region test asks about the `<`.
    const tagAt = m.index + m[0].indexOf("<");
    if (inProtectedRegion(tagAt, regions)) continue;
    const attrs: Record<string, string> = {};
    // The block parser's OWN attribute regex, not a copy of it: the two have to
    // read `src`/`height` the same way or the gate below judges a different tag.
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(m[1] ?? "")) !== null) attrs[a[1]!] = a[2]!;
    const parsed = parseEmbedAttrs(attrs);
    if (!parsed) continue;
    const resolved = resolveEmbedRelPath(fromRelPath, parsed.src);
    if (resolved === null) continue;
    const key = normalizeRelPath(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}


/**
 * The repos a BARE `<repo>#N` / `<repo> #N` prose reference may name. A bare
 * `#N` with no repo at all is deliberately not a PR reference — in this corpus
 * it is a heading anchor or a count — so the form needs a known name in front
 * of it, and the owner defaults to {@link PR_REF_OWNER}.
 *
 * Derived from what the wikis already name: mimir's read-only dry run
 * (`scripts/lint-series-dryrun.ts`, the measurement behind campaign 2's table)
 * matched `muninn|claude-usage|huginn|yggdrasil`; the three added here are the
 * other repos those wikis' pages talk about by name.
 *
 * A name this list is missing costs a pairing, never a wrong one: the
 * `owner/repo#N` and `…/pull/N` shapes stay open to every repo.
 */
export const PR_REF_REPOS: readonly string[] = [
  "muninn",
  "huginn",
  "mimir",
  "yggdrasil",
  "claude-usage",
  "claude-skills",
  "claude-hivemind",
];

/** The owner a bare `<repo>#N` resolves to. Every repo in {@link PR_REF_REPOS}
 *  is this account's; the two explicit shapes carry their own owner. */
export const PR_REF_OWNER = "RuneLind";

/**
 * The three PR-reference shapes, as ONE alternation so a left-to-right scan
 * settles which one a span is. Order is load-bearing:
 *
 *  1. `https://github.com/<owner>/<repo>/pull/N` — groups 1–3. ANY owner: a
 *     pull URL carries its own proof of being one.
 *  2. `<owner>/<repo>#N` — groups 4–6. Before shape 3, so the `muninn#543`
 *     inside `RuneLind/muninn#543` is not read as a bare form (it would
 *     normalize to the same ref, but the owner would be a guess).
 *  3. The bare prose form `<repo>#N` / `<repo> #N`, {@link PR_REF_REPOS} only —
 *     groups 7–8.
 *
 * ⚠️ **Shape 2 is the permissive one, and its two callers gate it differently.**
 * `<a>/<b>#N` is also what an anchor link, a wikilink fragment and a version
 * string look like, so in a BODY scan {@link extractPrRefs} keeps it only for
 * {@link PR_REF_OWNER} (matched without case). Measured, without that gate
 * `[x](plans/foo#3)`, `[[plans/index#3]]` and `v1.2/3.4#5` each minted a ref
 * that pairs pages, and mimir's `log.md` carries a live `Jira-Cloud/PR#165`.
 * {@link normalizePrRef} — one AUTHORED `prs:` entry, anchored end to end —
 * keeps any owner, matching `PR_COORDINATE` in `provenance.ts`, the
 * single-value sibling: the documented frontmatter shape is
 * `prs: [navikt/melosys-api#1234, RuneLind/muninn#543]`, and an authored entry
 * is a declaration where a prose span is a guess.
 *
 * The lookbehind on shapes 2 and 3 is what keeps a longer path out: in
 * `src/wiki/store.ts` the `wiki` and `store.ts` segments are both preceded by
 * `/`, so neither starts a match, and `x-muninn#5` is not `muninn#5`. `@` is in
 * that class for the same reason — `rune@muninn#5` is a handle, not a PR.
 *
 * One optional space before the `#` and no more: the dry run allowed up to 12
 * arbitrary characters there, which reads `muninn` and a `#12` two clauses
 * later as one reference.
 */
const PR_REF_SOURCE = [
  "https?://github\\.com/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/pull/(\\d+)",
  "(?<![A-Za-z0-9._/@-])([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)#(\\d+)",
  `(?<![A-Za-z0-9._/@-])(${PR_REF_REPOS.join("|")})[ \\t]?#(\\d+)`,
].join("|");

/** The scanning form, for a page BODY. */
const PR_REF_RE = new RegExp(PR_REF_SOURCE, "g");

/** The whole-value form, for ONE authored `prs:` entry. Same three shapes,
 *  same group numbers — the alternation is wrapped, not re-spelled. */
const PR_REF_ANCHORED_RE = new RegExp(`^(?:${PR_REF_SOURCE})$`);

/** Is this shape-2 owner the account whose PRs this corpus is about? */
function isKnownPrOwner(owner: string): boolean {
  return owner.toLowerCase() === PR_REF_OWNER.toLowerCase();
}

/** The stamp CLI's spelling — what `PR_COORDINATE` (`provenance.ts`) parses and
 *  what a `prs:` line is written as. */
function prRefOf(owner: string, repo: string, n: string): string {
  return `${owner}/${repo}#${n}`;
}

/**
 * Normalize ONE authored PR reference — a frontmatter `prs:` entry — to the
 * stamp CLI's `owner/repo#n` spelling, so a page whose frontmatter says
 * `muninn#550` and a page whose body says `muninn #550` share a ref rather than
 * carrying two spellings of it. `undefined` when the WHOLE value is no
 * recognized shape.
 *
 * **Anchored**, which is the difference between reading a value and scanning
 * one: unanchored, `prs: [see muninn#5 and huginn#6]` normalized to
 * `RuneLind/muninn#5` — a ref the page never declared — and every other page
 * naming that PR then read as the same piece of work.
 *
 * Refusing rather than keeping the raw value is the other half. The `jira`
 * precedent (keep the typo, it pairs with nothing) does not transfer: two pages
 * both parked on `TBD` carry two identical unparseable entries, which is exactly
 * the {@link RELATED_SHARED_PRS_MIN} threshold. The page's own provenance strip
 * still renders `meta.prs` verbatim — this is the DERIVED index field.
 */
export function normalizePrRef(raw: string): string | undefined {
  const m = PR_REF_ANCHORED_RE.exec(raw.trim());
  if (!m) return undefined;
  if (m[1]) return prRefOf(m[1], m[2]!, m[3]!);
  if (m[4]) return prRefOf(m[4], m[5]!, m[6]!);
  return prRefOf(PR_REF_OWNER, m[7]!, m[8]!);
}

/**
 * Every PR this page's BODY names, normalized and deduped in first-occurrence
 * order. The derived half of {@link WikiPageMeta.prRefs}.
 *
 * Frontmatter is not body (`stripFrontmatter`) and **fenced and inline code is
 * masked** (`markdownCodeRegions`) — the same two rules `extractEmbedTargets`
 * applies, and for the same measured reason: the pages that talk about this
 * feature quote the shapes it matches, and a plan documenting `muninn #550`
 * inside a fence must not be paired with the PR.
 *
 * Deduplication is case-insensitive on the whole ref, keeping the first
 * spelling seen — `RuneLind/muninn#5` and `runelind/muninn#5` are one PR.
 */
export function extractPrRefs(content: string): string[] {
  const body = stripFrontmatter(content);
  const regions = markdownCodeRegions(body);
  const out: string[] = [];
  const seen = new Set<string>();
  PR_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PR_REF_RE.exec(body)) !== null) {
    if (inProtectedRegion(m.index, regions)) continue;
    // Shape 2 in prose needs the known owner — see the regex's own docstring.
    if (m[4] && !isKnownPrOwner(m[4])) continue;
    const ref = m[1]
      ? prRefOf(m[1], m[2]!, m[3]!)
      : m[4]
        ? prRefOf(m[4], m[5]!, m[6]!)
        : prRefOf(PR_REF_OWNER, m[7]!, m[8]!);
    const key = ref.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/**
 * {@link WikiPageMeta.prRefs} for one page: the authored `prs:` list first, then
 * whatever the body names, normalized through one spelling and deduped
 * case-insensitively. `undefined` — never `[]` — when the page names none,
 * which is most pages of every wiki (`sessions`' rule: an empty array per page
 * is payload that says nothing).
 *
 * Frontmatter first because it is the authored answer: when the two disagree on
 * spelling, the declared one is the one kept. A declared entry that is no
 * recognized shape is DROPPED rather than carried — see {@link normalizePrRef}.
 */
export function pagePrRefs(
  declared: string[] | undefined,
  content: string,
): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  const authored = (declared ?? [])
    .map(normalizePrRef)
    .filter((ref): ref is string => ref !== undefined);
  for (const raw of [...authored, ...extractPrRefs(content)]) {
    const key = raw.toLowerCase();
    if (!raw || seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out.length ? out : undefined;
}

/**
 * Resolve extracted relative `.md`/`.html` targets against the linking page's own
 * location within the wiki, returning normalized, lowercased target relPaths
 * that stay inside the wiki root. Targets that escape the root via `../` are
 * dropped. Lowercasing mirrors the case-insensitive `resolve()` used for the
 * wikilink graph so both link kinds match pages the same way.
 */
export function resolveMarkdownTargets(fromRelPath: string, targets: string[]): string[] {
  const dir = path.posix.dirname(fromRelPath);
  const out: string[] = [];
  for (const t of targets) {
    const joined = path.posix.normalize(path.posix.join(dir, t));
    if (joined === ".." || joined.startsWith("../")) continue; // escaped the root
    out.push(normalizeRelPath(joined));
  }
  return out;
}

/** The {@link normalizeRelPath} keys a path-form wikilink is looked up under, in
 *  order: from the wiki root, with `.md` before `.mdx` when it names no ending.
 *  None for a link without a `/`, which is a name. */
export function wikilinkPathKeys(target: string): string[] {
  const t = target.trim().toLowerCase();
  if (!t.includes("/")) return [];
  return (isMarkdownWikiPath(t) ? [t] : [`${t}.md`, `${t}.mdx`]).map(normalizeRelPath);
}

/**
 * The body content after the frontmatter fence — `splitFrontmatter`'s other half,
 * so it SHARES `parseFrontmatter`'s fence detection rather than mirroring it: a
 * leading `---` with a closing `\n---`; the body starts on the line after the
 * closing fence. Returns the whole content when there is no fence.
 */
export function stripFrontmatter(content: string): string {
  return splitFrontmatter(content).body;
}

/**
 * Words in a page body after the frontmatter, with every `[[wikilink]]` and
 * `[text](target)` link removed whole: what the page says besides its links.
 * An index page is mostly links, so this over its outlink count separates an
 * index from a long page that also links a lot.
 */
export function proseWordCount(content: string): number {
  const body = replaceWholeLinks(stripFrontmatter(content), " ");
  let n = 0;
  for (const w of body.split(/\s+/)) if (w) n++;
  return n;
}

/** A link target that survives outside the wiki — everything else is a path only
 *  the reader can resolve. Deliberately a SCHEME test, not an extension test:
 *  mimir links `.md`, `.mdx`, `.html` AND extension-less relative paths. */
const EXTERNAL_LINK_SCHEME_RE = /^\s*(?:https?|mailto):/i;

/**
 * Flatten a page body's INTERNAL links to their display text, for a body that is
 * about to leave the wiki (a shared summary, a pasted post): `[[Target|Display]]`
 * and `[[Target]]` become their label, and any `[text](target)` — or
 * `![alt](target)` — whose target is not `http(s):`/`mailto:` becomes its label,
 * because that target resolves only inside the reader.
 *
 * Real external links and ALL emphasis are left untouched — this is deliberately
 * NOT the Atlas blurb's private `flattenLinks`, which also discards external URLs
 * and strips `*`/`_`/backtick markers. A shared post must keep its working links
 * and its bold.
 *
 * Code-region-aware: fenced blocks and inline backtick spans pass through
 * verbatim, so a documented `[[wikilink]]` or a relative path in a code sample
 * survives.
 */
export function flattenWikiLinks(body: string): string {
  return replaceLinksOutsideCode(
    body,
    (target, label) => (label?.trim() ? label : target).trim(),
    // Markdown link/image: external targets keep the whole construct (including
    // any link title), everything else collapses to its label.
    (whole, label, target) => (EXTERNAL_LINK_SCHEME_RE.test(target) ? whole : label.trim()),
  );
}

/**
 * Flatten a prose line into genuinely plain text for the Atlas blurb:
 * `[[Target|Display]]`→`Display`, `[[Target]]`→`Target`, images `![alt](url)`→`alt`
 * (dropping the leading `!`), links `[text](url)`→`text`, and inline emphasis/code
 * markers (`**`, `__`, backticks, and boundary `*`/`_`) removed. A simple
 * markers-removal pass — not a markdown parser — so interior underscores in
 * `some_var_name` are left alone (they're never at a word boundary).
 *
 * Exported for its own unit test only — {@link extractDesc} feeds it one line at
 * a time, so the `\n` exclusion below is unreachable through the public surface
 * and a test driving it from there cannot fail when the exclusion is removed.
 */
export function flattenLinks(s: string): string {
  // `\n`-free for {@link WIKILINK_RE}'s reason. Its caller feeds it one line at
  // a time today, so this is the invariant made explicit rather than a fix.
  const named = replaceWikilinkInners(s, (_m, inner) => inner.split("|").pop()!.trim());
  // Images `![alt](url)` → alt (drop the leading `!`); links `[text](url)` → text.
  let flat = "";
  let at = 0;
  for (const link of linksAndImages(named)) {
    flat += named.slice(at, link.start) + link.label.trim();
    at = link.end;
  }
  return (flat + named.slice(at))
    // Strip bold/code markers, then leading/trailing (wrapping) `*`/`_` emphasis.
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\s)[*_]+/g, "$1")
    // Only from a run's first sign, or a long run inside a word is read again from each of its signs.
    .replace(/(?<![*_])[*_]+(\s|$)/g, "$1");
}

/** Whitelisted component tags (open/close/self-closing) on ONE line, derived from
 *  the shared markdown-AST source of truth — the same strip `src/wiki/similar.ts`
 *  applies to its search query. Compiled here rather than imported from
 *  `similar.ts` because that module imports this one (the read side), and the
 *  cycle would be a layering inversion for a two-line helper. */
const COMPONENT_TAG_RE = new RegExp(COMPONENT_TAG_SOURCE, "g");

/** Remove whitelisted component tags from a line, leaving their inner prose. */
function stripComponentTags(line: string): string {
  return line.replace(COMPONENT_TAG_RE, "");
}

const SOURCE_PUBDATE_RE = /^Source:.*?(\d{4}-\d{2}-\d{2})/m;

/**
 * Publication date (`YYYY-MM-DD`) from a source page's body `Source: …,
 * YYYY-MM-DD` line (e.g. `Source: YouTube, 2026-03-25 — https://…`). Undefined
 * when the page has no such line. Scans the raw content — the `Source:` line lives
 * in the body, never the frontmatter, and `^…/m` anchors it to a line start.
 */
export function extractPubDate(content: string): string | undefined {
  const m = content.match(SOURCE_PUBDATE_RE);
  return m ? m[1] : undefined;
}

/**
 * First prose line of a page — the Atlas node blurb. Skips the frontmatter, then
 * the first non-empty line that is not a heading (`#`), list item (`-`/`*`/`+`/
 * `1.`), blockquote/callout (`>`), horizontal rule (`---`/`***`/`___`), HTML
 * comment or JSX/HTML component tag (`<…`), markdown table row (`|…`), a
 * `Source:` line, or a `URL:`/`Date:`/`Updated:`/`Created:`/`Tags:` metadata line
 * (real source pages lead with a bare `URL: https://…` above the prose).
 * `[[wikilinks]]`/`[md](links)` are flattened to display text and inline emphasis
 * markers stripped so no raw markup or leaked YAML reaches the UI. Undefined when
 * the page has no qualifying prose line.
 */
export function extractDesc(content: string): string | undefined {
  const body = stripFrontmatter(content);
  for (const raw of body.split("\n")) {
    // Component tags go FIRST, before the line-shape checks: a paragraph opening
    // with `<Fact n="1" v="ok">…` is prose, not markup, and the `startsWith("<")`
    // skip below would otherwise drop it and blurb the NEXT paragraph — while a
    // mid-line `<Fact …>` would leak literal JSX into the Atlas node blurb.
    const line = stripComponentTags(raw.trim()).trim();
    if (!line) continue;
    if (line.startsWith("#")) continue; // heading
    if (line.startsWith(">")) continue; // blockquote / callout
    if (line.startsWith("<")) continue; // html comment OR a JSX/HTML component tag
    if (line.startsWith("|")) continue; // markdown table row
    if (/^Source:/.test(line)) continue; // the source-attribution line
    if (/^(URL|Date|Updated|Created|Tags):/.test(line)) continue; // metadata line, not prose
    if (/^[-*+]\s/.test(line)) continue; // bullet list
    if (/^\d+[.)]\s/.test(line)) continue; // ordered list
    if (/^([-*_])\1{2,}$/.test(line)) continue; // horizontal rule
    const flat = flattenLinks(line).trim();
    if (flat) return flat;
  }
  return undefined;
}

const VALID_TYPES: string[] = ["source", "concept", "entity", "analysis", "note"];

const WIKI_READER_CONFIG_FILE = ".wiki-reader.json";

/** True when `v` is a flat object whose every value is a string. */
function isStringRecord(v: unknown): v is Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.values(v as Record<string, unknown>).every((x) => typeof x === "string");
}

/**
 * True when `v` is an array of strings — the `include` shape.
 *
 * Blank entries are deliberately ACCEPTED here and dropped by
 * {@link normalizeIncludeGlobs} instead. A single stray `""` (a trailing comma in
 * a hand-edited file, an editor's empty row) used to invalidate the entire list
 * and silently un-scope the scan — the loudest possible consequence for the
 * quietest possible typo, and exactly backwards on the root the key exists for.
 */
function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Trim, strip one leading `./`, drop blanks. The scan matches wiki-relative
 *  paths carrying no `./` prefix, so `./x/**` would otherwise match nothing while
 *  looking correct. */
function normalizeIncludeGlobs(entries: string[]): string[] {
  const out: string[] = [];
  for (const raw of entries) {
    const trimmed = raw.trim();
    const rel = trimmed.startsWith("./") ? trimmed.slice(2).trim() : trimmed;
    if (rel) out.push(rel);
  }
  return out;
}

/** Alias keys the map cannot hold — see the refusal inside `parseProjectRule`. */
const RESERVED_ALIAS_KEYS = ["__proto__", "constructor", "prototype"];

/**
 * Parse the optional `project` declaration. Absent, or anything that isn't a
 * plain object, ⇒ `null` (no rule at all). A sub-field of the wrong TYPE is
 * warned about and dropped on its own, leaving the rest of the rule standing —
 * the fields are six independent rules rather than one setting, so a typo'd
 * `aliases` must not silently retire the folder rules that were working.
 *
 * Entries are trimmed and blanks dropped, the same normalization `titleFrom`
 * gets — in the string LISTS and in `aliases`, whose keys and values get it per
 * entry: a stray `""` from a trailing comma in a hand-edited file would
 * otherwise sit in `pathFolders` matching the empty first segment of nothing, or
 * in `filePrefixFolders` looking like a configured folder, and a blank alias
 * value would ship a page a `project: ""` the facet cannot name.
 */
function parseProjectRule(raw: unknown, root: string): WikiProjectRule | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    log.warn("{file} at {root}: project is not an object — ignoring the whole rule", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const strings = (key: string): string[] => {
    if (obj[key] === undefined) return [];
    if (!isStringArray(obj[key])) {
      log.warn("{file} at {root}: project.{key} is not an array of strings — ignoring it", {
        file: WIKI_READER_CONFIG_FILE,
        root,
        key,
      });
      return [];
    }
    return (obj[key] as string[]).map((s) => s.trim()).filter((s) => s.length > 0);
  };
  let pageFolder = "";
  if (obj.pageFolder !== undefined) {
    if (typeof obj.pageFolder !== "string") {
      log.warn("{file} at {root}: project.pageFolder is not a string — ignoring it", {
        file: WIKI_READER_CONFIG_FILE,
        root,
      });
    } else {
      pageFolder = obj.pageFolder.trim();
    }
  }
  let tagFallback = false;
  if (obj.tagFallback !== undefined) {
    if (typeof obj.tagFallback !== "boolean") {
      log.warn("{file} at {root}: project.tagFallback is not a boolean — ignoring it", {
        file: WIKI_READER_CONFIG_FILE,
        root,
      });
    } else {
      tagFallback = obj.tagFallback;
    }
  }
  const aliases: Record<string, string> = {};
  if (obj.aliases !== undefined) {
    if (!isStringRecord(obj.aliases)) {
      log.warn("{file} at {root}: project.aliases is not a string→string map — ignoring it", {
        file: WIKI_READER_CONFIG_FILE,
        root,
      });
    } else {
      // Same trim-and-drop-blanks normalization the string lists get, per ENTRY:
      // a blank VALUE would ship `project: ""` — a facet bucket with no name —
      // and an untrimmed one splits the facet from the same name written plainly.
      //
      // A RESERVED key is refused through the same door, because the assignment
      // below cannot honour it: `aliases["__proto__"] = v` on a plain object hits
      // the prototype SETTER and creates no own key at all, so the entry would be
      // dropped in silence — the wiki declared an alias and the reader ignored it
      // with no way to tell. `constructor`/`prototype` DO assign, but every read
      // is `Object.hasOwn`-guarded (see `hasProjectAlias`), so refusing all three
      // at the parse keeps one rule instead of three behaviours.
      for (const [rawKey, rawValue] of Object.entries(obj.aliases)) {
        const key = rawKey.trim();
        const value = rawValue.trim();
        if (!key || !value || RESERVED_ALIAS_KEYS.includes(key)) {
          log.warn(
            "{file} at {root}: project.aliases entry {key} has a blank key or value, or a reserved key — ignoring it",
            { file: WIKI_READER_CONFIG_FILE, root, key: rawKey },
          );
          continue;
        }
        aliases[key] = value;
      }
    }
  }
  const rule: WikiProjectRule = {
    pathFolders: strings("pathFolders"),
    pageFolder,
    filePrefixFolders: strings("filePrefixFolders"),
    frontmatter: strings("frontmatter"),
    tagFallback,
    aliases,
  };
  // A rule can be well-formed and still be dead: `pageFolder` and `pathFolders`
  // are the ONLY two sources of the known set (see `collectKnownProjects`), so
  // without either of them rule 3 can never match anything, and rule 5 can only
  // answer through an alias. Say so once — a silently inert declaration is
  // indistinguishable from one that simply found no pages.
  if (!rule.pageFolder && rule.pathFolders.length === 0) {
    const inert: string[] = [];
    if (rule.filePrefixFolders.length > 0) inert.push("filePrefixFolders");
    if (rule.tagFallback && Object.keys(rule.aliases).length === 0) inert.push("tagFallback");
    if (inert.length > 0) {
      log.warn(
        "{file} at {root}: project.{fields} can never match — the rule declares neither pageFolder nor pathFolders, so the known project set is always empty",
        { file: WIKI_READER_CONFIG_FILE, root, fields: inert.join(", ") },
      );
    }
  }
  return rule;
}

/**
 * Read the optional `<root>/.wiki-reader.json` per-wiki type ontology. Absent ⇒
 * null (the common case — the wiki uses the built-in five types). Malformed JSON,
 * or a `typeMap`/`typeLabels` that isn't a string map, degrades to a config with
 * only the valid halves kept (warned once per index build) — never takes the wiki
 * offline, the same philosophy as bot-config validation. Read once per index
 * build, so it inherits the index's 5-min TTL.
 */
/** `rootAliases` as `readWikiReaderConfig` keeps them: path strings, normalized, no `.`/`..` segment. */
function rootAliasesOfConfig(raw: unknown): string[] {
  return isStringArray(raw)
    ? [...new Set(raw.map(normalizeSpelling).filter((a) => a.length > 0 && a.split("/").every((seg) => seg !== "." && seg !== "..")))]
    : [];
}

/** The `rootAliases` of a `.wiki-reader.json`'s text; none when it is absent or not JSON. */
export function rootAliasesFromReaderText(text: string | null): string[] {
  if (text === null) return [];
  try {
    const obj: unknown = JSON.parse(text);
    return obj && typeof obj === "object" ? rootAliasesOfConfig((obj as { rootAliases?: unknown }).rootAliases) : [];
  } catch {
    return [];
  }
}

export async function readWikiReaderConfig(root: string): Promise<WikiReaderConfig | null> {
  const abs = path.join(root, WIKI_READER_CONFIG_FILE);
  let text: string;
  try {
    text = await Bun.file(abs).text();
  } catch {
    return null; // no config file — not an error, the standard case
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    log.warn("{file} at {root} is not valid JSON — ignoring: {error}", {
      file: WIKI_READER_CONFIG_FILE,
      root,
      error: loggedError(err),
    });
    return null;
  }
  const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
  if (obj.typeMap !== undefined && !isStringRecord(obj.typeMap)) {
    log.warn("{file} at {root}: typeMap is not a string→string map — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  if (obj.typeLabels !== undefined && !isStringRecord(obj.typeLabels)) {
    log.warn("{file} at {root}: typeLabels is not a string→string map — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  // Same validate-warn-degrade shape as the two above: a bad `include` is
  // dropped (⇒ scan everything) rather than taking the wiki offline. A blank
  // ENTRY is not "bad" — it is normalized away (see `isStringArray`).
  if (obj.include !== undefined && !isStringArray(obj.include)) {
    log.warn("{file} at {root}: include is not an array of glob strings — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  // Same shape again: a bad `titleFrom` degrades to "no fallback keys" ⇒ stem
  // titles, which is what every wiki without the key already gets.
  if (obj.titleFrom !== undefined && !isStringArray(obj.titleFrom)) {
    log.warn("{file} at {root}: titleFrom is not an array of frontmatter keys — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  // And again for the two keys added for the `memory` wiki. A bad `defaultType`
  // degrades to "" ⇒ the `note` fallback; a bad `folderLabels` to `{}` ⇒ folders
  // render under their own names. Neither can take the wiki offline.
  const defaultTypeRaw = typeof obj.defaultType === "string" ? obj.defaultType.trim() : "";
  const defaultTypeShapeOk = typeof obj.defaultType === "string" && defaultTypeRaw.length > 0;
  if (obj.defaultType !== undefined && !defaultTypeShapeOk) {
    log.warn("{file} at {root}: defaultType is not a non-empty string — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  // `explainer` is the ONE type that changes how a page is SERVED rather than how
  // it is labelled: the reader renders an explainer in a sandboxed iframe off
  // `/api/wiki/html`, which streams the file's RAW bytes as `text/html`. Since
  // `defaultType` catches every page nothing else typed, declaring it would serve
  // the wiki's whole untyped markdown corpus as HTML documents. Refused outright.
  const defaultTypeIsExplainer = defaultTypeShapeOk && defaultTypeRaw === "explainer";
  if (defaultTypeIsExplainer) {
    log.warn(
      '{file} at {root}: defaultType "explainer" is refused — it would serve untyped markdown as raw HTML in the reader\'s iframe; ignoring it',
      { file: WIKI_READER_CONFIG_FILE, root },
    );
  }
  // `note` IS the built-in fallback, so declaring it changes nothing. Not an
  // error, but silence would leave an author thinking they had configured
  // something (`typeLabels: {note: …}` is the knob they probably wanted).
  if (defaultTypeShapeOk && defaultTypeRaw === "note") {
    log.warn(
      '{file} at {root}: defaultType "note" is already the built-in fallback — the key has no effect',
      { file: WIKI_READER_CONFIG_FILE, root },
    );
  }
  const defaultTypeOk = defaultTypeShapeOk && !defaultTypeIsExplainer;
  if (obj.folderLabels !== undefined && !isStringRecord(obj.folderLabels)) {
    log.warn("{file} at {root}: folderLabels is not a string→string map — ignoring it", {
      file: WIKI_READER_CONFIG_FILE,
      root,
    });
  }
  // `cullLabels` is validated per field: a bad label warns and
  // drops itself, and the default stands in for it.
  const cull = parseCullLabels(obj.cullLabels);
  const language = parseQuestionLanguage(obj.language);
  if (language.warning) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "language", reason: language.warning });
  }
  const idLabels = parseIdLabels(obj.idLabels);
  for (const reason of idLabels.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "idLabels", reason });
  }
  const defaultLens: ReturnType<typeof parseDefaultLens> = obj.defaultLens === undefined ? { lens: null } : parseDefaultLens(obj.defaultLens);
  if (defaultLens.warning) {
    log.warn("{file} at {root}: {key} {reason}", {
      file: WIKI_READER_CONFIG_FILE,
      root,
      key: "defaultLens",
      reason: `${defaultLens.warning} — ignoring it`,
    });
  }
  const roleKeys = parseRoleKeys(obj.roleKeys);
  for (const reason of roleKeys.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "roleKeys", reason });
  }
  const statePhrases = parseStatePhrases(obj.statePhrases);
  for (const reason of statePhrases.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "statePhrases", reason });
  }
  const logKinds = parseLogKinds(obj.logKinds);
  for (const reason of logKinds.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "logKinds", reason });
  }
  const foldCheck = parseFoldCheck(obj.foldCheck);
  for (const reason of foldCheck.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "foldCheck", reason });
  }
  const systemMapLinkHeadings = parseSystemMapLinkHeadings(obj.systemMapLinkHeadings);
  for (const reason of systemMapLinkHeadings.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "systemMapLinkHeadings", reason });
  }
  for (const { key, reason } of cull.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key, reason });
  }
  const workMap = parseWorkMapReaderConfig(obj.workMap);
  if (workMap.warning) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "workMap", reason: workMap.warning });
  }
  const prGrammar = parsePrGrammar(obj.prGrammar);
  for (const reason of prGrammar.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "prGrammar", reason });
  }
  const keyKinds = parseKeyKinds(obj.keys);
  for (const reason of keyKinds.warnings) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "keys", reason });
  }
  const whatsNew = parseWhatsNewReaderConfig(obj.whatsNew);
  if (whatsNew.warning) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "whatsNew", reason: whatsNew.warning });
  }
  if (obj.rootAliases !== undefined && !isStringArray(obj.rootAliases)) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "rootAliases", reason: "is not an array of path strings: ignoring it" });
  }
  const rootAliases = rootAliasesOfConfig(obj.rootAliases);
  const discuss = parseDiscussReaderConfig(obj.discuss);
  if (discuss.warning) {
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key: "discuss", reason: discuss.warning });
  }
  // Same shape once more, one level down: `parseActivityWeights` drops a knob
  // whose value is not a finite number of the right magnitude and keeps the rest
  // of the block, so a typo costs one weight rather than the section.
  const activity = parseActivityWeights(obj.activity);
  for (const { key, reason } of activity.warnings) {
    // The KEY is its own property, not part of a pre-joined sentence: the JSONL
    // sink groups a wiki's warnings by cause only if the cause is a field.
    log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key, reason });
  }
  return {
    typeMap: isStringRecord(obj.typeMap) ? obj.typeMap : {},
    typeLabels: isStringRecord(obj.typeLabels) ? obj.typeLabels : {},
    include: isStringArray(obj.include) ? normalizeIncludeGlobs(obj.include) : [],
    titleFrom: isStringArray(obj.titleFrom)
      ? obj.titleFrom.map((k) => k.trim()).filter((k) => k.length > 0)
      : [],
    defaultType: defaultTypeOk ? defaultTypeRaw : "",
    folderLabels: isStringRecord(obj.folderLabels) ? obj.folderLabels : {},
    project: parseProjectRule(obj.project, root),
    activity: activity.weights,
    cullLabels: cull.labels,
    language: language.language,
    ...(rootAliases.length ? { rootAliases } : {}),
    idLabels: idLabels.labels,
    defaultLens: defaultLens.lens,
    roleKeys: roleKeys.keys,
    statePhrases: statePhrases.config,
    logKinds: logKinds.config,
    foldCheck: foldCheck.config,
    ...(systemMapLinkHeadings.headings ? { systemMapLinkHeadings: systemMapLinkHeadings.headings } : {}),
    workMap: { kind: workMap.kind },
    whatsNew: { mode: whatsNew.mode },
    discuss: { handoff: discuss.handoff, ...(discuss.repos ? { repos: discuss.repos } : {}) },
    prGrammar: prGrammar.grammar,
    keys: keyKinds.kinds,
    trackers: parseTrackersConfig(obj.trackers, ({ key, reason }) =>
      log.warn("{file} at {root}: {key} {reason}", { file: WIKI_READER_CONFIG_FILE, root, key, reason }),
    ),
  };
}

const WIKI_TRAILS_FILE = "trails.json";

/**
 * Read the optional `<root>/trails.json` — an array of curated Atlas trails
 * (`{title, blurb?, steps: [{page, note?}]}`). A sibling read next to
 * `.wiki-reader.json`, so it inherits the index's 5-min TTL. Absent ⇒ `[]` (the
 * common case). Malformed JSON, a non-array root, or individual entries/steps that
 * don't match the shape degrade gracefully (warned once per build) — a bad trails
 * file never takes the wiki offline, the same philosophy as bot-config validation.
 * Entries missing a `title` or steps missing a `page` are dropped; unresolvable
 * page references are NOT dropped here (the projection flags them `resolved: false`).
 */
async function readWikiTrails(root: string): Promise<WikiTrail[]> {
  const abs = path.join(root, WIKI_TRAILS_FILE);
  let text: string;
  try {
    text = await Bun.file(abs).text();
  } catch {
    return []; // no trails file — not an error, the standard case
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    log.warn("{file} at {root} is not valid JSON — ignoring: {error}", {
      file: WIKI_TRAILS_FILE,
      root,
      error: loggedError(err),
    });
    return [];
  }
  if (!Array.isArray(parsed)) {
    log.warn("{file} at {root}: expected a JSON array of trails — ignoring", {
      file: WIKI_TRAILS_FILE,
      root,
    });
    return [];
  }
  const trails: WikiTrail[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) continue; // a trail with no title is unusable
    const blurb = typeof obj.blurb === "string" ? obj.blurb : undefined;
    const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
    const steps: WikiTrailStep[] = [];
    for (const s of rawSteps) {
      if (!s || typeof s !== "object" || Array.isArray(s)) continue;
      const so = s as Record<string, unknown>;
      const page = typeof so.page === "string" ? so.page.trim() : "";
      if (!page) continue; // a step with no page reference is unusable
      const note = typeof so.note === "string" ? so.note : undefined;
      steps.push({ page, note });
    }
    trails.push({ title, blurb, steps });
  }
  return trails;
}

/**
 * The acceptance check for an AUTHORED type value: one of the five standard types,
 * the `analyses` alias, or a value the wiki declares in its `.wiki-reader.json` —
 * `typeMap` values, `typeLabels` keys, **or `defaultType`**. `null` ⇒ this key
 * carries no usable type.
 *
 * `defaultType` belongs in that vocabulary for the same reason the other two do:
 * it is a type the wiki INTRODUCES, so a page authoring it is naming something the
 * wiki knows. Leaving it out was invisible outside a `typeMap` folder (the
 * fallback produced the same answer anyway) and wrong INSIDE one — a page under
 * `projects/` carrying `type: memory-index` had its authored value rejected and
 * rendered as `subsystem`.
 *
 * Split out so the top-level and nested keys are judged by the SAME test — see
 * `typeFromFrontmatter`.
 */
function acceptDeclaredType(
  declared: string | string[] | undefined,
  config: WikiReaderConfig | null,
): WikiPageType | null {
  const raw = typeof declared === "string" ? declared : "";
  if (!raw) return null;
  if (VALID_TYPES.includes(raw)) return raw;
  if (raw === "analyses") return "analysis";
  if (
    config &&
    (Object.values(config.typeMap).includes(raw) ||
      Object.prototype.hasOwnProperty.call(config.typeLabels, raw) ||
      (config.defaultType !== "" && config.defaultType === raw))
  ) {
    return raw;
  }
  return null;
}

/**
 * Resolve a page's type. Order: an explicit frontmatter `type:` → `metadata.type`
 * (the nested level `parseFrontmatter` emits) → a typeMap lookup on the first path
 * segment (after stripping `life/`) → the built-in standard-folder fallback →
 * `note`. `.html` explainers are hardcoded `explainer` in `buildExplainerMeta`.
 *
 * The fallback to the nested key is **validity-based, not presence-based**, which
 * is the whole reason `acceptDeclaredType` exists as a separate function. A
 * `fm.type ?? fm["metadata.type"]` reads a top-level key that resolves to nothing
 * — `type: ""`, `type: bogus`, an inline-array `type: [a, b]` — as an answer and
 * never looks at the nested one, so a page whose real type sits one key away
 * rendered as `note`. "Authored usable top-level wins" is unchanged: a value that
 * PASSES the check (including one the wiki declares itself) still beats the nested
 * key, so this stays a fallback and never a merge.
 *
 * **Reaching the nested key is not the same as changing a page's type.** On the
 * memory wiki the nesting was only half of why every page read as `note`: its
 * vocabulary is `project`/`feedback`/`reference`/`user`, none of which is in
 * `VALID_TYPES`, so every page there stays `note` until `.wiki-reader.json`
 * declares them in `typeLabels`. The 44 memory pages that DO carry a top-level
 * `type:` were `note` for that second reason alone.
 */
function typeFromFrontmatter(
  fm: Record<string, string | string[]>,
  relPath: string,
  config: WikiReaderConfig | null,
): WikiPageType {
  const declared = acceptDeclaredType(fm.type, config) ?? acceptDeclaredType(fm["metadata.type"], config);
  if (declared) return declared;
  // Fall back to the folder the page lives in: the wiki's own typeMap, then
  // the built-in standard folder names.
  const byFolder = folderTypeOf(relPath, config?.typeMap);
  if (byFolder) return byFolder;
  // Last: the wiki's own `defaultType`, if it declares one. Deliberately the very
  // last link — it is the "nothing typed this page" answer, so anything that DOES
  // type a page (authored key, typeMap, standard folder) still wins — and absent,
  // it is `note` exactly as before.
  return config?.defaultType || "note";
}

/** The page name without its extension, for the three extensions the scan
 *  admits. Unlike {@link wikiPageStem} this also strips `.html`, because an
 *  explainer sitting in the wiki's `pageFolder` names a project exactly like a
 *  markdown page does — leaving `x.html` in the known set would put a value in
 *  the facet that matches nothing else. */
function projectStem(relPath: string): string {
  return path.posix.basename(relPath).replace(/\.(md|mdx|html)$/i, "");
}

/** Whether the rule's alias map NAMES this tag, own-key only (a page tagged
 *  `constructor` must not read the prototype). Rule 5's guard reads this rather
 *  than comparing before/after, so an alias mapping a name to ITSELF still
 *  counts as the wiki naming it. */
function hasProjectAlias(name: string, rule: WikiProjectRule): boolean {
  return Object.hasOwn(rule.aliases, name);
}

/** Look one name up in the rule's alias map, own-key only. No entry ⇒ the name
 *  unchanged. */
function applyProjectAlias(name: string, rule: WikiProjectRule): string {
  return hasProjectAlias(name, rule) ? rule.aliases[name]! : name;
}

/** The known project whose name matches `name` under {@link stemKey}'s NFC +
 *  lowercase fold, in the spelling the wiki keeps on disk — or undefined.
 *  {@link resolveProject} runs every membership test through this AND ANSWERS
 *  WITH WHAT IT RETURNS, because the facet groups on the answer: folding only
 *  the test admits a page spelled in another case and then files it under that
 *  spelling, which is the split it was meant to prevent, one layer down. */
function knownSpelling(known: ReadonlySet<string>, name: string): string | undefined {
  const key = stemKey(name);
  for (const candidate of known) {
    if (stemKey(candidate) === key) return candidate;
  }
  return undefined;
}

/**
 * The wiki's KNOWN project set — the names rules 3 and 5 test membership
 * against. TWO sources, because a project exists in the layout whether or not
 * the wiki also keeps a page per project:
 *
 *  - the stems of the pages sitting directly in the declared `pageFolder`
 *    (`<pageFolder>/<name>.<ext>`, exactly two segments — a page nested deeper
 *    is a page ABOUT something inside that folder, not a per-project page named
 *    after one), and
 *  - every project DIRECTORY under a declared `pathFolder`
 *    (`<pathFolder>/<project>/…`, ≥3 segments — the same count rule 1 resolves
 *    by, so the set holds a folded-key entry for every name rule 1 can mint;
 *    the SPELLING can differ, which is why rules 1 and 2 answer with the set's
 *    entry rather than with the raw path segment).
 *
 * Leaving the second source out is what made rules 3 and 5 blind to every
 * project with a directory and no page-per-project entry — on one real wiki,
 * three of its eight projects.
 *
 * Collected in a FIRST pass over the scanned paths — before any page is
 * resolved — because a page must resolve the same way regardless of where its
 * file happened to land in the walk order.
 *
 * Two spellings that differ only in case (or in Unicode normal form) are ONE
 * project and the first path wins: the value is what the facet groups on, so
 * admitting both splits the bucket.
 */
export function collectKnownProjects(
  relPaths: readonly string[],
  rule: WikiProjectRule | null,
): Set<string> {
  const known = new Set<string>();
  if (!rule) return known;
  const seen = new Set<string>();
  const add = (name: string) => {
    if (!name) return;
    const key = stemKey(name);
    if (seen.has(key)) return;
    seen.add(key);
    known.add(name);
  };
  for (const relPath of relPaths) {
    const segs = relPath.split("/");
    const first = segs[0] ?? "";
    if (rule.pageFolder && segs.length === 2 && first === rule.pageFolder) {
      add(projectStem(relPath));
      continue;
    }
    if (segs.length >= 3 && rule.pathFolders.includes(first)) add(segs[1]!);
  }
  return known;
}

/**
 * Resolve the project a page belongs to, from the wiki's own declaration. Pure —
 * every input is passed in, so the whole facet is testable without a filesystem.
 *
 * Precedence is fixed, and ordered most-structural first: where the file SITS is
 * a fact about the wiki's layout, while what it is TAGGED is authored free text
 * a page can carry for any reason. The first rule that answers wins.
 *
 *  1. **`pathFolders`** — `<folder>/<project>/<page>`: the second segment, when
 *     the first is declared AND there are ≥3 segments. The segment count is the
 *     whole rule: a dated file sitting directly in the folder
 *     (`<folder>/2026-07-07-x.md`) has a second segment too, and reading it as a
 *     project would mint one facet value per file. Answered in the KNOWN
 *     spelling where the set holds the name (it collects from these same paths,
 *     first-wins on the folded key, so a second directory spelled in another
 *     case must not become a second bucket), else the segment as written.
 *  2. **`pageFolder`** — `<folder>/<project>`: the file stem, direct children
 *     only. These stems are one of the two known-set sources (see
 *     {@link collectKnownProjects}), so the set decides the spelling here for
 *     the same reason — the set keeps the FIRST spelling the sorted walk saw,
 *     whether that came from a directory or a stem, and a stem spelled
 *     otherwise answers as that first spelling, not as its own filename.
 *  3. **`filePrefixFolders`** — `<folder>/<project>-<rest>`: the LONGEST known
 *     project that prefixes the stem followed by `-`. Longest wins so a wiki
 *     that knows both `quill` and `quill-press` reads
 *     `quill-press-rollout` as the latter. A stem with no known prefix falls
 *     through — an unknown prefix is not a project, it is a filename. The match
 *     is case/NFC-folded and yields the KNOWN spelling, not the filename's.
 *  4. **`frontmatter`** — the first declared key carrying a value: a string, or
 *     an array's first NON-BLANK element (a page naming several repos is filed
 *     under the first one that says something). Values pass through `aliases`
 *     and are answered in the KNOWN spelling where the set holds the result,
 *     exactly as rule 5 answers the same text — the two rules share one alias
 *     map and must file one value under one bucket.
 *     NB `parseFrontmatter` emits only INLINE arrays (`key: [a, b]`), so a
 *     block-style YAML list under the key is not seen by this rule at all.
 *  5. **`tagFallback`** — the page's FIRST tag, through `aliases`. Guarded: the
 *     alias map must NAME the tag, or the known set must hold the RESULT (folded
 *     as in rule 3, and answered in the KNOWN spelling; only an alias-admitted
 *     value the set does not hold keeps the spelling the alias wrote, since
 *     there is no other). Without that guard
 *     every page's leading tag becomes a facet value and the facet fills with
 *     one-page buckets that are not projects at all. The alias half is a
 *     `hasOwn` test rather than "the value changed", so a wiki declaring
 *     `{"mango": "mango"}` — the one place it can name a project the layout
 *     does not — is honoured.
 *  6. Otherwise undefined — the page belongs to no project, which is the honest
 *     answer for most of a wiki.
 *
 * `aliases` is applied in rules 4 and 5 ONLY, deliberately: those two read
 * authored free text, where a short form (`pomme`) and the project name
 * (`pomme-core`) genuinely differ. Rules 1–3 read directory names the
 * filesystem already agrees on, and aliasing those would let a declaration
 * rewrite what the layout plainly says.
 */
export function resolveProject(
  relPath: string,
  fm: Record<string, string | string[]>,
  tags: readonly string[],
  rule: WikiProjectRule | null,
  known: ReadonlySet<string>,
): string | undefined {
  if (!rule) return undefined;
  const segs = relPath.split("/");
  const first = segs[0] ?? "";

  // 1. <pathFolder>/<project>/<page>
  if (segs.length >= 3 && rule.pathFolders.includes(first)) {
    const project = segs[1]!;
    if (project) return knownSpelling(known, project) ?? project;
  }

  // 2. <pageFolder>/<project>.<ext>
  if (rule.pageFolder && segs.length === 2 && first === rule.pageFolder) {
    const stem = projectStem(relPath);
    if (stem) return knownSpelling(known, stem) ?? stem;
  }

  // 3. <filePrefixFolder>/<project>-<rest> — longest known project wins, matched
  //    on the folded key and answered with the known project's OWN spelling.
  if (rule.filePrefixFolders.includes(first)) {
    const stem = stemKey(projectStem(relPath));
    let best: string | undefined;
    let bestLen = -1;
    for (const candidate of known) {
      const key = stemKey(candidate);
      if (!stem.startsWith(key + "-")) continue;
      if (key.length > bestLen) {
        best = candidate;
        bestLen = key.length;
      }
    }
    if (best !== undefined) return best;
  }

  // 4. The first declared frontmatter key carrying a value.
  for (const key of rule.frontmatter) {
    const raw = Object.prototype.hasOwnProperty.call(fm, key) ? fm[key] : undefined;
    const value = Array.isArray(raw) ? raw.find((v) => v.trim().length > 0)?.trim() : raw?.trim();
    if (value) {
      // Same answer rule 5 gives the same text: the known spelling where the set
      // holds the result, else the alias's value as written.
      const result = applyProjectAlias(value, rule);
      return knownSpelling(known, result) ?? result;
    }
  }

  // 5. The first tag, through the aliases, and only when it lands somewhere
  //    real: the alias map NAMES the tag, or the known set holds the RESULT.
  if (rule.tagFallback) {
    const tag = tags.find((t) => t.trim().length > 0)?.trim();
    if (tag) {
      const result = applyProjectAlias(tag, rule);
      // The known spelling first, for the reason rules 1–3 answer with it: this
      // rule reaches the same projects they do, and a tag written in another case
      // must join their bucket rather than mint a second one. An alias-only
      // admission has no known spelling to answer with — the alias map IS the
      // wiki naming a project its layout does not — so it keeps what it wrote.
      const canonical = knownSpelling(known, result);
      if (canonical) return canonical;
      if (hasProjectAlias(tag, rule)) return result;
    }
  }

  return undefined;
}

/**
 * Display labels for a wiki's first-path-segment folders: the wiki's own
 * `folderLabels` entries first, then — for the rest — the folder name with the
 * longest dash-token prefix EVERY folder shares stripped off.
 *
 * The derived half exists for `~/.claude/projects`, whose folders are Claude
 * Code's mangled project dirs: 31 of them today, all prefixed
 * `-Users-rune-`, growing whenever a new project is opened. Hand entries alone
 * would leave every new project unlabeled; the strip keeps them readable
 * (`-Users-rune-source-private-muninn` ⇒ `source-private-muninn`) with no
 * maintenance at all, and an entry here overrides it where a shorter name is
 * wanted (`muninn`).
 *
 * Three guards keep it inert on every wiki that isn't shaped like that — and
 * measured, that is all five other registered roots (mimir's `plans`/`projects`/
 * `archive`, jarvis's `concepts`/`entities`/`sources`, … share no dash token, so
 * the common prefix is empty and nothing is stripped):
 *   - **≥2 folders.** One folder is its own common prefix; stripping it leaves
 *     the empty string.
 *   - **≥2 shared tokens.** A single shared token is as likely to be meaningful
 *     (`nav-a`/`nav-b`) as it is to be noise.
 *   - **Every remainder non-empty.** A folder that IS the shared prefix (a wiki
 *     holding both `a-b` and `a-b-c`, or one whose name ENDS in a dash, whose
 *     last token is the empty string) keeps its own name rather than losing it.
 *     Per FOLDER, not per wiki: its siblings still strip.
 *
 * **The prefix is computed over ALL folders, labeled ones included, and applied
 * only to the unlabeled ones.** Computing it over the unlabeled SUBSET made the
 * derivation dead in exactly the state the memory wiki is in: all 31 project dirs
 * labeled by hand, then a new project is opened ⇒ one unlabeled folder ⇒ the ≥2
 * guard returns nothing ⇒ that folder — the only one the fallback exists for —
 * gets no label, and its hub row reads `memory/MEMORY`. The labeled folders share
 * the same mangled prefix, so including them is what makes the newcomer readable.
 */
export function deriveFolderLabels(
  folders: string[],
  configured: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  const unlabeled: string[] = [];
  for (const f of folders) {
    // Own-key guard: a folder named `constructor` must not read the prototype.
    const explicit = Object.prototype.hasOwnProperty.call(configured, f) ? configured[f] : undefined;
    if (explicit && explicit.trim()) out[f] = explicit.trim();
    else unlabeled.push(f);
  }
  if (folders.length >= 2 && unlabeled.length > 0) {
    const split = folders.map((f) => f.split("-"));
    let shared = 0;
    const first = split[0]!;
    outer: while (shared < first.length - 1) {
      const tok = first[shared];
      for (const parts of split) {
        if (shared >= parts.length - 1 || parts[shared] !== tok) break outer;
      }
      shared++;
    }
    if (shared >= 2) {
      for (const f of unlabeled) {
        const rest = f.split("-").slice(shared).join("-");
        // The in-loop bound leaves ≥1 token, but that token can BE the empty
        // string (`p-q-`), which renders as a blank facet option and a
        // `"/MEMORY"` display title. Such a folder keeps its own name.
        if (rest) out[f] = rest;
      }
    }
  }
  // Two folders under one label is a legibility bug that looks exactly like the
  // one this whole mechanism fixes — two rows reading `muninn/MEMORY` — and it is
  // invisible from the config file alone. Reported, never "fixed" by dropping one
  // side: which folder loses its configured name is not ours to decide. The
  // displayTitle widening pass separates the ROWS (its last step swaps a colliding
  // label for the raw folder name — see `displayPrefixAt`), but the FOLDER FACET
  // still shows two identical options, which only the config file can fix.
  const byLabel = new Map<string, string[]>();
  for (const [folder, label] of Object.entries(out)) {
    const arr = byLabel.get(label);
    if (arr) arr.push(folder);
    else byLabel.set(label, [folder]);
  }
  for (const [label, fs] of byLabel) {
    if (fs.length > 1) {
      log.warn("folderLabels: {count} folders share the same label {label}: {folders}", {
        count: fs.length,
        label,
        folders: fs.join(", "),
      });
    }
  }
  return out;
}

/**
 * The disambiguated display title for a page whose filename stem is shared with
 * another page in the same wiki — or `null` when nothing useful can be built.
 *
 * The reader navigates and highlights by relPath now, so a collision is no longer
 * a correctness bug; it is a LEGIBILITY one — 30 rows reading `MEMORY`, one per
 * project, with nothing on screen saying which project. The prefix is:
 *   - the wiki's label for the page's FIRST path segment when it has one (the
 *     `memory` wiki: `-Users-…-muninn/memory/MEMORY.md` ⇒ `muninn/MEMORY`; the
 *     intermediate `memory/` dir is what every one of them has in common and so
 *     disambiguates nothing);
 *   - else the immediately-containing directory (mimir:
 *     `projects/yggdrasil/architecture.md` ⇒ `yggdrasil/architecture`, which is
 *     why the prefix is a PREFIX and not a replacement — a bare `yggdrasil` row
 *     would lose what the page is about).
 * A page at the wiki root has neither, and keeps its stem.
 *
 * `depth` widens that prefix when depth 1 is not UNIQUE — two pages can share a
 * stem AND a prefix (mimir holds `archive/huginn/wiki-collection-pattern.md` and
 * `projects/huginn/wiki-collection-pattern.md`, both `huginn/…`), which trades 30
 * identical rows for 2. It grows from the end the discriminator lives at: FORWARD
 * from a folder label (`muninn` → `muninn/memory`), BACKWARD from the containing
 * dir (`huginn` → `archive/huginn`). Depth 1 is the rule above, byte for byte; the
 * caller (`buildWikiIndex`) only ever raises it on a collision.
 */
export function stemDisplayTitle(
  relPath: string,
  name: string,
  folderLabels: Record<string, string>,
  depth = 1,
): string | null {
  const prefix = displayPrefixAt(relPath, folderLabels, depth);
  if (!prefix || prefix === name) return null;
  return `${prefix}/${name}`;
}

/** The prefix half of {@link stemDisplayTitle} — `null` for a wiki-root page. */
function displayPrefixAt(
  relPath: string,
  folderLabels: Record<string, string>,
  depth: number,
): string | null {
  const dirs = relPath.split("/").slice(0, -1);
  if (!dirs.length) return null;
  const firstSeg = dirs[0]!;
  const labeled = Object.prototype.hasOwnProperty.call(folderLabels, firstSeg)
    ? folderLabels[firstSeg]
    : undefined;
  const n = Math.max(1, Math.floor(depth));
  if (labeled && labeled.trim()) {
    // The label names the FIRST segment, so specificity grows rightwards from it.
    const parts = [labeled.trim(), ...dirs.slice(1)];
    if (n <= parts.length) return parts.slice(0, n).join("/");
    // ONE step past the label chain: drop the LABEL for the raw folder name.
    // Two folders can carry the same label (`deriveFolderLabels` warns about it,
    // and cannot fix it — which folder loses its configured name is not ours to
    // decide), and every step inside the chain then returns the same string, so
    // the widening loop stopped with the rows still reading `same/p`. Folder names
    // are unique by construction, so this step always separates them.
    return [firstSeg, ...dirs.slice(1)].slice(0, Math.min(n - 1, dirs.length)).join("/");
  }
  // No label: the containing dir is the discriminator, so grow leftwards.
  return dirs.slice(Math.max(0, dirs.length - n)).join("/");
}

/** How far {@link stemDisplayTitle} can widen a page's prefix before the answer
 *  stops changing — the whole directory chain, however it is being grown, PLUS
 *  one step for a LABELED first segment, which spends its last step swapping the
 *  label out for the raw folder name (see {@link displayPrefixAt}). */
function maxDisplayDepth(relPath: string, folderLabels: Record<string, string>): number {
  const dirs = relPath.split("/").slice(0, -1);
  if (dirs.length === 0) return 1;
  const firstSeg = dirs[0]!;
  const labeled = Object.prototype.hasOwnProperty.call(folderLabels, firstSeg)
    ? folderLabels[firstSeg]
    : undefined;
  return labeled && labeled.trim() ? dirs.length + 1 : dirs.length;
}

/** Belt-and-braces bound on the widening loop in `buildWikiIndex`. It already
 *  terminates on its own (a pass that widens nothing breaks, and no page can
 *  widen past its own directory chain); this only caps the cost on a wiki nested
 *  absurdly deep. Deepest measured path across the six registered roots: 4. */
const MAX_DISPLAY_WIDEN_PASSES = 12;

/** The frontmatter `type` huginn writes on its Jira/Confluence pointer pages. */
export const SOURCE_STUB_TYPE = "source-stub";

/**
 * `rawType`, `summary` and the list label of a `source-stub` page; nothing for
 * any other page. The label is `<key> · <summary>`, the key being frontmatter
 * `key` and else the page's `title` (a Jira stub carries `title: <key>`). With no
 * `summary` (a Confluence stub) there is no label and the page keeps its title.
 * A second field, never a rewrite of `title`: `[[KEY]]`, the H1 strip and the
 * Similar query still read the key (see `WikiPageMeta.displayTitle`).
 *
 * `summary` is `parseFrontmatter`'s value, whitespace collapsed, except where
 * that value is still YAML syntax: a quoted one (its `unquote` decodes no
 * escapes; 22 of melosys's 416 Jira summaries carry `\"`) or a block scalar
 * (`>-`, `|`) is read by YAML from `content`. An unquoted value is never handed
 * to YAML, which would cut `a #b` or drop `x: y`; a YAML read that yields no
 * string falls back to the plain value.
 */
export function readSourceStub(
  fm: Record<string, string | string[]>,
  name: string,
  readerConfig: WikiReaderConfig | null = null,
  content = "",
): Pick<WikiPageMeta, "rawType" | "summary" | "displayTitle"> {
  if (fm.type !== SOURCE_STUB_TYPE) return {};
  const plain = typeof fm.summary === "string" ? fm.summary.replace(/\s+/g, " ").trim() : "";
  const summary = plain && summaryIsYamlSyntax(content) ? (readStringScalar(content, "summary", /^summary\s*:/) ?? plain) : plain;
  if (!summary) return { rawType: SOURCE_STUB_TYPE };
  const key = (typeof fm.key === "string" && fm.key.trim()) || titleFromFrontmatter(fm, name, readerConfig);
  return { rawType: SOURCE_STUB_TYPE, summary, displayTitle: `${key} · ${summary}` };
}

/** Whether the frontmatter's last `summary:` line opens a quoted value or a
 *  block scalar — the forms whose text YAML, not `unquote`, gives. */
function summaryIsYamlSyntax(content: string): boolean {
  const fmText = splitFrontmatter(content).frontmatter ?? "";
  let raw = "";
  for (const line of fmText.split("\n")) {
    const m = line.replace(/\r$/, "").match(/^summary\s*:\s*(.*)$/);
    if (m) raw = m[1]!.trim();
  }
  return /^["']/.test(raw) || /^[>|][-+0-9]*\s*(#.*)?$/.test(raw);
}

/**
 * Resolve a page's title: frontmatter `title:` → the wiki's own `titleFrom` keys,
 * in the order it declares them → the filename stem (today's fallback).
 *
 * `title:` still wins outright — `titleFrom` is a fallback for pages that have no
 * title, not an override — and with no `titleFrom` declared this is the exact
 * expression it replaced. `.html` explainers sniff their own `<title>` in
 * `buildExplainerMeta` and never reach here.
 *
 * Landed as-is: a DERIVED title registers into `byKey` in the same `relPath`-
 * ordered pass as authored titles and aliases, so it can shadow another page's
 * authored TITLE or ALIAS — never its NAME, which registers first and wins by
 * `register` being first-wins. That is identical to the authored-title semantics
 * that already shipped; measured, none of the memory wiki's 155 changed titles
 * collides with another page's title, alias or name.
 */
function titleFromFrontmatter(
  fm: Record<string, string | string[]>,
  name: string,
  config: WikiReaderConfig | null,
): string {
  if (typeof fm.title === "string" && fm.title) return fm.title;
  for (const key of config?.titleFrom ?? []) {
    // Own-key guard: a declared key of `constructor` must not read the prototype.
    if (!Object.prototype.hasOwnProperty.call(fm, key)) continue;
    const v = fm[key];
    // Scalar only — an inline-array `name:` is not a title, and joining one would
    // invent a string the page does not carry.
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return name;
}

function asStringArray(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v) return [v];
  return [];
}

/**
 * One trimmed frontmatter SCALAR, with `superseded_by`'s tolerance: a plain
 * string, or the first entry of a flow list (`series: [x]` is a shape a hand
 * edit produces and the author plainly meant one value). Anything else — an
 * empty or whitespace-only value, a list whose first entry is not a string — is
 * `undefined`, i.e. the page declared none. A nested map never arrives here at
 * all: `parseFrontmatter` flattens it to `series.key`, so `series` is absent.
 *
 * NB every value that parser yields is a string or a string list, so the
 * non-string branch cannot be reached FROM A FILE. It is defence for a caller
 * handing in a parse of its own, not a case a wiki page can produce.
 *
 * Its own function so `series:` and `series_label:` cannot drift from the
 * tolerance `superseded_by` already documents, and so the "non-string is
 * IGNORED, never coerced" rule is one place rather than four.
 */
function asOptionalScalar(v: unknown): string | undefined {
  const raw = typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : "";
  return raw.trim() || undefined;
}

/** A YAML block-scalar header with any chomping and indentation indicator
 *  (`>`, `|-`, `>2`, `|+1`, `>-2`): the parser keeps the header, not the body. */
const BLOCK_SCALAR_HEADER_RE = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/;
/** The plain scalars YAML reads as null. */
const YAML_NULL_WORDS = new Set(["~", "null", "Null", "NULL"]);

/** A quoted scalar as YAML reads it, when the closing quote is followed by
 *  nothing or a `# comment`: `''` inside single quotes is one `'`, and a
 *  double-quoted value takes YAML's backslash escapes. Undefined when the
 *  value is not one well-formed quoted scalar. */
function readQuotedScalar(t: string): string | undefined {
  const closed = (end: number) => end > 0 && (t.length === end + 1 || /^\s+#/.test(t.slice(end + 1)));
  if (t[0] === "'") {
    for (let i = 1; i < t.length; i++) {
      if (t[i] !== "'") continue;
      if (t[i + 1] === "'") { i++; continue; }
      return closed(i) ? t.slice(1, i).replace(/''/g, "'") : undefined;
    }
    return undefined;
  }
  if (t[0] === '"') {
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "\\") { i++; continue; }
      if (t[i] !== '"') continue;
      if (!closed(i)) return undefined;
      // YAML's escape table is wider than JSON's (\x, \U, "\ ", a literal tab).
      try {
        const v: unknown = parseYaml(t.slice(0, i + 1));
        return typeof v === "string" ? v : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** `effort_label:` or `effort_label_declined:` (effort-names P2) as YAML reads
 *  the written line: a quoted value unescaped with its `#` kept, an unquoted
 *  one with a trailing `# comment` dropped (`readCommentedScalar`), and an
 *  unquoted block-scalar header or null word absent, since the parser drops a
 *  block's body. A list reads as its first entry, as `series_label:` does. */
export function readEffortLabel(fm: Record<string, string | string[]>, content: string, key: "effort_label" | "effort_label_declined"): string | undefined {
  const parsed = fm[key];
  if (typeof parsed !== "string") return asOptionalScalar(parsed);
  const written = writtenValue(content.slice(0, content.length - stripFrontmatter(content).length), key) ?? parsed;
  const quoted = readQuotedScalar(written.trim());
  if (quoted !== undefined) return quoted.trim() || undefined;
  const v = readCommentedScalar(written).trim();
  return v && !BLOCK_SCALAR_HEADER_RE.test(v) && !YAML_NULL_WORDS.has(v) ? v : undefined;
}

/** A page's declared work-map effort (`effort:`, P6): `series:`' tolerance (a
 *  list reads as its first entry), a trailing `# comment` and wrapping quotes
 *  dropped as `readCull` drops them. Kept otherwise as written: the run, the
 *  reader and lint judge it against `EFFORT_ID_RE` themselves. */
export function readEffort(v: unknown): string | undefined {
  const value = asOptionalScalar(v);
  return value ? unquote(stripTrailingComment(value)).trim() || undefined : undefined;
}

/**
 * The cull bit off one page's signal pair — frontmatter `signal` +
 * `signal-reason`, or an explainer's two head metas. Only `none` culls (case
 * folded, quoted or not, a trailing `# comment` dropped); `signal: high` and every other value
 * are ignored. A reason that is a bare YAML block-scalar indicator is absent,
 * since the parser never read its body.
 */
export function readCull(
  signal: unknown,
  reason: unknown,
): { culled?: true; cullReason?: string } {
  const value = asOptionalScalar(signal);
  // Comment first, then quotes: `signal: "none" # retired` reaches here whole,
  // since the parser unquotes only a value that is quoted end to end.
  if (!value || unquote(stripTrailingComment(value)).trim().toLowerCase() !== "none") return {};
  const why = asOptionalScalar(reason);
  return why && !YAML_BLOCK_SCALAR_INDICATORS.has(why) ? { culled: true, cullReason: why } : { culled: true };
}

/**
 * The same read as `asStringArray`, answering UNDEFINED rather than `[]` when a
 * page declares nothing — for the optional provenance fields, where `[]` on every
 * page of a wiki that stamps none would be three empty arrays × ~800 pages of
 * listing payload asserting nothing. `tags`/`aliases` stay required arrays; every
 * consumer of those already indexes them unconditionally.
 */
function asOptionalStringArray(
  v: string | string[] | undefined,
  map?: (s: string) => string,
): string[] | undefined {
  // DEDUPED, first spelling wins, order otherwise preserved. A repeated value is
  // an append the stamper made twice (or a hand edit beside one), and it reached
  // three surfaces as a real second entry: a duplicate session chip, a duplicate
  // session PRICED twice into a page's `totalCost`, and a `jira` row rendered
  // twice. The facet was already immune — `jiraCounts` folds each page through a
  // Set — which is exactly why this was invisible from there.
  const values = [
    ...new Set(
      asStringArray(v)
        .map((s) => (map ? map(s) : s.trim()))
        .filter(Boolean),
    ),
  ];
  return values.length > 0 ? values : undefined;
}

/** Bounded prefix (bytes) read from an .html explainer to sniff its <title>. */
const HTML_TITLE_SNIFF_BYTES = 4096;
const HTML_TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;

/**
 * Marker the MDX explainer pipeline stamps at the very top of every compiled
 * `.html` (see mimir `scripts/mdx-explainer/build.ts`: `<!-- generated from
 * blogs/src/<slug>.mdx … -->`). Used to positively identify a compiled sibling
 * when deciding whether a same-stem `.mdx` is a pipeline SOURCE (below).
 */
const GENERATED_HTML_MARKER = "<!-- generated from";
const GENERATED_MARKER_SNIFF_BYTES = 512;

/**
 * A `.mdx` is a compile-pipeline SOURCE (not a wiki page) when it sits at
 * `<dir>/src/<stem>.mdx` AND a compiled sibling explainer `<dir>/<stem>.html`
 * exists carrying the generated marker — mimir's documented pipeline: "Source
 * lives at blogs/src/<slug>.mdx" compiled to `blogs/<slug>.html`. Returns the
 * sibling html's relPath to verify, or null when the path isn't shaped like a
 * source (immediate parent segment must be `src`).
 *
 * Chosen over a bare path-segment rule (skip anything under a `src/` dir) because
 * it is surgical: it only fires when a compiled twin genuinely exists, so a stray
 * or hand-authored `.mdx` — even one placed under a `src/` folder — stays a
 * first-class native page rather than silently vanishing. The marker check rules
 * out a coincidental same-stem `.html` that wasn't produced by the pipeline.
 */
function pipelineSourceSiblingHtml(relPath: string): string | null {
  if (!relPath.toLowerCase().endsWith(".mdx")) return null;
  const segs = relPath.split("/");
  if (segs.length < 2) return null;
  const file = segs[segs.length - 1]!;
  const parent = segs[segs.length - 2]!;
  if (parent.toLowerCase() !== "src") return null;
  const stemHtml = file.replace(/\.mdx$/i, ".html");
  // Drop the `src` segment: <…>/src/<stem>.mdx → <…>/<stem>.html
  return [...segs.slice(0, segs.length - 2), stemHtml].join("/");
}

/**
 * Every `.md`/`.mdx`/`.html` path under `root` the index scans, sorted: dot
 * segments and `node_modules` out, and, when `include` names globs, only paths
 * one of them matches. Exported for `scripts/wiki-check.ts`, which must check
 * the pages `lintWiki` checks.
 */
export async function scanWikiRelPaths(root: string, includePatterns: readonly string[]): Promise<string[]> {
  const includeGlobs = includePatterns.map((p) => new Bun.Glob(p));

  const glob = new Bun.Glob("**/*.{md,mdx,html}");
  const relPaths: string[] = [];
  for await (const p of glob.scan({ cwd: root, dot: false })) {
    // Bun.Glob's dot:false skips dot FILES but still descends dot DIRS on some
    // versions — filter path segments explicitly. node_modules can appear inside
    // a wiki root (e.g. mimir's scripts/mdx-explainer/) and would flood the index
    // with dependency READMEs/CHANGELOGs.
    if (p.split("/").some((seg) => seg.startsWith(".") || seg === "node_modules")) continue;
    // Optional per-wiki allow-list: ANY-match, so several subtrees can be named.
    // Empty ⇒ no filtering at all, which is every wiki that ships no `include`.
    if (includeGlobs.length > 0 && !includeGlobs.some((g) => g.match(p))) continue;
    relPaths.push(p);
  }
  relPaths.sort();
  return relPaths;
}

/** `relPaths` without the compile-pipeline sources (`pipelineSourceSiblingHtml`)
 *  whose compiled sibling is among them and carries the generated marker. */
export async function dropPipelineSources(root: string, relPaths: readonly string[]): Promise<string[]> {
  const scannedSet = new Set(relPaths.map((p) => p.toLowerCase()));
  const isPipelineSource = await Promise.all(
    relPaths.map(async (relPath) => {
      const siblingHtml = pipelineSourceSiblingHtml(relPath);
      if (!siblingHtml || !scannedSet.has(siblingHtml.toLowerCase())) return false;
      try {
        const head = await Bun.file(path.join(root, siblingHtml))
          .slice(0, GENERATED_MARKER_SNIFF_BYTES)
          .text();
        if (!head.includes(GENERATED_HTML_MARKER)) return false;
      } catch {
        return false; // unreadable sibling — treat the .mdx as a normal page
      }
      log.debug("wiki compile-pipeline source {relPath} excluded (compiled sibling {sibling})", {
        relPath,
        sibling: siblingHtml,
      });
      return true;
    }),
  );
  return relPaths.filter((_, i) => !isPipelineSource[i]);
}

/** The paths `buildWikiIndex` starts from: the reader config's `include`, the
 *  scan and the pipeline-source drop, with no index built. */
export async function wikiPageRelPaths(root: string): Promise<string[]> {
  const include = (await readWikiReaderConfig(root))?.include ?? [];
  return dropPipelineSources(root, await scanWikiRelPaths(root, include));
}

/** Every `<meta …>` tag in a prefix. Tolerates attribute order — attributes are
 *  read out of the matched tag by name, not by position. `[^>]*` naturally caps
 *  a tag with an unclosed quote at the next `>` so its attrs fail to parse (the
 *  tag is silently ignored) rather than swallowing the rest of the document. */
const META_TAG_RE = /<meta\b[^>]*>/gi;

/** Read one attribute's value out of a single tag string. Case-insensitive on
 *  the attribute name; accepts single or double quotes; requires a closing quote
 *  (an unclosed quote ⇒ undefined). */
function metaAttr(tag: string, attr: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[1] ?? m[2]) : undefined;
}

/**
 * Sniff the `content` of the first `<meta name="…">` matching `name` from a raw
 * HTML prefix. Order-tolerant (`content` may precede `name`), quote- and
 * case-insensitive, and does NOT require a `<head>` (headless fragments and meta
 * prepended above `<title>` both work). Returns the trimmed content, or
 * undefined when the tag is absent, malformed, or has empty content.
 */
function sniffMetaContent(prefix: string, name: string): string | undefined {
  const tags = prefix.match(META_TAG_RE);
  if (!tags) return undefined;
  for (const tag of tags) {
    if (metaAttr(tag, "name")?.toLowerCase() === name) {
      const content = metaAttr(tag, "content")?.trim();
      if (content) return content;
    }
  }
  return undefined;
}

/**
 * What {@link sniffWikiSignalMeta} blanks: an HTML comment or a `<script>`/`<style>`
 * body, in ONE alternation so the scan runs left to right and whichever opens
 * first wins — a `<!--` inside a script string opens no comment, a `<script>`
 * inside a comment opens no body. Two passes (comments, then bodies) masked from
 * an in-script `<!--` to the end and lost the real tag after the script.
 *
 * An UNTERMINATED comment or body runs to the end of the prefix (`$`): the
 * browser reads the rest of the file as comment/script text, and the prefix is
 * a cut, so the close may lie past it — a tag after the opener is never a tag.
 */
const WIKI_SIGNAL_MASK_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

/**
 * The `wiki-signal` pair's STRICTER read: a tag inside an HTML comment or a
 * `<script>`/`<style>` body is text, not a tag ({@link WIKI_SIGNAL_MASK_RE}), and
 * the attribute must be `name=` itself (`data-name=` is not it). Scoped to the
 * cull pair — a false cull hides a page, while the keywords/description sniff
 * keeps its old read.
 */
function sniffWikiSignalMeta(prefix: string, name: string): string | undefined {
  const masked = prefix.replace(WIKI_SIGNAL_MASK_RE, (m) => " ".repeat(m.length));
  const attr = (tag: string, a: string) => {
    const m = tag.match(new RegExp(`[\\s/]${a}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return m ? (m[1] ?? m[2]) : undefined;
  };
  for (const tag of masked.match(META_TAG_RE) ?? []) {
    if (attr(tag, "name")?.toLowerCase() !== name) continue;
    const content = attr(tag, "content")?.trim();
    if (content) return content;
  }
  return undefined;
}

/** Normalize a `<meta name="keywords">` list into wiki tags — split on comma,
 *  trim, lowercase, spaces→hyphens (the same shape the markdown tagger produces),
 *  dropping empties. */
function explainerKeywordTags(content: string): string[] {
  return content
    .split(",")
    .map((t) => t.trim().toLowerCase().replace(/\s+/g, "-"))
    .filter((t) => t.length > 0);
}

/** File mtime + birthtime in epoch ms; both undefined when the file can't be
 *  stat'd. Birthtime alone is also undefined on filesystems that don't track it
 *  (stat reports it as 0 or negative there). */
async function fileStatTimes(
  abs: string,
): Promise<{ mtimeMs?: number; birthtimeMs?: number }> {
  try {
    const s = await stat(abs);
    return { mtimeMs: s.mtimeMs, birthtimeMs: s.birthtimeMs > 0 ? s.birthtimeMs : undefined };
  } catch {
    return {};
  }
}

/**
 * Build metadata for a standalone HTML explainer. Unlike markdown pages these
 * carry no frontmatter and don't join the wikilink graph — title comes from the
 * file's <title> (sniffed from a bounded prefix) or the filename stem, and the
 * created/updated dates are the file's mtime (yyyy-mm-dd). Returns null when the
 * file is unreadable so the rest of the wiki stays browsable.
 *
 * The project facet reaches an explainer through the path rules and the TAG
 * rule: it is handed no frontmatter (it has none), but the `<meta
 * name="keywords">` list sniffed above IS this page's `tags` — it is what the
 * facet, the tag filter and the wiki's own tag rule all read — so withholding it
 * from the resolver made explainers the one page kind whose tags the wiki's tag
 * rule could not see.
 */
async function buildExplainerMeta(
  root: string,
  relPath: string,
  projectRule: WikiProjectRule | null,
  knownProjects: ReadonlySet<string>,
  trackers: readonly TrackerConfig[] = [],
): Promise<WikiPageMeta | null> {
  const abs = path.join(root, relPath);
  const stem = path.basename(relPath, ".html");
  let title = stem;
  let authoredTitle: string | undefined;
  let tags: string[] = [];
  let description: string | undefined;
  let cull: ReturnType<typeof readCull> = {};
  try {
    const prefix = await Bun.file(abs).slice(0, HTML_TITLE_SNIFF_BYTES).text();
    const m = prefix.match(HTML_TITLE_RE);
    if (m && m[1]!.trim()) title = authoredTitle = m[1]!.trim();
    // Same bounded prefix also feeds the tags + description sniff (explainers
    // carry no frontmatter — the <head> meta is all we have).
    const keywords = sniffMetaContent(prefix, "keywords");
    if (keywords) tags = explainerKeywordTags(keywords);
    description = sniffMetaContent(prefix, "description");
    // The cull bit, from the same bounded prefix: a tag past the first
    // `HTML_TITLE_SNIFF_BYTES` (after a large `<style>` block) is not read, which
    // is why the authoring rule puts it next to `<title>`.
    cull = readCull(sniffWikiSignalMeta(prefix, "wiki-signal"), sniffWikiSignalMeta(prefix, "wiki-signal-reason"));
  } catch {
    return null; // unreadable — skip, keep the rest of the wiki browsable
  }
  const { mtimeMs, birthtimeMs } = await fileStatTimes(abs);
  const date = mtimeMs === undefined ? undefined : new Date(mtimeMs).toISOString().slice(0, 10);
  // Issue refs from the same bounded `<head>` prefix — its `<title>` and its
  // keywords — so a key in the explainer's BODY never counts.
  const issues =
    trackers.length && !isMetaStem(stem)
      ? inferIssues(
          { relPath, stem, kind: "html", frontmatter: {}, authoredTitle, tags, body: "" },
          trackers,
        )
      : undefined;
  return {
    name: stem,
    title,
    type: "explainer",
    domain: relPath.startsWith("life/") ? "life" : "ai",
    tags,
    aliases: [],
    created: date,
    updated: date,
    description,
    relPath,
    mtimeMs,
    birthtimeMs,
    project: resolveProject(relPath, {}, tags, projectRule, knownProjects),
    ...(issues ? { issues } : {}),
    ...cull,
  };
}

/** `x-prototype.html`, `x-prototype-2.html` — the ONE suffix rule 2 knows. The
 *  trailing `-N` is what an iteration adds, and nothing else is a prototype. */
const PROTOTYPE_SUFFIX_RE = /^(.+)-prototype(?:-\d+)?$/i;

/** What the pairing pass reads off each markdown page's body and frontmatter,
 *  keyed by normalized relPath. Collected in the ONE read pass that already has
 *  the body in hand. */
export interface PairingInputs {
  /** `<Embed src>` targets, resolved and normalized (`extractEmbedTargets`). */
  embeds: Map<string, string[]>;
  /** The raw `superseded_by:` frontmatter value — a wikilink or a bare stem. */
  supersededBy: Map<string, string>;
}

/**
 * The page a `superseded_by:` value names, as a folder and a stem:
 * `[[a/b|Label]]#frag` ⇒ `{ dir: "a", stem: "b" }`. Null when it names nothing.
 *
 * **The FOLDER is resolved, not discarded.** Rule 4 is same-folder like the other
 * three, and dropping the directory re-scoped `[[archive/old-plan]]` to the
 * child's OWN folder — pairing it under whatever same-stem page happened to live
 * there, which on mimir is a different plan entirely. A value naming a folder is
 * therefore resolved against the wiki root (`archive/old-plan`) or against the
 * child's own folder when it is written relatively (`./x`, `../blogs/x`), and the
 * caller pairs only when that folder IS the child's.
 *
 * The brackets are stripped as RUNS rather than matched as a `[[…]]` pair,
 * because `parseFrontmatter` gets there first: a bare `superseded_by: [[x]]`
 * reads as an inline ARRAY and arrives here as the single element `[x]`, so a
 * pair-anchored regex matched nothing on the spelling the plan pages actually
 * use (measured — it is what the first cut of this function did).
 */
function supersededTargetRef(raw: string, fromDir: string): { dir: string; stem: string } | null {
  let v = raw.trim().replace(/^\[+/, "").replace(/\]+$/, "").trim();
  v = v.split("|")[0]!.split("#")[0]!.trim().replace(/\\/g, "/");
  if (!v) return null;
  const stem = pageStemOf(v);
  if (!stem) return null;
  if (!v.includes("/")) return { dir: fromDir, stem };
  const named = path.posix.dirname(v);
  // A `./`- or `../`-relative target is joined onto the child's folder; anything
  // else is wiki-root-relative, which is how a `[[folder/page]]` wikilink reads.
  const dir = /^\.{1,2}\//.test(v)
    ? path.posix.normalize(path.posix.join(fromDir, named))
    : path.posix.normalize(named);
  return { dir, stem };
}

/** The page-file ref attributes the work roll-up reads (`loadPageFiles`'s three
 *  components); a body without one of them is not parsed. */
const PAGE_FILE_REF_PROBE = /(?:csv|sql|src)=/;

/** The newest of ascending `times` at or before `limit`. */
function lastAtOrBefore(times: readonly number[] | undefined, limit: number): number | undefined {
  if (!times) return undefined;
  for (let i = times.length - 1; i >= 0; i--) if (times[i]! <= limit) return times[i];
  return undefined;
}

/** `aliasWorkedPaths` lives in the IO-free `alias-ref.ts`, which the
 *  browser's boundary resolver imports too; re-exported for existing callers. */
export { aliasWorkedPaths };

/**
 * The relPath a `superseded_by:` value names, in ANY folder — what the reader's
 * banner links to. Wikilink brackets, a `|label` and a `#fragment` are dropped;
 * a `./`/`../` value is joined onto the page's folder (`supersededTargetRef`'s
 * rule); a path goes through `resolve` (which tries `.md`, then `.mdx`) and then
 * the raw relPath lookup (an `.html` successor), in any folder. A BARE name
 * resolves in the page's OWN folder first — the markdown page of its stem,
 * whatever extension it spells, which is the page rule 4 of `pairAttachments`
 * folds it under, so the banner and the fold agree; then a spelled extension as
 * written — and only then wiki-wide through `resolve` (stem, title or alias,
 * first registration wins). One known exception: rule 4 strips ANY extension
 * (`v1.2` → stem `v1`), this strips only `.md`/`.mdx`/`.html`. Undefined when
 * it names no page, or names the page itself.
 */
export function resolveSupersededBy(
  raw: string,
  fromRelPath: string,
  resolve: (target: string) => WikiPageMeta | undefined,
  resolveRelPath: (relPath: string) => WikiPageMeta | undefined,
): string | undefined {
  let v = raw.trim().replace(/^\[+/, "").replace(/\]+$/, "").trim();
  v = v.split("|")[0]!.split("#")[0]!.trim().replace(/\\/g, "/");
  if (!v) return undefined;
  if (/^\.{1,2}\//.test(v)) v = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), v));
  v = v.replace(/^\/+/, "");
  let hit: WikiPageMeta | undefined;
  if (!v.includes("/")) {
    const dir = path.posix.dirname(fromRelPath);
    const local = dir === "." ? v : `${dir}/${v}`;
    // Rule 4 folds under the MARKDOWN page of the named stem whatever extension
    // the value spells (`b.html` folds under `b.md`), so that page is tried
    // first; a spelled extension as written comes second (an `.html` successor
    // with no markdown page of its stem, which rule 4 never folds under).
    const stem = local.replace(/\.(?:mdx?|html)$/i, "");
    hit =
      resolveRelPath(`${stem}.md`) ??
      resolveRelPath(`${stem}.mdx`) ??
      (stem !== local ? resolveRelPath(local) : undefined);
    if (hit && normalizeRelPath(hit.relPath) === normalizeRelPath(fromRelPath)) hit = undefined;
  }
  hit ??= resolve(v) ?? (v.includes("/") ? resolveRelPath(v) : undefined);
  if (!hit || normalizeRelPath(hit.relPath) === normalizeRelPath(fromRelPath)) return undefined;
  return hit.relPath;
}

/** Is `dir` the folder `base` or a descendant of it? `.` is the wiki root. */
function inFolderOrBelow(dir: string, base: string): boolean {
  return base === "." || dir === base || dir.startsWith(base + "/");
}

/**
 * FOLD the wiki's attachments: set `parent`/`pairedBy` on each child and
 * `children` on each parent, in place, over the pages that survived the
 * same-stem drop. Four rules, first match wins — 1, 2 and 4 scoped to ONE
 * FOLDER, 3 to the embedding page's folder and its DESCENDANTS:
 *
 *  1. **Same stem** — `x.html` beside `x.md`/`x.mdx`. The markdown page keeps the
 *     name: this child registers no stem key, so `[[x]]` and `?name=x` answer
 *     exactly as they did when the html was dropped.
 *  2. **Prototype suffix** — `x-prototype.html` / `x-prototype-2.html` beside a
 *     page at `x`. Only that suffix.
 *  3. **Embedded** — the markdown page carries `<Embed src="./child.html">` or
 *     `<Embed src="./sub/dir/child.html">`, or a `<Diagram src>` whose html
 *     sibling is the child (`diagramSiblingRelPath`, the loader's own path):
 *     the RESOLVED target sits in the
 *     page's own folder or below it (a review page keeping its explainers in a
 *     folder named after it). A target above or beside that folder pairs
 *     nothing, and a page that folds under its successor (a rule-4 child)
 *     adopts none of its embeds. An EMBEDDED html is part of the page; a
 *     LINKED one is a peer, so a markdown link pairs nothing. One more guard
 *     makes it safe: an html embedded by TWO OR MORE pages stays a sibling —
 *     it belongs to no one page. A META-stemmed
 *     html beside its own meta markdown page (`index.html` + `index.md`) is
 *     dropped one layer above this pass and never reaches it, so rule 3 cannot
 *     pair it whoever embeds it — unchanged from before attachments existed, and
 *     `/api/wiki/html` still serves the dropped file by path, so the embed on the
 *     page renders.
 *  4. **Superseded** — a page whose frontmatter names `superseded_by:` folds
 *     under its successor, and only when the successor is in its OWN folder (the
 *     value may name one: `[[archive/old-plan]]`).
 *
 * **A META page (`index`, `log`, `CLAUDE`) is never a parent, under any rule** —
 * they are per-folder plumbing, not pages with attachments, and a wiki whose
 * `log.md` quotes an embed would otherwise adopt the diagram. They are simply
 * absent from the parent lookup below, which is what makes the rule hold for all
 * four rather than for rule 3 alone. The caller pairs that with the matching
 * half: a same-stem `index.html` keeps its pre-attachment DROP, since there is
 * no page for it to fold under.
 *
 * **The pass is one level deep, and both directions are closed.** An html child
 * can never collect children (every rule needs a markdown parent), and a rule-4
 * pair is dropped when it would nest — when the child carries attachments of its
 * own, or when the successor is itself superseded. The rail renders one level,
 * and a grandchild would either be hidden inside a fold nothing opens or drawn
 * twice; dropping the pair leaves both pages as ordinary rows, which is the
 * honest degrade. The rule-4 candidate set is computed BEFORE any of it is
 * applied, so the outcome does not depend on the order pages are walked in.
 */
export function pairAttachments(pages: WikiPageMeta[], inputs: PairingInputs): void {
  const byRel = new Map<string, WikiPageMeta>();
  for (const p of pages) byRel.set(normalizeRelPath(p.relPath), p);
  /** Markdown pages that MAY be a parent, by `<folder>\0<stem>`, first-wins in
   *  the caller's (relPath) order — the same page `resolve()` answers with for
   *  that stem. Meta pages are absent, which is the one place "a meta page is
   *  never a parent" is enforced for all four rules at once. */
  const mdByFolderStem = new Map<string, WikiPageMeta>();
  for (const p of pages) {
    if (extRank(p.relPath) === 2) continue;
    if (isMetaStem(p.name)) continue;
    const key = folderStemKey(p.relPath, p.name);
    if (!mdByFolderStem.has(key)) mdByFolderStem.set(key, p);
  }
  // How many pages embed each html, wiki-wide — the "belongs to no one page"
  // test. Counted over every embedder, not only same-folder ones: an html two
  // pages in different folders both embed is still shared.
  const embedders = new Map<string, WikiPageMeta[]>();
  for (const p of pages) {
    for (const target of inputs.embeds.get(normalizeRelPath(p.relPath)) ?? []) {
      const arr = embedders.get(target);
      if (arr) arr.push(p);
      else embedders.set(target, [p]);
    }
  }

  const adopt = (child: WikiPageMeta, parent: WikiPageMeta, by: PairedBy): void => {
    child.parent = parent.relPath;
    child.pairedBy = by;
  };

  /** `.html` pages rules 1–2 left unpaired: rule 3's candidates, judged after
   *  rule 4's survivors are known (rule 4 outranks rule 3, below). */
  const embedCandidates: WikiPageMeta[] = [];
  for (const p of pages) {
    if (extRank(p.relPath) !== 2) continue; // rules 1–3 pair `.html` only
    const dir = path.posix.dirname(p.relPath);
    const stemTwin = mdByFolderStem.get(folderStemKey(p.relPath, p.name));
    if (stemTwin) {
      adopt(p, stemTwin, "stem");
      continue;
    }
    const proto = PROTOTYPE_SUFFIX_RE.exec(p.name);
    const protoParent = proto ? mdByFolderStem.get(dir + "\u0000" + stemKey(proto[1]!)) : undefined;
    if (protoParent) {
      adopt(p, protoParent, "suffix");
      continue;
    }
    embedCandidates.push(p);
  }

  // Rule 4, in two steps so the outcome cannot depend on the walk order: collect
  // every candidate pair first, then apply the ones that would not nest.
  const superseded: { child: WikiPageMeta; parent: WikiPageMeta }[] = [];
  const supersededChildren = new Set<WikiPageMeta>();
  for (const p of pages) {
    const raw = inputs.supersededBy.get(normalizeRelPath(p.relPath));
    if (!raw) continue;
    const dir = path.posix.dirname(p.relPath);
    const ref = supersededTargetRef(raw, dir);
    // Same folder or no pair: a successor one directory over is a cross-folder
    // relation the rail has no row for, and re-scoping its stem to this folder
    // adopts an unrelated page.
    if (!ref || ref.dir !== dir) continue;
    const parent = mdByFolderStem.get(dir + "\u0000" + stemKey(ref.stem));
    if (!parent || parent === p) continue;
    // A CULLED successor adopts nothing: the rail hides it, and a page folded
    // under a hidden row would vanish with it. The child lists at top level.
    if (parent.culled) continue;
    superseded.push({ child: p, parent });
    supersededChildren.add(p);
  }
  // Rules 1–2 children only, at this point: a rule-1/2 attachment still cancels
  // its page's rule-4 pair (the one-level rule), an EMBED no longer does.
  const hasChildren = new Set<string>();
  for (const p of pages) if (p.parent) hasChildren.add(p.parent);
  const rule4 = superseded.filter(
    ({ child, parent }) =>
      !hasChildren.has(child.relPath) && // child is itself a parent
      !supersededChildren.has(parent), // successor is itself superseded
  );
  const rule4Kids = new Set(rule4.map(({ child }) => child));

  // Rule 3 YIELDS to rule 4: a page folding under its successor adopts none of
  // its embeds, which stay ordinary rows — otherwise the embed made the old page
  // a parent and the one-level rule then dropped its superseded pair.
  for (const p of embedCandidates) {
    const embedding = embedders.get(normalizeRelPath(p.relPath)) ?? [];
    if (embedding.length !== 1) continue;
    const parent = embedding[0]!;
    if (!inFolderOrBelow(path.posix.dirname(p.relPath), path.posix.dirname(parent.relPath))) continue;
    if (isMetaStem(parent.name)) continue; // meta pages are absent from the lookup above; this is rule 3's own door
    if (rule4Kids.has(parent)) continue;
    adopt(p, parent, "link");
  }
  for (const { child, parent } of rule4) adopt(child, parent, "superseded");

  for (const p of pages) {
    if (!p.parent) continue;
    const parent = byRel.get(normalizeRelPath(p.parent));
    if (!parent) continue; // unreachable: every parent came out of `pages`
    (parent.children ??= []).push(p.relPath);
    // An ATTACHMENT (rules 1–3) is part of its page, so it takes the page's cull
    // as its own effective one. A rule-4 child keeps its own: a culled page
    // under a live successor is culled, a live one is not.
    if (parent.culled && p.pairedBy !== "superseded" && !p.culled) {
      p.culled = true;
      if (parent.cullReason && !p.cullReason) p.cullReason = parent.cullReason;
    }
  }
}

/**
 * Build the index by scanning every .md, .mdx, and .html file under the wiki
 * root (dot-dirs like .obsidian excluded). ~700 small files — a full scan is
 * well under a second, and results are TTL-cached, so no incremental tracking is
 * needed. Markdown pages (.md and native .mdx) carry frontmatter + [[wikilinks]]
 * and join the link graph; standalone HTML explainers do not (title/mtime only,
 * no backlinks).
 */
export async function buildWikiIndex(
  root: string,
): Promise<WikiIndex> {
  // Per-wiki reader config — read once per build (inherits the index TTL). It is
  // read BEFORE the scan, not after, because `include` scopes the scan itself;
  // the move is safe because the read depends on nothing but `root`.
  const readerConfig = await readWikiReaderConfig(root);
  // Read once per build, so a change to the owner or the groups takes a restart
  // and a re-index. Which wiki it applies to is the listing's `waitsCounted`: the
  // index has no wiki name.
  const waitOwner = waitOwnerFrom(answerConfigForIndex());
  const includePatterns = readerConfig?.include ?? [];
  // The one place the STORE needs to know a root is read-only: `include` is
  // cosmetic and degrades to absent, so on a root whose whole point is that it
  // is scoped and never written, an unscoped scan is worth saying out loud
  // rather than silently re-admitting the strays it filters.
  //
  // The test is the EFFECTIVE pattern list, not the presence of the file. A
  // missing file was the only case the first cut caught — but `{}`, `[]`, a
  // top-level `"include": "x"` (wrong type ⇒ degraded to none) and a list of
  // nothing but blanks all leave the scan just as unscoped, and measured, a
  // `{}` config silently re-admitted all eleven strays with no warn at all.
  //
  // Once per (root, reason): a bucket-mirror root is rebuilt on every changed
  // poll and every TTL read, and a warn per build buried the mirror's own.
  const unscopedReason = readerConfig ? "present but empty/invalid" : "missing or unreadable";
  const unscopedKey = `${root}\u0000${unscopedReason}`;
  if (includePatterns.length === 0 && isReadonlyWikiRoot(root) && !unscopedWarned.has(unscopedKey)) {
    unscopedWarned.add(unscopedKey);
    log.warn(
      "{file} at read-only wiki root {root} names no `include` globs ({reason}) — the scan is unscoped (the read-only guard is unaffected; it lives in {env})",
      {
        file: WIKI_READER_CONFIG_FILE,
        root,
        reason: unscopedReason,
        env: WIKI_READONLY_ROOTS_ENV,
      },
    );
  }
  let relPaths = await scanWikiRelPaths(root, includePatterns);
  // A configured `include` that matches NOTHING yields a wiki with zero pages —
  // which renders as an empty reader and is indistinguishable from a missing
  // directory. The globs are hand-written against a layout muninn does not own,
  // so a leading-slash or an off-by-one-segment pattern is the likely cause and
  // the file that produced it is what a reader needs named.
  if (includePatterns.length > 0 && relPaths.length === 0) {
    log.warn(
      "{file} at {root}: `include` matched no files ({patterns}) — this wiki will render as empty",
      { file: WIKI_READER_CONFIG_FILE, root, patterns: includePatterns.join(", ") },
    );
  }

  // Exclude MDX compile-pipeline SOURCES before discovery. A source at
  // `blogs/src/<slug>.mdx` shares its bare stem with the compiled explainer at
  // `blogs/<slug>.html`; because stem-collision precedence ranks `.mdx` (1) above
  // `.html` (2) globally across dirs, discovering the source as a native page
  // would SHADOW the compiled explainer the reader is meant to serve — dropping it
  // from pages/byKey/byRelPath and stripping all its backlinks. Skip the source so
  // the explainer survives. This is expected pipeline shape, not an authoring
  // mistake, so it's logged at debug (unlike the same-dir precedence warn below).
  relPaths = await dropPipelineSources(root, relPaths);

  // (`readerConfig` — the per-wiki type ontology + `include` scope — was read at
  // the top of this function, before the scan it now scopes. The project rule
  // comes off that ONE read too, so it costs no extra file access per page.)
  //
  // The known project set is a pure FIRST pass over the final path list — no file
  // reads, so it is cheap — and it has to happen here rather than inside the
  // concurrent read below: rules 3 and 5 of `resolveProject` test membership, and
  // a page resolved before the pages that define the set would answer differently
  // depending on which of ~700 concurrent reads finished first.
  const projectRule = readerConfig?.project ?? null;
  const knownProjects = collectKnownProjects(relPaths, projectRule);
  // Issue trackers: `[]` on a wiki that names none, which skips inference whole.
  const trackers = readerConfig?.trackers ?? [];
  // Curated Atlas trails — a sibling read next to `.wiki-reader.json`, same TTL.
  const trails = await readWikiTrails(root);

  const pages: WikiPageMeta[] = [];
  // Build-scoped tally for the ONE aggregated plan-status warn below. Mutated from
  // inside the concurrent read pass — safe, since JS runs it single-threaded.
  const planDrops: PlanFieldDropTally = {
    planStatus: 0,
    statusDate: 0,
    followups: 0,
    pages: 0,
    paths: [],
  };
  const byKey = new Map<string, WikiPageMeta>();
  const rawOutgoing = new Map<string, string[]>();
  /** Per-page resolved relative-markdown-link targets (normalized relPaths). */
  const rawMdTargets = new Map<string, string[]>();
  /** `WikiIndex.proseWords`, filled beside the two link maps. */
  const proseWords = new Map<string, number>();
  /** The attachment pass's inputs, keyed by NORMALIZED relPath (the two maps
   *  above are keyed by the raw one — these are compared against resolved embed
   *  targets, which are normalized by construction). */
  const pairingEmbeds = new Map<string, string[]>();
  const pairingSuperseded = new Map<string, string>();
  /** Each markdown page's raw `related:` entries, resolved after registration. */
  const rawRelated = new Map<string, RelatedEntry[]>();
  /** The Stale check's phase A per living page, resolved after registration. */
  const staleCandidates = new Map<string, StatusLineCandidate[]>();

  // Git date signals — ONE `git log` walk (plus a cheap concurrent `git status`) per
  // index build, inheriting the 5-min TTL, kicked off here so it overlaps the
  // ~700-file read pass below instead of adding its latency to it. Never rejects;
  // null ⇒ pages keep exactly the pre-existing frontmatter+mtime+birthtime behavior.
  const gitDatesPromise = buildWikiGitDates(root);

  // The WORKED axis is kicked, never awaited: this build folds in whatever memo is
  // already warm, and a refresh started here shows up at the NEXT rebuild. The
  // staleness we tolerate is the index's own TTL, so a rebuild inside one TTL
  // re-uses the memo and one after it asks again — up to two TTLs in phase, which
  // is the stated price of never putting a tailnet service on a page load's
  // critical path (`src/wiki/worked-ledger.ts`). Server boot kicks it too, so the
  // cold window is the first index build rather than the first reader.
  // NO build waives the memo's TTL gate or the degraded-upstream back-off — not
  // `?refresh=1` either. The server cannot tell an operator's typed refresh from
  // the client's own: the browser sends `?refresh=1` on every tab focus (30 s
  // throttle, per tab) and after every series write, so a hatch keyed on it
  // re-asked a dead service from a hot path (fix rounds 2–4). The back-off is
  // released by time alone: one index TTL.
  // Skipped where the wiki tool surface is not registered (the nais read
  // slice): a role-`user` listing read must not send the host root to
  // claude-usage — the same gate as the boot kick in `src/index.ts`.
  if (wikiToolsRegistered(resolveServingProfile())) {
    kickWorkedLedgerRefresh(root, { maxAgeMs: CACHE_TTL_MS });
    kickWorkSessionsRefresh(root, { maxAgeMs: CACHE_TTL_MS });
  }
  /** Each markdown page's `csv=`/`sql=`/`src=` refs, wiki-relative — the work
   *  roll-up's owner rule. Only bodies holding one of the substrings parse. */
  const pageRefs = new Map<string, string[]>();

  /** Every page each `byKey` key can name, under `register`'s own rules — the
   *  `related:` resolver's uniqueness test reads it, so it cannot disagree
   *  with `resolve`. A fallback registration (a rule-1 child's title or alias)
   *  joins a key only when no primary registration claimed it. */
  const reach = new Map<string, Set<string>>();
  const primaryKeys = new Set<string>();
  const register = (key: string, meta: WikiPageMeta, fallback = false) => {
    const k = key.toLowerCase();
    if (!byKey.has(k)) byKey.set(k, meta);
    if (!fallback) primaryKeys.add(k);
    else if (primaryKeys.has(k)) return;
    const set = reach.get(k) ?? new Set<string>();
    set.add(meta.relPath);
    reach.set(k, set);
  };

  await Promise.all(
    relPaths.map(async (relPath) => {
      if (relPath.endsWith(".html")) {
        const meta = await buildExplainerMeta(root, relPath, projectRule, knownProjects, trackers);
        if (meta) {
          pages.push(meta);
          rawOutgoing.set(relPath, []); // explainers don't join the link graph
        }
        return;
      }
      const abs = path.join(root, relPath);
      let content: string;
      let times: { mtimeMs?: number; birthtimeMs?: number };
      try {
        // One round-trip per file: the stat never rejects (it degrades to
        // undefined), so a throw here is always the unreadable-file case.
        [content, times] = await Promise.all([Bun.file(abs).text(), fileStatTimes(abs)]);
      } catch {
        return; // unreadable file — skip, keep the rest of the wiki browsable
      }
      const fm = parseFrontmatter(content);
      // Native `.mdx` pages take the same branch as `.md` — same frontmatter,
      // same wikilink extraction, same graph membership. The only difference is
      // the extension stripped off the stem.
      const name = wikiPageStem(relPath);
      // Hoisted out of the literal below because the project rule's tag fallback
      // reads the same list — one parse, and the facet can never disagree with
      // the tags the page ships.
      const tags = asStringArray(fm.tags);
      const meta: WikiPageMeta = {
        name,
        title: titleFromFrontmatter(fm, name, readerConfig),
        type: typeFromFrontmatter(fm, relPath, readerConfig),
        domain: relPath.startsWith("life/") ? "life" : "ai",
        tags,
        aliases: asStringArray(fm.aliases),
        created: typeof fm.created === "string" ? fm.created : undefined,
        updated: typeof fm.updated === "string" ? fm.updated : undefined,
        url: typeof fm.url === "string" ? fm.url : undefined,
        // Native blog `.mdx` pages carry these; `.md` pages that don't declare
        // them stay undefined (unchanged). `accent`/`accentDark` are user text
        // bound for a `<style>` sink — sanitized to a strict color token here so a
        // malformed value is dropped at the source, never at the DOM.
        description: typeof fm.description === "string" ? fm.description : undefined,
        accent: sanitizeColorToken(fm.accent),
        accentDark: sanitizeColorToken(fm.accentDark),
        relPath,
        mtimeMs: times.mtimeMs,
        birthtimeMs: times.birthtimeMs,
        // Atlas fields — computed here where the body is already in hand (paid once
        // per index build, inheriting the 5-min TTL) rather than re-reading ~800
        // files per uncached Atlas request. Both undefined for pages that lack them.
        pubDate: extractPubDate(content),
        desc: extractDesc(content),
        // The Project facet. Undefined on every wiki that declares no rule, and
        // on any page inside one that no rule matched.
        project: resolveProject(relPath, fm, tags, projectRule, knownProjects),
        // Provenance (`src/wiki/provenance.ts`): who wrote this page and what it
        // serves. Written by claude-usage's `wiki-stamp`, never by muninn. All
        // four are absent — not empty — on a page that declares none, which is
        // every page of every wiki until the stamper has run on it.
        sessions: asOptionalStringArray(fm.sessions),
        sessionsBackfilled:
          typeof fm.sessions_backfilled === "string" && fm.sessions_backfilled.trim()
            ? fm.sessions_backfilled.trim()
            : undefined,
        jira: asOptionalStringArray(fm.jira, normalizeJiraKey),
        prs: asOptionalStringArray(fm.prs),
        // DERIVED beside the authored list: `prs:` merged with the body's own
        // references. The body is already in hand here, which is the whole
        // reason this is an index field rather than a per-request body read.
        prRefs: pagePrRefs(asOptionalStringArray(fm.prs), content),
        // SERIES — read beside `superseded_by` below, and with the same
        // tolerance: both are one authored pointer at other pages of this work.
        // A non-string value is ignored rather than coerced, so a malformed line
        // leaves the page out of every series instead of minting one nothing
        // else can join.
        series: asOptionalScalar(fm.series),
        seriesLabel: asOptionalScalar(fm.series_label),
        effort: readEffort(fm.effort),
        effortLabel: readEffortLabel(fm, content, "effort_label"),
        effortLabelDeclined: readEffortLabel(fm, content, "effort_label_declined"),
        // Plan lifecycle fields. Wiki-agnostic (any page may declare them) and
        // strictly validated — an invalid value is dropped here and only ever
        // surfaces as a count in the aggregated warn below.
        ...parsePlanFields(fm, relPath, planDrops),
        // The retired bit. Only `signal: none` culls; see `readCull`.
        ...readCull(fm.signal, fm["signal-reason"]),
        // A `source-stub` page: its raw type and summary, and its list label.
        ...readSourceStub(fm, name, readerConfig, content),
      };
      // `owns:` and `related:` (D18), parsed with ONE YAML pass; the reader
      // skips the parse on a page whose frontmatter names neither key and
      // carries no backslash (an escape can spell either).
      const lists = readFrontmatterLists(content);
      if (lists.owns.keys.length) meta.owns = lists.owns.keys;
      if (lists.related.entries.length) rawRelated.set(relPath, lists.related.entries);
      // Waiting on you, from the body's `<NextMoves>` you lanes.
      const moves = extractNextMoves(content);
      const movesYou = moves?.counts.you ?? 0;
      if (movesYou > 0) meta.movesYou = movesYou;
      if (moves && waitOwner) {
        const waits = waitsOnOwner(moves, fm.questions_to, waitOwner);
        if (waits.ids.length) meta.movesWaiting = waits.ids.length;
        if (waits.oldestSince) meta.waitingSince = waits.oldestSince;
      }
      // Issue refs, where the body is already in hand (the `pagePrRefs`
      // precedent). The TITLE rule reads the authored `title:` line only, never
      // the stem fallback `titleFromFrontmatter` answers with.
      if (trackers.length && !isMetaStem(name)) {
        const issues = inferIssues(
          {
            relPath,
            stem: name,
            kind: "markdown",
            frontmatter: fm,
            authoredTitle: typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : undefined,
            tags,
            body: stripFrontmatter(content),
          },
          trackers,
        );
        if (issues) meta.issues = issues;
      }
      pages.push(meta);
      // The Stale check's prefilter, while the body is in hand: check 14's
      // masks run only on a page with a `[[link]]` and a status word on one line.
      if (isLivingPage(meta)) {
        const candidates = statusLineCandidates(content);
        if (candidates.length) staleCandidates.set(relPath, candidates);
      }
      rawOutgoing.set(relPath, extractWikilinks(content).filter((t) => t !== name));
      rawMdTargets.set(relPath, resolveMarkdownTargets(relPath, extractMarkdownLinks(content)));
      proseWords.set(normalizeRelPath(relPath), proseWordCount(content));
      // The attachment pass's two inputs, read here where the body is already in
      // hand. Both feed `pairAttachments` and NOTHING else: an `<Embed>` target
      // and a `<Diagram>`'s html sibling are deliberately not links (see
      // `extractEmbedTargets`), so `outgoing`, the backlinks, the Atlas graph and
      // the lint checks are untouched.
      const embeds = extractEmbedTargets(content, relPath);
      if (PAGE_FILE_REF_PROBE.test(content)) {
        const kinds = pageFileRefKinds(parseBlocks(splitFrontmatter(content).body));
        const refs = [...kinds.keys()]
          .map((r) => resolveEmbedRelPath(relPath, r))
          .filter((r): r is string => !!r);
        if (refs.length) pageRefs.set(relPath, refs);
        // A drawn diagram embeds its sibling, read where the reader reads it.
        for (const [ref, k] of kinds) {
          const sibling = k.has("diagram") ? diagramSiblingRelPath(relPath, ref) : null;
          const key = sibling === null ? null : normalizeRelPath(sibling);
          if (key !== null && !embeds.includes(key)) embeds.push(key);
        }
      }
      if (embeds.length) pairingEmbeds.set(normalizeRelPath(relPath), embeds);
      const supersededRaw =
        typeof fm.superseded_by === "string"
          ? fm.superseded_by.trim()
          : (asStringArray(fm.superseded_by)[0] ?? "").trim();
      if (supersededRaw) pairingSuperseded.set(normalizeRelPath(relPath), supersededRaw);
    }),
  );

  // Stamp git date signals. Done as a post-pass rather than inside the concurrent
  // read above so the walk overlaps ALL the file reads rather than blocking the
  // first one; keyed on the raw relPath, which is exactly what the walk emits
  // (posix, wiki-relative) — no normalization, so a case-only difference simply
  // misses and the page keeps its filesystem timestamps.
  const gitDates = await gitDatesPromise;
  if (gitDates) {
    let createdHits = 0;
    let touchedHits = 0;
    let unexplained = 0;
    for (const meta of pages) {
      const c = gitDates.created.get(meta.relPath);
      if (c !== undefined) {
        meta.gitCreatedMs = c;
        createdHits++;
      }
      const t = gitDates.touched.get(meta.relPath);
      if (t !== undefined) {
        meta.gitTouchedMs = t;
        touchedHits++;
      }
      if (gitDates.dirty.has(meta.relPath)) meta.gitDirty = true;
      // A page git has never heard of is either genuinely new — and then the DIRTY
      // probe knows it, since `git status` lists untracked files — or the walk's keys
      // stopped lining up with `relPath`. Only the second is a bug, and pairing the
      // two signals is what separates them.
      if (c === undefined && !meta.gitDirty) unexplained++;
    }
    // Warn on an unexpected RATE, never on "zero hits". PR A shipped a zero-gated
    // guard here and it was blind by construction to the bug it was written for: a
    // `core.quotePath` regression dropped 32% of huginn-nav's pages (every non-ASCII
    // name) while the ASCII majority kept the hit count comfortably above zero.
    // Partial loss is the LIKELIER shape whenever the cause is an encoding or
    // path-spelling rule, so the alarm has to be sized for partial.
    //
    // Gated on a non-empty map: a successful walk over a subtree with no tracked
    // pages (a gitignored wiki dir, or one added but never committed) returns an
    // empty map, not null, and would otherwise fire ~288×/day per wiki pointing at a
    // key-mismatch bug that doesn't exist. `git-dates.ts` owns the complementary warn
    // for "git had paths but none survived the subtree strip".
    if (
      gitDates.created.size > 0 &&
      pages.length > 0 &&
      unexplained / pages.length > GIT_DATE_MISS_WARN_RATE
    ) {
      log.warn(
        "wiki {root}: {unexplained} of {total} pages have no git history and are not " +
          "dirty — the walk's keys may have stopped matching relPath, silently " +
          "reinstating filesystem-timestamp ranking",
        { root, unexplained, total: pages.length },
      );
    } else if (createdHits > 0 && touchedHits === 0) {
      // The `touched` axis needs its OWN guard: the check above measures creation
      // coverage only, so a regression that emptied the touch map (a broken rename
      // rule, `SWEEP_THRESHOLD` slipping to 1) would leave every page silently
      // falling back to its creation date with the creation alarm perfectly quiet.
      //
      // Zero-gated ON PURPOSE, and the reasoning is the opposite of the rate rule
      // above rather than an exception to it: the healthy touch rate spans 23%
      // (jarvis, bulk-ingested) to 100%, so no threshold separates healthy from
      // broken. Zero is the only value that does — a wiki with a git history and not
      // one ordinary commit in it does not exist.
      log.warn(
        "wiki {root}: git dated {createdHits}/{total} pages but found 0 non-sweep " +
          'commits — every page is falling back to its creation date in "Recently updated"',
        { root, createdHits, total: pages.length },
      );
    } else {
      log.debug("wiki {root}: git dates — created {createdHits}/{total}, touched {touchedHits}", {
        root,
        createdHits,
        touchedHits,
        total: pages.length,
      });
    }
  }

  // ONE warn per index build, never one per page — a backfill writing these fields
  // across ~145 files at once would otherwise flood the log on every TTL refresh.
  // The offending pages stay browsable with the field simply absent. Counts alone
  // gave an operator nothing to act on ("dropped 3" every 5 min across 385 pages),
  // so the warn names a capped sample of the pages and collapses the rest into
  // "+N more" — same shape as the gardener's `evictedTopics` tail. A rebuild that
  // finds the same drops says nothing.
  const planDropTotal = planDrops.planStatus + planDrops.statusDate + planDrops.followups;
  planDrops.paths.sort(); // the same drops give the same text, whatever order the files were read in
  if (changed(`plan-drops:${root}`, JSON.stringify(planDrops)) && planDropTotal > 0) {
    const samples = planDrops.paths.slice(0, PLAN_DROP_SAMPLE_CAP);
    const hidden = planDrops.pages - samples.length;
    log.warn(
      "wiki {root}: dropped {count} invalid plan-status frontmatter value(s) across " +
        "{pages} page(s) — {planStatus} plan_status, {statusDate} status_date, " +
        "{followups} followups; in {samples}",
      {
        root,
        count: planDropTotal,
        planStatus: planDrops.planStatus,
        statusDate: planDrops.statusDate,
        followups: planDrops.followups,
        pages: planDrops.pages,
        samples: samples.join(", ") + (hidden > 0 ? ` (+${hidden} more)` : ""),
      },
    );
  }

  // Same-stem pages of DIFFERENT file types make resolve() (and wikilinks/paths
  // to that stem) ambiguous. Precedence is `.md` > `.mdx` > `.html`: the highest-
  // precedence extension present for a stem wins, and every lower-precedence
  // same-stem page is DROPPED from the index entirely (it still exists on disk).
  // Same-EXTENSION same-stem pages in different folders are NOT a collision —
  // both stay, each with its own distinct link set (see the relPath-keyed graph
  // below). This is the read-side counterpart to mimir's authoring-side collision
  // guard in `scripts/mdx-explainer/checks.ts` (a case-insensitive stem-collision
  // check that refuses to compile two sources onto one output stem); here we can't
  // refuse — the files already exist — so we resolve the ambiguity by precedence.
  //
  // **Sorted FIRST, and that is load-bearing for the record below.** `pages` is in
  // `Promise.all` completion order at this point, and the winner scan keeps the
  // FIRST page it sees at the best rank — so with two same-rank candidates (a
  // `.md` in two folders shadowing one `.mdx`) `shadowedBy` named whichever file
  // the filesystem happened to return first, and flipped between runs (measured
  // across 4 consecutive builds of one unchanged wiki). The dropped SET was always
  // right; the attribution was not, and it is what the linter reports to a human.
  pages.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const bestRankByStem = new Map<string, number>();
  const winnerByStem = new Map<string, WikiPageMeta>();
  for (const p of pages) {
    const key = stemKey(p.name);
    const rank = extRank(p.relPath);
    const cur = bestRankByStem.get(key);
    if (cur === undefined || rank < cur) {
      bestRankByStem.set(key, rank);
      winnerByStem.set(key, p);
    }
  }
  // Every SURVIVING markdown page's `<folder>\0<stem>` — what tells a same-folder
  // twin (an ATTACHMENT, kept and folded under its page) from a cross-folder one
  // (a shadow, dropped as before).
  //
  // ⚠️ Computed over the POST-drop set, which is what the un-drop below has to
  // ask about: with `a/x.mdx` + `a/x.html` + `b/x.md`, the markdown twin is itself
  // dropped by the cross-folder winner, and a pre-drop set said "keep the html"
  // for a parent that no longer exists — leaving a top-level orphan, absent from
  // `shadowed`, counted as a stem collision, and giving `b/x.md` a folder prefix.
  // A markdown page's own survival does not depend on the exception (it applies to
  // `.html` only), so one pass over the ranks answers it.
  //
  // A META stem is excluded: `index`/`log`/`CLAUDE` are never a parent
  // (`pairAttachments`), so an `index.html` beside `index.md` has nothing to fold
  // under and keeps the drop it has always had.
  const mdStemsByFolder = new Set<string>();
  for (const p of pages) {
    if (extRank(p.relPath) === 2) continue; // `.html`
    if (isMetaStem(p.name)) continue;
    if (extRank(p.relPath) > bestRankByStem.get(stemKey(p.name))!) continue; // dropped below
    mdStemsByFolder.add(folderStemKey(p.relPath, p.name));
  }
  // The drop is recorded, not just warned about: a log line reaches nobody the
  // next morning, and the dropped page is gone from every consumer's view of the
  // wiki — including the linter's, which is exactly the check that should report
  // it. See `WikiIndex.shadowed`.
  const shadowed: ShadowedPage[] = [];
  for (let i = pages.length - 1; i >= 0; i--) {
    const p = pages[i]!;
    const key = stemKey(p.name);
    const best = bestRankByStem.get(key)!;
    // An `.html` beside its OWN markdown page is the attachment case, not the
    // shadow case: `x.mdx` + `x.html` is one page and its diagram, and dropping
    // the diagram is what made it unreachable in the reader while `/api/wiki/html`
    // still served it by path. It stays in `pages` and `pairAttachments` folds it
    // under the markdown page below. A same-stem `.html` in ANOTHER folder is a
    // genuine collision and keeps the drop, `index.shadowed` entry included.
    if (extRank(p.relPath) === 2 && mdStemsByFolder.has(folderStemKey(p.relPath, p.name))) continue;
    if (extRank(p.relPath) > best) {
      shadowed.push({
        relPath: p.relPath,
        shadowedBy: winnerByStem.get(key)!.relPath,
        stem: p.name,
      });
      pages.splice(i, 1);
    }
  }
  // Walked backwards above (so the splice can't skip an entry), so the report is
  // in reverse relPath order — sorted explicitly rather than reversed, because the
  // guarantee wanted here is "the same order every build" and that must not depend
  // on the loop direction of the code above it.
  shadowed.sort((a, b) => a.relPath.localeCompare(b.relPath));
  if (changed(`shadowed:${root}`, shadowed.map((s) => s.relPath).join("\n"))) {
    for (const { relPath } of shadowed) {
      log.warn("wiki {root}: page {relPath} shadowed by a higher-precedence same-stem page — dropped", { root, relPath });
    }
  }

  // Stamp the WORKED date — a post-pass like the git dates, for the same reason:
  // the memo is in hand, the pages are built, and nothing here waits on anything.
  //
  // ⚠️ It runs AFTER the same-stem DROP above, unlike the git fold, because it is
  // the one post-pass that reports a DENOMINATOR. Placed beside the git dates it
  // counted the pages that drop takes out — measured on mimir, `total` read 550
  // against a listing of 549 — and a coverage figure that disagrees with the rows
  // on screen is exactly the kind of number nobody can reconcile later.
  //
  // `workedCoverage` stays undefined when no memo has landed: "the axis was never
  // answered for this wiki" is a different fact from "it matched nothing", and the
  // client hides the sort option on the second, not the first.
  let workedCoverage: WikiIndex["workedCoverage"];
  let topDirsMemo: Set<string> | undefined;
  /** First-level directories under the root (`aliasTopDirs`) — what makes an
   *  `aliases:` entry path-shaped (`aliasWorkedPaths`). Read once, on demand. */
  const topDirsOf = async (): Promise<Set<string>> => {
    if (topDirsMemo) return topDirsMemo;
    try {
      topDirsMemo = aliasTopDirs(
        (await readdir(root, { withFileTypes: true }))
          .filter((d) => d.isDirectory())
          .map((d) => d.name),
      );
    } catch {
      // An unreadable root folds no alias; the page's own path still matches.
      topDirsMemo = new Set();
    }
    return topDirsMemo;
  };
  const workedMemo = workedLedgerFor(root);
  if (workedMemo) {
    let matched = 0;
    // The ledger is keyed by PATH with no rename handling, so a page moved with
    // `aliases: [old/path]` would lose its history. Each path-shaped alias is
    // folded in and the newest wins — unless a live page sits at that path now,
    // whose writes are its own.
    const livePaths = new Set(pages.map((p) => normalizeWorkedPath(p.relPath)));
    const topDirs = await topDirsOf();
    for (const meta of pages) {
      let w = workedMemo.pages.get(normalizeWorkedPath(meta.relPath));
      for (const alias of meta.aliases) {
        for (const key of aliasWorkedPaths(alias, topDirs)) {
          if (livePaths.has(key)) continue;
          const aw = workedMemo.pages.get(key);
          if (aw !== undefined && (w === undefined || aw > w)) w = aw;
        }
      }
      if (w !== undefined) {
        meta.workedMs = w;
        matched++;
      }
    }
    workedCoverage = {
      matched,
      total: pages.length,
      returned: workedMemo.returned,
      asOfMs: workedMemo.answeredAt,
    };
    if (workedMatchWarnDue(root, matched, workedMemo.returned)) {
      // Names the base URL for the reason every other claude-usage message does:
      // the operator's first question about a degraded axis is which service, and
      // which SPELLING of the root, this instance asked.
      log.warn(
        "wiki {root}: the worked ledger at {baseUrl} answered {returned} row(s) for " +
          "{asked} and only {matched} matched a page — the path spellings have " +
          'probably stopped lining up, so "Worked on" is mostly empty',
        {
          root,
          baseUrl: workedMemo.baseUrl,
          returned: workedMemo.returned,
          asked: workedMemo.rootAsked,
          matched,
        },
      );
    } else {
      log.debug("wiki {root}: worked dates — {matched}/{total} pages, {returned} rows", {
        root,
        matched,
        total: pages.length,
        returned: workedMemo.returned,
      });
    }
  }

  // FOLD the attachments — before the display-title pass and the registration
  // below, both of which read the result (`stemCounts` skips a rule-1 child, and
  // a rule-1 child registers no stem key). `pages` is relPath-sorted here, which
  // is the order `pairAttachments` resolves its same-folder twins in.
  pairAttachments(pages, { embeds: pairingEmbeds, supersededBy: pairingSuperseded });

  // Same-EXTENSION same-stem pages in different folders are NOT dropped above —
  // they are two real pages that simply share a filename, and on the `memory`
  // wiki they are the 30 per-project `MEMORY.md` hubs. Give each one a
  // disambiguated DISPLAY title (never a new `title`, see `WikiPageMeta`), so the
  // reader's list stops rendering 30 identical rows. Scoped to the collision:
  // a wiki with one `index.md` keeps reading `index`.
  const folderLabels = deriveFolderLabels(
    // First path SEGMENT of every non-root page — the same key the folder facet
    // (`pageFolder`) and `typeMap` use, so one label map serves all three.
    [...new Set(pages.filter((p) => p.relPath.includes("/")).map((p) => p.relPath.split("/")[0]!))],
    readerConfig?.folderLabels ?? {},
  );
  // ⚠️ A rule-1 child does NOT count here. It shares its parent's stem by
  // definition, so counting it would make every attached `x.html` + `x.mdx` pair
  // a "collision" and grow a folder prefix onto the PARENT's rail label — a
  // visible change to a page nobody touched, caused by a file that used to be
  // dropped. Children paired by the other three rules have stems of their own and
  // count like any page.
  const stemCounts = new Map<string, number>();
  for (const p of pages) {
    if (p.pairedBy === "stem") continue;
    const k = p.name.toLowerCase();
    stemCounts.set(k, (stemCounts.get(k) ?? 0) + 1);
  }
  const stamped: WikiPageMeta[] = [];
  for (const p of pages) {
    if (p.pairedBy === "stem") continue;
    if ((stemCounts.get(p.name.toLowerCase()) ?? 0) < 2) continue;
    // An AUTHORED title already distinguishes the page; only a title that is the
    // bare stem (no `title:`, no `titleFrom` hit) needs the prefix.
    if (p.title !== p.name) continue;
    // A source stub's `<key> · <summary>` label (set at parse) already names it.
    if (p.displayTitle) continue;
    const display = stemDisplayTitle(p.relPath, p.name, folderLabels);
    if (display) {
      p.displayTitle = display;
      stamped.push(p);
    }
  }
  // A depth-1 prefix is not guaranteed UNIQUE: two pages can share a stem AND the
  // folder that names it — mimir holds `archive/huginn/wiki-collection-pattern.md`
  // and `projects/huginn/wiki-collection-pattern.md`, both `huginn/…`, i.e. 30
  // identical rows traded for 2. Widen the colliding ones a segment at a time
  // until they separate. Re-grouped from scratch each pass, because widening one
  // group can collide it with a page outside it; it stops when a pass changes
  // nothing (a wiki cannot hold two pages at the same relPath, so this terminates
  // at the full directory chain).
  const depthOf = new Map<WikiPageMeta, number>(stamped.map((p) => [p, 1]));
  for (let pass = 0; pass < MAX_DISPLAY_WIDEN_PASSES; pass++) {
    const byTitle = new Map<string, WikiPageMeta[]>();
    for (const p of stamped) {
      const arr = byTitle.get(p.displayTitle!);
      if (arr) arr.push(p);
      else byTitle.set(p.displayTitle!, [p]);
    }
    let widened = false;
    for (const group of byTitle.values()) {
      if (group.length < 2) continue;
      for (const p of group) {
        // Per-PAGE depth, not the pass number: a group can mix a page already
        // widened by an earlier pass with one still at depth 1.
        const next = (depthOf.get(p) ?? 1) + 1;
        if (next > maxDisplayDepth(p.relPath, folderLabels)) continue; // already fully specific
        const wider = stemDisplayTitle(p.relPath, p.name, folderLabels, next);
        depthOf.set(p, next);
        if (wider && wider !== p.displayTitle) {
          p.displayTitle = wider;
          widened = true;
        }
      }
    }
    if (!widened) break;
  }

  // Registration order decides stem-collision winners: `pages` is relPath-sorted,
  // and first-wins — root AI pages register before `life/`, matching Obsidian's
  // ambiguous-link behavior closely enough for a read-only viewer. Unchanged by
  // the attachment pass, in BOTH passes below, because the only page the un-drop
  // adds to a stem key's contenders is a rule-1 child, and that child is skipped:
  //
  //  - **The STEM pass skips a rule-1 child.** The key is its parent's by
  //    definition, so `[[y]]` and `?name=y` answer exactly as they did while the
  //    html was dropped. After the drop, no two SURVIVING pages of different
  //    extensions can share a stem by any other route — the drop is wiki-wide —
  //    so this skip is the whole mechanism, and an extension-rank sort layered
  //    over it was a second lock on a door the skip already holds (it also
  //    re-ordered the title pass, which is a different question entirely).
  //  - **The TITLE/ALIAS pass registers rule-1 children LAST**, in relPath order
  //    among themselves. An attachment's `<title>` is a key that did not exist
  //    before the un-drop, so it must not take one from a page that was already
  //    reachable by it (`a/x.html` sorting before `zz/y.html` is not a reason for
  //    the diagram to win the title they share) — but a diagram IS findable by its
  //    own name where nothing else claims it.
  for (const meta of pages) {
    if (meta.pairedBy === "stem") continue;
    register(meta.name, meta);
  }
  const titlePass = (meta: WikiPageMeta, fallback: boolean): void => {
    register(meta.title, meta, fallback);
    for (const alias of meta.aliases) register(alias, meta, fallback);
  };
  for (const meta of pages) if (meta.pairedBy !== "stem") titlePass(meta, false);
  for (const meta of pages) if (meta.pairedBy === "stem") titlePass(meta, true);

  // relPath lookup for the graph: both link kinds resolve to a target *page* and
  // are stored as that page's normalized relPath — unique even when stems collide,
  // so same-stem pages in different folders keep distinct link sets and counts.
  const byRelPath = new Map<string, WikiPageMeta>();
  for (const meta of pages) {
    const key = normalizeRelPath(meta.relPath);
    if (!byRelPath.has(key)) byRelPath.set(key, meta);
  }
  const resolveRelPath = (relPath: string) => byRelPath.get(normalizeRelPath(relPath));

  const resolve = (target: string) => {
    const t = target.trim().toLowerCase();
    const direct = byKey.get(t);
    if (direct) return direct;
    // Path-form wikilinks ([[concepts/trygdeavgift]], melosys-kode-wiki style)
    // resolve root-relative — stems only match byKey above.
    for (const key of wikilinkPathKeys(t)) {
      const page = byRelPath.get(key);
      if (page) return page;
    }
    return undefined;
  };

  // The successor a page names, resolved across folders for the reader's banner.
  // The pairing pass above read the same raw value but pairs only a same-folder
  // successor, so this is a second, wider reading of it, not a replacement.
  for (const meta of pages) {
    const raw = pairingSuperseded.get(normalizeRelPath(meta.relPath));
    if (!raw) continue;
    const target = resolveSupersededBy(raw, meta.relPath, resolve, resolveRelPath);
    if (target) meta.supersededBy = target;
  }

  // `related:` entries to pages (D18). A stem, title or alias counts only when
  // it names ONE page: `resolve` is first-registration-wins, so `reach` (filled
  // by `register` itself) is what tells a unique name from an ambiguous one.
  if (rawRelated.size) {
    const roots = [root, ...(workSessionsIdentityFor(root)?.roots ?? [])];
    for (const meta of pages) {
      const entries = rawRelated.get(meta.relPath);
      if (!entries) continue;
      const r = resolveRelatedEntries(entries, {
        fromRelPath: meta.relPath,
        roots,
        byPath: (rel) => resolveRelPath(rel)?.relPath,
        byName: (key) => [...(reach.get(key) ?? [])],
        byLink: (target) => resolve(target)?.relPath,
      });
      if (r.targets.length) meta.related = r.targets;
      if (r.skipped) meta.relatedSkipped = r.skipped;
      if (r.ambiguous) meta.relatedAmbiguous = r.ambiguous;
    }
  }

  // The Stale check's phase B: each candidate against its target's status.
  // A page the same-stem rule dropped has no `byRelPath` entry and is skipped;
  // living-ness is read again on the final meta, after the attachment pass.
  const statusLineHits = new Map<string, StatusLineHit[]>();
  for (const [relPath, candidates] of staleCandidates) {
    const meta = resolveRelPath(relPath);
    if (!meta || !isLivingPage(meta)) continue;
    const hits = resolveStatusLineHits(relPath, candidates, resolve);
    if (hits.length) statusLineHits.set(relPath, hits);
  }

  const outgoing = new Map<string, string[]>();
  const backlinks = new Map<string, string[]>();
  for (const meta of pages) {
    const key = normalizeRelPath(meta.relPath);
    const resolved = new Set<string>();
    // Wikilinks resolve by name/alias (ambiguous stems go to the first-registered
    // winner, as before) — then join the graph as the winner's relPath.
    for (const target of rawOutgoing.get(meta.relPath) ?? []) {
      const targetMeta = resolve(target);
      if (!targetMeta) continue;
      const targetKey = normalizeRelPath(targetMeta.relPath);
      if (targetKey !== key) resolved.add(targetKey);
    }
    // Relative markdown links resolve by path and feed the same set — a page
    // linked both by [[wikilink]] and [text](path.md) counts once. A relative
    // `.html` link resolves the same way (byRelPath holds explainers), so a
    // markdown page's `[text](../blogs/foo.html)` gives that explainer a
    // backlink — explainers still emit no outgoing links of their own (:497).
    for (const rel of rawMdTargets.get(meta.relPath) ?? []) {
      if (rel !== key && byRelPath.has(rel)) resolved.add(rel);
    }
    outgoing.set(key, [...resolved]);
    for (const targetKey of resolved) {
      let arr = backlinks.get(targetKey);
      if (!arr) {
        arr = [];
        backlinks.set(targetKey, arr);
      }
      arr.push(key);
    }
  }
  for (const arr of backlinks.values()) arr.sort();

  // WORK facts — after the backlinks, which decide the hubs. A post-pass on a
  // warm memo, like the worked date; no memo ⇒ no field anywhere (D11).
  let work: IndexWork | undefined;
  const workMemo = workSessionsFor(root);
  if (workMemo) {
    const started = performance.now();
    const topDirs = await topDirsOf();
    const inputs: WorkPageInput[] = pages.map((meta) => {
      const key = normalizeRelPath(meta.relPath);
      const aliasPaths = meta.aliases.flatMap((a) => aliasWorkedPaths(a, topDirs));
      const preGitMs = lastAtOrBefore(gitDates?.touchTimes.get(meta.relPath), workMemo.sinceMs);
      return {
        relPath: meta.relPath,
        ...(meta.gitCreatedMs !== undefined ? { gitCreatedMs: meta.gitCreatedMs } : {}),
        ...(meta.birthtimeMs !== undefined ? { birthtimeMs: meta.birthtimeMs } : {}),
        backlinks: backlinks.get(key)?.length ?? 0,
        ...(pageRefs.has(meta.relPath) ? { refs: pageRefs.get(meta.relPath) } : {}),
        ...(aliasPaths.length ? { aliasPaths } : {}),
        ...(preGitMs !== undefined ? { preGitMs } : {}),
        ...(meta.parent !== undefined && meta.pairedBy !== undefined ? { parent: meta.parent, pairedBy: meta.pairedBy } : {}),
      };
    });
    const result = computeWorkFocus({
      sessions: workMemo.sessions,
      pre: workMemo.pre,
      sinceMs: workMemo.sinceMs,
      asOfMs: workMemo.asOfMs,
      pages: inputs,
      identity: workMemo.identity,
      otherRoots: workMemo.otherRoots,
    });
    for (const meta of pages) {
      const w = result.pages.get(meta.relPath);
      if (w) meta.work = w;
    }
    work = {
      asOfMs: workMemo.asOfMs,
      sinceMs: workMemo.sinceMs,
      threads: result.threads,
      evidence: buildWorkEvidence({
        threads: result.threads,
        candidates: result.candidates,
        contributions: result.contributions,
        ledgerTruncated: workMemo.truncated,
        pages,
      }),
    };
    log.debug("wiki {root}: work facts — {pages} page(s), {threads} thread(s), {weakLinks} weak link(s) in {ms} ms", {
      root,
      pages: result.pages.size,
      threads: result.threads.length,
      weakLinks: result.weakLinks,
      ms: Math.round(performance.now() - started),
    });
  }

  return {
    pages,
    waitOwnerSet: waitOwner !== null,
    outgoing,
    backlinks,
    resolve,
    resolveRelPath,
    scannedAt: Date.now(),
    root,
    readerConfig,
    folderLabels,
    trails,
    shadowed,
    proseWords,
    ...(workedCoverage ? { workedCoverage } : {}),
    ...(work ? { work } : {}),
    issueKeys: buildIssueKeyIndex(pages, trackers),
    statusLineHits,
    ...(gitDates ? { gitTouches: gitDates.touchCommits, gitMetadataFilter: gitDates.metadataFilter } : {}),
  };
}

/** Per-root TTL cache — bots point at different wikis, so caches can't be shared. */
const caches = new Map<string, WikiIndex>();
/** `root\0reason` keys already warned about an unscoped read-only scan. */
const unscopedWarned = new Set<string>();
/** Roots we've already warned about being unreadable (one warn per root). */
const warnedRoots = new Set<string>();

/**
 * Single-flight per root: at most ONE build running and ONE queued behind it.
 *
 * Measured before this existed: 20 parallel `?refresh=1` on the 422-page
 * kode-wiki stalled `/api/live` for 4.98 s (~395 ms per build), and a TTL
 * expiry under load stampeded the same way. A caller that accepts the cache
 * (`refresh` unset) joins the running build. A `refresh` caller cannot: that
 * build may have read
 * the disk before the write the caller just made (every programmatic writer
 * passes `refresh` after it lands), so it gets the QUEUED build, which starts
 * when the running one settles — after the call — and is shared by every
 * refresher that arrives meanwhile.
 */
interface RootFlight {
  running: Promise<WikiIndex | null>;
  queued: Promise<WikiIndex | null> | null;
}
const flights = new Map<string, RootFlight>();

/** Test seam: replaces `buildWikiIndex` so a test can hold a build open and
 *  count how many started. */
let buildImpl: (root: string) => Promise<WikiIndex> = (root) => buildWikiIndex(root);
let buildsStarted = 0;

/**
 * TTL-cached index over a wiki root. Pass `root` (a bot's `wikiDir`) to browse a
 * specific bot's wiki; omit it to keep today's behavior (`WIKI_DIR` env → jarvis
 * default). Each root is cached and degraded independently — a missing melosys
 * wiki never affects the jarvis cache. Returns null (and warns once per root)
 * when the directory is missing — the caller renders an empty state.
 *
 * `refresh` busts the index TTL only, and is guaranteed a build that STARTED
 * after the call (see `RootFlight`). It is what every programmatic write passes
 * after it lands, so it never reaches the worked ledger's TTL gate or back-off
 * (see the kick in `buildWikiIndex`). Under the read slice the HTTP
 * `?refresh=1` is throttled at the route; in-process callers are not.
 */
export async function getWikiIndex(opts?: { root?: string; refresh?: boolean }): Promise<WikiIndex | null> {
  const root = resolveWikiRoot(opts?.root);
  const cached = caches.get(root);
  if (cached && !opts?.refresh && Date.now() - cached.scannedAt < CACHE_TTL_MS) {
    return cached;
  }
  const flight = flights.get(root);
  if (!flight) {
    const running = runBuild(root);
    flights.set(root, { running, queued: null });
    return running;
  }
  if (!opts?.refresh) return flight.running;
  if (flight.queued) return flight.queued;
  const queued = flight.running.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    const running = runBuild(root);
    flight.running = running;
    flight.queued = null;
    return running;
  });
  flight.queued = queued;
  return queued;
}

/** The index as it was last built, however old, or null; it never builds one. Every
 *  write by muninn refreshes it, so an old one lacks only what came from outside. */
export function lastWikiIndex(root: string): WikiIndex | null {
  return caches.get(resolveWikiRoot(root)) ?? null;
}

/** The config last read for each root, by an index build or a served page, for a folder that is gone since. */
const servedConfigs = new Map<string, WikiReaderConfig>();

/** The reader config a page of this wiki is answered with now: the index's while it is
 *  fresh ({@link getWikiIndex}), else the file's. A folder that is gone keeps its last one. */
export async function servedReaderConfig(root: string): Promise<WikiReaderConfig | null> {
  const key = resolveWikiRoot(root);
  const cached = caches.get(key);
  const config = cached && Date.now() - cached.scannedAt < CACHE_TTL_MS ? (cached.readerConfig ?? null) : await readWikiReaderConfig(key);
  if (config) servedConfigs.set(key, config);
  else if (servedConfigs.has(key) && (await stat(key).catch(() => null))) servedConfigs.delete(key);
  return servedConfigs.get(key) ?? null;
}

/** One build, cached; drops the root's flight when nothing is queued behind it. */
function runBuild(root: string): Promise<WikiIndex | null> {
  const p: Promise<WikiIndex | null> = buildAndCache(root).finally(() => {
    const f = flights.get(root);
    if (f && f.running === p && !f.queued) flights.delete(root);
  });
  return p;
}

async function buildAndCache(root: string): Promise<WikiIndex | null> {
  try {
    const st = await stat(root);
    if (!st.isDirectory()) throw new Error("not a directory");
  } catch (err) {
    if (!warnedRoots.has(root)) {
      log.warn("Wiki directory not readable at {path} — /wiki disabled: {error}", {
        path: root,
        error: loggedError(err),
      });
      warnedRoots.add(root);
    }
    caches.delete(root);
    return null;
  }

  const started = Date.now();
  buildsStarted++;
  const index = await buildImpl(root);
  index.startedAt = started;
  caches.set(root, index);
  if (index.readerConfig) servedConfigs.set(root, index.readerConfig);
  else servedConfigs.delete(root);
  warnedRoots.delete(root);
  log.info("Wiki index built: {pages} pages in {ms}ms from {path}", {
    pages: index.pages.length,
    ms: Date.now() - started,
    path: root,
  });
  return index;
}

let answerConfigForIndex: () => { owner: string | null; groups?: AnswerGroups } = resolveWikiAnswerConfig;

/** Test seam: the answer config `buildWikiIndex` reads; null restores the env's. */
export function __setWikiIndexAnswerConfigForTest(cfg: { owner: string | null; groups?: AnswerGroups } | null): void {
  answerConfigForIndex = cfg ? () => cfg : resolveWikiAnswerConfig;
}

/** Test-only: swap the index builder (null restores the real one) and zero the
 *  build counter. */
export function __setWikiIndexBuilderForTest(fn: ((root: string) => Promise<WikiIndex>) | null): void {
  buildImpl = fn ?? ((root) => buildWikiIndex(root));
  buildsStarted = 0;
}

/** Test-only: how many index builds have started since the last reset. */
export function __wikiIndexBuildsStartedForTest(): number {
  return buildsStarted;
}

/** The one decoding of a page file: UTF-8 with a leading BOM dropped
 *  (`Bun.file().text()`). Rejects when the file cannot be read. */
export function readWikiText(absPath: string): Promise<string> {
  return Bun.file(absPath).text();
}

/** Raw markdown of one page (by resolved meta). Null when the file vanished. */
export async function readWikiPage(index: WikiIndex, meta: WikiPageMeta): Promise<string | null> {
  try {
    return await readWikiText(path.join(index.root, meta.relPath));
  } catch {
    return null;
  }
}

/** Test-only: drop all per-root caches + re-arm the one-shot warnings between cases. */
export function __resetWikiCacheForTest(): void {
  caches.clear();
  servedConfigs.clear();
  warnedRoots.clear();
  unscopedWarned.clear();
  flights.clear();
}
