/**
 * The /wiki reader's C5 controllers driven through the booted shell: the
 * article tools and the right pane (`wiki-article-controller.ts`) and the
 * series editor (`wiki-series-controller.ts`). The shell is imported and booted
 * once in a happy-dom window over the server-rendered /wiki page, opened on a
 * page with neighbours, Related work rows, an issue row and a series, so every
 * port member these tests lean on is read through the real `articleDeps()` and
 * `seriesDeps()`. Last, on a listing that carries a work map: the shell's
 * `onStruckMoved`, which redraws the counts beside the Your work card.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own in every chain, like
 * `wiki-shell-boot.test.ts` beside it. That file owns the import-effect window
 * and the listener-order pin; this one only drives behaviour.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { localDay } from "../../../wiki/core/wiki-filter.ts";
import { WORK_MAP_VERSION } from "../../../wiki/work-map/schema.ts";

const g = globalThis as unknown as Record<string, unknown>;

/** Never copied over: globalThis's own identity, the two value-literals, and
 *  `console`, which stays Bun's so test output keeps working. */
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();

function installWindow(w: GlobalWindow): void {
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(w))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === w ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
}

function restoreGlobals(): void {
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
  for (const k of ["__WIKI_NAME__", "__WIKI_ROOT__", "__WIKI_FIND_SELF__", "__WIKI_FIND_ROWS__"]) delete g[k];
}

// ── The fixture: a.md (open) and b.md form the series `trip`; c.md links to a.md ──
const NOW = Date.now();
const DAY = 86_400_000;
const page = (relPath: string, title: string, extra: Record<string, unknown> = {}) => ({
  relPath,
  name: relPath.replace(/\.md$/, ""),
  title,
  type: "concept",
  domain: "ai",
  tags: [],
  aliases: [],
  linkCount: 1,
  backlinkCount: 1,
  updated: new Date(NOW - DAY).toISOString().slice(0, 10),
  ...extra,
});
/** What the listing and the page route serve now; the series write changes them. */
const pages: Record<string, ReturnType<typeof page>> = {
  "a.md": page("a.md", "Alpha", { series: "trip" }),
  "b.md": page("b.md", "Beta", { series: "trip" }),
  "c.md": page("c.md", "Gamma"),
  // An explainer: its breadcrumb renders from the listing BEFORE its page
  // fetch, the window the outgoing-titles case below needs.
  // Worked and updated on one (local) day, so D9 drops its «upd» (F6 below).
  "d.html": page("d.html", "Delta", { name: "d", type: "explainer", workedMs: NOW - DAY, updated: localDay(new Date(NOW - DAY)) }),
  // A markdown page the wiki types `explainer`: it opens through `loadExplainer`
  // yet takes series writes (`canEditSeriesPage` tests the extension).
  "e.md": page("e.md", "Epsilon", { type: "explainer", series: "solo" }),
  // A page whose provenance load the test holds, and one whose load fails.
  "p.md": page("p.md", "Pi"),
  "f.md": page("f.md", "Phi"),
};
/** Each page's raw-bytes hash; a series write moves the written page's. */
const hashes: Record<string, string> = { "a.md": "h-a", "b.md": "h-b", "c.md": "h-c", "d.html": "h-d", "e.md": "h-e", "p.md": "h-p", "f.md": "h-f" };
/** Set while a case expects no series write at all: a write sent anyway is
 *  answered 409 and changes nothing, so that case's failure stays its own. */
let refuseSeriesWrites = false;
/** Pages whose series write answers `locked` until taken out; `writes` still land for the others. */
const lockedPages = new Set<string>();
const LOCKED = "The wiki's git repository waits for a person: unmerged paths (log.md)";
/** What `POST /api/wiki/stale/apply` answers. */
let staleApplyAnswer: Record<string, unknown> = {};
/** A page whose first `/api/wiki/page` answer waits until the test releases
 *  it; later reads of it (a series base read) answer at once. */
