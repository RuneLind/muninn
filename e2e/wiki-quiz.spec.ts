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
 * verdict buttons, and Øv's score surviving a reload in localStorage (D7).
 * P2: one verdict round trip — a `feil` saved from the browser (its comment
 * refused, since the preview has no scanner on `nais`), shown again after a
 * reload, and the question gone from the other colleague's Øv.
 *
 * Synthetic wiki, bank and idents only. No model calls. The verdict rows go
 * into the `_test` database under this spec's wiki name and are deleted before
 * and after the run.
 *
 * SPAWN ENV: `e2eEnv()` blanks the platform tokens and the instance-profile
 * flags (`WIKI_QUIZ_BANKS` included); `previewRoleEnv` sets back what it needs.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";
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
let sql: postgres.Sql | undefined;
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
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  // A test database set up before P2 has no verdict table: the migration is idempotent.
  await sql.unsafe(readFileSync(path.join(REPO_ROOT, "db/migrations/096-wiki-quiz-verdicts.sql"), "utf8"));
  await sql`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI}`;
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
      // Drafts for the utvikler group. They raise the role user's save rate (twice
      // the bank's question count per 10 minutes) above the saves this spec makes
      // (16 with the follow-ups and D13, counted at takeSaveSlot). Since D12 a member of
      // any group sees them in Kontroll too, after the three above (KONTROLL).
      // D14: their own topic, and two Confluence statuses, so the two groupings order them differently.
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
        quizBlock({ id: `dev${n}`, audience: "utvikler", question: `Which table holds fee ${n}?`, topic: "Tables", confluenceStatus: n <= 4 ? "stemmer" : "ikke omtalt" }),
      ),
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
  if (sql) await sql`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI}`;
  await sql?.end();
  for (const d of [base, botsDir]) if (d) await rm(d, { recursive: true, force: true });
});

const items = (page: Page) => page.locator("#wikiQuizPage .wiki-quiz-list > li");
/** A group member's Kontroll: all 11 questions, whatever their audience (D12).
 *  D14 groups it; by Tema the order is decide (0) | Harbour: confirmed (1),
 *  draft (2) | Tables: dev1–dev8 (3–10), and only the current question's group is open. */
const KONTROLL = 11;
/** Open list item `n`, opening its group first when it is closed. */
async function goTo(page: Page, n: number): Promise<void> {
  const li = items(page).nth(n);
  const group = li.locator("xpath=ancestor::details[1]");
  // `evaluate` waits for the list to render; `isVisible` would answer before it.
  if (!(await group.evaluate((d) => (d as HTMLDetailsElement).open))) await group.locator("> summary").click();
  await li.locator("button").click();
}
const focusMode = (page: Page) => page.locator(".wiki-layout.focus-mode");
/** Answer the question on screen. P7: one this viewer has judged before (the GET's `mine`, or
 *  a pick kept in this browser) already shows its key with the options locked: nothing to click. */
async function answerIfOpen(p: Page): Promise<boolean> {
  const first = p.locator('[data-quiz-pick="0"]');
  if (!(await first.isEnabled())) return false;
  await first.click();
  return true;
}

