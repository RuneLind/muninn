/// <reference lib="dom" />
/**
 * Reader chrome for report blocks, derived from the RENDERED article:
 *
 *  - `↻ N historic` — a pill in the header's meta row, beside the status chip,
 *    counting the page's `<Historic>` sections (`section.historic`); a click
 *    opens any closed `<details>` around the first one and scrolls to it.
 *  - `✋ Du · 3` / `⏳ Venter på fag · 2` / `✉ Utkast, ikke sendt · 2 · 1 d` —
 *    the same kind of pill per `<NextMoves>` lane kind (the first `you` one in
 *    the status line, where there is one), labelled with the lane's own `who`
 *    (the default `✋ N for you` only when it has none), summing the
 *    counted lanes' `data-count` (the renderer's count, the index's too; a lane
 *    in a settled section counts nowhere), plus the lane ages from `data-since`.
 *  - `11 decisions` / `5 open` / `17 queries` / `11 cases` — counted pills
 *    (D8), from the stamped DecisionLog items, the Query cards and the
 *    CaseBoard rows not in status `none`; each jumps to its first target.
 *  - `line refs` — a toggle, shown only on a page with a pure ref group
 *    (`span.code-ref-group`, emitted by `src/wiki/code-refs.ts`), that hides
 *    those groups with one class on `.wiki-article`. A chip outside a group is
 *    never hidden, so hiding cannot delete prose. The choice is per viewer, in
 *    localStorage; default on.
 *
 * Runs at the article render site only, after the article HTML is in place.
 * Idempotent: a re-run removes its own controls before adding them again.
 */

import { daysSince } from "../../../format/calendar-day.ts";
import { CODE_REF_CLASS, CODE_REF_GROUP_CLASS, CODE_REF_LINK_CLASS, CODE_REF_LONG_CLASS } from "../../../wiki/code-refs.ts";
import { DL_DECISION_CLASS, DL_ORDER_ATTR, READER_ONLY_ATTR, type IdLabels } from "../../../format/reader-lens.ts";
import { DECISION_ID_RE } from "../../../format/question.ts";
import { DEFAULT_QUESTION_LANGUAGE, type QuestionLanguage } from "../../../format/question-labels.ts";
import { laneWords } from "../../../format/lane-roles.ts";
import { statusLinePill } from "../../../format/quiet-header.ts";
import { isCalendarDay } from "../../../format/calendar-day.ts";
import type { AnswerCardsHandle } from "./wiki-answer-cards.ts";
import type { AnswerWire } from "./wiki-answer-card-model.ts";
import type { ViewerRoles } from "../../../wiki/render.ts";
import { revealElement } from "./wiki-hash-target.ts";
import { localStore } from "./wiki-local-store.ts";
import { PEEK_CLASS } from "./wiki-ref-links.ts";

export { CODE_REF_CLASS, CODE_REF_GROUP_CLASS, CODE_REF_LINK_CLASS, CODE_REF_LONG_CLASS };
export const LINE_REFS_KEY = "muninn.wiki.lineRefs.v1";
export const CODE_REFS_OFF_CLASS = "code-refs-off";
export const HISTORIC_PILL_CLASS = "wiki-historic-pill";
export const LINE_REFS_TOGGLE_CLASS = "wiki-lineref-toggle";

export function historicPillLabel(n: number, lang: QuestionLanguage): string {
  return lang === "no" ? `↻ ${n} ${n === 1 ? "historisk del" : "historiske deler"}` : `↻ ${n} historic`;
}
const HISTORIC_PILL_TITLE: Record<QuestionLanguage, string> = { en: "Jump to the first historic section", no: "Gå til den første historiske delen" };
const LINE_REFS_WORDS: Record<QuestionLanguage, { label: string; title: string }> = {
  en: { label: "line refs", title: "Show or hide the parenthesised code line references" },
  no: { label: "linjehenvisninger", title: "Vis eller skjul henvisningene til kodelinjer i parentes" },
};

/** Whether chips are shown. Any storage failure (private window, blocked site
 *  data) reads as the default, on. */
