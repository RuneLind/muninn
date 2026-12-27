import { describe, expect, test } from "bun:test";
import type { SlideLine } from "./slide-text.ts";
import { buildSlideIndex, indexSlide, searchSlides, type IndexedVideo, type SlideAnswer, type SlideQuestion, type VideoFacts } from "./slide-search.ts";

const line = (text: string, height = 40, top = 100): SlideLine => [text, 100, top, 600, height];

/** A video of one slide for each entry; the slides stand at 10, 20, 30 … seconds. */
const video = (id: string, ...slides: (string | SlideLine[])[]): IndexedVideo => ({
  source: "youtube",
  id,
  slides: slides.map((lines, i) => indexSlide((i + 1) * 10, typeof lines === "string" ? [line(lines)] : lines)),
});

function search(videos: IndexedVideo[], question: Partial<SlideQuestion> | string, facts: Record<string, Partial<VideoFacts>> = {}): SlideAnswer {
  const asked = typeof question === "string" ? { q: question } : question;
  return searchSlides(buildSlideIndex(videos), { q: "", kind: "", category: "", n: 48, ...asked }, (v) => ({ category: null, date: null, ...facts[v.id] }));
}

/** Slides on which a word stands so often that a rare look-alike is a misreading of it. */
const common = (text: string) => video("common", ...Array.from({ length: 12 }, () => text));

/** Whether a search finds a slide with this text, one line for each part between « // ». */
function finds(q: string, text: string, beside?: string): boolean {
  const lines = text.split(" // ").map((part, i) => line(part, 40, 100 + 100 * i));
  const videos = [video("v", lines), ...(beside ? [common(beside)] : [])];
  return search(videos, q).hits.some((hit) => hit.video.id === "v");
}
/** A question, a slide, and what else stands on many slides. */
const rows = (of: [q: string, text: string, beside?: string][]) => of.map(([q, text, beside = ""]): [string, string, string] => [q, text, beside]);
const ids = ({ hits }: SlideAnswer) => hits.map((hit) => hit.video.id);

