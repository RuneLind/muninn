/// <reference lib="dom" />
/**
 * The fag quiz's DOM glue (plan muninn-fag-quiz, P1): the listing's word on
 * whether this wiki has a bank, the one `GET /api/wiki/quiz` per wiki, the
 * `?quiz=1` pane, the rail's «Quiz» link, and Øv's score in localStorage (D7).
 * P2: Kontroll's verdicts and «fag must decide» picks are saved as they are
 * given (`POST /api/wiki/quiz/verdict`), and the GET's `mine` seeds them on load.
 * P8: the «Oversikt» tab fetches `GET /api/wiki/quiz/overview` each time it is
 * entered; it reads only, and touches none of the save state.
 * The markup is `wiki-quiz.ts`.
 *
 * Importing this module runs nothing. The shell calls {@link initQuiz} at boot
 * and {@link setQuizListing} on every listing; what it needs from the shell
 * arrives through {@link QuizDeps}, so it imports neither the shell nor the rail.
 */
import { urlWithJira, urlWithProject, type WikiFilters } from "./wiki-filter.ts";
import { localStore } from "./wiki-local-store.ts";
import { closeRailPanel, enterFocusMode } from "./wiki-pane-toggle.ts";
import { enterView, viewIsLive } from "./wiki-pane-view.ts";
import { hasStartSide } from "./wiki-start-side.ts";
import { railLanguage } from "./wiki-rail-lens.ts";
import {
  kontrollOffered,
  ovDraft,
  QUIZ_GROUP_BYS,
  QUIZ_FILTERS,
  QUIZ_PARAM,
  QUIZ_VERDICTS,
  quizGroups,
  quizList,
  quizPaneHtml,
  quizRailLinkHtml,
  quizWords,
  questionKey,
  type QuizBody,
  type QuizFetchState,
  type QuizFilter,
  type QuizGroupBy,
  type QuizMode,
  type QuizQuestionView,
  type QuizSaveState,
  type QuizVerdict,
} from "./wiki-quiz.ts";
import { QUIZ_VERDICT_ERROR_CODES, type QuizVerdictErrorCode } from "../../../wiki/quiz/verdict-errors.ts";
import { QUIZ_KPIS, type QuizKpi, type QuizOverviewBody, type QuizOverviewFetch } from "./wiki-quiz-overview.ts";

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
 *  to the server as they are given, and the GET's `mine` seeds them on load.
 *  The save protocol's state table is in PR #986 («Class check, save protocol»),
 *  superseded by PR #988's table (cells K2u, K7, Q1a, S7, V1a; I5–I7). */
let mode: QuizMode | null = null;
let at = 0;
/** Shown: the pressed pick (and a «fag must decide» question's answer) … */
let kontrollPicked: Record<string, number> = {};
/** … the pressed verdict, the comment box and the save line, by key. */
let verdicts: Record<string, QuizVerdict> = {};
let comments: Record<string, string> = {};
let saves: Record<string, QuizSaveState> = {};
type Answer = { verdict?: QuizVerdict; option?: number };
/** The row this tab knows is stored, from the last reply or the GET's `mine`.
 *  When no save is pending, the pressed verdict or pick is this row's (I1).
 *  `unknown`: a save ended in a network error (S7), so the server may hold the
 *  clicked answer instead; the next reply that carries a row, or the GET, clears it (I6). */
type Stored = { answer: Answer; comment: string; revision: number; unknown?: true };
let stored: Record<string, Stored> = {};
/** Per key: the last save whose reply carried a row (a 200, on the first send
 *  or its 422/503 retry): its answer, the comment its click sent, and the line
 *  that reply gave. Set only with `stored` by that reply; cleared on a 409,
 *  the GET and a wiki switch; S7 keeps it, since `unknown` blocks Q1a. Q1a reads it. */
type RowSave = { answer: Answer; comment: string; line: QuizSaveState };
let rowSaves: Record<string, RowSave> = {};
const NO_ROW: Stored = { answer: {}, comment: "", revision: 0 };
/** Per key: saves queued or in flight, and the 409 adopts so far (a save
 *  clicked before an adopt is dropped). */
type Chain = { tail: Promise<void>; pending: number; epoch: number };
let chains: Record<string, Chain> = {};
/** Per key: input events in the comment box. A reply moves the box only when
 *  none happened since its save was queued, or the box is back at its text
 *  then (I5). */
let edits: Record<string, number> = {};
/** Bumped on a wiki switch: saves clicked before it are never sent, replies never applied (I4). */
let generation = 0;
/** `QUIZ_CONFIRMING_GROUP` (`src/wiki/quiz/evaluate.ts`): whose objections count. */
const CONFIRMING_GROUP = "fag";

const SCORE_KEY = (wiki: string) => `muninn.wiki.quiz.${wiki}`;
/** D14: a draft's Øv picks, apart from the confirmed score, so a later
 *  confirmed round is never mixed with draft results. */
const DRAFT_SCORE_KEY = (wiki: string) => `muninn.wiki.quizDraftScore.${wiki}`;

/** One Øv score in localStorage, by question key (D7). Held in memory too, so a
 *  refused storage write still applies in this tab; another tab's write drops
 *  it (the `storage` listener in {@link initQuiz}). `refused`: the last write
 *  threw, so the held picks are newer than the store. */
