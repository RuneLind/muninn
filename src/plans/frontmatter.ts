/**
 * The `/plans` board's one write into a plan PAGE: setting or clearing the
 * `priority:` line in its frontmatter.
 *
 * Four rules, all load-bearing:
 *
 *   1. **Fence-scoped, never a whole-file line upsert.** A `^priority:` replace
 *      over the whole file edits plan BODIES:
 *      `plans/mimir-plan-status-lifecycle.mdx` carries `plan_status:` at line 5
 *      (frontmatter) and again at line 145, inside a ```yaml example whose own
 *      `---` lines sit right beside it — mimir's `lint.sh` documents getting
 *      burned by exactly this shape.
 *   2. **The fence boundaries are the READER's**, byte for byte:
 *      `parseFrontmatter` (`src/wiki/store.ts`) opens on a line STARTING with
 *      `---` and closes at the first LATER line starting with `---`. Requiring
 *      the fences to be exactly `---` is a different rule, and every file the two
 *      rules disagree about is a file this corrupts or refuses to touch: a
 *      closing `--- ` (one trailing space) made the writer take body bytes for
 *      frontmatter — a body line reading `priority: …` was rewritten, and a clear
 *      DELETED it — while a loose OPENING fence made a file the board renders as
 *      a card permanently un-editable behind a 200. So both boundaries are
 *      derived here with `indexOf`/`startsWith` exactly as the reader draws them,
 *      and the produced bytes are CHECKED against that same rule before return.
 *   3. **A line upsert, never parse-and-reserialize.** `parseFrontmatter` has no
 *      writer, and a round trip through one would re-quote every hand-written
 *      `status_note` in the corpus. One line is replaced, inserted or deleted;
 *      every other byte is the file's own — with two measured caveats:
 *      `Bun.file().text()` strips a leading BOM, so a BOM'd file loses it on the
 *      first write (the caller hashes the same stripped text, so nothing goes
 *      stale — the byte is simply gone), and a multi-line YAML scalar whose
 *      continuation line begins `priority:` at column 0 is a shape
 *      `parseFrontmatter` ALSO mis-reads as a key, so this rewrites the line the
 *      reader would have read. Neither shape exists in mimir today.
 *   4. **Fail closed, and say so.** A fence this cannot read the boundaries of —
 *      no opening `---`, no closing one — is a REFUSAL (`{kind: "refused"}`, ⇒ a
 *      422), deliberately not the `noop` a caller would report as success.
 *
 * Key matching is `parseFrontmatter`'s own shape — the key at column 0 followed
 * immediately by `:` — so this writes exactly the line the board reads back.
 *
 * **CRLF:** the bytes are neither normalized nor rewritten. `source.ts`
 * normalizes only for PARSING and hashes as given; here the untouched lines keep
 * their own terminators (the split/join is on `\n`, so a `\r` rides along on the
 * line it belongs to) and an inserted line copies the opening fence's. So the
 * sha256 the caller returns is a hash of what is actually on disk.
 */

import type { PlanPriority, PlanStatus } from "./constants.ts";

const FENCE = "---";
/** `parseFrontmatter`'s key shape: name at column 0, colon immediately after. */
const PRIORITY_LINE = /^priority:/;
const PLAN_STATUS_LINE = /^plan_status:/;
const STATUS_DATE_LINE = /^status_date:/;

/**
 * The outcome of one priority edit. A REFUSAL is not a noop: the caller answers
 * 422 for the first and 200 for the second, because "nothing to do" and "this
 * file is not a shape I may write" are different sentences to a reader whose
 * click did nothing.
 */
export type PlanPriorityEdit =
  | { kind: "changed"; content: string }
  | { kind: "noop" }
  | { kind: "refused"; reason: string };

/**
 * Where `parseFrontmatter` draws the fence, in byte offsets over the RAW string.
 *
 * `openEnd` is the newline ending line 1; `closeNl` is the newline immediately
 * before the closing fence line. The frontmatter body is `(openEnd, closeNl)` —
 * empty when the two coincide, which is what `---\n---` looks like.
 */
function fenceBounds(content: string): { openEnd: number; closeNl: number } | null {
  if (!content.startsWith(FENCE)) return null;
  const openEnd = content.indexOf("\n");
  if (openEnd === -1) return null;
  // The reader's own expression, not a re-derivation: any line starting `---`.
  const closeNl = content.indexOf(`\n${FENCE}`, 3);
  if (closeNl === -1 || closeNl < openEnd) return null;
  return { openEnd, closeNl };
}

