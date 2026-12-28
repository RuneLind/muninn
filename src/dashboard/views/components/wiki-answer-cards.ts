/// <reference lib="dom" />
/**
 * The answer card's DOM half (answer cards PR 3): hydrates every answerable
 * `<Question>` card the server rendered with its answers, the composer, Edit
 * and the log fold. The pure half is `wiki-answer-card-model.ts`.
 *
 * The controls key on the page payload's own `answers.answerable` flag and the
 * card's `data-wiki-answerable` (D14), never on `wikiToolsRegistered` or the
 * read-only selectors: a wiki outside `WIKI_ANSWER_WIKIS`, or a viewer whose
 * zone does not admit the answer routes, gets no `answers` field, and this
 * module then neither fetches nor renders anything.
 *
 * State lives in a per-card record, never in the DOM. Four rules keep a card
 * honest while answers load and save around it:
 * - only the NEWEST answers request paints (`loadSeq`), so two reloads that
 *   return in reverse order cannot leave the older list on screen;
 * - a reload repaints only the cards whose data changed; a repaint puts
 *   focus, caret and selection back on the control it replaced, nested ones
 *   (the edit form inside the answers) included, puts it on the card when
 *   that control is gone or disabled, leaves focus anywhere else alone, and
 *   keeps every open log fold;
 * - an edit is based on the version the reader clicked Edit on, captured then
 *   — never on whatever a later reload put in the list, which would turn a
 *   stale edit into a silent overwrite instead of a 409;
 * - a card is repainted the moment its POST settles, whatever the reload does.
 *
 * A card whose table is drawn as boxes (`question-table-view.ts`) shows what is
 * chosen from the same record: `answerPicture` is the one place that says
 * which box is marked and whether a click counts, and `syncPicture` paints it
 * after every change to the form or the answers, in place, so focus stays.
 * In a package the boxes have rows to tick as well, and a mix that is no answer
 * is the first line of the text (`question-package.ts`). The form never holds
 * both a letter and such a line, however either got there: the box could then
 * say one thing and the form another. A double click on a row's words selects
 * a word and changes nothing. A key typed in front of the line or in it would
 * make it ordinary text, so when the text field gets focus by keyboard or by
 * script, `placeCaret` moves a caret nobody put there to the text after it.
 *
 * An admin (the page's `canExport`) gets a Redact control on each answer, with
 * an inline two-step confirm held on the card record (PR 5).
 */
import {
  DEFAULT_QUESTION_LANGUAGE,
  parseQuestionLanguage,
  questionLabels,
  type QuestionLabels,
  type QuestionLanguage,
} from "../../../format/question-labels.ts";
import {
  mixRows,
  NO_ANSWER,
  openDraft,
  savedText,
  toggleRow,
  withoutMix,
  type AnswerDraft,
  type QuestionPackage,
} from "../../../format/question-package.ts";
import { codePointLength, parseChoices, QUESTION_ANSWER_MAX } from "../../../format/question.ts";
import {
  alreadyAnsweredOf,
  answerItemHtml,
  carryFieldsFor,
  cardDisplayState,
  composerCanSave,
  composerHtml,
  draftChoiceFor,
  isVersionConflict,
  mergeSavedAnswer,
  overCapText,
  redactErrorText,
  rememberCarryTokens,
  saveErrorOf,
  savedAnswerOf,
  statePillText,
  unexportedCount,
  type AnswerWire,
  type CardServerState,
} from "./wiki-answer-card-model.ts";
import { escHtml as esc } from "./escape.ts";
import { WIKI_PANEL_OUT_ATTR, wikiPanelFlag } from "./wiki-panel-mode.ts";
import { focusTick, markAnswer, paintPackage, readPackage } from "./wiki-package-picture.ts";

/** What `/api/wiki/page` says about answers on this wiki (absent ⇒ none). */
export interface PageAnswersInfo {
  answerable: boolean;
  canExport?: boolean;
}

/** What a caller (PR 4's export button) holds on to after hydrating. */
export interface AnswerCardsHandle {
  /** Every answer on the page, as the last load or save left it. */
  answers(): readonly AnswerWire[];
  /** Answers the export has not copied yet, redacted ones excluded. */
  unexportedCount(): number;
  /** A load has succeeded at least once (the first one notifies `onChange`). */
  loaded(): boolean;
  /** Load the answers again and repaint the cards whose data changed. */
  refresh(): Promise<void>;
  /** Called after every change to `answers()`. Returns the unsubscribe. */
  onChange(cb: () => void): () => void;
}

/** The answer an edit is made from, captured when Edit is clicked. */
interface EditBase {
  answerId: string;
  version: number;
}

interface CardUi {
  section: HTMLElement;
  questionId: string;
  /** The rendered wording's hash (`data-question-hash`): a save names it, and
   *  the route refuses it with 409 question_changed once the page moved. */
  questionHash: string | null;
  server: CardServerState;
  lang: QuestionLanguage;
  L: QuestionLabels;
  choices: string[];
  /** The rows and prices behind «Choose a package», when the card draws one. */
  pkg: QuestionPackage | null;
  editing: EditBase | null;
  choice: string | null;
  body: string;
  sending: boolean;
  /** The viewer's live answer a refused save named, not on screen yet at that
   *  version. The load that lists it makes the draft its edit
   *  ({@link adoptDraft}), however many loads fail before it. While `waiting`
   *  the form stays as off as while the save was out; a failed load gives it
   *  back ({@link giveFormsBack}). `editing` is null meanwhile. */
  adopting: (EditBase & { waiting: boolean }) | null;
  /** `why`: the technical reason, as the line's hover. */
  message: { text: string; kind: "error" | "warn"; retry?: boolean; why?: string } | null;
  /** A 409 asked for the newer version: move `editing` onto it on the next load. */
  rebaseOnLoad: boolean;
  /** The draft in the new-answer composer was carried from an editor whose
   *  answer is gone: the composer stays, and no Edit is offered, until it is
   *  saved or cancelled — an Edit click would overwrite it. */
  carried: boolean;
  /** The gone answer a carried draft came from: its carry token goes with the
   *  save, so the draft saves as a new answer beside another one. */
  carriedFrom: string | null;
  /** Answer ids whose log fold the reader has open. */
  openLogs: Set<string>;
  /** In the chat's source panel: the card and its answers are shown, and nothing can be answered. */
  readOnly: boolean;
  /** The viewer may redact (an admin: the page's `canExport`). */
  canRedact: boolean;
  /** The answer whose Redact confirm is open, and whether its request is out. */
  redact: { answerId: string; working: boolean } | null;
  /** What the last paint rendered from, so an unchanged card is left alone. */
  paintedKey: string | null;
  /** The text field got focus by keyboard or script: {@link placeCaret} is owed. */
  arrived: boolean;
  /** Where the person's own caret is in the text field while focus is elsewhere. */
  ownCaret: { start: number; end: number } | null;
}

