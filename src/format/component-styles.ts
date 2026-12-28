import { CB_LINE_CLASS, DL_WHEN_CLASS } from "./reader-lens.ts";

/** The reader-only parts of the compact rows (D41, D42) — a decision's date
 *  cell, a case's compact line — hidden by default: only the /wiki reader's
 *  lens CSS shows them, in every lens (D45), so a surface without it (the
 *  gardener preview, the digest, chat) renders the page as written. */
export function compactPartsHiddenCss(scope: string): string {
  return `${scope} :is(.${DL_WHEN_CLASS}, .${CB_LINE_CLASS}) { display: none; }`;
}

/**
 * CSS for the component block vocabulary (Callout, Verdict, Pill, Figure,
 * FileRef, ComparisonTable, Meter, Diff, FileTree, Checklist, AnnotatedCode,
 * CodeTabs + its Tab child, Fold), scoped to a caller-supplied selector.
 *
 * The class names and markup mirror mimir's MDX explainer set
 * (`scripts/mdx-explainer/components.tsx` + `template.ts`) so the vocabulary
 * reads identically across explainers, wiki pages, and chat answers. Colors map
 * onto muninn's shared design tokens (`shared-styles.ts`), which are already
 * theme-aware — referencing them gives light + dark for free.
 *
 * Injected once per scope: the `/wiki` article pane (`.wiki-article`), the
 * research answer body (`.answer-body`), and the web chat bubble (`.web-content`).
 *
 * Spacing and table/diagram treatment are tuned to match the compiled MDX
 * explainer shell (`scripts/mdx-explainer/template.ts`, `baseCss`). Block
 * spacing is rem-scale (root-relative, so fixed across scopes — matching the
 * explainer's absolute rhythm); font-sizes use `em` so text tracks each scope's
 * own base size. The chat and Research set `--box-text-least`, `--box-label-case`
 * and `--box-label-space`: nothing under 11 px there, and labels as words. The wiki sets none.
 * (`0.85em` has 11 px in 13 px text. `.chat-notice` has 12.5 px, but no box: its line is a sentence.)
 *
 * `.diagram*` matches no markup yet — it lands with client-side mermaid
 * (visual-parity PR C), which wraps rendered diagrams in this class family.
 */