type ScoreStore = { key: (wiki: string) => string; held: { wiki: string; picks: Record<string, number> } | null; refused: boolean };
const confirmedScore: ScoreStore = { key: SCORE_KEY, held: null, refused: false };
const draftScore: ScoreStore = { key: DRAFT_SCORE_KEY, held: null, refused: false };
const scoreFor = (q: QuizQuestionView) => (ovDraft(q) ? draftScore : confirmedScore);

function readOvPicks(store: ScoreStore): Record<string, number> {
  try {
    const raw = JSON.parse(localStore()?.getItem(store.key(deps.WIKI())) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (Number.isInteger(v) && (v as number) >= 0) out[k] = v as number;
    return out;
  } catch {
    return {};
  }
}
function ovPicks(store: ScoreStore): Record<string, number> {
  if (store.held?.wiki !== deps.WIKI()) store.held = { wiki: deps.WIKI(), picks: readOvPicks(store) };
  return store.held.picks;
}
/** One pick, merged into what the store holds now, so another tab's picks survive. */
function setOvPick(store: ScoreStore, key: string, n: number): void {
  const base = store.refused || !localStore() ? ovPicks(store) : readOvPicks(store);
  writeOvPicks(store, { ...base, [key]: n });
}
function writeOvPicks(store: ScoreStore, next: Record<string, number>): void {
  store.held = { wiki: deps.WIKI(), picks: next };
  store.refused = false;
  try {
    if (Object.keys(next).length === 0) localStore()?.removeItem(store.key(deps.WIKI()));
    else localStore()?.setItem(store.key(deps.WIKI()), JSON.stringify(next));
  } catch {
    store.refused = true; /* kept in memory for this tab */
  }
}
/** Øv's picks for the questions of `qs`, each from its own store. */
function ovPicksFor(qs: readonly QuizQuestionView[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const q of qs) {
    const p = ovPicks(scoreFor(q))[questionKey(q)];
    if (p !== undefined) out[questionKey(q)] = p;
  }
  return out;
}

/** D14's two list preferences, for every wiki: Kontroll's grouping and whether a
 *  member's Øv takes in the drafts. Versioned keys; anything but a known value
 *  is the default (Tema, drafts on), and a refused write still holds in this tab. */
const GROUP_BY_KEY = "muninn.wiki.quizGroupBy.v1";
const DRAFTS_KEY = "muninn.wiki.quizDrafts.v1";
let prefs: { groupBy: QuizGroupBy; drafts: boolean } | null = null;
function listPrefs(): { groupBy: QuizGroupBy; drafts: boolean } {
  if (prefs) return prefs;
  let groupBy: QuizGroupBy = "tema";
  let drafts = true;
  try {
    const g = localStore()?.getItem(GROUP_BY_KEY);
    if ((QUIZ_GROUP_BYS as readonly (string | null | undefined)[]).includes(g)) groupBy = g as QuizGroupBy;
    drafts = localStore()?.getItem(DRAFTS_KEY) !== "off";
  } catch {
    /* defaults */
  }
  return (prefs = { groupBy, drafts });
}
function setListPref(next: Partial<{ groupBy: QuizGroupBy; drafts: boolean }>): void {
  prefs = { ...listPrefs(), ...next };
  try {
    if (prefs.groupBy === "tema") localStore()?.removeItem(GROUP_BY_KEY);
    else localStore()?.setItem(GROUP_BY_KEY, prefs.groupBy);
    if (prefs.drafts) localStore()?.removeItem(DRAFTS_KEY);
    else localStore()?.setItem(DRAFTS_KEY, "off");
  } catch {
    /* kept in memory for this tab */
  }
}
/** P7: an ordinary Kontroll question's pick, kept in this browser only, by question key: D7 keeps
 *  it off the server. It lets a returning viewer see «ditt svar». Pruned to the bank's current
 *  keys on every write, so an edited question (new hash) drops its old pick. */
const KONTROLL_PICKS_KEY = (wiki: string) => `muninn.wiki.quizKontrollPicks.${wiki}`;
function readKontrollPicks(): Record<string, number> {
  try {
    const raw = JSON.parse(localStore()?.getItem(KONTROLL_PICKS_KEY(deps.WIKI())) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (Number.isInteger(v) && (v as number) >= 0) out[k] = v as number;
    return out;
  } catch {
    return {};
  }
}
function keepKontrollPick(key: string, n: number): void {
  const body = fetched?.state.kind === "body" ? fetched.state.body : null;
  const live = new Set(body?.state === "ok" ? body.questions.map(questionKey) : [key]);
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries({ ...readKontrollPicks(), [key]: n })) if (live.has(k)) next[k] = v;
  try {
    localStore()?.setItem(KONTROLL_PICKS_KEY(deps.WIKI()), JSON.stringify(next));
  } catch {
    /* this tab still shows it */
  }
}

/** P7: this browser's previous visit to a wiki's quiz, read once per wiki per page load when
 *  its GET lands, and now written as the new one. Held per wiki, so a switch to another wiki
 *  and back keeps the marks. A comment saved after `since` is «new». */
const SEEN_KEY = (wiki: string) => `muninn.wiki.quizSeen.${wiki}`;
let seen: Record<string, number | null> = {};
function markSeen(wiki: string): void {
  // `Object.hasOwn`: a wiki may be named «constructor».
  if (Object.hasOwn(seen, wiki)) return;
  let since: number | null = null;
  try {
    const v = Number(localStore()?.getItem(SEEN_KEY(wiki)));
    since = Number.isFinite(v) && v > 0 ? v : null;
    localStore()?.setItem(SEEN_KEY(wiki), String(Date.now()));
  } catch {
    /* no «new» marks */
  }
  seen = { ...seen, [wiki]: since };
}

/** P7: Kontroll's list filter. */
let filter: QuizFilter = "alle";

/** P8: the «Oversikt» tab is on (Kontroll/Øv's `mode` is kept for when it is left);
 *  its fetch, renewed each time the tab is entered; its count filter and the rows opened. */
let overviewOn = false;
let overviewFetched: { wiki: string; state: QuizOverviewFetch } | null = null;
let overviewGen = 0;
let kpi: QuizKpi | null = null;
let ovOpen: Record<string, boolean> = {};

function fetchOverview(wiki: string): void {
  const gen = ++overviewGen;
  overviewFetched = { wiki, state: { kind: "loading" } };
  const settle = (state: QuizOverviewFetch) => {
    if (gen !== overviewGen || wiki !== deps.WIKI()) return;
    overviewFetched = { wiki, state };
    paint();
  };
  fetch(deps.withWiki("/api/wiki/quiz/overview"))
    .then(async (r) => {
      const body = (await r.json().catch(() => null)) as QuizOverviewBody | null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!body || typeof body !== "object" || typeof body.state !== "string") throw new Error("malformed response");
      if (body.state === "ok" && (!Array.isArray(body.questions) || !Array.isArray(body.people))) throw new Error("malformed response");
      settle({ kind: "body", body });
    })
    .catch((err: Error) => settle({ kind: "failed", detail: err.message }));
}

