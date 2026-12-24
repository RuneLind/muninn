/**
 * A capture whose summary huginn did not store says so on its job card, and a
 * blank model answer fails the capture before anything is ingested.
 *
 * Drives the REAL summarizer of every capture vertical that ingests through
 * `ingestSummary` against a huginn on loopback, reads the job back over the real
 * stream route, and hands that event to the real job card. Only the model call,
 * the source drafter and the yt-dlp/whisper/ffmpeg steps are mocked.
 *
 * RUNS IN ITS OWN `bun test` PROCESS: `mock.module` (see mock-isolation.test.ts).
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { Hono } from "hono";
import type { BotConfig } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import type { SummaryNotSaved } from "../../summaries/job-store.ts";
import { SHIPPED_CAPTURE_PRESETS, findCapturePreset } from "../../summaries/presets.ts";
import { BLANK_SUMMARY_ERROR } from "../../utils/summary-parser.ts";
import { escHtml } from "../views/components/escape.ts";
import { sumJobCardHtml, sumJobCardScript, sumJobCardStyles } from "../views/components/sum-job-card.ts";

const GOOD_ANSWER = "CATEGORY: ai/rag\n\nSUMMARY:\n## Key takeaways\n\n- Invented point.";
let answer = GOOD_ANSWER;
mock.module("../../ai/one-shot.ts", () => ({
  executeOneShot: async (_p: string, _c: unknown, _b: unknown, opts?: { onProgress?: (e: unknown) => void }) => {
    opts?.onProgress?.({ type: "text_delta", text: answer });
    return { result: answer, outputTokens: 1, inputTokens: 1, wallClockMs: 1 };
  },
  connectorCapabilities: () => ({ supportsExtraDirs: true, supportsThinkingBudget: true }),
}));

let drafts = 0;
mock.module("../../gardener/source-drafter-run.ts", () => ({ triggerSourceDraftFromCapture: () => void drafts++ }));

const realMedia = await import("../../video/media.ts");
let clipUrl = "";
mock.module("../../video/media.ts", () => ({
  ...realMedia,
  downloadVideo: async (_url: string, workDir: string) => ({
    videoPath: join(workDir, "video.mp4"),
    id: "7000000001",
    title: "Invented clip",
    duration: 20,
    uploader: "invented",
    canonicalUrl: clipUrl,
  }),
  transcribeVideo: async () => "Invented words about nothing.",
  extractKeyframes: async () => [],
}));

/** What huginn answers an ingest with, and every ingest it received. */
let ingestAnswer: () => Response = () => Response.json({ file_path: "ai/rag/Invented.md", similar: [] });
let ingests = 0;
const huginn = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/api/youtube/transcript/")) return Response.json({ transcript: "Invented words." });
    if (path.endsWith("/ingest")) {
      ingests++;
      await req.text();
      return ingestAnswer();
    }
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => huginn.stop(true));

const config = { knowledgeApiUrl: `http://127.0.0.1:${huginn.port}`, claudeTimeoutMs: 120_000 } as unknown as Config;
const bot = { name: "invented", dir: "/tmp/invented", model: "sonnet" } as unknown as BotConfig;
const preset = findCapturePreset(SHIPPED_CAPTURE_PRESETS, "standard")!;

const youtube = { ...(await import("../../youtube/state.ts")), ...(await import("../../youtube/summarizer.ts")) };
const vimeo = { ...(await import("../../vimeo/state.ts")), ...(await import("../../vimeo/summarizer.ts")) };
const tiktok = { ...(await import("../../tiktok/state.ts")), ...(await import("../../tiktok/summarizer.ts")) };
const xArticle = { ...(await import("../../x-article/state.ts")), ...(await import("../../x-article/summarizer.ts")) };
const { summarizeXVideo } = await import("../../x-article/video.ts");
const article = { ...(await import("../../article/state.ts")), ...(await import("../../article/summarizer.ts")) };
const { registerSummaryVertical } = await import("./summary-vertical.ts");

const framesRoot = join(tmpdir(), "muninn-not-saved-no-frames");
const URLS = { yt: "https://www.youtube.com/watch?v=invented001", x: "https://x.com/invented/status/7000000001" };
const linkDeps = { resolveRedirect: async () => null, repoLine: async () => null };

