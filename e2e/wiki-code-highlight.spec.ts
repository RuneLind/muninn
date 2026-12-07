/**
 * Syntax highlighting in a fenced code block, end-to-end, on both surfaces that
 * render one.
 *
 * Three things no unit test can reach, and the reason this file exists:
 *
 *  1. **The colors actually resolve.** `highlightCode` emits `class="tok-kw"`;
 *     whether that turns purple depends on a `--tok-kw` in `shared-styles.ts`
 *     and on the rule not being scoped to some other selector. A test that
 *     asserts on the HTML string is green either way.
 *  2. **Both themes.** The two palettes are separate token blocks, and the
 *     light one is the half nobody looks at while working in dark.
 *  3. ⚠️ **The chat sanitizer.** `/wiki` injects this HTML unsanitized (trusted
 *     disk content), but the chat re-renders every bubble through
 *     `sanitizeHtml`, which STRIPS `class` off a `<span>` unless the value is
 *     allowlisted. So highlighting can be perfect in the reader and colorless
 *     in chat, with every unit test passing — the failure this whole spec is
 *     pointed at. The last case drives the real bundled `sanitizeHtml` on the
 *     real chat page, rather than a copy of the allowlist.
 *
 * Plus the property the unit tests pin on strings, re-checked in the DOM: the
 * fence's `textContent` is byte-identical to the source. That is what a copy
 * button hands over and what the mermaid enhancer reads, so a tokenizer that
 * drops a character is a data bug, not a styling one.
 *
 * No model calls: everything here is markdown → HTML → CSS.
 *
 * ENV PREREQUISITE / SPAWN ENV: as every other spec in this directory — a
 * working `.env` at the repo root, and `e2eEnv()` to keep this muninn off
 * Telegram/Slack and off the host's instance-profile flags.
 */

import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { colorParser, token } from "./contrast.ts";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";

const PORT = e2ePort("wiki-code-highlight");
const BASE = `http://127.0.0.1:${PORT}`;
const WIKI = "e2e-code";
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

/** The expected token colors, as the browser reports them. */
const DARK_KW = "rgb(192, 132, 252)"; // --tok-kw #c084fc
const LIGHT_KW = "rgb(139, 47, 208)"; // --tok-kw #8b2fd0
const DARK_COM = "rgb(125, 135, 152)"; // --tok-com #7d8798

/**
 * The fence body. Deliberately the query from the report that started this —
 * Norwegian comments, doubled-quote escape, a `>=` that must survive escaping,
 * and enough comment lines that a wrong comment color is the thing you see.
 */
const SQL_BODY = [
  "-- Én diagnostisk spørring. Klassifiseringen gjøres på resultatet.",
  "SELECT b.saksnummer, ap.fom_dato",
  "FROM anmodningsperiode ap",
  "WHERE ap.medlperiode_id IS NULL",
  "  AND (ap.tom_dato IS NULL OR ap.tom_dato >= ap.fom_dato)",
  "  AND p.navn IN ('O''BRIEN', 'ANMODNING_OM_UNNTAK')",
  "ORDER BY ap.beh_resultat_id;",
].join("\n");

const PAGE = [
  "---",
  "title: Fence Page",
  "---",
  "",
  "# Fence Page",
  "",
  "**Bold lead.** Prose with `inline code` in it.",
  "",
  "```sql",
  SQL_BODY,
  "```",
  "",
  "```mermaid",
  "graph TD",
  "  A[select] --> B",
  "```",
  "",
  "```html",
  "<b>not highlighted</b>",
  "```",
  "",
].join("\n");

/**
 * The wikilink-in-code fixture. `[[Fence Page]]` RESOLVES in this wiki, which is
 * the half that matters: an unresolvable target only ever produced a dead span,
 * while a resolvable one became a live `<a>` inside the `<pre><code>` with the
 * brackets deleted from the fence's own text — so the reader copied source the
 * file does not contain.
 */
const LINK_FENCE_BODY = [
  "// see [[Fence Page]] for the query",
  "const pages = [[1, 2], [3, 4]];",
].join("\n");

const LINK_PAGE = [
  "---",
  "title: Link Page",
  "---",
  "",
  "# Link Page",
  "",
  "Prose linking to [[Fence Page]], which must stay a real link.",
  "",
  "Write `[[Fence Page]]` to make one.",
  "",
  "```ts",
  LINK_FENCE_BODY,
  "```",
  "",
].join("\n");