let heldPage: { rel: string; gate: Promise<void>; release: () => void; taken?: boolean } | null = null;
function holdPage(rel: string): void {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  heldPage = { rel, gate, release };
}
/** p.md's provenance answer waits until the test releases it. */
let releaseProv: (() => void) | null = null;
const provGate = new Promise<void>((r) => (releaseProv = r));
const listing = () => ({
  pages: Object.values(pages),
  scannedAt: NOW,
  jira: { "DEMO-1": 1 },
  trackers: [{ id: "jira", label: "Jira" }],
  // The wiki's own type label, so the Connections heading proves `typeLabel()`.
  types: { order: ["concept"], labels: { concept: "Ideas" } },
  // A Norwegian wiki whose ledger covers pages: an explainer's head dates (F6).
  language: "no",
  workedCoverage: { matched: 1, asOfMs: NOW },
  ...(mapRun ? { workMap: { runAt: mapRun } } : {}),
});
/** The run of the work map the listing carries; 0: none. */
let mapRun = 0;
const STEPS = [{ title: "Merge tools #4" }, { title: "Paint the shed" }].map((n) => ({ ...n, kind: "decision", why: "", action: "", pages: ["c.md"], effort: "tools" }));
const workMap = () => ({
  version: WORK_MAP_VERSION,
  wiki: "w",
  runAtMs: mapRun,
  model: "m",
  coverage: { sessionsSinceMs: mapRun - 8 * DAY, sessionsAsOfMs: mapRun, touchWindowDays: 28, activePages: 1, threads: 1, logEntries: 1, logEntriesInWindow: 1, digestChars: 1, warnings: [] },
  summary: "s",
  needsYou: STEPS,
  themes: [],
  efforts: [{ id: "tools", name: "Tools", aliases: [], oneLine: "", state: "active", pages: [{ id: "c.md", role: "plan" }], why: "", confidence: 1, next: "", related: [], daily: [] }],
  loose: [],
});
/** GitHub says the first step's PR is merged. */
const CHECKS = { at: 1, checked: 1, compared: 0, unchecked: 0, unlinked: 0, skipped: 0, contradictions: [], prs: {}, needs: [{ kind: "decision", title: "Merge tools #4", pr: 4, state: "MERGED", mergedAt: "2026-12-01T10:00:00Z", asksForIt: true, repo: "o/r" }], uncheckedRows: [], unlinkedRows: [] };
/** The GitHub check's answer, held until a test gives it. */
let giveChecks: (() => void) | null = null;
const ISSUE = { tracker: "jira", key: "DEMO-1", url: "", field: "jira", relations: ["mention"], pageCount: 1, planPages: [] };

const fetched: { method: string; url: string; body?: string }[] = [];

