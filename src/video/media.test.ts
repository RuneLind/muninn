import { test, expect } from "bun:test";
import {
  extractTikTokVideoId,
  extractXStatusId,
  canonicalXStatusUrl,
  frameBudgetFor,
  summarizeTimeoutFor,
  parseYtDlpJson,
  parseShowinfoTimestamps,
  ytDlpDownloadArgs,
  YTDLP_INFO_TEMPLATE,
  YTDLP_FORMAT_SELECTOR,
} from "./media.ts";

// -- YTDLP_FORMAT_SELECTOR --------------------------------------------------
// These pin the properties that cost us the narration on TikTok
// 7646424593388883214, plus the size cap whose absence blew a real X capture
// from 173 MB to 824 MB. They are assertions about a string because yt-dlp owns
// the actual selection; the empirical check is "download a portrait video and
// ffprobe it for an audio stream", which lives outside the unit suite.
//
// No `/` appears inside the quoted regexes, so a plain split gives the tiers.
const TIERS = YTDLP_FORMAT_SELECTOR.split("/");

test("YTDLP_FORMAT_SELECTOR prefers h264 before any unconstrained fallback", () => {
  const firstH264 = TIERS.findIndex((t) => /vcodec/.test(t));
  const firstUnfiltered = TIERS.findIndex((t) => !t.includes("["));
  expect(firstH264).toBeGreaterThanOrEqual(0);
  // An unfiltered tier matches anything, so one ahead of the h264 tiers would
  // re-admit TikTok's audio-less bytevc1 (h265) formats.
  expect(firstUnfiltered).toBeGreaterThan(firstH264);
});

test("YTDLP_FORMAT_SELECTOR matches every h264 spelling hosts use", () => {
  // TikTok reports a bare `h264`, YouTube `avc1.42001E`. Matching only one
  // spelling is the bug this pins — `^=avc1` alone selected nothing on TikTok
  // and fell through to an audio-less h265 format.
  const patterns = [...YTDLP_FORMAT_SELECTOR.matchAll(/vcodec~='([^']+)'/g)];
  expect(patterns.length).toBeGreaterThan(0);
  for (const [, pattern] of patterns) {
    const re = new RegExp(pattern!);
    expect(re.test("h264")).toBe(true);
    expect(re.test("avc1.42001E")).toBe(true);
    expect(re.test("h265")).toBe(false);
    expect(re.test("hevc")).toBe(false);
  }
});

test("YTDLP_FORMAT_SELECTOR caps width and height together, above 1024", () => {
  // Two traps in one: a cap at or below 1024 matches nothing on portrait TikTok
  // (heights are 1024/1280/1920), and capping only `height` leaves landscape
  // uncapped — which is how X's vcodec-less formats reached 824 MB.
  const capped = TIERS.filter((t) => t.includes("<="));
  expect(capped.length).toBeGreaterThan(0);
  for (const tier of capped) {
    const dims = Object.fromEntries(
      [...tier.matchAll(/(width|height)\s*<=\s*(\d+)/g)].map(
        ([, dim, n]) => [dim, Number(n)],
      ),
    );
    expect(dims.width).toBeGreaterThanOrEqual(1280);
    expect(dims.height).toBeGreaterThanOrEqual(1280);
  }
});

test("YTDLP_FORMAT_SELECTOR ends with a split-stream fallback", () => {
  // Every `b`-family tier is pre-merged-only, so a DASH/HLS host with separate
  // audio and video streams matches none of them and yt-dlp exits 1.
  expect(TIERS.at(-1)).toBe("bv*+ba");
});

// -- extractTikTokVideoId ---------------------------------------------------

test("extractTikTokVideoId parses a canonical /video/ URL", () => {
  expect(
    extractTikTokVideoId("https://www.tiktok.com/@someuser/video/7364512345678901234"),
  ).toBe("7364512345678901234");
});

