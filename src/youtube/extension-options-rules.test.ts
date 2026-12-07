/**
 * The extension's rule module, and the checked-in copy the popup actually runs.
 *
 * Two halves. The first is ordinary unit coverage of rules that have no other
 * check at all — the extension is unpackaged JavaScript with no harness, so
 * "the popup restores a kind the server no longer offers" is otherwise found by
 * a reader getting a 400.
 *
 * The second is the freshness gate: it re-runs the SHIPPED emitter
 * (`scripts/build-extension.ts`, the same entry `bun run build:extension`
 * calls) into a temp file and compares bytes with
 * `extensions/youtube/capture-rules.js`. Editing the module and forgetting to
 * rebuild is then a red test rather than a popup running last month's rules.
 * The output is bun's own codegen, so a bun version bump can fail it too — the
 * remedy is `bun run build:extension` and committing the result.
 *
 * ⚠️ The last case calls `process.chdir`, and this file shares a process with
 * the ~265 other files of the `test:unit` chunk: the working directory is
 * process-wide state, so its `finally` restore is load-bearing for every one of
 * them — a case that leaves the process in `/tmp` breaks whichever file reads a
 * relative path next, in an order that changes with the file set.
 */

import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  FALLBACK_CAPTURE_OPTIONS,
  FALLBACK_KIND_ID,
  FALLBACK_VISUAL_DETAIL_ID,
  DEFAULT_CONNECTOR_ID,
  buildSummarizeBody,
  optionsForConnector,
  parseCaptureOptions,
  pickConnector,
  restoredConnectorNote,
  pickFrames,
  pickKind,
  pickVisualDetail,
  restoredKindNote,
  type CaptureOptions,
} from "./extension-options-rules.ts";
import { EXTENSION_OUTPUTS, EXTENSION_RULES_OUTPUT, buildExtensionOutput, buildExtensionRules } from "./extension-build.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

/** An instance from BEFORE the visual-detail axis: kinds and frames, nothing else. */
const SERVER_PAYLOAD = {
  kinds: [
    { id: "standard", label: "Standard" },
    { id: "deep", label: "Deep (opus, full thinking)" },
    { id: "talk-notes", label: "Talk notes (timeline)" },
  ],
  default_kind: "standard",
  frames: { supported: true },
};

/** What this repo's own options endpoint answers. */
const SERVER_PAYLOAD_V2 = {
  ...SERVER_PAYLOAD,
  visual_detail: {
    supported: true,
    default: "selected",
    options: [
      { id: "selected", label: "Selected" },
      { id: "detailed", label: "Detailed" },
    ],
  },
};

const SDK_ID = "11111111-1111-4111-8111-111111111111";
const COPILOT_ID = "22222222-2222-4222-8222-222222222222";

/** What the options endpoint answers on an instance with named connectors. */
const SERVER_PAYLOAD_CONNECTORS = {
  ...SERVER_PAYLOAD_V2,
  connectors: {
    default_label: "Default: jarvis (claude-cli · claude-opus-5-5)",
    options: [
      {
        id: SDK_ID,
        label: "claude-sdk claude-sonnet-5-5",
        kinds: [
          { id: "standard", label: "Standard" },
          { id: "deep", label: "Deep (full thinking)" },
        ],
        frames: { supported: true },
      },
      {
        id: COPILOT_ID,
        label: "copilot-sdk opus-5.5",
        kinds: [
          { id: "standard", label: "Standard" },
          { id: "talk-notes", label: "Talk notes (timeline)" },
        ],
        frames: { supported: false },
      },
    ],
  },
};

describe("buildSummarizeBody", () => {
  test("a picked connector rides along, and the default is an ABSENT key", () => {
    expect(buildSummarizeBody({ url: "u", videoId: "v", connectorId: ` ${SDK_ID} ` }).connector_id).toBe(SDK_ID);
    for (const connectorId of [undefined, null, DEFAULT_CONNECTOR_ID, "   ", 7]) {
      const body = buildSummarizeBody({ url: "u", videoId: "v", connectorId });
      expect("connector_id" in JSON.parse(JSON.stringify(body))).toBe(false);
    }
  });

  test("the two coercions the route 400s on", () => {
    expect(
      buildSummarizeBody({ title: "T", url: "https://x/y", videoId: "dQw4w9WgXcQ", kind: "deep", frames: true }),
    ).toEqual({ title: "T", url: "https://x/y", video_id: "dQw4w9WgXcQ", kind: "deep", frames: true });
  });

  test("a visual detail rides along when there is one, and is ABSENT when there is not", () => {
    // Absent rather than blank: the route refuses a present key holding
    // something it does not offer, and reads an absent one as the default.
    const withDetail = buildSummarizeBody({ url: "u", videoId: "v", visualDetail: " detailed " });
    expect(withDetail.visual_detail).toBe("detailed");
    for (const detail of [undefined, null, "", "   ", 7, {}, true]) {
      const body = buildSummarizeBody({ url: "u", videoId: "v", visualDetail: detail });
      expect("visual_detail" in body).toBe(false);
      expect("visual_detail" in JSON.parse(JSON.stringify(body))).toBe(false);
    }
  });

  test("frames is always a real boolean, whatever the popup handed over", () => {
    for (const frames of [undefined, null, "true", 1, {}]) {
      expect(buildSummarizeBody({ url: "u", videoId: "v", frames }).frames).toBe(false);
    }
  });
});
