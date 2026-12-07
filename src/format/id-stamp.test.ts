/**
 * The renderer's final pass (D8, D12): `data-q-state` on every id-led
 * DecisionLog item and the id nouns before the DecisionLog and Query chips,
 * added after `uniqueLogAnchors` and `retargetQuestionLinks`. The reader's
 * pills count from the stamp; the browser half is `e2e/wiki-lens.spec.ts`.
 */
import { describe, expect, test } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import type { QuestionRenderOptions } from "./question.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

const LABELS = {
  S: { one: "Spørsmål", other: "spørsmål" },
  D: { one: "Beslutning", other: "beslutninger" },
  Q: { one: "Query", other: "queries" },
};
const opts: QuestionRenderOptions = { questionsTo: [], language: "no", answerable: false };
/** The reader path (`renderWikiHtml`): the stamps and the fold classes. */
const R = { reader: true } as const;

/** 11 D items (D1 repeated in a second log), S1 S2 S6 S7 S8 open, S5 closed
 *  with the canonical phrase, S3 struck, S4 with a non-canonical close. */
const ACCEPTANCE_4 = [
  "<DecisionLog>",
  "",
  ...Array.from({ length: 11 }, (_, i) => `- **D${i + 1}** — Beslutning nummer ${i + 1}.`),
  "- **S1** — Åpent spørsmål.",
  "- **S2** — Åpent spørsmål to.",
  "- ~~**S3** — Strøket.~~",
  "- **S5** — Lukket 07.10 (D10).",
  "- **S6** — Åpent.",
  "- **S7** — Åpent.",
  "- **S8** — Åpent.",
  "",
  "</DecisionLog>",
  "",
  "<DecisionLog>",
  "",
  "- **D1** — Gjentatt.",
  "",
  "</DecisionLog>",
].join("\n");

const items = (html: string) =>
  [...html.matchAll(/<li class="dl-item[^"]*"(?: value="\d+")? id="([^"]+)" data-q-state="(\w+)"(?: data-q-open)?>(?:<span class="id-noun" data-reader-only>[^<]*<\/span> )?<a class="dl-id" href="#\1">([^<]*)<\/a>/g)].map(
    (m) => ({ anchor: m[1]!, state: m[2]!, id: m[3]! }),
  );

describe("<Fold for=…> and the agent-context titles (D5, D22)", () => {
  test("the text renderers print a for= fold in full, as any fold", () => {
    const md = '<Fold title="Samtalen" for="dev">\n\nThe whole log.\n\n</Fold>';
    for (const out of [formatTelegramHtml(md), formatSlackMrkdwn(md), formatEmailHtml(md)]) {
      expect(out).toContain("Samtalen");
      expect(out).toContain("The whole log.");
      expect(out).not.toContain("dev");
    }
  });
});
