import { test, expect } from "@playwright/test";

test.describe("Inspector panel", () => {

  test("renders user info after selecting a bot and thread", async ({ page }) => {
    await page.goto("/chat");

    // Wait for bot pills to load
    const botPills = page.locator(".bot-pill");
    const count = await botPills.count();
    if (count === 0) {
      test.skip(true, "No bots available — cannot test inspector");
      return;
    }

    // Click first bot
    await botPills.first().click();

    // Wait for threads to load (no longer showing "Select a bot" or "Loading…")
    await expect(page.locator("#threadList")).not.toContainText(/Select a bot|Loading/, {
      timeout: 5000,
    });

    // Select the first thread
    const threadItems = page.locator(".thread-item");
    const threadCount = await threadItems.count();
    if (threadCount === 0) {
      test.skip(true, "No threads available — cannot test inspector");
      return;
    }
    await threadItems.first().click();

    // Inspector should now show the user header
    const inspectorContent = page.locator("#inspectorContent");
    await expect(inspectorContent.locator(".ins-user-header")).toBeVisible({
      timeout: 5000,
    });

    // User name and ID should be rendered
    await expect(inspectorContent.locator(".ins-user-name")).toBeVisible();
    await expect(inspectorContent.locator(".ins-user-id")).toBeVisible();

    // Bot info row should show the selected bot name
    const botRow = inspectorContent.locator(".ins-info-row", { hasText: "Bot" });
    await expect(botRow).toBeVisible();

    // Thread info row should be present
    const threadRow = inspectorContent.locator(".ins-info-row", {
      hasText: "Thread",
    });
    await expect(threadRow).toBeVisible();

    // Status info row should be present
    const statusRow = inspectorContent.locator(".ins-info-row", {
      hasText: "Status",
    });
    await expect(statusRow).toBeVisible();
  });
});
