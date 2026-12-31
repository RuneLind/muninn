/** What one looks at, kept after the `#` in the address, so Back, a reload and a sent link show the same. No DOM. */
import { UNIT, type View } from "./map-view.ts";

export interface Looking {
  /** Null for the whole map. */
  view: View | null;
  /** The path of the open page, or the id of the open area. */
  page: string | null;
  area: string | null;
  find: string;
  list: "new" | "areas";
}

export function writeAddress(l: Looking): string {
  const q = new URLSearchParams();
  if (l.view) q.set("at", [l.view.x.toFixed(3), l.view.y.toFixed(3), (l.view.k / UNIT).toFixed(2)].join(","));
  if (l.page) q.set("page", l.page);
  if (l.area) q.set("area", l.area);
  if (l.find) q.set("find", l.find);
  if (l.list === "areas") q.set("list", "areas");
  const text = q.toString();
  return text && `#${text}`;
}

export function readAddress(hash: string): Looking {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const at = (q.get("at") ?? "").split(",").map((n) => (n.trim() ? Number(n) : NaN));
  const [x, y, zoom] = at as [number, number, number];
  const page = q.get("page");
  return {
    view: at.length === 3 && at.every(Number.isFinite) && zoom > 0 ? { x, y, k: zoom * UNIT } : null,
    page,
    area: page ? null : q.get("area"),
    find: q.get("find") ?? "",
    list: q.get("list") === "areas" ? "areas" : "new",
  };
}

/** Is it the whole map, but for less than one sees? */
export const isWhole = (v: View, whole: View): boolean => Math.abs(v.k / whole.k - 1) < 0.02 && Math.hypot(v.x - whole.x, v.y - whole.y) < 0.01;
