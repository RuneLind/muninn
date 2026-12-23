import { test, expect, type Page } from "@playwright/test";

/**
 * `/search`: what a result says about its document, and a search that lives in the address bar.
 *
 * A unit test covers the title and the facts line. This proves the inline page script uses them, escapes them, and
 * that reload, Back and an emptied search work, which only a browser shows. Huginn is stubbed with `page.route`, on
 * the shared 3011 server.
 */
const ROWS = [
  {
    title: "2026-11-07-tides.mdx", collection: "alpha", relevance: 0.75, confidenceBand: "medium", matchedChunks: [{ content: "Neap tide", relevance: 0.75 }],
    metadata: { title: "Tides <b>for</b> agents", date: "2026-07-05", author: "Berit Quay" },
  },
  { title: "Harbour notes.md", collection: "beta", relevance: 0.6, confidenceBand: "medium", matchedChunks: [{ content: "Quay", relevance: 0.6 }], metadata: {} },
];

async function stubHuginn(page: Page, { reranked }: { reranked: boolean }): Promise<string[]> {
  const asked: string[] = [];
  await page.route("**/api/search/health", (r) => r.fulfill({ json: { status: "ok" } }));
  await page.route("**/api/search/collections", (r) =>
    r.fulfill({ json: { collections: [{ name: "alpha", document_count: 1 }, { name: "beta", document_count: 1 }] } }),
  );
  await page.route("**/api/search/search?*", (r) => {
    const url = new URL(r.request().url());
    asked.push(url.search);
    const collection = url.searchParams.get("collection");
    return r.fulfill({ json: { results: ROWS.filter((x) => !collection || x.collection === collection), reranked } });
  });
  return asked;
}

test("a result shows its own title, date, author and collection", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  const cards = page.locator(".result-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator(".result-title")).toHaveText("Tides <b>for</b> agents");
  await expect(cards.nth(0).locator(".result-facts")).toHaveText("2026-07-05 · Berit Quay");
  await expect(cards.nth(0)).toContainText("alpha");
  await expect(cards.nth(1).locator(".result-title")).toHaveText("Harbour notes");
  await expect(cards.nth(1).locator(".result-facts")).toHaveCount(0);
  // The bar is the score itself, so the last row is not drawn as empty.
  await expect(cards.nth(1).locator(".chunk-score-fill").first()).toHaveAttribute("style", "width:60%");
});

test("no score is shown when huginn did not rerank", async ({ page }) => {
  await stubHuginn(page, { reranked: false });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#results")).not.toContainText("0.75");
  await expect(page.locator("#results .chunk-score-bar")).toHaveCount(0);
});

test("a search survives a reload, and Back returns to the one before", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search");
  const empty = await page.locator("#results").innerText();
  await expect(page.locator("#filterCollection option")).toHaveCount(3);

  await page.fill("#searchInput", "tide & time");
  await page.press("#searchInput", "Enter");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.selectOption("#filterCollection", "beta");
  await page.selectOption("#filterLimit", "25");
  await page.press("#searchInput", "Enter");
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(page).toHaveURL(/\/search\?q=tide\+%26\+time&collection=beta&limit=25$/);

  await page.reload();
  await expect(page.locator(".result-card")).toHaveCount(1);
  await expect(page.locator("#searchInput")).toHaveValue("tide & time");
  await expect(page.locator("#filterCollection")).toHaveValue("beta");
  await expect(page.locator("#filterLimit")).toHaveValue("25");
  expect(new URLSearchParams(asked.at(-1)).get("collection")).toBe("beta");

  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(2);
  await expect(page.locator("#filterCollection")).toHaveValue("");
  await page.goBack();
  await expect(page.locator(".result-card")).toHaveCount(0);
  await expect(page.locator("#searchInput")).toHaveValue("");
  expect(await page.locator("#results").innerText()).toBe(empty);
});
