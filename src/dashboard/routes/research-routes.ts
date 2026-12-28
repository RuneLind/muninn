import type { Hono } from "hono";
import type { Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { loggedError, loggedText } from "../../observability/logged-error.ts";
import { renderResearchPage } from "../views/research-page.ts";
import { discoverAllBots, resolveResearchBot, DEFAULT_VARIANT_ID, DEFAULT_VARIANT_LABEL } from "../../bots/config.ts";
import { streamResearchSSE } from "./research-sse.ts";
import { jiraAnalysisPrompt, jiraAnalysisTurnText } from "../../jira/analysis-prompt.ts";
import { resolveProfile } from "../../research/corpus.ts";
import { parseResearchHistory } from "../../research/history-param.ts";
import { enrichCitationsWithPages } from "../../wiki/citation-links.ts";
import { renderResearchAnswerHtml } from "../../wiki/ask-render.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { loadMcpConfig } from "../../ai/mcp-tool-caller.ts";
import { chatState } from "../../chat/state.ts";
import { loadChatConfig } from "../../chat/chat-config.ts";
import { refuseConnector } from "../../chat/connector-refusal.ts";
import { setPendingMessage } from "../../chat/pending-messages.ts";
import { refuseTypedText, scanTypedText, type InputRefusal } from "../../chat/input-scan.ts";
import type { ResearchTurn } from "../../research/answer.ts";
import { getConnector } from "../../db/connectors.ts";
import { createThread, findThreadByName, WikiThreadRefused, type Thread } from "../../db/threads.ts";
import { birthDevRun } from "../../db/dev-runs.ts";
import { isValidUuid } from "../routes/route-utils.ts";
import { knowledgeApiHandler, fetchKnowledgeApi } from "../../ai/knowledge-api-client.ts";
import { parseMcpConfig } from "../../ai/connectors/copilot-mcp.ts";
import { checkMcpServerHealth } from "../../ai/connectors/mcp-health.ts";
import { applyCors, corsHeaders } from "../../auth/cors.ts";
import { requireOwnUser } from "../../auth/guard.ts";
import { getSummaryFactcheck, type SummaryFactcheck } from "../../db/summary-factchecks.ts";
import { buildAskFactcheckNote, buildAskFactcheckRider, parseFactcheckParam } from "../../summaries/factcheck-rider.ts";

const log = getLog("dashboard");

/** Seams for the route test; production uses the defaults. */
export interface ResearchRouteDeps {
  /** The saved summary fact check a `factcheck=` follow-up names. */
  getFactcheck: (collection: string, docId: string) => Promise<SummaryFactcheck | null>;
  stream: typeof streamResearchSSE;
}

/** The 409 for a name a wiki page's Discuss thread holds: no thread id, so the
 *  extension shows `error` instead of its "reuse" dialog. */
function wikiThreadTaken(name: string) {
  return {
    nameTaken: true,
    existingThreadName: name,
    error: `Thread "${name}" is a wiki page's discussion and cannot be opened in chat — ask on its page in the wiki reader.`,
  };
}

const defaultResearchRouteDeps: ResearchRouteDeps = { getFactcheck: getSummaryFactcheck, stream: streamResearchSSE };

/**
 * The Ask rider and decline note for `factcheck=<source>:<docId>`, both "" when
 * the value is unknown or malformed, there is no row, the row has nothing
 * wrong, or the lookup fails.
 */
export async function researchFactcheck(
  param: string | undefined,
  getFactcheck: ResearchRouteDeps["getFactcheck"],
): Promise<{ rider: string; note: string }> {
  const ref = parseFactcheckParam(param);
  if (!ref) return { rider: "", note: "" };
  try {
    const row = await getFactcheck(ref.collection, ref.docId);
    return { rider: buildAskFactcheckRider(row, ref.collection), note: buildAskFactcheckNote(row, ref.collection) };
  } catch (err) {
    log.warn("Research ask: fact-check lookup failed for {doc}: {error}", {
      doc: `${ref.collection}/${ref.docId}`,
      error: loggedError(err),
    });
    return { rider: "", note: "" };
  }
}

export function registerResearchRoutes(
  app: Hono,
  config: Config,
  deps: ResearchRouteDeps = defaultResearchRouteDeps,
): void {
  const KNOWLEDGE_API_URL = config.knowledgeApiUrl;

  app.get("/research", async (c) => {
    return c.html(await renderResearchPage());
  });

  // Research: list available bots. Every connector can synthesize now (synthesis
  // routes through executeOneShot), so all discovered bots are pickable.
  app.get("/api/research/bots", (c) => {
    const bots = discoverAllBots().map((b) => ({ name: b.name }));
    return c.json({ bots });
  });

  // Research Q&A (Claude Learning Center, Research layer): retrieve across the
  // shelf corpus via researchKnowledge, then synthesize one cited answer.
  // SSE over GET so the browser drives it with a plain EventSource; the question
  // rides in the `q` query param and the synthesizing bot in `bot` (defaults to
  // a fast Research bot — see resolveResearchBot; pass an explicit bot to pin one).
  app.get("/api/research/ask", async (c) => {
    const question = (c.req.query("q") ?? "").trim();
    const botName = c.req.query("bot")?.trim();
    if (!question) return c.json({ error: "Missing query parameter: q" }, 400);

    // Corpus profile scopes retrieval to a domain (ai | life). Stateless like
    // history: the page sends profile= on every ask (including follow-ups), so
    // reading it here keeps the whole conversation in-domain. Unknown/missing
    // resolves to the default `ai` profile.
    const profile = resolveProfile(c.req.query("profile"));

    const allBots = discoverAllBots();
    // Honor an explicit ?bot= when it names a real bot; any connector can
    // synthesize (routed through executeOneShot), so no CLI-native filter here.
    // The corpus is fixed, so the synthesis engine is an implementation detail
    // the reader doesn't pick — an unknown name falls back to the fast default.
    const requested = botName ? allBots.find((b) => b.name === botName) : undefined;
    const botConfig = requested ?? resolveResearchBot(allBots);
    if (!botConfig) return c.json({ error: "No bots configured" }, 500);

    // Over SSE: the page's EventSource cannot read a 4xx body. Before the log line.
    // What the user typed, earlier questions included; not the answers replayed beside them.
    const refuse = (r: InputRefusal) =>
      deps.stream(c, { question: "", config, botConfig, history: [], collections: [], preflightError: r.body.error, preflightCode: r.body.code });
    const refusal = await scanTypedText(config, { question });
    if (refusal) return refuse(refusal);
    // An earlier question that is stopped is left out with its answer: the page
    // replays it on every ask, and the user has no way to edit it.
    const history: ResearchTurn[] = [];
    for (const turn of parseResearchHistory(c.req.query("history"))) {
      const earlier = await scanTypedText(config, { question: turn.question });
      if (!earlier) history.push(turn);
      else if (earlier.status !== 422) return refuse(earlier);
    }

    // A follow-up from a summary's doc panel names that summary; its saved
    // fact check rides into the synthesis prompt. Like `profile`, the page
    // sends it on every ask. The route is admin-zone (`src/auth/origin.ts`), so
    // reading any document's row adds nothing to what the caller can reach.
    const { rider: factcheckRider, note: factcheckNote } = await researchFactcheck(c.req.query("factcheck"), deps.getFactcheck);

    log.info("Research ask: bot={bot} profile={profile} turn={turn} factcheck={factcheck} q={q}", {
      bot: botConfig.name,
      profile: profile.label,
      turn: history.length + 1,
      factcheck: factcheckRider !== "",
      q: loggedText(question, 120),
    });

    return deps.stream(c, {
      question,
      config,
      botConfig,
      history,
      collections: profile.collections,
      // Enrich citations whose collection maps to a registered wiki with the
      // matched page name, so the research page can link them into the /wiki
      // reader. Non-wiki collections pass through unchanged.
      enrich: (citations) => enrichCitationsWithPages(citations, getWikiRegistry()),
      // Render the final answer through the shared component-aware markdown
      // pipeline and ship it as a trailing `answer_html` event. The research page
      // swaps its streamed plain text for this (and re-linkifies `[n]` markers
      // client-side). See renderResearchAnswerHtml for why it's not the Ask renderer.
      renderAnswerHtml: (answer) => renderResearchAnswerHtml(answer),
      ...(factcheckRider ? { factcheckRider } : {}),
      ...(factcheckNote ? { factcheckNote } : {}),
    });
  });

  // Research: list jiraAnalysis prompt variants for a bot (Chrome extension dropdown)
  app.get("/api/research/variants", (c) => {
    applyCors(c);
    const botName = c.req.query("bot");
    if (!botName) return c.json({ error: "Missing bot parameter" }, 400);
    const bot = discoverAllBots().find((b) => b.name === botName);
    if (!bot) return c.json({ error: `Bot "${botName}" not found` }, 404);

    const variants: Array<{ id: string; label: string }> = [
      { id: DEFAULT_VARIANT_ID, label: DEFAULT_VARIANT_LABEL },
    ];
    for (const v of bot.prompts?.jiraAnalysisVariants ?? []) {
      variants.push({ id: v.id, label: v.label });
    }
    return c.json({ variants });
  });

  // Research: get KNOWLEDGE_COLLECTIONS for a bot from its .mcp.json
  app.get("/api/research/bot-collections", async (c) => {
    const botName = c.req.query("bot");
    if (!botName) return c.json({ collections: [] });

    const bot = discoverAllBots().find((b) => b.name === botName);
    if (!bot) return c.json({ collections: [] });

    const mcpConfig = await loadMcpConfig(bot.dir);
    if (!mcpConfig?.mcpServers) return c.json({ collections: [] });

    // Look for KNOWLEDGE_COLLECTIONS in any server's env
    for (const server of Object.values(mcpConfig.mcpServers) as Array<{ env?: Record<string, string> }>) {
      const knowledgeCollections = server?.env?.KNOWLEDGE_COLLECTIONS;
      if (knowledgeCollections) {
        const names = knowledgeCollections.split(",").map((s: string) => s.trim()).filter(Boolean);
        return c.json({ collections: names });
      }
    }
    return c.json({ collections: [] });
  });

  // Research browse: tags for a collection
  app.get("/api/research/tags", async (c) => {
    const collection = c.req.query("collection");
    if (!collection) return c.json({ error: "Missing collection parameter" }, 400);
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/tags?collection=${encodeURIComponent(collection)}`);
  });

  // Research browse: documents in a collection
  app.get("/api/research/documents", async (c) => {
    const collection = c.req.query("collection");
    if (!collection) return c.json({ error: "Missing collection parameter" }, 400);
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/collection/${encodeURIComponent(collection)}/documents`, 10000);
  });

  // Research browse: single document
  app.get("/api/research/document/:collection/*", (c) => {
    const collection = c.req.param("collection");
    const docId = c.req.path.split(`/api/research/document/${collection}/`)[1] || "";
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/document/${encodeURIComponent(collection)}/${docId}`);
  });

  // Research browse: similar search
  app.get("/api/research/similar", async (c) => {
    const q = c.req.query("q");
    const collection = c.req.query("collection");
    if (!q) return c.json({ error: "Missing query parameter" }, 400);
    const params = new URLSearchParams({ q, limit: "6" });
    if (collection) params.set("collection", collection);
    return knowledgeApiHandler(c, KNOWLEDGE_API_URL, `/api/search?${params}`, 10000);
  });

  // Research chat: CORS preflight for Chrome extension
  app.options("/api/research/chat", (c) => {
    log.info("CORS preflight for /api/research/chat from {origin}", { origin: c.req.header("origin") || "unknown" });
    return new Response(null, {
      status: 204,
      headers: corsHeaders(c, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type",
      }),
    });
  });

  // Research chat: create thread + send first message via bot chat
  app.post("/api/research/chat", async (c) => {
    applyCors(c);
    const origin = c.req.header("origin") || c.req.header("referer") || "unknown";
    log.info("POST /api/research/chat from {origin}", { origin });

    const body = await c.req.json<{
      bot?: string; title?: string; text: string;
      userId?: string; forceNew?: boolean; description?: string;
      connectorId?: string; promptVariant?: string;
    }>();
    if (!body.text) {
      return c.json({ error: "Missing required field: text" }, 400);
    }
    const refused = await refuseTypedText(c, config, { title: body.title, text: body.text, description: body.description });
    if (refused) return refused;

    const rawTitle = body.title || body.text.slice(0, 80) + (body.text.length > 80 ? "..." : "");
    // Thread names max 50 chars — truncate with ellipsis
    const title = rawTitle.length > 50 ? rawTitle.slice(0, 47) + "..." : rawTitle;

    // Find the requested bot
    const allBots = discoverAllBots();
    if (allBots.length === 0) {
      return c.json({ error: "No bots configured" }, 500);
    }
    const botConfig = (body.bot && allBots.find((b) => b.name === body.bot)) || allBots[0]!;

    // Health-check critical MCP servers before starting analysis
    const mcpServers = parseMcpConfig(botConfig.dir);
    const healthErrors = await checkMcpServerHealth(mcpServers, ["yggdrasil"], botConfig.name);
    if (healthErrors.length > 0) {
      const names = healthErrors.map((e) => e.name).join(", ");
      log.warn("Research blocked — MCP servers not reachable: {names}", { botName: botConfig.name, names });
      return c.json({
        error: `Kan ikke starte analyse — følgende MCP-servere er ikke tilgjengelige: ${names}. Start dem fra dashboardet (Serena-siden) før du kjører en analyse.`,
        unreachableServers: healthErrors,
      }, 503);
    }

    // Resolve userId — require explicit userId when multiple users exist.
    // The claim is replaced by the session identity first: this route creates a
    // conversation AND a real thread owned by the named user, so an unguarded
    // `body.userId` writes rows into a colleague's account. On an authenticating
    // instance the pinned/session id must itself be one of the bot's chat users,
    // or the existing `needsUser` 400 below answers — the honest failure, not a
    // silent fall-through to `botUsers[0]`.
    const own = requireOwnUser(c, body.userId);
    if (!own.ok) return own.response;
    const claimedUserId = own.userId;
    const chatConfig = await loadChatConfig(botConfig.name);
    const botUsers = chatConfig?.users ?? [];
    if (claimedUserId && !botUsers.find((u) => u.id === claimedUserId)) {
      return c.json({
        error: `User "${claimedUserId}" not found for bot "${botConfig.name}"`,
        needsUser: true,
        users: botUsers.map((u) => ({ id: u.id, name: u.name })),
      }, 400);
    }
    if (!claimedUserId && botUsers.length > 1) {
      return c.json({
        error: "Multiple users available — please specify userId",
        needsUser: true,
        users: botUsers.map((u) => ({ id: u.id, name: u.name })),
      }, 400);
    }
    const chatUser = claimedUserId
      ? botUsers.find((u) => u.id === claimedUserId)!
      : botUsers[0];
    if (!chatUser) {
      return c.json({ error: `No user found for bot "${botConfig.name}"` }, 400);
    }

    // Check if thread with this name already exists (unless forceNew requested)
    const normalizedTitle = title.toLowerCase().trim();
    const existingThread = await findThreadByName(chatUser.id, botConfig.name, normalizedTitle);
    // A wiki page's Discuss thread runs on the Discuss engine, never the chat
    // pipeline (Discuss v2, D7): its id is never handed back for /chat to open.
    // The extension shows `error`; `forceNew` still gets a suffixed chat thread.
    if (existingThread?.kind === "wiki" && !body.forceNew) {
      return c.json({ ...wikiThreadTaken(existingThread.name), userId: chatUser.id, botName: botConfig.name }, 409);
    }
    if (existingThread && !body.forceNew) {
      return c.json({
        threadExists: true,
        existingThreadId: existingThread.id,
        existingThreadName: existingThread.name,
        userId: chatUser.id,
        botName: botConfig.name,
      }, 409);
    }

    // If forceNew and thread exists, append timestamp to make name unique
    let threadTitle = title;
    if (existingThread && body.forceNew) {
      const now = new Date();
      const suffix = `-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
      threadTitle = title.length + suffix.length > 50
        ? title.slice(0, 50 - suffix.length) + suffix
        : title + suffix;
    }

    // Find or create conversation in chat state. Deterministic id (the
    // `findOrCreateBotConversation` seam), never `createConversation`: a random
    // shell is invisible to hydrateFromDb and to every off-band broadcaster that
    // addresses `botConversationId(userId, botName)`.
    const conversation = await chatState.findOrCreateBotConversation({
      botName: botConfig.name,
      userId: chatUser.id,
      username: chatUser.name,
    });

    // Validate connectorId if provided (chat page stamps connector on thread select)
    const connectorId = body.connectorId && isValidUuid(body.connectorId) ? body.connectorId : undefined;
    const refusedModel = refuseConnector(c, connectorId ? await getConnector(connectorId) : null);
    if (refusedModel) return refusedModel;

    // Create a dedicated thread for this research
    let thread: Thread;
    try {
      thread = await createThread(chatUser.id, botConfig.name, threadTitle, body.description, connectorId);
    } catch (err) {
      // A wiki thread took the name since the look above, or holds the suffixed one.
      if (err instanceof WikiThreadRefused) {
        return c.json({ ...wikiThreadTaken(threadTitle.toLowerCase().trim()), userId: chatUser.id, botName: botConfig.name }, 409);
      }
      throw err;
    }

    // Birth the dev_run that spans the whole research → build → verify arc
    // (spec-driven dev loop, Phase 0). issue_key = the Jira key (from the title)
    // or the synthetic research-<threadId8> the report/spec paths also use —
    // never NULL, server-authoritative. Best-effort: a failure here must never
    // block starting the research.
    try {
      const issueKey = rawTitle.match(/^([A-Z]+-\d+)/)?.[1] ?? `research-${thread.id.slice(0, 8)}`;
      await birthDevRun({ botName: botConfig.name, userId: chatUser.id, issueKey, threadId: thread.id });
    } catch (err) {
      log.warn("Failed to birth dev_run for research thread {threadId}: {error}", {
        threadId: thread.id,
        error: loggedError(err),
      });
    }

    // Resolve which Jira analysis prompt to use (default vs named variant)
    const variantId = body.promptVariant && body.promptVariant !== DEFAULT_VARIANT_ID ? body.promptVariant : null;
    let jiraPrompt: string;
    if (variantId) {
      const variant = botConfig.prompts?.jiraAnalysisVariants?.find((v) => v.id === variantId);
      if (!variant) {
        return c.json({
          error: `Unknown promptVariant "${variantId}" for bot "${botConfig.name}"`,
        }, 400);
      }
      jiraPrompt = variant.content;
    } else {
      jiraPrompt = jiraAnalysisPrompt(botConfig.prompts);
    }
    const prompt = jiraAnalysisTurnText(jiraPrompt, body.text);

    log.info("Research chat created: {title} | bot={bot} | thread={threadId}", {
      title: loggedText(threadTitle),
      bot: botConfig.name,
      threadId: thread.id,
    });

    // Store pending message — chat page will pick it up and send via normal pipeline
    setPendingMessage(thread.id, prompt, { jiraContent: body.text, title: rawTitle });

    // Index Jira content in knowledge base (fire-and-forget)
    const issueKeyMatch = rawTitle.match(/^([A-Z]+-\d+)/);
    if (issueKeyMatch) {
      fetchKnowledgeApi(config.knowledgeApiUrl, "/api/jira/ingest", {
        timeoutMs: 15_000,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issueKey: issueKeyMatch[1],
          title: rawTitle,
          description: body.text,
        }),
      }).then(() => {
        log.info("Jira indexed: {issueKey}", { issueKey: loggedText(issueKeyMatch[1]!) });
      }).catch((err) => {
        log.warn("Jira ingest failed: {error}", { error: loggedError(err) });
      });
    }

    return c.json({
      threadId: thread.id,
      conversationId: conversation.id,
      chatUrl: `/chat?bot=${encodeURIComponent(botConfig.name)}&thread=${encodeURIComponent(thread.id)}&user=${encodeURIComponent(chatUser.id)}`,
    });
  });
}
