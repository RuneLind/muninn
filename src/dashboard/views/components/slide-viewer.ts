/// <reference lib="dom" />
/**
 * One video's slides, opened at one of them: the dialog behind the cards of
 * `/search/slides` and the row on a wiki page. Everything from a server goes in
 * as text.
 *
 * An open viewer has its own step in the browser's history: what it shows is
 * kept in that step's state, beside what the page keeps there. So Back closes
 * it, Forward opens it again and so does a reload. The page's own `popstate`
 * listeners do not hear of these steps, as long as nothing under the viewer moved.
 */
import { readerFormatDuration } from "../../../summaries/reader-article.ts";
import type { Mark } from "../../../summaries/slide-search.ts";
import { clock, day, el, slidePicture, type SlideAt } from "./slide-picture.ts";
import { slideVideo, type SlideVideoAnswer } from "./slide-video-answer.ts";

const STATE_KEY = "slideViewer";
/** So far a finger moves sideways to turn to the next slide. */
const SWIPE_PX = 40;

export interface OpenedSlide extends SlideAt {
  title: string;
  /** The words that were searched for, on this slide. */
  marks?: Mark[];
  /** The video at that second, when the page has it. */
  url?: string;
}

/** What is known of the video: at first only which slides there are, or only the one it was opened at. */
interface Shown extends Partial<Omit<SlideVideoAnswer, "slides">> {
  slides: (Pick<SlideVideoAnswer["slides"][number], "second"> & Partial<SlideVideoAnswer["slides"][number]>)[];
  /** Only the one is known. */
  one?: boolean;
}

interface Parts {
  dialog: HTMLDialogElement;
  title: HTMLElement;
  facts: HTMLElement;
  close: HTMLButtonElement;
  stage: HTMLElement;
  texts: HTMLElement;
  time: HTMLElement;
  more: HTMLElement;
  play: HTMLAnchorElement;
  page: HTMLAnchorElement;
  ends: HTMLElement;
  track: HTMLElement;
  thumbs: HTMLElement;
}

let parts: Parts | null = null;
let opened: OpenedSlide | null = null;
let video: Shown = { slides: [] };
let now = 0;
let asked = 0;
/** The address the viewer was last opened at, until the page is at any other. */
let here: string | null = null;
/** The history stands at the viewer's step, also for the moment after the viewer was closed. */
let atStep = false;
/** The viewer is closed, and its step in the history is on its way out. */
let leaving = false;

/** The link stays the same element, or a focus or a press on it would be lost. Without a good address it is not shown. */
function lead(link: HTMLAnchorElement, href: string | null | undefined, good: RegExp, text: string): void {
  link.hidden = !href || !good.test(href);
  if (link.hidden) link.removeAttribute("href");
  else link.href = href!;
  link.textContent = text;
}

const button = (className = "", text = ""): HTMLButtonElement => Object.assign(el("button", className, text), { type: "button" as const });

/**
 * Listens for Back and Forward, and opens the viewer when the page was left or
 * reloaded with it open. Once per page, and before the page's own `popstate`
 * listener: on `window` listeners run in the order they came, capture or not.
 */
export function installSlideViewer(): void {
  addEventListener("popstate", onStep);
  // The page's own steps have no `popstate`: one that it makes under the open viewer is only told here.
  steps()?.addEventListener("currententrychange", lookWhere);
  const kept = keptIn(history.state);
  if (kept) show(kept.slide, kept.at);
}

/** Opens the viewer at a slide. `from` gets the focus back; `seconds` are the video's slides, when the page knows them. */
export function openSlides({ src, id, second, title, marks, url }: OpenedSlide, from: HTMLElement, seconds?: readonly number[]): void {
  const slide = { src, id, second, title, marks, url };
  // Safari does not focus what is clicked, and the dialog gives the focus back to what had it.
  from.focus({ preventScroll: true });
  // Before the new step, which takes over how the browser scrolls.
  show(slide, second, seconds);
  // The step of a viewer closed a moment ago may still be there: this one takes it over.
  history[keptIn(history.state) ? "replaceState" : "pushState"](stateWith(slide, second), "");
}

const stateWith = (slide: OpenedSlide, at: number) => ({ ...history.state, [STATE_KEY]: { slide, at } });

/** `at` is the second of the slide that was on screen, which need not be the one the viewer was opened at. */
function keptIn(state: unknown): { slide: OpenedSlide; at: number } | null {
  const kept = (state as Record<string, unknown> | null)?.[STATE_KEY] as { slide?: OpenedSlide; at?: number } | undefined;
  return kept?.slide && typeof kept.at === "number" ? { slide: kept.slide, at: kept.at } : null;
}

