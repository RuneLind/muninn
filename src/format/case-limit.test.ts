import { describe, expect, test } from "bun:test";
import { parseCaseBoard, CASEBOARD_MAX_CASES, setApart } from "./case-board.ts";
import { caseLimitState, caseLimitTicks, caseLimitX, readCaseLimit, stackMarks, type CaseLimit } from "./case-limit.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { formatEmailHtml } from "./email-format.ts";
import type { PageFileResult } from "./query-block.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { checkPageText, pageTextFiles } from "../wiki/lint.ts";
import { renderWikiHtml } from "../wiki/render.ts";
import { writeFile } from "node:fs/promises";
import { testTempDir } from "../test/temp-dir.ts";
import path from "node:path";
import { Window } from "happy-dom";
import { installCasePictures } from "../dashboard/views/components/wiki-case-picture.ts";

// Invented cases only: a lending library.
const YAML = [
  "- {id: LIB-1, status: ok, days: 3, kort: Home early}",
  "- {id: LIB-2, status: ok, days: 14}",
  '- {id: LIB-3, status: wrong, days: 15, kort: "a < b & c"}',
  "- {id: LIB-4, status: wait, days: 40}",
  "- {id: LIB-5, status: wrong, days: 21}",
  '- {id: LIB-6, status: ok, days: "9"}',
  "- {id: LIB-7, status: hold}",
  "",
].join("\n");
const tag = (attrs = 'number="days" limit="14" unit="days"') => `<CaseBoard src="loans.yaml" view="limit" ${attrs} labels="ok:came back in time,wrong:came back late,wait:still out" />`;
const LIMIT = tag();
const files = (text = YAML) => new Map<string, PageFileResult>([["loans.yaml", { ok: true, text }]]);
const reader = (md: string, text?: string, language: "en" | "no" = "en") => renderWikiHtml(md, () => undefined, { views: true, files: files(text), language });
/** The text the page shows: what is `hidden` left out. */
function text(html: string, sel = "body"): string {
  const d = new Window().document;
  d.body.innerHTML = html;
  d.querySelectorAll("[hidden]").forEach((el) => el.remove());
  return d.querySelector(sel)!.textContent;
}
const side = (html: string, s: string) => text(html, `[data-cbl-side="${s}"]`);

function board(yaml: string) {
  const b = parseCaseBoard(yaml);
  if (!b.ok) throw new Error(b.reason);
  return b;
}
const values = (vs: (number | string)[]) => vs.map((v, i) => `- {id: L${i}, status: ok, n: ${v}}`).join("\n");
const read = (vs: (number | string)[], limit: string) => readCaseLimit(board(values(vs)), { number: "n", limit }, "en") as CaseLimit;

describe("a case's numbers", () => {
  test("only a real, finite number of a field the board does not read as text", () => {
    const b = board('- {id: 7, status: ok, note: 3, days: 2.5, text: "4", inf: .inf, nan: .nan, yes: true, list: [1], hex: 0x10}\n');
    expect([...b.cases[0]!.numbers]).toEqual([["days", 2.5], ["hex", 16]]);
  });
});

describe("the axis and the stops", () => {
  test("whole numbers move one by one, and the axis starts at 0", () => {
    const { config } = read([3, 14, 40], "14");
    expect(config).toEqual({ lo: 0, hi: 40, stops: Array.from({ length: 41 }, (_, i) => i), half: 0.5, language: "en" });
    expect(caseLimitTicks(config)).toEqual([0, 10, 20, 30, 40]);
  });
  test.each<[string, number[], string, { lo: number; hi: number }, number[]]>([
    ["below zero", [-7, 2, 5], "0", { lo: -7, hi: 5 }, [-7, -6, -5]],
    ["decimals", [0.4, 1.22, 3.7], "2", { lo: 0, hi: 3.7 }, [1.15, 1.2, 1.22, 1.25]],
    ["a limit between the round steps", [0.4, 1.2, 37], "2.35", { lo: 0, hi: 37 }, [2, 2.35, 2.5]],
    ["large whole numbers", [1000, 40_100, 90_000], "2000", { lo: 0, hi: 90_000 }, [40_000, 40_100, 40_200]],
    ["a limit past the highest number stays where the page put it", [1, 2, 3], "9", { lo: 0, hi: 9 }, [8, 9]],
    ["only zeros", [0, 0, 0], "0", { lo: 0, hi: 1 }, [0, 1]],
    ["a limit under 0, with every case over 0", [1, 2, 3], "-4", { lo: -4, hi: 3 }, [-4, -3, -2]],
    ["whole numbers and a limit that is none: the line stands on its number", [3, 14, 40], "14.5", { lo: 0, hi: 40, half: 0 } as { lo: number; hi: number }, [14, 14.5, 15]],
  ])("%s", (_n, vs, limit, want, stops) => {
    const { config } = read(vs, limit);
    expect(config).toMatchObject(want);
    const at = config.stops.indexOf(stops[0]!);
    expect(config.stops.slice(at, at + stops.length)).toEqual(stops);
  });
  test("a case on the limit is not over it, and its mark stands left of the line", () => {
    const { config } = read([13, 14, 15], "14");
    const s = caseLimitState(config, [13, 14, 15].map((v) => ({ v, status: "ok" })), 14);
    expect([s.under.total, s.over.total]).toEqual(["2 cases", "1 case"]);
    expect(s.x).toBeCloseTo((15 / 16) * 100, 2);
  });
  test("Norwegian writes a decimal comma and a space for thousands", () => {
    const { config } = read([0.5, 1200, 3], "1");
    expect(caseLimitState({ ...config, language: "no" }, [], 1200.5).value).toBe("1\u00a0200,5");
  });
});

/** A drawn board with the reader's script, and a key pressed on its slider. */
function live(vs: (number | string)[], limit: string) {
  return liveHtml(reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="' + limit + '" />', values(vs)));
}
/** The page's own DOM, with no script. */
function liveOf(html: string): Document {
  const d = new Window().document as unknown as Document;
  d.body.innerHTML = html;
  return d;
}
function liveHtml(html: string) {
  const w = new Window();
  const d = w.document as unknown as Document;
  d.body.innerHTML = html;
  installCasePictures(d, caseLimitState);
  const range = d.querySelector<HTMLInputElement>("input.cbl-range")!;
  const input = () => range.dispatchEvent(new w.Event("input", { bubbles: true }) as unknown as Event);
  const num = (sel: string) => Number(d.querySelector(sel)!.textContent.split(" ")[0]!.replace(/,/g, ""));
  return {
    d,
    range,
    /** What the page says: the line's number and the cases on each side. */
    now: () => [num("[data-cbl-value]"), num("[data-cbl-side=under] [data-cbl-total]"), num("[data-cbl-side=over] [data-cbl-total]")] as const,
    press(key: string) {
      const left = range.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event);
      if (!left) return;
      // The script left the key alone: a browser moves the slider by its own step.
      const [lo, hi, step] = [Number(range.min), Number(range.max), Number(range.step)];
      const at = Number(range.value);
      const to = { ArrowRight: at + step, ArrowLeft: at - step, Home: lo, End: hi }[key] ?? at;
      range.value = String(Number(Math.min(hi, Math.max(lo, to)).toFixed(6)));
      input();
    },
    /** The browser moves the slider itself, as a drag of its thumb or a screen reader does. */
    slide(to: number) {
      range.value = String(to);
      input();
    },
    hold: (type: "pointerdown" | "pointerup") => range.dispatchEvent(Object.assign(new w.Event(type, { bubbles: true }), { buttons: type === "pointerdown" ? 1 : 0 }) as unknown as Event),
  };
}

