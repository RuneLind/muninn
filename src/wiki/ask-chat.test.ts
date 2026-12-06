import { test, expect, describe } from "bun:test";
import {
  articleThreadTagMatches,
  ASK_CHAT_ANSWER_MIN,
  ASK_CHAT_ARTICLE_DESC_MAX,
  ASK_CHAT_SEED_MAX,
  ASK_CHAT_SOURCES_MAX,
  ASK_CHAT_TITLE_MAX,
  buildArticleChatSeed,
  buildArticleThreadDescription,
  buildAskChatSeed,
  buildDirectChatSeed,
  DECLINE_REASONS,
  deriveAskThreadTitle,
  deriveAskThreadTitleOrNull,
  parseArticleThreadTag,
  uniqueAskThreadTitle,
} from "./ask-chat.ts";

describe("thread-name truncation is surrogate-safe", () => {
  test("an astral question never stores a replacement char and never exceeds 50", () => {
    const title = deriveAskThreadTitle("🧠".repeat(40));
    expect(title.length).toBeLessThanOrEqual(ASK_CHAT_TITLE_MAX);
    expect(title).not.toContain("�");
    // A half-pair would show up as a lone surrogate — assert the string is
    // well-formed by round-tripping it through the code-point iterator.
    expect([...title].join("")).toBe(title);
    expect(/[\uD800-\uDFFF]/.test(title.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))).toBe(false);
  });
});

describe("buildAskChatSeed", () => {
  const base = {
    wikiName: "jarvis",
    question: "How does the gardener cluster summaries?",
    answer: "It clusters by topic key,\nthen drafts one page per cluster.",
    citations: [
      { pageName: "Wiki Gardener", title: "wiki-gardener.md" },
      { title: "Ingest backlog" },
    ],
  };

  test("truncates an oversized answer and stays within the seed cap", () => {
    const seed = buildAskChatSeed({ ...base, answer: "z".repeat(20_000) });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
    expect(seed).toContain("(answer truncated)");
    // The question and the sources survive the cut — they're what make the
    // continuation addressable.
    expect(seed).toContain(base.question);
    expect(seed).toContain("Sources cited by the wiki:");
  });

  test("a pasted-document question is truncated — the TOTAL seed is the bound", () => {
    // The cap used to budget only the answer, so an oversized question rode along
    // untruncated: a 200k-char question produced a 205k-char seed.
    const seed = buildAskChatSeed({ ...base, question: "q".repeat(200_000) });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
    expect(seed).toContain("(question truncated)");
  });

  test("a question big enough to eat the budget still leaves the answer its share", () => {
    // ~5.7k of question used to zero the answer budget, so the seed carried
    // "(answer truncated)" and NONE of the answer — the one thing escalating is for.
    const answer = "the gardener clusters by topic key. ".repeat(200);
    const seed = buildAskChatSeed({ ...base, question: "q".repeat(5_700), answer });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
    expect(seed).toContain("> the gardener clusters by topic key.");
    // The quoted answer keeps at least its guaranteed minimum share.
    const quotedLen = seed.split("\n").filter((l) => l.startsWith(">")).join("\n").length;
    expect(quotedLen).toBeGreaterThanOrEqual(ASK_CHAT_ANSWER_MIN);
  });

  test("everything oversized at once still fits", () => {
    const seed = buildAskChatSeed({
      wikiName: "w".repeat(500),
      question: "q".repeat(50_000),
      answer: "a".repeat(50_000),
      citations: Array.from({ length: 20 }, (_, i) => ({ pageName: `P${i} ` + "x".repeat(300) })),
    });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
  });

  test("a non-string citation field can't throw out of the pure builder", () => {
    const seed = buildAskChatSeed({
      ...base,
      citations: [{ pageName: 123 }, { title: null }, { pageName: "Real Page" }] as never,
    });
    expect(seed).toContain("Sources cited by the wiki: Real Page");
  });
});

/**
 * `buildDirectChatSeed` — the seed for a question escalated WITHOUT asking the
 * wiki first ("New chat"). No answer to quote, so it is a separate builder rather
 * than the answer builder fed an empty string.
 */
