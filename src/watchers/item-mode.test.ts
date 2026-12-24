/**
 * X and Anthropic posts as alerts of their own: `runWatchers` with the real checkers and the real
 * digest on the test database. Only the model, the network and Telegram are fake, the posts invented.
 *
 * Own `bun test` process: `mock.module` on the executor.
 */
import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Watcher, WatcherType } from "../types.ts";
import type { SourceHealthMap } from "./source-health.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";

let answer: string;
let prompt: string;
const executor = await import("../scheduler/executor.ts");
mock.module("../scheduler/executor.ts", () => ({
  ...executor,
  trackUsage: () => {},
  spawnHaiku: async (p: string) => {
    prompt = p;
    return { result: answer, inputTokens: 0, outputTokens: 0, model: "invented" };
  },
}));

const heldAlerts = await import("../db/held-alerts.ts");
const { runWatchers, __resetCheckerGuardForTest } = await import("./runner.ts");
const { sendDueDigests } = await import("./digest-sender.ts");
const { DEFAULT_X_PROMPT, DEFAULT_X_ITEM_PROMPT } = await import("./x.ts");
const { DEFAULT_ANTHROPIC_DAILY_PROMPT, DEFAULT_ANTHROPIC_ITEM_PROMPT } = await import("./anthropic.ts");
const { withInterestProfile } = await import("../profile/inject.ts");
const { getDb } = await import("../db/client.ts");
const { saveWatcher, getWatcherById, recordNotifiedIds, setWatcherSnapshot, getWatcherSnapshot } = await import("../db/watchers.ts");

const { SOURCE_HEALTH_KEY } = await import("./source-health.ts");

setupTestDb();

const USER = "4242";
const ON = { name: "harbourbot", dir: "/nonexistent", persona: "", alertDigest: { slots: ["08:00"] } } as unknown as BotConfig;
const OFF = { ...ON, alertDigest: undefined } as BotConfig;
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

let sent: string[];
let telegramDown: boolean;
const api = {
  sendMessage: async (_: unknown, text: string) => {
    if (telegramDown) throw new Error("invented outage");
    sent.push(text);
    return { message_id: 700 + sent.length };
  },
} as unknown as Api;

interface Post { id: string; handle: string; text: string; score?: number; footer?: string }
let posts: Post[];
const urlOf = (p: Post) => `https://x.com/${p.handle}/status/${p.id}`;
const promptText = (p: Post) => `@${p.handle}: ${p.text}\n  URL: ${urlOf(p)}`;
const DOCS = "https://platform.claude.com/docs/en/";
let docPages: string[];
/** What huginn answers instead of its listing or a post, when set. */
let huginn: { listing?: () => Response; post?: () => Response };
let feedTitle: string;
let feed: { title: string; url: string; body?: string }[];
const atom = () =>
  `<feed><title>${feedTitle}</title>${feed
    .map((e) => `<entry><title>${e.title}</title><link rel="alternate" href="${e.url}"/><updated>${new Date().toISOString()}</updated>${e.body ? `<content>${e.body}</content>` : ""}</entry>`)
    .join("")}</feed>`;
const fetched = spyOn(globalThis, "fetch").mockImplementation((async (input: unknown) => {
  const url = String(input);
  if (huginn.listing && url.includes("/api/collection/")) return huginn.listing();
  if (huginn.post && url.includes("/api/document/")) return huginn.post();
  if (url.includes("/api/collection/")) return Response.json({ documents: posts.map((p) => ({ id: `${TODAY}_${p.handle}_${p.id}.md`, url: urlOf(p), combined_score: p.score })) });
  if (url.includes("/api/document/")) {
    const p = posts.find((q) => url.endsWith(`_${q.id}.md`))!;
    return Response.json({ text: `# @${p.handle} — Invented\n\n${p.text}\n\n---\n\n${p.footer ?? ""}`, metadata: { url: urlOf(p), combined_score: p.score } });
  }
  if (url === "https://feed.test/a.atom") return new Response(atom());
  if (url === "https://feed.test/llms.txt") return new Response(`${"# Invented docs\n".repeat(80)}${docPages.map((d) => `- [${d}](${DOCS}${d}.md)`).join("\n")}`, { headers: { "content-type": "text/plain" } });
  throw new Error(`no such address: ${url}`);
}) as unknown as typeof fetch);
afterAll(() => {
  fetched.mockRestore();
});

