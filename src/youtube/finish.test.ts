/**
 * The YouTube post-model tail, driven OUTSIDE a capture job — which is exactly
 * how PR 3's re-run will call it.
 *
 * The whole point of the extraction is that a caller who is not `summarizeVideo`
 * gets the same four steps: parse, enforce, copy, repair. These cases drive real
 * files through it, because the last two steps are a filesystem copy and a
 * rewrite that depends on what the copy managed.
 */

import { test, expect, describe, beforeEach, afterAll } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishYouTubeSummary } from "./finish.ts";
import { summaryFactcheckBody } from "../summaries/factcheck-body.ts";
import { splitLinksSection } from "../summaries/links-section.ts";
import type { CaptureFrame } from "../summaries/frames.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

const VIDEO_ID = "dQw4w9WgXcQ";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  await resetLogging();
});

/**
 * Configured PER TEST with `reset: true`, the `src/video/short-video-finish.test.ts` shape:
 * `bun test` runs many files in one process and any of them may have configured
 * logtape first, so a once-per-file `configure` is a sink another file can take
 * away.
 */
let logs: LogRecord[] = [];
beforeEach(async () => {
  logs = [];
  await configure({
    sinks: { capture: (r: LogRecord) => logs.push(r) },
    loggers: [
      { category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" },
      { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" },
    ],
    reset: true,
  });
});

/** Every record this TAIL wrote — not the frames seam's, which has its own category. */
function tailLogs(): LogRecord[] {
  return logs.filter((r) => r.category[1] === "youtube");
}

function tmpRoot(prefix: string): string {
  const d = testTempDirSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}

/** Frames on disk, at the given seconds — `missing` names ones that are listed but absent. */
function frames(seconds: readonly number[], missing: readonly number[] = []): {
  frames: CaptureFrame[];
  dir: string;
} {
  const dir = join(tmpRoot("yt-finish-work-"), "frames");
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    frames: seconds.map((t) => {
      const path = join(dir, `${t}.jpg`);
      if (!missing.includes(t)) writeFileSync(path, `jpeg-${t}`);
      return { path, tSeconds: t };
    }),
  };
}

function quote(sec: number): string {
  return `![Slide at 00:00:${String(sec).padStart(2, "0")}](/api/frames/youtube/${VIDEO_ID}/${sec}.jpg)`;
}

describe("finishYouTubeSummary", () => {
  test("parses the envelope and tells the caller the category once", async () => {
    const seen: string[] = [];
    const out = await finishYouTubeSummary({
      raw: "CATEGORY: ai/rag\n\nSUMMARY:\n### Heading\n- point",
      jobId: "j1",
      videoId: VIDEO_ID,
      frames: [],
      visualDetail: "selected",
      framesRoot: tmpRoot("yt-finish-root-"),
      onCategory: (c) => seen.push(c),
    });
    expect(out.category).toBe("ai/rag");
    expect(out.summary).toBe("### Heading\n- point");
    expect(seen).toEqual(["ai/rag"]);
  });

  test("a quote of a second this capture never extracted is removed, not served", async () => {
    const root = tmpRoot("yt-finish-root-");
    const { frames: fs } = frames([30]);
    const out = await finishYouTubeSummary({
      raw: `CATEGORY: ai/rag\n\nSUMMARY:\n${quote(30)}\n\n${quote(99)}`,
      jobId: "j2",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "selected",
      framesRoot: root,
    });
    expect(out.summary).toContain(`/${VIDEO_ID}/30.jpg`);
    expect(out.summary).not.toContain(`/${VIDEO_ID}/99.jpg`);
    expect(out.referenced).toEqual([30]);
    expect(out.kept).toEqual([30]);
    expect(readdirSync(join(root, "youtube", VIDEO_ID))).toEqual(["30.jpg"]);
  });

  test("a frame the copy could NOT keep loses its reference from the stored text", async () => {
    const root = tmpRoot("yt-finish-root-");
    // Listed in the manifest, but the file was never written — the copy skips it.
    const { frames: fs } = frames([30, 60], [60]);
    const out = await finishYouTubeSummary({
      raw: `CATEGORY: ai/rag\n\nSUMMARY:\n${quote(30)}\n\n${quote(60)}`,
      jobId: "j3",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "selected",
      framesRoot: root,
    });
    expect(out.referenced).toEqual([30, 60]);
    expect(out.kept).toEqual([30]);
    expect(out.unserved).toEqual([60]);
    expect(out.summary).toContain(`/${VIDEO_ID}/30.jpg`);
    expect(out.summary).not.toContain(`/${VIDEO_ID}/60.jpg`);
  });

  test("the POLICY binds: `selected` caps the whole summary at eight distinct frames", async () => {
    const root = tmpRoot("yt-finish-root-");
    const seconds = Array.from({ length: 12 }, (_, i) => (i + 1) * 10);
    const { frames: fs } = frames(seconds);
    const out = await finishYouTubeSummary({
      raw: `CATEGORY: ai/rag\n\nSUMMARY:\n${seconds.map((s) => quote(s)).join("\n\n")}`,
      jobId: "j4",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "selected",
      framesRoot: root,
    });
    expect(out.selected).toEqual(seconds);
    expect(out.referenced).toHaveLength(8);
    expect(out.kept).toHaveLength(8);
  });

  test("the visual-detail argument is READ: an appendix survives `detailed` and is cut under `selected`", async () => {
    const inline = [10, 20, 30, 40];
    const appendix = [50, 60, 70, 80, 90, 100];
    const { frames: fs } = frames([...inline, ...appendix]);
    const raw =
      `CATEGORY: ai/rag\n\nSUMMARY:\n${inline.map((s) => quote(s)).join("\n\n")}\n\n` +
      `## Visual reference\n\n${appendix.map((s) => `${quote(s)}\nWhy this one is here.`).join("\n\n")}`;

    const selected = await finishYouTubeSummary({
      raw,
      jobId: "j5a",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "selected",
      framesRoot: tmpRoot("yt-finish-root-"),
    });
    const detailed = await finishYouTubeSummary({
      raw,
      jobId: "j5b",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "detailed",
      framesRoot: tmpRoot("yt-finish-root-"),
    });

    // `selected` has no appendix at all — the section goes whole, captions included.
    expect(selected.referenced).toEqual(inline);
    expect(selected.summary).not.toContain("## Visual reference");
    expect(selected.summary).not.toContain("Why this one is here.");
    // `detailed` keeps all ten, well under its 20-frame total.
    expect(detailed.referenced).toEqual([...inline, ...appendix]);
    expect(detailed.summary).toContain("## Visual reference");
    expect(detailed.summary).not.toBe(selected.summary);
  });

  test("a copy failure does not fail the capture: the text comes back repaired, with a log line", async () => {
    // A regular FILE where the served root should be: `mkdir` inside the copy
    // fails with ENOTDIR, so the whole seam throws rather than one file failing.
    // The capture's text is already on the reader's screen at this point — a
    // throw here would turn a served-picture problem into a failed job.
    const rootFile = join(tmpRoot("yt-finish-root-"), "not-a-dir");
    writeFileSync(rootFile, "not a directory");
    const { frames: fs } = frames([30]);
    const out = await finishYouTubeSummary({
      raw: `CATEGORY: ai/rag\n\nSUMMARY:\nbefore\n\n${quote(30)}\n\nafter`,
      jobId: "j8",
      videoId: VIDEO_ID,
      frames: fs,
      visualDetail: "selected",
      framesRoot: rootFile,
    });
    expect(out.category).toBe("ai/rag");
    expect(out.kept).toEqual([]);
    expect(out.unserved).toEqual([30]);
    // The promise of a picture is removed rather than stored and then 404'd.
    expect(out.summary).not.toContain(`/${VIDEO_ID}/30.jpg`);
    expect(out.summary).toContain("before");
    expect(out.summary).toContain("after");
    expect(
      tailLogs().some(
        (r) => r.level === "error" && String(r.message).includes("keeping quoted frames failed"),
      ),
    ).toBe(true);
  });
});

describe("the descriptions of the kept slides", () => {
  /** Runs the tail over slides 30 and 60, quoting `quoted`, with `notes` on the frames. */
  async function run(root: string, quoted: number[], notes: Record<number, string>, missing: number[] = []) {
    const { frames: fs } = frames([30, 60], missing);
    return finishYouTubeSummary({
      raw: `CATEGORY: ai/rag\n\nSUMMARY:\n${["Cranes.", ...quoted.map(quote)].join("\n\n")}`,
      jobId: "jn",
      videoId: VIDEO_ID,
      frames: fs.map((f) => ({ ...f, note: notes[f.tSeconds] ?? "" })),
      visualDetail: "selected",
      framesRoot: root,
    });
  }
  const aboutFile = (root: string) => join(root, "youtube", VIDEO_ID, "about.json");
  const about = (root: string) => JSON.parse(readFileSync(aboutFile(root), "utf8")).slides;

  test("are written for the slides that were kept, and a re-run without notes leaves them", async () => {
    const root = tmpRoot("yt-finish-root-");
    await run(root, [30], { 30: "chart: cranes in each harbour", 60: "code: a loop" });
    expect(about(root)).toEqual({ 30: { kind: "chart", about: "cranes in each harbour" } });
    await run(root, [30, 60], {});
    expect(about(root)).toEqual({ 30: { kind: "chart", about: "cranes in each harbour" } });
  });

  test("a slide of an earlier capture that this one looked at and did not keep has what it had", async () => {
    const root = tmpRoot("yt-finish-root-");
    await run(root, [60], { 60: "chart: ropes" });
    await run(root, [30], { 30: "chart: cranes", 60: "code: a loop" });
    expect(about(root)).toEqual({ 30: { kind: "chart", about: "cranes" }, 60: { kind: "chart", about: "ropes" } });
    await run(root, [], { 30: "code: a loop", 60: "code: a loop" });
    // Quoted, but its picture could not be copied: the old one stands.
    await run(root, [60], { 60: "code: a loop" }, [60]);
    expect(about(root)).toEqual({ 30: { kind: "chart", about: "cranes" }, 60: { kind: "chart", about: "ropes" } });
  });

  test("a write that fails costs only the descriptions, with one warning that does not quote them", async () => {
    const root = tmpRoot("yt-finish-root-");
    mkdirSync(aboutFile(root), { recursive: true });
    const out = await run(root, [30], { 30: "chart: cranes in each harbour" });
    expect(out.kept).toEqual([30]);
    expect(out.summary).toContain(`/${VIDEO_ID}/30.jpg`);
    const warnings = tailLogs().filter((r) => r.level === "warning");
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(warnings[0]!.properties)).not.toContain("cranes");
  });
});