export function componentBlockCss(scope: string): string {
  return `
    ${compactPartsHiddenCss(scope)}
    ${scope} .callout {
      border-left: 4px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      border-radius: 0 8px 8px 0;
      padding: 1rem 1.2rem;
      margin: 1.5rem 0;
    }
    ${scope} .callout-title { display: block; margin-bottom: 0.35rem; font-weight: 600; color: var(--accent-light); }
    ${scope} .callout-body > :first-child { margin-top: 0; }
    ${scope} .callout-body > :last-child { margin-bottom: 0; }
    ${scope} .callout-info { border-left-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
    ${scope} .callout-info .callout-title { color: var(--accent-light); }
    ${scope} .callout-good { border-left-color: var(--status-success); background: color-mix(in srgb, var(--status-success) 14%, transparent); }
    ${scope} .callout-good .callout-title { color: var(--ink-success); }
    ${scope} .callout-bad { border-left-color: var(--status-error); background: color-mix(in srgb, var(--status-error) 14%, transparent); }
    ${scope} .callout-bad .callout-title { color: var(--ink-error); }
    ${scope} .callout-warn { border-left-color: var(--status-warning); background: color-mix(in srgb, var(--status-warning) 14%, transparent); }
    ${scope} .callout-warn .callout-title { color: var(--ink-warning); }
    /* A resolved callout: one compact good-tone row, body behind the fold. */
    ${scope} .callout-resolved { padding: 0.45rem 0.9rem; margin: 1rem 0; }
    ${scope} .callout-resolved > summary { cursor: pointer; color: var(--text-secondary); }
    ${scope} .callout-resolved > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .callout-resolved-mark { color: var(--ink-success); font-weight: 700; }
    ${scope} .callout-resolved-date { font-variant-numeric: tabular-nums; }
    ${scope} .callout-resolved-title { font-weight: 600; }
    ${scope} .callout-resolved > .callout-body { margin-top: 0.6rem; }
    /* A heading after plain text is its box's :first-child too, so the box's rule takes the
       space above it. The chat sets these two variables and gets it back there; a heading that
       is first still stands at the top, since the empty line takes the space in. Unset: as before. */
    ${scope} :is(.callout-body, .tldr-body, .nm-body, .query-body, .dt-body, .annotated-code-notes) { display: var(--box-body-display, block); }
    ${scope} :is(.callout-body, .tldr-body, .nm-body, .query-body, .dt-body, .annotated-code-notes)::before {
      content: ""; display: block; margin: calc(-1 * var(--box-heading-space, 0px)) 0 var(--box-heading-space, 0px);
    }
    ${scope} :is(.callout-body, .tldr-body, .nm-body, .query-body, .dt-body, .annotated-code-notes) > :is(h2, h3, h4, h5, h6):first-child { margin-top: var(--box-heading-space, 0px); }
    ${scope} .verdict { font-weight: 600; }
    ${scope} .verdict-yes { color: var(--ink-success); }
    ${scope} .verdict-no { color: var(--ink-error); }
    ${scope} .pill {
      display: inline-block;
      font-size: max(0.75em, var(--box-text-least, 0px));
      font-weight: 600;
      padding: 0.12em 0.6em;
      border-radius: 999px;
      border: 1px solid var(--border-secondary);
      color: var(--text-muted);
      vertical-align: middle;
      margin-left: 0.4rem;
    }
    ${scope} .pill-rec { border-color: var(--status-success); color: var(--ink-success); }
    ${scope} .pill-warn { border-color: var(--status-warning); color: var(--ink-warning); }
    ${scope} .tablewrap { overflow-x: auto; margin: 1.2rem 0; }
    ${scope} .tablewrap table {
      border-collapse: collapse;
      margin: 0;
      width: 100%;
      font-size: 0.92em;
      background: var(--bg-surface);
    }
    ${scope} .tablewrap th, ${scope} .tablewrap td {
      border: 1px solid var(--border-secondary);
      padding: 0.55rem 0.7rem;
      text-align: left;
      vertical-align: top;
    }
    ${scope} .tablewrap th { background: var(--bg-inset); color: var(--text-primary); }
    /* Reader shapes (reader-shapes.ts, wiki render only): number columns,
       verdict cells, the bold-label grid. */
    /* The header and a cell's note wrap (nowrap on both widened the widest
       table on 54 of 234 pages at 390 px); only the number stays whole. */
    ${scope} th.num, ${scope} td.num { text-align: right; font-variant-numeric: tabular-nums; }
    ${scope} td.num .num-nw { white-space: nowrap; }
    ${scope} td.v-good { background: color-mix(in srgb, var(--status-success) 11%, transparent); }
    ${scope} td.v-warn { background: color-mix(in srgb, var(--status-warning) 13%, transparent); }
    ${scope} td.v-bad { background: color-mix(in srgb, var(--status-error) 11%, transparent); }
    /* The tint cost a coloured child its margin: a link measured 4.19:1 in a
       light v-good cell. Inside one, the tokens links, refs and chips draw with
       move 30% toward --text-primary. The table holds each token's value, so
       the cell's own definition is no cycle. */
    ${scope} table {
      --vc-info: var(--ink-info); --vc-accent: var(--accent); --vc-accent-light: var(--accent-light);
      --vc-muted: var(--text-muted); --vc-soft: var(--text-soft);
    }
    ${scope} :is(td.v-good, td.v-warn, td.v-bad) {
      --ink-info: color-mix(in oklab, var(--vc-info) 70%, var(--text-primary));
      --accent: color-mix(in oklab, var(--vc-accent) 70%, var(--text-primary));
      --accent-light: color-mix(in oklab, var(--vc-accent-light) 70%, var(--text-primary));
      --text-muted: color-mix(in oklab, var(--vc-muted) 70%, var(--text-primary));
      --text-soft: color-mix(in oklab, var(--vc-soft) 70%, var(--text-primary));
    }
    /* A traffic light (\`v-light\`: a priority, a status) keeps its own glyph
       and draws no pass/fail icon. */
    ${scope} :is(td.v-good, td.v-warn, td.v-bad):not(.v-light)::before {
      display: inline-grid; place-items: center; width: 1.3em; height: 1.3em; border-radius: 50%;
      margin-right: 0.2em; vertical-align: -0.25em; font: 700 0.8em/1 system-ui, sans-serif; color: var(--bg-panel);
    }
    ${scope} td.v-good:not(.v-light)::before { content: "✓"; content: "✓" / ""; background: var(--tone-good); }
    ${scope} td.v-warn:not(.v-light)::before { content: "!"; content: "!" / ""; background: var(--tone-warn); }
    ${scope} td.v-bad:not(.v-light)::before { content: "✕"; content: "✕" / ""; background: var(--tone-err); }
    /* Hidden but in flow: an out-of-flow span made a selection drop the
       spaces around it (\`✅Targeted\`), which Explain then cannot locate. */
    ${scope} .v-glyph, ${scope} .lg-c { font-size: 0; }
    ${scope} ul.label-grid { list-style: none; padding-left: 0; margin: 0.7rem 0 1.1rem; border-top: 1px solid var(--border-subtle); }
    ${scope} ul.label-grid > li {
      display: grid; grid-template-columns: minmax(8.5rem, 26%) minmax(0, 1fr); column-gap: 1.1rem;
      margin: 0; padding: 0.5rem 0; border-bottom: 1px solid var(--border-subtle);
    }
    ${scope} .lg-k { font-weight: 650; color: var(--text-primary); }
    ${scope} .lg-k strong { font-weight: inherit; }
    ${scope} .lg-v { display: block; min-width: 0; }
    ${scope} .lg-v > :first-child { margin-top: 0; }
    ${scope} .lg-v > p, ${scope} .lg-v > pre { margin: 0.3rem 0 0; }
    @media (max-width: 720px) { ${scope} ul.label-grid > li { grid-template-columns: minmax(0, 1fr); } }
    /* Before → after chips: no good/bad colour, the reader cannot know which
       way is better. Pure styling spans, no hidden text. Soft and light accent,
       not muted and accent: those fell under 4.5:1 in some light, dark and paper-light
       cells (e2e chip contrast). */
    ${scope} .ba-chip {
      white-space: nowrap; font-variant-numeric: tabular-nums; padding: 0 0.3em; border-radius: 4px;
      background: color-mix(in srgb, var(--accent) 10%, transparent);
    }
    ${scope} .ba-chip-p { padding-right: 0; }
    ${scope} .ba-chip-o { padding-left: 0; }
    ${scope} .ba-old { color: var(--text-soft); }
    ${scope} .ba-arr { color: var(--accent-light); padding: 0 0.15em; }
    ${scope} .ba-new { font-weight: 650; }
    ${scope} .fileref { color: var(--accent-light); font-family: var(--mono, ui-monospace, monospace); }
    ${scope} .fileref code { background: transparent; box-shadow: none; padding: 0; color: inherit; }
    ${scope} .figure { margin: 1.4rem 0; }
    ${scope} .figure-body { overflow-x: auto; }
    ${scope} .figure img { max-width: 100%; height: auto; }
    ${scope} .embed { margin: 1.4rem 0; }
    ${scope} .embed-fallback { color: var(--text-muted); font-size: 0.9em; margin: 0; }
    ${scope} .fold {
      margin: 1.4rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 10px;
      background: var(--bg-surface);
    }
    ${scope} .fold > summary {
      cursor: pointer;
      padding: 0.55rem 0.9rem;
      font-weight: 600;
      color: var(--text-primary);
      border-radius: 10px;
    }
    ${scope} .fold > summary:hover { color: var(--accent-light); }
    ${scope} .fold > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .fold[open] > summary {
      border-bottom: 1px solid var(--border-secondary);
      border-radius: 10px 10px 0 0;
    }
    ${scope} .fold-body { padding: 0.2rem 1rem 0.9rem; }
    ${scope} .fold-body > :first-child { margin-top: 0.6rem; }
    ${scope} .fold-body > :last-child { margin-bottom: 0; }
    /* The section heading the fold's own title repeats. Hidden, not removed —
       the reader's Explain helper finds a selection's section by walking back to
       a heading tag, so dropping the element would move every following
       paragraph into the previous section. */
    ${scope} .fold-heading-dup { display: none; }
    ${scope} .fold-summary {
      margin-left: 0.6rem;
      font-weight: 400;
      font-size: 0.88em;
      color: var(--text-soft);
    }
    /* A section kept as history, dimmed by COLOUR rather than opacity: opacity
       multiplies every colour inside, so a --text-soft chip fell to 2.50:1 in
       light (3.65:1 dark). --text-soft (and --text-secondary for headings) keeps every line
       at >= 4.5:1; the muted dashed rule carries the rest. Full on hover/focus. */
    ${scope} .historic {
      margin: 1.4rem 0;
      padding-left: 0.9rem;
      border-left: 3px dashed var(--border-secondary);
    }
    ${scope} .historic-stamp { font-size: 0.85em; color: var(--text-soft); margin-bottom: 0.4rem; }
    ${scope} .historic-mark { font-weight: 700; }
    ${scope} .historic-since { font-family: var(--mono, ui-monospace, monospace); }
    ${scope} .historic-body { color: var(--text-soft); transition: color 0.15s; }
    ${scope} .historic-body :is(h1, h2, h3, h4, h5, h6) { color: var(--text-secondary); }
    ${scope} .historic:hover .historic-body,
    ${scope} .historic:focus-within .historic-body { color: inherit; }
    ${scope} .historic:hover .historic-body :is(h1, h2, h3, h4, h5, h6),
    ${scope} .historic:focus-within .historic-body :is(h1, h2, h3, h4, h5, h6) { color: var(--text-primary); }
    /* NextMoves: one card per lane. The renderer picks the column count from
       the number of cards (nm-cols-N: up to three in a row, four as 2×2), so
       no count leaves a card alone on a row; a narrow container goes to one
       column. A blocked lane is a full-width strip below (nm-strips).
       Label text on the you lane is --accent-light: --accent itself measures
       under 4.5:1 as text on the dark panel. */
    ${scope} .next-moves { margin: 1.4rem 0; container-type: inline-size; }
    ${scope} .nm-intro { margin-bottom: 0.6rem; }
    ${scope} .nm-grid { display: grid; gap: 0.75rem; }
    ${scope} .nm-cols-1 { grid-template-columns: minmax(0, 1fr); }
    ${scope} .nm-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    ${scope} .nm-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    ${scope} .nm-cols-auto { grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); }
    @container (max-width: 520px) {
      ${scope} .nm-grid { grid-template-columns: minmax(0, 1fr); }
    }
    ${scope} .nm-strips { display: grid; gap: 0.5rem; margin-top: 0.75rem; }
    ${scope} .nm-strips .nm-lane {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.85rem;
      padding: 0.4rem 0.85rem; background: transparent; border-style: dashed;
    }
    ${scope} .nm-strips .nm-head { margin-bottom: 0; }
    ${scope} .nm-strips .nm-body { flex: 1 1 16rem; min-width: 0; }
    ${scope} .nm-since-raw { font-style: italic; }
    ${scope} .nm-lane {
      min-width: 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      padding: 0.6rem 0.85rem;
      background: var(--bg-surface);
    }
    ${scope} .nm-lane.nm-you {
      border-left: 4px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 10%, var(--bg-surface));
    }
    ${scope} .nm-head {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.45rem;
      font-size: 0.85em; color: var(--text-secondary); margin-bottom: 0.35rem;
    }
    ${scope} .nm-who { font-weight: 700; }
    ${scope} .nm-you .nm-who { color: var(--accent-light); }
    ${scope} .nm-count, ${scope} .nm-since { color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${scope} .nm-body > :first-child { margin-top: 0; }
    ${scope} .nm-body > :last-child { margin-bottom: 0; }
    ${scope} .nm-body > ul, ${scope} .nm-body > ol { margin: 0; padding-left: 1.2rem; }
    /* The reader's compact «Oppfølging» block (D13): a title with a count line,
       then one closed <details> per lane — label, count, age and a one-line
       peek in the summary, the body when opened. The viewer's lanes (the
       reader's .nm-mine) carry an inset rule and a «deg» mark. */
    ${scope} .nm-compact .nm-title-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem 0.75rem; margin-bottom: 0.45rem; }
    ${scope} .nm-compact .nm-title { font-weight: 700; font-size: 1.1em; color: var(--text-primary); }
    ${scope} .nm-compact .nm-sum { font-size: 0.88em; color: var(--text-soft); }
    ${scope} .nm-compact .nm-lanes { border: 1px solid var(--border-secondary); border-radius: 10px; overflow: hidden; }
    ${scope} .nm-compact .nm-lane {
      border: 0; border-radius: 0; padding: 0; background: var(--bg-surface);
      border-top: 1px solid var(--border-secondary);
    }
    ${scope} .nm-compact .nm-lane:first-child { border-top: 0; }
    ${scope} .nm-compact .nm-lane.nm-you { border-left: 0; background: var(--bg-surface); }
    /* D36: each kind its icon and colour; the viewer's lane a filled mark and
       a stripe in the lane's colour. D40: an inset ring and a 6 % accent hover
       that follow the row. Every text/fill pair is ≥ 4.5:1 in both themes
       (e2e/wiki-oppfolging-roles.spec.ts measures them). */
    ${scope} .nm-compact .nm-lane.nm-mine { box-shadow: inset 4px 0 0 var(--accent-light); }
    ${scope} .nm-compact .nm-lane.nm-waiting.nm-mine {
      box-shadow: inset 4px 0 0 var(--status-warning);
      background: color-mix(in srgb, var(--status-warning) 6%, var(--bg-surface));
    }
    ${scope} .nm-compact .nm-lane.nm-draft.nm-mine { box-shadow: inset 4px 0 0 var(--status-info); }
    ${scope} .nm-compact .nm-head {
      display: grid; grid-template-columns: minmax(12rem, max-content) minmax(0, 1fr) auto auto;
      align-items: center; gap: 0.3rem 0.9rem;
      margin: 0; padding: 0.55rem 0.85rem; cursor: pointer; list-style: none; font-size: 0.9em;
    }
    ${scope} .nm-compact .nm-head::-webkit-details-marker { display: none; }
    ${scope} .nm-compact .nm-head:hover { background: color-mix(in srgb, var(--accent) 6%, transparent); }
    /* The transparent outline is what forced-colours mode paints (it drops
       box-shadow); elsewhere the inset ring shows. */
    ${scope} .nm-compact .nm-head:focus-visible {
      outline: 2px solid transparent; outline-offset: -2px; box-shadow: inset 0 0 0 2px var(--accent-light);
    }
    ${scope} .nm-compact .nm-lh { grid-column: 1; display: flex; align-items: baseline; gap: 0.45rem; white-space: nowrap; min-width: 0; }
    ${scope} .nm-compact .nm-ico { width: 1.2em; text-align: center; flex: none; }
    ${scope} .nm-compact .nm-lh > .nm-count::before { content: "· " / ""; }
    ${scope} .nm-compact .nm-waiting .nm-who { color: var(--tone-warn); }
    ${scope} .nm-compact .nm-draft .nm-who { color: var(--tone-info); }
    ${scope} .nm-compact .nm-blocked .nm-who { color: var(--tone-err); }
    ${scope} .nm-compact .nm-mine-mark {
      font-size: 0.8em; font-weight: 700; padding: 0 0.45rem; border-radius: 5px;
      background: var(--accent-hover); color: var(--on-accent);
    }
    ${scope} .nm-compact .nm-waiting .nm-mine-mark { background: var(--status-warning); color: var(--on-warning); }
    ${scope} .nm-compact .nm-head > .nm-peek {
      grid-column: 2; color: var(--text-soft); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    /* An open lane shows its first item in the body: the head does not repeat
       it. The question chips and progress stay (D10 in mimir
       plans/muninn-wiki-effort-line-and-page-chain). */
    ${scope} .nm-compact .nm-lane[open] > .nm-head > .nm-peek:not(.nm-peek-q) { display: none; }
    ${scope} .nm-compact .nm-qid {
      font-family: var(--mono, ui-monospace, monospace); font-size: 0.9em; font-weight: 700; color: var(--text-primary);
      border: 1px solid var(--border-secondary); border-radius: 6px; padding: 0 0.35rem; background: var(--bg-inset);
      line-height: 1.35; white-space: nowrap;
    }
    /* The progress never truncates: the chips give way first, whole. The row is
       one line high and wraps, so a chip that does not fit moves to a hidden
       second line instead of showing cut (the row gap exceeds the row's height,
       so no part of that line peeks in); the row's title names every id. */
    ${scope} .nm-compact .nm-head > .nm-peek-q { display: flex; align-items: center; }
    ${scope} .nm-compact .nm-qids {
      display: flex; flex-wrap: wrap; align-items: center; gap: 2em 0.3rem;
      min-width: 0; max-height: 1.6em; overflow: hidden;
    }
    ${scope} .nm-compact .nm-prog { flex: none; margin-left: 0.35rem; font-variant-numeric: tabular-nums; }
    ${scope} .nm-compact .nm-head > .nm-since { grid-column: 3; font-size: 0.92em; white-space: nowrap; }
    ${scope} .nm-compact .nm-cta { grid-column: 4; font-size: 0.95em; color: var(--accent-light); white-space: nowrap; }
    ${scope} .nm-compact .nm-lane[open] > .nm-head .nm-cta-open,
    ${scope} .nm-compact .nm-lane:not([open]) > .nm-head .nm-cta-close { display: none; }
    ${scope} .nm-compact .nm-body { padding: 0.2rem 0.95rem 0.75rem; }
    ${scope} .nm-compact .nm-qcards > .nm-qcard > .question { margin: 0.75rem 0 0; }
    /* The «Avklart» lane (settled questions plan, D4, D6): one closed row per
       decided or closed card — id and state | question | action, the decision
       on a second line — opening to the card, head and all. Label, title and outcome are measured ≥ 4.5:1 in both themes by
       e2e/wiki-next-moves.spec.ts. */
    ${scope} .nm-compact .nm-settled .nm-who { color: var(--tone-good); }
    ${scope} .nm-compact .nm-settled-rows { padding: 0.1rem 0.6rem 0.5rem; }
    ${scope} .nm-compact .q-compact + .q-compact { border-top: 1px solid var(--border-secondary); }
    ${scope} .nm-compact .q-row {
      display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: baseline; gap: 0.15rem 0.7rem;
      padding: 0.45rem 0.35rem; cursor: pointer; list-style: none; font-size: 0.9em;
    }
    ${scope} .nm-compact .q-row::-webkit-details-marker { display: none; }
    ${scope} .nm-compact .q-row:hover { background: color-mix(in srgb, var(--accent) 6%, transparent); }
    ${scope} .nm-compact .q-row:focus-visible {
      outline: 2px solid transparent; outline-offset: -2px; box-shadow: inset 0 0 0 2px var(--accent-light);
    }
    ${scope} .nm-compact .q-row-tag { display: flex; align-items: baseline; gap: 0.4rem; white-space: nowrap; }
    ${scope} .nm-compact .q-row-state {
      font-size: 0.85em; padding: 0 0.45rem; border-radius: 999px; color: var(--text-primary);
      border: 1px solid var(--border-secondary); background: var(--tint-neutral);
    }
    ${scope} .nm-compact .q-row-state.q-row-decided { background: var(--tint-success); }
    ${scope} .nm-compact .q-row-title,
    ${scope} .nm-compact .q-row-out { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ${scope} .nm-compact .q-row-title { color: var(--text-primary); }
    ${scope} .nm-compact .q-row-out { grid-column: 1 / -1; color: var(--text-soft); }
    ${scope} .nm-compact .q-compact[open] > .q-row .q-row-title,
    ${scope} .nm-compact .q-compact[open] > .q-row .q-row-out { white-space: normal; overflow-wrap: anywhere; }
    ${scope} .nm-compact .q-row-did { font-family: var(--mono, ui-monospace, monospace); font-weight: 600; }
    ${scope} .nm-compact .q-row-cta { grid-column: 3; grid-row: 1; color: var(--accent-light); white-space: nowrap; }
    ${scope} .nm-compact .q-compact[open] > .q-row .q-row-open,
    ${scope} .nm-compact .q-compact:not([open]) > .q-row .q-row-close { display: none; }
    ${scope} .nm-compact .q-row-body > .question { margin: 0.2rem 0 0.6rem; }
    @container (max-width: 30rem) {
      ${scope} .nm-compact .q-row { grid-template-columns: minmax(0, 1fr) auto; }
      ${scope} .nm-compact .q-row-cta { grid-column: 2; grid-row: 1; }
      ${scope} .nm-compact .q-row-title { grid-column: 1 / -1; }
    }
    @container (max-width: 640px) {
      ${scope} .nm-compact .nm-head { grid-template-columns: minmax(0, 1fr) auto; }
      ${scope} .nm-compact .nm-lh { white-space: normal; flex-wrap: wrap; }
      ${scope} .nm-compact .nm-cta { grid-column: 2; grid-row: 1; }
      ${scope} .nm-compact .nm-head > .nm-peek, ${scope} .nm-compact .nm-head > .nm-since { grid-column: 1 / -1; }
    }
    ${scope} .q-moved { font-size: 0.9em; margin: 0.6rem 0; }
    ${scope} .q-moved-link { color: var(--accent-light); }
    /* Query: one card per prod query. Muted lines are --text-soft (4.5:1 on
       --bg-surface in both schemes, pinned by e2e/wiki-query.spec.ts). The
       table scrolls inside its own box; the header row stays put. */
    ${scope} .query {
      margin: 1.4rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 10px;
      background: var(--bg-surface);
      padding: 0.8rem 1rem;
      scroll-margin-top: 1rem;
    }
    ${scope} .query-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.6rem; font-weight: 600; }
    ${scope} .query-id { font-family: var(--mono, ui-monospace, monospace); color: var(--accent-light); text-decoration: none; }
    ${scope} .query-id:hover { text-decoration: underline; }
    ${scope} .query-answer { margin-top: 0.35rem; }
    ${scope} .query-meta {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem 0.9rem;
      margin-top: 0.4rem; font-size: 0.85em; color: var(--text-soft);
    }
    ${scope} .query-run { font-variant-numeric: tabular-nums; }
    ${scope} .query-use {
      display: inline-block; margin-left: 0.35rem; padding: 0 0.45rem;
      border: 1px solid var(--border-secondary); border-radius: 999px;
      font-family: var(--mono, ui-monospace, monospace);
    }
    ${scope} .query-body { margin-top: 0.7rem; }
    ${scope} .query-body > :first-child { margin-top: 0; }
    ${scope} .query-result { margin-top: 0.8rem; }
    ${scope} .query-result-head { display: flex; gap: 0.6rem; align-items: baseline; font-size: 0.85em; margin-bottom: 0.3rem; }
    ${scope} .query-rows, ${scope} .query-truncated, ${scope} .query-unavailable, ${scope} .query-warning { color: var(--text-soft); font-size: 0.85em; }
    ${scope} .query-unavailable, ${scope} .query-warning { font-style: italic; margin: 0.3rem 0; }
    ${scope} .query-truncated { margin: 0.3rem 0 0; }
    ${scope} .query-table-wrap {
      max-height: 24rem; overflow: auto;
      border: 1px solid var(--border-secondary); border-radius: 6px;
    }
    ${scope} .query-table { margin: 0; border-collapse: collapse; width: max-content; min-width: 100%; font-size: 0.85em; }
    ${scope} .query-table th {
      position: sticky; top: 0; background: var(--bg-surface); text-align: left; white-space: pre-line;
    }
    ${scope} .query-table th button {
      all: unset; cursor: pointer; display: inline-flex; gap: 0.3rem; align-items: baseline;
    }
    ${scope} .query-table th button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .query-sort-mark { color: var(--text-soft); font-size: 0.85em; }
    ${scope} .query-table td { font-variant-numeric: tabular-nums; white-space: pre-line; vertical-align: top; }
    ${scope} .query-table .query-num { text-align: right; }
    ${scope} .query-sql { margin-top: 0.8rem; }
    ${scope} .query-sql > summary { cursor: pointer; font-weight: 600; color: var(--text-secondary); }
    ${scope} .query-sql > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .query-sql-body { margin-top: 0.4rem; }
    /* Query explorer (reader only): a search box and uses chips above a run of
       two or more cards. Muted text is --text-soft, pinned by
       e2e/wiki-caseboard.spec.ts. */
    ${scope} .query[hidden] { display: none; }
    ${scope} .qx-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem 0.6rem;
      margin: 1.4rem 0 -0.6rem;
    }
    ${scope} .qx-search {
      flex: 1 1 12rem; min-width: 0; padding: 0.3rem 0.55rem; font: inherit; font-size: 0.9em;
      color: var(--text-primary); background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-radius: 6px;
    }
    ${scope} .qx-search:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .qx-chips { display: flex; flex-wrap: wrap; gap: 0.3rem; }
    ${scope} .qx-chip {
      font: inherit; font-size: 0.8em; font-family: var(--mono, ui-monospace, monospace); cursor: pointer;
      padding: 0.05rem 0.5rem; border-radius: 999px; color: var(--text-secondary);
      background: transparent; border: 1px solid var(--border-secondary);
    }
    ${scope} .qx-chip[aria-pressed="true"] { color: var(--text-primary); border-color: var(--accent); background: var(--tint-purple); }
    ${scope} .qx-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .qx-count { color: var(--text-soft); font-size: 0.85em; font-variant-numeric: tabular-nums; }
    /* CaseBoard: a count strip, then one row per case grouped by status. The
       pill carries the status in words; its tint only helps the scan. */
    ${scope} .caseboard {
      margin: 1.4rem 0; border: 1px solid var(--border-secondary); border-radius: 10px;
      background: var(--bg-surface); padding: 0.7rem 1rem;
    }
    ${scope} .cb-strip { margin: 0 0 0.5rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    ${scope} .cb-sep { color: var(--text-soft); font-weight: 400; }
    ${scope} .cb-unavailable, ${scope} .cb-truncated, ${scope} .cb-warning {
      color: var(--text-soft); font-size: 0.85em; margin: 0.3rem 0;
    }
    ${scope} .cb-unavailable, ${scope} .cb-warning { font-style: italic; }
    ${scope} .cb-group + .cb-group { border-top: 1px solid var(--border-secondary); }
    ${scope} .cb-row {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.6rem;
      padding: 0.35rem 0; scroll-margin-top: 1rem;
    }
    ${scope} .cb-row + .cb-row { border-top: 1px dashed var(--border-secondary); }
    ${scope} .cb-row:target { background: var(--tint-purple); }
    ${scope} .cb-id {
      font-family: var(--mono, ui-monospace, monospace); font-weight: 600; color: var(--accent-light);
      text-decoration: none; white-space: nowrap;
    }
    ${scope} a.cb-id:hover { text-decoration: underline; }
    ${scope} .cb-pill {
      font-size: 0.8em; padding: 0 0.5rem; border-radius: 999px; color: var(--text-primary);
      border: 1px solid var(--border-secondary); font-weight: 550;
    }
    /* D35: the tone as text on its tint. */
    ${scope} .cb-hold { background: var(--tint-warning); color: var(--tone-warn); border-color: transparent; }
    ${scope} .cb-wait { background: var(--tint-info); color: var(--tone-info); border-color: transparent; }
    ${scope} .cb-wrong { background: var(--tint-error); color: var(--tone-err); border-color: transparent; }
    ${scope} .cb-none { background: var(--tint-neutral); color: var(--text-soft); }
    ${scope} .cb-ok { background: var(--tint-success); color: var(--tone-good); border-color: transparent; }
    ${scope} .cb-unknown { background: var(--tint-magenta); border-style: dashed; }
    ${scope} .cb-owner { color: var(--text-soft); font-size: 0.85em; }
    ${scope} .cb-note { flex: 1 1 18rem; min-width: 0; }
    ${scope} .cb-refs { display: inline-flex; flex-wrap: wrap; gap: 0.3rem; }
    ${scope} .cb-ref {
      font-family: var(--mono, ui-monospace, monospace); font-size: 0.8em; color: var(--text-soft);
      padding: 0 0.4rem; border: 1px solid var(--border-secondary); border-radius: 999px;
    }
    /* DeltaTable: runs right-aligned, the delta last. better= colours a change
       good or bad; a change with no better= and no change stay uncoloured. */
    ${scope} .delta-table { margin: 1.2rem 0; --dt-good: var(--tok-str); --dt-bad: var(--ink-error); }
    ${scope} .dt-body > :first-child { margin-top: 0; }
    ${scope} .dt-wrap { overflow-x: auto; }
    ${scope} .dt-table { margin: 0; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    ${scope} .dt-table th[scope="row"] { text-align: left; font-weight: 400; }
    ${scope} .dt-table .dt-run, ${scope} .dt-table .dt-delta { text-align: right; }
    ${scope} .dt-table td.dt-run, ${scope} .dt-table td.dt-delta { white-space: nowrap; }
    /* Run labels can be long ("08.09 simulering"): only the cells above keep
       one line, so a header wraps and the delta column stays inside the
       article (e2e/wiki-caseboard.spec.ts fails with th nowrap). */
    ${scope} .dt-table thead th { vertical-align: bottom; }
    ${scope} .dt-delta-runs, ${scope} .dt-delta-dir { display: block; font-size: 0.85em; }
    ${scope} .dt-delta-dir { color: var(--text-soft); font-weight: 400; }
    ${scope} .dt-mark { font-weight: 600; }
    ${scope} .dt-overflow { color: var(--text-soft); font-size: 0.85em; font-style: italic; }
    ${scope} .dt-delta-runs, ${scope} .dt-pct { color: var(--text-soft); font-weight: 400; }
    ${scope} .dt-good, ${scope} .dt-good .dt-pct { color: var(--dt-good); }
    ${scope} .dt-bad, ${scope} .dt-bad .dt-pct { color: var(--dt-bad); }
    ${scope} .dt-unavailable, ${scope} .dt-note, ${scope} .dt-warning, ${scope} .dt-truncated {
      color: var(--text-soft); font-size: 0.85em; margin: 0.3rem 0;
    }
    ${scope} .dt-unavailable, ${scope} .dt-warning { font-style: italic; }
    /* Tldr: the page's lead box. A full border with an accent top rule, so it
       does not read as a callout's left bar. */
    ${scope} .tldr {
      margin: 1.4rem 0; padding: 0.8rem 1.1rem; border-radius: 10px; background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-top: 3px solid var(--accent);
    }
    ${scope} .tldr-label {
      font-size: max(0.78em, var(--box-text-least, 0px)); font-weight: 700; letter-spacing: var(--box-label-space, 0.06em); text-transform: var(--box-label-case, uppercase);
      color: var(--accent-light); margin-bottom: 0.35rem;
    }
    ${scope} .tldr-body > :first-child { margin-top: 0; }
    ${scope} .tldr-body > :last-child { margin-bottom: 0; }
    /* More: the Tldr's closed «Mer om saken» part, under a hairline. */
    ${scope} .tldr-more { margin-top: 0.6rem; padding-top: 0.4rem; border-top: 1px solid var(--border-secondary); }
    ${scope} .tldr-more > summary { cursor: pointer; font-size: 0.92em; font-weight: 600; color: var(--accent-light); }
    ${scope} .tldr-more-body > :first-child { margin-top: 0.4rem; }
    ${scope} .tldr-more-body > :last-child { margin-bottom: 0; }
    /* StatusRows: a label column and a value column; a state phrase is a
       text-on-tint pill like the CaseBoard's. */
    /* PageChain: a titled ordered list on every surface (the reader paints
       its path over it: pageChainCss). */
    ${scope} .page-chain { margin: 1rem 0; }
    ${scope} .page-chain .pc-title { font-size: 0.85em; font-weight: 600; color: var(--text-soft); margin-bottom: 0.3rem; }
    ${scope} .status-rows { margin: 1rem 0; }
    ${scope} .sr-grid {
      display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.2rem 0.9rem; align-items: baseline;
      padding: 0.55rem 0.85rem; border: 1px solid var(--border-secondary); border-radius: 9px; background: var(--bg-surface);
    }
    ${scope} .sr-grid + .sr-grid { margin-top: 0.5rem; }
    ${scope} .sr-row { display: contents; }
    ${scope} .sr-label { color: var(--text-soft); font-size: 0.85em; font-weight: 600; }
    ${scope} .sr-value { min-width: 0; }
    ${scope} .sr-sep { color: var(--text-soft); }
    ${scope} .sr-state {
      font-size: 0.9em; padding: 0 0.45rem; border-radius: 999px; white-space: nowrap;
      color: var(--text-primary); border: 1px solid transparent; font-weight: 550;
    }
    /* D35: the tone as text on its tint (muted keeps an outline). */
    ${scope} .sr-good { background: var(--tint-success); color: var(--tone-good); }
    ${scope} .sr-warn { background: var(--tint-warning); color: var(--tone-warn); }
    ${scope} .sr-muted { background: var(--tint-neutral); color: var(--text-soft); border-color: var(--border-secondary); }
    ${scope} .sr-info { background: var(--tint-info); color: var(--tone-info); }
    ${scope} .status-rows :not(pre) > code { overflow-wrap: anywhere; }
    @media (max-width: 520px) {
      ${scope} .sr-grid { grid-template-columns: minmax(0, 1fr); }
    }
    /* Timeline: dated items on a vertical rail, the date as the marker. The gtl-
       prefix, because chat's inspector styles timeline/tl-item unscoped. */
    ${scope} .gtl { margin: 1.2rem 0; }
    ${scope} .gtl-list {
      list-style: none; margin: 0.6rem 0 0.6rem 0.4rem; padding: 0 0 0 1.1rem;
      border-left: 2px solid var(--border-secondary);
    }
    ${scope} .gtl-item { position: relative; padding: 0.2rem 0; }
    ${scope} .gtl-dated::before {
      content: ""; position: absolute; box-sizing: border-box; width: 10px; height: 10px; border-radius: 50%;
      left: calc(-1.1rem - 6px); top: 0.75em; background: var(--accent);
    }
    ${scope} .gtl-date {
      font-family: var(--mono, ui-monospace, monospace); font-weight: 600; font-variant-numeric: tabular-nums;
      color: var(--text-secondary); margin-right: 0.5rem; white-space: nowrap;
    }
    /* DecisionLog: the id as a chip with its own anchor; a struck or
       superseded item dims to --text-soft, which keeps 4.5:1. */
    ${scope} .decision-log { margin: 1.2rem 0; }
    ${scope} .dl-list { list-style: none; margin: 0.6rem 0; padding: 0; }
    ${scope} .dl-item { padding: 0.25rem 0; scroll-margin-top: 1rem; }
    ${scope} .dl-item:target { background: var(--tint-purple); }
    ${scope} .dl-list > .dl-noid { list-style: disc; margin-left: 1.25rem; }
    ${scope} .dl-id {
      display: inline-block; font-family: var(--mono, ui-monospace, monospace); font-size: max(0.8em, var(--box-text-least, 0px)); font-weight: 700;
      padding: 0 0.45rem; margin-right: 0.5rem; border-radius: 999px; border: 1px solid var(--border-secondary);
      background: var(--bg-surface); color: var(--accent-light); text-decoration: none;
    }
    ${scope} a.dl-id:hover { text-decoration: underline; }
    ${scope} .dl-dim, ${scope} .dl-dim .dl-id { color: var(--text-soft); }
    /* Question: an answer card. The state pill is primary text on a tint;
       muted lines are --text-soft. */
    ${scope} .question {
      margin: 1.2rem 0; padding: 0.7rem 1rem; border-radius: 10px; background: var(--bg-surface);
      border: 1px solid var(--border-secondary); border-left: 3px solid var(--accent);
    }
    ${scope} .q-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem 0.5rem; }
    ${scope} .q-label {
      font-size: max(0.78em, var(--box-text-least, 0px)); font-weight: 700; letter-spacing: var(--box-label-space, 0.06em); text-transform: var(--box-label-case, uppercase); color: var(--accent-light);
    }
    ${scope} .q-id {
      font-family: var(--mono, ui-monospace, monospace); font-weight: 600; color: var(--accent-light); text-decoration: none;
    }
    ${scope} a.q-id:hover, ${scope} a.q-decision:hover { text-decoration: underline; }
    ${scope} .q-state {
      font-size: 0.8em; padding: 0 0.5rem; border-radius: 999px; color: var(--text-primary);
      border: 1px solid var(--border-secondary); background: var(--tint-info);
    }
    ${scope} .q-decided .q-state { background: var(--tint-success); }
    ${scope} .q-closed .q-state { background: var(--tint-neutral); }
    ${scope} .q-decision { color: inherit; font-family: var(--mono, ui-monospace, monospace); font-weight: 600; }
    ${scope} .q-body { margin-top: 0.4rem; }
    ${scope} .q-for, ${scope} .q-note { color: var(--text-soft); font-size: 0.85em; margin: 0.4rem 0 0; }
    ${scope} .q-for-label { font-weight: 600; }
    ${scope} .question :not(pre) > code { overflow-wrap: anywhere; }
    /* RunChecklist: a step count, then labelled Command / Expect / Stop-if rows
       under each step. */
    ${scope} .run-checklist { margin: 1.2rem 0; }
    ${scope} .rc-count { color: var(--text-soft); font-size: 0.85em; font-variant-numeric: tabular-nums; }
    ${scope} .run-checklist > .checklist { margin-top: 0.3rem; }
    /* A step number sits in a fixed right-aligned box in the row's left
       padding, out of flow, so a flex row (gap) and a block parent row (no
       gap) put the mark at the same x, whatever the number's width. */
    ${scope} .check-item:has(> .rc-num) { position: relative; padding-left: calc(3ch + 0.5rem); }
    ${scope} .rc-num {
      position: absolute; left: 0; top: 0.15rem; width: 3ch; text-align: right;
      color: var(--text-soft); font-weight: 400; font-variant-numeric: tabular-nums;
    }
    ${scope} .rc-row {
      display: grid; grid-template-columns: 6.5rem minmax(0, 1fr); gap: 0.1rem 0.6rem; align-items: baseline;
      margin: 0.25rem 0 0 1.5rem;
    }
    ${scope} .rc-label { color: var(--text-soft); font-size: 0.85em; font-weight: 600; }
    ${scope} .rc-value { min-width: 0; }
    ${scope} .rc-value > :is(pre, .fence) { margin: 0.1rem 0; }
    /* A long identifier in inline code wraps instead of widening the page. */
    ${scope} :is(.tldr, .gtl, .decision-log, .run-checklist) :not(pre) > code { overflow-wrap: anywhere; }
    /* Narrow screens: the label stacks above its value. */
    @media (max-width: 520px) {
      ${scope} .rc-row { grid-template-columns: minmax(0, 1fr); margin-left: 0.75rem; }
    }
    ${scope} .diagram {
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      border-radius: 10px;
      padding: 1.2rem;
      margin: 1.4rem 0;
      text-align: center;
    }
    ${scope} .diagram-body { overflow-x: auto; }
    ${scope} .diagram svg { max-width: 100%; height: auto; }
    /* The mermaid enhancer's ⤢ button and full-window view (wiki-mermaid.ts). */
    ${scope} .diagram[data-mermaid-src] { position: relative; }
    ${scope} .diagram-expand {
      position: absolute; top: 6px; right: 6px; z-index: 2; cursor: pointer;
      width: 28px; height: 28px; padding: 0; border-radius: 6px;
      border: 1px solid var(--border-primary); background: var(--bg-panel);
      color: var(--text-soft); font-size: 15px; line-height: 1;
    }
    ${scope} .diagram-expand:hover, ${scope} .diagram-expand:focus-visible { color: var(--accent); border-color: var(--accent); }
    dialog.diagram-dialog {
      /* margin: auto centres a modal dialog; the page's * reset zeroes it. */
      margin: auto; padding: 0; border: 1px solid var(--border-primary); border-radius: 10px;
      max-width: 96vw; max-height: 94vh; overflow: auto;
      background: var(--bg-panel); color: var(--text-primary);
    }
    dialog.diagram-dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
    dialog.diagram-dialog .diagram-dialog-inner { position: relative; padding: 24px; text-align: center; }
    dialog.diagram-dialog .diagram-dialog-close {
      position: sticky; top: 0; float: right; margin: -16px -16px 0 8px; z-index: 2; cursor: pointer;
      width: 28px; height: 28px; padding: 0; border-radius: 6px;
      border: 1px solid var(--border-primary); background: var(--bg-panel); color: var(--text-soft); font-size: 14px;
    }
    dialog.diagram-dialog .diagram-dialog-close:hover, dialog.diagram-dialog .diagram-dialog-close:focus-visible { color: var(--accent); border-color: var(--accent); }
    /* Block, so no line box adds a descender gap under it; sized in wiki-mermaid.ts by mermaid-theme.ts dialogBox. */
    dialog.diagram-dialog svg { display: block; margin: 0 auto; height: auto; }
    /* Paper does not scroll: a widened diagram (an inline width and max-width:none
       from wiki-mermaid.ts layout) scales back to the page width, as <Diagram> does. */
    @media print {
      ${scope} .diagram-body { overflow: visible; }
      ${scope} .diagram svg[data-widened] { max-width: 100% !important; height: auto; }
      ${scope} .diagram-expand, dialog.diagram-dialog { display: none !important; }
    }
    ${scope} .caption { color: var(--text-muted); font-size: 0.85em; text-align: center; margin-top: 0.5rem; }
    ${scope} .meter { display: flex; align-items: center; gap: 0.6rem; margin: 1rem 0; }
    ${scope} .meter-label { font-weight: 600; color: var(--text-primary); }
    ${scope} .meter-bar {
      flex: 1;
      height: 0.5rem;
      min-width: 3rem;
      background: var(--bg-inset);
      border: 1px solid var(--border-secondary);
      border-radius: 999px;
      overflow: hidden;
    }
    ${scope} .meter-fill { display: block; height: 100%; background: var(--accent); border-radius: 999px; }
    ${scope} .meter-value { color: var(--text-muted); font-size: 0.85em; font-variant-numeric: tabular-nums; white-space: nowrap; }
    ${scope} .meter-good .meter-fill { background: var(--status-success); }
    ${scope} .meter-warn .meter-fill { background: var(--status-warning); }
    ${scope} .meter-bad .meter-fill { background: var(--status-error); }
    ${scope} .diff {
      margin: 1.2rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      overflow: hidden;
      font-family: var(--mono, ui-monospace, monospace);
      font-size: 0.85em;
      background: var(--bg-surface);
    }
    ${scope} .diff-line {
      display: block;
      padding: 0.05rem 0.7rem;
      white-space: pre-wrap;
      word-break: break-word;
      border-left: 3px solid transparent;
    }
    ${scope} .diff-add { background: color-mix(in srgb, var(--status-success) 16%, transparent); border-left-color: var(--status-success); }
    ${scope} .diff-del { background: color-mix(in srgb, var(--status-error) 16%, transparent); border-left-color: var(--status-error); }
    ${scope} .diff-ctx { color: var(--text-muted); }
    ${scope} .filetree {
      margin: 1.2rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      background: var(--bg-surface);
      overflow-x: auto;
    }
    ${scope} .filetree pre {
      margin: 0;
      padding: 0.8rem 1rem;
      background: transparent;
      border: 0;
      font-family: var(--mono, ui-monospace, monospace);
      font-size: 0.85em;
      line-height: 1.5;
      color: var(--text-primary);
      white-space: pre;
    }
    ${scope} .filetree code { background: transparent; padding: 0; color: inherit; box-shadow: none; }
    ${scope} .checklist { list-style: none; margin: 1.2rem 0; padding: 0; }
    ${scope} .check-item {
      display: flex;
      align-items: baseline;
      gap: 0.5rem;
      padding: 0.15rem 0;
      line-height: 1.5;
    }
    ${scope} .check-item.check-parent { display: block; }
    ${scope} :is(.check-item, .check-plain) > .checklist { margin: 0.15rem 0 0 1.5rem; }
    ${scope} .checklist > .check-plain { list-style-type: disc; margin-left: 1.25rem; padding: 0.15rem 0; }
    ${scope} .check-ol > .check-plain { list-style-type: decimal; }
    ${scope} .check-mark { flex: none; font-weight: 700; font-variant-numeric: tabular-nums; }
    /* Child combinators: a row's colours come from its OWN state, never from a
       parent row it is nested in (a parent's todo text colour sits on its
       .check-text, not on the <li> that also holds the child rows; a flat row
       carries a .check-text too, in the same colour as its <li>). */
    ${scope} .check-done > .check-mark { color: var(--ink-success); }
    ${scope} .check-todo > .check-mark { color: var(--text-muted); }
    ${scope} .check-todo:not(.check-parent), ${scope} .check-todo > .check-text { color: var(--text-muted); }
    ${scope} .annotated-code {
      margin: 1.2rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      overflow: hidden;
      background: var(--bg-surface);
    }
    ${scope} .annotated-code-file {
      padding: 0.45rem 0.9rem;
      font-family: var(--mono, ui-monospace, monospace);
      font-size: max(0.8em, var(--box-text-least, 0px));
      color: var(--accent-light);
      background: var(--bg-inset);
      border-bottom: 1px solid var(--border-secondary);
    }
    ${scope} .annotated-code-panel pre { margin: 0; border-radius: 0; }
    ${scope} .annotated-code-notes {
      padding: 0.6rem 0.9rem;
      font-size: 0.9em;
      color: var(--text-muted);
      border-top: 1px solid var(--border-secondary);
    }
    ${scope} .annotated-code-notes > :first-child { margin-top: 0; }
    ${scope} .annotated-code-notes > :last-child { margin-bottom: 0; }
    ${scope} .code-tabs {
      margin: 1.2rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      overflow: hidden;
      background: var(--bg-surface);
    }
    ${scope} .code-tabs-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.15rem;
      padding: 0.3rem 0.3rem 0;
      background: var(--bg-inset);
      border-bottom: 1px solid var(--border-secondary);
    }
    ${scope} .code-tabs-tab {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--text-muted);
      font: inherit;
      font-size: 0.85em;
      padding: 0.4rem 0.8rem;
      border-radius: 6px 6px 0 0;
      cursor: pointer;
    }
    ${scope} .code-tabs-tab:hover { color: var(--text-primary); }
    ${scope} .code-tabs-tab.is-active {
      color: var(--accent-light);
      background: var(--bg-surface);
      font-weight: 600;
    }
    /* The server marks the first panel .is-active, so it shows before (and
     * without) the client enhancer; the enhancer moves .is-active on tab click. */
    ${scope} .code-tabs-panel { display: none; }
    ${scope} .code-tabs-panel.is-active { display: block; }
    ${scope} .code-tabs-panel pre { margin: 0.6rem; }
    ${scope} .code-tabs-fallback { margin: 1.2rem 0; }
    ${scope} .code-tab-standalone {
      margin: 1.2rem 0;
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      overflow: hidden;
      background: var(--bg-surface);
    }
    ${scope} .code-tab-label {
      padding: 0.4rem 0.8rem;
      font-size: max(0.8em, var(--box-text-least, 0px));
      font-weight: 600;
      color: var(--accent-light);
      background: var(--bg-inset);
      border-bottom: 1px solid var(--border-secondary);
    }
    ${scope} .code-tab-standalone pre { margin: 0.6rem; }

    /* ── Fact-check annotation ──────────────────────────────────────────────
       A marked passage carries a verdict-tinted underline and a chip at its end.
       The underline is a border-bottom rather than text-decoration so it survives
       a wrapped passage cleanly, and the tint is deliberately faint on ok — the
       article must still read as prose, not as a highlighted textbook. */
    ${scope} .fc-mark { border-bottom: 1px dotted var(--border-secondary); }
    ${scope} .fc-mark-ok { border-bottom-color: color-mix(in srgb, var(--status-success) 55%, transparent); }
    ${scope} .fc-mark-warn { border-bottom-color: var(--status-warning); }
    ${scope} .fc-mark-bad {
      border-bottom-color: var(--status-error);
      background: color-mix(in srgb, var(--status-error) 10%, transparent);
    }
    ${scope} .fc-mark-unknown { border-bottom-style: dashed; }
    /* A Fact tag owning its whole line is claimed by the BLOCK parser, so it can't
       carry the inline underline (a border under a block spans the full column and
       reads as a rule). It gets a left rail in the same verdict colour instead —
       the mark must stay visible in both forms, or a fully-wrapped paragraph would
       silently look unchecked. */
    ${scope} .fc-mark-block {
      display: block;
      border-bottom: 0;
      border-left: 2px solid var(--border-secondary);
      padding-left: 0.7rem;
      margin: 0.5rem 0;
    }
    ${scope} .fc-mark-block.fc-mark-ok { border-left-color: color-mix(in srgb, var(--status-success) 55%, transparent); }
    ${scope} .fc-mark-block.fc-mark-warn { border-left-color: var(--status-warning); }
    ${scope} .fc-mark-block.fc-mark-bad { border-left-color: var(--status-error); }

    ${scope} .fc-chip {
      appearance: none;
      display: inline-flex;
      align-items: center;
      vertical-align: baseline;
      margin-left: 0.25em;
      padding: 0 0.45em;
      height: 1.15em;
      border-radius: 999px;
      border: 1px solid transparent;
      background: transparent;
      font: inherit;
      font-size: max(0.75em, var(--box-text-least, 0px));
      font-weight: 700;
      line-height: 1;
      cursor: pointer;
      font-variant-numeric: tabular-nums;
      /* The chip is chrome, not prose: its glyph and its visually-hidden label
         must stay out of a copied paragraph and out of the reader's
         Explain-selection payload (which reads the selection's text). The same
         hazard covers the reader layer's toolbar and its cloned evidence card —
         see the matching rules in factcheckReaderCss below. */
      -webkit-user-select: none;
      user-select: none;
    }
    /* The label is for assistive tech only — the glyph carries it visually. Not
       display:none, which would remove it from the accessibility tree too. */
    ${scope} .fc-chip-label {
      position: absolute;
      width: 1px; height: 1px;
      margin: -1px; padding: 0; border: 0;
      overflow: hidden; clip-path: inset(50%); white-space: nowrap;
    }
    ${scope} .fc-chip-ok {
      color: var(--ink-success);
      background: color-mix(in srgb, var(--status-success) 16%, transparent);
      border-color: color-mix(in srgb, var(--status-success) 40%, transparent);
    }
    ${scope} .fc-chip-warn {
      color: var(--ink-warning);
      background: color-mix(in srgb, var(--status-warning) 18%, transparent);
      border-color: var(--status-warning);
    }
    ${scope} .fc-chip-bad {
      color: var(--ink-error);
      background: color-mix(in srgb, var(--status-error) 18%, transparent);
      border-color: var(--status-error);
    }
    ${scope} .fc-chip-unknown { color: var(--text-muted); border-color: var(--border-secondary); }
    ${scope} .fc-chip:hover { filter: brightness(1.25); }
    ${scope} .fc-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    ${scope} .fc-chip[aria-expanded="true"] { outline: 2px solid color-mix(in srgb, var(--accent) 60%, transparent); }

    /* The appendix: one collapsed summary line by default. */
    ${scope} .fc-block {
      margin: 1.5rem 0 0;
      border: 1px solid var(--border-secondary);
      border-radius: 10px;
      background: var(--bg-surface);
    }
    ${scope} .fc-strip {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      flex-wrap: wrap;
      padding: 0.55rem 0.9rem;
      cursor: pointer;
      font-size: 0.9em;
      color: var(--text-muted);
      border-radius: 10px;
    }
    ${scope} .fc-strip-lead b { color: var(--text-primary); }
    ${scope} .fc-count {
      display: inline-flex;
      align-items: center;
      gap: 0.3em;
      padding: 0.1em 0.6em;
      border-radius: 999px;
      border: 1px solid var(--border-secondary);
      font-size: max(0.85em, var(--box-text-least, 0px));
      font-weight: 600;
    }
    ${scope} .fc-count-ok { border-color: var(--status-success); color: var(--ink-success); }
    ${scope} .fc-count-warn { border-color: var(--status-warning); color: var(--ink-warning); }
    ${scope} .fc-count-bad { border-color: var(--status-error); color: var(--ink-error); }
    ${scope} .fc-block-body {
      padding: 0.2rem 1rem 0.9rem;
      border-top: 1px solid var(--border-secondary);
      font-size: 0.95em;
    }
    ${scope} .fc-claim { padding: 0.5rem 0 0.6rem; }
    ${scope} .fc-claim + .fc-claim { border-top: 1px solid var(--border-primary); }
    ${scope} .fc-claim > :first-child { margin-top: 0.4rem; }
  `;
}

