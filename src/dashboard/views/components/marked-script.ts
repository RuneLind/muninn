/**
 * marked for the browser: the installed package's own build, served by muninn.
 * The tag blocks the page, so it must not wait for another server.
 *
 * Server-side only: `doc-panel.ts` lands in browser bundles, so this stays out of it.
 */

import { readFileSync } from "node:fs";
import { version } from "marked/package.json";

export const MARKED_PATH = "/marked.min.js";

/** The version is in the query, so the zone list holds one exact path across upgrades. */
export const MARKED_URL = `${MARKED_PATH}?v=${version}`;

/** Defines the global `marked`. The pages draw plain text when it does not load. */
export const MARKED_SCRIPT = `<script src="${MARKED_URL}"></script>`;

let file: { body: Uint8Array<ArrayBuffer>; gzip: Uint8Array<ArrayBuffer> } | null = null;

/** The file for the version asked for, or null when that is not the installed one. Read and gzipped once. */
export function markedFile(asked: string | undefined): typeof file {
  if (asked !== version) return null;
  if (!file) {
    const body = new Uint8Array(readFileSync(Bun.resolveSync("marked/marked.min.js", import.meta.dir)));
    file = { body, gzip: Bun.gzipSync(body) };
  }
  return file;
}
