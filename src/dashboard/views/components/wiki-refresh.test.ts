import { test, expect } from "bun:test";
import {
  createRefreshModel,
  listStateOf,
  markApplied,
  pagesFingerprint,
  receivePages,
  shouldApplyNow,
  shouldRefetch,
  startFetch,
  takePending,
  viewStateOf,
  WIKI_REFETCH_MIN_INTERVAL_MS,
  WIKI_REFETCH_TICK_MS,
  type PagesRefreshModel,
  type WikiPagesResponse,
  type WikiViewState,
} from "./wiki-refresh.ts";
import type { WikiListing } from "./wiki-filter.ts";
import {
  MIRROR_STATUS_AGE_ID,
  MIRROR_STATUS_MSG_ID,
  MIRROR_STATUS_SLOT_ID,
  paintMirrorStatus,
  type ListingMirrorStatus,
} from "./wiki-mirror-status.ts";

function page(name: string): WikiListing {
  return {
    name,
    title: name,
    type: "concept",
    domain: "ai",
    tags: [],
    aliases: [],
    relPath: "concepts/" + name + ".md",
    linkCount: 0,
    backlinkCount: 0,
  };
}

function payload(names: string[], over: Partial<WikiPagesResponse> = {}): WikiPagesResponse {
  return { pages: names.map(page), scannedAt: 1_000, ...over };
}

/** Receive with the sequence bookkeeping done for you — the common shape in these
 *  tests, where only ONE request is in flight at a time. */
function receive(
  model: PagesRefreshModel,
  data: WikiPagesResponse,
  view: WikiViewState,
  fingerprint = JSON.stringify(data),
) {
  const seq = startFetch(model, model.lastFetchAt + WIKI_REFETCH_MIN_INTERVAL_MS);
  return receivePages(model, { data, view, seq, fingerprint });
}

/** Adopt what the caller was told to adopt — the client's `markApplied` call. */
function apply(model: PagesRefreshModel, data: WikiPagesResponse, fingerprint = JSON.stringify(data)) {
  markApplied(model, { data, fingerprint });
}

// ── Constants ─────────────────────────────────────────────────────────

test("the throttle floor is pinned at 30s and the idle tick at 5min", () => {
  // Pinned literally: every throttle test below derives its clock from the
  // constant, so a mutation to 1s would otherwise ship green.
  expect(WIKI_REFETCH_MIN_INTERVAL_MS).toBe(30_000);
  expect(WIKI_REFETCH_TICK_MS).toBe(300_000);
  // The heartbeat must be slower than the floor, or every tick would fire.
  expect(WIKI_REFETCH_TICK_MS).toBeGreaterThan(WIKI_REFETCH_MIN_INTERVAL_MS);
});

test("shouldRefetch blocks inside the window and allows exactly at the boundary", () => {
  const model = createRefreshModel();
  startFetch(model, 100_000);
  expect(shouldRefetch(model, 100_000)).toBe(false);
  expect(shouldRefetch(model, 100_000 + WIKI_REFETCH_MIN_INTERVAL_MS - 1)).toBe(false);
  // Boundary is inclusive — exactly one interval later is allowed.
  expect(shouldRefetch(model, 100_000 + WIKI_REFETCH_MIN_INTERVAL_MS)).toBe(true);
  expect(shouldRefetch(model, 100_000 + WIKI_REFETCH_MIN_INTERVAL_MS + 1)).toBe(true);
});

test("startFetch stamps the start of the request and hands out rising sequence numbers", () => {
  const model = createRefreshModel();
  expect(startFetch(model, 10_000)).toBe(1);
  expect(shouldRefetch(model, 10_000 + WIKI_REFETCH_MIN_INTERVAL_MS)).toBe(true);
  expect(startFetch(model, 10_000 + WIKI_REFETCH_MIN_INTERVAL_MS)).toBe(2);
  expect(shouldRefetch(model, 10_000 + WIKI_REFETCH_MIN_INTERVAL_MS)).toBe(false);
});

test("viewStateOf: an in-flight navigation counts as an article before the name lands", () => {
  // The bug this closes: `currentName` is only assigned from the page response, so
  // the whole round-trip would otherwise read as "start" and re-sort mid-click.
  expect(viewStateOf(null, true, false)).toBe("article");
  expect(viewStateOf(null, true, true)).toBe("article");
});

// ── Ordering guard (request generations) ──────────────────────────────

test("a response older than one already folded in is dropped", () => {
  const model = createRefreshModel();
  const slow = startFetch(model, 0); // e.g. the boot load
  const fast = startFetch(model, WIKI_REFETCH_MIN_INTERVAL_MS); // a focus refetch

  const fresh = payload(["a", "b"]);
  expect(
    receivePages(model, { data: fresh, view: "start", seq: fast, fingerprint: "fresh" }),
  ).toBe("apply");
  apply(model, fresh, "fresh");

  // The slow one lands afterwards carrying the OLD page set — it must not revert.
  expect(
    receivePages(model, { data: payload(["a"]), view: "start", seq: slow, fingerprint: "stale" }),
  ).toBe("stale");
  expect(model.appliedCount).toBe(2);
  expect(model.appliedKey).toBe("fresh");
});