/**
 * Reader-only: the answer card's composer, answers and log fold (answer cards
 * PR 3). Only the wiki reader's client injects this chrome, so chat and
 * `/research` never ship it. Text sits on --text-primary or --text-soft; each
 * tint carries --text-primary, pinned at 4.5:1 in `e2e/wiki-answer-card.spec.ts`.
 */
export function questionReaderCss(scope: string): string {
  return `
    ${scope} .q-answered .q-state { background: var(--tint-warning); }
    ${scope} .q-copied .q-state { background: var(--tint-neutral); }
    ${scope} .q-new {
      font-size: 0.8em; padding: 0 0.5rem; border-radius: 999px; color: var(--text-primary);
      background: var(--tint-warning); border: 1px solid var(--status-warning);
    }
    ${scope} .q-answers { display: grid; gap: 0.4rem; margin-top: 0.6rem; }
    ${scope} .q-answer {
      padding: 0.5rem 0.7rem; border-radius: 8px; background: var(--bg-panel);
      border: 1px dashed var(--border-secondary);
    }
    ${scope} .q-by {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.4rem;
      font-size: 0.85em; color: var(--text-soft);
    }
    /* A part carries its own leading separator, so a wrap never strands a "·". */
    ${scope} .q-by > .q-time, ${scope} .q-by > .q-edited, ${scope} .q-by > .q-changed { white-space: nowrap; }
    /* The answer predates the question's current wording: muted, the q-by line's own ink. */
    ${scope} .q-changed { font-style: italic; }
    ${scope} .q-author { color: var(--text-primary); font-weight: 600; }
    ${scope} .q-asked, ${scope} .q-pick {
      display: inline-block; padding: 0 0.45rem; border-radius: 999px; font-size: 0.85em; color: var(--text-primary);
    }
    ${scope} .q-asked-yes { background: var(--tint-success); }
    /* "not asked" is a fact, not an alert: no fill, so it reads apart from
       the Answered pill and the "N new" badge (both --tint-warning). */
    ${scope} .q-asked-no {
      background: transparent; color: var(--text-soft); border: 1px dashed var(--border-secondary);
    }
    /* An author's group (WIKI_ANSWER_GROUPS): muted, a fact about the author. */
    ${scope} .q-group {
      display: inline-block; padding: 0 0.4rem; border-radius: 4px; font-size: 0.8em;
      background: var(--tint-neutral); color: var(--text-soft);
    }
    ${scope} .q-group-label {
      position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0;
      overflow: hidden; clip-path: inset(50%); white-space: nowrap;
    }
    ${scope} .q-pick { background: var(--tint-info); font-weight: 600; margin: 0.3rem 0.4rem 0 0; }
    /* A choice the question no longer offers: no fill, dashed, and said in words. */
    ${scope} .q-pick-gone { background: transparent; border: 1px dashed var(--border-secondary); }
    ${scope} .q-pick-gone-note { font-weight: 400; color: var(--text-soft); }
    ${scope} .q-answer-body { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 0.3rem; }
    ${scope} .q-redacted { color: var(--text-soft); font-style: italic; }
    ${scope} .q-log { margin-top: 0.4rem; }
    ${scope} .q-log > summary { cursor: pointer; font-size: 0.85em; color: var(--text-soft); }
    ${scope} .q-log-item { margin: 0.4rem 0 0; padding-left: 0.6rem; border-left: 2px solid var(--border-secondary); }
    ${scope} section.question[tabindex]:focus:not(:focus-visible) { outline: none; }
    ${scope} .q-edit, ${scope} .q-cancel, ${scope} .q-retry, ${scope} .q-clear-choice,
    ${scope} .q-redact, ${scope} .q-redact-no {
      font: inherit; font-size: 0.95em; padding: 0 0.55rem; border-radius: 6px; cursor: pointer;
      background: transparent; color: var(--text-primary); border: 1px solid var(--border-secondary);
    }
    ${scope} .q-edit:hover, ${scope} .q-cancel:hover, ${scope} .q-retry:hover, ${scope} .q-clear-choice:hover,
    ${scope} .q-redact:hover, ${scope} .q-redact-no:hover {
      border-color: var(--accent);
    }
    ${scope} .q-redact-confirm {
      display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem 0.5rem; margin-top: 0.35rem;
      padding: 0.3rem 0.6rem; border-radius: 6px; font-size: 0.85em; color: var(--text-primary);
      background: var(--tint-error); border-left: 3px solid var(--status-error);
    }
    ${scope} .q-redact-yes {
      font: inherit; font-weight: 600; padding: 0 0.6rem; border-radius: 6px; cursor: pointer;
      background: transparent; color: var(--text-primary); border: 1px solid var(--status-error);
    }
    ${scope} .q-redact-yes:disabled, ${scope} .q-redact-no:disabled { opacity: 0.6; cursor: default; }
    /* On the error tint --border-secondary is ~1.1:1; --text-soft reads at 3:1+ in both themes. */
    ${scope} .q-redact-confirm .q-redact-no:not(:hover) { border-color: var(--text-soft); }
    ${scope} .q-clear-choice[hidden] { display: none; }
    ${scope} .q-retry { margin-left: 0.4rem; }
    ${scope} .q-composer { margin-top: 0.6rem; }
    ${scope} .q-choices { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-bottom: 0.4rem; }
    ${scope} .q-choice {
      display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.2rem 0.6rem; border-radius: 8px;
      cursor: pointer; background: var(--bg-panel); color: var(--text-primary); border: 1px solid var(--border-secondary);
    }
    ${scope} .q-choice:has(input:checked) { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
    ${scope} .q-text {
      display: block; width: 100%; box-sizing: border-box; min-height: 4.5rem; resize: vertical;
      padding: 0.5rem 0.6rem; border-radius: 8px; font: inherit; line-height: 1.45;
      background: var(--bg-panel); color: var(--text-primary); border: 1px solid var(--border-secondary);
    }
    ${scope} .q-text:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
    ${scope} .q-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.4rem; }
    ${scope} .q-save {
      font: inherit; font-weight: 600; padding: 0.3rem 0.9rem; border-radius: 7px; border: none; cursor: pointer;
      background: var(--accent-hover); color: var(--on-accent);
    }
    ${scope} .q-save:disabled { opacity: 0.5; cursor: default; }
    ${scope} .q-count { margin-left: auto; font-size: 0.8em; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${scope} .q-count-over { color: var(--text-primary); background: var(--tint-error); padding: 0 0.4rem; border-radius: 4px; }
    ${scope} .q-over { font-size: 0.85em; margin: 0.35rem 0 0; color: var(--text-primary); }
    ${scope} .q-over[hidden] { display: none; }
    ${scope} .q-msg { font-size: 0.85em; margin: 0.5rem 0 0; padding: 0.3rem 0.6rem; border-radius: 6px; color: var(--text-primary); }
    ${scope} .q-msg-error { background: var(--tint-error); border-left: 3px solid var(--status-error); }
    ${scope} .q-msg-warn { background: var(--tint-warning); border-left: 3px solid var(--status-warning); }
  `;
}