interface CardsCtx {
  wiki: string;
  relPath: string;
  answers: AnswerWire[];
  /** A load has succeeded at least once. */
  loaded: boolean;
  cards: CardUi[];
  fetchFn: typeof fetch;
  /** The newest answers request issued; only its response paints. */
  loadSeq: number;
  listeners: Set<() => void>;
  /** Every carry token a load has listed, kept after its answer is gone. */
  carryTokens: Map<string, string>;
}

type LoadResult = "ok" | "failed" | "off" | "stale";

/** Marks a card section this module wired, so a second call never wires it twice. */
export const ANSWER_CARD_WIRED_ATTR = "data-answer-cards";
const handles = new WeakMap<Element, AnswerCardsHandle>();

const serverStateOf = (raw: string | null): CardServerState =>
  raw === "open" || raw === "closed" || raw === "decided" ? raw : "none";

/**
 * Hydrate the answerable cards under `root` and return a handle on them. Null —
 * and no fetch — when the page payload carries no `answers` flag or no card is
 * answerable. Idempotent: cards already wired are skipped, and a call that
 * finds only those returns their existing handle.
 */
export function enhanceAnswerCards(
  root: HTMLElement,
  info: PageAnswersInfo | undefined,
  opts: { wiki: string; relPath: string; fetchFn?: typeof fetch },
): AnswerCardsHandle | null {
  if (!info?.answerable || !opts.wiki || !opts.relPath) return null;
  const sections = Array.from(
    root.querySelectorAll<HTMLElement>('section.question[data-wiki-answerable="true"][data-question-id]'),
  );
  if (sections.length === 0) return null;
  const fresh = sections.filter((s) => !s.hasAttribute(ANSWER_CARD_WIRED_ATTR));
  if (fresh.length === 0) return handles.get(sections[0]!) ?? null;

  const ctx: CardsCtx = {
    wiki: opts.wiki,
    relPath: opts.relPath,
    answers: [],
    loaded: false,
    cards: [],
    fetchFn: opts.fetchFn ?? fetch.bind(globalThis),
    loadSeq: 0,
    listeners: new Set(),
    carryTokens: new Map(),
  };
  const handle: AnswerCardsHandle = {
    answers: () => ctx.answers,
    unexportedCount: () => unexportedCount(ctx.answers),
    loaded: () => ctx.loaded,
    refresh: async () => {
      const r = await loadAnswers(ctx);
      if (r === "failed" && !ctx.loaded) showLoadError(ctx);
    },
    onChange: (cb) => {
      ctx.listeners.add(cb);
      return () => ctx.listeners.delete(cb);
    },
  };
  for (const section of fresh) {
    section.setAttribute(ANSWER_CARD_WIRED_ATTR, "wired");
    // Focusable from code only: where focus goes when the control it was on
    // is gone after a repaint.
    if (!section.hasAttribute("tabindex")) section.setAttribute("tabindex", "-1");
    const lang = parseQuestionLanguage(section.getAttribute("data-question-lang") ?? DEFAULT_QUESTION_LANGUAGE).language;
    const ui: CardUi = {
      section,
      questionId: section.getAttribute("data-question-id") ?? "",
      questionHash: section.getAttribute("data-question-hash"),
      server: serverStateOf(section.getAttribute("data-question-state")),
      lang,
      L: questionLabels(lang),
      choices: parseChoices(section.getAttribute("data-question-choices") ?? undefined),
      pkg: readPackage(pictureOf(section)),
      editing: null,
      choice: null,
      body: "",
      sending: false,
      adopting: null,
      message: null,
      rebaseOnLoad: false,
      carried: false,
      carriedFrom: null,
      openLogs: new Set(),
      readOnly: wikiPanelFlag(),
      canRedact: info.canExport === true && !wikiPanelFlag(),
      redact: null,
      paintedKey: null,
      arrived: false,
      ownCaret: null,
    };
    ctx.cards.push(ui);
    handles.set(section, handle);
    wireCard(ctx, ui);
    if (ui.readOnly && ui.server === "open") {
      const href = `/wiki?wiki=${encodeURIComponent(ctx.wiki)}&relPath=${encodeURIComponent(ctx.relPath)}${section.id ? `#${encodeURIComponent(section.id)}` : ""}`;
      section.insertAdjacentHTML("beforeend", `<p class="q-elsewhere"><a href="${esc(href)}" target="_blank" ${WIKI_PANEL_OUT_ATTR}>${esc(ui.L.composer.elsewhere)}</a></p>`);
    }
  }
  void handle.refresh();
  return handle;
}

function notify(ctx: CardsCtx): void {
  for (const cb of ctx.listeners) {
    try {
      cb();
    } catch {
      /* a listener's failure is its own */
    }
  }
}

