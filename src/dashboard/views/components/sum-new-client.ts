/// <reference lib="dom" />
/**
 * What is new in a summary, on `/summaries`: the share in the two lists, and over an open
 * summary the marks, the folds, the line with the numbers and the panel with the sources.
 * Published on `globalThis` by `sum-new-browser.ts`; the page's inline scripts call it.
 *
 * A summary with no finished comparison is left as it is, and nothing is said about it.
 */
import { escHtml } from "./escape.ts";
import { olderTitleHtml, paint, setHidden, type Painted } from "./sum-new-paint.ts";
import {
  countsText, mostFrom, newShare, olderWhen,
  type NewCounts, type NewDocAnswer, type NewListAnswer,
} from "./sum-new-words.ts";

type PageFunctions = { loadShelf?: () => Promise<void> };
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
  /** When its text came, by `performance.now()`. */
  since: number;
}
let open: Open | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** At the start of an open (`main` null: the text is still loading) and again when the text is in the page. */
export function sumNewOnOpen(docId: string, source: string | null, main: HTMLElement | null): void {
  sumNewOnClose();
  if (!source || !main) return;
  open = { source, docId, main, asked: 0, since: performance.now() };
  void ask(open);
}

export function sumNewOnClose(): void {
  clearTimeout(timer);
  open = null;
  document.getElementById("sumNewFrom")?.remove();
}

async function ask(at: Open): Promise<void> {
  at.asked++;
  /** Null: the ask failed, and the next one can go better. */
  let answer: NewDocAnswer | null = null;
  try {
    const res = await fetch(`/api/summaries/new/doc?source=${encodeURIComponent(at.source)}&docId=${encodeURIComponent(at.docId)}`, { cache: "no-store" });
    // Refused, and so will the next one be.
    if (res.status >= 400 && res.status < 500) return;
    const data = (await res.json()) as NewDocAnswer;
    if (res.ok && !data.error) answer = data;
  } catch { /* answer stays null */ }
  if (at !== open) return;
  if (answer?.comparison) keepPlace(at, () => show(at, answer.comparison));
  // The lists were read before this comparison was made.
  if (answer?.comparison && counts.get(keyOf(at.source, at.docId))?.comparedAt !== answer.comparison.comparedAt) void sumNewLoadShares();
  if ((!answer || answer.waiting) && at.asked < ASK_TIMES) timer = setTimeout(() => void ask(at), ASK_AGAIN_MS);
}

const SOON_MS = 1000;

/** Every letter and digit of the summary's own text in `el`: its text node, and where in it. */
function lettersIn(el: Element): [Text, number][] {
  const letters: [Text, number][] = [];
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    if (node.parentElement!.closest(".sum-new-sr, .sum-new-under")) continue;
    for (const { index } of node.data.matchAll(/[\p{L}\p{N}]/gu)) letters.push([node, index]);
  }
  return letters;
}

function boxOf([node, at]: [Text, number]): DOMRect {
  const letter = document.createRange();
  letter.setStart(node, at);
  letter.setEnd(node, at + 1);
  return letter.getBoundingClientRect();
}

/**
 * Keeps the line of text nearest to the middle of the screen where it is while the marks are drawn, over it and under it.
 * Not at the top of a text that has only just come: nobody reads it yet, and the line with the numbers is to be seen.
 */
function keepPlace({ main, since }: Open, draw: () => void): void {
  const panel = main.parentElement!;
  if (panel.scrollTop === 0 && performance.now() - since < SOON_MS) return draw();
  const box = panel.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  // The innermost of those around the middle, else the nearest: a picture can stand there.
  const blocks = [...main.querySelectorAll("li, p, h1, h2, h3, h4, h5, h6, pre, table")]
    .filter((el) => el.checkVisibility() && /[\p{L}\p{N}]/u.test(el.textContent!))
    .map((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { el, away: Math.max(top - middle, middle - bottom, 0) };
    });
  const nearest = Math.min(...blocks.map(({ away }) => away));
  const read = blocks.findLast(({ away }) => away === nearest)?.el;
  if (!read) return draw();
  const letters = lettersIn(read);
  const below = letters.findIndex((letter) => boxOf(letter).bottom > middle);
  const at = below < 0 ? letters.length - 1 : below;
  const before = boxOf(letters[at]!).top;
  draw();
  // In a fold it would be gone: the fold opens.
  read.closest(".sum-new-folded")?.dispatchEvent(new Event("beforematch"));
  panel.scrollTop += boxOf(lettersIn(read)[at]!).top - before;
}

/** Draws what the server gave: it only gives a comparison of the text that stands there now. */
function show(at: Open, comparison: NewDocAnswer["comparison"]): void {
  if (!comparison || newShare(comparison) === null) return;
  const { points } = comparison;
  const roots = [...at.main.querySelectorAll(".sum-tldr, #sumArticleBody")];
  let painted: Painted | null = null;
  const draw = () => {
    painted?.undo();
    return (painted = paint(roots, points, !showAll.get()));
  };
  const { folds } = draw();

  const has = (v: string) => at.main.querySelector(`.sum-new-${v}`) !== null;
  const line = document.createElement("div");
  line.id = "sumNewLine";
  line.className = "sum-new-line";
  line.innerHTML =
    `<p>${escHtml(countsText(comparison)).replace(/^\d+ of \d+ points?|^All \d+ points/, "<b>$&</b>")}</p>` +
    `<div class="sum-new-key" aria-hidden="true">${([["new", "new to your library"], ["part", "new in part"], ["had", "you had it"]] as const)
      .filter(([v]) => has(v)).map(([v, words]) => `<span><i class="sum-new-bar sum-new-bar-${v}"></i>${words}</span>`).join("")}</div>` +
    `<div class="sum-new-switch" role="group" aria-label="Points you had"${folds ? "" : " hidden"}>` +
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
}

/** Wired once: the browser makes the copy after this event, from what is shown then, which is the text as it was saved. */
export function sumNewWire(panel: HTMLElement): void {
  document.addEventListener("copy", () => {
    const { scrollTop } = panel;
    const folded = panel.querySelectorAll(".sum-new-folded");
    const asSaved = (on: boolean) => {
      panel.classList.toggle("sum-new-copying", on);
      for (const el of folded) setHidden(el, !on);
      panel.scrollTop = scrollTop;
    };
    asSaved(true);
    // Nothing of the summary is selected: an older point alone is copied as it stands.
    if (!getSelection()?.toString().trim()) asSaved(false);
    else setTimeout(asSaved, 0, false);
  });
}
