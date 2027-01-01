/**
 * /research in a browser that remembers no bot opens on the one the server names first, not on the folder the disk
 * gave first. The page's script is a string with no unit harness. The page is the shared server's, its list is made up.
 */
import { expect, test } from "@playwright/test";

for (const [what, remembered, opensOn] of [
  ["nothing remembered", null, "main"],
  ["a bot that is gone", "gone", "main"],
  ["a bot that is here", "trial", "trial"],
] as const) {
  test(`/research opens on ${opensOn} with ${what}`, async ({ page }) => {
    await page.addInitScript((bot) => { if (bot) localStorage.setItem("muninn-selected-bot", bot); }, remembered);
    await page.route((u) => u.pathname === "/api/research/bots", (r) => r.fulfill({ json: { bots: [{ name: "trial" }, { name: "main" }], firstBot: "main" } }));
    await page.goto("/research");
    await expect(page.locator(".bot-pill.active")).toHaveText([opensOn === "main" ? "Main" : "Trial"]);
  });
}
