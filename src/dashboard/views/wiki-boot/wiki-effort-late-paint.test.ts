/**
 * The effort page (`wiki-effort-controller.ts`) when its map GET lands after
 * the listing moved (PR 1030 fix round 1): on the pod the listing marker is
 * `workMap: {runAt, earlierAt, slim: true}` and the map comes from
 * `GET /api/wiki/efforts`, a file with no activity, confidence, theme or
 * organize time. A body from that route is never painted as a full map, and a
 * slim GET whose listing times are gone paints nothing over what the newer
 * listing painted. When that leaves the panes on loading, the newer GET ends
 * it: its body, or the error with Retry when it fails (fix round 2). Without
 * the flag (the laptop) the old GET may still end its own loading state, and
 * paints nothing after that either. Synthetic
 * wiki, efforts and pages only.
 *
 * Own process: it installs happy-dom's globals and mocks the rail controller
 * (`renderList`, which needs the shell's ports), so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { EffortDeps } from "../components/wiki-effort-controller.ts";
import { slimNeverInHtml } from "../../../test/slim-texts.ts";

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
const gets: { url: string; answer: (r: Response) => void; drop: () => void }[] = [];
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

const wrap = () => document.getElementById("articleWrap")!;
const pane = () => wrap().textContent + " " + document.getElementById("connBody")!.textContent;
/** Both panes as HTML, for the slim guard (it reads tooltips and spoken names too). */
const panesHtml = () => wrap().innerHTML + " " + document.getElementById("connBody")!.innerHTML;
/** Every text a slim body must never print (the brief's list). */
const MADE_UP = ["confidence", "No theme", "in no theme", "Related efforts", "Activity, last 28 days", "From the work map organized"];
const NO_MAP = "This wiki has no work map, so it has no effort pages.";
/** False after a slim GET failed or found an unreadable file: the marker exists
 *  only when the file parses, so efforts are published. */
const SAYS_NONE_PUBLISHED = /no published efforts|ingen publiserte/i;

let body: unknown;
let moved: unknown;
const fail = () => new Response("boom", { status: 500 });
const status = () => wrap().querySelector("#wikiEffortPage")?.getAttribute("data-effort-status") ?? null;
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
    return new Promise<Response>((resolve, reject) => gets.push({ url, answer: resolve, drop: () => reject(new TypeError("network down")) }));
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
  // The file after a publish at the same run: another name, so a test can tell
  // the old GET's body from the newer one's.
  moved = effortsGetBody("demo-pod", {
    version: 1,
    runAtMs: RUN,
    placed: "2026-12-10",
    efforts: [{ id: "harbour", name: "Harbour moved", state: "active", pages: [{ id: "plans/harbour.mdx", role: "plan" }] }],
    earlier: { entries: [], edges: [] },
  }, NOW - 1_800_000);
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

test("laptop, the same sequence without the flag: the late body paints nothing over «no work map» either", async () => {
  await lateAfterMarkerCleared(false, RUN + 4);
  expect(wrap().textContent).toContain(NO_MAP);
  expect(wrap().textContent).not.toContain("Harbour work");
});

test("laptop, the same publish without the flag: the old GET that fails after the newer body landed paints no error over it", async () => {
  publishWhileLoading(false, RUN + 61);
  gets[1]!.answer(json(moved));
  await settle();
  gets[0]!.answer(fail());
  await settle();
  expect(status()).toBeNull();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour moved");
});

/** Open the effort page with its map GET in flight; then a publish moves only
 *  the file's time at the same run (the pod's usual change) and the listing
 *  repaints the page, which sends a second GET in the background. */
function publishWhileLoading(slim: boolean, runAt: number): void {
  state.setWorkMapRunAt(runAt, 7, null, slim);
  ctl.renderEffort("harbour");
  expect(status()).toBe("loading");
  state.setWorkMapRunAt(runAt, 8, null, slim);
  ctl.refreshEffortFromListing();
  expect(gets).toHaveLength(2);
}
const hasRetry = () => wrap().querySelector("#wikiEffortRetry") !== null;
/** The slim error state: Retry, and neither pane claims no efforts are published. */
const expectSlimError = () => {
  expect(status()).toBe("error");
  expect(hasRetry()).toBe(true);
  expect(pane()).not.toMatch(SAYS_NONE_PUBLISHED);
};

