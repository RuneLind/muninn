/**
 * The fag quiz's routes (plan muninn-fag-quiz, P1 and P2):
 *
 *   GET  /api/wiki/quiz?wiki=                         (P1; the read slice)
 *   GET  /api/wiki/quiz/overview?wiki=                (P8; the read slice, answer groups only)
 *   POST /api/wiki/quiz/verdict  {wiki, file, id, hash, verdict?, option?, comment?, expectedRevision?}   (P2; the read slice)
 *   GET  /api/wiki/quiz/export?wiki=                  (P2; admin)
 *   POST /api/wiki/quiz/export/confirm  {wiki, rows: [[id, revision], …]}             (P2; admin)
 *
 * The GET is registered by the `wiki-read` group; the other three by the
 * `wiki-answers` group (`registerWikiQuizVerdictRoutes`), which writes the
 * answer table and is kept on `nais` for the same reason (D14 of the answer
 * cards). On that profile the GET and the verdict POST are in the auth user
 * zone's read slice (`WIKI_READ_SLICE_PATHS`, `WIKI_READ_SLICE_METHOD_ENTRIES`);
 * the export and its confirm stay admin (default-deny, and {@link isAdminViewer}
 * as a second lock). Every route resolves the wiki through the read slice's own
 * ladder (`resolveReadRequest`) and is scoped by `WIKI_QUIZ_BANKS`: a wiki with
 * no bank has no quiz.
 *
 * The GET filters on the server (`questionsForViewer`): a viewer in no answer
 * group gets only the questions Øv may show; a member of a group
 * (`viewerGroupKeys` over `WIKI_ANSWER_GROUPS`) gets every question in
 * Kontroll (D12) plus the Øv set, with their own saved verdict on each (`mine`)
 * and what the other members said on its current hash (`others`, D13; info only).
 * Øv hides a question when a `fag` member's `feil` or `bred` is stored on its
 * current hash (D8); when those rows cannot be read the GET fails rather than
 * show Øv unchecked.
 *
 * The verdict POST (D6): the route refuses a viewer in no answer group; a
 * member of any group may judge any question (D12), and only `fag` rows count
 * toward confirmation (D8). The question is found in the bank by
 * file and id, and the POST names the hash it rendered: a question edited since
 * is a 409. An ordinary question takes a verdict and no option (D7); a «fag
 * must decide» question takes an option and stores the verdict `usikker` (D8),
 * or the verdict `usikker` and no option (D17), a row D9 does not count.
 * The comment is optional and goes through the answer scanner
 * (`WIKI_ANSWER_SCANNER`) before it is stored; with no scanner on `nais` a
 * comment is refused (503 `comments_not_stored`) and a POST without one is
 * stored. A scanner that is set but fails is 503 `scanner_unavailable`. A role user's saves are rated per user: at most
 * twice the bank's question count per 10 minutes. A re-save on the same hash
 * replaces that author's row, but only from the revision the tab saw
 * (`expectedRevision`, absent = 0 = no row yet): a row saved since by another
 * tab is a 409 `stale` with the stored row (`current`), never overwritten.
 *
 * The overview GET (P8, D15) is for a member of an answer group only (403
 * `not_in_group` otherwise, as the verdict POST): every stored row with the
 * author's name and groups, and the status the next export would give each
 * question (`buildQuizOverview`, which runs the export's own count). It reads
 * the rows and writes nothing. Its bank answers are the GET's.
 *
 * Answers of the GET: `{state: "none"}` for a wiki with no bank configured,
 * `{state: "loading"}` while the bank directory does not exist and the wiki
 * has no pages yet (a missing bank once it has is an empty `ok`),
 * `{state: "error"}` when it cannot be read or sits inside a registered wiki
 * root (D4, `quizBankPlacementProblem`), else `{state: "ok", questions,
 * groups, skipped}`. `skipped` counts blocks the bank could not read as
 * questions plus bank entries it would not read, and goes to a group member
 * only; their text never leaves the server.
 */
