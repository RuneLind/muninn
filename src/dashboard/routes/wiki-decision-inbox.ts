/**
 * `GET /api/wiki/decision-inbox?wiki=` (P3a of mimir plans/muninn-wiki-decision-triage.mdx):
 * a covered wiki's open cards, each with its live answers, the P1 hint, its
 * targets, when it was added and its lane (`inboxLane`), oldest first. Read-only:
 * the page files, `wiki_answers` and one `git log` per card on the wiki's own
 * repo (`gatherCardFacts`' added commit). No code-repo reads, no model call.
 * Admin-only by the zone model's default; in the tool group, so nais drops it.
 */

import path from "node:path";
import type { Context, Hono } from "hono";
import { resolveWikiAnswerConfig, type Config, type WikiAnswerConfig } from "../../config.ts";
import { authorKeyOf, listWikiAnswerHistory, type WikiAnswerAuthor, type WikiAnswerVersion } from "../../db/wiki-answers.ts";
import { answerAuthorFor } from "./wiki-answers.ts";
import { getLog } from "../../logging.ts";
import { collectOpenCards } from "../../wiki/decision-triage/cards.ts";
import { gatherCardFacts, liveView, type AnswerFact } from "../../wiki/decision-triage/facts.ts";
import { realGit, type GitRun } from "../../wiki/decision-triage/git.ts";
import { inboxLane, sortByAge, type InboxLane } from "../../wiki/decision-triage/inbox.ts";
import { scopeVerdict, triageScope } from "../../wiki/decision-triage/scope.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { getWikiIndex, stripFrontmatter } from "../../wiki/store.ts";
import { parseBlocks, type Block } from "../../format/markdown-ast.ts";
import { parseQuestionPage, QUESTION_NOT_SURE } from "../../format/question.ts";
import { unclosedCards } from "../../format/question-unclosed.ts";
import { closeCardEdit, type CloseRuling } from "../../format/question-close.ts";
import { defaultPageWriteIo, writeWikiPage } from "../../wiki/page-write.ts";
import { commitFailureFields, commitWikiChange, pageHasUncommittedChanges } from "../../wiki/commit.ts";
import { heldBy, heldMessage, staleProposalStore } from "../../gardener/stale-proposals.ts";
import { sha256, todayOslo } from "../../gardener/util.ts";
import { postCollectionUpdate } from "../../wiki/reindex.ts";
import { discoverAllBots } from "../../bots/config.ts";
import { requireJsonRequest } from "./json-request.ts";
import { collapseBlockSpacing, formatWebHtml } from "../../web/web-format.ts";
import { answerListAt, questionPackage, readQuestionTable, type CellText } from "../../format/question-table.ts";
import { questionTableViewHtml } from "../../format/question-table-view.ts";
import { DEFAULT_QUESTION_LANGUAGE, type QuestionLanguage } from "../../format/question-labels.ts";
import { packageNeeds, readVisits } from "../../format/question-visit.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinkText } from "../../wiki/decision-text.ts";
import { writtenCards } from "../../wiki/writing-checks.ts";
import { parseQuestionChoices, splitQuestionLine } from "../../format/question-choices.ts";

const log = getLog("dashboard", "wiki-decision-inbox");

export const DECISION_INBOX_PATH = "/api/wiki/decision-inbox";

export interface InboxCard {
  relPath: string;
  id: string;
  title: string;
  /** The raw markdown, kept for older clients. */
  body: string;
  /** The body's bold question line, else its first line. */
  question: string;
  /** The body after the question line, rendered by the chat renderer (which escapes raw HTML). */
  bodyHtml: string;
  /** The body read as choice rows, every string rendered; null when it is not in that shape. */
  structured: InboxStructured | null;
  choices: string[];
  recommendation: string | null;
  /** The row names of a table with ticks and prices, as the own-mix line writes
   *  them (`question-package.ts`); absent on any other card. */
  packageRows?: string[];
  /** The wiki's language, on a card whose text holds the page's own picture of its
   *  package, with rows to tick ({@link inboxPictureHtml}). */
  pictureLanguage?: QuestionLanguage;
  targets: string[];
  /** The commit that added the card, ISO; null when none holds it or the lookup failed. */
  added: string | null;
  laneSince: string | null;
  answers: AnswerFact[];
  hint: { decision: string | null; decisionText: string | null; namedBy: string | null; word: string | null; ownItem: string | null } | null;
  /** The viewer has a live answer, by the key `POST /api/wiki/answers` holds one
   *  live answer to (`authorKeyOf`), so an inbox answer would 409. */
  viewerAnswered: boolean;
  /** That answer as stored, uncut: a client whose reply was lost compares it with what it sent. */
  viewerAnswer?: { choice: string | null; body: string };
  lane: InboxLane;
  /** sha256 of the card's `hashInput`, as `/api/wiki/page` renders it
   *  (`data-question-hash`): an inbox answer sends it, and the answer route
   *  refuses it with 409 question_changed once the wording moved (F49). */
  questionHash: string;
}

