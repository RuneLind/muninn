/**
 * A local proxy in front of the Vertex openapi endpoint for the benchmark's
 * openai-compat arms. The arm's `baseUrl` points here; with a non-Vertex
 * `baseUrl` muninn sends no credential of its own, so the proxy adds the ADC
 * token, forwards each request body unchanged, streams the answer back, and
 * logs per request what muninn does not record: `usage` (thinking included),
 * `finish_reason` and the model the endpoint reports. Every record carries the
 * tag of the run in flight, so the runner can sum it per run.
 */

import { getLog } from "../../logging.ts";

const log = getLog("benchmarks", "vertex-proxy");

export interface ProxyRecord {
  tag: string;
  status: number;
  ms: number;
  models: string[];
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  finishReasons: string[];
  error?: string;
}

export interface VertexProxy {
  url: string;
  setTag(tag: string): void;
  /** The records of one tag, once every response under it has been read to the end. */
  recordsFor(tag: string): Promise<ProxyRecord[]>;
  stop(): Promise<void>;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

/** Fold one SSE `data:` payload into the record. */
export function foldChunk(rec: ProxyRecord, payload: string): void {
  if (payload === "[DONE]") return;
  let chunk: { model?: string; usage?: Usage; choices?: Array<{ finish_reason?: string | null }>; error?: unknown };
  try {
    chunk = JSON.parse(payload);
  } catch {
    return;
  }
  // An error after the 200 headers: muninn's stream parser ignores it and keeps the partial answer.
  if (chunk.error !== undefined) rec.error = JSON.stringify(chunk.error).slice(0, 500);
  if (chunk.model && !rec.models.includes(chunk.model)) rec.models.push(chunk.model);
  for (const c of chunk.choices ?? []) {
    if (c.finish_reason) rec.finishReasons.push(c.finish_reason);
  }
  if (chunk.usage) {
    rec.promptTokens = chunk.usage.prompt_tokens ?? rec.promptTokens;
    rec.completionTokens = chunk.usage.completion_tokens ?? rec.completionTokens;
    rec.totalTokens = chunk.usage.total_tokens ?? rec.totalTokens;
    rec.reasoningTokens = chunk.usage.completion_tokens_details?.reasoning_tokens ?? rec.reasoningTokens;
  }
}

/**
 * Output tokens as billed: everything the request produced, thinking included.
 * `total − prompt` holds whether or not the endpoint counts thinking inside
 * `completion_tokens`; without a total, completion plus reasoning.
 */
export function billedOutputTokens(rec: ProxyRecord): number {
  if (rec.totalTokens !== null && rec.promptTokens !== null) return rec.totalTokens - rec.promptTokens;
  return (rec.completionTokens ?? 0) + (rec.reasoningTokens ?? 0);
}

/** A request stopped by its token cap (`max_tokens`, which muninn sets from `thinkingMaxTokens`). */
export function wasCutOff(rec: ProxyRecord): boolean {
  return rec.finishReasons.some((r) => r === "length" || r.toUpperCase() === "MAX_TOKENS");
}

/**
 * The answer passed through to muninn chunk by chunk, each `data:` line folded
 * into `rec` on the way. Pull-based, not `tee()`: when muninn cancels (its
 * timeout), the upstream read is cancelled with it and the record settles; a
 * tee'd log branch kept reading a stalled upstream, and Bun's tee threw on the
 * cancel.
 */
function passThrough(body: ReadableStream<Uint8Array>, rec: ProxyRecord, settle: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const fold = (text: string, end: boolean) => {
    buf += text;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) foldChunk(rec, line.slice(5).trim());
    }
    if (end && buf.trim().startsWith("data:")) foldChunk(rec, buf.trim().slice(5).trim());
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          fold(decoder.decode(), true);
          controller.close();
          settle();
          return;
        }
        fold(decoder.decode(value, { stream: true }), false);
        controller.enqueue(value);
      } catch (e) {
        rec.error ??= e instanceof Error ? e.message : String(e);
        settle();
        controller.error(e);
      }
    },
    cancel(reason) {
      rec.error ??= "muninn closed the stream before it ended";
      reader.cancel(reason).catch(() => {});
      settle();
    },
  });
}

export function startVertexProxy(opts: {
  /** The Vertex openapi base, ending in `/endpoints/openapi`. Checked by the caller. */
  upstreamBase: string;
  getToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): VertexProxy {
  const doFetch = opts.fetchImpl ?? fetch;
  const upstream = opts.upstreamBase.replace(/\/+$/, "");
  let tag = "untagged";
  const records: ProxyRecord[] = [];
  const pending = new Map<string, Promise<void>[]>();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method !== "POST" || path !== "/chat/completions") return new Response("not found", { status: 404 });
      const rec: ProxyRecord = {
        tag, status: 0, ms: 0, models: [], promptTokens: null, completionTokens: null,
        reasoningTokens: null, totalTokens: null, finishReasons: [],
      };
      records.push(rec);
      const started = performance.now();
      let done!: () => void;
      const finished = new Promise<void>((r) => (done = r));
      pending.set(rec.tag, [...(pending.get(rec.tag) ?? []), finished]);
      try {
        const res = await doFetch(`${upstream}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await opts.getToken()}` },
          body: await req.text(),
          // When muninn gives up on a request (its timeout), the upstream read ends too;
          // otherwise a stalled stream holds `recordsFor` and the round forever.
          signal: req.signal,
        });
        rec.status = res.status;
        if (!res.ok || !res.body) {
          const text = await res.text();
          rec.error = text.slice(0, 500);
          rec.ms = performance.now() - started;
          done();
          return new Response(text, { status: res.status, headers: { "Content-Type": res.headers.get("Content-Type") ?? "text/plain" } });
        }
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          rec.ms = performance.now() - started;
          done();
        };
        return new Response(passThrough(res.body, rec, settle), { status: res.status, headers: { "Content-Type": res.headers.get("Content-Type") ?? "text/event-stream" } });
      } catch (e) {
        rec.error = e instanceof Error ? e.message : String(e);
        rec.ms = performance.now() - started;
        done();
        log.warn("Vertex proxy request failed: {error}", { botName: "benchmarks", error: rec.error });
        return new Response(rec.error, { status: 502 });
      }
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    setTag(t) {
      tag = t;
    },
    async recordsFor(t) {
      await Promise.all(pending.get(t) ?? []);
      return records.filter((r) => r.tag === t);
    },
    async stop() {
      await server.stop(true);
    },
  };
}
