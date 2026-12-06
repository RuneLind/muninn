/**
 * The reader's compact DecisionLog and CaseBoard (reader lenses PR 10, D41,
 * D42, acceptance 11), the same in All and Overview since D45.
 *
 * What only a real page can answer: that Overview moves the newest decision
 * first in the DOM — so a mouse selection and Tab follow the screen, and a
 * question between decisions keeps its place — and hides all but five (not one
 * holding a fact-check mark), that the date cell sits right of the text and
 * under it at 650 px, that the tail leaves the text, that
 * a `#d1` load or an id link into a hidden older decision shows the list, that
 * a case row reads as its compact line with the board's labels and «mer»
 * opens the note, that the `ok` group shows one row and «+ N til», that no
 * lens opens or closes a fold (2026-12-01: a page opens as authored, a reload
 * does not keep a fold the reader opened, and a lens switch leaves the folds
 * as they are), that a #case hash opens its row, that a fold's size leaves
 * out the reader's own text, and (D45) that All renders both blocks compact
 * too — newest first, five-cap, case lines — folding the `none` group behind
 * «+ N ikke kandidat» in every lens, Overview included (D47 as amended
 * 2026-12-01: no count line, a lens switch leaves the fold as it is, a marked
 * case never folds, a hash to a `none` case opens it), keeps the order across
 * lens switches, and
 * reveals a capped decision or a folded case from an id link or a hash load. Also that a case holding a
 * fact-check mark is never folded, that Explain gets a DecisionLog selection
 * in authored order with its folded text, that the article reads the same in
 * both lenses where only a line ref could differ and it has none, and that the decisions pill lands on the
 * page's newest decision across logs.
 *
 * One Norwegian wiki with `idLabels`, instance default Overview, two pages.
 * Synthetic fixtures.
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
import { collapseWithMap, EXPLAIN_FULL_BODY_MAX, locateExcerpt } from "../src/wiki/explain-context.ts";
import { stripFactWrappers } from "../src/format/markdown-ast.ts";

const PORT = e2ePort("wiki-compact-lists");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const WIKI = "e2e-compact";
const REL = "plans/compact.mdx";

const DECISIONS = [1, 2, 3, 4, 5, 6, 7].map(
  (n) => `- **D${n}** — Beslutning nummer ${n} gjelder alle saker. Begrunnelse ${n}. Fag, 0${n}.10 (runde ${n}).`,
);
// A question between decisions keeps its place when Overview reverses them.
DECISIONS.splice(3, 0, "- **S0** — Et spørsmål mellom beslutningene? Spurt fag 03.10.");

const PAGE = [
  "---",
  "title: Compact page",
  "type: plan",
  "plan_status: in-flight",
  "---",
  "",
  "# Compact page",
  "",
  "Se D1 for den eldste beslutningen.",
  "",
  "Se MEL-1 og MEL-5 for to av sakene.",
  "",
  // A line ref: the one thing on this page Overview hides, so the switch shows.
  "Kode sjekket (`src/main/Gate.kt:120-128`).",
  "",
  '<Fold title="Beslutninger">',
  "",
  "<DecisionLog>",
  "",
  ...DECISIONS,
  "- **S1** — Et åpent spørsmål om noe? Spurt fag 07.10.",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
  '<Fold title="Saker">',
  "",
  '<CaseBoard src="cases.yaml" labels="hold:holdt ute,wait:venter,wrong:feil årsavregning,none:ikke kandidat" />',
  "",
  "</Fold>",
  "",
].join("\n");

const CASES = [
  "- id: MEL-1",
  "  status: hold",
  '  note: "Person 1, 2025 · Vedtak: et avslag · **Holdt ute for godt** (D7). Lang forklaring om saken"',
  '  kort: "Holdt ute av 2025-lista (D7)."',
  "  refs: [D7, Q-9]",
  "- id: MEL-2",
  "  status: wait",
  '  note: "Person 2, 2025 · **Blokkert til oppgave 3 er i prod.** Mer tekst"',
  "- id: MEL-3",
  "  status: wrong",
  '  note: "Ingen skilletegn og ingen fet tekst"',
  "- id: MEL-4",
  "  status: ok",
  '  note: "2024 · **På lista.**"',
  "- id: MEL-5",
  "  status: ok",
  '  note: "2024 · **Også på lista.**"',
  "- id: MEL-6",
  "  status: ok",
  '  note: "2025 · **Tredje på lista.**"',
  "- id: MEL-7",
  "  status: none",
  '  note: "Ikke kandidat"',
  "- id: MEL-8",
  "  status: none",
  '  note: "Ikke kandidat"',
  "",
].join("\n");

// Fix round 1: a fact-check mark in an older decision (item 7), a fold whose
// log sits in a `for="dev"` fold (item 9; Overview hid it until 2026-12-01), a board with only `none` cases (item 9), and a
// fold whose size must leave out the reader's own text (item 19).
const MARKS_REL = "plans/marks.mdx";
const MARKS_PAGE = [
  "---",
  "title: Marks page",
  "type: plan",
  "---",
  "",
  "# Marks page",
  "",
  "<DecisionLog>",
  "",
  ...[1, 2, 3, 4, 5, 6, 7].map((n) =>
    n === 1
      ? '- **D1** — Beslutning nummer 1 gjelder <Fact n="1" v="bad">alle saker i 2023</Fact>. Fag, 01.10 (runde 1).'
      : `- **D${n}** — Beslutning nummer ${n} gjelder alle saker. Fag, 0${n}.10 (runde ${n}).`,
  ),
  "",
  "</DecisionLog>",
  "",
  '<Fold title="Ytre">',
  "",
  "Tekst i den ytre folden.",
  "",
  '<Fold title="Utvikler" for="dev">',
  "",
  "<DecisionLog>",
  "",
  "- **D31** — En beslutning for utviklere gjelder her. Fag, 01.10 (runde 1).",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
  "</Fold>",
  "",
  '<Fold title="Ikke kandidater">',
  "",
  '<CaseBoard src="none.yaml" />',
  "",
  "</Fold>",
  "",
  '<Fold title="Liten">',
  "",
  "<DecisionLog>",
  "",
  "- **D21** — Kort beslutning her. Fag, 01.10 (runde 1).",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");
const NONE_CASES = '- id: MEL-9\n  status: none\n  note: "Ikke kandidat"\n';

// Fix round 2: a log of two lists with a paragraph between them (items 3, 7),
// and a ref link to a fold holding a log (item 4).
const MULTI_REL = "plans/multi.mdx";
const dl = (n: number) => `- **D${n}** — Beslutning nummer ${n} gjelder alle saker. Fag, 0${n}.10 (runde ${n}).`;
const MULTI_PAGE = [
  "---",
  "title: Multi page",
  "type: plan",
  "---",
  "",
  "# Multi page",
  "",
  "Se «Gamle beslutninger» for de tre første.",
  "",
  "Kode sjekket (`src/main/Gate.kt:120-128`).",
  "",
  "<DecisionLog>",
  "",
  ...[1, 2, 3].map(dl),
  "",
  "Mellomtekst mellom listene.",
  "",
  ...[4, 5, 6, 7, 8].map(dl),
  "",
  "</DecisionLog>",
  "",
  '<Fold title="Gamle beslutninger">',
  "",
  "<DecisionLog>",
  "",
  "- **D31** — Første gamle beslutning gjelder. Fag, 01.10 (runde 1).",
  "- **D32** — Andre gamle beslutning gjelder. Fag, 02.10 (runde 2).",
  "- **D33** — Tredje gamle beslutning gjelder. Fag, 03.10 (runde 3).",
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");

// PR 673 fix round 1: case notes holding a fact-check mark (item 1), and a
// page whose only lens-relevant content is a top-level DecisionLog (item 3).
const FACT_REL = "plans/fact.mdx";
const FACT_PAGE = [
  "---",
  "title: Fact page",
  "type: plan",
  "---",
  "",
  "# Fact page",
  "",
  '<CaseBoard src="fact-cases.yaml" labels="hold:holdt ute" />',
  "",
].join("\n");
const FACT_CASES = [
  "- id: MEL-11",
  "  status: hold",
  "  note: 'Person 11, 2025 · **Holdt ute.** Gjelder <Fact n=\"1\" v=\"bad\">alle saker i 2023</Fact> og flere'",
  "- id: MEL-12",
  "  status: ok",
  "  note: '2024 · **Første på lista.**'",
  "- id: MEL-13",
  "  status: ok",
  "  note: '2024 · **Andre på lista.** Gjelder <Fact n=\"2\" v=\"bad\">alle saker i 2022</Fact>'",
  "- id: MEL-14",
  "  status: ok",
  "  note: '2024 · **Tredje på lista.**'",
  "",
].join("\n");
// PR 675 fix round 1: `none` cases holding a fact-check mark (item 1), a
// `none` group whose every row is marked (item 2), and a CaseBoard inside a
// Callout, which a heading's peek copies whole (item 5).
const NONE_FACT_REL = "plans/none-fact.mdx";
const NONE_FACT_PAGE = [
  "---",
  "title: None fact page",
  "type: plan",
  "---",
  "",
  "# None fact page",
  "",
  '<CaseBoard src="none-fact.yaml" labels="none:ikke kandidat" />',
  "",
  '<CaseBoard src="none-marked.yaml" />',
  "",
].join("\n");
const NONE_FACT_CASES = [
  "- id: MEL-21",
  "  status: ok",
  "  note: '2024 · **På lista.**'",
  "- id: MEL-22",
  "  status: none",
  "  note: 'Ikke kandidat · Gjelder <Fact n=\"1\" v=\"bad\">alle saker i 2021</Fact>'",
  "- id: MEL-23",
  "  status: none",
  "  note: 'Ikke kandidat'",
  "- id: MEL-24",
  "  status: none",
  "  note: 'Ikke kandidat'",
  "",
].join("\n");
const NONE_MARKED_CASES = [
  "- id: MEL-25",
  "  status: none",
  "  note: 'Ikke kandidat · Gjelder <Fact n=\"2\" v=\"bad\">alle saker i 2020</Fact>'",
  "",
].join("\n");
const NEST_REL = "plans/nest.mdx";
const NEST_PAGE = [
  "---",
  "title: Nest page",
  "type: plan",
  "---",
  "",
  "# Nest page",
  "",
  "Se «Nestet tavle» for sakene.",
  "",
  "## Nestet tavle",
  "",
  "<Callout>",
  "",
  '<CaseBoard src="none.yaml" />',
  "",
  "</Callout>",
  "",
].join("\n");
const PLAIN_REL = "plans/plain.mdx";
const PLAIN_PAGE = [
  "---",
  "title: Plain page",
  "type: plan",
  "---",
  "",
  "# Plain page",
  "",
  "<DecisionLog>",
  "",
  ...[1, 2, 3, 4, 5, 6, 7].map(dl),
  "",
  "</DecisionLog>",
  "",
].join("\n");

// PR 673 fix round 2: a page over EXPLAIN_FULL_BODY_MAX, so the server has to
// find a selection in the source rather than send the whole body. Items under
// 80 characters (the locator's prefix length) and three separators.
const LOCATE_REL = "plans/locate.mdx";
const pad = (from: number) =>
  Array.from(
    { length: 16 },
    (_, k) => `Bakgrunnsavsnitt ${from + k} beskriver hvordan årsavregningen ble gjort før omleggingen, uten noen beslutning.`,
  ).join("\n\n");
const LOCATE_ITEMS = [
  "- **D1** — Beslutning nummer 1 gjelder alle saker. Begrunnelse 1. Fag, 01.10 (runde 1).",
  "- **D2** — Beslutning nummer 2 gjelder alle saker. Begrunnelse 2. Fag, 02.10 (runde 2).",
  "- **D3**: Beslutning nummer 3 gjelder alle saker. Begrunnelse 3. Fag, 03.10 (runde 3).",
  "- **D4** Beslutning nummer 4 gjelder alle saker. Begrunnelse 4. Fag, 04.10 (runde 4).",
  "- **D5** — Beslutning nummer 5 gjelder alle saker. Begrunnelse 5. Fag, 05.10 (runde 5).",
];
const LOCATE_PAGE = [
  "---",
  "title: Locate page",
  "type: plan",
  "---",
  "",
  "# Locate page",
  "",
  pad(1),
  "",
  "Denne siden samler beslutningene om årsavregning for sakene som ble behandlet i fjor og i år.",
  "",
  "<DecisionLog>",
  "",
  "Loggen gjelder bare 2025.",
  "",
  ...LOCATE_ITEMS,
  "",
  "</DecisionLog>",
  "",
  "Teksten etter loggen forklarer hva som skjer videre med sakene som er holdt ute av lista.",
  "",
  pad(101),
  "",
].join("\n");

// PR 673 fix round 2, item 3: a page whose only compact block sits in a fold
// the author left open.
const OPEN_REL = "plans/open.mdx";
const OPEN_PAGE = [
  "---",
  "title: Open page",
  "type: plan",
  "---",
  "",
  "# Open page",
  "",
  '<Fold title="Beslutninger" open="true">',
  "",
  "<DecisionLog>",
  "",
  ...[1, 2, 3].map(dl),
  "",
  "</DecisionLog>",
  "",
  "</Fold>",
  "",
].join("\n");

/** How the server's locator finds `sel` in `source`: the same two steps as
 *  `locateExcerpt` (whole collapsed selection, then its first 80 characters),
 *  over the real `collapseWithMap`. */
