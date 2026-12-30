import type { Context } from "hono";

/** Whether this viewer may fetch the kept slides: their routes are dropped with
 *  the wiki's tools and are in the admin zone. */
export const slidesShown = (c: Context, tools: boolean): boolean => tools && (c.get("role") ?? "admin") === "admin";
