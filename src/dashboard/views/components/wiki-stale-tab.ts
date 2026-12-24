/**
 * The reader's STALE tab (plan muninn-wiki-drift-check, PR 2a): what a page
 * change may have made untrue, from `GET /api/wiki/stale?page=`. Pure and
 * DOM-free so a test can load it without a DOM; `wiki-stale-controller.ts`
 * fetches and renders this, and the shell's click delegate (`wiki-browser.ts`)
 * routes its buttons to that controller.
 *
 * - The count (D26): confirmed stale status lines on the page, and its
 *   linking pages to check.
 * - Status lines: CONFIRMED stale hits only (D11) — an unconfirmed hit lives
 *   in the linter until the confirm loop has read it.
 * - Linking pages: the five buckets, To check open, each page's verdict when
 *   Check has one; the others folded.
 * - Draft fix shows the model's edit (D8: update the text, or point to the
 *   home), each variant with Apply (one page write) and Send to Gardener (a
 *   Stale check card), PR 3. A fix already on a live card says so instead.
 */
import { uncommittedNote } from "../../../wiki/core/write-answer.ts";
import { escHtml as esc } from "./escape.ts";
import { CHECK_MAX_CALLS, staleOpenCounts, staleOpenState } from "../../../wiki/stale-open.ts";

export interface StaleVerdictView {
  verdict: "stale" | "unsure" | "true" | "not-status" | "fixed";
  reason?: string;
  edit?: { old: string; new: string; home?: string } | null;
  checkedBy?: string;
}

export interface StaleHitView {
  line: number;
  target: string;
  said: string[];
  now: string;
  text: string;
  /** The hit's line is in the frontmatter: no mark in the article (D21). */
  frontmatter?: boolean;
  confirmation?: StaleVerdictView | "unconfirmed";
}

export interface StaleLinkingView {
  relPath: string;
  title: string;
  type?: string;
  bucket: "toCheck" | "mentions" | "pointers" | "history" | "changedSince";
  lastChangeMs?: number;
  passages: { line: number; text: string; claim?: string; segments?: StaleSegmentView[] }[];
  verdict?: StaleVerdictView;
}

export interface StaleReportView {
  page?: { relPath: string; title: string };
  changed?: boolean;
  hits?: StaleHitView[];
  staleLines?: number;
  buckets?: { relPath?: string; changedAtMs?: number; counts: Record<string, number>; linking: StaleLinkingView[] } | null;
  /** Slice R (D37): what changed on the changed page (`stale-change.ts`). */
  change?: StaleChangeView;
  verdicts?: "unavailable";
  /** The `fixed` rows could not be read: To check may still count fixed pages. */
  fixed?: "unavailable";
  readonly?: "instance" | "root" | false;
  /** PR 3 (D31): the fixes this page's live Stale check card holds. */
  inReview?: StaleInReviewView;
  error?: string;
}

/** The «What changed on this page» box's data (`StaleChange` in `src/wiki/stale-change.ts`). */
export interface StaleChangeView {
  commits: { ms: number; subject: string }[];
  moreCommits?: number;
  commitsUnavailable?: boolean;
  diff: { removed: string[]; added: string[]; more: number } | null;
  note?: string;
}

/** The fixes a page's live Stale check card holds (`GET /api/wiki/stale?page=`). */
export interface StaleInReviewView {
  fixes: number;
  groupKey?: string;
  edits?: { kind: string; page: string; link: string; old: string }[];
}

/**
 * The page's counts (D26, slice R D35): confirmed stale status lines, the To
 * check bucket's size, and inside it the open work — out of date (a `stale`
 * verdict) and unchecked (none or `unsure`) — and the settled pages, `fixed`
 * ones included (the report moves those to Changed since). With the passage
 * verdicts unread (`verdicts`/`fixed` unavailable) the open counts are
 * unknown ({@link openUnknown}), never a false «agree».
 */
export function staleCounts(r: StaleReportView | null | undefined): StalePageCounts {
  if (!r || r.error) return { staleLines: 0, toCheck: 0, unchecked: 0, outOfDate: 0 };
  const staleLines = confirmedHits(r).length;
  const inReview = Number(r.inReview?.fixes) || 0;
  const unknown = staleLinesUnknown(r.verdicts, r.hits?.length);
  const toCheck = r.buckets?.counts?.toCheck ?? 0;
  const linking = r.buckets?.linking ?? [];
  const open = staleOpenCounts(linking.filter((l) => l.bucket === "toCheck").map((l) => l.verdict?.verdict));
  const fixedRows = linking.filter((l) => l.bucket !== "toCheck" && l.verdict?.verdict === "fixed").length;
  const changedAtMs = r.buckets?.changedAtMs;
  return {
    staleLines,
    toCheck,
    // A bucket count the rows do not cover counts as unchecked: fail toward showing.
    unchecked: Math.max(open.unchecked, toCheck - open.settled - open.outOfDate),
    outOfDate: open.outOfDate,
    settled: open.settled + fixedRows,
    ...(typeof changedAtMs === "number" ? { changedAtMs } : {}),
    ...(inReview ? { inReview } : {}),
    ...(unknown ? { verdicts: "unavailable" as const } : {}),
    ...(toCheckUnknown(r.fixed, toCheck) ? { fixed: "unavailable" as const } : {}),
    ...(r.verdicts === "unavailable" && toCheck > 0 ? { passages: "unavailable" as const } : {}),
  };
}

/** The open counts (out of date, unchecked) are unknown: the passage verdicts
 *  or the `fixed` rows could not be read, and there are pages to check. */
export function openUnknown(c: StalePageCounts): boolean {
  return (c.passages === "unavailable" || c.fixed === "unavailable") && c.toCheck > 0;
}

/** The open work on a page (slice R): stale status lines, linking pages out of
 *  date and linking pages unchecked. What every badge counts. */
export function staleOpenCount(c: StalePageCounts): number {
  return c.staleLines + c.outOfDate + c.unchecked;
}

/** The open count as a badge shows it: «?» when any part is unknown. */
export function staleOpenToken(c: StalePageCounts): string {
  return c.verdicts === "unavailable" || openUnknown(c) ? "?" : String(staleOpenCount(c));
}

/** Does the count warrant a ⚠: a stale status line, a linking page out of
 *  date, or a count that is unknown. Unchecked pages alone are work, not a warning. */
export function staleWarns(c: StalePageCounts): boolean {
  return c.staleLines > 0 || c.outOfDate > 0 || c.verdicts === "unavailable" || openUnknown(c);
}

/** One tone for the pill, the tab badge and the rail badge: `warn` when
 *  something is wrong ({@link staleWarns}), `open` for unchecked pages alone
 *  (work, shown in a neutral tint), `quiet` when nothing is open. */
