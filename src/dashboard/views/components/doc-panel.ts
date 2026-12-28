/** Shared document viewer panel — slide-in overlay for rendering markdown documents */

import { wholeOnPhone } from "../shared-styles.ts";
import { heldEnterScript } from "./held-enter.ts";
import { factcheckCalloutScript, factcheckCalloutStyles } from "../../../summaries/factcheck-callout.ts";
import { SUMMARY_SOURCES } from "../../../summaries/sources.ts";
import { decodeBasicCharRefs, isSafeLinkHref } from "../../../format/safe-link-href.ts";

/** CSS for markdown-rendered content. Used by both the overlay panel and the standalone document page. */
export function markdownContentStyles(prefix: string): string {
  return `
    ${prefix} h1 { font-size: 28px; font-weight: 700; margin: 32px 0 16px; color: var(--text-primary); }
    ${prefix} h2 { font-size: 22px; font-weight: 600; margin: 28px 0 12px; color: var(--text-primary); border-bottom: 1px solid var(--border-primary); padding-bottom: 6px; }
    ${prefix} h3 { font-size: 18px; font-weight: 600; margin: 24px 0 10px; color: var(--text-primary); }
    ${prefix} h4 { font-size: 15px; font-weight: 600; margin: 20px 0 8px; color: var(--text-primary); }
    ${prefix} h5, ${prefix} h6 { font-size: 14px; font-weight: 600; margin: 20px 0 8px; color: var(--text-primary); }
    ${prefix} p { margin: 0 0 12px; }
    ${prefix} ul, ${prefix} ol { margin: 0 0 12px; padding-left: 24px; }
    ${prefix} li { margin-bottom: 4px; }
    ${prefix} a { color: var(--accent-light); text-decoration: none; }
    ${prefix} a:hover { text-decoration: underline; }
    ${prefix} code {
      background: var(--bg-surface);
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 0.9em;
      font-family: 'SF Mono', Menlo, monospace;
    }
    ${prefix} pre {
      background: var(--bg-surface);
      border: 1px solid var(--border-primary);
      border-radius: 8px;
      padding: 14px 18px;
      overflow-x: auto;
      margin: 0 0 16px;
    }
    ${prefix} pre code { background: none; padding: 0; font-size: 13px; }
    ${prefix} code:not(pre > code) {
      background: var(--bg-code-inline); box-shadow: inset 0 0 0 1px var(--code-inline-border);
    }
    ${prefix} blockquote {
      border-left: 3px solid var(--accent);
      margin: 0 0 12px;
      padding: 8px 16px;
      color: var(--text-soft);
      background: color-mix(in srgb, var(--accent) 5%, transparent);
      border-radius: 0 6px 6px 0;
    }${factcheckCalloutStyles(prefix)}
    ${prefix} table { width: 100%; border-collapse: collapse; margin: 0 0 16px; font-size: 14px; }
    ${prefix} th, ${prefix} td { border: 1px solid var(--border-primary); padding: 8px 12px; text-align: left; }
    ${prefix} th { background: var(--bg-surface); font-weight: 600; color: var(--text-primary); }
    ${prefix} hr { border: none; border-top: 1px solid var(--border-primary); margin: 24px 0; }
    ${prefix} img { max-width: 100%; border-radius: 6px; }
    @media (max-width: 700px) {
      /* A long address breaks, and a wide table scrolls by itself. */
      ${prefix} { overflow-wrap: anywhere; }
      ${prefix} table { display: block; overflow-x: auto; overflow-wrap: normal; }
    }
    ${prefix} strong { color: var(--text-primary); font-weight: var(--strong-weight); }
    @supports (color: oklch(from currentColor calc(l + 0.1 * clamp(-1, (l - 0.5) * 1000, 1)) c h)) {
      ${prefix} strong { color: oklch(from currentColor calc(l + var(--strong-lift) * clamp(-1, (l - var(--strong-pivot)) * 1000, 1)) c h); }
    }
  `;
}

