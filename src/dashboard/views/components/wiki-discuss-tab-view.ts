/**
 * The page discussion's server-rendered half: the styles of what the inline
 * cards draw from a turn (the answer, the tool lines, the edit card and its
 * diff, Continue's prompt), which `views/wiki-page.ts` renders, and the
 * Explained tab's body and styles. The behaviour is `wiki-discuss-tab.ts`;
 * the pane's own Discuss tab was retired in Discuss v3 P6 (the cards and
 * /chat took over what it drew).
 */

export function discussCardStyles(): string {
  return `
    .wiki-discuss-hint { font-size: 12px; color: var(--text-dim); padding: 6px 4px; line-height: 1.5; }
    .wiki-discuss-q { font-size: 13px; font-weight: 600; color: var(--text-primary); white-space: pre-wrap; }
    .wiki-discuss-status { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-dim); }
    .wiki-discuss-status .spinner { width: 12px; height: 12px; border: 2px solid var(--border-secondary); border-top-color: var(--accent); border-radius: 50%; animation: wikiAskSpin 0.7s linear infinite; }
    /* The tool group: /chat's .tool-activity look (italic dim label, accent detail). */
    .wiki-discuss-tools { display: flex; flex-direction: column; gap: 2px; }
    .wiki-discuss-tools-head { align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12px; color: var(--text-muted, var(--text-dim)); background: none; border: none; padding: 2px 0; cursor: pointer; }
    .wiki-discuss-tools-head:hover { color: var(--text-secondary); }
    .wiki-discuss-tools-label { opacity: 0.8; }
    .wiki-discuss-tools-toggle { font-size: 9px; transition: transform 0.15s ease; }
    .wiki-discuss-tools.collapsed .wiki-discuss-tools-toggle { transform: rotate(-90deg); }
    .wiki-discuss-tools-body { display: flex; flex-direction: column; gap: 1px; padding-left: 4px; }
    .wiki-discuss-tool, .wiki-discuss-tools-more { font-size: 12px; font-style: italic; color: var(--text-dim); line-height: 1.4; overflow-wrap: anywhere; }
    .wiki-discuss-tool-detail { color: var(--accent-light); font-style: normal; }
    /* Not .wiki-article: the reader's selection, find and reveal code reads that
       class as the page. The chat's pre-wrap, since the formatter writes no <p>. */
    .wiki-discuss-answer { font-size: 13px; line-height: 1.55; color: var(--text-primary); white-space: pre-wrap; overflow-wrap: anywhere; }
    /* The global reset zeroes list padding, so a marker hung outside the box:
       a top-level bullet drew over the pane's left border (27.11). Inline code
       breaks at the <wbr>s breakablePaths puts after / and -; anywhere only
       when one segment alone is wider than the column. */
    .wiki-discuss-answer ul, .wiki-discuss-answer ol { padding-left: 1.4em; margin: 4px 0; }
    .wiki-discuss-answer li { margin: 2px 0; }
    .wiki-discuss-answer li > ul, .wiki-discuss-answer li > ol { margin: 2px 0; padding-left: 1.2em; }
    .wiki-discuss-answer code { font-family: var(--font-mono, monospace); font-size: 0.92em; background: var(--bg-inset); padding: 1px 4px; border-radius: 4px; }
    .wiki-discuss-answer pre { white-space: pre; overflow-x: auto; background: var(--bg-inset); padding: 8px; border-radius: 6px; }
    .wiki-discuss-answer pre code { background: none; padding: 0; }
    .wiki-discuss-answer a { color: var(--accent-light); }
    /* The turn's model line (model · connector · 12.3 s), under its answer. */
    .wiki-discuss-model { font-size: 11px; color: var(--text-dim); }
    .wiki-discuss-error { font-size: 12px; color: var(--status-error); }
    .wiki-discuss-edit-note { font-size: 12px; color: var(--text-secondary); font-style: italic; }
    .wiki-discuss-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .wiki-discuss-continue {
      padding: 5px 11px; border-radius: 8px; cursor: pointer; font: inherit; font-size: 12px; font-weight: 600;
      border: 1px solid var(--border-secondary); background: var(--bg-inset); color: var(--text-primary);
    }
    .wiki-discuss-continue:hover { border-color: var(--accent); }
    .wiki-discuss-continue:disabled { opacity: 0.5; cursor: progress; }
    .wiki-discuss-edit { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 8px; border: 1px solid var(--border-secondary); background: var(--bg-surface); }
    .wiki-discuss-edit-head { font-size: 12px; font-weight: 600; color: var(--text-secondary); }
    .wiki-discuss-edit-why { font-size: 12px; color: var(--text-secondary); }
    .wiki-discuss-diff { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
    .wiki-discuss-diff > div { padding: 4px 6px; border-radius: 4px; background: var(--bg-inset); }
    .wiki-discuss-diff-ctx { color: var(--text-dim); }
    .wiki-discuss-diff del { color: var(--status-error); text-decoration: line-through; }
    .wiki-discuss-diff ins { color: var(--status-success); text-decoration: none; font-weight: 600; }
    .wiki-discuss-edit-lint { font-size: 12px; color: var(--status-warning); }
    .wiki-discuss-edit-lint ul { margin: 4px 0 0; padding-left: 18px; }
    .wiki-discuss-edit-done { font-size: 12px; color: var(--status-success); }
    .wiki-discuss-apply {
      padding: 5px 11px; border-radius: 8px; cursor: pointer; font: inherit; font-size: 12px; font-weight: 600;
      border: none; background: var(--accent); color: var(--on-accent);
    }
    .wiki-discuss-apply:disabled { opacity: 0.5; cursor: progress; }
    ::highlight(wiki-discuss-edit-mark) { background-color: color-mix(in srgb, var(--accent) 18%, transparent); text-decoration: underline dashed var(--accent); }
    .wiki-discuss-cont-status { font-size: 12px; color: var(--text-secondary); }
    .wiki-discuss-cont-out { width: 100%; box-sizing: border-box; min-height: 8em; font-family: var(--font-mono, monospace); font-size: 12px; border-radius: 6px; border: 1px solid var(--border-secondary); background: var(--bg-inset); color: var(--text-primary); }
  `;
}

