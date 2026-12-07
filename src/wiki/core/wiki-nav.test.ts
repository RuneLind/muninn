import { test, expect, describe } from "bun:test";
import {
  findPageByName,
  findPageByRelPath,
  isActivePage,
  leavesToHref,
  type ClickKeys,
  navTargetFrom,
  NAV_LINK_SELECTOR,
} from "./wiki-nav.ts";

/** Minimal stand-in for the one Element method the resolver uses — the point of
 *  the extraction is that the decision needs no DOM. */
function el(attrs: Record<string, string>) {
  return { getAttribute: (n: string) => (n in attrs ? attrs[n]! : null) };
}

describe("findPageByRelPath", () => {
  const pages = [
    { name: "MEMORY", relPath: "-Users-x-muninn/memory/MEMORY.md", type: "note" },
    { name: "internals", relPath: "blogs/Muninn-Internals.html", type: "explainer" },
  ];

  test("matches case-insensitively — an Atlas key or a hand-typed URL is not byte-exact", () => {
    // The regression: `loadPageByRelPath`'s explainer branch compared raw strings,
    // so a `?relPath=` differing only in case skipped the iframe branch entirely
    // and `/api/wiki/page` painted the ESCAPED HTML source into the article pane.
    expect(findPageByRelPath(pages, "blogs/muninn-internals.html")?.type).toBe("explainer");
    expect(findPageByRelPath(pages, "BLOGS/MUNINN-INTERNALS.HTML")?.type).toBe("explainer");
  });

  test("normalizes separators on both sides", () => {
    expect(findPageByRelPath(pages, "blogs\\Muninn-Internals.html")?.name).toBe("internals");
  });

  test("an exact match still matches, and a miss is undefined", () => {
    expect(findPageByRelPath(pages, "-Users-x-muninn/memory/MEMORY.md")?.name).toBe("MEMORY");
    expect(findPageByRelPath(pages, "nope/nope.md")).toBeUndefined();
    expect(findPageByRelPath(pages, "")).toBeUndefined();
  });
});

describe("findPageByName", () => {
  // relPath-ordered, exactly as `/api/wiki/pages` sends it: the `.html` sorts
  // BEFORE its own markdown page, which is what made the first-match lookup
  // open the diagram.
  const pages = [
    { name: "y", relPath: "plans/y.html", type: "explainer", parent: "plans/y.md", pairedBy: "stem" },
    { name: "y", relPath: "plans/y.md", type: "plan" },
    { name: "solo", relPath: "plans/solo.html", type: "explainer" },
    { name: "MEMORY", relPath: "b/MEMORY.md", type: "note" },
    { name: "MEMORY", relPath: "a/MEMORY.md", type: "note" },
  ];

  test("never answers with a rule-1 attachment — the markdown page owns the name", () => {
    // `?page=<stem>` at boot and on popstate, the reader's no-relPath fallback,
    // an Ask citation and a chat wiki citation all land here, and the server's
    // own `index.resolve` answers the markdown page for every one of them.
    expect(findPageByName(pages, "y")?.relPath).toBe("plans/y.md");
  });

  test("an explainer nothing paired still resolves — it is a page of its own", () => {
    expect(findPageByName(pages, "solo")?.relPath).toBe("plans/solo.html");
  });

  test("a genuine same-stem collision answers by relPath, whatever order it arrives in", () => {
    // The server registers first-wins in relPath order, so the answer must not
    // depend on the payload's order.
    expect(findPageByName(pages, "MEMORY")?.relPath).toBe("a/MEMORY.md");
    expect(findPageByName([...pages].reverse(), "MEMORY")?.relPath).toBe("a/MEMORY.md");
  });

  test("a miss is undefined", () => {
    expect(findPageByName(pages, "nope")).toBeUndefined();
    expect(findPageByName(pages, "")).toBeUndefined();
  });
});

describe("leavesToHref", () => {
  const keys = (over: Partial<ClickKeys> = {}): ClickKeys => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0, ...over });
  const el = (tagName: string, href: string | null) => ({ tagName, getAttribute: (n: string) => (n === "href" ? href : null) });
  test("a modified or non-main click on an anchor with a real href is the browser's", () => {
    for (const k of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(leavesToHref(keys(k), el("A", "/wiki?relPath=a.md"))).toBe(true);
    }
    expect(leavesToHref(keys({ metaKey: true }), el("a", "/wiki?relPath=a.md"))).toBe(true);
  });
  test("a plain click, a row with no href, an empty href or a # href opens in place", () => {
    expect(leavesToHref(keys(), el("A", "/wiki?relPath=a.md"))).toBe(false);
    expect(leavesToHref(keys({ metaKey: true }), el("DIV", null))).toBe(false);
    expect(leavesToHref(keys({ metaKey: true }), el("DIV", "/wiki?relPath=a.md"))).toBe(false);
    expect(leavesToHref(keys({ metaKey: true }), el("A", null))).toBe(false);
    expect(leavesToHref(keys({ metaKey: true }), el("A", ""))).toBe(false);
    expect(leavesToHref(keys({ metaKey: true }), el("A", "#"))).toBe(false);
  });
});
