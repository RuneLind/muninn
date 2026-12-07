/**
 * The owner-step check chips (mimir plan muninn-wiki-owner-step-checks, PR 2).
 * The probes are unit-tested (`src/wiki/step-checks/`), the route against a
 * temp wiki (`wiki-step-checks.test.ts`) and the chip's DOM half in happy-dom
 * (`wiki-step-checks-dom.test.ts`); what only the real reader and a real
 * muninn can show:
 *
 *  1. A step whose `env` key is in no `.env` reads «not yet»; one whose
 *     migration the e2e database has applied reads «checked»; one whose
 *     migration does not exist reads «not yet»; a step that names `restart`
 *     (which muninn cannot prove yet) reads «unknown» although its migration
 *     holds; a step with no tag gets none.
 *  2. The chip sits in the reader-only slot: the Done button's accessible name
 *     is the step's text alone, and Done still removes a chipped row, after
 *     which the page's chips come back for the steps left.
 *  3. With the route's answer shaped by `page.route`: a chip landing late never
 *     moves Done (its box at 1280 and 375 px, tight, loose and short rows, and
 *     the chip after Done whichever answer comes first); a two-machine step
 *     with one machine unknown is not drawn as checked; a wrong hash, a 500, a
 *     malformed body and an answer released after the reader moved on draw
 *     nothing; copying a chipped row copies what it copies with no chip; the
 *     chip is one glyph named in words, its reasons in its title, and no tab
 *     stop.
 *  4. The slot is a fixed box: on a thirty-row lane (tight and loose, code
 *     spans, links, sub-items) no Done moves in page coordinates at 1280, 768,
 *     414, 375 or 320 px when the answer lands (any state, three machines, or
 *     none); print hides the slot; each glyph's tone reads at 4.5:1 in both
 *     explicit and both system themes.
 *  5. The chip owns no listener: with chips landed before Done and a row
 *     re-slotted after, the window and document hold the listeners they held
 *     before, and Escape on the page still reaches the shell (focus mode).
 *     (The reasons popover that leaked them was removed; a follow-up.)
 *  6. A `MUNINN_WIKI_READONLY=1` instance draws the chips, and no «Remove N checked».
 *  7. «Remove N checked» (PR 3): one preview names exactly the ✓ steps and
 *     every renumbering, one confirm removes exactly those with one log entry,
 *     and the not-yet, unknown and unchecked steps stay. A single Done's
 *     preview and the all-preview close each other: one panel at a time.
 *
 * CI runs Chromium; WebKit and Firefox run this file by hand (a config with
 * those projects).
 *
 * One muninn on its own port, and a read-only one (Done's scope needs WORK_MAP_WIKIS and
 * WIKI_ANSWER_WIKIS; the migration probe reads the test database), a temp git
 * wiki. Made-up fixtures. The server runs from the repo root, so the env probe
 * reads that `.env`'s key NAMES; a CI runner has none, which reads «not yet»
 * as well. ENV PREREQUISITE: `bun run db:setup:test` (it baselines every
 * migration, so 086 is applied).
 */

import { test, expect, type Page, type Route } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { paintedContrast, token } from "./contrast.ts";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("wiki-step-checks");
const RO_BASE = `http://127.0.0.1:${e2ePort("wiki-step-checks/readonly")}`;
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-step-checks";
const REL = "plans/e2e-checks.mdx";
const KEY = "E2E_STEP_CHECK_KEY_NOBODY_SETS";

const PAGE = [
  "---\ntitle: Check fixture\n---\n",
  "<NextMoves>\n",
  '<Lane kind="you">\n',
  `1. Add the key. <Check env="${KEY}" />`,
  '2. Apply the old migration. <Check migration="086" />',
  '3. Apply the missing migration. <Check migration="999" />',
  "4. Water the plants.",
  // This spec's own muninn: a port muninn cannot prove restarted yet.
  `5. Restart muninn. <Check migration="086" restart="${PORT}" />`,
  "\n</Lane>\n",
  "</NextMoves>\n",
].join("\n");

