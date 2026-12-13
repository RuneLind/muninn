/// <reference lib="dom" />
/**
 * The fag quiz's DOM glue (plan muninn-fag-quiz, P1): the listing's word on
 * whether this wiki has a bank, the one `GET /api/wiki/quiz` per wiki, the
 * `?quiz=1` pane, the rail's «Quiz» link, and Øv's score in localStorage (D7).
 * P2: Kontroll's verdicts and «fag must decide» picks are saved as they are
 * given (`POST /api/wiki/quiz/verdict`), and the GET's `mine` seeds them on load.
 * The markup is `wiki-quiz.ts`.
 *
 * Importing this module runs nothing. The shell calls {@link initQuiz} at boot
 * and {@link setQuizListing} on every listing; what it needs from the shell
 * arrives through {@link QuizDeps}, so it imports neither the shell nor the rail.
 */
import { urlWithJira, urlWithProject, type WikiFilters } from "./wiki-filter.ts";
import { localStore } from "./wiki-local-store.ts";
import { closeRailPanel } from "./wiki-pane-toggle.ts";
import { enterView, viewIsLive } from "./wiki-pane-view.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import {
  kontrollOffered,
  QUIZ_PARAM,
  QUIZ_VERDICTS,
  quizList,
  quizPaneHtml,
  quizRailLinkHtml,
  quizWords,
  questionKey,
  type QuizBody,
  type QuizFetchState,
  type QuizMode,
  type QuizQuestionView,
  type QuizSaveState,
  type QuizVerdict,
} from "./wiki-quiz.ts";
import { QUIZ_VERDICT_ERROR_CODES, type QuizVerdictErrorCode } from "../../../wiki/quiz/verdict-errors.ts";

export interface QuizDeps {
  WIKI(): string;
  withWiki(url: string): string;
  /** A reader link to a page in the listing, or null when it is not there. */
  pageHrefIfListed(relPath: string): string | null;
  applyPendingPages(): void;
  renderList(): void;
  /** The reader's facets: the quiz href carries project and jira, as the area link does. */
  readonly filters: Pick<WikiFilters, "project" | "jira">;
}

let deps!: QuizDeps;

/** The listing's word: this wiki has a bank (`WIKI_QUIZ_BANKS`). */
let listing: { wiki: string; on: boolean } = { wiki: "", on: false };
/** The fetch state for one wiki, or the GET in flight. */
let fetched: { wiki: string; state: QuizFetchState } | null = null;
let inFlight: string | null = null;
/** The quiz pane's `enterView` token, while it is shown. */
let open: { view: number } | null = null;
/** The reader's state in the pane. Kontroll's picks, verdicts and comments are
 *  held here; a verdict (or a «fag must decide» pick) and its comment are saved
 *  to the server as they are given, and the GET's `mine` seeds them on load. */
let mode: QuizMode | null = null;
let at = 0;
let kontrollPicked: Record<string, number> = {};
let verdicts: Record<string, QuizVerdict> = {};
let comments: Record<string, string> = {};
let savedComments: Record<string, string> = {};
let saves: Record<string, QuizSaveState> = {};
/** The revision each question's stored row had when this tab last saw it: the
 *  next save names it, so another tab's newer save is not replaced (409 stale). */
let revisions: Record<string, number> = {};
/** The verdict or pick as last stored, by key: restored when a save is refused. */
let savedAnswers: Record<string, { verdict?: QuizVerdict; option?: number }> = {};
/** Keys whose stored verdict, saved from this tab, is `feil`/`bred`. For a `fag`
 *  member it marks the question `objection` and drops it from Øv, as the next
 *  GET would; the GET's own status stays the floor (others may have objected). */
let ownObjections: Record<string, boolean> = {};
/** How many 409 `stale` adopts each key has had: a save queued before one is dropped. */
let adopts: Record<string, number> = {};
/** `QUIZ_CONFIRMING_GROUP` (`src/wiki/quiz/evaluate.ts`): whose objections count. */
const CONFIRMING_GROUP = "fag";

const SCORE_KEY = (wiki: string) => `muninn.wiki.quiz.${wiki}`;

