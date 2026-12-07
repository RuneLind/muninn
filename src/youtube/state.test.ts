import { test, expect, beforeEach } from "bun:test";
import {
  createJob,
  getJob,
  getRecentJobs,
  updateStatus,
  appendText,
  setCategory,
  setSimilar,
  completeJob,
  failJob,
  subscribe,
} from "./state.ts";

test("subscriber errors do not affect other subscribers", () => {
  const id = createJob("errsub1", "Error Sub Test", "u");
  const events: string[] = [];

  subscribe(id, () => { throw new Error("boom"); });
  subscribe(id, (e) => { if (e.type === "text_delta") events.push(e.text); });

  appendText(id, "hello");
  expect(events).toEqual(["hello"]);
});
