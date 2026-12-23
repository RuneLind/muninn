/**
 * The two pure client functions the article view uses to turn a Vimeo
 * capture's timestamps into clicks into the video. The REAL
 * `sumArticleLibraryScript()` source is evaluated (the sum-submit-form idiom),
 * with only the one global its top level touches (`document`) stubbed, so a
 * change to the transform is tested as it ships, not as a copy.
 */
import { describe, expect, test } from "bun:test";
import { sumArticleLibraryScript } from "./sum-article-library.ts";
import { appendTranscriptSection } from "../../../youtube/frames.ts";
import { escHtml } from "./escape.ts";
import { parseHtml } from "../../../test/parsed-html.ts";

interface FakeAnchor {
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function anchor(href: string): FakeAnchor {
  return {
    attrs: { href },
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
  };
}

function load(): {
  linkVimeoTimestamps: (markdown: string, videoUrl: string) => string;
  vimeoVideoIdFromUrl: (url: unknown) => string | null;
  openVimeoLinksInNewTab: (container: { querySelectorAll(sel: string): FakeAnchor[] } | null, videoUrl: string) => void;
  splitTranscript: (markdown: string) => { body: string; transcript: string | null };
  renderArticleHtml: (cleaned: string) => string;
} {
  const ctx = { document: { addEventListener() {}, getElementById: () => null } };
  // renderMarkdown is the page's marked wrapper (sum-job-card.ts), a global
  // this script calls; a tagging stub is enough to see what went through it.
  return new Function(
    "ctx",
    `var document = ctx.document;\nvar renderMarkdown = function(t) { return '<md>' + t + '</md>'; };\n${sumArticleLibraryScript()}\n` +
      "return { linkVimeoTimestamps: linkVimeoTimestamps, vimeoVideoIdFromUrl: vimeoVideoIdFromUrl, openVimeoLinksInNewTab: openVimeoLinksInNewTab, splitTranscript: splitTranscript, renderArticleHtml: renderArticleHtml };",
  )(ctx);
}

describe("vimeoVideoIdFromUrl (client mirror)", () => {
  const { vimeoVideoIdFromUrl } = load();
  test("the two stored shapes resolve, hash suffix or not", () => {
    expect(vimeoVideoIdFromUrl("https://vimeo.com/1223444307")).toBe("1223444307");
    expect(vimeoVideoIdFromUrl("https://vimeo.com/1223444307/abcdef")).toBe("1223444307");
    expect(vimeoVideoIdFromUrl("https://player.vimeo.com/video/1223444307?h=x")).toBe("1223444307");
    expect(vimeoVideoIdFromUrl("http://www.vimeo.com/42#t=1s")).toBe("42");
  });
});

describe("linkVimeoTimestamps", () => {
  const { linkVimeoTimestamps } = load();
  const URL = "https://vimeo.com/1223444307";

  test("fenced code is left alone; an existing link is not re-wrapped", () => {
    const md = "See [00:01:00].\n```\nrun at [00:01:00]\n```\n~~~yaml\nat: [02:00]\n~~~\nalready [00:01:00](https://x) linked";
    const out = linkVimeoTimestamps(md, URL);
    expect(out).toContain("See [\\[00:01:00\\]](https://vimeo.com/1223444307#t=60s).");
    expect(out).toContain("```\nrun at [00:01:00]\n```");
    expect(out).toContain("~~~yaml\nat: [02:00]\n~~~");
    expect(out).toContain("already [00:01:00](https://x) linked");
  });

  test("fences are paired by their own marker — a ~~~ line inside a ``` block does not close it", () => {
    const md = "```\n~~~\n[02:00]\n```\n[03:00] after";
    const out = linkVimeoTimestamps(md, URL);
    expect(out).toContain("```\n~~~\n[02:00]\n```");
    expect(out).toContain("[\\[03:00\\]](https://vimeo.com/1223444307#t=180s) after");
    // And the mirror image.
    const md2 = "~~~\n```\n[02:00]\n~~~\n[03:00] after";
    expect(linkVimeoTimestamps(md2, URL)).toContain("~~~\n```\n[02:00]\n~~~\n[\\[03:00\\]]");
  });
});

describe("splitTranscript", () => {
  const { splitTranscript } = load();

  test("a Transcript heading inside a fence is content, not the split point", () => {
    const md = "Intro\n```\n## Transcript\nnot it\n```\n## Transcript\nreal";
    expect(splitTranscript(md)).toEqual({ body: "Intro\n```\n## Transcript\nnot it\n```", transcript: "real" });
  });

  test("a YouTube frames capture's own document folds here — the writer and this reader agree", () => {
    // The coupling, not a second fixture: `appendTranscriptSection` is what the
    // YouTube ingest body is built with, and this is what the article view does
    // with the document that comes back. Spelling the heading twice by hand
    // would let the two drift and pass.
    const doc = appendTranscriptSection(
      "### Key takeaways\n- a",
      "### [00:00:00]\nhello there\n\n### [00:02:00]\nmore words",
    );
    const parts = splitTranscript(doc.text);
    expect(parts.body.trim()).toBe("### Key takeaways\n- a");
    expect(parts.transcript).toContain("### [00:02:00]");
    // The summary half keeps no trace of the transcript.
    expect(parts.body).not.toContain("[00:00:00]");
  });
});

describe("fences shared by both transforms (mapProseLines)", () => {
  const { splitTranscript, linkVimeoTimestamps } = load();
  const url = "https://vimeo.com/123";

  test("a four-backtick fence showing a three-backtick block is ONE fence", () => {
    const md = "Intro\n````md\n```\n## Transcript\n[00:10]\n```\n````\nAfter [00:20]";
    expect(splitTranscript(md).transcript).toBeNull();
    const linked = linkVimeoTimestamps(md, url);
    expect(linked).toContain("\n[00:10]\n");
    expect(linked).toContain("[\\[00:20\\]](https://vimeo.com/123#t=20s)");
  });

  test("the FIRST Transcript heading wins", () => {
    expect(splitTranscript("a\n## Transcript\nb\n## Transcript\nc")).toEqual({ body: "a", transcript: "b\n## Transcript\nc" });
  });
});

/**
 * The `↻ Re-run ▾` menu, driven through the REAL script.
 *
 * A tiny fake DOM rather than a browser: what is worth pinning here is the
 * DECISIONS the client makes — which items it disables and why, what the copy
 * says, and the two guards that only fire on a race — and none of that needs
 * layout. The end-to-end behaviour is `e2e/summaries-rerun.spec.ts`.
 */

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  title: string;
  disabled: boolean;
  hidden: boolean;
  innerHTML: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  classes: Set<string>;
  classList: { add(c: string): void; remove(c: string): void; toggle(c: string, on?: boolean): void; contains(c: string): boolean };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: FakeNode): FakeNode;
  addEventListener(): void;
  focus(): void;
  querySelectorAll(sel: string): FakeNode[];
  contains(): boolean;
}