/**
 * Contexts that set their own text colour: a link, a FileRef chip, a muted
 * blockquote. Bold and inline code inside them must keep that colour; only
 * the chip's fill and edge are theirs.
 */
const MARKS_PAGE = [
  "---",
  "title: Marks Page",
  "---",
  "",
  "# Marks Page",
  "",
  "Plain **pbold** in the body.",
  "",
  "Link with [**lbold**](https://example.com/a) and [`lcode`](https://example.com/b).",
  "",
  '<FileRef path="src/a.ts">`a.ts`</FileRef>',
  "",
  "> Quote with **qbold** and `qcode` in it.",
  "",
  "See the source (`src/a.ts:12`).",
  "",
  "<FileTree>",
  "",
  "The tree under `ftsrc/`:",
  "",
  "```",
  "ftsrc/",
  "└── a.ts",
  "```",
  "",
  "</FileTree>",
  "",
  "> [!warning] A **ctbold** title",
  "> Callout body.",
  "",
  '<Historic since="muninn#1" note="old">',
  "",
  "Historic **hbold** text.",
  "",
  "</Historic>",
  "",
  "<Checklist>",
  "",
  "- [ ] **cbold** open step",
  "",
  "</Checklist>",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — keep **kbold**. Opus-5.5, 26.10.2026.",
  "- ~~**D2**~~ — dropped **xbold**. Opus-5.5, 26.10.2026.",
  "",
  "</DecisionLog>",
  "",
  '<StatusRows view="tiles">',
  "",
  "- **PRs:** 3 · detail **svbold**",
  "",
  "</StatusRows>",
  "",
  '<AnnotatedCode file="a.ts:1" lang="ts">',
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "Note with **anbold**.",
  "",
  "</AnnotatedCode>",
  "",
  "###### Six with **h6bold**",
  "",
  "### Three with **h3bold**",
  "",
  "| Head **thbold** | b |",
  "|---|---|",
  "| c | d |",
  "",
  '<RuleTree title="Renew?" outcomes="Renew=good">',
  "",
  "- Is it reserved?",
  "  - *No:* → Renew — **LIB-2**",
  "",
  "</RuleTree>",
  "",
].join("\n");

let server: ChildProcess | undefined;
let root = "";

test.beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "muninn-e2e-code-"));
  await writeFile(path.join(root, "fence-page.md"), PAGE, "utf8");
  await writeFile(path.join(root, "link-page.md"), LINK_PAGE, "utf8");
  await writeFile(path.join(root, "marks-page.mdx"), MARKS_PAGE, "utf8");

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
  if (root) await rm(root, { recursive: true, force: true });
});

