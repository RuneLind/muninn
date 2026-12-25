/**
 * Which box a question card's picture marks, and when a click on one counts,
 * through every change the answer card's client makes to its form or answers
 * (`answerPicture` in `wiki-answer-cards.ts`), and the same for the rows of
 * «Choose a package». The card is the page route's own
 * render; the answer route is a stub each test scripts.
 *
 * Own process: it installs happy-dom's globals.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { questionRenderOptionsFor, renderWikiHtml } from "../../../wiki/render.ts";
import { QUESTION_ANSWER_MAX } from "../../../format/question.ts";
import { PACKAGE_ATTR } from "../../../format/question-table-view.ts";
import type { AnswerWire } from "../components/wiki-answer-card-model.ts";
import { questionLabels } from "../../../format/question-labels.ts";
import { enhanceAnswerCards } from "../components/wiki-answer-cards.ts";
import { PACKAGE_DATA_ATTR, wireVisits } from "../components/wiki-package-picture.ts";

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
const alreadyAnswered = (answerId: unknown = "a1", version = 1) =>
  Response.json({ code: "already_answered", error: "x", answerId, version }, { status: 409 });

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

async function mount(stub: Stub, opts: { closed?: boolean; answerable?: boolean; canExport?: boolean; extra?: string; md?: string; language?: "no" } = {}) {
  const md = opts.md ?? page(opts.closed) + (opts.extra ?? "");
  const answerable = opts.answerable ?? true;
  const html = renderWikiHtml(md, () => undefined, { wiki: "fixture", question: questionRenderOptionsFor(md, opts.language ? ({ language: opts.language } as never) : null, answerable, null), views: true });
  document.body.innerHTML = `<div id="wrap"><div class="wiki-article">${html}</div></div>`;
  const root = document.getElementById("wrap")!;
  const calls: string[] = [];
  const posts: Record<string, unknown>[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return stub.post!();
    }
    const next = await (stub.gets.length > 1 ? stub.gets.shift()! : stub.gets[0]!);
    if (typeof next === "number") return new Response("no", { status: next });
    return Response.json(next === "off" ? { answerable: false } : { answerable: true, answers: next });
  }) as unknown as typeof fetch;
  const handle = enhanceAnswerCards(root, answerable ? ({ answerable: true, canExport: opts.canExport } as never) : undefined, { wiki: "fixture", relPath: REL, fetchFn });
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const box = (letter: string) => $(`.qt-answer[data-qt-choice="${letter}"]`);
  return {
    $, box, calls, posts, handle, stub,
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
    // Nor is one after a press that ended without a click in the card.
    const ended: string[] = [];
    // Only a mouseup in the card can have a click still to come: it takes a moment.
    for (const [end, on] of [["mouseup", document.body], ["dragend", val("A")], ["contextmenu", val("A")], ["mouseup", c.$(".q-text")]] as const) {
      c.pick("B").click();
      val("A").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
      on.dispatchEvent(new MouseEvent(end, { bubbles: true, clientX: 300, clientY: 10 }));
      if (on === c.$(".q-text")) await settle();
      val("A").click();
      ended.push(`${end}: ${c.shows()}`);
    }
    expect(ended).toEqual(["mouseup", "dragend", "contextmenu", "mouseup"].map((end) => `${end}: A Your choice live`));
    // The press's own click comes after its mouseup, and still knows the press.
    c.pick("B").click();
    val("A").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    val("A").dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 60, clientY: 10, detail: 1 }));
    val("A").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 60, clientY: 10, detail: 1 }));
    expect(c.shows()).toBe("B Your choice live");
    // A press right after another one ended is not forgotten with it.
    val("A").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    val("A").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    val("A").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    await settle();
    val("A").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 60, clientY: 10, detail: 1 }));
    expect(c.shows()).toBe("B Your choice live");
    val("A").click();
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
  test("a press leaves nothing listening on the page once it has ended", async () => {
    const c = await mount({ gets: [[]] });
    await settle();
    const added = spyOn(document, "addEventListener");
    const removed = spyOn(document, "removeEventListener");
    c.box("A").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(added.mock.calls.length).toBeGreaterThan(0);
    // An earlier test's unfinished press may be ended here too.
    expect(removed.mock.calls).toEqual(expect.arrayContaining(added.mock.calls));
    added.mockRestore();
    removed.mockRestore();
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
    const c = await mount({ gets: [[theirs], new Promise<Loaded>((r) => (load = r))], post: () => alreadyAnswered() }, { canExport: true });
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
      const c = await mount({ gets: [[], failed], post: () => alreadyAnswered() });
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
      const c = await mount({ gets: [[], new Promise<Loaded>((r) => (load = r)), new Promise<Loaded>((r) => (newer = r))], post: () => alreadyAnswered() });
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

  describe("already answered: the draft waits for the answer it is about to replace, and is never lost", () => {
    type Card = Awaited<ReturnType<typeof mount>>;
    const L = questionLabels("en").composer;
    const TEXT = "blue, by the gate";
    const mine2 = (version: number, over: Partial<AnswerWire> = {}) => answer({ answerId: "a2", version, versionCount: version, body: `text ${version}`, createdAt: 2, ...over });
    const type = (c: Card) => {
      const t = c.$<HTMLTextAreaElement>("textarea.q-text");
      t.value = TEXT;
      t.dispatchEvent(new Event("input", { bubbles: true }));
    };
    /** Box and radio B, the typed words, the form (`edit a2`, `new`), Save, the line under the card. */
    const view = (c: Card) => {
      const form = c.$("form.q-composer");
      if (!form) return `no form, ${c.shows()}`;
      expect(c.$<HTMLTextAreaElement>("textarea.q-text").value).toBe(TEXT);
      expect(c.radio("B").checked).toBe(true);
      const id = form.getAttribute("data-answer-id");
      const save = c.$<HTMLButtonElement>(".q-save");
      expect(c.shows()).toBe(save.disabled ? "B Your choice" : "B Your choice live");
      // Edit would put the saved text over the draft.
      expect(c.$(".q-edit") === null).toBe(true);
      return `${id ? `edit ${id}` : "new"}, ${save.textContent}`;
    };
    const line = (c: Card) => [c.$(".q-msg")?.firstChild?.textContent?.trim() ?? null, c.$(".q-retry") !== null];
    const ADOPTED = [L.alreadyAnswered, false];
    const FAILED = [`${L.alreadyAnswered} ${L.loadFailed}`, true];
    const base = (c: Card) => {
      const p = c.posts.at(-1)!;
      expect([p.choice, p.body]).toEqual(["B", TEXT]);
      return p.answerId === undefined ? "new" : `${p.answerId} v${p.baseVersion}`;
    };
    /** Press Save and say what the POST was based on. */
    const saveBase = async (c: Card) => {
      const n = c.posts.length;
      submit(c);
      await settle();
      expect(c.posts).toHaveLength(n + 1);
      return base(c);
    };
    const fresh = async (...gets: Stub["gets"]) => {
      const c = await mount({ gets: [[], ...gets], post: () => alreadyAnswered("a2", 2) });
      await settle();
      c.pick("B").click();
      type(c);
      expect(await saveBase(c)).toBe("new");
      return c;
    };
    /** A draft carried from the gone a1, on a card that lists the viewer's a2 v1. */
    const beside = async (...gets: Stub["gets"]) => {
      const c = await mount({ gets: [[answer(), mine2(1)], [mine2(1)], ...gets], post: () => Response.json({ code: "unknown_answer", error: "x" }, { status: 404 }) });
      await settle();
      c.$(".q-edit").click();
      c.pick("B").click();
      type(c);
      expect(await saveBase(c)).toBe("a1 v1");
      expect(view(c)).toBe("new, Save answer");
      c.stub.post = () => alreadyAnswered("a2", 2);
      expect(await saveBase(c)).toBe("new");
      return c;
    };
    const held = () => {
      let load!: (l: Loaded) => void;
      return { list: new Promise<Loaded>((r) => (load = r)), load: async (l: Loaded) => (load(l), await settle()) };
    };

    test("listed at an older version: off until the reload, then an edit of what it lists", async () => {
      for (const [listed, want] of [[2, "a2 v2"], [3, "a2 v3"]] as const) {
        const h = held();
        const c = await beside(h.list);
        expect(view(c)).toBe("new, Saving …");
        submit(c);
        c.pick("A").click();
        await settle();
        expect([view(c), c.posts.length]).toEqual(["new, Saving …", 2]);
        await h.load([mine2(listed)]);
        expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
        expect(await saveBase(c)).toBe(want);
      }
    });
    test("listed at an older version, and the reload fails: a new answer's form until a load lists the newer one", async () => {
      const c = await beside(500, [mine2(2)]);
      expect([view(c), line(c)]).toEqual(["new, Save answer", FAILED]);
      c.$(".q-retry").click();
      await settle();
      expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
      expect(await saveBase(c)).toBe("a2 v2");
    });
    test("listed at the version named, or a newer one: an edit of what is on screen at once", async () => {
      for (const listed of [2, 3]) {
        const h = held();
        const c = await fresh([], h.list);
        // The list arrives while the next save is out.
        let release!: (r: Response) => void;
        c.stub.post = () => new Promise<Response>((r) => (release = r));
        c.stub.gets = [[mine2(listed)], h.list];
        submit(c);
        await c.handle!.refresh();
        release(alreadyAnswered("a2", 2));
        await settle();
        expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
        c.stub.post = () => new Response("{}", { status: 500 });
        expect(await saveBase(c)).toBe(`a2 v${listed}`);
      }
    });
    test("listed older while the save was out: the form stays, off, and no Edit is offered", async () => {
      const h = held();
      let release!: (r: Response) => void;
      const c = await mount({ gets: [[], [mine2(1)], h.list], post: () => new Promise<Response>((r) => (release = r)) });
      await settle();
      c.pick("B").click();
      type(c);
      submit(c);
      await c.handle!.refresh();
      release(alreadyAnswered("a2", 2));
      await settle();
      expect(view(c)).toBe("new, Saving …");
      await h.load(500);
      expect([view(c), line(c)]).toEqual(["new, Save answer", FAILED]);
      c.stub.gets = [[mine2(2)]];
      await c.handle!.refresh();
      expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
    });

    test("the reload fails or is refused, the Retry too; the load that brings the answer makes the draft its edit", async () => {
      for (const failed of [500, "off"] as const) {
        for (const by of ["retry", "refresh"] as const) {
          const c = await fresh(failed, failed, [mine2(2)]);
          expect([view(c), line(c)]).toEqual(["new, Save answer", FAILED]);
          c.$(".q-retry").click();
          await settle();
          expect([view(c), line(c)]).toEqual(["new, Save answer", FAILED]);
          if (by === "retry") c.$(".q-retry").click();
          else void c.handle!.refresh();
          await settle();
          expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
          expect(await saveBase(c)).toBe("a2 v2");
        }
      }
    });
    test("saved again before that load: refused again, it waits again; stored, nothing is owed any more", async () => {
      const h = held();
      const c = await fresh(500, h.list);
      expect(await saveBase(c)).toBe("new");
      expect(view(c)).toBe("new, Saving …");
      await h.load(500);
      expect([view(c), line(c)]).toEqual(["new, Save answer", FAILED]);
      // The other answer went meanwhile, so this one is stored.
      const stored = { answerId: "a3", choice: "B", body: TEXT };
      c.stub.post = () => Response.json(savedAs(stored), { status: 201 });
      c.stub.gets = [[answer(stored)]];
      expect(await saveBase(c)).toBe("new");
      await c.handle!.refresh();
      expect(c.$("form.q-composer") === null).toBe(true);
      expect([c.shows(), line(c)]).toEqual(["B Your answer", [null, false]]);
    });
    test("the answer arrives while the next save is out: kept when that save fails, no line left when it is stored", async () => {
      for (const stored of [false, true]) {
        const c = await fresh(500, [mine2(2)]);
        let release!: (r: Response) => void;
        c.stub.post = () => new Promise<Response>((r) => (release = r));
        submit(c);
        await c.handle!.refresh();
        release(stored ? Response.json(savedAs({ answerId: "a3", choice: "B", body: TEXT }), { status: 201 }) : new Response("{}", { status: 500 }));
        await settle();
        if (stored) expect([c.$("form.q-composer") === null, line(c)]).toEqual([true, [null, false]]);
        else {
          expect(view(c)).toBe("edit a2, Save change");
          expect(await saveBase(c)).toBe("a2 v2");
        }
      }
    });
    test("the answer arrives while the next save is out, and that save names a newer version: it waits for that one", async () => {
      const h = held();
      const c = await fresh(500, [mine2(2)], h.list);
      let release!: (r: Response) => void;
      c.stub.post = () => new Promise<Response>((r) => (release = r));
      submit(c);
      await c.handle!.refresh();
      release(alreadyAnswered("a2", 3));
      await settle();
      expect(view(c)).toBe("new, Saving …");
      await h.load([mine2(3)]);
      expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
      c.stub.post = () => new Response("{}", { status: 500 });
      expect(await saveBase(c)).toBe("a2 v3");
    });
    test("a load that fails after the form came back leaves the card's line alone", async () => {
      const c = await fresh(500);
      c.stub.post = () => Response.json({ code: "store_failed", error: "answer not saved" }, { status: 500 });
      expect(await saveBase(c)).toBe("new");
      const before = line(c);
      expect(before).toEqual([expect.stringContaining("answer not saved"), false]);
      await c.handle!.refresh();
      expect(line(c)).toEqual(before);
    });
    test("Cancel drops the draft: a later load makes no edit", async () => {
      const c = await beside(500, [mine2(2)]);
      c.$(".q-cancel").click();
      await c.handle!.refresh();
      expect(c.$("form.q-composer") === null).toBe(true);
      expect(c.shows()).toBe("A Your answer");
    });
    test("the answer is gone or redacted when the load comes: the draft is a new answer's", async () => {
      for (const list of [[], [mine2(2, { redacted: true, choice: null, body: "" })]]) {
        for (const gets of [[list], [500, list]] as Loaded[][]) {
          const c = await fresh(...gets);
          if (gets.length > 1) {
            c.$(".q-retry").click();
            await settle();
          }
          expect([view(c), line(c)]).toEqual(["new, Save answer", [L.editGone, false]]);
          expect(await saveBase(c)).toBe("new");
        }
      }
    });
    test("an older load that fails or is refused late ends no wait: the newest one does", async () => {
      for (const late of [500, "off"] as const) {
        const first = held();
        const newer = held();
        const c = await fresh(first.list, newer.list);
        void c.handle!.refresh();
        await first.load(late);
        expect([view(c), line(c)]).toEqual(["new, Saving …", [null, false]]);
        await newer.load([mine2(2)]);
        expect([view(c), line(c)]).toEqual(["edit a2, Save change", ADOPTED]);
      }
    });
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