export interface InboxStructured {
  context: string;
  rows: { letter: string; label: string; why: string }[];
  recommendation: { letter: string; why: string; qualified: boolean } | null;
}

/** The card body's question, rendered rest and choice rows, as the inbox shows
 *  them. `body` is the card's `drawBody`: the hashed `body` draws no table. */
export function renderInboxBody(body: string, choices: readonly string[]): Pick<InboxCard, "question" | "bodyHtml" | "structured"> {
  const { question, rest } = splitQuestionLine(body);
  const parsed = parseQuestionChoices(body, choices);
  return {
    question,
    bodyHtml: formatWebHtml(rest).trim(),
    structured: parsed && {
      context: formatWebHtml(parsed.context).trim(),
      rows: parsed.rows.map((r) => ({ letter: r.letter, label: formatWebHtml(r.label).trim(), why: formatWebHtml(r.why).trim() })),
      recommendation: parsed.recommendation && { ...parsed.recommendation, why: formatWebHtml(parsed.recommendation.why).trim() },
    },
  };
}

/** What the board needs to know of a card's tables. */
interface CardTables {
  /** The package's row names; null on a card with no package. */
  rows: string[] | null;
  /** The first mistake in what its rows need, "" with none, null when no row names another. */
  needs: string | null;
  /** Per table that is a visit, the first reason why it is not drawn, "" when it is. */
  visits: string[];
  /** Per table in the card, folds laid open: is it the package or one of the visits? */
  own: boolean[];
}

/** The tables of a card as `drawBody` lays them out: one row of them, folds open. */
const laidOpen = (blocks: readonly Block[]): Block[] => blocks.flatMap((b) => (b.type === "component" ? laidOpen(b.children) : b.type === "table" ? [b] : []));

function cardTablesOf(children: readonly Block[], choices: readonly string[], text: CellText): CardTables {
  const read = readQuestionTable(children, choices, text);
  const isPackage = read?.kind === "package";
  const { needs, faults } = packageNeeds(read, text);
  const visits = readVisits(children, choices, read, text);
  return {
    rows: isPackage ? questionPackage(read, null, text).rows.map((r) => r.name) : null,
    needs: faults[0]?.en ?? (needs && ""),
    visits: visits.map((v) => v.faults[0]?.en ?? ""),
    own: laidOpen(children).map((t) => t === read?.table || visits.some((v) => v.table === t)),
  };
}

/** Per card id, its tables read as the page reads them. */
function tablesByCard(content: string): Map<string, CardTables> {
  const cards = writtenCards(content).filter((c) => c.question.id !== null);
  return new Map(cards.map(({ question, children, text }) => [question.id!, cardTablesOf(children, question.choices, text)]));
}

/**
 * The card's text as the page draws it, when it has a visit or a package whose rows
 * need each other: the package's picture, or the tables of a card with no package,
 * and the reason under a visit that is not drawn. Up to the list of answers when the
 * inbox shows those as rows of its own, else all of it. `drawBody` has folds laid
 * open, so only the page's own package and visits are read, by their place among the
 * tables. Null for every other card, when those do not read as on the page, and when
 * a fold holds a package and the card has none: the reason would deny what is shown.
 */
