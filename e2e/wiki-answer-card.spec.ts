/**
 * The answer card's client (answer cards PR 3) in the /wiki reader: a real
 * muninn, the real test database, `MUNINN_AUTH` off with `WIKI_ANSWER_OWNER`
 * set, and three temp wikis — two in `WIKI_ANSWER_WIKIS` (English, Norwegian)
 * and one outside it.
 *
 * What a unit test cannot show: the reader bundle hydrates the server-rendered
 * card from `/api/wiki/page`'s `answers` flag, the composer posts to the real
 * route and the card repaints from the real GET (owner name, the server's
 * `asked`, `edited N×`, the log fold), a double-click stores one answer, a
 * second browser's edit turns a stale edit into the conflict message, a closed
 * card offers no composer while a reopened one takes an answer, and a wiki
 * outside the list never fetches answers at all. Plus token + 4.5:1 in both
 * themes for the new text-on-tint pairs, and the 390px focus layout. And
 * `WIKI_ANSWER_GROUPS`: a `to="fag"` card names the group, a member's answer
 * (seeded with its NAV ident, since auth off has one author) is asked and
 * carries the group chip, a non-member's is not asked.
 *
 * Synthetic fixtures only. Rows are deleted by wiki name before and after.
 * ENV PREREQUISITE: `bun run db:setup:test`. No model calls.
 */

import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-answer-card");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-answer-card";
const WIKI_NO = "e2e-answer-card-no";
const WIKI_RO = "e2e-answer-card-ro";
const REL = "plans/card.mdx";
const STYLE_REL = "plans/style.mdx";
// A decided card in the «Avklart» lane, holding an uncopied answer.
const SETTLED_REL = "plans/settled.mdx";
const FIX_REL = "plans/fix.mdx";
// Synthetic throughout: invented names, ids and wording.
const OWNER = "Rune Owner";

const q = (id: string, text: string, attrs = "") => [`<Question id="${id}"${attrs}>`, "", `**${text}**`, "", "</Question>", ""];
/** The `question_hash` the route stores for a `q()` block today: sha256 of its
 *  body and choices (`hashInput`). A seed that answers the current wording
 *  stores it; a stale hash makes the card say "answered an earlier wording". */
const qHash = (text: string, choices = "") =>
  createHash("sha256").update(`**${text}**\n\nchoices: ${choices}`).digest("hex");

const PAGE = [
  "---",
  "title: Card page",
  "type: plan",
  "---",
  "",
  "# Card page",
  "",
  ...q("O1", "Keep the export block in one language?", ' choices="A|B"'),
  ...q("O2", "Was the old flag dropped?"),
  ...q("O3", "Was the reopened one settled?"),
  ...q("O4", "Double-click safe?"),
  ...q("O5", "Who edits last?"),
  "<DecisionLog>",
  "",
  "- **D99** — The page's language.",
  "- **O1** — Export block language?",
  "- **O2** — Old flag? Closed 2026-10-08 (D99).",
  "- **O3** — Settled? Closed 2026-10-08 (D99). Reopened 2026-10-09.",
  "- **O4** — Double-click?",
  "- **O5** — Edits?",
  "",
  "</DecisionLog>",
  "",
].join("\n");

// Every new text-on-tint pair on one screen: an answered card with a choice,
// an edit and its log (C1), an answer from someone the page did not ask (C4),
// a closed card holding an uncopied answer (C2) and an empty composer (C3).
const STYLE_PAGE = [
  "---",
  "title: Style page",
  "type: plan",
  "---",
  "",
  ...q("C1", "Answered and edited?", ' choices="A|B"'),
  ...q("C2", "Closed with a new answer?"),
  ...q("C3", "Still open?", ' choices="A|B"'),
  ...q("C4", "Asked someone else?", ' to="Kari Nordmann (X222222)"'),
  "<DecisionLog>",
  "",
  "- **D99** — Done.",
  "- **C1** — One.",
  "- **C2** — Two. Closed 2026-10-08 (D99).",
  "- **C3** — Three.",
  "- **C4** — Four.",
  "",
  "</DecisionLog>",
  "",
].join("\n");

const SETTLED_PAGE = [
  "---",
  "title: Settled page",
  "type: plan",
  "---",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="waiting" who="Waiting on fag">',
  "",
  "- Call fag.",
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
  ...q("N1", "Decided with a new answer?"),
  "<DecisionLog>",
  "",
  "- **D99** — Done.",
  "- **N1** — One. Closed 2026-10-08 (D99).",
  "",
  "</DecisionLog>",
  "",
].join("\n");

const PAGE_NO = [
  "---",
  "title: Kortside",
  "type: plan",
  'questions_to: ["Kari Nordmann (X222222)"]',
  "---",
  "",
  ...q("O1", "Skal blokken være på norsk?", ' choices="A|B"'),
  "<DecisionLog>",
  "",
  "- **O1** — Språk?",
  "",
  "</DecisionLog>",
  "",
].join("\n");

// Fix round 1: one question per case, so no case reads another's answers.
// F7's stored choice is one the page no longer offers.
const FIX_PAGE = [
  "---",
  "title: Fix page",
  "type: plan",
  "---",
  "",
  ...q("F1", "Edited from a stale version?", ' choices="A|B"'),
  ...q("F2", "Saved to trigger a reload?"),
  ...q("F3", "First of two saves?"),
  ...q("F4", "Second of two saves?"),
  ...q("F5", "Saved while the reload fails?"),
  ...q("F6", "Where does focus go?"),
  ...q("F7", "A renamed choice?", ' choices="X|Y"'),
  ...q("F8", "Log fold kept open?"),
  ...q("F9", "Typing elsewhere?"),
  ...q("F10", "Saved while typing elsewhere?"),
  ...q("F11", "Someone else's answer?"),
  ...q("F12", "Submitted twice?"),
  ...q("F13", "Changed while focused?"),
  ...q("F14", "Saved while another card holds focus?"),
  // Fix round 2.
  ...q("F15", "A conflict whose reload fails?"),
  ...q("F16", "Focus on [a link](#f16-target) in the question?"),
  ...q("F17", "A reload that says answerable false?"),
  ...q("F18", "Saved to reload another card?"),
].join("\n");