test("a fag member: the rail's Quiz link opens Kontroll; answer first, then the key and the verdict buttons", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}`);
  const link = page.locator("#wikiList .wiki-quiz-rail-link");
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  // D14: the rail link opens the quiz full page.
  await expect(focusMode(page)).toHaveCount(1);
  await expect(page.locator('[data-quiz-mode="kontroll"]')).toHaveAttribute("aria-pressed", "true");
  await expect(items(page)).toHaveCount(KONTROLL);
  await goTo(page, 1);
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
  // The fag-decides question asks for a pick and a comment; its only verdict is «usikker» (D17).
  await goTo(page, 0);
  await expect(page.locator(".wiki-quiz-ask")).toBeVisible();
  await page.locator('[data-quiz-pick="1"]').click();
  await expect(page.locator("[data-quiz-verdict]")).toHaveCount(1);
  await expect(page.locator('[data-quiz-verdict="usikker"]')).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("[data-quiz-comment]")).toBeVisible();
  // Øv holds the confirmed question and, for a member, the 9 drafts with a key (D14).
  await page.locator('[data-quiz-mode="ov"]').click();
  await expect(items(page)).toHaveCount(10);
  await page.locator("[data-quiz-drafts]").uncheck();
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
  // D14 changes nothing here but the full page (D6): no drafts toggle, marker or note.
  await expect(page.locator("[data-quiz-drafts], [data-quiz-drafts-marker], [data-quiz-draft-note], [data-quiz-group-by]")).toHaveCount(0);
  await expect(focusMode(page)).toHaveCount(1);
  await page.locator('[data-quiz-pick="1"]').click();
  await expect(page.locator(".wiki-quiz-verdict.ok")).toHaveText("Right.");
  await page.reload();
  await expect(page.locator(".wiki-quiz-verdict.ok")).toHaveText("Right.");
  await page.locator('[data-quiz-step="1"]').click();
  await expect(page.locator('[data-quiz-summary="ov"] h2')).toHaveText("1 of 1 right");
});

// D14 (no verdict saved here): Kontroll in groups with «Grupper etter», drafts in Øv, the quiz full page.
test("D14: the quiz opens full page; Kontroll is grouped and the grouping persists; a member's Øv takes in the drafts", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await expect(items(page)).toHaveCount(KONTROLL);
  await expect(focusMode(page)).toHaveCount(1);
  await expect(page.locator("#wikiList")).toBeHidden();
  const groups = page.locator("#wikiQuizPage details.wiki-quiz-group");
  const summaries = groups.locator("> summary");
  await expect(summaries.locator(".gname")).toHaveText(["Fag must decide", "Harbour", "Tables"]);
  // The first two depend on what earlier tests saved; no test before this one touches Tables.
  await expect(summaries.locator(".gcount")).toHaveText([/^[01]\/1$/, /^[0-2]\/2$/, "0/8"]);
  // P7 opens at the first question this viewer has not judged, which depends on earlier tests:
  // one group open, the one holding the question on screen.
  await expect(page.locator("#wikiQuizPage details.wiki-quiz-group[open]")).toHaveCount(1);
  // Esc leaves focus mode, and a repaint (a group opened) does not bring it back.
  await page.locator("body").press("Escape");
  await expect(focusMode(page)).toHaveCount(0);
  await goTo(page, 3);
  await expect(page.locator(".wiki-quiz-card h2")).toHaveText("Which table holds fee 1?");
  await expect(page.locator(".wiki-quiz-card .pos")).toHaveText("4 of 11");
  await expect(focusMode(page)).toHaveCount(0);
  // Hva som trengs: the same question, at its place in the new order, focus on the select.
  await page.locator("[data-quiz-group-by]").focus();
  await page.locator("[data-quiz-group-by]").selectOption("behov");
  await expect(summaries.locator(".gname")).toHaveText(["Fag must decide", "Confluence is outdated", "Not in Confluence", "Agrees with Confluence"]);
  await expect(page.locator(".wiki-quiz-card h2")).toHaveText("Which table holds fee 1?");
  await expect(page.locator(".wiki-quiz-card .pos")).toHaveText("8 of 11");
  await expect(page.locator("[data-quiz-group-by]")).toBeFocused();
  await expect(page.locator("#wikiQuizPage details.wiki-quiz-group[open] .wiki-quiz-list .topic").first()).toHaveText("Tables");
  // Neste follows the grouped order: dev1 is followed by dev2 in «stemmer».
  await page.locator('[data-quiz-step="1"]').click();
  await expect(page.locator(".wiki-quiz-card h2")).toHaveText("Which table holds fee 2?");
  await page.reload();
  await expect(page.locator("[data-quiz-group-by]")).toHaveValue("behov");
  await expect(focusMode(page)).toHaveCount(1);

  // Øv: the confirmed question and the drafts, each draft marked; the toggle off is today's Øv, and persists.
  await page.locator('[data-quiz-mode="ov"]').click();
  await expect(page.locator('[data-quiz-mode="ov"] [data-quiz-drafts-marker]')).toHaveText("drafts");
  await expect(page.locator("[data-quiz-drafts]")).toBeChecked();
  await expect(page.locator(".wiki-quiz-drafts")).toHaveText("Include drafts (9)");
  await expect(items(page)).toHaveCount(10);
  await expect(page.locator("[data-quiz-draft-note]")).toHaveCount(0);
  await page.locator('[data-quiz-step="1"]').click();
  await expect(page.locator("[data-quiz-draft-note]")).toHaveText("Draft. Fag has not checked the key yet, so it may change.");
  // An Øv answer on a draft never reaches the server.
  let posted = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/wiki/quiz/verdict")) posted++;
  });
  await page.locator('[data-quiz-pick="0"]').click();
  await expect(page.locator(".wiki-quiz-verdict")).toBeVisible();
  expect(posted).toBe(0);
  const scores = await page.evaluate((w) => [localStorage.getItem(`muninn.wiki.quiz.${w}`), localStorage.getItem(`muninn.wiki.quizDraftScore.${w}`)], WIKI);
  expect(scores[0]).toBeNull();
  expect(Object.keys(JSON.parse(scores[1] ?? "{}"))).toHaveLength(1);
  await page.locator("[data-quiz-drafts]").uncheck();
  await expect(items(page)).toHaveCount(1);
  await expect(page.locator("[data-quiz-drafts-marker]")).toHaveCount(0);
  await page.reload();
  await page.locator('[data-quiz-mode="ov"]').click();
  await expect(items(page)).toHaveCount(1);
  await expect(page.locator("[data-quiz-drafts]")).not.toBeChecked();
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
  await expect(items(page)).toHaveCount(KONTROLL);
  const before = await page.evaluate(() => history.length);
  await page.locator("body").press("h");
  await expect(page.locator("#wikiQuizPage")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("quiz")).toBe(false);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  // The rail's Quiz link pushes the quiz again, and Back from there is the overview.
  // Focus mode survives in-page navigation (wiki-panes.ts): leave it to reach the rail.
  await page.locator("body").press("Escape");
  await page.locator("#wikiList .wiki-quiz-rail-link").click();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  await page.goBack();
  await expect(page.locator("#wikiQuizPage")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("quiz")).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]quiz=1/);
  await expect(items(page)).toHaveCount(KONTROLL);
});

test("the page links in the quiz navigate in-app: Kontroll's verdict survives «Rests on» and Back; the summary's links too", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await page.evaluate(() => ((window as unknown as { __kept: number }).__kept = 1));
  await goTo(page, 1);
  await answerIfOpen(page);
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await page.locator(".wiki-quiz-src li", { hasText: "Rests on" }).locator("a").click();
  await expect(page).toHaveURL(/relPath=concepts%2FHarbour(%20|\+)fees\.md/);
  await expect(page.locator("#articleWrap h1")).toHaveText("Harbour fees");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  await page.goBack();
  await expect(page.locator('[data-quiz-verdict="stemmer"]')).toHaveAttribute("aria-pressed", "true");
  // Øv's summary: «Read these pages» after a wrong answer, in the confirmed round.
  await page.locator('[data-quiz-mode="ov"]').click();
  await page.locator("[data-quiz-drafts]").uncheck();
  await page.locator('[data-quiz-pick="0"]').click();
  await page.locator('[data-quiz-step="1"]').click();
  await page.locator('[data-quiz-summary="ov"] li a').click();
  await expect(page.locator("#articleWrap h1")).toHaveText("Harbour fees");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
});

test("batch 2: a stale tab's comment save does not replace another tab's newer verdict", async ({ browser }) => {
  const ctx = await browser.newContext();
  const [a, b] = [await ctx.newPage(), await ctx.newPage()];
  const openDraft = async (p: Page) => {
    await p.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
    await goTo(p, 2);
    await expect(p.locator(".wiki-quiz-card h2")).toHaveText("Which fee does a cargo ship pay?");
    await answerIfOpen(p);
  };
  const draftRow = async () =>
    (await sql!`SELECT verdict, revision FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'draft'`).map((r) => [r.verdict, r.revision]);
  await openDraft(a);
  await a.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(a.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  // Tab B loads after A's save and objects.
  await openDraft(b);
  await b.locator('[data-quiz-verdict="feil"]').click();
  await expect.poll(draftRow).toEqual([["feil", 2]]);
  // Tab A, still showing its stemmer, saves a comment.
  await a.locator("[data-quiz-comment]").fill("Only for ships over 50 m.");
  // From the keyboard (batch 5): focus stays in the comment box once the button is gone.
  await a.locator("[data-quiz-save]").press("Enter");
  await expect(a.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "stale");
  await expect(a.locator("[data-quiz-comment]")).toBeFocused();
  await expect(a.locator("[data-quiz-save-state]")).toContainText("changed in another tab");
  await expect(a.locator('[data-quiz-verdict="feil"]')).toHaveAttribute("aria-pressed", "true");
  expect(await draftRow()).toEqual([["feil", 2]]);
  await ctx.close();
});

test("batch 2: a «fag must decide» pick is changed in Kontroll, and the stored pick follows", async ({ page }) => {
  const pickRow = async () => (await sql!`SELECT picked_option FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide'`).map((r) => r.picked_option);
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await goTo(page, 0);
  await expect(page.locator(".wiki-quiz-ask")).toBeVisible();
  await page.locator('[data-quiz-pick="0"]').click();
  await expect.poll(pickRow).toEqual([0]);
  await expect(page.locator('[data-quiz-pick="1"]')).toBeEnabled();
  await page.locator('[data-quiz-pick="1"]').click();
  await expect.poll(pickRow).toEqual([1]);
  await expect(page.locator('[data-quiz-pick="1"]')).toHaveAttribute("aria-pressed", "true");
});