/** CSS for the slide-in doc panel overlay (includes markdown body styles) */
export function docPanelStyles(animationName = "slideIn"): string {
  return `
    .doc-overlay {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 1000;
      background: rgba(0,0,0,0.6);
      backdrop-filter: blur(4px);
    }
    .doc-overlay.visible { display: flex; }
    .doc-panel {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(800px, 90vw);
      background: var(--bg-page);
      border-left: 1px solid var(--border-primary);
      display: flex;
      flex-direction: column;
      animation: ${animationName} 0.2s ease-out;
    }
    @keyframes ${animationName} { from { transform: translateX(100%); } to { transform: translateX(0); } }
    .doc-panel-header {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--border-primary);
      flex-shrink: 0;
    }
    .doc-panel-close {
      background: none;
      border: 1px solid var(--border-secondary);
      color: var(--text-dim);
      cursor: pointer;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 13px;
    }
    .doc-panel-close:hover { border-color: var(--text-dim); color: var(--text-secondary); }
    .doc-panel-title {
      font-size: 14px;
      font-weight: 500;
      color: var(--text-primary);
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    ${wholeOnPhone(".doc-panel-title")}
    .doc-panel-links {
      display: flex;
      gap: 10px;
      font-size: 12px;
    }
    .doc-panel-links a {
      color: var(--accent-light);
      text-decoration: none;
    }
    .doc-panel-links a:hover { text-decoration: underline; }
    @media (max-width: 700px) {
      /* A title too long to stand beside the buttons has a line of its own under them. */
      .doc-panel-header { flex-wrap: wrap; row-gap: 8px; }
      .doc-panel-title { order: 1; flex: 1 1 auto; }
      .doc-panel-links { margin-left: auto; }
    }
    .doc-panel-followup {
      flex-shrink: 0;
      color: var(--accent-light);
      text-decoration: none;
      font-size: 12px;
      border: 1px solid var(--border-secondary);
      padding: 4px 10px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .doc-panel-followup:hover { border-color: var(--accent); text-decoration: none; }
    /* The opt-in 📤 Share action is a <button> in the same header slot — a bare
       button inherits neither the page font nor a transparent background. */
    button.doc-panel-followup { background: none; font-family: inherit; cursor: pointer; }
    /* …and it is HIDDEN for a document no share route can serve (an unregistered
       source). Spelled out rather than left to the UA rule, because this control
       sits in a flex row where an author display rule would silently win. Class-
       scoped, not button-scoped: the ⬇ Export control is an <a> in the same row. */
    .doc-panel-followup[hidden] { display: none; }
    /* The opt-in 🗑 Delete action: same slot, same shape, but it destroys — so it
       reads as the danger colour on hover and never as an accent link. */
    button.doc-panel-danger:hover { border-color: var(--status-error); color: var(--ink-error); }
    button.doc-panel-danger:disabled { opacity: 0.5; cursor: progress; }
    /* --- ↻ Re-run ▾ : one header button that opens a small dropdown. The
       button is the same shape as its flat neighbours; the popup is the only
       new furniture, and it is positioned against a wrapper rather than the
       header row so it cannot be clipped by the row's own overflow. --- */
    .doc-panel-menu { position: relative; flex-shrink: 0; }
    .doc-panel-menu[hidden] { display: none; }
    .doc-panel-menu-pop {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 5;
      min-width: 240px;
      max-width: 340px;
      padding: 6px;
      background: var(--bg-panel);
      border: 1px solid var(--border-secondary);
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.35);
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
    }
    .doc-panel-menu-pop[hidden] { display: none; }
    .doc-panel-menu-item {
      background: none;
      border: none;
      font: inherit;
      font-size: 13px;
      color: var(--text-secondary);
      text-align: left;
      padding: 6px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: normal;
    }
    .doc-panel-menu-item:hover:not(:disabled) { background: var(--bg-surface); color: var(--text-primary); }
    .doc-panel-menu-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    /* --text-muted, a step above --text-dim, on both of the next two rules: a
       disabled item and the notes beside it are where this menu says WHY a run
       is not on offer. */
    .doc-panel-menu-item:disabled { color: var(--text-muted); cursor: not-allowed; }
    /* The ⋯ More menu's items: an <a> (Export) and buttons in one list. */
    a.doc-panel-menu-item { display: block; text-decoration: none; }
    .doc-panel-menu-item[hidden] { display: none; }
    /* Toward --text-primary, as the other items turn on hover. */
    .doc-panel-menu-danger:hover:not(:disabled) { color: color-mix(in srgb, var(--ink-error) 80%, var(--text-primary)); }
    .doc-panel-menu-danger:disabled { opacity: 0.5; cursor: progress; }
    /* The primary header action. --accent-hover, not --accent, under white
       text: #fff on the dark --accent measures 4.3:1, on --accent-hover 5.7:1
       (light: 6.9:1). */
    .doc-panel-followup.doc-panel-primary {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
      color: var(--on-accent);
      font-weight: 600;
    }
    .doc-panel-followup.doc-panel-primary:hover { border-color: var(--accent-light); }
    /* A note that warns (the re-run menu's integrated-corrections line):
       --ink-warning mixed toward the text, as .sum-fc-stale is. */
    .doc-panel-menu-note.doc-panel-menu-warn {
      color: color-mix(in srgb, var(--ink-warning) 55%, var(--text-primary));
    }
    .doc-panel-menu-rule { height: 1px; background: var(--border-primary); margin: 4px 2px; }
    .doc-panel-menu-note {
      font-size: 11px;
      line-height: 1.45;
      color: var(--text-muted);
      padding: 4px 10px 6px;
      white-space: normal;
    }
    /* The re-run's own status line, under the header and above the body: the
       menu closes on the click that starts a run, and the job card behind the
       overlay is not visible while the panel is open. */
    .doc-panel-notice {
      flex-shrink: 0;
      padding: 8px 20px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-secondary);
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-primary);
    }
    .doc-panel-notice[hidden] { display: none; }
    .doc-panel-notice.err { color: var(--ink-error); }
    /* The notice's one link (the "waterfall ↗" a stored prompt offers) had NO
       rule, so it fell through to the user agent's own #0000EE — 1.82:1 on
       --bg-surface in dark mode, effectively invisible. --accent-light measures
       7.37:1 dark and 5.77:1 light on that ground. */
    .doc-panel-notice a { color: var(--accent-light); text-decoration: underline; }
    .doc-panel-notice a:hover { text-decoration-thickness: 2px; }
    .doc-panel-body {
      flex: 1;
      overflow-y: auto;
      padding: 24px;
      color: var(--text-secondary);
      line-height: 1.7;
      font-size: 15px;
    }
    /* It has the focus so that the keys scroll it (docPanelFocusScript). */
    .doc-panel-body:focus { outline: none; }
    ${markdownContentStyles(".doc-panel-body")}
  `;
}