export function readLineRefsOn(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(LINE_REFS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeLineRefsOn(storage: Pick<Storage, "setItem"> | undefined, on: boolean): void {
  try {
    storage?.setItem(LINE_REFS_KEY, on ? "on" : "off");
  } catch {
    /* the toggle still works for this page view */
  }
}

// ── NextMoves ────────────────────────────────────────────────────────────────

export const MOVES_PILL_CLASS = "wiki-moves-pill";
export const MOVES_AGE_CLASS = "nm-age";
type PillKind = "you" | "waiting" | "draft";

const MOVES_PILL_TITLE: Record<QuestionLanguage, Record<PillKind, string>> = {
  en: { you: "Jump to the next steps", waiting: "Jump to what this page is waiting on", draft: "Jump to the drafts not sent yet" },
  no: { you: "Gå til de neste stegene", waiting: "Gå til det siden venter på", draft: "Gå til utkastene som ikke er sendt" },
};

/**
 * The settled sections a lane can sit in — a `<Historic>` and a resolved
 * `<Callout>`, as the web renderer marks them up. A lane inside one still
 * renders but counts in no pill: the twin of `isSettledSection` in
 * `src/format/markdown-ast.ts`, which keeps the index to the same rule.
 */
export const SETTLED_SECTION_SELECTOR = "section.historic, details.callout-resolved";

// `daysSince` lives in the render layer now, beside the header's words.
export { daysSince };

/** A kind's header pill. With an authored `who` the label is the author's own
 *  words (`✋ Du · 3`), so the pill reads from the page's perspective rather
 *  than claiming the step is the VIEWER's; without one, the default in the wiki's language. */
export function movesPillLabel(kind: PillKind, n: number, ageDays: number | null, who: string | null, lang: QuestionLanguage): string {
  const age = kind === "draft" && ageDays !== null ? ` · ${ageDays} d` : "";
  if (who) return `${MOVES_PILL_GLYPH[kind]} ${who} · ${n}${age}`;
  const no = lang === "no";
  if (kind === "you") return `✋ ${n} ${no ? "til deg" : "for you"}`;
  if (kind === "waiting") return `⏳ ${no ? "venter" : "waiting"} · ${n}`;
  return `✉ ${n} ${no ? "ikke sendt" : "not sent"}${age}`;
}

const MOVES_PILL_GLYPH: Record<PillKind, string> = { you: "✋", waiting: "⏳", draft: "✉" };

interface MovesTally {
  count: number;
  first: HTMLElement | null;
  /** The first counted lane's authored `who`, or null. */
  who: string | null;
  /** The oldest valid `since` among the kind's lanes, as an age in days. */
  oldestAgeDays: number | null;
}

/** The lanes that count: the block's OWN lanes (its grid and strips, or the
 *  reader's compact list) of every
 *  `.next-moves` block that is neither inside another block nor inside a
 *  settled section (`SETTLED_SECTION_SELECTOR`). The index walk
 *  (`countedNextMovesLanes`) never descends into a block either. */
export function countedLanes(article: HTMLElement): HTMLElement[] {
  return Array.from(article.querySelectorAll<HTMLElement>(".next-moves"))
    // Not a ref-link peek's clone either (`PEEK_CLASS`): «On this page» recounts while one is open.
    .filter((block) => !block.parentElement?.closest(".next-moves") && !block.closest(SETTLED_SECTION_SELECTOR) && !block.closest(`.${PEEK_CLASS}`))
    .flatMap((block) =>
      Array.from(
        block.querySelectorAll<HTMLElement>(
          ":scope > .nm-grid > .nm-lane, :scope > .nm-strips > .nm-lane, :scope > .nm-lanes > .nm-lane",
        ),
      ),
    );
}

/** Sum the lanes' server-computed `data-count` per kind. An unknown kind was
 *  already folded to `waiting` by the renderer. */
function readMoves(article: HTMLElement, now: Date): Record<PillKind | "blocked", MovesTally> {
  const tally = (): MovesTally => ({ count: 0, first: null, who: null, oldestAgeDays: null });
  const out = { you: tally(), waiting: tally(), draft: tally(), blocked: tally() };
  for (const lane of countedLanes(article)) {
    const t = out[lane.dataset.kind as keyof typeof out];
    if (!t) continue;
    const n = Number(lane.dataset.count) || 0;
    t.count += n;
    if (n > 0 && !t.first) {
      t.first = lane;
      t.who = lane.dataset.who ?? null;
    }
    const age = lane.dataset.since ? daysSince(lane.dataset.since, now) : null;
    if (age !== null && n > 0) t.oldestAgeDays = Math.max(t.oldestAgeDays ?? 0, age);
  }
  return out;
}

/** The ✋ count the status line shows, and «On this page»'s ✋ chip (D4 in
 *  mimir `plans/muninn-wiki-page-header-more`), so the two never differ: the
 *  steps in the viewer's own `you` lanes when the first counted `you` lane is
 *  the viewer's (`mine`), else every counted `you` lane's steps (`mine` null).
 *  `first` is that first lane, where both jump; 0 and null with none. */
export function waitingForYou(article: HTMLElement, now: Date = new Date()): { count: number; mine: number | null; first: HTMLElement | null } {
  const you = readMoves(article, now).you;
  if (you.count === 0 || !you.first) return { count: 0, mine: null, first: null };
  const mine = you.first.classList.contains(LANE_MINE_CLASS)
    ? countedLanes(article)
        .filter((l) => l.dataset.kind === "you" && l.classList.contains(LANE_MINE_CLASS))
        .reduce((n, l) => n + (Number(l.dataset.count) || 0), 0)
    : null;
  return { count: mine !== null && mine > 0 ? mine : you.count, mine, first: you.first };
}

/** `07.10` for a day in `now`'s year, `07.10.2025` otherwise. Null for a bad date. */
function laneDateText(since: string, now: Date): string | null {
  if (!isCalendarDay(since)) return null;
  const [y, m, d] = since.split("-");
  return Number(y) === now.getFullYear() ? `${d}.${m}` : `${d}.${m}.${y}`;
}

/** A lane head's age (D37), in the wiki's language: «stilt 07.10 · 3 d» on a
 *  waiting lane, «siden 07.10 · 3 d» elsewhere, the date alone for a future
 *  day, and `since` as written when it is not a date. */
export function laneAgeText(
  kind: string | undefined,
  since: string,
  now: Date,
  lang: QuestionLanguage,
  age: number | null = daysSince(since, now),
): string {
  const date = laneDateText(since, now);
  if (date === null) return since;
  return age === null ? date : laneWords(lang).age(kind === "waiting", date, age);
}

const laneLang = (el: Element): QuestionLanguage =>
  (el.closest<HTMLElement>(".next-moves")?.dataset.lang === "no" ? "no" : "en");

/** Ages computed here, never server-side, so cached HTML cannot carry a stale
 *  one: a lane's head reads `laneAgeText`, and each open top-level item of a
 *  draft lane gets a «ikke sendt · N d» chip. Idempotent. */
function decorateLaneAges(article: HTMLElement, now: Date): void {
  article.querySelectorAll(`.nm-lane .${MOVES_AGE_CLASS}`).forEach((el) => el.remove());
  article.querySelectorAll<HTMLElement>(".next-moves .nm-lane[data-since]").forEach((lane) => {
    const since = lane.dataset.since!;
    const age = daysSince(since, now);
    const lang = laneLang(lane);
    const words = laneWords(lang);
    const sinceEl = lane.querySelector<HTMLElement>(":scope > .nm-head > .nm-since");
    if (sinceEl) {
      sinceEl.textContent = laneAgeText(lane.dataset.kind, since, now, lang, age);
      sinceEl.title = since;
    }
    if (age === null || lane.dataset.kind !== "draft") return;
    const chip = () => {
      const c = document.createElement("span");
      c.className = MOVES_AGE_CLASS;
      c.setAttribute(READER_ONLY_ATTR, "");
      c.textContent = words.notSent(age);
      c.title = words.drafted(laneDateText(since, now) ?? since);
      return c;
    };
    const items = lane.querySelectorAll<HTMLElement>(
      ":scope > .nm-body > ul > li:not(.check-done), :scope > .nm-body > ol > li:not(.check-done)",
    );
    if (items.length === 0) return;
    items.forEach((li) => {
      // After the item's own text, before anything nested under it.
      const nested = Array.from(li.children).find((c) => /^(UL|OL|P|PRE|DIV)$/.test(c.tagName));
      if (nested) li.insertBefore(chip(), nested);
      else li.append(chip());
    });
  });
}

// ── Role lanes (D15, D18, D30) ──────────────────────────────────────────────

export const ROLE_VIEW_CLASS = "wiki-role-view";
export const LANE_MINE_CLASS = "nm-mine";
export const LANE_MINE_MARK_CLASS = "nm-mine-mark";

/** The viewer's roles, as the page payload's `reader.roles` carries them:
 *  keys only, never a member (D23). */
export type LaneRoles = ViewerRoles;

/** The «Oppfølging» lane lists whose lanes are live: not in a settled
 *  section (`SETTLED_SECTION_SELECTOR`), whose lanes are history. */
function liveLaneLists(article: ParentNode): HTMLElement[] {
  return Array.from(article.querySelectorAll<HTMLElement>(".next-moves.nm-compact > .nm-lanes")).filter(
    (list) => !list.closest(SETTLED_SECTION_SELECTOR),
  );
}

/** A live lane list whose lanes were opened once: no later run opens one. */
const LANES_OPENED_ATTR = "data-nm-opened";

/** Each live lane's open state, keyed by its list, kind, role, label and
 *  repeat, in authored order: what an in-place reload (a Done write, a
 *  fact-check append) carries to the fresh render. Nothing is stored. */
export type LaneOpenState = ReadonlyMap<string, boolean>;

function laneKeys(listAt: number, lanes: readonly HTMLElement[]): string[] {
  const seen = new Map<string, number>();
  return lanes.map((l) => {
    const base = `${listAt}|${l.dataset.kind ?? ""}|${l.dataset.role ?? ""}|${l.dataset.who ?? ""}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

const authoredLanes = (list: HTMLElement): HTMLElement[] =>
  Array.from(list.children)
    .filter((el): el is HTMLElement => el.classList.contains("nm-lane"))
    .sort((a, b) => Number(a.dataset.nmOrder ?? 0) - Number(b.dataset.nmOrder ?? 0));

/** The open state {@link applyLaneRoles} takes back after an in-place reload. */
export function laneOpenState(article: ParentNode): LaneOpenState {
  const out = new Map<string, boolean>();
  liveLaneLists(article).forEach((list, at) => {
    const lanes = authoredLanes(list);
    laneKeys(at, lanes).forEach((key, i) => out.set(key, (lanes[i] as HTMLDetailsElement).open === true));
  });
  return out;
}

/**
 * Put the lanes of `roles` first in every live «Oppfølging» block and mark
 * them «deg» («til deg» on a waiting lane); the rest keep their authored
 * order. A blocked lane is nobody's next move: it stays last and is never
 * marked. The real view and «Se som rolle» both call this, so the two cannot
 * differ. Idempotent: the authored order is kept on each lane (`data-nm-order`).
 *
 * `open` (the article's render only, reader calm PR 2): the lanes it marks
 * open, once per lane list, so a re-run (the «Se som rolle» switch, a repaint)
 * never reopens a lane the reader closed. `open.kept` is the state an in-place
 * reload carries: a lane it names takes that state instead.
 */
export function applyLaneRoles(article: ParentNode, roles: readonly string[], open?: { kept?: LaneOpenState }): void {
  liveLaneLists(article).forEach((list, listAt) => {
    const lanes = Array.from(list.children).filter((el): el is HTMLElement => el.classList.contains("nm-lane"));
    lanes.forEach((l, i) => {
      if (l.dataset.nmOrder === undefined) l.dataset.nmOrder = String(i);
    });
    lanes.sort((a, b) => Number(a.dataset.nmOrder) - Number(b.dataset.nmOrder));
    const words = laneWords(laneLang(list));
    const mine = (l: HTMLElement) =>
      l.dataset.kind !== "blocked" && l.dataset.role !== undefined && roles.includes(l.dataset.role);
    for (const l of [...lanes.filter(mine), ...lanes.filter((l) => !mine(l))]) list.appendChild(l);
    for (const l of lanes) {
      l.querySelector(`:scope > .nm-head .${LANE_MINE_MARK_CLASS}`)?.remove();
      l.classList.toggle(LANE_MINE_CLASS, mine(l));
      // D38: «Se og svar ▸» on the viewer's waiting lane — only on a lane with
      // question chips, the server's rule; a waiting lane naming no card keeps
      // «Se alle ▸».
      const cta = l.querySelector<HTMLElement>(":scope > .nm-head > .nm-cta > .nm-cta-open");
      if (cta && l.dataset.kind === "waiting") {
        const hasChips = l.querySelector(":scope > .nm-head .nm-qid") !== null;
        cta.textContent = !hasChips ? words.action.seeAll : mine(l) ? words.action.answer : words.action.questions;
      }
      if (!mine(l)) continue;
      const mark = document.createElement("span");
      mark.className = LANE_MINE_MARK_CLASS;
      mark.setAttribute(READER_ONLY_ATTR, "");
      mark.textContent = l.dataset.kind === "waiting" ? words.mineWaiting : words.mine;
      // After the count, at the end of the label cell.
      l.querySelector(":scope > .nm-head > .nm-lh")?.append(mark);
    }
    if (!open || list.hasAttribute(LANES_OPENED_ATTR)) return;
    list.setAttribute(LANES_OPENED_ATTR, "");
    laneKeys(listAt, lanes).forEach((key, i) => {
      const lane = lanes[i] as HTMLDetailsElement;
      const kept = open.kept?.get(key);
      if (kept !== undefined) lane.open = kept;
      else if (mine(lane)) lane.open = true;
    });
  });
}

/** «Se som rolle» (D18): the admin's display-only switch over the wiki's
 *  `roleKeys`. `apply` re-runs {@link applyLaneRoles} and re-derives the
 *  header pills, the real view's own path; no request, no permission. */
function roleViewControl(roles: LaneRoles, lang: QuestionLanguage, apply: (roles: readonly string[]) => void): HTMLElement {
  const words = laneWords(lang);
  const label = document.createElement("label");
  label.className = ROLE_VIEW_CLASS;
  const select = document.createElement("select");
  const self = document.createElement("option");
  self.value = "";
  self.textContent = words.viewAsSelf;
  select.append(self);
  for (const key of roles.keys) {
    const o = document.createElement("option");
    o.value = key;
    o.textContent = key;
    select.append(o);
  }
  select.addEventListener("change", () => apply(select.value ? [select.value] : roles.viewer));
  label.append(`${words.viewAs} `, select);
  return label;
}

// ── Counted pills (D8) ───────────────────────────────────────────────────────

export const COUNT_PILL_CLASS = "wiki-count-pill";
export type CountKind = "decisions" | "open" | "queries" | "cases";

const COUNT_WORDS: Record<QuestionLanguage, Record<CountKind, [string, string]>> = {
  en: { decisions: ["decision", "decisions"], open: ["open", "open"], queries: ["query", "queries"], cases: ["case", "cases"] },
  no: { decisions: ["beslutning", "beslutninger"], open: ["åpent", "åpne"], queries: ["spørring", "spørringer"], cases: ["sak", "saker"] },
};

/** The id prefix whose noun names a count, when the wiki's `idLabels` has it. */
const COUNT_PREFIX: Partial<Record<CountKind, string>> = { decisions: "D", queries: "Q" };

/** A counted pill's label: `11 decisions`, `5 åpne`, `17 queries`. With
 *  `idLabels` the decision and query nouns are the wiki's own, lower-cased
 *  (`11 beslutninger`). */
export function countPillLabel(kind: CountKind, n: number, lang: QuestionLanguage, labels?: IdLabels): string {
  const prefix = COUNT_PREFIX[kind];
  const own = prefix ? labels?.[prefix] : undefined;
  const word = own ? (n === 1 ? own.one : own.other).toLocaleLowerCase() : COUNT_WORDS[lang][kind][n === 1 ? 0 : 1];
  return `${n} ${word}`;
}

const COUNT_TITLE: Record<QuestionLanguage, Record<CountKind, string>> = {
  en: { decisions: "Jump to the newest decision", open: "Jump to the first open question", queries: "Jump to the first query", cases: "Jump to the cases" },
  no: { decisions: "Gå til den nyeste beslutningen", open: "Gå til det første åpne spørsmålet", queries: "Gå til den første spørringen", cases: "Gå til sakene" },
};

export const FOLD_COUNT_CLASS = "fold-count";

/**
 * Reader calm PR 2: a top-level `<Fold>` holding a DecisionLog, Query cards or
 * a CaseBoard shows what it holds at the right of its summary bar
 * («15 beslutninger · 4 spørringer»), counted by the header pills' rule
 * ({@link readCounts}, so a `none` case counts nowhere). Reader-only; the
 * fold's own `summary=` text is not touched. Idempotent.
 */
function decorateFoldCounts(article: HTMLElement, lang: QuestionLanguage, labels?: IdLabels): void {
  article.querySelectorAll(`.${FOLD_COUNT_CLASS}`).forEach((el) => el.remove());
  article.querySelectorAll<HTMLDetailsElement>(":scope > details.fold").forEach((fold) => {
    const summary = fold.querySelector(":scope > summary");
    const body = fold.querySelector(":scope > .fold-body");
    if (!summary || !body?.querySelector("section.decision-log, section.query, section.caseboard")) return;
    const c = readCounts(body);
    const parts = (["decisions", "queries", "cases"] as const)
      .filter((k) => c[k].count > 0)
      .map((k) => countPillLabel(k, c[k].count, lang, labels));
    if (parts.length === 0) return;
    const span = document.createElement("span");
    span.className = FOLD_COUNT_CLASS;
    span.setAttribute(READER_ONLY_ATTR, "");
    span.textContent = parts.join(" · ");
    // Last, so the summary's text still starts with its title; it floats right
    // on the bar's last line.
    summary.append(span);
  });
}

interface CountTally {
  count: number;
  first: HTMLElement | null;
}

/**
 * The four counts, read off the rendered page: unique decision ids (an id
 * matching `D` and digits on a stamped DecisionLog item), unique open
 * questions (an item the renderer marked `data-q-open`, by the one rule in
 * `isOpenQuestion`), Query cards (unique by id; each card with none counts
 * once) and the cases whose status is not `none` (unique by id). Besides
 * the four, `questionItems`: every question item, open or not
 * (`data-q-item`, `isQuestionItem`), which «On this page»'s ✓ reads (D12).
 * Exported for the unit test.
 */
export function readCounts(article: ParentNode): Record<CountKind | "questionItems", CountTally> {
  const out: Record<CountKind | "questionItems", CountTally> = {
    decisions: { count: 0, first: null },
    open: { count: 0, first: null },
    queries: { count: 0, first: null },
    cases: { count: 0, first: null },
    questionItems: { count: 0, first: null },
  };
  const seen: Record<CountKind | "questionItems", Set<string>> = { decisions: new Set(), open: new Set(), queries: new Set(), cases: new Set(), questionItems: new Set() };
  const add = (kind: CountKind | "questionItems", key: string, el: HTMLElement) => {
    // A ref-link peek's clone is no item of the page («On this page» recounts while one is open).
    if (seen[kind].has(key) || el.closest(`.${PEEK_CLASS}`)) return;
    seen[kind].add(key);
    out[kind].count++;
    out[kind].first ??= el;
  };
  article.querySelectorAll<HTMLElement>("li.dl-item[data-q-state]").forEach((li) => {
    const id = li.querySelector(":scope > .dl-id")?.textContent?.trim() ?? "";
    if (!id) return;
    if (DECISION_ID_RE.test(id)) add("decisions", id, li);
    else if (li.hasAttribute("data-q-open")) add("open", id, li);
    // Every question item, open or not, by the same id rule (D12).
    if (li.hasAttribute("data-q-item")) add("questionItems", id, li);
  });
  article.querySelectorAll<HTMLElement>("section.query").forEach((card) => {
    const id = card.querySelector(".query-id")?.textContent?.trim();
    if (id) add("queries", id, card);
    else if (!card.closest(`.${PEEK_CLASS}`)) {
      out.queries.count++;
      out.queries.first ??= card;
    }
  });
  article.querySelectorAll<HTMLElement>(".cb-group:not([data-status=\"none\"]) .cb-row").forEach((row) => {
    const id = row.querySelector(".cb-id")?.textContent?.trim() ?? row.id;
    add("cases", id, row);
  });
  return out;
}

/** Where «N beslutninger» lands (D41, D45): the page's newest decision — the
 *  highest authored position in the LAST list, in document order, that holds a
 *  decision, across every DecisionLog in the article. The five-cap always
 *  shows it, in every lens. Before the lens has set up the article (no
 *  `data-dl-order`), the first decision as written. */
export function decisionPillTarget(first: HTMLElement): HTMLElement {
  if (!first.hasAttribute(DL_ORDER_ATTR)) return first;
  const article = first.closest(".wiki-article") ?? first.ownerDocument;
  const order = (li: Element) => Number(li.getAttribute(DL_ORDER_ATTR));
  let newest: HTMLElement | null = null;
  for (const list of Array.from(article.querySelectorAll(`section.decision-log > .dl-list:not(.${PEEK_CLASS} *)`))) {
    const decisions = Array.from(list.querySelectorAll<HTMLElement>(`:scope > .dl-item.${DL_DECISION_CLASS}`));
    if (decisions.length > 0) newest = decisions.reduce((a, b) => (order(b) > order(a) ? b : a));
  }
  return newest ?? first;
}

export interface ReportBlockOptions {
  /** The wiki's `language`, for the counted pills. */
  language?: QuestionLanguage;
  /** The wiki's `idLabels`, for the counted pills' nouns. */
  idLabels?: IdLabels;
  /** The page payload's `reader.roles`: whose lanes go first, and «Se som rolle». */
  roles?: LaneRoles;
  /** An in-place reload's lane open state ({@link laneOpenState}). */
  keptLanes?: LaneOpenState;
}

/** The status line's slot for the viewer's lane control (`wiki-quiet-header.ts`). */
const STATUS_LANE_SLOT = ".wiki-article-head .wiki-status-line > .wiki-sl-lane";
export const STATUS_LANE_CLASS = "wiki-sl-waiting";

export function enhanceReportBlocks(wrap: ParentNode, opts: ReportBlockOptions = {}): void {
  const article = wrap.querySelector<HTMLElement>(".wiki-article");
  const row = wrap.querySelector<HTMLElement>(".wiki-article-head .wiki-meta-row");
  if (!article || !row) return;
  const slot = wrap.querySelector<HTMLElement>(STATUS_LANE_SLOT);
  slot?.replaceChildren();
  row
    .querySelectorAll(
      `.${HISTORIC_PILL_CLASS}, .${MOVES_PILL_CLASS}, .${COUNT_PILL_CLASS}, .${LINE_REFS_TOGGLE_CLASS}, .${ROLE_VIEW_CLASS}`,
    )
    .forEach((el) => el.remove());
  const lang = opts.language ?? DEFAULT_QUESTION_LANGUAGE;

  const pills: HTMLButtonElement[] = [];
  /** A header pill that reveals `target` (D3): the lens and any closed
   *  `<details>` around it give way, then it scrolls and flashes. The Historic
   *  section and a lane carry no id, so the pill passes the element itself. */
  const jumpPill = (className: string, label: string, title: string, target: HTMLElement | (() => HTMLElement)) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = className;
    pill.textContent = label;
    pill.title = title;
    pill.addEventListener("click", () => revealElement(article, typeof target === "function" ? target() : target));
    pills.push(pill);
  };

  const historic = article.querySelectorAll<HTMLElement>("section.historic");
  if (historic.length > 0) {
    jumpPill(HISTORIC_PILL_CLASS, historicPillLabel(historic.length, lang), HISTORIC_PILL_TITLE[lang], historic[0]!);
  }

  // The viewer's lanes first (D15), before the pills pick each kind's first
  // lane. «Se som rolle» runs this same pair, so the preview's pills are the
  // ones that role sees.
  const now = new Date();
  const movesPills = (roles: readonly string[], open?: { kept?: LaneOpenState }): HTMLButtonElement[] => {
    applyLaneRoles(article, roles, open);
    const start = pills.length;
    const moves = readMoves(article, now);
    for (const kind of ["you", "waiting", "draft"] as const) {
      const m = moves[kind];
      if (m.count === 0 || !m.first) continue;
      jumpPill(
        `${MOVES_PILL_CLASS} ${MOVES_PILL_CLASS}-${kind}`,
        movesPillLabel(kind, m.count, m.oldestAgeDays, m.who, lang),
        MOVES_PILL_TITLE[lang][kind],
        m.first,
      );
    }
    return liftToStatusLine(pills.splice(start));
  };
  /** The quiet header's lane control: the first `you` pill goes to the status
   *  line, reading «✋ N venter på deg» when its lane is the viewer's; the
   *  rest stay in the chip row. Without the slot every pill stays. */
  const liftToStatusLine = (fresh: HTMLButtonElement[]): HTMLButtonElement[] => {
    if (!slot) return fresh;
    const { mine } = waitingForYou(article, now);
    const pick = statusLinePill(
      fresh.map((el) => ({ el, kind: el.classList.contains(`${MOVES_PILL_CLASS}-you`) ? "you" : "other", label: el.textContent ?? "" })),
      mine,
      lang,
    );
    slot.replaceChildren();
    if (!pick) return fresh;
    pick.pill.el.textContent = pick.label;
    pick.pill.el.classList.add(STATUS_LANE_CLASS);
    slot.append(pick.pill.el);
    return fresh.filter((el) => el !== pick.pill.el);
  };
  pills.push(...movesPills(opts.roles?.viewer ?? [], { kept: opts.keptLanes }));
  decorateLaneAges(article, now);

  decorateFoldCounts(article, lang, opts.idLabels);

  const counts = readCounts(article);
  for (const kind of ["decisions", "open", "queries", "cases"] as const) {
    const c = counts[kind];
    if (c.count === 0 || !c.first) continue;
    const first = c.first;
    jumpPill(
      `${COUNT_PILL_CLASS} ${COUNT_PILL_CLASS}-${kind}`,
      countPillLabel(kind, c.count, lang, opts.idLabels),
      COUNT_TITLE[lang][kind],
      kind === "decisions" ? () => decisionPillTarget(first) : first,
    );
  }

  // After the last badge/status/flag in the row (the head has no status chip since header PR 2, D10).
  const anchors = row.querySelectorAll(".wiki-badge, .wiki-status, .wiki-followup-flag");
  let after: Element | undefined = anchors[anchors.length - 1];
  for (const pill of pills) {
    if (after) after.after(pill);
    else row.prepend(pill);
    after = pill;
  }

  // «Se som rolle»: an admin, a wiki with role keys, a page with a live role
  // lane that is not blocked (a blocked lane is never ordered or marked).
  const roleLane = liveLaneLists(article).some((list) => list.querySelector(":scope > .nm-lane[data-role]:not(.nm-blocked)"));
  if (opts.roles?.preview && opts.roles.keys.length && roleLane) {
    row.appendChild(
      roleViewControl(opts.roles, lang, (roles) => {
        const fresh = movesPills(roles);
        const old = Array.from(row.querySelectorAll(`.${MOVES_PILL_CLASS}`));
        // In the old pills' place: after the Historic pill, before the counts.
        if (old[0]) old[0].before(...fresh);
        else row.querySelector(`.${COUNT_PILL_CLASS}, .${ROLE_VIEW_CLASS}`)?.before(...fresh);
        old.forEach((el) => el.remove());
      }),
    );
  }

  if (article.querySelector(`span.${CODE_REF_GROUP_CLASS}`)) {
    let on = readLineRefsOn(localStore());
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = LINE_REFS_TOGGLE_CLASS;
    toggle.textContent = LINE_REFS_WORDS[lang].label;
    toggle.title = LINE_REFS_WORDS[lang].title;
    const apply = () => {
      article.classList.toggle(CODE_REFS_OFF_CLASS, !on);
      toggle.classList.toggle("on", on);
      toggle.setAttribute("aria-pressed", on ? "true" : "false");
    };
    toggle.addEventListener("click", () => {
      on = !on;
      writeLineRefsOn(localStore(), on);
      apply();
    });
    apply();
    row.appendChild(toggle);
  } else {
    article.classList.remove(CODE_REFS_OFF_CLASS);
  }
}

// ── Lane progress (D38) ──────────────────────────────────────────────────────

/** The cards that count as answered (D38): at least one live answer from an
 *  author the question asked (`asked: true`), or on a question that names
 *  nobody (`asked: null`, sent by the server). An «ikke spurt» answer
 *  (`asked: false`) does not count, and neither does a just-saved one whose
 *  `asked` the server has not sent yet (absent, `mergeSavedAnswer`). */
export function answeredQuestionIds(answers: readonly Pick<AnswerWire, "questionId" | "asked" | "redacted">[]): Set<string> {
  return new Set(answers.filter((a) => !a.redacted && (a.asked === true || a.asked === null)).map((a) => a.questionId));
}

/**
 * Fill each live waiting lane's progress slot («0 av 4 besvart») from the
 * answer client, and again after every save, edit or redact it reports. The
 * ids are the slot's own chips. A slot in a settled section is left alone, as
 * `applyLaneRoles` and the pills leave its lanes. Before the first load — or on
 * a wiki that takes no answers (`cards` null) — the peek shows the ids alone.
 */
export function bindLaneProgress(article: ParentNode, cards: Pick<AnswerCardsHandle, "answers" | "loaded" | "onChange"> | null): void {
  const slots = Array.from(article.querySelectorAll<HTMLElement>(".nm-compact .nm-prog")).filter(
    (slot) => !slot.closest(SETTLED_SECTION_SELECTOR),
  );
  if (!cards || slots.length === 0) return;
  const paint = () => {
    if (!cards.loaded()) return;
    const answered = answeredQuestionIds(cards.answers());
    for (const slot of slots) {
      const ids = Array.from(slot.parentElement?.querySelectorAll(".nm-qid") ?? [], (c) => c.textContent ?? "");
      const n = ids.filter((id) => answered.has(id)).length;
      slot.textContent = `· ${laneWords(laneLang(slot)).progress(n, ids.length)}`;
    }
  };
  cards.onChange(paint);
  paint();
}