// P8b (D17): the case before the pick, and «usikker» with no pick.
test("P8b: a «fag must decide» card shows its case before the pick; «usikker» saves with no pick, comes back, and a pick replaces it", async ({ page }) => {
  const decideRow = async () =>
    (await sql!`SELECT verdict, picked_option, revision FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide' AND author_key <> 'user:other-test'`).map((r) => [r.verdict, r.picked_option, r.revision]);
  await sql!`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide'`;
  // Another member's pick is stored: D13 keeps it out of sight until the viewer's own verdict.
  const member = (await (await fetch(`${FAG_BASE}/api/wiki/quiz?wiki=${WIKI}`)).json()) as { questions: { id: string; hash: string }[] };
  const hash = member.questions.find((q) => q.id === "decide")!.hash;
  await sql!`INSERT INTO wiki_quiz_verdicts (wiki, bank_file, question_id, question_hash, verdict, picked_option, comment, author_key, author_user_id, author_nav_ident, author_name)
    VALUES (${WIKI}, 'harbour.md', 'decide', ${hash}, 'usikker', 2, '', 'user:other-test', 'other-test', 'X900009', 'Other Test')`;
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await goTo(page, 0);
  const card = page.locator("#wikiQuizPage .wiki-quiz-card");
  // Before any pick: the explanation, the Confluence note and the sources, the options still open.
  await expect(card.locator(".wiki-quiz-explain")).toContainText("Cargo ships always pay the full fee.");
  await expect(card.locator(".wiki-quiz-cstat")).toContainText("The older page predates the short-stay rule.");
  await expect(card.locator(".wiki-quiz-src a", { hasText: "Port tariff" })).toBeVisible();
  await expect(page.locator('[data-quiz-pick][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator("[data-quiz-others]")).toHaveCount(0);
  // «Usikker» with no pick: stored as usikker, no option.
  await page.locator('[data-quiz-verdict="usikker"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  await expect.poll(decideRow).toEqual([["usikker", null, 1]]);
  // Now the viewer has a verdict: the other member's pick shows.
  await expect(page.locator("[data-quiz-others]")).toContainText("No fee");
  // Back after a reload: «usikker» pressed, no option pressed.
  await page.reload();
  await goTo(page, 0);
  await expect(page.locator('[data-quiz-verdict="usikker"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-quiz-pick][aria-pressed="true"]')).toHaveCount(0);
  // A pick replaces it on the same row, and «usikker» lets go of the pick again.
  await page.locator('[data-quiz-pick="1"]').click();
  await expect.poll(decideRow).toEqual([["usikker", 1, 2]]);
  await expect(page.locator('[data-quiz-verdict="usikker"]')).toHaveAttribute("aria-pressed", "false");
  await page.locator('[data-quiz-verdict="usikker"]').click();
  await expect.poll(decideRow).toEqual([["usikker", null, 3]]);
  await expect(page.locator('[data-quiz-pick][aria-pressed="true"]')).toHaveCount(0);
  await sql!`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide'`;
});

// Save-protocol follow-ups. K2u/I6: after a network error the pressed verdict
// sends again; whatever the server then holds, the reply corrects the tab.
test("follow-up K2u: after a lost verdict request, the stored verdict pressed again is posted", async ({ page }) => {
  const draftRow = async () =>
    (await sql!`SELECT verdict, revision FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'draft'`).map((r) => [r.verdict, r.revision]);
  const before = await draftRow();
  expect(before).toEqual([["feil", 2]]);
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await goTo(page, 2);
  await answerIfOpen(page);
  await expect(page.locator('[data-quiz-verdict="feil"]')).toHaveAttribute("aria-pressed", "true");
  const verdictPost = () => page.waitForRequest((r) => r.url().endsWith("/api/wiki/quiz/verdict") && r.method() === "POST");

  // 1. The request never reaches the server: the tab settles on feil, and feil pressed again is posted.
  await page.route("**/api/wiki/quiz/verdict", (route) => route.abort("failed"), { times: 1 });
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "error");
  await expect(page.locator('[data-quiz-verdict="feil"]')).toHaveAttribute("aria-pressed", "true");
  const again = verdictPost();
  await page.locator('[data-quiz-verdict="feil"]').click();
  expect((await again).postDataJSON()).toMatchObject({ id: "draft", verdict: "feil", expectedRevision: 2 });
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  expect(await draftRow()).toEqual([["feil", 2]]);

  // 2. The server stores stemmer but the reply is lost: feil pressed again is posted, its 409 shows stemmer.
  await page.route(
    "**/api/wiki/quiz/verdict",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "error");
  await expect(page.locator('[data-quiz-verdict="feil"]')).toHaveAttribute("aria-pressed", "true");
  expect(await draftRow()).toEqual([["stemmer", 3]]);
  const reassert = verdictPost();
  await page.locator('[data-quiz-verdict="feil"]').click();
  expect((await reassert).postDataJSON()).toMatchObject({ verdict: "feil", expectedRevision: 2 });
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "stale");
  await expect(page.locator('[data-quiz-verdict="stemmer"]')).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-quiz-verdict="feil"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  expect(await draftRow()).toEqual([["feil", 4]]);

  // 3. Lost again; feil pressed three times while the re-send is held reaches the server once (Q1a).
  await page.route("**/api/wiki/quiz/verdict", (route) => route.abort("failed"), { times: 1 });
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "error");
  let reached = 0;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  await page.route("**/api/wiki/quiz/verdict", async (route) => {
    reached++;
    await gate;
    await route.continue();
  });
  for (let i = 0; i < 3; i++) await page.locator('[data-quiz-verdict="feil"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saving");
  open();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  await page.waitForTimeout(500);
  expect(reached).toBe(1);
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  expect(await draftRow()).toEqual([["feil", 4]]);
  await page.unroute("**/api/wiki/quiz/verdict");

  // 4. The same with a comment the preview never stores (fix round 2, F1): the
  // first send and its 503 retry reach the server, the two duplicates do not.
  await page.locator("[data-quiz-comment]").fill("bad");
  await page.route("**/api/wiki/quiz/verdict", (route) => route.abort("failed"), { times: 1 });
  await page.locator('[data-quiz-verdict="stemmer"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "error");
  const sent: unknown[] = [];
  let openAgain!: () => void;
  const gateAgain = new Promise<void>((r) => (openAgain = r));
  await page.route("**/api/wiki/quiz/verdict", async (route) => {
    sent.push(route.request().postDataJSON());
    await gateAgain;
    await route.continue();
  });
  for (let i = 0; i < 3; i++) await page.locator('[data-quiz-verdict="feil"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saving");
  openAgain();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "comment-refused");
  await page.waitForTimeout(500);
  expect(sent).toMatchObject([
    { verdict: "feil", comment: "bad", expectedRevision: 4 },
    { verdict: "feil", comment: "", expectedRevision: 4 },
  ]);
  expect(sent.length).toBe(2);
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "comment-refused");
  expect(await draftRow()).toEqual([["feil", 4]]);
  await page.unroute("**/api/wiki/quiz/verdict");
});

// K7: a save posts only comment text the user can see at the click.
test("follow-up K7: a refused first «fag must decide» pick keeps the typed comment in sight, and the next pick posts it", async ({ page }) => {
  await sql!`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide'`;
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await goTo(page, 0);
  await expect(page.locator(".wiki-quiz-ask")).toBeVisible();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(
    "**/api/wiki/quiz/verdict",
    async (route) => {
      await gate;
      await route.fulfill({ status: 429, json: { code: "rate_limited", error: "x" } });
    },
    { times: 1 },
  );
  await page.locator('[data-quiz-pick="0"]').click();
  await page.locator("[data-quiz-comment]").fill("Only when the ferry is empty.");
  release();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "error");
  await expect(page.locator('[data-quiz-pick][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator("[data-quiz-comment]")).toHaveValue("Only when the ferry is empty.");
  await expect(page.locator("[data-quiz-save]")).toHaveCount(0);
  const posted: unknown[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/wiki/quiz/verdict") && r.method() === "POST") posted.push(r.postDataJSON());
  });
  await page.locator('[data-quiz-pick="1"]').click();
  // The preview has no scanner: the visible text is posted, refused, and the pick saved alone.
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "comment-refused");
  expect(posted).toMatchObject([
    { option: 1, comment: "Only when the ferry is empty." },
    { option: 1, comment: "" },
  ]);
  const rows = await sql!`SELECT picked_option, comment FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND question_id = 'decide'`;
  expect(rows.map((r) => [r.picked_option, r.comment])).toEqual([[1, ""]]);
});

