/** The shelf's clicks, requests and focus, in a DOM of its own (no globals but
 *  `fetch`, whose answers each test gives by hand). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ShelfPage } from "../../../gardener/shelf.ts";
import { createShelf } from "./wiki-gardener-shelf-controller.ts";
import { SHELF_CAP } from "./wiki-gardener-shelf.ts";

const page = (id: string, over: Partial<ShelfPage> = {}): ShelfPage =>
  ({ id, title: `Title ${id}`, relPath: `sources/${id}.mdx`, source: { collection: "article-summaries", url: `https://example.com/${id}` }, addedAt: Date.now(), state: "added", exists: true, undoBegun: false, linkedFrom: [], uncommitted: false, factcheck: null, ...over }) as ShelfPage;

const realFetch = globalThis.fetch;
let el: HTMLElement;
let status: HTMLElement;
let outside: HTMLElement;
let shelf: ReturnType<typeof createShelf>;
let undone = 0;
/** Requests that wait for an answer, oldest first. */
let open: { call: string; init?: RequestInit; answer: (r: Response | Error) => void }[] = [];

const settle = () => new Promise((r) => setTimeout(r, 0));
async function answer(call: string, body: object | string | Error, code = 200) {
  const i = open.findIndex((o) => o.call === call);
  if (i < 0) throw new Error(`no open ${call}, only ${open.map((o) => o.call).join(", ")}`);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  open.splice(i, 1)[0]!.answer(body instanceof Error ? body : new Response(text, { status: code }));
  await settle();
}
const list = (pages: ShelfPage[]) => answer("GET added", { on: true, pages });
async function show(...pages: ShelfPage[]) {
  void shelf.load();
  await list(pages);
}
const row = (id: string) => el.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const button = (id: string, verb: string) => row(id).querySelector<HTMLElement>(`[data-shelf="${verb}"]`)!;
/** Where the focus is, as text: a DOM node in a failed `expect` prints for minutes. */
function focus(): string {
  const at = el.ownerDocument.activeElement as HTMLElement;
  const what = at.dataset.shelf ?? (at.id || at.className || at.tagName);
  const id = at.closest<HTMLElement>("[data-id]")?.dataset.id;
  return id === undefined ? what : `${id} ${what}`;
}
/** What a click or Enter does: the button has the focus, then is clicked. */
function press(b: HTMLElement) {
  b.focus();
  b.click();
}
const ready = { outcome: "ready", pages: ["concepts/Host.md"], index: true, exists: true, waiting: [], begun: false };

