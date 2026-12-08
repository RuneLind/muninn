import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mountAnswerExport, unmountAnswerExport, ANSWER_EXPORT_ID } from "./wiki-answer-export.ts";
import type { AnswerCardsHandle } from "./wiki-answer-cards.ts";
import type { AnswerWire } from "./wiki-answer-card-model.ts";
import { exportStamp } from "../../../wiki/answer-export.ts";

/**
 * The export controls' click and fetch sequence (answer cards PR 4, fix round
 * 1), over a minimal hand-rolled DOM: these tests do not use happy-dom. What
 * the button looks like and the real clipboard are
 * `e2e/wiki-answer-export.spec.ts`; these cases pin the orderings a browser run
 * cannot hold still — a prefetch landing during a confirm, a refresh that
 * fails, a root detached under a live subscription.
 */

// ── Minimal DOM ───────────────────────────────────────────────────────────────

class El {
  id = "";
  className = "";
  type = "";
  title = "";
  textContent = "";
  disabled = false;
  hidden = false;
  attrs = new Map<string, string>();
  children: El[] = [];
  parent: El | null = null;
  /** Only the host is connected on its own. */
  connected = false;
  listeners = new Map<string, (() => void)[]>();
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
  getAttribute(n: string) {
    return this.attrs.get(n) ?? null;
  }
  append(...els: El[]) {
    for (const e of els) this.appendChild(e);
  }
  appendChild(e: El) {
    e.parent = this;
    this.children.push(e);
    return e;
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  get isConnected(): boolean {
    return this.connected || (this.parent?.isConnected ?? false);
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  click() {
    for (const fn of this.listeners.get("click") ?? []) fn();
  }
  focus() {
    focused = this;
  }
}

/** The element `focus()` was last called on. */
let focused: El | null = null;
/** Which control holds the focus, readably: a control's `data-answer-export`,
 *  else its class, else "elsewhere". */
const who = (e: El | null) => (e === null ? "nothing" : (e.getAttribute("data-answer-export") ?? (e.className || "elsewhere")));

let host: El;
const realDocument = (globalThis as { document?: unknown }).document;

function find(root: El, pred: (e: El) => boolean): El | null {
  if (pred(root)) return root;
  for (const c of root.children) {
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
}

beforeEach(() => {
  focused = null;
  host = new El();
  host.connected = true;
  const body = new El();
  (globalThis as { document?: unknown }).document = {
    createElement: () => new El(),
    getElementById: (id: string) => find(host, (e) => e.id === id),
    body,
    get activeElement() {
      return focused;
    },
  };
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = realDocument;
});

const newBtn = () => find(host, (e) => e.getAttribute("data-answer-export") === "new")!;
const againBtn = () => find(host, (e) => e.getAttribute("data-answer-export") === "again")!;
const orphanBtn = () => find(host, (e) => e.getAttribute("data-answer-export") === "orphans")!;
const msg = () => find(host, (e) => e.className === "wiki-answer-export-msg")!;
const tick = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

// ── Fakes ─────────────────────────────────────────────────────────────────────

const wire = (answerId: string, version: number, over: Partial<AnswerWire> = {}): AnswerWire => ({
  answerId,
  questionId: "O1",
  version,
  authorName: "Synne Testdal",
  choice: null,
  body: "x",
  createdAt: 0,
  firstCreatedAt: 0,
  exported: false,
  redacted: false,
  versionCount: version,
  mine: true,
  ...over,
});

/** A card handle the test drives: its answers, its load state, its refresh. */
function fakeHandle(answers: AnswerWire[], opts: { loaded?: boolean } = {}) {
  const listeners = new Set<() => void>();
  const h = {
    list: answers,
    isLoaded: opts.loaded ?? true,
    refreshes: 0,
    /** What the next refresh does: load these answers, or fail (null). */
    nextLoad: undefined as AnswerWire[] | null | undefined,
    listeners,
    notify() {
      for (const cb of [...listeners]) cb();
    },
    handle: null as unknown as AnswerCardsHandle,
  };
  h.handle = {
    answers: () => h.list,
    unexportedCount: () => h.list.filter((a) => !a.exported && !a.redacted).length,
    loaded: () => h.isLoaded,
    refresh: async () => {
      h.refreshes++;
      if (h.nextLoad === null) return; // a failed reload: no change notice
      if (h.nextLoad !== undefined) h.list = h.nextLoad;
      h.isLoaded = true;
      h.notify();
    },
    onChange: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as AnswerCardsHandle;
  return h;
}

/** The header the server stamped at fetch time. */
const OLD_HEADER = "<!-- answers · w · plans/p.mdx · exported 2026-01-01 00:00 -->";
const blockFor = (rows: [string, number][]) =>
  rows.length ? [OLD_HEADER, ...rows.map(([id, v]) => `### O1 — ${id} v${v}`), "", "<!-- orphaned answers in w: 0 -->", ""].join("\n") : "";

const ORPHAN_HEADER = "<!-- orphaned answers · w · exported 2026-01-01 00:00 -->";
const orphanBlockFor = (rows: [string, number][]) =>
  rows.length ? [ORPHAN_HEADER, ...rows.map(([id, v]) => `### O1 — ${id} v${v} · plans/gone.mdx, page gone`), ""].join("\n") : "";

/** A fetch that answers the export GET (plain and `again=1`) from `state`, and
 *  the confirm; every call is recorded, and a GET can be held by the test.
 *  `orphans` are the wiki's orphans: a page confirm marks one that is also in
 *  `rows` (an orphan on this page), an orphan confirm marks only orphans. */
function fakeServer(state: { rows: [string, number][]; orphanCount?: number; orphans?: [string, number][]; failGet?: boolean; lastBatch?: [string, number][] }) {
  const calls: { url: string; body?: unknown }[] = [];
  const held: (() => void)[] = [];
  let hold = false;
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("/api/wiki/answers/export/confirm")) {
      const body = calls.at(-1)!.body as { rows: [string, number][]; orphans?: boolean };
      const marked = new Set(body.rows.map(([id, v]) => `${id}:${v}`));
      if (!body.orphans) {
        state.lastBatch = body.rows;
        state.rows = state.rows.filter(([id, v]) => !marked.has(`${id}:${v}`));
      }
      state.orphans = (state.orphans ?? []).filter(([id, v]) => !marked.has(`${id}:${v}`));
      return json({ marked: marked.size });
    }
    // Snapshot NOW: a held GET answers what the server had when it was asked.
    const rows = [...state.rows];
    const orphans = [...(state.orphans ?? [])];
    if (hold) await new Promise<void>((r) => held.push(r));
    if (state.failGet) return new Response("{}", { status: 500 });
    const one = { block: blockFor(rows), rows, count: rows.length };
    // The page's last batch, as the real route answers it.
    const last = state.lastBatch ?? [];
    const again = { block: blockFor(last), rows: last, count: last.length };
    const orphanCount = state.orphanCount ?? orphans.length;
    const orphanExport = { block: orphanBlockFor(orphans), rows: orphans, count: orphans.length };
    return json(url.includes("again=1") ? { ...again, orphanCount } : { ...one, orphanCount, again, orphanExport });
  }) as unknown as typeof fetch;
  return {
    calls,
    fetchFn,
    gets: () => calls.filter((c) => !c.url.includes("/confirm")).length,
    confirms: () => calls.filter((c) => c.url.includes("/confirm")),
    hold: (on: boolean) => {
      hold = on;
    },
    release: () => held.splice(0).forEach((r) => r()),
  };
}

function mount(h: ReturnType<typeof fakeHandle>, srv: ReturnType<typeof fakeServer>, over: { copy?: (t: string) => Promise<boolean>; now?: () => number; canExport?: boolean } = {}) {
  mountAnswerExport(host as unknown as HTMLElement, h.handle, { answerable: true, canExport: over.canExport ?? true }, {
    wiki: "w",
    relPath: "plans/p.mdx",
    lang: "en",
    fetchFn: srv.fetchFn,
    copy: over.copy ?? (async () => true),
    now: over.now,
  });
}

// ── Cases ─────────────────────────────────────────────────────────────────────

describe("answer export fix round 1: the click", () => {

  test("the confirm names the page it confirms for", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    mount(h, srv);
    await tick();
    newBtn().click();
    await tick();
    expect(srv.confirms().map((c) => c.body)).toEqual([{ wiki: "w", relPath: "plans/p.mdx", rows: [["a", 1]] }]);
  });

  test("a prefetch started before the confirm landing after it, then a failed card reload: no second copy or confirm", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    let releaseCopy!: (ok: boolean) => void;
    let copies = 0;
    const copy = () => {
      copies++;
      return copies === 1 ? new Promise<boolean>((r) => (releaseCopy = r)) : Promise.resolve(true);
    };
    mount(h, srv, { copy });
    await tick();
    newBtn().click();
    // While the copy is in flight a card change starts a prefetch; the server
    // still has `a` unexported, and the answer is held until after the confirm.
    srv.hold(true);
    h.notify();
    await tick();
    h.nextLoad = null; // the reload after the confirm fails
    releaseCopy(true);
    await tick(10);
    expect(srv.confirms().length).toBe(1);
    srv.hold(false);
    srv.release();
    await tick(10);
    expect(newBtn().disabled).toBe(true);
    newBtn().click();
    await tick(10);
    expect(copies).toBe(1);
    expect(srv.confirms().length).toBe(1);
  });
});

