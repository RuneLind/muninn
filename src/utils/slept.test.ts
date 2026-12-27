import { expect, test } from "bun:test";
import { AWAKE_BEFORE_RUN_MS, awakeWaitMs, watchAwake, watchBudget, watchSleep } from "./slept.ts";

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

test("awake for: from the start, and from the first look after each sleep", () => {
  const c = clocks();
  const awakeFor = watchAwake(c.read);
  c.run(60_000);
  expect(awakeFor()).toBe(60_000);
  c.sleep(900_000);
  c.run(20_000);
  expect(awakeFor()).toBe(0);
  c.run(119_000);
  expect(awakeFor()).toBe(119_000);
});

test("a sleep between two looks ten minutes apart is seen, never answered as ten minutes awake", () => {
  const c = clocks();
  const awakeFor = watchAwake(c.read);
  c.run(300_000);
  c.sleep(290_000);
  c.run(10_000);
  expect(awakeFor()).toBe(0);
});

test("a clock set back, or 5 s ahead, does not restart the count; a sleep after it still does", () => {
  const c = clocks();
  const awakeFor = watchAwake(c.read);
  c.run(200_000);
  c.sleep(-3_600_000);
  expect(awakeFor()).toBe(200_000);
  c.sleep(5_000);
  expect(awakeFor()).toBe(200_000);
  c.sleep(60_000);
  expect(awakeFor()).toBe(0);
});

test("the wait before a run: the rest of two minutes, 0 within a second of it", () => {
  expect(awakeWaitMs(0)).toBe(AWAKE_BEFORE_RUN_MS);
  expect(awakeWaitMs(118_000)).toBe(2_000);
  expect(awakeWaitMs(119_000)).toBe(0);
  expect(awakeWaitMs(500_000)).toBe(0);
});

test("a timeout is slept only when the machine was awake for less than half the budget", () => {
  const c = clocks();
  const slept = watchBudget(300_000, c.read);
  c.run(149_000);
  c.sleep(900_000);
  expect(slept()).toEqual({ awakeMs: 149_000 });
  c.run(1_000);
  expect(slept()).toBeNull();
});

test("a timeout thrown early, with no sleep behind it, is not slept", () => {
  const c = clocks();
  const slept = watchBudget(300_000, c.read);
  c.run(1_000);
  expect(slept()).toBeNull();
});

test("one 6 s nap does not excuse a call that hung for the rest of its budget", () => {
  const c = clocks();
  const slept = watchBudget(300_000, c.read);
  c.run(200_000);
  c.sleep(6_000);
  c.run(94_000);
  expect(slept()).toBeNull();
});
