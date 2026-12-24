/**
 * The Your work card's Respond tab (mimir plan `muninn-wiki-status-loop`, PR 4).
 * Pure and DOM-free: `wiki-start-cards.ts` builds the queue (`respond-queue.ts`)
 * from what the card already holds, keeps the open rows and the batch, and
 * handles the clicks. Every model and page string is escaped; a Needs you
 * title, its action and each score reason go through the card's `proseHtml`,
 * so their page markers (a `waits` naming a page) link by title.
 */

import { defaultBatch, type RespondItem, type RespondQueue } from "../../../wiki/work-map/respond-queue.ts";
import { DUE_SCORED, type RespondBand } from "../../../wiki/work-map/respond-score.ts";
import type { BatchCard, BatchResult } from "./wiki-inbox-answer.ts";
import { escHtml as esc } from "./escape.ts";

/** «Take the default»'s state, held by the DOM half. */
export type BatchView =
  | { phase: "idle" }
  /** `held`: the lane's cards with a note the reader has not sent. They are left out. */
  | { phase: "confirm"; cards: (BatchCard & { question: string; moved?: string })[]; held?: readonly (BatchCard & { question: string })[] }
  | { phase: "sending"; cards: (BatchCard & { question: string })[]; results: readonly BatchResult[] }
  | { phase: "done"; results: readonly BatchResult[] };

export interface RespondView {
  /** Items whose score breakdown is open. */
  open: ReadonlySet<string>;
  batch: BatchView;
}

export interface RespondTabInput {
  queue: RespondQueue;
  /** A Needs you item's title (the joined map's, so a renamed page still links), as HTML. */
  needTitleHtml(i: number): string;
  /** A Needs you item's action (what it asks the reader to do), as HTML; "" when it has none. */
  needActionHtml(i: number): string;
  /** What GitHub says on a Needs you item, as Overview reads it (`needMarksReader`). */
  needNotes(i: number): readonly { tone: "done" | "warn" | "info"; text: string }[];
  hrefFor(rel: string): string;
  pageTitle(rel: string): string;
  /** Escaped prose with `⟦relPath⟧` markers as page links (the card's `proseHtml`). */
  proseHtml(text: string): string;
  /** When the stored sweep ran (`StatusListBody.sweptAt`), for the age of a row's sweep facts. */
  sweptAt?: string | null;
  /** What the queue could not read, each said above the groups. `stale`: a failed read over an older answer still shown. */
  missing: {
    inbox: "reading" | { failed: string; stale: boolean } | null;
    checks: "reading" | "failed" | "stale" | null;
    status: "reading" | "failed" | null;
  };
  view: RespondView;
}

const BANDS: { band: RespondBand; label: string; sub: string }[] = [
  { band: "now", label: "Now", sub: "score 55 and up" },
  { band: "week", label: "This week", sub: "score 35 to 54" },
  { band: "later", label: "When there is room", sub: "score under 35" },
];

function pageLinks(it: RespondItem, i: RespondTabInput): string {
  const rels = it.pages.slice(0, 2);
  if (!rels.length) return "";
  return rels.map((r) => `<a class="wiki-rs-page" href="${esc(i.hrefFor(r))}" data-relpath="${esc(r)}">${esc(i.pageTitle(r))}</a>`).join('<span class="wiki-wm-sep"> · </span>') + (it.pages.length > 2 ? `<span class="wiki-wm-more"> +${it.pages.length - 2} more</span>` : "");
}