/** Open the seeded page and wait for the article to render. */
async function openPage(page: import("@playwright/test").Page): Promise<void> {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&page=fence-page`);
  await expect(page.locator("code.language-sql")).toBeVisible();
}

test.describe("Wiki reader: fenced code highlighting", () => {
  test("the SQL fence is tokenized and its text is byte-identical to the source", async ({
    page,
  }) => {
    await openPage(page);
    const fence = page.locator("code.language-sql");

    // Tokenized at all…
    await expect(fence.locator(".tok-kw").first()).toHaveText("SELECT");
    await expect(fence.locator(".tok-com").first()).toContainText("Én diagnostisk");
    expect(await fence.locator("[class^='tok-']").count()).toBeGreaterThan(10);

    // …and the reader's text is still exactly the file's. This is what a copy
    // button hands over; a dropped or duplicated character here is silent.
    expect(await fence.textContent()).toBe(SQL_BODY);
  });
});

test.describe("Wiki reader: code-block chrome (header bar + copy)", () => {

  test("the copy button puts the fence source on the clipboard, spans and all stripped", async ({
    page,
    context,
  }) => {
    // The whole point of highlight.ts's round-trip property, checked where it is
    // actually spent: the reader copies a query and pastes it into psql.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openPage(page);
    const fence = page.locator(".wiki-article .fence").first();
    await fence.hover();
    await fence.locator(".fence-copy").click();
    await expect(fence.locator(".fence-copy")).toHaveClass(/is-done/);

    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(SQL_BODY);
  });
});

test.describe("Chat bubbles: the sanitizer keeps the token classes", () => {
  test("sanitizeHtml(formatWebHtml(fence)) preserves tok-* classes", async ({ page }) => {
    // Drives the REAL bundled functions on the REAL chat page. The chat renders
    // history and streaming deltas through exactly this pair, and the sanitizer's
    // default is to strip `class` — so this is the assertion that fails if the
    // allowlist and the emitter ever drift apart.
    await page.goto(`${BASE}/chat`);
    await page.waitForFunction(
      () =>
        typeof (globalThis as { formatWebHtml?: unknown }).formatWebHtml === "function" &&
        typeof (globalThis as { sanitizeHtml?: unknown }).sanitizeHtml === "function",
    );

    const result = await page.evaluate((body: string) => {
      const g = globalThis as unknown as {
        formatWebHtml: (s: string) => string;
        sanitizeHtml: (h: string, isWeb: boolean) => string;
      };
      const raw = g.formatWebHtml("```sql\n" + body + "\n```");
      const clean = g.sanitizeHtml(raw, true);
      const probe = document.createElement("div");
      probe.innerHTML = clean;
      const code = probe.querySelector("code");
      return {
        rawHasClasses: /class="tok-kw"/.test(raw),
        cleanHasClasses: /class="tok-kw"/.test(clean),
        text: code ? code.textContent : null,
        stillAPre: !!probe.querySelector("pre > code"),
      };
    }, SQL_BODY);

    expect(result.rawHasClasses).toBe(true);
    // The one that matters: survived the allowlist.
    expect(result.cleanHasClasses).toBe(true);
    // …and the sanitizer did not flatten the block or eat a character.
    expect(result.stillAPre).toBe(true);
    expect(result.text).toBe(SQL_BODY);
  });
});

/**
 * A `[[wikilink]]` inside code renders as the bytes on disk.
 *
 * `renderWikiHtml` parks every wikilink as a `\x00`-sentinel BEFORE
 * `formatWebHtml` and restores it over the RENDERED HTML, and that pass used not
 * to be scoped to prose — so a link written inside a fence or inside backticks
 * was substituted like any other and the restore landed inside the `<code>`.
 *
 * Asserted HERE, in a browser, rather than only on the HTML string, because the
 * consequence is a DOM one: `code.textContent` is what the Copy button hands the
 * reader, and the clipboard read below is the only assertion that actually proves
 * what leaves the page.
 */
test.describe("Wiki reader: a wikilink inside code is code", () => {
  test("the fence's text is the file's, and Copy hands over exactly that", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&page=link-page`);
    const fence = page.locator("code.language-ts");
    await expect(fence).toBeVisible();

    // Byte-identical, brackets included…
    expect(await fence.textContent()).toBe(LINK_FENCE_BODY);
    // …and nothing in the fence became a link, resolvable target or not.
    expect(await fence.locator("a.wiki-link, span.wiki-link-missing").count()).toBe(0);

    // The clipboard is the acceptance: this is the string that reaches an editor.
    await fence.hover();
    await page.locator(".fence .fence-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK_FENCE_BODY);
  });

  test("an INLINE code span is protected, and prose on the same page still links", async ({
    page,
  }) => {
    // The guard is not a kill switch — measured on the real corpus, inline spans
    // are the majority of the affected cases, and the prose link beside them is
    // exactly what must not be lost to fixing them.
    await page.goto(`${BASE}/wiki?wiki=${WIKI}&page=link-page`);
    const article = page.locator("#articleWrap");
    await expect(article.locator("a.wiki-link").first()).toBeVisible();

    // The prose link resolved…
    expect(await article.locator("a.wiki-link").count()).toBe(1);
    // …while the backticked one is literal code. `:not(pre > code)` is the INLINE
    // half: the fence's own <code> carries the same text, and `formatWebHtml`
    // does not wrap a plain text block in a <p>, so neither a bare `code` nor a
    // `p code` selector can tell the two apart.
    const inlineCode = article.locator("code:not(pre > code)");
    await expect(inlineCode.filter({ hasText: "[[Fence Page]]" })).toHaveCount(1);
    // …and it is text, not markup: no anchor was substituted into it.
    expect(await inlineCode.locator("a, span.wiki-link-missing").count()).toBe(0);
  });
});

