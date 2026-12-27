/**
 * The reader's step-check chips on the real render: `renderWikiHtml` output in
 * a happy-dom `Window` of the test's own (no globals installed), the route's
 * answer computed by the real `answerStepChecks` over faked probes, then
 * `enhanceStepChecks` with an injected fetch. Pins: chips only on rows the
 * route answered, paired by Done's rule; none on a hash mismatch, an error or
 * a bad answer; no request when the page has no slot; the chip stays inside
 * the reader-only slot; the chip is one glyph, named in words, its reasons in
 * its title, no control and no listener of its own.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderWikiHtml } from "../../../wiki/render.ts";
import { sha256 } from "../../../utils/date-hash.ts";
import { answerStepChecks, ProbeCache, type StepChecksAnswer } from "../../../wiki/step-checks/answer.ts";
import type { ProbeDeps } from "../../../wiki/step-checks/probes.ts";
import { checkChip, enhanceStepChecks, enhanceStepDone, pairStepRows, renderedLanes } from "./wiki-step-done.ts";
import { listYouSteps, youLaneRows } from "../../../format/step-done.ts";

const PAGE = [
  "---",
  "title: T",
  "---",
  "",
  "<NextMoves>",
  "",
  '<Lane kind="you">',
  "",
  '1. Add the key <Check env="HAVE" />',
  "2. Plain step.",
  '3. Migrate <Check migration="087" />',
  '4. Two machines <Check env="HAVE" on="laptop,mini" />',
  "",
  "</Lane>",
  "",
  "</NextMoves>",
  "",
].join("\n");

const probes: ProbeDeps = {
  git: async () => {
    throw new Error("no git");
  },
  roots: null,
  readEnvFile: async () => ({ bytes: new TextEncoder().encode("HAVE=1\n") }),
  processHasEnv: () => true,
  appliedMigrations: async () => new Set(["086"]),
};

const answer = () => answerStepChecks(PAGE, { probes, machine: "laptop", cache: new ProbeCache() });

/** Window and document listeners added, per type, counted from the mount on. */
let added: Map<string, number> = new Map();

function mount(md = PAGE) {
  const win = new Window();
  added = new Map();
  const doc = win.document;
  for (const t of [win, doc] as unknown as EventTarget[]) {
    const add = t.addEventListener.bind(t);
    t.addEventListener = ((type: string, fn: EventListener, o?: unknown) => {
      added.set(type, (added.get(type) ?? 0) + 1);
      add(type, fn, o as never);
    }) as never;
  }
  const article = doc.createElement("div");
  article.className = "wiki-article";
  article.innerHTML = renderWikiHtml(md, () => undefined);
  doc.body.appendChild(article);
  return article as unknown as HTMLElement;
}

const ctx = (hash: string | null) => ({ wiki: "w", relPath: "plans/p.mdx", hash: () => hash, reload: () => {}, current: () => true });
const respond = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Each row's chip text, "" where the row has none. */
const chips = (a: HTMLElement) => Array.from(a.querySelectorAll(".nm-lane .nm-body > ol > li")).map((li) => li.querySelector(".step-check > .step-chip")?.textContent ?? "");

describe("step-check chips", () => {

  test("a lane that renders another number of rows than the route counted gets no chips (Done's pairing)", async () => {
    const a = mount();
    const full: StepChecksAnswer = await answer();
    await enhanceStepChecks(a, ctx(sha256(PAGE)), respond({ ...full, laneRows: [5] }));
    expect(chips(a)).toEqual(["", "", "", ""]);
  });
});

const rowLi = (a: HTMLElement, i: number) => a.querySelectorAll<HTMLElement>(".nm-lane .nm-body > ol > li")[i]!;
const HOSTILE = '<img src=x onerror="globalThis.pwned=1"><script>globalThis.pwned=1</script><b>b</b>';

