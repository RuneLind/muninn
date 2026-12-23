/// <reference lib="dom" />
/** Browser entrypoint of the ledger on `/agents` (`agents-ledger-section.ts`). The page's inline
 *  script owns the bot pills: it keeps `selectedBot` and calls `renderAgentsLedger` on a change. */
import type { AgentsLedger } from "../../agents-ledger.ts";
import { getJson } from "./client-runtime.ts";
import { FIRST_SORT, ledgerHtml, nextSort, type SortKey } from "./agents-ledger-view.ts";

const page = globalThis as typeof globalThis & { selectedBot?: string; renderAgentsLedger?: () => void };
const section = document.getElementById("agLedger") as HTMLDetailsElement;
const body = document.getElementById("agLedgerBody")!;

let shown: AgentsLedger | null = null;
let sort = FIRST_SORT;
let days = 14;
/** The one request that may paint: a new one ends the one before it. */
let asked: AbortController | null = null;

function render(): void {
  if (shown) body.innerHTML = ledgerHtml(shown, page.selectedBot ?? "", sort);
}

async function load(): Promise<void> {
  asked?.abort();
  const mine = (asked = new AbortController());
  shown = null;
  body.innerHTML = '<div class="empty-msg" role="status">Counting…</div>';
  try {
    const ledger = await getJson<AgentsLedger>(`/api/agents/ledger?days=${days}`, { signal: mine.signal });
    if (mine.signal.aborted) return;
    shown = ledger;
    render();
  } catch {
    if (mine.signal.aborted) return;
    body.innerHTML = '<div class="err-note" role="alert">The ledger could not be read. <button type="button" class="lg-again" data-again>Try again</button></div>';
  }
}

section.addEventListener("toggle", () => {
  if (section.open) void load();
  else asked?.abort();
});

section.addEventListener("click", (e) => {
  const button = (e.target as Element).closest<HTMLElement>("button");
  if (!button) return;
  if (button.dataset.days) {
    days = Number(button.dataset.days);
    for (const b of section.querySelectorAll<HTMLElement>("[data-days]")) b.setAttribute("aria-pressed", String(b === button));
    void load();
  } else if (button.dataset.sort) {
    sort = nextSort(sort, button.dataset.sort as SortKey);
    render();
    body.querySelector<HTMLElement>(`[data-sort="${sort.key}"]`)?.focus();
  } else if (button.dataset.again !== undefined) {
    void load();
    body.focus();
  }
});

// One tab stop per strip: the arrow keys, Home and End move between its cells.
section.addEventListener("keydown", (e) => {
  const cell = (e.target as Element).closest<HTMLElement>("a.lg-cell");
  if (!cell) return;
  const cells = [...cell.parentElement!.children] as HTMLElement[];
  const to = { ArrowRight: cells.indexOf(cell) + 1, ArrowLeft: cells.indexOf(cell) - 1, Home: 0, End: cells.length - 1 }[e.key];
  if (to === undefined || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; // with one, the key is the browser's
  e.preventDefault();
  const next = cells[to];
  if (!next) return;
  cell.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
});

page.renderAgentsLedger = render;