/**
 * At any other address than its own the viewer knows nothing of the steps. At
 * its own the browser must not go to the `#…` again at each step to or from
 * the viewer: that would take the reader's place and the focus.
 */
function lookWhere(): void {
  if (location.href !== here) here = null;
  history.scrollRestoration = here && location.hash ? "manual" : "auto";
}

function onStep(e: PopStateEvent): void {
  const kept = keptIn(history.state);
  const isOpen = parts?.dialog.open ?? false;
  lookWhere();
  if (here && (kept || atStep)) e.stopImmediatePropagation();
  // Opened again while the last step was on its way out: it gets a step of its own.
  if (leaving && isOpen && !kept) history.pushState(stateWith(opened!, video.slides[now]!.second), "");
  else if (kept) show(kept.slide, kept.at);
  else if (isOpen) parts!.dialog.close();
  atStep = keptIn(history.state) !== null;
  leaving = false;
}

/** The part of the browser's Navigation API used here; TypeScript does not know it yet. */
interface Steps {
  entries(): { key: string }[];
  currentEntry: { index: number } | null;
  traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>>;
  addEventListener(type: "currententrychange", listener: () => void): void;
}

const steps = () => (window as { navigation?: Steps }).navigation;

/** To the step before by its name: `history.back()` would go one too far when the reader's own Back is under way. */
function stepBack(): void {
  const navigation = steps();
  const before = navigation?.entries()[(navigation.currentEntry?.index ?? 0) - 1];
  if (!before) return history.back();
  const { committed, finished } = navigation!.traverseTo(before.key);
  // The reader may have gone elsewhere meanwhile.
  for (const going of [committed, finished]) going.catch(() => {});
}

function show(slide: OpenedSlide, at: number, seconds?: readonly number[]): void {
  parts ??= build();
  // The video that was open last is shown as it was until the new answer is here, and also when that fails.
  const again = hasAnswer() && opened?.src === slide.src && opened.id === slide.id && video.slides.some(({ second }) => second === at);
  opened = slide;
  here = location.href;
  lookWhere();
  atStep = true;
  if (!again) video = { slides: (seconds ?? [at]).map((second) => ({ second, url: second === slide.second ? slide.url : undefined })), one: !seconds };
  now = Math.max(0, video.slides.findIndex(({ second }) => second === at));
  parts.stage.replaceChildren();
  makeThumbs();
  fill(again ? "here" : "waiting");
  if (!parts.dialog.open) parts.dialog.showModal();
  parts.dialog.scrollTop = 0;
  parts.close.focus({ preventScroll: true });
  goTo(now);
  void load(slide);
}

/** What is on screen, or was when it closed, is an answer and not only what the page knew. */
const hasAnswer = () => parts!.dialog.dataset.rest === "here";

async function load(slide: OpenedSlide): Promise<void> {
  const mine = ++asked;
  const answer = await slideVideo(slide);
  if (mine !== asked || !parts!.dialog.open) return;
  if (!answer) return hasAnswer() ? undefined : fill("missing");
  if (JSON.stringify(answer) === JSON.stringify(video)) return;
  const second = video.slides[now]!.second;
  const same = String(secondsOf(answer)) === String(secondsOf(video));
  video = answer;
  now = Math.max(0, secondsOf(answer).indexOf(second));
  if (!same) makeThumbs();
  fill("here");
  // With the same slides the row of small pictures stays where the reader scrolled it.
  if (same) draw();
  else goTo(now);
}

const secondsOf = ({ slides }: Shown) => slides.map(({ second }) => second);

