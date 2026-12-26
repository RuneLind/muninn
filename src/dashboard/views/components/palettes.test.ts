import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { contrastRatio, mix, parseCssColor, type Rgba } from "./mermaid-theme.ts";
import { CHAT_PALETTE_TOKENS, PALETTES, PALETTE_ONLY_TOKENS, PALETTE_REQUIRED_TOKENS, SYSTEM_PALETTES, paletteBaseMap, paletteTokenStyles, type PaletteBase } from "./palettes.ts";
import { THEME_KEY, themeChoices, themeInitScript, themeToggleHtml, themeToggleScript } from "./theme.ts";
import { baseTokenNames, SHARED_STYLES, themeTokenStyles } from "../shared-styles.ts";
import { chatStyles } from "../../../chat/views/components/chat-styles.ts";

/** Run the real init script against a stub localStorage and <html>. */
function runInit(stored: Record<string, string>): { dataset: Record<string, string>; storage: Record<string, string> } {
  const storage = { ...stored };
  const dataset: Record<string, string> = { theme: "stale", palette: "stale" };
  const localStorage = {
    getItem: (k: string) => (k in storage ? storage[k]! : null),
    setItem: (k: string, v: string) => { storage[k] = v; },
    removeItem: (k: string) => { delete storage[k]; },
  };
  const document = { documentElement: { dataset } };
  new Function("localStorage", "document", themeInitScript())(localStorage, document);
  return { dataset, storage };
}

/**
 * Run the real init script, then the real end-of-header script, against the
 * same stub storage: one page load. The header script finds no ◐ button, so it
 * runs only its load-time sync.
 */
function runLoad(stored: Record<string, string>): { dataset: Record<string, string>; storage: Record<string, string> } {
  const storage = { ...stored };
  const dataset: Record<string, string> = {};
  const localStorage = {
    getItem: (k: string) => (k in storage ? storage[k]! : null),
    setItem: (k: string, v: string) => { storage[k] = v; },
    removeItem: (k: string) => { delete storage[k]; },
  };
  const document = { documentElement: { dataset }, getElementById: () => null, addEventListener: () => {} };
  const window = { addEventListener: () => {} };
  new Function("localStorage", "document", themeInitScript())(localStorage, document);
  new Function("localStorage", "document", "window", themeToggleScript())(localStorage, document, window);
  return { dataset, storage };
}

describe("palette registry", () => {
  const chatNames = [...chatStyles().matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]!);
  const declared = new Set([...baseTokenNames(), ...chatNames]);
  const known = new Set([...declared, ...PALETTE_ONLY_TOKENS]);

  test("ids are unique and never collide with a base or system", () => {
    const ids = PALETTES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(["system", "light", "dark"]).not.toContain(id);
  });

  for (const p of PALETTES) {
    test(`${p.id}: a valid base, the full required token set, only known tokens`, () => {
      expect(["light", "dark"]).toContain(p.base);
      expect(p.label.length).toBeGreaterThan(0);
      expect(PALETTE_REQUIRED_TOKENS.filter((t) => !(t in p.tokens))).toEqual([]);
      expect(Object.keys(p.tokens).filter((t) => !known.has(t))).toEqual([]);
      for (const v of Object.values(p.tokens)) expect(v.trim().length).toBeGreaterThan(0);
    });
  }

  test("a palette-only token is declared by no base and no chat block", () => {
    // Undefined in the bases is what keeps their colour main's (inherited).
    expect(PALETTE_ONLY_TOKENS.filter((t) => declared.has(t))).toEqual([]);
    expect(PALETTE_ONLY_TOKENS.every((t) => PALETTE_REQUIRED_TOKENS.includes(t))).toBe(true);
  });

  test("every required token is one the bases or the chat page declare", () => {
    expect(PALETTE_REQUIRED_TOKENS.filter((t) => !known.has(t))).toEqual([]);
    expect(CHAT_PALETTE_TOKENS.every((t) => PALETTE_REQUIRED_TOKENS.includes(t))).toBe(true);
  });

  test("the palette CSS comes after the base blocks, at the same specificity", () => {
    const base = SHARED_STYLES.indexOf('html[data-theme="light"] {');
    for (const p of PALETTES) {
      const at = SHARED_STYLES.indexOf(`html[data-palette="${p.id}"] {`);
      expect(at).toBeGreaterThan(base);
    }
    const chat = chatStyles();
    for (const p of PALETTES) {
      expect(chat.indexOf(`html[data-palette="${p.id}"] {`)).toBeGreaterThan(chat.indexOf('html[data-theme="light"] {'));
    }
  });

  test("the summary export's token styles stay on the two bases", () => {
    expect(themeTokenStyles()).not.toContain("data-palette");
  });

  test("System shows Reading mode on a dark OS and Light reading mode on a light one", () => {
    expect(SYSTEM_PALETTES).toEqual({ dark: "reading", light: "paper-light" });
    for (const [base, id] of Object.entries(SYSTEM_PALETTES)) {
      const p = PALETTES.find((x) => x.id === id)!;
      expect(p.base, id).toBe(base as PaletteBase);
      const css = paletteTokenStyles();
      const at = css.indexOf(`@media (prefers-color-scheme: ${base}) {\n      html:not([data-theme]) {`);
      expect(at, `${base} block`).toBeGreaterThan(0);
      expect(css.slice(at, css.indexOf("\n    }", at))).toContain(`--bg-page: ${p.tokens["--bg-page"]};`);
      // After every explicit palette block, so source order cannot let one shadow it.
      for (const q of PALETTES) expect(css.indexOf(`html[data-palette="${q.id}"] {`)).toBeLessThan(at);
    }
  });

  test("paletteTokenStyles(only) narrows the emitted tokens", () => {
    const css = paletteTokenStyles(CHAT_PALETTE_TOKENS);
    expect(css).toContain("--bg-chat:");
    expect(css).not.toContain("--bg-page:");
  });
});