beforeEach(() => {
  [answer, prompt, sent, telegramDown] = ["[]", "", [], false];
  posts = [
    { id: "101", handle: "pier", text: "Harbour Expo — meeting Berit Quay and Jonas Crane", score: 0.9 },
    { id: "102", handle: "dock", text: "Harbour Expo — talk by Berit Quay and Jonas Crane", score: 0.8 },
    { id: "103", handle: "buoy", text: "A tide table for agents", score: 0.7 },
  ];
  feed = [
    { title: "v1.2.0", url: "https://github.com/example/crane-kit/releases/tag/v1.2.0", body: "Adds a second hook" },
    { title: "v1.1.0", url: "https://github.com/example/crane-kit/releases/tag/v1.1.0" },
  ];
  huginn = {};
  feedTitle = "Release notes from crane-kit";
  docPages = ["old"];
  __resetCheckerGuardForTest();
});

const X = { collection: "x-feed" };
const HIGHLIGHTS = { ...X, quietMode: true };
const X_DAILY = { ...X, dedupByTweetId: false };
const A_DAILY = { digest: true, quietMode: true, feeds: ["https://feed.test/a.atom"], tier2: true, llmsTxtUrl: "https://feed.test/llms.txt" };

async function row(type: WatcherType, config: Record<string, unknown>, over: Record<string, unknown> = {}): Promise<string> {
  const id = await saveWatcher({ ...makeWatcher({ userId: USER, botName: "harbourbot", name: "Harbour" }), type, intervalMs: HOUR, config, ...over } as Parameters<typeof saveWatcher>[0]);
  await recordNotifiedIds(id, ["old"]); // an Anthropic row without one only records a baseline
  await setWatcherSnapshot(id, "tier2:llms", [`${DOCS}old.md`]);
  return id;
}
async function run(id: string, bot = ON, over: Partial<Watcher> = {}): Promise<string[]> {
  await runWatchers(api, bot, undefined, [{ ...(await getWatcherById(id))!, ...over }]);
  return recorded(id);
}
const recorded = async (id: string) => (await getWatcherById(id))!.lastNotifiedIds.slice(1);
const queue = () => getDb()`SELECT alert_id, headline, url, score, urgency, body FROM held_alerts ORDER BY id`;
const queuedIds = async () => (await queue()).map((r) => r.alert_id as string);
/** Switch off: everything held is due now. */
const digest = async () => {
  sent = [];
  await sendDueDigests(api, OFF);
  return sent.join("\n");
};
const recordedHandover = (ids: string[]) => ids.filter((i) => i.startsWith("x-item:"));
const pick = (...ns: number[]) => JSON.stringify(ns.map((n) => ({ n, headline: `Headline ${n}` })));
/** `fn` with the legacy fetcher's script answering these posts. */
async function withFetcher<T>(tweets: Record<string, unknown>[], fn: () => Promise<T>): Promise<T> {
  const real = Bun.spawn;
  const spawned = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) =>
    Array.isArray(args[0]) && args[0][0] === "uv"
      ? { stdout: new Response(JSON.stringify(tweets)).body, stderr: new Response("").body, exited: Promise.resolve(0), kill() {} }
      : (real as (...a: unknown[]) => unknown)(...args)) as typeof Bun.spawn);
  try {
    return await fn();
  } finally {
    spawned.mockRestore();
  }
}
const TWEET = { id: "7", author: "a", handle: "mole", text: "Breakwater news\nmore", url: "https://x.com/mole/status/7", likes: 1, engagement_score: 12 };
/** Neither the queue nor Telegram takes anything. */
async function runWithBothDown(id: string): Promise<string[]> {
  const hold = spyOn(heldAlerts, "holdAlerts").mockRejectedValue(new Error("invented: no table"));
  telegramDown = true;
  const ids = await run(id);
  hold.mockRestore();
  telegramDown = false;
  return ids;
}

