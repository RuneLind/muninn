/**
 * A `<TryRule>` (a rule with a number to drag, `src/format/try-rule-view.ts`)
 * in the /wiki reader: a real muninn over a throwaway wiki.
 *
 * What a unit test cannot show: a mouse held on the slider, or in the picture,
 * keeps its hold while the picture changes under it; a finger that scrolls the
 * page changes nothing; the slider's thumb stands
 * under the picture's own line, from end to end; the keys go through the stops;
 * the table button swaps the tables in, and paper has them; an exported file
 * opened from disk answers the same; nothing under the text moves when the
 * text gets longer; nothing pushes the page sideways on a
 * phone; and the words read at 4.5:1 in both themes.
 *
 * With TRY_RULE_SHOTS=<folder> it also writes a screenshot of each page in
 * light and dark at 1440, 1280, 390 and 320 px.
 *
 * Synthetic fixtures only: an invented parcel service and library.
 */

import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REVEAL_EVENT } from "../src/dashboard/views/components/wiki-hash-target.ts";
import { e2eEnv } from "./e2e-env.ts";
import { e2ePort } from "./ports.ts";
import { paintedContrast } from "./contrast.ts";

const PORT = e2ePort("wiki-try-rule");
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const SHOTS = process.env.TRY_RULE_SHOTS;

const table = (head: string, rows: string[]) => [`| ${head} |`, `|${"---|".repeat(head.split("|").length)}`, ...rows.map((r) => `| ${r} |`)].join("\n");
const rule = (title: string, head: string, rows: string[], examples: string, cases: string[]) => `<TryRule title="${title}">\n\n${table(head, rows)}\n\n${table(examples, cases)}\n\n</TryRule>\n`;

const PARCEL = rule(
  "What does the parcel cost?",
  "Name | Rule",
  ["Weight | 0–20 kg", "Price per kg | $3", "Ceiling | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Ceiling"],
  "Example | Weight | Postage",
  ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"],
);
const LOAN = rule(
  "Hva må låneren betale?",
  "Navn | Regel",
  ["Lån | 0–50 000 kr", "Fribeløp | 9 500 kr", "Rente | 7,5 %", "Vanlig rente | Rente × Lån", "40 %-grensen | 40 % × (Lån − Fribeløp), minst 0", "**Å betale** | det laveste av Vanlig rente og 40 %-grensen, rundet ned"],
  "Eksempel | Lån | Rente | Vanlig rente | Å betale",
  ["Middels lån i år | 11 000 kr | | 825 kr | 600 kr", "Stort lån i fjor | 40 000 kr | 7,0 % | 2 800 kr | 2 800 kr", "Stort lån i år | 40 000 kr | | 3 000 kr | 3 000 kr", "Lite lån | 9 000 kr | | | 0 kr"],
);
const LATE = rule("What does a late book cost?", "Name | Rule", ["Days late | 0–60 days", "Fee | $0.50", "**To pay** | Fee × Days late"], "Example | Days late | To pay", ["Ten days | 10 days | $5"]);
const SALE = rule("What does the sale save?", "Name | Rule", ["Discount | 0–100 %", "Price | $80", "**Saved** | Price × Discount"], "Example | Discount | Saved", ["A small sale | 20 % | $16"]);
const RATE = rule("Hva koster lånet?", "Navn | Regel", ["Rente | 2–8,5 %", "Lån | 2 000 kr", "**Per år** | Lån × Rente"], "Eksempel | Rente | Per år", ["I dag | 4,5 % | 90 kr"]);
// Its parts take over at 99 650 and 144 003 kr: too near for a phone, not for a wide screen.
const FEE = rule(
  "Hva er avgiften?",
  "Navn | Regel",
  ["Inntekt | 0–200 000 kr", "Tak | 12 182,65 kr", "Lav | 10 % × Inntekt", "Mellom | 4 982,50 kr + 5 % × Inntekt", "**Avgift** | det laveste av Lav og (det laveste av Mellom og Tak)"],
  "Eksempel | Inntekt | Avgift",
  ["Liten | 50 000 kr | 5 000 kr", "Middels | 120 000 kr | 10 982,50 kr", "Stor | 180 000 kr | 12 182,65 kr"],
);
// At 8 000 and 9 400 kg: the part between has room for its name, and not for both numbers.
const CLOSE = rule(
  "What does the crate cost?",
  "Name | Rule",
  ["Weight | 0–20 000 kg", "Most | $25 400", "Light | $3 × Weight", "Mid | $16 000 + $1 × Weight", "**Postage** | the lower of Light and (the lower of Mid and Most)"],
  "Example | Weight | Postage",
  ["Small | 5 000 kg | $15 000", "Middle | 9 000 kg | $25 000", "Large | 18 000 kg | $25 400"],
);
// Right before the end, where the number stands out past the picture.
const EDGE = rule("Hva er gebyret?", "Navn | Regel", ["Inntekt | 0–200 000 kr", "Tak | 19 950 kr", "Lav | 10 % × Inntekt", "**Gebyr** | det laveste av Lav og Tak"], "Eksempel | Inntekt | Gebyr", ["Liten | 50 000 kr | 5 000 kr", "Stor | 200 000 kr | 19 950 kr"]);
// Long names: the sentence, the line of an example's own numbers and the list take 1 to 8 lines, and one example has a field less.
const FERRY = rule(
  "What does the crossing cost?",
  "Name | Rule",
  [
    "Length of the vehicle | 0–20 m",
    "Price for each metre of deck | $30",
    "Highest price for one crossing | $400",
    "Lowest price for a booked place | $75",
    "Price by the length of the vehicle | Price for each metre of deck × Length of the vehicle",
    "**Price of the crossing** | the lower of (the higher of Price by the length of the vehicle and Lowest price for a booked place) and Highest price for one crossing",
  ],
  "Example | Length of the vehicle | Price for each metre of deck | Highest price for one crossing | Price of the crossing",
  ["A motorcycle | 2 m | | | $75", "A van | 10 m | | | $300", "A van in the summer season | 10 m | $50 | | $400", "A bus with no ceiling in the way | 18 m | | $900 | $540"],
);
// Three parts, the last with the longest sentence, and an answer that goes below 0.
const ACCOUNT = rule(
  "What is left in the account?",
  "Name | Rule",
  [
    "Months | 0–24 months",
    "Start | $1200",
    "Rent for each month | $150",
    "Most | $900",
    "Lowest amount the bank lets the account go down to before it is closed | -$1500",
    "Paid | (Start × 2 − Start) − (Rent for each month × 2 − Rent for each month) × Months",
    "**Left** | the higher of (the lower of Most and Paid) and Lowest amount the bank lets the account go down to before it is closed",
  ],
  "Example | Months | Left",
  ["One month | 1 months | $900", "Half a year | 6 months | $300", "Nearly two years | 23 months | -$1500"],
);
// One part ends at 0, so its name stands at the bottom, beside the last number under the axis.
const SALE_END = rule(
  "What is left to pay?",
  "Name | Rule",
  ["Discount | 0–100 %", "Price | $80", "Floor | $10", "Reduced | Price × (100 % − Discount)", "**To pay** | the higher of Reduced and Floor"],
  "Example | Discount | To pay",
  ["A small sale | 20 % | $64", "Nearly free | 95 % | $10"],
);
// Each name has room over its field on a wide screen, and the last not right before the phone's layout.
const SEASON = rule(
  "What does a parcel cost this season?",
  "Name | Rule",
  ["Weight | 0–20 kg", "Price per kg | $3", "Highest price for one parcel in winter | $40", "By weight | Price per kg × Weight", "**Postage** | the lower of By weight and Highest price for one parcel in winter"],
  "Example | Weight | Postage",
  ["A small box | 5 kg | $15", "A heavy box | 18 kg | $40"],
);
// Names whose words are of unequal length: half of the name's width is not enough for two lines.
const UNEVEN = ["Maximum reimbursement per year", "Høyeste foreldrebetaling per år", "Discounted neighbourhood price", "Of the internationalisation in it"];
const uneven = (name: string) =>
  rule(name, "Name | Rule", ["Weight | 0–20 kg", "Price per kg | $3", `${name} | $39`, "By weight | Price per kg × Weight", `**Postage** | the lower of By weight and ${name}`], "Example | Weight | Postage", ["A small box | 5 kg | $15", "A heavy box | 18 kg | $39"]);
