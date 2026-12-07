import { test, expect, describe } from "bun:test";
import { laneFromAttrs, parseBlocks, type Block, type ChecklistRow } from "./markdown-ast.ts";
import { commandCode, decisionWhenLabel, parseDecisionWhen, parseLogItem, parseRunEntry, parseTimelineItem, runStepLine } from "./genre-lists.ts";
import { componentBlockCss } from "./component-styles.ts";
import { chatStyles } from "../chat/views/components/chat-styles.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

const block = (md: string) => parseBlocks(md)[0] as Extract<Block, { type: "component" }>;

describe("Timeline date grammar", () => {
  // [item, date, text]; a null date is undated and keeps the whole item.
  const rows: [string, string | null, string][] = [
    ["**2026-09-30** — Fag svarte", "2026-09-30", "Fag svarte"],
    ["2026-09-30 — Fag svarte", "2026-09-30", "Fag svarte"],
    ["**30.09.2026** — Fag svarte", "30.09.2026", "Fag svarte"],
    ["30.09.2026 — Fag svarte", "30.09.2026", "Fag svarte"],
    ["2026-09-30: kolon", "2026-09-30", "kolon"],
    ["**2026-09-30**: kolon", "2026-09-30", "kolon"],
    ["2026-09-30 : kolon med mellomrom", "2026-09-30", "kolon med mellomrom"],
    ["2026-09-30 – tankestrek", "2026-09-30", "tankestrek"],
    ["2026-09-30 - bindestrek", "2026-09-30", "bindestrek"],
    ["2026-09-30 uten skilletegn", "2026-09-30", "uten skilletegn"],
    // A separator may sit tight against the date or the text.
    ["2026-09-30 -x", "2026-09-30", "x"],
    ["2026-09-30—tett", "2026-09-30", "tett"],
    ["2026-09-30\u00a0—\u00a0hardt mellomrom", "2026-09-30", "hardt mellomrom"],
    ["2026-09-30\u00a0hardt mellomrom", "2026-09-30", "hardt mellomrom"],
    // The date alone on the item's first line.
    ["2026-09-30\nneste linje", "2026-09-30", "neste linje"],
    // A time belongs to the marker.
    ["**2026-09-28 20:50Z** — deploy", "2026-09-28 20:50Z", "deploy"],
    ["2026-09-28 20:50 deploy", "2026-09-28 20:50", "deploy"],
    ["2026-09-28 20:50Z: deploy", "2026-09-28 20:50Z", "deploy"],
    ["2026-09-28 25:00 ikke et klokkeslett", "2026-09-28", "25:00 ikke et klokkeslett"],
    // The shape table, longest first: a with-time row whose tail is refused
    // (a dash and a digit: a range) falls through to the date-only row, and
    // the range stays in the text, with or without a Z.
    ["2026-09-28 20:50–21:10: deploy", "2026-09-28", "20:50–21:10: deploy"],
    ["2026-09-28 20:50Z–21:10Z: deploy", "2026-09-28", "20:50Z–21:10Z: deploy"],
    ["2026-09-28 20:50Z-21:10 deploy", "2026-09-28", "20:50Z-21:10 deploy"],
    ["2026-09-28 20:50-21:10 deploy", "2026-09-28", "20:50-21:10 deploy"],
    ["2026-09-28 20:50—21:10 x", "2026-09-28", "20:50—21:10 x"],
    ["2026-09-28 20:50Z—21:10 x", "2026-09-28", "20:50Z—21:10 x"],
    ["2026-09-28 20:50Z deploy", "2026-09-28 20:50Z", "deploy"],
    ["**2026-09-28 20:50Z**", "2026-09-28 20:50Z", ""],
    ["**2026-09-28 20:50**", "2026-09-28 20:50", ""],
    ["**2026-09-28 20:50:** deploy", "2026-09-28 20:50", "deploy"],
    ["2026-09-28 20:50: x", "2026-09-28 20:50", "x"],
    ["2026-09-28 20:50Zx", "2026-09-28", "20:50Zx"],
    // A dash right before a digit is a minus sign, not a separator.
    ["2026-09-30 -5 grader", "2026-09-30", "-5 grader"],
    // The colon inside the bold, the house label style.
    ["**30.09.2026:** Fag svarte", "30.09.2026", "Fag svarte"],
    ["**2026-09-30:** kolon i fet", "2026-09-30", "kolon i fet"],
    // One-digit day and month.
    ["3.9.2026 kort", "3.9.2026", "kort"],
    ["**3.10.2026** kort", "3.10.2026", "kort"],
    // No year: bold, or a separator right after it.
    ["**27.09** Runde 2", "27.09", "Runde 2"],
    ["**29.09:** Runde 3", "29.09", "Runde 3"],
    ["**29.09**: Runde 3", "29.09", "Runde 3"],
    ["29.09: Runde 3", "29.09", "Runde 3"],
    ["29.09 — Runde 3", "29.09", "Runde 3"],
    ["2.10– kort", "2.10", "kort"],
    ["**29.02** skuddag uten år", "29.02", "skuddag uten år"],
    ["2026-09-30", "2026-09-30", ""],
    ["**2026-09-30**", "2026-09-30", ""],
    ["2024-02-29 skuddår", "2024-02-29", "skuddår"],
    // Undated: outside the four shapes, or not a calendar day.
    ["Uten dato", null, "Uten dato"],
    ["30.09 uten år", null, "30.09 uten år"],
    ["1.2 million", null, "1.2 million"],
    ["29.09 - bindestrek uten år", null, "29.09 - bindestrek uten år"],
    ["**27.–28.09** spenn", null, "**27.–28.09** spenn"],
    ["**31.04** finnes ikke", null, "**31.04** finnes ikke"],
    ["**32.01** finnes ikke", null, "**32.01** finnes ikke"],
    ["**30.13** finnes ikke", null, "**30.13** finnes ikke"],
    ["**30.09**x", null, "**30.09**x"],
    ["30.09.26 kort år", null, "30.09.26 kort år"],
    ["31.09.2026 finnes ikke", null, "31.09.2026 finnes ikke"],
    ["**2026-09-30:**x", null, "**2026-09-30:**x"],
    ["2026-9-3 kort", null, "2026-9-3 kort"],
    ["2026-02-30 finnes ikke", null, "2026-02-30 finnes ikke"],
    ["31.04.2026 finnes ikke", null, "31.04.2026 finnes ikke"],
    ["2025-02-29 ikke skuddår", null, "2025-02-29 ikke skuddår"],
    ["2026-09-30x", null, "2026-09-30x"],
    ["2026-09-301", null, "2026-09-301"],
    ["2026-09-30, komma", null, "2026-09-30, komma"],
    // A dash right before a digit is a range, never a separator.
    ["27.09–28.09: sprint", null, "27.09–28.09: sprint"],
    ["2026-09-28–30 sprint", null, "2026-09-28–30 sprint"],
    ["27.09-28.09", null, "27.09-28.09"],
    ["**2026-09-28**—30 sprint", null, "**2026-09-28**—30 sprint"],
    // A bold wrap closes the token, so no shorter bold row can take the
    // date alone: a range after a bold time stays undated.
    ["**2026-09-28 20:50**–21:10 x", null, "**2026-09-28 20:50**–21:10 x"],
    ["**2026-09-28 20:50Z**-21:10 x", null, "**2026-09-28 20:50Z**-21:10 x"],
    ["**2026-09-30 — inne i fet**", null, "**2026-09-30 — inne i fet**"],
    ["*2026-09-30* kursiv", null, "*2026-09-30* kursiv"],
    ["Fag svarte 2026-09-30", null, "Fag svarte 2026-09-30"],
    ["30/09/2026 skråstrek", null, "30/09/2026 skråstrek"],
  ];
  for (const [item, date, text] of rows) {
    test(`${JSON.stringify(item)} → ${date ?? "undated"}`, () => {
      expect(parseTimelineItem(item)).toEqual({ date, text });
    });
  }
});