function fakeNode(tag: string): FakeNode {
  const classes = new Set<string>();
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    title: "",
    disabled: false,
    hidden: false,
    innerHTML: "",
    attrs: {},
    children: [],
    classes,
    classList: {
      add: (c) => void classes.add(c),
      remove: (c) => void classes.delete(c),
      toggle: (c, on) => void (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name] ?? null; },
    appendChild(child) {
      // `textContent = ''` is how the script empties the popup, so the children
      // list has to be cleared with it or every render would stack.
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    focus() {},
    querySelectorAll() { return []; },
    contains() { return false; },
  };
  return node;
}

interface RerunHarness {
  renderRerunMenu: (opts: Record<string, unknown>) => void;
  rerunSameLabel: (opts: Record<string, unknown>) => string;
  rerunPanelShows: (doc: unknown) => boolean;
  showRerunPrompt: () => void;
  startRerun: (extra: Record<string, unknown>) => void;
  resetRerunControl: (source: string) => void;
  setDoc: (doc: unknown) => void;
  setOpts: (opts: unknown) => void;
  menu: FakeNode;
  status: FakeNode;
  overlay: FakeNode;
  wrap: FakeNode;
  snapshots: unknown[];
  shownJobs: unknown[][];
  streams: string[];
}

function loadRerun(): RerunHarness {
  const menu = fakeNode("div");
  const status = fakeNode("div");
  const overlay = fakeNode("div");
  const wrap = fakeNode("span");
  const byId: Record<string, FakeNode> = {
    docPanelRerunMenu: menu,
    docPanelRerunStatus: status,
    docOverlay: overlay,
    docPanelRerunWrap: wrap,
  };
  const snapshots: unknown[] = [];
  const shownJobs: unknown[][] = [];
  const streams: string[] = [];
  const ctx = {
    document: {
      addEventListener() {},
      getElementById: (id: string) => byId[id] ?? null,
      createElement: (tag: string) => fakeNode(tag),
      activeElement: null,
    },
    SOURCES: {
      youtube: { apiBase: "/api/youtube", collection: "youtube-summaries", rerun: true },
      article: { apiBase: "/api/articles", collection: "article-summaries", rerun: false },
    },
    snapshots,
    shownJobs,
    streams,
  };
  const harness = new Function(
    "ctx",
    `var document = ctx.document;
     var SOURCES = ctx.SOURCES;
     var renderMarkdown = function(t) { return t; };
     var showPromptSnapshot = function(data, key, opts) { ctx.snapshots.push({ data: data, key: key, opts: opts }); };
     var showJob = function() { ctx.shownJobs.push(Array.prototype.slice.call(arguments)); };
     var connectSSE = function(jobId, source) { ctx.streams.push('shelf:' + jobId + ':' + source); };
     var sseClient = function(url) { ctx.streams.push('panel:' + url); return { close: function() {} }; };
     ${sumArticleLibraryScript()}
     return {
       renderRerunMenu: renderRerunMenu,
       rerunSameLabel: rerunSameLabel,
       rerunPanelShows: rerunPanelShows,
       showRerunPrompt: showRerunPrompt,
       startRerun: startRerun,
       resetRerunControl: resetRerunControl,
       setDoc: function(d) { _shareDoc = d; },
       setOpts: function(o) { _rerunOpts = o; },
     };`,
  )(ctx) as Omit<
    RerunHarness,
    "menu" | "status" | "overlay" | "wrap" | "snapshots" | "shownJobs" | "streams"
  >;
  return { ...harness, menu, status, overlay, wrap, snapshots, shownJobs, streams };
}