test("slim, only the file's time moves: the old GET's body is not painted, the newer GET's is", async () => {
  publishWhileLoading(true, RUN + 50);
  gets[0]!.answer(json(body));
  await settle();
  expect(pane()).not.toContain("Harbour work");
  expect(status()).toBe("loading");
  gets[1]!.answer(json(moved));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour moved");
  expect(status()).toBeNull();
});

test("slim, only the file's time moves: the old GET lands, the newer one fails, the page shows the error with Retry", async () => {
  publishWhileLoading(true, RUN + 51);
  gets[0]!.answer(json(body));
  await settle();
  gets[1]!.answer(fail());
  await settle();
  expectSlimError();
  expect(pane()).not.toContain("Loading");
  expect(pane()).not.toContain("Harbour work");
});

test("slim: the newer GET fails before the old one lands: the error stays and the old body is not painted", async () => {
  publishWhileLoading(true, RUN + 52);
  gets[1]!.answer(fail());
  await settle();
  expect(status()).toBe("error");
  gets[0]!.answer(json(body));
  await settle();
  expectSlimError();
  expect(pane()).not.toContain("Harbour work");
});

test("slim: both GETs fail: the error with Retry", async () => {
  publishWhileLoading(true, RUN + 53);
  gets[0]!.answer(fail());
  await settle();
  expect(status()).toBe("loading");
  gets[1]!.answer(fail());
  await settle();
  expectSlimError();
});

test("slim: the old GET fails, the newer one lands: the newer body", async () => {
  publishWhileLoading(true, RUN + 54);
  gets[0]!.answer(fail());
  await settle();
  gets[1]!.answer(json(moved));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour moved");
});

test("slim: a body on screen when the newer GET starts stays when that GET fails", async () => {
  state.setWorkMapRunAt(RUN + 55, 7, null, true);
  ctl.renderEffort("harbour");
  gets[0]!.answer(json(body));
  await settle();
  state.setWorkMapRunAt(RUN + 55, 8, null, true);
  ctl.refreshEffortFromListing();
  expect(gets).toHaveLength(2);
  gets[1]!.answer(fail());
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
  expect(status()).toBeNull();
});

for (const [how, end] of [
  ["answers 500", (x: (typeof gets)[number]) => x.answer(fail())],
  // A fetch that rejects (no network) skips `then` and reaches the catch.
  ["has no network", (x: (typeof gets)[number]) => x.drop()],
] as const) {
  test(`slim: a GET that ${how} after the marker cleared paints no error over «no work map»`, async () => {
    state.setWorkMapRunAt(RUN + (how === "has no network" ? 58 : 56), 7, null, true);
    ctl.renderEffort("harbour");
    state.setWorkMapRunAt(null);
    ctl.refreshEffortFromListing();
    expect(status()).toBe("no-map");
    end(gets[0]!);
    await settle();
    expect(status()).toBe("no-map");
    expect(wrap().textContent).toContain(NO_MAP);
  });
}

test("slim: the newer GET has no network after the old one landed: the error with Retry", async () => {
  publishWhileLoading(true, RUN + 59);
  gets[0]!.answer(json(body));
  await settle();
  gets[1]!.drop();
  await settle();
  expectSlimError();
  expect(pane()).not.toContain("Harbour work");
});

test("laptop, the same publish without the flag: the newer GET fails first, the page stays loading until the old GET paints", async () => {
  publishWhileLoading(false, RUN + 60);
  gets[1]!.answer(fail());
  await settle();
  expect(status()).toBe("loading");
  gets[0]!.answer(json(body));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
});

test("laptop, the same publish without the flag: the old GET's body paints and stays when the newer GET fails", async () => {
  publishWhileLoading(false, RUN + 57);
  gets[0]!.answer(json(body));
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
  gets[1]!.answer(fail());
  await settle();
  expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
  expect(status()).toBeNull();
});

// ── Who ends the loading state (the follow-up from PR 1030) ───────────
/** The navigation's GET is in flight with the marker `from`; the listing turns
 *  to `to` at another run and the page repaints, sending the newer GET. */