import type { Context, Hono } from "hono";
import { resolveServingProfile, resolveWikiAnswerConfig, resolveWikiBucketMirrorConfig, resolveWikiQuizBanks, type Config } from "../../config.ts";
import { sessionIdentity, sessionRole } from "../../auth/guard.ts";
import { authMode } from "../../auth/policy.ts";
import type { AuthRole } from "../../auth/role.ts";
import { authorGroupsOf, codePointLength, QUESTION_ANSWER_MAX, viewerGroupKeys, type AnswerGroups } from "../../format/question.ts";
import { getLog } from "../../logging.ts";
import { getWikiIndex, resolveWikiRoot } from "../../wiki/store.ts";
import { evaluateQuiz, QUIZ_CONFIRMING_GROUP, questionsForViewer, quizVerdictKey } from "../../wiki/quiz/evaluate.ts";
import { buildQuizExport, formatQuizExport, type QuizStoredObjection } from "../../wiki/quiz/export.ts";
import { quizOthersByQuestion } from "../../wiki/quiz/others.ts";
import { buildQuizOverview } from "../../wiki/quiz/overview.ts";
import { quizBankPlacementProblem } from "../../wiki/quiz/placement.ts";
import { readQuizBank, readRestsOnPage, type BankRead } from "../../wiki/quiz/read.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { scanAnswerText, scannerRequired } from "../../wiki/answer-scanner.ts";
import {
  listWikiQuizObjections,
  listWikiQuizVerdicts,
  listWikiQuizVerdictsByAuthor,
  markWikiQuizVerdictsExported,
  QUIZ_VERDICT_VALUES,
  saveWikiQuizVerdictAt,
  type QuizVerdictValue,
  type WikiQuizVerdict,
} from "../../db/wiki-quiz-verdicts.ts";
import { authorKeyOf } from "../../db/wiki-answers.ts";
import { servesWikiReadSliceOnly } from "../route-groups.ts";
import { answerAuthorFor, answerBodyLimit } from "./wiki-answers.ts";
import { requireJsonRequest } from "./json-request.ts";
import { isValidUuid } from "./route-utils.ts";
import { readScopeRegistry, resolveReadRequest } from "./wiki-read-scope.ts";

const log = getLog("dashboard", "wiki-quiz");

export const WIKI_QUIZ_PATH = "/api/wiki/quiz";
export const WIKI_QUIZ_OVERVIEW_PATH = "/api/wiki/quiz/overview";
export const WIKI_QUIZ_VERDICT_PATH = "/api/wiki/quiz/verdict";
export const WIKI_QUIZ_EXPORT_PATH = "/api/wiki/quiz/export";
export const WIKI_QUIZ_EXPORT_CONFIRM_PATH = "/api/wiki/quiz/export/confirm";

/** D6: a role user's verdict saves per window, twice the bank's question count. */
export const QUIZ_SAVE_WINDOW_MS = 10 * 60_000;
export const quizSaveRateMax = (questionCount: number) => 2 * questionCount;
/** The most `[id, revision]` rows one confirm takes. */
export const QUIZ_CONFIRM_MAX_ROWS = 2000;

/** The verdict store, injectable so the routes are testable without a database. */
export interface WikiQuizStore {
  save: typeof saveWikiQuizVerdictAt;
  list: typeof listWikiQuizVerdicts;
  listObjections: typeof listWikiQuizObjections;
  listByAuthor: typeof listWikiQuizVerdictsByAuthor;
  markExported: typeof markWikiQuizVerdictsExported;
}

const defaultStore: WikiQuizStore = {
  save: saveWikiQuizVerdictAt,
  list: listWikiQuizVerdicts,
  listObjections: listWikiQuizObjections,
  listByAuthor: listWikiQuizVerdictsByAuthor,
  markExported: markWikiQuizVerdictsExported,
};

let storeOverride: WikiQuizStore | null = null;
/** Test seam: the GET is registered inside `registerWikiReadRoutes`, which takes no store. */
export function __setWikiQuizStoreForTest(store?: WikiQuizStore): void {
  storeOverride = store ?? null;
}
const activeStore = (given?: WikiQuizStore) => given ?? storeOverride ?? defaultStore;

