/**
 * The find box on every page but the reader: the small piece each page's
 * header carries. It has the key (⌘K, Ctrl+K where there is no ⌘), the button
 * and muninn's own pages. A press draws the empty box and puts the focus in
 * its field AT ONCE, and only then fetches the rest (`find-box-browser.ts`,
 * served at `FIND_BOX_PATH`): waiting for it first would put the first letters
 * in the chat's message, and an iPhone would not show its keyboard. Until the
 * rest has come this piece keeps the keys to itself, closes on Escape and
 * remembers an Enter; then the palette takes the field over with what is typed
 * in it, and every later press goes straight to it.
 *
 * In the reader the header gets the button and the list of pages alone: its
 * own palette has the keys there, and two pieces answering ⌘K would close what
 * the other opened.
 */
import type { OwnPage } from "./wiki-find.ts";
import { FIND_BOX_LOST, FIND_INPUT_ID, FIND_LIST_ID, FIND_SCRIM_ID, NAV_FIND_ID, findFrameStyles, findPaletteHtml, isFindToggleKey, isMacPlatform } from "./wiki-find-view.ts";
import { MODAL_SELECTOR, closeNavMenu, modalOpen } from "./wiki-panes.ts";

export const FIND_BOX_PATH = "/find-box.js";

/**
 * Windows that lie above the box and have no `role="dialog"`, so `modalOpen`
 * does not see them: the document window, a new thread, the prompt and the
 * connector windows, and the panel about a user, by what covers the page under
 * it. They must not get the role: `j` and `k` would stop on Summaries while a
 * text is open. Not `.detail-panel.open`: Graph's side panel has that class
 * too, and covers nothing.
 */
export const WINDOWS_ABOVE = "#docOverlay.visible, .thread-modal-backdrop.visible, .prompt-modal-backdrop.visible, .connector-modal-backdrop.visible, #detailOverlay.open";

/** What the small piece and the rest share, on `window.__find`. */
export interface FindBoxShared {
  own: OwnPage[];
  /** The rest, once it has come. */
  code: { open(): void; close(): void } | null;
  /** The box as it was drawn, when it is open. */
  handOver?(): { opener: HTMLElement | null; enter: boolean; down: number } | null;
}

const GLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>';

declare global {
  interface Window {
    __find?: FindBoxShared;
  }
}

export function findButtonHtml(): string {
  return `<button type="button" class="nav-find" id="${NAV_FIND_ID}" title="Find a page (⌘K, or Ctrl+K)" aria-label="Find a page" aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K">${GLASS}</button>`;
}

const inScript = (v: unknown): string => JSON.stringify(v).replace(/</g, "\\u003c");