function overviewState(): QuizOverviewFetch {
  const wiki = deps.WIKI();
  if (overviewFetched?.wiki !== wiki) fetchOverview(wiki);
  return overviewFetched!.state;
}

function resetOverview(): void {
  overviewOn = false;
  overviewFetched = null;
  overviewGen++;
  kpi = null;
  ovOpen = {};
}

/** Kontroll's groups the viewer opened or closed by hand, by group key. The
 *  group the current question moves into is open again (see {@link moveTo}). */
let groupOpen: Record<string, boolean> = {};

/** From each listing: does this wiki have a quiz bank? */
export function setQuizListing(on: boolean): void {
  // Not on the first listing where the first page's panel can open the quiz before it.
  if (listing.wiki !== deps.WIKI() && (listing.wiki || !hasStartSide())) {
    fetched = null;
    mode = null;
    at = 0;
    kontrollPicked = {};
    verdicts = {};
    comments = {};
    saves = {};
    stored = {};
    rowSaves = {};
    chains = {};
    edits = {};
    groupOpen = {};
    filter = "alle";
    generation++;
    resetOverview();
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

/** The quiz with its «Oversikt» tab open: the first page's side panel links to it. */
const OVERVIEW_VALUE = "overview";
export function quizOverviewHref(): string {
  return quizHref().replace(`${QUIZ_PARAM}=1`, `${QUIZ_PARAM}=${OVERVIEW_VALUE}`);
}
const overviewInUrl = () => new URLSearchParams(location.search).get(QUIZ_PARAM) === OVERVIEW_VALUE;

/** Enter or leave «Oversikt»; on a wiki whose first page links to it the address
 *  follows, with no new step for Back. One that is not the quiz's belongs to a
 *  page on its way, and stays. */
function setOverview(on: boolean): void {
  overviewOn = on;
  if (hasStartSide() && quizFromUrl(new URLSearchParams(location.search)) && overviewInUrl() !== on) {
    history.replaceState(history.state, "", on ? quizOverviewHref() : quizHref());
  }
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
    // Seeded only here, after the wiki check: an old wiki's `mine` never lands in this one's state.
    const ok = state.kind === "body" && state.body.state === "ok";
    if (state.kind === "body" && state.body.state === "ok") {
      seedSaved(state.body.questions);
      seedKontrollPicks(state.body.questions);
      markSeen(wiki);
    }
    fetched = { wiki, state };
    // P7: a first load in Kontroll opens at the first question the viewer has not judged.
    if (ok && mode === null && at === 0) {
      const l = list();
      const n = l.findIndex((q) => !judged(q));
      if (n > 0 && modeFor(currentState()) === "kontroll") moveTo(n);
    }
    paint();
  };
  fetch(deps.withWiki("/api/wiki/quiz"))
    .then(async (r) => {
      const body = (await r.json().catch(() => null)) as QuizBody | null;
      if (!r.ok || !body || typeof body !== "object" || typeof body.state !== "string") throw new Error(r.ok ? "malformed response" : `HTTP ${r.status}`);
      if (body.state === "ok" && !Array.isArray(body.questions)) throw new Error("malformed response");
      settle({ kind: "body", body });
    })
    .catch((err: Error) => settle({ kind: "failed", detail: err.message }));
}

/** The status order (`evaluateQuiz`): an objection outranks stale, draft and confirmed only. */
const OBJECTION_OUTRANKS = new Set(["stale", "draft", "confirmed"]);

const isObjection = (v: string | undefined) => v === "feil" || v === "bred";
/** The viewer's stored verdict is `feil`/`bred`: for a `fag` member the question
 *  is `objection` and leaves Øv, as the next GET would. The GET's own status
 *  stays the floor (others may have objected). */
const ownObjection = (key: string) => isObjection(stored[key]?.answer.verdict);

/** The fetched state with the viewer's own stored objections applied. */
function withOwnObjections(state: QuizFetchState): QuizFetchState {
  if (state.kind !== "body" || state.body.state !== "ok" || !state.body.groups.includes(CONFIRMING_GROUP)) return state;
  const body = state.body;
  if (!body.questions.some((q) => ownObjection(questionKey(q)) && OBJECTION_OUTRANKS.has(q.status))) return state;
  const questions = body.questions.map((q) => (ownObjection(questionKey(q)) && OBJECTION_OUTRANKS.has(q.status) ? { ...q, status: "objection" as const, ov: false } : q));
  return { kind: "body", body: { ...body, questions } };
}

/** A stored row's verdict (or pick) as this question takes it; null when it holds none that fits.
 *  P8b (D17): a «fag must decide» row is a pick, or «usikker» with no pick; never both. */
function rowAnswer(q: QuizQuestionView, row: { verdict?: unknown; option?: unknown }): Answer | null {
  if (q.fagDecides) return typeof row.option === "number" ? { option: row.option } : row.verdict === "usikker" ? { verdict: "usikker" } : null;
  return (QUIZ_VERDICTS as readonly unknown[]).includes(row.verdict) ? { verdict: row.verdict as QuizVerdict } : null;
}

/** The GET's `mine`. It lands only on fresh state: the GET runs once per wiki
 *  (again only after a failed one, before any click), and a switch resets. */
function seedSaved(questions: readonly QuizQuestionView[]): void {
  for (const q of questions) {
    if (!q.mine || !q.kontroll) continue;
    const key = questionKey(q);
    const answer = rowAnswer(q, q.mine) ?? {};
    setStored(key, { answer, comment: q.mine.comment, revision: q.mine.revision }, true);
    delete rowSaves[key];
    setAnswer(q, answer);
    if (!saves[key]) saves = { ...saves, [key]: { state: "saved" } };
  }
}

/** P7: this browser's kept picks for the ordinary Kontroll questions, under what this tab holds. */
function seedKontrollPicks(questions: readonly QuizQuestionView[]): void {
  const kept = readKontrollPicks();
  for (const q of questions) {
    const key = questionKey(q);
    const n = kept[key];
    if (!q.kontroll || q.fagDecides || n === undefined || n >= q.options.length || kontrollPicked[key] !== undefined) continue;
    kontrollPicked = { ...kontrollPicked, [key]: n };
  }
}

/** Judged by the viewer, as the view's «vurdert av deg» counts it. */
function judged(q: QuizQuestionView): boolean {
  const key = questionKey(q);
  return verdicts[key] !== undefined || (q.fagDecides && kontrollPicked[key] !== undefined);
}

/** This tab's shown verdict (or pick) on question `q`. A «fag must decide» question shows a
 *  pick or «usikker», never both: {@link setAnswer} and the clicks keep them apart (D17). */
function currentAnswer(q: QuizQuestionView): Answer {
  const key = questionKey(q);
  if (!q.fagDecides) return { verdict: verdicts[key] };
  return kontrollPicked[key] !== undefined ? { option: kontrollPicked[key] } : verdicts[key] === "usikker" ? { verdict: "usikker" } : {};
}

/** Show `a` as question `q`'s verdict (or pick): none when `a` holds none. */
function setAnswer(q: QuizQuestionView, a: Answer): void {
  const key = questionKey(q);
  if (q.fagDecides) {
    const { [key]: _drop, ...rest } = kontrollPicked;
    kontrollPicked = a.option === undefined ? rest : { ...rest, [key]: a.option };
    const { [key]: _was, ...others } = verdicts;
    verdicts = a.option === undefined && a.verdict === "usikker" ? { ...others, [key]: "usikker" } : others;
  } else {
    const { [key]: _drop, ...rest } = verdicts;
    verdicts = a.verdict === undefined ? rest : { ...rest, [key]: a.verdict };
  }
}

/** Record what the server stores. A comment box that held the stored comment
 *  follows the new one, but only when `untouched` (see `sendVerdict`). Text
 *  edited since to anything but its text at the click is kept, even text
 *  equal to the old stored comment (I5). */
function setStored(key: string, next: Stored, untouched: boolean): void {
  const before = stored[key] ?? NO_ROW;
  stored = { ...stored, [key]: next };
  if (untouched && (comments[key] ?? "") === before.comment) comments = { ...comments, [key]: next.comment };
}

/** The stored row is unknown after a network error: the request may have landed (S7). */
const storedUnknown = (key: string) => stored[key]?.unknown === true;

type StoredRow = { verdict: string; option: number | null; comment: string; revision: number };

/** What one click asked to save, where, and the adopt count it was made under. */
type SaveIntent = { gen: number; wiki: string; q: QuizQuestionView; key: string; answer: Answer; comment: string; epoch: number; edits: number };

/** Queue a save of question `q`'s shown verdict (or pick) and its comment box, as they are now. */
function saveVerdict(q: QuizQuestionView): Promise<void> {
  const key = questionKey(q);
  const chain = (chains[key] ??= { tail: Promise.resolve(), pending: 0, epoch: 0 });
  const intent: SaveIntent = { gen: generation, wiki: deps.WIKI(), q, key, answer: currentAnswer(q), comment: comments[key] ?? "", epoch: chain.epoch, edits: edits[key] ?? 0 };
  if (intent.answer.verdict === undefined && intent.answer.option === undefined) return chain.tail;
  chain.pending++;
  chain.tail = chain.tail
    .then(() => sendVerdict(intent, chain))
    .catch(() => {})
    .then(() => {
      chain.pending--;
      if (intent.gen !== generation) return;
      // The chain has settled: show what the server stores (I1).
      if (chain.pending === 0) setAnswer(q, (stored[key] ?? NO_ROW).answer);
      paint();
    });
  return chain.tail;
}

/** One save, naming the revision this tab last saw. Dropped, unsent, when the
 *  wiki changed or a 409 adopt came after its click. A comment this instance
 *  never stores is dropped and the verdict saved alone; a comment the scanner
 *  refuses is kept in the box and the verdict saved with the stored comment. */
async function sendVerdict(intent: SaveIntent, chain: Chain): Promise<void> {
  if (intent.gen !== generation || intent.epoch !== chain.epoch) return;
  const { q, key, answer } = intent;
  // The server is known to hold this answer, and this click's comment is the
  // stored one or the one a reply already answered for it: post nothing, say
  // what that post would get (Q1a, I7). Repeated K2u clicks after one re-send end here.
  const known = stored[key];
  const sameAnswer = (a: Answer) => a.verdict === answer.verdict && a.option === answer.option;
  if (known && !known.unknown && sameAnswer(known.answer)) {
    const prior = rowSaves[key];
    if (known.comment === intent.comment) {
      saves = { ...saves, [key]: { state: "saved" } };
      return;
    }
    if (prior && sameAnswer(prior.answer) && prior.comment === intent.comment) {
      saves = { ...saves, [key]: prior.line };
      return;
    }
  }
  const payload: Record<string, unknown> = { wiki: intent.wiki, file: q.file, id: q.id, hash: q.hash, expectedRevision: (stored[key] ?? NO_ROW).revision };
  // D17: «usikker» on a «fag must decide» question goes with no option.
  if (q.fagDecides && answer.option !== undefined) payload.option = answer.option;
  else payload.verdict = answer.verdict;
  saves = { ...saves, [key]: { state: "saving" } };
  paint();
  const send = (comment: string) =>
    fetch("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, comment }) }).then(async (r) => ({
      ok: r.ok,
      status: r.status,
      comment,
      body: ((await r.json().catch(() => null)) ?? {}) as { code?: string; error?: string; revision?: unknown; current?: StoredRow | null },
    }));
  /** No input event in the box since this save was queued, or the box is back
   *  at exactly its text then (typed and deleted again): I5, D1. */
  const untouched = () => (edits[key] ?? 0) === intent.edits || (comments[key] ?? "") === intent.comment;
  let next: QuizSaveState;
  try {
    let res = await send(intent.comment);
    let refusedBy: "none" | "never-stores" | "scanner" = "none";
    if (intent.gen !== generation) return;
    if (res.status === 503 && res.body.code === "comments_not_stored") {
      refusedBy = "never-stores";
      res = await send("");
    } else if (res.status === 422 && res.body.code === "scanner_refused") {
      // Retried with the stored comment, at the same revision: its 200 or 409 decides.
      refusedBy = "scanner";
      res = await send((stored[key] ?? NO_ROW).comment);
    }
    if (intent.gen !== generation) return;
    if (res.ok) {
      // The server stores what was sent (or, unchanged, already held it: no write).
      const revision = typeof res.body.revision === "number" ? res.body.revision : (stored[key] ?? NO_ROW).revision;
      setStored(key, { answer, comment: res.comment, revision }, untouched());
      // The instance never stores comment text: the box empties only if it still holds what was sent, untouched (I5).
      if (refusedBy === "never-stores" && untouched() && (comments[key] ?? "") === intent.comment) comments = { ...comments, [key]: stored[key]!.comment };
      next = refusedBy === "never-stores" ? { state: "comment-refused" } : refusedBy === "scanner" ? { state: "comment-scanner-refused" } : { state: "saved" };
      rowSaves = { ...rowSaves, [key]: { answer, comment: intent.comment, line: next } };
    } else if (res.status === 409 && res.body.code === "stale") {
      const cur = res.body.current ?? null;
      setStored(key, cur ? { answer: rowAnswer(q, cur) ?? {}, comment: cur.comment ?? "", revision: cur.revision ?? 0 } : NO_ROW, untouched());
      delete rowSaves[key];
      chain.epoch++;
      next = { state: "stale" };
    } else {
      const code = refusedBy === "scanner" ? "scanner_refused" : (res.body.code ?? "");
      const w = quizWords(railLanguage());
      const known = (QUIZ_VERDICT_ERROR_CODES as readonly string[]).includes(code) ? w.saveErrors[code as QuizVerdictErrorCode] : null;
      next = { state: "error", message: known ?? `${w.saveFailed} (HTTP ${res.status})` };
    }
  } catch (err) {
    if (intent.gen !== generation) return;
    // The request may have reached the server: the stored row is unknown (S7, I6).
    stored = { ...stored, [key]: { ...(stored[key] ?? NO_ROW), unknown: true } };
    next = { state: "error", message: (err as Error).message };
  }
  saves = { ...saves, [key]: next };
}

