/**
 * The fag quiz's markup (plan muninn-fag-quiz, P1): the reader's view at
 * `/wiki?wiki=<name>&quiz=1`, its rail link and its styles. DOM-free, so the
 * server can import it for the styles and a test can render it.
 *
 * Two views, as the prototype draws them:
 *  - **Øv** for everyone: the questions fag has confirmed. Pick an option, see
 *    whether it was right, the explanation, what Confluence says and the
 *    sources. The score lives in this browser only (D7).
 *  - **Kontroll** for a viewer in an answer group: the questions for their
 *    audience. Answer first, then see the key with its reasons and sources,
 *    then give a verdict (stemmer / feil / bred / usikker) with a comment. A
 *    verdict is saved as it is given (P2, `POST /api/wiki/quiz/verdict`); on a
 *    «fag must decide» question the pick is what is saved.
 *
 * P8 adds a third tab for the same viewers, «Oversikt» (`wiki-quiz-overview.ts`).
 *
 * The verdict controls are deliberately NOT in `WIKI_READONLY_BLOCKED_SELECTOR`:
 * on the pod the fag wiki is a read-only root under the read slice, which
 * hides that whole list, and the verdict route writes a DB row (like an answer
 * card), which no read-only switch refuses.
 *
 * The question text is plain text, escaped: a bank holds no markup.
 */
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { escHtml as esc, escTextarea } from "./escape.ts";
import { quoteDisplayText } from "../../../wiki/quiz/normalise.ts";
import type { QuizVerdictErrorCode } from "../../../wiki/quiz/verdict-errors.ts";
import { quizOverviewHtml, quizOverviewStyles, type QuizOverviewUi } from "./wiki-quiz-overview.ts";

export const QUIZ_PARAM = "quiz";

export type QuizStatus = "fag-decides" | "page-changed" | "objection" | "stale" | "draft" | "confirmed";

/** One question as `GET /api/wiki/quiz` sends it. */
export interface QuizQuestionView {
  file: string;
  id: string;
  topic: string;
  audience: string;
  question: string;
  options: { text: string; right: boolean; note?: string }[];
  fagDecides: boolean;
  explanation: string;
  confluence: { status: string; quote?: string; note?: string };
  sources: { kind: string; title: string; url?: string }[];
  codeNote?: string;
  restsOn: { page: string; quote: string };
  hash: string;
  status: QuizStatus;
  ov: boolean;
  kontroll: boolean;
  /** The viewer's saved verdict on this hash (P2). */
  mine?: { verdict: string; option: number | null; comment: string; savedAt: number; revision: number };
  /** The viewer saved a verdict on an earlier version only. */
  mineEarlier?: boolean;
  /** D13: the other members' rows on this hash (a group member only; absent when none). */
  others?: {
    counts: { verdict: string; option: number | null; fag: number; other: number }[];
    comments: { name: string; groups: string[]; verdict: string; option: number | null; comment: string; savedAt: number }[];
  };
}

/** A Kontroll question's save state. */
export type QuizSaveState =
  | { state: "saving" }
  | { state: "saved" }
  /** The verdict was saved, the comment was not: this instance never stores comment text (no scanner on `nais`). */
  | { state: "comment-refused" }
  /** The verdict was saved, the comment was not: the scanner refused it. */
  | { state: "comment-scanner-refused" }
  /** Another tab saved first: the stored verdict and comment were adopted. */
  | { state: "stale" }
  | { state: "error"; message: string };

export type QuizBody =
  | { state: "none" | "loading"; wiki?: string }
  | { state: "error"; wiki?: string; error?: string }
  | { state: "ok"; wiki: string; groups: string[]; questions: QuizQuestionView[]; skipped?: number };

/** What the view draws from: the fetch's state, and the reader's own state. */
export type QuizFetchState = { kind: "loading" } | { kind: "failed"; detail: string } | { kind: "body"; body: QuizBody };

export type QuizMode = "ov" | "kontroll";
export const QUIZ_VERDICTS = ["stemmer", "feil", "bred", "usikker"] as const;
export type QuizVerdict = (typeof QUIZ_VERDICTS)[number];

export interface QuizUi {
  lang: QuestionLanguage;
  mode: QuizMode;
  /** Index into the mode's list; the list's length is the summary. */
  at: number;
  /** The option picked, by {@link questionKey}. */
  picked: Readonly<Record<string, number>>;
  /** Kontroll's verdicts and comments, by key. */
  verdicts: Readonly<Record<string, QuizVerdict>>;
  comments: Readonly<Record<string, string>>;
  /** The comment as last saved, by key: the save button shows when it differs. */
  savedComments: Readonly<Record<string, string>>;
  /** Keys with a verdict (or pick) stored on this hash: the GET's `mine` or a save in this tab.
   *  D13's «what the others said» shows only then, so it never leads the viewer's own judgement. */
  savedKeys: Readonly<Record<string, boolean>>;
  /** P8 (P7's follow-up): the stored verdict or pick, by key, for the keys in `savedKeys`. The
   *  disagreement mark reads it, not the button pressed while a save runs. Absent: the shown one. */
  savedAnswers?: Readonly<Record<string, { verdict?: string; option?: number }>>;
  saves: Readonly<Record<string, QuizSaveState>>;
  /** A reader link to a wiki page by relPath, or null when the listing has none. */
  pageHref(relPath: string): string | null;
  /** D14: how Kontroll's list is grouped (default `tema`), whether a member's
   *  Øv takes in the drafts (default on), and the groups the viewer opened or
   *  closed by hand, by group key (absent: open only around the current question). */
  groupBy?: QuizGroupBy;
  drafts?: boolean;
  groupOpen?: Readonly<Record<string, boolean>>;
  /** P7: Kontroll's list filter (default `alle`). The list only: Forrige/Neste still walk every question. */
  filter?: QuizFilter;
  /** P7: this browser's previous visit to the quiz (ms), or null on the first: a comment saved after it is new. */
  since?: number | null;
  /** P8: the «Oversikt» tab is on, and what it draws from; absent: Kontroll or Øv as `mode` says. */
  overview?: QuizOverviewUi;
}

/** P7: Kontroll's list filters. */
export type QuizFilter = "alle" | "todo" | "dis" | "chg" | "new";
export const QUIZ_FILTERS: readonly QuizFilter[] = ["alle", "todo", "dis", "chg", "new"];

/** Kontroll's grouping (D14): by topic, or by what the question needs. */
export type QuizGroupBy = "tema" | "behov";
export const QUIZ_GROUP_BYS: readonly QuizGroupBy[] = ["tema", "behov"];

/** A question's identity across reloads: file, id and hash, so an edited
 *  question starts fresh. */
export function questionKey(q: Pick<QuizQuestionView, "file" | "id" | "hash">): string {
  return `${q.file}#${q.id}@${q.hash}`;
}

type OkBody = Extract<QuizBody, { state: "ok" }>;

/** A draft Øv may show a group member (D14): it has a key fag has not checked
 *  yet. Never «fag must decide» (no key), an objection (fag said the key is
 *  wrong) or page-changed (the page no longer holds the quote). */
export function ovDraft(q: QuizQuestionView): boolean {
  return !q.ov && !q.fagDecides && (q.status === "draft" || q.status === "stale");
}

/** The drafts this viewer's Øv may take in: a member's only, never a viewer in no group (D6). */
export function ovDrafts(body: Pick<OkBody, "groups" | "questions">): QuizQuestionView[] {
  return body.groups.length > 0 ? body.questions.filter(ovDraft) : [];
}

/** P7: the viewer's own answer as stored on this hash, or null when none is. */
function ownAnswer(q: QuizQuestionView, ui: QuizUi): { verdict?: string; option?: number } | null {
  const key = questionKey(q);
  if (!ui.savedKeys[key]) return null;
  const saved = ui.savedAnswers?.[key];
  if (saved) return q.fagDecides ? { option: saved.option } : { verdict: saved.verdict };
  return q.fagDecides ? { option: ui.picked[key] } : { verdict: ui.verdicts[key] };
}

/** P7: disagreement on a question's current version, the viewer's own stored answer counted in.
 *  `fag`: fag members differ (a «stemmer» against a «feil»/«bred», or two picks); `advice`: only
 *  someone outside fag differs. «Usikker» sides with no one. */
export type QuizDisagreement = "fag" | "advice" | null;
export function quizDisagreement(q: QuizQuestionView, own: { verdict?: string; option?: number } | null, viewerFag: boolean): QuizDisagreement {
  const side = (verdict: string, option: number | null | undefined): string | null =>
    q.fagDecides ? (typeof option === "number" ? String(option) : null) : verdict === "stemmer" ? "+" : verdict === "feil" || verdict === "bred" ? "-" : null;
  const fag = new Set<string>();
  const all = new Set<string>();
  for (const c of q.others?.counts ?? []) {
    const s = side(c.verdict, c.option);
    if (s === null) continue;
    if (c.fag > 0) fag.add(s);
    if (c.fag + c.other > 0) all.add(s);
  }
  const mine = own ? side(own.verdict ?? "", own.option) : null;
  if (mine !== null) {
    all.add(mine);
    if (viewerFag) fag.add(mine);
  }
  return fag.size > 1 ? "fag" : all.size > 1 ? "advice" : null;
}

/** P7: how many others have a verdict on this version (D16 shows it before the viewer's own). */
export function quizOthersCount(q: QuizQuestionView): number {
  return (q.others?.counts ?? []).reduce((n, c) => n + c.fag + c.other, 0);
}

/** P7: the others' comments saved after the viewer's previous visit. */
export function quizNewComments(q: QuizQuestionView, since: number | null | undefined): number {
  return typeof since === "number" ? (q.others?.comments ?? []).filter((c) => c.savedAt > since).length : 0;
}

/** P7: the viewer judged an earlier version only, and nothing on this one yet. */
const changedSinceJudged = (q: QuizQuestionView, ui: QuizUi) => q.mineEarlier === true && !ui.savedKeys[questionKey(q)];

/** P7: does a Kontroll question pass the list filter? «Uenighet» and «Nytt siden sist» only on a
 *  question the viewer has judged: D13 shows nothing of the others' verdicts before that. */
