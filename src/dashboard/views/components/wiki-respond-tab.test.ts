import { describe, expect, test } from "bun:test";
import { buildRespondQueue, type QueueInput, type RespondCard } from "../../../wiki/work-map/respond-queue.ts";
import { escHtml } from "./escape.ts";
import { respondTabHtml, type BatchView, type RespondTabInput } from "./wiki-respond-tab.ts";

const NOW = Date.UTC(2026, 11, 10, 12);
const card = (id: string, over: Partial<RespondCard> = {}): RespondCard => ({ relPath: "plans/a.mdx", id, title: "Plan A", question: `Q ${id}?`, lane: "default", recommendation: "B", viewerAnswered: false, added: null, laneSince: null, ...over });

function html(q: Partial<QueueInput>, view: { open?: Set<string>; batch?: BatchView } = {}, extra: Partial<RespondTabInput> = {}, readonly = false): string {
  const queue = buildRespondQueue({ needs: [], efforts: [], done: new Set(), checks: [], cards: [], status: [], now: NOW, today: "2026-12-10", ...q });
  return respondTabHtml(
    {
      queue,
      needTitleHtml: (i) => `<i>need ${i}</i>`,
      needActionHtml: () => "",
      needNotes: () => [],
      hrefFor: (r) => `/wiki?relPath=${r}`,
      pageTitle: (r) => `title of ${r}`,
      proseHtml: escHtml,
      missing: { inbox: null, checks: null, status: null },
      view: { open: view.open ?? new Set(), batch: view.batch ?? { phase: "idle" } },
      ...extra,
    },
    readonly,
  );
}