function inboxPictureHtml(drawBody: string, choices: readonly string[], tables: CardTables, toList: boolean, language: QuestionLanguage): string | null {
  if (tables.visits.length === 0 && tables.needs === null) return null;
  const text = splitQuestionLine(drawBody).rest.replace(WIKILINK_WITH_LABEL_RE, (_w, t: string, l?: string) => wikiLinkText(t, l));
  let html: string | null = null;
  formatWebHtml(`<Question choices="${choices.join("|")}">\n\n${text}\n\n</Question>`, {
    views: true,
    question: { questionsTo: [], language, answerable: false },
    questionTableView: (input) => {
      const { children } = input;
      if (tables.rows === null && readQuestionTable(children, input.choices, input.text)?.kind === "package") return null;
      const all = laidOpen(children);
      const readFrom = children.map((b): Block => (tables.own[all.indexOf(b)] ? b : { type: "text", lines: [] }));
      const read = { ...cardTablesOf(readFrom, input.choices, input.text), own: all.map((t) => readFrom.includes(t)) };
      if (JSON.stringify(read) !== JSON.stringify(tables)) return null;
      const until = toList ? answerListAt(input.children, input.choices, input.text) : undefined;
      html = questionTableViewHtml({ ...input, readFrom, until, onlyPackage: true });
      // The board shows line ends (`pre-line`): as few as in a card without a picture, and none beside the picture, whose margin is its own.
      html = html && collapseBlockSpacing(html).replace(/\n+(?=<section )|(?<=<\/section>)\n+/g, "").trim();
      return html;
    },
  });
  return html;
}

export interface DecisionInboxBody {
  wiki: string;
  cards: InboxCard[];
}

export interface DecisionInboxDeps {
  registry: () => readonly WikiRegistryEntry[];
  workMapWikis: () => readonly string[];
  answerConfig: () => Pick<WikiAnswerConfig, "wikis" | "owner" | "groups">;
  answers: (wiki: string) => Promise<WikiAnswerVersion[]>;
  git: GitRun;
  now: () => number;
}

export function realDecisionInboxDeps(config: Config): DecisionInboxDeps {
  return {
    registry: getWikiRegistry,
    workMapWikis: () => config.workMapWikis ?? [],
    answerConfig: () => config.wikiAnswers ?? resolveWikiAnswerConfig(),
    answers: listWikiAnswerHistory,
    git: realGit,
    now: Date.now,
  };
}

const readFile = async (abs: string) => {
  try {
    return await Bun.file(abs).text();
  } catch {
    return null;
  }
};

export async function readDecisionInbox(entry: WikiRegistryEntry, deps: DecisionInboxDeps, viewer: WikiAnswerAuthor | null = null): Promise<DecisionInboxBody> {
  const answerConfig = deps.answerConfig();
  const index = await getWikiIndex({ root: entry.root });
  if (!index) throw new Error("the wiki could not be indexed");
  const view = liveView(index, readFile);
  const texts = new Map<string, string>();
  const open = await collectOpenCards(index, async (m) => {
    const text = await view.readPage(m.relPath).catch(() => null);
    if (text?.includes("<Question")) texts.set(m.relPath, text);
    return text;
  });
  // As the night refuses (run.ts): an inbox read from no readable page is no inbox.
  if (open.inScope > 0 && open.readable === 0) throw new Error(`none of ${open.inScope} pages could be read`);
  const answers = await deps.answers(entry.name);
  const viewerKey = viewer ? authorKeyOf(viewer) : null;
  const redacted = new Set(answers.filter((v) => v.redactedAt !== null).map((v) => v.answerId));
  // `listWikiAnswerHistory` is oldest first: the last one is the live version.
  const viewerAnswer = (relPath: string, id: string) =>
    answers.findLast((v) => viewerKey !== null && v.relPath === relPath && v.questionId === id && !redacted.has(v.answerId) && authorKeyOf(v.author) === viewerKey) ?? null;
  const ctx = {
    git: deps.git,
    // `repos: []` below: nothing asks for a code repo.
    repo: () => Promise.reject(new Error("the inbox reads no code repo")),
    answers,
    owner: answerConfig.owner,
    groups: answerConfig.groups,
  };
  const language = index.readerConfig?.language ?? DEFAULT_QUESTION_LANGUAGE;
  const tablesByPage = new Map(open.pages.map((p) => [p.relPath, tablesByCard(texts.get(p.relPath) ?? "")]));
  const cards: InboxCard[] = [];
  for (const ref of open.cards) {
    const read = open.pages.find((p) => p.relPath === ref.relPath)!;
    const { card } = await gatherCardFacts({ wiki: entry.name, ...ref, answeredAt: null, commit: null }, { ...read, repos: [] }, view, ctx);
    const itemText = (id: string | null) => (id ? (read.page.entries.find((e) => e.id === id)?.itemText ?? null) : null);
    const hint = read.hints.find((h) => h.id === ref.id) ?? null;
    // An open card is never a duplicated id, so the first block is the one the route hashes.
    const question = read.page.questions.find((x) => x.id === ref.id)!;
    const mine = viewerAnswer(ref.relPath, ref.id);
    const tables = tablesByPage.get(ref.relPath)?.get(ref.id);
    const text = renderInboxBody(question.drawBody, card.choices);
    const picture = tables ? inboxPictureHtml(question.drawBody, card.choices, tables, text.structured !== null, language) : null;
    if (picture !== null) {
      if (text.structured) text.structured.context = picture;
      else text.bodyHtml = picture;
    }
    cards.push({
      relPath: ref.relPath,
      id: ref.id,
      title: index.resolveRelPath(ref.relPath)?.title ?? ref.relPath,
      body: card.body,
      ...text,
      choices: card.choices,
      recommendation: card.recommendation,
      ...(tables?.rows ? { packageRows: tables.rows } : {}),
      ...(tables?.rows && picture !== null ? { pictureLanguage: language } : {}),
      targets: card.targets,
      added: typeof card.addedCommit === "object" ? card.addedCommit.date : null,
      laneSince: card.waitingLanes.find((l) => l.since)?.since ?? null,
      answers: card.answers,
      hint: hint ? { decision: hint.decision, decisionText: itemText(hint.decision), namedBy: hint.namedBy, word: hint.word, ownItem: itemText(ref.id) } : null,
      viewerAnswered: mine !== null,
      ...(mine ? { viewerAnswer: { choice: mine.choice, body: mine.body } } : {}),
      lane: inboxLane({ wiki: entry.name, answers: card.answers, hinted: hint !== null, ownerAsked: card.ownerAsked }),
      questionHash: sha256(question.hashInput),
    });
  }
  return { wiki: entry.name, cards: sortByAge(cards, deps.now()) };
}

