import { test, expect, describe } from "bun:test";
import {
  applyAmplification,
  articleOwnerHandle,
  buildArticleGroups,
  normalizeArticleUrl,
  resolveAmplificationConfig,
  DEFAULT_AMPLIFICATION_MIN_AUTHORS,
  DEFAULT_AMPLIFICATION_MAX_PROMOTIONS,
  MAX_AMPLIFICATION_MAX_PROMOTIONS,
  type RankedDoc,
} from "./x-amplification.ts";
// The REAL 2026-07-25 two-day x-feed window (476 docs, 100% listing-score coverage),
// score-descending — the same window the campaign was calibrated against. Fields are the
// amplification-relevant slice of a fetched doc: id, handle, combined_score, `**Type:**`
// marker, and the `- **Article:**` footer permalink.
import xWindow from "./__fixtures__/x-feed-2026-07-25-window.json";

const ART = "https://x.com/owner/article/111";

function doc(over: Partial<RankedDoc> & { docId: string }): RankedDoc {
  return {
    handle: "@someone",
    rankScore: 0.5,
    docType: null,
    articleUrl: null,
    ...over,
  };
}

/** N filler docs at descending scores, so a topN band exists to displace out of. */
function filler(n: number, from = 0.9): RankedDoc[] {
  return Array.from({ length: n }, (_, i) =>
    doc({ docId: `fill-${String(i).padStart(3, "0")}.md`, handle: `@f${i}`, rankScore: from - i * 0.001 }),
  );
}

const CFG = { minAuthors: DEFAULT_AMPLIFICATION_MIN_AUTHORS, maxPromotions: DEFAULT_AMPLIFICATION_MAX_PROMOTIONS };

// ── URL normalization + owner parsing ───────────────────────────────

