/**
 * The links in a YouTube description, classified — pure and import-free.
 *
 * A description holds two kinds of link: the sources a video names, and the
 * creator's own promo (funnels, shorteners, social profiles). Measured on the
 * reference description (`Q876SRB_-1M`): 9 URLs, 2 sources, 7 promo. The
 * classifier gives every URL exactly ONE class, first rule wins:
 *
 *   social → creator → source (block) → repo → candidate
 *
 * Promo is decided before block membership, so a source block never promotes
 * a funnel or a profile. A `source` URL reaches the stored `## Links` section
 * by rule, whatever the model picks; a `repo` or `candidate` URL only when the
 * model picks its id; `creator` and `social` URLs are never stored, only counted.
 *
 * The rules were checked against the URL and heading shapes of 30 sampled
 * descriptions before they were coded (plan D17); the shapes that changed the
 * table are listed in the PR that added this file. Every rule has an invented
 * fixture in `description-links.test.ts` — the samples stay out of this repo.
 *
 * Pure: its one import is `normalizeDestinationUrl`, itself pure, which the
 * dedup keys on.
 */

import { normalizeDestinationUrl } from "../summaries/destination-url.ts";

export type DescriptionLinkClass = "social" | "creator" | "source" | "repo" | "candidate";

export interface DescriptionLink {
  readonly url: string;
  readonly cls: DescriptionLinkClass;
  /** 0-based line index in the description. */
  readonly line: number;
  /** The entry's title, from its own line or the line above (never empty). */
  readonly title: string;
  /** A trailing parenthetical split off the title, or "". */
  readonly attribution: string;
  /** The prompt hint for a candidate: `uploader's own site` or `repeated host`. */
  readonly hint?: string;
}

/** Hosts that are never the uploader's own funnel, whatever the uploader is called. */
const CONTENT_HOSTS = new Set([
  "anthropic.com",
  "claude.com",
  "claude.dev",
  "claude.ai",
  "openai.com",
  "github.com",
  "arxiv.org",
  "huggingface.co",
]);

/** Link shorteners: nothing about the target can be read off the URL. */
const SHORTENER_HOSTS = new Set([
  "bit.ly",
  "t.ly",
  "tinyurl.com",
  "buff.ly",
  // D17 survey additions: affiliate and sponsor shorteners seen in the sample.
  "amzn.to",
  "goo.gle",
  "goo.gl",
  "hubs.li",
  "ow.ly",
  "lnkd.in",
  "geni.us",
  "jb.gg",
]);

/** First labels that mark a funnel subdomain on the uploader's own domain. */
const FUNNEL_LABELS = new Set(["c", "go", "link", "l", "join", "get"]);

/** Hosts whose path is a profile when it is ONE segment (plus an optional tab). */
const ONE_SEGMENT_PROFILE_HOSTS = new Set([
  "x.com",
  "twitter.com",
  "instagram.com",
  "tiktok.com",
  "facebook.com",
  "threads.net",
  // D17: Threads serves profiles on threads.com now.
  "threads.com",
  // D17: a Twitch channel is a profile page.
  "twitch.tv",
]);

const PROFILE_TABS = new Set(["about", "videos", "featured"]);

/** First path segments that are a post or a feature on a one-segment host, never a profile. */
const NON_PROFILE_FIRST_SEGMENTS = new Set(["watch", "share", "story.php", "permalink.php", "photo.php", "hashtag", "search"]);

/** A LinkedIn `/in/<x>/…` or `/company/<x>/…` tail that is a feed of posts, not the profile. */
const LINKEDIN_POST_TABS = new Set(["posts", "recent-activity", "activity"]);

/** Any URL on these hosts is promo: community, membership and link-in-bio pages. */
const ANY_URL_SOCIAL_HOSTS = new Set([
  "patreon.com",
  "discord.gg",
  "linktr.ee",
  // D17: paid-community platforms, seen only as the creator's own funnels.
  "skool.com",
  "whop.com",
]);

/** The host without `www.` / `m.`, lowercased — what the host rules compare. */
export function bareHost(host: string): string {
  return host.toLowerCase().replace(/^(?:www\d?|m|mobile)\./, "");
}

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function pathSegments(url: URL): string[] {
  return url.pathname.split("/").filter((s) => s !== "");
}

