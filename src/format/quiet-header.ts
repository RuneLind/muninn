/**
 * The words of the reader's quiet header ("A — quiet header"): the status
 * line under the title, «Om siden», «Mer» and its legend. Pure and
 * browser-safe; the DOM half is `views/components/wiki-quiet-header.ts`.
 */

import type { QuestionLanguage } from "./question-labels.ts";
import type { IdLabels } from "./reader-lens.ts";
import { isCalendarDay } from "./calendar-day.ts";

type Lang = QuestionLanguage;

/** One word per `plan_status` value the repo knows (`PLAN_STATUS_VALUES` in
 *  `src/wiki/store.ts`, `PLAN_STATUSES` in `src/plans/constants.ts`). */
export const PLAN_STATE_WORDS: Record<Lang, Record<string, string>> = {
  no: {
    proposed: "Foreslått",
    ready: "Klar",
    "in-flight": "Pågår",
    blocked: "Blokkert",
    shipped: "Levert",
    superseded: "Erstattet",
    abandoned: "Avbrutt",
  },
  en: {
    proposed: "Proposed",
    ready: "Ready",
    "in-flight": "In flight",
    blocked: "Blocked",
    shipped: "Shipped",
    superseded: "Superseded",
    abandoned: "Abandoned",
  },
};

/** The status line's state word; a value with no entry prints as written,
 *  and no status gives null (no state item). */
export function planStateWord(status: string | null | undefined, lang: Lang): string | null {
  const s = status?.trim();
  if (!s) return null;
  return Object.hasOwn(PLAN_STATE_WORDS[lang], s) ? PLAN_STATE_WORDS[lang][s]! : s;
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;

/** The status line's date: «oppdatert 16.11» in `now`'s year, «oppdatert
 *  16.11.2025» otherwise; "updated 2026-11-16" in English. A value that is not
 *  a calendar day (`2026-13-45` included) prints as written; none gives null. */
export function updatedWords(date: string | null | undefined, lang: Lang, now: Date): string | null {
  const d = date?.trim();
  if (!d) return null;
  const hit = ISO_DAY_RE.exec(d);
  const m = hit && isCalendarDay(`${hit[1]}-${hit[2]}-${hit[3]}`) ? hit : null;
  if (lang === "en") return `updated ${m ? `${m[1]}-${m[2]}-${m[3]}` : d}`;
  if (!m) return `oppdatert ${d}`;
  return `oppdatert ${m[3]}.${m[2]}${Number(m[1]) === now.getFullYear() ? "" : `.${m[1]}`}`;
}

/** The status line's lane control on the viewer's own lane. */
export function waitingForYouLabel(n: number, lang: Lang): string {
  return lang === "no" ? `✋ ${n} venter på deg` : `✋ ${n} waiting for you`;
}

/** What goes in the status line from the lane pills: the first `you` pill,
 *  with its label. `mineCount` is the steps in the viewer's `you` lanes, set
 *  when the pill's lane is the viewer's; null keeps the pill's own label. */
export function statusLinePill<P extends { kind: string; label: string }>(
  pills: readonly P[],
  mineCount: number | null,
  lang: Lang,
): { pill: P; label: string } | null {
  const pill = pills.find((p) => p.kind === "you");
  if (!pill) return null;
  return { pill, label: mineCount !== null && mineCount > 0 ? waitingForYouLabel(mineCount, lang) : pill.label };
}

export const HEAD_WORDS: Record<
  Lang,
  // «Mer»'s title: `moreTitle` in Overview (it shows the tools), `moreTitleLegend` otherwise.
  { more: string; moreTitle: string; moreTitleLegend: string; about: string; aboutTitle: string; legend: string; waiting: string; states: string }
> = {
  no: {
    more: "Mer",
    moreTitle: "Flere verktøy og forklaring av merkene",
    moreTitleLegend: "Forklaring av merkene",
    about: "Om siden",
    aboutTitle: "Vis eller skjul fakta om siden: type, merkelapper, tellinger og Jira",
    legend: "Merkene",
    waiting: "venter på deg",
    states: "Status",
  },
  en: {
    more: "More",
    moreTitle: "More tools, and what the marks mean",
    moreTitleLegend: "What the marks mean",
    about: "About this page",
    aboutTitle: "Show or hide the facts about this page: type, tags, counts and Jira",
    legend: "Marks",
    waiting: "waiting for you",
    states: "Status",
  },
};

/** The legend's two example ids, with their nouns: the wiki's `idLabels`
 *  where it names `D` and a question prefix (`S`, else `O`), else the
 *  language's own. */
export function legendIds(labels: IdLabels | undefined, lang: Lang): { id: string; noun: string }[] {
  const fallback = lang === "no" ? { D: "Beslutning", S: "Spørsmål" } : { D: "Decision", S: "Question" };
  const qPrefix = ["S", "O"].find((p) => labels?.[p]) ?? "S";
  return [
    { id: "D7", noun: labels?.D?.one ?? fallback.D },
    { id: `${qPrefix}4`, noun: labels?.[qPrefix]?.one ?? fallback.S },
  ];
}
