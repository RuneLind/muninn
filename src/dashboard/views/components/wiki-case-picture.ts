/**
 * The two pictures a `<CaseBoard>` draws on the /wiki reader: the squares of
 * `view="dots"` and the marks and the line of `view="limit"`
 * (`src/format/case-dots-view.ts`, `case-limit-view.ts`).
 *
 * `installCasePictures` also runs in an exported page, by its own source text
 * (`scripts/wiki-export-html-lib.ts`), so it uses nothing outside itself: what
 * it shares with the server comes in as `stateOf`.
 */
import type { caseLimitState, CaseLimitConfig } from "../../../format/case-limit.ts";

export function installCasePictures(doc: Document, stateOf: typeof caseLimitState): void {
  const at = (e: Event) => e.target as Element | null;
  /** The picture a node stands in; a peek's copy is none. */
  const pictureOf = (el: Element | null | undefined, sel: string) => {
    const box = el?.closest?.<HTMLElement>(sel) ?? null;
    return box && !box.closest(".wiki-ref-peek") ? box : null;
  };

  // A mark or square: one is pressed, and the live line says its case; pressing it again releases it.
  doc.addEventListener("click", (e) => {
    const dot = at(e)?.closest?.<HTMLElement>("button.cb-dot");
    const box = pictureOf(dot, ".cb-dots, .cbl");
    if (!dot || !box) return;
    const on = dot.getAttribute("aria-pressed") !== "true";
    box.querySelectorAll<HTMLElement>("button.cb-dot").forEach((b) => {
      b.setAttribute("aria-pressed", String(on && b === dot));
      b.setAttribute("tabindex", b === dot ? "0" : "-1");
    });
    const say = box.querySelector<HTMLElement>(".cb-dots-say");
    if (say) say.textContent = on ? (dot.dataset.cbSay ?? "") : "";
  });

  // The marks are one tab stop; the arrow keys, Home and End move between them.
  doc.addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const dot = at(e)?.closest?.<HTMLElement>("button.cb-dot");
    const box = dot?.closest(".cb-dots, .cbl");
    if (!dot || !box) return;
    // A square a lens hides is skipped.
    const all = Array.from(box.querySelectorAll<HTMLElement>("button.cb-dot")).filter((b) => b === dot || b.getClientRects().length > 0);
    const i = all.indexOf(dot);
    // Right means the previous square under rtl; Up, Down, Home and End do not flip.
    const ahead = doc.defaultView?.getComputedStyle(dot).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const forward = e.key === ahead || e.key === "ArrowDown";
    const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : forward ? Math.min(i + 1, all.length - 1) : Math.max(i - 1, 0);
    e.preventDefault();
    box.querySelectorAll<HTMLElement>("button.cb-dot").forEach((b) => b.setAttribute("tabindex", b === all[next] ? "0" : "-1"));
    all[next]?.focus();
  });

  const configOf = (box: HTMLElement) => JSON.parse(box.dataset.cbl ?? "{}") as CaseLimitConfig;
  const rangeOf = (box: HTMLElement) => box.querySelector<HTMLInputElement>("input.cbl-range")!;

  /** Draw the picture with the line where the slider stands. */
  const paint = (box: HTMLElement) => {
    const range = rangeOf(box);
    const limit = Number(range.value);
    const rows = Array.from(box.querySelectorAll<HTMLElement>(".cbl-list > li"), (li) => ({ li, v: Number(li.dataset.cblV), status: li.dataset.cblS ?? "" }));
    const now = stateOf(configOf(box), rows, limit);
    box.style.setProperty("--cbl-x", `${now.x}%`);
    box.querySelectorAll("[data-cbl-value]").forEach((el) => (el.textContent = now.value));
    box.querySelectorAll<HTMLElement>("[data-cbl-side]").forEach((p) => {
      const side = p.dataset.cblSide === "over" ? now.over : now.under;
      p.querySelector("[data-cbl-total]")!.textContent = side.total;
      p.querySelectorAll<HTMLElement>("[data-cbl-by]").forEach((part) => {
        part.querySelector("[data-cbl-n]")!.textContent = String(side.by[part.dataset.cblBy ?? ""] ?? 0);
      });
    });
    range.setAttribute("aria-valuetext", `${now.value}${box.dataset.cblUnit ?? ""}. Over: ${now.over.total}`);
    const more = box.querySelector<HTMLElement>(".cbl-more")!;
    const all = more.getAttribute("aria-expanded") === "true";
    const most = Number(box.dataset.cblListed);
    let over = 0;
    for (const { li, v } of rows) li.hidden = !(v > limit && (over++ < most || all));
    box.querySelector<HTMLElement>(".cbl-over")!.hidden = over === 0;
    more.hidden = over <= most;
    more.textContent = (all ? more.dataset.cblFewer : more.dataset.cblMore?.replace("987654321", String(over))) ?? "";
  };

  doc.addEventListener("input", (e) => {
    const box = pictureOf(at(e)?.closest?.("input.cbl-range"), ".cbl");
    if (box) paint(box);
  });
  doc.addEventListener("click", (e) => {
    const more = at(e)?.closest?.(".cbl-more");
    const box = pictureOf(more, ".cbl");
    if (!more || !box) return;
    more.setAttribute("aria-expanded", String(more.getAttribute("aria-expanded") !== "true"));
    paint(box);
  });

  // The line is dragged by its handle, or from anywhere on the picture that is no mark.
  let drag: { box: HTMLElement; plot: Element; id: number; dx: number; from: { x: number; y: number } | null } | null = null;
  const moveTo = (clientX: number) => {
    if (!drag) return;
    const { box, plot, dx } = drag;
    const cfg = configOf(box);
    const range = rangeOf(box);
    const r = plot.getBoundingClientRect();
    const v = cfg.lo + ((clientX - dx - r.left) / r.width) * (cfg.hi - cfg.lo + 2 * cfg.half) - 2 * cfg.half;
    const to = Math.min(cfg.hi, Math.max(cfg.lo, cfg.lo + Math.round((v - cfg.lo) / cfg.step) * cfg.step)).toFixed(cfg.dec);
    if (Number(to) === Number(range.value)) return;
    range.value = to;
    paint(box);
  };
  doc.addEventListener("pointerdown", (e) => {
    const plot = at(e)?.closest?.(".cbl-marks");
    const box = pictureOf(plot, ".cbl");
    if (!plot || !box || e.button !== 0 || at(e)!.closest("button.cb-dot") || !doc.documentElement.classList.contains("cbl-js")) return;
    // A handle held off its middle keeps that distance, so the line does not jump.
    const line = at(e)!.closest(".cbl-grip") && plot.querySelector(".cbl-line")!.getBoundingClientRect();
    // A finger beside the handle may be the start of a scroll: the line waits for a move sideways.
    const from = e.pointerType === "touch" && !line ? { x: e.clientX, y: e.clientY } : null;
    drag = { box, plot, id: e.pointerId, dx: line ? e.clientX - (line.left + line.width / 2) : 0, from };
    if (!from) moveTo(e.clientX);
  });
  doc.addEventListener("pointermove", (e) => {
    if (drag?.id !== e.pointerId) return;
    if (drag.from && Math.abs(e.clientX - drag.from.x) <= Math.max(8, Math.abs(e.clientY - drag.from.y))) return;
    drag.from = null;
    moveTo(e.clientX);
  });
  const end = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    // The arrow keys go on from where the drag ended.
    if (e.type === "pointerup") rangeOf(drag.box).focus({ preventScroll: true });
    drag = null;
  };
  doc.addEventListener("pointerup", end);
  doc.addEventListener("pointercancel", end);
  // The slider and the buttons show only where this runs.
  doc.documentElement.classList.add("cbl-js");
}
