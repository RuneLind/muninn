import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import type { StreamProgressCallback } from "../ai/stream-parser.ts";
import { getLog } from "../logging.ts";
import { parseCaptureSummary } from "../utils/summary-parser.ts";
import { ingestSummary, runCaptureOneShot } from "../summaries/summarizer-shared.ts";
import { appendLinksSection, prepareLinksAnswer } from "../summaries/links-section.ts";
import { finishTextLinks, linkTraceAttrs, prepareTextLinks, type TextLinksDeps } from "../summaries/text-links-run.ts";
import { textLinksPromptSection } from "../summaries/text-links.ts";
import { buildArticleSystemPrompt } from "./prompt.ts";
import { triggerSourceDraftFromCapture } from "../gardener/source-drafter-run.ts";
import {
  attachRun,
  updateStatus,
  appendText,
  setCategory,
  setSimilar,
  completeJob,
  failJob,
} from "./state.ts";

const log = getLog("article", "summarizer");

export async function summarizeArticle(
  jobId: string,
  title: string,
  url: string,
  author: string,
  articleText: string,
  config: Config,
  botConfig: BotConfig,
  /** Test seam for the links' network half (`t.co` lookups, repo lines). */
  linkDeps: TextLinksDeps = {},
): Promise<void> {
  try {
    // 1. Summarize with Claude
    updateStatus(jobId, "summarizing");

    // The text's links (plan muninn-summary-links, PR 2): every `t.co` URL
    // resolved under one shared budget and spelled as its target, then the
    // candidates numbered for the model's `LINKS:` pick. With none, both
    // prompts are byte-identical to before links existed.
    // A link to the article's own address (its headline, say) is not listed.
    const textLinks = await prepareTextLinks(articleText, linkDeps, url || undefined);
    const linksStep = textLinks.links.length > 0;
    // Only surface the context lines we actually have — a pasted article may
    // carry no url and no author. The composition is `./prompt.ts`.
    const systemPrompt = buildArticleSystemPrompt({
      ...(linksStep ? { linksStep } : {}),
      title,
      ...(author ? { author } : {}),
      ...(url ? { url } : {}),
    });

    const onProgress: StreamProgressCallback = (event) => {
      if (event.type === "text_delta") {
        appendText(jobId, event.text);
      }
    };

    const result = await runCaptureOneShot({
      toolSurface: "none",
      source: "article",
      jobId,
      title,
      url, // required string on the trace; "" when no URL was pasted
      prompt: textLinks.text + textLinksPromptSection(textLinks.links),
      systemPrompt,
      config,
      botConfig,
      attachRun,
      onProgress,
      extraTraceAttrs: linkTraceAttrs(textLinks),
    });

    // 2. Parse response. The `LINKS:` line comes out before the envelope
    //    parse, wherever the model put it; the section is the summary's last
    //    block, built only from the ids the model picked (no by-rule placement
    //    for a text — plan muninn-summary-links, PR 2).
    const prepared = prepareLinksAnswer(result.result);
    const { category, summary: parsed } = parseCaptureSummary(prepared.text);
    setCategory(jobId, category);
    const finishedLinks = await finishTextLinks(textLinks.links, prepared.pick, linkDeps);
    const summary = appendLinksSection(parsed, finishedLinks.section);
    if (finishedLinks.unknownIds.length > 0) {
      log.warn("The LINKS line for job {jobId} named id(s) {ids} the list does not have — dropped", {
        jobId,
        ids: finishedLinks.unknownIds.join(", "),
      });
    }

    log.info("Summarized article {title}: category={category}, {tokens} output tokens", {
      title,
      category,
      tokens: result.outputTokens,
    });

    // 3. Ingest into knowledge base (best-effort). url/author are optional at
    // the huginn `/api/articles/ingest` endpoint — omit them when absent so a
    // URL-less doc forks rather than being keyed on an empty url.
    updateStatus(jobId, "ingesting");

    let ingestedDocId: string | undefined;
    const notSaved = await ingestSummary({
      knowledgeApiUrl: config.knowledgeApiUrl,
      ingestPath: "/api/articles/ingest",
      collection: "article-summaries",
      body: {
        title,
        summary,
        category,
        ...(url ? { url } : {}),
        ...(author ? { author } : {}),
        date: new Date().toISOString().split("T")[0],
      },
      onSimilar: (similar) => setSimilar(jobId, similar),
      onIngested: (info) => {
        ingestedDocId = info.filePath;
      },
    });

    // 4. Complete
    completeJob(jobId, summary, category, notSaved);

    // 5. Fire-and-forget: draft a per-article source page from this summary. NO
    //    fallback id — a pasted article often has no url, so without huginn's stored
    //    file_path there's no keyable id (skip rather than coerce). This is the first
    //    real user of the URL-less pending-ingestion callout path (`url: ""`). Skips
    //    silently when the bot has no wikiDir; never fails the job.
    if (ingestedDocId) {
      triggerSourceDraftFromCapture(botConfig, {
        collection: "article-summaries",
        docId: ingestedDocId,
        url,
        body: summary,
        sourceTitle: title,
        category,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error("Article summarization failed for job {jobId}: {error}", { jobId, error: msg });
    failJob(jobId, msg);
  }
}
