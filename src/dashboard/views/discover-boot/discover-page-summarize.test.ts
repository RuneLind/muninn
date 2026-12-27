/**
 * Summarize on the Discover page (architecture review 2026-11-16, F17), driven
 * through the real `bootDiscoverPage` in happy-dom with `fetch` stubbed: a
 * capture job that fails puts the video back (only while it is still `queued`)
 * and re-enables Summarize; a job that succeeds leaves it queued; Undo of a dismissal
 * after a failed job brings the video back actionable, not stuck queued, also when the job fails
 * while the Undo write is in flight; a later Summarize replaces the earlier attempt's record. The page follows
 * jobs through one poll of `GET /api/youtube/jobs`, never a stream per click.
 * Invented ids only (public repo).
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): this
 * file installs happy-dom's globals over Bun's own for the life of the process,
 * so it runs in a `bun test` link of its own in every chain.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { DiscoverShelf } from "../../../db/youtube-discover.ts";
import { BLANK_SUMMARY_ERROR } from "../../../utils/summary-parser.ts";

const g = globalThis as unknown as Record<string, unknown>;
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
}

const V1 = "vidAAAAAAA1";
const V2 = "vidBBBBBBB2";
const V3 = "vidCCCCCCC3";
const V4 = "vidDDDDDDD4";
const V5 = "vidEEEEEEE5";
const V6 = "vidFFFFFFF6";
const V7 = "vidGGGGGGG7";
const V8 = "vidHHHHHHH8";
const V9 = "vidIIIIIII9";
const V10 = "vidJJJJJJ10";
const V11 = "vidKKKKKK11";
const TITLES: Record<string, string> = {
  [V6]: `  <img src=x> ${"\u{1F6A2}".repeat(80)}`,
  [V7]: "",
  [V10]: "\u{1F6A2}".repeat(60),
  [V11]: "\u{1F6A2}".repeat(61),
};
const hit = (videoId: string, rank: number) => ({
  videoId,
  title: TITLES[videoId] ?? `Video ${videoId}`,
  channel: "Invented",
  durationSec: 600,
  viewCount: 10,
  score: 0.8,
  why: "fits",
  query: "agent evals",
  rank,
  state: "new" as const,
  details: null,
});
const SHELF: DiscoverShelf = {
  runId: "00000000-0000-4000-8000-000000000001",
  seedSource: "youtube",
  seedDocId: "ai/Invented seed.md",
  seedTitle: "Invented seed",
  seedVideoId: null,
  seedCategory: "ai",
  seedDate: "2026-11-20",
  queries: [{ query: "agent evals", why: "same" }],
  searched: 5,
  known: 0,
  origin: "watcher",
  failed: 0,
  createdAt: Date.parse("2026-11-20T12:00:00Z"),
  hits: [hit(V1, 1), hit(V2, 2), hit(V3, 3), hit(V4, 4), hit(V5, 5), hit(V6, 6), hit(V7, 7), hit(V8, 8), hit(V9, 9), hit(V10, 10), hit(V11, 11)],
};

/** The server's side: each video's state, each job's status, and every URL asked. */
const serverState = new Map<string, string>([V1, V2, V3, V4, V5, V6, V7, V8, V9, V10, V11].map((v) => [v, "new"]));
const jobs = new Map<string, { status: string; error?: string; notSaved?: { mayHaveWritten: boolean; message: string } }>();
const fetched: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Videos whose next Summarize the server answers `duplicate` (already captured, no job). */
const duplicates = new Set<string>();
/** A state write held before it commits, while `hold` matches it; `release` lets it through. */
let hold: ((body: Record<string, string>) => boolean) | null = null;
let held: { body: Record<string, string>; release: () => void } | null = null;
/** Every conditional write the server refused, as `<videoId>:<state>`. */
const refused: string[] = [];

