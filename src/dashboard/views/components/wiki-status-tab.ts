/**
 * The Your work card's Status tab (mimir plan `muninn-wiki-status-loop`, PR 3).
 * Pure and DOM-free: `wiki-start-cards.ts` fetches `GET /api/wiki/status`, keeps
 * the row state and sends the writes. One row per open plan: its title (Open the
 * page), its verdicts as chips whose reasons open on demand, its PRs and Jira
 * keys, and five actions: Open the page, Ask (Discuss on the page, PR 5), Still
 * right, Set status, Copy Jira comment.
 */

import type { StatusListBody, StatusRow } from "../../../wiki/status-sweep/status-row.ts";
import { OPEN_PLAN_STATUSES } from "../../../wiki/status-sweep/open-statuses.ts";
import { nothingBehind } from "../../../wiki/status-sweep/nothing-behind.ts";
import { escHtml as esc } from "./escape.ts";
import { STATUS_ASK_PARAM, STATUS_ASK_VALUE } from "../../../wiki/discuss-bounds.ts";

/** What a write or a copy on one row is doing, held by the DOM half. */
export type StatusRowRun = { phase: "posting" } | { phase: "message"; text: string; tone: "info" | "warn" };

export interface StatusView {
  runs: Partial<Record<string, StatusRowRun>>;
  /** Rows whose reasons are open. */
  open: ReadonlySet<string>;
  /** Write controls render disabled (a read-only instance or wiki). */
  readonly: boolean;
  /** Ask is left out: Discuss is refused on this wiki (`wikiDiscussRefused`). A read-only
   *  instance still has Discuss, so Ask stays there though the writes are disabled. */
  askOff: boolean;
  /** A read of the list is in flight: the rows' hashes may be about to change, so writes wait. */
  reading?: boolean;
  /** Rows whose last write got no answer within the bound: it may have been written, so writes wait for a fresh read. */
  unsure?: ReadonlySet<string>;
  /** Plans that left the list after a write with no answer, relPath to title. */
  left?: ReadonlyMap<string, string>;
}

/** The longest a list read or a write waits before it counts as unanswered (the Sync tab's read bound). */
export const STATUS_REQUEST_TIMEOUT_MS = 30_000;

/** The statuses the Status list shows and the write route takes: the server's own set. */
export { OPEN_PLAN_STATUSES };

/** Can Still right or Set status be sent from this row? One rule for the markup and the controller's guard:
 *  an open plan with a hash, no write in flight or of unknown outcome, a writable instance, and a good read in hand. */
export function statusRowWritable(r: Pick<StatusRow, "relPath" | "planStatus" | "fileHash">, view: StatusView, failed: boolean): boolean {
  const stale = failed && !view.reading;
  return (
    !!r.fileHash &&
    r.planStatus !== null &&
    OPEN_PLAN_STATUSES.has(r.planStatus) &&
    view.runs[r.relPath]?.phase !== "posting" &&
    !view.unsure?.has(r.relPath) &&
    !view.readonly &&
    !view.reading &&
    !stale
  );
}

/** The statuses Set status offers, the plan lifecycle's. */
export const SET_STATUS_CHOICES = ["proposed", "ready", "in-flight", "blocked", "shipped", "superseded", "abandoned"] as const;

/** The page's link with `&ask=status` (before any `#`): the reader opens Discuss there about the row. */
export function statusAskHref(pageHref: string): string {
  const at = pageHref.indexOf("#");
  const [base, hash] = at === -1 ? [pageHref, ""] : [pageHref.slice(0, at), pageHref.slice(at)];
  return `${base}${base.includes("?") ? "&" : "?"}${STATUS_ASK_PARAM}=${STATUS_ASK_VALUE}${hash}`;
}

