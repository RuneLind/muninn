/**
 * One summary row's open counts (slice R, D35): unknown never reads as
 * «nothing open». The route drives the happy paths in
 * `wiki-stale-fix-routes.test.ts`; the race this pins (the counts saw a
 * changed page, the buckets did not) has no route-level trigger.
 */
import { describe, expect, test } from "bun:test";
import type { LinkingPage } from "../../wiki/stale.ts";
import { staleRowOpen } from "./wiki-stale-row-open.ts";

const row = (relPath: string, bucket: LinkingPage["bucket"] = "toCheck") => ({ relPath, title: relPath, bucket, passages: [] }) as unknown as LinkingPage;
const verdicts = (m: Record<string, string>) => async () => new Map(Object.entries(m).map(([k, v]) => [k, { verdict: v }]));

describe("staleRowOpen", () => {
  test("buckets that read null leave the whole To check unchecked and unknown, never 0", async () => {
    const o = await staleRowOpen(2, { buckets: async () => null, verdicts: verdicts({}) });
    expect(o).toMatchObject({ toCheck: 2, unchecked: 2, outOfDate: 0, passagesUnknown: true });
  });

  test("counts by verdict; a bucket count the rows do not cover counts as unchecked", async () => {
    const linking = [row("a.md"), row("b.md"), row("c.md"), row("old.md", "changedSince")];
    const o = await staleRowOpen(3, { buckets: async () => ({ relPath: "hub.md", linking }), verdicts: verdicts({ "a.md": "stale", "b.md": "true" }) });
    expect(o).toEqual({ toCheck: 3, unchecked: 1, outOfDate: 1, settled: 1 });
    // The counts saw 4 To-check pages, the rows hold 3: the fourth is unchecked.
    const floor = await staleRowOpen(4, { buckets: async () => ({ relPath: "hub.md", linking }), verdicts: verdicts({ "a.md": "stale", "b.md": "true", "c.md": "true" }) });
    expect(floor).toEqual({ toCheck: 4, unchecked: 1, outOfDate: 1, settled: 2 });
  });

  test("fixed pages leave the bucket; a failing read is unknown", async () => {
    const linking = [row("a.md"), row("b.md")];
    const fixed = await staleRowOpen(2, { buckets: async () => ({ relPath: "hub.md", linking }), fixed: async () => new Set(["a.md"]), verdicts: verdicts({}) });
    expect(fixed).toEqual({ toCheck: 1, unchecked: 1, outOfDate: 0, settled: 0 });
    const down = await staleRowOpen(2, { buckets: async () => ({ relPath: "hub.md", linking }), verdicts: async () => Promise.reject(new Error("db down")) });
    expect(down).toMatchObject({ unchecked: 2, passagesUnknown: true });
    const thrown = await staleRowOpen(2, { buckets: async () => Promise.reject(new Error("x")), verdicts: verdicts({}) });
    expect(thrown).toMatchObject({ unchecked: 2, fixedUnknown: true, passagesUnknown: true });
  });
});
