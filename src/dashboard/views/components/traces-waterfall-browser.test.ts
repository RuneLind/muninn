import { test, expect, beforeAll } from "bun:test";
import vm from "node:vm";
import { helpersClientScript } from "./helpers-client.ts";
import { tracesWaterfallClientScript } from "./traces-waterfall-client.ts";

/**
 * Eval the bundled waterfall script in a vm context with a stubbed DOM. The
 * goal is to verify that:
 *  1. The IIFE bundle loads without runtime errors against the elements the
 *     traces page provides at script-injection time.
 *  2. `loadWaterfall`, `closeWaterfall`, `closeSpanDetails`, `toggleCollapse`
 *     end up reachable on globalThis (so HTML inline onclicks find them).
 *  3. Loading a trace populates `globalThis.currentWaterfallTraceId` and
 *     `globalThis.waterfallSpans` (so traces-prompt-modal.ts can read them).
 *  4. Rendering a real-shape spans payload doesn't throw — exercises the
 *     buildWaterfallState DFS, the chevron toggle HTML, and the span label
 *     fallback that depends on globals (`fmtDuration`, `esc`, …).
 */

interface VmCtx {
  loadWaterfall: (id: string) => Promise<void>;
  closeWaterfall: () => void;
  closeSpanDetails: () => void;
  currentWaterfallTraceId: string | null;
  waterfallSpans: Array<{ id: string }>;
  [k: string]: unknown;
}

let ctx: VmCtx;
let nextFetchSpans: unknown[] = [];