/** Øv's picks for this wiki, by question key: the score is in this browser only (D7). */
function readOvPicks(): Record<string, number> {
  try {
    const raw = JSON.parse(localStore()?.getItem(SCORE_KEY(deps.WIKI())) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (Number.isInteger(v) && (v as number) >= 0) out[k] = v as number;
    return out;
  } catch {
    return {};
  }
}
/** Held in memory too, so a refused storage write still applies in this tab.
 *  Another tab's write drops it (the `storage` listener in {@link initQuiz}). */
let ovHeld: { wiki: string; picks: Record<string, number> } | null = null;
/** The last storage write threw: the held picks are newer than the store. */
let ovWriteRefused = false;
function ovPicks(): Record<string, number> {
  if (ovHeld?.wiki !== deps.WIKI()) ovHeld = { wiki: deps.WIKI(), picks: readOvPicks() };
  return ovHeld.picks;
}
/** One pick, merged into what the store holds now, so another tab's picks survive. */
function setOvPick(key: string, n: number): void {
  const base = ovWriteRefused || !localStore() ? ovPicks() : readOvPicks();
  writeOvPicks({ ...base, [key]: n });
}
function writeOvPicks(next: Record<string, number>): void {
  ovHeld = { wiki: deps.WIKI(), picks: next };
  ovWriteRefused = false;
  try {
    if (Object.keys(next).length === 0) localStore()?.removeItem(SCORE_KEY(deps.WIKI()));
    else localStore()?.setItem(SCORE_KEY(deps.WIKI()), JSON.stringify(next));
  } catch {
    ovWriteRefused = true; /* kept in memory for this tab */
  }
}

/** From each listing: does this wiki have a quiz bank? */
export function setQuizListing(on: boolean): void {
  if (listing.wiki !== deps.WIKI()) {
    fetched = null;
    mode = null;
    at = 0;
    kontrollPicked = {};
    verdicts = {};
    comments = {};
    savedComments = {};
    saves = {};
    revisions = {};
    savedAnswers = {};
    ownObjections = {};
    adopts = {};
  }
  listing = { wiki: deps.WIKI(), on };
}

export function quizWikiOn(): boolean {
  return listing.on && listing.wiki === deps.WIKI();
}

export function quizHref(): string {
  const w = deps.WIKI();
  const base = "/wiki?" + (w ? "wiki=" + encodeURIComponent(w) + "&" : "") + QUIZ_PARAM + "=1";
  return urlWithJira(urlWithProject(base, deps.filters.project), deps.filters.jira);
}

function shown(): boolean {
  return open !== null && viewIsLive(open.view);
}

/** The rail's «Quiz» link, or "" when this wiki has no bank. */
export function quizRailLinkSectionHtml(): string {
  if (!quizWikiOn()) return "";
  return quizRailLinkHtml(quizHref(), shown(), railLanguage());
}

/** `?quiz=1` (any value but `0`) opens the quiz. */
export function quizFromUrl(params: URLSearchParams): boolean {
  const v = params.get(QUIZ_PARAM);
  return v !== null && v !== "0";
}

function currentState(): QuizFetchState {
  const wiki = deps.WIKI();
  if (fetched?.wiki === wiki) return withOwnObjections(fetched.state);
  if (inFlight !== wiki) fetchQuiz(wiki);
  return { kind: "loading" };
}

function fetchQuiz(wiki: string): void {
  inFlight = wiki;
  const settle = (state: QuizFetchState) => {
    if (inFlight !== wiki) return;
    inFlight = null;
    if (wiki !== deps.WIKI()) return;
    fetched = { wiki, state };
    paint();
  };
  fetch(deps.withWiki("/api/wiki/quiz"))
    .then(async (r) => {
      const body = (await r.json().catch(() => null)) as QuizBody | null;
      if (!r.ok || !body || typeof body !== "object" || typeof body.state !== "string") throw new Error(r.ok ? "malformed response" : `HTTP ${r.status}`);
      if (body.state === "ok" && !Array.isArray(body.questions)) throw new Error("malformed response");
      if (body.state === "ok") seedSaved(body.questions);
      settle({ kind: "body", body });
    })
    .catch((err: Error) => settle({ kind: "failed", detail: err.message }));
}

/** The status order (`evaluateQuiz`): an objection outranks stale, draft and confirmed only. */
const OBJECTION_OUTRANKS = new Set(["stale", "draft", "confirmed"]);

/** The fetched state with this tab's own saved objections applied. */
function withOwnObjections(state: QuizFetchState): QuizFetchState {
  if (state.kind !== "body" || state.body.state !== "ok" || !state.body.groups.includes(CONFIRMING_GROUP)) return state;
  const body = state.body;
  if (!body.questions.some((q) => ownObjections[questionKey(q)] && OBJECTION_OUTRANKS.has(q.status))) return state;
  const questions = body.questions.map((q) => (ownObjections[questionKey(q)] && OBJECTION_OUTRANKS.has(q.status) ? { ...q, status: "objection" as const, ov: false } : q));
  return { kind: "body", body: { ...body, questions } };
}

const isObjection = (v: string | undefined) => v === "feil" || v === "bred";

/** What the viewer saved before (the GET's `mine`), where this tab holds nothing newer. */
function seedSaved(questions: readonly QuizQuestionView[]): void {
  for (const q of questions) {
    if (!q.mine || !q.kontroll) continue;
    const key = questionKey(q);
    if (saves[key]) continue;
    if (q.fagDecides) {
      if (q.mine.option !== null && kontrollPicked[key] === undefined) kontrollPicked = { ...kontrollPicked, [key]: q.mine.option };
    } else if ((QUIZ_VERDICTS as readonly string[]).includes(q.mine.verdict)) {
      verdicts = { ...verdicts, [key]: q.mine.verdict as QuizVerdict };
    }
    if (comments[key] === undefined) comments = { ...comments, [key]: q.mine.comment };
    savedComments = { ...savedComments, [key]: q.mine.comment };
    revisions = { ...revisions, [key]: q.mine.revision };
    savedAnswers = { ...savedAnswers, [key]: currentAnswer(q) };
    saves = { ...saves, [key]: { state: "saved" } };
  }
}

/** This tab's verdict (or pick) on question `q`. */
function currentAnswer(q: QuizQuestionView): { verdict?: QuizVerdict; option?: number } {
  const key = questionKey(q);
  return q.fagDecides ? { option: kontrollPicked[key] } : { verdict: verdicts[key] };
}

/** Put question `q`'s verdict (or pick) back to `a`: none when `a` holds none. */
function setAnswer(q: QuizQuestionView, a: { verdict?: QuizVerdict; option?: number } | undefined): void {
  const key = questionKey(q);
  if (q.fagDecides) {
    const { [key]: _drop, ...rest } = kontrollPicked;
    kontrollPicked = a?.option === undefined ? rest : { ...rest, [key]: a.option };
  } else {
    const { [key]: _drop, ...rest } = verdicts;
    verdicts = a?.verdict === undefined ? rest : { ...rest, [key]: a.verdict };
  }
}

/** The stored row a 409 `stale` sends: this tab takes it over (verdict, comment, revision). */
function adoptStored(q: QuizQuestionView, cur: StoredRow | null): void {
  const key = questionKey(q);
  const a = !cur ? undefined : q.fagDecides ? { option: cur.option ?? undefined } : (QUIZ_VERDICTS as readonly string[]).includes(cur.verdict) ? { verdict: cur.verdict as QuizVerdict } : undefined;
  setAnswer(q, a);
  savedAnswers = { ...savedAnswers, [key]: a ?? {} };
  comments = { ...comments, [key]: cur?.comment ?? "" };
  savedComments = { ...savedComments, [key]: cur?.comment ?? "" };
  revisions = { ...revisions, [key]: cur?.revision ?? 0 };
  ownObjections = { ...ownObjections, [key]: !q.fagDecides && isObjection(cur?.verdict) };
  adopts = { ...adopts, [key]: (adopts[key] ?? 0) + 1 };
}

type StoredRow = { verdict: string; option: number | null; comment: string; revision: number };

/** Saves in flight, chained per question: each sends the verdict (or pick) and
 *  comment chosen at its click, in click order. */
let saveChains: Record<string, Promise<void>> = {};

/** What one click asked to save, and the adopt count it was made under. */
type SaveIntent = { answer: { verdict?: QuizVerdict; option?: number }; comment: string; adopts: number };

/** Queue a save of question `q`'s verdict (or pick) and comment as chosen now. */
function saveVerdict(q: QuizQuestionView): Promise<void> {
  const key = questionKey(q);
  const intent: SaveIntent = { answer: currentAnswer(q), comment: comments[key] ?? "", adopts: adopts[key] ?? 0 };
  const next = (saveChains[key] ?? Promise.resolve()).then(() => sendVerdict(q, intent));
  saveChains = { ...saveChains, [key]: next };
  return next;
}

/** One save, naming the revision this tab last saw. A comment the instance
 *  cannot store (no scanner) is dropped and the verdict saved alone; a comment
 *  the scanner refuses is kept in the box, unsaved, and the verdict saved with
 *  the comment stored before. Another tab's newer save (409 `stale`) is adopted,
 *  and a save clicked before that adopt is dropped: its choice was made on
 *  state the adopt replaced. */
async function sendVerdict(q: QuizQuestionView, intent: SaveIntent): Promise<void> {
  const key = questionKey(q);
  if ((adopts[key] ?? 0) !== intent.adopts) return;
  const { comment, answer } = intent;
  const payload: Record<string, unknown> = { wiki: deps.WIKI(), file: q.file, id: q.id, hash: q.hash, comment, expectedRevision: revisions[key] ?? 0 };
  if (q.fagDecides) payload.option = answer.option;
  else payload.verdict = answer.verdict;
  if (payload.option === undefined && payload.verdict === undefined) return;
  saves = { ...saves, [key]: { state: "saving" } };
  paint();
  const send = (body: Record<string, unknown>) =>
    fetch("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({
      ok: r.ok,
      status: r.status,
      body: ((await r.json().catch(() => null)) ?? {}) as { code?: string; error?: string; revision?: number; current?: StoredRow | null },
    }));
  let next: QuizSaveState;
  try {
    let res = await send(payload);
    let sentComment = comment;
    let refusedBy: "none" | "unavailable" | "scanner" = "none";
    if (res.status === 503 && res.body.code === "scanner_unavailable" && comment.trim() !== "") {
      sentComment = "";
      res = await send({ ...payload, comment: sentComment });
      refusedBy = "unavailable";
    } else if (res.status === 422 && res.body.code === "scanner_refused") {
      refusedBy = "scanner";
      // Retried even when this tab thinks the verdict is stored: the server's 200 or 409 decides.
      sentComment = savedComments[key] ?? "";
      res = await send({ ...payload, comment: sentComment });
    }
    if (res.ok) {
      savedComments = { ...savedComments, [key]: sentComment };
      // The dropped comment leaves the box: nothing unsaved is left to offer.
      if (refusedBy === "unavailable") comments = { ...comments, [key]: sentComment };
      if (!q.fagDecides) ownObjections = { ...ownObjections, [key]: isObjection(answer.verdict) };
      savedAnswers = { ...savedAnswers, [key]: answer };
      if (typeof res.body.revision === "number") revisions = { ...revisions, [key]: res.body.revision };
      next = refusedBy === "unavailable" ? { state: "comment-refused" } : refusedBy === "scanner" ? { state: "comment-scanner-refused" } : { state: "saved" };
    } else if (res.status === 409 && res.body.code === "stale") {
      adoptStored(q, res.body.current ?? null);
      next = { state: "stale" };
    } else {
      const code = refusedBy === "scanner" ? "scanner_refused" : (res.body.code ?? "");
      const w = quizWords(railLanguage());
      const known = (QUIZ_VERDICT_ERROR_CODES as readonly string[]).includes(code) ? w.saveErrors[code as QuizVerdictErrorCode] : null;
      next = { state: "error", message: known ?? `${w.saveFailed} (HTTP ${res.status})` };
      // The scanner's refusal and a failed save without the comment: nothing new is stored.
      if (refusedBy === "scanner") setAnswer(q, savedAnswers[key]);
    }
  } catch (err) {
    next = { state: "error", message: (err as Error).message };
  }
  saves = { ...saves, [key]: next };
  paint();
}