/** Every item, its label and whether it is offered. */
function menuItems(menu: FakeNode): Array<{ label: string; disabled: boolean; title: string }> {
  return menu.children
    .filter((c) => c.className === "doc-panel-menu-item")
    .map((c) => ({ label: c.textContent, disabled: c.disabled, title: c.title }));
}
function menuNotes(menu: FakeNode): string[] {
  return menu.children.filter((c) => c.className === "doc-panel-menu-note").map((c) => c.textContent);
}

const READY_OPTS = {
  hasTranscript: true,
  truncated: false,
  windowed: true,
  kinds: [
    { id: "standard", label: "Standard" },
    { id: "talk-notes", label: "Talk notes (timeline)" },
  ],
  storedKind: "standard",
  defaultKind: "standard",
  saveable: { ok: true, code: null, reason: null },
  framesKept: 0,
  promptUrl: "https://www.youtube.com/watch?v=abcdefghijk",
  full: { supported: false, reason: "A full re-fetch is not available yet: …" },
};

describe("the panel-still-visible check", () => {
  test("a closed panel is not reloaded into, and neither is one on another document", () => {
    const h = loadRerun();
    const doc = { docId: "ai/general/A.md", source: "youtube", title: "A", url: "", text: "old" };
    h.setDoc(doc);
    // Panel closed: `complete` used to call openSummaryDoc unconditionally, which
    // re-opened a scrim over a page the reader had left and locked its scroll.
    expect(h.rerunPanelShows(doc)).toBe(false);
    h.overlay.classList.add("visible");
    expect(h.rerunPanelShows(doc)).toBe(true);
    // Retargeted to a different document while the run was going.
    h.setDoc({ docId: "ai/general/B.md", source: "youtube", title: "B", url: "", text: "" });
    expect(h.rerunPanelShows(doc)).toBe(false);
  });
});