/** The bank directory `WIKI_QUIZ_BANKS` names for this wiki, or null. */
export function quizBankDirFor(wikiName: string | undefined, config: Partial<Pick<Config, "wikiQuizBanks">>): string | null {
  if (!wikiName) return null;
  return (config.wikiQuizBanks ?? resolveWikiQuizBanks()).byWiki.get(wikiName.toLowerCase()) ?? null;
}

/**
 * The quiz page role `user`'s nav links to: the first wiki the read slice
 * serves whose bank the GET would place and read, with a question in it; else
 * null. Null for every other role, which has no such link, and off the read
 * slice, where role `user` gets 403 on `/wiki`.
 */
export async function quizNavHref(config: BankConfig & Partial<Pick<Config, "profile">>, role: AuthRole | null): Promise<string | null> {
  if (role !== "user" || !servesWikiReadSliceOnly(config.profile ?? resolveServingProfile())) return null;
  for (const entry of readScopeRegistry(true)) {
    const dir = quizBankDirFor(entry.name, config);
    if (!dir || bankMisplaced(dir, entry, config)) continue;
    const bank = await readQuizBank(dir);
    if (bank.state === "ok" && bank.questions.length > 0) return `/wiki?wiki=${encodeURIComponent(entry.name)}&quiz=1`;
  }
  return null;
}

const err = (c: Context, status: 400 | 403 | 404 | 409 | 422 | 429 | 500 | 503, code: string, error: string) => c.json({ error, code }, status);

/** Admin, or auth off: the export and its confirm. */
const isAdminViewer = (c: Context) => (sessionRole(c) ?? "admin") === "admin";

/** A NUL or an unpaired surrogate: Postgres cannot store them as sent. */
const hasUnstorableText = (s: string) => s.includes("\u0000") || !s.isWellFormed();

type WikiEntry = NonNullable<ReturnType<typeof resolveReadRequest>["entry"]>;

type BankConfig = Partial<Pick<Config, "wikiQuizBanks" | "wikiBucketMirrors">>;

/** D4, checked per request against the whole registry (memoised until restart) and the mirror roots. */
function bankMisplaced(dir: string, entry: WikiEntry, config: BankConfig): string | null {
  const roots = [resolveWikiRoot(entry.root), ...getWikiRegistry().map((e) => resolveWikiRoot(e.root))];
  const mirrorRoots = (config.wikiBucketMirrors ?? resolveWikiBucketMirrorConfig()).mirrors.map((m) => m.root);
  return quizBankPlacementProblem(dir, roots, mirrorRoots);
}

/** The wiki's bank read, with D4's placement check, or why not. */
async function bankFor(entry: WikiEntry, config: Config): Promise<{ dir: null } | { dir: string; misplaced: string } | { dir: string; bank: BankRead }> {
  const dir = quizBankDirFor(entry.name, config);
  if (!dir) return { dir: null };
  const misplaced = bankMisplaced(dir, entry, config);
  if (misplaced) return { dir, misplaced };
  const root = resolveWikiRoot(entry.root);
  // A missing bank is `loading` only until the wiki has pages (the mirror's first poll).
  const bank = await readQuizBank(dir, { wikiHasPages: async () => ((await getWikiIndex({ root }))?.pages.length ?? 0) > 0 });
  return { dir, bank };
}

/** A stored row as the view holds it: the revision is what its next save names. */
const mineOf = (r: WikiQuizVerdict) => ({ verdict: r.verdict, option: r.pickedOption, comment: r.comment, savedAt: r.updatedAt, revision: r.revision });

/** The `fag` members' stored objections, as {@link quizVerdictKey}s with their count and verdict. */
function fagObjections(rows: readonly WikiQuizVerdict[], groups: AnswerGroups, only?: (r: WikiQuizVerdict) => boolean): Map<string, QuizStoredObjection> {
  const out = new Map<string, QuizStoredObjection>();
  for (const r of rows) {
    if (r.verdict !== "feil" && r.verdict !== "bred") continue;
    if (only && !only(r)) continue;
    if (!authorGroupsOf(r.author.navIdent, groups).includes(QUIZ_CONFIRMING_GROUP)) continue;
    const k = quizVerdictKey(r.bankFile, r.questionId, r.questionHash);
    const was = out.get(k);
    // `feil` wins over `bred`, as in one export's rows.
    out.set(k, { count: (was?.count ?? 0) + 1, verdict: was?.verdict === "feil" || r.verdict === "feil" ? "feil" : "bred" });
  }
  return out;
}

