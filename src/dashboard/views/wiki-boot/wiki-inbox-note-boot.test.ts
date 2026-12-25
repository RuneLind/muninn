/**
 * The Your work card in happy-dom, from a click to the real routes and the test
 * database: the note goes with a taken recommendation, a repaint keeps the caret in
 * a note, and focus follows the reader. Pages and cards are made up. A reply that is
 * lost has its own file, `wiki-lost-reply-boot.test.ts`.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): the
 * harness installs happy-dom's globals over Bun's own for the life of the process,
 * so this runs in a `bun test` link of its own.
 */
import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { act, answerElsewhere, calls, card, cards, CHECKS, h, inbox, json, msg, note, open, pick, posts, q, REL, root, row, RUN, settle, stored, type, until, VISIT_CARD, WIKI } from "./inbox-card-harness.ts";

/** The same card in other shapes: with a sentence after its answers, with no visit, with a fault, and with no package. */
const PROSE = "\n\nA sentence of its own.\n\n**Recommendation: A.**";
const VISIT_PROSE = VISIT_CARD.replace('id="V1"', 'id="V2"').replace("\n\n**Recommendation: A.**", PROSE);
const STEPS = /\| Step \|[^]*?\n\n/;
const NEEDS_ONLY = VISIT_CARD.replace('id="V1"', 'id="V3"').replace(STEPS, "");
const FAULTY = VISIT_CARD.replace('id="V1"', 'id="V4"').replace("In one go | Wheelbarrow |", "In one go | Cart |");
const PLAIN_PROSE = VISIT_CARD.replace('id="V1"', 'id="V5"').replace(STEPS, "").replace("| Spade | |", "| | |").replace("\n\n**Recommendation: A.**", PROSE);
/** Links in every kind of cell, one of them twice, two steps of one name, and two rows that need the same one. */
const LINKED = q("V6", `**Which tools for the hedge?**

| Part | Price | See | Needs | A | B |
|---|---|---|---|---|---|
| Spade | $20 | [shop](https://example.com/shop) | | ✓ | ✓ |
| Rake | $10 | [shop](https://example.com/shop) and [a test](https://example.com/test) | Spade | | ✓ |
| Shears | $30 | | Spade | | ✓ |
| **Total** | $60 | [all](https://example.com/all) | | | |

| Step | Who | Today | With it | Row |
|---|---|---|---|---|
| Digs [how](https://example.com/how) | You | By hand | Fast | Spade |
| Waits | You | At noon | — | |
| Cuts | A friend | [Slowly](https://example.com/slow) | [Slowly](https://example.com/slow), but straight | Shears |
| Waits | A friend | In the shade | — | |

- **A — Few:** cheap
- **B — More:** faster

**Recommendation: A.** It is enough.`);
h.tail = `\n${[VISIT_CARD, VISIT_PROSE, NEEDS_ONLY, FAULTY, PLAIN_PROSE, LINKED].join("\n")}`;