test("a stale response cannot clobber a stash either", () => {
  const model = createRefreshModel();
  const slow = startFetch(model, 0);
  const fast = startFetch(model, WIKI_REFETCH_MIN_INTERVAL_MS);
  receivePages(model, { data: payload(["a", "b"]), view: "article", seq: fast, fingerprint: "f2" });
  expect(
    receivePages(model, { data: payload(["a"]), view: "article", seq: slow, fingerprint: "f1" }),
  ).toBe("stale");
  expect(takePending(model)!.data.pages).toHaveLength(2);
});

test("responses arriving in issue order are all folded in", () => {
  const model = createRefreshModel();
  const first = startFetch(model, 0);
  const second = startFetch(model, WIKI_REFETCH_MIN_INTERVAL_MS);
  expect(
    receivePages(model, { data: payload(["a"]), view: "start", seq: first, fingerprint: "f1" }),
  ).toBe("apply");
  apply(model, payload(["a"]), "f1");
  expect(
    receivePages(model, { data: payload(["a", "b"]), view: "start", seq: second, fingerprint: "f2" }),
  ).toBe("apply");
});

// ── Zero-page wipe guard ──────────────────────────────────────────────

test("boot may render an empty wiki, a refetch may not wipe a populated one", () => {
  const model = createRefreshModel();
  // Nothing applied yet — an empty set is a legitimately empty wiki.
  expect(receive(model, payload([]), "start")).toBe("apply");
  apply(model, payload(["a", "b", "c"]), "real");
  // A transient mid-checkout scan comes back with zero pages: drop it.
  expect(receive(model, payload([]), "start")).toBe("empty");
  expect(model.appliedCount).toBe(3);
  expect(model.pending).toBeNull();
});

// ── Full cycle ────────────────────────────────────────────────────────

test("full cycle: throttled refetch → defer while reading → applied once on return", () => {
  const model = createRefreshModel();
  const bootSeq = startFetch(model, 0); // boot load
  receivePages(model, { data: payload(["a"]), view: "start", seq: bootSeq, fingerprint: "f1" });
  apply(model, payload(["a"]), "f1");

  // Too soon after boot — no refetch.
  expect(shouldRefetch(model, WIKI_REFETCH_MIN_INTERVAL_MS - 1)).toBe(false);

  // Focus after the window: fetch goes out while an article is open.
  const t1 = WIKI_REFETCH_MIN_INTERVAL_MS;
  expect(shouldRefetch(model, t1)).toBe(true);
  const s1 = startFetch(model, t1);
  expect(
    receivePages(model, { data: payload(["a", "b"]), view: "article", seq: s1, fingerprint: "f2" }),
  ).toBe("defer");

  // A second focus a window later brings a fresher set — still reading.
  const t2 = t1 + WIKI_REFETCH_MIN_INTERVAL_MS;
  expect(shouldRefetch(model, t2)).toBe(true);
  const s2 = startFetch(model, t2);
  expect(
    receivePages(model, {
      data: payload(["a", "b", "c"]),
      view: "article",
      seq: s2,
      fingerprint: "f3",
    }),
  ).toBe("defer");

  // Back on the start view: the newest set is adopted, and only once.
  const pending = takePending(model)!;
  expect(pending.data.pages).toHaveLength(3);
  markApplied(model, pending);
  expect(model.appliedKey).toBe("f3");
  expect(takePending(model)).toBeNull();
});

// ── The bucket-mirror line rides every listing (architecture review 2026-10, batch H fix round 1) ──
// `receivePages` is the listing handler `wiki-browser.ts` hands every response
// to; its `onMirror` hook is how the rail line is painted. These drive it with
// the real painter over a fake slot, so a status that never reaches the slot
// fails here.

function withMirrorSlot(run: (slot: { readonly text: string; hidden: boolean }) => void): void {
  const saved = globalThis.document;
  const msg = { textContent: "" };
  const age = { textContent: "" };
  const slot = { hidden: true, get text() { return `${msg.textContent} ${age.textContent}`; } };
  const byId: Record<string, unknown> = { [MIRROR_STATUS_SLOT_ID]: slot, [MIRROR_STATUS_MSG_ID]: msg, [MIRROR_STATUS_AGE_ID]: age };
  globalThis.document = { getElementById: (id: string) => byId[id] ?? null } as unknown as Document;
  try {
    run(slot);
  } finally {
    globalThis.document = saved;
  }
}

const MIRROR_NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const failing = (lastSuccessAt: number): ListingMirrorStatus => ({
  health: "failing", lastSuccessAt, consecutiveFailures: 3, failedObjects: 0,
});

function receiveWithMirror(model: PagesRefreshModel, data: WikiPagesResponse, view: WikiViewState, now: number, fingerprint = JSON.stringify(data)) {
  const seq = startFetch(model, model.lastFetchAt + WIKI_REFETCH_MIN_INTERVAL_MS);
  return receivePages(model, { data, view, seq, fingerprint, onMirror: (m) => paintMirrorStatus(m, now) });
}

test("a listing that has come says that the wiki is empty only without a copy that may lack its pages", () => {
  const copy = (health: string): ListingMirrorStatus => ({ health, lastSuccessAt: 1, consecutiveFailures: 0, failedObjects: 0 });
  expect([listStateOf(0, undefined), ...["ok", "starting", "degraded", "failing", "refused"].map((h) => listStateOf(0, copy(h)))]).toEqual(["empty", "empty", "starting", "failed", "failed", "failed"]);
  expect([listStateOf(1, undefined), ...["starting", "degraded"].map((h) => listStateOf(1, copy(h)))]).toEqual(["some", "some", "some"]);
});
