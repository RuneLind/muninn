/**
 * Save as series' plan (`wiki-work-series.ts`, D14) and the series write loop
 * it shares with the ⋯ series menu (`wiki-series-write.ts`). Synthetic pages.
 */

import { describe, expect, test } from "bun:test";
import { checkNewSeriesKey, recheckSaveAsSeries, saveAsSeriesPlan } from "./wiki-work-series.ts";
import { buildWorkEvidence } from "../../../wiki/work-evidence.ts";
import type { WikiPageMeta } from "../../../wiki/store.ts";
import { loadSeriesBaseMap, openPageChanged, openPageRefusal, writeSeriesUnlessOpenChanged, type SeriesPostAnswer, type SeriesPoster, type SeriesWriteOutcome } from "./wiki-series-write.ts";
import type { SeriesWrite } from "./wiki-series-menu.ts";

/** The write loop is module-private: it runs only behind the open-page
 *  refusal. With no page open the refusal never fires, so this is the loop. */
async function runSeriesWrites(
  writes: readonly SeriesWrite[],
  bases: ReadonlyMap<string, string>,
  post: SeriesPoster,
  opts: { batch?: boolean } = {},
): Promise<SeriesWriteOutcome> {
  const r = await writeSeriesUnlessOpenChanged({ writes, bases, open: { relPath: null, loadedHash: null }, post, batch: opts.batch });
  return r.run!;
}
// Namespace import for the fix-round-2 batch-2 seams, so each case reports its
// own failure rather than the whole file failing to link.
import * as seriesWrite from "./wiki-series-write.ts";
import type { WikiListing } from "./wiki-filter.ts";
import type { WorkGroupChild } from "./wiki-work-groups.ts";
import { coinSeriesKey, isNarrativePage, seriesPageStem } from "../../../wiki/series-rules.ts";
import * as lint from "../../../wiki/lint-series.ts";

function page(relPath: string, o: Partial<WikiListing> = {}): WikiListing {
  return { relPath, name: relPath, title: `T ${relPath}`, type: "plan", domain: "ai", tags: [], aliases: [], linkCount: 0, backlinkCount: 0, ...o } as WikiListing;
}
function child(key: string, pages: string[], name = key): Pick<WorkGroupChild, "unit" | "name" | "key"> {
  return { key, name, unit: { key, index: 0, sub: 0, isolated: false, rank: { key, pages, touched: [], sessions: [] }, thread: { key, pages, touched: [], sessions: [] } } } as never;
}
const plan = (children: ReturnType<typeof child>[], pages: WikiListing[]) => saveAsSeriesPlan({ children: children as WorkGroupChild[] }, pages);

describe("series-rules (IO-free, re-exported by lint-series)", () => {
  test("the linter re-exports the same functions", () => {
    expect(lint.isNarrativePage).toBe(isNarrativePage);
    expect(lint.coinSeriesKey).toBe(coinSeriesKey);
  });
  test("coinSeriesKey mutates its taken set; a fresh set per caller", () => {
    const taken = new Set(["a"]);
    expect(coinSeriesKey("a", taken)).toBe("a-2");
    expect(coinSeriesKey("A", taken)).toBe("A-3");
    expect([...taken]).toEqual(["a", "a-2", "a-3"]);
    expect(seriesPageStem("plans/x/My-plan.mdx")).toBe("My-plan");
  });
  test("isNarrativePage reads status_date too", () => {
    expect(isNarrativePage({ relPath: "projects/x.md", type: "note" })).toBe(false);
    expect(isNarrativePage({ relPath: "projects/x.md", type: "note", status_date: "2026-10-01" })).toBe(true);
  });
});

describe("saveAsSeriesPlan", () => {

  test("two series: refused, naming both", () => {
    const pages = [page("plans/a.md", { series: "alpha" }), page("plans/b.md", { series: "beta", seriesLabel: "Beta" }), page("plans/c.md")];
    const p = plan([child("plans/a.md", ["plans/a.md", "plans/c.md"]), child("plans/b.md", ["plans/b.md"])], pages);
    expect(p).toMatchObject({ available: false, block: { kind: "several-series", labels: ["Beta", "alpha"] } });
  });
});