describe("normalizeArticleUrl", () => {
  test("lowercases, strips query/fragment and trailing slashes", () => {
    const canonical = "https://x.com/trq212/article/2080710971228918066";
    for (const raw of [
      canonical,
      `${canonical}/`,
      `${canonical}///`,
      `${canonical}?s=20`,
      `${canonical}#top`,
      `  ${canonical.toUpperCase()}  `,
    ]) {
      expect(normalizeArticleUrl(raw)).toBe(canonical);
    }
  });

  test("http:// is upgraded to https:// so a scheme change can't split a group", () => {
    const canonical = "https://x.com/trq212/article/2080710971228918066";
    expect(normalizeArticleUrl("http://x.com/trq212/article/2080710971228918066")).toBe(canonical);
    expect(normalizeArticleUrl("HTTP://X.com/trq212/article/2080710971228918066/?s=20")).toBe(canonical);
    // Same group despite the mismatched schemes.
    const groups = buildArticleGroups([
      doc({ docId: "art.md", handle: "@trq212", rankScore: 0.6, docType: "article", articleUrl: canonical }),
      doc({ docId: "amp.md", handle: "@alice", rankScore: 0.5, articleUrl: canonical.replace("https://", "http://") }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.docs).toHaveLength(2);
  });
});

describe("articleOwnerHandle", () => {
  test("reads the owner out of the permalink", () => {
    expect(articleOwnerHandle("https://x.com/trq212/article/2080710971228918066")).toBe("trq212");
    expect(articleOwnerHandle("https://twitter.com/MushtaqBilalPhD/article/1")).toBe("mushtaqbilalphd");
  });

  test("null for a URL that isn't an article permalink", () => {
    expect(articleOwnerHandle("https://x.com/trq212/status/123")).toBeNull();
    expect(articleOwnerHandle("not a url")).toBeNull();
  });
});

// ── Grouping ────────────────────────────────────────────────────────

describe("buildArticleGroups", () => {
  test("groups the article doc and its amplifiers under one normalized key", () => {
    const docs = [
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.6, docType: "article", articleUrl: ART }),
      doc({ docId: "amp1.md", handle: "@alice", rankScore: 0.5, docType: "note", articleUrl: `${ART}?s=20` }),
      doc({ docId: "amp2.md", handle: "@bob", rankScore: 0.4, articleUrl: `${ART}/` }),
      doc({ docId: "other.md", handle: "@carol", rankScore: 0.3 }),
    ];
    const groups = buildArticleGroups(docs);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.key).toBe(ART);
    expect(groups[0]!.owner).toBe("owner");
    expect(groups[0]!.docs.map((d) => d.docId)).toEqual(["art.md", "amp1.md", "amp2.md"]);
    expect(groups[0]!.representative.docId).toBe("art.md");
    expect(groups[0]!.articleDoc!.docId).toBe("art.md");
    expect(groups[0]!.collapsed.map((d) => d.docId)).toEqual(["amp1.md", "amp2.md"]);
    expect(groups[0]!.amplifierAuthors).toBe(2);
  });

  test("the representative is the HIGHEST-SCORING member, even when a lower article doc exists", () => {
    // The real gippp69 shape: an amplifier note at 0.6122 and the article doc at 0.5502.
    // Keeping the article doc would be an unforced content downgrade, so it never happens —
    // the article doc is tracked separately as the promote leg's payload.
    const groups = buildArticleGroups([
      doc({ docId: "amp.md", handle: "@alice", rankScore: 0.6122, docType: "note", articleUrl: ART }),
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.5502, docType: "article", articleUrl: ART }),
    ]);
    expect(groups[0]!.representative.docId).toBe("amp.md");
    expect(groups[0]!.articleDoc!.docId).toBe("art.md");
    expect(groups[0]!.collapsed.map((d) => d.docId)).toEqual(["art.md"]);
  });

  test("the SAME article promoted twice (two discovery dates) is one group", () => {
    const groups = buildArticleGroups([
      doc({ docId: "2026-07-24_owner_1.md", handle: "@owner", rankScore: 0.6, docType: "article", articleUrl: ART }),
      doc({ docId: "2026-07-18_owner_1.md", handle: "@owner", rankScore: 0.4, docType: "article", articleUrl: ART }),
    ]);
    expect(groups).toHaveLength(1);
    // The higher-scoring copy represents; the older duplicate is collapsed out of the digest.
    expect(groups[0]!.representative.docId).toBe("2026-07-24_owner_1.md");
    expect(groups[0]!.collapsed.map((d) => d.docId)).toEqual(["2026-07-18_owner_1.md"]);
    expect(groups[0]!.amplifierAuthors).toBe(0);
  });

  test("the article's OWN author never amplifies their own article", () => {
    const groups = buildArticleGroups([
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.6, docType: "article", articleUrl: ART }),
      doc({ docId: "self.md", handle: "@Owner", rankScore: 0.5, articleUrl: ART }),
    ]);
    expect(groups[0]!.amplifierAuthors).toBe(0);
  });

  test("with no article doc in the window the best AMPLIFIER represents", () => {
    const groups = buildArticleGroups([
      doc({ docId: "amp1.md", handle: "@alice", rankScore: 0.5, docType: "note", articleUrl: ART }),
      doc({ docId: "amp2.md", handle: "@bob", rankScore: 0.4, articleUrl: ART }),
    ]);
    expect(groups[0]!.representative.docId).toBe("amp1.md");
    expect(groups[0]!.articleDoc).toBeNull();
    expect(groups[0]!.collapsed.map((d) => d.docId)).toEqual(["amp2.md"]);
    // Owner still comes off the permalink, so neither amplifier is mistaken for the author.
    expect(groups[0]!.owner).toBe("owner");
    expect(groups[0]!.amplifierAuthors).toBe(2);
  });
});

// ── Collapse ────────────────────────────────────────────────────────