/** The mode on screen: Kontroll first for a group member, else Øv. */
function modeFor(state: QuizFetchState): QuizMode {
  const offered = state.kind === "body" && kontrollOffered(state.body);
  if (mode === "kontroll" && !offered) return "ov";
  return mode ?? (offered ? "kontroll" : "ov");
}

/** The quiz control's own attributes: a focused one is found again after a repaint. */
const FOCUS_ATTRS = [
  "data-quiz-comment",
  "data-quiz-save",
  "data-quiz-verdict",
  "data-quiz-pick",
  "data-quiz-step",
  "data-quiz-go",
  "data-quiz-mode",
  "data-quiz-restart",
  "data-quiz-retry",
  "data-quiz-group-by",
  "data-quiz-drafts",
  "data-quiz-group",
  "data-quiz-filter",
  "data-quiz-welcome-filter",
  "data-quiz-next-todo",
  "data-quiz-kpi",
  "data-quiz-ov-toggle",
  "data-quiz-ov-retry",
];
/** An attribute value inside a `[attr="…"]` selector: a group key is a topic, free text. */
const attrValue = (v: string) => v.replace(/["\\]/g, "\\$&");

/** Where focus was in `wrap`, found again after a repaint: a quiz control by its
 *  own attribute; a link (source, «Hviler på») by its `href`, the dev note's
 *  `<summary>` by its place; anything else by nothing (`sel` empty: the
 *  heading). Null when focus is outside the pane, which a repaint leaves alone. */
type FocusMark = { sel: string; nth: number };

function focusedControl(wrap: HTMLElement): FocusMark | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !wrap.contains(a)) return null;
  const attr = FOCUS_ATTRS.find((n) => a.hasAttribute(n));
  if (attr) return { sel: `[${attr}="${attrValue(a.getAttribute(attr) ?? "")}"]`, nth: 0 };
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
  if (!target.matches("button, textarea, select, input, summary, a[href], [tabindex]")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

/** The comment as stored, by key: the view offers «Lagre kommentaren» when the box differs. */
function savedComments(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(stored)) out[k] = s.comment;
  return out;
}

/** Keys with a row known stored on this hash (the GET's `mine` or a save's reply). */
function savedKeys(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, s] of Object.entries(stored)) if (s.revision > 0) out[k] = true;
  return out;
}