/** The mode on screen: Kontroll first for a group member, else Øv. */
function modeFor(state: QuizFetchState): QuizMode {
  const offered = state.kind === "body" && kontrollOffered(state.body);
  if (mode === "kontroll" && !offered) return "ov";
  return mode ?? (offered ? "kontroll" : "ov");
}

/** The quiz control's own attributes: a focused one is found again after a repaint. */
const FOCUS_ATTRS = ["data-quiz-comment", "data-quiz-save", "data-quiz-verdict", "data-quiz-pick", "data-quiz-step", "data-quiz-go", "data-quiz-mode", "data-quiz-restart", "data-quiz-retry"];

/** Where focus was in `wrap`, found again after a repaint: a quiz control by its
 *  own attribute; a link (source, «Hviler på») by its `href`, the dev note's
 *  `<summary>` by its place; anything else by nothing (`sel` empty: the
 *  heading). Null when focus is outside the pane, which a repaint leaves alone. */
type FocusMark = { sel: string; nth: number };

function focusedControl(wrap: HTMLElement): FocusMark | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !wrap.contains(a)) return null;
  const attr = FOCUS_ATTRS.find((n) => a.hasAttribute(n));
  if (attr) return { sel: `[${attr}="${a.getAttribute(attr) ?? ""}"]`, nth: 0 };
  const href = a.getAttribute("href");
  const sel = a instanceof HTMLAnchorElement && href !== null ? `a[href="${href.replace(/["\\]/g, "\\$&")}"]` : a.tagName === "SUMMARY" ? "summary" : "";
  return { sel, nth: sel ? Array.from(wrap.querySelectorAll(sel)).indexOf(a) : 0 };
}