describe("recheckSaveAsSeries: the plan against a listing read after the bases", () => {
  const two = () => [
    page("plans/a.md", { plan_status: "active", status_date: "2026-10-14" }),
    page("plans/b.md", { plan_status: "active", status_date: "2026-10-10" }),
    page("plans/b2.md", { plan_status: "active", status_date: "2026-10-09" }),
    page("notes/s1.md", { series: "other" }),
  ];
  const kids = [child("plans/a.md", ["plans/a.md"]), child("plans/b.md", ["plans/b.md", "plans/b2.md"])];
  test("a page put into another series since the menu opened is skipped and named; its child still has a page, so the rest is written", () => {
    const p = plan(kids, two());
    const fresh = two().map((x) => (x.relPath === "plans/b.md" ? { ...x, series: "other", seriesLabel: "Other work" } : x));
    const r = recheckSaveAsSeries(p, p.key, fresh);
    expect(r.error).toBeUndefined();
    expect(r.writes.map((w) => w.relPath)).toEqual(["plans/a.md", "plans/b2.md"]);
    expect(r.moved).toEqual([{ relPath: "plans/b.md", title: "T plans/b.md", series: "Other work" }]);
  });
  test("a child left with no page writes nothing at all (a half series would name no group)", () => {
    const k1 = [child("plans/a.md", ["plans/a.md"]), child("plans/b.md", ["plans/b.md"])];
    const p = plan(k1, two());
    const fresh = two().map((x) => (x.relPath === "plans/b.md" ? { ...x, series: "other", seriesLabel: "Other work" } : x));
    const r = recheckSaveAsSeries(p, p.key, fresh);
    expect(r.writes).toEqual([]);
    expect(r.error).toBe("Nothing written — joined another series since this menu opened: T plans/b.md (in «Other work»)");
  });
});

describe("recheckSaveAsSeries: an already-joined page drifting since the click (fix round 2)", () => {
  // The head a.md is the joined page; b.md is the only planned write.
  const base = () => [
    page("plans/a.md", { plan_status: "active", status_date: "2026-10-14", series: "alpha", seriesLabel: "Alpha work" }),
    page("plans/b.md", { plan_status: "active", status_date: "2026-10-10" }),
    page("notes/o.md", { series: "other", seriesLabel: "Other" }),
  ];
  const kids = [child("plans/a.md", ["plans/a.md"]), child("plans/b.md", ["plans/b.md"])];
  const with_ = (o: Partial<WikiListing>) => base().map((x) => (x.relPath === "plans/a.md" ? { ...x, ...o } : x));
  test("the joined page moved to another series: nothing written, the page and its series named", () => {
    const p = plan(kids, base());
    expect(p).toMatchObject({ available: true, mode: "join", key: "alpha" });
    expect(p.writes.map((w) => w.relPath)).toEqual(["plans/b.md"]);
    const r = recheckSaveAsSeries(p, p.key, with_({ series: "other", seriesLabel: undefined }));
    expect(r.writes).toEqual([]);
    expect(r.error).toBe("Nothing written — left «Alpha work» since this menu opened: T plans/a.md (now in «Other»)");
    expect(r.retry).toBeUndefined();
  });
  test("a joined page that left, even with its child still covered by a write: nothing written (the group would span two series)", () => {
    const pages = () => [...base(), page("plans/a2.md", { plan_status: "active", status_date: "2026-10-12" })];
    const k2 = [child("plans/a.md", ["plans/a.md", "plans/a2.md"]), child("plans/b.md", ["plans/b.md"])];
    const p = plan(k2, pages());
    expect(p.writes.map((w) => w.relPath)).toEqual(["plans/a2.md", "plans/b.md"]);
    const r = recheckSaveAsSeries(p, p.key, pages().map((x) => (x.relPath === "plans/a.md" ? { ...x, series: "other" } : x)));
    expect(r.writes).toEqual([]);
    expect(r.error).toMatch(/^Nothing written — left «Alpha work»/);
  });
});

describe("runSeriesWrites: one page per call, stop at the first failure", () => {
  test("a poster that rejects (network error) stops the sequence as a failed write, never a throw", async () => {
    const posted: string[] = [];
    const r = await runSeriesWrites(
      [{ relPath: "a.md", series: "k" }, { relPath: "b.md", series: "k" }, { relPath: "c.md", series: "k" }],
      new Map([["a.md", "h"], ["b.md", "h"], ["c.md", "h"]]),
      async (b) => {
        posted.push(b.relPath);
        if (b.relPath === "b.md") throw new TypeError("Failed to fetch");
        return { ok: true, status: 200, body: { hash: "x", written: true } };
      },
    );
    expect(posted).toEqual(["a.md", "b.md"]);
    expect(r).toMatchObject({ written: 1, total: 3, wrote: true, failure: { write: { relPath: "b.md" }, status: 0, error: "Network error: Failed to fetch" } });
  });

  const ok = (hash: string): SeriesPostAnswer => ({ ok: true, status: 200, body: { hash, written: true } });
  test("a refused write stops the sequence: k of N, the failing write named, later pages never posted", async () => {
    const posted: string[] = [];
    const r = await runSeriesWrites(
      [{ relPath: "a.md", series: "k" }, { relPath: "b.md", series: "k" }, { relPath: "c.md", series: "k" }],
      new Map([["a.md", "h"], ["b.md", "h"], ["c.md", "h"]]),
      async (b) => (posted.push(b.relPath), b.relPath === "b.md" ? { ok: false, status: 409, body: { error: "changed" } } : ok("x")),
    );
    expect(posted).toEqual(["a.md", "b.md"]);
    expect(r).toMatchObject({ written: 1, total: 3, failure: { write: { relPath: "b.md" }, status: 409, error: "changed" } });
  });
  test("a missing base stops before posting that page", async () => {
    const r = await runSeriesWrites([{ relPath: "a.md", series: "k" }], new Map(), async () => ok("x"));
    expect(r).toMatchObject({ written: 0, failure: { status: 0, error: "Could not read a.md" } });
  });
});