/** The stored answer by key, for the keys {@link savedKeys} gives: the disagreement mark reads it. */
function savedAnswers(): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const [k, s] of Object.entries(stored)) if (s.revision > 0) out[k] = s.answer;
  return out;
}

function paint(): void {
  const wrap = document.getElementById("articleWrap");
  if (!wrap || !shown()) return;
  const state = currentState();
  const m = modeFor(state);
  // A viewer in no answer group has no overview, whatever address they came by.
  if (overviewOn && state.kind === "body" && state.body.state === "ok" && !kontrollOffered(state.body)) setOverview(false);
  const focusMark = focusedControl(wrap);
  const { groupBy, drafts } = listPrefs();
  wrap.innerHTML = quizPaneHtml(state, {
    lang: railLanguage(),
    mode: m,
    at,
    picked: m === "ov" ? ovPicksFor(list()) : kontrollPicked,
    groupBy,
    drafts,
    groupOpen,
    filter,
    since: Object.hasOwn(seen, deps.WIKI()) ? (seen[deps.WIKI()] ?? null) : null,
    ...(overviewOn ? { overview: { lang: railLanguage(), state: overviewState(), kpi, open: ovOpen, now: Date.now() } } : {}),
    verdicts,
    comments,
    savedComments: savedComments(),
    savedKeys: savedKeys(),
    savedAnswers: savedAnswers(),
    saves,
    pageHref: (rel) => deps.pageHrefIfListed(rel),
  });
  if (focusMark !== null) restoreFocus(wrap, focusMark);
}