/** After a repaint, put focus back where a keyboard user was: the same element
 *  when it is still there and enabled; else the result of a just-answered
 *  question, or the comment box after «Lagre kommentaren»; else the card's
 *  heading. `innerHTML` alone drops it to `<body>`. */
function restoreFocus(wrap: HTMLElement, mark: FocusMark): void {
  const same = mark.sel ? (wrap.querySelectorAll<HTMLElement>(mark.sel)[mark.nth] ?? null) : null;
  const target =
    (same && !(same as HTMLButtonElement).disabled ? same : null) ??
    (mark.sel.startsWith("[data-quiz-pick") ? wrap.querySelector<HTMLElement>(".wiki-quiz-verdict") : null) ??
    // «Lagre kommentaren» hides while its save runs: back to the comment box.
    (mark.sel.startsWith("[data-quiz-save") ? wrap.querySelector<HTMLElement>("[data-quiz-comment]") : null) ??
    wrap.querySelector<HTMLElement>(".wiki-quiz-card h2") ??
    wrap.querySelector<HTMLElement>("#wikiQuizPage h1");
  if (!target) return;
  if (!target.matches("button, textarea, a[href], [tabindex]")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

function paint(): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || !shown()) return;
  const state = currentState();
  const m = modeFor(state);
  const focusMark = focusedControl(wrap);
  wrap.innerHTML = quizPaneHtml(state, {
    lang: railLanguage(),
    mode: m,
    at,
    picked: m === "ov" ? ovPicks() : kontrollPicked,
    verdicts,
    comments,
    savedComments,
    saves,
    pageHref: (rel) => deps.pageHrefIfListed(rel),
  });
  if (focusMark !== null) restoreFocus(wrap, focusMark);
}

