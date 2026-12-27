import { afterAll, beforeAll, expect, test } from "bun:test";
import type { DecisionInboxBody, InboxCard } from "../../routes/wiki-decision-inbox.ts";
import type { TriageStatusBody } from "../../routes/wiki-decision-triage-status.ts";
import { TRIAGE_CHECKED_3_CARDS } from "../../../../e2e/triage-patterns.ts";
import { batchReplies, handleInboxClick, inboxHtml, initInbox, loadInbox, reloadInbox } from "./wiki-work-inbox.ts";

// The module's state is shared with the start-cards suites in one `bun test` process:
// drop the repaint they wired, and give a late paint of theirs no card to write into.
const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document };
beforeAll(() => {
  (globalThis as { document?: unknown }).document = { getElementById: () => null };
  initInbox(() => {});
});
afterAll(() => {
  globalThis.fetch = saved.fetch;
  (globalThis as { document?: unknown }).document = saved.document;
});

const XSS = `<img src=x onerror="alert(1)">`;
const card = (over: Partial<InboxCard>): InboxCard => ({
  relPath: "plans/a.mdx", id: "O1", title: "A", body: "Which?", question: "Which?", bodyHtml: "", structured: null, choices: [], recommendation: null, targets: [], added: null, laneSince: null, answers: [], hint: null, viewerAnswered: false, lane: "ask", questionHash: "h-O1", ...over,
});

async function load(body: DecisionInboxBody | null, status = 200): Promise<void> {
  globalThis.fetch = (async () => ({ ok: status === 200, status, json: async () => body })) as unknown as typeof fetch;
  loadInbox(`/api/wiki/decision-inbox?wiki=w${Math.random()}`);
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("every page string is escaped", async () => {
  await load({ wiki: "w", cards: [card({ id: XSS, title: XSS, body: XSS, question: XSS, lane: "pass", targets: [XSS] })] });
  const html = inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});

// A click on a row's control, as the card's handler passes it.
function click(act: string, key: string, extra: Record<string, string> = {}): boolean {
  const el = (attrs: Record<string, string>) => ({ getAttribute: (n: string) => attrs[n] ?? null });
  const target = {
    closest: (s: string) =>
      s === "#wikiWorkInbox" ? {} : s === "[data-wi-act]" ? el({ "data-wi-act": act, ...extra }) : s === "[data-wi-key]" ? el({ "data-wi-key": key }) : null,
  } as unknown as Element;
  return handleInboxClick(target, (rel) => `/wiki?relPath=${rel}`);
}
const g = globalThis as { CSS?: unknown };
g.CSS ??= { escape: (s: string) => s };

test("an open row escapes its body, answers, authors, choices and hint", async () => {
  const c = card({
    id: "O9", lane: "close", body: XSS, choices: [XSS], recommendation: XSS,
    answers: [{ author: XSS, choice: XSS, body: XSS, at: "2026-11-01T10:00:00Z", questionChanged: false }],
    hint: { decision: XSS, decisionText: XSS, namedBy: null, word: null, ownItem: null },
  });
  await load({ wiki: "w", cards: [c, card({ id: "O8", lane: "default", body: XSS, choices: [XSS], recommendation: XSS })] });
  click("row", "plans/a.mdx#O9");
  expect(inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now())).not.toContain("<img");
  click("row", "plans/a.mdx#O8");
  const html = inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  expect(html).toContain('class="wiki-wi-detail"');
  expect(html).not.toContain("<img");
});

test("a reply to one card's answer leaves another card's answer in flight", async () => {
  await load({ wiki: "w", cards: [card({ id: "O1", lane: "default", recommendation: "A", choices: ["A"] }), card({ id: "O2", lane: "default", recommendation: "A", choices: ["A"] })] });
  const replies: ((r: unknown) => void)[] = [];
  globalThis.fetch = ((url: string) =>
    url === "/api/wiki/answers" ? new Promise((res) => replies.push(res)) : new Promise(() => {})) as unknown as typeof fetch;
  click("take", "plans/a.mdx#O1");
  click("row", "plans/a.mdx#O2");
  click("take", "plans/a.mdx#O2");
  expect(replies.length).toBe(2);
  replies[0]!({ ok: true, status: 200, json: async () => ({}) });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  // O2's POST is still out: a second Take must not send again.
  click("take", "plans/a.mdx#O2");
  expect(replies.length).toBe(2);
  expect(inboxHtml(() => "", Date.now())).toMatch(/data-wi-act="take" disabled/);
});