/** Open the quiz from a click: push its URL (unless already there), render. */
export function openQuiz(target = quizHref()): void {
  if (location.pathname + location.search !== target) history.pushState({}, "", target);
  renderQuiz();
}

/** The quiz fills the article pane, as `?area=` does; `?quiz=overview` shows its «Oversikt» on a wiki with the first page's panel. */
export function renderQuiz(): void {
  closeRailPanel();
  deps.applyPendingPages();
  if (!document.getElementById("articleWrap")) return;
  // D14: the quiz opens full page, once per visit: a re-render of the quiz on
  // screen (a listing reload) leaves a focus mode the reader left alone.
  const entering = !shown();
  open = { view: enterView("quiz") };
  if (entering) enterFocusMode();
  // P8: back on Oversikt from another view: fetched afresh, as on entering the tab.
  const wasOn = overviewOn;
  if (hasStartSide()) overviewOn = overviewInUrl();
  if (overviewOn && (entering || !wasOn)) fetchOverview(deps.WIKI());
  const conn = document.getElementById("connBody");
  if (conn) conn.innerHTML = "";
  deps.renderList();
  paint();
  document.getElementById("articleWrap")?.scrollTo?.(0, 0);
}

/** The first page list came. A quiz on screen stays as the reader has it, but for
 *  the names of pages the list has, which become links; false when none is shown. */