describe("DecisionLog id grammar", () => {
  // [item, id, text, dim]
  const rows: [string, string | null, string, boolean][] = [
    ["**D1** — Ikke-yrkesaktive betaler ikke.", "D1", "Ikke-yrkesaktive betaler ikke.", false],
    ["**S3** - Spørsmål?", "S3", "Spørsmål?", false],
    ["**S3** – Spørsmål?", "S3", "Spørsmål?", false],
    ["**D12**: kolon", "D12", "kolon", false],
    ["**D1** uten skilletegn", "D1", "uten skilletegn", false],
    ["**D1**", "D1", "", false],
    ["**Q1** tre bokstaver tillatt? én", "Q1", "tre bokstaver tillatt? én", false],
    ["**ABC1234** grensen", "ABC1234", "grensen", false],
    ["**d4** liten bokstav", "d4", "liten bokstav", false],
    // Separators tight or with a hard space, and the id alone on its line.
    ["**D3**—tett", "D3", "tett", false],
    ["**D3**:tett kolon", "D3", "tett kolon", false],
    ["**D2**\u00a0—\u00a0hardt mellomrom", "D2", "hardt mellomrom", false],
    ["**D1**\nfortsetter", "D1", "fortsetter", false],
    // A dash right before a digit is a minus sign: it stays in the text.
    ["**D1** -1 stemme", "D1", "-1 stemme", false],
    ["**D1** —2 til", "D1", "—2 til", false],
    ["**D1**-1", null, "**D1**-1", false],
    ["**D3**—x", "D3", "x", false],
    ["**D2** — tekst", "D2", "tekst", false],
    // A struck id: the id, dimmed.
    ["~~**D1**~~ — flyttet", "D1", "flyttet", true],
    ["~~**D1**~~", "D1", "", true],
    // No id: the item stays as written.
    ["Uten id", null, "Uten id", false],
    ["D1 — uten fet", null, "D1 — uten fet", false],
    ["**Q-14** — bindestrek i id", null, "**Q-14** — bindestrek i id", false],
    ["**ABCD1** fire bokstaver", null, "**ABCD1** fire bokstaver", false],
    ["**D12345** fem sifre", null, "**D12345** fem sifre", false],
    ["**1D** siffer først", null, "**1D** siffer først", false],
    ["**D1**x ingen grense", null, "**D1**x ingen grense", false],
    ["**D1.** punktum i fet", null, "**D1.** punktum i fet", false],
    ["**D1:** kolon i fet", null, "**D1:** kolon i fet", false],
    // Struck or superseded: dimmed.
    ["~~**D2** — gammel~~", "D2", "~~gammel~~", true],
    ["**D2** — ~~gammel~~", "D2", "~~gammel~~", true],
    ["**D2** — ~~delvis~~ strøket", "D2", "~~delvis~~ strøket", false],
    ["~~Uten id strøket~~", null, "~~Uten id strøket~~", true],
    // Two strikes are not one whole-item strike.
    ["~~delvis~~ og ~~mer~~", null, "~~delvis~~ og ~~mer~~", false],
    ["**D2** — ~~delvis~~ og ~~mer~~", "D2", "~~delvis~~ og ~~mer~~", false],
    ["**D3** — Erstattet av D7.", "D3", "Erstattet av D7.", true],
    ["**D3** — superseded by S2", "D3", "superseded by S2", true],
    ["**D3** — Superseded by D10, se under", "D3", "Superseded by D10, se under", true],
    ["Uten id, erstattet av D4", null, "Uten id, erstattet av D4", true],
    ["**D3** — erstattet av fag", "D3", "erstattet av fag", false],
    ["**D3** — uerstattet av D4", "D3", "uerstattet av D4", false],
    ["**D3** — erstattet av D4x", "D3", "erstattet av D4x", false],
    // The phrase inside a code span is not the rule.
    ["**D4** — se `superseded by D3`", "D4", "se `superseded by D3`", false],
    ["**D4** — se ``erstattet av D3``", "D4", "se ``erstattet av D3``", false],
    ["**D4** — `kode`, superseded by D5", "D4", "`kode`, superseded by D5", true],
    // A self-reference has no rule of its own.
    ["**D2** superseded by D2", "D2", "superseded by D2", true],
    ["~~**D1**~~x", null, "~~**D1**~~x", false],
  ];
  for (const [item, id, text, dim] of rows) {
    test(`${JSON.stringify(item)} → ${id ?? "no id"}${dim ? ", dim" : ""}`, () => {
      const { sep: _sep, ...rest } = parseLogItem(item);
      expect(rest).toEqual({ id, text, dim });
    });
  }

  // The separator as written: the reader puts it back between the chip and the
  // text when it reads a selection in source order.
  const seps: [string, string][] = [
    ["**D1** — tekst", " — "],
    ["**D1** – tekst", " – "],
    ["**D1**: tekst", ": "],
    ["**D1** tekst", " "],
    ["**D1** -tekst", " -"],
    ["**D1**", ""],
    ["~~**D2**~~ — tekst", " — "],
    ["~~**D2** — gammel~~", " — "],
    ["Uten id", ""],
  ];
  for (const [item, sep] of seps) {
    test(`${JSON.stringify(item)} separator ${JSON.stringify(sep)}`, () => {
      expect(parseLogItem(item).sep).toBe(sep);
    });
  }
});