describe("when two words are the same", () => {
  test.each(rows([
    ["LLM", "LLMs"],
    ["LLM", "llm-d"],
    ["LLM", "1LM agents", "LLM"],
    ["AI-first", "Al-first teams", "AI"],
    ["open-ai", "Open-Al models", "AI"],
    ["e-mail", "e-mails"],
    ["GPT4", "GPT-4o"],
    ["data center", "datacenters"],
    ["all", "allow"],
    ["iot", "IoT"],
    ["iot", "lOT devices", "IoT"],
    ["iot", "1OT devices", "IoT"],
    ["infer", "inference"],
    ["infer", "lnference cost", "inference"],
    ["infer", "1nference cost", "inference"],
    ["API", "APl keys", "API"],
    ["API", "AP| keys", "API"],
    ["skill", "one sk|ll", "skill"],
    ["ai", "AI"],
    ["ai", "𝗔𝗜 agents"],
    ["ai", "AI™"],
    ["ai", "a1 agents", "AI"],
    ["11", "11"],
    ["GPT5.5", "GPT-5.5"],
    ["GPT5.5", "GPT 5.5"],
    ["GPT5.5", "GPT5.5"],
    ["GPT-5.5", "GPT5.5"],
    ["GPT-5.5", "GPT 5.5"],
    ["gpt 5.5", "GPT-5.5"],
    ["gpt 5.5", "GPT5.5"],
    ["gpt 5.5", "GPT here // 5.5 there"],
    ["email", "e-mail"],
    ["email", "email"],
    ["email", "emails"],
    ["e-mail", "e-mail"],
    ["e-mail", "email"],
    ["e-mail", "emails"],
    ["realtime", "real-time"],
    ["realtime", "real time"],
    ["datacenter", "data centers"],
    ["kitestring", "Kite Strings"],
    ["notable", "notable"],
    ["notable", "not-able"],
    ["fine-tuning", "finetuning"],
    ["fine-tuning", "fine tuning"],
    ["fine tuning", "finetuning"],
    ["10 min", "10min"],
    ["10 min", "10 min"],
    ["10 min", "10-min"],
    ["10min", "10min"],
    ["10min", "10 min"],
    ["10min", "10-min"],
    ["100ms", "100 ms"],
    ["100ms", "100ms"],
    ["1.5 x", "1.5x"],
    ["1.5 x", "1.5 x"],
    ["500K", "500 K"],
    ["500K", "500K"],
    ["500K", "500 thousand"],
    ["500 K", "500K"],
    ["$5B", "$5 B"],
    ["$5B", "$5bn"],
    ["$5B", "$5 billion"],
    ["20$", "$20"],
    ["20$", "20 $"],
    ["$20", "20$ each"],
    ["20", "$20"],
    ["10%", "10%"],
    ["10%", "10–20%"],
    ["20%", "10–20%"],
    ["10%", "10 per cent"],
    ["$10B", "$10-20B"],
    ["$20B", "$10-20B"],
    ["2020", "2019,2020"],
    ["2019", "2019,2020"],
    ["2", "1,2,3"],
    ["orsted", "Ørsted"],
    ["ørsted", "Orsted"],
    ["strasse", "Straße"],
    ["straße", "STRASSE"],
    ["aere", "Ære"],
    ["oeuvre", "Œuvre"],
    ["lodz", "Łódź"],
    ["đuro", "Duro"],
    ["λογος", "ΛΌΓΟΣ"],
    ["creme brulee", "Crème brûlée"],
    ["dont", "We don't know"],
    ["dont", "We don’t know"],
    ["dont", "We don´t know"],
    ["dont", "We don`t know"],
    ["dont", "We don′t know"],
    ["don't", "We dont know"],
    ["h100", "H100"],
    ["h100", "H-100"],
    ["24/7", "Open 24/7"],
    ["cranes", "ships|cranes"],
    ["ships", "ships|cranes"],
    ["40%", "ships|40%"],
    ["ships", "|ships|"],
  ]))("«%s» finds «%s»", (q, text, beside) => expect(finds(q, text, beside)).toBe(true));

  test.each(rows([
    ["LLM", "limits", "LLM"],
    ["LLM", "limit"],
    ["LLM", "1LM agents", "1LM agents"],
    ["all", "alignment", "all"],
    ["all", "Alice"],
    ["iot", "a lot", "a lot"],
    ["iot", "lot", "IoT lot"],
    ["API", "apple", "API"],
    ["ai", "aim"],
    ["11", "Il"],
    ["11", "ll"],
    ["Il", "11"],
    ["it", "$1T", "it"],
    ["llm", "$11M", "LLM"],
    ["GPT5.5", "GPT // 5.5"],
    ["GPT5.5", "GPT, 5.5"],
    ["GPT5.5", "GPT-5"],
    ["GPT-5", "GPT-5.5"],
    ["GPT-5", "GPT-55"],
    ["GPT-5.5", "GPT is not 5.5"],
    ["notable", "not able"],
    ["breakout", "break out"],
    ["realtimeline", "real time line"],
    ["realtimeline", "real-time line"],
    ["24/70", "70 of 24 ships"],
    ["in form", "information"],
    ["ill", "a iii", "ill"],
    ["llm", "11m ships", "LLM"],
    ["20k", "20kW"],
    ["10 min", "100 min"],
    ["10min", "100 min"],
    ["100ms", "100"],
    ["500K", "500"],
    ["$5B", "€5B"],
    ["$5B", "5B"],
    ["20$", "20"],
    ["10%", "10"],
    ["247", "Open 24/7"],
    ["70", "700"],
    ["70", "7.0"],
    ["1000", "10,000"],
    ["1,000", "1.000"],
    ["h100", "h of 100"],
    ["h100", "h // 100"],
    ["ins", "in-stock"],
    ["codebase", "Claude Code baseline"],
    ["datacenter", "data centered"],
    ["kitestring", "kite stringsaw"],
    ["kitestrings", "kite string"],
    ["breakout", "break outs"],
    ["today", "the day-to-day work"],
    ["layoffs", "One layoff"],
    ["offs", "More layoffs"],
    ["harbour bridge", "The harbour crane"],
    ["???", "What???"],
  ]))("«%s» does not find «%s»", (q, text, beside) => expect(finds(q, text, beside)).toBe(false));

  test.each([
    ["$1 trillion", "$1T a year"],
    ["$1T", "$1 trillion a year"],
    ["$1tn", "$1T a year"],
    ["70 percent", "70% of ships"],
    ["70%", "70 percent of ships"],
    ["70 per cent", "70 % of ships"],
    ["1,000", "1000 ships"],
    ["1000", "1,000 ships"],
    ["70", "70% of ships"],
    ["70", "70 billion ships"],
    ["$70", "$70 billion"],
    ["¥500", "500 ¥"],
    ["trillion", "$1 trillion"],
    ["4 million", "4M kites"],
    ["4 million", "$4m raised"],
    ["4 million", "4 m$ raised"],
    ["4 million", "4 million kites"],
    ["4 million", "4mn kites"],
    ["5 million", "$4-5m raised"],
    ["4 million", "Straße 4M"],
    ["4M", "4 million kites"],
    ["4m", "4m ago"],
    ["4m", "4M kites"],
    ["1.4 trillion", "$1.4T"],
    ["1.8 million", "1.8m kites"],
    ["1.8m", "1.8M kites"],
    ["10-20", "10–20% off"],
    ["10-20", "$10-20 each"],
    ["10-20m", "10-20M kites"],
    ["2-3", "2-3x faster"],
    ["20/month", "$20/month"],
    ["4m/year", "4M/year"],
    ["10", "Top 10 - $5B lost"],
    ["$5B", "Top 10 - $5B lost"],
    ["$10B", "$10—20B"],
    ["13%", "13 - 18% of kites"],
    ["1.5 trillion", "1.5t of rope"],
    ["1.8m", "1.8 m high"],
    ["$4 million", "4m–5m$ raised"],
    ["4 million", "4m–5m$ raised"],
    ["5 million", "4m–5m$ raised"],
    ["4 million", "4m-$5m raised"],
    ["4 million", "4m-5M kites"],
    ["5 million", "4M-5m kites"],
    ["5 million", "4K-5M kites"],
    ["1.5 million", "1.5-2m kites"],
    ["2 million", "1.5-2m kites"],
    ["2 million", "1.5m-2m kites"],
    ["1.5m-2m", "1.5-2m kites"],
    ["1.5-2m", "1.5m-2M kites"],
    ["1.5 million", "1.5-2.5m kites"],
    ["$10", "10-20$ each"],
    ["4 million", "1-2m of rope, 4-5M kites"],
    ["2 million", "1.5-2m kites, 4-5m of rope"],
    ["2", "1.5-2 is out"],
    ["15m", "$15m raised"],
    ["4 million", "4 M kites"],
    ["4 million", "𝟰𝗠 kites"],
    ["10/4M/kites", "10/4M/kites"],
    ["99", "$99 a month"],
    ["99k", "$99k"],
    ["99k", "$99 k"],
    ["99m", "$99m"],
    ["99USD", "$99 USD"],
    ["99usd", "$99/USD"],
    ["99USD", "99$ USD"],
    ["99USD", "99 USD"],
    ["99USD", "$99 USD/month"],
    ["99USD/month", "$99 USD/month"],
    ["99nok", "$99-NOK"],
    ["99eur", "€99 EUR"],
    ["99gbp", "£99 GBP"],
    ["99sek", "$99 SEK"],
    ["99dkk", "$99 DKK"],
    ["99-min", "$99/min"],
    ["10-4M", "10-$4M"],
    ["4 trillion", "4T kites"],
    ["1.5 million", "1.5–2m kites"],
    ["4M", "4M/s"],
    ["4M B", "4mb of kites"],
  ])("amounts: «%s» finds «%s»", (q, text) => expect(finds(q, text)).toBe(true));

  test.each([
    ["4 million", "4m ago"],
    ["4 million", "4 m of rope"],
    ["4 million", "Worked for 4m 11s"],
    ["4M", "4m ago"],
    ["1.8 million", "1.8 m of rope"],
    ["1.4 trillion", "1.4 t/s"],
    ["20/month", "$200/month"],
    ["€20/month", "$20/month"],
    ["kites €20/month", "kites $20/month"],
    ["harbour-5", "harbour $5"],
    ["20/month", "20% month by month"],
    ["20/month", "20% / month"],
    ["$10B", "Top 10 - $5B lost"],
    ["$10B", "Top 10 — $5B lost"],
    ["$2025M", "Jan 2025 - $20M"],
    ["$13%", "$13 - 18% of kites"],
    ["4 million", "4m–5m of rope"],
    ["4 million", "4-5 m of rope"],
    ["5 million", "4-5 m of rope"],
    ["4 million", "3D-4m"],
    ["5 million", "4K-5m"],
    ["5 million", "1.5x-5m"],
    ["5 million", "1.5ms-5m"],
    ["2 million", "1.5 - 2m of rope"],
    ["2 million", "1-2m of rope, 4-5M kites"],
    ["4 million", "1.5-2m kites, 4-5m of rope"],
    ["5M", "4-5m of rope"],
    ["6 million", "5MB-6m"],
    ["kite4", "kite-$4"],
    ["15m", "$15/m"],
    ["10min", "$10/min"],
    ["10min", "$10 min"],
    ["3d", "$3 d"],
    ["4x", "4 € x"],
    ["1a", "$1 billion-a kite"],
    ["99k", "$99/k"],
    ["99k", "99$ k"],
    ["99m", "$99/m"],
    ["99%", "$99/%"],
    ["99min", "$99 min"],
    ["99h", "$99/h"],
    ["99d", "99$ d"],
    ["99x", "$99 x"],
    ["99pro", "$99 pro"],
    ["99USD", "$99k USD"],
    ["99USD", "$990 USD"],
    ["99USD", "$99 or USD"],
    ["99USD", "$99"],
    ["$99USD", "€99 USD"],
    ["10-20M", "10-20m"],
    ["4M/8M", "4m/8m"],
  ])("amounts: «%s» does not find «%s»", (q, text) => expect(finds(q, text)).toBe(false));

  test.each(rows([
    ["Kite4M", "Kite 4M"],
    ["kite4m", "Kite 4M"],
    ["kite-4m", "Kite 4M"],
    ["kite 4M", "Kite4M"],
    ["kite-4M", "Kite4M"],
    ["kite 4m", "Kite4M"],
    ["Kite4M", "Kite4M"],
    ["kite 4 million", "Kite4M"],
    ["kite1T", "Kite 1T"],
    ["kite/4m", "kite/4M"],
    ["kite-4m-tiles", "Kite 4M tiles"],
    ["kite4m", "K1te 4M", "Kite"],
  ]))("a name with a number: «%s» finds «%s»", (q, text, beside) => expect(finds(q, text, beside)).toBe(true));

  test.each([
    ["kite4m", "Kite 40M"],
    ["kite4m", "Kite 4"],
    ["kite-4", "Kite $4"],
    ["kite4m", "Kite 4M2"],
    ["10-4M", "10 4m"],
  ])("a name with a number: «%s» does not find «%s»", (q, text) => expect(finds(q, text)).toBe(false));

  /** What a name finds and what not, with # for K, M and T. */
  const NAMES: [q: string, found: string[], not: string[]][] = [
    ["Kite4#", ["Kite 4#", "Kite4#", "Kite-4#", "Kite/4#"], ["Kite 40#", "Kite 4", "Kite 4#2", "4# Kite"]],
    ["Kite-4#", ["Kite 4#", "Kite4#", "Kite/4#", "Kite / 4#"], ["Kite, 4#", "Kite 40#"]],
    ["4#Kite", ["4#-Kite", "4#Kite"], ["40#-Kite", "$4#-Kite"]],
    ["4#-Kite", ["4#-Kite", "4#Kite", "4# Kite", "$4#-Kite"], ["40#-Kite", "4-Kite"]],
    ["3D-Kite-4#", ["3D-Kite4#", "3D Kite4#", "3D-Kite 4#", "3DKite4#"], ["3D-Kite", "2D-Kite-4#"]],
    ["7-day-4#", ["7-day4#", "7 day 4#", "7-day-4#"], ["7-day-40#", "17-day-4#"]],
    ["Kite-4#-2#", ["Kite4#2#", "Kite 4#-2#", "Kite-4#/2#"], ["Kite-4#", "Kite-2#-4#"]],
    ["Αετός-4#", ["Αετός4#", "ΑΕΤΌΣ 4#"], ["Αετός 40#"]],
    ["4#-C++", ["4# C++"], ["4# C"]],
  ];
  const namesWith = (unit: string) =>
    NAMES.flatMap(([q, found, not]) =>
      [...found.map((text) => [text, true] as const), ...not.map((text) => [text, false] as const)].map(
        ([text, wanted]): [string, string, boolean] => [q.replaceAll("#", unit), text.replaceAll("#", unit), wanted],
      ),
    );
  test.each([...namesWith("K"), ...namesWith("M"), ...namesWith("T"), ...namesWith("m")])("a name with a number: «%s» and «%s»: %p", (q, text, wanted) => {
    expect([q, q.toLowerCase(), q.toUpperCase()].map((asked) => finds(asked, text))).toEqual([wanted, wanted, wanted]);
  });

  test("a name with M or T is found where the same name with K is, however both are joined and written", () => {
    const PARTS: Record<string, string[]> = { W: ["Kite", "Tile"], U: ["4#", "2#"], D: ["3D"], N: ["7"] };
    const SHAPES = ["WU", "UW", "NWU", "DWU", "UWU", "WUW", "WNU", "WWU", "UWW", "WUN", "NUW", "WUU", "WDU"];
    /** Each shape, joined in each way. */
    const written = (joiners: string[]) =>
      SHAPES.flatMap((shape) => {
        const used: Record<string, number> = {};
        const parts = [...shape].map((kind) => PARTS[kind]![(used[kind] = (used[kind] ?? -1) + 1)]!);
        return parts.slice(1).reduce((all, part) => all.flatMap((text) => joiners.map((joiner) => text + joiner + part)), [parts[0]!]);
      });
    const slides = written(["", "-", "/", "&", "–", " ", " / "]);
    const questions = written(["", "-", "/", "&", "–"]).flatMap((q) => [q, q.toLowerCase(), q.toUpperCase()]);
    const answers = (typed: string, shown: string) => {
      const index = buildSlideIndex(slides.map((text, i) => video(String(i), text.replaceAll("#", shown))));
      return questions.map((q) => {
        const { hits } = searchSlides(index, { q: q.replaceAll("#", typed), kind: "", category: "", n: slides.length }, () => undefined);
        return `${q}: ${hits.map(({ video }) => slides[Number(video.id)]).sort().join(", ")}`;
      });
    };
    const withK = answers("K", "K");
    for (const [typed, shown] of [["M", "M"], ["M", "m"], ["T", "T"], ["T", "t"]] as const) expect(answers(typed, shown).filter((answer, i) => answer !== withK[i])).toEqual([]);
  }, 30_000);

  test("a small m is as good as a capital for one who types it small", () => {
    expect(ids(search([video("a-small", [line("4m ago", 39)]), video("b-large", "4M kites")], "4m"))).toEqual(["b-large", "a-small"]);
  });

  test.each([
    ["20/month", "$20/month", "20/month", "small"],
    ["kite-4", "kite-$4", "kite-4", "small"],
    // A space is worth as much as a hyphen, but where a sign was typed.
    ["node-js", "node js", "node-js", "large"],
    ["99USD", "$99 USD", "$99/USD", "large"],
  ])("«%s»: of a larger «%s» and a smaller «%s» the %s one comes first", (q, large, small, first) => {
    expect(ids(search([video("large", [line(large, 42)]), video("small", [line(small, 40)])], q))[0]).toBe(first);
  });

  test.each([
    ["AI/ML", "AI/ML"],
    ["AI/ML", "AI / ML"],
    ["AI/ML", "AI & ML"],
    ["AI/ML", "AI/ ML"],
    ["AI/ML", "AI /ML"],
    ["AI-ML", "AI / ML"],
    ["AI/ML", "AI ML"],
    ["AI/ML", "AIML"],
    ["R&D", "R & D"],
    ["R&D budget", "Budget for R & D"],
    ["claude.md", "CLAUDE. md"],
    ["claude.md", "CLAUDE.md"],
    ["claude.md", "Let's read CLAUDE. md"],
    ["claude.md", "𝗖𝗟𝗔𝗨𝗗𝗘. 𝗺𝗱"],
    ["$200/month", "$200 / month"],
    ["200/month", "$200 / month"],
    ["24/7", "24 / 7"],
    ["kites.example/har", "https://kites.example/harbour"],
    ["AT&T", "AT&T"],
    ["AT&&T", "AT&T"],
    ["AT&", "AT&T"],
    ["node.js", "Node.js"],
    ["node.js", "nodejs"],
    ["node.js", "node js"],
    ["c++", "C++"],
    ["C++,", "Written in C++, then"],
    ["c#", "C#/.NET"],
    ["c++ harbour", "Harbour in C++."],
    ["C++20", "C++20"],
    ["C++20", "C++ 20"],
    ["c++", "C++20"],
    ["c#12", "C#12"],
    ["c#12", "C# 12"],
    ["c# 12", "C#12"],
    ["c#", "C#12"],
    ["c#", "C# 12"],
    ["12", "C#12"],
    ["c#7.3", "C# 7.3"],
    ["c# 7.3", "C#7.3"],
    ["f#", "F#7"],
    ["p#np", "P#NP"],
    ["np", "P#NP"],
    ["issue 12", "Issue #12"],
    ["issue#12", "Issue#12"],
    ["a#1", "A#1"],
    ["no.#3", "No.#3"],
    ["GPT4", "GPT 4o"],
    ["notepad++", "Notepad++"],
    ["c", "plan C"],
    ["pier q", "Pier Q#RS"],
    ["c", "C+ or better"],
    ["c", "C+# or better"],
    ["c#", "C#12a"],
  ])("signs: «%s» finds «%s»", (q, text) => expect(finds(q, text)).toBe(true));

  test.each([
    ["AT&T", "attention"],
    ["AT&T", "att"],
    ["AT&T att", "AT&T"],
    ["AI/ML", "aimless"],
    ["node.js", "nodejsx"],
    ["open.mind", "OpenMlnd"],
    ["M&A in", "main"],
    ["be A/T", "beat"],
    ["AI/ML", "AI, ML"],
    ["AI/ML", "AI // ML"],
    ["ai/ml", "ai, ml"],
    ["ai/ml", "ai: ml"],
    ["AI/ML", "AI + ML"],
    ["AI/ML", "AI | ML"],
    ["AI-PR", "AI-PRs"],
    ["claude.md", "ask Claude. Many do"],
    ["claude.md", "Ask Claude. MD lists follow"],
    ["claude.9", "Ask Claude. 9 kites follow"],
    ["claude.船", "Ask Claude. 船"],
    ["in-house", "log in - house rules"],
    ["GPT5", "GPT / 5 kites"],
    ["10kites", "10 / kites"],
    ["c++", "plan C"],
    ["c++", "C+"],
    ["c#", "C"],
    ["c", "C++"],
    ["c", "C#12"],
    ["c 12", "C#12"],
    ["c#12", "C 12"],
    ["c#1", "C#12"],
    ["p#", "P#NP"],
    ["a 1", "A#1"],
  ])("signs: «%s» does not find «%s»", (q, text) => expect(finds(q, text)).toBe(false));

  test("what is typed with a sign comes first where it stands with one, then with a space", () => {
    const videos = [video("a-space", [line("node js", 60)]), video("b-apart", [line("node. js", 41)]), video("c-sign", "node.js")];
    expect(ids(search(videos, "node.js"))).toEqual(["b-apart", "c-sign", "a-space"]);
  });

  test("a misreading is read as the word that stands on four times as many slides, not on fewer", () => {
    const slides = (count: number) => [video("v", "lOT"), video("w", ...Array.from({ length: count }, () => "IoT"))];
    expect(ids(search(slides(4), "iot"))).toEqual(["w", "v"]);
    expect(ids(search(slides(3), "iot"))).toEqual(["w"]);
    // It is still what it says.
    expect(ids(search(slides(4), "lot"))).toEqual(["v"]);
  });

  test("a word that stands nowhere is answered by a look-alike on one or two slides, not on more", () => {
    expect(finds("openmind", "OpenMlnd")).toBe(true);
    expect(search([video("v", "OpenMlnd", "OpenMlnd")], "openmind").slides).toBe(2);
    expect(search([video("v", "OpenMlnd", "OpenMlnd", "OpenMlnd")], "openmind").slides).toBe(0);
    expect(search([video("v", "OpenMlnd"), video("w", "OpenMinds")], "openmind").hits.map((h) => h.video.id)).toEqual(["w"]);
  });
});

