/**
 * The map's page in the browser (`/wiki/map`): it asks for the map, joins the
 * parts beside it, and turns what one does into events. What is looked at is in
 * `map-state.ts`, where the map stands in `map-camera.ts`, and `map-keeper.ts`
 * is the only place where they change.
 */
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH, type MapSpot, type PageMapAnswer, type PageMapCard, type PageMapOpened } from "../../../wiki/work-map/page-map-types.ts";
import { withWikiParam } from "../components/wiki-param.ts";
import type { Kept } from "./map-address.ts";
import { askWhileReading } from "./map-ask.ts";
import { openingCounts } from "./map-count.ts";
import { areaInks, drawMap, freshInks, mapPaths, type MapInks } from "./map-draw.ts";
import { listenToHands } from "./map-fingers.ts";
import { createKeeper, type Keeper } from "./map-keeper.ts";
import { layoutOf, middleOf, numbersRoom, type Frame, type Layout } from "./map-layout.ts";
import { madeText, pagesText, waitingText } from "./map-lists.ts";
import { mapModel, type Box, type MapModel, type MapPage } from "./map-model.ts";
import { isClose, namesOf, type DrawnName, type NamesAsked, type NamesMemory } from "./map-names.ts";
import { el, mapPanels, searchInside } from "./map-panels.ts";
import { readPages } from "./map-read.ts";
import { areaOf, cardShown, foundIn, listsShown, pageOf, type MapEvent, type MapState } from "./map-state.ts";
import { nearest, project, tapped, UNIT, type View } from "./map-view.ts";

declare global {
  interface Window {
    /** The page asks for the map before this script has come. */
    __PAGE_MAP__?: { wiki: string; asked: Promise<Response> };
    /** For the page's tests: what is drawn, and a way to stand anywhere. */
    __pageMap?: { names(): DrawnName[]; view(): View; frame(): Frame; room(): Frame; state(): MapState; moving(): boolean; look(view: View): void; whole(): View; ms: number[]; map: MapModel };
  }
}

/** Instead of the map: why not, and a button. */
function sayWhyNot(text: string): void {
  const said = el("mapSaid"), again = document.createElement("button");
  el("map").classList.remove("pm-ready");
  said.hidden = false;
  said.textContent = `${text} `;
  again.className = "pm-btn";
  again.textContent = "Try again";
  again.onclick = () => location.reload();
  said.append(again);
}

async function start(): Promise<void> {
  const { wiki, asked } = window.__PAGE_MAP__!;
  let answer: PageMapAnswer;
  try {
    answer = await askWhileReading<PageMapAnswer>(asked, () => fetch(withWikiParam(PAGE_MAP_PATH, wiki)), () => (el("mapSaid").textContent = "The wiki is being read. The map comes by itself in a moment."));
  } catch (err) {
    return sayWhyNot((err as Error).message);
  }
  try {
    run(mapModel(answer), wiki);
  } catch (err) {
    failed(err);
  }
}
function failed(err: unknown): void {
  sayWhyNot("The map could not be drawn.");
  reportError(err);
}