describe("answer export fix round 2: Copy orphaned answers", () => {
  test("copies the orphan block with the click's time, confirms it as orphans, then fetches again", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]], orphans: [["g1", 1], ["g2", 3]] });
    const copies: string[] = [];
    const click = Date.parse("2026-10-08T07:14:30Z"); // 09:14 Oslo
    mount(h, srv, { copy: async (t) => (copies.push(t), true), now: () => click });
    await tick();
    expect([orphanBtn().hidden, orphanBtn().disabled, orphanBtn().textContent]).toEqual([false, false, "Copy orphaned answers (2)"]);
    const getsBefore = srv.gets();
    orphanBtn().click();
    await tick(10);
    expect(copies.length).toBe(1);
    expect(copies[0]!.split("\n")[0]).toBe(`<!-- orphaned answers · w · exported ${exportStamp(click)} -->`);
    expect(copies[0]!.split("\n").slice(1)).toEqual(orphanBlockFor([["g1", 1], ["g2", 3]]).split("\n").slice(1));
    expect(srv.confirms().map((c) => c.body)).toEqual([{ wiki: "w", orphans: true, rows: [["g1", 1], ["g2", 3]] }]);
    expect(srv.gets()).toBeGreaterThan(getsBefore);
    expect(msg().textContent).toBe("Copied 2 orphaned answers.");
    expect(orphanBtn().hidden).toBe(true);
    // The page's own answer was not touched.
    expect(newBtn().textContent).toBe("Copy new answers (1)");
  });

  test("an orphan that Copy new answers already confirmed is not copied again: the click fetches instead", async () => {
    // `a` is an answer on this page whose question is gone: both blocks hold it.
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]], orphans: [["a", 1]] });
    const copies: string[] = [];
    mount(h, srv, { copy: async (t) => (copies.push(t), true) });
    await tick();
    // Every later GET is held, and the card reload after the copy fails: the
    // orphan block on hand is still the one from before the copy.
    srv.hold(true);
    h.nextLoad = null;
    newBtn().click();
    await tick(10);
    expect(copies.length).toBe(1);
    expect(orphanBtn().hidden).toBe(false);
    const getsBefore = srv.gets();
    orphanBtn().click();
    await tick(10);
    expect(copies.length).toBe(1);
    expect(srv.confirms().length).toBe(1);
    expect(srv.gets()).toBe(getsBefore + 1);
    expect(msg().textContent).toBe("The answers changed. Loading the new ones; click again.");
    srv.hold(false);
    srv.release();
    await tick(10);
    expect(orphanBtn().hidden).toBe(true);
  });

  test("a failed clipboard write confirms nothing", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]], orphans: [["g1", 1]] });
    mount(h, srv, { copy: async () => false });
    await tick();
    orphanBtn().click();
    await tick(10);
    expect(srv.confirms()).toEqual([]);
    expect(msg().textContent).toBe("Could not copy to the clipboard. Nothing was marked as copied.");
    expect([orphanBtn().hidden, orphanBtn().disabled]).toEqual([false, false]);
  });
});

