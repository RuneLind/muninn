/** The shelf's clicks, requests and focus, in a DOM of its own (no globals but
 *  `fetch`, whose answers each test gives by hand). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ShelfPage } from "../../../gardener/shelf.ts";
import { createShelf } from "./wiki-gardener-shelf-controller.ts";
import { SHELF_CAP } from "./wiki-gardener-shelf.ts";

const page = (id: string, over: Partial<ShelfPage> = {}): ShelfPage =>
  ({ id, title: `Title ${id}`, relPath: `sources/${id}.mdx`, source: { collection: "article-summaries", url: `https://example.com/${id}` }, addedAt: 1_800_000_000_000, state: "added", exists: true, undoBegun: false, linkedFrom: [], uncommitted: false, factcheck: null, ...over }) as ShelfPage;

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
/** Answers the last request for the list. The controller drops the ones before it. */
function list(pages: ShelfPage[]) {
  const last = open.findLast((o) => o.call === "GET added");
  open = open.filter((o) => o.call !== "GET added" || o === last);
  return answer("GET added", { on: true, pages });
}
/** The undo requests that wait for an answer. */
const undos = () => open.map((o) => o.call).filter((c) => c !== "GET added");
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
    expect(undos()).toEqual(["GET a"]);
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
    expect(undos()).toEqual(["POST a"]);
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

  test("a click that leaves it on the row, as in Safari, still ends on the question", async () => {
    await show(page("a"), page("b"));
    const steps: string[] = [];
    const click = (id: string, verb: string, at: string) => {
      el.querySelector<HTMLElement>(at)!.focus(); // the nearest parent that can have it
      button(id, verb).click();
      steps.push(focus());
    };
    click("a", "undo", '[data-id="a"]');
    await answer("GET a", ready);
    steps.push(focus());
    click("a", "cancel", ".shelf-confirm");
    click("a", "undo", '[data-id="a"] a'); // on to a link of the row
    await answer("GET a", ready);
    steps.push(focus());
    button("a", "cancel").click();
    click("a", "undo", '[data-id="b"]'); // read on in another row
    await answer("GET a", ready);
    steps.push(focus());
    row("a").focus();
    void shelf.load(); // no step of this row
    await list([page("a"), page("b")]);
    steps.push(focus());
    click("a", "remove", ".shelf-confirm");
    expect(steps).toEqual(["a shelf-row", "a shelf-confirm", "a undo", "a shelf-title", "a shelf-title", "b shelf-row", "b shelf-row", "a shelf-row", "a undo"]);
  });

  test("scrolls only to a step of the row it is on, and only when it was on screen", async () => {
    await show(page("a"), page("b"));
    const proto = Object.getPrototypeOf(Object.getPrototypeOf(el)) as HTMLElement;
    const { focus: realFocus, getBoundingClientRect: realRect } = proto;
    let top = 0;
    let scrolls: boolean[] = [];
    proto.getBoundingClientRect = () => ({ top, bottom: top + 20 }) as DOMRect;
    proto.focus = function (this: HTMLElement, opts?: FocusOptions) {
      scrolls.push(!opts?.preventScroll);
      realFocus.call(this);
    };
    const height = el.ownerDocument.defaultView!.innerHeight;
    try {
      const question = async (at: number, on = "a") => {
        button("a", "undo").click();
        button(on, "undo").focus();
        top = at;
        scrolls = [];
        await answer("GET a", ready);
        const [did] = scrolls;
        top = 100;
        button("a", "cancel").focus();
        scrolls = [];
        button("a", "cancel").click();
        expect(scrolls).toEqual([true]); // «Keep the page»
        return did;
      };
      expect(await question(100)).toBe(true);
      expect(await question(-10)).toBe(true); // partly
      expect(await question(height - 10)).toBe(true);
      expect(await question(-20)).toBe(false);
      expect(await question(height)).toBe(false);
      expect(await question(100, "b")).toBe(false);
      top = 100;
      button("a", "undo").focus();
      scrolls = [];
      void shelf.load();
      await list([page("a"), page("b")]);
      el.focus();
      void shelf.load();
      await list([page("a"), page("b")]);
      expect(scrolls).toEqual([false, true, false]); // the true is the test's own focus()
    } finally {
      proto.focus = realFocus;
      proto.getBoundingClientRect = realRect;
    }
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

  test.each([
    ["undone", 200, { outcome: "undone", pages: [] }, "A new draft of the same source waits for a review. "],
    ["stopped half way", 409, { outcome: "edited", error: "The page has been changed" }, "The page has been changed. "],
  ])("one %s while git waits for a person says what git waits for, not «by hand»", async (_how, code, body, before) => {
    await show(page("a"));
    button("a", "undo").click();
    await answer("GET a", ready);
    button("a", "remove").click();
    await answer("POST a", { ...body, commitReason: "git-operation", commitDetail: "unmerged paths (log.md)", uncommitted: true }, code);
    expect(row("a").querySelector(".shelf-note")!.textContent).toEndWith(
      `${before}The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done.`,
    );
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
    await answer("POST a", { error: "The undo did not finish. Try again" }, 500);
    await list([]);
    expect(texts()).toEqual(["a: Undo"]);
    expect(row("a").textContent).toContain("The undo did not finish. Try again");
    button("a", "undo").click();
    await answer("GET a", { outcome: "already-undone" });
    expect(texts()).toEqual(["a: Already undone."]);
    expect(status.textContent).toBe("Title a: Already undone.");
  });

  describe("an undo whose reply is lost", () => {
    const realTimeout = globalThis.setTimeout;
    const waits: (() => void)[] = [];
    beforeEach(() => {
      waits.length = 0;
      globalThis.setTimeout = ((fn: () => void, ms?: number) => (ms === 5_000 ? waits.push(fn) : realTimeout(fn, ms))) as never;
    });
    afterEach(() => {
      globalThis.setTimeout = realTimeout;
    });
    const noteOf = () => row("a").querySelector(".shelf-note")?.textContent ?? "";
    const LOST = "The reply was lost: the page may or may not have been removed. Asking muninn…";
    const again = async () => {
      waits.shift()!();
      await settle();
    };
    async function lose(body: string | Error = "<html>", code = 502) {
      await show(page("a"));
      button("a", "undo").click();
      await answer("GET a", ready);
      button("a", "remove").click();
      await answer("POST a", body, code || undefined);
    }

    for (const [what, body, code] of [["a proxy's 502", "<html>", 502], ["a 200 that is not JSON", "<html>", 200], ["a dropped connection", new Error("offline"), 0]] as const) {
      test(`${what}: unknown until muninn says the page is gone`, async () => {
        await lose(body, code);
        expect(noteOf()).toBe(LOST);
        expect(undone).toBe(0);
        await answer("GET a", { outcome: "already-undone" });
        expect(noteOf()).toBe("Already undone.");
        expect(undone).toBe(1);
      });
    }

    test("not finished: said from the second answer on, for a slow undo can still end", async () => {
      await lose();
      await answer("GET a", ready);
      expect(noteOf()).toBe(LOST);
      await again();
      await answer("GET a", ready);
      expect(noteOf()).toBe("The undo has not finished: press Undo again. It goes on from where it stopped.");
      expect([waits, undos(), undone]).toEqual([[], [], 0]);
      button("a", "undo").click();
      expect(undos()).toEqual(["GET a"]);
    });

    test("not possible any more: muninn's reason", async () => {
      await lose();
      await answer("GET a", { outcome: "edited", reason: "Someone changed the page" });
      await again();
      await answer("GET a", { outcome: "edited", reason: "Someone changed the page" });
      expect(noteOf()).toBe("Someone changed the page");
    });

    test("six questions with no answer: the row says so, and Undo asks again; a new lost reply has six of its own", async () => {
      await lose();
      for (let round = 0; round < 2; round++) {
        for (let n = 0; n < 6; n++) {
          expect(noteOf()).toBe(LOST);
          await answer("GET a", "<html>", n % 2 ? 502 : 200);
          if (n < 5) await again();
        }
        expect(noteOf()).toBe("The reply was lost and muninn did not answer: whether the page was removed is not known. Undo asks again.");
        expect(status.textContent).toContain("Undo asks again.");
        expect([waits, undos()]).toEqual([[], []]);
        button("a", "undo").click();
        await answer("GET a", ready);
        button("a", "remove").click();
        await answer("POST a", "<html>", 502);
      }
    });

    test("once nothing answered, Undo checks again, and a list read that fails meanwhile does not write over it", async () => {
      await lose();
      while (noteOf().endsWith("…")) {
        while (open.length) await answer(open[0]!.call, "<html>", 502);
        if (waits.length) await again();
      }
      button("a", "undo").click();
      void shelf.load();
      await answer("GET added", "<html>", 502);
      expect(button("a", "undo").textContent).toBe("Checking…");
      expect(noteOf()).toBe("");
    });

    test("a question waiting its turn is not asked once the reader has pressed Undo", async () => {
      await lose();
      await answer("GET a", ready);
      button("a", "undo").click();
      expect(undos()).toEqual(["GET a"]);
      await again();
      expect(undos()).toEqual(["GET a"]);
    });

    test("a failed list read leaves the reader's new check alone, and so does the old question's answer", async () => {
      await lose();
      const old = open.findIndex((o) => o.call === "GET a");
      const [asked] = open.splice(old, 1);
      button("a", "undo").click();
      await answer("GET added", "<html>", 502);
      asked!.answer(new Response("<html>", { status: 502 }));
      await settle();
      expect(button("a", "undo").textContent).toBe("Checking…");
      expect(noteOf()).toBe("");
      expect(waits).toEqual([]);
      await answer("GET a", ready);
      expect(row("a").querySelector(".shelf-confirm")).not.toBeNull();
    });

    test("every request of the shelf has an end", async () => {
      const real = AbortSignal.timeout;
      const bounds: number[] = [];
      AbortSignal.timeout = (ms) => (bounds.push(ms), real.call(AbortSignal, ms));
      try {
        await lose();
      } finally {
        AbortSignal.timeout = real;
      }
      // The list, the check, the list, the undo, the list, the question.
      expect(bounds).toEqual(Array(6).fill(30_000));
      expect(open.every((o) => !!o.init?.signal)).toBe(true);
    });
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
    const now = [true, "Finish the undo: the page is removed, and the links to it in 1 page and the index:", "Remove"];
    expect(asked()).toEqual(now);
    await list([page("a", { exists: false }), page("b")]); // whatever a list says while it is open
    expect(asked()).toEqual(now);
  });

  test("every answer has the list read again, and an older read is dropped", async () => {
    await show(page("a"));
    void shelf.load(); // on its way when the check answers
    button("a", "undo").click();
    await answer("GET a", { outcome: "gone", reason: "It has already been removed by hand" });
    expect(open.map((o) => o.call)).toEqual(["GET added", "GET added"]);
    open.reverse();
    await answer("GET added", { on: true, pages: [page("a", { state: "gone", exists: false })] });
    await answer("GET added", { on: true, pages: [page("a")] });
    expect([!!row("a").querySelector("a.shelf-title"), !!button("a", "undo"), row("a").textContent!.includes("by hand")]).toEqual([false, false, true]);
    for (const [id, code, body] of [["b", 200, ready], ["c", 500, { error: "x" }]] as const) {
      open = [];
      await show(page(id));
      button(id, "undo").click();
      expect(open.map((o) => o.call)).toEqual([`GET ${id}`]);
      await answer(`GET ${id}`, body, code);
      expect(open.map((o) => o.call)).toEqual(["GET added"]);
    }
    open = [];
    await show(page("d"));
    button("d", "undo").click();
    await answer("GET d", ready);
    open = [];
    button("d", "remove").click();
    expect(open.map((o) => o.call)).toEqual(["POST d"]);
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
    await answer("GET added", { on: true, pages: [page("new")] });
    await answer("GET added", { on: true, pages: [page("old")] });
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
  expect(open.find((o) => o.call === "POST a")!.init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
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
