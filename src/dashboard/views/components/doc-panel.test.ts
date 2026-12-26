import { describe, test, expect } from "bun:test";
import {
  docPanelHtml,
  docPanelScript,
  DOC_PANEL_SHARE_BTN_ID,
  DOC_PANEL_DELETE_BTN_ID,
  DOC_PANEL_RERUN_BTN_ID,
  DOC_PANEL_RERUN_MENU_ID,
  DOC_PANEL_MORE_BTN_ID,
  DOC_PANEL_MORE_MENU_ID,
  DOC_PANEL_COPY_LINK_ID,
  DOC_PANEL_EXPORT_LINK_ID,
  DOC_PANEL_DISCOVER_BTN_ID,
} from "./doc-panel.ts";
import { MARKED_CDN_SCRIPT } from "./doc-panel.ts";

describe("docPanelHtml askFollowUp", () => {

  test("the shared opener seeds the follow-up href from the doc title", () => {
    const script = docPanelScript();
    expect(script).toContain("setFollowUpHref");
    expect(script).toContain("/research?q=");
  });

  test("a summary collection adds factcheck=<source>:<docId>; any other collection does not", () => {
    const el = { href: "" };
    const doc = { getElementById: () => el, addEventListener: () => {} };
    const setFollowUpHref = new Function("document", `${docPanelScript()}; return setFollowUpHref;`)(doc) as (
      title: string,
      collection?: string,
      docId?: string,
    ) => void;
    setFollowUpHref("A Talk", "x-articles", "tech/A: Talk.md");
    expect(el.href).toBe("/research?q=A%20Talk&factcheck=" + encodeURIComponent("x-article:tech/A: Talk.md"));
    setFollowUpHref("A Talk", "wiki", "concepts/a.md");
    expect(el.href).toBe("/research?q=A%20Talk");
    setFollowUpHref("A Talk", "toString", "x.md");
    expect(el.href).toBe("/research?q=A%20Talk");
  });
});

// A document's stored `url` is any scheme; "Open source" links only when
// isSafeLinkHref allows it (arch review 2026-11-16, F70).
describe("openDocPanel: the source link is gated", () => {
  async function open(webUrl: string, fetchedUrl: string): Promise<{ before: string; after: string }> {
    const els: Record<string, { innerHTML: string; textContent: string; href: string; classList: { add(): void; contains(): boolean }; focus(): void }> = {};
    const el = (id: string) =>
      (els[id] ??= { innerHTML: "", textContent: "", href: "", classList: { add() {}, contains: () => false }, focus() {} });
    const doc = { getElementById: el, addEventListener: () => {}, body: { style: {} } };
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const fetchStub = () =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "a/T.md", text: "x", url: fetchedUrl }) });
    const openDocPanel = new Function("document", "fetch", "esc", "marked", `${docPanelScript()}; return openDocPanel;`)(
      doc, fetchStub, (s: string) => String(s).replace(/"/g, "&quot;"), undefined,
    ) as (c: string, d: string, u: string) => void;
    openDocPanel("c", "a/T.md", webUrl);
    const before = els.docPanelLinks!.innerHTML;
    setTimeout(resolve, 10);
    await done;
    return { before, after: els.docPanelLinks!.innerHTML };
  }

  test("a javascript: url renders no link, before or after the fetch", async () => {
    const r = await open("javascript:window.__pwn=1", "javascript:window.__pwn=1");
    expect(r.before).toBe("");
    expect(r.after).toBe("");
  });

  test("an https url links, before and after the fetch", async () => {
    const r = await open("https://example.com/a", "https://example.com/b");
    expect(r.before).toContain('href="https://example.com/a"');
    expect(r.after).toContain('href="https://example.com/b"');
  });
});

/**
 * The flagless header, pinned byte for byte. /search, /research and chat call
 * `docPanelHtml()` with no arguments; every /summaries control is an opt-in
 * flag, and this string is what keeps a new flag from leaking into the others.
 */
const FLAGLESS_DOC_PANEL_HTML = `
  <div class="doc-overlay" id="docOverlay" onclick="if(event.target===this)closeDocPanel()">
    <div class="doc-panel">
      <div class="doc-panel-header">
        <button class="doc-panel-close" onclick="closeDocPanel()">&larr; Back</button>
        <span class="doc-panel-title" id="docPanelTitle"></span>
        <div class="doc-panel-links" id="docPanelLinks"></div>
      </div>
      <div class="doc-panel-body" id="docPanelBody"></div>
    </div>
  </div>`;

test("the flagless docPanelHtml() is byte-identical to the pinned golden string", () => {
  expect(docPanelHtml()).toBe(FLAGLESS_DOC_PANEL_HTML);
});
