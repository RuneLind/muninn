import { PAGE_TITLE, SHARED_STYLES, renderNav } from "./shared-styles.ts";
import { helpersClientScript } from "./components/helpers-client.ts";
import { planRiverClientScript } from "./components/plan-river-client.ts";
import { buildHashMetaTag, getDashboardBuildHash } from "../dashboard-build-hash.ts";
import { STILL_DAYS } from "../../plans/board-client-pure.ts";
import { PLANS_PAGE } from "../../plans/constants.ts";
import { RIVER_COLORS, type RiverColor } from "../../plans/river-types.ts";

/**
 * `/plans/river`: all plans over time. A shell with no data in it: reading the
 * plans, the ledger and the wiki's history takes a second or two, and the browser
 * fetches them from `GET /api/plans/river` when the page is on the screen. The
 * drawing is `components/plan-river.ts`.
 */
export async function renderPlansRiverPage(): Promise<string> {
  const [client, helpers, buildHash] = await Promise.all([planRiverClientScript(), helpersClientScript(), getDashboardBuildHash()]);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  ${buildHashMetaTag(buildHash)}
  <title>Muninn - River of work</title>
  <style>
    ${SHARED_STYLES}
    ${PLAN_RIVER_STYLES}
  </style>
</head>
<body>
  ${renderNav("plans")}
  <main class="rv" id="rvPage">
    <a class="rv-back" href="${PLANS_PAGE}">Plan board</a>
    <h1 id="rvTitle">The river of work</h1>
    <p class="rv-lead" id="rvLead"></p>
    <div id="rvNotes"></div>
    <p class="rv-say" id="rvSay" role="status">Reading the plans …</p>
    <noscript><p class="rv-note">The picture needs JavaScript. Its data is at <code>GET /api/plans/river</code>, and the plans are on <a href="/plans">the plan board</a>.</p></noscript>
    <div id="rvBody" hidden>
      <div class="rv-tools">
        <span class="rv-seg" role="group" aria-label="How much time"><button type="button" id="rvAll" aria-pressed="true"></button><button type="button" id="rvSix" aria-pressed="false">Last six weeks</button></span>
        <input class="rv-find" id="rvFind" type="search" placeholder="Find a plan" aria-label="Find a plan" autocomplete="off">
        <span class="rv-key">
          <span><svg aria-hidden="true"><path d="M0 6C5 5 7 2 12 2S20 5 30 6C20 7 17 10 12 10S5 7 0 6Z" fill="currentColor"/></svg>worked on</span>
          <span><svg class="rv-key-s" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="currentColor"/></svg>shipped</span>
          <span><svg class="rv-key-s" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.6"/></svg>dropped</span>
          <span><svg class="rv-key-s" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>not under way</span>
          <span><svg aria-hidden="true"><path d="M1 6H30" stroke="currentColor" stroke-width="1.6" stroke-dasharray="1.5 4" stroke-linecap="round"/></svg>nothing merged for ${STILL_DAYS / 7} weeks</span>
          <span><b class="rv-you" aria-hidden="true">◆</b>waits for you</span>
        </span>
      </div>
      <div class="rv-when" id="rvWhen" role="group" aria-label="Show what was worked on in"></div>
      <section class="rv-hits" id="rvHits" aria-live="polite" hidden></section>
      <figure class="rv-fig" id="rvFig" aria-label="All plans over time, one stream for each kind of work."></figure>
    </div>
  </main>
  <script>${helpers}</script>
  <script>${client}</script>
</body>
</html>`;
}

/** The hue of each colour a stream can have. Grey is the one with almost none. */
const HUE: Record<RiverColor, number> = { red: 25, blue: 250, amber: 65, green: 150, violet: 305, teal: 200, olive: 95, pink: 345, mint: 175, indigo: 275, grey: 80 };

/** One lightness for all of them, so no stream stands out: a darker one on a light page. */
const PLAN_RIVER_STYLES = `
    :root { --rv-l: .74; --rv-c: .12; }
    @media (prefers-color-scheme: light) { :root { --rv-l: .53; --rv-c: .13; } }
    html[data-theme="light"] { --rv-l: .53; --rv-c: .13; }
    html[data-theme="dark"] { --rv-l: .74; --rv-c: .12; }
    .rv [data-c] { --c: var(--text-muted); }
${RIVER_COLORS.map((c) => `    .rv [data-c="${c}"] { --c: oklch(var(--rv-l) ${c === "grey" ? ".03" : "var(--rv-c)"} ${HUE[c]}); }`).join("\n")}

    .rv { max-width: 1680px; margin: 0 auto; padding: 20px var(--phone-side, 24px) 60px; }
    .rv a { color: var(--accent-light); text-underline-offset: 2px; }
    .rv button { font-family: inherit; cursor: pointer; }
    .rv :focus-visible { outline: 2px solid var(--accent-light); outline-offset: 2px; }
    .rv-back { font-size: 13px; text-decoration: none; }
    .rv-back::before { content: "← "; }
    .rv-back:hover { text-decoration: underline; }
    .rv h1 { ${PAGE_TITLE} margin-top: 6px; }
    .rv-lead { margin-top: 6px; font-size: 15px; line-height: 1.5; max-width: 80ch; }
    .rv-say { margin-top: 24px; font-size: 14px; color: var(--text-muted); }
    .rv-say[hidden] { display: none; }
    .rv-note { margin-top: 10px; padding: 8px 12px; border: 1px solid var(--border-secondary); border-left: 3px solid var(--status-warning); border-radius: 6px; background: var(--bg-panel); font-size: 13.5px; line-height: 1.45; max-width: 90ch; overflow-wrap: anywhere; }

    .rv-tools { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 18px 0 6px; }
    .rv-seg { display: inline-flex; border: 1px solid var(--border-secondary); border-radius: 999px; padding: 2px; background: var(--bg-panel); }
    .rv-seg button { font-weight: 600; font-size: 13px; line-height: 1; border: 0; background: none; color: var(--text-secondary); min-height: 32px; padding: 0 14px; border-radius: 999px; }
    .rv-seg button[aria-pressed="true"], .rv-btn[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
    .rv-find { font: inherit; font-size: 14px; min-height: 36px; width: 210px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-primary); }
    .rv-key { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-left: auto; font-size: 12.5px; color: var(--text-muted); }
    .rv-key > span { display: inline-flex; align-items: center; gap: 6px; }
    .rv-key svg { width: 30px; height: 12px; overflow: visible; color: var(--text-secondary); }
    .rv-key svg.rv-key-s { width: 12px; }
    .rv-btn { font-weight: 600; font-size: 12.5px; line-height: 1; min-height: 30px; padding: 0 11px; border-radius: 999px; border: 1px solid var(--border-secondary); background: var(--bg-panel); color: var(--text-secondary); }
    .rv-btn:hover { border-color: var(--accent); }
    .rv-when { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 14px; font-size: 13px; color: var(--text-muted); }
    .rv-when > span { margin-right: 4px; }

    .rv-hits[hidden] { display: none; }
    .rv-hits { margin: 4px 0 18px; padding: 14px 16px; border-radius: 10px; background: var(--bg-panel); border: 1px solid var(--border-primary); }
    .rv-hits h2 { font-size: 15px; font-weight: 600; line-height: 1.4; color: var(--text-primary); display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; overflow-wrap: anywhere; }
    .rv-hits p { margin-top: 6px; font-size: 13px; color: var(--text-muted); }
    .rv-hits ul { columns: 3 260px; column-gap: 26px; list-style: none; margin: 12px 0 0; padding: 0; }
    .rv-hits li { break-inside: avoid; border-left: 3px solid var(--c); padding: 1px 0 1px 9px; margin: 0 0 8px; font-size: 13.5px; line-height: 1.35; overflow-wrap: break-word; }
    .rv-hits li a { color: var(--text-primary); text-decoration: none; }
    .rv-hits li a:hover { text-decoration: underline; }
    .rv-hits li small { display: block; font-size: 12px; color: var(--text-muted); }
    .rv-more { border: 0; background: none; padding: 6px 0; min-height: 32px; font-weight: 600; font-size: 13px; color: var(--accent-light); }

    /* The page's script keeps the reader's place when the picture is drawn again. */
    .rv-fig { position: relative; margin: 0; overflow-anchor: none; overflow-x: clip; }
    .rv-fig svg { display: block; width: 100%; overflow: visible; }
    .rv-fig text { font: 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; fill: var(--text-muted); }
    .rv-fig text.rv-end { text-anchor: end; }
    /* The days stay in view however far down one reads. The page's own bar scrolls away. */
    .rv-days { position: sticky; top: 0; z-index: 3; height: 18px; margin-bottom: -18px; background: var(--bg-page); font: 12px/18px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; color: var(--text-muted); white-space: nowrap; }
    .rv-days > * { position: absolute; top: 0; }
    .rv-days b { font-weight: 600; color: var(--text-primary); }
    .rv-you { flex: none; font-size: 11px; font-style: normal; text-decoration: none; color: var(--accent-light); }
    .rv-bed { fill: var(--c); opacity: .11; }
    .rv-run, .rv-dot { fill: var(--c); }
    .rv-dot { stroke: var(--bg-page); stroke-width: 1; }
    .rv-ring { fill: var(--bg-page); stroke: var(--c); stroke-width: 1.6; }
    .rv-cross { stroke: var(--text-muted); stroke-width: 1.5; fill: none; }
    .rv-on { stroke: var(--c); stroke-width: 2; }
    .rv-still { stroke: var(--c); stroke-width: 1.4; stroke-dasharray: 1.5 4; stroke-linecap: round; opacity: .75; }
    .rv-down, .rv-bend { stroke: var(--c); fill: none; }
    .rv-bend { opacity: .9; }
    .rv-bend.is-still { opacity: .4; }
    .rv-hit { fill: transparent; cursor: pointer; }
    .rv-p { transition: opacity .15s; }
    .rv-p:focus { outline: none; }
    .rv-p:focus-visible .rv-hit { stroke: var(--accent-light); stroke-width: 2; }
    .rv-grid { stroke: var(--border-primary); }
    .rv-shore { stroke: var(--text-primary); stroke-width: 1.5; }
    .rv-pr { fill: var(--text-muted); opacity: .55; }
    .rv-span { fill: var(--accent); opacity: .1; }

    .rv-lane { position: absolute; left: 0; width: 158px; transform: translateY(-50%); text-align: left; border: 0; border-left: 4px solid var(--c); border-radius: 2px; background: none; padding: 4px 6px 4px 12px; font-weight: 600; font-size: 13.5px; line-height: 1.25; color: var(--text-primary); overflow-wrap: break-word; }
    .rv-lane:focus-visible { outline-offset: -2px; }
    .rv-lane small { display: block; font-weight: 400; font-size: 12px; color: var(--text-muted); }
    .rv-lane:hover, .rv-lane[aria-pressed="true"] { background: color-mix(in srgb, var(--c) 14%, transparent); }
    .rv .rv-name { position: absolute; transform: translateY(-50%); display: flex; gap: 6px; align-items: baseline; padding: 0 2px 0 6px; font-size: 12px; line-height: 15px; color: var(--text-primary); text-decoration: none; white-space: nowrap; border-radius: 3px; }
    .rv-name b { font-weight: 600; }
    /* --narrow tells the script which layout to draw. Only the wide one cuts: a plan's whole name is in its card, a stream's is the button's title. The script says how many lines its stream has room for. */
    .rv-fig { --narrow: 1; }
    @media (min-width: 908px) {
      .rv-fig { --narrow: 0; }
      .rv-name b { overflow: hidden; text-overflow: ellipsis; }
      .rv-lane > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--lines); overflow: hidden; }
      .rv-lane small { white-space: nowrap; }
    }
    .rv-name i { font-style: normal; margin-left: auto; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .rv-name.is-still b, .rv-name.is-unknown b { font-weight: 400; color: var(--text-secondary); }
    .rv-name:hover b { text-decoration: underline; text-underline-offset: 2px; }
    .rv-name.at { background: color-mix(in srgb, var(--c) 20%, transparent); }
    .rv-label { position: absolute; transform: translateY(-50%); font: 12px/14px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; color: var(--text-primary); white-space: nowrap; pointer-events: none; text-shadow: 0 0 2px var(--bg-page), 0 0 3px var(--bg-page), 0 0 3px var(--bg-page), 0 0 5px var(--bg-page); }
    .rv-fig[data-lit] :is(.rv-p, .rv-name, .rv-label, .rv-down, .rv-bend):not(.lit) { opacity: .1; }
    .rv-fig[data-lit] .rv-bed:not(.lit) { opacity: .03; }
    .rv-fig[data-lit] :is(.rv-p, .rv-name):not(.lit) { pointer-events: none; }

    .rv-card { position: fixed; z-index: 50; width: min(380px, calc(100vw - 24px)); padding: 13px 16px; border-radius: 10px; background: var(--bg-panel); border: 1px solid var(--border-secondary); box-shadow: 0 10px 34px rgba(0, 0, 0, .3); font-size: 13.5px; line-height: 1.45; pointer-events: none; overflow-wrap: break-word; }
    .rv-card h3 { font-size: 15px; font-weight: 650; line-height: 1.3; color: var(--text-primary); }
    .rv-card p { margin-top: 6px; }
    .rv-card b { color: var(--text-primary); }
    .rv-card .rv-state { margin-top: 3px; padding-left: 9px; border-left: 3px solid var(--c); font-weight: 600; color: var(--text-primary); }
    .rv-card .rv-do { display: flex; justify-content: space-between; align-items: center; }
    .rv-card .rv-facts { color: var(--text-muted); font-size: 12.5px; }
    .rv-card.is-pinned { pointer-events: auto; left: 12px; width: min(480px, calc(100vw - 24px)); bottom: calc(16px + env(safe-area-inset-bottom)); max-height: calc(50vh - 24px); overflow-y: auto; }
    .rv-card.is-high { bottom: auto; top: calc(var(--header-h) + 8px); max-height: calc(50vh - var(--header-h) - 16px); }

    @media not all and (min-width: 908px) {
      .rv-key { margin-left: 0; }
      .rv-find { flex: 1; min-width: 160px; min-height: 40px; }
      .rv-seg button { min-height: 38px; }
      .rv-btn { min-height: 38px; }
    }
    .is-phone .rv-days { margin-bottom: 0; height: 22px; line-height: 22px; }
    .is-phone .rv-lane > span { display: inline; }
    .is-phone .rv-lane { position: static; transform: none; width: 100%; margin-top: 22px; padding: 4px 10px; min-height: 44px; }
    .is-phone .rv-lane small { display: inline; margin-left: 6px; }
    .rv .is-phone .rv-name { position: static; transform: none; min-height: 40px; padding: 6px 2px; align-items: center; font-size: 14px; line-height: 1.3; border-top: 1px solid var(--border-primary); white-space: normal; }
    .is-phone .rv-name b { overflow-wrap: anywhere; }
    .is-phone .rv-name i { flex: none; padding-left: 10px; }
    .rv-fig.is-phone[data-lit] :is(.rv-name:not(.lit), .rv-others) { display: none; }
    .rv-others summary { min-height: 40px; padding: 10px 2px; font-size: 13px; color: var(--text-secondary); border-top: 1px solid var(--border-primary); cursor: pointer; }
    .rv .rv-others a { display: block; padding: 8px 2px; font-size: 14px; line-height: 1.3; color: var(--text-primary); text-decoration: none; border-top: 1px solid var(--border-primary); overflow-wrap: anywhere; }
    .rv-others small { display: block; font-size: 12px; color: var(--text-muted); }

    @media (prefers-reduced-motion: reduce) { .rv-p { transition: none; } }
    /* Where colours are the reader's own, a chosen button and a dimmed line must still be told apart. */
    @media (forced-colors: active) {
      .rv-seg button[aria-pressed="true"], .rv-btn[aria-pressed="true"], .rv-lane[aria-pressed="true"] { outline: 2px solid Highlight; }
    }
`;
