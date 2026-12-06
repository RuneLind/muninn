/**
 * `/summaries` COMPOSITION — the four things about mounting the share dialog on a
 * second page that only the rendered document can see.
 *
 * The dialog's own behaviour is `wiki-share-dialog.test.ts` + the two e2e specs.
 * What is asserted here is the wiring those cannot reach cheaply, and every one
 * of them fails silently in a browser rather than loudly anywhere:
 *
 *   1. The 📤 button is actually rendered (the `docPanelHtml({share:true})` flag).
 *   2. The stylesheet is rendered SERVER-side — the standalone bundle tree-shakes
 *      `shareDialogStyles()` (pinned from the other side in
 *      `share-dialog-client.test.ts`), so without this the dialog ships
 *      transparent and unpositioned.
 *   3. The z-index override is present — the dialog ships 59/60 for /wiki, which
 *      has no overlay, and this page's doc panel is a 1000.
 *   4. **Exactly one copy of the dialog module.** A page must reach it EITHER by
 *      import OR through the bundle, never both: two copies is two module states,
 *      two document-listener registrations, and a Generate button rendering from
 *      one while writing to the other.
 */

import { test, expect, describe, beforeAll } from "bun:test";
import { renderSummariesPage } from "./summaries-page.ts";
import { themeTokenStyles } from "./shared-styles.ts";
import { DOC_PANEL_SHARE_BTN_ID, DOC_PANEL_DELETE_BTN_ID, DOC_PANEL_EXPORT_LINK_ID } from "./components/doc-panel.ts";
import { SHARE_DIALOG_ID } from "./components/wiki-share-dialog.ts";
import { VIMEO_MAX_DURATION_SEC } from "../../vimeo/limits.ts";
import { sumJobCardScript } from "./components/sum-job-card.ts";

let html = "";
// One render for the whole file: it runs a real `Bun.build` for each bundled
// client script.
beforeAll(async () => {
  html = await renderSummariesPage();
}, 60_000);

/**
 * Same guard as `/models`: a template-literal escape slip (`\\n` written as `\n`
 * inside the page script) emits a RAW newline into a JS string, and the browser
 * drops the WHOLE block — every renderer on the page dead behind a 200 and a
 * green string-assertion suite. Measured on this page: the Delete confirm
 * message did exactly that on its first draft. `new Function` parses without
 * executing, which is the check the browser performs.
 */
test("every inline script on /summaries parses as JavaScript", () => {
  const blocks = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1] as string,
  );
  expect(blocks.length).toBeGreaterThanOrEqual(3);
  expect(blocks.join("").length).toBeGreaterThan(10_000);
  const failures: string[] = [];
  blocks.forEach((body, i) => {
    try {
      new Function(body);
    } catch (err) {
      failures.push(`block ${i}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  expect(failures).toEqual([]);
});

function tokenMap(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(m[1] ?? "", (m[2] ?? "").trim());
  return out;
}

/** `var(--x[, fallback])` resolved against a palette, as a browser would:
 *  the token when defined, else the fallback. */
function resolveColor(value: string, tokens: Map<string, string>): string {
  const m = /^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/.exec(value);
  if (!m) return value;
  const v = tokens.get(m[1] ?? "") ?? m[2]?.trim() ?? "";
  return v.startsWith("var(") ? resolveColor(v, tokens) : v;
}

function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
    expect(full).toMatch(/^[0-9a-f]{6}$/i);
    const [r, g, bl] = [0, 2, 4]
      .map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}