/**
 * CSS for the /wiki reader's fact-check INTERACTION layer — the toolbar
 * `wiki-factcheck-reader.ts` inserts above the article, the evidence card a chip
 * expands, and the layer-off state its toggle flips.
 *
 * Deliberately NOT part of `componentBlockCss`: nothing client-side inserts a
 * toolbar or a card in web chat or the /research answer pane, so shipping these
 * rules there was dead weight. The shared `.fc-mark`/`.fc-chip`/`.fc-block`
 * rules stay above — those markup shapes DO render in every scope.
 */
export function factcheckReaderCss(scope: string): string {
  return `
    ${scope} .fc-toolbar {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      flex-wrap: wrap;
      margin: 0 0 1.1rem;
      padding: 0.45rem 0.85rem;
      border: 1px solid var(--border-secondary);
      border-radius: 10px;
      background: var(--bg-surface);
      font-size: 0.9em;
      color: var(--text-muted);
      /* Same hazard as the chip: the toolbar is chrome, so its date and counts
         must never enter a copied paragraph or the Explain-selection payload. */
      -webkit-user-select: none;
      user-select: none;
    }
    ${scope} .fc-toolbar-summary { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
    ${scope} .fc-toolbar-toggle {
      margin-left: auto;
      appearance: none;
      font: inherit;
      font-size: 0.9em;
      cursor: pointer;
      padding: 0.15em 0.7em;
      border-radius: 999px;
      border: 1px solid var(--border-secondary);
      background: transparent;
      color: var(--text-muted);
    }
    ${scope} .fc-toolbar-toggle:hover { color: var(--text-primary); border-color: var(--accent); }
    ${scope} .fc-toolbar-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

    /* Layer OFF — the whole point of the toggle is that the article reads clean
       underneath, so the tints go transparent (never a layout-shifting border
       removal) and the chrome hides outright. */
    ${scope}.fc-off .fc-mark { border-bottom-color: transparent; background: transparent; }
    ${scope}.fc-off .fc-mark-block { border-left-color: transparent; }
    ${scope}.fc-off .fc-chip,
    ${scope}.fc-off .fc-block,
    ${scope}.fc-off .fc-toolbar-summary,
    ${scope}.fc-off .fc-card { display: none; }

    ${scope} .fc-card {
      position: relative;
      margin: 0.6rem 0 1.1rem;
      padding: 0.15rem 2.3rem 0.4rem 0.9rem;
      border: 1px solid var(--border-secondary);
      border-left: 3px solid var(--border-secondary);
      border-radius: 8px;
      background: var(--bg-surface);
      font-size: 0.95em;
      /* Cloned evidence — the appendix already carries it once. A card sitting
         mid-article must not smuggle itself into a copy or an Explain selection. */
      -webkit-user-select: none;
      user-select: none;
    }
    /* The rail carries the claim's own verdict, so an open card reads as part of
       the mark it belongs to rather than as a generic accent panel. */
    ${scope} .fc-card-ok { border-left-color: color-mix(in srgb, var(--status-success) 55%, transparent); }
    ${scope} .fc-card-warn { border-left-color: var(--status-warning); }
    ${scope} .fc-card-bad { border-left-color: var(--status-error); }
    ${scope} .fc-card-unknown { border-left-color: var(--border-secondary); }
    ${scope} .fc-card .fc-claim { padding-top: 0; }
    ${scope} .fc-card-close {
      position: absolute;
      top: 0.4rem;
      right: 0.5rem;
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--text-muted);
      font: inherit;
      font-size: 0.95em;
      line-height: 1;
      cursor: pointer;
      padding: 0.2rem 0.35rem;
      border-radius: 6px;
    }
    ${scope} .fc-card-close:hover { color: var(--text-primary); }
    ${scope} .fc-card-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  `;
}