describe("RunChecklist label grammar", () => {
  const row = (text: string, plain = true): ChecklistRow => ({ checked: false, text, ...(plain ? { plain: true as const } : {}) });
  // [text, kind, label, value]
  const rows: [string, string | null, string?, string?][] = [
    ["Kommando: `POST /run`", "command", "Kommando", "`POST /run`"],
    ["Command: make deploy", "command", "Command", "make deploy"],
    ["Forventet: 0 feil", "expect", "Forventet", "0 feil"],
    ["Expect: 0 errors", "expect", "Expect", "0 errors"],
    ["Stopp hvis: feil > 0", "stop", "Stopp hvis", "feil > 0"],
    ["Stop if: errors > 0", "stop", "Stop if", "errors > 0"],
    ["Kommando:", "command", "Kommando", ""],
    ["Expected: 0 errors", "expect", "Expected", "0 errors"],
    // First letter in either case, the label as written.
    ["kommando: x", "command", "kommando", "x"],
    ["forventet: 0 feil", "expect", "forventet", "0 feil"],
    ["expected: 0", "expect", "expected", "0"],
    ["stopp hvis: feil", "stop", "stopp hvis", "feil"],
    ["stop if: x", "stop", "stop if", "x"],
    // In bold, the colon inside or after it.
    ["**Forventet:** 0 feil", "expect", "Forventet", "0 feil"],
    ["**Expected:** 0", "expect", "Expected", "0"],
    ["**Command:** `make`", "command", "Command", "`make`"],
    ["**Forventet**: 0 feil", "expect", "Forventet", "0 feil"],
    ["**forventet:**", "expect", "forventet", ""],
    // A hard space after the label counts as a space.
    ["Forventet:\u00a0x", "expect", "Forventet", "x"],
    ["**Kommando:**\u00a0`make`", "command", "Kommando", "`make`"],
    // Not a label: case past the first letter, a missing colon, no space after
    // it, a longer word, or a leading word.
    ["KOMMANDO: x", null],
    ["**KOMMANDO:** x", null],
    ["Kommandoer: x", null],
    ["Expect:no-space", null],
    ["**Kommando:**x", null],
    ["**Kommando** : x", null],
    ["*Kommando:* x", null],
    ["Kommando x", null],
    ["Kommando:x", null],
    ["Forventet:\u2003x", null],
    ["Stopp Hvis: x", null],
    ["Stop If: x", null],
    ["Kjør Kommando: x", null],
  ];
  for (const [text, kind, label, value] of rows) {
    test(`${JSON.stringify(text)} → ${kind ?? "plain entry"}`, () => {
      const got = parseRunEntry(row(text));
      if (kind) expect(got).toMatchObject({ kind, label: label!, value: value! });
      else expect(got).toBeNull();
    });
  }

  test("a task row is never a label", () => {
    expect(parseRunEntry(row("Kommando: x", false))).toBeNull();
  });

  test("a command is one single-backtick span, or prose", () => {
    expect(commandCode("`kubectl get pods`")).toBe("kubectl get pods");
    expect(commandCode("`a` og `b`")).toBeNull();
    expect(commandCode("``a`b``")).toBeNull();
    expect(commandCode("kjør `x`")).toBeNull();
    expect(commandCode("``")).toBeNull();
  });

  test("the count is over top-level rows, English unless a label is Norwegian", () => {
    const r = (checked: boolean, label?: string): ChecklistRow => ({
      checked,
      text: "x",
      ...(label
        ? { children: [{ type: "checklist" as const, ordered: false, start: 1, rows: [{ checked: false, text: `${label} y`, plain: true as const }] }] }
        : {}),
    });
    expect(runStepLine([r(true), r(true), r(true), r(false), r(false), r(false), r(false)])).toBe("3 of 7 steps");
    expect(runStepLine([r(false)])).toBe("0 of 1 step");
    expect(runStepLine([r(true, "Command:"), r(false, "Expected:")])).toBe("1 of 2 steps");
    expect(runStepLine([r(true, "Kommando:"), r(true), r(true), r(false), r(false), r(false), r(false)])).toBe("3 av 7 steg");
    expect(runStepLine([r(true, "**Forventet:**")])).toBe("1 av 1 steg");
    expect(runStepLine([r(true, "Command:"), r(false, "stopp hvis:")])).toBe("1 av 2 steg");
    // An unlabelled nested row with a Norwegian word is not a label.
    expect(runStepLine([r(true, "Kommandoer:")])).toBe("1 of 1 step");
  });
});

