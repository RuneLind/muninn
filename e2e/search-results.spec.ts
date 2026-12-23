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

/** Holds every search whose words are in `held` until the returned function answers it. */
async function holdSearches(page: Page, held: string[]): Promise<(query: string) => void> {
  const waiting = new Map<string, () => void>();
  await page.route("**/api/search/search?*", async (r) => {
    const query = new URL(r.request().url()).searchParams.get("q") ?? "";
    if (held.includes(query)) await new Promise<void>((done) => waiting.set(query, done));
    await r.fulfill({ json: { results: [{ title: `${query}.md`, collection: "alpha", relevance: 0.5, matchedChunks: [] }], reranked: true } }).catch(() => {});
  });
  return (query) => waiting.get(query)?.();
}

async function search(page: Page, query: string): Promise<void> {
  await page.fill("#searchInput", query);
  await page.press("#searchInput", "Enter");
}

test("Back during a search frees the button", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await holdSearches(page, ["older"]);
  const button = page.locator("#searchBtn");
  await page.goto("/search");
  await search(page, "older");
  await expect(button).toBeDisabled();
  await page.goBack();
  await expect(page.locator("#searchInput")).toHaveValue("");
  await expect(button).toBeEnabled();
  await expect(button).toHaveText("Search");
});

test("an older search neither frees the button nor shows its answer while a newer one runs", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  const answer = await holdSearches(page, ["older", "newer"]);
  const button = page.locator("#searchBtn");
  await page.goto("/search");
  await search(page, "older");
  await search(page, "newer");
  await expect(page).toHaveURL(/q=newer$/);
  answer("older");
  // Long enough for the older answer to reach the page.
  await page.waitForTimeout(300);
  await expect(button).toBeDisabled();
  await expect(page.locator("#results")).toHaveText("Searching knowledge base...");
  answer("newer");
  await expect(page.locator(".result-title")).toHaveText("newer");
  await expect(button).toBeEnabled();
});

test("a # link neither searches again nor clears what the reader typed", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?q=tide");
  await expect(page.locator(".result-card")).toHaveCount(2);
  await page.fill("#searchInput", "half typed");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL(/#section$/);
  await page.goBack();
  await expect(page).toHaveURL(/\?q=tide$/);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
  expect(asked).toHaveLength(1);
});

test("a # link on a page with no search keeps what the reader typed", async ({ page }) => {
  await stubHuginn(page, { reranked: true });
  await page.goto("/search");
  await page.fill("#searchInput", "half typed");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL(/#section$/);
  await page.waitForTimeout(200);
  await expect(page.locator("#searchInput")).toHaveValue("half typed");
});

test("the same search in another encoding adds no history entry", async ({ page }) => {
  const asked = await stubHuginn(page, { reranked: true });
  await page.goto("/search?limit=10&q=tide%20time");
  await expect(page.locator(".result-card")).toHaveCount(2);
  const entries = await page.evaluate(() => history.length);
  await page.press("#searchInput", "Enter");
  await expect.poll(() => asked.length).toBe(2);
  expect(await page.evaluate(() => history.length)).toBe(entries);
});
