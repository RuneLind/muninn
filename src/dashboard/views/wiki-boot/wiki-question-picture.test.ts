/**
 * Which box a question card's picture marks, and when a click on one counts,
 * through every change the answer card's client makes to its form or answers
 * (`answerPicture` in `wiki-answer-cards.ts`). The card is the page route's own
 * render; the answer route is a stub each test scripts.
 *
 * Own process: it installs happy-dom's globals.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { questionRenderOptionsFor, renderWikiHtml } from "../../../wiki/render.ts";
import type { AnswerWire } from "../components/wiki-answer-card-model.ts";
import { enhanceAnswerCards } from "../components/wiki-answer-cards.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
});
afterAll(() => {
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
});

const REL = "plans/shed.mdx";
const page = (closed = false) => `<Question id="O1" choices="A|B">

**Paint the shed?**

| What | Before | A | B |
|---|---|---|---|
| The door | red | red | [blue](https://example.com) |

- **A — Keep it:** why
- **B — Change it:** why

</Question>

<DecisionLog>

- **D1** — Done.
- **O1** — Paint?${closed ? " Closed 2026-10-08 (D1)." : ""}

</DecisionLog>
`;

const answer = (over: Partial<AnswerWire> = {}): AnswerWire =>
  ({ answerId: "a1", questionId: "O1", version: 1, versionCount: 1, authorName: "Kari Nordmann", choice: "A", body: "", createdAt: 1000, firstCreatedAt: 1000, exported: false, redacted: false, mine: true, asked: true, ...over }) as AnswerWire;

interface Stub {
  /** The next answer lists, the last one kept; a status fails the load. */
  gets: (AnswerWire[] | number | "off")[];
  /** What the next POST answers; a promise holds the save in flight. */
  post?: () => Response | Promise<Response>;
}
const settle = async () => {
  for (let k = 0; k < 8; k++) await new Promise((r) => setTimeout(r, 0));
};

