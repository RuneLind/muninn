/**
 * The effort card's ARBEIDET line (D2–D4 in mimir
 * `plans/muninn-wiki-effort-line-and-page-chain`), on a seeded `.work-map.json`
 * and a stubbed provenance answer: the line in All with the card open and in
 * Overview folded with no cost; a click folds it, focus stays on it across a
 * repaint, and the state survives a reload and a `v` switch per lens; the cost
 * lands before or after the map, after a Stamp redraw, never on the wrong
 * page; partial and unreachable answers; a `no` wiki in Norwegian, an `en`
 * wiki in English; the effort page's own strip unchanged; the card's cost and
 * the strip's line from one answer (a failed refetch, a strip that throws).
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags; the server reads only the throwaway roots below.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { LINKS_NOT_ASKED } from "../src/wiki/provenance.ts";

const PORT = e2ePort("wiki-effort-line");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const NO = "e2e-el-no";
const EN = "e2e-el-en";
const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ddmm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

const sess = (n: number) => `claude-code:${String(n).repeat(8)}-0000-0000-0000-000000000000`;
const plan = (title: string, extra: string[] = []) =>
  ["---", `title: ${title}`, "type: plan", ...extra, "---", "", `${title} er en side i en syntetisk prøve.`, ""].join("\n");
const PAGES: Record<string, string> = {
  "plans/a.mdx": plan("Alfa", ["series: tur", "plan_status: shipped"]),
  "plans/b.mdx": plan("Beta", ["series: tur", "plan_status: blocked", `sessions: [${sess(1)}]`]),
  "plans/c.mdx": plan("Gamma", ["series: tur", "plan_status: in-flight", `sessions: [${sess(2)}, ${sess(3)}]`]),
  "plans/d.mdx": plan("Delta", [`sessions: [${sess(4)}]`]),
};

let MAP_RUN = 0;
let WORKED = "";
function mapJson(wiki: string): string {
  return JSON.stringify({
    version: 1, wiki, runAtMs: MAP_RUN, model: "test-model",
    coverage: { sessionsSinceMs: MAP_RUN - 8 * DAY, sessionsAsOfMs: MAP_RUN, touchWindowDays: 28, activePages: 3, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 100, metadataFilter: { degraded: false }, warnings: [] },
    summary: "", themes: [], loose: [],
    needsYou: [{ kind: "decision", title: "Godkjenn ⟦plans/b.mdx⟧", effort: "prod", why: "", action: "", pages: [] }],
    efforts: [
      {
        id: "prod", name: "Prod", aliases: [], oneLine: "Ut i drift, se ⟦plans/c.mdx⟧", state: "cooling",
        pages: [{ id: "plans/b.mdx", role: "plan" }, { id: "plans/c.mdx", role: "plan", derivedFrom: "plans/b.mdx" }, { id: "plans/d.mdx", role: "report" }],
        why: "", confidence: 0.9, next: "Rull ut ⟦plans/d.mdx⟧", related: [],
        daily: [{ day: isoDay(MAP_RUN - 12 * DAY), commits: 4, sessions: 0 }, { day: WORKED, commits: 3, sessions: 1 }],
      },
    ],
  });
}

/** A provenance payload: `n` sessions, `m` priced for `usd`, in `state`. */
function prov(n: number, m: number, usd: number, state: "ok" | "partial" | "unreachable" = "ok", extra: Record<string, unknown> = {}) {
  const chip = (i: number) => ({
    ref: sess(i), provider: "claude-code", id: `${i}`, title: null, host: null, first: null, last: null,
    cost: i < m ? usd / m : null, messages: null, model: null, delegatedCost: null, missing: false, unresolved: false, invalid: false,
  });
  return {
    provenance: {
      sessions: Array.from({ length: n }, (_, i) => chip(i)), ghosts: [], handoffs: [], stampable: false, jira: [], prs: [], merges: [],
      totalCost: usd, costedSessions: m,
      ledger: { asked: true, reachable: state !== "unreachable", partial: state === "partial", configured: true },
      mergesLedger: { asked: false, reachable: false, partial: false, truncated: false },
      links: LINKS_NOT_ASKED,
      ...extra,
    },
  };
}

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-el-"));
  MAP_RUN = Date.now() - 2 * 3_600_000;
  WORKED = isoDay(MAP_RUN - 2 * DAY);
  for (const [w, lang] of [[NO, "no"], [EN, "en"]] as const) {
    await mkdir(path.join(root, w, "plans"), { recursive: true });
    await writeFile(path.join(root, w, ".wiki-reader.json"), JSON.stringify({ language: lang }), "utf8");
    for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(root, w, rel), text, "utf8");
    await writeFile(path.join(root, w, ".work-map.json"), mapJson(w), "utf8");
  }
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${NO}=${path.join(root, NO)},${EN}=${path.join(root, EN)}`,
      WORK_MAP_WIKIS: `${NO},${EN}`,
    },
    stdio: "ignore",
    detached: true,
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${NO}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  if (root) await rm(root, { recursive: true, force: true });
});

type Answer = ReturnType<typeof prov> | "fail";
/** Answer the provenance GET per page; a page with a gate waits for it. */
async function stubProv(page: Page, answers: Record<string, Answer>, gates: Record<string, Promise<void>> = {}): Promise<void> {
  await page.route("**/api/wiki/page/provenance?**", async (route: Route) => {
    const rel = new URL(route.request().url()).searchParams.get("relPath") ?? "";
    await gates[rel];
    const a = answers[rel];
    if (!a || a === "fail") return route.fulfill({ status: 500, body: "{}" });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(a) });
  });
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

async function open(page: Page, rel: string, opts: { wiki?: string; lens?: "all" | "overview" } = {}): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`${BASE}/wiki?wiki=${opts.wiki ?? NO}&relPath=${encodeURIComponent(rel)}${opts.lens ? `&lens=${opts.lens}` : ""}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
}
const card = (page: Page) => page.locator(".wiki-article-head .wiki-effort-card");
const line = (page: Page) => card(page).locator(".wiki-hc-line");
const body = (page: Page) => card(page).locator(".wiki-hc-body");
const cost = (page: Page) => line(page).locator(".wiki-hc-cost");
const costText = (page: Page) => cost(page).locator(".wiki-hc-cost-text");
/** `v` from the page body, where the lens key is not refused. */
async function pressV(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("v");
}