async function stubFetch(input: unknown, init?: { method?: string; body?: string }): Promise<unknown> {
  const raw = String(input);
  const method = init?.method ?? "GET";
  fetched.push({ method, url: raw, body: init?.body });
  const url = new URL(raw, "http://localhost:3011");
  let body: unknown = {};
  if (url.pathname === "/api/wiki/pages") body = listing();
  else if (url.pathname === "/api/wiki/work-map") body = { map: workMap(), organizable: true };
  else if (url.pathname === "/api/wiki/work-map/checks") {
    await new Promise<void>((r) => (giveChecks = r));
    body = CHECKS;
  }
  else if (url.pathname === "/api/wiki/page/provenance") {
    await provGate;
    const issue = { ...ISSUE, relations: ["declared"] };
    body = { provenance: { sessions: [], ghosts: [], handoffs: [], stampable: true, jira: [], issues: [issue], prs: [], merges: [], totalCost: 0, costedSessions: 0 } };
  } else if (url.pathname === "/api/wiki/page" && url.searchParams.get("relPath") === "f.md") {
    body = { error: "Page not found: f.md" };
  } else if (url.pathname === "/api/wiki/page") {
    const rel = url.searchParams.get("relPath") ?? "a.md";
    // Read before any hold, as the server reads the file before it answers.
    const hashAtRead = hashes[rel];
    if (heldPage?.rel === rel && !heldPage.taken) {
      heldPage.taken = true;
      await heldPage.gate;
    }
    const meta = pages[rel] ?? pages["a.md"]!;
    body = {
      meta,
      html: `<h1>${meta.title}</h1><p>Body.</p>`,
      outgoing: rel === "a.md" ? [pages["b.md"]] : [],
      backlinks: rel === "a.md" ? [pages["c.md"]] : [],
      related: rel === "a.md" ? [{ ...pages["b.md"]!, why: "links to", strength: 2 }, { ...pages["c.md"]!, why: "linked from", strength: 1 }] : [],
      issueRows: rel === "a.md" ? [ISSUE] : undefined,
      issueStampable: true,
      hash: hashAtRead,
      ...(rel === "p.md" ? { provenancePending: true, outgoing: [pages["b.md"]] } : {}),
    };
  } else if (url.pathname === "/api/wiki/series" && method === "POST" && refuseSeriesWrites) {
    const R = g.Response as typeof Response;
    return new R(JSON.stringify({ error: "refused by the test" }), { status: 409, headers: { "content-type": "application/json" } });
  } else if (url.pathname === "/api/wiki/stale/apply") {
    body = staleApplyAnswer;
  } else if (url.pathname === "/api/wiki/series" && method === "POST" && lockedPages.has((JSON.parse(init!.body!) as { relPath: string }).relPath)) {
    const R = g.Response as typeof Response;
    return new R(JSON.stringify({ error: LOCKED, locked: true }), { status: 409, headers: { "content-type": "application/json" } });
  } else if (url.pathname === "/api/wiki/series" && method === "POST") {
    const write = JSON.parse(init!.body!) as { relPath: string; series: string | null; seriesLabel?: string | null };
    const p = pages[write.relPath]! as { series?: string; seriesLabel?: string };
    if (write.series === null) delete p.series;
    else p.series = write.series;
    if (write.seriesLabel) p.seriesLabel = write.seriesLabel;
    hashes[write.relPath] = hashes[write.relPath] + "+";
    body = { hash: hashes[write.relPath], written: true };
  }
  const R = g.Response as typeof Response;
  return new R(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => (g.setTimeout as typeof setTimeout)(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

let win: GlobalWindow;
let handle: { dispose(): void };
let orderKey: string;
const doc = () => g.document as Document;
const connBody = () => doc().getElementById("connBody")!;
const seriesMenu = () => doc().getElementById("wikiSeriesMenu");
const key = (k: string) => {
  const KE = g.KeyboardEvent as typeof KeyboardEvent;
  (doc().activeElement ?? doc().body).dispatchEvent(new KE("keydown", { key: k, bubbles: true, cancelable: true }));
};

beforeAll(async () => {
  const { renderWikiPage } = await import("../wiki-page.ts");
  const html = (await renderWikiPage({ wikis: ["w"], selected: "w", wikiRoot: "/tmp/w" })).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
  win = new GlobalWindow({
    url: "http://localhost:3011/wiki?wiki=w&relPath=a.md",
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, navigation: { disableMainFrameNavigation: true } },
  });
  win.document.write(html);
  installWindow(win);
  Object.assign(g, { __WIKI_NAME__: "w", __WIKI_ROOT__: "/tmp/w", __WIKI_FIND_SELF__: "w", __WIKI_FIND_ROWS__: "w" });
  g.fetch = stubFetch;
  // The order this reader picked on an earlier visit: `initArticle` reads it in boot().
  orderKey = (await import("../components/wiki-recents.ts")).relatedOrderKey("w");
  (g.localStorage as Storage).setItem(orderKey, "newest");
  const { boot } = await import("../components/wiki-browser.ts");
  handle = boot();
  await until(() => !!doc().querySelector("#articleWrap h1") && !!connBody().querySelector(".wiki-related"), "the article and its Connections");
}, 30_000);

afterAll(async () => {
  handle?.dispose();
  await win?.happyDOM.abort();
  win?.close();
  restoreGlobals();
});

describe("the series editor (wiki-series-controller.ts)", () => {
  const editBtn = () => doc().querySelector<HTMLElement>('#articleWrap [data-series-edit="a.md"]');

  const seriesPosts = () => fetched.filter((f) => f.method === "POST" && f.url === "/api/wiki/series");
  const menuNote = () => seriesMenu()?.querySelector(".wiki-series-menu-msg")?.textContent ?? "";

  test("the open page changed on disk after it loaded: Remove is refused at the click and nothing is written", async () => {
    // Preconditions: no write yet, and the page still answers its load-time hash.
    expect(seriesPosts().length).toBe(0);
    expect(hashes["a.md"]).toBe("h-a");
    // Somebody else edits a.md: the menu's fresh base read now differs from the
    // hash `openPageAtLoad()` reports for the page as loaded.
    hashes["a.md"] = "h-a-edited";
    refuseSeriesWrites = true;
    try {
      editBtn()!.click();
      seriesMenu()!.querySelector<HTMLElement>('[data-series-cmd="remove"]')!.click();
      await until(() => menuNote().includes("changed since you opened it"), "the refusal note");
      expect(menuNote()).toBe("a.md changed since you opened it — reload it; nothing written");
      expect(seriesPosts().length).toBe(0);
      key("Escape");
      expect(seriesMenu() === null).toBe(true);
    } finally {
      // On failure too: the cases below need a.md unedited and the menu closed.
      hashes["a.md"] = "h-a";
      refuseSeriesWrites = false;
      if (seriesMenu()) key("Escape");
    }
  });

  test("Rename writes through the poster boot built, with the open page's base unchanged since load", async () => {
    // Counted from here, so a write the case above let through is not this one's.
    const before = seriesPosts().length;
    editBtn()!.click();
    const form = seriesMenu()!.querySelector<HTMLFormElement>('[data-series-form="label"]')!;
    form.querySelector<HTMLInputElement>("[data-series-input]")!.value = "Trip";
    const SE = g.SubmitEvent as typeof SubmitEvent;
    form.dispatchEvent(new SE("submit", { bubbles: true, cancelable: true }));
    await until(() => seriesPosts().length === before + 1 && seriesMenu() === null, "the rename to write and close the menu");
    // `initSeries` built the poster for this wiki; the fresh base equals the load-time hash.
    expect(JSON.parse(seriesPosts()[before]!.body!)).toEqual({ wiki: "w", relPath: "a.md", series: "trip", seriesLabel: "Trip", baseHash: "h-a" });
  });

  test("a `locked` answer shows the server's reason, and the same menu can write once it is over, also after a first write landed", async () => {
    // The head moves from a.md to b.md: two writes, the second one refused.
    const before = seriesPosts().length;
    const hash = hashes["a.md"]!;
    lockedPages.add("a.md");
    editBtn()!.click();
    const move = () => seriesMenu()!.querySelector<HTMLElement>('[data-series-cmd="head"][data-series-arg="b.md"]')!;
    move().click();
    await until(() => seriesPosts().length === before + 1 && !/Saving/.test(menuNote()), "the first refusal");
    expect(menuNote()).toBe(LOCKED);
    lockedPages.delete("a.md");
    lockedPages.add("b.md");
    move().click();
    await until(() => seriesPosts().length > before + 1 && !/Saving/.test(menuNote()), "the second refusal");
    expect([menuNote(), hashes["a.md"]]).toEqual([LOCKED, hash + "+"]);
    lockedPages.clear();
    move().click();
    await until(() => seriesMenu() === null || /changed/.test(menuNote()), "the move to land");
    expect(seriesMenu() === null).toBe(true);
    const sent = seriesPosts().slice(before).map((p) => JSON.parse(p.body!) as { relPath: string; baseHash: string });
    expect(sent.map((p) => [p.relPath, p.baseHash])).toEqual([["a.md", hash], ["a.md", hash], ["b.md", "h-b"], ["a.md", hash + "+"], ["b.md", "h-b"]]);
    // As the cases below expect them.
    hashes["a.md"] = hash;
    hashes["b.md"] = "h-b";
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="a.md"]')!.click();
    await until(() => (fetched.at(-1)?.url ?? "").length > 0 && !!editBtn() && connBody().textContent !== "Henter …", "a.md again");
  });

  test("a second write from the same page goes through: its own first write's answer became the load-time hash", async () => {
    // The rename moved a.md to "h-a+" on disk. Only `adoptOwnSeriesHashes` makes
    // the open page's load-time hash follow, or this verb is refused like the first.
    expect(hashes["a.md"]).toBe("h-a+");
    const before = seriesPosts().length;
    editBtn()!.click();
    const remove = seriesMenu()!.querySelector<HTMLElement>('[data-series-cmd="remove"]')!;
    expect(!!remove).toBe(true);
    const listingsBefore = fetched.filter((f) => f.url.startsWith("/api/wiki/pages")).length;
    remove.click();
    await until(() => seriesPosts().length === before + 1 || menuNote().includes("changed since"), "the remove to answer");
    expect(menuNote()).toBe("");
    await until(() => seriesMenu() === null, "the menu to close after the write");
    expect(JSON.parse(seriesPosts()[before]!.body!)).toEqual({ wiki: "w", relPath: "a.md", series: null, baseHash: "h-a+" });
    expect(fetched.filter((f) => f.url.startsWith("/api/wiki/pages?refresh=1")).length).toBeGreaterThan(0);
    expect(fetched.filter((f) => f.url.startsWith("/api/wiki/pages")).length).toBeGreaterThan(listingsBefore);
    // The page left the series: `repaintHeadCard` dropped the card and its opener.
    expect(doc().querySelector("#articleWrap .wiki-series-head") === null).toBe(true);
    expect(editBtn() === null).toBe(true);
  });
});

describe("an explainer-typed markdown page (loadExplainer)", () => {
  const seriesPosts = () => fetched.filter((f) => f.method === "POST" && f.url === "/api/wiki/series");
  const menuNote = () => seriesMenu()?.querySelector(".wiki-series-menu-msg")?.textContent ?? "";
  const edit = () => doc().querySelector<HTMLElement>('#articleWrap [data-series-edit="e.md"]');
  /** A markdown page first: its load leaves its hash as the open page's. */
  async function openAlpha(): Promise<void> {
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="a.md"]')!.click();
    await until(() => doc().querySelector("#articleWrap h1")?.textContent === "Alpha", "a.md");
    await until(() => !!connBody().querySelector(".wiki-related"), "a.md's connections");
  }

  test("its payload's hash becomes the load-time hash: an edit on disk after it loaded is refused", async () => {
    await openAlpha();
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="e.md"]')!.click();
    await until(() => !!edit(), "e.md's series head");
    await until(() => fetched.some((f) => f.url.includes("/api/wiki/page?relPath=e.md")) && connBody().textContent !== "Henter …", "e.md's page payload");
    const before = seriesPosts().length;
    hashes["e.md"] = "h-e-edited";
    refuseSeriesWrites = true;
    try {
      edit()!.click();
      seriesMenu()!.querySelector<HTMLElement>('[data-series-cmd="remove"]')!.click();
      await until(() => seriesPosts().length > before || menuNote().includes("changed since"), "the refusal");
      expect(menuNote()).toBe("e.md changed since you opened it — reload it; nothing written");
      expect(seriesPosts().length).toBe(before);
    } finally {
      hashes["e.md"] = "h-e";
      refuseSeriesWrites = false;
      if (seriesMenu()) key("Escape");
    }
  });

  test("before its payload lands, the previous page's hash does not stand for it, and the late payload does not undo the reader's own write", async () => {
    await openAlpha();
    // The series head renders from the listing; the page payload is held, so
    // only the clear at the switch keeps a.md's hash from being compared.
    holdPage("e.md");
    const SE = g.SubmitEvent as typeof SubmitEvent;
    try {
      doc().querySelector<HTMLElement>('#wikiList [data-relpath="e.md"]')!.click();
      await until(() => !!edit(), "e.md's series head");
      expect(connBody().textContent).toBe("Henter …");
      const before = seriesPosts().length;
      edit()!.click();
      const form = seriesMenu()!.querySelector<HTMLFormElement>('[data-series-form="label"]')!;
      form.querySelector<HTMLInputElement>("[data-series-input]")!.value = "Solo";
      form.dispatchEvent(new SE("submit", { bubbles: true, cancelable: true }));
      await until(() => seriesPosts().length === before + 1 || menuNote().includes("changed since"), "the rename to answer");
      expect(menuNote()).toBe("");
      expect(JSON.parse(seriesPosts()[before]!.body!)).toEqual({ wiki: "w", relPath: "e.md", series: "solo", seriesLabel: "Solo", baseHash: "h-e" });
      await until(() => seriesMenu() === null, "the menu to close after the write");
      // The held payload carries the hash read BEFORE that write; it lands now
      // and must not replace the one the write answered.
      heldPage!.release();
      await until(() => connBody().textContent !== "Henter …", "e.md's late payload");
      edit()!.click();
      seriesMenu()!.querySelector<HTMLElement>('[data-series-cmd="remove"]')!.click();
      await until(() => seriesPosts().length === before + 2 || menuNote().includes("changed since"), "the remove to answer");
      expect(menuNote()).toBe("");
      expect(JSON.parse(seriesPosts()[before + 1]!.body!)).toEqual({ wiki: "w", relPath: "e.md", series: null, baseHash: "h-e+" });
    } finally {
      heldPage?.release();
      heldPage = null;
      if (seriesMenu()) key("Escape");
      // The fixture as the file starts it, for a case added after this one;
      // reset before the wait, so a wait that times out cannot skip it.
      Object.assign(pages["e.md"]!, { series: "solo" });
      delete (pages["e.md"] as { seriesLabel?: string }).seriesLabel;
      hashes["e.md"] = "h-e";
      await until(() => connBody().textContent !== "Henter …", "e.md's payload to settle");
    }
  });
});