describe("showRerunPrompt after a retarget", () => {
  test("a superseded fetch bails silently instead of reading a nulled _rerunOpts", async () => {
    const h = loadRerun();
    h.overlay.classList.add("visible");
    h.setDoc({ docId: "ai/general/A.md", source: "youtube", title: "A", url: "", text: "" });
    h.setOpts({ promptUrl: "https://www.youtube.com/watch?v=abcdefghijk" });

    let resolveFetch: (v: unknown) => void = () => {};
    const pending = new Promise((r) => { resolveFetch = r; });
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = () => pending;
    try {
      h.showRerunPrompt();
      // The reader retargets the panel mid-flight — exactly what
      // `resetRerunControl` does, `_rerunOpts` included.
      h.setDoc({ docId: "ai/general/B.md", source: "youtube", title: "B", url: "", text: "" });
      h.setOpts(null);
      resolveFetch({
        ok: true,
        status: 200,
        json: async () => ({ systemPrompt: "s", userPrompt: "u", pass: "claude", createdAt: 0, traceExists: false }),
      });
      await new Promise((r) => setTimeout(r, 5));
      // Nothing painted: the modal belongs to a document no longer on screen.
      expect(h.snapshots).toEqual([]);
      // And nothing REPORTED either. Re-reading `_rerunOpts` in the continuation
      // threw `Cannot read properties of null`, which the promise chain's own
      // catch turned into an error line on a panel showing another document —
      // so "snapshots is empty" alone cannot tell the guard from the crash.
      expect(h.status.classes.has("err")).toBe(false);
      expect(h.status.textContent).not.toContain("Could not load the prompt");
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
  });
});

/**
 * The four client behaviours the round-1 mutation survey found UNPINNED — each
 * one survived both this file and the e2e. Two more of the six (focus restore
 * on close, and the arrow keys) need a real focus model and are pinned in
 * `e2e/summaries-rerun.spec.ts` instead; the `aria-haspopup` markup is pinned
 * in `doc-panel.test.ts`.
 */
describe("the re-run client's unpinned halves", () => {
  const DOC = {
    docId: "ai/general/A.md",
    source: "youtube",
    title: "A talk",
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    text: "the body on screen",
  };

  test("startRerun hands the shelf card the document's URL", () => {
    // Without it the live card's title links nowhere, where a capture's links
    // back to the source. `''` is the deliberate fallback for a doc with none —
    // `undefined` would render the string "undefined" as an href.
    const h = loadRerun();
    h.overlay.classList.add("visible");
    h.setDoc(DOC);
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ job_id: "job-1" }),
    });
    try {
      h.startRerun({});
      return new Promise<void>((resolve) => {
        setTimeout(() => {
          expect(h.shownJobs).toHaveLength(1);
          expect(h.shownJobs[0]).toEqual(["job-1", DOC.title, DOC.url, DOC.source]);
          resolve();
        }, 5);
      });
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
  });

  test("ONE stream per re-run: the panel opens it, and the retarget hands it to the shelf", async () => {
    // Two failures, one property. Opening `connectSSE` at `startRerun` as well
    // puts TWO EventSources on one job — the card is behind a fixed scrim, so
    // the second is fan-out nobody can see. Dropping the hand-off leaves the
    // shelf card dead once the panel closes.
    const h = loadRerun();
    h.overlay.classList.add("visible");
    h.setDoc(DOC);
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ job_id: "job-3" }),
    });
    try {
      h.startRerun({});
      await new Promise((r) => setTimeout(r, 5));
      // While the panel is open: exactly the panel's own stream.
      expect(h.streams).toEqual(["panel:/api/youtube/stream/job-3"]);
      // Retargeting the panel is the hand-off — the job is real either way.
      h.resetRerunControl("youtube");
      expect(h.streams).toEqual(["panel:/api/youtube/stream/job-3", "shelf:job-3:youtube"]);
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
  });

  test("a superseded prompt fetch that REJECTS is silent too", async () => {
    // The `.then` half of this guard is pinned above. Dropping only the `.catch`
    // half survived that test: the panel then reports a network error against a
    // document the reader has already left.
    const h = loadRerun();
    h.overlay.classList.add("visible");
    h.setDoc(DOC);
    h.setOpts({ promptUrl: DOC.url });
    let rejectFetch: (e: unknown) => void = () => {};
    const pending = new Promise((_r, rej) => { rejectFetch = rej; });
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = () => pending;
    try {
      h.showRerunPrompt();
      h.setDoc({ ...DOC, docId: "ai/general/B.md" });
      h.setOpts(null);
      rejectFetch(new Error("network went away"));
      await new Promise((r) => setTimeout(r, 5));
      expect(h.status.classes.has("err")).toBe(false);
      expect(h.status.textContent).not.toContain("network went away");
      expect(h.status.textContent).not.toContain("Could not load the prompt");
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
  });
});