describe("one letter or digit", () => {
  test.each([
    ["vitamin D", "Take vitamin D daily", true],
    ["vitamin D", "Vitamin C, plan D", false],
    ["vitamin D", "Take vitamin // D daily", false],
    ["phase 3", "Phase 3 begins", true],
    ["phase 3", "Phase 2, 3 ships", false],
    ["D vitamin", "vitamin D", false],
    ["d vitamin", "Plan D // vitamin", false],
    ["real-time D", "Real-time D print", true],
    ["a crane", "a crane", true],
    ["a crane", "a red crane", false],
    ["d", "Plan D", true],
    ["d", "Dry dock", false],
  ])("«%s» on «%s»: %p", (q, text, found) => expect(finds(q, text)).toBe(found));

  test("it is marked only where it counts", () => {
    const [hit] = search([video("v", [line("Plan D", 40, 10), line("Vitamin D", 40, 200), line("Vitamin", 40, 400)])], "vitamin d").hits;
    expect(hit!.marks.map(([, top]) => top)).toEqual([200]);
  });
});

describe("all words", () => {
  test("a word that is typed twice counts once", () => {
    const videos = [video("v", "crane"), video("w", [line("crane"), line("ship")])];
    expect(search(videos, "crane crane crane")).toEqual(search(videos, "crane"));
  });

  test("the first twelve different words count", () => {
    const words = "alpha bravo carol delta early foxes green hotel india juice kites lemon";
    expect(finds(`${words} alpha nowhere`, words)).toBe(true);
    expect(finds("alpha alpha bravo carol delta early foxes green hotel india juice kites nowhere", words)).toBe(false);
  });

  test("a question is cut at 200 characters, between two words, and only one space between two words counts", () => {
    const long = "crane ".repeat(32);
    expect(finds(`${long}harbours`, "crane and harbours")).toBe(true);
    expect(long.length + "harbourside".length).toBeGreaterThan(200);
    expect(finds(`${long}harbourside`, "crane")).toBe(true);
    expect(finds(`${"crane    ".repeat(32)}nowhere`, "crane")).toBe(false);
    expect(finds(`crane${" ".repeat(250)}winch`, "crane")).toBe(false);
    expect(finds(`crane${"\n".repeat(250)}winch`, "crane and winch")).toBe(true);
    const word = "c".repeat(150);
    expect(finds(`${word} ${"w".repeat(50)}`, word)).toBe(true);
    expect(finds(`${word} ${"w".repeat(50)} ship`, word)).toBe(true);
    expect(finds(`${word} ${"w".repeat(49)} ship`, word)).toBe(false);
    expect(finds(`${word} ${"w".repeat(49)} ship`, `${word} ${"w".repeat(49)}`)).toBe(true);
    expect(finds(`${word}${word} ship`, "c".repeat(200))).toBe(true);
    expect(finds(`${" ".repeat(250)}crane`, "crane")).toBe(true);
    expect(finds(`${" ".repeat(250)}winch`, "crane")).toBe(false);
  });

  test("the answer says when only the beginning of the question was used", () => {
    const cut = (q: string) => search([video("v", "crane")], q).cut;
    const twelve = "alpha bravo carol delta early foxes green hotel india juice kites lemon";
    for (const q of ["", "crane", `${twelve} alpha`, "x".repeat(200), `${" ".repeat(250)}crane`, `crane${" ".repeat(250)}ship`]) expect(cut(q), q).toBe(false);
    for (const q of [`${twelve} mango`, "x".repeat(201), "\u8239".repeat(600), "?".repeat(201)]) expect(cut(q), q).toBe(true);
  });
});