export function keepQuiz(): boolean {
  if (!shown()) return false;
  for (const name of document.querySelectorAll<HTMLElement>("#wikiQuizPage [data-unlisted]")) {
    const rel = name.dataset.unlisted!;
    const href = deps.pageHrefIfListed(rel);
    if (!href) continue;
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.setAttribute("data-relpath", rel);
    link.textContent = name.textContent;
    name.replaceWith(link);
  }
  return true;
}

function list() {
  const state = currentState();
  if (state.kind !== "body" || state.body.state !== "ok") return [];
  return quizList(state.body, modeFor(state), listPrefs());
}

/** Show question `n` of the list (or the summary): the group it moves into opens again. */
function moveTo(n: number): void {
  at = n;
  const q = list()[n];
  if (!q) return;
  const state = currentState();
  // Kontroll's groups only: a step in Øv never undoes a group set by hand there.
  if (state.kind !== "body" || state.body.state !== "ok" || modeFor(state) !== "kontroll") return;
  const g = quizGroups(state.body.questions.filter((x) => x.kontroll), listPrefs().groupBy).find((x) => x.questions.includes(q));
  if (g) delete groupOpen[g.key];
}

/** Change a list preference, keeping the current question when it is still in
 *  the list (else the first); the summary stays the summary. */
function changeList(next: Partial<{ groupBy: QuizGroupBy; drafts: boolean }>): void {
  const before = list();
  const cur = before[at];
  setListPref(next);
  groupOpen = {};
  const after = list();
  at = cur ? Math.max(0, after.indexOf(cur)) : at >= before.length ? after.length : 0;
  paint();
}

