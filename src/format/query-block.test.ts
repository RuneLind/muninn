import { test, expect, describe } from "bun:test";
import { parseBlocks, type Block } from "./markdown-ast.ts";
import {
  PAGE_FILE_MAX_BYTES,
  PAGE_FILE_PAGE_BUDGET_BYTES,
  QUERY_CSV_MAX_ROWS,
  checkPageFileRef,
  parseQueryAttrs,
  pageFileRefs,
  renderCodeSpans,
  splitQuerySql,
  type PageFileResult,
} from "./query-block.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";
import { stripTokenSpans } from "../test/highlighted-code.ts";
import { componentBlockCss } from "./component-styles.ts";

const fence = (lang: string, code: string) => ["```" + lang, code, "```"].join("\n");

const QUERY = [
  '<Query id="Q-8" question="Har de 46 sakene fått årsavregning?" answer="Tre saker (→ S1, S2)." csv="res/Q-8.csv" run="2026-09-30" uses="8045, 8306" bogus="x">',
  "",
  "Fag sa 30.09 at **dette** gjelder.",
  "",
  fence("sql", "SELECT 1 FROM dual;"),
  "",
  fence("sql", "SELECT 2 FROM dual;"),
  "",
  "</Query>",
].join("\n");

const files = (entries: Record<string, PageFileResult>) => new Map(Object.entries(entries));
const component = (blocks: Block[]) => blocks.find((b) => b.type === "component") as Extract<Block, { type: "component" }>;

describe("Query grammar", () => {
  test("whitelisted attributes parse; unknown ones are dropped; uses splits on commas", () => {
    const q = component(parseBlocks(QUERY));
    expect(q.name).toBe("Query");
    expect(q.attrs.bogus).toBeUndefined();
    expect(parseQueryAttrs(q.attrs)).toEqual({
      id: "Q-8",
      anchor: "q-8",
      question: "Har de 46 sakene fått årsavregning?",
      answer: "Tre saker (→ S1, S2).",
      csv: "res/Q-8.csv",
      sql: "",
      run: "2026-09-30",
      uses: ["8045", "8306"],
    });
  });

  test("the anchor keeps letters, digits, - and _; anything else becomes -", () => {
    expect(parseQueryAttrs({ id: "Q 10/13" }).anchor).toBe("q-10-13");
    expect(parseQueryAttrs({ id: "§§" }).anchor).toBe("");
  });

  test("without sql=, the FIRST direct-child sql fence moves out; the second stays", () => {
    const q = component(parseBlocks(QUERY));
    const { sql, body } = splitQuerySql(q.children, false);
    expect(sql?.code).toBe("SELECT 1 FROM dual;");
    expect(body.filter((b) => b.type === "code_block").map((b) => (b as { code: string }).code)).toEqual([
      "SELECT 2 FROM dual;",
    ]);
  });

  test("with sql=, every fence stays in the body", () => {
    const q = component(parseBlocks(QUERY));
    const { sql, body } = splitQuerySql(q.children, true);
    expect(sql).toBeNull();
    expect(body).toBe(q.children);
  });

  test("a sql fence inside a nested component does not move", () => {
    const md = ['<Query id="Q-1">', "", "<Fold title=\"x\">", "", fence("sql", "SELECT 9;"), "", "</Fold>", "", "</Query>"].join("\n");
    expect(splitQuerySql(component(parseBlocks(md)).children, false).sql).toBeNull();
  });

  test("Fold › Query › Fold parses all three levels", () => {
    const md = [
      '<Fold title="outer">',
      "",
      '<Query id="Q-2" csv="a.csv">',
      "",
      '<Fold title="inner">',
      "",
      "deep",
      "",
      "</Fold>",
      "",
      "</Query>",
      "",
      "</Fold>",
    ].join("\n");
    const outer = component(parseBlocks(md));
    const query = component(outer.children);
    const inner = component(query.children);
    expect([outer.name, query.name, inner.name]).toEqual(["Fold", "Query", "Fold"]);
    expect(pageFileRefs(parseBlocks(md))).toEqual(["a.csv"]);
    const html = formatWebHtml(md);
    expect(html).toContain('<section class="query" id="q-2">');
    expect(html.match(/<details class="fold">/g)).toHaveLength(2);
  });
});