// Fix round 3: where focus goes across a repaint, one question per cell of the
// table in the "answer card focus" describe. Odd ids are the card under test,
// the even id after each is the card whose save reloads the answers.
const FOCUS_REL = "plans/focus.mdx";
const FOCUS_PAGE = [
  "---",
  "title: Focus page",
  "type: plan",
  "---",
  "",
  ...q("G1", "Repainted while nothing has focus?"),
  ...q("G2", "Saved to reload G1?"),
  ...q("G3", "Repainted while the search box has focus?"),
  ...q("G4", "Saved to reload G3?"),
  ...q("G5", "Repainted while its id link has focus?"),
  ...q("G6", "Saved to reload G5?"),
  ...q("G7", "Decided, repainted while its decision link has focus?"),
  ...q("G8", "Saved to reload G7?"),
  ...q("G9", "Edit gone after a repaint?"),
  ...q("G10", "Saved to reload G9?"),
  ...q("G11", "New-answer composer kept across a repaint?", ' choices="A|B"'),
  ...q("G12", "Saved to reload G11?"),
  ...q("G13", "New-answer composer gone after a repaint?"),
  ...q("G14", "Saved to reload G13?"),
  ...q("G15", "Load again gone once it worked?"),
  ...q("G16", "Edit form kept across repaints?", ' choices="A|B"'),
  ...q("G17", "Saved again and again to reload G16?"),
  ...q("G18", "Edit form gone after a repaint?"),
  ...q("G19", "Saved to reload G18?"),
  ...q("G20", "An edit save refused?"),
  ...q("G21", "An edit save that works?"),
  ...q("G22", "A conflict whose reload says answerable false?"),
  "<DecisionLog>",
  "",
  "- **D99** — Done.",
  "- **G5** — Still open.",
  "- **G7** — Decided. Closed 2026-10-08 (D99).",
  "",
  "</DecisionLog>",
  "",
].join("\n");

// PR 5 fix round 1: the admin Redact control (auth off is admin). One
// question per case; R8 is the card whose save reloads the others.
const REDACT_REL = "plans/redact.mdx";
const REDACT_PAGE = [
  "---",
  "title: Redact page",
  "type: plan",
  "---",
  "",
  ...q("R1", "Escape out of the confirm?"),
  ...q("R2", "Redacted elsewhere while the confirm is open?"),
  ...q("R3", "A redact the server refuses?"),
  ...q("R4", "A redact that works?"),
  ...q("R5", "A redact whose reload fails?"),
  ...q("R7", "Redact beside an open editor?"),
  ...q("R8", "Saved to reload R2?"),
  ...q("R9", "The confirm's look?"),
  // Fix round 2.
  ...q("R10", "A redact that answers 404?"),
  ...q("R11", "Edit while a redact is out?"),
  ...q("R12", "An editor open on an answer redacted elsewhere?"),
  ...q("R13", "Saved to reload R12?"),
  ...q("R14", "Escape out of the confirm in focus mode?"),
].join("\n");

// PR 5b fix round 1: an answer the retention sweep deletes while it is being
// edited. S4 is the card whose save reloads S3's answers.
const SWEEP_REL = "plans/sweep.mdx";
const SWEEP_PAGE = [
  "---",
  "title: Sweep page",
  "type: plan",
  "---",
  "",
  ...q("S1", "Swept between Edit and Save?", ' choices="A|B"'),
  ...q("S3", "Swept while its editor is open, seen on a reload?"),
  ...q("S4", "Saved to reload S3?"),
  // Fix round 2: two answers of the viewer's own (auth off: every answer is
  // the viewer's), one swept under its editor; and a sweep seen mid-save.
  ...q("S5", "Swept while the viewer has another answer here?"),
  ...q("S6", "Swept while its save is out, seen on another card's reload?"),
  ...q("S7", "Saved to reload S6 mid-save?"),
  ...q("S8", "A carried draft cancelled?"),
].join("\n");

// A save the server refuses for good: the answer was redacted, or the
// question closed, after the card was loaded. A case closes its question by
// rewriting this page mid-test, so its own file keeps the rewrite away from
// other pages; each id closes once and stays closed. T6 is the card whose
// save reloads T7.
const TERMINAL_REL = "plans/terminal.mdx";
const terminalClosed = new Set<string>();
const terminalPage = () =>
  [
    "---",
    "title: Terminal page",
    "type: plan",
    "---",
    "",
    ...q("T1", "Redacted while its editor is open?"),
    ...q("T2", "Closed while its answer is being written?"),
    ...q("T3", "Redacted under its editor, and the reload fails?"),
    ...q("T4", "Closed after a conflict whose reload failed?"),
    ...q("T5", "Closed under an admin's editor?"),
    ...q("T6", "Saved to reload T7?"),
    ...q("T7", "Closed under its editor, then swept?"),
    "<DecisionLog>",
    "",
    ...[...terminalClosed].map((id) => `- **${id}** — Closed mid-write. Closed 2026-10-08 (D98).`),
    "",
    "</DecisionLog>",
    "",
  ].join("\n");
