/**
 * The picture of a package with a visit on the Your work card, in happy-dom with the
 * real routes and the test database: a press in it fills the form, and a card that is
 * drawn anew keeps its ticks, its table view and focus. The card without a picture is
 * in `wiki-inbox-note-boot.test.ts`; what only a browser shows is in
 * `e2e/wiki-package-visit.spec.ts`.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): the
 * harness installs happy-dom's globals over Bun's own for the life of the process,
 * so this runs in a `bun test` link of its own.
 */
import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { act, answerElsewhere, cards, fold, h, heading, inbox, note, open, park, pick, q, redraw, REL, root, row, settle, stored, type, unpark, until, VISIT_CARD } from "./inbox-card-harness.ts";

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

describe("a package with a visit on the board", () => {
  afterEach(() => unpark());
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
    // An answer's name drops the mix and keeps the words under it.
    pic().querySelector<HTMLButtonElement>('[data-qt-choice="B"] .qt-pick')!.click();
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", "In May."]);
    type("V1", "My own mix: Wheelbarrow\nIn May.");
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
    const views = () => [...pic().querySelectorAll("[data-vc-mode]")].map((b) => [b.getAttribute("data-vc-mode"), b.getAttribute("aria-pressed")]);
    expect(views()).toEqual([["chart", "true"], ["table", "false"]]);
    pic().querySelector<HTMLButtonElement>('[data-vc-mode="table"]')!.click();
    tick(1).focus();
    const old = pic();
    h.waits = !h.waits;
    cards.refreshWorkCardFromListing();
    expect(pic() === old).toBe(false);
    expect(state()).toEqual(["11", "Digs Carries", "B", "B", ""]);
    expect([pic().classList.contains("vc-mode-table"), document.activeElement === tick(1)]).toEqual([true, true]);
    expect(views()).toEqual([["chart", "false"], ["table", "true"]]);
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
    const said = () => pic().querySelector(".qp-said")!.textContent;
    const form = state();
    /** A press on every control of the picture that fills the form. */
    const pressAll = () => pic().querySelectorAll<HTMLButtonElement>(".qp-tick, .qt-pick").forEach((b) => b.click());
    // While the answer is out, and once it is saved.
    let give = () => {};
    h.onReply = (_url, method, res) => (method === "POST" ? new Promise((ok) => (give = () => ok(res))) : res);
    act("V1", "answer").click();
    await until("it is being sent", () => act("V1", "answer").textContent === "Saving…");
    try {
      expect([hint()[0], live()]).toEqual([true, false]);
      pressAll();
      expect(state()).toEqual(form);
    } finally {
      // The reply may be held already, or still be on its way.
      h.onReply = null;
      give();
    }
    await until("the app has answered", () => row("V1")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect([hint()[0], live()]).toEqual([true, false]);
    pressAll();
    expect([said(), ...[...pic().querySelectorAll(".qt-chosen")].map((b) => b.getAttribute("data-qt-choice")), pic().querySelectorAll('.qp-tick[aria-pressed="true"]').length]).toEqual(["Your answer: B", "B", 2]);
    expect(await stored("V1")).toEqual([["B", ""]]);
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

  test("an answer that got another name leaves focus on the picture, and one of two links to one address leaves it on the other", async () => {
    await open("V6");
    inV6('[data-qt-choice="B"] .qt-pick')[0]!.focus();
    await rewritten((t) => t.replace("B — More:", "B — Most:"), () => expect(document.activeElement === inV6("")[0]!).toBe(true));
    inbox.reloadInbox();
    await settle();
    inV6(".qp-tick")[2]!.click();
    const slow = () => inV6('[data-qv-item="2"][data-qv-list="on"] a');
    expect(slow().length).toBe(2);
    slow()[1]!.focus();
    await rewritten((t) => t.replace("[Slowly](https://example.com/slow), but", "Slowly, but"), () => expect([slow().length, document.activeElement === slow()[0]!]).toEqual([1, true]));
    inbox.reloadInbox();
    await settle();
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
});