describe("step-check chips: what a route string can do", () => {
  test("HTML in every route string field renders as literal text and creates no element", async () => {
    const a = mount();
    const full = await answer();
    const machine = (name: string, state: string) => ({ name: `${name}${HOSTILE}`, state, why: `why ${HOSTILE}`, probes: [{ kind: `kind${HOSTILE}`, value: `value${HOSTILE}`, state, why: `probe why ${HOSTILE}` }] });
    const steps = full.steps.map((s) => ({ ...s, machines: s.row === 3 ? [machine("laptop", "ok"), machine("mini", "unknown")] : [machine("here", s.state)], problems: [`problem ${HOSTILE}`] }));
    await enhanceStepChecks(a, ctx(sha256(PAGE)), respond({ ...full, steps }));
    expect(a.querySelectorAll("img, script, b").length).toBe(0);
    expect(a.querySelectorAll(".step-chip").length).toBe(3);
    const many = rowLi(a, 3).querySelector<HTMLElement>(".step-chip")!;
    expect(many.textContent).toBe("?");
    expect(many.getAttribute("aria-label")).toBe(`Check: unknown (laptop${HOSTILE} checked, mini${HOSTILE} unknown)`);
    expect(many.title).toBe([`laptop${HOSTILE}: kind${HOSTILE}=value${HOSTILE}: probe why ${HOSTILE}`, `mini${HOSTILE}: kind${HOSTILE}=value${HOSTILE}: probe why ${HOSTILE}`, `problem ${HOSTILE}`].join("\n"));
    // The slot holds the chip and nothing else; the chip holds only its glyph, as text.
    for (const slot of Array.from(a.querySelectorAll<HTMLElement>(".step-check"))) {
      expect(Array.from(slot.querySelectorAll("*")).map((el) => el.className)).toEqual(["step-chip"]);
      expect(slot.firstElementChild!.children.length).toBe(0);
    }
  });

});