const closeTerminal = async (id: string) => {
  terminalClosed.add(id);
  await writeFile(path.join(base, "a", TERMINAL_REL), terminalPage(), "utf8");
};
const CLOSED_MSG = "The answer was not saved: the question was closed while you were writing.";

// Arch review 2026-11-16 F49: W1 is reworded under an open tab, same id and labels.
const REWORD_REL = "plans/reword.mdx";
const rewordPage = (text: string) =>
  ["---", "title: Reword page", "type: plan", "---", "", ...q("W1", text, ' choices="A|B"')].join("\n");
const CHANGED_MSG =
  "The answer was not saved: the question was changed since this page loaded. Reload the page, read the new wording and answer again.";

// A page of its own for the saves that fail, in both languages: nothing on it is ever answered.
const UNSAVED_REL = "plans/unsaved.mdx";
const UNSAVED_PAGE = ["---", "title: Unsaved page", "type: plan", "---", "", ...q("U1", "Zq?")].join("\n");

// WIKI_ANSWER_GROUPS: synthetic groups and idents (Z99xxxx). The answers are
// seeded by SQL with an author ident — auth off has only the owner, no ident.
const GROUPS_REL = "plans/groups.mdx";
const GROUPS_PAGE = [
  "---",
  "title: Groups page",
  "type: plan",
  "---",
  "",
  ...q("H1", "For the domain experts?", ' to="fag"'),
].join("\n");
const GROUPS_ENV = "fag=Z990001,Z990002;utvikler=Z990002,Z990003";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let server: ChildProcess | undefined;
let base = "";
let sql: postgres.Sql | undefined;

const deleteRows = async () => {
  await sql!`DELETE FROM wiki_answers WHERE wiki IN (${WIKI}, ${WIKI_NO}, ${WIKI_RO})`;
};

async function api(body: Record<string, unknown>): Promise<{ answerId: string; version: number }> {
  const res = await fetch(`${BASE}/api/wiki/answers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wiki: WIKI, ...body }),
  });
  if (!res.ok) throw new Error(`seed POST ${res.status}: ${await res.text()}`);
  return res.json();
}

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  sql = postgres(TEST_DB, { max: 2, onnotice: () => {} });
  await sql.unsafe(readFileSync(path.join(REPO_ROOT, "db/migrations/082-wiki-answers.sql"), "utf8"));
  await deleteRows();
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-answer-card-"));
  for (const dir of ["a", "no", "ro"]) await mkdir(path.join(base, dir, "plans"), { recursive: true });
  await writeFile(path.join(base, "a", REL), PAGE, "utf8");
  await writeFile(path.join(base, "a", STYLE_REL), STYLE_PAGE, "utf8");
  await writeFile(path.join(base, "a", SETTLED_REL), SETTLED_PAGE, "utf8");
  await writeFile(path.join(base, "a", FIX_REL), FIX_PAGE, "utf8");
  await writeFile(path.join(base, "a", FOCUS_REL), FOCUS_PAGE, "utf8");
  await writeFile(path.join(base, "a", REDACT_REL), REDACT_PAGE, "utf8");
  await writeFile(path.join(base, "a", SWEEP_REL), SWEEP_PAGE, "utf8");
  await writeFile(path.join(base, "a", GROUPS_REL), GROUPS_PAGE, "utf8");
  await writeFile(path.join(base, "a", REWORD_REL), rewordPage("Ship on Monday?"), "utf8");
  await writeFile(path.join(base, "a", TERMINAL_REL), terminalPage(), "utf8");
  await writeFile(path.join(base, "ro", REL), PAGE, "utf8");
  await writeFile(path.join(base, "no", REL), PAGE_NO, "utf8");
  for (const dir of ["a", "no"]) await writeFile(path.join(base, dir, UNSAVED_REL), UNSAVED_PAGE, "utf8");
  await writeFile(path.join(base, "no", ".wiki-reader.json"), JSON.stringify({ language: "no" }), "utf8");

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${path.join(base, "a")},${WIKI_NO}=${path.join(base, "no")},${WIKI_RO}=${path.join(base, "ro")}`,
      WIKI_ANSWER_WIKIS: `${WIKI},${WIKI_NO}`,
      WIKI_ANSWER_OWNER: OWNER,
      WIKI_ANSWER_GROUPS: GROUPS_ENV,
    },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=${WIKI}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("dedicated muninn did not start on port " + PORT);
    await new Promise((r) => setTimeout(r, 400));
  }

  // The style page's state, through the real route.
  const c1 = await api({ relPath: STYLE_REL, questionId: "C1", choice: "A", body: "First thought." });
  await api({ relPath: STYLE_REL, questionId: "C1", choice: "B", body: "Second thought.", answerId: c1.answerId, baseVersion: 1 });
  await api({ relPath: STYLE_REL, questionId: "C4", body: "Not asked, answered anyway." });
  // C2 is closed, so the route refuses it: an answer saved before the close.
  await sql`INSERT INTO wiki_answers (answer_id, version, wiki, rel_path, question_id, author_name, body, question_hash)
            VALUES (${randomUUID()}, 1, ${WIKI}, ${STYLE_REL}, 'C2', ${OWNER}, 'Saved before the close.', ${qHash("Closed with a new answer?")})`;
  await sql`INSERT INTO wiki_answers (answer_id, version, wiki, rel_path, question_id, author_name, body, question_hash)
            VALUES (${randomUUID()}, 1, ${WIKI}, ${SETTLED_REL}, 'N1', ${OWNER}, 'Saved before the decision.', ${qHash("Decided with a new answer?")})`;

  // The fix page's seeded state.
  await api({ relPath: FIX_REL, questionId: "F1", choice: "A", body: "F1 version one." });
  // F7 was answered with "A" when the page offered A|B; it now offers X|Y, so
  // its stored hash is the old wording's (any other than today's).
  await sql`INSERT INTO wiki_answers (answer_id, version, wiki, rel_path, question_id, author_name, choice, body, question_hash)
            VALUES (${randomUUID()}, 1, ${WIKI}, ${FIX_REL}, 'F7', ${OWNER}, 'A', 'Picked A back then.', 'seed')`;
  const f8 = await api({ relPath: FIX_REL, questionId: "F8", body: "F8 version one." });
  await api({ relPath: FIX_REL, questionId: "F8", body: "F8 version two.", answerId: f8.answerId, baseVersion: 1 });
  await api({ relPath: FIX_REL, questionId: "F13", body: "F13 version one." });

  // The focus page's seeded answers: each one the viewer's, so it has an Edit.
  for (const id of ["G9", "G18", "G20", "G21"]) await api({ relPath: FOCUS_REL, questionId: id, body: `${id} version one.` });
  await api({ relPath: FOCUS_REL, questionId: "G16", choice: "A", body: "G16 version one." });
  for (const id of ["R1", "R2", "R3", "R4", "R5", "R7", "R9", "R10", "R11", "R12", "R14"]) {
    await api({ relPath: REDACT_REL, questionId: id, body: `${id} text.` });
  }
  await api({ relPath: SWEEP_REL, questionId: "S1", choice: "A", body: "S1 version one." });
  await api({ relPath: SWEEP_REL, questionId: "S3", body: "S3 version one." });
  // S5 and S8: two live answers by one author, from before the one-live-answer
  // rule (the route now refuses a second), so seeded in SQL.
  for (const [id, text] of [
    ["S5", "Swept while the viewer has another answer here?"],
    ["S8", "A carried draft cancelled?"],
  ] as const) {
    for (const nth of ["first", "second"]) {
      await sql`INSERT INTO wiki_answers (answer_id, version, wiki, rel_path, question_id, author_name, body, question_hash, created_at)
                VALUES (${randomUUID()}, 1, ${WIKI}, ${SWEEP_REL}, ${id}, ${OWNER}, ${`${id} ${nth} answer.`}, ${qHash(text)},
                        now() - ${nth === "first" ? "2 minutes" : "1 minute"}::interval)`;
    }
  }
  await api({ relPath: SWEEP_REL, questionId: "S6", body: "S6 version one." });

  for (const id of ["T1", "T3", "T4", "T5", "T7"]) await api({ relPath: TERMINAL_REL, questionId: id, body: `${id} version one.` });

  // The groups page: a fag member (also in utvikler) and a utvikler-only author.
  for (const [name, ident, body] of [
    ["Nordmann, Kari", "Z990002", "From a fag member."],
    ["Utvikler, Ola", "Z990003", "From a developer."],
  ] as const) {
    await sql`INSERT INTO wiki_answers (answer_id, version, wiki, rel_path, question_id, author_name, author_nav_ident, body, question_hash)
              VALUES (${randomUUID()}, 1, ${WIKI}, ${GROUPS_REL}, 'H1', ${name}, ${ident}, ${body}, ${qHash("For the domain experts?")})`;
  }
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (sql) await deleteRows();
  await sql?.end();
  if (base) await rm(base, { recursive: true, force: true });
});