async function stubFetch(input: unknown, init?: { method?: string; body?: unknown }): Promise<Response> {
  const url = String(input);
  fetched.push(url);
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
  if (url === "/api/youtube/summarize") {
    if (duplicates.delete(body.video_id!)) return json(200, { duplicate: true });
    const id = `job-${body.video_id}`;
    jobs.set(id, { status: "summarizing" });
    return json(200, { job_id: id });
  }
  if (url === "/api/summaries/discover/state") {
    if (hold?.(body)) {
      hold = null;
      await new Promise<void>((release) => (held = { body, release }));
    }
    if (body.ifState && serverState.get(body.videoId!) !== body.ifState) {
      refused.push(`${body.videoId}:${body.state}`);
      return json(409, { error: "changed", code: "state_changed" });
    }
    serverState.set(body.videoId!, body.state!);
    return json(200, { videoId: body.videoId, state: body.state });
  }
  if (url.startsWith("/api/youtube/jobs")) return json(200, { jobs: [...jobs].map(([id, j]) => ({ id, ...j })) });
  return json(404, { error: "not stubbed" });
}

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const card = (v: string) => document.querySelector<HTMLElement>(`.dsc-card[data-video="${v}"]`);
const sumBtn = (v: string) => card(v)?.querySelector<HTMLButtonElement>('[data-act="sum"]') ?? null;
const toastText = () => document.getElementById("dscToast")?.textContent ?? "";

beforeAll(async () => {
  installWindow(new GlobalWindow({ url: "http://localhost:3011/summaries/discover" }));
  g.fetch = stubFetch;
  document.body.innerHTML =
    `<span id="dscCount"></span><main id="dscMain"></main>` +
    `<div id="dscDrawerBg" hidden></div><aside id="dscDrawer" hidden></aside>` +
    `<div id="dscToast"></div><div id="dscAnnounce"></div>` +
    `<script type="application/json" id="dscData">${JSON.stringify({ shelves: [SHELF], hidden: 0 })}</script>`;
  const client = await import("../components/discover-page-client.ts");
  client.__setDiscoverJobPollMsForTest(5);
  client.bootDiscoverPage();
});

afterAll(() => restoreGlobals());

describe("Summarize follows the capture job (F17)", () => {

  test("dismissed while the job ran, then the job fails: it stays dismissed", async () => {
    sumBtn(V2)!.click();
    await until(() => sumBtn(V2)?.textContent === "✓ Queued", "queued");
    card(V2)!.querySelector<HTMLButtonElement>('[data-act="dismiss"]')!.click();
    await until(() => card(V2) === null, "dismissed");
    expect(serverState.get(V2)).toBe("dismissed");
    jobs.set(`job-${V2}`, { status: "error", error: "Transcript unavailable" });
    await until(() => toastText().includes("The summary failed"), "failure toast");
    expect(serverState.get(V2)).toBe("dismissed");
    expect(card(V2)).toBeNull();
    expect(toastText()).not.toContain("still marked queued");
  });

  test("dismissed while the job ran, the job fails, then Undo: back to new with Summarize, never a stuck queued", async () => {
    sumBtn(V4)!.click();
    await until(() => sumBtn(V4)?.textContent === "✓ Queued", "queued");
    card(V4)!.querySelector<HTMLButtonElement>('[data-act="dismiss"]')!.click();
    await until(() => card(V4) === null, "dismissed");
    jobs.set(`job-${V4}`, { status: "error", error: "Transcript unavailable" });
    await until(() => toastText().includes("The summary failed: Transcript unavailable."), "failure toast");
    expect(serverState.get(V4)).toBe("dismissed");
    document.querySelector<HTMLButtonElement>("#dscToast [data-undo]")!.click();
    await until(() => card(V4) !== null, "restored card");
    expect(serverState.get(V4)).toBe("new");
    expect(sumBtn(V4)!.textContent).toBe("Summarize");
    expect(sumBtn(V4)!.getAttribute("aria-disabled")).toBeNull();
  });

  test("a finished summary that was not saved puts the video back to Summarize and says so", async () => {
    sumBtn(V8)!.click();
    await until(() => sumBtn(V8)?.textContent === "✓ Queued", "queued");
    jobs.set(`job-${V8}`, { status: "complete", notSaved: { mayHaveWritten: false, message: "Invented: not saved." } });
    await until(() => toastText() === `“Video ${V8}”: Invented: not saved.`, "the not-saved toast");
    await until(() => sumBtn(V8)?.textContent === "Summarize", "back to Summarize");
    expect(serverState.get(V8)).toBe("new");
  });

  test("the toast names the video by its title, as text and cut, or by its id", async () => {
    const said = async (v: string) => {
      sumBtn(v)!.click();
      await until(() => sumBtn(v)?.textContent === "✓ Queued", "queued");
      jobs.set(`job-${v}`, { status: "error", error: "Transcript unavailable" });
      await until(() => toastText().includes("The summary failed"), "failure toast");
      return toastText();
    };
    const failed = "The summary failed: Transcript unavailable. You can try again.";
    expect(await said(V6)).toBe(`“<img src=x> ${"\u{1F6A2}".repeat(47)}…”: ${failed}`);
    expect(document.querySelector("#dscToast img")).toBeNull();
    document.getElementById("dscToast")!.textContent = "";
    expect(await said(V7)).toBe(`“${V7}”: ${failed}`);
    // The limit itself: 60 characters stand, one more is cut to 59 and an ellipsis.
    for (const [v, name] of [[V10, "\u{1F6A2}".repeat(60)], [V11, `${"\u{1F6A2}".repeat(59)}…`]] as const) {
      document.getElementById("dscToast")!.textContent = "";
      expect(await said(v)).toBe(`“${name}”: ${failed}`);
    }
  });

  test("a job that succeeds leaves the video queued", async () => {
    sumBtn(V3)!.click();
    await until(() => sumBtn(V3)?.textContent === "✓ Queued", "queued");
    jobs.set(`job-${V3}`, { status: "complete" });
    const polls = fetched.filter((u) => u.startsWith("/api/youtube/jobs")).length;
    await until(() => fetched.filter((u) => u.startsWith("/api/youtube/jobs")).length > polls, "a poll after completion");
    expect(serverState.get(V3)).toBe("queued");
    expect(sumBtn(V3)!.textContent).toBe("✓ Queued");
    // Nothing followed any more: the page stops polling.
    const settledPolls = fetched.filter((u) => u.startsWith("/api/youtube/jobs")).length;
    await new Promise((r) => setTimeout(r, 50));
    expect(fetched.filter((u) => u.startsWith("/api/youtube/jobs")).length).toBe(settledPolls);
    // Never a stream per click.
    expect(fetched.some((u) => u.includes("/api/youtube/stream/"))).toBe(false);
  });
});

