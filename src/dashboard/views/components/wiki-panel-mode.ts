/**
 * `GET /wiki?…&panel=1`: the reader inside the chat's source panel
 * (`src/chat/views/components/source-panel-browser.ts`). Only the page is
 * shown, and it is a guest there: it shares the browser's storage with the
 * reader's own tab, so it may write nothing.
 */
import { CULL_GO_ATTR } from "./wiki-cull-view.ts";
import { SEL_BAR_ID, SEL_MENU_ID } from "./wiki-selection-menu-model.ts";

export const WIKI_PANEL_CLASS = "wiki-panel";
/** On the reader's line in place of a page it could not show: `gone` when the wiki has no such page, else `failed`. */
export const WIKI_LOAD_ERROR_ATTR = "data-load-error";

export function wikiPanelStyles(): string {
  const b = `body.${WIKI_PANEL_CLASS}`;
  return `
    :root { --header-h: 0px !important; }
    ${b} > header, ${b} #wikiBreadcrumb, ${b} .wiki-focus-bar, ${b} #${SEL_BAR_ID}, ${b} #${SEL_MENU_ID},
    ${b} .wiki-layout > :not(.wiki-pane:nth-child(2)) { display: none !important; }
    ${b} .wiki-layout { display: block; height: 100vh; padding: 0; }
    ${b} .wiki-layout > .wiki-pane { height: 100%; border: 0; border-radius: 0; visibility: visible !important; }
    ${b} .wiki-article-wrap { padding: 16px 20px 40vh; }
    /* The sentence the chat's card quotes, in the card's own colour. */
    ${b} mark.src-place { background: color-mix(in srgb, var(--status-warning) 30%, transparent); color: inherit; border-radius: 2px; box-shadow: 0 0 0 2px color-mix(in srgb, var(--status-warning) 30%, transparent); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
  `;
}

/**
 * Runs before every other script on the page. One switch turns all writes off:
 * the reader writes from many files, and a new one would be forgotten. Then
 * the links: a link inside the page scrolls, every other one opens a new tab.
 */
export function wikiPanelScript(): string {
  return `(function () {
    ['setItem', 'removeItem', 'clear'].forEach(function (name) { Storage.prototype[name] = function () {}; });

    function samePage(url) {
      return url.origin === location.origin && url.pathname === location.pathname
        && url.searchParams.get('relPath') === new URLSearchParams(location.search).get('relPath')
        && (url.searchParams.get('wiki') || '') === (new URLSearchParams(location.search).get('wiki') || '');
    }
    // replace(): a step inside the frame must not become a step of the chat page's Back.
    function scrollTo(hash) { location.replace(hash === location.hash ? '#' : hash); if (location.hash !== hash) location.replace(hash); }

    window.addEventListener('click', function (e) {
      var from = e.target && e.target.closest ? e.target : null;
      var link = from && from.closest('a[href]');
      var go = from && !link && from.closest('[data-series-go], [${CULL_GO_ATTR}], [data-relpath]');
      if (go && !from.closest('button:not([data-series-go]):not([data-relpath])')) {
        e.preventDefault(); e.stopImmediatePropagation();
        var to = new URL('/wiki', location.origin), wiki = new URLSearchParams(location.search).get('wiki');
        if (wiki) to.searchParams.set('wiki', wiki);
        to.searchParams.set('relPath', go.getAttribute('data-series-go') || go.getAttribute('${CULL_GO_ATTR}') || go.getAttribute('data-relpath'));
        window.open(to.href, '_blank', 'noopener');
        return;
      }
      if (!link || link.getAttribute('href').charAt(0) === '#') return;
      var url = new URL(link.href, location.href);
      e.stopImmediatePropagation();
      if (samePage(url) && url.hash) { e.preventDefault(); scrollTo(url.hash); return; }
      link.target = '_blank';
      link.rel = 'noopener';
    }, true);
    // A bare '#' link that no reader handler took.
    window.addEventListener('click', function (e) {
      var link = !e.defaultPrevented && e.target.closest && e.target.closest('a[href^="#"]');
      if (link && link.hash) { e.preventDefault(); scrollTo(link.hash); }
    });
    // The reader's one-letter keys drive its page list, side pane and theme.
    window.addEventListener('keydown', function (e) {
      if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey
        && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '') && !e.target.isContentEditable) e.stopImmediatePropagation();
    }, true);
  })();`;
}