test("extractTikTokVideoId does NOT misfire on X status URLs ending in /video/1", () => {
  // X media-slot URLs end in /video/<slot-index> — without the host gate this
  // would extract "1" as a TikTok id and poison dedup.
  expect(
    extractTikTokVideoId("https://x.com/Kenjatina_og/status/2081279674966044799/video/1"),
  ).toBeNull();
});

// -- extractXStatusId / canonicalXStatusUrl ---------------------------------

test("extractXStatusId parses status URLs with and without /video/N suffix", () => {
  expect(
    extractXStatusId("https://x.com/Kenjatina_og/status/2081279674966044799/video/1"),
  ).toBe("2081279674966044799");
  expect(extractXStatusId("https://x.com/user/status/123456")).toBe("123456");
  expect(extractXStatusId("https://twitter.com/user/status/123456?s=20")).toBe("123456");
  expect(extractXStatusId("https://www.x.com/user/status/123456")).toBe("123456");
});

test("canonicalXStatusUrl strips the /video/N suffix and query strings", () => {
  expect(
    canonicalXStatusUrl("https://x.com/Kenjatina_og/status/2081279674966044799/video/1"),
  ).toBe("https://x.com/Kenjatina_og/status/2081279674966044799");
  expect(canonicalXStatusUrl("https://x.com/user/status/123?s=20")).toBe(
    "https://x.com/user/status/123",
  );
  expect(canonicalXStatusUrl("https://x.com/user/status/123")).toBe(
    "https://x.com/user/status/123",
  );
});

test("frameBudgetFor grows past 10 minutes instead of collapsing the spacing", () => {
  // ~40s spacing until the ceiling: a flat 30 sampled a 60-min tutorial once
  // per 120s and a 3h X workshop once per 360s.
  expect(frameBudgetFor(601)).toBe(30);
  expect(frameBudgetFor(1200)).toBe(30);
  expect(frameBudgetFor(1600)).toBe(40);
  expect(frameBudgetFor(2400)).toBe(60);
  // Hard ceiling — 60 portrait frames is already ~37k tokens of images.
  expect(frameBudgetFor(3600)).toBe(60);
  expect(frameBudgetFor(10800)).toBe(60);
});

// -- summarizeTimeoutFor ----------------------------------------------------

test("summarizeTimeoutFor holds the 600s floor up to 30 frames, then scales", () => {
  expect(summarizeTimeoutFor(0, 120_000)).toBe(600_000);
  expect(summarizeTimeoutFor(30, 120_000)).toBe(600_000);
  // Past the old flat budget every extra frame is another read in the same
  // multi-turn session, at the rate the floor itself implies (600s/25 frames):
  // the 60-frame ceiling gets 22 min.
  expect(summarizeTimeoutFor(60, 120_000)).toBe(1_320_000);
  // A bot configured slower than the computed budget still wins.
  expect(summarizeTimeoutFor(0, 900_000)).toBe(900_000);
});

// -- parseYtDlpJson ---------------------------------------------------------

test("parseYtDlpJson extracts the fields we need", () => {
  const line = JSON.stringify({
    id: "7364512345678901234",
    title: "How diffusion models work",
    duration: 47,
    uploader: "airesearcher",
    webpage_url: "https://www.tiktok.com/@airesearcher/video/7364512345678901234",
    extra: "ignored",
  });
  expect(parseYtDlpJson(line)).toEqual({
    id: "7364512345678901234",
    title: "How diffusion models work",
    duration: 47,
    uploader: "airesearcher",
    webpageUrl: "https://www.tiktok.com/@airesearcher/video/7364512345678901234",
  });
});

test("parseYtDlpJson defaults missing optional fields", () => {
  const parsed = parseYtDlpJson(JSON.stringify({ id: "abc" }));
  expect(parsed).toEqual({
    id: "abc",
    title: "",
    duration: 0,
    uploader: "",
    webpageUrl: undefined,
  });
});

