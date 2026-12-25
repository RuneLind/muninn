/**
 * A scripted OpenAI-compatible model service on a raw TCP socket, in process.
 * `Bun.serve` cannot drop a connection before the first byte or in the middle
 * of a chunked body, so this speaks just enough HTTP/1.1 to do both.
 *
 * Each request takes the next step of the script; the last step repeats.
 */
import type { Socket } from "bun";

export type UpstreamStep =
  /** A plain HTTP answer, for an error status. `keepAlive` leaves the
   *  connection open for the client's next request, as a real service does. */
  | { status: number; body?: string; headers?: Record<string, string>; keepAlive?: boolean }
  /** A 200 event stream. `end`: `done` sends `[DONE]` and ends the body, `clean`
   *  ends it without, `cut` closes the socket with the body unfinished, `done-cut`
   *  does so after `[DONE]`, `hang` leaves it open. `afterMs`: how long the
   *  service takes before its first byte. */
  | { chunks: unknown[]; end?: "done" | "clean" | "cut" | "done-cut" | "hang"; afterMs?: number }
  /** The connection is closed with no byte sent. */
  | { drop: true };

export interface UpstreamRequest {
  authorization: string | null;
  /** The body exactly as it came over the wire. */
  rawBody: string;
}

export interface FakeUpstream {
  /** For a bot's `baseUrl`. */
  baseUrl: string;
  /** Every request since the last `script()`, in order. */
  requests: UpstreamRequest[];
  script(...steps: UpstreamStep[]): void;
  stop(): void;
}

export const textChunk = (text: string) => ({ model: "served-model", choices: [{ delta: { content: text } }] });
export const toolCallChunk = (name: string, args = "{}", id = "c1") => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] } }],
});
export const finishChunk = (finish_reason: string | null) => ({ choices: [{ delta: {}, finish_reason }] });
/** A whole successful answer. */
export const answerStep = (text: string): UpstreamStep => ({
  chunks: [textChunk(text), { ...finishChunk("stop"), usage: { prompt_tokens: 7, completion_tokens: 3 } }],
});

interface Conn { buffer: Buffer }

export function startFakeUpstream(): FakeUpstream {
  let steps: UpstreamStep[] = [answerStep("ok")];
  const requests: UpstreamRequest[] = [];

  function reply(socket: Socket<Conn>): void {
    const step = steps[Math.min(requests.length, steps.length) - 1]!;
    if ("afterMs" in step && step.afterMs) setTimeout(() => send(socket, step), step.afterMs);
    else send(socket, step);
  }

  function send(socket: Socket<Conn>, step: UpstreamStep): void {
    if ("drop" in step) {
      socket.terminate();
      return;
    }
    if ("status" in step) {
      const body = step.body ?? "";
      const headers = { "Content-Type": "application/json", ...step.headers, "Content-Length": String(Buffer.byteLength(body)), Connection: step.keepAlive ? "keep-alive" : "close" };
      socket.write(`HTTP/1.1 ${step.status} X\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n${body}`);
      if (!step.keepAlive) socket.end();
      return;
    }
    const chunk = (s: string) => `${Buffer.byteLength(s).toString(16)}\r\n${s}\r\n`;
    const end = step.end ?? "done";
    const events = step.chunks.map((c) => chunk(`data: ${JSON.stringify(c)}\n\n`)).join("");
    socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${events}`);
    if (end.startsWith("done")) socket.write(chunk("data: [DONE]\n\n"));
    if (end === "done" || end === "clean") {
      socket.write("0\r\n\r\n");
      socket.end();
    } else if (end !== "hang") {
      // Bun's fetch fails without its headers when the body and the close land
      // together, so the close waits until the client has read the body.
      setTimeout(() => socket.end(), 15);
    }
  }

  const server = Bun.listen<Conn>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) { socket.data = { buffer: Buffer.alloc(0) }; },
      data(socket, data) {
        const conn = socket.data;
        conn.buffer = Buffer.concat([conn.buffer, data]);
        const headEnd = conn.buffer.indexOf("\r\n\r\n");
        if (headEnd === -1) return;
        const head = conn.buffer.subarray(0, headEnd).toString();
        const header = (name: string) => head.match(new RegExp(`^${name}: *(.*)$`, "im"))?.[1]?.trim() ?? null;
        const length = Number(header("content-length") ?? 0);
        if (conn.buffer.length < headEnd + 4 + length) return;
        requests.push({ authorization: header("authorization"), rawBody: conn.buffer.subarray(headEnd + 4, headEnd + 4 + length).toString() });
        conn.buffer = Buffer.alloc(0);
        reply(socket);
      },
    },
  });

  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    requests,
    script(...next) {
      steps = next;
      requests.length = 0;
    },
    stop: () => server.stop(true),
  };
}