/** The quiz's own clicks. True when the click was one of them. */
export function handleQuizClick(target: HTMLElement, e: MouseEvent): boolean {
  if (!target.closest) return false;
  const link = target.closest<HTMLElement>("[data-quiz-open]");
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
    e.preventDefault();
    openQuiz(link.getAttribute("data-quiz-open") === OVERVIEW_VALUE ? quizOverviewHref() : quizHref());
    return true;
  }
  if (!target.closest("#wikiQuizPage")) return false;
  const modeBtn = target.closest<HTMLElement>("[data-quiz-mode]");
  if (modeBtn) {
    const m = modeBtn.getAttribute("data-quiz-mode");
    if (m === "oversikt") {
      // P8: fresh on each entry, so it shows the saves made in Kontroll since.
      if (!overviewOn) fetchOverview(deps.WIKI());
      setOverview(true);
    } else {
      setOverview(false);
      mode = m === "kontroll" ? "kontroll" : "ov";
      at = 0;
    }
    paint();
    return true;
  }
  // P8: the overview's counts filter its table; a second press (or «Vis alle») clears it.
  const k = target.closest<HTMLElement>("[data-quiz-kpi]");
  if (k) {
    const v = k.getAttribute("data-quiz-kpi");
    if ((QUIZ_KPIS as readonly (string | null)[]).includes(v)) kpi = kpi === v ? null : (v as QuizKpi);
    paint();
    return true;
  }
  const row = target.closest<HTMLElement>("[data-quiz-ov-toggle]");
  if (row) {
    const key = row.getAttribute("data-quiz-ov-toggle") ?? "";
    ovOpen = { ...ovOpen, [key]: !ovOpen[key] };
    paint();
    return true;
  }
  if (target.closest("[data-quiz-ov-retry]")) {
    fetchOverview(deps.WIKI());
    paint();
    return true;
  }
  // P8: «Åpne spørsmålet» goes to the question by file and id (its hash may have moved), the list unfiltered.
  const openQ = target.closest<HTMLElement>("[data-quiz-open-q]");
  if (openQ) {
    const key = openQ.getAttribute("data-quiz-open-q") ?? "";
    const state = currentState();
    const n = state.kind === "body" && state.body.state === "ok" ? quizList(state.body, "kontroll", listPrefs()).findIndex((q) => `${q.file}#${q.id}` === key) : -1;
    // Not in Kontroll's list (the quiz GET predates a bank edit): stay, never open another question.
    if (n < 0) return true;
    setOverview(false);
    mode = "kontroll";
    filter = "alle";
    moveTo(n);
    paint();
    document.getElementById("articleWrap")?.scrollTo?.(0, 0);
    return true;
  }
  // D14: a group's summary opens or closes it, and the repaint keeps that.
  const group = target.closest<HTMLElement>("[data-quiz-group]");
  if (group) {
    e.preventDefault();
    const key = group.getAttribute("data-quiz-group") ?? "";
    groupOpen = { ...groupOpen, [key]: !group.parentElement?.hasAttribute("open") };
    paint();
    return true;
  }
  // The select and the toggle act on their `input` event (handleQuizInput); their clicks are theirs.
  if (target.closest("[data-quiz-group-by], .wiki-quiz-drafts")) return true;
  // P7: a filter narrows Kontroll's list only; the current question stays.
  // The welcome line's links have their own attribute, so a repaint puts focus back on the control pressed.
  const f = target.closest<HTMLElement>("[data-quiz-filter], [data-quiz-welcome-filter]");
  if (f) {
    const v = f.getAttribute("data-quiz-filter") ?? f.getAttribute("data-quiz-welcome-filter");
    if ((QUIZ_FILTERS as readonly (string | null)[]).includes(v)) filter = v as QuizFilter;
    paint();
    return true;
  }
  if (target.closest("[data-quiz-next-todo]")) {
    const l = list();
    const after = l.findIndex((q, i) => i > at && !judged(q));
    const n = after >= 0 ? after : l.findIndex((q) => !judged(q));
    if (n >= 0) moveTo(n);
    paint();
    document.getElementById("articleWrap")?.scrollTo?.(0, 0);
    return true;
  }
  const go = target.closest<HTMLElement>("[data-quiz-go]");
  if (go) {
    moveTo(Number(go.getAttribute("data-quiz-go")) || 0);
    paint();
    return true;
  }
  const step = target.closest<HTMLElement>("[data-quiz-step]");
  if (step && !(step as HTMLButtonElement).disabled) {
    moveTo(Math.max(0, Math.min(list().length, at + Number(step.getAttribute("data-quiz-step")))));
    paint();
    document.getElementById("articleWrap")?.scrollTo?.(0, 0);
    return true;
  }
  const pick = target.closest<HTMLElement>("[data-quiz-pick]");
  if (pick && !(pick as HTMLButtonElement).disabled) {
    const q = list()[at];
    if (!q) return true;
    const n = Number(pick.getAttribute("data-quiz-pick"));
    // A «fag must decide» pick stays changeable in Kontroll (D9). The pick shown
    // again is nothing: it is stored, or the latest click of a pending chain;
    // after a network error it sends again (K2u, I6).
    if (modeFor(currentState()) === "kontroll" && kontrollPicked[questionKey(q)] === n && !(q.fagDecides && storedUnknown(questionKey(q)))) return true;
    if (modeFor(currentState()) === "ov") setOvPick(scoreFor(q), questionKey(q), n);
    else {
      kontrollPicked = { ...kontrollPicked, [questionKey(q)]: n };
      if (!q.fagDecides) keepKontrollPick(questionKey(q), n);
      // D17: a pick replaces an «usikker» shown on a «fag must decide» question.
      else {
        const { [questionKey(q)]: _was, ...rest } = verdicts;
        verdicts = rest;
      }
    }
    paint();
    // A «fag must decide» pick in Kontroll is the answer itself: saved at once (D8).
    if (q.fagDecides && modeFor(currentState()) === "kontroll") void saveVerdict(q);
    return true;
  }
  const verdict = target.closest<HTMLElement>("[data-quiz-verdict]");
  if (verdict) {
    const q = list()[at];
    const v = verdict.getAttribute("data-quiz-verdict") as QuizVerdict;
    // The verdict pressed sends nothing: it is stored, or the latest click of a
    // pending chain; after a network error it sends again (K2u, I6).
    if (q && verdicts[questionKey(q)] === v && !storedUnknown(questionKey(q))) return true;
    // A «fag must decide» question takes «usikker» only, which lets its pick go (D17).
    if (q && (QUIZ_VERDICTS as readonly string[]).includes(v) && (!q.fagDecides || v === "usikker")) {
      // Saved at once; a stored verdict is changed by giving another, never withdrawn.
      verdicts = { ...verdicts, [questionKey(q)]: v };
      if (q.fagDecides) {
        const { [questionKey(q)]: _was, ...rest } = kontrollPicked;
        kontrollPicked = rest;
      }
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
    // The round's stores: the confirmed score, and the drafts' when they were in it.
    const round = list();
    writeOvPicks(confirmedScore, {});
    if (round.some(ovDraft)) writeOvPicks(draftScore, {});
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
  // D14: «Grupper etter» and «Ta med utkast».
  if (target.matches?.("#wikiQuizPage [data-quiz-group-by]")) {
    const v = (target as HTMLSelectElement).value;
    if ((QUIZ_GROUP_BYS as readonly string[]).includes(v)) changeList({ groupBy: v as QuizGroupBy });
    return true;
  }
  if (target.matches?.("#wikiQuizPage [data-quiz-drafts]")) {
    changeList({ drafts: (target as HTMLInputElement).checked });
    return true;
  }
  if (!target.matches?.("#wikiQuizPage [data-quiz-comment]")) return false;
  const q = list()[at];
  if (!q) return true;
  const key = questionKey(q);
  edits = { ...edits, [key]: (edits[key] ?? 0) + 1 };
  const saved = (stored[key] ?? NO_ROW).comment;
  const was = (comments[key] ?? "") !== saved;
  comments = { ...comments, [key]: (target as HTMLTextAreaElement).value };
  const now = (comments[key] ?? "") !== saved;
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
    const stores = [confirmedScore, draftScore].filter((s) => e.key === null || e.key === s.key(deps.WIKI()));
    if (stores.length === 0) return;
    for (const s of stores) {
      s.held = null;
      s.refused = false;
    }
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
  saves = {};
  stored = {};
  rowSaves = {};
  chains = {};
  edits = {};
  generation++;
  for (const s of [confirmedScore, draftScore]) {
    s.held = null;
    s.refused = false;
  }
  prefs = null;
  groupOpen = {};
  filter = "alle";
  seen = {};
  resetOverview();
}
