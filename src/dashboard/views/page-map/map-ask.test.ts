import { expect, test } from "bun:test";
import { askWhileReading, NO_ANSWER_MS, NOT_COME } from "./map-ask.ts";

const reading = () => Response.json({ error: "The wiki is being read.", loading: true }, { status: 503 });
/** What the page gets when the server gives these answers one after the other, the last of them for ever, each after `takes` ms. */
const ask = (...answers: (() => Response)[]) => slow(0, ...answers);
async function slow(takes: number, ...answers: (() => Response)[]) {
  let asked = 1, told = 0;
  const waits: number[] = [];
  let clock = 0;
  const got = await askWhileReading<{ pages: number }>(Promise.resolve(answers[0]!()), async () => (clock += takes, answers[Math.min(asked++, answers.length - 1)]!()), { reading: () => told++, wait: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock }).catch((e: Error) => e.message);
  return { got, asked, told, waited: waits.reduce((a, b) => a + b, 0) };
}

test("while the wiki is read it is asked again every two seconds, until the map comes", async () => {
  expect(await ask(reading, reading, () => Response.json({ pages: 3 }))).toEqual({ got: { pages: 3 }, asked: 3, told: 2, waited: 4_000 });
});
test("after a minute it gives up with what the server said", async () => {
  expect(await ask(reading)).toEqual({ got: "The wiki is being read.", asked: 31, told: 30, waited: 60_000 });
  // The server says it only after twenty seconds, and those are part of the minute.
  expect(await slow(20_000, reading)).toMatchObject({ asked: 4, told: 3 });
});
test("any other refusal is not asked again", async () => {
  const no = (status: number, body: object) => () => Response.json(body, { status });
  expect(await ask(no(503, { error: "It cannot be read." }))).toEqual({ got: "It cannot be read.", asked: 1, told: 0, waited: 0 });
  expect(await ask(no(404, { error: "Gone.", loading: true }))).toMatchObject({ got: "Gone.", asked: 1 });
  expect(await ask(() => new Response("<html>", { status: 500 }))).toMatchObject({ got: NOT_COME, asked: 1 });
  // Another fault while it waits ends the waiting.
  expect(await ask(reading, no(500, { error: "Broken." }))).toMatchObject({ got: "Broken.", asked: 2 });
});
test("a lost line and an answer that is no map are said in the page's own words", async () => {
  const lost = (): Response => { throw new TypeError("Failed to fetch"); }, wait = async () => {};
  const words = (first: Promise<Response>, again: () => Promise<Response>) => askWhileReading(first, again, { wait }).catch((e: Error) => e.message);
  expect(await words(Promise.reject(new TypeError("Load failed")), async () => lost())).toBe(NOT_COME);
  expect(await words(Promise.resolve(reading()), async () => lost())).toBe(NOT_COME);
  expect(await words(Promise.resolve(new Response("{half")), async () => lost())).toBe(NOT_COME);
});
test("one question has an end when its answer, or the end of that, never comes", async () => {
  const never = new Promise<never>(() => {}), half = { ok: true, json: () => never } as unknown as Response;
  for (const first of [never, Promise.resolve(half), Promise.resolve({ ...half, ok: false })]) expect(await askWhileReading(first, () => never, { noAnswerMs: 20 }).catch((e: Error) => e.message)).toBe(NOT_COME);
  expect(NO_ANSWER_MS).toBeGreaterThan(20_000);
});
test("it asks no more when one has gone", async () => {
  const gone = new AbortController();
  let asked = 1;
  const got = await askWhileReading(Promise.resolve(reading()), async () => (asked++, reading()), { stop: gone.signal, wait: async () => asked === 3 && gone.abort() }).catch((e: Error) => e.message);
  expect([got, asked]).toEqual([NOT_COME, 3]);
});
