import { describe, expect, test } from "bun:test";
import { LONE, TWINS } from "../../../wiki/work-map/page-map-harbour-fixture.ts";
import { harbourAnswer } from "./map-fixture.ts";
import { HITS_FIRST } from "./map-find.ts";
import { focusAfter, isForMap, type Key } from "./map-focus.ts";
import { layoutOf } from "./map-layout.ts";
import { mapModel } from "./map-model.ts";
import { foundIn, listsShown, START, type MapEvent } from "./map-state.ts";
import { usedLast, watchUse, type Used } from "./map-used.ts";
import { fakeBrowser, type FakeBrowser } from "./map-walk-fixture.ts";

const map = mapModel(await harbourAnswer()), wide = layoutOf(1440, 851), tablet = layoutOf(820, 1051, true), phone = layoutOf(390, 795, true), low = layoutOf(844, 341, true);
const row = `new:${LONE}`;

test("what had the focus keeps it while it is there, also when the step remembers another place", () => {
  const seen = () => true;
  expect(focusAfter({ had: "areas:a1", go: null, back: row, used: "keys", seen })).toBe("areas:a1");
  expect(focusAfter({ had: null, go: null, back: row, used: "keys", seen })).toBeNull();
  const b = fakeBrowser(map, wide);
  b.focus = row;
  b.act({ do: "page", path: LONE, from: row });
  b.focus = "tab:areas";
  b.go(-1);
  expect(b.focus).toBe("tab:areas");
});

test("text in a card counts as the card: when the card goes, what opened it has the focus", () => {
  expect(focusAfter({ had: "card:text", go: null, back: row, used: "keys", seen: (k) => [row, "map"].includes(k) })).toBe(row);
  const b = fakeBrowser(map, phone);
  b.act({ do: "page", path: LONE, from: "map" });
  b.focus = "card:text";
  b.resize(wide);
  expect(b.focus).toBe("card:text");
  b.act({ do: "lists" });
  b.act({ do: "escape" });
  expect(b.focus).toBe("map");
});

/**
 * Each way the focus is put back: what has it before, what is done, and what has it after with the keys or a mouse, which is the search box
 * whenever that is the nearest thing in sight. By a finger it is what stands after `finger` instead: the box brings up a phone's keyboard.
 */
const found = (b: FakeBrowser) => {
  b.focus = "box";
  b.act({ do: "type", text: "lantern" });
  b.act({ do: "page", path: LONE, from: "box" });
};
const SCREENS = { wide, tablet, phone, low };
type Screen = keyof typeof SCREENS;
const WAYS: [string, readonly Screen[], (b: FakeBrowser) => void, Key, finger: Partial<Record<Screen, Key>>][] = [
  ["× after Enter in the search", ["wide", "tablet", "phone", "low"], (b) => (found(b), b.focus = "card:close", b.act({ do: "close" })), "box", { wide: "map", tablet: "map", phone: "lists", low: "lists" }],
  ["Escape on the card", ["wide", "tablet", "phone", "low"], (b) => (found(b), b.act({ do: "escape" })), "box", { wide: "map", tablet: "map", phone: "lists", low: "lists" }],
  ["Escape after a press on text beside it", ["wide", "tablet", "phone", "low"], (b) => (found(b), b.focus = "page", b.act({ do: "escape" })), "box", { wide: "map", tablet: "map", phone: "lists", low: "lists" }],
  ["× after an area that was found", ["wide", "tablet"], (b) => (b.act({ do: "type", text: "lantern" }), b.act({ do: "area", id: "a3", from: "hits:a3" }), b.focus = "card:close", b.act({ do: "close" })), "box", { wide: "map", tablet: "map" }],
  ["× after another tab", ["wide", "tablet"], (b) => (b.act({ do: "page", path: LONE, from: row }), b.focus = "tab:areas", b.act({ do: "list", list: "areas" }), b.focus = "card:close", b.act({ do: "close" })), "box", { wide: "map", tablet: "map" }],
  ["Back from the card", ["wide", "tablet", "phone", "low"], (b) => (found(b), b.go(-1)), "box", { wide: "map", tablet: "map", phone: "lists", low: "lists" }],
  ["Back and Forward", ["wide", "tablet", "phone"], (b) => (found(b), b.go(-1), b.go(1)), "box", { wide: "map", tablet: "map", phone: "lists" }],
  ["a search that is cleared from its list", ["wide", "tablet"], (b) => (b.act({ do: "type", text: "lantern" }), b.focus = `hits:${LONE}`, b.act({ do: "escape" })), "box", { wide: "map", tablet: "map" }],
  ["a phone with its lists that becomes wider", ["phone", "low"], (b) => (b.act({ do: "lists" }), b.focus = "lists", b.resize(tablet)), "box", { phone: "map", low: "map" }],
];
test.each(WAYS)("by a finger the focus never goes to the search box by itself, with the keys or a mouse it does: %s", (_, screens, way, back, finger) => {
  for (const screen of screens) for (const used of ["keys", "mouse", "finger"] as const) {
    const b = fakeBrowser(map, SCREENS[screen]);
    b.used = used;
    way(b);
    expect({ screen, used, focus: b.focus }).toEqual({ screen, used, focus: used === "finger" ? finger[screen]! : back });
  }
});