// D13: what the others said, under a Kontroll question, once the viewer has answered.
test("D13: another member's row shows in Kontroll with name, group, comment and count; a colleague in no group gets none of it", async ({ page }) => {
  const member = (await (await fetch(`${FAG_BASE}/api/wiki/quiz?wiki=${WIKI}`)).json()) as { questions: { id: string; hash: string }[] };
  const dev1 = member.questions.find((q) => q.id === "dev1")!;
  const row = (userId: string, ident: string, name: string, verdict: string, comment: string) => sql!`
    INSERT INTO wiki_quiz_verdicts (wiki, bank_file, question_id, question_hash, verdict, comment, author_key, author_user_id, author_nav_ident, author_name)
    VALUES (${WIKI}, 'harbour.md', 'dev1', ${dev1.hash}, ${verdict}, ${comment}, ${`user:${userId}`}, ${userId}, ${ident}, ${name})`;
  // An utvikler member with a comment, and a fag member whose comment was not stored.
  await row("kari-test", "X900002", "Kari Test", "bred", "Only for tugs <b>& ferries</b>");
  await row("per-test", "X900001", "Per Test", "stemmer", "");

  const none = await (await fetch(`${NONE_BASE}/api/wiki/quiz?wiki=${WIKI}`)).text();
  expect(none).not.toContain("others");
  expect(none).not.toContain("Kari Test");

  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await goTo(page, 3);
  await expect(page.locator(".wiki-quiz-card h2")).toHaveText("Which table holds fee 1?");
  // Not before the viewer has answered.
  await expect(page.locator("[data-quiz-others]")).toHaveCount(0);
  await page.locator('[data-quiz-pick="0"]').click();
  // Nor after the answer while no verdict is saved: it would lead the viewer's own (fix round 1).
  await expect(page.locator("[data-quiz-verdict]")).toHaveCount(4);
  await expect(page.locator("[data-quiz-others]")).toHaveCount(0);
  // A saved verdict shows it, from the payload already loaded, without a reload.
  await page.locator('[data-quiz-verdict="usikker"]').click();
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  const others = page.locator("[data-quiz-others]");
  await expect(others).toBeVisible();
  await expect(others.locator(".counts li")).toHaveText(["✓ The key holds: 1 fag", "≈ Holds for some cases only: 1 other"]);
  await expect(others.locator(".wiki-quiz-others-c")).toHaveCount(1);
  await expect(others.locator(".wiki-quiz-others-c .who")).toHaveText("Kari Test");
  await expect(others.locator(".wiki-quiz-others-c .grp")).toHaveText("(utvikler)");
  await expect(others.locator(".wiki-quiz-others-c blockquote")).toHaveText("«Only for tugs <b>& ferries</b>»");
  await expect(others).not.toContainText("Per Test");
  // Øv never shows it.
  await page.locator('[data-quiz-mode="ov"]').click();
  await page.locator('[data-quiz-pick="0"]').click();
  await expect(page.locator("[data-quiz-others]")).toHaveCount(0);
});

