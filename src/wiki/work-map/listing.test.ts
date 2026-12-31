import { afterEach, describe, expect, test } from "bun:test";
import { rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { __resetWorkMapListingCacheForTest, effortsListingField, pageMapListingField, workMapListingField, workMapRunAt } from "./listing.ts";
import { WORK_MAP_VERSION } from "./schema.ts";
import { testTempDir } from "../../test/temp-dir.ts";

function mapText(runAtMs: number): string {
  return JSON.stringify({
    version: WORK_MAP_VERSION,
    wiki: "w",
    runAtMs,
    model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "",
    needsYou: [],
    themes: [],
    efforts: [],
    loose: [],
  });
}

let root = "";
afterEach(async () => {
  __resetWorkMapListingCacheForTest();
  if (root) await rm(root, { recursive: true, force: true });
});

test("the page map's field is there with the file and only then", async () => {
  root = await testTempDir("page-map-listing-");
  expect(await pageMapListingField(root)).toEqual({});
  await writeFile(path.join(root, ".page-map.json"), "{}");
  expect([await pageMapListingField(root), await pageMapListingField(undefined)]).toEqual([{ pageMap: true }, {}]);
});

describe("workMapRunAt", () => {
  test("absent file: no field", async () => {
    root = await testTempDir("muninn-wm-listing-");
    expect(await workMapListingField(root)).toEqual({});
  });

  test("a valid map: its runAt; a rewrite with a new mtime shows at once", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const file = path.join(root, ".work-map.json");
    await writeFile(file, mapText(1000));
    await utimes(file, 1, 1);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 1000 } });
    await writeFile(file, mapText(2000));
    await utimes(file, 2, 2);
    expect(await workMapRunAt(root)).toBe(2000);
  });

  test("an unchanged stat answers from the cache", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const file = path.join(root, ".work-map.json");
    await writeFile(file, mapText(1000));
    expect(await workMapRunAt(root)).toBe(1000);
    expect(await workMapRunAt(root)).toBe(1000);
  });

  test("a same-size rewrite with a preserved mtime still shows (in place, and renamed over)", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const file = path.join(root, ".work-map.json");
    await writeFile(file, mapText(1000));
    await utimes(file, 5, 5);
    expect(await workMapRunAt(root)).toBe(1000);
    await Bun.sleep(5);
    await writeFile(file, mapText(9000));
    await utimes(file, 5, 5);
    expect(await workMapRunAt(root)).toBe(9000);
    const tmp = path.join(root, "next.json");
    await writeFile(tmp, mapText(7000));
    await utimes(tmp, 5, 5);
    await rename(tmp, file);
    expect(await workMapRunAt(root)).toBe(7000);
  });

  test("an unreadable map: no field", async () => {
    root = await testTempDir("muninn-wm-listing-");
    await writeFile(path.join(root, ".work-map.json"), "{not json");
    expect(await workMapListingField(root)).toEqual({});
  });

  test("a work map's field carries the earlier list's time, moved by a write of that list alone; its copy answers when the list is gone", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const put = async (name: string, text: string, at: number) => {
      await writeFile(path.join(root, name), text);
      await utimes(path.join(root, name), at, at);
    };
    await put(".work-map.json", mapText(5151), 5);
    await put(".work-map-earlier.copy.json", "{}", 8);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151, earlierAt: 8000 } });
    await put(".work-map-earlier.json", "{}", 7);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151, earlierAt: 7000 } });
    await put(".work-map-earlier.json", "{ }", 9);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151, earlierAt: 9000 } });
  });

  test("a preview's time is a field of its own: written, edited and deleted, also when the list is the newer file", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const put = async (name: string, at: number) => {
      await writeFile(path.join(root, name), "{}");
      await utimes(path.join(root, name), at, at);
    };
    await writeFile(path.join(root, ".work-map.json"), mapText(5151));
    await put(".work-map-earlier.json", 9);
    for (const at of [3, 4]) {
      await put(".work-map-preview.json", at);
      expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151, earlierAt: 9000, previewAt: at * 1000 } });
    }
    await rm(path.join(root, ".work-map-preview.json"));
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151, earlierAt: 9000 } });
  });

  test("a themes map advertises its runAt; a work map still parses unchanged", async () => {
    root = await testTempDir("muninn-wm-listing-");
    const file = path.join(root, ".work-map.json");
    const themes = {
      version: 1,
      kind: "themes",
      wiki: "kb",
      runAtMs: 4242,
      model: "m",
      coverage: { activeSources: 0, hubs: 0, driftHubs: 0, placed: 0, digestChars: 0, windowDays: 28, warnings: [] },
      summary: "",
      needsYou: [],
      themes: [],
      efforts: [],
      retired: [],
      loose: [],
    };
    await writeFile(file, JSON.stringify(themes));
    await writeFile(path.join(root, ".work-map-earlier.json"), "{}");
    // Fix round 2 batch 1: a themes map names its kind, so the rail's words
    // need no map GET; a work map's field stays `{runAt}` exactly.
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 4242, kind: "themes" } });
    const stories = path.join(root, ".theme-stories.json");
    await writeFile(stories, "{}");
    await utimes(stories, 7, 7);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 4242, kind: "themes", storiesAt: 7000 } });
    // A work map has no stories, whatever lies beside it.
    await writeFile(path.join(root, ".work-map.json"), mapText(5000));
    expect((await workMapListingField(root)).workMap).not.toHaveProperty("storiesAt");
    await rm(path.join(root, ".work-map-earlier.json"));
    await writeFile(file, JSON.stringify({ ...themes, kind: "other" }));
    await utimes(file, 9, 9);
    expect(await workMapRunAt(root)).toBeNull();
    await writeFile(file, mapText(5151));
    await utimes(file, 11, 11);
    expect(await workMapRunAt(root)).toBe(5151);
    expect(await workMapListingField(root)).toEqual({ workMap: { runAt: 5151 } });
  });
});