describe("theme init script", () => {
  test("its id → base map equals the registry", () => {
    const m = themeInitScript().match(/var BASES = (\{[^;]*\});/);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual({ light: "light", dark: "dark", ...paletteBaseMap() });
  });

  test("system (absent) sets neither attribute", () => {
    expect(runInit({}).dataset).toEqual({});
  });

  test("light and dark set the base only", () => {
    expect(runInit({ [THEME_KEY]: "light" }).dataset).toEqual({ theme: "light" });
    expect(runInit({ [THEME_KEY]: "dark" }).dataset).toEqual({ theme: "dark" });
  });

  for (const p of PALETTES) {
    test(`${p.id} sets its base AND data-palette`, () => {
      expect(runInit({ [THEME_KEY]: p.id }).dataset).toEqual({ theme: p.base, palette: p.id });
    });
  }

  test("an unknown stored value behaves like system", () => {
    expect(runInit({ [THEME_KEY]: "sepia-9000" }).dataset).toEqual({});
    expect(runInit({ [THEME_KEY]: "toString" }).dataset).toEqual({});
  });

  test("a page load keeps an unknown or 'system' value stored, rendered as system", () => {
    for (const v of ["sepia-9000", "system"]) {
      const r = runLoad({ [THEME_KEY]: v });
      expect(r.dataset, v).toEqual({});
      expect(r.storage, v).toEqual({ [THEME_KEY]: v });
    }
  });

  test("a stored value, even an unknown one, beats the legacy chat key", () => {
    const r = runLoad({ [THEME_KEY]: "sepia-9000", "muninn-chat-theme": "light" });
    expect(r.dataset).toEqual({});
    expect(r.storage).toEqual({ [THEME_KEY]: "sepia-9000" });
  });

  test("the legacy chat key still migrates", () => {
    const r = runInit({ "muninn-chat-theme": "light" });
    expect(r.dataset).toEqual({ theme: "light" });
    expect(r.storage).toEqual({ [THEME_KEY]: "light" });
  });
});

