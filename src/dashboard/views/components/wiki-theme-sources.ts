/**
 * The Sources section of the theme page: what each source found, a slide of its
 * video, how far back the list goes and which sources are new. Pure. The slide's
 * picture goes into its button afterwards (`wiki-theme-live.ts`).
 */
import type { SourceFact } from "../../../wiki/work-map/theme-facts.ts";
import { osloDay } from "../../../wiki/work-map/ids.ts";
import { addDays } from "../../../wiki/work-map/theme-digest.ts";
import { escHtml as esc } from "./escape.ts";

export type WeeksBack = 1 | 2 | 3 | null;
const WEEKS: readonly WeeksBack[] = [1, 2, 3, null];

/** What the page knows of its sources beside the map. */
export interface SourcesState {
  facts: ReadonlyMap<string, SourceFact>;
  /** The facts could not be loaded. */
  failed: boolean;
  /** Null shows all. */
  weeks: WeeksBack;
  /** Not in the theme's list when it was last opened. */
  fresh: ReadonlySet<string>;
}

export interface SourceRow {
  relPath: string;
  title: string;
  href: string;
  /** `YYYY-MM-DD`. */
  day: string | undefined;
}

const NOTHING_YET: SourcesState = { facts: new Map(), failed: false, weeks: null, fresh: new Set() };

export function sourcesSectionHtml(rows: readonly SourceRow[], now: number, { facts, failed, weeks, fresh }: SourcesState = NOTHING_YET): string {
  const within = (n: WeeksBack) => (n === null ? rows : rows.filter(({ day }) => day !== undefined && day > addDays(osloDay(now), -7 * n)));
  const choose = within(1).length < rows.length;
  const shown = within(weeks);
  const hidden = rows.length - shown.length;
  return (
    '<section class="wiki-ef-section wiki-ef-sources wiki-tf"><div class="wiki-tf-head">' +
    `<h2 class="wiki-ef-h">Sources <span class="wiki-ef-count">${shown.length}</span></h2>${choose ? weeksHtml(weeks) : ""}</div>` +
    (failed ? '<p class="wiki-tf-note" role="status">What each source found could not be loaded.</p>' : "") +
    (shown.length ? `<ol class="wiki-ef-pages">${shown.map((row) => rowHtml(row, facts.get(row.relPath), fresh.has(row.relPath))).join("")}</ol>` : "") +
    (hidden ? `<p class="wiki-tf-note wiki-tf-hidden">${hiddenText(hidden, rows.filter(({ day }) => day === undefined).length)}</p>` : "") +
    "</section>"
  );
}

function weeksHtml(chosen: WeeksBack): string {
  const button = (n: WeeksBack) =>
    `<button type="button" data-tf-weeks="${n ?? ""}" data-fk="weeks-${n ?? "all"}" aria-pressed="${n === chosen}">${n === null ? "All" : n === 1 ? "1 week" : `${n} weeks`}</button>`;
  return `<div class="wiki-tf-weeks" role="group" aria-label="How far back">${WEEKS.map(button).join("")}</div>`;
}

function hiddenText(hidden: number, undated: number): string {
  const sources = (n: number) => `${n} ${n === 1 ? "source" : "sources"}`;
  const older = hidden - undated;
  if (!older) return `${sources(undated)} without a date not shown.`;
  return `${older} older ${older === 1 ? "source" : "sources"}${undated ? ` and ${undated} without a date` : ""} not shown.`;
}

function rowHtml({ relPath, title, href, day }: SourceRow, fact: SourceFact | undefined, fresh: boolean): string {
  const slides = fact?.slides;
  return (
    `<li class="wiki-ef-page wiki-tf-row" style="--ef-depth:0" data-depth="0"${day ? ` data-created="${esc(day)}"` : ""}><div class="wiki-tf-text">` +
    `<div class="wiki-tf-name"><a class="wiki-ef-plink" href="${esc(href)}" data-relpath="${esc(relPath)}">${esc(title)}</a>` +
    `<span class="wiki-ef-meta">${esc(day ?? "no date")}</span>${fresh ? '<span class="wiki-tf-new">New</span>' : ""}</div>` +
    (fact?.found ? `<p class="wiki-tf-found">${esc(fact.found)}</p>` : "") +
    "</div>" +
    (slides
      ? `<button type="button" class="wiki-tf-shot" data-fk="${esc(relPath)}" data-src="${esc(slides.src)}" data-id="${esc(slides.id)}" data-second="${slides.best}" data-seconds="${slides.seconds.join(",")}" data-title="${esc(title)}" aria-haspopup="dialog" aria-label="Slides from ${esc(title)}"></button>`
      : "") +
    "</li>"
  );
}

export function themeSourcesStyles(): string {
  return `
    .wiki-tf { container: wikitf / inline-size; }
    .wiki-tf-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 16px; margin-bottom: 8px; }
    .wiki-tf-head > .wiki-ef-h { margin: 0; }
    .wiki-tf-weeks { display: flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--bg-inset); }
    .wiki-tf-weeks button { min-height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: none; font: inherit; font-size: 12.5px; color: var(--text-secondary); cursor: pointer; }
    .wiki-tf-weeks button:hover { color: var(--text-primary); }
    .wiki-tf-weeks button[aria-pressed="true"] { background: var(--bg-surface); color: var(--text-primary); font-weight: 600; box-shadow: 0 0 0 1px var(--border-secondary); }
    .wiki-tf-weeks button:focus-visible, .wiki-tf-shot:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .wiki-tf-note { margin: 0 0 8px; font-size: 13px; line-height: 1.5; color: var(--text-secondary); }
    .wiki-tf-hidden { margin: 0; padding-top: 10px; border-top: 1px solid var(--border-primary); }
    .wiki-tf-row { flex-wrap: nowrap; align-items: flex-start; gap: 20px; padding-block: 12px; font-size: 14px; }
    .wiki-tf-text { flex: 1; min-width: 0; }
    .wiki-tf-name { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; line-height: 1.45; }
    .wiki-tf-name > .wiki-ef-plink { min-width: 0; font-weight: 600; }
    .wiki-tf-new { padding: 0 6px; border: 1px solid color-mix(in srgb, var(--tok-str) 55%, transparent); border-radius: 4px; font-size: 11.5px; font-weight: 600; line-height: 1.5; color: var(--tok-str); }
    .wiki-tf-found { margin: 4px 0 0; font-size: 14px; line-height: 1.55; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-tf-shot { flex: none; width: 160px; margin-top: 2px; padding: 0; border: 0; border-radius: 8px; background: none; cursor: pointer; }
    .wiki-tf-shot:hover .shot { outline: 2px solid var(--accent); }
    @container wikitf (max-width: 480px) {
      /* The words below the title and the slide, over the whole width. */
      .wiki-tf-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px 12px; }
      .wiki-tf-row:has(.wiki-tf-shot) { grid-template-columns: minmax(0, 1fr) 96px; }
      .wiki-tf-text { display: contents; }
      .wiki-tf-found { grid-area: 2 / 1 / auto / -1; margin: 0; }
      .wiki-tf-shot { width: 96px; }
      .wiki-tf-weeks button { min-height: 36px; }
    }
`;
}