test("parseYtDlpJson returns null for non-JSON and non-object lines", () => {
  expect(parseYtDlpJson("")).toBeNull();
  expect(parseYtDlpJson("[download] 100% of 2.5MiB")).toBeNull();
  expect(parseYtDlpJson("{ not valid json")).toBeNull();
  expect(parseYtDlpJson("null")).toBeNull();
  expect(parseYtDlpJson("[1,2,3]")).toBeNull();
});

test("parseYtDlpJson returns null when id is absent", () => {
  expect(parseYtDlpJson(JSON.stringify({ title: "no id here" }))).toBeNull();
});

// -- parseShowinfoTimestamps ------------------------------------------------

test("parseShowinfoTimestamps extracts pts_time values in order", () => {
  const stderr = [
    "[Parsed_showinfo_1 @ 0x600001] n:0 pts:0 pts_time:0 pos:0 fmt:yuvj420p",
    "[Parsed_showinfo_1 @ 0x600001] n:1 pts:12800 pts_time:4.267 pos:0 fmt:yuvj420p",
    "[Parsed_showinfo_1 @ 0x600001] n:2 pts:30000 pts_time:12.5 pos:0 fmt:yuvj420p",
  ].join("\n");
  expect(parseShowinfoTimestamps(stderr)).toEqual([0, 4.267, 12.5]);
});

test("parseShowinfoTimestamps clamps negative pts_time to 0", () => {
  expect(parseShowinfoTimestamps("n:0 pts_time:-0.033 x\nn:1 pts_time:2.0 y")).toEqual([0, 2.0]);
});

// -- the yt-dlp argv builders -----------------------------------------------
// Pure and asserted as argv, the `ffmpegFrameArgs` shape: the alternative is
// running yt-dlp in a unit test, and the whole risk here is one flag.

test("ytDlpDownloadArgs is byte-identical to the pre-`format` argv when no format is given", () => {
  // The regression this pins: TikTok and X pass no `format`, and adding the
  // field must leave their download exactly as it was. Spelled out in full
  // rather than compared against a helper — a helper that drifted with the
  // builder would assert nothing.
  expect(ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600 })).toEqual([
    "yt-dlp",
    "--ignore-config",
    "--no-plugin-dirs",
    "-f",
    YTDLP_FORMAT_SELECTOR,
    "--no-playlist",
    "-o",
    "/work/video.%(ext)s",
    "-O",
    "after_move:%(.{id,title,duration,uploader,webpage_url,upload_date})j",
    "--break-match-filters",
    "duration <= 3600",
    "https://x.test/v",
  ]);
});

test("the download argv does not ask for the full info JSON", () => {
  // A YouTube info JSON measured 11.7 MB, past runProc's 8 MB cap: the capped
  // read closed the pipe and yt-dlp exited 1 with `Broken pipe`, so the
  // download threw. (The YouTube probe's argv is pinned in its own test.)
  const args = ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600 });
  expect(args).not.toContain("--dump-json");
  expect(args).not.toContain("--print-json");
  expect(args).not.toContain("-j");
  expect(args).not.toContain("-J");
});

test("the info template carries every field parseYtDlpJson reads", () => {
  // The line yt-dlp 2026.08.19 printed on a real video, plus `upload_date` in the
  // shape it printed on 2026-09-29 (`jNQXAC9IVRw` → "20050424").
  const line =
    '{"id": "vsGwx28z4jk", "title": "T", "duration": 423, "uploader": "U", "webpage_url": "https://www.youtube.com/watch?v=vsGwx28z4jk", "upload_date": "20240115"}';
  expect(YTDLP_INFO_TEMPLATE).toBe("%(.{id,title,duration,uploader,webpage_url,upload_date})j");
  expect(parseYtDlpJson(line)).toEqual({
    id: "vsGwx28z4jk",
    title: "T",
    duration: 423,
    uploader: "U",
    webpageUrl: "https://www.youtube.com/watch?v=vsGwx28z4jk",
    uploadDate: "20240115",
  });
});

