/** A slide's picture and the viewer (`slide-viewer.ts`), for each page that shows them. */
export function slideViewerStyles(): string {
  return `
    .shot { position: relative; aspect-ratio: 16 / 9; background: var(--bg-deep); border-radius: 8px; overflow: hidden; }
    .shot > div { position: absolute; inset: 0; margin: auto; border-radius: inherit; }
    /* The edge lies on the picture and under the marks. Outside, what stands beside the picture could cover it. */
    .shot img { display: block; width: 100%; height: 100%; border-radius: inherit; outline: 1px solid var(--border-secondary); outline-offset: -1px; }
    /* A ring, for a filled box would cover the word on a small picture. It lies on the picture, so its colours do not follow the theme: the light line shows on a dark slide, the dark ones on a light slide. */
    .shot mark { position: absolute; background: none; border-radius: 2px; margin: -2px; padding: 2px; box-sizing: content-box; box-shadow: 0 0 0 1px #1a1000, 0 0 0 3px #ffb000, 0 0 0 4px #1a1000; pointer-events: none; }

    /* As wide as lets the picture, the length and the small pictures stand in the window together. In a lower window the picture keeps 400px of its height as long as it fits. */
    .slide-viewer { --sv-pad: 20px; --sv-high: max(100dvh - 300px, min(100dvh - 190px, 400px)); scroll-padding: calc(var(--sv-head) + 6px) 0 6px; width: min(1240px, 100vw - 32px, var(--sv-high) * 16 / 9 + 360px); max-width: none; max-height: calc(100dvh - 32px); margin: auto; padding: 0; border: 1px solid var(--border-secondary); border-radius: 12px; background: var(--bg-panel); color: var(--text-secondary); font-size: 14px; line-height: 1.5; overflow: auto; overscroll-behavior: contain; }
    .slide-viewer::backdrop { background: rgba(10, 8, 6, .62); }
    .slide-viewer h2, .slide-viewer h3, .slide-viewer p { margin: 0; }
    .slide-viewer [hidden] { display: none; }
    .slide-viewer[data-rest="waiting"] .sv-ends, .slide-viewer[data-rest="waiting"].sv-one .sv-thumbs { visibility: hidden; }
    .slide-viewer :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px; }
    .sv-head { position: sticky; top: 0; z-index: 1; display: flex; justify-content: space-between; gap: 16px; padding: 16px 12px 12px var(--sv-pad); background: var(--bg-panel); }
    .sv-head > div { min-width: 0; overflow-wrap: anywhere; }
    .sv-head h2 { font-size: 20px; font-weight: 650; line-height: 1.25; letter-spacing: -.01em; color: var(--text-primary); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
    .sv-head p { min-height: 1.5em; margin-top: 3px; font-size: 13px; color: var(--text-muted); }
    .sv-close { flex: none; width: 44px; height: 44px; border: 0; border-radius: 8px; background: none; color: var(--text-muted); font-size: 16px; cursor: pointer; }
    .sv-close:hover { background: var(--bg-hover); }
    /* What gets the focus stops below the head, with room for its ring. The cross stands in the head: when Tab comes to it nothing has to move. */
    .slide-viewer[data-tab]:has(.sv-close:focus) { scroll-padding-top: 0; }
    .sv-main { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 20px; padding: 0 var(--sv-pad); }
    .slide-viewer.sv-one[data-rest="missing"] .sv-main { padding-bottom: var(--sv-pad); }
    .sv-stage { touch-action: pan-y pinch-zoom; }
    .sv-side { display: flex; flex-direction: column; overflow-wrap: anywhere; }
    .sv-texts { margin: 0 -6px; padding: 0 6px; overflow-y: auto; }
    .sv-more b { display: block; font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .sv-more p { margin-bottom: 14px; }
    .sv-side .sv-go { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 14px; }
    .sv-time span { font-size: 13px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .sv-time h3 { margin-bottom: 14px; font-size: 16px; font-weight: 650; line-height: 1.35; color: var(--text-primary); }
    .slide-viewer[data-rest="missing"] h3:empty { display: none; }
    /* --accent-hover, not --accent: white on --accent has 4.3:1 in Dark. */
    .sv-btn { display: inline-flex; align-items: center; min-height: 40px; padding: 0 14px; border: 1px solid var(--accent-hover); border-radius: 8px; background: var(--accent-hover); color: var(--on-accent); font-weight: 600; text-decoration: none; }
    .sv-btn:not(.sv-quiet):hover { background: color-mix(in srgb, var(--accent-hover) 85%, black); }
    .sv-quiet { background: none; color: var(--text-secondary); border-color: var(--border-secondary); }
    .sv-quiet:hover { background: var(--bg-hover); }
    .sv-ends { display: flex; align-items: center; gap: 12px; padding: 8px var(--sv-pad) 0; font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .sv-track { position: relative; flex: 1; height: 40px; cursor: pointer; }
    .sv-track::before { content: ""; position: absolute; inset: 18px 0; border-radius: 4px; background: var(--border-primary); }
    .sv-track i { position: absolute; top: 13px; width: 4px; height: 14px; margin-left: -2px; border-radius: 2px; background: var(--text-muted); }
    .sv-track i[aria-current="true"] { top: 11px; width: 10px; height: 18px; margin-left: -5px; z-index: 1; border-radius: 4px; background: var(--accent); }
    .sv-thumbs { position: relative; display: grid; grid-auto-flow: column; grid-auto-columns: 124px; justify-content: start; gap: 8px; padding: 4px var(--sv-pad) 16px; overflow-x: auto; overscroll-behavior-x: contain; }
    .sv-thumbs button { display: grid; gap: 3px; padding: 3px; border: 0; border-radius: 8px; background: none; font: inherit; font-size: 12px; text-align: left; color: var(--text-muted); font-variant-numeric: tabular-nums; cursor: pointer; }
    .sv-thumbs button[aria-current="true"] { background: var(--bg-surface); color: var(--text-primary); box-shadow: 0 0 0 2px var(--accent); }
    @media (min-width: 821px) {
      /* As tall as the picture, whatever the texts are: they scroll above the buttons. Under buttons that lie on them a strip of letters would show. */
      .sv-side { min-height: 290px; }
      .sv-texts { flex: 1 1 0; padding-bottom: 1.2em; mask-image: linear-gradient(#000 calc(100% - 1.2em), transparent); }
      /* Inside, for the head would cover its upper edge. */
      .slide-viewer .sv-texts:focus-visible { outline-offset: -2px; mask-image: none; }
      .sv-side .sv-go { margin: 8px 0 0; }
    }
    @media (max-width: 820px) {
      .slide-viewer { --sv-pad: 16px; width: 100vw; height: 100dvh; max-height: none; border: 0; border-radius: 0; }
      .sv-head h2 { font-size: 16px; }
      .sv-main { grid-template-columns: minmax(0, 1fr); gap: 14px; }
      /* Never higher than the window less the head, whose title has four lines at most. */
      .sv-stage { justify-self: center; width: min(100%, var(--sv-stage, (100dvh - 160px) * 16 / 9)); }
      /* The texts push down what is below them, so the buttons stand above, and the small pictures come with the texts. */
      .sv-side { display: grid; }
      .sv-texts { grid-area: 1 / 1 / 4; display: grid; grid-template-rows: subgrid; }
      .sv-more { grid-row: 3; }
      .sv-go { grid-area: 2 / 1; }
      .slide-viewer[data-rest="waiting"] .sv-thumbs { visibility: hidden; }
      /* Two lines: a name that comes moves nothing, unless it is one of the few that need three. */
      .sv-time h3 { min-height: 2.7em; }
      .sv-btn { min-height: 44px; }
    }
    @media (max-width: 500px) {
      .sv-head p { min-height: 3em; }
    }
    /* A phone turned sideways, or a low window: the head is as low as the cross, and the picture gets the height, less a little that shows what comes below it. */
    @media (max-height: 500px) {
      .slide-viewer { --sv-stage: (100dvh - 88px) * 16 / 9; --sv-high: (100dvh - 130px); }
      .sv-head { padding-block: 4px; }
      .sv-head h2 { display: block; font-size: 16px; }
      .sv-head h2, .sv-head p { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
      .sv-head p { min-height: 0; }
      /* What to do now stands at its end. */
      .slide-viewer[data-rest="missing"] .sv-head p { white-space: normal; }
      .sv-side { min-height: 0; }
    }
`;
}
