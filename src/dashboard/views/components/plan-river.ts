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
import { layoutRiver, mergedBars, nameLines, nearestLine, nextLine, tickWords, type RiverBand, type RiverLine, type RiverPicture } from "../../../plans/river-layout.ts";
import {
  count, dayText, firstDay, headline, hits, hitsTitle, isLit, matches, mergedIn, monthText, outsideLine, readChoice, sameSpan, shortNames, SIX_WEEKS,
  stateLine, stateShort, STILL_WEEKS, streamLine, stretches, workedOn, workIn, writeChoice, type RiverChoice,
} from "../../../plans/river-view.ts";

/** What the history entry keeps beside the address. */
interface Place { y: number; at: string | null; all: boolean; open: string[] }

const LIST_WIDE = 12, LIST_PHONE = 8;
/** Beside the name of a plan with a step for the owner. */
const YOU = `<u class="rv-you" role="img" aria-label="Waits for you:">◆</u>`;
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
  const say = el("rvSay"), life = new AbortController();
  try {
    const data = await fetchData();
    // Before the drawing, which goes back to the reader's place: what stands over the picture must have its height by then.
    say.hidden = true;
    mountRiver(data, life.signal);
  } catch (err) {
    // What was set up before it went wrong must not answer a second time.
    life.abort();
    el("rvBody").hidden = true;
    say.hidden = false;
    say.innerHTML = `The plans could not be read: ${escHtml(err instanceof Error ? err.message : String(err))}. <button type="button" class="rv-btn" id="rvAgain">Try again</button>`;
    el("rvAgain").onclick = () => { say.textContent = "Reading the plans …"; void startRiver(fetchData); };
  }
}

async function loadRiver(): Promise<RiverPayload> {
  const res = await fetch("/api/plans/river");
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  return (await res.json()) as RiverPayload;
}

