/// <reference lib="dom" />
/**
 * The «Decisions» section of the Your work card (P3a of mimir
 * plans/muninn-wiki-decision-triage.mdx, layout A of D21): the wiki's open cards
 * from `GET /api/wiki/decision-inbox` in four lanes, «close?», «ask you» and the
 * first lane holding cards open, empty lanes folded into one line (D1 of mimir
 * plans/muninn-decision-triage-visibility.mdx). An opened card shows its choices
 * as rows (D2) from the server's rendered HTML. Above the lanes, the triage's
 * status line and its per-night «Details» (PR 2) from `GET /api/wiki/decision-triage/status`.
 * A row opens to the card, its evidence and its actions; an answer goes through
 * `POST /api/wiki/answers` with the reader card's body, and a 409 sends the
 * reader to the page, never a second write. Imported by `wiki-start-cards.ts`,
 * which appends {@link inboxHtml} to the card's markup. Every page string is escaped.
 */

import type { DecisionInboxBody, InboxCard } from "../../routes/wiki-decision-inbox.ts";
import type { TriageStatusBody } from "../../routes/wiki-decision-triage-status.ts";
import { inboxBornMs, settlingAnswers, type InboxLane } from "../../../wiki/decision-triage/inbox.ts";
import { QUESTION_NOT_SURE } from "../../../format/question.ts";
import { mixRows, NO_ANSWER, openDraft, savedText, toggleRow, withoutMix, type AnswerDraft, type MixTable } from "../../../format/question-package.ts";
import { uncommittedNote, type CommitFields } from "../../../wiki/core/write-answer.ts";
import { questionLabels } from "../../../format/question-labels.ts";
import { focusTick, markAnswer, paintPackage, readPackage } from "./wiki-package-picture.ts";
import { escHtml as esc, escTextarea } from "./escape.ts";
import { answerOutcome, isStored, lostText, postInboxAnswer, readLost, type BatchResult, type LostWrite, type SentAnswer } from "./wiki-inbox-answer.ts";
import { LostReplyReads, readWriteReply, REPLY_TIMEOUT_MS } from "./write-reply.ts";

const LANES: { lane: InboxLane; label: string; short: string; hint: string; open: boolean }[] = [
  { lane: "close", label: "Close?", short: "to close", hint: "answered or ruled on the page", open: true },
  { lane: "ask", label: "Ask you", short: "for you", hint: "addressed to you", open: true },
  { lane: "pass", label: "Pass on", short: "to pass on", hint: "addressed to someone else", open: false },
  { lane: "default", label: "Take the default", short: "to take by default", hint: "the recommendation usually holds", open: false },
];

/** What is known now of an answer whose reply was lost: a batch result's kind and words. */
export type LostAnswer = () => Pick<BatchResult, "kind" | "text">;

interface InboxState {
  url: string;
  body: DecisionInboxBody | null;
  open: string | null;
  laneOpen: Partial<Record<InboxLane, boolean>>;
  picked: Record<string, string>;
  notes: Record<string, string>;
  /** Cards whose picture shows its tables: a paint draws the picture anew. */
  asTable: Record<string, boolean>;
  /** How far the reader has scrolled a card's strip of steps: a paint draws it at its start. */
  stripAt: Record<string, number>;
  /** Cards whose POST is out, one entry each: a reply clears only its own. */
  sending: Record<string, true>;
  /** Cards with a write that got no reply of muninn's own: the next good read says what the page holds. */
  lost: Record<string, LostWrite>;
  lostReads: LostReplyReads;
  /** The last load failed (not a 404): said in the section, the cards it had kept. */
  failed: string | null;
  msg: Record<string, { text: string; warn: boolean; page: boolean }>;
  /** A close's preview from `POST …/close` with `preview: true`: the lines it writes and the hash it writes on. */
  /** With the evidence it was made on: a reload that changes the evidence drops it. */
  preview: Record<string, { lines: string[]; warnings: string[]; baseHash: string; rulingHash: string; ev: string }>;
  showKept: boolean;
  /** The last close, said in the «close?» lane: its row leaves on the reload. */
  closed: { text: string; warn: boolean } | null;
  /** The triage's status line (`GET /api/wiki/decision-triage/status`); null when it did not load. */
  status: TriageStatusBody | null;
  statusOpen: boolean;
  /** Run now's POST is out. */
  running: boolean;
  /** Run now's refusal or a pass that did not end ok, said under the line. */
  runMsg: string | null;
  /** A load has answered (a 404 included): Respond tells «not loaded yet» from «no inbox here». */
  loaded: boolean;
}

const KEPT_KEY = "muninn-inbox-kept";
/** «Still open» cards, `wiki|relPath#id` to the evidence they were kept on: a change
 *  shows them again. Read on every use; anything but an object reads as none. */
