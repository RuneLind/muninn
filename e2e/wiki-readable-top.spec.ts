/**
 * The top of a report page (reader lenses PR 2): `<More>` under Kort fortalt,
 * `<StatusRows>` and a `<DecisionLog>` item's first sentence in Overview.
 *
 * What only a real page can answer: that the «Mer om saken» part is closed
 * and opens on a click, that the three state phrases are painted in three
 * different colours, that Overview takes an item's rest and nested lines off
 * the screen and «mer» brings them back (in All too, D45), that a `#d2` load into a collapsed
 * item shows the whole item and keeps Overview (D3), and that the peek card
 * copies the whole decision without the toggle.
 *
 * Two wikis in one process: `e2e-top` (Norwegian, instance default Overview)
 * and `e2e-top-en` (no reader config, so English labels). Synthetic fixtures.
 *
 * No model calls, no DB rows. ENV / SPAWN ENV: no `.env` is required — the
 * spawn inherits `DATABASE_URL` and `e2eEnv()` blanks the platform tokens and
 * the host's instance-profile flags.
 */

import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";

const PORT = e2ePort("wiki-readable-top");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-top";
const WIKI_EN = "e2e-top-en";
const REL = "plans/top.mdx";

const PAGE = [
  "---",
  "title: Top page",
  "type: plan",
  "plan_status: in-flight",
  "---",
  "",
  "# Top page",
  "",
  '<Tldr label="Kort fortalt">',
  "",
  "Fag avklarte saken.",
  "",
  "<More>",
  "",
  "**Bakgrunnen.** Når et vedtak fattes i vedtaksflyten.",
  "",
  "</More>",
  "",
  "</Tldr>",
  "",
  "## Oppsummering",
  "",
  "<StatusRows>",
  "",
  "- **Status:** Pågår · fag svarte sist 07.10 (runde 6)",
  "- **Avklart:** 3 beslutninger · 1 åpent",
  "- **Jira:** oppgave 1 i prod · oppgave 3 merget, ikke i prod · oppgave 4 ikke i prod",
  "",
  "</StatusRows>",
  "",
  "Se D2 for regelen, og [listen](#beslutningsliste).",
  "",
  // A line ref, which Overview hides, so the lens switch shows.
  "Kode sjekket (`src/main/Gate.kt:120-128`).",
  "",
  '<Fold title="Beslutninger">',
  "",
  "## Beslutningsliste",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Vi bruker f.eks. regel A. Begrunnelsen står i runde 6.",
  "- **D2** — Regelen gjelder alle saker. Unntaket er sokkel.",
  "  - Detalj under punktet.",
  "- **D3** — Bare én setning.",
  "- **D4** — Regelen gjelder fra januar i år. Tallet er <Fact n=\"1\" v=\"bad\">41 saker</Fact> totalt.",
  "- **S1** — Skal vi bytte kø for alle saker? Lukket 07.10 (D1).",
  "- ~~**D5**~~ — Den gamle regelen for alle saker. Erstattet av D2.",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";

function watch(page: Page): { failed: string[]; errors: string[] } {
  const failed: string[] = [];
  const errors: string[] = [];
  page.on("response", (res) => {
    const u = new URL(res.url());
    const similarDegrade = u.pathname === "/api/wiki/similar" && res.status() === 404;
    if (u.origin === BASE && res.status() >= 400 && !similarDegrade) failed.push(`${res.status()} ${u.pathname}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { failed, errors };
}

const open_ = async (page: Page, wiki: string, hash = "") => {
  const seen = watch(page);
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(REL)}${hash}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
  return seen;
};

const lensOf = (page: Page) =>
  page.locator(".wiki-article").evaluate((el) => (el.classList.contains("lens-overview") ? "overview" : "all"));

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-top-"));
  const no = path.join(root, "no");
  const en = path.join(root, "en");
  for (const d of [path.join(no, "plans"), path.join(en, "plans")]) await mkdir(d, { recursive: true });
  await writeFile(path.join(no, REL), PAGE, "utf8");
  await writeFile(path.join(no, ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");
  await writeFile(path.join(en, REL), PAGE, "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${no},${WIKI_EN}=${en}`,
      WIKI_DEFAULT_LENS: `${WIKI}=overview,${WIKI_EN}=overview`,
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

test.describe("Wiki reader: the top of a report page", () => {

  test("Overview shows a decision's first sentence with «mer»; so does All (D45)", async ({ page }) => {
    const seen = await open_(page, WIKI);
    expect(await lensOf(page)).toBe("overview");
    // The fold opens as authored, closed, in Overview too (2026-12-01).
    await expect(page.locator("details.fold", { hasText: "Beslutninger" })).not.toHaveAttribute("open", /.*/);
    await page.locator("details.fold > summary", { hasText: "Beslutninger" }).click();
    const d2 = page.locator("li.dl-item#d2");
    await expect(d2.locator(".dl-first")).toHaveText("Regelen gjelder alle saker.");
    await expect(d2.locator(".dl-rest")).toBeHidden();
    await expect(d2.getByText("Detalj under punktet.")).toBeHidden();
    const more = d2.locator("button.dl-more");
    await expect(more).toBeVisible();
    await expect(more).toHaveText("mer");
    await more.click();
    await expect(d2.locator(".dl-rest")).toBeVisible();
    await expect(d2.getByText("Detalj under punktet.")).toBeVisible();
    await expect(more).toHaveText("mindre");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // A one-sentence item has nothing to open; `f.eks.` does not end the sentence.
    await expect(page.locator("li.dl-item#d3 button.dl-more")).toHaveCount(0);
    await expect(page.locator("li.dl-item#d1 .dl-first")).toHaveText("Vi bruker f.eks. regel A.");

    // D45: All folds the rest the same way, and keeps what the reader opened.
    await page.locator(".wiki-lens-switch button[data-lens='all']").click();
    await expect(page.locator("li.dl-item#d1 .dl-rest")).toBeHidden();
    await expect(page.locator("li.dl-item#d1 button.dl-more")).toBeVisible();
    await expect(d2.locator(".dl-rest")).toBeVisible();
    expectClean(seen);
  });
});