const REL_B = "plans/e2e-checks-b.mdx";
const REL_C = "plans/e2e-checks-c.mdx";
const REL_L = "plans/e2e-checks-loose.mdx";
const lanePage = (title: string, steps: string[]) => [`---\ntitle: ${title}\n---\n`, "<NextMoves>\n", '<Lane kind="you">\n', ...steps, "\n</Lane>\n", "</NextMoves>\n"].join("\n");
const B_STEPS = [
  '1. Apply the old migration. <Check migration="086" />',
  '2. Check two machines. <Check migration="086" on="laptop,mini" />',
  '3. Go. <Check migration="086" />',
  '4. Apply a long step whose words run on for a while, so the row ends close to the edge of a narrow screen. <Check migration="999" />',
];
const PAGES: Record<string, string> = {
  [REL_B]: lanePage("Check fixture B", B_STEPS),
  // The same rows as B, other bytes: a stale answer for B would pair here.
  [REL_C]: lanePage("Check fixture C", B_STEPS),
  // A loose list; its third step holds a paragraph, so Done refuses it and its chip stays after its text.
  [REL_L]: lanePage("Check fixture loose", ['1. Apply the loose step. <Check migration="086" />', "", '2. Go. <Check migration="999" />', "", '3. Apply the step with a paragraph. <Check migration="086" />', "", "   A paragraph under it."]),
};

/**
 * Thirty rows in one lane: a tight list, a paragraph, a loose list. Row lengths
 * step through many widths so some row ends just short of the edge at every
 * viewport; rows end in code spans and links; two hold sub-items (no Done
 * there: Done refuses a nested list). Every state and two machine counts.
 */
const REL_30 = "plans/e2e-checks-thirty.mdx";
const WORDS = "apply the change and then read what the probe says about it before you move on to the next".split(" ");
const words = (n: number) => Array.from({ length: n }, (_, i) => WORDS[i % WORDS.length]).join(" ");
const TAGS = ['<Check migration="086" />', '<Check migration="999" />', `<Check migration="086" restart="${PORT}" />`, '<Check migration="086" on="laptop,mini" />', `<Check env="${KEY}" />`];
const tag = (i: number) => TAGS[i % TAGS.length];
const THIRTY_TIGHT = Array.from({ length: 16 }, (_, i) => {
  const n = i + 1;
  if (n === 1) return `1. Go. ${tag(0)}`;
  if (n === 2) return `2. Open the reasons on this row. ${tag(1)}`;
  if (n === 4) return `4. Run \`bun run db:migrate\` ${tag(3)}`;
  if (n === 6) return `6. Read [the runbook](https://example.invalid/runbook) ${tag(5)}`;
  if (n === 9) return `9. Tidy the sub-items. ${tag(8)}\n   - one sub-item\n   - another sub-item`;
  return `${n}. Step ${n}: ${words(3 + ((i * 7) % 29))}. ${tag(i)}`;
});
const THIRTY_LOOSE = Array.from({ length: 14 }, (_, i) => {
  const n = i + 1;
  if (n === 3) return `3. Run \`git push origin main\` ${tag(2)}\n`;
  if (n === 5) return `5. Nest it. ${tag(4)}\n   - a nested row\n`;
  if (n === 8) return `8. See [[e2e-checks]] and [the notes](https://example.invalid/notes) ${tag(7)}\n`;
  return `${n}. Loose ${n}: ${words(2 + ((i * 11) % 31))}. ${tag(i + 1)}\n`;
});
PAGES[REL_30] = lanePage("Check fixture thirty", [...THIRTY_TIGHT, "", "Then, when those hold:", "", ...THIRTY_LOOSE]);

/** «Remove N checked»: two checked steps, one not yet, one unknown, one with no check. */
const REL_R = "plans/e2e-checks-remove.mdx";
PAGES[REL_R] = lanePage("Check fixture remove", [
  '1. Apply the first old migration. <Check migration="086" />',
  '2. Apply the missing one. <Check migration="999" />',
  "3. Water the plants.",
  '4. Apply the second old migration. <Check migration="086" />',
  `5. Restart this muninn. <Check migration="086" restart="${PORT}" />`,
]);

/** A single Done's preview and the all-preview on one lane: two checked steps, nothing written. */
const REL_P = "plans/e2e-checks-panels.mdx";
PAGES[REL_P] = lanePage("Check fixture panels", ['1. Apply the panel step. <Check migration="086" />', '2. Apply the other panel step. <Check migration="086" />']);

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.invalid", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.invalid" };
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore", env: GIT_ENV });

