/**
 * The digest builder on invented rows. Text is asserted on the rendered Telegram
 * HTML, because the renderer decides what the cleaning has to survive.
 */
import { describe, expect, test } from "bun:test";
import { formatTelegramHtmlChunks, visibleLength } from "../bot/telegram-format.ts";
import { buildAlertDigest, type DigestAlert, type DigestInput } from "./alert-digest.ts";

const SLOT = Date.UTC(2026, 0, 15, 12, 0); // 13:00 in Oslo
let nextId = 1;

function row(over: Partial<DigestAlert> = {}): DigestAlert {
  const id = nextId++;
  return {
    id, claimedAt: SLOT, watcherType: "email", watcherName: "Harbour mail", sender: null, subject: null,
    headline: null, url: null, score: null, urgency: "low", body: `**Fra:** Harbour Office — berth ${id}`,
    queuedAt: SLOT - 3_600_000 + id, ...over,
  };
}

const post = (n: number, over: Partial<DigestAlert> = {}) =>
  row({ watcherType: "x", watcherName: "Boat posts", headline: `Post ${n}`, url: `https://example.com/p/${n}`, body: "block", ...over });

/** Builds, and checks what holds for every digest: one message, one placement per row. */
function digest(rows: DigestAlert[], over: Partial<DigestInput> = {}) {
  const { markdown, placed } = buildAlertDigest({ rows, listedUrls: new Set(), slotAt: SLOT, timeZone: "Europe/Oslo", ...over });
  expect(placed.map((p) => [p.id, p.claimedAt])).toEqual(rows.map((r) => [r.id, r.claimedAt]));
  const count = { line: 0, more: 0, repeat: 0 };
  for (const p of placed) count[p.placement]++;
  expect(count.line + count.more + count.repeat).toBe(rows.length);
  const chunks = markdown === null ? [] : formatTelegramHtmlChunks(markdown);
  expect(chunks.length).toBe(markdown === null ? 0 : 1);
  const html = chunks[0] ?? "";
  return { markdown, html, lines: html.split("\n"), count, placements: placed.map((p) => p.placement) };
}

describe("buildAlertDigest: size and groups", () => {
  test("short rows past every cap: the caps hold, in group order, with the rest counted", () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, k) => row({ watcherType: "wiki-linter", body: `Lint report ${k}` })),
      ...Array.from({ length: 6 }, (_, k) => post(k, { watcherType: "anthropic", url: `https://example.com/a/${k}` })),
      ...Array.from({ length: 7 }, (_, k) => post(k)),
      ...Array.from({ length: 11 }, () => row()),
    ];
    const { html, count } = digest(rows);
    const groups = html.split("\n\n");
    expect(groups.map((g) => g.split("\n")[0])).toEqual(["<b>Alerts 13:00</b>", "📨 <b>Mail</b>", "𝕏 <b>X</b>", "🧠 <b>Anthropic</b>", "🔔 <b>Other</b>"]);
    expect(groups.slice(1).map((g) => g.split("\n").length - 2)).toEqual([8, 5, 4, 4]);
    expect(groups.slice(1).map((g) => g.split("\n").at(-1))).toEqual(["+3 more", "+2 more", "+2 more", "+2 more"]);
    expect(count).toEqual({ line: 21, more: 9, repeat: 0 });
  });

  test("long lines at every cap: one message, lines of at most 240 visible characters, later groups give way", () => {
    const long = "quay & crane ".repeat(40);
    const rows = [
      ...Array.from({ length: 10 }, () => row({ body: `**From:** Port — ${long}` })),
      ...Array.from({ length: 8 }, (_, k) => post(k, { headline: `${k} ${long}` })),
      ...Array.from({ length: 8 }, (_, k) => post(k, { watcherType: "anthropic", headline: `${k} ${long}`, url: `https://example.com/a/${k}` })),
      ...Array.from({ length: 8 }, () => row({ watcherType: "news", body: long })),
    ];
    const { html, lines, count } = digest(rows);
    expect(visibleLength(html)).toBeLessThanOrEqual(4096);
    expect(visibleLength(html)).toBeGreaterThan(4096 - 241); // another line would not have fitted
    const lengths = lines.map(visibleLength);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(240);
    expect(lengths.filter((n) => n > 230).length).toBe(count.line);
    expect(lines.at(-1)).toBe(`+${8 - (count.line - 8 - 5 - 3)} more`);
  });

  test("X goes by score, rows without one last in the order given; mail goes by the time it was queued", () => {
    const { lines } = digest([
      post(1), post(2, { score: 0.5 }), post(3), post(4, { score: 0.9 }), post(5, { score: 0 }),
      row({ body: "Fra: B — later", queuedAt: SLOT - 1 }), row({ body: "Fra: A — earlier", queuedAt: SLOT - 2 }),
    ]);
    expect(lines.filter((l) => l.startsWith("•")).map((l) => l.replace(/<[^>]*>/g, ""))).toEqual([
      "• A — earlier", "• B — later", "• Post 4", "• Post 2", "• Post 5", "• Post 1", "• Post 3",
    ]);
  });

  test("an empty input has nothing to send", () => {
    expect(digest([]).markdown).toBeNull();
  });
});