function factsOf({ author, date, length, slides }: Shown): string {
  return [author, date && day(date), length && readerFormatDuration(length), `${slides.length} slide${slides.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
}

/** The title it was opened with, so that a late answer does not change it. A card may have the stand-in for its title. */
function titleOf({ src, title }: OpenedSlide): string {
  const standIn = `Video from ${src === "vimeo" ? "Vimeo" : "YouTube"}`;
  return [title, video.title].find((known) => known?.trim() && known !== standIn) ?? standIn;
}

/** What stays the same from slide to slide. `rest` is what the answer adds: until it is here its room is kept, unseen. */
function fill(rest: "waiting" | "here" | "missing"): void {
  const { dialog, title, facts: line, ends, track, thumbs } = parts!;
  dialog.dataset.rest = rest;
  dialog.classList.toggle("sv-one", video.one === true);
  ends.hidden = thumbs.hidden = rest === "missing" && video.one === true;
  title.textContent = title.title = titleOf(opened!);
  line.textContent = { waiting: "", here: factsOf(video), missing: "The rest about this video did not load. Close and open to try again." }[rest];
  const last = video.slides.at(-1)!.second;
  // Without a known length the last slide stands near the end.
  const end = Math.max(video.length ?? 0, last + 1);
  track.replaceChildren(
    ...video.slides.map(({ second }, i) => {
      const mark = el("i");
      mark.style.left = `${(second / end) * 100}%`;
      mark.setAttribute("aria-current", String(i === now));
      return mark;
    }),
  );
  (track.nextElementSibling as HTMLElement).textContent = video.length ? clock(video.length) : "";
  for (const [i, second] of secondsOf(video).entries()) thumbs.children[i]!.setAttribute("aria-label", `${nameOf(i)}, at ${clock(second)}`);
}

/** Not for each answer: a press on one of them, its focus and its picture would be lost. */
function makeThumbs(): void {
  const { thumbs } = parts!;
  const focused = thumbs.contains(document.activeElement);
  thumbs.replaceChildren(
    ...secondsOf(video).map((second, i) => {
      const thumb = button();
      thumb.append(slidePicture({ ...opened!, second }, ""), el("span", "", clock(second)));
      thumb.addEventListener("click", () => choose(i));
      return thumb;
    }),
  );
  if (focused) (thumbs.children[now] as HTMLElement).focus({ preventScroll: true });
}

const nameOf = (i: number) => video.slides[i]!.name || (video.one ? "" : `Slide ${i + 1} of ${video.slides.length}`);

function goTo(i: number): void {
  now = (i + video.slides.length) % video.slides.length;
  draw();
  const { track, thumbs } = parts!;
  for (const row of [track, thumbs]) {
    for (const [k, mark] of [...row.children].entries()) mark.setAttribute("aria-current", String(k === now));
  }
  const thumb = thumbs.children[now] as HTMLElement;
  if (thumbs.contains(document.activeElement)) thumb.focus({ preventScroll: true });
  thumbs.scrollLeft = thumb.offsetLeft - (thumbs.clientWidth - thumb.clientWidth) / 2;
  keepPlace(video.slides[now]!.second);
}

/** The picture of the slide on screen, and what stands beside it. */
function draw(): void {
  const { stage, texts, time, more, play, page } = parts!;
  const { second, section, said, url } = video.slides[now]!;
  if (stage.dataset.second !== String(second) || !stage.firstChild) {
    stage.dataset.second = String(second);
    stage.replaceChildren(slidePicture({ ...opened!, second }, `Slide at ${clock(second)}`, second === opened!.second ? opened!.marks : []));
    toTop(texts);
  }
  time.replaceChildren(el("span", "", clock(second)), el("h3", "", nameOf(now)));
  lead(play, url, /^https?:\/\//, `Play from ${clock(second)}`);
  // On `/wiki` it was opened from that page's own row.
  lead(page, location.pathname === "/wiki" ? null : video.page, /^\/(?!\/)/, "Wiki page");
  more.replaceChildren(
    ...(section ? [el("b", "", "In the summary, under"), el("p", "", section)] : []),
    ...(said ? [el("b", "", "Said around then"), el("p", "sv-said", said)] : []),
  );
}

/** The last half pixel smoothly: in Chromium only that leads a scroll that still moves back to the start, in up to 0.16 s. In Safari half a pixel is none. */
function toTop(box: HTMLElement): void {
  box.scrollTop = 0.5;
  box.scrollTo({ top: 0, behavior: "smooth" });
}

/** A slide chosen below the picture, which may be out of sight from there. A focus that would be out of sight then goes to the picture. */
function choose(i: number): void {
  goTo(i);
  const { dialog, stage, thumbs } = parts!;
  toTop(dialog);
  const focused = document.activeElement!;
  if (thumbs.contains(focused) && focused.getBoundingClientRect().bottom > dialog.getBoundingClientRect().bottom) stage.focus({ preventScroll: true });
}

let keeping: ReturnType<typeof setTimeout> | undefined;
/** So that a reload opens the slide on screen. After a pause, because browsers limit how often the history is written. */
function keepPlace(at: number): void {
  clearTimeout(keeping);
  keeping = setTimeout(() => {
    if (parts!.dialog.open && keptIn(history.state)) history.replaceState(stateWith(opened!, at), "");
  }, 200);
}

function build(): Parts {
  const dialog = el("dialog", "slide-viewer");
  const title = el("h2");
  title.id = "slideViewerTitle";
  dialog.setAttribute("aria-labelledby", title.id);
  const facts = el("p");
  const close = button("sv-close", "✕");
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => dialog.close());
  const stage = el("div", "sv-stage");
  stage.tabIndex = -1;
  const [side, texts, time, more] = [el("div", "sv-side"), el("div", "sv-texts"), el("div", "sv-time"), el("div", "sv-more")];
  texts.tabIndex = -1;
  texts.setAttribute("role", "group");
  texts.setAttribute("aria-label", "About this slide");
  time.setAttribute("aria-live", "polite");
  const go = el("p", "sv-go");
  const [play, page] = [el("a", "sv-btn"), el("a", "sv-btn sv-quiet")];
  play.target = "_blank";
  play.rel = "noopener noreferrer";
  go.append(play, page);
  texts.append(time, more);
  side.append(texts, go);
  const track = el("div", "sv-track");
  // The small pictures below lead to the same slides, with names and with the keyboard.
  track.setAttribute("aria-hidden", "true");
  const thumbs = el("div", "sv-thumbs");
  thumbs.setAttribute("role", "group");
  thumbs.setAttribute("aria-label", "The video's slides");
  const [head, names, main, ends] = [el("div", "sv-head"), el("div"), el("div", "sv-main"), el("div", "sv-ends")];
  names.append(title, facts);
  head.append(names, close);
  new ResizeObserver(() => dialog.style.setProperty("--sv-head", `${head.offsetHeight}px`)).observe(head, { box: "border-box" });
  main.append(stage, side);
  ends.append(el("span", "", "0:00"), track, el("span"));
  dialog.append(head, main, ends, thumbs);

  track.addEventListener("click", (e) => {
    const away = [...track.children].map((mark) => Math.abs(mark.getBoundingClientRect().left + 2 - e.clientX));
    choose(away.indexOf(Math.min(...away)));
  });
  // The page's own keys and link handling stay out of the dialog.
  dialog.addEventListener("keydown", (e) => {
    e.stopPropagation();
    dialog.toggleAttribute("data-tab", e.key === "Tab");
    // Safari makes no stop for Tab of what only scrolls.
    texts.tabIndex = texts.scrollHeight > texts.clientHeight ? 0 : -1;
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!by || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    (thumbs.contains(document.activeElement) ? choose : goTo)(now + by);
  });
  let pressedOutside = false;
  const isOutside = ({ clientX: x, clientY: y }: MouseEvent) => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return x < left || x > right || y < top || y > bottom;
  };
  dialog.addEventListener("pointerdown", (e) => (pressedOutside = isOutside(e)));
  dialog.addEventListener("click", (e) => {
    e.stopPropagation();
    // A click by keyboard has no place on the screen, and a drag that ends outside began inside.
    if (e.target === dialog && pressedOutside && isOutside(e)) dialog.close();
  });
  dialog.addEventListener("close", () => {
    // The event comes a moment later, when Forward may have opened it again.
    if (dialog.open) return;
    asked++;
    if (leaving || !keptIn(history.state)) return;
    leaving = true;
    stepBack();
  });
  turnByFinger(stage);
  document.body.append(dialog);
  return { dialog, title, facts, close, stage, texts, time, more, play, page, ends, track, thumbs };
}

/** A finger that moves sideways across the picture turns to the next slide. Up and down is the browser's: it scrolls. */
function turnByFinger(stage: HTMLElement): void {
  let from: Touch | null = null;
  stage.addEventListener("touchstart", ({ touches }) => {
    // Zoomed in, a finger moves the picture about.
    from = touches.length === 1 && (visualViewport?.scale ?? 1) < 1.05 ? touches[0]! : null;
  }, { passive: true });
  stage.addEventListener("touchcancel", () => (from = null));
  stage.addEventListener("touchend", ({ changedTouches }) => {
    if (!from) return;
    const right = changedTouches[0]!.clientX - from.clientX;
    const down = changedTouches[0]!.clientY - from.clientY;
    from = null;
    if (Math.abs(right) > SWIPE_PX && Math.abs(right) > 1.5 * Math.abs(down)) goTo(now + (right < 0 ? 1 : -1));
  });
}
