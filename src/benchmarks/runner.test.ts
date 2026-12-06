/**
 * Pure-logic tests for the runner. Anything that needs `processMessage` or
 * a real DB lives in higher-level integration tests; this file only covers
 * helpers that can run in isolation.
 */

import { describe, expect, test } from "bun:test";
import { findLeakedSpans } from "./runner.ts";
import { disallowedToolsForConnector } from "./audit.ts";
import type { ConnectorType } from "../bots/config.ts";

describe("findLeakedSpans (Bug 11 audit)", () => {

  test("disallowedToolsForConnector drops ToolSearch only for claude-sdk", () => {
    expect(disallowedToolsForConnector("claude-cli")).toContain("ToolSearch");
    expect(disallowedToolsForConnector("copilot-sdk")).toContain("ToolSearch");
    expect(disallowedToolsForConnector("openai-compat")).toContain("ToolSearch");
    expect(disallowedToolsForConnector(undefined)).toContain("ToolSearch");
    expect(disallowedToolsForConnector("claude-sdk")).not.toContain("ToolSearch");
    // Everything else stays for every connector
    const all: (ConnectorType | undefined)[] = [
      "claude-cli", "copilot-sdk", "openai-compat", "claude-sdk", undefined,
    ];
    for (const c of all) {
      expect(disallowedToolsForConnector(c)).toContain("Bash");
      expect(disallowedToolsForConnector(c)).toContain("Agent");
      expect(disallowedToolsForConnector(c)).toContain("TaskCreate");
    }
  });
});
