import { describe, expect, test } from "bun:test";
import { sumJobCardHtml, sumJobCardScript, sumJobCardStyles } from "./sum-job-card.ts";
import { escHtml } from "./escape.ts";
import { parseHtml } from "../../../test/parsed-html.ts";

/**
 * The Vimeo sentence map, driven out of the REAL injected script.
 *
 * Every route refusal and the one job-error code that is not a message
 * (`no_captions`) render as a sentence about the VIDEO rather than as a generic
 * failure, and all of them live in ONE map — a code spelled in two places drifts
 * into a card reporting "Error" for a video Vimeo simply declined to describe.
 * These cases are what makes removing an entry a test failure rather than a
 * silently generic card.
 *
 * The DOM is stubbed, not emulated (the `jira-entry.test.ts` precedent), so the
 * banner assertions read the text the script actually wrote.
 */

interface Harness {
  vimeoSentence: (code: string, data?: unknown) => string | null;
  showError: (message: string) => void;
  showCaptureOutcome: (url: string, opts: Record<string, unknown>) => void;
  showJob: (jobId: string | null, title: string, url: string | null, source: string) => void;
  connectSSE: (jobId: string, source: string) => void;
  setSource: (source: string) => void;
  bannerText: () => string;
  bannerClasses: () => string[];
  /**
   * The script-local `bannerOwnerJob` — which job the banner on the card is
   * about, or null when it is about none.
   *
   * Read directly because the invariant "an empty banner is owned by nobody" has
   * no rendered consequence to assert: with unique job ids a stale owner left
   * behind by `clearCaptureBanner` can never match a later completion, so the
   * only way to pin the reset is to look at it.
   */
  bannerOwner: () => string | null;
  badgeHtml: () => string;
  titleHtml: () => string;
  titleText: () => string;
  summaryText: () => string;
  appended: () => string[];
  /** The handler map the script passed to `sseClient`, so a test can fire one. */
  sse: () => Record<string, (e: { data?: string }) => void>;
  renderSimilar: (articles: unknown[]) => void;
  similarHtml: () => string;
}

/** `esc` defaults to the identity the text-only tests were written against;
 *  an escape test passes the page's real one (`escHtml`, the helpers bundle's). */
function harness(opts: { esc?: (s: string) => string } = {}): Harness {
  const classes: Record<string, Set<string>> = {};
  const text: Record<string, string> = {};
  const html: Record<string, string> = {};
  const appended: string[] = [];

  const element = (id: string) => {
    classes[id] = new Set<string>();
    return {
      addEventListener() {},
      setAttribute() {},
      removeAttribute() {},
      hasAttribute: () => false,
      appendChild(node: { text?: string }) {
        appended.push(node.text ?? "");
      },
      querySelectorAll: () => [],
      style: {},
      get className() {
        return [...classes[id]!].join(" ");
      },
      set className(v: string) {
        classes[id] = new Set(v.split(/\s+/).filter(Boolean));
      },
      get textContent() {
        return text[id] ?? "";
      },
      set textContent(v: string) {
        text[id] = v;
      },
      get innerHTML() {
        return html[id] ?? "";
      },
      set innerHTML(v: string) {
        html[id] = v;
      },
      classList: {
        add: (c: string) => classes[id]!.add(c),
        remove: (c: string) => classes[id]!.delete(c),
        toggle: (c: string, on?: boolean) => {
          if (on === undefined) {
            if (classes[id]!.has(c)) classes[id]!.delete(c);
            else classes[id]!.add(c);
          } else if (on) classes[id]!.add(c);
          else classes[id]!.delete(c);
        },
        contains: (c: string) => classes[id]!.has(c),
      },
    };
  };

  const nodes: Record<string, ReturnType<typeof element>> = {};
  const doc = {
    getElementById: (id: string) => (nodes[id] ??= element(id)),
    // The link half of a duplicate outcome — recorded as text so the assertion
    // can see the label without a real DOM.
    createElement: () => ({ href: "", text: "", set textContent(v: string) { this.text = v; } }),
    createTextNode: (t: string) => ({ text: t }),
  };

  let sse: Record<string, (e: { data?: string }) => void> = {};
  const ctx = {
    document: doc,
    esc: opts.esc ?? ((s: string) => s),
    marked: undefined,
    sseClient: (_url: string, handlers: Record<string, (e: { data?: string }) => void>) => {
      sse = handlers;
      return { close() {} };
    },
    openSummaryDoc: () => {},
    SOURCES: { vimeo: { apiBase: "/api/vimeo" } },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    // Injected by the page from the SERVER constant (src/vimeo/limits.ts).
    VIMEO_MAX_DURATION_SEC: 3 * 60 * 60,
  };

  const prelude = [
    "var document = ctx.document;",
    "var esc = ctx.esc;",
    "var marked = ctx.marked;",
    "var sseClient = ctx.sseClient;",
    "var openSummaryDoc = ctx.openSummaryDoc;",
    "var SOURCES = ctx.SOURCES;",
    "var fetch = ctx.fetch;",
    "var VIMEO_MAX_DURATION_SEC = ctx.VIMEO_MAX_DURATION_SEC;",
  ].join("\n");

  const made = new Function(
    "ctx",
    `${prelude}\n${sumJobCardScript()}\n` +
      "return { vimeoSentence: vimeoSentence, showError: showError," +
      " showCaptureOutcome: showCaptureOutcome, showJob: showJob," +
      " connectSSE: connectSSE, renderSimilar: renderSimilar," +
      " bannerOwner: function() { return bannerOwnerJob; }," +
      " setSource: function(s) { currentSource = s; } };",
  )(ctx) as Pick<
    Harness,
    | "vimeoSentence"
    | "showError"
    | "showCaptureOutcome"
    | "showJob"
    | "connectSSE"
    | "renderSimilar"
    | "bannerOwner"
    | "setSource"
  >;

  return {
    ...made,
    bannerText: () => text.errorBanner ?? "",
    bannerClasses: () => [...(classes.errorBanner ?? [])],
    badgeHtml: () => html.statusBadge ?? "",
    titleHtml: () => html.jobTitle ?? "",
    titleText: () => text.jobTitle ?? "",
    summaryText: () => text.summaryArea ?? "",
    appended: () => appended,
    sse: () => sse,
    similarHtml: () => html.similarList ?? "",
  };
}

