/// <reference lib="dom" />
/**
 * The header's two keys (D3 in mimir `plans/muninn-wiki-page-header-more`):
 * `m` opens and closes «Mer», `?` opens a sheet listing the reader's keys and
 * what the marks mean. ⇧M, the site menu, stays with `shared-styles.ts`.
 *
 * The sheet is a modal dialog: it takes focus, keeps it, and stops every key
 * at its own root, as the find palette does, so no document-level shortcut
 * (`f`, `t`, `v`, `g`, `]`) fires under it. Escape, its Close button or a
 * click outside closes it (a press that starts inside it and ends outside is
 * a drag, not that click), and focus goes back to what had it, or to «Mer»
 * when that is gone. A page change closes it ({@link closeKeySheet}, called
 * by `renderBreadcrumb` and `hideBreadcrumb`). Its content is the bar's inert
 * `<template>` ({@link keySheetTemplateHtml}), drawn with the page's
 * language; the open sheet is found in the DOM, so this module keeps no state.
 *
 * Nothing runs at import; the one document listener is `boot()`'s.
 */

import { escHtml as esc } from "./escape.ts";
import { KEY_SHEET_WORDS, READER_KEYS } from "../../../format/quiet-header.ts";
import type { IdLabels } from "../../../format/reader-lens.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { navMenuOpen, readerKeyEventOf, readerKeyRefused, type ReaderKeyEvent } from "./wiki-panes.ts";
import { legendHtml, toggleBarMore } from "./wiki-quiet-header.ts";
import { isMacPlatform } from "./wiki-find-view.ts";

export const KEY_SHEET_ID = "wikiKeySheet";
export const KEY_SHEET_TPL_ID = "wikiKeySheetTpl";
const SCRIM_CLASS = "wiki-key-sheet-scrim";

/** Close an open sheet without moving focus: the page under it is changing. */
export function closeKeySheet(): void {
  document.querySelector(`.${SCRIM_CLASS}`)?.remove();
}

/** The sheet's content, as an inert template the bar carries. The find key
 *  is the platform's: ⌘K on a Mac, Ctrl K elsewhere (`isFindToggleKey`). */
export function keySheetTemplateHtml(
  lang: QuestionLanguage,
  idLabels?: IdLabels,
  mac: boolean = typeof navigator !== "undefined" && isMacPlatform(navigator.platform || navigator.userAgent || ""),
): string {
  const w = KEY_SHEET_WORDS[lang];
  const rows = READER_KEYS.map(
    (k) =>
      `<div class="wiki-key-row"><span>${esc(k.what[lang])}</span><span>` +
      k.keys.map((x) => `<kbd>${esc(x === "⌘K" && !mac ? "Ctrl K" : x)}</kbd>`).join(" ") +
      `</span></div>`,
  ).join("");
  return (
    `<template id="${KEY_SHEET_TPL_ID}">` +
    `<h2 class="wiki-key-sheet-title" id="${KEY_SHEET_ID}Title">${esc(w.title)}</h2>` +
    `<h3>${esc(w.keys)}</h3><div class="wiki-key-grid">${rows}</div>` +
    legendHtml(lang, idLabels) +
    `<button type="button" class="wiki-key-sheet-close">${esc(w.close)}</button>` +
    `</template>`
  );
}

/** What a keydown asks of the header: `m` (or `M` under Caps Lock, never with
 *  Shift: ⇧M is the site menu's) opens «Mer», `?` opens the sheet. */
export function headerKeyAction(e: ReaderKeyEvent & { shiftKey: boolean }): "more" | "sheet" | null {
  if (readerKeyRefused(e)) return null;
  if (e.key === "?") return "sheet";
  if ((e.key === "m" || e.key === "M") && !e.shiftKey) return "more";
  return null;
}

/** `boot()`'s keydown: `m` and `?` while the bar is displayed. */
export function onHeaderKey(e: KeyboardEvent): void {
  const act = headerKeyAction(readerKeyEventOf(e));
  if (!act || navMenuOpen(document)) return;
  const bar = document.getElementById("wikiBreadcrumb");
  if (!bar || bar.style.display === "none") return;
  if (act === "more" ? toggleBarMore(bar) : openKeySheet(bar)) e.preventDefault();
}

/** Open the sheet from `bar`'s template; false when the bar has none. */
export function openKeySheet(bar: HTMLElement): boolean {
  const tpl = bar.querySelector<HTMLTemplateElement>(`template#${KEY_SHEET_TPL_ID}`);
  if (!tpl) return false;
  if (document.getElementById(KEY_SHEET_ID)) return true;
  const opener = document.activeElement as HTMLElement | null;
  const scrim = document.createElement("div");
  scrim.className = SCRIM_CLASS;
  const sheet = document.createElement("div");
  sheet.id = KEY_SHEET_ID;
  sheet.className = "wiki-key-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", `${KEY_SHEET_ID}Title`);
  sheet.tabIndex = -1;
  sheet.appendChild(tpl.content.cloneNode(true));
  scrim.appendChild(sheet);
  const close = () => {
    scrim.remove();
    const to = opener?.isConnected ? opener : bar.querySelector<HTMLElement>("#wikiMoreBtn");
    to?.focus({ preventScroll: true });
  };
  const closeBtn = sheet.querySelector<HTMLButtonElement>(".wiki-key-sheet-close");
  closeBtn?.addEventListener("click", close);
  // An outside click is a press AND a release on the scrim: a drag between
  // the sheet and the scrim, either way, lands its click on the scrim too,
  // their common ancestor.
  let pressedOnScrim = false;
  let releasedOnScrim = false;
  scrim.addEventListener("mousedown", (e) => {
    pressedOnScrim = e.target === scrim;
  });
  scrim.addEventListener("mouseup", (e) => {
    releasedOnScrim = e.target === scrim;
  });
  scrim.addEventListener("click", (e) => {
    if (e.target === scrim && pressedOnScrim && releasedOnScrim) close();
  });
  scrim.addEventListener("keydown", (e) => {
    // Every key stops here, so nothing bound on the document fires under the sheet.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      // The Close button is the sheet's one control: focus stays on it.
      e.preventDefault();
      closeBtn?.focus();
    }
  });
  document.body.appendChild(scrim);
  (closeBtn ?? sheet).focus({ preventScroll: true });
  return true;
}

/** The sheet's CSS. */
export function keySheetCss(): string {
  return `
    .${SCRIM_CLASS} {
      position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center;
      background: rgba(5, 5, 10, 0.55);
    }
    .wiki-key-sheet {
      width: min(620px, 92vw); max-height: 86vh; overflow: auto; padding: 18px 22px;
      background: var(--bg-surface); color: var(--text-primary); box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
      border: 1px solid var(--border-primary); border-radius: 12px; font-size: 13px;
    }
    .wiki-key-sheet-title { margin: 0 0 10px; font-size: 16px; }
    .wiki-key-sheet h3 { margin: 12px 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); }
    .wiki-key-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 24px; margin-bottom: 14px; }
    .wiki-key-row { display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; border-bottom: 1px solid var(--border-secondary); }
    .wiki-key-row kbd {
      font-family: var(--font-mono, monospace); font-size: 11px; padding: 0 5px; border-radius: 4px;
      border: 1px solid var(--border-secondary); background: var(--tint-neutral);
    }
    .wiki-key-sheet .wiki-legend { margin-bottom: 12px; }
    .wiki-key-sheet-close {
      padding: 4px 12px; border-radius: 999px; cursor: pointer; font: inherit; font-size: 12px;
      background: transparent; color: var(--text-secondary); border: 1px solid var(--border-primary);
    }
  `;
}
