import { test, expect, describe } from "bun:test";
import {
  factcheckBadgeHtml,
  factcheckProgressHtml,
  factcheckVerdictChipsHtml,
  factcheckVerdictCounts,
} from "./sum-factcheck-render.ts";
import { docPanelHtml, DOC_PANEL_FACTCHECK_BTN_ID } from "./doc-panel.ts";

describe("progress", () => {
  test("pending claims show ⏳, finished ones their verdict, titles escaped", () => {
    const html = factcheckProgressHtml([
      { index: 1, title: "a <b>", verdict: "✅" },
      { index: 2, title: "c" },
    ]);
    expect(html).toContain("a &lt;b&gt;");
    expect(html).toMatch(/class="done"><span class="sum-fc-v">✅/);
    expect(html).toMatch(/class="pending"><span class="sum-fc-v">⏳/);
    expect(factcheckProgressHtml([])).toContain("Extracting claims");
  });
});