test("a 409 already_answered from a race says so, links the page and sends nothing more", async () => {
  await load({ wiki: "w", cards: [card({ id: "O3", lane: "default", recommendation: "A", choices: ["A"] })] });
  let posts = 0;
  globalThis.fetch = ((url: string) => {
    if (url !== "/api/wiki/answers") return new Promise(() => {});
    posts++;
    return Promise.resolve({ ok: false, status: 409, json: async () => ({ code: "already_answered", answerId: "a1", version: 1 }) });
  }) as unknown as typeof fetch;
  click("row", "plans/a.mdx#O3");
  click("take", "plans/a.mdx#O3");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const html = inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  expect(html).toContain("already has your answer");
  expect(html).toMatch(/wiki-wi-msg warn[^]*?data-relpath="plans\/a.mdx"/);
  expect(posts).toBe(1);
});

// Arch review 2026-11-16 F49 fix round 1: the inbox names the wording it showed.
test("an answer sends the card's question hash; a 409 question_changed says the card was reworded", async () => {
  await load({ wiki: "w", cards: [card({ id: "O7", lane: "ask", choices: ["A", "B"], questionHash: "hash-shown" })] });
  let sent: Record<string, unknown> | null = null;
  globalThis.fetch = ((url: string, init?: { body?: string }) => {
    if (url !== "/api/wiki/answers") return new Promise(() => {});
    sent = JSON.parse(init!.body!);
    return Promise.resolve({ ok: false, status: 409, json: async () => ({ code: "question_changed", error: "question O7 was changed since this page loaded: reload the page" }) });
  }) as unknown as typeof fetch;
  click("row", "plans/a.mdx#O7");
  click("pick", "plans/a.mdx#O7", { "data-wi-choice": "A" });
  click("answer", "plans/a.mdx#O7");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(sent!.questionHash).toBe("hash-shown");
  const html = inboxHtml(() => "", Date.now());
  expect(html).toMatch(/wiki-wi-msg warn[^>]*>[^<]*O7 was reworded after the inbox loaded/);
  expect(html).not.toContain("reload the page");
  // The pick was made against the old wording: it is dropped.
  expect(html).not.toContain('aria-pressed="true"');
});

const WAITS = "The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done.";
test.each([
  ["", {}],
  [` ${WAITS}`, { commitReason: "git-operation", commitDetail: "unmerged paths (log.md)", uncommitted: true }],
])("a preview's warnings show above its lines, escaped, and a close's line sits in the «close?» lane%s", async (note, commit) => {
  const mk = (id: string) => card({ id, lane: "close", answers: [{ author: "R", choice: "A", body: "", at: "2026-11-02T10:00:00Z", questionChanged: false }] });
  await load({ wiki: "w", cards: [mk("O6"), card({ id: "O1", lane: "ask" })] });
  const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, preview: true, lines: ["- x"], warnings: [`${XSS} answered B.`], baseHash: "b", rulingHash: "r", decision: "D3" }) })) as unknown as typeof fetch;
  click("row", "plans/a.mdx#O6");
  click("preview", "plans/a.mdx#O6");
  await tick();
  const html = inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  expect(html).toMatch(/<div class="wiki-wi-ev warn"><b>&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; answered B\.<\/b><\/div><pre class="wiki-wi-pre"/);
  expect(html).not.toContain(XSS);
  globalThis.fetch = (async (url: string) =>
    url.endsWith("/close") ? { ok: true, status: 200, json: async () => ({ ok: true, decision: "D3", ...commit }) } : { ok: true, status: 200, json: async () => ({ wiki: "w", cards: [card({ id: "O1", lane: "ask" })] }) }) as unknown as typeof fetch;
  click("close", "plans/a.mdx#O6");
  await tick();
  const after = inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  const closeLane = /<details class="wiki-wi-lane" data-wi-lane="close"[\s\S]*?<\/details>/.exec(after)![0];
  expect(closeLane.replaceAll("&#39;", "'")).toContain(`Closed O6 (D3).${note}<`);
});