describe("buildDirectChatSeed", () => {
  const base = { wikiName: "mimir", question: "How does the gardener cluster summaries?" };

  test("the declined seed is bounded like every other", () => {
    const seed = buildDirectChatSeed({
      wikiName: "w".repeat(500),
      question: "q".repeat(200_000),
      webSearch: true,
      declineReason: "no_hits",
    });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
  });

  test("the WHOLE seed is bounded, however huge the inputs", () => {
    const seed = buildDirectChatSeed({
      wikiName: "w".repeat(500),
      question: "q".repeat(200_000),
      webSearch: true,
    });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
    expect(seed).toContain("(question truncated)");
  });

  test("a blank/absent question degrades instead of throwing", () => {
    expect(buildDirectChatSeed({ wikiName: "", question: "   ", webSearch: false })).toContain(
      "knowledge",
    );
    expect(
      buildDirectChatSeed({ wikiName: 5, question: null, webSearch: true } as never),
    ).toBeString();
  });
});

/**
 * `buildArticleChatSeed` — the "💬 Discuss" button on an open article. Same
 * bracketed-provenance / capability-conditioning rules as the direct seed, plus
 * the one thing this mode exists for: the article's wiki-relative PATH, which is
 * what lets the bot pull the real page instead of re-searching for its title.
 */
describe("buildArticleChatSeed", () => {
  const base = {
    wikiName: "mimir",
    pageTitle: "Wiki gardener",
    pagePath: "projects/muninn/wiki-gardener.md",
    question: "Why does the cluster cap starve fresh arrivals?",
  };

  test("the WHOLE seed is bounded, however huge the inputs", () => {
    const seed = buildArticleChatSeed({
      wikiName: "w".repeat(500),
      pageTitle: "t".repeat(5000),
      pagePath: "p".repeat(5000),
      description: "d".repeat(50_000),
      question: "q".repeat(200_000),
      webSearch: true,
    });
    expect(seed.length).toBeLessThanOrEqual(ASK_CHAT_SEED_MAX);
    expect(seed).toContain("(question truncated)");
  });

  test("blank/absent page fields degrade instead of throwing", () => {
    const seed = buildArticleChatSeed({
      wikiName: "", pageTitle: "", pagePath: "", question: "  ", webSearch: false,
    });
    expect(seed).toContain("knowledge");
    expect(
      buildArticleChatSeed({ wikiName: 5, pageTitle: null, pagePath: 7, question: null, webSearch: true } as never),
    ).toBeString();
  });
});

/**
 * The article thread's IDENTITY tag.
 *
 * An article thread is looked up by NAME, and a name is a lossy key: mimir +
 * jarvis carry 13 colliding title groups over 30 pages, two wikis owned by one
 * bot collide with each other (`repos/huginn.md` vs `entities/Huginn.md`), and an
 * ordinary `/topic` chat thread can hold the name outright. The description
 * carries `(<wiki>:<relPath>)` so the route can tell "this article's thread" from
 * "some thread that happens to have the same name" — without a schema migration.
 */
