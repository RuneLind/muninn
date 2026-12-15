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
 * The verdict controls are deliberately NOT in `WIKI_READONLY_BLOCKED_SELECTOR`:
 * on the pod the fag wiki is a read-only root under the read slice, which
 * hides that whole list, and the verdict route writes a DB row (like an answer
 * card), which no read-only switch refuses.
 *
 * The question text is plain text, escaped: a bank holds no markup.
 */
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { escHtml as esc } from "./escape.ts";
import { quoteDisplayText } from "../../../wiki/quiz/normalise.ts";
import type { QuizVerdictErrorCode } from "../../../wiki/quiz/verdict-errors.ts";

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
  saves: Readonly<Record<string, QuizSaveState>>;
  /** A reader link to a wiki page by relPath, or null when the listing has none. */
  pageHref(relPath: string): string | null;
}

/** A question's identity across reloads: file, id and hash, so an edited
 *  question starts fresh. */
export function questionKey(q: Pick<QuizQuestionView, "file" | "id" | "hash">): string {
  return `${q.file}#${q.id}@${q.hash}`;
}

/** The questions a mode shows, in bank order. */
export function quizList(questions: readonly QuizQuestionView[], mode: QuizMode): QuizQuestionView[] {
  return questions.filter((q) => (mode === "ov" ? q.ov : q.kontroll));
}

/** Kontroll is offered when the viewer is in an answer group. */
export function kontrollOffered(body: QuizBody): boolean {
  return body.state === "ok" && body.groups.length > 0;
}

interface QuizWords {
  title: string;
  /** The accessible name of the Kontroll/Øv mode buttons' group. */
  modes: string;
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
  advice: { kontrollFoot: string; fagThanks: string; fagAsk: string; decided: (opt: string) => string };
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
}