describe("pageFileRefs", () => {
  test("csv and sql at any depth, deduplicated, in source order", () => {
    const md = [
      '<Query id="A" csv="r/a.csv" sql="r/a.sql">',
      "",
      "</Query>",
      "",
      '<Historic since="x">',
      "",
      '<Query id="B" csv="r/b.csv">',
      "",
      "</Query>",
      "",
      '<Query id="C" csv="r/a.csv">',
      "",
      "</Query>",
      "",
      "</Historic>",
    ].join("\n");
    expect(pageFileRefs(parseBlocks(md))).toEqual(["r/a.csv", "r/a.sql", "r/b.csv"]);
  });

  test("a Query written inside a code fence names nothing", () => {
    const md = fence("mdx", '<Query id="Q-X" csv="../../etc/hosts.csv">\n\n</Query>');
    expect(pageFileRefs(parseBlocks(md))).toEqual([]);
  });
});

describe("checkPageFileRef", () => {
  test("relative paths with an allowed extension pass, `..` included (containment is the loader's)", () => {
    expect(checkPageFileRef("res/Q-8.csv")).toBe("ok");
    expect(checkPageFileRef("../x.SQL")).toBe("ok");
  });
  test("absolute, backslash, NUL and drive paths are invalid", () => {
    for (const ref of ["/etc/hosts.csv", "res\\Q.csv", "a\0.csv", "C:/x.csv", ""]) {
      expect(checkPageFileRef(ref)).toBe("invalid");
    }
  });
  test("a dot segment or node_modules is invalid — a dotfile named `.csv` included", () => {
    for (const ref of [".csv", "res/.csv", ".hidden/s.csv", "../.git/x.csv", "node_modules/n.csv", "a/node_modules/b.sql"]) {
      expect(checkPageFileRef(ref)).toBe("invalid");
    }
    expect(checkPageFileRef("../../x.csv")).toBe("ok");
    expect(checkPageFileRef("./x.csv")).toBe("ok");
  });
  test("any other extension is refused", () => {
    for (const ref of ["x.env", "res/x", "a.csv/b", "x.json", "x.yaml.bak", "../../../../etc/hosts"]) expect(checkPageFileRef(ref)).toBe("extension");
  });

  test("a CaseBoard's .yaml and .yml are allowed, in any case", () => {
    for (const ref of ["cases.yaml", "res/cases.yml", "C.YAML"]) expect(checkPageFileRef(ref)).toBe("ok");
  });
});

describe("Query on the web", () => {

  test("sql= reads the file into the disclosure and leaves the inline fence in the body", () => {
    const md = QUERY.replace('csv="res/Q-8.csv"', 'csv="res/Q-8.csv" sql="res/Q-8.sql"');
    const html = formatWebHtml(md, {
      files: files({
        "res/Q-8.csv": { ok: true, text: "A\n1\n" },
        "res/Q-8.sql": { ok: true, text: "SELECT 'fil' FROM dual;\n" },
      }),
    });
    const sql = stripTokenSpans(html.slice(html.indexOf('<details class="query-sql">')));
    expect(sql).toContain("<summary>SQL <code>Q-8.sql</code></summary>");
    expect(sql).toContain("SELECT 'fil' FROM dual;");
    const body = stripTokenSpans(html.slice(html.indexOf('<div class="query-body">'), html.indexOf('<div class="query-result">')));
    expect(body).toContain("SELECT 1 FROM dual;");
  });

  test("a missing and an outside file render the same text", () => {
    const missing = formatWebHtml(QUERY, { files: files({ "res/Q-8.csv": { ok: false, reason: "unavailable" } }) });
    const notListed = formatWebHtml(QUERY, { files: files({}) });
    expect(missing).toContain('<p class="query-unavailable">File not available: Q-8.csv</p>');
    expect(notListed).toBe(missing);
  });

  test(`at most ${QUERY_CSV_MAX_ROWS} rows render, with a count of the rest`, () => {
    const rows = Array.from({ length: QUERY_CSV_MAX_ROWS + 5 }, (_, i) => String(i)).join("\n");
    const html = formatWebHtml(QUERY, { files: files({ "res/Q-8.csv": { ok: true, text: `N\n${rows}\n` } }) });
    expect(html.match(/<tr><td>/g)).toHaveLength(QUERY_CSV_MAX_ROWS);
    expect(html).toContain(
      '<p class="query-truncated">showing 2,000 of 2,005 rows — sorting reorders the rows shown</p>',
    );
    expect(html).toContain('<span class="query-rows">2,005 rows</span>');
  });

  test("attribute text is escaped", () => {
    const html = formatWebHtml('<Query id="Q&lt;" question="<b>x</b>" uses="<i>">\n\n</Query>');
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("<i>");
  });
});