// D8 (mimir plans/muninn-wiki-effort-line-and-page-chain): «Copy new answers»
// hides at 0 like the orphan button, and the click that copies the last new
// answer hands focus to «Copy again».
describe("Copy new answers hides at 0", () => {
  test("hidden while the cards hold no new answer, shown when one arrives", async () => {
    const h = fakeHandle([wire("a", 1, { exported: true })]);
    const srv = fakeServer({ rows: [] });
    mount(h, srv);
    await tick();
    expect(newBtn().hidden).toBe(true);
    h.list = [wire("a", 1, { exported: true }), wire("b", 1)];
    h.notify();
    await tick();
    expect({ hidden: newBtn().hidden, text: newBtn().textContent }).toEqual({ hidden: false, text: "Copy new answers (1)" });
    expect(againBtn().hidden).toBe(false);
  });

  test("copying the last new answer hides the button and focuses Copy again", async () => {
    const h = fakeHandle([wire("a", 1), wire("b", 2)]);
    const srv = fakeServer({ rows: [["a", 1], ["b", 2]] });
    mount(h, srv);
    await tick();
    expect(newBtn().hidden).toBe(false);
    h.nextLoad = [wire("a", 1, { exported: true }), wire("b", 2, { exported: true })];
    newBtn().click();
    await tick(10);
    expect(newBtn().hidden).toBe(true);
    expect(againBtn().disabled).toBe(false);
    expect(focused).toBe(againBtn());
  });

  test("a copy that leaves new answers keeps the button and moves no focus", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    mount(h, srv);
    await tick();
    // Another answer lands during the confirm: one new answer is left.
    h.nextLoad = [wire("a", 1, { exported: true }), wire("c", 1)];
    newBtn().click();
    await tick(10);
    expect(newBtn().hidden).toBe(false);
    expect(focused).toBe(null);
  });

  test("a failed copy moves no focus, even when the count went to 0 meanwhile", async () => {
    const h = fakeHandle([wire("a", 1)]);
    // A last batch, so «Copy again» is enabled and could take focus.
    const srv = fakeServer({ rows: [["a", 1]], lastBatch: [["z", 1]] });
    let release!: (ok: boolean) => void;
    mount(h, srv, { copy: () => new Promise<boolean>((r) => (release = r)) });
    await tick();
    newBtn().click();
    // Another tab exported the answer while this copy was in flight.
    h.list = [wire("a", 1, { exported: true })];
    h.notify();
    await tick();
    expect(newBtn().hidden).toBe(true);
    release(false);
    await tick(10);
    expect(focused).toBe(null);
  });

  test("a failed clipboard write moves no focus", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    mount(h, srv, { copy: async () => false });
    await tick();
    newBtn().click();
    await tick(10);
    expect(newBtn().hidden).toBe(false);
    expect(focused).toBe(null);
  });
});