async function loadAnswers(ctx: CardsCtx): Promise<LoadResult> {
  const seq = ++ctx.loadSeq;
  const url =
    `/api/wiki/answers?wiki=${encodeURIComponent(ctx.wiki)}` +
    `&relPath=${encodeURIComponent(ctx.relPath)}&versions=1`;
  let data: { answerable?: boolean; answers?: AnswerWire[] };
  try {
    const res = await ctx.fetchFn(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as typeof data;
  } catch {
    if (seq !== ctx.loadSeq) return "stale";
    giveFormsBack(ctx);
    return "failed";
  }
  // A newer request was issued while this one was out: its answer is the
  // newer list, so this one paints nothing.
  if (seq !== ctx.loadSeq) return "stale";
  // A wiki the route says takes no answers: leave the cards as they are.
  if (data.answerable === false) {
    giveFormsBack(ctx);
    return "off";
  }
  ctx.answers = Array.isArray(data.answers) ? data.answers : [];
  rememberCarryTokens(ctx.carryTokens, ctx.answers);
  ctx.loaded = true;
  for (const ui of ctx.cards) {
    if (ui.message?.retry) ui.message = null;
    if (ui.rebaseOnLoad) rebaseEdit(ctx, ui);
    if (ui.adopting) adoptDraft(ctx, ui, ui.adopting);
    paint(ctx, ui);
  }
  notify(ctx);
  return "ok";
}

/** After a 409: base the reader's edit on the newer version now on screen. */
function rebaseEdit(ctx: CardsCtx, ui: CardUi): void {
  ui.rebaseOnLoad = false;
  const base = ui.editing;
  const latest = base ? ctx.answers.find((a) => a.answerId === base.answerId) : undefined;
  if (base && latest && latest.version > base.version) ui.editing = { answerId: base.answerId, version: latest.version };
  ui.message = { text: ui.L.composer.conflict, kind: "warn" };
}

/** The draft becomes an edit of the viewer's live answer, text and choice kept,
 *  based on the version now on screen; a new answer's when that one is gone. */
function adoptDraft(ctx: CardsCtx, ui: CardUi, named: EditBase): void {
  ui.adopting = null;
  const listed = ctx.answers.find((a) => a.answerId === named.answerId);
  if (!listed || listed.redacted) return carryDraft(ui, named.answerId);
  ui.editing = { answerId: listed.answerId, version: listed.version };
  ui.carried = false;
  ui.carriedFrom = null;
  ui.message = { text: ui.L.composer.alreadyAnswered, kind: "warn" };
}

/** The answer the draft was an edit of is gone: it moves to the new-answer composer. */
function carryDraft(ui: CardUi, from: string): void {
  ui.editing = null;
  ui.rebaseOnLoad = false;
  ui.carried = true;
  ui.carriedFrom = from;
  ui.message = { text: ui.L.composer.editGone, kind: "warn" };
}

/** The load a refused save waited for brought no list: the form can be changed
 *  again, with a Retry, and its draft is still owed to the answer named. */
function giveFormsBack(ctx: CardsCtx): void {
  for (const ui of ctx.cards) {
    if (!ui.adopting?.waiting) continue;
    ui.adopting.waiting = false;
    ui.message = { text: `${ui.L.composer.alreadyAnswered} ${ui.L.composer.loadFailed}`, kind: "warn", retry: true };
    paint(ctx, ui, true);
  }
}

/** The first load failed: the cards stay read-only, and one quiet line says why. */
function showLoadError(ctx: CardsCtx): void {
  for (const ui of ctx.cards) {
    if (!ui.section.isConnected) continue;
    ui.section.querySelector(":scope > .q-answers-error")?.remove();
    ui.section.insertAdjacentHTML("beforeend", `<p class="q-note q-answers-error">${esc(ui.L.composer.loadFailed)}</p>`);
  }
}

const answersFor = (ctx: CardsCtx, ui: CardUi) =>
  ctx.answers
    .filter((a) => a.questionId === ui.questionId)
    .sort((a, b) => a.firstCreatedAt - b.firstCreatedAt);

/** Where focus is in a card, as a key a repaint can find again. */
function focusKeyOf(section: HTMLElement, el: Element): string | null {
  if (isText(el)) return "text";
  if (el instanceof HTMLInputElement && el.type === "radio") return `radio:${el.value}`;
  if (el instanceof HTMLButtonElement) {
    if (el.classList.contains("q-edit")) return `edit:${el.getAttribute("data-answer-id") ?? ""}`;
    for (const cls of ["q-redact", "q-redact-yes", "q-redact-no"]) {
      if (el.classList.contains(cls)) return `${cls}:${el.getAttribute("data-answer-id") ?? ""}`;
    }
    for (const cls of ["q-save", "q-cancel", "q-retry", "q-clear-choice"]) if (el.classList.contains(cls)) return cls;
  }
  if (el.tagName === "SUMMARY") {
    const log = el.closest("details.q-log");
    if (log) return `log:${log.getAttribute("data-answer-id") ?? ""}`;
  }
  return null;
}

interface FocusMark {
  key: string;
  start: number | null;
  end: number | null;
}

/** The parts of a card `renderCard` removes and rebuilds. An edit form sits
 *  INSIDE `.q-answers`, so a part can be nested in another. */
const REPAINTED_PARTS = ".q-answers, .q-composer, .q-msg, .q-answers-error";

/** Focus inside a part the repaint replaces, at any depth, or null: focus on
 *  the question text, the id or decision link, or the card itself survives the
 *  repaint untouched. */
function captureFocus(section: HTMLElement): FocusMark | null {
  const el = document.activeElement;
  if (!el || !section.contains(el)) return null;
  if (!el.closest(REPAINTED_PARTS)) return null;
  const key = focusKeyOf(section, el) ?? "section";
  const text = el instanceof HTMLTextAreaElement ? el : null;
  return { key, start: text ? text.selectionStart : null, end: text ? text.selectionEnd : null };
}

function restoreFocus(ui: CardUi, mark: FocusMark | null): void {
  if (!mark) return;
  const { section } = ui;
  if (mark.key !== "section") {
    const target = Array.from(
      section.querySelectorAll<HTMLElement>("textarea.q-text, input[type=radio], button, details.q-log > summary"),
    ).find((el) => focusKeyOf(section, el) === mark.key);
    if (target && !(target as HTMLButtonElement | HTMLInputElement).disabled && !target.hidden) {
      target.focus({ preventScroll: true });
      if (target instanceof HTMLTextAreaElement && mark.start !== null) {
        target.setSelectionRange(mark.start, mark.end ?? mark.start);
        ui.ownCaret = { start: mark.start, end: mark.end ?? mark.start };
      }
      return;
    }
  }
  // The control focus was on is gone, or disabled while a save is out: the
  // card holds it.
  section.focus({ preventScroll: true });
}

/** The form cannot be changed: a save is out, or waits for the list after it. */
const formBusy = (ui: CardUi) => ui.sending || ui.adopting?.waiting === true;

/** The form holds a draft whatever the list says: it stays, and no Edit is
 *  offered, since one would put a saved text over it. */
const holdsDraft = (ui: CardUi) => ui.editing !== null || ui.carried || ui.adopting !== null;

/** The card shows its form: a draft it holds, or a viewer with no answer yet,
 *  on an open card. */
const formShown = (ui: CardUi, answers: readonly AnswerWire[]) =>
  ui.server === "open" && !ui.readOnly && (holdsDraft(ui) || !answers.some((a) => a.mine));

/** The picture of a card's answer table, or null. */
const pictureOf = (section: HTMLElement) => section.querySelector<HTMLElement>(":scope > .q-body section.qt");

/** Which answer the picture reads, whether it is a saved one, and whether a
 *  click in the picture changes the form: the form while it is shown, else the
 *  viewer's newest saved answer, and nothing before the answers have loaded. */
function answerPicture(ctx: CardsCtx, ui: CardUi): AnswerDraft & { saved: boolean; live: boolean } {
  if (!ctx.loaded) return { ...NO_ANSWER, saved: false, live: false };
  const answers = answersFor(ctx, ui);
  if (formShown(ui, answers)) return { choice: ui.choice, body: ui.body, saved: false, live: !formBusy(ui) };
  const mine = answers.filter((a) => a.mine && !a.redacted).sort((a, b) => b.createdAt - a.createdAt)[0];
  return { choice: mine?.choice ?? null, body: mine?.body ?? "", saved: true, live: false };
}

/** Draw {@link answerPicture} on the card's boxes, in place. */
function syncPicture(ctx: CardsCtx, ui: CardUi): void {
  const picture = pictureOf(ui.section);
  if (!picture) return;
  const { saved, live, ...answer } = answerPicture(ctx, ui);
  const choice = ui.pkg ? paintPackage(picture, ui.pkg, answer, live, ui.lang) : answer.choice;
  picture.classList.toggle("qt-live", live);
  markAnswer(picture, choice, live, saved ? ui.L.compare.yourAnswer : ui.L.compare.yourChoice);
  const hint = picture.querySelector<HTMLElement>(".qt-hint");
  if (!hint) return;
  hint.hidden = !live;
  // A row adds its name to the text: a text that got too long is said here too.
  if (ui.pkg) hint.textContent = overCapText(ui.body, ui.L) || ui.L.package.hint;
}

/** How much of a text is the own-mix lines it starts with, line breaks included. */
const mixLength = (pkg: QuestionPackage, body: string) => body.length - withoutMix(pkg, body).length;

const isText = (el: unknown): el is HTMLTextAreaElement => el instanceof HTMLTextAreaElement && el.classList.contains("q-text");

/** Put an answer in the form: the radios and the text. Only the own-mix lines at
 *  its start ever change, so a caret in the text after them stays by the same
 *  letter, and one in those lines moves to the text after them. Measured on the
 *  field's own value: it turns `\r\n` into `\n`. */
function setForm(ctx: CardsCtx, ui: CardUi, { choice, body }: AnswerDraft): void {
  ui.choice = choice;
  checkRadios(ui);
  const text = ui.section.querySelector<HTMLTextAreaElement>("form.q-composer textarea.q-text");
  if (text && ui.pkg) {
    const { selectionStart, selectionEnd, scrollTop } = text;
    const was = mixLength(ui.pkg, text.value);
    text.value = body;
    const now = mixLength(ui.pkg, text.value);
    if (was > 0 || now > 0) {
      const moved = (at: number) => now + Math.max(0, at - was);
      text.setSelectionRange(moved(selectionStart), moved(selectionEnd));
      text.scrollTop = scrollTop;
      ui.ownCaret = null;
    }
  }
  ui.body = body;
  syncComposer(ctx, ui);
}

/** The text field got focus by keyboard or script: a caret in or before the
 *  own-mix lines goes to the text after them, on a line of its own, unless it is
 *  where the person left it. A click in the field places the caret itself. */
function placeCaret(ctx: CardsCtx, ui: CardUi): void {
  if (!ui.arrived) return;
  ui.arrived = false;
  const text = document.activeElement;
  if (!ui.pkg || !isText(text) || !ui.section.contains(text)) return;
  const { selectionStart: start, selectionEnd: end, selectionDirection } = text;
  const form = openDraft(ui.pkg, { choice: ui.choice, body: text.value });
  if (start >= mixLength(ui.pkg, form.body)) return;
  const own = ui.ownCaret?.start === start && ui.ownCaret.end === end;
  setForm(ctx, ui, form);
  if (own) text.setSelectionRange(start, end, selectionDirection);
}

const checkRadios = (ui: CardUi) =>
  ui.section.querySelectorAll<HTMLInputElement>("form.q-composer input[type=radio]").forEach((r) => (r.checked = r.value === ui.choice));

/** The typed text without an own mix: what is left when an answer is picked, or
 *  the choice cleared. */
const ownText = (ui: CardUi) => (ui.pkg ? withoutMix(ui.pkg, ui.body) : ui.body);

const hasMix = (ui: CardUi) => ui.pkg !== null && mixRows(ui.pkg, ui.body) !== null;

/** A press that moved further than this, in CSS px, was a drag and not a click. */
const DRAG_PX = 4;

/** What a click means: the answer's box or the row under it, unless the click was
 *  on a link or another control in it (an explained term is one: a tap shows its
 *  definition), or `dragged` a text selection there. A selection alone says
 *  nothing: an older one is still there when Chromium fires `click`. */
function clickedPart(target: HTMLElement, dragged: boolean): HTMLElement | null {
  const box = target.closest<HTMLElement>(".qt-answer, [data-qp-row]");
  if (!box) return null;
  const control = target.closest("a, button, summary, input, [data-fact], .gl-mark");
  if (control && box.contains(control) && !control.matches(".qt-pick, .qp-tick")) return null;
  const sel = dragged && !control ? box.ownerDocument.getSelection() : null;
  if (sel && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(box)) return null;
  return box;
}

/** A press on a row's words, and not on its tick button. */
const onRowWords = (target: Element) => target.closest("[data-qp-row]") !== null && target.closest(".qp-tick") === null;

/** Repaint a card from its state. Unless `force`, a card whose answers and
 *  draft state are what it last painted from is left alone. */
function paint(ctx: CardsCtx, ui: CardUi, force = false): void {
  if (!ui.section.isConnected) return;
  const answers = answersFor(ctx, ui);
  // A confirm whose answer is redacted or gone has nothing left to redact.
  const target = ui.redact;
  if (target && !target.working && !answers.some((a) => a.answerId === target.answerId && !a.redacted)) ui.redact = null;
  // An editor on an answer now redacted closes, its draft discarded: the
  // draft is the text the admin removed, and saving it is a 409.
  const edited = ui.editing;
  if (edited && answers.some((a) => a.answerId === edited.answerId && a.redacted)) resetDraft(ui);
  // An editor on an answer now GONE (the retention sweep deleted it, or any
  // other cause) has nothing to edit: its draft moves into the new-answer
  // composer, kept, with a line saying why. Only from a loaded list, and
  // never mid-save — the list is what says the answer is gone.
  const editingNow = ui.editing;
  if (editingNow && ctx.loaded && !ui.sending && !answers.some((a) => a.answerId === editingNow.answerId)) {
    carryDraft(ui, editingNow.answerId);
  }
  const key = JSON.stringify([answers, ui.editing, ui.sending, ui.message, ui.server, ui.redact]);
  if (!force && key === ui.paintedKey) return syncPicture(ctx, ui);
  placeCaret(ctx, ui);
  const mark = captureFocus(ui.section);
  renderCard(ui, answers);
  ui.paintedKey = key;
  syncPicture(ctx, ui);
  restoreFocus(ui, mark);
}

function renderCard(ui: CardUi, answers: AnswerWire[]): void {
  const { section, L } = ui;
  if (ui.pkg) ({ choice: ui.choice, body: ui.body } = openDraft(ui.pkg, ui));
  const state = cardDisplayState(ui.server, answers);
  section.setAttribute("data-answer-state", state);
  section.classList.toggle("q-answered", state === "answered");
  section.classList.toggle("q-copied", state === "copied");
  // The server's state class and attribute, kept in step once a save's 409
  // closed the card.
  section.classList.toggle("q-open", ui.server === "open");
  section.classList.toggle("q-closed", ui.server === "closed");
  if (ui.server !== "none") section.setAttribute("data-question-state", ui.server);
  const pill = statePillText(state, L);
  const pillEl = section.querySelector<HTMLElement>(":scope > .q-head > .q-state");
  if (pill !== null && pillEl) pillEl.textContent = pill;

  // Idempotent: drop what an earlier render injected.
  section
    .querySelectorAll(":scope > .q-answers, :scope > .q-composer, :scope > .q-msg, :scope > .q-answers-error, :scope > .q-head > .q-new")
    .forEach((el) => el.remove());

  const open = ui.server === "open";
  // A closed card keeps its answers on screen; the ones not yet copied are
  // what the export still has to find.
  const fresh = unexportedCount(answers);
  if (!open && fresh > 0) {
    section.querySelector(":scope > .q-head")?.insertAdjacentHTML("beforeend", `<span class="q-new">${esc(L.newBadge(fresh))}</span>`);
  }
  const editingId = open ? (ui.editing?.answerId ?? null) : null;
  const items = answers
    .map(
      (a) =>
        answerItemHtml(a, L, ui.lang, open && !ui.readOnly && a.mine && !a.redacted && !holdsDraft(ui) && !redactingNow(ui, a.answerId), ui.openLogs.has(a.answerId), {
          // Not beside its own open editor: one control per answer at a time.
          can: ui.canRedact && ui.editing?.answerId !== a.answerId,
          confirming: ui.redact?.answerId === a.answerId,
          working: ui.redact?.answerId === a.answerId && ui.redact.working,
        }, ui.choices) +
        // The editor sits under the answer it edits, so a 409 shows the newer
        // version above the reader's own text.
        (a.answerId === editingId ? composerHtml(composerView(ui), L) : ""),
    )
    .join("");
  let html = items ? `<div class="q-answers">${items}</div>` : "";
  // The viewer composes a new answer until they have one; after that they edit
  // it. A carried draft keeps its composer whatever else the viewer has.
  if (ui.editing === null && formShown(ui, answers)) html += composerHtml(composerView(ui), L);
  if (ui.message) {
    const retry = ui.message.retry ? ` <button type="button" class="q-retry">${esc(L.composer.retry)}</button>` : "";
    html += `<p class="q-msg q-msg-${ui.message.kind}" role="${ui.message.kind === "error" ? "alert" : "status"}"${ui.message.why ? ` title="${esc(ui.message.why)}"` : ""}>${esc(ui.message.text)}${retry}</p>`;
  }
  section.insertAdjacentHTML("beforeend", html);
  // `.value`, not the escaped text node: a textarea's markup drops a leading newline.
  const text = section.querySelector<HTMLTextAreaElement>("textarea.q-text");
  if (text) text.value = ui.body;
  // A caret in the field before this one says nothing about this one.
  ui.ownCaret = null;
}

/** A redact of this answer is out: it offers no Edit until the redact settles. */
const redactingNow = (ui: CardUi, answerId: string) => ui.redact?.working === true && ui.redact.answerId === answerId;

const composerView = (ui: CardUi) => ({
  questionId: ui.questionId,
  choices: ui.choices,
  editing: ui.editing?.answerId ?? null,
  choice: ui.choice,
  body: ui.body,
  mix: hasMix(ui),
  sending: formBusy(ui),
  carried: ui.carried,
});

/** Refresh the counter, the over-cap line, Clear choice, Save and the picture
 *  in place, so typing keeps focus. */
function syncComposer(ctx: CardsCtx, ui: CardUi): void {
  syncPicture(ctx, ui);
  const form = ui.section.querySelector<HTMLFormElement>("form.q-composer");
  if (!form) return;
  const len = codePointLength(ui.body);
  const count = form.querySelector<HTMLElement>(".q-count");
  if (count) {
    count.textContent = `${len} / ${QUESTION_ANSWER_MAX}`;
    count.classList.toggle("q-count-over", len > QUESTION_ANSWER_MAX);
  }
  const over = form.querySelector<HTMLElement>(".q-over");
  if (over) {
    const text = overCapText(ui.body, ui.L);
    over.textContent = text;
    over.hidden = text === "";
  }
  const clear = form.querySelector<HTMLButtonElement>("button.q-clear-choice");
  if (clear) clear.hidden = ui.choice === null && !hasMix(ui);
  const save = form.querySelector<HTMLButtonElement>("button.q-save");
  if (save) save.disabled = formBusy(ui) || !composerCanSave(ui.choice, ui.body);
}

/** Focus the `cls` button of one answer, else the card. */
function focusButton(ui: CardUi, cls: string, answerId: string): void {
  const btn = Array.from(ui.section.querySelectorAll<HTMLButtonElement>(`button.${cls}`)).find(
    (b) => b.getAttribute("data-answer-id") === answerId,
  );
  (btn ?? ui.section).focus({ preventScroll: true });
}

/** The answer as a redact leaves it, every version emptied. */
function redactedCopy(a: AnswerWire): AnswerWire {
  return {
    ...a,
    body: "",
    choice: null,
    redacted: true,
    ...(a.earlier ? { earlier: a.earlier.map((v) => ({ ...v, body: "", choice: null, redacted: true })) } : {}),
  };
}

/** An admin's confirmed Redact: one POST, then the answers again. The card is
 *  repainted the moment the POST settles, as a save's is. */
async function redact(ctx: CardsCtx, ui: CardUi, answerId: string): Promise<void> {
  ui.redact = { answerId, working: true };
  paint(ctx, ui, true);
  let status = 0;
  let data: unknown = null;
  try {
    const res = await ctx.fetchFn("/api/wiki/answers/redact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerId }),
    });
    status = res.status;
    data = await res.json().catch(() => null);
  } catch {
    status = 0;
  }
  ui.redact = null;
  const moveFocus = focusIsHereOrNowhere(ui);
  if (status >= 200 && status < 300) {
    ctx.answers = ctx.answers.map((a) => (a.answerId === answerId ? redactedCopy(a) : a));
    notify(ctx);
    paint(ctx, ui, true);
    // Its Redact… is gone: the card holds focus, the repaint rule.
    if (moveFocus) ui.section.focus({ preventScroll: true });
    const r = await loadAnswers(ctx);
    if (r === "failed" || r === "off") {
      ui.message = { text: ui.L.redact.reloadFailed, kind: "warn", retry: true };
      paint(ctx, ui, true);
    }
    return;
  }
  ui.message = { text: redactErrorText(status, data, ui.L), kind: "error" };
  paint(ctx, ui, true);
  if (moveFocus) focusButton(ui, "q-redact", answerId);
  // The answer is gone: load the answers again, so the card stops showing it
  // with a Redact… that can only 404 again. The message stays (no retry).
  if (status === 404) await loadAnswers(ctx);
}

