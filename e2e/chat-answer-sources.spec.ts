/**
 * The marks behind an answer's claims, in a browser: they come after the
 * answer and move no line of it, at a wide and a narrow window; the room for a
 * mark stays on the line of its claim's last word, and is nothing to a screen
 * reader until the mark is there; a reload in the
 * middle of the check and after it shows the same; a copied answer has no marks
 * in it. And the admins' page over the checks, and a real shutdown in the middle
 * of a check. Layout, copying and the exit are what a unit test cannot see.
 *
 * Boots its own muninn with one invented wiki, a bot that reads it through a
 * real tool server, and a model service of the test's own.
 *
 * ENV PREREQUISITE: `bun run db:setup:test`. Ports come from `e2e/ports.ts`.
 */
import { test, expect, type Page, type Request } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { e2eEnv } from "./e2e-env.ts";
import { assertPortFree, waitForOwnServer } from "./own-server.ts";
import { e2ePort } from "./ports.ts";
import { startSourceModel, type AnswerRule, type SourceModel } from "../src/test/fake-source-model.ts";
import { LIBRARY, LIBRARY_TOOL, LOANS, pageLink, ROOMS, writeLibrary } from "../src/test/library-wiki.ts";
import { TEST_DATABASE_URL as TEST_DB } from "../src/test/test-db-url.ts";

const PORT = e2ePort("chat-answer-sources");
const BASE = `http://127.0.0.1:${PORT}`;
const BOT = "e2esources";
const USER = "e2e-sources";

/** More claims than a check reads. They end in every way a claim can. */
const RULES: AnswerRule = {
  question: "What are all the rules?",
  read: ["concepts/Loans.md"],
  answer: `Bring your card with you when you come to the library

The desk is open until eight in the evening on weekdays.

Please bring everything back before you go on a holiday!

A child gets a card when a parent signs (a guardian counts as one)

A wet or a torn book is a thing that you **must tell us about**

The machine by the door knows a loan by the word \`renew-my-loan\`

All of it stands on the page about ${pageLink("Loans")}

- Claim one about seats: you may sit there all day.
- Claim two about sound: talk only in the hall.
- Claim three about food: eat it in the café!

> A quiet room is kept for those who read for an exam.

1. Ask one of us for a key to the room
2. Hand in the key before you leave the house.

The lift goes to all the floors but the one at the top.

The map of the house hangs on the wall by the stairs.`,
  claims: [{ claim: "", piece: "three weeks", fit: "same" }],
};

/** Claims that end in a word nearly as wide as a narrow column. */
const WORDS: AnswerRule = {
  question: "Where is each rule kept?",
  read: ["concepts/Loans.md"],
  answer: `The rule for a child is in renewTheLibraryCardOfEachChildNow

The number of days is in longest_loan_of_a_book_to_a_child_in_day

A letter about it is called a bibliotekkortfornyelsesbegrunnelsen

All of it stands at https://library.example/loans/of/books?for=children&weeks=3

- The same number of days is in \`longest_loan_of_a_book_to_a_child_in_day\`
- The page on it is ${pageLink("Loans")}, and its name is **bibliotekkortfornyelsesbegrunnelsen**
- The rule for a child has the long name renewTheLibraryCardOfEachChildNow\u200b`,
  claims: [{ claim: "", piece: "three weeks", fit: "same" }],
};

/** Claims whose last letter looks another way when a word goes on after it, or could. */
const LETTERS: AnswerRule = {
  question: "What do the signs by the door say?",
  read: ["concepts/Loans.md"],
  answer: `تعير المكتبة الكتب لجميع من يسكن في المدينة ولديه بيت

- کتابخانه به همه کسانی که در شهر زندگی می کنند کتاب
- لائبریری شہر میں رہنے والے تمام لوگوں کو کتابیں دیتی ہے
- תן לספרייה לדעת כשהכתובת שלך משתנה בבקשה ושלום
- पुस्तकालय शहर में रहने वाले सभी लोगों को किताबें देता है जगत्
- The library has a new cafe\u0301, and the best of it is the cafe\u0301
- All who come here to read are welcome, and so are 👩
- All of it stands on the page about ${pageLink("Loans")}`,
  claims: [{ claim: "", piece: "three weeks", fit: "same" }],
};