describe("«Remove N checked» on the lane (owner-step checks PR 3)", () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const allButtons = (a: HTMLElement) => Array.from(a.querySelectorAll<HTMLButtonElement>("[data-step-done-all]"));
  type Sent = Record<string, unknown>;
  function poster(preview: Record<string, unknown>) {
    const sent: Sent[] = [];
    const post = async (body: Sent) => {
      sent.push(body);
      return body.preview === true ? { status: 200, data: { ok: true, preview: true, ...preview } } : { status: 200, data: { ok: true, committed: true } };
    };
    return { sent, post };
  }
  const PREVIEW = {
    steps: [{ key: "k", lead: "Add the key", text: "" }],
    removed: [{ line: 7, text: '1. Add the key <Check env="HAVE" />' }],
    renumbered: [{ line: 8, before: "2. Plain step.", after: "1. Plain step." }],
    laneRemoved: false,
    nextMovesRemoved: false,
    lanesRemoved: 0,
    blocksRemoved: 0,
    logEntry: "## [d] step-done | T\n- Step done: Add the key",
    logNote: "note",
    previewHash: "ph",
  };

  test("one button for the one ok step; its preview and its confirm send exactly that key, then the page reloads", async () => {
    const a = mount();
    const full = await answer();
    const okKey = full.steps.find((s) => s.state === "ok")!.key;
    const { sent, post } = poster(PREVIEW);
    let reloads = 0;
    await enhanceStepChecks(a, { ...ctx(sha256(PAGE)), reload: () => reloads++ }, respond(full), { removeAll: true, post });
    const [btn, ...more] = allButtons(a);
    expect(more).toEqual([]);
    expect(btn!.textContent).toBe("Remove 1 checked");
    // The button sits in the lane, not on a chip or a row.
    expect(btn!.closest(".nm-lane")).not.toBeNull();
    expect(btn!.closest("li")).toBeNull();
    expect(a.querySelectorAll(".step-check button, .step-check [data-step-done-all]").length).toBe(0);
    btn!.click();
    await settle();
    expect(sent).toEqual([{ wiki: "w", relPath: "plans/p.mdx", steps: [okKey], baseHash: sha256(PAGE), preview: true }]);
    const panels = a.querySelectorAll(".wiki-step-done-panel");
    expect(panels.length).toBe(1);
    expect(panels[0]!.textContent).toContain("Remove this checked step from the page.");
    expect(panels[0]!.textContent).toContain("2 becomes 1");
    a.querySelector<HTMLButtonElement>("[data-step-done-all-confirm]")!.click();
    await settle();
    expect(sent[1]).toEqual({ wiki: "w", relPath: "plans/p.mdx", steps: [okKey], baseHash: sha256(PAGE), previewHash: "ph" });
    expect(sent.length).toBe(2);
    expect(reloads).toBe(1);
  });

  test.each([
    ["error", undefined, "The change is saved, but the commit failed: commit it by hand."],
    ["git-operation", "unmerged paths (log.md)", "The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done."],
  ])("a step removed while its commit was not made (%s): the page says so after the reload", async (commitReason, commitDetail, note) => {
    const a = mount();
    const where = { ...ctx(sha256(PAGE)), relPath: `plans/${commitReason}.mdx` };
    const { post } = poster(PREVIEW);
    const refusing = async (body: Sent) => (body.preview === true ? post(body) : { status: 200, data: { ok: true, committed: false, commitReason, commitDetail, uncommitted: true } });
    await enhanceStepChecks(a, where, respond(await answer()), { removeAll: true, post: refusing });
    allButtons(a)[0]!.click();
    await settle();
    a.querySelector<HTMLButtonElement>("[data-step-done-all-confirm]")!.click();
    await settle();
    const again = mount();
    const g = globalThis as { window?: unknown; document?: unknown };
    const saved = { window: g.window, document: g.document };
    Object.assign(g, { window: again.ownerDocument.defaultView, document: again.ownerDocument });
    try {
      enhanceStepDone(again.parentElement!, where);
    } finally {
      Object.assign(g, saved);
    }
    const text = again.querySelector(".wiki-step-done-note")!.textContent!;
    expect(text).toEndWith(`${note} Done is not offered on this page until the change is committed.`);
    expect(text).toMatch(/removed/);
  });

  test("two ok steps: both keys in row order, never the not-yet, unknown or unchecked step", async () => {
    const a = mount();
    const full = await answer();
    const steps = full.steps.map((s) => (s.row === 3 ? { ...s, state: "ok" as const } : s));
    const { sent, post } = poster(PREVIEW);
    await enhanceStepChecks(a, ctx(sha256(PAGE)), respond({ ...full, steps }), { removeAll: true, post });
    expect(allButtons(a).map((b) => b.textContent)).toEqual(["Remove 2 checked"]);
    allButtons(a)[0]!.click();
    await settle();
    expect(sent[0]!.steps).toEqual([steps.find((s) => s.row === 0)!.key, steps.find((s) => s.row === 3)!.key]);
  });

  test("two you lanes: each button counts and sends only its own lane's ok keys", async () => {
    const TWO = [
      "---",
      "title: T",
      "---",
      "",
      "<NextMoves>",
      "",
      '<Lane kind="you">',
      "",
      '1. A one <Check env="HAVE" />',
      '2. A two <Check migration="087" />',
      "",
      "</Lane>",
      "",
      '<Lane kind="you">',
      "",
      '1. B one <Check env="HAVE" />',
      '2. B two <Check migration="087" />',
      '3. B three <Check env="HAVE" />',
      "",
      "</Lane>",
      "",
      "</NextMoves>",
      "",
    ].join("\n");
    const a = mount(TWO);
    const full = await answerStepChecks(TWO, { probes, machine: "laptop", cache: new ProbeCache() });
    const okOf = (lane: number) => full.steps.filter((s) => s.lane === lane && s.state === "ok").map((s) => s.key);
    expect([okOf(0).length, okOf(1).length]).toEqual([1, 2]);
    const { sent, post } = poster(PREVIEW);
    await enhanceStepChecks(a, ctx(sha256(TWO)), respond(full), { removeAll: true, post });
    const btns = allButtons(a);
    expect(btns.map((b) => b.textContent)).toEqual(["Remove 1 checked", "Remove 2 checked"]);
    expect(btns.map((b) => b.closest(".nm-lane"))).toEqual(Array.from(a.querySelectorAll(".nm-lane")) as never);
    btns[0]!.click();
    await settle();
    btns[1]!.click();
    await settle();
    expect(sent.map((s) => s.steps)).toEqual([okOf(0), okOf(1)]);
    a.querySelector<HTMLButtonElement>("[data-step-done-all-confirm]")!.click();
    await settle();
    expect(sent[2]).toEqual({ wiki: "w", relPath: "plans/p.mdx", steps: okOf(1), baseHash: sha256(TWO), previewHash: "ph" });
  });

  test("two clicks on the confirm while the write is pending send exactly one write", async () => {
    const a = mount();
    const sent: Sent[] = [];
    let release: (v: { status: number; data: Record<string, unknown> }) => void = () => {};
    const post = async (body: Sent) => {
      sent.push(body);
      if (body.preview === true) return { status: 200, data: { ok: true, preview: true, ...PREVIEW } };
      return new Promise<{ status: number; data: Record<string, unknown> }>((r) => (release = r));
    };
    await enhanceStepChecks(a, ctx(sha256(PAGE)), respond(await answer()), { removeAll: true, post });
    allButtons(a)[0]!.click();
    await settle();
    const go = a.querySelector<HTMLButtonElement>("[data-step-done-all-confirm]")!;
    go.click();
    go.click();
    await settle();
    expect(sent.filter((s) => s.preview !== true).length).toBe(1);
    release({ status: 200, data: { ok: true, committed: true } });
    await settle();
    expect(sent.length).toBe(2);
  });

  /** Escape as a keydown on `el`, bubbling as a key press does; true when something prevented it. */
  const escape = (el: Element) => {
    const Kb = (el.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
    const ev = new Kb("keydown", { key: "Escape", bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
});

// D23 moves a top-level «Oppfølging» under the summary box on the page render,
// so `.next-moves` blocks no longer stand in source order. The server counts
// `you` lanes in source order: here the callout's lane is lane 0 and the
// top-level lane lane 1, while the page draws the top-level block first.
describe("Done and the check chips pair by source order when the page render moves a block", () => {
  const MOVED = [
    "---",
    "title: T",
    "---",
    "",
    "<Tldr>",
    "",
    "Short version.",
    "",
    "</Tldr>",
    "",
    '<Callout kind="note">',
    "",
    "<NextMoves>",
    "",
    '<Lane kind="you">',
    "",
    '1. Callout step one <Check env="HAVE" />',
    "2. Callout step two.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
    "</Callout>",
    "",
    "Prose between.",
    "",
    "<NextMoves>",
    "",
    '<Lane kind="you">',
    "",
    '1. Top step one <Check migration="087" />',
    "2. Top step two.",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
    "",
  ].join("\n");
  const mountPage = () => {
    const win = new Window();
    const article = win.document.createElement("div");
    article.className = "wiki-article";
    article.innerHTML = renderWikiHtml(MOVED, () => undefined, { views: true });
    win.document.body.appendChild(article);
    return article as unknown as HTMLElement;
  };
  const rowsInDom = (a: HTMLElement) => Array.from(a.querySelectorAll<HTMLElement>(".nm-lane .nm-body > ol > li"));

  test("each Done key names the step its row shows", () => {
    const a = mountPage();
    const lanes = renderedLanes(a);
    const steps = listYouSteps(MOVED)!;
    const byKey = new Map(steps.map((s) => [s.key, s]));
    const pairs = pairStepRows(lanes.map((l) => l.lane), { laneRows: youLaneRows(MOVED)!, steps });
    // Row text (DOM order) ⇒ the text of the step its Done would remove.
    const shown = pairs
      .map((p) => ({ dom: rowsInDom(a).indexOf(lanes[p.lane]!.el.querySelectorAll<HTMLElement>(":scope > .nm-body > ol > li")[p.row]!), step: byKey.get(p.key)!.text }))
      .sort((x, y) => x.dom - y.dom)
      .map((x) => `${rowsInDom(a)[x.dom]!.textContent!.trim().slice(0, 14)} ⇒ ${x.step.replace(/ <Check[^>]*\/>/, "")}`);
    expect(shown).toEqual([
      "Top step one ⇒ Top step one",
      "Top step two. ⇒ Top step two.",
      "Callout step o ⇒ Callout step one",
      "Callout step t ⇒ Callout step two.",
    ]);
  });

  test("a block with no source index, or one shared by two blocks, gets no chips anywhere (fail closed)", async () => {
    const got = await answerStepChecks(MOVED, { probes, machine: "laptop", cache: new ProbeCache() });
    for (const tamper of [
      (a: HTMLElement) => a.querySelector(".next-moves")!.removeAttribute("data-nm-src"),
      (a: HTMLElement) => a.querySelectorAll<HTMLElement>(".next-moves")[1]!.setAttribute("data-nm-src", a.querySelector<HTMLElement>(".next-moves")!.dataset.nmSrc ?? "x"),
    ]) {
      const a = mountPage();
      tamper(a);
      await enhanceStepChecks(a, ctx(sha256(MOVED)), respond(got));
      expect(rowsInDom(a).map((li) => li.querySelector(".step-check > .step-chip")?.textContent ?? "")).toEqual(["", "", "", ""]);
    }
  });
});
