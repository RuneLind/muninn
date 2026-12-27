import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { doStreamRequest } from "./openai-compat-stream.ts";
import type { BotConfig } from "../../bots/config.ts";

/** Tool-call accumulation in the stream parser, against a local endpoint that
 *  streams the chunks each case gives it. */
let server: ReturnType<typeof Bun.serve>;
let chunks: unknown[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch() {
      const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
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

/** Where a stream may be split or broken: a raw socket, one write per piece. */
describe("a stream in pieces", () => {
  type Reply = { pieces: Uint8Array[]; end: "clean" | "cut" | "hang" };
  const replies: Reply[] = [];
  const closed = new Set<number>();
  let raw: Bun.TCPSocketListener<number>;
  beforeAll(() => {
    raw = Bun.listen<number>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        close: (socket) => void closed.add(socket.data),
        async data(socket, data) {
          const id = data.toString().match(/^POST \/(\d+) /)?.[1];
          if (!id) return; // the rest of a request
          socket.data = Number(id);
          const { pieces, end } = replies[socket.data]!;
          socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n");
          for (const piece of pieces.filter((p) => p.length)) {
            socket.write(Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from("\r\n")]));
            await Bun.sleep(4);
          }
          if (end === "clean") socket.write("0\r\n\r\n");
          // Bun's fetch loses the answer when the close lands together with it.
          if (end !== "hang") setTimeout(() => socket.end(), 20);
        },
      },
    });
  });
  afterAll(() => raw.stop(true));

  /** What the caller gets, and the text it was shown, in one line. */
  async function read(pieces: (string | Uint8Array)[], end: Reply["end"], timeoutMs = 10_000) {
    const id = replies.push({ pieces: pieces.map((p) => Buffer.from(p)), end }) - 1;
    let shown = "";
    const outcome = await doStreamRequest(`http://127.0.0.1:${raw.port}/${id}`, {}, {}, timeoutMs, "m", { name: "t" } as BotConfig, (e) => {
      if (e.type === "text_delta" && !e.reasoning) shown += e.text;
    }).then(
      (r) => `answer ${JSON.stringify(r.resultText)}${r.toolCalls.map((t) => ` ${t.name}(${t.arguments})`).join("")}, ${r.outputTokens} tokens`,
      (e: Error) => e.name,
    );
    return `${outcome}, shown ${JSON.stringify(shown)}`;
  }

  /** One case per byte, 20 at a time: 300 connections at once lose some. */
  async function atEveryByte(bytes: Buffer, one: (i: number) => Promise<string>): Promise<string[]> {
    const got: string[] = [];
    while (got.length < bytes.length) got.push(...(await Promise.all([...bytes.keys()].slice(got.length, got.length + 20).map(one))));
    return got;
  }

  const text = (content: string) => JSON.stringify({ choices: [{ delta: { content } }] });
  const finish = (reason: string) => JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] });
  const usage = JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } });
  const lf = (events: string[]) => events.map((e) => `data: ${e}\n\n`).join("");
  const crlf = (events: string[]) => events.map((e) => `data: ${e}\r\n\r\n`).join("");
  const noSpace = (events: string[]) => events.map((e) => `data:${e}\n\n`).join("");
  const answer = [text("Blå "), text("by"), finish("stop"), usage, "[DONE]"];

  test.each([
    ["LF", lf(answer)],
    ["CRLF", crlf(answer)],
    ["no space after data:", noSpace(answer)],
    ["no line break after the last event", lf([text("Blå "), usage, text("by")]).trimEnd()],
  ])("split in two at every byte, %s: the same answer", async (_, stream) => {
    const bytes = Buffer.from(stream);
    const got = await atEveryByte(bytes, (i) => read([bytes.subarray(0, i), bytes.subarray(i)], "clean"));
    expect(new Set(got)).toEqual(new Set(['answer "Blå by", 3 tokens, shown "Blå by"']));
  }, 20_000);

  /** The connection breaks after each byte in turn. The answer is whole from the
   *  last byte of `mark` on, and cut off from the first text on. */
  test.each<[string, string[], string, ((events: string[]) => string)?]>([
    ["finish_reason", answer, finish("stop")],
    ["finish_reason, CRLF", answer, finish("stop"), crlf],
    ["finish_reason, no space after data:", answer, finish("stop"), noSpace],
    ["finish_reason length", [text("Blå "), text("by"), finish("length")], finish("length")],
    ["[DONE] alone", [text("Blå "), text("by"), "[DONE]"], "[DONE]"],
  ])("broken after every byte, %s: whole from the end mark on", async (_, events, mark, format = lf) => {
    const stream = format(events);
    const bytes = Buffer.from(stream);
    const after = (part: string) => Buffer.byteLength(stream.slice(0, stream.indexOf(part) + part.length));
    const expected = [...bytes.keys()].map((i) => {
      const shown = i < after(text("Blå ")) ? "" : i < after(text("by")) ? "Blå " : "Blå by";
      if (i >= after(mark)) return `answer "Blå by", ${events.includes(usage) && i >= after(usage) ? 3 : 0} tokens, shown "Blå by"`;
      return `${shown ? "AnswerInterruptedError" : "ModelConnectionError"}, shown ${JSON.stringify(shown)}`;
    });
    expect(await atEveryByte(bytes, (i) => read([bytes.subarray(0, i)], "cut"))).toEqual(expected);
  }, 20_000);

  const lookup = JSON.stringify(call({ index: 0, id: "a", function: { name: "f", arguments: "{}" } }));
  test.each([
    ["more text", [text("Blå "), finish("stop"), text("by")], 'AnswerInterruptedError, shown "Blå by"'],
    ["a tool call", [text("Blå "), finish("stop"), lookup], 'AnswerInterruptedError, shown "Blå "'],
    ["more reasoning", [text("Blå "), finish("stop"), JSON.stringify({ choices: [{ delta: { reasoning: "hm" } }] })], 'AnswerInterruptedError, shown "Blå "'],
    ["more text and a new mark", [text("Blå "), finish("stop"), text("by"), finish("stop")], 'answer "Blå by", 0 tokens, shown "Blå by"'],
    ["usage", [text("Blå "), finish("stop"), usage], 'answer "Blå ", 3 tokens, shown "Blå "'],
    ["an empty delta", [text("Blå "), finish("stop"), text(""), JSON.stringify(call({ index: 0 })).replace('[{"index":0}]', "[]")], 'answer "Blå ", 0 tokens, shown "Blå "'],
    ["[DONE], then more text", [text("Blå "), "[DONE]", text("by")], 'answer "Blå ", 0 tokens, shown "Blå "'],
  ])("a finish_reason followed by %s, then a break", async (_, events, expected) => {
    expect(await read([lf(events)], "cut")).toBe(expected.replace('answer "Blå "', 'answer "Blå"'));
  });

  test.each([["LF", lf], ["CRLF", crlf], ["no space after data:", noSpace]])("text is shown as it arrives, %s", async (_, format) => {
    expect(await read([format([text("Blå ")])], "hang", 100)).toBe('AnswerInterruptedError, shown "Blå "');
  });

  test("nothing is read after [DONE], and the connection is closed", async () => {
    const started = performance.now();
    expect(await read([lf([text("Blå by"), "[DONE]"])], "hang", 3_000)).toBe('answer "Blå by", 0 tokens, shown "Blå by"');
    expect(performance.now() - started).toBeLessThan(1_500);
    for (let i = 0; i < 100 && !closed.has(replies.length - 1); i++) await Bun.sleep(10);
    expect(closed.has(replies.length - 1)).toBe(true);
  });
});