describe("effortsListingField (the read slice, rail tabs slice 5)", () => {
  const efforts = (runAtMs: number) =>
    JSON.stringify({ version: 1, runAtMs, placed: "2026-01-02", efforts: [{ id: "a", name: "A", state: "active", pages: [{ id: "plans/a.mdx", role: "plan" }] }], earlier: { entries: [], edges: [] } });
  const AREAS = {
    version: 1, kind: "areas", runAtMs: 77, windows: { logDays: 45, jiraDays: 60 }, workWiki: { name: "w", runAtMs: 1 },
    snapshotAt: "2026-01-01T06:00:00Z", areas: [], wholeWiki: [], unplaced: [], pageJira: {}, warnings: [],
  };

  test("a file that parses is the slim marker, its runAt and its mtime, beside a work map the slice does not read", async () => {
    root = await testTempDir("muninn-wm-efforts-");
    await writeFile(path.join(root, ".work-map.json"), mapText(1000));
    const file = path.join(root, ".efforts.json");
    await writeFile(file, efforts(3000));
    await utimes(file, 20, 20);
    expect(await effortsListingField(root)).toEqual({ workMap: { runAt: 3000, earlierAt: 20_000, slim: true } });
    // A new upload moves the mtime, and the marker with it.
    await writeFile(file, efforts(3000));
    await utimes(file, 30, 30);
    expect(await effortsListingField(root)).toEqual({ workMap: { runAt: 3000, earlierAt: 30_000, slim: true } });
  });

  test("an areas map wins; no file, or one that does not parse, is no marker", async () => {
    root = await testTempDir("muninn-wm-efforts-");
    expect(await effortsListingField(root)).toEqual({});
    expect(await effortsListingField(undefined)).toEqual({});
    const file = path.join(root, ".efforts.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(efforts(5)), extra: 1 }));
    expect(await effortsListingField(root)).toEqual({});
    await writeFile(file, efforts(5));
    await utimes(file, 40, 40);
    expect(await effortsListingField(root)).toEqual({ workMap: { runAt: 5, earlierAt: 40_000, slim: true } });
    await writeFile(path.join(root, ".work-map.json"), JSON.stringify(AREAS));
    expect(await effortsListingField(root)).toEqual({ workMap: { runAt: 77, kind: "areas" } });
  });
});