/**
 * Reader-only: `<StatusRows view="tiles">` (`statusRowsHtml`, `web-format.ts`),
 * which only the reader's page render (`views: true`) draws. The rows markup
 * stays; each `sr-row` becomes a tile — the label, the first segment
 * (`sr-big`) as the big value, the rest as the note. The separator after the
 * big value stays in the flow at font-size 0: taken out of the flow, it turns a
 * selection's text into `3 points\n·to …`, which Explain cannot locate. The
 * full-width inline-block keeps that text ` · `, as in the rows view. Theme
 * tokens only; tones are the state pills' (`sr-good` …) tint and text pairs.
 */
export function statusTilesCss(scope: string): string {
  return `
    ${scope} .sr-tiles .sr-grid {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: 0.5rem;
      padding: 0; border: 0; background: none; align-items: stretch;
    }
    ${scope} .sr-tiles .sr-row {
      display: flex; flex-direction: column; gap: 0.15rem; min-width: 0; overflow-wrap: anywhere;
      padding: 0.55rem 0.75rem; border: 1px solid var(--border-secondary); border-radius: 9px; background: var(--bg-surface);
    }
    ${scope} .sr-tiles .sr-value { font-size: 0.85em; color: var(--text-soft); }
    ${scope} .sr-tiles .sr-big {
      display: inline-block; width: 100%; font-size: 1.55rem; line-height: 1.2; font-weight: 650; color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    ${scope} .sr-tiles .sr-big + .sr-sep { font-size: 0; }
    /* A pill in the big value wraps inside its tile instead of running under the next one. */
    ${scope} .sr-tiles .sr-big .sr-state { display: inline-block; max-width: 100%; white-space: normal; border-radius: 0.5em; }
    /* On a tinted tile the pill's own tint can match it: outline it in its ink. */
    ${scope} .sr-tiles [class*="sr-tone-"] .sr-state { border-color: currentColor; }
    ${scope} .sr-tiles .sr-tone-good { background: var(--tint-success); }
    ${scope} .sr-tiles .sr-tone-good .sr-big { color: var(--tone-good); }
    ${scope} .sr-tiles .sr-tone-warn { background: var(--tint-warning); }
    ${scope} .sr-tiles .sr-tone-warn .sr-big { color: var(--tone-warn); }
    ${scope} .sr-tiles .sr-tone-info { background: var(--tint-info); }
    ${scope} .sr-tiles .sr-tone-info .sr-big { color: var(--tone-info); }
    ${scope} .sr-tiles .sr-tone-muted { background: var(--tint-neutral); }
    ${scope} .sr-tiles .sr-tone-muted .sr-big { color: var(--text-soft); }
  `;
}

/**
 * Reader-only: the decision chain view and the PR strip (`decision-views.ts`).
 * Only the wiki reader renders them (`views: true`), so chat and `/research`
 * never ship these rules. Theme tokens only. Each view is its own size
 * container (`dc-view`): the rail and chat panes narrow the article, not the
 * viewport, so the one-block-per-chain form follows the view's own width.
 */