export function quizFilterMatches(q: QuizQuestionView, ui: QuizUi, viewerFag: boolean): boolean {
  const saved = !!ui.savedKeys[questionKey(q)];
  switch (ui.filter ?? "alle") {
    case "todo":
      return !isDone(q, ui);
    case "dis":
      return saved && quizDisagreement(q, ownAnswer(q, ui), viewerFag) !== null;
    case "chg":
      return changedSinceJudged(q, ui);
    case "new":
      return saved && quizNewComments(q, ui.since) > 0;
    default:
      return true;
  }
}

/** «Hva som trengs»: the order of the Confluence statuses after «Fag må avgjøre». */
const NEED_ORDER = ["utdatert", "uenig med koden", "ikke omtalt", "stemmer"];

export interface QuizGroup {
  key: string;
  kind: "fag" | "topic" | "need";
  /** The topic, or the Confluence status. */
  label: string;
  questions: QuizQuestionView[];
}

/** Kontroll's groups, empty ones left out: «Fag må avgjøre» first, then one
 *  group per topic in bank order, or per Confluence status in {@link NEED_ORDER}
 *  (a status the view does not know last, so no question drops out). */
export function quizGroups(questions: readonly QuizQuestionView[], by: QuizGroupBy): QuizGroup[] {
  const out: QuizGroup[] = [];
  const fag = questions.filter((q) => q.fagDecides);
  if (fag.length) out.push({ key: "fag", kind: "fag", label: "", questions: fag });
  const rest = questions.filter((q) => !q.fagDecides);
  const of = (q: QuizQuestionView) => (by === "tema" ? q.topic : q.confluence.status);
  const seen = [...new Set(rest.map(of))];
  const labels = by === "tema" ? seen : [...NEED_ORDER.filter((s) => seen.includes(s)), ...seen.filter((s) => !NEED_ORDER.includes(s))];
  for (const label of labels) {
    out.push({ key: `${by === "tema" ? "topic" : "need"}:${label}`, kind: by === "tema" ? "topic" : "need", label, questions: rest.filter((q) => of(q) === label) });
  }
  return out;
}

/** The questions a mode shows, in the order Forrige/Neste walk them: Øv in
 *  bank order, a member's drafts included unless `view.drafts` is false;
 *  Kontroll in its groups' order. */
export function quizList(body: Pick<OkBody, "groups" | "questions">, mode: QuizMode, view: Pick<QuizUi, "groupBy" | "drafts"> = {}): QuizQuestionView[] {
  if (mode === "ov") {
    const drafts = view.drafts !== false && body.groups.length > 0;
    return body.questions.filter((q) => q.ov || (drafts && ovDraft(q)));
  }
  return quizGroups(body.questions.filter((q) => q.kontroll), view.groupBy ?? "tema").flatMap((g) => g.questions);
}

/** Kontroll is offered when the viewer is in an answer group. */
export function kontrollOffered(body: QuizBody): boolean {
  return body.state === "ok" && body.groups.length > 0;
}

interface QuizWords {
  title: string;
  /** The accessible name of the Kontroll/Øv mode buttons' group. */
  modes: string;
  /** P8: the third tab. */
  overviewTab: string;
  /** The accessible name of question n's comment box (1-based). */
  commentLabel: (n: number) => string;
  ov: string;
  kontroll: string;
  ovHead: string;
  kontrollHead: string;
  ovFoot: string;
  kontrollFoot: string;
  loading: string;
  none: string;
  bankLoading: string;
  failed: string;
  retry: string;
  emptyOv: string;
  emptyKontroll: string;
  of: (a: number, b: number) => string;
  judged: (a: number, b: number) => string;
  leadOv: string;
  leadKontroll: string;
  right: string;
  wrongIs: (letter: string) => string;
  pickedRight: string;
  pickedWrong: string;
  fagThanks: string;
  fagAsk: string;
  /** D12: the texts that claim a decision, for a Kontroll viewer outside fag, whose verdicts and picks are advice. */
  advice: {
    kontrollFoot: string;
    fagThanks: string;
    fagAsk: string;
    decided: (opt: string) => string;
    groupFagWhy: string;
    /** P8b: «usikker» outside fag, where no answer counts toward the key (D12). */
    fagUnsure: string;
    /** P7: the disagreement lines, never telling a viewer outside fag to change an answer that is advice. */
    dis: { fag: string; fagDecides: string; advice: string };
  };
  sources: string;
  forDevs: string;
  restsOn: string;
  verdictHead: string;
  verdictLabels: Record<QuizVerdict, string>;
  commentPlaceholder: string;
  fagCommentHead: string;
  fagCommentPlaceholder: string;
  notSaved: string;
  saving: string;
  saved: string;
  commentRefused: string;
  /** The scanner refused the comment; the verdict was saved without it. */
  commentScannerRefused: string;
  /** Another tab saved since this one loaded: the stored verdict is shown. */
  staleOther: string;
  saveComment: string;
  /** A refused verdict POST, per `code` the route answers with. */
  saveErrors: Record<QuizVerdictErrorCode, string>;
  /** A failed save with no code the view knows (a proxy's 502, say). */
  saveFailed: string;
  earlierVersion: string;
  prev: string;
  next: string;
  toSummary: string;
  back: string;
  restart: string;
  score: (a: number, b: number) => string;
  readThese: string;
  allRight: string;
  ovScoreNote: string;
  judgedHead: string;
  judgedNote: string;
  colQuestion: string;
  colVerdict: string;
  colComment: string;
  notJudged: string;
  decided: (opt: string) => string;
  skipped: (n: number) => string;
  status: Record<QuizStatus, string>;
  confluence: Record<string, string>;
  /** D13: what the other members said, under a Kontroll question. */
  othersHead: string;
  othersNote: string;
  othersFag: (n: number) => string;
  othersOther: (n: number) => string;
  noGroup: string;
  /** D14: Kontroll's «Grupper etter» select and its groups. */
  groupBy: string;
  groupByLabels: Record<QuizGroupBy, string>;
  groupFag: string;
  groupFagWhy: string;
  /** Per Confluence status, in «Hva som trengs». */
  needNames: Record<string, string>;
  needWhy: Record<string, string>;
  /** D14: drafts in a member's Øv. */
  includeDrafts: (n: number) => string;
  draftsMarker: string;
  draftNote: string;
  summaryDrafts: (n: number) => string;
  ovFootDrafts: string;
  /** P7: coming back to Kontroll. */
  filters: string;
  filterLabels: Record<QuizFilter, string>;
  filterEmpty: string;
  welcome: (done: number, total: number) => string;
  welcomeChanged: (n: number) => string;
  welcomeNew: (n: number) => string;
  welcomeDis: (n: number) => string;
  nextTodo: string;
  yourPick: string;
  judgedNoPick: string;
  pickNotHere: string;
  /** P8b (D17): the lead on a «fag must decide» card in Kontroll, and the line after «usikker» with no pick. */
  leadFagDecides: string;
  fagUnsure: string;
  othersJudged: (n: number) => string;
  changedTag: string;
  newTag: (n: number) => string;
  disTag: Record<"fag" | "advice", string>;
  dis: { fag: string; fagDecides: string; advice: string };
  mirror: (picked: string, key: string) => string;
}

