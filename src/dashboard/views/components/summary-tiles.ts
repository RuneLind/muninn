/**
 * The number strip: a page's numbers in one box with a thin line between them.
 * Status, MemSearch, Agents, Traces, Logs, Models, Indexing, Search and Answer
 * checks use it. Other places have boxes of their own, among them `/plans`
 * (`.pb-meters`), the benchmark and, on `/status`, the Slack tab and the panels
 * at the side (`.detail-stat-box`).
 *
 * `summaryTilesHtml(id, tiles)` writes the strip. A page that has no numbers yet
 * leaves the tiles out and fills it later with `tiles.map(tileHtml).join("")`,
 * where `tileHtml` is the global `summaryTilesScript()` installs: the same
 * function as here, so there is one markup.
 *
 * The CSS is in SHARED_STYLES (`shared-styles.ts`). `tone` means "needs
 * attention" and nothing more: a line on top and a coloured label. Leave it out
 * for a number that is only a number.
 */

export interface Tile {
  label?: unknown;
  value?: unknown;
  /** The small line under the number. "" is none, but with a `subId` it is there to be filled. */
  sub?: unknown;
  tone?: string;
  /** Ids a page's script fills the number, the label and the small line by. */
  id?: string;
  labelId?: string;
  subId?: string;
  /** Code to run on a press: the box is then a button. Trusted. */
  onclick?: string;
  title?: string;
}

/** One number in the strip, every text escaped. Also sent to the browser as its source, so it uses nothing outside itself. */
export function tileHtml(t: Tile): string {
  const signs: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (v: unknown) => (v == null ? "" : String(v)).replace(/[&<>"']/g, (c) => signs[c]!);
  const attr = (name: string, v: unknown) => (v ? ` ${name}="${esc(v)}"` : "");
  const [box, part] = t.onclick ? ["button", "span"] : ["div", "div"];
  const sub = esc(t.sub);
  return `<${box}${t.onclick ? ' type="button"' : ""} class="s-tile${t.tone ? ` s-tile-${esc(t.tone)}` : ""}"${attr("onclick", t.onclick)}${attr("title", t.title)}>` +
    `<${part} class="s-tile-label"${attr("id", t.labelId)}>${esc(t.label)}</${part}>` +
    `<${part} class="s-tile-value"${attr("id", t.id)}>${esc(t.value)}</${part}>` +
    (sub || t.subId ? `<${part} class="s-tile-sub"${attr("id", t.subId)}>${sub}</${part}>` : "") +
    `</${box}>`;
}

/** Styles live centrally in SHARED_STYLES (shared-styles.ts). */
export function summaryTilesStyles(): string {
  return "";
}

export function summaryTilesHtml(id: string, tiles: Tile[] = []): string {
  return `<div class="summary-tiles" id="${id}">${tiles.map(tileHtml).join("")}</div>`;
}

/** Installs `window.tileHtml`. */
export function summaryTilesScript(): string {
  return `window.tileHtml = ${tileHtml.toString()};`;
}
