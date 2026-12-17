/**
 * The fag quiz's «Oversikt» tab (plan muninn-fag-quiz, P8, D15): the markup for
 * `GET /api/wiki/quiz/overview`, a third tab beside Kontroll and Øv for a member
 * of an answer group. DOM-free, as `wiki-quiz.ts`.
 *
 * From the top: counts that filter the table, «Trenger oppmerksomhet» (an
 * objection, fag split on a pick, or any disagreement, with who said what),
 * a questions × people table whose row opens the comments, and a card per
 * person (judged n of N, last active, verdict counts). No score: an ordinary
 * question's pick is never stored (D7).
 *
 * Unlike Kontroll (D13), the overview shows every row whether or not the viewer
 * has judged the question: that is what D15 asks of it.
 */
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { escHtml as esc } from "./escape.ts";

/** What the next export makes of a question (`src/wiki/quiz/overview.ts`). */
export type QuizOverviewNext = "objection" | "ready" | "confirmed" | "waiting" | "split" | "key-ready" | "one-pick" | "no-pick" | "unruled";

export interface QuizOverviewQuestion {
  file: string;
  id: string;
  hash: string;
  topic: string;
  question: string;
  audience: string;
  fagDecides: boolean;
  options: string[];
  status: string;
  next: QuizOverviewNext;
  /** The page no longer holds the quote: out of Øv, whatever `next` says. */
  pageChanged: boolean;
  stemmer: number;
  objections: number;
  storedObjections: number;
  bankObjection: boolean;
  picks: { option: number; authors: number }[];
  disagreement: "fag" | "advice" | null;
  /** `groups`: the author's groups by this row's own ident (the export's count), not the person's newest. */
  rows: { person: number; verdict: string; option: number | null; comment: string; savedAt: number; current: boolean; groups: string[] }[];
}

export interface QuizOverviewPerson {
  name: string;
  groups: string[];
  you: boolean;
  judged: number;
  lastActive: number;
  verdicts: { stemmer: number; feil: number; bred: number; usikker: number };
  picks: number;
}

export type QuizOverviewBody =
  | { state: "none" | "loading"; wiki?: string }
  | { state: "error"; wiki?: string; error?: string }
  | { state: "ok"; wiki: string; total: number; questions: QuizOverviewQuestion[]; people: QuizOverviewPerson[] };

export type QuizOverviewFetch = { kind: "loading" } | { kind: "failed"; detail: string } | { kind: "body"; body: QuizOverviewBody };

/** The counts at the top; each filters the table. */
export type QuizKpi = "ready" | "objection" | "dis" | "waiting" | "confirmed";
export const QUIZ_KPIS: readonly QuizKpi[] = ["ready", "objection", "dis", "waiting", "confirmed"];

export interface QuizOverviewUi {
  lang: QuestionLanguage;
  state: QuizOverviewFetch;
  kpi: QuizKpi | null;
  /** Table rows opened for their comments, by {@link overviewKey}. */
  open: Readonly<Record<string, boolean>>;
  /** Epoch ms, for «sist aktiv»: the caller's clock, so a test can pin it. */
  now: number;
  /** The {@link overviewKey}s in Kontroll's list: «Åpne spørsmålet» only for those. Absent: every question. */
  kontrollKeys?: ReadonlySet<string>;
}

/** A question's key in the overview: file and id, so «Åpne spørsmålet» finds it after an edit too. */
export const overviewKey = (q: Pick<QuizOverviewQuestion, "file" | "id">) => `${q.file}#${q.id}`;

/** Does a question count under a KPI? */
export function quizKpiMatches(q: QuizOverviewQuestion, kpi: QuizKpi): boolean {
  switch (kpi) {
    case "ready":
      return q.next === "ready" || q.next === "key-ready";
    case "objection":
      return q.next === "objection" || q.next === "split";
    case "dis":
      return q.disagreement !== null;
    case "waiting":
      return q.next === "waiting" || q.next === "one-pick" || q.next === "no-pick";
    case "confirmed":
      return q.next === "confirmed";
  }
}

/** «Trenger oppmerksomhet»: an objection, fag split on a pick, a page that lost its quote, or any disagreement. */
export const needsAttention = (q: QuizOverviewQuestion) => q.next === "objection" || q.next === "split" || q.pageChanged || q.disagreement !== null;

