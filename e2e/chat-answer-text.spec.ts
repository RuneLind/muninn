/**
 * Where a heading and a quote stand, measured in a browser: in the chat a heading
 * is nearer its own text than the text above, and on a wiki page with the same
 * text it stands where the page's own margins put it. Only a browser shows it: the chat shows line breaks
 * as they are, so the space comes from the HTML and the CSS together.
 *
 * Boots its own muninn with a throwaway bot, whose model service is a
 * `node:http` server in this process, and one invented wiki. No model is called.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("chat-answer-text");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2eanswertext";
const USER = "e2e-answer-text";
const WIKI = "e2e-answer-text";

/** A heading first in the answer, and after each kind of block. */
const ANSWERS = [
  "## Opening hours\nThe library opens at nine.",
  "You may keep a book for three weeks.\n### Late returns\nA late book costs $1 a day.",
  "One paragraph.\n\nAnother one.\n\n## Where\n\nAt the desk.",
  "- Bread\n- Buns\n\n## Baking days\n- Monday\n- Friday",
  "1. Weigh it.\n2. Seal it.\n\n### Pickup\n\nAt the door.",
  "| Size | Price |\n|---|---|\n| Small | $5 |\n\n### Boxes\n\n| Box | Fee |\n|---|---|\n| Red | $1 |",
  "```sql\nSELECT 1;\n```\n### What it does\nIt reads one row.",
  "> Keep it dry.\n### Why\n> Paper swells.",
  "Some rules.\n## Rules\n### For children\nBring an adult.",
  "- The rule says:\n  > Keep it for three weeks.\n\n#### After that\n```\nreturn book\n```",
];

/** The boxes that hold text of their own in an answer or on a wiki page, by the class of that text's element. */
const BOXES: [string, (text: string) => string][] = [
  ["callout-body", (t) => `<Callout title="Note">\n${t}\n</Callout>`],
  ["tldr-body", (t) => `<Tldr>\n${t}\n</Tldr>`],
  ["nm-body", (t) => `<NextMoves>\n<Lane who="Ann">\n${t}\n</Lane>\n</NextMoves>`],
  ["query-body", (t) => `<Query id="Q-1" question="How many?">\n${t}\n</Query>`],
  ["dt-body", (t) => `<DeltaTable>\n${t}\n\n| Box | May | June |\n|---|---|---|\n| Red | 1 | 2 |\n\n</DeltaTable>`],
  ["annotated-code-notes", (t) => `<AnnotatedCode file="box.ts" lang="ts">\n\`\`\`ts\nconst box = 1;\n\`\`\`\n\n${t}\n</AnnotatedCode>`],
];
/** Every size of heading a text can have. */
const SIZES = ["#", "##", "###", "####", "#####", "######"];

let muninn: ChildProcess | undefined;
let root = "";
let sql: ReturnType<typeof postgres> | undefined;
let threadId = "";
let emptyThreadId = "";
let model: Server | undefined;
/** The model's open answers, oldest first; the test writes and ends them. */
const open: ServerResponse[] = [];

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

test.beforeAll(async () => {
  model = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    open.push(res);
  });
  await new Promise<void>((resolve) => model!.listen(0, "127.0.0.1", resolve));
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-answer-text-"));
  const [bots, wiki] = [path.join(root, "bots"), path.join(root, "wiki")];
  mkdirSync(path.join(bots, BOT), { recursive: true });
  writeFileSync(path.join(bots, BOT, "CLAUDE.md"), "# e2e answer text bot\n");
  writeFileSync(path.join(bots, BOT, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` }));
  writeFileSync(path.join(bots, BOT, "welcome.md"), "## Welcome\nAsk about the library.\n");
  mkdirSync(wiki);
  writeFileSync(path.join(wiki, "answers.md"), `# Answers\n\n${ANSWERS.join("\n\n")}\n`);
  writeFileSync(path.join(wiki, "boxes.mdx"), `---\ntitle: Boxes\n---\n\n${BOXES.flatMap(([, box]) => [box("## Boxes\nRed."), box("Red ones.\n## Boxes\nRed.")]).join("\n\n")}\n`);

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-answers', 'E2E Answer Text', 'web')`;
  const [thread] = await sql<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, 'answers') RETURNING id`;
  threadId = thread!.id;
  const [empty] = await sql<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, 'empty') RETURNING id`;
  emptyThreadId = empty!.id;
  for (const [i, answer] of ANSWERS.entries()) {
    await sql`INSERT INTO messages (user_id, bot_name, role, content, platform, thread_id, created_at)
      VALUES (${USER}, ${BOT}, 'assistant', ${answer}, 'web', ${threadId}, now() - interval '1 hour' + ${i} * interval '1 second')`;
  }

  await assertPortFree(PORT);
  muninn = spawn("bun", ["run", "src/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      ...e2eEnv(),
      DATABASE_URL: TEST_DB,
      DASHBOARD_PORT: String(PORT),
      DASHBOARD_HOST: "127.0.0.1",
      SCHEDULER_ENABLED: "false",
      MUNINN_BOTS_DIR: bots,
      WIKI_EXTRA: `${WIKI}=${wiki}`,
    },
    stdio: "ignore",
  });
  await waitForOwnServer(muninn, `${BASE}/api/live`);
});

