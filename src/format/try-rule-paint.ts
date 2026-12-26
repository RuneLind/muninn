/**
 * The part of a `<TryRule>` that runs in the browser: it shows one of the stops
 * the server worked out (`try-rule-stops.ts`), and does no sum of the rule's.
 *
 * ⚠️ {@link wireTryRules}, {@link tryRuleReader} and {@link formatNumber} are also
 * written into an exported page by their source (`Function.toString`,
 * `scripts/wiki-export-html-lib.ts`). So each stands on its own: no import and no
 * other name from this file; the first gets the other two as arguments.
 */

/** How one kind of number is written: decimals, and the text around it. */
export interface NumberFormat {
  d: number;
  pre: string;
  post: string;
  /** The decimal sign, and the sign between thousands. */
  dec: string;
  grp: string;
  /** Drop zeros at the end of the decimals. A whole number never has any. */
  trim: boolean;
}

/** All a picture needs. Every number is whole, in units of its format's last decimal. A part that would divide by 0 has none at that stop. */
export interface TryRuleData {
  /** Series, each `[format, values]`; the values as {@link tryRuleReader} unpacks them. The first is the slider's. */
  v: [number, string][];
  f: NumberFormat[];
  /** Per set of numbers: the axis's ends, the answer's series, and `[first stop, sentence, field]` along the slider. */
  s: { y: [number, number]; a: number; z: [number, number, number][] }[];
  /** The sentences: text, and the series whose value stands there. */
  t: (string | number)[][];
  /** Per example: its stop, its set, and the line that names the numbers it changed. */
  e: [number, number, string][];
  /** The answer's name. */
  n: string;
}

export interface TryRuleReader {
  /** The slider's values, as numbers. */
  stops: number[];
  show: (series: number, stop: number) => string;
  value: (series: number, stop: number) => number;
  /** Which field a stop is in, and the sentence for it. */
  field: (set: number, stop: number) => number;
  sentence: (set: number, stop: number) => string;
}

export function formatNumber(n: bigint, f: NumberFormat): string {
  const digits = String(n < 0n ? -n : n).padStart(f.d + 1, "0");
  const whole = digits.slice(0, digits.length - f.d);
  let part = digits.slice(digits.length - f.d);
  if (/^0*$/.test(part)) part = "";
  else if (f.trim) part = part.replace(/0+$/, "");
  return (n < 0n ? "−" : "") + f.pre + (f.grp ? whole.replace(/\B(?=(\d{3})+$)/g, f.grp) : whole) + (part && f.dec + part) + f.post;
}

export function tryRuleReader(data: TryRuleData, format: typeof formatNumber): TryRuleReader {
  // «7 3*20 ? -1» is 7, then twenty steps of 3, then no value, then one step of -1.
  const series = data.v.map(([, packed]) => {
    const out: (bigint | null)[] = [];
    let now = 0n;
    for (const step of packed.split(" ")) {
      const [by, times = "1"] = step.split("*");
      if (by === "?") out.push(null);
      else for (let i = 0; i < Number(times); i++) out.push((now += BigInt(by!)));
    }
    return out;
  });
  const formatOf = (k: number) => data.f[data.v[k]![0]]!;
  const value = (k: number, stop: number) => Number(series[k]![stop]!) / 10 ** formatOf(k).d;
  const show = (k: number, stop: number) => {
    const n = series[k]![stop]!;
    return n === null ? "–" : format(n, formatOf(k));
  };
  const place = (set: number, stop: number) => data.s[set]!.z.filter(([first]) => first <= stop).at(-1)!;
  return {
    stops: series[0]!.map((_, i) => value(0, i)),
    value,
    show,
    field: (set, stop) => place(set, stop)[2],
    sentence: (set, stop) => data.t[place(set, stop)[1]]!.map((p) => (typeof p === "number" ? show(p, stop) : p)).join(""),
  };
}

/** Answers the sliders, examples and pictures of every `<TryRule>` in `doc`,
 *  also of those drawn later: the listeners are the document's. */
