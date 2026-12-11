/**
 * The hub-draft client state (plan `muninn-theme-map-hub-drafts`, P2, fix
 * round 1): what a refusal carries into the job's note, and which `hubDrafts`
 * wins when the tab read several. `fetch` is stubbed per test and restored.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { currentHubDrafts, hubDraftJobs, onHubDraftChange, startHubDraft } from "./wiki-hub-draft-state.ts";
import { getWorkMap } from "./wiki-work-map-cache.ts";

const RUN_AT = 1_700_000_000_000;
const realFetch = globalThis.fetch;
const withWiki = (url: string) => `http://test.local${url}${url.includes("?") ? "&" : "?"}wiki=jarvis`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Answer the POST with `post`, and each work-map GET with the next body of `gets`. */
function stubFetch(post: () => Response, gets: unknown[]): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/wiki/work-map/draft-hub")) return post();
    if (url.includes("/api/wiki/work-map")) return json(gets.shift() ?? gets[gets.length - 1]);
    throw new Error("unexpected fetch " + url);
  }) as typeof fetch;
}

/** Start a draft for `key` and wait for its job to settle. */
async function settle(key: string): Promise<void> {
  const done = new Promise<void>((resolve) => {
    const off = onHubDraftChange(() => {
      if (hubDraftJobs().get(key)?.phase === "message") {
        off();
        resolve();
      }
    });
  });
  startHubDraft(key, withWiki);
  await done;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("hub-draft state (fix round 1)", () => {
  test("a 409 that names the gate card holding the target keeps its proposal id on the note (finding 2)", async () => {
    stubFetch(() => json({ error: "concepts/G.md is held by another Gardener card (lint): accept or dismiss it first.", proposalId: "p-held" }, 409), [{ map: { runAtMs: RUN_AT }, hubDrafts: {} }]);
    await settle("gap|Held");
    expect(hubDraftJobs().get("gap|Held")).toMatchObject({ phase: "message", tone: "warn", proposalId: "p-held" });
  });

  test("a 409 that names the page the gap already is keeps the page on the note (finding 2)", async () => {
    stubFetch(() => json({ error: '"G" is already the page concepts/G.md', page: "concepts/G.md" }, 409), [{ map: { runAtMs: RUN_AT }, hubDrafts: {} }]);
    await settle("gap|Paged");
    expect(hubDraftJobs().get("gap|Paged")).toMatchObject({ phase: "message", page: "concepts/G.md" });
  });

  test("a GET read after a job's own re-read wins over it (finding 3)", async () => {
    const waiting = { "hub:concepts/H.md": { proposalId: "p1", drifted: false } };
    // The job's re-read sees the row waiting; the reader then settles it in
    // the gate, and a later GET for the same run no longer has it.
    stubFetch(() => json({ error: "x" }, 409), [{ map: { runAtMs: RUN_AT }, hubDrafts: waiting }, { map: { runAtMs: RUN_AT }, hubDrafts: {} }]);
    await settle("hub:concepts/H.md");
    expect(currentHubDrafts(RUN_AT, undefined)).toEqual(waiting);
    const later = await getWorkMap(withWiki);
    expect(currentHubDrafts(RUN_AT, later.body?.hubDrafts)).toEqual({});
  });

  test("after a draft, coming back to the tab reads the rows again and repaints (finding 3)", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const g = globalThis as { document?: unknown };
    g.document = doc;
    try {
      stubFetch(() => json({ error: "x" }, 409), [{ map: { runAtMs: RUN_AT }, hubDrafts: { "gap|Back": { proposalId: "p2", drifted: false } } }, { map: { runAtMs: RUN_AT }, hubDrafts: {} }]);
      await settle("gap|Back");
      expect(currentHubDrafts(RUN_AT, undefined)).toEqual({ "gap|Back": { proposalId: "p2", drifted: false } });
      const repainted = new Promise<void>((resolve) => {
        const off = onHubDraftChange(() => {
          off();
          resolve();
        });
      });
      doc.dispatchEvent(new Event("visibilitychange"));
      await Promise.race([repainted, Bun.sleep(1_000)]);
      expect(currentHubDrafts(RUN_AT, undefined)).toEqual({});
    } finally {
      delete g.document;
    }
  });
});