test.afterAll(async () => {
  for (const res of open) res.destroy();
  model?.close();
  // Gone before the next worker, which a failed test starts, asks for the port.
  if (muninn?.exitCode === null) {
    const gone = new Promise((r) => muninn!.once("exit", r));
    muninn.kill("SIGTERM");
    await gone;
  }
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

interface Gap { heading: string; above: number | null; below: number }

/** For each heading in each `box`: the pixels from its text to the text above and to the text below. */
async function headingGaps(page: Page, box: string): Promise<Gap[]> {
  return page.evaluate((selector) => {
    const out: { heading: string; above: number | null; below: number }[] = [];
    for (const root of document.querySelectorAll(selector)) {
      const lines: { top: number; bottom: number; heading: Element | null }[] = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!node.textContent!.trim() || node.parentElement!.closest("button")) continue;
        const range = document.createRange();
        const start = node.textContent!.search(/\S/);
        range.setStart(node, start);
        range.setEnd(node, node.textContent!.trimEnd().length);
        // A code block starts at its frame, whose bar holds the language and the Copy button.
        const r = (node.parentElement!.closest(".fence") ?? range).getBoundingClientRect();
        lines.push({ top: r.top, bottom: r.bottom, heading: node.parentElement!.closest("h2, h3, h4, h5, h6") });
      }
      lines.forEach((l, i) => {
        if (!l.heading || lines[i - 1]?.heading === l.heading) return;
        out.push({ heading: l.heading.textContent!, above: i > 0 ? l.top - lines[i - 1]!.bottom : null, below: lines[i + 1]!.top - l.bottom });
      });
    }
    return out;
  }, box);
}

