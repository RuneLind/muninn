/// <reference lib="dom" />
/**
 * The river of work (`/plans/river`): all plans over time, one stream for each
 * kind of work. The data comes from `GET /api/plans/river`; what the words are is
 * in `src/plans/river-view.ts` and where things lie in `src/plans/river-layout.ts`,
 * both without a DOM. This file draws, listens, and keeps the reader's place.
 *
 * What the reader has chosen stands in the address, and where they were in the
 * history entry, so Back from a plan gives the same picture at the same place.
 */

import { escHtml } from "./escape.ts";
import { openingCounts } from "./count-opening.ts";
import type { RiverPayload, RiverPlan } from "../../../plans/river-types.ts";
import { layoutRiver, mergedBars, nearestLine, nextLine, type RiverBand, type RiverLine, type RiverPicture } from "../../../plans/river-layout.ts";
import {
  count, dayText, firstDay, headline, hits, hitsTitle, isLit, lastWork, matches, mergedIn, monthText, readChoice, sameSpan, shortDay,
  shortNames, stateLine, stateShort, STILL_WEEKS, streamLine, stretches, workIn, writeChoice, type RiverChoice,
} from "../../../plans/river-view.ts";

/** What the history entry keeps beside the address. */
interface Place { y: number; at: string | null; all: boolean }

const LIST_WIDE = 12, LIST_PHONE = 8;
const NAME_FONT = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Widths of names in the letters they are drawn with, measured once each. */
function measurer(): (t: string) => number {
  const ctx = document.createElement("canvas").getContext("2d"), seen = new Map<string, number>();
  if (ctx) ctx.font = NAME_FONT;
  return (t) => {
    let w = seen.get(t);
    if (w === undefined) seen.set(t, (w = ctx ? ctx.measureText(t).width + 2 : t.length * 7));
    return w;
  };
}

export async function startRiver(fetchData: () => Promise<RiverPayload> = loadRiver): Promise<void> {
  // A tester's `?count=off` holds for the tab, also when the tab goes on to the board.
  openingCounts();
  const say = el("rvSay");
  try {
    const data = await fetchData();
    say.hidden = true;
    mountRiver(data);
  } catch (err) {
    say.innerHTML = `The plans could not be read: ${escHtml(err instanceof Error ? err.message : String(err))}. <button type="button" class="rv-btn" id="rvAgain">Try again</button>`;
    el("rvAgain").onclick = () => { say.textContent = "Reading the plans …"; void startRiver(fetchData); };
  }
}

async function loadRiver(): Promise<RiverPayload> {
  const res = await fetch("/api/plans/river");
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  return (await res.json()) as RiverPayload;
}