describe("Query card — escaping and inline markup", () => {
  const XSS = "<img src=x onerror=alert(1)>";
  const XSS_ESC = "&lt;img src=x onerror=alert(1)&gt;";

  test("a CSV header cell is escaped", () => {
    const html = formatWebHtml(QUERY, { files: files({ "res/Q-8.csv": { ok: true, text: `${XSS},B\n1,2\n` } }) });
    expect(html).toContain(`<th scope="col">${XSS_ESC}</th>`);
    expect(html).not.toContain("<img");
  });

  test("the result head's file name is escaped", () => {
    const ref = `res/${XSS}.csv`;
    const html = formatWebHtml(`<Query id="Q-1" csv="${ref}">\n\n</Query>`, {
      files: files({ [ref]: { ok: true, text: "A\n1\n" } }),
    });
    expect(html).toContain(`<div class="query-result-head"><code>${XSS_ESC}.csv</code>`);
    expect(html).not.toContain("<img");
  });

  test("run, question and answer are escaped", () => {
    const html = formatWebHtml(`<Query id="Q-1" question="${XSS}" answer="${XSS}" run="${XSS}">\n\n</Query>`);
    expect(html).toContain(`<span class="query-question">${XSS_ESC}</span>`);
    expect(html).toContain(`<div class="query-answer">${XSS_ESC}</div>`);
    expect(html).toContain(`<span class="query-run">run ${XSS_ESC}</span>`);
    expect(html).not.toContain("<img");
  });

  test("question and answer render inline markup: a code span is <code>", () => {
    const html = formatWebHtml('<Query id="Q-1" question="Hvorfor `OPPRETTET`?" answer="Status `OPPRETTET` (→ S1).">\n\n</Query>');
    expect(html).toContain('<span class="query-question">Hvorfor <code>OPPRETTET</code>?</span>');
    expect(html).toContain('<div class="query-answer">Status <code>OPPRETTET</code> (→ S1).</div>');
  });
});

describe("Query card — anchors", () => {
  const card = (id: string) => `<Query id="${id}">\n\nx\n\n</Query>`;

  test("two cards whose ids slug alike get distinct anchors in one render, and the link follows", () => {
    const html = formatWebHtml([card("Q 8"), card("q-8"), card("Q-8")].join("\n\n"));
    expect(html.match(/<section class="query" id="([^"]+)"/g)).toEqual([
      '<section class="query" id="q-8"',
      '<section class="query" id="q-8-2"',
      '<section class="query" id="q-8-3"',
    ]);
    expect(html).toContain('<a class="query-id" href="#q-8-2">q-8</a>');
    // Per render: a second call starts over.
    expect(formatWebHtml(card("q-8"))).toContain('id="q-8"');
  });

  test("an explicit id is reserved: a repeat skips past it rather than taking it", () => {
    const html = formatWebHtml([card("Q-8"), card("Q-8"), card("Q-8-2")].join("\n\n"));
    const ids = [...html.matchAll(/<section class="query" id="([^"]+)">/g)].map((m) => m[1]);
    const hrefs = [...html.matchAll(/<a class="query-id" href="#([^"]+)">/g)].map((m) => m[1]);
    expect(ids).toEqual(["q-8", "q-8-3", "q-8-2"]);
    expect(hrefs).toEqual(ids);
  });

  test("a card under a fold that renders its body twice keeps its own anchor", () => {
    // A fold titled like its first heading re-renders the rest of its body
    // (`foldBodyHtml`); only what is emitted may take an anchor.
    const md = ['<Fold title="Spørringer">', "", "## Spørringer", "", card("Q-8"), "", card("Q-9"), "", "</Fold>"].join("\n");
    const ids = [...formatWebHtml(md).matchAll(/<section class="query" id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["q-8", "q-9"]);
  });
});

