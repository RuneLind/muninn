/**
 * The shelf on /wiki/gardener: the pages added with no click (`ShelfState` has
 * the states). Pure HTML; the clicks and requests are in
 * `wiki-gardener-shelf-controller.ts`.
 */
import type { ShelfPage, ShelfState } from "../../../gardener/shelf.ts";
import { uncommittedNote, type CommitFields } from "../../../wiki/core/write-answer.ts";
import { escHtml as esc } from "./escape.ts";
import { isHttpUrl } from "./wiki-gardener-sources.ts";

/** Where one row is in the undo. A row with none shows its plain button. */
export type UndoStep =
  | { step: "checking" | "removing" }
  /** `pages`, and with `index` the index, lose a link; drafts for the `waiting` ones no longer fit. */
  | { step: "confirm"; pages: string[]; index: boolean; waiting: string[]; begun: boolean; exists: boolean }
  | { step: "refused"; text: string }
  | { step: "undone"; text: string; warn: boolean };

export interface ShelfView {
  on: boolean;
  pages: ShelfPage[];
  /** The wiki the page links open in. */
  wiki: string;
  now: number;
  showAll: boolean;
  steps: ReadonlyMap<string, UndoStep>;
  factcheckUnavailable: boolean;
}

/** Rows shown before «Show all». */
export const SHELF_CAP = 8;

const DAY_MS = 24 * 60 * 60 * 1000;
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
/** `a`, `a and b`, `a, b and 3 more`. */
function names(all: string[]): string {
  if (all.length <= 2) return all.join(" and ");
  return all.length === 3 ? `${all[0]}, ${all[1]} and ${all[2]}` : `${all[0]}, ${all[1]} and ${all.length - 2} more`;
}

export function ageText(at: number, now: number): string {
  const days = Math.floor((now - at) / DAY_MS);
  return days < 1 ? "in the last 24 hours" : count(days, "day") + " ago";
}

/** What a state says, and whether undo is offered. `added` says nothing. */
export function stateNote(state: ShelfState, on: boolean): { text: string; undo: boolean } {
  switch (state) {
    case "added":
      return { text: "", undo: true };
    case "changed":
      return { text: "Changed since it was added, so it can only be removed by hand.", undo: false };
    case "gone":
      return { text: "The page is no longer here. Someone moved or removed it.", undo: false };
    case "unreadable":
      return { text: "The page could not be read.", undo: false };
    case "adding":
      return { text: "Being added now.", undo: false };
    case "half-done":
      return {
        text: "Muninn stopped before it had finished adding this page. " + (on ? "The next capture finishes it." : "It is finished at the next capture after adding without a review is turned on again."),
        undo: false,
      };
    case "undo-open":
      return { text: "An undo of this page has begun and is not finished.", undo: true };
  }
}

/** Everything a row says that asks for a look. */
export function rowNotes(p: ShelfPage, on: boolean): string[] {
  const notes: string[] = [];
  if (p.factcheck) {
    const found = [p.factcheck.bad ? count(p.factcheck.bad, "wrong claim") : "", p.factcheck.warn ? count(p.factcheck.warn, "doubtful claim") : ""];
    notes.push(`A fact-check after the page was drafted found ${found.filter(Boolean).join(" and ")}.`);
  }
  const { text, undo } = stateNote(p.state, on);
  if (text) notes.push(text + (p.undoBegun && !undo ? " An undo had begun, so some links to it may be gone." : ""));
  if (p.uncommitted === null) notes.push("Git did not say whether the page is committed.");
  if (p.uncommitted) notes.push("The page is not committed to the wiki's history yet.");
  return notes;
}

/** Newest first, the rows with a note before the rest. `adding` is no reason to look. */
export function shelfOrder(pages: ShelfPage[], on: boolean): ShelfPage[] {
  const look = (p: ShelfPage) => p.state !== "adding" && rowNotes(p, on).length > 0;
  return [...pages.filter(look), ...pages.filter((p) => !look(p))];
}

const pageHref = (wiki: string, relPath: string) => `/wiki?wiki=${encodeURIComponent(wiki)}&relPath=${encodeURIComponent(relPath)}`;

function linkedHtml(p: ShelfPage): string {
  if (!p.linkedFrom) return "";
  if (p.linkedFrom.length === 0) return "no page links to it";
  return `<span title="${esc(p.linkedFrom.map((l) => l.relPath).join("\n"))}">linked from ${esc(names(p.linkedFrom.map((l) => l.title)))}</span>`;
}