describe("web: Tldr", () => {

  test("the label is escaped", () => {
    expect(formatWebHtml('<Tldr label="a <b>">\n\nx\n\n</Tldr>')).toContain('<div class="tldr-label">a &lt;b&gt;</div>');
  });
});

describe("chat: no stylesheet rule outside the block CSS reaches the four blocks", () => {
  const md = [
    '<Tldr label="L">\n\nx\n\n</Tldr>',
    "<Timeline>\n\n- 2026-09-30 a\n- b\n\n</Timeline>",
    "<DecisionLog>\n\n- **D1** a\n- ~~**D2** b~~\n- c\n\n</DecisionLog>",
    "<RunChecklist>\n\n- [x] a\n  - Kommando: `x`\n  - Forventet: y\n  - Stopp hvis: z\n  - note\n\n</RunChecklist>",
  ].join("\n\n");
  const classes = (html: string) => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)));

  test("every class the blocks add is free in chat's own rules", () => {
    const unwrapped = md.replace(/^<\/?(?:Tldr|Timeline|DecisionLog|RunChecklist)[^>]*>$/gm, "");
    const plain = classes(formatWebHtml(unwrapped));
    const own = [...classes(formatWebHtml(md))].filter((c) => !plain.has(c));
    // The fixture reaches every block's classes.
    for (const c of ["tldr", "gtl-dated", "gtl-undated", "dl-dim", "dl-noid", "rc-command", "rc-expect", "rc-stop"]) expect(own).toContain(c);
    const chatOwn = chatStyles().replace(componentBlockCss(".web-content"), "");
    const hits = own.filter((c) => new RegExp(`\\.${c.replace(/-/g, "\\-")}(?![\\w-])`).test(chatOwn));
    expect(hits).toEqual([]);
  });
});