test.describe("Wiki reader: the ARBEIDET line (D2–D4)", () => {
  test("1. All on a no wiki: the line opens the card with every count and the cost; the card's words are Norwegian", async ({ page }) => {
    await stubProv(page, { "plans/c.mdx": prov(7, 7, 157.67) });
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(costText(page)).toHaveText("$157.67 · 7 økter skrev siden");
    const text = (await line(page).innerText()).replace(/\s+/g, " ");
    expect(text).toContain(`ARBEIDET Prod · hviler · sist jobbet ${ddmm(WORKED)} · 3 sider ·`);
    expect(text).toContain("7 commits · 1 økt · ✋ 1 i innsatsen ·");
    // Folded until the reader opens it (D6 in muninn-wiki-page-made-for-reading): the line alone has the counts above.
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
    await line(page).click();
    await expect(line(page)).toHaveAttribute("aria-expanded", "true");
    await expect(line(page)).toHaveAttribute("aria-label", "Innsats: Prod");
    await expect(line(page).locator(".wiki-hc-spark i.sess")).toHaveCount(1);
    await expect(body(page)).toBeVisible();
    await expect(card(page).locator(".wiki-hc-needs")).toContainText("Trenger deg");
    await expect(card(page).locator(".wiki-ef-h")).toHaveText("Aktivitet, siste 28 dager");
    await expect(card(page).locator(".wiki-hc-foot")).toContainText("Arbeidskart fra");
    await expect(card(page).locator(".wiki-hc-you")).toHaveText("denne siden");
    await expect(card(page).locator(".wiki-series-continue")).toContainText("fortsett på:");
    // The provenance line speaks the wiki's language too.
    await expect(page.locator(".wiki-prov-cost")).toHaveText("de 7 øktene som skrev siden kostet $157.67 til sammen");
  });

  test("2. Overview: the line folded and without the cost; a click opens it; the state is kept per lens across a reload and `v`", async ({ page }) => {
    await stubProv(page, { "plans/c.mdx": prov(7, 7, 157.67) });
    await open(page, "plans/c.mdx", { lens: "overview" });
    await expect(line(page)).toBeVisible();
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
    await expect(page.locator(".wiki-prov-cost")).toBeAttached(); // the answer landed
    await expect(costText(page)).toBeAttached();
    await expect(costText(page)).toBeHidden();
    await line(page).click();
    await expect(line(page)).toHaveAttribute("aria-expanded", "true");
    await expect(body(page)).toBeVisible();
    // Opened in Overview, the series bar and «edit series» stay hidden.
    await expect(card(page).locator(".wiki-hc-series")).toBeHidden();
    await expect(card(page).locator(".wiki-hc-foot")).toBeVisible();
    await expect(card(page).locator(".wiki-hc-foot-edit [data-series-edit]")).toBeHidden();
    // Overview chosen on the switch (stored), so a reload opens in it and keeps the card open.
    await page.locator('button[data-lens="overview"]').click();
    await page.reload();
    await expect(page.locator(".wiki-article.lens-overview")).toBeAttached();
    await expect(line(page)).toHaveAttribute("aria-expanded", "true");
    await expect(body(page)).toBeVisible();
    // `v` to All: All's own state (folded by default), then open and fold it there.
    await pressV(page);
    await expect(page.locator(".wiki-article.lens-all")).toBeAttached();
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
    await line(page).click();
    await expect(line(page)).toHaveAttribute("aria-expanded", "true");
    await expect(costText(page)).toBeVisible();
    await expect(card(page).locator(".wiki-hc-series")).toBeVisible();
    await expect(card(page).locator(".wiki-hc-foot-edit [data-series-edit]")).toHaveText("rediger serie");
    await line(page).click();
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
    // Back to Overview: still open there; and to All again: still folded.
    await pressV(page);
    await expect(page.locator(".wiki-article.lens-overview")).toBeAttached();
    await expect(line(page)).toHaveAttribute("aria-expanded", "true");
    await expect(body(page)).toBeVisible();
    await pressV(page);
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
    await page.goto(`${BASE}/wiki?wiki=${NO}&relPath=plans%2Fc.mdx&lens=all`);
    await expect(line(page)).toHaveAttribute("aria-expanded", "false");
    await expect(body(page)).toBeHidden();
  });

  test("3. the cost lands after the map and before it; focus stays on the line across the repaint", async ({ page }) => {
    // After the map: the provenance answer waits.
    const p = gate();
    await stubProv(page, { "plans/c.mdx": prov(2, 2, 12.5) }, { "plans/c.mdx": p.wait });
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(line(page)).toBeVisible();
    await expect(cost(page)).toHaveCount(0);
    await line(page).focus();
    p.open();
    await expect(costText(page)).toHaveText("$12.50 · 2 økter skrev siden");
    expect(await page.evaluate(() => document.activeElement?.classList.contains("wiki-hc-line"))).toBe(true);

    // Before the map: a fresh page holds the map GET until the answer is in.
    const page2 = await page.context().newPage();
    const m = gate();
    let provDone = false;
    await page2.route("**/api/wiki/work-map?**", async (route) => {
      await m.wait;
      await route.continue();
    });
    await stubProv(page2, { "plans/c.mdx": prov(2, 2, 12.5) });
    page2.on("requestfinished", (r) => {
      if (r.url().includes("/api/wiki/page/provenance")) provDone = true;
    });
    await open(page2, "plans/c.mdx", { lens: "all" });
    await expect.poll(() => provDone).toBe(true);
    await expect(page2.locator(".wiki-prov-cost")).toBeAttached();
    await expect(card(page2)).toHaveCount(0);
    m.open();
    await expect(costText(page2)).toHaveText("$12.50 · 2 økter skrev siden");
    await page2.close();
  });

  test("4. a fast navigation never shows the previous page's cost", async ({ page }) => {
    const b = gate();
    await stubProv(page, { "plans/c.mdx": prov(2, 2, 12.5), "plans/b.mdx": prov(1, 1, 3) }, { "plans/b.mdx": b.wait });
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(costText(page)).toHaveText("$12.50 · 2 økter skrev siden");
    await line(page).click();
    await card(page).locator('.wiki-hc-go[data-series-go="plans/b.mdx"]').click();
    await expect(page.locator(".wiki-article-head h1")).toHaveText("Beta");
    await expect(line(page)).toBeVisible();
    await expect(cost(page)).toHaveCount(0);
    b.open();
    await expect(costText(page)).toHaveText("$3.00 · 1 økt skrev siden");
  });

  test("5. partial reads «≥ $X»; unreachable and a failed load show no cost", async ({ page }) => {
    await stubProv(page, { "plans/c.mdx": prov(3, 2, 9, "partial"), "plans/b.mdx": prov(1, 0, 0, "unreachable"), "plans/d.mdx": "fail" });
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(costText(page)).toHaveText("≥ $9.00 · 2 av 3 økter");
    await line(page).click();
    await card(page).locator('.wiki-hc-go[data-series-go="plans/b.mdx"]').click();
    await expect(page.locator(".wiki-prov-cost")).toContainText("claude-usage svarer ikke");
    await expect(cost(page)).toHaveCount(0);
    await card(page).locator('.wiki-hc-go[data-series-go="plans/d.mdx"]').click();
    await expect(page.locator(".wiki-prov-unavailable")).toBeVisible();
    await expect(line(page)).toBeVisible();
    await expect(cost(page)).toHaveCount(0);
  });

  test("6. a Stamp redraw repaints the cost", async ({ page }) => {
    const ghost = {
      ref: sess(9), provider: "claude-code", id: "9", title: null, host: null, first: null, last: null, cost: 4, messages: null, model: null,
      delegatedCost: null, missing: false, unresolved: false, invalid: false, ghost: { via: "pr", through: "#553", stampRef: sess(9) },
    };
    await stubProv(page, { "plans/c.mdx": prov(2, 2, 12.5, "ok", { ghosts: [ghost], stampable: true }) });
    await page.route("**/api/wiki/provenance/stamp", (route) =>
      route.fulfill({ contentType: "application/json", body: JSON.stringify(prov(3, 3, 16.5, "ok", { stampable: true })) }),
    );
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(costText(page)).toHaveText("$12.50 · 2 økter skrev siden");
    await page.locator("[data-prov-toggle]").click();
    await page.locator("[data-prov-stamp]").click();
    await expect(costText(page)).toHaveText("$16.50 · 3 økter skrev siden");
  });

  test("7. an en wiki speaks English, the effort page's strip is unchanged", async ({ page }) => {
    await stubProv(page, { "plans/c.mdx": prov(7, 7, 157.67) });
    await open(page, "plans/c.mdx", { wiki: EN, lens: "all" });
    await expect(costText(page)).toHaveText("$157.67 · the 7 sessions that wrote this page");
    const text = (await line(page).innerText()).replace(/\s+/g, " ");
    expect(text).toContain(`EFFORT Prod · cooling · last worked ${WORKED} · 3 pages ·`);
    expect(text).toContain("7 commits · 1 session · ✋ 1 in this effort ·");
    await expect(line(page)).toHaveAttribute("aria-label", "Effort: Prod");
    await expect(card(page).locator(".wiki-hc-needs")).toContainText("Needs you");
    await expect(card(page).locator(".wiki-ef-h")).toHaveText("Activity, last 28 days");
    await expect(page.locator(".wiki-prov-cost")).toHaveText("the 7 sessions that wrote this page cost $157.67 in total");
    // The effort page on the no wiki keeps its English strip, dates as written.
    await page.goto(`${BASE}/wiki?wiki=${NO}&effort=prod`);
    const strip = page.locator("#wikiEffortPage .wiki-ef-activity");
    await expect(strip.locator(".wiki-ef-h")).toHaveText("Activity, last 28 days");
    await expect(strip.locator(".wiki-ef-legend")).toContainText("Darker means more commits");
    await expect(strip.locator(".wiki-ef-strip-foot span").last()).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  });
  test("8. the card's cost is the strip's: a failed refetch keeps both", async ({ page }) => {
    // Stamp answers 200 with no block, so the strip refetches; that refetch
    // fails. The strip keeps its line (a real strip stays), so the card keeps
    // the cost read off it.
    const ghost = {
      ref: sess(9), provider: "claude-code", id: "9", title: null, host: null, first: null, last: null, cost: 4, messages: null, model: null,
      delegatedCost: null, missing: false, unresolved: false, invalid: false, ghost: { via: "pr", through: "#553", stampRef: sess(9) },
    };
    let gets = 0;
    await page.route("**/api/wiki/page/provenance?**", (route) =>
      ++gets === 1
        ? route.fulfill({ contentType: "application/json", body: JSON.stringify(prov(2, 2, 12.5, "ok", { ghosts: [ghost], stampable: true })) })
        : route.fulfill({ status: 500, body: "{}" }),
    );
    await page.route("**/api/wiki/provenance/stamp", (route) => route.fulfill({ contentType: "application/json", body: "{}" }));
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(costText(page)).toHaveText("$12.50 · 2 økter skrev siden");
    await page.locator("[data-prov-toggle]").click();
    const refetched = page.waitForResponse((r) => r.url().includes("/api/wiki/page/provenance") && r.status() === 500);
    await page.locator("[data-prov-stamp]").click();
    await refetched;
    await page.waitForTimeout(300);
    await expect(page.locator(".wiki-prov-cost")).toContainText("$12.50");
    await expect(costText(page)).toHaveText("$12.50 · 2 økter skrev siden");
  });

  test("9. the card's cost is the strip's: an answer the strip cannot render shows neither", async ({ page }) => {
    // `jira: null` throws in the Jira row: the placeholder becomes the failure
    // line, and the card shows no cost either.
    await stubProv(page, { "plans/c.mdx": prov(2, 2, 12.5, "ok", { jira: null }) });
    await open(page, "plans/c.mdx", { lens: "all" });
    await expect(page.locator(".wiki-prov-unavailable")).toHaveText("opphav ikke hentet · prøv igjen");
    await expect(line(page)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(cost(page)).toHaveCount(0);
  });

  test("10. `v` folds the card under a focused tree button: focus goes to the ARBEIDET line, not «Mer»", async ({ page }) => {
    await stubProv(page, { "plans/c.mdx": prov(2, 2, 12.5) });
    await open(page, "plans/c.mdx", { lens: "all" });
    await line(page).click();
    const go = card(page).locator('.wiki-hc-go[data-series-go="plans/b.mdx"]');
    await go.focus();
    expect(await page.evaluate(() => document.activeElement?.classList.contains("wiki-hc-go"))).toBe(true);
    await page.keyboard.press("v");
    await expect(page.locator(".wiki-article.lens-overview")).toBeAttached();
    await expect(body(page)).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement?.className ?? "")).toContain("wiki-hc-line");
  });
});
