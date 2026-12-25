/// <reference lib="dom" />
/**
 * «Choose a package» on the page: its data read off the server's picture, and
 * the picture drawn for one answer. The answer card's client draws the form or
 * the saved answer with it, and the page export draws no answer at all. What to
 * draw is `packageView`'s (`src/format/question-package.ts`), as on the server.
 */
import { changedByHtml, changedSteps, packageNeedsHtml, packageSumHtml, packageView, type AnswerDraft, type QuestionPackage } from "../../../format/question-package.ts";
import { questionLabels, type QuestionLanguage } from "../../../format/question-labels.ts";

/** `PACKAGE_ATTR` in `question-table-view.ts`, which the bundle must not carry
 *  (pinned equal by a test). */
export const PACKAGE_DATA_ATTR = "data-qp";

/** The data on a card's picture, or null when it has none. */
export function readPackage(picture: Element | null): QuestionPackage | null {
  const raw = picture?.querySelector(`[${PACKAGE_DATA_ATTR}]`)?.getAttribute(PACKAGE_DATA_ATTR);
  if (!picture || !raw) return null;
  const pkg = JSON.parse(raw) as QuestionPackage;
  const boxes = [...picture.querySelectorAll(".qt-answer")];
  return { ...pkg, answers: pkg.answers.map((a, i) => ({ ...a, choice: boxes[i]?.getAttribute("data-qt-choice") ?? "" })) };
}

/** A control of the picture. Off, it leaves the tab order but keeps focus it has. */
export function setPickable(control: Element | null, live: boolean): void {
  if (live) {
    control?.removeAttribute("aria-disabled");
    control?.removeAttribute("tabindex");
  } else {
    control?.setAttribute("aria-disabled", "true");
    control?.setAttribute("tabindex", "-1");
  }
}

/** Mark the answer `choice` among the picture's boxes, or none; `you` is the word on it. */
export function markAnswer(picture: Element, choice: string | null, live: boolean, you: string): void {
  picture.querySelectorAll(".qt-answer").forEach((box) => {
    const on = choice !== null && box.getAttribute("data-qt-choice") === choice;
    box.classList.toggle("qt-chosen", on);
    const pick = box.querySelector(".qt-pick");
    pick?.setAttribute("aria-pressed", String(on));
    setPickable(pick, live);
    const tag = box.querySelector<HTMLElement>(".qt-you");
    if (tag) {
      tag.hidden = !on;
      tag.textContent = on ? you : "";
    }
  });
}

/** Draw `draft` in place, so focus stays, and return the answer to mark, or null. */
export function paintPackage(picture: Element, pkg: QuestionPackage, draft: AnswerDraft, live: boolean, language: QuestionLanguage): string | null {
  const view = packageView(pkg, draft, language);
  picture.querySelectorAll("[data-qp-row]").forEach((row, i) => {
    row.classList.toggle("qp-on", view.ticked[i]);
    const tick = row.querySelector(".qp-tick");
    tick?.setAttribute("aria-pressed", String(view.ticked[i]));
    setPickable(tick, live);
  });
  say(picture.querySelector(".qp-sum"), packageSumHtml(pkg, view, language));
  say(picture.querySelector(".qp-needs"), packageNeedsHtml(pkg, view, live, language));
  if (pkg.visit) paintVisit(picture, pkg, view.ticked, language);
  return view.choice;
}

