/**
 * /logs just after midnight in Oslo: the day it calls today is the day the log files are named by, the local one.
 * For one hour in winter and two in summer the UTC day is still yesterday. A browser with a clock and a time zone
 * is what a unit test lacks. The page is the shared server's, its answers are made up.
 */
import { expect, test } from "@playwright/test";

test.use({ timezoneId: "Europe/Oslo" });

for (const [season, now, today, yesterday] of [
  ["winter", "2026-12-29T23:30:00Z", "2026-12-30", "2026-12-29"],
  ["summer", "2026-07-01T22:30:00Z", "2026-07-02", "2026-07-01"],
] as const) {
  test(`at half past midnight in ${season}, today is the new day and can be followed`, async ({ page }) => {
    const tails: string[] = [];
    await page.route((u) => u.pathname === "/api/logs/dates", (r) => r.fulfill({ json: { dates: [today, yesterday] } }));
    await page.route((u) => u.pathname === "/api/logs", (r) => r.fulfill({ json: { entries: [{ ts: now, level: "info", category: "harbour", message: "The ferry is in" }] } }));
    await page.route((u) => u.pathname === "/api/logs/tail", (r) => {
      tails.push(new URL(r.request().url()).searchParams.get("date")!);
      return r.fulfill({ json: { entries: [] } });
    });
    await page.clock.install({ time: new Date(now) });
    await page.goto("/logs");
    await expect(page.locator("#dateSelect option")).toHaveText([`${today} (today)`, yesterday]);
    const tail = page.locator("#liveTail");
    await expect(page.locator(".log-row").first()).toBeVisible();
    await expect(tail).toBeEnabled();
    await tail.evaluate((e) => (e as HTMLInputElement).click());
    await page.clock.runFor(6000);
    await expect.poll(() => tails).toEqual([today]);
    await page.locator("#dateSelect").selectOption(yesterday);
    await expect(tail).toBeDisabled();
  });
}