/** Open the quiz from a click: push its URL (unless already there), render. */
export function openQuiz(): void {
  const target = quizHref();
  if (location.pathname + location.search !== target) history.pushState({}, "", target);
  renderQuiz();
}

/** `?quiz=1` fills the article pane, as `?area=` does. */
export function renderQuiz(): void {
  closeRailPanel();
  deps.applyPendingPages();
  if (!document.getElementById("articleWrap")) return;
  open = { view: enterView("quiz") };
  const conn = document.getElementById("connBody");
  if (conn) conn.innerHTML = "";
  deps.renderList();
  paint();
  document.getElementById("articleWrap")?.scrollTo?.(0, 0);
}

function list() {
  const state = currentState();
  if (state.kind !== "body" || state.body.state !== "ok") return [];
  return quizList(state.body.questions, modeFor(state));
}

/** The quiz's own clicks. True when the click was one of them. */
export function handleQuizClick(target: HTMLElement, e: MouseEvent): boolean {
  if (!target.closest) return false;
  const link = target.closest<HTMLElement>("[data-quiz-open]");
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
    e.preventDefault();
    openQuiz();
    return true;
  }
  if (!target.closest("#wikiQuizPage")) return false;
  const modeBtn = target.closest<HTMLElement>("[data-quiz-mode]");
  if (modeBtn) {
    mode = modeBtn.getAttribute("data-quiz-mode") === "kontroll" ? "kontroll" : "ov";
    at = 0;
    paint();
    return true;
  }
  const go = target.closest<HTMLElement>("[data-quiz-go]");
  if (go) {
    at = Number(go.getAttribute("data-quiz-go")) || 0;
    paint();
    return true;
  }
  const step = target.closest<HTMLElement>("[data-quiz-step]");
  if (step && !(step as HTMLButtonElement).disabled) {
    at = Math.max(0, Math.min(list().length, at + Number(step.getAttribute("data-quiz-step"))));
    paint();
    document.getElementById("articleWrap")?.scrollTo?.(0, 0);
    return true;
  }
  const pick = target.closest<HTMLElement>("[data-quiz-pick]");
  if (pick && !(pick as HTMLButtonElement).disabled) {
    const q = list()[at];
    if (!q) return true;
    const n = Number(pick.getAttribute("data-quiz-pick"));
    // A «fag must decide» pick stays changeable in Kontroll (D9); the same pick again is nothing, unless its save failed.
    if (modeFor(currentState()) === "kontroll" && kontrollPicked[questionKey(q)] === n && saves[questionKey(q)]?.state !== "error") return true;
    if (modeFor(currentState()) === "ov") setOvPick(questionKey(q), n);
    else kontrollPicked = { ...kontrollPicked, [questionKey(q)]: n };
    paint();
    // A «fag must decide» pick in Kontroll is the answer itself: saved at once (D8).
    if (q.fagDecides && modeFor(currentState()) === "kontroll") void saveVerdict(q);
    return true;
  }
  const verdict = target.closest<HTMLElement>("[data-quiz-verdict]");
  if (verdict) {
    const q = list()[at];
    const v = verdict.getAttribute("data-quiz-verdict") as QuizVerdict;
    // The verdict already pressed sends nothing, unless its save failed.
    if (q && verdicts[questionKey(q)] === v && saves[questionKey(q)]?.state !== "error") return true;
    if (q && (QUIZ_VERDICTS as readonly string[]).includes(v)) {
      // Saved at once; a stored verdict is changed by giving another, never withdrawn.
      verdicts = { ...verdicts, [questionKey(q)]: v };
      paint();
      void saveVerdict(q);
    }
    return true;
  }
  if (target.closest("[data-quiz-save]")) {
    const q = list()[at];
    if (q) void saveVerdict(q);
    return true;
  }
  if (target.closest("[data-quiz-restart]")) {
    writeOvPicks({});
    at = 0;
    paint();
    return true;
  }
  if (target.closest("[data-quiz-retry]")) {
    fetched = null;
    inFlight = null;
    paint();
    return true;
  }
  return false;
}

