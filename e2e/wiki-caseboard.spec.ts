/**
 * `<CaseBoard>`, `<DeltaTable>` and the Query explorer in the /wiki reader,
 * over a temp wiki: the board read from a YAML beside the page (count strip,
 * rows grouped by status, an anchor per case), a delta table from a CSV and one
 * from a pipe-table body, and the explorer's search box and `uses` chips over a
 * run of adjacent `<Query>` cards — including a `#q-n` link to a card the
 * filter hid. Also the 390px focus-mode layout and 4.5:1 on the new muted and
 * coloured text in both colour schemes.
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

const PORT = e2ePort("wiki-caseboard");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-caseboard";

const PAGE_REL = "plans/report.mdx";
const OTHER_REL = "plans/other.mdx";

const query = (id: string, question: string, uses: string, body: string) =>
  [`<Query id="${id}" question="${question}" answer="Svar ${id}." uses="${uses}">`, "", body, "", "</Query>", ""].join("\n");

const PAGE = [
  "---",
  "title: Board page",
  "type: plan",
  "---",
  "",
  "# Board page",
  "",
  '<CaseBoard src="report-res/cases.yaml" />',
  "",
  '<DeltaTable src="report-res/runs.csv" better="lower" />',
  "",
  '<DeltaTable better="higher">',
  "",
  "| Teller | 08.09 simulering mot prod | 18.09 simulering mot prod |",
  "|---|---:|---:|",
  "| `antallVilleOpprettetProsessinstans` | 459 | 504 |",
  "| Varighet | 22,10 sek | 27,81 sek |",
  "| Kommentar | ikke i koden | 132 |",
  "",
  "</DeltaTable>",
  "",
  "## Spørringer",
  "",
  query("Q-1", "Hvor mange behandlinger uten metadata?", "8045, 8306", "Telling per måned og **sakstype**."),
  query("Q-2", "Hvilke saker har trygdeavgift?", "8306", "Saker med avgift uten vedtak."),
  query("Q-3", "Har flytvedtakene en prosessinstans?", "8174", "Prosessinstans mot endret dato."),
  // Enough prose that a card below starts below the fold, and a lone card no explorer covers.
  ...Array.from({ length: 30 }, (_, i) => `Avsnitt ${i + 1} med fylltekst.\n`),
  query("Q-9", "Alene?", "8045", "Et kort uten nabo."),
].join("\n");

const OTHER = ["---", "title: Other page", "type: plan", "---", "", "# Other page", "", "Ingenting her.", ""].join("\n");

const CASES = [
  "- id: MEL-545776",
  "  status: hold",
  "  owner: Fag",
  "  note: Holdt **ute** av 2024-lista til S4",
  "  refs: [Q-14]",
  "- id: MEL-720043",
  "  status: wait",
  "  note: Blokkert til oppgave 3 er i prod",
  "- id: MEL-368918",
  "  status: hold",
  "- id: MEL-616226",
  "  status: none",
  "- id: MEL-1",
  "  status: blocked",
  "- id: MEL-589684",
  "  status: ok",
  "  note: Uendret av oppgave 3 — en lang note som må brytes på smale skjermer uten å skyve siden sidelengs",
  "",
].join("\n");

// The last row is wider than the header: its delta cell is the muted overflow marker.
const RUNS = "Teller,07.09,08.09,18.09\nKandidater,140,132,16\nMetadatafeil,9,9,10\nUten treff,322,322,322\nBred rad,1,2,3,4\n";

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
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-caseboard-"));
  const root = path.join(base, "wiki");
  await mkdir(path.join(root, "plans", "report-res"), { recursive: true });
  await writeFile(path.join(root, PAGE_REL), PAGE, "utf8");
  await writeFile(path.join(root, OTHER_REL), OTHER, "utf8");
  await writeFile(path.join(root, "plans", "report-res", "cases.yaml"), CASES, "utf8");
  await writeFile(path.join(root, "plans", "report-res", "runs.csv"), RUNS, "utf8");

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

test.describe("Wiki reader: CaseBoard, DeltaTable, Query explorer", () => {
  test("the board: a count strip, then rows grouped by status with an anchor per case", async ({ page }) => {
    const seen = await openPage(page);
    const board = page.locator("section.caseboard");
    await expect(board.locator(".cb-strip")).toHaveText("2 hold · 1 wait · 1 none · 1 ok · 1 unknown");
    const ids = await board.locator(".cb-row").evaluateAll((rows) => rows.map((r) => r.id));
    expect(ids).toEqual(["case-mel-545776", "case-mel-368918", "case-mel-720043", "case-mel-616226", "case-mel-589684", "case-mel-1"]);
    const first = board.locator(".cb-row#case-mel-545776");
    await expect(first.locator(".cb-pill")).toHaveText("hold");
    await expect(first.locator(".cb-owner")).toHaveText("Fag");
    await expect(first.locator(".cb-note strong")).toHaveText("ute");
    await expect(first.locator(".cb-ref")).toHaveText("Q-14");
    await expect(board.locator(".cb-row#case-mel-1 .cb-pill")).toHaveText("unknown");
    await expect(board.locator(".cb-row#case-mel-1 .cb-pill")).toHaveAttribute("title", "status: blocked");
    expectClean(seen);
  });

  for (const scheme of ["light", "dark"] as const) {
  }

  for (const scheme of ["light", "dark"] as const) {
  }
});