export type StaleTone = "warn" | "open" | "quiet";
export function staleTone(c: StalePageCounts): StaleTone {
  if (!staleCountsShown(c)) return "quiet";
  return staleWarns(c) ? "warn" : "open";
}

const OSLO_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", day: "2-digit", month: "2-digit" });
/** `DD.MM` in Oslo, the wikis' timezone. */
export function staleDayMonth(ms: number): string {
  const p = Object.fromEntries(OSLO_DAY.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}`;
}

/** The one rule for «linking pages to check unknown»: the `fixed` rows that
 *  count a page out of To check could not be read AND To check is not 0, so
 *  M is an upper bound. With nothing to check, 0 is exact. */
export function toCheckUnknown(fixed: string | undefined, toCheck: number | undefined): boolean {
  return fixed === "unavailable" && (Number(toCheck) || 0) > 0;
}

/** The one rule for «stale status lines unknown» (F11), on every surface: the
 *  verdict store was down AND the page (or wiki) has status-line hits, the
 *  only thing a verdict could turn into a stale line. With no hits the count
 *  is a true 0, whatever the store, and To-check pages do not change it. */
export function staleLinesUnknown(verdicts: string | undefined, hits: number | undefined): boolean {
  return verdicts === "unavailable" && (Number(hits) || 0) > 0;
}

/** The counts as a data attribute and badge token: «N·M», «?·M» when unknown. */
export function staleCountsToken(c: StalePageCounts, sep = "·"): string {
  return `${c.verdicts === "unavailable" ? "?" : c.staleLines}${sep}${c.fixed === "unavailable" ? "?" : c.toCheck}`;
}

/** Is there anything open to show: a stale line, a linking page out of date
 *  or unchecked, or an unknown count. Settled pages alone are not. */
export function staleCountsShown(c: StalePageCounts): boolean {
  return staleOpenCount(c) > 0 || c.verdicts === "unavailable" || openUnknown(c);
}

export interface StalePageCounts {
  staleLines: number;
  /** The To check bucket's size (fixed pages out): `scripts/wiki-stale.ts` reads it. */
  toCheck: number;
  /** To-check pages with no verdict or `unsure` (D35). */
  unchecked: number;
  /** To-check pages with a `stale` verdict (D35). */
  outOfDate: number;
  /** The page report only: To-check pages that agree (`true`, `not-status`, `fixed`). */
  settled?: number;
  /** When the changed page changed, for «the change on DD.MM». */
  changedAtMs?: number;
  /** PR 3 (D31): fixes waiting in the Gardener, shown as ⧗. */
  inReview?: number;
  /** `staleLines` is unknown, not 0 ({@link staleLinesUnknown}, F11). */
  verdicts?: "unavailable";
  /** `toCheck` is an upper bound, shown as unknown ({@link toCheckUnknown}). */
  fixed?: "unavailable";
  /** The passage verdicts could not be read: the open counts are unknown. */
  passages?: "unavailable";
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** The linking pages in words, open work first (D36); "" when there are none. */
function linkingWords(c: StalePageCounts): string {
  if (openUnknown(c)) return `linking pages to check unknown (at most ${c.toCheck}, verdicts unavailable)`;
  const day = c.changedAtMs !== undefined ? staleDayMonth(c.changedAtMs) : "";
  if (c.outOfDate) return `${plural(c.outOfDate, "linking page")} out of date${c.unchecked ? ` · ${c.unchecked} unchecked` : ""}`;
  const against = day ? ` against the change on ${day}` : "";
  const settled = c.settled ?? 0;
  if (c.unchecked) return settled ? `${settled} of ${settled + c.unchecked} linking pages checked${against}` : `${plural(c.unchecked, "linking page")} to check${against}`;
  if (settled) return `${plural(settled, "linking page")} ${settled === 1 ? "agrees" : "agree"}${day ? ` with the change on ${day}` : ""}`;
  return "";
}

/** The counts in words, the open number first (D36): «⚠ N stale status
 *  lines · M linking pages out of date · U unchecked», «M linking pages to
 *  check against the change on DD.MM», «K of M linking pages checked …»,
 *  «M linking pages agree with the change on DD.MM». A «⚠» leads only a
 *  warning ({@link staleWarns}); «0 stale status lines» never stands beside
 *  another count. With nothing at all, the two zeros are named: «✓ nothing
 *  stale» read as a verdict on the whole page (first-screen-claims F15). The
 *  tab's head, the pill's non-zero forms, the badges' hover and the home read it. */
export function staleCountsText(c: StalePageCounts): string {
  const lines = c.verdicts === "unavailable" ? "stale status lines unknown (verdicts unavailable)" : c.staleLines ? plural(c.staleLines, "stale status line") : "";
  const words = [lines, linkingWords(c)].filter(Boolean).join(" · ");
  if (!words) return "0 stale status lines · 0 linking pages to check";
  return staleWarns(c) ? `⚠ ${words}` : words;
}

/** The hits a reader sees: confirmed stale only (D11). */
export function confirmedHits(r: StaleReportView): StaleHitView[] {
  return (r.hits ?? []).filter((h) => h.confirmation !== undefined && h.confirmation !== "unconfirmed" && h.confirmation.verdict === "stale");
}

/** The STALE tab's own tooltip, opening with its name (the tab is an icon); the badge's counts are added to it, never put in its place (A12). */
export const STALE_TAB_TITLE = "Stale: what a change to this page may have made untrue elsewhere";

/** The tab's count badge: the open work ({@link staleOpenToken}: stale status
 *  lines, linking pages out of date and unchecked), or "" when nothing is
 *  open. `tabTitle` is the tab's tooltip: {@link STALE_TAB_TITLE}, then the
 *  counts in words when there are any. */
export function staleTabBadge(r: StaleReportView | null | undefined): { text: string; title: string; tabTitle: string; tone: StaleTone } {
  const c = staleCounts(r);
  if (!staleCountsShown(c)) return { text: "", title: "Nothing open", tabTitle: STALE_TAB_TITLE, tone: "quiet" };
  const title = staleCountsText(c).replace(/^⚠ /, "");
  return { text: staleOpenToken(c), title, tabTitle: `${STALE_TAB_TITLE}\n${title}`, tone: staleTone(c) };
}

/** What the client knows beyond the report: Check's state and what it left. */
export interface StaleBodyOpts {
  checking?: boolean;
  /** Check's live line while it runs, and its last line after. */
  progress?: string;
  /** Linking pages whose Check call failed, by relPath: shown on the row, never counted as checked. */
  rowErrors?: Record<string, string>;
  /** Pages the last Check left for the next one at its call limit. */
  capLeft?: number;
  /** Open state of each `<details>` by its `data-stale-open` key, kept across re-renders. */
  open?: Record<string, boolean>;
  /** Fixes whose Apply or Send is in flight, by {@link staleFixKey}: their buttons render disabled. */
  pendingFixes?: ReadonlySet<string>;
}

/** One fix on the tab, by the fields its buttons carry: a status-line hit by
 *  its page, line and target; a passage by its page and linking page. Both
 *  variants of a fix share the key, so one in flight holds both. */
export function staleFixKey(f: { kind: string; page: string; line?: string | number | null; target?: string | null; linking?: string | null }): string {
  return f.kind === "status-line" ? `status-line|${f.page}|${f.line ?? ""}|${f.target ?? ""}` : `${f.kind}|${f.page}|${f.linking ?? ""}`;
}

/** The tab's one notice line and its tone: an error, a success with a catch, a success. */
export interface StaleNotice {
  text: string;
  tone: "error" | "warn" | "ok";
}

/** What an Apply or Send answer tells the reader: the failure, or what was
 *  done — Send's group, the earlier edits it dropped and why, a write that is
 *  not committed. */
export function staleFixResultNotice(action: "apply" | "send", status: number, body: Record<string, unknown>): StaleNotice {
  const what = action === "apply" ? "The fix was not applied" : "The fix was not sent to the Gardener";
  const ok = status >= 200 && status < 300 && body.ok === true && (action === "apply" || body.outcome === "sent");
  if (!ok) return { tone: "error", text: `${what}: ${typeof body.error === "string" ? body.error : "HTTP " + status}` };
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : one.endsWith("x") ? "es" : "s"}`;
  const group = (key: unknown) => (typeof key === "string" ? key.slice(key.lastIndexOf(":") + 1) : "");
  let text: string;
  if (action === "apply") text = `Applied to ${typeof body.page === "string" ? body.page : "the page"}`;
  else {
    const pages = Array.isArray(body.pages) ? body.pages.length : 0;
    text =
      `Sent to the Gardener as group ${group(body.groupKey)}` +
      (body.supersedes ? ` (replaces group ${group(body.supersedes)})` : "") +
      `: ${n(Number(body.fixes) || 0, "fix")} on ${n(pages, "page")}`;
  }
  let tone: StaleNotice["tone"] = "ok";
  text += ".";
  const uncommitted = uncommittedNote(body);
  if (uncommitted) {
    text += ` ${uncommitted}`;
    tone = "warn";
  }
  const dropped = Array.isArray(body.dropped) ? (body.dropped as { page?: unknown; old?: unknown; reason?: unknown }[]) : [];
  if (dropped.length) {
    text +=
      ` Dropped ${n(dropped.length, "earlier fix")} that no longer fit${dropped.length === 1 ? "s" : ""}: ` +
      dropped.map((d) => `«${String(d.old ?? "")}» on ${String(d.page ?? "")} (${String(d.reason ?? "")})`).join("; ") +
      ".";
    tone = "warn";
  }
  return { text, tone };
}