/** The 📤 Share button's id — shared by the render, the click handler and the
 *  dialog's click-away `openerIds` (an opener missing from that list dismisses
 *  the dialog its own click just opened). */
export const DOC_PANEL_SHARE_BTN_ID = "docPanelShare";

/** The ✓ Fact check button's id (opt-in `factcheck`, /summaries only) — the
 *  render and `sum-factcheck-client.ts`, which owns its click and visibility. */
export const DOC_PANEL_FACTCHECK_BTN_ID = "docPanelFactcheck";

/** The 🔎 Find links button's id (opt-in `findLinks`, /summaries only). */
export const DOC_PANEL_FIND_LINKS_BTN_ID = "docPanelFindLinks";

/** The ▶ Find on YouTube button's id (opt-in `discover`, /summaries only). */
export const DOC_PANEL_DISCOVER_BTN_ID = "docPanelDiscover";

/** The 🗑 Delete button's id — the render and the summaries page's click handler. */
export const DOC_PANEL_DELETE_BTN_ID = "docPanelDelete";
const DOC_PANEL_DELETE_TITLE = "Delete this summary from huginn, and the wiki draft written from it";

/** The ⬇ Export link's id — a plain download anchor the opener points at
 *  `GET /api/summaries/export?source=&docId=` for the document it shows. */