describe("the order", () => {
  test("words in a row, then on one line, then spread", () => {
    const videos = [
      video("a-spread", [line("red"), line("crane")]),
      video("b-line", "crane in red"),
      video("c-row", "a red crane"),
    ];
    expect(ids(search(videos, "red crane"))).toEqual(["c-row", "b-line", "a-spread"]);
  });

  test("the same word twice in the question stands twice in the row", () => {
    const videos = [video("a-line", "crane by crane"), video("b-row", "red crane by red")];
    expect(ids(search(videos, "red crane by red"))).toEqual(["b-row"]);
    expect(search([video("a-line", "by red crane"), video("b-row", "red by red crane")], "red by red").hits.map((h) => h.video.id)).toEqual(["b-row", "a-line"]);
  });

  test("an amount with a written unit is one place in a row, and one word that is two is too", () => {
    expect(ids(search([video("line", "ships for $1 trillion", "x"), video("row", "$1 trillion ships", "x")], "$1T ships"))).toEqual(["row", "line"]);
    expect(ids(search([video("line", "tuning is fine models", "x"), video("row", "finetuning models", "x")], "fine tuning models"))).toEqual(["row", "line"]);
  });

  test("a whole word before a beginning, however rare that is", () => {
    const often = Array.from({ length: 30 }, (_, i) => video(`crane${i}`, "crane"));
    expect(ids(search([video("begin", "cranesbill"), ...often], "crane")).at(-1)).toBe("begin");
  });

  test("two words that make the one typed come before the same with an s", () => {
    expect(ids(search([video("a-more", [line("data centers", 42)]), video("b-same", "data center")], "datacenter"))).toEqual(["b-same", "a-more"]);
  });

  test("large text before small, a recorded screen a little later", () => {
    expect(ids(search([video("small", [line("crane", 20)]), video("large", [line("crane", 60)])], "crane"))).toEqual(["large", "small"]);
    expect(ids(search([video("a-both", [line("crane", 20), line("crane", 50), line("crane", 30)]), video("b-middle", [line("crane", 40)])], "crane"))).toEqual(["a-both", "b-middle"]);
    const screen = Array.from({ length: 40 }, (_, i) => line(i ? `row ${i}` : "crane", i ? 10 : 40));
    expect(ids(search([video("screen", screen), video("slide", "crane")], "crane"))).toEqual(["slide", "screen"]);
  });

  test("a rare word is worth more than a common one", () => {
    const often = ["a", "b", "c", "d"].map((id) => video(id, "crane"));
    const videos = [...often, video("big-common", [line("crane", 60), line("winch", 30)]), video("big-rare", [line("crane", 30), line("winch", 60)])];
    expect(ids(search(videos, "crane winch"))).toEqual(["big-rare", "big-common"]);
  });

  /** `row` stands on many slides and `harbour` on few; the first slide of `v` has `harbour` large, the second the row. */
  const rareAndCommon = (row: string, often = 100, harbours = 10) => [
    video("v", [line("harbour", 80), line(row, 20, 300)], [line("harbour", 20), line(row, 80, 300)]),
    ...Array.from({ length: often }, (_, i) => video(`row${i}`, row)),
    ...Array.from({ length: harbours }, (_, i) => video(`harbour${i}`, "harbour")),
  ];

  test.each([
    ["on/off harbour", "on off"],
    ["harbour on/off", "on off"],
    ["on-off harbour", "on off"],
    ["kitestring harbour", "kite strings"],
    ["kite-str harbour", "kite-strings"],
    ["20/month harbour", "$20/month"],
  ])("a row that fits only in part is as common as the slides it stands on: «%s»", (q, row) => {
    expect(search(rareAndCommon(row), q).hits[0]).toMatchObject({ video: { id: "v" }, second: 10 });
  });

  test("each slide of such a row counts", () => {
    expect(search(rareAndCommon("on off", 50, 100), "on/off harbour").hits[0]).toMatchObject({ video: { id: "v" }, second: 10 });
  });

  test("a row twice on one slide does not make it more common", () => {
    expect(search(rareAndCommon("on off, on off, on off, on off, on off, on off", 1), "on/off harbour").hits[0]).toMatchObject({ video: { id: "v" }, second: 20 });
  });

  test("a rare row that is whole comes before larger ones that only begin so", () => {
    const often = Array.from({ length: 50 }, (_, i) => video(`begins${i}`, "self-steering"));
    const videos = [video("begins", [line("self-steering", 80)]), ...often, video("whole", [line("self-steer", 20)])];
    expect(ids(search(videos, "self-steer"))[0]).toBe("whole");
  });

  test("a misread word comes after the word itself, although it is rare, and only a little", () => {
    const often = Array.from({ length: 12 }, (_, i) => video(`exact${i}`, "OpenMind"));
    expect(ids(search([video("alike", "OpenMlnd"), ...often], "openmind")).at(-1)).toBe("alike");
    expect(ids(search([video("alike", [line("OpenMlnd", 60)]), ...often], "openmind"))[0]).toBe("alike");
    // Also when only the beginning was asked for.
    expect(ids(search([video("alike", "OpenMlnd"), ...often], "openmi")).at(-1)).toBe("alike");
  });

  test("a turned line is not large text", () => {
    const upright: SlideLine = ["harbour crane", 10, 100, 30, 800];
    expect(ids(search([video("a-turned", [upright]), video("b-large", [line("The harbour crane", 60)])], "crane"))).toEqual(["b-large", "a-turned"]);
  });

  test("a box counts for two and a half times the width of a letter at most", () => {
    // It is three letters high, which is 53; 44 of them count.
    const tall: SlideLine = ["aaaa crane", 100, 200, 90, 53];
    const order = (height: number) => ids(search([video("tall", [tall]), video("other", [line("crane", height)])], "crane"));
    expect(order(43)).toEqual(["tall", "other"]);
    expect(order(46)).toEqual(["other", "tall"]);
  });

  test("equals: the newest video, and in it the first slide; without dates by their key", () => {
    const videos = [video("b-new", "crane", "crane"), video("a-old", "crane")];
    const dated = search(videos, "crane", { "a-old": { date: "2026-01-01" }, "b-new": { date: "2026-02-01" } });
    expect(dated.hits.map((h) => [h.video.id, h.second])).toEqual([["b-new", 10], ["a-old", 10]]);
    expect(ids(search(videos, "crane"))).toEqual(["a-old", "b-new"]);
  });

  test("the order of the videos changes nothing in the answer", () => {
    const videos = [video("a", "crane"), video("b", "crane", "a crane"), video("c", "crane")];
    const facts = { a: { category: "ships" }, b: { category: "ai" }, c: { category: "ai" } };
    const [one, other] = [videos, videos.toReversed()].map((some) => JSON.stringify({ ...search(some, "crane", facts), hits: ids(search(some, "crane", facts)) }));
    expect(one).toBe(other!);
  });
});

