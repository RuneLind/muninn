/// <reference lib="dom" />
/**
 * The shelf's requests and clicks. Every row's undo step lives in `steps`, not in
 * the DOM, so a reload or another row's click draws it again as it was.
 */
import type { ShelfPage } from "../../../gardener/shelf.ts";
import { shelfHtml, undoneText, type UndoStep } from "./wiki-gardener-shelf.ts";

export interface ShelfDeps {
  el: HTMLElement;
  wiki: string;
  withBot: (url: string) => string;
  jsonPost: RequestInit;
  /** After an undo: drafts may no longer fit, and the document is in the backlog again. */
  onUndone: () => void;
}

type Json = Record<string, unknown>;

export function createShelf({ el, wiki, withBot, jsonPost, onUndone }: ShelfDeps): { load: () => Promise<void> } {
  const steps = new Map<string, UndoStep>();
  let pages: ShelfPage[] = [];
  let on = false;
  let showAll = false;
  let factcheckUnavailable = false;

  const render = () => {
    el.innerHTML = shelfHtml({ on, pages, wiki, now: Date.now(), showAll, steps, factcheckUnavailable });
  };
  const button = (id: string, verb: string) =>
    [...el.querySelectorAll<HTMLElement>(`[data-shelf="${verb}"]`)].find((b) => b.closest<HTMLElement>("[data-id]")?.dataset.id === id);

  let loads = 0;
  async function load(): Promise<void> {
    const mine = ++loads;
    const answer = await request(withBot("/api/wiki/gardener/added"));
    if (mine !== loads) return; // a later load is on its way
    if (!answer.ok || !Array.isArray(answer.data.pages)) {
      if (pages.length > 0) return; // what is shown is still true enough to act on
      el.innerHTML = '<div class="shelf-note warn"></div>';
      el.firstElementChild!.textContent = answer.error;
      return;
    }
    const fresh = answer.data.pages as ShelfPage[];
    // An undone page is gone from the answer; its row stays, to say so.
    const kept = pages.filter((p) => steps.get(p.id)?.step === "undone" && !fresh.some((f) => f.id === p.id));
    pages = [...kept, ...fresh];
    on = answer.data.on === true;
    factcheckUnavailable = answer.data.factcheckUnavailable === true;
    for (const id of steps.keys()) if (!pages.some((p) => p.id === id)) steps.delete(id);
    render();
  }

  async function check(id: string): Promise<void> {
    steps.set(id, { step: "checking" });
    render();
    const { ok, data, error } = await request(withBot(`/api/wiki/proposals/${encodeURIComponent(id)}/undo`));
    if (ok && data.outcome === "ready") {
      steps.set(id, { step: "confirm", pages: strings(data.pages), waiting: strings(data.waiting), begun: data.begun === true });
      render();
      button(id, "remove")?.focus();
      return;
    }
    if (ok && data.outcome === "already-undone") return finished(id, data);
    steps.set(id, { step: "refused", text: error || String(data.reason ?? "Undo is not possible") });
    render();
  }

  async function remove(id: string): Promise<void> {
    steps.set(id, { step: "removing" });
    render();
    const { ok, data, error } = await request(withBot(`/api/wiki/proposals/${encodeURIComponent(id)}/undo`), jsonPost);
    if (ok) return finished(id, data);
    steps.set(id, { step: "refused", text: error + (data.uncommitted === true ? ". The change is not committed: commit it by hand." : "") });
    render();
    void load(); // the row's state can have changed
  }

  function finished(id: string, data: Json): void {
    steps.set(id, { step: "undone", ...undoneText(data) });
    render();
    onUndone();
    void load();
  }

  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-shelf]");
    if (!btn) return;
    if (btn.dataset.shelf === "all") {
      showAll = true;
      return render();
    }
    const id = btn.closest<HTMLElement>("[data-id]")?.dataset.id;
    if (!id) return;
    if (btn.dataset.shelf === "undo") void check(id);
    if (btn.dataset.shelf === "remove") void remove(id);
    if (btn.dataset.shelf === "cancel") {
      steps.delete(id);
      render();
      button(id, "undo")?.focus();
    }
  });

  return { load };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** `error` is a sentence whenever `ok` is false, also for an answer that is not JSON. */
async function request(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Json; error: string }> {
  try {
    const res = await fetch(url, init);
    const data = ((await res.json().catch(() => null)) ?? {}) as Json;
    return { ok: res.ok, data, error: res.ok ? "" : String(data.error || `Failed (${res.status})`) };
  } catch (err) {
    return { ok: false, data: {}, error: "Network error: " + (err as Error).message };
  }
}