// F6 on #964: an explainer's head is built in the wiki's language, so D9's
// date title on a Norwegian wiki is Norwegian, as on an article.
describe("an explainer's head dates (loadExplainer)", () => {
  test("on a `no` wiki the dropped «upd» title is Norwegian", async () => {
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="d.html"]')!.click();
    await until(() => !!doc().querySelector("#articleWrap iframe.wiki-explainer-frame"), "the explainer frame");
    const span = doc().querySelector<HTMLElement>("#articleWrap .wiki-article-head .wiki-dates")!;
    const day = localDay(new Date(NOW - DAY));
    expect(span.getAttribute("data-head-dates")).toBe("no");
    expect(span.getAttribute("title")).toBe(`oppdatert ${day} · jobbet med ${day}`);
  });
});

// F1 on #970: a failed load keeps the previous page as the open one, so its
// provenance answer passed every guard and wrote back into the cleared panel.
describe("a failed page load retires the previous page's provenance load", () => {
  test("p.md's late provenance answer writes no Issues section or mini-graph after f.md fails", async () => {
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="p.md"]')!.click();
    await until(() => doc().querySelector("#articleWrap h1")?.textContent === "Pi", "p.md");
    await until(() => fetched.some((f) => f.url.includes("/api/wiki/page/provenance?relPath=p.md")), "p.md's provenance load");
    doc().querySelector<HTMLElement>('#wikiList [data-relpath="f.md"]')!.click();
    await until(() => connBody().textContent === "Koblingene kan ikke vises.", "f.md's failed load");
    releaseProv!();
    // Several macrotasks for the late answer to land and (wrongly) write.
    for (let i = 0; i < 10; i++) await new Promise((r) => (g.setTimeout as typeof setTimeout)(r, 5));
    // Compared as booleans: a failed element match prints the whole DOM.
    expect(connBody().querySelector("#wikiConnIssues") === null).toBe(true);
    expect(connBody().querySelector(".wiki-mini-graph") === null).toBe(true);
    expect(connBody().textContent).toBe("Koblingene kan ikke vises.");
  });
});

