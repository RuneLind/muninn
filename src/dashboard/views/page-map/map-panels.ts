/** The panels over the map: they are drawn from the state, and nothing here decides anything. */
import type { PageMapCard } from "../../../wiki/work-map/page-map-types.ts";
import { FIND_INPUT_ID, NAV_FIND_ID } from "../components/wiki-find-view.ts";
import type { Scrolls } from "./map-address.ts";
import { focusAfter, type FocusAsked, type Key } from "./map-focus.ts";
import { numbersRoom, type Layout, type NumbersRoom } from "./map-layout.ts";
import * as html from "./map-lists.ts";
import type { Box, MapArea, MapModel, MapPage } from "./map-model.ts";
import { areaOf, cardShown, foundIn, listsShown, pageOf, type MapState } from "./map-state.ts";

export const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

export interface Panels {
  show(s: MapState, l: Layout): void;
  /** What the server knows of the open page has come. */
  late(page: MapPage, card: PageMapCard): void;
  numbers(areas: readonly MapArea[], room: NumbersRoom | null, hidden: boolean): void;
  where(at: MapPage | null): void;
  /** What lies over the map, in the drawing's pixels. */
  covered(): Box[];
  focused(): Key | null;
  focus(asked: Omit<FocusAsked, "seen">): void;
  scrolls(): Scrolls;
  scrollTo(to: Scrolls): void;
}