const hhmm = (sweptAt: string | null) => (sweptAt && /\d{2}:\d{2}$/.test(sweptAt) ? sweptAt.slice(-5) : null);
const dm = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "?");
const shortId = (id: string) => id.replace(/^[^#]*\//, "");

function prHtml(p: StatusRow["prs"][number]): string {
  const state = p.state === "MERGED" ? `merged ${dm(p.mergedDay)}${p.inProd === true ? ` · ${p.release ?? "released"}` : p.inProd === false ? " · no release" : ""}` : p.state.toLowerCase();
  const label = `${esc(shortId(p.id))} <span class="wiki-st-dim">${esc(state)}</span>`;
  return p.url && /^https:\/\//.test(p.url) ? `<a class="wiki-st-fact" href="${esc(p.url)}" target="_blank" rel="noopener">${label}</a>` : `<span class="wiki-st-fact">${label}</span>`;
}

function chipsHtml(r: StatusRow, open: boolean, sweptAt: string | null): string {
  if (!r.swept) return `<span class="wiki-st-chip none">not swept yet</span>`;
  const chips = r.verdicts.map((v) => `<span class="wiki-st-chip v-${esc(v.id)}">${esc(v.label)}</span>`);
  if (r.unknown.length) chips.push(`<span class="wiki-st-chip unknown">unknown: ${esc(r.unknown.map((v) => v.label).join(", "))}</span>`);
  const lost = (ids: readonly string[], label: string, title: string) => {
    if (!ids.length) return;
    const more = ids.length > 3 ? ` +${ids.length - 3} more` : "";
    chips.push(`<span class="wiki-st-chip unknown" title="${title}">${label}: ${esc(ids.slice(0, 3).map(shortId).join(", "))}${more}</span>`);
  };
  lost(r.notChecked, "not checked", "GitHub did not answer when the sweep looked these up");
  lost(r.releaseUnknown, "release not known", "The sweep read these PRs, but looking up their release failed");
  if (r.pageChanged) chips.push(`<span class="wiki-st-chip none">page changed since the sweep${hhmm(sweptAt) ? ` at ${esc(hhmm(sweptAt)!)}` : ""}</span>`);
  else if (r.noteChanged) chips.push(`<span class="wiki-st-chip none">status note changed since the sweep</span>`);
  if (nothingBehind(r)) chips.push(`<span class="wiki-st-chip none">nothing behind</span>`);
  const reasons = [...r.verdicts, ...r.unknown];
  if (!reasons.length) return chips.join("");
  return (
    chips.join("") +
    `<button type="button" class="wiki-st-why" data-st-why="${esc(r.relPath)}" aria-expanded="${open}">${open ? "Hide why" : "Why"}</button>`
  );
}

function rowHtml(r: StatusRow, view: StatusView, sweptAt: string | null, hrefFor: (rel: string) => string, failed: boolean): string {
  const rel = esc(r.relPath);
  const open = view.open.has(r.relPath);
  const run = view.runs[r.relPath];
  const dis = statusRowWritable(r, view, failed) ? "" : " disabled";
  const href = esc(hrefFor(r.relPath));
  const reasons = open
    ? `<ul class="wiki-st-reasons">${[...r.verdicts, ...r.unknown].map((v) => `<li><b>${esc(v.label)}</b> ${esc(v.reason)}</li>`).join("")}</ul>`
    : "";
  const facts = [...r.prs.map(prHtml), ...r.jira.map((j) => `<span class="wiki-st-fact${j.own ? "" : " fb"}">${esc(j.key)} <span class="wiki-st-dim">${esc(j.status)} ${esc(dm(j.changedDay))}</span></span>`)];
  const options = SET_STATUS_CHOICES.map((s) => `<option value="${s}"${s === r.planStatus ? " disabled" : ""}>${s}</option>`).join("");
  const msg = run?.phase === "message" ? `<div class="wiki-st-msg${run.tone === "warn" ? " warn" : ""}" role="status">${esc(run.text)}</div>` : run?.phase === "posting" ? '<div class="wiki-st-msg" role="status">Saving…</div>' : "";
  return (
    `<li class="wiki-st-row" data-st-row="${rel}">` +
    `<div class="wiki-st-head"><a class="wiki-st-title" href="${href}">${esc(r.title)}</a>` +
    `<span class="wiki-st-dim">${esc(r.planStatus ?? "?")} · ${esc(r.statusDate ?? "no status_date")}</span></div>` +
    `<div class="wiki-st-chips">${chipsHtml(r, open, sweptAt)}</div>` +
    reasons +
    (facts.length ? `<div class="wiki-st-facts">${facts.join("")}</div>` : "") +
    `<div class="wiki-st-acts"><a class="wiki-st-act" href="${href}">Open the page</a>` +
    // Where the plan page's Discuss is refused (a read-only wiki), Ask has nothing to open.
    (view.askOff ? "" : `<a class="wiki-st-act" href="${esc(statusAskHref(hrefFor(r.relPath)))}" data-st-ask="${rel}" title="Discuss this plan's status with the wiki agent, on its page">Ask</a>`) +
    `<button type="button" class="wiki-st-act" data-st-still="${rel}"${dis}>Still right</button>` +
    `<select class="wiki-st-act" data-st-set="${rel}" aria-label="Set status"${dis}><option value="" selected>Set status…</option>${options}</select>` +
    (r.jiraComment ? `<button type="button" class="wiki-st-act" data-st-copy="${rel}">Copy Jira comment</button>` : "") +
    `</div>${msg}</li>`
  );
}

/** The newest finished sweep failed: said beside «swept <date>», which is an older one's. */
function failedSweepHtml(body: StatusListBody): string {
  const f = body.lastFailure;
  if (!f) return "";
  const what = f.slept ? `did not finish: the machine slept through it` : `failed: ${f.error}${/[.!?]$/.test(f.error) ? "" : "."}`;
  const text = `The sweep of ${f.startedAt} ${what}${f.slept ? "." : ""}${body.sweptAt ? " The rows below are from the last good sweep." : ""}`;
  return `<div class="wiki-st-stale" role="status">${esc(text)}</div>`;
}

/** The Status tab's panel. */
export function statusTabHtml(body: StatusListBody | null, view: StatusView, failed: boolean, hrefFor: (rel: string) => string): string {
  const head = `<div class="wiki-wn-head"><span class="wiki-wn-title">Status</span>${body?.sweptAt ? `<span class="wiki-wm-age">swept ${esc(body.sweptAt)}</span>` : ""}<button type="button" class="wiki-wn-refresh" id="wikiStatusReload" title="Read the pages again">↻</button></div>`;
  // A read in flight is the answer to come: a retry shows it, not the last failure.
  const stale = failed && !view.reading;
  if (!body) return head + `<div class="wiki-wm-empty">${stale ? "Couldn’t read the plans’ status." : "Reading the plans’ status…"}</div>`;
  // A failed re-read leaves rows the server may no longer match: writes wait for a good read.
  const notice = stale ? '<div class="wiki-st-stale" role="status">Couldn’t read the plans’ status again: the rows below are from the last read. ↻ reads them again.</div>' : "";
  const left = [...(view.left ?? [])].map(([rel, title]) => `<div class="wiki-st-stale" role="status">The reply was lost, and <a href="${esc(hrefFor(rel))}">${esc(title)}</a> has left this list: its page shows the status it has now.</div>`).join("");
  const top = head + notice + left + failedSweepHtml(body);
  if (!body.rows.length) return top + '<div class="wiki-wm-empty">No open plan on this wiki.</div>';
  const intro = `<p class="wiki-src-intro">Every open plan against the last status sweep${body.jiraOn ? ", GitHub and the Jira snapshot" : " and GitHub"}. You make every change: Still right sets today's status_date, Set status the plan_status.</p>`;
  return top + intro + `<ul class="wiki-st-list">${body.rows.map((r) => rowHtml(r, view, body.sweptAt, hrefFor, failed)).join("")}</ul>`;
}

/** The words for muninn's own answer to a write; a lost reply never reaches it (`readWriteReply`). */
export function statusWriteText(status: number, body: Record<string, unknown>): { text: string; tone: "info" | "warn" } {
  const err = typeof body.error === "string" ? body.error : "";
  if (status === 200) {
    if (typeof body.warning === "string") return { text: body.warning, tone: "warn" };
    if (body.written === false) return { text: "Nothing to change: the page already says so.", tone: "info" };
    return { text: `Saved${body.committed === true ? " and committed" : ""}.`, tone: "info" };
  }
  if (status === 409) return { text: body.stale === true ? "The page changed since this row was drawn: reload (↻) and try again." : err || "Another write holds the page: try again.", tone: "warn" };
  if (status === 403) return { text: body.readonly === true ? `Read-only here: ${err}` : err || "Refused here.", tone: "warn" };
  return { text: `Not saved: ${err}.`, tone: "warn" };
}
