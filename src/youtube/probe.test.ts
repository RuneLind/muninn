import { afterAll, describe, expect, test, beforeEach } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import {
  YOUTUBE_PROBE_TEMPLATE,
  parseYouTubeProbe,
  probeYouTubeVideo,
  resetMissingYtDlpWarning,
  youtubeProbeArgs,
} from "./probe.ts";
import { runProc, type ProcResult } from "../utils/run-proc.ts";

const URL_ = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const LINE = JSON.stringify({
  id: "dQw4w9WgXcQ",
  title: "A talk",
  duration: 61.5,
  uploader: "Sample Channel",
  webpage_url: URL_,
  upload_date: "20260101",
  description: "SOURCES\n• A: https://a.example/1",
});

const warnings: string[] = [];
const errors: string[] = [];
beforeEach(async () => {
  warnings.length = 0;
  errors.length = 0;
  resetMissingYtDlpWarning();
  await reset();
  await configure({
    sinks: {
      mem: (r: LogRecord) => {
        if (r.level === "warning") warnings.push(r.message.map(String).join(""));
        if (r.level === "error" || r.level === "fatal") errors.push(r.message.map(String).join(""));
      },
    },
    loggers: [
      // All of muninn, so runProc's own timeout line is counted beside the probe's.
      { category: ["muninn"], lowestLevel: "debug", sinks: ["mem"] },
      { category: ["logtape", "meta"], lowestLevel: "error", sinks: [] },
    ],
  });
});

afterAll(async () => {
  await reset();
});

const answering = (result: ProcResult) => async () => result;

describe("the template and the parse", () => {
  test("ONE probe: the six shared fields plus description, metadata-only", () => {
    expect(YOUTUBE_PROBE_TEMPLATE).toBe("%(.{id,title,duration,uploader,webpage_url,upload_date,description})j");
    expect(youtubeProbeArgs(URL_)).toEqual([
      "yt-dlp",
      "--ignore-config",
      "--no-plugin-dirs",
      "-O",
      YOUTUBE_PROBE_TEMPLATE,
      "--skip-download",
      "--no-playlist",
      URL_,
    ]);
  });

  test("parses the shared fields and the description", () => {
    expect(parseYouTubeProbe(LINE)).toEqual({
      id: "dQw4w9WgXcQ",
      title: "A talk",
      duration: 61.5,
      uploader: "Sample Channel",
      webpageUrl: URL_,
      uploadDate: "20260101",
      description: "SOURCES\n• A: https://a.example/1",
    });
  });
});
