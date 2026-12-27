/**
 * `GET /wiki?…&panel=1`: the reader inside the chat's source panel
 * (`src/chat/views/components/source-panel-browser.ts`). Only the page is
 * shown, and it is a guest there: it shares the browser's storage with the
 * reader's own tab, so it may write nothing. It never leaves its page, and in
 * it a page is only read. All of that only inside a frame: in a window of its
 * own the same address becomes the ordinary reader's.
 */
import { CULL_GO_ATTR } from "./wiki-cull-view.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR } from "./wiki-read-slice.ts";
import { SEL_BAR_ID, SEL_MENU_ID } from "./wiki-selection-menu-model.ts";

export const WIKI_PANEL_CLASS = "wiki-panel";
/** On the reader's line in place of a page it could not show: `gone` when the wiki has no such page, else `failed`. */
export const WIKI_LOAD_ERROR_ATTR = "data-load-error";
/** On the article: the fingerprint of the page's text it is drawn from, so the panel knows whether the page is as it was. */
export const WIKI_PAGE_HASH_ATTR = "data-page-hash";
/** On a link to the page itself that must open a new tab all the same. */
export const WIKI_PANEL_OUT_ATTR = "data-panel-out";

/** Is the reader open in the chat's source panel? */
export function wikiPanelFlag(): boolean {
  return typeof document !== "undefined" && !!document.body?.classList?.contains(WIKI_PANEL_CLASS);
}

export function wikiPanelStyles(): string {
  const b = `body.${WIKI_PANEL_CLASS}`;
  // The controls that write a page, ask a model or start a chat; the last one asks from a key's card.
  const sends = [...WIKI_READ_SLICE_HIDDEN_SELECTOR.split(","), "[data-key-trace]"].map((s) => `${b} ${s.trim()}`).join(", ");
  // Around the page only these stand: the line about an old copy, the dates, and in the head the title, the state
  // and the mark on a retired page. The panes, the page list, the dates and the head are named by what stays. What is
  // new under `body`, between the dates and the article, beside the article or inside the state is shown until it is named here.
  const hidden = [
    "> header", ".wiki-focus-bar", `#${SEL_BAR_ID}`, `#${SEL_MENU_ID}`, ".wiki-sec",
    ".wiki-layout > :not(#wikiRailPane, .wiki-pane:nth-child(2))",
    "#wikiRailPane > :not(.wiki-browse-head)", ".wiki-browse-head > :not(#wikiMirrorStatus)",
    "#wikiBreadcrumb > :not(.wiki-bc-date, .wiki-bc-date-one)",
    ".wiki-article-head > :not(h1, .wiki-subtitle, .wiki-cull-banner, .wiki-status-line)",
    ".wiki-status-line > :not(.wiki-sl-state, .wiki-sl-flags)",
    // In the text: it opens in the side pane.
    "[data-explained-mark]",
  ].map((s) => `${b} ${s}`).join(", ");
  return `
    :root { --header-h: 0px !important; }
    ${hidden} { display: none !important; }
    ${sends} { display: none !important; }
    /* The line about an old copy stands in the page list's pane, which gives it no box of its own. */
    ${b} #wikiRailPane, ${b} .wiki-browse-head { display: contents !important; }
    ${b} #wikiMirrorStatus { flex: none; margin: 8px 20px; }
    ${b} .wiki-layout { display: flex; flex-direction: column; gap: 0; height: 100vh; padding: 0; }
    ${b} .wiki-layout > .wiki-pane { flex: 1; min-height: 0; border: 0; border-radius: 0; visibility: visible !important; }
    ${b} #wikiBreadcrumb { padding: 6px 20px; }
    ${b} .wiki-article-wrap { padding: 16px 20px 40vh; }
    /* The sentence the chat's card quotes, in the card's own colour. */
    ${b} mark.src-place { background: color-mix(in srgb, var(--status-warning) 30%, transparent); color: inherit; border-radius: 2px; box-shadow: 0 0 0 2px color-mix(in srgb, var(--status-warning) 30%, transparent); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    /* Tab from the panel's head comes here. */
    ${b} mark.src-place:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 3px; }
    ${b} .wiki-article:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 6px; }
    ${b} .wiki-article:focus:not(:focus-visible) { outline: none; }
  `;
}

/**
 * Runs before every other script on the page. What the panel may not do is
 * turned off here, once for the whole reader, because it writes, sends, listens
 * for keys and follows links in many files, and a new one would be forgotten.
 */
