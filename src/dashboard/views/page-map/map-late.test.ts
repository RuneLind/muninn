import { expect, test } from "bun:test";
import { harbourAnswer } from "./map-fixture.ts";
import { AGAIN_MS } from "./map-ask.ts";
import { askForCards, type Late } from "./map-late.ts";
import { mapModel } from "./map-model.ts";

const [one, two] = mapModel(await harbourAnswer()).pages as [never, never], CARD = { path: "a", first: "It lies still." };
const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Each question waits until the test answers it. */
function cards(limitMs?: number) {
  const asked: { answer(r: Response): void; lose(): void; stop: AbortSignal }[] = [], told: Late[] = [];
  const late = askForCards((_, stop) => new Promise((answer, lose) => asked.push({ answer, lose: () => lose(new TypeError("Failed to fetch")), stop })), (what) => void told.push(what), limitMs);
  return { late, asked, told };
}

test("a page is asked for once, and known at once the next time", async () => {
  const { late, asked, told } = cards();
  late.open(one);
  late.open(one);
  asked[0]!.answer(Response.json(CARD));
  await rest();
  late.open(null);
  late.open(one);
  expect([asked.length, told]).toEqual([1, [CARD, CARD]]);
});
test("a card that is closed stops its question, and nothing is said of it", async () => {
  const { late, asked, told } = cards();
  late.open(one);
  late.open(two);
  expect(asked.map((a) => a.stop.aborted)).toEqual([true, false]);
  asked[0]!.answer(Response.json(CARD));
  asked[1]!.lose();
  await rest();
  expect(told).toEqual(["failed"]);
});
test("a card that is closed while the wiki is read is not asked for again", async () => {
  const { late, asked, told } = cards();
  late.open(one);
  asked[0]!.answer(Response.json({ error: "The wiki is still being read.", loading: true }, { status: 503 }));
  await rest(50);
  late.open(null);
  await rest(AGAIN_MS + 200);
  expect([asked.length, told]).toEqual([1, []]);
});
test("a question that is lost because the page is left is no failure, an answer that comes all the same is told, and a question after that is lost as any other", async () => {
  const { late, asked, told } = cards();
  late.open(one);
  late.leave();
  asked[0]!.lose();
  await rest();
  expect(told).toEqual([]);
  // The browser kept the page.
  late.open(null);
  late.open(one);
  asked[1]!.lose();
  await rest();
  expect([asked.length, told]).toEqual([2, ["failed"]]);
  late.open(two);
  late.leave();
  asked[2]!.answer(Response.json(CARD));
  await rest();
  expect(told.at(-1)).toEqual(CARD);
});
test("no answer in time, a lost line, a refusal and an answer that is no card are all said, and it is asked again on a press", async () => {
  for (const what of ["never", "lost", "refused", "odd", "nothing"]) {
    const { late, asked, told } = cards(20), reply = (i: number) => {
      const a = asked[i]!;
      if (what === "lost") a.lose();
      else if (what !== "never") a.answer(what === "refused" ? new Response("", { status: 500 }) : Response.json(what === "odd" ? { first: 3 } : null));
    };
    late.open(one);
    reply(0);
    await rest(60);
    expect([what, told]).toEqual([what, ["failed"]]);
    expect(asked[0]!.stop.aborted).toBe(true);
    late.again();
    late.again();
    expect([asked.length, told.at(-1)]).toEqual([2, "again"]);
    asked[1]!.answer(Response.json(CARD));
    await rest();
    expect(told.at(-1)).toEqual(CARD);
  }
});
