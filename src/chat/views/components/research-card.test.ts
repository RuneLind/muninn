import { test, expect, describe } from "bun:test";
import { researchCardScript } from "./research-card.ts";
import { buildOrchestratePrompt as serverBuildOrchestratePrompt } from "../../../hivemind/devloop-prompts.ts";

// research-card.ts only exports researchCardScript() — a browser-injectable JS string.
// parseResearchContent is defined inside that string, NOT as a TS export.
// We test the exported function and verify the JS string contains the expected definitions.

describe("researchCardScript", () => {

  test("buildOrchestratePrompt stays in SYNC with the server mirror (devloop-prompts.ts)", () => {
    // The client copy (this JS-string builder) and the server copy
    // (devloop-prompts.ts, used by the 6a auto-orchestrate turn) are flagged
    // "KEEP IN SYNC" — an auto-fired verify must behave identically to the
    // user-clicked one. This pins them so a drift in either fails loudly.
    const script = researchCardScript();
    const clientFn = new Function(script + "\nreturn buildOrchestratePrompt;")() as (
      specPath: string,
      planPath: string,
    ) => string;

    for (const specPath of ["/abs/specs/u1/X-1.md", ""]) {
      // The server builder ignores planPath (only the spec path is referenced),
      // so the client output for any planPath must equal the server output.
      const client = clientFn(specPath, "/abs/reports/u1/X-1.md");
      const server = serverBuildOrchestratePrompt(specPath);
      expect(client).toBe(server);
    }
  });
});
