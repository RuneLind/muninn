/**
 * What the page beside the answer asks the server, and when it takes a new
 * frame. All that a reader sees of it is in `e2e/chat-source-panel.spec.ts`.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { ShownPlace } from "../../../answer-sources/shown.ts";
import { WIKI_PANEL_CLASS } from "../../../dashboard/views/components/wiki-panel-mode.ts";
import { pageFrame, type PageFrame, type PageOutcome } from "./source-panel-page.ts";

const CHAT = "http://chat.example.invalid";
const PLACE: ShownPlace = {
  wiki: "library", relPath: "concepts/Vans.md", title: "Vans", heading: "Vans", missing: [],
  around: { before: "", sentence: "It is free.", after: "", moreBefore: false, moreAfter: false },
};
/** The names the module reads from the page's own window. */
const NAMES = ["document", "location", "MutationObserver", "authedFetch"] as const;
const page = globalThis as unknown as Record<string, unknown>;
const had = new Map<string, unknown>();

let holder: HTMLElement;
let panel: PageFrame;
/** What stands in each frame. */
let inside = new WeakMap<object, unknown>();
let asked: [string, RequestInit][] = [];
let answer: () => Promise<Response> = async () => new Response("");

beforeEach(() => {
  const win = new Window({ url: `${CHAT}/chat`, settings: { disableIframePageLoading: true, disableJavaScriptEvaluation: true } });
  const make = win.document.createElement.bind(win.document);
  win.document.createElement = ((name: string) => {
    const node = make(name);
    if (name === "iframe") Object.defineProperty(node, "contentDocument", { get: () => inside.get(node) ?? null });
    return node;
  }) as typeof win.document.createElement;
  const given: Record<(typeof NAMES)[number], unknown> = {
    document: win.document, location: win.location, MutationObserver: win.MutationObserver,
    authedFetch: (url: string, how: RequestInit) => { asked.push([url, how]); return answer(); },
  };
  for (const name of NAMES) {
    had.set(name, page[name]);
    page[name] = given[name];
  }
  [inside, asked] = [new WeakMap(), []];
  holder = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.append(holder as never);
  panel = pageFrame(holder, () => {});
});
afterEach(() => {
  panel.close();
  for (const name of NAMES) {
    if (had.get(name) === undefined) delete page[name];
    else page[name] = had.get(name);
  }
});

const frame = () => holder.querySelector("iframe")!;
const load = () => frame().dispatchEvent(new (frame().ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("load"));
const outcome = () => new Promise<PageOutcome>((done) => panel.show(PLACE, "Vans", done));

test("a frame that shows nothing: the same address is asked for once, never from a copy or at another address, for fifteen seconds", async () => {
  const limit = spyOn(AbortSignal, "timeout");
  try {
    for (const [headers, wanted] of [[{ "x-frame-options": "DENY" }, "refused"], [{}, "failed"]] as const) {
      asked = [];
      answer = async () => new Response("", { headers });
      const got = outcome();
      const address = frame().getAttribute("src")!;
      load();
      expect(await got).toBe(wanted);
      expect(asked.map(([url, how]) => [url, how.redirect, how.cache, how.signal === limit.mock.results.at(-1)!.value])).toEqual([[address, "error", "no-store", true]]);
      expect(limit.mock.calls.at(-1)).toEqual([15_000]);
    }
  } finally {
    limit.mockRestore();
  }
});

test("the frame is kept while it stands on its own page, also at a heading of it, and is a new one after any other address", () => {
  const own = `${CHAT}/wiki?wiki=library&relPath=concepts%2FVans.md&panel=1`;
  for (const [at, kept] of [
    [own, true],
    [`${own}#towns`, true],
    [own.replace("wiki=library", "wiki=archive"), false],
    [own.replace("Vans", "Bikes"), false],
    [own.replace("&panel=1", ""), false],
    [own.replace("/wiki?", "/sign-in?"), false],
  ] as const) {
    panel.show(PLACE, "Vans", () => {});
    const first = frame();
    const shown = new Window({ url: at });
    shown.document.body.className = WIKI_PANEL_CLASS;
    inside.set(first, shown.document);
    load();
    panel.show(PLACE, "Vans", () => {});
    expect([at, frame() === first, holder.children.length]).toEqual([at, kept, 1]);
    panel.close();
  }
});