async function mount(stub: Stub, opts: { closed?: boolean; answerable?: boolean; canExport?: boolean } = {}) {
  const md = page(opts.closed);
  const answerable = opts.answerable ?? true;
  const html = renderWikiHtml(md, () => undefined, { wiki: "fixture", question: questionRenderOptionsFor(md, null, answerable, null), views: true });
  document.body.innerHTML = `<div id="wrap"><div class="wiki-article">${html}</div></div>`;
  const root = document.getElementById("wrap")!;
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
    if (init?.method === "POST") return stub.post!();
    const next = stub.gets.length > 1 ? stub.gets.shift()! : stub.gets[0]!;
    if (typeof next === "number") return new Response("no", { status: next });
    return Response.json(next === "off" ? { answerable: false } : { answerable: true, answers: next });
  }) as unknown as typeof fetch;
  const handle = enhanceAnswerCards(root, answerable ? ({ answerable: true, canExport: opts.canExport } as never) : undefined, { wiki: "fixture", relPath: REL, fetchFn });
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const box = (letter: string) => $(`.qt-answer[data-qt-choice="${letter}"]`);
  return {
    $, box, calls, handle, stub,
    pick: (letter: string) => box(letter).querySelector<HTMLButtonElement>(".qt-pick")!,
    radio: (value: string) => $<HTMLInputElement>(`form.q-composer input[value="${value}"]`),
    /** `A Your choice live`: the marked box, its words, and if a click counts. */
    shows: () => {
      const on = [...root.querySelectorAll<HTMLElement>(".qt-answer")].filter((b) => b.querySelector(".qt-pick")!.getAttribute("aria-pressed") === "true");
      expect(on.every((b) => b.classList.contains("qt-chosen"))).toBe(true);
      expect(root.querySelectorAll(".qt-chosen, .qt-you:not([hidden])")).toHaveLength(on.length * 2);
      const live = $(".qt").classList.contains("qt-live");
      for (const p of root.querySelectorAll(".qt-pick")) expect([p.getAttribute("aria-disabled"), p.getAttribute("tabindex")]).toEqual(live ? [null, null] : ["true", "-1"]);
      expect($(".qt-hint").hidden).toBe(!live);
      return `${on.map((b) => `${b.getAttribute("data-qt-choice")} ${b.querySelector(".qt-you")!.textContent}`).join(", ") || "none"}${live ? " live" : ""}`;
    },
  };
}
const change = (el: HTMLInputElement) => {
  el.checked = true;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

describe("open, and the viewer has not answered: the picture is the form", () => {
  test("nothing is picked at first; a radio, a box, Not sure and Clear choice all show", async () => {
    const c = await mount({ gets: [[]] });
    await settle();
    expect(c.shows()).toBe("none live");
    change(c.radio("B"));
    expect(c.shows()).toBe("B Your choice live");
    c.box("A").querySelector<HTMLElement>(".qt-val")!.click();
    expect(c.shows()).toBe("A Your choice live");
    expect([c.radio("A").checked, c.radio("B").checked]).toEqual([true, false]);
    expect(c.$<HTMLButtonElement>(".q-save").disabled).toBe(false);
    change(c.radio("not-sure"));
    expect(c.shows()).toBe("none live");
    c.pick("B").click();
    c.$(".q-clear-choice").click();
    expect(c.shows()).toBe("none live");
  });
  test("another person's answer marks nothing", async () => {
    const c = await mount({ gets: [[answer({ mine: false })]] });
    await settle();
    expect(c.shows()).toBe("none live");
  });
  test("a link in a box is a link, not a pick", async () => {
    const c = await mount({ gets: [[]] });
    await settle();
    c.box("B").querySelector<HTMLElement>("a")!.click();
    expect(c.shows()).toBe("none live");
  });
  test("focus stays on the box through a pick and a reload that repaints the card", async () => {
    const c = await mount({ gets: [[], [answer({ mine: false })]] });
    await settle();
    c.pick("B").focus();
    c.pick("B").click();
    await c.handle!.refresh();
    expect(document.activeElement).toBe(c.pick("B"));
    expect(c.shows()).toBe("B Your choice live");
    expect(c.radio("B").checked).toBe(true);
  });
});

describe("open, and the viewer has answered: the saved answer, and the form under Edit", () => {
  test("saved, Edit, a pick, Cancel", async () => {
    const c = await mount({ gets: [[answer()]] });
    await settle();
    expect(c.shows()).toBe("A Your answer");
    c.box("B").click();
    c.pick("B").click();
    expect(c.shows()).toBe("A Your answer");
    c.$(".q-edit").click();
    expect(c.shows()).toBe("A Your choice live");
    c.pick("B").click();
    expect(c.shows()).toBe("B Your choice live");
    c.$(".q-cancel").click();
    expect(c.shows()).toBe("A Your answer");
  });
  test("the newest of two answers; not sure, a choice the card lost and a redacted one mark nothing", async () => {
    for (const [answers, want] of [
      [[answer({ createdAt: 5 }), answer({ answerId: "a2", choice: "B", createdAt: 9 })], "B Your answer"],
      [[answer({ createdAt: 5 }), answer({ answerId: "a2", choice: null, redacted: true, createdAt: 9 })], "A Your answer"],
      [[answer({ choice: "not-sure" })], "none"],
      [[answer({ choice: "Z" })], "none"],
      [[answer({ choice: null, redacted: true })], "none"],
    ] as const) {
      const c = await mount({ gets: [[...answers]] });
      await settle();
      expect(c.shows()).toBe(want);
    }
  });
  test("a save: off while it is out, then the saved answer; a refused one is the form again", async () => {
    let release!: (r: Response) => void;
    const c = await mount({ gets: [[]], post: () => new Promise<Response>((r) => (release = r)) });
    await settle();
    c.pick("A").click();
    c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(c.shows()).toBe("A Your choice");
    c.pick("B").click();
    expect(c.shows()).toBe("A Your choice");
    release(new Response("{}", { status: 500 }));
    await settle();
    expect(c.shows()).toBe("A Your choice live");
    c.stub.gets = [[answer()]];
    c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    release(Response.json({ answer: answer() }));
    await settle();
    expect(c.shows()).toBe("A Your answer");
  });

  const refusals: [string, object, number, AnswerWire[] | number, string][] = [
    ["a version conflict keeps the draft", { code: "version_conflict", error: "x", currentVersion: 2 }, 409, [answer({ version: 2 })], "B Your choice live"],
    ["a version conflict whose reload fails keeps it too", { code: "version_conflict", error: "x", currentVersion: 2 }, 409, 500, "B Your choice live"],
    ["the answer was redacted", { code: "answer_redacted", error: "x" }, 409, 500, "none"],
    ["the question was closed", { code: "question_closed", error: "x" }, 409, 500, "A Your answer"],
    ["the question was changed", { code: "question_changed", error: "x" }, 409, 500, "B Your choice live"],
    ["the answer is gone: the draft is carried", { code: "unknown_answer", error: "x" }, 404, [], "B Your choice live"],
  ];
  for (const [name, body, status, reload, want] of refusals) {
    test(name, async () => {
      const c = await mount({ gets: [[answer()], reload], post: () => Response.json(body, { status }) });
      await settle();
      c.$(".q-edit").click();
      c.pick("B").click();
      c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
      expect(c.shows()).toBe(want);
      // The marked box and the form never differ.
      const checked = c.$<HTMLInputElement>("form.q-composer input:checked")?.value;
      if (want.includes("choice")) expect(checked).toBe(want[0]!);
    });
  }
  test("a carried draft beside another answer of the viewer's: the form", async () => {
    const other = answer({ answerId: "a2", createdAt: 2 });
    const c = await mount({ gets: [[answer(), other], [other]], post: () => Response.json({ code: "unknown_answer", error: "x" }, { status: 404 }) });
    await settle();
    c.$(".q-edit").click();
    c.pick("B").click();
    c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(c.shows()).toBe("B Your choice live");
    c.$(".q-cancel").click();
    expect(c.shows()).toBe("A Your answer");
  });
  test("already answered in another tab: the draft becomes an edit", async () => {
    const c = await mount({ gets: [[], [answer()]], post: () => Response.json({ code: "already_answered", error: "x", answerId: "a1", currentVersion: 1 }, { status: 409 }) });
    await settle();
    c.pick("B").click();
    c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(c.shows()).toBe("B Your choice live");
  });
  test("an admin's redact takes the mark away", async () => {
    const c = await mount({ gets: [[answer()], [answer({ choice: null, redacted: true })]], post: () => Response.json({}) }, { canExport: true });
    await settle();
    c.$(".q-redact").click();
    expect(c.shows()).toBe("A Your answer");
    c.$(".q-redact-yes").click();
    await settle();
    expect(c.shows()).toBe("none");
  });
});

describe("answers loading or not loaded: nothing, and a click does nothing", () => {
  test("before the first load, and after it failed or was refused", async () => {
    for (const first of [500, "off"] as const) {
      const c = await mount({ gets: [first, [answer()]] });
      expect(c.shows()).toBe("none");
      c.pick("A").click();
      expect(c.shows()).toBe("none");
      await settle();
      c.pick("A").click();
      expect(c.shows()).toBe("none");
      await c.handle!.refresh();
      expect(c.shows()).toBe("A Your answer");
    }
  });
});

describe("decided, or a wiki that takes no answers", () => {
  test("a closed card shows the viewer's answer, and nothing for one they did not give", async () => {
    const mine = await mount({ gets: [[answer()]] }, { closed: true });
    await settle();
    expect(mine.shows()).toBe("A Your answer");
    mine.pick("B").click();
    expect(mine.shows()).toBe("A Your answer");
    const none = await mount({ gets: [[answer({ mine: false })]] }, { closed: true });
    await settle();
    expect(none.shows()).toBe("none");
  });
  test("a wiki that takes none: the boxes, no fetch, no clicks", async () => {
    const c = await mount({ gets: [[answer()]] }, { answerable: false });
    await settle();
    c.pick("A").click();
    expect(c.shows()).toBe("none");
    expect(c.calls).toEqual([]);
  });
});