beforeEach(() => {
  const doc = new Window().document as unknown as Document;
  doc.body.innerHTML = '<div data-id="a"><input id="outside"></div><div id="shelf" tabindex="-1"></div><div id="status"></div>';
  [el, status, outside] = ["shelf", "status", "outside"].map((id) => doc.getElementById(id)!) as [HTMLElement, HTMLElement, HTMLElement];
  open = [];
  undone = 0;
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    new Promise((resolve, reject) => {
      const call = `${init?.method ?? "GET"} ${url.endsWith("/added") ? "added" : url.split("/").at(-2)}`;
      open.push({ call, init, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) });
    })) as unknown as typeof fetch;
  shelf = createShelf({ el, status, wiki: "w", withBot: (url) => url, onUndone: () => void undone++ });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("the focus", () => {
  test("goes to the question, never to Remove, so a held Enter confirms nothing", async () => {
    await show(page("a"));
    press(button("a", "undo"));
    expect(focus()).toBe("a undo");
    button("a", "undo").click(); // Enter again while it checks
    expect(open.map((o) => o.call)).toEqual(["GET a"]);
    await answer("GET a", ready);
    expect(focus()).toBe("a shelf-confirm");
    expect(row("a").querySelector(".shelf-confirm p")!.textContent).toBe("Remove the page from the wiki, and the links to it in 1 page and the index:");
  });

  test("is left alone when the reader has gone elsewhere", async () => {
    await show(page("a"), page("b"));
    press(button("a", "undo"));
    outside.focus();
    await answer("GET a", ready);
    expect(focus()).toBe("a outside"); // on the review card of the same proposal

    press(button("b", "undo"));
    row("a").querySelector("a")!.focus();
    await answer("GET b", ready);
    expect(focus()).toBe("a shelf-title");
    button("a", "remove").focus();
    void shelf.load();
    await list([page("a"), page("b")]);
    expect(focus()).toBe("a remove");
  });

  test("stays on the row: kept, refused, removing, undone", async () => {
    await show(page("a"));
    press(button("a", "undo"));
    await answer("GET a", ready);
    press(button("a", "cancel"));
    expect(focus()).toBe("a undo");

    press(button("a", "undo"));
    await answer("GET a", { outcome: "edited", reason: "why" });
    expect(focus()).toBe("a undo");

    press(button("a", "undo"));
    await answer("GET a", ready);
    press(button("a", "remove"));
    expect(focus()).toBe("a undo");
    button("a", "undo").click(); // «Removing…»
    expect(open.map((o) => o.call)).toEqual(["POST a"]);
    await answer("POST a", { outcome: "undone", pages: [] });
    expect(focus()).toBe("a shelf-row undone");
  });

  test("stays on exactly what had it when the list is drawn again", async () => {
    const pages = Array.from({ length: SHELF_CAP + 2 }, (_, i) => page(String(i)));
    await show(...pages);
    const reload = async (to = pages) => {
      void shelf.load();
      await list(to);
    };
    const moved: string[] = [];
    const check = async (...selectors: string[]) => {
      for (const selector of selectors) {
        el.querySelector<HTMLElement>(selector)!.focus();
        const before = focus();
        await reload();
        if (focus() !== before) moved.push(`${before} -> ${focus()}`);
      }
    };
    const r = '[data-id="2"]';
    await check(`${r} a`, `${r} .shelf-meta a`, `${r} [data-shelf="undo"]`, r, '[data-shelf="all"]');
    button("2", "undo").click();
    await answer("GET 2", ready);
    await check(`${r} .shelf-confirm`, `${r} [data-shelf="remove"]`, `${r} [data-shelf="cancel"]`);
    expect(moved).toEqual([]);

    // What had it is gone: the shelf, so that Tab goes on from here.
    row("3").focus();
    await reload(pages.filter((p) => p.id !== "3"));
    expect(focus()).toBe("shelf");
  });

  test("«Show all» puts it on the first new row", async () => {
    await show(...Array.from({ length: SHELF_CAP + 2 }, (_, i) => page(String(i))));
    press(el.querySelector<HTMLElement>('[data-shelf="all"]')!);
    expect(focus()).toBe(`${SHELF_CAP} shelf-row`);
  });
});