let server: ChildProcess | undefined;
let roServer: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-step-checks-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  for (const [rel, text] of Object.entries(PAGES)) await writeFile(path.join(root, rel), text, "utf8");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "e2e");
  git(root, "config", "user.email", "e2e@example.invalid");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "fixture");
  const boot = (port: number, extra: Record<string, string> = {}) =>
    spawn("bun", ["run", "src/index.ts"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        ...e2eEnv(),
        DATABASE_URL: TEST_DB,
        DASHBOARD_PORT: String(port),
        DASHBOARD_HOST: "127.0.0.1",
        SCHEDULER_ENABLED: "false",
        WIKI_DIR: "",
        WIKI_EXTRA: `${WIKI}=${root}`,
        WORK_MAP_WIKIS: WIKI,
        WIKI_ANSWER_WIKIS: WIKI,
        WIKI_ANSWER_OWNER: "Test Owner (T000001)",
        ...extra,
      },
      stdio: "ignore",
    });
  const roPort = e2ePort("wiki-step-checks/readonly");
  await assertPortFree(PORT);
  await assertPortFree(roPort);
  server = boot(PORT);
  roServer = boot(roPort, { MUNINN_WIKI_READONLY: "1" });
  await Promise.all([waitForOwnServer(server, `${BASE}/api/wiki/pages?wiki=${WIKI}`), waitForOwnServer(roServer, `${RO_BASE}/api/wiki/pages?wiki=${WIKI}`)]);
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  roServer?.kill("SIGTERM");
  if (root) await rm(root, { recursive: true, force: true });
});

const row = (p: Page, text: string) => p.locator(".wiki-article .nm-lane.nm-you .nm-body li", { hasText: text });
const chip = (p: Page, text: string) => row(p, text).locator(":scope > .step-check > .step-chip");

async function openPage(p: Page): Promise<void> {
  await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
  await expect(p.locator(".wiki-article .next-moves")).toBeVisible();
  await p.locator(".wiki-article .nm-lane.nm-you").evaluate((d) => ((d as HTMLDetailsElement).open = true));
}

test.describe.serial("owner-step check chips", () => {
  test("each tagged step shows what its probes proved; the untagged one shows nothing", async ({ page: p }) => {
    await openPage(p);
    await expect(chip(p, "Apply the old migration")).toHaveText("✓");
    await expect(chip(p, "Apply the old migration")).toHaveAttribute("data-state", "ok");
    await expect(chip(p, "Apply the old migration")).toHaveAttribute("title", "migration=086: migration 086 is applied on this machine's database");
    await expect(chip(p, "Apply the missing migration")).toHaveText("○");
    await expect(chip(p, "Add the key")).toHaveText("○");
    await expect(chip(p, "Add the key")).toHaveAttribute("title", new RegExp(`^env=${KEY}: ${KEY} is not in \\.env`));
    await expect(chip(p, "Restart muninn")).toHaveText("?");
    await expect(chip(p, "Restart muninn")).toHaveAttribute("data-state", "unknown");
    await expect(chip(p, "Restart muninn")).toHaveAttribute("title", new RegExp(`restart=${PORT}: muninn cannot prove this yet`));
    await expect(row(p, "Water the plants").locator(".step-check")).toHaveCount(0);
    await expect(p.locator(".wiki-article .step-chip")).toHaveCount(4);
  });

  test("the chip takes no part in Done's name, and Done removes a chipped row", async ({ page: p }) => {
    await openPage(p);
    const li = row(p, "Apply the missing migration");
    await expect(chip(p, "Apply the missing migration")).toBeVisible();
    const done = li.locator("[data-step-done]");
    await expect(done).toHaveAccessibleName("Done: Apply the missing migration.");
    await expect(row(p, "Apply the old migration").locator("[data-step-done]")).toHaveAccessibleName("Done: Apply the old migration.");
    await done.click();
    await expect(li.locator(".wiki-step-done-lines")).toContainText('3. Apply the missing migration. <Check migration="999" />');
    await li.locator("[data-step-done-confirm]").click();
    await expect(row(p, "Apply the missing migration")).toHaveCount(0);
    expect(await readFile(path.join(root, REL), "utf8")).not.toContain("missing migration");
    // The page rendered again with the new hash: the steps left get their chips.
    await p.locator(".wiki-article .nm-lane.nm-you").evaluate((d) => ((d as HTMLDetailsElement).open = true));
    await expect(chip(p, "Apply the old migration")).toHaveText("✓");
    await expect(p.locator(".wiki-article .step-chip")).toHaveCount(3);
  });
});

