/**
 * The picture of one visit under a package (`question-visit.ts`): a lane for each
 * one who does something, the steps from left to right in the table's order, and
 * two lists under it, what changes and what stays as today.
 *
 * Every step stands in both lists from the start and one of the two is hidden, so
 * a tick only moves `hidden` and a class, and writes which rows change a step
 * (`paintPackage`, `wiki-package-picture.ts`):
 * the cells keep their links, and focus and the strip's own scroll stay.
 */

import { escapeHtml } from "./markdown-core.ts";
import { changedByHtml, changedSteps, type QuestionPackage } from "./question-package.ts";
import { questionLabels, type QuestionLanguage } from "./question-labels.ts";
import { countsSteps, sharesSteps, type QuestionVisit, type VisitFault } from "./question-visit.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";

/** A package with what its card's visit adds. The rows' counts of steps leave the
 *  box when two rows share a step: added up, they are more than the steps that change. */
export function withVisit(pkg: QuestionPackage, visit: QuestionVisit): QuestionPackage {
  const keep = pkg.counts.map((c) => !(sharesSteps(visit) && countsSteps(c.label)));
  return {
    ...pkg,
    rows: pkg.rows.map((r) => ({ ...r, counts: r.counts.filter((_, i) => keep[i]) })),
    counts: pkg.counts.filter((_, i) => keep[i]),
    visit: visit.steps.map((s) => s.rows),
  };
}

export function visitHtml(visit: QuestionVisit, pkg: QuestionPackage, ticked: readonly boolean[], inline: (raw: string) => string, language: QuestionLanguage): string {
  const L = questionLabels(language).visit;
  const changed = changedSteps(pkg, ticked);
  const n = changed.filter(Boolean).length;
  const all = visit.steps.length;
  const rowsOf = (i: number) => (visit.steps[i]!.rows.length > 0 ? ` data-qv-rows="${visit.steps[i]!.rows.join(" ")}"` : "");
  const off = (hidden: boolean) => (hidden ? " hidden" : "");
  const key = (on: boolean, label: string) => `<span class="qv-key"><span class="qv-dot${on ? " qv-on" : ""}"></span> ${escapeHtml(label)}</span>`;

  const lanes = visit.who.map((who, lane) => {
    const steps = visit.steps.flatMap((s, i) =>
      s.lane !== lane
        ? []
        : [
            // One stop for Tab; the arrow keys move along the steps (`wireVisits`).
            `<div class="qv-step${changed[i] ? " qv-on" : ""}" role="listitem" tabindex="${i === 0 ? 0 : -1}" data-qv-step="${i}"${rowsOf(i)} style="grid-column:${i + 2}">` +
              `<span class="qv-name">${inline(s.name)}</span> <span class="qv-changed"${off(!changed[i])}>${escapeHtml(L.changed)}</span></div>`,
          ],
    );
    return `<div class="qv-lane" role="list" aria-label="${escapeHtml(who)}"><span class="qv-who" aria-hidden="true">${escapeHtml(who)}</span>${steps.join("")}</div>`;
  });

  const list = (on: boolean, heading: string) => {
    const items = visit.steps.map((s, i) => {
      const texts = [`<span class="qv-was">${inline(s.today)}</span>`, ...(on ? [`<span class="qv-now">${inline(s.after)}</span> <span class="qv-cause">${changedByHtml(pkg, i, ticked, language)}</span>`] : [])];
      return (
        `<li data-qv-item="${i}" data-qv-list="${on ? "on" : "off"}"${rowsOf(i)}${off(changed[i] !== on)}>` +
        `<span class="qv-name">${inline(s.name)}</span> <span class="qv-by">${escapeHtml(visit.who[s.lane]!)}</span> <span class="qv-text">${texts.join(' <span class="qv-to">→</span> ')}</span></li>`
      );
    });
    const count = on ? n : all - n;
    return (
      `<div class="qv-list"><p class="qv-h">${escapeHtml(heading)} <span class="qv-n" data-qv-count="${on ? "on" : "off"}">${escapeHtml(L.of(count, all))}</span></p>` +
      `<ul>${items.join("")}</ul><p class="qv-none" data-qv-none="${on ? "on" : "off"}"${off(count > 0)}>${escapeHtml(L.none)}</p></div>`
    );
  };

  return (
    `<div class="qv" role="group" aria-label="${escapeHtml(L.title)}">` +
    `<p class="qv-head"><span class="qv-title">${escapeHtml(L.title)}</span> <span class="qv-keys">${key(false, L.asToday)} ${key(true, L.byTicked)}</span></p>` +
    `<div class="qv-strip" style="--qv-n:${all}">${lanes.join("")}</div>` +
    `<div class="qv-lists">${list(true, L.changes)}${list(false, L.stays)}</div></div>`
  );
}

/** Under a visit's table that has no picture: the first reason, in one sentence. */
export function visitWhyHtml(faults: readonly VisitFault[], language: QuestionLanguage): string {
  return whyHtml(`${questionLabels(language).visit.notDrawn} ${faults[0]![language]}.`);
}

/** Under a package in a card with no visit: the first mistake in its `Needs`. */
export function needsWhyHtml(faults: readonly VisitFault[], language: QuestionLanguage): string {
  const why = faults[0]![language];
  return whyHtml(`${why[0]!.toUpperCase()}${why.slice(1)}.`);
}

const whyHtml = (sentence: string): string => `<p class="q-note qv-why" ${READER_ONLY_ATTR}="">${escapeHtml(sentence)}</p>`;