describe("Query card — result table", () => {
  const withCsv = (text: string) => formatWebHtml(QUERY, { files: files({ "res/Q-8.csv": { ok: true, text } }) });

  test("a newline inside a quoted cell survives as a character reference, blank lines included", () => {
    const html = withCsv('A\n"l1\nl2"\n"a\n\n\n\nb"\n');
    expect(html).toContain("<td>l1&#10;l2</td>");
    expect(html).toContain("<td>a&#10;&#10;&#10;&#10;b</td>");
  });

  test("self-closing <Query … /> is a card (a result-only query has no body)", () => {
    const html = formatWebHtml('<Query id="Q-1" csv="a.csv" />', { files: files({ "a.csv": { ok: true, text: "A\n1\n" } }) });
    expect(html).toContain('<section class="query" id="q-1">');
    expect(html).toContain("<td>1</td>");
  });
});

describe("Query on the text surfaces (no file read)", () => {

  const CODE = '<Query id="Q-9" question="Hvor mange `OPPRETTET_X` <b>?" answer="Status `OPPRETTET` & mer.">\n\nbody\n\n</Query>';

  test("telegram: a code span is <code>, the rest still escaped", () => {
    expect(formatTelegramHtml(CODE)).toBe(
      "<b>Q-9 — Hvor mange <code>OPPRETTET_X</code> &lt;b&gt;?</b>\nSvar: Status <code>OPPRETTET</code> &amp; mer.\n\nbody",
    );
  });

  test("slack: a code span keeps its backticks, the rest still neutralised", () => {
    const out = formatSlackMrkdwn(CODE);
    expect(out.startsWith("*Q-9 — Hvor mange `OPPRETTET_X` &lt;b&gt;?*\nSvar: Status `OPPRETTET` &amp; mer.\n")).toBe(true);
  });

  test("email: a code span is <code>, the rest still escaped", () => {
    const out = formatEmailHtml(CODE);
    expect(out).toContain("Q-9 — Hvor mange <code");
    expect(out).toContain(">OPPRETTET_X</code> &lt;b&gt;?</div>");
    expect(out).toContain(">Svar: Status <code");
    expect(out).not.toContain("`");
  });

  // Markup INSIDE a code span: HTML tags, `&`, and Slack's control sequences.
  const SPAN = "`<b>&<!channel><@U123>`";
  const SPAN_MD = `<Query id="Q-9" question="Hvorfor ${SPAN}?" answer="Fordi ${SPAN}.">\n\nbody\n\n</Query>`;
  const SPAN_ESC = "&lt;b&gt;&amp;&lt;!channel&gt;&lt;@U123&gt;";

  test("telegram: markup inside a code span is escaped", () => {
    const out = formatTelegramHtml(SPAN_MD);
    expect(out).toContain(`<b>Q-9 — Hvorfor <code>${SPAN_ESC}</code>?</b>`);
    expect(out).toContain(`Svar: Fordi <code>${SPAN_ESC}</code>.`);
    expect(out).not.toContain("<!channel>");
  });

  test("slack: markup inside a code span is escaped, so no mention fires", () => {
    const out = formatSlackMrkdwn(SPAN_MD);
    expect(out).toContain(`*Q-9 — Hvorfor \`${SPAN_ESC}\`?*`);
    expect(out).toContain(`Svar: Fordi \`${SPAN_ESC}\`.`);
    expect(out).not.toContain("<!channel>");
    expect(out).not.toContain("<@U123>");
  });

  test("email: markup inside a code span is escaped", () => {
    const out = formatEmailHtml(SPAN_MD);
    expect(out.match(new RegExp(`<code[^>]*>${SPAN_ESC}</code>`, "g"))).toHaveLength(2);
    expect(out).not.toContain("<!channel>");
  });
});

describe("inline code spans pair by the shared exact-N rule on every surface", () => {
  const md = "Use ``a ` b`` here";

  test("renderCodeSpans hands the span content to `code`", () => {
    expect(renderCodeSpans(md, (s) => s.toUpperCase(), (c) => `[${c}]`)).toBe("USE [a ` b] HERE");
    expect(renderCodeSpans("a `x` b `` y `` c", (s) => s, (c) => `[${c}]`)).toBe("a [x] b [y] c");
    expect(renderCodeSpans("one ` stray", (s) => s, (c) => `[${c}]`)).toBe("one ` stray");
  });
});