/** Focus on a row's box, after its «Tick it too» is gone: scrolled to only when it is out of sight, and no further than it takes. */
export function focusTick(picture: Element | null, row: string): void {
  const tick = picture?.querySelector<HTMLElement>(`[data-qp-row="${row}"] .qp-tick`);
  tick?.focus({ preventScroll: true });
  tick?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

/** The parts of a picture that hold a control or a link, each with a name of its own. */
const PLACES = ["[data-qp-row]", ".qp-total", ".qt-answer", ".qv-step", "[data-qv-item]", ".vc-table"];

/**
 * Where focus in `picture` goes once the card is drawn anew, best first: the same
 * control or link, else what it stood in, which does nothing when pressed. A place
 * is known by its name, since the card may have been rewritten and its rows moved;
 * the number only tells two of one name apart.
 */
export function pictureFocus(active: Element, picture: Element): (drawn: Element) => HTMLElement[] {
  const need = active.getAttribute("data-qp-need");
  const place = need !== null ? picture.querySelector(`[data-qp-row="${need}"]`) : active.closest(PLACES.join());
  const kind = PLACES.find((p) => place?.matches(p));
  const nameOf = (p: Element | null) => p?.querySelector(".qp-name, .qv-name")?.textContent ?? p?.getAttribute("aria-label") ?? "";
  const numberOf = (p: Element | null) => ["data-qp-row", "data-qv-step", "data-qv-item"].map((a) => p?.getAttribute(a) ?? "").join();
  const [name, number] = [nameOf(place), numberOf(place)];
  const links = (p: Element) => [...p.querySelectorAll<HTMLElement>("a[href]")].filter((a) => a.getAttribute("href") === active.getAttribute("href"));
  const nth = place && active.matches("a[href]") ? links(place).indexOf(active as HTMLElement) : -1;
  const mode = active.getAttribute("data-vc-mode");
  const groups = [".qp-rows", ".qv", "section.qp"].filter((g) => active.closest(g));
  const all = (p: Element, sel: string) => [...p.querySelectorAll<HTMLElement>(sel)];
  /** Those `first` holds for go first. */
  const order = <T>(list: T[], first: (t: T) => boolean) => [...list.filter(first), ...list.filter((t) => !first(t))];
  return (drawn) => {
    const places = kind ? order(all(drawn, kind).filter((p) => !p.hidden && nameOf(p) === name), (p) => numberOf(p) === number) : [];
    const same =
      need !== null
        ? all(drawn, "[data-qp-need]").filter((b) => places.some((p) => p.getAttribute("data-qp-row") === b.getAttribute("data-qp-need")))
        : nth >= 0
          ? places.flatMap((p) => links(p).slice(0, nth + 1).slice(-1))
          : active.matches("button")
            ? mode !== null ? all(drawn, `[data-vc-mode="${mode}"]`) : places.flatMap((p) => all(p, "button"))
            : [];
    return [...same, ...places, ...groups.flatMap((g) => (drawn.matches(g) ? [drawn as HTMLElement] : all(drawn, g)))];
  };
}

/** Written only when it says something else: a screen reader reads it out then. */
function say(box: Element | null, html: string): void {
  if (!box) return;
  const next = box.cloneNode(false) as Element;
  next.innerHTML = html;
  if (next.innerHTML !== box.innerHTML) box.innerHTML = next.innerHTML;
}

/** The visit under the package (`question-visit-view.ts`): each step's look, the list it stands in, and the rows that change it. */
function paintVisit(picture: Element, pkg: QuestionPackage, ticked: readonly boolean[], language: QuestionLanguage): void {
  const changed = changedSteps(pkg, ticked);
  const L = questionLabels(language).visit;
  picture.querySelectorAll("[data-qv-step]").forEach((step) => {
    const on = changed[Number(step.getAttribute("data-qv-step"))]!;
    step.classList.toggle("qv-on", on);
    step.querySelector(".qv-changed")?.toggleAttribute("hidden", !on);
  });
  picture.querySelectorAll("[data-qv-item]").forEach((item) => {
    const i = Number(item.getAttribute("data-qv-item"));
    const on = changed[i]!;
    say(item.querySelector(".qv-cause"), changedByHtml(pkg, i, ticked, language));
    item.toggleAttribute("hidden", on !== (item.getAttribute("data-qv-list") === "on"));
  });
  const n = changed.filter(Boolean).length;
  for (const [list, count] of [["on", n], ["off", changed.length - n]] as const) {
    const said = picture.querySelector(`[data-qv-count="${list}"]`);
    if (said) said.textContent = L.of(count, changed.length);
    picture.querySelector(`[data-qv-none="${list}"]`)?.toggleAttribute("hidden", count > 0);
  }
}

/**
 * Pointing at a step of a visit, or moving to it with the keyboard, lights its rows
 * in the package, and a row lights its steps; the arrow keys move along the steps.
 * One set of listeners on the document, for the reader, the Your work board and an
 * exported file, which carries this function's own source: it may use its argument
 * and nothing else of this module.
 */
export function wireVisits(doc: Document): void {
  const PART = "[data-qv-rows], [data-qp-row]";
  const light = (part: Element | null) => {
    const plot = part?.closest(".qt-plot") ?? null;
    const row = part?.getAttribute("data-qp-row") ?? null;
    const rows = row !== null ? [row] : (part?.getAttribute("data-qv-rows") ?? "").split(" ");
    const lit = new Set<Element>();
    if (plot?.querySelector(".qv")) {
      plot.querySelectorAll(PART).forEach((el) => {
        const own = el.getAttribute("data-qp-row");
        const named = own !== null ? [own] : (el.getAttribute("data-qv-rows") ?? "").split(" ");
        // A row lights its steps, and a step its rows: not the other steps of that row.
        if (el === part || ((own === null) !== (row === null) && named.some((r) => rows.includes(r)))) lit.add(el);
      });
    }
    doc.querySelectorAll(".qv-lit").forEach((el) => { if (!lit.has(el)) el.classList.remove("qv-lit"); });
    lit.forEach((el) => el.classList.add("qv-lit"));
  };
  const partOf = (target: EventTarget | null) => (target as Element | null)?.closest?.(PART) ?? null;
  // With the pointer on no part, the one that has focus stays lit.
  doc.addEventListener("pointerover", (e) => light(partOf(e.target) ?? partOf(doc.activeElement)));
  doc.addEventListener("focusin", (e) => {
    light(partOf(e.target));
    // The strip is one stop for Tab: the step that has focus, however it got it.
    const step = (e.target as Element | null)?.closest?.("[data-qv-step]");
    step?.closest(".qv-strip")!.querySelectorAll("[data-qv-step]").forEach((s) => s.setAttribute("tabindex", s === step ? "0" : "-1"));
  });
  doc.addEventListener("focusout", (e) => { if (!e.relatedTarget) light(null); });
  // The browser leaves a step that is partly seen where it is. Only the strip is moved, until the step
  // is clear of both shaded edges (`.qv-lane::before` and `::after`), its focus ring too; one wider than the room shows its start.
  const EDGE = 16;
  const showWhole = (target: EventTarget | null) => {
    const step = (target as Element | null)?.closest?.("[data-qv-step]");
    const strip = step?.closest(".qv-strip");
    const who = step?.parentElement?.querySelector(".qv-who");
    if (!step || !strip || !who) return;
    const at = step.getBoundingClientRect();
    const left = who.getBoundingClientRect().right + EDGE;
    const right = strip.getBoundingClientRect().left + strip.clientLeft + strip.clientWidth - EDGE;
    if (at.left < left || at.width > right - left) strip.scrollLeft += at.left - left;
    else if (at.right > right) strip.scrollLeft += at.right - right;
  };
  // Tab lands here on keyup. Not on focus: a press with the mouse, or a card drawn anew, must not move the strip.
  doc.addEventListener("keyup", (e) => { if (e.key === "Tab") showWhole(e.target); });
  doc.addEventListener("keydown", (e) => {
    const step = (e.target as Element | null)?.closest?.("[data-qv-step]");
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = [...step.closest(".qv-strip")!.querySelectorAll<HTMLElement>("[data-qv-step]")].sort((a, b) => Number(a.dataset.qvStep) - Number(b.dataset.qvStep));
    const at = all.indexOf(step as HTMLElement);
    const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = all[Math.min(all.length - 1, Math.max(0, to))]!;
    showWhole(next);
    // The page stays, unless the step's lane is out of the window: focus must be seen.
    const now = next.getBoundingClientRect();
    next.focus({ preventScroll: next.contains(doc.elementFromPoint(now.left + 5, now.top + now.height / 2)) });
  });
}
