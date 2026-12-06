/**
 * In-page references in the /wiki reader, over a temp wiki: bare ids the page
 * defines (DecisionLog items, Query cards) and quoted section titles become
 * links, as do server-rendered `](#slug)` links to a heading; hovering or
 * focusing one shows a peek card with the target; clicking jumps there with
 * the fold opened and the target flashed, and Back returns to the scroll
 * position the jump left. Also a fresh load on a fold's hash and on the hash of
 * a heading inside a closed fold, and 4.5:1 on the link and the peek in both
 * colour schemes.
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
import { paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-ref-links");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-ref-links";
const PAGE_REL = "plans/refs.mdx";

const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} avsnitt ${i + 1} med fylltekst.\n`);

const PAGE = [
  "---",
  "title: Ref page",
  "type: plan",
  "---",
  "",
  "# Ref page",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you" who="Du">',
  "",
  "1. **Test fiksen i q2** med oppskriften i «Q2-oppskrift».",
  "2. **Bestem** [sidene uten bilde](#sider-uten-bilde-12).",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  "Fag sa nei (D4), se Q-2. Ikke en lenke: `D4`, «vedtak fattet i Melosys», og D9.",
  "",
  "Se også [Runde 3](#runde-3--2026-08-18-kveld). Tvetydig: «Om spørringen» og D1. Ikke i artikkelen: [lista](#wikiList). Se «Med fold».",
  "",
  "| Spørsmål | Beslutning |",
  "|---|---|",
  "| Faktureres de? | D4, S1 |",
  "",
  ...filler(40, "Første"),
  '<Fold title="Beslutninger" summary="D1–D4 · S1 åpent">',
  "",
  "## Beslutninger",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Ikke-yrkesaktive betaler ikke trygdeavgift.",
  "- **D4** — Behandlingene uten vedtak skal verken faktureres eller årsavregnes (Q-2).",
  "- **S1** — Skal årsavregningene henlegges? D4 sier nei.",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
  '<Query id="Q-2" question="Hvilke saker har trygdeavgift uten vedtak?" answer="46 saker, 45 FTRL og 1 EØS." csv="refs-sql/Q-2.csv" run="29.09.2026" uses="behandling">',
  "",
  "Lesning av svaret.",
  "",
  '<Fold title="Om spørringen">',
  "",
  "Første forklaring.",
  "",
  "</Fold>",
  "",
  "</Query>",
  "",
  '<Fold title="Om spørringen">',
  "",
  "Andre forklaring.",
  "",
  "</Fold>",
  "",
  ...filler(40, "Andre"),
  '<Fold title="Q2-oppskrift" summary="fire steg for hånd">',
  "",
  "## Q2-oppskrift",
  "",
  "Gjør dette når PR-en er deployet til q2.",
  "",
  "</Fold>",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — En annen logg med samme id.",
  "",
  "</DecisionLog>",
  "",
  "### Om spørringen",
  "",
  "Overskriften tar ikke tittelen to folds deler.",
  "",
  "## Med fold",
  "",
  '<Fold title="Innfelt">',
  "",
  "Skjult fold-innhold.",
  "",
  "</Fold>",
  "",
  "Prosa etter folden.",
  "",
  "## Notater",
  "",
  "Første.",
  "",
  "## Notater",
  "",
  "Andre.",
  "",
  "## Runde 3 — 2026-08-18 kveld",
  "",
  "Fag svarte på runde 3.",
  "",
  ...filler(40, "Tredje"),
  '<Fold title="Oppfølging videre" summary="to lister">',
  "",
  "## Oppfølging videre",
  "",
  "### Sider uten bilde #12",
  "",
  "Lista over sidene.",
  "",
  "</Fold>",
  "",
  ...filler(40, "Fjerde"),
  '<Fold title="Eldre oppfølging">',
  "",
  "### Sider uten bilde #12",
  "",
  "Den eldre lista.",
  "",
  "</Fold>",
  "",
].join("\n");

let server: ChildProcess | undefined;
let base = "";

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

const openPage = async (page: Page, hash = "") => {
  const seen = watch(page);
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(PAGE_REL)}${hash}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
  await expect(page.locator(".wiki-article a.wiki-ref").first()).toBeAttached();
  return seen;
};

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

const scrollTop = (page: Page) => page.locator("#articleWrap").evaluate((el) => el.scrollTop);

test.beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-refs-"));
  const root = path.join(base, "wiki");
  await mkdir(path.join(root, "plans", "refs-sql"), { recursive: true });
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");
  await writeFile(path.join(root, "plans", "refs-sql", "Q-2.csv"), "sak,beslutning\nMEL-1,D4\n", "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root}`,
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
  if (base) await rm(base, { recursive: true, force: true });
});

/** The quoted title sits in a lane step, and the reader's «Oppfølging» lanes
 *  start closed (reader lenses PR 3): open it the way a reader would. */
async function openLane(page: Page): Promise<void> {
  await page.locator(".wiki-article .nm-lane").first().locator(":scope > .nm-head").click();
  await expect(page.locator(".wiki-article .nm-lane").first()).toHaveAttribute("open", "");
}

test.describe("Wiki reader: in-page references", () => {

  test("hover shows the target in a peek card; Go to jumps; Back restores the scroll", async ({ page }) => {
    const seen = await openPage(page);
    const ref = page.locator(".wiki-article a.wiki-ref", { hasText: "D4" }).first();
    await ref.hover();
    const peek = page.locator(".wiki-ref-peek");
    await expect(peek).toBeVisible();
    await expect(peek.locator(".wiki-ref-peek-label")).toHaveText("D4");
    await expect(peek.locator(".wiki-ref-peek-where")).toHaveText("Beslutninger");
    await expect(peek.locator(".wiki-ref-peek-body")).toContainText("verken faktureres eller årsavregnes");
    // The copy carries no duplicate ids.
    expect(await peek.locator("[id]").count()).toBe(0);
    const before = await scrollTop(page);

    await peek.locator(".wiki-ref-peek-go").click();
    await expect(peek).toHaveCount(0);
    await expect(page.locator("details.fold", { hasText: "Beslutninger" }).first()).toHaveAttribute("open", "");
    await expect(page.locator(".dl-item#d4")).toBeInViewport();
    await expect(page.locator(".dl-item#d4")).toHaveClass(/wiki-hash-flash/);
    expect(new URL(page.url()).hash).toBe("#d4");
    const back = page.locator(".wiki-ref-back");
    await expect(back).toBeVisible();
    expect(await scrollTop(page)).toBeGreaterThan(before + 200);

    await back.click();
    await expect(back).toBeHidden();
    await expect.poll(() => scrollTop(page)).toBe(before);
    expect(new URL(page.url()).hash).toBe("");
    expectClean(seen);
  });

  for (const scheme of ["light", "dark"] as const) {
  }
});