export function wikiPanelScript(): string {
  return `(function () {
    // First of all: the browser draws nothing of a page that is replaced from here.
    if (window.top === window) {
      var plain = new URL(location.href);
      plain.searchParams.delete('panel');
      location.replace(plain.href);
      return;
    }
    ['setItem', 'removeItem', 'clear'].forEach(function (name) { Storage.prototype[name] = function () {}; });
    var ask = window.fetch;
    window.fetch = function (to, how) {
      var method = (how && how.method) || (to && to.method) || 'GET';
      return /^(GET|HEAD)$/i.test(method) ? ask.apply(window, arguments) : Promise.reject(new TypeError('The panel only reads'));
    };
    navigator.sendBeacon = function () { return false; };

    function samePage(url) {
      return url.origin === location.origin && url.pathname === location.pathname
        && url.searchParams.get('relPath') === new URLSearchParams(location.search).get('relPath')
        && (url.searchParams.get('wiki') || '') === (new URLSearchParams(location.search).get('wiki') || '');
    }
    // replace(): a step inside the frame must not become a step of the chat page's Back.
    function scrollTo(hash) { location.replace(hash === location.hash ? '#' : hash); if (location.hash !== hash) location.replace(hash); }
    // A drawing's link has its address in xlink:href, and its .href is no string.
    function linkAt(from) { return from && from.closest ? from.closest(':is(a, area)[*|href]') : null; }
    function addressOf(link) { return link.getAttribute('href') === null ? link.getAttribute('xlink:href') : link.getAttribute('href'); }
    function urlOf(address) { try { return new URL(address, document.baseURI); } catch (e) { return null; } }
    // The browser's own way to ask for a new tab or window.
    function asksForTab(e) { return e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey; }
    function openTab(url) { if (url && /^(https?|mailto):$/.test(url.protocol)) window.open(url.href, '_blank', 'noopener'); }

    window.addEventListener('click', function (e) {
      var from = e.target && e.target.closest ? e.target : null;
      var go = from && !linkAt(from) && from.closest('[data-series-go], [${CULL_GO_ATTR}], [data-relpath]');
      if (!go || from.closest('button:not([data-series-go]):not([data-relpath])')) return follow(e);
      e.preventDefault(); e.stopImmediatePropagation();
      var to = new URL('/wiki', location.origin), wiki = new URLSearchParams(location.search).get('wiki');
      if (wiki) to.searchParams.set('wiki', wiki);
      to.searchParams.set('relPath', go.getAttribute('data-series-go') || go.getAttribute('${CULL_GO_ATTR}') || go.getAttribute('data-relpath'));
      openTab(to);
    }, true);
    window.addEventListener('auxclick', function (e) { if (e.button === 1) follow(e); }, true);
    // A link inside the page scrolls, every other one opens a new tab.
    function follow(e) {
      var link = linkAt(e.target);
      if (!link || addressOf(link).charAt(0) === '#') return;
      e.preventDefault(); e.stopImmediatePropagation();
      var url = urlOf(addressOf(link));
      if (url && samePage(url) && url.hash && !asksForTab(e) && !link.hasAttribute('${WIKI_PANEL_OUT_ATTR}')) scrollTo(url.hash);
      else openTab(url);
    }
    // A bare '#' link that no reader handler took.
    window.addEventListener('click', function (e) {
      var link = !e.defaultPrevented && !asksForTab(e) && linkAt(e.target), url = link && urlOf(addressOf(link));
      if (url && addressOf(link).charAt(0) === '#' && url.hash) { e.preventDefault(); scrollTo(url.hash); }
    });
    // A form that the reader does not answer itself.
    window.addEventListener('submit', function (e) {
      var by = e.submitter, form = e.target;
      var method = ((by && by.getAttribute('formmethod')) || form.getAttribute('method') || 'get').toLowerCase();
      if (e.defaultPrevented || method === 'dialog') return;
      e.preventDefault();
      var url = method === 'get' && urlOf((by && by.getAttribute('formaction')) || form.getAttribute('action') || '');
      if (url) url.search = new URLSearchParams(new FormData(form, by));
      openTab(url);
    });
    // Only the keys that move in a page, press what has the focus or close what is open reach the reader.
    // The others are its shortcuts, or the browser's, which nothing here holds back.
    // A modifier alone passes: it tells the chat that the reader has touched the page, before a copy or a find.
    window.addEventListener('keydown', function (e) {
      if (/^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !/^(Escape|Tab|Enter| |Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(e.key)) e.stopImmediatePropagation();
    }, true);
  })();`;
}