export function mapPanels(map: MapModel, root: HTMLElement, canvas: HTMLElement, read: () => html.ReadPages): Panels {
  const side = el("mapSide"), card = el("mapCard"), box = el<HTMLInputElement>("mapFind"), hits = el("mapHits"), lists = el("mapLists"), numbers = el("mapNumbers"), where = el("mapWhere"), zoom = root.querySelector<HTMLElement>(".pm-zoom")!, said = el("mapHitsSaid"), lost = el("mapLost"), inside = el("mapInside");
  const isSeen = (e: Element | null): e is HTMLElement => e instanceof HTMLElement && e.checkVisibility() && e.getClientRects().length > 0;
  /** The focus can come to it: nothing lies over it (`uncover`). */
  const isFree = (e: HTMLElement | null): boolean => isSeen(e) && !e.closest("[inert]") && (e !== canvas || canvas.tabIndex === 0);
  const byKey = (key: Key) => root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  /** Put into the page only when it is another text, so that the focus and the scroll stay. */
  const put = (e: HTMLElement, text: string) => {
    if (e.dataset.html === text) return;
    e.dataset.html = text;
    e.innerHTML = text;
  };
  const place = (e: HTMLElement, style: Record<string, number | string | undefined>) => {
    for (const [name, v] of Object.entries(style)) e.style.setProperty(name, v === undefined ? "" : typeof v === "number" ? `${v}px` : v);
  };

  let laid: Layout | null = null;
  function lay(l: Layout): void {
    if (laid === l) return;
    laid = l;
    root.dataset.layout = l.name;
    root.toggleAttribute("data-folded", l.folded);
    root.toggleAttribute("data-coarse", l.coarse);
    root.toggleAttribute("data-short", l.rest.h < 512);
    place(card, { left: l.card.left, top: l.card.top, width: l.card.w, height: l.card.fixed ? l.card.high : undefined, "max-height": l.card.high });
    place(zoom, { left: l.zoom.left, right: l.zoom.right, bottom: l.zoom.bottom });
    place(where, { left: l.where[0], top: l.where[1], "max-width": Math.min(340, l.rest.w - l.where[0] - 8) });
  }

  /** What lies under an open panel cannot be reached. Which panel lies over what: `map-layout.ts`. */
  function uncover(l: Layout, open: boolean, cards: boolean): void {
    zoom.hidden = open || (cards && l.name !== "wide");
    side.inert = cards && l.name === "low";
    canvas.tabIndex = open && l.side.openW * 2 > l.rest.w ? -1 : 0;
  }

  let filled = "";
  function fillCard(s: MapState): void {
    const page = pageOf(map, s), area = areaOf(map, s), now = JSON.stringify(s.open);
    if (now === filled) {
      const all = card.querySelector("details");
      if (all && all.open !== s.fold) all.open = s.fold;
      if (area && all && s.fold && !all.querySelector("li")) all.querySelector("ul")!.innerHTML = html.areaPagesHtml(map, area, read());
      return;
    }
    filled = now;
    card.innerHTML = page ? html.pageCardHtml(map, page, read()) : area ? html.areaCardHtml(map, area, read(), s.fold) : "";
  }

  const scrollers = () => [...root.querySelectorAll<HTMLElement>("[data-scroll]")].filter(isSeen);
  // A list that is hidden forgets how far it was scrolled.
  const kept: Scrolls = {};
  const scrollTo = (to: Scrolls) => {
    for (const e of scrollers()) e.scrollTop = to[e.dataset.scroll!] ?? 0;
  };

  let shown = new Set<string>(), searched = "";
  return {
    show(s, l) {
      lay(l);
      const found = foundIn(map, s), open = listsShown(s, l.folded), cards = cardShown(s, l.folded), area = areaOf(map, s);
      place(side, { left: l.side.left, top: l.side.top, width: open ? l.side.openW : l.side.w, "max-height": open ? l.rest.h - 16 : l.side.high });
      side.classList.toggle("pm-open", open);
      lists.setAttribute("aria-expanded", String(open));
      lists.textContent = open ? "Close" : "Lists";
      if (box.value.trim() !== s.find.trim()) box.value = s.find;
      lost.textContent = s.lost ? html.lostText(s.lost) : "";
      said.textContent = found ? html.hitsText(found) : "";
      const none = found !== null && !found.pages.length && !found.areas.length;
      inside.hidden = !none || !window.__find || !document.getElementById(NAV_FIND_ID);
      if (found) put(hits, html.hitsHtml(found, s.all, read()));
      if (searched !== s.find) hits.scrollTop = kept.hits = 0;
      searched = s.find;
      hits.hidden = !found || none || (l.folded && cards);
      el("mapMore").hidden = found !== null || (l.folded && !open);
      for (const b of root.querySelectorAll<HTMLElement>("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === s.list));
      put(el("mapNew"), html.newListHtml(map, read()));
      put(el("mapAreas"), html.areaListHtml(map, area));
      el("mapNew").hidden = s.list !== "new";
      el("mapAreas").hidden = s.list !== "areas";
      const was = filled;
      if (s.open) fillCard(s);
      card.hidden = !cards;
      uncover(l, open, cards);
      if (was !== filled) delete kept.card;
      // What has come into sight stands where it was left.
      const now = scrollers(), before = shown;
      shown = new Set(now.map((e) => e.dataset.scroll!));
      for (const e of now) if (!before.has(e.dataset.scroll!) || (e.dataset.scroll === "card" && was !== filled)) e.scrollTop = kept[e.dataset.scroll!] ?? 0;
    },
    late(page, more) {
      const slot = card.querySelector<HTMLElement>("[data-late]");
      if (slot && !slot.childElementCount && filled === JSON.stringify({ page: page.path })) slot.innerHTML = html.lateHtml(more);
    },
    numbers(areas, room, hidden) {
      const had = this.focused();
      put(numbers, html.numbersHtml(areas, room?.columns !== undefined && laid!.folded));
      numbers.hidden = hidden || !areas.length || !room;
      if (room) place(numbers, {
        left: room.box[0], bottom: laid!.rest.h - room.box[3], "max-width": room.box[2] - room.box[0],
        "grid-template-columns": `repeat(${Math.max(1, Math.min(room.columns, areas.length))}, minmax(0, ${Math.floor((room.box[2] - room.box[0] - 10) / room.columns)}px))`, "grid-auto-rows": room.cell,
      });
      if (had?.startsWith("numbers:")) this.focus({ had, go: null, back: null });
    },
    where(at) {
      where.hidden = !at;
      if (at) put(where, html.whereHtml(at.inArea, at.inPlace, false));
    },
    covered() {
      const o = canvas.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>("[data-over]")].flatMap((e): Box[] => {
        const r = e.getBoundingClientRect();
        return r.width && r.height ? [[r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top]] : [];
      });
    },
    focused: () => (root.contains(document.activeElement) ? (document.activeElement!.closest<HTMLElement>("[data-key]")?.dataset.key ?? "map") : null),
    focus(asked) {
      const key = focusAfter({ ...asked, seen: (k) => isFree(byKey(k)) });
      const to = key && byKey(key);
      if (!to || to === document.activeElement) return;
      to.focus({ preventScroll: true });
      const list = to.closest<HTMLElement>("[data-scroll]");
      if (!list) return;
      const a = to.getBoundingClientRect(), b = list.getBoundingClientRect();
      if (a.top < b.top || a.bottom > b.bottom) list.scrollTop += a.top - b.top - Math.max(0, (b.height - a.height) / 2);
    },
    scrolls() {
      for (const e of scrollers()) kept[e.dataset.scroll!] = Math.round(e.scrollTop);
      return { ...kept };
    },
    scrollTo(to) {
      for (const name of Object.keys(kept)) delete kept[name];
      Object.assign(kept, to);
      scrollTo(kept);
    },
  };
}

/** The same words in the find box of the header, which also reads what the pages say. */
export function searchInside(words: string): void {
  el(NAV_FIND_ID).click();
  const field = document.getElementById(FIND_INPUT_ID) as HTMLInputElement | null;
  if (!field) return;
  field.value = words;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
