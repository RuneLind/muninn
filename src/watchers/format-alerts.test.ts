/** A message of alerts, written and read back. Invented alerts. */
import { expect, test } from "bun:test";
import type { Watcher, WatcherAlert } from "../types.ts";
import { formatAlerts, readAlerts } from "./format-alerts.ts";

const alert = (summary: string, urgency: WatcherAlert["urgency"]): WatcherAlert => ({ id: summary, source: "email", summary, urgency });
const back = (...alerts: WatcherAlert[]) => readAlerts(formatAlerts({ type: "email", name: "Harbour mail" } as Watcher, alerts));

test("every alert of a message is read back with its urgency", () => {
  expect(back(alert("**Fra:** Quay — berth 4", "high"), alert("**From:** Tide — high water", "medium"), alert("A crane rests", "low"))).toEqual([
    { urgency: "high", text: "**Fra:** Quay — berth 4" },
    { urgency: "medium", text: "**From:** Tide — high water" },
    { urgency: null, text: "A crane rests" },
  ]);
});

test("an alert of several paragraphs is one, and one alone keeps its first line", () => {
  const block = "**All cranes**\n\n- one lifts\n- two rest\n\nThe end 🔴 of it";
  expect(back(alert(block, "low"), alert(block, "high"))).toEqual([{ urgency: null, text: block }, { urgency: "high", text: block }]);
  expect(back(alert("one\ntwo", "medium"))).toEqual([{ urgency: "medium", text: "one\ntwo" }]);
});
