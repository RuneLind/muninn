/**
 * The article pane's one view owner (`wiki-pane-view.ts`, architecture review
 * 2026-11-16 F22): the token semantics, and source pins that every view entry
 * goes through `enterView` and that the teardown it runs is written once, in the
 * shell's `leaveView`. The behaviour (a late response from a left view paints
 * nothing) is driven through the booted shell in `wiki-boot/`.
 */
import { describe, expect, test } from "bun:test";
import { beginPageEntry, enterView, reloadIfLive, setViewTeardown, viewIsLive, viewIsShown, viewToken, type PaneViewKind } from "./wiki-pane-view.ts";

const read = (f: string) => Bun.file(new URL(`./${f}`, import.meta.url)).text();
/** A top-level function's text, from its `function` line to its closing `}` line. */
function fnBody(src: string, name: string): string {
  const start = src.search(new RegExp(`^(export )?function ${name}\\(`, "m"));
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end + 2);
}
/** Code lines only: comment lines dropped. */
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l));

describe("enterView", () => {
  test("runs the teardown once per entry, with the kind and relPath, and outdates every older token", () => {
    const calls: string[] = [];
    setViewTeardown((kind: PaneViewKind, relPath) => calls.push(`${kind}:${relPath}`));
    const a = enterView("page");
    expect(viewIsLive(a)).toBe(true);
    const b = enterView("explainer", "x.html");
    expect(viewIsLive(a)).toBe(false);
    expect(viewIsLive(b)).toBe(true);
    const c = enterView("ask");
    expect([viewIsLive(a), viewIsLive(b), viewIsLive(c)]).toEqual([false, false, true]);
    expect(calls).toEqual(["page:null", "explainer:x.html", "ask:null"]);
  });
});

describe("beginPageEntry", () => {
  test("a page fetch leaves the shown view on screen until it enters; a later fetch or any entry outdates it", () => {
    const calls: string[] = [];
    setViewTeardown((kind: PaneViewKind) => calls.push(kind));
    const ask = enterView("ask");
    const first = beginPageEntry("p.md");
    expect(viewIsShown(ask)).toBe(true);
    const second = beginPageEntry("p.md");
    expect([first.superseded(), second.superseded()]).toEqual([true, false]);
    expect(calls).toEqual(["ask"]);
    const page = second.enter("p.md");
    expect([viewIsShown(ask), viewIsLive(ask), viewIsLive(page), second.superseded()]).toEqual([false, false, true, false]);
    expect(second.enter("p.md")).toBe(page); // entered once
    expect(calls).toEqual(["ask", "page"]);
    const third = beginPageEntry("p.md");
    enterView("effort");
    expect([third.superseded(), second.superseded()]).toEqual([true, true]);
  });
});

describe("viewIsLive and viewIsShown during a pending page fetch (fix round 2)", () => {
  test("the shown view stays on screen but may no longer act from the fetch's start; the next entry is live again", () => {
    setViewTeardown(() => {});
    const page = enterView("page");
    expect([viewIsShown(page), viewIsLive(page)]).toEqual([true, true]);
    const entry = beginPageEntry("p.md");
    // A Done write, a late explainer or effort response: stale now, not at the paint.
    expect([viewIsShown(page), viewIsLive(page)]).toEqual([true, false]);
    const next = entry.enter("p.md");
    expect([viewIsShown(page), viewIsLive(page), viewIsShown(next), viewIsLive(next)]).toEqual([false, false, true, true]);
    // A view entered over a pending fetch is live: the fetch is superseded.
    const pending = beginPageEntry("p.md");
    const effort = enterView("effort");
    expect([pending.superseded(), viewIsLive(effort)]).toEqual([true, true]);
  });
});

/** The one reload rule (`reloadIfLive`, fix round 2): every combination of
 *  shown × pending × press-time token, a write to `W.md`. "now" is a reload at
 *  the write's answer; "after" is one once the pending fetch has entered its own
 *  target successfully. Pending × live cannot occur (a fetch outdates the token). */