/** The value of every token `css` declares in its block for a base. */
function blockTokens(base: PaletteBase, css: string): Record<string, string> {
  const start = css.indexOf(`html[data-theme="${base}"] {`);
  // Comments quote token names ("--bg-inset: …"), so drop them before parsing.
  const block = css.slice(start, css.indexOf("}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  return Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const baseTokens = (base: PaletteBase) => ({ ...blockTokens(base, chatStyles()), ...blockTokens(base, themeTokenStyles()) });

/** Only `#rgb` and `#rrggbb`: anything else must fail a test, not be measured as another colour. */
function parseHex(value: string): Rgba {
  const c = value.startsWith("#") ? parseCssColor(value) : null;
  if (!c) throw new Error(`not a #rgb or #rrggbb colour: ${value}`);
  return c;
}
type Tokens = Record<string, string>;
/** A token's colour, through `var(--other)`. */
function colorOf(tokens: Tokens, name: string): Rgba {
  const value = tokens[name] ?? "";
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value);
  return ref ? colorOf(tokens, ref[1]!) : parseHex(value);
}
/** `fill` at `share` over `ground`, as `color-mix(in srgb, fill share, transparent)` paints it. */
const chip = (tokens: Tokens, fill: string, share: number, ground: string) =>
  parseHex(mix(colorOf(tokens, fill), colorOf(tokens, ground), share));

/** The two plain themes plus every palette, each as the token set the chat page computes. */
const THEME_SETS: { id: string; base: PaletteBase; tokens: Tokens }[] = [
  { id: "light", base: "light", tokens: baseTokens("light") },
  { id: "dark", base: "dark", tokens: baseTokens("dark") },
  ...PALETTES.map((p) => ({ id: p.id, base: p.base, tokens: { ...baseTokens(p.base), ...p.tokens } })),
];

/** The pairs under `floor`, as readable lines. */
const under = (floor: number, pairs: { name: string; ink: Rgba; ground: Rgba }[]) =>
  pairs
    .map((p) => ({ name: p.name, ratio: contrastRatio(p.ink, p.ground) }))
    .filter((r) => !(r.ratio >= floor))
    .map((r) => `${r.name}: ${r.ratio.toFixed(2)}`);
const onSurfaces = (tokens: Tokens, inks: readonly string[], grounds: readonly string[]) =>
  inks.flatMap((ink) => grounds.map((g) => ({ name: `${ink} on ${g}`, ink: colorOf(tokens, ink), ground: colorOf(tokens, g) })));

const SURFACES = [
  "--bg-page", "--bg-panel", "--bg-surface", "--bg-card", "--bg-deep", "--bg-inset", "--bg-code-inline", "--tint-neutral", "--bg-chat",
];
const GREYS = ["--text-soft", "--text-muted", "--text-dim", "--text-faint", "--text-disabled"];

const STATUS = ["success", "error", "warning", "info", "tool", "cyan", "magenta"];
const INKS = STATUS.map((s) => `--ink-${s}`);

const source = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
/** The declarations of the first rule with exactly this selector. */
const ruleOf = (css: string, selector: string) => {
  const at = css.indexOf(`\n    ${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  return css.slice(at, css.indexOf("}", at));
};
/** The colour a rule's `color:` gives its letters. */
function inkOf(tokens: Tokens, rule: string): Rgba {
  const value = /(?<![\w-])color: ([^;]+);/.exec(rule)?.[1] ?? "";
  return colorOf({ ...tokens, ink: value }, "ink");
}

test("a colour with an alpha channel fails the measurement", () => {
  expect(() => parseHex("#11223344")).toThrow();
  expect(() => parseHex("rgba(0, 0, 0, 0.5)")).toThrow();
});

describe("dimmed text reads on every surface", () => {
  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: muted, dim and faint at 4.5:1`, () => {
      // --bg-elevated is only the band above a chat message, which holds no faint and no disabled text.
      expect(under(4.5, [
        ...onSurfaces(tokens, ["--text-muted", "--text-dim", "--text-faint"], SURFACES),
        ...onSurfaces(tokens, ["--text-muted", "--text-dim"], ["--bg-elevated"]),
        ...onSurfaces(tokens, ["--text-dim"], ["--bg-code-bar"]),
      ])).toEqual([]);
    });

    test(`${id}: disabled at 3:1`, () => {
      expect(under(3, onSurfaces(tokens, ["--text-disabled"], SURFACES))).toEqual([]);
    });

    test(`${id}: each grey is weaker than the one before`, () => {
      const ratios = GREYS.map((g) => contrastRatio(colorOf(tokens, g), colorOf(tokens, "--bg-panel")));
      expect(GREYS.filter((_, i) => i > 0 && !(ratios[i]! < ratios[i - 1]!))).toEqual([]);
    });
  }
});