export const DECISION_CLOSE_PATH = "/api/wiki/decision-inbox/close";

/** The refusals `staleRequest` runs, from `wiki-routes.ts`, so the close refuses as Apply does. */
export interface DecisionCloseGuards {
  readonlyRefusal: (c: Context) => Response | null;
  egressRefusal: (c: Context, entry: WikiRegistryEntry) => Response | null;
}

/** `DD.MM.YYYY` in Europe/Oslo, as a decision's date tail writes it. */
const logDate = (ms: number) => todayOslo(ms).split("-").reverse().join(".");

/**
 * What a close records when the page holds no ruling: the newest live answer
 * that is not not sure, full body (the inbox's facts cut it), or null.
 */
export function closingAnswer(versions: readonly WikiAnswerVersion[], relPath: string, id: string): WikiAnswerVersion | null {
  const mine = versions.filter((v) => v.relPath === relPath && v.questionId === id);
  const redacted = new Set(mine.filter((v) => v.redactedAt !== null).map((v) => v.answerId));
  const latest = new Map<string, WikiAnswerVersion>();
  for (const v of mine) {
    if (redacted.has(v.answerId)) continue;
    const key = authorKeyOf(v.author);
    const held = latest.get(key);
    if (!held || v.createdAt > held.createdAt) latest.set(key, v);
  }
  return [...latest.values()].filter((v) => v.choice !== QUESTION_NOT_SURE).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}

/** The ruling the close writes: the P1 hint's decision first, else the closing answer,
 *  with what the preview should say about it: an answer to an older wording, and
 *  every other author's live answer that differs. Null when nothing rules. */