interface Words {
  head: string;
  lead: string;
  loading: string;
  bankLoading: string;
  failed: string;
  retry: string;
  forbidden: string;
  none: string;
  kpi: Record<QuizKpi, string>;
  filtered: (label: string) => string;
  showAll: string;
  attentionHead: string;
  attentionSub: string;
  attentionNone: string;
  tableHead: string;
  tableSub: string;
  question: string;
  status: string;
  fagDecides: string;
  open: string;
  notInKontroll: string;
  noComments: string;
  olderVersion: string;
  peopleHead: string;
  peopleSub: string;
  nobody: string;
  you: string;
  judged: (n: number, total: number) => string;
  last: (when: string) => string;
  picks: (n: number) => string;
  noGroup: string;
  picked: (letter: string) => string;
  next: Record<QuizOverviewNext, string>;
  pageChanged: string;
  verdict: Record<string, string>;
  dis: Record<"fag" | "advice", string>;
  legend: { older: string; comment: string; pick: string };
}

const NO: Words = {
  head: "Oversikt",
  lead: "Status på gjeldende versjon av hvert spørsmål, slik neste eksport vil telle den. Bare fags vurderinger bekrefter eller stopper et spørsmål; de andres er råd.",
  loading: "Henter oversikten …",
  bankLoading: "Quizen er ikke lastet inn ennå.",
  failed: "Kunne ikke hente oversikten.",
  retry: "Prøv igjen",
  forbidden: "Oversikten er for svargruppene.",
  none: "Denne wikien har ingen quiz.",
  kpi: { ready: "klare til bekreftelse", objection: "innsigelse eller fag uenige", dis: "med uenighet", waiting: "venter på fag", confirmed: "bekreftet" },
  filtered: (l) => `Filtrert på «${l}».`,
  showAll: "Vis alle",
  attentionHead: "Trenger oppmerksomhet",
  attentionSub: "innsigelser og uenighet, med hvem som sa hva",
  attentionNone: "Ingenting nå.",
  tableHead: "Hvem har sagt hva",
  tableSub: "klikk et spørsmål for kommentarene",
  question: "Spørsmål",
  status: "Status",
  fagDecides: "Fag må avgjøre",
  open: "Åpne spørsmålet",
  notInKontroll: "Nytt i banken: last siden på nytt for å åpne det",
  noComments: "Ingen kommentarer.",
  olderVersion: "tidligere versjon",
  peopleHead: "Fremdrift per person",
  peopleSub: "ingen poengsum: på vanlige spørsmål lagres bare vurderingen, ikke hvilket svar du valgte (D7)",
  nobody: "Ingen har vurdert noe ennå.",
  you: "Du",
  judged: (n, t) => `${n} av ${t} vurdert`,
  last: (w) => `sist ${w}`,
  picks: (n) => (n === 1 ? "1 valg" : `${n} valg`),
  noGroup: "ingen gruppe",
  picked: (l) => `valgte ${l}`,
  next: {
    objection: "Innsigelse fra fag",
    ready: "Klar til bekreftelse ved neste eksport",
    confirmed: "Bekreftet",
    waiting: "Ingen «stemmer» fra fag siden siste eksport",
    split: "Fag har valgt ulikt siden siste eksport",
    "key-ready": "Klar ved neste eksport: to fra fag er enige",
    "one-pick": "Én fra fag har valgt siden siste eksport; fasiten trenger to i samme eksport",
    "no-pick": "Ingen valg fra fag siden siste eksport",
    unruled: "Hvem som bekrefter, er ikke avgjort",
  },
  pageChanged: "Siden har ikke sitatet lenger: ute av Øv",
  verdict: { stemmer: "stemmer", feil: "feil", bred: "bare noen saker", usikker: "usikker" },
  dis: { fag: "uenighet i fag", advice: "uenighet (råd)" },
  legend: { older: "tidligere versjon", comment: "med kommentar", pick: "valg (fag må avgjøre)" },
};