function flipWhileLoading(from: boolean, to: boolean, runAt: number): void {
  state.setWorkMapRunAt(runAt, from ? 7 : null, null, from);
  ctl.renderEffort("harbour");
  expect(status()).toBe("loading");
  // The loading panes name no work map on a slim marker.
  if (from) expect(slimNeverInHtml(panesHtml())).toEqual([]);
  state.setWorkMapRunAt(runAt + 1, to ? 7 : null, null, to);
  ctl.refreshEffortFromListing();
  const route = (slim: boolean) => (slim ? "/api/wiki/efforts?wiki=demo-pod" : "/api/wiki/work-map?wiki=demo-pod");
  expect(gets.map((x) => x.url)).toEqual([route(from), route(to)]);
}

test("slim → full: the full GET fails and the old slim GET was dropped: the error with Retry, not loading", async () => {
  flipWhileLoading(true, false, RUN + 100);
  gets[0]!.answer(json(body));
  await settle();
  gets[1]!.answer(fail());
  await settle();
  expect(status()).toBe("error");
  expect(hasRetry()).toBe(true);
  expect(pane()).not.toContain("Loading");
});

type End = "ok" | "fail" | "drop";
const endWith = (x: (typeof gets)[number], how: End) => (how === "ok" ? x.answer(json(body)) : how === "fail" ? x.answer(fail()) : x.drop());

/** Every flip of the marker and every same-kind move of the times, each
 *  outcome of the newer GET and of the older one, in both orders. */
let flipRun = RUN + 200;
for (const [from, to] of [[true, false], [false, true], [true, true], [false, false]] as const) {
  for (const newer of ["ok", "fail", "drop"] as const) {
    for (const older of ["ok", "fail", "drop"] as const) {
      for (const order of ["older first", "newer first"] as const) {
        const name = `${from ? "slim" : "full"} → ${to ? "slim" : "full"}: newer GET ${newer}, older GET ${older}, ${order}`;
        test(`no path stays on loading: ${name}`, async () => {
          flipRun += 10;
          flipWhileLoading(from, to, flipRun);
          const steps: [number, End][] = order === "older first" ? [[0, older], [1, newer]] : [[1, newer], [0, older]];
          for (const [i, how] of steps) {
            endWith(gets[i]!, how);
            await settle();
          }
          expect(status()).not.toBe("loading");
          expect(pane()).not.toContain("Loading");
          // Only on the laptop can the older GET end the loading state, and it is
          // dropped there too once the newer one has painted; anywhere a slim
          // marker is involved the newer GET decides.
          if (from || to) {
            if (newer === "ok") expect(wrap().querySelector("h1")?.textContent).toContain("Harbour work");
            else expect(status()).toBe("error");
          }
          // Every end state on a slim marker, the error with Retry included.
          if (to) expect(slimNeverInHtml(panesHtml())).toEqual([]);
          if (to && newer !== "ok") expectSlimError();
        });
      }
    }
  }
}

// The efforts route answers `map: null` when the file went between the
// listing and the GET, with `mapError` when it does not parse.
test("slim, the GET finds no file: both panes say no efforts are published, which is then true", async () => {
  state.setWorkMapRunAt(RUN + 900, 7, null, true);
  ctl.renderEffort("harbour");
  gets[0]!.answer(json({ map: null }));
  await settle();
  expect(status()).toBe("no-map");
  expect(wrap().textContent).toContain("This wiki has no published efforts, so it has no effort pages.");
  expect(document.getElementById("connBody")!.textContent).toContain("No published efforts.");
  expect(slimNeverInHtml(panesHtml())).toEqual([]);
});

test("slim, the GET finds an unreadable file: the efforts can't be read here, and neither pane says none are published", async () => {
  state.setWorkMapRunAt(RUN + 901, 7, null, true);
  ctl.renderEffort("harbour");
  gets[0]!.answer(json({ map: null, mapError: ".efforts.json could not be read" }));
  await settle();
  expect(status()).toBe("unreadable");
  expect(wrap().textContent).toContain("The published efforts can’t be read here.");
  expect(pane()).not.toMatch(SAYS_NONE_PUBLISHED);
  expect(pane()).not.toContain(".efforts.json");
  expect(slimNeverInHtml(panesHtml())).toEqual([]);
});