describe("the reload rule's state table", () => {
  type Shown = "page ok W" | "page ok X" | "page error W" | "page error X" | "explainer W" | "ask";
  type Pending = "none" | "W" | "X" | "by name";
  const W = "W.md";
  const showIt: Record<Shown, () => void> = {
    "page ok W": () => void beginPageEntry(W).enter(W),
    "page ok X": () => void beginPageEntry("X.md").enter("X.md"),
    "page error W": () => void beginPageEntry(W).fail(),
    "page error X": () => void beginPageEntry("X.md").fail(),
    "explainer W": () => void enterView("explainer", W),
    ask: () => void enterView("ask"),
  };
  const targetOf: Record<Pending, string | null> = { none: null, W, X: "X.md", "by name": null };
  /** [shown, pending, token, reloads at the answer, reloads after the pending fetch paints]. */
  const TABLE: [Shown, Pending, "live" | "stale", number, number][] = [
    ["page ok W", "none", "live", 1, 1],
    ["page ok X", "none", "live", 1, 1],
    ["page error W", "none", "live", 1, 1],
    ["page error X", "none", "live", 1, 1],
    ["explainer W", "none", "live", 1, 1],
    ["ask", "none", "live", 1, 1],
    ["page ok W", "none", "stale", 1, 1],
    ["page ok X", "none", "stale", 0, 0],
    ["page error W", "none", "stale", 0, 0],
    ["page error X", "none", "stale", 0, 0],
    ["explainer W", "none", "stale", 0, 0],
    ["ask", "none", "stale", 0, 0],
    ...(["page ok W", "page ok X", "page error W", "page error X", "explainer W", "ask"] as Shown[]).flatMap((s): [Shown, Pending, "live" | "stale", number, number][] => [
      [s, "W", "stale", 0, 1],
      [s, "X", "stale", 0, 0],
      [s, "by name", "stale", 0, 0],
    ]),
  ];

  test("the table names all 30 reachable combinations", () => {
    expect(new Set(TABLE.map(([s, p, t]) => `${s}|${p}|${t}`)).size).toBe(30);
  });

  for (const [shown, pending, tok, now, after] of TABLE) {
    test(`shown ${shown}, pending ${pending}, token ${tok}: ${now} now, ${after} after`, async () => {
      setViewTeardown(() => {});
      const pressed = enterView("start");
      showIt[shown]();
      const t = tok === "live" ? viewToken() : pressed;
      if (tok === "stale") expect(viewIsLive(t)).toBe(false);
      const entry = pending === "none" ? null : beginPageEntry(targetOf[pending]);
      let reloads = 0;
      reloadIfLive(t, () => void reloads++, W);
      expect(reloads).toBe(now);
      if (entry) entry.enter(targetOf[pending] ?? W);
      await Promise.resolve();
      expect(reloads).toBe(after);
    });
  }

  test("a write with no relPath to compare keeps the token rule alone", () => {
    setViewTeardown(() => {});
    const pressed = enterView("start");
    beginPageEntry(W).enter(W);
    let reloads = 0;
    reloadIfLive(pressed, () => void reloads++);
    reloadIfLive(viewToken(), () => void reloads++);
    expect(reloads).toBe(1);
  });

  test("a re-arm is spent by the next page entry (failed, or another page) and dropped by a view entry; a reload left before it runs does not run", async () => {
    setViewTeardown(() => {});
    let reloads = 0;
    const pressed = enterView("start");
    const failing = beginPageEntry(W);
    reloadIfLive(pressed, () => void reloads++, W);
    failing.fail();
    beginPageEntry(W).enter(W);
    await Promise.resolve();
    // the failure spent it: nothing re-armed reaches the later success
    expect(reloads).toBe(0);
    beginPageEntry(W);
    reloadIfLive(pressed, () => void reloads++, W);
    beginPageEntry("X.md").enter("X.md"); // the newest click, on another page, paints
    beginPageEntry(W).enter(W);
    await Promise.resolve();
    expect(reloads).toBe(0);
    const w3 = beginPageEntry(W);
    reloadIfLive(pressed, () => void reloads++, W);
    w3.enter(W);
    enterView("ask"); // left before the deferred reload ran
    await Promise.resolve();
    expect(reloads).toBe(0);
    beginPageEntry(W);
    reloadIfLive(pressed, () => void reloads++, W);
    enterView("ask");
    beginPageEntry(W).enter(W);
    await Promise.resolve();
    expect(reloads).toBe(0);
  });
});