interface Vertical {
  name: string;
  store: Pick<typeof youtube, "getJob" | "getRecentJobs" | "subscribe">;
  /** Run one capture to its end; answers the job id. */
  capture: () => Promise<string>;
}
const asStore = (s: unknown) => s as Vertical["store"];
const VERTICALS: Vertical[] = [
  {
    name: "youtube",
    store: youtube,
    capture: async () => {
      const id = youtube.createJob("invented001", "Invented talk", URLS.yt);
      await youtube.summarizeVideo(id, "invented001", "Invented talk", config, bot, {
        frames: false,
        preset,
        deps: { probeVideoInfo: async () => null, fetchAuthor: async () => undefined, repoLine: async () => null, framesRoot },
      });
      return id;
    },
  },
  {
    name: "vimeo",
    store: asStore(vimeo),
    capture: async () => {
      const url = "https://vimeo.com/7000000001";
      const id = vimeo.createJob("7000000001", "Invented talk", url);
      const track = { lang: "en", label: "English", vttUrl: "https://captions.vimeo.com/captions/m.vtt?sig=y" };
      await vimeo.summarizeVimeo(
        id,
        {
          videoId: "7000000001", url, title: "Invented talk", durationSec: 60, uploadDate: "", author: "",
          thumbnailUrl: "", speaker: "", preset, lang: "talk", frames: false,
        },
        config,
        bot,
        {
          harvest: async () => ({ videoId: "7000000001", title: "", durationSec: 0, tracks: [track] }),
          downloadVtt: async () => "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nInvented words, one.\n\n00:00:05.000 --> 00:00:09.000\nInvented words, two.\n",
        },
      );
      return id;
    },
  },
  {
    name: "short video (tiktok)",
    store: asStore(tiktok),
    capture: async () => {
      clipUrl = "https://www.tiktok.com/@invented/video/7000000001";
      const id = tiktok.createJob("7000000001", "Invented clip", clipUrl);
      await tiktok.summarizeTikTok(id, clipUrl, "Invented clip", config, bot, { preset, frames: false });
      return id;
    },
  },
  {
    name: "short video (x)",
    store: asStore(xArticle),
    capture: async () => {
      clipUrl = URLS.x;
      const id = xArticle.createJob("7000000001", "Invented clip", URLS.x, "");
      await summarizeXVideo(id, URLS.x, "Invented clip", config, bot, { preset, frames: false });
      return id;
    },
  },
  {
    name: "x article",
    store: asStore(xArticle),
    capture: async () => {
      const id = xArticle.createJob("7000000001", "Invented thread", URLS.x, "invented");
      await xArticle.summarizeArticle(id, "7000000001", "Invented thread", URLS.x, "invented", "Invented body.", config, bot, linkDeps);
      return id;
    },
  },
  {
    name: "article",
    store: asStore(article),
    capture: async () => {
      const id = article.createJob("Invented article", "https://example.org/invented", "");
      // The link gives the text a `## Links` section, which must not make a blank summary look written.
      await article.summarizeArticle(id, "Invented article", "https://example.org/invented", "", "Read https://example.org/paper.", config, bot, linkDeps);
      return id;
    },
  },
];

/** The job card's real markup and script, fed the events the stream route really sends for this job. */
async function cardFor(v: Vertical, jobId: string) {
  const app = new Hono();
  registerSummaryVertical(app, config, {
    apiBase: "/api/v", collection: "c", completeCarriesSummary: true, store: v.store as never,
  });
  const body = await (await app.request(`/api/v/stream/${jobId}`)).text();
  const window = new Window();
  const { document } = window;
  document.head.innerHTML = `<style>${sumJobCardStyles()}</style>`;
  document.body.innerHTML = sumJobCardHtml();
  let handlers: Record<string, (e: { data: string }) => void> = {};
  const card = new Function(
    "document", "esc", "sseClient", "SOURCES", "VIMEO_MAX_DURATION_SEC", "fetch", "openSummaryDoc",
    `${sumJobCardScript()}; return { showJob, connectSSE };`,
  )(
    document,
    escHtml,
    (_u: string, h: typeof handlers) => ((handlers = h), { close() {} }),
    {},
    10_800,
    async () => ({ ok: false }),
    () => {},
  ) as { showJob: (...a: unknown[]) => void; connectSSE: (id: string) => void };
  card.showJob(jobId, "Invented", "https://example.org/", "youtube");
  card.connectSSE(jobId);
  // A live region announces a change only if it was rendered before the text came.
  const note = document.getElementById("jobNotSaved")!;
  const line = () => ({
    tag: (note.cloneNode(false) as typeof note).outerHTML,
    display: window.getComputedStyle(note).display,
    childNodes: note.childNodes.length,
  });
  const before = line();
  // Only for the empty line: happy-dom's `:empty` also matches an element with text.
  const emptyPadding = window.getComputedStyle(note).padding;
  for (const block of body.trim().split("\n\n")) {
    const event = /^event: (.*)$/m.exec(block)![1]!;
    handlers[event]!({ data: /^data: (.*)$/m.exec(block)![1]! });
  }
  return {
    badge: document.getElementById("statusBadge")!.textContent.trim(),
    note: note.textContent,
    before,
    emptyPadding,
    after: line(),
    summary: document.getElementById("summaryArea")!.textContent,
    showNext: () => {
      card.showJob("next", "Next", "https://example.org/", "youtube");
      return line();
    },
  };
}