export function registerWikiQuizRoutes(app: Hono, config: Config, store?: WikiQuizStore): void {
  const readSliceOnly = servesWikiReadSliceOnly(config.profile ?? resolveServingProfile());

  app.get(WIKI_QUIZ_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), undefined);
    if (unknownWiki || !entry) return c.json({ error: "no wiki configured for that name" }, 404);
    try {
      const found = await bankFor(entry, config);
      if (found.dir === null) return c.json({ state: "none", wiki: entry.name });
      if ("misplaced" in found) return c.json({ state: "error", wiki: entry.name, error: found.misplaced });
      const bank = found.bank;
      if (bank.state === "loading") return c.json({ state: "loading", wiki: entry.name });
      if (bank.state === "error") return c.json({ state: "error", wiki: entry.name, error: bank.error });
      const root = resolveWikiRoot(entry.root);
      const answers = config.wikiAnswers ?? resolveWikiAnswerConfig();
      const groupMap = answers.groups ?? new Map();
      const s = activeStore(store);
      // D8: a `fag` member's stored `feil`/`bred` hides the question from Øv.
      const objected = new Set(fagObjections(await s.listObjections(entry.name), groupMap).keys());
      const states = await evaluateQuiz(bank.questions, (page) => readRestsOnPage(root, page), objected);
      const groups = viewerGroupKeys(authMode(), sessionIdentity(c), answers.owner, groupMap);
      const questions = questionsForViewer(bank.questions, states, groups);
      // A member sees what they saved: on the current hash, or that an earlier version had one.
      const author = groups.length ? answerAuthorFor(c, answers.owner) : null;
      if (author) {
        const mine = await s.listByAuthor(entry.name, author);
        for (const q of questions) {
          if (!q.kontroll) continue;
          const own = mine.filter((r) => r.bankFile === q.file && r.questionId === q.id);
          const cur = own.find((r) => r.questionHash === q.hash);
          if (cur) q.mine = mineOf(cur);
          else if (own.length) q.mineEarlier = true;
        }
      }
      // D13: what the other members said on the current hash. Info only, so a failed read drops it, not the GET.
      if (groups.length) {
        try {
          const others = quizOthersByQuestion(await s.list(entry.name), groupMap, author ? authorKeyOf(author) : null);
          for (const q of questions) {
            const o = q.kontroll ? others.get(quizVerdictKey(q.file, q.id, q.hash)) : undefined;
            if (o) q.others = o;
          }
        } catch (e) {
          log.warn("quiz others read failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return c.json({
        state: "ok",
        wiki: entry.name,
        groups,
        questions,
        // Only a group member learns the bank holds blocks it could not read.
        ...(groups.length ? { skipped: bank.problems.length } : {}),
      });
    } catch (e) {
      log.error("quiz read failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
      return c.json({ state: "error", wiki: entry.name, error: "the quiz could not be read" }, 500);
    }
  });

  app.get(WIKI_QUIZ_OVERVIEW_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), undefined);
    if (unknownWiki || !entry) return err(c, 404, "no_wiki", "no wiki configured for that name");
    const answers = config.wikiAnswers ?? resolveWikiAnswerConfig();
    const groupMap = answers.groups ?? new Map();
    // D6, D15: names per person go to the answer groups only, checked on the server.
    const groups = viewerGroupKeys(authMode(), sessionIdentity(c), answers.owner, groupMap);
    if (groups.length === 0) return err(c, 403, "not_in_group", "only a member of an answer group sees the overview");
    try {
      const found = await bankFor(entry, config);
      if (found.dir === null) return c.json({ state: "none", wiki: entry.name });
      if ("misplaced" in found) return c.json({ state: "error", wiki: entry.name, error: found.misplaced });
      const bank = found.bank;
      if (bank.state === "loading") return c.json({ state: "loading", wiki: entry.name });
      if (bank.state === "error") return c.json({ state: "error", wiki: entry.name, error: bank.error });
      const root = resolveWikiRoot(entry.root);
      const rows = await activeStore(store).list(entry.name);
      // As the export route: exported `fag` objections still stored block D8.
      const storedObjections = fagObjections(rows, groupMap, (r) => r.exportedAt !== null);
      const states = await evaluateQuiz(bank.questions, (page) => readRestsOnPage(root, page), new Set(fagObjections(rows, groupMap).keys()));
      const author = answerAuthorFor(c, answers.owner);
      const overview = buildQuizOverview({ bank: bank.questions, states, rows, groups: groupMap, storedObjections, viewerKey: author ? authorKeyOf(author) : null });
      return c.json({ state: "ok", wiki: entry.name, groups, ...overview });
    } catch (e) {
      log.error("quiz overview failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
      return c.json({ state: "error", wiki: entry.name, error: "the overview could not be read" }, 500);
    }
  });
}