describe("sum-job-card: vimeoSentence is not a prototype read", () => {
  /**
   * A bare `VIMEO_SENTENCES[code]` answers every inherited member of
   * `Object.prototype` — the route's `error` string is not a closed set (a proxy
   * or a future branch can put anything there), and `constructor` rendered the
   * source of `Object` into the card's banner.
   */
  test("an inherited member is not a sentence", () => {
    const h = harness();
    for (const code of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
      expect(h.vimeoSentence(code)).toBeNull();
    }
  });
});

describe("sum-job-card: showCaptureOutcome while a capture is STREAMING", () => {
  /** Start a job and open its stream — the state a mid-capture paste lands in. */
  function streaming() {
    const h = harness();
    h.showJob("job-1", "The real talk", "https://vimeo.com/1223358361", "vimeo");
    h.connectSSE("job-1", "vimeo");
    return h;
  }

  test("a refusal is the banner ONLY — the running card is untouched", () => {
    const h = streaming();
    h.showCaptureOutcome("https://vimeo.com/1", {
      status: "error",
      sentence: "Vimeo says this video is not public",
    });

    expect(h.bannerText()).toBe("Vimeo says this video is not public");
    expect(h.bannerClasses()).toContain("visible");
    // The badge still belongs to the running job — repainting it to Error is
    // what put the first job's summary under an Error badge twelve seconds later.
    expect(h.badgeHtml()).not.toContain("Error");
    expect(h.badgeHtml()).toContain("Pending");
    // …and so does the title, which was being replaced by the url that FAILED.
    expect(h.titleHtml()).toContain("The real talk");
    expect(h.titleHtml()).not.toContain("https://vimeo.com/1\"");
  });

  test("a duplicate is the banner ONLY — the summary area keeps the live text", () => {
    const h = streaming();
    h.showCaptureOutcome("https://vimeo.com/9", {
      status: "duplicate",
      tone: "notice",
      sentence: "Already captured",
      areaText: "This video is already in the archive.",
    });
    // The placeholder that says "nothing was captured" must not land on a card
    // that is capturing something.
    expect(h.summaryText()).not.toBe("This video is already in the archive.");
    expect(h.bannerText()).toBe("Already captured");
  });
});