test("who taps the search box has it while typing, through Back, a turn and a cleared search", () => {
  const b = fakeBrowser(map, phone), still = [() => b.act({ do: "type", text: "lan" }), () => b.act({ do: "type", text: "lantern" }), () => b.wait(900), () => b.resize(low), () => b.resize(phone), () => b.act({ do: "type", text: "" }), () => b.go(-1)];
  b.used = "finger";
  b.focus = "box";
  for (const does of still) {
    does();
    expect(b.focus).toBe("box");
  }
});

/** A page the search has. */
const HIT = foundIn(map, { find: "lantern" })!.pages[0]!.path;
/** What is open, and how one comes there. */
const OPEN: Record<string, (b: FakeBrowser) => void> = {
  nothing: () => {},
  "the lists": (b) => b.act({ do: "lists" }),
  "a search": (b) => b.act({ do: "type", text: "lantern" }),
  "a card": (b) => b.act({ do: "page", path: LONE, from: row }),
  "a card over a search": (b) => (b.act({ do: "type", text: "lantern" }), b.act({ do: "page", path: HIT, from: `hits:${HIT}` })),
  "the areas": (b) => (b.act({ do: "lists" }), b.act({ do: "list", list: "areas" })),
  "a card with its fold": (b) => (b.act({ do: "area", id: "a3", from: "areas:a3" }), b.act({ do: "fold", open: true })),
};
/** Null is all that is not the map's: a link or a menu of the header, its search, the find box and any other dialog. */
const HOLDERS: (Key | null)[] = [null, "page", "map", "box", "lists", "tab:areas", "zoom:in", row, "areas:a3", `hits:${HIT}`, "card", "card:close", "card:text", "card:fold"];
const CHANGES: Record<string, (b: FakeBrowser, has: Key | null) => void> = {
  ...Object.fromEntries(([
    { do: "page", path: TWINS[0]!, from: row }, { do: "page", path: TWINS[0]!, from: "map", quiet: true }, { do: "area", id: "a3", from: "areas:a3" }, { do: "close" }, { do: "escape" }, { do: "type", text: "the" }, { do: "type", text: "" },
    { do: "lists" }, { do: "list", list: "new" }, { do: "list", list: "areas" }, { do: "all" }, { do: "fold", open: true }, { do: "fold", open: false }, { do: "whole" },
  ] satisfies MapEvent[]).map((e) => [JSON.stringify(e), (b: FakeBrowser) => b.act(e)])),
  Back: (b) => void b.go(-1),
  Forward: (b, has) => (b.go(-1), b.focus = has, void b.go(1)),
  "a turn": (b) => b.resize(b.keeper.layout() === phone ? low : phone),
  "a larger window": (b) => b.resize(wide),
  "a reload": (b, has) => b.reload(has),
};
test.each(Object.keys(OPEN))("whatever had the focus and whatever is done, with %s: it is not taken from what is outside the map, not lost with the keys, and not in the search by a finger", (open) => {
  let tried = 0;
  const had = new Set<Key | null>();
  for (const [screen, layout] of Object.entries(SCREENS)) for (const used of ["keys", "mouse", "finger"] as const) for (const has of HOLDERS) for (const [what, does] of Object.entries(CHANGES)) {
    const b = fakeBrowser(map, layout);
    b.used = used;
    OPEN[open]!(b);
    if (has !== null && has !== "page" && !b.seen(has)) continue;
    b.focus = has;
    does(b, has);
    tried++;
    had.add(has);
    const at = b.focus, fault = has === null ? at !== null && "taken" : at === null || (at === "page" ? has !== "page" && "lost" : !b.seen(at) ? "hidden" : at === "box" && used === "finger" && has !== "box" && "the search");
    expect({ screen, used, has, what, at, fault }).toEqual({ screen, used, has, what, at, fault: false });
  }
  expect(tried).toBeGreaterThan(1000);
  // The rows of what is open have had it too.
  const rows: Record<string, Key> = { "a search": `hits:${HIT}`, "a card over a search": `hits:${HIT}`, "the areas": "areas:a3", "the lists": row };
  expect(had).toContain(rows[open] ?? "map");
});