function run(map: MapModel, wiki: string): void {
  const root = el("map"), canvas = el<HTMLCanvasElement>("mapCanvas"), cx = canvas.getContext("2d")!, box = el<HTMLInputElement>("mapFind"), hitList = el("mapHits");
  const calm = matchMedia("(prefers-reduced-motion: reduce)"), coarse = matchMedia("(pointer: coarse)");
  const paths = mapPaths(map), read = readPages(wiki, () => localStorage), panels = mapPanels(map, root, canvas, read.paths);

  // ── The size and the colours ──
  let dense = 1, inks: MapInks, covered: Box[] = [];
  function measure(): Layout {
    const r = canvas.getBoundingClientRect();
    dense = Math.min(2.5, devicePixelRatio || 1);
    canvas.width = Math.round(r.width * dense);
    canvas.height = Math.round(r.height * dense);
    return layoutOf(r.width, r.height, coarse.matches);
  }
  function readInks(): void {
    const own = getComputedStyle(document.documentElement), body = getComputedStyle(document.body);
    const dark = own.getPropertyValue("--pm-dark").trim() === "1";
    inks = {
      page: body.backgroundColor,
      text: own.getPropertyValue("--text-primary").trim(),
      ground: own.getPropertyValue("--bg-surface").trim(),
      ...freshInks(dark),
      areas: map.areas.map((a) => areaInks(a.hue, dark)),
    };
    root.style.setProperty("--pm-new", inks.fresh);
    root.style.setProperty("--pm-glow", inks.glow);
    root.style.setProperty("--pm-page", inks.page);
    el("mapInks").textContent = inks.areas.map((a, i) => `.pm-area-${i}{background:${a.mark}}`).join("");
    draw();
  }

  // ── What the server knows of a page ──
  const cards = new Map<MapPage, Promise<PageMapCard | null>>();
  let asked: MapPage | null = null;
  function askFor(page: MapPage | null): void {
    if (page === asked) return;
    asked = page;
    if (!page) return;
    const ask = () => fetch(withWikiParam(`${PAGE_MAP_CARD_PATH}?relPath=${encodeURIComponent(page.path)}`, wiki));
    const more = cards.get(page) ?? askWhileReading<PageMapCard>(ask(), ask).catch(() => null);
    cards.set(page, more);
    void more.then((card) => {
      if (!card) cards.delete(page);
      else if (asked === page) {
        panels.late(page, card);
        cover();
      }
    });
  }

  // ── The state ──
  const keeper: Keeper = createKeeper(map, measure(), {
    now: () => performance.now(),
    calm: () => calm.matches || document.hidden,
    show() {
      const s = keeper.state();
      panels.show(s, keeper.layout());
      askFor(pageOf(map, s));
      // What came or went makes room for other names: none is held back for having been there a moment ago.
      if (memory) memory = { ...memory, lost: new Map() };
      cover();
    },
    sideHigh: () => el("mapSide").offsetHeight,
    focused: panels.focused,
    focus: panels.focus,
    scrolls: panels.scrolls,
    scrollTo: panels.scrollTo,
    push: (address, kept) => history.pushState(kept, "", address || location.pathname + location.search),
    replace: (address, kept) => history.replaceState(kept, "", address || location.pathname + location.search),
  });
  const { camera } = keeper;
  const act = (e: MapEvent) => {
    keeper.act(e);
    draw();
  };

  // ── One picture ──
  let names: DrawnName[] = [], memory: NamesMemory | null = null, hover: MapPage | null = null, keys = false, close = false, frame = 0, stale = true;
  const ms: number[] = [];
  function draw(): void {
    stale = true;
    wake();
  }
  const wake = () => void (frame ||= requestAnimationFrame(step));
  function step(): void {
    frame = 0;
    try {
      const flies = camera.moving(), more = keeper.tick(performance.now());
      if (stale || flies || camera.moving()) paint();
      if (more) wake();
    } catch (err) {
      failed(err);
    }
  }
  const widths = new Map<string, number>();
  const wide = (font: string, text: string) => {
    const key = `${font}\n${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      cx.font = font;
      widths.set(key, (w = cx.measureText(text).width));
    }
    return w;
  };
  /** What lies over the map, so that no name runs in under it. */
  function cover(): void {
    const { where, rest } = keeper.layout();
    covered = panels.covered();
    // The line that says where one is changes its length with every step, so it has a fixed place.
    if (close && !keeper.state().open) covered.push([where[0], where[1], Math.min(rest.w - 8, where[0] + 340), where[1] + 32]);
    draw();
  }
  function paint(): void {
    stale = false;
    const from = performance.now(), s = keeper.state(), layout = keeper.layout(), view = camera.view(), found = foundIn(map, s), hits = found?.pages ?? null, open = cardShown(s, layout.folded), lists = listsShown(s, layout.folded);
    const now = isClose(view.k / UNIT, close);
    if (now !== close) {
      close = now;
      cover();
      stale = false;
    }
    const room = lists ? null : numbersRoom(layout, { card: open, searching: found !== null });
    const asked: NamesAsked = { map, view, frame: layout.rest, measure: wide, covered, chosen: pageOf(map, s), hits, numbers: room, memory };
    // The whole map with nothing open always has the names it came with, and on the way there they go to their spots.
    if (s.at === "whole" && !open && !found) {
      if (camera.moving()) {
        const there = namesOf({ ...asked, view: camera.whole(), memory: null }).memory.names;
        asked.memory = memory && { ...memory, names: new Map([...memory.names, ...there]) };
      } else asked.memory = null;
    }
    ({ names, memory } = namesOf(asked));
    drawMap(cx, { map, paths, inks, view, frame: layout.rest, dense, names, chosen: asked.chosen, area: areaOf(map, s), hits: hits && new Set(hits), hover, cross: keys ? middleOf(keeper.room()) : null });
    panels.numbers(names.flatMap((n) => (n.number !== undefined && "area" in n.of ? [n.of.area] : [])), room, lists);
    panels.where(close && !open && !lists && !(layout.folded && found) ? (nearest(map.pages, project(view, layout.rest), ...middleOf(layout.rest), 0.06 * view.k)?.page ?? null) : null);
    ms.push(performance.now() - from);
    if (ms.length > 600) ms.shift();
  }

  // ── The map under the hand ──
  const spots = () => project(camera.view(), keeper.layout().rest);
  const nameAt = ([x, y]: MapSpot, by: "mouse" | "finger") => names.find(({ box: b, number }) => {
    const more = number !== undefined && by === "finger" ? 13 : 2;
    return x >= b[0] - more && x <= b[2] + more && y >= b[1] - more && y <= b[3] + more;
  });
  function tap(at: MapSpot, by: "mouse" | "finger"): void {
    const name = nameAt(at, by)?.of, now = spots(), hit = tapped(map.pages, now, ...at, by), near = hit && hit !== "nearer" ? hit : null;
    const openName = () => {
      if (!name) return false;
      if ("place" in name) act({ do: "place", id: name.place.id });
      else if ("page" in name) act({ do: "page", path: name.page.path, from: "map", quiet: true });
      else act({ do: "area", id: name.area.id, from: "map", quiet: true });
      return true;
    };
    // Far out the names of areas come first, close by the pages.
    if (name && !("page" in name) && now.zoom < 1.6) return void openName();
    if (name && "page" in name && !(near && near.off < (by === "mouse" ? 5 : 10))) return void openName();
    if (hit === "nearer") return act({ do: "nearer", spot: now.spot(...at), at });
    if (near) return act({ do: "page", path: near.page.path, from: "map", quiet: true });
    if (!openName() && keeper.state().open) act({ do: "close" });
  }
  function point(at: MapSpot | null): void {
    const name = at && nameAt(at, "mouse"), over = name ? ("page" in name.of ? name.of.page : null) : ((at && nearest(map.pages, spots(), ...at, 7)?.page) ?? null);
    canvas.classList.toggle("pm-over", !!(name || over));
    if (over === hover) return;
    hover = over;
    draw();
  }
  /** Moved by hand. */
  const moves = <A extends unknown[]>(move: (...a: A) => void) => (...a: A) => {
    move(...a);
    draw();
  };
  const byHand = { press: moves(keeper.press), release: moves(keeper.release), drag: moves(keeper.drag), zoom: moves(keeper.zoom), push: moves(keeper.push), zoomTo: moves(keeper.zoomTo) };
  listenToHands(canvas, root, {
    ...byHand, tap, point,
    press() {
      keys = false;
      byHand.press();
    },
    twice(at) {
      if (nameAt(at, "mouse") || nearest(map.pages, spots(), ...at, 8)) return;
      byHand.zoomTo(2, at);
    },
  });

  // ── The keys ──
  const ARROWS: Record<string, MapSpot> = { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] };
  canvas.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const arrow = ARROWS[e.key], was = keys;
    keys = true;
    if (arrow) byHand.drag(...arrow);
    else if (e.key === "+" || e.key === "=") byHand.zoomTo(1.4);
    else if (e.key === "-") byHand.zoomTo(1 / 1.4);
    else if (e.key === "0") act({ do: "whole" });
    else if (e.key === "Enter") {
      const near = nearest(map.pages, spots(), ...middleOf(keeper.room()), 400);
      if (near) act({ do: "page", path: near.page.path, from: "map" });
    } else {
      keys = was;
      return;
    }
    e.preventDefault();
  });
  canvas.addEventListener("blur", () => {
    keys = false;
    draw();
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    const s = keeper.state();
    if (!s.open && !s.find && !listsShown(s, keeper.layout().folded)) return;
    act({ do: "escape" });
    e.preventDefault();
  });

  // ── The search, the lists and the buttons ──
  box.addEventListener("input", () => act({ do: "type", text: box.value }));
  box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const found = foundIn(map, keeper.state()), area = found?.areas[0], page = found?.pages[0];
    if (e.key === "ArrowDown" && !hitList.hidden) hitList.querySelector("button")?.focus();
    else if (e.key === "Enter" && area) act({ do: "area", id: area.id, from: "box" });
    else if (e.key === "Enter" && page) act({ do: "page", path: page.path, from: "box", near: true });
    else return;
    e.preventDefault();
  });
  hitList.addEventListener("keydown", (e) => {
    const row = (e.target as Element).closest("li"), down = e.key === "ArrowDown";
    if (!row || (!down && e.key !== "ArrowUp")) return;
    ((down ? row.nextElementSibling : row.previousElementSibling)?.querySelector("button") ?? (down ? null : box))?.focus();
    e.preventDefault();
  });
  root.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button, a[data-read]");
    if (!b) return;
    const { page, area, key = "", tab, zoom } = b.dataset, place = key.split(":")[0];
    if (b.dataset.read) return opensInReader(b.dataset.read);
    if (page) act({ do: "page", path: page, from: key, near: place === "new" || place === "hits" });
    else if (area) act({ do: "area", id: area, from: key });
    else if (tab === "new" || tab === "areas") act({ do: "list", list: tab });
    else if (zoom) zoom === "0" ? act({ do: "whole" }) : byHand.zoomTo(Number(zoom));
    else if (key === "lists") act({ do: "lists" });
    else if (b.hasAttribute("data-close")) act({ do: "close" });
    else if (b.hasAttribute("data-all")) act({ do: "all" });
    else if (b.id === "mapInside") searchInside(keeper.state().find.trim());
  });
  root.addEventListener("auxclick", (e) => {
    const path = (e.target as Element).closest<HTMLElement>("a[data-read]")?.dataset.read;
    if (path && e.button === 1) opensInReader(path);
  });
  function opensInReader(path: string): void {
    read.add(path);
    keeper.flush();
    // After the press: a link that is drawn again under it leads nowhere.
    setTimeout(redraw);
  }
  /** What one has read may have changed. */
  function redraw(): void {
    const had = panels.focused();
    panels.show(keeper.state(), keeper.layout());
    panels.focus({ had, go: null, back: null });
  }
  root.addEventListener("toggle", (e) => {
    const { open } = e.target as HTMLDetailsElement;
    if (open === keeper.state().fold) return;
    act({ do: "fold", open });
  }, true);
  // A slide that is gone leaves no hole.
  root.addEventListener("error", (e) => {
    if ((e.target as Element).tagName !== "IMG") return;
    (e.target as Element).remove();
    cover();
  }, true);
  root.addEventListener("scroll", () => {
    keeper.touched();
    wake();
  }, true);

  // ── The start ──
  const kept = () => history.state as Partial<Kept> | null;
  el("mapLead").textContent = `${pagesText(map.pages.length)} in ${wiki ? `the ${wiki} wiki` : "this wiki"}, ${map.answer.newCount.toLocaleString("en")} of them new.`;
  el("mapWaiting").textContent = waitingText(map.answer.waiting);
  el("mapMade").textContent = madeText(map);
  root.classList.add("pm-ready");
  el("mapSaid").hidden = true;
  readInks();
  keeper.start(location.hash, kept());
  paint();
  window.__pageMap = {
    names: () => names, view: camera.view, frame: () => keeper.layout().rest, room: keeper.room, state: keeper.state, moving: camera.moving, whole: camera.whole, ms, map,
    look: (v) => {
      camera.stand(v);
      keeper.drag(0, 0);
      paint();
      wake();
    },
  };
  addEventListener("popstate", () => {
    keeper.back(location.hash, kept());
    draw();
  });
  addEventListener("pagehide", keeper.flush);
  addEventListener("pageshow", (e) => (e as PageTransitionEvent).persisted && redraw());

  let sized = `${canvas.clientWidth} ${canvas.clientHeight}`;
  const resize = (always = false) => {
    const now = `${canvas.clientWidth} ${canvas.clientHeight}`;
    if (!canvas.clientWidth || !canvas.clientHeight || (!always && now === sized)) return;
    sized = now;
    keeper.size(measure());
    // At once: a canvas with a new size is empty.
    paint();
    wake();
  };
  new ResizeObserver(() => resize()).observe(canvas);
  coarse.addEventListener("change", () => resize(true));
  // Another screen, or the browser's own zoom, with the window as large as before.
  (function watchPixels() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
      resize(true);
      watchPixels();
    }, { once: true });
  })();
  new MutationObserver(readInks).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readInks);

  if (openingCounts({ driven: navigator.webdriver, search: location.search, tab: () => sessionStorage })) {
    const body: PageMapOpened = { wiki };
    void fetch(PAGE_MAP_OPENED_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  }
}

void start();