/** Discuss v3 P5: the Explained tab's body (its rows are painted by `wiki-explained.ts`). */
export function explainedTabBodyHtml(): string {
  return `<div class="wiki-conn-body wiki-explained-body" id="explainedBody" style="display:none"></div>`;
}

export function explainedTabStyles(): string {
  return `
    .wiki-explained-body { flex-direction: column; gap: 10px; padding: 12px 12px 10px; }
    .wiki-explained-list { display: flex; flex-direction: column; gap: 6px; }
    .wiki-explained-row { display: flex; flex-direction: column; gap: 4px; border-radius: 8px; border: 1px solid var(--border-primary); background: var(--bg-surface); }
    .wiki-explained-row[data-current] { border-color: var(--accent); }
    .wiki-explained-open { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; width: 100%; text-align: left; padding: 7px 9px; border: none; background: none; color: var(--text-primary); font: inherit; font-size: 12.5px; cursor: pointer; border-radius: 8px; }
    .wiki-explained-open:hover:not(:disabled) { background: var(--bg-inset); }
    .wiki-explained-open:disabled { cursor: default; color: var(--text-secondary); }
    .wiki-explained-words { font-weight: 600; overflow-wrap: anywhere; }
    .wiki-explained-current { font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--accent-light); }
    .wiki-explained-meta { flex-basis: 100%; font-size: 11.5px; color: var(--text-dim); }
    .wiki-explained-gone { padding: 0 9px 7px; font-size: 11.5px; color: var(--status-warning); line-height: 1.5; }
    .wiki-explained-gone a, .wiki-explained-chat, .wiki-explained-other { color: var(--accent-light); text-decoration: none; }
    .wiki-explained-gone a:hover, .wiki-explained-chat:hover, .wiki-explained-other:hover { text-decoration: underline; }
    .wiki-explained-foot { display: flex; flex-direction: column; gap: 6px; font-size: 12px; padding-top: 6px; border-top: 1px solid var(--border-primary); }
    .wiki-explained-others { display: flex; flex-direction: column; gap: 4px; }
    .wiki-explained-others-head { font-size: 11px; font-weight: 600; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.04em; }
    /* The ✨ after an explained passage: small, out of the text's way. */
    .wiki-explained-mark::before { content: "✨" attr(data-turns); }
    .wiki-explained-mark { display: inline-block; user-select: none; margin: 0 1px 0 2px; padding: 0 3px; border: none; border-radius: 6px; background: var(--bg-inset); color: var(--text-secondary); font: inherit; font-size: 0.72em; line-height: 1.4; vertical-align: super; cursor: pointer; }
    .wiki-explained-mark:hover { color: var(--text-primary); background: var(--bg-surface); outline: 1px solid var(--accent); }
    .wiki-explained-crumb { padding: 2px 8px; border-radius: 8px; border: 1px solid var(--border-secondary); background: var(--bg-inset); color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
    .wiki-explained-before { font-size: 12px; color: var(--text-secondary); }
    .wiki-explained-before > summary { cursor: pointer; font-weight: 600; padding: 4px 0; }
    .wiki-explained-before-group { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 12px; padding: 8px; border-radius: 8px; border: 1px solid var(--border-primary); background: var(--bg-surface); }
    .wiki-explained-before-head { font-size: 11.5px; color: var(--text-dim); }
    .wiki-explained-before-turn { display: flex; flex-direction: column; gap: 4px; padding-bottom: 6px; border-bottom: 1px dashed var(--border-primary); }
    .wiki-explained-before-turn:last-child { border-bottom: none; }
    .wiki-explained-outcome { padding: 0 9px 7px; font-size: 11.5px; color: var(--text-secondary); line-height: 1.5; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
    .wiki-explained-outcome[data-outcome="applied"] { color: var(--status-success); }
    .wiki-explained-outcome[data-outcome="refused"] { color: var(--status-warning); }
    .wiki-explained-crumb:hover { color: var(--text-primary); border-color: var(--accent); }
  `;
}