beforeAll(async () => {
  // Each id maps to a stub Element with classList + a synthetic addEventListener
  // that captures handlers for later invocation. innerHTML is just a string
  // so the IIFE can write into it without throwing.
  function makeEl(id: string) {
    const el = {
      id,
      classList: {
        _set: new Set<string>(),
        add(c: string) {
          this._set.add(c);
        },
        remove(c: string) {
          this._set.delete(c);
        },
        contains(c: string) {
          return this._set.has(c);
        },
      },
      innerHTML: "",
      textContent: "",
      _listeners: {} as Record<string, Array<(e: unknown) => void>>,
      addEventListener(evt: string, fn: (e: unknown) => void) {
        if (!this._listeners[evt]) this._listeners[evt] = [];
        this._listeners[evt]!.push(fn);
      },
    };
    return el;
  }
  const elements: Record<string, ReturnType<typeof makeEl>> = {
    waterfall: makeEl("waterfall"),
    waterfallContainer: makeEl("waterfallContainer"),
    waterfallTitle: makeEl("waterfallTitle"),
    spanDetails: makeEl("spanDetails"),
    spanDetailsTitle: makeEl("spanDetailsTitle"),
    spanDetailsJson: makeEl("spanDetailsJson"),
  };

  // The waterfall script attaches a top-level keydown handler on `document`,
  // so document needs its own addEventListener too.
  const documentStub = {
    _listeners: {} as Record<string, Array<(e: unknown) => void>>,
    addEventListener(evt: string, fn: (e: unknown) => void) {
      if (!this._listeners[evt]) this._listeners[evt] = [];
      this._listeners[evt]!.push(fn);
    },
    getElementById(id: string) {
      return elements[id] ?? null;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
  };

  ctx = {
    window: {},
    document: documentStub,
    fetch: async () => ({ json: async () => ({ spans: nextFetchSpans }) }),
    console,
  } as unknown as VmCtx;
  vm.createContext(ctx);
  const helpers = await helpersClientScript();
  const waterfall = await tracesWaterfallClientScript();
  vm.runInContext(`${helpers}\n${waterfall}`, ctx);
});

test("IIFE exposes click-bound handlers on globalThis", () => {
  expect(typeof ctx.loadWaterfall).toBe("function");
  expect(typeof ctx.closeWaterfall).toBe("function");
  expect(typeof ctx.closeSpanDetails).toBe("function");
});

test("globalThis is seeded with currentWaterfallTraceId and waterfallSpans for prompt-modal", () => {
  expect(ctx.currentWaterfallTraceId).toBeNull();
  expect(Array.isArray(ctx.waterfallSpans)).toBe(true);
});

async function renderLabelFor(span: Record<string, unknown>): Promise<string> {
  // Render a single AI span (no toolName ⇒ chip is null ⇒ the aiSpanLabel path
  // runs) and pull its escaped label back out of the waterfall innerHTML.
  nextFetchSpans = [span];
  await ctx.loadWaterfall("label-trace");
  const html = (ctx.document as unknown as {
    getElementById: (id: string) => { innerHTML: string };
  }).getElementById("waterfall").innerHTML;
  const m = html.match(/waterfall-label"[^>]*>(.*?)<\/div>/s);
  return m ? m[1]! : html;
}

/**
 * `/traces#<traceId>` opens a waterfall; `#<traceId>/prompt/<pass>` opens the
 * prompt modal on that pass on top of it — the link shape a /summaries doc-panel
 * control will offer while a capture's trace is still alive (that control is a
 * later PR; nothing links here yet).
 *
 * The parse lives in the bundle rather than in the page's inline script so it
 * can be driven here: a `#` fragment is not URL-decoded by the browser, the
 * pass itself contains a `:` (`claude:select`), and both halves are easy to get
 * wrong invisibly — a mis-parse leaves the modal shut with no error anywhere.
 */
const parseHash = (hash: string) =>
  (ctx as unknown as { parseTraceHash: (h: string) => unknown }).parseTraceHash(hash);

/**
 * The trace id is a UUID, and the parse says so.
 *
 * It is interpolated into a fetch url and into a `querySelector` attribute
 * selector, and a fragment is not url-decoded by the browser — so a junk id
 * reaches both verbatim. `#<id>?x=1/prompt/claude` builds
 * `/api/prompts/<id>?x=1?pass=claude` (a second `?`, i.e. a request nobody
 * wrote), and `#a"]x/prompt` throws inside `querySelector` and takes the whole
 * deep-link handler with it. Every id this page links to is a `traces.trace_id`
 * UUID, so anything else is a malformed link and the right answer is to ignore
 * the fragment and render the ordinary list.
 */
const VALID_ID = "11111111-2222-3333-4444-555555555555";

test("a query string smuggled into the id is rejected, not passed to the fetch", () => {
  expect(parseHash("#" + VALID_ID + "?x=1/prompt/claude")).toBeNull();
});

test("an id carrying selector syntax is rejected", () => {
  expect(parseHash('#a"]x/prompt')).toBeNull();
  expect(parseHash('#' + VALID_ID + '"]/prompt')).toBeNull();
});

/**
 * The page's own deep-link handler, lifted out of `traces-page.ts` and run.
 *
 * It lives in an inline `<script>` with no bundle, so the only honest way to
 * test it is to evaluate the real text (the `connector-selector.test.ts`
 * precedent). What it has to get right is the BACK button: `hashchange` fires
 * on every fragment change, and going back from `#<id>/prompt/<pass>` to
 * `#<id>` used to take the non-prompt branch, which did nothing at all — so the
 * modal the fragment no longer asks for stayed open over the waterfall.
 */
import { renderTracesPage } from "../traces-page.ts";

interface HashCtx {
  openTraceFromHash: () => void;
  location: { hash: string };
  [k: string]: unknown;
}

async function hashHandlerCtx(): Promise<{ ctx: HashCtx; calls: string[] }> {
  const page = await renderTracesPage();
  const match = page.match(/function openTraceFromHash\(\) \{[\s\S]*?\n {4}\}/);
  if (!match) throw new Error("openTraceFromHash not found in the rendered page");
  const calls: string[] = [];
  const c = {
    location: { hash: "" },
    parseTraceHash: (h: string) => (globalThis as unknown as {
      __parse: (h: string) => unknown;
    }).__parse(h),
    loadWaterfall: (id: string) => { calls.push("load:" + id); return Promise.resolve(); },
    openPromptModal: (pass?: string) => { calls.push("open:" + (pass ?? "")); },
    closePromptModal: () => { calls.push("close"); },
    document: { querySelector: () => null },
    Promise,
    console,
  } as unknown as HashCtx;
  vm.createContext(c);
  vm.runInContext(match[0], c);
  return { ctx: c, calls };
}

// The real parser, reachable from the vm context above.
(globalThis as unknown as { __parse: (h: string) => unknown }).__parse = (h) =>
  (ctx as unknown as { parseTraceHash: (h: string) => unknown }).parseTraceHash(h);

test("going BACK to the bare trace hash closes the modal", async () => {
  const { ctx: c, calls } = await hashHandlerCtx();
  c.location.hash = "#" + VALID_ID + "/prompt";
  c.openTraceFromHash();
  await Promise.resolve();
  await Promise.resolve();
  calls.length = 0;

  // Back: the fragment no longer asks for a prompt, so the modal must go.
  c.location.hash = "#" + VALID_ID;
  c.openTraceFromHash();
  expect(calls).toEqual(["load:" + VALID_ID, "close"]);
});

test("a junk fragment closes the modal too, rather than stranding it", async () => {
  const { ctx: c, calls } = await hashHandlerCtx();
  c.location.hash = "#" + VALID_ID + "/prompt";
  c.openTraceFromHash();
  await Promise.resolve();
  await Promise.resolve();
  calls.length = 0;

  // A malformed id parses to null — the fragment asks for nothing, and the
  // modal is not what "nothing" looks like.
  c.location.hash = "#not-a-uuid";
  c.openTraceFromHash();
  expect(calls).toEqual(["close"]);
});