const NO: QuizWords = {
  title: "Quiz",
  modes: "Quiz-visning",
  overviewTab: "Oversikt",
  commentLabel: (n) => `Kommentar til spørsmål ${n}`,
  ov: "Øv",
  kontroll: "Kontroller fasiten",
  ovHead: "Øvebank",
  kontrollHead: "Kontrollbunke",
  ovFoot: "Bare spørsmål fag har bekreftet. Resultatet ditt lagres bare i denne nettleseren.",
  kontrollFoot: "Her tester spørsmålene wikien, ikke deg. Svar først, se fasiten, og si om den stemmer.",
  loading: "Laster quizen …",
  none: "Denne wikien har ingen quiz.",
  bankLoading: "Spørsmålsbanken er ikke på plass ennå. Prøv igjen om litt.",
  failed: "Quizen kunne ikke lastes.",
  retry: "Prøv igjen",
  emptyOv: "Fag har ikke bekreftet noen spørsmål ennå.",
  emptyKontroll: "Ingen spørsmål venter på deg.",
  of: (a, b) => `${a} av ${b}`,
  judged: (a, b) => `${a} av ${b} vurdert av deg`,
  leadOv: "Velg ett svar.",
  leadKontroll: "Svar som du ville svart en kollega. Fasiten kommer etterpå.",
  right: "Riktig.",
  wrongIs: (l) => `Ikke helt. Riktig svar er ${l}.`,
  pickedRight: "riktig",
  pickedWrong: "feil",
  fagThanks: "Takk. Valget ditt er lagret. Når svarene hentes ut, settes fasiten hvis to fra fag har valgt det samme og ingen fra fag har valgt noe annet. Har fag valgt ulikt da, går spørsmålet til den som eier quizen.",
  fagAsk: "Dette er ikke et quizspørsmål ennå. Fag må avgjøre hva regelen er: fasiten settes når to fra fag har valgt det samme og ingen fra fag har valgt noe annet.",
  advice: {
    kontrollFoot: "Her tester spørsmålene wikien, ikke deg. Svar først, se fasiten, og si om den stemmer. Vurderingen din er et råd: bare fags vurderinger bekrefter et spørsmål.",
    fagThanks: "Takk. Svaret ditt er et råd til fag.",
    fagAsk: "Dette er ikke et quizspørsmål ennå. Fag må avgjøre hva regelen er, og svaret ditt er et råd til fag.",
    fagUnsure: "Du har svart «usikker». Svaret ditt er et råd til fag. Velger du et svar senere, erstatter det «usikker».",
    decided: (o) => `ditt råd: ${o}`,
    groupFagWhy: "Ingen fasit ennå. Svaret ditt er et råd til fag.",
    dis: {
      fag: "Fag er uenige. Én innsigelse fra fag holder spørsmålet ute av Øv. Vurderingen din er et råd til fag.",
      fagDecides: "Fag har valgt ulikt. Står det slik når svarene hentes ut, går spørsmålet til den som eier quizen. Valget ditt er et råd til fag.",
      advice: "Uenighet, men bare som råd: bare fags vurderinger bekrefter eller stopper spørsmålet.",
    },
  },
  sources: "Kilder",
  forDevs: "For utviklere: hvor i koden",
  restsOn: "Hviler på",
  verdictHead: "Stemmer fasiten?",
  verdictLabels: { stemmer: "✓ Fasiten stemmer", feil: "✗ Fasiten er feil", bred: "≈ Stemmer bare for noen saker", usikker: "? Usikker" },
  commentPlaceholder: "Hva er feil, eller for hvem gjelder det ikke? (valgfritt)",
  fagCommentHead: "Begrunnelse eller kilde (valgfritt)",
  fagCommentPlaceholder: "F.eks. rundskriv, praksis, hvem som har bestemt det",
  notSaved: "Vurderingen lagres når du velger den.",
  saving: "Lagrer …",
  saved: "Lagret.",
  commentRefused: "Vurderingen er lagret, men ikke kommentaren: denne instansen lagrer ikke kommentartekst.",
  commentScannerRefused: "Kommentaren ble avvist av innholdssjekken; vurderingen er lagret uten den.",
  staleOther: "Vurderingen ble endret i en annen fane. Her er den som er lagret.",
  saveComment: "Lagre kommentaren",
  saveErrors: {
    bad_content_type: "Lagringen ble avvist: forespørselen var ikke JSON.",
    too_large: "Lagringen var for stor til å sendes. Gjør kommentaren kortere.",
    bad_request: "Lagringen ble avvist: forespørselen manglet noe. Last quizen på nytt.",
    bad_revision: "Lagringen ble avvist: ugyldig versjon. Last quizen på nytt.",
    bad_text: "Kommentaren inneholder tegn som ikke kan lagres.",
    comment_too_long: "Kommentaren er for lang.",
    no_wiki: "Denne wikien finnes ikke lenger på serveren. Last siden på nytt.",
    not_in_group: "Du er ikke i en svargruppe.",
    owner_unset: "Instansen har ingen eier (WIKI_ANSWER_OWNER), så vurderingen kan ikke lagres.",
    quiz_unavailable: "Serveren kunne ikke lese quizen. Prøv igjen om litt.",
    no_quiz: "Denne wikien har ikke lenger noen quiz.",
    unknown_question: "Spørsmålet finnes ikke lenger i banken. Last quizen på nytt.",
    question_changed: "Spørsmålet er endret siden quizen ble lastet. Last den på nytt.",
    bad_verdict: "Vurderingen ble avvist: den passer ikke til dette spørsmålet. Last quizen på nytt.",
    bad_option: "Svaret ble avvist: alternativet passer ikke til dette spørsmålet. Last quizen på nytt.",
    comments_not_stored: "Denne instansen lagrer ikke kommentartekst, så kommentaren ble ikke lagret.",
    scanner_unavailable: "Innholdssjekken svarte ikke, så verken vurderingen eller kommentaren ble lagret. Prøv igjen, eller lagre uten kommentar.",
    rate_limited: "For mange lagringer på kort tid. Vent noen minutter.",
    scanner_refused: "Kommentaren ble avvist av innholdssjekken, og vurderingen ble ikke lagret.",
    stale: "Vurderingen ble endret i en annen fane. Last quizen på nytt.",
    store_failed: "Vurderingen ble ikke lagret: serveren kunne ikke skrive den. Prøv igjen.",
  },
  saveFailed: "Lagringen feilet.",
  earlierVersion: "Du vurderte en tidligere versjon av spørsmålet. Det er endret siden.",
  prev: "← Forrige",
  next: "Neste →",
  toSummary: "Se oppsummering",
  back: "← Tilbake",
  restart: "Start på nytt",
  score: (a, b) => `${a} av ${b} riktige`,
  readThese: "Les disse sidene før neste runde:",
  allRight: "Alle riktige.",
  ovScoreNote: "Resultatet lagres bare i denne nettleseren.",
  judgedHead: "Det du har vurdert",
  judgedNote: "Vurderingene lagres når du gir dem.",
  colQuestion: "Spørsmål",
  colVerdict: "Vurdering",
  colComment: "Kommentar",
  notJudged: "ikke vurdert",
  decided: (o) => `ditt valg: ${o}`,
  skipped: (n) => `${n} spørsmål i banken kunne ikke leses og er utelatt.`,
  status: {
    confirmed: "Bekreftet av fag",
    draft: "Utkast, venter på fag",
    stale: "Endret siden fag bekreftet",
    objection: "Innsigelse fra fag",
    "page-changed": "Siden er endret",
    "fag-decides": "Fag må avgjøre regelen",
  },
  confluence: {
    stemmer: "Confluence stemmer.",
    utdatert: "Confluence er utdatert.",
    "uenig med koden": "Confluence er uenig med koden.",
    "ikke omtalt": "Confluence sier ikke noe om dette.",
  },
  othersHead: "Det de andre sa",
  othersNote: "Bare fags vurderinger bekrefter eller stopper spørsmålet; de andres er råd.",
  othersFag: (n) => `${n} fag`,
  othersOther: (n) => `${n} andre`,
  noGroup: "ingen gruppe",
  groupBy: "Grupper etter",
  groupByLabels: { tema: "Tema", behov: "Hva som trengs" },
  groupFag: "Fag må avgjøre",
  groupFagWhy: "Ingen fasit ennå. Valget ditt teller når fag avgjør regelen.",
  needNames: {
    utdatert: "Confluence er utdatert",
    "uenig med koden": "Confluence er uenig med koden",
    "ikke omtalt": "Ikke omtalt i Confluence",
    stemmer: "Stemmer med Confluence",
  },
  needWhy: {
    utdatert: "Wikien sier noe annet enn Confluence. Stemmer wikien?",
    "uenig med koden": "Confluence sier noe annet enn koden. Stemmer det wikien sier?",
    "ikke omtalt": "Bare wikien har dette. Ingen annen kilde å støtte seg på.",
    stemmer: "Wikien og Confluence er enige. Raskest å sjekke.",
  },
  includeDrafts: (n) => `Ta med utkast (${n})`,
  draftsMarker: "utkast",
  draftNote: "Utkast. Fag har ikke sjekket fasiten ennå, så den kan endre seg.",
  summaryDrafts: (n) => `${n} av spørsmålene i runden var utkast: fag har ikke sjekket fasiten ennå.`,
  ovFootDrafts: "Bekreftede spørsmål og utkast fag ikke har sjekket ennå. Resultatet ditt lagres bare i denne nettleseren.",
  filters: "Vis",
  filterLabels: { alle: "Alle", todo: "Ikke vurdert", dis: "Uenighet", chg: "Endret", new: "Nytt siden sist" },
  filterEmpty: "Ingen spørsmål i dette filteret.",
  welcome: (a, b) => `Velkommen tilbake. Du har vurdert ${a} av ${b}.`,
  welcomeChanged: (n) => (n === 1 ? "1 spørsmål er endret siden du vurderte det" : `${n} spørsmål er endret siden du vurderte dem`),
  welcomeNew: (n) => `${n} spørsmål har nye kommentarer siden sist`,
  welcomeDis: (n) => (n === 1 ? "1 av dem du har vurdert, har uenighet" : `${n} av dem du har vurdert, har uenighet`),
  nextTodo: "Neste ikke-vurderte →",
  yourPick: "ditt svar",
  judgedNoPick: "Du har vurdert dette spørsmålet.",
  leadFagDecides: "Les saken, og velg det svaret du mener er riktig. Er du usikker, kan du si det.",
  fagUnsure: "Du har svart «usikker». Et usikkert svar teller ikke når fasiten settes. Velger du et svar senere, erstatter det «usikker».",
  pickNotHere: "Hvilket svar du valgte før fasiten, lagres bare i nettleseren du brukte da.",
  othersJudged: (n) => `${n} har vurdert`,
  changedTag: "endret siden du vurderte",
  newTag: (n) => (n === 1 ? "1 ny kommentar" : `${n} nye kommentarer`),
  disTag: { fag: "uenighet i fag", advice: "uenighet (råd)" },
  dis: {
    fag: "Fag er uenige. Én innsigelse fra fag holder spørsmålet ute av Øv. Les begrunnelsene under, og endre vurderingen din hvis de overbeviser deg.",
    fagDecides: "Fag har valgt ulikt. Står det slik når svarene hentes ut, går spørsmålet til den som eier quizen. Overbeviser en begrunnelse deg, kan du endre valget ditt.",
    advice: "Uenighet, men bare som råd: bare fags vurderinger bekrefter eller stopper spørsmålet.",
  },
  mirror: (p, k) => `Du valgte ${p} før du så fasiten (${k}), men sa at fasiten stemmer. Kanskje spørsmålet er uklart? Skriv det gjerne i kommentaren.`,
};

