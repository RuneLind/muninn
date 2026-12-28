/// <reference lib="dom" />
/**
 * The article head's chips row («Om siden»'s meta row) up to the tags: the
 * type badge, `life`, the follow-up flag and the tags. It drops what another
 * line of the header already says (D10 in mimir
 * `plans/muninn-wiki-page-header-more`): the type badge when it equals the
 * folder's type (PLAN under `plans/`, where the trail names the folder), the
 * `plan_status` chip (the status line has it), and a tag equal to the type
 * word. The rail keeps its own status pill (`wiki-status-pills.ts`).
 *
 * The folder's type comes from the wiki's `typeMap`, which `/api/wiki/pages`
 * sends ({@link setFolderTypeMap}); before it lands, or from an older server,
 * no folder has a type and the badge shows.
 */

import { escHtml as esc } from "./escape.ts";
import { frameWords } from "./wiki-frame-words.ts";
import { folderTypeOf, type WikiListing } from "./wiki-filter.ts";
import { followupFlagHtml } from "./wiki-status-pills.ts";

let typeMap: Readonly<Record<string, string>> = {};

/** The listing payload's `typeMap`; anything but an object keeps the last one. */
export function setFolderTypeMap(map: unknown): void {
  if (map && typeof map === "object" && !Array.isArray(map)) typeMap = map as Record<string, string>;
}

/** The chips row's opening chips: badge (unless the folder says it), `life`,
 *  the follow-up flag, then the tags (less one equal to the type word). */
export function metaChipsHtml(p: WikiListing, map: Readonly<Record<string, string>> = typeMap): string {
  // A custom type (e.g. mimir's "subsystem") has no dedicated `badge-*` rule: the
  // neutral `.wiki-badge` base styles it. `esc` guards the class and label since
  // the type string can come from a wiki's `.wiki-reader.json`.
  const type = p.type.trim().toLowerCase();
  let html = folderTypeOf(p.relPath || "", map)?.toLowerCase() === type ? "" : `<span class="wiki-badge badge-${esc(p.type)}">${esc(frameWords().type(p.type))}</span>`;
  if (p.domain === "life") html += `<span class="wiki-badge badge-life">${frameWords().life}</span>`;
  html += followupFlagHtml(p);
  for (const t of p.tags) if (t.trim().toLowerCase() !== type) html += `<span class="wiki-tag">${esc(t)}</span>`;
  return html;
}