/** OKLab. */
function oklab(c: Rgba): [number, number, number] {
  const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [lin(c.r), lin(c.g), lin(c.b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** Distance in OKLab, times 100. */
const distance = (a: Rgba, b: Rgba) => {
  const [p, q] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

describe("letters in a status colour", () => {
  // No chip lies on an inline-code fill or on the band above a chat message.
  const CHIP_GROUNDS = SURFACES.filter((g) => g !== "--bg-code-inline");

  for (const { id, base, tokens } of THEME_SETS) {
    test(`${id}: the inks at 4.5:1 on every surface`, () => {
      expect(under(4.5, onSurfaces(tokens, INKS, [...SURFACES, "--bg-elevated"]))).toEqual([]);
    });

    for (const share of base === "light" ? [0.16, 0.2] : [0.16]) {
      test(`${id}: the inks at 4.5:1 on a chip of ${share * 100}% of their mark`, () => {
        expect(under(4.5, STATUS.flatMap((s) => CHIP_GROUNDS.map((g) => ({
          name: `--ink-${s} on its chip over ${g}`, ink: colorOf(tokens, `--ink-${s}`), ground: chip(tokens, `--status-${s}`, share, g),
        }))))).toEqual([]);
      });
    }

    test(`${id}: the seven inks are at least 6 apart`, () => {
      const close = INKS.flatMap((a, i) => INKS.slice(i + 1).map((b) => ({ name: `${a} and ${b}`, d: distance(colorOf(tokens, a), colorOf(tokens, b)) })))
        .filter((p) => !(p.d >= 6))
        .map((p) => `${p.name}: ${p.d.toFixed(1)}`);
      expect(close).toEqual([]);
    });

    test(`${id}: --on-warning on its fill`, () => {
      expect(under(4.5, onSurfaces(tokens, ["--on-warning"], ["--status-warning"]))).toEqual([]);
    });
  }
});

// --status-* is for marks: as letters it is too pale in the light themes.
describe("no letters are painted with a --status-* token", () => {
  /** Rules where `color:` only drives a drawn mark, through currentColor. */
  const MARKS: { file: string; rule: RegExp; why: string }[] = [
    { file: "dashboard/views/wiki-page.ts", rule: /\.wiki-type-icon\.ti-/, why: "the page type's icon, in the colour of the type's dot" },
    { file: "format/diagram-styles.ts", rule: /"\.s-/, why: "the small symbol on a diagram box, in the colour of the box's edge" },
  ];
  const root = new URL("../../../", import.meta.url).pathname;
  const files = [...new Glob("**/*.ts").scanSync(root)].filter((f) => !/\.test\.ts$/.test(f)).sort();
  const texts = files.map((file) => ({ file, text: readFileSync(root + file, "utf8") }));
  // A page's own name for a status token (`--pb-followups`) counts as one, and so does
  // a name a script sets to a token, unless it is named as an ink (`--pb-pri-ink`).
  const ALIAS = [/(--(?!status-|ink-|tone-)[\w-]+): (?:var|color-mix)\([^;}"'`]*--status-/g, /setProperty\("(--[\w-]+(?<!-ink))", `var\(/g];
  const aliases = new Set(texts.flatMap(({ text }) => ALIAS.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!))));
  // The value of a `color:` declaration, or a script's `color = …;`.
  const COLOUR = /(?<![\w-])color(?:\s*:[^;}"'`]*|\s*=(?!=)[^;]*)/g;
  const hits = texts.flatMap(({ file, text }) =>
    [...text.matchAll(COLOUR)]
      .filter((m) => /--status-/.test(m[0]) || [...m[0].matchAll(/var\((--[\w-]+)/g)].some((v) => aliases.has(v[1]!)))
      .map((m) => ({ file, near: text.slice(Math.max(0, text.lastIndexOf("\n", text.lastIndexOf("\n", m.index) - 1)), m.index + m[0].length).trim() })),
  );
  const excused = (h: (typeof hits)[number]) => MARKS.find((m) => m.file === h.file && m.rule.test(h.near));

  test("outside the listed marks", () => {
    expect(hits.filter((h) => !excused(h)).map((h) => `${h.file}: ${h.near}`)).toEqual([]);
  });

  test("and every listed mark is still there", () => {
    expect(MARKS.filter((m) => !hits.some((h) => excused(h) === m)).map((m) => m.why)).toEqual([]);
  });
});

describe("letters on a fill of their own", () => {
  const band = ["", "-name", "-model", "-time"].map((part) => `.msg-head${part}`);
  const plans = source("../plans-page.ts");
  const gardener = source("../wiki-gardener-page.ts");

  test("the band above a chat message is painted with --bg-elevated", () => {
    expect(ruleOf(chatStyles(), ".msg-head")).toContain("background: var(--bg-elevated);");
  });

  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: the band above a chat message`, () => {
      expect(under(4.5, band.map((sel) => ({ name: sel, ink: inkOf(tokens, ruleOf(chatStyles(), sel)), ground: colorOf(tokens, "--bg-elevated") })))).toEqual([]);
    });

    test(`${id}: the plan board's priorities, on the pill and the pressed button`, () => {
      const page = { ...tokens, ...Object.fromEntries([...plans.matchAll(/(--pb-[\w-]+): (var\([^)]+\));/g)].map((m) => [m[1]!, m[2]!])) };
      expect(under(4.5, [".pb-pri", '.pb-priset button[aria-pressed="true"]'].flatMap((sel) =>
        ["p0", "p1", "p2", "p3"].map((p) => ({
          name: `${p} on ${sel}`,
          ink: inkOf({ ...page, "--pb-pri-ink": page[`--pb-on-${p}`] ?? "" }, ruleOf(plans, sel)),
          ground: colorOf(page, `--pb-${p}`),
        })),
      ))).toEqual([]);
    });

    test(`${id}: the grey chips in the gardener's backlog`, () => {
      expect(under(4.5, [".gard-backlog .bk-doc-chip", ".gard-backlog .bk-doc-dismissed"].map((sel) => {
        const rule = ruleOf(gardener, sel);
        const fill = /background: color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)/.exec(rule)!;
        return { name: sel, ink: inkOf(tokens, rule), ground: chip(tokens, fill[1]!, Number(fill[2]) / 100, "--bg-inset") };
      }))).toEqual([]);
    });
  }
});
