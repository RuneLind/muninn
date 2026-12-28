/**
 * D9 (mimir plans/muninn-wiki-effort-line-and-page-chain): the head's «· upd»
 * is left out on the page's worked day, with both days in the span's title,
 * and the span repaints when the worked gate lands after the head.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { headDatesHtml, repaintHeadDates, sourceUrlHtml } from "./wiki-head-dates.ts";

const page = { created: "2026-09-29", updated: "2026-11-16" };
/** What a reader sees: a `hidden` element and its text are not shown. */
const text = (html: string) => (/^<span[^>]*\shidden[\s>]/.test(html) ? "" : html.replace(/<span[^>]*\shidden[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, ""));
/** Every text the span carries, shown or not. */
const allText = (html: string) => html.replace(/<[^>]+>/g, "");
const title = (html: string) => html.match(/title="([^"]*)"/)?.[1];

describe("the head's date span", () => {
  test("«upd» kept: no worked day, or a worked day on another day", () => {
    for (const worked of [undefined, "2026-11-10"]) {
      const html = headDatesHtml(page, worked, "no");
      expect(text(html)).toBe("2026-09-29 · oppdatert 2026-11-16");
      expect(title(html)).toBeUndefined();
    }
  });

  test("«upd» dropped on the worked day, both days in the title, in the wiki's language", () => {
    const no = headDatesHtml(page, "2026-11-16", "no");
    expect(text(no)).toBe("2026-09-29");
    // The created date still shows, so the span does; the dropped «upd» is kept hidden (F3).
    expect(no).not.toMatch(/^<span[^>]*\shidden/);
    expect(allText(no)).toBe("2026-09-29 · oppdatert 2026-11-16");
    expect(title(no)).toBe("oppdatert 2026-11-16 · jobbet med 2026-11-16");
    expect(title(headDatesHtml(page, "2026-11-16", "en"))).toBe("updated 2026-11-16 · worked 2026-11-16");
    // A timestamped `updated` compares by its day.
    expect(text(headDatesHtml({ created: "2026-09-29", updated: "2026-11-16T09:00" }, "2026-11-16", "en"))).toBe("2026-09-29");
  });

  test("a page with no created date: «upd» dropped on the worked day leaves no visible empty box, the date kept; no dates, no span", () => {
    expect(text(headDatesHtml({ updated: "2026-11-16" }, "2026-11-10", "en"))).toBe(" · upd 2026-11-16");
    const empty = headDatesHtml({ updated: "2026-11-16" }, "2026-11-16", "en");
    expect(text(empty)).toBe("");
    // F3 on #964: nothing left to show, so the span is `hidden` (no flex gap
    // in the meta row), yet it keeps its element, its language and the
    // dropped «upd» for the repaint and the HTML export.
    expect(empty).toMatch(/^<span class="wiki-dates" data-head-dates="en" hidden[\s>]/);
    expect(allText(empty)).toBe(" · upd 2026-11-16");
    expect(empty).toContain('<span data-head-dropped hidden> · upd 2026-11-16</span>');
    expect(title(empty)).toBe("updated 2026-11-16 · worked 2026-11-16");
    expect(headDatesHtml({}, "2026-11-16", "en")).toBe("");
    // Created and updated on one day: the created date alone, as before.
    expect(text(headDatesHtml({ created: "2026-11-16", updated: "2026-11-16" }, undefined, "en"))).toBe("2026-11-16");
  });

  test("the source link is still gated by isSafeLinkHref", () => {
    expect(sourceUrlHtml({ url: "https://example.com/a" })).toContain('href="https://example.com/a"');
    expect(sourceUrlHtml({ url: "javascript:alert(1)" })).toBe("");
    expect(sourceUrlHtml({})).toBe("");
  });
});

/** A head holding one span, read and written as the browser would. */
function fakeHead(html: string) {
  const span = {
    outerHTML: html,
    ownerDocument: new Window().document,
    getAttribute: (n: string) => html.match(new RegExp(`${n}="([^"]*)"`))?.[1] ?? null,
  };
  return { span, root: { querySelector: (sel: string) => (sel.includes(".wiki-article-head .wiki-dates[data-head-dates]") ? span : null) } as unknown as ParentNode };
}

describe("the worked gate landing after the head", () => {
  test("the span drops «upd» when the worked day arrives, in the language it was built in", () => {
    const { span, root } = fakeHead(headDatesHtml(page, undefined, "no"));
    expect(text(span.outerHTML)).toBe("2026-09-29 · oppdatert 2026-11-16");
    repaintHeadDates(root, page, "2026-11-16");
    expect(text(span.outerHTML)).toBe("2026-09-29");
    expect(title(span.outerHTML)).toBe("oppdatert 2026-11-16 · jobbet med 2026-11-16");
  });

  test("a gate with no worked day for the page leaves the span; no head, nothing painted", () => {
    const built = headDatesHtml(page, undefined, "en");
    const { span, root } = fakeHead(built);
    repaintHeadDates(root, page, undefined);
    expect(span.outerHTML).toBe(built);
    expect(() => repaintHeadDates(null, page, "2026-11-16")).not.toThrow();
    expect(() => repaintHeadDates({ querySelector: () => null } as unknown as ParentNode, page, "2026-11-16")).not.toThrow();
  });

  // Fix round 2 (PR 964): a repaint that changes nothing leaves the node in
  // place, so a hovered title is not dismissed by every listing.
  test("a repaint with the same state, in a real DOM, keeps the same span node", () => {
    for (const [m, worked] of [[page, "2026-11-16"], [{ updated: "2026-11-16" }, "2026-11-16"], [page, undefined]] as const) {
      const doc = new Window().document;
      const head = doc.createElement("div");
      head.className = "wiki-article-head";
      head.innerHTML = headDatesHtml(m, worked, "no");
      doc.body.appendChild(head);
      const before = head.querySelector(".wiki-dates");
      repaintHeadDates(doc as unknown as ParentNode, m, worked);
      repaintHeadDates(doc as unknown as ParentNode, m, worked);
      expect(head.querySelector(".wiki-dates")).toBe(before);
    }
  });
});
