/** The Watchers card's «Next Run», run from the page's own script text. */
import { test, expect } from "bun:test";
import { automationPanelScript } from "./automation-panel.ts";

const render = new Function(
  "document", "escapeHtml", "escapeAttr", "fmtHM", "formatInterval", "timeAgo",
  `${automationPanelScript()}; return renderWatcherDetailsTab;`,
)({ getElementById: () => ({ addEventListener() {} }) }, String, String, (h: number) => `${h}:00`, String, String) as (w: Record<string, unknown>) => string;

const nextRun = (w: Record<string, unknown>) =>
  render({ enabled: true, type: "news", intervalMs: 1, config: {}, ...w }).match(/Next Run<\/div><div class="detail-value">([^<]*)</)![1];

test("the card shows the start the server worked out", () => {
  const at = Date.now() + 86_400_000;
  expect(nextRun({ lastRunAt: 1, nextRunAt: at })).toBe(new Date(at).toLocaleString());
  expect(nextRun({ lastRunAt: 1, nextRunAt: Date.now() - 1 })).toBe("Due now");
  expect(nextRun({ lastRunAt: null, nextRunAt: Date.now() })).toBe("Pending");
});

test("a row that is switched off has no next start", () => {
  for (const at of [Date.now() - 1, Date.now() + 86_400_000]) {
    for (const lastRunAt of [1, null]) expect(nextRun({ enabled: false, lastRunAt, nextRunAt: at })).toBe("Switched off");
  }
});
