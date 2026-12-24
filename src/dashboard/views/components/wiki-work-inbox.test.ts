import { afterAll, beforeAll, expect, test } from "bun:test";
import type { DecisionInboxBody, InboxCard } from "../../routes/wiki-decision-inbox.ts";
import type { TriageStatusBody } from "../../routes/wiki-decision-triage-status.ts";
import { TRIAGE_CHECKED_3_CARDS } from "../../../../e2e/triage-patterns.ts";
import { handleInboxClick, inboxHtml, initInbox, loadInbox, lostAnswers, reloadInbox } from "./wiki-work-inbox.ts";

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

test.each([
  ["closed", [], "Closed O6."],
  ["still open", ["O6"], "O6 is still open on the page: close it again."],
])("a close whose reply was lost says so, and the next read says it is %s; a refusal reads as before", async (_name, left, said) => {
  const mk = (id: string) => card({ id, lane: "close", answers: [{ author: "R", choice: "A", body: "", at: "2026-11-02T10:00:00Z", questionChanged: false }] });
  const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const html = () => inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  const preview = async () => {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, preview: true, lines: ["- x"], warnings: [], baseHash: "b", rulingHash: "r", decision: "D3" }) })) as unknown as typeof fetch;
    click("preview", "plans/a.mdx#O6");
    await tick();
  };
  await load({ wiki: "w", cards: [mk("O6"), card({ id: "O1", lane: "ask" })] });
  click("row", "plans/a.mdx#O6");
  await preview();
  let read!: () => void;
  const held = new Promise<void>((r) => (read = r));
  globalThis.fetch = (async (url: string) => {
    if (url.endsWith("/close")) return { ok: false, status: 502, json: async () => { throw new SyntaxError("<html>"); } };
    if (url.includes("triage/status")) return { ok: false, status: 500, json: async () => null };
    await held;
    return { ok: true, status: 200, json: async () => ({ wiki: "w", cards: [...left.map(mk), card({ id: "O1", lane: "ask" })] }) };
  }) as unknown as typeof fetch;
  click("close", "plans/a.mdx#O6");
  await tick();
  expect(html()).toContain("The reply was lost: O6 may or may not have been closed. Reading the inbox again…");
  read();
  await tick();
  expect(html()).toContain(said);
  expect(html()).not.toContain("may or may not");
  if (!left.length) return;
  await preview();
  globalThis.fetch = (async (url: string) =>
    url.endsWith("/close") ? { ok: false, status: 503, json: async () => ({ error: "the wiki is busy" }) } : { ok: true, status: 200, json: async () => ({ wiki: "w", cards: [mk("O6")] }) }) as unknown as typeof fetch;
  click("close", "plans/a.mdx#O6");
  await tick();
  expect(html()).toContain("the wiki is busy");
  expect(html()).not.toContain("may or may not");
});

test.each([["a later read settles it", false], ["a second close replaces it", true]])("a close whose reply was lost, and no read answers: it says so and names the control; %s", async (_name, again) => {
  const c = card({ id: "O6", lane: "close", answers: [{ author: "R", choice: "A", body: "", at: "2026-11-02T10:00:00Z", questionChanged: false }] });
  const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const html = () => inboxHtml((rel) => `/wiki?relPath=${rel}`, Date.now());
  await load({ wiki: "w", cards: [c] });
  const preview = { ok: true, preview: true, lines: ["- x"], warnings: [], baseHash: "b", rulingHash: "r", decision: "D3" };
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => preview })) as unknown as typeof fetch;
  click("row", "plans/a.mdx#O6");
  click("preview", "plans/a.mdx#O6");
  await tick();
  const realTimeout = globalThis.setTimeout;
  const waits: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void) => waits.push(fn)) as never;
  try {
    globalThis.fetch = (async () => ({ ok: false, status: 502, json: async () => null })) as unknown as typeof fetch;
    click("close", "plans/a.mdx#O6");
    await tick();
    for (let n = 0; n < 5; n++) {
      expect(html()).toContain("O6 may or may not have been closed. Reading the inbox again…");
      waits.shift()!();
      await tick();
    }
    expect(waits).toEqual([]);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  expect(html()).toContain("The reply was lost and the inbox could not be read: whether O6 was closed is not known. ↻ on the Respond tab reads it again.");
  expect(html()).not.toContain("Reading the inbox again");
  if (!again) {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ wiki: "w", cards: [] }) })) as unknown as typeof fetch;
    reloadInbox();
    await tick();
    expect(html()).toContain("Closed O6.");
    expect(html()).not.toContain("could not be read");
    return;
  }
  // The second close's own words stand: the first one no longer waits for a read.
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => preview })) as unknown as typeof fetch;
  click("preview", "plans/a.mdx#O6");
  await tick();
  globalThis.fetch = (async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("/close") ? { ok: true, decision: "D3" } : { wiki: "w", cards: [] }) })) as unknown as typeof fetch;
  click("close", "plans/a.mdx#O6");
  await tick();
  expect(html()).toContain("Closed O6 (D3).");
});

test("a batch answer whose reply was lost: what each later read or answer makes of it", async () => {
  const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const o1 = card({ id: "O1", lane: "default", choices: ["A", "B"], recommendation: "A" });
  const serve = (status: number, cards: InboxCard[] = []) => {
    globalThis.fetch = (async (url: string) => ({ ok: status === 200 && !url.includes("answers"), status, json: async () => (status === 200 ? { wiki: "w", cards } : null) })) as unknown as typeof fetch;
  };
  const realTimeout = globalThis.setTimeout;
  const waits: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void) => waits.push(fn)) as never;
  try {
    const lose = async (then: () => void, body = "") => {
      await load({ wiki: "w", cards: [o1] });
      then();
      const said = lostAnswers()(o1, { choice: "A", body });
      await tick();
      return said;
    };
    const READING = { kind: "unknown", text: "The reply was lost: your answer to O1 may or may not have been saved. Reading the inbox again…" };
    // A 404 says nothing about the answer: read again.
    let said = await lose(() => serve(404));
    expect(said()).toEqual(READING as never);
    serve(200, [{ ...o1, lane: "close", viewerAnswered: true, viewerAnswer: { choice: "A", body: "" } }]);
    waits.shift()!();
    await tick();
    expect(said()).toEqual({ kind: "answered", text: "Your answer to O1 was saved." });

    said = await lose(() => serve(200, [{ ...o1, viewerAnswered: true, viewerAnswer: { choice: "A", body: "" } }]), " \n");
    expect(said().kind).toBe("answered");
    said = await lose(() => serve(200, [o1]));
    expect(said()).toEqual({ kind: "failed", text: "The inbox shows no answer from you on O1: answer again." });
    said = await lose(() => serve(200, []));
    expect(said()).toEqual({ kind: "unknown", text: "O1 has left the inbox: its page shows whether your answer was saved." });

    // Answered again on its row before any read answered.
    said = await lose(() => serve(502));
    click("row", "plans/a.mdx#O1");
    click("take", "plans/a.mdx#O1");
    expect(said()).toEqual({ kind: "unknown", text: "The reply was lost, and you have answered O1 again since." });
  } finally {
    globalThis.setTimeout = realTimeout;
  }
});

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
