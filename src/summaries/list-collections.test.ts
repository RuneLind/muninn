import { afterEach, beforeEach, expect, test } from "bun:test";
import { listCollections } from "./list-collections.ts";

let hangs = new Set<string>();
let asked: string[] = [];
let huginn: ReturnType<typeof Bun.serve>;
const list = (names: string[], signal?: AbortSignal) => listCollections(`http://127.0.0.1:${huginn.port}`, names, { signal });
const realSetTimeout = globalThis.setTimeout;

beforeEach(() => {
  hangs = new Set();
  asked = [];
  huginn = Bun.serve({
    port: 0,
    fetch(req) {
      const name = new URL(req.url).pathname.split("/")[3]!;
      asked.push(name);
      if (hangs.has(name)) return new Promise<Response>(() => {});
      return name === "broken" ? new Response("no", { status: 500 }) : Response.json({ documents: [{ id: `${name}.md` }] });
    },
  });
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  void huginn.stop(true); // waits for an answer that never comes
});

test("a collection that fails is empty and says why, and the next ones are listed: slow is not away", async () => {
  // The ten seconds of a listing, a hundred times as fast.
  globalThis.setTimeout = ((run: () => void, ms: number) => realSetTimeout(run, ms / 100)) as typeof setTimeout;
  hangs.add("slow");
  const { byCollection, errors } = await list(["slow", "broken", "good"]);
  expect(byCollection).toEqual({ slow: [], broken: [], good: [{ id: "good.md" }] });
  expect(errors).toEqual([
    { source: "slow", collection: "slow", error: "Knowledge API too slow: no answer within 10 s" },
    { source: "broken", collection: "broken", error: "API returned 500" },
  ]);
  huginn.stop(true);
  expect((await list(["good"])).errors).toEqual([{ source: "good", collection: "good", error: "Knowledge API unreachable" }]);
});

test("a stop rejects, also after some collections were listed: no part of the list is handed back", async () => {
  hangs.add("slow");
  const stop = new AbortController();
  const listing = list(["good", "slow", "never"], stop.signal).then(() => "a part", (err) => err.name);
  while (asked.length < 2) await Bun.sleep(5);
  stop.abort();
  expect(await listing).toBe("AbortError");
  expect(asked).toEqual(["good", "slow"]);
});
