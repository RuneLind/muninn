import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { EMBED_BATCH, EMBED_DIMENSIONS, EMBED_MODEL, EmbedRouteMissing, huginnEmbedder, WrongEmbedModel } from "./embed-client.ts";

const unit = (at: number) => {
  const v = new Float32Array(EMBED_DIMENSIONS);
  v[at] = 1;
  return v;
};
const base64 = (v: Float32Array) => Buffer.from(v.buffer).toString("base64");

let calls: string[][] = [];
let running = 0;
let answer: (texts: string[]) => unknown;
const good = (texts: string[]) => ({
  model: EMBED_MODEL,
  dimensions: EMBED_DIMENSIONS,
  encoding: "f32le-base64",
  vectors: texts.map((t) => base64(unit(Number(t)))),
});
const huginn = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (++running > 1) return new Response("two at once", { status: 500 });
    const { texts } = (await req.json()) as { texts: string[] };
    calls.push(texts);
    await Bun.sleep(1);
    running--;
    const a = answer(texts);
    return a instanceof Response ? a : Response.json(a);
  },
});
afterAll(() => huginn.stop(true));
beforeEach(() => {
  calls = [];
  running = 0;
  answer = good;
});
const embed = huginnEmbedder(`http://127.0.0.1:${huginn.port}`);

describe("huginnEmbedder", () => {
  test("gives each text its own vector, over batches sent one at a time", async () => {
    const texts = Array.from({ length: EMBED_BATCH + 3 }, (_, i) => String(i));
    const vectors = await embed(texts);
    expect(calls.map((c) => c.length)).toEqual([EMBED_BATCH, 3]);
    expect(vectors.map((v) => v.indexOf(1))).toEqual(texts.map(Number));
  });

  test("no texts, no call", async () => {
    expect(await embed([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  const nan = unit(0);
  nan[5] = NaN;
  for (const [name, change] of [
    ["another model", { model: "other" }],
    ["another number of dimensions", { dimensions: 384 }],
    ["another encoding", { encoding: "json" }],
    ["one vector too few", { vectors: [base64(unit(0))] }],
    ["one vector too many", { vectors: [0, 1, 2].map((i) => base64(unit(i))) }],
    ["no vectors", { vectors: undefined }],
    ["a vector that is too short", { vectors: [base64(unit(0)), base64(unit(1).slice(0, 700))] }],
    ["a vector that is null", { vectors: [base64(unit(0)), null] }],
    ["a vector with NaN in it", { vectors: [base64(unit(0)), base64(nan)] }],
    ["a vector of zeros", { vectors: [base64(unit(0)), base64(new Float32Array(EMBED_DIMENSIONS))] }],
  ] as const) {
    test(`throws on ${name}`, async () => {
      answer = (texts) => ({ ...good(texts), ...change });
      await expect(embed(["0", "1"])).rejects.toThrow();
    });
  }

  test("a 404 is an older huginn, another model has its own error, another error is an error", async () => {
    answer = () => new Response("{}", { status: 404 });
    await expect(embed(["0"])).rejects.toBeInstanceOf(EmbedRouteMissing);
    answer = () => new Response("{}", { status: 503 });
    const err = await embed(["0"]).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(EmbedRouteMissing);
    answer = () => Response.json({ model: "other" });
    await expect(embed(["0"])).rejects.toBeInstanceOf(WrongEmbedModel);
  });
});
