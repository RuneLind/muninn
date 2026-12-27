import { makeBundledClientScript } from "./components/bundle-browser-iife.ts";
import { LONGEST_QUESTION, searchSwitchHtml, searchSwitchStyles } from "./components/search-switch.ts";
import { SHARED_STYLES, renderNav } from "./shared-styles.ts";

const slidesClientScript = makeBundledClientScript("components/search-slides-browser.ts", import.meta.dir);

/** `/search/slides`: what stands on the slides of the saved videos. */
export async function renderSearchSlidesPage({ slides }: { slides: boolean }): Promise<string> {
  const body = slides
    ? `${searchSwitchHtml("slides")}
    <h2>Slides</h2>
    <p class="lead">What was on the screen in the videos you have saved, found by the words and figures written there.</p>
    <div class="find">
      <input id="q" type="search" placeholder="A word, a figure, a name on a slide" aria-label="Search the slides" maxlength="${LONGEST_QUESTION}" autocomplete="off" spellcheck="false">
      <div class="chips" id="chips" role="group" aria-label="Which slides"></div>
    </div>
    <p class="count" id="count" role="status">Reading the slides…</p>
    <div class="cards" id="cards"></div>
    <button class="more" id="more" type="button" hidden>Show more</button>
    <p class="elsewhere" id="elsewhere" hidden>This looks at the pictures only. <a></a></p>`
    : `<h2>Slides</h2>
    <p class="lead">No slides are kept on this machine. <a href="/search">Search the documents</a>.</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Muninn - Slides</title>
  <style>
    ${SHARED_STYLES}
    ${searchSwitchStyles()}
    ${pageStyles}
  </style>
</head>
<body>
  ${renderNav("search")}
  <main class="slides">
    ${body}
  </main>
  ${slides ? `<script>${await slidesClientScript()}</script>` : ""}
</body>
</html>`;
}

const pageStyles = `
    /* A card with the focus is scrolled clear of the field. Only then: with this room always there, the page jumps when somebody types in the field. */
    html:has(.card:focus) { scroll-padding-top: calc(var(--find-height) + 12px); }
    .slides { max-width: 1320px; margin: 0 auto; padding: 16px 24px 96px; }
    .slides h2 { font-size: 24px; font-weight: 650; letter-spacing: -.015em; color: var(--text-primary); margin-top: 18px; }
    .lead { font-size: 14px; line-height: 1.5; color: var(--text-muted); margin-top: 4px; }
    .slides p a { color: var(--accent-light); }
    .find { position: sticky; top: 0; z-index: 20; background: var(--bg-page); padding: 14px 0 10px; }
    .find input { width: 100%; font: inherit; font-size: 20px; padding: 13px 16px; border-radius: 12px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-primary); }
    .find input:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: transparent; }
    .find input::placeholder { color: var(--text-dim); }
    .find input::-webkit-search-cancel-button { filter: grayscale(1); }
    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 10px; min-height: 40px; }
    .chips button, .more { font: inherit; font-size: 13px; min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-secondary); cursor: pointer; }
    .chips button[aria-pressed="true"] { background: var(--text-primary); color: var(--bg-panel); border-color: var(--text-primary); }
    .chips button:not([aria-pressed="true"]):hover, .more:hover { background: var(--bg-surface); }
    .chips button:focus-visible, .more:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .chips small { font-size: 12px; margin-left: 2px; font-variant-numeric: tabular-nums; }
    .chips i { width: 1px; height: 18px; background: var(--border-secondary); margin: 0 4px; }
    .count { font-size: 14px; color: var(--text-muted); margin: 14px 0 12px; }
    .count b { color: var(--text-primary); }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 26px 20px; }
    .card { display: grid; gap: 6px; align-content: start; min-width: 0; text-decoration: none; color: inherit; overflow-wrap: anywhere; }
    .card:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: 8px; }
    .card b { font-size: 14px; line-height: 1.35; font-weight: 600; color: var(--text-primary); }
    .card span { font-size: 13px; line-height: 1.4; color: var(--text-muted); }
    .card .said { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .shot { position: relative; aspect-ratio: 16 / 9; background: var(--bg-deep); border-radius: 8px; overflow: hidden; }
    /* The edge lies on the picture: under it, a white slide has none. */
    .shot::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--border-secondary); pointer-events: none; }
    .card:hover .shot::after { box-shadow: inset 0 0 0 2px var(--accent); }
    .shot > div { position: absolute; inset: 0; margin: auto; }
    .shot img { display: block; width: 100%; height: 100%; }
    /* A ring, for a filled box would cover the word on a small picture. It lies on the picture, so its colours do not follow the theme: the light line shows on a dark slide, the dark ones on a light slide. */
    .shot mark { position: absolute; background: none; border-radius: 2px; margin: -2px; padding: 2px; box-sizing: content-box; box-shadow: 0 0 0 1px #1a1000, 0 0 0 3px #ffb000, 0 0 0 4px #1a1000; pointer-events: none; }
    /* In a low window the browser would keep these in place when more cards come, and go to the end of the page with them. */
    .more, .elsewhere { overflow-anchor: none; }
    .more { display: block; margin: 28px auto 0; border-radius: 8px; }
    .more[hidden] { display: none; }
    .elsewhere { margin-top: 34px; padding-top: 16px; border-top: 1px solid var(--border-secondary); font-size: 14px; line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    .elsewhere a { display: inline-flex; align-items: center; min-height: 40px; }
    @media (max-width: 720px) {
      .slides { padding: 14px 16px 96px; }
      .cards { grid-template-columns: minmax(0, 1fr); }
      .find input { font-size: 16px; }
      .chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin-right: -16px; padding: 3px 16px 3px 3px; }
      .chips > * { flex: none; }
    }
`;