let muninn: ChildProcess | undefined;
let model: SourceModel | undefined;
let root = "";
let sql: ReturnType<typeof postgres> | undefined;

async function clean(): Promise<void> {
  await sql!`DELETE FROM messages WHERE user_id = ${USER}`;
  await sql!`DELETE FROM threads WHERE user_id = ${USER}`;
  await sql!`DELETE FROM users WHERE id = ${USER}`;
}

let bots = "";
let wiki = "";
/** All that the running muninn wrote to its console. */
let said = "";

async function start(): Promise<void> {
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
      WIKI_EXTRA: `${LIBRARY}=${wiki}`,
      WIKI_READONLY_ROOTS: wiki,
      WIKI_MODEL_ROOTS: wiki,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  said = "";
  for (const out of [muninn.stdout!, muninn.stderr!]) out.on("data", (d) => (said += d));
  await waitForOwnServer(muninn, `${BASE}/api/live`);
}

test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "muninn-e2e-sources-"));
  const library = writeLibrary(root, BOT);
  ({ wiki, bots } = library);
  await assertPortFree(e2ePort("chat-answer-sources/fake"));
  model = await startSourceModel(e2ePort("chat-answer-sources/fake"));
  model.rules = [LOANS, ROOMS, RULES, WORDS, LETTERS];
  writeFileSync(path.join(library.botDir, "config.json"), JSON.stringify({ connector: "openai-compat", model: "m", baseUrl: model.baseUrl, answerSources: { tools: [LIBRARY_TOOL] } }));

  sql = postgres(TEST_DB, { max: 2 });
  await clean();
  await sql`INSERT INTO users (id, username, display_name, platform) VALUES (${USER}, 'e2e-sources', 'E2E Sources', 'web')`;

  await start();
});

