import { expect, test } from "bun:test";
import { scrollMemory } from "./map-scroll.ts";

/** A card of this length in a window of 100, as a browser scrolls it. */
function card(long = 150, whole = false) {
  let top = 0;
  const e = { name: "card", whole, long, get scrollTop() { return top; }, set scrollTop(to) { top = Math.max(0, Math.min(to, this.long - 100)); } };
  return { e, memory: scrollMemory(() => [e]), /** What it holds grows or goes. */ now(long: number, whole: boolean) { [e.long, e.whole] = [long, whole]; e.scrollTop = top; } };
}

test("a card that is too short is as far down as it can be, and as far as it was when it is whole", () => {
  const { e, memory, now } = card();
  memory.set({ card: 263 });
  expect([e.scrollTop, memory.read()]).toEqual([50, { card: 263 }]);
  memory.read();
  now(250, false);
  memory.settle();
  expect([e.scrollTop, memory.read()]).toEqual([150, { card: 263 }]);
  now(500, true);
  memory.settle();
  expect([e.scrollTop, memory.read()]).toEqual([263, { card: 263 }]);
});
test("whole and still too short, where it stands is the truth", () => {
  const { e, memory, now } = card();
  memory.set({ card: 263 });
  now(200, true);
  memory.settle();
  expect([e.scrollTop, memory.read()]).toEqual([100, { card: 100 }]);
});
test("the hand wins over what was asked for, and so does a press in the card", () => {
  for (const how of ["hand", "press"]) {
    const { e, memory, now } = card();
    memory.set({ card: 263 });
    if (how === "hand") e.scrollTop = 20;
    else memory.stay("card");
    const at = how === "hand" ? 20 : 50;
    expect(memory.read()).toEqual({ card: at });
    now(500, true);
    memory.settle();
    expect([how, e.scrollTop, memory.read()]).toEqual([how, at, { card: at }]);
    // The browser keeps in place what one sees when something grows above it.
    e.scrollTop += 30;
    memory.settle();
    expect([how, e.scrollTop]).toEqual([how, at + 30]);
  }
});
test("what is hidden keeps its place, and what is forgotten starts at its top", () => {
  const { e } = card(500, true);
  let seen = [e];
  const memory = scrollMemory(() => seen);
  e.scrollTop = 80;
  memory.read();
  seen = [];
  e.scrollTop = 0;
  expect(memory.read()).toEqual({ card: 80 });
  seen = [e];
  memory.give([]);
  expect(e.scrollTop).toBe(0);
  memory.give(["card"]);
  expect(e.scrollTop).toBe(80);
  memory.forget("card");
  memory.give(["card"]);
  expect([e.scrollTop, memory.read()]).toEqual([0, { card: 0 }]);
});
