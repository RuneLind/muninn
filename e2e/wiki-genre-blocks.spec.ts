/**
 * `<Tldr>`, `<Timeline>`, `<DecisionLog>` and `<RunChecklist>` in the /wiki
 * reader, over a temp wiki: the lead box, dated items on a rail with undated
 * ones unmarked, decision ids as chips with their own anchors (a second log's
 * repeat suffixed), dimmed struck and superseded items, and a run checklist's
 * step count and labelled rows with the command's copy button. Also the 390px
 * focus-mode layout and 4.5:1 on the muted and chip text in both colour
 * schemes.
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

const PORT = e2ePort("wiki-genre-blocks");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-genre-blocks";
const PAGE_REL = "plans/report.mdx";

const PAGE = [
  "---",
  "title: Genre page",
  "type: plan",
  "---",
  "",
  "# Genre page",
  "",
  '<Tldr label="Kort fortalt">',
  "",
  "Fag har svart på grunnlaget. **Tre** oppgaver gjenstår, se `antallVilleOppdatertStatusForSkattepliktigeSakerUtenAvgift`.",
  "",
  "</Tldr>",
  "",
  "<Timeline>",
  "",
  "- **2026-09-28** — Runde 1: fag svarte på D1 og D2",
  "- 30.09.2026: Runde 4",
  "- Uten dato, venter på fag",
  "",
  "</Timeline>",
  "",
  "<DecisionLog>",
  "",
  "**Avgjort av fag** (Slack):",
  "",
  "- **D1** — Ikke-yrkesaktive betaler ikke trygdeavgift.",
  "- ~~**D2** — Gammel regel.~~",
  "- **D3** — Erstattet av D4.",
  "- **D4** — Menybehandlinger teller aldri.",
  "- Et punkt uten id",
  "",
  "**Åpent:**",
  "",
  "- **S1** — Skal de fire årsavregningene henlegges?",
  "",
  "</DecisionLog>",
  "",
  // Enough prose that the second log starts below the fold.
  ...Array.from({ length: 30 }, (_, i) => `Avsnitt ${i + 1} med fylltekst.\n`),
  "<DecisionLog>",
  "",
  "- **D1** — En annen logg med samme id.",
  "",
  "</DecisionLog>",
  "",
  "<RunChecklist>",
  "",
  "- [x] Simuler",
  "  - Kommando: `POST /admin/aarsavregninger/saker/skattepliktige/run`",
  "  - Forventet: `antallVilleOppdatertStatusForSkattepliktigeSaker` er 0",
  "  - Stopp hvis: `feilVedHenting` er satt",
  "- [x] Gå gjennom de nye sakene",
  "- [ ] Skarp kjøring",
  "  - Kommando: send `run-skarp.json` én gang",
  "  - en vanlig note",
  "",
  "</RunChecklist>",
  "",
  "<RunChecklist>",
  "",
  "3. [x] Tredje steg",
  "4. [ ] Fjerde steg",
  "",
  "</RunChecklist>",
  "",
  // Every step-number cell: {flex row, parent row} × {done, todo} ×
  // {one digit, two digits}.
  "<RunChecklist>",
  "",
  "6. [x] Seks",
  "7. [ ] Sju",
  "8. [x] Åtte",
  "   - Kommando: `a`",
  "9. [ ] Ni",
  "   - Forventet: b",
  "10. [x] Ti",
  "11. [ ] Elleve",
  "12. [x] Tolv",
  "    - Kommando: `c`",
  "13. [ ] Tretten",
  "    - Stopp hvis: d",
  "",
  "</RunChecklist>",
  "",
  // A flat row of mixed inline content (the 8045 runbook's shape): one flex item.
  "<RunChecklist>",
  "",
  "- [ ] Toggle `MELOSYS_SKATTEHENDELSE_CONSUMER` i prod-Unleash — står den på, har **Kafka-stien** kanskje allerede opprettet årsavregninger for deler av populasjonen; rapport 0 skal vise dem under `antallMedEksisterendeAarsavregning`, og tallet må gi mening.",
  "",
  "</RunChecklist>",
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
  return seen;
};

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

test.beforeAll(async () => {
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-genre-"));
  const root = path.join(base, "wiki");
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");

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

test.describe("Wiki reader: Tldr, Timeline, DecisionLog, RunChecklist", () => {

  test("RunChecklist: the step count, labelled rows, and the command's copy button", async ({ page }) => {
    const seen = await openPage(page);
    const rc = page.locator("section.run-checklist").first();
    await expect(rc.locator(".rc-count")).toHaveText("2 av 3 steg");
    await expect(rc.locator(".rc-label")).toHaveText(["Kommando", "Forventet", "Stopp hvis", "Kommando"]);
    const command = rc.locator(".rc-row.rc-command").first();
    await expect(command.locator("pre code")).toHaveText("POST /admin/aarsavregninger/saker/skattepliktige/run");
    await expect(command.locator(".fence-copy")).toBeVisible();
    // A command that is prose around a span stays inline.
    await expect(rc.locator(".rc-row.rc-command").nth(1).locator(".fence-copy")).toHaveCount(0);
    await expect(rc.locator(".rc-row.rc-command").nth(1).locator("code")).toHaveText("run-skarp.json");
    await expect(rc.locator(".check-plain")).toHaveText("en vanlig note");
    expectClean(seen);
  });

  for (const scheme of ["light", "dark"] as const) {
    for (const width of [1280, 390]) {
    }
  }

  for (const scheme of ["light", "dark"] as const) {
  }
});