/** `parseFrontmatter`'s own scalar rule (`unquote` in `src/wiki/store.ts`):
 *  trim, then strip one matching pair of surrounding quotes. */
function unquoteScalar(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Set (or, with `null`, clear) a plan's frontmatter `priority`.
 *
 * A duplicate `priority:` inside one fence (a malformed file — the reader takes
 * the last) is normalized: the first is rewritten and the rest are dropped, so
 * the value the board shows and the value on disk cannot disagree afterwards.
 */
export function setPlanPriority(content: string, priority: PlanPriority | null): PlanPriorityEdit {
  const bounds = fenceBounds(content);
  if (!bounds) {
    return {
      kind: "refused",
      reason: "the file has no readable frontmatter fence — refusing to edit it",
    };
  }
  const { openEnd, closeNl } = bounds;
  const openLine = content.slice(0, openEnd);
  const tail = content.slice(closeNl);
  // `closeNl === openEnd` means the close IS line 2: there is no body region at
  // all, which is a different thing from a body region holding one empty line.
  const body = closeNl > openEnd ? content.slice(openEnd + 1, closeNl) : null;

  const cr = openLine.endsWith("\r") ? "\r" : "";
  const fence: string[] = [];
  let replaced = false;
  let hadPriority = false;
  for (const line of body === null ? [] : body.split("\n")) {
    if (!PRIORITY_LINE.test(line)) {
      fence.push(line);
      continue;
    }
    hadPriority = true;
    if (priority === null || replaced) continue;
    fence.push(`priority: ${priority}${cr}`);
    replaced = true;
  }
  if (priority === null && !hadPriority) return { kind: "noop" };
  if (priority !== null && !replaced) {
    // Insert anchor: after `plan_status:` (present in every plan on disk — it is
    // what makes a file a plan at all), else as the fence's last line.
    const anchor = fence.findIndex((line) => PLAN_STATUS_LINE.test(line));
    fence.splice(anchor === -1 ? fence.length : anchor + 1, 0, `priority: ${priority}${cr}`);
  }

  const out = openLine + (fence.length > 0 ? `\n${fence.join("\n")}` : "") + tail;
  if (out === content) return { kind: "noop" };

  // The guard, re-derived from the OUTPUT with the reader's rule rather than
  // from the pieces this was built out of — a comparison against the same slice
  // the string was concatenated from is a tautology, and a tautology is what let
  // rule 2's corruption through. This catches a fence boundary that MOVED (a
  // body line promoted into the frontmatter, or vice versa) as well as any byte
  // after it differing.
  const outBounds = fenceBounds(out);
  if (!outBounds || out.slice(outBounds.closeNl) !== tail) {
    return {
      kind: "refused",
      reason: "the edit would have changed bytes outside the frontmatter fence",
    };
  }
  return { kind: "changed", content: out };
}

/**
 * Set a plan's frontmatter `plan_status`, stamping `status_date` in the same
 * write — mimir's lifecycle records WHEN a status changed, and a flip without a
 * date would sort the card by a date describing the previous state.
 *
 * The archive move the board offers, but generic on purpose: any enum value is
 * a legal target, so a later column drag can reuse it.
 *
 * Same rules as {@link setPlanPriority}: fence-scoped line upsert, duplicate
 * lines normalized, refusal on an unreadable fence, output re-checked with the
 * reader's own boundary rule. Two of its own:
 *
 *   - **The same status is a noop that leaves `status_date` alone.** Re-clicking
 *     "abandoned" on an already-abandoned plan must not rewrite the date the
 *     real transition happened on.
 *   - **A missing `plan_status` line is inserted, not refused.** `source.ts`
 *     makes the key the membership test, so no card the board renders lacks it —
 *     but a file edited between the render and the click should gain the line
 *     rather than 422.
 */
export function setPlanStatus(
  content: string,
  status: PlanStatus,
  statusDate: string,
): PlanPriorityEdit {
  const bounds = fenceBounds(content);
  if (!bounds) {
    return {
      kind: "refused",
      reason: "the file has no readable frontmatter fence — refusing to edit it",
    };
  }
  const { openEnd, closeNl } = bounds;
  const openLine = content.slice(0, openEnd);
  const tail = content.slice(closeNl);
  const body = closeNl > openEnd ? content.slice(openEnd + 1, closeNl) : null;

  const cr = openLine.endsWith("\r") ? "\r" : "";
  const lines = body === null ? [] : body.split("\n");

  // The reader takes the LAST duplicate and UNQUOTES the scalar
  // (`parseFrontmatter`'s rule); the noop test must read what the reader reads,
  // or a duplicate fence — or a quoted value — restamps `status_date` on a
  // status the board already shows.
  const statusLines = lines.filter((l) => PLAN_STATUS_LINE.test(l));
  const current = statusLines.length
    ? unquoteScalar(
        statusLines[statusLines.length - 1]!.slice("plan_status:".length).replace(/\r$/, ""),
      )
    : null;
  if (current === status) return { kind: "noop" };

  const fence: string[] = [];
  let statusDone = false;
  let dateDone = false;
  for (const line of lines) {
    if (PLAN_STATUS_LINE.test(line)) {
      if (statusDone) continue;
      fence.push(`plan_status: ${status}${cr}`);
      statusDone = true;
      if (!dateDone) {
        fence.push(`status_date: ${statusDate}${cr}`);
        dateDone = true;
      }
      continue;
    }
    if (STATUS_DATE_LINE.test(line)) {
      // Replaced in place only when it precedes plan_status (dateDone false);
      // once the stamped pair is emitted, later copies are dropped.
      if (dateDone) continue;
      fence.push(`status_date: ${statusDate}${cr}`);
      dateDone = true;
      continue;
    }
    fence.push(line);
  }
  if (!statusDone) {
    // `dateDone` may already be true — the loop replaces a pre-existing
    // `status_date` in place — and unshifting a second one would emit exactly
    // the duplicate-key shape this writer exists to normalize away.
    fence.unshift(
      `plan_status: ${status}${cr}`,
      ...(dateDone ? [] : [`status_date: ${statusDate}${cr}`]),
    );
  } else if (!dateDone) {
    // Unreachable today (the date is emitted beside the status), kept as a
    // guard should the emit order change.
    fence.push(`status_date: ${statusDate}${cr}`);
  }

  const out = openLine + (fence.length > 0 ? `\n${fence.join("\n")}` : "") + tail;
  if (out === content) return { kind: "noop" };

  const outBounds = fenceBounds(out);
  if (!outBounds || out.slice(outBounds.closeNl) !== tail) {
    return {
      kind: "refused",
      reason: "the edit would have changed bytes outside the frontmatter fence",
    };
  }
  return { kind: "changed", content: out };
}

/** `parseFrontmatter`'s key shape for an arbitrary top-level key: the name at
 *  column 0, colon immediately after. Built per call because the key is a
 *  parameter — every character is escaped, so a key carrying regex syntax
 *  matches itself and nothing else. */
function frontmatterKeyLine(key: string): RegExp {
  return new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`);
}

/**
 * A value a YAML parser would read as something OTHER than a string — a
 * boolean, a null, a number or a date.
 *
 * `parseFrontmatter` (`src/wiki/store.ts`) has no type inference at all, so to
 * muninn's own reader `series_label: true` is the four-character string it looks
 * like. Every OTHER reader of these files does infer: mimir's own scripts, a
 * `yq` in a shell pipeline, any editor plugin. Writing a label of `No` or
 * `2026-09-20` unquoted hands those a boolean and a Date, which is a value this
 * writer never meant to store — so the shapes below are quoted on the way out
 * and read back as themselves everywhere.
 *
 * YAML 1.1's boolean set (which is what `js-yaml`'s default schema and PyYAML
 * accept) is the wide one — `y`/`n`/`on`/`off` included — so this matches it
 * rather than the 1.2 core schema's three words.
 */
const YAML_NON_STRING =
  /^(?:y|n|yes|no|true|false|on|off|null|~|[-+]?(?:0x[0-9a-f_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[-+]?\d+)?|[-+]?\.(?:inf|nan)|\d{4}-\d{1,2}-\d{1,2}(?:[t ][\d:.+-]*z?)?)$/i;

/**
 * A YAML scalar that needs no quoting — the conservative set, not YAML's real
 * one. A `series:` key is a slug and a `series_label:` is a title, so the shapes
 * that matter are a leading/trailing space, a `#` (a comment), a `:` (a nested
 * key), a quote, the indicator characters a value may not START with, and
 * anything another reader would type as a non-string ({@link YAML_NON_STRING}).
 */
function needsQuoting(value: string): boolean {
  if (value === "" || value !== value.trim()) return true;
  if (/[:#"'\r\n]/.test(value)) return true;
  if (YAML_NON_STRING.test(value)) return true;
  return /^[-?&*!|>%@`[\]{},]/.test(value);
}

/**
 * The value as it is written into the fence — **in the READER's grammar, which
 * has no escapes at all.**
 *
 * `parseFrontmatter`'s `unquote` (`src/wiki/store.ts`) trims, then strips ONE
 * surrounding pair of matching quotes, and returns the rest verbatim. It never
 * unescapes. So a `\"` inside double quotes reads back as a literal backslash
 * plus a quote, and a `C:\path` written as `"C:\\path"` reads back with two
 * backslashes — which is what the earlier escaping writer did, and what the
 * round-trip test in `frontmatter.test.ts` now pins.
 *
 * Hence: double quotes when the value carries no `"`, single quotes when it
 * carries `"` but no `'`, and a REFUSAL when it carries both or spans a line —
 * there is no third pair to reach for, and mangling a title is worse than
 * telling the reviewer this one page cannot take the edit. Both refusals are
 * reachable only from a hand-written `series_label:`; a coined series key is a
 * path stem.
 */
function scalarLiteral(value: string): { literal: string } | { refused: string } {
  if (/[\r\n]/.test(value)) {
    return { refused: "the value spans more than one line — refusing to write it as a scalar" };
  }
  if (!needsQuoting(value)) return { literal: value };
  if (!value.includes('"')) return { literal: `"${value}"` };
  if (!value.includes("'")) return { literal: `'${value}'` };
  return {
    refused:
      "the value carries both \" and ' — the frontmatter reader strips one quote pair and unescapes nothing",
  };
}

/**
 * A line that CONTINUES the key above it: an indented child, or a block-sequence
 * item at column 0. Either means the key's value is a list or a block scalar
 * rather than the inline scalar this writer replaces — and replacing only the
 * key line would leave the rest orphaned inside the fence.
 */
const CONTINUATION_LINE = /^(?:[ \t]+\S|-(?:[ \t]|\r?$))/;

/**
 * A FLOW collection on the key's own line — `series: [alpha, beta]` or
 * `series: {a: 1}`.
 *
 * {@link CONTINUATION_LINE} catches the BLOCK spelling of a list, which spills
 * onto the lines below; the flow spelling fits on one line and therefore looked
 * to this writer exactly like a scalar. Measured: a page carrying
 * `series: [alpha, beta]` had both members silently collapsed into whichever
 * single key the caller asked for. It is the same loss as the block case — a
 * value this writer cannot represent — so it gets the same refusal, in BOTH
 * directions: a clear would delete a list the caller only knew as a scalar.
 */
const FLOW_COLLECTION_VALUE = /^[[{]/;

/**
 * Upsert (or, with `value: null`, REMOVE) one top-level frontmatter key.
 *
 * The generic sibling of {@link setPlanPriority} and {@link setPlanStatus},
 * under all four of this module's rules — fence-scoped, the READER's fence
 * boundaries, a line upsert rather than parse-and-reserialize, and a refusal
 * (never a `noop`) on a file whose fence this cannot read. A duplicate key
 * inside one fence is normalized the way `setPlanPriority` normalizes a
 * duplicate `priority:`: the first is rewritten and the rest dropped, so the
 * value on disk and the value the reader takes (the LAST one) cannot disagree
 * afterwards.
 *
 * Two behaviours of its own, both from having no anchor key to lean on:
 *
 *   - **An inserted key goes at the END of the fence** unless the caller names
 *     an anchor (`opts.after`), where `setPlanPriority` always inserts after
 *     `plan_status:`. There is no key every page carries — this writes `series:`
 *     onto blogs and archive reports as well as plans — so the DEFAULT is the
 *     end; a caller writing the second half of a pair (`series_label:` under
 *     `series:`) says so, and gets the end again when the anchor is absent.
 *   - **The value is QUOTED when it needs to be** ({@link needsQuoting}), since
 *     the caller passes a page TITLE as well as a slug. `setPlanPriority` writes
 *     a closed enum and never had to. The quoting is the READER's grammar and
 *     carries no escapes, so two value shapes are REFUSED rather than written —
 *     see {@link scalarLiteral}. A key whose current value is a list or a block
 *     scalar is refused too ({@link CONTINUATION_LINE}).
 *
 * Written for the wiki lint's series fixes (`src/gardener/lint-proposals.ts`)
 * and reused by the series editor, so it takes any key rather than a union of
 * the two it has callers for today.
 */
export function setFrontmatterScalar(
  content: string,
  key: string,
  value: string | null,
  opts: { after?: string; bareDay?: boolean } = {},
): PlanPriorityEdit {
  const bounds = fenceBounds(content);
  if (!bounds) {
    return {
      kind: "refused",
      reason: "the file has no readable frontmatter fence — refusing to edit it",
    };
  }
  const { openEnd, closeNl } = bounds;
  const openLine = content.slice(0, openEnd);
  const tail = content.slice(closeNl);
  const body = closeNl > openEnd ? content.slice(openEnd + 1, closeNl) : null;

  const cr = openLine.endsWith("\r") ? "\r" : "";
  const keyLine = frontmatterKeyLine(key);
  const lines = body === null ? [] : body.split("\n");

  // Refuse a key whose value is NOT an inline scalar, before anything is built:
  // the upsert below rewrites (or drops) exactly one line, so a list or a block
  // scalar under the key would be left as orphan continuation lines the reader
  // then reads as depth-1 children of whatever key precedes them.
  for (let i = 0; i < lines.length; i++) {
    if (!keyLine.test(lines[i]!)) continue;
    const next = lines[i + 1];
    if (next !== undefined && CONTINUATION_LINE.test(next)) {
      return {
        kind: "refused",
        reason: `"${key}:" carries a multi-line value — refusing to rewrite it as a scalar`,
      };
    }
    // The one-line spelling of the same problem — see FLOW_COLLECTION_VALUE.
    const own = lines[i]!.slice(key.length + 1).trim();
    if (FLOW_COLLECTION_VALUE.test(own)) {
      return {
        kind: "refused",
        reason: `"${key}:" carries a list value — refusing to rewrite it as a scalar`,
      };
    }
  }

  // The literal is resolved ONCE, up front, so an unwritable value refuses
  // instead of half-editing the fence.
  let literal = "";
  if (value !== null && opts.bareDay) {
    // A calendar day written bare, as `setPlanStatus` writes `status_date`: a
    // quoted day would read the same but break the wiki's own spelling.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { kind: "refused", reason: "the value is not a YYYY-MM-DD day" };
    literal = value;
  } else if (value !== null) {
    const lit = scalarLiteral(value);
    if ("refused" in lit) return { kind: "refused", reason: lit.refused };
    literal = lit.literal;
  }

  const fence: string[] = [];
  let replaced = false;
  let hadKey = false;
  for (const line of lines) {
    if (!keyLine.test(line)) {
      fence.push(line);
      continue;
    }
    hadKey = true;
    if (value === null || replaced) continue;
    fence.push(`${key}: ${literal}${cr}`);
    replaced = true;
  }
  if (value === null && !hadKey) return { kind: "noop" };
  if (value !== null && !replaced) {
    // `opts.after` names a key this one BELONGS beside — `series_label:` under
    // `series:`. Without it the two lines of one fact land at opposite ends of
    // the fence, and a head move (clear here, set there) leaves every page it
    // touches re-ordered: the round trip must be a no-op on the bytes it does
    // not mean to change. Absent, or naming a key this page does not carry, the
    // line goes at the fence's end as it always has.
    const anchor = opts.after
      ? fence.findIndex((line) => frontmatterKeyLine(opts.after!).test(line))
      : -1;
    fence.splice(anchor === -1 ? fence.length : anchor + 1, 0, `${key}: ${literal}${cr}`);
  }

  const out = openLine + (fence.length > 0 ? `\n${fence.join("\n")}` : "") + tail;
  if (out === content) return { kind: "noop" };

  // The same re-derived guard `setPlanPriority` and `setPlanStatus` close with:
  // the fence boundary is read back out of the OUTPUT with the reader's own
  // rule, so a boundary that moved is caught rather than assumed away.
  const outBounds = fenceBounds(out);
  if (!outBounds || out.slice(outBounds.closeNl) !== tail) {
    return {
      kind: "refused",
      reason: "the edit would have changed bytes outside the frontmatter fence",
    };
  }
  return { kind: "changed", content: out };
}
