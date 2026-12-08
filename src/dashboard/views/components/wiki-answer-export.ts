/// <reference lib="dom" />
/**
 * The answer cards' export button (answer cards PR 4): "Copy new answers (N)"
 * while N > 0, "Copy again" and, when the wiki has any, "Copy orphaned answers (N)" in the
 * reader's breadcrumb row, for an admin only (the page payload's
 * `answers.canExport`).
 *
 * The block is fetched BEFORE the click — on mount and after every change the
 * cards report — so the click writes the clipboard synchronously, inside the
 * user gesture (Safari drops the gesture across an await). Only after the
 * write succeeds is the export confirmed, and then the cards reload so they
 * flip to Copied. A block fetched for a different set of answers than the
 * cards now show is never copied: the click reloads the cards and the block
 * and asks the reader to click once more. The orphan button runs the same
 * sequence over the wiki's orphans (O4), whose block the same GET carries.
 */
import { questionLabels, type QuestionLabels, type QuestionLanguage } from "../../../format/question-labels.ts";
import type { AnswerCardsHandle, PageAnswersInfo } from "./wiki-answer-cards.ts";
import type { AnswerWire } from "./wiki-answer-card-model.ts";
import { copyText } from "./copy-path.ts";
import { restampAnswerExport } from "../../../wiki/answer-export.ts";

export const ANSWER_EXPORT_ID = "wikiAnswerExport";

/** One export block: what `GET /api/wiki/answers/export` answers, and its `again`. */
export interface ExportBlockWire {
  block: string;
  rows: [string, number][];
  count: number;
}

/** What `GET /api/wiki/answers/export` answers: the new block, the wiki's
 *  orphan count, the page's last batch for "Copy again", and the wiki's
 *  orphans as a block of their own. */
export interface ExportWire extends ExportBlockWire {
  orphanCount: number;
  again: ExportBlockWire;
  orphanExport?: ExportBlockWire;
}

/** One `(answerId, version)` set as a comparable string. */
export function exportRowsKey(rows: readonly (readonly [string, number])[]): string {
  return rows
    .map(([id, v]) => `${id}:${v}`)
    .sort()
    .join(",");
}

/** The rows the export should carry for these answers: the latest version of
 *  every answer neither exported nor redacted — the server's own selection —
 *  minus rows this page view already confirmed (`confirmed`, `id:version`). */
export function unexportedRowsKey(answers: readonly AnswerWire[], confirmed: ReadonlySet<string> = new Set()): string {
  return exportRowsKey(
    answers
      .filter((a) => !a.exported && !a.redacted && !confirmed.has(`${a.answerId}:${a.version}`))
      .map((a) => [a.answerId, a.version] as const),
  );
}

interface ExportUi {
  root: HTMLElement;
  newBtn: HTMLButtonElement;
  againBtn: HTMLButtonElement;
  orphanBtn: HTMLButtonElement;
  msg: HTMLElement;
}

let current: { handle: AnswerCardsHandle; root: HTMLElement; unsubscribe: () => void } | null = null;

/** Remove the export controls and drop their subscription to the cards. The
 *  reader calls it on every navigation, so a page that never mounts them (an
 *  explainer, an Ask answer, the graph) does not keep the last page's alive. */
export function unmountAnswerExport(): void {
  if (!current) return;
  current.unsubscribe();
  current.root.remove();
  current = null;
}

/**
 * Put the export controls into `host` (the breadcrumb row) for this page's
 * cards, or remove them when the viewer may not export. Idempotent per handle
 * while the viewer may export.
 */
