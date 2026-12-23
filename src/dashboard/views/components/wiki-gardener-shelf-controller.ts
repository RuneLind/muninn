/// <reference lib="dom" />
/**
 * The shelf's requests and clicks. Every row's undo step lives in `steps`, not in
 * the DOM, so a reload or another row's click draws it again as it was.
 */
import type { ShelfPage } from "../../../gardener/shelf.ts";
import { shelfHtml, undoneText, type UndoStep } from "./wiki-gardener-shelf.ts";

export interface ShelfDeps {
  el: HTMLElement;
  /** A `role="status"` element outside `el`: a screen reader hears only one that stays. */
  status: HTMLElement;
  wiki: string;
  withBot: (url: string) => string;
  /** After an undo: drafts may no longer fit, and the document is in the backlog again. */
  onUndone: () => void;
}

type Json = Record<string, unknown>;

export function createShelf({ el, status, wiki, withBot, onUndone }: ShelfDeps): { load: () => Promise<void> } {
  const steps = new Map<string, UndoStep>();
  let pages: ShelfPage[] = [];
  let on = false;
  let showAll = false;
  let factcheckUnavailable = false;

  const rowOf = (at: Element) => at.closest<HTMLElement>("[data-id]")?.dataset.id;

  function render(): void {
    const at = el.ownerDocument.activeElement as HTMLElement | null;
    const had = at && el.contains(at) ? { id: rowOf(at), part: at.className } : null;
    el.innerHTML = shelfHtml({ on, pages, wiki, now: Date.now(), showAll, steps, factcheckUnavailable });
    if (!had) return;
    const row = [...el.querySelectorAll<HTMLElement>("[data-id]")].find((r) => r.dataset.id === had.id);
    const parts = row ? [row, ...row.querySelectorAll<HTMLElement>("a, button")] : [...el.querySelectorAll<HTMLElement>('[data-shelf="all"]')];
    const same = parts.find((p) => p.className === had.part); // no two parts of a row share one
    // Else the question, never its Remove: a held Enter would answer it.
    const next = same ?? row?.querySelector<HTMLElement>('.shelf-confirm, [data-shelf="undo"]') ?? row ?? el;
    next.focus({ preventScroll: true }); // the reader can have scrolled on
  }

  /** Draw a row's step, and say it when it is an outcome. */
  function set(id: string, step: UndoStep): void {
    steps.set(id, step);
    render();
    if ("text" in step) status.textContent = `${pages.find((p) => p.id === id)?.title}: ${step.text}`;
  }

  let loads = 0;
  async function load(): Promise<void> {
    const mine = ++loads;
    const answer = await request(fetch(withBot("/api/wiki/gardener/added")));
    if (mine !== loads) return; // a later load is on its way
    if (!answer.ok || !Array.isArray(answer.data.pages)) {
      if (pages.length > 0) return; // what is shown is still true enough to act on
      el.innerHTML = '<div class="shelf-note warn"></div>';
      el.firstElementChild!.textContent = answer.error;
      return;
    }
    const fresh = answer.data.pages as ShelfPage[];
    // A row an undo is on stays when the answer has dropped it, to show the result.
    const kept = pages.filter((p) => steps.has(p.id) && !fresh.some((f) => f.id === p.id));
    pages = [...kept, ...fresh].sort((a, b) => b.addedAt - a.addedAt);
    on = answer.data.on === true;
    factcheckUnavailable = answer.data.factcheckUnavailable === true;
    render();
  }

  async function check(id: string): Promise<void> {
    set(id, { step: "checking" });
    const { ok, data, error } = await request(fetch(withBot(`/api/wiki/proposals/${encodeURIComponent(id)}/undo`)));
    if (ok && data.outcome === "ready") {
      pages = pages.map((p) => (p.id === id ? { ...p, exists: data.exists === true } : p)); // the list can be older
      return set(id, { step: "confirm", pages: strings(data.pages), index: data.index === true, waiting: strings(data.waiting), begun: data.begun === true });
    }
    if (ok && data.outcome === "already-undone") return finished(id, data);
    set(id, { step: "refused", text: error || String(data.reason ?? "Undo is not possible") });
  }

  async function remove(id: string): Promise<void> {
    set(id, { step: "removing" });
    const { ok, data, error } = await request(
      fetch(withBot(`/api/wiki/proposals/${encodeURIComponent(id)}/undo`), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
    );
    if (ok) return finished(id, data);
    set(id, { step: "refused", text: error + (data.uncommitted === true ? ". The change is not committed: commit it by hand." : "") });
    void load(); // the row's state can have changed
  }

  function finished(id: string, data: Json): void {
    set(id, { step: "undone", ...undoneText(data) });
    onUndone();
    void load();
  }

  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-shelf]");
    if (!btn) return;
    if (btn.dataset.shelf === "all") {
      const shown = el.querySelectorAll("[data-id]").length;
      showAll = true;
      render();
      return el.querySelectorAll<HTMLElement>("[data-id]")[shown]?.focus();
    }
    const id = rowOf(btn);
    // Not `disabled`, which would drop the focus: a click while it works is ignored.
    if (!id || btn.getAttribute("aria-disabled") === "true") return;
    if (btn.dataset.shelf === "undo") void check(id);
    if (btn.dataset.shelf === "remove") void remove(id);
    if (btn.dataset.shelf === "cancel") {
      steps.delete(id);
      render();
    }
  });

  return { load };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** `error` is a sentence whenever `ok` is false, also for an answer that is not JSON. */
async function request(answer: Promise<Response>): Promise<{ ok: boolean; data: Json; error: string }> {
  try {
    const res = await answer;
    const data = ((await res.json().catch(() => null)) ?? {}) as Json;
    return { ok: res.ok, data, error: res.ok ? "" : String(data.error || `Failed (${res.status})`) };
  } catch (err) {
    return { ok: false, data: {}, error: "Network error: " + (err as Error).message };
  }
}
