import { makeBundledClientScript } from "../components/bundle-browser-iife.ts";

/** The `/wiki/map` bundle: `page-map-browser.ts`, built once and kept. */
export const pageMapClientScript = makeBundledClientScript("page-map-browser.ts", import.meta.dir);