describe("the `## Links` step", () => {
  test("without a link list (a re-run) a stray LINKS line is still stripped and nothing is appended", async () => {
    const out = await finishYouTubeSummary({
      raw: "CATEGORY: ai/rag\nLINKS: 1, 2\n\nSUMMARY:\n### Heading\n- point",
      jobId: "jl1",
      videoId: VIDEO_ID,
      frames: [],
      visualDetail: "selected",
      framesRoot: tmpRoot("yt-finish-root-"),
    });
    expect(out.summary).toBe("### Heading\n- point");
    expect(out.links).toBeNull();
  });

  test("with a list: sources by rule, picked candidates in, unknown ids dropped, promo counted", async () => {
    const out = await finishYouTubeSummary({
      raw: "CATEGORY: ai/rag\nLINKS: 2, 7\n\nSUMMARY:\n### Heading\n- point",
      jobId: "jl2",
      videoId: VIDEO_ID,
      frames: [],
      visualDetail: "selected",
      framesRoot: tmpRoot("yt-finish-root-"),
      links: [
        { url: "https://s.example/a", cls: "source", line: 0, title: "Src", attribution: "" },
        { url: "https://c.example/b", cls: "candidate", line: 1, title: "Cand", attribution: "" },
        { url: "https://c.example/never", cls: "candidate", line: 2, title: "Unpicked", attribution: "" },
        { url: "https://bit.ly/x", cls: "creator", line: 3, title: "Funnel", attribution: "" },
      ],
    });
    expect(out.summary).toBe(
      "### Heading\n- point\n\n## Links\n\n- 📄 [Src](https://s.example/a) · from description\n" +
        "- 📄 [Cand](https://c.example/b) · from description\n\n" +
        "_1 creator or social link in the description is not listed._",
    );
    expect(out.links?.picked).toEqual([2]);
    expect(out.links?.unknownIds).toEqual([7]);
  });

  test("a summary that never closed its code fence: the section is closed off, outside the fact-check and kept by a re-run", async () => {
    const out = await finishYouTubeSummary({
      raw: "CATEGORY: ai/rag\nLINKS: none\n\nSUMMARY:\nIntro\n\n```python\nprint(1)\n\n> 💬 **Takeaway:** A closer.",
      jobId: "jl3",
      videoId: VIDEO_ID,
      frames: [],
      visualDetail: "selected",
      framesRoot: tmpRoot("yt-finish-root-"),
      links: [{ url: "https://s.example/a", cls: "source", line: 0, title: "Src", attribution: "" }],
    });
    const stored = `${out.summary}\n\n## Transcript\n\nwords`;
    expect(summaryFactcheckBody(stored)).not.toContain("https://s.example/a");
    expect(splitLinksSection(stored).section).toBe("## Links\n\n- 📄 [Src](https://s.example/a) · from description");
  });
});
