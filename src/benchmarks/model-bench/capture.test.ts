import { describe, expect, test } from "bun:test";
import type { CopilotClient } from "@github/copilot-sdk";
import { SpanCapture, instrumentCopilotClient } from "./capture.ts";

describe("SpanCapture", () => {
  test("keeps the connector call's tool spans and splits setup from model time", () => {
    const c = new SpanCapture();
    c.onStart("prompt_build", 0);
    c.onStart("claude", 100);
    c.onChildSpan("claude", 12, { toolName: "wiki-sok-fagwiki_les", input: '{"relPath":"a.md"}', output: "…" });
    c.onChildSpan("claude", 3, { notATool: true });
    c.onChildSpan("claude:claim-1", 3, { toolName: "other" });
    c.sessionReady = 1_600;
    c.onEnd("claude", 10_100);
    expect(c.toolCalls).toEqual([{ name: "wiki-sok-fagwiki_les", input: '{"relPath":"a.md"}', output: "…", durationMs: 12 }]);
    expect(c.timings()).toEqual({ totalMs: 10_000, setupMs: 1_500, modelMs: 8_500 });
  });

  test("with no session (openai-compat) all of it is model time", () => {
    const c = new SpanCapture();
    c.onStart("claude", 0);
    c.onEnd("claude", 4_000);
    expect(c.timings()).toEqual({ totalMs: 4_000, setupMs: 0, modelMs: 4_000 });
  });

  test("a session marked before this call started is not this call's", () => {
    const c = new SpanCapture();
    c.sessionReady = 5;
    c.onStart("claude", 100);
    c.onEnd("claude", 200);
    expect(c.timings().setupMs).toBe(0);
  });
});

describe("instrumentCopilotClient", () => {
  test("marks ready when the session sends, once, and passes the call through", async () => {
    const calls: string[] = [];
    const session = {
      sendAndWait: async (opts: { prompt: string }) => {
        calls.push(`send:${opts.prompt}`);
        return undefined;
      },
    };
    const client = {
      createSession: async () => {
        calls.push("create");
        return session;
      },
    } as unknown as CopilotClient;
    instrumentCopilotClient(client, () => calls.push("ready"));
    instrumentCopilotClient(client, () => calls.push("ready-again"));
    const s = await client.createSession({} as never);
    expect(calls).toEqual(["create"]);
    await s.sendAndWait({ prompt: "hei" });
    expect(calls).toEqual(["create", "ready", "send:hei"]);
  });
});