function confirmHtml(s: Extract<UndoStep, { step: "confirm" }>): string {
  let what = s.begun ? "Finish the undo: the page is removed" : "Remove the page from the wiki";
  const places = [s.pages.length ? count(s.pages.length, "page") : "", s.index ? "the index" : ""].filter(Boolean).join(" and ");
  what += places ? `, and the links to it in ${places}${s.pages.length ? ":" : "."}` : ". No other page links to it.";
  if (!s.exists) what = "Finish the undo. The page and the links to it are already gone.";
  let html = `<div class="shelf-confirm" role="group" tabindex="-1" aria-label="Confirm undo"><p>${what}</p>`;
  if (s.pages.length) html += `<ul>${s.pages.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`;
  if (s.waiting.length) {
    html += `<p>Waiting drafts will no longer fit and have to be made again: ${esc(s.waiting.join(", "))}.</p>`;
  }
  return html + '<button class="gard-btn shelf-remove" data-shelf="remove">' + (s.exists ? "Remove" : "Finish undo") + '</button> <button class="gard-btn gard-reject" data-shelf="cancel">' + (s.exists ? "Keep the page" : "Not now") + "</button></div>";
}

function rowHtml(p: ShelfPage, v: ShelfView): string {
  const s = v.steps.get(p.id);
  const undone = s?.step === "undone";
  const title = undone || !(s?.step === "confirm" ? s.exists : p.exists) ? `<span class="shelf-title">${esc(p.title)}</span>` : `<a class="shelf-title" href="${esc(pageHref(v.wiki, p.relPath))}">${esc(p.title)}</a>`;
  let html = `<li class="shelf-row${undone ? " undone" : ""}" data-id="${esc(p.id)}" data-state="${p.state}" tabindex="-1"><div class="shelf-line">${title}`;
  if (!undone && stateNote(p.state, v.on).undo && s?.step !== "confirm") {
    const busy = s?.step === "checking" || s?.step === "removing";
    const label = s?.step === "checking" ? "Checking…" : s?.step === "removing" ? "Removing…" : p.state === "undo-open" ? "Finish undo" : "Undo";
    html += `<button class="gard-btn shelf-undo" data-shelf="undo" aria-label="${esc(`${label}: ${p.title}`)}"${busy ? ' aria-disabled="true"' : ""}>${label}</button>`;
  }
  html += "</div>";
  if (undone) return html + `<div class="shelf-note${s.warn ? " warn" : ""}">${esc(s.text)}</div></li>`;

  const meta = [`added ${ageText(p.addedAt, v.now)}`, linkedHtml(p)];
  if (p.source) meta.push(isHttpUrl(p.source.url) ? `<a href="${esc(p.source.url)}" target="_blank" rel="noopener">${esc(p.source.collection)}</a>` : esc(p.source.collection));
  html += `<div class="shelf-meta">${meta.filter(Boolean).join(" · ")}</div>`;
  // The list can have been read while this very undo ran.
  const notes = rowNotes(s?.step === "removing" && p.state === "undo-open" ? { ...p, state: "added" } : p, v.on);
  for (const note of notes) html += `<div class="shelf-note${p.state === "adding" ? "" : " warn"}">${esc(note)}</div>`;
  if (s?.step === "confirm") html += confirmHtml(s);
  if (s?.step === "refused") html += `<div class="shelf-note warn">${esc(s.text)}</div>`;
  return html + "</li>";
}

/** The whole shelf. Empty when adding is off and no page is on it. */
export function shelfHtml(v: ShelfView): string {
  if (!v.on && v.pages.length === 0) return "";
  const undone = v.pages.filter((p) => v.steps.get(p.id)?.step === "undone").length;
  let html = `<div class="shelf-head"><h2>Added without a review</h2><span class="shelf-count">${count(v.pages.length - undone, "page")}</span></div>`;
  if (v.pages.length === 0) return html + '<div class="shelf-sub">New source pages go straight into the wiki and stand here for 7 days. There are none now.</div>';
  html += '<div class="shelf-sub">These source pages went straight into the wiki. Undo takes a page out again, with the links to it, for 7 days.</div>';
  if (v.factcheckUnavailable) html += '<div class="shelf-note warn">The fact-checks could not be read, so a later finding is not shown here.</div>';
  const ordered = shelfOrder(v.pages, v.on);
  // A row in the middle of an undo is never hidden behind the button.
  const shown = v.showAll ? ordered : ordered.filter((p, i) => i < SHELF_CAP || v.steps.has(p.id));
  html += `<ul class="shelf-list">${shown.map((p) => rowHtml(p, v)).join("")}</ul>`;
  if (shown.length < ordered.length) html += `<button class="gard-toggle" data-shelf="all">Show all ${ordered.length}</button>`;
  return html;
}

/** The line a finished undo leaves on its row. */
export function undoneText(data: { outcome?: unknown; pages?: unknown } & CommitFields): { text: string; warn: boolean } {
  const n = Array.isArray(data.pages) ? data.pages.length : 0;
  const uncommitted = uncommittedNote(data);
  const text = data.outcome === "already-undone" ? "Already undone." : `Removed from the wiki${n ? `, with the links in ${count(n, "page")}` : ""}. A new draft of the same source waits for a review.`;
  return { text: uncommitted ? `${text} ${uncommitted}` : text, warn: uncommitted !== null };
}