function focusEdit(ui: CardUi, answerId: string | null): void {
  const edit = answerId
    ? Array.from(ui.section.querySelectorAll<HTMLButtonElement>("button.q-edit")).find(
        (b) => b.getAttribute("data-answer-id") === answerId,
      )
    : undefined;
  (edit ?? ui.section).focus({ preventScroll: true });
}

/** Focus is in this card, or nowhere: moving it will not take it from
 *  somewhere the reader went meanwhile. */
function focusIsHereOrNowhere(ui: CardUi): boolean {
  const el = document.activeElement;
  return !el || el === document.body || ui.section.contains(el);
}

function wireCard(ctx: CardsCtx, ui: CardUi): void {
  const { section } = ui;
  section.addEventListener("input", (e) => {
    const t = e.target;
    if (isText(t)) {
      ui.body = t.value;
      // A mix typed by hand counts as one made by clicks: it picks no letter.
      if (ui.choice !== null && hasMix(ui)) {
        ui.choice = null;
        checkRadios(ui);
      }
      syncComposer(ctx, ui);
    }
  });
  section.addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === "radio" && t.closest("form.q-composer")) {
      setForm(ctx, ui, { choice: t.value, body: ownText(ui) });
    }
  });
  // `toggle` does not bubble: listen in the capture phase.
  section.addEventListener(
    "toggle",
    (e) => {
      const t = e.target as HTMLElement;
      if (!(t instanceof HTMLDetailsElement) || !t.classList.contains("q-log")) return;
      const id = t.getAttribute("data-answer-id") ?? "";
      if (t.open) ui.openLogs.add(id);
      else ui.openLogs.delete(id);
    },
    true,
  );
  // The form before and after the last click on a row's words, until the next
  // press. When that is the second of a double click, which selects a word, it
  // puts the form back; the later clicks of the row do nothing. At the press and
  // not at its click: a press that drags the selection on may get no click.
  // The browser counts presses by place and time alone, so two rows can share a
  // series: a press is a later one only when the press before was on its row.
  let rowClick: { was: AnswerDraft; is: AnswerDraft } | null = null;
  let pressedRow: Element | null = null;
  let sameRow = false;
  const undoRowClick = (e: MouseEvent) => {
    const last = rowClick;
    rowClick = null;
    const target = e.target as Element;
    const row = target.closest("[data-qp-row]");
    sameRow = e.detail > 1 && row === pressedRow;
    pressedRow = row;
    if (!last || !sameRow || !onRowWords(target) || !answerPicture(ctx, ui).live) return;
    if (ui.choice === last.is.choice && ui.body === last.is.body) setForm(ctx, ui, last.was);
  };
  // Where the mouse went down for the next click; none behind a scripted click.
  let press: MouseEvent | null = null;
  // A press ends anywhere on the page, or as a drag or a menu, which send no
  // mouseup. Only one that ends in the card gets its click here, right after:
  // that one is forgotten later, the rest at once (Chromium holds timers back
  // after a mouseup).
  const PRESS_ENDS = ["mouseup", "dragend", "contextmenu"];
  const pressEnded = (e: Event) => {
    const ended = press;
    const forget = () => { if (press === ended) press = null; };
    if (e.type === "mouseup" && section.contains(e.target as Node)) setTimeout(forget);
    else forget();
    for (const type of PRESS_ENDS) document.removeEventListener(type, pressEnded, true);
  };
  section.addEventListener("mousedown", (e) => {
    press = e;
    placeCaret(ctx, ui);
    undoRowClick(e);
    for (const type of PRESS_ENDS) document.addEventListener(type, pressEnded, true);
  });
  // A finger that is down: a long press places the caret and sends no mousedown.
  let touched: EventTarget | null = null;
  section.addEventListener("pointerdown", (e) => { touched = e.pointerType === "mouse" ? null : e.target; });
  for (const type of ["pointerup", "pointercancel"]) section.addEventListener(type, () => { touched = null; });
  section.addEventListener("focusin", (e) => {
    if (!ui.pkg || !isText(e.target) || press?.target === e.target || touched === e.target) return;
    ui.arrived = true;
    // Not at once: on Tab, WebKit puts the caret at 0 after this event. A key or
    // a press that comes before the timer places it first (`keydown`, `mousedown`).
    setTimeout(() => placeCaret(ctx, ui));
  });
  section.addEventListener("focusout", (e) => {
    if (isText(e.target)) ui.ownCaret = { start: e.target.selectionStart, end: e.target.selectionEnd };
  });
  section.addEventListener("click", (e) => {
    const dragged = press !== null && Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) > DRAG_PX;
    press = null;
    const part = clickedPart(e.target as HTMLElement, dragged);
    if (part) {
      if (!answerPicture(ctx, ui).live) return;
      const row = part.getAttribute("data-qp-row");
      if (row === null) setForm(ctx, ui, { choice: part.getAttribute("data-qt-choice"), body: ownText(ui) });
      else if (ui.pkg) {
        const words = onRowWords(e.target as Element);
        if (words && e.detail > 1 && sameRow) return;
        const was = { choice: ui.choice, body: ui.body };
        const is = toggleRow(ui.pkg, ui, Number(row), ui.lang);
        setForm(ctx, ui, is);
        if (words) rowClick = { was, is };
      }
      return;
    }
    const t = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!t || !section.contains(t)) return;
    const need = t.getAttribute("data-qp-need");
    if (need !== null) {
      if (!ui.pkg || !answerPicture(ctx, ui).live) return;
      setForm(ctx, ui, toggleRow(ui.pkg, ui, Number(need), ui.lang));
      // The line and its button are gone: focus goes to the row it ticked.
      focusTick(section, need);
      return;
    }
    if (t.classList.contains("q-edit") && !formBusy(ui)) {
      const a = ctx.answers.find((x) => x.answerId === t.getAttribute("data-answer-id"));
      if (!a || a.redacted || redactingNow(ui, a.answerId)) return;
      // The base is the version on screen NOW: a newer one saved elsewhere
      // before this edit is saved is a 409, never a silent overwrite.
      ui.editing = { answerId: a.answerId, version: a.version };
      ui.choice = draftChoiceFor(a.choice, ui.choices);
      ui.body = a.body;
      ui.message = null;
      // An open Redact confirm closes: the answer it named is being edited.
      if (!ui.redact?.working) ui.redact = null;
      paint(ctx, ui, true);
      section.querySelector<HTMLTextAreaElement>("textarea.q-text")?.focus();
    } else if (t.classList.contains("q-cancel") && !formBusy(ui)) {
      const id = ui.editing?.answerId ?? null;
      resetDraft(ui);
      ui.message = null;
      paint(ctx, ui, true);
      focusEdit(ui, id);
    } else if (t.classList.contains("q-clear-choice") && !formBusy(ui)) {
      setForm(ctx, ui, { choice: null, body: ownText(ui) });
      section.querySelector<HTMLInputElement>("form.q-composer input[type=radio]")?.focus();
    } else if (t.classList.contains("q-redact") && ui.canRedact && !ui.redact?.working) {
      const id = t.getAttribute("data-answer-id") ?? "";
      ui.redact = { answerId: id, working: false };
      ui.message = null;
      paint(ctx, ui, true);
      focusButton(ui, "q-redact-no", id);
    } else if (t.classList.contains("q-redact-no") && !ui.redact?.working) {
      const id = ui.redact?.answerId ?? "";
      ui.redact = null;
      paint(ctx, ui, true);
      focusButton(ui, "q-redact", id);
    } else if (t.classList.contains("q-redact-yes") && ui.redact && !ui.redact.working) {
      void redact(ctx, ui, ui.redact.answerId);
    } else if (t.classList.contains("q-retry")) {
      // aria-disabled, not `disabled`: the browser drops focus from a button
      // it disables, so the reload's repaint would find focus on <body>.
      if (t.getAttribute("aria-disabled") === "true") return;
      t.setAttribute("aria-disabled", "true");
      void loadAnswers(ctx).then((r) => {
        if (r !== "ok" && t.isConnected) t.removeAttribute("aria-disabled");
      });
    }
  });
  // Escape inside the Redact confirm is its Cancel. Stopped here, so the
  // reader's own Escape (leaving focus mode) does not run as well.
  section.addEventListener("keydown", (e) => {
    placeCaret(ctx, ui);
    if (e.key !== "Escape" || !ui.redact || ui.redact.working) return;
    if (!(e.target instanceof Element) || !e.target.closest(".q-redact-confirm")) return;
    e.preventDefault();
    e.stopPropagation();
    const id = ui.redact.answerId;
    ui.redact = null;
    paint(ctx, ui, true);
    focusButton(ui, "q-redact", id);
  });
  section.addEventListener("submit", (e) => {
    const form = e.target as HTMLElement;
    if (!(form instanceof HTMLFormElement) || !form.classList.contains("q-composer")) return;
    e.preventDefault();
    void save(ctx, ui);
  });
}

