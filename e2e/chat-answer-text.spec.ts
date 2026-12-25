/**
 * Where a heading stands, measured in a browser: in the chat it is nearer its
 * own text than the text above, and on a wiki page with the same text it keeps
 * the page's own margins. Only a browser shows it: the chat shows line breaks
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

test("in the chat a heading is nearer its own text than the text above", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
    await expect(page.locator(".msg-bot")).toHaveCount(ANSWERS.length);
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

/** The pixels from the top of the room for text in `box` to its first heading. In a peer's card that room starts under the head. */
const headingTop = (page: Page, box: string) => page.locator(box).evaluate((el) => {
  const peerHead = el.closest(".msg-peer")?.querySelector(".msg-head");
  const top = peerHead ? peerHead.getBoundingClientRect().bottom : el.getBoundingClientRect().top + el.clientTop + parseFloat(getComputedStyle(el).paddingTop);
  return el.querySelector("h2, h3, h4, h5, h6")!.getBoundingClientRect().top - top;
});

test("a heading that is first in a text stands at its top while the answer is written, when it is done, and in every other text", async ({ page }) => {
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${emptyThreadId}`);
  await expect(page.locator(".chat-welcome h3")).toHaveText("Welcome");
  expect.soft(await headingTop(page, ".chat-welcome"), "welcome").toBeCloseTo(0, 0);

  await page.locator("#chatInput").fill("When does it open?");
  await page.locator("#chatInput").press("Enter");
  await expect.poll(() => open.length).toBe(1);
  const say = (choice: unknown) => open[0]!.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
  say({ delta: { content: "## Opening hours\nThe library opens at nine.\n## Late returns\nOne dollar a day." } });
  await expect(page.locator(".msg-streaming h3")).toHaveCount(2);
  expect.soft(await headingTop(page, ".msg-streaming"), "while it is written").toBeCloseTo(0, 0);
  const [later] = (await headingGaps(page, ".msg-streaming")).slice(1);
  expect(later!.below).toBeLessThan(later!.above!);
  say({ delta: {}, finish_reason: "stop" });
  open[0]!.end("data: [DONE]\n\n");
  await expect(page.locator(".msg-bot .msg-body h3")).toHaveCount(2);
  await expect(page.locator(".msg-streaming")).toHaveCount(0);
  expect.soft(await headingTop(page, ".msg-bot .msg-body"), "when it is done").toBeCloseTo(0, 0);

  // The other holders, by their classes: a tool call, a Jira draft, a research task or a peer puts them there.
  for (const [i, [outer, inner]] of [["msg msg-bot msg-intermediate web web-content", ""], ["", "jira-card-body web-content"], ["", "research-card-body web-content"], ["msg msg-peer", "msg-body web-content"]].entries()) {
    for (const [text, first] of [["#### Boxes\nRed.", true], ["Red ones.\n#### Boxes\nRed.", false]] as const) {
      const id = `holder-${i}-${first}`;
      await page.evaluate(([id, outer, inner, text]) => {
        const box = document.createElement("div");
        box.className = outer!;
        if (outer!.includes("msg-peer")) box.innerHTML = '<div class="msg-head">A peer</div>';
        const body = inner ? box.appendChild(document.createElement("div")) : box;
        if (inner) body.className = inner;
        body.id = id!;
        body.innerHTML = (globalThis as unknown as { formatWebHtml: (s: string, o: object) => string }).formatWebHtml(text!, { tightHeadings: true });
        document.querySelector("#chatMessages")!.appendChild(box);
      }, [id, outer!, inner!, text]);
      if (first) expect.soft(await headingTop(page, `#${id}`), inner || outer).toBeCloseTo(0, 0);
      else {
        const [gap] = await headingGaps(page, `#${id}`);
        expect(gap!.below, inner || outer).toBeLessThan(gap!.above!);
      }
    }
  }
});

test("on a wiki page the same text has the page's own margins and line breaks", async ({ page }) => {
  await page.goto(`${BASE}/wiki?wiki=${WIKI}&relPath=answers.md`);
  const headings = page.locator(".wiki-article :is(h3, h4)");
  await expect(headings).toHaveCount(10);
  const seen = await headings.evaluateAll((els) =>
    els.map((h) => ({
      margins: [getComputedStyle(h).marginTop, getComputedStyle(h).marginBottom],
      breakAfter: h.nextSibling?.nodeType === 3 && h.nextSibling.textContent!.startsWith("\n"),
    })));
  expect(seen).toEqual(seen.map(() => ({ margins: ["20px", "8px"], breakAfter: true })));
});
