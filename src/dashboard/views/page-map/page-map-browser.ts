/**
 * The map's page in the browser (`/wiki/map`): it draws on the canvas, listens,
 * and keeps the address. What it shows and where is worked out in the files
 * beside it, which need no browser.
 */
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH, type MapSpot, type PageMapAnswer, type PageMapCard, type PageMapOpened } from "../../../wiki/work-map/page-map-types.ts";
import { withWikiParam } from "../components/wiki-param.ts";
import { isWhole, readAddress, writeAddress, type Looking } from "./map-address.ts";
import { askWhileReading } from "./map-ask.ts";
import { openingCounts } from "./map-count.ts";
import { areaInks, drawMap, freshInks, mapPaths, type MapInks } from "./map-draw.ts";
import { findPages, isSearch } from "./map-find.ts";
import * as html from "./map-lists.ts";
import { boxOfSpots, mapModel, pathKey, type Box, type MapArea, type MapPage, type MapPlace } from "./map-model.ts";
import { namesOf, type DrawnName } from "./map-names.ts";
import { between, cardBelow, fit, hold, isPhone, limitZoom, middleOf, nearest, pad, project, restingFrame, tapped, UNIT, viewWith, wholeMap, zoomAt, type Frame, type View } from "./map-view.ts";

declare global {
  interface Window {
    /** The page asks for the map before this script has come. */
    __PAGE_MAP__?: { wiki: string; asked: Promise<Response> };
    /** For the page's tests: what is drawn, and a way to stand anywhere. */
    __pageMap?: { names(): DrawnName[]; view(): View; frame(): Frame; look(view: View): void; whole(): View; ms: number[]; map: ReturnType<typeof mapModel> };
  }
}

const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** A click or a tap moves less than this. */
const STILL = { mouse: 4, touch: 10 };
/** The card waits this long for its first lines and picture, so that they do not push it down later. */
const CARD_WAITS_MS = 150;
/** The map moves to the hits when the typing rests, and the address is written when the map does. */
const TYPING_RESTS_MS = 350, ADDRESS_RESTS_MS = 250;
const CLOSE_LOOK = 3 * UNIT;

async function start(): Promise<void> {
  const { wiki, asked } = window.__PAGE_MAP__!;
  const said = el("mapSaid");
  let answer: PageMapAnswer;
  try {
    answer = await askWhileReading<PageMapAnswer>(asked, () => fetch(withWikiParam(PAGE_MAP_PATH, wiki)), () => (said.textContent = "The wiki is being read. The map comes by itself in a moment."));
  } catch (err) {
    said.textContent = `${(err instanceof Error && err.message) || "The map did not come."} `;
    const again = document.createElement("button");
    again.className = "pm-btn";
    again.textContent = "Try again";
    again.onclick = () => location.reload();
    said.append(again);
    return;
  }
  said.remove();
  run(mapModel(answer), wiki);
}