describe("a reload while an undo runs", () => {
  const texts = () => [...el.querySelectorAll<HTMLElement>("[data-id]")].map((r) => `${r.dataset.id}: ${r.querySelector(".shelf-undo, .shelf-note, .shelf-confirm")?.textContent ?? ""}`);

  test("a row that has left the list keeps its place and gets its result", async () => {
    const [a, b, c] = [page("a", { addedAt: 3 }), page("b", { addedAt: 2 }), page("c", { addedAt: 1 })];
    await show(a, b, c);
    for (const id of ["b", "a"]) {
      button(id, "undo").click();
      await answer(`GET ${id}`, ready);
      button(id, "remove").click();
    }
    // `a` answers first; the server has settled `b` too, but still commits it.
    await answer("POST a", { outcome: "undone", pages: [] });
    await list([c]);
    expect(texts()).toEqual([expect.stringContaining("a: Removed from the wiki."), "b: Removing…", "c: Undo"]);
    await answer("POST b", { outcome: "undone", pages: [], uncommitted: true });
    await list([c]);
    expect(texts()).toEqual([expect.stringContaining("a: Removed from the wiki."), expect.stringContaining("commit it by hand"), "c: Undo"]);
    expect(status.textContent).toStartWith("Title b: Removed");
  });

  test("so does one undone in another tab, in every step", async () => {
    await show(page("a"));
    button("a", "undo").click();
    void shelf.load();
    await list([]);
    expect(texts()).toEqual(["a: Checking…"]);
    await answer("GET a", { ...ready });
    void shelf.load();
    await list([]);
    expect(row("a").querySelector(".shelf-confirm")).not.toBeNull();
    button("a", "remove").click();
    await answer("POST a", new Error("offline"));
    await list([]);
    expect(texts()).toEqual(["a: Undo"]);
    expect(row("a").textContent).toContain("Network error: offline");
    button("a", "undo").click();
    await answer("GET a", { outcome: "already-undone" });
    expect(texts()).toEqual(["a: Already undone."]);
    expect(status.textContent).toBe("Title a: Already undone.");
  });

  test("such a row stands once, and in its place by age", async () => {
    const [a, b] = [page("a", { addedAt: 2 }), page("b", { addedAt: 1 })];
    await show(a, b);
    button("b", "undo").click();
    for (const answered of [[a, b], [a]]) {
      void shelf.load();
      await list(answered);
      expect(texts()).toEqual(["a: Undo", "b: Checking…"]);
    }
  });

  test("the question is asked of the page as the check found it, not as an older list had it", async () => {
    const asked = () => [!!row("a").querySelector("a.shelf-title"), row("a").querySelector(".shelf-confirm p")!.textContent, button("a", "remove").textContent];
    await show(page("a"), page("b"));
    button("a", "undo").click();
    await answer("GET a", { ...ready, pages: [], index: false, exists: false, begun: true });
    expect(!!row("b").querySelector("a.shelf-title")).toBe(true);
    expect(asked()).toEqual([false, "Finish the undo. The page and the links to it are already gone.", "Finish undo"]);
    button("a", "cancel").click();
    button("a", "undo").click(); // someone has put it back since
    await answer("GET a", { ...ready, begun: true });
    expect(asked()).toEqual([true, "Finish the undo: the page is removed, and the links to it in 1 page and the index:", "Remove"]);
  });

  test("a row no undo is on leaves with the list", async () => {
    await show(page("a"), page("b"));
    button("a", "undo").click();
    await answer("GET a", ready);
    button("a", "cancel").click();
    void shelf.load();
    await list([page("b")]);
    expect(texts()).toEqual(["b: Undo"]);
  });

  test("the answer to an older load is not drawn, and a failed one leaves the rows", async () => {
    void shelf.load();
    void shelf.load();
    open.reverse(); // the newer is answered first
    await list([page("new")]);
    await list([page("old")]);
    expect(texts()).toEqual(["new: Undo"]);
    void shelf.load();
    await answer("GET added", { error: "down" }, 500);
    expect(texts()).toEqual(["new: Undo"]);
  });

  test("a first load that fails says why, also when the answer is no JSON", async () => {
    void shelf.load();
    await answer("GET added", { error: "could <not> read" }, 500);
    expect(el.textContent).toBe("could <not> read");
    void shelf.load();
    await answer("GET added", "<html>", 502);
    expect(el.textContent).toBe("Failed (502)");
  });
});

test("what happened is said in the status line, which is never drawn again", async () => {
  await show(page("a"), page("b"));
  press(button("a", "undo"));
  await answer("GET a", ready);
  press(button("a", "remove"));
  expect(open[0]!.init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
  await answer("POST a", { error: "Someone is editing it" }, 409);
  expect(status.textContent).toBe("Title a: Someone is editing it");
  expect(row("a").textContent).toContain("Someone is editing it");

  press(button("b", "undo"));
  await answer("GET b", new Error("offline"));
  expect(status.textContent).toBe("Title b: Network error: offline");
  press(button("b", "undo"));
  await answer("GET b", ready);
  press(button("b", "remove"));
  await answer("POST b", { outcome: "undone", pages: [] });
  expect(status.textContent).toStartWith("Title b: Removed from the wiki.");
  expect(undone).toBe(1);
});