/**
 * The 🗑 Delete notice when huginn deleted the doc but muninn's bookkeeping did
 * not finish (the route's 200 + `warning`). The real `deleteSummaryDoc` runs
 * against a stubbed fetch; only the page surfaces it touches after the POST are
 * stubbed.
 */
describe("deleteSummaryDoc — a 200 carrying `warning`", () => {
  interface Notice {
    textContent: string;
    children: Array<{ tag: string; textContent: string; attrs: Record<string, string> }>;
    classes: Set<string>;
  }

  function loadDelete(): { run: () => Promise<void>; notice: Notice } {
    const classes = new Set<string>();
    let text = "";
    const notice = {
      classes,
      children: [] as Notice["children"],
      get textContent() {
        return text + this.children.map((c) => c.textContent).join("");
      },
      // Assigning textContent drops the children, as the DOM does.
      set textContent(v: string) {
        text = v;
        this.children = [];
      },
      classList: {
        add: (c: string) => void classes.add(c),
        remove: (c: string) => void classes.delete(c),
        toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
        contains: (c: string) => classes.has(c),
      },
      appendChild(child: Notice["children"][number]) {
        this.children.push(child);
        return child;
      },
      scrollIntoView() {},
    };
    const ctx = {
      document: {
        addEventListener() {},
        getElementById: (id: string) => (id === "deleteNotice" ? notice : null),
        querySelectorAll: () => [],
        createElement: (tag: string) => ({
          tag,
          textContent: "",
          attrs: {} as Record<string, string>,
          setAttribute(name: string, value: string) {
            this.attrs[name] = value;
          },
        }),
      },
    };
    const run = new Function(
      "ctx",
      `var document = ctx.document;
       var DELETE_TARGET = { wiki: 'jarvis' };
       var renderMarkdown = function(t) { return t; };
       ${sumArticleLibraryScript()}
       closeDocPanel = function() {};
       getSummaryDocuments = function() { return Promise.resolve([]); };
       var loadShelf = async function() {};
       loadLibrary = async function() {};
       return function() { return deleteSummaryDoc('youtube-summaries', 'a.md', 'youtube', 'A talk', function() {}); };`,
    )(ctx) as () => Promise<void>;
    return { run, notice: notice as unknown as Notice };
  }

  async function withResponse(body: unknown, fn: () => Promise<void>): Promise<void> {
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () => Response.json(body);
    try {
      await fn();
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
  }

  const WARNING = "Deleted from huginn, but muninn could not finish its own bookkeeping (failed: source proposals delete).";

  test("the notice does not call a half-added page an applied one", async () => {
    const { run, notice } = loadDelete();
    const kept = [{ targetPath: "sources/A.mdx", status: "applied" }, { targetPath: "sources/B.mdx", status: "approved" }];
    await withResponse({ proposals: { deleted: [], kept } }, run);
    expect(notice.textContent).toContain("(kept the applied page sources/A.mdx, the half-added page sources/B.mdx)");
  });

  test("a 404 whose warning says the drafts were kept stays in the error tone, as text, with no gate link", async () => {
    // huginn did not confirm the document is gone: its drafts are still valid,
    // so a link to the gate would point the reader at rejecting them.
    const h = loadDelete();
    const warning = "Any wiki drafts written from this document were kept: huginn did not confirm the document is gone.";
    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async () =>
      Response.json({ error: "that doc is not in that collection", warning }, { status: 404 });
    try {
      await h.run();
    } finally {
      (globalThis as { fetch: unknown }).fetch = originalFetch;
    }
    expect(h.notice.classes.has("err")).toBe(true);
    expect(h.notice.classes.has("warn")).toBe(false);
    expect(h.notice.textContent).toBe(`Delete failed: that doc is not in that collection. ${warning}`);
    expect(h.notice.children).toHaveLength(0);
  });
});

/**
 * The A3 href gates (architecture review 2026-11-16, #887) on the "Open
 * original" links had no test (2026-12-07 review, F3). A summary's `url` is
 * stored data of any scheme, read from the shelf's listing or from the
 * document itself, and every sink writes it into an `href` by `innerHTML`.
 * The real script runs against a stub DOM in which every element takes any
 * property and call, so the test drives the sinks, not a copy of the gate.
 */
describe("the doc panel's source links gate the url's scheme (F3)", () => {
  const BAD = "javascript:alert(1)";
  // An https url passes the gate, so its `"` reaches the attribute: only the
  // escape keeps it from ending the href and opening a handler.
  const GOOD = 'https://example.com/talk?q=x" onmouseover="alert(1)';
  const GOOD_ATTR = 'href="https://example.com/talk?q=x&quot; onmouseover=&quot;alert(1)"';

  /** Anything: any property is another one (kept), any call returns undefined. */
  function anything(own: Record<string, unknown> = {}): Record<string, unknown> {
    const target = Object.assign(function () {}, own) as unknown as Record<string | symbol, unknown>;
    return new Proxy(target, {
      get: (t, k) => (k in t ? t[k] : typeof k === "string" ? (t[k] = anything()) : undefined),
      set: (t, k, v) => ((t[k] = v), true),
      apply: () => undefined,
    }) as Record<string, unknown>;
  }
  /** An element: its innerHTML is recorded, and it holds no `<a>` yet. */
  const element = () => anything({ innerHTML: "", textContent: "", hidden: false, querySelector: () => null, querySelectorAll: () => [] });

  function load(fetchDoc: () => Promise<unknown>) {
    const nodes: Record<string, Record<string, unknown>> = {};
    const ctx = {
      document: {
        addEventListener() {},
        body: element(),
        getElementById: (id: string) => (nodes[id] ??= element()),
        querySelectorAll: () => [],
        createElement: () => element(),
      },
      fetch: fetchDoc,
      // The page's `esc` is the helpers bundle's (`helpers-browser.ts`), this function.
      esc: escHtml,
      // x-article labels per document (`docLinkLabels`): after the read, its
      // header link may be rewritten from the listing's url.
      SOURCES: {
        youtube: { apiBase: "/api/youtube", collection: "youtube-summaries", linkLabel: "Watch ↗" },
        "x-article": {
          apiBase: "/api/x-articles",
          collection: "x-articles",
          linkLabel: "View on X ↗",
          docLinkLabels: { transcript: "Watch on X ↗", text: "Read on X ↗" },
        },
      },
    };
    const api = new Function(
      "ctx",
      `var document = ctx.document;
       var fetch = ctx.fetch;
       var setTimeout = function() { return 0; };
       var clearTimeout = function() {};
       var esc = ctx.esc;
       var renderMarkdown = function(t) { return t; };
       var railOnOpen = function() {};
       var SOURCES = ctx.SOURCES;
       ${sumArticleLibraryScript()}
       return { sourceLink: sourceLink, openSummaryDoc: openSummaryDoc };`,
    )(ctx) as {
      sourceLink: (doc: { url: string; source: string }, cls?: string) => string;
      openSummaryDoc: (docId: string, url: string, source: string) => Promise<void>;
    };
    const links = () => String(nodes.docPanelLinks?.innerHTML ?? "");
    return { ...api, links };
  }

  /** Read as the browser reads it: the one href is GOOD whole, no handler but
   *  the markup's own, and the quotes written as `&quot;`. */
  function expectGood(html: string, ownHandlers: string[] = []) {
    const parsed = parseHtml(html);
    expect(parsed.handlers).toEqual(ownHandlers);
    expect(parsed.attr("href")).toEqual([GOOD]);
    expect(html).toContain(GOOD_ATTR);
  }
  const docOk = (url: string) => async () => ({ ok: true, json: async () => ({ text: "Body.", url, textSource: "file" }) });
  const docFails = async () => {
    throw new Error("offline");
  };

  test("a shelf row's «Open original» link", () => {
    const { sourceLink } = load(docFails);
    expect(sourceLink({ url: BAD, source: "youtube" })).toBe("");
    expectGood(sourceLink({ url: GOOD, source: "youtube" }), ["a[onclick]=event.stopPropagation()"]);
  });

  test("the header link drawn from the url the panel was opened with", async () => {
    // Opened with the url, the document then read with no url of its own: the
    // link written before the fetch is the one that stays.
    const bad = load(docOk(""));
    await bad.openSummaryDoc("ai/a.md", BAD, "youtube");
    expect(bad.links()).not.toContain("href=");
    const good = load(docOk(""));
    await good.openSummaryDoc("ai/a.md", GOOD, "youtube");
    expectGood(good.links());
  });

  test("the header link drawn from the document's own url (a ?doc= deep link)", async () => {
    const bad = load(docOk(BAD));
    await bad.openSummaryDoc("ai/a.md", "", "youtube");
    expect(bad.links()).not.toContain("href=");
    const good = load(docOk(GOOD));
    await good.openSummaryDoc("ai/a.md", "", "youtube");
    expectGood(good.links());
  });

  test("a per-document-label source: a javascript: listing url beside an https document url", async () => {
    // The rewrite after the read writes the LISTING url when there is one, so
    // that is the url the gate must judge, not the document's.
    const bad = load(docOk("https://example.com/post"));
    await bad.openSummaryDoc("ai/a.md", BAD, "x-article");
    expect(bad.links()).not.toContain("javascript:");
    expect(parseHtml(bad.links()).attr("href")).toEqual([]);
    const good = load(docOk("https://example.com/post"));
    await good.openSummaryDoc("ai/a.md", GOOD, "x-article");
    expectGood(good.links());
  });

  test("the header link written when the document read fails", async () => {
    const bad = load(docFails);
    await bad.openSummaryDoc("ai/a.md", BAD, "youtube");
    expect(bad.links()).not.toContain("href=");
    const good = load(docFails);
    await good.openSummaryDoc("ai/a.md", GOOD, "youtube");
    expectGood(good.links());
  });
});
