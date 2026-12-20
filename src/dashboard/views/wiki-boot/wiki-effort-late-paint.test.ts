/**
 * The effort page (`wiki-effort-controller.ts`) when its map GET lands after
 * the listing moved (PR 1030 fix round 1): on the pod the listing marker is
 * `workMap: {runAt, earlierAt, slim: true}` and the map comes from
 * `GET /api/wiki/efforts`, a file with no activity, confidence, theme or
 * organize time. A body from that route is never painted as a full map, and a
 * slim GET whose listing times are gone paints nothing over what the newer
 * listing painted. The same sequence without the flag (the laptop) is pinned
 * as it was. Synthetic wiki, efforts and pages only.
 *
 * Own process: it installs happy-dom's globals and mocks the rail controller
 * (`renderList`, which needs the shell's ports), so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { EffortDeps } from "../components/wiki-effort-controller.ts";

type Ctl = typeof import("../components/wiki-effort-controller.ts");
type State = typeof import("../components/wiki-shell-state.ts");
let ctl: Ctl;
let state: State;

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;

const RUN = Date.UTC(2026, 11, 18, 5, 0);
const NOW = Date.UTC(2026, 11, 20, 12, 0);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

/** Each map GET, held until the test answers it. */
const gets: { url: string; answer: (r: Response) => void }[] = [];
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

const wrap = () => document.getElementById("articleWrap")!;
const pane = () => wrap().textContent + " " + document.getElementById("connBody")!.textContent;
/** Every text a slim body must never print (the brief's list). */
const MADE_UP = ["confidence", "No theme", "in no theme", "Related efforts", "Activity, last 28 days", "From the work map organized"];
const NO_MAP = "This wiki has no work map, so it has no effort pages.";

let body: unknown;
const deps: EffortDeps = {
  WIKI: () => "demo-pod",
  allPages: () => [{ relPath: "plans/harbour.mdx", name: "harbour", title: "Harbour", type: "plan", mtimeMs: NOW - 3_600_000 }] as never,
  filters: { q: "", domain: "", folder: "", type: "", tag: "", status: "", followups: "", waiting: "", project: "", jira: "" } as EffortDeps["filters"],
  workMapThemes: () => false,
  withWiki: (u) => `${u}?wiki=demo-pod`,
  pageUrlByRelPath: (rel) => `/wiki?wiki=demo-pod&relPath=${encodeURIComponent(rel)}`,
  currentStartUrl: () => "/wiki?wiki=demo-pod",
  applyPendingPages: () => {},
};

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=demo-pod" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    return new Promise<Response>((resolve) => gets.push({ url, answer: resolve }));
  }) as typeof fetch;
  const rail = await import("../components/wiki-rail-controller.ts");
  mock.module("../components/wiki-rail-controller.ts", () => ({ ...rail, renderList: () => {} }));
  const { effortsGetBody } = await import("../../../wiki/work-map/efforts-file.ts");
  body = effortsGetBody("demo-pod", {
    version: 1,
    runAtMs: RUN,
    placed: "2026-12-10",
    efforts: [{ id: "harbour", name: "Harbour work", state: "active", pages: [{ id: "plans/harbour.mdx", role: "plan" }] }],
    earlier: { entries: [], edges: [] },
  }, NOW - 3_600_000);
  state = await import("../components/wiki-shell-state.ts");
  ctl = await import("../components/wiki-effort-controller.ts");
  ctl.initEffort(deps);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  state.setWorkMapRunAt(null);
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

beforeEach(() => {
  gets.length = 0;
  document.body.innerHTML = '<div id="articleWrap"></div><div id="connBody"></div>';
});

/** Open the effort page with its map GET in flight, then a listing with no
 *  marker lands and the page repaints from it; then the old GET answers. */
async function lateAfterMarkerCleared(slim: boolean, runAt: number): Promise<void> {
  state.setWorkMapRunAt(runAt, 7, null, slim);
  ctl.renderEffort("harbour");
  expect(gets.map((x) => x.url)).toEqual([slim ? "/api/wiki/efforts?wiki=demo-pod" : "/api/wiki/work-map?wiki=demo-pod"]);
  state.setWorkMapRunAt(null);
  ctl.refreshEffortFromListing();
  expect(wrap().textContent).toContain(NO_MAP);
  gets[0]!.answer(json(body));
  await settle();
}

test("slim: a GET that lands after the marker cleared paints none of the made-up texts over «no work map»", async () => {
  await lateAfterMarkerCleared(true, RUN);
  for (const text of MADE_UP) expect(pane()).not.toContain(text);
  expect(wrap().textContent).toContain(NO_MAP);
  expect(wrap().querySelector("#wikiEffortPage")?.getAttribute("data-effort-status")).toBe("no-map");
});

test("slim: a GET that lands after the listing turned to a full map never paints its body as a full map", async () => {
  state.setWorkMapRunAt(RUN + 1, 7, null, true);
  ctl.renderEffort("harbour");
  expect(gets).toHaveLength(1);
  // The listing now holds a full map of another run: the page asks the work-map route.
  state.setWorkMapRunAt(RUN + 2, null, null, false);
  ctl.refreshEffortFromListing();
  expect(gets.map((x) => x.url)).toEqual(["/api/wiki/efforts?wiki=demo-pod", "/api/wiki/work-map?wiki=demo-pod"]);
  gets[0]!.answer(json(body));
  await settle();
  for (const text of MADE_UP) expect(pane()).not.toContain(text);
});

test("slim: a full map's GET that lands after the listing turned slim paints nothing over the slim page", async () => {
  state.setWorkMapRunAt(RUN + 5, null, null, false);
  ctl.renderEffort("harbour");
  state.setWorkMapRunAt(RUN + 6, 7, null, true);
  ctl.refreshEffortFromListing();
  expect(gets.map((x) => x.url)).toEqual(["/api/wiki/work-map?wiki=demo-pod", "/api/wiki/efforts?wiki=demo-pod"]);
  gets[0]!.answer(json(body));
  await settle();
  for (const text of MADE_UP) expect(pane()).not.toContain(text);
  expect(wrap().querySelector("#wikiEffortPage")?.getAttribute("data-effort-status")).toBe("loading");
});

test("slim: a GET that lands while its times still hold paints the slim body, with none of the made-up texts", async () => {
  state.setWorkMapRunAt(RUN + 3, 7, null, true);
  ctl.renderEffort("harbour");
  gets[0]!.answer(json(body));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
  for (const text of MADE_UP) expect(pane()).not.toContain(text);
});

test("laptop, the same sequence without the flag: the late body paints as it did at 682b34a9", async () => {
  await lateAfterMarkerCleared(false, RUN + 4);
  expect(wrap().textContent).not.toContain(NO_MAP);
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
  expect(pane()).toContain("From the work map organized");
});