// Fix round 1 (PR 964, F1 + F2): focus moves only when the reader's focus is
// still where the hidden button left it, and a hide under the focus never
// drops it to <body>.
describe("Copy new answers: where focus goes", () => {
  /** `srv`'s fetch with the confirm POST held until `release()`. */
  function holdConfirm(srv: ReturnType<typeof fakeServer>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/wiki/answers/export/confirm")) await gate;
      return srv.fetchFn(url, init);
    }) as unknown as typeof fetch;
    return { fetchFn, release: () => release() };
  }

  test("focus the reader moved elsewhere during the confirm stays there", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    const held = holdConfirm(srv);
    mountAnswerExport(host as unknown as HTMLElement, h.handle, { answerable: true, canExport: true }, {
      wiki: "w",
      relPath: "plans/p.mdx",
      lang: "en",
      fetchFn: held.fetchFn,
      copy: async () => true,
    });
    await tick();
    newBtn().focus();
    h.nextLoad = [wire("a", 1, { exported: true })];
    newBtn().click();
    await tick();
    // The reader starts typing in an answer card's composer meanwhile.
    const composer = new El();
    composer.focus();
    held.release();
    await tick(10);
    expect(newBtn().hidden).toBe(true);
    expect(againBtn().disabled).toBe(false);
    expect(who(focused)).toBe("elsewhere");
    expect(focused).toBe(composer);
  });

  test("the button keeps the focus through a copy of the last answer: focus goes to Copy again, the copy stays announced", async () => {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [["a", 1]] });
    mount(h, srv);
    await tick();
    newBtn().focus();
    // The cards reload inside the confirm, while the controls are still busy.
    h.nextLoad = [wire("a", 1, { exported: true })];
    newBtn().click();
    await tick(10);
    expect(newBtn().hidden).toBe(true);
    expect(who(focused)).toBe("again");
    expect(msg().textContent).toBe("Copied 1 answer.");
  });

  /** The stale path: another tab exported `a`, so the server's block is empty
   *  while the cards still show `a` as new; the click reloads the cards and the
   *  count drops to 0 under the focused button. */
  async function staleClick(lastBatch?: [string, number][]) {
    const h = fakeHandle([wire("a", 1)]);
    const srv = fakeServer({ rows: [], lastBatch });
    mount(h, srv);
    await tick();
    expect(newBtn().hidden).toBe(false);
    newBtn().focus();
    h.nextLoad = [wire("a", 1, { exported: true })];
    newBtn().click();
    await tick(10);
    expect(srv.confirms()).toEqual([]);
    expect(newBtn().hidden).toBe(true);
    return h;
  }

  test("hidden under the focus with no last batch: focus goes to the status line, which says there is nothing new", async () => {
    await staleClick();
    expect(againBtn().disabled).toBe(true);
    expect(who(focused)).toBe("wiki-answer-export-msg");
    expect(focused).toBe(msg());
    expect(msg().getAttribute("tabindex")).toBe("-1");
    expect(msg().textContent).toBe("No new answers to copy.");
  });

  test("hidden under the focus with a last batch: focus goes to Copy again", async () => {
    await staleClick([["z", 1]]);
    expect(againBtn().disabled).toBe(false);
    expect(who(focused)).toBe("again");
    expect(focused).toBe(againBtn());
    expect(msg().textContent).toBe("No new answers to copy.");
  });

  // Fix round 2 (PR 964): «No new answers to copy.» holds only while the count is 0.
  test("after the stale path settles, a new answer clears «No new answers to copy.»", async () => {
    const h = await staleClick();
    expect(msg().textContent).toBe("No new answers to copy.");
    // A colleague answers a card.
    h.list = [wire("a", 1, { exported: true }), wire("b", 1)];
    h.notify();
    await tick(10);
    expect({ hidden: newBtn().hidden, text: newBtn().textContent }).toEqual({ hidden: false, text: "Copy new answers (1)" });
    expect(msg().textContent).toBe("");
  });

  /** A copy of `a` held in flight while the button holds the focus; another
   *  tab exports `a` meanwhile, so the count drops to 0 under the focus while
   *  the controls are busy. Returns the copy's release. */
  async function hideWhileBusy() {
    const h = fakeHandle([wire("a", 1)]);
    // A last batch, so «Copy again» is enabled once the controls are not busy.
    const srv = fakeServer({ rows: [["a", 1]], lastBatch: [["z", 1]] });
    let release!: (ok: boolean) => void;
    mount(h, srv, { copy: () => new Promise<boolean>((r) => (release = r)) });
    await tick();
    newBtn().focus();
    newBtn().click();
    h.list = [wire("a", 1, { exported: true })];
    h.notify();
    await tick();
    expect(newBtn().hidden).toBe(true);
    return (ok: boolean) => release(ok);
  }

  test("hidden under the focus while busy: focus waits for the copy to end, then goes to Copy again", async () => {
    const release = await hideWhileBusy();
    release(false);
    await tick(10);
    expect(who(focused)).toBe("again");
    expect(focused).toBe(againBtn());
    // The click's own outcome stays.
    expect(msg().textContent).toBe("Could not copy to the clipboard. Nothing was marked as copied.");
  });

  test("hidden under the focus while busy, then the reader moves to another input: focus stays there", async () => {
    const release = await hideWhileBusy();
    const composer = new El();
    composer.focus();
    release(false);
    await tick(10);
    expect(who(focused)).toBe("elsewhere");
    expect(focused).toBe(composer);
  });
});
