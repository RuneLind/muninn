/** The lists and the cards beside the map, as HTML. No DOM. */
import { articleUrl } from "../../../wiki/core/wiki-filter.ts";
import type { PageMapCard } from "../../../wiki/work-map/page-map-types.ts";
import { escAttr, escHtml } from "../components/escape.ts";
import { byNewest, largestFirst, newByDay } from "./map-find.ts";
import type { MapArea, MapModel, MapPage } from "./map-model.ts";
import { neighbours } from "./map-view.ts";

const HITS_FIRST = 30;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const number = (n: number): string => n.toLocaleString("en");
export const pagesText = (n: number): string => `${number(n)} ${n === 1 ? "page" : "pages"}`;
/** «29 December», with the year when it is another than the map's newest days. */
export function dayText(day: string, near: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]}${day.slice(0, 4) === near.slice(0, 4) || Date.parse(near) - Date.parse(day) < 180 * 86_400_000 ? "" : ` ${y}`}`;
}

export const readerHref = (map: MapModel, page: MapPage): string => articleUrl(map.answer.wiki, "relPath", page.path, "");

/** The colour is in a class of its own (`areaStyles`), so a change of theme draws no list again. */
const chip = (area: MapArea) => `<i class="pm-chip pm-area-${area.index}" aria-hidden="true"></i>`;
const pageButton = (p: MapPage, small = "") => `<button type="button" data-page="${escAttr(p.path)}"><span>${escHtml(p.title)}${small ? `<small>${escHtml(small)}</small>` : ""}</span></button>`;

export function newListHtml(map: MapModel): string {
  const days = newByDay(map);
  if (!days.length) return `<li class="pm-note">No page is from the last 14 days.</li>`;
  return days
    .map(({ day, pages }) =>
      `<li class="pm-day">${dayText(day, map.answer.newSince)}</li>` +
      pages.map((p) => `<li class="pm-new">${chip(p.inArea)}${pageButton(p, p.inArea.name)}<a href="${escAttr(readerHref(map, p))}" aria-label="Read ${escAttr(p.title)}">Read</a></li>`).join(""))
    .join("");
}

export const areaListHtml = (map: MapModel, open: MapArea | null): string =>
  largestFirst(map.areas).map((a) => `<li>${chip(a)}<button type="button" data-area="${escAttr(a.id)}" aria-pressed="${a === open}"><span>${escHtml(a.name)}</span><b>${number(a.count)}</b></button></li>`).join("");

export function hitsHtml(hits: readonly MapPage[], all: boolean): string {
  const some = all ? hits : hits.slice(0, HITS_FIRST), left = hits.length - some.length;
  return some.map((p) => `<li>${chip(p.inArea)}${pageButton(p, p.inArea.name)}</li>`).join("") + (left ? `<li><button type="button" data-all><b>Show the other ${number(left)}</b></button></li>` : "");
}
export const hitsText = (hits: readonly MapPage[]): string => (hits.length ? `${pagesText(hits.length)} on the map` : "No page has these words in its title, other names or tags.");

export const numbersHtml = (some: readonly { area: MapArea; number: number }[]): string =>
  [...some].sort((a, b) => a.number - b.number).map(({ area, number: n }) => `<button type="button" data-area="${escAttr(area.id)}"><b>${n}</b> ${escHtml(area.name)}</button>`).join("");

/** A page fits in its area more surely than in the smaller place, so that is only «near». */
export function whereHtml(area: MapArea, place: { name: string } | null, asButton: boolean): string {
  const name = asButton ? `<button type="button" class="pm-link" data-area="${escAttr(area.id)}">${escHtml(area.name)}</button>` : escHtml(area.name);
  return place && place.name !== area.name ? `${name}, near ${escHtml(place.name)}` : name;
}

const KINDS = { source: "Source", concept: "Subject", entity: "Person or product", analysis: "Analysis" } as const;
const CLOSE = `<button type="button" class="pm-close" data-close aria-label="Close the card">×</button>`;

/** `more` comes from the server a moment later; without it the card has the rest. */
export function pageCardHtml(map: MapModel, page: MapPage, more: PageMapCard | null): string {
  const pic = more?.picture;
  return `${CLOSE}${pic ? `<img src="/api/frames/${encodeURIComponent(pic.src)}/${encodeURIComponent(pic.id)}/${pic.second}.jpg" alt="A slide from the video">` : ""}
    <div><h2 tabindex="-1">${escHtml(page.title)}</h2>
    <p class="pm-small">${KINDS[page.kind]} · written ${dayText(page.day, map.answer.newSince)}${page.fresh ? ` · <span class="pm-isnew">new</span>` : ""}<br>In ${whereHtml(page.inArea, page.inPlace, true)}</p>
    ${more?.first ? `<p>${escHtml(more.first)}</p>` : ""}
    <p><a class="pm-go" href="${escAttr(readerHref(map, page))}">Open in the wiki</a></p>
    <h3>Nearest on the map</h3><ul class="pm-list">${neighbours(map.pages, page).map((p) => `<li>${chip(p.inArea)}${pageButton(p)}</li>`).join("")}</ul></div>`;
}

export function areaCardHtml(map: MapModel, area: MapArea): string {
  const from = area.by === "page" && area.ref ? map.pages.find((p) => p.path.normalize("NFC") === area.ref!.normalize("NFC")) : null;
  const named = from ? `The name is from the page <button type="button" class="pm-link" data-page="${escAttr(from.path)}">${escHtml(from.title)}</button>.` : area.by === "theme" ? "The name is from one of your themes." : area.by === "claude" ? "Claude gave it this name." : "";
  const subjects = area.subjects.map((path) => map.byPath.get(path.normalize("NFC"))).filter((p) => p !== undefined);
  return `${CLOSE}<div><h2 tabindex="-1">${escHtml(area.name)}</h2>
    <p class="pm-small">${pagesText(area.count)}, ${area.newCount ? `${number(area.newCount)} new in 14 days` : "none new in 14 days"}. ${named}</p>
    ${subjects.length ? `<h3>Most linked</h3><ul class="pm-list">${subjects.map((p) => `<li>${pageButton(p, `${pagesText(p.links)} ${p.links === 1 ? "links" : "link"} to it`)}</li>`).join("")}</ul>` : ""}
    <details class="pm-all" data-area="${escAttr(area.id)}"><summary>All its pages, the newest first</summary><ul class="pm-list"></ul></details></div>`;
}
export const areaPagesHtml = (map: MapModel, area: MapArea): string => [...area.pages].sort(byNewest).map((p) => `<li>${pageButton(p, dayText(p.day, map.answer.newSince))}</li>`).join("");

/** How the map is made, in one line. */
export function madeText({ answer: { names, lastPlaced }, answer }: MapModel): string {
  return `Pages about the same thing stand close together. ${names.claude ? `Claude gave ${number(names.claude)} of the ${number(names.total)} names. ` : ""}${lastPlaced ? `The last page was placed on ${dayText(lastPlaced, answer.newSince)}.` : ""}`.trim();
}
export const waitingText = (waiting: number): string => (waiting ? `${pagesText(waiting)} ${waiting === 1 ? "gets its" : "get their"} place tonight.` : "");