test.afterAll(async () => {
  muninn?.kill("SIGTERM");
  model?.stop();
  try {
    if (sql) await clean();
  } finally {
    await sql?.end();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

const newThread = async (name: string) =>
  (await sql!<{ id: string }[]>`INSERT INTO threads (user_id, bot_name, name) VALUES (${USER}, ${BOT}, ${name}) RETURNING id`)[0]!.id;
async function open(page: Page, threadId: string): Promise<void> {
  // «Skip extractions» is ticked: the memory readings would call the developer's own Haiku.
  await page.addInitScript(() => localStorage.setItem("muninn-skip-extractions", "1"));
  await page.goto(`${BASE}/chat?bot=${BOT}&user=${USER}&thread=${threadId}`);
  await expect(page.locator("#chatInput")).toBeEnabled();
}
async function ask(page: Page, question: string): Promise<void> {
  await page.locator("#chatInput").fill(question);
  await page.locator("#chatInput").press("Enter");
}
function holdCheck(): () => void {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  model!.gate = (r) => (r.kind === "answer" ? undefined : held);
  return release;
}
/** Where every line and block of the answers stands, and where the answers end. */
const places = (page: Page) => page.locator(".msg-bot").evaluateAll((bubbles) => bubbles.flatMap((b) => {
  const range = document.createRange();
  const walk = document.createTreeWalker(b.querySelector(".msg-body")!, NodeFilter.SHOW_TEXT);
  const out: number[] = [];
  while (walk.nextNode()) {
    range.selectNodeContents(walk.currentNode);
    for (const r of range.getClientRects()) out.push(r.top, r.left, r.width);
  }
  for (const el of b.querySelectorAll(".msg-body :not(.src-slot *)")) out.push(el.getBoundingClientRect().top);
  return [...out, b.getBoundingClientRect().bottom];
}));
const signs = (page: Page) => page.locator(".src-slot").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sign ?? ""));
const note = (page: Page) => page.locator(".msg-source-note").last();
const LOANS_SIGNS = ["", "1", "1", "2", "!", "?", "3"];
const noSidewaysScroll = (page: Page, box = "html") => expect(page.locator(box).evaluate((el) => el.scrollWidth - el.clientWidth)).resolves.toBeLessThanOrEqual(0);

/** Where everything stands once the turn has drawn its last: what it used, and the model's name. */
async function settled(page: Page): Promise<number[]> {
  let before: number[] = [];
  await expect.poll(async () => {
    const [was, now] = [before, await places(page)];
    before = now;
    return now.join() === was.join();
  }, { intervals: [300] }).toBe(true);
  expect(before.length).toBeGreaterThan(40);
  return before;
}

// At 360 px the line of a checked answer is two rows high or more, and the one while it is checked is one.
for (const [width, rule] of [[1440, LOANS], [390, LOANS], [360, LOANS], [1440, RULES], [1024, RULES], [960, RULES], [390, RULES]] as const) {
  test(`the marks move nothing, at ${width} px, for «${rule.question}»`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const release = holdCheck();
    await open(page, await newThread(`still ${width} ${rule === LOANS}`));
    await ask(page, rule.question);
    await expect(note(page)).toHaveAttribute("data-state", "running");
    // The texts that keep the room are laid out, and nobody sees them.
    expect(await note(page).locator("[data-room]").evaluateAll((els) => [els.length > 0, els.every((e) => e.getClientRects().length > 0), els.some((e) => e.checkVisibility({ visibilityProperty: true }))])).toEqual([true, true, false]);
    const before = await settled(page);
    release();
    await expect(note(page)).toHaveAttribute("data-state", "done");
    if (rule === LOANS) expect(await signs(page)).toEqual(LOANS_SIGNS);
    await expect(note(page)).toHaveText(`${rule === LOANS ? "1 claim does not match the page " : ""}Checked against the wiki. What has no mark is not checked.`);
    expect(await places(page)).toEqual(before);
    await noSidewaysScroll(page, "#chatMessages");
  });
}

test("the marks of an earlier answer that come last move nothing", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let first = true;
  model!.gate = (r) => {
    if (r.kind !== "places" || !first) return;
    first = false;
    return held;
  };
  await open(page, await newThread("two"));
  await ask(page, RULES.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await ask(page, ROOMS.question);
  const notes = page.locator(".msg-source-note");
  await expect(notes).toHaveCount(2);
  await expect(notes.nth(1)).toHaveAttribute("data-state", "done");
  await expect(notes.nth(0)).toHaveAttribute("data-state", "running");
  const before = await settled(page);
  release();
  await expect(notes.nth(0)).toHaveAttribute("data-state", "done");
  expect(await places(page)).toEqual(before);
});