const EN: Words = {
  head: "Overview",
  lead: "Each question's current version as the next export will count it. Only fag's verdicts confirm or block a question; the others' are advice.",
  loading: "Loading the overview …",
  bankLoading: "The quiz is not loaded yet.",
  failed: "Could not load the overview.",
  retry: "Try again",
  forbidden: "The overview is for the answer groups.",
  none: "This wiki has no quiz.",
  kpi: { ready: "ready to confirm", objection: "objection or fag split", dis: "with disagreement", waiting: "waiting for fag", confirmed: "confirmed" },
  filtered: (l) => `Filtered on “${l}”.`,
  showAll: "Show all",
  attentionHead: "Needs attention",
  attentionSub: "objections and disagreement, with who said what",
  attentionNone: "Nothing right now.",
  tableHead: "Who said what",
  tableSub: "click a question for the comments",
  question: "Question",
  status: "Status",
  fagDecides: "Fag must decide",
  open: "Open the question",
  notInKontroll: "New in the bank: reload the page to open it",
  noComments: "No comments.",
  olderVersion: "earlier version",
  peopleHead: "Progress per person",
  peopleSub: "no score: an ordinary question stores the verdict only, not which answer you picked (D7)",
  nobody: "Nobody has judged anything yet.",
  you: "You",
  judged: (n, t) => `${n} of ${t} judged`,
  last: (w) => `last ${w}`,
  picks: (n) => (n === 1 ? "1 pick" : `${n} picks`),
  noGroup: "no group",
  picked: (l) => `picked ${l}`,
  next: {
    objection: "Objection from fag",
    ready: "Ready to confirm at the next export",
    confirmed: "Confirmed",
    waiting: "No «stemmer» from fag since the last export",
    split: "Fag picked differently since the last export",
    "key-ready": "Ready at the next export: two from fag agree",
    "one-pick": "One from fag picked since the last export; the key needs two in one export",
    "no-pick": "No pick from fag since the last export",
    unruled: "Who confirms it is not ruled",
  },
  pageChanged: "The page no longer holds the quote: out of Practice",
  verdict: { stemmer: "holds", feil: "wrong", bred: "some cases only", usikker: "unsure" },
  dis: { fag: "fag disagree", advice: "disagreement (advice)" },
  legend: { older: "earlier version", comment: "with comment", pick: "pick (fag must decide)" },
};

const LETTERS = "ABCDEFGHIJ";
const letter = (n: number) => LETTERS[n] ?? String(n + 1);
const MARK: Record<string, string> = { stemmer: "✓", feil: "✗", bred: "≈", usikker: "?" };

const NEXT_TONE: Record<QuizOverviewNext, string> = {
  objection: "bad",
  split: "bad",
  ready: "ok",
  "key-ready": "ok",
  confirmed: "ok",
  waiting: "",
  "one-pick": "",
  "no-pick": "",
  unruled: "info",
};
const KPI_TONE: Record<QuizKpi, string> = { ready: "ok", objection: "bad", dis: "warn", waiting: "info", confirmed: "" };

const pageChip = (w: Words) => `<span class="wiki-quiz-chip warn" data-quiz-page-changed>${esc(w.pageChanged)}</span>`;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);