describe("outside item mode the prompt and the message are today's", () => {
  const xPrompt = (ending: string) =>
    `You are curating a user's X/Twitter timeline into a digest.

Here are 3 tweets from the home timeline, pre-ranked by relevance to the user's interests:

${posts.map(promptText).join("\n\n---\n\n")}

${ending}`;
  const aPrompt = (ending: string) =>
    `${ending}

Items:

1. [Docs (llms.txt)] new
   ${DOCS}new.md
2. [Release notes from crane-kit] v1.2.0
   https://github.com/example/crane-kit/releases/tag/v1.2.0
3. [Release notes from crane-kit] v1.1.0
   https://github.com/example/crane-kit/releases/tag/v1.1.0`;
  const slack = { slackChannels: ["C0123456789"] };
  const cases: [string, BotConfig, Record<string, unknown>, Partial<Watcher>][] = [
    ["switch off", OFF, {}, {}],
    ["Run now", ON, {}, { forceNextRun: true }],
    ["a weekly row", ON, {}, { intervalMs: WEEK }],
    ["a Slack mirror", ON, slack, {}],
  ];
  for (const [name, bot, config, over] of cases) {
    test(`X, ${name}`, async () => {
      answer = `**Top Picks** — Berit Quay and Jonas Crane\n${pick(1)}`; // in item mode this would be read as a list
      const id = await row("x", { ...X_DAILY, ...config });
      const ids = await run(id, bot, over);
      expect(prompt).toBe(xPrompt(DEFAULT_X_PROMPT));
      if (config.slackChannels) expect((await queue()).map((r) => r.body)).toEqual([answer]);
      else expect((await getDb()`SELECT content FROM messages`).map((r) => r.content)).toEqual([`\u{1D54F} **Harbour**\n ${answer}`]);
      expect(ids).toEqual([expect.stringMatching(/^x-digest-\d+$/), expect.stringMatching(/^h:/), "tw:101", "tw:102", "tw:103"]);
      await run(await row("x", { ...X, prompt: "My own words.", ...config }), bot, over);
      expect(prompt).toBe(xPrompt("My own words."));
    });
    test(`Anthropic, ${name}`, async () => {
      docPages.push("new");
      answer = `**Top**\n${pick(1)}`;
      const id = await row("anthropic", { ...A_DAILY, ...config });
      const ids = await run(id, bot, over);
      expect(prompt).toBe(aPrompt(DEFAULT_ANTHROPIC_DAILY_PROMPT));
      if (config.slackChannels) expect((await queue()).map((r) => r.body)).toEqual([answer]);
      else expect((await getDb()`SELECT content FROM messages`).map((r) => r.content)).toEqual([`\u{1F9E0} **Harbour**\n ${answer}`]);
      expect(ids).toEqual([expect.stringMatching(/^anthropic:digest:\d+$/), `an:${DOCS}new.md`, ...feed.map((e) => e.url)]);
    });
  }

  for (const [name, bot, config, over] of cases) {
    test(`X, ${name}: a post handed over earlier is in the list, and the queue is not asked`, async () => {
      answer = pick(1);
      const id = await row("x", X_DAILY);
      await run(id);
      expect([await queuedIds(), recordedHandover(await recorded(id))]).toEqual([["x-item:101"], ["x-item:101"]]);
      await getDb()`UPDATE watchers SET config = ${getDb().json({ ...X_DAILY, ...config } as never)} WHERE id = ${id}`;
      const asked = spyOn(heldAlerts, "listHeldAlertIds");
      await run(id, bot, over);
      const calls = asked.mock.calls.length;
      asked.mockRestore();
      expect([prompt.includes("@pier"), calls]).toEqual([true, 0]);
    });
  }

  test("a post without text from the legacy fetcher is sent as before", async () => {
    answer = "**Top Picks**";
    const ids = await withFetcher([{ ...TWEET, text: null }], async () => run(await row("x", {}), OFF));
    expect(prompt).toContain("\n\n@mole: null\n  URL: https://x.com/mole/status/7\n\n");
    expect([sent, ids.at(-1)]).toEqual([["\u{1D54F} <b>Harbour</b>\n <b>Top Picks</b>"], "tw:7"]);
  });

  test.each([
    ["on an ordinary row", X_DAILY, " \n"],
    ["on a quiet row", HIGHLIGHTS, " \n"],
    ["of zero-width characters", X_DAILY, "\u200b\n\u200b"],
    ["of a word joiner", X_DAILY, "\u2060"],
    ["of an empty code fence", X_DAILY, "```markdown\n```"],
    ["of an empty fence with an odd language", X_DAILY, "```c++\n```"],
  ])("a blank X digest %s sends nothing and offers the posts again", async (_, config, blank) => {
    answer = blank;
    const id = await row("x", config);
    expect([await run(id, OFF), sent]).toEqual([[], []]);
    expect((await getWatcherSnapshot(id, SOURCE_HEALTH_KEY)) as SourceHealthMap).toMatchObject({
      "x:digest": { outcome: "error", detail: "digest model returned empty output" },
    });
    answer = "**Top Picks**";
    prompt = "";
    expect((await run(id, OFF)).slice(-3)).toEqual(["tw:101", "tw:102", "tw:103"]);
    expect([sent.length, prompt.includes("@pier")]).toEqual([1, true]);
  });

  test("an X digest in a one-line fence is sent", async () => {
    answer = "```Nothing```";
    const ids = await run(await row("x", X_DAILY), OFF);
    expect([sent, ids.at(-1)]).toEqual([[expect.stringContaining("Nothing")], "tw:103"]);
  });

  test.each([
    ["on an ordinary row", { ...A_DAILY, quietMode: false }, " \n"],
    ["on a quiet row", A_DAILY, " \n"],
    ["of zero-width characters", A_DAILY, "\u200b\n\u2060"],
    ["of an empty code fence", A_DAILY, "```markdown\n```"],
    ["of an empty fence with an odd language", A_DAILY, "~~~objective-c\n~~~"],
  ])("a blank Anthropic digest %s sends nothing and offers the items again", async (_, config, blank) => {
    docPages.push("new");
    answer = blank;
    const id = await row("anthropic", config);
    expect([await run(id, OFF), sent]).toEqual([[], []]);
    expect(await getWatcherSnapshot(id, "tier2:llms")).toEqual([`${DOCS}old.md`]);
    answer = "```**Top**```";
    prompt = "";
    expect((await run(id, OFF)).slice(1)).toEqual([`an:${DOCS}new.md`, ...feed.map((e) => e.url)]);
    expect([sent.length, prompt.includes(`${DOCS}new.md`)]).toEqual([1, true]);
  });

  test("SKIP on a quiet row is still a skip to X's health", async () => {
    answer = "SKIP";
    for (let i = 0; i < 4; i++) await run(await row("x", HIGHLIGHTS), OFF);
    const id = await row("x", { ...X_DAILY, quietMode: true });
    for (let i = 0; i < 3; i++) await run(id, OFF);
    expect(sent).toEqual([expect.stringContaining("x:digest")]);
  });
});

