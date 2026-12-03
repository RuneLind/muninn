import { describe, expect, test } from "bun:test";
import { SL_UPDATED_CLASS, statusLineHtml } from "./wiki-quiet-header.ts";

const now = new Date(2026, 11, 3, 12);

describe("statusLineHtml's date", () => {
  // A page's listing, as the reader passes it: `created` is on it.
  const created: { updated?: string; created: string } = { created: "2026-05-04" };
  const both = { created: "2026-02-01", updated: "2026-03-14" };
  test("a page with only `created` has no date item: a creation is no update", () => {
    expect(statusLineHtml(created, "no", now)).not.toContain(SL_UPDATED_CLASS);
    expect(statusLineHtml(created, "en", now)).not.toContain(SL_UPDATED_CLASS);
  });
  test("`updated` is the date item, its hover text the value as written", () => {
    const html = statusLineHtml(both, "no", now);
    expect(html).toContain(`<span class="${SL_UPDATED_CLASS}" title="2026-03-14">oppdatert 14.03</span>`);
  });
});
