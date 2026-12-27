/** The chat page's side column is a drawer below this width. */
export const SOURCE_PANEL_NARROW = "(max-width: 1099.98px)";
/** And its list of threads below this one. */
export const THREADS_NARROW = "(max-width: 799.98px)";

/** The mark in the answer, on a card and in the key: one look for one meaning. */
export function sourceSignStyles(): string {
  const both = (kind: string) => `.src-sign.src-${kind}, .src-slot.src-${kind}::after`;
  return `
    .src-sign {
      display: inline-flex; flex: none; align-items: center; justify-content: center; box-sizing: border-box;
      min-width: 20px; height: 18px; border: 1px solid transparent; border-radius: 9px;
      font: 600 11px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .src-sign[data-sign]::before { content: attr(data-sign); }
    ${both("full")} { background: var(--accent-hover, var(--accent)); border-color: var(--accent-hover, var(--accent)); color: var(--on-accent, #fff); }
    ${both("half")} {
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 34%, var(--bg-panel)) 50%, var(--bg-panel) 50%);
      border: 1.5px solid var(--accent-light); color: var(--accent-light); font-weight: 700;
    }
    ${both("red")} { background: var(--status-error); border-color: var(--status-error); color: var(--bg-page); font-weight: 800; }
    ${both("none")} { border: 1px dashed var(--text-muted); color: var(--text-muted); }
`;
}

