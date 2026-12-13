/**
 * Every `code` `POST /api/wiki/quiz/verdict` answers with, its two middleware
 * refusals included (`bad_content_type`, `too_large`). The quiz view gives each
 * a Norwegian and an English text (`QuizWords.saveErrors`), and
 * `src/dashboard/routes/wiki-quiz.test.ts` pins this list against the route.
 */
export const QUIZ_VERDICT_ERROR_CODES = [
  "bad_content_type",
  "too_large",
  "bad_request",
  "bad_revision",
  "bad_text",
  "comment_too_long",
  "no_wiki",
  "not_in_group",
  "owner_unset",
  "quiz_unavailable",
  "no_quiz",
  "unknown_question",
  "not_your_audience",
  "question_changed",
  "bad_verdict",
  "bad_option",
  "comments_not_stored",
  "scanner_unavailable",
  "rate_limited",
  "scanner_refused",
  "stale",
  "store_failed",
] as const;

export type QuizVerdictErrorCode = (typeof QUIZ_VERDICT_ERROR_CODES)[number];