test("P8: the overview names who said what to a group member, filters, opens comments and leads to Kontroll; a colleague in no group is refused", async ({ page }) => {
  const member = (await (await fetch(`${FAG_BASE}/api/wiki/quiz?wiki=${WIKI}`)).json()) as { questions: { id: string; hash: string }[] };
  const dev2 = member.questions.find((q) => q.id === "dev2")!;
  const row = (userId: string, ident: string, name: string, verdict: string, comment: string) => sql!`
    INSERT INTO wiki_quiz_verdicts (wiki, bank_file, question_id, question_hash, verdict, comment, author_key, author_user_id, author_nav_ident, author_name)
    VALUES (${WIKI}, 'harbour.md', 'dev2', ${dev2.hash}, ${verdict}, ${comment}, ${`user:${userId}-p8`}, ${`${userId}-p8`}, ${ident}, ${name})`;
  // A fag member's feil with a comment, an utvikler member's stemmer with none: disagreement (advice).
  await row("per-test", "X900001", "Per Test", "feil", "Wrong <i>table</i>");
  await row("kari-test", "X900002", "Kari Test", "stemmer", "");
  try {
    const refused = await fetch(`${NONE_BASE}/api/wiki/quiz/overview?wiki=${WIKI}`);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("Per Test");

    await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
    await page.locator('[data-quiz-mode="oversikt"]').click();
    const ov = page.locator('[data-quiz-ov-state="ok"]');
    await expect(ov).toBeVisible();
    // Everyone on the current version by name, the comment-less row too.
    const att = page.locator('[data-quiz-att="harbour.md#dev2"]');
    await expect(att.locator(".why")).toContainText("Per Test (fag): wrong");
    await expect(att.locator(".why")).toContainText("Kari Test (utvikler): holds");
    // The disagreement count filters the table to the questions with one.
    await page.locator('.wiki-quiz-kpis [data-quiz-kpi="dis"]').click();
    await expect(page.locator('[data-quiz-ov-row="harbour.md#dev2"]')).toBeVisible();
    await expect(page.locator('[data-quiz-ov-row="harbour.md#confirmed"]')).toHaveCount(0);
    // A row opens its comments, escaped.
    await page.locator('[data-quiz-ov-toggle="harbour.md#dev2"]').click();
    await expect(page.locator('[data-quiz-ov-detail="harbour.md#dev2"] blockquote')).toHaveText("«Wrong <i>table</i>»");
    await expect(page.locator('.wiki-quiz-person[data-quiz-person="Per Test"] .sub').first()).toContainText(/of 11 judged/);
    // «Open the question» goes to the question.
    await page.locator('[data-quiz-ov-detail="harbour.md#dev2"] [data-quiz-open-q]').click();
    await expect(page.locator('[data-quiz-mode="kontroll"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".wiki-quiz-card h2")).toHaveText("Which table holds fee 2?");

    // No tab for a colleague in no group.
    await page.goto(`${NONE_BASE}/wiki?wiki=${WIKI}&quiz=1`);
    await expect(page.locator("#wikiQuizPage")).toBeVisible();
    await expect(page.locator('[data-quiz-mode="oversikt"]')).toHaveCount(0);
  } finally {
    await sql!`DELETE FROM wiki_quiz_verdicts WHERE wiki = ${WIKI} AND author_user_id LIKE '%-p8'`;
  }
});

// Last: its stored `feil` hides the confirmed question from Øv for the rest of the run.
test("P2: a fag member's feil is saved from the browser, comes back after a reload, and hides the question from Øv", async ({ page }) => {
  await page.goto(`${FAG_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await expect(items(page)).toHaveCount(KONTROLL);
  await goTo(page, 1);
  // An earlier test may have judged this question already (one database, one user).
  const picked = await answerIfOpen(page);
  await page.locator("[data-quiz-comment]").fill("Only for ferries under six hours.");
  await page.locator('[data-quiz-verdict="feil"]').click();
  // The preview runs `nais` with no scanner: the comment is refused, the verdict saved alone.
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "comment-refused");
  const rows = await sql!`SELECT question_id, verdict, comment, picked_option FROM wiki_quiz_verdicts WHERE wiki = ${WIKI}`;
  expect(rows.map((r) => [r.question_id, r.verdict, r.comment, r.picked_option])).toContainEqual(["confirmed", "feil", "", null]);
  // Fix round 1 batch 3: this tab shows what the next GET would, before any reload.
  await expect(page.locator("[data-quiz-save]")).toHaveCount(0);
  await expect(page.locator('#wikiQuizPage .wiki-quiz-card [data-quiz-status="objection"]')).toBeVisible();

  await page.reload();
  await goTo(page, 1);
  // P7: the stored verdict shows at once, the key with it, the pick from this browser marked.
  await expect(page.locator('[data-quiz-pick="0"]')).toBeDisabled();
  await expect(page.locator('[data-quiz-pick="0"] .yours')).toHaveCount(picked ? 1 : 0);
  await expect(page.locator('[data-quiz-verdict="feil"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-quiz-save-state]")).toHaveAttribute("data-quiz-save-state", "saved");
  await expect(page.locator('#wikiQuizPage .wiki-quiz-card [data-quiz-status="objection"]')).toBeVisible();

  // The colleague in no group: the question is gone from Øv, and their POST is refused.
  const none = (await (await fetch(`${NONE_BASE}/api/wiki/quiz?wiki=${WIKI}`)).json()) as { questions: unknown[] };
  expect(none.questions).toEqual([]);
  await page.goto(`${NONE_BASE}/wiki?wiki=${WIKI}&quiz=1`);
  await expect(page.locator('[data-quiz-state="empty"]')).toBeVisible();
  await expect(page.locator("[data-quiz-drafts]")).toHaveCount(0);
  const refused = await page.evaluate(async (wiki) => {
    const r = await fetch("/api/wiki/quiz/verdict", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wiki, file: "harbour.md", id: "draft", hash: "0000000000000000", verdict: "stemmer" }),
    });
    return [r.status, ((await r.json()) as { code: string }).code];
  }, WIKI);
  expect(refused).toEqual([403, "not_in_group"]);
});

