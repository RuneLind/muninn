/**
 * The map's page in the browser (`/wiki/map`): it asks for the map, joins the
 * parts beside it, and turns what one does into events. What is looked at is in
 * `map-state.ts`, where the map stands in `map-camera.ts`, and `map-keeper.ts`
 * is the only place where they change.
 */
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH, type MapSpot, type PageMapAnswer, type PageMapOpened } from "../../../wiki/work-map/page-map-types.ts";
import { withWikiParam } from "../components/wiki-param.ts";
import type { Kept } from "./map-address.ts";
import { askWhileReading } from "./map-ask.ts";
import { askForCards } from "./map-late.ts";
import { openingCounts, sendOpening } from "../components/count-opening.ts";
import { areaInks, drawMap, freshInks, mapPaths, type MapInks } from "./map-draw.ts";
import { listenToHands } from "./map-fingers.ts";
import { isComposed, isForMap } from "./map-focus.ts";
import { underHand, type By, type Press } from "./map-hand.ts";
import { createKeeper, type Keeper } from "./map-keeper.ts";
import { layoutOf, middleOf, type Frame, type Layout } from "./map-layout.ts";
import { madeText, pagesText, waitingText } from "./map-lists.ts";
import { mapModel, type Box, type MapModel, type MapPage } from "./map-model.ts";
import { SANS, type DrawnName } from "./map-names.ts";
import { el, mapPanels, searchInside } from "./map-panels.ts";
import { createPictures, type Shown } from "./map-picture.ts";
import { readPages } from "./map-read.ts";
import { usedLast, watchUse } from "./map-used.ts";
import { areaOf, foundIn, pageOf, type MapEvent, type MapState } from "./map-state.ts";
import { nearest, project, type View } from "./map-view.ts";