test("the room for a mark stays on the line of its claim's last word at every width, empty and drawn", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = holdCheck();
  await open(page, await newThread("rooms"));
  await ask(page, RULES.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await settled(page);
  // Per width: the answer's height, its height with no rooms and each last word 25 px longer, and the rooms on another line.
  const sweep = () => page.locator(".msg-bot .msg-body").evaluate((body: HTMLElement) => {
    const longer = body.cloneNode(true) as HTMLElement;
    const lastText = (slot: Element) => {
      const walk = document.createTreeWalker(slot.closest(".msg-body")!, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      while (walk.nextNode() && walk.currentNode.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING) last = walk.currentNode as Text;
      return last!;
    };
    for (const slot of longer.querySelectorAll(".src-slot")) {
      const text = lastText(slot);
      const word = document.createElement("span");
      word.style.cssText = "white-space: nowrap; padding-right: 25px";
      const range = document.createRange();
      range.setStart(text, text.data.trimEnd().search(/\S+$/));
      range.setEnd(text, text.data.trimEnd().length);
      range.surroundContents(word);
      slot.remove();
    }
    body.after(longer);
    const out: { width: number; height: number; longer: number; away: number[] }[] = [];
    for (let width = 300; width <= 700; width += 5) {
      for (const el of [body, longer]) Object.assign(el.style, { width: `${width}px`, flex: "none" });
      const away = [...body.querySelectorAll(".src-slot")].flatMap((slot, i) => {
        const range = document.createRange();
        const text = lastText(slot);
        range.setStart(text, text.data.trimEnd().length - 1);
        range.setEnd(text, text.data.trimEnd().length);
        const [a, b] = [range.getBoundingClientRect(), slot.getBoundingClientRect()];
        return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 8 && b.left >= a.right - 1 && b.width === 20 ? [] : [i];
      });
      out.push({ width, height: body.offsetHeight, longer: longer.offsetHeight, away });
    }
    longer.remove();
    body.removeAttribute("style");
    return out;
  });
  const empty = await sweep();
  expect(empty).toHaveLength(81);
  expect(empty.filter((w) => w.away.length || w.height !== w.longer)).toEqual([]);
  release();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect((await signs(page)).filter(Boolean)).toHaveLength(13);
  expect(await sweep()).toEqual(empty);
});

test("the room stays with the last letters of a word that is wider than the column, empty and drawn", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = holdCheck();
  await open(page, await newThread("words"));
  await ask(page, WORDS.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await settled(page);
  // Per width: the answer's height, and the rooms that do not stand right behind their word's last letter.
  const sweep = () => page.locator(".msg-bot .msg-body").evaluate((body: HTMLElement) => {
    const lastLetters = [...body.querySelectorAll(".src-slot")].map((slot) => {
      const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walk.nextNode() && walk.currentNode.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING) {
        // A place to break that nobody sees is no last letter.
        const end = (walk.currentNode as Text).data.replace(/[\s\u200b]+$/, "").length;
        if (end) { range.setStart(walk.currentNode, end - 1); range.setEnd(walk.currentNode, end); }
      }
      return { slot, range };
    });
    const out: { width: number; height: number; away: number[] }[] = [];
    for (let width = 200; width <= 560; width += 2) {
      Object.assign(body.style, { width: `${width}px`, flex: "none" });
      const away = lastLetters.flatMap(({ slot, range }, i) => {
        const [a, b] = [range.getBoundingClientRect(), slot.getBoundingClientRect()];
        return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 8 && b.left >= a.right - 1 && b.width === 20 ? [] : [i];
      });
      out.push({ width, height: body.offsetHeight, away });
    }
    body.removeAttribute("style");
    return out;
  });
  const empty = await sweep();
  expect(empty).toHaveLength(181);
  expect(empty.filter((w) => w.away.length).map((w) => `${w.width} px: ${w.away}`)).toEqual([]);
  release();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect((await signs(page)).filter(Boolean)).toHaveLength(7);
  expect(await sweep()).toEqual(empty);
});

test("the room changes no letter before it: each stands as wide as in the same answer without rooms", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const release = holdCheck();
  await open(page, await newThread("letters"));
  await ask(page, LETTERS.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await settled(page);
  // The letters whose width is not the one they have with no rooms in the answer.
  const changed = () => page.locator(".msg-bot .msg-body").evaluate((body: HTMLElement) => {
    const measure = (answer: HTMLElement) => {
      Object.assign(answer.style, { width: "1200px", flex: "none" });
      const walk = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const out: { segment: string; width: number }[] = [];
      while (walk.nextNode()) for (const { index, segment } of new Intl.Segmenter().segment((walk.currentNode as Text).data)) {
        range.setStart(walk.currentNode, index);
        range.setEnd(walk.currentNode, index + segment.length);
        out.push({ segment, width: range.getBoundingClientRect().width });
      }
      return out;
    };
    // A copy, as the letters that are drawn already keep their shape when a room goes.
    const bare = body.cloneNode(true) as HTMLElement;
    bare.querySelectorAll(".src-slot").forEach((slot) => slot.remove());
    body.after(bare);
    const [marked, plain] = [measure(body), measure(bare)];
    // A letter's width can differ by a hair with where it stands.
    const other = marked.flatMap(({ segment, width }, i) => (Math.abs(width - plain[i]!.width) < 0.5 ? [] : [`${segment}: ${width.toFixed(1)}, not ${plain[i]!.width.toFixed(1)}`]));
    const out = { rooms: body.querySelectorAll(".src-slot").length, letters: marked.length, other };
    bare.remove();
    body.removeAttribute("style");
    return out;
  });
  const empty = await changed();
  expect(empty.other).toEqual([]);
  expect(empty.rooms).toBe(8);
  expect(empty.letters).toBeGreaterThan(300);
  release();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect((await signs(page)).filter(Boolean)).toHaveLength(8);
  expect(await changed()).toEqual(empty);
});