/** The verdict POST, the export and its confirm (P2): the `wiki-answers` group. */
export function registerWikiQuizVerdictRoutes(
  app: Hono,
  config: Config,
  store?: WikiQuizStore,
  opts: { now?: () => number; env?: Record<string, string | undefined> } = {},
): void {
  const profile = config.profile ?? resolveServingProfile();
  const readSliceOnly = servesWikiReadSliceOnly(profile);
  const now = opts.now ?? Date.now;
  const answerConfig = () => config.wikiAnswers ?? resolveWikiAnswerConfig();
  /** A role user's recent saves by user id. In memory: a restart forgets it. */
  const recentSaves = new Map<string, number[]>();
  const takeSaveSlot = (userId: string, max: number): boolean => {
    const t = now();
    const kept = (recentSaves.get(userId) ?? []).filter((at) => t - at < QUIZ_SAVE_WINDOW_MS);
    if (kept.length >= max) {
      recentSaves.set(userId, kept);
      return false;
    }
    kept.push(t);
    recentSaves.set(userId, kept);
    if (recentSaves.size > 1000) {
      for (const [k, v] of recentSaves) if (v.every((at) => t - at >= QUIZ_SAVE_WINDOW_MS)) recentSaves.delete(k);
    }
    return true;
  };

  app.post(WIKI_QUIZ_VERDICT_PATH, answerBodyLimit, async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return err(c, 400, "bad_request", "body is not JSON");
    }
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const wiki = str(b.wiki);
    const file = str(b.file);
    const id = str(b.id);
    const hash = str(b.hash)?.trim().toLowerCase();
    if (!wiki || !file || !id || !hash) return err(c, 400, "bad_request", "wiki, file, id and hash required");
    if (b.verdict !== undefined && b.verdict !== null && typeof b.verdict !== "string") return err(c, 400, "bad_request", "verdict must be a string");
    if (b.option !== undefined && b.option !== null && !Number.isInteger(b.option)) return err(c, 400, "bad_request", "option must be an integer");
    if (b.comment !== undefined && typeof b.comment !== "string") return err(c, 400, "bad_request", "comment must be a string");
    // The revision the tab saw; absent is a first save (0), which never replaces a stored row.
    const expectedRevision = b.expectedRevision ?? 0;
    if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0 || (expectedRevision as number) > 2_147_483_647) {
      return err(c, 400, "bad_revision", "expectedRevision must be a non-negative integer");
    }
    const rawComment = (b.comment as string | undefined) ?? "";
    const comment = rawComment.trim() === "" ? "" : rawComment;
    if (hasUnstorableText(rawComment)) return err(c, 400, "bad_text", "comment must not contain a NUL or an unpaired surrogate");
    if (codePointLength(comment) > QUESTION_ANSWER_MAX) return err(c, 400, "comment_too_long", `comment is over ${QUESTION_ANSWER_MAX} characters`);

    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, wiki, undefined);
    if (unknownWiki || !entry) return err(c, 404, "no_wiki", "no wiki configured for that name");
    const cfg = answerConfig();
    const groupMap = cfg.groups ?? new Map();
    // D6: the gate is on the server, not only in the view.
    const groups = viewerGroupKeys(authMode(), sessionIdentity(c), cfg.owner, groupMap);
    if (groups.length === 0) return err(c, 403, "not_in_group", "only a member of an answer group gives verdicts");
    const author = answerAuthorFor(c, cfg.owner);
    if (!author) return err(c, 503, "owner_unset", "WIKI_ANSWER_OWNER is not set: with auth off a verdict has no author");

    let found: Awaited<ReturnType<typeof bankFor>>;
    try {
      found = await bankFor(entry, config);
    } catch {
      return err(c, 503, "quiz_unavailable", "the quiz could not be read");
    }
    if (found.dir === null) return err(c, 404, "no_quiz", `wiki "${entry.name}" has no quiz bank (WIKI_QUIZ_BANKS)`);
    if ("misplaced" in found || found.bank.state !== "ok") return err(c, 503, "quiz_unavailable", "the quiz could not be read");
    const bank = found.bank;
    const q = bank.questions.find((x) => x.file === file && x.id === id);
    if (!q) return err(c, 404, "unknown_question", `no question "${id}" in ${file}`);
    if (hash !== q.hash) return err(c, 409, "question_changed", "the question was changed since the quiz loaded: reload it");

    let verdict: QuizVerdictValue;
    let option: number | null = null;
    if (q.fagDecides) {
      // D8: a pick and an optional comment, no verdict; the row stores `usikker`.
      // D17: or `usikker` with no pick, which counts for nothing in D9.
      if (b.verdict !== undefined && b.verdict !== null && b.verdict !== "usikker") {
        return err(c, 400, "bad_verdict", "a «fag must decide» question takes a pick or «usikker», not a verdict");
      }
      const unsure = b.verdict === "usikker" && (b.option === undefined || b.option === null);
      if (!unsure && (typeof b.option !== "number" || b.option < 0 || b.option >= q.options.length)) {
        return err(c, 400, "bad_option", `option must be 0–${q.options.length - 1}, or verdict «usikker» with no option`);
      }
      verdict = "usikker";
      option = unsure ? null : (b.option as number);
    } else {
      // D7: an ordinary question's row holds no picked option.
      if (b.option !== undefined && b.option !== null) return err(c, 400, "bad_option", "an ordinary question takes a verdict, not an option");
      if (typeof b.verdict !== "string" || !(QUIZ_VERDICT_VALUES as readonly string[]).includes(b.verdict)) {
        return err(c, 400, "bad_verdict", `verdict must be one of: ${QUIZ_VERDICT_VALUES.join(", ")}`);
      }
      verdict = b.verdict as QuizVerdictValue;
    }

    // Before the rate slot: a comment this instance cannot store costs no slot.
    const scanner = cfg.scanner ?? null;
    if (comment !== "" && scanner === null && scannerRequired(profile)) {
      // Its own code: only this refusal means "never", so only it lets the view drop the text.
      return err(c, 503, "comments_not_stored", "WIKI_ANSWER_SCANNER is not set: this instance stores no comment text");
    }

    // D6: the quiz's own rate, keyed per user; admins and the auth-off owner are exempt.
    const max = quizSaveRateMax(bank.questions.length);
    if (!isAdminViewer(c) && author.userId !== null && !takeSaveSlot(author.userId, max)) {
      return err(c, 429, "rate_limited", `more than ${max} saves in ${QUIZ_SAVE_WINDOW_MS / 60_000} minutes: wait a few minutes and save again`);
    }

    if (comment !== "") {
      if (scanner !== null) {
        const scan = await scanAnswerText(scanner, comment);
        if (scan.status === "unavailable") return err(c, 503, "scanner_unavailable", scan.error);
        if (scan.status === "refused") {
          return c.json({ error: "scanner_refused", code: "scanner_refused", reasons: scan.reasons, ...(scan.omitted ? { moreReasons: scan.omitted } : {}) }, 422);
        }
      }
    }

    try {
      const res = await activeStore(store).save(
        {
          wiki: entry.name,
          bankFile: q.file,
          questionId: q.id,
          questionHash: q.hash,
          verdict,
          pickedOption: option,
          comment,
          author,
        },
        expectedRevision as number,
      );
      // Another tab saved since this one loaded: refuse, and send what is stored.
      if ("stale" in res) {
        return c.json({ error: "the verdict was changed in another tab", code: "stale", current: res.stale ? mineOf(res.stale) : null }, 409);
      }
      const saved = res.saved;
      return c.json({ id: saved.id, revision: saved.revision, verdict: saved.verdict, option: saved.pickedOption, comment: saved.comment, savedAt: saved.updatedAt });
    } catch (e) {
      log.error("quiz verdict write failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
      return err(c, 500, "store_failed", "verdict not saved");
    }
  });

  app.get(WIKI_QUIZ_EXPORT_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isAdminViewer(c)) return err(c, 403, "admin_only", "only an admin may export verdicts");
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, c.req.query("wiki"), undefined);
    if (unknownWiki || !entry) return err(c, 404, "no_wiki", "no wiki configured for that name");
    try {
      const found = await bankFor(entry, config);
      if (found.dir === null) return err(c, 404, "no_quiz", `wiki "${entry.name}" has no quiz bank (WIKI_QUIZ_BANKS)`);
      if ("misplaced" in found || found.bank.state !== "ok") return err(c, 503, "quiz_unavailable", "the quiz could not be read");
      const s = activeStore(store);
      const groupMap = answerConfig().groups ?? new Map();
      const [rows, objections] = await Promise.all([s.list(entry.name, { unexportedOnly: true }), s.listObjections(entry.name)]);
      const env = opts.env ?? process.env;
      const name = (v: string | undefined) => v?.trim() || null;
      const exp = buildQuizExport({
        wiki: entry.name,
        exportedAt: now(),
        instance: { profile, naisAppName: name(env.NAIS_APP_NAME), naisClusterName: name(env.NAIS_CLUSTER_NAME) },
        rows: rows.map((r) => ({
          id: r.id,
          revision: r.revision,
          bankFile: r.bankFile,
          questionId: r.questionId,
          questionHash: r.questionHash,
          verdict: r.verdict,
          pickedOption: r.pickedOption,
          comment: r.comment,
          authorName: r.author.name,
          authorGroups: authorGroupsOf(r.author.navIdent, groupMap),
          updatedAt: r.updatedAt,
        })),
        bank: found.bank.questions,
        // Objections from earlier exports, still stored: they block a confirmation too.
        storedObjections: fagObjections(objections, groupMap, (r) => r.exportedAt !== null),
      });
      return c.json({ block: formatQuizExport(exp), rows: exp.confirmRows, count: exp.confirmRows.length });
    } catch (e) {
      log.error("quiz export failed for {wiki}: {error}", { wiki: entry.name, error: e instanceof Error ? e.message : String(e) });
      return err(c, 500, "store_failed", "export unavailable");
    }
  });

  app.post(WIKI_QUIZ_EXPORT_CONFIRM_PATH, answerBodyLimit, async (c) => {
    if (!isAdminViewer(c)) return err(c, 403, "admin_only", "only an admin may confirm an export");
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return err(c, 400, "bad_request", "body is not JSON");
    }
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const wiki = typeof b.wiki === "string" ? b.wiki : undefined;
    if (!wiki) return err(c, 400, "bad_request", "wiki required");
    const rows: [string, number][] = [];
    const bad = () => err(c, 400, "bad_rows", `rows must be 1–${QUIZ_CONFIRM_MAX_ROWS} [id, revision] pairs`);
    if (!Array.isArray(b.rows) || b.rows.length === 0 || b.rows.length > QUIZ_CONFIRM_MAX_ROWS) return bad();
    for (const r of b.rows) {
      if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== "string" || !isValidUuid(r[0])) return bad();
      if (!Number.isInteger(r[1]) || r[1] < 1 || r[1] > 2_147_483_647) return bad();
      rows.push([r[0], r[1]]);
    }
    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, wiki, undefined);
    if (unknownWiki || !entry) return err(c, 404, "no_wiki", "no wiki configured for that name");
    if (!quizBankDirFor(entry.name, config)) return err(c, 404, "no_quiz", `wiki "${entry.name}" has no quiz bank (WIKI_QUIZ_BANKS)`);
    try {
      return c.json({ marked: await activeStore(store).markExported(entry.name, rows) });
    } catch (e) {
      log.error("quiz export confirm failed: {error}", { error: e instanceof Error ? e.message : String(e) });
      return err(c, 500, "store_failed", "export not confirmed");
    }
  });
}
