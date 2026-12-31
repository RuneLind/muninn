import { PAGE_MAP_PATH } from "../../wiki/work-map/page-map-types.ts";
import { pageMapShown } from "../page-map-shown.ts";
import { PAGE_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { escAttr, escHtml, escJsonScript } from "./components/escape.ts";
import { withWikiParam } from "./components/wiki-param.ts";
import { pageMapClientScript } from "./page-map/page-map-client.ts";

/**
 * `/wiki/map?wiki=`: every page of a wiki on a drawn map. A shell; the browser
 * draws it from one `GET /api/wiki/page-map`, which the page asks for before
 * anything else. `refusal` is the page of a wiki with no map: only a way back.
 */
export async function renderWikiMapPage({ wiki, refusal }: { wiki: string; refusal?: string }): Promise<string> {
  const reader = escAttr(withWikiParam("/wiki", wiki)), inWiki = wiki ? ` of ${escHtml(wiki)}` : "";
  const head = refusal
    ? ""
    : `<script>window.__PAGE_MAP__ = ${escJsonScript({ wiki })}; window.__PAGE_MAP__.asked = fetch(${escJsonScript(withWikiParam(PAGE_MAP_PATH, wiki))}); window.__PAGE_MAP__.asked.catch(function() {});</script>`;
  const main = refusal
    ? `<main class="pm-none"><h1>The map${inWiki}</h1><p>${escHtml(refusal)}</p><p><a href="${reader}">← Back to the wiki</a></p></main>`
    : `<main class="pm" id="map">
    <canvas id="mapCanvas" tabindex="0" role="application" aria-label="The map${inWiki}. The arrow keys move it, plus and minus zoom, zero shows it whole, and Enter opens the page nearest to the middle. The search and the lists have the same pages."></canvas>
    <p class="pm-said" id="mapSaid" role="status">Drawing the map…</p>
    <section class="pm-side" id="mapSide" data-over aria-label="Search and lists">
      <h1>The map</h1>
      <p class="pm-lead" id="mapLead"></p>
      <p class="pm-lead" id="mapWaiting"></p>
      <div class="pm-row"><input id="mapFind" type="search" placeholder="Find a page or a subject" aria-label="Find a page or a subject" autocomplete="off" spellcheck="false" enterkeyhint="search"><button type="button" class="pm-btn" id="mapLists" aria-expanded="false" aria-controls="mapMore">Lists</button></div>
      <p class="pm-note" id="mapHitsSaid" role="status" hidden></p>
      <ul class="pm-list" id="mapHits" aria-label="Found" hidden></ul>
      <div class="pm-more" id="mapMore">
        <div class="pm-tabs" role="group" aria-label="Which list"><button type="button" data-tab="new" aria-pressed="true">New in 14 days</button><button type="button" data-tab="areas" aria-pressed="false">Areas</button></div>
        <ul class="pm-list" id="mapList"></ul>
      </div>
      <div class="pm-foot">
        <p class="pm-key"><span><i class="pm-dot"></i>from one source</span><span><i class="pm-ring"></i>subject, person or product</span><span><i class="pm-dot pm-dot-new"></i>new</span></p>
        <p class="pm-made" id="mapMade"></p>
      </div>
    </section>
    <div class="pm-where" id="mapWhere" hidden></div>
    <div class="pm-numbers" id="mapNumbers" role="group" aria-label="The areas that stand as a number" hidden></div>
    <div class="pm-zoom" data-over role="group" aria-label="Zoom"><button type="button" class="pm-btn" data-zoom="1.6" aria-label="Zoom in">+</button><button type="button" class="pm-btn" data-zoom="0.625" aria-label="Zoom out">−</button><button type="button" class="pm-btn" data-zoom="0">Whole map</button></div>
    <aside class="pm-card" id="mapCard" data-over hidden></aside>
  </main>
  <script>${await pageMapClientScript()}</script>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${head}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>Map — ${wiki ? `${escHtml(wiki)} — ` : ""}Muninn</title>
  <style>
    ${SHARED_STYLES}
    ${STYLES}
  </style>
  <style id="mapInks"></style>
</head>
<body>
  ${renderNav(pageMapShown() ? "map" : "wiki")}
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

    body:has(> .pm) { overflow: hidden; }
    /* Its own layer: nothing in it lies over the header's menu. */
    .pm { position: relative; isolation: isolate; height: calc(100dvh - var(--header-h)); overflow: hidden; overscroll-behavior: none; font-size: 14px; line-height: 1.45; }
    .pm [hidden] { display: none !important; }
    .pm canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; outline-offset: -3px; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    .pm canvas:focus-visible { outline: 2px solid var(--accent); }
    .pm canvas.pm-over { cursor: pointer; }
    .pm canvas.pm-drag { cursor: grabbing; }
    .pm-said { position: absolute; inset: 40% 24px auto; text-align: center; color: var(--text-muted); }
    /* Until the map has come the panel would be empty. */
    .pm:not(.pm-ready) > :not(canvas, .pm-said) { visibility: hidden; }

    .pm-side, .pm-card, .pm-where, .pm-numbers { position: absolute; background: var(--bg-panel); border: 1px solid var(--border-primary); border-radius: 12px; }
    .pm-side { left: 16px; top: 16px; width: 304px; max-height: calc(100% - 32px); display: flex; flex-direction: column; padding: 16px 12px 10px; }
    .pm-side > *, .pm-more > .pm-tabs { flex: none; }
    .pm-side h1 { ${PAGE_TITLE} margin: 0 4px 4px; }
    .pm-lead { margin: 0 4px 2px; text-wrap: balance; color: var(--text-secondary); }
    .pm-lead:empty { display: none; }
    .pm-row { display: flex; gap: 8px; margin: 10px 4px 0; }
    .pm-row input { flex: 1; min-width: 0; height: 40px; padding: 0 12px; font: inherit; font-size: 14px; color: var(--text-primary); background: var(--bg-inset); border: 1px solid var(--border-secondary); border-radius: 8px; }
    .pm-row input:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; }
    .pm-row input::-webkit-search-cancel-button { filter: grayscale(1); }
    #mapLists { display: none; }
    .pm-btn { height: 36px; min-width: 36px; padding: 0 12px; font: inherit; font-size: 13px; font-weight: 600; color: var(--text-primary); background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px; cursor: pointer; }
    .pm-btn:hover { background: var(--bg-surface); }
    .pm :is(button, a, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 6px; }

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
    .pm-list button b { font-weight: 600; color: var(--text-primary); font-variant-numeric: tabular-nums; }
    .pm-list small { display: block; font-size: 12px; color: var(--text-muted); }
    .pm-list .pm-day { padding: 10px 8px 2px; font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .pm-new a { flex: none; padding: 6px 8px; font-size: 13px; color: var(--accent-light); text-decoration: none; }
    .pm-new a:hover { text-decoration: underline; }
    .pm-chip { flex: none; width: 10px; height: 10px; margin: 11px 0 0 8px; border-radius: 3px; }
    .pm-note { padding: 8px; font-size: 13px; color: var(--text-muted); }
    .pm-foot { margin: 6px 4px 0; padding-top: 8px; border-top: 1px solid var(--border-primary); font-size: 12px; color: var(--text-muted); }
    .pm-key { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-bottom: 4px; }
    .pm-key span { display: inline-flex; align-items: center; gap: 6px; }
    .pm-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-muted); }
    .pm-ring { width: 11px; height: 11px; border-radius: 50%; border: 2px solid var(--text-muted); }
    .pm-dot-new { width: 8px; height: 8px; margin: 0 3px; background: var(--pm-new); box-shadow: 0 0 0 3px var(--pm-glow); }

    .pm-where { left: 336px; top: 16px; max-width: 340px; padding: 5px 12px; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
    .pm-numbers { left: 336px; bottom: 16px; max-width: calc(100% - 640px); display: flex; flex-wrap: wrap; padding: 4px 6px; }
    .pm-numbers button { padding: 4px 6px; font: inherit; font-size: 12px; color: var(--text-secondary); background: none; border: 0; cursor: pointer; }
    .pm-numbers button:hover { color: var(--text-primary); }
    .pm-numbers b { color: var(--text-primary); }
    .pm-zoom { position: absolute; right: 16px; bottom: 16px; display: flex; gap: 6px; }
    .pm-zoom .pm-btn:not(:last-child) { padding: 0; font-size: 16px; }

    .pm-card { right: 16px; top: 16px; width: 330px; max-height: calc(100% - 84px); overflow-y: auto; overscroll-behavior: contain; }
    .pm-card > img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; object-position: top; border-radius: 11px 11px 0 0; background: var(--bg-inset); }
    .pm-card > div { padding: 14px 16px 12px; }
    .pm-card p { margin-bottom: 10px; }
    .pm-card h2 { margin: 0 32px 6px 0; font-size: 17px; font-weight: 650; line-height: 1.3; color: var(--text-primary); overflow-wrap: break-word; }
    .pm-card h2:focus-visible { outline: none; }
    .pm-card > img ~ div h2 { margin-right: 0; }
    .pm-card h3 { margin: 14px 0 2px; font-size: 13px; font-weight: 600; color: var(--text-muted); }
    .pm-card .pm-list { margin: 0 -8px; }
    .pm-small { font-size: 13px; color: var(--text-muted); }
    .pm-isnew { color: var(--text-primary); }
    .pm-isnew::before { content: ""; display: inline-block; width: 7px; height: 7px; margin: 0 5px 1px 2px; border-radius: 50%; background: var(--pm-new); }
    .pm-link { font: inherit; padding: 0; color: var(--accent-light); background: none; border: 0; text-align: left; cursor: pointer; }
    .pm-link:hover { text-decoration: underline; }
    .pm-go { display: inline-flex; align-items: center; height: 36px; padding: 0 14px; font-weight: 600; color: var(--on-accent); background: var(--accent); border-radius: 8px; text-decoration: none; }
    .pm-go:hover { background: var(--accent-hover); }
    .pm .pm-go:focus-visible { outline-offset: 2px; }
    .pm-all { margin-top: 12px; }
    .pm-all summary { font-size: 13px; color: var(--accent-light); cursor: pointer; }
    .pm-close { position: absolute; right: 8px; top: 8px; z-index: 1; width: 32px; height: 32px; font: inherit; font-size: 18px; line-height: 1; color: var(--text-primary); background: var(--bg-panel); border: 1px solid var(--border-secondary); border-radius: 8px; cursor: pointer; }
    .pm-close:hover { background: var(--bg-surface); }

    @media (max-width: 1100px) {
      .pm-side { width: 260px; }
      .pm-where, .pm-numbers { left: 292px; }
    }
    /* Too narrow for a card beside the map: below it. */
    @media (max-width: 1000px) {
      .pm-card { left: 292px; right: 16px; top: auto; bottom: 16px; width: auto; max-height: 44%; }
      .pm-card > img { aspect-ratio: 16 / 6; }
      .pm:has(> .pm-card:not([hidden])) :is(.pm-zoom, .pm-numbers) { display: none; }
      .pm-numbers { bottom: 64px; right: 16px; max-width: none; }
    }
    @media (max-width: 700px) {
      .pm-side { left: 8px; right: 8px; top: 8px; width: auto; max-height: calc(100% - 16px); padding: 8px; }
      .pm-side:not(.pm-open) :is(h1, .pm-lead, .pm-more, .pm-foot) { display: none; }
      .pm-side.pm-open { z-index: 2; }
      .pm-open h1 { display: none; }
      .pm-open > .pm-lead { order: 1; margin-top: 10px; }
      .pm-open > :is(.pm-more, .pm-foot) { order: 2; }
      .pm-row { margin: 0; }
      .pm-row input, #mapLists { height: 44px; }
      #mapLists { display: block; }
      #mapHits { max-height: 34dvh; }
      .pm-list button, .pm-new a { padding: 11px 8px; }
      .pm-chip { margin-top: 16px; }
      .pm-where { left: 8px; top: 74px; max-width: calc(100% - 16px); }
      .pm-numbers { left: 8px; right: 8px; bottom: 64px; padding: 2px 4px; }
      .pm-numbers button { padding: 7px 6px; }
      .pm-zoom { right: 8px; bottom: 8px; }
      .pm-zoom .pm-btn, .pm-go { height: 44px; min-width: 44px; }
      .pm-card { left: 8px; right: 8px; bottom: 8px; max-height: 52%; }
      .pm-card > img { aspect-ratio: 16 / 5; }
      .pm-close { width: 44px; height: 44px; }
      .pm-card h2 { margin-right: 44px; }
      .pm-card:not(:has(> img)) h2 + .pm-small { margin-right: 44px; }
    }
    /* A phone on its side: no room for a list of its own height, so the panel scrolls whole. */
    @media (max-height: 560px) {
      .pm-side { overflow-y: auto; }
      .pm-side > :is(.pm-more, .pm-list) { flex: none; }
      .pm-side .pm-list { overflow: visible; }
      .pm-card { max-height: 64%; }
      .pm-card > img { display: none; }
      .pm-numbers { bottom: 16px; right: 204px; max-height: 38px; overflow-y: auto; }
    }
    @media (forced-colors: active) { .pm-chip, .pm-dot { forced-color-adjust: none; } }
`;