function resetDraft(ui: CardUi): void {
  ui.editing = null;
  ui.adopting = null;
  ui.carried = false;
  ui.carriedFrom = null;
  ui.choice = null;
  ui.body = "";
  ui.rebaseOnLoad = false;
}

async function save(ctx: CardsCtx, ui: CardUi): Promise<void> {
  // One request in flight per card: a double submit on a NEW answer would
  // otherwise store two answers.
  if (formBusy(ui) || !composerCanSave(ui.choice, ui.body)) return;
  const base = ui.editing;
  ui.sending = true;
  ui.message = null;
  paint(ctx, ui, true);
  const payload: Record<string, unknown> = {
    wiki: ctx.wiki,
    relPath: ctx.relPath,
    questionId: ui.questionId,
    choice: ui.choice,
    body: ui.pkg ? savedText(ui.pkg, ui.body) : ui.body,
  };
  if (ui.questionHash) payload.questionHash = ui.questionHash;
  if (base) Object.assign(payload, { answerId: base.answerId, baseVersion: base.version });
  else if (ui.carried) Object.assign(payload, carryFieldsFor(ui.carriedFrom, ctx.carryTokens));
  let status = 0;
  let data: unknown = null;
  let thrown = "";
  try {
    const res = await ctx.fetchFn("/api/wiki/answers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    status = res.status;
    data = await res.json().catch(() => null);
  } catch (e) {
    status = 0;
    thrown = e instanceof Error ? e.message : String(e);
  }
  // Every branch below repaints the card.
  ui.sending = false;
  const { L } = ui;
  if (status >= 200 && status < 300) {
    const saved = savedAnswerOf(data);
    if (saved) {
      ctx.answers = mergeSavedAnswer(ctx.answers, saved);
      notify(ctx);
    }
    resetDraft(ui);
    // A load that landed while the save was out may have left a line about the draft.
    ui.message = null;
    const moveFocus = focusIsHereOrNowhere(ui);
    paint(ctx, ui, true);
    if (moveFocus) focusEdit(ui, saved?.answerId ?? base?.answerId ?? null);
    const r = await loadAnswers(ctx);
    if (r === "failed" || r === "off") {
      ui.message = { text: L.composer.savedReloadFailed, kind: "warn", retry: true };
      paint(ctx, ui, true);
    }
  } else if (!base && alreadyAnsweredOf(status, data)) {
    // The viewer already has a live answer to this question (another tab, or a
    // carried draft beside one): the draft becomes an edit of it, text and
    // choice kept, based on the version on screen, so saving again is a
    // deliberate replace, and a newer version since is a version_conflict.
    // While the list lacks that answer, or holds an older version of it, the
    // form stays off: a save must not replace a text nobody has seen.
    const existing = alreadyAnsweredOf(status, data)!;
    ui.editing = null;
    ui.adopting = { ...existing, waiting: true };
    if (ctx.answers.some((a) => a.answerId === existing.answerId && a.version >= existing.version)) adoptDraft(ctx, ui, existing);
    paint(ctx, ui, true);
    await loadAnswers(ctx);
  } else if (isVersionConflict(status, data)) {
    // Keep the reader's text; show the newer answer above it on the next load
    // and base the editor on it, so saving again is a deliberate choice.
    ui.rebaseOnLoad = true;
    ui.message = { text: L.composer.conflict, kind: "warn" };
    paint(ctx, ui, true);
    const r = await loadAnswers(ctx);
    if (r === "failed" || r === "off") {
      ui.message = { text: `${L.composer.conflict} ${L.composer.loadFailed}`, kind: "warn", retry: true };
      paint(ctx, ui, true);
    }
  } else if (status === 409 && (codeOf(data) === "answer_redacted" || codeOf(data) === "question_closed")) {
    // No retry can save this. Applied here, not left to the reload, which may
    // fail and does not carry a question's state: a closed card drops the
    // draft with every edit state (an owed rebase, an editor hiding Redact…),
    // and paint() closes an editor on a redacted answer, its draft discarded.
    // The reload then brings the rest of the card up to date.
    if (codeOf(data) === "question_closed") {
      ui.server = "closed";
      resetDraft(ui);
    } else if (base) {
      ctx.answers = ctx.answers.map((a) => (a.answerId === base.answerId ? redactedCopy(a) : a));
      notify(ctx);
    }
    ui.message = { ...saveErrorOf(status, data, L, thrown), kind: "error" };
    paint(ctx, ui, true);
    await loadAnswers(ctx);
  } else if (base && status === 404 && isUnknownAnswer(data)) {
    // The answer being edited is gone (the retention sweep): reload, and the
    // repaint carries the draft into the new-answer composer.
    ui.message = { ...saveErrorOf(status, data, L, thrown), kind: "error" };
    paint(ctx, ui, true);
    await loadAnswers(ctx);
  } else {
    ui.message = { ...saveErrorOf(status, data, L, thrown), kind: "error" };
    paint(ctx, ui, true);
  }
}

const codeOf = (payload: unknown) =>
  payload && typeof payload === "object" ? (payload as { code?: unknown }).code : undefined;
const isUnknownAnswer = (payload: unknown) => codeOf(payload) === "unknown_answer";
