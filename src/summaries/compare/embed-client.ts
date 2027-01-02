/** huginn's `POST /api/embed`: texts to vectors, from the model it searches with. */
import { fetchKnowledgeApi, KnowledgeApiError } from "../../ai/knowledge-api-client.ts";

export const EMBED_MODEL = "intfloat/multilingual-e5-base";
export const EMBED_DIMENSIONS = 768;
/** The route's own limit for one call. */
export const EMBED_BATCH = 256;
const EMBED_TIMEOUT_MS = 60_000;

/** This huginn has no embed route: nothing is wrong, it is older. */
export class EmbedRouteMissing extends Error {}
export class WrongEmbedModel extends Error {}

export type Embed = (texts: string[], signal?: AbortSignal) => Promise<Float32Array[]>;

/** One vector of length 1 for each text, in order. Throws unless the whole answer is right. */
export function huginnEmbedder(baseUrl: string): Embed {
  return async (texts, signal) => {
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      signal?.throwIfAborted();
      out.push(...(await embedBatch(baseUrl, texts.slice(i, i + EMBED_BATCH), signal)));
    }
    return out;
  };
}

async function embedBatch(baseUrl: string, texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
  let answer: { model?: unknown; dimensions?: unknown; encoding?: unknown; vectors?: unknown } | null;
  try {
    answer = await fetchKnowledgeApi(baseUrl, "/api/embed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts }),
      timeoutMs: EMBED_TIMEOUT_MS,
      signal,
    });
  } catch (err) {
    if (err instanceof KnowledgeApiError && err.upstreamStatus === 404) throw new EmbedRouteMissing("huginn has no /api/embed");
    throw err;
  }
  if (answer?.model !== EMBED_MODEL) throw new WrongEmbedModel(`huginn embeds with ${String(answer?.model).slice(0, 80)}, not ${EMBED_MODEL}`);
  if (answer.dimensions !== EMBED_DIMENSIONS || answer.encoding !== "f32le-base64") throw new Error("huginn's vectors are of another shape");
  if (!Array.isArray(answer.vectors) || answer.vectors.length !== texts.length) throw new Error(`huginn gave another number of vectors than the ${texts.length} asked for`);
  return answer.vectors.map(decodeVector);
}

function decodeVector(base64: unknown): Float32Array {
  const bytes = Buffer.from(typeof base64 === "string" ? base64 : "", "base64");
  if (bytes.length !== EMBED_DIMENSIONS * 4) throw new Error(`a vector has ${bytes.length} bytes, not ${EMBED_DIMENSIONS * 4}`);
  const vector = Float32Array.from({ length: EMBED_DIMENSIONS }, (_, i) => bytes.readFloatLE(i * 4));
  const length = Math.hypot(...vector);
  if (!(Math.abs(length - 1) < 0.01)) throw new Error("a vector is not of length 1");
  return vector;
}
