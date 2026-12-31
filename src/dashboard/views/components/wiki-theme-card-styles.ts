/** The look of the start page's card for a wiki with themes (`themeCardHtml` in `wiki-work-card.ts`). */

/** The small layout for the themes that `item` selects: a small picture beside the name, and the rest under both. */
const smallLayout = (item: string) => `
    ${item}.wiki-th-pictured { display: grid; grid-template-columns: 120px minmax(0, 1fr); grid-template-rows: auto 1fr; gap: 0 12px; align-items: start; }
    ${item}.wiki-th-pictured::before { grid-row: 1 / 3; }
    ${item} .wiki-th-pic { width: 120px; }
    ${item}.wiki-th-pictured > .wiki-th-text { display: contents; }
    ${item}.wiki-th-pictured > .wiki-th-text > * { grid-column: 1 / -1; }
    ${item}.wiki-th-pictured > .wiki-th-text > :is(.wiki-wm-effort-head, .wiki-th-meta) { grid-column: 2; }
    ${item}.wiki-th-pictured .wiki-wm-oneline { margin-top: 8px; }`;

export function themeCardStyles(): string {
  return `
    .wiki-th { container: wikith / inline-size; }
    .wiki-th > .wiki-wm-section { margin: 18px 0 0; }
    /* The summary above has 8px of its own. */
    .wiki-th > .wiki-wm-section:first-child { margin-top: 10px; }
    .wiki-th > .wiki-wm-lane { margin-top: 16px; }
    .wiki-th-lead-part { padding-top: var(--th-above, 0); }
    .wiki-th-lead, .wiki-th-rest { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px 20px; list-style: none; margin: 6px 0 0; padding: 0; }
    .wiki-th .wiki-wm-theme { position: relative; align-self: start; padding: 0; border: 0; font-size: 13.5px; }
    /* A pictured theme keeps room with its ::before; the box, which is inside the link, lies over that. */
    .wiki-th-pictured::before { content: ""; display: block; aspect-ratio: 16 / 9; }
    .wiki-th-pic { display: none; position: absolute; top: 0; left: 0; width: 100%; aspect-ratio: 16 / 9; box-sizing: border-box; overflow: hidden; border: 1px solid var(--border-primary); border-radius: 8px; background: var(--bg-inset); }
    .wiki-th-pictured .wiki-th-pic { display: block; }
    .wiki-th-pic > img { display: block; width: 100%; height: 100%; object-fit: cover; }
    a:focus-visible > .wiki-th-pic { outline: 2px solid var(--accent); outline-offset: 2px; }
    .wiki-th-text { min-width: 0; }
    .wiki-th .wiki-wm-theme .wiki-wm-effort-name { min-width: 0; font-size: 15px; line-height: 1.35; overflow-wrap: anywhere; }
    .wiki-th-lead > :first-child .wiki-wm-effort-name { font-size: 18px; }
    .wiki-th-lead > .wiki-th-pictured > .wiki-th-text { padding-top: 8px; }
    .wiki-th-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; margin-top: 4px; }
    .wiki-th-recent { font-size: 12.5px; font-weight: 600; color: var(--text-primary); }
    .wiki-th .wiki-wm-oneline { margin-top: 4px; }
    .wiki-th-sources { margin-top: 6px; font-size: 12.5px; }
    .wiki-th-sources > summary { cursor: pointer; color: var(--text-secondary); }
    .wiki-th .wiki-wm-needs { display: block; border-top: 1px solid var(--border-primary); }
    .wiki-th .wiki-wm-need { padding: 7px 0; border: 0; border-bottom: 1px solid var(--border-primary); border-radius: 0; background: none; font-size: 13.5px; }
    .wiki-th-open { padding: 0; border: 0; background: none; font: inherit; text-align: left; color: inherit; cursor: pointer; }
    .wiki-th-open:hover { text-decoration: underline; }
    .wiki-th-open:focus-visible, .wiki-th summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
    .wiki-th .wiki-wm-conns { margin-top: 6px; }${smallLayout(".wiki-th-rest > li")}
    @container wikith (max-width: 519.9px) {${smallLayout(".wiki-th-lead > :not(:first-child)")}
    }
    @container wikith (min-width: 520px) {
      .wiki-th-lead, .wiki-th-rest { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .wiki-th-lead > :first-child { grid-column: 1 / -1; }
      .wiki-th-lead > .wiki-th-pictured:first-child { display: grid; grid-template-columns: minmax(0, 11fr) minmax(0, 10fr); gap: 20px; align-items: start; }
      .wiki-th-lead > :first-child .wiki-th-pic { width: calc((100% - 20px) * 11 / 21); }
      .wiki-th-lead > .wiki-th-pictured:first-child > .wiki-th-text { padding-top: 0; }
      .wiki-th .wiki-wm-need-head { flex-wrap: nowrap; align-items: baseline; gap: 10px; }
      .wiki-th .wiki-wm-need-head > .wiki-wm-need-title { order: 0; flex: 1; }
      .wiki-th .wiki-wm-kind { flex: none; }
    }
`;
}
