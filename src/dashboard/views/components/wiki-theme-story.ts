/**
 * «Where the story turned» on the theme page: the turns of the theme's story,
 * oldest first, and which of them are new to the reader. Pure. The place for a
 * turn's slide stands in the markup; `wiki-theme-live.ts` puts the slide in it.
 *
 * Every text is a model's, made from the words of strangers: escaped, and never
 * read for markup or links.
 */
import { osloDay } from "../../../wiki/work-map/ids.ts";
import type { ShownStory } from "../../../wiki/work-map/theme-story-schema.ts";
import { escHtml as esc } from "./escape.ts";
import { modelLabel } from "./wiki-provenance-view.ts";

type Turn = ShownStory["turns"][number];

/** What the page knows of the story beside its file. */
export interface StoryState {
  /** The {@link storyKeys} that were not there when the theme was last opened. */
  fresh: ReadonlySet<string>;
  /** How many of the oldest turns are folded away. */
  folded: number;
}

/** Turns that stand open; those before them are in the fold. */
const OPEN = 6;

const laterKey = ({ id }: Turn) => `${id} later`;
/** One key for each turn, and one for the line under a turn that was overtaken. */
export const storyKeys = (turns: readonly Turn[]): string[] => turns.flatMap((turn) => (turn.overtaken ? [turn.id, laterKey(turn)] : [turn.id]));
const isFresh = (turn: Turn, fresh: ReadonlySet<string>) => fresh.has(turn.id) || (!!turn.overtaken && fresh.has(laterKey(turn)));

/** How many turns to fold away: those before the last six, and none from the first new one on, so the list keeps its order. */
export function turnsToFold(turns: readonly Turn[], fresh: ReadonlySet<string>): number {
  const firstNew = turns.findIndex((turn) => isFresh(turn, fresh));
  return Math.max(0, Math.min(turns.length - OPEN, firstNew < 0 ? turns.length : firstNew));
}

/** «21 December», with the year when it is not this one. */
function dayWords(day: string, now: number): string {
  const at = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  const year = day.slice(0, 4) === osloDay(now).slice(0, 4) ? undefined : "numeric";
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year, timeZone: "UTC" });
}

const NEW = '<span class="wiki-tf-new">New</span>';

/** `sourceHtml`: a source's link with that key for its focus, or its name when it is no longer in the wiki. */
export function storySectionHtml(story: ShownStory, now: number, { fresh, folded }: StoryState, sourceHtml: (relPath: string, key: string) => string): string {
  const { turns, none } = story;
  const news = turns.filter((turn) => isFresh(turn, fresh)).length;
  const head = `<section class="wiki-ef-section wiki-tt"><h2 class="wiki-ef-h">Where the story turned${news ? ` <span class="wiki-tf-new">${news} new</span>` : ""}</h2>`;
  if (!turns.length) {
    const why = none ? `${foldHtml("wiki-tt-why", "Why, in the model’s words")}<p class="wiki-tt-by" id="wiki-tt-why" hidden>${esc(none)}</p>` : "";
    return `${head}<p class="wiki-tt-by">No turning points found in the sources read so far.</p>${why}</section>`;
  }
  return (
    head +
    `<p class="wiki-tt-by">A model wrote these texts, and a second reading by the same model checked each one against what was said in the videos. No person has read them. Last source read on ${esc(dayWords(osloDay(story.at), now))}, by ${esc(modelLabel(story.model))}.</p>` +
    (folded ? foldHtml("wiki-tt-turns", `${folded} earlier ${folded === 1 ? "turn" : "turns"}`) : "") +
    `<ol class="wiki-tt-turns" id="wiki-tt-turns" role="list">${turns.map((turn, i) => turnHtml(turn, now, fresh, i < folded, sourceHtml)).join("")}</ol></section>`
  );
}

/** The button that opens and closes what is `hidden` in the element with that id, or that element. */
const foldHtml = (id: string, words: string) => `<button type="button" class="wiki-tt-fold" data-fk="${id}" aria-expanded="false" aria-controls="${id}">${words}</button>`;