describe("the failure toast ends each sentence once and invites once", () => {
  /** The toast `summarizeFlow` ends on for a capture that failed with `message`; `undo` is the put-back's answer. */
  const toastFor = async (message: string, undo: string | null) => {
    const { summarizeFlow } = await import("../components/discover-page-client.ts");
    let last = "";
    await summarizeFlow("new", {
      name: "V",
      start: async () => ({ ok: true, status: 200, data: { job_id: "j" } }),
      setState: async () => null,
      putBack: async () => undo,
      follow: async () => ({ end: "error", message }),
      toast: (m) => void (last = m),
      settled: () => {},
    });
    return last.replace("“V”: The summary failed: ", "");
  };
  const CAN = "You can try again.";

  test.each([
    ["no full stop", "Transcript unavailable", `Transcript unavailable. ${CAN}`],
    ["a full stop", "Transcript unavailable.", `Transcript unavailable. ${CAN}`],
    ["trailing space", "Transcript unavailable. \n", `Transcript unavailable. ${CAN}`],
    ["an ellipsis", "The text was cut…", `The text was cut… ${CAN}`],
    ["a quoted sentence", 'It said "Not here."', `It said "Not here." ${CAN}`],
    ["a bracket", "Upstream failed (HTTP 502)", `Upstream failed (HTTP 502). ${CAN}`],
    ["a colon with nothing after it", "yt-dlp exited 1: ", `yt-dlp exited 1. ${CAN}`],
    ["the blank summary", BLANK_SUMMARY_ERROR, BLANK_SUMMARY_ERROR],
    ["an invitation of its own", "The service is busy, please try again later", "The service is busy, please try again later."],
    ["a re-run's own advice", "It timed out. Reload it before retrying.", "It timed out. Reload it before retrying."],
  ])("%s", async (_, message, want) => {
    expect(await toastFor(message, null)).toBe(want);
    // Not put back: the button is off, so the toast adds no invitation of its own.
    const body = want.replace(` ${CAN}`, "");
    expect(await toastFor(message, "Could not save (HTTP 500).")).toBe(`${body} It is still marked queued: Could not save (HTTP 500).`);
    expect(await toastFor(message, "locked")).toBe(`${body} It is still marked queued: locked.`);
    expect(await toastFor(message, "changed")).toBe(body);
  });
});