// ── «Choose a package» ──────────────────────────────────────────────────────

const shed = (id = "O1", tail = "**Recommendation: B.** why", closed = false) => `<Question id="${id}" choices="A|B|C">

**What do we buy for the shed?**

| Part | Price | Faults | A | B | C |
|---|---|---|---|---|---|
| [Spade](https://example.com) | $20–30 | 2 | ✓ | ✓ | |
| Wheelbarrow | $60–90 | 5 | | ✓ | |
| Small tractor | $400 | 9 | | | |
| **Everything** | $480–520 | 16 | | | |

- **A — Only the spade:** why
- **B — Spade and barrow:** why
- **C — Nothing:** why

${tail}

</Question>
${closed ? `\n<DecisionLog>\n\n- **D1** — Done.\n- **${id}** — Buy? Closed 2026-10-08 (D1).\n\n</DecisionLog>\n` : ""}`;
const START = "110 none «The recommended rows are ticked» $80–120";

/** A card with a package. `shows()` is ticks, marked answer, the box's words, the
 *  sum and if a click counts, after checking that the form says the same. */
async function shop(stub: Stub, opts: Parameters<typeof mount>[1] & { tail?: string } = {}) {
  const c = await mount(stub, { md: shed("O1", opts.tail, opts.closed), ...opts });
  const text = () => c.$<HTMLTextAreaElement>("textarea.q-text");
  const row = (i: number) => c.$(`[data-qp-row="${i}"]`);
  const shows = () => {
    const ticks = [0, 1, 2].map((i) => row(i).querySelector(".qp-tick")!);
    ticks.forEach((t, i) => expect(row(i).classList.contains("qp-on")).toBe(t.getAttribute("aria-pressed") === "true"));
    const marked = ["A", "B", "C"].filter((l) => c.pick(l).getAttribute("aria-pressed") === "true");
    const live = c.$(".qt").classList.contains("qt-live");
    for (const t of [...ticks, c.pick("A")]) expect([t.getAttribute("aria-disabled"), t.getAttribute("tabindex")]).toEqual(live ? [null, null] : ["true", "-1"]);
    expect(c.$(".qt-hint").hidden).toBe(!live);
    const said = c.$(".qp-said")?.textContent ?? "";
    const form = c.$("form.q-composer");
    if (live) {
      const letter = form.querySelector<HTMLInputElement>("input:checked")?.value ?? null;
      const line = /^My own mix: /.test(text().value);
      expect(marked[0] ?? null).toBe(letter === "not-sure" ? null : letter);
      if (said.startsWith("Your own mix")) expect([letter, line]).toEqual([null, true]);
      expect(c.$<HTMLButtonElement>(".q-clear-choice").hidden).toBe(letter === null && !said.startsWith("Your own mix"));
    }
    return `${ticks.map((t) => Number(t.getAttribute("aria-pressed") === "true")).join("")} ${marked.join("") || "none"} «${said}» ${c.$(".qp-amount").textContent}${live ? " live" : ""}`;
  };
  const type = (value: string) => {
    text().value = value;
    text().dispatchEvent(new Event("input", { bubbles: true }));
  };
  await settle();
  return { ...c, text, row, shows, type, tick: (i: number) => row(i).querySelector<HTMLButtonElement>(".qp-tick")!.click(), save: () => c.$<HTMLButtonElement>(".q-save") };
}

