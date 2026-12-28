import type { BrowserContext, ConsoleMessage } from "@playwright/test";
import { MERMAID_CDN_URL } from "../src/dashboard/views/components/wiki-mermaid.ts";

/**
 * Says that the script which draws diagrams did not load. It comes from a host outside, so its
 * outage is not the page's error. What the script itself writes, or a wrong `integrity`, is not one.
 */
export const isCdnOutage = (m: ConsoleMessage): boolean =>
  /^(Failed to load resource|Access to script at)/.test(m.text()) && `${m.text()} ${m.location().url}`.includes(MERMAID_CDN_URL);

/** Stands in for that script: every `X[Text]` of a drawing, with its `click X "address"`. */
const DRAWS = `mermaid = { initialize() {}, async render(id, source) {
  const nodes = [...new Map([...source.matchAll(/(\\w+)\\[([^\\]]+)\\]/g)].map((m) => [m[1], m[2]]))];
  return { svg: '<svg id="' + id + '" xmlns:xlink="http://www.w3.org/1999/xlink" width="100%" style="max-width: ' + nodes.length * 130 + 'px" viewBox="0 0 ' + nodes.length * 130 + ' 67">' + nodes.map(([name, text], i) => {
    const node = '<g class="node" transform="translate(' + (i * 130 + 10) + ', 8)"><rect width="110" height="51"></rect><text x="20" y="30" style="font-size: 14px">' + text + "</text></g>";
    const to = new RegExp("click " + name + ' "([^"]+)"').exec(source);
    return to ? '<a xlink:href="' + to[1] + '">' + node + "</a>" : node;
  }).join("") + "</svg>" };
} };`;
/** Diagrams are drawn without that host: for a test that asks whether a page's diagram is there, not how the real script draws it. */
export async function drawWithoutTheNet(context: BrowserContext): Promise<void> {
  // The browser runs only the real script's bytes while the page names their hash.
  await context.addInitScript(() => Object.defineProperty(HTMLScriptElement.prototype, "integrity", { set() {} }));
  await context.route(MERMAID_CDN_URL, (r) => r.fulfill({ body: DRAWS, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" } }));
}
