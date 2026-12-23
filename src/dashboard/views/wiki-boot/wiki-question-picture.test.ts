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

type Loaded = AnswerWire[] | number | "off";
/** The route's answers to a POST: a saved version, and the refusal that names
 *  the viewer's live answer (`wiki-answers.ts`). */
const savedAs = (over: Partial<AnswerWire> = {}) => {
  const { answerId, questionId, version, authorName, choice, body, createdAt, exported, redacted } = answer(over);
  return { answerId, questionId, version, authorName, choice, body, createdAt, exported, redacted, mine: true };
};
const alreadyAnswered = () => Response.json({ code: "already_answered", error: "x", answerId: "a1", version: 1 }, { status: 409 });

interface Stub {
  /** The next answer lists, the last one kept; a status fails the load, a
   *  promise holds it. */
  gets: (Loaded | Promise<Loaded>)[];
  /** What the next POST answers; a promise holds the save in flight. */
  post?: () => Response | Promise<Response>;
}
const settle = async () => {
  for (let k = 0; k < 8; k++) await new Promise((r) => setTimeout(r, 0));
};

async function mount(stub: Stub, opts: { closed?: boolean; answerable?: boolean; canExport?: boolean; extra?: string } = {}) {
  const md = page(opts.closed) + (opts.extra ?? "");
  const answerable = opts.answerable ?? true;
  const html = renderWikiHtml(md, () => undefined, { wiki: "fixture", question: questionRenderOptionsFor(md, null, answerable, null), views: true });
  document.body.innerHTML = `<div id="wrap"><div class="wiki-article">${html}</div></div>`;
  const root = document.getElementById("wrap")!;
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
    if (init?.method === "POST") return stub.post!();
    const next = await (stub.gets.length > 1 ? stub.gets.shift()! : stub.gets[0]!);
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

const submit = (c: { $: (sel: string) => HTMLElement }) => c.$("form.q-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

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
  test("a press that dragged a selection in the box is no pick; a plain click is, whatever is selected", async () => {
    const c = await mount({ gets: [[]] });
    await settle();
    const val = (letter: string) => c.box(letter).querySelector<HTMLElement>(".qt-val")!;
    const press = (el: HTMLElement, from: number, to: number, down = 10) => {
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: from, clientY: down, detail: 1 }));
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: to, clientY: 10, detail: 1 }));
    };
    const select = (el: HTMLElement) => document.getSelection()!.selectAllChildren(el);
    select(val("A"));
    press(val("A"), 10, 60);
    press(val("A"), 10, 10, 40);
    expect(c.shows()).toBe("none live");
    // The words are still selected when the next click arrives.
    press(val("A"), 60, 60);
    expect(c.shows()).toBe("A Your choice live");
    // A hand that shakes a little is still a click.
    select(val("B"));
    press(val("B"), 30, 32);
    expect(c.shows()).toBe("B Your choice live");
    // A click with no press behind it (a script, a screen reader) is no drag.
    select(val("A"));
    press(val("A"), 10, 60);
    val("A").click();
    expect(c.shows()).toBe("A Your choice live");
    // Moved, but nothing in this box is selected.
    press(val("B"), 10, 60);
    expect(c.shows()).toBe("B Your choice live");
    document.getSelection()!.collapse(val("A"), 0);
    press(val("A"), 10, 60);
    expect(c.shows()).toBe("A Your choice live");
    // The box's own button always picks.
    select(val("B"));
    press(c.pick("B"), 10, 60);
    expect(c.shows()).toBe("B Your choice live");
    document.getSelection()!.removeAllRanges();
  });
  test("a click on an explained term, or on its explanation, picks nothing", async () => {
    const c = await mount({ gets: [[]] }, { extra: "\n<Glossary>\n\n- **Red:** a warm colour\n\n</Glossary>\n" });
    await settle();
    // The first «red» is in the state before; the same mark in an answer's box:
    c.box("A").querySelector(".qt-val")!.append(c.$(".qt-box .gl-mark"));
    c.box("A").querySelector<HTMLElement>(".gl-term")!.click();
    c.box("A").querySelector<HTMLElement>(".gl-tip")!.click();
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
    submit(c);
    // The saved answer shows from the POST's own response, the reload still out.
    let load!: (l: Loaded) => void;
    c.stub.gets = [new Promise<Loaded>((r) => (load = r))];
    release(Response.json(savedAs(), { status: 201 }));
    await settle();
    expect(c.shows()).toBe("A Your answer");
    c.pick("B").click();
    expect(c.shows()).toBe("A Your answer");
    load([answer()]);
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
  test("already answered in another tab: nothing moves until the reload, then the draft is an edit", async () => {
    let load!: (l: Loaded) => void;
    const theirs = answer({ answerId: "a9", mine: false });
    const c = await mount({ gets: [[theirs], new Promise<Loaded>((r) => (load = r))], post: alreadyAnswered }, { canExport: true });
    await settle();
    c.pick("B").click();
    submit(c);
    await settle();
    // The reload is out: the card says «Saving …», and so does the picture.
    const same = () => {
      expect(c.shows()).toBe("B Your choice");
      expect([c.radio("B").checked, c.radio("A").checked, c.radio("A").disabled]).toEqual([true, false, true]);
      const save = c.$<HTMLButtonElement>(".q-save");
      expect([save.disabled, save.textContent]).toEqual([true, "Saving …"]);
      expect(c.calls.filter((x) => x.startsWith("POST"))).toHaveLength(1);
    };
    same();
    c.pick("A").click();
    c.box("A").querySelector<HTMLElement>(".qt-val")!.click();
    same();
    // A keyboard submit, and typing that asks for a new Save state.
    c.$("textarea.q-text").dispatchEvent(new Event("input", { bubbles: true }));
    submit(c);
    await settle();
    same();
    // Something else repaints the card: an admin opens Redact on another answer.
    c.$(".q-redact").click();
    same();
    load([theirs, answer()]);
    await settle();
    expect(c.shows()).toBe("B Your choice live");
    expect(c.$("form.q-composer").getAttribute("data-answer-id")).toBe("a1");
    expect(c.$<HTMLButtonElement>(".q-save").disabled).toBe(false);
    c.pick("A").click();
    expect(c.shows()).toBe("A Your choice live");
  });
  test("already answered, and the reload fails: the draft is the form again", async () => {
    for (const failed of [500, "off"] as const) {
      const c = await mount({ gets: [[], failed], post: alreadyAnswered });
      await settle();
      c.pick("B").click();
      submit(c);
      await settle();
      expect(c.shows()).toBe("B Your choice live");
      expect(c.$("form.q-composer").getAttribute("data-answer-id")).toBeNull();
      expect(c.$<HTMLButtonElement>(".q-save").disabled).toBe(false);
      expect(c.$(".q-retry")).not.toBeNull();
    }
  });
  test("already answered, and a newer load takes the reload's place: its result ends the wait", async () => {
    for (const [last, id] of [[500, null], [[answer()], "a1"]] as const) {
      let load!: (l: Loaded) => void;
      let newer!: (l: Loaded) => void;
      const c = await mount({ gets: [[], new Promise<Loaded>((r) => (load = r)), new Promise<Loaded>((r) => (newer = r))], post: alreadyAnswered });
      await settle();
      c.pick("B").click();
      submit(c);
      await settle();
      void c.handle!.refresh();
      load([answer()]);
      await settle();
      expect(c.shows()).toBe("B Your choice");
      newer(last as Loaded);
      await settle();
      expect(c.shows()).toBe("B Your choice live");
      expect(c.$("form.q-composer").getAttribute("data-answer-id")).toBe(id);
    }
  });
  test("already answered, and that answer is on screen: an edit at once, whatever the reload does", async () => {
    const other = answer({ answerId: "a2", createdAt: 2 });
    let post = 0;
    const refuse = () => (post++ ? Response.json({ code: "already_answered", error: "x", answerId: "a2", version: 1 }, { status: 409 }) : Response.json({ code: "unknown_answer", error: "x" }, { status: 404 }));
    const c = await mount({ gets: [[answer(), other], [other], 500], post: refuse });
    await settle();
    c.$(".q-edit").click();
    c.pick("B").click();
    submit(c);
    await settle();
    submit(c);
    await settle();
    expect(post).toBe(2);
    expect(c.shows()).toBe("B Your choice live");
    expect(c.$("form.q-composer").getAttribute("data-answer-id")).toBe("a2");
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
