/**
 * The fag quiz in the reader (plan muninn-fag-quiz, P1), on the pod's shape:
 * `bun run preview:role`'s env (`MUNINN_PROFILE=nais`, `local` auth at role
 * `user`) with `--role-keys fag,utvikler` for a wiki with no `roleKeys` and
 * `--quiz-bank` pointing at a synthetic bank beside the wiki, never in it.
 *
 * Two muninns: a `fag` member and a colleague in no group (the role `none`).
 * What a unit test cannot see: the server's filter reaching the view through
 * the read slice's zone, the rail's «Quiz» link, `?quiz=1` entering the pane,
 * Kontroll only for the group member, the key only after an answer, the
 * verdict buttons drawn (not saved in P1), and Øv's score surviving a reload
 * in localStorage (D7).
 *
 * Synthetic wiki, bank and idents only. No model calls; no DB rows written.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags (`WIKI_QUIZ_BANKS` included); `previewRoleEnv` sets back what it needs.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { makePreviewBotsDir, previewRoleEnv } from "../scripts/preview-role.ts";
import { parseBankFile } from "../src/wiki/quiz/bank.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../src/test/quiz-fixture.ts";

const FAG_PORT = e2ePort("wiki-quiz/fag");
const NONE_PORT = e2ePort("wiki-quiz/none");
const FAG_BASE = `http://127.0.0.1:${FAG_PORT}`;
const NONE_BASE = `http://127.0.0.1:${NONE_PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-quiz";

const servers: ChildProcess[] = [];
let base = "";
let botsDir = "";

async function waitUp(url: string): Promise<void> {
  const deadline = Date.now() + 40_000;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`muninn did not start: ${url}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-quiz-"));
  const root = path.join(base, "wiki");
  const bank = path.join(base, "quiz");
  await mkdir(path.join(root, "concepts"), { recursive: true });
  await mkdir(bank, { recursive: true });
  await writeFile(path.join(root, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE, "utf8");
  await writeFile(path.join(root, "index.md"), "# Index\n\n- [[Harbour fees]]\n", "utf8");
  const hash = parseBankFile("h.md", quizBankFile([quizBlock({ id: "x" })])).questions[0]!.hash;
  await writeFile(
    path.join(bank, "harbour.md"),
    quizBankFile([
      quizBlock({ id: "confirmed", confirmedHash: hash, question: "Which fee does a ferry pay for a four-hour stay?" }),
      quizBlock({ id: "draft", question: "Which fee does a cargo ship pay?" }),
      quizBlock({ id: "decide", fagDecides: true, question: "Should a ferry ever pay no fee?" }),
    ]),
    "utf8",
  );
  botsDir = makePreviewBotsDir();
  const env = (role: string, port: number) => ({
    ...process.env,
    ...e2eEnv(),
    ...previewRoleEnv({ role, wiki: WIKI, root, roleKeys: ["fag", "utvikler"], port, botsDir, quizBank: bank }),
  });
  servers.push(
    spawn("bun", ["run", "src/index.ts"], { cwd: REPO_ROOT, env: env("fag", FAG_PORT), stdio: "ignore" }),
    spawn("bun", ["run", "src/index.ts"], { cwd: REPO_ROOT, env: env("none", NONE_PORT), stdio: "ignore" }),
  );
  await Promise.all([waitUp(`${FAG_BASE}/api/live`), waitUp(`${NONE_BASE}/api/live`)]);
});

test.afterAll(async () => {
  for (const s of servers) s.kill("SIGTERM");
  for (const d of [base, botsDir]) if (d) await rm(d, { recursive: true, force: true });
});

const items = (page: Page) => page.locator("#wikiQuizPage .wiki-quiz-list > li");

test("a fag member: the rail's Quiz link opens Kontroll; answer first, then the key and the verdict buttons", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}`);
  const link = page.locator("#wikiList .wiki-quiz-rail-link");
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  await expect(page.locator('[data-quiz-mode="kontroll"]')).toHaveAttribute("aria-pressed", "true");
  await expect(items(page)).toHaveCount(3);
  await expect(page.locator('#wikiQuizPage .wiki-quiz-card [data-quiz-status="confirmed"]')).toBeVisible();
  // The key is hidden until an answer.
  await expect(page.locator(".wiki-quiz-opt.right")).toHaveCount(0);
  await expect(page.locator("[data-quiz-verdict]")).toHaveCount(0);
  await page.locator('[data-quiz-pick="0"]').click();
  await expect(page.locator(".wiki-quiz-opt.right")).toHaveText(/short-stay fee/);
  await expect(page.locator(".wiki-quiz-opt.wrong")).toHaveCount(1);
  await expect(page.locator("[data-quiz-verdict]")).toHaveCount(4);
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(page.locator('[data-quiz-verdict="stemmer"]')).toHaveAttribute("aria-pressed", "true");
  // The fag-decides question asks for a pick and a comment, no verdict.
  await items(page).nth(2).locator("button").click();
  await expect(page.locator(".wiki-quiz-ask")).toBeVisible();
  await page.locator('[data-quiz-pick="1"]').click();
  await expect(page.locator("[data-quiz-verdict]")).toHaveCount(0);
  await expect(page.locator("[data-quiz-comment]")).toBeVisible();
  // Øv holds the confirmed question only.
  await page.locator('[data-quiz-mode="ov"]').click();
  await expect(items(page)).toHaveCount(1);
});

test("a colleague in no group: only the confirmed question, no Kontroll, and the score survives a reload", async ({ page }) => {
  const res = await fetch(`${NONE_BASE}/api/wiki/quiz?wiki=${WIKI}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { groups: string[]; questions: { id: string }[] };
  expect(body.groups).toEqual([]);
  expect(body.questions.map((q) => q.id)).toEqual(["confirmed"]);

  await page.goto(`${NONE_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await expect(page.locator("#wikiList .wiki-quiz-rail-link")).toHaveAttribute("aria-current", "page");
  await expect(items(page)).toHaveCount(1);
  await expect(page.locator("[data-quiz-mode]")).toHaveCount(0);
  await expect(page.locator("[data-quiz-status]")).toHaveCount(0);
  await page.locator('[data-quiz-pick="1"]').click();
  await expect(page.locator(".wiki-quiz-verdict.ok")).toHaveText("Right.");
  await page.reload();
  await expect(page.locator(".wiki-quiz-verdict.ok")).toHaveText("Right.");
  await page.locator('[data-quiz-step="1"]').click();
  await expect(page.locator('[data-quiz-summary="ov"] h2')).toHaveText("1 of 1 right");
});

test("the bank stays beside the wiki: its text is in no page payload", async () => {
  const listing = await (await fetch(`${NONE_BASE}/api/wiki/pages?wiki=${WIKI}`)).text();
  expect(listing).not.toContain("cargo ship");
  expect(listing).not.toContain(path.join(base, "quiz"));
  expect(JSON.parse(listing).quiz).toBe(true);
  // The bank file is still there for the quiz to read.
  expect(await readFile(path.join(base, "quiz", "harbour.md"), "utf8")).toContain("cargo ship");
});

test("going home from the quiz drops `?quiz=1`, pushes one entry, and Back returns to the quiz", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await expect(items(page)).toHaveCount(3);
  const before = await page.evaluate(() => history.length);
  await page.locator("body").press("h");
  await expect(page.locator("#wikiQuizPage")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("quiz")).toBe(false);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  // The rail's Quiz link pushes the quiz again, and Back from there is the overview.
  await page.locator("#wikiList .wiki-quiz-rail-link").click();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  await page.goBack();
  await expect(page.locator("#wikiQuizPage")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("quiz")).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  await expect(items(page)).toHaveCount(3);
});

test("the page links in the quiz navigate in-app: Kontroll's verdict survives «Rests on» and Back; the summary's links too", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await page.evaluate(() => ((window as unknown as { __kept: number }).__kept = 1));
  await page.locator('[data-quiz-pick="0"]').click();
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await page.locator(".wiki-quiz-src li", { hasText: "Rests on" }).locator("a").click();
  await expect(page).toHaveURL(/relPath=concepts%2FHarbour(%20|\+)fees\.md/);
  await expect(page.locator("#articleWrap h1")).toHaveText("Harbour fees");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  await page.goBack();
  await expect(page.locator('[data-quiz-verdict="stemmer"]')).toHaveAttribute("aria-pressed", "true");
  // Øv's summary: «Read these pages» after a wrong answer.
  await page.locator('[data-quiz-mode="ov"]').click();
  await page.locator('[data-quiz-pick="0"]').click();
  await page.locator('[data-quiz-step="1"]').click();
  await page.locator('[data-quiz-summary="ov"] li a').click();
  await expect(page.locator("#articleWrap h1")).toHaveText("Harbour fees");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
});