describe("the line's stops", () => {
  test.each<[string, number[], string]>([
    ["one far value", [0.5, 1.5, 2.5, 3.5, 4.5, 300.5], "5"],
    ["one far value, whole numbers", [1, 2, 3, 4, 5, 100_000], "1000"],
    ["whole numbers to 1,000", [1, 14, 15, 16, 701, 702, 1000], "14"],
    ["60 close values", Array.from({ length: 60 }, (_, i) => Number((i * 0.37).toFixed(2))), "5"],
    ["a limit between two round steps of a long axis", [1, 500_000_000, 1_000_000_000], "100000001"],
    ["under 0", [-300.25, -2.5, -1.5, 0.000001, 0.000002], "-2"],
  ])("the arrow keys reach every border between two cases, and the counts are right: %s", (_n, vs, limit) => {
    const { press, now } = live(vs, limit);
    const sorted = [...new Set(vs)].sort((a, b) => a - b);
    const walk = (key: string) => {
      const seen = [now()];
      for (let i = 0; i < 1200; i++) {
        press(key);
        if (now()[0] === seen.at(-1)![0]) break;
        seen.push(now());
      }
      return seen;
    };
    press("Home");
    const up = walk("ArrowRight");
    const down = walk("ArrowLeft");
    for (const seen of [up, down]) {
      for (const [at, under, over] of seen) expect([at, under, over]).toEqual([at, vs.filter((v) => v <= at).length, vs.filter((v) => v > at).length]);
      const between = (a: number, b: number) => seen.some(([at]) => at >= a && at < b);
      expect(sorted.slice(1).flatMap((b, i) => (between(sorted[i]!, b) ? [] : [`${sorted[i]} | ${b}`]))).toEqual([]);
      expect(seen.map(([at]) => at)).toContain(Number(limit));
    }
    expect(down.map(([at]) => at)).toEqual(up.map(([at]) => at).reverse());
  });
  test("on a short axis of whole numbers one press is one whole number, and a page a tenth of the axis", () => {
    const { press, now, range } = live([3, 14, 40], "14");
    const after = (key: string) => (press(key), now()[0]);
    expect(["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown", "PageUp", "PageDown", "Home", "End"].map(after)).toEqual([15, 16, 15, 14, 18, 14, 0, 40]);
    expect(range.getAttribute("aria-valuetext")).toBe("40. Over: 0 cases");
  });
  test("an arrow key held with Alt, Ctrl or Cmd is left to the browser", () => {
    const { range, now } = live([3, 14, 40], "14");
    for (const mod of ["altKey", "ctrlKey", "metaKey"]) {
      const e = new range.ownerDocument.defaultView!.KeyboardEvent("keydown", { key: "ArrowLeft", [mod]: true, bubbles: true, cancelable: true });
      expect([range.dispatchEvent(e), now()[0]]).toEqual([true, 14]);
    }
  });
  test("a page moves at least one stop, and never past an end", () => {
    const { press, now } = live([0, 1, 2], "1");
    const after = (key: string) => (press(key), now()[0]);
    expect(["PageUp", "PageUp", "PageDown", "PageDown", "PageDown"].map(after)).toEqual([2, 2, 1, 0, 0]);
  });
  test("a drag of the slider's own thumb takes the nearest stop; a screen reader's small push takes the next one", () => {
    const { slide, hold, now, range } = live([0.5, 1.5, 300.5], "5");
    hold("pointerdown");
    const drag = (to: number) => (slide(to), [now()[0], Number(range.value)]);
    expect([1.4, 1.1, 0.9, 5.2, 103].map(drag)).toEqual([[1.5, 1.5], [1.5, 1.5], [0.5, 0.5], [5, 5], [105, 105]]);
    hold("pointerup");
    expect([106, 104, 102].map(drag)).toEqual([[110, 110], [105, 105], [100, 100]]);
  });
});

