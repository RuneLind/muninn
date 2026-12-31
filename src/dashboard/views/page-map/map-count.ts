/**
 * Does an opening of the map count? The number is to tell whether its owner uses
 * it, so a driven browser does not count, nor a tester's tab: `count=off` in the
 * address is remembered for the tab, also when the tester comes back from the menu.
 */
const OFF_KEY = "muninn.map.count-off";

export interface CountSeen {
  driven: boolean;
  search: string;
  /** The tab's own memory; it throws where a browser refuses it. */
  tab: () => Pick<Storage, "getItem" | "setItem">;
}

export function openingCounts({ driven, search, tab }: CountSeen): boolean {
  let off = new URLSearchParams(search).get("count") === "off";
  try {
    if (off) tab().setItem(OFF_KEY, "1");
    else off = tab().getItem(OFF_KEY) !== null;
  } catch {
    // No memory: only the address says it.
  }
  return !off && !driven;
}