const NO: QuizWords = {
  title: "Quiz",
  modes: "Quiz-visning",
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
  fagThanks: "Takk. Svaret ditt er fagets forslag til fasit.",
  fagAsk: "Dette er ikke et quizspørsmål ennå. Fag må avgjøre hva regelen er, og svaret ditt er det som avgjør fasiten.",
  advice: {
    kontrollFoot: "Her tester spørsmålene wikien, ikke deg. Svar først, se fasiten, og si om den stemmer. Vurderingen din er et råd: bare fags vurderinger bekrefter et spørsmål.",
    fagThanks: "Takk. Svaret ditt er et råd til fag.",
    fagAsk: "Dette er ikke et quizspørsmål ennå. Fag må avgjøre hva regelen er, og svaret ditt er et råd til fag.",
    decided: (o) => `ditt råd: ${o}`,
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
  decided: (o) => `avgjort: ${o}`,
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
};

const EN: QuizWords = {
  ...NO,
  title: "Quiz",
  modes: "Quiz view",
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
  fagThanks: "Thanks. Your answer is fag's proposed key.",
  fagAsk: "This is not a quiz question yet. Fag must decide the rule, and your answer is what decides the key.",
  advice: {
    kontrollFoot: "Here the questions test the wiki, not you. Answer first, see the key, and say whether it holds. Your verdict is advice: only fag's verdicts confirm a question.",
    fagThanks: "Thanks. Your answer is advice to fag.",
    fagAsk: "This is not a quiz question yet. Fag must decide the rule; your answer is advice to fag.",
    decided: (o) => `your advice: ${o}`,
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
  decided: (o) => `decided: ${o}`,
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

function tabsHtml(body: QuizBody, ui: QuizUi, w: QuizWords): string {
  if (!kontrollOffered(body)) return "";
  const tab = (mode: QuizMode, label: string) =>
    `<button type="button" data-quiz-mode="${mode}" aria-pressed="${ui.mode === mode}">${esc(label)}</button>`;
  return `<div class="wiki-quiz-tabs" role="group" aria-label="${esc(w.modes)}">${tab("kontroll", w.kontroll)}${tab("ov", w.ov)}</div>`;
}

function sideHtml(list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  const done = list.filter((q) => (ui.mode === "kontroll" ? ui.verdicts[questionKey(q)] !== undefined || (q.fagDecides && ui.picked[questionKey(q)] !== undefined) : ui.picked[questionKey(q)] !== undefined)).length;
  const pct = list.length ? Math.round((100 * done) / list.length) : 0;
  const items = list
    .map((q, n) => {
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
      return (
        `<li><button type="button" data-quiz-go="${n}"${n === ui.at ? ' aria-current="true"' : ""}>` +
        `<span class="t">${esc(q.question)}</span>` +
        `<span class="m">${esc(q.topic)}${ui.mode === "kontroll" ? " " + statusChip(q, w) : ""} ${mark}</span></button></li>`
      );
    })
    .join("");
  const head = ui.mode === "kontroll" ? w.kontrollHead : w.ovHead;
  return (
    `<aside class="wiki-quiz-side"><h2>${esc(head)}</h2>` +
    `<div class="wiki-quiz-progress"><span style="width:${pct}%"></span></div>` +
    `<div class="wiki-quiz-count">${esc(ui.mode === "kontroll" ? w.judged(done, list.length) : w.of(done, list.length))}</div>` +
    `<ul class="wiki-quiz-list">${items}</ul>` +
    `<div class="wiki-quiz-foot">${esc(ui.mode === "kontroll" ? w.kontrollFoot : w.ovFoot)}</div></aside>`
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
  const rests = `<li><span class="kind">${esc(w.restsOn)}</span>${href ? `<a href="${esc(href)}" data-relpath="${esc(q.restsOn.page)}">${esc(page)}</a>` : esc(page)}<blockquote>«${esc(quoteDisplayText(q.restsOn.quote))}»</blockquote></li>`;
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
  const given = q.fagDecides ? ui.picked[key] !== undefined : ui.verdicts[key] !== undefined;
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
  const comment = esc(ui.comments[key] ?? "");
  const label = `aria-label="${esc(w.commentLabel(ui.at + 1))}"`;
  if (q.fagDecides) {
    return (
      `<div class="wiki-quiz-fb"><h3>${esc(w.fagCommentHead)}</h3>` +
      `<textarea data-quiz-comment ${label} placeholder="${esc(w.fagCommentPlaceholder)}">${comment}</textarea>` +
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
    `<textarea data-quiz-comment ${label} placeholder="${esc(w.commentPlaceholder)}">${comment}</textarea>` +
    saveLineHtml(q, ui, w) +
    `</div>`
  );
}

/** D13: the other members' verdicts on this hash, counted fag and other, and
 *  their comments, newest first. A row with no comment is counted, not listed. */
function othersHtml(q: QuizQuestionView, ui: QuizUi, w: QuizWords): string {
  const o = q.others;
  if (!o || !ui.savedKeys[questionKey(q)] || (o.counts.length === 0 && o.comments.length === 0)) return "";
  // A «fag must decide» row is a pick (stored as `usikker`): label it by the option.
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
  return (
    `<div class="wiki-quiz-others" data-quiz-others><h3>${esc(w.othersHead)}</h3>` +
    `<ul class="counts">${counts}</ul><p class="note">${esc(w.othersNote)}</p>` +
    (comments ? `<ul class="comments">${comments}</ul>` : "") +
    `</div>`
  );
}

function cardHtml(q: QuizQuestionView, list: readonly QuizQuestionView[], ui: QuizUi, w: QuizWords): string {
  const key = questionKey(q);
  const p = ui.picked[key];
  const answered = p !== undefined;
  const changeable = q.fagDecides && ui.mode === "kontroll";
  const opts = q.options
    .map((o, n) => {
      let cls = "";
      if (answered && !q.fagDecides) cls = o.right ? " right" : n === p ? " wrong" : "";
      if (answered && q.fagDecides && n === p) cls = " right";
      const note = answered && o.note ? `<span class="note">${esc(o.note)}</span>` : "";
      // A «fag must decide» pick in Kontroll stays changeable (D9): pressed, not locked.
      const lock = !answered ? "" : changeable ? ` aria-pressed="${n === p}"` : " disabled";
      return `<button type="button" class="wiki-quiz-opt${cls}" data-quiz-pick="${n}"${lock}><span class="k">${letter(n)}</span><span>${esc(o.text)}${note}</span></button>`;
    })
    .join("");
  let after = "";
  if (answered) {
    const right = q.options.findIndex((o) => o.right);
    const verdict = q.fagDecides
      ? `<div class="wiki-quiz-verdict neutral" role="status" tabindex="-1">${esc(w.fagThanks)}</div>`
      : q.options[p]?.right
        ? `<div class="wiki-quiz-verdict ok" role="status" tabindex="-1">${esc(w.right)}</div>`
        : `<div class="wiki-quiz-verdict bad" role="status" tabindex="-1">${esc(w.wrongIs(letter(right)))}</div>`;
    after =
      verdict +
      `<div class="wiki-quiz-explain">${paragraphs(q.explanation)}</div>` +
      confluenceHtml(q, w) +
      sourcesHtml(q, ui, w) +
      (ui.mode === "kontroll" ? verdictHtml(q, ui, w) + othersHtml(q, ui, w) : "");
  } else if (changeable && (ui.comments[key] ?? "") !== (ui.savedComments[key] ?? "")) {
    // A refused first pick is un-pressed, but text in the box stays in sight: the
    // next pick sends it, and a save posts only text the user can see (K7).
    after = verdictHtml(q, ui, w);
  } else if (changeable && ui.saves[key]) {
    // A refused first pick is un-pressed (nothing is stored): its save line still says why.
    after = saveLineHtml(q, ui, w);
  }
  const last = ui.at === list.length - 1;
  return (
    `<div class="wiki-quiz-card" data-quiz-key="${esc(key)}">` +
    `<div class="top"><span class="wiki-quiz-chip">${esc(q.topic)}</span>` +
    (q.audience !== "fag" ? `<span class="wiki-quiz-chip info">${esc(q.audience)}</span>` : "") +
    (ui.mode === "kontroll" ? statusChip(q, w) : "") +
    `<span class="pos">${esc(w.of(ui.at + 1, list.length))}</span></div>` +
    `<h2>${esc(q.question)}</h2>` +
    (q.fagDecides && ui.mode === "kontroll" ? `<div class="wiki-quiz-ask">${esc(w.fagAsk)}</div>` : "") +
    (answered ? "" : `<p class="lead">${esc(ui.mode === "kontroll" ? w.leadKontroll : w.leadOv)}</p>`) +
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
            return `<li>${href ? `<a href="${esc(href)}" data-relpath="${esc(pg)}">${esc(name)}</a>` : esc(name)}</li>`;
          })
          .join("")}</ul>`
      : `<p>${esc(w.allRight)}</p>`;
    return (
      `<div class="wiki-quiz-card summary" data-quiz-summary="ov"><h2>${esc(w.score(right.length, list.length))}</h2>${read}` +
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
  const list = quizList(body.questions, ui.mode);
  const skipped = body.skipped && kontrollOffered(body) ? `<p class="wiki-quiz-note warn">${esc(w.skipped(body.skipped))}</p>` : "";
  if (list.length === 0) {
    return shell(
      tabsHtml(body, ui, w) + skipped + `<p class="wiki-quiz-note" data-quiz-state="empty">${esc(ui.mode === "kontroll" ? w.emptyKontroll : w.emptyOv)}</p>`,
    );
  }
  const at = Math.max(0, Math.min(ui.at, list.length));
  const u = { ...ui, at };
  const main = at === list.length ? summaryHtml(list, u, w) : cardHtml(list[at]!, list, u, w);
  return shell(
    tabsHtml(body, u, w) + skipped + `<div class="wiki-quiz-grid" data-quiz-mode-shown="${ui.mode}">${sideHtml(list, u, w)}<main>${main}</main></div>`,
  );
}

/** The quiz's CSS, theme tokens only. */
export function quizStyles(): string {
  return `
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
    .wiki-quiz-list .t { display: block; font-size: 13px; color: var(--text-primary); }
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