/** Rule 1: a profile, home, community or channel page on a social host. */
export function isSocialUrl(url: URL): boolean {
  const host = bareHost(url.hostname);
  const segs = pathSegments(url);
  for (const h of ANY_URL_SOCIAL_HOSTS) if (hostIs(host, h)) return true;
  if (host === "discord.com" && segs[0] === "invite") return true;
  if (ONE_SEGMENT_PROFILE_HOSTS.has(host)) {
    if (segs.length === 0) return false;
    if (host === "tiktok.com" && !segs[0]!.startsWith("@")) return false;
    if (NON_PROFILE_FIRST_SEGMENTS.has(segs[0]!.toLowerCase())) return false;
    if (segs.length === 1) return true;
    return segs.length === 2 && PROFILE_TABS.has(segs[1]!.toLowerCase());
  }
  if (host === "linkedin.com") {
    if (segs[0] !== "in" && segs[0] !== "company") return false;
    return segs.length === 2 || (segs.length === 3 && !LINKEDIN_POST_TABS.has(segs[2]!.toLowerCase()));
  }
  // D17: a Substack profile (`substack.com/@user`).
  if (host === "substack.com") return segs.length === 1 && segs[0]!.startsWith("@");
  // D17: a podcast's show page is its home, not an episode.
  if (host === "open.spotify.com") return segs[0] === "show";
  if (host === "youtube.com") {
    const first = segs[0] ?? "";
    return first.startsWith("@") || first === "channel" || first === "c" || first === "user" || first === "playlist";
  }
  return false;
}

/** Name parts too generic to be the uploader's domain (`Pat - Podcast` must not claim `podcasts.apple.com`). */
const GENERIC_NAME_PARTS = new Set(["podcast", "podcasts", "official", "clips", "channel", "tv", "news", "show", "ai", "tech", "media", "studio"]);

export interface UploaderKeys {
  /** The whole name, normalized; matched inside a host label when ≥5 chars, exactly otherwise. */
  readonly whole: string | null;
  /** Each part of a `Name | Topic` / `Name - Brand` name; matched against a whole host label only. */
  readonly parts: string[];
}

/** The uploader name as host-label keys. Keys under 3 chars are dropped. */
export function uploaderKeys(uploader: string): UploaderKeys {
  const norm = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
  const w = norm(uploader);
  const whole = w.length >= 3 ? w : null;
  const parts = new Set<string>();
  for (const part of uploader.split(/\s[|\-–—·]\s|\|/)) {
    const k = norm(part);
    if (k.length >= 3 && k !== whole && !GENERIC_NAME_PARTS.has(k)) parts.add(k);
  }
  return { whole, parts: [...parts] };
}

function hostMatchesUploader(host: string, keys: UploaderKeys): boolean {
  const labels = host.split(".").slice(0, -1);
  const { whole, parts } = keys;
  return labels.some(
    (label) => parts.includes(label) || (whole !== null && (label === whole || (whole.length >= 5 && label.includes(whole)))),
  );
}

function isContentHost(host: string): boolean {
  for (const h of CONTENT_HOSTS) if (hostIs(host, h)) return true;
  return false;
}

/** Whether `hostname` is a known link shortener. Shared with the text links' resolver (`src/summaries/text-links-run.ts`). */
export function isShortenerHost(hostname: string): boolean {
  return SHORTENER_HOSTS.has(bareHost(hostname));
}

/** First path segments on github.com that are not an owner. */
const GITHUB_NOT_OWNERS = new Set([
  "about", "apps", "collections", "customer-stories", "enterprise", "events", "explore", "features",
  "issues", "login", "marketplace", "new", "notifications", "orgs", "pricing", "pulls", "search",
  "security", "settings", "site", "sponsors", "topics", "trending",
]);

const GITHUB_NAME_RE = /^[A-Za-z0-9_.-]+$/;

/**
 * `{owner, repo}` for a github.com URL inside a repo (any page in it), or null.
 * The ONE rule for "is it a GitHub repo": `isRepoUrl` and the repo-line lookup
 * (`src/summaries/github-repo.ts`) both read it.
 */
export function githubRepoOf(url: string | URL): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return null;
  }
  if (bareHost(parsed.hostname) !== "github.com") return null;
  const [owner, rawRepo] = pathSegments(parsed);
  if (!owner || !rawRepo || GITHUB_NOT_OWNERS.has(owner.toLowerCase())) return null;
  const repo = rawRepo.replace(/\.git$/i, "");
  return GITHUB_NAME_RE.test(owner) && GITHUB_NAME_RE.test(repo) && repo !== "." && repo !== ".." ? { owner, repo } : null;
}