/** `run` with every wait between two reads held: `waits` has them, oldest first. */
async function heldWaits(run: (waits: (() => void)[]) => Promise<void>): Promise<void> {
  const real = globalThis.setTimeout;
  const waits: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void) => waits.push(fn)) as never;
  try {
    await run(waits);
  } finally {
    globalThis.setTimeout = real;
  }
}
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** The reader types `value` in the note field of `key`: this file has no DOM, so the listener gets a stand-in. */
function typeNote(key: string, value: string): void {
  const g = globalThis as unknown as { document?: unknown };
  let input!: (e: unknown) => void;
  g.document = { addEventListener: (type: string, fn: typeof input) => void (type === "input" && (input = fn)), querySelector: () => null, querySelectorAll: () => [] };
  try {
    initInbox(() => {});
    input({ target: { value, getAttribute: () => key } });
  } finally {
    delete g.document;
  }
}
const shown = () => inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
const closeCard = (id: string) => card({ id, lane: "close", answers: [{ author: "R", choice: "A", body: "", at: "2026-11-02T10:00:00Z", questionChanged: false }] });
/** What the inbox and the close answer from here on; `null` data is a reply that is not JSON. */
function serve(o: { inbox?: [number, InboxCard[]]; close?: [number, unknown] }): void {
  const reply = (status: number, data: unknown) => ({ ok: status === 200, status, json: async () => data });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (url.endsWith("/close")) return init?.body?.includes('"preview":true') ? reply(200, { ok: true, preview: true, lines: ["- x"], warnings: [], baseHash: "b", rulingHash: "r", decision: "D3" }) : reply(...o.close!);
    if (url.includes("triage/status")) return reply(500, null);
    if (url.includes("/api/wiki/answers")) return reply(502, null);
    return reply(o.inbox![0], o.inbox![0] === 200 ? { wiki: "w", cards: o.inbox![1] } : null);
  }) as unknown as typeof fetch;
}
async function close(key: string): Promise<void> {
  click("preview", key);
  await ticks();
  click("close", key);
  await ticks();
}

test("a second close: its refusal shows with what is still unknown, and its yes is the last word", () =>
  heldWaits(async (waits) => {
    const key = "plans/a.mdx#O6";
    await load({ wiki: "w", cards: [closeCard("O6")] });
    click("row", key);
    serve({ inbox: [502, []], close: [502, null] });
    await close(key);
    expect(shown()).toContain("The reply was lost: O6 may or may not have been closed. Reading the inbox again…");
    serve({ inbox: [502, []], close: [503, { error: "the wiki is busy" }] });
    await close(key);
    expect(shown()).toContain("Couldn’t close: the wiki is busy. The reply to an earlier try was lost: O6 may or may not have been closed.");
    serve({ inbox: [200, [closeCard("O6")]], close: [200, { ok: true, decision: "D3" }] });
    for (let n = 0; n < 2; n++) {
      waits.at(-1)!();
      await ticks();
    }
    expect(shown()).toContain("Couldn’t close: the wiki is busy. O6 is still open on the page: close it again.");
    serve({ inbox: [200, []], close: [200, { ok: true, decision: "D3" }] });
    await close(key);
    expect(shown()).toContain("Closed O6 (D3).");
    expect(shown()).not.toContain("has left the inbox");
  }));

test("two closes whose replies were lost each have their own words; «Still open» ends one", () =>
  heldWaits(async (waits) => {
    const both = [closeCard("O6"), closeCard("O7")];
    await load({ wiki: "w", cards: both });
    serve({ inbox: [200, both], close: [502, null] });
    for (const id of ["O6", "O7"]) {
      click("row", `plans/a.mdx#${id}`);
      await close(`plans/a.mdx#${id}`);
    }
    waits.at(-1)!();
    await ticks();
    for (const id of ["O6", "O7"]) expect(shown()).toContain(`${id} is still open on the page: close it again.`);
    click("row", "plans/a.mdx#O7");
    click("keep", "plans/a.mdx#O7");
    expect(shown()).toContain("O6 is still open on the page");
    expect(shown()).not.toContain("O7 is still open on the page");
  }));