function rowHtml(it: RespondItem, i: RespondTabInput, band: RespondBand | "overtaken" | "default"): string {
  const open = i.view.open.has(it.key);
  const title = it.card ? `<span class="wiki-rs-id">${esc(it.card.id)} · </span>${esc(it.title)}` : i.needTitleHtml(it.need!);
  const s = it.score;
  const breakdown = open
    ? // A no-break space glues +N to its reason's last word, and the « · » after it rides along, so a wrapped line never starts with points.
      `<div class="wiki-rs-breakdown"><b>Score ${s.total}</b> = ${s.parts.length ? s.parts.map((p) => `<span class="wiki-rs-part">${i.proseHtml(p.reason)}&nbsp;<span class="wiki-rs-pts">+${p.points}</span></span>`).join('<span class="wiki-wm-sep">&nbsp;· </span>') : "nothing counts yet"}</div>`
    : "";
  const facts = it.overtakenBy?.length ? `<div class="wiki-rs-fact">${esc(it.overtakenBy.join(" · "))}</div>` : "";
  // Overview prints both for the same item; without them the row names a topic, not what to do.
  const action = it.need !== undefined ? i.needActionHtml(it.need) : "";
  const ask = action ? `<div class="wiki-rs-action">${action}</div>` : "";
  // An overtaken row's merges are its facts line already.
  const notes =
    it.need !== undefined && band !== "overtaken"
      ? i
          .needNotes(it.need)
          .map((n) => `<div class="wiki-rs-ghnote ${n.tone}">${esc(n.text)}</div>`)
          .join("")
      : "";
  // The stored sweep's lines (the queue's rule 10), under GitHub's: a stored run, so older than that live check.
  const sweptTitle = `From the status sweep${i.sweptAt ? " of " + i.sweptAt : ""}: Status has the row, Sync its age`;
  const swept = (it.sweepFacts ?? []).map((f) => `<div class="wiki-rs-swept ${f.tone}" title="${esc(sweptTitle)}">${esc(f.text)}</div>`).join("");
  // Every Needs you row: a ranked one whose ask the facts settled without saying so in its words leaves here too.
  const done =
    it.needKey !== undefined
      ? `<button type="button" class="wiki-rs-done" data-rs-done="${esc(it.needKey)}" title="Mark done: it leaves this card for this run, as ✓ on Overview does">Done</button>`
      : "";
  const cls = band === "overtaken" || band === "default" ? "" : ` b-${band}`;
  return (
    `<li class="wiki-rs-row" data-rs-item="${esc(it.key)}">` +
    `<button type="button" class="wiki-rs-score${cls}" data-rs-score="${esc(it.key)}" aria-expanded="${open}" title="How the score is built">${s.total}</button>` +
    `<div class="wiki-rs-main"><div class="wiki-rs-title">${title}</div>` +
    `<div class="wiki-rs-sub"><span class="wiki-rs-kind">${esc(it.kind)}</span>${pageLinks(it, i)}</div>` +
    ask +
    notes +
    facts +
    swept +
    breakdown +
    `</div>${done}</li>`
  );
}

function groupHtml(id: string, label: string, sub: string, items: readonly string[], head = "", body = ""): string {
  return (
    `<div class="wiki-rs-group" data-rs-group="${id}"><div class="wiki-rs-cap">${esc(label)} <span class="wiki-wm-count">${items.length}</span> <span class="wiki-rs-capsub">${esc(sub)}</span>${head}</div>` +
    body +
    (items.length ? `<ul class="wiki-rs-list">${items.join("")}</ul>` : "") +
    "</div>"
  );
}

function batchHtml(i: RespondTabInput, readonly: boolean): string {
  const b = i.view.batch;
  if (b.phase === "confirm") {
    const moved = (c: { moved?: string }) => (c.moved ? `<div class="wiki-rs-moved">${esc(c.moved)}</div>` : "");
    const list = b.cards.map((c) => `<li><b>${esc(c.id)}</b> ${esc(c.question)} → <b>${esc(c.recommendation ?? "")}</b>${moved(c)}</li>`).join("");
    const held = b.held ?? [];
    const heldHtml = held.length
      ? `<div class="wiki-rs-warn" id="wikiRsBatchHeld">${held.length === 1 ? "1 card is left out: it has" : `${held.length} cards are left out: each has`} a note you have not sent. Answer ${held.length === 1 ? "it" : "them"} one at a time under Decisions on Overview.<ul class="wiki-rs-batchlist">${held.map((c) => `<li><b>${esc(c.id)}</b> ${esc(c.question)}</li>`).join("")}</ul></div>`
      : "";
    const parts = [...(b.cards.length ? ["Intro", "List"] : []), ...(held.length ? ["Held"] : []), ...(b.cards.length ? ["Warn"] : [])].map((x) => "wikiRsBatch" + x).join(" ");
    // Opening takes focus here, not to the send button: the Enter that opened the step cannot also confirm it.
    return (
      `<div class="wiki-rs-batch" id="wikiRsBatchConfirm" tabindex="-1" role="group" aria-label="Take the default" aria-describedby="${parts}">` +
      (b.cards.length
        ? `<p id="wikiRsBatchIntro">${b.cards.length === 1 ? "This card gets its recommended choice" : `These ${b.cards.length} cards get their recommended choice, one at a time,`} as your answer:</p><ul class="wiki-rs-batchlist" id="wikiRsBatchList">${list}</ul>`
        : "") +
      heldHtml +
      (b.cards.length
        ? `<p class="wiki-rs-warn" id="wikiRsBatchWarn">There is no bulk undo. Each answer can be changed afterwards one card at a time: you can edit your own answer as a new version on its page, and an admin can redact it.</p>`
        : "") +
      `<div class="wiki-rs-acts">${b.cards.length ? `<button type="button" class="wiki-wi-btn primary" data-rs-batch="send"${readonly ? " disabled" : ""}>Answer ${b.cards.length} with the recommendation</button>` : ""}<button type="button" class="wiki-wi-btn" data-rs-batch="cancel">Cancel</button></div></div>`
    );
  }
  if (b.phase === "sending" || b.phase === "done") {
    const results = b.results;
    const n = (k: BatchResult["kind"]) => results.filter((r) => r.kind === k).length;
    const answered = n("answered");
    const notSent = b.phase === "sending" ? b.cards.length - results.length + n("not-sent") : n("not-sent");
    const unknown = n("unknown");
    const failed = results.length - answered - unknown - n("not-sent");
    const head =
      b.phase === "sending"
        ? `Answering ${Math.min(results.length + 1, b.cards.length)} of ${b.cards.length}…`
        : `${answered} answered, ${failed} not answered${unknown ? `, ${unknown} unknown (may have been saved)` : ""}, ${notSent} not sent.`;
    const rows = results.map((r) => `<li class="${r.kind === "answered" ? "ok" : "warn"}">${esc(r.text)}</li>`).join("");
    return (
      `<div class="wiki-rs-batch" id="wikiRsBatchBox" tabindex="-1" role="status"><p><b>${esc(head)}</b></p>${rows ? `<ul class="wiki-rs-batchlist">${rows}</ul>` : ""}` +
      (b.phase === "done" ? `<div class="wiki-rs-acts"><button type="button" class="wiki-wi-btn" id="wikiRsBatchClose" data-rs-batch="close">Close</button></div>` : "") +
      `</div>`
    );
  }
  return "";
}