describe("the answer", () => {
  test("one card for a video: its best slide, and how many more match", () => {
    const answer = search([video("v", "crane", [line("crane", 80)], "ship", "crane"), video("w", "a crane")], "crane");
    expect(answer).toMatchObject({ slides: 4, videos: 2 });
    expect(answer.hits.map((h) => [h.video.id, h.second, h.more])).toEqual([["v", 20, 2], ["w", 10, 0]]);
  });

  test("at most n cards, also none, and all are counted", () => {
    const videos = ["a", "b", "c"].map((id) => video(id, "crane"));
    for (const n of [2, 0]) {
      const answer = search(videos, { q: "crane", n });
      expect(answer.hits).toHaveLength(n);
      expect(answer.videos).toBe(3);
    }
  });

  test("the line that answers has most of the words, then a row of them, then the largest text", () => {
    const said = (q: string, ...lines: SlideLine[]) => search([video("v", lines)], q).hits[0]!.line;
    expect(said("harbour crane", line("crane", 90), line("a crane in the harbour"))).toBe("a crane in the harbour");
    expect(said("harbour crane", line("a crane in the harbour", 90), line("a harbour crane"))).toBe("a harbour crane");
    expect(said("crane", line("crane one"), line("crane two", 60), line("crane three"))).toBe("crane two");
  });

  test("a long line is cut around the word, also one without spaces", () => {
    const said = (q: string, text: string) => search([video("v", text)], q).hits[0]!.line;
    const middle = said("crane", `${"word ".repeat(30)}and then the crane ${"tail ".repeat(20)}`);
    expect(middle).toMatch(/^…word .*crane.*tail…$/);
    expect(middle.length).toBeLessThanOrEqual(86);
    expect(said("crane", `crane ${"tail ".repeat(30)}`)).toMatch(/^crane .*tail…$/);
    for (const text of [`${"x/".repeat(60)}crane${"/x".repeat(60)}`, `a ${"x/".repeat(60)}crane end`, `${"x/".repeat(38)}cranes${"/x".repeat(60)}`]) {
      const cut = said("crane", text);
      expect(cut).toContain("crane");
      expect(cut.length).toBeLessThanOrEqual(86);
    }
    // These letters are two characters long each, and none is cut in half.
    expect(said("xaa", `x${"𝗮".repeat(100)}`).isWellFormed()).toBe(true);
  });

  test("kinds are counted in the chosen category, categories in the chosen kind", () => {
    const code = [line("const crane = 1;"), line("import crane;"), line("return crane;"), line("npm install crane")];
    const videos = [video("a", "crane", code), video("b", "crane"), video("c", "crane")];
    const facts = { a: { category: "ai" }, b: { category: "constructor" } };
    expect(search(videos, "crane", facts)).toMatchObject({ slides: 4, kinds: { little: 3, code: 1 } });
    expect(search(videos, "crane", facts).categories).toEqual({ ai: 2, constructor: 1 });
    const ofAi = search(videos, { q: "crane", category: "ai" }, facts);
    expect(ofAi).toMatchObject({ slides: 2, videos: 1, kinds: { little: 1, code: 1 }, categories: { ai: 2, constructor: 1 } });
    const ofCode = search(videos, { q: "crane", kind: "code" }, facts);
    expect(ofCode).toMatchObject({ slides: 1, videos: 1, kinds: { little: 3, code: 1 }, categories: { ai: 1 } });
    expect(ofCode.hits[0]!.second).toBe(20);
  });

  test("without words: the newest videos, the best slide of each", () => {
    const figures = [line("Ships 2021"), line("40% more"), line("55% more"), line("70% more"), line("85% more")];
    const code = Array.from({ length: 8 }, (_, i) => line(`const crane${i} = lift(${i});`, 12));
    const videos = [video("old", "crane"), video("new", "crane", figures, code), video("undated", code), video("silent", [])];
    const answer = search(videos, "  ", { old: { date: "2026-01-01" }, new: { date: "2026-02-01" } });
    expect(answer.hits.map((h) => [h.video.id, h.second, h.line, h.marks])).toEqual([["new", 20, "", []], ["old", 10, "", []], ["undated", 10, "", []]]);
  });
});

