import { test, expect } from "bun:test";
import { renderModelsPage } from "./models-page.ts";
import { VERTEX_NOTE_TEXT } from "../models-overview.ts";

/**
 * `/models` renders its client half as JavaScript inside a TypeScript TEMPLATE
 * LITERAL, which `tsc` does not parse — so a quoting mistake in that string is
 * invisible to the typecheck AND to every unit test that only greps the output.
 *
 * That is not hypothetical. A note added on this page read
 * `'… a bot\\'s wikiDir'`: inside a template literal `\\'` is an escape FOR the
 * apostrophe, so the emitted JS was `'… a bot's wikiDir'` — an unterminated
 * string that took the WHOLE fourth script block with it. Every renderer in it
 * (Machine card, roles, wiki synthesis, pipeline rows, the poll) was dead in the
 * browser while the server happily returned 200 and the suite stayed green.
 *
 * So: parse every inline block. `new Function` compiles without executing, which
 * is exactly the check the browser performs before running any of it.
 */
test("every inline script on /models parses as JavaScript", async () => {
  const html = await renderModelsPage();
  const blocks = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1] as string,
  );
  // A guard on the guard: a regex that matched nothing would pass forever.
  expect(blocks.length).toBeGreaterThanOrEqual(3);
  expect(blocks.join("").length).toBeGreaterThan(10_000);
  const failures: string[] = [];
  blocks.forEach((body, i) => {
    try {
      new Function(body);
    } catch (err) {
      failures.push(`block ${i}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  expect(failures).toEqual([]);
});

/**
 * The Machine card's read-only rows, run from the page's own inline script with a
 * stub DOM: a `WIKI_MODEL_ROOTS` root gets its own row with the allowed form, and
 * is never listed under "never sent to a model".
 */
async function renderMachineCard(machine: Record<string, unknown>): Promise<string> {
  const html = await renderModelsPage();
  const block = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] as string)
    .find((b) => b.includes("function renderMachine("))!;
  const from = block.indexOf("function machineRow(");
  const to = block.indexOf("function renderWiki(");
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const body = { innerHTML: "" };
  const run = new Function(
    "document",
    "esc",
    "data",
    block.slice(from, to) + "\nrenderMachine(data);",
  );
  const esc = (v: unknown) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  run({ getElementById: () => body }, esc, { machine: { hostname: "h", schedulerEnabled: true, wikiWriteOwner: true, bots: [], wikis: [], wikisKnown: true, readonlyRootsUnmatched: [], ...machine } });
  return body.innerHTML;
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
/** Timer firings one advance may run: a timer re-armed at 0 ms would loop on the fake clock without
 *  ever yielding to bun's per-test timeout, so the run would hang instead of failing. */
const MAX_FIRINGS = 1_000;
/** Firings at one fake instant: a timer re-armed at 0 ms trips this long before the total. */
const MAX_SAME_INSTANT = 50;
/** A fake clock's `advance`: fire every timer due by `now + ms`, in order, settling promises between. */
function boundedAdvance(
  getNow: () => number,
  setNow: (t: number) => void,
  getTimers: () => { at: number; fn: () => void; id: number }[],
  setTimers: (t: { at: number; fn: () => void; id: number }[]) => void,
): (ms: number) => Promise<void> {
  return async (ms) => {
    const end = getNow() + ms;
    for (let fired = 0, still = 0; ; fired++) {
      if (fired > MAX_FIRINGS || still > MAX_SAME_INSTANT) throw new Error(`advance(${ms}): ${fired} timer firings, ${still} at one instant: a timer re-arms without moving the clock`);
      await settle();
      const due = getTimers().filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      still = due.at > getNow() ? 0 : still + 1;
      setNow(due.at);
      setTimers(getTimers().filter((t) => t !== due));
      due.fn();
    }
    setNow(end);
    await settle();
  };
}

/**
 * The Sources card's re-read loop, run from the page's own inline script with a fake clock
 * and a `/api/wiki/sources/overview` that never answers: the read is aborted at the table's
 * 30 s bound as a failed one, and the card reads again on row 6's 15 s.
 */
test("/models' Sources card aborts a read that never answers and reads again", async () => {
  const html = await renderModelsPage();
  const block = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] as string)
    .find((b) => b.includes("function loadSources("))!;
  const from = block.indexOf("var decideSourcesRefresh");
  const to = block.indexOf("var SOURCE_RUN_PATH");
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  let now = 1_000_000;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  /** When each read was sent, and when it was aborted (null: not, or sent without a signal). */
  const reads: { sentAt: number; abortedAt: number | null }[] = [];
  const fakeFetch = (_url: string, init?: { signal?: AbortSignal }) => {
    const read = { sentAt: now, abortedAt: null as number | null };
    reads.push(read);
    return new Promise((_r, reject) =>
      init?.signal?.addEventListener("abort", () => {
        read.abortedAt = now;
        reject(new Error("aborted"));
      }),
    );
  };
  const run = new Function(
    "document",
    "esc",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "Date",
    block.slice(from, to) + "\nreturn refreshSourcesCard;",
  );
  const refresh = run(
    { visibilityState: "visible", getElementById: () => null },
    (v: unknown) => String(v),
    fakeFetch,
    (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn, id: nextId }), nextId++),
    (id: number) => (timers = timers.filter((t) => t.id !== id)),
    { now: () => now },
  ) as (trigger: string) => void;
  const advance = boundedAdvance(
    () => now,
    (t) => (now = t),
    () => timers,
    (next) => (timers = next),
  );
  refresh("mount");
  await advance(0);
  const start = now;
  await advance(44_999);
  expect(reads.length).toBe(1); // aborted at 30 s and counted failed: row 6's 15 s, not the 60 s idle read
  await advance(1);
  expect(reads.length).toBe(2);
  expect(reads[0]!.abortedAt).toBe(start + 30_000); // not at 29.999 s
  expect(reads[1]!.abortedAt).toBeNull();
  refresh("reload"); // a forced read replaces the one in flight, and aborts it
  await advance(0);
  expect(reads.length).toBe(3);
  expect(reads[1]!.abortedAt).toBe(now);
});

/**
 * The Sources card's inline script from its table through its listeners (Run now's click, the
 * tab's visibility), run with a fake clock and a stub DOM. Reads answer at once with an empty
 * good list unless `hold` is set; a Run now's POST answers 202.
 */
async function loadSourcesCard() {
  const html = await renderModelsPage();
  const block = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1] as string)
    .find((b) => b.includes("function loadSources("))!;
  const from = block.indexOf("var decideSourcesRefresh");
  const anchor = "document.addEventListener('visibilitychange'";
  const at = block.indexOf(anchor);
  expect(from).toBeGreaterThan(-1);
  expect(at).toBeGreaterThan(from);
  const to = block.indexOf("\n", at);
  const h = {
    now: 1_000_000,
    timers: [] as { at: number; fn: () => void; id: number }[],
    nextId: 1,
    reads: 0,
    /** Held reads' answers: each takes the list's `running` flag. */
    hold: null as ((running: boolean) => void)[] | null,
    visibility: "visible" as "visible" | "hidden",
    docListeners: {} as Record<string, () => void>,
    click: null as ((e: unknown) => Promise<void>) | null,
  };
  const list = (running: boolean) => ({ ok: true, json: async () => ({ wikis: [{ wiki: "w", pill: { tone: "good", label: "ok" }, html: "", entries: [{ running }] }] }) });
  const fakeFetch = (url: string, init?: { method?: string }) => {
    if (init?.method === "POST") return Promise.resolve({ status: 202, json: async () => ({ joined: false }) });
    expect(url).toBe("/api/wiki/sources/overview");
    h.reads++;
    if (!h.hold) return Promise.resolve(list(false));
    return new Promise((r) => h.hold!.push((running) => r(list(running))));
  };
  const el = { hidden: false, innerHTML: "", querySelectorAll: () => [], addEventListener: (_t: string, fn: (e: unknown) => Promise<void>) => (h.click = fn) };
  const doc = {
    get visibilityState() {
      return h.visibility;
    },
    getElementById: () => el,
    addEventListener: (type: string, fn: () => void) => (h.docListeners[type] = fn),
  };
  const run = new Function("document", "esc", "showToast", "fetch", "setTimeout", "clearTimeout", "Date", block.slice(from, to) + "\nreturn refreshSourcesCard;");
  const refresh = run(
    doc,
    (v: unknown) => String(v),
    () => {},
    fakeFetch,
    (fn: () => void, ms: number) => (h.timers.push({ at: h.now + ms, fn, id: h.nextId }), h.nextId++),
    (id: number) => (h.timers = h.timers.filter((t) => t.id !== id)),
    { now: () => h.now },
  ) as (trigger: string) => void;
  const advance = boundedAdvance(
    () => h.now,
    (t) => (h.now = t),
    () => h.timers,
    (next) => (h.timers = next),
  );
  const setVisibility = (v: "visible" | "hidden") => {
    h.visibility = v;
    h.docListeners.visibilitychange!();
  };
  /** Run now on wiki `w`'s status sweep row. */
  const runNow = () => {
    const box = { getAttribute: () => "w" };
    const btn = { dataset: { srcRun: "status-sweep" }, disabled: false, closest: () => box };
    return h.click!({ target: { closest: () => btn } });
  };
  return { h, refresh, advance, setVisibility, runNow };
}

test("/models' Sources card reads at once when the tab becomes visible with an answer 15 s old", async () => {
  const { h, refresh, advance, setVisibility } = await loadSourcesCard();
  refresh("mount");
  await advance(0);
  expect(h.reads).toBe(1);
  setVisibility("hidden");
  await advance(20_000);
  expect(h.reads).toBe(1);
  setVisibility("visible");
  await advance(0);
  expect(h.reads).toBe(2); // row 4's soft trigger; a plain re-plan would wait for the 60 s idle read
});

test("/models' Run now keeps waiting through a read sent before its POST answered", async () => {
  const { h, refresh, advance, setVisibility, runNow } = await loadSourcesCard();
  refresh("mount");
  await advance(0);
  h.hold = [];
  refresh("reload"); // read 2, sent before the POST
  await advance(0);
  const held = h.hold;
  h.visibility = "hidden"; // as the POST answers: no forced read replaces read 2
  await runNow();
  await advance(0);
  expect(held.length).toBe(1);
  h.hold = null;
  held[0]!(false); // read 2 says idle, but it was sent before the run started
  await advance(0);
  setVisibility("visible");
  const before = h.reads;
  await advance(4_000);
  expect(h.reads).toBe(before + 1); // still waiting on the read after the answer: row 5's 4 s, not the idle 60 s
});