declare global {
  interface Window {
    /** The page asks for the map before this script has come. */
    __PAGE_MAP__?: { wiki: string; asked: Promise<Response> };
    /** For the page's tests: what is drawn, and a way to stand anywhere. */
    __pageMap?: { names(): readonly DrawnName[]; view(): View; frame(): Frame; room(): Frame; state(): MapState; moving(): boolean; look(view: View): void; whole(): View; ms: number[]; map: MapModel };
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
  watchUse(window, el("map"), (history.state as Partial<Kept> | null)?.used ?? (matchMedia("(pointer: coarse)").matches ? "finger" : "mouse"));
  let answer: PageMapAnswer;
  try {
    answer = await askWhileReading<PageMapAnswer>(asked, () => fetch(withWikiParam(PAGE_MAP_PATH, wiki)), { reading: () => (el("mapSaid").textContent = "The wiki is being read. The map comes by itself in a moment.") });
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

/** Whatever throws, the page says so in its own words. */
const said = <A extends unknown[]>(does: (...a: A) => void) => (...a: A): void => {
  try {
    does(...a);
  } catch (err) {
    failed(err);
  }
};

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
  const late = askForCards((page, signal) => fetch(withWikiParam(`${PAGE_MAP_CARD_PATH}?relPath=${encodeURIComponent(page.path)}`, wiki), { signal }), said((what) => {
    panels.late(what);
    cover();
  }));

  // ── The state ──
  const keeper: Keeper = createKeeper(map, measure(), {
    now: () => performance.now(),
    calm: () => calm.matches || document.hidden,
    show() {
      const s = keeper.state();
      panels.show(s, keeper.layout());
      late.open(pageOf(map, s));
      cover();
    },
    draw: () => draw(),
    sideHigh: () => el("mapSide").offsetHeight,
    focused: panels.focused,
    used: () => usedLast(root),
    focus: panels.focus,
    scrolls: panels.scrolls,
    scrollTo: panels.scrollTo,
    push: (address, kept) => history.pushState(kept, "", address || location.pathname + location.search),
    replace: (address, kept) => history.replaceState(kept, "", address || location.pathname + location.search),
  });
  const { camera } = keeper;
  const act = said((e: MapEvent) => {
    keeper.act(e);
    draw();
  });

  // ── One picture ──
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
  const ms: number[] = [];
  let pictures = createPictures(map, keeper, wide);
  let names: Shown["names"] = [], hover: MapPage | null = null, keys = false, frame = 0, stale = true;
  function draw(): void {
    stale = true;
    wake();
  }
  const wake = () => void (frame ||= requestAnimationFrame(step));
  const step = said(() => {
    frame = 0;
    // What moves the map says itself that the picture is stale.
    const more = keeper.tick(performance.now());
    if (stale) paint();
    if (more) wake();
  });
  /** What lies over the map, so that no name runs in under it. */
  function cover(): void {
    covered = panels.covered();
    draw();
  }
  function paint(): void {
    stale = false;
    const from = performance.now(), s = keeper.state(), layout = keeper.layout(), now = pictures.next(covered), { view, hits } = now;
    names = now.names;
    drawMap(cx, { map, paths, inks, view, frame: layout.rest, dense, names, chosen: now.chosen, area: areaOf(map, s), hits: hits && new Set(hits), hover, covered, cross: keys ? middleOf(keeper.room()) : null });
    panels.numbers(names.flatMap((n) => (n.number !== undefined && "area" in n.of ? [n.of.area] : [])), now.numbers, now.lists, (size, text) => wide(`${size}px ${SANS}`, text));
    panels.where(now.where ? (nearest(map.pages, project(view, layout.rest), ...middleOf(layout.rest), 0.06 * view.k)?.page ?? null) : null);
    ms.push(performance.now() - from);
    if (ms.length > 600) ms.shift();
  }

  // ── The map under the hand ──
  const spots = () => project(camera.view(), keeper.layout().rest);
  const under = (at: MapSpot, by: By) => underHand(map.pages, names, spots(), at, by);
  function tap(at: MapSpot, by: By): Press["did"] {
    const what = under(at, by), { open } = keeper.state();
    if (what === "nearer") act({ do: "nearer", spot: spots().spot(...at), at });
    else if (!what) byHand.beside();
    else if ("page" in what) act({ do: "page", path: what.page.path, from: "map", quiet: true });
    else if ("place" in what) act({ do: "place", id: what.place.id });
    else act({ do: "area", id: what.area.id, from: "map", quiet: true });
    return what ? "opened" : open && !keeper.state().open ? "closed" : null;
  }
  function point(at: MapSpot | null): void {
    const what = at && under(at, "mouse"), over = what && what !== "nearer" && "page" in what ? what.page : null;
    canvas.classList.toggle("pm-over", !!what);
    if (over === hover) return;
    hover = over;
    draw();
  }
  /** Moved by hand: the time has to go on, also when the map stays. */
  const moves = <A extends unknown[]>(move: (...a: A) => void) => said((...a: A) => {
    move(...a);
    wake();
  });
  const byHand = { press: moves(keeper.press), release: moves(keeper.release), drag: moves(keeper.drag), zoom: moves(keeper.zoom), nudge: moves(keeper.nudge), push: moves(keeper.push), zoomTo: moves(keeper.zoomTo), beside: moves(keeper.beside) };
  listenToHands(canvas, root, {
    ...byHand, tap, point,
    press() {
      if (keys) draw();
      keys = false;
      byHand.press();
    },
    twice: (at) => byHand.zoomTo(2, at),
  });

  // ── The keys ──
  const ARROWS: Record<string, MapSpot> = { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] };
  canvas.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const arrow = ARROWS[e.key], was = keys;
    keys = true;
    if (!was) draw();
    if (arrow) byHand.nudge(...arrow);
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
  // The page hears it, for after a press on plain text nothing has the focus. First of all, while an open menu of the header, which takes it, is still open.
  window.addEventListener("keydown", (e) => {
    if (!isForMap(e, panels.focused(), keeper.state(), keeper.layout().folded, document)) return;
    act({ do: "escape" });
    e.preventDefault();
  }, true);

  // ── The search, the lists and the buttons ──
  box.addEventListener("input", () => act({ do: "type", text: box.value }));
  box.addEventListener("keydown", (e) => {
    // At Escape the browser itself would empty the whole search.
    if (isComposed(e)) return void (e.key === "Escape" && e.preventDefault());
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
    if (b.dataset.read) {
      // An iPhone does not say `beforeunload`.
      if (!(e.metaKey || e.ctrlKey || e.shiftKey)) late.leave();
      return opensInReader(b.dataset.read);
    }
    if (page) act({ do: "page", path: page, from: key, near: place === "new" || place === "hits" });
    else if (area) act({ do: "area", id: area, from: key });
    else if (tab === "new" || tab === "areas") act({ do: "list", list: tab });
    else if (zoom) zoom === "0" ? act({ do: "whole" }) : byHand.zoomTo(Number(zoom));
    else if (key === "lists") act({ do: "lists" });
    else if (b.hasAttribute("data-close")) act({ do: "close" });
    else if (b.hasAttribute("data-all")) act({ do: "all" });
    else if (b.hasAttribute("data-again")) late.again();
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
  const redraw = said(() => {
    const had = panels.focused();
    panels.show(keeper.state(), keeper.layout());
    panels.focus({ had, go: null, back: null });
  });
  root.addEventListener("toggle", (e) => {
    const { open } = e.target as HTMLDetailsElement;
    if (open === keeper.state().fold) return;
    act({ do: "fold", open });
  }, true);
  for (const how of ["load", "error"]) root.addEventListener(how, (e) => {
    if ((e.target as Element).tagName !== "IMG") return;
    panels.picture(e.target as Element, how === "load");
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
    names: () => names, view: camera.view, frame: () => keeper.layout().rest, room: keeper.room, state: keeper.state, moving: () => !keeper.rests(), whole: camera.whole, ms, map,
    look: (v) => {
      keeper.press();
      camera.stand(v);
      keeper.release();
      keeper.tick(performance.now());
      // At once and with no picture before it, as an address does.
      pictures = createPictures(map, keeper, wide);
      paint();
      wake();
    },
  };
  addEventListener("popstate", said(() => {
    keeper.back(location.hash, kept());
    draw();
  }));
  addEventListener("pagehide", keeper.flush);
  addEventListener("beforeunload", late.leave);
  addEventListener("pageshow", said((e) => {
    if (!(e as PageTransitionEvent).persisted) return;
    redraw();
    // The card may have lost its question when the page was left.
    late.open(null);
    late.open(pageOf(map, keeper.state()));
  }));

  let sized = `${canvas.clientWidth} ${canvas.clientHeight}`;
  const resize = said((always: boolean) => {
    const now = `${canvas.clientWidth} ${canvas.clientHeight}`;
    if (!canvas.clientWidth || !canvas.clientHeight || (!always && now === sized)) return;
    sized = now;
    keeper.size(measure());
    // At once: a canvas with a new size is empty.
    paint();
    wake();
  });
  new ResizeObserver(() => resize(false)).observe(canvas);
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

  if (openingCounts()) sendOpening(PAGE_MAP_OPENED_PATH, { wiki } satisfies PageMapOpened);
}

void start();