const NOT_SAVED = "This summary was not saved. Capture it again to save it.";
const MAYBE = "This summary may not have been saved. A saved summary can take a while to show up in the summaries list, so check there before you capture it again.";

beforeEach(() => {
  answer = GOOD_ANSWER;
  ingestAnswer = () => Response.json({ file_path: "ai/rag/Invented.md", similar: [] });
  ingests = 0;
  drafts = 0;
});

for (const v of VERTICALS) {
  describe(v.name, () => {
    const cases: [string, () => Response, SummaryNotSaved][] = [
      ["500", () => new Response("boom", { status: 500 }), { mayHaveWritten: true, message: MAYBE }],
      ["400", () => new Response("no", { status: 400 }), { mayHaveWritten: false, message: NOT_SAVED }],
      ["200 without a file_path", () => Response.json({ status: "ingested" }), { mayHaveWritten: true, message: MAYBE }],
    ];
    for (const [status, reply, notSaved] of cases) {
      test(`huginn answers ${status}: complete, marked not saved, and the card says it`, async () => {
        ingestAnswer = reply;
        const id = await v.capture();
        const job = v.store.getJob(id)!;
        expect(job.status).toBe("complete");
        expect(job.notSaved).toEqual(notSaved);
        expect(ingests).toBe(1);
        const card = await cardFor(v, id);
        expect(card.badge).toBe("Complete");
        expect(card.note).toBe(notSaved.message);
        expect(card.summary).toContain("Invented point.");
        // The empty line is rendered, with no box of its own; only its text changes.
        const tag = '<div class="job-not-saved" id="jobNotSaved" role="status"></div>';
        expect(sumJobCardHtml()).toContain(tag);
        expect(card.before).toEqual({ tag, display: "block", childNodes: 0 });
        expect(card.emptyPadding).toBe("0px");
        expect(card.after).toEqual({ tag, display: "block", childNodes: 1 });
        // The next job on the same card starts clean.
        expect(card.showNext()).toEqual(card.before);
      });
    }

    test("a stored summary carries no such field, and the card no message", async () => {
      const id = await v.capture();
      const job = v.store.getJob(id)!;
      expect(job.status).toBe("complete");
      expect("notSaved" in job).toBe(false);
      expect((await cardFor(v, id)).note).toBe("");
    });

    for (const [name, text] of [
      ["an empty answer", ""],
      ["a whitespace answer", " \n\t\n"],
      ["only a CATEGORY line", "CATEGORY: ai/rag"],
      ["an envelope with nothing in it", "CATEGORY:\n\nSUMMARY:\n"],
      ["a zero-width character in the envelope", "CATEGORY: ai/rag\n\nSUMMARY:\n\u200b"],
      ["an empty code fence in the envelope", "CATEGORY: ai/rag\n\nSUMMARY:\n```markdown\n```"],
    ] as const) {
      test(`${name} fails the job and ingests nothing`, async () => {
        answer = text;
        const job = v.store.getJob(await v.capture())!;
        expect(job.status).toBe("error");
        expect(job.error).toBe(BLANK_SUMMARY_ERROR);
        expect(ingests).toBe(0);
        expect(drafts).toBe(0);
      });
    }
  });
}

test("a LINKS pick beside a blank summary is still a blank summary", async () => {
  answer = "CATEGORY: ai/rag\nLINKS: 1\n\nSUMMARY:\n";
  const v = VERTICALS.find((x) => x.name === "article")!;
  const job = v.store.getJob(await v.capture())!;
  expect(job.status).toBe("error");
  expect(ingests).toBe(0);
});
