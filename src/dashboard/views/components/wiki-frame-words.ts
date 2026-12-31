/**
 * The words of the frame around a wiki's pages: the page list, the bar, the
 * right pane, the start view and every message, in both languages on one line,
 * so leaving one out is a type error. An article's own blocks have their words
 * beside them (`QuestionLanguage`). What only an owner's tools show is English
 * (`src/dashboard/reference/notes.md`, «The frame's language»).
 */
import { EFFORT_STATE_WORDS, PLAN_STATE_WORDS } from "../../../format/quiet-header.ts";
import type { QuestionLanguage } from "../../../format/question-labels.ts";
import { escHtml as esc } from "./escape.ts";
import { ISSUE_STATUS_EN } from "./wiki-issue-status.ts";
import { railLanguage } from "./wiki-reader-language.ts";
import type { ListState } from "./wiki-refresh.ts";
import { startBoxWords } from "./wiki-start-box-model.ts";

const t = <T>(en: T, no: T): Record<QuestionLanguage, T> => ({ en, no });
const same = (s: string): string => s;
const s = (n: number): string => (n === 1 ? "" : "s");
const ant = (n: number, en: string, flere: string): string => `${n} ${n === 1 ? en : flere}`;
const sider = (n: number): string => ant(n, "side", "sider");
const upper = (x: string): string => x.charAt(0).toUpperCase() + x.slice(1);

/** One and many of the page types a wiki has without its own words for them. */
const TYPES_NO: Readonly<Record<string, readonly [string, string]>> = {
  concept: ["begrep", "Begreper"],
  entity: ["egennavn", "Egennavn"],
  source: ["kilde", "Kilder"],
  analysis: ["analyse", "Analyser"],
  explainer: ["forklaring", "Forklaringer"],
  note: ["notat", "Notater"],
  plan: ["plan", "Planer"],
  report: ["rapport", "Rapporter"],
  blog: ["blogg", "Blogger"],
  project: ["prosjekt", "Prosjekter"],
  page: ["side", "Sider"],
};
/** The states neither `PLAN_STATE_WORDS` nor `EFFORT_STATE_WORDS` holds. */
const STATES_NO: Readonly<Record<string, string>> = {
  "in flight": "pågår", unmarked: "uten status", earlier: "tidligere", retired: "utgått", done: "ferdig", "parked?": "på vent?", archive: "arkiv", blog: "blogg",
  page: "side", pages: "sider", new: "ny", rising: "økende", steady: "jevn", fading: "avtagende",
};
const own = <T>(map: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);
function stateNo(word: string): string {
  const known = own(STATES_NO, word) ?? own(PLAN_STATE_WORDS.no, word) ?? own(EFFORT_STATE_WORDS.no, word);
  return known ? known.toLowerCase() : word.replace(/^(\d+) proposed$/, "$1 foreslått");
}
/** The wiki's own word for a type (`typeLabels`), which the server puts on a Norwegian wiki's page. */
function ownType(type: string): string | undefined {
  const labels = (globalThis as { __WIKI_TYPE_LABELS__?: Readonly<Record<string, string>> }).__WIKI_TYPE_LABELS__ ?? {};
  return (own(labels, type) ?? own(labels, type.trim().toLowerCase()))?.trim() || undefined;
}
/** A role is a type's built-in word: `typeLabels` names the types of pages, not what a page is in an effort. */
const roleNo = (role: string): string => own(TYPES_NO, role.trim().toLowerCase())?.[0] ?? role;
/** The one place a type gets its word: the wiki's own as it is written, else the built-in one, one or many. */
const typeNo = (type: string, many = false, unknown = type): string => ownType(type) ?? own(TYPES_NO, type.trim().toLowerCase())?.[many ? 1 : 0] ?? unknown;

/** What a reader is told when a request fails, for its technical reason (`HTTP 401: unauthorized`, `Failed to fetch`). */
const failed = (text: string) => (_said: string, why: string): string => (/^HTTP 401\b/.test(why) ? startBoxWords("no").loggedOut : text);

/** The server's reasons (`wiki-graph.ts`): only the last can be tried again. */
const graphFailedNo = (said: string, why: string): string =>
  /relates to that issue$|^HTTP 400\b.* is not a .* key$/.test(why)
    ? "Ingen sider i wikien handler om denne saken. Se om saksnummeret er riktig."
    : /no wiki page for/.test(why) ? "Denne siden finnes ikke i wikien." : failed("Grafen kan ikke vises. Prøv igjen om litt.")(said, why);
const [LOADING_PAGES_NO, NO_PAGES_CAME_NO, COPYING_NO] = ["Henter sidene …", "Kunne ikke hente sidene.", "Wikien blir hentet nå. Noen sider kan mangle."];
/** What a list with nothing in it says; `filtered` when the wiki has pages. */
const nothingNo = (filtered: string) => (pages: ListState): string =>
  ({ some: filtered, empty: "Wikien har ingen sider ennå.", loading: LOADING_PAGES_NO, failed: NO_PAGES_CAME_NO, starting: COPYING_NO })[pages];

const RELATIONS_NO: Readonly<Record<string, string>> = {
  stamped: "registrert", declared: "oppgitt", "created here": "opprettet her", title: "tittel", "file name": "filnavn", link: "lenke", tag: "stikkord", mention: "nevnt",
};
const REASONS_NO: Readonly<Record<string, string>> = { "cites this page": "viser til denne siden", "cited by this page": "denne siden viser til den" };

