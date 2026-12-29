import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { contrastRatio, flatten, mix, parseCssColor, type Rgba } from "./mermaid-theme.ts";
import { CHAT_PALETTE_TOKENS, PALETTES, PALETTE_REQUIRED_TOKENS, SYSTEM_PALETTES, paletteBaseMap, paletteTokenStyles, type PaletteBase } from "./palettes.ts";
import { THEME_KEY, themeChoices, themeInitScript, themeToggleHtml, themeToggleScript } from "./theme.ts";
import { baseTokenNames, SHARED_STYLES, themeTokenStyles } from "../shared-styles.ts";
import { diagramClassStyles } from "../../../format/diagram-styles.ts";
import { BOARD_COLUMNS } from "../../../plans/board-client-pure.ts";
import { chatStyles } from "../../../chat/views/components/chat-styles.ts";
import { isWikiFile, settings, styleSources, withoutComments } from "../../../test/style-source.ts";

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
      expect(Object.keys(p.tokens).filter((t) => !declared.has(t))).toEqual([]);
      for (const v of Object.values(p.tokens)) expect(v.trim().length).toBeGreaterThan(0);
    });
  }

  test("every required token is one the bases or the chat page declare", () => {
    expect(PALETTE_REQUIRED_TOKENS.filter((t) => !declared.has(t))).toEqual([]);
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
/** Light's blocks lie over the dark ones, which are on `:root` too: a name written once is the same in both. */
const baseTokens = (base: PaletteBase) => Object.assign({}, ...["dark" as const, base].flatMap((b) => [blockTokens(b, chatStyles()), blockTokens(b, themeTokenStyles())])) as Record<string, string>;

/** Only `#rgb` and `#rrggbb`: anything else must fail a test, not be measured as another colour. */
function parseHex(value: string): Rgba {
  const c = value.startsWith("#") ? parseCssColor(value) : null;
  if (!c) throw new Error(`not a #rgb or #rrggbb colour: ${value}`);
  return c;
}
type Tokens = Record<string, string>;
/** A token's colour, through `var(--other)` and a mix of two tokens. */
function colorOf(tokens: Tokens, name: string): Rgba {
  const value = tokens[name] ?? "";
  const mixed = /^color-mix\(in srgb, var\((--[a-z0-9-]+)\) (\d+)%, var\((--[a-z0-9-]+)\)\)$/.exec(value);
  if (mixed) return chip(tokens, mixed[1]!, Number(mixed[2]) / 100, mixed[3]!);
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

type Source = { file: string; text: string };
/** Every file of the app, without its tests. */
const SOURCES: Source[] = [...await styleSources("src")].map(([file, text]) => ({ file: file.replace("src/", ""), text }));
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

    test(`${id}: faint on a row under the mouse`, () => {
      // The feed, the coming runs and the Slack users; all three lie on the panel.
      const ground = flatten(parseCssColor(tokens["--bg-hover"]!)!, colorOf(tokens, "--bg-panel"));
      expect(under(4.5, [{ name: "--text-faint on --bg-hover", ink: colorOf(tokens, "--text-faint"), ground }])).toEqual([]);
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

    test(`${id}: --ink-accent at 4.5:1 on a mark of the accent, on an open row, and on a button under the pointer`, () => {
      const over = (share: number, ground: Rgba) => parseHex(mix(colorOf(tokens, "--accent"), ground, share));
      const pairs = CHIP_GROUNDS.flatMap((g) => {
        const rows = [0, 0.08, 0.09].flatMap((row) => [0.12, 0.14].map((mark) => ({ name: `${mark} on a row of ${row} over ${g}`, ground: over(mark, over(row, colorOf(tokens, g))) })));
        return [...rows, { name: `0.2 over ${g}`, ground: over(0.2, colorOf(tokens, g)) }];
      });
      expect(under(4.5, pairs.map((p) => ({ ...p, ink: colorOf(tokens, "--ink-accent") })))).toEqual([]);
    });

    test(`${id}: --ink-accent is the accent's colour, not a grey`, () => {
      const grey = ["--text-primary", "--text-secondary", "--text-tertiary", ...GREYS].map((g) => ({ g, d: distance(colorOf(tokens, "--ink-accent"), colorOf(tokens, g)) }));
      expect(grey.filter((p) => !(p.d >= 6)).map((p) => `${p.g}: ${p.d.toFixed(1)}`)).toEqual([]);
    });

    test(`${id}: --on-warning on its fill`, () => {
      expect(under(4.5, onSurfaces(tokens, ["--on-warning"], ["--status-warning"]))).toEqual([]);
    });
  }
});

// --status-* is for marks: as letters it is too pale in the light themes.
describe("a --status-* token paints marks, never letters", () => {
  /** Places that are not one of the PAINTS below and still draw a mark, each with its reason. */
  const MARKS: { file: string; rule: RegExp; why: string }[] = [
    { file: "dashboard/views/wiki-page.ts", rule: /^\.wiki-type-icon\.ti-[a-z]+$/, why: "the page type's icon, in the colour of the type's dot" },
    { file: "format/diagram-styles.ts", rule: /^\[ "\.s-[a-z]+",/, why: "the small symbol on a diagram box, in the colour of the box's edge" },
    { file: "dashboard/views/wiki-page.ts", rule: /^\.wiki-pin$/, why: "the star of a pinned page" },
    { file: "dashboard/views/wiki-page.ts", rule: /^\.wiki-followup-flag$/, why: "the flag of a page with open follow-ups" },
    { file: "dashboard/views/wiki-page.ts", rule: /^\.wiki-list-meta\.changed-since::after$/, why: "the dot after a worked date in the list" },
    { file: "dashboard/views/wiki-page.ts", rule: /^\.wiki-rel-meta \.wiki-rel-age\.changed-since::after$/, why: "the same dot on a related page" },
    { file: "dashboard/views/components/wiki-mirror-status.ts", rule: /^\.wiki-mirror-status-mark$/, why: "the warning triangle before the mirror's line" },
    { file: "chat/views/components/inspector-panel.ts", rule: /^var colorMap =$/, why: "the fill of the context bar" },
    { file: "dashboard/views/components/detail-panel.ts", rule: /^const modelColors =$/, why: "the parts of the model bar and their dots" },
    { file: "dashboard/views/components/sum-stats.ts", rule: /^var STATS_COLORS =$/, why: "the bars of the month chart and their swatches" },
    { file: "dashboard/views/indexing-page.ts", rule: /^var VARIANT_COLORS =$/, why: "the duration bars and their swatches" },
    { file: "dashboard/views/components/mermaid-theme.ts", rule: /^export const MERMAID_TOKENS\b/, why: "names the tokens a mermaid drawing mixes its fills from" },
  ];
  const WHAT_TO_DO = "Letters take --ink-*. A mark that is not a background, border, fill, stroke, outline, shadow or underline goes on MARKS, with its reason.";
  const PAINTS = /^(background(-color|-image)?|border(-[a-z-]+)?|fill|stroke|outline(-color)?|box-shadow|text-decoration(-color)?|--[\w-]+)$/;
  const SHARED = "dashboard/views/shared-styles.ts";
  const DECLARED_IN = [SHARED, "dashboard/views/components/palettes.ts"];
  /** A name for letters. */
  const INK = /^--ink-|-ink$/;
  const TONE = /^--tone-(good|warn|info|err)$/;

  const after = (text: string, at: number, marks: string) => text.slice(Math.max(...[...marks].map((c) => text.lastIndexOf(c, at - 1))) + 1, at);
  /** The selector of the rule around `at`, the statement of a script's list, or the entry in a list of rules (`["sel", "body"]`). */
  const ruleAt = (text: string, at: number) => {
    const open = Math.max(text.lastIndexOf("{", at), text.lastIndexOf("[", at));
    const before = text.slice(0, open).split(/[{};`]/).at(-1)!.trim();
    return (text[open] === "[" && !before.endsWith("=") ? text.slice(open, at) : before).replace(/\s+/g, " ").trim();
  };

  /** Every place in `raw` where a --status-* token, or a page's own name for one, is not behind a mark. */
  function scan(raw: Source[]) {
    const sources = raw.map((s) => ({ ...s, text: withoutComments(s.text) }));
    const named = sources.flatMap(({ text }) => [...text.matchAll(/(--[\w-]+)["']?\s*:\s*["']?([^;{}"'`]*)/g)].map((m) => [m[1]!, m[2]!] as const))
      .filter(([name]) => !name.startsWith("--status-") && !INK.test(name) && !TONE.test(name));
    // A page's own names for a status token, through each other, and those a script sets to a colour.
    const own = new Set(sources.flatMap(({ text }) => [...text.matchAll(/setProperty\("(--[\w-]+(?<!-ink))", `var\(/g)].map((m) => m[1]!)));
    for (let size = -1; size !== own.size; ) {
      size = own.size;
      for (const [name, value] of named) if ((value.match(/--[\w-]+/g) ?? []).some((v) => v.startsWith("--status-") || own.has(v))) own.add(name);
    }
    const svgText = sources.flatMap(({ text }) => [...text.matchAll(/<text\b[^>]*class="([\w-]+)/g)].map((m) => m[1]!));
    /** A rule for the words of a drawing; `circle.t-*` are the page types' dots. */
    const drawsWords = (rule: string) => /(^|[\s>(])text\b/.test(rule) || /(?<!circle)\.t-[a-z]/.test(rule) || svgText.some((c) => rule.split(/[\s,>"'`]+/).includes(`.${c}`));

    return sources.flatMap(({ file, text }) => [...text.matchAll(/--[\w-]+/g)].flatMap((m) => {
      const status = m[0].startsWith("--status-");
      if (!status && !own.has(m[0])) return [];
      const rule = ruleAt(text, m.index);
      const line = `${after(text, m.index, "\n")}${text.slice(m.index).split("\n", 1)[0]}`.trim();
      const hit = [{ file, rule, line }];
      if (/^["']?\s*:/.test(text.slice(m.index + m[0].length))) return status && !DECLARED_IN.includes(file) ? hit : [];
      const property = /^\s*([\w-]+)\s*:/.exec(after(text, m.index, ";{}\"'`"))?.[1] ?? "";
      const letters = (property === "fill" && drawsWords(rule)) || (INK.test(property) && file !== SHARED)
        || (!status && /(?<![\w-])color["']?\s*[:=,][^;{}]*$/.test(after(text, m.index, ";{}")));
      return letters || (status && !PAINTS.test(property)) ? hit : [];
    }));
  }
  type Hit = ReturnType<typeof scan>[number];
  const excused = (h: Hit) => MARKS.find((m) => m.file === h.file && m.rule.test(h.rule));
  const show = (h: Hit) => `${h.file}, in «${h.rule.slice(-80)}»: ${h.line.slice(0, 160)}`;

  const hits = scan(SOURCES);

  test("outside the listed marks", () => {
    expect(hits.filter((h) => !excused(h)).map(show), WHAT_TO_DO).toEqual([]);
  });

  test("and every listed mark is still there", () => {
    expect(MARKS.filter((m) => !hits.some((h) => excused(h) === m)).map((m) => m.why)).toEqual([]);
  });

  test("a listed mark excuses its own rule only", () => {
    const css = [".wiki-pin { color: var(--status-warning); }", ".next { color: var(--status-warning); }", ".wiki-pin b { color: var(--status-warning); }"];
    const found = scan([{ file: "dashboard/views/wiki-page.ts", text: css.join("\n") }]);
    expect(found.filter((h) => !excused(h)).map((h) => h.rule)).toEqual([".next", ".wiki-pin b"]);
  });

  test("letters are seen in every way this repo writes them", () => {
    const LETTERS = [
      ".a { color: var(--status-error); }",
      ".a { color:color-mix(in srgb, var(--status-error) 60%, var(--text-primary)) }",
      `'<b style="color:' + (bad ? 'var(--status-error)' : 'inherit') + '">'`,
      "var fg = 'var(--status-error)'; out += 'color:' + fg;",
      "var COLOURS = { bad: 'var(--status-error)' };",
      'Object.assign(el.style, { color: "var(--status-error)" });',
      'el.style.setProperty("color", "var(--status-error)");',
      'el.style.color = "var(--status-error)";',
      ".a text { fill: var(--status-error); }",
      `'<text class="lbl">'; css = ".lbl { fill: var(--status-error); }"`,
      '[".t-cloud", "fill: color-mix(in srgb, var(--status-warning) 55%, var(--text-primary))"]',
      ".a { --x:var(--status-error); } .b { color: var(--x); }",
      ".a { --x: var(--status-error); --y: var(--x); --z: var(--y); } .b { color:var(--z); }",
      '.a { --x: var(--status-error); } el.style.color = "var(--x)";',
      ".a { --x-ink: var(--status-error); }",
      ".a { --status-info: color-mix(in oklab, var(--text-primary) 30%, white); }",
    ];
    expect(LETTERS.filter((text) => scan([{ file: "a.ts", text }]).length === 0)).toEqual([]);
  });

  test("marks and comments are not", () => {
    const MARKS_AND_COMMENTS = [
      ".a { background: color-mix(in srgb, var(--status-error) 12%, transparent); border-left:3px solid var(--status-error); }",
      `'<i style="background:var(--status-error)"></i>'`,
      ".a { --x: var(--status-error); color: var(--text-soft); border-color: var(--x); }",
      "circle.t-entity { fill: var(--status-cyan); }",
      "/* color: var(--status-error) was too pale */ .a { color: var(--ink-error); }",
      "// color: var(--status-error) was too pale",
    ];
    expect(scan(MARKS_AND_COMMENTS.map((text) => ({ file: "a.ts", text }))).map(show)).toEqual([]);
  });

  test("a path with a slash and a star hides nothing after it", () => {
    expect(scan([{ file: "a.ts", text: 'app.use("/api/*", f);\nvar css = ".a { color: var(--status-error); } /* x */";' }])).toHaveLength(1);
  });
});

test("outside the wiki words take --accent-light: --accent is for fills and marks", () => {
  const MARKS: Record<string, string> = {
    "dashboard/views/components/site-nav.ts body > header h1 span": "the M of the menu",
    "dashboard/views/research-page.ts .turn-question::before": "the sign before a question",
  };
  const inAccent = (text: string) => settings(text, "color").filter(({ value }) => /(?<!var\(--[\w-]+,\s*)var\(--(?:pb-|ja-|vc-)?accent\)/.test(value)).map(({ rule }) => rule);
  const hits = SOURCES.filter(({ file }) => /^(dashboard|chat)\/views\//.test(file) && !isWikiFile(file)).flatMap(({ file, text }) => inAccent(text).map((rule) => `${file} ${rule}`));
  expect(hits.sort(), "Words take --accent-light. A mark goes on MARKS, with what it is.").toEqual(Object.keys(MARKS));
  expect(inAccent(".a { color:var(--accent) } .b { color: color-mix(in srgb, var(--pb-accent) 70%, white); } .c { color: var(--accent-light, var(--accent)); border-color: var(--accent); }")).toEqual([".a", ".b"]);
});

// Most badges sit on a --tint-*.
describe("letters on a tint", () => {
  const pairs = new Set(SOURCES.flatMap(({ text }) =>
    [...text.matchAll(/\{[^{}]*\}/g)].flatMap(([rule]) => {
      const ground = /background: var\((--tint-[a-z]+)\)/.exec(rule)?.[1];
      const ink = /(?<![\w-])color: (?:var\((--(?:ink|tone)-[a-z]+)|(#[0-9a-f]+))/.exec(rule);
      return ground && ink ? [`${ink[1] ?? ink[2]} on ${ground}`] : [];
    })));

  test("are found in the rules", () => {
    expect(pairs.size).toBeGreaterThan(5);
  });

  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: at 4.5:1`, () => {
      expect(under(4.5, [...pairs].map((name) => {
        const [ink, ground] = name.split(" on ") as [string, string];
        return { name, ink: ink.startsWith("#") ? parseHex(ink) : colorOf(tokens, ink), ground: colorOf(tokens, ground) };
      }))).toEqual([]);
    });
  }
});

// `--accent-light` has under 4.5:1 there when the row has an accent ground too.
// Not seen: a ground through a variable (`--pb-accent-wash`), or from a `style` a script writes.
test("a mark on an accent ground has --ink-accent; what is chosen, and a button with a line, may keep --accent-light", () => {
  const CHOSEN = /(\.active|\.current|\[aria-pressed="true"\]|-filter-on)$/, BUTTONS = [".je-primary", "a.pb-openbig"];
  const rules = SOURCES.filter(({ file }) => !/\/wiki-/.test(file) || /wiki-(gardener|board)-page/.test(file)).flatMap(({ file, text }) =>
    [...text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]*)\{([^{}]*)\}/g)].map((m) => ({ file, selector: m[1]!.trim(), body: m[2]! })))
    .filter(({ body }) => Number(/background(?:-color)?:\s*color-mix\(in srgb, var\(--accent\) (\d+)%/.exec(body)?.[1]) >= 12);
  const pale = rules.filter(({ body }) => /(?<![\w-])color:\s*var\(--accent-light/.test(body)).filter(({ selector }) => !CHOSEN.test(selector) && !BUTTONS.includes(selector));
  expect(pale.map(({ file, selector }) => `${file} ${selector}`)).toEqual([]);
  expect(rules.length).toBeGreaterThan(40);
});

test("the bar of an expired session, which has no token, at 4.5:1", () => {
  const [, ground, ink] = /'background:(#[0-9a-f]{6});color:(#[0-9a-f]{3});/.exec(source("../../../chat/views/components/authed-fetch.ts"))!;
  expect(contrastRatio(parseHex(ink!.replace(/[^#]/g, "$&$&")), parseHex(ground!))).toBeGreaterThanOrEqual(4.5);
});

test("the tick on a copied code block keeps the mark's green", () => {
  expect(ruleOf(SHARED_STYLES, ".fence-copy.is-done svg")).toContain("stroke: var(--status-success);");
});

// A grey that says "nothing special" stays behind the colours it stands beside.
describe("a grey mark is weaker than a coloured one", () => {
  const wiki = source("../wiki-page.ts");
  const css = {
    wiki,
    card: source("./wiki-head-card.ts"),
    header: source("./wiki-quiet-header.ts"),
    format: source("../../../format/component-styles.ts"),
    tryRule: source("../../../format/try-rule-view.ts"),
    limit: source("../../../format/case-limit-view.ts"),
    story: source("../../../format/story-view.ts"),
    trace: source("./search-trace-detail.ts"),
    memory: source("./memory-panel.ts"),
    gardener: source("../wiki-gardener-page.ts"),
    ledger: source("./agents-ledger-section.ts"),
    bench: source("../benchmark/shared.ts"),
    chat: chatStyles(),
    diagram: diagramClassStyles("${s}"),
  };
  type Beside = { on?: string; over?: Record<string, number>; why?: string };
  /** How much stronger than --accent the grey may be. */
  const NEXT_IS_TOO_PALE = { over: { light: 0.3, dark: 0.8 }, why: "the next paler grey is at 3.1 to 3.7; main has 0.9 more in Dark" };
  /** The same against --accent-hover, which fills the marks that are on. */
  const DARK_FILL = { over: { dark: 1.8 }, why: "the fill is dark in Dark; main has 1.8 to 2.0 more" };
  /** Mark, the coloured token it stands beside, the surface when it is not the panel, and how much stronger it may be. */
  const GREY_MARKS: [keyof typeof css, string, string, Beside?][] = [
    ["card", ".wiki-hc-cell", "--accent", NEXT_IS_TOO_PALE],
    ["card", ".wiki-hc-spark i.lvl-0", "--accent-light"],
    ["format", ".pc-dot", "--accent", NEXT_IS_TOO_PALE],
    ["format", ".pc-stop::before", "--accent"],
    ["format", ".rt-list .rt-list", "--tone-warn"],
    ["format", ".rt-list .rt-list > .rt-node::before", "--tone-warn"],
    ["format", ".rt-leaf > .rt-row", "--tone-warn"],
    ["format", ".rt-case", "--accent-hover", DARK_FILL],
    ["format", ".qp-tick", "--accent-hover", { on: "--bg-surface", ...DARK_FILL }],
    ["format", ".qv-dot", "--accent-hover", DARK_FILL],
    ["format", ".qv-step", "--accent-hover", { on: "--bg-surface", ...DARK_FILL }],
    ["format", ".vc-track", "--accent", NEXT_IS_TOO_PALE],
    ["format", ".vc-rule", "--accent", NEXT_IS_TOO_PALE],
    ["format", ".vc-area", "--accent", NEXT_IS_TOO_PALE],
    ["tryRule", ".try-field", "--accent", { on: "--bg-surface", ...NEXT_IS_TOO_PALE }],
    ["limit", ".cbl-marks", "--accent", NEXT_IS_TOO_PALE],
    ["story", ".st-lines path, ${s} .st-line path", "--accent"],
    ["story", ".st-lines .st-head", "--accent"],
    ["story", '${off(".st-box", " > rect")}', "--accent"],
    ["header", ".wiki-sl-dot", "--accent"],
    ["wiki", ".wiki-status-dot", "--accent"],
    ["wiki", ".wiki-shelf-dot.st-quiet", "--tone-good"],
    ["wiki", ".wiki-type-dot", "--accent"],
    ["wiki", ".wiki-atlas-swatch", "--accent"],
    ["wiki", ".type-note", "--accent"],
    ["wiki", ".mini-dot", "--accent"],
    ["wiki", "circle.t-note", "--accent"],
    ["wiki", ".wiki-atlas-step.ghost .wiki-atlas-num", "--accent"],
    ["wiki", ".wiki-atlas-gap", "--accent"],
    ["memory", ".mg-goal-dot.cancelled", "--accent"],
    ["gardener", ".gard-backlog .bk-meter-fill", "--accent", { on: "--bg-inset" }],
    ["ledger", ".lg-slept", "--status-error"],
    ["trace", ".stt-conf-noise", "--status-cyan", { on: "--bg-inset" }],
    ["trace", ".stt-conf-leg-noise::before", "--status-cyan", { on: "--bg-inset" }],
    ["bench", ".lw-bar.kind-event", "--accent"],
    ["chat", ".thread-item-dot", "--accent"],
    ["chat", ".jira-card-pending", "--accent", { on: "--bg-surface", ...NEXT_IS_TOO_PALE }],
    ["diagram", ".a-default", "--status-magenta", { on: "--bg-surface" }],
    ["diagram", ".m-default", "--status-magenta", { on: "--bg-surface" }],
    ["diagram", ".c-external", "--status-magenta", { on: "--bg-surface" }],
    ["diagram", ".s-external", "--status-magenta", { on: "--bg-surface" }],
  ];
  /** The greys a mark is painted with. Of several rules with this selector the last wins, as in the browser. */
  const greysOf = (text: string, selector: string) => {
    const own = text.replace(/\n {4}@media \(forced-colors: active\) \{[\s\S]*?\n {4}\}/g, "");
    const rules = [...`\n${own}`.matchAll(new RegExp(`\\n\\s*(?:\\$\\{\\w+\\} )?${RegExp.escape(selector)} ?\\{([^}]*)`, "g"))].map((m) => m[1]!).join(";");
    const painted = new Map<string, string>();
    for (const [, property, value] of rules.matchAll(/(?<![\w-])((?:background|border|stroke|fill|color|--sc)(?:-[a-z-]+)?): ([^;]+)/g)) {
      const name = property!.replace(/-color$/, "");
      if (/-(radius|width|style)$/.test(name)) continue;
      if (name === "border") for (const side of [...painted.keys()]) if (side.startsWith("border-")) painted.delete(side);
      painted.set(name, /^(?:[\d.]+px [a-z]+ )?var\((--text-(?:muted|dim|faint|disabled))\)/.exec(value!)?.[1] ?? "");
    }
    // `color` paints an icon; beside another grey it is the letters.
    const letters = painted.get("color");
    painted.delete("color");
    const greys = [...new Set(painted.values())].filter(Boolean);
    if (greys.length === 0 && letters) greys.push(letters);
    if (greys.length === 0) throw new Error(`no grey in ${selector} {${rules}}`);
    return greys;
  };

  test("the last rule of a selector wins, and each side of a border counts", () => {
    expect(greysOf(".a { background: var(--text-faint); }\n.b { x: y }\n.a { background: var(--text-muted); }", ".a")).toEqual(["--text-muted"]);
    expect(greysOf(".a { border-left: 1px solid var(--text-faint); border-bottom: 1px solid var(--text-muted); }", ".a")).toEqual(["--text-faint", "--text-muted"]);
    expect(() => greysOf(".a { border-left: 1px solid var(--text-faint); }\n.a { border-color: var(--accent); }", ".a")).toThrow();
  });

  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: beside the colour it was weaker than`, () => {
      expect(GREY_MARKS.flatMap(([file, selector, than, { on = "--bg-panel", over = {} } = {}]) => {
        const strength = (token: string) => contrastRatio(colorOf(tokens, token), colorOf(tokens, on));
        const more = over[id] ?? 0;
        return greysOf(css[file], selector).map(strength).filter((grey) => !(grey < strength(than) + more))
          .map((grey) => `${selector}: ${grey.toFixed(2)}, ${than} ${strength(than).toFixed(2)}${more ? ` and ${more} more` : ""}`);
      })).toEqual([]);
    });

    // Not an idle dot: the icon alone says what kind of page the row is.
    test(`${id}: the grey icon of a page's type at 3:1 on the open page's row`, () => {
      const share = /var\(--accent\) (\d+)%, transparent/.exec(ruleOf(wiki, ".wiki-list-item.active"))![1]!;
      const ground = chip(tokens, "--accent", Number(share) / 100, "--bg-panel");
      expect(under(3, [".wiki-type-icon", ".wiki-type-icon.ti-note"].flatMap((name) => greysOf(wiki, name).map((grey) => ({ name, ink: colorOf(tokens, grey), ground }))))).toEqual([]);
    });
  }
});

describe("the dot after a worked date", () => {
  const wiki = source("../wiki-page.ts");
  const AMBER: Record<PaletteBase, string> = { light: "#b45309", dark: "#fbbf24" };

  test("is painted with --wiki-prov-warn, in the list and on a related page", () => {
    for (const dot of [".wiki-list-meta.changed-since::after", ".wiki-rel-meta .wiki-rel-age.changed-since::after"]) {
      expect(ruleOf(wiki, dot)).toContain("color: var(--wiki-prov-warn);");
    }
  });

  for (const { id, base, tokens } of THEME_SETS) {
    test(`${id}: keeps its amber`, () => {
      const system = base === "light" ? "@media (prefers-color-scheme: light) { :root" : "\n    :root";
      const set = [system, `html[data-theme="${base}"]`].map((sel) => {
        const value = wiki.split(`${sel} { --wiki-prov-warn: `)[1]!.split(";", 1)[0]!;
        return colorOf({ "--wiki-prov-warn": value, ...tokens }, "--wiki-prov-warn");
      });
      expect(set).toEqual([parseHex(AMBER[base]), parseHex(AMBER[base])]);
    });
  }
});

describe("letters on a fill of their own", () => {
  const band = ["", "-name", "-model", "-time"].map((part) => `.msg-head${part}`);
  const plans = source("../plans-page.ts");
  const gardener = source("../wiki-gardener-page.ts");
  /** The page's tokens with the plan board's own names. */
  const board = (tokens: Tokens): Tokens =>
    ({ ...tokens, ...Object.fromEntries([...plans.matchAll(/(--pb-[\w-]+): (var\([^)]+\));/g)].map((m) => [m[1]!, m[2]!])) });
  const boardScript = source("./plan-board.ts");
  /** What the board's script sets `name` to for one column or priority. */
  const scriptSets = (name: string, value: string) =>
    ({ [name]: new RegExp(`setProperty\\("${name}", \`([^\`]+)\``).exec(boardScript)?.[1]?.replace(/\$\{[^}]+\}/, value) ?? "" });
  const PRIORITY_RULES = [".pb-pri", '.pb-priset button[aria-pressed="true"]'];

  test("the board's script colours the pill and the buttons", () => {
    expect(boardScript.match(/^\s+paintPriority\(/gm)).toHaveLength(PRIORITY_RULES.length);
  });

  test("the band above a chat message is painted with --bg-elevated", () => {
    expect(ruleOf(chatStyles(), ".msg-head")).toContain("background: var(--bg-elevated);");
  });

  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: the band above a chat message`, () => {
      expect(under(4.5, band.map((sel) => ({ name: sel, ink: inkOf(tokens, ruleOf(chatStyles(), sel)), ground: colorOf(tokens, "--bg-elevated") })))).toEqual([]);
    });

    test(`${id}: P3 is the weakest of P0, P2 and P3 on the plan board`, () => {
      const [p0, p2, p3] = ["p0", "p2", "p3"].map((p) => contrastRatio(colorOf(board(tokens), `--pb-${p}`), colorOf(tokens, "--bg-panel")));
      expect(p3!).toBeLessThan(Math.min(p0!, p2!));
    });

    test(`${id}: the plan board's priorities, on the pill and the pressed button`, () => {
      const page = board(tokens);
      expect(under(4.5, PRIORITY_RULES.flatMap((sel) =>
        ["p0", "p1", "p2", "p3"].map((p) => {
          const painted = { ...page, ...scriptSets("--pb-pri-color", p), ...scriptSets("--pb-pri-ink", p) };
          return { name: `${p} on ${sel}`, ink: inkOf(painted, ruleOf(plans, sel)), ground: colorOf(painted, "--pb-pri-color") };
        }),
      ))).toEqual([]);
    });

    test(`${id}: the plan board's column names`, () => {
      const page = board(tokens);
      expect(under(4.5, BOARD_COLUMNS.map((c) => ({
        name: c.label, ink: inkOf({ ...page, ...scriptSets("--pb-tone-ink", c.tone) }, ruleOf(plans, ".pb-name")), ground: colorOf(page, "--pb-surface-2"),
      })))).toEqual([]);
    });

    test(`${id}: the number of an atlas step that is not in this view`, () => {
      const rule = ruleOf(source("../wiki-page.ts"), ".wiki-atlas-step.ghost .wiki-atlas-num");
      const fill = /background: var\((--[\w-]+)\)/.exec(rule)![1]!;
      expect(under(4.5, [{ name: "ghost", ink: inkOf(tokens, rule), ground: colorOf(tokens, fill) }])).toEqual([]);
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
