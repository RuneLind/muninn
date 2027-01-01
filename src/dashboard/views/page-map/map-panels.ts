/** The panels over the map: they are drawn from the state, and nothing here decides anything. */
import { FIND_INPUT_ID, NAV_FIND_ID } from "../components/wiki-find-view.ts";
import type { Scrolls } from "./map-address.ts";
import { focusAfter, type FocusAsked, type Key } from "./map-focus.ts";
import { numbersFont, numbersGrid, type Layout, type NumbersRoom } from "./map-layout.ts";
import type { Late } from "./map-late.ts";
import * as html from "./map-lists.ts";
import { pathKey, type Box, type MapArea, type MapModel, type MapPage } from "./map-model.ts";
import { scrollMemory, type Scroller } from "./map-scroll.ts";
import { areaOf, cardShown, foundIn, listsShown, pageOf, type MapState } from "./map-state.ts";
import { usedLast } from "./map-used.ts";

export const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

export interface Panels {
  show(s: MapState, l: Layout): void;
  /** What the server knows of the open page has come, or has not. */
  late(what: Late): void;
  /** A picture has come, or is not there. */
  picture(img: Element, came: boolean): void;
  /** `measure`: how wide a text is in the list's letters, of a size in pixels. */
  numbers(areas: readonly MapArea[], room: NumbersRoom | null, hidden: boolean, measure: (size: number, text: string) => number): void;
  where(at: MapPage | null): void;
  /** What lies over the map, in the drawing's pixels. `all`: with the list of numbers and the line that says where one is. */
  covered(all?: boolean): Box[];
  focused(): Key | null;
  focus(asked: Omit<FocusAsked, "seen" | "used">): void;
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

  /** What was read since the card was drawn. */
  function markRead(): void {
    const paths = read();
    for (const row of card.querySelectorAll<HTMLElement>("li [data-page]")) {
      if (row.querySelector(".pm-read") || !paths.has(pathKey(row.dataset.page!))) continue;
      const small = row.querySelector("small") ?? row.querySelector("span")!.appendChild(document.createElement("small"));
      small.insertAdjacentHTML("beforeend", html.readMark(small.hasChildNodes()));
    }
  }

  /** The card that is drawn, and what stands in the place for what the server knows. */
  let filled = "", slot: Late | null = null;
  function fillCard(s: MapState): void {
    const page = pageOf(map, s), area = areaOf(map, s), now = JSON.stringify(s.open);
    if (now === filled) {
      const all = card.querySelector("details");
      if (all && all.open !== s.fold) all.open = s.fold;
      if (area && all && s.fold && !all.querySelector("li")) all.querySelector("ul")!.innerHTML = html.areaPagesHtml(map, area, read());
      markRead();
      return;
    }
    [filled, slot] = [now, null];
    card.innerHTML = page ? html.pageCardHtml(map, page, read()) : area ? html.areaCardHtml(map, area, read(), s.fold) : "";
  }

  /** Its text has come, and its picture or the word that there is none. */
  const cardIsWhole = () => (slot !== null && typeof slot !== "string" ? [...card.querySelectorAll("img")].every((i) => i.complete) : !card.querySelector("[data-late]"));
  const scrollers = () => [...root.querySelectorAll<HTMLElement>("[data-scroll]")].filter(isSeen);
  const scrolls = scrollMemory(() => scrollers().map((e): Scroller => ({
    name: e.dataset.scroll!,
    whole: e.dataset.scroll !== "card" || cardIsWhole(),
    get scrollTop() { return e.scrollTop; },
    set scrollTop(to) { e.scrollTop = to; },
  })));