describe("sum-job-card: the banner's lifecycle", () => {
  test("a completed capture does not sit under 'Already being captured'", () => {
    const h = harness();
    h.showJob("job-1", "T", "https://vimeo.com/1223358361", "vimeo");
    h.connectSSE("job-1", "vimeo");
    h.showCaptureOutcome("https://vimeo.com/1223358361", {
      status: "pending",
      tone: "notice",
      jobId: "job-1",
      sentence: "Already being captured",
    });
    expect(h.bannerClasses()).toContain("visible");

    h.sse().complete!({ data: "" });
    expect(h.bannerText()).toBe("");
    expect(h.bannerClasses()).not.toContain("visible");
    expect(h.bannerClasses()).not.toContain("notice");
  });

  /**
   * …but a banner about ANOTHER url survives that completion.
   *
   * While a capture streams, a second paste is answered by the banner AND
   * NOTHING ELSE (the card belongs to the running job and is never repainted),
   * so that banner is the only feedback the paste gets. Clearing it whenever any
   * job completes erased the answer to a question the reader had just asked —
   * measured: paste url B mid-capture, read "Already captured" with its link,
   * and watch both vanish when job A finishes.
   */
  test("a duplicate about ANOTHER url survives the running job's completion", () => {
    const h = harness();
    h.showJob("job-1", "T", "https://vimeo.com/1223358361", "vimeo");
    h.connectSSE("job-1", "vimeo");
    h.showCaptureOutcome("https://vimeo.com/9", {
      status: "duplicate",
      tone: "notice",
      sentence: "Already captured",
      link: "/summaries?doc=abc",
      linkLabel: "open the summary",
    });
    expect(h.bannerClasses()).toContain("visible");

    h.sse().complete!({ data: "" });
    expect(h.bannerText()).toBe("Already captured");
    expect(h.bannerClasses()).toContain("visible");
    expect(h.bannerClasses()).toContain("notice");
    // The link went with the sentence — it is the whole point of the answer.
    expect(h.appended()).toContain("open the summary");
  });

  test("clearing the banner also clears WHOSE it was", () => {
    // "Empty banner, no owner" keeps the invariant total. Without the reset the
    // owner id outlives the banner it described, and the next reader of it is
    // deciding whether to erase something on screen.
    const h = harness();
    h.showJob("job-1", "T", "https://vimeo.com/1223358361", "vimeo");
    h.connectSSE("job-1", "vimeo");
    h.showCaptureOutcome("https://vimeo.com/1223358361", {
      status: "pending",
      tone: "notice",
      jobId: "job-1",
      sentence: "Already being captured",
    });
    expect(h.bannerOwner()).toBe("job-1");

    h.showJob("job-2", "T2", "https://vimeo.com/2", "vimeo");
    expect(h.bannerText()).toBe("");
    expect(h.bannerOwner()).toBeNull();
  });

  test("showJob drops BOTH tones, not just `visible`", () => {
    const h = harness();
    h.showCaptureOutcome("https://vimeo.com/1", {
      status: "duplicate",
      tone: "notice",
      sentence: "Already captured",
    });
    expect(h.bannerClasses()).toContain("notice");

    h.showJob("job-2", "T", "https://vimeo.com/2", "vimeo");
    // A leftover `notice` repaints the next REFUSAL in the calm blue tone.
    expect(h.bannerClasses()).not.toContain("notice");
    expect(h.bannerClasses()).not.toContain("visible");
    expect(h.bannerText()).toBe("");
  });
});

describe("sum-job-card: the card title only links an http(s) address", () => {
  /**
   * `showCaptureOutcome` passes the reader's own paste as the card's url, and
   * `esc` escapes the attribute without touching the scheme — so a pasted
   * `javascript:` url was a live href on an operator page.
   */
  test("a javascript: url renders as TEXT, with no anchor", () => {
    const h = harness();
    h.showJob("job-1", "javascript:alert(1)", "javascript:alert(1)", "vimeo");
    expect(h.titleHtml()).toBe("");
    expect(h.titleText()).toBe("javascript:alert(1)");
  });

  test("so does a data: url", () => {
    const h = harness();
    h.showJob("job-1", "t", "data:text/html,<script>x</script>", "vimeo");
    expect(h.titleHtml()).toBe("");
    expect(h.titleText()).toBe("t");
  });
});

// The A3 href gate (architecture review 2026-11-16, #887) on the Similar
// panel's title anchor had no test (2026-12-07 review, F3). A Similar
// result's url is stored document data of any scheme.
describe("sum-job-card: the Similar panel's title link", () => {
  test("a javascript: url renders no live href; an https one links, its quotes escaped", () => {
    // The https url passes the gate, so only the escape keeps its `"` from
    // ending the href and opening a handler.
    const good = 'https://example.com/a?q=x" onmouseover="alert(1)';
    const h = harness({ esc: escHtml });
    h.renderSimilar([
      { title: "Bad.md", url: "javascript:alert(1)" },
      { title: "Good.md", url: good },
    ]);
    const html = h.similarHtml();
    const parsed = parseHtml(html);
    expect(parsed.handlers).toEqual([]);
    expect(parsed.attr("href")).toEqual(["#", good]);
    expect(html).toContain('href="https://example.com/a?q=x&quot; onmouseover=&quot;alert(1)"');
  });
});