test("a card that has left the inbox: its words, its link and the text typed on it stay above the lanes", () =>
  heldWaits(async () => {
    const o1 = card({ id: "O1", lane: "default", choices: ["A", "B"], recommendation: "A" });
    await load({ wiki: "w", cards: [o1] });
    click("row", "plans/a.mdx#O1");
    serve({ inbox: [200, []] });
    typeNote("plans/a.mdx#O1", "Typed since.");
    click("take", "plans/a.mdx#O1");
    await ticks();
    expect(shown()).toContain("This text may not have been saved. Copy it to keep it:</b><div class=\"wiki-wi-quote\">Typed since.</div>");
    expect(shown()).toMatch(/O1 has left the inbox: its page shows whether your answer was saved\. <a class="wiki-wm-link" href="[^"]*" data-relpath="plans\/a\.mdx">/);
    // Back on the page and in the inbox: read as any other.
    serve({ inbox: [200, [{ ...o1, lane: "close", viewerAnswered: true, viewerAnswer: { choice: "A", body: "" } }]] });
    reloadInbox();
    await ticks();
    expect(shown()).toContain("O1 holds a different answer from you (A, with another text)");
    expect(shown()).toContain("This text has not been saved. Copy it to keep it:");
    expect(shown()).not.toContain("has left the inbox");
  }));

test("no answer on a card that others closed for: the row has no form, so its words send the reader to the page", () =>
  heldWaits(async (waits) => {
    const o1 = card({ id: "O1", lane: "default", choices: ["A", "B"], recommendation: "A" });
    await load({ wiki: "w", cards: [o1] });
    click("row", "plans/a.mdx#O1");
    serve({ inbox: [200, [{ ...o1, lane: "close" }]] });
    click("take", "plans/a.mdx#O1");
    await ticks();
    waits.at(-1)!();
    await ticks();
    expect(shown()).toMatch(/The inbox shows no answer from you on O1: answer it on the page\. <a class="wiki-wm-link"/);
  }));

test("Respond's batch: the box's words are the row's, at each read", () =>
  heldWaits(async (waits) => {
    const o1 = card({ id: "O1", lane: "default", choices: ["A", "B"], recommendation: "A" });
    await load({ wiki: "w", cards: [o1] });
    const replies = batchReplies();
    serve({ inbox: [404, []] });
    expect(replies([{ card: o1, kind: "answered", text: "" }])).toBeNull();
    const said = replies([{ card: o1, kind: "unknown", text: "" }])!;
    await ticks();
    const READING = "The reply was lost: your answer to O1 may or may not have been saved. Reading the inbox again…";
    expect(said()).toEqual({ kind: "unknown", text: READING });
    // The list stays through a 404 while the write is open.
    // Once: on its row, not above the lanes too.
    expect(shown().split(READING)).toHaveLength(2);
    expect(shown()).toContain('data-wi-key="plans/a.mdx#O1"');
    serve({ inbox: [200, [o1]] });
    waits.at(-1)!();
    await ticks();
    expect(said().text).toBe(READING);
    waits.at(-1)!();
    await ticks();
    expect(said()).toMatchObject({ kind: "failed", text: "The inbox shows no answer from you on O1: answer again." });
    expect(shown()).toContain("The inbox shows no answer from you on O1: answer again.");
  }));

const STRUCTURED = {
  context: "Today every lane prints.",
  rows: [
    { letter: "A", label: "lanes", why: "the four lanes <code>stay</code>." },
    { letter: "B", label: "one list", why: "every card." },
  ],
  recommendation: { letter: "A", why: "It fixes both faults.", qualified: false },
};

