/**
 * WCAG contrast, measured in the browser.
 *
 * Its own module because three rail specs (`wiki-rail-series`,
 * `wiki-rail-families`, `wiki-rail-attachments`) each carried a byte-identical
 * copy: the rule the rail is judged against is one rule, and three copies is
 * three places for it to drift while every spec keeps passing.
 */
import type { JSHandle, Locator, Page } from "@playwright/test";
import { PALETTES } from "../src/dashboard/views/components/palettes.ts";

/** A computed CSS colour as sRGB 0–255 channels plus a 0–1 alpha. */
type Rgba = [number, number, number, number];

/**
 * A function, living in the page, that reads ANY computed colour as sRGB.
 *
 * `rgb()`/`rgba()` and an in-gamut `color(srgb …)` are read exactly. Every
 * other colour, including a `color(srgb …)` with a negative, `none` or
 * over-1 channel, goes through one canvas pixel, so the browser does the
 * conversion (and the clamping): a
 * relative colour such as bold's `oklch(from currentColor …)` computes to
 * `oklch(…)`, whose numbers read as RGB channels are near-black.
 *
 * Pass the handle into an `evaluate` to share one parser across specs.
 */
export function colorParser(page: Page): Promise<JSHandle<(c: string) => Rgba>> {
  return page.evaluateHandle(() => {
    const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    return (c: string): Rgba => {
      const n = c.match(/[\d.]+/g)?.map(Number) ?? [];
      if (/^rgba?\(/.test(c)) return [n[0]!, n[1]!, n[2]!, n.length > 3 ? n[3]! : 1];
      if (c.startsWith("color(srgb ") && !/-|none/.test(c) && n.slice(0, 3).every((v) => v <= 1)) return [n[0]! * 255, n[1]! * 255, n[2]! * 255, n.length > 3 ? n[3]! : 1];
      cv.clearRect(0, 0, 1, 1);
      cv.fillStyle = c;
      cv.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = cv.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
  });
}

/**
 * The contrast of an element's text against the nearest ancestor that really
 * PAINTS a background — including whatever a `:hover` has put there.
 *
 * Measured rather than asserted against a token name, because a
 * `toHaveCSS("color", …)` assertion cannot see what is behind the text and a
 * token that reads fine on one surface is unreadable on the next.
 */
export async function contrastOf(locator: Locator): Promise<number> {
  const parse = await colorParser(locator.page());
  return locator.evaluate((el, parse) => {
    const lum = (c: string): number => {
      const [r, g, b] = parse(c);
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    let node: HTMLElement | null = el as HTMLElement;
    let bg = "rgba(0, 0, 0, 0)";
    while (node) {
      const c = getComputedStyle(node).backgroundColor;
      if (c && parse(c)[3] > 0) {
        bg = c;
        break;
      }
      node = node.parentElement;
    }
    const a = lum(getComputedStyle(el).color);
    const b = lum(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, parse);
}

/**
 * The contrast of an element's text against what is really painted behind it:
 * every translucent fill between it and the first opaque one composited, as the
 * browser does — the active row's fill is a 14% tint, which a walk that stops
 * at the first non-transparent colour would read as solid.
 *
 * `withOpacity` also fades the text by every ancestor's `opacity` (and its own
 * colour alpha) over that background — what a reader sees in a dimmed box with
 * no fill of its own. Off by default, so the rail specs measure what they did.
 *
 * `fill` measures the element's own BACKGROUND instead of its text — a graphic
 * such as a bar segment, which WCAG 1.4.11 holds to 3:1 — against what its
 * ancestors paint behind it, its own alpha composited over them.
 */
export async function paintedContrast(
  locator: Locator,
  opts?: { withOpacity?: boolean; fill?: boolean },
): Promise<number> {
  const measure = await paintedMeasure(locator.page());
  return locator.evaluate((el, [withOpacity, fill, measure]) => measure(el, withOpacity, fill), [opts?.withOpacity ?? false, opts?.fill ?? false, measure] as const);
}

/** `paintedContrast`'s in-page half, `(el, withOpacity, fill) => ratio`: pass
 *  it into an `evaluate` to find and measure elements in one synchronous pass,
 *  which a repaint cannot split. */
export async function paintedMeasure(page: Page): Promise<JSHandle<(el: Element, withOpacity: boolean, fill: boolean) => number>> {
  const parse = await colorParser(page);
  return page.evaluateHandle((parse) => (el: Element, withOpacity: boolean, fill: boolean): number => {
    const rgba = (c: string) => {
      const [r, g, b, a] = parse(c);
      return { r, g, b, a };
    };
    const layers: ReturnType<typeof rgba>[] = [];
    const behind = fill ? (el as HTMLElement).parentElement : (el as HTMLElement);
    for (let n: HTMLElement | null = behind; n; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c.a === 0) continue;
      layers.push(c);
      if (c.a >= 1) break;
    }
    let bg = { r: 255, g: 255, b: 255 };
    for (const l of layers.reverse()) {
      bg = { r: l.r * l.a + bg.r * (1 - l.a), g: l.g * l.a + bg.g * (1 - l.a), b: l.b * l.a + bg.b * (1 - l.a) };
    }
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const ch = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    let fg = rgba(getComputedStyle(el)[fill ? "backgroundColor" : "color"]);
    if (fill) {
      fg = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 };
    } else if (withOpacity) {
      let alpha = fg.a;
      for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) {
        alpha *= Number(getComputedStyle(n).opacity);
      }
      fg = { r: fg.r * alpha + bg.r * (1 - alpha), g: fg.g * alpha + bg.g * (1 - alpha), b: fg.b * alpha + bg.b * (1 - alpha), a: 1 };
    }
    const a = lum(fg);
    const b = lum(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, parse);
}

/** A token's computed value, read off a probe on `body`: what a rule written
 *  `var(<name>)` resolves to, so a spec pins the token and not a literal. */
export async function token(page: Page, name: string, prop: "color" | "backgroundColor" = "color"): Promise<string> {
  return page.evaluate(
    ([n, p]) => {
      const probe = document.createElement("span");
      probe.style[p as "color"] = `var(${n})`;
      document.body.appendChild(probe);
      const c = getComputedStyle(probe)[p as "color"];
      probe.remove();
      return c;
    },
    [name, prop] as const,
  );
}

export const THEMES = [["light", ""], ["dark", ""], ...PALETTES.map((p) => [p.base, p.id])];
/** The words to be seen now that have less than 4.5 to 1 on what is painted behind them, in the four themes: as they
 *  stand, with the pointer on each of them, and the hint in each empty field. White on the accent and the M in the menu are
 *  the brand's. With `control` also every control the page's style sheet changes under the pointer, there or not:
 *  one is made from each rule, on the three grounds a page has, and `control` has to be among them.
 *  Fewer words than `least` is a fault too: a page that has not drawn its rows would say that all is well.
 *  Not seen: a rule for `:focus`, a word on a picture or a gradient or under another box, what is written or chosen in a
 *  field, a word from `::before`, in a drawing, or on a control that is off. */
export async function faint(page: Page, { least = 15, control }: { least?: number; control?: string } = {}): Promise<string[]> {
  const [parse, contrast] = await Promise.all([colorParser(page), paintedMeasure(page)]);
  return page.evaluate(([themes, parse, contrast, least, control]) => {
    const root = document.documentElement, was = [root.dataset.theme, root.dataset.palette], still = document.createElement("style"), accent = document.createElement("i"), made = document.createElement("div");
    // A step's time, on /traces and in the live benchmark, is in its bar and stands beside it: without the bar's ground it is measured where it is read.
    still.textContent = "* { transition: none !important; animation: none !important; } .waterfall-bar, .lw-bar { background-color: transparent !important; } :where([data-made] :is(button, a)) { color: inherit; background: none; }";
    made.dataset.made = "";
    accent.style.cssText = "color: var(--on-accent); background: var(--accent)";
    // In the page's own box: on some pages it is the one that names the colours.
    (document.querySelector(".pb, .ja") ?? document.body).append(still, accent, made);
    const all = (list: CSSRuleList): CSSStyleRule[] => [...list].flatMap((r) => (r instanceof CSSStyleRule ? [r] : r instanceof CSSMediaRule && matchMedia(r.conditionText).matches ? all(r.cssRules) : []));
    const rules = [...document.styleSheets].flatMap((sheet) => all(sheet.cssRules)), pointed = rules.map((r) => [r, r.selectorText] as const).filter(([, s]) => /:(hover|active)\b/.test(s));
    /** A class nobody has weighs as much as `:hover` does, so every element is under the pointer at once, and the same rule wins. */
    const point = (on: boolean) => pointed.forEach(([r, s]) => (r.selectorText = on ? s.replace(/:(hover|active)\b/g, ":not(.nobody)") : s));
    const above = (e: Element): Element[] => (e.parentElement && e !== made ? [e, ...above(e.parentElement)] : [e]);
    const seen = (e: Element) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const same = (a: string, b: string) => parse(a).join() === parse(b).join();
    const faults: string[] = [];
    const measure = (state: string, words: Element[], fields: HTMLInputElement[] = []) => themes.forEach(([theme, palette]) => {
      root.dataset.theme = theme;
      if (palette) root.dataset.palette = palette;
      else delete root.dataset.palette;
      const brand = getComputedStyle(accent), usual = Math.min(4.5, contrast(accent, true, false));
      const fault = (e: Element, text: string, what: string) => faults.push(`${location.pathname}${location.hash}, ${theme} ${palette}${state}: ${e.localName}.${e.className} «${text.trim().slice(0, 30)}» ${what}`);
      for (const e of words) {
        const ratio = contrast(e, true, false), s = getComputedStyle(e), needs = same(s.color, brand.color) && same(s.backgroundColor, brand.backgroundColor) ? usual : 4.5;
        if (!(ratio >= needs)) fault(e, e.textContent!, ratio.toFixed(2));
        if (above(e).some((x) => getComputedStyle(x).filter !== "none")) fault(e, e.textContent!, "is under a filter, which this cannot measure");
      }
      for (const e of fields) {
        const { color, opacity } = getComputedStyle(e, "::placeholder"), own = e.style.cssText;
        e.style.setProperty("color", `color-mix(in srgb, ${color} ${Number(opacity) * 100}%, transparent)`, "important");
        const ratio = contrast(e, true, false);
        e.style.cssText = own;
        if (!(ratio >= 4.5)) fault(e, e.placeholder, `${ratio.toFixed(2)}, its hint`);
      }
    });
    for (const on of [false, true]) {
      point(on);
      const words = [...document.querySelectorAll("body *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(n.textContent!))
        && seen(e) && !e.closest("svg, option, script, style, :disabled, header h1 span") && e.getBoundingClientRect().width > 1);
      if (!on && words.length < least) faults.push(`${location.pathname}${location.hash}: only ${words.length} words to measure, not ${least}`);
      measure(on ? ", under the pointer" : "", words, on ? [] : [...document.querySelectorAll<HTMLInputElement>("input, textarea")].filter((e) => e.placeholder && !e.value && !e.disabled && seen(e)));
    }
    if (control) {
      const looks = (e: Element) => above(e).map((x) => { const s = getComputedStyle(x); return [s.color, s.backgroundColor, s.backgroundImage, s.boxShadow, s.borderColor, s.opacity, s.filter]; }).join();
      const controls = new Map<string, Element>();
      point(false);
      for (const r of rules) for (const selector of r.selectorText.split(/,(?![^(]*\))/).map((x) => x.trim())) {
        // What a rule asks for beyond names, tags and attributes goes. Left out: a bar and a sign, which are no words, events that
        // are dimmed on purpose, and what `src/format` draws for the wiki too.
        const parts = selector.replace(/:is\(([^,()]*)([^()]|\([^()]*\))*\)/g, "$1").replace(/:(not|has)\((\([^()]*\)|[^()])*\)|:[\w-]+|\s*[>+~]\s*(?=\S)/g, (x) => (x.startsWith(":") ? "" : " ")).trim();
        if (!parts || controls.has(parts) || /:|[()]|^(html|body)\b|(^| )(input|select|textarea|svg|text|path|circle|rect|img)(?![\w-])|overview-bar|msg-feedback|feed-dim|fc-chip|diagram-expand/.test(parts)) continue;
        let at: Element = made;
        for (const part of parts.split(/\s+/)) {
          const e = document.createElement(/^[a-z][\w-]*/i.exec(part)?.[0] ?? "div");
          for (const [, name] of part.matchAll(/\.([\w-]+)/g)) e.classList.add(name!);
          for (const [, name, , value] of part.matchAll(/\[([\w-]+)([*^$~|]?=)?"?([^"\]]*)"?\]/g)) e.setAttribute(name!, value!);
          at.append(e);
          at = e;
        }
        at.append("word");
        controls.set(parts, at);
      }
      // What shows only while its row is pointed at is shown.
      for (const e of controls.values()) for (const x of above(e) as HTMLElement[]) if (getComputedStyle(x).opacity === "0") x.style.cssText = "opacity: 1; pointer-events: auto";
      const before = new Map([...controls].map(([name, e]) => [name, looks(e)]));
      point(true);
      const changed = [...controls].filter(([name, e]) => looks(e) !== before.get(name) && seen(e) && getComputedStyle(e).pointerEvents !== "none" && !e.closest("[disabled], [aria-disabled]"));
      if (!changed.some(([name]) => name === control)) faults.push(`${location.pathname}: ${control} is not among the ${changed.length} controls that change under the pointer`);
      for (const ground of ["--bg-page", "--bg-panel", "--bg-surface"]) {
        made.style.background = `var(${ground})`;
        measure(`, under the pointer, on ${ground}`, changed.map(([, e]) => e));
      }
    }
    point(false);
    [root.dataset.theme, root.dataset.palette] = was as [string, string];
    for (const name of ["theme", "palette"]) if (root.dataset[name] === "undefined") delete root.dataset[name];
    for (const e of [still, accent, made]) e.remove();
    return faults;
  }, [THEMES, parse, contrast, least, control] as const);
}