/** A comment typed in Kontroll: kept in memory with the question, saved with
 *  the verdict or by «Save the comment», which appears once it differs from the
 *  saved one. The save line is updated in place so the textarea keeps focus. */
export function handleQuizInput(target: HTMLElement): boolean {
  if (!target.matches?.("#wikiQuizPage [data-quiz-comment]")) return false;
  const q = list()[at];
  if (!q) return true;
  const key = questionKey(q);
  const was = (comments[key] ?? "") !== (savedComments[key] ?? "");
  comments = { ...comments, [key]: (target as HTMLTextAreaElement).value };
  const now = (comments[key] ?? "") !== (savedComments[key] ?? "");
  if (was !== now) {
    const start = (target as HTMLTextAreaElement).selectionStart;
    const end = (target as HTMLTextAreaElement).selectionEnd;
    paint();
    const again = document.querySelector<HTMLTextAreaElement>("#wikiQuizPage [data-quiz-comment]");
    again?.focus({ preventScroll: true });
    again?.setSelectionRange(start, end);
  }
  return true;
}

let storageListening = false;

export function initQuiz(d: QuizDeps): void {
  deps = d;
  if (storageListening) return;
  storageListening = true;
  // Another tab's pick or «Start på nytt»: drop the held picks and repaint.
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== SCORE_KEY(deps.WIKI())) return;
    ovHeld = null;
    ovWriteRefused = false;
    if (shown() && modeFor(currentState()) === "ov") paint();
  });
}

/** For tests: forget the state. */
export function resetQuizForTest(): void {
  listing = { wiki: "", on: false };
  fetched = null;
  inFlight = null;
  open = null;
  mode = null;
  at = 0;
  kontrollPicked = {};
  verdicts = {};
  comments = {};
  savedComments = {};
  saves = {};
  revisions = {};
  savedAnswers = {};
  ownObjections = {};
  adopts = {};
  saveChains = {};
  ovHeld = null;
  ovWriteRefused = false;
}
