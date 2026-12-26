import { describe, expect, test } from "bun:test";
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
function baseTokens(base: "light" | "dark", css = themeTokenStyles()): Record<string, string> {
  const start = css.indexOf(`html[data-theme="${base}"] {`);
  // Comments quote token names ("--bg-inset: …"), so drop them before parsing.
  const block = css.slice(start, css.indexOf("}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

function rgb(hex: string): number[] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}
const lin = (s: number) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(lin) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast ratio, lighter over darker. */
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};
const oklab = (hex: string): [number, number, number] => {
  const [r, g, b] = rgb(hex).map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
/** OKLab lightness, the `l` the bold rule's `oklch(from currentColor …)` moves. */
const okL = (hex: string) => oklab(hex)[0];
/** Distance in OKLab, times 100. */
const distance = (a: string, b: string) => {
  const [p, q] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

/** The two bases plus every palette, each as the token set the page computes. */
const THEME_SETS = [
  { id: "light", base: "light" as const, tokens: baseTokens("light") },
  { id: "dark", base: "dark" as const, tokens: baseTokens("dark") },
  ...PALETTES.map((p) => ({ id: p.id, base: p.base, tokens: { ...baseTokens(p.base), ...p.tokens } })),
];

/** `ink` at `share` over `ground`, as `color-mix(in srgb, ink share, transparent)` paints it. */
const chip = (ink: string, ground: string, share: number) => {
  const g = rgb(ground);
  return `#${rgb(ink).map((v, i) => Math.round((v * share + g[i]! * (1 - share)) * 255).toString(16).padStart(2, "0")).join("")}`;
};

const STATUS = ["success", "warning", "cyan", "tool", "error", "info", "magenta"].map((s) => `--status-${s}`);

// Computed from the token values, so a new palette is held to it without a page.
describe("small text reads on every surface", () => {
  const CHIP_GROUNDS = ["--bg-page", "--bg-panel", "--bg-surface", "--bg-card", "--bg-deep", "--bg-inset"];
  const SURFACES = [...CHIP_GROUNDS, "--bg-code-inline", "--tint-neutral"];

  for (const { id, tokens } of THEME_SETS) {
    // The bases leave the chat tokens unset (chat-styles.ts declares its own).
    const surfaces = [...SURFACES, ...CHAT_PALETTE_TOKENS.filter((t) => t in tokens)];
    const under = (ink: string, floor: number, grounds: [string, string][]) =>
      grounds
        .map(([name, ground]) => ({ name, ratio: contrast(tokens[ink]!, ground) }))
        .filter((r) => !(r.ratio >= floor))
        .map((r) => `${ink} on ${r.name}: ${r.ratio.toFixed(2)}`);
    const plain = surfaces.map((t): [string, string] => [t, tokens[t]!]);

    test(`${id}: dimmed and status text at 4.5:1`, () => {
      expect(["--text-muted", "--text-dim", "--text-faint", ...STATUS].flatMap((ink) => under(ink, 4.5, plain))).toEqual([]);
    });

    test(`${id}: status text on a chip filled with 16% of itself at 4.5:1`, () => {
      expect(
        STATUS.flatMap((ink) => under(ink, 4.5, CHIP_GROUNDS.map((t) => [`its chip over ${t}`, chip(tokens[ink]!, tokens[t]!, 0.16)]))),
      ).toEqual([]);
    });

    test(`${id}: disabled text at 3:1`, () => {
      expect(under("--text-disabled", 3, plain)).toEqual([]);
    });

    test(`${id}: --on-warning on the --status-warning fill at 4.5:1`, () => {
      expect(under("--on-warning", 4.5, [["--status-warning", tokens["--status-warning"]!]])).toEqual([]);
    });
  }
});

// Chips, bars and dots are told apart by their colour first.
describe("coloured marks can be told apart", () => {
  const MARKS = ["--accent", ...STATUS];
  for (const { id, tokens } of THEME_SETS) {
    test(`${id}: the accent and the status colours are at least 6 apart`, () => {
      const close = MARKS.flatMap((a, i) => MARKS.slice(i + 1).map((b) => ({ a, b, d: distance(tokens[a]!, tokens[b]!) })))
        .filter((p) => !(p.d >= 6))
        .map((p) => `${p.a} and ${p.b}: ${p.d.toFixed(1)}`);
      expect(close).toEqual([]);
    });
  }
});

// The chat page declares --bg-elevated itself, so the surface list above misses it in the bases.
describe("the band on top of a chat message", () => {
  const css = chatStyles();
  const ruleOf = (selector: string) => css.match(new RegExp(`\\n    \\${selector} \\{([^}]*)\\}`))?.[1] ?? "";
  const inkOf = (selector: string) => ruleOf(selector).match(/(?<![\w-])color: var\((--[\w-]+)\)/)?.[1];

  test("is painted with --bg-elevated", () => {
    expect(ruleOf(".msg-head")).toContain("background: var(--bg-elevated);");
  });

  for (const { id, base, tokens } of THEME_SETS) {
    test(`${id}: its text reads at 4.5:1`, () => {
      const all: Record<string, string> = { ...baseTokens(base, css), ...tokens };
      const under = [".msg-head", ".msg-head-name", ".msg-head-model", ".msg-head-time"]
        .map((sel) => ({ sel, ink: inkOf(sel) }))
        .map(({ sel, ink }) => ({ sel, ink, ratio: contrast(all[ink!] ?? "", all["--bg-elevated"] ?? "") }))
        .filter((r) => !(r.ratio >= 4.5))
        .map((r) => `${r.sel} (${r.ink}): ${r.ratio.toFixed(2)}`);
      expect(under).toEqual([]);
    });
  }
});