/**
 * Every theme a reader can pick: the two bases and every registry palette (a
 * layer over its base). The prose specs below loop over this, so a new palette
 * is measured without editing them. `minStep` is the chip's L* floor: dark
 * surfaces need the larger step (PR 1 measured the dark chip invisible at 1.9).
 */
const THEMES = [
  { name: "dark", theme: "dark", palette: undefined, minStep: 6 },
  { name: "light", theme: "light", palette: undefined, minStep: 4 },
  ...PALETTES.map((p) => ({ name: p.id, theme: p.base, palette: p.id, minStep: p.base === "dark" ? 6 : 4 })),
];

/** Force one theme the way the picker does: the base, and the palette when one is named. */
async function applyTheme(page: import("@playwright/test").Page, t: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate(([theme, palette]) => {
    document.documentElement.setAttribute("data-theme", theme!);
    if (palette) document.documentElement.setAttribute("data-palette", palette);
    else document.documentElement.removeAttribute("data-palette");
  }, [t.theme, t.palette] as const);
}

/**
 * What bold and an inline-code chip measure against the body text and the
 * surface behind them, in the page's current theme. Bold is compared as a
 * contrast RATIO against the body's; the chip as an L* step, because a ratio
 * reads ~1.04 for any two near-blacks (see the fence test above). The chip's
 * edge is its inset box-shadow composited over its own fill: an edge or a
 * fill step both make a chip visible.
 */
async function proseMarks(page: import("@playwright/test").Page, scope: string) {
  const parse = await colorParser(page);
  return page.evaluate(([sel, parse]) => {
    const root = document.querySelector(sel) as HTMLElement | null;
    const strong = root?.querySelector("strong") as HTMLElement | null;
    const code = root?.querySelector("code:not(pre > code)") as HTMLElement | null;
    const body = strong?.parentElement ?? null;
    if (!root || !strong || !code || !body) return null;
    const lum = (c: number[]): number =>
      c.slice(0, 3)
        .map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        })
        .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const lstar = (c: number[]): number => {
      const y = lum(c);
      return y <= 0.008856 ? y * 903.3 : 116 * Math.pow(y, 1 / 3) - 16;
    };
    const ratio = (a: number[], b: number[]): number => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const behindOf = (el: HTMLElement): number[] => {
      for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if ((c[3] ?? 1) > 0) return c;
      }
      return [255, 255, 255];
    };
    const page = behindOf(body);
    const chip = parse(getComputedStyle(code).backgroundColor);
    // `rgba(r, g, b, a) 0px 0px 0px 1px inset` → the edge colour over the fill.
    const shadow = getComputedStyle(code).boxShadow;
    const sc = shadow === "none" ? null : parse(shadow.slice(0, shadow.indexOf(")") + 1));
    const a = sc ? (sc[3] ?? 1) : 0;
    const edge = sc ? chip.map((v, i) => (i < 3 ? sc[i]! * a + v * (1 - a) : v)) : chip;
    return {
      boldLead:
        ratio(parse(getComputedStyle(strong).color), page) / ratio(parse(getComputedStyle(body).color), page),
      boldWeight: Number(getComputedStyle(strong).fontWeight),
      chipStep: Math.max(Math.abs(lstar(chip) - lstar(page)), Math.abs(lstar(edge) - lstar(page))),
      codeOnChip: ratio(parse(getComputedStyle(code).color), chip),
    };
  }, [scope, parse] as const);
}

/**
 * Every bold run under `scope`, measured against the text it sits in: OKLab
 * lightness and chroma of both colours, the WCAG lead of bold over its
 * context on the background behind it, the hue difference (0 when the
 * context's chroma is under 0.03, where hue is noise), the weight step, and
 * whether the context is at the ink limit (contrast >= 16 on its background,
 * or OKLab L >= 0.99 or <= 0.01). `unlifted` holds the rules.
 */