test("after a reload only a row or a button has the focus again, and only when nothing has it by then; a link from outside gives it to nothing", () => {
  const again = (focus: Key, has?: Key | null) => {
    const b = fakeBrowser(map, phone, { address: "", kept: { hits: false, lists: true, all: false, fold: false, from: null, focus, used: "keys", scrolls: {} } });
    if (has === undefined) return b.focus;
    b.focus = focus;
    b.reload(has);
    return b.focus;
  };
  for (const [left, has] of [[row, row], ["tab:new", "tab:new"], ["areas:a1", "page"], ["card:close", "page"], ["map", "page"], ["box", "page"], ["lists", "page"], ["card", "page"], ["page", "page"]] as const) expect([left, again(left)]).toEqual([left, has]);
  for (const has of [null, "map", "box", "lists"]) expect([has, again(row, has)]).toEqual([has, has]);
  for (const address of ["", `#page=${encodeURIComponent(LONE)}`, "#find=lantern"]) expect(fakeBrowser(map, wide, { address, kept: null }).focus).toBe("page");
});

test("Escape is the map's with something of its own open, and not while a letter is composed, when something else took it, or with the focus, a menu or a dialog outside the map", () => {
  const plain = { key: "Escape", isComposing: false, keyCode: 27, defaultPrevented: false };
  /** The selector decides in a browser; here each of the two questions finds its own kind. */
  const page = (over: "menu" | "dialog" | null, seen = true) => ({ querySelector: () => (over === "menu" ? {} : null), querySelectorAll: () => (over === "dialog" ? [{ getClientRects: () => (seen ? [1] : []) }] : []) }) as unknown as Document;
  const KEYS = [["Escape", plain, true], ["another key", { ...plain, key: "Enter" }, false], ["composing", { ...plain, isComposing: true }, false], ["composing in Safari", { ...plain, keyCode: 229 }, false], ["taken", { ...plain, defaultPrevented: true }, false]] as const;
  for (const [layout, screen] of [[wide, "wide"], [phone, "phone"]] as const) for (const [open, comes] of Object.entries(OPEN)) for (const has of HOLDERS) for (const [key, e, its] of KEYS) for (const over of [null, "menu", "dialog"] as const) {
    const b = fakeBrowser(map, layout);
    comes(b);
    const s = b.keeper.state(), any = open !== "nothing" && !(["the lists", "the areas"].includes(open) && layout === wide);
    expect({ screen, open, has, key, over, its: isForMap(e, has, s, layout.folded, page(over)) }).toEqual({ screen, open, has, key, over, its: any && its && has !== null && over === null });
  }
  // A dialog that is in the page and not shown is not open.
  expect(isForMap(plain, "map", { ...START, find: "a" }, false, page("dialog", false))).toBe(true);
});