export function mountRiver(data: RiverPayload): void {
  const { plans, today } = data, by = new Map(plans.map((p) => [p.slug, p])), names = shortNames(plans);
  const first = firstDay(data), spans = stretches(today, first), measure = measurer();
  const streamName = (key: string | null) => data.streams.find((s) => s.key === key)?.name ?? null;
  const fig = el("rvFig"), find = el<HTMLInputElement>("rvFind"), list = el("rvHits"), when = el("rvWhen");
  const nameOf = (p: RiverPlan) => names.get(p.slug) ?? p.title;

  const kept = (history.state as { river?: Place } | null)?.river ?? null;
  let choice: RiverChoice = readChoice(location.search, data), pic: RiverPicture | null = null;
  let at: string | null = kept?.at ?? null, all = kept?.all ?? false;
  find.value = choice.q;

  // ---- what stands over the picture ----------------------------------------

  const head = headline(data);
  el("rvTitle").textContent = head.title;
  el("rvLead").innerHTML = !data.standstill.known
    ? `Which of them stand still is not known: ${escHtml(data.standstill.reason ?? "the ledger gave no reason")}.`
    : !head.still
      ? `A plan stands still when no pull request was merged on it for ${STILL_WEEKS} weeks. None does${head.unknown ? `, and for ${head.unknown} it is not known` : ""}.`
      : `<a href="/plans?still=1">${head.still} ${head.still === 1 ? "stands" : "stand"} still</a>: no pull request merged for ${STILL_WEEKS} weeks or more.${head.waits ? ` <a href="/plans?still=1&amp;waiting=1">${head.waits} of those ${head.waits === 1 ? "waits" : "wait"} for a step from you</a>.` : ""}${head.unknown ? ` For ${head.unknown} it is not known.` : ""}`;
  const notes = [...(data.history.known ? [] : [`The wiki's history could not be read, so only days with a merged pull request are drawn. ${data.history.reason ?? ""}`]), ...data.warnings];
  el("rvNotes").innerHTML = notes.map((n) => `<p class="rv-note">${escHtml(n.trim())}</p>`).join("");
  if (!plans.length) {
    el("rvTitle").textContent = "No plans to draw";
    el("rvLead").textContent = "";
    return;
  }
  el("rvBody").hidden = false;
  el("rvAll").textContent = `Since ${monthText(first, today)}`;
  when.innerHTML = `<span>What was worked on</span>${spans.map((s, i) => `<button type="button" class="rv-btn" data-span="${i}">${escHtml(s.label)}</button>`).join("")}`;

  // ---- drawing -------------------------------------------------------------

  const lineSvg = (l: RiverLine, colour: string, phone: boolean) => {
    const { mark: m, tail: t, y } = l;
    const shape = !m ? "" : m.kind === "dot" ? `<circle class="rv-dot" cx="${m.x}" cy="${y}" r="${m.r}"/>`
      : m.kind === "ring" ? `<circle class="rv-ring" cx="${m.x}" cy="${y}" r="${m.r}"/>`
      : `<path class="rv-cross" d="M${m.x - m.r} ${y - m.r}l${2 * m.r} ${2 * m.r}M${m.x + m.r} ${y - m.r}l${-2 * m.r} ${2 * m.r}"/>`;
    const inner = `${l.run ? `<path class="rv-run" d="${l.run}"/>` : ""}${t ? `<path class="${t.still ? "rv-still" : "rv-on"}" d="M${t.from} ${y}H${pic!.x1}"/>` : ""}${shape}<rect class="rv-hit" x="${l.x0 - 1}" y="${y - pic!.rowHeight / 2}" width="${l.x1 - l.x0 + 2}" height="${pic!.rowHeight}"/>`;
    const attrs = `class="rv-p" data-c="${colour}" data-p="${escHtml(l.plan.slug)}"`;
    // On a phone the picture is only touched; the names under it are the links.
    return phone ? `<g ${attrs}>${inner}</g>` : `<a ${attrs} href="${escHtml(l.plan.url)}" tabindex="-1" aria-label="${escHtml(`${nameOf(l.plan)}. ${stateLine(l.plan, today)}`)}">${inner}</a>`;
  };
  const spanRect = (top: number, height: number) => {
    if (!choice.span) return "";
    const p = pic!, x = (d: number) => p.x0 + (d - p.firstDay) * p.dayWidth, from = Math.max(p.x0 - 4, x(choice.span[0])), to = Math.min(p.x1, x(choice.span[1] + 1));
    return `<rect class="rv-span" x="${from}" y="${top}" width="${Math.max(3, to - from)}" height="${height}"/>`;
  };
  const laneHtml = (b: RiverBand, phone: boolean) => `<button type="button" class="rv-lane" data-c="${b.stream.color}" data-lane="${escHtml(b.stream.key)}"${phone ? "" : ` style="top:${b.top + b.height / 2}px"`}>${escHtml(b.stream.name)} <small></small></button>`;
  const daysHtml = (p: RiverPlan) => (p.state === "still" && p.stillDays !== null ? `<i>${p.stillDays} days</i>` : p.state === "unknown" ? "<i>not known</i>" : "");
  const nameHtml = (b: RiverBand, phone: boolean) => b.names.map((n) =>
    `<a class="rv-name is-${n.plan.state}" data-c="${b.stream.color}" data-p="${escHtml(n.plan.slug)}" href="${escHtml(n.plan.url)}"${phone ? "" : ` tabindex="-1" aria-hidden="true" style="left:${pic!.x1 + 14}px;width:${pic!.width - pic!.x1 - 14}px;top:${n.y}px"`}><b>${escHtml(nameOf(n.plan))}</b>${daysHtml(n.plan)}</a>`).join("");
  const labelHtml = (b: RiverBand) => b.labels.map((l) => `<span class="rv-label" data-p="${escHtml(l.slug)}" style="left:${l.x}px;top:${l.y}px">${escHtml(l.text)}</span>`).join("");

  function draw(): void {
    const width = fig.clientWidth;
    if (!width) return;
    // Six weeks cannot show a stretch that began before them.
    if (choice.span && choice.zoom === "six" && choice.span[0] < today - 42) choice = { ...choice, zoom: "all" };
    const p = (pic = layoutRiver({ plans, streams: data.streams, today, first, zoom: choice.zoom, width, names, measure }));
    const six = choice.zoom === "six";
    fig.classList.toggle("is-phone", p.phone);
    if (p.phone) {
      fig.innerHTML = `<div class="rv-ends"><span>${dayText(Math.max(p.firstDay, first), today)}</span><span>today</span></div>${p.bands.map((b) =>
        `<section>${laneHtml(b, true)}<svg viewBox="0 ${b.top} ${p.width} ${b.height}" height="${b.height}" data-svg="${escHtml(b.stream.key)}" aria-hidden="true">${spanRect(b.top, b.height)}${p.ticks.map((t) => `<path class="rv-grid" d="M${t.x} ${b.top}v${b.height}"/>`).join("")}<path class="rv-bed" data-c="${b.stream.color}" data-bed="${escHtml(b.stream.key)}" d="${b.bed}"/>${b.lines.map((l) => lineSvg(l, b.stream.color, true)).join("")}</svg>${nameHtml(b, true)}</section>`).join("")}`;
    } else {
      const bars = mergedBars(plans, p, today, choice.zoom);
      // A tick's words are left out when they would run into the one before.
      let free = -1;
      const words = p.ticks.map((t) => {
        const text = six ? shortDay(t.day) : monthText(t.day, today), x = t.x + 4, w = measure(text);
        if (x < free || x + w > p.x1) return "";
        free = x + w + 8;
        return `<text x="${x}" y="13">${escHtml(text)}</text>`;
      }).join("");
      fig.innerHTML = `<svg viewBox="0 0 ${p.width} ${p.height + 4}" height="${p.height + 4}">
        <defs><clipPath id="rvClip"><rect x="${p.x0 - 4}" y="0" width="${p.x1 - p.x0 + 4}" height="${p.height + 4}"/></clipPath></defs>
        ${spanRect(18, p.height - 18)}${p.ticks.map((t) => `<path class="rv-grid" d="M${t.x} 18V${p.height}"/>`).join("")}${words}
        <text x="12" y="38">Merged pull</text><text x="12" y="52">requests, ${six ? "a day" : "a week"}</text>
        <g clip-path="url(#rvClip)">${bars.map((b) => `<rect class="rv-pr" x="${b.x}" y="${50 - b.share * 26}" width="${b.width}" height="${b.share * 26}"><title>${b.n} merged</title></rect>`).join("")}
        ${p.bands.map((b) => `<path class="rv-bed" data-c="${b.stream.color}" data-bed="${escHtml(b.stream.key)}" d="${b.bed}"/>${b.labels.filter((l) => l.leader).map((l) => `<path class="rv-down" data-c="${b.stream.color}" data-p="${escHtml(l.slug)}" d="M${l.x + 1} ${l.leader!.from}V${l.leader!.to}"/>`).join("")}${b.lines.map((l) => lineSvg(l, b.stream.color, false)).join("")}`).join("")}</g>
        ${p.bands.map((b) => b.names.map((n) => `<path class="rv-bend${n.plan.state === "still" ? " is-still" : ""}" data-c="${b.stream.color}" data-p="${escHtml(n.plan.slug)}" d="M${p.x1 + 1} ${n.fromY}C${p.x1 + 9} ${n.fromY} ${p.x1 + 6} ${n.y} ${p.x1 + 15} ${n.y}"/>`).join("")).join("")}
        <path class="rv-shore" d="M${p.x1} 18V${p.height}"/><text class="rv-today" x="${p.x1 + 16}" y="13">Today, ${dayText(today, today)}</text><text x="${p.x1 + 16}" y="30">Running</text></svg>
        ${p.bands.map((b) => labelHtml(b) + laneHtml(b, false) + nameHtml(b, false)).join("")}`;
    }
    stops();
    light();
  }

  // ---- what is lit ---------------------------------------------------------

  function light(): void {
    const lit = isLit(choice), on = new Set(plans.filter((p) => matches(p, choice, nameOf(p))).map((p) => p.slug));
    fig.toggleAttribute("data-lit", lit);
    for (const e of fig.querySelectorAll<HTMLElement>("[data-p]")) e.classList.toggle("lit", on.has(e.dataset.p!));
    for (const e of fig.querySelectorAll<HTMLElement>("[data-bed]")) e.classList.toggle("lit", !choice.stream || e.dataset.bed === choice.stream);
    for (const e of fig.querySelectorAll<HTMLElement>("[data-lane]")) {
      e.setAttribute("aria-pressed", String(e.dataset.lane === choice.stream));
      e.querySelector("small")!.textContent = streamLine(plans.filter((p) => p.stream === e.dataset.lane), choice.span, spans, today, data.standstill.known);
    }
    for (const b of when.querySelectorAll<HTMLElement>("[data-span]")) b.setAttribute("aria-pressed", String(sameSpan(spans[Number(b.dataset.span)]!, choice.span)));
    el("rvAll").setAttribute("aria-pressed", String(choice.zoom === "all"));
    el("rvSix").setAttribute("aria-pressed", String(choice.zoom === "six"));
    drawHits();
  }

  /** What is lit, as text with links. A chosen stream alone needs no list: the picture shows it. */
  function drawHits(): void {
    list.hidden = !choice.q.trim() && !choice.span;
    if (list.hidden) return void (list.innerHTML = "");
    const found = hits(plans, choice, names), max = pic?.phone ? LIST_PHONE : LIST_WIDE, shown = all ? found : found.slice(0, max);
    const row = (p: RiverPlan) => {
      const span = choice.span, prs = span ? mergedIn(p, ...span).length : 0;
      const small = span ? `${count(workIn(p, ...span).length, "day")}${prs ? `, ${count(prs, "pull request")}` : ""} · now ${stateShort(p)}` : `${stateShort(p)} · last worked on ${dayText(lastWork(p), today)}`;
      return `<li data-c="${data.streams.find((s) => s.key === p.stream)?.color ?? "grey"}"><a href="${escHtml(p.url)}">${escHtml(nameOf(p))}</a><small>${escHtml(small)}</small></li>`;
    };
    list.innerHTML = `<h2>${escHtml(hitsTitle(found, choice, streamName(choice.stream), spans, today))} <button type="button" class="rv-btn" id="rvClear">Clear</button></h2>${
      found.length ? `<ul>${shown.map(row).join("")}</ul>${shown.length < found.length ? `<button type="button" class="rv-more" id="rvMore">Show ${found.length - shown.length} more</button>` : ""}`
      : choice.q.trim() ? `<p>Each word is looked for in the plan's name, its file name and its tags, not in the text of the page.</p>` : ""}`;
  }

  /** Change what is chosen. `held` is the control the reader pressed: it stays where it is on the screen. */
  function choose(next: Partial<RiverChoice>, held?: () => Element | null): void {
    const before = held?.()?.getBoundingClientRect().top;
    const redraw = "zoom" in next || "span" in next;
    choice = { ...choice, ...next };
    all = false;
    hideCard();
    if (redraw) draw(); else light();
    const after = held?.()?.getBoundingClientRect().top;
    if (before !== undefined && after !== undefined && Math.abs(after - before) > 1) scrollBy(0, after - before);
    keep();
  }

  el("rvAll").onclick = () => choose({ zoom: "all" });
  el("rvSix").onclick = () => choose({ zoom: "six", ...(choice.span && choice.span[0] < today - 42 ? { span: null } : {}) });
  find.oninput = () => choose({ q: find.value });
  when.onclick = (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-span]");
    if (!b) return;
    const s = spans[Number(b.dataset.span)]!;
    choose({ span: sameSpan(s, choice.span) ? null : [s.from, s.to] });
  };
  list.onclick = (e) => {
    const id = (e.target as Element).id;
    if (id === "rvClear") {
      find.value = "";
      choose({ q: "", span: null });
      find.focus({ preventScroll: true });
    } else if (id === "rvMore") {
      // The focus goes to the first name that was not there.
      const n = list.querySelectorAll("li").length;
      all = true;
      drawHits();
      list.querySelectorAll<HTMLElement>("li a")[n]?.focus({ preventScroll: true });
      keep();
    }
  };

  // ---- the address and the place -------------------------------------------

  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    const river: Place = { y: scrollY, at, all };
    history.replaceState({ ...(history.state as object | null), river }, "", `${location.pathname}${writeChoice(location.search, choice)}`);
  };
  // Safari refuses more than a hundred of these in half a minute.
  const keep = () => { clearTimeout(timer); timer = setTimeout(write, 250); };
  window.addEventListener("scroll", keep, { passive: true });
  window.addEventListener("pagehide", write);

  // ---- the card ------------------------------------------------------------

  let card: HTMLElement | null = null, pinned = false, over: string | null = null, kind = "mouse";
  const mark = (slug: string | null) => {
    for (const e of fig.querySelectorAll(".rv-name.at")) e.classList.remove("at");
    if (slug) fig.querySelector(`.rv-name[data-p="${CSS.escape(slug)}"]`)?.classList.add("at");
  };
  function hideCard(): void {
    card?.remove();
    card = null;
    pinned = false;
    mark(null);
  }
  function showCard(p: RiverPlan, cx: number, cy: number, pin: boolean): void {
    hideCard();
    card = document.createElement("div");
    pinned = pin;
    // On a phone it takes the half of the screen the finger is not in.
    card.className = `rv-card${pin ? ` is-pinned${cy > innerHeight / 2 ? " is-high" : ""}` : ""}`;
    card.dataset.c = data.streams.find((s) => s.key === p.stream)?.color ?? "grey";
    const prs = p.merged.map(([, pr]) => pr), facts = [
      streamName(p.stream) ?? "", `${count(p.work.length, "day")} with work`, ...(p.costUSD !== null ? [`$${Math.round(p.costUSD).toLocaleString("en-GB")} at list price`] : []),
      ...(prs.length ? [`${count(prs.length, "pull request")}: ${prs.slice(-5).join(", ")}${prs.length > 5 ? " …" : ""}`] : []),
    ];
    card.innerHTML = `<h3>${escHtml(p.title)}</h3><p class="rv-state">${escHtml(stateLine(p, today))}</p>${p.note ? `<p>${escHtml(p.note)}</p>` : ""}${
      p.firstStep && p.state !== "dropped" ? `<p><b>Waits for you:</b> ${escHtml(p.firstStep.replace(/[.\s]*$/, "."))}${p.steps > 1 ? ` And ${p.steps - 1} more.` : ""}</p>` : ""}<p class="rv-facts">${escHtml(facts.filter(Boolean).join(" · "))}</p>${pin ? `<p><a href="${escHtml(p.url)}">Open the plan</a></p>` : ""}`;
    el("rvPage").append(card);
    if (!pin) place(card, cx, cy);
    mark(p.slug);
  }
  /** Near the pointer, never under it, and over as few names as can be; over none on the pointer's own line. */
  function place(box: HTMLElement, cx: number, cy: number): void {
    const { width: w, height: h } = box.getBoundingClientRect(), left = fig.getBoundingClientRect().left;
    const inWay = [...fig.querySelectorAll(".rv-name, .rv-label, .rv-lane")].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.bottom > 0 && r.top < innerHeight);
    let best: { cost: number; x: number; y: number } | null = null;
    for (const x0 of [cx + 22, cx - w - 22, cx - w / 2, left + pic!.x1 - w - 8, left + pic!.x0 + 4, left + pic!.x1 - 2 * w]) for (const y0 of [cy + 24, cy - h - 24, cy - h / 2, cy + 60, cy - h - 60]) {
      const x = Math.max(12, Math.min(x0, innerWidth - w - 12)), y = Math.max(8, Math.min(y0, innerHeight - h - 8));
      let cost = Math.hypot(Math.max(x - cx, cx - x - w, 0), Math.max(y - cy, cy - y - h, 0)) / 25;
      if (cx > x - 8 && cx < x + w + 8 && cy > y - 8 && cy < y + h + 8) cost += 9000;
      for (const r of inWay) if (r.left < x + w && r.right > x && r.top < y + h && r.bottom > y) cost += r.top < cy + 40 && r.bottom > cy - 40 ? 1000 : 2;
      if (!best || cost < best.cost) best = { cost, x, y };
    }
    box.style.left = `${best!.x}px`;
    box.style.top = `${best!.y}px`;
  }

  const planAt = (e: Event) => (e.target as Element).closest<HTMLElement>("[data-p]");
  fig.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || pinned) return;
    const slug = planAt(e)?.dataset.p ?? null;
    if (slug === over) return;
    over = slug;
    if (slug) showCard(by.get(slug)!, e.clientX, e.clientY, false); else hideCard();
  });
  fig.addEventListener("pointerleave", () => { over = null; if (!pinned) hideCard(); });
  window.addEventListener("pointerdown", (e) => {
    kind = e.pointerType;
    if (card && !card.contains(e.target as Node)) hideCard();
  }, true);
  window.addEventListener("keydown", (e) => { kind = "key"; if (e.key === "Escape") hideCard(); });
  // What was under the pointer is not there any more.
  window.addEventListener("scroll", () => { if (card && !pinned && kind !== "key") { over = null; hideCard(); } }, { passive: true });

  fig.addEventListener("click", (e) => {
    const lane = (e.target as Element).closest<HTMLElement>("[data-lane]");
    if (lane) {
      const key = lane.dataset.lane!;
      return choose({ stream: choice.stream === key ? null : key }, () => fig.querySelector(`[data-lane="${CSS.escape(key)}"]`));
    }
    if (planAt(e)?.matches(".rv-name")) return write();
    // A finger asks what a line is; a mouse has seen it already, and follows the link. A phone's lines are no links.
    if (kind !== "touch" && !pic?.phone) return;
    const svg = (e.target as Element).closest("svg");
    if (!svg || !pic) return;
    const r = svg.getBoundingClientRect(), key = svg.dataset.svg;
    const lines = pic.bands.filter((b) => !key || b.stream.key === key).flatMap((b) => b.lines);
    const near = nearestLine(lines, e.clientX - r.left, e.clientY - r.top + svg.viewBox.baseVal.y);
    if (!near) return;
    e.preventDefault();
    showCard(near.plan, e.clientX, e.clientY, true);
  });

  // ---- the keyboard: one stop for the streams and one for the plans, arrows inside ----

  const node = (slug: string) => fig.querySelector<SVGAElement>(`a.rv-p[data-p="${CSS.escape(slug)}"]`);
  const lanes = () => [...fig.querySelectorAll<HTMLElement>("[data-lane]")];
  function stops(): void {
    if (pic!.phone) return;
    const lines = pic!.bands.flatMap((b) => b.lines);
    if (!lines.some((l) => l.plan.slug === at)) at = (lines.find((l) => l.plan.state === "moving") ?? lines[0])?.plan.slug ?? null;
    if (at) node(at)?.setAttribute("tabindex", "0");
    const l = lanes(), stop = Math.max(0, l.findIndex((e) => e.dataset.lane === choice.stream));
    l.forEach((e, i) => { e.tabIndex = i === stop ? 0 : -1; });
  }
  function goTo(line: RiverLine | null): void {
    if (!line) return;
    if (at) node(at)?.setAttribute("tabindex", "-1");
    at = line.plan.slug;
    const g = node(at)!;
    g.setAttribute("tabindex", "0");
    g.focus({ preventScroll: true });
    const r = g.getBoundingClientRect();
    if (r.top < 90 || r.bottom > innerHeight - 90) scrollBy(0, r.top - innerHeight / 2);
    keep();
  }
  fig.addEventListener("focusin", (e) => {
    const g = (e.target as Element).closest<HTMLElement>("a.rv-p");
    if (!g || kind !== "key" || !pic) return;
    const slug = g.dataset.p!;
    // After the scroll that brings it into view.
    requestAnimationFrame(() => {
      if (document.activeElement !== g || !pic) return;
      const l = pic.bands.flatMap((b) => b.lines).find((x) => x.plan.slug === slug), r = fig.getBoundingClientRect();
      if (l) showCard(l.plan, r.left + Math.min(Math.max(l.x0, l.tail ? l.tail.from : l.x1), pic.x1), r.top + l.y, false);
    });
  });
  fig.addEventListener("focusout", () => { if (!pinned) hideCard(); });
  fig.addEventListener("keydown", (e) => {
    if (!pic || pic.phone || e.metaKey || e.ctrlKey || e.altKey || !/^(?:Arrow|Home$|End$)/.test(e.key)) return;
    const lane = (e.target as Element).closest<HTMLElement>("[data-lane]"), plan = (e.target as Element).closest<HTMLElement>("a.rv-p");
    if (lane) {
      const l = lanes(), i = l.indexOf(lane), n = e.key === "Home" ? 0 : e.key === "End" ? l.length - 1 : (i + (/Down|Right/.test(e.key) ? 1 : -1) + l.length) % l.length;
      e.preventDefault();
      l.forEach((q, k) => { q.tabIndex = k === n ? 0 : -1; });
      l[n]!.focus();
    } else if (plan) {
      e.preventDefault();
      goTo(nextLine(pic.bands, plan.dataset.p!, e.key));
    }
  });

  // ---- the first drawing, and again when the width changes ------------------

  draw();
  if (kept) {
    history.scrollRestoration = "manual";
    scrollTo(0, kept.y);
  }
  let drawn = fig.clientWidth;
  new ResizeObserver(() => {
    if (fig.clientWidth === drawn || !fig.clientWidth) return;
    drawn = fig.clientWidth;
    // The stream at the top of the window stays there when a phone is turned.
    const lane = lanes().find((e) => e.getBoundingClientRect().bottom > 60), key = lane?.dataset.lane, before = lane?.getBoundingClientRect().top;
    hideCard();
    draw();
    const now = key && fig.querySelector(`[data-lane="${CSS.escape(key)}"]`)?.getBoundingClientRect().top;
    if (before !== undefined && typeof now === "number" && fig.getBoundingClientRect().top < 0) scrollBy(0, now - before);
  }).observe(fig);
}