export function mountRiver(data: RiverPayload, signal: AbortSignal): void {
  const { plans, today } = data, by = new Map(plans.map((p) => [p.slug, p])), names = shortNames(plans);
  const first = firstDay(data), spans = stretches(today, first), measure = measurer();
  const streamName = (key: string | null) => data.streams.find((s) => s.key === key)?.name ?? null;
  const fig = el("rvFig"), find = el<HTMLInputElement>("rvFind"), list = el("rvHits"), when = el("rvWhen");
  const nameOf = (p: RiverPlan) => names.get(p.slug) ?? p.title;
  const waits = (p: RiverPlan) => p.steps > 0 && p.state !== "dropped";
  const colourOf = (p: RiverPlan) => data.streams.find((s) => s.key === p.stream)?.color ?? "grey";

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
      : `<a href="/plans?still=1">${head.still} ${head.still === 1 ? "stands" : "stand"} still</a>: no pull request merged for ${STILL_WEEKS} weeks or more.${head.waits ? ` <a href="/plans?still=1&amp;waiting=1">${head.waits} of those ${head.waits === 1 ? "waits" : "wait"} for a step from you</a>.` : ""}${head.longest?.stillDays && head.still > 1 ? ` Longest: <a href="${escHtml(head.longest.url)}">${escHtml(nameOf(head.longest))}</a>, ${head.longest.stillDays} days.` : ""}${head.unknown ? ` For ${head.unknown} it is not known.` : ""}`;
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
    return phone ? `<g ${attrs}>${inner}</g>` : `<a ${attrs} href="${escHtml(l.plan.url)}" tabindex="-1" aria-label="${escHtml(`${nameOf(l.plan)}. ${stateLine(l.plan, today)}${waits(l.plan) ? " Waits for you." : ""}`)}">${inner}</a>`;
  };
  const spanRect = (top: number, height: number) => {
    if (!choice.span) return "";
    const p = pic!, x = (d: number) => p.x0 + (d - p.firstDay) * p.dayWidth, from = Math.max(p.x0 - 4, x(choice.span[0])), to = Math.min(p.x1, x(choice.span[1] + 1));
    return `<rect class="rv-span" x="${from}" y="${top}" width="${Math.max(3, to - from)}" height="${height}"/>`;
  };
  const laneHtml = (b: RiverBand, phone: boolean) => `<button type="button" class="rv-lane" data-c="${b.stream.color}" data-lane="${escHtml(b.stream.key)}" title="${escHtml(b.stream.name)}"${phone ? "" : ` style="top:${b.top + b.height / 2}px;--lines:${nameLines(b.height)}"`}><span>${escHtml(b.stream.name)}</span> <small></small></button>`;
  const daysHtml = (p: RiverPlan) => (p.state === "still" && p.stillDays !== null ? `<i>${p.stillDays} days</i>` : p.state === "unknown" ? "<i>not known</i>" : "");
  const nameHtml = (b: RiverBand, phone: boolean) => b.names.map((n) =>
    `<a class="rv-name is-${n.plan.state}" data-c="${b.stream.color}" data-p="${escHtml(n.plan.slug)}" href="${escHtml(n.plan.url)}"${phone ? "" : ` tabindex="-1" aria-hidden="true" style="left:${pic!.x1 + 14}px;width:${pic!.width - pic!.x1 - 14}px;top:${n.y}px"`}>${waits(n.plan) ? YOU : ""}<b>${escHtml(nameOf(n.plan))}</b>${daysHtml(n.plan)}</a>`).join("");
  /** On a phone the lines are no links, so the plans that do not run are links in a fold. While something is chosen, the list over the picture has them. */
  const othersHtml = (b: RiverBand) => {
    const others = b.lines.map((l) => l.plan).filter((p) => !b.names.some((n) => n.plan === p)).sort((x, y) => (workedOn(y) ?? 0) - (workedOn(x) ?? 0));
    return !others.length ? "" : `<details class="rv-others" data-fold="${escHtml(b.stream.key)}"><summary>${others.length} that ${others.length === 1 ? "does" : "do"} not run</summary>${others.map((p) => `<a data-o="${escHtml(p.slug)}" href="${escHtml(p.url)}">${escHtml(nameOf(p))}<small>${escHtml(stateShort(p))}</small></a>`).join("")}</details>`;
  };
  const labelHtml = (b: RiverBand) => b.labels.map((l) => `<span class="rv-label" data-p="${escHtml(l.slug)}" style="left:${l.x}px;top:${l.y}px">${escHtml(l.text)}</span>`).join("");

  /** The layout is the styles' choice, so the two cannot differ: a scrollbar or a zoom makes the picture narrower than the
   *  window a style asks about. */
  const narrow = () => getComputedStyle(fig).getPropertyValue("--narrow").trim() === "1";
  const isDrawn = () => fig.clientWidth === drawnWidth && pic?.phone === narrow();
  let drawnWidth = 0, drawing = false, inPicture: RiverPlan[] = [], unfolded = kept?.open ?? [];
  /** The open folds. The wide picture has none, and leaves them as they were. */
  const folds = () => (pic?.phone ? (unfolded = [...fig.querySelectorAll<HTMLElement>("details[open]")].map((e) => e.dataset.fold!)) : unfolded);
  function draw(): void {
    const width = fig.clientWidth;
    if (!width) return;
    drawnWidth = width;
    const open = folds(), giveBack = focused();
    // Six weeks cannot show a stretch that began before them.
    if (choice.span && choice.zoom === "six" && choice.span[0] < today - SIX_WEEKS) choice = { ...choice, zoom: "all" };
    const p = (pic = layoutRiver({ plans, streams: data.streams, today, first, zoom: choice.zoom, width, phone: narrow(), names, measure }));
    const six = choice.zoom === "six";
    inPicture = p.bands.flatMap((b) => b.lines.map((l) => l.plan));
    fig.classList.toggle("is-phone", p.phone);
    fig.setAttribute("aria-label", `All plans over time, one stream for each kind of work. ${p.phone ? "The plans are links under each stream." : "Tab once to reach the plans, then use the arrows. Enter opens one."}`);
    const days = `<div class="rv-days" aria-hidden="true">${tickWords(p, today, choice.zoom, measure).map((w) => (w.text ? `<span style="left:${w.x}px">${escHtml(w.text)}</span>` : "")).join("")}${p.phone ? `<b style="right:0">Today</b>` : `<b style="left:${p.x1 + 16}px">Today, ${dayText(today, today)}</b>`}</div>`;
    if (p.phone) {
      fig.innerHTML = `${days}${p.bands.map((b) =>
        `<section>${laneHtml(b, true)}<svg viewBox="0 ${b.top} ${p.width} ${b.height}" height="${b.height}" data-svg="${escHtml(b.stream.key)}" aria-hidden="true">${spanRect(b.top, b.height)}${p.ticks.map((t) => `<path class="rv-grid" d="M${t.x} ${b.top}v${b.height}"/>`).join("")}<path class="rv-bed" data-c="${b.stream.color}" data-bed="${escHtml(b.stream.key)}" d="${b.bed}"/>${b.lines.map((l) => lineSvg(l, b.stream.color, true)).join("")}</svg>${nameHtml(b, true)}${othersHtml(b)}</section>`).join("")}`;
    } else {
      const bars = mergedBars(plans, p, today, choice.zoom);
      fig.innerHTML = `${days}<svg viewBox="0 0 ${p.width} ${p.height + 4}" height="${p.height + 4}">
        <defs><clipPath id="rvClip"><rect x="${p.x0 - 4}" y="0" width="${p.x1 - p.x0 + 4}" height="${p.height + 4}"/></clipPath></defs>
        ${spanRect(18, p.height - 18)}${p.ticks.map((t) => `<path class="rv-grid" d="M${t.x} 18V${p.height}"/>`).join("")}
        <text x="12" y="38">Merged pull</text><text x="12" y="52">requests, ${six ? "a day" : "a week"}</text>
        <g clip-path="url(#rvClip)">${bars.map((b) => `<rect class="rv-pr" x="${b.x}" y="${50 - b.share * 26}" width="${b.width}" height="${b.share * 26}"><title>${b.n} merged</title></rect>`).join("")}
        ${p.bands.map((b) => `<path class="rv-bed" data-c="${b.stream.color}" data-bed="${escHtml(b.stream.key)}" d="${b.bed}"/>${b.labels.filter((l) => l.leader).map((l) => `<path class="rv-down" data-c="${b.stream.color}" data-p="${escHtml(l.slug)}" d="M${l.x + 1} ${l.leader!.from}V${l.leader!.to}"/>`).join("")}${b.lines.map((l) => lineSvg(l, b.stream.color, false)).join("")}`).join("")}</g>
        ${p.bands.map((b) => b.names.map((n) => `<path class="rv-bend${n.plan.state === "still" ? " is-still" : ""}" data-c="${b.stream.color}" data-p="${escHtml(n.plan.slug)}" d="M${p.x1 + 1} ${n.fromY}C${p.x1 + 9} ${n.fromY} ${p.x1 + 6} ${n.y} ${p.x1 + 15} ${n.y}"/>`).join("")).join("")}
        <path class="rv-shore" d="M${p.x1} 18V${p.height}"/><text x="${p.x1 + 16}" y="34">Running</text><text class="rv-end" x="${p.width - 2}" y="34">days since a merge</text></svg>
        ${p.bands.map((b) => labelHtml(b) + laneHtml(b, false) + nameHtml(b, false)).join("")}`;
    }
    for (const key of open) fig.querySelector<HTMLDetailsElement>(`details[data-fold="${CSS.escape(key)}"]`)?.setAttribute("open", "");
    light();
    // The focus comes back to where it was, and that is no step of the reader's: it brings no card.
    drawing = true;
    giveBack();
    drawing = false;
  }
  /** Gives the focus back after the picture is drawn again: to the same plan, fold or stream in whichever shape it then
   *  has, else to the nearest thing that holds it. */
  function focused(): () => void {
    const e = document.activeElement as HTMLElement | null;
    if (!e || !fig.contains(e)) return () => {};
    const slug = e.dataset.p ?? e.dataset.o, lane = e.dataset.lane, is = (name: string, v: string) => `[data-${name}="${CSS.escape(v)}"]`;
    const key = lane ?? (slug ? by.get(slug)!.stream : e.closest<HTMLElement>("details")!.dataset.fold!);
    if (slug) at = slug;
    const where = [...(slug ? [`a.rv-p${is("p", slug)}`, `a.rv-name${is("p", slug)}`, `details[open] a${is("o", slug)}`] : []), ...(lane ? [] : [`details${is("fold", key)} > summary`]), is("lane", key)];
    return () => {
      for (const s of where) {
        const to = fig.querySelector<HTMLElement>(s);
        to?.focus({ preventScroll: true });
        if (to && document.activeElement === to) return;
      }
    };
  }

  // ---- what is lit ---------------------------------------------------------

  let on = new Set<string>();
  /** The lines a pointer, a finger and the arrows meet: the lit ones. */
  const bands = () => pic!.bands.map((b) => ({ ...b, lines: b.lines.filter((l) => on.has(l.plan.slug)) }));

  function light(): void {
    const lit = isLit(choice);
    on = new Set(plans.filter((p) => matches(p, choice, nameOf(p))).map((p) => p.slug));
    fig.toggleAttribute("data-lit", lit);
    for (const e of fig.querySelectorAll<HTMLElement>("[data-p]")) e.classList.toggle("lit", on.has(e.dataset.p!));
    for (const e of fig.querySelectorAll<HTMLElement>("[data-bed]")) e.classList.toggle("lit", !choice.stream || e.dataset.bed === choice.stream);
    for (const e of fig.querySelectorAll<HTMLElement>("[data-lane]")) {
      e.setAttribute("aria-pressed", String(e.dataset.lane === choice.stream));
      e.querySelector("small")!.textContent = streamLine(inPicture.filter((p) => p.stream === e.dataset.lane), choice.span, data.standstill.known);
    }
    for (const b of when.querySelectorAll<HTMLElement>("[data-span]")) b.setAttribute("aria-pressed", String(sameSpan(spans[Number(b.dataset.span)]!, choice.span)));
    el("rvAll").setAttribute("aria-pressed", String(choice.zoom === "all"));
    el("rvSix").setAttribute("aria-pressed", String(choice.zoom === "six"));
    stops();
    drawHits();
  }

  /** What is lit, as text with links, and the way out of every choice. */
  function drawHits(): void {
    list.hidden = !isLit(choice);
    if (list.hidden) return void (list.innerHTML = "");
    const found = hits(plans, choice, names), max = pic?.phone ? LIST_PHONE : LIST_WIDE, shown = all ? found : found.slice(0, max);
    const about = [...(found.length > 1 ? [choice.span ? "Most work first." : "Running ones first, then the newest."] : []), outsideLine(found.filter((p) => !inPicture.includes(p)).length, found.length)].filter(Boolean).join(" ");
    const row = (p: RiverPlan) => {
      const span = choice.span, prs = span ? mergedIn(p, ...span).length : 0, day = workedOn(p);
      const small = [
        ...(span ? [`${count(workIn(p, ...span).length, "day")}${prs ? `, ${count(prs, "pull request")}` : ""}`, p.state === "still" ? stateShort(p) : `now ${stateShort(p)}`] : [stateShort(p), ...(day === null ? [] : [`last worked on ${dayText(day, today)}`])]),
        ...(waits(p) ? ["waits for you"] : []), ...(choice.stream ? [] : [streamName(p.stream) ?? ""]),
      ];
      return `<li data-c="${colourOf(p)}"><a href="${escHtml(p.url)}">${escHtml(nameOf(p))}</a><small>${escHtml(small.join(" · "))}</small></li>`;
    };
    list.innerHTML = `<h2>${escHtml(hitsTitle(found, choice, streamName(choice.stream), spans, today))} <button type="button" class="rv-btn" id="rvClear">Clear</button></h2>${about ? `<p>${about}</p>` : ""}${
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
  el("rvSix").onclick = () => choose({ zoom: "six", ...(choice.span && choice.span[0] < today - SIX_WEEKS ? { span: null } : {}) });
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
      choose({ q: "", span: null, stream: null });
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
    const river: Place = { y: scrollY, at, all, open: folds() };
    history.replaceState({ ...(history.state as object | null), river }, "", `${location.pathname}${writeChoice(location.search, choice)}`);
  };
  // Safari refuses more than a hundred of these in half a minute.
  const keep = () => { hold(); clearTimeout(timer); timer = setTimeout(write, 250); };
  window.addEventListener("scroll", keep, { passive: true, signal });
  // A fold that opens moves what is under it. `toggle` does not bubble.
  fig.addEventListener("toggle", keep, { capture: true, signal });
  window.addEventListener("pagehide", write, { signal });

  // ---- the card ------------------------------------------------------------

  let card: HTMLElement | null = null, pinned = false, over: string | null = null, kind = "mouse", mouseAt = "", rests = true;
  /** The plan one went to with a key. It has its card as long as its line is in the window: see `follow`. */
  let keyed: string | null = null;
  const mark = (slug: string | null) => {
    for (const e of fig.querySelectorAll(".rv-name.at")) e.classList.remove("at");
    if (slug) fig.querySelector(`.rv-name[data-p="${CSS.escape(slug)}"]`)?.classList.add("at");
  };
  function takeCard(): void {
    card?.remove();
    card = null;
    pinned = false;
    mark(null);
  }
  function hideCard(): void {
    keyed = null;
    takeCard();
  }
  function showCard(p: RiverPlan, cx: number, cy: number, pin: boolean): void {
    takeCard();
    card = document.createElement("div");
    card.dataset.of = p.slug;
    pinned = pin;
    // On a phone it takes the half of the screen the finger is not in.
    card.className = `rv-card${pin ? ` is-pinned${cy > innerHeight / 2 ? " is-high" : ""}` : ""}`;
    card.dataset.c = colourOf(p);
    const prs = p.merged.map(([, pr]) => pr), facts = [
      streamName(p.stream) ?? "", ...(p.work.length ? [`worked on ${count(p.work.length, "day")}`] : []), ...(p.costUSD !== null ? [`cost $${Math.round(p.costUSD).toLocaleString("en-GB")} at list price`] : []),
      ...(prs.length ? [`${count(prs.length, "pull request")}: ${prs.slice(-5).join(", ")}${prs.length > 5 ? " …" : ""}`] : []),
    ];
    card.innerHTML = `<h3>${escHtml(p.title)}</h3><p class="rv-state">${escHtml(stateLine(p, today))}</p>${p.note ? `<p>${escHtml(p.note)}</p>` : ""}${
      p.firstStep && waits(p) ? `<p><b>Waits for you:</b> ${escHtml(p.firstStep.replace(/[.\s]*$/, "."))}${p.steps > 1 ? ` And ${p.steps - 1} more.` : ""}</p>` : ""}<p class="rv-facts">${escHtml(facts.filter(Boolean).join(" · "))}</p>${pin ? `<p class="rv-do"><a href="${escHtml(p.url)}">Open the plan</a><button type="button" class="rv-btn">Close</button></p>` : ""}`;
    card.querySelector("button")?.addEventListener("click", hideCard);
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
  // A browser tells of a move also when the page scrolls under a mouse that rests, wherever it was before. The keys' card stays then.
  window.addEventListener("pointermove", (e) => {
    const to = `${e.screenX} ${e.screenY}`;
    rests = !mouseAt || to === mouseAt;
    mouseAt = to;
  }, { capture: true, signal });
  fig.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || pinned) return;
    if (keyed && rests) return;
    const slug = planAt(e)?.dataset.p ?? null;
    if (slug === over) return;
    over = slug;
    hideCard();
    if (slug) showCard(by.get(slug)!, e.clientX, e.clientY, false);
  }, { signal });
  fig.addEventListener("pointerleave", () => { over = null; if (!pinned && !keyed) hideCard(); }, { signal });
  window.addEventListener("pointerdown", (e) => {
    kind = e.pointerType;
    if (card && !card.contains(e.target as Node)) hideCard();
  }, { capture: true, signal });
  window.addEventListener("keydown", (e) => { kind = e.key === "Tab" ? "tab" : "key"; if (e.key === "Escape") hideCard(); }, { signal });
  // A window that comes back gives the focus back, and no key did that.
  window.addEventListener("blur", () => { kind = "none"; }, { signal });
  // What the card is about has moved.
  window.addEventListener("scroll", () => {
    if (pinned) return;
    over = null;
    if (keyed) follow(); else hideCard();
  }, { passive: true, signal });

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
    const lines = bands().filter((b) => !key || b.stream.key === key).flatMap((b) => b.lines);
    const near = nearestLine(lines, e.clientX - r.left, e.clientY - r.top + svg.viewBox.baseVal.y);
    if (!near) return;
    e.preventDefault();
    hideCard();
    showCard(near.plan, e.clientX, e.clientY, true);
  }, { signal });

  // ---- the keyboard: one stop for the streams and one for the plans, arrows inside ----

  const node = (slug: string) => fig.querySelector<SVGAElement>(`a.rv-p[data-p="${CSS.escape(slug)}"]`);
  const lanes = () => [...fig.querySelectorAll<HTMLElement>("[data-lane]")];
  function stops(): void {
    if (!pic || pic.phone) return;
    const lines = bands().flatMap((b) => b.lines);
    if (at) node(at)?.setAttribute("tabindex", "-1");
    if (!lines.some((l) => l.plan.slug === at)) at = (lines.find((l) => l.plan.state === "moving") ?? lines[0])?.plan.slug ?? null;
    if (at) node(at)?.setAttribute("tabindex", "0");
    const l = lanes(), stop = Math.max(0, l.findIndex((e) => e.dataset.lane === choice.stream));
    l.forEach((e, i) => { e.tabIndex = i === stop ? 0 : -1; });
  }
  function goTo(slug: string): void {
    if (at) node(at)?.setAttribute("tabindex", "-1");
    at = slug;
    const g = node(slug)!;
    g.setAttribute("tabindex", "0");
    g.focus({ preventScroll: true });
    const r = g.getBoundingClientRect();
    if (r.top < 90 || r.bottom > innerHeight - 90) scrollBy(0, r.top - innerHeight / 2);
    came(slug);
    keep();
  }
  /** The focus came to a plan with a key. The scroll that brings it into view may be told of before or after the card is there. */
  function came(slug: string): void {
    keyed = slug;
    requestAnimationFrame(follow);
  }
  /** Gives the plan one went to with a key its card, beside its line, or takes the card while the line is out of the window. */
  function follow(): void {
    const l = keyed && pic ? pic.bands.flatMap((b) => b.lines).find((x) => x.plan.slug === keyed) : undefined;
    if (!l || !pic) return;
    const r = fig.getBoundingClientRect(), y = r.top + l.y, x = r.left + Math.min(Math.max(l.x0, l.tail ? l.tail.from : l.x1), pic.x1);
    if (y < 0 || y > innerHeight) takeCard();
    else if (card?.dataset.of === keyed) place(card, x, y);
    else showCard(l.plan, x, y, false);
  }
  fig.addEventListener("focusin", (e) => {
    const g = (e.target as Element).closest<HTMLElement>("a.rv-p");
    if (g && kind === "tab" && !drawing) came(g.dataset.p!);
  }, { signal });
  fig.addEventListener("focusout", () => { if (!pinned) hideCard(); }, { signal });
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
      goTo(nextLine(bands(), plan.dataset.p!, e.key)?.plan.slug ?? plan.dataset.p!);
    }
  }, { signal });

  // ---- the first drawing, and again when the width changes ------------------

  /** Where the reader is, noted before a width changes: after it the buttons over the picture may have wrapped. It is the
   *  stream that has most of the window that counts, and in it `row`: its button when that is in the upper half, else in
   *  the narrow layout the name, fold or link at the top. With neither it is the top of the stream. */
  let held: { stream: string; row: string | null; top: number; phone: boolean } | null = null;
  const TOP = 60, topOf = (e: Element) => e.getBoundingClientRect().top;
  const button = (b: RiverBand) => fig.querySelector<HTMLElement>(`[data-lane="${CSS.escape(b.stream.key)}"]`)!;
  const streamTop = (b: RiverBand) => (pic!.phone ? topOf(button(b).closest("section")!) : topOf(fig) + b.top);
  const inWindow = (b: RiverBand) => {
    const top = streamTop(b), height = pic!.phone ? button(b).closest("section")!.clientHeight : b.height;
    return Math.min(top + height, innerHeight) - Math.max(top, TOP);
  };
  function hold(): void {
    // A scroll can be told of between a new width and the drawing for it: what was noted before is what counts.
    if (!pic || !isDrawn()) return;
    held = null;
    if (topOf(fig) >= 0 || !pic.bands.length) return;
    const { phone } = pic, most = pic.bands.reduce((a, b) => (inWindow(b) > inWindow(a) ? b : a)), stream = most.stream.key;
    const under = (e: Element) => e.getBoundingClientRect().bottom > TOP, lane = button(most);
    if (under(lane) && topOf(lane) < innerHeight / 2) return void (held = { stream, row: `[data-lane="${CSS.escape(stream)}"]`, top: topOf(lane), phone });
    // The links in a closed fold have a place too, over what comes after it.
    const row = phone ? [...fig.querySelectorAll<HTMLElement>("a.rv-name, details, details[open] a")].find((e) => under(e.matches("details") ? e.firstElementChild! : e)) : undefined;
    const [name, v] = row ? Object.entries(row.dataset).find(([k]) => k === "p" || k === "o" || k === "fold")! : [];
    held = { stream, row: row ? `${row.localName}[data-${name}="${CSS.escape(v!)}"]` : null, top: row ? topOf(row) : streamTop(most), phone };
  }
  function putBack(was: typeof held): void {
    const band = was && pic?.bands.find((b) => b.stream.key === was.stream);
    if (!was || !band) return;
    // Deep in a stream says nothing about where in the other layout, which may be ten times as high or as low: there it is the top of the stream.
    const same = was.phone === pic!.phone || was.row?.startsWith("[data-lane"), row = was.row && fig.querySelector(was.row);
    scrollBy(0, same ? (row ? topOf(row) : streamTop(band)) - was.top : streamTop(band) - TOP);
  }

  draw();
  if (kept) {
    history.scrollRestoration = "manual";
    scrollTo(0, kept.y);
  }
  // The first picture is one of the changes: it makes the page so long that some browsers take room for a scrollbar.
  const resized = new ResizeObserver(() => {
    if (!fig.clientWidth || isDrawn()) return;
    const was = held;
    hideCard();
    draw();
    putBack(was);
    hold();
  });
  resized.observe(fig);
  signal.addEventListener("abort", () => resized.disconnect());
}