test("one Escape closes one thing, the one on top, until nothing is open", () => {
  const opens = (b: FakeBrowser) => { const s = b.keeper.state(); return [s.open && "card", s.find && "search", listsShown(s, b.keeper.layout().folded) && "lists"].filter(Boolean).join(" "); };
  const then: Record<string, string[]> = { nothing: [""], "the lists": ["lists", ""], "the areas": ["lists", ""], "a search": ["search", ""], "a card": ["card", ""], "a card over a search": ["card search", "search", ""], "a card with its fold": ["card", ""] };
  for (const [open, all] of Object.entries(then)) {
    const b = fakeBrowser(map, phone), seen = [(OPEN[open]!(b), opens(b))];
    while (seen.at(-1) && seen.length < 5) seen.push((b.act({ do: "escape" }), opens(b)));
    expect([open, seen]).toEqual([open, all]);
  }
});

test("after a press on plain text the focus stays nowhere until something closes, and then it is on what opened that", () => {
  const b = fakeBrowser(map, wide);
  b.act({ do: "page", path: LONE, from: row });
  b.focus = "page";
  b.resize(phone);
  b.resize(wide);
  b.act({ do: "list", list: "new" });
  expect(b.focus).toBe("page");
  b.act({ do: "escape" });
  expect(b.focus).toBe(row);
  const p = fakeBrowser(map, phone);
  p.act({ do: "lists" });
  p.focus = "page";
  p.act({ do: "escape" });
  expect(p.focus).toBe("lists");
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
  const used = (first: Used) => {
    const page = new EventTarget(), root = Object.assign(new EventTarget(), { dataset: {} }) as unknown as HTMLElement;
    watchUse(page, root, first);
    const send = (type: string, more: object, tagName = "BUTTON") => void page.dispatchEvent(Object.defineProperty(Object.assign(new Event(type), more), "target", { value: { tagName } }));
    return { last: () => usedLast(root), key: (key: string, held = {}, at?: string) => send("keydown", { key, ...held }, at), press: (pointerType: string) => send("pointerdown", { pointerType }) };
  };
  test("a key says the keys, and a press the mouse or a finger", () => {
    for (const first of ["keys", "mouse", "finger"] as const) expect(used(first).last()).toBe(first);
    for (const [pointer, said] of [["mouse", "mouse"], ["touch", "finger"], ["pen", "finger"]] as const) {
      const u = used("keys");
      u.press(pointer);
      expect([pointer, u.last()]).toEqual([pointer, said]);
      u.key("Enter");
      expect(u.last()).toBe("keys");
    }
  });
  test("every key with every key held: Tab always says the keys, and else only a key that is pressed alone or with Shift", () => {
    const HELD = ["", "shiftKey", "ctrlKey", "altKey", "metaKey"], all = HELD, plain = ["", "shiftKey"];
    const says: Record<string, string[]> = { Tab: all };
    for (const key of ["Enter", " ", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Backspace", "Delete", "+", "-", "0", "a", "å", "F6"]) says[key] = plain;
    for (const key of ["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Fn"]) says[key] = [];
    for (const first of ["mouse", "finger"] as const) for (const [key, by] of Object.entries(says)) for (const held of HELD) {
      const u = used(first);
      u.key(key, held && { [held]: true });
      expect({ first, key, held, last: u.last() }).toEqual({ first, key, held, last: by.includes(held) ? "keys" : first });
    }
  });
  test("what is typed in a field after a tap may come from a keyboard on the screen, and says nothing; a key that such a one lacks does", () => {
    const typed = ["a", "å", " ", "Enter", "Backspace", "Unidentified", "Process"], real = ["Tab", "Escape", "ArrowDown", "Home", "PageUp"];
    for (const [first, keys, last] of [["finger", typed, "finger"], ["finger", real, "keys"], ["mouse", typed, "keys"], ["keys", typed, "keys"]] as const) for (const key of keys) {
      const u = used(first);
      u.key(key, {}, "INPUT");
      expect({ first, key, last: u.last() }).toEqual({ first, key, last });
    }
  });
});