test("ytDlpDownloadArgs puts a caller's format in -f and changes nothing else", () => {
  const base = ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600 });
  const withFormat = ytDlpDownloadArgs("https://x.test/v", "/work", {
    maxDurationSeconds: 3600,
    format: "bv[height<=720]",
  });
  expect(withFormat[withFormat.indexOf("-f") + 1]).toBe("bv[height<=720]");
  // Every other argument is the same, in the same order.
  const strip = (a: string[]) => a.filter((_, i) => i !== a.indexOf("-f") + 1);
  expect(strip(withFormat)).toEqual(strip(base));
});

test("ytDlpDownloadArgs carries the duration cap into --break-match-filters", () => {
  // The second enforcement of the cap: the frames path probes the duration
  // first, and this is what refuses a video that grew between the two calls
  // (exit 101).
  const args = ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 10800 });
  expect(args[args.indexOf("--break-match-filters") + 1]).toBe("duration <= 10800");
});

test("ytDlpDownloadArgs carries an extractor allowlist as --use-extractors, and no flag without one", () => {
  // The X vertical pins `twitter` so a media-less tweet's link hand-off cannot
  // reach `[generic]`; an absent list leaves yt-dlp's default set.
  const pinned = ytDlpDownloadArgs("https://x.test/v", "/work", {
    maxDurationSeconds: 3600,
    extractors: ["twitter"],
  });
  expect(pinned[pinned.indexOf("--use-extractors") + 1]).toBe("twitter");
  expect(pinned.indexOf("--use-extractors")).toBeLessThan(pinned.indexOf("https://x.test/v"));
  expect(
    ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 1, extractors: ["a", "b"] }),
  ).toContain("a,b");
  expect(
    ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600 }),
  ).not.toContain("--use-extractors");
});

test("ytDlpDownloadArgs refuses an empty extractor allowlist instead of dropping the flag", () => {
  // No flag means every extractor, `[generic]` included: an empty list that
  // silently became "no flag" is the allowlist failing open.
  expect(() =>
    ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600, extractors: [] }),
  ).toThrow(/extractor allowlist is empty/);
});

test("ytDlpDownloadArgs ignores yt-dlp config files, with and without an allowlist", () => {
  // A yt-dlp.conf holding `--ies default` would otherwise cancel the allowlist.
  for (const extractors of [undefined, ["twitter"]]) {
    const args = ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600, extractors });
    expect(args).toContain("--ignore-config");
  }
});

test("every download ignores yt-dlp config files and plugin dirs", () => {
  // A config supplying cookies or a proxy made the probe succeed where the
  // download (which ignores it) failed; a plugin extractor named `TikTok` or
  // `twitter` would sit inside the allowlist.
  for (const args of [
    ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600 }),
    ytDlpDownloadArgs("https://x.test/v", "/work", { maxDurationSeconds: 3600, extractors: ["twitter"] }),
  ]) {
    expect(args).toContain("--ignore-config");
    expect(args).toContain("--no-plugin-dirs");
    // Options, not the URL: both precede it.
    expect(args.indexOf("--no-plugin-dirs")).toBeLessThan(args.indexOf("https://x.test/v"));
  }
});

// -- downloadVideo 403 retry ------------------------------------------------
// A fake `yt-dlp` plays the capture seen on LlgiOCmFG_w: a 403 on the first
// run. `Bun.spawn` resolves the binary against the PATH the process started
// with, so `downloadVideo` runs in a child `bun` whose PATH leads with the fake.

import { writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";

interface FakeRun {
  /** How many leading runs fail. */
  failures: number;
  /** stderr of a failing run; also printed by a successful one when `okStderr`. */
  stderr: string;
  failExit?: number;
  okStderr?: boolean;
  /** Extra file a failing run leaves in the work dir. */
  leftover?: string;
  /** Seconds a failing run, and then a successful one, sleep first. */
  failSleep?: number;
  okSleep?: number;
  timeoutMs?: number;
}

async function downloadWithFake(run: FakeRun) {
  const bin = testTempDirSync(joinPath(tmpdir(), "fake-ytdlp-"));
  const work = testTempDirSync(joinPath(tmpdir(), "dl-work-"));
  const counter = joinPath(bin, "count");
  const stderrFile = joinPath(bin, "stderr");
  writeFileSync(stderrFile, run.stderr + "\n");
  writeFileSync(
    joinPath(bin, "yt-dlp"),
    `#!/bin/sh
n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"
out=""; prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
dir=$(dirname "$out")
if [ $n -le ${run.failures} ]; then
  sleep ${run.failSleep ?? 0}
  ${run.leftover ? `touch "$dir/${run.leftover}"` : ":"}
  cat "${stderrFile}" >&2; exit ${run.failExit ?? 1}
fi
${run.okStderr ? `cat "${stderrFile}" >&2` : ""}
sleep ${run.okSleep ?? 0}
touch "$dir/video.mp4"
echo '{"id":"abc","title":"t","duration":60,"uploader":"u","webpage_url":"https://example.com/v"}'
`,
  );
  chmodSync(joinPath(bin, "yt-dlp"), 0o755);
  const opts = { maxDurationSeconds: 600, ...(run.timeoutMs ? { timeoutMs: run.timeoutMs } : {}) };
  const script = `
    import { downloadVideo } from ${JSON.stringify(joinPath(import.meta.dir, "media.ts"))};
    try {
      const r = await downloadVideo("https://www.youtube.com/watch?v=x", ${JSON.stringify(work)}, ${JSON.stringify(opts)});
      console.log(JSON.stringify({ ok: true, videoPath: r.videoPath }));
    } catch (e) {
      console.log(JSON.stringify({ ok: false, error: e.message }));
    }
    process.exit(0);`;
  try {
    const proc = Bun.spawn([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;
    const last = out.trim().split("\n").pop() ?? "";
    if (!last.startsWith("{")) throw new Error(`child produced no result:\n${err}`);
    const spawns = existsSync(counter) ? Number(readFileSync(counter, "utf8").trim()) : 0;
    const result = JSON.parse(last) as { ok: boolean; videoPath?: string; error?: string };
    return { ...result, spawns, work };
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

const FORBIDDEN = "ERROR: unable to download video data: HTTP Error 403: Forbidden";

test("downloadVideo retries once on an HTTP 403 and succeeds", async () => {
  const r = await downloadWithFake({ failures: 1, stderr: FORBIDDEN });
  expect(r.spawns).toBe(2);
  expect(r.ok).toBe(true);
  expect(r.videoPath).toBe(joinPath(r.work, "video.mp4"));
}, 15_000);

test("downloadVideo gives up after the one 403 retry", async () => {
  const r = await downloadWithFake({ failures: 5, stderr: FORBIDDEN });
  expect(r.spawns).toBe(2);
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/HTTP Error 403/);
}, 15_000);

test("downloadVideo does not retry a non-403 failure", async () => {
  const r = await downloadWithFake({ failures: 5, stderr: "ERROR: Video unavailable" });
  expect(r.spawns).toBe(1);
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/Video unavailable/);
}, 15_000);

test("downloadVideo does not retry the duration-cap exit", async () => {
  const r = await downloadWithFake({ failures: 5, stderr: FORBIDDEN, failExit: 101 });
  expect(r.spawns).toBe(1);
  expect(r.error).toMatch(/video too long/);
}, 15_000);

test("downloadVideo skips the retry when the timeout is nearly spent", async () => {
  const r = await downloadWithFake({ failures: 1, stderr: FORBIDDEN, timeoutMs: 5_000 });
  expect(r.spawns).toBe(1);
  expect(r.ok).toBe(false);
}, 15_000);

test("downloadVideo gives the retry only what is left of the timeout", async () => {
  // 16 s budget, 3 s spent on the first run plus the 1 s pause: the retry gets
  // ~12 s and the fake needs 14, so it times out. A retry given the full 16 s
  // would succeed.
  const r = await downloadWithFake({ failures: 1, stderr: FORBIDDEN, failSleep: 3, okSleep: 14, timeoutMs: 16_000 });
  expect(r.spawns).toBe(2);
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/timed out/);
}, 40_000);

test("downloadVideo returns the output file, not a stream intermediate a failed run left", async () => {
  // `video.fhls-720p.mp4` sorts before `video.mp4`.
  const r = await downloadWithFake({ failures: 1, stderr: FORBIDDEN, leftover: "video.fhls-720p.mp4" });
  expect(r.spawns).toBe(2);
  expect(r.videoPath).toBe(joinPath(r.work, "video.mp4"));
}, 15_000);

// -- downloadVideo timeout reaches yt-dlp's own children ---------------------
// yt-dlp shells out to ffmpeg for the bv*+ba merge and the HLS fixup. A timeout
// that signals yt-dlp alone leaves that ffmpeg running after the job failed.
// The fake starts a sleeping grandchild, records its pid, and waits on it.
test("downloadVideo's timeout kills the processes yt-dlp started", async () => {
  const bin = testTempDirSync(joinPath(tmpdir(), "fake-ytdlp-group-"));
  const work = testTempDirSync(joinPath(tmpdir(), "dl-work-group-"));
  const pidFile = joinPath(bin, "grandchild.pid");
  writeFileSync(joinPath(bin, "yt-dlp"), `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\nwait\n`);
  chmodSync(joinPath(bin, "yt-dlp"), 0o755);
  const script = `
    import { downloadVideo } from ${JSON.stringify(joinPath(import.meta.dir, "media.ts"))};
    try {
      await downloadVideo("https://www.youtube.com/watch?v=x", ${JSON.stringify(work)}, { maxDurationSeconds: 600, timeoutMs: 500 });
      console.log(JSON.stringify({ ok: true }));
    } catch (e) {
      console.log(JSON.stringify({ ok: false, error: e.message }));
    }
    process.exit(0);`;
  let grandchild = 0;
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    const proc = Bun.spawn([process.execPath, "-e", script], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    const result = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { ok: boolean; error?: string };
    expect(result.error).toMatch(/timed out/);
    grandchild = Number(readFileSync(pidFile, "utf8").trim());
    expect(grandchild).toBeGreaterThan(0);
    for (let i = 0; i < 20 && alive(grandchild); i++) await Bun.sleep(50);
    expect(alive(grandchild)).toBe(false);
  } finally {
    if (grandchild > 0 && alive(grandchild)) process.kill(grandchild, "SIGKILL");
    rmSync(bin, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}, 15_000);

// -- extractKeyframes: the frames dir holds the kept frames and nothing else --
// It is the summary call's one Read dir, so a dropped frame or a scratch file
// left in it would widen what the model may read. Real ffmpeg (skips without
// it): 8 one-second colour cuts give 7+ scene frames, thinned to 2.
test.skipIf(!Bun.which("ffmpeg"))("extractKeyframes leaves only the kept frames in the frames dir", async () => {
  const { mkdirSync, readdirSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { extractKeyframes } = await import("./media.ts");
  const work = testTempDirSync(join(tmpdir(), "keyframes-dir-"));
  try {
    const colors = ["red", "blue", "green", "yellow", "white", "black", "magenta", "cyan"];
    const inputs = colors.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:s=160x120:d=1:r=10`]);
    const concat = `${colors.map((_, i) => `[${i}:v]`).join("")}concat=n=${colors.length}:v=1:a=0[v]`;
    const video = join(work, "video.mp4");
    const gen = Bun.spawnSync(["ffmpeg", "-y", ...inputs, "-filter_complex", concat, "-map", "[v]", "-pix_fmt", "yuv420p", video], { stderr: "pipe" });
    expect(gen.exitCode).toBe(0);
    const framesDir = join(work, "frames");
    mkdirSync(framesDir);
    const kept = await extractKeyframes(video, framesDir, { durationSeconds: 8, maxFrames: 2 });
    expect(kept).toHaveLength(2);
    expect(kept.every((f) => f.path.startsWith(framesDir + "/"))).toBe(true);
    expect(readdirSync(framesDir).sort()).toEqual(kept.map((f) => f.path.slice(framesDir.length + 1)).sort());
    // The scratch dir is gone, and the video beside the frames dir is untouched.
    expect(readdirSync(work).sort()).toEqual(["frames", "video.mp4"]);
    expect(existsSync(video)).toBe(true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 60_000);

// -- whisperFailureDetail -----------------------------------------------------
// 2026-12-16: whisper aborted (exit 134) and the 500-char tail was all native
// backtrace; the Metal error that named the cause was above it and got cut.
import { whisperFailureDetail } from "./whisper-error.ts";

/** The cause lines `whisperFailureDetail` put ahead of the 500-char tail. */
const causeLinesOf = (stderr: string) => {
  const d = whisperFailureDetail(stderr);
  return d.slice(0, d.length - stderr.slice(-500).length - "\n…\n".length).split("\n");
};

const METAL_CAUSE = "ggml_metal_init: error: failed to initialize the Metal library";
const ABORT_STDERR = [
  "whisper_init_from_file_with_params_no_state: loading model from './models/ggml-base.bin'",
  "the compiler is no longer active. Latest invalidation reason: Connection init failed at lookup with error 141",
  METAL_CAUSE,
  "whisper_backend_init_gpu: failed to initialize MTL0 backend",
  ...Array.from({ length: 12 }, (_, i) =>
    `${i}   libwhisper.1.8.3.dylib              0x0000000104cd8224 _ZL24whisper_sched_graph_init + ${i * 16}`,
  ),
].join("\n");

test("whisperFailureDetail keeps a cause line that sits above the 500-char tail", () => {
  expect(ABORT_STDERR.slice(-500)).not.toContain(METAL_CAUSE);
  const detail = whisperFailureDetail(ABORT_STDERR);
  expect(detail).toContain(METAL_CAUSE);
  expect(detail).toContain("failed to initialize MTL0 backend");
  expect(detail).toContain("error 141");
  expect(detail.endsWith(ABORT_STDERR.slice(-500))).toBe(true);
  expect(detail).not.toContain("loading model from");
});

test("whisperFailureDetail leaves out backtrace frames, even ones that say abort or failed", () => {
  const stderr = `${"x".repeat(600)}\n7   libsystem_c.dylib   0x0000000191f2a7c8 failed_assert + 12\n${"y".repeat(600)}`;
  expect(whisperFailureDetail(stderr)).toBe(stderr.slice(-500));
});

test("whisperFailureDetail is the plain tail when the cause is already in it", () => {
  expect(whisperFailureDetail("failed to initialize whisper context")).toBe("failed to initialize whisper context");
});

test("whisperFailureDetail caps the cause lines at 5, each at 300 chars: the first two and the last three", () => {
  const lines = Array.from({ length: 8 }, (_, i) => `error ${i}: ${"z".repeat(400)}`);
  const stderr = `${lines.join("\n")}\n${"t".repeat(600)}`;
  const cause = causeLinesOf(stderr);
  expect(cause).toHaveLength(6);
  expect(cause[0]).toHaveLength(300);
  expect(cause.map((l) => l.slice(0, 7))).toEqual(["error 0", "error 1", "…", "error 5", "error 6", "error 7"]);
});

test("whisperFailureDetail keeps the summary line after more than 5 diagnostic error lines", () => {
  // A Metal shader compile failure logs one diagnostic per line before ggml's own summary.
  const diagnostics = Array.from({ length: 8 }, (_, i) => `program_source:${i}:1: error: unknown type name 'bfloat'`);
  const frames = Array.from({ length: 12 }, (_, i) => `${i}   libggml-metal.dylib   0x0000000104cd8224 sym + ${i}`);
  const stderr = [...diagnostics, METAL_CAUSE, ...frames].join("\n");
  expect(stderr.slice(-500)).not.toContain(METAL_CAUSE);
  expect(whisperFailureDetail(stderr)).toContain(METAL_CAUSE);
});

test("whisperFailureDetail ranks a repeated cause line by its last appearance", () => {
  // whisper initializes the GPU backend more than once, so the Metal error can print twice.
  const diagnostics = Array.from({ length: 6 }, (_, i) => `program_source:${i}:1: error: x`);
  const stderr = [METAL_CAUSE, ...diagnostics, METAL_CAUSE, "t".repeat(600)].join("\n");
  // A distinct line ahead of the first print, so the first-two slots cannot hold C.
  const cause = causeLinesOf(`d: error\nd2: error\n${stderr}`);
  expect(cause).toContain(METAL_CAUSE);
});

test("whisperFailureDetail keeps an early cause followed by more than 5 follow-on failures", () => {
  const first = "error: failed to read audio file 'a.wav'";
  const followOn = Array.from({ length: 6 }, (_, i) => `whisper_full_with_state: failed to encode chunk ${i}`);
  const stderr = [first, ...followOn, "t".repeat(600)].join("\n");
  expect(whisperFailureDetail(stderr).startsWith(`${first}\n`)).toBe(true);
});

// The selection contract, over every arrangement: a cause line C with `a`
// distinct lines before it, `b` between, `c` after, printed once or twice.
// C is kept when it is one of the first 2 distinct lines, or one of the 3
// whose last appearance is latest.
test("whisperFailureDetail keeps exactly the lines its contract promises, in every arrangement", () => {
  const C = "ggml_metal_init: error: failed to initialize the Metal library";
  const lines = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag}${i}: error`);
  const misses: string[] = [];
  for (const repeated of [false, true])
    for (let a = 0; a <= 5; a++)
      for (let b = 0; b <= 5; b++)
        for (let c = 0; c <= 5; c++) {
          const body = [...lines("before", a), C, ...lines("between", b), ...(repeated ? [C] : []), ...lines("after", c)];
          const detail = whisperFailureDetail([...body, "t".repeat(600)].join("\n"));
          const promised = a < 2 || (repeated ? c : b + c) < 3;
          const prefix = detail.split("\n").slice(0, -1);
          if (prefix.includes(C) !== promised) misses.push(`repeated=${repeated} a=${a} b=${b} c=${c}`);
          if (prefix.filter((l) => l !== "…").length > 5) misses.push(`over cap: repeated=${repeated} a=${a} b=${b} c=${c}`);
        }
  expect(misses).toEqual([]);
});

test("whisperFailureDetail marks the lines it skipped between two kept ones", () => {
  const stderr = [...Array.from({ length: 7 }, (_, i) => `e${i}: error`), "t".repeat(600)].join("\n");
  expect(causeLinesOf(stderr)).toEqual(["e0: error", "e1: error", "…", "e4: error", "e5: error", "e6: error"]);
});

test("whisperFailureDetail keeps a cause line whose text is only part of a longer tail line", () => {
  const cause = "error: failed to read audio file 'x.wav'";
  const stderr = `${cause}\r\n${"p".repeat(600)}\r\nwhisper: ${cause} (retry 2)\r\n`;
  const detail = whisperFailureDetail(stderr);
  expect(detail.startsWith(`${cause}\n…\n`)).toBe(true);
});