describe("an X feed that delivers nothing is a problem, not a quiet day", () => {
  const down = () => new Response("invented", { status: 503 });
  const health = async (id: string) => (await getWatcherSnapshot(id, SOURCE_HEALTH_KEY)) as SourceHealthMap;
  const oldPost = () => Response.json({ documents: [{ id: "2020-01-01_pier_9.md", url: "https://x.com/pier/status/9" }] });

  test.each([
    ["no post in the window", { listing: oldPost }, "skipped", "none of the 1 posts in x-feed is from the last 2 day(s)"],
    ["an empty collection", { listing: () => Response.json({ documents: [] }) }, "skipped", "none of the 0 posts in x-feed is from the last 2 day(s)"],
    ["a failed listing", { listing: down }, "error", "huginn answered 503 for the list of posts"],
    ["a listing without documents", { listing: () => Response.json({ error: "invented" }) }, "error", "huginn could not be read: "],
    ["every post failing to load", { post: down }, "error", "none of the 3 new posts could be loaded"],
  ] as const)("%s: the chip is not ok, and the third run in a row is one alert", async (_, answers, outcome, detail) => {
    huginn = answers;
    const id = await row("x", HIGHLIGHTS);
    for (let i = 1; i <= 2; i++) {
      await run(id);
      expect([sent, (await health(id))["x:digest"]]).toEqual([[], expect.objectContaining({ outcome, detail: expect.stringContaining(detail), consecutive: i })]);
    }
    await run(id);
    await run(id);
    expect(sent).toEqual([expect.stringContaining("x:digest")]);
    expect(sent[0]).toContain(detail);
    huginn = {};
    await run(id);
    expect((await health(id))["x:digest"]).toMatchObject({ outcome: "ok", consecutive: 0 });
  });

  test("the legacy fetcher answering no posts, or failing, counts the same way", async () => {
    const id = await row("x", {});
    await withFetcher([], () => run(id, OFF));
    expect((await health(id))["x:digest"]).toMatchObject({ outcome: "skipped", detail: "the X fetcher returned no posts" });
    await withFetcher(undefined as never, () => run(id, OFF));
    expect((await health(id))["x:digest"]).toMatchObject({ outcome: "error", consecutive: 2 });
  });

  /** An X post id made `hours` ago: X puts the time in the id. */
  const idFrom = (hours: number) => String((BigInt(Math.round(Date.now() - hours * 3_600_000)) - 1288834974657n) << 22n);

  test.each([
    ["seen before", HIGHLIGHTS, 11.5, "ok"],
    ["seen before", HIGHLIGHTS, 12.5, "skipped"],
    ["handed over by an earlier run", X_DAILY, 11.5, "ok"],
    ["handed over by an earlier run", X_DAILY, 12.5, "skipped"],
  ] as const)("every post %s (%o), the newest %d hours old: %s", async (_, config, hours, outcome) => {
    posts = [{ ...posts[0]!, id: idFrom(hours + 5) }, { ...posts[1]!, id: idFrom(hours) }];
    answer = pick(1, 2);
    const id = await row("x", config);
    await run(id);
    prompt = "";
    await run(id);
    const digest = (await health(id))["x:digest"]!;
    expect([prompt, digest.outcome, digest.detail]).toEqual(["", outcome, outcome === "ok" ? undefined : `no new post in x-feed for ${Math.floor(hours)} hours`]);
  });

  test.each([
    ["one", 1, 1, { outcome: "ok" }],
    ["one, in a feed that has stopped", 1, 13, { outcome: "skipped", detail: "no new post in x-feed for 13 hours" }],
    ["two", 2, 1, { outcome: "error", detail: "none of the 2 new posts could be loaded" }],
  ] as const)("%s post(s) that will not load, beside posts seen before", async (_, dead, hours, expected) => {
    posts = posts.slice(0, 2).map((p, i) => ({ ...p, id: idFrom(hours + i) }));
    const id = await row("x", HIGHLIGHTS);
    await run(id);
    for (let i = 0; i < dead; i++) posts.push({ ...posts[0]!, id: idFrom(hours + 3 + i) });
    huginn = { post: down };
    await run(id);
    expect((await health(id))["x:digest"]).toMatchObject(expected);
  });

  test("a failed fetch keeps the other sources' records", async () => {
    const id = await row("x", HIGHLIGHTS);
    const capture = { outcome: "error", at: 1, consecutive: 2, lastOkAt: 1 };
    await setWatcherSnapshot(id, SOURCE_HEALTH_KEY, { "x:capture-gate": capture, "x:author-scores": capture });
    huginn = { listing: down };
    await run(id);
    expect(await health(id)).toMatchObject({ "x:capture-gate": capture, "x:author-scores": capture });
  });
});