test("clicking a structured row picks it, and Answer sends that choice", async () => {
  await load({ wiki: "w", cards: [card({ id: "O1", lane: "ask", choices: ["A", "B"], structured: STRUCTURED })] });
  click("row", "plans/a.mdx#O1");
  click("pick", "plans/a.mdx#O1", { "data-wi-choice": "B" });
  const html = inboxHtml(() => "", Date.now());
  expect(html).toContain('<div class="wiki-wi-choice on" data-wi-row="B"><button class="wiki-wi-letter" data-wi-act="pick" data-wi-choice="B" aria-pressed="true"');
  expect(html).toMatch(/data-wi-act="answer">Answer/);
  let sent: unknown = null;
  globalThis.fetch = ((url: string, init?: { body?: string }) => {
    if (url === "/api/wiki/answers") sent = JSON.parse(init!.body!);
    return new Promise(() => {});
  }) as unknown as typeof fetch;
  click("answer", "plans/a.mdx#O1");
  expect((sent as { choice: string } | null)?.choice).toBe("B");
});

test("a structured row's pick button is disabled while the answer sends, and its letter is escaped", async () => {
  const q = { ...STRUCTURED, rows: [{ letter: XSS, label: "x", why: "y" }, STRUCTURED.rows[1]!], recommendation: null };
  await load({ wiki: "w", cards: [card({ id: "O1", lane: "ask", choices: [XSS, "B"], structured: q })] });
  click("row", "plans/a.mdx#O1");
  let html = inboxHtml(() => "", Date.now());
  expect(html).not.toContain("<img");
  expect(html).toContain('data-wi-row="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"');
  expect(html).toContain('data-wi-choice="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"');
  click("pick", "plans/a.mdx#O1", { "data-wi-choice": "B" });
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  click("answer", "plans/a.mdx#O1");
  html = inboxHtml(() => "", Date.now());
  expect(html).toMatch(/data-wi-choice="B" aria-pressed="true" aria-describedby="[^"]+" disabled>B<\/button>/);
});

const statusBody = (over: Partial<TriageStatusBody> = {}): TriageStatusBody => ({
  wiki: "w",
  lastRun: { at: Date.UTC(2026, 10, 7, 5, 12), outcome: "ok", reason: null, cards: 7, model: "none", codeFacts: 1 },
  nights: [{ night: "2026-11-07", outcome: "ok", reason: null, cards: 7, codeFacts: 1, answered: 2, reposNotFound: [XSS] }],
  reposNotFound: [{ repo: XSS, reason: "no such folder" }],
  nextDueAt: Date.UTC(2026, 10, 8, 4),
  broken: 0,
  pass: { on: true, why: null, modelOff: true },
  ...over,
});

