import { test, expect, describe } from "bun:test";
import { researchCardScript } from "./research-card.ts";
import { buildOrchestratePrompt as serverBuildOrchestratePrompt } from "../../../hivemind/devloop-prompts.ts";

// research-card.ts only exports researchCardScript() — a browser-injectable JS string.
// parseResearchContent is defined inside that string, NOT as a TS export.
// We test the exported function and verify the JS string contains the expected definitions.

describe("researchCardScript", () => {

  test("contains RESEARCH_MARKER definition", () => {
    const script = researchCardScript();
    expect(script).toContain("RESEARCH_MARKER");
    expect(script).toContain("<!-- research:jira -->");
  });

  test("contains parseResearchContent function", () => {
    const script = researchCardScript();
    expect(script).toContain("function parseResearchContent(text)");
  });

  test("contains renderResearchCard function", () => {
    const script = researchCardScript();
    expect(script).toContain("function renderResearchCard(parsed)");
  });

  test("contains showResearchActions function", () => {
    const script = researchCardScript();
    expect(script).toContain("function showResearchActions(phase)");
  });

  test("contains saveResearchReport function", () => {
    const script = researchCardScript();
    expect(script).toContain("function saveResearchReport()");
  });

  test("contains the role-aware hivemind handoff functions", () => {
    const script = researchCardScript();
    expect(script).toContain("function buildStartBuildingPrompt(planPath, specPath, roles)");
    expect(script).toContain("function showHandoffConfirm(roles)");
    expect(script).toContain("function testHandoffInstruction(specPath, planPath)");
    expect(script).toContain("function confirmHandoffPrompt(roles, planPath, specPath)");
    expect(script).toContain("function handoffPaths()");
    expect(script).toContain("function checkSpecStatus(botName, issueKey)");
  });

  test("Start Building is disabled until a work plan exists, and gated on spec approval for spec-loop bots", () => {
    const script = researchCardScript();
    expect(script).toContain("buildBtn.disabled = !reportExists");
    // The Phase-3 approval gate: spec-loop bots (a specDomain prompt) also need an approved spec.
    expect(script).toContain("hasSpecDomain && !specApproved");
    expect(script).toContain("Approve the domain spec first");
  });

  test("contains the Phase 5 live dev_run helpers", () => {
    const script = researchCardScript();
    expect(script).toContain("function fetchDevRun(cb)");
    expect(script).toContain("function renderRunAffordance()");
    expect(script).toContain("function renderRunCard()");
    expect(script).toContain("function onDevRunEvent(event)");
    expect(script).toContain("function showOrchestrateConfirm()");
    expect(script).toContain("function buildOrchestratePrompt(specPath, planPath)");
    expect(script).toContain("function resendHandoffPrompt(handoff, pickAnother)");
    expect(script).toContain("function phaseForStage(stage)");
  });

  test("Phase 6b: renders the auto-re-engage-exhausted affordance on a capped red run", () => {
    const script = researchCardScript();
    // Mirror constant + the gated surface live in the run card.
    expect(script).toContain("var MAX_REENGAGE_ATTEMPTS = 2;");
    expect(script).toContain("dev-run-exhausted");
    expect(script).toContain("(run.reengageCount || 0) >= MAX_REENGAGE_ATTEMPTS");
    expect(script).toContain("Auto-re-engage exhausted");
  });

  test("the reply-counter is retired — no researchBotReplies references remain", () => {
    // Phase 5: affordance visibility is driven off dev_run state (status +
    // research_stage + handoff rows), not the positional client-side counter.
    expect(researchCardScript()).not.toContain("researchBotReplies");
  });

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

  test("the orchestrate confirm renders only when parked at ready_to_verify with no orchestrate handoff yet", () => {
    const script = researchCardScript();
    // Guards against a duplicate e2e: delegate_task records the orchestrate
    // handoff but doesn't recompute dev_run.status, so the gate must also check
    // no orchestrate handoff exists (not just the status + the in-flight flag).
    expect(script).toContain("run.status === 'ready_to_verify' && !hasOrchestrate && !pendingOrchestrate");
    expect(script).toContain("h.role === 'orchestrate'");
  });

  test("resendHandoffPrompt re-delegates a stale handoff via delegate_task (per role)", () => {
    // String-contains targeting resendHandoffPrompt's body (it calls handoffPaths/
    // getBotInfo from the IIFE scope, so it can't be eval'd standalone like the
    // pure prompt builders). The role param + 'gone quiet' framing are unique to it.
    const script = researchCardScript();
    expect(script).toContain("has gone quiet");
    expect(script).toContain("(NOT send_to_peer), role: \"' + handoff.role");
  });

  test("saveDomainSpec flips the in-session specApproved gate on approval", () => {
    // Regression guard: clicking Approve Spec must set specApproved in-memory so
    // the build+test fan-out unlocks without a page reload (the re-render reads it).
    const script = researchCardScript();
    expect(script).toContain("if (approved) specApproved = true;");
  });
});
