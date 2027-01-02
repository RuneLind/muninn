import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import {
  saveSpan,
  updateSpan,
  getRecentTraces,
  getTrace,
  getTraceFilterOptions,
  countFailedRuns,
  getTraceStats,
  cleanupOldTraces,
  traceExists,
} from "./traces.ts";

setupTestDb();

function makeRootSpan(overrides: Record<string, unknown> = {}) {
  const traceId = crypto.randomUUID();
  const id = crypto.randomUUID();
  return {
    id,
    traceId,
    name: "telegram_text",
    kind: "root" as const,
    botName: "testbot",
    userId: "user-1",
    username: "testuser",
    platform: "telegram",
    startedAt: new Date(),
    ...overrides,
  };
}

describe("traces", () => {
  describe("saveSpan + getRecentTraces", () => {
    test("saves and retrieves a root span", async () => {
      const span = makeRootSpan();
      await saveSpan(span);

      const traces = await getRecentTraces(10);
      expect(traces.length).toBeGreaterThanOrEqual(1);
      const found = traces.find((t) => t.id === span.id)!;
      expect(found).toBeTruthy();
      expect(found.traceId).toBe(span.traceId);
      expect(found.name).toBe("telegram_text");
      expect(found.botName).toBe("testbot");
      expect(found.kind).toBe("root");
      expect(found.status).toBe("ok");
    });

    test("saves span with object attributes via sql.json", async () => {
      const span = makeRootSpan({
        attributes: { inputTokens: 5000, outputTokens: 200, model: "sonnet" },
      });
      await saveSpan(span);

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === span.id)!;
      expect(found.attributes.inputTokens).toBe(5000);
      expect(found.attributes.outputTokens).toBe(200);
      expect(found.attributes.model).toBe("sonnet");
    });

    test("filters by botName", async () => {
      await saveSpan(makeRootSpan({ botName: "bot-a" }));
      await saveSpan(makeRootSpan({ botName: "bot-b" }));

      const traces = await getRecentTraces(10, 0, "bot-a");
      expect(traces).toHaveLength(1);
      expect(traces[0]!.botName).toBe("bot-a");
    });

    test("filters by name", async () => {
      await saveSpan(makeRootSpan({ name: "telegram_text" }));
      await saveSpan(makeRootSpan({ name: "slack_message" }));

      const traces = await getRecentTraces(10, 0, undefined, "slack_message");
      expect(traces).toHaveLength(1);
      expect(traces[0]!.name).toBe("slack_message");
    });

    test("respects limit and offset", async () => {
      for (let i = 0; i < 5; i++) {
        await saveSpan(makeRootSpan({ startedAt: new Date(Date.now() + i * 1000) }));
      }

      const page1 = await getRecentTraces(2, 0);
      expect(page1).toHaveLength(2);

      const page2 = await getRecentTraces(2, 2);
      expect(page2).toHaveLength(2);

      // No overlap
      expect(page1[0]!.id).not.toBe(page2[0]!.id);
    });
  });

  describe("updateSpan", () => {
    test("updates duration and status", async () => {
      const span = makeRootSpan();
      await saveSpan(span);

      await updateSpan(span.id, { durationMs: 1500, status: "error" });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === span.id)!;
      expect(found.durationMs).toBe(1500);
      expect(found.status).toBe("error");
    });

    test("merges attributes into existing", async () => {
      const span = makeRootSpan({
        attributes: { initial: true },
      });
      await saveSpan(span);

      await updateSpan(span.id, {
        attributes: { inputTokens: 3000, outputTokens: 100 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === span.id)!;
      expect(found.attributes.initial).toBe(true);
      expect(found.attributes.inputTokens).toBe(3000);
      expect(found.attributes.outputTokens).toBe(100);
    });

    test("preserves attributes when none provided", async () => {
      const span = makeRootSpan({
        attributes: { keep: "me" },
      });
      await saveSpan(span);

      await updateSpan(span.id, { durationMs: 500 });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === span.id)!;
      expect(found.attributes.keep).toBe("me");
    });
  });

  describe("LATERAL JOIN token extraction", () => {
    test("pulls tokens from child claude span with object attributes", async () => {
      const root = makeRootSpan();
      await saveSpan(root);

      // Child claude span with object attributes (post-fix format)
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 50000, outputTokens: 800, model: "sonnet" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(50000);
      expect(found.attributes.outputTokens).toBe(800);
    });

    test("pulls connector + model from claude child span", async () => {
      const root = makeRootSpan();
      await saveSpan(root);

      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: {
          connector: "copilot-sdk",
          requestedModel: "sonnet",
          model: "claude-sonnet-4-6",
          inputTokens: 1000,
          outputTokens: 50,
        },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.connector).toBe("copilot-sdk");
      expect(found.attributes.requestedModel).toBe("sonnet");
      expect(found.attributes.model).toBe("claude-sonnet-4-6");
    });

    test("returns null tokens when no claude child span exists", async () => {
      const root = makeRootSpan();
      await saveSpan(root);

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      // No inputTokens/outputTokens since there's no claude child
      expect(found.attributes.inputTokens).toBeUndefined();
      expect(found.attributes.outputTokens).toBeUndefined();
    });

    test("root span tokens take precedence over LATERAL JOIN", async () => {
      const root = makeRootSpan();
      await saveSpan(root);

      // Root span already has tokens (from t.finish("ok", { inputTokens, outputTokens }))
      await updateSpan(root.id, {
        attributes: { inputTokens: 99999, outputTokens: 999 },
      });

      // Child claude span has different token values
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 50000, outputTokens: 800 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      // Root's own tokens should win
      expect(found.attributes.inputTokens).toBe(99999);
      expect(found.attributes.outputTokens).toBe(999);
    });

    test("a two-pass capture root reports BOTH passes, not the summary call alone", async () => {
      // The shape the dense YouTube path writes: one root, a `claude:select`
      // span and a `claude` span, the root finished with the two summed. The
      // `c` lateral matches the `claude` child alone, so anything that let it
      // win would report the summary pass's spend as the whole job's — and
      // `/traces` would disagree with the `/agents` card about one capture.
      const root = makeRootSpan({ name: "capture:youtube", platform: "capture" });
      await saveSpan(root);
      await updateSpan(root.id, {
        attributes: { inputTokens: 398449, outputTokens: 12927, toolCount: 50 },
      });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude:select",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 67439, outputTokens: 3993, toolCount: 10 },
      });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 331010, outputTokens: 8934, toolCount: 40, model: "claude-opus-5" },
      });

      const found = (await getRecentTraces(10)).find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(398449);
      expect(found.attributes.outputTokens).toBe(12927);
      expect(found.attributes.toolCount).toBe(50);
      // The MODEL still comes from the `claude` child, which is the synthesis
      // pass — the one a reader means by "what model wrote this".
      expect(found.attributes.model).toBe("claude-opus-5");
    });

    test("a root that stamped ZERO keeps its zero — an absence is not a 0", async () => {
      // `!attrs.inputTokens` reads a stamped 0 as "nothing here" and backfills
      // the child's number over it, so a job whose connector reported no usage
      // was shown the usage of one call inside it.
      const root = makeRootSpan({ name: "capture:youtube", platform: "capture" });
      await saveSpan(root);
      await updateSpan(root.id, { attributes: { inputTokens: 0, outputTokens: 0, toolCount: 0 } });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 12, outputTokens: 3, toolCount: 4 },
      });

      const found = (await getRecentTraces(10)).find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(0);
      expect(found.attributes.outputTokens).toBe(0);
      expect(found.attributes.toolCount).toBe(0);
    });

    test("aggregates watcher child telemetry onto scheduler_tick roots", async () => {
      const root = makeRootSpan({ name: "scheduler_tick", userId: null, username: null, platform: null });
      await saveSpan(root);

      const email = {
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 95719, outputTokens: 608, model: "claude-haiku-4-5-20251001", connector: "claude-cli" },
      };
      const x = {
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:x",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 1000, outputTokens: 100, model: "claude-haiku-4-5-20251001", connector: "claude-cli" },
      };
      // A tokenless watcher (ran no model) must not affect the aggregate.
      const news = {
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:news",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "news" },
      };
      await saveSpan(email);
      await saveSpan(x);
      await saveSpan(news);
      // Tool child spans under the email watcher → tool_count.
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: email.id,
        name: "search_emails (gmail)",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { toolName: "mcp__gmail__search_emails" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(96719);
      expect(found.attributes.outputTokens).toBe(708);
      expect(found.attributes.model).toBe("claude-haiku-4-5-20251001");
      expect(found.attributes.connector).toBe("claude-cli");
      expect(found.attributes.toolCount).toBe(1);
    });

    test("tick with two watcher models shows 'mixed'", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      for (const [type, model] of [["email", "claude-haiku-4-5-20251001"], ["anthropic", "claude-sonnet-4-6"]] as const) {
        await saveSpan({
          id: crypto.randomUUID(),
          traceId: root.traceId,
          parentId: root.id,
          name: `watcher:${type}`,
          kind: "span" as const,
          startedAt: new Date(),
          attributes: { inputTokens: 10, outputTokens: 1, model, connector: "claude-cli" },
        });
      }

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.model).toBe("mixed");
      expect(found.attributes.connector).toBe("claude-cli");
    });

    test("two watchers with different models ⇒ mixed + SUMMED tokens (regression: a single-watcher fixture can coincidentally match w)", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      const models = [
        ["email", "claude-haiku-4-5-20251001", 95719, 608],
        ["anthropic", "claude-sonnet-4-6", 1281, 92],
      ] as const;
      for (const [type, model, inputTokens, outputTokens] of models) {
        await saveSpan({
          id: crypto.randomUUID(),
          traceId: root.traceId,
          parentId: root.id,
          name: `watcher:${type}`,
          kind: "span" as const,
          startedAt: new Date(),
          attributes: { inputTokens, outputTokens, model, connector: "claude-cli" },
        });
      }

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      // Summed across both watchers — NOT a single watcher's value.
      expect(found.attributes.inputTokens).toBe(95719 + 1281);
      expect(found.attributes.outputTokens).toBe(608 + 92);
      expect(found.attributes.model).toBe("mixed");
      expect(found.attributes.connector).toBe("claude-cli");
    });

    test("tick whose watchers were all quiet-hours skipped carries quietSkips (and no backend)", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "email", quietHoursSkipped: true },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.quietSkips).toBe(1);
      expect(found.attributes.connector).toBeUndefined();
      expect(found.attributes.model).toBeUndefined();
    });

    test("tick whose watcher stamped modelCalls=0 carries noModelCall", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:anthropic",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "anthropic", alertsFound: 0, modelCalls: 0 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.noModelCall).toBe(true);
      expect(found.attributes.modelErrors).toBeUndefined();
      expect(found.attributes.connector).toBeUndefined();
    });

    test("tick whose watcher stamped modelErrors carries modelErrors, not noModelCall", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:anthropic",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "anthropic", modelCalls: 0, modelErrors: 1 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.modelErrors).toBe(1);
      expect(found.attributes.noModelCall).toBeUndefined();
    });

    test("tick with a successful model call does NOT carry noModelCall from a model-free sibling", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 100, outputTokens: 10, model: "claude-haiku-4-5-20251001", connector: "claude-cli", modelCalls: 1 },
      });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:wiki-committer",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "wiki-committer", modelCalls: 0 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.connector).toBe("claude-cli");
      expect(found.attributes.noModelCall).toBeUndefined();
    });

    test("gardener tick with no modelCalls stamp stays ambiguous (no noModelCall)", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:wiki-gardener",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "wiki-gardener", alertsFound: 0 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.noModelCall).toBeUndefined();
      expect(found.attributes.modelErrors).toBeUndefined();
    });

    test("tick with a real model run does NOT lose backend to a sibling quiet skip", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 100, outputTokens: 10, model: "claude-haiku-4-5-20251001", connector: "claude-cli" },
      });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:x",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "x", quietHoursSkipped: true },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.connector).toBe("claude-cli");
      expect(found.attributes.quietSkips).toBe(1);
    });

    test("single-watcher tick carries its work unit name", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 100, outputTokens: 10, model: "claude-haiku-4-5-20251001", connector: "claude-cli" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toEqual(["watcher:email"]);
      // Display-only: the backend aggregate is untouched by the rollup.
      expect(found.attributes.connector).toBe("claude-cli");
    });

    test("briefing tick carries its task work unit (and quiet skips still compose)", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "task:briefing",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "task" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toEqual(["task:briefing"]);
    });

    test("quiet-hours-skipped watcher tick still names its work unit", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "email", quietHoursSkipped: true },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toEqual(["watcher:email"]);
      expect(found.attributes.quietSkips).toBe(1);
    });

    test("non-tick root (chat) carries no workUnits", async () => {
      const root = makeRootSpan();
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { inputTokens: 10, outputTokens: 1, model: "sonnet", connector: "claude-cli" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toBeUndefined();
    });

    test("multi-watcher tick lists every unit, tie-broken by name", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      // Watchers run under Promise.allSettled and routinely tie at the same
      // millisecond — the identical startedAt makes the name tiebreak load-bearing.
      const tie = new Date();
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:x",
        kind: "span" as const,
        startedAt: tie,
        attributes: { type: "x" },
      });
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: tie,
        attributes: { type: "email" },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toEqual(["watcher:email", "watcher:x"]);
    });

    test("goal-only tick is named by its goal span", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "goal_checkins",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { count: 1 },
      });

      const traces = await getRecentTraces(10);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.workUnits).toEqual(["goal_checkins"]);
    });

    test("name filter matches the work unit the tick is renamed after", async () => {
      const emailTick = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(emailTick);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: emailTick.traceId,
        parentId: emailTick.id,
        name: "watcher:email",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "email" },
      });

      const xTick = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(xTick);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: xTick.traceId,
        parentId: xTick.id,
        name: "watcher:x",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { type: "x" },
      });

      const chat = makeRootSpan({ name: "web_message" });
      await saveSpan(chat);

      const byUnit = await getRecentTraces(10, 0, undefined, "watcher:email");
      expect(byUnit.map((t) => t.id)).toEqual([emailTick.id]);

      // Filtering by the root name still returns every tick, renamed or not.
      const byRoot = await getRecentTraces(10, 0, undefined, "scheduler_tick");
      expect(byRoot.map((t) => t.id).sort()).toEqual([emailTick.id, xTick.id].sort());

      // Non-tick roots are unaffected by the EXISTS branch.
      const byChat = await getRecentTraces(10, 0, undefined, "web_message");
      expect(byChat.map((t) => t.id)).toEqual([chat.id]);
    });

    test("name filter ignores non-work-unit child spans", async () => {
      const root = makeRootSpan({ name: "scheduler_tick" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        attributes: { model: "sonnet", connector: "claude-cli" },
      });

      const traces = await getRecentTraces(10, 0, undefined, "claude");
      expect(traces).toHaveLength(0);
    });
  });

  // ── Rec 1: the walk aggregate (the deterministic connector/model-bearing
  // fallback for trace shapes the `c` fast path and `w` watcher aggregate miss) ──
  describe("walk aggregate (connector-bearing / model-only fallback)", () => {
    test("factcheck-shaped trace: claim-0 + claim-1 + compose summed; connector-less extract span excluded from mixed-collapse AND the token sum", async () => {
      const root = makeRootSpan({ name: "factcheck", userId: null, username: null, platform: null });
      await saveSpan(root);

      // Two indexed claim spans + a compose span, all on the SAME connector/model.
      // Named claude:claim-<i>/compose (NOT "claude"), so they deliberately fall
      // THROUGH the `c` fast path (name='claude' LIMIT 1) to the walk's summing.
      const claim0 = {
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude:claim-0", kind: "span" as const, startedAt: new Date(),
        // requestedModel mirrors the seam's start stamp (every claim span now carries it).
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", model: "claude-sonnet-4-6", inputTokens: 1000, outputTokens: 50 },
      };
      await saveSpan(claim0);
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude:claim-1", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", model: "claude-sonnet-4-6", inputTokens: 2000, outputTokens: 80 },
      });
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "compose", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", model: "claude-sonnet-4-6", inputTokens: 500, outputTokens: 20 },
      });
      // The Haiku extract span carries a MODEL but no CONNECTOR (it runs through
      // the Haiku router, not the bot connector) — it must be excluded from the
      // connector-set's mixed-collapse and token sum. The router backend is
      // stamped under `haikuBackend` (NOT `connector`) precisely so it stays
      // invisible to the walk's connector collapse (see factcheck-sse.ts).
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "extract", kind: "span" as const, startedAt: new Date(),
        attributes: { model: "claude-haiku-4-5-20251001", haikuBackend: "cli", inputTokens: 9999, outputTokens: 999 },
      });
      // A WebFetch tool child span under a claim → depth-agnostic tool_count.
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: claim0.id,
        name: "WebFetch", kind: "span" as const, startedAt: new Date(),
        attributes: { toolName: "WebFetch" },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      // Extract's 9999/999 EXCLUDED — only the three connector-bearing spans sum.
      expect(found.attributes.inputTokens).toBe(1000 + 2000 + 500);
      expect(found.attributes.outputTokens).toBe(50 + 80 + 20);
      // Single connector-bearing model despite the extract span's different model.
      expect(found.attributes.model).toBe("claude-sonnet-4-6");
      // Gate (c): the extract span's `haikuBackend` attr does NOT participate in
      // the connector collapse, so the row stays the verify connector — never
      // flipped to 'mixed' by the router backend.
      expect(found.attributes.connector).toBe("claude-sdk");
      expect(found.attributes.connector).not.toBe("mixed");
      expect(found.attributes.toolCount).toBe(1);
    });

    test("factcheck-shaped trace with an ERRORED claim: the errored span (connector + requestedModel, NO model) does NOT flip the row to 'mixed'; tokens sum over the connector-bearing set", async () => {
      // Regression for the seam's central fix: a claim span stamps `requestedModel`
      // (an ALIAS) at START but only stamps the resolved `model` at successful END.
      // When the claim ERRORS, the span carries connector + requestedModel + error
      // but NO `model` — so it contributes nothing to the walk's DISTINCT-model
      // collapse (the row reports the single resolved model, never 'mixed') and its
      // (absent) tokens drop out of the connector-bearing sum. Before the fix the
      // errored span retained the model alias and flipped the row to 'mixed'.
      const root = makeRootSpan({ name: "factcheck", userId: null, username: null, platform: null });
      await saveSpan(root);

      // claim-0 succeeded — resolved model + tokens.
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude:claim-0", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", model: "claude-sonnet-5", inputTokens: 1000, outputTokens: 50 },
      });
      // claim-1 ERRORED — start stamp only (connector + requestedModel alias + error),
      // NO resolved `model`, NO tokens.
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude:claim-1", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", error: "verify call failed" },
      });
      // compose succeeded — same resolved model.
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "compose", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", requestedModel: "sonnet", model: "claude-sonnet-5", inputTokens: 500, outputTokens: 20 },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      // Single resolved model despite the errored claim — NOT 'mixed'.
      expect(found.attributes.model).toBe("claude-sonnet-5");
      expect(found.attributes.connector).toBe("claude-sdk");
      // Tokens sum over the connector-bearing set; the errored span carries no
      // tokens and so contributes 0 (claim-0 + compose only).
      expect(found.attributes.inputTokens).toBe(1000 + 500);
      expect(found.attributes.outputTokens).toBe(50 + 20);
    });

    test("task:briefing-shaped nested trace: reads the nested `claude` child, NOT the token-duplicating parent task span (no double count)", async () => {
      // scheduler_tick → task:briefing → claude (nested; `c` only reads a DIRECT
      // root child named 'claude'). The task span carries the SAME tokens as its
      // claude child but NO connector, so it is excluded from the connector-set
      // — proving the walk sums connector-bearing spans only (no double count).
      const root = makeRootSpan({ name: "scheduler_tick", userId: null, username: null, platform: null });
      await saveSpan(root);
      const taskSpan = {
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "task:briefing", kind: "span" as const, startedAt: new Date(),
        attributes: { model: "claude-sonnet-4-6", inputTokens: 5000, outputTokens: 300 },
      };
      await saveSpan(taskSpan);
      const claudeChild = {
        id: crypto.randomUUID(), traceId: root.traceId, parentId: taskSpan.id,
        name: "claude", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", model: "claude-sonnet-4-6", inputTokens: 5000, outputTokens: 300 },
      };
      await saveSpan(claudeChild);
      for (let i = 0; i < 2; i++) {
        await saveSpan({
          id: crypto.randomUUID(), traceId: root.traceId, parentId: claudeChild.id,
          name: `tool-${i}`, kind: "span" as const, startedAt: new Date(),
          attributes: { toolName: `mcp__x__t${i}` },
        });
      }

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(5000); // NOT 10000
      expect(found.attributes.outputTokens).toBe(300);
      expect(found.attributes.model).toBe("claude-sonnet-4-6");
      expect(found.attributes.connector).toBe("claude-sdk");
      expect(found.attributes.toolCount).toBe(2);
    });

    test("reminder-shaped trace: task span carries its own connector/model/tokens (spawnHaiku, no `claude` child)", async () => {
      const root = makeRootSpan({ name: "scheduler_tick", userId: null, username: null, platform: null });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "task:reminder", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-cli", model: "claude-haiku-4-5-20251001", inputTokens: 800, outputTokens: 40 },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(800);
      expect(found.attributes.outputTokens).toBe(40);
      expect(found.attributes.model).toBe("claude-haiku-4-5-20251001");
      expect(found.attributes.connector).toBe("claude-cli");
    });

    test("model-only fallback: a span carrying a model but no connector reports the model with a NULL connector (honest, no fabrication)", async () => {
      const root = makeRootSpan({ name: "interest_profile", userId: null, username: null, platform: null });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "generate", kind: "span" as const, startedAt: new Date(),
        attributes: { model: "claude-haiku-4-5-20251001", inputTokens: 1200, outputTokens: 90 },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.model).toBe("claude-haiku-4-5-20251001");
      expect(found.attributes.inputTokens).toBe(1200);
      expect(found.attributes.outputTokens).toBe(90);
      // Connector truly absent — never fabricated.
      expect(found.attributes.connector).toBeUndefined();
    });

    test("chat-shaped trace (direct `claude` child) is unchanged by the walk: c fast path still wins", async () => {
      const root = makeRootSpan({ name: "telegram_text" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", model: "claude-sonnet-4-6", requestedModel: "sonnet", inputTokens: 42000, outputTokens: 700, toolCount: 0 },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.inputTokens).toBe(42000);
      expect(found.attributes.outputTokens).toBe(700);
      expect(found.attributes.model).toBe("claude-sonnet-4-6");
      expect(found.attributes.requestedModel).toBe("sonnet");
      expect(found.attributes.connector).toBe("claude-sdk");
    });

    test("goal-run root (Rec 5): connector + model stamped on the root's OWN attrs render non-blank (mapRow root precedence, no `claude` child, no walk)", async () => {
      // A goal_reminder/goal_checkin trace is a bare root — the tool-less prompt now
      // routes through the Haiku router (`callHaikuMessageWithFallback`), which runs
      // no tools and stamps no `claude` model span, so the honest backend + model
      // ride on the root's own attrs (goalRunMeta). The `connector` value is the
      // ACTUAL router backend that ran, mapped through `backendConnector` into the
      // connector vocabulary — a cli backend stamps 'claude-cli' (SAME value as the
      // bot's briefing/watcher spans, so a tick with both never renders 'Mixed');
      // anthropic/copilot pass through. No child spans ⇒ c/w/walk all miss; the row
      // must still show the backend ('claude-cli' → Claude Code) + the model.
      const root = makeRootSpan({ name: "goal_reminder", platform: "telegram" });
      await saveSpan(root);
      await updateSpan(root.id, {
        attributes: {
          connector: "claude-cli",
          model: "claude-haiku-4-5-20251001",
          inputTokens: 640,
          outputTokens: 55,
        },
      });

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      expect(found.attributes.connector).toBe("claude-cli");
      expect(found.attributes.model).toBe("claude-haiku-4-5-20251001");
      expect(found.attributes.inputTokens).toBe(640);
      expect(found.attributes.outputTokens).toBe(55);
    });

    test("chat trace with co-resident extractor spans (Rec 4): a DISTINCT extractor `connector` does NOT flip the chat row to 'mixed' — the `c` fast path wins", async () => {
      // Rec 4 stamps the Haiku router backend as `connector` (cli/anthropic/
      // copilot) on the memory/goal/schedule extractor spans, which run as DIRECT
      // children of the chat root, sibling to the chat's own `claude` span. The
      // walk would collapse the two distinct connectors to 'mixed', but the chat
      // root is served by the `c` fast path (direct `claude` child), so the row
      // stays the chat connector + tokens — proving the extractor stamp is safe.
      const root = makeRootSpan({ name: "telegram_message" });
      await saveSpan(root);
      await saveSpan({
        id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
        name: "claude", kind: "span" as const, startedAt: new Date(),
        attributes: { connector: "claude-sdk", model: "claude-sonnet-4-6", requestedModel: "sonnet", inputTokens: 30000, outputTokens: 500 },
      });
      // Three extractor siblings on a DIFFERENT (Haiku-router) connector.
      for (const spanName of ["memory_extraction", "goal_detection", "schedule_detection"]) {
        await saveSpan({
          id: crypto.randomUUID(), traceId: root.traceId, parentId: root.id,
          name: spanName, kind: "span" as const, startedAt: new Date(),
          attributes: { connector: "cli", model: "claude-haiku-4-5-20251001", inputTokens: 800, outputTokens: 40 },
        });
      }

      const traces = await getRecentTraces(20);
      const found = traces.find((t) => t.id === root.id)!;
      // The chat `claude` child wins — NOT 'mixed', and the chat's own tokens/model.
      expect(found.attributes.connector).toBe("claude-sdk");
      expect(found.attributes.connector).not.toBe("mixed");
      expect(found.attributes.model).toBe("claude-sonnet-4-6");
      expect(found.attributes.inputTokens).toBe(30000);
      expect(found.attributes.outputTokens).toBe(500);
    });
  });

  describe("mapRow attribute guard", () => {
    test("non-object attributes (null / string / array) collapse to empty object", async () => {
      // Producer code can't write these shapes today, but a hand-INSERTed row
      // shouldn't poison the type contract for callers.
      const { getDb } = await import("./client.ts");
      const sql = getDb();
      const traceId = crypto.randomUUID();
      const ids = { nul: crypto.randomUUID(), str: crypto.randomUUID(), arr: crypto.randomUUID() };

      await sql`INSERT INTO traces (id, trace_id, name, kind, started_at, attributes) VALUES (${ids.nul}, ${traceId}, 'nul', 'root', now(), null)`;
      await sql`INSERT INTO traces (id, trace_id, name, kind, started_at, attributes) VALUES (${ids.str}, ${traceId}, 'str', 'root', now(), '"hi"'::jsonb)`;
      await sql`INSERT INTO traces (id, trace_id, name, kind, started_at, attributes) VALUES (${ids.arr}, ${traceId}, 'arr', 'root', now(), '[1,2]'::jsonb)`;

      const spans = await getTrace(traceId);
      for (const s of spans) {
        expect(typeof s.attributes).toBe("object");
        expect(Array.isArray(s.attributes)).toBe(false);
        expect(s.attributes).not.toBeNull();
      }
    });
  });

  describe("getTrace", () => {
    test("returns all spans for a trace in order", async () => {
      const root = makeRootSpan();
      await saveSpan(root);

      const childId = crypto.randomUUID();
      await saveSpan({
        id: childId,
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(Date.now() + 100),
      });

      const eventId = crypto.randomUUID();
      await saveSpan({
        id: eventId,
        traceId: root.traceId,
        parentId: root.id,
        name: "telegram_send",
        kind: "event" as const,
        startedAt: new Date(Date.now() + 200),
      });

      const spans = await getTrace(root.traceId);
      expect(spans).toHaveLength(3);
      expect(spans[0]!.id).toBe(root.id);
      expect(spans[1]!.id).toBe(childId);
      expect(spans[2]!.id).toBe(eventId);
    });
  });

  describe("getTraceFilterOptions", () => {
    test("returns distinct bot names and trace types", async () => {
      await saveSpan(makeRootSpan({ botName: "jarvis", name: "telegram_text" }));
      await saveSpan(makeRootSpan({ botName: "jira-assistant", name: "slack_message" }));
      await saveSpan(makeRootSpan({ botName: "jarvis", name: "telegram_text" })); // duplicate

      // Child span — should not appear in types (parent_id IS NULL filter)
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: crypto.randomUUID(),
        parentId: crypto.randomUUID(),
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
        botName: "jarvis",
      });

      const options = await getTraceFilterOptions();
      expect(options.bots.sort()).toEqual(["jarvis", "jira-assistant"]);
      expect(options.types.sort()).toEqual(["slack_message", "telegram_text"]);
    });

    test("excludes null bot names", async () => {
      await saveSpan(makeRootSpan({ botName: null, name: "scheduler_tick" }));
      await saveSpan(makeRootSpan({ botName: "jarvis", name: "telegram_text" }));

      const options = await getTraceFilterOptions();
      expect(options.bots).toEqual(["jarvis"]);
      expect(options.types.sort()).toEqual(["scheduler_tick", "telegram_text"]);
    });

    test("includes scheduler_tick work-unit names alongside root names", async () => {
      const root = makeRootSpan({ name: "scheduler_tick", botName: "jarvis" });
      await saveSpan(root);
      for (const name of ["watcher:email", "task:briefing", "goal_checkins", "failure_alerts"]) {
        await saveSpan({
          id: crypto.randomUUID(),
          traceId: root.traceId,
          parentId: root.id,
          name,
          kind: "span" as const,
          startedAt: new Date(),
        });
      }
      // Non-work-unit child of a tick — must not reach the dropdown.
      await saveSpan({
        id: crypto.randomUUID(),
        traceId: root.traceId,
        parentId: root.id,
        name: "claude",
        kind: "span" as const,
        startedAt: new Date(),
      });
      await saveSpan(makeRootSpan({ name: "telegram_text", botName: "jarvis" }));

      const options = await getTraceFilterOptions();
      expect(options.types.sort()).toEqual([
        "failure_alerts",
        "goal_checkins",
        "scheduler_tick",
        "task:briefing",
        "telegram_text",
        "watcher:email",
      ]);
    });

    test("returns empty arrays when no traces exist", async () => {
      const options = await getTraceFilterOptions();
      expect(options.bots).toEqual([]);
      expect(options.types).toEqual([]);
    });
  });

  describe("cleanupOldTraces", () => {
    test("deletes traces older than retention period", async () => {
      const { getDb } = await import("./client.ts");
      const sql = getDb();

      // Insert an old trace
      const oldId = crypto.randomUUID();
      await sql`
        INSERT INTO traces (id, trace_id, name, kind, started_at, created_at)
        VALUES (${oldId}, ${crypto.randomUUID()}, 'old', 'root', now() - interval '30 days', now() - interval '30 days')
      `;

      // Insert a recent trace
      const newSpan = makeRootSpan();
      await saveSpan(newSpan);

      const deleted = await cleanupOldTraces(7);
      expect(deleted).toBe(1);

      const remaining = await getRecentTraces(50);
      expect(remaining.find((t) => t.id === oldId)).toBeUndefined();
      expect(remaining.find((t) => t.id === newSpan.id)).toBeTruthy();
    });

    test("a window under 1 day throws and deletes nothing", async () => {
      const span = makeRootSpan();
      await saveSpan(span);
      for (const days of [0, -1]) {
        await expect(cleanupOldTraces(days)).rejects.toThrow(/at least 1 day/);
      }
      expect((await getRecentTraces(50)).find((t) => t.id === span.id)).toBeTruthy();
    });
  });
});