async function openAt(p: Page, rel: string): Promise<void> {
  await p.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`);
  await expect(p.locator(".wiki-article .next-moves")).toBeVisible();
  await p.locator(".wiki-article .nm-lane.nm-you").evaluate((d) => ((d as HTMLDetailsElement).open = true));
}

const CHECKS = "**/api/wiki/step-checks?*";
const dones = (p: Page) => p.locator(".wiki-article [data-step-done]");
const chips = (p: Page) => p.locator(".wiki-article .step-chip");
/** Each Done's box on its own row, relative to its `li`; `donePageBoxes` below measures the page, where an earlier row growing counts too. */
const doneBoxes = (p: Page) =>
  dones(p).evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    const li = e.closest("li")!.getBoundingClientRect();
    return { x: r.x - li.x, y: r.y - li.y, w: r.width, h: r.height };
  }));
/** A route that answers only when `release` runs. */
function gate(): { wait: Promise<void>; release: () => void } {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  return { wait, release };
}
/** Answer the checks route with the real answer passed through `shape`, under `status`. */
const shaped = (shape: (a: Record<string, unknown>) => unknown, status = 200) => async (route: Route) => {
  const res = await route.fetch();
  await route.fulfill({ response: res, status, body: JSON.stringify(shape(await res.json())) });
};
/** The page has had the answer and the client its turn to draw. */
async function answered(p: Page, done: Promise<unknown>): Promise<void> {
  await done;
  await p.evaluate(() => new Promise((r) => setTimeout(r, 300)));
}

/** Every Done's box in page coordinates: relative to the article's own origin, so a row that grows pushes every later Done and that counts. */
const donePageBoxes = (p: Page) =>
  p.evaluate(() => {
    const art = document.querySelector(".wiki-article:not(.wiki-ask-article)")!.getBoundingClientRect();
    return Array.from(document.querySelectorAll(".wiki-article [data-step-done]")).map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x - art.x, y: r.y - art.y, w: r.width, h: r.height };
    });
  });
type Box = { x: number; y: number; w: number; h: number };
/** How far the Done buttons moved between two measures: the worst edge, and how many moved over 1 px. */
function moved(a: Box[], b: Box[]): { max: number; count: number } {
  expect(b.length).toBe(a.length);
  const d = a.map((x, i) => Math.max(Math.abs(x.x - b[i]!.x), Math.abs(x.y - b[i]!.y), Math.abs(x.w - b[i]!.w), Math.abs(x.h - b[i]!.h)));
  return { max: Math.round(Math.max(0, ...d) * 10) / 10, count: d.filter((v) => v > 1).length };
}
/** Every step on several machines, one of them unknown: the widest answer the route can give. */
const threeMachines = shaped((a) => ({
  ...a,
  steps: (a.steps as Record<string, unknown>[]).map((s) => ({
    ...s,
    state: "unknown",
    machines: ["laptop-with-a-long-name", "mini", "pod"].map((name, k) => ({ name, state: k === 1 ? "unknown" : "ok", why: "", probes: [{ kind: "migration", value: "086", state: "ok", why: `applied on ${name}` }] })),
  })),
}));

/** Two animation frames: what a queued scroll or layout does has run. */
const frames = (p: Page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Listeners on window and document, net of removals, per type (an init script wraps `addEventListener`). */
const LISTENER_COUNT = () => {
  const counts: Record<string, number> = {};
  const keys = new WeakMap<object, Set<string>>();
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const capture = (o: unknown) => (typeof o === "boolean" ? o : !!(o as { capture?: boolean } | undefined)?.capture);
  const ours = (t: EventTarget) => t === window || t === document;
  EventTarget.prototype.addEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, o?: boolean | AddEventListenerOptions) {
    if (fn && ours(this)) {
      const k = `${type}/${capture(o)}/${this === window ? "w" : "d"}`;
      const set = keys.get(fn) ?? new Set();
      if (!set.has(k)) counts[type] = (counts[type] ?? 0) + 1;
      set.add(k);
      keys.set(fn, set);
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, o?: boolean | EventListenerOptions) {
    if (fn && ours(this)) {
      const k = `${type}/${capture(o)}/${this === window ? "w" : "d"}`;
      if (keys.get(fn)?.delete(k)) counts[type] = (counts[type] ?? 0) - 1;
    }
    return remove.call(this, type, fn, o);
  };
  (window as unknown as { listenerCounts: Record<string, number> }).listenerCounts = counts;
};
const listeners = (p: Page) => p.evaluate(() => ({ ...(window as unknown as { listenerCounts: Record<string, number> }).listenerCounts }));

const layout = (p: Page) => p.locator(".wiki-layout");

test.describe("«Remove N checked» (owner-step checks PR 3)", () => {
  test("one preview lists every checked step, one confirm removes exactly those, one log entry; the rest stays", async ({ page: p }) => {
    await openAt(p, REL_R);
    await expect(chips(p)).toHaveCount(4);
    expect(await chips(p).allTextContents()).toEqual(["✓", "○", "✓", "?"]);
    const btn = p.locator(".wiki-article [data-step-done-all]");
    await expect(btn).toHaveCount(1);
    await expect(btn).toHaveText("Remove 2 checked");
    const logBefore = await readFile(path.join(root, "log.md"), "utf8").catch(() => "");
    await btn.click();
    const panel = p.locator(".wiki-article .wiki-step-done-panel");
    await expect(panel).toHaveCount(1);
    await expect(panel.locator(".wiki-step-done-steps li")).toHaveText(["Apply the first old migration.", "Apply the second old migration."]);
    await expect(panel.locator(".wiki-step-done-lines")).toContainText('1. Apply the first old migration. <Check migration="086" />');
    await expect(panel.locator(".wiki-step-done-lines")).toContainText('4. Apply the second old migration. <Check migration="086" />');
    await expect(panel).toContainText("3 steps take new numbers: 2 becomes 1, 3 becomes 2, 5 becomes 3.");
    // Nothing is written by the preview.
    expect(await readFile(path.join(root, REL_R), "utf8")).toBe(PAGES[REL_R]);
    await panel.locator("[data-step-done-all-confirm]").click();
    await expect(p.locator(".wiki-article .wiki-step-done-note")).toHaveText("2 checked steps are removed from the page.");
    await expect(row(p, "Apply the first old migration")).toHaveCount(0);
    await expect(row(p, "Apply the second old migration")).toHaveCount(0);
    expect(await readFile(path.join(root, REL_R), "utf8")).toBe(
      lanePage("Check fixture remove", ['1. Apply the missing one. <Check migration="999" />', "2. Water the plants.", `3. Restart this muninn. <Check migration="086" restart="${PORT}" />`]),
    );
    const logAfter = await readFile(path.join(root, "log.md"), "utf8");
    // One new entry (log.md's entries are not in append order, so count them).
    const entries = (s: string) => s.match(/^## \[/gm)?.length ?? 0;
    expect(entries(logAfter)).toBe(entries(logBefore) + 1);
    expect(logAfter.split("step-done | Check fixture remove").length - 1).toBe(1);
    expect(logAfter).toContain("step-done | Check fixture remove\n- Steps done (2): Apply the first old migration; Apply the second old migration.");
    // The page rendered again: the not-yet and unknown steps keep their chips, and no step is checked, so no button.
    await p.locator(".wiki-article .nm-lane.nm-you").evaluate((d) => ((d as HTMLDetailsElement).open = true));
    await expect(chips(p)).toHaveCount(2);
    expect(await chips(p).allTextContents()).toEqual(["○", "?"]);
    await expect(btn).toHaveCount(0);
  });
});

test.describe("«Remove N checked» and a single Done share one panel", () => {

  test("after a write that left uncommitted edits, the page offers no «Remove N checked», as it offers no Done", async ({ page: p }) => {
    // The write is answered as a failed commit, so the file stays as it was and both steps stay checked.
    await p.route("**/api/wiki/step-done", (route) =>
      route.request().method() === "POST" && route.request().postDataJSON()?.preview !== true
        ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, committed: false, commitReason: "error", uncommitted: true }) })
        : route.continue(),
    );
    await openAt(p, REL_P);
    await expect(chips(p)).toHaveCount(2);
    const all = p.locator(".wiki-article [data-step-done-all]");
    await expect(all).toHaveText("Remove 2 checked");
    await all.click();
    await p.locator(".wiki-article [data-step-done-all-confirm]").click();
    await expect(p.locator(".wiki-article .wiki-step-done-note")).toContainText("the commit failed");
    // The page rendered again and its checks were answered: both ✓ are back, and neither control is.
    await expect(chips(p)).toHaveCount(2);
    expect(await chips(p).allTextContents()).toEqual(["✓", "✓"]);
    await expect(all).toHaveCount(0);
    await expect(dones(p)).toHaveCount(0);
    expect(await readFile(path.join(root, REL_P), "utf8")).toBe(PAGES[REL_P]);
  });
});

test.describe("owner-step check chips on a read-only instance", () => {
  test("MUNINN_WIKI_READONLY=1 draws the chips and offers no «Remove N checked»", async ({ page: p }) => {
    const ro = p.waitForResponse((r) => r.url().includes("/api/wiki/step-checks") && r.url().includes(encodeURIComponent(REL_30)));
    await p.goto(`${RO_BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL_30)}`);
    await answered(p, ro);
    await p.locator(".wiki-article .nm-lane.nm-you").evaluate((d) => ((d as HTMLDetailsElement).open = true));
    await expect(p.locator(".wiki-article .step-chip[data-state=ok]").first()).toBeVisible();
    await expect(p.locator(".wiki-article [data-step-done-all]")).toHaveCount(0);
  });
});