export function findBoxHtml(own: readonly OwnPage[], reader: boolean): string {
  const shared = `var F = window.__find = { own: ${inScript(own)}, code: null };`;
  if (reader) return `<script>(function() { if (!window.__find) { ${shared} } })();</script>`;
  return `<style>${findFrameStyles()}
    /* Above what a page has of its own. What lies above this is asked about before the box opens. */
    .wiki-find-scrim { z-index: 1250; }
    .wiki-find-empty a { display: block; padding: 6px 0; }
  </style>
  <script>(function() {
    if (window.__find) return;
    ${shared}
    var MODAL_SELECTOR = ${JSON.stringify(MODAL_SELECTOR)}, modalOpen = ${modalOpen.toString()}, closeNavMenu = ${closeNavMenu.toString()};
    var isFindToggleKey = ${isFindToggleKey.toString()}, isMacPlatform = ${isMacPlatform.toString()};
    var mac = isMacPlatform(navigator.platform || navigator.userAgent || ''), opener = null, enter = false, down = 0, script = null;
    var box = function() { return document.getElementById(${JSON.stringify(FIND_SCRIM_ID)}); };
    var field = function() { return document.getElementById(${JSON.stringify(FIND_INPUT_ID)}); };
    function close(back) {
      if (box()) box().remove();
      if (back && opener && opener.isConnected) opener.focus();
      opener = null;
    }
    function open() {
      if (box()) return;
      if (F.code) return F.code.open();
      var at = document.activeElement, scrim = document.createElement('div');
      opener = at instanceof HTMLElement && at !== document.body ? at : null;
      enter = false;
      down = 0;
      scrim.className = 'wiki-find-scrim';
      scrim.id = ${JSON.stringify(FIND_SCRIM_ID)};
      scrim.innerHTML = ${inScript(findPaletteHtml(true))};
      // Once the rest has come these are the palette's.
      scrim.addEventListener('keydown', function(e) {
        if (F.code) return;
        if (e.isComposing || e.keyCode === 229) { /* the composition's key */ }
        else if (e.key === 'Escape' || isFindToggleKey(e, mac)) { e.preventDefault(); close(true); }
        else if (e.key === 'Tab') {
          // Round the field and the links \`lost\` puts there.
          e.preventDefault();
          var all = [field()].concat(Array.from(scrim.querySelectorAll('a'))), n = all.length;
          all[(Math.max(all.indexOf(document.activeElement), 0) + (e.shiftKey ? n - 1 : 1)) % n].focus();
        }
        else if (e.key === 'Enter' && e.repeat) e.preventDefault();
        else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target === field()) {
          e.preventDefault();
          // An Enter that waits has chosen its row.
          if (!enter) down = Math.max(down + (e.key === 'ArrowDown' ? 1 : -1), 0);
        }
        else if (e.key === 'Enter' && e.target === field()) { e.preventDefault(); enter = !e.shiftKey && !e.metaKey && !e.ctrlKey && !!field().value.trim(); load(); }
        e.stopPropagation();
      });
      // A letter, or going to a link, takes an Enter back. Safari gives a link no focus at a click.
      scrim.addEventListener('input', function() { enter = false; down = 0; });
      scrim.addEventListener('focusin', function(e) { if (e.target.closest('a')) enter = false; });
      scrim.addEventListener('mousedown', function(e) { if (!F.code && e.target === scrim) { e.preventDefault(); close(true); } });
      scrim.addEventListener('click', function(e) {
        if (F.code) return;
        if (e.target.closest('a')) enter = false;
        if (e.target.closest('[data-find-close]')) close(true);
      });
      if (!mac) scrim.querySelectorAll('kbd').forEach(function(k) { if (k.textContent === '⌘') k.textContent = 'Ctrl'; });
      document.body.appendChild(scrim);
      field().focus();
      load();
    }
    F.handOver = function() { return box() ? { opener: opener, enter: enter, down: down } : null; };
    function load() {
      if (script) return;
      script = document.createElement('script');
      script.src = ${JSON.stringify(FIND_BOX_PATH)};
      // A 200 that is not the box (a login page) loads but defines nothing.
      script.onload = function() { if (!F.code) lost(); };
      script.onerror = lost;
      document.head.appendChild(script);
    }
    /** Enter tries again, and so does the next time it is opened. Until then muninn's own pages, as plain links. */
    function lost() {
      script.remove();
      script = null;
      // Nothing waits any more: arrows count again.
      enter = false;
      var list = document.getElementById(${JSON.stringify(FIND_LIST_ID)}), say = document.createElement('div');
      // Drawn once: a new try that fails must not take the link that has the focus.
      if (!list || list.querySelector('a')) return;
      say.className = 'wiki-find-empty';
      say.textContent = ${JSON.stringify(FIND_BOX_LOST)};
      F.own.forEach(function(p) {
        var a = document.createElement('a');
        a.href = p.href;
        a.textContent = p.label;
        say.appendChild(a);
      });
      list.replaceChildren(say);
    }
    document.addEventListener('keydown', function(e) {
      if (!isFindToggleKey(e, mac) || box() || modalOpen(document) || document.querySelector(${JSON.stringify(WINDOWS_ABOVE)})) return;
      e.preventDefault();
      closeNavMenu(document);
      open();
    });
    document.addEventListener('click', function(e) { if (e.target instanceof Element && e.target.closest('#${NAV_FIND_ID}')) open(); });
    // Back brings a page out of the browser's memory as it was left.
    window.addEventListener('pagehide', function() { if (F.code) F.code.close(); else close(false); });
  })();</script>`;
}