describe("every view entry goes through enterView (F22)", () => {
  const ENTRIES: [file: string, fn: string, kind: PaneViewKind][] = [
    ["wiki-browser.ts", "renderStart", "start"],
    ["wiki-browser.ts", "loadExplainer", "explainer"],
    ["wiki-browser.ts", "fetchAndRenderPage", "page"],
    ["wiki-browser.ts", "renderIssueGraph", "graph"],
    ["wiki-effort-controller.ts", "renderEffort", "effort"],
    ["wiki-areas-controller.ts", "renderArea", "area"],
    ["wiki-quiz-controller.ts", "renderQuiz", "quiz"],
    ["wiki-ask-controller.ts", "showAskAnswer", "ask"],
  ];

  test("each of the eight entries calls it with its kind, and nothing else does", async () => {
    // A page enters through `beginPageEntry`, whose `enter()` is the one `enterView("page")`.
    for (const [file, fn, kind] of ENTRIES) {
      expect(fnBody(await read(file), fn)).toContain(kind === "page" ? "beginPageEntry(target)" : `enterView("${kind}"`);
    }
    expect(fnBody(await read("wiki-pane-view.ts"), "beginPageEntry")).toContain('enterView("page", relPath)');
    const glob = new Bun.Glob("*.ts");
    let sites = 0;
    for await (const f of glob.scan({ cwd: new URL(".", import.meta.url).pathname })) {
      if (f.endsWith(".test.ts") || f === "wiki-pane-view.ts") continue;
      sites += code(await read(f)).join("\n").match(/\benterView\(/g)?.length ?? 0;
    }
    expect(sites).toBe(ENTRIES.length - 1);
  });

  test("the teardown is written once: the shown page's identity, hash, breadcrumb and agent runs are cleared only in leaveView", async () => {
    const shell = await read("wiki-browser.ts");
    const leave = fnBody(shell, "leaveView");
    const outside = code(shell.replace(leave, "")).join("\n");
    for (const call of [/currentPageHash = null/, /hideBreadcrumb\(\);/, /abortAgentRuns\(\);/, /setCurrentName\(null\);/]) {
      expect(leave).toMatch(call);
      expect(outside).not.toMatch(call);
    }
    // The page's own identity lands with its response, the one other writer.
    expect(outside.match(/\bsetCurrentRelPath\(/g)?.length).toBe(2); // its definition and the page response
    expect(fnBody(shell, "fetchAndRenderPage")).toContain("setCurrentRelPath(data.meta.relPath || null)");
    for (const f of ["wiki-effort-controller.ts", "wiki-areas-controller.ts", "wiki-quiz-controller.ts", "wiki-ask-controller.ts"]) {
      const src = code(await read(f)).join("\n");
      expect(/\b(abortAgentRuns|setCurrentName|clearShownPage|consumeUrlLens|setAtlasFull)\(/.test(src)).toBe(false);
    }
  });

  test("no second liveness counter is left beside the token", async () => {
    for (const f of ["wiki-browser.ts", "wiki-effort-controller.ts", "wiki-areas-controller.ts", "wiki-ask-controller.ts"]) {
      expect(/\b(pageViewSeq|pageFetchSeq)\b/.test(await read(f))).toBe(false);
    }
  });
});
