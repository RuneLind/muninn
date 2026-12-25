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
    if (!say) return;
    say.textContent = on ? (dot.dataset.cbSay ?? "") : "";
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

  /** Where each picture's line stands: the slider's own value is ahead of it while it is moved. */
  const lines = new WeakMap<HTMLElement, number>();
  const lineOf = (box: HTMLElement) => lines.get(box) ?? Number(rangeOf(box).getAttribute("value"));

  /** Run `draw`, and leave every scroll position as it was. A page scrolled to its end and made shorter would move the
   *  picture under the pointer: the board then gets the missing height as margin, for as long as it is missing. */
  const inPlace = (box: HTMLElement, draw: () => void) => {
    const scrolled: { el: Element; top: number }[] = [];
    for (let el: Element | null = box; el; el = el.parentElement) if (el.scrollTop > 0) scrolled.push({ el, top: el.scrollTop });
    const board = box.closest<HTMLElement>(".caseboard");
    if (board) board.style.marginBlockEnd = "";
    draw();
    if (!board || !scrolled.length) return;
    const own = parseFloat(doc.defaultView!.getComputedStyle(board).marginBlockEnd) || 0;
    const missing = () => Math.ceil(Math.max(...scrolled.map(({ el, top }) => top - el.scrollTop)));
    // Again when that is too little: a page now shorter than its window, or a larger margin below the board, takes some of it.
    for (let i = 0, room = 0, more = missing(); more > 0 && i < 4; i++, more = missing()) {
      room += more;
      board.style.marginBlockEnd = `${own + room}px`;
      for (const { el, top } of scrolled) el.scrollTo({ top, behavior: "instant" });
    }
  };

  /** Draw the picture with the line where it stands. */
  const paint = (box: HTMLElement) => inPlace(box, () => {
    const range = rangeOf(box);
    const limit = lineOf(box);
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
    // Only the marks the line passed: their names are not in a live region, so nothing is read out.
    box.querySelectorAll<HTMLElement>(".cbl-mark").forEach((m) => {
      const past = Number(m.dataset.cblV) > limit;
      if (past === m.hasAttribute("data-cbl-past")) return;
      m.toggleAttribute("data-cbl-past", past);
      m.setAttribute("aria-label", past ? `${m.title}, ${box.dataset.cblPastWord}` : m.title);
    });
    const ended = Array.from(box.querySelectorAll<HTMLElement>("[data-cbl-side=over] [data-cbl-by]"))
      .filter((part) => now.over.by[part.dataset.cblBy ?? ""])
      .map((part) => `${now.over.by[part.dataset.cblBy!]} ${part.dataset.cblSay}`);
    range.setAttribute("aria-valuetext", `${now.value}${box.dataset.cblUnit ?? ""}. Over: ${[now.over.total, ...ended].join(", ")}`);
    const more = box.querySelector<HTMLElement>(".cbl-more")!;
    const all = more.getAttribute("aria-expanded") === "true";
    const most = Number(box.dataset.cblListed);
    let over = 0;
    for (const { li, v } of rows) li.hidden = !(v > limit && (over++ < most || all));
    box.querySelector<HTMLElement>(".cbl-over")!.hidden = over === 0;
    more.hidden = over <= most;
    const cut = box.querySelector<HTMLElement>("[data-cbl-cut]")!;
    cut.textContent = over > most && !all ? cut.dataset.cblCut!.replace("987654321", String(over)) : "";
    more.textContent = (all ? more.dataset.cblFewer : more.dataset.cblMore?.replace("987654321", String(over))) ?? "";
  });

  /** Put the line on the stop nearest `to`; with `way`, at least one stop that way (1 up, -1 down). */
  const setLine = (box: HTMLElement, to: number, way = 0) => {
    const { stops } = configOf(box);
    const was = lineOf(box);
    const now = stops.indexOf(was);
    let i = stops.reduce((best, s, j) => (Math.abs(s - to) < Math.abs(stops[best]! - to) ? j : best), 0);
    if ((i - now) * way <= 0 && way) i = Math.min(stops.length - 1, Math.max(0, now + way));
    rangeOf(box).value = String(stops[i]);
    if (stops[i] === was) return;
    lines.set(box, stops[i]!);
    paint(box);
  };

  // The slider has no step of its own (`step="any"`): these keys, and every move the browser makes, end on a stop.
  const KEYS: Record<string, [way: number, tenths: number]> = {
    ArrowRight: [1, 0], ArrowUp: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [-1, 0], PageUp: [1, 1], PageDown: [-1, 1], Home: [-1, 10], End: [1, 10],
  };
  doc.addEventListener("keydown", (e) => {
    const box = pictureOf(at(e)?.closest?.("input.cbl-range"), ".cbl");
    const key = KEYS[e.key];
    if (!box || !key || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const { lo, hi } = configOf(box);
    setLine(box, lineOf(box) + (key[0] * key[1] * (hi - lo)) / 10, key[0]);
  });
  /** The slider a pointer holds down: what it sends is a drag, and all else is a push. The browser says each move of a
   *  drag before its `input`, so a drag that goes on after `end` or `blur` is known again by its next move. */
  let held: { range: Element; id: number } | null = null;
  const hold = (e: PointerEvent) => {
    const range = at(e)?.closest?.("input.cbl-range");
    if (range && e.buttons & 1) held = { range, id: e.pointerId };
  };
  doc.addEventListener("pointerdown", hold);
  doc.addEventListener("input", (e) => {
    const range = at(e)?.closest?.<HTMLInputElement>("input.cbl-range");
    const box = pictureOf(range, ".cbl");
    if (!range || !box) return;
    const to = Number(range.value);
    // A push from a screen reader can be shorter than half a stop, and must still move the line.
    setLine(box, to, range === held?.range ? 0 : Math.sign(to - lineOf(box)));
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
    const r = plot.getBoundingClientRect();
    const v = cfg.lo + ((clientX - dx - r.left) / r.width) * (cfg.hi - cfg.lo + 2 * cfg.half) - 2 * cfg.half;
    setLine(box, v);
  };
  doc.addEventListener("pointerdown", (e) => {
    const plot = at(e)?.closest?.(".cbl-marks");
    const box = pictureOf(plot, ".cbl");
    if (!plot || !box || e.button !== 0 || e.ctrlKey || at(e)!.closest("button.cb-dot") || !doc.documentElement.classList.contains("cbl-js")) return;
    // A handle held off its middle keeps that distance, so the line does not jump.
    const line = at(e)!.closest(".cbl-grip") && plot.querySelector(".cbl-line")!.getBoundingClientRect();
    // A finger beside the handle may be the start of a scroll: the line waits for a move sideways.
    const from = e.pointerType === "touch" && !line ? { x: e.clientX, y: e.clientY } : null;
    drag = { box, plot, id: e.pointerId, dx: line ? e.clientX - (line.left + line.width / 2) : 0, from };
    if (!from) moveTo(e.clientX);
  });
  doc.addEventListener("pointermove", (e) => {
    // The main button is up, and the page never heard it: a menu or another window took the `pointerup`.
    if (!(e.buttons & 1)) return end(e);
    hold(e);
    if (drag?.id !== e.pointerId) return;
    if (drag.from && Math.abs(e.clientX - drag.from.x) <= Math.max(8, Math.abs(e.clientY - drag.from.y))) return;
    drag.from = null;
    moveTo(e.clientX);
  });
  const end = (e: PointerEvent) => {
    if (held?.id === e.pointerId) held = null;
    if (drag?.id !== e.pointerId) return;
    // The arrow keys go on from where the drag ended.
    if (e.type === "pointerup") rangeOf(drag.box).focus({ preventScroll: true });
    drag = null;
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) doc.addEventListener(type, end);
  doc.defaultView?.addEventListener("blur", () => (held = drag = null));
  // The slider and the buttons show only where this runs.
  doc.documentElement.classList.add("cbl-js");
}