/**
 * The yes/no the summaries prompt route asks.
 *
 * `getTraceOwner` answers it as a side effect, but it sorts to find the ROOT —
 * work a caller that only wants "is the waterfall still there?" does not need.
 */
describe("failed runs", () => {
  const TIMEOUT = "Haiku timed out after 4170ms (budget 60000ms)";
  const HOUR = 3_600_000;
  type Step = { name: string; error?: string; sleptMs?: number; sleptBeforeMs?: number; steps?: Step[] };
  /** A stored run with its steps; a step with an `error` failed, as the run did when `error` is given. */
  async function run(opts: { ago?: number; botName?: string; name?: string; error?: string; attributes?: Record<string, unknown>; steps?: Step[] } = {}): Promise<string> {
    const startedAt = new Date(Date.now() - (opts.ago ?? 60_000));
    const root = makeRootSpan({ name: opts.name ?? "scheduler_tick", startedAt, botName: opts.botName ?? "testbot", attributes: opts.attributes });
    await saveSpan(root);
    await updateSpan(root.id, { status: opts.error ? "error" : "ok", durationMs: 100, attributes: opts.error ? { error: opts.error } : undefined });
    const add = async (steps: Step[] = [], parentId: string): Promise<void> => {
      for (const s of steps) {
        const id = crypto.randomUUID();
        await saveSpan({ id, traceId: root.traceId, parentId, name: s.name, kind: "span", botName: root.botName, startedAt });
        await updateSpan(id, { status: s.error ? "error" : "ok", durationMs: 5, attributes: { ...(s.error && { error: s.error }), ...(s.sleptMs && { sleptMs: s.sleptMs }), ...(s.sleptBeforeMs && { sleptBeforeMs: s.sleptBeforeMs }) } });
        await add(s.steps, id);
      }
    };
    await add(opts.steps, root.id);
    return root.traceId;
  }
  const listed = async (bot?: string, name?: string) => (await getRecentTraces(50, 0, bot, name, true)).map((t) => t.traceId).sort();
  const counted = async (bot?: string) => {
    const s = await getTraceStats(bot);
    // The first page says the number for every bot.
    if (!bot) expect(await countFailedRuns()).toBe(s.errorCount);
    return [s.errorCount, s.sleptCount];
  };

  test("a tick with two failed watchers counts once, and says which failed", async () => {
    const id = await run({ steps: [{ name: "watcher:x", error: "invented" }, { name: "watcher:email", error: "invented" }, { name: "watcher:news" }] });
    await run({ steps: [{ name: "watcher:news" }] });
    expect(await counted()).toEqual([1, 0]);
    const [failed] = await getRecentTraces(50, 0, undefined, undefined, true);
    expect(failed).toMatchObject({ traceId: id, status: "ok", failure: { kind: "failed", own: false, steps: ["watcher:email", "watcher:x"] } });
  });

  test("the number and the list hold the same runs: 24 hours, per bot, own failures and steps at any depth", async () => {
    const a = [
      await run({ error: "invented", name: "work-map" }),
      await run({ steps: [{ name: "watcher:x", error: "invented" }] }),
      await run({ name: "chat", steps: [{ name: "claude", steps: [{ name: "tool", error: "invented" }] }] }),
      await run({ ago: 23.9 * HOUR, error: "invented" }),
    ].sort();
    const b = [await run({ botName: "other", error: "invented" })];
    await run({ ago: 24.1 * HOUR, error: "invented" });
    await run({ ago: 24.1 * HOUR, steps: [{ name: "watcher:x", error: "invented" }] });
    await run();
    expect(await listed()).toEqual([...a, ...b].sort());
    expect(await listed("testbot")).toEqual(a);
    expect([await counted(), await counted("testbot"), await counted("other")]).toEqual([[5, 0], [4, 0], [1, 0]]);
    expect(await listed("testbot", "work-map")).toHaveLength(1);
    expect((await getRecentTraces(50)).length).toBe(8);
  });

  test("a digest that found no network right after a wake reads slept, and is still counted", async () => {
    const steps = [{ name: "alert_digests", error: "Network request for 'sendMessage' failed!" }];
    const woke = await run({ attributes: { sleptBeforeMs: HOUR }, steps });
    const later = await run({ steps });
    const rows = await getRecentTraces(50, 0, undefined, undefined, true);
    expect(rows.find((t) => t.traceId === woke)!.failure).toEqual({ kind: "slept", own: false, steps: ["alert_digests"] });
    expect(rows.find((t) => t.traceId === later)!.failure).toEqual({ kind: "failed", own: false, steps: ["alert_digests"] });
    expect(await counted()).toEqual([2, 1]);
  });

  test("a sleep is read from the step and from the run itself", async () => {
    await run({ steps: [{ name: "watcher:email", error: TIMEOUT, sleptMs: HOUR }] });
    await run({ name: "work-map", error: "Claude timed out after 300000ms", attributes: { sleptMs: HOUR }, steps: [{ name: "claude", error: "Claude timed out after 300000ms", sleptMs: HOUR }] });
    const later = await run({ steps: [{ name: "alert_digests", error: "Network request for 'sendMessage' failed!", sleptBeforeMs: HOUR }] });
    const rows = await getRecentTraces(50);
    expect(rows.map((t) => t.failure?.kind)).toEqual(["slept", "slept", "slept"]);
    expect(rows.find((t) => t.name === "work-map")!.failure).toEqual({ kind: "slept", own: true, steps: [] });
    expect(rows.find((t) => t.traceId === later)!.failure).toEqual({ kind: "slept", own: false, steps: ["alert_digests"] });
    expect(await counted()).toEqual([3, 3]);
  });

  test("a step in a failed step is told from one beside it, and steps come in the order they started", async () => {
    const id = await run({ steps: [
      { name: "watcher:x", error: "invented", steps: [{ name: "claude", error: "invented" }] },
      { name: "alert_digests", error: "invented" },
    ] });
    await getDb()`UPDATE traces SET started_at = started_at + interval '1 second' WHERE trace_id = ${id} AND name = 'alert_digests'`;
    expect((await getRecentTraces(50))[0]!.failure).toEqual({ kind: "failed", own: false, steps: ["watcher:x", "alert_digests"] });
    await getDb()`UPDATE traces SET started_at = started_at - interval '2 second' WHERE trace_id = ${id} AND name = 'alert_digests'`;
    expect((await getRecentTraces(50))[0]!.failure!.steps).toEqual(["alert_digests", "watcher:x"]);
  });

  test("a run without a failure has none, and an empty table counts 0", async () => {
    expect(await counted()).toEqual([0, 0]);
    await run({ steps: [{ name: "watcher:x", sleptMs: HOUR }] });
    expect((await getRecentTraces(50))[0]!.failure).toBeNull();
    expect(await listed()).toEqual([]);
  });
});

describe("traceExists", () => {
  test("true once any span of the trace is stored", async () => {
    const span = makeRootSpan();
    expect(await traceExists(span.traceId)).toBe(false);
    await saveSpan(span as never);
    expect(await traceExists(span.traceId)).toBe(true);
  });

  test("false after the trace is swept, which is the case it exists for", async () => {
    const span = makeRootSpan();
    await saveSpan(span as never);
    // `cleanupOldTraces` sweeps on created_at, not started_at.
    await getDb()`UPDATE traces SET created_at = NOW() - INTERVAL '90 days' WHERE trace_id = ${span.traceId}`;
    await cleanupOldTraces(7);
    expect(await traceExists(span.traceId)).toBe(false);
  });

  test("false for an id nothing was ever written under", async () => {
    expect(await traceExists(crypto.randomUUID())).toBe(false);
  });
});
