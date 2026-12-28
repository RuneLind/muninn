/**
 * What a view drawn from the pod's slim effort file (`.efforts.json`, plan
 * `muninn-wiki-rail-tabs`, slice 5) may never say: the file holds ids, names,
 * states, pages, tree edges and an earlier entry's `lastWork` day, so every
 * text about the work map, an organize run, activity, confidence, themes,
 * related efforts, the Your work card or a page's age is made up there.
 *
 * One list for the unit guard (`wiki-efforts-slim.test.ts`) and the browser
 * spec (`e2e/wiki-nais-read.spec.ts`). The patterns run over visible text:
 * names and titles in a fixture must not contain these words.
 */

export const SLIM_NEVER: readonly RegExp[] = [
  /work[- ]?map|arbeidskart|\bthe map\b/i,
  /organi[sz]/i,
  /\b(the|a|last|later|next|nightly|organize) run\b|nightly/i,
  // `\b` is ASCII-only, so a Norwegian word is bounded by `\p{L}` lookarounds.
  // «økt» in every form and compound («økten», «øktreferanse», «arbeidsøkter»),
  // but not «søkt», «besøkt» or the verb's «økte»: a compound prefix is named,
  // since «arbeidsøkt» and «forsøkt» both have an «s» before «økt».
  /\bcommits?\b|\bsessions?\b|(?<!\p{L})(agent|arbeids|kode|chat|claude|samtale|jobb)?økt(?!e(?!\p{L}))/iu,
  /confidence/i,
  /\btheme/i,
  /Related efforts/i,
  /Your work/i,
  // Forbidden everywhere: the earlier page's own day is taken out first ({@link withoutEarlierDay}).
  /\bworked\b|jobbet/i,
  /Activity, last|Aktivitet, siste|recorded activity|\bno activity\b|ingen aktivitet|active (today|yesterday|\d+ d ago)/i,
  // Ages: «3 d ago», «just now», the rail's compact «22h», «newest page drawn here».
  /\bago\b|just now|\b\d+(m|h|d|w|mo|y)\b|newest (earlier |pinned )?page/i,
  // A zero stated as a fact about work. «0 pages» is the listing's own count
  // (every page moved, or none in no effort), which the pod does hold.
  /\b0 (commits?|sessions?|økt(er)?|days?|active days?)\b|\(0\)/i,
  // The Norwegian ages `relativeDayWords`, `statusAgeWords` and `ageText` print:
  // «i dag», «i går», «for 3 dager siden», «i 81 dager».
  /(?<!\p{L})(i (dag|går)|for \d+ \p{L}+ siden|i \d+ dag(er)?)(?!\p{L})/iu,
  // Their English «today», «yesterday», «for 81 days» («3 days ago» is above).
  /\b(today|yesterday)\b|\bfor \d+ days?\b/i,
];

/** `html` without the earlier effort page's own day: its one
 *  `data-effort-last-active` span, taken out only when it says «last worked
 *  on <lastWork>» (or «sist jobbet med <lastWork>») with the entry's own day.
 *  Every other «worked» stays and is read. */
export function withoutEarlierDay(html: string, lastWork: string | undefined): string {
  if (!lastWork) return html;
  return html.replace(/<span\b[^>]*\bdata-effort-last-active\b[^>]*>([^<]*)<\/span>/, (span, text: string) =>
    text === `last worked on ${lastWork}` || text === `sist jobbet med ${lastWork}` ? "" : span,
  );
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", nbsp: " " };

/** The text a reader sees or hears in `html`: the text between tags, and each
 *  tag's `title` and `aria-label` (a tooltip and a spoken name are printed too). */
export function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, (tag) => {
      const said = [...tag.matchAll(/\s(?:title|aria-label)="([^"]*)"/g)].map((m) => m[1]);
      return ` ${said.join(" ")} `;
    })
    .replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\s+/g, " ");
}

/** The patterns `text` matches, as strings; [] when a slim view says nothing made up. */
export function slimNeverIn(text: string): string[] {
  return SLIM_NEVER.filter((re) => re.test(text)).map(String);
}

/** {@link slimNeverIn} over the visible text of `html`. */
export function slimNeverInHtml(html: string): string[] {
  return slimNeverIn(visibleText(html));
}
