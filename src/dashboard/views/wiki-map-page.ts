import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { PAGE_MAP_PATH } from "../../wiki/work-map/page-map-types.ts";
import { pageMapShown } from "../page-map-shown.ts";
import { PAGE_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { REMEMBER_COUNT_OFF } from "./components/count-opening.ts";
import { escAttr, escHtml, escJsonScript } from "./components/escape.ts";
import { withWikiParam } from "./components/wiki-param.ts";
import { FIND_MOST } from "./page-map/map-find.ts";
import { pageMapClientScript } from "./page-map/page-map-client.ts";

/**
 * `/wiki/map?wiki=`: every page of a wiki on a drawn map. A shell; the browser
 * draws it from one `GET /api/wiki/page-map`, which the page asks for before
 * anything else. `refusal` is the page of a wiki with no map: only a way back.
 */
export async function renderWikiMapPage({ wiki, refusal }: { wiki: string; refusal?: string }): Promise<string> {
  const resolve = (name?: string) => resolveWikiRequest(getWikiRegistry(), name, undefined, process.env.WIKI_DIR);
  const known = !resolve(wiki).unknownWiki;
  // The menu's «Map» is the first wiki's: on another's it is a page to go to, and the header marks the wiki.
  const active = pageMapShown() && known && resolve(wiki).wiki === resolve().wiki ? "map" : "wiki";
  const reader = escAttr(known ? withWikiParam("/wiki", wiki) : "/wiki"), inWiki = wiki ? ` of ${escHtml(wiki)}` : "";
  // The header's «Wiki» leads to the wiki one looks at (`siteNavScript`), and an unknown one is no wiki.
  const names = known ? `<script>window.__WIKI_NAME__ = ${escJsonScript(wiki)}; window.__WIKI_ROOT__ = "";</script>` : "";
  const head = refusal
    ? names
    : `${names}<script>window.__PAGE_MAP__ = ${escJsonScript({ wiki })}; window.__PAGE_MAP__.asked = fetch(${escJsonScript(withWikiParam(PAGE_MAP_PATH, wiki))}); window.__PAGE_MAP__.asked.catch(function() {});</script>`;
  const main = refusal
    ? `<main class="pm-none"><h1>The map${inWiki}</h1><p>${escHtml(refusal)}</p><p><a href="${reader}">← Back to the wiki</a></p></main>`
    : `<main class="pm" id="map">
    <canvas id="mapCanvas" data-key="map" tabindex="0" role="application" aria-label="The map${inWiki}. The arrow keys move it, plus and minus zoom, zero shows it whole, and Enter opens the page nearest to the middle. The search and the lists have the same pages."></canvas>
    <p class="pm-said" id="mapSaid" role="status">Drawing the map…</p>
    <section class="pm-side" id="mapSide" data-over data-scroll="side" aria-label="Search and lists">
      <h1>The map</h1>
      <p class="pm-lead" id="mapLead"></p>
      <p class="pm-lead" id="mapWaiting"></p>
      <div class="pm-row"><input id="mapFind" data-key="box" type="search" placeholder="Search the map" aria-label="Find an area, a page or a subject" autocomplete="off" spellcheck="false" enterkeyhint="search" maxlength="${FIND_MOST}"><button type="button" class="pm-btn" id="mapLists" data-key="lists" aria-expanded="false" aria-controls="mapMore">Lists</button></div>
      <p class="pm-status" id="mapLost" role="status"></p>
      <p class="pm-status" id="mapHitsSaid" role="status"></p>
      <button type="button" class="pm-btn pm-inside" id="mapInside" data-key="inside" hidden>Search inside the pages</button>
      <ul class="pm-list" id="mapHits" data-scroll="hits" aria-label="Found" hidden></ul>
      <div class="pm-more" id="mapMore">
        <div class="pm-tabs" role="group" aria-label="Which list"><button type="button" data-tab="new" data-key="tab:new" aria-pressed="true">New in 14 days</button><button type="button" data-tab="areas" data-key="tab:areas" aria-pressed="false">Areas</button></div>
        <ul class="pm-list" id="mapNew" data-scroll="new" aria-label="New in 14 days"></ul>
        <ul class="pm-list" id="mapAreas" data-scroll="areas" aria-label="Areas" hidden></ul>
      </div>
      <div class="pm-foot">
        <p class="pm-key"><span><i class="pm-dot"></i>from one source</span><span><i class="pm-ring"></i>subject, person or product</span><span><i class="pm-dot pm-dot-new"></i>new</span></p>
        <p class="pm-made" id="mapMade"></p>
      </div>
    </section>
    <div class="pm-where" id="mapWhere" hidden></div>
    <div class="pm-numbers" id="mapNumbers" role="group" aria-label="The areas that stand as a number" hidden></div>
    <div class="pm-zoom" data-over role="group" aria-label="Zoom"><button type="button" class="pm-btn" data-zoom="1.6" data-key="zoom:in" aria-label="Zoom in">+</button><button type="button" class="pm-btn" data-zoom="0.625" data-key="zoom:out" aria-label="Zoom out">−</button><button type="button" class="pm-btn" data-zoom="0" data-key="zoom:whole">Whole map</button></div>
    <aside class="pm-card" id="mapCard" data-over aria-labelledby="mapCardName" hidden></aside>
  </main>
  <script>${await pageMapClientScript()}</script>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script>${REMEMBER_COUNT_OFF}</script>${head}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Map — ${wiki ? `${escHtml(wiki)} — ` : ""}Muninn</title>
  <style>
    ${SHARED_STYLES}
    ${STYLES}
  </style>
  <style id="mapInks"></style>
</head>
<body>
  ${renderNav(active)}
  ${main}
</body>
</html>`;
}

const STYLES = `
    /* Which of the two sets of land colours: the canvas asks for it (page-map-browser.ts). */
    :root { --pm-dark: 1; }
    @media (prefers-color-scheme: light) { :root { --pm-dark: 0; } }
    html[data-theme="dark"] { --pm-dark: 1; }
    html[data-theme="light"] { --pm-dark: 0; }

    .pm-none { max-width: 640px; margin: 0 auto; padding: 32px 24px; line-height: 1.5; }
    .pm-none h1 { ${PAGE_TITLE} margin-bottom: 8px; }
    .pm-none p { margin-bottom: 12px; }
    .pm-none a { color: var(--accent-light); }
    @media (max-width: 700px) { .pm-none { max-width: none; padding-inline: 16px; } }
    @media (pointer: coarse) { .pm-none a { display: inline-flex; align-items: center; min-height: 44px; } }

    body:has(> .pm) { overflow: hidden; }
    /* Its own layer: nothing in it lies over the header's menu. */
    .pm { position: relative; isolation: isolate; height: calc(100dvh - var(--header-h)); overflow: hidden; overscroll-behavior: none; font-size: 14px; line-height: 1.45; }
    .pm [hidden] { display: none !important; }
    .pm canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; outline-offset: -3px; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    .pm canvas.pm-over { cursor: pointer; }
    .pm canvas.pm-drag { cursor: grabbing; }
    /* What has the focus is marked when the keys were used last, and only then (map-used.ts): a browser's own rule marks a tap on the map and not a card that opens. */
    .pm :focus { outline: none; }
    .pm[data-keys] :focus { outline: 2px solid var(--accent); }
    .pm :is(button, a, summary) { outline-offset: -2px; }
    .pm[data-keys] :is(button, a, summary, h2):focus { border-radius: 6px; }
    .pm-said { position: absolute; inset: 40% 24px auto; text-align: center; color: var(--text-muted); }
    /* Until the map has come the panel would be empty. */
    .pm:not(.pm-ready) > :not(canvas, .pm-said) { visibility: hidden; }

    /* Where the panels lie and how large they are is said in map-layout.ts, which the drawing goes by too. */
    .pm-side, .pm-card, .pm-where, .pm-numbers { position: absolute; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 12px; }
    .pm-side { display: flex; flex-direction: column; padding: 16px 12px 10px; }
    .pm-side > *, .pm-more > .pm-tabs { flex: none; }
    .pm-side h1 { ${PAGE_TITLE} margin: 0 4px 4px; }
    .pm-lead { margin: 0 4px 2px; text-wrap: balance; color: var(--text-secondary); }
    .pm-lead:empty { display: none; }
    .pm-row { display: flex; gap: 8px; margin: 10px 4px 0; }
    .pm-row input { flex: 1; min-width: 0; height: 40px; padding: 0 12px; font: inherit; font-size: 14px; color: var(--text-primary); background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 8px; }
    .pm-row input::-webkit-search-cancel-button { filter: grayscale(1); }
    .pm:not([data-folded]) #mapLists { display: none; }
    .pm-btn { height: 36px; min-width: 36px; padding: 0 12px; font: inherit; font-size: 13px; font-weight: 600; color: var(--text-primary); background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px; cursor: pointer; }
    .pm-btn:hover { background: var(--bg-surface); }
    .pm-inside { align-self: flex-start; margin: 0 4px 6px; }
    /* Never taken away, or a screen reader would not hear its first text. */
    .pm-status { padding: 0 8px; font-size: 13px; color: var(--text-muted); }
    .pm-status:not(:empty) { padding: 8px; }

    .pm-tabs { display: flex; gap: 2px; margin: 10px 4px 0; border-bottom: 1px solid var(--border-primary); }
    .pm-tabs button { font: inherit; font-size: 13px; font-weight: 600; padding: 7px 8px; color: var(--text-muted); background: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer; }
    .pm-tabs button:hover { color: var(--text-primary); }
    .pm-tabs button[aria-pressed="true"] { color: var(--text-primary); border-color: var(--accent); }
    .pm-side > .pm-more { flex: 0 1 auto; display: flex; flex-direction: column; min-height: 0; }
    .pm-side .pm-list { overflow-y: auto; overscroll-behavior: contain; min-height: 0; padding: 4px 0; }
    .pm-side > .pm-list { flex: 0 1 auto; }
    .pm-list { list-style: none; }
    .pm-list li { display: flex; align-items: flex-start; border-radius: 6px; }
    .pm-list li:has(button:hover) { background: var(--bg-hover); }
    .pm-list li:has([aria-pressed="true"]) { background: color-mix(in srgb, var(--accent) 14%, transparent); }
    .pm-list button { flex: 1; min-width: 0; display: flex; gap: 8px; align-items: baseline; padding: 6px 8px; font: inherit; text-align: left; color: var(--text-secondary); background: none; border: 0; cursor: pointer; }
    .pm-list button:hover { color: var(--text-primary); }
    .pm-list button span { flex: 1; min-width: 0; overflow-wrap: break-word; }
    .pm-list button > b:not(.pm-no) { font-weight: 600; color: var(--text-primary); font-variant-numeric: tabular-nums; }
    .pm-list small { display: block; margin-top: 2px; font-size: 12px; color: var(--text-muted); }
    .pm-list .pm-day { padding: 10px 8px 2px; font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .pm-read { font-style: normal; }
    .pm-list button:has(.pm-read) > span { color: var(--text-muted); }
    .pm-new a { flex: none; padding: 6px 8px; font-size: 13px; color: var(--accent-light); text-decoration: none; }
    .pm-new a:hover { text-decoration: underline; }
    /* An area's number, the same round mark as on the map. */
    .pm-no { flex: none; display: inline-block; min-width: 17px; height: 17px; margin-right: 6px; font-size: 10.5px; font-weight: 700; line-height: 17px; text-align: center; vertical-align: 1px; font-variant-numeric: tabular-nums; color: var(--pm-page); border-radius: 50%; }
    :is(.pm-list, .pm-numbers) button > .pm-no { margin-right: 0; }
    .pm-note { padding: 8px; font-size: 13px; color: var(--text-muted); }
    .pm-foot { margin: 6px 4px 0; padding-top: 8px; border-top: 1px solid var(--border-primary); font-size: 12px; color: var(--text-muted); }
    .pm-key { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-bottom: 4px; }
    .pm-key span { display: inline-flex; align-items: center; gap: 6px; }
    .pm-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-muted); }
    .pm-ring { width: 11px; height: 11px; border-radius: 50%; border: 2px solid var(--text-muted); }
    .pm-dot-new { width: 8px; height: 8px; margin: 0 3px; background: var(--pm-new); box-shadow: 0 0 0 3px var(--pm-glow); }

    .pm-where { padding: 5px 12px; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
    .pm-numbers { display: grid; padding: 3px 4px; }
    .pm-numbers button { min-width: 0; display: flex; align-items: center; gap: 6px; padding: 0 5px; font: inherit; line-height: 1.15; text-align: left; color: var(--text-secondary); background: none; border: 0; cursor: pointer; }
    .pm-numbers button:hover { color: var(--text-primary); }
    .pm-numbers span { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--pm-lines); overflow-wrap: break-word; }
    .pm-zoom { position: absolute; display: flex; gap: 6px; }
    .pm-zoom .pm-btn:not(:last-child) { padding: 0; font-size: 16px; }

    /* What scrolls is inside, so the button to close it stays in sight. */
    .pm-card { display: flex; flex-direction: column; overflow: hidden; }
    .pm-scroll { flex: 0 1 auto; min-height: 0; padding: 14px 16px 12px; overflow-y: auto; overscroll-behavior: contain; }
    .pm-scroll { outline-offset: -3px; }
    .pm-card img { display: block; width: 100%; margin-bottom: 10px; aspect-ratio: 16 / 9; object-fit: cover; object-position: top; border-radius: 8px; background: var(--bg-inset); }
    .pm-card p { margin-bottom: 10px; }
    /* Two lines, so that the sentence in place of the first lines moves nothing. */
    .pm-card [data-late] { display: flow-root; min-height: 2.9em; }
    .pm-card [data-late] > :last-child { margin-bottom: 0; }
    .pm-card h2 { margin: 0 40px 6px 0; font-size: 17px; font-weight: 650; line-height: 1.3; color: var(--text-primary); overflow-wrap: break-word; outline-offset: 3px; }
    .pm-card h3 { margin: 14px 0 2px; font-size: 13px; font-weight: 600; color: var(--text-muted); }
    .pm-card .pm-list { margin: 0 -8px; }
    .pm-small { font-size: 13px; color: var(--text-muted); }
    .pm-card h2 + .pm-small { margin-right: 40px; }
    .pm-isnew { color: var(--text-primary); }
    .pm-isnew::before { content: ""; display: inline-block; width: 7px; height: 7px; margin: 0 5px 1px 2px; border-radius: 50%; background: var(--pm-new); }
    .pm-link { font: inherit; padding: 0; color: var(--accent-light); background: none; border: 0; text-align: left; cursor: pointer; }
    .pm-link:hover { text-decoration: underline; }
    .pm-link[aria-disabled] { color: var(--text-muted); text-decoration: none; cursor: default; }
    .pm-go { display: inline-flex; align-items: center; height: 36px; padding: 0 14px; font-weight: 600; color: var(--on-accent); background: var(--accent); border-radius: 8px; text-decoration: none; }
    .pm-go:hover { background: var(--accent-hover); }
    .pm .pm-go { outline-offset: 2px; }
    .pm-all { margin-top: 12px; }
    .pm-all summary { font-size: 13px; color: var(--accent-light); cursor: pointer; }
    .pm-close { position: absolute; right: 8px; top: 8px; z-index: 1; width: 32px; height: 32px; font: inherit; font-size: 18px; line-height: 1; color: var(--text-primary); background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px; cursor: pointer; }
    .pm-close:hover { background: var(--bg-surface); }

    .pm[data-layout="below"] .pm-card img { aspect-ratio: 16 / 6; }

    /* The lists are behind a button, and open they lie over the map. */
    .pm[data-folded] .pm-side { padding: 8px; }
    .pm[data-folded] .pm-side:not(.pm-open) :is(h1, .pm-lead, .pm-more, .pm-foot) { display: none; }
    .pm[data-folded] .pm-side.pm-open { z-index: 2; }
    .pm[data-folded] h1 { display: none; }
    .pm[data-folded] .pm-open > .pm-lead { order: 1; margin-top: 10px; }
    .pm[data-folded] .pm-open > :is(.pm-more, .pm-foot) { order: 2; }
    .pm[data-folded] .pm-row { margin: 0; }
    .pm[data-folded] :is(.pm-row input, .pm-btn, .pm-go) { height: 44px; }
    .pm[data-folded] .pm-zoom .pm-btn { min-width: 44px; }
    .pm[data-layout="phone"] .pm-side:not(.pm-open) .pm-list { max-height: calc(30dvh - 50px); }
    .pm[data-layout="phone"] .pm-card img { aspect-ratio: 16 / 7; }
    /* So low that the line about the hits would take the map's room over the card: it is still there to be read aloud. */
    .pm[data-layout="phone"][data-short]:has(.pm-card:not([hidden])) #mapHitsSaid { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
    /* There the way on over the hits is one line, or no hit would be in sight. A finger still has its 44 pixels. */
    .pm[data-folded][data-short] .pm-side:not(.pm-open) .pm-status:not(:empty) { padding: 5px 8px; }
    .pm[data-folded][data-short] .pm-inside { position: relative; z-index: 1; margin: -13px 4px; padding: 0 4px; color: var(--accent-light); background: none; border: 0; }
    .pm[data-layout="low"] .pm-card { z-index: 1; }
    .pm[data-layout="low"] :is(.pm-row input, #mapLists) { padding: 0 9px; }
    /* So low that the lists have no room of their own: then the panel scrolls whole. */
    .pm[data-short]:not([data-folded]) .pm-side { overflow-y: auto; }
    .pm[data-short] .pm-side.pm-open { overflow-y: auto; }
    .pm[data-short]:is(:not([data-folded]), :has(.pm-open)) .pm-side > .pm-more { flex: none; }
    .pm[data-short]:is(:not([data-folded]), :has(.pm-open)) .pm-side .pm-list { overflow: visible; flex: none; }

    /* A finger needs 44 pixels, on a tablet and on a phone on its side too. */
    .pm[data-coarse] :is(.pm-btn, .pm-row input, .pm-go, .pm-tabs button) { height: 44px; min-width: 44px; }
    .pm[data-coarse] .pm-list button { min-height: 44px; padding: 11px 8px; }
    .pm[data-coarse] .pm-new a { display: flex; align-items: center; min-width: 44px; min-height: 44px; }
    .pm[data-coarse] .pm-close { width: 44px; height: 44px; }
    .pm[data-coarse] .pm-card :is(h2, h2 + .pm-small) { margin-right: 48px; }
    .pm[data-coarse] .pm-all summary { display: list-item; list-style-position: inside; padding: 13px 0; }
    /* Room for the finger, and the lines of the text as close as they were. */
    .pm[data-coarse] .pm-link { min-height: 44px; padding-block: 13px; margin-block: -13px; }
    @media (forced-colors: active) { .pm-no, .pm-dot { forced-color-adjust: none; } }
`;