describe("Undo after Summarize (F17 fix round 2 batch 2)", () => {
  const heldNow = () => held as { body: Record<string, string>; release: () => void } | null;
  const dismissAndWait = async (v: string) => {
    card(v)!.querySelector<HTMLButtonElement>('[data-act="dismiss"]')!.click();
    await until(() => card(v) === null && serverState.get(v) === "dismissed", "dismissed");
  };
  const undo = () => document.querySelector<HTMLButtonElement>("#dscToast [data-undo]")!.click();

  test("the summary turns out not saved while the Undo write is in flight: Undo ends at new with Summarize", async () => {
    sumBtn(V9)!.click();
    await until(() => sumBtn(V9)?.textContent === "✓ Queued", "queued");
    await dismissAndWait(V9);
    hold = (b) => b.videoId === V9 && b.state === "queued" && !b.ifState;
    undo();
    await until(() => heldNow() !== null, "the Undo write held");
    jobs.set(`job-${V9}`, { status: "complete", notSaved: { mayHaveWritten: true, message: "Invented: maybe not saved." } });
    await until(() => refused.includes(`${V9}:new`), "the put-back refused while dismissed");
    heldNow()!.release();
    await until(() => sumBtn(V9)?.textContent === "Summarize", "back to Summarize");
    expect(serverState.get(V9)).toBe("new");
    expect(toastText()).toBe(`“Video ${V9}”: Invented: maybe not saved.`);
    held = null;
  });

  test("the job fails while the Undo write is in flight: the put-back meets the dismissal, then Undo still ends at new with Summarize", async () => {
    sumBtn(V5)!.click();
    await until(() => sumBtn(V5)?.textContent === "✓ Queued", "queued");
    await dismissAndWait(V5);
    hold = (b) => b.videoId === V5 && b.state === "queued" && !b.ifState;
    undo();
    await until(() => heldNow() !== null, "the Undo write held");
    jobs.set(`job-${V5}`, { status: "error", error: "Transcript unavailable" });
    await until(() => refused.includes(`${V5}:new`), "the put-back refused while dismissed");
    expect(serverState.get(V5)).toBe("dismissed");
    heldNow()!.release();
    await until(() => sumBtn(V5)?.textContent === "Summarize", "back to Summarize");
    expect(serverState.get(V5)).toBe("new");
    expect(sumBtn(V5)!.getAttribute("aria-disabled")).toBeNull();
    expect(toastText()).toBe(`“Video ${V5}”: The summary failed: Transcript unavailable. You can try again.`);
  });
});

describe("the job follower after a give-up (architecture review 2026-12-07, F13)", () => {
  test("a capture followed after the follower gave up on one gets its own allowance: one failed poll does not settle it lost", async () => {
    const { createJobFollower, DSC_JOB_POLL_MAX_FAILS } = await import("../components/discover-page-client.ts");
    let down = true;
    // The poll timer is driven by hand: one `poll()` runs one scheduled tick.
    const timers: (() => void)[] = [];
    const follower = createJobFollower({
      fetchJobs: async () => {
        if (down) throw new TypeError("network down");
        return [{ id: "job-2", status: "complete" }];
      },
      setTimer: (fn) => void timers.push(fn),
    });
    const poll = async () => {
      timers.shift()!();
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    };
    // The first capture: every poll fails until the follower gives up on it.
    let first: unknown = null;
    void follower.follow("job-1").then((e) => (first = e));
    for (let i = 0; i < DSC_JOB_POLL_MAX_FAILS; i++) await poll();
    expect(first).toEqual({ end: "lost" });
    // The next capture: its first poll fails once, then the read comes back.
    let end: unknown = null;
    void follower.follow("job-2").then((e) => (end = e));
    await poll();
    expect(end).toBe(null);
    down = false;
    await poll();
    expect(end).toEqual({ end: "complete" });
  });
});
