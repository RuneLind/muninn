import { expect, test } from "bun:test";
import { watchSleep } from "./slept.ts";

/** Two clocks a test moves by hand: the wall clock, and the one that stops while the machine sleeps. */
function clocks() {
  const at = { wall: 1_000_000, awake: 500 };
  return {
    run: (ms: number) => { at.wall += ms; at.awake += ms; },
    sleep: (ms: number) => { at.wall += ms; },
    read: { wallMs: () => at.wall, awakeMs: () => at.awake },
  };
}

test("the time the wall clock ran on alone is the sleep", () => {
  const c = clocks();
  const slept = watchSleep(c.read);
  c.run(3_000);
  c.sleep(3_600_000);
  c.run(200);
  expect(slept()).toBe(3_600_000);
});

test("two sleeps add up", () => {
  const c = clocks();
  const slept = watchSleep(c.read);
  c.sleep(4_000);
  c.run(1_000);
  c.sleep(4_000);
  expect(slept()).toBe(8_000);
});

test("a long run without a sleep gives nothing", () => {
  const c = clocks();
  const slept = watchSleep(c.read);
  c.run(900_000);
  expect(slept()).toBeUndefined();
});

test("a clock set 2 s forward, or an hour back, is not a sleep", () => {
  for (const ms of [2_000, 5_000, -3_600_000]) {
    const c = clocks();
    const slept = watchSleep(c.read);
    c.sleep(ms);
    expect(slept()).toBeUndefined();
  }
});

test("the real clocks see no sleep in a run without one", async () => {
  const slept = watchSleep();
  await Bun.sleep(5);
  expect(slept()).toBeUndefined();
});