describe("DecisionLog date tail (D41)", () => {
  // [item text, label or null, the text the tail leaves]
  const rows: [string, string | null, string][] = [
    ["Regelen gjelder alle. Fag, 28.09 (runde 1).", "Fag, 28.09 · runde 1", "Regelen gjelder alle."],
    ["Regelen gjelder alle. Fag, 28.09.2026 (runde 12).", "Fag, 28.09.2026 · runde 12", "Regelen gjelder alle."],
    ["Regelen gjelder alle. Rune Lind, 07.10.", "Rune Lind, 07.10", "Regelen gjelder alle."],
    ["Regelen gjelder alle. Fag, 7.10.2026.", "Fag, 7.10.2026", "Regelen gjelder alle."],
    ["To oppgaver. Fag, 28.09 (runde 1) → oppgave 1 og 2.", "Fag, 28.09 · runde 1", "To oppgaver."],
    // A struck first claim, snudd later, two rounds (fagavklaring's D9).
    [
      "~~MEL-1 skal ha en årsavregning.~~ Snudd i runde 6: MEL-1 skal **ikke** ha det ([PR #3](https://x.io/3); i prod). Fag, 07.10 (runde 5 og 6).",
      "Fag, 07.10 · runde 5 og 6",
      "~~MEL-1 skal ha en årsavregning.~~ Snudd i runde 6: MEL-1 skal **ikke** ha det ([PR #3](https://x.io/3); i prod).",
    ],
    ["Ingen dato her.", null, ""],
    ["Feil dag. Fag, 31.02 (runde 1).", null, ""],
    ["Midt i: Fag, 28.09 (runde 1). Så mer tekst.", null, ""],
    ["fag, 28.09 (runde 1).", null, ""],
    ["Komma, 28.09 i setningen uten punktum", null, ""],
  ];
  test.each(rows)("%s", (text, label, rest) => {
    const w = parseDecisionWhen(text);
    expect(w ? decisionWhenLabel(w) : null).toBe(label);
    if (w) expect(text.slice(0, w.start).trim()).toBe(rest);
  });

  const log = (items: string[]) => ["<DecisionLog>", "", ...items, "", "</DecisionLog>"].join("\n");
});