export function mountAnswerExport(
  host: HTMLElement | null,
  handle: AnswerCardsHandle | null,
  info: PageAnswersInfo | undefined,
  opts: {
    wiki: string;
    relPath: string;
    lang: QuestionLanguage;
    fetchFn?: typeof fetch;
    copy?: (text: string) => Promise<boolean>;
    now?: () => number;
  },
): void {
  if (current && current.handle === handle && current.root.isConnected && info?.canExport) return;
  unmountAnswerExport();
  document.getElementById(ANSWER_EXPORT_ID)?.remove();
  if (!host || !handle || !info?.canExport) return;

  const L: QuestionLabels = questionLabels(opts.lang);
  const fetchFn = opts.fetchFn ?? fetch.bind(globalThis);
  const copy = opts.copy ?? copyText;
  const now = opts.now ?? Date.now;
  const ui = build(L);
  host.appendChild(ui.root);

  let fresh: (ExportBlockWire & { key: string }) | null = null;
  let again: ExportBlockWire | null = null;
  let orphanCount = 0;
  let orphanBlock: ExportBlockWire | null = null;
  let seq = 0;
  let busy = false;
  // A load failure or a stale click: cleared by the next successful prefetch.
  // A click's own outcome (copied, copy or confirm failed) stays until the next.
  // `whileNone`: «No new answers», which holds only while the count is 0.
  let message: { text: string; transient: boolean; whileNone?: boolean } | null = null;
  // Rows this page view confirmed. exported_at is never cleared, so a row once
  // confirmed is exported for good: it never goes into a block again, even
  // when a refresh of the cards failed and they still show it as new.
  const confirmed = new Set<string>();
  const url = `/api/wiki/answers/export?wiki=${encodeURIComponent(opts.wiki)}&relPath=${encodeURIComponent(opts.relPath)}`;

  const newCount = () =>
    handle.answers().filter((a) => !a.exported && !a.redacted && !confirmed.has(`${a.answerId}:${a.version}`)).length;

  /** The focus is still where the hidden button left it: on it, or dropped. */
  const focusLeftHere = (): boolean => {
    const a = document.activeElement;
    return !a || a === document.body || a === ui.newBtn;
  };

  // «Copy new answers» hid while it held the focus, which a hidden button
  // drops to <body>. Settled once the controls are not busy, so «Copy again»
  // can take it.
  let focusOwed = false;

  const render = () => {
    const n = newCount();
    if (n === 0 && !ui.newBtn.hidden && document.activeElement === ui.newBtn) focusOwed = true;
    ui.newBtn.textContent = L.copyNew(n);
    // Hidden at 0, as the orphan button is (D8 in mimir
    // `plans/muninn-wiki-effort-line-and-page-chain`).
    ui.newBtn.hidden = n === 0;
    ui.newBtn.disabled = busy || n === 0;
    ui.againBtn.disabled = busy || !again || again.count === 0;
    ui.orphanBtn.hidden = orphanCount === 0;
    ui.orphanBtn.textContent = L.copyOrphans(orphanCount);
    ui.orphanBtn.disabled = busy || orphanCount === 0;
    const settle = focusOwed && !busy && n === 0 && focusLeftHere();
    if (!busy || n > 0) focusOwed = false;
    // A click's own outcome stays; a transient note (stale, load failed) gives way.
    if (settle && (!message || message.transient)) message = { text: L.exportStatus.noneNew, transient: false, whileNone: true };
    if (n > 0 && message?.whileNone) message = null;
    ui.msg.textContent = message?.text ?? "";
    if (settle) (ui.againBtn.disabled ? ui.msg : ui.againBtn).focus();
  };

  const prefetch = async (): Promise<void> => {
    const mine = ++seq;
    try {
      const r = await fetchFn(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const n = (await r.json()) as ExportWire;
      if (mine !== seq) return;
      fresh = { block: n.block, rows: n.rows, count: n.count, key: exportRowsKey(n.rows) };
      again = n.again ?? null;
      orphanCount = n.orphanCount ?? 0;
      orphanBlock = n.orphanExport ?? null;
      if (message?.transient) message = null;
    } catch {
      if (mine !== seq) return;
      fresh = null;
      message = { text: L.exportStatus.loadFailed, transient: true };
    }
    render();
  };

  ui.newBtn.addEventListener("click", () => {
    if (busy || newCount() === 0) return;
    const pre = fresh;
    // Equal keys also mean no row in `pre` was confirmed in this view: the
    // cards' key leaves confirmed rows out, so a block holding one differs.
    const stale = !pre || pre.key !== unexportedRowsKey(handle.answers(), confirmed);
    if (stale) {
      // Never copy a block built for other answers than the cards show. The
      // cards may be the ones behind (another tab answered or exported), so
      // reload them: their change notice fetches the block again. When the
      // reload changed nothing (or failed), fetch the block here instead.
      message = { text: L.exportStatus.stale, transient: true };
      render();
      const before = seq;
      void handle.refresh().then(() => {
        if (seq === before) void prefetch();
      });
      return;
    }
    // Started synchronously, inside the click: the clipboard write needs the
    // gesture. The header carries the click's time; the confirm stamps the
    // rows with the database's own clock after the write and a round trip, so
    // "Copy again" usually prints this minute and can print the next.
    const text = restampAnswerExport(pre.block, now());
    copyThenConfirm(text, pre.rows, { wiki: opts.wiki, relPath: opts.relPath }, () => {
      // The click copied the last new answer, so its button hid under the
      // focus: focus goes to «Copy again», which copies what just went out —
      // unless the reader moved it elsewhere during the round trip.
      if (ui.newBtn.hidden && !ui.againBtn.disabled && focusLeftHere()) ui.againBtn.focus();
    }, async () => {
      // No prefetch started before this point may land: its block holds the
      // rows just marked, and its last batch is the one before this copy.
      seq++;
      fresh = null;
      // What "Copy again" now copies, until the next prefetch brings the
      // server's own: exactly the text that went to the clipboard.
      again = { block: text, rows: pre.rows, count: pre.count };
      message = { text: L.exportStatus.copied(pre.count), transient: false };
      await handle.refresh();
    });
  });

  /** Write `text` to the clipboard inside the click, and only after that
   *  succeeds confirm `rows` with `page` (`{wiki, relPath}` or
   *  `{wiki, orphans: true}`); `done` runs after a confirm the server took. */
  const copyThenConfirm = (
    text: string,
    rows: [string, number][],
    page: Record<string, unknown>,
    after: (() => void) | null,
    done: () => Promise<void>,
  ): void => {
    const copied = copy(text);
    let settled = false;
    busy = true;
    message = null;
    render();
    void copied
      .then(async (ok) => {
        if (!ok) {
          message = { text: L.exportStatus.copyFailed, transient: false };
          return;
        }
        try {
          const r = await fetchFn("/api/wiki/answers/export/confirm", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...page, rows }),
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
        } catch {
          message = { text: L.exportStatus.confirmFailed, transient: false };
          return;
        }
        for (const [id, v] of rows) confirmed.add(`${id}:${v}`);
        await done();
        settled = true;
      })
      .finally(() => {
        busy = false;
        render();
        if (settled) after?.();
      });
  };

  ui.orphanBtn.addEventListener("click", () => {
    if (busy || orphanCount === 0) return;
    const pre = orphanBlock;
    // The orphans have no cards to compare with: the block is stale when it is
    // missing or holds a row this view already confirmed (a "Copy new
    // answers" can mark an orphan whose question left this page).
    if (!pre || pre.count === 0 || pre.rows.some(([id, v]) => confirmed.has(`${id}:${v}`))) {
      message = { text: L.exportStatus.stale, transient: true };
      render();
      void prefetch();
      return;
    }
    const text = restampAnswerExport(pre.block, now());
    copyThenConfirm(text, pre.rows, { wiki: opts.wiki, orphans: true }, null, async () => {
      seq++;
      orphanBlock = null;
      message = { text: L.exportStatus.copiedOrphans(pre.count), transient: false };
      // An orphan can be an answer on this page whose question is gone, so the
      // cards reload too; their change notice fetches the block, and when they
      // changed nothing (or failed) the block is fetched here.
      const before = seq;
      await handle.refresh();
      if (seq === before) await prefetch();
    });
  });

  ui.againBtn.addEventListener("click", () => {
    const a = again;
    if (busy || !a || a.count === 0) return;
    void copy(a.block).then((ok) => {
      message = { text: ok ? L.exportStatus.copiedAgain(a.count) : L.exportStatus.copyFailed, transient: false };
      render();
    });
  });

  const unsubscribe = handle.onChange(() => {
    // The page this was mounted for is gone: let go of the cards.
    if (!ui.root.isConnected) {
      if (current?.root === ui.root) unmountAnswerExport();
      else unsubscribe();
      return;
    }
    render();
    void prefetch();
  });
  current = { handle, root: ui.root, unsubscribe };
  render();
  // The cards' first load notifies on success, and that notice fetches the
  // block; fetching here as well would send the GET twice.
  if (handle.loaded()) void prefetch();
}