export const DOC_PANEL_EXPORT_LINK_ID = "docPanelExport";
const DOC_PANEL_EXPORT_TITLE = "Download this summary as a standalone HTML page, with its slides in a folder beside it";

/** The `↻ Re-run ▾` control: the wrapper (hidden for a source the re-run route
 *  cannot serve), the button that opens the menu, the popup the client fills
 *  from `GET /api/summaries/rerun/options`, and the status line under the
 *  header. Four ids rather than one, because the click handler, the click-away
 *  test and the SSE progress each address a different node. */
export const DOC_PANEL_RERUN_WRAP_ID = "docPanelRerunWrap";
export const DOC_PANEL_RERUN_BTN_ID = "docPanelRerun";
export const DOC_PANEL_RERUN_MENU_ID = "docPanelRerunMenu";
export const DOC_PANEL_RERUN_STATUS_ID = "docPanelRerunStatus";

/** The `⋯ More` menu (opt-in `moreMenu`): its wrapper (hidden when the
 *  panel shows no registered summary), its button, its `role="menu"` popup,
 *  and the Copy link item. Export and Delete keep their own ids inside it,
 *  so their click handlers and specs address them as before. */
export const DOC_PANEL_MORE_WRAP_ID = "docPanelMoreWrap";
export const DOC_PANEL_MORE_BTN_ID = "docPanelMore";
export const DOC_PANEL_MORE_MENU_ID = "docPanelMoreMenu";
export const DOC_PANEL_COPY_LINK_ID = "docPanelCopyLink";

/**
 * HTML markup for the slide-in doc panel overlay.
 *
 * `askFollowUp` (opt-in, default off) adds an "Ask a follow-up →" action to the
 * header that deep-links into `/research?q=<doc title>`. Only the page that wants
 * it passes the flag (the Summaries shelf) — the panel is shared by Research and
 * Search, where the action makes no sense (circular on Research, off-topic on
 * Search), so they call `docPanelHtml()` with no args and get byte-identical
 * markup. The opener JS (`openDocPanel` / `openSummaryDoc`) sets the href from the
 * current doc title, guarded by `if (el)` so it's a no-op when the flag is off.
 *
 * `share` is the SAME opt-in shape, for the 📤 Share button: it needs the page to
 * have mounted the share-dialog bundle (`shareDialogClientScript`) AND its CSS,
 * which only `/summaries` does. `/search`, `/research` and chat render this panel
 * too and pass neither flag, so their markup stays byte-identical.
 *
 * `remove` is the third opt-in, for the 🗑 Delete button: it posts to the gardener's
 * `backlog-doc-delete` route (huginn soft-delete + the source-drafter proposals
 * drafted from the doc), which only makes sense where the panel shows a CAPTURED
 * summary — `/summaries`. Search and Research show arbitrary collections.
 *
 * `exportPage` is the fourth, for the ⬇ Export link: a download of the summary
 * as a standalone HTML page with its quoted slides in a sibling folder
 * (`GET /api/summaries/export`). It is an ANCHOR, not a button: the browser's
 * own download handling is the whole client, so there is no fetch and no
 * bundle. Rendered hidden; the opener sets its href and reveals it.
 *
 * `moreMenu` is the fifth, and it changes the header's LAYOUT rather than
 * adding one control: the source link moves up next to the title, Export and
 * Delete move into a `⋯ More` menu beside a Copy link item, and Ask a
 * follow-up becomes the primary action at the end. Without it every flag
 * renders exactly as before.
 */