describe("a package, open and not answered", () => {
  test("opening it leaves the form empty and save off, whatever is recommended", async () => {
    expect(PACKAGE_DATA_ATTR).toBe(PACKAGE_ATTR);
    for (const [tail, want] of [["**Recommendation: B.** why", START], ["**Recommendation: C.** why", "000 none «» $0"], ["No advice.", "000 none «» $0"]] as const) {
      const c = await shop({ gets: [[]] }, { tail });
      expect(c.shows()).toBe(`${want} live`);
      expect([c.text().value, c.$("form input:checked") === null, c.save().disabled]).toEqual(["", true, true]);
    }
  });
  test("rows, answers, the form and Clear choice lead to the same picture", async () => {
    const c = await shop({ gets: [[]] });
    c.tick(2);
    expect(c.shows()).toBe("111 none «Your own mix: 3 of 3» $480–520 live");
    expect([c.text().value, c.save().disabled]).toEqual(["My own mix: Spade · Wheelbarrow · Small tractor\n", false]);
    c.row(1).querySelector<HTMLElement>(".qp-price")!.click();
    expect(c.text().value).toBe("My own mix: Spade · Small tractor\n");
    c.tick(2);
    expect(c.shows()).toBe("100 A «Your answer: A» $20–30 live");
    expect(c.text().value).toBe("");
    change(c.radio("B"));
    expect(c.shows()).toBe("110 B «Your answer: B» $80–120 live");
    c.tick(0);
    expect(c.shows()).toBe("010 none «Your own mix: 1 of 3» $60–90 live");
    change(c.radio("not-sure"));
    expect([c.shows(), c.text().value]).toEqual([`${START} live`, ""]);
    c.tick(0);
    c.box("C").click();
    expect([c.shows(), c.text().value]).toEqual(["000 C «Your answer: C» $0 live", ""]);
    // An own mix, then Clear choice: no letter and no line.
    c.tick(2);
    expect(c.$<HTMLButtonElement>(".q-clear-choice").hidden).toBe(false);
    c.$(".q-clear-choice").click();
    expect([c.shows(), c.text().value, c.save().disabled]).toEqual([`${START} live`, "", true]);
  });
  test("the counts and the names left out are drawn again", async () => {
    const c = await shop({ gets: [[]] });
    c.tick(0);
    expect(c.$(".qp-count").textContent).toBe("5 of 16 faults");
    expect([...c.$(".qp-out").querySelectorAll("li")].map((l) => l.textContent)).toEqual(["Spade", "Small tractor"]);
  });
  test("typed text is kept under the line, and the caret stays by its letter", async () => {
    const c = await shop({ gets: [[]] });
    c.type("because of the field");
    c.text().setSelectionRange(8, 10);
    const at = () => [c.text().selectionStart, c.text().selectionEnd].map((n) => c.text().value.slice(n, n + 2));
    expect(at()).toEqual(["of", " t"]);
    for (const [i, value] of [[2, "My own mix: Spade · Wheelbarrow · Small tractor\n"], [1, "My own mix: Spade · Small tractor\n"], [2, ""]] as const) {
      c.tick(i);
      expect([c.text().value, at()]).toEqual([`${value}because of the field`, ["of", " t"]]);
    }
    // At the very start, and inside the line: after the line, never in it.
    c.text().setSelectionRange(0, 0);
    c.tick(2);
    expect(c.text().value.slice(c.text().selectionStart)).toBe("because of the field");
    c.text().setSelectionRange(3, 5);
    c.tick(1);
    expect(c.text().value.slice(c.text().selectionStart)).toBe("because of the field");
    expect(c.text().selectionEnd).toBe(c.text().selectionStart);
  });
  test("the line typed or changed by hand moves the ticks, and picks no letter", async () => {
    const c = await shop({ gets: [[]] });
    c.pick("A").click();
    const was = "My own mix: Small tractor";
    for (let n = 1; n < was.length; n++) {
      c.type(was.slice(0, n));
      expect(c.shows()).toBe("100 A «Your answer: A» $20–30 live");
    }
    c.type(was);
    expect(c.shows()).toBe("001 none «Your own mix: 1 of 3» $400 live");
    c.type(`${was} please`);
    expect([c.shows(), c.text().value]).toEqual([`${START} live`, `${was} please`]);
    c.type(`${was}\nplease`);
    expect(c.shows()).toBe("001 none «Your own mix: 1 of 3» $400 live");
    c.$(".q-clear-choice").click();
    expect(c.text().value).toBe("please");
  });
  test("two own-mix lines: an answer, a radio, a row and Clear choice each take both away", async () => {
    const c = await shop({ gets: [[]] });
    const two = "My own mix: Small tractor\nMy own mix: Wheelbarrow\nwhy";
    const ways: [string, () => void][] = [
      ["100 A «Your answer: A» $20–30 live", () => c.box("A").click()],
      ["110 B «Your answer: B» $80–120 live", () => change(c.radio("B"))],
      ["000 C «Your answer: C» $0 live", () => c.tick(2)],
      [`${START} live`, () => c.$(".q-clear-choice").click()],
    ];
    for (const [want, act] of ways) {
      c.type(two);
      c.text().setSelectionRange(two.length - 1, two.length);
      act();
      expect([c.shows(), c.text().value, c.text().selectionStart, c.text().selectionEnd]).toEqual([want, "why", 2, 3]);
    }
  });
  const press = (el: HTMLElement, detail: number) => {
    for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
  };
  test("the second press of a double click takes back its first click, and nothing else", async () => {
    const c = await shop({ gets: [[]], post: () => new Promise<Response>(() => {}) });
    const words = c.row(2).querySelector<HTMLElement>(".qp-price")!;
    c.type("why");
    press(words, 1);
    expect(c.shows()).toBe("111 none «Your own mix: 3 of 3» $480–520 live");
    // Typed since: the text is newer than the click.
    c.type("My own mix: Spade · Wheelbarrow · Small tractor\nwhy not");
    press(words, 2);
    expect(c.text().value).toBe("My own mix: Spade · Wheelbarrow · Small tractor\nwhy not");
    // A press on another row's tick, or outside the rows, in between: that click
    // stands, and the next press is a click of its own.
    for (const between of [c.row(0).querySelector<HTMLElement>(".qp-tick")!, c.text()]) {
      c.$(".q-clear-choice").click();
      press(words, 1);
      press(between, 1);
      if (between !== c.text()) press(between, 1);
      press(words, 2);
      expect([c.text().value, c.shows()]).toEqual(["why not", "110 B «Your answer: B» $80–120 live"]);
    }
    // Another answer picked since, by keyboard.
    c.$(".q-clear-choice").click();
    press(c.row(1).querySelector<HTMLElement>(".qp-price")!, 1);
    expect(c.shows()).toBe("100 A «Your answer: A» $20–30 live");
    change(c.radio("C"));
    press(c.row(1).querySelector<HTMLElement>(".qp-price")!, 2);
    expect(c.shows()).toBe("000 C «Your answer: C» $0 live");
    // One of the two on the tick button: that press counts, and takes nothing back.
    const tick = c.row(2).querySelector<HTMLElement>(".qp-tick")!;
    press(words, 1);
    press(tick, 2);
    expect(c.shows()).toBe("000 C «Your answer: C» $0 live");
    press(c.row(0).querySelector<HTMLElement>(".qp-price")!, 1);
    press(tick, 2);
    expect(c.shows()).toBe("101 none «Your own mix: 2 of 3» $420–430 live");
    press(tick, 1);
    press(words, 2);
    expect(c.shows()).toBe("100 A «Your answer: A» $20–30 live");
    // A save is out: the text it sends is not changed under it.
    press(words, 1);
    press(words, 1);
    submit(c);
    const sent = c.text().value;
    press(words, 2);
    expect(c.text().value).toBe(sent);
  });
  test("quick presses on two rows are a click on each; the later ones belong to the row they are on", async () => {
    const c = await shop({ gets: [[]] });
    const words = (i: number) => c.row(i).querySelector<HTMLElement>(".qp-price")!;
    const steps: [row: number, detail: number, want: string][] = [
      [0, 1, "010 none «Your own mix: 1 of 3» $60–90 live"],
      [2, 2, "011 none «Your own mix: 2 of 3» $460–490 live"],
      [2, 3, "010 none «Your own mix: 1 of 3» $60–90 live"],
      [2, 4, "010 none «Your own mix: 1 of 3» $60–90 live"],
      [0, 5, "110 B «Your answer: B» $80–120 live"],
      [0, 6, "010 none «Your own mix: 1 of 3» $60–90 live"],
    ];
    for (const [i, detail, want] of steps) {
      press(words(i), detail);
      expect(`${i} ${detail}: ${c.shows()}`).toBe(`${i} ${detail}: ${want}`);
    }
    // A click by a script or a screen reader is no press of the series.
    words(0).click();
    expect(c.shows()).toBe("110 B «Your answer: B» $80–120 live");
  });
  test("a text that a row made too long is said in the picture too, and is not lost", async () => {
    const c = await shop({ gets: [[]] });
    c.type("x".repeat(QUESTION_ANSWER_MAX));
    c.tick(2);
    expect(c.save().disabled).toBe(true);
    expect(c.$(".qt-hint").textContent).toMatch(/^Too long: remove \d+ characters/);
    c.tick(2);
    expect(c.text().value).toHaveLength(QUESTION_ANSWER_MAX);
    expect(c.$(".qt-hint").textContent).toContain("Click a row");
  });
  test("a link in a row is a link; focus stays on a tick through a click and a reload", async () => {
    const c = await shop({ gets: [[], [answer({ mine: false })]] });
    c.row(0).querySelector<HTMLElement>("a")!.click();
    expect(c.shows()).toBe(`${START} live`);
    const tick = c.row(2).querySelector<HTMLElement>(".qp-tick")!;
    tick.focus();
    tick.click();
    await c.handle!.refresh();
    expect(document.activeElement).toBe(tick);
    expect(c.shows()).toBe("111 none «Your own mix: 3 of 3» $480–520 live");
    expect(c.text().value).toBe("My own mix: Spade · Wheelbarrow · Small tractor\n");
  });
  test("the sum is written again only when it says something else", async () => {
    const c = await shop({ gets: [[]] });
    const said = c.$(".qp-said");
    c.type("a note");
    expect(c.$(".qp-said")).toBe(said);
  });
  test("an answer whose name is a link is picked in the form by its written name", async () => {
    const md = `<Question id="O1" choices="[[shed-list]]|B">\n\n**Buy?**\n\n| Part | Price | [[shed-list]] | B |\n|---|---|---|---|\n| Spade | $5 | ✓ | |\n| Rake | $6 | ✓ | ✓ |\n| **Both** | $11 | | |\n\n</Question>\n`;
    await mount({ gets: [[]] }, { md });
    await settle();
    document.querySelectorAll<HTMLElement>(".qp-tick").forEach((t) => t.click());
    expect(document.querySelector<HTMLInputElement>("form.q-composer input:checked")!.value).toBe("[[shed-list]]");
    expect(document.querySelector(".qp-said")!.textContent).toBe("Your answer: shed-list");
  });
  test("two cards on a page keep their own rows", async () => {
    const c = await shop({ gets: [[]] }, { md: `${shed("O1")}\n${shed("O2")}` });
    c.tick(2);
    const other = document.querySelector('[data-question-id="O2"]')!;
    expect(other.querySelector(".qp-said")!.textContent).toBe("The recommended rows are ticked");
    expect(other.querySelector<HTMLTextAreaElement>("textarea.q-text")!.value).toBe("");
  });
});