describe("respondTabHtml", () => {
  test("an empty queue says so, and due being unscored is said once in the intro", () => {
    const h = html({});
    expect(h).toContain("Nothing waits on you.");
    expect(h).toContain("Due dates show but are not scored yet.");
  });

  test("what the queue could not read is said above the groups", () => {
    const h = html({}, {}, { missing: { inbox: "reading", checks: "reading", status: "failed" } });
    expect(h).toContain("The decision cards have not loaded");
    expect(h).toContain("GitHub has not answered yet");
    expect(h).toContain("Couldn’t read the plans’ status");
  });

  test("an overtaken item shows its fact and a Done keyed on the item; the bands follow", () => {
    const h = html({
      needs: [{ kind: "decision", title: "merge #4", pages: ["plans/a.mdx"] }, { kind: "verify", title: "other", pages: [] }],
      checks: [{ kind: "decision", title: "merge #4", pr: 4, state: "MERGED", mergedAt: "2026-12-09T08:00:00Z", asksForIt: true, repo: "o/r" }],
    });
    expect(h).toContain('data-rs-group="overtaken"');
    expect(h).toContain("GitHub: #4 merged 09.12");
    expect(h).toContain('data-rs-done="decision|merge #4"');
    expect(h.indexOf('data-rs-group="overtaken"')).toBeLessThan(h.indexOf('data-rs-group="later"'));
    expect(h).toContain("<i>need 0</i>");
  });

  test("a Needs you row prints what it asks and what GitHub says; a card row prints neither", () => {
    const h = html(
      { needs: [{ kind: "decision", title: "pick", pages: [] }, { kind: "resume", title: "bare", pages: [] }], cards: [card("O1", { lane: "ask" })] },
      {},
      { needActionHtml: (i) => (i === 0 ? '<a href="/x">Pick</a> the rest' : ""), needNotes: (i) => (i === 0 ? [{ tone: "info", text: "GitHub: #9 merged 7.12 <b>" }, { tone: "warn", text: "GitHub: #8 closed without merge" }] : []) },
    );
    const row = (key: string) => new RegExp(`<li class="wiki-rs-row" data-rs-item="${key}">[\\s\\S]*?</li>`).exec(h)![0];
    // The action is the caller's HTML; a note is text, escaped here. Both sit under the kind and page line.
    expect(row("need:decision\\|pick")).toMatch(
      /<div class="wiki-rs-sub">.*?<\/div><div class="wiki-rs-action"><a href="\/x">Pick<\/a> the rest<\/div><div class="wiki-rs-ghnote info">GitHub: #9 merged 7\.12 &lt;b&gt;<\/div><div class="wiki-rs-ghnote warn">GitHub: #8 closed without merge<\/div><\/div><button type="button" class="wiki-rs-done" data-rs-done="decision\|pick"[^>]*>Done<\/button><\/li>$/,
    );
    expect(row("need:resume\\|bare")).not.toMatch(/wiki-rs-action|wiki-rs-ghnote/);
    expect(row("card:plans/a.mdx#O1")).not.toMatch(/wiki-rs-action|wiki-rs-ghnote/);
  });

  test("an overtaken row prints its action, and its merge once: as the fact, not as a note too", () => {
    const h = html(
      {
        needs: [{ kind: "decision", title: "merge #4", pages: [] }],
        checks: [{ kind: "decision", title: "merge #4", pr: 4, state: "MERGED", mergedAt: "2026-12-09T08:00:00Z", asksForIt: true, repo: "o/r" }],
      },
      {},
      { needActionHtml: () => "Merge #4.", needNotes: () => [{ tone: "done", text: "GitHub: #4 merged 9.12, this step is done" }] },
    );
    expect(h).toContain('<div class="wiki-rs-action">Merge #4.</div><div class="wiki-rs-fact">GitHub: #4 merged 09.12</div>');
    expect(h).not.toContain("wiki-rs-ghnote");
  });

  test("every Needs you row has a Done keyed on the item, in a band too; a card row has none", () => {
    const h = html({ needs: [{ kind: "verify", title: "a <b>", pages: [] }, { kind: "followup", title: "b", pages: [] }], cards: [card("O1", { lane: "ask" }), card("O2")] });
    expect(h.match(/data-rs-done="[^"]*"/g)).toEqual(['data-rs-done="verify|a &lt;b&gt;"', 'data-rs-done="followup|b"']);
    expect(h).not.toContain('data-rs-group="overtaken"');
  });

  test("the sweep's lines follow GitHub's on a band row and the merge fact on an overtaken one, each with the sweep's time", () => {
    const status = [{ relPath: "plans/a.mdx", title: "Plan <A>", verdicts: [{ id: "close-plan", reason: "TEST-1 «Ferdig» in Jira, and the plan is in-flight <b>" }], prs: [{ id: "o/r#4", state: "MERGED", mergedDay: "2026-12-09", inProd: true, release: "26.327.1", releaseDay: "2026-11-24" }] }];
    const merged = (asksForIt: boolean) => ({ kind: "blocked", title: "wait for #4", pr: 4, state: "MERGED", mergedAt: "2026-12-09T08:00:00Z", asksForIt, repo: "o/r" });
    const needs = [{ kind: "blocked", title: "wait for #4", pages: ["plans/a.mdx"] }];
    const row = (h: string) => /<li class="wiki-rs-row" data-rs-item="need:blocked\|wait for #4">[\s\S]*?<\/li>/.exec(h)![0];
    const T = 'title="From the status sweep of 2026-12-18 04:08: Status has the row, Sync its age"';
    const lines = `<div class="wiki-rs-swept done" ${T}>In prod: #4 since 24.11 (release 26.327.1)</div><div class="wiki-rs-swept info" ${T}>Close the plan? TEST-1 «Ferdig» in Jira, and the plan is in-flight &lt;b&gt;</div>`;
    const band = row(html({ needs, checks: [merged(false)], status }, {}, { sweptAt: "2026-12-18 04:08", needNotes: () => [{ tone: "info", text: "GitHub: #4 merged 09.12" }] }));
    expect(band).toContain(`<div class="wiki-rs-ghnote info">GitHub: #4 merged 09.12</div>${lines}</div><button`);
    const over = row(html({ needs, checks: [merged(true)], status }, {}, { sweptAt: "2026-12-18 04:08" }));
    expect(over).toContain(`<div class="wiki-rs-fact">GitHub: #4 merged 09.12</div>${lines}</div><button`);
    // an open score breakdown comes after the sweep's lines, never between GitHub's and them
    const opened = row(html({ needs, checks: [merged(false)], status }, { open: new Set(["need:blocked|wait for #4"]) }, { sweptAt: "2026-12-18 04:08" }));
    expect(opened).toContain(`${lines}<div class="wiki-rs-breakdown">`);
    // no sweep time in hand: the line still says where it is from
    expect(row(html({ needs, checks: [merged(false)], status }))).toContain('title="From the status sweep: Status has the row, Sync its age"');
    // nothing from the sweep: no line
    expect(row(html({ needs, checks: [merged(false)] }))).not.toContain("wiki-rs-swept");
  });

  test("a waits page marker reads as the page's title in the score's parts, as Overview's prose renders it", () => {
    const prose = (t: string) => t.replace(/⟦([^⟧]+)⟧/g, (_m, r: string) => `<a href="/wiki?relPath=${r}">title of ${r}</a>`);
    const h = html(
      { needs: [{ kind: "followup", title: "t", pages: [], waits: "fag on ⟦plans/x.mdx⟧" }] },
      { open: new Set(["need:followup|t"]) },
      { proseHtml: prose } as Partial<RespondTabInput>,
    );
    expect(h).toContain('waits: fag on <a href="/wiki?relPath=plans/x.mdx">title of plans/x.mdx</a>&nbsp;<span class="wiki-rs-pts">+15</span>');
    expect(h).not.toContain("⟦");
  });

  test("a score opens its parts on demand", () => {
    const q = { cards: [card("O1", { lane: "ask" })] };
    const closed = html(q);
    expect(closed).toContain('data-rs-score="card:plans/a.mdx#O1" aria-expanded="false"');
    expect(closed).not.toContain("wiki-rs-breakdown");
    const open = html(q, { open: new Set(["card:plans/a.mdx#O1"]) });
    expect(open).toContain('<div class="wiki-rs-breakdown"><b>Score 10</b> = <span class="wiki-rs-part">one click: the card recommends B&nbsp;<span class="wiki-rs-pts">+10</span></span></div>');
  });

  test("Take the default: the button, then a confirm that lists each card and says there is no bulk undo", () => {
    const q = { cards: [card("O1"), card("O2"), card("O3", { recommendation: null })] };
    const idle = html(q);
    expect(idle).toContain('data-rs-batch="open">Take the default…</button>');
    expect(html(q, {}, {}, true)).toContain('data-rs-batch="open" disabled>');
    const confirm = html(q, { batch: { phase: "confirm", cards: [{ relPath: "plans/a.mdx", id: "O1", recommendation: "B", question: "Q <O1>?" }] } });
    expect(confirm).toContain("<b>O1</b> Q &lt;O1&gt;? → <b>B</b>");
    expect(confirm).toContain("There is no bulk undo.");
    expect(confirm).toContain('data-rs-batch="send">Answer 1 with the recommendation</button>');
    expect(confirm).not.toContain('data-rs-batch="open"');
  });

  // Fix round 1 batch 3 (I): the moved fact shows on its card in the confirm list, escaped.
  test("the confirm list shows on a card that its page's facts moved, with the fact", () => {
    const moved = "Facts moved on <Plan A>: example/app#9 merged 2026-12-08, after status_date 2026-11-30";
    const confirm = html({}, { batch: { phase: "confirm", cards: [{ relPath: "plans/a.mdx", id: "O1", recommendation: "B", question: "Q?", moved }, { relPath: "plans/a.mdx", id: "O2", recommendation: "A", question: "R?" }] } });
    expect(confirm).toContain(`<li><b>O1</b> Q? → <b>B</b><div class="wiki-rs-moved">${escHtml(moved)}</div></li>`);
    expect(confirm).toContain("<li><b>O2</b> R? → <b>A</b></li>");
  });

  test("the confirm step says how many cards an unsent note leaves out, and which", () => {
    const c = (id: string) => ({ relPath: "plans/a.mdx", id, recommendation: "A", question: `Q ${id} <b>?` });
    const some = html({}, { batch: { phase: "confirm", cards: [c("O1")], held: [c("O2"), c("O3")] } });
    expect(some).toContain("2 cards are left out: each has a note you have not sent.");
    expect(some).toContain("<li><b>O2</b> Q O2 &lt;b&gt;?</li><li><b>O3</b> Q O3 &lt;b&gt;?</li>");
    expect(some).toContain('aria-describedby="wikiRsBatchIntro wikiRsBatchList wikiRsBatchHeld wikiRsBatchWarn"');
    expect(some).toContain('data-rs-batch="send">Answer 1 with the recommendation</button>');
    const all = html({}, { batch: { phase: "confirm", cards: [], held: [c("O2")] } });
    expect(all).toContain("1 card is left out: it has a note you have not sent.");
    expect(all).toContain('aria-describedby="wikiRsBatchHeld"');
    expect(all).not.toContain('data-rs-batch="send"');
    expect(all).toContain('data-rs-batch="cancel"');
  });

  // Fix round 1 batch 3 (F): the confirm step is a focus target that announces its list and warning.
  test("the confirm step is focusable and described by its list and warning", () => {
    const confirm = html({}, { batch: { phase: "confirm", cards: [{ relPath: "plans/a.mdx", id: "O1", recommendation: "B", question: "Q?" }] } });
    expect(confirm).toContain('<div class="wiki-rs-batch" id="wikiRsBatchConfirm" tabindex="-1" role="group" aria-label="Take the default" aria-describedby="wikiRsBatchIntro wikiRsBatchList wikiRsBatchWarn">');
    expect(confirm).toContain('<p id="wikiRsBatchIntro">');
    expect(confirm).toContain('<ul class="wiki-rs-batchlist" id="wikiRsBatchList">');
    expect(confirm).toContain('<p class="wiki-rs-warn" id="wikiRsBatchWarn">');
  });

  test("a partial run says which cards were answered and which were not", () => {
    const c = (id: string) => ({ relPath: "plans/a.mdx", id, recommendation: "B" });
    const results = [
      { card: c("O1"), kind: "answered" as const, text: "O1: answered B" },
      { card: c("O2"), kind: "failed" as const, text: "O2: not answered, boom" },
      { card: c("O3"), kind: "not-sent" as const, text: "O3: not sent" },
    ];
    const done = html({ cards: [] }, { batch: { phase: "done", results } });
    expect(done).toContain("<b>1 answered, 1 not answered, 1 not sent.</b>");
    expect(done).toContain('<li class="ok">O1: answered B</li><li class="warn">O2: not answered, boom</li><li class="warn">O3: not sent</li>');
    expect(done).toContain('data-rs-batch="close"');
    const timedOut = html({ cards: [] }, { batch: { phase: "done", results: [results[0]!, { card: c("O2"), kind: "unknown" as const, text: "O2: no answer" }, results[2]!] } });
    expect(timedOut).toContain("<b>1 answered, 0 not answered, 1 unknown (may have been saved), 1 not sent.</b>");
    const sending = html({ cards: [card("O1")] }, { batch: { phase: "sending", cards: [{ ...c("O1"), question: "q" }, { ...c("O2"), question: "q" }], results: results.slice(0, 1) } });
    expect(sending).toContain("Answering 2 of 2…");
    expect(sending).toContain('data-rs-batch="open" disabled>');
  });
  test("a failed inbox load is said with its reason, and the queue never reads as empty while a source is out", () => {
    const failed = html({ cards: null }, {}, { missing: { inbox: { failed: "HTTP 500", stale: false }, checks: null, status: null } });
    expect(failed).toContain("The decision cards couldn’t load: HTTP 500. They are left out; ↻ reads them again.");
    expect(failed).not.toContain("have not loaded");
    expect(failed).not.toContain("Nothing waits on you.");
    expect(failed).toContain("Nothing else waits on you, but the decision cards are not counted.");
    // Still reading: not «Nothing waits on you» either.
    const reading = html({ cards: null }, {}, { missing: { inbox: "reading", checks: null, status: null } });
    expect(reading).not.toContain("Nothing waits on you.");
  });

  test("a failed reload over cards already shown says the cards are from the last good read", () => {
    const h = html({ cards: [card("O1")] }, {}, { missing: { inbox: { failed: "HTTP 500", stale: true }, checks: null, status: null } });
    expect(h).toContain("Reading the decision cards again failed (HTTP 500): the cards below are from the last good read.");
    expect(h).toContain('data-rs-item="card:plans/a.mdx#O1"');
  });

  test("a failed GitHub check says so and what it means for the rows, never «not answered yet»", () => {
    const h = html({ checks: null }, {}, { missing: { inbox: null, checks: "failed", status: null } });
    expect(h).toContain("The GitHub check failed: no item is grouped as overtaken and no row shows GitHub’s merges. ↻ asks again.");
    expect(h).not.toContain("GitHub has not answered yet");
    const stale = html({}, {}, { missing: { inbox: null, checks: "stale", status: null } });
    expect(stale).toContain("Asking GitHub again failed: its merges are from the last good answer.");
  });

  // Fix round 2 batch 2 (1): a part's points are glued to its reason's last word, and parts are visibly apart.
  test("a score part's points cannot wrap away from its reason, and the parts are separated", () => {
    const h = html({ needs: [{ kind: "followup", title: "t", pages: [], waits: "fag" }], efforts: [] }, { open: new Set(["need:followup|t"]) });
    const parts = h.match(/<span class="wiki-rs-part">.*?<span class="wiki-rs-pts">\+\d+<\/span><\/span>/g) ?? [];
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) expect(p).toMatch(/[^ ]&nbsp;<span class="wiki-rs-pts">/);
    const two = html({ cards: [card("O1", { lane: "ask", added: "2026-11-10" })] }, { open: new Set(["card:plans/a.mdx#O1"]) });
    expect(two).toMatch(/<span class="wiki-rs-pts">\+\d+<\/span><\/span><span class="wiki-wm-sep">&nbsp;· <\/span><span class="wiki-rs-part">/);
  });

  // Fix round 2 batch 2 (2): a stale inbox names «the cards below» only over a shown card, and never claims an empty queue.
  test("a failed reload over a last good read with no open card says so, and an empty queue is qualified", () => {
    const stale = { inbox: { failed: "HTTP 500", stale: true }, checks: null, status: null } as const;
    const empty = html({ cards: [] }, {}, { missing: stale });
    expect(empty).not.toContain("the cards below");
    expect(empty).toContain("Reading the decision cards again failed (HTTP 500): the last good read had no card waiting on you.");
    expect(empty).not.toContain("Nothing waits on you.");
    expect(empty).toContain("Nothing waits on you as of the last good read of the decision cards.");
    // A Needs you item shown, no card: still no «cards below».
    const needOnly = html({ cards: [], needs: [{ kind: "resume", title: "r", pages: [] }] }, {}, { missing: stale });
    expect(needOnly).not.toContain("the cards below");
    expect(needOnly).toContain("the last good read had no card waiting on you.");
    // A card shown: the note names it.
    expect(html({ cards: [card("O1")] }, {}, { missing: stale })).toContain("the cards below are from the last good read.");
  });

  // Fix round 2 batch 2 (3): one card reads in the singular.
  test("the confirm step's intro reads in the singular for one card", () => {
    const one = { relPath: "plans/a.mdx", id: "O1", recommendation: "B", question: "Q?" };
    const h1 = html({}, { batch: { phase: "confirm", cards: [one] } });
    expect(h1).toContain('<p id="wikiRsBatchIntro">This card gets its recommended choice as your answer:</p>');
    expect(h1).not.toContain("These 1");
    const h2 = html({}, { batch: { phase: "confirm", cards: [one, { ...one, id: "O2" }] } });
    expect(h2).toContain('<p id="wikiRsBatchIntro">These 2 cards get their recommended choice, one at a time, as your answer:</p>');
  });
});
