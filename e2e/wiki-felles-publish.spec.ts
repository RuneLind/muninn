/**
 * ⇪ Felles in the /wiki reader's breadcrumb: the dialog that runs
 * `publiser-felles-wiki.ts` on the open page, or copies its command line.
 *
 * What the unit tests cannot reach: the payload field arriving in the shell
 * (`fellesPublish` → the button), the button only on the allowlisted wiki, the
 * dialog's two runs reaching a real spawn with the checkbox's flag, the remove
 * flow's dry run and confirm reaching `--fjern`, and the
 * copied command naming the served root.
 *
 * `FELLES_WIKI_PUBLISH_BIN` is a STUB `.ts` that prints its argv and exits 0
 * (3 for `FAIL_REL`), so nothing here reaches gcloud or a bucket. For
 * `--status --json` it prints a status in which `REL` is `endret` until a real
 * `--synk` or a real publish of `REL` has run (the `synced` control file), so
 * the sync flow can be driven end to end. Without `--tillat-ident` the status
 * calls `REL` `avvist`. Files in `ctl` steer it: `status-delay` and `run-delay`
 * (ms, default 700), `status-fail` (`--status` exits 2), `synk-refuse`
 * (`--synk` prints the real script's summary with 2 refused and exits 1, as
 * the real script does with a refused page).
 */

import { test, expect, type Page, type Route } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { contrastOf } from "./contrast.ts";
import {
  FELLES_BTN_ID,
  FELLES_STALE_CLASS,
  FELLES_SYNC_BTN_ID,
} from "../src/dashboard/views/components/wiki-felles-publish.ts";

const BTN = `#${FELLES_BTN_ID}`;
/** The refused marker's class, as a literal so the spec loads against a module without it. */
const FELLES_REFUSED_CLASS = "wiki-felles-refused";
const PORT = e2ePort("wiki-felles-publish");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

const WIKI = "e2e-felles";
const OTHER = "e2e-felles-other";
const REL = "plans/2026-09-29-vedtak.mdx";
const PAGE = ["---", "title: Vedtak", "---", "", "# Vedtak", "", "Body.", ""].join("\n");
/** The stub exits 3 for this page, so a failing run can be driven. */
const FAIL_REL = "plans/2026-09-30-feiler.mdx";
/** The stub's status calls this page `avvist`, unmasked. */
const REFUSED_REL = "plans/2026-10-01-avvist.mdx";

let server: ChildProcess | undefined;
let root = "";
let otherRoot = "";
let stub = "";
let ctl = "";