export function sourcePanelStyles(): string {
  return `
    /* The button lies over the sign, and a little outside it: 18 px is a small place to hit. */
    .src-slot > button {
      position: absolute; left: -4px; top: calc(50% - 13px); width: 28px; height: 26px; z-index: 1;
      padding: 0; border: 0; border-radius: 12px;
      background: none; cursor: pointer;
    }
    .src-slot.is-on::after { box-shadow: 0 0 0 1px var(--bg-page), 0 0 0 3px var(--accent-light); }
    :is(.src-card, .src-over, .src-without) :is(button, a):focus-visible,
    .src-slot > button:focus-visible,
    .src-card:focus-visible, .src-without:focus-visible, .drawer-btn:focus-visible, .drawer-shut:focus-visible, .src-misfit:focus-visible {
      outline: 2px solid var(--accent-light); outline-offset: 2px;
    }

    #inspectorSources { padding: 4px 2px 24px; font-size: 13px; color: var(--text-secondary); }
    .src-head { margin-bottom: 14px; }
    .src-head h3 { margin: 0; font-size: 14px; color: var(--text-primary); }
    .src-head p { margin: 4px 0 0; font-size: 12px; line-height: 1.45; color: var(--text-muted); }
    .src-head p.src-line { font-size: 13px; color: var(--text-secondary); }
    .src-head p.src-for { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .src-key { display: flex; flex-wrap: wrap; gap: 5px 13px; margin-top: 9px; font-size: 12px; color: var(--text-muted); }
    .src-key > span { display: inline-flex; gap: 6px; align-items: center; }
    .src-key > p { flex-basis: 100%; margin: 2px 0 0; }

    .src-card, .src-without {
      position: relative; margin: 0 0 10px; padding: 11px 13px 10px; scroll-margin: 12px;
      border: 1px solid var(--border-primary); border-radius: 10px; background: var(--bg-page);
      font-size: 13px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere;
    }
    .src-card.is-on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .src-card.is-red { border-color: color-mix(in srgb, var(--status-error) 55%, transparent); }
    .src-card.is-red.is-on { border-color: var(--status-error); box-shadow: 0 0 0 1px var(--status-error); }
    :is(.src-card, .src-without):focus:not(:focus-visible) { outline: none; }
    .src-h { display: flex; gap: 9px; align-items: flex-start; margin-bottom: 7px; }
    .src-where b { display: block; font-size: 13px; line-height: 1.35; color: var(--text-primary); }
    .src-where small { display: block; font-size: 12px; line-height: 1.5; color: var(--text-muted); }
    .src-quote { color: var(--text-muted); white-space: pre-line; }
    .src-quote mark, .src-row mark { background: color-mix(in srgb, var(--status-warning) 26%, transparent); color: var(--text-primary); border-radius: 2px; }
    .src-near { margin: 5px 0; font-size: 12px; white-space: pre-line; }
    .src-row { margin: 0; }
    .src-row > div { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; border-top: 1px solid var(--border-primary); }
    .src-row dt { flex: 0 0 45%; font-size: 12px; color: var(--text-muted); }
    .src-row dd { margin: 0; text-align: right; }
    .src-says { margin: 0 0 8px; }
    .src-says b { display: block; font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .src-card .src-lacks, .src-over .src-lacks {
      margin: 9px 0 0; padding: 6px 9px; font-size: 12.5px; line-height: 1.45;
      border-left: 3px solid color-mix(in srgb, var(--status-warning) 65%, transparent);
      background: color-mix(in srgb, var(--status-warning) 8%, transparent);
    }
    .src-lacks small { display: block; margin-top: 2px; color: var(--text-muted); }
    .src-note { margin: 8px 0 0; font-size: 12px; color: var(--text-primary); }
    .src-open, .src-tab {
      display: inline-block; margin-top: 8px; padding: 2px 0; border: 0; background: none; cursor: pointer;
      font: inherit; font-size: 12.5px; color: var(--accent-light); text-decoration: underline; text-underline-offset: 3px;
    }
    .src-without { border-style: dashed; background: none; }
    .src-without h4 { display: flex; gap: 8px; align-items: center; margin: 0 0 6px; font-size: 13px; color: var(--text-primary); }
    .src-without p { margin: 0 0 6px; font-size: 12px; color: var(--text-muted); }
    .src-without ul { margin: 0; padding-left: 18px; }
    .src-without li.is-on { color: var(--text-primary); font-weight: 600; }
    .src-misfit, .src-misfit-room {
      display: inline-flex; gap: 7px; align-items: center; height: 1.4em; margin: 0 4px 0 0; padding: 0; border: 0; background: none;
      font: inherit; color: var(--text-primary); cursor: pointer; vertical-align: top; white-space: nowrap;
    }
    :is(.src-misfit, .src-misfit-room) > .src-sign { min-width: 17px; height: 15px; }
    .src-misfit:hover { text-decoration: underline; }

    /* The card under its paragraph. Not part of the answer when that is copied. */
    .is-inline { margin: 8px 0 10px; white-space: normal; user-select: none; background: var(--bg-panel); }
    .is-inline .src-h { padding-right: 26px; }
    .src-shut {
      position: absolute; top: 6px; right: 8px; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px;
      background: none; font-size: 18px; line-height: 1; color: var(--text-muted); cursor: pointer;
    }

    /* The page beside the answer. */
    .sim-inspector { position: relative; }
    .page-in .sim-inspector { overflow: hidden; }
    .page-in :is(.ins-tabs, .ins-body) { display: none; }
    .src-over { position: absolute; inset: 0; z-index: 5; display: flex; flex-direction: column; background: var(--bg-page); overflow-wrap: anywhere; }
    .src-over[hidden] { display: none; }
    .src-over-head { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; padding: 8px 14px; border-bottom: 1px solid var(--border-primary); background: var(--bg-panel); font-size: 13px; }
    .src-back { padding: 5px 11px; border: 1px solid var(--border-primary); border-radius: 7px; background: var(--bg-page); color: var(--text-primary); font: inherit; cursor: pointer; }
    .src-over-where { flex: 1 1 200px; display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: center; min-width: 0; }
    .src-over-where b { color: var(--text-primary); }
    .src-over-where small { font-size: 12px; color: var(--text-muted); }
    .src-tab { margin: 0; }
    .src-over-says { padding: 0 14px; font-size: 13px; line-height: 1.5; color: var(--text-secondary); background: var(--bg-panel); }
    .src-over .src-over-says > p { margin: 8px 0; }
    .src-over-line { margin: 0; padding: 8px 14px; font-size: 13px; color: var(--text-primary); background: color-mix(in srgb, var(--status-warning) 9%, var(--bg-panel)); }
    .src-over-line:empty { display: none; }
    .src-over-page { flex: 1; min-height: 0; display: flex; }
    .src-over-page iframe { flex: 1; width: 100%; border: 0; }
    @media (min-width: 1100px) {
      .sim-layout.page-in { grid-template-columns: 0 minmax(400px, 1fr) minmax(480px, 54%); }
      .page-in .sim-sidebar { visibility: hidden; }
    }

    /* The two columns beside the chat are drawers when there is no room for them. */
    .drawer-btn {
      display: none; flex: none; padding: 5px 10px; border: 1px solid var(--border-primary); border-radius: 7px;
      background: var(--bg-page); color: var(--text-primary); font: inherit; font-size: 12px; cursor: pointer;
    }
    .drawer-btn[aria-expanded="true"] { border-color: var(--accent); }
    .drawer-shut {
      display: none; flex: none; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 7px;
      background: var(--bg-panel); color: var(--text-muted); font: inherit; font-size: 22px; line-height: 1; cursor: pointer;
    }
    .drawer-shut:focus-visible { outline-offset: -3px; }
    @media ${SOURCE_PANEL_NARROW} {
      /* The header takes more rows, never more width: a phone lays out what is fixed (the page
         over the chat) as wide as the page. What goes on stands in the strip under the messages,
         and for a bot without one (showWaterfall: false) by the thread's name, with no model. */
      .agent-status { display: none; }
      .header-left { min-width: 0; flex-wrap: wrap; row-gap: 6px; }
      /* The links wrap in their own box beside the title, until that has less than 400 px. */
      header nav { flex: 1 1 400px; max-width: max-content; }
      .bot-selector { flex-wrap: wrap; min-width: 0; margin-left: 0; }
      .bot-pill { overflow: hidden; text-overflow: ellipsis; }
      /* «Tools» ends its row, so its menu has room to the left at every width. */
      .nav-dropdown { margin-left: auto; }
      .nav-dropdown-panel { left: auto; right: 0; }
      .sim-layout { position: relative; grid-template-columns: 280px minmax(0, 1fr); }
      #sideBtn { display: block; }
      .sim-inspector { position: absolute; inset: 0 0 0 auto; z-index: 30; width: min(360px, 88vw); visibility: hidden; box-shadow: -8px 0 24px rgba(0, 0, 0, 0.25); }
      .side-open .sim-inspector { visibility: visible; }
      /* The button stands beside the tabs, or the heading where there are none, and stays when the rest scrolls. */
      .sim-inspector { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; }
      .ins-tabs { grid-area: 1 / 1; }
      .sim-inspector > .drawer-shut { display: block; grid-area: 1 / 2; position: sticky; top: 0; z-index: 2; }
      .ins-body { grid-area: 2 / 1 / 3 / 3; min-width: 0; }
      :is(.sources-only .ins-body, .ins-tabs:empty ~ .ins-body) { grid-row: 1 / 3; }
      .page-in .sim-inspector { visibility: hidden; }
      .src-over { position: fixed; z-index: 60; visibility: visible; }
    }
    @media ${THREADS_NARROW} {
      .sim-layout { grid-template-columns: minmax(0, 1fr); }
      #threadsBtn { display: block; }
      /* Under the name is one row that is always there: what goes on stands in it, else what the
         thread is about. So the header is as high with a status as without, and the name as wide.
         An empty line holds the row: Chrome's enlarged text leaves a height in px or em as it was. */
      .chat-header { display: grid; grid-template: auto auto / auto minmax(0, 1fr) auto auto; gap: 0 12px; }
      .chat-header::before { content: "\\200b"; font-size: 12px; }
      .chat-header > .drawer-btn { grid-row: 1 / 3; align-self: center; }
      #sideBtn { grid-column: 4; }
      .chat-header-left { display: contents; }
      .chat-title {
        grid-area: 1 / 2 / 2 / 4; overflow: hidden; overflow-wrap: anywhere;
        display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3;
      }
      .chat-header::before, .chat-description, .chat-status { grid-area: 2 / 2; min-width: 0; max-width: none; margin: 0; line-height: calc(4 / 3); }
      /* A peer thread's pill ends that row; a finger reaches it 4 px outside too. */
      .chat-header-pill { grid-area: 2 / 3; position: relative; max-width: 40vw; padding: 0 8px; line-height: 1.27; }
      .chat-header-pill::after { content: ""; position: absolute; inset: -5px 0; }
      .chat-header-pill > span { display: block; overflow: hidden; text-overflow: ellipsis; }
      /* Still there for a screen reader. */
      .chat-header:has(.chat-status:not(:empty)) .chat-description { opacity: 0; }
      .sim-sidebar { position: absolute; inset: 0 auto 0 0; z-index: 30; width: min(300px, 88vw); visibility: hidden; box-shadow: 8px 0 24px rgba(0, 0, 0, 0.25); }
      .threads-open .sim-sidebar { visibility: visible; }
      .sim-sidebar .drawer-shut { display: block; margin: -8px -12px -8px 0; }
      .new-thread-btn { margin-left: auto; }
    }
    /* On a phone a paused pill has no room for «Auto-respond:» before its state and the reason. */
    @media (max-width: 480px) { .paused .pill-what { display: none; } }

    /* Role user: the side column is the sources'. */
    .sources-only :is(#inspectorTabs, #inspectorDetailsTab, #inspectorAgents, .dev-run-open) { display: none !important; }
`;
}
