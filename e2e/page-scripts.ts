/**
 * Playwright's `test` for a spec that opens /status: the page's chart library comes from `node_modules`,
 * not from its CDN. The tag is a plain `<script src>`, so a slow CDN holds the page's load event until
 * the test's 30 s are over (CI run 52623543005, 2026-12-29: one navigation took 30.08 s).
 *
 * These are the bytes the CDN serves, and the page still checks their hash. A `page.route` of the spec's
 * own for the same address goes first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

const chart = path.resolve(import.meta.dirname, "../node_modules/chart.js");
const { version } = JSON.parse(readFileSync(path.join(chart, "package.json"), "utf8")) as { version: string };

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js@/, async (r) => {
      // Another version has another hash: the browser would refuse it, and the page would draw no chart without a word.
      if (!r.request().url().includes(`/chart.js@${version}/`)) throw new Error(`the page asks for ${r.request().url()}, and package.json has chart.js ${version}: bump both`);
      await r.fulfill({ path: path.join(chart, "dist/chart.umd.min.js"), contentType: "text/javascript", headers: { "access-control-allow-origin": "*" } });
    });
    await use(context);
  },
});