describe("applyAmplification — collapse", () => {
  test("one article takes ONE digest slot, not N+1", () => {
    const docs = [
      doc({ docId: "amp1.md", handle: "@alice", rankScore: 0.61, docType: "note", articleUrl: ART }),
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.60, docType: "article", articleUrl: ART }),
      doc({ docId: "amp2.md", handle: "@bob", rankScore: 0.59, docType: "note", articleUrl: ART }),
      doc({ docId: "plain.md", handle: "@carol", rankScore: 0.58 }),
    ];
    const out = applyAmplification(docs, 30, CFG);
    // The HIGHEST-SCORING member is kept — collapse never downgrades to the article doc.
    expect(out.listing.map((d) => d.docId)).toEqual(["amp1.md", "plain.md"]);
    expect(out.collapsed.map((d) => d.docId)).toEqual(["art.md", "amp2.md"]);
  });

  test("collapse still runs with promotion disabled (maxPromotions 0)", () => {
    const out = applyAmplification(
      [
        doc({ docId: "art.md", handle: "@owner", rankScore: 0.6, docType: "article", articleUrl: ART }),
        doc({ docId: "amp.md", handle: "@alice", rankScore: 0.5, articleUrl: ART }),
      ],
      30,
      { minAuthors: 3, maxPromotions: 0 },
    );
    expect(out.listing.map((d) => d.docId)).toEqual(["art.md"]);
    expect(out.promotions).toEqual([]);
  });

  test("the input array is never mutated", () => {
    const docs = [
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.6, docType: "article", articleUrl: ART }),
      doc({ docId: "amp.md", handle: "@alice", rankScore: 0.5, articleUrl: ART }),
    ];
    const before = [...docs];
    applyAmplification(docs, 30, CFG);
    expect(docs).toEqual(before);
  });
});

// ── Threshold ───────────────────────────────────────────────────────

/**
 * A below-the-bar article at rank `topN + 10`, quoted by `amplifiers` distinct authors
 * (each amplifier doc sits even lower, so nothing but the threshold can lift the article).
 */
function scenario(amplifiers: number, over: Partial<{ minAuthors: number; maxPromotions: number }> = {}) {
  const topN = 30;
  const docs: RankedDoc[] = [
    ...filler(topN + 9),
    doc({ docId: "art.md", handle: "@owner", rankScore: 0.40, docType: "article", articleUrl: ART }),
    ...Array.from({ length: amplifiers }, (_, i) =>
      doc({ docId: `amp-${i}.md`, handle: `@amp${i}`, rankScore: 0.30 - i * 0.001, docType: "note", articleUrl: ART }),
    ),
  ];
  return { topN, out: applyAmplification(docs, topN, { ...CFG, ...over }) };
}