const EN: QuizWords = {
  ...NO,
  title: "Quiz",
  modes: "Quiz view",
  overviewTab: "Overview",
  commentLabel: (n) => `Comment on question ${n}`,
  ov: "Practice",
  kontroll: "Check the key",
  ovHead: "Practice bank",
  kontrollHead: "Check queue",
  ovFoot: "Only questions fag has confirmed. Your score stays in this browser.",
  kontrollFoot: "Here the questions test the wiki, not you. Answer first, see the key, and say whether it holds.",
  loading: "Loading the quiz …",
  none: "This wiki has no quiz.",
  bankLoading: "The question bank is not in place yet. Try again shortly.",
  failed: "The quiz could not be loaded.",
  retry: "Retry",
  emptyOv: "Fag has not confirmed any question yet.",
  emptyKontroll: "No question is waiting for you.",
  of: (a, b) => `${a} of ${b}`,
  judged: (a, b) => `${a} of ${b} judged by you`,
  leadOv: "Pick one answer.",
  leadKontroll: "Answer as you would answer a colleague. The key comes after.",
  right: "Right.",
  wrongIs: (l) => `Not quite. The right answer is ${l}.`,
  pickedRight: "right",
  pickedWrong: "wrong",
  fagThanks: "Thanks. Your pick is saved. When the answers are exported, the key is set if two from fag picked the same and no one from fag picked otherwise. If fag picked differently then, the question goes to the quiz's owner.",
  fagAsk: "This is not a quiz question yet. Fag must decide the rule: the key is set once two from fag have picked the same and no one from fag has picked otherwise.",
  advice: {
    kontrollFoot: "Here the questions test the wiki, not you. Answer first, see the key, and say whether it holds. Your verdict is advice: only fag's verdicts confirm a question.",
    fagThanks: "Thanks. Your answer is advice to fag.",
    fagAsk: "This is not a quiz question yet. Fag must decide the rule; your answer is advice to fag.",
    fagUnsure: "You answered «unsure». Your answer is advice to fag. If you pick an answer later, it replaces «unsure».",
    decided: (o) => `your advice: ${o}`,
    groupFagWhy: "No key yet. Your answer is advice to fag.",
    dis: {
      fag: "Fag disagree. One objection from fag keeps the question out of Practice. Your verdict is advice to fag.",
      fagDecides: "Fag picked differently. If it stays so when the answers are exported, the question goes to the quiz's owner. Your pick is advice to fag.",
      advice: "Disagreement, but only as advice: only fag's verdicts confirm or block the question.",
    },
  },
  sources: "Sources",
  forDevs: "For developers: where in the code",
  restsOn: "Rests on",
  verdictHead: "Does the key hold?",
  verdictLabels: { stemmer: "✓ The key holds", feil: "✗ The key is wrong", bred: "≈ Holds for some cases only", usikker: "? Unsure" },
  commentPlaceholder: "What is wrong, or for whom does it not hold? (optional)",
  fagCommentHead: "Reason or source (optional)",
  fagCommentPlaceholder: "E.g. a circular, practice, who decided it",
  notSaved: "The verdict is saved when you choose it.",
  saving: "Saving …",
  saved: "Saved.",
  commentRefused: "The verdict is saved, the comment is not: this instance stores no comment text.",
  commentScannerRefused: "The comment was refused by the content check; the verdict is saved without it.",
  staleOther: "The verdict was changed in another tab. This is the saved one.",
  saveComment: "Save the comment",
  saveErrors: {
    bad_content_type: "The save was refused: the request was not JSON.",
    too_large: "The save was too large to send. Shorten the comment.",
    bad_request: "The save was refused: the request was incomplete. Reload the quiz.",
    bad_revision: "The save was refused: an invalid revision. Reload the quiz.",
    bad_text: "The comment holds characters that cannot be stored.",
    comment_too_long: "The comment is too long.",
    no_wiki: "This wiki is no longer on the server. Reload the page.",
    not_in_group: "You are not in an answer group.",
    owner_unset: "This instance has no owner (WIKI_ANSWER_OWNER), so the verdict cannot be saved.",
    quiz_unavailable: "The server could not read the quiz. Try again shortly.",
    no_quiz: "This wiki no longer has a quiz.",
    unknown_question: "The question is no longer in the bank. Reload the quiz.",
    question_changed: "The question changed since the quiz loaded. Reload it.",
    bad_verdict: "The verdict was refused: it does not fit this question. Reload the quiz.",
    bad_option: "The answer was refused: the option does not fit this question. Reload the quiz.",
    comments_not_stored: "This instance stores no comment text, so the comment was not saved.",
    scanner_unavailable: "The content check did not answer, so neither the verdict nor the comment was saved. Try again, or save without the comment.",
    rate_limited: "Too many saves in a short time. Wait a few minutes.",
    scanner_refused: "The comment was refused by the content check, and the verdict was not saved.",
    stale: "The verdict was changed in another tab. Reload the quiz.",
    store_failed: "The verdict was not saved: the server could not write it. Try again.",
  },
  saveFailed: "The save failed.",
  earlierVersion: "You judged an earlier version of this question. It has changed since.",
  prev: "← Previous",
  next: "Next →",
  toSummary: "See summary",
  back: "← Back",
  restart: "Start over",
  score: (a, b) => `${a} of ${b} right`,
  readThese: "Read these pages before the next round:",
  allRight: "All right.",
  ovScoreNote: "Your score stays in this browser.",
  judgedHead: "What you judged",
  judgedNote: "Verdicts are saved as you give them.",
  colQuestion: "Question",
  colVerdict: "Verdict",
  colComment: "Comment",
  notJudged: "not judged",
  decided: (o) => `your pick: ${o}`,
  skipped: (n) => `${n} question(s) in the bank could not be read and are left out.`,
  status: {
    confirmed: "Confirmed by fag",
    draft: "Draft, waiting for fag",
    stale: "Changed since fag confirmed it",
    objection: "Objection from fag",
    "page-changed": "The page has changed",
    "fag-decides": "Fag must decide the rule",
  },
  confluence: {
    stemmer: "Confluence agrees.",
    utdatert: "Confluence is outdated.",
    "uenig med koden": "Confluence disagrees with the code.",
    "ikke omtalt": "Confluence says nothing about this.",
  },
  othersHead: "What the others said",
  othersNote: "Only fag's verdicts confirm or block the question; the others' are advice.",
  othersFag: (n) => `${n} fag`,
  othersOther: (n) => `${n} other${n === 1 ? "" : "s"}`,
  noGroup: "no group",
  groupBy: "Group by",
  groupByLabels: { tema: "Topic", behov: "What it needs" },
  groupFag: "Fag must decide",
  groupFagWhy: "No key yet. Your pick counts when fag decides the rule.",
  needNames: {
    utdatert: "Confluence is outdated",
    "uenig med koden": "Confluence disagrees with the code",
    "ikke omtalt": "Not in Confluence",
    stemmer: "Agrees with Confluence",
  },
  needWhy: {
    utdatert: "The wiki says something other than Confluence. Is the wiki right?",
    "uenig med koden": "Confluence says something other than the code. Does what the wiki says hold?",
    "ikke omtalt": "Only the wiki has this. No other source to lean on.",
    stemmer: "The wiki and Confluence agree. Quickest to check.",
  },
  includeDrafts: (n) => `Include drafts (${n})`,
  draftsMarker: "drafts",
  draftNote: "Draft. Fag has not checked the key yet, so it may change.",
  summaryDrafts: (n) => `${n} of the questions in this round were drafts: fag has not checked the key yet.`,
  ovFootDrafts: "Confirmed questions and drafts fag has not checked yet. Your score stays in this browser.",
  filters: "Show",
  filterLabels: { alle: "All", todo: "Not judged", dis: "Disagreement", chg: "Changed", new: "New since last time" },
  filterEmpty: "No questions in this filter.",
  welcome: (a, b) => `Welcome back. You have judged ${a} of ${b}.`,
  welcomeChanged: (n) => (n === 1 ? "1 question has changed since you judged it" : `${n} questions have changed since you judged them`),
  welcomeNew: (n) => (n === 1 ? "1 question has new comments since last time" : `${n} questions have new comments since last time`),
  welcomeDis: (n) => (n === 1 ? "1 of those you judged has disagreement" : `${n} of those you judged have disagreement`),
  nextTodo: "Next not judged →",
  yourPick: "your answer",
  judgedNoPick: "You have judged this question.",
  leadFagDecides: "Read the case, then pick the answer you think is right. If you are unsure, you can say so.",
  fagUnsure: "You answered «unsure». An unsure answer does not count when the key is set. If you pick an answer later, it replaces «unsure».",
  pickNotHere: "Which answer you picked before the key is kept only in the browser you used then.",
  othersJudged: (n) => `${n} judged`,
  changedTag: "changed since you judged",
  newTag: (n) => (n === 1 ? "1 new comment" : `${n} new comments`),
  disTag: { fag: "fag disagree", advice: "disagreement (advice)" },
  dis: {
    fag: "Fag disagree. One objection from fag keeps the question out of Practice. Read the reasons below, and change your verdict if they convince you.",
    fagDecides: "Fag picked differently. If it stays so when the answers are exported, the question goes to the quiz's owner. If a reason convinces you, you can change your pick.",
    advice: "Disagreement, but only as advice: only fag's verdicts confirm or block the question.",
  },
  mirror: (p, k) => `You picked ${p} before you saw the key (${k}), but said the key holds. Is the question unclear? Say so in the comment.`,
};

export function quizWords(lang: QuestionLanguage): QuizWords {
  return lang === "no" ? NO : EN;
}

const LETTERS = "ABCDEFGHIJ";
const letter = (n: number) => LETTERS[n] ?? String(n + 1);

const STATUS_TONE: Record<QuizStatus, string> = {
  confirmed: "ok",
  draft: "info",
  stale: "warn",
  objection: "bad",
  "page-changed": "warn",
  "fag-decides": "warn",
};

/** `ikke omtalt` (D10) has no tone: Confluence neither agrees nor errs. */
const CONFLUENCE_TONE: Record<string, string> = { stemmer: "ok", utdatert: "bad", "uenig med koden": "warn", "ikke omtalt": "" };

/** The rail's «Quiz» link, above the rail's own sections. */
export function quizRailLinkHtml(href: string, selected: boolean, lang: QuestionLanguage): string {
  return (
    `<a class="wiki-quiz-rail-link${selected ? " sel" : ""}" href="${esc(href)}" data-quiz-open${selected ? ' aria-current="page"' : ""}>` +
    `<span aria-hidden="true">?</span> ${esc(quizWords(lang).title)}</a>`
  );
}

/** The paragraphs of a plain-text field: blank lines split them. */
function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join("");
}

function statusChip(q: QuizQuestionView, w: QuizWords): string {
  return `<span class="wiki-quiz-chip ${STATUS_TONE[q.status]}" data-quiz-status="${esc(q.status)}">${esc(w.status[q.status])}</span>`;
}

/** D14: the drafts a member's Øv takes in right now (none when the toggle is off). */
const draftsOn = (body: OkBody, ui: QuizUi) => (ui.drafts !== false ? ovDrafts(body).length : 0);

function tabsHtml(body: OkBody, ui: QuizUi, w: QuizWords): string {
  if (!kontrollOffered(body)) return "";
  const marker = draftsOn(body, ui) ? ` <span class="wiki-quiz-chip info" data-quiz-drafts-marker>${esc(w.draftsMarker)}</span>` : "";
  const on = ui.overview ? "oversikt" : ui.mode;
  const tab = (mode: QuizMode | "oversikt", label: string, extra = "") =>
    `<button type="button" data-quiz-mode="${mode}" aria-pressed="${on === mode}">${esc(label)}${extra}</button>`;
  return `<div class="wiki-quiz-tabs" role="group" aria-label="${esc(w.modes)}">${tab("kontroll", w.kontroll)}${tab("ov", w.ov, marker)}${tab("oversikt", w.overviewTab)}</div>`;
}

