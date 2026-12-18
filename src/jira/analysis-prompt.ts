/**
 * The first turn of a Jira analysis thread, as `POST /api/research/chat` sends
 * it. The model benchmark builds its analysis runs with the same function, so a
 * benchmarked prompt is the one the pod sends.
 */

import type { BotPrompts } from "../bots/config.ts";

export const DEFAULT_JIRA_ANALYSIS_PROMPT = `Analyser denne Jira-oppgaven. Bruk verktøyene dine til å søke i kunnskapsbasen etter relevant dokumentasjon og relaterte Jira-saker.

Gi en oppsummering av:
- Hva oppgaven handler om
- Relevant dokumentasjon du finner i kunnskapsbasen
- Relaterte Jira-saker (epic, linked issues, lignende oppgaver)
- Koblinger til eksisterende arbeid
- Eventuelle mangler eller uklarheter`;

/** The bot's own analysis prompt, or the default. */
export function jiraAnalysisPrompt(prompts: BotPrompts | undefined): string {
  return prompts?.jiraAnalysis ?? DEFAULT_JIRA_ANALYSIS_PROMPT;
}

export function jiraAnalysisTurnText(prompt: string, issueText: string): string {
  return `<!-- research:jira -->\n${prompt}\n\n---\n\n${issueText}`;
}
