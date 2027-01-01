/** Which pages one has opened in the reader from the map, remembered in this browser only. No DOM. */
import { pathKey } from "./map-model.ts";

const MOST = 300;
const keyOf = (wiki: string) => `muninn.map.read.v1:${wiki}`;
type Store = Pick<Storage, "getItem" | "setItem">;

/** `store` throws where a browser refuses it, and `setItem` when it is full: then it is remembered until the page is left. */
export function readPages(wiki: string, store: () => Store): { paths(): ReadonlySet<string>; add(path: string): void } {
  let own: string[] = [];
  const load = (): string[] => {
    try {
      const kept: unknown = JSON.parse(store().getItem(keyOf(wiki)) ?? "[]");
      return Array.isArray(kept) ? kept.filter((p): p is string => typeof p === "string") : [];
    } catch {
      return own;
    }
  };
  return {
    paths: () => new Set([...load(), ...own].map(pathKey)),
    add(path) {
      const key = pathKey(path);
      own = [...load().filter((p) => pathKey(p) !== key), key].slice(-MOST);
      try {
        store().setItem(keyOf(wiki), JSON.stringify(own));
      } catch {
        // Closed or full.
      }
    },
  };
}