  let shown = new Set<string>(), searched = "";
  return {
    show(s, l) {
      scrolls.read();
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
      const away = !found || (l.folded && cards);
      inside.hidden = away || !window.__find || !document.getElementById(NAV_FIND_ID);
      if (found) put(hits, html.hitsHtml(found, s.all, read()));
      if (searched !== s.find) {
        hits.scrollTop = 0;
        scrolls.forget("hits");
      }
      searched = s.find;
      hits.hidden = away || none;
      el("mapMore").hidden = found !== null || (l.folded && !open);
      for (const b of root.querySelectorAll<HTMLElement>("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === s.list));
      put(el("mapNew"), html.newListHtml(map, read()));
      put(el("mapAreas"), html.areaListHtml(map, area));
      el("mapNew").hidden = s.list !== "new";
      el("mapAreas").hidden = s.list !== "areas";
      const was = filled;
      if (s.open) fillCard(s);
      else filled = "";
      card.hidden = !cards;
      uncover(l, open, cards);
      if (was !== filled) {
        scrolls.forget("card");
        shown.delete("card");
      }
      // What has come into sight stands where it was left.
      const now = scrollers().map((e) => e.dataset.scroll!);
      scrolls.give(now.filter((name) => !shown.has(name)));
      scrolls.settle();
      shown = new Set(now);
    },
    late(what) {
      const had = this.focused();
      what === "again" ? scrolls.stay("card") : scrolls.read();
      slot = what;
      put(card.querySelector<HTMLElement>("[data-late]")!, typeof what === "string" ? html.lateFailedHtml(what === "again") : html.lateHtml(what));
      // The button one pressed is new or gone: it, or what scrolls around it, takes the focus. One may have scrolled on since, so nothing moves.
      if (had === "card:again") {
        const text = card.querySelector(".pm-scroll")!, at = text.scrollTop;
        this.focus({ had, go: null, back: "card:text" });
        text.scrollTop = at;
      }
      scrolls.settle();
    },
    picture(img, came) {
      scrolls.read();
      // A slide that is gone leaves no hole.
      if (!came) img.remove();
      scrolls.settle();
    },
    numbers(areas, room, hidden, measure) {
      const had = this.focused(), size = numbersFont(laid!), grid = room && numbersGrid(room, areas.map(html.numberName), (text) => measure(size, text));
      put(numbers, html.numbersHtml(areas, grid?.cut ?? new Set()));
      numbers.hidden = hidden || !areas.length || !room;
      if (room && grid) place(numbers, {
        left: room.box[0], bottom: laid!.rest.h - room.box[3], "max-width": room.box[2] - room.box[0], "font-size": size, "--pm-lines": String(room.lines),
        "grid-template-columns": `repeat(${grid.columns}, minmax(0, ${grid.width}px))`, "grid-auto-rows": room.cell,
      });
      if (had?.startsWith("numbers:")) this.focus({ had, go: null, back: null });
    },
    where(at) {
      where.hidden = !at;
      if (at) put(where, html.whereHtml(at.inArea, at.inPlace, false));
    },
    covered(all) {
      const o = canvas.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>(all ? "[data-over], #mapNumbers, #mapWhere" : "[data-over]")].flatMap((e): Box[] => {
        const r = e.getBoundingClientRect();
        return r.width && r.height ? [[r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top]] : [];
      });
    },
    focused() {
      const at = document.activeElement;
      if (!at || at === document.body) return "page";
      return root.contains(at) ? (at.closest<HTMLElement>("[data-key]")?.dataset.key ?? "map") : null;
    },
    focus(asked) {
      const key = focusAfter({ ...asked, used: usedLast(root), seen: (k) => isFree(byKey(k)) });
      const to = key && byKey(key);
      if (!to || to === document.activeElement) return;
      to.focus({ preventScroll: true });
      const list = to.closest<HTMLElement>("[data-scroll]");
      if (!list) return;
      const a = to.getBoundingClientRect(), b = list.getBoundingClientRect();
      if (a.top < b.top || a.bottom > b.bottom) list.scrollTop += a.top - b.top - Math.max(0, (b.height - a.height) / 2);
    },
    scrolls: scrolls.read,
    scrollTo: scrolls.set,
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