/**
 * A section line's icon, ONE rule for the description and the text links: `📦`
 * for a `repo`-class link that is a GitHub repo root or a gist, Hugging Face or
 * arXiv page; `📄` for everything else, a pull request, issue, file or tree page
 * inside a repo included. A default-branch `/tree/<branch>` line turns `📦`
 * only when the repo lookup confirms the branch (`withRepoDetails`).
 */
export function linkLineIcon(url: string, cls: DescriptionLinkClass): "📦" | "📄" {
  if (cls !== "repo") return "📄";
  if (githubRepoOf(url) === null) return "📦";
  return pathSegments(new URL(url)).length === 2 ? "📦" : "📄";
}

/** Rule 4: a code or paper host. Shared with the text classifier (`src/summaries/text-links.ts`). */
export function isRepoUrl(url: URL): boolean {
  const host = bareHost(url.hostname);
  if (host === "github.com") return githubRepoOf(url) !== null;
  return host === "gist.github.com" || hostIs(host, "huggingface.co") || hostIs(host, "arxiv.org");
}

// --- URL extraction --------------------------------------------------------

export const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
const TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "'", '"', "”", "’", "»", "*", "。", "，", "、", "！", "？", "：", "；"]);
/** Closers stripped only when unbalanced, with their openers. */
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "）": "（", "」": "「", "』": "『", "】": "【", "〉": "〈", "》": "《" };
/** One trailing emoji code point (with skin tones, joiners, VS16): a pointer after a URL, never part of it. */
const EMOJI_CODE_POINT_RE = /^[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍️⃣]$/u;
const OPENERS = new Set(Object.values(CLOSERS));

/** Where the run of emoji code points ending at `end` starts (`end` when there is none). */
function trailingEmojiStart(s: string, end: number): number {
  let e = end;
  while (e > 0) {
    let start = e - 1;
    const lo = s.charCodeAt(start);
    if (lo >= 0xdc00 && lo <= 0xdfff && start > 0) {
      const hi = s.charCodeAt(start - 1);
      if (hi >= 0xd800 && hi <= 0xdbff) start--;
    }
    if (!EMOJI_CODE_POINT_RE.test(s.slice(start, e))) break;
    e = start;
  }
  return e;
}

/**
 * The URL out of one raw match: trailing `.,;:!?` (and closing quotes,
 * full-width punctuation and emoji) stripped, and a closing `)` (or `]`, `）`,
 * `」`…) stripped only when it is unbalanced, so `Foo_(bar)` keeps its own
 * parentheses and `(see https://a.b/c)` loses the prose one.
 *
 * Linear (F60): the end moves left one strip at a time, the emoji run is read
 * code point by code point, and the bracket counts are taken once (no strip
 * removes an opener; a closer strip lowers its own count). A `[…]+$` regex
 * and a recount per strip were cubic on a URL followed by an emoji run and
 * quadratic on a run of closing brackets.
 */
export function trimUrl(raw: string): string {
  let end = raw.length;
  let counts: Map<string, number> | null = null;
  const countOf = (ch: string): number => {
    if (!counts) {
      counts = new Map();
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i]!;
        if (c in CLOSERS || OPENERS.has(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
      }
    }
    return counts.get(ch) ?? 0;
  };
  for (;;) {
    const emojiStart = trailingEmojiStart(raw, end);
    if (emojiStart < end) {
      end = emojiStart;
      continue;
    }
    if (end === 0) return "";
    const last = raw[end - 1]!;
    if (TRAILING_PUNCT.has(last)) {
      end--;
      continue;
    }
    const opener = CLOSERS[last];
    if (opener !== undefined && countOf(last) > countOf(opener)) {
      counts!.set(last, countOf(last) - 1);
      end--;
      continue;
    }
    return raw.slice(0, end);
  }
}

