/**
 * The DOM-free work-map cache the rail reads directly (`wiki-work-map-cache.ts`):
 * one GET per run time, the failed-run latch, the repaint callback, the memo's
 * identity on the listing array, and `adoptIfNewer` as the cache's other write.
 * The module's state lives for the process: every case seeds the run time and
 * any cache it asserts on at its own start, on run times no other case uses,
 * so it passes alone (`-t`) as well as in order.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { adoptIfNewer, effortHrefFor, getRailMapFailedAt, getWorkMapCache, headCardMap, railEarlierNow, railEffortsIndex, railPreviewNow, retryFailedMap, workMapFetchFor } from "./wiki-work-map-cache.ts";
import { getWorkMapStoriesAt, getWorkMapEarlierAt, getWorkMapPreviewAt, getWorkMapRunAt, getWorkMapSlim, setWorkMapRunAt } from "./wiki-shell-state.ts";
import type { WikiFilters, WikiListing } from "./wiki-filter.ts";
import type { WorkMapGetBody } from "./wiki-work-card.ts";

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  setWorkMapRunAt(null);
});

const mapAt = (runAtMs: number) =>
  ({
    version: 1, wiki: "w", runAtMs, model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "", needsYou: [], themes: [], loose: [],
    efforts: [{ id: "a", name: "A", aliases: [], oneLine: "", state: "active", pages: [{ id: "plans/a.mdx", role: "plan" }], why: "", confidence: 1, next: "", related: [], daily: [] }],
  }) as unknown as NonNullable<WorkMapGetBody["map"]>;
const PAGES = [{ relPath: "plans/a.mdx", name: "a", title: "A", type: "plan" }] as unknown as WikiListing[];
const withWiki = (u: string) => u + "?wiki=w";

let gets: string[] = [];
function serve(answer: () => Response): void {
  gets = [];
  globalThis.fetch = (async (input: unknown) => {
    gets.push(String(input));
    return answer();
  }) as unknown as typeof fetch;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("wiki-work-map-cache", () => {
  test("effortHrefFor carries the facets an article URL carries", () => {
    const filters = { project: "muninn", jira: "DEMO-1" } as unknown as WikiFilters;
    const href = effortHrefFor("w", filters, "drift");
    expect(href).toContain("effort=drift");
    expect(href).toContain("project=muninn");
    expect(href).toContain("jira=DEMO-1");
  });

  test("no listing run time: no index and no GET", () => {
    serve(() => new Response("{}"));
    setWorkMapRunAt(null);
    expect(railEffortsIndex(1, PAGES, withWiki, () => {})).toBeNull();
    expect(gets).toEqual([]);
  });

  test("one GET per run time, a repaint when it lands, then the index memoized on the listing array", async () => {
    serve(() => new Response(JSON.stringify({ map: mapAt(10) }), { status: 200 }));
    setWorkMapRunAt(10);
    let repaints = 0;
    const repaint = () => repaints++;
    expect(railEffortsIndex(1, PAGES, withWiki, repaint)).toBeNull();
    expect(railEffortsIndex(1, PAGES, withWiki, repaint)).toBeNull();
    expect(gets).toEqual(["/api/wiki/work-map?wiki=w"]);
    await settle();
    await settle();
    expect(repaints).toBe(1);
    expect(getWorkMapCache()?.runAt).toBe(10);
    const first = railEffortsIndex(1, PAGES, withWiki, repaint)!;
    expect(first.get("plans/a.mdx")?.id).toBe("a");
    expect(railEffortsIndex(1, PAGES, withWiki, repaint)).toBe(first);
    expect(railEffortsIndex(1, [...PAGES], withWiki, repaint)).not.toBe(first);
    expect(gets.length).toBe(1);
  });

  test("a failed GET latches its run time, repaints once, and is not retried for that run", async () => {
    // A cached map for an earlier run, so the case pins that a failure leaves it.
    setWorkMapRunAt(1);
    expect(adoptIfNewer({ map: mapAt(15) } as WorkMapGetBody)).toBe(true);
    const cachedBefore = getWorkMapCache();
    expect(cachedBefore?.runAt).toBe(15);
    serve(() => new Response("{}", { status: 500 }));
    setWorkMapRunAt(20);
    let repaints = 0;
    expect(railEffortsIndex(1, PAGES, withWiki, () => repaints++)).toBeNull();
    await settle();
    await settle();
    expect(repaints).toBe(1);
    expect(getRailMapFailedAt()).toBe(20);
    expect(railEffortsIndex(1, PAGES, withWiki, () => repaints++)).toBeNull();
    expect(gets.length).toBe(1);
    expect(getWorkMapCache()).toBe(cachedBefore);
  });

  test("a rejected GET latches its run time too, repaints once, leaves the cache, and is not retried", async () => {
    setWorkMapRunAt(1);
    expect(adoptIfNewer({ map: mapAt(350) } as WorkMapGetBody)).toBe(true);
    const cachedBefore = getWorkMapCache();
    serve(() => {
      throw new Error("network down");
    });
    setWorkMapRunAt(400);
    let repaints = 0;
    expect(railEffortsIndex(1, PAGES, withWiki, () => repaints++)).toBeNull();
    await settle();
    await settle();
    expect(repaints).toBe(1);
    expect(getRailMapFailedAt()).toBe(400);
    expect(getWorkMapCache()).toBe(cachedBefore);
    expect(railEffortsIndex(1, PAGES, withWiki, () => repaints++)).toBeNull();
    expect(gets.length).toBe(1);
  });

  test("an answer for a run the listing has left neither caches, repaints nor blocks a later GET for that run", async () => {
    let answer!: (r: Response) => void;
    gets = [];
    globalThis.fetch = (async (input: unknown) => {
      gets.push(String(input));
      return new Promise<Response>((r) => (answer = r));
    }) as unknown as typeof fetch;
    setWorkMapRunAt(500);
    let repaints = 0;
    expect(railEffortsIndex(1, PAGES, withWiki, () => repaints++)).toBeNull();
    setWorkMapRunAt(600);
    answer(new Response(JSON.stringify({ map: mapAt(500) }), { status: 200 }));
    await settle();
    await settle();
    expect(repaints).toBe(0);
    expect(getWorkMapCache()?.runAt).not.toBe(500);
    // Back on run 500: its GET settled, so the rail asks again.
    setWorkMapRunAt(500);
    railEffortsIndex(1, PAGES, withWiki, () => repaints++);
    expect(gets.length).toBe(2);
    answer(new Response("{}", { status: 500 }));
    await settle();
    await settle();
  });

  test("workMapFetchFor answers a cached run from the cache, with no second GET", async () => {
    serve(() => new Response(JSON.stringify({ map: mapAt(900) }), { status: 200 }));
    setWorkMapRunAt(900);
    expect((await workMapFetchFor(900, withWiki)).body?.map?.runAtMs).toBe(900);
    expect((await workMapFetchFor(900, withWiki)).body?.map?.runAtMs).toBe(900);
    expect(gets.length).toBe(1);
  });

  test("adoptIfNewer takes only a newer run, as both the run time and the cache", () => {
    setWorkMapRunAt(1);
    expect(adoptIfNewer({ map: mapAt(150) } as WorkMapGetBody)).toBe(true);
    const cachedBefore = getWorkMapCache();
    expect(cachedBefore?.runAt).toBe(150);
    setWorkMapRunAt(200);
    expect(adoptIfNewer({ map: mapAt(200) } as WorkMapGetBody)).toBe(false);
    expect(adoptIfNewer({ map: mapAt(150) } as WorkMapGetBody)).toBe(false);
    expect(getWorkMapRunAt()).toBe(200);
    expect(getWorkMapCache()).toBe(cachedBefore);
    expect(adoptIfNewer({ map: mapAt(300) } as WorkMapGetBody)).toBe(true);
    expect(getWorkMapRunAt()).toBe(300);
    expect(getWorkMapCache()?.runAt).toBe(300);
    setWorkMapRunAt(null);
    expect(adoptIfNewer({ map: mapAt(40) } as WorkMapGetBody)).toBe(false);
  });

  // Fix round 1 (PR 942, lifecycle 1/2): the card asks for the map of the run
  // the listing holds NOW, so a run that moved while a GET was out is fetched
  // in its turn instead of leaving the series card for the rest of the view.
  test("headCardMap: a run that moves during the GET is fetched on the next ask", async () => {
    setWorkMapRunAt(910);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    gets = [];
    globalThis.fetch = (async (input: unknown) => {
      gets.push(String(input));
      if (gets.length === 1) await held;
      return Response.json({ map: mapAt(gets.length === 1 ? 910 : 911), organizable: true });
    }) as unknown as typeof fetch;
    let landed = 0;
    expect(headCardMap(withWiki, () => landed++)).toBeNull();
    expect(gets).toHaveLength(1);
    setWorkMapRunAt(911);
    release();
    await settle();
    await settle();
    expect(landed).toBe(1);
    // The run moved: the 910 answer is not 911's map, so the card asks again.
    expect(headCardMap(withWiki, () => landed++)).toBeNull();
    expect(gets).toHaveLength(2);
    await settle();
    await settle();
    expect(headCardMap(withWiki, () => landed++)?.runAtMs).toBe(911);
    expect(gets).toHaveLength(2);
  });

  test("headCardMap: a failed run is not asked again, and no run asks nothing", async () => {
    setWorkMapRunAt(null);
    serve(() => new Response("boom", { status: 500 }));
    expect(headCardMap(withWiki, () => {})).toBeNull();
    expect(gets).toHaveLength(0);
    setWorkMapRunAt(920);
    expect(headCardMap(withWiki, () => {})).toBeNull();
    await settle();
    await settle();
    expect(getRailMapFailedAt()).toBe(920);
    expect(headCardMap(withWiki, () => {})).toBeNull();
    expect(gets).toHaveLength(1);
  });

  const earlier = (page: string) => ({ version: 1, entries: [{ id: "old", name: "Old", state: "quiet", oneLine: "", pages: [{ id: page, role: "plan", source: "map" }] }], edges: [] });
  const TWO_PAGES = [...PAGES, { relPath: "plans/b.mdx", name: "b", title: "B", type: "plan" }] as unknown as WikiListing[];

  test("the earlier list's time moving alone fetches again and redraws from the new list", async () => {
    let body: object = { map: mapAt(1000), earlierAt: 5, earlier: earlier("plans/b.mdx") };
    serve(() => Response.json(body));
    let repaints = 0;
    const ask = () => railEffortsIndex(1, TWO_PAGES, withWiki, () => repaints++);
    setWorkMapRunAt(1000, 5);
    expect(ask()).toBeNull();
    await settle();
    await settle();
    expect(ask()).not.toBeNull();
    expect([...railEarlierNow(TWO_PAGES)!.earlier.keys()]).toEqual(["plans/b.mdx"]);
    expect(gets).toHaveLength(1);
    body = { map: mapAt(1000), earlierAt: 6 };
    setWorkMapRunAt(1000, 6);
    // The last list stays drawn until the new one is here.
    expect(ask()).not.toBeNull();
    expect([...railEarlierNow(TWO_PAGES)!.earlier.keys()]).toEqual(["plans/b.mdx"]);
    await settle();
    await settle();
    expect(ask()).not.toBeNull();
    expect(railEarlierNow(TWO_PAGES)).toBeNull();
    expect([gets.length, repaints]).toEqual([2, 2]);
  });

  test("a preview's time moving alone fetches again: it comes, and it goes", async () => {
    const sent = [{ id: "moss", name: "Moss", oneLine: "", isNew: true, pages: [{ id: "plans/b.mdx", role: "plan" }], from: [] }];
    let body: object = { map: mapAt(1050), earlierAt: 5, earlier: earlier("plans/none.mdx") };
    serve(() => Response.json(body));
    const at = async (previewAt: number | null, next: object) => {
      body = next;
      setWorkMapRunAt(1050, 5, previewAt);
      railEffortsIndex(1, TWO_PAGES, withWiki, () => {});
      await settle();
      await settle();
      expect(railEffortsIndex(1, TWO_PAGES, withWiki, () => {})).not.toBeNull();
      return railPreviewNow(TWO_PAGES)?.efforts.map((e) => [e.effort.id, e.isNew, [...e.effort.roles.keys()]]) ?? null;
    };
    expect(await at(null, body)).toBeNull();
    expect(await at(7, { ...body, previewAt: 7, earlierPreview: { efforts: sent } })).toEqual([["moss", true, ["plans/b.mdx"]]]);
    expect(await at(8, { ...body, previewAt: 8, earlierPreview: { efforts: [{ ...sent[0], id: "reed" }] } })).toEqual([["reed", true, ["plans/b.mdx"]]]);
    expect(await at(null, { map: mapAt(1050), earlierAt: 5, earlier: earlier("plans/none.mdx") })).toBeNull();
    expect(gets).toHaveLength(4);
    // The same for a map the card's ↻ brought.
    expect(adoptIfNewer({ map: mapAt(1060), earlierAt: 5, previewAt: 9, earlierPreview: { efforts: sent } } as unknown as WorkMapGetBody)).toBe(true);
    expect(getWorkMapPreviewAt()).toBe(9);
    railEffortsIndex(1, TWO_PAGES, withWiki, () => {});
    expect(railPreviewNow(TWO_PAGES)?.totals).toEqual({ created: 1, gets: 0, pages: 1 });
    expect(gets).toHaveLength(4);
  });

  describe("while the GET for a moved preview time runs", () => {
    const body = (runAt: number, id: string) => ({ map: mapAt(runAt), earlierAt: 5, earlier: earlier("plans/none.mdx"), earlierPreview: { efforts: [{ id, name: id, oneLine: "", isNew: true, pages: [{ id: "plans/b.mdx", role: "plan" }], from: [] }] } });
    const drawn = () => railPreviewNow(TWO_PAGES)?.efforts.map((e) => e.effort.id) ?? null;
    /** The wiki at `runAt` with a preview `one` on screen, and every GET after it held. */
    async function onScreen(runAt: number) {
      const held: { resolve: (r: Response) => void; reject: (e: Error) => void }[] = [];
      let repaints = 0;
      serve(() => Response.json(body(runAt, "one")));
      setWorkMapRunAt(runAt, 5, 1);
      const ask = (pages = TWO_PAGES) => railEffortsIndex(1, pages, withWiki, () => repaints++);
      ask();
      await settle();
      await settle();
      expect([ask() !== null, drawn()]).toEqual([true, ["one"]]);
      repaints = 0;
      gets = [];
      globalThis.fetch = ((input: unknown) => (gets.push(String(input)), new Promise<Response>((resolve, reject) => held.push({ resolve, reject })))) as unknown as typeof fetch;
      const answer = async (i: number, r: Response) => (held[i]!.resolve(r), await settle(), await settle());
      const reject = async (i: number) => (held[i]!.reject(new Error("network down")), await settle(), await settle());
      const refresh = () => retryFailedMap(withWiki, () => repaints++);
      return { ask, answer, reject, refresh, repaints: () => repaints };
    }

    test("the last body of the run stays drawn, over the listing as it is now; then one repaint from the new one", async () => {
      const s = await onScreen(2000);
      setWorkMapRunAt(2000, 5, 2);
      expect(s.ask()).not.toBeNull();
      expect(drawn()).toEqual(["one"]);
      expect(s.ask([...TWO_PAGES, { relPath: "plans/a/c.mdx", name: "c", title: "C", type: "plan" } as unknown as WikiListing])!.get("plans/a/c.mdx")?.id).toBe("a");
      s.ask();
      expect([gets.length, s.repaints()]).toEqual([1, 0]);
      await s.answer(0, Response.json(body(2000, "two")));
      expect(s.repaints()).toBe(1);
      expect([s.ask() !== null, drawn(), gets.length]).toEqual([true, ["two"], 1]);
    });

    test("a second edit: the first answer is dropped unpainted, the second is drawn, two GETs in all", async () => {
      const s = await onScreen(2100);
      setWorkMapRunAt(2100, 5, 2);
      s.ask();
      setWorkMapRunAt(2100, 5, 3);
      s.ask();
      await s.answer(0, Response.json(body(2100, "two")));
      s.ask();
      expect([drawn(), gets.length, s.repaints()]).toEqual([["one"], 2, 0]);
      await s.answer(1, Response.json(body(2100, "three")));
      s.ask();
      expect([drawn(), gets.length, s.repaints()]).toEqual([["three"], 2, 1]);
    });

    test("a GET that fails leaves the last body drawn and is not sent again until a time moves", async () => {
      for (const [runAt, fail] of [[2200, () => new Response("{}", { status: 500 })], [2250, () => Response.json({ map: null })]] as const) {
        const s = await onScreen(runAt);
        setWorkMapRunAt(runAt, 5, 2);
        s.ask();
        await s.answer(0, fail());
        expect(s.ask()).not.toBeNull();
        s.ask();
        expect([drawn(), gets.length, s.repaints()]).toEqual([["one"], 1, 1]);
        setWorkMapRunAt(runAt, 5, 3);
        s.ask();
        expect(gets).toHaveLength(2);
        await s.answer(1, Response.json(body(runAt, "three")));
        s.ask();
        expect(drawn()).toEqual(["three"]);
      }
    });

    test("after a failed GET each listing refresh asks once, a repaint never; the one that lands repaints once", async () => {
      const s = await onScreen(2500);
      setWorkMapRunAt(2500, 5, 2);
      s.ask();
      // Nothing has failed yet: a refresh joins no second GET.
      s.refresh();
      expect(gets).toHaveLength(1);
      await s.reject(0);
      const before = s.repaints();
      s.refresh();
      s.ask();
      s.refresh();
      s.ask();
      expect(gets).toHaveLength(2);
      await s.answer(1, new Response("{}", { status: 500 }));
      s.ask();
      s.ask();
      expect([gets.length, drawn()]).toEqual([2, ["one"]]);
      s.refresh();
      expect(gets).toHaveLength(3);
      const asked = s.repaints();
      expect(asked - before).toBeLessThanOrEqual(1);
      await s.answer(2, Response.json(body(2500, "two")));
      expect(s.repaints()).toBe(asked + 1);
      s.ask();
      for (let i = 0; i < 3; i++) s.refresh();
      expect([gets.length, drawn(), s.repaints()]).toEqual([3, ["two"], asked + 1]);
    });

    test("when another reader of the map filled the cache after the failure, a refresh draws that with no GET, once", async () => {
      const s = await onScreen(2600);
      setWorkMapRunAt(2600, 5, 2);
      s.ask();
      await s.reject(0);
      const page = workMapFetchFor(2600, withWiki);
      await s.answer(1, Response.json(body(2600, "two")));
      await page;
      const before = s.repaints();
      s.refresh();
      s.refresh();
      expect([gets.length, s.repaints() - before]).toEqual([2, 1]);
      s.ask();
      expect(drawn()).toEqual(["two"]);
    });

    test("a refresh sends nothing with no body of the run drawn, with no map, or when the times moved since the failure", async () => {
      const s = await onScreen(2700);
      setWorkMapRunAt(2701, 5, 1);
      expect(s.ask()).toBeNull();
      await s.reject(0);
      s.refresh();
      setWorkMapRunAt(null);
      s.refresh();
      expect(gets).toHaveLength(1);
      setWorkMapRunAt(2700, 5, 2);
      s.ask();
      await s.reject(1);
      setWorkMapRunAt(2700, 5, 3);
      s.refresh();
      // The repaint that shows the moved listing asks.
      expect(gets).toHaveLength(2);
    });

    test("a GET that rejects once its times are left repaints nothing and latches nothing", async () => {
      const s = await onScreen(2800);
      setWorkMapRunAt(2800, 5, 2);
      s.ask();
      setWorkMapRunAt(2800, 5, 3);
      s.ask();
      await s.reject(0);
      expect([s.repaints(), getRailMapFailedAt(), gets.length]).toEqual([0, null, 2]);
      await s.answer(1, Response.json(body(2800, "three")));
      s.ask();
      expect([drawn(), s.repaints()]).toEqual([["three"], 1]);
    });

    test("stories that were saved fetch the map again on the same run", async () => {
      const s = await onScreen(3100);
      setWorkMapRunAt(3100, 5, 1, false, 40);
      s.ask();
      expect(gets).toHaveLength(1);
      await s.answer(0, Response.json(body(3100, "told")));
      s.ask();
      expect([drawn(), gets.length, s.repaints()]).toEqual([["told"], 1, 1]);
      // A map from the card's ↻ brings its own time.
      expect(adoptIfNewer({ ...body(3101, "adopted"), storiesAt: 41 } as unknown as WorkMapGetBody)).toBe(true);
      expect(getWorkMapStoriesAt()).toBe(41);
    });

    test("a moved run draws nothing of the old one, and a map from the card's ↻ wins over a GET still out", async () => {
      const s = await onScreen(2300);
      setWorkMapRunAt(2301, 5, 1);
      expect(s.ask()).toBeNull();
      expect([drawn(), railEarlierNow(TWO_PAGES)]).toEqual([null, null]);
      expect(adoptIfNewer({ ...body(2302, "adopted"), previewAt: 4 } as unknown as WorkMapGetBody)).toBe(true);
      s.ask();
      await s.answer(0, Response.json(body(2301, "late")));
      s.ask();
      expect([drawn(), gets.length, s.repaints()]).toEqual([["adopted"], 1, 0]);
    });

    test("the head card keeps its map of that run, and the effort page gets the new body", async () => {
      const s = await onScreen(2400);
      setWorkMapRunAt(2400, 5, 2);
      expect(headCardMap(withWiki, () => {})?.runAtMs).toBe(2400);
      const page = workMapFetchFor(2400, withWiki);
      expect(gets).toHaveLength(1);
      await s.answer(0, Response.json(body(2400, "two")));
      expect((await page).body).toMatchObject({ earlierPreview: { efforts: [{ id: "two" }] } });
    });
  });

  test("a failed GET latches for those two times: the earlier time moving tries again", async () => {
    serve(() => new Response("{}", { status: 500 }));
    setWorkMapRunAt(1100, 5);
    railEffortsIndex(1, PAGES, withWiki, () => {});
    await settle();
    await settle();
    expect(getRailMapFailedAt()).toBe(1100);
    setWorkMapRunAt(1100, 6);
    expect(getRailMapFailedAt()).toBeNull();
    railEffortsIndex(1, PAGES, withWiki, () => {});
    expect(gets).toHaveLength(2);
    await settle();
    await settle();
  });

  test("a map adopted from the card's ↻ brings its own earlier time and list, with no second GET", () => {
    serve(() => new Response("{}", { status: 500 }));
    setWorkMapRunAt(1200, 5);
    expect(adoptIfNewer({ map: mapAt(1300), earlierAt: 9, earlier: earlier("plans/b.mdx") } as unknown as WorkMapGetBody)).toBe(true);
    expect([getWorkMapRunAt(), getWorkMapEarlierAt()]).toEqual([1300, 9]);
    expect(railEffortsIndex(1, TWO_PAGES, withWiki, () => {})).not.toBeNull();
    expect(railEarlierNow(TWO_PAGES)!.earlier.get("plans/b.mdx")?.id).toBe("old");
    expect(gets).toEqual([]);
    // One with no list clears the time it replaces.
    expect(adoptIfNewer({ map: mapAt(1400) } as WorkMapGetBody)).toBe(true);
    expect(getWorkMapEarlierAt()).toBeNull();
  });
});