test("in the chat a heading is nearer its own text than the text above, also when the text has 390 px", async ({ page }) => {
  // The chat has no layout for a phone: its two side columns take 600 px, and a window of 390 px leaves the text none.
  for (const [width, room] of [[1440, 840], [990, 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
    await expect(page.locator(".msg-bot")).toHaveCount(ANSWERS.length);
    expect(await page.locator("#chatMessages").evaluate((el) => el.getBoundingClientRect().width)).toBeCloseTo(room, 0);
    const gaps = await headingGaps(page, ".msg-bot .msg-body");
    expect(gaps).toHaveLength(11);
    for (const g of gaps) if (g.above !== null) expect(g.below, `${g.heading} at ${width}`).toBeLessThan(g.above);
    // The first heading of an answer starts where an answer without one starts.
    const tops = await page.locator(".msg-bot").evaluateAll((els) =>
      [0, 1].map((i) => els[i]!.querySelector(".msg-body")!.getBoundingClientRect().top - els[i]!.querySelector(".msg-head")!.getBoundingClientRect().bottom));
    expect(tops[0]).toBeCloseTo(tops[1]!, 0);
    expect(tops[0]).toBeCloseTo(14, 0);
  }
});

/** The pixels from the top of the room for text in `box` to its first heading, or to its first line of text. In a peer's card that room starts under the head. */
const topOf = (page: Page, box: string, what: "heading" | "text") => page.locator(box).evaluate((el, what) => {
  const peerHead = el.closest(".msg-peer")?.querySelector(".msg-head");
  const top = peerHead ? peerHead.getBoundingClientRect().bottom : el.getBoundingClientRect().top + el.clientTop + parseFloat(getComputedStyle(el).paddingTop);
  if (what === "heading") return el.querySelector("h2, h3, h4, h5, h6")!.getBoundingClientRect().top - top;
  const line = document.createRange();
  line.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!);
  return line.getBoundingClientRect().top - top;
}, what);

/** Puts `text` in the open thread by hand, in a box with the classes `outer`, or in one with the classes `inner` in it. */
const put = (page: Page, id: string, outer: string, inner: string, text: string) => page.evaluate(([id, outer, inner, text]) => {
  const box = document.createElement("div");
  box.className = outer!;
  if (outer!.includes("msg-peer")) box.innerHTML = '<div class="msg-head">A peer</div>';
  const body = inner ? box.appendChild(document.createElement("div")) : box;
  if (inner) body.className = inner;
  body.id = id!;
  body.innerHTML = (globalThis as unknown as { formatWebHtml: (s: string, o: object) => string }).formatWebHtml(text!, { tightHeadings: true });
  document.querySelector("#chatMessages")!.appendChild(box);
}, [id, outer, inner, text]);

test("a heading that is first in a text stands at its top while the answer is written, when it is done, and in every other text", async ({ page }) => {
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${emptyThreadId}`);
  await expect(page.locator(".chat-welcome h3")).toHaveText("Welcome");
  expect.soft(await topOf(page, ".chat-welcome", "heading"), "welcome").toBeCloseTo(0, 0);

  await page.locator("#chatInput").fill("When does it open?");
  await page.locator("#chatInput").press("Enter");
  await expect.poll(() => open.length).toBe(1);
  const say = (choice: unknown) => open[0]!.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
  say({ delta: { content: "## Opening hours\nThe library opens at nine.\n## Late returns\nOne dollar a day." } });
  await expect(page.locator(".msg-streaming h3")).toHaveCount(2);
  expect.soft(await topOf(page, ".msg-streaming", "heading"), "while it is written").toBeCloseTo(0, 0);
  const [later] = (await headingGaps(page, ".msg-streaming")).slice(1);
  expect(later!.below).toBeLessThan(later!.above!);
  say({ delta: {}, finish_reason: "stop" });
  open[0]!.end("data: [DONE]\n\n");
  await expect(page.locator(".msg-bot .msg-body h3")).toHaveCount(2);
  await expect(page.locator(".msg-streaming")).toHaveCount(0);
  expect.soft(await topOf(page, ".msg-bot .msg-body", "heading"), "when it is done").toBeCloseTo(0, 0);

  // The turn's last event empties the status line, and takes every open text of the turn off the page: also one put there by hand.
  await expect(page.locator("#chatStatus")).toBeEmpty();
  // The other holders, by their classes: a turn, a tool call, a Jira draft, a research task or a peer puts them there.
  for (const [i, [outer, inner]] of [["msg-streaming web web-content", ""], ["msg msg-bot msg-intermediate web web-content", ""], ["", "jira-card-body web-content"], ["", "research-card-body web-content"], ["msg msg-peer", "msg-body web-content"]].entries()) {
    for (const mark of ["##", "####"]) {
      const [id, name] = [`holder-${i}-${mark.length}`, `${inner || outer} ${mark}`];
      await put(page, `${id}-first`, outer!, inner!, `${mark} Boxes\nRed.`);
      expect.soft(await topOf(page, `#${id}-first`, "heading"), name).toBeCloseTo(0, 0);
      await put(page, `${id}-later`, outer!, inner!, `Red ones.\n${mark} Boxes\nRed.`);
      const [gap] = await headingGaps(page, `#${id}-later`);
      expect.soft(gap!.below, name).toBeLessThan(gap!.above!);
      // Plain text starts at the top too: its letters stand a little down in their line, never above it.
      const text = await topOf(page, `#${id}-later`, "text");
      expect.soft(text, `text in ${name}`).toBeGreaterThanOrEqual(0);
      expect.soft(text, `text in ${name}`).toBeLessThan(4);
    }
  }
});

test("a heading in a box in an answer has its space above, also right after plain text", async ({ page }) => {
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator(".msg-bot")).toHaveCount(ANSWERS.length);
  for (const [body, box] of BOXES) {
    await put(page, `${body}-first`, "msg msg-bot web web-content", "", box("## Boxes\nRed."));
    await put(page, `${body}-later`, "msg msg-bot web web-content", "", box("Red ones.\n## Boxes\nRed."));
    for (const mark of SIZES) {
      await put(page, `${body}-${mark.length}`, "msg msg-bot web web-content", "", box(`Red ones.\n${mark} Boxes\nRed.`));
      const [gap] = await headingGaps(page, `#${body}-${mark.length} .${body}`);
      expect.soft(gap!.below, `${mark} in ${body}`).toBeLessThan(gap!.above! / 2);
    }
    expect.soft(await topOf(page, `#${body}-first .${body}`, "heading"), body).toBeCloseTo(0, 0);
    const text = await topOf(page, `#${body}-later .${body}`, "text");
    expect.soft(text, `text in ${body}`).toBeGreaterThanOrEqual(0);
    expect.soft(text, `text in ${body}`).toBeLessThan(4);
    // The box's label keeps the space under it.
    const [space, margin] = await page.locator(`#${body}-first .${body}`).evaluate((el) => {
      const label = el.previousElementSibling;
      return label ? [el.getBoundingClientRect().top - label.getBoundingClientRect().bottom, parseFloat(getComputedStyle(label).marginBottom)] : [0, 0];
    });
    expect.soft(space, `under the label of ${body}`).toBeGreaterThanOrEqual(margin! - 0.5);
  }
});