describe("a package, answered", () => {
  const MIX = "My own mix: Small tractor";
  const mine = (over: Partial<AnswerWire> = {}) => answer({ choice: null, body: MIX, ...over });
  /** Focus the text the way a browser may do it by keyboard: the caret at `at`. */
  const arrive = (c: { text: () => HTMLTextAreaElement }, at: number) => {
    c.text().blur();
    c.text().setSelectionRange(at, at);
    c.text().focus();
  };
  const caret = (c: { text: () => HTMLTextAreaElement }) => [c.text().value, c.text().selectionStart, c.text().selectionEnd];
  test("the saved answer; Edit is the form, with room after the line; Cancel goes back", async () => {
    const c = await shop({ gets: [[mine()]] });
    const saved = "001 none «Your own mix: 1 of 3» $400";
    expect(c.shows()).toBe(saved);
    c.tick(0);
    c.box("A").click();
    expect(c.shows()).toBe(saved);
    c.$(".q-edit").click();
    expect(c.text().value).toBe(`${MIX}\n`);
    expect(c.shows()).toBe(`${saved} live`);
    c.tick(0);
    expect(c.shows()).toBe("101 none «Your own mix: 2 of 3» $420–430 live");
    c.$(".q-cancel").click();
    expect(c.shows()).toBe(saved);
  });
  test("two saved lines open with the caret after both, on a line of its own", async () => {
    const two = `${MIX}\nMy own mix: Spade`;
    const c = await shop({ gets: [[mine({ body: two })]] });
    c.$(".q-edit").click();
    await settle();
    expect(caret(c)).toEqual([`${two}\n`, two.length + 1, two.length + 1]);
  });
  test("focus by keyboard moves a caret in or before the own-mix lines to after them, on a line of its own", async () => {
    const c = await shop({ gets: [[]] });
    c.type("why");
    c.tick(2);
    c.tick(1);
    const line = "My own mix: Spade · Small tractor\n";
    for (const at of [0, 5, line.length - 1]) {
      arrive(c, at);
      await settle();
      expect(caret(c)).toEqual([`${line}why`, line.length, line.length]);
    }
    // One in the person's own words stays.
    arrive(c, line.length + 2);
    await settle();
    expect(caret(c)).toEqual([`${line}why`, line.length + 2, line.length + 2]);
    // A key typed at once is not faster than the move.
    arrive(c, 0);
    c.text().dispatchEvent(new KeyboardEvent("keydown", { key: "Z", bubbles: true }));
    expect(c.text().selectionStart).toBe(line.length);
    // Two lines typed by hand, with nothing after them.
    c.type(`${MIX}\n${line.trim()}`);
    arrive(c, 0);
    await settle();
    const both = `${MIX}\n${line}`;
    expect(caret(c)).toEqual([both, both.length, both.length]);
    expect(c.$(".q-count").textContent).toStartWith(`${both.length} /`);
  });
  test("a caret the person put in the line stays there", async () => {
    const c = await shop({ gets: [[]] });
    c.type(`${MIX}\nwhy`);
    // By mouse.
    c.text().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    arrive(c, 5);
    await settle();
    expect(c.text().selectionStart).toBe(5);
    document.dispatchEvent(new MouseEvent("mouseup"));
    // By mouse, right after a focus that is still to be looked at.
    c.text().setSelectionRange(7, 7);
    arrive(c, 0);
    c.text().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: 1 }));
    c.text().setSelectionRange(5, 5);
    await settle();
    expect(c.text().selectionStart).toBe(5);
    document.dispatchEvent(new MouseEvent("mouseup"));
    // By a long press on a phone, which sends no mousedown. A finger that has
    // left the field since says nothing about a later focus.
    const finger = (type: string) => c.text().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" }));
    for (const [ends, at, want] of [[[], 4, 4], [["pointerup"], 7, MIX.length + 1], [["pointercancel"], 9, MIX.length + 1]] as const) {
      finger("pointerdown");
      ends.forEach(finger);
      arrive(c, at);
      await settle();
      expect([ends, c.text().selectionStart]).toEqual([ends, want]);
    }
    finger("pointerup");
    c.text().setSelectionRange(5, 5);
    // Away and back: another window, or Tab where the browser keeps the caret.
    c.text().setSelectionRange(5, 9);
    c.text().blur();
    c.text().focus();
    await settle();
    expect([c.text().selectionStart, c.text().selectionEnd]).toEqual([5, 9]);
    // A mouse button let go outside the card is no finger still down.
    c.text().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    arrive(c, 3);
    await settle();
    expect(c.text().selectionStart).toBe(MIX.length + 1);
    // Everything selected, then back with the caret at the start.
    c.text().setSelectionRange(0, c.text().value.length);
    arrive(c, 0);
    await settle();
    expect(c.text().selectionStart).toBe(MIX.length + 1);
    // Back where the browser does not keep it: that caret is not theirs.
    arrive(c, 5);
    c.text().blur();
    c.text().setSelectionRange(0, 0);
    c.text().focus();
    await settle();
    expect(c.text().selectionStart).toBe(MIX.length + 1);
    // At the end of a line with no break after it: the break comes, the caret stays.
    c.type(MIX);
    c.text().setSelectionRange(MIX.length, MIX.length);
    c.text().blur();
    c.text().focus();
    await settle();
    expect(caret(c)).toEqual([`${MIX}\n`, MIX.length, MIX.length]);
  });
  test("where the person's caret was counts only for the text it was in", async () => {
    const c = await shop({ gets: [[], [answer({ mine: false })]] });
    c.type(`${MIX}\nwhy`);
    const leaveAt0 = () => {
      c.text().focus();
      c.text().setSelectionRange(0, 0);
      c.text().blur();
    };
    // A row click writes another line; a reload draws the form again.
    for (const change of [() => c.tick(0), () => c.handle!.refresh()]) {
      leaveAt0();
      await change();
      c.text().setSelectionRange(0, 0);
      c.text().focus();
      await settle();
      expect(c.text().selectionStart).toBe(c.text().value.length - 3);
    }
  });
  test("every way the form is drawn again gives a line with nothing after it its line break; saving drops it", async () => {
    const c = await shop({ gets: [[]], post: () => new Response("{}", { status: 500 }) });
    c.type(MIX);
    submit(c);
    expect(c.posts.at(-1)).toMatchObject({ body: MIX });
    await settle();
    expect(c.text().value).toBe(`${MIX}\n`);
    // Sent right after the text got focus: the caret is looked at first.
    arrive(c, 0);
    submit(c);
    expect(c.posts.at(-1)).toMatchObject({ body: MIX });
    await settle();
    expect(caret(c)).toEqual([`${MIX}\n`, MIX.length + 1, MIX.length + 1]);
  });
  test("a render puts back the caret the person had, and sets none on a text with no own mix", async () => {
    const theirs = answer({ answerId: "a2", mine: false });
    const c = await shop({ gets: [[], [theirs]] });
    c.type(`${MIX}\nbecause of it`);
    c.text().focus();
    c.text().setSelectionRange(30, 33);
    const before = c.text();
    await c.handle!.refresh();
    expect(c.text()).not.toBe(before);
    expect([document.activeElement === c.text(), c.text().selectionStart, c.text().selectionEnd]).toEqual([true, 30, 33]);
    // In the line itself too.
    await settle();
    c.text().setSelectionRange(3, 5);
    c.stub.gets = [[]];
    await c.handle!.refresh();
    await settle();
    expect([document.activeElement === c.text(), c.text().selectionStart, c.text().selectionEnd]).toEqual([true, 3, 5]);
    const moves = spyOn(HTMLTextAreaElement.prototype, "setSelectionRange");
    for (const open of [() => shop({ gets: [[mine({ body: `why\n${MIX}` })]] }), () => mount({ gets: [[mine()]] })]) {
      const card = await open();
      await settle();
      card.$(".q-edit").click();
      expect(card.$<HTMLTextAreaElement>("textarea.q-text").value).toContain(MIX);
      card.$("textarea.q-text").blur();
      card.$("textarea.q-text").focus();
      await settle();
      change(card.$<HTMLInputElement>('form.q-composer input[value="B"]'));
    }
    expect(moves).not.toHaveBeenCalled();
    moves.mockRestore();
  });
  test("a letter saved beside a line opens with the line alone", async () => {
    const c = await shop({ gets: [[mine({ choice: "A" })]] });
    expect(c.shows()).toBe("001 none «Your own mix: 1 of 3» $400");
    c.$(".q-edit").click();
    expect(c.shows()).toBe("001 none «Your own mix: 1 of 3» $400 live");
  });
  test("a letter, not sure and a redacted answer", async () => {
    for (const [a, want] of [
      [answer(), "100 A «Your answer: A» $20–30"],
      [answer({ choice: "not-sure" }), START],
      [mine({ body: "My own mix: Rake" }), START],
      [answer({ choice: null, redacted: true }), START],
    ] as const) expect((await shop({ gets: [[a]] })).shows()).toBe(want);
  });
  test("a save: the picture is off while it is out, the line is saved as text with no letter", async () => {
    let release!: (r: Response) => void;
    const c = await shop({ gets: [[]], post: () => new Promise<Response>((r) => (release = r)) });
    c.tick(1);
    c.tick(0);
    c.tick(2);
    submit(c);
    expect(c.posts.at(-1)).toMatchObject({ choice: null, body: MIX });
    const out = "001 none «Your own mix: 1 of 3» $400";
    expect(c.shows()).toBe(out);
    c.tick(0);
    expect(c.shows()).toBe(out);
    release(new Response("{}", { status: 500 }));
    await settle();
    expect(c.shows()).toBe(`${out} live`);
    c.stub.gets = [[mine()]];
    submit(c);
    release(Response.json(savedAs({ choice: null, body: MIX }), { status: 201 }));
    await settle();
    expect(c.shows()).toBe(out);
  });
  test("a refused save keeps the mix, as an edit of the answer that is there", async () => {
    const theirs = answer({ body: "from the phone" });
    const c = await shop({ gets: [[], [theirs]], post: () => alreadyAnswered() });
    c.type("why");
    c.tick(2);
    submit(c);
    await settle();
    expect(c.$("form.q-composer").getAttribute("data-answer-id")).toBe("a1");
    expect([c.shows(), c.text().value]).toEqual(["111 none «Your own mix: 3 of 3» $480–520 live", "My own mix: Spade · Wheelbarrow · Small tractor\nwhy"]);
  });
  test("answers loading, not loaded, or taken nowhere: the page as the server drew it, and clicks do nothing", async () => {
    for (const [stub, opts] of [[{ gets: [500] }, {}], [{ gets: [new Promise<Loaded>(() => {})] }, {}], [{ gets: [[mine()]] }, { answerable: false }]] as [Stub, object][]) {
      const c = await shop(stub, opts);
      const was = c.$(".qt").outerHTML;
      c.tick(2);
      c.pick("A").click();
      expect(c.shows()).toBe(START);
      expect(c.$(".qt").outerHTML).toBe(was);
    }
  });
  test("a closed card shows your answer, and the recommended rows when you gave none", async () => {
    expect((await shop({ gets: [[mine()]] }, { closed: true })).shows()).toBe("001 none «Your own mix: 1 of 3» $400");
    const none = await shop({ gets: [[mine({ mine: false })]] }, { closed: true });
    none.tick(0);
    expect(none.shows()).toBe(START);
  });
  test("in a Norwegian wiki the line is Norwegian, and an English one is still read", async () => {
    const c = await shop({ gets: [[mine()]] }, { language: "no" });
    expect(c.$(".qp-said").textContent).toBe("Ditt eget utvalg: 1 av 3");
    c.$(".q-edit").click();
    c.tick(0);
    expect(c.text().value).toBe("Mitt eget utvalg: Spade · Small tractor\n");
  });
});

