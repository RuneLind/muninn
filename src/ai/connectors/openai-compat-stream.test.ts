import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { doStreamRequest } from "./openai-compat-stream.ts";
import type { BotConfig } from "../../bots/config.ts";

/** Tool-call accumulation in the stream parser, against a local endpoint that
 *  streams the chunks each case gives it. */
let server: ReturnType<typeof Bun.serve>;
let chunks: unknown[] = [];
let tail = "data: [DONE]\n\n";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch() {
      const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + tail;
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
});
afterAll(() => server.stop(true));

const call = (tc: Record<string, unknown>) => ({ choices: [{ delta: { tool_calls: [tc] } }] });
const SIG = { google: { thought_signature: "c2ln" } };

async function parse(...cs: unknown[]) {
  chunks = cs;
  const r = await doStreamRequest(`http://127.0.0.1:${server.port}/v1/chat/completions`, {}, {}, 10_000, "m", { name: "t" } as BotConfig);
  return r.toolCalls;
}

describe("doStreamRequest — extra_content on a tool call", () => {
  test("a signature that arrives alone in a later chunk is kept", async () => {
    expect(await parse(call({ index: 0, id: "a", function: { name: "f", arguments: "{}" } }), call({ index: 0, extra_content: SIG })))
      .toEqual([{ id: "a", name: "f", arguments: "{}", extraContent: SIG }]);
  });

  test("a signature in a later chunk with empty arguments is kept", async () => {
    expect(await parse(call({ index: 0, id: "a", function: { name: "f", arguments: "{}" } }), call({ index: 0, function: { arguments: "" }, extra_content: SIG })))
      .toEqual([{ id: "a", name: "f", arguments: "{}", extraContent: SIG }]);
  });

  test("a signature survives a later chunk that repeats the call's id", async () => {
    expect(await parse(call({ index: 0, id: "a", function: { name: "f", arguments: "{" }, extra_content: SIG }), call({ index: 0, id: "a", function: { arguments: "}" } })))
      .toEqual([{ id: "a", name: "f", arguments: "{}", extraContent: SIG }]);
  });

  test("null extra_content is treated as none", async () => {
    expect(await parse(call({ index: 0, id: "a", function: { name: "f", arguments: "{}" }, extra_content: null })))
      .toEqual([{ id: "a", name: "f", arguments: "{}" }]);
  });

  test("parallel calls keep their own extra_content", async () => {
    expect(await parse(
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: "a", function: { name: "f", arguments: "{}" }, extra_content: SIG },
        { index: 1, id: "b", function: { name: "g", arguments: "{}" } },
      ] } }] },
    )).toEqual([
      { id: "a", name: "f", arguments: "{}", extraContent: SIG },
      { id: "b", name: "g", arguments: "{}" },
    ]);
  });
});

test("a last event with no blank line after it is read, its text and its end mark", async () => {
  tail = `data: ${JSON.stringify({ choices: [{ delta: { content: "Oslo" }, finish_reason: "stop" }] })}`;
  chunks = [{ choices: [{ delta: { content: "Det er " }, finish_reason: null }] }];
  const r = await doStreamRequest(`http://127.0.0.1:${server.port}/v1/chat/completions`, {}, {}, 10_000, "m", { name: "t" } as BotConfig);
  expect(r.resultText).toBe("Det er Oslo");
});