describe("X posts as items", () => {
  test("two posts naming the same people are both lines, best score first, and every post is recorded", async () => {
    const id = await row("x", { ...HIGHLIGHTS, prompt: "My own words." });
    await getDb()`INSERT INTO interest_profiles (user_id, bot_name, profile) VALUES (${USER}, 'harbourbot', 'Invented interest in cranes')`;
    posts[1]!.score = 0.95; // listed first, and the model puts it last
    answer = pick(2, 1);
    expect((await run(id)).sort()).toEqual(["tw:101", "tw:102", "tw:103", "x-item:101", "x-item:102", expect.stringMatching(/^x-silent-/)]);
    expect(prompt).toContain(`\n\n1. ${promptText(posts[1]!)}\n\n---\n\n2. ${promptText(posts[0]!)}\n\n---\n\n3. ${promptText(posts[2]!)}\n\n`);
    expect(prompt.endsWith(`\n\n${withInterestProfile(DEFAULT_X_ITEM_PROMPT, "Invented interest in cranes")}`)).toBe(true);
    expect([...(await queue())]).toEqual([
      { alert_id: "x-item:101", headline: "Headline 2", url: urlOf(posts[0]!), score: 0.9, urgency: "low", body: `**Headline 2**\n${promptText(posts[0]!)}` },
      { alert_id: "x-item:102", headline: "Headline 1", url: urlOf(posts[1]!), score: 0.95, urgency: "low", body: `**Headline 1**\n${promptText(posts[1]!)}` },
    ]);
    expect(sent).toEqual([]);
    expect(await digest()).toContain(`\u{1D54F} <b>X</b>\n• <a href="${urlOf(posts[1]!)}">Headline 1</a>\n• <a href="${urlOf(posts[0]!)}">Headline 2</a>`);
  });

  test("so are two that come a run apart, and no content hash is recorded", async () => {
    const id = await row("x", HIGHLIGHTS);
    const [second] = posts.splice(1, 1);
    answer = pick(1);
    await run(id);
    posts.push(second!);
    const ids = await run(id);
    expect([await queuedIds(), ids.filter((i) => i.startsWith("h:"))]).toEqual([["x-item:101", "x-item:102"], []]);
  });

  test("a post without a score has none, so it comes after the scored ones, and a missing headline is the post's own", async () => {
    delete posts[0]!.score;
    answer = '[{"n": 3}, {"n": 1, "headline": "Scored"}]';
    await run(await row("x", HIGHLIGHTS));
    expect((await queue()).map((r) => [r.alert_id, r.headline, r.score])).toEqual([
      ["x-item:101", `@pier: ${posts[0]!.text}`, null],
      ["x-item:102", "Scored", 0.8],
    ]);
  });

  test("the number is looked up in the order the prompt showed, also when amplification changes it", async () => {
    const article = "- **Article:** https://x.com/owner/article/9";
    posts = [
      { id: "1", handle: "plain", text: "Top post", score: 0.9 },
      ...[2, 3, 4].map((i) => ({ id: `${i}`, handle: `fan${i}`, text: `Read this, says ${i}`, score: 0.7 - i / 10, footer: article })),
      { id: "5", handle: "other", text: "Second best", score: 0.65 },
      { id: "6", handle: "owner", text: "The article itself", score: 0.1, footer: `- **Type:** article\n${article}` },
    ];
    answer = pick(2);
    await run(await row("x", { ...X_DAILY, topN: 2, amplificationMinAuthors: 3 }));
    expect(prompt).toContain("\n2. [ARTICLE/NOTE] @owner: The article itself");
    expect((await queue()).map((r) => [r.alert_id, r.url, r.score])).toEqual([["x-item:6", "https://x.com/owner/status/6", 0.1]]);
  });

  test("Daily leaves out a post it handed over and keeps one it only saw", async () => {
    const id = await row("x", X_DAILY);
    answer = pick(1);
    expect(await run(id)).toContain("tw:102");
    answer = pick(2);
    await run(id);
    expect([prompt.includes("@pier"), prompt.includes("1. @dock"), prompt.includes("2. @buoy")]).toEqual([false, true, true]);
    expect(await queuedIds()).toEqual(["x-item:101", "x-item:103"]);
  });

  test("Highlights leaves out a post it only saw", async () => {
    const id = await row("x", HIGHLIGHTS);
    answer = pick(1);
    await run(id);
    posts.push({ id: "104", handle: "reef", text: "A new reef chart", score: 0.4 });
    await run(id);
    expect([prompt.includes("@dock"), prompt.includes("1. @reef"), await queuedIds()]).toEqual([false, true, ["x-item:101", "x-item:104"]]);
  });

  test.each([["Highlights", HIGHLIGHTS], ["Daily", X_DAILY]])("%s: a post handed over stays out when 600 newer ids have pushed its own out", async (_, config) => {
    const id = await row("x", config);
    const [handedOver] = posts;
    answer = pick(1);
    await run(id);
    posts = Array.from({ length: 610 }, (_, i) => ({ id: `${5000 + i}`, handle: "gull", text: `Gull ${i}`, score: 0.5 }));
    answer = "[]";
    const ids = await run(id, ON, { config: { ...config, maxDocs: 610 } });
    expect([ids.length, ids.includes("tw:101"), ids.includes("x-item:101")]).toEqual([599, false, false]);
    posts = [handedOver!, { id: "104", handle: "reef", text: "A new reef chart", score: 0.4 }];
    answer = pick(1);
    await run(id);
    expect([prompt.includes("@pier"), prompt.includes("1. @reef"), await queuedIds()]).toEqual([false, true, ["x-item:101", "x-item:104"]]);
  });

  test("the queue cannot be read: the run goes on with the ids it has recorded", async () => {
    const id = await row("x", X_DAILY);
    answer = pick(1);
    await run(id);
    const read = spyOn(heldAlerts, "listHeldAlertIds").mockRejectedValue(new Error("invented: no table"));
    await run(id);
    const calls = read.mock.calls.length;
    read.mockRestore();
    expect([calls, prompt.includes("@pier"), await queuedIds()]).toEqual([1, false, ["x-item:101", "x-item:102"]]);
  });

  test("a post listed from Highlights is not listed again from Daily that day", async () => {
    answer = pick(1);
    await run(await row("x", HIGHLIGHTS));
    expect(await digest()).toContain(urlOf(posts[0]!));
    answer = pick(1, 3);
    await run(await row("x", X_DAILY));
    const second = await digest();
    expect([second.includes(urlOf(posts[0]!)), second.includes(urlOf(posts[2]!))]).toEqual([false, true]);
  });

  test.each(["[]", "SKIP"])("%s four times in a row: the posts are recorded, and no health alert", async (empty) => {
    answer = empty;
    const id = await row("x", { ...X_DAILY, quietMode: true });
    for (let i = 0; i < 4; i++) expect(await run(id)).toEqual(expect.arrayContaining(["tw:101", "tw:102", "tw:103"]));
    expect([sent, await queuedIds()]).toEqual([[], []]);
  });

  test.each([
    ["no list", "**Top Picks**\n- [ ] [Crane post](https://x.com/pier/status/101) and more [1]"],
    ["a list of the skipped after the picked", `Picked: [1, 3]\nSkipped: ${pick(2)}`],
    ["an empty list with a note", '{"items": [], "note": "nothing new"}'],
  ])("an answer that is %s is held as one block, with every post recorded", async (_, text) => {
    answer = text;
    const ids = await run(await row("x", HIGHLIGHTS));
    expect((await queue()).map((r) => [r.alert_id, r.body, r.headline, r.url])).toEqual([[expect.stringMatching(/^x-digest-\d+$/), answer, null, null]]);
    expect(ids).toEqual(expect.arrayContaining(["tw:101", "tw:102", "tw:103"]));
  });

  test.each([["blank", " \n"], ["only numbers outside the batch", pick(4, 99)]])("an answer that is %s records nothing, and the third one is a health alert", async (_, bad) => {
    answer = bad;
    const id = await row("x", HIGHLIGHTS);
    for (let i = 0; i < 2; i++) expect([await run(id), sent]).toEqual([[], []]);
    expect(await run(id)).toEqual([expect.stringMatching(/^watcher-health:/)]);
    expect([sent, await queuedIds()]).toEqual([[expect.stringMatching(/x:digest[\s\S]*error/)], []]);
  });

  test("the queue and the send both fail: the picked posts are offered again", async () => {
    const id = await row("x", HIGHLIGHTS);
    answer = pick(1);
    expect(await runWithBothDown(id)).toEqual([]);
    await run(id);
    expect([prompt.includes("1. @pier"), await queuedIds()]).toEqual([true, ["x-item:101"]]);
  });

  test("the queue fails and the send does not: one message with both posts in full", async () => {
    const hold = spyOn(heldAlerts, "holdAlerts").mockRejectedValue(new Error("invented: no table"));
    answer = pick(1, 2);
    const ids = await run(await row("x", HIGHLIGHTS));
    hold.mockRestore();
    expect(sent).toEqual([`\u{1D54F} <b>Harbour</b>\n <b>Headline 1</b>\n${promptText(posts[0]!)}\n\n <b>Headline 2</b>\n${promptText(posts[1]!)}`]);
    expect(ids).toEqual(expect.arrayContaining(["x-item:101", "x-item:102", "tw:101", "tw:102", "tw:103"]));
  });

  test("the legacy fetcher: the same ids, its own title, and no score", async () => {
    answer = '[{"n": 1}]';
    const id = await row("x", {});
    const ids = await withFetcher([TWEET], () => run(id));
    expect((await queue()).map((r) => [r.alert_id, r.headline, r.url, r.score])).toEqual([["x-item:7", "@mole: Breakwater news", TWEET.url, null]]);
    expect(ids).toEqual(["x-item:7", "tw:7"]);
    await recordNotifiedIds(id, ["old"]);
    await withFetcher([TWEET, { ...TWEET, id: "8", handle: "gull" }], () => run(id));
    expect([prompt.includes("@mole"), await queuedIds()]).toEqual([false, ["x-item:7", "x-item:8"]]);
  });

  test("the legacy fetcher: a post it only saw is left out", async () => {
    const id = await row("x", {});
    expect(await withFetcher([TWEET], () => run(id))).toEqual([expect.stringMatching(/^x-silent-/), "tw:7"]);
    await withFetcher([TWEET, { ...TWEET, id: "8", handle: "gull" }], () => run(id));
    expect([prompt.includes("@mole"), prompt.includes("1. @gull")]).toEqual([false, true]);
  });

  test("the legacy fetcher: a post without text has its handle as its headline", async () => {
    answer = '[{"n": 1}]';
    await withFetcher([{ ...TWEET, text: null }], async () => run(await row("x", {})));
    expect((await queue()).map((r) => r.headline)).toEqual(["@mole:"]);
  });
});