/** The `open` attribute for a `<details>`: the reader's last state, else the default. */
const openAttr = (opts: StaleBodyOpts, key: string, byDefault: boolean) =>
  ` data-stale-open="${esc(key)}"${(opts.open?.[key] ?? byDefault) ? " open" : ""}`;

const BUCKET_LABEL: Record<StaleLinkingView["bucket"], string> = {
  toCheck: "To check",
  changedSince: "Changed since",
  mentions: "Mentions",
  pointers: "Pointers",
  history: "History",
};
const BUCKET_ORDER: StaleLinkingView["bucket"][] = ["toCheck", "changedSince", "mentions", "pointers", "history"];
const VERDICT_LABEL: Record<StaleVerdictView["verdict"], string> = {
  stale: "Out of date",
  unsure: "Unsure",
  true: "Still true",
  "not-status": "Not a status",
  fixed: "Fixed",
};

const stem = (relPath: string) => relPath.replace(/^.*\//, "").replace(/\.(md|mdx|html)$/i, "");

function pageLink(relPath: string, title: string): string {
  return `<span class="wiki-stale-link" data-page="${esc(stem(relPath))}" data-relpath="${esc(relPath)}">${esc(title)}</span>`;
}

/** Which fix a Draft fix's buttons name: the data attributes the Apply and
 *  Send handlers post, and whether a live Stale check card already holds it. */
export interface StaleFixTarget {
  attrs: string;
  inReview?: boolean;
  /** Its Apply or Send is in flight: both buttons render disabled. */
  pending?: boolean;
}

/** One variant's Apply and Send buttons (PR 3). */
function fixButtons(target: StaleFixTarget | undefined, variant: "new" | "home", old: string): string {
  if (!target || target.inReview) return "";
  const attrs = `${target.attrs} data-variant="${variant}" data-old="${esc(old)}"${target.pending ? " disabled" : ""}`;
  return (
    `<span class="wiki-stale-fix-actions">` +
    `<button type="button" class="wiki-stale-btn" data-stale-apply ${attrs}>Apply</button>` +
    `<button type="button" class="wiki-stale-btn" data-stale-send ${attrs}>Send to Gardener</button>` +
    `</span>`
  );
}

/** The model's drafted fix (D8): old → new, and the point-to-the-home variant,
 *  each with Apply and Send to Gardener when `target` names it (PR 3). */
export function draftFixHtml(edit: StaleVerdictView["edit"], opts: StaleBodyOpts = {}, key = "", target?: StaleFixTarget): string {
  if (!edit) return "";
  const home = typeof edit.home === "string"
    ? `<div class="wiki-stale-fix-row"><span class="wiki-stale-fix-k">Point to the home</span><del>${esc(edit.old)}</del> → <ins>${edit.home ? esc(edit.home) : "<em>(removed)</em>"}</ins>${fixButtons(target, "home", edit.old)}</div>`
    : "";
  return (
    `<details class="wiki-stale-fix"${key ? openAttr(opts, key, false) : ""}><summary>Draft fix</summary>` +
    `<div class="wiki-stale-fix-row"><span class="wiki-stale-fix-k">Update the text</span><del>${esc(edit.old)}</del> → <ins>${esc(edit.new)}</ins>${fixButtons(target, "new", edit.old)}</div>` +
    home +
    (target?.inReview ? `<div class="wiki-stale-fix-note" data-stale-in-review>⧗ In review in the Gardener.</div>` : "") +
    `</details>`
  );
}

/** Is the fix with `old`, writing `page` after `link`, on the page's live card? */
const fixInReview = (r: StaleReportView, page: string, link: string, old: string | undefined) =>
  old !== undefined && (r.inReview?.edits ?? []).some((e) => e.page === page && e.link === link && e.old === old);

function verdictHtml(v: StaleVerdictView | undefined, opts: StaleBodyOpts, fixKey: string, target?: StaleFixTarget): string {
  if (!v) return "";
  return (
    `<div class="wiki-stale-verdict v-${esc(v.verdict)}"><span class="wiki-stale-vlabel">${esc(VERDICT_LABEL[v.verdict] ?? v.verdict)}</span>` +
    (v.checkedBy === "reader" ? `<span class="wiki-stale-by">by a reader</span>` : "") +
    (v.reason ? ` <span class="wiki-stale-reason">${esc(v.reason)}</span>` : "") +
    `</div>` +
    (v.verdict === "stale" || v.verdict === "unsure" ? draftFixHtml(v.edit, opts, fixKey, v.verdict === "stale" ? target : undefined) : "")
  );
}

function verdictButtons(attrs: string): string {
  return (
    `<div class="wiki-stale-actions">` +
    `<button type="button" class="wiki-stale-btn" data-stale-verdict="true" ${attrs}>Still true</button>` +
    `<button type="button" class="wiki-stale-btn" data-stale-verdict="not-status" ${attrs}>Not a status</button>` +
    `</div>`
  );
}

// ── Slice R (D37): the change, the recommendation, readable passages ─────

/** A drawn piece of a passage (`PassageSegment`, `src/wiki/stale-passage.ts`):
 *  the server computes them on the full line with the claim rule and the
 *  backlink graph, so the reader only draws. */
export interface StaleSegmentView {
  kind: "text" | "date" | "code" | "gap" | "link" | "self" | "cut";
  text: string;
  parts?: { kind: "text" | "date" | "code"; text: string }[];
}

const segmentHtml = (g: { kind: string; text: string }): string =>
  g.kind === "date"
    ? `<span class="wiki-stale-date" data-stale-date>${esc(g.text)}</span>`
    : g.kind === "code"
      ? `<code class="wiki-stale-code">${esc(g.text)}</code>`
      : g.kind === "gap"
        ? `<span class="wiki-stale-gap">${esc(g.text)}</span>`
        : esc(g.text);

/**
 * A passage as the reader compares it (D37), from the server's segments:
 * link labels, the link to the changed page marked, dates the claim rule
 * reads marked, code as code, a link the window cut as a chip. Every text is
 * escaped. A passage without segments (an older server) shows its text.
 */
export function stalePassageHtml(p: { text: string; segments?: StaleSegmentView[] }): string {
  if (!p.segments) return esc(p.text);
  let html = "";
  for (const g of p.segments) {
    if (g.kind !== "link" && g.kind !== "self" && g.kind !== "cut") {
      html += segmentHtml(g);
      continue;
    }
    const label = g.kind !== "cut" && g.parts ? g.parts.map(segmentHtml).join("") : esc(g.text);
    html +=
      g.kind === "self"
        ? `<span class="wiki-stale-self" data-stale-self>→ ${label}</span>`
        : `<span class="wiki-stale-wl${g.kind === "cut" ? " wiki-stale-cut" : ""}">${label}</span>`;
  }
  return html;
}

const CLAIM_WORDS: Record<string, string> = { date: "a date", PR: "a PR", count: "a count" };

/** Why a To-check page is listed, in one line: the claims its passages make
 *  beside a link to the changed page, and when it last changed. */
export function staleWhyLine(l: Pick<StaleLinkingView, "passages" | "lastChangeMs">): string {
  const kinds = [...new Set(l.passages.map((p) => p.claim).filter((k): k is string => !!k))];
  const said = kinds.map((k) => CLAIM_WORDS[k] ?? `a status word («${k}»)`);
  const what = said.length ? said.slice(0, -1).join(", ") + (said.length > 1 ? " and " : "") + said[said.length - 1] : "a claim";
  return `Names ${what} next to a link to this page` + (typeof l.lastChangeMs === "number" ? ` · last changed ${staleDayMonth(l.lastChangeMs)}` : "");
}

const CHANGE_NOTES: Record<string, string> = {
  "uncommitted edits": "Uncommitted edits: there is no diff until they are committed.",
  "new page": "A new page: all of its text is new in the window.",
  "diff unavailable": "The net diff is unavailable.",
};

/** Commits the box lists before folding the rest under «+N more commits». */
export const CHANGE_COMMITS_SHOWN = 3;
/** The net diff opens by default only when it is this small: at most 4 lines
 *  and 480 characters in all, none beyond the server's cap. 480 characters
 *  wrap to about 12 rows in a 300 px pane, so the recommendation stays on the
 *  first screen; a larger diff is one summary line until the reader opens it. */
export const CHANGE_DIFF_OPEN_LINES = 4;
export const CHANGE_DIFF_OPEN_CHARS = 480;

/** The «What changed on this page» box (D37), kept compact so the
 *  recommendation below it is on the first screen: the first
 *  {@link CHANGE_COMMITS_SHOWN} commits in the window and the rest folded, then
 *  the net −/+ lines folded under «Net change: −R / +A lines», open by default
 *  only when small; or a one-line note. Both folds keep the reader's state. */
export function staleChangeHtml(change: StaleChangeView | undefined, opts: StaleBodyOpts = {}): string {
  if (!change) return "";
  let html = `<div class="wiki-stale-change" data-stale-change><div class="wiki-stale-k">What changed on this page (last 14 days)</div>`;
  if (change.commitsUnavailable) html += `<div class="wiki-stale-note">The commits could not be read.</div>`;
  else if (!change.commits.length) html += `<div class="wiki-stale-note">No commit in the window.</div>`;
  const commit = (c: { ms: number; subject: string }) =>
    `<div class="wiki-stale-commit" data-stale-commit><span class="wiki-stale-cdate">${esc(staleDayMonth(c.ms))}</span> <code>${esc(c.subject)}</code></div>`;
  html += change.commits.slice(0, CHANGE_COMMITS_SHOWN).map(commit).join("");
  const folded = change.commits.slice(CHANGE_COMMITS_SHOWN);
  const more = folded.length + (change.moreCommits ?? 0);
  if (folded.length) {
    html +=
      `<details class="wiki-stale-more" data-stale-more-commits${openAttr(opts, "change:commits", false)}><summary>+${more} more ${more === 1 ? "commit" : "commits"}</summary>` +
      folded.map(commit).join("") +
      (change.moreCommits ? `<div class="wiki-stale-note">+${change.moreCommits} not listed</div>` : "") +
      `</details>`;
  } else if (more) html += `<div class="wiki-stale-note">+${more} more ${more === 1 ? "commit" : "commits"}</div>`;
  const d = change.diff;
  if (d && (d.removed.length || d.added.length)) {
    const shown = d.removed.length + d.added.length;
    const chars = [...d.removed, ...d.added].reduce((n, l) => n + l.length, 0);
    const small = !d.more && shown <= CHANGE_DIFF_OPEN_LINES && chars <= CHANGE_DIFF_OPEN_CHARS;
    const label = d.more
      ? `Net change: ${shown + d.more} lines (−${d.removed.length} / +${d.added.length} shown)`
      : `Net change: −${d.removed.length} / +${d.added.length} ${shown === 1 ? "line" : "lines"}`;
    html +=
      `<details class="wiki-stale-net" data-stale-net${openAttr(opts, "change:diff", small)}><summary>${esc(label)}</summary>` +
      `<div class="wiki-stale-diff" data-stale-diff>` +
      d.removed.map((l) => `<div class="del">− ${esc(l)}</div>`).join("") +
      d.added.map((l) => `<div class="ins">+ ${esc(l)}</div>`).join("") +
      `</div>` +
      (d.more ? `<div class="wiki-stale-note">+${d.more} more changed ${d.more === 1 ? "line" : "lines"}</div>` : "") +
      `</details>`;
  } else {
    const note = d ? "No line changed outside the metadata." : (CHANGE_NOTES[change.note ?? ""] ?? "The net diff is unavailable.");
    html += `<div class="wiki-stale-net"><div class="wiki-stale-k">Net change in the text</div><div class="wiki-stale-note"${d ? "" : " data-stale-change-note"}>${esc(note)}</div></div>`;
  }
  return html + `</div>`;
}

/** The one recommendation's state (D37): it follows the open counts. A
 *  confirmed stale status line is open work too (`fix`). `unsure` pages count
 *  as unchecked (D35), but Check never asks again about a cached verdict, so
 *  when every unchecked page is `unsure` the state is `read`: the reader's turn. */
export type StaleRecState = "unknown" | "fix" | "check" | "read" | "done";
export function staleRecState(c: StalePageCounts, unsure = 0): StaleRecState {
  if (openUnknown(c)) return "unknown";
  if (c.staleLines || c.outOfDate) return "fix";
  if (c.unchecked > unsure) return "check";
  if (c.unchecked) return "read";
  return "done";
}

/** Check's progress line. «Checked» counts the pages with an answer (agree or
 *  out of date), the meter's rule: an `unsure` verdict is named apart, never
 *  counted as checked. */
export function staleCheckProgress(p: { checked: number; unsure: number; total: number; failed?: number }): string {
  return `${p.checked - p.unsure} of ${p.total} checked` + (p.unsure ? ` · ${p.unsure} unsure` : "") + (p.failed ? ` · ${p.failed} failed` : "");
}

/** Check's running count, kept by the controller as the stream arrives.
 *  `outside` is the `fixed` pages in Changed since: Check never streams them,
 *  but the meter counts them as agreeing, so the line does too. */
export interface StaleCheckTally { checked: number; unsure: number; total: number; failed: number; outside: number }
export function staleCheckTally(r: StaleReportView | null): StaleCheckTally {
  const outside = (r?.buckets?.linking ?? []).filter((l) => l.bucket !== "toCheck" && l.verdict?.verdict === "fixed").length;
  return { checked: 0, unsure: 0, total: 0, failed: 0, outside };
}
/** Fold one Check stream frame into the tally. */
export function tallyStaleCheckFrame(t: StaleCheckTally, event: string, d: Record<string, unknown>): void {
  if (event === "start") t.total = Number(d.toCheck) || 0;
  else if (event === "verdict") {
    t.checked++;
    if (d.verdict === "unsure") t.unsure++;
  } else if (event === "error") t.failed++;
}
export function staleCheckTallyLine(t: StaleCheckTally): string {
  return staleCheckProgress({ checked: t.checked + t.outside, unsure: t.unsure, total: t.total + t.outside, failed: t.failed });
}

const READONLY_NOTE = "This wiki is read-only on this instance, so Check, Still true, Not a status, Apply and Send to Gardener do not run here: do them where this wiki is written.";

/** The recommendation's text for the open states (fix round 1): it names only
 *  a control the tab renders for that item, and none on a read-only wiki. */
function recText(state: StaleRecState, c: StalePageCounts, r: StaleReportView, x: { unsure: number; outRows: StaleLinkingView[]; total: number; day: string }): string {
  const ro = r.readonly === "root" || r.readonly === "instance";
  const unread = c.unchecked - x.unsure;
  const page = r.page?.relPath ?? "";
  if (state === "unknown") return `<b>Verdicts are unavailable.</b> Which linking pages agree with the change is unknown until they can be read.`;
  if (state === "done") {
    return (
      `<b>Done.</b> ${x.total === 1 ? "The linking page agrees" : `All ${x.total} linking pages agree`} with the change${x.day ? ` on ${x.day}` : ""}. ` +
      `This compares the links with this change only: it says nothing about whether the rest of this page is right.`
    );
  }
  const unsureWords = (n: number) => `read ${n === 1 ? "it" : "each"} against the change above and mark it Still true or Not a status`;
  if (state === "read") {
    const lead = `<b>Read ${x.unsure === 1 ? "the passage" : `the ${x.unsure} passages`}.</b> Check read ${x.unsure === 1 ? "it" : "them"} and could not tell: `;
    return lead + (ro ? `read ${x.unsure === 1 ? "it" : "each"} against the change above. ${READONLY_NOTE}` : `${unsureWords(x.unsure)}.`);
  }
  if (state === "check") {
    const also = x.unsure ? ` Check read ${x.unsure} and could not tell: ${unsureWords(x.unsure)}.` : "";
    if (ro) return `<b>Read the passages.</b> Read each passage below against the change above. ${READONLY_NOTE}`;
    // At most CHECK_MAX_CALLS a run: past it the recommendation names the cap (fix round 2 batch 3).
    const capped = unread > CHECK_MAX_CALLS;
    const which = capped
      ? `${CHECK_MAX_CALLS} of the ${unread}${x.unsure ? " it has not read" : ""}`
      : x.unsure ? `the ${plural(unread, "page")} it has not read` : unread === 1 ? "it" : `all ${unread}`;
    const cap = capped ? ` (at most ${CHECK_MAX_CALLS} a run)` : "";
    return `<b>Run Check.</b> Read each passage below against the change above, or let Check read ${which} with the same evidence${cap}.${also}`;
  }
  // fix: the stale status lines above and the out-of-date pages below.
  const hits = confirmedHits(r);
  const what = [c.staleLines ? plural(c.staleLines, "stale status line") : "", c.outOfDate ? plural(c.outOfDate, "page") : ""].filter(Boolean).join(" and ");
  const one = c.staleLines + c.outOfDate === 1;
  // A status line disagrees with the page it names; a linking page with this change.
  const linesSay = c.staleLines === 1 ? "the status line no longer matches the status of the page it names" : `the ${c.staleLines} status lines no longer match the status of the pages they name`;
  const pagesSay = c.outOfDate === 1 ? "the linking page no longer agrees with this change" : `the ${c.outOfDate} linking pages no longer agree with this change`;
  const agrees =
    c.staleLines && c.outOfDate
      ? `T${linesSay.slice(1)}, and ${pagesSay}`
      : c.outOfDate
        ? `${one ? "It no longer agrees" : "They no longer agree"} with this change`
        : `${one ? "It no longer matches" : "They no longer match"} the status of the page ${one ? "it names" : "they name"}`;
  // The open pages besides: unread ones for Check, `unsure` ones for the reader.
  const tail = (unread ? ` ${unread} still unchecked.` : "") + (x.unsure ? ` Check read ${x.unsure} and could not tell: ${ro ? `read ${x.unsure === 1 ? "it" : "each"} against the change above` : unsureWords(x.unsure)}.` : "");
  let text = `<b>Fix ${what}.</b> `;
  if (ro) return `${text}${agrees}.${tail} ${READONLY_NOTE}`;
  else {
    // Per item: a Draft fix with Apply and Send, a fix already in review, or no draft at all.
    type Item = { name: string; k: "draft" | "review" | "hand" };
    const kind = (edit: StaleVerdictView["edit"], inReview: boolean): Item["k"] => (!edit ? "hand" : inReview ? "review" : "draft");
    const lines: Item[] = hits.map((h) => {
      const v = h.confirmation as StaleVerdictView;
      return { name: `line L${h.line}`, k: kind(v.edit, fixInReview(r, page, h.target, v.edit?.old)) };
    });
    const pages: Item[] = x.outRows.map((l) => ({ name: l.title || stem(l.relPath), k: kind(l.verdict?.edit, fixInReview(r, l.relPath, page, l.verdict?.edit?.old ?? undefined)) }));
    const count = (items: Item[], k: Item["k"]) => items.filter((i) => i.k === k).length;
    const draftAt = [
      count(lines, "draft") ? `${plural(count(lines, "draft"), "status line")} above` : "",
      count(pages, "draft") ? `${plural(count(pages, "draft"), "page")} below` : "",
    ].filter(Boolean);
    const acts: string[] = [];
    if (draftAt.length) acts.push(`open the Draft fix on ${draftAt.join(" and ")}, then Apply or Send to Gardener`);
    const hand = [...lines, ...pages].filter((i) => i.k === "hand").map((i) => esc(i.name));
    if (hand.length) acts.push(`edit ${hand.join(", ")} by hand (no draft fix)`);
    const review = count(lines, "review") + count(pages, "review");
    if (review) acts.push(`${review} already ${review === 1 ? "is" : "are"} in review in the Gardener`);
    text += `${agrees}${acts.length ? ": " + acts.join("; ") : ""}.`;
  }
  return text + tail;
}

/**
 * The tab's two parts, built once per tab: the unsaved-verdict notice and the
 * report. A repaint replaces the report only, so the `role="alert"` node stays
 * the same one and a screen reader announces a notice when its text changes,
 * never again on a repaint (R2B4).
 */
export const STALE_SHELL_HTML = `<div class="wiki-stale-error wiki-stale-notice" role="alert" data-stale-notice></div><div data-stale-content></div>`;

/** The tab's report (the notice lives in {@link STALE_SHELL_HTML}). `progress` is Check's live line while it runs. */
export function staleBodyHtml(r: StaleReportView | null, opts: StaleBodyOpts = {}): string {
  if (!r) return `<div class="wiki-conn-empty">Loading…</div>`;
  if (r.error) return `<div class="wiki-conn-empty">Stale check unavailable: ${esc(r.error)}</div>`;
  const page = r.page?.relPath ?? "";
  const counts = staleCounts(r);
  const { toCheck } = counts;
  let html =
    `<div class="wiki-stale-head" data-stale-lines="${counts.verdicts === "unavailable" ? "?" : counts.staleLines}" data-stale-tocheck="${counts.fixed === "unavailable" ? "?" : toCheck}" data-stale-open="${staleOpenToken(counts)}">` +
    esc(staleCountsText(counts)) +
    `</div>`;
  if (r.verdicts === "unavailable") html += `<div class="wiki-stale-note">Verdicts are unavailable right now, so no status line shows as confirmed.</div>`;

  const hits = confirmedHits(r);
  if (hits.length) {
    html += `<div class="wiki-conn-section"><div class="wiki-conn-title">Stale status lines (${hits.length})</div>`;
    for (const h of hits) {
      const c = h.confirmation as StaleVerdictView;
      html +=
        `<div class="wiki-stale-item" data-stale-hit="${h.line}">` +
        `<div class="wiki-stale-line"><span class="wiki-stale-ln">L${h.line}</span> ${esc(h.text)}</div>` +
        `<div class="wiki-stale-target">${pageLink(h.target, stem(h.target))} is <code>${esc(h.now)}</code></div>` +
        verdictHtml(c, opts, `fix:hit:${h.line}:${h.target}`, {
          attrs: `data-kind="status-line" data-stale-page="${esc(page)}" data-line="${h.line}" data-target="${esc(h.target)}"`,
          inReview: fixInReview(r, page, h.target, c.edit?.old),
          pending: opts.pendingFixes?.has(staleFixKey({ kind: "status-line", page, line: h.line, target: h.target })),
        }) +
        verdictButtons(`data-kind="status-line" data-stale-page="${esc(page)}" data-line="${h.line}" data-target="${esc(h.target)}"`) +
        `</div>`;
    }
    html += `</div>`;
  }

  if (!r.buckets) {
    html += `<div class="wiki-stale-note">Not changed in the last 14 days, so no linking pages to check.</div>`;
    return html;
  }
  html += staleChangeHtml(r.change, opts);
  const linking = r.buckets.linking;
  const toCheckRows = linking.filter((l) => l.bucket === "toCheck");
  // D35: a `fixed` page sits in Changed since on the report; it agrees.
  const fixedRows = linking.filter((l) => l.bucket !== "toCheck" && l.verdict?.verdict === "fixed");
  // Check answers only a page with no verdict: an `unsure` one stays cached (`stale-confirm.ts`).
  const unsure = toCheckRows.filter((l) => l.verdict?.verdict === "unsure").length;
  const state = staleRecState(counts, unsure);
  const day = typeof r.buckets.changedAtMs === "number" ? staleDayMonth(r.buckets.changedAtMs) : "";
  const total = Math.max(toCheckRows.length, toCheck) + fixedRows.length;
  if (total || opts.checking) {
    // The bar counts as the meter does: «checked» is agree (Changed since's `fixed` too) or out of date.
    const answered = (counts.settled ?? 0) + counts.outOfDate;
    const unread = Math.max(0, counts.unchecked - unsure);
    const left = opts.capLeft ?? 0;
    // The label names what one run reads: at most CHECK_MAX_CALLS pages.
    const label = unread > CHECK_MAX_CALLS ? `Check ${CHECK_MAX_CALLS} of ${unread} pages` : `Check ${plural(unread, "page")}`;
    const capNote = opts.checking
      ? `${left} page${left === 1 ? "" : "s"} will be left to check after this run.`
      : `${left} page${left === 1 ? "" : "s"} still to check. «${label}» reads ${unread > CHECK_MAX_CALLS ? `the next ${CHECK_MAX_CALLS}` : "the rest"}.`;
    const checkbar =
      `<div class="wiki-stale-checkbar"><button type="button" class="wiki-stale-btn primary" id="wikiStaleCheckBtn" data-stale-check data-stale-page="${esc(page)}"${opts.checking ? " disabled" : ""}>` +
      `${opts.checking ? "Checking…" : label}</button>` +
      `<span class="wiki-stale-progress" id="wikiStaleProgress">${esc(opts.progress ?? (answered || unsure ? staleCheckProgress({ checked: answered + unsure, unsure, total: answered + counts.unchecked }) : ""))}</span></div>` +
      (left > 0
        ? `<div class="wiki-stale-note wiki-stale-cap" data-stale-cap="${left}">Check makes at most ${CHECK_MAX_CALLS} calls a run: ${capNote}</div>`
        : "");
    // ONE recommendation, by the open counts (D37); Check's bar rides along
    // while a page has no verdict, and while Check runs. Check never asks
    // again about a cached verdict, so with none unread there is nothing for
    // it to do: a finished run's line does not bring the bar back (the meter
    // carries the same numbers).
    const rec = recText(state, counts, r, { unsure, outRows: toCheckRows.filter((l) => staleOpenState(l.verdict?.verdict) === "outOfDate"), total, day });
    const bar = unread > 0 || opts.checking ? checkbar : "";
    html += `<div class="wiki-stale-rec rec-${state}" data-stale-rec="${state}"><div>${rec}</div>${bar}</div>`;
    // The meter: agree · out of date · unchecked.
    const settled = counts.settled ?? 0;
    const pct = (n: number) => `${total ? Math.round((1000 * n) / total) / 10 : 0}%`;
    html +=
      `<div class="wiki-stale-meter" data-stale-meter="${settled}·${counts.outOfDate}·${counts.unchecked}">` +
      `<span class="wiki-stale-meter-bar"><i class="agree" style="width:${pct(settled)}"></i><i class="out" style="width:${pct(counts.outOfDate)}"></i></span>` +
      `<span>${settled} agree · ${counts.outOfDate} out of date · ${counts.unchecked} unchecked</span></div>`;
  }

  const card = (l: StaleLinkingView, settledCard: boolean) => {
    let h =
      `<div class="wiki-stale-item${settledCard ? " settled" : ""}" data-stale-linking="${esc(l.relPath)}"><div class="wiki-stale-ltitle">${pageLink(l.relPath, l.title)}</div>` +
      `<div class="wiki-stale-why">${esc(staleWhyLine(l))}</div>`;
    for (const p of l.passages.filter((x) => x.claim)) h += `<div class="wiki-stale-line"><span class="wiki-stale-ln">L${p.line}</span> ${stalePassageHtml(p)}</div>`;
    const failed = opts.rowErrors?.[l.relPath];
    if (failed) h += `<div class="wiki-stale-error" data-stale-row-error>Not checked: ${esc(failed)}</div>`;
    h += verdictHtml(l.verdict, opts, `fix:linking:${l.relPath}`, {
      attrs: `data-kind="passage" data-stale-page="${esc(page)}" data-linking="${esc(l.relPath)}"`,
      inReview: fixInReview(r, l.relPath, page, l.verdict?.edit?.old ?? undefined),
      pending: opts.pendingFixes?.has(staleFixKey({ kind: "passage", page, linking: l.relPath })),
    });
    if (l.verdict?.checkedBy !== "reader" && l.verdict?.verdict !== "fixed") h += verdictButtons(`data-kind="passage" data-stale-page="${esc(page)}" data-linking="${esc(l.relPath)}"`);
    return h + `</div>`;
  };

  html += `<div class="wiki-conn-section"><div class="wiki-conn-title">Linking pages (${linking.length})</div>`;
  // Out of date first, then unchecked; the settled ones folded under «Agree».
  const rank = (l: StaleLinkingView) => (staleOpenState(l.verdict?.verdict) === "outOfDate" ? 0 : 1);
  const openRows = toCheckRows.filter((l) => staleOpenState(l.verdict?.verdict) !== "settled").sort((a, b) => rank(a) - rank(b));
  const agreeRows = [...toCheckRows.filter((l) => staleOpenState(l.verdict?.verdict) === "settled"), ...fixedRows];
  if (openRows.length) html += `<div class="wiki-stale-open-list" data-bucket="toCheck">${openRows.map((l) => card(l, false)).join("")}</div>`;
  if (agreeRows.length) {
    html += `<details class="wiki-stale-bucket" data-bucket="agree"${openAttr(opts, "bucket:agree", false)}><summary>Agree (${agreeRows.length})</summary>${agreeRows.map((l) => card(l, true)).join("")}</details>`;
  }
  const byBucket = new Map<string, StaleLinkingView[]>();
  for (const l of linking) {
    if (l.bucket === "toCheck" || fixedRows.includes(l)) continue;
    byBucket.set(l.bucket, [...(byBucket.get(l.bucket) ?? []), l]);
  }
  for (const b of BUCKET_ORDER) {
    const rows = byBucket.get(b) ?? [];
    if (!rows.length) continue;
    html += `<details class="wiki-stale-bucket" data-bucket="${b}"${openAttr(opts, `bucket:${b}`, false)}><summary>${BUCKET_LABEL[b]} (${rows.length})</summary>`;
    for (const l of rows) html += `<div class="wiki-stale-item" data-stale-linking="${esc(l.relPath)}"><div class="wiki-stale-ltitle">${pageLink(l.relPath, l.title)}</div></div>`;
    html += `</details>`;
  }
  return html + `</div>`;
}

/** The tab's CSS, injected by `wiki-page.ts`. */
export function wikiStaleTabStyles(): string {
  return `
    .wiki-stale-count { margin-left: 5px; padding: 0 5px; border-radius: 8px; font-size: 10px; white-space: nowrap; background: color-mix(in srgb, var(--status-warning) 22%, transparent); color: var(--text-primary); }
    .wiki-stale-count:empty { display: none; }
    .wiki-stale-count.unchecked-only { background: color-mix(in srgb, var(--text-dim) 18%, transparent); }
    .wiki-stale-head { font-size: 12.5px; font-weight: 600; color: var(--text-secondary); padding: 4px 4px 10px; }
    .wiki-stale-error { font-size: 12px; color: var(--status-error); padding: 3px 4px; line-height: 1.45; overflow-wrap: anywhere; }
    .wiki-stale-note { font-size: 12px; color: var(--text-dim); padding: 4px; line-height: 1.5; }
    .wiki-stale-notice:empty { padding: 0; }
    .wiki-stale-notice[data-tone="ok"] { color: var(--status-success); }
    .wiki-stale-notice[data-tone="warn"] { color: var(--status-warning); }
    .wiki-stale-cap { color: var(--text-secondary); }
    .wiki-stale-item { padding: 7px 8px; margin: 4px 0; border-radius: 6px; background: var(--bg-surface); border: 1px solid var(--border-primary); }
    .wiki-stale-line { font-size: 12px; color: var(--text-secondary); line-height: 1.45; margin: 2px 0; overflow-wrap: anywhere; }
    .wiki-stale-ln { font-size: 10.5px; color: var(--text-faint); font-variant-numeric: tabular-nums; }
    .wiki-stale-target, .wiki-stale-ltitle { font-size: 12px; color: var(--text-muted); margin: 2px 0; }
    .wiki-stale-link { color: var(--accent-light); cursor: pointer; }
    .wiki-stale-link:hover { text-decoration: underline; }
    .wiki-stale-verdict { font-size: 12px; margin: 4px 0; line-height: 1.45; color: var(--text-secondary); }
    .wiki-stale-vlabel { font-weight: 600; margin-right: 4px; }
    .wiki-stale-verdict.v-stale .wiki-stale-vlabel { color: var(--status-warning); }
    .wiki-stale-verdict.v-true .wiki-stale-vlabel, .wiki-stale-verdict.v-not-status .wiki-stale-vlabel { color: var(--status-success); }
    .wiki-stale-by { font-size: 10.5px; color: var(--text-faint); margin-right: 4px; }
    .wiki-stale-fix { font-size: 12px; margin: 4px 0; }
    .wiki-stale-fix summary { cursor: pointer; color: var(--accent-light); }
    .wiki-stale-fix-row { margin: 4px 0; overflow-wrap: anywhere; color: var(--text-secondary); }
    .wiki-stale-fix-k { display: block; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-faint); }
    .wiki-stale-fix del { color: var(--status-error); }
    .wiki-stale-fix ins { color: var(--status-success); text-decoration: none; }
    .wiki-stale-fix-note { font-size: 11px; color: var(--text-faint); }
    .wiki-stale-fix-actions { display: inline-flex; gap: 6px; margin-left: 8px; vertical-align: middle; }
    .wiki-stale-actions { display: flex; gap: 6px; margin-top: 5px; }
    .wiki-stale-btn { font: inherit; font-size: 11.5px; padding: 3px 8px; border-radius: 5px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-secondary); cursor: pointer; }
    .wiki-stale-btn:hover { border-color: var(--accent); color: var(--text-primary); }
    .wiki-stale-btn.primary { border-color: var(--accent); color: var(--accent-light); }
    .wiki-stale-btn[disabled] { opacity: 0.6; cursor: progress; }
    .wiki-stale-checkbar { display: flex; align-items: center; gap: 8px; margin: 4px 0 8px; }
    .wiki-stale-progress { font-size: 11.5px; color: var(--text-dim); }
    .wiki-stale-change { font-size: 12px; color: var(--text-secondary); padding: 8px 10px; margin: 4px 0 8px; border-radius: 7px; background: var(--bg-surface); border: 1px solid var(--border-primary); overflow-wrap: anywhere; }
    .wiki-stale-k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--text-soft); margin-bottom: 3px; }
    .wiki-stale-commit { line-height: 1.5; }
    .wiki-stale-commit code { font-size: 11.5px; }
    .wiki-stale-cdate { color: var(--text-soft); font-variant-numeric: tabular-nums; }
    .wiki-stale-more > summary { cursor: pointer; font-size: 11.5px; color: var(--text-soft); }
    .wiki-stale-net { margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--border-primary); }
    .wiki-stale-net > summary { cursor: pointer; font-size: 11.5px; font-weight: 600; color: var(--text-soft); }
    .wiki-stale-net[open] > summary { margin-bottom: 3px; }
    /* --text-dim is under 4.5:1 on the box's --bg-surface in every theme; --text-soft is not. */
    .wiki-stale-change .wiki-stale-note { color: var(--text-soft); }
    .wiki-stale-diff { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; line-height: 1.45; }
    .wiki-stale-diff .del { color: var(--tone-err); }
    .wiki-stale-diff .ins { color: var(--tone-good); }
    .wiki-stale-rec { font-size: 12px; color: var(--text-secondary); padding: 8px 10px; margin: 0 0 8px; border-radius: 7px; line-height: 1.5; border: 1px solid color-mix(in srgb, var(--status-warning) 45%, transparent); background: color-mix(in srgb, var(--status-warning) 8%, transparent); }
    .wiki-stale-rec b { color: var(--text-primary); }
    .wiki-stale-rec.rec-done { border-color: var(--border-primary); background: transparent; color: var(--text-dim); }
    .wiki-stale-rec .wiki-stale-checkbar { margin: 6px 0 0; }
    .wiki-stale-meter { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 11.5px; color: var(--text-dim); }
    .wiki-stale-meter-bar { flex: 1; height: 5px; border-radius: 3px; background: var(--border-primary); overflow: hidden; display: flex; }
    .wiki-stale-meter-bar i { display: block; height: 100%; }
    .wiki-stale-meter-bar i.agree { background: var(--status-success); }
    .wiki-stale-meter-bar i.out { background: var(--status-warning); }
    .wiki-stale-item.settled { opacity: 0.7; }
    .wiki-stale-why { font-size: 11px; color: var(--text-soft); margin: 1px 0 3px; }
    .wiki-stale-wl { color: var(--accent-light); }
    .wiki-stale-self { color: var(--text-primary); background: color-mix(in srgb, var(--accent) 25%, transparent); border-radius: 3px; padding: 0 2px; }
    .wiki-stale-date { color: var(--tone-warn); font-weight: 600; }
    .wiki-stale-code { font-family: var(--font-mono, monospace); font-size: 0.92em; }
    .wiki-stale-bucket { margin: 6px 0; }
    .wiki-stale-bucket > summary { font-size: 12px; font-weight: 600; color: var(--text-muted); cursor: pointer; padding: 3px 0; }
  `;
}