describe("buildAlertDigest: links listed once", () => {
  test("the same link twice: the best-scored copy is the line, the other a repeat outside «+N more»", () => {
    const url = "https://example.com/same";
    const { html, placements } = digest([post(1, { url }), post(2, { url, score: 0.4 }), post(3, { url, score: 0.8, watcherType: "anthropic" })]);
    expect(placements).toEqual(["repeat", "repeat", "line"]);
    expect(html).toContain(`<a href="${url}">Post 3</a>`);
    expect(html).not.toContain("more");
    expect(html).not.toContain("𝕏");
  });

  test("a link listed earlier today is a repeat", () => {
    const { html, placements } = digest([post(1), post(2)], { listedUrls: new Set(["https://example.com/p/1"]) });
    expect(placements).toEqual(["repeat", "line"]);
    expect(html).not.toContain("Post 1");
  });

  test("only repeats: nothing to send", () => {
    const { markdown, placements } = digest([post(1), post(1)], { listedUrls: new Set(["https://example.com/p/1"]) });
    expect(markdown).toBeNull();
    expect(placements).toEqual(["repeat", "repeat"]);
  });
});

describe("buildAlertDigest: line text", () => {
  const lineOf = (over: Partial<DigestAlert>) => digest([row(over)]).lines.at(-1)!;

  test("a mail subject with markdown and a line break is one plain line, without the summary's own mark", () => {
    expect(lineOf({ urgency: "high", body: "**Fra:** Harbour Office — **Berth** _7_ [moved]\n# `now` <b>~~today~~" }))
      .toBe("🔴 Harbour Office — Berth 7 (moved) # now b>today");
    expect(lineOf({ urgency: "medium", body: "**From**: Crane Co — quote" })).toBe("🟡 Crane Co — quote");
    expect(lineOf({ body: "Fragments: from the hold" })).toBe("• Fragments: from the hold");
  });

  test("a headline with brackets keeps its link", () => {
    expect(lineOf({ headline: "[New] *crane*\nmodel (v2)", url: "https://example.com/a_b_c?x=1&y=_2_" }))
      .toBe('• <a href="https://example.com/a_b_c?x=1&amp;y=_2_">(New) crane model (v2)</a>');
  });

  test("a bracket in a link's target is percent-encoded, so the target is not cut short", () => {
    expect(lineOf({ headline: "Crane", url: "https://example.com/Crane_(ship)" })).toBe('• <a href="https://example.com/Crane_%28ship%29">Crane</a>');
  });

  test("a bare URL keeps its underscores and stars, and the prose around it stays outside", () => {
    expect(lineOf({ watcherType: "news", body: "See **https://example.com/_a_/b*c*d_**, or [map](https://example.com/x_y_z)." })).toBe(
      '• See <a href="https://example.com/_a_/b*c*d_">https://example.com/_a_/b*c*d_</a>, or (map)(<a href="https://example.com/x_y_z">https://example.com/x_y_z</a>).',
    );
  });

  test("a URL the cut falls in keeps its whole target", () => {
    const url = `https://example.com/${"a_".repeat(60)}`;
    const line = lineOf({ watcherType: "news", body: `${"w ".repeat(100)}${url}` });
    expect(line).toContain(`<a href="${url}">`);
    expect(visibleLength(line)).toBe(240);
    expect(line).toEndWith("…</a>");
  });

  test("an unknown watcher type is listed under Other, cleaned", () => {
    const { lines } = digest([row({ watcherType: "tide-gauge", body: "**High** water\r\nat [pier]\u2028> 3" })]);
    expect(lines.slice(-2)).toEqual(["🔔 <b>Other</b>", "• High water at (pier) > 3"]);
  });

  test("an X or Anthropic block without a headline and link names its watcher and the time it was queued", () => {
    const body = "**Today's posts**\n1. one\n2. two";
    const queuedAt = Date.UTC(2026, 0, 15, 8, 5);
    expect(lineOf({ watcherType: "x", watcherName: "Boat_posts", body, queuedAt })).toBe("• Boatposts, queued 09:05");
    expect(lineOf({ watcherType: "anthropic", watcherName: "Lab news", body, queuedAt, headline: "Only a headline" })).toBe("• Lab news, queued 09:05");
  });

  test("text that cleans to nothing falls back to the watcher and the time", () => {
    expect(lineOf({ watcherType: "news", watcherName: "Tide news", body: " ** ", queuedAt: SLOT })).toBe("• Tide news, queued 13:00");
  });
});
