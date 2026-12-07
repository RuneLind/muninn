import { describe, expect, test } from "bun:test";
import { approveButtonFor, approveButtonHtml, singleDriftNote } from "./wiki-gardener-drift.ts";

// Fix round 2 batch 2: the single card builds its Approve from the row here,
// so the browser cannot lock a drifted row by its own argument construction.
describe("approveButtonFor", () => {
  test("the fact-check lock disables Approve", () => {
    const html = approveButtonFor({ factcheck: { needsRedraft: true }, drifted: null });
    expect(html).toContain("data-fc-locked");
    expect(html).toContain("disabled");
  });
  // Finding 31: a listing that could not read the fact-checks marks the card
  // unknown, and an unknown lock is not an open one.
  test("an unknown fact-check state locks Approve, and says why", () => {
    const html = approveButtonFor({ factcheck: null, factcheckUnknown: true, drifted: null });
    expect(html).toContain("data-fc-locked");
    expect(html).toContain("disabled");
    expect(html).toContain("could not be read");
  });
  test("the gate's single card calls it with the row and nothing else", async () => {
    const src = await Bun.file(new URL("./wiki-gardener-browser.ts", import.meta.url)).text();
    expect(src).toContain("html += approveButtonFor(p);");
    expect(src).not.toContain("approveButtonHtml");
  });
});