export function decisionViewsCss(scope: string): string {
  return `
    ${scope} .dc-view {
      margin: 0.8rem 0 1rem; padding: 0.6rem 0.8rem; border-radius: 8px; max-width: 100%;
      box-sizing: border-box; background: var(--bg-panel); border: 1px solid var(--border-primary);
      container: dc-view / inline-size;
    }
    ${scope} .dc-title { font-size: 0.8em; font-weight: 600; color: var(--text-soft); margin-bottom: 0.4rem; }
    ${scope} .qg-count { font-weight: 500; color: var(--text-muted); margin-left: 0.35em; }
    ${scope} .qg-row { display: grid; grid-template-columns: 2.6em minmax(0, 1fr); gap: 0.1rem 0.5rem; padding: 0.35rem 0.1rem; border-top: 1px solid color-mix(in srgb, var(--border-primary) 60%, transparent); }
    ${scope} .qg-rows > .qg-row:first-child { border-top: 0; }
    ${scope} .qg-id { font-weight: 700; font-size: 0.85em; padding-top: 0.08em; }
    ${scope} .qg-id a { color: inherit; text-decoration: none; }
    ${scope} .qg-id a:hover { text-decoration: underline; }
    ${scope} .qg-open .qg-id { color: var(--ink-warning); }
    ${scope} .qg-done .qg-id { color: var(--ink-success); }
    ${scope} .qg-q { line-height: 1.35; overflow-wrap: anywhere; }
    ${scope} .qg-a { grid-column: 2; color: var(--text-soft); line-height: 1.35; font-size: 0.94em; overflow-wrap: anywhere; }
    ${scope} .qg-chip { display: inline-block; font-size: 0.82em; font-weight: 700; padding: 0 0.4em; border-radius: 4px; margin-right: 0.35em; white-space: nowrap; }
    ${scope} .qg-chip a { color: inherit; text-decoration: none; }
    ${scope} .qg-chip a:hover { text-decoration: underline; }
    ${scope} .qg-chip-done { color: var(--ink-success); background: color-mix(in srgb, var(--status-success) 14%, transparent); }
    ${scope} .qg-chip-open { color: var(--ink-warning); background: color-mix(in srgb, var(--status-warning) 15%, transparent); }
    ${scope} .qg-chip-reversed { text-decoration: line-through; color: var(--text-muted); background: color-mix(in srgb, var(--text-muted) 14%, transparent); }
    ${scope} .qg-reversed { font-style: normal; font-weight: 600; color: var(--text-muted); }
    ${scope} .qg-who { color: var(--text-muted); }
    ${scope} .qg-card { color: var(--accent-light); }
    ${scope} .qg-more { border-top: 1px solid color-mix(in srgb, var(--border-primary) 60%, transparent); }
    ${scope} .qg-settled > summary { cursor: pointer; margin-bottom: 0; }
    ${scope} .qg-settled[open] > summary { margin-bottom: 0.4rem; }
    ${scope} .qg-more > summary { cursor: pointer; padding: 0.35rem 0.1rem; color: var(--text-soft); font-size: 0.9em; }
    /* «Hva som er bestemt» (decidedViewHtml): id · sentence · who and when. */
    ${scope} .dw-row { display: grid; grid-template-columns: 2.6em minmax(0, 1fr) auto; gap: 0.1rem 0.6rem; padding: 0.3rem 0.1rem; border-top: 1px solid color-mix(in srgb, var(--border-primary) 60%, transparent); }
    ${scope} .dw-rows > .dw-row:first-child { border-top: 0; }
    ${scope} .dw-id { font-weight: 700; font-size: 0.85em; padding-top: 0.08em; }
    ${scope} .dw-id .dc-go { margin-left: 0; color: inherit; text-decoration: none; }
    ${scope} .dw-id .dc-go:hover { text-decoration: underline; }
    ${scope} .dw-text { line-height: 1.35; overflow-wrap: anywhere; }
    ${scope} .dw-when { color: var(--text-muted); font-size: 0.85em; white-space: nowrap; padding-top: 0.1em; }
    ${scope} .dw-more { border-top: 1px solid color-mix(in srgb, var(--border-primary) 60%, transparent); }
    ${scope} .dw-more > summary { cursor: pointer; padding: 0.35rem 0.1rem; color: var(--text-soft); font-size: 0.9em; }

    /* Each chain is one bordered tile, its chips wrapping inline in order
       (questions → decision → outputs) with the arrows kept, and the tiles
       wrap into a grid (D10 in mimir plans/muninn-wiki-effort-line-and-page-chain)
       rather than one chain per line across the whole view. Tiles keep their
       own height (align-items: start), so one tile's popover band does not
       stretch its grid-row neighbours. */
    ${scope} .dc-rows {
      display: grid; gap: 0.45rem; font-size: 0.85em; align-items: start;
      grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr));
    }
    ${scope} .dc-row {
      display: flex; flex-wrap: wrap; align-items: center; align-content: flex-start; gap: 0.25rem 0.3rem; min-width: 0;
      padding: 0.3rem 0.45rem; border: 1px solid var(--border-secondary); border-radius: 6px;
      position: relative; --dc-pop-h: calc(4lh + 0.8rem + 2px);
    }
    ${scope} .dc-qs, ${scope} .dc-dec, ${scope} .dc-outs { display: contents; }
    /* A tile with an open node reserves a band under its chips for the
       popover, so the tiles below move down instead of being covered. */
    ${scope} .dc-row:has(.dc-node[open]) { padding-bottom: calc(var(--dc-pop-h) + 0.6rem); }
    ${scope} .dc-arrow { color: var(--text-soft); }
    ${scope} .dc-node { display: inline-block; }
    ${scope} .dc-node > summary {
      list-style: none; cursor: pointer; padding: 0 0.45rem; border-radius: 999px;
      color: var(--text-primary); background: var(--tint-neutral); border: 1px solid var(--border-secondary);
    }
    ${scope} .dc-node > summary::-webkit-details-marker { display: none; }
    ${scope} .dc-node.dc-d > summary { background: var(--tint-info); border-color: var(--status-info); font-weight: 600; }
    ${scope} .dc-node.dc-struck > summary { text-decoration: line-through; background: transparent; }
    ${scope} .dc-node > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    /* In its tile's band: the chip keeps its size and place, and the tile's
       width bounds the popover. A longer text scrolls inside the band. */
    ${scope} .dc-pop {
      position: absolute; left: 0.3rem; bottom: 0.3rem; box-sizing: border-box; width: calc(100% - 0.6rem);
      height: var(--dc-pop-h); overflow-y: auto; padding: 0.4rem 0.6rem; border-radius: 6px;
      background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border-primary);
      overflow-wrap: anywhere;
    }
    ${scope} .dc-go { display: inline-block; margin-left: 0.3rem; color: var(--accent); }
    ${scope} .dc-snudd {
      padding: 0 0.4rem; border-radius: 4px; font-size: 0.85em; color: var(--text-primary);
      background: var(--tint-warning); border: 1px solid var(--status-warning);
    }
    ${scope} .dc-by { font-size: 0.85em; color: var(--text-soft); }
    ${scope} .dc-out, ${scope} .dc-pr {
      display: inline-block; padding: 0 0.4rem; border-radius: 4px; color: var(--text-primary);
      border: 1px solid var(--border-secondary); background: var(--tint-neutral); white-space: nowrap;
    }
    ${scope} .dc-out.dc-prose { border-style: dashed; }
    /* Before the state rules: a swatch takes its state's fill and border as a square does. */
    ${scope} .dc-sw { display: inline-block; width: 0.8rem; height: 0.8rem; border-radius: 3px; border: 1px solid var(--border-secondary); }
    ${scope} .dc-s-merged { background: var(--tint-success); border-color: var(--status-success); }
    ${scope} .dc-s-open, ${scope} .dc-s-measurement { background: var(--tint-info); border-color: var(--status-info); }
    ${scope} .dc-s-planned, ${scope} .dc-s-not-started, ${scope} .dc-s-optional { background: transparent; border-style: dashed; }
    ${scope} .dc-s-blocked { background: var(--tint-warning); border-color: var(--status-warning); }
    ${scope} .dc-s-dropped, ${scope} .dc-s-closed { background: var(--tint-error); border-color: var(--status-error); text-decoration: line-through; }
    ${scope} .dc-s-unknown { background: transparent; border-style: dotted; color: var(--text-soft); }
    ${scope} .dc-track { display: flex; flex-wrap: wrap; gap: 0.5rem 0.9rem; }
    ${scope} .dc-phase { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
    ${scope} .dc-ph { font-size: 0.8em; color: var(--text-soft); }
    ${scope} .dc-prs { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    ${scope} .dc-pr { font-size: 0.8em; min-width: 1.6rem; text-align: center; }
    ${scope} .dc-legend { display: flex; flex-wrap: wrap; gap: 0.3rem 0.8rem; margin-top: 0.5rem; font-size: 0.8em; color: var(--text-soft); }
    ${scope} .dc-key { display: inline-flex; align-items: center; gap: 0.3rem; }
    /* Narrow: the tile grid is one column on its own (min(15rem, 100%)). */
    @container dc-view (max-width: 30rem) {
      ${scope} .dw-row { grid-template-columns: 2.6em minmax(0, 1fr); }
      ${scope} .dw-when { grid-column: 2; white-space: normal; }
    }
  `;
}

/** The reader's `<Chart>` view (`src/format/chart-view.ts`): theme tokens; the
 *  pressed button draws `--on-accent` (white in both bases) on `--accent-hover`.
 *  In chart mode the table is visually hidden, not removed, so a screen
 *  reader and a selection still reach it; a peek card shows it plainly. */
export function chartViewCss(scope: string): string {
  const live = `${scope} .vc:not(.wiki-ref-peek *)`;
  return `
    ${scope} .vc {
      position: relative; margin: 0.8rem 0 1rem; padding: 0.6rem 0.8rem; border-radius: 8px; max-width: 100%;
      box-sizing: border-box; background: var(--bg-panel); border: 1px solid var(--border-primary);
      container: vc / inline-size;
    }
    ${scope} .vc-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.4rem 0.8rem; margin-bottom: 0.5rem; }
    ${scope} .vc-caption { font-weight: 600; color: var(--text-primary); }
    ${scope} .vc-ctl { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    ${scope} .vc-group { display: inline-flex; }
    ${scope} .vc-btn {
      font: inherit; font-size: 0.8em; padding: 0.15rem 0.6rem; cursor: pointer;
      color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--text-muted); border-radius: 0;
    }
    ${scope} .vc-btn + .vc-btn { border-inline-start-width: 0; }
    ${scope} .vc-btn:first-child { border-start-start-radius: 6px; border-end-start-radius: 6px; }
    ${scope} .vc-btn:last-child { border-start-end-radius: 6px; border-end-end-radius: 6px; }
    ${scope} .vc-btn[aria-pressed="true"] { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    ${scope} .vc-btn:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; }
    ${scope} .vc-rows { display: grid; grid-template-columns: minmax(6rem, max-content) minmax(8rem, 1fr) minmax(0, max-content); gap: 0.35rem 0.7rem; align-items: center; }
    ${scope} .vc-row { display: contents; }
    ${scope} .vc-lab { color: var(--text-primary); min-width: 0; overflow-wrap: anywhere; }
    ${scope} .vc-num .dc-go { margin-left: 0; }
    ${scope} .vc-bar { display: block; min-width: 0; }
    ${scope} .vc-num { font-size: 0.85em; color: var(--text-soft); font-variant-numeric: tabular-nums; min-width: 0; }
    ${scope} .vc-svg { display: block; width: 100%; height: 1.1rem; overflow: visible; }
    ${scope} .vc-track { fill: none; stroke: var(--text-faint); stroke-width: 1px; }
    ${scope} .vc-value { fill: var(--accent); }
    ${scope} .vc-band { fill: var(--tone-warn); }
    ${scope} .vc-hold { fill: none; stroke: var(--accent); stroke-width: 1.5px; stroke-dasharray: 3 2; }
    ${scope} .vc-target { stroke: var(--text-primary); stroke-width: 2px; }
    ${scope} .vc-mark { stroke: var(--status-magenta); stroke-width: 2px; stroke-dasharray: 2 1; }
    ${scope} .vc-zero { stroke: var(--text-secondary); stroke-width: 1px; }
    ${scope} .vc-point { stroke: var(--accent); stroke-width: 3px; }
    ${scope} .vc-span { stroke: var(--accent); stroke-width: 8px; }
    ${scope} .vc-rule { grid-column: 1 / -1; border-top: 1px solid var(--text-faint); }
    ${scope} .vc-total { font-weight: 600; }
    ${scope} .vc-gap { color: var(--tone-warn); }
    ${scope} .vc-verdict { display: block; font-weight: 600; }
    ${scope} .vc-ok { color: var(--tone-good); }
    ${scope} .vc-miss { color: var(--tone-err); }
    ${scope} .vc-pill { display: inline-block; margin-inline-start: 0.35rem; padding: 0 0.35rem; border: 1px solid; border-radius: 4px; font-size: 0.75em; }
    ${scope} .vc-d1 { padding-inline-start: 0.8rem; }
    ${scope} .vc-d2 { padding-inline-start: 1.6rem; }
    ${scope} .vc-d3 { padding-inline-start: 2.4rem; }
    ${scope} .vc-d4 { padding-inline-start: 3.2rem; }
    ${scope} .vc-steps { display: grid; grid-template-columns: max-content minmax(0, 1fr); grid-template-rows: 9rem auto; column-gap: 0.4rem; }
    ${scope} .vc-yaxis { position: relative; font-size: 0.75em; color: var(--text-soft); min-width: 2.5rem; }
    ${scope} .vc-ylab { position: absolute; inset-inline-end: 0; transform: translateY(-50%); white-space: nowrap; font-variant-numeric: tabular-nums; }
    ${scope} .vc-area { min-width: 0; border-inline-start: 1px solid var(--text-faint); border-block-end: 1px solid var(--text-faint); }
    ${scope} .vc-area .vc-svg { height: 100%; }
    ${scope} .vc-xaxis { grid-column: 2; position: relative; height: 1.4em; font-size: 0.75em; color: var(--text-soft); }
    ${scope} .vc-xlab { position: absolute; top: 0.15em; transform: translateX(-50%); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; }
    ${scope} .vc-xfirst { transform: none; text-align: start; }
    ${scope} .vc-xlast { transform: translateX(-100%); text-align: end; }
    ${scope} .vc-xcap { grid-column: 2; font-size: 0.75em; color: var(--text-soft); text-align: center; overflow-wrap: break-word; }
    ${scope} .vc-line { fill: none; stroke-width: 2px; stroke-linejoin: round; }
    ${scope} .vc-ref { stroke: var(--text-secondary); stroke-width: 1px; stroke-dasharray: 4 3; }
    ${scope} .vc-s0 .vc-line { stroke: var(--accent); }
    ${scope} .vc-s1 .vc-line { stroke: var(--status-magenta); stroke-dasharray: 6 3; }
    ${scope} .vc-s2 .vc-line { stroke: var(--status-cyan); stroke-dasharray: 2 2; }
    ${scope} .vc-s3 .vc-line { stroke: var(--tone-warn); stroke-dasharray: 8 3 2 3; }
    ${scope} .vc-s4 .vc-line { stroke: var(--tone-good); stroke-dasharray: 12 4; }
    ${scope} .vc-s5 .vc-line { stroke: var(--text-secondary); }
    ${scope} .vc-legend { display: flex; flex-wrap: wrap; gap: 0.3rem 0.9rem; margin-top: 0.5rem; font-size: 0.8em; color: var(--text-soft); }
    ${scope} .vc-key { display: inline-flex; align-items: center; gap: 0.3rem; }
    ${scope} .vc-sw { display: inline-block; width: 0.9rem; height: 0.6rem; box-sizing: border-box; }
    ${scope} .vc-k-value { background: var(--accent); }
    ${scope} .vc-k-band { background: var(--tone-warn); }
    ${scope} .vc-k-hold { border: 1.5px dashed var(--accent); }
    ${scope} .vc-k-target { width: 2px; height: 0.9rem; background: var(--text-primary); }
    ${scope} .vc-k-mark { width: 2px; height: 0.9rem; background: var(--status-magenta); }
    ${scope} .vc-k-ref { height: 0; border-top: 1px dashed var(--text-secondary); }
    ${scope} .vc-sw-line { width: 1.2rem; height: 0.4rem; }
    ${scope} .vc-sw-line .vc-line { stroke-dasharray: none; }
    ${scope} .vc-s1 .vc-sw-line .vc-line { stroke-dasharray: 4 2; }
    ${scope} .vc-s2 .vc-sw-line .vc-line { stroke-dasharray: 2 2; }
    ${scope} .vc-s3 .vc-sw-line .vc-line, ${scope} .vc-s4 .vc-sw-line .vc-line { stroke-dasharray: 6 2; }
    ${scope} .vc-notes { margin: 0.5rem 0 0; padding-inline-start: 1.1rem; font-size: 0.8em; color: var(--text-soft); }
    ${scope} .vc-table table { margin: 0.4rem 0 0; }
    /* Chart mode on screen: the table is there for a screen reader and a selection,
       and it shows while a link in it has keyboard focus. */
    @media screen {
      ${live}:not(.vc-mode-table) > .vc-table:not(:focus-within) {
        position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
        clip-path: inset(50%); white-space: nowrap; border: 0;
      }
    }
    ${live}.vc-mode-table > .vc-plot, ${live}.vc-mode-table > .vc-legend, ${live}.vc-mode-table .vc-variants { display: none; }
    ${scope} .vc-plot[hidden] { display: none; }
    @container vc (max-width: 34rem) {
      ${scope} .vc-rows { grid-template-columns: minmax(0, 1fr); gap: 0.1rem; }
      ${scope} .vc-row { display: block; margin-bottom: 0.45rem; }
      ${scope} .vc-lab, ${scope} .vc-num { display: block; }
    }
    @media print {
      ${scope} .vc > .vc-plot, ${scope} .vc > .vc-legend, ${scope} .vc-ctl { display: none; }
    }
    @media (forced-colors: active) {
      /* \`.vc .vc-line\` matches the \`.vc-sN .vc-line\` series rules' specificity and comes later. */
      ${scope} .vc-track, ${scope} .vc-hold { stroke: CanvasText; }
      ${scope} .vc-value { fill: Highlight; }
      ${scope} .vc-point, ${scope} .vc-span { stroke: Highlight; }
      ${scope} .vc-rule { border-top-color: CanvasText; }
      ${scope} .vc-band { fill: CanvasText; }
      ${scope} .vc-target, ${scope} .vc-mark, ${scope} .vc-ref, ${scope} .vc-zero, ${scope} .vc .vc-line { stroke: CanvasText; }
      ${scope} .vc-sw { forced-color-adjust: none; background: CanvasText; }
      ${scope} .vc-k-value { background: Highlight; }
      ${scope} .vc-k-hold { background: Canvas; border-color: CanvasText; }
      ${scope} .vc-k-ref { background: none; border-top-color: CanvasText; }
      ${scope} .vc-btn[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
    }
  `;
}

