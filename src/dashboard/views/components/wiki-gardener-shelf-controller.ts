/// <reference lib="dom" />
/**
 * The shelf's requests and clicks. Every row's undo step lives in `steps`, not in
 * the DOM, so a reload or another row's click draws it again as it was.
 */
import type { ShelfPage } from "../../../gardener/shelf.ts";
import { answerCardNote } from "./wiki-gardener-batch.ts";
import { LOST_REPLY_READS, LOST_REPLY_WAIT_MS, readWriteReply, REPLY_TIMEOUT_MS } from "./write-reply.ts";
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

function onScreen(e: HTMLElement): boolean {
  const { top, bottom } = e.getBoundingClientRect();
  return bottom > 0 && top < e.ownerDocument.defaultView!.innerHeight;
}

export function createShelf({ el, status, wiki, withBot, onUndone }: ShelfDeps): { load: () => Promise<void> } {
  const steps = new Map<string, UndoStep>();
  let pages: ShelfPage[] = [];
  let on = false;
  let showAll = false;
  let factcheckUnavailable = false;

  const rowOf = (at: Element) => at.closest<HTMLElement>("[data-id]")?.dataset.id;

  /** Draw the shelf, and give the focus back. `own` is the row whose step this shows. */
  function render(own?: string): void {
    const at = el.ownerDocument.activeElement as HTMLElement | null;
    const had = at && el.contains(at) ? { id: rowOf(at), part: at.className, seen: onScreen(at) } : null;
    el.innerHTML = shelfHtml({ on, pages, wiki, now: Date.now(), showAll, steps, factcheckUnavailable });
    if (!had) return;
    const row = [...el.querySelectorAll<HTMLElement>("[data-id]")].find((r) => r.dataset.id === had.id);
    const question = row?.querySelector<HTMLElement>(".shelf-confirm");
    const parts = row ? [...row.querySelectorAll<HTMLElement>("a, button"), row] : [...el.querySelectorAll<HTMLElement>('[data-shelf="all"]')];
    const same = parts.find((p) => p.className === had.part); // no two parts of a row share one
    const mine = row !== undefined && had.id === own;
    // Safari puts a click's focus on the row, not on its button. The question
    // itself, never its Remove: a held Enter would answer it.
    const asked = mine && same === row ? question : null;
    const next = asked ?? same ?? question ?? row?.querySelector<HTMLElement>('[data-shelf="undo"]') ?? row ?? el;
    next.focus({ preventScroll: !(mine && had.seen) }); // the reader can have scrolled on
  }

  /** Draw a row's step. An outcome is said too, and any answer is newer than the list. */
  function set(id: string, step: UndoStep): void {
    steps.set(id, step);
    render(id);
    if ("text" in step) status.textContent = `${pages.find((p) => p.id === id)?.title}: ${step.text}`;
    if (step.step !== "checking" && step.step !== "removing") void load();
  }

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
    // A row an undo is on stays when the answer has dropped it, to show the result.
    const kept = pages.filter((p) => steps.has(p.id) && !fresh.some((f) => f.id === p.id));
    pages = [...kept, ...fresh].sort((a, b) => b.addedAt - a.addedAt);
    on = answer.data.on === true;
    factcheckUnavailable = answer.data.factcheckUnavailable === true;
    render();
  }

  const undoUrl = (id: string) => withBot(`/api/wiki/proposals/${encodeURIComponent(id)}/undo`);

  async function check(id: string): Promise<void> {
    set(id, { step: "checking" });
    const { ok, data, error } = await request(undoUrl(id));
    if (ok && data.outcome === "ready") {
      return set(id, { step: "confirm", pages: strings(data.pages), index: data.index === true, waiting: strings(data.waiting), begun: data.begun === true, exists: data.exists === true });
    }
    if (ok && data.outcome === "already-undone") return finished(id, data);
    set(id, { step: "refused", text: error || String(data.reason ?? "Undo is not possible") });
  }

  async function remove(id: string): Promise<void> {
    set(id, { step: "removing" });
    const { ok, data, error, status, json } = await request(undoUrl(id), { method: "POST", body: "{}" });
    if (readWriteReply(status, json).kind === "unknown") return replyLost(id);
    if (ok) return finished(id, data);
    set(id, { step: "refused", text: answerCardNote(error, data)! });
  }

  /** The page may be gone or not: muninn is asked until it says which, or until the reader presses something. */
  async function replyLost(id: string): Promise<void> {
    const step: UndoStep = { step: "refused", text: "The reply was lost: the page may or may not have been removed. Asking muninn…" };
    set(id, step);
    let still = 0;
    for (let n = 0; n < LOST_REPLY_READS; n++) {
      if (n > 0) await new Promise((r) => setTimeout(r, LOST_REPLY_WAIT_MS));
      if (steps.get(id) !== step) return;
      const { ok, data } = await request(undoUrl(id));
      if (steps.get(id) !== step) return;
      if (!ok || typeof data.outcome !== "string") continue;
      if (data.outcome === "already-undone") return finished(id, data);
      // Not after one answer: a slow undo can still be at work.
      if (++still < 2) continue;
      return set(id, { step: "refused", text: data.outcome === "ready" ? "The undo has not finished: press Undo again. It goes on from where it stopped." : String(data.reason ?? "Undo is not possible") });
    }
    set(id, { step: "refused", text: "The reply was lost and muninn did not answer: whether the page was removed is not known. Undo asks again." });
  }

  function finished(id: string, data: Json): void {
    set(id, { step: "undone", ...undoneText(data) });
    onUndone();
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
      render(id);
    }
  });

  return { load };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** `error` is a sentence whenever `ok` is false, also for an answer that is not JSON. */
async function request(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Json; error: string; status: number; json: unknown }> {
  try {
    const res = await fetch(url, { ...init, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(REPLY_TIMEOUT_MS) });
    const json: unknown = await res.json().catch(() => null);
    const data = (json ?? {}) as Json;
    return { ok: res.ok, status: res.status, json, data, error: res.ok ? "" : String(data.error || `Failed (${res.status})`) };
  } catch (err) {
    return { ok: false, status: 0, json: null, data: {}, error: "Network error: " + (err as Error).message };
  }
}