describe("article thread description tag", () => {
  const built = buildArticleThreadDescription({
    wikiName: "mimir",
    pageTitle: "Wiki gardener",
    relPath: "projects/muninn/wiki-gardener.md",
  });

  test("reads as prose AND round-trips as a tag", () => {
    expect(built).toBe(
      'Discussion of the wiki article "Wiki gardener" (mimir:projects/muninn/wiki-gardener.md)',
    );
    expect(parseArticleThreadTag(built)).toEqual({
      wiki: "mimir",
      relPath: "projects/muninn/wiki-gardener.md",
    });
    expect(articleThreadTagMatches(built, "mimir", "projects/muninn/wiki-gardener.md")).toBe(true);
  });

  test("the same TITLE on a different page (or in another wiki) does not match", () => {
    // The live collisions this exists for.
    expect(articleThreadTagMatches(built, "mimir", "repos/huginn.md")).toBe(false);
    expect(articleThreadTagMatches(built, "jarvis", "projects/muninn/wiki-gardener.md"))
      .toBe(false);
    // …while the wiki name itself matches case-insensitively, as the registry does.
    expect(articleThreadTagMatches(built, "MIMIR", "projects/muninn/wiki-gardener.md"))
      .toBe(true);
  });

  test("anything that is NOT an article tag reads as no match", () => {
    // A plain `/topic` thread, the direct/escalate descriptions, a pre-tag article
    // thread, an empty description: each means "not provably this article's",
    // which is the safe answer (start a new thread, never cross-seed).
    for (const description of [
      undefined,
      null,
      "",
      "   ",
      "Started from the mimir wiki",
      "Continued from the mimir wiki Ask tab",
      'Discussion of the wiki article "Wiki gardener" (mimir)',
      "Discussion of the wiki article without a tag",
    ]) {
      expect(parseArticleThreadTag(description)).toBeNull();
      expect(articleThreadTagMatches(description, "mimir", "projects/muninn/wiki-gardener.md"))
        .toBe(false);
    }
  });

  test("a hostile or awkward title cannot shadow the tag", () => {
    // Parsing anchors on the LAST `" (`, so quotes and parentheses in the title —
    // including a planted fake tag — are just characters.
    const evil = buildArticleThreadDescription({
      wikiName: "mimir",
      pageTitle: 'Sneaky" (mimir:other/page.md) — really',
      relPath: "real/page.md",
    });
    expect(articleThreadTagMatches(evil, "mimir", "real/page.md")).toBe(true);
    expect(articleThreadTagMatches(evil, "mimir", "other/page.md")).toBe(false);
    // A relPath carrying its own `)` or `:` still round-trips (the split is on the
    // FIRST colon and the tail is read to the final `)`).
    const odd = buildArticleThreadDescription({
      wikiName: "mimir",
      pageTitle: "Odd",
      relPath: "notes/plan (draft): v2.md",
    });
    expect(articleThreadTagMatches(odd, "mimir", "notes/plan (draft): v2.md")).toBe(true);
  });
});

/**
 * The class check at round 3: the decline verdict has to survive five hops
 * (assessCoverage → the wire → askDeclineReason → the persisted turn → the
 * consumers), and rounds 1–3 each lost it at a different one. These drive the
 * ENUMERATION rather than one more value, so a fourth reason fails loudly here.
 */
describe("buildDirectChatSeed — every decline reason, not just the two that existed", () => {
  const seed = (declineReason?: (typeof DECLINE_REASONS)[number]) =>
    buildDirectChatSeed({ question: "hva er 25%-regelen?", wikiName: "nav", webSearch: true, declineReason });

  test("an unreachable Ask must NOT tell the bot the index was searched", () => {
    // Nothing ran. Asserting "already been searched … had nothing solid" is the
    // same empty-corpus lie this PR exists to remove, on the button the decline
    // bar renders.
    const text = seed("unreachable");
    expect(text).not.toMatch(/already been searched/i);
    expect(text).not.toMatch(/nothing solid/i);
  });

  test("the two verdicts where the index DID run keep the clause", () => {
    for (const reason of ["no_hits", "low_confidence"] as const) {
      expect(seed(reason)).toMatch(/already been searched/i);
    }
  });

  test("only the reasons where the index RAN may claim it was searched", () => {
    // The previous form asserted non-empty + contains-the-question, which stayed
    // green while a fourth reason carried the "already been searched" lie.
    const ran = new Set(["no_hits", "low_confidence"]);
    for (const reason of DECLINE_REASONS) {
      const text = seed(reason);
      expect(text).toContain("hva er 25%-regelen?");
      expect(/already been searched/i.test(text)).toBe(ran.has(reason));
    }
  });

  test("an unknown reason does not claim the index was searched", () => {
    // The `never` arm's RUNTIME behaviour: it returned the reason string, which
    // is truthy, so an unclassified value took the searched-already branch.
    expect(seed("from_the_future" as never)).not.toMatch(/already been searched/i);
  });
});