describe("applyAmplification — threshold", () => {
  test("TWO amplifiers get no boost", () => {
    const { topN, out } = scenario(2);
    expect(out.promotions).toEqual([]);
    expect(out.listing.slice(0, topN).some((d) => d.docId === "art.md")).toBe(false);
  });

  test("THREE distinct amplifiers earn the reserved slot", () => {
    const { topN, out } = scenario(3);
    expect(out.promotions).toHaveLength(1);
    // The article doc WAS the group's representative here, so nothing is replaced.
    expect(out.promotions[0]).toMatchObject({ docId: "art.md", amplifierAuthors: 3, toRank: topN, replacedDocId: null });
    expect(out.promotions[0]!.fromRank).toBeGreaterThan(topN);
    // It enters at the BOTTOM of the band, never as the lead.
    expect(out.listing[topN - 1]!.docId).toBe("art.md");
    expect(out.listing[0]!.docId).toBe("fill-000.md");
  });

  test("the promoted doc is the ARTICLE doc — it REPLACES the group's representative", () => {
    const topN = 30;
    const docs: RankedDoc[] = [
      ...filler(topN + 9),
      // The amplifier outscores the article doc, so it is the representative.
      doc({ docId: "amp-lead.md", handle: "@amp0", rankScore: 0.45, docType: "note", articleUrl: ART }),
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.40, docType: "article", articleUrl: ART }),
      doc({ docId: "amp-1.md", handle: "@amp1", rankScore: 0.30, docType: "note", articleUrl: ART }),
      doc({ docId: "amp-2.md", handle: "@amp2", rankScore: 0.29, docType: "note", articleUrl: ART }),
    ];
    const out = applyAmplification(docs, topN, CFG);
    expect(out.promotions).toHaveLength(1);
    expect(out.promotions[0]).toMatchObject({
      docId: "art.md",
      amplifierAuthors: 3,
      toRank: topN,
      replacedDocId: "amp-lead.md",
    });
    // ONE slot for the group, at the bottom of the band, and the representative is gone.
    expect(out.listing[topN - 1]!.docId).toBe("art.md");
    expect(out.listing.filter((d) => d.articleUrl)).toHaveLength(1);
    expect(out.collapsed.map((d) => d.docId).sort()).toEqual(["amp-1.md", "amp-2.md", "amp-lead.md"]);
    // Exactly one non-group doc was displaced out of the band.
    expect(out.listing.slice(0, topN - 1).map((d) => d.docId)).toEqual(
      filler(topN + 9).slice(0, topN - 1).map((d) => d.docId),
    );
  });

  test("a group whose representative is INSIDE the band is never given a second entry", () => {
    const topN = 3;
    const docs: RankedDoc[] = [
      // Amplifier note leads the band; its article doc scores far lower.
      doc({ docId: "amp-lead.md", handle: "@amp0", rankScore: 0.9, docType: "note", articleUrl: ART }),
      ...filler(10, 0.5),
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.2, docType: "article", articleUrl: ART }),
      doc({ docId: "amp-1.md", handle: "@amp1", rankScore: 0.11, docType: "note", articleUrl: ART }),
      doc({ docId: "amp-2.md", handle: "@amp2", rankScore: 0.10, docType: "note", articleUrl: ART }),
    ];
    const out = applyAmplification(docs, topN, CFG);
    expect(out.promotions).toEqual([]);
    expect(out.listing[0]!.docId).toBe("amp-lead.md");
    expect(out.listing.filter((d) => d.articleUrl)).toHaveLength(1);
  });

  test("no article doc in the group ⇒ nothing to promote, however many amplifiers", () => {
    const topN = 30;
    const docs: RankedDoc[] = [
      ...filler(topN + 9),
      ...Array.from({ length: 5 }, (_, i) =>
        doc({ docId: `amp-${i}.md`, handle: `@amp${i}`, rankScore: 0.3 - i * 0.001, docType: "note", articleUrl: ART }),
      ),
    ];
    const out = applyAmplification(docs, topN, CFG);
    expect(out.promotions).toEqual([]);
  });

  test("a qualifying article ALREADY inside the band consumes no slot", () => {
    const topN = 3;
    const docs: RankedDoc[] = [
      doc({ docId: "art.md", handle: "@owner", rankScore: 0.9, docType: "article", articleUrl: ART }),
      ...filler(10, 0.5),
      ...Array.from({ length: 3 }, (_, i) =>
        doc({ docId: `amp-${i}.md`, handle: `@amp${i}`, rankScore: 0.1 - i * 0.001, articleUrl: ART }),
      ),
    ];
    const out = applyAmplification(docs, topN, CFG);
    expect(out.promotions).toEqual([]);
    expect(out.listing[0]!.docId).toBe("art.md");
  });
});

// ── Boundedness ─────────────────────────────────────────────────────