export function docPanelHtml(
  {
    askFollowUp = false,
    share = false,
    remove = false,
    exportPage = false,
    rerun = false,
    moreMenu = false,
    factcheck = false,
    findLinks = false,
    discover = false,
    back = "Back",
  }: {
    askFollowUp?: boolean;
    share?: boolean;
    remove?: boolean;
    exportPage?: boolean;
    rerun?: boolean;
    moreMenu?: boolean;
    factcheck?: boolean;
    /** 🔎 Find links (/summaries only); `sum-links-client.ts` owns its click and visibility. */
    findLinks?: boolean;
    /** ▶ Find on YouTube (/summaries only); `sum-discover-client.ts` owns its click and visibility. */
    discover?: boolean;
    /** The word on the button that closes it. */
    back?: string;
  } = {},
): string {
  const linksHtml = `
        <div class="doc-panel-links" id="docPanelLinks"></div>`;
  // With the ⋯ More menu (/summaries) Ask a follow-up is the primary action, right after the title in the DOM
  // as on screen, so Tab reaches it in the order it is seen.
  const followUpHtml = `
        <a class="doc-panel-followup${moreMenu ? " doc-panel-primary" : ""}" id="docPanelFollowUp" href="/research">Ask a follow-up &rarr;</a>`;
  const deleteHtml = moreMenu
    ? `
            <button class="doc-panel-menu-item doc-panel-menu-danger" id="${DOC_PANEL_DELETE_BTN_ID}" type="button" role="menuitem"
              title="${DOC_PANEL_DELETE_TITLE}">&#128465; Delete</button>`
    : `
        <button class="doc-panel-followup doc-panel-danger" id="${DOC_PANEL_DELETE_BTN_ID}" type="button"
          title="${DOC_PANEL_DELETE_TITLE}">&#128465; Delete</button>`;
  const exportHtml = moreMenu
    ? `
            <a class="doc-panel-menu-item" id="${DOC_PANEL_EXPORT_LINK_ID}" href="#" download hidden role="menuitem"
              title="${DOC_PANEL_EXPORT_TITLE}">&#11015; Export</a>`
    : `
        <a class="doc-panel-followup" id="${DOC_PANEL_EXPORT_LINK_ID}" href="#" download hidden
          title="${DOC_PANEL_EXPORT_TITLE}">&#11015; Export</a>`;
  const moreHtml = `
        <span class="doc-panel-menu" id="${DOC_PANEL_MORE_WRAP_ID}">
          <button class="doc-panel-followup" id="${DOC_PANEL_MORE_BTN_ID}" type="button"
            aria-haspopup="menu" aria-expanded="false" aria-controls="${DOC_PANEL_MORE_MENU_ID}"
            aria-label="More actions" title="More actions">&#8943; More</button>
          <div class="doc-panel-menu-pop" id="${DOC_PANEL_MORE_MENU_ID}" role="menu" aria-label="More actions" hidden>${exportPage ? exportHtml : ""}
            <button class="doc-panel-menu-item" id="${DOC_PANEL_COPY_LINK_ID}" type="button" role="menuitem"
              title="Copy a link that opens this summary">&#128279; Copy link</button>${remove ? deleteHtml : ""}
          </div>
        </span>`;
  return `
  <div class="doc-overlay" id="docOverlay" onclick="if(event.target===this)closeDocPanel()">
    <div class="doc-panel">
      <div class="doc-panel-header">
        <button class="doc-panel-close" onclick="closeDocPanel()">&larr; ${back}</button>
        <span class="doc-panel-title" id="docPanelTitle"></span>${moreMenu ? `${askFollowUp ? followUpHtml : ""}${linksHtml}` : ""}${rerun ? `
        <span class="doc-panel-menu" id="${DOC_PANEL_RERUN_WRAP_ID}" hidden>
          <button class="doc-panel-followup" id="${DOC_PANEL_RERUN_BTN_ID}" type="button"
            aria-haspopup="menu" aria-expanded="false" aria-controls="${DOC_PANEL_RERUN_MENU_ID}"
            title="Summarize this document again from the transcript it stored">&#8635; Re-run &#9662;</button>
          <div class="doc-panel-menu-pop" id="${DOC_PANEL_RERUN_MENU_ID}" role="menu" hidden></div>
        </span>` : ""}${share ? `
        <button class="doc-panel-followup" id="${DOC_PANEL_SHARE_BTN_ID}" type="button"
          title="Turn this summary into a post you can paste into Slack or an email">&#128228; Share</button>` : ""}${factcheck ? `
        <button class="doc-panel-followup" id="${DOC_PANEL_FACTCHECK_BTN_ID}" type="button" hidden
          title="Check this summary's claims against the web">&#10003; Fact check</button>` : ""}${findLinks ? `
        <button class="doc-panel-followup" id="${DOC_PANEL_FIND_LINKS_BTN_ID}" type="button" hidden
          title="Find the posts, papers, repos and tools this summary names but does not link">&#128270; Find links</button>` : ""}${discover ? `
        <button class="doc-panel-followup" id="${DOC_PANEL_DISCOVER_BTN_ID}" type="button" hidden
          title="Search YouTube for videos you have not summarized yet, picked from this one">&#9654; Find on YouTube</button>` : ""}${moreMenu ? moreHtml : `${remove ? deleteHtml : ""}${exportPage ? exportHtml : ""}`}${askFollowUp && !moreMenu ? followUpHtml : ""}${moreMenu ? "" : linksHtml}
      </div>${rerun ? `
      <div class="doc-panel-notice" id="${DOC_PANEL_RERUN_STATUS_ID}" hidden></div>` : ""}
      <div class="doc-panel-body" id="docPanelBody"></div>
    </div>
  </div>`;
}

/**
 * The overrides every client `renderMarkdown` installs on the page's ONE global
 * marked: raw HTML escaped, and links written here rather than by marked.
 * marked leaves character references in `token.href` and writes it with `&`
 * unescaped, so `&#106;avascript:` passed a scheme check and the browser
 * decoded it into a live link. The override decodes first, checks the result
 * with `isSafeLinkHref` (failing links become their text), then writes the
 * href HTML-escaped, so the attribute decodes to the `encodeURI` form of the
 * checked string, with the same scheme.
 * `encodeURI` + `%25` → `%` is marked's own `cleanUrl`. The doc panel and the
 * summaries job card share the `__sanitized` flag, so both must install this
 * same snippet — whichever runs first decides for the page.
 */
export function sanitizedMarkedInstallScript(): string {
  return `if (typeof marked.use === 'function' && !marked.__sanitized) {
        var isSafeLinkHref = ${isSafeLinkHref.toString()};
        var decodeBasicCharRefs = ${decodeBasicCharRefs.toString()};
        marked.use({ renderer: {
          html: function(token) { return esc(token.raw || token.text || ''); },
          link: function(token) {
            var text = this.parser.parseInline(token.tokens);
            var href = decodeBasicCharRefs(String(token.href || ''));
            if (!isSafeLinkHref(href)) return text;
            try { href = encodeURI(href).replace(/%25/g, '%'); } catch (e) { return text; }
            var title = token.title ? ' title="' + esc(decodeBasicCharRefs(String(token.title))) + '"' : '';
            return '<a href="' + esc(href) + '"' + title + '>' + text + '</a>';
          }
        } });
        marked.__sanitized = true;
      }`;
}

/**
 * Shows and hides the panel, with the keyboard: its text has the focus while it is open, so the arrows
 * scroll it, and what opened it gets the focus back. For `docPanelScript`, and for the summaries page,
 * whose own open and close replace that script.
 */
export function docPanelFocusScript(): string {
  return `
    ${heldEnterScript()}
    var docPanelOpener = null;
    function showDocPanel() {
      var overlay = document.getElementById('docOverlay');
      // Another document opened from inside it: the first opener stays.
      if (overlay.classList.contains('visible')) return;
      docPanelOpener = document.activeElement;
      overlay.classList.add('visible');
      document.body.style.overflow = 'hidden';
      var body = document.getElementById('docPanelBody');
      body.tabIndex = -1;
      body.focus({ preventScroll: true });
    }
    // The focus moves only when the panel had it, or nothing had. An opener that is gone or hidden takes none.
    function hideDocPanel() {
      var overlay = document.getElementById('docOverlay');
      if (!overlay.classList.contains('visible')) return;
      var held = document.activeElement === document.body || overlay.contains(document.activeElement);
      overlay.classList.remove('visible');
      document.body.style.overflow = '';
      if (held && docPanelOpener) docPanelOpener.focus({ preventScroll: true });
      docPanelOpener = null;
    }
  `;
}

/** Inline JS for opening/closing the doc panel. Requires esc() and marked.js to be available. */
/** The panel's texts, as expressions of its script; `err` is the error. */
const DOC_PANEL_SAYS = { open: "'Open source'", loading: "'Loading document...'", failed: "'Failed to load: ' + err.message" };

export function docPanelScript(says = DOC_PANEL_SAYS): string {
  return `
    function renderMarkdown(text) {
      if (typeof marked === 'undefined') return '<pre>' + esc(text) + '</pre>';
      // Escape raw HTML and drop unsafe link schemes (untrusted markdown, no CSP).
      ${sanitizedMarkedInstallScript()}
      // A summary's fact-check block: sentinel lines out, callout styled.
      return styleFactcheckCallouts(marked.parse(dropFactcheckSentinelLines(text)));
    }
    ${factcheckCalloutScript()}
    ${docPanelFocusScript()}

    // A document's \`url\` is stored data of any scheme: it becomes a live href
    // only when isSafeLinkHref allows it; otherwise no "Open source" link.
    var docPanelSafeHref = ${isSafeLinkHref.toString()};

    // Point the opt-in "Ask a follow-up" header action at /research?q=<title>.
    // No-op unless the page rendered the button via docPanelHtml({askFollowUp:true}).
    // A document in a registered summary source's collection (SUMMARY_SOURCES)
    // also names itself (factcheck=<source>:<docId>), so the follow-up sees its
    // saved fact check; a document in any other collection gets the bare link.
    var DOC_PANEL_SUMMARY_SOURCE_BY_COLLECTION = ${JSON.stringify(Object.fromEntries(SUMMARY_SOURCES.map((s) => [s.collection, s.id]))).replace(/</g, "\\u003c")};
    function setFollowUpHref(title, collection, docId) {
      var el = document.getElementById('docPanelFollowUp');
      if (!el || !title) return;
      var href = '/research?q=' + encodeURIComponent(title);
      var source = collection && Object.prototype.hasOwnProperty.call(DOC_PANEL_SUMMARY_SOURCE_BY_COLLECTION, collection)
        ? DOC_PANEL_SUMMARY_SOURCE_BY_COLLECTION[collection] : null;
      if (source && docId) href += '&factcheck=' + encodeURIComponent(source + ':' + docId);
      el.href = href;
    }

    function openDocPanel(collection, docId, webUrl) {
      var titleEl = document.getElementById('docPanelTitle');
      var linksEl = document.getElementById('docPanelLinks');
      var bodyEl = document.getElementById('docPanelBody');

      titleEl.textContent = docId.replace(/\\.md$/, '').split('/').pop();
      setFollowUpHref(titleEl.textContent, collection, docId);
      linksEl.innerHTML = webUrl && docPanelSafeHref(webUrl)
        ? '<a href="' + esc(webUrl) + '" target="_blank" rel="noopener">' + ${says.open} + ' &rarr;</a>'
        : '';
      bodyEl.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-dim)">' + ${says.loading} + '</div>';
      showDocPanel();

      var encodedDocId = docId.split('/').map(encodeURIComponent).join('/');
      fetch('/api/search/document/' + encodeURIComponent(collection) + '/' + encodedDocId)
        .then(function(res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function(doc) {
          titleEl.textContent = (doc.id || docId).replace(/\\.md$/, '').split('/').pop();
          setFollowUpHref(titleEl.textContent, collection, docId);
          if (doc.url && docPanelSafeHref(doc.url)) {
            linksEl.innerHTML = '<a href="' + esc(doc.url) + '" target="_blank" rel="noopener">' + ${says.open} + ' &rarr;</a>';
          }
          var text = doc.text || '';
          var cleaned = text.replace(/^\\[.*?\\]\\n*/, '');
          bodyEl.innerHTML = renderMarkdown(cleaned);
        })
        .catch(function(err) {
          bodyEl.innerHTML = '<div style="color:var(--ink-error);padding:40px;text-align:center">' + esc(${says.failed}) + '</div>';
        });
    }

    function closeDocPanel() { hideDocPanel(); }

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && document.getElementById('docOverlay').classList.contains('visible')) {
        closeDocPanel();
      }
    });
  `;
}