/** The picture of a question card's answers (`question-table-view.ts`): boxes on
 *  one grid, so a row is level across the boxes of a line, at least 150 px each,
 *  wrapping to a new line when they do not fit. A package (`qp`) has its answers
 *  as such boxes, then a list of rows to tick and the box with their sum. The
 *  frame, the toggle and the hidden table are `chartViewCss`'s. */
export function questionTableCss(scope: string): string {
  return `
    ${scope} .qt-boxes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); gap: 0.6rem; }
    ${scope} .qt-box {
      display: grid; grid-row: span var(--qt-rows); grid-template-rows: subgrid; row-gap: 0.45rem; align-content: start;
      min-width: 0; box-sizing: border-box; padding: 0.55rem 0.7rem 0.65rem; border-radius: 8px; overflow-wrap: anywhere;
      color: var(--text-primary); background: var(--bg-surface); border: 2px solid var(--border-secondary);
    }
    ${scope} .qt-before { border-style: dashed; border-color: var(--text-muted); background: transparent; }
    ${scope} .qt-other { background: transparent; border-width: 1px; }
    ${scope} .qt-name { font-weight: 600; }
    ${scope} .qt-pick {
      font: inherit; font-weight: 600; text-align: start; padding: 0; margin: 0; border: 0; border-radius: 4px;
      background: none; color: inherit; overflow-wrap: anywhere;
    }
    ${scope} .qt-pick:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${scope} .qt-tags { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    ${scope} .qt-tags:not(:has(> :not([hidden]))) { display: none; }
    ${scope} .qt-tag, ${scope} .qt-changed {
      display: inline-block; padding: 0 0.4rem; border-radius: 4px; font-size: 0.78em; color: var(--text-primary);
    }
    ${scope} .qt-tag { margin-top: 0.25rem; }
    ${scope} .qt-tag[hidden], ${scope} .qt-hint[hidden] { display: none; }
    ${scope} .qt-rec { background: var(--tint-success); }
    ${scope} .qt-you { background: var(--accent-hover); color: var(--on-accent); font-weight: 600; }
    ${scope} .qt-row { min-width: 0; font-size: 0.92em; line-height: 1.4; }
    ${scope} .qt-what { display: block; font-size: 0.85em; color: var(--text-soft); }
    ${scope} .qt-changed { background: var(--tint-warning); border: 1px solid var(--status-warning); font-weight: 600; }
    ${scope} .qt-chosen { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
    ${scope} .qt-live .qt-answer:has(> .qt-top > .qt-pick:not(:disabled)), ${scope} .qt-live .qt-pick:not(:disabled) { cursor: pointer; }
    ${scope} .qt-live .qt-answer:has(> .qt-top > .qt-pick:not(:disabled)):hover { border-color: var(--accent); }
    ${scope} .qt-hint { margin: 0.6rem 0 0; font-size: 0.85em; color: var(--text-soft); }
    ${scope} .qp-rows { margin: 0.7rem 0; border: 1px solid var(--border-secondary); border-radius: 8px; background: var(--bg-surface); overflow: hidden; }
    ${scope} .qp-row {
      display: grid; grid-template-columns: 1.3rem minmax(0, 1fr) auto; gap: 0.1rem 0.6rem; align-items: start;
      padding: 0.45rem 0.7rem; line-height: 1.4; overflow-wrap: anywhere; color: var(--text-primary);
    }
    ${scope} .qp-row + .qp-row { border-top: 1px solid var(--border-secondary); }
    ${scope} .qp-name { grid-column: 2; min-width: 0; }
    ${scope} .qp-price { grid-column: 3; text-align: end; max-width: 12rem; font-variant-numeric: tabular-nums; }
    ${scope} .qp-more { grid-column: 2 / -1; display: flex; flex-wrap: wrap; gap: 0.1rem 1rem; font-size: 0.9em; }
    ${scope} .qp-cell { min-width: 0; }
    ${scope} .qp-cell > .qt-what { display: inline; font-size: 1em; }
    ${scope} .qp-total { background: var(--bg-panel); }
    /* The scroll margin holds the focus ring. */
    ${scope} .qp-tick {
      grid-column: 1; scroll-margin: 5px; width: 1.25rem; height: 1.25rem; margin: 0.08rem 0 0; padding: 0; box-sizing: border-box; border-radius: 4px;
      font: inherit; font-size: 0.85em; line-height: 1; color: var(--on-accent); background: var(--bg-panel); border: 2px solid var(--text-faint);
    }
    ${scope} .qp-tick[aria-pressed="true"] { background: var(--accent-hover); border-color: var(--accent-hover); }
    ${scope} .qp-tick[aria-pressed="true"]::before { content: "✓"; }
    ${scope} .qp-tick:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${scope} .qt-live .qp-row:has(> .qp-tick:not(:disabled)), ${scope} .qt-live .qp-tick:not(:disabled) { cursor: pointer; }
    ${scope} .qt-live .qp-row:has(> .qp-tick:not(:disabled)):hover { background: var(--tint-neutral); }
    ${scope} .qp-sum { padding: 0.55rem 0.7rem; border-radius: 8px; border: 2px solid var(--accent); color: var(--text-primary); overflow-wrap: anywhere; }
    ${scope} .qp-sum p { margin: 0; }
    ${scope} .qp-said { font-weight: 600; }
    ${scope} .qp-key { color: var(--text-soft); }
    ${scope} .qp-amount { font-size: 1.25em; font-variant-numeric: tabular-nums; }
    ${scope} .qp-out ul { display: inline; margin: 0; padding: 0; list-style: none; }
    ${scope} .qp-out li { display: inline; margin: 0; }
    ${scope} .qp-out li:not(:last-child)::after { content: " · "; color: var(--text-soft); }
    ${scope} .qp-needs { color: var(--text-primary); overflow-wrap: anywhere; }
    ${scope} .qp-needs p { margin: 0 0 0.5rem; padding: 0.35rem 0.7rem; border-left: 3px solid var(--status-warning); border-radius: 0 6px 6px 0; background: var(--tint-warning); }
    ${scope} .qp-add { font: inherit; font-size: 0.9em; padding: 0.1rem 0.6rem; border-radius: 6px; cursor: pointer; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--text-muted); }
    ${scope} .qp-add:focus-visible, ${scope} .qv-step:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${scope} .qv { margin-top: 1rem; padding-top: 0.7rem; border-top: 1px solid var(--border-secondary); color: var(--text-primary); }
    ${scope} .qv p { margin: 0; }
    ${scope} .qv [hidden] { display: none; }
    ${scope} .qv-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.2rem 1rem; }
    ${scope} .qv-title, ${scope} .qv-h { font-weight: 600; }
    ${scope} .qv-keys { display: flex; flex-wrap: wrap; gap: 0.1rem 0.9rem; font-size: 0.85em; color: var(--text-soft); }
    ${scope} .qv-dot { display: inline-block; width: 0.75rem; height: 0.75rem; box-sizing: border-box; border-radius: 3px; border: 2px solid var(--text-faint); vertical-align: -0.05rem; }
    /* Its own box scrolls sideways when the steps do not fit, never the page. The
       padding keeps a step's focus ring inside it, and the last column is the shadow's. */
    ${scope} .qv-strip {
      display: grid; grid-template-columns: minmax(min-content, max-content) repeat(var(--qv-n), minmax(6.2rem, 1fr)) 0.75rem;
      position: relative; isolation: isolate; column-gap: 0.35rem; margin: 0.5rem 0 0.7rem; padding: 0.3rem 0 0.5rem; overflow-x: auto; scroll-padding-left: 9rem; border-radius: 8px;
      background: var(--bg-surface); border: 1px solid var(--border-secondary);
    }
    ${scope} .qv-lane { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: stretch; padding: 0.35rem 0; }
    ${scope} .qv-lane + .qv-lane { border-top: 1px dashed var(--border-secondary); }
    /* The names stay while the steps scroll under them. Their column is never narrower than the longest word in one, up to the widest a name may be. */
    ${scope} .qv-who { position: sticky; left: 0; z-index: 3; grid-column: 1; grid-row: 1; align-content: center; box-sizing: border-box; min-width: 4.5rem; max-width: 8.5rem; margin: -0.3rem 0.75rem -0.3rem 0; padding: 0 0.4rem 0 0.6rem; background: var(--bg-surface); font-size: 0.85em; font-weight: 600; overflow-wrap: break-word; }
    /* An edge that hides steps is shaded, over the steps. Each lane's two shadows stay at the edges, and
       a plain cover scrolls with the steps: before the first and after the last it lies on the shadow. */
    ${scope} :is(.qv-lane, .qv-strip)::before, ${scope} :is(.qv-lane, .qv-strip)::after { content: ""; box-sizing: border-box; width: 0.75rem; pointer-events: none; }
    ${scope} .qv-lane::before, ${scope} .qv-lane::after { position: sticky; z-index: 1; grid-row: 1; margin: -0.35rem 0; background: linear-gradient(to left, color-mix(in srgb, var(--text-primary) 30%, transparent), transparent); }
    ${scope} .qv-lane::before { left: 0; grid-column: 1; width: auto; background: linear-gradient(to right, color-mix(in srgb, var(--text-primary) 30%, transparent), transparent) right / 0.75rem 100% no-repeat; }
    ${scope} .qv-lane::after { right: 0; grid-column: 1 / -1; justify-self: end; }
    ${scope} .qv-strip::before, ${scope} .qv-strip::after { position: absolute; z-index: 2; inset-block: 0; right: 0; background: var(--bg-surface); }
    ${scope} .qv-strip::before { grid-column: 1 / 2; }
    ${scope} .qv-strip::after { grid-column: -2 / -1; }
    ${scope} .qv-step {
      grid-row: 1; min-width: 0; box-sizing: border-box; padding: 0.3rem 0.45rem; border-radius: 6px; font-size: 0.85em; line-height: 1.3;
      overflow-wrap: break-word; border: 2px solid var(--text-faint); background: var(--bg-panel);
    }
    ${scope} .qv-on { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    ${scope} .qv-on :is(a, code) { color: inherit; background: none; }
    ${scope} .qv-changed { display: block; font-size: 0.85em; }
    ${scope} .qv-lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr)); gap: 0.7rem 1.2rem; }
    ${scope} .qv-n { font-weight: 400; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${scope} .qv-list ul { margin: 0.2rem 0 0; padding: 0; list-style: none; }
    ${scope} .qv-list li { margin: 0; padding: 0.3rem 0.45rem; border-radius: 6px; line-height: 1.4; overflow-wrap: anywhere; }
    ${scope} .qv-list li .qv-name { font-weight: 600; }
    ${scope} .qv-by { font-size: 0.85em; color: var(--text-soft); }
    ${scope} .qv-text { display: block; font-size: 0.92em; }
    ${scope} [data-qv-list="on"] .qv-was, ${scope} .qv-to { color: var(--text-soft); }
    ${scope} .qv-cause { color: var(--text-soft); }
    ${scope} .qv-unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: pre; }
    ${scope} .qv-list .qv-none { padding: 0.3rem 0.45rem; color: var(--text-soft); }
    ${scope} :is(.qp-row, .qv-list li).qv-lit { background: var(--tint-neutral); box-shadow: inset 3px 0 0 var(--accent); }
    ${scope} .qv-step.qv-lit { box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 4px var(--accent-light); }
    /* On a phone the two lists say it all. */
    @media (max-width: 480px) { ${scope} .qv-strip, ${scope} .qv-keys { display: none; } }
    @media (forced-colors: active) {
      ${scope} .qv-on { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
      ${scope} .qv-lit { outline: 2px solid Highlight; }
      ${scope} .qt-chosen { border-color: Highlight; }
      ${scope} .qp-tick[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
    }
  `;
}

/** The reader's `<PageChain>` path (`page-chain.ts`, painted by
 *  `wiki-page-chain.ts`): one dot per page on a line, coloured by its
 *  `plan_status` with the series bar's tokens (`.wiki-hc-cell`); the list it
 *  was painted from is hidden. Narrow, the path turns vertical. */
export function pageChainCss(scope: string): string {
  const s = scope;
  return `
    ${s} .page-chain.pc-painted > .pc-list { display: none; }
    ${s} .page-chain.pc-painted {
      padding: 0.6rem 0.8rem; border-radius: 8px; background: var(--bg-panel); border: 1px solid var(--border-primary);
      box-sizing: border-box; max-width: 100%;
    }
    ${s} .pc-path { container: pc-path / inline-size; }
    ${s} .pc-head { font-size: 0.85em; color: var(--text-secondary); margin-bottom: 0.5rem; overflow-wrap: anywhere; }
    ${s} .pc-track { list-style: none; margin: 0; padding: 0; display: flex; }
    ${s} .pc-stop {
      flex: 1 1 0; min-width: 0; position: relative; display: flex; flex-direction: column; align-items: center;
      text-align: center; padding: 0 0.2rem; font-size: 0.85em; line-height: 1.3; margin: 0;
    }
    ${s} .pc-stop::before {
      /* --text-disabled, not --border-secondary: that drew 1.34:1 on the dark panel; this clears 3:1 in every theme. */
      content: ""; position: absolute; top: calc(0.4rem - 1px); left: 0; right: 0; height: 2px; background: var(--text-disabled);
    }
    ${s} .pc-stop:first-child::before { left: 50%; }
    ${s} .pc-stop:last-child::before { right: 50%; }
    ${s} .pc-dot {
      position: relative; flex: none; width: 0.8rem; height: 0.8rem; border-radius: 50%; margin-bottom: 0.3rem;
      background: var(--text-faint);
    }
    ${s} .pc-stop.pc-s-in-flight > .pc-dot { background: var(--accent); }
    ${s} .pc-stop.pc-s-blocked > .pc-dot { background: var(--status-warning); }
    ${s} .pc-stop.pc-s-shipped > .pc-dot { background: var(--status-success); }
    ${s} .pc-stop.here > .pc-dot { outline: 2px solid var(--text-primary); outline-offset: 2px; }
    ${s} .pc-label { overflow-wrap: anywhere; color: var(--text-primary); }
    ${s} a.pc-label { color: var(--accent-light); }
    ${s} .pc-stop.here > .pc-label { font-weight: 600; }
    ${s} .pc-stop.pc-missing > .pc-label { color: var(--text-muted); }
    ${s} .pc-date { color: var(--text-muted); font-size: 0.9em; }
    ${s} .pc-here { color: var(--text-secondary); font-size: 0.85em; font-style: italic; }
    @container pc-path (max-width: 34rem) {
      ${s} .pc-track { flex-direction: column; }
      /* Vertical: the dot alone in column 1, label, date and «denne siden»
         stacked in column 2. The dot sits in row 1, so row 1 is at least its
         height and the date (row 2) starts below the dot's bottom. Stops
         abut (padding, no gap), so the connector is one unbroken line. */
      ${s} .pc-stop {
        display: grid; grid-template-columns: 1rem minmax(0, 1fr); column-gap: 0.4rem; align-items: start;
        text-align: left; padding: 0 0 0.35rem 0;
      }
      ${s} .pc-stop:last-child { padding-bottom: 0; }
      ${s} .pc-stop > * { grid-column: 2; }
      /* start, not the default stretch: the label's underline and click target end with its text. */
      ${s} .pc-stop > .pc-label { grid-row: 1; justify-self: start; }
      ${s} .pc-stop > .pc-dot { grid-column: 1; grid-row: 1; justify-self: center; margin: 0.2rem 0 0; }
      ${s} .pc-stop::before { top: 0; bottom: 0; left: calc(0.5rem - 1px); right: auto; width: 2px; height: auto; }
      ${s} .pc-stop:first-child::before { top: 0.6rem; left: calc(0.5rem - 1px); }
      ${s} .pc-stop:last-child::before { bottom: auto; height: 0.6rem; right: auto; }
    }
  `;
}