describe("where the words stand on the picture", () => {
  const marks = (text: string, q: string) => search([video("v", [[text, 100, 200, 600, 40]])], q).hits[0]!.marks;

  test("a word's box is its share of the line, by the width of its letters", () => {
    expect(marks("aaaa crane", "crane")).toEqual([[400, 200, 300, 40]]);
    expect(marks("MM na", "na")).toEqual([[482, 200, 218, 40]]);
  });
  test("accents and apostrophes before a word do not move its box", () => {
    expect(marks("Café élan vital", "elan")).toEqual([[315, 200, 179, 40]]);
    expect(marks("aaa'a crane", "crane")).toEqual(marks("aaa.a crane", "crane"));
  });
  test("neighbours share one box, words apart have one each, and a word in parts has one", () => {
    expect(marks("red crane here", "red crane")).toHaveLength(1);
    expect(marks("red crane here", "crane red")).toHaveLength(1);
    expect(marks("red big crane", "red crane")).toHaveLength(2);
    expect(marks("aa real time aa", "realtime")).toEqual(marks("aa real time aa", "real time"));
  });
  test("a sign with a space beside it, and one that belongs to the word, are in the box", () => {
    expect(marks("aa AI / ML aa", "ai/ml")).toEqual(marks("aa AI / ML aa", "ai ml"));
    expect(marks("aa AI / ML aa", "ai/ml")).toHaveLength(1);
    const [[left, , width]] = marks("mm C++", "c++") as [[number, number, number, number]];
    expect(left + width).toBe(700);
  });
  test("only the row is marked when the words stand in one", () => {
    const videos = [video("v", [line("in the harbour, in the loop", 40, 10), line("The human in the loop is in the", 40, 200)])];
    const hit = search(videos, "human in the loop").hits[0]!;
    expect(hit.marks.map(([, top]) => top)).toEqual([200]);
    expect(hit.line).toBe("The human in the loop is in the");
  });
  test("an upright line is marked whole, once", () => {
    const upright: SlideLine = ["harbour crane, crane", 10, 100, 30, 800];
    expect(search([video("v", [upright])], "crane").hits[0]!.marks).toEqual([[10, 100, 30, 800]]);
  });
  test("a line is upright when its box is more than six letters high", () => {
    const marked = (height: number) => search([video("v", [["aaaa crane", 100, 200, 90, height]])], "crane").hits[0]!.marks;
    expect(marked(104)).toEqual([[145, 200, 45, 104]]);
    expect(marked(109)).toEqual([[100, 200, 90, 109]]);
  });
  test("a written unit asked for alone is marked alone", () => {
    const [[left, , width]] = marks("$1 trillion", "trillion") as [[number, number, number, number]];
    expect(left).toBeGreaterThan(200);
    expect(left + width).toBe(700);
  });
  test("no more than 24", () => {
    expect(search([video("v", Array.from({ length: 40 }, (_, i) => line("crane", 10, i * 20)))], "crane").hits[0]!.marks).toHaveLength(24);
  });
});