async function loadWithStatus(status: TriageStatusBody | null, code = 200): Promise<void> {
  globalThis.fetch = (async (url: string) =>
    url.includes("/api/wiki/decision-triage/status")
      ? { ok: code === 200, status: code, json: async () => status }
      : { ok: true, status: 200, json: async () => ({ wiki: "w", cards: [card({ id: "O1" })] }) }) as unknown as typeof fetch;
  loadInbox(`/api/wiki/decision-inbox?wiki=w${Math.random()}`);
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("Details opens the per-night table, escaped; Hide folds it", async () => {
  await loadWithStatus(statusBody());
  click("tri-details", "");
  const html = inboxHtml(() => "", Date.UTC(2026, 10, 7, 9));
  expect(html).toContain('data-wi-act="tri-details" aria-expanded="true">Hide</button>');
  expect(html).toMatch(/<tr><td>07\.11<\/td><td>ok<\/td><td>7<\/td><td>1<\/td><td>2<\/td><td>&lt;img/);
  expect(html).not.toContain("<img");
  click("tri-details", "");
  expect(inboxHtml(() => "", Date.now())).not.toContain("wiki-wi-tri-stats");
});

test("a run line's cards that is not a number never reaches the markup raw", async () => {
  await loadWithStatus(statusBody({ lastRun: { at: Date.now(), outcome: "ok", reason: null, cards: XSS as unknown as number, model: "none", codeFacts: 1 } }));
  expect(inboxHtml(() => "", Date.now())).not.toContain("<img");
});

test("the last run's reason is the outcome word's tooltip, and each night's is its Details outcome cell's, escaped", async () => {
  const reason = "the model call is off (D19), 6 card(s) with no facts <b>";
  await loadWithStatus(statusBody({
    lastRun: { at: Date.now(), outcome: "partial", reason, cards: 6, model: "none", codeFacts: 0 },
    nights: [{ night: "2026-11-07", outcome: "partial", reason, cards: 6, codeFacts: 0, answered: 0, reposNotFound: [] }],
  }));
  const escaped = "the model call is off (D19), 6 card(s) with no facts &lt;b&gt;";
  expect(inboxHtml(() => "", Date.now())).toContain(`<span title="${escaped}">partial</span>`);
  click("tri-details", "");
  const html = inboxHtml(() => "", Date.now());
  expect(html).toContain(`<td title="${escaped}">partial</td>`);
  expect(html).not.toContain("facts <b>");
  click("tri-details", "");
});

const runBtn = (html: string) => /<button[^>]*data-wi-act="tri-run"[^>]*>[^<]*<\/button>/.exec(html)?.[0] ?? "";

test("Run now sits on the line; off or model on, it is aria-disabled with why, and a click sends nothing", async () => {
  await loadWithStatus(statusBody());
  expect(runBtn(inboxHtml(() => "", Date.now()))).toMatch(/^<button class="wiki-wi-btn small" data-wi-act="tri-run" title="[^"]+">Run now<\/button>$/);
  for (const [pass, why] of [
    [{ on: false, why: "SCHEDULER_ENABLED is off", modelOff: true }, "The pass is off: SCHEDULER_ENABLED is off"],
    [{ on: true, why: null, modelOff: false }, "The model call is on: Run now never calls the model"],
  ] as const) {
    await loadWithStatus(statusBody({ pass }));
    const btn = runBtn(inboxHtml(() => "", Date.now()));
    expect(btn).toContain(`title="${why}"`);
    expect(btn).toContain('aria-disabled="true"');
    const sent: string[] = [];
    const before = globalThis.fetch;
    globalThis.fetch = (async (url: string) => (sent.push(url), { ok: true, status: 200, json: async () => ({}) })) as unknown as typeof fetch;
    expect(click("tri-run", "")).toBe(true);
    globalThis.fetch = before;
    expect(sent).toEqual([]);
  }
});

test("a click: busy while the POST is out, then the status is fetched again; a refusal shows its text inline", async () => {
  await loadWithStatus(statusBody());
  const sent: { url: string; method?: string }[] = [];
  let answer!: (r: unknown) => void;
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method });
    if (url.includes("/run")) return new Promise((r) => (answer = r));
    return Promise.resolve({ ok: true, status: 200, json: async () => statusBody({ lastRun: { at: Date.now(), outcome: "ok", reason: null, cards: 9, model: "none", codeFacts: 0 } }) });
  }) as unknown as typeof fetch;
  click("tri-run", "");
  expect(sent).toEqual([{ url: "/api/wiki/decision-triage/run?wiki=w", method: "POST" }]);
  const busy = runBtn(inboxHtml(() => "", Date.now()));
  expect(busy).toContain('aria-busy="true"');
  expect(busy).toContain("Running…");
  click("tri-run", "");
  expect(sent).toHaveLength(1);
  answer({ ok: true, status: 200, json: async () => ({ wiki: "w", outcome: "ok", cards: 9 }) });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(sent.map((s) => s.url)[1]).toContain("/api/wiki/decision-triage/status?wiki=w");
  const html = inboxHtml(() => "", Date.now());
  expect(runBtn(html)).toContain(">Run now<");
  expect(html).toContain("9 cards");
  expect(html).not.toContain("data-wi-run-msg");

  globalThis.fetch = (async (url: string) =>
    url.includes("/run") ? { ok: false, status: 409, json: async () => ({ error: "a triage pass is running: try again when it ends" }) } : { ok: true, status: 200, json: async () => statusBody() }) as unknown as typeof fetch;
  click("tri-run", "");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(inboxHtml(() => "", Date.now())).toContain('<div class="wiki-wi-msg warn" role="status" data-wi-run-msg>Couldn’t run the pass: a triage pass is running: try again when it ends.</div>');
});