function watch(page: Page): { failed: string[]; errors: string[]; answerGets: string[] } {
  const failed: string[] = [];
  const errors: string[] = [];
  const answerGets: string[] = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.pathname === "/api/wiki/answers" && req.method() === "GET") answerGets.push(u.search);
  });
  page.on("response", (res) => {
    const u = new URL(res.url());
    const similarDegrade = u.pathname === "/api/wiki/similar" && res.status() === 404;
    if (u.origin === BASE && res.status() >= 400 && !similarDegrade) failed.push(`${res.status()} ${u.pathname}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return { failed, errors, answerGets };
}

const card = (page: Page, id: string) => page.locator(`.wiki-article section.question[data-question-id="${id}"]`);

async function openPage(page: Page, wiki = WIKI, rel = REL) {
  const seen = watch(page);
  await page.goto(`${BASE}/wiki?wiki=${wiki}&relPath=${encodeURIComponent(rel)}`);
  await expect(page.locator(".wiki-article section.question").first()).toBeVisible();
  return seen;
}

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

const rowsFor = async (questionId: string, rel = REL) =>
  sql!`SELECT answer_id, version, author_name, choice, body FROM wiki_answers
       WHERE wiki = ${WIKI} AND rel_path = ${rel} AND question_id = ${questionId} ORDER BY version`;

test.describe("Wiki reader: the answer card's composer", () => {
  test("answer with a choice and a body → Answered, the owner, asked; edit → edited 1× with both versions in the log", async ({ page }) => {
    const seen = await openPage(page);
    const o1 = card(page, "O1");
    await expect(o1.locator("form.q-composer")).toBeVisible();
    await expect(o1.locator(".q-state")).toHaveText("Open");
    await expect(o1.locator('input[type="radio"]')).toHaveCount(3);
    await expect(o1.locator(".q-choice")).toHaveText(["A", "B", "Not sure yet"]);
    await expect(o1.locator("button.q-save")).toBeDisabled();

    await o1.locator(".q-choice", { hasText: "B" }).click();
    await o1.locator("textarea.q-text").fill("Use the page's language.\nSecond line.");
    await expect(o1.locator(".q-count")).toHaveText("37 / 8000");
    await o1.locator("button.q-save").click();

    await expect(o1.locator(".q-state")).toHaveText("Answered");
    await expect(o1).toHaveAttribute("data-answer-state", "answered");
    const item = o1.locator(".q-answer");
    await expect(item).toHaveCount(1);
    await expect(item.locator(".q-author")).toHaveText(OWNER);
    await expect(item.locator(".q-asked")).toHaveText("asked");
    await expect(item.locator(".q-pick")).toHaveText("B");
    await expect(item.locator(".q-answer-body")).toHaveText("Use the page's language.\nSecond line.");
    // The viewer has an answer now: no second composer, an Edit instead.
    await expect(o1.locator("form.q-composer")).toHaveCount(0);

    await item.locator("button.q-edit").click();
    const edit = o1.locator("form.q-composer-edit");
    await expect(edit.locator("textarea.q-text")).toHaveValue("Use the page's language.\nSecond line.");
    await expect(edit.locator('input[value="B"]')).toBeChecked();
    await edit.locator(".q-choice", { hasText: "Not sure yet" }).click();
    await edit.locator("textarea.q-text").fill("Not sure after all.");
    await edit.locator("button.q-save").click();

    const after = o1.locator(".q-answer");
    await expect(after.locator(".q-edited")).toHaveText("· edited 1×");
    await expect(after.locator(":scope > .q-pick")).toHaveText("Not sure yet");
    await expect(after.locator(":scope > .q-answer-body")).toHaveText("Not sure after all.");
    await after.locator(".q-log > summary").click();
    await expect(after.locator(".q-log > summary")).toHaveText("Earlier versions (1)");
    await expect(after.locator(".q-log-item .q-by")).toContainText("version 1");
    await expect(after.locator(".q-log-item .q-answer-body")).toHaveText("Use the page's language.\nSecond line.");

    const rows = await rowsFor("O1");
    expect(rows.map((r) => [r.version, r.author_name, r.choice, r.body])).toEqual([
      [1, OWNER, "B", "Use the page's language.\nSecond line."],
      [2, OWNER, "not-sure", "Not sure after all."],
    ]);
    expect(new Set(rows.map((r) => r.answer_id)).size).toBe(1);
    expectClean(seen);
  });

  test("a closed card has no composer; a reopened card takes an answer", async ({ page }) => {
    const seen = await openPage(page);
    await expect(card(page, "O2").locator(".q-state")).toHaveText("Decided → D99");
    await expect(card(page, "O3").locator("form.q-composer")).toBeVisible();
    await expect(card(page, "O2").locator("form.q-composer, textarea, button.q-save")).toHaveCount(0);

    const o3 = card(page, "O3");
    await o3.locator("textarea.q-text").fill("Settled after the reopen.");
    await o3.locator("button.q-save").click();
    await expect(o3.locator(".q-state")).toHaveText("Answered");
    expect((await rowsFor("O3")).map((r) => r.body)).toEqual(["Settled after the reopen."]);
    expectClean(seen);
  });

  test("a double-click on Save stores one answer", async ({ page }) => {
    const seen = await openPage(page);
    const o4 = card(page, "O4");
    await o4.locator("textarea.q-text").fill("Once.");
    await o4.locator("button.q-save").dblclick();
    await expect(o4.locator(".q-answer")).toHaveCount(1);
    // Let any second request land before counting.
    await page.waitForTimeout(500);
    expect((await rowsFor("O4")).length).toBe(1);
    await expect(o4.locator(".q-answer")).toHaveCount(1);
    expectClean(seen);
  });

  test("an edit made from a stale version shows the conflict message and the newer answer", async ({ browser }) => {
    const first = await api({ relPath: REL, questionId: "O5", body: "Version one." });
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    const seenA = await openPage(a);
    await openPage(b);

    await card(a, "O5").locator("button.q-edit").click();
    await card(a, "O5").locator("textarea.q-text").fill("A's edit, from version one.");

    await card(b, "O5").locator("button.q-edit").click();
    await card(b, "O5").locator("textarea.q-text").fill("B got there first.");
    await card(b, "O5").locator("button.q-save").click();
    await expect(card(b, "O5").locator(".q-edited")).toHaveText("· edited 1×");

    await card(a, "O5").locator("button.q-save").click();
    const msg = card(a, "O5").locator(".q-msg");
    await expect(msg).toBeVisible();
    // A's text is still in the editor, and the newer answer is on screen above it.
    await expect(card(a, "O5").locator("textarea.q-text")).toHaveValue("A's edit, from version one.");
    await expect(card(a, "O5").locator(".q-answer > .q-answer-body")).toHaveText("B got there first.");
    await expect(msg).toHaveText(
      "This answer changed somewhere else. The latest version is shown above; your text is still in the editor, and saving it replaces that version.",
    );
    const rows = await rowsFor("O5");
    expect(rows.map((r) => [r.answer_id, r.version, r.body])).toEqual([
      [first.answerId, 1, "Version one."],
      [first.answerId, 2, "B got there first."],
    ]);
    // Saving again is now a deliberate replace of version 2.
    await card(a, "O5").locator("button.q-save").click();
    await expect(card(a, "O5").locator(".q-edited")).toHaveText("· edited 2×");
    await expect(card(a, "O5").locator(".q-answer > .q-answer-body")).toHaveText("A's edit, from version one.");
    expect((await rowsFor("O5")).map((r) => [r.version, r.body])).toEqual([
      [1, "Version one."],
      [2, "B got there first."],
      [3, "A's edit, from version one."],
    ]);
    // The 409 is the one failed response, and it is the expected one.
    expect(seenA.failed).toEqual(["409 /api/wiki/answers"]);
    expect(seenA.errors).toEqual([]);
    await ctxA.close();
    await ctxB.close();
  });

  test("a wiki outside WIKI_ANSWER_WIKIS renders the card read-only and never asks for answers", async ({ page }) => {
    const seen = await openPage(page, WIKI_RO);
    await page.waitForTimeout(800);
    const cards = page.locator(".wiki-article section.question");
    await expect(cards).toHaveCount(5);
    await expect(cards.first()).toHaveAttribute("data-wiki-answerable", "false");
    await expect(page.locator(".wiki-article .q-composer, .wiki-article .q-answers, .wiki-article .q-edit")).toHaveCount(0);
    expect(seen.answerGets).toEqual([]);
    expectClean(seen);
  });
});

test.describe("Wiki reader: the answer card under reloads, failures and focus", () => {
  const fixCard = (page: Page, id: string) => card(page, id);
  /** Open the fix page and wait for the first answers load to land (F1 holds a
   *  seeded answer), so a route installed afterwards sees only later requests. */
  const openFix = async (page: Page) => {
    const seen = await openPage(page, WIKI, FIX_REL);
    await expect(fixCard(page, "F1").locator(".q-answer")).toHaveCount(1);
    return seen;
  };

  test("an edit keeps the version it was started from: a newer one saved meanwhile is a 409, not an overwrite", async ({ page }) => {
    const seen = await openFix(page);
    const f1 = fixCard(page, "F1");
    await f1.locator("button.q-edit").click();
    await f1.locator("textarea.q-text").fill("F1 edit made from version one.");
    // Another tab saves version 2 while this editor is open.
    const [row] = await rowsFor("F1", FIX_REL);
    await api({ relPath: FIX_REL, questionId: "F1", choice: "B", body: "F1 version two, from elsewhere.", answerId: row!.answer_id, baseVersion: 1 });
    // A save on another card reloads the answers, version 2 included.
    const f2 = fixCard(page, "F2");
    await f2.locator("textarea.q-text").fill("F2 saved.");
    await f2.locator("button.q-save").click();
    await expect(f2.locator(".q-answer")).toHaveCount(1);
    const post = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/wiki/answers");
    await f1.locator("button.q-save").click();
    // Sent from version 1, the base the editor was opened on: refused.
    expect((await post).status()).toBe(409);
    await expect(f1.locator(".q-msg-warn")).toBeVisible();
    await expect(f1.locator(".q-answer > .q-answer-body")).toHaveText("F1 version two, from elsewhere.");
    await expect(f1.locator("textarea.q-text")).toHaveValue("F1 edit made from version one.");
    expect((await rowsFor("F1", FIX_REL)).map((r) => [r.version, r.body])).toEqual([
      [1, "F1 version one."],
      [2, "F1 version two, from elsewhere."],
    ]);
    expect(seen.failed).toEqual(["409 /api/wiki/answers"]);
    expect(seen.errors).toEqual([]);
  });

  test("one request in flight per card: a second submit while the first is out sends nothing", async ({ page }) => {
    const seen = await openFix(page);
    let posts = 0;
    await page.route("**/api/wiki/answers", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts++;
      const res = await route.fetch();
      await sleep(600);
      await route.fulfill({ response: res });
    });
    const f12 = fixCard(page, "F12");
    await f12.locator("textarea.q-text").fill("Once, however often submitted.");
    // Two submit events, each on the form on screen at that moment: the Save
    // button's disabled state plays no part.
    await f12.evaluate((section) => {
      for (let i = 0; i < 2; i++) {
        section.querySelector("form.q-composer")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
    });
    await expect(f12.locator(".q-answer")).toHaveCount(1);
    await page.waitForTimeout(800);
    expect(posts).toBe(1);
    expect((await rowsFor("F12", FIX_REL)).length).toBe(1);
    expectClean(seen);
  });
});

test.describe("Wiki reader: the admin Redact control (PR 5 fix round 1)", () => {
  const openRedact = async (page: Page) => {
    const seen = await openPage(page, WIKI, REDACT_REL);
    await expect(card(page, "R1").locator(".q-answer")).toHaveCount(1);
    return seen;
  };
  const redactPosts = (page: Page) => {
    const posts: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/wiki/answers/redact") posts.push(r.method());
    });
    return posts;
  };

  test("a redact that works: the answer shows redacted and the card holds focus", async ({ page }) => {
    const seen = await openRedact(page);
    const r4 = card(page, "R4");
    await r4.locator("button.q-redact").click();
    await r4.locator("button.q-redact-yes").click();
    await expect(r4.locator(".q-redacted")).toBeVisible();
    await expect(r4.locator("button.q-redact")).toHaveCount(0);
    await expect(r4).toBeFocused();
    expectClean(seen);
  });

  test("an editor open on an answer a reload shows redacted closes, and its draft is gone", async ({ page }) => {
    const seen = await openRedact(page);
    const r12 = card(page, "R12");
    await r12.locator("button.q-edit").click();
    await r12.locator("textarea.q-text").fill("R12 text, being edited.");
    await page.route("**/api/wiki/answers?*", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = (await res.json()) as { answers: Record<string, unknown>[] };
      const answers = body.answers.map((a) => (a.questionId === "R12" ? { ...a, redacted: true, body: "", choice: null } : a));
      await route.fulfill({ response: res, json: { ...body, answers } });
    });
    const r13 = card(page, "R13");
    await r13.locator("textarea.q-text").fill("R13 saved.");
    await r13.locator("button.q-save").click();
    await expect(r12.locator(".q-redacted")).toBeVisible();
    await expect(r12.locator("form.q-composer")).toHaveCount(0);
    // The draft is gone from every editor and composer on the page, not only R12's;
    // R8's fixture composer stays open, so a page-wide count cannot say that.
    await expect
      .poll(() => page.locator("textarea.q-text").evaluateAll((els) => els.some((e) => (e as HTMLTextAreaElement).value.includes("R12 text"))))
      .toBe(false);
    await expect(r12).not.toContainText("R12 text");
    expectClean(seen);
  });
});

const f9Text = (page: Page) => card(page, "F9").locator("textarea.q-text");

test.describe("Wiki reader: an answer swept while it is being edited (PR 5b fix round 1)", () => {
  const sweep = (questionId: string) =>
    sql!`DELETE FROM wiki_answers WHERE wiki = ${WIKI} AND rel_path = ${SWEEP_REL} AND question_id = ${questionId}`;
  const GONE = "The answer you were editing was removed. Your text is kept below; saving it adds it as a new answer.";

  test("rows deleted between Edit and Save: the draft moves into the new-answer composer, and saves as a new answer", async ({ page }) => {
    const seen = await openPage(page, WIKI, SWEEP_REL);
    const s1 = card(page, "S1");
    await expect(s1.locator(".q-answer")).toHaveCount(1);
    const before = (await rowsFor("S1", SWEEP_REL))[0]!.answer_id as string;
    await s1.locator("button.q-edit").click();
    await s1.locator("input[type=radio][value=B]").check();
    await s1.locator("textarea.q-text").fill("S1 edited after the sweep.");
    await sweep("S1");
    await s1.locator("button.q-save").click();

    await expect(s1.locator(".q-msg")).toHaveText(GONE);
    await expect(s1.locator(".q-answer")).toHaveCount(0);
    // One composer, the NEW-answer one, holding the draft; its Cancel discards it.
    await expect(s1.locator("form.q-composer")).toHaveCount(1);
    await expect(s1.locator("form.q-composer")).not.toHaveClass(/q-composer-edit/);
    await expect(s1.locator("button.q-cancel")).toHaveCount(1);
    await expect(s1.locator("textarea.q-text")).toHaveValue("S1 edited after the sweep.");
    await expect(s1.locator("input[type=radio][value=B]")).toBeChecked();

    await s1.locator("button.q-save").click();
    await expect(s1.locator(".q-answer")).toHaveCount(1);
    await expect(s1.locator(".q-msg")).toHaveCount(0);
    const rows = await rowsFor("S1", SWEEP_REL);
    expect(rows.map((r) => ({ version: r.version, choice: r.choice, body: r.body }))).toEqual([
      { version: 1, choice: "B", body: "S1 edited after the sweep." },
    ]);
    expect(rows[0]!.answer_id).not.toBe(before);
    expect(seen.errors).toEqual([]);
  });

  test("the viewer has another answer to the same question: the carried draft keeps its composer, no Edit can overwrite it, and it saves as a new answer", async ({ page }) => {
    const seen = await openPage(page, WIKI, SWEEP_REL);
    const s5 = card(page, "S5");
    await expect(s5.locator(".q-answer")).toHaveCount(2);
    const rows = await rowsFor("S5", SWEEP_REL);
    const swept = rows.find((r) => r.body === "S5 first answer.")!.answer_id as string;
    const kept = rows.find((r) => r.body === "S5 second answer.")!.answer_id as string;
    await s5.locator(`button.q-edit[data-answer-id="${swept}"]`).click();
    await s5.locator("textarea.q-text").fill("S5 typed before the sweep.");
    await sql!`DELETE FROM wiki_answers WHERE answer_id = ${swept}`;
    await s5.locator("button.q-save").click();

    await expect(s5.locator(".q-msg")).toHaveText(GONE);
    await expect(s5.locator(".q-answer")).toHaveCount(1);
    // The line says the text is kept below: it is, in a new-answer composer.
    await expect(s5.locator("form.q-composer")).toHaveCount(1);
    await expect(s5.locator("form.q-composer")).not.toHaveClass(/q-composer-edit/);
    await expect(s5.locator("textarea.q-text")).toHaveValue("S5 typed before the sweep.");
    // The other answer offers no Edit while the draft is kept: one would overwrite it.
    await expect(s5.locator("button.q-edit")).toHaveCount(0);

    await s5.locator("button.q-save").click();
    await expect(s5.locator(".q-answer")).toHaveCount(2);
    await expect(s5.locator("form.q-composer")).toHaveCount(0);
    await expect(s5.locator("button.q-edit")).toHaveCount(2);
    const after = await rowsFor("S5", SWEEP_REL);
    expect(after.map((r) => r.body).sort()).toEqual(["S5 second answer.", "S5 typed before the sweep."]);
    expect(after.some((r) => r.answer_id === kept)).toBe(true);
    // Let in beside the other answer on the swept answer's carry token, and
    // stored under the swept id; never turned into an edit of the kept one.
    expect(after.find((r) => r.body === "S5 typed before the sweep.")!.answer_id).toBe(swept);
    expect(after.find((r) => r.answer_id === kept)!.body).toBe("S5 second answer.");
    expect(seen.errors).toEqual([]);
  });
});

test.describe("Wiki reader: a save the server refuses for good", () => {
  test("an edit whose answer an admin redacted meanwhile: the editor closes, its draft is gone, and the card shows the answer redacted", async ({ page }) => {
    const seen = await openPage(page, WIKI, TERMINAL_REL);
    const t1 = card(page, "T1");
    await expect(t1.locator(".q-answer")).toHaveCount(1);
    await t1.locator("button.q-edit").click();
    await t1.locator("textarea.q-text").fill("T1 draft, redacted under it.");
    // The admin's redact, elsewhere: the real route, so the save meets the real 409.
    const answerId = (await rowsFor("T1", TERMINAL_REL))[0]!.answer_id as string;
    const res = await fetch(`${BASE}/api/wiki/answers/redact`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerId }),
    });
    expect(res.status).toBe(200);
    await t1.locator("button.q-save").click();

    await expect(t1.locator(".q-msg-error")).toHaveText("The answer you were editing was redacted. Your change was not saved.");
    await expect(t1.locator(".q-redacted")).toBeVisible();
    await expect(t1.locator("form.q-composer")).toHaveCount(0);
    await expect(t1.locator("textarea.q-text")).toHaveCount(0);
    await expect(t1).not.toContainText("T1 draft");
    expect(seen.failed).toEqual(["409 /api/wiki/answers"]);
    expect(seen.errors).toEqual([]);
  });

  test("a save after the question was reworded (same id and labels) is refused with the reload line; nothing is stored", async ({ page }) => {
    const seen = await openPage(page, WIKI, REWORD_REL);
    const w1 = card(page, "W1");
    const rendered = await w1.getAttribute("data-question-hash");
    expect(rendered).toBe(qHash("Ship on Monday?", "A|B"));
    const sent: unknown[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/wiki/answers")) sent.push(r.postDataJSON());
    });
    await w1.locator(".q-choice", { hasText: "A" }).click();
    await w1.locator("textarea.q-text").fill("Monday works.");
    await writeFile(path.join(base, "a", REWORD_REL), rewordPage("Ship on Friday?"), "utf8");
    await w1.locator("button.q-save").click();

    await expect(w1.locator(".q-msg-error")).toHaveText(CHANGED_MSG);
    // The draft stays, so the reader can copy it before reloading.
    await expect(w1.locator("textarea.q-text")).toHaveValue("Monday works.");
    expect(sent).toEqual([expect.objectContaining({ questionId: "W1", choice: "A", questionHash: rendered })]);
    expect(await rowsFor("W1", REWORD_REL)).toHaveLength(0);
    expect(seen.failed).toEqual(["409 /api/wiki/answers"]);
    expect(seen.errors).toEqual([]);
  });
});

test.describe("Wiki reader: answer groups (WIKI_ANSWER_GROUPS)", () => {
  const answerBy = (page: Page, body: string) =>
    card(page, "H1").locator(".q-answer").filter({ has: page.locator(".q-answer-body", { hasText: body }) });
  const chips = (loc: Locator) =>
    loc.locator(".q-by .q-group").evaluateAll((els) => els.map((e) => e.lastChild?.textContent ?? ""));

  test('a to="fag" card names the group; a member is asked with its chips, a non-member is not; no ident reaches the page', async ({ page }) => {
    const seen = await openPage(page, WIKI, GROUPS_REL);
    const h1 = card(page, "H1");
    await expect(h1.locator(".q-for")).toHaveText("For fag");
    await expect(h1.locator(".q-answer")).toHaveCount(2);
    const member = answerBy(page, "From a fag member.");
    await expect(member.locator(".q-asked")).toHaveText("asked");
    expect(await chips(member)).toEqual(["fag", "utvikler"]);
    await expect(member.locator(".q-group").first()).toHaveText("group fag");
    const dev = answerBy(page, "From a developer.");
    await expect(dev.locator(".q-asked")).toHaveText("not asked");
    expect(await chips(dev)).toEqual(["utvikler"]);
    expect(await page.content()).not.toMatch(/Z9900\d\d/);
    expectClean(seen);
  });
});

test.describe("Wiki reader: a save that fails, in the card's language", () => {
  const AGAIN = "Svaret ble ikke lagret. Teksten din er beholdt. Prøv å lagre igjen om litt, eller si fra til den som drifter wikien.";
  const LOGGED_OUT = "Svaret ble ikke lagret fordi du er logget ut. Kopier teksten din før du laster siden på nytt for å logge inn.";
  const FAILS: [name: string, answer: "abort" | [number, string], no: string, why: string, en: string][] = [
    ["a reason", [500, '{"error":"answer \\"not\\" <b>saved</b>","code":"store_failed"}'], AGAIN, 'HTTP 500: answer "not" <b>saved</b>', 'The answer was not saved: answer "not" <b>saved</b>'],
    ["no JSON", [502, "<h1>zq</h1>"], AGAIN, "HTTP 502", "The answer was not saved: HTTP 502"],
    ["no answer", "abort", AGAIN, "Failed to fetch", "The answer was not saved"],
    ["logged out", [401, '{"error":"unauthorized"}'], LOGGED_OUT, "HTTP 401: unauthorized", "The answer was not saved: unauthorized"],
    ["logged out, no JSON", [401, "<h1>zq</h1>"], LOGGED_OUT, "HTTP 401", "The answer was not saved: HTTP 401"],
  ];
  for (const [name, answer, no, why, en] of FAILS) {
    test(`the reader is told in plain words and keeps the draft: ${name}`, async ({ page }) => {
      await page.route("**/api/wiki/answers", (r) =>
        r.request().method() !== "POST" ? r.fallback() : answer === "abort" ? r.abort() : r.fulfill({ status: answer[0], body: answer[1] }),
      );
      for (const [wiki, text, hover] of [[WIKI_NO, no, why], [WIKI, en, null]] as const) {
        await openPage(page, wiki, UNSAVED_REL);
        const c = card(page, "U1");
        await c.locator("textarea.q-text").fill("My draft.");
        await c.locator("button.q-save").click();
        await expect(c.locator(".q-msg-error")).toHaveText(text);
        expect(await c.locator(".q-msg-error").getAttribute("title")).toBe(hover);
        await expect(c.locator("textarea.q-text")).toHaveValue("My draft.");
        await expect(c.locator("button.q-save")).toBeEnabled();
      }
    });
  }
});