async function boldLifts(page: import("@playwright/test").Page, scope: string) {
  const parse = await colorParser(page);
  return page.evaluate(([sel, parse]) => {
    const lin = (v: number) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (c: number[]) => 0.2126 * lin(c[0]!) + 0.7152 * lin(c[1]!) + 0.0722 * lin(c[2]!);
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const oklab = (c: number[]) => {
      const [r, g, b] = [lin(c[0]!), lin(c[1]!), lin(c[2]!)];
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
      ];
    };
    const behind = (el: Element): number[] => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if ((c[3] ?? 1) > 0) return c;
      }
      return [255, 255, 255];
    };
    // Prose bold only: a classed <strong> (a callout title, a DecisionLog id)
    // is a component's own label with its own colour rule.
    return Array.from(document.querySelectorAll(`${sel} :is(strong, b):not([class])`)).map((el) => {
      const own = parse(getComputedStyle(el).color);
      const ctx = parse(getComputedStyle(el.parentElement!).color);
      const bg = behind(el);
      const [l1, a1, b1] = oklab(ctx);
      const [l2, a2, b2] = oklab(own);
      const chroma = Math.hypot(a1!, b1!);
      const hueDiff = chroma < 0.03 ? 0 : (Math.abs(Math.atan2(b1!, a1!) - Math.atan2(b2!, a2!)) * 180) / Math.PI;
      return {
        text: (el.textContent || "").slice(0, 24),
        // OKLab lightness of the context and the bold, and which way is "more ink".
        ctxL: l1!,
        ownL: l2!,
        dark: lum(bg) < 0.2,
        // No room to lift: the context is already near the ink limit, or is
        // white or black itself (white on an accent chip).
        atLimit: ratio(ctx, bg) >= 16 || l1! >= 0.99 || l1! <= 0.01,
        weightStep: Number(getComputedStyle(el).fontWeight) - Number(getComputedStyle(el.parentElement!).fontWeight),
        lead: ratio(own, bg) / ratio(ctx, bg),
        hueDiff: hueDiff > 180 ? 360 - hueDiff : hueDiff,
        ctxC: chroma,
        ownC: Math.hypot(a2!, b2!),
      };
    });
  }, [scope, parse] as const);
}

/**
 * The bold runs that break a rule, as readable lines. A run fails when:
 *  1. its lead is under 0.99: it reads fainter than its context;
 *  2. outside the ink limit, its lead is under 1.1 or its hue moved over 15°;
 *  3. outside the ink limit, its lightness moved under 0.06, or, in a context
 *     with chroma >= 0.03, it kept under 0.6x that chroma;
 *  4. at the ink limit, it is under 200 heavier than its context;
 *  5. only when `bodyBold` names the body's own bold run: its context carries
 *     over 0.03 less ink than the body's, yet the run carries under 0.01
 *     less ink than body bold, which undoes the dimming (a struck decision,
 *     a Historic body).
 * "Ink" is OKLab lightness toward white on a dark background (luminance
 * under 0.2) and toward black on a light one, compared on the colours themselves because each context
 * may paint its own background. The numbers are floors for a visible bold,
 * not a pin on --strong-lift's value.
 */
function unlifted(rows: Awaited<ReturnType<typeof boldLifts>>, bodyBold?: string) {
  const ref = bodyBold ? rows.find((r) => r.text === bodyBold) : undefined;
  if (bodyBold && !ref) return [`no body bold "${bodyBold}" on the page`];
  const ink = (l: number, dark: boolean) => (dark ? l : 1 - l);
  return rows
    .filter(
      (r) =>
        r.lead < 0.99 ||
        (!r.atLimit && (r.lead < 1.1 || r.hueDiff > 15)) ||
        // The lift's size and the context's chroma, measured 2026-10-27: the
        // smallest lift is 0.071 (an amber title, clipped to sRGB), and a link's
        // blue keeps 0.65x its chroma once gamut-mapped lighter.
        (!r.atLimit && (Math.abs(r.ownL - r.ctxL) < 0.06 || (r.ctxC >= 0.03 && r.ownC < 0.6 * r.ctxC))) ||
        (r.atLimit && r.weightStep < 200) ||
        (ref !== undefined &&
          ink(r.ctxL, r.dark) < ink(ref.ctxL, ref.dark) - 0.03 &&
          ink(r.ownL, r.dark) > ink(ref.ownL, ref.dark) - 0.01),
    )
    .map(
      (r) =>
        `${r.text} (lead ${r.lead.toFixed(2)}, hue ${r.hueDiff.toFixed(0)}°, L ${r.ctxL.toFixed(2)}→${r.ownL.toFixed(2)}, C ${r.ctxC.toFixed(3)}→${r.ownC.toFixed(3)}, +${r.weightStep})`,
    );
}