/** The turns in the fold are in the same list, only hidden: one list for a screen reader too. */
function turnHtml(turn: Turn, now: number, fresh: ReadonlySet<string>, hidden: boolean, sourceHtml: (relPath: string, key: string) => string): string {
  const { id, day, head, text, sources, overtaken } = turn;
  const isNew = fresh.has(id);
  const from = (rels: readonly string[], key: string) => rels.map((rel) => sourceHtml(rel, `${key} ${rel}`)).join('<span class="wiki-wm-sep"> · </span>');
  return (
    `<li class="wiki-tt-turn" data-turn="${esc(id)}"${hidden ? " hidden" : ""}><div class="wiki-tt-head"><time class="wiki-ef-meta" datetime="${esc(day)}">${esc(dayWords(day, now))}</time>` +
    `<h3>${esc(head)}${isNew ? ` ${NEW}` : ""}</h3></div>` +
    `<div class="wiki-tt-text"><p>${esc(text)}</p><p class="wiki-tt-from">${from(sources, id)}</p>` +
    (overtaken
      ? `<div class="wiki-tt-later"><p><strong>Later:</strong> ${esc(overtaken.why)}${!isNew && fresh.has(laterKey(turn)) ? ` ${NEW}` : ""}</p><p class="wiki-tt-from">${from(overtaken.sources, laterKey(turn))}</p></div>`
      : "") +
    '</div><div class="wiki-tt-pic"></div></li>'
  );
}

export function themeStoryStyles(): string {
  return `
    .wiki-tt { container: wikitt / inline-size; }
    .wiki-tt-by { margin: 0 0 8px; font-size: 13px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere; }
    .wiki-tt .wiki-tf-new { text-transform: none; letter-spacing: 0; white-space: nowrap; }
    .wiki-tt-fold { display: block; min-height: 28px; padding: 0; border: 0; background: none; font: inherit; font-size: 13px; text-align: left; color: var(--accent-light); cursor: pointer; }
    .wiki-tt-fold::before { content: "▸"; content: "▸" / ""; display: inline-block; width: 1em; font-size: 1.3em; line-height: 1; }
    .wiki-tt-fold[aria-expanded="true"]::before { content: "▾"; content: "▾" / ""; }
    .wiki-tt-fold:hover { text-decoration: underline; }
    .wiki-tt-fold:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
    .wiki-tt-turns { list-style: none; margin: 0; padding: 0; }
    /* As much air under the button's words as over them: down to the line of a turn, to the reason, or, with the reason closed, to the next section. */
    .wiki-tt-fold { margin-bottom: -8px; }
    .wiki-tt-fold + .wiki-tt-turns { margin-top: 20px; }
    .wiki-tt-fold + .wiki-tt-by { margin-top: 18px; }
    /* The slide's column and its height are kept from the start, so nothing moves when it comes. */
    .wiki-tt-turn { display: grid; grid-template: auto 1fr / minmax(0, 1fr) 176px; gap: 4px 24px; padding: 16px 0; border-top: 1px solid var(--border-primary); }
    .wiki-tt-turn[hidden] { display: none; }
    .wiki-tt-pic { grid-area: 1 / 2 / 3 / 3; aspect-ratio: 16 / 9; align-self: start; }
    .wiki-tt-pic > .wiki-tf-shot { display: block; width: 100%; margin: 0; }
    .wiki-tt-turn h3 { margin: 2px 0 0; font-size: 16px; font-weight: 600; line-height: 1.35; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-tt-turn p { margin: 0; font-size: 14px; line-height: 1.55; color: var(--text-primary); overflow-wrap: anywhere; }
    .wiki-tt-turn .wiki-tt-from { margin-top: 6px; font-size: 12.5px; }
    .wiki-tt-later { margin-top: 10px; padding-left: 12px; border-left: 3px solid var(--status-warning); }
    .wiki-tt-later strong { color: var(--tone-warn); }
    @container wikitt (max-width: 480px) {
      /* The slide beside the heading, and the text under both over the whole width. */
      .wiki-tt-turn { grid-template: auto auto / minmax(0, 1fr) 96px; gap: 8px 12px; }
      .wiki-tt-pic { grid-area: 1 / 2; }
      .wiki-tt-text { grid-column: 1 / -1; }
      .wiki-tt-fold { min-height: 36px; }
    }
`;
}