/** D14: Øv's «Ta med utkast (N)» for a member with drafts to take in; nothing otherwise (D6). */
function draftsToggleHtml(body: OkBody, ui: QuizUi, w: QuizWords): string {
  const n = ovDrafts(body).length;
  if (ui.mode !== "ov" || n === 0) return "";
  return `<label class="wiki-quiz-drafts"><input type="checkbox" data-quiz-drafts${ui.drafts !== false ? " checked" : ""}> ${esc(w.includeDrafts(n))}</label>`;
}

/** Judged by the viewer, as «X av Y vurdert av deg» counts it; in Øv, answered. */
function isDone(q: QuizQuestionView, ui: QuizUi): boolean {
  const key = questionKey(q);
  return ui.mode === "kontroll" ? ui.verdicts[key] !== undefined || (q.fagDecides && ui.picked[key] !== undefined) : ui.picked[key] !== undefined;
}

/** P7: a Kontroll row's tags. What the others said (disagreement, new comments) only once the
 *  viewer's own verdict is stored (D13); before it, only how many have judged (D16). */
function kontrollTags(q: QuizQuestionView, ui: QuizUi, w: QuizWords, viewerFag: boolean): string {
  const out: string[] = [];
  if (ui.savedKeys[questionKey(q)]) {
    const dis = quizDisagreement(q, ownAnswer(q, ui), viewerFag);
    if (dis) out.push(`<span class="wiki-quiz-chip bad" data-quiz-tag="dis">${esc(w.disTag[dis])}</span>`);
    const n = quizNewComments(q, ui.since);
    if (n) out.push(`<span class="wiki-quiz-chip info" data-quiz-tag="new">${esc(w.newTag(n))}</span>`);
  } else {
    if (changedSinceJudged(q, ui)) out.push(`<span class="wiki-quiz-chip warn" data-quiz-tag="chg">${esc(w.changedTag)}</span>`);
    const n = quizOthersCount(q);
    if (n) out.push(`<span class="wiki-quiz-chip" data-quiz-tag="count">${esc(w.othersJudged(n))}</span>`);
  }
  return out.length ? " " + out.join(" ") : "";
}

/** One list row; `n` indexes the mode's whole list. `topic`: the small topic
 *  line (Øv's flat list and «Hva som trengs»; Tema's group name says it). */
function itemHtml(q: QuizQuestionView, n: number, ui: QuizUi, w: QuizWords, topic: "plain" | "line" | "none", viewerFag = false): string {
  const key = questionKey(q);
  const p = ui.picked[key];
  let mark = "";
  if (ui.mode === "ov" && p !== undefined) {
    mark = q.options[p]?.right
      ? `<span class="wiki-quiz-chip ok">${esc(w.pickedRight)}</span>`
      : `<span class="wiki-quiz-chip bad">${esc(w.pickedWrong)}</span>`;
  }
  const v = ui.verdicts[key];
  if (ui.mode === "kontroll" && v) mark = `<span class="wiki-quiz-chip">${esc(w.verdictLabels[v])}</span>`;
  if (ui.mode === "kontroll") mark += kontrollTags(q, ui, w, viewerFag);
  const t = topic === "plain" ? `${esc(q.topic)}${ui.mode === "kontroll" ? " " + statusChip(q, w) : ""} ` : `${topic === "line" ? `<span class="topic">${esc(q.topic)}</span> ` : ""}${statusChip(q, w)} `;
  return (
    `<li><button type="button" data-quiz-go="${n}"${n === ui.at ? ' aria-current="true"' : ""}>` +
    `<span class="t">${esc(q.question)}</span>` +
    `<span class="m">${t}${mark}</span></button></li>`
  );
}

/** Kontroll's list in groups (D14): the select, then each group with its count and bar. */
function groupsHtml(body: OkBody, list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  const by = ui.groupBy ?? "tema";
  const current = list[ui.at];
  const select =
    `<label class="wiki-quiz-groupby">${esc(w.groupBy)} <select data-quiz-group-by aria-label="${esc(w.groupBy)}">` +
    QUIZ_GROUP_BYS.map((g) => `<option value="${g}"${g === by ? " selected" : ""}>${esc(w.groupByLabels[g])}</option>`).join("") +
    `</select></label>`;
  const viewerFag = body.groups.includes("fag");
  let offset = 0;
  const groups = quizGroups(body.questions.filter((q) => q.kontroll), by)
    .map((g) => {
      const start = offset;
      offset += g.questions.length;
      const rows = g.questions.map((q, i) => ({ q, n: start + i })).filter(({ q }) => quizFilterMatches(q, ui, viewerFag));
      if (rows.length === 0) return "";
      const n = g.questions.filter((q) => isDone(q, ui)).length;
      const pct = Math.round((100 * n) / g.questions.length);
      // Under a filter every group with a match opens: the filter is how the viewer finds those rows.
      const open = ui.groupOpen?.[g.key] ?? ((ui.filter ?? "alle") !== "alle" || (current !== undefined && g.questions.includes(current)));
      const name = g.kind === "fag" ? w.groupFag : g.kind === "need" ? (w.needNames[g.label] ?? g.label) : g.label;
      const why = g.kind === "fag" ? w.groupFagWhy : g.kind === "need" ? (w.needWhy[g.label] ?? "") : "";
      const items = rows.map(({ q, n }) => itemHtml(q, n, ui, w, by === "behov" ? "line" : "none", viewerFag)).join("");
      return (
        `<details class="wiki-quiz-group"${open ? " open" : ""}><summary data-quiz-group="${esc(g.key)}">` +
        `<span class="chev" aria-hidden="true">▸</span><span class="gname">${esc(name)}</span><span class="gcount">${n}/${g.questions.length}</span>` +
        (why ? `<span class="gwhy">${esc(why)}</span>` : "") +
        `<span class="gbar"><span style="width:${pct}%"></span></span></summary><ul class="wiki-quiz-list">${items}</ul></details>`
      );
    })
    .join("");
  return filtersHtml(body, ui, w) + select + (groups || `<p class="wiki-quiz-note" data-quiz-filter-empty>${esc(w.filterEmpty)}</p>`);
}

/** P7: Kontroll's filter buttons, each with its count. */
function filtersHtml(body: OkBody, ui: QuizUi, w: QuizWords): string {
  const viewerFag = body.groups.includes("fag");
  const qs = body.questions.filter((q) => q.kontroll);
  const buttons = QUIZ_FILTERS.map((f) => {
    const n = qs.filter((q) => quizFilterMatches(q, { ...ui, filter: f }, viewerFag)).length;
    return `<button type="button" data-quiz-filter="${f}" aria-pressed="${(ui.filter ?? "alle") === f}">${esc(w.filterLabels[f])} <span class="n">${n}</span></button>`;
  }).join("");
  return `<div class="wiki-quiz-filters" role="group" aria-label="${esc(w.filters)}">${buttons}</div>`;
}

/** P7: the line above Kontroll for a viewer who has judged some but not all: how far they are,
 *  what changed since, and a jump to the next question they have not judged. */
function welcomeHtml(body: OkBody, list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  // Only for a viewer back from an earlier visit: rows the GET brought, not saves made on this one.
  if (ui.mode !== "kontroll" || !list.some((q) => q.mine || q.mineEarlier)) return "";
  const done = list.filter((q) => isDone(q, ui)).length;
  const viewerFag = body.groups.includes("fag");
  const count = (f: QuizFilter) => list.filter((q) => quizFilterMatches(q, { ...ui, filter: f }, viewerFag)).length;
  const links = (
    [
      ["chg", count("chg"), w.welcomeChanged],
      ["new", count("new"), w.welcomeNew],
      ["dis", count("dis"), w.welcomeDis],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([f, n, text]) => `<li><button type="button" class="link" data-quiz-welcome-filter="${f}">${esc(text(n))}</button></li>`)
    .join("");
  const next = done < list.length ? `<button type="button" class="next" data-quiz-next-todo>${esc(w.nextTodo)}</button>` : "";
  return `<div class="wiki-quiz-welcome" data-quiz-welcome><div><strong>${esc(w.welcome(done, list.length))}</strong>${links ? `<ul>${links}</ul>` : ""}</div>${next}</div>`;
}

function sideHtml(body: OkBody, list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  const done = list.filter((q) => isDone(q, ui)).length;
  const pct = list.length ? Math.round((100 * done) / list.length) : 0;
  const items = ui.mode === "kontroll" ? groupsHtml(body, list, ui, w) : `<ul class="wiki-quiz-list">${list.map((q, n) => itemHtml(q, n, ui, w, "plain")).join("")}</ul>`;
  const head = ui.mode === "kontroll" ? w.kontrollHead : w.ovHead;
  const foot = ui.mode === "kontroll" ? w.kontrollFoot : list.some(ovDraft) ? w.ovFootDrafts : w.ovFoot;
  return (
    `<aside class="wiki-quiz-side"><h2>${esc(head)}</h2>` +
    `<div class="wiki-quiz-progress"><span style="width:${pct}%"></span></div>` +
    `<div class="wiki-quiz-count">${esc(ui.mode === "kontroll" ? w.judged(done, list.length) : w.of(done, list.length))}</div>` +
    items +
    `<div class="wiki-quiz-foot">${esc(foot)}</div></aside>`
  );
}

function sourcesHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords): string {
  const items = q.sources
    .map((s) => {
      const title = s.url && /^https?:\/\//i.test(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>` : esc(s.title);
      return `<li><span class="kind">${esc(s.kind)}</span>${title}</li>`;
    })
    .join("");
  const href = ui.pageHref(q.restsOn.page);
  const page = q.restsOn.page.replace(/^.*\//, "").replace(/\.md$/, "");
  const rests = `<li><span class="kind">${esc(w.restsOn)}</span>${href ? `<a href="${esc(href)}" data-relpath="${esc(q.restsOn.page)}">${esc(page)}</a>` : `<span data-unlisted="${esc(q.restsOn.page)}">${esc(page)}</span>`}<blockquote>«${esc(quoteDisplayText(q.restsOn.quote))}»</blockquote></li>`;
  const dev = q.codeNote ? `<details class="wiki-quiz-dev"><summary>${esc(w.forDevs)}</summary><p>${esc(q.codeNote)}</p></details>` : "";
  return `<div class="wiki-quiz-src"><h3>${esc(w.sources)}</h3><ul>${items}${rests}</ul>${dev}</div>`;
}

function confluenceHtml(q: QuizQuestionView, w: QuizWords): string {
  const c = q.confluence;
  return (
    `<div class="wiki-quiz-cstat ${CONFLUENCE_TONE[c.status] ?? ""}"><span class="h">${esc(w.confluence[c.status] ?? c.status)}</span>` +
    (c.quote ? `<blockquote>«${esc(c.quote)}»</blockquote>` : "") +
    (c.note ? paragraphs(c.note) : "") +
    `</div>`
  );
}

/** The save line under a Kontroll question: where its verdict stands, and
 *  «Save the comment» once a verdict is given and the comment differs from
 *  the one saved. */
function saveLineHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords): string {
  const key = questionKey(q);
  // D17: on a «fag must decide» question a pick or an «usikker» is given.
  const given = ui.verdicts[key] !== undefined || (q.fagDecides && ui.picked[key] !== undefined);
  const save = ui.saves[key];
  const text = !save
    ? w.notSaved
    : save.state === "error"
      ? save.message
      : { saving: w.saving, saved: w.saved, "comment-refused": w.commentRefused, "comment-scanner-refused": w.commentScannerRefused, stale: w.staleOther }[save.state];
  const tone = save?.state === "error" || save?.state === "stale" ? " warn" : save?.state === "saved" ? " ok" : "";
  const dirty = given && save?.state !== "saving" && (ui.comments[key] ?? "") !== (ui.savedComments[key] ?? "");
  const button = dirty ? ` <button type="button" class="wiki-quiz-save" data-quiz-save>${esc(w.saveComment)}</button>` : "";
  const earlier = q.mineEarlier && !q.mine ? `<div class="hint">${esc(w.earlierVersion)}</div>` : "";
  return `<div class="hint${tone}" role="status" data-quiz-save-state="${save?.state ?? "none"}">${esc(text)}${button}</div>${earlier}`;
}

function verdictHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords): string {
  const key = questionKey(q);
  const comment = ui.comments[key];
  const label = `aria-label="${esc(w.commentLabel(ui.at + 1))}"`;
  if (q.fagDecides) {
    // D17: «usikker» with no pick; a pick shown takes its place.
    const unsure = ui.verdicts[key] === "usikker" && ui.picked[key] === undefined;
    return (
      `<div class="wiki-quiz-fb"><h3>${esc(w.fagCommentHead)}</h3>` +
      `<div class="row"><button type="button" data-quiz-verdict="usikker" aria-pressed="${unsure}">${esc(w.verdictLabels.usikker)}</button></div>` +
      `<textarea data-quiz-comment ${label} placeholder="${esc(w.fagCommentPlaceholder)}">${escTextarea(comment)}</textarea>` +
      saveLineHtml(q, ui, w) +
      `</div>`
    );
  }
  // Never disabled while a save runs: the controller queues saves per question,
  // and a disabled button would drop a keyboard user's focus on the repaint.
  const buttons = QUIZ_VERDICTS.map(
    (v) => `<button type="button" data-quiz-verdict="${v}" aria-pressed="${ui.verdicts[key] === v}">${esc(w.verdictLabels[v])}</button>`,
  ).join("");
  return (
    `<div class="wiki-quiz-fb"><h3>${esc(w.verdictHead)}</h3><div class="row">${buttons}</div>` +
    `<textarea data-quiz-comment ${label} placeholder="${esc(w.commentPlaceholder)}">${escTextarea(comment)}</textarea>` +
    saveLineHtml(q, ui, w) +
    `</div>`
  );
}

/** D13: the other members' verdicts on this hash, counted fag and other, and
 *  their comments, newest first. A row with no comment is counted, not listed. */
function othersHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords, viewerFag: boolean): string {
  const o = q.others;
  if (!o || !ui.savedKeys[questionKey(q)] || (o.counts.length === 0 && o.comments.length === 0)) return "";
  // A «fag must decide» row is a pick (stored as `usikker`), labelled by the option, or «usikker» with no pick (D17).
  const what = (verdict: string, option: number | null) =>
    option !== null ? `${letter(option)}. ${q.options[option]?.text ?? ""}`.trim() : (w.verdictLabels[verdict as QuizVerdict] ?? verdict);
  const counts = o.counts
    .map((c) => {
      const parts = [c.fag ? w.othersFag(c.fag) : "", c.other ? w.othersOther(c.other) : ""].filter(Boolean).join(" · ");
      return `<li>${esc(what(c.verdict, c.option))}: ${esc(parts)}</li>`;
    })
    .join("");
  const comments = o.comments
    .filter((c) => c.comment.trim() !== "")
    .map(
      (c) =>
        `<li class="wiki-quiz-others-c"><span class="who">${esc(c.name)}</span> <span class="grp">(${esc(c.groups.length ? c.groups.join(", ") : w.noGroup)})</span> · ` +
        `<span class="v">${esc(what(c.verdict, c.option))}</span><blockquote>«${esc(c.comment)}»</blockquote></li>`,
    )
    .join("");
  const dis = quizDisagreement(q, ownAnswer(q, ui), viewerFag);
  const call = dis ? `<p class="wiki-quiz-dis ${dis}" data-quiz-dis="${dis}">${esc(dis === "advice" ? w.dis.advice : q.fagDecides ? w.dis.fagDecides : w.dis.fag)}</p>` : "";
  return (
    `<div class="wiki-quiz-others" data-quiz-others><h3>${esc(w.othersHead)}</h3>` +
    call +
    `<ul class="counts">${counts}</ul><p class="note">${esc(w.othersNote)}</p>` +
    (comments ? `<ul class="comments">${comments}</ul>` : "") +
    `</div>`
  );
}

/** P7: the viewer picked a wrong option, then said the key holds: a hint the question may read
 *  unclearly. From this browser's pick, so only the viewer sees it. */
function mirrorHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords, right: number): string {
  const key = questionKey(q);
  const p = ui.picked[key];
  if (q.fagDecides || p === undefined || q.options[p]?.right || ui.verdicts[key] !== "stemmer" || !ui.savedKeys[key]) return "";
  return `<p class="wiki-quiz-mirror" data-quiz-mirror>${esc(w.mirror(letter(p), letter(right)))}</p>`;
}

function cardHtml(q: QuizQuestionView, list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords, viewerFag = false): string {
  const key = questionKey(q);
  const p = ui.picked[key];
  // P7: a verdict stored on this hash opens the key too, also when this browser does not know the pick.
  const savedOnly = p === undefined && ui.mode === "kontroll" && !q.fagDecides && !!ui.savedKeys[key];
  const changeable = q.fagDecides && ui.mode === "kontroll";
  // P8b (D17): such a card in Kontroll shows its case before the pick, and may hold «usikker» with no pick.
  const unsure = changeable && p === undefined && ui.verdicts[key] === "usikker";
  const answered = p !== undefined || savedOnly || unsure;
  const opts = q.options
    .map((o, n) => {
      let cls = "";
      if (answered && !q.fagDecides) cls = o.right ? " right" : n === p ? " wrong" : "";
      if (answered && q.fagDecides && n === p) cls = " right";
      const note = (answered || changeable) && o.note ? `<span class="note">${esc(o.note)}</span>` : "";
      const yours = ui.mode === "kontroll" && !q.fagDecides && n === p ? `<span class="wiki-quiz-chip info yours">${esc(w.yourPick)}</span>` : "";
      // A «fag must decide» pick in Kontroll stays changeable (D9): pressed, not locked.
      const lock = changeable ? ` aria-pressed="${n === p}"` : answered ? " disabled" : "";
      return `<button type="button" class="wiki-quiz-opt${cls}" data-quiz-pick="${n}"${lock}><span class="k">${letter(n)}</span><span>${esc(o.text)}${yours}${note}</span></button>`;
    })
    .join("");
  const caseHtml = `<div class="wiki-quiz-explain">${paragraphs(q.explanation)}</div>` + confluenceHtml(q, w) + sourcesHtml(q, ui, w);
  let before = "";
  let after = "";
  if (changeable) {
    // P8b (D17): the case first, then the options; after them what is given, «usikker» and the comment.
    before = caseHtml;
    const given =
      p !== undefined
        ? `<div class="wiki-quiz-verdict neutral" role="status" tabindex="-1">${esc(w.fagThanks)}</div>`
        : unsure
          ? `<div class="wiki-quiz-verdict neutral" role="status" tabindex="-1" data-quiz-unsure>${esc(w.fagUnsure)}</div>`
          : "";
    after = given + verdictHtml(q, ui, w) + othersHtml(q, ui, w, viewerFag);
  } else if (answered) {
    const right = q.options.findIndex((o) => o.right);
    const verdict = q.fagDecides
      ? `<div class="wiki-quiz-verdict neutral" role="status" tabindex="-1">${esc(w.fagThanks)}</div>`
      : p === undefined
        ? `<div class="wiki-quiz-verdict neutral" role="status" tabindex="-1" data-quiz-judged>${esc(w.judgedNoPick)}</div><p class="muted">${esc(w.pickNotHere)}</p>`
        : q.options[p]?.right
        ? `<div class="wiki-quiz-verdict ok" role="status" tabindex="-1">${esc(w.right)}</div>`
        : `<div class="wiki-quiz-verdict bad" role="status" tabindex="-1">${esc(w.wrongIs(letter(right)))}</div>`;
    after =
      verdict +
      caseHtml +
      (ui.mode === "kontroll" ? verdictHtml(q, ui, w) + mirrorHtml(q, ui, w, right) + othersHtml(q, ui, w, viewerFag) : "");
  }
  const last = ui.at === list.length - 1;
  return (
    `<div class="wiki-quiz-card" data-quiz-key="${esc(key)}">` +
    (ui.mode === "ov" && ovDraft(q) ? `<div class="wiki-quiz-draft-note" data-quiz-draft-note>${esc(w.draftNote)}</div>` : "") +
    `<div class="top"><span class="wiki-quiz-chip">${esc(q.topic)}</span>` +
    (q.audience !== "fag" ? `<span class="wiki-quiz-chip info">${esc(q.audience)}</span>` : "") +
    (ui.mode === "kontroll" ? statusChip(q, w) : "") +
    `<span class="pos">${esc(w.of(ui.at + 1, list.length))}</span></div>` +
    `<h2>${esc(q.question)}</h2>` +
    (q.fagDecides && ui.mode === "kontroll" ? `<div class="wiki-quiz-ask">${esc(w.fagAsk)}</div>` : "") +
    (changeable ? (answered ? "" : `<p class="lead">${esc(w.leadFagDecides)}</p>`) : answered ? "" : `<p class="lead">${esc(ui.mode === "kontroll" ? w.leadKontroll : w.leadOv)}</p>`) +
    before +
    `<div class="wiki-quiz-opts">${opts}</div>${after}` +
    `<div class="wiki-quiz-nav"><button type="button" class="ghost" data-quiz-step="-1"${ui.at === 0 ? " disabled" : ""}>${esc(w.prev)}</button>` +
    `<button type="button" data-quiz-step="1">${esc(last ? w.toSummary : w.next)}</button></div></div>`
  );
}

