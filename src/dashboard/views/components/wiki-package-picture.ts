/// <reference lib="dom" />
/**
 * «Choose a package» on the page: its data read off the server's picture, and
 * the picture drawn for one answer. The answer card's client draws the form or
 * the saved answer with it, and the page export draws no answer at all. What to
 * draw is `packageView`'s (`src/format/question-package.ts`), as on the server.
 */
import { changedSteps, packageNeedsHtml, packageSumHtml, packageView, type AnswerDraft, type QuestionPackage } from "../../../format/question-package.ts";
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
  if (pkg.visit) paintVisit(picture, changedSteps(pkg, view.ticked), language);
  return view.choice;
}

/** Written only when it says something else: a screen reader reads it out then. */
function say(box: Element | null, html: string): void {
  if (!box) return;
  const next = box.cloneNode(false) as Element;
  next.innerHTML = html;
  if (next.innerHTML !== box.innerHTML) box.innerHTML = next.innerHTML;
}

/** The visit under the package (`question-visit-view.ts`): each step's look and the list it stands in. */
function paintVisit(picture: Element, changed: readonly boolean[], language: QuestionLanguage): void {
  const L = questionLabels(language).visit;
  picture.querySelectorAll("[data-qv-step]").forEach((step) => {
    const on = changed[Number(step.getAttribute("data-qv-step"))]!;
    step.classList.toggle("qv-on", on);
    step.querySelector(".qv-changed")?.toggleAttribute("hidden", !on);
  });
  picture.querySelectorAll("[data-qv-item]").forEach((item) => {
    const on = changed[Number(item.getAttribute("data-qv-item"))]!;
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
  doc.addEventListener("focusin", (e) => light(partOf(e.target)));
  doc.addEventListener("focusout", (e) => { if (!e.relatedTarget) light(null); });
  doc.addEventListener("keydown", (e) => {
    const step = (e.target as Element | null)?.closest?.("[data-qv-step]");
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = [...step.closest(".qv-strip")!.querySelectorAll<HTMLElement>("[data-qv-step]")].sort((a, b) => Number(a.dataset.qvStep) - Number(b.dataset.qvStep));
    const at = all.indexOf(step as HTMLElement);
    const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = all[Math.min(all.length - 1, Math.max(0, to))]!;
    all.forEach((s) => s.setAttribute("tabindex", s === next ? "0" : "-1"));
    next.focus();
  });
}
