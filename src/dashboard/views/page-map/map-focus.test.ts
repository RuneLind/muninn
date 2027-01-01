import { describe, expect, test } from "bun:test";
import { LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { HITS_FIRST } from "./map-find.ts";
import { focusAfter } from "./map-focus.ts";
import { layoutOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import { foundIn } from "./map-state.ts";
import { usesKeys, watchUse } from "./map-used.ts";
import { fakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer()), wide = layoutOf(1440, 851), phone = layoutOf(390, 795, true), low = layoutOf(844, 341, true);
const row = `new:${LONE}`;

test("what had the focus keeps it while it is there, also when the step remembers another place", () => {
  const seen = () => true;
  expect(focusAfter({ had: "areas:a1", go: null, back: row, seen })).toBe("areas:a1");
  expect(focusAfter({ had: null, go: null, back: row, seen })).toBeNull();
  const b = fakeBrowser(map, wide);
  b.focus = row;
  b.act({ do: "page", path: LONE, from: row });
  b.focus = "tab:areas";
  b.go(-1);
  expect(b.focus).toBe("tab:areas");
});

test("text in a card counts as the card: when the card goes, what opened it has the focus", () => {
  expect(focusAfter({ had: "card:text", go: null, back: row, seen: (k) => [row, "map"].includes(k) })).toBe(row);
  const b = fakeBrowser(map, phone);
  b.act({ do: "page", path: LONE, from: "map" });
  b.focus = "card:text";
  b.resize(wide);
  expect(b.focus).toBe("card:text");
  b.act({ do: "lists" });
  b.act({ do: "escape" });
  expect(b.focus).toBe("map");
});

test("a page that comes back never has the focus in the search, which would bring up a phone's keyboard", () => {
  const first = (focus: string) => ({ address: "", kept: { hits: false, lists: true, all: false, fold: false, from: null, focus, keys: false, scrolls: {} } });
  expect([fakeBrowser(map, phone, first("box")).focus, fakeBrowser(map, phone, first(row)).focus]).toEqual([null, row]);
});

test("a page or an area pressed on the map opens beside the focus, and one from a row has it", () => {
  for (const [what, event] of [["page", { do: "page", path: TWINS[0], from: "map" }], ["area", { do: "area", id: "a3", from: "map" }]] as const) for (const quiet of [true, false]) {
    const b = fakeBrowser(map, wide);
    b.focus = "map";
    b.act({ ...event, quiet });
    expect({ what, quiet, focus: b.focus }).toEqual({ what, quiet, focus: quiet ? "map" : "card" });
  }
});

test("after «Show the other» the first of the others has the focus", () => {
  const b = fakeBrowser(map, wide);
  b.act({ do: "type", text: "the" });
  b.focus = "hits:";
  const found = foundIn(map, b.keeper.state())!;
  b.act({ do: "all" });
  expect(b.focus).toBe(`hits:${found.pages[HITS_FIRST - found.areas.length]!.path}`);
});

test("the focus leaves what a panel comes to lie over", () => {
  const b = fakeBrowser(map, phone);
  b.act({ do: "lists" });
  b.go(-1);
  b.focus = "zoom:in";
  b.go(1);
  expect(b.focus).toBe("lists");
  const l = fakeBrowser(map, low);
  l.act({ do: "page", path: LONE, from: "map", quiet: true });
  l.go(-1);
  l.focus = "box";
  l.go(1);
  expect(l.focus).toBe("map");
});

describe("what was used last", () => {
  const used = (keys: boolean) => {
    const page = new EventTarget(), names = new Set<string>();
    const root = Object.assign(new EventTarget(), { toggleAttribute: (n: string, on: boolean) => (on ? names.add(n) : names.delete(n)), hasAttribute: (n: string) => names.has(n) }) as unknown as HTMLElement;
    watchUse(page, root, keys);
    return { keys: () => usesKeys(root), key: (key: string, held = {}) => page.dispatchEvent(Object.assign(new Event("keydown"), { key, ...held })), press: () => page.dispatchEvent(new Event("pointerdown")) };
  };
  test("a key says the keys and a press the pointer", () => {
    const u = used(false), said = [u.keys()];
    for (const does of [() => u.key("Tab"), () => u.press(), () => u.key("Tab", { shiftKey: true }), () => u.press(), () => u.key("Enter")]) does(), said.push(u.keys());
    expect(said).toEqual([false, true, false, true, false, true]);
    expect(used(true).keys()).toBe(true);
  });
  test("a key that is held for a press, and a command of the browser's, change nothing", () => {
    const u = used(false);
    for (const key of ["Shift", "Control", "Alt", "Meta"]) u.key(key);
    for (const held of ["metaKey", "ctrlKey", "altKey"]) u.key("c", { [held]: true });
    expect(u.keys()).toBe(false);
  });
});