function summaryHtml(list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  if (ui.mode === "ov") {
    const answered = list.filter((q) => ui.picked[questionKey(q)] !== undefined);
    const right = answered.filter((q) => q.options[ui.picked[questionKey(q)]!]?.right);
    const wrong = answered.filter((q) => !q.options[ui.picked[questionKey(q)]!]?.right);
    const pages = [...new Set(wrong.map((q) => q.restsOn.page))];
    const read = pages.length
      ? `<p>${esc(w.readThese)}</p><ul>${pages
          .map((pg) => {
            const href = ui.pageHref(pg);
            const name = pg.replace(/^.*\//, "").replace(/\.md$/, "");
            return `<li>${href ? `<a href="${esc(href)}" data-relpath="${esc(pg)}">${esc(name)}</a>` : `<span data-unlisted="${esc(pg)}">${esc(name)}</span>`}</li>`;
          })
          .join("")}</ul>`
      : `<p>${esc(w.allRight)}</p>`;
    const drafts = list.filter(ovDraft).length;
    return (
      `<div class="wiki-quiz-card summary" data-quiz-summary="ov"><h2>${esc(w.score(right.length, list.length))}</h2>${read}` +
      (drafts ? `<p class="muted" data-quiz-summary-drafts>${esc(w.summaryDrafts(drafts))}</p>` : "") +
      `<p class="muted">${esc(w.ovScoreNote)}</p>` +
      `<div class="wiki-quiz-nav"><button type="button" class="ghost" data-quiz-step="-1">${esc(w.back)}</button>` +
      `<button type="button" data-quiz-restart>${esc(w.restart)}</button></div></div>`
    );
  }
  const rows = list
    .map((q) => {
      const key = questionKey(q);
      const v = ui.verdicts[key];
      const p = ui.picked[key];
      const cell = v
        ? esc(w.verdictLabels[v])
        : q.fagDecides && p !== undefined
          ? esc(w.decided(q.options[p]?.text ?? ""))
          : `<span class="muted">${esc(w.notJudged)}</span>`;
      // The stored comment: one only typed in the box is not given yet.
      return `<tr><td>${esc(q.question)}</td><td>${cell}</td><td>${esc(ui.savedComments[key] ?? "")}</td></tr>`;
    })
    .join("");
  return (
    `<div class="wiki-quiz-card summary" data-quiz-summary="kontroll"><h2>${esc(w.judgedHead)}</h2><p class="muted">${esc(w.judgedNote)}</p>` +
    `<table class="wiki-quiz-tbl"><tr><th>${esc(w.colQuestion)}</th><th>${esc(w.colVerdict)}</th><th>${esc(w.colComment)}</th></tr>${rows}</table>` +
    `<div class="wiki-quiz-nav"><button type="button" class="ghost" data-quiz-step="-1">${esc(w.back)}</button></div></div>`
  );
}

/** The whole pane for a fetch state. */
export function quizPaneHtml(state: QuizFetchState, ui: QuizUi): string {
  const base = quizWords(ui.lang);
  // D12: Kontroll is open to every answer group, but only fag's verdicts and picks count (D8, D9).
  const advice = state.kind === "body" && state.body.state === "ok" && !state.body.groups.includes("fag");
  const w = advice ? { ...base, ...base.advice } : base;
  const shell = (inner: string) => `<div class="wiki-quiz" id="wikiQuizPage"><div class="wiki-quiz-head"><h1>${esc(w.title)}</h1></div>${inner}</div>`;
  if (state.kind === "loading") return shell(`<p class="wiki-quiz-note" role="status" data-quiz-state="loading">${esc(w.loading)}</p>`);
  if (state.kind === "failed") {
    return shell(`<p class="wiki-quiz-note warn" role="status" data-quiz-state="failed">${esc(w.failed)} <button type="button" data-quiz-retry>${esc(w.retry)}</button></p>`);
  }
  const body = state.body;
  if (body.state === "none") return shell(`<p class="wiki-quiz-note" data-quiz-state="none">${esc(w.none)}</p>`);
  if (body.state === "loading") {
    return shell(`<p class="wiki-quiz-note" role="status" data-quiz-state="bank-loading">${esc(w.bankLoading)} <button type="button" data-quiz-retry>${esc(w.retry)}</button></p>`);
  }
  if (body.state !== "ok") {
    return shell(`<p class="wiki-quiz-note warn" role="status" data-quiz-state="failed">${esc(w.failed)} <button type="button" data-quiz-retry>${esc(w.retry)}</button></p>`);
  }
  const skipped = body.skipped && kontrollOffered(body) ? `<p class="wiki-quiz-note warn">${esc(w.skipped(body.skipped))}</p>` : "";
  // P8: the overview, for the viewers Kontroll is for (the route refuses anyone else too).
  if (ui.overview && kontrollOffered(body)) {
    const kontrollKeys = new Set(body.questions.filter((q) => q.kontroll).map((q) => `${q.file}#${q.id}`));
    return shell(tabsHtml(body, ui, w) + skipped + quizOverviewHtml({ ...ui.overview, kontrollKeys }));
  }
  const list = quizList(body, ui.mode, ui);
  if (list.length === 0) {
    return shell(
      tabsHtml(body, ui, w) +
        draftsToggleHtml(body, ui, w) +
        skipped +
        `<p class="wiki-quiz-note" data-quiz-state="empty">${esc(ui.mode === "kontroll" ? w.emptyKontroll : w.emptyOv)}</p>`,
    );
  }
  const at = Math.max(0, Math.min(ui.at, list.length));
  const u = { ...ui, at };
  const main = at === list.length ? summaryHtml(list, u, w) : cardHtml(list[at]!, list, u, w, body.groups.includes("fag"));
  return shell(
    tabsHtml(body, u, w) +
      draftsToggleHtml(body, u, w) +
      skipped +
      welcomeHtml(body, list, u, w) +
      `<div class="wiki-quiz-grid" data-quiz-mode-shown="${ui.mode}">${sideHtml(body, list, u, w)}<main>${main}</main></div>`,
  );
}