test.beforeAll(async () => {
  root = realpathSync(await mkdtemp(path.join(tmpdir(), "muninn-e2e-felles-")));
  otherRoot = await mkdtemp(path.join(tmpdir(), "muninn-e2e-felles-other-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, FAIL_REL), PAGE.replace(/Vedtak/g, "Feiler"), "utf8");
  await writeFile(path.join(root, REFUSED_REL), PAGE.replace(/Vedtak/g, "Avvist"), "utf8");
  await writeFile(path.join(otherRoot, "page.md"), "# Other\n", "utf8");
  stub = path.join(root, "..", `felles-stub-${process.pid}.ts`);
  ctl = await mkdtemp(path.join(tmpdir(), "muninn-e2e-felles-ctl-"));
  const page = (relPath: string, tilstand: string, extra: Record<string, unknown> = {}) => ({
    relPath,
    tilstand,
    endredeFiler: [],
    avslag: [],
    advarsler: [],
    ...extra,
  });
  const statusFor = (synced: boolean, ident: boolean) => ({
    "bøtte": "e2e-bucket",
    sider: [
      !ident
        ? page(REL, "avvist", { avslag: ["NAVident"] })
        : page(REL, synced ? "uendret" : "endret", synced ? {} : { endredeFiler: [REL, "plans/2026-09-29-vedtak.data.json"] }),
      page(FAIL_REL, "uendret"),
      page(REFUSED_REL, "avvist", { avslag: ["e-post"] }),
      page("[skjult sti: 1 funn]", "avvist", { avslag: ["fødselsnummer"] }),
    ],
    "foreldreløse": ["plans/gammel.data.json"],
    "muligensForeldreløse": ["plans/kanskje.csv"],
  });
  const statuses: Record<string, unknown> = {};
  for (const synced of [false, true]) for (const ident of [false, true]) statuses[`${synced}/${ident}`] = statusFor(synced, ident);
  await writeFile(
    stub,
    `const ctl = ${JSON.stringify(ctl)};\n` +
      "const has = (n) => Bun.file(ctl + '/' + n).exists();\n" +
      "const num = async (n, d) => ((await has(n)) ? Number(await Bun.file(ctl + '/' + n).text()) : d);\n" +
      "const argv = process.argv.slice(2);\n" +
      "if (argv.includes('--status')) {\n" +
      // The bucket is read when the status starts, as the real listing is, and
      // answered after the delay.
      "  const fail = await has('status-fail');\n" +
      `  const statuses = ${JSON.stringify(statuses)};\n` +
      "  const out = JSON.stringify(statuses[`${await has('synced')}/${argv.includes('--tillat-ident')}`]);\n" +
      "  await Bun.sleep(await num('status-delay', 700));\n" +
      "  if (fail) { console.error('Feil: gcloud mangler'); process.exit(2); }\n" +
      "  console.log(out);\n" +
      "  process.exit(0);\n" +
      "}\n" +
      // Slow enough that the in-flight case can press Escape mid-run.
      "await Bun.sleep(await num('run-delay', 700));\n" +
      "const real = !argv.includes('--dry-run');\n" +
      `if (real && (argv.includes('--synk') || argv.includes(${JSON.stringify("./" + REL)}))) await Bun.write(ctl + '/synced', '1');\n` +
      'console.log("ARGS " + JSON.stringify(argv));\n' +
      'console.log("  https://example.test/wiki?wiki=melosys-felles&relPath=x");\n' +
      // The real script's last line on a run that finished; a crash prints none.
      "if (argv.includes('--synk') && (await has('synk-refuse'))) {\n" +
      "  console.log(real ? '\\nOppsummering: 1 lastet opp, 2 avvist, 0 feilet, 0 mangler lokalt.' : '\\nOppsummering: 1 klar(e), 2 avvist, 0 mangler lokalt.');\n" +
      "  process.exit(1);\n" +
      "}\n" +
      `if (argv.includes(${JSON.stringify(FAIL_REL)}) || argv.includes(${JSON.stringify("./" + FAIL_REL)})) process.exit(3);\n`,
    "utf8",
  );

  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...e2eEnv(),
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      WIKI_EXTRA: `${WIKI}=${root},${OTHER}=${otherRoot}`,
      FELLES_WIKI_PUBLISH_BIN: stub,
      FELLES_WIKI_PUBLISH_WIKIS: WIKI,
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
  if (otherRoot) await rm(otherRoot, { recursive: true, force: true });
  if (stub) await rm(stub, { force: true });
  if (ctl) await rm(ctl, { recursive: true, force: true });
});

test.describe("Wiki reader: ⇪ Felles", () => {
  test("dry run and publish reach the script with the checkbox's flag", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await page.locator(BTN).click();
    const dialog = page.locator("dialog.wiki-felles");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "Dry run" }).click();
    const out = dialog.locator(".wiki-felles-out");
    await expect(out).toContainText(`ARGS ${JSON.stringify(["--dry-run", "--tillat-ident", root, "./" + REL])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/Dry run passed/);
    await expect(out.locator("a")).toHaveAttribute("href", /^https:\/\/example\.test\//);

    await dialog.getByRole("checkbox").uncheck();
    await dialog.getByRole("button", { name: "Publish" }).click();
    await expect(out).toContainText(`ARGS ${JSON.stringify([root, "./" + REL])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Published/);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("remove dry-runs first, and only Confirm remove reaches --fjern for real", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await page.locator(BTN).click();
    const dialog = page.locator("dialog.wiki-felles");
    const out = dialog.locator(".wiki-felles-out");
    const confirm = dialog.locator(".wiki-felles-confirm");
    await expect(confirm).toBeHidden();

    await dialog.getByRole("button", { name: "Remove…" }).click();
    await expect(out).toContainText(`ARGS ${JSON.stringify(["--fjern", "--dry-run", "--ja", "--", REL])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Dry run: this is the object a remove deletes/);
    await expect(confirm).toBeVisible();

    // Cancel withdraws the offer without a run.
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toBeHidden();

    await dialog.getByRole("button", { name: "Remove…" }).click();
    await confirm.getByRole("button", { name: "Confirm remove" }).click();
    await expect(out).toContainText(`ARGS ${JSON.stringify(["--fjern", "--ja", "--", REL])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Removed/);
    await expect(confirm).toBeHidden();
  });

  test("a remove dry run that fails offers no confirm, and any other run withdraws one", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(FAIL_REL)}`);
    await page.locator(BTN).click();
    const dialog = page.locator("dialog.wiki-felles");
    await dialog.getByRole("button", { name: "Remove…" }).click();
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Delete failed/);
    await expect(dialog.locator(".wiki-felles-confirm")).toBeHidden();
    await page.keyboard.press("Escape");

    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await page.locator(BTN).click();
    await dialog.getByRole("button", { name: "Remove…" }).click();
    await expect(dialog.locator(".wiki-felles-confirm")).toBeVisible();
    await dialog.getByRole("button", { name: "Dry run" }).click();
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/Dry run passed/);
    await expect(dialog.locator(".wiki-felles-confirm")).toBeHidden();
  });

  for (const scheme of ["light", "dark"] as const) {
  }

  test("a wiki not in FELLES_WIKI_PUBLISH_WIKIS has no button", async ({ page }) => {
    await page.goto(`${BASE}/wiki?wiki=${OTHER}&relPath=page.md`);
    await expect(page.locator("#wikiShareBtn")).toBeVisible();
    await expect(page.locator(BTN)).toHaveCount(0);
    await expect(page.locator(CHIP)).toHaveCount(0);
  });
});

const CHIP = `#${FELLES_SYNC_BTN_ID}`;

/** Drop the route's 30 s status cache with a real (stubbed) run — only a run
 *  that could change the bucket drops it — then clear every control file. The
 *  files go after the run: a sync a previous test left in flight writes
 *  `synced` when it ends, and the run below waits for it. */
async function resetStub(): Promise<void> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${BASE}/api/wiki/felles-publish`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ wiki: WIKI, relPath: REL, action: "remove", dryRun: false }),
    });
    if (res.status === 200) break;
    // A run a previous test left in flight holds the slot.
    if (res.status !== 409 || i > 20) throw new Error(`reset run answered ${res.status}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  await rm(ctl, { recursive: true, force: true });
  await mkdir(ctl, { recursive: true });
}
const control = (name: string, value = "1") => writeFile(path.join(ctl, name), value, "utf8");

test.describe("Wiki reader: Felles sync status", () => {
  test("the chip counts changed pages, and the dialog lists them", async ({ page }) => {
    await resetStub();
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    // The article renders while the status (a 700 ms stub) is still loading.
    await expect(page.locator("#articleWrap h1").first()).toHaveText("Vedtak");
    await expect(page.locator(CHIP)).toHaveText(/^Felles: (checking…|1 changed)$/);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await page.locator(CHIP).click();
    const dialog = page.locator("dialog.wiki-felles-sync-dialog");
    await expect(dialog).toBeVisible();
    const changed = dialog.locator(".wiki-felles-section.changed");
    await expect(changed.getByRole("link", { name: REL })).toBeVisible();
    await expect(changed).toContainText("plans/2026-09-29-vedtak.data.json");
    // A masked path is text, never a link; refusals and orphans are listed.
    const refused = dialog.locator(".wiki-felles-section.refused");
    await expect(refused).toContainText("[skjult sti: 1 funn]");
    await expect(refused).toContainText("fødselsnummer");
    await expect(refused.getByRole("link")).toHaveText([REFUSED_REL]);
    await expect(dialog.locator(".wiki-felles-section.orphans")).toContainText("plans/gammel.data.json");
    const maybe = dialog.locator(".wiki-felles-section.maybe-orphans");
    await expect(maybe).toContainText("plans/kanskje.csv");
    await expect(maybe).toContainText("may still name them");
    await expect(maybe).not.toContainText("--fjern");
    // A page's own path is not repeated among its files.
    await expect(changed.locator(".wiki-felles-files li")).toHaveText(["page changed", "plans/2026-09-29-vedtak.data.json"]);
    await expect(dialog.getByRole("button", { name: "Publish changed (1)" })).toBeEnabled();
  });

  for (const scheme of ["light", "dark"] as const) {
  }

  test("Publish changed sends --synk, and the chip and the marker refresh", async ({ page }) => {
    await resetStub();
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await page.locator(CHIP).click();
    const dialog = page.locator("dialog.wiki-felles-sync-dialog");
    const out = dialog.locator(".wiki-felles-out");

    await dialog.getByRole("button", { name: "Dry run" }).click();
    await expect(out).toContainText(`ARGS ${JSON.stringify(["--synk", "--dry-run", "--tillat-ident", root])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Dry run passed/);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");

    await dialog.getByRole("button", { name: "Publish changed (1)" }).click();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();
    await expect(out).toContainText(`ARGS ${JSON.stringify(["--synk", "--tillat-ident", root])}`);
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Published the changed pages/);
    await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
    await expect(dialog.getByRole("button", { name: "Publish changed (0)" })).toBeDisabled();
    await expect(dialog.locator(".wiki-felles-section.changed")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(BTN)).not.toHaveClass(new RegExp(FELLES_STALE_CLASS));
  });

  test("unchecking --tillat-ident reloads the dialog's status with the flag off", async ({ page }) => {
    await resetStub();
    const flags: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/wiki/felles-status")) flags.push(new URL(r.url()).searchParams.get("allowIdent") ?? "");
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await page.locator(CHIP).click();
    const dialog = page.locator("dialog.wiki-felles-sync-dialog");
    await expect(dialog.getByRole("button", { name: "Publish changed (1)" })).toBeEnabled();
    await dialog.getByRole("checkbox").uncheck();
    // Without the flag the page is refused, so nothing is left to publish.
    await expect(dialog.getByRole("button", { name: "Publish changed (0)" })).toBeDisabled();
    await expect(dialog.locator(".wiki-felles-section.refused")).toContainText(REL);
    expect(flags).toContain("0");
    // The chip and the marker keep the default.
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await dialog.getByRole("checkbox").check();
    await expect(dialog.getByRole("button", { name: "Publish changed (1)" })).toBeEnabled();
  });

  test("a publish while the first status is still loading refreshes the chip and clears the marker", async ({ page }) => {
    await resetStub();
    await control("status-delay", "2500");
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: checking…");
    await page.locator(BTN).click();
    const dialog = page.locator("dialog.wiki-felles");
    await dialog.getByRole("button", { name: "Publish" }).click();
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Published/);
    await page.keyboard.press("Escape");
    // The status sent before the publish must not be the last word.
    await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed", { timeout: 10_000 });
    await expect(page.locator(BTN)).not.toHaveClass(new RegExp(FELLES_STALE_CLASS));
  });

  // The run reaches the server (route.fetch), and the reader then sees an answer
  // it cannot read: the bucket may have changed, so the status must refresh.
  const unknownOutcomes: { name: string; answer: (route: Route) => Promise<void> }[] = [
    { name: "the connection drops", answer: (route) => route.abort("failed") },
    { name: "a 500 page", answer: (route) => route.fulfill({ status: 500, contentType: "text/html", body: "<h1>500</h1>" }) },
    { name: "a 200 that is not JSON", answer: (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>proxy</p>" }) },
    {
      name: "a 504",
      answer: (route) => route.fulfill({ status: 504, json: { error: "The sync did not return in time and was stopped.", reason: "timeout" } }),
    },
  ];
  for (const { name, answer } of unknownOutcomes) {
    test(`Publish changed refreshes the status when ${name} after the run`, async ({ page }) => {
      await resetStub();
      await page.route("**/api/wiki/felles-publish", async (route) => {
        await route.fetch();
        await answer(route);
      });
      await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
      await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
      await page.locator(CHIP).click();
      const dialog = page.locator("dialog.wiki-felles-sync-dialog");
      await dialog.getByRole("button", { name: "Publish changed (1)" }).click();
      await expect(dialog.locator(".wiki-felles-status")).toHaveClass(/\berr\b/);
      await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
      await expect(dialog.locator('[data-felles="sync"]')).toHaveText("Publish changed (0)");
      await expect(dialog.locator('[data-felles="sync"]')).toBeDisabled();
    });
  }

  for (const { name, answer } of [unknownOutcomes[0]!, unknownOutcomes[3]!]) {
    test(`a page publish refreshes the status when ${name} after the run`, async ({ page }) => {
      await resetStub();
      await page.route("**/api/wiki/felles-publish", async (route) => {
        await route.fetch();
        await answer(route);
      });
      await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
      await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
      await expect(page.locator(BTN)).toHaveClass(new RegExp(FELLES_STALE_CLASS));
      await page.locator(BTN).click();
      const dialog = page.locator("dialog.wiki-felles");
      await dialog.getByRole("button", { name: "Publish" }).click();
      await expect(dialog.locator(".wiki-felles-status")).toHaveClass(/\berr\b/);
      await page.keyboard.press("Escape");
      await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
      await expect(page.locator(BTN)).not.toHaveClass(new RegExp(FELLES_STALE_CLASS));
    });
  }

  test("an older status answer that arrives after a newer one is not painted", async ({ page }) => {
    await resetStub();
    // The first status (sent before the publish, so it reads «1 changed») is
    // held until the one sent after the publish has been answered.
    let first = true;
    let releaseOld!: () => void;
    const oldHeld = new Promise<void>((r) => (releaseOld = r));
    let oldAnswered!: () => void;
    const oldDone = new Promise<void>((r) => (oldAnswered = r));
    await page.route("**/api/wiki/felles-status*", async (route) => {
      const isOld = first;
      first = false;
      const response = await route.fetch();
      if (isOld) {
        await oldHeld;
        await route.fulfill({ response });
        oldAnswered();
        return;
      }
      await route.fulfill({ response });
      releaseOld();
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: checking…");
    await page.locator(BTN).click();
    const dialog = page.locator("dialog.wiki-felles");
    await dialog.getByRole("button", { name: "Publish" }).click();
    await expect(dialog.locator(".wiki-felles-status")).toHaveText(/^Published/);
    await page.keyboard.press("Escape");
    await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
    await oldDone;
    await page.waitForTimeout(300);
    await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
    await expect(page.locator(BTN)).not.toHaveClass(new RegExp(FELLES_STALE_CLASS));
  });

  test("the dialog keeps the status for its current flag when an older one answers last", async ({ page }) => {
    await resetStub();
    // The flag-off status is held until the dialog's flag-on reload is answered.
    let releaseOff!: () => void;
    const offHeld = new Promise<void>((r) => (releaseOff = r));
    let offAnswered!: () => void;
    const offDone = new Promise<void>((r) => (offAnswered = r));
    let sawOff = false;
    await page.route("**/api/wiki/felles-status*", async (route) => {
      const off = new URL(route.request().url()).searchParams.get("allowIdent") === "0";
      if (off) sawOff = true;
      const response = await route.fetch();
      if (off) {
        await offHeld;
        await route.fulfill({ response });
        offAnswered();
        return;
      }
      await route.fulfill({ response });
      if (sawOff) releaseOff();
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await page.locator(CHIP).click();
    const dialog = page.locator("dialog.wiki-felles-sync-dialog");
    await dialog.getByRole("checkbox").uncheck();
    await dialog.getByRole("checkbox").check();
    await offDone;
    await page.waitForTimeout(300);
    await expect(dialog.getByRole("button", { name: "Publish changed (1)" })).toBeEnabled();
    await expect(dialog.locator(".wiki-felles-section.changed").getByRole("link", { name: REL })).toBeVisible();
  });

  test("a sync with the flag off refreshes the chip too", async ({ page }) => {
    await resetStub();
    // The stub refuses REL without --tillat-ident, so the dialog's first flag-off
    // status is answered with the flag-on one: one changed page to publish.
    let rewritten = false;
    await page.route("**/api/wiki/felles-status*", async (route) => {
      const url = route.request().url();
      if (!rewritten && new URL(url).searchParams.get("allowIdent") === "0") {
        rewritten = true;
        return route.fulfill({ response: await route.fetch({ url: url.replace("allowIdent=0", "allowIdent=1") }) });
      }
      return route.continue();
    });
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(REL)}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: 1 changed");
    await page.locator(CHIP).click();
    const dialog = page.locator("dialog.wiki-felles-sync-dialog");
    await dialog.getByRole("checkbox").uncheck();
    await expect(dialog.getByRole("button", { name: "Publish changed (1)" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Publish changed (1)" }).click();
    await expect(dialog.locator(".wiki-felles-out")).toContainText(`ARGS ${JSON.stringify(["--synk", root])}`);
    await expect(page.locator(CHIP)).toHaveText("Felles: 0 changed");
  });
});

/** Counts the reader's status requests. */
function statusTraffic(page: Page): { started: () => number } {
  let started = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/wiki/felles-status")) started++;
  });
  return { started: () => started };
}
