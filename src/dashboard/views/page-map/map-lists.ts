/** The lists and the cards beside the map, as HTML. No DOM. */
import { articleUrl } from "../../../wiki/core/wiki-filter.ts";
import type { PageMapCard } from "../../../wiki/work-map/page-map-types.ts";
import { escAttr, escHtml } from "../components/escape.ts";
import { byNewest, largestFirst, mostIn, newByDay, pagesFirst, type Found } from "./map-find.ts";
import { pathKey, type MapArea, type MapModel, type MapPage } from "./map-model.ts";
import { neighbours } from "./map-view.ts";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const number = (n: number): string => n.toLocaleString("en");
export const pagesText = (n: number): string => `${number(n)} ${n === 1 ? "page" : "pages"}`;
/** «29 December», with the year when it is another than the map's newest days. */
export function dayText(day: string, near: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]}${day.slice(0, 4) === near.slice(0, 4) || Date.parse(near) - Date.parse(day) < 180 * 86_400_000 ? "" : ` ${y}`}`;
}

export const readerHref = (map: MapModel, page: MapPage): string => articleUrl(map.answer.wiki, "relPath", page.path, "");

/** The pages one has opened in the reader from here, by `pathKey`. */
export type ReadPages = ReadonlySet<string>;
/** At the end of a row's small line. */
export const readMark = (after: boolean): string => `${after ? " · " : ""}<i class="pm-read">read</i>`;

/** An area's number, always before its name and the same as on the map. The colour is in a class, so a change of theme draws no list again. */
const mark = (area: MapArea): string => `<b class="pm-no pm-area-${area.index}" aria-hidden="true">${area.number}</b>`;
const inArea = (area: MapArea): string => `${mark(area)}${escHtml(area.name)}`;

/** A page in a list named `list`, with a small line that is HTML. */
function pageButton(list: string, p: MapPage, read: ReadPages, small = ""): string {
  const line = small + (read.has(pathKey(p.path)) ? readMark(small !== "") : "");
  return `<button type="button" data-page="${escAttr(p.path)}" data-key="${escAttr(`${list}:${p.path}`)}"><span>${escHtml(p.title)}${line ? `<small>${line}</small>` : ""}</span></button>`;
}

export function newListHtml(map: MapModel, read: ReadPages): string {
  const days = newByDay(map);
  if (!days.length) return `<li class="pm-note">No page is from the last 14 days.</li>`;
  return days
    .map(({ day, pages }) =>
      `<li class="pm-day">${dayText(day, map.answer.newSince)}</li>` +
      pages.map((p) => `<li class="pm-new">${pageButton("new", p, read, inArea(p.inArea))}<a href="${escAttr(readerHref(map, p))}" data-read="${escAttr(p.path)}" data-key="${escAttr(`read:${p.path}`)}" aria-label="Read ${escAttr(p.title)}">Read</a></li>`).join(""))
    .join("");
}

/** In the list of all areas the open one is marked. */
const areaButton = (list: string, a: MapArea, open: MapArea | null, small = ""): string =>
  `<button type="button" data-area="${escAttr(a.id)}" data-key="${escAttr(`${list}:${a.id}`)}"${list === "areas" ? ` aria-pressed="${a === open}"` : ""}>${mark(a)}<span>${escHtml(a.name)}${small}</span>`;

export const areaListHtml = (map: MapModel, open: MapArea | null): string =>
  largestFirst(map.areas).map((a) => `<li>${areaButton("areas", a, open)}<b>${number(a.count)}</b></button></li>`).join("");

export function hitsHtml({ areas, pages }: Found, all: boolean, read: ReadPages): string {
  const some = all ? pages : pages.slice(0, pagesFirst({ areas })), left = pages.length - some.length;
  return (
    areas.map((a) => `<li>${areaButton("hits", a, null, `<small>An area with ${pagesText(a.count)}</small>`)}</button></li>`).join("") +
    some.map((p) => `<li>${pageButton("hits", p, read, inArea(p.inArea))}</li>`).join("") +
    (left ? `<li><button type="button" data-all data-key="hits:"><b>Show the other ${number(left)}</b></button></li>` : "")
  );
}

/** How many there are, what was looked at, and where most of them are when one area has a third. */
export function hitsText({ areas, pages }: Found): string {
  if (!areas.length && !pages.length) return "No area has these words in its name, and no page in its title, other names or tags.";
  const named = areas.length ? `${number(areas.length)} ${areas.length === 1 ? "area" : "areas"}` : "";
  if (!pages.length) return `${named} found by name, and no page by title, other name or tag`;
  const most = mostIn(pages), where = !most ? "" : most.count === pages.length ? `, all in ${most.area.name}` : `, ${number(most.count)} of them in ${most.area.name}`;
  return `${named ? `${named} and ` : ""}${pagesText(pages.length)} found by title, other name or tag${where}`;
}

/** An area's name in the list of numbers: the short one, where there is such. */
export const numberName = (a: MapArea): string => a.short || a.name;
/** What the numbers on the map are. A name that is short, or in `cut`, has the whole one as its title. */
export const numbersHtml = (some: readonly MapArea[], cut: ReadonlySet<string>): string =>
  [...some].sort((a, b) => a.number - b.number).map((a) => `<button type="button" data-area="${escAttr(a.id)}" data-key="${escAttr(`numbers:${a.id}`)}"${numberName(a) !== a.name || cut.has(numberName(a)) ? ` title="${escAttr(a.name)}"` : ""}>${mark(a)}<span>${escHtml(numberName(a))}</span></button>`).join("");

/** A page fits in its area more surely than in the smaller place, so that is only «near». */
export function whereHtml(area: MapArea, place: { name: string } | null, asButton: boolean): string {
  const name = asButton ? `<button type="button" class="pm-link" data-area="${escAttr(area.id)}" data-key="${escAttr(`card:${area.id}`)}">${inArea(area)}</button>` : inArea(area);
  return place && place.name !== area.name ? `${name}, near ${escHtml(place.name)}` : name;
}

const KINDS = { source: "Source", concept: "Subject", entity: "Person or product", analysis: "Analysis" } as const;
/** Outside what scrolls, so it is always in sight. */
const frame = (inner: string): string => `<button type="button" class="pm-close" data-close data-key="card:close" aria-label="Close the card">×</button><div class="pm-scroll" data-scroll="card" data-key="card:text" tabindex="-1">${inner}</div>`;
const heading = (text: string): string => `<h2 id="mapCardName" tabindex="-1" data-key="card">${escHtml(text)}</h2>`;

/** The whole card at once; what the server knows comes in the empty `data-late`, however late, and nothing above it moves. Empty it has room for the two lines of `lateFailedHtml`. */
export function pageCardHtml(map: MapModel, page: MapPage, read: ReadPages): string {
  const near = neighbours(map.pages, page);
  return frame(`${heading(page.title)}
    <p class="pm-small">${KINDS[page.kind]} · written ${dayText(page.day, map.answer.newSince)}${page.fresh ? ` · <span class="pm-isnew">new</span>` : ""}<br>In ${whereHtml(page.inArea, page.inPlace, true)}</p>
    <p><a class="pm-go" href="${escAttr(readerHref(map, page))}" data-read="${escAttr(page.path)}" data-key="card:go">Open in the wiki</a></p>
    <div data-late></div>
    ${near.length ? `<h3>Nearest on the map</h3><ul class="pm-list">${near.map((p) => `<li>${pageButton("card", p, read, p.inArea === page.inArea ? "" : inArea(p.inArea))}</li>`).join("")}</ul>` : ""}`);
}

export function lateHtml({ first, picture: pic }: PageMapCard): string {
  return `${first ? `<p>${escHtml(first)}</p>` : ""}${pic ? `<img src="/api/frames/${encodeURIComponent(pic.src)}/${encodeURIComponent(pic.id)}/${Number(pic.second)}.jpg" alt="A slide from the video">` : ""}`;
}

export const lateFailedHtml = (again: boolean): string =>
  `<p>The first lines could not be read. <button type="button" class="pm-link" data-again data-key="card:again"${again ? ' aria-disabled="true"' : ""}>${again ? "Trying again…" : "Try again"}</button></p>`;

export function areaCardHtml(map: MapModel, area: MapArea, read: ReadPages, fold: boolean): string {
  const from = area.by === "page" && area.ref ? map.byPath.get(area.ref.normalize("NFC")) : undefined;
  const named = from ? ` The name is from the page <button type="button" class="pm-link" data-page="${escAttr(from.path)}" data-key="${escAttr(`card:from:${from.path}`)}">${escHtml(from.title)}</button>.` : area.by === "theme" ? " The name is from one of your themes." : "";
  const subjects = area.subjects.map((path) => map.byPath.get(path.normalize("NFC"))).filter((p) => p !== undefined);
  return frame(`${heading(area.name)}
    <p class="pm-small">${mark(area)}${pagesText(area.count)}, ${area.newCount ? `${number(area.newCount)} new in 14 days` : "none new in 14 days"}.${named}</p>
    ${area.single ? "" : `<h3>In it</h3><ul class="pm-list">${largestFirst(map.places.filter((p) => p.inArea === area)).map((p) => `<li><button type="button" data-place="${escAttr(p.id)}" data-key="${escAttr(`card:place:${p.id}`)}"><span>${escHtml(p.name)}</span><b>${number(p.count)}</b></button></li>`).join("")}</ul>`}
    ${linesHtml(area)}
    ${subjects.length ? `<h3>Most linked</h3><ul class="pm-list">${subjects.map((p) => `<li>${pageButton("card", p, read, `${pagesText(p.links)} ${p.links === 1 ? "links" : "link"} to it`)}</li>`).join("")}</ul>` : ""}
    <details class="pm-all"${fold ? " open" : ""}><summary data-key="card:fold">All its pages, the newest first</summary><ul class="pm-list">${fold ? areaPagesHtml(map, area, read) : ""}</ul></details>`);
}
/** The areas its lines lead to, and what the numbers are. */
function linesHtml({ lines, joined }: MapArea): string {
  if (!lines.length) return "";
  const rest = joined.slice(lines.length), pairs = rest.reduce((n, j) => n + j.pairs, 0), areas = `${number(rest.length)} other ${rest.length === 1 ? "area" : "areas"}`;
  return `<h3>Most links with</h3><ul class="pm-list">${lines.map(({ to, pairs }) => `<li>${areaButton("card", to, null)}<b>${number(pairs)}</b></button></li>`).join("")}</ul>
    <p class="pm-small">How many pairs of pages link across.${rest.length ? ` ${number(pairs)} more ${pairs === 1 ? "goes" : "go"} to ${areas}.` : ""}</p>`;
}
export const areaPagesHtml = (map: MapModel, area: MapArea, read: ReadPages): string => [...area.pages].sort(byNewest).map((p) => `<li>${pageButton("card:all", p, read, dayText(p.day, map.answer.newSince))}</li>`).join("");

/** How the map is made, in one line. */
export function madeText({ answer: { names, lastPlaced }, answer }: MapModel): string {
  return `Pages about the same thing stand close together. ${names.claude ? `Claude gave ${number(names.claude)} of the ${number(names.total)} names. ` : ""}${lastPlaced ? `The last page was placed on ${dayText(lastPlaced, answer.newSince)}.` : ""}`.trim();
}
/** It promises no day: not every machine gives pages a place. */
export const waitingText = (waiting: number): string => (waiting ? `${number(waiting)} new ${waiting === 1 ? "page has" : "pages have"} no place on the map yet.` : "");
export const lostText = (what: "page" | "area"): string => `The ${what} in this link is no longer on the map.`;
