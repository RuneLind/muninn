import { describe, expect, test } from "bun:test";
import { historicPillLabel } from "./wiki-report-blocks.ts";
import { HEAD_WORDS } from "../../../format/quiet-header.ts";
import { prStateWord } from "../../../format/decision-views.ts";
import type { ProvenancePayload } from "../../../wiki/provenance.ts";
import { sourcePanelClientScript } from "../../../chat/views/components/source-panel-client.ts";
import { areaWords } from "./wiki-areas.ts";
import { boardClientScript } from "./wiki-board-client.ts";
import { wikiClientScript } from "./wiki-client.ts";
import { mirrorStatusText } from "./wiki-mirror-status.ts";
import { costLine, provLineHtml, railListHtml } from "./wiki-provenance-view.ts";
import { SWITCH_TITLE } from "./wiki-lens.ts";
import { railHelpHtml } from "./wiki-rail-lens-view.ts";
import { frameWords } from "./wiki-frame-words.ts";

const [en, no] = [frameWords("en"), frameWords("no")];

describe("the words of the frame", () => {
  test("every entry has a Norwegian text of its own", () => {
    const SAME = ["graphLaneOne: PR", "issuePlan: plan:", "issueEpic: epic"]; // the same word in both
    // The first arguments of an entry that takes something else than numbers and names.
    const TAKES: Record<string, unknown[]> = {
      state: ["shipped"], type: ["concept"], roleWord: ["concept"], typeLabel: ["concept", "Concepts"], relation: ["link"], reason: ["cites this page"], age: ["3h"], ago: ["3h"], decimal: [1.5], findDay: ["saved", "zq"],
      activityWhy: [{ why: "zq", kind: "new", via: "", type: "", age: "3h" }], rollup: [[{ n: 1, word: "shipped" }]], graphCut: [["zq"]], withWhy: ["zq", "zq"], hubHead: ["zq"], sectionFold: [true, "zq"], effortNewest: ["3h", "earlier"],
    };
    const said = (word: unknown, key: string, n: number) => {
      const text = typeof word === "function" ? word(...(TAKES[key] ?? [n, n, n, n])) : word;
      return typeof text === "object" ? Object.values(text) : [text];
    };
    const left = Object.keys(en).flatMap((key) => [0, 1, 2].flatMap((n) => {
      const [english, norwegian] = [en, no].map((w) => said(w[key as keyof typeof w], key, n));
      return english!.flatMap((text, i) => (JSON.stringify(text) === JSON.stringify(norwegian![i]) ? [`${key}: ${text}`] : []));
    }));
    expect([...new Set(left)].sort()).toEqual(SAME.sort());
  });

  test("a status, a type and a relation the table knows are said in Norwegian; any other stands as written", () => {
    expect(["in-flight", "shipped", "cooling", "retired", "3 proposed", "zq", "constructor"].map(no.state)).toEqual(["pågår", "levert", "hviler", "utgått", "3 foreslått", "zq", "constructor"]);
    expect(["concept", "Report", "zq"].map(no.type)).toEqual(["begrep", "rapport", "zq"]);
    expect(["file name", "zq"].map(no.relation)).toEqual(["filnavn", "zq"]);
    expect(["in-flight", "concept"].map(en.state)).toEqual(["in-flight", "concept"]);
  });

  test("a type's heading: the built-in word is translated, one that is not built in stands", () => {
    expect([no.typeLabel("concept", "Concepts"), no.typeLabel("zq", "Zq"), no.typeLabel("zq", "zq"), en.typeLabel("concept", "Concepts")]).toEqual(["Begreper", "Zq", "zq", "Concepts"]);
  });

  test("the wiki's own word for a type, one and many, also when it is the type itself; English wikis have the words they had", () => {
    const page = globalThis as { __WIKI_TYPE_LABELS__?: Record<string, string> };
    page.__WIKI_TYPE_LABELS__ = { concept: "Zqideer", report: "Report", source: " " };
    try {
      expect(["concept", "Concept", "report", "source", "constructor"].map(no.type)).toEqual(["Zqideer", "Zqideer", "Report", "kilde", "constructor"]);
      expect([no.typeLabel("concept", "Concepts"), no.typeLabel("report", "Report"), no.typeLabel("source", "Sources")]).toEqual(["Zqideer", "Report", "Kilder"]);
      expect(no.activityWhy({ why: "", kind: "new", via: "Zq", type: "concept", age: "now" })).toBe("Zqideer «Zq» opprettet nå nettopp");
      expect([en.type("concept"), en.typeLabel("concept", "Concepts")]).toEqual(["concept", "Concepts"]);
    } finally {
      delete page.__WIKI_TYPE_LABELS__;
    }
  });

  test("an age, alone and in a sentence", () => {
    const ages = ["now", "1h", "3h", "1d", "2d", "2026-05-26"];
    expect(ages.map(no.age)).toEqual(["nå", "1 t", "3 t", "1 d", "2 d", "2026-05-26"]);
    expect(ages.map(no.ago)).toEqual(["nå nettopp", "for 1 time siden", "for 3 timer siden", "i går", "for 2 dager siden", "2026-05-26"]);
    expect(ages.map(en.ago)).toEqual(["just now", "1h ago", "3h ago", "1d ago", "2d ago", "on 2026-05-26"]);
  });

  test("one and many", () => {
    expect([no.nPages(1), no.nPages(2), no.nSeries(1), en.nPages(1), en.nPages(2)]).toEqual(["1 side", "2 sider", "1 serie", "1 page", "2 pages"]);
  });

  test("why a row is in Activity: the change and its age, without the score", () => {
    const row = { why: "zq scored 4.2", kind: "changed" as const, via: "", type: "", age: "2d" };
    expect(no.activityWhy(row)).toBe("Endret for 2 dager siden");
    expect(no.activityWhy({ ...row, kind: "new", via: "Zq", type: "report", age: "now" })).toBe("Rapport «Zq» opprettet nå nettopp");
    expect(en.activityWhy(row)).toBe("zq scored 4.2");
  });

  test("a score has the comma or point of its language", () => {
    expect([no.decimal(1.25), en.decimal(1.25)]).toEqual(["1,3", "1.3"]);
  });

  test("one word for one thing, here and in the older tables", () => {
    expect([no.type("entity"), no.typeLabel("entity", "Entities"), no.hubHead(no.typeLabel("entity", "Entities"))]).toEqual(["egennavn", "Egennavn", "Egennavn med flest lenker"]);
    expect([no.openEnds, no.nOpenEnds(1), no.nOpenEnds(2), no.issueUnknown, no.costNotTracked]).toEqual(["Uferdige", "1 uferdig", "2 uferdige", "status ikke hentet", "økter telles ikke"]);
    expect([no.graphMerged("2026-05-26"), prStateWord("merged", "no")]).toEqual(["flettet inn 2026-05-26", "flettet inn"]);
    expect(HEAD_WORDS.no.aboutTitle).toContain("stikkord");
    expect(SWITCH_TITLE.no).toContain("øktenes kostnad");
    expect(railHelpHtml("no", false, null).html).toContain("bygger på den");
  });

  test("a wait and a failure say «Henter» and «Kunne ikke hente», never «Laster»", () => {
    const why = "HTTP 500";
    const said = [no.loading, no.loadingWiki, no.mapLoading, no.findLoading, no.graphLoading, areaWords("no").loading, no.findFailed, no.pageFailed("", why), no.pageRefused("", why), no.wikiFailed("", why), no.areasFailed("", why), no.mapFailed("", why)];
    expect(said.filter((x) => !/^(Henter|Kunne ikke hente) ?/.test(x))).toEqual([]);
  });

  test("when a mirrored wiki was last fetched whole, after what did not come with it", () => {
    const page = globalThis as { __WIKI_LANGUAGE__?: string };
    page.__WIKI_LANGUAGE__ = "no";
    const now = 1e12;
    try {
      const since = (ms: number) => mirrorStatusText({ health: "degraded", lastSuccessAt: now - ms, consecutiveFailures: 1, failedObjects: 1 }, now);
      const start = "Wikien kan være utdatert: 1 side eller fil ble ikke oppdatert; siste fullstendige oppdatering var for ";
      expect([0, 6e4, 9e5, 36e5, 108e5, 3 * 864e5].map(since)).toEqual(["et øyeblikk", "1 minutt", "15 minutter", "1 time", "3 timer", "3 dager"].map((x) => `${start}${x} siden.`));
    } finally {
      delete page.__WIKI_LANGUAGE__;
    }
  });

  test("a wiki that is not there is for the one who runs it; a request that failed can be tried again", () => {
    expect(no.wikiMissing("zq")).toBe("Fant ikke sidene til wikien <code>zq</code>. Si fra til den som drifter den.");
    expect(no.wikiUnknown("zq", "HTTP 500")).toBe("Kunne ikke hente wikien <code>zq</code>. Prøv igjen om litt, eller si fra til den som drifter den.");
  });

  test("a graph that is not shown: the issue no page is about, a page that is gone, any other", () => {
    const said = (why: string) => no.graphFailed("", why);
    expect(said("HTTP 404: no page in this wiki relates to that issue")).toBe("Ingen sider i wikien handler om denne saken. Se om saksnummeret er riktig.");
    expect(said('HTTP 400: root "jira:zq" is not a Jira key')).toBe(said("HTTP 404: no page in this wiki relates to that issue"));
    expect(said('HTTP 404: no wiki page for relPath "zq.md"')).toBe("Denne siden finnes ikke i wikien.");
    expect([said("HTTP 500"), said("Failed to fetch")]).toEqual(Array(2).fill("Grafen kan ikke vises. Prøv igjen om litt."));
    expect(en.graphFailed("no page in this wiki relates to that issue", "HTTP 404")).toBe("no page in this wiki relates to that issue");
  });

  test("the reason in a hover is text, whatever stands in it", () => {
    expect(no.withWhy("<b>zq</b>", `"><img src=x> & 'zq'`)).toBe('<span title="&quot;&gt;&lt;img src=x&gt; &amp; &#39;zq&#39;"><b>zq</b></span>');
  });

  test("the pill that counts the historic sections", () => {
    expect([1, 2].map((n) => historicPillLabel(n, "no"))).toEqual(["↻ 1 historisk del", "↻ 2 historiske deler"]);
    expect([1, 2].map((n) => historicPillLabel(n, "en"))).toEqual(["↻ 1 historic", "↻ 2 historic"]);
  });

  test("a list with nothing to show says that the wiki has no pages only when that is known", () => {
    const page = globalThis as { __WIKI_LANGUAGE__?: string };
    const STATES = ["some", "empty", "loading", "failed", "starting"] as const;
    const said = () => STATES.map((x) => [railListHtml("", "", x).replace(/<[^>]+>/g, ""), frameWords().timelineNone(x)]);
    expect(said()).toEqual(STATES.map(() => ["No pages match.", "No dated pages match the current filters."]));
    page.__WIKI_LANGUAGE__ = "no";
    try {
      const both = (x: string) => [x, x];
      expect(said()).toEqual([
        ["Ingen sider passer.", "Ingen sider med dato passer med filtrene."],
        both("Wikien har ingen sider ennå."), both("Henter sidene …"), both("Kunne ikke hente sidene."), both("Wikien blir hentet nå. Noen sider kan mangle."),
      ]);
    } finally {
      delete page.__WIKI_LANGUAGE__;
    }
  });

  test("a page's role in an effort has the built-in word, also where the wiki has its own for the type", () => {
    const page = globalThis as { __WIKI_TYPE_LABELS__?: Record<string, string> };
    page.__WIKI_TYPE_LABELS__ = { report: "Zqrapporter" };
    try {
      expect(["report", "Plan", "analysis", "zq"].map(no.roleWord)).toEqual(["rapport", "plan", "analyse", "zq"]);
      expect(no.role(no.roleWord("report"), false)).toContain("rapport");
      expect(["report", "Plan"].map(en.roleWord)).toEqual(["report", "Plan"]);
    } finally {
      delete page.__WIKI_TYPE_LABELS__;
    }
  });

  test("only the owner is told that the machine has no claude-usage", () => {
    const p = { sessions: [{ id: "u", unresolved: true }], ghosts: [], merges: [], jira: [], costedSessions: 0, totalCost: 0, ledger: { asked: false, configured: false, reachable: false, partial: false } } as unknown as ProvenancePayload;
    const doc = globalThis as { document?: unknown };
    const had = doc.document;
    const as = (cls: string) => { doc.document = { body: { classList: { contains: (c: string) => c === cls } } }; };
    try {
      as("");
      expect([costLine(p, "no"), provLineHtml(p, {}, "no").match(/claude-usage/g)?.length]).toEqual(["1 økt skrev siden — ingen claude-usage på denne maskinen", 2]);
      as("wiki-read-slice");
      expect(costLine(p, "no")).toBe("1 økt skrev siden");
      expect(provLineHtml(p, {}, "no")).toContain('title="○ en agentøkt som skrev siden · ikke slått opp"');
      expect(provLineHtml(p, {}, "no")).not.toContain("claude-usage");
      expect(costLine(p, "en")).toBe("1 session wrote this page — no claude-usage on this host");
    } finally {
      doc.document = had;
    }
  });

  test("only the reader's script has the table: the chat's source panel and the work board show none of it", async () => {
    const [reader, panel, board] = await Promise.all([wikiClientScript(), sourcePanelClientScript(), boardClientScript()]);
    expect([reader, panel, board].map((js) => js.includes("Lenket fra"))).toEqual([true, false, false]);
  }, 30_000);
});