function readKept(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function writeKept(kept: Record<string, string>): void {
  try {
    localStorage.setItem(KEPT_KEY, JSON.stringify(kept));
  } catch {
    /* not remembered */
  }
}
const evidenceKey = (c: InboxCard) => JSON.stringify([c.answers.map((a) => [a.author, a.choice, a.at]), c.hint?.decision, c.hint?.word]);
const keptKey = (c: InboxCard) => `${st?.body?.wiki}|${keyOf(c)}`;
const isKept = (c: InboxCard) => readKept()[keptKey(c)] === evidenceKey(c);
/** The store's bound. A card missing from one load may only be unreadable for a
 *  moment, so absence prunes nothing; the oldest entries go instead. */
const KEPT_MAX = 200;
function setKept(c: InboxCard, on: boolean): void {
  const kept = readKept();
  delete kept[keptKey(c)];
  if (on) kept[keptKey(c)] = evidenceKey(c);
  const keys = Object.keys(kept);
  for (const k of keys.slice(0, Math.max(0, keys.length - KEPT_MAX))) delete kept[k];
  writeKept(kept);
}

let st: InboxState | null = null;
let loadSeq = 0;
let listening = false;
let repaint: (focusSel?: string, passive?: boolean, leftOn?: string) => void = () => {};

const keyOf = (c: Pick<InboxCard, "relPath" | "id">) => `${c.relPath}#${c.id}`;
/** The card's table as `question-package.ts` reads an own-mix line against; null on a card with none. */
const packageOf = (c: InboxCard): MixTable | null => (c.packageRows ? { rows: c.packageRows.map((name) => ({ name })) } : null);
const sel = (k: string) => `[data-wi-key="${CSS.escape(k)}"]`;
/** The title of a card from a server older than `question`. */
const firstLine = (body: string) => (body.split("\n").find((l) => l.trim()) ?? "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/, "");
const ddmm = (iso: string) => new Date(iso).toLocaleDateString("nb-NO", { day: "2-digit", month: "2-digit" });

/** Wire the repaint; `focusSel` names the control to focus after it. A `passive` one, any
 *  repaint after an await, waits while a selection touches the card or a press is down, and
 *  moves focus only from `leftOn` (`focusSel` when absent), the control the press left it on. */
export function initInbox(paint: (focusSel?: string, passive?: boolean, leftOn?: string) => void): void {
  repaint = paint;
  if (listening || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  listening = true;
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLTextAreaElement | null;
    const k = t?.getAttribute?.("data-wi-note");
    if (!st || k == null) return;
    st.notes[k] = t!.value;
    // As on the page (`wiki-answer-cards.ts`): a mix picks no letter.
    const card = st.body?.cards.find((c) => keyOf(c) === k);
    const pkg = card && packageOf(card);
    if (pkg && st.picked[k] && mixRows(pkg, st.notes[k]!) !== null) st.picked[k] = "";
    showForm(k);
    if (st.open === k) paintInboxPicture();
  });
  // The toggle itself is the reader's (`wiki-visuals.ts`), on any chart.
  document.addEventListener("click", (e) => {
    const btn = (e.target as Element | null)?.closest?.("[data-wi-key] section.qp [data-vc-mode]");
    if (st && btn) st.asTable[btn.closest("[data-wi-key]")!.getAttribute("data-wi-key")!] = btn.getAttribute("data-vc-mode") === "table";
  }, true);
  // Leaving the start view draws nothing, so a strip is read as it scrolls too.
  document.addEventListener("scroll", (e) => {
    if ((e.target as Element | null)?.classList?.contains("qv-strip")) keepInboxStrip();
  }, true);
}

/** The pick and Answer buttons of a card on screen say what its form holds. */
function showForm(k: string): void {
  for (const el of document.querySelectorAll(`${sel(k)} [data-wi-act="pick"]`)) {
    const on = !!st!.picked[k] && el.getAttribute("data-wi-choice") === st!.picked[k];
    el.setAttribute("aria-pressed", String(on));
    (el.closest(".wiki-wi-choice") ?? el).classList.toggle("on", on);
  }
  const btn = document.querySelector<HTMLButtonElement>(`${sel(k)} [data-wi-act="answer"]`);
  if (btn) btn.disabled = !canAnswer(k);
}

/** What the picture of an opened card shows: its form, else the reader's saved answer. */
function pictureDraft(c: InboxCard): AnswerDraft & { live: boolean } {
  const k = keyOf(c);
  if (answerable(c)) return { choice: st!.picked[k] || null, body: st!.notes[k] ?? "", live: !st!.sending[k] };
  return { ...(c.viewerAnswer ?? NO_ANSWER), live: false };
}

const pictureOf = (k: string) => document.querySelector(`${sel(k)} .wiki-wi-detail section.qp`);

/** Remember where the opened card's strip stands, before a paint. One that is not on screen says nothing. */
export function keepInboxStrip(): void {
  const strip = st?.open ? pictureOf(st.open)?.querySelector(".qv-strip") : null;
  if (strip && strip.clientWidth > 0) st!.stripAt[st!.open!] = strip.scrollLeft;
}

/** Draw the opened card's package, and its visit if it has one, for its form, after each paint of the card. `drawn`: the card is new markup, not a press in it. */
export function paintInboxPicture(drawn = false): void {
  const c = st?.open ? st.body?.cards.find((x) => keyOf(x) === st!.open) : undefined;
  if (!c?.pictureLanguage) return;
  const k = keyOf(c);
  const picture = pictureOf(k);
  const pkg = readPackage(picture);
  if (!picture || !pkg) return;
  const { live, ...draft } = pictureDraft(c);
  const L = questionLabels(c.pictureLanguage);
  markAnswer(picture, paintPackage(picture, pkg, draft, live, c.pictureLanguage), live, answerable(c) ? L.compare.yourChoice : L.compare.yourAnswer);
  // Not the page's `qt-live`: its pointer is over the whole row, and a press there does nothing here.
  picture.classList.toggle("wiki-wi-live", live);
  const hint = picture.querySelector<HTMLElement>(".qt-hint");
  if (hint) [hint.hidden, hint.textContent] = [!live, L.package.boardHint];
  // Before the tables take its place: a hidden strip cannot be scrolled.
  const strip = drawn ? picture.querySelector(".qv-strip") : null;
  if (strip) strip.scrollLeft = st!.stripAt[k] ?? 0;
  picture.classList.toggle("vc-mode-table", !!st!.asTable[k]);
  picture.querySelectorAll("[data-vc-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.getAttribute("data-vc-mode") === "table") === !!st!.asTable[k])));
}

/** A press in the picture: a row's tick, an answer's name or «Tick it too». As on the
 *  page (`wiki-answer-cards.ts`) it only fills the form, and here it changes it in
 *  place: a paint would put the strip back to its start. */
function pressPicture(c: InboxCard, control: Element): void {
  const s = st!;
  const k = keyOf(c);
  const { live, ...draft } = pictureDraft(c);
  const pkg = readPackage(pictureOf(k));
  if (!live || !pkg) return;
  const need = control.getAttribute("data-qp-need");
  const row = need ?? control.closest("[data-qp-row]")?.getAttribute("data-qp-row") ?? null;
  const next =
    row !== null
      ? toggleRow(pkg, draft, Number(row), c.pictureLanguage!)
      : { choice: control.closest("[data-qt-choice]")?.getAttribute("data-qt-choice") ?? null, body: withoutMix(pkg, draft.body) };
  s.picked[k] = next.choice ?? "";
  s.notes[k] = next.body;
  const note = document.querySelector<HTMLTextAreaElement>(`${sel(k)} [data-wi-note]`);
  if (note) note.value = next.body;
  showForm(k);
  paintInboxPicture();
  // «Tick it too» is gone with its line: focus goes to the row it ticked.
  if (need !== null) focusTick(pictureOf(k), need);
}

/** Fetch the inbox (`url` carries the wiki). A wiki outside the triage scope answers 404: no section. */
export function loadInbox(url: string): void {
  const seq = ++loadSeq;
  if (!st || st.url !== url) st = { url, body: null, open: null, laneOpen: {}, picked: {}, notes: {}, asTable: {}, stripAt: {}, sending: {}, lost: {}, lostReads: new LostReplyReads(), failed: null, msg: {}, preview: {}, showKept: false, closed: null, status: null, statusOpen: false, running: false, runMsg: null, loaded: false };
  loadStatus(url, seq);
  // Unbounded, a read that never answers would say «reading» for good.
  fetch(url, { signal: AbortSignal.timeout(REPLY_TIMEOUT_MS) })
    .then(async (r) => ({ status: r.status, body: r.ok ? ((await r.json().catch(() => null)) as DecisionInboxBody | null) : null }))
    .catch(() => ({ status: 0, body: null }))
    .then(({ status, body }) => {
      if (seq !== loadSeq || !st || st.url !== url) return;
      st.loaded = true;
      if (body && Array.isArray(body.cards)) {
        st.body = body;
        for (const k of Object.keys(st.preview)) {
          const c = body.cards.find((x) => keyOf(x) === k);
          if (!c || evidenceKey(c) !== st.preview[k]!.ev) delete st.preview[k];
        }
        st.failed = null;
        settleLost(st, body.cards);
      } else {
        // While a write is open a 404 is a failed read like any other: the row and its note stay.
        const gone = status === 404 && !pending(st);
        if (gone) st.body = null;
        st.failed = gone ? null : !status ? "the server did not answer" : status < 300 ? `HTTP ${status}, not an inbox` : `HTTP ${status}`;
      }
      if (pending(st)) st.lostReads.again(() => seq === loadSeq && st?.url === url && loadInbox(url));
      repaint(undefined, true);
    });
}

const pending = (s: InboxState) => Object.entries(s.lost).some(([k, l]) => !l.said && !s.sending[k]);

/** A write ended with a reply lost, its own or an earlier one's (`refused`, muninn's words on this one).
 *  The card is read for at once: only a read sent from here on settles it. */
function replyLost(s: InboxState, k: string, c: Pick<InboxCard, "relPath" | "id">, sent: SentAnswer | null, refused = ""): LostWrite {
  const had = s.lost[k];
  const l = had && !had.tries === !sent ? had : (s.lost[k] = { id: c.id, relPath: c.relPath, tries: sent && [], refused, none: 0, said: null });
  if (sent) l.tries!.push(sent);
  Object.assign(l, { refused, said: null, ...(refused ? {} : { none: 0 }) });
  delete s.msg[k];
  s.lostReads.start();
  loadInbox(s.url);
  return l;
}

/** Muninn said yes to a later answer, so the lost one was never saved: a card holds one answer from the reader. */
function confirmed(s: InboxState, k: string): void {
  const l = s.lost[k];
  if (l) l.said = { kind: "answered", text: `You have answered ${l.id} since.`, page: false };
  delete s.lost[k];
}

/** A good read, on every card with a lost reply. One that is sending again waits for that reply. */
function settleLost(s: InboxState, cards: readonly InboxCard[]): void {
  for (const [k, l] of Object.entries(s.lost)) {
    if (s.sending[k]) continue;
    const c = cards.find((x) => keyOf(x) === k);
    const form = !!c && (l.tries ? answerable(c) : c.lane === "close");
    const said = readLost(l, c ? { answer: c.viewerAnswer, form } : null, s.picked[k] ?? "", s.lostReads.left <= 0);
    const before = l.said?.text;
    l.said = said;
    if (!said) {
      l.none++;
      continue;
    }
    if (said.text !== before) s.msg[k] = { text: said.text, warn: said.kind !== "answered" || said.page, page: said.page };
    // «No answer» and «left the inbox» stay: a save can still land, and the next read then says so.
    if (said.kind !== "answered" && said.kind !== "already") continue;
    delete s.lost[k];
    if (said.kind === "already") continue;
    delete s.picked[k];
    // Only the text that was sent is saved: what was typed since stays.
    if (l.tries!.some((t) => isStored(t, c!.viewerAnswer!) && t.note === (s.notes[k] ?? ""))) delete s.notes[k];
  }
}

/** The replies to Respond's batch, for the wiki it was started on: each yes ends what was open on its card, and the
 *  answer whose reply was lost is settled as the inbox's own. What became of that one, read at each paint. */
export function batchReplies(): (results: readonly BatchResult[]) => LostAnswer | null {
  const s = st!;
  return (results) => {
    for (const r of results) if (r.kind === "answered") confirmed(s, keyOf(r.card));
    const lost = results.find((r) => r.kind === "unknown")?.card;
    if (!lost) return null;
    const l = replyLost(s, keyOf(lost), lost, { choice: lost.recommendation, body: "", note: "" });
    return () => l.said ?? { kind: "unknown", text: lostText(l, s.lostReads.over) };
  };
}

/** The status line's fetch, beside the inbox's: any failure leaves the line out, never the inbox. */
function loadStatus(inboxUrl: string, seq: number): void {
  const url = inboxUrl.replace("/api/wiki/decision-inbox", "/api/wiki/decision-triage/status");
  fetch(url)
    .then(async (r) => (r.ok ? ((await r.json().catch(() => null)) as TriageStatusBody | null) : null))
    .catch(() => null)
    .then((body) => {
      if (seq !== loadSeq || !st || st.url !== inboxUrl) return;
      st.status = body && Array.isArray(body.nights) && body.pass ? body : null;
      repaint(undefined, true);
    });
}

const OSLO_TIME = new Intl.DateTimeFormat("nb-NO", { timeZone: "Europe/Oslo", hour: "2-digit", minute: "2-digit" });
const OSLO_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", day: "2-digit", month: "2-digit" });
/** `DD.MM` in Oslo (nb-NO prints `8.11.`). */
const osloDdMm = (ms: number) => {
  const p = Object.fromEntries(OSLO_DATE.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}`;
};
/** `06:12` today, `06.11 06:12` on another day (Oslo). */
const atLabel = (ms: number, now: number) => (osloDdMm(ms) === osloDdMm(now) ? OSLO_TIME.format(ms) : `${osloDdMm(ms)} ${OSLO_TIME.format(ms)}`);

/** One line above the lanes, and the per-night table behind «Details». */
function statusHtml(now: number): string {
  const t = st?.status;
  if (!t) return "";
  const last = t.lastRun;
  const warn = !t.pass.on || t.pass.modelOff;
  const dotTitle = !t.pass.on ? `The pass is off: ${t.pass.why ?? "unknown"}` : t.pass.modelOff ? "The model call is off" : "The pass is on";
  // Numbers from a log line: coerced, so nothing else reaches the markup.
  const cards = Number(last?.cards) || 0;
  const parts = last
    ? [`Triage checked <b>${esc(atLabel(last.at, now))}</b>`, `${cards} card${cards === 1 ? "" : "s"}`, `${Number(last.codeFacts) || 0} with code facts`]
    : ["Triage has not run on this wiki"];
  /** An outcome word, its run's reason as the tooltip. */
  const outcomeHtml = (outcome: string, reason: string | null, tag = "span") => `<${tag}${reason ? ` title="${esc(reason)}"` : ""}>${esc(outcome)}</${tag}>`;
  if (last && last.outcome !== "ok") parts.push(outcomeHtml(last.outcome, last.reason));
  const missing = t.reposNotFound.length
    ? `<span class="wiki-wi-tri-warn" title="${esc(t.reposNotFound.map((r) => r.repo + (r.reason ? `: ${r.reason}` : "")).join("\n"))}">${t.reposNotFound.length} repo${t.reposNotFound.length === 1 ? "" : "s"} not found</span>`
    : "";
  const next = !t.pass.on ? `<span title="${esc(t.pass.why ?? "")}">pass off</span>` : t.nextDueAt !== null ? `<span>next ~${esc(atLabel(t.nextDueAt, now))}</span>` : "";
  const line =
    `<div class="wiki-wi-tri" data-wi-tri><span class="wiki-wi-tri-dot${warn ? " warn" : ""}" title="${esc(dotTitle)}"></span>` +
    `<span>${parts.join(" · ")}</span>${missing}${t.pass.on && t.pass.modelOff ? "<span>model off</span>" : ""}${next}` +
    `<span class="wiki-wi-tri-sp"></span>` +
    runButtonHtml(t) +
    (t.nights.length ? `<button class="wiki-wi-btn small" data-wi-act="tri-details" aria-expanded="${st!.statusOpen}">${st!.statusOpen ? "Hide" : "Details"}</button>` : "") +
    `</div>` +
    (st!.runMsg ? `<div class="wiki-wi-msg warn" role="status" data-wi-run-msg>${esc(st!.runMsg)}</div>` : "");
  if (!st!.statusOpen || !t.nights.length) return line;
  const day = (night: string) => night.split("-").slice(1).reverse().join(".");
  const rows = t.nights
    .map((n) => `<tr><td>${esc(day(n.night))}</td>${outcomeHtml(n.outcome ?? "no run line", n.reason, "td")}<td>${n.cards}</td><td>${n.codeFacts}</td><td>${n.answered}</td><td>${n.reposNotFound.length ? esc(n.reposNotFound.join(", ")) : "none"}</td></tr>`)
    .join("");
  return (
    line +
    `<div class="wiki-wi-tri-stats"><table><thead><tr><th>Night</th><th>Outcome</th><th>Cards</th><th>With code facts</th><th>Answered</th><th>Repos not found</th></tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

/** Why Run now cannot run here, or null when it can. */
export function runNowBlocked(pass: TriageStatusBody["pass"]): string | null {
  if (!pass.on) return `The pass is off: ${pass.why ?? "unknown"}`;
  if (!pass.modelOff) return "The model call is on: Run now never calls the model";
  return null;
}

/** `aria-disabled` rather than `disabled`, so the reason's tooltip still shows. */
function runButtonHtml(t: TriageStatusBody): string {
  const blocked = runNowBlocked(t.pass);
  const running = st!.running;
  const title = blocked ?? (running ? "A pass is running on this wiki" : "Run tonight's pass now, with no model call");
  return `<button class="wiki-wi-btn small" data-wi-act="tri-run" title="${esc(title)}"${blocked || running ? ' aria-disabled="true"' : ""}${running ? ' aria-busy="true"' : ""}>${running ? "Running…" : "Run now"}</button>`;
}

async function sendRun(): Promise<void> {
  const s = st!;
  const wiki = s.status!.wiki;
  s.running = true;
  s.runMsg = null;
  repaint('[data-wi-act="tri-run"]');
  let status = 0;
  let data: { error?: string; outcome?: string; cards?: number; reason?: string } | null = null;
  try {
    const res = await fetch(`/api/wiki/decision-triage/run?wiki=${encodeURIComponent(wiki)}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    status = res.status;
    data = await res.json().catch(() => null);
  } catch {
    status = 0;
  }
  if (st !== s) return;
  s.running = false;
  const ok = status >= 200 && status < 300;
  if (!ok) s.runMsg = `Couldn’t run the pass: ${data?.error ?? (status ? `HTTP ${status}` : "the server did not answer")}.`;
  else if (data?.outcome !== "ok" && data?.outcome !== "partial") s.runMsg = `The pass ended ${data?.outcome ?? "without an outcome"}${data?.reason ? `: ${data.reason}` : ""}.`;
  repaint('[data-wi-act="tri-run"]', true);
  loadStatus(s.url, loadSeq);
}

function canAnswer(k: string): boolean {
  return !!st && !st.sending[k] && (!!st.picked[k] || !!st.notes[k]?.trim());
}

function evidenceHtml(c: InboxCard): string {
  let out = "";
  for (const a of c.answers) {
    const notSure = a.choice === QUESTION_NOT_SURE;
    const head = a.choice === null ? "Text answer: read it before closing" : notSure ? "Not sure" : `Answered ${esc(a.choice)}`;
    const warn = a.choice === null || notSure || a.questionChanged;
    out +=
      `<div class="wiki-wi-ev${warn ? " warn" : ""}"><b>${head} · ${esc(a.author)} · ${ddmm(a.at)}${a.questionChanged ? " · the wording changed after this answer" : ""}</b>` +
      (a.body ? `<div class="wiki-wi-quote">${esc(a.body)}</div>` : "") +
      `</div>`;
  }
  const h = c.hint;
  if (h) {
    out += h.decision
      ? `<div class="wiki-wi-ev"><b>The page already rules: ${esc(h.decision)}</b><div class="wiki-wi-quote">${esc(h.decisionText)}</div></div>`
      : `<div class="wiki-wi-ev warn"><b>The card's own log item says «${esc(h.word)}», with no decision naming it</b><div class="wiki-wi-quote">${esc(h.ownItem)}</div></div>`;
  }
  return out;
}

/** An open card with a note field and Answer. */
const answerable = (c: InboxCard) => c.lane !== "close" && c.lane !== "pass" && !c.viewerAnswered;
/** One that offers the pick → Answer form. */
const pickable = (c: InboxCard) => answerable(c) && c.choices.length > 0;

/** The opened card's text (D2). `bodyHtml` and `structured` are the server's
 *  rendered, escaped HTML; every other string is escaped here. */
function bodyHtml(c: InboxCard): string {
  const s = st!;
  const k = keyOf(c);
  const sd = c.structured;
  // A picture stands in full height: in the box that scrolls, a tick would change what is out of sight.
  if (!sd) return c.bodyHtml ? `<div class="${c.pictureLanguage ? "wiki-wi-context" : "wiki-wi-body"} wiki-wi-rendered">${c.bodyHtml}</div>` : "";
  const pick = pickable(c);
  const busy = s.sending[k] ? " disabled" : "";
  const recLetter = sd.recommendation?.letter ?? null;
  const rows = sd.rows
    .map((r) => {
      const rec = r.letter === recLetter;
      const on = pick && s.picked[k] === r.letter;
      // Only the letter is the pick control: the rendered text can hold links and
      // Fact chips, which inside a <button> would also pick, or close it early.
      // The button is named by its letter and described by the row's text, so a
      // screen reader hears the choice, not only «A».
      const id = `wi-${k.replace(/[^A-Za-z0-9_-]/g, "_")}-${r.letter.replace(/[^A-Za-z0-9_-]/g, "_")}`;
      const letter = pick
        ? `<button class="wiki-wi-letter" data-wi-act="pick" data-wi-choice="${esc(r.letter)}" aria-pressed="${on}" aria-describedby="${esc(id)}-t${rec ? ` ${esc(id)}-r` : ""}"${busy}>${esc(r.letter)}</button>`
        : `<span class="wiki-wi-letter">${esc(r.letter)}</span>`;
      const cls = `wiki-wi-choice${rec ? " rec" : ""}${on ? " on" : ""}`;
      return (
        `<div class="${cls}" data-wi-row="${esc(r.letter)}">${letter}` +
        `<span class="wiki-wi-choice-text" id="${esc(id)}-t">${r.label ? `<b>${r.label}</b> ` : ""}${r.why}</span>` +
        (rec ? `<span class="wiki-wi-rec" id="${esc(id)}-r">Recommended</span>` : "") +
        `</div>`
      );
    })
    .join("");
  return (
    (sd.context ? `<div class="wiki-wi-context wiki-wi-rendered">${sd.context}</div>` : "") +
    `<div class="wiki-wi-choices">${rows}</div>` +
    (sd.recommendation ? `<div class="wiki-wi-why wiki-wi-rendered"><b>${sd.recommendation.qualified ? "Recommendation:" : `Why ${esc(sd.recommendation.letter)}`}</b> ${sd.recommendation.why}</div>` : "")
  );
}

function actionsHtml(c: InboxCard, k: string, href: string): string {
  const s = st!;
  const open = `<a class="wiki-wm-link" href="${esc(href)}" data-relpath="${esc(c.relPath)}">Open on the page</a>`;
  if (c.lane === "close") {
    const busy = s.sending[k] ? " disabled" : "";
    const p = s.preview[k];
    if (p) {
      return (
        p.warnings.map((w) => `<div class="wiki-wi-ev warn"><b>${esc(w)}</b></div>`).join("") +
        `<pre class="wiki-wi-pre" aria-label="The lines the close writes">${esc(p.lines.join("\n"))}</pre>` +
        `<div class="wiki-wi-acts"><button class="wiki-wi-btn primary" data-wi-act="close"${busy}>${s.sending[k] ? "Closing…" : "Close the card"}</button><button class="wiki-wi-btn" data-wi-act="cancel"${busy}>Cancel</button>${open}</div>`
      );
    }
    const keep = isKept(c) ? `<button class="wiki-wi-btn" data-wi-act="unkeep">Ask again</button>` : `<button class="wiki-wi-btn" data-wi-act="keep">Still open</button>`;
    return `<div class="wiki-wi-acts"><button class="wiki-wi-btn primary" data-wi-act="preview"${busy}>Close…</button>${keep}${open}</div>`;
  }
  if (c.lane === "pass") {
    return `<div class="wiki-wi-acts"><button class="wiki-wi-btn primary" data-wi-act="copy">Copy the link for ${esc(c.targets.join(", "))}</button>${open}</div>`;
  }
  if (c.viewerAnswered) return `<div class="wiki-wi-acts"><span class="wiki-wi-hint">You have answered this card: change it on the page.</span>${open}</div>`;
  const busy = s.sending[k] ? " disabled" : "";
  // Structured rows are the letter picks already: only Not sure stays a button.
  const choices = !c.choices.length ? [] : c.structured ? [QUESTION_NOT_SURE] : [...c.choices, QUESTION_NOT_SURE];
  const picks = choices
    .map((ch) => `<button class="wiki-wi-btn${c.structured ? " small" : ""}${s.picked[k] === ch ? " on" : ""}" data-wi-act="pick" data-wi-choice="${esc(ch)}" aria-pressed="${s.picked[k] === ch}"${busy}>${esc(ch === QUESTION_NOT_SURE ? "Not sure" : ch)}${ch === c.recommendation ? " ★" : ""}</button>`)
    .join("");
  const take = c.lane === "default" && c.recommendation ? `<div class="wiki-wi-acts"><button class="wiki-wi-btn primary" data-wi-act="take"${busy}>Take ${esc(c.recommendation)} (the recommendation)</button></div>` : "";
  return (
    take +
    (picks ? `<div class="wiki-wi-acts">${picks}</div>` : "") +
    `<textarea class="wiki-wi-note" data-wi-note="${esc(k)}" rows="2" placeholder="Note (optional)" aria-label="Note"${busy}>${escTextarea(s.notes[k])}</textarea>` +
    `<div class="wiki-wi-acts"><button class="wiki-wi-btn primary" data-wi-act="answer"${canAnswer(k) ? "" : " disabled"}>${s.sending[k] ? "Saving…" : "Answer"}</button>${open}</div>`
  );
}

function msgHtml(msg: { text: string; warn: boolean; page: boolean }, relPath: string, hrefFor: (rel: string) => string): string {
  return `<div class="wiki-wi-msg${msg.warn ? " warn" : ""}" role="status">${esc(msg.text)}${msg.page ? ` <a class="wiki-wm-link" href="${esc(hrefFor(relPath))}" data-relpath="${esc(relPath)}">Open the page</a>` : ""}</div>`;
}

/** A note with no field to show it in, unless it is the text the card's answer `held` holds. */
function unsentHtml(k: string, held?: string): string {
  const text = st!.notes[k] ?? "";
  if (!text.trim() || text.trim() === held?.trim()) return "";
  const l = st!.lost[k];
  const maybe = !!l && l.said?.kind !== "failed";
  return `<div class="wiki-wi-ev warn wiki-wi-unsent"><b>This text ${maybe ? "may not have" : "has not"} been saved. Copy it to keep it:</b><div class="wiki-wi-quote">${esc(text)}</div></div>`;
}

/** The cards with a lost reply that have no row to say it on: closed, moved off the page, or no list at all. */
function lostWithoutRow(rows: readonly InboxCard[], hrefFor: (rel: string) => string): string {
  const s = st!;
  const shown = new Set(rows.map(keyOf));
  return Object.entries(s.lost)
    .filter(([k]) => !shown.has(k) && !s.sending[k])
    .map(([k, l]) => msgHtml({ text: l.said?.text ?? lostText(l, s.lostReads.over), warn: true, page: true }, l.relPath, hrefFor) + unsentHtml(k))
    .join("");
}

function rowHtml(c: InboxCard, now: number, hrefFor: (rel: string) => string): string {
  const s = st!;
  const k = keyOf(c);
  const days = Math.max(0, Math.floor((now - inboxBornMs(c, now)) / 86_400_000));
  const settling = settlingAnswers(c.answers);
  const tag = c.lane !== "close" ? "" : isKept(c) ? "kept open" : c.hint && !settling.length ? "page rules" : settling.some((a) => a.questionChanged) ? "wording changed" : settling.some((a) => a.choice === null) ? "read it before closing" : "answered";
  const l = s.sending[k] ? undefined : s.lost[k];
  const msg = l && !l.said ? { text: lostText(l, s.lostReads.over), warn: true, page: false } : s.msg[k];
  return (
    `<li class="wiki-wi-item" data-wi-key="${esc(k)}">` +
    `<button class="wiki-wi-row" data-wi-act="row" aria-expanded="${s.open === k}">` +
    `<span class="wiki-wi-q">${esc(c.id)} · ${esc(c.question ?? firstLine(c.body))}<span class="wiki-wi-page">${esc(c.title)}</span></span>` +
    (c.lane === "pass" ? `<span class="wiki-wi-who">→ ${esc(c.targets.join(", "))}</span>` : "") +
    (tag ? `<span class="wiki-wi-tag${tag === "answered" || tag === "page rules" ? "" : " warn"}">${tag}</span>` : "") +
    `<span class="wiki-wi-age${days >= 14 ? " old" : ""}">${days} d</span></button>` +
    (msg ? msgHtml(msg, c.relPath, hrefFor) : "") +
    (answerable(c) || s.sending[k] ? "" : unsentHtml(k, c.viewerAnswer?.body)) +
    (s.open === k ? `<div class="wiki-wi-detail">${bodyHtml(c)}${evidenceHtml(c)}${actionsHtml(c, k, hrefFor(c.relPath))}</div>` : "") +
    `</li>`
  );
}

/** The loaded inbox, for the Respond tab (PR 4): `body` null before it loads or where the wiki has none;
 *  `waiting` true while no load has answered yet; `failed` the last load's failure (a kept `body` is older). */
export function inboxForRespond(): { body: DecisionInboxBody | null; waiting: boolean; failed: string | null } {
  return { body: st?.body ?? null, waiting: !!st && !st.loaded, failed: st?.failed ?? null };
}

/** A close card the reader kept open: the inbox hides it, and so does Respond. */
export function inboxCardKept(c: InboxCard): boolean {
  return c.lane === "close" && isKept(c);
}

/** The notes the reader has typed and not sent, for Respond's batch: a card with one is left out.
 *  The live record of the wiki it was asked for, so a batch still sending sees a note typed meanwhile. */
export function inboxNotes(): (c: Pick<InboxCard, "relPath" | "id">) => boolean {
  const notes = st?.notes ?? {};
  return (c) => !!notes[keyOf(c)]?.trim();
}

/** Read the inbox again (after Respond's batch answers). */
export function reloadInbox(): void {
  if (st) loadInbox(st.url);
}

/** The section's markup, or "" before the inbox has loaded or where it is out of scope. */
export function inboxHtml(hrefFor: (rel: string) => string, now: number): string {
  if (!st) return "";
  const s = st;
  const failed = s.failed ? `<div class="wiki-wi-msg warn" role="status">The inbox couldn’t load: ${esc(s.failed)}.</div>` : "";
  if (!s.body) {
    const said = failed + lostWithoutRow([], hrefFor);
    return said ? `<div class="wiki-wm-section wiki-wi" id="wikiWorkInbox"><div class="wiki-wm-section-title">Decisions</div>${said}</div>` : "";
  }
  const hidden = s.body.cards.filter((c) => c.lane === "close" && isKept(c)).length;
  const cards = s.showKept ? s.body.cards : s.body.cards.filter((c) => c.lane !== "close" || !isKept(c));
  // D1: empty lanes fold into one muted line; the first lane holding cards opens.
  const firstFull = LANES.find(({ lane }) => cards.some((c) => c.lane === lane))?.lane;
  const empty: string[] = [];
  const lanes = LANES.map(({ lane, label, short, hint, open }) => {
    const list = cards.filter((c) => c.lane === lane);
    // The close lane stays while it has a close to report or kept cards to show.
    if (!list.length && !(lane === "close" && (s.closed || hidden))) {
      empty.push(short);
      return "";
    }
    const isOpen = s.laneOpen[lane] ?? (open || lane === firstFull || list.some((c) => keyOf(c) === s.open));
    const rows =
      (list.length ? `<ul class="wiki-wi-rows">${list.map((c) => rowHtml(c, now, hrefFor)).join("")}</ul>` : "") +
      (lane === "close" && s.closed ? `<div class="wiki-wi-msg${s.closed.warn ? " warn" : ""}" role="status">${esc(s.closed.text)}</div>` : "") +
      (lane === "close" && hidden ? `<button class="wiki-wi-btn" data-wi-act="kept">${s.showKept ? "Hide" : "Show"} ${hidden} kept open</button>` : "");
    return `<details class="wiki-wi-lane" data-wi-lane="${lane}"${isOpen ? " open" : ""}><summary class="wiki-wm-lane-title">${label} <span class="wiki-wm-count">${list.length}</span> <span class="wiki-wi-hint">${hint}</span></summary>${rows}</details>`;
  }).join("");
  const emptyLine = empty.length ? `<div class="wiki-wm-empty wiki-wi-empty">Nothing ${empty.join(" · ")}.</div>` : "";
  return `<div class="wiki-wm-section wiki-wi" id="wikiWorkInbox"><div class="wiki-wm-section-title">Decisions · ${cards.length} open</div>${statusHtml(now)}${failed}${lostWithoutRow(cards, hrefFor)}${lanes}${emptyLine}</div>`;
}

async function sendAnswer(c: InboxCard, k: string, choice: string | null, note: string): Promise<void> {
  const s = st!;
  const sent: SentAnswer = { choice, body: note, note: s.notes[k] ?? "", ...(s.picked[k] ? { picked: s.picked[k] } : {}) };
  s.sending[k] = true;
  delete s.msg[k];
  repaint(`${sel(k)} .wiki-wi-row`);
  const reply = await postInboxAnswer({ wiki: s.body!.wiki, relPath: c.relPath, questionId: c.id, choice, body: note, ...(c.questionHash ? { questionHash: c.questionHash } : {}) });
  if (st !== s) return;
  delete s.sending[k];
  const o = answerOutcome(reply);
  if (o.kind === "answered") {
    confirmed(s, k);
    delete s.picked[k];
    delete s.notes[k];
    s.msg[k] = { text: `Answered ${c.id}.`, warn: false, page: false };
  } else if (o.kind === "reworded") {
    // The pick was made against the old wording: the reload shows the new one.
    delete s.picked[k];
    s.msg[k] = { text: `Not saved: ${c.id} was reworded after the inbox loaded. Read the new wording below and answer again.`, warn: true, page: false };
  } else if (o.kind === "already") {
    s.msg[k] = { text: "This card already has your answer from elsewhere: change it on the page.", warn: true, page: true };
  } else if (o.kind === "unknown") {
    replyLost(s, k, c, sent);
  } else {
    s.msg[k] = { text: `Couldn’t save the answer: ${o.error}.`, warn: true, page: false };
  }
  // An earlier try's reply is still lost: this refusal says nothing about that one.
  const open = o.kind !== "unknown" && !!s.lost[k]?.tries;
  if (open) replyLost(s, k, c, sent, o.kind === "already" ? "This card already has your answer." : s.msg[k]!.text);
  repaint(`${sel(k)} .wiki-wi-row`, true);
  if (o.kind !== "unknown" && !open && reply.status >= 200 && reply.status < 500) loadInbox(s.url);
}

async function sendClose(c: InboxCard, k: string, sent: { baseHash: string; rulingHash: string } | null): Promise<void> {
  const s = st!;
  s.sending[k] = true;
  s.closed = null;
  delete s.msg[k];
  repaint(`${sel(k)} .wiki-wi-row`);
  let status = 0;
  let data: { error?: string; lines?: string[]; warnings?: string[]; baseHash?: string; rulingHash?: string; decision?: string } & CommitFields | null = null;
  try {
    const res = await fetch("/api/wiki/decision-inbox/close", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wiki: s.body!.wiki, relPath: c.relPath, questionId: c.id, ...(sent ?? { preview: true }) }),
      signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    });
    status = res.status;
    data = await res.json().catch(() => null);
  } catch {
    status = 0;
  }
  if (st !== s) return;
  delete s.sending[k];
  const ok = status >= 200 && status < 300;
  if (sent && readWriteReply(status, data).kind === "unknown") {
    delete s.preview[k];
    replyLost(s, k, c, null);
    repaint(`${sel(k)} .wiki-wi-row`, true);
    return;
  }
  if (ok && !sent && data?.lines && data.baseHash && data.rulingHash) s.preview[k] = { lines: data.lines, warnings: data.warnings ?? [], baseHash: data.baseHash, rulingHash: data.rulingHash, ev: evidenceKey(c) };
  else {
    delete s.preview[k];
    // A written page whose commit failed says so, as Done and Stale Apply do.
    const uncommitted = uncommittedNote(data ?? {});
    if (ok && s.lost[k]?.tries === null) delete s.lost[k];
    if (ok) s.closed = { text: `Closed ${c.id} (${data?.decision ?? ""}).${uncommitted ? ` ${uncommitted}` : ""}`, warn: uncommitted !== null };
    else s.msg[k] = { text: `Couldn’t close: ${data?.error ?? (status ? `HTTP ${status}` : "the server did not answer")}.`, warn: true, page: status === 409 };
  }
  const open = !ok && !!sent && s.lost[k]?.tries === null;
  if (open) replyLost(s, k, c, null, s.msg[k]!.text);
  // A closed card's row leaves on the reload: focus its lane.
  repaint(ok && sent ? '[data-wi-lane="close"] > summary' : `${sel(k)} .wiki-wi-row`, true, `${sel(k)} .wiki-wi-row`);
  // A refusal reloads too: the evidence that moved the ruling shows on the row.
  if (sent && !open && status >= 200 && status < 500) loadInbox(s.url);
}

/** The section's clicks, from the card's click handler. True when the click was the inbox's. */
export function handleInboxClick(target: Element, hrefFor: (rel: string) => string): boolean {
  const s = st;
  if (!s?.body || !target.closest("#wikiWorkInbox")) return false;
  const summary = target.closest("[data-wi-lane] > summary");
  if (summary) {
    // Recorded before the browser toggles it: the next paint keeps the reader's choice.
    const d = summary.parentElement as HTMLDetailsElement;
    s.laneOpen[d.getAttribute("data-wi-lane") as InboxLane] = !d.open;
    return true;
  }
  const act = target.closest("[data-wi-act]");
  if (act?.getAttribute("data-wi-act") === "kept") {
    s.showKept = !s.showKept;
    repaint();
    return true;
  }
  if (act?.getAttribute("data-wi-act") === "tri-run") {
    if (s.status && !s.running && !runNowBlocked(s.status.pass)) void sendRun();
    return true;
  }
  if (act?.getAttribute("data-wi-act") === "tri-details") {
    s.statusOpen = !s.statusOpen;
    repaint('[data-wi-act="tri-details"]');
    return true;
  }
  const k = target.closest("[data-wi-key]")?.getAttribute("data-wi-key");
  const c = k ? s.body.cards.find((x) => keyOf(x) === k) : undefined;
  const press = c?.pictureLanguage ? target.closest("section.qp :is(.qp-tick, .qt-pick, [data-qp-need])") : null;
  if (c && press) {
    pressPicture(c, press);
    return true;
  }
  if (!act || !k || !c) return false;
  switch (act.getAttribute("data-wi-act")) {
    case "row":
      s.open = s.open === k ? null : k;
      repaint(`${sel(k)} .wiki-wi-row`);
      break;
    case "pick": {
      const ch = act.getAttribute("data-wi-choice") ?? "";
      s.picked[k] = s.picked[k] === ch ? "" : ch;
      const pkg = packageOf(c);
      if (s.picked[k] && pkg && s.notes[k]) s.notes[k] = withoutMix(pkg, s.notes[k]);
      repaint(`${sel(k)} [data-wi-choice="${CSS.escape(ch)}"]`);
      break;
    }
    case "answer":
      if (canAnswer(k)) {
        const pkg = packageOf(c);
        const draft = { choice: s.picked[k] || null, body: s.notes[k] ?? "" };
        void sendAnswer(c, k, pkg ? openDraft(pkg, draft).choice : draft.choice, pkg ? savedText(pkg, draft.body) : draft.body);
      }
      break;
    case "preview":
      if (!s.sending[k]) void sendClose(c, k, null);
      break;
    case "close":
      if (!s.sending[k] && s.preview[k]) void sendClose(c, k, { baseHash: s.preview[k].baseHash, rulingHash: s.preview[k].rulingHash });
      break;
    case "cancel":
      delete s.preview[k];
      repaint(`${sel(k)} .wiki-wi-row`);
      break;
    case "keep":
    case "unkeep":
      setKept(c, act.getAttribute("data-wi-act") === "keep");
      // «Still open» is the reader's own answer to a close that may have failed.
      if (s.lost[k]?.tries === null) {
        delete s.lost[k];
        delete s.msg[k];
      }
      if (s.open === k && !s.showKept) s.open = null;
      // The row may be gone now: focus its lane.
      repaint(s.showKept ? `${sel(k)} .wiki-wi-row` : '[data-wi-lane="close"] > summary');
      break;
    case "take":
      if (c.recommendation && !s.sending[k]) {
        // The letter is the answer: a mix line in the note would say another one.
        const pkg = packageOf(c);
        const note = s.notes[k] ?? "";
        void sendAnswer(c, k, c.recommendation, pkg ? withoutMix(pkg, note) : note);
      }
      break;
    case "copy": {
      // WebKit does not focus a button on a click, and `done` moves focus only from the button.
      (act as HTMLElement).focus({ preventScroll: true });
      const url = new URL(hrefFor(c.relPath), location.href).href;
      const done = (ok: boolean) => {
        s.msg[k] = ok ? { text: "Link copied.", warn: false, page: false } : { text: `Couldn’t copy: ${url}`, warn: true, page: false };
        repaint(`${sel(k)} [data-wi-act="copy"]`, true);
      };
      navigator.clipboard?.writeText(url).then(() => done(true), () => done(false)) ?? done(false);
      break;
    }
    default:
      return false;
  }
  return true;
}