function build(L: QuestionLabels): ExportUi {
  const root = document.createElement("span");
  root.id = ANSWER_EXPORT_ID;
  root.className = "wiki-answer-export";
  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "wiki-bc-answers";
  newBtn.setAttribute("data-answer-export", "new");
  newBtn.textContent = L.copyNew(0);
  newBtn.hidden = true;
  const againBtn = document.createElement("button");
  againBtn.type = "button";
  againBtn.className = "wiki-bc-answers";
  againBtn.setAttribute("data-answer-export", "again");
  againBtn.textContent = L.copyAgain;
  const orphanBtn = document.createElement("button");
  orphanBtn.type = "button";
  orphanBtn.className = "wiki-bc-answers wiki-answer-export-orphans";
  orphanBtn.setAttribute("data-answer-export", "orphans");
  orphanBtn.title = L.exportStatus.orphansTitle;
  orphanBtn.hidden = true;
  const msg = document.createElement("span");
  msg.className = "wiki-answer-export-msg";
  msg.setAttribute("role", "status");
  msg.setAttribute("aria-live", "polite");
  // Focus lands here when «Copy new answers» hides under it with no «Copy again».
  msg.setAttribute("tabindex", "-1");
  root.append(newBtn, againBtn, orphanBtn, msg);
  return { root, newBtn, againBtn, orphanBtn, msg };
}
