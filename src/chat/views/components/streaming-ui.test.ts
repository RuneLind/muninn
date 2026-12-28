import { describe, expect, test } from "bun:test";
import { streamingUiScript } from "./streaming-ui.ts";

/**
 * The two functions that decide WHICH bubble a finished turn belongs to — the
 * `jira-card.test.ts` harness pattern, driving the real `streamingUiScript()`
 * source with a stubbed DOM.
 *
 * Everything downstream hangs off this one answer: the model stamp, the 👍/👎
 * row, the «🧾 Lag Jira-sak» control, and — through the `data-message-id` this
 * stamps — the Jira draft card. A wrong bubble here is not a cosmetic slip; it
 * lands a draft's card under an unrelated reply.
 *
 * Synthetic ids throughout — muninn is a public repo.
 */

interface BubbleSpec {
  /** `data-client-id` — the row's id, or a random one when nothing was stored. */
  clientId?: string;
  /** `data-message-id`, as `attachFeedbackControls` stamps it. */
  messageId?: string;
  intermediate?: boolean;
}

interface FakeNode {
  className: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  querySelector: (q: string) => FakeNode | null;
  appendChild: (n: FakeNode) => void;
  classList: { add: (c: string) => void; remove: (c: string) => void; contains: (c: string) => boolean };
  onclick?: () => void;
  textContent?: string;
}

function harness(specs: BubbleSpec[]) {
  const jiraControls: FakeNode[] = [];
  /** Every request the script made, so the FEEDBACK path can be asserted. */
  const requests: { url: string; init?: { method?: string; body?: string } }[] = [];

  function makeEl(className = ""): FakeNode {
    const classes = new Set(className.split(" ").filter(Boolean));
    const node: FakeNode = {
      get className() { return [...classes].join(" "); },
      set className(v: string) {
        classes.clear();
        for (const c of v.split(" ").filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (c: string) => { classes.add(c); },
        remove: (c: string) => { classes.delete(c); },
        contains: (c: string) => classes.has(c),
      },
      dataset: {},
      children: [],
      querySelector: (q: string) => {
        const want = q.replace(/^\./, "");
        return node.children.find((c) => c.className.split(" ").includes(want)) ?? null;
      },
      appendChild: (c: FakeNode) => {
        node.children.push(c);
      },
    } as FakeNode;
    return node;
  }

  const bubbles = specs.map((s) => {
    const node = makeEl("msg msg-bot" + (s.intermediate ? " msg-intermediate" : ""));
    if (s.clientId) node.dataset.clientId = s.clientId;
    if (s.messageId) node.dataset.messageId = s.messageId;
    return node;
  });

  const live = () => bubbles.filter((b) => !b.className.includes("msg-intermediate"));

  const chatMessages = {
    querySelector(q: string) {
      const m = /data-client-id="([^"]+)"/.exec(q);
      if (!m) return null;
      return live().find((b) => b.dataset.clientId === m[1]) ?? null;
    },
    querySelectorAll(_q: string) {
      return live();
    },
  };

  const ctx = {
    chatMessages,
    document: { createElement: (_tag: string) => makeEl() },
    // The page installs `window.authedFetch` and every call site here goes
    // through it. Binding `fetch` instead — which this harness did — left the
    // first test that reaches the 👍/👎 or trace path throwing a bare
    // ReferenceError, i.e. the harness could not see its own script's calls.
    authedFetch: async (url: string, init?: { method?: string; body?: string }) => {
      requests.push({ url, init });
      return { ok: true, json: async () => ({ spans: [] }) };
    },
    sessionUser: null as { userId: string } | null,
    appendJiraEntryControl: (wrap: FakeNode) => jiraControls.push(wrap),
  };

  const made = new Function(
    "ctx",
    "var chatMessages = ctx.chatMessages; var document = ctx.document; var authedFetch = ctx.authedFetch;" +
      "var appendJiraEntryControl = ctx.appendJiraEntryControl; var sessionUser = ctx.sessionUser;" +
      streamingUiScript() +
      "return { botMessageForMeta: botMessageForMeta, attachFeedbackControls: attachFeedbackControls };",
  )(ctx) as {
    botMessageForMeta: (meta: { clientMessageId?: string; messageId?: string }) => FakeNode | null;
    attachFeedbackControls: (node: FakeNode, messageId: string) => void;
  };

  return { ...made, bubbles, jiraControls, requests };
}

describe("botMessageForMeta", () => {

  test("falls back to the DB id — a REPLAYED bubble carries it in data-client-id", () => {
    // The second-tab / reconnect case: this tab rendered the thread from
    // history, so every bubble carries its ROW id (page.ts appendMessage), and
    // the meta's clientMessageId can name a bubble this tab never rendered.
    // Going positional there landed the meta — and any draft binding hanging
    // off it — on whichever reply happened to be last.
    const h = harness([{ clientId: "m-1" }, { clientId: "m-2" }]);
    const target = h.botMessageForMeta({ clientMessageId: "c-9", messageId: "m-1" });
    expect(target).toBe(h.bubbles[0]!);
  });

  test("the positional guess is refused when the last bubble is already BOUND elsewhere", () => {
    // `data-message-id` is a binding, not a decoration: `attachJiraCard`
    // resolves its host through it. Overwriting one bubble's binding with
    // another message's id is how a draft card ends up under a reply that has
    // nothing to do with it — so an already-bound candidate is not a guess we
    // are allowed to make.
    const h = harness([{ clientId: "c-1", messageId: "m-1" }]);
    expect(h.botMessageForMeta({ clientMessageId: "c-2", messageId: "m-2" })).toBeNull();
  });
});

describe("attachFeedbackControls", () => {

  test("a 👍 click POSTs through authedFetch, not a bare fetch", () => {
    // The path that had no test at all: `streaming-ui.ts` was converted to
    // `authedFetch` while this harness still bound `fetch`, so the first case
    // to click a feedback button would have thrown a ReferenceError. It is also
    // the assertion that the vote goes through the wrapper — a feedback POST
    // that 401s in silence is exactly what the wrapper exists to surface.
    const h = harness([{ clientId: "c-1" }]);
    const bubble = h.bubbles[0]!;
    h.attachFeedbackControls(bubble, "m-1");
    const row = bubble.querySelector(".msg-feedback")!;
    row.children[0]!.onclick!();
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.url).toBe("/chat/feedback");
    expect(JSON.parse(h.requests[0]!.init!.body!)).toEqual({ messageId: "m-1", value: 1 });
  });

  test("a failed turn's bubble gets no row and no message id, so no Jira control and no draft card", () => {
    const h = harness([{ clientId: "c-1" }]);
    const bubble = h.bubbles[0]!;
    bubble.dataset.failure = "1";
    h.attachFeedbackControls(bubble, "m-1");
    expect(bubble.children).toHaveLength(0);
    expect(bubble.dataset.messageId).toBeUndefined();
    expect(h.jiraControls).toHaveLength(0);
  });

  test("never re-points a bubble already bound to a DIFFERENT message", () => {
    // The stamp used to happen BEFORE the `.msg-feedback` idempotency return, so
    // a second call — a positional fallback that picked the wrong bubble —
    // silently overwrote a binding that was already correct.
    const h = harness([{ clientId: "c-1" }]);
    const bubble = h.bubbles[0]!;
    h.attachFeedbackControls(bubble, "m-1");
    h.attachFeedbackControls(bubble, "m-2");
    expect(bubble.dataset.messageId).toBe("m-1");
  });
});