/** The Respond tab's panel. */
export function respondTabHtml(i: RespondTabInput, readonly: boolean): string {
  const q = i.queue;
  const head =
    '<div class="wiki-wn-head"><span class="wiki-wn-title">Respond</span>' +
    '<button type="button" class="wiki-wn-refresh" id="wikiRespondReload" title="Read the decision cards and the plans’ status again">↻</button></div>';
  const intro = `<p class="wiki-src-intro">Needs you and the decision cards in one queue, ordered by a rule score; a score opens its parts.${DUE_SCORED ? "" : " Due dates show but are not scored yet."}</p>`;
  const { inbox, checks } = i.missing;
  // A stale note names «the cards below» only when one shows; otherwise the last good read had none.
  const cardShown = [...q.defaults, ...BANDS.flatMap((b) => q.bands[b.band])].some((it) => !!it.card);
  const notes = [
    inbox === "reading"
      ? "The decision cards have not loaded: they are left out."
      : !inbox
        ? ""
        : inbox.stale
          ? `Reading the decision cards again failed (${inbox.failed}): ${cardShown ? "the cards below are from the last good read." : "the last good read had no card waiting on you."}`
          : `The decision cards couldn’t load: ${inbox.failed}. They are left out; ↻ reads them again.`,
    checks === "reading"
      ? "GitHub has not answered yet: no card is overtaken by a merge it reports."
      : checks === "failed"
        ? "The GitHub check failed: no item is grouped as overtaken and no row shows GitHub’s merges. ↻ asks again."
        : checks === "stale"
          ? "Asking GitHub again failed: its merges are from the last good answer."
          : "",
    i.missing.status === "reading" ? "Reading the plans’ status from the last sweep…" : i.missing.status === "failed" ? "Couldn’t read the plans’ status: the sweep’s facts are left out." : "",
  ].filter(Boolean);
  const notesHtml = notes.length ? `<div class="wiki-rs-notes">${notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : "";
  const total = q.overtaken.length + q.defaults.length + BANDS.reduce((n, b) => n + q.bands[b.band].length, 0);
  // With the cards out, an empty queue only says the work map's part is empty.
  const cardsOut = inbox === "reading" || (!!inbox && !inbox.stale);
  const empty = cardsOut
    ? "Nothing else waits on you, but the decision cards are not counted."
    : inbox?.stale
      ? "Nothing waits on you as of the last good read of the decision cards."
      : "Nothing waits on you.";
  if (!total && i.view.batch.phase === "idle") return head + intro + notesHtml + `<div class="wiki-wm-empty">${empty}</div>`;
  const overtaken = q.overtaken.length
    ? groupHtml("overtaken", "The facts overtook these", "GitHub merged every PR it asks for: drop it with Done, or open it and rewrite the ask", q.overtaken.map((it) => rowHtml(it, i, "overtaken")))
    : "";
  const bands = BANDS.map(({ band, label, sub }) => (q.bands[band].length ? groupHtml(band, label, sub, q.bands[band].map((it) => rowHtml(it, i, band))) : "")).join("");
  const batch = defaultBatch(q);
  const phase = i.view.batch.phase;
  const button =
    batch.length && phase !== "confirm"
      ? ` <button type="button" class="wiki-wi-btn small primary" data-rs-batch="open"${phase === "sending" || readonly ? " disabled" : ""}>Take the default…</button>`
      : "";
  // A batch that answered every card can leave the lane empty: the group stays for its result.
  const defaults =
    q.defaults.length || phase !== "idle"
      ? groupHtml("default", "Take the default", "the recommendation usually holds", q.defaults.map((it) => rowHtml(it, i, "default")), button, batchHtml(i, readonly))
      : "";
  return head + intro + notesHtml + overtaken + bands + defaults;
}

