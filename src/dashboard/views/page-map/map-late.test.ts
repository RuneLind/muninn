import { expect, test } from "bun:test";
import { harbourAnswer } from "./map-fixture.ts";
import { AGAIN_MS } from "./map-ask.ts";
import { askForCards, type Late } from "./map-late.ts";
import { mapModel } from "./map-model.ts";

const [one, two] = mapModel(await harbourAnswer()).pages as [never, never], CARD = { path: "a", first: "It lies still." };
const rest = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Each question waits until the test answers it. */
function cards(limitMs?: number, tellMs = 80) {
  const asked: { answer(r: Response): void; lose(): void; stop: AbortSignal }[] = [], told: Late[] = [];
  const late = askForCards((_, stop) => new Promise((answer, lose) => asked.push({ answer, lose: () => lose(new TypeError("Failed to fetch")), stop })), (what) => void told.push(what), limitMs, tellMs);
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
  await rest(150);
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
const ENDS = {
  lost: (a) => a.lose(),
  refused: (a) => a.answer(new Response("", { status: 500 })),
  "no card": (a) => a.answer(Response.json({ first: 3 })),
  nothing: (a) => a.answer(Response.json(null)),
  "no answer in time": () => {},
} satisfies Record<string, (a: ReturnType<typeof cards>["asked"][number]) => void>;
test("a failure is told a moment later, whatever it came from, and «Try again» fails in the same way each time and then brings the text", async () => {
  await Promise.all(Object.entries(ENDS).map(async ([how, end]) => {
    const { late, asked, told } = cards(20, 300);
    late.open(one);
    for (const time of [0, 1, 2]) {
      end(asked[time]!);
      await rest(100);
      const before: Late[] = time ? ["again"] : [];
      // It counts as under way until it is told, so a press then asks nothing.
      late.again();
      expect([how, time, asked.length, told.splice(0), asked[time]!.stop.aborted]).toEqual([how, time, time + 1, before, true]);
      await rest(500);
      expect([how, time, told.splice(0)]).toEqual([how, time, ["failed"]]);
      late.again();
      late.again();
      expect([how, time, asked.length]).toEqual([how, time, time + 2]);
    }
    asked[3]!.answer(Response.json(CARD));
    await rest(10);
    expect([how, told]).toEqual([how, ["again", CARD]]);
  }));
});
test("closing the card or opening another ends the wait: that failure is never told, and the same page is asked for anew", async () => {
  for (const then of ["closed", "another", "opened again"] as const) {
    const { late, asked, told } = cards();
    late.open(one);
    asked[0]!.lose();
    await rest(10);
    late.open(then === "another" ? two : null);
    if (then === "opened again") late.open(one);
    await rest(150);
    expect([then, asked.length, told]).toEqual([then, then === "closed" ? 1 : 2, []]);
    if (then === "closed") continue;
    asked[1]!.answer(Response.json(CARD));
    await rest();
    expect([then, told]).toEqual([then, [CARD]]);
  }
});