export function closeRulingFor(raw: string, id: string, versions: readonly WikiAnswerVersion[], relPath: string): { ruling: CloseRuling; warnings: string[] } | null {
  const page = parseQuestionPage(parseBlocks(stripFrontmatter(raw)));
  const hint = unclosedCards(page).find((h) => h.id === id);
  if (hint?.decision) return { ruling: { kind: "decision", decision: hint.decision }, warnings: [] };
  const a = closingAnswer(versions, relPath, id);
  if (!a) return null;
  const warnings: string[] = [];
  const q = page.questions.find((x) => x.id === id);
  if (q && a.questionHash !== sha256(q.hashInput)) warnings.push(`${a.author.name} answered an older wording of the card.`);
  const others = new Map<string, WikiAnswerVersion>();
  const redacted = new Set(versions.filter((v) => v.redactedAt !== null).map((v) => v.answerId));
  for (const v of versions) {
    if (v.relPath !== relPath || v.questionId !== id || redacted.has(v.answerId) || authorKeyOf(v.author) === authorKeyOf(a.author)) continue;
    const held = others.get(authorKeyOf(v.author));
    if (!held || v.createdAt > held.createdAt) others.set(authorKeyOf(v.author), v);
  }
  for (const o of others.values()) {
    if (o.choice === a.choice && (o.choice !== null || o.body.trim() === a.body.trim())) continue;
    warnings.push(o.choice === QUESTION_NOT_SURE ? `${o.author.name} is not sure.` : o.choice !== null ? `${o.author.name} answered ${o.choice}.` : `${o.author.name} answered in text.`);
  }
  return { ruling: { kind: "answer", choice: a.choice, body: a.body, author: a.author.name, date: logDate(a.createdAt) }, warnings };
}

