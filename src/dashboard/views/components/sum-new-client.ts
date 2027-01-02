/// <reference lib="dom" />
/**
 * What is new in a summary, on `/summaries`: the share in the two lists, and over an open
 * summary the marks, the folds, the line with the numbers and the panel with the sources.
 * Published on `globalThis` by `sum-new-browser.ts`; the page's inline scripts call it.
 *
 * A summary with no finished comparison is left as it is, and nothing is said about it.
 */
import { escHtml } from "./escape.ts";
import { olderTitleHtml, paint, type Painted } from "./sum-new-paint.ts";
import {
  countsText, mostFrom, newShare, olderWhen,
  type NewCounts, type NewDocAnswer, type NewListAnswer,
} from "./sum-new-words.ts";

type PageFunctions = { loadShelf?: () => Promise<void>; openSummaryDoc?: (id: string, url: string, source: string) => unknown };
const page = globalThis as PageFunctions;

/** One choice, kept in this browser. */
function kept(key: string) {
  let on: boolean | null = null;
  return {
    get: (): boolean => {
      if (on === null) {
        try { on = localStorage.getItem(key) === "1"; } catch { on = false; }
      }
      return on;
    },
    set: (next: boolean) => {
      on = next;
      try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* for this page only */ }
    },
  };
}
const showAll = kept("muninn-summary-new-show-all");
const newFirst = kept("muninn-summary-new-first");

// ── The lists ─────────────────────────────────────────────────────────────

let counts = new Map<string, NewCounts>();
const keyOf = (source: string, docId: string) => `${source}\n${docId}`;
const shareOf = (source: string, docId: string) => {
  const c = counts.get(keyOf(source, docId));
  return c ? newShare(c) : null;
};

/** «62% new», or nothing for a summary that is not compared. */
export function sumNewShareHtml(source: string, docId: string): string {
  const share = shareOf(source, docId);
  if (share === null) return "";
  return `<span class="sum-new-share${share < 60 ? " low" : ""}" title="${escHtml(countsText(counts.get(keyOf(source, docId))!))}">${share}% new</span>`;
}

export async function sumNewLoadShares(): Promise<void> {
  try {
    const res = await fetch("/api/summaries/new", { cache: "no-store" });
    const data = (await res.json()) as NewListAnswer;
    // A failed lookup keeps what is shown; an empty list without an error is real.
    if (!res.ok || data.error) return;
    counts = new Map(data.summaries.map((s) => [keyOf(s.source, s.docId), s]));
  } catch {
    return;
  }
  const button = document.getElementById("shelfNewFirst");
  if (button) {
    button.hidden = counts.size === 0;
    button.setAttribute("aria-pressed", String(newFirst.get()));
  }
  for (const share of document.querySelectorAll(".sum-new-share")) share.remove();
  for (const row of document.querySelectorAll<HTMLElement>(".sum-latest-row[data-doc-id], .recent-item[data-doc-id]")) {
    const html = sumNewShareHtml(row.dataset.source ?? "", row.dataset.docId ?? "");
    const time = row.querySelector(".recent-item-time");
    if (time) time.insertAdjacentHTML("beforebegin", html);
    else row.querySelector(".sum-latest-meta")?.insertAdjacentHTML("beforeend", html);
  }
  if (newFirst.get()) await page.loadShelf?.();
}

/** The order of two summaries of one day while «Most new first» is on; 0 otherwise. Those not compared come last. */
export function sumNewOrder(a: { source: string; id: string }, b: { source: string; id: string }): number {
  if (!newFirst.get()) return 0;
  return (shareOf(b.source, b.id) ?? -1) - (shareOf(a.source, a.id) ?? -1);
}

export function sumNewToggleFirst(): void {
  newFirst.set(!newFirst.get());
  document.getElementById("shelfNewFirst")?.setAttribute("aria-pressed", String(newFirst.get()));
  void page.loadShelf?.();
}

// ── The open summary ──────────────────────────────────────────────────────

const ASK_AGAIN_MS = 30_000;
const ASK_TIMES = 40;

interface Open {
  source: string;
  docId: string;
  main: HTMLElement;
  asked: number;
  /** When the comparison that is drawn was made. */
  drawn?: number;
}
let open: Open | null = null;
let painted: Painted | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** At the start of an open (`main` null: the text is still loading) and again when the text is in the page. */
export function sumNewOnOpen(docId: string, source: string | null, main: HTMLElement | null): void {
  sumNewOnClose();
  if (!source || !main) return;
  open = { source, docId, main, asked: 0 };
  void ask(open);
}

export function sumNewOnClose(): void {
  clearTimeout(timer);
  open = null;
  painted = null;
  document.getElementById("sumNewFrom")?.remove();
}