describe("Anthropic posts as items", () => {
  const [v12, v11] = ["https://github.com/example/crane-kit/releases/tag/v1.2.0", "https://github.com/example/crane-kit/releases/tag/v1.1.0"];

  test("each pick is a line of its own, a release names its source, and the rest is recorded", async () => {
    docPages.push("new");
    feed.push({ title: "v1.0.0", url: "https://github.com/example/crane-kit/releases/tag/v1.0.0" });
    const id = await row("anthropic", { ...A_DAILY, prompt: "My own words." });
    await getDb()`INSERT INTO interest_profiles (user_id, bot_name, profile) VALUES (${USER}, 'harbourbot', 'Invented interest in cranes')`;
    answer = '[{"n": 3}, {"n": 2, "headline": "v1.2.0 adds a hook"}, {"n": 1, "headline": "The docs explain new"}]';
    const ids = await run(id);
    expect(prompt.startsWith(`${withInterestProfile(DEFAULT_ANTHROPIC_ITEM_PROMPT, "Invented interest in cranes")}\n\nItems:\n\n1. [Docs (llms.txt)] new\n`)).toBe(true);
    expect(prompt).toContain(`\n2. [Release notes from crane-kit] v1.2.0\n   ${v12}\n   Adds a second hook\n3. `);
    expect((await queue()).map((r) => [r.alert_id, r.headline, r.url, r.score, r.urgency])).toEqual([
      [v11, "crane-kit v1.1.0", v11, null, "low"],
      [v12, "crane-kit v1.2.0 adds a hook", v12, null, "low"],
      [`an:${DOCS}new.md`, "The docs explain new", `${DOCS}new.md`, null, "low"],
    ]);
    expect((await queue())[1]!.body).toBe(`**crane-kit v1.2.0 adds a hook**\nRelease notes from crane-kit — v1.2.0\nAdds a second hook\n${v12}`);
    expect(ids.filter((i) => !i.startsWith("anthropic:silent:")).sort()).toEqual([`an:${DOCS}new.md`, ...feed.map((e) => e.url)].sort());
    const text = await digest();
    expect(text.indexOf("crane-kit v1.1.0")).toBeGreaterThan(0);
    expect(text.indexOf("crane-kit v1.1.0")).toBeLessThan(text.indexOf("crane-kit v1.2.0 adds a hook"));
  });

  test("a headline that names the source in its own words and order stays as it is", async () => {
    answer = '[{"n": 1, "headline": "The kit for cranes, Crane 1.2.0, adds a hook"}]';
    await run(await row("anthropic", A_DAILY));
    expect((await queue())[0]!.headline).toBe("The kit for cranes, Crane 1.2.0, adds a hook");
  });

  test("the word anthropic in a repository's name is not asked for, the rest of the name is", async () => {
    feedTitle = "Release notes from anthropic-crane-kit";
    answer = '[{"n": 1, "headline": "Crane Kit 1.2.0 adds a hook"}, {"n": 2, "headline": "Crane 1.1.0 is out"}]';
    await run(await row("anthropic", A_DAILY));
    expect((await queue()).map((r) => r.headline)).toEqual(["Crane Kit 1.2.0 adds a hook", "anthropic-crane-kit Crane 1.1.0 is out"]);
  });

  test.each([["[]"], ["SKIP"]])("%s records every id and moves the snapshot", async (empty) => {
    docPages.push("new");
    answer = empty;
    const id = await row("anthropic", { ...A_DAILY, quietMode: false });
    expect((await run(id)).slice(1)).toEqual([`an:${DOCS}new.md`, v12, v11]);
    expect([await queuedIds(), await getWatcherSnapshot(id, "tier2:llms")]).toEqual([[], [`${DOCS}old.md`, `${DOCS}new.md`]]);
  });

  test.each([["blank", ""], ["blank in a fence", "~~~ JSON\n~~~"], ["only numbers outside the batch", pick(9)]])("an answer that is %s records no id and no snapshot", async (_, bad) => {
    docPages.push("new");
    answer = bad;
    const id = await row("anthropic", A_DAILY);
    expect([await run(id), await queuedIds()]).toEqual([[], []]);
    expect(await getWatcherSnapshot(id, "tier2:llms")).toEqual([`${DOCS}old.md`]);
  });

  test("an answer that is no list is held as one block, with every id recorded", async () => {
    answer = "**Top**\n- Crane kit [1]";
    expect((await run(await row("anthropic", A_DAILY))).slice(1)).toEqual([v12, v11]);
    expect((await queue()).map((r) => [r.alert_id, r.body, r.headline])).toEqual([[expect.stringMatching(/^anthropic:digest:\d+$/), answer, null]]);
  });

  test("the queue and the send both fail: the feed items are offered again, a docs page is not, as today", async () => {
    docPages.push("new");
    const id = await row("anthropic", A_DAILY);
    answer = pick(1, 2);
    expect(await runWithBothDown(id)).toEqual([]);
    await run(id);
    expect([prompt.includes(v12), prompt.includes(v11), prompt.includes("new.md")]).toEqual([true, true, false]);
  });
});