function registerDecisionCloseRoute(app: Hono, config: Config, depsFor: () => DecisionInboxDeps, guards: DecisionCloseGuards): void {
  // `{wiki, relPath, questionId, preview: true}` answers the lines a close would
  // add and the page's hash; `{…, baseHash}` writes them, through the per-wiki
  // queue with a CAS on that hash (Apply's sequence: `POST /api/wiki/stale/apply`).
  app.post(DECISION_CLOSE_PATH, async (c) => {
    try {
      return await closeCard(c);
    } catch (err) {
      log.error("Decision close failed: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the card could not be closed" }, 500);
    }
  });

  async function closeCard(c: Context): Promise<Response> {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const ro = guards.readonlyRefusal(c);
    if (ro) return ro;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
    const [wiki, relPath, id, baseHash, rulingHash] = [str("wiki"), str("relPath"), str("questionId"), str("baseHash"), str("rulingHash")];
    const preview = body.preview === true;
    if (!wiki || !relPath || !id) return c.json({ error: "wiki, relPath and questionId are required" }, 400);
    if (!preview && (!baseHash || !rulingHash)) return c.json({ error: "baseHash and rulingHash are required: preview the close first" }, 400);
    const deps = depsFor();
    const registry = deps.registry();
    const scope = await triageScope({
      workMapWikis: deps.workMapWikis(),
      answerWikis: deps.answerConfig().wikis,
      entryOf: (name) => registry.find((e) => e.name.toLowerCase() === name.toLowerCase()),
    });
    const verdict = scopeVerdict(scope, wiki);
    if ("reason" in verdict) return c.json({ error: `no decision inbox here: ${verdict.reason}` }, 404);
    const entry = verdict.entry;
    const egress = guards.egressRefusal(c, entry);
    if (egress) return egress;
    const index = await getWikiIndex({ root: entry.root });
    if (!index) return c.json({ error: "wiki directory not found" }, 503);
    const target = index.resolveRelPath(relPath);
    if (!target) return c.json({ error: `no page ${relPath}` }, 404);
    const io = defaultPageWriteIo(entry.root);
    const current = await io.readFile(path.join(entry.root, target.relPath));
    if (current === null) return c.json({ error: `${target.relPath} cannot be read` }, 409);
    let found: { ruling: CloseRuling; warnings: string[] } | null;
    try {
      found = closeRulingFor(current, id, await deps.answers(entry.name), target.relPath);
    } catch (err) {
      log.warn("Decision close: answers unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the answers could not be read" }, 503);
    }
    if (!found) return c.json({ error: `nothing on the page or in the answers rules on ${id}: open it on the page`, refused: true }, 409);
    const { ruling, warnings } = found;
    const today = todayOslo(deps.now());
    const edit = closeCardEdit(current, id, ruling, today);
    if (!edit.ok) return c.json({ error: edit.reason, refused: true, code: edit.code }, 409);
    // The page hash guards the page; the ruling hash guards what the preview showed
    // from the answers: the lines and the warnings.
    const shown = sha256(JSON.stringify([edit.lines, warnings]));
    if (preview) return c.json({ ok: true, preview: true, decision: edit.decision, lines: edit.lines, warnings, baseHash: sha256(current), rulingHash: shown });
    if (baseHash !== sha256(current)) return c.json({ error: "The page changed since the preview. Preview again.", stale: true }, 409);
    if (rulingHash !== shown) return c.json({ error: "The answers changed since the preview. Preview again.", changed: true }, 409);
    try {
      const held = heldBy(await staleProposalStore().liveHolders(entry.name), target.relPath);
      if (held) return c.json({ error: heldMessage(held), held: true }, 409);
    } catch (err) {
      log.warn("Decision close: Gardener cards unavailable: {error}", { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "The Gardener's cards could not be read, so the page's claim is unknown." }, 503);
    }
    const owningBot = entry.source === "bot" ? discoverAllBots().find((b) => b.name.toLowerCase() === entry.name.toLowerCase()) : undefined;
    const push = owningBot?.wikiAutoCommit?.push ?? true;
    let refusal: string | null = null;
    let dirty: string | null = null;
    let decision = edit.decision;
    const result = await writeWikiPage({
      wikiDir: entry.root,
      relPath: target.relPath,
      baseHash,
      staleReason: "The page changed while the card was closed. Preview again.",
      collections: entry.collections ?? [],
      logKind: "decision-inbox",
      logTitle: target.title ?? target.relPath,
      logLine: () => `${id} closed (${decision}) from the decision inbox`,
      commitMessage: () => `[decision-inbox] close ${id} (${decision}): ${target.relPath}`,
      now: deps.now,
      proceed: async () => {
        const has = await pageHasUncommittedChanges(entry.root, target.relPath);
        if (has === false) return true;
        dirty = has === null ? `${target.relPath}: git status failed, so its uncommitted edits are unknown` : `${target.relPath} has uncommitted edits — commit them first`;
        return false;
      },
      transform: (raw) => {
        const again = closeCardEdit(raw, id, ruling, today);
        if (!again.ok) {
          refusal = again.reason;
          return null;
        }
        decision = again.decision;
        return again.content;
      },
      ...io,
      reindex: async (collection) => {
        await postCollectionUpdate(config.knowledgeApiUrl, collection);
      },
      commit: (paths, message) => commitWikiChange(entry.root, paths, message, { push }),
    });
    if (result.outcome === "forbidden") return c.json({ error: result.reason, readonly: true }, 403);
    if (result.outcome === "stale") return c.json({ error: result.reason, stale: true }, 409);
    if (result.outcome === "locked") return c.json({ error: result.reason, locked: true }, 409);
    if (dirty) return c.json({ error: dirty, dirty: true }, 409);
    if (refusal) return c.json({ error: refusal, refused: true }, 409);
    if (result.outcome !== "written") return c.json({ error: result.outcome === "error" ? result.reason : "nothing was written" }, 500);
    const committed = result.commit?.committed ?? false;
    // Rebuilt after the commit tail, as Apply does: the write's own refresh read an uncommitted page.
    await getWikiIndex({ root: entry.root, refresh: true }).catch(() => null);
    return c.json({
      ok: true,
      page: target.relPath,
      decision,
      committed,
      // `uncommitted` (Done's shape): the commit failed, so the page carries edits no commit holds.
      ...commitFailureFields(result.commit ?? { committed: false }),
    });
  }
}

export function registerWikiDecisionInboxRoute(
  app: Hono,
  config: Config,
  depsFor: () => DecisionInboxDeps = () => realDecisionInboxDeps(config),
  guards?: DecisionCloseGuards,
): void {
  if (guards) registerDecisionCloseRoute(app, config, depsFor, guards);
  app.get(DECISION_INBOX_PATH, async (c) => {
    const wiki = c.req.query("wiki")?.trim();
    if (!wiki) return c.json({ error: "wiki is required" }, 400);
    const deps = depsFor();
    try {
      const registry = deps.registry();
      const scope = await triageScope({
        workMapWikis: deps.workMapWikis(),
        answerWikis: deps.answerConfig().wikis,
        entryOf: (name) => registry.find((e) => e.name.toLowerCase() === name.toLowerCase()),
      });
      const verdict = scopeVerdict(scope, wiki);
      if ("reason" in verdict) return c.json({ error: `no decision inbox here: ${verdict.reason}` }, 404);
      return c.json(await readDecisionInbox(verdict.entry, deps, answerAuthorFor(c, deps.answerConfig().owner)));
    } catch (err) {
      log.error("The decision inbox for {wiki} failed: {error}", { wiki, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the decision inbox could not be read" }, 500);
    }
  });
}
