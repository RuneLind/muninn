/** What is new in a summary on `/summaries`: the styles, and the client bundle (`sum-new-browser.ts`). */
import { makeBundledClientScript } from "./bundle-browser-iife.ts";

export const sumNewClientScript = makeBundledClientScript("sum-new-browser.ts", import.meta.dir);

const ADDED = ":is(.sum-new-line, .sum-new-sr, .sum-new-fold, .sum-new-under, .sum-new-all, .sum-new-from)";

export function sumNewStyles(): string {
  return `
    .sum-new-share { flex-shrink: 0; font-size: 12px; font-weight: 600; color: var(--text-primary); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .sum-new-share.low { font-weight: 500; color: var(--text-soft); }
    .sum-latest-meta .sum-new-share { font-size: 11px; margin-left: auto; }
    .shelf-new-first[hidden] { display: none; }

    /* What is added to the text is not selected with it. */
    .sum-new-line, .sum-new-sr, .sum-new-fold, .sum-new-under, .sum-new-all { user-select: none; -webkit-user-select: none; }
    .sum-new-old { user-select: text; -webkit-user-select: text; }
    .sum-new-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .sum-new-words { background: none; color: inherit; }
    /* On paper, and while a selection is copied, the text is as it was saved. */
    .sum-new-copying ${ADDED} { display: none !important; }
    @media print {
      ${ADDED} { display: none !important; }
      .sum-new-folded { display: block; content-visibility: visible; }
      li.sum-new-folded { display: list-item; }
    }

    @media screen {
      /* Out of the flow: a point that find in page can see still has a box, and with it a margin. */
      .sum-new-folded[hidden] { position: absolute !important; }

      /* A bar at the side of each point: whole, half as high, or hollow. No list bullet looks like one. */
      .doc-panel-body:not(.sum-new-copying) .sum-new-pt { position: relative; }
      .sum-new-pt::before, .sum-new-bar { content: ""; box-sizing: border-box; width: 5px; border-radius: 2px; background: var(--sum-new-shape); }
      .sum-new-pt::before { position: absolute; left: -14px; }
      li.sum-new-pt::before { left: -18px; }
      ol > li.sum-new-pt::before { left: -32px; }
      .sum-tldr p.sum-new-pt::before { left: -11px; }
      ul > li.sum-new-pt::marker { color: transparent; }
      .sum-new-new::before, .sum-new-bar-new { height: 1.3em; --sum-new-shape: var(--accent); }
      .sum-new-new::before { top: 0.2em; }
      .sum-new-part::before, .sum-new-bar-part { height: 0.7em; --sum-new-shape: var(--accent); }
      .sum-new-part::before { top: 0.5em; }
      .sum-new-had::before, .sum-new-bar-had { height: 1.3em; width: 6px; background: none; border: 1.5px solid var(--text-soft); }
      .sum-new-had::before { top: 0.2em; }
      .doc-panel-body:not(.sum-new-copying) .sum-new-had { color: var(--text-muted); }
      /* What stands inside the bullet and is not the point has its own colour. */
      .doc-panel-body:not(.sum-new-copying) .sum-new-had > :is(ul, ol, table, pre, p:not(.sum-new-had, :first-of-type)) { color: var(--text-secondary); }
      .doc-panel-body:not(.sum-new-copying) .sum-new-words {
        color: var(--text-primary); font-weight: 650;
        text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 2px; text-underline-offset: 3px; text-decoration-skip-ink: none;
      }

      .sum-new-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; margin: 0 0 20px; padding: 10px 0; border-block: 1px solid var(--border-primary); font-size: 13px; }
      .doc-panel-body .sum-new-line p { margin: 0; font-size: 15px; flex: 1 1 100%; }
      .sum-new-line b { color: var(--text-primary); }
      .sum-new-key { display: flex; flex-wrap: wrap; gap: 4px 16px; }
      .sum-new-key span { display: inline-flex; align-items: center; gap: 7px; }
      .sum-new-bar { display: inline-block; }
      .sum-new-switch { display: flex; gap: 6px; margin-left: auto; }
      .sum-new-switch[hidden] { display: none; }
      .sum-new-switch button, .shelf-new-first {
        min-height: 30px; padding: 4px 12px; border-radius: 16px; border: 1px solid var(--border-secondary);
        background: none; color: var(--text-secondary); font: inherit; font-size: 13px; cursor: pointer;
      }
      .sum-new-switch button:hover, .shelf-new-first:hover { border-color: var(--accent); color: var(--text-primary); }
      .sum-new-switch button[aria-pressed="true"], .shelf-new-first[aria-pressed="true"] {
        border-color: var(--accent); color: var(--text-primary); background: color-mix(in srgb, var(--accent) 15%, transparent);
      }

      .doc-panel-body li.sum-new-fold { list-style: none; counter-increment: list-item 0; margin-left: -18px; }
      .sum-new-fold button {
        display: block; max-width: 100%; margin: 6px 0; padding: 8px 14px; min-height: 36px; border: 1px dashed var(--text-soft); border-radius: 6px;
        background: none; color: var(--text-secondary); font: inherit; font-size: 14px; line-height: 1.35; text-align: left; overflow-wrap: anywhere; cursor: pointer;
      }
      .sum-new-fold button:hover { border-color: var(--accent); color: var(--text-primary); }
      .sum-new-fold button::before { content: "▸"; content: "▸" / ""; display: inline-block; width: 1.1em; }
      .sum-new-fold button[aria-expanded="true"]::before { content: "▾"; content: "▾" / ""; }
      .sum-new-all { font-size: 13px; font-weight: 500; color: var(--text-soft); }

      .sum-new-was { font-size: 13px; line-height: 1.5; }
      .sum-new-was > summary { display: inline-block; padding: 2px 0; cursor: pointer; list-style: none; color: var(--accent-light); }
      .sum-new-was > summary::-webkit-details-marker { display: none; }
      .sum-new-was > summary:hover { text-decoration: underline; }
      .sum-new-old { margin: 2px 0 10px; padding: 8px 14px; border-left: 3px solid var(--text-soft); border-radius: 0 6px 6px 0; background: var(--bg-surface); color: var(--text-secondary); overflow-wrap: anywhere; }
      .sum-new-src { margin-top: 4px; }
      p + .sum-new-under { margin: -8px 0 12px; }
      .sum-tldr .sum-new-under { margin: 4px 0 0; }
      :is(.sum-new-switch, .sum-new-fold) button:focus-visible, .sum-new-was > summary:focus-visible, .shelf-new-first:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

      .sum-new-from { margin-bottom: 18px; }
      .doc-panel-body .sum-new-from ul { list-style: none; margin: 0; padding: 0; }
      .doc-panel-body .sum-new-from li { margin: 0; padding: 6px 0; border-bottom: 1px solid var(--border-primary); font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
      .sum-new-from li div { font-size: 12px; color: var(--text-soft); }
      @media (max-width: 700px) {
        .sum-new-switch { margin-left: 0; }
        .sum-new-switch button, .sum-new-fold button, .shelf-new-first { min-height: 44px; }
        .sum-new-was > summary { padding: 8px 0; }
      }
    }
  `;
}