/** For each element that `selector` finds: the pixels of space above and under it, to its neighbour's box or to the line a text stands in. */
const spaceBeside = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((el) => {
  const side = (which: "previousSibling" | "nextSibling") => {
    let n: Node | null = el[which];
    while (n && n.nodeType === 3 && !n.textContent!.trim()) n = n[which];
    if (!n) return null;
    if (n instanceof Element) {
      const r = n.getBoundingClientRect();
      return which === "previousSibling" ? r.bottom : r.top;
    }
    const range = document.createRange();
    range.setStart(n, n.textContent!.search(/\S/));
    range.setEnd(n, n.textContent!.trimEnd().length);
    const lines = [...range.getClientRects()];
    const lead = (parseFloat(getComputedStyle(n.parentElement!).lineHeight) - lines[0]!.height) / 2;
    return which === "previousSibling" ? Math.max(...lines.map((l) => l.bottom)) + lead : Math.min(...lines.map((l) => l.top)) - lead;
  };
  const r = el.getBoundingClientRect();
  const [above, below] = [side("previousSibling"), side("nextSibling")];
  return { text: el.textContent!.trim(), above: above === null ? null : r.top - above, below: below === null ? null : below - r.bottom };
}));

test("a quote inside a bullet has a small space above and under it", async ({ page }) => {
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator(".msg-bot")).toHaveCount(ANSWERS.length);
  await put(page, "quote", "msg msg-bot web web-content", "", "- The rule says:\n  > Keep it for three weeks.\n  So bring it back.");
  const [space] = await spaceBeside(page, "#quote li > blockquote");
  for (const side of [space!.above!, space!.below!]) {
    expect(side).toBeGreaterThan(3);
    expect(side).toBeLessThan(7);
  }
});

test("on a wiki page the same text stands where the page's own margins and line breaks put it", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=answers.md`);
  const headings = page.locator(".wiki-article :is(h3, h4)");
  await expect(headings).toHaveCount(10);
  const seen = await headings.evaluateAll((els) =>
    els.map((h) => ({
      margins: [getComputedStyle(h).marginTop, getComputedStyle(h).marginBottom],
      breakAfter: h.nextSibling?.nodeType === 3 && h.nextSibling.textContent!.startsWith("\n"),
    })));
  expect(seen).toEqual(seen.map(() => ({ margins: ["20px", "8px"], breakAfter: true })));
  // The heading's own margin above and under it, or the larger one of the table, quote or heading under it.
  const want: [string, number | null, number][] = [
    ["Opening hours", null, 8], ["Late returns", 20, 8], ["Where", 20, 8], ["Baking days", 20, 8], ["Pickup", 20, 8],
    ["Boxes", 20, 12], ["What it does", 20, 8], ["Why", 20, 10], ["Rules", 20, 20], ["For children", 20, 8],
  ];
  const space = await spaceBeside(page, ".wiki-article :is(h3, h4)");
  expect(space.map((s) => s.text)).toEqual(want.map(([text]) => text));
  // A letter's box is up to a pixel off the middle of its line, by the system's font.
  for (const [i, [text, above, below]] of want.entries()) {
    if (above === null) expect(space[i]!.above, text).toBeNull();
    else expect(Math.abs(space[i]!.above! - above), `above ${text}`).toBeLessThan(1.5);
    expect(Math.abs(space[i]!.below! - below), `under ${text}`).toBeLessThan(1.5);
  }
});

test("a heading in a box on a wiki page has no space above, first or after plain text", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=boxes.mdx`);
  await expect(page.locator(".wiki-article h3")).toHaveCount(2 * BOXES.length);
  for (const [body] of BOXES) {
    const box = `.wiki-article .${body}`;
    expect.soft(await topOf(page, `${box} >> nth=0`, "heading"), `first in ${body}`).toBeCloseTo(0, 0);
    const [, later] = await spaceBeside(page, `${box} h3`);
    expect.soft(Math.abs(later!.above!), `after text in ${body}`).toBeLessThan(1);
    // As a flow-root the box would also keep the margins of what stands last in it.
    expect.soft(await page.locator(box).evaluateAll((els) => els.map((el) => getComputedStyle(el).display)), body).toEqual(["block", "block"]);
  }
});