test("nobody tells the page how the checks ended: the lines go away, and the text a reader is at stays where it is", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.clock.install();
  holdCheck();
  await open(page, await newThread("untold"));
  // Not every browser holds a reader's place by itself.
  await page.addStyleTag({ content: "#chatMessages { overflow-anchor: none; }" });
  for (const n of [1, 2, 3]) {
    await ask(page, RULES.question);
    await expect(note(page)).toHaveAttribute("data-state", "running");
    await expect(page.locator(".msg-source-note")).toHaveCount(n);
  }
  await settled(page);
  await page.route("**/messages?thread=*", (route) => route.abort());
  // In the second of the three answers: the first one's line goes above the reader, the others below.
  const at = () => page.locator(".msg-bot li").nth(6).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await page.locator(".msg-bot li").nth(6).evaluate((el) => {
    const list = document.querySelector("#chatMessages")!;
    list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - 100;
  });
  const before = await at();
  await page.clock.fastForward(126_000);
  await expect(page.locator(".msg-source-note[data-state=running]")).toHaveCount(3);
  expect(await at()).toBe(before);
  await page.clock.fastForward(11_000);
  await expect(page.locator(".msg-source-note")).toHaveCount(0);
  expect(await at()).toBe(before);
});

test("a screen reader meets nothing at a claim without a mark, and the mark's name at one with it", async ({ page }) => {
  const release = holdCheck();
  await open(page, await newThread("spoken"));
  await ask(page, LOANS.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await settled(page);
  const cdp = await page.context().newCDPSession(page);
  const spoken = async () => {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const said = nodes.filter((n) => !n.ignored).map((n) => ({ role: n.role?.value as string, name: (n.name?.value ?? "") as string }));
    return {
      answer: said.some((n) => n.role === "StaticText" && n.name.includes("These are the rules")),
      unseen: said.filter((n) => /^\p{Cf}+$/u.test(n.name)).length,
      marks: said.filter((n) => n.role === "button" && /^(Source \d|Found no source|Does not match)/.test(n.name)).map((n) => n.name).toSorted(),
    };
  };
  expect(await spoken()).toEqual({ answer: true, unseen: 0, marks: [] });
  release();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect(await spoken()).toEqual({ answer: true, unseen: 0, marks: [
    "Does not match the page Loans at the library, section Late fees", "Found no source for this",
    "Source 1: the page Loans at the library, section Loans", "Source 1: the page Loans at the library, section Loans",
    "Source 2: the page Loans at the library, section Loans, says only a part of this", "Source 3: the page Loans at the library, section Late fees",
  ] });
});

test("a reload during the check and after it shows the same marks, and a copied answer has none", async ({ page }) => {
  const release = holdCheck();
  await open(page, await newThread("reload"));
  await ask(page, LOANS.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  await page.reload();
  await expect(note(page)).toHaveAttribute("data-state", "running");
  release();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect(await signs(page)).toEqual(LOANS_SIGNS);
  await page.reload();
  await expect(note(page)).toHaveAttribute("data-state", "done");
  expect(await signs(page)).toEqual(LOANS_SIGNS);

  const copied = await page.locator(".msg-bot .msg-body").evaluate((body) => {
    getSelection()!.selectAllChildren(body);
    return getSelection()!.toString();
  });
  expect(copied).toContain("says Loans.");
  expect(copied).toMatch(/pay by card at the desk\.\s/);
  expect(copied.match(/[!?]/g)).toBeNull();
  // The only digits are the answer's own prices, and the list's number is the browser's.
  expect(copied.match(/\d+(?= kr)|\d+(?! ?kr)/g)).toEqual(["50", "10"]);
});

test("the admins' page: the numbers, and a red mark opened by keyboard", async ({ page }) => {
  model!.gate = null;
  await open(page, await newThread("admin"));
  await ask(page, LOANS.question);
  await expect(note(page)).toHaveAttribute("data-state", "done");
  await ask(page, ROOMS.question);
  await expect(page.locator('.msg-source-note[data-state="done"]')).toHaveCount(2);

  await page.goto(`${BASE}/answer-checks`);
  const red = page.locator(".ac-red", { hasText: "A room is free for three hours" }).first();
  await expect(red).toContainText("A room is free for two hours.");
  await red.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(red.locator(".ac-open .ac-text")).toHaveText([LOANS.question, ROOMS.question, ROOMS.answer]);
  await page.keyboard.press("Enter");
  await expect(red.locator(".ac-open")).toHaveCount(0);

  await page.getByRole("button", { name: "30 days" }).click();
  await expect(page.locator(".ac-period [aria-pressed=true]")).toHaveText("30 days");
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await noSidewaysScroll(page);
  }
});

// Last: it stops the server that the other tests use.
test("a shutdown in the middle of a check does not wait for it; the server that starts again has room for marks from its first load, and the answer reads as not checked", async ({ page }) => {
  const release = holdCheck();
  const thread = await newThread("shutdown");
  const unanswered = new Set<Request>();
  page.on("request", (r) => r.resourceType() === "fetch" && unanswered.add(r));
  page.on("requestfinished", (r) => unanswered.delete(r));
  page.on("requestfailed", (r) => unanswered.delete(r));
  await open(page, thread);
  await ask(page, LOANS.question);
  await expect(note(page)).toHaveAttribute("data-state", "running");
  // The check shows before the turn has written its trace and before the check asks the model. A write that
  // comes after the database is closed is logged as an error, and this test is not about those. The page
  // draws «Turns» from the turn's last event, and asks for the tools right after.
  await expect(page.locator("#insLastResponse")).toContainText("Turns");
  await expect.poll(async () => {
    const spans = await sql!<{ name: string; ended: boolean }[]>`SELECT name, duration_ms IS NOT NULL AS ended FROM traces
      WHERE trace_id = (SELECT trace_id FROM messages WHERE thread_id = ${thread} AND role = 'assistant')`;
    return { open: spans.filter((s) => !s.ended).map((s) => s.name).sort(), root: spans.some((s) => s.name === "web_message"), unanswered: [...unanswered].map((r) => r.url()) };
  }).toEqual({ open: ["claude:source-places", "source_check"], root: true, unanswered: [] });
  const gone = new Promise((r) => muninn!.once("exit", r));
  const from = Date.now();
  muninn!.kill("SIGTERM");
  await gone;
  // Waiting for the memory readings takes up to 10 seconds.
  expect(Date.now() - from).toBeLessThan(5_000);
  expect(said).toContain("Shutting down");
  expect(said).not.toMatch(/ERR|Source check|write span/);

  release();
  await start();
  // Before any page reads the thread.
  const conversations = `${BASE}/chat/conversations`;
  const listed = (await (await fetch(conversations)).json()) as { conversations: { id: string; userId: string }[] };
  const { conversation } = (await (await fetch(`${conversations}/${listed.conversations.find((c) => c.userId === USER)!.id}`)).json()) as { conversation: { messages: { sender: string; threadId: string; text: string }[] } };
  expect(conversation.messages.find((m) => m.sender === "bot" && m.threadId === thread)!.text.split("src-slot")).toHaveLength(LOANS_SIGNS.length + 1);
  await open(page, thread);
  await expect(note(page)).toHaveAttribute("data-state", "none");
});