describe("the slim marker (rail tabs slice 5)", () => {
  test("a slim listing fetches GET /api/wiki/efforts; a full one the work-map GET; the flag keys the cache", async () => {
    serve(() => new Response(JSON.stringify({ map: mapAt(5000) }), { status: 200 }));
    setWorkMapRunAt(5000, 7, null, true);
    expect(getWorkMapSlim()).toBe(true);
    railEffortsIndex(1, PAGES, withWiki, () => {});
    await settle();
    await settle();
    expect(gets).toEqual(["/api/wiki/efforts?wiki=w"]);
    expect(railEffortsIndex(1, PAGES, withWiki, () => {})?.get("plans/a.mdx")?.id).toBe("a");
    // The same times without the flag are another map: fetched again, from the work-map GET.
    setWorkMapRunAt(5000, 7, null, false);
    expect(railEffortsIndex(1, PAGES, withWiki, () => {})).toBeNull();
    await settle();
    await settle();
    expect(gets).toEqual(["/api/wiki/efforts?wiki=w", "/api/wiki/work-map?wiki=w"]);
  });

  // PR 1030 fix round 1: a publish filters the file anew, so the efforts' pages
  // change while the run time stays and only `earlierAt` (the file's time) moves.
  const withPage = (runAt: number, page: string) => {
    const m = mapAt(runAt) as unknown as { efforts: { pages: { id: string }[] }[] };
    m.efforts[0]!.pages = [{ id: page, role: "plan" } as never];
    return m as unknown as NonNullable<WorkMapGetBody["map"]>;
  };
  /** The head card at `earlierAt` 7, then at 8 with the same run; what it returns at 8. */
  async function headCardAcrossPublish(runAt: number, slim: boolean) {
    let map = withPage(runAt, "plans/a.mdx");
    serve(() => Response.json({ map, earlierAt: 7 }));
    setWorkMapRunAt(runAt, 7, null, slim);
    let landed = 0;
    expect(headCardMap(withWiki, () => landed++)).toBeNull();
    await settle();
    await settle();
    const before = headCardMap(withWiki, () => landed++);
    expect(before?.efforts[0]?.pages.map((p) => p.id)).toEqual(["plans/a.mdx"]);
    map = withPage(runAt, "plans/b.mdx");
    setWorkMapRunAt(runAt, 8, null, slim);
    const after = headCardMap(withWiki, () => landed++);
    const getsAtSwitch = gets.length;
    await settle();
    await settle();
    return { before, after, getsAtSwitch, landed, later: headCardMap(withWiki, () => landed++) };
  }

  test("slim: a head card never draws the body of the file's earlier time; it waits for the new GET, then draws it", async () => {
    const r = await headCardAcrossPublish(7000, true);
    expect(r.after).toBeNull();
    expect(r.getsAtSwitch).toBe(2);
    expect(r.landed).toBe(2);
    expect(r.later?.efforts[0]?.pages.map((p) => p.id)).toEqual(["plans/b.mdx"]);
  });

  test("laptop, the same sequence without the flag: the head card keeps the run's body, a step behind, and sends no GET", async () => {
    const r = await headCardAcrossPublish(7100, false);
    expect(r.after).toBe(r.before);
    expect(r.getsAtSwitch).toBe(1);
    expect(r.landed).toBe(1);
  });

  test("the flag survives adoptIfNewer, and every call that sets the times at once sets it", () => {
    setWorkMapRunAt(6000, 8, null, true);
    expect(adoptIfNewer({ map: mapAt(6100), earlierAt: 9 } as WorkMapGetBody)).toBe(true);
    expect([getWorkMapRunAt(), getWorkMapEarlierAt(), getWorkMapSlim()]).toEqual([6100, 9, true]);
    expect(getWorkMapCache()?.slim).toBe(true);
    // A listing refetch that brings the marker again keeps it; one without it clears it.
    setWorkMapRunAt(6100, 9, null, true);
    expect(getWorkMapSlim()).toBe(true);
    setWorkMapRunAt(6100, 9);
    expect(getWorkMapSlim()).toBe(false);
    // No run: never slim.
    setWorkMapRunAt(null, null, null, true);
    expect(getWorkMapSlim()).toBe(false);
  });
});
