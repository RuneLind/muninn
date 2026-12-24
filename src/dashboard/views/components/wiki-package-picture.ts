/// <reference lib="dom" />
/**
 * «Choose a package» on the page: its data read off the server's picture, and
 * the picture drawn for one answer. The answer card's client draws the form or
 * the saved answer with it, and the page export draws no answer at all. What to
 * draw is `packageView`'s (`src/format/question-package.ts`), as on the server.
 */
import { packageSumHtml, packageView, type AnswerDraft, type QuestionPackage } from "../../../format/question-package.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";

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

/** Draw `draft` in place, so focus stays, and return the answer to mark, or null. */
export function paintPackage(picture: Element, pkg: QuestionPackage, draft: AnswerDraft, live: boolean, language: QuestionLanguage): string | null {
  const view = packageView(pkg, draft, language);
  picture.querySelectorAll("[data-qp-row]").forEach((row, i) => {
    row.classList.toggle("qp-on", view.ticked[i]);
    const tick = row.querySelector(".qp-tick");
    tick?.setAttribute("aria-pressed", String(view.ticked[i]));
    setPickable(tick, live);
  });
  const sum = picture.querySelector(".qp-sum");
  if (sum) {
    // Written only when it says something else: a screen reader reads it out then.
    const next = sum.cloneNode(false) as Element;
    next.innerHTML = packageSumHtml(pkg, view, language);
    if (next.innerHTML !== sum.innerHTML) sum.innerHTML = next.innerHTML;
  }
  return view.choice;
}