describe("applyAmplification — boundedness", () => {
  test("worst case: many junk articles, each massively amplified, displace only maxPromotions docs", () => {
    const topN = 30;
    const baseline = filler(topN + 5);
    const junk: RankedDoc[] = [];
    for (let a = 0; a < 6; a++) {
      const url = `https://x.com/junk${a}/article/${a}`;
      junk.push(doc({ docId: `junk-${a}.md`, handle: `@junk${a}`, rankScore: 0.01, docType: "article", articleUrl: url }));
      for (let i = 0; i < 10; i++) {
        junk.push(doc({ docId: `junk-${a}-amp-${i}.md`, handle: `@j${a}x${i}`, rankScore: 0.005, articleUrl: url }));
      }
    }
    const out = applyAmplification([...baseline, ...junk], topN, CFG);
    // Exactly one reserved slot is spent, and it is the LAST slot of the band.
    expect(out.promotions).toHaveLength(1);
    expect(out.listing[topN - 1]!.docId).toBe("junk-0.md");
    // Everything above it is the untouched score ordering — 29 of the original top 30 survive.
    const kept = out.listing.slice(0, topN - 1).map((d) => d.docId);
    expect(kept).toEqual(baseline.slice(0, topN - 1).map((d) => d.docId));
    // Exactly ONE baseline doc was displaced out of the digest.
    const displaced = baseline.slice(0, topN).filter((d) => !out.listing.slice(0, topN).includes(d));
    expect(displaced.map((d) => d.docId)).toEqual([baseline[topN - 1]!.docId]);
  });

  test("maxPromotions 2 displaces exactly 2, ordered by amplifier count then score", () => {
    const topN = 30;
    const baseline = filler(topN + 5);
    const mk = (name: string, amps: number, score: number) => {
      const url = `https://x.com/${name}/article/1`;
      return [
        doc({ docId: `${name}.md`, handle: `@${name}`, rankScore: score, docType: "article", articleUrl: url }),
        ...Array.from({ length: amps }, (_, i) =>
          doc({ docId: `${name}-amp-${i}.md`, handle: `@${name}a${i}`, rankScore: 0.01, articleUrl: url }),
        ),
      ];
    };
    const out = applyAmplification(
      [...baseline, ...mk("low", 3, 0.2), ...mk("mid", 5, 0.1), ...mk("high", 5, 0.15)],
      topN,
      { minAuthors: 3, maxPromotions: 2 },
    );
    expect(out.promotions.map((p) => p.docId)).toEqual(["high.md", "mid.md"]);
    expect(out.listing.slice(topN - 2, topN).map((d) => d.docId)).toEqual(["high.md", "mid.md"]);
    expect(out.listing.slice(0, topN - 2).map((d) => d.docId)).toEqual(
      baseline.slice(0, topN - 2).map((d) => d.docId),
    );
  });

  test("promotions are capped at topN — topN 1 / maxPromotions 3 promotes ONE, at slot 1", () => {
    const topN = 1;
    const mk = (name: string) => {
      const url = `https://x.com/${name}/article/1`;
      return [
        doc({ docId: `${name}.md`, handle: `@${name}`, rankScore: 0.2, docType: "article", articleUrl: url }),
        ...Array.from({ length: 3 }, (_, i) =>
          doc({ docId: `${name}-amp-${i}.md`, handle: `@${name}a${i}`, rankScore: 0.01, articleUrl: url }),
        ),
      ];
    };
    const out = applyAmplification([...filler(5), ...mk("a"), ...mk("b"), ...mk("c")], topN, {
      minAuthors: 3,
      maxPromotions: 3,
    });
    // Without the min(maxPromotions, topN) clamp this promoted 3 docs into a 1-wide band.
    expect(out.promotions).toHaveLength(1);
    expect(out.listing[0]!.docId).toBe(out.promotions[0]!.docId);
    expect(out.promotions[0]!.toRank).toBe(1);
  });

  test("topN 1 with a single filler doc: the promoted article lands at slot 1, never below", () => {
    // The negative-slice case: `topN - promoted.length` was -0/-1 here, which put the promoted
    // doc at the listing TAIL while the telemetry still logged a top-of-band `toRank`.
    const topN = 1;
    const url = "https://x.com/a/article/1";
    const out = applyAmplification(
      [
        doc({ docId: "filler.md", handle: "@f", rankScore: 0.9 }),
        doc({ docId: "art.md", handle: "@a", rankScore: 0.2, docType: "article", articleUrl: url }),
        ...Array.from({ length: 3 }, (_, i) =>
          doc({ docId: `amp-${i}.md`, handle: `@amp${i}`, rankScore: 0.01, articleUrl: url }),
        ),
      ],
      topN,
      { minAuthors: 3, maxPromotions: 3 },
    );
    expect(out.promotions).toHaveLength(1);
    // Telemetry and reality agree: toRank 1 and the doc really is at index 0.
    expect(out.promotions[0]!.toRank).toBe(1);
    expect(out.listing[0]!.docId).toBe("art.md");
  });
});

// ── Config validation ───────────────────────────────────────────────

describe("resolveAmplificationConfig", () => {

  test("valid values are kept — including the falsy-but-valid 0", () => {
    expect(resolveAmplificationConfig({ amplificationMinAuthors: 5, amplificationMaxPromotions: 0 })).toEqual({
      minAuthors: 5,
      maxPromotions: 0,
    });
  });

  test("wrong types, non-integers and out-of-range values fall back to the default", () => {
    for (const bad of ["3", true, null, NaN, Infinity, 2.5, -1, {}, []] as unknown[]) {
      expect(
        resolveAmplificationConfig({
          amplificationMinAuthors: bad as number,
          amplificationMaxPromotions: bad as number,
        }),
      ).toEqual({ minAuthors: 3, maxPromotions: 1 });
    }
  });
});