describe("a visit under the package", () => {
  const PART = "| Part | Price | Needs | A | B |\n|---|---|---|---|---|\n| Spade | $5 | | ✓ | ✓ |\n| Rake | $7 | Spade | | ✓ |\n| Hose | $9 | | | |\n| **Total** | $21 | | | |";
  const STEPS = "| Step | Who | Today | With it | Row |\n|---|---|---|---|---|\n| Digs | You | By hand | Fast | Spade |\n| Rakes | A friend | By hand | Neat | Rake |\n| Waits | You | For rain | — | |\n| Plants | You | In lumps | In rows | Spade, Rake |";
  const md = (visit: boolean) => `<Question id="O1" choices="A|B">\n\n**Which tools?**\n\n${PART}\n\n${visit ? `${STEPS}\n\n` : ""}- **A — One:** why\n- **B — Two:** why\n\n</Question>\n`;
  const row = (c: Awaited<ReturnType<typeof mount>>, i: number) => c.$(`[data-qp-row="${i}"]`);
  const tick = (c: Awaited<ReturnType<typeof mount>>, i: number) => row(c, i).querySelector<HTMLButtonElement>(".qp-tick")!;
  const filled = (c: Awaited<ReturnType<typeof mount>>) => [...c.$(".qp").querySelectorAll(".qv-step.qv-on .qv-name")].map((e) => e.textContent);
  const lit = () => [...document.querySelectorAll(".qv-lit")].map((e) => e.querySelector(".qp-name, .qv-name")!.textContent);

  test("what a card sends is the same with and without it, however the answer was made", async () => {
    type Card = Awaited<ReturnType<typeof mount>>;
    const write = (c: Card, text: string) => { const t = c.$<HTMLTextAreaElement>("textarea.q-text"); t.value = text; t.dispatchEvent(new Event("input", { bubbles: true })); };
    // The board's own ways are in wiki-inbox-picture-boot.test.ts.
    const ways: [string, (c: Card) => void, { choice: string | null; body: string }?][] = [
      ["an answer's box", (c) => c.pick("B").click()],
      ["two ticks", (c) => { tick(c, 0).click(); tick(c, 2).click(); }],
      ["one tick", (c) => tick(c, 1).click()],
      ["a box and two ticks", (c) => { c.pick("B").click(); tick(c, 0).click(); tick(c, 1).click(); }],
      ["words and a tick", (c) => { write(c, "In May."); tick(c, 2).click(); }],
      ["own words alone", (c) => write(c, "In May."), { choice: null, body: "In May." }],
      ["the recommended answer", (c) => c.pick("A").click(), { choice: "A", body: "" }],
    ];
    for (const end of ["", "**Recommendation: A.** why\n\n"]) for (const [name, way, want] of ways) {
      const sent = [];
      for (const visit of [false, true]) {
        const c = await mount({ gets: [[]], post: () => Response.json(savedAs()) }, { md: md(visit).replace("</Question>", `${end}</Question>`) });
        await settle();
        expect(!!c.$(".qv")).toBe(visit);
        way(c);
        submit(c);
        await settle();
        const { questionHash, ...rest } = c.posts[0]!;
        expect(questionHash).toBeString();
        sent.push(rest);
      }
      expect(sent[1], name).toEqual(sent[0]!);
      if (want) expect(sent[1], name).toMatchObject(want);
    }
  });

  test("the steps follow every way to change the answer, and a load that fails leaves them as drawn", async () => {
    const c = await mount({ gets: [[]] }, { md: md(true) });
    await settle();
    expect(filled(c)).toEqual([]);
    tick(c, 1).click();
    expect(filled(c)).toEqual(["Plants", "Rakes"]);
    change(c.radio("A"));
    expect(filled(c)).toEqual(["Digs", "Plants"]);
    c.$(".q-clear-choice").click();
    expect(filled(c)).toEqual([]);
    const recommended = md(true).replace("</Question>", "**Recommendation: A.** why\n\n</Question>");
    const failed = await mount({ gets: [500] }, { md: recommended });
    const was = failed.$(".qv").outerHTML;
    await settle();
    tick(failed, 1).click();
    expect(filled(failed)).toEqual(["Digs", "Plants"]);
    expect(failed.$(".qv").outerHTML).toBe(was);
  });

  test("a need is said and never ticked by itself; its button ticks it, focus goes to that row, and save was never held", async () => {
    const c = await mount({ gets: [[]] }, { md: md(true) });
    await settle();
    tick(c, 1).click();
    expect(c.$(".qp-needs").textContent).toBe("«Rake» needs «Spade», which is not ticked. Tick it too");
    expect(tick(c, 0).getAttribute("aria-pressed")).toBe("false");
    expect(c.$<HTMLButtonElement>(".q-save").disabled).toBe(false);
    c.$<HTMLButtonElement>("[data-qp-need]").click();
    expect([tick(c, 0).getAttribute("aria-pressed"), c.$(".qp-needs").textContent, document.activeElement === tick(c, 0)]).toEqual(["true", "", true]);
    expect(c.radio("B").checked).toBe(true);
  });

  test("a saved answer that lacks a need says so with no button", async () => {
    const c = await mount({ gets: [[answer({ choice: null, body: "My own mix: Rake" })]] }, { md: md(true) });
    await settle();
    expect(c.$(".qp-needs").textContent).toBe("«Rake» needs «Spade», which is not ticked.");
    expect(filled(c)).toEqual(["Plants", "Rakes"]);
  });

  test("pointing at a step lights its rows and a row its steps; focus counts when the pointer is elsewhere; the arrows move", async () => {
    wireVisits(document);
    const c = await mount({ gets: [[]] }, { md: md(true) });
    await settle();
    const step = (i: number) => c.$(`[data-qv-step="${i}"]`);
    const over = (el: Element) => el.dispatchEvent(new Event("pointerover", { bubbles: true }));
    over(step(3).firstElementChild!);
    expect(lit()).toEqual(["Spade", "Rake", "Plants"]);
    over(row(c, 1).querySelector(".qp-price")!);
    // The steps, and their places in the lists.
    expect(lit()).toEqual(["Rake", "Plants", "Rakes", "Rakes", "Plants", "Rakes", "Plants"]);
    over(step(2));
    expect(lit()).toEqual([]);
    step(0).focus();
    expect(lit()).toEqual(["Spade", "Digs"]);
    over(c.$(".q-head"));
    expect(lit()).toEqual(["Spade", "Digs"]);
    // Focus leaves the picture for nothing on the page, and then comes back.
    step(0).blur();
    expect(lit()).toEqual([]);
    step(0).focus();
    /** True when the picture took the key, so the browser does nothing with it. */
    const key = (k: string, held: KeyboardEventInit = {}) => !document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...held }));
    /** The step with focus, and the steps Tab stops at. */
    const at = () => [document.activeElement!.getAttribute("data-qv-step"), ...[...c.$(".qv-strip").querySelectorAll('[tabindex="0"]')].map((s) => s.getAttribute("data-qv-step"))];
    for (const held of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) expect([held, key("ArrowRight", { [held]: true }), at()]).toEqual([held, false, ["0", "0"]]);
    expect(key("ArrowRight")).toBe(true);
    expect(at()).toEqual(["1", "1"]);
    expect(lit()).toEqual(["Rake", "Rakes"]);
    key("End");
    key("ArrowRight");
    expect(at()).toEqual(["3", "3"]);
    key("Home");
    key("ArrowLeft");
    expect(at()).toEqual(["0", "0"]);
  });

  test("a wiki that takes no answers: the recommended rows' steps, and nothing to press", async () => {
    const c = await mount({ gets: ["off"] }, { md: md(true).replace("</Question>", "**Recommendation: A.** why\n\n</Question>"), answerable: false });
    await settle();
    expect(filled(c)).toEqual(["Digs", "Plants"]);
    tick(c, 1).click();
    expect(filled(c)).toEqual(["Digs", "Plants"]);
  });
});