async function ask(at: Open): Promise<void> {
  at.asked++;
  let answer: NewDocAnswer | null = null;
  try {
    const res = await fetch(`/api/summaries/new/doc?source=${encodeURIComponent(at.source)}&docId=${encodeURIComponent(at.docId)}`, { cache: "no-store" });
    if (res.ok) answer = (await res.json()) as NewDocAnswer;
  } catch { /* asked again below, or the text stays as it is */ }
  if (at !== open || !answer) return;
  const { comparison, waiting } = answer;
  if (comparison && comparison.comparedAt !== at.drawn) {
    at.drawn = show(at, comparison) ? comparison.comparedAt : undefined;
    // The lists were read before this comparison was made.
    if (at.drawn && counts.get(keyOf(at.source, at.docId))?.comparedAt !== at.drawn) void sumNewLoadShares();
  }
  // Another is on its way, or this one is, in all or in part, of the text before.
  const isOfThisText = painted !== null && painted.found === comparison?.points.length;
  if ((waiting || (comparison && !isOfThisText)) && at.asked < ASK_TIMES) timer = setTimeout(() => void ask(at), ASK_AGAIN_MS);
}

/** False, and nothing is drawn, when the points are not of this text: the summary was made again since. */
function show(at: Open, comparison: NonNullable<NewDocAnswer["comparison"]>): boolean {
  const { points } = comparison;
  at.main.querySelector("#sumNewLine")?.remove();
  document.getElementById("sumNewFrom")?.remove();
  const roots = [...at.main.querySelectorAll(".sum-tldr, #sumArticleBody")];
  const draw = () => {
    painted?.undo();
    painted = paint(roots, points, !showAll.get());
  };
  draw();
  if (!painted || newShare(comparison) === null || painted.found * 2 < points.length) {
    painted?.undo();
    painted = null;
    return false;
  }

  const has = (v: string) => at.main.querySelector(`.sum-new-${v}`) !== null;
  const line = document.createElement("div");
  line.id = "sumNewLine";
  line.className = "sum-new-line";
  line.innerHTML =
    `<p>${escHtml(countsText(comparison)).replace(/^\d+ of \d+ points?|^All \d+ points/, "<b>$&</b>")}</p>` +
    `<div class="sum-new-key" aria-hidden="true">${([["new", "new to your library"], ["part", "new in part"], ["had", "you had it"]] as const)
      .filter(([v]) => has(v)).map(([v, words]) => `<span><i class="sum-new-bar sum-new-bar-${v}"></i>${words}</span>`).join("")}</div>` +
    `<div class="sum-new-switch" role="group" aria-label="Points you had"${painted.folded || (showAll.get() && has("had")) ? "" : " hidden"}>` +
    `<button type="button" data-all="0">Fold what I had</button><button type="button" data-all="1">Show all</button></div>`;
  const press = () => {
    for (const b of line.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.all === "1") === showAll.get()));
  };
  press();
  line.addEventListener("click", (e) => {
    const button = (e.target as Element).closest("button");
    if (!button || (button.dataset.all === "1") === showAll.get()) return;
    showAll.set(button.dataset.all === "1");
    press();
    draw();
  });
  at.main.insertBefore(line, roots[0] ?? null);

  const from = mostFrom(points);
  if (from.length) {
    const panel = document.createElement("section");
    panel.id = "sumNewFrom";
    panel.className = "doc-similar sum-new-from";
    panel.setAttribute("aria-labelledby", "sumNewFromTitle");
    panel.innerHTML =
      '<h4 id="sumNewFromTitle">Where most of it came from</h4><ul>' +
      from.map(({ older, points: n }) => `<li>${olderTitleHtml(older)}<div>${escHtml(olderWhen(older))} · ${n} ${n === 1 ? "point" : "points"}</div></li>`).join("") +
      "</ul>";
    document.getElementById("docSimilarPanel")?.before(panel);
  }
  return true;
}

/** Wired once, on the panel: a link to an older summary opens it in place, and a copied selection has no marks. */
export function sumNewWire(panel: HTMLElement): void {
  panel.addEventListener("click", (e) => {
    const link = (e.target as Element).closest?.<HTMLElement>("a.sum-new-link");
    if (!link || !page.openSummaryDoc || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    void page.openSummaryDoc(link.dataset.docId!, "", link.dataset.source!);
  });
  panel.addEventListener("copy", () => {
    // The browser writes the looks of what is selected into the copy, after this.
    panel.classList.add("sum-new-copying");
    setTimeout(() => panel.classList.remove("sum-new-copying"));
  });
}