// A word that does not fit a phone, in every place a name is shown.
const WORD = "Lagerplassfordelingsgrunnlagsendringskontroll";
const WORDS = (cost: string) =>
  rule(
    `${WORD}tittel`,
    "Navn | Regel",
    [`${WORD}vekt | 0–20 kg`, `${WORD}sats | 3 kr`, `${WORD}tak | 40 kr`, `${WORD}delen | ${WORD}sats × ${WORD}vekt`, `**${WORD}svar** | det laveste av ${WORD}delen og ${WORD}tak`],
    `Eksempel | ${WORD}vekt | ${WORD}sats | ${WORD}svar`,
    [`${WORD}en | 5 kg | | ${cost}`, `${WORD}to | 5 kg | 4 kr | 20 kr`, `${WORD}tre | 18 kg | | 40 kr`],
  );

const page = (title: string, body: string) => `---\ntitle: ${title}\ntype: note\n---\n\n# ${title}\n\n<Tldr>\n\n**In short:** a number to drag.\n\n</Tldr>\n\n${body}`;
const PAGES: Record<string, string> = {
  "notes/parcel.mdx": page("Parcel", PARCEL),
  "notes/fault.mdx": page("Fault", PARCEL.replace("| $15 |", "| $16 |")),
  "notes/two.mdx": page("Two rules", `${PARCEL}\n## Later\n\n${LATE}`),
  "notes/fold.mdx": page("Fold", `<Fold title="The rule">\n\n${PARCEL}\n</Fold>\n`),
  "notes/sale.mdx": page("Sale", SALE),
  "notes/close.mdx": page("Crate", CLOSE),
  "notes/ferry.mdx": page("Ferry", FERRY),
  "notes/sale-end.mdx": page("Sale", SALE_END),
  "notes/account.mdx": page("Account", ACCOUNT),
  "notes/season.mdx": page("Season", SEASON),
  "notes/uneven.mdx": page("Uneven", UNEVEN.map(uneven).join("\n")),
};
const PAGES_NO: Record<string, string> = { "notes/loan.mdx": page("Lån", `${LOAN}${"\nMer om lån.\n".repeat(40)}`), "notes/rate.mdx": page("Rente", RATE), "notes/fee.mdx": page("Avgift", FEE), "notes/edge.mdx": page("Gebyr", EDGE), "notes/words.mdx": page("Ord", WORDS("15 kr")), "notes/words-fault.mdx": page("Ord", WORDS("16 kr").replace(WORD, WORD.repeat(3)).replace(`${WORD}en`, `${WORD.repeat(3)}en`)) };

let server: ChildProcess | undefined;
let base = "";