/** The reader's `<RuleTree>` view (`src/format/rule-tree-view.ts`): theme
 *  tokens; the picked chip draws `--on-accent` (white in both bases) on
 *  `--accent-hover`, as Chart's pressed button does. The picker shows once
 *  `wiki-visuals.ts` has put `rt-js` on the document root; a picked case dims
 *  every row off its path with a muted ink and a dashed border, never with
 *  opacity alone. */
export function ruleTreeCss(scope: string): string {
  const s = scope;
  return `
    ${s} .rt {
      margin: 0.8rem 0 1rem; padding: 0.6rem 0.8rem; border-radius: 8px; max-width: 100%; box-sizing: border-box;
      background: var(--bg-panel); border: 1px solid var(--border-primary); container: rt / inline-size;
    }
    ${s} .rt-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.4rem 0.8rem; margin-bottom: 0.5rem; }
    ${s} .rt-title { margin: 0; font-weight: 600; color: var(--text-primary); min-width: 0; overflow-wrap: anywhere; }
    ${s} .rt-pick { display: none; align-items: center; gap: 0.4rem; font-size: 0.85em; color: var(--text-secondary); max-width: 100%; }
    .rt-js ${s} .rt-pick { display: inline-flex; }
    ${s} .rt-select {
      font: inherit; min-width: 0; max-width: 100%; padding: 0.1rem 0.3rem; border-radius: 6px;
      color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--text-muted);
    }
    ${s} .rt-select:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; }
    /* Heard on a pick, never seen: the tree on screen already shows the path. */
    ${s} .rt-live { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
    ${s} .rt-korts { flex-basis: 100%; margin: 0; font-size: 0.85em; color: var(--text-secondary); }
    ${s} .rt-kort { display: block; overflow-wrap: anywhere; }
    ${s} .rt-kort[hidden] { display: none; }
    ${s} .rt-list { list-style: none; margin: 0; padding: 0; }
    ${s} ol.rt-list { list-style: decimal inside; }
    ${s} .rt-list .rt-list { margin-inline-start: 0.55rem; padding-inline-start: 0.9rem; border-inline-start: 1px solid var(--text-faint); }
    ${s} .rt-node { position: relative; margin: 0.3rem 0; }
    ${s} .rt-list .rt-list > .rt-node::before {
      content: ""; position: absolute; inset-inline-start: -0.9rem; top: 0.8em; width: 0.7rem; border-top: 1px solid var(--text-faint);
    }
    ${s} .rt-row {
      display: inline-block; max-width: 100%; box-sizing: border-box; padding: 0.1rem 0.45rem; border-radius: 6px;
      border: 1px solid transparent; color: var(--text-primary); overflow-wrap: anywhere;
    }
    ${s} .rt-edge { color: var(--text-secondary); }
    ${s} .rt-leaf > .rt-row { border-color: var(--text-faint); border-inline-start-width: 4px; background: var(--bg-surface); }
    ${s} .rt-tone-good > .rt-row { border-inline-start-color: var(--tone-good); background: var(--tint-success); }
    ${s} .rt-tone-warn > .rt-row { border-inline-start-color: var(--tone-warn); background: var(--tint-warning); }
    ${s} .rt-tone-info > .rt-row { border-inline-start-color: var(--tone-info); background: var(--tint-info); }
    ${s} .rt-tone-muted > .rt-row { border-inline-start-color: var(--text-soft); background: var(--tint-neutral); }
    ${s} .rt-case { display: inline-block; max-width: 100%; padding: 0 0.3rem; border: 1px solid var(--text-faint); border-radius: 4px; font-size: 0.85em; }
    /* The pick is screen-only: print shows the tree unpicked, as it hides the picker. */
    @media not print {
      ${s} .rt-picked .rt-off > .rt-row { color: var(--text-soft); border-style: dashed; background: none; }
      ${s} .rt-picked .rt-off > .rt-row .rt-edge { color: var(--text-soft); }
      ${s} .rt-picked .rt-on > .rt-row { font-weight: 600; border-block-color: var(--accent); border-inline-end-color: var(--accent); }
      ${s} .rt-picked .rt-on:not(.rt-leaf) > .rt-row { border-inline-start-color: var(--accent); }
      ${s} .rt-case.rt-hit { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
      /* A case id the reader links to its board row keeps the chip's ink. */
      ${s} .rt-case.rt-hit a { color: inherit; }
    }
    @container rt (max-width: 26rem) {
      ${s} .rt-list .rt-list { margin-inline-start: 0.3rem; padding-inline-start: 0.6rem; }
      ${s} .rt-list .rt-list > .rt-node::before { inset-inline-start: -0.6rem; width: 0.45rem; }
    }
    @media print {
      ${s} .rt-pick, .rt-js ${s} .rt-pick, ${s} .rt-korts, ${s} .rt-live { display: none; }
    }
    @media (forced-colors: active) {
      ${s} .rt-leaf > .rt-row, ${s} .rt-case { border-color: CanvasText; }
      ${s} .rt-list .rt-list, ${s} .rt-list .rt-list > .rt-node::before { border-color: CanvasText; }
      ${s} .rt-picked .rt-off > .rt-row, ${s} .rt-picked .rt-off > .rt-row .rt-edge { color: GrayText; border-color: GrayText; }
      ${s} .rt-picked .rt-on > .rt-row, ${s} .rt-picked .rt-on:not(.rt-leaf) > .rt-row { border-color: Highlight; }
      ${s} .rt-case.rt-hit { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
    }
  `;
}

/** `<Glossary>` term marks on the wiki reader (`glossary-view.ts`). The
 *  definition shows on hover and on keyboard focus; Escape hides it
 *  (`gl-dismissed`, `wiki-visuals.ts`). `placeGlossaryTip` in `wiki-visuals.ts`
 *  keeps it inside the pane that clips it and opens it above the term
 *  (`gl-above`) near the pane's foot. Theme tokens, except the tip's
 *  `box-shadow` rgba (the theme has no shadow token). */
export function glossaryCss(scope: string): string {
  const s = scope;
  return `
    ${s} .gl-mark { position: relative; }
    ${s} .gl-term {
      text-decoration: underline dotted var(--text-secondary); text-decoration-thickness: 1px; text-underline-offset: 0.2em;
      cursor: help; border-radius: 3px;
    }
    ${s} .gl-term:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; }
    ${s} .gl-tip {
      display: none; position: absolute; z-index: 20; inset-block-start: calc(100% + 0.25rem); inset-inline-start: 0;
      width: max-content; max-width: min(22rem, calc(100vw - 2rem)); box-sizing: border-box; padding: 0.4rem 0.6rem;
      border-radius: 6px; border: 1px solid var(--text-muted); background: var(--bg-surface); color: var(--text-primary);
      font-size: 0.85rem; font-weight: 400; font-style: normal; line-height: 1.4; white-space: normal; overflow-wrap: anywhere;
      text-align: start; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
      -webkit-user-select: none; user-select: none; /* an open definition stays out of a selection and a copy */
    }
    /* The gap is part of the tip, so the pointer crosses it without leaving the mark (WCAG 1.4.13). */
    ${s} .gl-tip::before { content: ""; position: absolute; inset-inline: -1px; inset-block-end: 100%; block-size: calc(0.25rem + 2px); }
    ${s} .gl-above > .gl-tip { inset-block-start: auto; inset-block-end: calc(100% + 0.25rem); }
    ${s} .gl-above > .gl-tip::before { inset-block-end: auto; inset-block-start: 100%; }
    ${s} .gl-tip-term { font-weight: 600; }
    ${s} .gl-mark:not(.gl-dismissed):hover > .gl-tip,
    ${s} .gl-mark:not(.gl-dismissed):focus-within > .gl-tip { display: block; }
    @media print {
      /* !important: an open tip (hover or focus) out-specifies any print selector. */
      ${s} .gl-tip { display: none !important; }
      ${s} .gl-term, ${s} .gl-term:focus-visible { text-decoration: none; outline: none; }
    }
    @media (forced-colors: active) {
      ${s} .gl-term { text-decoration-color: CanvasText; }
      ${s} .gl-tip { border-color: CanvasText; }
    }
  `;
}

/** `<CaseBoard view="dots">` on the wiki reader (`case-dots-view.ts`): one
 *  square per case, tinted like its status pill, with the status glyph inside,
 *  so colour is never the only cue. Shown once `wiki-visuals.ts` has put
 *  `rt-js` on the root, so a page without the script has no dead buttons. */
export function caseDotsCss(scope: string): string {
  const s = scope;
  return `
    ${s} .cb-dots { display: none; margin-block: 0.5rem 0.75rem; container: cb-dots / inline-size; }
    .rt-js ${s} .cb-dots { display: block; }
    ${s} .cb-dots-group { display: grid; grid-template-columns: minmax(5rem, 8rem) minmax(0, 1fr); align-items: start; column-gap: 0.5rem; margin-block-end: 0.35rem; }
    ${s} .cb-dots-label { font-size: 0.8rem; color: var(--text-soft); line-height: 1.6rem; overflow-wrap: anywhere; }
    ${s} .cb-dots-row { display: flex; flex-wrap: wrap; gap: 0.25rem; min-inline-size: 0; }
    ${s} .cb-dot {
      inline-size: 1.6rem; block-size: 1.6rem; padding: 0; border-radius: 4px; cursor: pointer;
      border: 1px solid currentColor; font: inherit; font-size: 0.8rem; line-height: 1;
      display: inline-flex; align-items: center; justify-content: center;
    }
    ${s} .cb-dot-hold { background: var(--tint-warning); color: var(--tone-warn); }
    ${s} .cb-dot-wait { background: var(--tint-info); color: var(--tone-info); }
    ${s} .cb-dot-wrong { background: var(--tint-error); color: var(--tone-err); }
    ${s} .cb-dot-none { background: var(--tint-neutral); color: var(--text-soft); }
    ${s} .cb-dot-ok { background: var(--tint-success); color: var(--tone-good); }
    ${s} .cb-dot-unknown { background: var(--bg-surface); color: var(--text-secondary); border-style: dashed; }
    ${s} .cb-dot:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    ${s} .cb-dot[aria-pressed="true"] { border-width: 2px; box-shadow: 0 0 0 2px var(--text-primary); }
    @container cb-dots (max-width: 26rem) {
      ${s} .cb-dots-group { grid-template-columns: minmax(0, 1fr); }
    }
    ${s} .cb-dots-say { margin: 0.25rem 0 0; min-block-size: 1.2em; font-size: 0.85rem; color: var(--text-primary); overflow-wrap: anywhere; }
    @media print {
      ${s} .cb-dots, .rt-js ${s} .cb-dots { display: none; }
    }
    @media (forced-colors: active) {
      ${s} .cb-dot { border-color: ButtonText; color: ButtonText; background: ButtonFace; }
      ${s} .cb-dot[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; box-shadow: none; }
    }
  `;
}

/** The reader's timeline lanes (`timeline-lanes.ts`), inside the decision
 *  views' `.dc-view` box: a label column and one track per lane over a shared
 *  axis. Each lane's mark has its own shape as well as its colour. */
export function timelineLanesCss(scope: string): string {
  const s = `${scope} .tl-lanes`;
  return `
    ${s} { --tll-label: 8rem; }
    ${s} .tll-lane { display: grid; grid-template-columns: var(--tll-label) minmax(0, 1fr); align-items: center; column-gap: 0.75rem; min-block-size: 1.6rem; }
    ${s} .tll-label { font-size: 0.8rem; color: var(--text-secondary); overflow-wrap: anywhere; }
    ${s} .tll-track { position: relative; list-style: none; margin: 0; margin-inline: 0.5rem; padding: 0; block-size: 1.4rem; border-block-end: 1px dashed var(--border-secondary); }
    /* A zero-width box at the day, its content centred and overflowing both ways: centred in ltr and rtl alike. */
    ${s} .tll-mark { position: absolute; inset-block-start: 50%; inline-size: 0; display: flex; justify-content: center; align-items: center; gap: 0.15rem; transform: translateY(-50%); margin: 0; }
    ${s} .tll-dot { display: inline-block; flex: none; inline-size: 0.7rem; block-size: 0.7rem; border: 1px solid var(--bg-panel); }
    ${s} .tll-decisions .tll-dot { border-radius: 50%; background: var(--accent-light); }
    ${s} .tll-queries .tll-dot { border-radius: 1px; background: var(--tone-info); }
    ${s} .tll-timeline .tll-dot { transform: rotate(45deg); background: var(--tone-warn); }
    ${s} .tll-n { font-size: 0.7rem; color: var(--text-secondary); }
    ${s} .tll-say { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    ${s} .tll-axis { display: flex; justify-content: space-between; margin-inline-start: calc(var(--tll-label) + 0.75rem); font-size: 0.75rem; color: var(--text-soft); margin-block-start: 0.2rem; }
    @container dc-view (max-width: 28rem) {
      ${s} .tll-lane { grid-template-columns: minmax(0, 1fr); }
      ${s} .tll-axis { margin-inline-start: 0; }
    }
    @media print {
      ${s} .tll-dot { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    }
    @media (forced-colors: active) {
      ${s} .tll-lane .tll-dot { forced-color-adjust: none; background: CanvasText; border-color: Canvas; }
      ${s} .tll-track { border-block-end-color: CanvasText; }
    }
  `;
}