const locatedBy = (source: string, sel: string): "full" | "prefix" | null => {
  const body = collapseWithMap(stripFactWrappers(source)).collapsed;
  const needle = collapseWithMap(sel).collapsed.trim();
  if (!needle) return null;
  if (body.includes(needle)) return "full";
  return body.includes(needle.slice(0, 80)) ? "prefix" : null;
};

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

const open_ = async (page: Page, query = "", hash = "", rel = REL) => {
  const seen = watch(page);
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}${query}${hash}`);
  await expect(page.locator(".wiki-article")).toBeVisible();
  return seen;
};

/** The article's rendered text in Overview and in All, from the switch (back
 *  in Overview after). Every article page has the switch since the quiet
 *  header, so "the lenses show the same page" is this text, not its absence.
 *  `innerText` skips a closed `<details>`, so each lens also lists the
 *  elements whose computed `display` is `none`, by index: an element in a
 *  closed fold keeps its own computed `display`, so a lens rule hiding it shows. */
const articleTextByLens = async (page: Page) => {
  const sw = page.locator("#wikiBreadcrumb .wiki-lens-switch");
  await expect(sw).toHaveCount(1);
  const read = async () => {
    const article = page.locator(".wiki-article");
    const hidden = await article.evaluate((root) => {
      const els = Array.from(root.querySelectorAll("*"));
      return {
        count: els.length,
        none: els.flatMap((el, i) =>
          getComputedStyle(el).display === "none" ? [`${i} ${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}`] : [],
        ),
      };
    });
    return { text: await article.innerText(), ...hidden };
  };
  await sw.locator('button[data-lens="overview"]').click();
  const o = await read();
  await sw.locator('button[data-lens="all"]').click();
  const a = await read();
  await sw.locator('button[data-lens="overview"]').click();
  // Same elements in both lenses, or an index names a different element in each.
  expect(o.count).toBe(a.count);
  return { overview: o.text, all: a.text, overviewHidden: o.none, allHidden: a.none };
};

const lensOf = (page: Page) =>
  page.locator(".wiki-article").evaluate((el) => (el.classList.contains("lens-overview") ? "overview" : "all"));

const expectClean = (seen: { failed: string[]; errors: string[] }) => {
  expect(seen.failed).toEqual([]);
  expect(seen.errors).toEqual([]);
};

/** The decision ids on screen, top to bottom. */
const visibleDecisionOrder = (page: Page) =>
  page.locator(".wiki-article li.dl-item.dl-decision").evaluateAll((els) =>
    els
      .filter((e) => (e as HTMLElement).offsetParent !== null)
      .map((e) => ({ id: e.id, y: e.getBoundingClientRect().top }))
      .sort((a, b) => a.y - b.y)
      .map((e) => e.id),
  );

/** The fold by its own title (its summary starts with it; the body is not read). */
const fold = (page: Page, title: string) =>
  page.locator(".wiki-article details.fold").filter({ has: page.locator(":scope > summary", { hasText: new RegExp(`^${title}`) }) });

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-compact-"));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, REL), PAGE, "utf8");
  await writeFile(path.join(root, "plans", "cases.yaml"), CASES, "utf8");
  await writeFile(path.join(root, MARKS_REL), MARKS_PAGE, "utf8");
  await writeFile(path.join(root, "plans", "none.yaml"), NONE_CASES, "utf8");
  await writeFile(path.join(root, MULTI_REL), MULTI_PAGE, "utf8");
  await writeFile(path.join(root, FACT_REL), FACT_PAGE, "utf8");
  await writeFile(path.join(root, "plans", "fact-cases.yaml"), FACT_CASES, "utf8");
  await writeFile(path.join(root, PLAIN_REL), PLAIN_PAGE, "utf8");
  await writeFile(path.join(root, NONE_FACT_REL), NONE_FACT_PAGE, "utf8");
  await writeFile(path.join(root, "plans", "none-fact.yaml"), NONE_FACT_CASES, "utf8");
  await writeFile(path.join(root, "plans", "none-marked.yaml"), NONE_MARKED_CASES, "utf8");
  await writeFile(path.join(root, NEST_REL), NEST_PAGE, "utf8");
  await writeFile(path.join(root, LOCATE_REL), LOCATE_PAGE, "utf8");
  await writeFile(path.join(root, OPEN_REL), OPEN_PAGE, "utf8");
  await writeFile(
    path.join(root, ".wiki-reader.json"),
    JSON.stringify({ language: "no", idLabels: { D: { one: "Beslutning", other: "beslutninger" } } }),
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
      WIKI_EXTRA: `${WIKI}=${root}`,
      WIKI_DEFAULT_LENS: `${WIKI}=overview`,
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

test.describe("Wiki reader: Overview's compact DecisionLog and CaseBoard", () => {
  test("acceptance 11: five decisions newest first with their dates, «Vis alle» for the rest; folds as authored", async ({ page }) => {
    const seen = await open_(page);
    expect(await lensOf(page)).toBe("overview");
    // 2026-12-01: Overview opens no fold; the page opens as authored.
    await expect(fold(page, "Beslutninger")).not.toHaveAttribute("open", /.*/);
    await expect(fold(page, "Saker")).not.toHaveAttribute("open", /.*/);
    await fold(page, "Beslutninger").locator(":scope > summary").click();

    expect(await visibleDecisionOrder(page)).toEqual(["d7", "d6", "d5", "d4", "d3"]);
    const d7 = page.locator("li.dl-item#d7");
    await expect(d7.locator(".dl-when")).toHaveText("Fag, 07.10 · runde 7");
    await expect(d7.locator(".dl-first")).toHaveText("Beslutning nummer 7 gjelder alle saker.");
    // The tail left the text; the cell is right of the text, in its own column.
    await expect(d7.locator(".dl-tail")).toBeHidden();
    const [text, when] = await Promise.all([d7.locator(".dl-text").boundingBox(), d7.locator(".dl-when").boundingBox()]);
    expect(when!.x).toBeGreaterThan(text!.x + text!.width - 1);
    // «mer» opens the rest, which no longer carries the tail.
    await d7.locator("button.dl-more").click();
    await expect(d7.locator(".dl-rest")).toBeVisible();
    await expect(d7.locator(".dl-tail")).toBeHidden();

    // The question keeps today's rendering: no date cell, after the decisions.
    const s1 = page.locator("li.dl-item#s1");
    await expect(s1).toBeVisible();
    await expect(s1.locator(".dl-when")).toHaveCount(0);

    const all = page.locator(".wiki-article button.dl-all");
    await expect(all).toHaveText("Vis alle 7 beslutninger");
    // On a line of its own, not run into the prose after the list.
    expect(await all.evaluate((b) => getComputedStyle(b).display)).toBe("block");
    await all.click();
    expect(await visibleDecisionOrder(page)).toEqual(["d7", "d6", "d5", "d4", "d3", "d2", "d1"]);
    await expect(all).toHaveText("Vis bare de 5 nyeste");
    await all.click();
    await expect(page.locator("li.dl-item#d1")).toBeHidden();
    expectClean(seen);
  });

  /** Explain's `sel` for the selection `fn` makes, and where the page's own
   *  selection is after the reader read it. */
  const explainSel = async (
    page: Page,
    fn: () => void,
    range?: { from: [string, number | string]; to: [string, number | string]; backwards: boolean },
  ) => {
    const sent: string[] = [];
    await page.route("**/api/wiki/explain?**", (route) => {
      sent.push(new URL(route.request().url()).searchParams.get("sel") ?? "");
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `event: done\ndata: ${JSON.stringify({ answer: "Svar." })}\n\n`,
      });
    });
    if (range)
      await page.evaluate(({ from, to, backwards }) => {
        const point = ([selector, at]: [string, number | string]): [Node, number] => {
          const el = document.querySelector(selector);
          if (!el) throw new Error(`no ${selector}`);
          if (at === "end") return [el, el.childNodes.length];
          const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let left = typeof at === "number" ? at : -1;
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const data = (n as Text).data;
            if (typeof at === "string") {
              const k = data.indexOf(at);
              if (k !== -1) return [n, k];
              continue;
            }
            if (left <= data.length) return [n, left];
            left -= data.length;
          }
          // An element offset: the child index itself.
          if (typeof at === "number" && el.childNodes.length >= at) return [el, at];
          throw new Error(`no ${String(at)} in ${selector}`);
        };
        const [s, so] = point(from);
        const [e, eo] = point(to);
        const w = window.getSelection()!;
        if (backwards) w.setBaseAndExtent(e, eo, s, so);
        else {
          const r = document.createRange();
          r.setStart(s, so);
          r.setEnd(e, eo);
          w.removeAllRanges();
          w.addRange(r);
        }
        // On screen, as a reader's selection is: the bar hides while its selection is scrolled away.
        const sw = document.getElementById("articleWrap")!;
        sw.scrollTop += window.getSelection()!.getRangeAt(0).getBoundingClientRect().top - sw.getBoundingClientRect().top - 40;
        document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      }, range);
    else await page.evaluate(fn);
    await expect(page.locator("#wikiExplainBtn")).toBeVisible();
    const after = await page.evaluate(() => {
      const w = window.getSelection()!;
      const li = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest("li")?.id ?? "";
      return { anchor: li(w.anchorNode), anchorOffset: w.anchorOffset, focus: li(w.focusNode), focusOffset: w.focusOffset };
    });
    await page.locator("#wikiExplainBtn").dispatchEvent("mousedown");
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    await page.unroute("**/api/wiki/explain?**");
    return { sel: sent[0]!, after };
  };

  test("PR 673 fix round 1, item 2: Explain gets a DecisionLog selection in authored order, rest and tail included", async ({ page }) => {
    // One item, from inside its first sentence to its end: the folded rest and
    // the date tail come with it, the date cell and «mer» do not.
    let seen = await open_(page);
    await fold(page, "Beslutninger").locator(":scope > summary").click();
    const one = await explainSel(page, () => {
      const li = document.querySelector("li.dl-item#d7")!;
      const text = li.querySelector(".dl-first")!.firstChild!;
      const r = document.createRange();
      r.setStart(text, "Beslutning ".length);
      r.setEnd(li, li.childNodes.length);
      const w = window.getSelection()!;
      w.removeAllRanges();
      w.addRange(r);
      document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(one.sel).toBe("nummer 7 gjelder alle saker. Begrunnelse 7. Fag, 07.10 (runde 7).");
    expect(one.after.anchor).toBe("d7");
    expectClean(seen);

    // Two reordered rows, D7 above D6 on screen: D6 comes first, both whole,
    // each with its list marker and separator as the source spells them.
    seen = await open_(page);
    await fold(page, "Beslutninger").locator(":scope > summary").click();
    const two = await explainSel(page, () => {
      const r = document.createRange();
      r.setStart(document.querySelector("li.dl-item#d7 .dl-first")!.firstChild!, 0);
      const end = document.querySelector("li.dl-item#d6 .dl-first")!.firstChild!;
      r.setEnd(end, end.textContent!.length);
      const w = window.getSelection()!;
      w.removeAllRanges();
      w.addRange(r);
      document.getElementById("articleWrap")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(two.sel.replace(/\s+/g, " ")).toBe(
      "- D6 — Beslutning nummer 6 gjelder alle saker. Begrunnelse 6. Fag, 06.10 (runde 6). " +
        "- D7 — Beslutning nummer 7 gjelder alle saker. Begrunnelse 7. Fag, 07.10 (runde 7).",
    );
    expect(two.after.anchor).toBe("d7");
    expect(locatedBy(PAGE, two.sel)).toBe("full");
    expectClean(seen);
  });

  /** A selection from one point to another, by selector and either a
   *  character offset into its text, the start of a phrase in it, or "end"
   *  (after its last child), sent through Explain; returns the `sel` sent. */
  type Point = [selector: string, at: number | string];
  const explainRange = async (page: Page, from: Point, to: Point, backwards = false) =>
    explainSel(page, () => {}, { from, to, backwards });

  test("PR 673 fix round 2, item 1: the text Explain gets for a DecisionLog selection is found in the page source", async ({ page }) => {
    expect(LOCATE_PAGE.length).toBeGreaterThan(EXPLAIN_FULL_BODY_MAX);
    const fallback = locateExcerpt(LOCATE_PAGE, "finnes ikke på siden");
    const located = (sel: string, needle: string) => {
      const excerpt = locateExcerpt(LOCATE_PAGE, sel);
      expect(excerpt).not.toBe(fallback);
      expect(excerpt).toContain(needle);
    };
    // Explain replaces the article with its answer: each selection opens the page afresh.
    const seen: { failed: string[]; errors: string[] }[] = [];
    const select = async (from: Point, to: Point) => {
      seen.push(await open_(page, "", "", LOCATE_REL));
      expect(await visibleDecisionOrder(page)).toEqual(["d5", "d4", "d3", "d2", "d1"]);
      return (await explainRange(page, from, to)).sel;
    };

    // Two items, D5 above D4 on screen: whole, in source order, D4's bare-space
    // separator as written.
    const two = await select(["li#d5 .dl-first", 0], ["li#d4 .dl-first", 10]);
    expect(two.replace(/\s+/g, " ")).toBe(
      "- D4 Beslutning nummer 4 gjelder alle saker. Begrunnelse 4. Fag, 04.10 (runde 4). " +
        "- D5 — Beslutning nummer 5 gjelder alle saker. Begrunnelse 5. Fag, 05.10 (runde 5).",
    );
    expect(locatedBy(LOCATE_PAGE, two)).toBe("full");
    located(two, "**D4** Beslutning nummer 4");

    // Three items, D3's colon separator included.
    const three = await select(["li#d5 .dl-first", 5], ["li#d3 .dl-first", 10]);
    expect(three.replace(/\s+/g, " ").startsWith("- D3: Beslutning nummer 3")).toBe(true);
    expect(locatedBy(LOCATE_PAGE, three)).toBe("full");
    located(three, "**D3**: Beslutning nummer 3");

    // From the log's own intro paragraph into the top item: the items between
    // come in source order.
    const intro = await select(["section.decision-log", "Loggen"], ["li#d5 .dl-first", 20]);
    expect(intro.replace(/\s+/g, " ").startsWith("Loggen gjelder bare 2025. - D1 — Beslutning nummer 1")).toBe(true);
    expect(locatedBy(LOCATE_PAGE, intro)).toBe("full");
    located(intro, "Loggen gjelder bare 2025.");

    // From the prose before the log: the tag line between them is not on the
    // page, so the locator finds the prose's first 80 characters.
    const before = await select([".wiki-article", "Denne siden"], ["li#d5 .dl-first", 20]);
    expect(before.startsWith("Denne siden samler")).toBe(true);
    expect(locatedBy(LOCATE_PAGE, before)).toBe("prefix");
    located(before, "Denne siden samler");

    // From the middle of D2, near the bottom, into the prose after the log:
    // the passage starts at D1, the first item of the stretch.
    const after = await select(["li#d2 .dl-first", 11], [".wiki-article", "hva som skjer"]);
    expect(after.replace(/\s+/g, " ").startsWith("- D1 — Beslutning nummer 1")).toBe(true);
    expect(after).toContain("Teksten etter loggen forklarer");
    expect(locatedBy(LOCATE_PAGE, after)).toBe("prefix");
    located(after, "**D1** — Beslutning nummer 1");

    // One item from its chip: the separator between chip and text is there.
    const chip = await select(["li#d3 .dl-id", 0], ["li#d3", "end"]);
    expect(chip).toBe("D3: Beslutning nummer 3 gjelder alle saker. Begrunnelse 3. Fag, 03.10 (runde 3).");
    expect(locatedBy(LOCATE_PAGE, chip)).toBe("full");
    located(chip, "**D3**: Beslutning nummer 3");
    seen.forEach(expectClean);
  });
});