/** `[text](https://…` — a markdown link; the href is trimmed like any URL. */
const MD_LINK_RE = /\[([^\[\]\n]*)\]\((https?:\/\/[^\s<>"'`]+)/g;

export interface LineUrl {
  readonly url: string;
  readonly index: number;
  /** A markdown link's text, when the URL is the href of `[text](url)`. */
  readonly linkText?: string;
}

/** Every URL on one line, with its offset — in order. A markdown link counts once, as its href. */
export function extractLineUrls(line: string): LineUrl[] {
  const out: LineUrl[] = [];
  const spans: Array<[number, number]> = [];
  for (const m of line.matchAll(MD_LINK_RE)) {
    const url = trimUrl(m[2]!);
    if (url.length <= "https://".length) continue;
    const hrefAt = m.index + m[0].length - m[2]!.length;
    spans.push([m.index, hrefAt + url.length]);
    out.push({ url, index: hrefAt, linkText: m[1]! });
  }
  for (const m of line.matchAll(URL_RE)) {
    if (spans.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const url = trimUrl(m[0]);
    if (url.length > "https://".length) out.push({ url, index: m.index });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * The dedup key: the normalized destination, else the URL itself. GitHub owner
 * and repo names are case-insensitive, so on github.com those two segments are
 * lowercased (`NirDiamant/X` and `nirdiamant/X` are one repo).
 */
export function linkKey(url: string): string {
  const key = normalizeDestinationUrl(url) ?? url;
  const m = /^(https:\/\/github\.com\/)([^/?#]+)(\/[^/?#]+)?/i.exec(key);
  return m ? `${m[1]}${m[2]!.toLowerCase()}${(m[3] ?? "").toLowerCase()}${key.slice(m[0].length)}` : key;
}

function hasUrl(line: string): boolean {
  return /https?:\/\//.test(line);
}

// --- headings and source blocks --------------------------------------------

/** The line's words: emoji and punctuation stripped, whitespace collapsed. */
function headingText(line: string): string {
  return line
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words that start a source block. Neither a bare *links* nor *resources* does. */
const SOURCE_HEADING_RE = /\b(?:mentioned|references|sources|further reading|papers|links in this video)\b/i;

/**
 * A singular word starts a block only as the WHOLE heading (`Source:`,
 * `📄 Paper:`): «white paper», «music source» and «data source» name promo.
 */
const SINGULAR_HEADING_RE = /^(?:source|reference|paper)$/i;

function isSourceHeadingText(text: string): boolean {
  return SOURCE_HEADING_RE.test(text) || SINGULAR_HEADING_RE.test(text);
}

/**
 * The phrases after which a trailing pointer (`👇`) reads as the heading's
 * colon — the whole heading text, never a keyword inside a longer line: «Grab
 * the cheat sheet I mentioned 👇» is a call to action, not a heading.
 */
const POINTER_HEADING_RE =
  /^(?:links mentioned(?: in (?:this|the) video)?|mentioned in (?:this|the) video|links in this video|sources|references|papers|further reading)(?:(?: and)? (?:sources|references|papers|further reading))?$/i;

/** Down-pointing emoji and arrows: «the links are below», nothing more. */
const POINTER_CHARS = "👇⬇↓⤵🔽⏬";
const POINTER_ONLY_RE = new RegExp(`^[${POINTER_CHARS}\\u{1F3FB}-\\u{1F3FF}\\ufe0f\\s]+$`, "u");
const TRAILING_POINTER_RE = new RegExp(`[${POINTER_CHARS}][\\u{1F3FB}-\\u{1F3FF}\\ufe0f\\s]*$`, "u");

/** A line of nothing but pointer emoji (`👇👇👇`). */
function isPointerLine(line: string): boolean {
  return POINTER_ONLY_RE.test(line.trim());
}

/**
 * The next line that is neither blank nor a pointer line — the heading
 * lookahead's rule, where `👇👇👇` under a heading reads as a blank line.
 */
function nextNonBlank(lines: readonly string[], from: number): number {
  for (let j = from; j < lines.length; j++) if (lines[j]!.trim() !== "" && !isPointerLine(lines[j]!)) return j;
  return -1;
}

/** The next non-blank line, a pointer line included — the block's own rule after its first URL. */
function nextNonEmpty(lines: readonly string[], from: number): number {
  for (let j = from; j < lines.length; j++) if (lines[j]!.trim() !== "") return j;
  return -1;
}

/** A line of nothing but rule characters (`━━━`, `___`, `===`, `---`, `▬▬▬`) — not dots, not emoji. */
const SEPARATOR_RE = /^[\u2500-\u257f\u25ac\u23af_=\-*~—–‐‒―]{3,}$/u;

function isSeparatorLine(line: string): boolean {
  return SEPARATOR_RE.test(line.replace(/\s+/g, ""));
}

/**
 * A heading line: no URL, at most 60 characters once emoji and punctuation are
 * stripped, and either all caps or ending with `:`. A `:` line is a heading
 * only when the next non-blank line has no URL — otherwise it is the title line
 * of a two-line entry — UNLESS its words name a source block (D17: «Today's
 * Sources :» sits directly over its first URL).
 */
export function isHeadingLine(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (hasUrl(line)) return false;
  const text = headingText(line);
  if (text === "" || text.length > 60 || !/\p{L}/u.test(text)) return false;
  // A trailing pointer says what a `:` does, but only after a source phrase
  // («Sources: 👇», «Links mentioned in this video 👇»). Any other trailing
  // decoration means the line does not end with `:`.
  const trimmed = line.trim();
  const colon = trimmed.endsWith(":") || (TRAILING_POINTER_RE.test(trimmed) && POINTER_HEADING_RE.test(text));
  const allCaps = text === text.toUpperCase() && /\p{Lu}/u.test(text);
  if (colon) {
    const j = nextNonBlank(lines, i + 1);
    const nextHasUrl = j >= 0 && hasUrl(lines[j]!);
    if (!nextHasUrl) return true;
    return isSourceHeadingText(text);
  }
  return allCaps;
}

/** Whether line `i` starts a source block. */
function startsSourceBlock(lines: readonly string[], i: number): boolean {
  return isHeadingLine(lines, i) && isSourceHeadingText(headingText(lines[i]!));
}

const BULLET_RE = /^\s*[•\-*·▪►‣◦]\s*/;
const NUMBER_RE = /^\s*\d+[.)]\s+/;
const BARE_URL_LINE_RE = /^\s*https?:\/\/\S+\s*$/;

/** How one block entry is written — what a blank line must be followed by to continue the block. */
type EntryShape = "bullet" | "number" | "bare" | "title-over-url" | "inline";

/**
 * The shape of the entry that starts at line `j` (a non-blank line). A bullet or
 * numbered title line directly over a line that leads with its URL is a
 * title-over-URL entry: the marker is decoration, the shape is the two lines.
 */
function entryShapeAt(lines: readonly string[], j: number): EntryShape | null {
  const line = lines[j]!;
  const below = j + 1 < lines.length ? lines[j + 1]! : "";
  if (
    (BULLET_RE.test(line) || NUMBER_RE.test(line)) &&
    !hasUrl(line) &&
    urlLeadsLine(below) &&
    !BULLET_RE.test(below) &&
    !NUMBER_RE.test(below)
  ) {
    return "title-over-url";
  }
  if (BULLET_RE.test(line)) return "bullet";
  if (NUMBER_RE.test(line)) return "number";
  if (BARE_URL_LINE_RE.test(line)) return "bare";
  if (!hasUrl(line)) return j + 1 < lines.length && hasUrl(lines[j + 1]!) ? "title-over-url" : null;
  return "inline";
}

/** Whether line `i` leads with its first URL: nothing but decoration (or a bare label) before it. */
function urlLeadsLine(line: string): boolean {
  const m = /https?:\/\//.exec(line);
  if (!m) return false;
  const before = cleanTitle(line.slice(0, m.index));
  return before === "" || GENERIC_LABEL_RE.test(before);
}

/**
 * Whether a URL-less line keeps an open block open: a bullet or numbered entry,
 * or the title line of a two-line entry (the next line leads with its URL).
 * Any other non-blank line is prose, and prose ends the block.
 */
function continuesBlock(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (BULLET_RE.test(line) || NUMBER_RE.test(line)) return true;
  return i + 1 < lines.length && urlLeadsLine(lines[i + 1]!);
}

/**
 * The 0-based line indexes inside source blocks.
 *
 * A block starts at a source heading. Blank lines before its first URL line are
 * skipped. It ends at the next heading line, at a separator line, at a prose
 * line — a non-blank line with no URL that is neither a bullet, a number nor
 * the title line over a URL; this holds before the block's first URL too — or
 * at a blank line, unless the blank separates two entries written the same
 * way: the next non-blank line starts an entry of the SAME shape as the block's
 * first entry (bullet, number, bare URL line, or a title line over its URL).
 * One-line `Title: URL` entries never continue across a blank line. (D17: the
 * reviewed table continued on ANY bullet, number or URL line, so a sponsor
 * line one blank line under a source block became a source.)
 */
export function sourceBlockLines(lines: readonly string[]): Set<number> {
  const inBlock = new Set<number>();
  let open = false;
  let firstShape: EntryShape | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isHeadingLine(lines, i)) {
      open = startsSourceBlock(lines, i);
      firstShape = null;
      continue;
    }
    if (!open) continue;
    if (isSeparatorLine(line)) {
      open = false;
      continue;
    }
    // Before the first URL a pointer line reads as a blank line; after it, a
    // pointer line is prose and ends the block, like any other.
    if (line.trim() === "" || (firstShape === null && isPointerLine(line))) {
      if (firstShape === null) continue;
      const j = nextNonEmpty(lines, i + 1);
      const next = j < 0 || isPointerLine(lines[j]!) ? null : entryShapeAt(lines, j);
      if (next === null || next === "inline" || next !== firstShape) open = false;
      continue;
    }
    if (isPointerLine(line)) {
      open = false;
      continue;
    }
    if (!hasUrl(line) && !continuesBlock(lines, i)) {
      open = false;
      continue;
    }
    if (firstShape === null && hasUrl(line)) {
      const prev = i > 0 ? lines[i - 1]! : "";
      const shape = entryShapeAt(lines, i);
      firstShape =
        shape === "bare" && prev.trim() !== "" && !hasUrl(prev) && !isHeadingLine(lines, i - 1) ? "title-over-url" : shape;
    }
    inBlock.add(i);
  }
  return inBlock;
}

// --- titles ----------------------------------------------------------------

/** Emoji, arrows, bullets and their joiners — what decorates an entry, never its words. */
const DECOR = "\\s\\p{Extended_Pictographic}\\u{1F1E6}-\\u{1F1FF}\\u{1F3FB}-\\u{1F3FF}\\u200d\\ufe0f\\u20e3•\\-*·▪►‣◦→➡⇒⟶>»|=–—";
const LEAD_JUNK_RE = new RegExp(`^[${DECOR}]+`, "u");
const TRAIL_JUNK_RE = new RegExp(`[${DECOR}:,]+$`, "u");
/** Labels that say "a link follows" and nothing about what it is (D17: «Links:» over a URL). */
const GENERIC_LABEL_RE = /^(?:links?|resources?|sources?|references?|website|web|site|here|link below|check it out)$/i;

/** A list number (1–2 digits); `2024.` is a year and stays. */
const LEAD_NUMBER_RE = /^\d{1,2}[.)](?:\s+|$)/;

function cleanTitle(text: string): string {
  return text
    .replace(LEAD_JUNK_RE, "")
    .replace(LEAD_NUMBER_RE, "")
    .replace(TRAIL_JUNK_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Quote pairs, and the quote characters a wrapped title may not hold inside. */
const QUOTE_PAIRS: Array<[string, string, RegExp]> = [
  ['"', '"', /["“”]/],
  ["“", "”", /["“”]/],
  ["'", "'", /['‘’]/],
  ["‘", "’", /['‘’]/],
  ["«", "»", /[«»]/],
];

/**
 * A title written as `"Title" (` before its URL: the open paren goes, and the
 * quotes when ONE pair wraps the whole title (`"Foo" and "Bar"` keeps its own).
 */
function unwrapTitle(title: string): string {
  const t = title.replace(/\s*[(（]$/, "").trim();
  for (const [open, close, inner] of QUOTE_PAIRS) {
    if (t.length > 2 && t.startsWith(open) && t.endsWith(close) && !inner.test(t.slice(1, -1))) return t.slice(1, -1).trim();
  }
  return t;
}

function splitAttribution(title: string): { title: string; attribution: string } {
  const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(title);
  if (!m) return { title, attribution: "" };
  return { title: m[1]!.trim(), attribution: m[2]!.trim() };
}

/** A lead-in that names the URL after it: it ends in ` — `, `: ` or ` - `. */
const LEAD_IN_END_RE = /(?:\s—|:|\s-)\s+$/u;

/**
 * The title a text capture gives a bare URL from the words before it on its
 * line (`6. Building Agents — https://…` → `Building Agents`), cleaned like a
 * description title; "" when those words do not end in a separator or are only
 * a generic label (`Links:`).
 */
export function leadInTitle(before: string): string {
  if (!LEAD_IN_END_RE.test(before)) return "";
  const title = unwrapTitle(cleanTitle(before));
  return GENERIC_LABEL_RE.test(title) ? "" : title.slice(0, TITLE_MAX);
}

/** `host/path`, the fallback title. */
export function hostAndPath(url: string): string {
  try {
    const u = new URL(url);
    return `${bareHost(u.hostname)}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url;
  }
}

const TITLE_MAX = 200;

/** A lead-in that runs on into the link text («Read the [write-up](…)»). */
const RUN_ON_END_RE = /\b(?:the|a|an|my|our|your|this|his|her|their)$/i;

/**
 * A markdown link's title from the words before it and its text. Two or more
 * words before a short (1–2 word) link text name the entry, and the text is a
 * format word («Attention Is All You Need [PDF](…)»); a longer text is a title
 * of its own («To start reading: [Entry 1: What it means](…)»). One word before
 * joins the text («My [Website](…)», «Camera: [Sony A7iii](…)»); none leaves
 * the text alone, its parenthetical included («[X (Twitter)](…)»). `split`
 * says whether a trailing parenthetical is an attribution — only on words
 * outside the link.
 */
function linkTitle(before: string, linked: string): { title: string; split: boolean } {
  const lead = unwrapTitle(cleanTitle(before));
  const words = lead === "" || GENERIC_LABEL_RE.test(lead) ? 0 : lead.split(" ").length;
  const linkedWords = linked === "" ? 0 : linked.split(" ").length;
  if (words >= 2 && linkedWords >= 3) return { title: linked, split: false };
  if (words >= 2 && !RUN_ON_END_RE.test(lead)) return { title: lead, split: true };
  if (words >= 1) return { title: linked === "" ? lead : `${lead} ${linked}`, split: false };
  return { title: GENERIC_LABEL_RE.test(linked) ? "" : linked, split: false };
}

function titleFor(lines: readonly string[], i: number, found: LineUrl): { title: string; attribution: string } {
  const { url, index, linkText } = found;
  const line = lines[i]!;
  const before = line
    .slice(0, linkText === undefined ? index : line.lastIndexOf("[", index))
    .replace(MD_LINK_RE, " ")
    .replace(URL_RE, " ");
  let title: string;
  let split = true;
  if (linkText === undefined) title = unwrapTitle(cleanTitle(before));
  else ({ title, split } = linkTitle(before, cleanTitle(linkText.replace(URL_RE, " "))));
  if (title === "" || GENERIC_LABEL_RE.test(title)) {
    split = true;
    const prev = i > 0 ? lines[i - 1]! : "";
    const prevTitle = cleanTitle(prev);
    title =
      prev.trim() !== "" && !hasUrl(prev) && !isHeadingLine(lines, i - 1) && prevTitle !== "" && !GENERIC_LABEL_RE.test(prevTitle)
        ? prevTitle
        : "";
  }
  const cut = title === "" ? { title: hostAndPath(url), attribution: "" } : split ? splitAttribution(title) : { title, attribution: "" };
  return { title: cut.title.slice(0, TITLE_MAX), attribution: cut.attribution.slice(0, TITLE_MAX) };
}

// --- the classifier --------------------------------------------------------

/**
 * Words that mark an entry as promo whatever block it sits in: a sponsor, a
 * discount, an affiliate link, a lead magnet, or the creator's own channels.
 * Kept tight — a cue demotes a block entry to `candidate` (the model can still
 * pick it), it never drops one. Not `template`: it demoted a real source
 * («chat template backdoors») in the 48-description sweep.
 */
const PROMO_CUE_RE =
  /\b(?:sponsor(?:ed|s)?|discount|deal|promo|coupon|use code|affiliate|follow me|subscribe|join my|my course|newsletter|free|cheat sheet|download|grab)\b|\d+\s*% off\b/i;

/** Whether the entry around the URL on line `i` — its own line, and its title line above when the URL leads its line — carries a promo cue. */
function entryHasPromoCue(lines: readonly string[], i: number): boolean {
  const own = lines[i]!.replace(URL_RE, " ");
  const title = i > 0 && urlLeadsLine(lines[i]!) && !hasUrl(lines[i - 1]!) ? lines[i - 1]! : "";
  return PROMO_CUE_RE.test(own) || PROMO_CUE_RE.test(title);
}

/** Which class wins when one URL appears twice: a source anywhere makes it a source. */
const CLASS_RANK: Record<DescriptionLinkClass, number> = { source: 0, repo: 1, candidate: 2, creator: 3, social: 4 };

/**
 * Every `http(s)` URL in `description`, each with exactly one class, in the
 * order of first appearance, deduplicated by normalized URL (`linkKey`) —
 * the first occurrence's spelling is kept.
 */
export function classifyDescriptionLinks(description: string, uploader: string): DescriptionLink[] {
  const lines = description.split(/\r?\n/);
  const block = sourceBlockLines(lines);
  const keys = uploaderKeys(uploader);
  const byUrl = new Map<string, { link: DescriptionLink; host: string }>();
  for (let i = 0; i < lines.length; i++) {
    for (const found of extractLineUrls(lines[i]!)) {
      const { url } = found;
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        continue;
      }
      const host = bareHost(parsed.hostname);
      let cls: DescriptionLinkClass;
      let hint: string | undefined;
      if (isSocialUrl(parsed)) cls = "social";
      else if (SHORTENER_HOSTS.has(host)) cls = "creator";
      else if (!isContentHost(host) && hostMatchesUploader(host, keys)) {
        if (FUNNEL_LABELS.has(parsed.hostname.toLowerCase().split(".")[0]!)) cls = "creator";
        else {
          cls = "candidate";
          hint = "uploader's own site";
        }
      } else if (block.has(i) && !entryHasPromoCue(lines, i)) cls = "source";
      else if (isRepoUrl(parsed)) cls = "repo";
      else cls = "candidate";
      const { title, attribution } = titleFor(lines, i, found);
      const link: DescriptionLink = { url, cls, line: i, title, attribution, ...(hint ? { hint } : {}) };
      const key = linkKey(url);
      const seen = byUrl.get(key);
      if (!seen) byUrl.set(key, { link, host });
      else if (CLASS_RANK[cls] < CLASS_RANK[seen.link.cls]) {
        // The first occurrence's URL, line and title; the better class.
        const first = seen.link;
        byUrl.set(key, { link: { ...link, url: first.url, line: first.line, title: first.title, attribution: first.attribution }, host: seen.host });
      }
    }
  }
  const all = [...byUrl.values()];
  const hostCount = new Map<string, number>();
  for (const { host } of all) hostCount.set(host, (hostCount.get(host) ?? 0) + 1);
  return all.map(({ link, host }) =>
    link.cls === "candidate" && link.hint === undefined && (hostCount.get(host) ?? 0) >= 2
      ? { ...link, hint: "repeated host" }
      : link,
  );
}

/** Whether a class is promo — never stored, only counted. */
export function isPromoClass(cls: DescriptionLinkClass): boolean {
  return cls === "creator" || cls === "social";
}

/** The source, repo and candidate links, numbered 1..n — the list the model picks from. */
export function linkCandidates(links: readonly DescriptionLink[]): Array<DescriptionLink & { id: number }> {
  return links.filter((l) => !isPromoClass(l.cls)).map((l, i) => ({ ...l, id: i + 1 }));
}

/** The description cap the prompt carries (D11). */
export const DESCRIPTION_PROMPT_MAX_CHARS = 5_000;
export const DESCRIPTION_TRUNCATION_NOTE = "[description truncated]";

/**
 * The description the prompt carries: creator and social links removed (a line
 * left with nothing but its promo URL is dropped whole), blank runs collapsed,
 * and capped at {@link DESCRIPTION_PROMPT_MAX_CHARS} at a line boundary (D11).
 */
export function descriptionForPrompt(description: string, links: readonly DescriptionLink[]): string {
  const promo = new Set(links.filter((l) => isPromoClass(l.cls)).map((l) => linkKey(l.url)));
  const kept: string[] = [];
  for (const line of description.split(/\r?\n/)) {
    const urls = extractLineUrls(line);
    const promoHere = urls.filter((u) => promo.has(linkKey(u.url)));
    if (promoHere.length === 0) {
      kept.push(line);
      continue;
    }
    if (promoHere.length === urls.length) continue;
    let stripped = line;
    for (const u of promoHere) stripped = stripped.split(u.url).join("");
    kept.push(stripped.replace(/\s+([,;])/g, "$1").replace(/[ \t]+$/, ""));
  }
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length <= DESCRIPTION_PROMPT_MAX_CHARS) return text;
  const room = DESCRIPTION_PROMPT_MAX_CHARS - DESCRIPTION_TRUNCATION_NOTE.length - 1;
  const cut = text.slice(0, room);
  const at = cut.lastIndexOf("\n");
  return `${(at > 0 ? cut.slice(0, at) : cut).trimEnd()}\n${DESCRIPTION_TRUNCATION_NOTE}`;
}