describe("numbers of any size", () => {
  test("numbers closer than six decimals are one number, and the axis under them holds different ones", () => {
    for (const vs of [["1e-200", "2e-200", "3e-200"], ["1e-11", "2e-11", "3e-11"]]) {
      const html = reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="0" />', values(vs));
      expect(side(html, "under")).toStartWith("0 or less: 3 cases");
      const ticks = [...html.matchAll(/<span style="--x:[^"]*">([^<]*)<\/span>/g)].map((m) => m[1]);
      expect(ticks.length).toBeGreaterThan(1);
      expect(new Set(ticks).size).toBe(ticks.length);
    }
    expect(read([0.1234564, 2, 3], "0.1234561").cases[0]!.v).toBe(0.123456);
    expect(read([0.1234564, 2, 3], "0.1234561").limit).toBe(0.123456);
  });
  test("the largest numbers allowed are drawn", () => {
    expect(read([-1_000_000_000, 5, 1_000_000_000], "1000000000").config).toMatchObject({ lo: -1_000_000_000, hi: 1_000_000_000 });
  });
  test("a short axis far from 0 has its few stops", () => {
    expect(read([-999_999_999.999999, -999_999_999.999998, -999_999_999.999997], "-999999999.999999").config.stops).toEqual([-999_999_999.999999, -999_999_999.999998, -999_999_999.999997]);
  });
  /** 2,000 sets from a fixed seed: small, large, negative, equal, whole, and one case far away. */
  function sets(): { vs: number[]; limit: string }[] {
    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const number = () => (random() < 0.3 ? -1 : 1) * random();
    const power = () => 10 ** (Math.floor(random() * 24) - 12);
    return Array.from({ length: 2000 }, (_, n) => {
      const size = power();
      let vs = Array.from({ length: 3 + Math.floor(random() * 12) }, () => number() * size);
      if (n % 5 === 0) vs = vs.map(() => vs[0]!);
      if (n % 3 === 0) vs.push(number() * power());
      if (n % 2 === 0) vs = vs.map(Math.round);
      return { vs, limit: (n % 4 ? vs[0]! : number() * size).toFixed(n % 7) };
    });
  }
  const tooLarge = ({ vs, limit }: { vs: number[]; limit: string }) => [...vs, Number(limit)].some((v) => Math.abs(v) > 1_000_000_000);
  const drawn = sets().filter((s) => !tooLarge(s));

  test("2,000 sets: a picture unless a number is too large, every place on the axis is one, and no axis number is written twice", () => {
    for (const s of sets()) expect("fault" in read(s.vs, s.limit), JSON.stringify(s)).toBe(tooLarge(s));
    expect(drawn.length).toBeGreaterThan(1200);
    for (const s of drawn) {
      const { config, cases, limit } = read(s.vs, s.limit);
      const ticks = caseLimitTicks(config).map((v) => caseLimitState(config, [], v));
      const written = ticks.map((t) => t.value);
      expect(new Set(written).size, JSON.stringify([s, written])).toBe(written.length);
      const xs = [...ticks.map((t) => t.x), ...[config.lo, config.hi, limit].map((v) => caseLimitState(config, [], v).x), ...cases.map(({ v }) => caseLimitX(config, v))];
      expect(xs.filter((x) => !(x >= 0 && x <= 100)), JSON.stringify(s)).toEqual([]);
    }
  });
  test("the same sets: the stops go up from one end to the other, are few, and hold the limit and every case's number", () => {
    for (const s of drawn) {
      const { config, cases, limit } = read(s.vs, s.limit);
      const { lo, hi, stops } = config;
      expect([stops[0], stops.at(-1), lo < hi, stops.length <= 520 + s.vs.length], JSON.stringify(s)).toEqual([lo, hi, true, true]);
      expect(stops.every((v, i) => Number.isFinite(v) && (i === 0 || v > stops[i - 1]!)), JSON.stringify(s)).toBe(true);
      expect([limit, ...cases.map(({ v }) => v)].filter((v) => !stops.includes(v)), JSON.stringify(s)).toEqual([]);
    }
  });
});

describe("the numbers under the axis", () => {
  /** A number's width in px in the axis's 12 px type, rounded up from what Chromium draws. */
  const width = (t: string) => [...t].reduce((n, c) => n + (/\d/.test(c) ? 7.7 : c === "-" ? 5.7 : 4.4), 0);
  /** Each number's two ends on an axis 260 px wide, moved in where it would pass the board's edge (`.cbl-axis span`). */
  const spans = (config: CaseLimit["config"]) => {
    const [axis, margin] = [260, 22.4];
    return caseLimitTicks(config).map((v) => {
      const w = width(caseLimitState(config, [], v).value);
      const left = Math.max(-margin, Math.min((caseLimitX(config, v) / 100) * axis - w / 2, axis + margin - w));
      return { v, left, right: left + w };
    });
  };
  /** 3,000 sets from a fixed seed: 0 to 6 decimals, up to nine digits, some under 0, some close together far from 0. */
  function longSets(): CaseLimit[] {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    return Array.from({ length: 3000 }, (_, n) => {
      const [dec, size] = [n % 7, 10 ** Math.floor(random() * 9.99)];
      const far = n % 11 ? 0 : -random() * 9e8;
      const number = () => (far + (random() < 0.15 ? -1 : 1) * random() * (far ? 10 ** -(n % 6) : size)).toFixed(dec);
      return read(Array.from({ length: 3 + Math.floor(random() * 9) }, number), number());
    });
  }
  test("3,000 sets: two or more, each on the axis, lowest first, and none touches the next or passes the board's edge", () => {
    const wrong = { few: 0, order: 0, outside: 0, touching: 0 };
    for (const { config } of longSets()) {
      const at = spans(config);
      const pairs = at.slice(1).map((b, i) => [at[i]!, b] as const);
      if (at.length < 2) wrong.few++;
      if (pairs.some(([a, b]) => a.v >= b.v)) wrong.order++;
      if (at.some(({ v, left, right }) => v < config.lo || v > config.hi || left < -22.5 || right > 282.5)) wrong.outside++;
      if (pairs.some(([a, b]) => b.left - a.right < 2)) wrong.touching++;
    }
    expect(wrong).toEqual({ few: 0, order: 0, outside: 0, touching: 0 });
  });
  test.each<[string, (number | string)[], string, number[]]>([
    ["six decimals", [3.2, 12.5, 20.1, 41.234567], "14", [0, 41.234567]],
    ["nine digits", [120, 90_000_000, 450_000_000], "1000", [0, 450_000_000]],
    ["all under 0, where round numbers fit", [-41.234567, -41.2, -40.5], "-41", [-41, -40.5]],
    ["only zeros, in whole numbers: no fraction", [0, 0, 0], "0", [0, 1]],
    ["at most six steps, also where more would fit", [1, 3, 7], "3", [0, 2, 4, 6]],
    ["round numbers that fit stay", [3.2, 12.5, 41.2], "14", [0, 20, 40]],
    ["two round numbers that fit stay", [1, 2, 123_456_789], "2", [0, 100_000_000]],
  ])("%s", (_n, vs, limit, want) => {
    expect(caseLimitTicks(read(vs, limit).config)).toEqual(want);
  });
});

describe("the marks", () => {
  const overlaps = (xs: number[], width: number) => {
    const s = stackMarks(xs, width);
    return xs.some((x, i) => xs.some((y, j) => j > i && Math.abs(x - y) * (width / 100) < s.size && Math.abs(s.levels[i]! - s.levels[j]!) * s.step < s.size));
  };
  test("no mark covers another, at both widths", () => {
    const xs = [0, 0, 0, 1, 2, 2, 3, 50, 50.5, 51, 100];
    for (const w of [520, 240]) expect(overlaps(xs, w)).toBe(false);
  });
  test("a pile too tall is pushed together: every case keeps a step of its own, within the height", () => {
    const s = stackMarks(Array.from({ length: CASEBOARD_MAX_CASES }, () => 0), 520);
    expect(new Set(s.levels).size).toBe(CASEBOARD_MAX_CASES);
    expect(s.height).toBeLessThanOrEqual(244);
  });
});

describe("the picture", () => {
  const html = reader(LIMIT);
  test("among cases with one number, each status has its own place: the ones that went wrong lie on top", () => {
    const statuses = ["wrong", "wait", "lost", "ok", "hold", "none"];
    const { d } = liveHtml(reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="1" />', statuses.map((s) => `- {id: ${s}, status: ${s}, n: 5}`).join("\n")));
    const marks = [...d.querySelectorAll<HTMLElement>(".cbl-mark")];
    const upward = (name: string) => [...marks].sort((a, b) => Number(a.style.getPropertyValue(name)) - Number(b.style.getPropertyValue(name))).map((m) => m.title.split(":")[0]);
    expect(["--w", "--n", "--z"].map(upward)).toEqual(Array(3).fill(["ok", "none", "lost", "wait", "hold", "wrong"]));
    expect(marks.map((m) => m.style.getPropertyValue("--z"))).toEqual(["0", "1", "2", "3", "4", "5"]);
  });
  test("the server's own drawing lists the ten highest cases over the line and hides the rest", () => {
    const first = liveHtml(reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="1" />', values(Array.from({ length: 13 }, (_, i) => i + 1)))).d;
    const rows = [...first.querySelectorAll<HTMLElement>(".cbl-list > li")];
    expect(rows.map((li) => Number(li.dataset.cblV))).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(rows.map((li) => li.hidden)).toEqual([...Array(10).fill(false), true, true, true]);
    expect(first.querySelector<HTMLElement>(".cbl-more")!.hidden).toBe(false);
  });
  test("the picture, and the line that says why there is none, are the reader's alone", () => {
    const only = (md: string, sel: string) => liveOf(reader(md)).querySelector(sel)!.hasAttribute(READER_ONLY_ATTR);
    expect([only(LIMIT, ".cbl"), only(tag('limit="14"'), ".cb-warning")]).toEqual([true, true]);
  });
  test("500 cases, as many as a board draws, are no fault", () => {
    expect(read(Array.from({ length: CASEBOARD_MAX_CASES }, (_, i) => i), "2").cases).toHaveLength(500);
  });
  test("the count on each side, by status, in the page's own words", () => {
    expect(side(html, "under")).toBe("14 days or less: 2 cases …0 still out, ✕0 came back late, ✓2 came back in time");
    expect(side(html, "over")).toBe("Over 14 days: 3 cases …1 still out, ✕2 came back late, ✓0 came back in time");
  });
  test("a mark per case with the number, lowest first, and the rows stay", () => {
    expect([...html.matchAll(/cbl-mark"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "LIB-1: came back in time, 3 days", "LIB-2: came back in time, 14 days", "LIB-3: came back late, 15 days, over the line", "LIB-5: came back late, 21 days, over the line", "LIB-4: still out, 40 days, over the line",
    ]);
    expect(html).toContain('data-cb-say="LIB-3 — came back late, 15 days: a &lt; b &amp; c"');
    expect(html.match(/class="cb-row"/g)).toHaveLength(7);
  });
  test("the marks over the line are marked so from the server, and a case on the limit is not", () => {
    const over = (h: string) => [...h.matchAll(/title="([^":]*):[^"]*"[^>]* data-cbl-past/g)].map((m) => m[1]);
    expect(over(html)).toEqual(["LIB-3", "LIB-5", "LIB-4"]);
    expect(over(reader(tag('number="days" limit="40" unit="days"')))).toEqual([]);
    expect(reader(LIMIT, undefined, "no")).toContain('aria-label="LIB-3: came back late, 15 days, over streken"');
  });
  test("each count and heading keeps room for its longest text", () => {
    const fits = (h: string) => [...h.matchAll(/data-cbl-fit="([^"]*)"/g)].map((m) => m[1]);
    expect(fits(html)).toEqual([
      "00 days or less: 0 cases", "0 still out,", "0 came back late,", "0 came back in time",
      "Over 00 days: 0 cases", "0 still out,", "0 came back late,", "0 came back in time",
    ].map((t) => expect.stringContaining(t)));
    // The most digits, and the most of each sign, that any stop is written with.
    const mixed = fits(reader(tag('number="n" limit="0.25"'), values([-3, 1200, 0.25, ...Array.from({ length: 9 }, () => 7)])));
    expect(mixed[0]).toBe(",-.0000 or less: 00 cases");
  });
  test.each<["en" | "no", string, string, string[]]>([
    ["en", "days", "14 days. Over: 3 cases, 1 still out, 2 came back late", ["15 days. Over: 2 cases, 1 still out, 1 came back late", "21 days. Over: 1 case, 1 still out", "40 days. Over: 0 cases"]],
    ["no", "dager", "14 dager. Over: 3 saker, 1 still out, 2 came back late", ["15 dager. Over: 2 saker, 1 still out, 1 came back late", "21 dager. Over: 1 sak, 1 still out", "40 dager. Over: 0 saker"]],
  ])("the slider says how the cases over the line ended, from the server and at each stop: %s", (language, unit, first, after) => {
    const { range, press } = liveHtml(reader(tag(`number="days" limit="14" unit="${unit}"`), undefined, language));
    const said = () => range.getAttribute("aria-valuetext")!;
    expect(said()).toBe(first);
    const heard = [first];
    for (let i = 0; i < 26; i++) (press("ArrowRight"), heard.push(said()));
    expect([heard[1], heard[7], heard[26]]).toEqual(after);
    for (let i = 0; i < 26; i++) press("ArrowLeft");
    expect(said()).toBe(first);
  });
  test.each<["en" | "no", string, string]>([
    ["en", "The cases over the line, highest first", "of"],
    ["no", "Sakene over streken, høyeste først", "av"],
  ])("a list cut at ten says so in its heading, with no script too, and follows the line and the button: %s", (language, words, of) => {
    const drawn = (n: number) => reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="1" />', values(Array.from({ length: n + 1 }, (_, i) => i + 1)), language);
    expect([12, 11, 10].map((n) => text(drawn(n), ".cbl-head"))).toEqual([`${words}: 10 ${of} 12`, `${words}: 10 ${of} 11`, words]);
    const { d, press } = liveHtml(drawn(12));
    const heading = () => text(d.body.innerHTML, ".cbl-head");
    const after = (key: string) => (press(key), heading());
    expect(["ArrowRight", "ArrowRight", "ArrowLeft"].map(after)).toEqual([`${words}: 10 ${of} 11`, words, `${words}: 10 ${of} 11`]);
    const more = d.querySelector<HTMLElement>(".cbl-more")!;
    expect([0, 1].map(() => (more.click(), heading()))).toEqual([words, `${words}: 10 ${of} 11`]);
  });
  /** The words of a page that writes links and signs in its unit and labels, as every name of the picture says them. */
  const SIGNED = '<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="[[Open days|days]] *net*" labels="ok:see [[Returns]],wrong:**late** &amp; `lost` [fee](https://example.org/fee),wait:<14 and >3" />';
  test("a name, a title and a spoken text hold the words of a link, bold, code and an entity, not their signs", () => {
    const { d, press } = liveHtml(reader(SIGNED, `${YAML}- {id: "LIB-8 **b**", status: wait, days: 50}\n`));
    const get = (sel: string, name: string) => d.querySelector(sel)!.getAttribute(name);
    const mark = '.cbl-mark[data-cbl-v="15"]';
    expect(get(mark, "title")).toBe("LIB-3: late & lost fee, 15 days net");
    expect(get(mark, "aria-label")).toBe("LIB-3: late & lost fee, 15 days net, over the line");
    expect(get(mark, "data-cb-say")).toBe("LIB-3 — late & lost fee, 15 days net: a < b & c");
    expect(get(".cbl", "aria-label")).toBe("Cases by days net: loans.yaml");
    expect(get(".cbl-range", "aria-label")).toBe("Move the line: days net");
    const said = "14 days net. Over: 4 cases, 2 <14 and >3, 2 late & lost fee";
    expect(get(".cbl-range", "aria-valuetext")).toBe(said);
    press("ArrowRight");
    expect(get(".cbl-range", "aria-valuetext")).toBe("15 days net. Over: 3 cases, 2 <14 and >3, 1 late & lost fee");
    press("ArrowLeft");
    expect(get(".cbl-range", "aria-valuetext")).toBe(said);
    // A case's own id is no text of the page: it is said as the row prints it.
    expect(get('.cbl-mark[data-cbl-v="50"]', "title")).toBe("LIB-8 **b**: <14 and >3, 50 days net");
  });
  test("the room kept for a text is the text as printed: a link's words, and the signs the page shows", () => {
    const { d } = liveHtml(reader(SIGNED));
    const flat = (s: string) => s.replace(/\d+/g, "#").replace(/#[^#]*$/, (m) => m.replace(/ cases?$/, ""));
    const kept = [...d.querySelectorAll<HTMLElement>("[data-cbl-fit]")].map((el) => [flat(el.dataset.cblFit!), flat(el.lastElementChild!.textContent!.trim())]);
    expect(kept).toHaveLength(8);
    for (const [room, printed] of kept) expect(room).toBe(printed!);
    const unit = d.querySelector(".cbl-unit")!.textContent!;
    expect(unit).toBe(" days *net*");
    expect(d.querySelector(".cbl-grip")!.getAttribute("style")).toBe(`--g:${"00".length + unit.length}`);
  });
  test("a case without the number is counted and named; text that looks like a number is none", () => {
    expect(text(html)).toContain("2 cases have no number: LIB-6, LIB-7");
  });
  test.each<["en" | "no", number, string]>([
    ["en", 1, "1 case has no number"], ["en", 10, "10 cases have no number"], ["en", 11, "11 cases have no number"],
    ["no", 1, "1 sak mangler tall"], ["no", 10, "10 saker mangler tall"], ["no", 11, "11 saker mangler tall"],
  ])("the cases with no number are all named, and more than ten of them are folded: %s, %i", (language, n, words) => {
    const { d } = liveHtml(reader(LIMIT, `- {id: a, days: 1}\n- {id: b, days: 2}\n- {id: c, days: 3}\n${Array.from({ length: n }, (_, i) => `- {id: N-${i}}`).join("\n")}\n`, language));
    const none = d.querySelector(".cbl-none")!;
    expect([none.tagName, none.hasAttribute("open")]).toEqual([n > 10 ? "DETAILS" : "P", false]);
    expect((none.querySelector("summary") ?? none).textContent!.split(":")[0]).toBe(words);
    expect([...none.querySelectorAll(".cbl-ref")].map((a) => a.textContent)).toEqual(Array.from({ length: n }, (_, i) => `N-${i}`));
  });
  test("one case on a side is «1 sak» in Norwegian and «1 case» in English", () => {
    const sides = (language: "en" | "no") => ["under", "over"].map((s) => side(reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="1" />', values([1, 2, 3]), language), s).split(" ✓")[0]);
    expect([sides("no"), sides("en")]).toEqual([["1 eller mindre: 1 sak", "Over 1: 2 saker"], ["1 or less: 1 case", "Over 1: 2 cases"]]);
  });
  test("the names of the picture, the slider and the button are Norwegian on a Norwegian wiki", () => {
    const { d } = liveHtml(reader('<CaseBoard src="loans.yaml" view="limit" number="n" limit="1" />', values(Array.from({ length: 13 }, (_, i) => i + 1)), "no"));
    const more = d.querySelector<HTMLElement>(".cbl-more")!;
    const get = (sel: string) => d.querySelector(sel)!.getAttribute("aria-label");
    expect([get(".cbl"), get(".cbl-range"), d.querySelector(".cbl-name")!.textContent]).toEqual(["Saker etter n: loans.yaml", "Flytt streken: n", "Saker etter n"]);
    expect([more.textContent, (more.click(), more.textContent), (more.click(), more.textContent)]).toEqual(["Vis alle 12", "Vis de 10 første", "Vis alle 12"]);
  });
  test("a label with a fact-check in it gives its words alone, and one with an arrow stands as written", () => {
    const { d } = liveHtml(reader('<CaseBoard src="loans.yaml" view="limit" number="days" limit="14" unit="<Fact>days</Fact>" labels="wrong:<Fact>came back **late**</Fact>,wait:3 → 5 days" />'));
    const title = (v: number) => d.querySelector(`.cbl-mark[data-cbl-v="${v}"]`)!.getAttribute("title");
    expect([title(15), title(40)]).toEqual(["LIB-3: came back late, 15 days", "LIB-4: 3 → 5 days, 40 days"]);
    expect(d.querySelector(".cbl-range")!.getAttribute("aria-valuetext")).toBe("14 days. Over: 3 cases, 1 3 → 5 days, 2 came back late");
  });
  test("Norwegian words on a Norwegian wiki", () => {
    const no = text(reader(tag('number="days" limit="14" unit="dager"'), undefined, "no"));
    for (const words of ["14 dager eller mindre: 2 saker", "Over 14 dager: 3 saker", "2 saker mangler tall"]) expect(no).toContain(words);
  });
  test("its links follow a second board's renamed rows", () => {
    const two = reader(`${LIMIT}\n\n${LIMIT}\n`);
    const hrefs = [...two.matchAll(/class="cbl-ref" href="#([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.filter((h) => h.startsWith("case-lib-4"))).toEqual(["case-lib-4", "case-lib-4-2"]);
    for (const h of hrefs) expect(two).toContain(`<div class="cb-row" id="${h}">`);
    expect([...two.matchAll(/class="cbl"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual(["Cases by days: loans.yaml", "Cases by days: loans.yaml (2)"]);
  });
});

/** Every event a pointer sends, on the slider of a board whose cases stand on each whole number from 0 to 40. */
function pointers() {
  const { d, range, now, press } = live(Array.from({ length: 41 }, (_, i) => i), "30");
  const W = d.defaultView as unknown as Window;
  const plot = d.querySelector<HTMLElement>(".cbl-marks")!;
  // happy-dom lays nothing out: 42 px, so the line stands on the number the pointer is at.
  plot.getBoundingClientRect = () => ({ left: 0, width: 42 }) as DOMRect;
  const line = () => now()[0];
  const send = (type: string, pointerId: number, buttons: number, on: Element, clientX = 0, button = 0) =>
    void on.dispatchEvent(Object.assign(new W.Event(type, { bubbles: true }), { pointerId, buttons, clientX, button, pointerType: "mouse" }) as unknown as Event);
  const input = (value: number) => {
    range.value = String(value);
    range.dispatchEvent(new W.Event("input", { bubbles: true }) as unknown as Event);
    return line();
  };
  return {
    d, range, plot, line, send, press,
    blur: () => void W.dispatchEvent(new W.Event("blur")),
    /** The browser's own drag: the pointer that pressed moves, then the slider says where its thumb is. */
    dragTo: (value: number, id = 1) => (send("pointermove", id, 1, range), input(value)),
    /** A screen reader's push: shorter than half a stop, with no pointer and no key. */
    push: (way = 1) => input(line() + 0.25 * way),
  };
}
type Pointers = ReturnType<typeof pointers>;
const [OWN, OTHER] = [1, 2];
describe("who holds the line: a drag follows its pointer, all else is a push", () => {
  const thumbs = Array.from({ length: 25 }, (_, i) => Math.round((30 - i * 0.4) * 10) / 10);
  const page = (p: Pointers) => p.d.body;
  /** What does not end the slider's press, while its pointer still drags it. */
  test.each<[string, (p: Pointers) => void]>([
    ["nothing", () => {}],
    ["the window loses focus", (p) => p.blur()],
    ["another pointer hovers over the picture", (p) => p.send("pointermove", OTHER, 0, p.plot)],
    ["another pointer hovers over the slider", (p) => p.send("pointermove", OTHER, 0, p.range)],
    ["another pointer goes down and up on the page", (p) => (p.send("pointerdown", OTHER, 1, page(p)), p.send("pointerup", OTHER, 0, page(p)))],
    ["another pointer goes down on the slider too, and up", (p) => (p.send("pointerdown", OTHER, 1, p.range), p.send("pointerup", OTHER, 0, p.range))],
    ["another pointer is taken by the browser", (p) => (p.send("pointerdown", OTHER, 1, page(p)), p.send("pointercancel", OTHER, 0, page(p)))],
    ["another pointer loses its capture", (p) => p.send("lostpointercapture", OTHER, 0, p.plot)],
    ["another pointer drags over the page", (p) => (p.send("pointerdown", OTHER, 1, page(p)), p.send("pointermove", OTHER, 1, page(p)))],
    ["the browser says that the capture is lost, and drags on", (p) => p.send("lostpointercapture", OWN, 1, p.range)],
  ])("the slider is dragged, and %s: the line follows the thumb and never turns back", (_n, meanwhile) => {
    for (const at of [1, 2, 3, 4]) {
      const p = pointers();
      p.send("pointerdown", OWN, 1, p.range);
      const seen = thumbs.map((v, i) => (i === at * 5 && meanwhile(p), p.dragTo(v)));
      expect(seen).toEqual(thumbs.map(Math.round));
      // A key in the middle moves one stop, and the drag goes on from the thumb.
      const from = p.line();
      p.press("ArrowRight");
      expect([p.line(), p.dragTo(19.8)]).toEqual([from + 1, 20]);
      p.send("pointerup", OWN, 0, p.range);
      expect([p.push(), p.push(-1), p.push(-1)]).toEqual([21, 20, 19]);
    }
  });
  test("while the slider is only pressed, another pointer does not end its press", () => {
    const p = pointers();
    p.send("pointerdown", OWN, 1, p.range);
    for (const type of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"]) p.send(type, OTHER, 0, p.plot);
    p.range.value = "29.8";
    p.range.dispatchEvent(new (p.d.defaultView as unknown as Window).Event("input", { bubbles: true }) as unknown as Event);
    expect(p.line()).toBe(30);
  });
  /** Every way a press ends. */
  const ENDS: [string, (p: Pointers, on: Element) => void][] = [
    ["pointerup", (p, on) => p.send("pointerup", OWN, 0, on)],
    ["pointercancel", (p, on) => p.send("pointercancel", OWN, 0, on)],
    ["a lost capture", (p, on) => p.send("lostpointercapture", OWN, 0, on)],
    ["a move with no button", (p) => p.send("pointermove", OWN, 0, p.d.body)],
    ["a move with the right button alone", (p) => p.send("pointermove", OWN, 2, p.d.body)],
    ["blur", (p) => p.blur()],
  ];
  test.each(ENDS)("the slider's press is over by %s: a push and an arrow key each move one stop", (_n, over) => {
    const p = pointers();
    p.send("pointerdown", OWN, 1, p.range);
    p.dragTo(20.2);
    over(p, p.range);
    expect([p.push(), p.push(), p.push(-1), (p.press("ArrowLeft"), p.line())]).toEqual([21, 22, 21, 20]);
  });
  test.each(ENDS)("the line on the picture is let go by %s, and not by another pointer", (name, over) => {
    const p = pointers();
    p.send("pointerdown", OWN, 1, p.plot, 11);
    for (const type of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"]) p.send(type, OTHER, 0, p.plot);
    p.send("pointermove", OWN, 1, p.plot, 16);
    expect(p.line()).toBe(15);
    p.d.body.focus();
    over(p, p.plot);
    // Only a release that the page heard hands the arrow keys to the slider.
    expect(p.d.activeElement === p.range).toBe(name === "pointerup");
    p.send("pointermove", OWN, 1, p.plot, 6);
    expect([p.line(), p.push(), (p.press("ArrowRight"), p.line())]).toEqual([15, 16, 17]);
  });
  test("another pointer with its button down does not move the line a pointer drags on the picture", () => {
    const p = pointers();
    p.send("pointerdown", OWN, 1, p.plot, 11);
    p.send("pointerdown", OTHER, 1, page(p));
    p.send("pointermove", OTHER, 1, p.plot, 31);
    expect(p.line()).toBe(10);
  });
  test("a press with the right or the middle button on the picture leaves the line, and drags nothing", () => {
    for (const [button, buttons] of [[2, 2], [1, 4], [2, 3]] as const) {
      const p = pointers();
      p.send("pointerdown", OWN, buttons, p.plot, 11, button);
      expect(p.line()).toBe(30);
      p.send("pointermove", OWN, 1, p.plot, 16);
      expect(p.line()).toBe(30);
    }
  });
  test("while one board's slider is held, a push on another board's moves one stop", () => {
    const p = pointers();
    page(p).insertAdjacentHTML("beforeend", p.d.querySelector(".caseboard")!.outerHTML);
    const other = [...p.d.querySelectorAll<HTMLInputElement>("input.cbl-range")][1]!;
    p.send("pointerdown", OWN, 1, p.range);
    other.value = "30.25";
    other.dispatchEvent(new (p.d.defaultView as unknown as Window).Event("input", { bubbles: true }) as unknown as Event);
    expect([other.value, p.range.value]).toEqual(["31", "30"]);
  });
  test("a push with nobody at the slider moves one stop, also with a button held elsewhere on the page", () => {
    const p = pointers();
    expect([p.push(), p.push(-1), p.push(-1)]).toEqual([31, 30, 29]);
    p.send("pointerdown", OWN, 1, p.d.body);
    p.send("pointermove", OWN, 1, p.d.body);
    expect(p.push()).toBe(30);
    // The right button opens a menu: it drags no slider.
    p.send("pointerdown", OTHER, 2, p.range);
    expect(p.push()).toBe(31);
  });
});

describe("the marks by mouse and by keys, in both views", () => {
  const drawn = (view: string, wrap = (html: string) => html) => {
    const { d, now, range } = liveHtml(wrap(reader(`<CaseBoard src="loans.yaml" view="${view}" ${view === "limit" ? 'number="days" limit="14"' : ""} />`)));
    const marks = [...d.querySelectorAll<HTMLElement>("button.cb-dot")];
    const W = d.defaultView as unknown as Window;
    return {
      d, now, range, marks, W,
      say: () => d.querySelector(".cb-dots-say")!.textContent,
      pressed: () => marks.flatMap((m, i) => (m.getAttribute("aria-pressed") === "true" ? [i] : [])),
      stops: () => marks.flatMap((m, i) => (m.getAttribute("tabindex") === "0" ? [i] : [])),
      key: (key: string) => {
        d.activeElement!.dispatchEvent(new W.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event);
        return marks.findIndex((m) => m === d.activeElement);
      },
    };
  };
  test.each(["limit", "dots"])("a mark pressed again is let go, and its case is no longer said: %s", (view) => {
    const { marks, say, pressed, stops } = drawn(view);
    marks[2]!.click();
    expect([pressed(), stops(), say()!.length > 0]).toEqual([[2], [2], true]);
    marks[2]!.click();
    expect([pressed(), stops(), say()]).toEqual([[], [2], ""]);
    marks[2]!.click();
    marks[3]!.click();
    expect([pressed(), stops()]).toEqual([[3], [3]]);
  });
  test.each(["limit", "dots"])("the arrow keys, Home and End skip the marks a lens hides: %s", (view) => {
    const { marks, key, stops } = drawn(view);
    const last = marks.length - 1;
    for (const i of [0, 2, last]) marks[i]!.getClientRects = () => [] as unknown as DOMRectList;
    marks[1]!.focus();
    expect([key("ArrowRight"), stops(), key("ArrowLeft"), key("End"), stops(), key("Home"), key("ArrowLeft")]).toEqual([3, [3], 1, last - 1, [last - 1], 1, 1]);
  });
  test("on a page written from right to left the left arrow is the next square, and Up, Down, Home and End do not turn", () => {
    const { marks, key } = drawn("dots", (html) => html.replace('<button type="button"', '<button type="button" style="direction: rtl"').replace(/(<button type="button")(?! style)/g, '$1 style="direction: rtl"'));
    marks[1]!.focus();
    expect(["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "End", "Home"].map(key)).toEqual([2, 1, 2, 1, marks.length - 1, 0]);
  });
  test("a copy of the picture in a page's small preview is left alone: its marks, slider, button and line", () => {
    const { d, marks, range, W, pressed, say, now } = drawn("limit", (html) => `<div class="wiki-ref-peek">${html}</div>`);
    const before = d.body.innerHTML;
    marks[2]!.click();
    d.querySelector<HTMLElement>(".cbl-more")!.click();
    range.dispatchEvent(new W.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }) as unknown as Event);
    range.value = "40";
    range.dispatchEvent(new W.Event("input", { bubbles: true }) as unknown as Event);
    const plot = d.querySelector<HTMLElement>(".cbl-marks")!;
    plot.getBoundingClientRect = () => ({ left: 0, width: 41 }) as DOMRect;
    plot.dispatchEvent(Object.assign(new W.Event("pointerdown", { bubbles: true }), { pointerId: 1, buttons: 1, button: 0, clientX: 30, pointerType: "mouse" }) as unknown as Event);
    expect([pressed(), say(), now()[0]]).toEqual([[], "", 14]);
    expect(d.body.innerHTML).toBe(before);
    const dots = drawn("dots", (html) => `<div class="wiki-ref-peek">${html}</div>`);
    dots.marks[2]!.click();
    expect([dots.pressed(), dots.say()]).toEqual([[], ""]);
  });
});

describe("the page's own texts in names and lines, in both views", () => {
  const board = (view: string, attrs: string, yaml = YAML) => liveHtml(reader(`<CaseBoard src="loans.yaml" view="${view}" ${view === "limit" ? 'number="days" limit="14"' : ""} ${attrs} />`, yaml));
  /** Every attribute of the picture. `data-cbl-fit` is left out: it is the text as the page prints it, unseen, and no name. */
  const values = (d: Document) =>
    [...d.querySelectorAll(".cbl, .cbl *, .cb-dots, .cb-dots *")].flatMap((el) => [...el.attributes].filter((a) => a.name !== "data-cbl-fit").map((a) => `${a.name}=${a.value}`));
  const say = (d: Document, id: string) => {
    [...d.querySelectorAll<HTMLElement>("button.cb-dot")].find((b) => b.title.includes(id))!.click();
    return d.querySelector(".cb-dots-say")!.textContent;
  };
  test.each(["&#10;", "&#10;&#10;", "&#x0a;&#x0A;", "&#13;&#10;&#13;&#10;", "&#13;", "<br>", "<BR>", "<br/><br />", "&lt;br&gt;", " &#10; &#10; "])("a line break written as %j is a space, in every attribute and in each line the script writes", (br) => {
    const attrs = `unit="full${br}days" labels="ok:came${br}back,wrong:late${br}home"`;
    const dots = board("dots", attrs).d;
    const { d, range, press } = board("limit", attrs);
    expect(say(dots, "LIB-3")).toBe("LIB-3 — late home: a < b & c");
    expect(say(d, "LIB-3")).toBe("LIB-3 — late home, 15 full days: a < b & c");
    expect(range.getAttribute("aria-valuetext")).toBe("14 full days. Over: 3 cases, 1 wait, 2 late home");
    press("ArrowRight");
    expect(range.getAttribute("aria-valuetext")).toBe("15 full days. Over: 2 cases, 1 wait, 1 late home");
    const all = [...values(dots), ...values(d)];
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((v) => /<br|[\r\n]/i.test(v))).toEqual([]);
    expect([...dots.querySelectorAll("br"), ...d.querySelectorAll("br")].length).toBe(0);
  });

  const apart = (s: string) => `\u2068${s}\u2069`;
  test.each([["Arabic", "مرحبا بالعالم", "متأخر", "أيام"], ["Hebrew", "שלום עולם", "באיחור", "ימים"]])("%s: an id, a label, a unit and a short text written from right to left each stand apart, on the page and in what the script writes", (_n, id, late, unit) => {
    const yaml = `${YAML}- {id: ${id}, status: wrong, days: 22, kort: ${late} 7}\n- {id: ${id} 2, status: ok}\n`;
    const attrs = `unit="${unit}" labels="wrong:${late},wait:see [[${late}]]"`;
    const [ID, L, U, K, SEE] = [id, late, unit, `${late} 7`, `see ${late}`].map(apart);
    const dots = board("dots", attrs, yaml).d;
    expect(say(dots, id)).toBe(`${ID} — ${L}: ${K}`);
    expect([...dots.querySelectorAll(".cb-dots-label")].map((el) => el.textContent)).toEqual(["‖ hold · 1", `… ${SEE} · 1`, `✕ ${L} · 3`, "✓ ok · 4"]);
    const { d, range, press } = board("limit", attrs, yaml);
    const get = (sel: string) => d.querySelector(sel)!;
    const mark = get('.cbl-mark[data-cbl-v="22"]');
    expect([mark.getAttribute("title"), mark.getAttribute("aria-label")]).toEqual([`${ID}: ${L}, 22 ${U}`, `${ID}: ${L}, 22 ${U}, over the line`]);
    expect(say(d, id)).toBe(`${ID} — ${L}, 22 ${U}: ${K}`);
    expect(say(d, id)).toBe("");
    expect(get('.cbl-list > li[data-cbl-v="22"]').textContent).toBe(`${ID} 22 ${U} · ✕ ${L} — ${K}`);
    expect(get('.cbl-list > li[data-cbl-v="40"]').textContent).toBe(`LIB-4 40 ${U} · … ${SEE}`);
    expect(get(".cbl-none").textContent).toBe(`3 cases have no number: LIB-6, LIB-7, ${apart(`${id} 2`)}`);
    expect(get("[data-cbl-side=over] strong").textContent).toBe(`Over 14 ${U}: 4 cases`);
    expect([...d.querySelectorAll("[data-cbl-side=over] .cbl-part")].map((el) => el.textContent)).toEqual([`…1 ${SEE}, `, `✕3 ${L}, `, "✓0 ok"]);
    expect([get(".cbl-name").textContent, get(".cbl").getAttribute("aria-label"), range.getAttribute("aria-label")]).toEqual([`Cases by ${U}`, `Cases by ${U}: loans.yaml`, `Move the line: ${U}`]);
    press("ArrowRight");
    expect(range.getAttribute("aria-valuetext")).toBe(`15 ${U}. Over: 3 cases, 1 ${SEE}, 2 ${L}`);
    // The handle's width counts the letters it shows.
    expect(get(".cbl-grip").getAttribute("style")).toBe(`--g:${"00".length + 1 + unit.length}`);
  });
  /** A character of each kind written from right to left; every one pulls the number beside it, letter or not. */
  const PULLS: [string, string][] = [
    ["a letter", "\u05e9"], ["the mark", "\u200f"], ["an override", "\u202e"], ["an embedding", "\u202b"], ["an isolate", "\u2067"],
    ["the rial sign", "\ufdfc"], ["the afghani sign", "\u060b"], ["an Arabic digit", "\u0663"], ["an N'Ko digit", "\u07c1"],
    ["a Hebrew presentation form", "\ufb2a"], ["an Arabic presentation form", "\ufeb5"], ["a letter past U+FFFF", "\u{10900}"], ["a digit past U+FFFF", "\u{1e950}"],
  ];
  test.each(PULLS)("%s sets a Latin id, label, unit and short text apart, in both views", (_n, sign) => {
    const [id, late, unit, kort] = ["A", "late", "d", "shelf"].map((t) => t + sign) as [string, string, string, string];
    const yaml = `${YAML}- {id: "${id}", status: wrong, days: 22, kort: "${kort}"}\n`;
    const attrs = `unit="${unit}" labels="wrong:${late}"`;
    const [ID, L, U, K] = [id, late, unit, kort].map(apart);
    expect(say(board("dots", attrs, yaml).d, id)).toBe(`${ID} — ${L}: ${K}`);
    const { d } = board("limit", attrs, yaml);
    expect(say(d, id)).toBe(`${ID} — ${L}, 22 ${U}: ${K}`);
    expect(d.querySelector('.cbl-list > li[data-cbl-v="22"]')!.textContent).toBe(`${ID} 22 ${U} · ✕ ${L} — ${K}`);
    expect(d.querySelector("[data-cbl-side=over] strong")!.textContent).toBe(`Over 14 ${U}: 4 cases`);
  });
  test("the blocks for right-to-left writing are set apart from end to end, and their neighbours are not", () => {
    const wrapped = (cs: number[]) => cs.filter((c) => setApart(`A${String.fromCodePoint(c)}`) !== `A${String.fromCodePoint(c)}`);
    const inside = [0x590, 0x8ff, 0xfb1d, 0xfdff, 0xfe70, 0xfeff, 0x10800, 0x10fff, 0x1e800, 0x1efff, 0x200f, 0x202b, 0x202e, 0x2067];
    expect(wrapped(inside)).toEqual(inside);
    expect(wrapped([0x41, 0xe5, 0x58f, 0x900, 0xfb1c, 0xfe00, 0xfe6f, 0xff00, 0x107ff, 0x11000, 0x1e7ff, 0x1f000, 0x200e, 0x202a, 0x202c, 0x202d, 0x2066, 0x2068, 0x2069, 0x20ac])).toEqual([]);
  });
  test("a board with no such character has neither sign, and no mark-up in their place", () => {
    for (const view of ["limit", "dots"]) {
      const html = reader(`<CaseBoard src="loans.yaml" view="${view}" number="days" limit="14" unit="días" labels="ok:в срок,wrong:遅れ — 3 €" />`);
      expect(html).toContain(view === "limit" ? 'class="cbl"' : 'class="cb-dots"');
      expect(html).not.toMatch(/[\u2066-\u2069]|<bdi|data-cb-id/);
    }
  });
  test.each(["limit", "dots"])("a short text that is mark-up is written as letters, as the list prints it: %s", (view) => {
    const kort = "a&lt;br&gt;b &lt;img src=x&gt; &lt;b&gt;c&lt;/b&gt;";
    const { d } = board(view, "", `${YAML}- {id: LIB-8, status: wrong, days: 22, kort: "${kort}"}\n`);
    expect(say(d, "LIB-8")).toEndWith("a<br>b <img src=x> <b>c</b>");
    expect(d.querySelector(".cb-dots-say")!.childElementCount).toBe(0);
    if (view === "limit") expect(d.querySelector('.cbl-list > li[data-cbl-v="22"]')!.textContent).toEndWith("— a<br>b <img src=x> <b>c</b>");
  });
});

describe("no picture: the reader and the lint give one reason", () => {
  const many = values(Array.from({ length: CASEBOARD_MAX_CASES + 1 }, (_, i) => i));
  test.each([
    ["no number=", tag('limit="14"'), YAML, "number= is missing: the name of the field that holds the number"],
    ["no limit=", tag('number="days"'), YAML, "limit= is missing: where the line stands at first"],
    ["a limit in words", tag('number="days" limit="two weeks"'), YAML, 'limit="two weeks" is not a number'],
    ["a number no case has", tag('number="weeks" limit="2"'), YAML, 'no case has a number in "weeks"'],
    ["two cases", LIMIT, "- {id: a, days: 1}\n- {id: b, days: 2}\n", 'only 2 cases have a number in "days", and the picture needs 3'],
    ["too many cases", tag('number="n" limit="2"'), many, "the file has 501 cases, and the board draws at most 500"],
    ["a limit of 309 digits", tag(`number="days" limit="${"9".repeat(309)}"`), YAML, "limit= is not between -1,000,000,000 and 1,000,000,000, the numbers the picture draws"],
    ["a limit just too large", tag('number="days" limit="1000000001"'), YAML, "limit= is not between -1,000,000,000 and 1,000,000,000, the numbers the picture draws"],
    ["a case with too large a number", tag('number="n" limit="5"'), values([1, 5, "1e308"]), 'the number of case "L2" is not between -1,000,000,000 and 1,000,000,000, the numbers the picture draws'],
    ["a case with too low a number", tag('number="n" limit="5"'), values(["-1e308", "1e308", 5]), 'the number of case "L0" is not between -1,000,000,000 and 1,000,000,000, the numbers the picture draws'],
    ["a text field of the board's own", tag('number="note" limit="4"'), "- {id: a, note: 5}\n- {id: b, note: 7}\n- {id: c, note: 9}\n", 'number="note" is one of the board\'s own fields, and it is read as text; put the number in another field, such as "days"'],
  ])("%s", (_n, md, yaml, why) => {
    const html = reader(md, yaml);
    expect(html).not.toContain('class="cbl"');
    expect(text(html)).toContain(`No picture, only the rows: ${why}`);
    const found = checkPageText({ relPath: "plans/c.mdx" }, `# Loans\n\n${md}\n`, [], files(yaml)).filter((f) => f.check === "case-board-labels");
    expect(found.map((f) => [f.line, f.message])).toEqual([[3, `<CaseBoard view="limit">: ${why}; the reader shows the rows alone`]]);
  });
  test("a limit board with no labels= is judged too", () => {
    const md = '<CaseBoard src="loans.yaml" view="limit" number="weeks" limit="2" />';
    expect(checkPageText({ relPath: "plans/c.md" }, md, [], files()).map((f) => [f.check, f.message])).toEqual([["case-board-labels", '<CaseBoard view="limit">: no case has a number in "weeks"; the reader shows the rows alone']]);
  });
  test("the reason is text: mark-up in an attribute or an id is printed as letters", () => {
    const sign = "<img src=x onerror=y>";
    const shown = (md: string, yaml?: string) => {
      const p = liveOf(reader(md, yaml)).querySelector(".cb-warning")!;
      return [p.childElementCount, p.textContent];
    };
    expect(shown(tag(`number="${sign}" limit="2"`))).toEqual([0, `No picture, only the rows: no case has a number in "${sign}"`]);
    expect(shown(tag(`number="days" limit="${sign}"`))).toEqual([0, `No picture, only the rows: limit="${sign}" is not a number`]);
    expect(shown(tag('number="n" limit="2"'), `- {id: "${sign}", n: 2e9}\n`)[0]).toBe(0);
  });
  test.each<[string, string, string, string]>([
    ["no number=", 'limit="14"', YAML, "number= mangler: navnet på feltet som holder tallet"],
    ["no limit=", 'number="days"', YAML, "limit= mangler: hvor streken står først"],
    ["a limit in words", 'number="days" limit="two weeks"', YAML, 'limit="two weeks" er ikke et tall'],
    ["a limit too large", 'number="days" limit="1000000001"', YAML, "limit= er ikke mellom -1 000 000 000 og 1 000 000 000, tallene bildet tegner"],
    ["a case with too large a number", 'number="n" limit="5"', values([1, 5, 2e9]), "tallet til saken «L2» er ikke mellom -1 000 000 000 og 1 000 000 000, tallene bildet tegner"],
    ["a number no case has", 'number="weeks" limit="2"', YAML, "ingen sak har et tall i «weeks»"],
    ["one case", 'number="n" limit="2"', values([1]), "bare 1 sak har et tall i «n», og bildet trenger 3"],
    ["two cases", 'number="n" limit="2"', values([1, 2]), "bare 2 saker har et tall i «n», og bildet trenger 3"],
    ["too many cases", 'number="n" limit="2"', many, "filen har 501 saker, og tavla tegner høyst 500"],
  ])("the reason in Norwegian: %s", (_n, attrs, yaml, why) => {
    // The page writes the thousands with a plain space here.
    expect(text(reader(tag(attrs), yaml, "no"), ".cb-warning").replace(/\u00a0/g, " ")).toBe(`Ikke noe bilde, bare radene: ${why}`);
  });
  test("spaces around an attribute's value count for nothing, in the reader and in the lint", () => {
    const lint = (md: string) => checkPageText({ relPath: "c.md" }, md, [], files()).map((f) => f.message);
    const spaced = '<CaseBoard src=" loans.yaml " view="limit" number=" days " limit=" 14 " unit=" days " />';
    expect(side(reader(spaced), "under")).toStartWith("14 days or less: 2 cases");
    expect(lint(spaced)).toEqual([]);
    const own = '<CaseBoard src="loans.yaml" view="limit" number=" note " limit="4" />';
    expect(text(reader(own), ".cb-warning")).toContain('number="note" is one of the board\'s own fields');
    expect(lint(own)).toEqual([expect.stringContaining('number="note" is one of the board\'s own fields')]);
    const bare = '<CaseBoard src=" " view="limit" number="days" limit="14" />';
    expect(text(reader(bare), ".caseboard")).toBe("src= is missing: the file with the cases");
    expect(lint(bare)).toEqual(['<CaseBoard view="limit">: src= is missing: the file with the cases; the reader shows no rows']);
  });
  test("a board that is drawn has no finding, and a file the lint did not read is no reason", () => {
    const lint = (md: string, f?: ReturnType<typeof files>) => checkPageText({ relPath: "plans/c.mdx" }, md, [], f).filter((x) => x.check === "case-board-labels");
    expect(lint(LIMIT, files())).toEqual([]);
    expect(lint(LIMIT)).toEqual([]);
    expect(lint(tag('number="days"'))).toHaveLength(1);
  });
  /** Files that read, with no case in them, and what a board says in place of its rows. */
  const NO_CASES: [string, string, string][] = [
    ["an empty file", "", "0 cases"],
    ["a file with a comment alone", "# none this year\n", "0 cases"],
    ["an empty list", "[]\n", "0 cases"],
    ["a file of null", "~\n", "0 cases"],
    ["a list with no id", "- {days: 1}\n- Shelf 2\n", "0 cases, 2 entries without an id skipped"],
    ["a list with an empty id", "- {id: , days: 1}\n", "0 cases, 1 entry with an empty id skipped"],
  ];
  test.each(NO_CASES)("%s: the board says what it says with no view, in both languages, and the lint says the same", (_n, yaml, says) => {
    for (const language of ["en", "no"] as const) {
      const html = reader(LIMIT, yaml, language);
      expect(html).toBe(reader(LIMIT.replace(' view="limit"', ""), yaml, language));
      expect([...html.matchAll(/<p class="[^"]*">(.*?)<\/p>/g)].map((m) => text(m[1]!)).join(", ")).toBe(says);
    }
    const found = checkPageText({ relPath: "c.mdx" }, LIMIT, [], files(yaml)).filter((f) => f.check === "case-board-labels");
    expect(found.map((f) => f.message)).toEqual([`<CaseBoard view="limit">: ${says}: loans.yaml; the reader shows no rows`]);
  });
  /** Every way a board's file reads, does not read or is not named, beside attributes that are right or wrong. */
  const FILES: [string, string, PageFileResult | null][] = [
    ["a file that reads", 'src="loans.yaml"', { ok: true, text: YAML }],
    ["a file with two cases", 'src="loans.yaml"', { ok: true, text: "- {id: a, days: 1}\n- {id: b, days: 2}\n" }],
    ["no src=", "", null],
    ["an empty src=", 'src=" "', null],
    ["a wrong path", 'src="data/gone.yaml"', null],
    ["bad YAML", 'src="loans.yaml"', { ok: true, text: "- {id: a, days: 1\n- {id: [" }],
    ["a file that is no list", 'src="loans.yaml"', { ok: true, text: "id: a\n" }],
    ["two YAML documents", 'src="loans.yaml"', { ok: true, text: "- {id: a}\n---\n- {id: b}\n" }],
    ["a .csv", 'src="loans.csv"', { ok: true, text: "id,days\na,1\n" }],
    ["a path outside the wiki", 'src="../loans.yaml"', { ok: false, reason: "invalid" }],
    ["a file too large", 'src="loans.yaml"', { ok: false, reason: "too-large" }],
    ["one case", 'src="loans.yaml"', { ok: true, text: "- {id: a, days: 1}\n" }],
    ["three cases without the number", 'src="loans.yaml"', { ok: true, text: "- {id: a}\n- {id: b}\n- {id: c}\n" }],
    ...NO_CASES.map(([name, text]): [string, string, PageFileResult] => [name, 'src="loans.yaml"', { ok: true, text }]),
  ];
  const ATTRS = [
    'number="days" limit="14"', 'number="days" limit="14" unit="days"', 'limit="14"', 'number="days"', "", 'number="days" limit="x"',
    'number="note" limit="4"', 'number="note"', 'number="weeks" limit="4"', 'number="days" limit="1000000001"',
  ];
  test.each(FILES)("%s: the lint says what the reader shows, with every set of attributes, on .mdx and .md", (_n, src, file) => {
    const ref = /src="([^"]*)"/.exec(src)?.[1] ?? "";
    const loaded = new Map<string, PageFileResult>(file ? [[ref, file]] : []);
    const read = ATTRS.map((attrs) => {
      const md = `<CaseBoard ${src} view="limit" ${attrs} />`;
      const html = renderWikiHtml(md, () => undefined, { views: true, files: loaded });
      const drawn = html.includes('class="cbl"');
      const rows = html.includes('class="cb-row"');
      // A list of no cases says so in a line of its own, and the lint names the file beside it.
      const none = html.includes("0 cases");
      const lines = [...html.matchAll(/<p class="[^"]*"[^>]*>(.*?)<\/p>/g)].map((m) => text(m[1]!)).join(", ") + (none ? ": loans.yaml" : "");
      const why = drawn ? "" : rows ? text(html, ".cb-warning").replace("No picture, only the rows: ", "") : lines;
      // The Norwegian reader draws the picture, the rows or neither for the same files.
      const no = renderWikiHtml(md, () => undefined, { views: true, files: loaded, language: "no" });
      expect([no.includes('class="cbl"'), no.includes('class="cb-row"'), no.includes("Ikke noe bilde, bare radene")], attrs).toEqual([drawn, rows, rows && !drawn]);
      const want = drawn ? [] : [`<CaseBoard view="limit">: ${why}; the reader shows ${rows ? "the rows alone" : "no rows"}`];
      const lint = (relPath: string) => checkPageText({ relPath }, md, [], loaded).filter((f) => f.check === "case-board-labels").map((f) => f.message);
      return { attrs, reader: [want, want], lint: [lint("c.mdx"), lint("c.md")] };
    });
    expect(read.map((r) => [r.attrs, r.lint])).toEqual(read.map((r) => [r.attrs, r.reader]));
  });
  test("with no file read, as on a page the lint skips, it says only what holds with any file", () => {
    const said = (md: string, page: { relPath: string; culled?: boolean }, f?: ReturnType<typeof files>) => checkPageText(page, md, [], f).filter((x) => x.check === "case-board-labels").map((x) => x.message);
    const want = ['<CaseBoard view="limit">: limit= is missing: where the line stands at first; the reader draws no picture'];
    expect(said(tag('number="days"'), { relPath: "c.mdx" })).toEqual(want);
    expect(said(tag('number="days"'), { relPath: "c.mdx", culled: true }, new Map())).toEqual(want);
    expect(said(LIMIT, { relPath: "c.mdx", culled: true }, new Map())).toEqual([]);
  });
  test.each(["id", "status", "owner", "note", "kort", "refs"])("%s is one of the board's own fields, in Norwegian too, and the lint needs no file to say it", (field) => {
    const md = tag(`number="${field}" limit="4"`);
    expect(text(reader(md, YAML, "no"))).toContain(`Ikke noe bilde, bare radene: number="${field}" er et av tavlas egne felt, og det leses som tekst; legg tallet i et annet felt, for eksempel «days»`);
    expect(checkPageText({ relPath: "c.md" }, md, []).map((f) => f.message)).toEqual([expect.stringContaining(`number="${field}" is one of the board's own fields`)]);
  });
  test("a board with no src= has no rows: the reader and the lint say that src= is missing, and nothing else", () => {
    const bare = '<CaseBoard view="limit" number="days" />';
    const shown = (language: "en" | "no") => text(reader(bare, YAML, language), ".caseboard");
    expect([shown("en"), shown("no")]).toEqual(["src= is missing: the file with the cases", "src= mangler: filen med sakene"]);
    expect(checkPageText({ relPath: "c.md" }, `# Loans\n\n${bare}\n`, [], new Map()).map((f) => [f.line, f.message])).toEqual([
      [3, '<CaseBoard view="limit">: src= is missing: the file with the cases; the reader shows no rows'],
    ]);
    // Any other board, and any other surface, keeps the line it had.
    expect(text(reader('<CaseBoard number="days" />', YAML, "no"), ".caseboard")).toBe("CaseBoard without src");
    expect(formatWebHtml(bare, { views: true, files: files() })).toContain("CaseBoard without src");
  });
  test("a .md page's file is read for the lint too, since the reader draws it there", async () => {
    const dir = await testTempDir("case-limit-");
    await writeFile(path.join(dir, "loans.yaml"), "- {id: a, days: 1}\n");
    const page = { relPath: "c.md" };
    expect(checkPageText(page, LIMIT, [], await pageTextFiles(dir, page, LIMIT)).filter((f) => f.check === "case-board-labels")).toHaveLength(1);
  });
  test("no file is read for a page that is taken out of the reader, and the lint says only what holds without one", async () => {
    const dir = await testTempDir("case-limit-");
    await writeFile(path.join(dir, "loans.yaml"), "- {id: a, days: 1}\n");
    for (const relPath of ["c.md", "c.mdx"]) {
      const page = { relPath, culled: true };
      const loaded = await pageTextFiles(dir, page, LIMIT);
      expect([relPath, loaded.size, checkPageText(page, LIMIT, [], loaded)]).toEqual([relPath, 0, []]);
    }
  });
  test.each<[string, string, number]>([
    ["a > in an earlier attribute", '<CaseBoard src="loans.yaml" labels="ok:>5" view="limit" number="days" limit="14" />', 1],
    ["a > in the unit", '<CaseBoard src="loans.yaml" unit="> days" view="limit" number="days" limit="14" />', 1],
    ["spaces in the value, which the reader does not take", '<CaseBoard src="loans.yaml" view=" limit " number="days" limit="14" />', 0],
    ["inside another block", `<More label="Cases">\n\n${LIMIT}\n\n</More>`, 1],
    ["a second board", `<CaseBoard src="loans.yaml" />\n\n${LIMIT}`, 1],
    ["attributes on several lines, which the reader prints as text", LIMIT.replace(' view=', '\n  view='), 0],
    ["single quotes, which the reader prints as text", LIMIT.replace('"limit"', "'limit'"), 0],
    ["a fenced code block", `\`\`\`mdx\n${LIMIT}\n\`\`\``, 0],
    ["a code span", `Write \`${LIMIT}\` on a page.`, 0],
    ["frontmatter", `---\ntitle: Loans\nnote: |\n  ${LIMIT}\n---\n\nText.`, 0],
    ["frontmatter with a line of three backticks", `---\ntitle: Loans\nnote: |\n  \`\`\`\n---\n\n${LIMIT}\n\n\`\`\`\ncode\n\`\`\`\n`, 1],
    ["frontmatter with twelve open folds", `---\ntitle: Loans\nnote: |\n${'  <Fold title="x">\n'.repeat(12)}---\n\n${LIMIT}\n\n${"</Fold>\n".repeat(12)}`, 1],
  ])("on a .md page the lint finds the tags the reader finds: %s", async (_n, md, tags) => {
    const dir = await testTempDir("case-limit-");
    const yaml = "- {id: a, days: 1}\n";
    await writeFile(path.join(dir, "loans.yaml"), yaml);
    const page = { relPath: "c.md" };
    const loaded = await pageTextFiles(dir, page, md);
    expect(reader(md, yaml).split("No picture, only the rows").length - 1).toBe(tags);
    expect(checkPageText(page, md, [], loaded).filter((f) => f.message.includes("the reader shows the rows alone"))).toHaveLength(tags);
    expect(loaded.size).toBe(tags);
  });
  test("a board with no picture takes no ordinal from the next one", () => {
    const html = reader(`${tag('limit="1"')}\n\n${LIMIT}\n`);
    expect(html).toContain('aria-label="Cases by days: loans.yaml"');
  });
});

describe('number=, limit= and unit= without view="limit"', () => {
  const said = (attrs: string, relPath = "plans/c.mdx") => checkPageText({ relPath }, `# Loans\n\n<CaseBoard src="loans.yaml" ${attrs} />\n`, [], files())
    .filter((f) => ["case-board-labels", "component-attr", "component-value"].includes(f.check)).map((f) => [f.check, f.line, f.message]);
  const only = (names: string, verb = "are") => [["case-board-labels", 3, `<CaseBoard>: ${names} ${verb} read only with view="limit"; the reader leaves ${verb === "is" ? "it" : "them"} out`]];
  test.each<[string, string, ReturnType<typeof only>]>([
    ["no view", 'number="days" limit="4" unit="days"', only("number=, limit= and unit=")],
    ["two of them", 'number="days" limit="4"', only("number= and limit=")],
    ["one of them", 'unit="days"', only("unit=", "is")],
    ["the dots view", 'view="dots" number="days" limit="4"', only("number= and limit=")],
    ["the rows by name", 'view="rows" limit="4"', only("limit=", "is")],
    ["an empty view", 'view="" limit="4"', only("limit=", "is")],
    ["an attribute with nothing in it", 'number="" unit=""', only("number= and unit=")],
  ])("%s: one finding on the tag's line, on .mdx and .md", (_n, attrs, want) => {
    expect(said(attrs)).toEqual(want);
    expect(said(attrs, "plans/c.md")).toEqual(want);
  });
  test("a misspelled view is one fault: check 15 names it on .mdx, and check 13 the attributes on .md, where check 15 does not run", () => {
    const attrs = 'view="limt" number="days" limit="4"';
    expect(said(attrs)).toEqual([["component-value", 3, 'CaseBoard view="limt" renders as rows']]);
    expect(said(attrs, "plans/c.md")).toEqual(only("number= and limit="));
    const culled = checkPageText({ relPath: "plans/c.mdx", culled: true }, `<CaseBoard src="loans.yaml" ${attrs} />`, []);
    expect(culled.map((f) => f.check)).toEqual(["case-board-labels"]);
  });
  test("a board without them, and a drawn limit view, have no finding", () => {
    expect([...said(""), ...said('view="dots"'), ...said('view="limit" number="days" limit="14" unit="days"')]).toEqual([]);
  });
});

describe("off the reader a limit board is its rows", () => {
  const rows = LIMIT.replace(' view="limit" number="days" limit="14" unit="days"', "");
  const surfaces: [string, (s: string) => string][] = [
    ["web chat", (s) => formatWebHtml(s, { files: files() })],
    ["web with views and no renderer", (s) => formatWebHtml(s, { views: true, files: files() })],
    ["the reader without views", (s) => renderWikiHtml(s, () => undefined, { files: files() })],
    ["telegram", formatTelegramHtml],
    ["slack", formatSlackMrkdwn],
    ["email", formatEmailHtml],
  ];
  test.each(surfaces)("%s is byte for byte the rows", (_n, fmt) => {
    expect(rows).not.toContain("limit");
    expect(fmt(LIMIT)).toBe(fmt(rows));
  });
});