/** The quiz's CSS, theme tokens only. */
export function quizStyles(): string {
  return quizOverviewStyles() + `
    .wiki-quiz-rail-link {
      display: flex; align-items: center; gap: 8px; margin: 6px 8px 8px; padding: 7px 10px;
      border: 1px solid var(--border-secondary); border-radius: 8px; background: var(--bg-surface);
      color: var(--text-primary); text-decoration: none; font-size: 13px; font-weight: 600;
    }
    .wiki-quiz-rail-link:hover { border-color: var(--text-dim); }
    .wiki-quiz-rail-link.sel { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel)); }
    .wiki-quiz-rail-link > span { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 11px; }
    .wiki-quiz { max-width: 1080px; container-type: inline-size; }
    .wiki-quiz-head h1 { margin: 0 0 12px; font-size: 22px; color: var(--text-primary); }
    .wiki-quiz-note { color: var(--text-secondary); font-size: 14px; }
    .wiki-quiz-note.warn { color: var(--tone-warn); }
    .wiki-quiz-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin: 0 0 14px; }
    .wiki-quiz button { font: inherit; color: inherit; cursor: pointer; }
    .wiki-quiz-tabs button { border: 1px solid var(--border-secondary); background: var(--bg-surface); padding: 5px 14px; border-radius: 99px; font-size: 13.5px; }
    .wiki-quiz-tabs button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .wiki-quiz-grid { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 18px; align-items: start; }
    /* By the pane's width, not the viewport's: the rail and the right panel take most of a laptop screen. */
    @container (max-width: 720px) { .wiki-quiz-grid { grid-template-columns: minmax(0, 1fr); } }
    .wiki-quiz-side { background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 12px; padding: 12px; }
    .wiki-quiz-side h2 { font-size: 11.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-dim); margin: 2px 4px 8px; }
    .wiki-quiz-progress { height: 6px; background: var(--bg-inset); border-radius: 99px; overflow: hidden; margin: 6px 4px 6px; }
    .wiki-quiz-progress > span { display: block; height: 100%; background: var(--tone-good); }
    .wiki-quiz-count { font-size: 12px; color: var(--text-secondary); margin: 0 4px 8px; }
    .wiki-quiz-list { list-style: none; margin: 0; padding: 0; }
    .wiki-quiz-list button { display: block; width: 100%; text-align: left; border: 0; background: none; padding: 7px 8px; border-radius: 8px; }
    .wiki-quiz-list button:hover { background: var(--bg-surface); }
    .wiki-quiz-list button[aria-current="true"] { background: color-mix(in srgb, var(--accent) 14%, var(--bg-panel)); }
    .wiki-quiz-list .t { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 13px; color: var(--text-primary); }
    .wiki-quiz-list .topic { color: var(--text-dim); }
    .wiki-quiz-groupby { display: flex; gap: 6px; align-items: center; font-size: 12.5px; color: var(--text-secondary); margin: 4px 4px 8px; }
    .wiki-quiz-groupby select { font: inherit; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 6px; padding: 2px 6px; }
    .wiki-quiz-group { border-top: 1px solid var(--border-primary); padding: 4px 0; }
    .wiki-quiz-group > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: 14px 1fr auto; gap: 2px 6px; align-items: center; padding: 6px 4px; border-radius: 8px; }
    .wiki-quiz-group > summary::-webkit-details-marker { display: none; }
    .wiki-quiz-group > summary .chev { color: var(--text-dim); transition: transform .15s; }
    .wiki-quiz-group[open] > summary .chev { transform: rotate(90deg); }
    .wiki-quiz-group .gname { font-size: 13px; font-weight: 600; color: var(--text-primary); }
    .wiki-quiz-group .gcount { font-size: 12px; color: var(--text-secondary); }
    .wiki-quiz-group .gwhy { grid-column: 2 / 4; font-size: 12px; color: var(--text-secondary); }
    .wiki-quiz-group .gbar { grid-column: 2 / 4; height: 4px; background: var(--bg-inset); border-radius: 99px; overflow: hidden; }
    .wiki-quiz-group .gbar > span { display: block; height: 100%; background: var(--tone-good); }
    .wiki-quiz-drafts { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: var(--text-secondary); margin: 0 0 12px; cursor: pointer; }
    .wiki-quiz-draft-note { border: 1px dashed var(--tone-info); background: var(--tint-info); border-radius: 10px; padding: 8px 12px; margin: 0 0 12px; font-size: 13px; }
    .wiki-quiz-list .m { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; font-size: 11.5px; color: var(--text-secondary); margin-top: 2px; }
    .wiki-quiz-foot { font-size: 12px; color: var(--text-secondary); margin: 10px 4px 2px; border-top: 1px solid var(--border-primary); padding-top: 8px; }
    .wiki-quiz-chip { display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 99px; border: 1px solid var(--border-secondary); background: var(--bg-surface); color: var(--text-secondary); white-space: nowrap; }
    .wiki-quiz-chip.ok { background: var(--tint-success); border-color: transparent; color: var(--tone-good); }
    .wiki-quiz-chip.bad { background: var(--tint-error); border-color: transparent; color: var(--tone-err); }
    .wiki-quiz-chip.warn { background: var(--tint-warning); border-color: transparent; color: var(--tone-warn); }
    .wiki-quiz-chip.info { background: var(--tint-info); border-color: transparent; color: var(--tone-info); }
    .wiki-quiz-card { background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 14px; padding: 20px 24px; }
    .wiki-quiz-card .top { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: var(--text-secondary); }
    .wiki-quiz-card .top .pos { margin-left: auto; }
    .wiki-quiz-card h2 { font-size: 19px; line-height: 1.35; color: var(--text-primary); margin: 12px 0 6px; }
    .wiki-quiz-card .lead, .wiki-quiz-card .muted { color: var(--text-secondary); font-size: 13.5px; }
    .wiki-quiz-opts { display: grid; gap: 8px; margin: 10px 0 4px; }
    .wiki-quiz-opt { display: flex; gap: 12px; align-items: flex-start; text-align: left; border: 1px solid var(--border-secondary); background: var(--bg-surface); border-radius: 10px; padding: 10px 14px; }
    .wiki-quiz-opt:hover:not([disabled]) { border-color: var(--accent); }
    .wiki-quiz-opt[disabled] { cursor: default; }
    .wiki-quiz-opt .k { flex: none; width: 24px; height: 24px; border-radius: 50%; border: 1px solid var(--border-secondary); display: grid; place-items: center; font-size: 12px; color: var(--text-secondary); background: var(--bg-panel); }
    .wiki-quiz-opt.right { border-color: var(--tone-good); background: var(--tint-success); }
    .wiki-quiz-opt.right .k { background: var(--tone-good); color: var(--bg-panel); border-color: var(--tone-good); }
    .wiki-quiz-opt.wrong { border-color: var(--tone-err); background: var(--tint-error); }
    .wiki-quiz-opt.wrong .k { background: var(--tone-err); color: var(--bg-panel); border-color: var(--tone-err); }
    .wiki-quiz-opt .note { display: block; font-size: 12.5px; color: var(--text-secondary); margin-top: 3px; }
    .wiki-quiz-verdict { margin: 16px 0 6px; font-size: 15.5px; font-weight: 600; }
    .wiki-quiz-verdict.ok { color: var(--tone-good); }
    .wiki-quiz-verdict.bad { color: var(--tone-err); }
    .wiki-quiz-verdict.neutral { color: var(--tone-warn); }
    .wiki-quiz-explain p { margin: 6px 0; }
    .wiki-quiz-cstat { border-left: 4px solid var(--border-secondary); background: var(--bg-surface); border-radius: 0 10px 10px 0; padding: 10px 14px; margin: 14px 0; }
    .wiki-quiz-cstat.ok { border-left-color: var(--tone-good); }
    .wiki-quiz-cstat.bad { border-left-color: var(--tone-err); }
    .wiki-quiz-cstat.warn { border-left-color: var(--tone-warn); }
    .wiki-quiz-cstat .h { display: block; font-weight: 600; color: var(--text-primary); font-size: 14px; margin-bottom: 2px; }
    .wiki-quiz-cstat p { margin: 4px 0; }
    .wiki-quiz-card blockquote { margin: 6px 0 2px; padding: 0 0 0 10px; border-left: 2px solid var(--border-secondary); color: var(--text-secondary); font-style: italic; }
    .wiki-quiz-src h3, .wiki-quiz-fb h3 { font-size: 11.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-dim); margin: 14px 0 6px; }
    .wiki-quiz-src ul { margin: 0; padding-left: 18px; }
    .wiki-quiz-src li { margin: 3px 0; font-size: 14px; }
    .wiki-quiz-src .kind { font-size: 11px; color: var(--text-dim); margin-right: 6px; text-transform: uppercase; letter-spacing: .04em; }
    .wiki-quiz-dev { margin-top: 10px; font-size: 13px; }
    .wiki-quiz-dev summary { cursor: pointer; color: var(--text-secondary); }
    .wiki-quiz-fb { margin-top: 16px; border-top: 1px solid var(--border-primary); padding-top: 10px; }
    .wiki-quiz-fb .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .wiki-quiz-fb .row button { border: 1px solid var(--border-secondary); background: var(--bg-surface); border-radius: 8px; padding: 6px 12px; font-size: 13.5px; }
    .wiki-quiz-fb .row button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .wiki-quiz-fb textarea { width: 100%; box-sizing: border-box; margin-top: 10px; min-height: 60px; border: 1px solid var(--border-secondary); border-radius: 8px; background: var(--bg-panel); color: var(--text-primary); padding: 8px 10px; font: inherit; font-size: 13.5px; }
    .wiki-quiz-fb .hint { font-size: 12px; color: var(--text-dim); margin-top: 6px; }
    .wiki-quiz-fb .hint.ok { color: var(--tone-good); }
    .wiki-quiz-fb .hint.warn { color: var(--tone-warn); }
    .wiki-quiz-fb .wiki-quiz-save { margin-left: 8px; border: 1px solid var(--accent); background: none; color: var(--accent); border-radius: 8px; padding: 3px 10px; font-size: 12.5px; }
    .wiki-quiz-others { margin-top: 16px; border-top: 1px solid var(--border-primary); padding-top: 10px; font-size: 13.5px; }
    .wiki-quiz-others h3 { font-size: 11.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-dim); margin: 0 0 6px; }
    .wiki-quiz-others ul { margin: 0; padding-left: 18px; }
    .wiki-quiz-others .note { font-size: 12px; color: var(--text-secondary); margin: 6px 0; }
    .wiki-quiz-others .comments li { margin: 6px 0; }
    .wiki-quiz-others .who { font-weight: 600; color: var(--text-primary); }
    .wiki-quiz-others .grp, .wiki-quiz-others .v { color: var(--text-secondary); }
    .wiki-quiz-filters { display: flex; gap: 4px; flex-wrap: wrap; margin: 0 4px 8px; }
    .wiki-quiz-filters button { border: 1px solid var(--border-secondary); background: var(--bg-surface); border-radius: 99px; padding: 1px 9px; font-size: 12px; }
    .wiki-quiz-filters button[aria-pressed="true"] { border-color: var(--tone-info); background: var(--tint-info); color: var(--tone-info); }
    .wiki-quiz-filters .n { color: var(--text-dim); }
    .wiki-quiz-welcome { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; justify-content: space-between; border: 1px solid var(--tone-info); background: var(--tint-info); border-radius: 12px; padding: 10px 14px; margin: 0 0 14px; font-size: 14px; }
    .wiki-quiz-welcome ul { margin: 4px 0 0; padding-left: 18px; font-size: 13.5px; }
    .wiki-quiz-welcome .link { border: 0; background: none; padding: 0; color: var(--tone-info); text-decoration: underline; }
    .wiki-quiz-welcome .next { border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); border-radius: 8px; padding: 6px 14px; font-weight: 600; }
    .wiki-quiz-opt .yours { margin-left: 8px; vertical-align: 1px; }
    .wiki-quiz-dis { border-radius: 10px; padding: 8px 12px; margin: 6px 0 10px; }
    .wiki-quiz-dis.fag { background: var(--tint-error); color: var(--text-primary); }
    .wiki-quiz-dis.advice { background: var(--tint-warning); color: var(--text-primary); }
    .wiki-quiz-mirror { border: 1px dashed var(--tone-warn); background: var(--tint-warning); border-radius: 10px; padding: 8px 12px; margin: 12px 0 0; font-size: 13.5px; }
    .wiki-quiz-ask { border: 1px dashed var(--tone-warn); background: var(--tint-warning); border-radius: 10px; padding: 10px 14px; margin: 0 0 12px; font-size: 13.5px; }
    .wiki-quiz-nav { display: flex; justify-content: space-between; margin-top: 18px; }
    .wiki-quiz-nav button { border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); border-radius: 8px; padding: 7px 16px; }
    .wiki-quiz-nav button.ghost { background: none; color: var(--accent); }
    .wiki-quiz-nav button[disabled] { opacity: .4; cursor: default; }
    .wiki-quiz-tbl { width: 100%; border-collapse: collapse; font-size: 13.5px; margin: 10px 0; }
    .wiki-quiz-tbl th, .wiki-quiz-tbl td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border-primary); vertical-align: top; }
    .wiki-quiz-tbl th { font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--text-dim); }
`;
}