describe("the note goes with the recommendation", () => {
  test("a note is typed, «Take A (the recommendation)» is pressed: the stored answer holds the note", async () => {
    await open("O1");
    type("O1", "Only until the summer.");
    expect(act("O1", "take").textContent).toBe("Take A (the recommendation)");
    act("O1", "take").click();
    await until("O1 is answered", () => row("O1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("O1")).toEqual([["A", "Only until the summer."]]);
  });

  test("a package card: Take sends the letter with the note and leaves the own-mix line out", async () => {
    await open("P1");
    type("P1", "My own mix: Spade · Small tractor\nThe tractor can wait.");
    act("P1", "take").click();
    await until("P1 is answered", () => row("P1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("P1")).toEqual([["B", "The tractor can wait."]]);
  });

  test("a package card: a typed mix unpicks the letter and is saved as text; a picked letter drops the mix", async () => {
    await open("P1");
    pick("P1", "A").click();
    expect(pick("P1", "A").getAttribute("aria-pressed")).toBe("true");
    // Wheelbarrow is a wikilink's label in the table: the row's name is what the page prints.
    type("P1", "My own mix: Wheelbarrow\n");
    expect(pick("P1", "A").getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement === note("P1")).toBe(true);
    pick("P1", "A").click();
    expect(note("P1").value).toBe("");
    type("P1", "My own mix: Wheelbarrow\n");
    act("P1", "answer").click();
    await until("P1 is answered", () => row("P1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("P1")).toEqual([[null, "My own mix: Wheelbarrow"]]);
  });

  test("a card with no such table keeps a text that starts like a mix", async () => {
    await open("O2");
    type("O2", "My own mix: Spade");
    act("O2", "take").click();
    await until("O2 is answered", () => row("O2")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("O2")).toEqual([["A", "My own mix: Spade"]]);
  });

  test("a second click on a row that is sending does nothing", async () => {
    await open("O2");
    type("O2", "Once.");
    const take = act("O2", "take");
    take.click();
    take.click();
    act("O2", "take").click();
    await until("O2 is answered", () => row("O2")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(posts("/api/wiki/answers")).toBe(1);
  });
});

describe("a repaint keeps the reader in the field", () => {
  test("focus, the selection and the scroll of a half-typed note survive the card's own refresh", async () => {
    await open("O6");
    type("O6", "One line\nand a second one");
    const old = note("O6");
    old.setSelectionRange(4, 8, "backward");
    old.scrollTop = 17;
    // What the five-minute tick ends in: the card draws itself again.
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
    expect(note("O6") === old).toBe(false);
    expect(document.activeElement === note("O6")).toBe(true);
    const t = note("O6");
    expect([t.value, t.selectionStart, t.selectionEnd, t.selectionDirection, t.scrollTop]).toEqual(["One line\nand a second one", 4, 8, "backward", 17]);
  });

  /** The card's own refresh, as the five-minute tick ends in. */
  const redraw = () => {
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
  };
  /** Before the browser dispatches a next event of the reader's. */
  const nextTask = () => Bun.sleep(1);
  const compose = (t: Element, type: string) => t.dispatchEvent(new Event(type, { bubbles: true }));

  for (const [how, end] of [
    ["ends", (t) => compose(t, "compositionend")],
    ["loses its field's focus", (t) => t.blur()],
  ] as [string, (t: HTMLTextAreaElement) => void][])
    test(`a composition (´ then e) holds every paint of the card until it ${how}`, async () => {
      await open("O6");
      type("O6", "Caf");
      const field = note("O6");
      compose(field, "compositionstart");
      field.value = "Caf´";
      compose(field, "compositionupdate");
      compose(field, "input");
      redraw();
      expect(note("O6") === field, "the card's own refresh").toBe(true);
      inbox.reloadInbox();
      await settle();
      expect(note("O6") === field, "a paint after an await").toBe(true);
      cards.mountStartCards();
      expect(note("O6") === field, "a paint that asks for no change first").toBe(true);
      field.value = "Café";
      compose(field, "input");
      end(field);
      // Not inside the event: the browser is still ending the composition.
      expect(note("O6") === field).toBe(true);
      await nextTask();
      await nextTask();
      expect(note("O6") === field).toBe(false);
      expect(note("O6").value).toBe("Café");
    });

  test("a composition holds from its first event: a draw due before any update waits", async () => {
    await open("O6");
    type("O6", "Caf");
    const field = note("O6");
    compose(field, "compositionstart");
    redraw();
    expect(note("O6") === field).toBe(true);
    compose(field, "compositionend");
    await nextTask();
    await nextTask();
    expect(note("O6") === field).toBe(false);
  });

  test("a composition whose field left the page without an end holds nothing", async () => {
    await open("O6");
    type("O6", "Caf");
    compose(note("O6"), "compositionstart");
    note("O6").remove();
    redraw();
    expect(row("O6")!.querySelector("[data-wi-note]")).not.toBeNull();
  });

  test("a composition that goes on after the window lost focus and got it back holds again", async () => {
    await open("O6");
    type("O6", "Caf");
    const field = note("O6");
    compose(field, "compositionstart");
    compose(field, "focusout");
    compose(field, "compositionupdate");
    redraw();
    expect(note("O6") === field).toBe(true);
    compose(field, "compositionend");
    await nextTask();
    await nextTask();
    expect(note("O6") === field).toBe(false);
  });

  const CONTROLS: [string, () => HTMLElement][] = [
    ["a choice's letter", () => pick("O6", "B")],
    ["Answer", () => act("O6", "answer")],
    ["a card's row", () => row("O6")!.querySelector<HTMLElement>(".wiki-wi-row")!],
    ["a lane's heading", () => card().querySelector<HTMLElement>('[data-wi-lane="default"] > summary')!],
    ["Run now, which is on no card", () => card().querySelector<HTMLElement>('[data-wi-act="tri-run"]')!],
  ];
  test("a control of the Decisions section keeps focus over a draw", async () => {
    h.onSend = (url) => (url.startsWith("/api/wiki/decision-triage/status") ? json({ wiki: WIKI, nights: [], pass: { on: true, modelOff: true }, lastRun: null, reposNotFound: [], nextDueAt: null }) : null);
    inbox.reloadInbox();
    await until("the triage line", () => !!card().querySelector('[data-wi-act="tri-run"]'));
    await open("O6");
    type("O6", "So Answer is on.");
    for (const [what, find] of CONTROLS) {
      const old = find();
      old.focus();
      expect(document.activeElement === old, what).toBe(true);
      cards.mountStartCards();
      expect(old.isConnected, what).toBe(false);
      expect(document.activeElement === find(), what).toBe(true);
    }
  });

  test("a composition in a field outside the card holds nothing", async () => {
    await open("O6");
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    compose(other, "compositionstart");
    const old = note("O6");
    redraw();
    expect(note("O6") === old).toBe(false);
    other.remove();
  });
});

describe("the reply to a sent answer moves focus only if the reader has not gone elsewhere", () => {
  /** The card is sent, `meanwhile` runs, and then the reply comes and what it asks for is drawn. */
  async function replyAfter(id: string, meanwhile: () => Promise<void> | void): Promise<void> {
    let give!: () => void;
    const held = new Promise<void>((r) => (give = r));
    h.onReply = async (_url, method, res) => (method === "POST" && (await held), res);
    await open(id);
    act(id, "take").click();
    await until("it is sending", () => act(id, "answer").textContent === "Saving…");
    try {
      await meanwhile();
    } finally {
      give();
    }
    await until("it is answered", () => row(id)?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    await settle();
  }

  test("still on the row that was sent: focus stays on that row", async () => {
    await replyAfter("O1", () => {});
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a draw of the card between the press and the reply does not count as gone elsewhere", async () => {
    await replyAfter("O1", () => {
      const old = document.activeElement!;
      cards.mountStartCards();
      expect(old.isConnected).toBe(false);
      expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
    });
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a note being written on another card keeps focus and its caret", async () => {
    await replyAfter("O1", async () => {
      await open("O2");
      type("O2", "Half a sentence");
      note("O2").setSelectionRange(4, 4);
    });
    expect(document.activeElement === note("O2")).toBe(true);
    expect([note("O2").value, note("O2").selectionStart, note("O2").selectionEnd]).toEqual(["Half a sentence", 4, 4]);
  });

  test("the reader has clicked where nothing takes focus: focus is not pulled back", async () => {
    const got: string[] = [];
    const onFocus = (e: Event) => got.push((e.target as Element).className);
    await replyAfter("O1", () => {
      (document.activeElement as HTMLElement).blur();
      document.addEventListener("focusin", onFocus);
    });
    document.removeEventListener("focusin", onFocus);
    expect(got).toEqual([]);
    expect(document.activeElement === document.body).toBe(true);
  });
});

describe("focus that waits on the «Your work» heading", () => {
  const heading = () => card().querySelector<HTMLElement>(".wiki-wn-title")!;
  const lane = () => card().querySelector<HTMLDetailsElement>('[data-wi-lane="close"]');
  /** A press on the «close?» lane's heading: the click, then the browser's own toggle. happy-dom's `click()` does them the other way round. */
  const fold = () => {
    const d = lane()!;
    d.querySelector("summary")!.dispatchEvent(new Event("click", { bubbles: true }));
    d.open = !d.open;
  };
  const redraw = () => {
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
  };
  let real: typeof HTMLElement.prototype.checkVisibility;
  /** O1 is answered and moves to the «close?» lane, which the reader has shut: its row cannot take focus. */
  async function park(): Promise<void> {
    // happy-dom calls an element in a shut fold visible; a browser does not.
    real = HTMLElement.prototype.checkVisibility;
    HTMLElement.prototype.checkVisibility = function (this: HTMLElement) {
      const fold = this.closest("details:not([open])");
      return !fold || this === fold.querySelector(":scope > summary");
    };
    // Another answered card, so the lane is there to shut.
    await answerElsewhere("O3", "A", "");
    inbox.reloadInbox();
    await until("the lane is there", () => !!lane());
    if (lane()!.open) fold();
    await open("O1");
    act("O1", "take").click();
    await until("O1 has moved", () => row("O1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    await settle();
    expect(document.activeElement === heading()).toBe(true);
  }
  afterEach(() => {
    HTMLElement.prototype.checkVisibility = real;
    // The lane's state outlives a test, by design.
    if (lane()?.open === false) fold();
    document.getElementById("elsewhere")?.remove();
  });

  test("while the heading has it, focus goes on to the row at the draw that shows it", async () => {
    await park();
    fold();
    redraw();
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a control in a card's picture waits too, and has focus again at the draw that shows it", async () => {
    await park();
    const tick = () => row("V1")!.querySelector<HTMLElement>('[data-qp-row="1"] .qp-tick')!;
    await open("V1");
    tick().focus();
    await answerElsewhere("V1", "A", "");
    inbox.reloadInbox();
    await until("V1 has moved", () => row("V1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    await settle();
    expect(document.activeElement === heading()).toBe(true);
    fold();
    redraw();
    expect(document.activeElement === tick()).toBe(true);
  });

  test("the window lost focus and got it back: the heading still has it, and it goes on", async () => {
    await park();
    // The browser fires blur at the element and keeps it as the active one.
    heading().dispatchEvent(new Event("blur"));
    fold();
    redraw();
    expect(document.activeElement === row("O1")!.querySelector(".wiki-wi-row")).toBe(true);
  });

  test("a click where nothing takes focus: no later draw takes it back", async () => {
    await park();
    heading().blur();
    for (const now of ["shut", "open"]) {
      if (now === "open") fold();
      redraw();
      expect(document.activeElement === document.body, now).toBe(true);
    }
  });

  test("the reader went to a field outside the card and left that too: nothing is pulled back", async () => {
    await park();
    const other = document.createElement("input");
    other.id = "elsewhere";
    document.body.append(other);
    other.focus();
    other.blur();
    redraw();
    expect(document.activeElement === document.body).toBe(true);
  });

  test("the card was built anew while focus waited on the old one: the new one does not take it", async () => {
    await park();
    // As the start view does it: a new element, and no blur a test may count on.
    const old = card();
    const next = document.createElement("div");
    next.id = "wikiWorkCard";
    heading().addEventListener("blur", (e) => e.stopImmediatePropagation(), true);
    old.replaceWith(next);
    cards.mountStartCards();
    await settle();
    expect(document.activeElement === document.body).toBe(true);
  });

  test("a reader who left and came back to the heading stays there", async () => {
    await park();
    heading().blur();
    heading().focus();
    fold();
    redraw();
    expect(document.activeElement === heading()).toBe(true);
  });
});

describe("«Copy the link» on a card", () => {
  /** A press as WebKit does it: the click does not focus the button. */
  async function copy(meanwhile: () => void | Promise<void>, ok = true): Promise<void> {
    const clip = navigator.clipboard;
    let give!: () => void;
    const held = new Promise<void>((yes, no) => (give = ok ? yes : () => no(new Error("refused"))));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => held } });
    try {
      row("N1")!.querySelector<HTMLElement>(".wiki-wi-row")!.click();
      (document.activeElement as HTMLElement).blur();
      act("N1", "copy").click();
      await meanwhile();
      give();
      await until("the row says it", () => msg("N1").startsWith(ok ? "Link copied" : "Couldn’t copy"));
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clip });
    }
  }

  for (const ok of [true, false])
    test(`focus ends on the button when the copy ${ok ? "worked" : "was refused"}`, async () => {
      await copy(() => {}, ok);
      expect(document.activeElement === act("N1", "copy")).toBe(true);
    });

  test("a draw between the press and the answer does not count as gone elsewhere", async () => {
    await copy(() => cards.mountStartCards());
    expect(document.activeElement === act("N1", "copy")).toBe(true);
  });

  test("the reader has gone on to a note before the answer: focus stays there", async () => {
    await copy(async () => {
      await open("O6");
      note("O6").focus();
    });
    expect(document.activeElement === note("O6")).toBe(true);
  });

  test("the reader has clicked where nothing takes focus: focus is not pulled back", async () => {
    await copy(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement === document.body).toBe(true);
  });
});

describe("a step the GitHub check found done", () => {
  test("Overview, the rail, the effort page and the head card count the same, before and after the answer", async () => {
    const work = h.map as unknown as import("../../../wiki/work-map/schema.ts").WorkMap;
    const { effortNeedsOpen } = await import("../components/wiki-effort-rail.ts");
    const { effortNeedItems } = await import("../components/wiki-work-card.ts");
    const { effortView } = await import("../components/wiki-effort-page.ts");
    const { headCardHtml } = await import("../components/wiki-head-card.ts");
    const { headCardInput } = await import("../components/wiki-head-card-input.ts");
    const listing = { relPath: REL, name: "cards", title: "Cards", mtimeMs: RUN } as never;
    const count = () => {
      const settled = cards.workMapSettledSet(work);
      const view = effortView({ map: work, pages: [listing], id: "tools", wiki: WIKI, startHref: "/", hrefFor: String, effortHref: String, done: cards.workMapDoneSet(RUN), struck: cards.workMapStruckSet(work), now: Date.now() }).article;
      return {
        overview: card().querySelectorAll("[data-wm-need]").length - card().querySelectorAll(".wiki-wm-need.gh-done").length,
        rail: effortNeedsOpen({ needs: effortNeedItems(work.needsYou, "tools").map((n) => n.key) }, settled),
        effort: (view.match(/class="wiki-ef-need"/g) ?? []).length,
        head: (headCardHtml(headCardInput({ page: listing, pages: [listing], now: Date.now(), map: work, hrefFor: String, editable: false })).match(/data-need=/g) ?? []).length,
      };
    };
    expect(count()).toEqual({ overview: 2, rail: 2, effort: 2, head: 2 });
    const asked = calls.length;
    h.giveChecks!(json(CHECKS));
    await until("Overview strikes it", () => !!card().querySelector(".wiki-wm-need.gh-done"));
    expect(count()).toEqual({ overview: 1, rail: 1, effort: 1, head: 1 });
    expect(h.struckMoved).toBe(1);
    expect(calls.length).toBe(asked);
  });

  test("a map that went and came back with the same run: the same answer is told again", async () => {
    const told = h.struckMoved;
    h.mapGone = true;
    cards.refreshWorkCardFromListing();
    expect(card().style.display).toBe("none");
    h.giveChecks = null;
    h.mapGone = false;
    cards.refreshWorkCardFromListing();
    await until("the check is asked again", () => !!h.giveChecks);
    expect(cards.workMapStruckSet(h.map as never).size).toBe(0);
    h.giveChecks!(json(CHECKS));
    await until("Overview strikes it again", () => !!card().querySelector(".wiki-wm-need.gh-done"));
    expect(h.struckMoved).toBe(told + 1);
  });
});

describe("a package with a visit on the board", () => {
  const pic = () => row("V1")!.querySelector<HTMLElement>("section.qp")!;
  const tick = (i: number) => pic().querySelector<HTMLButtonElement>(`[data-qp-row="${i}"] .qp-tick`)!;
  /** Ticks, filled steps, the marked answer, the picked letter and the note. */
  const state = () => [
    [...pic().querySelectorAll(".qp-tick")].map((t) => Number(t.getAttribute("aria-pressed") === "true")).join(""),
    [...pic().querySelectorAll(".qv-step.qv-on .qv-name")].map((e) => e.textContent).join(" "),
    pic().querySelector(".qt-chosen")?.getAttribute("data-qt-choice") ?? null,
    ["A", "B"].filter((l) => pick("V1", l).getAttribute("aria-pressed") === "true").join(""),
    note("V1").value,
  ];

  test("the page's picture stands for its tables, once, with the text before it and the answers as rows", async () => {
    await open("V1");
    const detail = row("V1")!.querySelector(".wiki-wi-detail")!;
    expect([detail.querySelectorAll("section.qp").length, detail.querySelectorAll("table").length, detail.querySelectorAll(".wiki-wi-choice").length]).toEqual([1, 2, 2]);
    expect(detail.querySelector(".wiki-wi-context")!.textContent!.trim()).toStartWith("See the plan.");
    expect(detail.textContent!.match(/cheap/g)).toHaveLength(1);
    expect(state()).toEqual(["10", "Digs", null, "", ""]);
    // A package without a visit is as before.
    await open("P1");
    expect(row("P1")!.querySelectorAll("section, .qp")).toHaveLength(0);
  });

  test("a tick, a letter, an answer's box and a typed line all lead to the same picture, form and saved text", async () => {
    await open("V1");
    tick(1).click();
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", ""]);
    tick(0).click();
    expect(state()).toEqual(["01", "Carries", null, "", "My own mix: Wheelbarrow\n"]);
    expect(act("V1", "answer").disabled).toBe(false);
    expect(pic().querySelector(".qp-needs")!.textContent).toContain("«Wheelbarrow» needs «Spade»");
    pic().querySelector<HTMLButtonElement>("[data-qp-need]")!.click();
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", ""]);
    expect(document.activeElement === tick(0)).toBe(true);
    pick("V1", "A").click();
    expect(state()).toEqual(["10", "Digs", "A", "A", ""]);
    pic().querySelector<HTMLButtonElement>('[data-qt-choice="B"] .qt-pick')!.click();
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", ""]);
    type("V1", "My own mix: Wheelbarrow\nIn May.");
    expect(state()).toEqual(["01", "Carries", null, "", "My own mix: Wheelbarrow\nIn May."]);
    act("V1", "answer").click();
    await until("V1 is answered", () => row("V1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(await stored("V1")).toEqual([[null, "My own mix: Wheelbarrow\nIn May."]]);
    await until("its picture shows the saved answer", () => pic()?.querySelectorAll(".qv-step.qv-on").length === 1);
    expect(tick(0).getAttribute("aria-disabled")).toBe("true");
    tick(0).click();
    expect(pic().querySelectorAll('.qp-tick[aria-pressed="true"]')).toHaveLength(1);
  });

  const ticks = (id: string, i: number) => row(id)!.querySelector<HTMLButtonElement>(`[data-qp-row="${i}"] .qp-tick`)!.click();
  const WAYS: [string, (id: string) => void, { choice: string | null; body: string }][] = [
    ["the recommendation taken", (id) => act(id, "take").click(), { choice: "A", body: "" }],
    ["the recommendation taken after a tick, with a note", (id) => { ticks(id, 0); type(id, `${note(id).value}In May.`); act(id, "take").click(); }, { choice: "A", body: "In May." }],
    ["own words alone", (id) => { type(id, "In May."); act(id, "answer").click(); }, { choice: null, body: "In May." }],
    ["a letter", (id) => { pick(id, "B").click(); act(id, "answer").click(); }, { choice: "B", body: "" }],
    ["a mix", (id) => { ticks(id, 1); ticks(id, 0); act(id, "answer").click(); }, { choice: null, body: "My own mix: Wheelbarrow" }],
  ];
  for (const [name, way, want] of WAYS)
    test(`what is sent is the same as for the same card without a visit: ${name}`, async () => {
      const real = globalThis.fetch;
      const sent: Record<string, unknown>[] = [];
      globalThis.fetch = ((url: string, init?: RequestInit) => {
        if (init?.method === "POST" && String(url).startsWith("/api/wiki/answers")) sent.push(JSON.parse(String(init.body)));
        return real(url, init);
      }) as typeof fetch;
      try {
        for (const id of ["V1", "V3"]) {
          await open(id);
          expect(row(id)!.querySelectorAll(".qv").length).toBe(id === "V1" ? 1 : 0);
          way(id);
          await until(`${id} is answered`, () => row(id)?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
        }
      } finally {
        globalThis.fetch = real;
      }
      // Two cards, so each has its own id and hash; the rest is the answer.
      expect(sent.map((s) => [s.questionId, typeof s.questionHash])).toEqual([["V1", "string"], ["V3", "string"]]);
      const [visit, none] = sent.map(({ questionId: _, questionHash: __, ...rest }) => rest);
      expect(visit).toEqual(none!);
      expect(visit).toMatchObject(want);
    });

  test("the card's own refresh keeps the ticks, the table view and focus on a tick", async () => {
    await open("V1");
    tick(1).click();
    // The toggle is the reader's own listener, which this harness does not install.
    pic().querySelector<HTMLButtonElement>('[data-vc-mode="table"]')!.click();
    tick(1).focus();
    const old = pic();
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
    expect(pic() === old).toBe(false);
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", ""]);
    expect([pic().classList.contains("vc-mode-table"), document.activeElement === tick(1)]).toEqual([true, true]);
  });

  test("on a card that does not split into answer rows the picture is outside the box that scrolls; long text keeps it", async () => {
    const detail = (id: string) => row(id)!.querySelector(".wiki-wi-detail")!;
    await open("V2");
    expect([detail("V2").querySelectorAll(".wiki-wi-choice").length, detail("V2").querySelectorAll("section.qp").length]).toEqual([0, 1]);
    const inside = (cls: string) => detail("V2").querySelector("section.qp")!.closest(cls) !== null;
    expect([inside(".wiki-wi-body"), inside(".wiki-wi-rendered")]).toEqual([false, true]);
    await open("V5");
    expect([detail("V5").querySelectorAll("section").length, detail("V5").querySelectorAll(".wiki-wi-body table").length]).toEqual([0, 1]);
  });

  test("a line says what can be pressed, only while a press does something", async () => {
    const hint = () => { const p = pic().querySelector<HTMLElement>(".qt-hint")!; return [p.hidden, p.textContent]; };
    const live = () => pic().classList.contains("wiki-wi-live");
    const words = "Click the box in front of a row to tick it or leave it out, or click an answer's name. It counts when you press «Answer» further down.";
    await open("V1");
    expect([hint(), live()]).toEqual([[false, words], true]);
    // The whole row is pressed on the page alone, so the page's class stays off.
    expect(pic().classList.contains("qt-live")).toBe(false);
    tick(1).click();
    expect([hint()[0], live()]).toEqual([false, true]);
    // While the answer is out, and once it is saved.
    let give = () => {};
    h.onReply = (_url, method, res) => (method === "POST" ? new Promise((ok) => (give = () => ok(res))) : res);
    act("V1", "answer").click();
    await until("it is being sent", () => act("V1", "answer").textContent === "Saving…");
    expect([hint()[0], live()]).toEqual([true, false]);
    await until("the app has answered", () => (give(), row("V1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close"));
    expect([hint()[0], live()]).toEqual([true, false]);
  });

  test("what a row needs is said on a card with no visit, and its button ticks it", async () => {
    await open("V3");
    const at = (s: string) => row("V3")!.querySelector<HTMLButtonElement>(`section.qp ${s}`);
    expect(at(".qv") === null).toBe(true);
    at('[data-qp-row="1"] .qp-tick')!.click();
    at('[data-qp-row="0"] .qp-tick')!.click();
    expect(at(".qp-needs")!.textContent).toBe("«Wheelbarrow» needs «Spade», which is not ticked. Tick it too");
    expect(note("V3").value).toBe("My own mix: Wheelbarrow\n");
    at("[data-qp-need]")!.click();
    expect([at(".qp-needs")!.textContent, note("V3").value, pick("V3", "B").getAttribute("aria-pressed")]).toEqual(["", "", "true"]);
  });

  test("a visit that is not drawn stands as a table with the reason under it, below a picture that can be pressed", async () => {
    await open("V4");
    const context = row("V4")!.querySelector(".wiki-wi-context")!;
    expect(context.querySelector(".qv-why")!.textContent).toBe("Shown as a table and not as a picture: the step «Carries» names «Cart», which is no row of the package.");
    expect(context.querySelectorAll("section.qp, .qv")).toHaveLength(1);
    row("V4")!.querySelector<HTMLButtonElement>('[data-qp-row="1"] .qp-tick')!.click();
    expect(pick("V4", "B").getAttribute("aria-pressed")).toBe("true");
  });

  const inV6 = (s: string) => [...row("V6")!.querySelectorAll<HTMLElement>(`section.qp ${s}`)];
  const redraw = () => {
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
  };
  /** What has focus, by its place in the card: the same markup gives the same place. */
  const focusAt = () => {
    const at: string[] = [];
    let e = document.activeElement!;
    for (; e !== document.body && !e.matches("[data-wi-key]"); e = e.parentElement!) at.unshift(`${e.tagName}${[...e.parentElement!.children].indexOf(e)}`);
    return at.join(" ");
  };

  test("whatever has focus in the picture has it after the card's own refresh", async () => {
    await open("V6");
    inV6(".qp-tick")[1]!.click();
    inV6(".qp-tick")[2]!.click();
    inV6(".qp-tick")[0]!.click();
    expect(inV6("[data-qp-need]").map((b) => b.getAttribute("data-qp-need"))).toEqual(["0"]);
    const all = [
      ...inV6(".qp-tick, .qt-pick, [data-qp-need], [data-vc-mode], .qv-step"),
      ...inV6("a[href]").filter((a) => !a.closest("[hidden]")),
    ].map((e) => {
      e.focus();
      return focusAt();
    });
    expect(new Set(all).size).toBe(all.length);
    const again: string[] = [];
    for (let i = 0; i < all.length; i++) {
      const now = [...inV6(".qp-tick, .qt-pick, [data-qp-need], [data-vc-mode], .qv-step"), ...inV6("a[href]").filter((a) => !a.closest("[hidden]"))];
      now[i]!.focus();
      redraw();
      expect(now[i]!.isConnected).toBe(false);
      again.push(document.activeElement === document.body ? `lost: ${now[i]!.outerHTML.slice(0, 80)}` : focusAt());
    }
    expect(again).toEqual(all);
  });

  /** The page is rewritten while the card is open, and the inbox reads it again. */
  async function rewritten(change: (text: string) => string, run: () => void): Promise<void> {
    const file = path.join(root, REL);
    const was = await Bun.file(file).text();
    const text = was.replace(LINKED, change);
    expect(text).not.toBe(was);
    try {
      await Bun.write(file, text);
      const old = row("V6")!.querySelector("section.qp")!;
      inbox.reloadInbox();
      await until("the rewritten card", () => !old.isConnected);
      await settle();
      run();
    } finally {
      await Bun.write(file, was);
    }
  }
  const saw = () => [document.activeElement!.tagName, document.activeElement!.className.split(" ")[0]];

  test("focus follows a row to its new place, and never goes to another row's box or link", async () => {
    await open("V6");
    inV6(".qp-tick")[1]!.focus();
    await rewritten((t) => t.replace("| Rake |", "| Gloves | $0 | | | | |\n| Rake |"), () => expect(document.activeElement!.getAttribute("aria-label")).toBe("Rake"));
    inbox.reloadInbox();
    await settle();
    for (const [focus, kind] of [[() => inV6('[data-qp-row="0"] .qp-tick')[0]!, "qp-rows"], [() => inV6('[data-qp-row="0"] a')[0]!, "qp-rows"], [() => inV6(".qv-step")[0]!, "qv"]] as const) {
      focus().focus();
      await rewritten((t) => t.replaceAll("Spade", "Shovel").replace("| Digs [how]", "| Pulls [how]"), () => {
        expect(saw()).toEqual(["DIV", kind]);
        // It does nothing when pressed, and the next refresh leaves focus there.
        redraw();
        expect(saw()).toEqual(["DIV", kind]);
      });
      inbox.reloadInbox();
      await settle();
    }
  });

  test("a link that left its row, and «Tick it too» once the answer is saved elsewhere, leave focus on the row", async () => {
    await open("V6");
    inV6('[data-qp-row="1"] a')[1]!.focus();
    await rewritten((t) => t.replace(" and [a test](https://example.com/test)", ""), () => expect([saw(), document.activeElement!.getAttribute("data-qp-row")]).toEqual([["DIV", "qp-row"], "1"]));
    inV6(".qp-tick")[1]!.click();
    inV6(".qp-tick")[0]!.click();
    inV6("[data-qp-need]")[0]!.focus();
    await answerElsewhere("V6", null, "My own mix: Rake");
    inbox.reloadInbox();
    await until("the saved answer", () => row("V6")!.closest('[data-wi-lane="close"]') !== null);
    expect(inV6("[data-qp-need]")).toHaveLength(0);
    expect([saw(), document.activeElement!.getAttribute("data-qp-row")]).toEqual([["DIV", "qp-row"], "0"]);
  });
});