// Arch review 2026-10, finding 66: Save as series sent the hash the reader
// LOADED as the open page's CAS base, so a page changed on disk since then
// 409ed mid-sequence, after the pages before it were written.
describe("openPageChanged: the open page's fresh base against the hash it loaded with", () => {
  const bases = new Map([["plans/a.md", "a2"], ["plans/open.md", "open-now"]]);
  test("changed since it loaded: named as the bases hold it", () => {
    expect(openPageChanged({ relPath: "Plans/Open.md", loadedHash: "open-at-load" }, bases)).toBe("plans/open.md");
  });
});

// Fix round 2 (finding 3): the one write entry both the ⋯ menu and Save as
// series call, so the refusal is pinned here rather than in the browser glue.
describe("writeSeriesUnlessOpenChanged: refuse before any write, else run the loop", () => {
  const ok: SeriesPostAnswer = { ok: true, status: 200, body: { hash: "new", written: true } };
  const writes = [{ relPath: "plans/a.md", series: "k" }, { relPath: "plans/open.md", series: "k" }];
  const bases = new Map([["plans/a.md", "a2"], ["plans/open.md", "open-now"]]);
  const recorder = () => {
    const sent: string[] = [];
    return { sent, post: async (b: { relPath: string; baseHash: string }) => (sent.push(`${b.relPath}@${b.baseHash}`), ok) };
  };
  test("the open page changed since it loaded and is written: refused, nothing posted", async () => {
    const r = recorder();
    const out = await writeSeriesUnlessOpenChanged({ writes, bases, open: { relPath: "plans/open.md", loadedHash: "open-at-load" }, post: r.post });
    expect(out.refusal).toBe("plans/open.md changed since you opened it — reload it; nothing written");
    expect(out.run).toBeUndefined();
    expect(r.sent).toEqual([]);
  });
});

// Fix round 1 (finding I): the refusal `writeSeriesUnlessOpenChanged` makes
// before any write — for Save as series and the ⋯ menu alike.
describe("openPageRefusal: an open page changed on disk refuses the whole sequence", () => {
  const writes = [{ relPath: "plans/a.md", series: "k" }, { relPath: "plans/open.md", series: "k" }];
  test("changed and among the writes: refused, naming the page", () => {
    expect(openPageRefusal("plans/open.md", writes)).toBe("plans/open.md changed since you opened it — reload it; nothing written");
  });
});

// Fix round 2 batch 2, finding 1: the reader's OWN write moved the open page's
// bytes before its answer moved the load-time hash, so a menu opened in that
// window blamed the reader for the change. A base read now waits for every
// sequence in flight when it starts, and snapshots the open page after them.
describe("readSeriesBasesAfterWrites: the reader's own writes settle before a base read", () => {
  test("a read started while a write is in flight sees the hash that write's answer adopted", async () => {
    let disk = "h0";
    let loaded = "h0";
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    // The POST lands on disk at once; its answer, which moves the reader's
    // load-time hash, arrives later.
    const write = seriesWrite.trackSeriesWrite(async () => {
      disk = "h1";
      await answered;
      loaded = "h1";
    });
    const read = seriesWrite.readSeriesBasesAfterWrites(["plans/open.md"], async () => disk, () => ({ relPath: "plans/open.md", loadedHash: loaded }));
    answer();
    await write;
    const out = await read;
    expect(out.open.loadedHash).toBe("h1");
    expect(out.bases.get("plans/open.md")).toBe("h1");
    expect(openPageChanged(out.open, out.bases)).toBeNull();
  });

  test("a sequence that failed still releases the read, and its caller still sees the failure", async () => {
    const write = seriesWrite.trackSeriesWrite(async () => {
      throw new Error("refused");
    });
    const read = seriesWrite.readSeriesBasesAfterWrites(["plans/a.md"], async () => "a1", () => ({ relPath: null, loadedHash: null }));
    await expect(write).rejects.toThrow("refused");
    expect((await read).bases.get("plans/a.md")).toBe("a1");
  });

  test("a read does not wait for a sequence that started after it, so a sequence may await its own earlier read", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const read = seriesWrite.readSeriesBasesAfterWrites(["plans/a.md"], async () => (await gate, "a1"), () => ({ relPath: null, loadedHash: null }));
    const write = seriesWrite.trackSeriesWrite(async () => (await read).bases.get("plans/a.md"));
    release();
    const settled = await Promise.race([write, new Promise((r) => setTimeout(() => r("deadlock"), 500))]);
    expect(settled).toBe("a1");
  });
});
