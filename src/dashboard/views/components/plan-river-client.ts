import { makeBundledClientScript } from "./bundle-browser-iife.ts";

/** The `/plans/river` bundle, wrapped as an IIFE and memoized as the board's is. */
export const planRiverClientScript = makeBundledClientScript("plan-river-browser.ts", import.meta.dir);