test("a Stale fix that was written but not committed says what git waits for, not «by hand»", async () => {
  const { loadStale, postStaleFix } = await import("../components/wiki-stale-controller.ts");
  staleApplyAnswer = { ok: true, page: "a.md", line: 1, fixed: 1, committed: false, commitReason: "git-operation", commitDetail: "unmerged paths (log.md)", uncommitted: true };
  loadStale("a.md");
  const btn = doc().createElement("button");
  for (const [k, v] of Object.entries({ "data-stale-page": "a.md", "data-kind": "passage", "data-linking": "b.md", "data-old": "x" })) btn.setAttribute(k, v);
  await postStaleFix(btn, "apply");
  expect(doc().querySelector("#staleBody [data-stale-notice]")!.textContent).toBe(
    "Applied to a.md. The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done.",
  );
});

describe("the GitHub check answers after the reader left the start view", () => {
  const moves = () => doc().querySelector('#wikiList [data-effort="tools"] .wiki-effort-moves')?.textContent;
  const items = (sel: string) => doc().querySelectorAll(`#articleWrap ${sel}`).length;
  let ahead = 0;
  /** The start view on a map of a run no answer was given for, with the check still out. */
  async function startWithMap(run: number): Promise<void> {
    doc().querySelector<HTMLElement>(".wiki-bc-wiki")!.click();
    await until(() => !!doc().getElementById("wikiWorkCard"), "the start view");
    mapRun = run;
    giveChecks = null;
    const real = Date.now;
    // Past the listing's refetch throttle, also after the case before.
    const at = real() + (ahead += 3_600_000);
    Date.now = () => at;
    try {
      const E = g.Event as typeof Event;
      window.dispatchEvent(new E("focus"));
    } finally {
      Date.now = real;
    }
    await until(() => !!giveChecks && moves() === "✋ 2", "the map, and the check asked for");
  }

  for (const [i, [what, go, counted]] of (
    [
      ["an open page's head card", () => doc().querySelector<HTMLElement>('#wikiList [data-relpath="c.md"]')!.click(), ".wiki-effort-card [data-need]"],
      ["an open effort page", () => doc().querySelector<HTMLElement>('#wikiWorkCard [data-effort-link="tools"]')!.click(), ".wiki-ef-need"],
    ] as const
  ).entries())
    test(`the rail and ${what} drop the step it found done`, async () => {
      await startWithMap(NOW - 10_000 + i);
      go();
      await until(() => items(counted) === 2, `${what} with both steps`);
      expect(moves()).toBe("✋ 2");
      giveChecks!();
      await until(() => items(counted) === 1, `${what} without the step`);
      expect(moves()).toBe("✋ 1");
    });
});