/** An age as the list prints it (`now`, `3h`, `2d`, `2026-05-26`) in a sentence. */
const agoEn = (age: string): string => (age === "now" ? "just now" : /^\d+[hd]$/.test(age) ? `${age} ago` : `on ${age}`);
const ageNo = (age: string): string => (age === "now" ? "nå" : age.replace(/^(\d+)h$/, "$1 t").replace(/^(\d+)d$/, "$1 d"));
const agoNo = (age: string): string =>
  age === "now" ? "nå nettopp" : age.replace(/^1h$/, "for 1 time siden").replace(/^(\d+)h$/, "for $1 timer siden").replace(/^1d$/, "i går").replace(/^(\d+)d$/, "for $1 dager siden");

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_NO = ["Januar", "Februar", "Mars", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Desember"];

const WORDS = {
  // ── The head of the page list ──
  search: t("Search titles, aliases, tags, paths…", "Søk i titler, stikkord og filnavn …"),
  domainAll: t("All", "Alle"),
  domainAi: t("AI", "KI"),
  domainLife: t("Life", "Livet"),
  sortUpdated: t("Recently updated", "Sist oppdatert"),
  sortCreated: t("Recently added", "Sist lagt til"),
  sortWorked: t("Worked on", "Sist jobbet med"),
  sortLinks: t("Most linked", "Flest lenker"),
  sortTitle: t("Title A–Z", "Tittel A–Å"),
  filters: t("Filters", "Filtre"),
  options: t("View options", "Visning"),
  families: t("group families", "samle sider som hører sammen"),
  familiesTitle: t("Fold stem families into one row — and the archive by month", "Vis sider som hører sammen på én rad, og arkivet per måned"),
  byEffort: t("group by effort", "samle etter innsats"),
  byEffortTitle: t("Fold Activity under the work map's efforts", "Samle sidene i Aktivitet under innsatsene de hører til"),
  byTheme: t("group by theme", "samle etter tema"),
  byThemeTitle: t("Fold Activity under the theme map's themes", "Samle sidene i Aktivitet under temaene de hører til"),
  turnOff: t("Turn off", "Slå av"),
  resizeList: t("Resize the page list", "Endre bredden på sidelisten"),
  resizePane: t("Resize the side pane", "Endre bredden på panelet til høyre"),
  resizeHow: t("Drag or use ← → to resize · double-click or Home to reset", "Dra, eller bruk ← →, for å endre bredden. Dobbeltklikk eller Home for å nullstille"),
  pagesButton: t("Pages", "Sider"),
  pagesButtonTitle: t("Show or hide the page list", "Vis eller skjul sidelisten"),

  // ── The panes ──
  loadingWiki: t("Loading wiki…", "Henter wikien …"),
  exitFocus: t("Exit focus", "Avslutt fokus"),
  leaveFocus: t("Leave focus (Esc)", "Avslutt fokus (Esc)"),
  focus: t("Focus (F)", "Fokus (F)"),
  connections: t("Connections", "Koblinger"),
  showConnections: t("Show connections (])", "Vis koblinger (])"),
  hideConnections: t("Hide connections (])", "Skjul koblinger (])"),
  selectPage: t("Select a page to see its connections.", "Velg en side for å se koblingene."),
  noConnections: t("Connections unavailable.", "Koblingene kan ikke vises."),
  noPageOpen: t("No page open.", "Ingen side er åpen."),
  loading: t("Loading…", "Henter …"),
  none: t("None", "Ingen"),
  linkedFrom: t("Linked from", "Lenket fra"),
  linksTo: t("Links to", "Lenker til"),
  strongestOf: t((n: number, all: number) => `strongest ${n} of ${all} — full lists below`, (n, all) => `de ${n} sterkeste av ${all}, hele listen står under`),
  issuesNotDrawn: t((n: number) => `+${n} issue${s(n)} not drawn`, (n) => `+${ant(n, "sak", "saker")} som ikke vises`),
  movedWith: t("Moved with", "Endret sammen med"),
  movedWithTitle: t("Committed together with this page in the last 28 days (sweeps of 10+ files left out)", "Lagret sammen med denne siden de siste 28 dagene (ikke lagringer med 10 filer eller flere)"),
  sharedCommits: t((n: number) => `${n} shared commit${s(n)}`, (n) => `lagret sammen ${ant(n, "gang", "ganger")}`),

  // ── Related pages ──
  related: t((n: number) => `Related work (${n})`, (n) => `Relaterte sider (${n})`),
  relatedOrder: t("Order related work", "Rekkefølge på relaterte sider"),
  strongest: t("Strongest", "Sterkest"),
  newest: t("Newest", "Nyest"),
  hop: t((title: string) => `Show what ${title} is related to`, (title) => `Vis hva ${title} er relatert til`),
  hopTitle: t("Its related work", "Sider som er relatert til denne"),
  hopFailed: t("Related work unavailable.", "Relaterte sider kan ikke vises."),
  hopNone: t((via: string) => `Nothing else is related to ${via}.`, (via) => `Ingen andre sider er relatert til ${via}.`),
  hopHead: t((via: string) => `Related to ${via}`, (via) => `Relatert til ${via}`),
  nOf: t((n: number, all: number) => `${n} of ${all}`, (n, all) => `${n} av ${all}`),
  linkStrength: t((both: boolean) => `link ${both ? "both ways" : "one way"}`, (both) => `lenke ${both ? "begge veier" : "én vei"}`),
  prStrength: t((n: number) => `${n} shared PRs`, (n) => `${n} felles PR-er`),
  sessionStrength: t((n: number) => `${n} shared session${s(n)}`, (n) => ant(n, "felles økt", "felles økter")),
  decimal: t((x: number) => x.toFixed(1), (x) => x.toFixed(1).replace(".", ",")),
  of: t("of", "av"),
  /** Why a page is related, as the server words it. */
  reason: t(same, (r) => own(REASONS_NO, r) ?? r.replace(/^shares session /, "deler økt ").replace(/^shares /, "deler ")),
  inSeries: t((name: string) => `In the ${name} series`, (name) => `I serien ${name}`),

  // ── The start view ──
  startTitle: t("Knowledge Wiki", "Wiki"),
  startIntro: t(
    "Browse by search and filters on the left, or start from a hub below. Click any wikilink to follow connections.",
    "Finn en side med søket og filtrene i sidelisten, eller begynn med en av sidene under. Lenkene i en side fører videre til andre sider.",
  ),
  hubs: t("Hubs", "Flest lenker"),
  timeline: t("Timeline", "Tidslinje"),
  hubHead: t((type: string) => `Top ${type.toLowerCase()} by connections`, (type) => `${type} med flest lenker`),
  hubHeadAll: t("Top pages by connections", "Sider med flest lenker"),
  hubNone: t("No linked pages yet — this wiki has no resolvable internal links.", "Ingen sider er lenket til ennå."),
  hubLinks: t((n: number) => `${n} pages link here`, (n) => `${sider(n)} lenker hit`),
  timelineNone: t((_pages: ListState) => "No dated pages match the current filters.", nothingNo("Ingen sider med dato passer med filtrene.")),
  nNew: t((n: number) => `${n} new`, (n) => ant(n, "ny", "nye")),
  nUpdated: t((n: number) => `${n} updated`, (n) => ant(n, "oppdatert", "oppdaterte")),

  // ── The bar and the head of a page ──
  backToOverview: t("Back to the overview", "Tilbake til oversikten"),
  breadcrumb: t("Breadcrumb", "Du er her"),
  copy: t((path: string) => `Copy ${path}`, (path) => `Kopier ${path}`),
  copyNothing: t("Nothing to copy", "Ingenting å kopiere"),
  copyPath: t((path: string) => `Copy this page's file path${path ? `: ${path}` : ""}`, (path) => `Kopier filstien til siden${path ? `: ${path}` : ""}`),
  copied: t("Copied", "Kopiert"),
  copyFailed: t("Copy failed", "Kunne ikke kopiere"),
  showInList: t("Show in list", "Vis i sidelisten"),
  showThisInList: t("Show this page in the list", "Vis denne siden i sidelisten"),
  updated: t("upd", "oppdatert"),
  openSource: t("Open source ↗", "Åpne kilden ↗"),
  projectPages: t((n: number, project: string) => `${n} page${s(n)} about ${project}`, (n, project) => `${sider(n)} om ${project}`),
  projectPagesTitle: t("Show only this project's pages", "Vis bare sidene i dette prosjektet"),
  followups: t("has open follow-ups", "har åpne oppfølgingspunkter"),
  life: t("life", "livet"),
  /** A link to a place in the same page: its card's button, and the way back. */
  goTo: t("Go to ↓", "Gå til ↓"),
  goBack: t("↩ Back", "↩ Tilbake"),
  goBackTitle: t("Back to where you were", "Tilbake til der du var"),

  // ── When something cannot be shown ──
  /** Each takes what the English text says of the reason, then the reason for {@link withWhy}. */
  pageFailed: t((said: string, _why: string) => `Failed to load page: ${said}`, failed("Kunne ikke hente siden. Prøv igjen om litt.")),
  pageRefused: t((said: string, _why: string) => said, failed("Kunne ikke hente siden. Prøv igjen om litt.")),
  /** For an HTML page, which said nothing of its own before: a Markdown page in English shows the server's word. */
  loggedOut: t(startBoxWords("en").loggedOut, startBoxWords("no").loggedOut),
  pageGone: t(same, () => "Denne siden finnes ikke i wikien."),
  wikiFailed: t((said: string, _why: string) => `Failed to load wiki: ${said}`, failed("Kunne ikke hente wikien. Prøv igjen om litt.")),
  areasFailed: t((said: string, _why: string) => `Couldn’t load the areas${said ? `: ${said}` : "."}`, failed("Kunne ikke hente områdene.")),
  /** `html` with the reason it does not name as its hover; the English texts name theirs. */
  withWhy: t((html: string, _why: string) => html, (html, why) => (why ? `<span title="${esc(why)}">${html}</span>` : html)),
  wikiMissing: t(
    (wiki: string) => `Wiki directory not found for <code>${wiki}</code>. Check its configured path exists on disk.`,
    (wiki) => `Fant ikke sidene til wikien <code>${wiki}</code>. Si fra til den som drifter den.`,
  ),
  wikiUnknown: t(
    (wiki: string, _why: string) => `No wiki named <code>${wiki}</code>. Add it as a bot <code>wikiDir</code> or a <code>WIKI_EXTRA</code> entry.`,
    (wiki, why) => failed(`Kunne ikke hente wikien <code>${wiki}</code>. Prøv igjen om litt, eller si fra til den som drifter den.`)("", why),
  ),
  mirrorStarting: t("Copying this wiki from the bucket — pages may be missing.", COPYING_NO),
  mirrorDegraded: t(
    (n: number) => `Copy may be out of date: ${n > 0 ? `${n} page${s(n)} or file${s(n)} could not be updated` : "the last update was incomplete"};`,
    (n) => `Wikien kan være utdatert: ${n > 0 ? `${ant(n, "side eller fil", "sider eller filer")} ble ikke oppdatert` : "den siste oppdateringen ble ikke ferdig"};`,
  ),
  mirrorFailing: t("Copy may be out of date: the bucket does not answer;", "Wikien kan være utdatert: den får ikke hentet nye sider;"),
  mirrorRefused: t("Copy is no longer updated from the bucket;", "Wikien blir ikke oppdatert lenger;"),
  mirrorOther: t("Copy may be out of date;", "Wikien kan være utdatert;"),
  mirrorSince: t((ago: string) => `last complete update ${ago}.`, (ago) => `siste fullstendige oppdatering var ${ago}.`),
  mirrorNever: t("no complete update yet.", "den er ikke ferdig hentet ennå."),
  mirrorAgo: t(
    (n: number, unit: "now" | "min" | "h" | "d") => (unit === "now" ? "just now" : `${n} ${unit} ago`),
    (n, unit) => (unit === "now" ? "for et øyeblikk siden" : `for ${unit === "min" ? ant(n, "minutt", "minutter") : unit === "h" ? ant(n, "time", "timer") : ant(n, "dag", "dager")} siden`),
  ),

  // ── The filters ──
  allFolders: t("All folders", "Alle mapper"),
  rootFolder: t("(root)", "(uten mappe)"),
  allTypes: t("All types", "Alle typer"),
  allStatus: t("All status", "Alle statuser"),
  allProjects: t("All projects", "Alle prosjekter"),
  allIssues: t("All issues", "Alle saker"),
  moreIssues: t((n: number) => `+${n} issues`, (n) => `+${ant(n, "sak", "saker")}`),
  moreTags: t((n: number) => `+${n} tags`, (n) => `+${n} stikkord`),
  less: t("less", "færre"),
  hasFollowups: t((n: number) => `⚑ has follow-ups ${n}`, (n) => `⚑ har oppfølging ${n}`),
  hasFollowupsTitle: t("Only pages with open follow-ups", "Bare sider med åpne oppfølgingspunkter"),
  waiting: t((n: number) => `✋ waiting on you ${n}`, (n) => `✋ venter på deg ${n}`),
  waitingTitle: t("Only pages with a step waiting on you (a NextMoves you lane)", "Bare sider med et steg som venter på deg"),

  // ── The page list ──
  activity: t("Activity", "Aktivitet"),
  pinned: t("Pinned", "Festet"),
  otherPages: t("Other pages", "Andre sider"),
  otherMatches: t("Other matches", "Andre treff"),
  aboutWiki: t("Bookkeeping", "Om wikien"),
  notPlaced: t("Not in an effort yet", "Ikke i en innsats ennå"),
  earlierWork: t("Earlier work", "Tidligere arbeid"),
  openEnds: t("Open ends", "Uferdige"),
  finished: t("Finished", "Ferdig"),
  sectionFold: t((folded: boolean, label: string) => `${folded ? "Show" : "Hide"} the ${label.toLowerCase()} pages`, (folded, label) => `${folded ? "Vis" : "Skjul"} sidene under ${label}`),
  noMatch: t((_pages: ListState) => "No pages match.", nothingNo("Ingen sider passer.")),
  pin: t("Pin this page", "Fest denne siden"),
  unpin: t("Unpin this page", "Løsne denne siden"),
  newTag: t("NEW", "NY"),
  newTagTitle: t("New page", "Ny side"),
  jiraOpensAll: t("the Jira filter shows every matching page", "Jira-filteret viser alle sidene som passer"),
  openPageHere: t((what: "group" | "section") => `the open page is in this ${what}`, () => "siden du leser er her"),
  /** Why a row is in Activity. `why` is the English sentence with its score; `age` the change's age. */
  activityWhy: t(
    (a: { why: string; kind: "new" | "changed"; via: string; type: string; age: string }) => a.why,
    (a) => `${a.via ? `${upper(typeNo(a.type))} «${a.via}» ` : ""}${a.via ? (a.kind === "new" ? "opprettet" : "endret") : a.kind === "new" ? "Opprettet" : "Endret"} ${agoNo(a.age)}`,
  ),
  latestPlan: t("newest plan in this series that is not retired", "nyeste gjeldende plan i serien"),
  attached: t((n: number) => `${n} attached`, (n) => `${n} vedlagt`),
  superseded: t((n: number) => `${n} superseded`, (n) => `${n} erstattet`),
  foldsUnder: t((folded: boolean) => `${folded ? "Show" : "Hide"} what folds under this page`, (folded) => `${folded ? "Vis" : "Skjul"} sidene som hører til denne`),
  newerInside: t(" (something inside changed after this page)", " (noe av dette er endret etter denne siden)"),
  pairedBy: t(
    (by: string, parent: string) =>
      by === "superseded"
        ? `Superseded by "${parent}"`
        : `Attached under "${parent}"${by === "stem" ? " — same name, same folder" : by === "suffix" ? " — a prototype of it" : by === "link" ? " — embedded in the page" : ""}`,
    (by, parent) =>
      by === "superseded"
        ? `Erstattet av «${parent}»`
        : `Hører til «${parent}»${by === "stem" ? ": samme navn og mappe" : by === "suffix" ? ": en prototype av den" : by === "link" ? ": vist inne i siden" : ""}`,
  ),
  inMonth: t((label: string) => `In ${label}`, (label) => `I ${label}`),
  inEffort: t((name: string, theme: boolean) => `In the ${name} ${theme ? "theme" : "effort"}`, (name, theme) => `I ${theme ? "temaet" : "innsatsen"} ${name}`),
  inFamily: t((name: string) => `In the ${name} family`, (name) => `Hører sammen med ${name}`),
  groupFold: t(
    (folded: boolean, name: string, series: boolean) => `${folded ? "Show" : "Hide"} the ${name} ${series ? "series" : "pages"}`,
    (folded, name, series) => `${folded ? "Vis" : "Skjul"} ${series ? "serien" : "sidene i"} ${name}`,
  ),
  nMore: t((n: number) => `+${n} more`, (n) => `+${n} til`),
  showFewer: t("Show fewer", "Vis færre"),
  fewerOf: t((name: string) => `Show the first pages of ${name} only`, (name) => `Vis bare de første sidene i ${name}`),
  moreOf: t((n: number, name: string) => `Show the other ${n} ${n === 1 ? "page" : "pages"} of ${name}`, (n, name) => `Vis ${sider(n)} til i ${name}`),
  moreOfSeries: t((n: number) => `Show the other ${n} ${n === 1 ? "member" : "members"} of this series`, (n) => `Vis ${sider(n)} til i serien`),
  jump: t(
    (key: string, own: number, refs: number, shown: number) =>
      `${key} · ${[own === 1 ? "issue page" : own ? `${own} issue pages` : "", refs ? `${refs} referencing page${s(refs)}` : ""].filter(Boolean).join(" + ") || "no pages"}${shown ? ` (showing ${shown})` : ""}`,
    (key, own, refs, shown) =>
      `${key} · ${[own === 1 ? "sakens egen side" : own ? `${own} sider om saken` : "", refs ? `${refs === 1 ? "1 side" : `${refs} sider`} som nevner den` : ""].filter(Boolean).join(" + ") || "ingen sider"}${shown ? ` (viser ${shown})` : ""}`,
  ),
  /** The list's tabs and what stands under them. */
  pageList: t("Page list", "Sideliste"),
  tabEfforts: t("Efforts", "Innsatser"),
  tabThemes: t("Themes", "Temaer"),
  tabLatest: t("Latest", "Nyeste"),
  tabEarlier: t("Earlier", "Tidligere"),
  nEfforts: t((n: number) => `${n} effort${s(n)}`, (n) => ant(n, "innsats", "innsatser")),
  nThemes: t((n: number) => `${n} theme${s(n)}`, (n) => ant(n, "tema", "temaer")),
  nPages: t((n: number) => `${n} page${s(n)}`, sider),
  nSeries: t((n: number) => `${n} series`, (n) => ant(n, "serie", "serier")),
  nInNoEffort: t((n: number) => `${n} page${s(n)} in no effort`, (n) => `${sider(n)} uten innsats`),
  nFinished: t((n: number) => `${n} finished`, (n) => `${n} ferdig`),
  nOpenEnds: t((n: number) => `${n} open end${s(n)}`, (n) => ant(n, "uferdig", "uferdige")),
  nEarlierEfforts: t((n: number) => `${n} earlier effort${s(n)}`, (n) => ant(n, "tidligere innsats", "tidligere innsatser")),
  collapseAll: t("Collapse all", "Lukk alle"),
  collapseAllTitle: t("Close every open heading", "Lukk alle åpne overskrifter"),
  chipAll: t("All", "Alle"),
  chipAllTitle: t("Every earlier effort", "Alle tidligere innsatser"),
  chipOpenTitle: t("Earlier efforts with a plan in flight, blocked or proposed, or with something waiting on you", "Tidligere innsatser med en plan som pågår, er blokkert eller er foreslått, eller med noe som venter på deg"),
  chipFinishedTitle: t("Earlier efforts with no open end", "Tidligere innsatser der alt er ferdig"),
  chipNone: t("Not in an effort", "Uten innsats"),
  chipNoneTitle: t("Plans, reports and blogs that no effort holds", "Planer, rapporter og blogger som ikke hører til en innsats"),
  chipsLabel: t("Show in Earlier", "Vis i Tidligere"),
  filtersHide: t("The filters hide the open page", "Filtrene skjuler siden du leser"),
  openHere: t("Open:", "Åpen:"),
  showIn: t((title: string, tab: string) => `Show ${title} in ${tab}`, (title, tab) => `Vis ${title} i ${tab}`),
  goIn: t((tab: string) => `in ${tab} →`, (tab) => `i ${tab} →`),
  moreInList: t((n: number) => `${n} more ${n === 1 ? "page" : "pages"} in this list`, (n) => `${sider(n)} til i listen`),
  showNMore: t((n: number) => `Show ${n} more`, (n) => `Vis ${n} til`),
  earlierFailed: t("The list of earlier efforts could not be read, so none are shown here.", "Kunne ikke lese listen over tidligere innsatser, så ingen vises her."),
  showInEffort: t((name: string, theme: boolean) => `Show this page in its ${theme ? "theme" : "effort"}: ${name}`, (name, theme) => `Vis siden i ${theme ? "temaet" : "innsatsen"} ${name}`),
  inName: t((name: string) => `in ${name}`, (name) => `i ${name}`),
  day: t(
    { undated: "Undated", today: "Today", yesterday: "Yesterday", week: "This week", month: "Earlier this month", months: MONTHS_EN },
    { undated: "Uten dato", today: "I dag", yesterday: "I går", week: "Denne uken", month: "Tidligere denne måneden", months: MONTHS_NO },
  ),
  role: t((role: string, theme: boolean) => `Role in the ${theme ? "theme" : "effort"}: ${role}`, (role, theme) => `Rolle i ${theme ? "temaet" : "innsatsen"}: ${role}`),

  // ── An effort in the list, and its page ──
  openOrClose: t("Open or close", "Åpne eller lukk"),
  effortNewest: t(
    (age: string, which: "earlier" | "drawn" | "pinned") =>
      which === "earlier"
        ? `newest earlier page ${age === "now" ? "just now" : /^\d{4}-/.test(age) ? `on ${age}` : `${age} ago`}`
        : `${which === "drawn" ? "newest page" : "newest pinned page"} drawn here ${age === "now" ? "just now" : age + " ago"}`,
    (age, which) => `${which === "earlier" ? "nyeste tidligere side" : which === "drawn" ? "nyeste side" : "nyeste festede side"} ${agoNo(age)}`,
  ),
  effortMoves: t((n: number, theme: boolean) => `✋ ${n} in ${theme ? "Worth a look" : "Needs you"}`, (n, theme) => `✋ ${n} ${theme ? "verdt en titt" : "venter på deg"}`),
  nEarlierPages: t((n: number) => `${n} earlier page${s(n)}`, (n) => ant(n, "tidligere side", "tidligere sider")),
  summaryOfThe: t((name: string, theme: boolean) => `Summary of the ${theme ? "theme" : "effort"}: ${name}`, (name, theme) => `Om ${theme ? "temaet" : "innsatsen"} ${name}`),
  whatAbout: t((theme: boolean) => `What this ${theme ? "theme" : "effort"} is about`, (theme) => `Hva ${theme ? "temaet" : "innsatsen"} handler om`),
  openEffort: t((name: string, theme: boolean) => `Open the ${theme ? "theme" : "effort"} page: ${name}`, (name, theme) => `Åpne siden til ${theme ? "temaet" : "innsatsen"} ${name}`),
  open: t("Open →", "Åpne →"),
  openPop: t((theme: boolean) => `Open ${theme ? "theme" : "effort"} →`, (theme) => `Åpne ${theme ? "temaet" : "innsatsen"} →`),
  summary: t((name: string) => `Summary: ${name}`, (name) => `Sammendrag: ${name}`),
  next: t("Next", "Neste"),
  whyTogether: t("Why together", "Hvorfor samlet"),
  forced: t((why: string) => `Open: ${why}`, (why) => `Åpen: ${why}`),
  earlierPagesOf: t((folded: boolean, name: string) => `${folded ? "Show" : "Hide"} the earlier pages of ${name}`, (folded, name) => `${folded ? "Vis" : "Skjul"} de tidligere sidene i ${name}`),
  earlierInEffort: t("Earlier in this effort", "Tidligere i innsatsen"),
  /** Around the series' name, which is bold. */
  earlierInSeries: t(["Earlier in the ", " series"], ["Tidligere i serien ", ""]),
  effortPages: t("Pages", "Sider"),
  inShort: t("In short", "Kort fortalt"),
  subEfforts: t("Sub-efforts", "Del-innsatser"),
  derivedFrom: t((title: string) => `Derived from ${title}`, (title) => `Bygger på ${title}`),
  nGone: t((n: number) => ` (${n} no longer in the wiki)`, (n) => ` (${n} finnes ikke lenger i wikien)`),
  olderPages: t("Older pages of this effort.", "Eldre sider i innsatsen."),
  movedOut: t("Moved to another effort", "Flyttet til en annen innsats"),
  movedOutNote: t("These pages name another effort in their own <code>effort:</code>.", "Disse sidene oppgir selv at de hører til en annen innsats."),
  movedTo: t("moved to", "flyttet til"),
  noPagesHere: t(
    (moved: number, gone: number) =>
      moved > 0 && gone > 0
        ? `None of this effort’s pages are here now: ${moved} moved to another effort, ${gone} no longer in the wiki.`
        : moved > 0 ? "Every page of this effort moved to another effort." : gone > 0 ? "None of this effort’s pages are in the wiki any more." : "This effort has no pages.",
    (moved, gone) =>
      moved > 0 && gone > 0
        ? `Ingen av sidene er her nå: ${moved} er flyttet til en annen innsats, og ${gone} finnes ikke lenger i wikien.`
        : moved > 0 ? "Alle sidene er flyttet til en annen innsats." : gone > 0 ? "Ingen av sidene finnes lenger i wikien." : "Innsatsen har ingen sider.",
  ),
  effortNoLinks: t("The published efforts carry no connections.", "Innsatsene her har ingen koblinger."),
  effortGone: t("This effort is not among the published efforts.", "Denne innsatsen finnes ikke her."),
  effortGoneMatch: t("It may continue as", "Den kan ha fortsatt som"),
  pagesDeclaring: t("Pages that declare it", "Sider som sier at de hører til den"),
  lastWorkedOn: t((day: string) => `last worked on ${day}`, (day) => `sist jobbet med ${day}`),
  mapLoading: t("Loading the published efforts…", "Henter innsatsene …"),
  mapNone: t("This wiki has no published efforts, so it has no effort pages.", "Denne wikien har ingen innsatser."),
  mapUnreadable: t("The published efforts can’t be read here.", "Innsatsene kan ikke leses her."),
  mapFailed: t((said: string, _why: string) => `Couldn’t load the published efforts${said ? `: ${said}` : "."}`, failed("Kunne ikke hente innsatsene.")),
  mapNoneShort: t("No published efforts.", "Ingen innsatser."),
  retry: t("Retry", "Prøv igjen"),

  // ── A series on the shelf of earlier work ──
  censusShown: t((n: number, all: number) => `${n} of ${all} shown`, (n, all) => `viser ${n} av ${all}`),
  censusIn: t((n: number, name: string, first: boolean) => `${n}${first ? ` page${s(n)}` : ""} in ${name}`, (n, name, first) => `${first ? sider(n) : n} i ${name}`),
  censusRest: t((n: number) => `${n} not shown`, (n) => `${n} vises ikke`),
  shelfNewest: t((age: string) => `newest ${age}`, (age) => `nyeste ${age}`),
  shelfFold: t((folded: boolean) => `${folded ? "Show" : "Hide"} the earlier work`, (folded) => `${folded ? "Vis" : "Skjul"} tidligere arbeid`),
  show: t("Show", "Vis"),
  hide: t("Hide", "Skjul"),
  newestPage: t((ago: string) => `newest page ${ago}`, (ago) => `nyeste side ${ago}`),
  waitingOnYou: t((n: number) => `✋ ${n} waiting on you`, (n) => `✋ ${n} venter på deg`),
  noDate: t("No date", "Uten dato"),
  locale: t("en-US", "nb-NO"),

  // ── Words that stand in for a wiki's own ──
  type: t(same, (type) => typeNo(type)),
  roleWord: t(same, roleNo),
  /** A type's heading; `label` is the listing's word for it. */
  typeLabel: t((_type: string, label: string) => label, (type, label) => typeNo(type, true, label)),
  state: t(same, stateNo),
  /** A fold's counts, `2 in-flight · 1 shipped`. */
  rollup: t((parts: readonly { n: number; word: string }[]) => parts.map((p) => `${p.n} ${p.word}`).join(" · "), (parts) => parts.map((p) => `${p.n} ${stateNo(p.word)}`).join(" · ")),
  age: t(same, ageNo),
  ago: t(agoEn, agoNo),
  retiredToggle: t("Show retired ({n})", "Vis utgåtte ({n})"),
  retired: t("Retired", "Utgått"),
  supersededBy: t("Superseded by", "Erstattet av"),

  // ── Find pages ──
  find: t("Find pages", "Finn sider"),
  findPlaceholder: t("Where to?", "Hvor vil du?"),
  findFilters: t(`Narrow it with type:plan, in:"series", age:<14 or #tag.`, `Avgrens med in:"serie", age:<14 eller #stikkord.`),
  findResults: t("Results", "Treff"),
  findLoading: t("Loading pages…", LOADING_PAGES_NO),
  findFailed: t("Couldn't load pages.", NO_PAGES_CAME_NO),
  findChip: t((n: number | null) => `Only the pages in this series${n === null ? "" : ` (${n})`}`, (n) => `Bare sidene i denne serien${n === null ? "" : ` (${n})`}`),
  findTabs: t("Look in", "Let i"),
  findTab: t({ all: "All", pages: "Wiki pages", plans: "Plans", slides: "Slides" }, { all: "Alt", pages: "Wikisider", plans: "Planer", slides: "Lysbilder" }),
  findSlide: t("Slide", "Lysbilde"),
  findSlides: t((n: number) => `On the slides · ${n === 1 ? "1 video" : `${n.toLocaleString("en")} videos`}`, (n) => `På lysbildene · ${n === 1 ? "1 video" : `${n} videoer`}`),
  findSlidesReading: t("Looking on the slides…", "Leter på lysbildene…"),
  findSlidesFailed: t("Could not look on the slides.", "Fikk ikke lett på lysbildene."),
  findSlidesNone: t("No slide says that.", "Det står ikke på noe lysbilde."),
  findSlidesEmpty: t("Type a word that stood on a slide.", "Skriv et ord som sto på et lysbilde."),
  findSlidesAll: t((q: string) => `All slides with «${q}»`, (q) => `Alle lysbilder med «${q}»`),
  findSlidesAllWhat: t("The page for searching slides.", "Siden for å søke i lysbilder."),
  findSlideAt: t((at: string) => `at ${at} in the video`, (at) => `${at} ut i videoen`),
  findKeys: t({ choose: "choose", open: "open", newTab: "new tab", tabs: "look in", close: "close" }, { choose: "velg", open: "åpne", newTab: "ny fane", tabs: "let i", close: "lukk" }),
  findMore: t((n: number) => `${n} more — narrow the query`, (n) => `${n} til. Skriv flere ord for å få færre treff`),
  findPartial: t((words: string) => `without ${words}`, (words) => `uten ${words}`),
  findPartials: t("Not every word", "Ikke alle ordene"),
  findSuperseded: t((title: string) => `replaced by ${title}`, (title) => `erstattet av ${title}`),
  findRetired: t("retired", "utgått"),
  findNoOwn: t("None of muninn's own pages has that name.", "Ingen av muninns egne sider heter det."),
  findLast: t("Opened last", "Åpnet sist"),
  findGoTo: t("Go to", "Gå til"),
  findFurther: t("Look further", "Let videre"),
  findTexts: t((q: string) => `Search the texts for «${q}»`, (q) => `Søk i tekstene etter «${q}»`),
  findTextsWhat: t("By meaning, in everything muninn has saved.", "Etter mening, i alt muninn har lagret."),
  findToday: t("Today so far", "I dag så langt"),
  findTodayWhat: t("What was saved, what is new and what waits, up to now.", "Hva som er lagret, hva som er nytt og hva som venter."),
  findDrafts: t("Drafts that wait for a yes or no", "Utkast som venter på ja eller nei"),
  findDraftsWhat: t("Wiki pages a model has drafted and that need you.", "Wikisider en modell har skrevet utkast til."),
  findWaits: t((wiki: string) => `What waits for you in ${wiki}`, (wiki) => `Hva som venter på deg i ${wiki}`),
  findWaitsWhat: t("The wiki's first page, with open questions and steps.", "Forsiden i wikien, med åpne spørsmål og steg."),
  findChat: t((bot: string) => `The latest chat${bot ? ` with ${bot}` : ""}`, (bot) => `Den siste samtalen${bot ? ` med ${bot}` : ""}`),
  findChatWhat: t("Opens Chat in the conversation that was used last.", "Åpner Chat i samtalen som ble brukt sist."),
  /** Why a page is there, when its title does not hold the words. `x` is marked up. */
  findAlias: t((x: string) => `also called ${x}`, (x) => `også kalt ${x}`),
  findSeries: t((x: string) => `in the series ${x}`, (x) => `i serien ${x}`),
  findTagged: t((x: string) => `tagged ${x}`, (x) => `merket ${x}`),
  findFile: t((x: string) => `the file is ${x}`, (x) => `filen heter ${x}`),
  findDay: t(
    (kind: "saved" | "worked" | "updated" | "added", day: string) => `${{ saved: "saved", worked: "worked on", updated: "changed", added: "made" }[kind]} ${day}`,
    (kind, day) => `${{ saved: "lagret", worked: "arbeidet med", updated: "endret", added: "laget" }[kind]} ${day}`,
  ),
  findLinks: t((n: number) => (n === 1 ? "1 page links here" : `${n.toLocaleString("en")} pages link here`), (n) => `${sider(n)} lenker hit`),
  findInSeries: t((x: string) => `series ${x}`, (x) => `serien ${x}`),
  findWaiting: t((n: number) => (n === 1 ? "1 step waits for you" : `${n} steps wait for you`), (n) => `${n} steg venter på deg`),

  // ── Issues ──
  issues: t("Issues", "Saker"),
  relation: t(same, (r) => own(RELATIONS_NO, r) ?? r),
  inferred: t("inferred", "antatt"),
  also: t("also", "også"),
  issueOpen: t((key: string, tracker: string) => `Open ${key} in ${tracker}`, (key, tracker) => `Åpne ${key} i ${tracker}`),
  issueNotListed: t((key: string) => `${key} is not in this wiki's Jira index — no filter and no link until the page list refreshes`, (key) => `${key} er ikke i sidelisten ennå, så den kan ikke filtreres på`),
  issueNotKey: t((key: string) => `${key} is not a Jira key — no filter, no Jira link`, (key) => `${key} er ikke et saksnummer i Jira`),
  issuePages: t((key: string) => `Show every page serving ${key}`, (key) => `Vis alle sidene om ${key}`),
  issueUpdated: t(ISSUE_STATUS_EN.issueUpdated, (label, day) => `Sist oppdatert i ${label} ${day}, ved siste henting`),
  issueCaptured: t(ISSUE_STATUS_EN.issueCaptured, "ved siste henting"),
  issueUnknown: t(ISSUE_STATUS_EN.issueUnknown, "status ikke hentet"),
  issueUnknownTitle: t(ISSUE_STATUS_EN.issueUnknownTitle, (label) => `Saken er ikke hentet fra ${label}`),
  issueKnown: t("huginn's Jira corpus holds this issue", "Saken er hentet fra Jira"),
  issueNoStatus: t(ISSUE_STATUS_EN.issueNoStatus, "uten status"),
  issueNoPlan: t("no plan", "ingen plan"),
  issueThisPlan: t("this page is the plan", "denne siden er planen"),
  issuePlan: t("plan:", "plan:"),
  issueEpic: t("epic", "epic"),
  issueNone: t("None counted", "Ingen"),
  issueAlso: t("also linked:", "lenket til:"),
  issueMentioned: t("mentioned:", "nevnt:"),
  costSessions: t(
    (n: number, more: boolean) => `${n}${more ? "+" : ""} ${n === 1 && !more ? "session mentions" : "sessions mention"} it`,
    (n, more) => `nevnt i ${n}${more ? "+" : ""} ${n === 1 && !more ? "økt" : "økter"}`,
  ),
  costNone: t("no costed session", "uten kostnad"),
  costNotTracked: t("not tracked", "økter telles ikke"),
  costCap: t("cost not read", "kostnad ikke hentet"),
  costDeadline: t("cost not read (timed out)", "kostnad ikke hentet (tok for lang tid)"),
  costUnreachable: t("cost unavailable", "kostnad kan ikke vises"),
  costNotTrackedTitle: t("the session ledger records mentions only for some projects, not this one", "Øktene telles bare for noen prosjekter, ikke for dette"),
  costCapTitle: t("only the page's first keys are priced", "Bare de første sakene på siden får en kostnad"),
  costTitle: t("every session that mentions the key, at its full cost — a session mentioning several keys counts under each", "Alle økter som nevner saken, med hele kostnaden. En økt som nevner flere saker, telles på hver av dem"),

  // ── The graph ──
  graph: t("Graph", "Graf"),
  graphTitle: t("Graph mode (g)", "Vis som graf (g)"),
  graphLoading: t("Loading graph…", "Henter grafen …"),
  graphFailed: t((said: string, _why: string) => said || "Graph unavailable.", graphFailedNo),
  graphLane: t({ issue: "Issues", page: "Pages", session: "Sessions", pr: "PRs" }, { issue: "Saker", page: "Sider", session: "Økter", pr: "PR-er" }),
  graphLaneOne: t({ issue: "Issue", page: "Page", session: "Session", pr: "PR" }, { issue: "Sak", page: "Side", session: "Økt", pr: "PR" }),
  graphLevel: t({ 1: "Issues and pages", 2: "+ sessions", 3: "+ PRs" }, { 1: "Saker og sider", 2: "+ økter", 3: "+ PR-er" }),
  graphHops: t((n: number) => `${n} hop${s(n)}`, (n) => `${n} steg`),
  graphRoot: t("Rooted at", "Ut fra"),
  graphLanes: t("Lanes", "Kolonner"),
  graphDepth: t("Depth", "Dybde"),
  graphNone: t("none", "ingen"),
  graphNode: t("Node details", "Om det valgte"),
  graphIssue: t((label: string) => `${label} issue`, (label) => `Sak i ${label}`),
  graphFirst: t({ sessions: "the first $ sessions", nodes: "the first $ nodes", edges: "the first $ edges" }, { sessions: "de $ første øktene", nodes: "de $ første punktene", edges: "de $ første linjene" }),
  graphCut: t(
    (parts: string[]) => `Graph cut short: it shows ${parts.join(" and ") || "a part of the walk"}. Lower the depth or the lanes to see all of it.`,
    (parts) => `Grafen er forkortet: den viser ${parts.join(" og ") || "bare en del"}. Velg mindre dybde eller færre kolonner for å se alt.`,
  ),
  graphNoLedger: t("No session ledger on this host: sessions show their ids, and PRs come only from the pages.", "Øktene vises bare med id her, og PR-ene er bare de sidene nevner."),
  graphLedgerSlow: t("The session ledger timed out: some sessions show their ids only.", "Listen over økter svarte for sent, så noen økter vises bare med id."),
  graphLedgerDown: t("The session ledger did not answer: some sessions show their ids only.", "Listen over økter svarte ikke, så noen økter vises bare med id."),
  graphLedgerPart: t("The merge ledger answered only in part: some session–PR edges may be missing.", "Bare en del av listen over økter ble hentet, så noen linjer mellom økter og PR-er kan mangle."),
  graphFocus: t("Focus here", "Vis ut fra denne"),
  graphCounted: t((n: number) => `${n} page${s(n)} count it`, (n) => `${sider(n)} om saken`),
  graphOpenIn: t((tracker: string) => `Open in ${tracker} ↗`, (tracker) => `Åpne i ${tracker} ↗`),
  graphOpen: t("Open", "Åpne"),
  graphOpenSession: t("Open session ↗", "Åpne økten ↗"),
  graphOpenPr: t("Open PR ↗", "Åpne PR-en ↗"),
  graphCost: t((cost: string) => `cost ${cost}`, (cost) => `kostnad ${cost}`),
  graphFrom: t((day: string) => `from ${day}`, (day) => `fra ${day}`),
  graphNotInLedger: t("not in the ledger", "ikke i listen over økter"),
  graphNotLooked: t("not looked up", "ikke slått opp"),
  graphMerged: t((day: string) => `merged ${day}`, (day) => `flettet inn ${day}`),
  graphUnconfirmed: t("merge unconfirmed", "usikkert om den er flettet inn"),
  close: t("Close", "Lukk"),
};

export type FrameWords = { [K in keyof typeof WORDS]: (typeof WORDS)[K]["en"] };
const pick = (lang: QuestionLanguage) => Object.fromEntries(Object.entries(WORDS).map(([key, word]) => [key, word[lang]])) as unknown as FrameWords;
const BY_LANGUAGE: Record<QuestionLanguage, FrameWords> = { en: pick("en"), no: pick("no") };

/** The frame's words in the open wiki's language; the server names it. */
export function frameWords(lang: QuestionLanguage = railLanguage()): FrameWords {
  return BY_LANGUAGE[lang];
}