test.beforeAll(async ({}, info) => {
  info.setTimeout(90_000);
  base = await mkdtemp(path.join(tmpdir(), "muninn-e2e-try-rule-"));
  for (const [wiki, pages] of [["en", PAGES], ["no", PAGES_NO]] as const) {
    await mkdir(path.join(base, wiki, "notes"), { recursive: true });
    await writeFile(path.join(base, wiki, ".wiki-reader.json"), JSON.stringify({ language: wiki }), "utf8");
    for (const [rel, text] of Object.entries(pages)) await writeFile(path.join(base, wiki, rel), text, "utf8");
  }
  server = spawn("bun", ["run", "src/index.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...e2eEnv(), DASHBOARD_PORT: String(PORT), DASHBOARD_HOST: "127.0.0.1", SCHEDULER_ENABLED: "false", WIKI_EXTRA: `e2e-try-en=${base}/en,e2e-try-no=${base}/no` },
    stdio: "ignore",
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/wiki/pages?wiki=e2e-try-no`)).ok) break;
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

const wikiOf = (rel: string) => (rel in PAGES_NO ? "e2e-try-no" : "e2e-try-en");
const open = async (p: Page, rel: string) => {
  await p.goto(`${BASE}/wiki?wiki=${wikiOf(rel)}&relPath=${encodeURIComponent(rel)}&lens=all`);
  await expect(p.locator(".wiki-article table").first()).toBeAttached();
};
const ruleAt = (p: Page, title: string) => p.locator(`section.try[aria-label="${title}"]`);
const button = (s: Locator, name: string) => s.getByRole("button", { name, exact: true });
const slider = (s: Locator) => s.getByRole("slider");
/** The number and the answer. The text's hard spaces count as spaces. */
const says = async (s: Locator, x: string, answer: string) => {
  await expect(s.locator("[data-try-x]")).toHaveText(x);
  await expect(s.locator("[data-try-answer]")).toHaveText(answer);
};
const box = async (l: Locator) => (await l.boundingBox())!;
/** Drags through the whole picture and presses each example and «own numbers»: where the picture and each button stood in the block, one entry per place. */
async function standsStill(p: Page, s: Locator) {
  const area = s.locator(".try-area:visible");
  await area.evaluate((el) => el.scrollIntoView({ block: "center" }));
  // Looked at after each move the page saw, not only where the drag ends.
  await s.evaluate((el) => {
    const w = window as unknown as { places: Set<string>; look: () => void };
    w.places = new Set();
    w.look = () => {
      const top = el.getBoundingClientRect().top;
      const seen = [el.querySelector(".try-draw:not([hidden]) .try-area")!, ...el.querySelectorAll(".try-range, .try-example")];
      w.places.add(seen.map((e) => Math.round(e.getBoundingClientRect().top - top)).join(" "));
    };
    addEventListener("pointermove", w.look);
  });
  const look = () => p.evaluate(() => (window as unknown as { look: () => void }).look());
  await look();
  for (const example of [undefined, ...(await s.locator(".try-example").all())]) {
    if (example) await example.click();
    await look();
    await area.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const r = await box(area);
    await p.mouse.move(r.x + 1, r.y + 20);
    await p.mouse.down();
    await p.mouse.move(r.x + r.width, r.y + 20, { steps: 12 });
    await p.mouse.up();
  }
  const own = s.locator("[data-try-own]:visible");
  if (await own.count()) await own.click();
  await look();
  return p.evaluate(() => {
    const w = window as unknown as { places: Set<string>; look: () => void };
    removeEventListener("pointermove", w.look);
    return [...w.places];
  });
}
/** Where the dragged number is shown: the middle of the slider's thumb, the picture's line, and the dot. */
const places = (s: Locator) =>
  s.evaluate((el) => {
    const input = el.querySelector<HTMLInputElement>("input.try-slider")!;
    const r = input.getBoundingClientRect();
    const share = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
    const shown = el.querySelector(".try-draw:not([hidden])")!;
    const [hair, dot, area] = [".try-hair", ".try-dot", ".try-area"].map((sel) => shown.querySelector(sel)!.getBoundingClientRect());
    return { thumb: r.left + 9 + share * (r.width - 18), hair: hair!.left, dot: dot!.left + dot!.width / 2, left: area!.left, right: area!.right };
  });

test("the slider keeps its hold while the picture changes, and its thumb stands under the picture's line", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await says(s, "5 kg", "$15");
  await s.scrollIntoViewIfNeeded();
  const r = await box(slider(s));
  const at = (share: number) => r.x + 9 + share * (r.width - 18);
  await p.mouse.move(at(0.25), r.y + r.height / 2);
  await p.mouse.down();
  // Seen on the way, so one jump at the end does not pass.
  for (const [share, x, answer] of [[0.4, "8 kg", "$24"], [0.65, "13 kg", "$39"], [0.7, "14 kg", "$40"], [1, "20 kg", "$40"], [0.5, "10 kg", "$30"], [0, "0 kg", "$0"], [0.6, "12 kg", "$36"]] as const) {
    await p.mouse.move(at(share), r.y + r.height / 2, { steps: 4 });
    await says(s, x, answer);
    const m = await places(s);
    expect(Math.abs(m.thumb - m.hair)).toBeLessThan(1.5);
    expect(Math.abs(m.dot - m.hair)).toBeLessThan(1.5);
    expect(Math.abs(m.hair - (m.left + share * (m.right - m.left)))).toBeLessThan(1.5);
  }
  await p.mouse.up();
  await p.mouse.move(at(0.1), r.y + r.height / 2);
  await says(s, "12 kg", "$36");
  await expect(s.locator(".try-why")).toHaveText("By weight decides: $3 × 12 kg. Ceiling would have given $40.");
});

test("a drag in the picture does the same, also outside it, until the button is let go", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/two.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await s.scrollIntoViewIfNeeded();
  const r = await box(s.locator(".try-area"));
  const to = (share: number, down = 0.5) => p.mouse.move(r.x + share * r.width, r.y + down * r.height, { steps: 5 });
  await to(0.2);
  await says(s, "5 kg", "$15");
  await p.mouse.down();
  await says(s, "4 kg", "$12");
  await to(0.9);
  await says(s, "18 kg", "$40");
  await expect(s.locator(".try-name.try-now")).toHaveText("Ceiling");
  await to(0.5, 1.6);
  await says(s, "10 kg", "$30");
  await to(1.2);
  await says(s, "20 kg", "$40");
  await p.mouse.up();
  await to(0.1);
  await says(s, "20 kg", "$40");
  // The other rule on the page stood still, and the drag marked no text.
  await says(ruleAt(p, "What does a late book cost?"), "10 days", "$5");
  expect(await p.evaluate(() => getSelection()!.toString())).toBe("");
});

test("the slider has a name and a spoken value, and the keys move it", async ({ page: p }) => {
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(slider(s)).toHaveAccessibleName("Weight");
  await slider(s).focus();
  for (const [key, x, answer] of [["ArrowRight", "6 kg", "$18"], ["ArrowLeft", "5 kg", "$15"], ["PageUp", "7 kg", "$21"], ["End", "20 kg", "$40"], ["Home", "0 kg", "$0"]] as const) {
    await p.keyboard.press(key);
    await says(s, x, answer);
    expect((await slider(s).getAttribute("aria-valuetext"))!.replaceAll("\u00a0", " ")).toBe(`${x}, Postage ${answer}`);
  }
  await expect(slider(s)).toHaveCSS("outline-style", "solid");
  await p.keyboard.press("Tab");
  await expect(button(s, "A small box")).toBeFocused();
  await p.keyboard.press("Tab");
  await p.keyboard.press("Enter");
  await says(s, "18 kg", "$40");
  // Past the examples the next stop is no link or button in the hidden tables.
  await p.keyboard.press("Tab");
  expect(await s.evaluate((el) => el.contains(document.activeElement))).toBe(false);
});

for (const [rel, title, stops] of [
  ["notes/sale.mdx", "What does the sale save?", { start: "20 %", half: "50 %", right: "51 %", up: "61 %", down: "51 %", home: "0 %", end: "100 %" }],
  ["notes/rate.mdx", "Hva koster lånet?", { start: "4,5 %", half: "5,2 %", right: "5,3 %", up: "6 %", down: "5,3 %", home: "2 %", end: "8,5 %" }],
] as const) {
  test(`a percentage from ${stops.home} to ${stops.end} goes from end to end, by the thumb and by the keys`, async ({ page: p }) => {
    await p.setViewportSize({ width: 1440, height: 1000 });
    await open(p, rel);
    const s = ruleAt(p, title);
    const x = s.locator("[data-try-x]");
    await expect(x).toHaveText(stops.start);
    const thumbUnderLine = async () => {
      const m = await places(s);
      expect(Math.abs(m.thumb - m.hair)).toBeLessThan(1.5);
    };
    await thumbUnderLine();
    await s.scrollIntoViewIfNeeded();
    const r = await box(slider(s));
    const m = await places(s);
    await p.mouse.move(m.hair, r.y + r.height / 2);
    await p.mouse.down();
    for (const [share, want] of [[0, stops.home], [1, stops.end], [0.499, stops.half]] as const) {
      await p.mouse.move(r.x + 9 + share * (r.width - 18), r.y + r.height / 2, { steps: 4 });
      await expect(x).toHaveText(want);
      await thumbUnderLine();
    }
    await p.mouse.up();
    for (const [key, want] of [["ArrowRight", stops.right], ["PageUp", stops.up], ["PageDown", stops.down], ["Home", stops.home], ["End", stops.end]] as const) {
      await p.keyboard.press(key);
      await expect(x).toHaveText(want);
      await thumbUnderLine();
    }
  });
}

/** What decides in a field, where neither the picture nor the list says it. */
const unnamed = (s: Locator) =>
  s.evaluate((el) => {
    const list = el.querySelector<HTMLElement>(".try-foot:not([hidden]) .try-list");
    if (!list || list.offsetHeight > 0) return [];
    return [...el.querySelectorAll<HTMLElement>(".try-draw:not([hidden]) .try-name")].flatMap((n, i) => (n.offsetWidth * n.offsetHeight > 0 && n.textContent ? [] : [list.children[i]!.textContent!.replaceAll("\u00a0", " ")]));
  });
/** The words in and around the picture that lie on each other, where the reader sees them now. */
const touching = (s: Locator) =>
  s.evaluate((el) => {
    const boxes = [...el.querySelectorAll<HTMLElement>(".try-why, .try-draw:not([hidden]) :is(.try-name, .try-side span, .try-under span, .try-ends span)")]
      .filter((t) => t.textContent && t.offsetWidth > 0)
      .map((t) => {
        const range = document.createRange();
        range.selectNodeContents(t);
        return { text: t.textContent!.replaceAll("\u00a0", " "), r: range.getBoundingClientRect() };
      });
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom).map((b) => `${a.text} / ${b.text}`));
  });

test("no two texts of the picture touch, and each field has its name, from 320 to 1440 px and with each example", async ({ page: p }) => {
  test.setTimeout(120_000);
  const got: string[] = [];
  for (const rel of ["notes/parcel.mdx", "notes/ferry.mdx", "notes/season.mdx", "notes/sale.mdx", "notes/sale-end.mdx", "notes/close.mdx", "notes/loan.mdx", "notes/rate.mdx", "notes/fee.mdx", "notes/edge.mdx", "notes/words.mdx"]) {
    await open(p, rel);
    const s = p.locator("section.try").first();
    for (const width of [320, 360, 390, 560, 640, 680, 768, 900, 1100, 1280, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      for (const example of await s.locator(".try-example").all()) {
        await example.click();
        for (const t of await touching(s)) got.push(`${rel} ${width}: ${t}`);
        for (const t of await unnamed(s)) got.push(`${rel} ${width}: no name for ${t}`);
      }
    }
  }
  expect([...new Set(got)]).toEqual([]);
});

test("a name over a field has at most two lines and stays under the sentence, also when it decides and in a wider font", async ({ page: p }) => {
  test.setTimeout(60_000);
  await open(p, "notes/uneven.mdx");
  /** Per rule and example: the lines of each name shown, and what is wrong with them. */
  const look = () =>
    p.evaluate(() => {
      const rules = [...document.querySelectorAll<HTMLElement>("section.try")];
      return [0, 1].map((example) =>
        rules.map((el) => {
          el.querySelectorAll<HTMLElement>(".try-example")[example]!.click();
          const under = el.querySelector(".try-why")!.getBoundingClientRect().bottom;
          return [...el.querySelectorAll<HTMLElement>(".try-name")].filter((n) => n.textContent && n.offsetHeight > 0).map((n) => {
            const text = document.createRange();
            text.selectNodeContents(n);
            const tops = new Set([...text.getClientRects()].map((r) => Math.round(r.top)));
            return { name: n.textContent!, lines: tops.size, wide: Math.round(text.getBoundingClientRect().width), high: n.offsetHeight, over: Math.min(n.getBoundingClientRect().top, ...tops) < under };
          });
        }),
      );
    });
  const wrong: string[] = [];
  const shown = new Set<string>();
  for (const width of [648, 656, 680, 696, 704, 720, 1000, 1024, 1040, 1328, 1376, 1392, 1440, 1700]) {
    await p.setViewportSize({ width, height: 900 });
    const [first, last] = await look();
    // Which part decides changes neither a name's lines nor its width.
    if (JSON.stringify(first) !== JSON.stringify(last)) wrong.push(`${width}: not the same with each example`);
    for (const n of [...first!, ...last!].flat()) {
      shown.add(n.name);
      if (n.lines > 2 || n.over) wrong.push(`${width}: ${n.name}, ${n.lines} lines${n.over ? ", over the sentence" : ""}`);
    }
  }
  expect(wrong).toEqual([]);
  expect([...shown].sort()).toEqual([...UNEVEN, "By weight"].sort());
  // A font so wide that the names would take three lines: two are drawn.
  await p.setViewportSize({ width: 1376, height: 900 });
  await p.addStyleTag({ content: ".wiki-article .try-name { letter-spacing: 0.3em; }" });
  const wide = (await look()).flat(2);
  expect(wide.some((n) => n.lines > 2)).toBe(true);
  expect(wide.filter((n) => n.high > 30 || n.over)).toEqual([]);
});

test("at the exact width the numbers need, either they or the list is shown, and whole", async ({ page: p }) => {
  await p.setViewportSize({ width: 2560, height: 900 });
  for (const [rel, title] of [["notes/close.mdx", "What does the crate cost?"], ["notes/uneven.mdx", UNEVEN[0]!]] as const) {
    await open(p, rel);
    const got = await ruleAt(p, title).evaluate((el: HTMLElement) => {
      const draw = el.querySelector(".try-draw:not([hidden])")!;
      const list = el.querySelector<HTMLElement>(".try-foot:not([hidden]) .try-list")!;
      const texts = [...draw.querySelectorAll<HTMLElement>(".try-name, .try-border")];
      const needOf = (e: HTMLElement) => parseFloat(e.style.getPropertyValue("--try-need"));
      const area = () => draw.querySelector(".try-area")!.getBoundingClientRect().width;
      el.style.maxWidth = "none";
      const all = needOf(list);
      const wrong: string[] = [];
      const lists: string[] = [];
      for (const need of new Set([all, ...texts.map(needOf)])) {
        for (const off of [-0.5, -0.05, -1 / 64, 0, 1 / 64, 0.05, 0.5]) {
          // A second time, because the room beside the picture is another on a phone's width.
          for (let i = 0; i < 2; i++) el.style.width = `${el.getBoundingClientRect().width + need + off - area()}px`;
          const at = `${need}${off < 0 ? "" : "+"}${off}, area ${area()}`;
          if (Math.abs(area() - need - off) > 0.02) wrong.push(`${at}: not the width asked for`);
          // Each is there whole, or not at all.
          const parts = [...texts.map((e) => ({ e, has: e.matches(".try-name") ? e.clientHeight : e.clientWidth, whole: e.matches(".try-name") ? e.scrollHeight : e.scrollWidth })), { e: list, has: list.clientHeight, whole: list.scrollHeight }];
          for (const { e, has, whole } of parts) if (has > 0 && has < whole) wrong.push(`${at}: ${has} of ${whole} px of ${e.textContent}`);
          const there = parts.map((x) => x.has > 0);
          if (there.at(-1) === there.slice(0, -1).every(Boolean)) wrong.push(`${at}: the list is ${there.at(-1) ? "there with" : "gone, and so are some of"} the numbers`);
          if (need === all) lists.push(`${off > 0 ? "over" : "up to"}: ${there.at(-1)}`);
        }
      }
      return { wrong, lists: [...new Set(lists)] };
    });
    expect(got, rel).toEqual({ wrong: [], lists: ["up to: true", "over: false"] });
  }
});

/** A phone, with fingers: `[x, y]` each, in the page's px. */
const phone = async (browser: Browser, url: string) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const p = await context.newPage();
  await p.goto(url);
  const cdp = await context.newCDPSession(p);
  const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", ...fingers: [number, number][]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });
  return { p, context, send };
};

/** Swipes, taps and drags in the loan's picture, in the reader and in an exported file. */
async function fingersInThePicture(browser: Browser, url: string) {
  const { p, context, send } = await phone(browser, url);
  try {
    const s = ruleAt(p, "Hva må låneren betale?");
    await button(s, "Stort lån i fjor").click();
    await says(s, "40 000 kr", "2 800 kr");
    const area = s.locator(".try-area:visible");
    await area.evaluate((el) => el.scrollIntoView({ block: "center" }));
    // Every change to the rule on the way, not only what stands at the end.
    await s.evaluate((el) => {
      const w = window as unknown as { seen: number };
      w.seen = 0;
      new MutationObserver((m) => (w.seen += m.length)).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    const seen = () => p.evaluate(() => (window as unknown as { seen: number }).seen);
    const settled = async () => {
      let last = NaN;
      await expect.poll(async () => { const { y } = await box(area); const same = y === last; last = y; return same; }).toBe(true);
      return box(area);
    };
    const path = async (r: { x: number; y: number; width: number }, points: readonly (readonly [number, number])[]) => {
      for (const [dx, dy] of points) {
        await send("touchMove", [r.x + r.width / 2 + dx, r.y + 150 + dy]);
        await p.waitForTimeout(16);
      }
    };

    // Up, down, and up with a thumb that rolls a little to the side first.
    const up = Array.from({ length: 12 }, (_, i) => [i / 2, -12 * (i + 1)] as const);
    for (const swipe of [up, up.map(([x, y]) => [x, -y] as const), [[4, -2], [6, -9], ...up.map(([x, y]) => [x + 6, y - 9] as const)] as const]) {
      const r = await settled();
      await send("touchStart", [r.x + r.width / 2, r.y + 150]);
      await path(r, swipe);
      await send("touchEnd");
      expect(Math.abs((await settled()).y - r.y)).toBeGreaterThan(60);
      expect(await seen()).toBe(0);
    }
    await says(s, "40 000 kr", "2 800 kr");

    // Two fingers on the picture, let go without moving: no tap.
    let r = await settled();
    const at = (share: number, down = 80): [number, number] => [r.x + share * r.width, r.y + down];
    await send("touchStart", at(0.3));
    await send("touchStart", at(0.3), at(0.7));
    await send("touchEnd");
    expect(await seen()).toBe(0);

    // A finger that is taken away by the system leaves no mark, before or in a drag.
    await send("touchStart", at(0.3));
    await send("touchCancel");
    expect(await seen()).toBe(0);
    await send("touchStart", at(0.3));
    for (const to of [0.35, 0.4, 0.45, 0.5]) await send("touchMove", at(to));
    await says(s, "25 000 kr", "1 750 kr");
    await send("touchCancel");
    await says(s, "40 000 kr", "2 800 kr");
    await expect(button(s, "Stort lån i fjor")).toHaveAttribute("aria-pressed", "true");

    // A tap.
    await send("touchStart", at(0.6));
    await send("touchEnd");
    await says(s, "30 000 kr", "2 100 kr");

    // A drag to the side follows the finger, also up out of the picture and past its end, and no second finger.
    r = await settled();
    await send("touchStart", at(0.2));
    for (const [share, x] of [[0.3, "15 000 kr"], [0.4, "20 000 kr"], [0.5, "25 000 kr"]] as const) {
      await send("touchMove", at(share));
      await expect(s.locator("[data-try-x]")).toHaveText(x);
    }
    await send("touchStart", at(0.5), at(0.9));
    await send("touchMove", at(0.5), at(0.8));
    await expect(s.locator("[data-try-x]")).toHaveText("25 000 kr");
    await send("touchMove", at(0.6, -60), at(0.8));
    await expect(s.locator("[data-try-x]")).toHaveText("30 000 kr");
    await send("touchMove", at(1.05, -60), at(0.8));
    await expect(s.locator("[data-try-x]")).toHaveText("50 000 kr");
    await send("touchEnd");
    await says(s, "50 000 kr", "3 500 kr");
    expect((await box(area)).y).toBeCloseTo(r.y, 0);

    // A tap right after it counts, also while something beside the picture's page scrolls.
    await send("touchStart", at(0.2));
    await send("touchEnd");
    await says(s, "10 000 kr", "200 kr");
    /** Scrolls the page, or a box of its own, a little in each frame until `stop()`, as after a swipe. */
    const coast = (what: "page" | "box") =>
      p.evaluate((what) => {
        const w = window as unknown as { stop: () => void; downs: string[] };
        const wrap = document.querySelector("#articleWrap");
        let el = wrap && wrap.scrollHeight > wrap.clientHeight + 200 ? wrap : document.scrollingElement!;
        if (what === "box") {
          el = document.body.appendChild(document.createElement("div"));
          el.setAttribute("style", "position:fixed;top:0;left:0;width:40px;height:40px;overflow:auto");
          el.innerHTML = '<p style="height:9000px"></p>';
        }
        w.downs = [];
        document.addEventListener("pointerdown", (e) => w.downs.push((e.target as Element).className), { once: true });
        let [frame, by] = [0, 1];
        const step = () => {
          el.scrollTop += what === "box" ? 1 : (by = -by);
          frame = requestAnimationFrame(step);
        };
        step();
        w.stop = () => cancelAnimationFrame(frame);
      }, what);
    const stop = () => p.evaluate(() => (window as unknown as { stop: () => void }).stop());
    const downs = () => p.evaluate(() => (window as unknown as { downs: string[] }).downs);
    await coast("box");
    await p.waitForTimeout(100);
    await send("touchStart", at(0.6));
    await send("touchEnd");
    await says(s, "30 000 kr", "2 100 kr");
    await stop();

    // A finger that stops a page still moving is no tap, however long it stays; a drag to the side with it is one.
    await coast("page");
    await p.waitForTimeout(100);
    // It stops at the finger: the page tells of no scrolling after it.
    await p.evaluate(() => {
      const w = window as unknown as { seen: number; stop: () => void };
      w.seen = 0;
      const silent = (e: Event) => e.stopImmediatePropagation();
      addEventListener("pointerdown", () => (w.stop(), addEventListener("scroll", silent, true)), { capture: true, once: true });
      addEventListener("pointerup", () => removeEventListener("scroll", silent, true), { once: true });
    });
    await send("touchStart", at(0.2));
    await p.waitForTimeout(300);
    await send("touchEnd");
    expect(await downs()).toEqual(["try-area"]);
    expect(await seen()).toBe(0);
    await coast("page");
    await p.waitForTimeout(100);
    await send("touchStart", at(0.6));
    await stop();
    for (const share of [0.55, 0.45, 0.4]) await send("touchMove", at(share));
    await send("touchEnd");
    await says(s, "20 000 kr", "1 400 kr");
    // Nor is one whose page the reader is told of only after the finger.
    await p.waitForTimeout(300);
    await p.evaluate(() => ((window as unknown as { seen: number }).seen = 0));
    await send("touchStart", at(0.7));
    await coast("page");
    await p.waitForTimeout(100);
    await stop();
    await send("touchEnd");
    expect(await seen()).toBe(0);
    // Once it has stood still for a moment, a tap is a tap.
    await p.waitForTimeout(300);
    await send("touchStart", at(0.6));
    await send("touchEnd");
    await says(s, "30 000 kr", "2 100 kr");
  } finally {
    await context.close();
  }
}

test("on a phone a swipe over the picture scrolls the page and changes nothing; a tap and a drag to the side do", async ({ browser }) => {
  await fingersInThePicture(browser, `${BASE}/wiki?wiki=e2e-try-no&relPath=notes%2Floan.mdx&lens=all`);
});

test("every number where one part takes over can be read, at every width", async ({ page: p }) => {
  test.setTimeout(90_000);
  const read = (s: Locator) =>
    s.evaluate((el) => {
      const shown = [...el.querySelectorAll<HTMLElement>(".try-draw:not([hidden]) .try-under span")].filter((t) => t.offsetWidth > 0);
      const list = el.querySelector<HTMLElement>(".try-foot:not([hidden]) .try-list")!;
      const r = list.getBoundingClientRect();
      const boxes = shown.map((t) => {
        const range = document.createRange();
        range.selectNodeContents(t);
        return range.getBoundingClientRect();
      });
      const text = (t: Element) => t.textContent!.replaceAll("\u00a0", " ");
      return {
        borders: shown.filter((t) => t.classList.contains("try-border")).map(text),
        list: r.width > 100 && r.height > 20 && !getComputedStyle(list).clipPath.includes("50%"),
        items: [...list.children].map(text).join("; "),
        area: el.querySelector(".try-draw:not([hidden]) .try-area")!.getBoundingClientRect().width,
        gap: Math.min(...boxes.flatMap((a, i) => boxes.slice(i + 1).map((b) => Math.max(a.left, b.left) - Math.min(a.right, b.right)))),
        outside: shown.filter((_, i) => boxes[i]!.left < el.getBoundingClientRect().left || boxes[i]!.right > el.getBoundingClientRect().right).map(text),
        cut: shown.filter((t) => t.scrollWidth > t.clientWidth + 1).map(text),
      };
    });
  const seen: Record<string, unknown[]> = {};
  for (const [rel, title, all] of [["notes/fee.mdx", "Hva er avgiften?", ["99 650 kr", "144 003 kr"]], ["notes/close.mdx", "What does the crate cost?", ["8 000 kg", "9 400 kg"]], ["notes/edge.mdx", "Hva er gebyret?", ["199 500 kr"]]] as const) {
    await open(p, rel);
    const s = ruleAt(p, title);
    for (const width of [2560, 1440, 1280, 1100, 900, 800, 720, 640, 600, 560, 390, 340]) {
      await p.setViewportSize({ width, height: 900 });
      const got = await read(s);
      (seen[rel] ??= []).push([width, Math.round(got.area), got.borders.join(" + "), got.list]);
      expect(got.gap, `${rel} ${width}`).toBeGreaterThan(3);
      expect([got.cut, got.outside], `${rel} ${width}`).toEqual([[], []]);
      for (const border of all) expect(got.borders.includes(border) || (got.list && got.items.includes(border)), `${rel} ${width}: ${border}, ${JSON.stringify(got)}`).toBe(true);
      // The names stand over the fields at 1440; from 1280 and down they are in the list.
      if (rel === "notes/fee.mdx" && width >= 1280) expect(got.borders, `${width}`).toEqual([...all]);
      if (rel === "notes/fee.mdx" && width === 1440) expect(got.list).toBe(false);
      if (rel === "notes/close.mdx" && width === 1440) expect([got.borders, got.list]).toEqual([[all[0]], true]);
      if (width === 390) expect([got.borders, got.list]).toEqual([[all[0]], true]);
    }
  }
  if (SHOTS) await writeFile(path.join(SHOTS, "borders.json"), JSON.stringify(seen, null, 1));
});

test("in Norwegian, an example with its own rate is named for as long as it is in use", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/loan.mdx");
  const s = ruleAt(p, "Hva må låneren betale?");
  await says(s, "11 000 kr", "600 kr");
  await expect(s.locator(".try-note")).toBeHidden();
  await button(s, "Stort lån i fjor").click();
  await says(s, "40 000 kr", "2 800 kr");
  await expect(s.locator("[data-try-changed]")).toHaveText("med Rente 7,0 %, som i «Stort lån i fjor»");
  await expect(s.locator(".try-why")).toHaveText("Vanlig rente bestemmer: 7,0 % × 40 000 kr. 40 %-grensen ville gitt 12 200 kr.");
  await slider(s).focus();
  await p.keyboard.press("ArrowRight");
  await says(s, "40 200 kr", "2 814 kr");
  await expect(s.locator(".try-note")).toBeVisible();
  await expect(s.locator(".vc-table td", { hasText: "7,5 %" })).toHaveCount(1);
  await button(s, "Bruk regelens egne tall").click();
  await says(s, "40 200 kr", "3 015 kr");
  await expect(s.locator(".try-note")).toBeHidden();
  await expect(slider(s)).toBeFocused();
});

test("the table button swaps the picture and the two tables, and paper has the tables", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(s.locator(".vc-table")).toHaveCSS("visibility", "hidden");
  await button(s, "Table").click();
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(s.locator(":is(.try-area, input, .try-say):visible")).toHaveCount(0);
  await button(s, "Drawing").click();
  await expect(s.locator(".try-area:visible")).toHaveCount(1);
  await says(s, "5 kg", "$15");
  // So does a link or a discussion that goes to something in the tables.
  await s.locator("td", { hasText: "A heavy box" }).evaluate((el, name) => el.dispatchEvent(new CustomEvent(name, { bubbles: true })), REVEAL_EVENT);
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(button(s, "Table")).toHaveAttribute("aria-pressed", "true");
  await button(s, "Drawing").click();
  await p.emulateMedia({ media: "print" });
  await expect(s.locator("table:visible")).toHaveCount(2);
  await expect(s.locator("table").first()).toHaveCSS("visibility", "visible");
  await expect(s.locator(".try-area:visible")).toHaveCount(0);
});

test("a rule with a fault is its title, its two tables and why", async ({ page: p }) => {
  await open(p, "notes/fault.mdx");
  await expect(p.locator("section.try")).toHaveCount(0);
  await expect(p.locator(".wiki-article table:visible")).toHaveCount(2);
  await expect(p.locator(".try-title")).toHaveText("What does the parcel cost?");
  await expect(p.locator(".try-fault")).toHaveText("Not drawn: the example «A small box» says «Postage» is $16, and the rule gives $15.");
});

test("without the page's script the picture stands at the first example, over the two tables", async ({ page: p }) => {
  await open(p, "notes/parcel.mdx");
  await p.evaluate(() => document.documentElement.classList.remove("try-js"));
  const s = ruleAt(p, "What does the parcel cost?");
  await expect(s.locator(":is(button, input):visible")).toHaveCount(0);
  await expect(s.locator(".try-why:visible")).toHaveText("By weight decides: $3 × 5 kg. Ceiling would have given $40.");
  await expect(s.locator("table:visible")).toHaveCount(2);
  expect((await box(s.locator(".vc-table"))).height).toBeGreaterThan(100);
});

test("the exported file, opened from disk, has a slider and examples that work, and its two tables with scripts off", async ({ page: p, browser }) => {
  test.setTimeout(90_000);
  const out = path.join(base, "loan.html");
  const run = spawnSync("bun", ["--no-env-file", "scripts/wiki-export-html.ts", "e2e-try-no", "notes/loan.mdx", out, "--base", BASE, "--lens", "all"], { cwd: REPO_ROOT, encoding: "utf8" });
  expect(run.status, run.stderr + run.stdout).toBe(0);
  await p.setViewportSize({ width: 1440, height: 1000 });
  await p.goto(pathToFileURL(out).href);
  const s = ruleAt(p, "Hva må låneren betale?");
  await says(s, "11 000 kr", "600 kr");
  expect((await box(s.locator(".vc-table"))).height).toBeLessThan(2);
  await expect(s.locator(".try-area:visible")).toHaveCount(1);
  await s.scrollIntoViewIfNeeded();
  const r = await box(s.locator(".try-draw:not([hidden]) .try-area"));
  await p.mouse.move(r.x + r.width * 0.5, r.y + 40);
  await p.mouse.down();
  await p.mouse.move(r.x + r.width * 0.8, r.y + 40, { steps: 6 });
  await says(s, "40 000 kr", "3 000 kr");
  await p.mouse.up();
  await button(s, "Stort lån i fjor").click();
  await says(s, "40 000 kr", "2 800 kr");
  await expect(s.locator(".try-draw:visible")).toHaveCount(1);
  const m = await places(s);
  expect(Math.abs(m.thumb - m.hair)).toBeLessThan(1.5);
  expect(await standsStill(p, s)).toHaveLength(1);
  await button(s, "Tabell").click();
  await expect(s.locator("table:visible")).toHaveCount(2);
  const still = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 1000 } });
  try {
    const q = await still.newPage();
    await q.goto(pathToFileURL(out).href);
    const off = ruleAt(q, "Hva må låneren betale?");
    await expect(off.locator(":is(button, input):visible")).toHaveCount(0);
    await expect(off.locator("table")).toHaveCount(2);
    // A clipped table counts as visible: its frame has to have a size too.
    for (const t of await off.locator("table").all()) await expect(t).toBeVisible();
    expect((await box(off.locator(".vc-table"))).height).toBeGreaterThan(100);
  } finally {
    await still.close();
  }
  await fingersInThePicture(browser, pathToFileURL(out).href);
  if (SHOTS) {
    await button(s, "Tegning").click();
    await p.screenshot({ path: path.join(SHOTS, "exported-1440.png"), fullPage: true });
  }
});

for (const width of [1440, 1280, 390, 320]) {
  test(`at ${width} px nothing goes sideways, no two texts of the picture touch, and a drag works`, async ({ page: p }) => {
    await p.setViewportSize({ width, height: 900 });
    for (const [rel, title] of [["notes/parcel.mdx", "What does the parcel cost?"], ["notes/loan.mdx", "Hva må låneren betale?"], ["notes/fold.mdx", "What does the parcel cost?"]] as const) {
      await open(p, rel);
      const s = ruleAt(p, title);
      await s.evaluate((el) => el.closest("details")?.setAttribute("open", ""));
      const got = await s.evaluate((el) => {
        const root = document.documentElement;
        const frame = el.getBoundingClientRect();
        const texts = [...el.querySelectorAll<HTMLElement>(".try-draw:not([hidden]) :is(.try-name, .try-side span, .try-under span, .try-ends span)")].filter((t) => t.textContent && t.offsetWidth > 0);
        const boxes = texts.map((t) => {
          const range = document.createRange();
          range.selectNodeContents(t);
          return { text: t.textContent!, r: range.getBoundingClientRect() };
        });
        const touch = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.r.left < b.r.right && b.r.left < a.r.right && a.r.top + 1 < b.r.bottom && b.r.top + 1 < a.r.bottom).map((b) => `${a.text} / ${b.text}`));
        return { sideways: root.scrollWidth - root.clientWidth, article: document.querySelector("#articleWrap")!.scrollWidth - document.querySelector("#articleWrap")!.clientWidth, outside: boxes.filter(({ r }) => r.left < frame.left || r.right > frame.right).map((b) => b.text), touch };
      });
      expect(got, rel).toEqual({ sideways: 0, article: 0, outside: [], touch: [] });
      await s.locator(".try-area:visible").scrollIntoViewIfNeeded();
      const r = await box(s.locator(".try-area:visible"));
      await p.mouse.move(r.x + 2, r.y + 20);
      await p.mouse.down();
      // The sentence over the picture gets longer and shorter: the picture stays under the hand.
      const tops = new Set<number>();
      for (let i = 1; i <= 20; i++) {
        await p.mouse.move(r.x + (r.width * i) / 20, r.y + 20);
        tops.add(await s.locator(".try-area:visible").evaluate((el) => Math.round(el.getBoundingClientRect().top)));
      }
      await p.mouse.up();
      expect([...tops], rel).toHaveLength(1);
      expect(await slider(s).inputValue()).toBe(rel === "notes/loan.mdx" ? "50000" : "20");
    }
  });
}

for (const width of [1440, 1280, 390, 320]) {
  test(`at ${width} px the picture and the buttons stand still over a drag and a press on each example`, async ({ page: p }) => {
    test.setTimeout(60_000);
    await p.setViewportSize({ width, height: 1000 });
    for (const [rel, title] of [["notes/ferry.mdx", "What does the crossing cost?"], ["notes/loan.mdx", "Hva må låneren betale?"], ["notes/sale-end.mdx", "What is left to pay?"]] as const) {
      await open(p, rel);
      const s = ruleAt(p, title);
      expect(await standsStill(p, s), rel).toHaveLength(1);
      if (rel !== "notes/ferry.mdx") continue;
      // Text made larger.
      await s.evaluate((el) => (el.style.fontSize = "1.5em"));
      expect(await standsStill(p, s), `${rel}, larger`).toHaveLength(1);
    }
  });
}

test("at every phone's width the keys move neither the picture nor the buttons", async ({ page: p }) => {
  test.setTimeout(60_000);
  const moved: string[] = [];
  for (const [rel, title] of [["notes/ferry.mdx", "What does the crossing cost?"], ["notes/sale-end.mdx", "What is left to pay?"], ["notes/account.mdx", "What is left in the account?"]] as const) {
    await open(p, rel);
    const s = ruleAt(p, title);
    for (let width = 320; width <= 440; width += 4) {
      await p.setViewportSize({ width, height: 900 });
      const places = new Set<string>();
      for (const key of ["Home", "PageUp", "PageUp", "PageUp", "End"]) {
        await slider(s).press(key);
        places.add(await s.evaluate((el) => [".try-draw:not([hidden]) .try-area", ".try-example"].map((sel) => Math.round(el.querySelector(sel)!.getBoundingClientRect().top - el.getBoundingClientRect().top)).join(" ")));
      }
      if (places.size > 1) moved.push(`${rel} ${width}`);
    }
  }
  expect(moved).toEqual([]);
});

test("only a rule with an example that has its own numbers keeps room for that line, and only with its script", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 1000 });
  // From the sentence to the picture.
  const room = (s: Locator) => s.evaluate((el) => Math.round(el.querySelector(".try-draw:not([hidden])")!.getBoundingClientRect().top - el.querySelector(".try-why")!.getBoundingClientRect().bottom));
  await open(p, "notes/parcel.mdx");
  expect(await room(ruleAt(p, "What does the parcel cost?"))).toBeLessThan(10);
  await open(p, "notes/loan.mdx");
  expect(await room(ruleAt(p, "Hva må låneren betale?"))).toBeGreaterThan(20);
  await p.evaluate(() => document.documentElement.classList.remove("try-js"));
  expect(await room(ruleAt(p, "Hva må låneren betale?"))).toBeLessThan(10);
});

test("on a phone the list is whole, also where a wide screen has all of it in the picture", async ({ page: p }) => {
  await open(p, "notes/parcel.mdx");
  const s = ruleAt(p, "What does the parcel cost?");
  const list = () => s.locator(".try-foot:not([hidden]) .try-list").evaluate((el) => [el.clientHeight > 0, el.clientHeight >= el.scrollHeight]);
  await p.setViewportSize({ width: 1440, height: 900 });
  expect(await list()).toEqual([false, false]);
  for (const width of [560, 480, 390, 320]) {
    await p.setViewportSize({ width, height: 900 });
    expect([width, ...(await list())]).toEqual([width, true, true]);
  }
});

test("the numbers over the picture are of equal width, so a line is as long at each stop", async ({ page: p }) => {
  await open(p, "notes/loan.mdx");
  const s = ruleAt(p, "Hva må låneren betale?");
  await button(s, "Stort lån i fjor").click();
  for (const sel of ["[data-try-x]", "[data-try-answer]", ".try-why", "[data-try-changed]"]) {
    const widths = await s.locator(sel).evaluate((el) =>
      ["1111111", "8888888", "4444444"].map((digits) => {
        const copy = el.cloneNode() as HTMLElement;
        copy.textContent = digits;
        copy.style.cssText = "position:absolute;width:max-content";
        el.after(copy);
        const { width } = copy.getBoundingClientRect();
        copy.remove();
        return width;
      }),
    );
    expect([sel, new Set(widths).size, widths[0]! > 0]).toEqual([sel, 1, true]);
  }
});

test("one long word breaks wherever a name is shown, and nothing goes sideways", async ({ page: p }) => {
  for (const width of [1440, 1280, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 900 });
    for (const rel of ["notes/words.mdx", "notes/words-fault.mdx"]) {
      await open(p, rel);
      const s = p.locator("section:is(.try, .try-off)");
      if (rel === "notes/words.mdx") await s.locator(".try-example").nth(1).click();
      const got = await s.evaluate((el) => {
        const frame = el.getBoundingClientRect();
        const wrap = document.querySelector("#articleWrap")!;
        const words = [...el.querySelectorAll<HTMLElement>(".vc-caption, .try-big > span, .try-note, .try-own, .try-why, .try-name, .try-ends span, .try-range > span, .try-key > span, .try-list li, .try-example, .try-title, .try-fault")].filter((e) => e.offsetWidth > 0 && getComputedStyle(e).visibility === "visible");
        return {
          // The tables of a rule with a fault stand as any table on a page, which a long word can push out.
          sideways: el.matches(".try") ? wrap.scrollWidth - wrap.clientWidth : 0,
          count: words.length,
          outside: words.filter((e) => {
            const range = document.createRange();
            range.selectNodeContents(e);
            return [...range.getClientRects(), e.getBoundingClientRect()].some((r) => r.left < frame.left - 0.5 || r.right > frame.right + 0.5);
          }).map((e) => e.className || e.tagName),
        };
      });
      expect(got.count, `${rel} ${width}`).toBeGreaterThan(rel === "notes/words.mdx" ? 8 : 1);
      expect({ ...got, count: 0 }, `${rel} ${width}`).toEqual({ sideways: 0, count: 0, outside: [] });
    }
  }
});

for (const scheme of ["light", "dark"] as const) {
  test(`words read at 4.5:1, ${scheme}`, async ({ page: p }) => {
    await p.emulateMedia({ colorScheme: scheme });
    await p.setViewportSize({ width: 1440, height: 1000 });
    await open(p, "notes/loan.mdx");
    const s = ruleAt(p, "Hva må låneren betale?");
    await button(s, "Stort lån i fjor").click();
    const shown = s.locator('[data-try-set="1"]');
    for (const words of [s.locator(".try-big"), s.locator(".try-why"), s.locator("[data-try-changed]"), button(s, "Bruk regelens egne tall"), shown.locator(".try-name.try-now"), shown.locator(".try-side span").first(), shown.locator(".try-under span").first(), shown.locator(".try-ends span").first(), s.locator(".try-range span"), button(s, "Stort lån i fjor"), button(s, "Lite lån")]) {
      expect(await paintedContrast(words), String(words)).toBeGreaterThanOrEqual(4.5);
    }
    await open(p, "notes/fault.mdx");
    expect(await paintedContrast(p.locator(".try-fault"))).toBeGreaterThanOrEqual(4.5);
  });
}

// Not `test.skip`: CI fails on a skip that e2e/ci-expected-skips.txt does not list.
if (SHOTS) test("screenshots", async ({ page: p }) => {
  test.setTimeout(120_000);
  for (const colorScheme of ["light", "dark"] as const) {
    await p.emulateMedia({ colorScheme });
    for (const width of [1440, 1280, 390, 320]) {
      await p.setViewportSize({ width, height: width < 400 ? 1300 : 900 });
      for (const rel of [...Object.keys(PAGES), ...Object.keys(PAGES_NO)]) {
        await open(p, rel);
        await p.evaluate(() => document.querySelectorAll(".fold").forEach((d) => d.setAttribute("open", "")));
        if (rel === "notes/loan.mdx") await button(p.locator("section.try"), "Stort lån i fjor").click();
        await p.screenshot({ path: path.join(SHOTS, `${path.basename(rel, ".mdx")}-${colorScheme}-${width}.png`) });
      }
    }
  }
});
