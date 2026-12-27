import type { Config } from "../config.ts";
import { saveMemory } from "../db/memories.ts";
import { generateEmbedding } from "../ai/embeddings.ts";
import { runHaikuExtraction } from "../ai/haiku-extraction.ts";
import type { TraceContext } from "../tracing/index.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { HaikuBackend } from "../ai/haiku-direct.ts";
import { getLog } from "../logging.ts";
import { fillTemplate } from "../utils/fill-template.ts";
import { neutralizePromptFence } from "../utils/prompt-fence.ts";
import { loggedText } from "../observability/logged-error.ts";

const log = getLog("memory");

interface ExtractionInput {
  userId: string;
  botName: string;
  userMessage: string;
  assistantResponse: string;
  sourceMessageId?: string;
  connector?: ConnectorType;
  haikuBackend?: HaikuBackend;
}

interface ExtractionResult {
  worth_remembering: boolean;
  summary?: string;
  tags?: string[];
  scope?: 'personal' | 'shared';
}

const EXTRACTION_PROMPT = `You are a memory extraction system. Analyze this conversation exchange and decide if it contains information worth remembering for future conversations.

Worth remembering: facts about the user, preferences, decisions, project details, important context, recurring topics, team processes, organizational knowledge.
NOT worth remembering: greetings, thanks, simple factual lookups, small talk.

If worth remembering, also classify the scope:
- "personal": About this specific user — their preferences, projects, schedule, opinions, personal context.
- "shared": General knowledge useful to anyone — company processes, team decisions, technical standards, organizational facts.

Respond with ONLY valid JSON (no markdown fences):
{"worth_remembering": false}
or
{"worth_remembering": true, "summary": "Brief 1-sentence summary", "tags": ["tag1", "tag2"], "scope": "personal"}

User said: """
{USER_MESSAGE}
"""

Assistant replied: """
{ASSISTANT_RESPONSE}
"""`;

export function extractMemoryAsync(input: ExtractionInput, _config: Config, traceContext?: TraceContext): void {
  const prompt = fillTemplate(EXTRACTION_PROMPT, {
    USER_MESSAGE: neutralizePromptFence(input.userMessage),
    ASSISTANT_RESPONSE: neutralizePromptFence(input.assistantResponse),
  });

  runHaikuExtraction<ExtractionResult>({
    spanName: "memory_extraction",
    source: "memory",
    entrypoint: "jarvis-memory",
    botName: input.botName,
    userId: input.userId,
    prompt,
    connector: input.connector,
    haikuBackend: input.haikuBackend,
    log,
    traceContext,
    onResult: async (result, tracer) => {
      // A memory worth keeping must have a summary, but tags are optional —
      // gating on `!result.tags` silently dropped keepable memories whenever
      // Haiku omitted the field. Default to [] instead. (mirrors goals/detector.ts)
      if (!result.worth_remembering || !result.summary) {
        tracer?.finish("ok", { worthRemembering: false });
        return;
      }
      const tags = result.tags ?? [];

      const embedding = await generateEmbedding(result.summary);
      if (!embedding) {
        log.warn("Embedding generation returned null for memory — saving without embedding (will not appear in semantic search)", { botName: input.botName, summary: loggedText(result.summary) });
      }

      await saveMemory({
        userId: input.userId,
        botName: input.botName,
        content: `User: ${input.userMessage}\nAssistant: ${input.assistantResponse}`,
        summary: result.summary,
        tags,
        sourceMessageId: input.sourceMessageId,
        embedding,
        scope: result.scope === 'shared' ? 'shared' : 'personal',
      });

      tracer?.finish("ok", {
        worthRemembering: true,
        summary: result.summary,
        tags,
        scope: result.scope ?? "personal",
      });
    },
  });
}
