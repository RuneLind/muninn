/**
 * The boot line's block markup (`wiki-boot-line.ts`): without peers the single
 * line it always was; with peers one escaped row per machine, this one first.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { bootLineChanged, bootLineHtml, bootLineView } from "./wiki-boot-line.ts";

const LOCAL = { row: "same", restart: false, text: "started from 409bfd1a (#864) on 14.11 20:58", start: { known: false, reason: "x", at: 0 }, unread: [], readAt: 0 };

describe("bootLineView / bootLineHtml", () => {
  test("no peers: the single line, unchanged markup", () => {
    const view = bootLineView(LOCAL)!;
    expect(view.rows).toBeNull();
    expect(bootLineHtml(view)).toBe(
      `<div class="wiki-boot-line" data-boot-row="same" title="What this muninn started from, and what moved in its checkout since">started from 409bfd1a (#864) on 14.11 20:58</div>`,
    );
    expect(bootLineHtml(bootLineView({ ...LOCAL, row: "newer", restart: true }))).toStartWith(`<div class="wiki-boot-line restart" data-boot-row="newer"`);
  });

  test("everything a peer sent is escaped: text, machine, row, why", () => {
    const html = bootLineHtml(
      bootLineView({
        ...LOCAL,
        machine: "laptop",
        peers: [
          { machine: 'm"><img src=x>', answered: true, row: '"><b>', restart: false, text: "/Users/x/<script>alert(1)</script>" },
          { machine: "z", answered: false, why: '"><img onerror=1>' },
        ],
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("/Users/x/&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("bootLineChanged", () => {
  const withPeers = (peers: unknown[]) => bootLineView({ ...LOCAL, machine: "laptop", peers })!;
  /** A card (a happy-dom `Window` of the test's own, no globals) whose last child is `view`'s block. */
  const cardWith = (html: string) => {
    const card = new Window().document.createElement("div");
    card.innerHTML = `<p>card</p>${html}`;
    return card as unknown as Element;
  };
  const down = (why: string) => ({ machine: "mini", answered: false, why });

  const LOCAL_TITLE = "What this muninn started from, and what moved in its checkout since";
  const titleOf = (card: Element, machine: string) => card.querySelector(`[data-boot-machine="${machine}"]`)!.getAttribute("title");
  /** What `placeBootLine` does with the current line, for a view the test holds. */
  const place = (card: Element, view: ReturnType<typeof withPeers>) => {
    card.querySelector(":scope > .wiki-boot-line")?.remove();
    card.insertAdjacentHTML("beforeend", bootLineHtml(view));
  };
  const answered = { machine: "mini", answered: true, row: "same", restart: false, text: "started from aaaaaaaa" };

  test('a machine name with "<>& stays text in the row and in its title', () => {
    const name = `m"<b>&amp;`;
    const card = cardWith(bootLineHtml(withPeers([{ ...answered, machine: name }])));
    const row = card.querySelectorAll(":scope > .wiki-boot-line > .wiki-boot-row")[1]!;
    expect(row.querySelector("b")).toBeNull();
    expect(row.getAttribute("data-boot-machine")).toBe(name);
    expect(row.getAttribute("title")).toBe(`What ${name}'s muninn started from, as it answered just now`);
    expect(row.textContent).toBe(`${name}: started from aaaaaaaa`);
  });
});