function when(ms: number, now: number, lang: QuestionLanguage): string {
  const d = new Date(ms);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return new Intl.DateTimeFormat(lang === "no" ? "nb-NO" : "en-GB", sameDay ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" }).format(d);
}

/** One row's word: a pick by its letter, a verdict by its label. */
const what = (r: { verdict: string; option: number | null }, w: Words) => (r.option !== null ? w.picked(letter(r.option)) : (w.verdict[r.verdict] ?? r.verdict));

/** A person's column label: the first name, or the whole name when two share it. */
function columnNames(people: readonly QuizOverviewPerson[], w: Words): string[] {
  const first = people.map((p) => p.name.trim().split(/\s+/)[0] ?? p.name);
  return people.map((p, i) => (p.you ? w.you : first.filter((f) => f === first[i]).length > 1 ? p.name : first[i]!));
}

/** The person's row on a question: the current hash's, else the newest on an earlier one. */
function cellRow(q: QuizOverviewQuestion, person: number) {
  const mine = q.rows.filter((r) => r.person === person);
  return mine.find((r) => r.current) ?? mine[0];
}

/** The table's order: «Fag må avgjøre» first, then by topic in bank order. */
function tableGroups(qs: readonly QuizOverviewQuestion[], w: Words): { label: string; questions: QuizOverviewQuestion[] }[] {
  const out: { label: string; questions: QuizOverviewQuestion[] }[] = [];
  const fag = qs.filter((q) => q.fagDecides);
  if (fag.length) out.push({ label: w.fagDecides, questions: fag });
  const rest = qs.filter((q) => !q.fagDecides);
  for (const topic of [...new Set(rest.map((q) => q.topic))]) out.push({ label: topic, questions: rest.filter((q) => q.topic === topic) });
  return out;
}

function kpisHtml(qs: readonly QuizOverviewQuestion[], ui: QuizOverviewUi, w: Words): string {
  const buttons = QUIZ_KPIS.map((k) => {
    const n = qs.filter((q) => quizKpiMatches(q, k)).length;
    return `<button type="button" class="kpi ${KPI_TONE[k]}" data-quiz-kpi="${k}" aria-pressed="${ui.kpi === k}"><span class="v">${n}</span><span class="l">${esc(w.kpi[k])}</span></button>`;
  }).join("");
  const filtered = ui.kpi ? `<p class="wiki-quiz-ov-filtered">${esc(w.filtered(w.kpi[ui.kpi]))} <button type="button" class="link" data-quiz-kpi="${ui.kpi}">${esc(w.showAll)}</button></p>` : "";
  return `<div class="wiki-quiz-kpis">${buttons}</div>${filtered}`;
}

/** «Åpne spørsmålet», for a question Kontroll's list holds (the quiz GET may predate a bank edit). */
const openLink = (q: QuizOverviewQuestion, ui: QuizOverviewUi, w: Words) =>
  !ui.kontrollKeys || ui.kontrollKeys.has(overviewKey(q))
    ? `<button type="button" class="link" data-quiz-open-q="${esc(overviewKey(q))}">${esc(w.open)}</button>`
    : `<span class="wiki-quiz-ov-note" data-quiz-not-in-kontroll>${esc(w.notInKontroll)}</span>`;

function attentionHtml(qs: readonly QuizOverviewQuestion[], people: readonly QuizOverviewPerson[], ui: QuizOverviewUi, w: Words): string {
  const items = qs.filter(needsAttention).map((q) => {
    // Every reason it is here, each its own chip.
    const tag =
      `<span class="tags">` +
      (q.next === "objection" || q.next === "split" ? `<span class="wiki-quiz-chip bad">${esc(w.next[q.next])}</span>` : "") +
      (q.pageChanged ? pageChip(w) : "") +
      (q.disagreement ? `<span class="wiki-quiz-chip warn">${esc(w.dis[q.disagreement])}</span>` : "") +
      `</span>`;
    // Everyone on the current version, by name.
    const who = q.rows
      .filter((r) => r.current)
      .map((r) => {
        const p = people[r.person]!;
        return `${p.you ? w.you : p.name} (${r.groups.length ? r.groups.join(", ") : w.noGroup}): ${what(r, w)}`;
      })
      .join(" · ");
    return (
      `<li class="wiki-quiz-att" data-quiz-att="${esc(overviewKey(q))}">${tag}<span class="q"><span class="t">${esc(clip(q.question, 110))}</span>` +
      `<span class="why">${esc(who)}</span></span>${openLink(q, ui, w)}</li>`
    );
  });
  return `<h2 class="wiki-quiz-sec">${esc(w.attentionHead)} <span class="sub">${esc(w.attentionSub)}</span></h2>` + (items.length ? `<ul class="wiki-quiz-atts">${items.join("")}</ul>` : `<p class="wiki-quiz-note">${esc(w.attentionNone)}</p>`);
}

function tableHtml(qs: readonly QuizOverviewQuestion[], people: readonly QuizOverviewPerson[], ui: QuizOverviewUi, w: Words): string {
  const names = columnNames(people, w);
  const sep = (i: number) => (i > 0 && people[i]!.groups.join() !== people[i - 1]!.groups.join() ? " sep" : "");
  const head =
    `<tr><th class="q">${esc(w.question)}</th>` +
    people.map((p, i) => `<th class="p${sep(i)}" title="${esc(p.name)}">${esc(names[i]!)}<span class="g">${esc(p.groups.join(", ") || w.noGroup)}</span></th>`).join("") +
    `<th>${esc(w.status)}</th></tr>`;
  const cols = people.length + 2;
  let body = "";
  for (const g of tableGroups(qs, w)) {
    const shown = g.questions.filter((q) => !ui.kpi || quizKpiMatches(q, ui.kpi));
    if (!shown.length) continue;
    body += `<tr class="topic"><td colspan="${cols}">${esc(g.label)}</td></tr>`;
    for (const q of shown) {
      const key = overviewKey(q);
      const cells = people
        .map((p, i) => {
          const r = cellRow(q, i);
          if (!r) return `<td class="${sep(i).trim()}"><span class="cell none" aria-label="—">·</span></td>`;
          const cls = r.option !== null ? "pick" : r.verdict;
          const tip = `${p.you ? w.you : p.name}: ${what(r, w)}${r.current ? "" : ` (${w.olderVersion})`}${r.comment.trim() ? ` — «${r.comment.trim()}»` : ""}`;
          const mark = r.option !== null ? letter(r.option) : (MARK[r.verdict] ?? "?");
          return `<td class="${sep(i).trim()}"><span class="cell ${esc(cls)}${r.current ? "" : " old"}${r.comment.trim() ? " c" : ""}" title="${esc(tip)}">${esc(mark)}</span></td>`;
        })
        .join("");
      const dis = q.disagreement ? ` <span class="wiki-quiz-chip warn">${esc(w.dis[q.disagreement])}</span>` : "";
      const isOpen = !!ui.open[key];
      body +=
        `<tr class="row" data-quiz-ov-row="${esc(key)}" aria-expanded="${isOpen}"><td class="q"><button type="button" class="t" data-quiz-ov-toggle="${esc(key)}">${esc(clip(q.question, 95))}</button>${dis}</td>${cells}` +
        `<td><span class="wiki-quiz-chip ${NEXT_TONE[q.next]}" data-quiz-next="${q.next}">${esc(w.next[q.next])}</span>${q.pageChanged ? " " + pageChip(w) : ""}</td></tr>`;
      if (isOpen) {
        const comments = q.rows
          .filter((r) => r.comment.trim() !== "")
          .map((r) => {
            const p = people[r.person]!;
            return (
              `<li><span class="who">${esc(p.you ? w.you : p.name)}</span> <span class="grp">(${esc(r.groups.join(", ") || w.noGroup)})</span> · ${esc(what(r, w))}` +
              (r.current ? "" : ` <span class="wiki-quiz-chip warn">${esc(w.olderVersion)}</span>`) +
              ` <span class="when">· ${esc(when(r.savedAt, ui.now, ui.lang))}</span><blockquote>«${esc(r.comment)}»</blockquote></li>`
            );
          })
          .join("");
        body +=
          `<tr class="detail" data-quiz-ov-detail="${esc(key)}"><td colspan="${cols}"><strong>${esc(q.question)}</strong>` +
          `<ul class="cm">${comments || `<li class="none">${esc(w.noComments)}</li>`}</ul>` +
          `${openLink(q, ui, w)}</td></tr>`;
      }
    }
  }
  const legend =
    `<div class="wiki-quiz-legend"><span><span class="cell stemmer">✓</span>${esc(w.verdict.stemmer!)}</span><span><span class="cell bred">≈</span>${esc(w.verdict.bred!)}</span>` +
    `<span><span class="cell feil">✗</span>${esc(w.verdict.feil!)}</span><span><span class="cell usikker">?</span>${esc(w.verdict.usikker!)}</span>` +
    `<span><span class="cell pick">A</span>${esc(w.legend.pick)}</span><span><span class="cell stemmer old">✓</span>${esc(w.legend.older)}</span><span><span class="cell stemmer c">✓</span>${esc(w.legend.comment)}</span></div>`;
  return (
    `<h2 class="wiki-quiz-sec">${esc(w.tableHead)} <span class="sub">${esc(w.tableSub)}</span></h2>${legend}` +
    `<div class="wiki-quiz-mx-wrap"><table class="wiki-quiz-mx"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
  );
}

function peopleHtml(people: readonly QuizOverviewPerson[], total: number, ui: QuizOverviewUi, w: Words): string {
  const cards = people.map((p) => {
    const pct = total ? Math.round((100 * p.judged) / total) : 0;
    const counts = (["stemmer", "bred", "feil", "usikker"] as const)
      .filter((v) => p.verdicts[v] > 0)
      .map((v) => `${MARK[v]} ${p.verdicts[v]}`)
      .concat(p.picks ? [w.picks(p.picks)] : [])
      .join(" · ");
    return (
      `<li class="wiki-quiz-person" data-quiz-person="${esc(p.name)}"><span class="n">${esc(p.you ? `${p.name} (${w.you.toLowerCase()})` : p.name)}</span> ` +
      `<span class="wiki-quiz-chip${p.groups.includes("fag") ? " info" : ""}">${esc(p.groups.join(", ") || w.noGroup)}</span>` +
      `<span class="bar"><span style="width:${pct}%"></span></span>` +
      `<span class="sub">${esc(w.judged(p.judged, total))} · ${esc(w.last(when(p.lastActive, ui.now, ui.lang)))}</span>` +
      (counts ? `<span class="sub">${esc(counts)}</span>` : "") +
      `</li>`
    );
  });
  return `<h2 class="wiki-quiz-sec">${esc(w.peopleHead)} <span class="sub">${esc(w.peopleSub)}</span></h2>` + (cards.length ? `<ul class="wiki-quiz-people">${cards.join("")}</ul>` : `<p class="wiki-quiz-note">${esc(w.nobody)}</p>`);
}

/** The overview tab's body, below the tabs. `forbidden`: the server said the viewer is in no group. */
export function quizOverviewHtml(ui: QuizOverviewUi): string {
  const w = ui.lang === "no" ? NO : EN;
  const s = ui.state;
  if (s.kind === "loading") return `<p class="wiki-quiz-note" role="status" data-quiz-ov-state="loading">${esc(w.loading)}</p>`;
  const failed = (msg: string) => `<p class="wiki-quiz-note warn" role="status" data-quiz-ov-state="failed">${esc(msg)} <button type="button" data-quiz-ov-retry>${esc(w.retry)}</button></p>`;
  if (s.kind === "failed") return s.detail === "HTTP 403" ? `<p class="wiki-quiz-note warn" data-quiz-ov-state="forbidden">${esc(w.forbidden)}</p>` : failed(w.failed);
  const b = s.body;
  if (b.state === "none") return `<p class="wiki-quiz-note" data-quiz-ov-state="none">${esc(w.none)}</p>`;
  // The bank directory is not there yet (a new pod before the mirror's first poll), as the quiz GET's «loading».
  if (b.state === "loading") return `<p class="wiki-quiz-note" role="status" data-quiz-ov-state="bank-loading">${esc(w.bankLoading)} <button type="button" data-quiz-ov-retry>${esc(w.retry)}</button></p>`;
  if (b.state !== "ok") return failed(w.failed);
  return (
    `<section class="wiki-quiz-ov" data-quiz-ov-state="ok"><p class="wiki-quiz-ov-lead">${esc(w.lead)}</p>` +
    kpisHtml(b.questions, ui, w) +
    attentionHtml(b.questions, b.people, ui, w) +
    tableHtml(b.questions, b.people, ui, w) +
    peopleHtml(b.people, b.total, ui, w) +
    `</section>`
  );
}

/** The overview's CSS, theme tokens only (appended to `quizStyles`). */
export function quizOverviewStyles(): string {
  return `
    .wiki-quiz-ov-lead { color: var(--text-secondary); font-size: 13.5px; margin: 0 0 10px; }
    .wiki-quiz-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 6px 0 12px; }
    .wiki-quiz-kpis .kpi { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 12px; padding: 10px 14px; }
    .wiki-quiz-kpis .kpi[aria-pressed="true"] { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .wiki-quiz-kpis .kpi .v { font-size: 24px; font-weight: 700; line-height: 1.1; color: var(--text-primary); }
    .wiki-quiz-kpis .kpi .l { font-size: 12.5px; color: var(--text-secondary); }
    .wiki-quiz-kpis .kpi.ok .v { color: var(--tone-good); }
    .wiki-quiz-kpis .kpi.bad .v { color: var(--tone-err); }
    .wiki-quiz-kpis .kpi.warn .v { color: var(--tone-warn); }
    .wiki-quiz-kpis .kpi.info .v { color: var(--tone-info); }
    .wiki-quiz-ov-note { font-size: 12.5px; color: var(--text-secondary); }
    .wiki-quiz-ov-filtered { font-size: 13px; color: var(--text-secondary); margin: 0 0 8px; }
    .wiki-quiz-ov button.link { border: 0; background: none; padding: 0; color: var(--accent); cursor: pointer; font: inherit; text-decoration: underline; }
    .wiki-quiz-sec { font-size: 16px; color: var(--text-primary); margin: 22px 0 8px; display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
    .wiki-quiz-sec .sub { font-weight: 400; font-size: 13px; color: var(--text-secondary); }
    .wiki-quiz-atts, .wiki-quiz-people { list-style: none; margin: 0; padding: 0; }
    .wiki-quiz-atts { display: grid; gap: 8px; }
    .wiki-quiz-att { display: grid; grid-template-columns: auto 1fr auto; gap: 12px; align-items: center; background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 10px; padding: 8px 12px; font-size: 13.5px; }
    .wiki-quiz-att .tags { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
    .wiki-quiz-att .q { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .wiki-quiz-att .t { color: var(--text-primary); }
    .wiki-quiz-att .why { color: var(--text-secondary); font-size: 12.5px; }
    .wiki-quiz-legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12.5px; color: var(--text-secondary); margin: 6px 0; }
    .wiki-quiz-legend > span { display: inline-flex; gap: 5px; align-items: center; }
    .wiki-quiz-mx-wrap { overflow-x: auto; }
    .wiki-quiz-mx { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .wiki-quiz-mx th { font-weight: 600; color: var(--text-secondary); font-size: 12px; text-align: center; padding: 6px 4px; border-bottom: 1px solid var(--border-secondary); white-space: nowrap; }
    .wiki-quiz-mx th.q { text-align: left; }
    .wiki-quiz-mx th .g { display: block; font-weight: 400; color: var(--text-dim); font-size: 11px; }
    .wiki-quiz-mx td { border-bottom: 1px solid var(--border-primary); padding: 6px 4px; text-align: center; vertical-align: middle; }
    .wiki-quiz-mx td.q { text-align: left; max-width: 420px; }
    .wiki-quiz-mx td.q .t { border: 0; background: none; padding: 0; text-align: left; color: var(--text-primary); cursor: pointer; font: inherit; }
    .wiki-quiz-mx tr.topic td { background: var(--bg-surface); font-weight: 600; color: var(--text-primary); text-align: left; font-size: 13px; }
    .wiki-quiz-mx tr.row:hover td { background: var(--bg-surface); }
    .wiki-quiz-mx tr.detail td { background: var(--bg-inset); text-align: left; padding: 10px 14px; }
    .wiki-quiz-mx .sep { border-left: 1px dashed var(--border-secondary); }
    .wiki-quiz-mx .cm { list-style: none; margin: 6px 0; padding: 0; }
    .wiki-quiz-mx .cm li { border-top: 1px solid var(--border-primary); padding: 6px 0; font-size: 13.5px; }
    .wiki-quiz-mx .cm .who { font-weight: 600; color: var(--text-primary); }
    .wiki-quiz-mx .cm .grp, .wiki-quiz-mx .cm .when { color: var(--text-dim); font-size: 12.5px; }
    .wiki-quiz-mx .cm blockquote { margin: 3px 0 0; padding-left: 10px; border-left: 2px solid var(--border-secondary); color: var(--text-secondary); }
    .wiki-quiz-ov .cell { position: relative; display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; font-size: 12px; font-weight: 700; }
    .wiki-quiz-ov .cell.stemmer { background: var(--tint-success); color: var(--tone-good); }
    .wiki-quiz-ov .cell.feil { background: var(--tint-error); color: var(--tone-err); }
    .wiki-quiz-ov .cell.bred, .wiki-quiz-ov .cell.pick { background: var(--tint-warning); color: var(--tone-warn); }
    .wiki-quiz-ov .cell.usikker { background: var(--bg-inset); color: var(--text-secondary); }
    .wiki-quiz-ov .cell.none { color: var(--border-secondary); }
    .wiki-quiz-ov .cell.old { outline: 1.5px dashed var(--tone-warn); outline-offset: -2px; opacity: .6; }
    .wiki-quiz-ov .cell.c::after { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--tone-info); position: absolute; top: -2px; right: -2px; }
    .wiki-quiz-people { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; }
    .wiki-quiz-person { display: flex; flex-direction: column; gap: 4px; background: var(--bg-surface); border: 1px solid var(--border-secondary); border-radius: 12px; padding: 10px 14px; font-size: 13.5px; }
    .wiki-quiz-person .n { font-weight: 600; color: var(--text-primary); }
    .wiki-quiz-person .wiki-quiz-chip { align-self: flex-start; }
    .wiki-quiz-person .bar { height: 5px; background: var(--bg-inset); border-radius: 99px; overflow: hidden; }
    .wiki-quiz-person .bar > span { display: block; height: 100%; background: var(--tone-good); }
    .wiki-quiz-person .sub { color: var(--text-secondary); font-size: 12.5px; }
  `;
}