function run(map: ReturnType<typeof mapModel>, wiki: string): void {
  const root = el("map"), canvas = el<HTMLCanvasElement>("mapCanvas"), cx = canvas.getContext("2d")!;
  const side = el("mapSide"), card = el("mapCard"), box = el<HTMLInputElement>("mapFind"), hitList = el("mapHits"), list = el("mapList"), listsButton = el("mapLists"), numbers = el("mapNumbers"), where = el("mapWhere");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const paths = mapPaths(map);

  // What one looks at. All that is shown comes from these.
  let view: View = { x: 0, y: 0, k: 1 };
  let page: MapPage | null = null, area: MapArea | null = null, find = "", hits: MapPage[] | null = null;
  let tab: Looking["list"] = "new", listsOpen = false, allHits = false;
  let hover: MapPage | null = null, keys = false;

  let frame: Frame = restingFrame(1, 1), whole: View = view, dense = 1, inks: MapInks;
  let names: DrawnName[] = [], panels: Box[] = [];
  const ms: number[] = [];

  // ── The size and the colours ──
  const phone = () => isPhone(frame.w);
  function measureSize(): void {
    const r = canvas.getBoundingClientRect(), wasWhole = isWhole(view, whole);
    if (!r.width || !r.height) return;
    frame = restingFrame(r.width, r.height);
    dense = Math.min(2.5, devicePixelRatio || 1);
    canvas.width = Math.round(r.width * dense);
    canvas.height = Math.round(r.height * dense);
    whole = wholeMap(map.reach, frame);
    if (wasWhole) view = whole;
    measurePanels();
  }
  /** What lies over the map, so that no name runs in under it. */
  function measurePanels(): void {
    const o = canvas.getBoundingClientRect();
    panels = [...root.querySelectorAll<HTMLElement>("[data-over]")].flatMap((e): Box[] => {
      const r = e.getBoundingClientRect();
      return r.width && r.height ? [[r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top]] : [];
    });
    // The line that says where one is changes its length with every step, so it has a fixed place.
    const [x, y] = phone() ? [8, frame.top] : [frame.left, 16];
    if (view.k > PLACE_LINE_FROM && !cardOpen()) panels.push([x, y, Math.min(frame.w - 8, x + 340), y + 32]);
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
    el("mapInks").textContent = inks.areas.map((a, i) => `.pm-area-${i}{background:${a.mark}}`).join("");
    draw();
  }

  // ── One picture ──
  let asked = 0;
  const draw = () => void (asked ||= requestAnimationFrame(paint));
  const widths = new Map<string, number>();
  const measure = (font: string, text: string) => {
    const key = `${font}\n${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      cx.font = font;
      widths.set(key, (w = cx.measureText(text).width));
    }
    return w;
  };
  let wasClose = false;
  function paint(): void {
    cancelAnimationFrame(asked);
    asked = 0;
    const from = performance.now(), close = view.k > PLACE_LINE_FROM;
    if (close !== wasClose) {
      wasClose = close;
      measurePanels();
    }
    names = namesOf({ map, view, frame, measure, covered: panels, chosen: page, hits, cardOpen: cardOpen(), before: new Map(names.map((n) => [n.key, n])) });
    drawMap(cx, { map, paths, inks, view, frame, dense, names, chosen: page, area, hits: hits && new Set(hits), hover, cross: keys });
    sayNumbers();
    sayWhere();
    ms.push(performance.now() - from);
    if (ms.length > 600) ms.shift();
  }
  const put = (e: HTMLElement, text: string) => {
    if (e.dataset.html !== text) {
      e.dataset.html = text;
      e.innerHTML = text;
    }
  };
  function sayNumbers(): void {
    const some = names.flatMap((n) => (n.number !== undefined && "area" in n.of ? [{ area: n.of.area, number: n.number }] : []));
    put(numbers, html.numbersHtml(some));
    numbers.hidden = !some.length || listsOpen;
  }
  function sayWhere(): void {
    where.hidden = view.k <= PLACE_LINE_FROM || cardOpen() || listsOpen || (phone() && hits !== null);
    if (where.hidden) return;
    const near = nearest(map.pages, project(view, frame), ...middleOf(frame), 0.06 * view.k)?.page;
    where.hidden = !near;
    if (near) put(where, html.whereHtml(near.inArea, near.inPlace, false));
  }

  // ── Moving ──
  let flying = 0, goal: View | null = null;
  const halt = () => {
    cancelAnimationFrame(flying);
    goal = null;
  };
  function move(to: View): void {
    view = hold(to, map.reach);
    draw();
    keepAddress();
  }
  function fly(wanted: View, time = 700): void {
    halt();
    const to = { ...wanted, k: limitZoom(wanted.k, whole) };
    if (calm.matches || document.hidden) return move(to);
    const from = view, began = performance.now();
    goal = to;
    keepAddress();
    const step = (now: number) => {
      const u = Math.min(1, Math.max(0, now - began) / time);
      view = between(from, to, u, frame.w);
      paint();
      if (u < 1) flying = requestAnimationFrame(step);
      else goal = null;
    };
    flying = requestAnimationFrame(step);
  }
  const zoom = (factor: number, at: MapSpot = middleOf(frame)) => {
    halt();
    move(zoomAt(view, frame, factor, at, map.reach, whole));
  };

  /** What is left of the map beside the open card, or under the search on a phone. */
  function room(): Frame {
    const cardHigh = cardOpen() ? card.offsetHeight + 24 : 0;
    if (phone()) return { ...frame, top: Math.min(frame.h * 0.55, side.offsetHeight + 24), bottom: Math.max(72, cardHigh) };
    return cardHigh ? (cardBelow(frame.w) ? { ...frame, bottom: cardHigh } : { ...frame, right: card.offsetWidth + 36 }) : frame;
  }

  // ── What one chooses. Each choice is a step that Back takes away ──
  const cardOpen = () => (page !== null || area !== null) && !(phone() && listsOpen);
  /** What the card tells of now: until it has the new page's text it is away, or it would show the last one's. */
  let answered: PageMapCard | null = null, filled: MapPage | MapArea | null = null, from: HTMLElement | null = null;

  /** Bring lists, card and map in line with what is looked at. */
  function show(): void {
    const searching = hits !== null, open = cardOpen();
    side.classList.toggle("pm-open", listsOpen);
    listsButton.setAttribute("aria-expanded", String(listsOpen));
    listsButton.textContent = listsOpen ? "Close" : "Lists";
    el("mapHitsSaid").hidden = !searching;
    if (hits) {
      el("mapHitsSaid").textContent = html.hitsText(hits);
      put(hitList, html.hitsHtml(hits, allHits));
    }
    hitList.hidden = !hits?.length || (phone() && open);
    el("mapMore").hidden = !!hits?.length;
    for (const b of root.querySelectorAll<HTMLElement>("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
    put(list, tab === "new" ? html.newListHtml(map) : html.areaListHtml(map, null));
    for (const b of list.querySelectorAll<HTMLElement>("button[data-area]")) b.setAttribute("aria-pressed", String(b.dataset.area === area?.id));
    card.hidden = !open || filled !== (page ?? area);
    measurePanels();
    draw();
  }
  function fillCard(): void {
    filled = page ?? area;
    card.innerHTML = page ? html.pageCardHtml(map, page, answered) : area ? html.areaCardHtml(map, area) : "";
    card.setAttribute("aria-label", page ? "The page" : "The area");
  }

  async function openPage(to: MapPage, o: { focus?: boolean; near?: boolean; still?: boolean } = {}): Promise<void> {
    page = to;
    area = null;
    answered = null;
    listsOpen = false;
    const ask = () => fetch(withWikiParam(`${PAGE_MAP_CARD_PATH}?relPath=${encodeURIComponent(to.path)}`, wiki));
    const more = askWhileReading<PageMapCard>(ask(), ask).catch(() => null);
    draw();
    answered = await Promise.race([more, new Promise<null>((r) => setTimeout(r, CARD_WAITS_MS, null))]);
    if (page !== to) return;
    fillCard();
    card.scrollTop = 0;
    show();
    if (!o.still) bringInSight(to, o.near === true);
    if (o.focus) card.querySelector("h2")!.focus({ preventScroll: true });
    if (answered) return;
    const late = await more;
    // A card one already reads or uses is not drawn again under the hand.
    if (late && page === to && !card.contains(document.activeElement) && !card.scrollTop) {
      answered = late;
      fillCard();
      measurePanels();
    }
  }
  function bringInSight(to: MapPage, near: boolean): void {
    const r = room(), at = project(view, frame), [x, y] = [at.x(to.at), at.y(to.at)];
    const seen = x > r.left + 20 && x < r.w - r.right - 40 && y > r.top + 10 && y < r.h - r.bottom - 20;
    if (near ? view.k < CLOSE_LOOK || !seen : !seen) fly(viewWith(to.at, middleOf(r), near ? Math.max(view.k, CLOSE_LOOK) : view.k, frame), near ? 700 : 450);
  }
  function openArea(to: MapArea, o: { focus?: boolean; still?: boolean } = {}): void {
    area = to;
    page = null;
    listsOpen = false;
    if (hits) setFind("");
    fillCard();
    card.scrollTop = 0;
    show();
    if (!o.still) fly(fit(pad(to.reach, 0.02), frame, room(), 3));
    if (o.focus) card.querySelector("h2")!.focus({ preventScroll: true });
  }
  function openPlace(to: MapPlace): void {
    choose();
    fly(fit(pad(boxOfSpots(to.pages.map((p) => p.at)), 0.02), frame, room(), 4));
  }
  function close(): void {
    const back = from?.isConnected ? from : canvas, had = card.contains(document.activeElement);
    page = area = null;
    show();
    keepAddress();
    if (had) back.focus({ preventScroll: true });
  }
  function setFind(text: string): void {
    find = isSearch(text) ? text.trim() : "";
    allHits = false;
    hits = find ? findPages(map, find) : null;
    if (box.value.trim() !== text.trim()) box.value = text;
  }
  const pageOf = (path: string | null | undefined) => (path ? (map.byPath.get(pathKey(path)) ?? null) : null);
  const areaOf = (id: string | null | undefined) => map.areas.find((a) => a.id === id) ?? null;

  /** A press on a page or an area in one of the lists, the card or the numbers. */
  function pressed(e: Event, near: boolean): void {
    const b = (e.target as Element).closest<HTMLElement>("button");
    if (!b) return;
    const p = pageOf(b.dataset.page), a = areaOf(b.dataset.area);
    if (!p && !a) return;
    if (!card.contains(b)) from = b;
    clearTimeout(typing);
    choose();
    if (p) void openPage(p, { focus: true, near });
    else if (a === area) close();
    else openArea(a!, { focus: true });
  }

  // ── The address ──
  let resting: ReturnType<typeof setTimeout> | undefined, fresh = false;
  const address = () => {
    const v = goal ?? view;
    return writeAddress({ view: isWhole(v, whole) ? null : v, page: page?.path ?? null, area: area?.id ?? null, find, list: tab });
  };
  function writeNow(): void {
    clearTimeout(resting);
    resting = undefined;
    const now = address(), step = fresh;
    fresh = false;
    if (now !== location.hash) history[step ? "pushState" : "replaceState"](null, "", now || location.pathname + location.search);
  }
  function keepAddress(): void {
    clearTimeout(resting);
    resting = setTimeout(writeNow, ADDRESS_RESTS_MS);
  }
  /** What is on the screen is kept as it is, and what comes next gets a step of its own. */
  function choose(): void {
    writeNow();
    fresh = true;
    // Written when the press is done with, or a quick Back would take away the step before it too.
    queueMicrotask(writeNow);
  }
  function readNow(): void {
    halt();
    clearTimeout(resting);
    clearTimeout(typing);
    fresh = false;
    const l = readAddress(location.hash), p = pageOf(l.page), a = areaOf(l.area);
    page = area = null;
    listsOpen = false;
    tab = l.list;
    box.value = "";
    setFind(l.find);
    view = l.view ? hold({ ...l.view, k: limitZoom(l.view.k, whole) }, map.reach) : whole;
    if (p) {
      if (!l.view) view = viewWith(p.at, middleOf(frame), CLOSE_LOOK, frame);
      void openPage(p, { still: l.view !== null });
    } else if (a) openArea(a, { still: l.view !== null });
    show();
  }
  addEventListener("popstate", readNow);
  addEventListener("pagehide", () => resting !== undefined && writeNow());

  // ── The pointer and the fingers ──
  const fingers = new Map<number, MapSpot>();
  let moved = 0, pinch: { apart: number; middle: MapSpot } | null = null, speed: MapSpot = [0, 0], last = 0;
  const pointOf = (e: { clientX: number; clientY: number }): MapSpot => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const nameAt = ([x, y]: MapSpot) => names.find(({ box: b }) => x >= b[0] - 2 && x <= b[2] + 2 && y >= b[1] - 2 && y <= b[3] + 2);
  const drag = (dx: number, dy: number) => move({ x: view.x - dx / view.k, y: view.y + dy / view.k, k: view.k });

  /** How far apart two fingers are, and what is between them. */
  const grip = () => {
    if (fingers.size !== 2) return null;
    const [a, b] = [...fingers.values()] as [MapSpot, MapSpot];
    return { apart: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as MapSpot };
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    halt();
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, pointOf(e));
    moved = fingers.size > 1 ? Infinity : 0;
    pinch = grip();
    speed = [0, 0];
    keys = false;
    canvas.classList.add("pm-drag");
  });
  canvas.addEventListener("pointermove", (e) => {
    const to = pointOf(e), was = fingers.get(e.pointerId);
    if (!was) {
      if (e.pointerType === "mouse") point(to);
      return;
    }
    fingers.set(e.pointerId, to);
    if (fingers.size === 1) {
      const dx = to[0] - was[0], dy = to[1] - was[1], now = performance.now(), time = Math.max(8, now - last);
      moved += Math.hypot(dx, dy);
      speed = [dx / time, dy / time];
      last = now;
      drag(dx, dy);
    } else {
      const next = grip();
      if (pinch && next) {
        drag(next.middle[0] - pinch.middle[0], next.middle[1] - pinch.middle[1]);
        zoom(next.apart / pinch.apart, next.middle);
      }
      pinch = next;
    }
  });
  const lift = (e: PointerEvent) => {
    const at = fingers.get(e.pointerId);
    if (!fingers.delete(e.pointerId)) return;
    pinch = grip();
    if (fingers.size) return;
    canvas.classList.remove("pm-drag");
    if (!at || e.type === "pointercancel") return;
    const by = e.pointerType === "mouse" ? "mouse" : "finger";
    if (moved < STILL[by === "mouse" ? "mouse" : "touch"]) return press(at, by);
    if (moved !== Infinity && performance.now() - last < 60 && !calm.matches && Math.hypot(...speed) > 0.15) glide();
  };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);
  canvas.addEventListener("pointerleave", () => point(null));
  /** After a quick push it goes on a little by itself. */
  function glide(): void {
    let then = performance.now();
    const step = (now: number) => {
      const time = Math.min(40, now - then);
      then = now;
      view = hold({ x: view.x - (speed[0] * time) / view.k, y: view.y + (speed[1] * time) / view.k, k: view.k }, map.reach);
      speed = [speed[0] * 0.994 ** time, speed[1] * 0.994 ** time];
      paint();
      if (Math.hypot(...speed) > 0.02) flying = requestAnimationFrame(step);
      keepAddress();
    };
    flying = requestAnimationFrame(step);
  }
  function point(at: MapSpot | null): void {
    const name = at && nameAt(at);
    const over = name ? ("page" in name.of ? name.of.page : null) : ((at && nearest(map.pages, project(view, frame), ...at, 7)?.page) ?? null);
    canvas.classList.toggle("pm-over", !!(name || over));
    if (over !== hover) {
      hover = over;
      draw();
    }
  }
  function press(at: MapSpot, by: "mouse" | "finger"): void {
    const name = nameAt(at)?.of, now = project(view, frame), hit = tapped(map.pages, now, ...at, by);
    const near = hit && hit !== "nearer" ? hit : null;
    from = canvas;
    const openName = () => {
      if (!name) return false;
      if ("place" in name) return openPlace(name.place), true;
      choose();
      if ("page" in name) void openPage(name.page);
      else openArea(name.area);
      return true;
    };
    // Far out the names of areas come first, close by the pages.
    if (name && !("page" in name) && view.k < 1.6 * UNIT) return void openName();
    if (name && "page" in name && !(near && near.off < (by === "mouse" ? 5 : 10))) return void openName();
    if (hit === "nearer") {
      choose();
      return fly(viewWith(now.spot(...at), at, view.k * 2.6, frame), 350);
    }
    if (near) {
      choose();
      return void openPage(near.page);
    }
    if (openName() || !cardOpen()) return;
    choose();
    close();
  }
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : e.deltaMode ? 0.05 : 0.0022)), pointOf(e));
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => {
    const at = pointOf(e);
    if (nameAt(at) || nearest(map.pages, project(view, frame), ...at, 8)) return;
    fly(viewWith(project(view, frame).spot(...at), at, view.k * 2, frame), 300);
  });
  // Safari sends a pinch on a trackpad as events of its own, and else it zooms the whole page. With fingers on the glass the pointers have it.
  let scale = 1;
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    root.addEventListener(type, (e) => {
      e.preventDefault();
      const g = e as unknown as { scale: number; clientX: number; clientY: number };
      if (type === "gesturechange" && !fingers.size) zoom(g.scale / scale, pointOf(g));
      scale = type === "gesturechange" ? g.scale : 1;
    });
  }

  // ── The keys ──
  const ARROWS: Record<string, MapSpot> = { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] };
  canvas.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    keys = true;
    if (arrow) {
      halt();
      drag(...arrow);
    } else if (e.key === "+" || e.key === "=") zoom(1.4);
    else if (e.key === "-") zoom(1 / 1.4);
    else if (e.key === "0") showWhole();
    else if (e.key === "Enter") {
      const near = nearest(map.pages, project(view, frame), ...middleOf(frame), 400);
      if (near) {
        from = canvas;
        choose();
        void openPage(near.page, { focus: true });
      }
    } else {
      keys = false;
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
    if (cardOpen()) {
      choose();
      close();
    } else if (find) {
      choose();
      setFind("");
      show();
    } else if (listsOpen) {
      listsOpen = false;
      show();
      listsButton.focus();
    } else return;
    e.preventDefault();
  });

  // ── The search, the lists and the buttons ──
  let typing: ReturnType<typeof setTimeout> | undefined;
  box.addEventListener("input", () => {
    clearTimeout(typing);
    // The first letters are one step for Back, and the rest of the word goes with them.
    if (!find && isSearch(box.value)) choose();
    setFind(box.value);
    page = area = null;
    show();
    keepAddress();
    if (hits?.length) typing = setTimeout(() => hits?.length && fly(fit(pad(boxOfSpots(hits.map((p) => p.at)), 0.03), frame, room(), 3.4), 600), TYPING_RESTS_MS);
  });
  box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" && !hitList.hidden) hitList.querySelector("button")?.focus();
    else if (e.key === "Enter" && hits?.[0]) {
      from = box;
      clearTimeout(typing);
      choose();
      void openPage(hits[0], { focus: true, near: true });
    } else return;
    e.preventDefault();
  });
  hitList.addEventListener("keydown", (e) => {
    const row = (e.target as Element).closest("li"), down = e.key === "ArrowDown";
    if (!row || (!down && e.key !== "ArrowUp")) return;
    ((down ? row.nextElementSibling : row.previousElementSibling)?.querySelector("button") ?? (down ? null : box))?.focus();
    e.preventDefault();
  });
  hitList.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("[data-all]")) return pressed(e, true);
    const at = hitList.children.length - 1;
    allHits = true;
    show();
    hitList.children[at]?.querySelector("button")?.focus();
  });
  list.addEventListener("click", (e) => pressed(e, true));
  numbers.addEventListener("click", (e) => pressed(e, false));
  card.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-close]")) {
      choose();
      close();
    } else pressed(e, false);
  });
  card.addEventListener("toggle", (e) => {
    const all = e.target as HTMLDetailsElement, rows = all.querySelector("ul");
    if (all.open && area && rows && !rows.childElementCount) rows.innerHTML = html.areaPagesHtml(map, area);
  }, true);
  // A slide that is gone leaves no hole.
  card.addEventListener("error", (e) => (e.target as Element).tagName === "IMG" && (e.target as Element).remove(), true);
  root.querySelector(".pm-tabs")!.addEventListener("click", (e) => {
    const to = (e.target as Element).closest<HTMLElement>("[data-tab]")?.dataset.tab;
    if (to !== "new" && to !== "areas") return;
    tab = to;
    show();
    list.scrollTop = 0;
    keepAddress();
  });
  listsButton.addEventListener("click", () => {
    // The lists take the place of what was found.
    if (!listsOpen && hits) {
      choose();
      setFind("");
    }
    listsOpen = !listsOpen;
    show();
  });
  function showWhole(): void {
    choose();
    page = area = null;
    show();
    fly(whole);
  }
  root.querySelector(".pm-zoom")!.addEventListener("click", (e) => {
    const by = (e.target as Element).closest<HTMLElement>("[data-zoom]")?.dataset.zoom;
    if (by === "0") showWhole();
    else if (by) fly({ ...view, k: (goal ?? view).k * Number(by) }, 260);
  });

  // ── The start ──
  el("mapLead").textContent = `${html.pagesText(map.pages.length)} in ${wiki ? `the ${wiki} wiki` : "this wiki"}, ${map.answer.newCount.toLocaleString("en")} of them new.`;
  el("mapWaiting").textContent = html.waitingText(map.answer.waiting);
  el("mapMade").textContent = html.madeText(map);
  measureSize();
  view = whole;
  readInks();
  readNow();
  root.classList.add("pm-ready");
  window.__pageMap = {
    names: () => names, view: () => view, frame: () => frame, whole: () => whole, ms, map,
    look: (v) => {
      halt();
      view = v;
      paint();
    },
  };
  paint();
  new ResizeObserver(() => {
    measureSize();
    show();
    paint();
  }).observe(canvas);
  new MutationObserver(readInks).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readInks);

  if (openingCounts({ driven: navigator.webdriver, search: location.search, tab: () => sessionStorage })) {
    const body: PageMapOpened = { wiki };
    void fetch(PAGE_MAP_OPENED_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  }
}

/** Close enough that the names of the areas are gone: then a line says where one is. */
const PLACE_LINE_FROM = 2.7 * UNIT;

void start();
