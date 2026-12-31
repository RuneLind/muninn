import { expect, test } from "bun:test";
import { askWhileReading, NOT_COME } from "./map-ask.ts";

const reading = () => Response.json({ error: "The wiki is being read.", loading: true }, { status: 503 });
/** What the page gets when the server gives these answers one after the other, the last of them for ever. */
async function ask(...answers: (() => Response)[]) {
  let asked = 1, told = 0;
  const waits: number[] = [];
  const got = await askWhileReading<{ pages: number }>(Promise.resolve(answers[0]!()), async () => answers[Math.min(asked++, answers.length - 1)]!(), () => told++, async (ms) => void waits.push(ms)).catch((e: Error) => e.message);
  return { got, asked, told, waited: waits.reduce((a, b) => a + b, 0) };
}

test("while the wiki is read it is asked again every two seconds, until the map comes", async () => {
  expect(await ask(reading, reading, () => Response.json({ pages: 3 }))).toEqual({ got: { pages: 3 }, asked: 3, told: 2, waited: 4_000 });
});
test("after a minute it gives up with what the server said", async () => {
  expect(await ask(reading)).toEqual({ got: "The wiki is being read.", asked: 31, told: 30, waited: 60_000 });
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
  const words = (first: Promise<Response>, again: () => Promise<Response>) => askWhileReading(first, again, () => {}, wait).catch((e: Error) => e.message);
  expect(await words(Promise.reject(new TypeError("Load failed")), async () => lost())).toBe(NOT_COME);
  expect(await words(Promise.resolve(reading()), async () => lost())).toBe(NOT_COME);
  expect(await words(Promise.resolve(new Response("{half")), async () => lost())).toBe(NOT_COME);
});