export function wireTryRules(doc: Document, read: typeof tryRuleReader, format: typeof formatNumber): void {
  const known = new WeakMap<Element, { data: TryRuleData; reader: TryRuleReader }>();
  const plotOf = (target: EventTarget | null) => {
    const plot = (target as Element | null)?.closest?.<HTMLElement>("section.try > .try-plot") ?? null;
    return plot?.closest(".wiki-ref-peek") ? null : plot;
  };
  const rule = (plot: HTMLElement) => {
    let k = known.get(plot);
    if (!k) {
      const data = JSON.parse(plot.dataset.tryRule!) as TryRuleData;
      known.set(plot, (k = { data, reader: read(data, format) }));
    }
    return k;
  };
  const nearest = (stops: number[], x: number) => stops.reduce((best, s, i) => (Math.abs(s - x) < Math.abs(stops[best]! - x) ? i : best), 0);

  /** Shows one stop. `example`: the one whose numbers count, or -1 for the rule's own. */
  const show = (plot: HTMLElement, stop: number, example: number, speak: boolean) => {
    const { data, reader } = rule(plot);
    const set = example < 0 ? 0 : data.e[example]![1];
    const { y, a } = data.s[set]!;
    const text = (sel: string, t: string) => {
      const el = plot.querySelector(sel);
      if (el && el.textContent !== t) el.textContent = t;
    };
    plot.dataset.tryExample = String(example);
    // The slider speaks for itself; a button's result is said by the text.
    plot.querySelector(".try-say")!.setAttribute("aria-live", speak ? "polite" : "off");
    text("[data-try-x]", reader.show(0, stop));
    text("[data-try-answer]", reader.show(a, stop));
    text(".try-why", reader.sentence(set, stop));
    text("[data-try-changed]", example < 0 ? "" : data.e[example]![2]);
    plot.querySelector<HTMLElement>(".try-note")!.hidden = set === 0;
    plot.querySelectorAll<HTMLElement>("[data-try-set]").forEach((el) => (el.hidden = el.dataset.trySet !== String(set)));
    const [first, last] = [reader.stops[0]!, reader.stops[reader.stops.length - 1]!];
    const left = `${((reader.stops[stop]! - first) / (last - first)) * 100}%`;
    const area = plot.querySelector(`[data-try-set="${set}"] .try-area`)!;
    area.querySelector<HTMLElement>(".try-hair")!.style.left = left;
    const dot = area.querySelector<HTMLElement>(".try-dot")!;
    dot.style.left = left;
    dot.style.top = `${((y[1] - reader.value(a, stop)) / (y[1] - y[0])) * 100}%`;
    const now = reader.field(set, stop);
    plot.querySelectorAll(`[data-try-set="${set}"] [data-try-field]`).forEach((el) => el.classList.toggle("try-now", el.getAttribute("data-try-field") === String(now)));
    const slider = plot.querySelector<HTMLInputElement>("input.try-slider")!;
    if (Number(slider.value) !== reader.stops[stop]) slider.value = String(reader.stops[stop]);
    slider.setAttribute("aria-valuetext", `${reader.show(0, stop)}, ${data.n} ${reader.show(a, stop)}`);
    plot.querySelectorAll("button[data-try-example]").forEach((b, i) => {
      const [at, its] = data.e[i]!;
      b.setAttribute("aria-pressed", String(at === stop && its === set && (set === 0 || i === example)));
    });
  };
  const example = (plot: HTMLElement) => Number(plot.dataset.tryExample);
  const stopNow = (plot: HTMLElement) => nearest(rule(plot).reader.stops, Number(plot.querySelector<HTMLInputElement>("input.try-slider")!.value));

  doc.addEventListener("click", (e) => {
    const button = (e.target as Element | null)?.closest?.<HTMLElement>("button[data-try-example], button[data-try-own]");
    const plot = button ? plotOf(button) : null;
    if (!button || !plot) return;
    if (button.dataset.tryOwn === undefined) {
      const i = Number(button.dataset.tryExample);
      return show(plot, rule(plot).data.e[i]![0], i, true);
    }
    show(plot, stopNow(plot), -1, true);
    // The button is gone with its line, so the slider takes the focus.
    plot.querySelector<HTMLElement>("input.try-slider")!.focus();
  });
  doc.addEventListener("input", (e) => {
    const plot = (e.target as Element | null)?.matches?.("input.try-slider") ? plotOf(e.target) : null;
    if (plot) show(plot, stopNow(plot), example(plot), false);
  });
  // A key goes one stop, or a tenth of the way; the browser would go past the stops.
  doc.addEventListener("keydown", (e) => {
    const plot = (e.target as Element | null)?.matches?.("input.try-slider") ? plotOf(e.target) : null;
    if (!plot || e.ctrlKey || e.metaKey || e.altKey) return;
    const last = rule(plot).reader.stops.length - 1;
    const leap = Math.max(2, Math.round(last / 10));
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: leap, PageDown: -leap, Home: -last, End: last }[e.key];
    if (!by) return;
    e.preventDefault();
    show(plot, Math.min(last, Math.max(0, stopNow(plot) + by)), example(plot), false);
  });
  const drag = (area: Element, plot: HTMLElement, x: number) => {
    const box = area.getBoundingClientRect();
    const { stops } = rule(plot).reader;
    const at = Math.min(1, Math.max(0, (x - box.left) / box.width));
    show(plot, nearest(stops, stops[0]! + at * (stops[stops.length - 1]! - stops[0]!)), example(plot), false);
  };
  // A finger that may be scrolling the page: nothing moves until it goes sideways
  // or is let go where it came down. `from` is the stop to go back to.
  let finger: { id: number; area: Element; plot: HTMLElement; x: number; y: number; from: number; drags: boolean; stops: boolean } | null = null;
  // A page that coasts scrolls in every frame, under 100 ms apart in every run. A finger
  // that comes down within 150 ms of that `stops` the page, and is no tap.
  const scrolled = new WeakMap<Node, number>();
  doc.addEventListener("scroll", (e) => {
    const page = e.target as Node;
    scrolled.set(page, e.timeStamp);
    if (finger && page.contains(finger.area)) finger.stops = true;
  }, { capture: true, passive: true });
  const coasts = (area: Element, now: number) => {
    for (let at: Node | null = area; at; at = at.parentNode) if (now - (scrolled.get(at) ?? -Infinity) < 150) return true;
    return false;
  };
  // The picture's area stays in place while it is dragged in, and holds the pointer.
  doc.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch" && !e.isPrimary) {
      // A second finger is no tap, and does not take over a drag.
      if (!finger?.drags) finger = null;
      return;
    }
    const area = (e.target as Element | null)?.closest?.(".try-area");
    const plot = area ? plotOf(area) : null;
    if (!area || !plot || e.button !== 0) return;
    area.setPointerCapture(e.pointerId);
    if (e.pointerType === "touch") finger = { id: e.pointerId, area, plot, x: e.clientX, y: e.clientY, from: stopNow(plot), drags: false, stops: coasts(area, e.timeStamp) };
    else drag(area, plot, e.clientX);
  });
  doc.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") {
      if (finger?.id !== e.pointerId) return;
      const [across, down] = [Math.abs(e.clientX - finger.x), Math.abs(e.clientY - finger.y)];
      if (!finger.drags && Math.max(across, down) < 10) return;
      if (finger.drags || across > down) {
        finger.drags = true;
        drag(finger.area, finger.plot, e.clientX);
      } else finger = null;
      return;
    }
    const area = e.target as Element | null;
    const plot = area?.matches?.(".try-area") && area.hasPointerCapture(e.pointerId) ? plotOf(area) : null;
    if (plot) drag(area!, plot, e.clientX);
  });
  doc.addEventListener("pointerup", (e) => {
    if (finger?.id !== e.pointerId) return;
    if (!finger.drags && !finger.stops) drag(finger.area, finger.plot, e.clientX);
    finger = null;
  });
  // The browser took the finger, to scroll or for a gesture of its own.
  doc.addEventListener("pointercancel", (e) => {
    if (finger?.id !== e.pointerId) return;
    if (finger.drags) show(finger.plot, finger.from, example(finger.plot), false);
    finger = null;
  });
  // Shows the slider and the buttons (`tryRuleCss`).
  doc.documentElement.classList.add("try-js");
}
