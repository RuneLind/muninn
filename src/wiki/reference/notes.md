# Wiki — Registry, Config Surface, Write Queue, Auto-Commit

## Registry (`registry.ts`)

Wikis come from two sources, matched case-insensitively, browsable at `/wiki?wiki=<name>` (legacy `?bot=<name>` accepted as alias):

- **Bot wikis** — per-bot `wikiDir` in `bots/<name>/config.json` (relative to the bot folder, same semantics as `.mcp.json` paths; resolved to absolute at discovery). Unset ⇒ the bot has no browsable wiki.
- **Standalone wikis** — `WIKI_EXTRA` env: comma-separated `name=path` pairs, with optional 3rd segment `=coll1+coll2` (Huginn collections backing the Ask tab — the standalone analogue of `wikiCollections`) and optional 4th segment `=botpin` (synthesis-bot pin — the standalone analogue of `wikiSynthesisBot`; bare bot name, charset excludes `+` so it's never confused with a collection list). `name=path==botpin` means no collections + pin. Paths may be absolute, `~`-prefixed (expanded to `$HOME`), or relative (resolved against the muninn repo root, same base as `WIKI_DIR`'s default); whitespace trimmed. Malformed pairs and names colliding with a bot-wiki name are warned and skipped.

Bare `/wiki` defaults to jarvis, or the `WIKI_DIR` env override (which shows a disabled "env override" picker state and claims no named wiki). Per-bot `wikiDir` and `?wiki=`/`?bot=` still take precedence over `WIKI_DIR`.

An optional **`.wiki-reader.json`** at the wiki root (`typeMap` folder→type + `typeLabels`) gives the wiki its own page-type ontology — e.g. mimir's `projects/`→subsystem, `plans/`→plan. Resolution: frontmatter `type:` → typeMap on first path segment → standard folder fallback → `note`. Read once per index build (5-min TTL); malformed ⇒ warn + ignore. No-config wikis keep the standard five types byte-identically.

The **`language`** key (`en` or `no`, default `en`) sets the words of the reader around the pages (`src/dashboard/reference/notes.md`, «The frame's language») and those an article's own blocks show, a `<Question>` answer card among them (`src/format/question-labels.ts`). A bad value warns and falls back to `en`. See the `<Question>` section of `src/web/CLAUDE.md`.

Two keys feed the reader lenses (`src/format/reader-lens.ts`): **`defaultLens`** (`overview` or `all`, aliases `oversikt`/`alt`) is the lens a viewer with no stored choice opens the wiki in, beaten by `WIKI_DEFAULT_LENS`; `agent` and any other value warn and are ignored. **`idLabels`** gives each id prefix its noun, `{"D": {"one": "Beslutning", "other": "beslutninger"}}`, keyed by the one to four letters before the digits (`Q-14` takes `Q`); a bad entry warns and is dropped alone, and a key with a lower-case letter warns (prefixes match by case). Both ride `/api/wiki/page` as `reader` (with `language` and the Agent flag). The listing (`GET /api/wiki/pages`) carries the resolved `defaultLens` and `language` too (`listingLensFields`, same resolution as `reader`), so the rail can pick its lens and its words on the start view, where no page payload is. See «Reader lenses» in `src/web/reference/notes.md`. **`roleKeys`** (D32, `src/format/lane-roles.ts`) lists the role keys a `<Lane role=>` and a role entry in `to=`/`questions_to:` may name — `WIKI_ANSWER_GROUPS` keys, with no members and no idents (an entry with six digits in a row, or outside the group-name grammar, warns and is dropped). It rides `reader.roles` as `{keys, viewer, preview}`: `viewer` is the viewer's group keys (D30: the session's NAV ident; with auth off `WIKI_ANSWER_OWNER`'s ident when written `Name (IDENT)`; in `local` `MUNINN_LOCAL_IDENT`'s, none when it is unset — `bun run preview:role` boots that shape with synthetic groups), `preview` is admin («Se som rolle»). Never a member (D23).

**`statePhrases`** (`{phrases: string[], taskWords: string[]}`, `src/format/state-phrases.ts`) arms lint check 14 (below): the wiki's own words for a PR's, a release's or a Jira issue's state, and the task words that tie a line to a piece of work. Absent or `null` ⇒ no state check runs. A block that is not an object, has no `phrases` array, or no usable phrase warns and is ignored WHOLE (the checks stay off rather than run on half a list); a bad entry or a bad `taskWords` warns and drops alone.

**`workMap`** (`{"kind": "work" | "themes"}`, `work-map/kind.ts`) is the work map's kind for this wiki; absent ⇒ `work`. The reader warns on a bad block and reads it as `work`; the work map run refuses instead (unparseable file, a `workMap` that is not `{kind: "work" | "themes"}`, or a file that exists but cannot be read), so a typo never overwrites a themes map with a work map. See the Work map section.

**`systemMapLinkHeadings`** (string[]) names the headings whose sections lint check 23's `system-map-drift` reads for links between `repos/` pages; absent ⇒ External integrations, Related repos, Related, Integrasjoner. A set list replaces the default; a bad entry (not a string, blank, or only a parenthetical such as `(mock)`) warns and drops alone, and a list left empty warns and is ignored (`parseSystemMapLinkHeadings`).

An eighth key, **`activity`** (an object of eight optional numbers), tunes the page rail's **Activity** ranking for this wiki: `rows` (1–20, how many the section renders, and the only thing that cuts the list — measured 2026-09-13 over the full listings, mimir (528 pages), melosys-kode-wiki (396) and jarvis (1261) clear `ACTIVITY_MIN_SCORE` on about 120 / 46 / 202 rows, so the floor never binds at 20; they ask for 10, 6 and 6), `halfLifeNewDays`/`halfLifeChangedDays` (how fast a creation and a change fade), the four 0–100 knobs `agePenalty`/`hubPenalty`/`planBoost`/`changedWeight`, and **`workedGate`** (a whole number 0–100, default 60), a gate rather than a weight: when at least that percentage of the ranked `.md`/`.mdx` candidates (non-meta, clearing `ACTIVITY_MIN_SCORE` with substitution off) carry a `workedMs`, a covered page's change term decays on its worked-on date instead of its update stamp. Older or newer: an OLDER worked date demotes the page, reading the update past it as a bulk pass or a writer the ledger cannot see. The ledger is not complete — it records Edit/Write and the shell's write shapes (redirects, `tee`, `sed -i`, `mv`/`cp`, and since claude-usage #215 python-heredoc literal targets), the worked date is `max(w, b)`, and `b` reaches only pages that also have a write row — so this was measured before shipping: on 2026-09-23, 7 of mimir's 92 demotes were session edits the ledger missed (a `perl`/`bun -e`/loop-target or argv-target `python3 -` shell write, or a Codex session), none in the top 10 then — but a miss demotes a page at its freshest, when it matters most. A demotion also needs the update to predate the ledger's answer (`workedCoverage.asOfMs`, when muninn got the answer) by `WORKED_INGEST_SLACK_MS` (10 min), so a page edited since the memo refreshed keeps its update; no answer time, no demotion. The slack covers the laptop→mini push in its steady state (every minute), not a stalled push. The gate's `covered` count ignores the answer time. On an `added`-floor page the worked date must land over a day after the floor, and the gate counts such a page as covered only then. Below the gate the ranking is byte-identical to the pre-gate one. `workedGateFor` measures it once per payload over the whole listing (`setPagesData`), never over the rail's filtered rows, and reads `page.workedMs` directly — `workedSignal` falls back to the update signal and would count every page covered. With the gate open, a change also keeps only part of its **age penalty**: the share of a day by which the git update trails the page's `workedMs` (0 when the session write is the newest stamp or the commit lands seconds later, 1 at a day or more, continuous between; `age ×… (worked)` in the `why`). The penalty exists to damp git touches to old pages, and a session write is a real edit — measured 2026-09-26, a 21-day-old mimir plan worked 6h ago scored 0.49 and ranked 13th under `rows: 10`, and 0.70, 8th, with the waiver. Rows keep their `new`/`changed` kind; the `why` reads `worked on …` (or `worked just now`), plus `; update …: no session write on record, or a bulk pass` when a demotion set aside an update more than a day newer than the worked date and that moved the row. Absent ⇒ `DEFAULT_ACTIVITY_WEIGHTS` (`views/components/wiki-activity-rank.ts`), the numbers the prototype was tuned to over the real mimir listing. Same validate-warn-**degrade** shape as its siblings, one level finer: a knob whose value is not a finite number of the right magnitude is dropped ALONE and the rest of the block stands, so a typo costs one weight rather than the section; an unknown key warns, since it is invisible in every other way; and `rows` CLAMPS rather than drops, because "as many as you can" is unambiguous. The resolved set is always COMPLETE on `WikiReaderConfig.activity` and rides `/api/wiki/pages` as `activity`, so the browser — where the ranking runs — never has to MERGE anything; it re-runs the same `parseActivityWeights` over the resolved block (one validator, and an older or degraded server cannot put a bad number into the ranking) and takes the defaults whole when the field is absent.

A seventh key, **`project`** (an object, six optional sub-fields), is how a wiki says which PROJECT a page belongs to — the per-page `project` on `/api/wiki/pages` and the reader's Project facet. Resolved by the pure `resolveProject` (`store.ts`) in a fixed precedence, most-structural first, first rule that answers wins: **(1) `pathFolders`** (string[]) — under a declared first segment, the SECOND segment is the project, ≥3 segments only (a dated file sitting directly in the folder has a second segment too, and reading it as a project mints one facet value per file); **(2) `pageFolder`** (string) — the file stem of a direct child, the page-per-project folder; **(3) `filePrefixFolders`** (string[]) — the LONGEST *known* project that prefixes the file stem before a `-`, so an unknown prefix stays a filename rather than a new project; **(4) `frontmatter`** (string[]) — the first declared key carrying a value, a string or an array's first non-blank element, unguarded (an authored key IS the author saying so); **(5) `tagFallback`** (boolean) — the page's first tag, but ONLY when `aliases` names it or the known set holds the result; otherwise `undefined`, which is the honest answer for most of a wiki. **`aliases`** (short name → project) applies to rules 4 and 5 alone — the two whose input is authored free text, where a short form and the project name genuinely differ; rules 1–3 read directory names the filesystem already agrees on. **The KNOWN set is pageFolder stems ∪ every `pathFolders` project directory**, collected in a first pass over the scanned paths (before any page resolves: every rule reads the set — rules 3 and 5 as a GUARD that can reject, rules 1, 2 and 4 only to pick the spelling — so a page resolved mid-walk would answer differently depending on which read finished first); every lookup in it is **NFC+lowercase folded**, and **every rule ANSWERS with the known project's own spelling** — the first the sorted walk saw — where the set holds the name; when it does not, rules 1/2 answer the raw segment, rule 4 the alias's value, and rule 5 the alias's value only if the alias map names the tag, else `undefined` (rule 4 is unguarded by design; the two share one alias map, so a known value files under one bucket whichever rule carried it) — folding the test alone still splits the facet, one layer down: the page is admitted and then filed under the spelling it was written in. **Rules 3 and 5 are the two that need a known set** — a rule declaring `filePrefixFolders` or a `tagFallback` with no aliases while declaring neither `pageFolder` nor `pathFolders` can never match, and warns once naming the dead field. Same validate-warn-**degrade** shape as its siblings, per FIELD: a `project` that is not an object drops the whole rule; a wrong-typed sub-field warns and drops **only itself** (the six fields are independent rules, not one setting); list entries and alias keys/values are trimmed with blanks dropped (a blank alias value would ship a page a `project: ""` the facet cannot name), and an alias keyed `__proto__`/`constructor`/`prototype` is refused through that same warn — `map["__proto__"] = value` on a plain object hits the SETTER and creates no own key, so that entry would otherwise be dropped in silence; `constructor`/`prototype` DO assign as own keys and every read is `Object.hasOwn`-guarded, so they are refused as hygiene (an alias named after an object-model word is a typo, not a project), not as protection. Absent ⇒ every page `undefined` and the listing's `projects` map `{}`, byte-identical to a wiki that never declared one. Explainers resolve through the path rules and their `<meta name="keywords">` tags (which ARE that page's `tags`); they carry no frontmatter, so rule 4 never fires for them.

A third key, **`include`** (string[] of globs, relative to the root), scopes the SCAN itself: a page is kept when it matches ANY entry (union — an all-must-match rule has no useful spelling for "these two subtrees"). It exists for a root muninn does not own the layout of — `~/.claude/projects` holds 289 markdown files under per-project `memory/` dirs plus a *growing* pile of `<uuid>/session-memory/summary.md` and `tool-results/artifact-*.html` strays that would arrive as ten identically-named `summary` pages. Two mechanics matter: the config read was **moved AHEAD of the glob** (`buildWikiIndex`) — it depends on nothing but `root`, and after the glob it could not scope the glob — and the key follows the same validate-warn-**degrade** shape as `typeMap`/`typeLabels`, so a bad value ⇒ unscoped scan, never an offline wiki. That degrade is exactly why `include` may live in this file while the read-only guard may **not**: losing the config re-admits eleven cosmetic strays; losing a guard that lived here would silently make the root writable. Entries are normalized before use — trimmed, a leading `./` stripped (the scan matches wiki-relative paths carrying none, so `./x/**` matched nothing while looking correct), and BLANK entries dropped rather than invalidating the whole list, which is the loudest possible consequence for the quietest possible typo. Two warns: an `include` that matches ZERO files (an empty reader is indistinguishable from a missing directory), and — the one place the store needs to know a root is read-only — a `WIKI_READONLY_ROOTS` root whose EFFECTIVE glob list is empty. That second test is the effective list, not the presence of the file: `{}`, `[]`, a wrong-typed `"include": "x"` and a list of blanks all leave the scan just as unscoped, and measured, a `{}` config silently re-admitted all eleven strays with no warn at all. It warns once per root and reason per process: a bucket-mirror root (which must be read-only) is rebuilt on every changed poll and every TTL read.

A fourth key, **`titleFrom`** (string[] of frontmatter keys), names the keys tried IN ORDER as a page's title when the page carries no `title:` — the last stop before the filename stem. Absent/empty ⇒ today's behaviour byte-for-byte; same validate-warn-degrade shape as its three siblings. Dotted keys work (`"metadata.name"`), since they are just keys in the parsed map. `title:` still wins outright: this is a fallback, not an override.

It is **opt-in per wiki rather than a global `name:` fallback**, and the reason is measured. The `memory` wiki's files carry `name:` and no `title:` — 155 of its 289 pages have a `name:` that differs from the stem (a 156th carries `name: ""` and keeps its stem), so without it every one of them reads as `feedback_nav_create_pr` in the reader. But `name:`-without-`title:` also occurs on 7 pages spread across the five other registered roots (6 in melosys-kode-wiki, plus mimir's `archive/muninn/repo-health-arc.md`), two of them melosys-kode-wiki archive plans whose `name:` drops the date prefix the filename carries — and because `buildWikiIndex` registers `meta.title` into `byKey`, a global fallback would quietly change what a `[[wikilink]]` in someone else's wiki resolves to. Opt-in makes the blast radius on a wiki that does not ask for it exactly zero (measured: 0 title changes on the other five roots). On the wiki that DOES ask, the `byKey` registration is the point rather than a side effect — 58 previously-broken memory wikilinks written in the dashed `name:` spelling now resolve to their underscore-stemmed file, 0 newly broken.

Registration order bounds what a derived title can do, and the bound is worth stating exactly: **names register in their own pass first** and `register` is first-wins, so a derived title can never displace a page's own NAME. It does, however, register in the SAME `relPath`-ordered pass as authored titles and aliases — so it can shadow another page's authored title or alias exactly as one more authored title would. (That pass is relPath-ordered still: only the attachment pass's rule-1 CHILDREN are moved, to the END of it — see the Attachments section.) Landed as-is (identical to the pre-existing authored-title semantics; measured, none of the memory wiki's 155 changed titles collides with another page's title, alias or name).

A fifth key, **`defaultType`** (string), replaces the final `note` fallback in `typeFromFrontmatter` — and ONLY that fallback: an authored `type:`/`metadata.type:`, a `typeMap` folder hit and the four standard folder names all still win ahead of it. Absent/blank/wrong-typed ⇒ `note`, i.e. today's behaviour byte for byte; same validate-warn-degrade shape as its siblings. Two values are refused rather than accepted: **`explainer`** (warn + drop) is the one type that changes how a page is SERVED rather than labelled — the reader renders an explainer in a sandboxed iframe off `/api/wiki/html`, which streams the file's raw bytes as `text/html`, so a wiki declaring it would serve its whole untyped markdown corpus as HTML documents — and **`note`** warns as a no-op, since it IS the built-in fallback (`typeLabels: {note: …}` is the knob that was probably meant). A declared `defaultType` also joins `acceptDeclaredType`'s vocabulary, so a page AUTHORING that value is honoured: without it the authored key was rejected and, inside a `typeMap` folder, the folder's type silently won. It exists because `note` is one of the two types `atlas.ts` refuses a column (`EXCLUDED_TYPES`), so an untyped page is invisible on the Atlas tab and indistinguishable on the type facet. On the memory wiki that is **32** pages — the 30 per-project `MEMORY.md` hubs (no frontmatter at all) plus two strays (`melosys-api/memory/pr-3231-twfa-review.md`, no frontmatter; `muninn/memory/project_user_disappears_peer_clobber.md`, frontmatter with no type) — which now carry `memory-index` / "Memory index" and get a real Atlas column. `mergeWikiTypes` takes `defaultType` as a candidate alongside `typeLabels` keys and `typeMap` values, so a wiki declaring one without a label still gets an ordered-list entry (title-cased slug).

**It is excluded from the start view's hub sections** (`hubTypeList`, which takes it as a third argument fed by `/api/wiki/pages`' `defaultType` field). It names the pages nothing typed, so it is a leftovers bucket by construction rather than a curated section, and a "Top … by connections" hub over one is degenerate in exactly the way the explainer exclusion already covers — measured 2026-08-20, the memory wiki's 32 `memory-index` pages include **one** carrying a backlink (max 1), i.e. 31 zero-backlink cards. The two surfaces the key was added for, the type facet and the Atlas column, are untouched.

A sixth key, **`folderLabels`** (folder → display label), gives the first-path-segment folders readable names — used by the folder facet (option TEXT and its sort; the option VALUE stays the raw folder, so no filter path moves), by the breadcrumb, and as the disambiguator below. It exists for `~/.claude/projects`, whose folders are Claude Code's mangled project dirs (`-Users-rune-source-private-muninn`). Folders with no entry fall back to `deriveFolderLabels`' **common-prefix strip**: the folder name with the longest dash-token prefix EVERY folder shares removed, guarded by three conditions — ≥2 folders, ≥2 shared tokens, and every remainder non-empty (per FOLDER: one whose remainder would be blank — `p-q-`, whose last dash token is the empty string — keeps its own name while its siblings still strip). **The prefix is computed over ALL folders, labeled ones included, and applied only to the unlabeled ones**: computed over the unlabeled SUBSET it was dead in exactly the state the memory wiki is in — all 30 project dirs labeled by hand, then a new project appears ⇒ one unlabeled folder ⇒ the ≥2 guard returns nothing ⇒ the one folder the fallback exists for gets no label and its hub row reads `memory/MEMORY`. Two folders resolving to the SAME label are warned about (it is invisible from the config file). The widening pass below still separates the ROWS — its last step for a labeled first segment swaps the colliding LABEL out for the raw folder name, which is unique by construction (`x/p` and `y/p`, not two rows reading `same/p`; before that step every widening returned the same string and the loop stopped) — but the folder FACET still shows two identical options, which only the config file can fix. The guards are what keep it inert on wikis not shaped like that, and measured, that is all five other roots (mimir's `plans`/`projects`/`archive`, jarvis's `concepts`/`entities`/`sources` … share no dash token at all ⇒ `{}`). The effective map rides `/api/wiki/pages` as `folderLabels`, because the facet is built client-side from the pages themselves.

**Same-stem pages get a disambiguated `displayTitle`.** Two pages sharing a filename stem are NOT the cross-extension collision the precedence rule drops — they are two real pages, and on the memory wiki they are the 30 `MEMORY.md` hubs. `buildWikiIndex` stamps `displayTitle` on a page whose stem is shared AND whose `title` is that bare stem (an authored/`titleFrom` title already distinguishes it): `<prefix>/<stem>`, where the prefix is the wiki's folder label for the FIRST path segment when it has one (`muninn/MEMORY` — the intermediate `memory/` dir is what all 30 share and so disambiguates nothing), else the immediately-containing directory (`projects/yggdrasil/architecture.md` ⇒ `yggdrasil/architecture`). The stem is KEPT: a bare `yggdrasil` row would lose what the page is about.

**The prefix is then WIDENED until the title is unique.** Depth 1 is not collision-proof on its own — mimir holds `archive/huginn/wiki-collection-pattern.md` and `projects/huginn/wiki-collection-pattern.md`, both `huginn/…`, i.e. 30 identical rows traded for 2 — so `buildWikiIndex` re-groups the stamped titles and widens each colliding page a segment at a time, from the end the discriminator lives at (FORWARD from a folder label, `muninn` → `muninn/memory`; BACKWARD from the containing dir, `huginn` → `archive/huginn`). A pass that widens nothing stops the loop. Measured over the real roots after the pass: memory 32 stamped / **0 still colliding**, mimir 10 stamped / **0 still colliding**.

It is a **second field, never a rewrite of `title`**, and that is load-bearing three times over: `title` is registered into `byKey` (so it decides what a `[[wikilink]]` resolves to), it is what `renderWikiHtml`'s `stripTitle` compares the page's leading `# H1` against, and it is what the Similar query is built from. Measured on mimir, rewriting it would have stopped the H1 strip on all twelve colliding pages and rendered their headings twice. Everything that shows a page in a LIST (rows, hub cards, timeline, Connections rail, the Similar rail, the mini-graph's visible `<text>` label, the breadcrumb's current crumb, the article H1) goes through the one `displayTitleOf` spelling — and the SEARCH and SORT read it too (`filterPages` matches it, and the relPath but ONLY as a PATH query — the clause is gated on the query containing a `/` and anchored at segment boundaries, since as a plain substring `MEM` returned 290 of the memory wiki's 290 rows, every relPath containing `memory/`; `sortPages`' title sort and all three tiebreakers compare it, since sorting 30 identical `MEMORY` strings produces an order nothing on screen explains). The Atlas has its own one-line twin, `atlasLabel`, shared by the node card, the step panel and the cluster rail; `SimilarPage` carries the field so the rail can render it. The old-vs-new sweep over all six roots reports **0 title changes and 0 changed `byKey` resolutions**.

**A source stub with a `summary:` gets `<key> · <summary>`.** huginn writes Jira and Confluence pointer pages as `type: source-stub` under `sources/`, which the folder fallback lists as `type: source`, so the index carries the raw value as `rawType` (stub pages only) and the stub's `summary`. `readSourceStub` sets `displayTitle` at parse to the frontmatter `key` (else `title`) plus ` · ` plus the summary: `parseFrontmatter`'s value, except that a quoted or block-scalar `summary:` is read by YAML (`readStringScalar`) so escapes such as `\"` are decoded, falling back to the plain value when YAML yields no string; `title` stays the key, so `[[MELOSYS-1]]`, the H1 strip and Similar are unchanged. A Confluence stub has no `summary` and keeps its title. The stem pass skips a page that already carries a `displayTitle`. `shortGraphLabel` clips a stub's label from the front only when the caller says the node is a stub (`isSourceStub`), so a `/` in a summary never drops the key and a non-stub `a · b/stem` keeps its stem. `summary` is index-only (`toListing` strips it, since `displayTitle` carries it). Activity (`rankActivity`, `workedGateFor`) and the start view's Timeline drop every stub (`isSourceStub`), and a page paired to a stub keeps its own Activity row; search and the page list keep them. On melosys, 627 of the 884 Timeline rows and 6 of 6 Activity rows were stubs before this.

**The reader navigates and highlights by relPath.** `index.resolve(name)` is first-registration-wins on the lowercased stem, so a name-keyed reader opened the SAME page from all 30 `MEMORY` rows, and the name-keyed active test (`p.name === currentName`) drew all 30 of them active at once. Every row emitter now carries `data-relpath` beside its `data-page` — list rows, hub cards, the timeline, the mini-graph, the Connections + Similar rails, the Index card's missing-page links, and the server-rendered wikilinks in `render.ts` (which stamp the relPath the link RESOLVED to) — and both rules prefer it: `navTargetFrom` picks the click target, `isActivePage` compares the open page. Both are pure and unit-tested in `src/wiki/core/wiki-nav.ts`; the shell keeps only the DOM half. The name half stays as the fallback for links with no relPath (Ask citations) and for the window before a by-name navigation's response lands.

Three consequences worth keeping straight: (a) `loadPageByRelPath` needs its OWN explainer branch now that ordinary clicks route through it — asking `/api/wiki/page` for an explainer returns the raw `.html` as if it were markdown, and the lookup that feeds it is the case-insensitive `findPageByRelPath`, not a raw `===` (an Atlas node key is lowercased and a `?relPath=` can be typed by hand; a near-miss there does not degrade to "not found", it paints escaped HTML source into the article pane); (b) `fetchAndRenderPage` pushes the RESOLVED page's relPath (`?relPath=`), not the requested key, so reload/Back/share re-open the same page instead of re-resolving the stem — `?page=` is still read on the way in, for older links, and the server-rendered wikilink `href` is a `?wiki=…&relPath=…` URL now (the middle-click path used to lose BOTH facts: the wiki, so a link on mimir opened jarvis, and the page); (c) `/api/wiki/similar` and `/api/wiki/html` take an optional `relPath` (`/api/wiki/page`'s pattern) and the client passes it, memo and in-flight guard included — under the name key two same-stem pages shared one memo entry and the rail showed another page's cousins. Similar's self-exclusion is **relPath and only relPath**: the name half of that test threw away exactly the cousins worth showing (every `projects/*/architecture.md` sibling on mimir).

**Every page-scoped ACTION takes `relPath` too, and that half was a WRITE bug.** `index.resolve(name)` is first-registration-wins, so a name-keyed action resolved to whichever same-stem page registered first — measured on mimir, opening `projects/yggdrasil/architecture.md` and pressing fact-check → ➕ wrote the callout into `projects/claude-hivemind/architecture.md`. `/api/wiki/{explain,factcheck,factcheck/claim,share,factcheck/append,factcheck/integrate,factcheck/integrate/apply}` and `POST /api/wiki/ask/chat`'s article mode now resolve through the one shared `resolvePageRef` (relPath first, the stem NAME as the fallback — the client's copy of a path goes stale on a rename, and a 404 on a page plainly there is worse than a stem resolution), and the ONE `noPageMessage` spelling quotes whichever reference the caller actually sent on every 404 and every SSE preflight in the file. **A stale relPath falls back only onto an UNAMBIGUOUS stem:** if the name resolves to a page whose stem is shared, the fallback is guessing at exactly the question the relPath was sent to answer, and `explain`/`share`/`factcheck/claim` have no CAS to catch it — so that case 404s naming the path the caller sent. **Both integrate routes take either reference** (`!page && !relPath`, the append/share rule; `relPath` is declared on `IntegrateBody`/`ApplyBody` — `resolveIntegrateTarget` always read it, but the type did not, and the 400 demanded the stem beside it). The client sends both from `currentArticle` / `currentRelPath`, stamps the checked page's path on the fact-check TURN (`pageRelPath` — a persisted turn outlives the open article, so ➕/✎/↻ and the post-write reload must not read `currentArticle` at click time), and the four `allPages.find(p => p.name === currentName)` lookups behind the Explain pill, both fact-check buttons and the explainer-iframe bridge are `currentArticle` instead. Ask citations carry `pageRelPath` from the same `enrichCitationsWithPages` pass that matched them, so a cite marker and a Sources row open the page that was CITED — and `matchCitationToPage` returns the matched `WikiPageMeta` rather than its NAME, trying the doc id as a relPath (a huginn wiki-collection doc id IS the relPath) and as a full path BEFORE the bare stem. Re-resolving the name to recover a path was the same first-wins bug one layer up: a cite of `projects/yggdrasil/architecture.md` was stamped `pageRelPath = projects/claude-hivemind/architecture.md`.

**`/api/wiki/similar` carries the per-wiki egress prologue.** It reads the page off disk and ships its title + tags + first body paragraph to huginn's embedder — the same "this wiki's content leaves the machine" shape that puts `/api/wiki/reindex` on the list — and, fetched on every page open, it is the highest-VOLUME egress the reader has. The client skips the fetch entirely when the open wiki is read-only. `/api/wiki/html` is deliberately NOT guarded: it serves a local file to a local iframe and reaches nothing.

`~/.claude/projects/.wiki-reader.json` — the file that turns `titleFrom`, `defaultType` and `folderLabels` on for the memory wiki — is Claude Code's own state directory and sits outside every `SYNC_REPOS` entry, so it does not travel. A second machine registering the `memory` wiki must create its own copy.

### One nested frontmatter level (`parseFrontmatter`)

`parseFrontmatter` reads ONE level of nesting and emits it dotted — `metadata: ` + `  type: project` ⇒ `fm["metadata.type"]`. It exists for the `memory` wiki, whose generator files `type`/`node_type` under a `metadata:` block: 213 of its 289 pages keep their type there, out of reach of a key regex anchored at column 0.

**Reaching that key is not the same as changing a page's type, and the memory wiki is the proof.** The nesting was only half the cause: the memory vocabulary is `project`/`feedback`/`reference`/`user`, and none of those is in `VALID_TYPES`, so every page on that wiki stays `note` until its `.wiki-reader.json` declares them in `typeLabels` (campaign PR 3). The 44 memory pages that DO carry a top-level `type:` were `note` for that second reason alone.

`typeFromFrontmatter` falls back from the top-level `type:` to `metadata.type` **on VALIDITY, not presence**. A `fm.type ?? fm["metadata.type"]` treats a top-level key that resolves to nothing — `type: ""`, `type: bogus`, an inline-array `type: [a, b]` — as an answer and never looks at the nested one, so a page whose real type sat one key away rendered as `note`. Both keys now go through the same `acceptDeclaredType`; "authored usable top-level wins" is unchanged (including a value the wiki declares itself in typeMap/typeLabels), so this is a fallback and never a merge.

The rule, exactly, because every clause is load-bearing:

- **One level only.** A child of a child is depth ≥ 2 and is ignored, along with the depth-1 block-opener that would have parented it. Depth 1 is defined by the indent of the block's FIRST child, so a file picks its own indent width.
- **`parent.child`**, which can never collide with a top-level key: the key regex admits no `.`, so a literal `metadata.type:` at column 0 matches nothing and reaches no caller.
- **Scalar values only.** A nested inline array (`  tags: [a, b]`) is dropped — no consumer reads a nested key today, so the minimum additive emission is the one that cannot surprise one.
- **An indented `- ` makes the block a LIST, and the block ends there** — nothing more is emitted for it until the next column-0 key. Treating a list item as an unparsed line that leaves the block open leaked two measured shapes: a scalar SIBLING of the list arriving as a child (`sources:` + `  - a` + `  extra: leaked` ⇒ `sources.extra`), and a list OF MAPPINGS arriving as last-wins children of the parent (`  - name: X` / `    url: u` / `  - name: Z` / `    url: w` ⇒ `sources.url = w`) — the same shape under `metadata:` produces a `metadata.type` that CHANGES the rendered page type off a key the page does not carry. Forward-only: a child emitted before the marker stands.
- **A `#` comment is skipped at any indent.** A column-0 `#` is not a dedent out of the block; reading it as one made `metadata:` + `# c` + `  type: project` parse to `{}`.
- **Indentation is SPACES.** Indent is compared by character count, so a tab-led child would set `childIndent = 1` and drop every 2-space sibling after it as depth ≥ 2. A tab-led line is not a child at all.
- **The parent key's own emission is UNCHANGED.** A value-less `sources:` / `metadata:` line stays dropped exactly as before, and only its scalar children are ADDED. This is what keeps the change additive: `lint.ts`'s `checkMissingSources` reads `fm.sources` to decide whether a concept page cites anything, and `huginn-nav/wiki` carries 117 pages with a `sources:` block inside the fence. That block is a nested **MAPPING**, not the indented scalar list — an `umbrella:` inline array plus `confluence:`/`jira:`/`code:` keys whose values are lists of flow mappings — so what keeps it unread is the scalar-only, inline-array and list clauses together rather than any one of them. Making the parent truthy would silently retire a live finding on all 117 (measured before/after: `missing-sources` 64 on huginn-nav, 43 on melosys-kode-wiki, identical both sides).

Two emitted shapes are landed-as-is: (a) an indented prose CONTINUATION containing a `word:` under a value-less key (`description:` + `  Note: x` ⇒ `description.Note`) — 0 occurrences measured across the six roots; and (b) the derived-title registration described in the `titleFrom` section above.

Every non-test caller reads named keys and none enumerates the map (among them `lint.ts`, `lint-drift.ts`, `gardener/{apply,draft,source-drafter,synthesis-drafter,runner}.ts`, `plans/source.ts`, `dashboard/routes/wiki-series-routes.ts`, `scripts/backfill-wiki-pubdates.ts` — which splices body lines and never reserializes the fence — and `store.ts` itself), so the nested keys are inert everywhere they are not asked for by name. `src/plans/frontmatter.ts` is shape-coupled rather than a caller: it re-implements the column-0 key shape for the `/plans` priority write, and the nested level does not change that shape. The adjacent CRLF bug (`(.*)$` matching no `\r`, so a CRLF page parses to `{}`) is **not** fixed here and stays documented at the call site in `buildWikiIndex`.

## Ask tab, Similar articles (`wikiCollections`)

`wikiCollections` (string[], per-bot config.json) names the Huginn search collections backing the wiki's **Ask** tab (research-style cited Q&A via `GET /api/wiki/ask`, reusing the `/research` pipeline). Citations whose doc resolves to a wiki page open in-reader. Unset/empty ⇒ Ask returns a clean "No search collection connected for this wiki" error.

Also backs the reader's **Similar articles** section (`GET /api/wiki/similar` — huginn `/api/search` with repeated `collection` params, top 5 hits resolved to wiki pages, self excluded; huginn unreachable ⇒ empty list, section hides).

## Ask → chat escalation (`ask-chat.ts`, `POST /api/wiki/ask/chat`, `GET /api/wiki/chat-target`)

Three modes on the POST: **escalate** (Phase 1, #417 — carries the Ask `answer` + citations into a new thread via `buildAskChatSeed`), **direct** (`mode: "direct"`, #418 — skips Ask entirely; `buildDirectChatSeed` writes a research-instructing seed that claims web search only when the effective connector supports it, and omits the wiki-notes-first clause on collection-less wikis), and **article** (`mode: "article"`, chat-dialog PR C — see below). Direct mode also accepts **`askDeclined: true`** (boolean-validated; scoped to direct — the escalate seed quotes an answer the wiki DID produce): the question came from a turn the wiki's Ask DECLINED, so the seed replaces "search the wiki's own notes first" with the fact that its index has already been searched and had nothing solid. Without it the seed opens by ordering the one step known to have failed, and the answer's finding is the finding the reader already has. It beats `hasCollections` (a wiki that declined necessarily has collections) and leaves the web-search conditioning untouched. Optional `connectorId` (UUID-guarded; "" = bot default), `threadName`, `existingThreadId` ("Send there" — refuses to clobber a live pending seed with a 409 `alreadyQueued`; applies a picked connector only when the thread has none, else responds `connectorApplied: false`). Owner/pin/user resolution lives in `resolveAskChatTarget` (discriminated result, shared by POST + GET through the `askChatDeps` seam — tests run on `__setAskChatDepsForTest` fakes, never the live DB). `GET /api/wiki/chat-target?wiki=&bot=` feeds the reader's options popover (users, defaultUserId, capability-flagged connectors via `capabilitiesForConnectorType`, botDefault, folded preferred connector — plus, on the ok path, `bots` for the ⚙-section bot OVERRIDE on a resolved wiki, and `isJiraBot` — the resolved bot is the `JIRA_BOT` pin — which gates the article-mode "Draft Jira task" starter chip). ChatUrls from popover-origin requests carry `&src=wiki`, which the chat page's `stampConnectorOnThread` honors as **per-thread** stamp suppression so "(bot default)" keeps meaning the bot's config beyond the seeded turn; plain one-click escalates carry no flag (sidebar stamping applies, as in Phase 1).

**Decline hook (PR B):** an Ask/Explain turn the wiki DECLINED to answer renders a prominent "Ask in chat instead →" action (pure `declineChatBarHtml` in `views/components/wiki-chat-target.ts`) in place of the ordinary escalate bar, opening the same direct-mode popover. It is NOT a branch on the incoming SSE event: `done` fires once while the bar re-renders from turn state on every switch/rehydrate, so the reason is mapped onto `AskTurn.declined` / `StoredAskTurn.declined` (`"no_hits" | "low_confidence"`, persisted; `isValidTurn` validates the union **forward-tolerantly** — an unknown value drops the FIELD and keeps the turn, the `annotatable` treatment, since unlike `wrote` it gates no destructive write and a future third reason must not wipe a session on a downgrade). The mapping is the shared `askDeclineReason`, which checks **`lowConfidence` first** — `noHits` is unconditionally true on BOTH decline branches (`research/ask.ts`), so the natural `noHits ? … : …` order mislabels every low-confidence decline. (`/research`'s inline client injects that same function by source rather than hand-mirroring the order.) The decline hook catches the honest failures; the always-visible "New chat" button covers the confident whiffs.

Four things the hook does NOT share with the plain "New chat" opener:

- **The question is PINNED, not typed into the Ask box.** The first cut wrote `turn.question` into `#wikiAskInput`; that destroyed whatever draft the reader had, left the failed question armed in the box afterwards, and on the Connections tab wrote into a hidden textarea. `ChatOptState.pinnedQuestion` now carries it, the pure `chatOptQuestion(state, boxValue)` resolves the three sources (pinned → escalate's turn question → the live box), and the box is neither read nor written. The un-pinned "New chat" path keeps its live-box read/re-read (PR A's M9), and `shouldCloseChatOptions` keeps the panel open on an Ask-box click only there — under a pinned question the box is an ordinary outside click.
- **The pinned question is COMPOSED, not the turn's display one** (`composeDeclineQuestion`, pure): an Explain turn's `question` is the label `Explain: "<80-char slice>…"` (the real question is built server-side from `sel` and never comes back) and a follow-up's is a bare fragment — both unanswerable in a fresh thread. So an Explain turn escalates as `About the wiki page "<page>": explain this passage — "<selection>"` and a follow-up as `Context — the earlier question in this wiki session was "<origin>". Follow-up: <text>`. Two additive persisted fields feed it: `explainPage` (stamped by the Ask-view Explain, `activateExplain`, which Discuss v2 PR 5 removed: Explain now answers in the selection menu's inline card, so only turns already in a session's history carry it) and `originQuestion` (stamped by `submitFollowup`, chains keeping the ROOT). Framing stays third-person for the same reason `buildDirectChatSeed`'s opening is.
- **The POST carries `askDeclined: true`** (see the route section above) so the seed stops ordering the search that just failed.
- **The turn rides along on `ChatOptState.turn`**, so a success mirrors `chatEsc = {status:"done", chatUrl}` onto the turn exactly as the one-click escalate path does — without it an Escape or a blocked popup lost the only link to the thread that was just created. `chatEscBarHtml` (moved into `wiki-chat-target.ts` with the bar's whole markup) therefore checks `chatEsc` **before** `declined`: a REALISED escalation outranks an offer to start one, and the earlier order silently shadowed the link while the second click walked 409 recovery for an unreachable thread. NB `chatEsc` is not declared on `StoredAskTurn`, but `serializeAskSession` JSON-stringifies live turns, so it does ride into localStorage (accepted, pre-existing — `isValidTurn` neither validates nor strips it).

**Article mode (chat-dialog PR C) — "💬 Discuss" on an open page.** `mode: "article"` + `page` (name) and/or `relPath`. `relPath` is TRIED first (collision-proof as on `GET /api/wiki/page`) and **falls back to an unambiguous name** when it resolves nothing — that is what a rename leaves an open tab holding, and without the fallback the button 404s on a page plainly there; it runs the shared `resolvePageRef`/`noPageMessage` now, so a same-stem sibling is a 404 rather than a seed quoting the wrong page's path. Like direct it needs no `answer`, and an empty `question` still 400s. **Article-mode body-shape checks (a missing page ref) run BEFORE bot resolution**, so a bot-less wiki answers "page is required in article mode" rather than "belongs to no bot". The route **re-resolves the page against the wiki index** (missing ref ⇒ 400, unresolvable ⇒ 404) rather than trusting a client-posted title/path — the client posts a REFERENCE, and everything the seed quotes is server-derived. `buildArticleChatSeed` frames it as a bracketed provenance line (`[Question asked while reading the "<wiki>" wiki article "<title>"]` — third-person for the same memory-extractor reason as the direct seed), carries the page's **wiki-relative path** so the bot pulls the real page instead of re-searching its title, appends the page's own summary as a parenthetical (frontmatter `description`, else the indexed `desc` first-prose-line; **absent ⇒ no parenthetical at all**, never an empty `()`; **truncated THEN trailing-period-stripped**, since a cut landing after a mid-sentence period reproduced the `(… pages.).` shape the strip exists to prevent), and takes the same `webSearch` / `hasCollections` conditioning as the direct seed. Bounded by the same `ASK_CHAT_SEED_MAX`, with per-part caps on title/path/description.

**`hasCollections` is config-PRESENCE, not capability**, so the searchable branch is phrased as an ATTEMPT with a stated fallback ("try to pull it up … if it isn't indexed, say so in ONE line and answer from what you can research; never open with an apology"). mimir declares a collection named `mimir` that does not exist in huginn, and a real model turn on the precondition phrasing opened with "I can't pull up this article…" — the retrieval failure became the answer. The collection-less branch is unchanged.

Three article-mode specifics worth keeping:
- **The thread is named after the PAGE, not the question** — and that derivation lives in the ROUTE (`deriveAskThreadTitleOrNull(page.title) ?? deriveAskThreadTitle(question)`), not only in the popover's preview (whose `chatOptNameSource` runs the same `…OrNull` test, not a `.trim()`, or a control-character title previews `wiki ask` while the server stores the question-derived name). That is what makes an article accumulate ONE discussion thread: every later question about the same page **409s by construction**, and `threadExists` + "Send there →" is the designed, successful resolution. Naming it after the question would mint a sibling thread per visit. A typed `threadName` still wins, and a title that flattens to nothing falls back to the question rather than to the generic `wiki ask`.
- **A name collision is NOT proof of identity — the description carries an article TAG.** `findThreadByName` is (user, bot, name)-scoped and an article thread's name is its page title: mimir + jarvis carry 13 colliding title groups over 30 pages (`architecture` ×3), two wikis owned by ONE bot collide with each other (`repos/huginn.md` in mimir vs `entities/Huginn.md` in jarvis), and an ordinary `/topic` chat thread can own the name outright. So the article thread's description is `Discussion of the wiki article "<flattened, truncated title>" (<wiki>:<relPath>)` (`buildArticleThreadDescription`; the tail is the machine tag, parsed back by `parseArticleThreadTag`/`articleThreadTagMatches` — anchored on the LAST `" (`, so quotes/parens/a planted fake tag in the title can't shadow it, wiki matched case-insensitively, relPath split on the FIRST colon). **No schema migration** — the column already existed and already held per-mode prose. Both name-keyed paths verify it: the 409 (`findThreadByName` now returns the description, so no second query) and the `existingThreadId` "Send there →" reuse (via `getThreadById`). A mismatch — different article, or no tag at all — returns a DISTINCT 409 `{nameTaken: true}` carrying NO `existingThreadId`, whose popover copy says the name is taken by an unrelated thread and whose only action is "Start new thread" (the existing `forceNew` unique-suffix walk, which mints the sibling with its own tag). Direct and escalate modes are untouched by the tag logic — their threads carry no tag, and checking one would turn every legitimate "Send there" into a refusal.
- **Thread description is per mode**: the article tag above / `Started from the <wiki> wiki` (direct) / `Continued from the <wiki> wiki Ask tab` (escalate). It sticks because the ROUTE 409s before re-inserting over a colliding name — **not** because of `createThread`'s COALESCE, which reads `COALESCE(EXCLUDED.description, threads.description)` and therefore lets a NEW non-null description WIN on conflict (only an absent/blank one preserves the stored value). The remaining overwrite path is a genuine race between two concurrent posts; documented, not locked. An article thread labelled "Continued from the Ask tab" would be a false claim about a conversation that never touched the Ask tab.

## Synthesis-bot routing (`resolveWikiSynthesisBot`)

Ask answers and the What's-new digest are synthesized by the wiki's **owning bot** (jarvis wiki → jarvis, nav wiki → melosys); standalone and opus-owned wikis fall back to the research bot. An explicit **`wikiSynthesisBot`** pin (set on the owning bot's config.json) beats both — and deliberately **bypasses the opus fast-gate** (e.g. capra pinning its own opus bot for capra's wiki is an informed choice). A pin naming no discovered bot is warned + ignored (routing falls through to owner/fallback), surfaced as a red note in the `/models` Wiki synthesis group, which shows every wiki's resolved bot with a `pinned`/`owner`/`fallback` origin chip.

## Fact-check claim retry (`GET /api/wiki/factcheck/claim`)

The read-only sibling of the two fact-check WRITE routes (`/factcheck/append`, `/factcheck/integrate`): it re-verifies ONE claim and writes nothing. An SSE route, same wire shape as `/api/wiki/factcheck` (heartbeat · `app_error` · terminal `end`) via the shared `streamFactcheckScaffold`, and the same preflight chain via the extracted pure `resolveFactcheckPreflight` (unknown wiki → unloadable index → unknown page → non-web connector; **no** collections check — fact-check is corpus-independent). Params: `page`, `wiki`/`bot`, `mode`, `sel`, `ctx`, `index`, `total`, `title`, `quote`.

**The client ↻** (claim-retry PR C — not the chat-dialog PR C above): a per-claim row injected under every retryable claim heading in the reader's answer pane, plus a "Retry N unverified claims" batch bar. The client half is `applyRetryAffordances` in `views/components/wiki-ask-controller.ts`; all answer surgery is `views/components/wiki-claim-retry.ts`, whose fence-aware line walk (`scanClaimLines`, shared with `parseFactcheckClaims`) is what makes the splice's block extent identical to the parser's. Client contract in `src/dashboard/CLAUDE.md`'s `wiki-routes.ts` row; the four persisted turn fields it runs on (`claimOutcomeByIndex` · `fcMode`/`fcSel`/`fcCtx`) are declared on `StoredAskTurn`. Three route-side facts the client depends on, restated because they are what its behaviour is derived from: a FAILED retry emits `app_error` and no `claim_result` (so the row reports and stays live while the persisted answer is byte-untouched), the 409 carries `expiresAtMs` (rendered as "~Nm left", including for a row ↻ clicked mid-batch, which 409s by construction), and the retried block is guaranteed to carry the `### <emoji> Claim n/m` heading (`isClaimVerdictBlock`) — which is exactly the anchor the client's `spliceClaimBlock` replaces. The client re-checks that anchor anyway — but **renumbering is CORRECTED, not refused** (`renumberClaimBlockHeading`), so the two sides agree: `isClaimVerdictBlock` deliberately accepts a renumbered heading as a formatting wobble rather than throwing away a completed 180s verification, and the client rewriting the `n/m` to the claim it asked about (from the REPLACED block's own `m`, so the heading stays in step with its siblings) keeps both the retry AND the anchor integrity — a duplicate index retires the wrong ↻ and later makes the whole quote list fail validation. A block carrying NO claim heading at all is still refused, as is a `claim_result` whose wire `index` disagrees (the route echoes the requested index, so that is a transport problem, not a model wobble).

- **The claim text is CLIENT-SUPPLIED and re-extraction is not an option.** Extraction is a model call and non-deterministic, so "claim 2" on a re-extract need not be the claim that timed out — a re-extracting retry would verify a different statement and splice its verdict under the old index. Every echoed field is bounded instead: `title` TRUNCATED at `CLAIM_TITLE_MAX` (presentation only), `quote` DROPPED over `CLAIM_QUOTE_MAX` (the `claimsEventPayload` rule — a truncated quote can resolve to a different span than the model meant), `sel`/`ctx` on the article route's own `FACTCHECK_SELECTION_MAX`/`FACTCHECK_HEADING_MAX`, and `index`/`total` as integers with `1 ≤ index ≤ total ≤ CLAIM_INDEX_MAX`. That ceiling is deliberately NOT `FACTCHECK_MAX_CLAIMS`: the pair comes off a PERSISTED turn, so lowering the cap must not make old turns unretryable. Stated decision: this is loopback-only and no worse than the integrate POST, which accepts a whole client-posted answer — the bounds are for accident and payload size, not trust.
- **Bounding is not the same job as SHAPE-neutralizing, and both run.** The bounds above are for accident and payload size; the prompt's DELIMITER CONTRACT is a separate question, because `buildClaimVerifyPrompt` writes `title` as one `CLAIM (n/m): …` line and fences `quote` between `"""` markers. So `shapeClaimTitle` collapses every whitespace run in `title` (raw newlines otherwise both break that single-line field and render the `/agents` run card multi-line) and `neutralizePromptFence` collapses any run of 3+ `"` in BOTH fields to one — the `neutralizeFactcheckSentinels` treatment, keeping readable content while destroying the marker, and idempotent for the same reason. Flattening runs before the length cap (so the cap counts real content) and the cap itself is the surrogate-safe `truncateUnits` (now exported from `ask-chat.ts`), as is the `/agents` run-name clip: a bare `slice` through an astral character stores a U+FFFD.
- **The excerpt is BEST-EFFORT.** The persisted `sel` reconstructs the SELECTION, not the surrounding excerpt: the route re-reads the page as it is NOW and re-runs `locateExcerpt`, so a page edited since the original check can have moved or lost the passage and the locator degrades. Acceptable because the prompt frames that block as "reference only" — the claim being verified comes from the turn.
- **A failed retry emits `app_error` and NO `claim_result`** (timeout, empty result, **a reply that missed the claim-heading contract**, connector error, preflight). The persisted answer, its outcome map and the rendered pane stay byte-untouched and the ↻ affordance stays live. A fresh synthetic ❓ would splice one hole over another and rewrite the reason text of a claim nobody re-verified. Timeout prose comes from `retryTimeoutReason`, NOT the fan-out's `claimTimeoutReason` — that helper falls back to the 110s per-claim constant, and a retry ran against the 180s `FACTCHECK_RETRY_TIMEOUT_MS`.
- **The retried block must OPEN with a `### <emoji> Claim n/m — <title>` heading** (`isClaimVerdictBlock` in `factcheck-sse.ts`, which runs the contract's ONE implementation — `parseFactcheckClaims` — over the block's first non-blank line rather than re-spelling the regex). A retried block is SPLICED over a well-formed one, so a reply that merely drifted off format would destroy the anchor `parseFactcheckClaims` / `correctableClaims` / the integrate route's edit anchors all read — turning a previously intact claim into an unanchored one. A mismatch therefore takes the app_error path ("the model's reply did not come back as a verdict block"). It deliberately does NOT require `n`/`m` to match the requested pair: a renumbered-but-otherwise-good block is a formatting wobble, not a different claim, and rejecting it would fail a usable retry.
- **The block is run through `linkifySourcesLines` before emission.** On a normal run `Sources:` lines are linkified once at assembly (`assembleFactcheckAnswer`); a raw retried block spliced into the answer would keep bare URLs, and `web-format.ts` has NO bare-URL autolinker. The helper is server-side (the client cannot fix it) and idempotent (per-block application is safe).
- **Its own trace root + its own `/agents` run** — `factcheck-retry` root, span `claude:claim-retry-<n>` **1-BASED** to match the `Claim n/m` heading contract the client retries against (the in-run fan-out's `claude:claim-<i>` labels are 0-based on purpose: that index names a worker slot, this one names the claim a reader clicked), tool children attached on BOTH paths (the shared `rebuildToolSpansAfterFailure` on the throw path). `tracedOneShot` deliberately owns neither the root nor the run — a one-shot with no registered run is invisible on `/agents`. **The root is finished in the runner's `finally`, keyed on `status`, so every terminal path closes it exactly once** — it used to be finished in the catch plus an `ok`-only branch, which left the two mid-`try` returns (empty result, non-verdict block) closing NEITHER, and an unfinished root renders as perpetually running on `/traces` forever since nothing revisits it.
- **Per-page single-flight, 409 `{state: "running", expiresAtMs}`.** Extends the atlas draft-synthesis precedent (`synthesisInFlight`, a bare `Set` answering `{state, topicKey}`) with a `Map<key, {startedAt, expiresAt}>`: the deadline rides the 409 so the client's "try again in…" copy needs no second route, and an EXPIRED holder counts as free (evaluated lazily on the next hit — no sweeper, no timer to leak; release is identity-checked so a late release can't free a newer holder). Taken only on the happy path, so a preflight failure can't wedge a page, and the route wraps the stream construction so a SYNCHRONOUS throw before `streamFactcheckRetrySSE` returns (leaving `onSettled` unwired) releases instead of wedging the page for the full expiry. Bounding the inputs is not bounding the RATE: one GET buys a tool-enabled 180s one-shot.
- **The slot's expiry is `acquire + FACTCHECK_RETRY_TIMEOUT_MS + CLAIM_RETRY_SLOT_SLACK_MS` (30s), and the slack is load-bearing.** The one-shot's own 180s budget starts AFTER the acquire (the route still has a page read and an excerpt locate to do) and the run's teardown — failure-path span rebuild, final SSE writes, the scaffold's `finally` — runs after that budget expires. Sized to exactly the budget, the slot frees itself while the holder is still tearing down and a second GET on that boundary starts a CONCURRENT 180s tool-enabled run. The slack only ever delays the LAZY heal of a slot whose `finally` never ran; the ordinary path releases explicitly.
- **Three blocks are SHARED with `factcheck-sse.ts`, not copied** — `makeClaimToolForwarder` (the tool-progress forwarder: the accumulate-BEFORE-the-gone-guard rule and the `{state, name, label, detail, url?, claimIndex}` payload the client's Consulting chips read), `rebuildToolSpansAfterFailure` (classify → `spanStartedAt` offset origin → fail-soft `attachToolSpans`; each caller keeps its own log line via `onError`) and `makeSafeWrite`. All three carry either a live client contract or a trace invariant, which is exactly what two copies would drift on.

## Waiting on you (`next-moves.ts`, `WikiPageMeta.movesYou`)

`movesYou` is DERIVED at index time from the page body: the number of OPEN steps in its `<NextMoves>` `you` lanes — list items not marked `[x]`, plus open `<Checklist>` rows; prose counts nothing (grammar and the count rule: the NextMoves section of `src/web/CLAUDE.md`). The step text lives once, in the body; there is no frontmatter flag, and a legacy `owner_actions:` key is ignored. `extractNextMoves` runs the shared `parseBlocks` over the body as `splitFrontmatter` (the function behind the renderer's `stripFrontmatter`) cuts it, so the index and the reader agree on where the body starts — a `----` closing fence included — and a block inside a code fence or a YAML block scalar is not a block; a page without the substring `<NextMoves` is never parsed. The walk is `countedNextMovesLanes` (`markdown-ast.ts`): it goes into Fold and open Callout bodies, sums every block, and skips any block inside a `<Historic>` or a resolved `<Callout>`; a stray `<Lane>` counts nothing, and a `<NextMoves>` nested inside another is not a block (its lanes are stray). An empty `- [ ]` item is not a step. Absent (not 0) on a page with no open `you` step, and it rides the hot listing (`toListing`'s rest spread) for the `/wiki` ✋ row mark (`aria-hidden`; the row's title carries the count) and the `✋ waiting on you N` chip, a third axis in the Status row beside ⚑ (`filters.waiting`, `waitingCount`). **Both are personal and hidden on a shared instance**: under `MUNINN_PROFILE=nais` (the read slice, `wikiToolsFlag()` false) the client renders no row mark and no chip, and `statusFacetVisible(pages, false)` does not open the row for this axis — a `you` lane is the author's step, and every colleague reading the pod would otherwise be told it waits on them. The reader's lane pills still render there; they carry the lane's own `who`. The `/plans` board reads the same function (`src/plans/source.ts`), which also keeps the first `MOVES_STEPS_MAX` (5) lead sentences (`leadSentence`: the opening bold run, else the first sentence — a bold `**Rune:**` label is skipped for the text after it — only when it is the item's FIRST bold run — a dot after an abbreviation is not an end (`isAbbreviation`: `e.g.`/`f.eks.` always, `kl.`/`kr.`/the months only before a number) (`no.` is not on the list: "Say no." ends a sentence), component tags and a `[ ]` marker are stripped), capped at 160 characters.

**Decisions waiting (`waitsOnOwner`, `WikiPageMeta.movesWaiting`, `waitingSince`).** The distinct `<Question>` ids a counted `waiting` lane of the owner's names that are open and ask `WIKI_ANSWER_OWNER`: named by the reader's own `namedQuestionIds` (`src/format/question.ts`) over the item with its wikilinks masked; a duplicated id is out; open is `parseQuestionPage(...).states`, an id absent from it included (one rare split from the reader's lane counts: the index parses the raw body and masks wikilinks only in lane items, while the reader parks every link, so a DecisionLog item `- **O1** see [[p|Closed 2026-10-01 (D1)]]` reads closed here and open there); asked is `isAskedAuthor` against `resolveQuestionTargets`. Both the lane and the question must agree. A lane with a `role` is the owner's when the owner's ident is in that `WIKI_ANSWER_GROUPS` group, whatever its `who` says; with no `role`, a `who` must name the owner: a whole word, case-insensitive, from the owner's name or ident or a group they are in, with letters beyond ASCII as word characters and `-` joining a word; a lane with neither is open. So, for an owner outside `fag` and `prioritering`, a wait on `fag`, on `prioritering`, on the calendar or on `Claude` does not count, a question with `to="fag"` in the owner's lane does not count, and a question naming nobody counts only in the owner's lane or an open one. `waitingSince` is the oldest parsed `since=` among the lanes holding a counted id. `buildWikiIndex` reads the owner and groups once per build (`__setWikiIndexAnswerConfigForTest` is the seam), so a change takes a restart and a re-index. «Owner set» has one definition, `waitOwnerFrom`: not a value with no target in it (`""`) and not a group name; a person's name with no ident is set. The index has no wiki name, so the wiki half of the gate is `/api/wiki/pages`' `waitsCounted`: `wikiTakesAnswers`, an owner in the route's config and an owner in the build that counted (`WikiIndex.waitOwnerSet`), so neither alone paints a 0. Only that listing serves the fields (`toListing`'s `includeWaits`, caller 1), and **never on the read slice**, which also omits `waitsCounted`: a count applies the owner's groups, so comparing it with a page's `q-for` line would tell a pod reader which group the owner is in. The Your work card's health strip (`wiki-work-card.ts`, efforts maps only) reads them from the live listing when it renders, and reads «owner not set» when `waitsCounted` is false. Its Steps and Shipped cells list pages with what the listing holds: no `since` for a `you` lane, `status_date` and no count for a shipped plan.

## Line-ref chips (`code-refs.ts`)

`renderWikiHtml` chips line-ref inline `<code>` spans and wraps pure ref groups after the wikilink restore (`chipLineRefs`, with the page's `code_at` pin). Rules, shapes and the toggle: the report-blocks section of `src/web/CLAUDE.md`.

## Cross-wiki paths (`cross-wiki.ts`)

A path an author wrote to a page in ANOTHER registered wiki, in an inline code span or under `sister:`. `cross-wiki.ts` is the one reading (pure), and the renderer, the page route's `twins` and the sweep all call it; `cross-wiki-targets.ts` builds its targets from a registry, and `rootAliases` is the `.wiki-reader.json` key.

- **The path:** an optional prefix ending in `/`, a root spelling, `/`, a page path ending in `.md` or `.mdx`, and in a code span an optional tail, ` § <heading>` (the link's fragment) or `:<line>` (kept as text; `chipLineRefs` chips it inside the link). The span's WHOLE text must be the path: `huginn-nav/wiki/` (a directory) and `X.md (note)` stay code.
- **Root spellings:** a wiki's `rootAliases` (`.wiki-reader.json`, a list of `/`-separated spellings) plus its registered root's tail: its last path segments, as few as make it differ from every other registered root (`rootTails`). The tail therefore depends on what else is registered: with one wiki whose root ends in `wiki` it is `wiki`, with two it is `huginn-nav/wiki` and `data/wiki`. A path links only when its page exists in that wiki's index. On a machine where the roots lie elsewhere (the pod) only an alias matches, so a wiki other pages name by path declares its spelling.
- **A tail names the root (D8):** an alias takes any prefix, a tail does not. On a tail match the text up to and including the tail must be a suffix of the registered root in whole path segments, after dropping a leading `~/` and any run of `./` and `../` (`namesRoot`); a leading `/` is dropped too, so an absolute path meets the same suffix rule. Why: with two wikis registered a root ending in `…/wiki` has the tail `wiki`, and `src/wiki/CLAUDE.md` in a code repo linked to that wiki's `CLAUDE.md` (the index check alone did not stop it: 111 such links in a mimir+jarvis sweep). A tail that is also one of the wiki's `rootAliases` counts as an alias.
- **Unicode:** the path is read in NFC and the index is asked for the NFC and the NFD name, since the index keys on the name the filesystem gave.
- **Read scope:** the caller passes the registry it may read from. The page route passes `readScopeRegistry(readSliceOnly)`, so on the read slice a path into a wiki that slice does not serve stays code and gives no twin. A path into the page's own wiki is never a target (`sameWikiRoot`).
- **Cost:** another wiki's index is fetched only when one of its spellings occurs in the page's markdown. The aliases are read from `.wiki-reader.json` directly, memoized for a minute, so the gate itself needs no index.
- **The link is `a.wiki-xlink`, never `a.wiki-link`**, and carries no `data-relpath`, `data-page` or `data-wiki-page`: the shell's click delegate, `wiki-cross-refs.ts` and the stale marks read those as a page of the wiki on screen. A click is an ordinary navigation. The author's own link around a span wins, and a span in a fence is left alone.
- **Twins:** `resolveTwins(markdown, targets)` reads `sister:` (a scalar, an inline list or a block list) at request time and `GET /api/wiki/page` sends `twins: [{wiki, relPath, title, href}]`, absent when none resolves. Never stored on the index and never in a listing: the raw value is an absolute path on the author's machine. The head markup carries them: `articleHeadHtml(…, twins)` passes them to `statusLineHtml(…, twins)`, whose `.wiki-sl-twins` slot holds `twinsHtml` (`wiki-quiet-header.ts`): the first as a chip, the rest behind «+N», a `<details>` that `wireTwinMenu` (`wiki-twin-menu.ts`) closes on Escape while focus is in it or nowhere (never one another listener marked `defaultPrevented`), on focus moving to an element outside it and on an outside pointer-down, and fits inside `#articleWrap` on open and on every resize. The slot is `display: none` while empty, so a page with no twin lays out as before.
- **Not done here:** cross-wiki edges in the graph, backlinks or Connections; a plain-text path outside backticks; a path into the page's own wiki.
- **The sweep:** `bun --no-env-file scripts/cross-wiki-sweep.ts <name>=<root> <name>=<root> … [--list]` renders every page of each wiki against the others and prints written, linked and dead paths and the `sister:` entries resolved. Give it every wiki the instance registers: the tails depend on the set. `--lint` adds lint checks 31 and 32 (`lint-cross-wiki.ts`).

**The lint (`lint-cross-wiki.ts`):** checks 31 and 32, paths into another registered wiki (D6 of the cross-wiki-links plan), both warnings, on every page the lint reads. `cross-wiki-dead-path`: an inline code span (`detail: "span"`) or a `sister:` entry (`detail: "sister"`) that carries another wiki's root spelling and names no page there, one finding per occurrence; a span carries a line only when its text occurs once past the frontmatter, and a `sister:` finding is on the `sister:` key's line (the last key, which YAML reads). `sister-one-way`: page A's `sister:` leads to page B in another wiki and B's `sister:` leads to no page A, one finding per pair on A (`detail: "<wiki>:<relPath>"`); the message names the page of A's wiki B names instead, when it names one. Both sides are compared as resolved pages, each read against its own wiki's targets, so an alias on one side and an absolute path on the other is two-way.

- **Same reading as the renderer:** a page whose text carries a target's spelling is rendered (`renderWikiHtml` with `crossWiki` and `onCrossWikiSpans`), and the spans are the ones `crossWikiSpans` hands the render pass: a span in a fence, in other rendered code or inside an author's link that renders as `<a>` is neither a link nor a finding; a span inside a link the renderer drops (a relative page, a path, an image, `mailto:`, `javascript:`) stays code and is a finding. `lint-cross-wiki.test.ts` holds the two against a source oracle.
- **Deps:** `lintWiki(index, { crossWiki: { registry } })`. The linter-findings route, the lint-proposals route and the `wiki-linter` watcher pass `getWikiRegistry()`, the whole registry: the lint is the owner's view, not a read slice. Absent, or with no other readable wiki, both checks are silent; `sister-one-way` is also silent when the linted wiki is not in the registry.
- **Not a finding:** a path or `sister:` entry into the page's own wiki (not a target, as in the renderer).
- **Run it from the shell:** `scripts/cross-wiki-sweep.ts … --lint` prints both checks next to the sweep's dead lists.

## Query files (`page-files.ts`)

`loadPageFiles(root, relPath, markdown)` reads every `csv=`/`sql=` a page's `<Query>` blocks name, and every `src=` of its `<CaseBoard>`, `<DeltaTable>`, `<Diagram>` and `<Steps>` blocks (a `<Diagram>`'s HTML sibling too, on its own guarded read: the `<Diagram>` section of `src/web/CLAUDE.md`) — collected from the parsed AST (`pageFileRefs`), so a tag inside a code fence or the frontmatter reads nothing — and returns the synchronous lookup `renderWikiHtml` takes as `files`. Only `GET /api/wiki/page` calls it; no new route, so the nais read slice is unchanged. Rules, in order: a ref is relative to the page's folder with `/` separators (absolute, backslash, `\0`, drive, or a segment the index scan skips — a dot segment or `node_modules` — ⇒ `invalid`); extension allowlist PER KIND (`PAGE_FILE_KIND_EXTENSIONS`: `csv` for `Query csv=` and `DeltaTable src=`, `sql` for `Query sql=`, `yaml`/`yml` for `CaseBoard src=`, `.architecture.json`/`.workflow.json`/`.lifecycle.json` for `Diagram src=` and `Steps src=` (both kind `diagram`) — never a bare `.json`; `pageFileRefKinds` says which kinds name each ref) by ONE rule (`pageFileExtension`: the multi-part archify suffix after a non-empty stem, else the last `.`, none for a dotfile; the bucket mirror reads it too), checked lexically BEFORE any IO against the kinds that name the ref, and again on the realpath, which must be of the ref's own kind (a `runs.csv` symlinked to a `.yaml` is `extension`); the renderer re-checks the ref against its own attribute's kind (`lookupPageFile(files, ref, kind)`), since one ref is read once for every component naming it; a `..` that climbs above the root at any point, even one that comes back in, ⇒ `unavailable` (`resolveEmbedRelPath`, the `<Embed>` rule — otherwise `../<root's name>/x.csv` tells a page the root's folder name); `resolveContainedFile` — lexical prefix under `path.resolve(root)`, then realpath of both and the prefix again — which `/api/wiki/html` also calls, mapping its three reasons to its old 400/404/404. The bytes then come from ONE handle opened on the real path with `O_NOFOLLOW | O_NONBLOCK`: `fstat` must say a regular file (a FIFO answers at once, never blocks) with `nlink` 1, size ≤ `PAGE_FILE_MAX_BYTES` (1 MB), and at most cap + 1 bytes are read from that handle: more than the cap ⇒ `too-large` (a file grown past it after the check), otherwise what was read is served — a symlink swap is never followed. Refs are read one at a time in source order against a per-page budget, `PAGE_FILE_PAGE_BUDGET_BYTES` (8 MB) ⇒ `budget` past it, and at most 50 distinct refs (`limit`). A leading BOM is dropped; a NUL becomes U+FFFD (it is the wikilink sentinel delimiter). Missing, outside and a symlink swap all answer `unavailable`, so a page cannot probe the disk. Not applied: the wiki's `.wiki-reader.json` `include` globs. Two residuals, both needing write access to the wiki tree: a DIRECTORY on the path swapped for a symlink between the realpath and the open (`O_NOFOLLOW` covers the last segment), and a HARD LINK to an outside file — the `nlink` check is best effort only: once the outside name is gone (saved by rename-over) the in-wiki name is the only link and is served, and under a rename race `fstat` can report 1. A bucket-mirrored wiki (`bucket-mirror.ts`) mirrors every `.csv`/`.sql`/`.yaml`/`.yml` and archify `.architecture.json`/`.workflow.json`/`.lifecycle.json` object in the bucket under `PAGE_FILE_MAX_BYTES` too (by extension, not by reference), so a page's data files reach the pod wherever they sit under the root. On melosys-felles the publish script decides what is in the bucket: it uploads, scanned, the data files a page names, found by a line-based port of this rule that is a superset of what the reader reads (it also finds tags nested deeper than three components or behind a close tag that crosses a container), pinned to `page-file-refs.cases.json` (`page-file-refs-cases.test.ts`; navikt/melosys-muninn keeps a copy). Since muninn-nais #24 the port reads `<Diagram>` and `<Steps>` too and uploads each diagram file with its HTML sibling; Remove targets both (`felles-remove.ts`, the felles Remove section below), and the fixture's `removeCases` pin that file list (the NAV copy receives them by hand). Rendering: the `<Query>` and `<CaseBoard>`/`<DeltaTable>` sections of `src/web/CLAUDE.md`.

## ⧉ Copy path (breadcrumb)

The open page's path ON DISK — `wikiPagePath(root, relPath)`, absolute wherever the server named a root (`servedRoot` in `wiki-routes.ts`, injected as `window.__WIKI_ROOT__`, read by `readActiveWikiRoot`) and the relPath alone otherwise. Every registered wiki has a root, so this is not a mimir-only affordance; the /plans drawer's button is the same two functions (`views/components/copy-path.ts` — the clipboard write and the join both live there, one fallback path rather than two that drift).

Five things about it are deliberate and easy to undo by accident:
- **The path rides on the button** (`data-copy-path`), not re-derived at click time from module state a navigation may already have moved — so the tooltip and the clipboard cannot name different pages.
- **It is in NEITHER read-only selector list.** Copying a path spends no model call, writes nothing and reaches no network, so it stays live on a `WIKI_READONLY_ROOTS` wiki — which is the kind whose paths get pasted into briefs most. Adding `COPY_PATH_BTN_ID` to `WIKI_READONLY_EGRESS_SELECTOR` dims a control that has nothing to refuse.
- **The breadcrumb's leaf is the page's TITLE, not its filename**, which is exactly why a copy button is needed rather than selecting the trail: on mimir the two share nothing.
- ⚠️ **It is ICON-ONLY, the row WRAPS, and the rule is ENFORCED by the spec, not recorded in a comment.** `.wiki-bc-trail` is the row's only shrinkable item, so every action added to that row comes out of the trail's width: a LABELLED button (~104px) rendered it at 27px at 1280 and 0px at 800 with the document scrolling 48px sideways; the glyph costs ~38px (a 30px button plus the row's 8px gap) and `flex: 1 1 160px` + `flex-wrap` catches the rest. Do not record width measurements in a comment: the invariant is what is stated (the trail stays legible; the row never overflows its pane; it wraps ONLY where a single line would leave the trail cramped — the counterfactual below, not a bare "does one line fit", which the shipped basis deliberately does not satisfy at 960/980 where wrapping buys the trail 214/234px instead of 129/149px) and `e2e/wiki-copy-path.spec.ts` **sweeps 760–1920px in both selection states** to enforce it — both states because ✨ Explain and ✓ Fact check are hidden until text is selected, so every hand sweep measured a row two items shorter than a reader mid-selection sees. With a selection live the row may legitimately wrap where it otherwise does not, so the no-wrap check is scoped to the no-selection case. The no-wrap half is a **counterfactual, not a width list** — the spec forces `nowrap`, reads what the trail would have got, and only then asks whether wrapping bought anything, which is what makes it portable: where a flex row breaks depends on platform font metrics, and CI proved it by failing on Linux at two widths that stay on one line on macOS. The spec brackets the basis from both sides (120–160 pass; 100, 180 and removing `flex-wrap` fail) without dictating one value. Re-tune by changing the basis and running the spec.
- **A blank path is a REFUSAL, not a copy.** `writeText("")` resolves, so copying nothing would report success while emptying the reader's clipboard — `wikiPagePath` answers `""` for a blank relPath and the click reports "Copy failed". The accessible name carries that verdict too: an `aria-label` overrides a button's text, so a static one silences the only feedback a clipboard write has, hardest on the `execCommand` path that is PRIMARY on the plain-HTTP tailnet deployment.

**It is also a disclosure**, small but real: `GET /wiki` ships the host's absolute directory layout for the selected wiki (`window.__WIKI_ROOT__`) to whoever can load the page; `/api/wiki/*` ships none. In an authenticating `MUNINN_AUTH` mode it is bounded by `/wiki` being admin-zone under `src/auth/zones.ts` on a default-profile instance — role `user` (including `local` mode's credential-less loopback identity) gets 403 there. Only under `MUNINN_PROFILE=nais` is `/wiki` a user-zone path (`WIKI_READ_SLICE_PATHS`, GET/HEAD only, admitted by `servesWikiReadSliceOnly`), and there the page withholds the root (`__WIKI_ROOT__ = ""`, so Copy path copies the relPath alone) and the read routes serve read-only roots only (`src/dashboard/routes/wiki-read-scope.ts`); `/plans` already ships its wiki root the same way. With `MUNINN_AUTH=off` no zone middleware is mounted (only the `off` origin guard, which does not gate a GET), so on a tailnet-served instance it discloses the username and home layout — including for `WIKI_READONLY_ROOTS` entries such as `~/.claude/projects`. Wiki content cannot read it: explainer pages render in an iframe with no `allow-same-origin`.

Acceptance: `e2e/wiki-copy-path.spec.ts` (two temp wikis in ONE process, the second registered read-only).

## ⇪ Felles — publish to melosys-felles (`felles-publish.ts`, `POST /api/wiki/felles-publish`, `GET /api/wiki/felles-status`)

A breadcrumb button on a wiki named in `FELLES_WIKI_PUBLISH_WIKIS` that runs the operator's own `publiser-felles-wiki.ts` (`FELLES_WIKI_PUBLISH_BIN`, in `muninn-nais`) on the open page: **Dry run**, **Publish**, a `--tillat-ident` checkbox (default on, the 2026-10-01 decision), **⧉ Copy command** for the same line in a terminal, and **Remove…**, which deletes the page's object from the bucket. The dialog (`views/components/wiki-felles-publish.ts`) shows the script's output and one line per exit code and action (0 ok, 1 refused by the scanner, 2 usage/environment, 3 upload or delete failed).

- **Remove is two runs in the dialog.** **Remove…** runs the script's own `--fjern --dry-run`, which prints the object name a remove targets; only then does **Confirm remove** appear, and only that click sends the real delete. The script's dry run never asks the bucket, so it names the object without proving it exists — a never-published page answers the confirm with exit 3, which the dialog reads as «was not in the bucket». Any other run hides the confirm row again. The two-step rule is the DIALOG's: the route itself accepts `{action: "remove", dryRun: false}` behind the same-origin gate alone, as it accepts a publish.
- **Remove sends the relPath in NFC**, because the script uploads `normalize("NFC")` and deletes the name it is given, while readdir returns an NFD path as written.
- **Remove takes the page's data files too** (`felles-remove.ts`, architecture review 2026-10 finding 11, class check on PR #725). Publish uploads the `.csv`/`.sql`/`.yaml` and archify diagram files a page reads, and since muninn-nais #24 each diagram file's HTML sibling (`x.workflow.json` → `x.html`, `diagramSiblingRelPath`) beside it; `--fjern` deletes only the objects it is given, so remove lists the sibling right after its diagram file (architecture review 2026-11-16 F48: a left-behind `x.html` is mirrored and listed as a page on the pod). The file list both repos derive is pinned by `removeCases` in `page-file-refs.cases.json`. A sibling is checked against the reader's sibling cap (`DIAGRAM_HTML_MAX_BYTES`, 2 MiB) rather than 1 MiB: the larger cap can only target an object publish never uploaded, which is harmless (below). The rule: **remove targets exactly the object names publish would upload for the page as it stands, minus a file another local page uses (`keptShared`): it reads it, `<Embed>`s it (`extractEmbedTargets`), or is it as a page of its own (an indexed page, compared lowercase + NFC, that is not folded under the page being removed)**. The index lists every `.html`, the page's own diagram sibling included, as an attachment whose `parent` is that page (`pairAttachments` rule 3), so the route passes the index pages with their `parent` (`IndexedPage`) and the page's own sibling is targeted; a sibling folded under another page (a same-stem `x.md` beside `x.html`) or under none stays, also when its diagram JSON is missing locally (F48 fix round 2: round 1 kept every sibling as "an indexed page", and mimir's `blogs/mdx-showcase/fix-round.html` is archify output attached to the page removed, not a standalone explainer). Where remove cannot mirror publish, a targeted object that publish never uploaded must be harmless, so the route reads «not in the bucket» as success (`fellesFjernVerdict`, below).

  **Target set**, per data file the page names (`publishDataFileCheck` + the collision pass; tests: `felles-remove.test.ts`, the `FsProbe` seam simulates APFS and ext4):

  | Publish's outcome for the file | Targeted | Why |
  |---|---|---|
  | uploaded (regular file, readable, ≤ 1 MiB, name accepted; a diagram's HTML sibling is checked against the reader's 2 MiB `DIAGRAM_HTML_MAX_BYTES` instead, as above) | yes, as its NFC name | publish uploads `normalize("NFC")` |
  | missing (`lstat` finds nothing) | no | publish skips it |
  | a symlinked folder in the path (`relUnder`) | no | publish refuses it |
  | the file is a symlink, a folder, a FIFO, or unreadable (`O_NOFOLLOW` open fails, `fstat` not a file) | no | publish refuses it |
  | over 1 MiB (`MAKS_DATA_BYTES`), or a diagram's HTML sibling over 2 MiB | no | publish refuses it |
  | a name `sjekkStiform` refuses | no, listed in `keptRefused` | one such name makes `--fjern` delete nothing |
  | two different names, one key (lowercase + NFC), both found locally | no, neither | publish refuses both (`kollisjonsnøkkel`) |
  | two spellings of one NFC name | once, NFC | one object; uploaded when either spelling passes, in either order (finding V3) |
  | case variant: `Data.CSV` names `data.csv` | APFS: yes, as `Data.CSV`; ext4: no | follows `lstat`, as publish does |
  | refused by the scanner or the encoding check | yes (not mirrored) | its delete answers «not in the bucket» = success |
  | changed locally since the publish (now over the cap, renamed) | no (not mirrored) | its object stays: the status's `muligensForeldreløse` covers it |

  A data file only the bucket's copy of another page names is not seen: when the removed page names it too, remove targets it, and that published copy shows «File not available» until it is published again. The status lists that other page as changed or missing locally; `muligensForeldreløse` does not cover it, since it holds files still in the bucket.

  **Outcomes**, read by `fellesFjernVerdict` from the script's lines: `deleted` (exit 0); `missing` (exit 3, and every `Feil: sletting av <url> feilet (exit N): <detail>` line has the detail equal to the URL — gcloud's `matched no objects or files` prints the URL last; the summary must add up); `failed` (exit 3 otherwise: a logged-out gcloud, a network error, a masked detail, lines that do not add up); `error` (exit 1 or 2 or any other code); `timeout` (no result). A real remove runs the page alone first; the data-file run follows only when the page run is `deleted`. A page run that reads `missing` runs no data delete: «not in the bucket» does not prove the data files unused, since a page published under another name may still show them. Example: a page renamed locally from `old` to `new` and not yet published; Remove on `new` reads `missing`, and deleting `d.csv` would break the live `old` page on the pod.

  | Page run | Data-file run | Status line | Next |
  |---|---|---|---|
  | `deleted` | none (no data files) | Removed. | — |
  | `deleted` | `deleted` or `missing` | page removed, data files gone | — |
  | `deleted` | `failed` | a data-file delete failed with an error muninn does not read as «not in the bucket» | **Retry data files** |
  | `deleted` | `timeout` | timed out or could not start | **Retry data files** |
  | `deleted` | `error` (exit 1, 2, other) | exited with code N | the data files' `--fjern` command |
  | `missing`, no data files | none | «was not in the bucket», nothing deleted | — |
  | `missing`, data files | not run | «was not in the bucket»; the data files were left in the bucket, since a page published under another name may still show them | check the «Felles» chip (a page published under its old name is listed as missing locally); if no published page shows them, the data files' `--fjern` command |
  | `failed` (exit 3, not only «not in the bucket») | not run | the page may still be published; nothing else deleted | the page + data files' `--fjern` command |
  | `error` (exit 1, 2, other) | not run | refused / environment / code N; page may still be published | the same command |
  | `timeout` (504) | not run | page may or may not be deleted; data files left alone; run Remove… again (it deletes the page if still there, else shows the data files' command) | — |

  | Retry data files | Status line | Next |
  |---|---|---|
  | `deleted` / `missing` | the data files are gone | — |
  | `failed` | a delete failed with an error muninn does not read as «not in the bucket» | **Retry data files** |
  | `timeout` (504) | did not return | **Retry data files** |
  | `error` | exited with code N | the data files' `--fjern` command |
  | 409 `page-not-gone` | no recent record that this instance deleted the page; run Remove… again | — |

  Retry is offered only after a page run that deleted the page, never after an unexplained exit 3 or a page run that reads `missing`, and it cannot loop on a file that is already gone (a data run that reads `missing` is success). The ROUTE enforces the same rule: a page run that reads `deleted` records the page (wiki + NFC relPath) in an in-process map; any other page outcome (`missing` included), a real publish or a sync drops it, and it expires after `FELLES_GONE_TTL_MS` (15 min, a re-publish this process cannot see). `dataFilesOnly` without a fresh record is a 409, before any spawn. A reopened dialog on a page already gone deletes no data files: Remove… again reads the page as `missing`, leaves the data files, and shows their `--fjern` command for a terminal. The dry run never asks the bucket and stays one run naming every object; the route claims the run slot before the pre-read, so the 409 answers before any file is read. Tests: `routes/wiki-felles-publish.test.ts` (one row per cell, over `src/test/felles-fjern-fake.ts`, whose lines match the real script's), `views/components/wiki-felles-publish.test.ts` (`fellesRemoveView`, one row per cell).
- **Known limit: one bucket for every allowlisted wiki.** Each wiki maps its relPath straight onto the bucket root, so with two wikis in `FELLES_WIKI_PUBLISH_WIKIS` sharing a relPath, publish overwrites and remove deletes the other wiki's object. Today the list has one wiki.

- **muninn uploads nothing.** The script's scanner is the only guard against personal data on a page the whole team reads; a second uploader here would be a second, weaker guard.
- **The spawn is `<bun> --no-env-file <bin> [--dry-run] [--tillat-ident] <root> ./<relPath>`** to publish and **`<bun> --no-env-file <bin> --fjern [--dry-run] --ja -- <relPath>`** to remove (`fellesScriptArgs`), with the relPath taken from the index either way (an unlisted page is a 404, so a page can be removed only while it is in the local wiki); remove sends it in NFC (below). Publish keeps a dash-led page from being read as a flag with `./`, since a `--` placed directly after the script path is swallowed by Bun. Remove cannot use `./` — there the relPath IS the bucket object name — and its `--` comes after `--fjern`, where Bun leaves it alone. `--ja` answers the script's own prompt; the dialog's confirm step is the question. The root is absolute. The body's `action` is `publish` (the default), `remove` or `sync` (below); remove needs no `allowIdent`, since the script refuses `--tillat-ident` with `--fjern`.
- **The child environment is an allowlist**: `PATH` (gcloud), `HOME` and `CLOUDSDK_*` (its login), `TMPDIR`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, and `FELLES_WIKI_BUCKET`. **`--no-env-file` is half of it**: without the flag Bun reloads muninn's `.env` from the working directory and every secret the list leaves out comes back (measured). The Stamp route passes the same flag when `WIKI_STAMP_BUN` names a Bun binary (`stampInterpreterArgv`; see the Stamp section).
- **Gates**: the stamp route's same-origin check (`decideStampRequest`, 415/403), both variables set with an absolute script path, the `default` profile, the wiki name in the allowlist (403), and not a `WIKI_READONLY_ROOTS` root (403 — publishing is egress). A `MUNINN_WIKI_READONLY` instance refuses every POST action, dry runs included, and leaves the read-only status GET alone. The listing payload carries `fellesPublish: {bin, bucket?}` only where the button renders; the route re-checks everything.
- **One run at a time, held twice.** The route is single-flight per process (409 while a run is in flight). Every spawn — publish, remove, sync and status — leads its own process group (`runProc`'s `processGroup`), so a timeout sends SIGTERM to the script AND the gcloud it started. `runProc` rejects, and the slot frees, as soon as the group LEADER exits or after the grace plus the post-kill wait, whichever comes first; it does not wait for the other members. When the leader dies on the SIGTERM, the group gets SIGKILL at once; a leader that outlives the grace gets SIGKILL then. A request gcloud had already sent can still have gone through, so the 504 copy says the run "was stopped" and that an upload or delete may already have finished. A child that starts its own session leaves the group and is not signalled. And the dialog holds itself open: ✕ is disabled, `cancel` is prevented, and a `close` while running re-opens it — Chrome makes a REPEATED Escape non-cancelable (close-watcher anti-abuse), so `cancel` alone let a third Escape drop the result. Exit 1 reads "refused by the scanner, or the script failed": a crash also exits 1.
- **⧉ Copy command** prefixes muninn's `FELLES_WIKI_BUCKET` when set, so the line targets the same bucket as the button. It says `bun --no-env-file` where the route runs `process.execPath --no-env-file`: without the flag, bun loads the `.env` of the directory the line runs in, and a muninn checkout's `.env` can override the bucket or credentials.
- Registered in the `wiki` tool group, so `MUNINN_PROFILE=nais` drops it.

### Sync: «Felles: N changed» (`felles-status.ts`)

The bucket IS the sync list: a page is tracked once it is published, and **Remove…** untracks it. A rail chip under the toolbar, on the same wikis as the button, says how many published pages changed locally since; its dialog lists the changed pages (reader links) with their changed files (the page's own path shows as "page changed", not repeated under its link), the pages the scanner refuses with its reasons, pages missing locally, orphan data files, and **possible orphans** — data files no local page names while some tracked page is not `uendret` (`muligensForeldreløse`, mapped to `maybeOrphans`); the bucket's copy of that page may still name them, so their section carries no `--fjern` hint, as the script prints none. It runs **Dry run** and **Publish changed (N)** with the page dialog's checkbox and output panel. The ⇪ Felles button gets a warning dot and the title "Published copy is out of date…" on a `changed` page, and an error-hue dot with "Local copy is refused by the scanner — the published copy is older" on a `refused` one.

- **The status is the script's own `--status --json`**: `<bun> --no-env-file <bin> --status --json [--tillat-ident] <root>`. The GET's `allowIdent=0|1` (default 1, the dialogs' default; anything else is a 400) sets the flag, which decides whether a page with a NAVident is `changed` or `refused`. The route parses the one JSON object it prints and refuses any other shape whole (502 `bad-status`), including an unknown `tilstand` — the state table is a `Map`, so `toString` or `__proto__` is not a state — and a missing `muligensForeldreløse`; it never passes stdout through. Anything that throws inside the status run is a 502 too, never a rejected promise. Exit 2 is a 502 with the script's last stderr line; a timeout (`FELLES_STATUS_TIMEOUT_MS`, 60 s) a 504. A path the scanner flags arrives masked (`[skjult sti: …]`) and is marked `masked`: the dialog prints it as text and the stale marker never matches it. Pages match in NFC on both sides.
- **The GET gate**: the path is on `SIDE_EFFECTING_GETS` (`src/auth/origin.ts`), and the route adds `decideFellesStatusRequest` — `decideStampRequest`'s origin rules without its content-type rule (403 `cross-origin`), plus a required `x-muninn-felles: status` header (403 `missing-header`). A cross-origin page cannot add that header without a CORS preflight muninn never answers, so an `<img>`, a `no-cors` fetch or a link cannot make the instance spawn gcloud, even in a browser that sends no `Sec-Fetch-Site`. Then the POST's gates except its instance check: configured bin, allowlisted wiki, not a read-only root, `default` profile.
- **One spawn per wiki and flag, cached `FELLES_STATUS_TTL_MS` (30 s).** Concurrent requests for the same (wiki, `allowIdent`) join the spawn in flight; a success is cached, a failure is not. A POST run that could have changed the bucket — it spawned (or timed out) and was not a dry run — moves a generation counter when it ends, so a status spawned before that is neither cached nor joined afterwards. A dry run, a request refused before spawning and a spawn that failed leave the cache alone, so a Dry run costs no fresh gcloud listing. The status does NOT take the run slot: it is read-only and the reader asks for it while a sync runs.
- **The reader loads it after the render** (a `setTimeout` after the first listing that offers ⇪ Felles), shows "Felles: checking…" meanwhile and "Felles: status failed" (reason in the title, click retries) on an error. The chip is updated in place, and its loading state is `aria-disabled` rather than `disabled`, so a keyboard retry keeps focus on it; its slot is `aria-live="polite"`. A failed status keeps the last good per-page states, so the markers stay. A navigation repaints the marker from the answer it holds, without a request. It also reads the status again on the reader's own refetch triggers (focus, visibility, the heartbeat), through `maybeRefetchPages` and its 30 s throttle (`FellesSync.refresh`, no "checking…" flash), never while a dialog run is in flight: that run reloads the status itself when it ends, in a newer generation (architecture review 2026-10, finding 67). A click on the chip in its ok state opens the dialog and then reads the dialog's view again; with the checkbox on (the default flag) that one request also updates the chip and the page markers. A view read whose lists render the same HTML leaves the lists' nodes in place, so a link under the pointer survives it.
- **It refetches after every real run except one the route refused before spawning** (400, 403, 404, 409, 415, 501; `fellesRunCouldChangeBucket`), in either dialog, and never after a dry run. A sync dry run that answered reloads the dialog's own view instead (finding 79) — not as a new generation, since it changed nothing; with the default flag that read refreshes the chip too. An outcome the client cannot read — a dropped connection, a 500, a 200 that is not JSON, a 502 (a proxy's 502 looks like the route's spawn failure) — counts as a run that may have changed the bucket. Such a refetch is a new client generation: it never joins a request sent before the run, and an answer to an older generation is never painted — a status sent before a fast publish would otherwise come back after it and keep the marker on. **Known gap (deferred):** a connection that drops while the run is still in flight refreshes at once, and the route serves its cached pre-run answer until the run ends, so the chip stays stale until a reload or a later refresh; a fix needs the status route to know a run is in progress.
- **The sync dialog reads its own status with its checkbox's flag**: unchecking `--tillat-ident` reloads it with `allowIdent=0`, so «Publish changed (N)» counts what that run would send; the chip and the marker keep the default. Publish changed stays disabled from a run's end, or a checkbox change, until a status for it arrives; a failed reload shows its error in the dialog and keeps the button off. The checkbox and the dialog's links are held while a run is in flight (the lists are `inert`), so a click cannot navigate behind the modal.
- **Sync is `action: "sync"`** on the POST: `{wiki, action, dryRun, allowIdent}`, no relPath (a relPath is a 400), spawning `--synk [--dry-run] [--tillat-ident] <root>` under the same single-flight as publish and remove (409). It runs under `FELLES_SYNC_TIMEOUT_MS` (10 min): one `gcloud storage cp` per file in sequence — 47 files for 9 pages measured — at up to ~10 s each plus the listing and scan. The route also lifts the server's 255 s `idleTimeout` for that request (`server.timeout(req, 0)`); Bun 1.3.10 measured not cutting a pending handler at it anyway. Exit 3 means an upload failed and some pages may be published; 1 means a page is refused (the others went up) or the script crashed. **The outcome line reads the run AND the status after it** (`fellesSyncRunOutcome`): the real wiki keeps a page the scanner refuses for good, and `--synk` exits 1 whenever the status holds a refused page, so exit 1 with nothing left changed and at least one refused page reads "All changed pages were published. N refused page(s) were not — see Refused." (a dry run: "would be", judged on the refused count of the status read AFTER the dry run, since a dry run leaves the changed pages changed and the status the dialog opened with can be minutes old). A dry run's exit 1 reads ok only when its own output carries the script's summary line with a refused count above 0 (`Oppsummering: N klar(e), M avvist`, `fellesDrySummaryRefusals`): a crash also exits 1, prints no summary, and the status before and after it both hold the permanently refused page. Exit 1 with pages still changed, or with no refused page, stays red, and its line says pages were published only when `changed` dropped below the view the run started from (finding 79).
- **A page missing locally carries its remove command** (finding 80): `bun --no-env-file <bin> --fjern -- <relPath>` in NFC, prefixed with muninn's `FELLES_WIKI_BUCKET`, with a ⧉ Copy (`fellesRemoveCommand`). The route cannot remove it: it refuses a relPath the index does not list. The command has no `--ja`, so the script asks before it deletes. A masked path gets no command.
- **The chip sits in the rail, not the breadcrumb**: the status is about the whole wiki and must show on the start view, and the breadcrumb row has no width to spare (the Copy path section above).

Acceptance: `felles-publish.test.ts`, `felles-status.test.ts`, `routes/wiki-felles-publish.test.ts`, `views/components/wiki-felles-publish.test.ts` and `e2e/wiki-felles-publish.spec.ts`.

## The page rail's recall aids (Activity · Pinned · Jira-key jump)

**Activity** leads the rail: pages recently CREATED, then pages meaningfully
CHANGED, in one list ranked by one score (`views/components/wiki-activity-rank.ts`,
pure and DOM-free; `renderList` calls it once per render over the FILTERED pages,
so a facet narrows it exactly as it narrows Pinned). Five factors,
all read off the listing muninn already ships: creation recency and change
recency (exponential decay, `halfLifeNewDays` / the shorter `halfLifeChangedDays`,
which is one of the two terms separating a creation from a change of equal age, `changedWeight` being the other), a **page-age**
discount and a **backlink** discount on a change — together the reason a touch to
`log.md`-shaped traffic or to an old hub never leads — and a **type** boost for
plans (in-flight and proposed most) and, at a third of a plan's share, blogs. The two signals are the sweep-aware
`pageAddedMs`/`pageTimeMs`, never raw `mtimeMs`/`gitCreatedMs`: a mechanical pass
moves every mtime in the wiki, and ranking on that is the "148 plans edited this
minute" failure those functions exist to absorb. ⚠️ **The mtime rule has ONE
exception, and it is where that failure came back**: a DIRTY page's mtime is
trusted, because git has not recorded that edit yet — so a mechanical frontmatter
write (a series join across twelve pages, a burst of `/plans` flips) made every
page it touched read as edited minutes ago. `buildWikiGitDates` now COMPARES a
TRACKED, MODIFIED page against its `HEAD` blob and drops it from `dirty` on either
of two verdicts, so it dates from git history like a clean page: `metadata-only`
(the body after the fence is byte-identical and, with every column-0
`METADATA_ONLY_FRONTMATTER_KEYS` line stripped from both sides — the four
provenance keys plus `series`/`series_label`/`priority`/`plan_status`/`status_date`
and the three cull keys `signal`/`signal-reason`/`superseded_by`, plus the line-ref commit pin `code_at` and the declared work-map `effort` —
the two frontmatter remainders are identical IN ORDER, so a hand edit that only
reordered `title:` and `tags:` is an edit)
and `identical` (equal texts, which `git status` still reports as modified after a
`chmod`). Everything else is an `edit` and keeps its mtime — and `edit` is the
DEFAULT, so there is no unnamed page to guess about: a body difference, a page
with no frontmatter, a differing key outside the set, an indented or unparsed
frontmatter line, a missing `HEAD` blob, an unreadable, non-UTF-8 or
NUL-carrying file. The HEAD side is ONE `git cat-file --batch` fed
repo-relative paths on STDIN — a path with a space, a quote or a non-ASCII byte
needs no quoting there (a path containing a NEWLINE is the one shape stdin cannot
carry; it is left out of the batch and stays dirty), and no `diff.*` user config
can change the spelling an answer comes back under, which is the whole class of
bug the `git diff HEAD` text parse this replaced was built on. Untracked and deleted paths pass through
UNTOUCHED (an untracked page has no `HEAD` blob, and dropping it would also count
it into `store.ts`'s unexplained-miss warn); the comparison is against `HEAD`
rather than the index because both wiki writers stage before they commit; and a
changed line counts only INSIDE the frontmatter block `parseFrontmatter` reads,
since mimir documents these very keys at column 0 inside body code fences. The
classification carries its OWN budget (`GIT_DATES_CLASSIFY_TIMEOUT_MS`) whose
loser is the UNCLASSIFIED dirty set, never the empty one. The same verdict
covers COMMITTED history: a page's newest non-sweep commit is compared with its
parent blob, and a `metadata-only` or `identical` one (a pure rename) steps back
to the commit before it, up to `METADATA_TOUCH_MAX_STEPS` (8). The sweep
threshold cannot catch these, because a mechanical writer commits per call — the
2026-09-21 lint accepts were 38 commits of 2–12 pages and dated 93 of mimir's 139
series members to that morning. Rules and degrades: the metadata-only section of
`src/wiki/git-dates.ts`. ⚠️ A **change means the update signal's own KIND is `updated`** (`pageDateKind`),
never a gap between two dates: `updatedSignal` falls back to the git CREATION
date for a page whose every commit was a sweep, and read as a date it makes
such a page "changed <the day it was created>", outranking the creation it is
made of (534 jarvis pages have the shape; all are old enough to sit under the
floor today, so it bites when the floor is recent — a re-clone, an import). A
page with NO creation signal at all (no git history, no birthtime, no
frontmatter `created:`; mtime is its only date) is eligible as a change with its
age factor at 1 — an unknown age is not evidence of an old page — and its `why`
says `created ?`. Bookkeeping pages are excluded
(`isMetaPage`), and so is anything below `ACTIVITY_MIN_SCORE` — which is what lets
the section be EMPTY on a wiki where nothing has happened, instead of filling six
rows "created on" a day two years back. The weights live in
`DEFAULT_ACTIVITY_WEIGHTS` and a wiki overrides them in its `.wiki-reader.json`
`activity` block (above); each row carries the age of the signal that placed it
and its full derivation in the row's `title=`. A row whose own CREATION won shows
a bordered `NEW` tag before that age, both in `--tok-str`; a changed row carries
no mark. **Activity ranks FAMILIES**: `rankActivity` rolls an attachment child
the rail folds into its parent's row before the `rows` cut, scored as the better
of the two, with the child's kind, age and `why` (`via`, worded
`explainer "X" changed 3d ago…`). The child stays folded under the parent's chip,
closed by default, and a closed chip hiding a child that clears the floor and
whose newest signal is younger than the parent's newest carries an amber corner
dot (`newerChildren` → `childNewer`). A rolled-up row whose parent also cleared
the floor on its own carries `ownRanked`, so a pinned series member stays
self-ranked in Activity.

**Every rail row shows a COMPACT age**, not a calendar date — `now` / `Nh` / `Nd`
up to `RAIL_AGE_MAX_DAYS` (99), then the day (`formatRailAge`, the one spelling
Activity rows, Pinned and the listing all use; the backlinks sort
still counts links). The full date stays one hover away on the `.wiki-list-meta`
element's own `title=` — on the element, because a child's `title=` wins the
hover over the width it covers — and the ARTICLE header is untouched, still
showing `created X · updated Y` in full. Three surfaces name that day — the cell,
the meta `title=` and an Activity row's `why` sentence — and one rule keeps them
agreeing: past the relative window the cell and the `why` take the winning
signal's own label (`pageDateSignal`, ONE derivation per row) **only when it is a
bare `YYYY-MM-DD`**, else the local day of the stamp. A bare day is the one label
with no instant behind it (`Date.parse` reads it as UTC midnight, so re-deriving
it renders the 14th for an authored `created: 2026-01-15` west of UTC), while a
time-bearing label has one — and `store.ts` passes any STRING `created:` through,
so the label is whatever `Date.parse` accepted, at whatever width. That is a guard
on unvalidated input rather than a repair: measured 2026-09-13, every frontmatter
date on all three registered wikis is already a bare day. The hover
`title=` is the exception by design: it shows the label verbatim whatever its
shape, since it is where the full date belongs.

⚠️ **Activity CLAIMS its pages before Pinned does**, so a page that is
both new and pinned renders once, at the top, under Activity. Claim ORDER is the
only thing deciding that — see `buildRail`.

**The rail is Activity, then Pinned, then the listing — with no automatic
recently-opened list.** Activity answers "what happened here" from the wiki's own
dates and a ★ answers "keep this" deliberately; a folded `Recently opened`
section between them (removed 2026-09-13) said neither. A ★ is how a reader keeps
a page. The dead `muninn.wiki.recents.v1:*` keys are dropped by a boot-time
`purgeRecentsKeys()` (below).
Acceptance: `e2e/wiki-rail-activity.spec.ts`, whose fixture wiki is a real git
repo with backdated commits — the dates are git's, so a fixture written a
millisecond ago proves nothing. The inverse holds for every OTHER fixture wiki:
written all at once, every page is brand new and Activity claims six arbitrary
rows, which is why `e2e/settled-wiki.ts` exists.

Client-only, per browser, per wiki. The rule is one pure function —
`buildRail` in `views/components/wiki-recents.ts` returns the whole ordered list
of headers and rows and `renderList` only paints it — with the localStorage half
in `wiki-recents-store.ts`, the same pure/DOM split as the rail's drag handle
(`wiki-rail-width.ts` + `wiki-rail-resize.ts`).

The pin key is suffixed with the wiki's canonical name (`""` for the default
wiki), so a browser reading two wikis keeps two lists:
`muninn.wiki.pins.v1:<wiki>`. Its dead sibling `muninn.wiki.recents.v1:<wiki>` is
REMOVED once per rail boot by `purgeRecentsKeys()` (`wiki-recents-store.ts`) —
idempotent, so it needs no "have I run this?" flag, which would itself be a key
nothing ever removes; backwards over `localStorage.key(i)`, since `removeItem`
re-indexes the store and a forward walk skips the key that slides into the index
just removed; and matching `RECENTS_KEY_PREFIX` and nothing looser, because
`muninn.wiki.` would take the pins key and `muninn.wiki.last.v1` with it.
`RECENTS_KEY_PREFIX` survives in `wiki-recents.ts` for the purge (its one production reader) and the e2e fixture that seeds a dead key. The modules keep the `wiki-recents` name: a rename touches every import for no behaviour change. The purge is pinned by `e2e/wiki-rail-pins.spec.ts`, not by the activity spec.
The rail's third key is
`muninn.wiki.railWidth.v1` (PR #501), which is NOT per wiki — a width is a
property of the reader's screen, not of the wiki. Same rule for the fourth,
`muninn.wiki.panes.v1` (`wiki-panes.ts` rules + `wiki-pane-toggle.ts` DOM):
`collapsed` when the reader folded the Connections/Ask pane to its 40px icon
strip (`]`, or the collapse button in its tab row). Focus mode (`F` / ⤢,
both side panes gone, `Esc` back) is deliberately NOT stored — a reload with no rail and no pane
is a "where did everything go" moment — but it survives in-page wikilink
navigation, since that is the reading it was entered for. Both are cleared FOR THE SITTING by
`revealRightPane()` when a stream is about to show something IN the pane (Ask,
Explain, Fact check) — the stored preference is not touched — and `]` is inert
while the pane is not on screen (focus mode, the Atlas tab, the ≤1100px media
rule: the check is the pane's computed display), so a keypress with no visible
effect can never persist one. Acceptance:
`e2e/wiki-pane-toggles.spec.ts`, bounding boxes only.

Two more keys, owned by `views/components/wiki-home.ts` (pure rules) + `wiki-home-store.ts`
(the storage half; the shell and the site nav apply them): `muninn.wiki.last.v1` — the wiki last opened BY
URL, global — which the nav's "Wiki" link rewrites its href from and a bare
`/wiki` `location.replace`s to when the stored wiki is still in the picker (the
`WIKI_DIR` override, rendered as `""`, is never redirected away from); and
`muninn.wiki.startTab.v1:<wiki>` — the Hubs / Timeline / Atlas tab, also carried
as `?view=timeline|atlas` on the overview URL (Hubs = absent), so Back from an
article and a reload land on the tab the reader left. The breadcrumb's wiki crumb
is the link back to the overview; a tab click `replaceState`s, never pushes.

**`?project=` is the reader's one FACET in the URL** (#509). It is read into
`filters.project` at boot and on popstate, and on every LATER listing adopt only
re-validated against the payload's `projects` map — never re-read from the address
bar, because an article URL is pushed by `articleUrl` and a stashed refresh applied
at the top of the next click would otherwise wipe the filter (measured, the first
cut). Unknown/blank value ⇒ whole wiki and the param deleted; a known value is
carried by every pushed article URL, `currentStartUrl()` and the crumb `href`
(rewritten in place by `refreshCrumbHref`, not by re-rendering the breadcrumb, which
closes the chat/share dialogs). ⚠️ The reader has THREE URL writers —
`writeProjectParam`, the tab click's `replaceState(currentStartUrl())` and
`goToStart` — and only the first keeps `location.hash`; a property fixed on one is
not a property of the reader. Back/Forward that moves the project repaints with
`autoOpen=false`, so a deliberately collapsed Filters stack stays collapsed.

⚠️ **relPath identity has ONE boundary: entries are normalized on the way into
storage** (`parseRelPathList` on read, `togglePin` on write), so
every comparison downstream is exact by construction. Leaving it to each
comparison was the bug five times over — and fixing only the two READ halves
(`buildRail` and the DOM painter) left it alive with a worse label: the star read
"Unpin this page", the click appended a SECOND entry for one page, and that page
then rendered twice under a `#wikiCount` that said otherwise. The count cannot
see it — it counts distinct pages, so it read 12/12 with 13 rows on screen; only
the row count can. `buildRail` also dedupes by PAGE rather than by stored string,
so its "every page appears exactly once" invariant does not depend on an upstream
that a key written by an older build can violate.

relPaths are stored, never names: a wiki with same-stem pages resolves a name to
whichever page registered first, and they are resolved back through
`findPageByRelPath`.

Six things are deliberate and easy to undo by accident:
- **Sections MOVE a row, they never copy it — every page is on screen exactly
  once.** Leaving the listing complete and letting a pinned page render twice
  was wrong in five measured ways at once: `.wiki-list-item[data-relpath=…]`
  stopped naming one element (a strict-mode violation for four existing e2e
  specs), the open page got two `.active` highlights, `#wikiCount` disagreed
  with the rows on screen, `e2e/wiki-refresh` went red counting rows, and the
  rail grew a row on every article view.
- **A facet NARROWS Pinned, only a query hides it** (`railSectionsVisible`,
  PR #504). The pins resolve from the filtered pages, so under `type=plan` the
  section is exactly the plans the reader pinned. The first cut hid it on any
  facet — the reader lost their pins the moment they picked a type, for a
  contradiction (a row from outside the filter) that could never render.
- **Meta pages (`index`/`log`/`CLAUDE`, any folder, by stem) sink to the bottom
  of BOTH recency sorts** (`isMetaPage` in `wiki-filter.ts`), and `buildRail`
  renders the sunk run under a `Bookkeeping` header (`metaTail`, set by
  `renderList` for the two recency modes only). "Recently added" sank them from
  the start; "Recently updated" — the default sort — did not, so on mimir and
  jarvis alike two of the top three rows were bookkeeping (measured
  2026-09-02). The header
  is not decoration: without it the date column of a descending list jumps
  back to today at the tail and reads as a broken sort. It is a recency-LIST
  affordance only: under a query the rows are exactly as today, and a rail that
  is meta pages ALONE has no tail to explain and renders plain — lifted rows
  count as "above", so a meta-only remainder under Pinned keeps the header
  (fix round 2 shipped it under "Other pages"; the split's reachable cells are a
  table in the test). The sink is by
  stem, so a hand-edited CLAUDE.md goes with them — accepted, the header says
  where.
- **`#wikiCount` counts DISTINCT rendered rows**, not query matches. Under a key
  jump that can exceed what the query itself matched, because the jump reads the
  facets without the query.
- ⚠️ **A bare four-digit run in 1900–2099 is a YEAR, never an issue number.**
  mimir files pages as `archive/<yyyy-mm-dd>-<topic>.mdx`, so a date is how a
  reader finds one there — and as a bare key `2026` resolved to **121 of 485
  pages**, pushing the query's single real match below eight unrelated ones.
  Requiring a `<prefix>-<number>` token instead was tried for one round and
  reverted: it narrowed recall (`Sak 7588 løst` stopped being a reference), no
  test pinned it, and it does not close the case anyway — `retro-2026` and
  `q1-2026` are ordinary tag shapes that satisfy it exactly. A PREFIXED
  `MELOSYS-2026` still
  resolves — naming the project is the only way anyone could tell the two apart.
  Every candidate the query yields is tried in order and the first that RESOLVES
  wins, which is what makes a permissive parse free.
- ⚠️ **The ★ is `tabindex="-1"`, and hidden-until-hover only inside
  `@media (hover: hover)`.** As an ordinary tab stop it put one per page ahead of
  the rail resizer (485 on mimir, 953 on jarvis) in a list whose rows a keyboard
  cannot open anyway. `pointer-events: none` on an invisible button was INERT for
  the case it was written for — Chromium applies `:hover` on touchstart, so the
  star became clickable before the click dispatched and a tap in that slot still
  pinned instead of opening the page (measured with a real tap: pinned 1, article
  0). Nothing invisible may be hit-testable, and on a device that cannot hover
  the only way to satisfy that is to SHOW the star, so the reveal is scoped to
  `@media (hover: hover) and (not (any-pointer: coarse))` — `hover: hover` alone
  left the HYBRID cell open, since a touchscreen laptop with a mouse reports it
  and a finger tap in an invisible star's slot pins again. Of that media state
  space's four cells, two are pinned by tests, the hybrid one is **not
  constructible in Chromium's emulation** (touch emulation forces `hover: none`
  regardless of `Emulation.setEmulatedMedia`, and `setTouchEmulationEnabled`
  forces `hover:false` and `any-pointer:coarse` together) and is correct by
  construction only, and the fourth is benign. Two caveats: that unbuildability
  is a CHROMIUM fact and `playwright.config.ts` runs only Chromium, so a WebKit
  or Firefox project could pin it; and `not (…)` is MQ4 boolean syntax, so a
  browser that cannot parse it (Safari < 16.4, older Firefox) drops the whole
  block and shows the star on every row — which is the benign direction. It also shares
  one flex slot with the date (`.wiki-list-end`) so it costs the row its own
  width and not the row's 8px gap as well — as a sibling of the title the pair
  measured 21px off `.wiki-list-title` on every row. That slot is also the one
  that WRAPS when a row's floors no longer fit it (see the row-layout rules under
  Attachments); it is last in source order for exactly that reason.

⚠️ **The ★ toggle does NOT re-render the list.** It repaints that one button
(`paintPinState`) and the sections rebuild at the reader's next render. This is a
class fix, arrived at after three rounds on one state space — (render cause ×
scroll position × whether the list reorders) — each of which produced a different
defect: a numeric scroll restore moved the row at the cursor ~96px, so a second
click pinned a DIFFERENT page; the anchored restore that replaced it threw the
reader down the list on a sort change and hid the new `Pinned` header when
pinning at the top; and two more cells of it shipped unpinned. Painting one
button deletes the space instead of choosing a fourth point in it, and the
painter reads the WHOLE pin list back rather than the clicked row — `togglePin`
displaces the oldest pin at `PINS_MAX`, so a toggle at the cap flips two pages
and "repaint what was clicked" left the other one lit and doing the opposite of
its own label. `renderList` is back to the plain `scrollTop` restore it always
had.

⚠️ **Residual**: "nothing moves" is true of the CLICK, not of every later render.
The render that first paints the new section can be the background listing
refresh rather than one the reader caused, and the section then appears on a
repaint nothing on screen explains — measured at ~50px on top of the ~46px that
refresh already shifts content by, which is pre-existing and unrelated to pins.

Acceptance: `views/components/wiki-recents.test.ts` (the state space, enumerated),
`views/components/wiki-recents-store.test.ts` (the purge, against a fake storage —
what it removes AND what it must not) and `e2e/wiki-rail-pins.spec.ts` (two temp
wikis in ONE process, so a globally-keyed store cannot pass).

## Attachments — the rail's groups (`pairAttachments`, `store.ts`)

A wiki page is not always one file. A plan carries its prototypes, an `.mdx`
carries the diagram it embeds, a superseded plan sits beside its successor — and
the rail listed every one of them as a peer row, or (for a same-stem `.html`)
did not list it at all. The store now PAIRS them and the rail FOLDS them.

**Four rules, first match wins** — rules 1, 2 and 4 scoped to ONE FOLDER, rule 3
to the embedding page's folder AND ITS DESCENDANTS — recorded on the child as
`pairedBy` so the rail can say why on hover:

| rule | shape | `pairedBy` |
|---|---|---|
| 1 | `x.html` beside `x.md`/`x.mdx` | `stem` |
| 2 | `x-prototype.html` / `x-prototype-N.html` beside a page at `x` | `suffix` |
| 3 | the markdown page carries `<Embed src="./child.html">` or `<Embed src="./sub/dir/child.html">`, or a `<Diagram src="./child.architecture.json">` whose html sibling (`child.html`) is the child — the RESOLVED target in the page's folder or below it; above or beside it (`../x.html`) pairs nothing. An html embedded by two or more pages, in any folders, pairs with none; a page that folds under its successor (a rule-4 child) adopts none of its embeds | `link` |
| 4 | the child's frontmatter names `superseded_by: [[successor]]` | `superseded` |

A META-stemmed `.html` beside its own meta markdown page (`index.html` +
`index.md`) is dropped one layer ABOVE the pairing pass and never reaches it, so
rule 3 cannot pair it however many pages embed it — unchanged from before
attachments existed, and `/api/wiki/html` still serves the dropped file by path,
so the embed on the page renders. That by-path fallback serves only what the
index could have listed: a dot segment or `node_modules` in the requested path,
or in the real path after symlinks (`hasExcludedSegment`), answers the
not-found 404.

The child keeps its own row identity — its own `relPath`, page route, pin,
Activity glyph and backlinks. `parent`/`pairedBy` ride `/api/wiki/pages` (they
are ordinary `WikiPageMeta` fields, one short string each). The store's matching
`children` array does NOT: `toListing` strips it, because `buildRail` rebuilds
every group from the `parent` links of the pages the FACETS left on screen, so a
server-side child list is payload no consumer may believe.

⚠️ **Rule 1 changes the same-stem DROP, and only in one direction.** A same-stem
`.html` in the SAME folder is no longer dropped: it stays in `pages` as a child,
and `index.shadowed` no longer lists it. Measured on the live wikis, that is
`shadowed` 6 → 1 on one and 7 → 0 on the other. Everything else about the
precedence rule is unchanged — a same-stem `.html` in ANOTHER folder is still a
collision and still dropped with its `shadowed` entry (the 1 that remains), and
`.md` still shadows a same-folder `.mdx`, which is an authoring mistake rather
than an attachment.

**The un-drop reads the POST-drop set, and that is load-bearing.** The exception
applies only when the same-folder markdown twin itself SURVIVES: with
`a/x.mdx` + `a/x.html` + `b/x.md`, the `.mdx` is dropped by the cross-folder
winner, so the `.html` is dropped with it and keeps its `shadowed` entry
(`shadowedBy: b/x.md`). Judged pre-drop it survived as a top-level orphan —
absent from `shadowed`, counted as a stem collision, and growing a folder prefix
onto `b/x.md`.

**The markdown page keeps the name, through ONE mechanism: a rule-1 child
registers no stem key at all.** Registration order is unchanged (relPath, first
wins) — after the drop, no two SURVIVING pages of different extensions can share
a stem by any other route, so an extension-rank sort over that pass could decide
nothing the skip has not, while it DID re-order the title/alias pass and flip
resolutions between two pages that merely share an authored title. The title pass
therefore stays in relPath order, with rule-1 children registering **last**: an
attachment's `<title>` is a key that did not exist before the un-drop, so it
never takes one from a page already reachable by it, and still names the diagram
where nothing else claims it. Measured over both live wikis, old vs new: **0
changed key resolutions and 0 changed `displayTitle`s**; the only difference is
the new titles the un-dropped pages add. Three more places read the pairing:
`stemCounts` and the display-title stamping loop both skip a rule-1 child (or its
parent grows a folder prefix), and `stemIsUnique` (`wiki-routes.ts`) skips it too
(or `resolvePageRef`'s stale-relPath fallback 404s explain, share and fact-check
on every page that has an attachment).

**Rule 3 reads embeds, not links.** `extractEmbedTargets` reads the BODY
(`stripFrontmatter`) with fenced and inline code masked (a plan page QUOTING an
`<Embed>`, in prose or in a frontmatter block scalar, adopts nothing), matches
only the two line-owning spellings `tryParseComponent` accepts (`<Embed … />` and
`<Embed …></Embed>` — a bare `>` never closes, a tag or a `>` on the next line is
not a tag, and trailing prose makes it not a block), runs each tag's attributes
through the parser's own `ATTR_RE` and then `parseEmbedAttrs` and
`resolveEmbedRelPath` — the same accept and resolve rules the reader renders
with, so a `src` the renderer refuses pairs nothing — and feeds the pairing pass
ONLY: `index.outgoing`, the backlinks, the Atlas graph and the lint checks are
untouched, because an embedded diagram is part of the page while a cited one is a
peer. An html embedded by two or more pages belongs to neither.

A `<Diagram src>` embeds its html sibling the same way: the store reads the
diagram refs from the parsed blocks (`pageFileRefKinds`, so a tag in a fence, in
inline code or in the frontmatter names nothing) and joins each one's sibling
through `diagramSiblingRelPath` (`query-block.ts`), the function the loader reads
the sibling with — `x.architecture.json` → `x.html`, a ref the loader's lexical
gate refuses (a leading `/`, a non-diagram extension) pairs nothing. It counts
toward the two-embedder rule beside the `<Embed>` targets, and feeds the pairing
pass only.

**Rule 3 reaches DOWN, never up.** A page's explainers often live in a folder
named after it (`reviews/<date>-melosys-api-3520/arkitektur.html`, embedded from
`reviews/<date>-melosys-api-3520.mdx`), so the target may sit in any descendant
of the page's folder — judged on the RESOLVED path, so `./a/../x.html` is the
page's own folder. Such a child can live in another folder than its parent, and
everything that reads folders handles it as a facet-hidden parent: under a
folder facet that leaves the parent out it is an ordinary row, families never
count a non-rule-4 child, and months skip every child (both walked in
`wiki-recents.test.ts`). It also inherits its parent's cull, like any attachment.

**Rule 4 outranks rule 3.** A page that folds under its successor adopts none of
its embeds: they stay ordinary rows. Otherwise the embed made the old page a
parent and the one-level rule dropped its superseded pair — which main already
did for a SAME-folder embed, so that case changed too. Rules 1 and 2 keep the
old order: a page with a same-stem or `-prototype` attachment loses its rule-4
pair, as documented below.

**Rule 4 is same-folder, and the folder is RESOLVED, not discarded.**
`superseded_by: [[archive/old-plan]]` names a page in `archive/`; re-scoping that
bare stem to the child's own folder pairs it under whatever same-stem page lives
there. A target naming another folder — or nothing — pairs nothing.

**A META page (`index`/`log`/`CLAUDE`) is never a parent, under any rule.** They
are per-folder plumbing, and one lookup enforces it for all four rules at once.
Under rule 1 that means a same-stem `index.html` keeps its pre-attachment DROP
(there is no page for it to fold under); under rule 2 a `log-prototype.html` is an
ordinary top-level row.

**The pass is one level deep, both directions closed.** An html child can never
collect children (every rule needs a markdown parent), and a rule-4 pair is
DROPPED when it would nest — when the child carries attachments of its own, or
when the successor is itself superseded. The rail renders one level; a
grandchild would be hidden inside a fold nothing opens. The rule-4 candidates are
collected before any of them is applied, so the outcome does not depend on the
walk order.

### In the rail

`buildRail` emits a child under its parent (open) or not at all (closed), and the
one-row invariant is unchanged — sections MOVE a row, never copy it:

- **Activity ranks FAMILIES.** `rankActivity` rolls a ranked child up into its
  parent's row (see Activity above), so a child reaches Activity only under its
  parent's chip, and a parent Activity takes carries its group with it — a group
  is never split across two sections. (`buildRail` still lifts a raw child row a
  caller hands it, as itself with its parent's title in the hover, out of the
  chip count.) A pinned child is lifted — the ★ is the reader's own choice. **Both lifts are computed BEFORE the
  first row is emitted**: the chip stands for the rows the group is hiding, so it
  has to be counted against every child's FINAL placement, and a child ranked
  BELOW its own parent was still unclaimed when the parent's chip was counted. A
  lifted row keeps the hover sentence and loses the INDENT — drawn under whatever
  happens to be above it, an indent claims a parentage the rail invented.
- **A child whose parent is itself a child renders as an ordinary row.** One
  level deep is the store's invariant, not a promise about the payload the rail
  is handed, and a two-level chain (or a cycle) put both pages inside groups
  neither of which was emitted — two rows silently gone.
- **A closed group emits no child rows**, so `rail.shown` — and with it
  `#wikiCount` — goes DOWN, and the chip says by how much (`3 attached`,
  `1 superseded`, joined with ` · ` when mixed). **The chip has TWO forms and
  renders both**, one hidden by CSS: the full label above, and a COMPACT
  `3 · 1` that the chip falls back to when its room cannot hold the words (a
  page row's chip slot on the meta line; a header row's box). The words are moved, not dropped — `title=` and `aria-label`
  carry the full label in either form. See the row-layout rules below.
- **A query flattens everything.** Groups are for browsing; a hit inside a closed
  group is a result the reader asked for and cannot see.
- **The open page's group is forced open**, whatever the store holds — and its
  chip says so rather than toggling: `isOpen` is `forced || stored`, so a click
  could only write a stored key nothing on screen reflects. The row (and the
  `Bookkeeping` header) carries `forcedOpen`, and the painter renders a disabled
  control, which is also what stops the click reaching the store at all. An
  open CHILD forces its parent only while it renders under that parent: a
  child an open work-thread card or a pin lifted is on screen in that section,
  so the parent's chip stays the reader's toggle (decided after the lifts).
- **A child whose PARENT the facets filtered away is an ordinary row** — folding
  it under a page that is not on screen would delete it from the rail.

### The row's layout rules (`wiki-page.ts`, constants in `wiki-rail-width.ts`)

**A PAGE row is two lines (since 2026-10-12).** Line one is type icon · title ·
★+age; the meta line under the title (`.wiki-list-sub`, indented by the icon
column) carries the status pill, ⚑, ✋ N, NEW and the group chip, in that order
(the article header's: badges, then the lane pills). A row with none of them has
no meta line and stays one line. The chip sits last in its own slot
(`.wiki-fold-chip-wrap`) that takes the room the other marks leave; the slot is
its container, so it swaps words for counts at `RAIL_CHIP_LABEL_*` (the label
widths below, alone) with a `RAIL_CHIP_COMPACT_*` floor, and a line too full for
the compact form wraps the slot rather than clipping a count. Pinned by
`wiki-rail-width.spec.ts`, including a crowded row (in-flight pill, ⚑, ✋ 12 and
`99 attached · 99 superseded`) held to one meta line from 260 to 400px. The
one-line budget below now applies only to family and month header rows, which
keep the roll-up chip beside the label (a series header carries no chip); there
its `RAIL_MID_MIN_CHIP*` floors and the one-kind breakpoints bind only in a
window narrow enough for the 45% viewport bound to take the rail under 260px. The
page-row figures in it are history.

A rail row is six things — type icon · title · group chip · status pill · ⚑ ·
★+date — and only the title is elastic. At the 260px rail (`RAIL_WIDTH_MIN`, i.e.
any window under 1100px) the title gets what the 226px content box leaves after
the row's other parts and one 8px gap per part after the first. Measured on
mimir 2026-09-18 (the reviewer re-derived every term): dot 7; status pill
44–76.3 (`superseded` is the widest); ⚑ 6.3; ★+date 25.7 as an age or 74 as a
full date; an Activity row adds a 10px glyph and its gap; a chip row adds the
compact chip (29.4–74.5) and its gap. **Re-measured 2026-10-02 for the type
icon**: the lead column is 14px on every row (the dot was 7), the `+`/`~` glyph
is gone, and a NEW row's end slot is 71px (★ 10.6 + `NEW` tag 32.9 + age 21.5 +
the slot's gaps and the tag's margin); so plain rows
lose 7px of title, changed Activity rows gain 11, NEW rows lose 34. The one
measured casualty: a chip + full-date row at 260 (icon 14 + mid floor 126 +
date 73.7 + two gaps = 229.7 > 226) now wraps there. So a chipless pill + ⚑ + age row keeps
72–99px of title (the floor exactly on the `superseded` + age row: 226 − 32 −
7 − 76.3 − 6.3 − 32.5 = 71.9), an Activity row 80, and a full-date row ~50 —
under the floor, which is the shape that wraps at 260 (17 of 18 wrapped
chipless rows; the 18th is the widest pill beside an age). #557's comment said
"143.4px plus 40px of gaps, 42.6px left" and #559's first two drafts each
replaced it with another single sum; the terms above are what re-derives.
Two rounds of distributing that proportionally (the chip shrinkable, then the
title on a 40% basis) each produced a 10px title and a count clipped to `10 · 1`.
A share of too little is still too little, so each element has a rule instead:

- the **title** has an absolute floor, `RAIL_TITLE_MIN` (72px ≈ 9 characters),
  and flexes from a 0 basis — from its CONTENT width it out-weighs the chip in
  the shrink distribution, which is how 6 of mimir's 8 real group rows rendered
  `1 atta…` beside a comfortable title;
- the **chip** never clips its digits: below a measured breakpoint it swaps its
  words for its counts (a container query on the row's REMAINING space), and one
  breakpoint per label-WIDTH class — a short one-kind label (the default:
  `N attached`, `N shipped`, `N pages` at up to two digits), a long one-kind
  label (`is-long`: the word `superseded` at any count, or any one-kind word at
  three digits) and a two-kind label (`is-wide`) — since `99 attached`,
  `99 superseded` and `99 attached · 99 superseded` are 85.5, 100.3 and 170.6px
  of chip and a single threshold sized for the long form strips the words off
  every short chip, while one sized for `1 attached` (what #557 shipped) paints
  `10 supersede…` at the 260px rail. The painter also sets a DIGIT class from the
  compact label (`counts-narrow` for one count of up to three digits,
  `counts-wide` for a four-digit, three-digit-pair or three-plus-count one),
  which picks the `.wiki-list-mid` floor — 46, 62 or
  76px of compact chip beside the title's 72 — so a `3 attached` row with a pill
  and a ⚑ keeps one line at the 300px rail and a `120 · 100` chip wraps its row
  instead of overflowing onto the pill (`foldChipLabelClass`,
  `foldChipCountsClass` in `wiki-recents.ts`; budgets in `wiki-rail-width.ts`);
- the **pill and the ⚑** keep their intrinsic width — they are already the
  shortest form of themselves;
- and when the floors still do not fit, the **row wraps** to a second line
  (`flex-wrap`, with the ★+date slot last in source order and `margin-left:auto`
  so it stays flush right on the line it lands on). Nothing is hidden and
  `#wikiList` never scrolls sideways — the two failure modes the proportional
  rounds were choosing between.

`.wiki-list-mid` is the wrapper that makes this expressible: title + chip in one
box whose width IS "what is left on this row", which a query on the ROW could not
ask (every row is the rail's width; only some carry a pill and a ⚑).

**Fold state is per wiki**, in `muninn.wiki.folds.v1:<wiki>` beside the pins key,
same storage discipline (try/catch everywhere, normalized at the boundary, capped
on read and write). The key space is ONE flat namespace — a parent's normalized
relPath, or a `section:` sentinel — so PR 2's family keys join it with no change
to the store, the toggle or the parse. **Default is CLOSED**, which is why the
stored list is the OPEN keys: a reader who has never touched the rail carries no
key at all. **Bookkeeping starts collapsed** under the same store
(`section:meta`); its header stays and carries its count.

Acceptance: `store.test.ts` (the four rules, the nesting guards, the drop that
stays), `wiki-recents.test.ts` (the sections, with a child in every one of them
at once), `wiki-routes.test.ts` (the listing, `?name=`, `resolvePageRef`) and
`e2e/wiki-rail-attachments.spec.ts` (the chip, the fold, the count, the reload,
the flatten, and the contrast in both themes).

### Culled pages (`signal: none`, `WikiPageMeta.culled`)

A page is RETIRED by frontmatter `signal: none` plus `signal-reason:`, optionally
`superseded_by: [[any/folder/page]]`; an `.html` page by
`<meta name="wiki-signal" content="none">` (and `wiki-signal-reason`), read
through `sniffWikiSignalMeta` from the first 4 KB only, so the tag goes next to
`<title>`, before any `<style>`. That read is stricter than the keywords sniff:
a tag inside an HTML comment or a `<script>`/`<style>` body does not count
(one left-to-right scan, so a `<!--` inside a script string opens no comment;
an unterminated comment or body runs to the end of the prefix), and the
attribute must be `name=` itself, not `data-name=`. Only `none` is read,
quoted or not, with a trailing `# comment` (`readCull`). In code the bit is
`culled`, because `retire` already names the gardener backlog tail.

- **Effective value.** An attachment (rules 1–3) inherits its parent's cull and
  reason; a rule-4 child keeps its own. A culled page adopts NO rule-4 child, so
  the pages it supersedes list at top level. Every consumer reads `culled`.
- **Dropped from:** Activity (`rankActivity`, and the worked gate's candidate
  count), Similar, Related, tracker plan coverage (`isPlanPage` answers false),
  the gardener's See-also wiring targets (`selectWirablePages`), and the lint's
  finding subjects and edit targets (orphan, stale-updated, missing-sources,
  check 8). Check 8 never edits a culled page, but the series census INCLUDES
  culled pages (plan M2): a culled member can be the series head and name the
  fold. The rail fold, the reader header, the `⋯` menu and `continue at:`
  read `seriesHead`/`newestSeriesPlan`; check 8.3(b) reads `seriesHead`, and
  8.3(a)/(c) read `headOf` (no label rung) — both count culled members. The
  editor's one-label check (`otherLabelledMember`) scans raw pages, not the
  census, re-reading every indexed markdown page's frontmatter INSIDE the write
  section (batches of 32; ~12 ms on mimir's 513 pages, ~30 ms on jarvis's 1,480),
  so a label another writer added since the index was built counts — including on
  a page that joined the series after it. So 8.3(a) normalises LIVE
  members to a culled head's spelling, 8.3(b) removes a live member's label when
  a culled head carries the newer one, 8.3(c) joins under the head's spelling,
  and a finding whose head is culled is filed against the newest edited page.
  Also in the gardener: `sourceRelatedPages` drops a culled page before its
  one-backlink cap, and a component whose
  culled members leave one live page is no 8.2 cluster.
- **Kept in:** the rail listing (the reader hides it — see Reader UI), the link graph,
  the series census (a culled member can head a series and name the fold,
  and a culled bridge
  still joins a component, so 8.2 never re-coins a series), Connections'
  Linked from / Links to and its mini-graph, the issue graph and the board —
  marked with the wiki's `cullLabels.marker` (`cullLabels()`, `wiki-cull-view.ts`,
  default "Retired"). A series that Activity moved shows no
  culled member as a row, in `+N more` or in its roll-up; the Series block does.
- **Wire.** `culled` rides every `toListing` caller; `cullReason` and
  `supersededBy` (resolved in ANY folder, `resolveSupersededBy`) ride the
  single-page `meta` only, through `includeCull`. A bare-name `superseded_by:`
  resolves in the page's own folder first — the markdown page of its stem
  whatever extension it spells (`b.html` → `b.md`, the page rule 4 folds it
  under), then a spelled extension as written — then wiki-wide; a path form resolves across folders.
- **Reader UI.** The rail draws from a POOL (`railPool`): live pages only,
  unless the reader checks `Show retired (N)` (view-options pane) or types a search (search still
  reaches a retired page). Every facet count, family roll-up, attachment chip,
  the start view (stats, Hubs, Timeline — the Timeline with the query — and the
  Atlas, filtered client-side by `atlasPoolView`, semantic overlay and cluster
  rail included; the Atlas reads the pool when its tab opens) and `#wikiCount`
  (`shown / pool`) is over the pool; the series census is NOT —
  `groupSeries(filtered, allPages)`, so a hidden member reads as `N of M shown`
  and a retired head still names the fold. The latest dot and `continue at:` are the
  exception to the census rule: they skip a retired plan
  (`seriesContinuePlan`), since the rail hides the page they would name;
  `newestSeriesPlan`/`seriesHead` and lint stay census-inclusive. N counts the
  retired pages the current facets select, query aside; `#wikiCount`'s hover is
  the toggle text with that N, and the toggle hides while N is 0 unless it is
  checked. A folder whose pages are all retired stays in the folder picker (at
  0), and an empty rail or Hubs tab offers a reveal control worded as the
  toggle (`retiredRevealHtml`). The Atlas never sends a retired page as a synthesis
  source: its Draft synthesis sends only live members (`synthesisMembers`),
  and `POST /api/wiki/atlas/draft-synthesis` refuses a retired member and
  confirms candidacy on the overlay without retired pages (`overlayWithout`). The weekly
  consolidation-gardener still clusters the FULL overlay, so it can label a
  cluster from a retired page's tags and draft retired sources (known limit).
  The
  toggle is the `toggle:retired` mode key in the per-wiki folds store. A retired
  page opens by direct link and carries a banner (`<banner>: <reason>` plus
  `<successor> <link>` when `supersededBy` resolved); an explainer's head is
  drawn from the listing first, so its banner is re-rendered when the page
  payload lands. Labels are `.wiki-reader.json` `cullLabels`
  (`toggle` with a `{n}` placeholder, `banner`, `marker`, `successor`), parsed
  per field by `parseCullLabels` (a bad field warns and drops only itself),
  shipped resolved on `/api/wiki/pages` and on the board shell, and adopted by
  the client through `setCullLabels`.
- **Dates.** The three keys are metadata-only (`git-dates.ts`), so a cull does
  not move a page's update date.
- **Worked date over `aliases:`.** The claude-usage ledger is keyed by path, so
  the store folds each path-shaped alias and keeps the newest — unless a live
  page sits at that path now. Path-shaped means for THIS wiki
  (`aliasWorkedPaths` over `classifyAliasRef`, `alias-ref.ts`): a `/` alias
  whose first segment is a directory under the wiki root, or a name spelling
  `.md`/`.mdx`/`.html` (a root-level move, `old-plan.md`); so
  `claude.ai/design` or `/ultrareview` folds nothing; `archive/old` tries `.md`
  and `.mdx`, a spelled extension is used as written, and a bare name folds
  nothing. Only a `[[…]]` wikilink alias drops a `|label` or `#anchor`; a plain
  alias keeps `#` and `|` as text.

Acceptance: `culled.test.ts`, plus cases in `lint.test.ts`,
`lint-series.test.ts`, `related.test.ts`, `similar.test.ts`,
`trackers/rows.test.ts`, `graph.test.ts`, `git-dates.test.ts`,
`worked-ledger.test.ts`, `wiki-routes.test.ts`, `gardener/wire.test.ts`,
`wiki-recents.test.ts`, `wiki-activity-rank.test.ts` and the marker sites
(`wiki-cull-view.test.ts`, `wiki-graph-view.test.ts`,
`wiki-board-view.test.ts`); the reader UI in `wiki-cull-view.test.ts`, the
`cullLabels` cases in `store.test.ts`, and `e2e/wiki-retired.spec.ts`.

### Families and months (`wiki-groups.ts`)

The rail's SECOND grouping layer, behind one checkbox in the rail head's view-options pane —
`group families`, **off by default** and remembered per wiki. It is client-only:
a pure function over the listing's `relPath`s, the pairing the store already
made, and the wiki's own project names. On:

- **stem families** fold to one row with a status ROLL-UP (`9 shipped ·
  1 superseded`), and
- **the archive folds by month** instead, whenever the folder facet is `archive`
  and the sort is a date sort.

**The family rule, in full.** A family is the SHORTEST dash-separated stem prefix
of **two or more segments** that **three or more and at most twelve** pages in
the **same folder** share (folder = the whole directory part of `relPath`, not
the facet's first segment), excluding a prefix equal to a **project name**, with
**no nesting in either direction**: once `alpha-beta` qualifies,
`alpha-beta-north` is not a second family, and no family forms under a prefix
that is itself a family CANDIDATE (two or more segments, not a project name) and
exceeded the cap. So a 3-member `alpha-wiki-ask` does not fold under a 16-member
`alpha-wiki`, while a 10-member `alpha-tools-live` still forms under the over-cap
PROJECT name `alpha-tools`, which is never a candidate at all.

Six things about WHICH ROWS COUNT, each of them load-bearing:

- **The cap and the over-cap ban are judged on the prefix's TOTAL member count**
  — parents plus rule-4 children — so a slate does not start folding because part
  of it was superseded; **only the three-member formation threshold is judged on
  PARENT rows**, or a page plus its predecessor would read as a slate.
- **Families are FORMED over parent rows only**: `.md`/`.mdx` pages that are
  nobody's child. An `.html` page never counts at all, and meta pages are out —
  they sink to `Bookkeeping`.
- **A rule-4 child belongs to the family its SUCCESSOR belongs to**, never the one
  its own name points at. It then counts toward that family's cap and roll-up and
  renders inside its body, under that successor, one indent further in. A retired
  page whose successor sits in another folder — or in another family — is a piece
  of THAT work: counting it here would put one page in two slates while it renders
  in neither's body, and it would let a name push a prefix over the cap it is no
  member of. (A child of any OTHER pairing rule counts nowhere: it is an
  attachment of its parent.)
- **A bare DATE is never a family candidate** — `2026-07` and `2026-07-15` alike.
  A month is what the month grouping owns, and measured on the live wiki the
  family rule minting one did three wrong things at once: the same label formed
  TWICE (two subfolders of one month, indistinguishable on screen), a 13-page
  month went over the cap and BANNED a genuine 3-page slate nested under it, and
  the row said "these pages were written in July", which is what a date sort
  already says on every row. Being a non-candidate is also what stops it banning
  anything, exactly as a project name does not.
- **The `<YYYY-MM-DD>-<n>-fix-rounds-<prs>` filename shape is never a member and
  never a family.** Those pages audit a PR rather than carrying a piece of the
  work. (That exemption stays: it is about the SHAPE, not the date.)
- **Prefixes AND folders are matched lower-cased**, like every other relPath
  comparison in the rail, so `alpha-Foo-*` and `alpha-foo-*` are one family and
  the label is the lower-case spelling; `Notes/` and `notes/` are one folder.

**Labels are disambiguated across the whole render.** A prefix is unique only
within its folder, and the whole-wiki view draws every folder at once — two
`beta-flow-*` rows with identical label, `title=` and `aria-label` are two
controls nobody can tell apart. So when a prefix is used by more than one family
in the SAME render, each label carries its folder (`notes/beta-flow-*`); a unique
prefix is unchanged. A wiki-root family in such a pair reads `/beta-flow-*`, the
spelling the folder facet already uses for the root. The KEYS never move.

A month is the looser grouping of the two, deliberately: the exclusions above are
the FAMILY rule's. A month takes any dated rail row that is not a child and not a
meta page — an `.html` explainer and a fix-round report included — because "this
page is filed under August" is true of them whatever their shape.

**Months** key on `YYYY-MM` from the filename's date prefix, falling back to the
date the rail is sorting on when the name carries none. The filename first
because that is the date the page is ABOUT, while its `updated` stamp moves on
every typo fix and a grouping that reshuffles on an edit is not one a reader can
navigate by. The month (`01`–`12`) and the day (`01`–`31`) are VALIDATED, because
an impossible one is not a date and files the page under a bucket nothing else
can join; and the prefix ends at a dash OR at the end of the stem, so
`archive/2026-09-02.mdx` buckets by its filename too. A page with neither signal
joins no month and stays an ordinary row.
**Months come back newest-first and the rows are re-ordered to match**
(`orderPagesForGroups`): the rail's ordinary rule puts a group where its first
remaining member sorts, which on a real archive ordered the months
08 · 05 · 07 · 09 · 06 — an old page edited last week pulls its whole month to
the top. Families keep the ordinary rule: a slate interleaves with single pages
by age, which is the reader's own sort speaking.

**The keys, all three in the one folds store** (`muninn.wiki.folds.v1:<wiki>`,
the flat namespace the attachment section describes): `family:<folder>/<prefix>`,
`month:<YYYY-MM>`, and `toggle:families` for the toggle itself — a sentinel
beside `section:meta`. The plan wrote `family:<prefix>`; the FOLDER is in the key
because two folders hold a family of the same prefix on a real wiki, and a bare
key would make one reader's click open both.

A family key in the wiki ROOT has no folder segment: `familyFoldKey("", p)` is
`family:<prefix>`. Nothing else in the namespace can collide with it — a page key
is a relPath and every sentinel carries its own prefix — so the root is left
unnamed rather than given a spelling of its own.

**Two defaults, and each key spelling means ONE thing.** Every family and every
month starts CLOSED except one: the **newest month among the groups that actually
render**, chosen after the Activity/Pinned lift (`defaultOpenGroupKey`). So a
stored `month:<YYYY-MM>` always means OPEN and a stored
`closed:month:<YYYY-MM>` always means CLOSED, and the `closed:` spelling is only
ever WRITTEN for the group that defaults open — that row's `data-fold-key` IS the
`closed:` form, so the one generic toggle handler flips the right key with no
branch of its own. A key of the spelling that does not match a group's current
default is ignored, never reinterpreted; where a group has collected both (it
moved in and out of the default role), the one the reader wrote LAST wins, which
is the head of the list since `toggleFold` prepends.

Two things this replaced, both measured: the default-open month was chosen BEFORE
the lift, so on a real archive under "Recently added" — where every page of the
newest month is also the freshest thing on the wiki — Activity lifted all of it
and NO month was open; and the one key spelling meant CLOSED for the default
group and OPEN for everything else, so the day a new month landed (or a facet
filtered the newest away) a reader's deliberate close silently became an open.

**The `toggle:` sentinel is exempt from `FOLDS_MAX`** and hoisted to the front of
the stored list. It is a MODE, not one of the fold exceptions the cap bounds:
capped with them it was evicted after ~200 fold opens and the feature turned
itself off, indistinguishable from never having been enabled. Hoisting is what
makes the exemption hold on the way back IN, since the READ caps at the same
number.

**In the rail** (`buildRail`), the one-row invariant is unchanged and a group row
is **not a page**: it has no `relPath`, opens nothing and is not counted by
`#wikiCount`, so a closed family lowers that count by exactly its members.
A member the Activity ranking or the reader's pin lifted leaves the group for
that render and leaves the roll-up with it; a member that is itself a PARENT
keeps its own attachment group inside the family body, one indent further in
(`.wiki-list-item.member.child`); and a query flattens groups exactly as it
flattens attachments.

**The open page's group is forced open** — through its attachment parent when the
reader is on a CHILD — and renders the same disabled control an attachment chip
does, but **only while that page is still one of the members this render DRAWS**.
Lifted into Activity or Pinned it is already on screen one section up, so the
family is not hiding it and renders on the reader's own stored state with a live
chip instead.

The roll-up is a CENSUS of the slate, not a count of hidden rows: it is
`plan_status` counts in the facet's order (unknown words, the neutral `unmarked`
included, after the known statuses in their own alphabetical order), superseded
children included wherever the rail happens to draw them — a child rendered under
its own successor inside the body still counts. **Only the LIFT takes one out**:
Activity or a pin took the member, the child, or the child's successor — so the
census reads the lift and never "what has been painted so far", which is a fact
about the sort rather than about the slate. That is the rule the code states; the
sort-dependent roll-up it was found beside — one unchanged slate measuring
`3 shipped` with a successor above the family and `3 shipped · 1 superseded`
below it — was a child counted in the wrong family, and **SUCCESSOR membership is
what closed it**: a retired page whose successor is not a member never reaches
this census at all. The attachment chip is the one that counts rows. A month's
chip counts pages instead — every page in it says the same thing about itself.

The group row reuses the parent row's furniture — the same caret, the same chip
with both label forms and the same `.wiki-list-mid` container the width rules
measure. It takes ONE number of its own, `RAIL_GROUP_CHIP_SWITCH`: status words
are shorter than "attached", so a two-count roll-up priced at the ATTACHMENT
chip's worst case went `display:none` at a mid of 253.6px — exactly the 300px
shipped rail, which left `9 shipped · 1 superseded` hover-only on every rail
anybody has. A one-kind roll-up (61–80px) keeps `RAIL_CHIP_SWITCH_SHORT`, and a
one-status `N superseded` slate `RAIL_CHIP_SWITCH_LONG`; they fire only in a
window narrow enough to take the rail under 260px (a 133.6px header box at a
400px window), and a round that removed them as dead clipped `12 superseded`
there. The header sweep in `wiki-rail-width.spec.ts` catches deleting both;
deleting either alone is unpinned (the two overlap for `N superseded`). The page-row
constants were re-budgeted by the layout follow-up (above), not by this change.

**The rail head is a one-line toolbar: sort · Filters · count · view options.**
`group families` and `Show retired (N)` live in the view-options pane
(`#wikiOptionsBtn` → `#wikiOptions`, a non-modal `role="dialog"`). Because an
open dialog makes `modalOpen()` true page-wide, the pane never outlives the
reader's attention: the button, a pointer or focus outside it, Escape from
anywhere, and a reader shortcut key pressed outside it (which then runs) all
close it; a key on a pane checkbox is the checkbox's. While a
toggle is on, a dot sits on the button and `#wikiActiveOptions` shows one
removable chip per option, named for the state (`group families`, the wiki's
retired `marker`), so a closed pane never hides why the rail looks different. A
stored `Show retired` on a wiki with no retired page shows neither. The Filters button
flips the `#wikiFilters` `<details>`, whose own summary is hidden: its `open`
state, auto-open and background-adopt rules are unchanged. At or under
`RAIL_TOOLBAR_COMPACT` (the head's content box, rail − 26px; the word shows from a 337px rail)
the button keeps the funnel and badge and the word is visually hidden, still its
accessible name. Pinned by `wiki-rail-families.spec.ts` at 260/300/312/340.

Acceptance: `wiki-groups.test.ts` (the rule's state space, on synthetic names —
a private wiki's file names are a disclosure in a public repo),
`wiki-recents.test.ts` (the arrangement: the lift, the forced-open family, the
one-row invariant with both layers at once) and
`e2e/wiki-rail-families.spec.ts` (the toggle, the roll-up, the count, the
reload, the flatten, the month defaults and the contrast in both themes).

### Series (`series:` / `series_label:`, `groupSeries`)

The rail's THIRD grouping layer, and the only AUTHORED one. Families and months
fold what a filename says; the work a reader returns to is spread over stems and
folders — a plan, its successor plan and the blog explaining them are three
unrelated rows — and "the latest plan in this piece of work" has no row at all.

**Two frontmatter keys.** `series: <key>` on every member, one short authored
slug; `series_label: <text>` on the HEAD page only, so renaming a series is one
edit and never breaks the key its members share. Read in `store.ts`'s index pass
beside `superseded_by` and with the same tolerance (a scalar, or the first entry
of a flow list; trimmed; anything else ignored). **The store keeps the raw
string; the GROUPING folds it** — trimmed and compared without case
(`seriesFoldKey`), because the folds store lower-cases every key it compares:
`Wiki-Provenance` and `wiki-provenance` minted two groups whose `data-fold-key`
was one string, the second registration overwrote the first, one series' pages
vanished from the rail and the other's rendered twice. Reporting the two
spellings stays the wiki linter's job — it reads the INDEX, not the rail, so
nothing is hidden by folding them here. Both ride `toListing`'s
rest spread on all three callers and are deliberately NOT in the provenance
opt-in: the rail groups by them on the hot listing, exactly as it facets by
`project`.

**Membership is ONE function**, `seriesMembersOf(all, key)` in
`wiki-groups.ts`: a page carrying the key is a member when it is a parent row,
or a `superseded` child whose SUCCESSOR is a member. A child of any other
pairing rule is an attachment (a prototype, an exported twin) and counts
nowhere however its frontmatter reads. `groupSeries` and the reader header both
call it, which is the only reason `N pages` and `N of M shown` can be trusted to
be about the same set — the header re-deriving it with its own filter is what
let an attachment child rename the strip and a case variant drop out of the
count.

**The head, and the newest plan.** The HEAD is the member carrying
`series_label:`; absent, the newest PLAN; absent that too, the newest member.
The label is read off it — its `series_label:` where it wrote one, else its own
spelling of the key — so a series nobody has labelled renders under the bare key
the HEAD wrote. **Two members carrying `series_label:` is not an error here: the
newer one wins, silently**, because the head is picked newest-first; the lint
reports the duplicate. The **newest plan** is the member carrying a NON-TERMINAL
`plan_status` (`SERIES_TERMINAL_STATUSES` = `superseded`, `abandoned` — a
retired plan's `status_date` is usually NEWER than its successor's, since
retiring a page is the last edit it gets, so without this the latest dot and *continue
at* named a dead page), newest by `seriesDateMs`. A blog or an archive page is a
member of the work but never "the latest", because *continue at* has to name a
page a reader can continue IN. The test is `plan_status`, not the `plans/`
folder: a plan filed elsewhere counts, a blog in `plans/` does not.

**`seriesDateMs` compares DAYS, not instants.** `status_date` else the git touch
date else mtime, each floored to its LOCAL day (`localDay`, the spelling every
rendered date in the reader uses) — measured on mimir, comparing a calendar day
against a git instant let any page touched later the same day outrank the plan
that had just affirmed its status. A tie on the day is broken by the RUNG (an
authored `status_date` beats a git touch) and then by relPath, so the order is
the same on every render. **The day is the PROCESS's local day**: `localDay`
reads the timezone this code runs in, so a git touch near UTC midnight floors to
one day in Oslo and another in a UTC pod, and the two hosts can order the same
pair differently. The rendered date cell always names the day the order used.

**Six rail rules**, extending the family list above:

1. **Always on.** Series are computed whether or not `group families` is
   checked: that toggle guards the two NAME heuristics, and a key is not a
   guess. A query still flattens everything, series included.
2. **Precedence for where a page renders: Activity-ranked > Pinned > Series >
   months/families**, and a series itself is placed by Activity (below). A
   series member Activity ranked renders in its series' Activity row; one it did
   not rank, and is pinned, renders under `Pinned`. Activity sits
   ABOVE months and families, not below: it lifts a family member out before
   the groups form, which is what a family's roll-up dropping a lifted member
   means. A pinned member Activity did not rank stays in `Pinned` — the ★ is
   the reader's explicit choice — and the fold shows a dim, non-clickable **ghost row**
   (`pinned above`, rendered AFTER the member rows: it is a footnote about a
   page already on screen, and interleaving it by date would cost the member
   rows their own order) so the roll-up's count and the rows on screen cannot
   disagree. **Activity does NOT lift a series member out; a ranked member
   moves the WHOLE series into Activity**, at the slot of its best-ranked
   member (a member's attachment child ranks for that member). A closed series
   there shows its ranked members under its row, up to `SERIES_PEEK_MAX` (3) in
   rank order, then a `+N more` row that opens the same fold. The difference
   from a family is deliberate: lifting a series' newest page alone renders the
   fold without the row it is about, and keeping the series in its own block
   below Activity hid the newest work under week-old rows (measured on
   melosys-kode-wiki: a 15h member sat below an 8d Activity top, and two
   diagrams embedded in a series member were lifted out alone). The `Series`
   block keeps only the series Activity did not rank. A pinned member that
   Activity ranked ITSELF renders in the series' Activity row, not under
   `Pinned` — Activity claims before Pinned, as it does for any page. A pinned
   member ranked only through its attachment child stays under `Pinned`, and
   the series still takes the child's slot. A member row in an Activity series
   carries the best signal that ranked it — its own, or its child's when the
   child ranked first — in its date cell. A series claims its members BEFORE
   `groupFamilies`/`groupMonths` are computed — `renderList` subtracts them
   (`withoutSeriesMembers`) — so two knock-on effects are accepted and pinned by
   unit tests: a family that drops below `FAMILY_MIN` **dissolves** into plain
   rows, and a prefix that was over `FAMILY_MAX` **may form**.
3. **Formed over the FILTERED set**, like families — but the LABEL, the member
   `total` and the newest plan come from the WHOLE listing, because each is a
   fact about the series rather than about the facet. Under a facet the row says
   `N of M shown` on its OWN LINE under the label: beside it, inside the label's
   `overflow: hidden; nowrap` box, it painted 15px of its 65 at the 300px
   default rail — clipped to nothing while a `toHaveText` assertion still
   passed. The series row's own roll-up is also a line under the name (#581),
   so the census is the line after it, and neither costs `.wiki-list-mid` any
   width.

   The members inside the fold are always NEWEST-FIRST by `seriesDateMs`,
   whatever the reader's sort — unlike a family or a month, which open in the
   sort's own order. The fold is a timeline of one piece of work and "where do I
   go now" is its first row.
4. **The open page's series is forced open**, with a disabled fold button that
   says so on hover (#557's F2 decision) — unless the open page is itself lifted into `Pinned`,
   or a closed series in Activity already shows it (or the member it is
   attached to, whose own chip then opens) as a peek row, where it is
   already on screen and forcing the fold would hide the reader's
   stored state behind a dead control. Fold state is stored like a family's, and
   a series NEVER defaults open, so it never uses the `closed:` spelling.
5. **`shown` / `#wikiCount` count a member once**, in the series (in Activity
   or its own block) — or under `Pinned` when it was lifted there. A ghost row is not a row and is not
   counted. The `N of M shown` census counts every rule-4 child of the filtered
   set, wherever it renders (inside the body, under a lifted successor, or as
   its own row when the reader pinned the child): the census says which of the
   series' members this render ACCOUNTS FOR, not which are painted — a closed
   fold paints none of them and still says `4 of 4`. Dropping the lifted-parent
   case read `1 of 2 shown` with nothing hidden and lost the roll-up's
   `1 superseded`. A FAMILY's census is deliberately the other way round: there
   the lift really does take the page out of the slate for that render.
6. **`latest` is not a row element.** The newest plan's row carries
   `.latest`, drawn as a filled `--accent` dot ON the series rail (the member's
   free `::before`) or, outside a series body, at the row's left edge
   (`::after`) — absolute, so no width budget moves — with the words on hover.
   It replaced a `▸` inside the title, which read as an expand caret beside the
   fold chip's `▸`.
7. **The series is one block** (#581). A 2px accent rail runs from the series
   row through every `.wiki-series-cont` row after it — members and their
   attachment children, ghosts, `+N more` — and caps on the last one
   (`:not(:has(+ .wiki-series-cont))`, since the rows are flat siblings). It is
   an absolute `::after`, not a border, so it costs no row width; under
   forced colours every segment, hovered or not, paints `CanvasText`. A series row carries NO chip: the
   name wraps to two lines and the roll-up is a line under it, one nowrap unit
   per count, so it wraps between counts and never clips one. The chip's fixed
   `RAIL_GROUP_CHIP_SWITCH` breakpoint ignores label length, and a five-status
   roll-up kept its full form at any rail over ~282px while the name fell to
   its 72px floor. Families and months keep the chip.

**No minimum and no cap.** A one-member series is a series with one page in it
so far, and a twenty-member one is twenty pages of one piece of work — neither
is the accidental folder-shaped fold `FAMILY_MIN`/`FAMILY_MAX` exist to refuse.

**The roll-up counts the folder where a member declares no `plan_status`** —
`blogs/` as `blog`, `archive/` as `archive`, everything else as `unmarked` — so
the roll-up line reads `1 in-flight · 1 shipped · 1 blog` rather than reporting a blog
and an archive report as the same nothing. Series-only: a family lives in one
folder, where the word would be the same on every member.

**The reader header.** A member's article head carries a card (`wiki-head-card.ts`,
mimir plan muninn-wiki-page-header-more D11–D12): the effort card when a work map
puts the page in an effort, else the series card — one line, `Series · <label> ·
N pages · continue at: <the newest plan that is not this page>`, and a bar of the
members' states, oldest → newest, the open page outlined. Built from the listing
the rail already holds and through `seriesMembersOf`, so it can never report a
different set from the fold: the bar is the fold's own order REVERSED
(`seriesStripOrder`). The timeline's per-step days went with it (D12). *continue at* never names the open page (a reader
usually arrives there from the latest row), is omitted when there is no other plan,
and clips its label at `SERIES_CONTINUE_MAX` (64 code points) with the whole
title on `title=` — a mimir plan title runs past 100 characters and took the
strip's whole second line. Beside it sits **`edit series`**, the affordance PR A
omitted rather than rendering inert — the editor below is what it opens.

**The editor** (`POST /api/wiki/series`, `wiki-series-routes.ts`; the popover's
pure half in `views/components/wiki-series-menu.ts`). One `⋯` opener on a rail
row and on a `Related work` row, one `edit series` in the reader header, and one
popover node shared by the three — so "only one open at a time" is a property of
the DOM rather than a rule to enforce. It offers four verbs: JOIN a series (or
type a new key), RENAME the label, MOVE the head, and REMOVE the page.

  - **The route is the FIFTH call site of `writeWikiPage`**, and the third of
    the three that write metadata in NO-LOG mode (the two `/plans` flips are the
    others; the fact-check append and the integrate apply both log and commit):
    no `log.md` line, no reindex. It DOES refresh the wiki index
    inside the write, because the rail reads that index behind a 5-minute TTL,
    and it reads the index with `refresh: true` BEFORE deciding too — the key's
    spelling and the one-label check are decisions made off that index, and the
    cached one is up to five minutes old. A multi-page save (Save as series)
    marks its writes `batch: "defer"` and the last `batch: "last"`: those read
    the cached index (the client re-read a fresh listing just before) and only
    the last refreshes it, so a sequence costs one index build, not two per
    page; any other `batch` value is a 400. A `last` refreshes on EVERY ending
    once its wiki resolves — a noop, a 409, a 404 — not only on a write. A
    sequence that never sends its `last` (it stopped at a failed `defer`; the
    client then refetches the listing with `?refresh=1`) or a client that dies
    mid-sequence leaves its deferred writes out of the index for at most the
    cache TTL (5 min): a `defer` read rebuilds an expired cache like any other,
    so no caller can hold refreshes off past it. No server-side debounce. The frontmatter half is
    `setFrontmatterScalar` (`src/plans/frontmatter.ts`), so there is still
    exactly one line-upsert implementation; the label is written with its
    `after: "series"` anchor so the pair stays together through a head move.
  - **Who commits it.** mimir: the repo-sync loop, where a `wiki`-mode
    `SYNC_REPOS` entry lists it. A BOT wiki: the daily `wiki-committer` sweeper,
    up to ~24 h later, under a `[sweep]` subject that bypasses that bot's own
    `wikiAutoCommit` policy. A standalone `WIKI_EXTRA` wiki outside every
    `wiki`-mode entry (`plain` and `status-only` never commit): **the route
    itself** — `[series] edit: <relPath>`, that one page only, no push — but
    only when the wiki root is its repo's toplevel and the repo has no remote,
    so mimir on a machine without `SYNC_REPOS` and a code repo's `docs/wiki` are
    left alone. Any other case, or a commit that does not land, logs one `warn`
    (`src/wiki/series-committer.ts`). Before, it only warned, and the
    melosys-kode-wiki edit of 2026-10-02 sat uncommitted until another session
    found it.
  - **ONE page per call**, `{wiki?, relPath, baseHash, series: string|null,
    seriesLabel?: string|null}`. The status ladder, in full: **415** a
    `content-type` that is not `application/json` and **403** a cross-site POST
    (both `decideStampRequest`, before the body is read) · **403** read-only,
    instance or root · **400** a bad body, a non-markdown page, or one of the
    reserved basenames `index`/`log`/`CLAUDE` (`canEditSeriesPage`, the same
    predicate that decides which rows render an opener — without it the writer's
    own confinement answered **500**) · **404** an unknown wiki, an unknown page,
    or a target that vanished between the index read and the write · **503** a
    wiki directory that is not there · **422** a fence this must not edit, a
    list-valued key (block or flow), or a label carrying both quote characters,
    which the reader's unquote rule cannot carry · **409** a stale `baseHash`, a
    held write lock, or a label on a series another member already names
    (`twoHeaded`) · **200** `{relPath, hash, written, series, seriesLabel}`,
    parsed back out of the bytes the transform ended with — the FILE, never the
    TTL-cached index, which reported the pre-write pair on a noop and on an
    omitted field.
  - **The CAS base is `GET /api/wiki/page`'s new `hash`** (sha256 of the raw
    file, beside `meta` rather than inside the listing shape), and it is captured
    when the POPOVER OPENS — one per page the menu's verbs can write, held for as
    long as it is on screen. Read per write instead, the compare-and-swap covers
    the network round trip and not the seconds a human spends deciding: measured,
    an edit made while the menu stood open was silently overwritten. The page the
    reader has OPEN is read fresh too, Save as series' rule. The comparison
    runs at the CLICK, and only for a verb that writes the open page: when its
    fresh base is not the hash the page loaded with (`openPageChanged`, against
    the `{relPath, loadedHash}` snapshot the menu takes with its bases), the
    sequence is refused before any write with
    `<page> changed since you opened it — reload it; nothing written`.
    Both callers write only through `writeSeriesUnlessOpenChanged`
    (`wiki-series-write.ts`), which makes that refusal and then runs the loop;
    the loop (`runSeriesWrites`) is not exported, so neither can skip it. Every write
    answers the hash it left behind, so the editor's own writes keep the loaded
    hash current. Both callers read their bases and that snapshot through
    `readSeriesBasesAfterWrites`, which first waits for every write sequence in
    flight (`trackSeriesWrite`, from the click until the answers moved the
    loaded hash): the reader's own write moves the open page's bytes before its
    answer moves the hash, so a menu opened in between used to refuse with
    "changed since you opened it" over the reader's own change. A 409 stops the
    menu writing, names the page and refetches the listing, and its copy names
    the step (`seriesConflictCopy`): on any other page, close and reopen, which
    reads that page's base fresh; on the OPEN page, reload it, because a
    reopened menu keeps the hash the page loaded with, so the next verb that
    writes the open page is refused at the click (a verb that writes only
    other pages is not).
  - **Every wait is bounded** by `SERIES_REQUEST_TIMEOUT_MS` (30 s,
    `wiki-series-write.ts`): the base GET (`seriesBaseReader`; no answer ⇒ no
    base ⇒ "Could not read <page>", nothing written), the POST (`seriesPoster`;
    no answer ⇒ the sequence stops there with "No answer for <page> after 30 s
    — it may have been written; reload the page to see"), Save as series'
    listing re-read, the listing refresh after a write (`withinSeriesBound`;
    past it the reader is told to reload, and the late answer still lands),
    and `readSeriesBasesAfterWrites`' wait for the reader's
    own writes (past it the read is `stalled`, reads nothing, and every verb is
    refused with `SERIES_STALLED_COPY`). Bun does not cut a hung request at its
    `idleTimeout`, and one hung POST used to leave every later ⋯ on "Saving…"
    and Save as series on "Reading N pages…" until a reload. A sequence that
    settles after a read gave up leaves the in-flight set like any other. The
    state table is `wiki-series-write.test.ts`. Known gap: opening page P
    while a write to P is in flight can adopt a stale loaded hash.
  - **A head move is TWO calls**, each CAS'd, and the ORDER is the contract: the
    old head's label is cleared FIRST. A failure between them leaves a series
    with no labelled member, which the fold and the reader header render under
    its bare key — visible, and one rename from repaired — where the other order
    leaves two labelled members, which the rail resolves silently and only lint
    8.3(b) reports. Measured against a copy of mimir's `plans/`: the label-less
    state produces no `series-inconsistent` finding at all, so "visible" is the
    whole of its safety net.
  - **A new key is normalized to an existing member's spelling**
    (`normalizeSeriesKey`), since the fold is case-insensitive: joining `alpha`
    from a menu listing `Alpha` must write `Alpha` or the fold is unchanged
    while 8.3(a) gains a variant nobody chose. The same rule HEALS a variant on
    any write that touches a member's own `series:` line.
  - **A label belongs to a SERIES, not to a page.** Clearing the key clears the
    label with it — a `series_label:` on a page in no series names nothing and is
    read by nothing (the rail takes the label off a MEMBER, and the lint's census
    skips a page with no key) — and so does MOVING the page, when the request names no
    label of its own. The menu's join and new-key verbs send `{relPath, series}`
    and nothing else, so without that rule a page that was the HEAD of the series
    it is leaving carried that name into the one it joins: two labelled members
    there, the series it left silently un-named, and a 200 calling it success.
    The 200 reports the drop (`clearedLabel: {series, label}`, absent otherwise)
    and the popover stays OPEN to say which series has no label now, since the
    rail and the header fall back to its bare key and no lint check reports it. An explicit
    `seriesLabel: null` is the caller's own decision and reports nothing.
  - **The one-label check runs inside the TRANSFORM**, against the label that
    will be on disk when it returns rather than the one the request carried —
    they differ on exactly the write above. It fires only where THIS write puts
    the label on that series (the label line changes, or the fold does): a write
    touching neither cannot have created the fork, and refusing it would fail a
    noop over a wiki somebody else hand-edited two-headed.
  - **`order` is not a key and is not editable.** A series' order is DERIVED
    (`seriesDateSignal`), so there is nothing to write; re-ordering a series
    means changing a page's `status_date`, which is the `/plans` board's job.
  - **Read-only renders NOTHING**, on both mechanisms — not a dimmed control
    (#557's F2 rule), with the two selectors in `WIKI_READONLY_BLOCKED_SELECTOR`
    as the backstop and the route refusing 403 regardless. Neither does a row no
    series can claim: an `.html` attachment or a reserved basename renders no
    opener, by the same `canEditSeriesPage` the route 400s on.
  - **The `⋯` is revealed by its OWN row's hover and costs the row no width.**
    Both are measured failures of the first cut: one reveal rule keyed on
    `.wiki-list-item:hover` left a `Related work` row's opener permanently
    `pointer-events: none` (the click NAVIGATED), a later unconditional
    `opacity: 1` painted the rail's on every row, and the always-in-flow button
    took `.wiki-list-end` to 90 px and wrapped a plan row's title under
    `RAIL_TITLE_MIN` at the 300 px rail on CI's fonts. On a fine pointer it is
    absolutely positioned over the date it replaces on hover (the no-row-element rule — the
    row's six items are budgeted one by one in `wiki-rail-width.ts`); on a coarse
    one it is visible and in flow, since a hover-revealed control is one a finger
    cannot reach.
  - **The header-less POST is the stamp route's known class**, inherited with
    `decideStampRequest`: a request with neither `origin` nor `sec-fetch-site` is
    allowed, so under `MUNINN_AUTH=off` anything that can reach the port can
    write this line. Stated, not fixed here — the answer is the auth switch.

Acceptance: `wiki-groups.test.ts` (formation, membership, the case fold, the
head and newest-plan rules incl. the terminal statuses, the day granularity and
its tie-break, the filtered/whole split, the two family knock-on effects, the
roll-up word, the `continue at:` clip), `store.test.ts` (the parse),
`wiki-recents.test.ts` (the block's position, the ghost row and its place after
the member rows, the census, the lifts, the forced-open rule and its pinned
exception) and `e2e/wiki-rail-series.spec.ts` (the chain end to end: the fold,
one row for two spellings of the key, the dissolution against an untouched
control family, the latest dot on the rail, the ghost, `N of M shown` — asserted
VISIBLE at 300 and 260px, since `toHaveText` passes on a clipped element — the
reader header agreeing with the fold, and the contrast of the label, the chip,
the census, the timeline date and the latest dot in both themes). The EDITOR's own acceptance is
`wiki-series-routes.test.ts` (every status code, the case-fold normalization,
the html and reserved-basename refusals, the one-label 409, the noop's honest
echo, the two write-time races via the `readFile` seam, the held lock, and both
read-only refusals through the test setters), `wiki-series-menu.test.ts` (the
menu model, the cap and its "N more" note, `canEditSeriesPage`, the head-move
plan, the escaping), `series-committer.test.ts` (which wikis have a committer)
and `e2e/wiki-series-editor.spec.ts` (acceptance 11: joining from a rail row
writes one line and moves the row inside the fold with `#wikiCount` unchanged,
the label rename touches only the head's bytes, the head move touches two files,
the removal drops the header in place, both read-only shapes — instance and
per-root — render no opener and 403 the POST, plus the fix-round half: an
out-of-band edit while the menu is open is refused rather than overwritten (both
writes of a head move), a `Related work` opener opens instead of navigating, the
rail's is invisible until its own row is hovered and takes the row no width, no
opener on a page no series can claim, a scroll inside the popover does not
dismiss it, focus returns to the opener, and the popover's contrast in both
themes).

### Worked-on recency (`worked-ledger.ts`, `workedMs`)

The rail's THIRD date axis, and the only one that comes from outside this
machine: **the day an agent session last WROTE the page**, read out of
claude-usage's `session_files` ledger. It exists because the other two collapse
under a mechanical edit — twelve pages joined into one `series:` all read `3h`
old on mtime, and a git touch date is flattened by ordinary small commits the
sweep threshold cannot tune away (measured 2026-09-21: four of twelve pages
sharing 09-15, three sharing 09-21, all from authored 1–3-file commits).

**One request, server-side.** `GET <CLAUDE_USAGE_URL>/api/files?root=<abs>&summary=1`
answers one row per page with a qualifying write — `{p, w, b?, s}`, `p`
wiki-relative and `w` epoch ms — with any session that wrote `bulk` (10) or more
pages under that root discounted WHOLE, upstream, where the corpus is in hand.
The worked date is **`max(w, b)`**: `b` is the page's newest bash touch (`sed -i`,
`cat >`, and since claude-usage #215 a python-heredoc `open(…, "w")` target),
under the same fan-out discount. Upstream sends `b` only on pages that also have
a qualifying write, so bash-only pages stay uncovered. A malformed `b` is
skipped, never rejecting the row. Measured on the mini 2026-09-23: 89 of mimir's
354 pages have `b` newer than `w`, 34 by more than 3 days. The BROWSER never
reaches claude-usage (tailnet viewers, mixed content under `tailscale serve`),
which is why the field is computed here and shipped on the listing.

**A page with no worked date is the ordinary case, not an error.** Absent means
one of four things and none of them is a failure: the ledger holds no write for
the page, every write it holds was discounted as a bulk pass, the memo has not
warmed yet, or this instance is pointed at no claude-usage. The plan measured
post-discount coverage at mimir 64%, melosys-kode-wiki 37%, jarvis 6% and capra
0% on the MINI's ledger; this PR did not reproduce those figures (the laptop's
ledger reaches back only to 2026-08-31, where mimir matched 12 of 12 returned
rows), so treat them as the plan's measurement rather than as properties of
every host. What follows from the shape rather than from the numbers: every
consumer falls back PER PAGE rather than treating absence as "old", and
`workedMs ?? pageTimeMs` is the whole key — on all four surfaces, since the fix
round below collapsed them onto one chain.

**The module's own contract is its docblocks**, not this page: `worked-ledger.ts`
owns the raw-row rejection, the root-spelling retry, the two TTLs in phase and
the six named degrades, and `store.ts` owns the post-pass and the match-rate
guard. What belongs here is the CROSS-MODULE map:

| Where | What it owns |
|---|---|
| `worked-ledger.ts` | the one fetch, the per-root memo, the root spelling, the degrades |
| `store.ts` | the index post-pass, `workedMs` on `WikiPageMeta`, `workedCoverage` |
| `wiki-filter.ts` | `workedSignal` — the ONE ledger rung — and, over session work facts, `workedSortSignal` / `workedShownSignal`; plus the sort mode and the row chip |
| `wiki-groups.ts` | `workedDateSignal`/`byWorkedDateDesc` (that key day-floored, falling back to `seriesDateSignal`), the fold, the Series section order |
| `wiki-browser.ts` / `views/wiki-page.ts` | the row's hover, the reader strip, the hidden `<option>` |

Four rules from those modules are worth restating because a caller can get them
wrong from outside:

- **A failure never blanks a good memo**, and neither does a SUCCESSFUL empty
  answer: a 200 carrying zero rows for a root the memo holds pages for is kept
  and warned about once, because nothing else about it would be visible — the
  axis simply goes blank and the sort option hides. It is HELD, not held
  forever: the empty answer still advances `fetchedAt` (or the TTL gate never
  holds and the root is re-asked on every index build — the back-off, defeated
  through the empty path), and once empties have persisted for
  `WORKED_EMPTY_RELEASE_MS` (1 h) since the last non-empty answer it is believed
  and the memo is cleared, under a warn of its own. A wiki that legitimately
  went N → 0 — every session under it later discounted, the root renamed
  upstream — would otherwise show dates for writes nobody claims for the life of
  the process.
- **The root is `path.resolve`d before the ask** (upstream refuses a non-canonical
  root with a 400, which the zero-row realpath retry cannot recover), and the
  spelling that ANSWERED is asked first on every later refresh.
- **A degraded upstream is backed off** on the caller's own TTL, so a service
  that is down or un-upgraded is re-tested once per TTL rather than on every
  index rebuild. Nothing on the HTTP surface waives it, `?refresh=1` included:
  the server cannot tell an operator's typed refresh from the browser's own
  focus refetch (every tab focus, 30 s throttle, per tab) or the series editor's
  post-write refetch, so a hatch keyed on it re-asked a dead service from a hot
  path — measured through three fix rounds before the hatch was removed. The
  release is time alone (one index TTL); a process restart is the deliberate
  "ask again now", since boot kicks with no age gate.
- **The boot kick is gated on the serving profile**: under `MUNINN_PROFILE=nais`
  the `wiki` route group is dropped (only the `wiki-read` slice over a
  read-only mirror is registered), so there is no worked-on axis to warm and
  nothing is fetched. The kick inside `buildWikiIndex` shares the gate
  (`wikiToolsRegistered`), so a listing read on the pod never sends a root to
  claude-usage either.

**Path matching, and the guard that can actually fire.** Rows key on the
NORMALIZED wiki-relative path (`normalizeWorkedPath`, `rel-path.ts` — the
index's own `normalizeRelPath` plus a leading-slash strip and an NFC fold, so
one normalizer decides both sides; macOS hands back an NFD name, the ledger an
NFC one, and `work-focus.ts`'s `workPathKey` is the same function), deliberately looser than the git walk's raw-relPath keying: that walk and
the index read one filesystem through one tool, while this map comes from a
second process reading a case-insensitive filesystem through whatever spelling an
agent typed. The guard is a RATE (50%) over the rows RETURNED — an absolute count
carries no signal, since a healthy refresh leaves rows for pages since renamed or
deleted, while a root whose ledger spelling differs matches ~0%. It is gated on a
non-empty answer like its `GIT_DATE_MISS_WARN_RATE` sibling, and THROTTLED per
root: the condition is durable and the caller is not (five index builds produced
five identical warns). ⚠️ `returned` counts every `.md`/`.mdx` upstream knows
about under the root and cannot see the reader's `include` globs, so a wiki that
scopes its scan can sit under the floor legitimately.

**`worked` moves ORDER, never IDENTITY — the Decision this axis turns on.**
`seriesDateSignal` and its chain (`bySeriesDateDesc`, `newestSeriesPlan`,
`seriesHead`, `SERIES_DATE_RANK`) are UNTOUCHED, because they decide which page a
series IS about: `lint-series.ts` picks the head a `series_label:` fix writes on
with them, and `related.ts` orders the Related-work panel with them. A field that
is absent on a cold memo would make two lint runs over one corpus propose two
different heads, and one Accept would then write different bytes. A SEPARATE
comparator — `workedDateSignal`/`byWorkedDateDesc` — carries the display order
instead. `seriesHead`/`newestSeriesPlan` are safe under the reorder by
construction: both re-sort what they are handed with `bySeriesDateDesc`, whose
last tiebreak is the relPath and so is a TOTAL order. Pinned in BOTH directions
by `worked-order-invariant.test.ts` — identical lint findings, identical
`computeRelated` rows and an identical HEAD with `workedMs` present and absent,
AND a fold that really does reorder, so neither half can pass vacuously.

**The focused-work rung (D14, D15, D22).** Where the sessions memo answers
(`work` on the listing, see Work sessions below), the worked key is split in
two, both in `wiki-filter.ts`, and every surface reads the one its question
needs:

| State | Sort instant (`workedSortSignal`) | Shown instant (`workedShownSignal`) |
|---|---|---|
| F — a focus event in the window | the newest focus event | the newest focus event |
| T — only touches/pass markers, a pre-touch position (`work.preMs`) | that position | today's chain, marked `touched` |
| T0 — as T, no position | the page's creation (`pageAddedMs`) | today's chain, marked `touched` |
| N — no events, or no memo | today's chain (`workedSignal`) | today's chain |

The sort instant feeds the rail's Worked-on sort (`workedSortMs`), the fold and
Series order (`workedDateSignal`, day-floored; T and T0 take the worked rung at
their sort instant), `groupMonths` and the find palette's rank. The shown instant
feeds the row chip (`pageDateSignal(p, "worked")`), the article header
(`workedSourceOf`), the reader strip's day cell (`workedShownDay`), the palette's
`age:` filter and Related work's ages and Newest order — so Related ranks a
touched neighbour by its touch. Ties break differently per surface: the fold
and Series (`byWorkedDateDesc`) break a tied day on the rung, then (both worked)
the exact sort instant, then the shown instant, then relPath; the rail's
`sortPages` sinks meta pages, orders by the sort instant and breaks a tie on the
shown instant, then the display title (no rung). A touched page sorts where it
stood before the window (D15): falling back to today's chain put a link-touched page back on top,
and clamping to the window start lifted older pages. Its chip, strip cell and
header carry a dotted `touched` mark whose hover names the touch (never with a
`fallback` mark or a `no session` slot: a page with usable events is never the
fallback, ledger row or not — D5), and the
Worked-on listing's date column and the strip read out of order at that row — a
stated exception to D9. `changedSince` compares the update against the page's
newest write of ANY kind (shown instant, `workedMs`, every shipped event), so a
touch after the focused write never reads as "no session write recorded". The
worked gate does not enter the key (state C sorts per F/T/T0/N); it gates the
Activity score only.

**ONE WORKED key, four surfaces — the fix round's own rule.** The worked rung of
`workedDateSignal` is `wiki-filter.ts`'s `workedSignal`, day-floored, so the rail
row in worked mode, the Series SECTION's order, the fold's members (via
`describeSeries`) and the reader strip all read one key with one future guard.
They did not, and the three consequences were measured on live mimir: a
`workedMs` of 2027 fell back in the rail while sorting first and printing
`2027-06-01` in the fold and the strip; a series whose frontmatter and file dates
disagree was PLACED by one chain and PRINTED by the other; and an expanded fold
read `09-21, 09-17, 09-17, 09-20, 09-15`, because its members sorted on a date
their own chips did not show. Two worked members on the same day then compare
the worked instant (newest first) before `relPath`, so the day cells stay
monotonic while same-day work reads in the order it happened.

⚠️ **The chain is worked-then-`seriesDateSignal`, and the second rung is fix
round 2's correction.** Fix round 1 fell an uncovered member back to the rail's
UPDATE chain, which on a COLD instance — no ledger, the mini, the first build
after boot, and 537 of mimir's 549 pages even when warm — lands on
`gitTouchedMs`, a date ordinary 1–3-file commits flatten: measured on a mimir
clone, 23 of 30 series folds reordered against `origin/main` and 25 of 30
collapsed to a single tie-day, i.e. to alphabetical, with the reader strip then
reading reverse-alphabetical. The WORKED rung still comes through the one
guarded `workedSignal`, so the fold and the row chip agree about a covered page;
a stamp the guard rejects falls through to each surface's OWN lower rungs — the
chip's update chain, the fold's series chain — and may be dated differently by
the two, the same class as an uncovered member; below it the fold keeps
`seriesDateSignal`'s own rungs (`asserted` > `git` > `mtime`), so two uncovered
members sharing a day order authored-date-first rather than by relPath.

The cost, stated so nobody files it: in Worked-on mode an UNCOVERED member is
ordered by the series chain while its own row chip still shows the update date,
so a fold can read non-monotonic across covered and uncovered members. The
authored chronology wins over a flat git date. And **the
fold's order is worked-first in EVERY sort mode** whenever the memo is warm, so
one wiki open on a warm instance and on a cold one can sequence the same fold two
ways under "Recently updated"; the alternative is a fold whose order depends on a
sort the fold does not display. What may legitimately disagree, also by design:
the fold's FIRST ROW need not be its head, its latest dot or the lint's proposed head.
The `⋯` series menu's option list stays on the IDENTITY chain — it is a write
surface.

**The Series SECTION's own order is a deliberate divergence.** The rail's rule is
that a group sits where the reader's sort put its first member; measured on mimir
2026-09-22, that left its 30 series carrying only 14 distinct newest-member days,
15 of them sharing one — half the section ordered by nothing but a title. So
`orderSeriesGroups` orders the section by each group's newest member's key FOR
THE MODE ON SCREEN in the three recency modes (ties falling back to the label) —
in `worked` mode that key is the FOLD's own comparator, so no group is placed by
a date its fold does not print, while `updated`/`created` keep the mode's own row
key and the section then follows the row chips while the fold stays worked-first,
so the two can differ for any member, covered or not —
alphabetically by label in `title` mode, and keeps FIRST APPEARANCE in
`backlinks` — where that already means "the group holding the most-connected page
first", and link counts do not tie the way a corpus of same-day dates does. The
members INSIDE a fold are unaffected: they are newest-first whatever the sort.

**The client's five quiet sites**, three of which failed silently on a two-value
test: `WikiSortMode` gains `worked` and `sortPages`' mode switch is EXHAUSTIVE
(its bare `else` sorted any unknown mode by `pageTimeMs`, so a forgotten branch
looked like it worked; the `never` makes that a compile error, and the RUNTIME
default — a stored sort value from an older build — falls back to the update
order rather than to the walk's directory order); `pageDateSignal`/`groupMonths`
take the third `which` value, resolved by the shared `recencyKindFor` rather than
by a hand-written map at each call site; `wiki-groups.ts`' `dateSort` gate and
`wiki-browser.ts`' `metaTail` both read the shared `isRecencySort` — a TYPE
PREDICATE — rather than testing two values (the first turned the archive's month
folding off, the second sank the bookkeeping rows with no `Bookkeeping` header to
explain the tail); and `views/wiki-page.ts` owns the
`<option value="worked" hidden>`. **The option is HIDDEN, not disabled, on a wiki
whose `workedCoverage.matched` is 0** — on a corpus written entirely by bulk
passes the mode is "Recently updated" under a second name (the corpus that shape
was measured on is named once, on `WikiIndex.workedCoverage`). An ABSENT
`workedCoverage` (a cold memo, a degraded ledger, an older server) leaves the
option as it is: "nothing is known yet" is not a verdict.

**"Worked on" is the DEFAULT sort wherever the option is shown**, and a sort the
reader picks is stored per wiki (`muninn.wiki.sort.v1:<wiki>`) and wins over the
default. The rules are the pure `resolveSortMode`: a listing with no coverage
answer (a cold memo after a restart) keeps what the select holds, so the rail
switches to `worked` on the first listing that reports coverage unless the
reader already picked a sort in that tab; a stored `worked` on a wiki the ledger
matched nothing for falls back to `updated`.

**The chip MARKS where a worked-on date came from** (`workedSourceOf`, shared
with the header): cyan + semibold (`--worked-ink`) when a session wrote the page,
an amber dot after it (`--wiki-prov-warn`) when the update signal is more than
`CHANGED_SINCE_MIN_MS` (24h) newer — a hand edit, a heredoc script, a lint or
sync commit the ledger cannot see — and a dotted underline on a FALLBACK date
(no ledger row, so the chip shows the update date). The 24h bound is measured:
11 of mimir's 60 covered pages with a later update day sit within a day, the
late-evening-edit-committed-next-morning shape. Colour is never the only cue.
In Activity, a `changed` row on a wiki whose worked gate is open gets the
fallback mark when the ledger has no row for its page. The other sort modes
answer one question each and mark nothing. The date is `--ink-cyan`, because the
light value of `--status-cyan` measures under AA at 10.5px (3.68:1 on white).

**In worked mode the row's hover names the signal** (`2026-07-02 (worked)` /
`2024-03-01 (updated — no session write recorded)`, `(added — …)` when the
fallback is a sweep-only page's creation date, plus a `changed <day>, no session
write recorded` line on a changed-since row — all from the pure `workedChip`), because the axis is sparse by
construction and a bare day would claim a worked date an uncovered page never
got. A STALE ledger says so instead: when the page's update is newer than the
ledger's answer (`workedCoverage.asOfMs`) minus `WORKED_INGEST_SLACK_MS`
(`ledgerReadDayFor`, `wiki-filter.ts`), "no session write recorded" becomes
`ledger last read <day>` on the row's hover and an Activity fallback row's, and
the article header's `no session` slot becomes `ledger read <day>`, since that
answer could not have seen the edit — the memo is held through a claude-usage outage. The suffix goes on the `title=` ONLY: `formatRailAge` reads the label as a
BARE day and would fall back to the stamp's local day for a decorated one,
shifting a frontmatter date west of UTC.

**The article header gets a `worked` slot** when the last listing reported
coverage (`pageHeaderDates(p, now, { ledger: true })`): `created X · worked Y`,
plus `updated Z` in amber only when a change landed after that session, and on a
page no session wrote the old created/updated slots with the update date
dotted-underlined and a `no session` note. On a wiki the ledger covers nothing
on, the header is unchanged — "no session" would be true of every page there
and say nothing.

**`workedMs` rides `toListing` onto the single-page route's rows too** — the
meta, the outgoing/backlink listings and the `related` rows — unread, at ~15
bytes each, exactly as `gitTouchedMs` does. Stated rather than stripped: the
three `toListing` callers share one rest spread, and an opt-in for a field this
small is more machinery than the payload it saves.

Acceptance: `worked-ledger.test.ts` (the parse — including the raw row form and
the clip flag — the memo's empty-answer and retry-throw rules, the root
normalization and the remembered spelling, the back-off, the non-object throw,
and the rate guard at its boundary and its throttle),
`worked-order-invariant.test.ts` (the pair above),
`src/wiki/core/wiki-filter.test.ts` + `wiki-groups.test.ts` (the sort, the
chip signal, `groupMonths`' third value, the one-chain property, the comparator,
the strip order and the section order) and `e2e/wiki-worked-recency.spec.ts` (a
twelve-page fixture spreading 09-21 → 07-02 with a swept page on its fallback,
the chip, the Series section, a rendered reader strip, the hidden option, and all
three ledger degrades in ONE boot — asserted against the spawned server's own
stderr, since "nothing warned and the axis is just empty" is the failure the
`pages`-key strictness exists to prevent).

### Work sessions (`work-sessions.ts`, `work-focus.ts`, `work`)

The facts behind Work threads (plan `muninn-wiki-work-threads`): which pages each agent session of the last 8 days was ABOUT, and which sessions belong to one piece of work. PR 3 ships the data; PR 4 ranks on it (the work score below, the focused-work rung in Worked-on recency above).

| Where | What it owns |
|---|---|
| `work-sessions.ts` | the memo: claude-usage's sessions form (`/api/files?sessions=1&since=`) and the summary form at `until = since` (each page's newest write before the window), committed as ONE entry only when both parse and the summary answer echoes `until`; every registry name on this root and the other writable roots, resolved at refresh; once a refresh has failed since its answer, a memo `WORK_MEMO_HOLD_MS` (1 h) old reads as absent (`workSessionsFor`), and the next good answer brings it back; its identity roots stay readable for `related:` (`workSessionsIdentityFor`) |
| `work-focus.ts` | pure: fork dedupe, roll-up, bookkeeping out, named/elsewhere, passes, focus, threads — the rules and their order are its docblock |
| `work-evidence.ts` | pure: the grouping evidence over the shipped threads' focus pages (`IndexWork.evidence`), below |
| `frontmatter-lists.ts` | IO-free: `readOwns` (check 14's reader, moved here), `readRelated` and `resolveRelatedEntries` — imported by `store.ts` and `lint-state.ts`, so neither imports the other |
| `store.ts` | the `csv=`/`sql=`/`src=` ref scan in the read pass (only bodies holding one of the substrings parse), `preGitMs` from `git-dates.ts`' `touchTimes`, each page's attachment `parent`/`pairedBy`, and the post-pass that sets `WikiPageMeta.work` and `WikiIndex.work` |
| `wiki-routes.ts` | `toListing`'s `includeWork` opt-in: the hot listing and the single-page `meta` carry `work`; outgoing, backlink and related rows do not |

Six rules a caller can get wrong from outside:

- **A family is one page** (plan `muninn-wiki-pick-up`, D1/D10): a `stem`, `suffix` or `link` attachment's rows count toward its parent at full weight; the child's own `work` holds only its own rows, at the kind its family had in each session, so a client reading the child alone (Activity, Worked on, find) sees the family's classification. A `superseded` pair stays two pages. A session creates a family when it writes the first row of any member born in the window. A non-hub focus family under 2 weighted edits that the session did not create is a touch when the session has a strong non-hub focus family (≥ 2 weighted edits, or created by the session; a hub never counts, since the rule leaves hubs out first); when all non-hub families are weak, the most-edited stays focus (then earliest event, then relPath), so a weak link joins no thread. Thread rows, contributions and the page-level `focusMs` read the same classification.
- **The memo follows `worked-ledger.ts`**: background refresh kicked by the index build and at boot, never awaited, a failure backs off one TTL and warns once, no fetch without `CLAUDE_USAGE_URL` or on the nais profile (`wikiToolsRegistered`). A body is accepted only when it echoes `form: "sessions"` and every row parses: an older claude-usage answers the raw form, whose `sessions[]` holds ids. A failure keeps the memo, but once a refresh has failed since its answer and the memo is `WORK_MEMO_HOLD_MS` (1 h) old (`now − asOfMs`, so an old memo goes at the first failure and a fresh one outlives a transient failure for up to the hour), `workSessionsFor` answers null and the listing loses `work` (D11) until a refresh succeeds. A failure counts from its record alone (a success clears it), never by comparing its timestamp with `asOfMs`: that comparison let a wall clock stepped back between a success and the next failure hold the memo for the whole outage. A memo with no failure since its answer stands at any age: an idle memo is served by the build that kicks the refresh replacing it, plus up to the 5-minute index cache built from it, until that refresh lands or records the failure. The answer instant goes through `ledgerInstant` (`wiki-filter.ts`), which the worked chip's `ledgerReadDayFor` also reads its answer time with. The hold covers the work data only: the index build resolves `related:` absolute paths against the last good memo's identity roots whatever its age (`workSessionsIdentityFor`).
- **No memo ⇒ no `work` field anywhere** (D11): the listing is byte for byte the pre-PR one. Only a cold instance has no memo: `CLAUDE_USAGE_URL` unset, the nais profile, or no good read yet. A degraded instance with an earlier good read is not cold: a failed refresh keeps the previous memo (`runRefresh`'s `fail()`) until the memo reaches the age bound above, and only then does `workSessionsFor` answer null.
- **This wiki's identity is its REGISTERED root and its registry names.** A prompt's absolute path names a page only under that root; a reader link only when its `wiki=` (or `bot=`) is a registry name on that root, case-insensitively (an aliased root answers to each of its names). A memo's `title: null` reads as an empty title. `scripts/wiki-work-replay.ts` builds on a clone and passes the registered root as `identityRoot`.
- **Server decides membership, the browser orders** (D10): `work.events` is the shipped set (newest 12 focus events, the newest touch, the newest pass), and `raw` and thread order are computed from that set on both sides (`rawWork`, `threadScore`). A page with no in-window events carries no `work` (state N); T and T0 carry `preMs`, the pre-touch position (the newer of the ledger's pre-window write and `preGitMs`).
- **Never series identity** (D8): `work` moves ORDER and placement only — `seriesDateSignal`, heads, `lint-series.ts` and Related's identity never read it; `worked-order-invariant.test.ts` stays green.

**The work score (D5, `wiki-activity-rank.ts`).** While the worked gate is open, a page with in-window events scores `max(newScore, workTerm, lateChange)`:

- `workTerm = WORK_CAP × (1 − 2^(−raw / WORK_SAT))` (1.5, 2.5), over `rawWork` of the shipped events (`log2(1 + edits) × weight × 0.5^(age / 2 d)`, weight focus 1, touch 0.15, pass 0). No hub, age, type or `changedWeight` factor and no `isEdit`/`isChange` gate; the cap sits above a creation's 1.0 on purpose.
- `lateChange` is today's change term WITHOUT substitution, counted only when the update lands `CHANGED_SINCE_MIN_MS` (24 h) or more after the page's newest event — commit lag runs past a day.
- The gate's demotion and its "no session write on record" clause do not apply to such a page. The row's kind is `new` when the creation term wins, else `changed`; its age runs from the WINNING term (creation, the newest focus event — the newest event on a page with none — or the update), and its `why` names the sessions, edits, touches and passes. A page without events, and every page under a closed gate, keeps today's score byte for byte.

The constants were tuned on the plan's named replay and checked on its held-out one: they cannot reorder two work-scored rows (the map is monotone in `raw`) nor the threads (ordered by raw), only work against creation and a late change. A closed series in Activity peeks at up to `WORK_PEEK_MAX` (5) unlifted members of the filtered listing whose `workTerm` clears `WORK_PEEK_MIN` (0.7), by that term (D12, `buildRail`'s `peekOf`, fed `RailInput.workTerm` only while the gate is open); with none, today's 3 by Activity rank. A row whose page carries events shows a four-step **work bar** first on its meta line, in the icon gutter, so it takes no room from the other marks (`pageWorkBar`), and the line it sits on takes 4px gaps rather than 6 so its fullest form fits the 260 px rail; it is a fact about the page and ignores the gate. No sessions memo ⇒ no `work` ⇒ no bars, today's peek and today's ranking (D11). `e2e/wiki-activity-worked.spec.ts` measures the bar plus the chips at the 260 px rail on CI's fonts.

`railInputFor` (`views/components/wiki-rail-input.ts`) is the rail's input assembly, moved out of `renderList` so the replay and the reader build the rail from one function (D20).

**The Work threads section (PR 5, D6/D7/D13/D19).** A `Work threads` section sits above Activity: one card per thread, up to `THREAD_CARDS_MAX` (5). `openThreadCards` (`wiki-rail-input.ts`) is the ONE decision of which cards render and which are open; `railInputFor` hands its open cards' focus pages to `rankActivity` as `exclude` and the same cards to `buildRail` as `threads`, so the lift and the ranking cannot disagree.

- **Order and pin.** `threadScore` (top page's raw + 0.3 × the rest's) at `workGroupingInstant(now, asOfMs)`, never before the server's `asOfMs`, so a client clock behind the server cannot reorder the cards away from the server's order; the PINNED thread first. Focus-row order and the card name read the work term at that instant too. Order, name and page ownership are computed over the full listing, so Show retired and the facets never reorder or rename a card. `muninn.wiki.threadPin.v1:<wiki>` holds one page relPath, per viewer and per wiki. The pinned thread is the one that holds that page (`threadHoldsPin`): as a focus page, and, when the page is a hub (`isWorkHub` over the listing's `backlinkCount`, the server's own test), only in a thread of hubs only. The 📌 stores the thread's newest focus page (`pinAnchor`): its newest non-hub page by `work.focusMs`, or its newest hub when it holds only hubs, a tie going to the smaller relPath. Every render re-anchors the held pin to that page (`threadPinAnchor`), because the server drops a page once its last focus leaves the window and the thread `key` is its EARLIEST focus page, the first to go. So the pin survives the thread growing, merging and its oldest pages ageing out; a thread that ages out whole between two renders loses it. Two more cases lose it, both deferred to a follow-up: (a) a pinned hubs-only thread whose session later focuses a non-hub page, which joins that page to the thread; because `threadHoldsPin` matches a hub pin only in a thread of hubs only, so the pin then matches no thread (A5); the same happens when D16 moves the newest hub of a pinned hubs-only thread into another thread; (b) a tab that stays visible but never gets focus (a second monitor) re-anchors in memory only (R4), so if the thread is worked elsewhere for 8 days the stored anchor ages out of the window and a reload loses the pin. The state table below decides what is held and what is written. The cut to five comes after the facet drops.
- **Fold keys.** A card is `thread:<key>` in the folds store — never a bare relPath, which is that page's attachment-group key. The first card defaults open and offers the `closed:` spelling, as the newest month does.
- **Card.** The header is a fold button (a timeline glyph, the top page's display title cut at the first ` — `, `N sessions · ✋ M` over `since <first>` and the age chip (D14 below), ✋ the open `you` steps across its focus rows, hidden where ✋ is, then `▸ Show N pages` / `▾ Hide N pages`) and a 📌; its hover lists the sessions. An open card draws its focus rows (by work term, the worked-on age, NEW when created inside the 8-day window, the work bar) and one `touched:` line of links, which are not rows and claim nothing. Markup: `wiki-thread-view.ts`.
- **Open vs closed (15.10 follow-up).** Every header is an outlined box with the glyph in a row's type-icon slot, so it never reads as a page row; the third line says what a click does. Open: the outline turns `--accent`, the header tints (10 % accent), and the outline continues round every row of the threads section and the `touched:` line — inset shadows plus the focus row's 1 px `::before` rule, so no row loses width — closed by the last one (a `:has(+ …)` test, the series rail's own idiom). `N` is the rail entry's `pages` (`buildRail`), a count of FOCUS pages, so an expanded attachment under one is not counted: an open card's focus rows as drawn, a closed card's focus pages no open card above it holds (the first card wins a shared page, so that is what opening it draws). On the row that closes the card the `::before` rule stops 8 px short, above the rounded corner (forced colours, which drop the shadow that draws the corner, run it to the bottom). The ⌖ reveal flash on a card row runs its own keyframes ending on the outline (the closing row's bottom edge included), declared under `prefers-reduced-motion: no-preference` so the reduced-motion `animation: none` is never outranked. Forced colours drop fills and shadows: the open header's border goes to 2 px and the focus rows keep the `::before` rule, while an attachment child row and the `touched:` line lose their outline. The fold's accessible name is its content with a visually hidden ` · ` between the name, the two meta lines and the disclose line (`wiki-sr-only`), which the width harness skips.
- **Header layout, from its width table.** The name (two lines at most, the browser's line-clamp ellipsis past that; the full title is in the hover and on the top page's own row in the open card), then two meta lines: `N sessions · ✋ M` over `since <first>` (the compact date form, no weekday) and the age chip (plan `muninn-wiki-pick-up`, D14: the chip took the `→ last` slot, so a header shows one recency). The one-line meta of rounds 1 and 2 could not fit: its widest row needs 289 px on Linux DejaVu against a 195.5 px label at the 260 px rail, so a part had to be cut. The table, measured by `e2e/wiki-rail-threads.spec.ts` over every row (session count 1 / 12 / 123 × ✋ absent, as on nais, / 7 / 88 / 999 × seven span forms × a short and a clamping name × 260 and 300 px × both themes; themes move no pixel), in px at 10.5 px:

  | Part | macOS | Linux DejaVu |
  |---|---|---|
  | `123 sessions` · `12 sessions` · `1 session` | 64.7 · 58.0 · 46.0 | 67.7 · 61.0 · 48.9 |
  | `· ✋ 999` · `· ✋ 88` · `· ✋ 7` | 42.6 · 35.9 · 28.4 | 43.1 · 36.4 · 29.7 |
  | `since` (its own part) | 26.6 | 27.3 |
  | first: `yesterday 05:21` · `today 08:01` · `30.09 05:21` | 80.1 · 59.6 · 60.3 | 85.8 · 63.5 · 63.7 |
  | age chip text: `now` · `10h` · `2d` (plus 5 px padding and a 1 px border each side) | 20.5 · 18.0 · 12.9 | 21.7 · 20.0 · 13.4 |
  | widest tally line (`123 sessions · ✋ 999`) | ~110 | ~114 |
  | available (the label) at 260 · 300 px | 188 · 228 | 188 · 228 |

  Every row was measured on 2026-10-24 (pick-up PR 3): the macOS column locally, the Linux column from the spec's `[width table, linux]` line in CI run 40124351535 (head `710f8e95`); the spec asserts the same one-line rules on each. `since` is a part of its own, so a narrow rail breaks the line before the date, never inside it. Three parts make the span line longer below 260: on Linux `since` (27.3 px) and `yesterday 05:21` (85.8 px) plus a space do not fit a child card's label at the 200 px rail, so a child card's span line may take 3 lines there; a lone card's keeps 2, and at 148 px it takes 5, the date wrapping inside itself (measured on macOS). Every part still stays whole down to 200 px. At the default 10.5 px every row fits on one line per meta line at 260 and 300 px, and nothing is cut or ellipsized. Each part is an inline block: under 260 (only through the viewport bound, `effectiveRailWidth`) a line breaks between parts, and inside a part only when the part alone is wider than the line (a 148 px rail). The spec asserts per text run: inside the fold and the rail, the fold clear of the 📌, no run cut by a clipping box (measured off the glyph rects, so a 0-px box with hidden text fails), each meta line one line at 260/300, no part broken down to 200 px.
- **The 📌's look.** Resting is a grey filter (`--thread-pin-rest`, light darkens and dark brightens it, ≥ 3:1 median ink on both font stacks), pressed (`.on`), hover and focus show the coloured emoji; the spec asserts the pressed pin keeps its chroma and the resting one has none. Forced colours paint a Canvas backplate behind the glyph that the filter paints too (`brightness(.55)` turned a white Canvas grey), and that Canvas follows the OS scheme, not the theme toggle, so the forced-colours rules key on `prefers-color-scheme` alone: `brightness(2.2)` on a dark Canvas, `contrast(2)` on a white one, each of which keeps its Canvas.
- **The lift (D13).** A page in an OPEN card is claimed before Activity and Pinned (`buildRail`'s `threadLifted`, fed into `claimed`, `sectionLifted`, `lifted` and `pinSeen`), so it leaves Activity and its groups, a pin on it renders in the card, and its open series shows a ghost reading "in a work thread above". The open-page forced-open rule skips it the same way it skips a pinned page. A closed card lifts nothing.
- **The exclude (D19).** `rankActivity`'s `exclude` drops the open cards' focus pages before the row cut, at the family-row level: the fold pairs are computed over every page first, so an excluded parent's attachment children go with it. Ranked first and lifted after, a 4-page card left a 6-row Activity with 2 rows.
- **Facets and query.** A facet filters each card's rows and drops a card left with none; a query renders no section. No `work` on the listing ⇒ no section, an empty exclude, today's rail (D11).
- **Threads by plan (plan `muninn-fag-wiki-areas`, P2).** At refresh the memo marks a session whose TITLE names a page under `plans/` in another registered wiki (`work-plans.ts`: path tokens through `resolveCrossWikiPath` on targets that list the plan wiki's folders and answer the relPath its index holds: on-disk spelling matched case- and NFC-insensitively, `.md` over `.mdx` whichever the token wrote, no dot folder or path outside the reader's `include`, and no reserved bookkeeping page (`index`/`log`/`CLAUDE`) by choice, though the reader serves one such as `plans/index.md`; the cross-folder stem shadow and the pipeline-source drop are not applied; the registry name and the frontmatter `title:`, else the file stem). `buildThreads` joins focus sessions naming one plan as it joins a shared focus page, and a thread holding such sessions is keyed `plan:<wiki>:<relPath>` (`workPlanKey`) and carries `plan` — the plan most of its sessions name, a tie to the earliest session's — whenever any of its sessions names a plan. No share threshold: a long page thread one session of which names a plan is renamed to the plan, accepted because a threshold makes the key flap as the eight-day session window slides. Pass sessions (bulk, elsewhere) join nothing, as before. The card takes the plan's title (`childName`, `threadCardPieces`) and a `↗` link to the plan stacked under the 📌; its fold key is `thread:plan:<wiki>:<relPath>`. A split's remainder keeps the plan and the plan key; a split page is its own. **The section draws only when some thread has two or more sessions** (`workThreadsWorthShowing`, in `railInputFor`): a wiki of one-session threads gets no section, no lift and no Group control.
- **The age chip (plan `muninn-wiki-pick-up`, D5, D14; `wiki-pick-up.ts`' `workCardAgeMs`, applied by `withWorkAges` in `wiki-rail-input.ts`).** Every card's header shows the time since its newest contribution row, focus or touch, whose session is one of the card's sessions (`workSessionRef`) and whose page is one of its focus pages: the derived thread's pages after the reader's boundaries, so a split page and its remainder each read their own; a group takes its newest child's, the children behind `+ N more` included; a Sessions-stop card reads its one session's rows on the session's focus pages, owned and `also in:` (the unfiltered lists, never the touched pages), so a card that owns no page reads its `also in:` rows and agrees with the Threads-stop chip for the same session and pages. A card whose SOURCE thread is in `contributions.cut`, or with no readable block or no such row, falls back to the newest page-level `work.focusMs` of its pages. Never a creation or git date. The chip uses the rail's age spelling (`formatRailAge`: `now`, `5h`, `2d`); a screen reader hears `· last edit 5h` from a hidden phrase after the line, never the bare chip.

**The Pick up strip (plan `muninn-wiki-pick-up`, PR 3: D2, D6, D11, D12; `views/components/wiki-pick-up.ts`).** Not drawn in effort mode, where the rail's tabs replace it (plan `muninn-wiki-rail-tabs`, D1, D13; see «The rail's tabs» under Work map). A `Pick up` section above Work threads: five rows, one per page family, newest focus first (`pickUpRows`, called by `railInputFor`, handed to `buildRail` as `RailInput.pickUp`).

- **What counts.** The contribution rows of kind `focus`, keyed on the family's parent page (a plan and its `.html` are one row). A page's time is its newest focus row, which can differ from `workedMs` (any write) by design; its counts are the rows' edits and distinct sessions. A page in a thread whose rows were cut, every page when no block is readable, and a focus page outside every shipped thread fall back to the page-level `work.focusMs`, edits and sessions from its focus events (a family child is skipped: its parent's work holds the family). A truncated ledger answer keeps the times and marks every row's counts `+` (possibly low), the page-level fallback's included; untruncated, a page-level fallback holding `WORK_FOCUS_EVENTS_MAX` events is marked too.
- **Pointers, not rows.** A row is a button (`data-pickup`, `data-pickup-to`): it claims nothing in `buildRail`, carries no `data-relpath`, gets no `.active` and does not count in `#wikiCount`. It reads the same pool and facets as the cards, and renders nowhere under a query.
- **Fold.** `section:pickup` in the folds store, default OPEN, so the header offers `closed:section:pickup` (`RailEntry.header.toggleKey`).
- **Jump.** `pickUpTarget` finds the drawn card holding the page under the facets: a lone card, a group's drawn child, or a child behind `+ N more` (`RailGroupCard.hiddenChildren`). `jumpToPickUp` (`wiki-rail-controller.ts`) runs `pickUpStep` until the card is drawn open: open the group, press `+ N more`, open the child, each a re-render; then the row scrolls into view, flashes and carries `.pickup-hl` (a 2 px outline, never a fill, so it reads unlike the current page's `.active` tint; `Highlight` under forced colours) until the next render. Focus moves to the drawing card's fold (`.wiki-thread-fold`, the card's own toggle, a `[data-fold-key]` control `railControlSelector` restores after a later render), and the scroll keeps that header and the row in view together when they fit the rail's box, else the row alone; no page row gets a `tabindex`. Exactly one row carries `.pickup-hl`: the jump clears the rest even when nothing re-renders. No drawn card (past the five-card cap, filtered out, in no thread) ⇒ the page itself opens (D12). Through the jump's own renders focus stays on the strip row, a rail control `renderList` restores by its page; when a live refresh pushes that page out of the five, focus moves to the strip's first row (its header when folded), never to `<body>`. Card order is unchanged (D7).

Acceptance: `wiki-pick-up.test.ts` (the rows, the fallbacks, the targets and steps, the age chip on a whole card, a group, a split page, a remainder and a cut thread, the strip in `buildRail`), `wiki-recents-store.test.ts` (the fold), `wiki-thread-view.test.ts` (the D14 header) and `e2e/wiki-rail-pick-up.spec.ts`. `scripts/wiki-work-replay.ts` prints the strip at the grouped rail's stop.

**The pin's state table** (`threadPinStep` in `views/components/wiki-recents.ts`, one pure function; `renderList`, the `storage` listener and the 📌 handler call it and do the write it asks for). A tab holds `held` (what the rail renders) and `known` (the value it last read from storage or wrote to it successfully; unknown until storage is first readable). A trigger brings `stored` (the key as read now: a value, none, or unreadable), and a render also brings document focus (`visibilityState` visible and `hasFocus()`) and the anchor (`threadPinAnchor` over `held`).

| Row | Trigger and state | Held | Writes |
|---|---|---|---|
| B1 | boot, storage readable | stored (known = stored) | no |
| B2 | boot, storage unreadable | none (known unknown) | no |
| E1–E4 | `storage` event (another tab's pin, unpin or `clear()`) | stored (known = stored); repaints only after the first render and only when held changed, and that repaint runs no step | no |
| E5 | `storage` event, storage unreadable | unchanged | no |
| C1–C3 | 📌 click | the clicked value; known moves only if the write succeeded | yes, whatever storage holds: the reader's choice |
| R1 | render, storage unreadable | anchor, else held | no: there is nothing to compare |
| R2 | render, storage readable for the first time | held if set, else stored (known = stored) | no |
| R3 | render, stored ≠ known (another tab wrote, the event was missed) | stored (known = stored) | no: adopted, never overwritten |
| R4 | render, stored = known, tab without focus | anchor, else held (memory only) | no |
| R5 | render, stored = known, focus, anchor (else held) = stored | unchanged | no |
| R6 | render, stored = known, focus, anchor (else held) ≠ stored | anchor, else held | yes; a failed write leaves known, so the next focused render retries |

Anchor rows (`threadPinAnchor`): A1 nothing held, or A2 no thread holds the page → no anchor, and the held pin stays (no card shows pinned). A3 a non-hub pin → the holding thread's newest non-hub page, past any newer hub. A4 a hub pin in a thread of hubs only → that thread's newest hub. A5 a hub pin whose holding thread has a non-hub page → no match: D16 moves a hub into whichever thread works it most, so a hub pin is never re-anchored into a thread the reader did not pin. A6 several hubs → the newest, a tie on the smaller relPath. The hub test reads the listing as it is now, so a pinned page that crosses the threshold (more than `WORK_HUB_BACKLINKS`, 25) while its thread holds other pages stops matching; that is accepted.

**Focus after a repaint (fix round 3 of PR #704).** `renderList` replaces `#wikiList`'s `innerHTML`, which drops focus to `<body>` when it was on a rail control. The rule has no cause gate: if focus was on a control `railControlSelector` names (the Group button, a stop or evidence item, Reset, `+ N more threads`, the shared context's `+N`, a card's ⋯ and `▸ split into N sessions` by their card's fold key, a focus row's own ⋯ by its page, a 📌 by its card's key, any `[data-fold-key]` fold under either spelling: thread, group, child and session cards, series and folder groups, Bookkeeping) and the swap left it on `<body>`, the same control gets it back; anything else (a page row, the search box, the options pane) is never touched. `restoringRailFocus` is set around the restore only, so the options pane's `focusin` close ignores it. The callers, each a repaint that can land while a rail control holds focus: another tab's write (`storage` → `renderList("storage")`); a listing refetch (`adoptPagesAndRender`, `bootRender`; the series editor's write+refetch goes the same way); a page load landing or failing (`fetchAndRenderPage`'s success and both error paths, `loadExplainer`); Back/Forward (`popstate` → those, `renderStart`, `repaintForProject`, `repaintForJira`); `showOpenPageInList`, `refreshListingIssues`, `showAskAnswer`; the rail's own controls (`setWorkMenu`, the Group menu's evidence edit, `+ N more`, `+N`, a fold, a 📌); and the facet controls (search input, domain, folder, type, status and tag chips, sort, Show retired, families). A handler that focuses something after its own render (`+ N more` → the first child it revealed, the menu → its item or button) still wins. The focus table in `e2e/wiki-rail-thread-groups.spec.ts` pins it per cause × control, on a wiki whose keys carry a `"`.

Why no write loop is possible between any number of tabs: a write happens only on a click or on a render this tab caused itself while it has focus (R6). Another tab's write reaches this tab only as a `storage` event, which writes nothing and repaints with `renderList("storage")`, a render that runs no step. So no write can cause another write; the writes are bounded by clicks and by the focused tab's own renders. A tab never overwrites a value it did not last read or write (R3), and a refused write never changes or drops the held pin (C, R6). D7 holds in the focused tab, which stores the re-anchor (R6). That its first render after a reload is focused is assumed, not guaranteed: a tab reloaded and left visible without focus keeps re-anchoring in memory only (R4), and its stored anchor can age out (the deferred case (b) above).

Acceptance: `wiki-rail-input.test.ts` (order, pin, fold keys, facet drop, the exclude = lift, the hub-free anchor through `computeWorkFocus`, anchor rows A2–A6 and the hub threshold), `wiki-recents.test.ts` (placement, the lift and its ghost reason, pin precedence, the forced-open exception, a hub in two threads, one case per row of the pin's state table and a many-tab simulation), `wiki-activity-rank.test.ts` (the exclude set), `wiki-thread-view.test.ts`, `wiki-recents-store.test.ts` (unreadable vs none, a refused write) and `e2e/wiki-rail-threads.spec.ts` (the re-anchor write through a growing and ageing thread, two tabs, two tabs with disagreeing listings writing at most once each, a `clear()` in another tab, and a quota that refuses the write).

**The grouped rail (plan `muninn-wiki-work-thread-grouping`, PR 3).** The Work threads label carries the Group control (`Related ▾`; `workSectionHeaderHtml`, `wiki-thread-view.ts`): a menu of the stops with their uncapped card counts under the current facets (Sessions, Threads, Related, Areas; the Threads count goes through `openThreadCards`' own path, uncapped, so it equals the cards that stop draws), then the three evidence boxes, which apply at Related and Areas and show disabled, keeping their values, at Threads. `openWorkCards` (`wiki-rail-input.ts`) decides the cards: at Threads, or when the chosen stop is unavailable (relations incomplete or unreadable, no evidence), `openThreadCards` byte for byte, the button naming the drawn stop with ` !` and the reason in its title; at Related and Areas, `groupWorkThreads` over the full listing, `projectWorkGroups` on the pool and facets (empty children and groups dropped), then `THREAD_CARDS_MAX` cards (with the reader's boundaries, `THREAD_CARDS_MAX` base cards: the cap rule under «The reader's boundaries»). A one-thread card is today's card. A group card (`RailGroupCard`) is today's shell, stacked, a group glyph, a kind label (`SERIES`, `RELATED`, `PROJECT`), `N threads · M sessions · ✋ K` (sessions deduplicated by `workSessionRef`) over the span, `anchor outside the filters` when an active facet hid every row the anchor owns in the pool and another child shows (an anchor with no row even unfiltered — it owns no page, or Show retired is off and its pages are retired — gets no label; a RELATED group whose anchor owns no page is named by its first child that owns one, ownership taken in the pin-free grouping order so a pin never renames it, its fold key still the anchor's), `▸ Show N threads`, and a 📌. Its body holds child cards (`RailThreadCard.child`): today's card one size smaller with a third meta line, `↔ 5 links · ABC-1 · series` or `anchor` (`childWhyLine`, each part an inline block) and an `also <series>` chip whose label is cut to 24 grapheme clusters (`Intl.Segmenter`, so a flag or a ZWJ emoji is never split; the hover names every series); then `+ N more threads` (in-memory per tab) and one `Shared context:` line of the pages the children only touched, never a page a child owns or a focus row drawn anywhere. Three children show, plus the pinned child past them. The first card and, if it is a group, its pinned child (else its first child) default open (`closed:` spelling). Group folds are `group:…` keys in their own bounded class (`GROUP_FOLDS_MAX`, 20, `capFolds`); a child keeps `thread:<key>`. **The lift** (`openWorkThreadCards`, THE rule `railInputFor`'s exclude and `buildRail`'s `threadLifted` both read): an open thread card, or an open child inside an open group; closing either returns the rows to Activity, a series member keeps its ghost. A witness line in the group's and the child's hover names the page pair, the owned issue with owner and referrer, the series, or the project.

- **Width table, the two new headers** (`e2e/wiki-rail-thread-groups.spec.ts`, every row through the real renderer: threads 2 / 17 × sessions 1 / 12 / 123 × ✋ absent / 999 × two spans × a short and a clamping name × the three kind labels for the group; sessions × ✋ × spans × names × three why forms × with and without a long `also` for the child; 260 and 300 px, both themes, and 200 px), in px at 10.5 px on macOS (Linux DejaVu: the spec asserts the same rules on CI's fonts):

  | Part | macOS |
  |---|---|
  | group label (closed card, stacked: 3 px narrower) at 260 · 300 | 185 · 225 |
  | kind label `series` · `related` · `project` (9.5 px, uppercase) | 38.6 · 48.7 · 50.3 |
  | `17 threads` · `· 123 sessions` · `· ✋ 999` | 52.3 · 70.9 · 42.6 |
  | `anchor outside the filters` | 126.2 |
  | `Show 17 threads` | 86.3 |
  | child label (inside a group body, 6 px margins) at 260 · 300 | 176 · 216 |
  | why parts `↔ 12 links` · `· ABCD-12345 +3` · `· series` · `· project` · `anchor` | 50.5 · 88.7 · 36.4 · 41.8 · 34.7 |
  | `also` chip at its 24-character cut | 137.5 |

  So the group's tally and span lines and the child's tally and span lines are one line each at 260 and 300 (the widest span line, ~157, fits the child's 176). The why line breaks between its parts, never inside one: the widest why form takes 2 lines at 260 and 300 (3 with the chip at 260), a short why with the chip 2 at 260 and 1 at 300. Child rows inside a group keep the full rail width, so every row's width budget is today's — under forced colours too: the body's edge and a closed group's stack, shadows elsewhere, are drawn by an `::after` that takes no layout.

**The pin's table at the group level** (no new trigger: the rows above hold; these are the placements). G1 a pin held by a group's child → the group first, that child marked (`pinned`, its 📌 pressed) and the group's 📌 pressed, and that child (not the anchor) is the one that defaults open, so its rows leave Activity as the Threads stop's pinned thread's do (a stored fold still wins); G2 that child past the first three → it shows anyway, defaults open, and `+ N more` counts the rest; G3 a pin held by a lone thread → today's card first; G4 the holding group past the cap → moved first, so drawn (the pin applies after grouping, before the cap); G5 the holding child's rows all filtered → the child drops, the group keeps its place and its pinned look (rank never reads facets); G6 a pin no thread holds (A2) → no group pinned, the held pin stays; G7 the group's 📌 unpressed → writes the anchor child's `pinAnchor` (a C row), pressed → clears the pin, whichever child held it; G8 a stop change → the pin follows its page at every stop (the Sessions stop draws no 📌 and keeps the held pin). The pinned base card is the one whose server thread holds the page (`threadHoldsPin` over the boundary-free threads), and only it moves first (G1–G4). The piece holding the page after the reader's splits is the one marked and drawn first in its base card's place, wherever that base card sits: a hub pin is held only by a thread of hubs, so a split hub page can hold a pin its base card did not, and G7 and G8 then work on that piece. Known gap (follow-up): that hub piece is marked but not moved first or opened by default, and when its base card is past the cap it is not drawn, so S1 holds only partly for a split hub page.

**The grouping record's state table** (D17; `workGroupRecordStep`, `wiki-work-group-record.ts`; key `muninn.wiki.workGroup.v1:<wiki>`). The record is sparse: only the fields a reader set, so D1 is computed at read time and never held or written, and a fresh wiki stores nothing until the first explicit edit. Records compare by a canonical serialization (sorted keys and arrays) of the record as stored. The record is held VERBATIM: a field, evidence key or list entry this build does not understand is kept and written back untouched, so an old and a new tab never erase each other's data; `workGroupPrefsOf` validates on read. An absent or malformed value reads as none, and the first click replaces it; malformed includes a missing version and any version that is neither 1 nor an integer above 1 (`null`, a string, 0, a fraction). A record of a later version (an integer above 1) is held, reads as D1, and is never written over (C4, R7). A tab holds `held` (null = D1), `known` (a record, none, or unknown while storage was never readable), `patch` (the fields this tab's clicks set that storage does not hold yet; `held` is `known` with `patch` on top, and every write is the record as read with `patch` on top) and `failed` (the menu's «this tab only»).

| Row | Trigger and state | Held | Writes |
|---|---|---|---|
| B1 / B2 | boot, readable / unreadable | stored (known = stored) / none (known unknown) | no |
| E1–E4 | `storage` event (another tab's write or `clear()`) | stored with this tab's list ops on top (known = stored); the patch's stop and boxes go (the other tab's write is the newer choice), and so does a pending Reset's scalar part; a list op that changes nothing there goes (an add the record holds, a removal or move whose entry is gone); when no op is left, patch and failed clear; repaints once rendered, on a change of what the tab holds or of «this tab only», with no render step | no |
| E5 | `storage` event, unreadable | unchanged | no |
| C1 | menu edit | the edit joins the patch, merged onto the record as read NOW (known = that read); a read ≠ known drops the patch's stop and boxes first and keeps its list ops (R3's rule); a write that takes clears the patch | yes |
| C2 | menu edit, write refused | kept, patch kept; failed set (this tab only) | the attempt |
| C3 | menu edit, unreadable | the edit merged onto this tab's own record and its patch | yes (refused) |
| C4 | menu edit, storage holds (or, unreadable, last held) a later version | D1 with the patch on top; failed set (this tab only) | no |
| R1 | render, unreadable | unchanged | no |
| R2 | render, readable for the first time | stored with the patch on top (known = stored); when that equals stored, the patch and failed clear | no |
| R3 | render, stored ≠ known | as E1–E4: stored with this tab's list ops on top, its stop and boxes dropped (the other tab's write is newer); the next focused render writes the ops (R6) | no |
| R5 | render, stored = known = held (a refused write storage already holds) | patch and failed cleared, focus or not | no |
| R4 | render, stored = known, held ≠ stored, no focus or no patch | unchanged | no |
| R6 | render, stored = known, focus, a patch, held ≠ stored | unchanged | yes (stored with the patch on top), the retry of a refused write |
| R7 | R6's case with stored a later version | unchanged | no |

No write loop, for the pin's reason: only a click or a focused render this tab caused writes, and a `storage` event writes nothing.

Acceptance: `wiki-work-group-record-boundaries.test.ts` (the list rows, T1–T5 and Reset with two tabs), `wiki-work-group-record.test.ts` (one case per row, the sparse reader, the canonical compare, a many-tab run), `wiki-rail-work-groups.test.ts` (Threads byte for byte, the Related cards, default open, why lines, witness dedupe at the group level, shared context, facets before the cap, a hidden anchor, the broad group, the pin rows G1, G2, G4, G5, G6 and G8, availability, the lift and its return, the `created` window on the reader's `now`, `capFolds`), `wiki-thread-view.test.ts` (the headers, the end, the control and menu, a reason label's fallback) and `e2e/wiki-rail-thread-groups.spec.ts` (G1 and G7 in the browser; `+ N more` focus with a pinned fifth child drawn; focus kept on the open menu's item across another tab's write and a focus refetch, and Escape closing the menu when focus fell to the page). The three older specs that read the Threads stop's cards seed it (`wiki-rail-threads`, `wiki-activity-worked`); `wiki-worked-recency`'s sessions fixture forms no group under Related, so it runs on D1.

**The reader's boundaries (plan `muninn-wiki-work-thread-grouping`, PR 4; `views/components/wiki-work-boundaries.ts`, pure).** `applyWorkBoundaries` applies the record's splits and kept-apart anchors to the server's threads BEFORE any grouping (D5); the rail (`openWorkCards`, via `workBoundariesOf`), the pin's anchor and the row ⋯ all read the one result.

- **Make own thread** (a focus row's ⋯): a definition `{id, page}` (a random id, the page's normalized path). The page becomes its own thread with exactly the sessions whose kept FOCUS row (`contributions.rows`, its source thread's key) is on it — never timestamps; a session that focused both halves is in both. The remainder is recomputed (D15): the pages left, its key the server's rule over them (the earliest focus event's `firstMs` on a non-hub page, a tie on the smaller relPath), so its fold key changes when the split page was the key; its sessions those with a focus row on a page left; its touched pages the source's that one of them touched. One thread even when its bridge left. An emptied source disappears. A split ranks by its SOURCE as shipped (`WorkUnit.rank`, `sub` 1…), so it follows its source in every stop. **Return to its thread** removes the definition; current grouping takes the page back.
- **The five-card cap counts BASE cards** (D20; `threadCardPieces` and `groupCardPieces`, `wiki-rail-input.ts`). A base card is a card the stop draws with NO manual boundary: the grouping (Threads: `rankThreadCards`; Related, Areas: `groupWorkThreads`) over the server's threads, after the pool and the facets, empty cards dropped, the pinned card first; the first `THREAD_CARDS_MAX` are drawn, exactly the cards the rail draws with no boundary. A base card that splits or kept-apart anchors break draws ALL of its pieces in its place, contiguous: the remainder, each split page, a kept-apart thread and the children left behind (regrouped among themselves at Related and Areas), the piece holding the pin first, then in rank order. A piece owns only pages its base card owned (`ownable`), so a boundary never moves a page between base cards: Make own thread and Keep separate never remove the clicked page, Return to its thread takes it back into the same card, and no boundary click adds a page to the section or removes one. Fold keys are unique across the section: `foldKeysTaken` holds every base card's key plus each regrouped card's as the section is drawn, so of two same-named groups the first drawn keeps the name key and the later one takes its anchor key. Two known gaps (follow-ups): the taken-set fills in draw order, pinned base card first, so a pin can move a name key between two same-named groups in different base cards; and the piece that inherits a broken base group's key gives up its own name key, so a series-named group can carry an anchor key. A broken base GROUP's key stays on one of its pieces (`inheritFoldKey`: the piece that took it, else the group holding the base anchor's source, else the first group), and every piece of it reads that key's `+ N more` too (`WorkGroupView.baseFoldKey`), so a renamed remainder (D15), Keep separate or Return keeps a group the reader expanded open. Known gap (follow-up): when Allow grouping makes a base card whole again, the whole card reads only its own key, so a piece other than the heir that the reader expanded collapses. A row can still go behind the `+ N more` of a group the reader never expanded, when a click moves a child past the first three: the cap's page set holds, its rows on screen do not. Bound: the section draws the pieces of at most `THREAD_CARDS_MAX` base cards, and no more cards than those base cards hold threads after the boundaries (each of their server threads, plus one per split page off them). A kept-apart child that sat behind `+ N more threads` draws as its own card. Acceptance: `wiki-rail-work-cap.test.ts` (a seeded property over 5,100 synthetic cases at Threads, Related and Areas, every click kind, checked before and after each click: base cards, pages, unique fold keys, the pin on the piece holding it; unique keys under name pressure; `+ N more` kept across a click; the boundary-free cards digested against origin/main's, `scripts/wiki-work-cap-freeze.ts`), `wiki-rail-work-boundaries.test.ts` (the reviewer repros) and the `wsbcap`/`wsbcapf` e2e cases.
- **Keep separate** (a card's ⋯ at Related and Areas): stores the thread's `pinAnchor`; the thread holding it AFTER the splits (`threadHoldsPin`) is isolated. A split that takes the anchor isolates the split page and frees the remainder. Each anchor re-anchors on its thread's newest focus page (`reanchor`, the record's A rows). **Allow grouping** removes the anchors this tab drew on the thread and only those, so an anchor another tab added since this tab last read stays; one another tab re-anchored onto another of the thread's pages since stays too, and the thread then still shows kept apart after the click (accepted: the rail shows it, and a second click removes it).
- **Where a definition stands** (`definitions`): active, dormant (its page is in no thread now), missing or ambiguous (its path names no page; then ONE page carrying it as a path alias names it; else ONE page in the stored path's own folder carrying its stem as a bare alias; a stem in another folder names nothing), conflict (two splits land on one page: neither applies), incomplete (the thread's contributions are not whole, `threadSessionsAvailability`) or unattributed (no focus row on the page). Every one but active is listed in the Group menu under «Reset your splits and groups (N)», each with a **Forget** button that removes that one entry (a split by its id, `forgetSplit`; an anchor as stored, an `allowGrouping` of it), since it has no Return or Allow grouping item; the menu stays open. Focus after a reset-area action, by mouse or keyboard alike, goes by stable key (`data-work-forget-split=<id>`, `data-work-forget-anchor=<page>`, read before the repaint): Forget on entry k focuses the Forget now at position k (the next entry), else the previous one, else, with no entry left, the menu's default item (its checked stop); Reset closes the menu and focuses the Group button. Focus never lands on Reset after a Forget: Reset renders above every entry, so a reader forgetting entries one by one with Enter would otherwise wipe the record on the second press (`e2e/wiki-rail-thread-boundaries.spec.ts` pins each row). Both clear the boundary status note. The bounds count these too, so the «full» reason names Forget. Reset clears the stop, the three boxes, and the readable splits (by id) and anchors (by page) the clicking tab showed; in a current tab that is D1. It keeps every field, evidence key and list entry this build does not read, and an entry another tab wrote that this tab never showed.
  - **How a stored path names a page.** An alias is read by `classifyAliasRef` (`alias-ref.ts`), and a path alias stands for exactly the keys `aliasWorkedPaths` (also `alias-ref.ts`) gives the server's worked date and work facts; the resolver spells every path, stored and listed, with `normalizeRel` (memoized `normalizeWorkedPath`: posix normalize, leading-slash strip, lower case, NFC — the server's spelling, and the one spelling of the whole surface below), so given the same top-level folders the two fold an alias onto the same paths whatever the spelling (`plans//old`, `plans/./old`, `plans/x/../old`, an NFD name; the test compares them over every alias and those spellings, and over the jarvis wiki's 4,053 aliases they agree on all 36,734 candidate spellings). The bare-stem rule above is the resolver's alone. Path-shaped is a `/` alias whose first segment is a top-level folder, or a name spelling `.md`/`.mdx`/`.html` (that path only; an extensionless path stands for its `.md` and `.mdx`); a `/` title that is neither (`/goal`, `openai/math Repository`) names nothing, not even a stem; only a `[[…]]` wikilink drops a `|label` or `#anchor`. Both build their folders with `aliasTopDirs` (lower case, NFC): the server over the root's directories, the resolver over the listing's first path segments, so they differ only on a folder holding no listed page.
  - **One path spelling for the work-thread surface (class check, round 3).** Every site of this surface (the modules listed below) that stores a page path or compares two goes through `normalizeRel` (`wiki-nav.ts`), which is `normalizeWorkedPath` memoized. That is not the whole reader: the work-map card, Effort and theme pages (`wiki-work-card.ts`, `wiki-effort-page.ts`, `wiki-theme-page.ts`) and the rail's Effort prose map (`wiki-rail-controller.ts`) key by `normalizeRelPath` (`src/wiki/rel-path.ts`: posix normalize and lower case, no NFC, no leading-slash strip), the spelling of the server's work-map digests they look up, and some reader comparisons outside this surface compare raw relPaths; the server's work keys (`workPathKey`, the worked post-pass, `aliasWorkedPaths`) are `normalizeWorkedPath` itself. Two rounds each shipped a second spelling beside the first; `wiki-work-path-spelling.test.ts` holds every spelling (NFC, NFD, `//`, `./`, `x/../`, leading `/`, case) against one entry point of each module below — not every comparison inside it — and the reproduced case (an NFD page kept apart under the old record spelling, which read dormant). The entry points: `normalizeRel`; `claimOwnedFocus`, `threadRankScore`, `threadHoldsPin`, `threadPinAnchor`, `newestFocusPage`; `applyWorkBoundaries`; `threadCardPieces` (`wiki-rail-input.ts`, which reaches `threadCardRows`); `groupWorkThreads`' series map; `saveAsSeriesPlan`; `workGroupPagePath` and `parseWorkGroupPrefs`; `openPageChanged`, `openPageRefusal`, `seriesConflictCopy`; `isPinnedRelPath` and `isFoldOpen` (`wiki-recents.ts`); `aliasWorkedPaths`. Unpinned per site (all ten, from a scan of `normalizeRel` references, 2026-11-08): `src/wiki/core/wiki-groups.ts`, `wiki-browser.ts`, `wiki-article-controller.ts`, `wiki-series-controller.ts`, `wiki-menus-controller.ts`, `wiki-series-menu.ts`, `wiki-atlas.ts`, `wiki-activity-rank.ts` (as `relKey`), `wiki-effort-rail.ts` and `wiki-pick-up.ts`, which share the spelling only by importing `normalizeRel`. The sites, with the spelling before → after:
    - `normalizeRel` itself: `\`→`/` and lower case → `normalizeWorkedPath`, memoized (50,000 entries). Every reader module that compares relPaths gets the same spelling from it: the eight the spelling test imports (`wiki-thread-core.ts`, `wiki-work-boundaries.ts`, `wiki-work-group-prefs.ts`, `wiki-series-write.ts`, `wiki-rail-input.ts`, `wiki-work-groups.ts`, `wiki-work-series.ts`, `wiki-recents.ts`) and the ten unpinned ones listed above.
    - `wiki-thread-core.ts`: `newestFocusPage`, `threadHoldsPin`, `threadPinAnchor` (the pin key and `byRel`), `threadRankScore`, `workTermOrder`, `claimOwnedFocus`, `threadCardRows`: lower case → canonical.
    - `wiki-work-boundaries.ts` (`normPath`: the resolver's listing, alias and stem maps, split landings, attribution, the remainder key, the re-anchor compare, `rowBoundaryAction`): `normalizeWorkedPath` with its own memo → `normalizeRel`, the same function and one memo.
    - `wiki-work-groups.ts`, `wiki-rail-input.ts` (`byRel`, the visible and taken sets, the pin key, the series and project maps, witnesses) and `wiki-work-series.ts`: lower case → canonical.
    - `workGroupPagePath` (`wiki-work-group-prefs.ts`; every stored split page and kept-apart anchor, `readWorkGroupAnchor`, the record's `opPage`): lower case, refusing `//`, `.` and a leading `/` → canonical, refusing only an empty path, a `..` that climbs out of the wiki and a trailing `/`. A record written under the old spelling reads back canonical, so no migration.
    - `openPageChanged`, `openPageRefusal`, `seriesConflictCopy` (`wiki-series-write.ts`): lower case → canonical.
    - `normalizeWorkedPath` (`rel-path.ts`): unchanged, except an empty path stays empty (`posix.normalize("")` is `.`).
    - Unchanged and off this surface: `aliasTopDirs` folds folder NAMES (lower case, NFC); the index's `normalizeRelPath` (posix, lower case, no NFC) keys the graph, and the work payload ships raw relPaths that the client re-keys.

    The case fold stays: the index (`normalizeRelPath`) and the work keys both fold case already, so a case-sensitive pod with two case-only pages has one index key for them today; the fold merges nothing new.
- **The chips and the ⋯.** A split card says `own thread`, a kept-apart card `kept separate` (a lone card gets a third line for it). A focus row inside a thread card holds Make own thread (or Return to its thread; disabled, described, when unattributed or incomplete): where today's series opener renders, it becomes a page menu with the boundary item above the series items; elsewhere (a read-only wiki, an `.html` row, a reserved stem) the row gets its own opener (`data-thread-row-menu`, never `data-series-menu`, which the read-only blocker refuses), holding Make own thread only. At Related and Areas every thread card has a ⋯ stacked under its 📌 (the label keeps its width); a group's ⋯ holds Save as series. The Threads stop gets the chips, the row ⋯ and `▸ split into N sessions`, no card ⋯. A page two split definitions land on (a conflict) offers Make own thread disabled, its reason pointing at the reset area: the click would add a definition the record already holds.
- **Focus when a ⋯ popover closes (class check, round 3).** `#wikiSeriesMenu` and `#wikiWorkPop` each close through one function that takes the cause (`closeSeriesMenu(cause)`, `closeWorkPop(cause)`; the table is the comment at `PopCloseCause` in `wiki-menus-controller.ts`), so no close path picks focus itself. Escape, the work popover's Tab, and re-pressing the opener return focus to the opener: the node while connected, after a repaint its replacement by key, then the card holding the page, then the Group button. Cancel and a series write that closes the menu do the same only when focus was in the popover or on `<body>`. A boundary item (Make own thread, Return, Keep separate, Allow grouping) follows `applyBoundaryEdit`'s per-edit table. A click anywhere else never moves focus: it stays where the click, or that control's own handler, put it. A scroll that moves the opener or a resize moves focus only when focus was inside the popover, and then to the opener by key. A repaint while a popover is open closes nothing. `e2e/wiki-rail-thread-boundaries.spec.ts` («popover close focus») pins the rail cells; the series `done` close, a keyboard toggle, `replace` and openers outside the rail (Related work, the article header, a plain row) have no row yet. On a wiki with no work threads there is no Group button, so the last fallback is `<body>`.
- **The Sessions stop and `▸ split into N sessions` (D19).** Sessions draws `workSessionCards`: one card per session (the ledger's title, no 📌, no ⋯), newest first, the first open, five cards; each focus page is a row of the first card holding it and an `also in:` link on every later one; splits and kept-apart threads do not apply; only an open card's rows leave Activity. `▸ split into N sessions` (an open thread card with two or more sessions, per tab, never stored) draws the same rows under each session that owns them, from the source's rows restricted to the card's pages; ownership is facet-free, the lines are the card's drawn rows, and a session with neither a drawn row nor an `also in:` link is no line and no part of N (`projectSessionCards`' rule). Contributions incomplete: Sessions, Make own thread and the split show unavailable with the reason.
- **Save as series** (D8, D14; `wiki-work-series.ts`, `wiki-series-write.ts`): on a group whose children share no series, on a wiki this instance may write (absent on a read-only one; `[data-work-save-series]` is in the blocker list as the backstop). Writable: a focus page that can carry `series:` (`canEditSeriesPage`), is narrative (`isNarrativePage`, moved with `coinSeriesKey` and the stem helper to the IO-free `src/wiki/series-rules.ts`, which `lint-series.ts` re-exports), live, and in no series as the rail counts it (`seriesMembersByFoldKey`); an attachment stands for its parent. One series among the pages ⇒ join it; two ⇒ disabled, naming them; none ⇒ a coined key (`coinSeriesKey` on a fresh census set) the reader confirms or retypes (a typed key may not fold onto an existing series). Offered only when every child keeps a writable or joined page. The confirm view lists per child the pages written, already in, and skipped with why; Write fetches every base fresh first, the open page included (`loadSeriesBaseMap`), and writes nothing when the open page changed on disk since the reader loaded it (`writeSeriesUnlessOpenChanged`, shared with the ⋯ series menu; sending the loaded hash made that page 409 mid-sequence, after earlier pages were written), then writes one page at a time through the shared loop behind `writeSeriesUnlessOpenChanged` (`runSeriesWrites`, module-private so no caller can skip the refusal; `batch` so the route refreshes the index once), stopping at the first failure; either ending refreshes the listing so the group forms from disk; a failure reports `k of N written` and the pages left. After a write the old group's open state moves onto the fold key of the group now holding its anchor thread. The reverse is today's series menu.

**The pin after splits (S rows; `wiki-rail-work-boundaries.test.ts`, one test each).** `threadPinAnchor` and `threadHoldsPin` run over `WorkBoundaries.derived`, never the raw threads. S1 a pin on the split page → its own card holds it and is drawn first, the rest of its thread right after it; a pinned HUB page split off its mixed thread → its card holds the pin (a thread of hubs) and is drawn first in its base card's place, which stays where the boundary-free rank put it. S2 a pin on the remainder → stays there, re-anchored on the REMAINDER's newest page. S3 a split page that is its source's newest → never pulls the pin out of the remainder (over the raw threads it would). S4 Return to its thread → a pin on the page follows it into the source thread, re-anchored there. S5 a pin no thread holds after a split → A2: nothing pinned, the held pin stays. The triggers and writes are the state table's above.

**The record's list rows (D17; `wiki-work-group-record-boundaries.test.ts`).** Splits and anchors are LIST OPERATIONS in a tab's patch (`listOps`: add or remove a split by id or page, add or remove anchors, move anchors, reset), laid in order on the lists as read at each write; the patch never holds this tab's copy of a list, and an entry this build cannot read is never touched. An op reads entries exactly as `parseWorkGroupPrefs` does (`readWorkGroupSplit`, `readWorkGroupAnchor`: the page trimmed and canonical, `workGroupPagePath`): only those are matched, removed or counted, so a stored `" a.md"` is `a.md` to Allow grouping and a re-anchor, and an unreadable split on a page neither blocks Make own thread there (the add appends a readable entry) nor goes with a Return. A Return or a Reset resolves to split IDS at the click: the readable splits on a page the clicking tab showed split, in its view or in the record as read at the click, so a split made there by another tab before the click goes with it, and one made after it (a pending op laid again after an adoption) never does. An add past `WORK_GROUP_SPLITS_MAX` (100) or `WORK_GROUP_KEPT_APART_MAX` (50) is refused at write, so the stored lists stay bounded and no entry waits past the bound to wake when another is returned; at the bound Make own thread and Keep separate show disabled with the reason (return or allow grouping on some, or forget some under Reset), and a click a stale menu offered before another tab filled the list says why it did nothing (`workGroupAddRefused`, a status note of its own, `#wikiWorkBoundaryStatus`, so it never replaces Save as series' report; the next boundary edit that lands clears it). List ops commute, so an adoption (a `storage` event, R3, or a click whose read differs from `known`) keeps them and drops only the patch's stop and boxes, and any op that changes nothing on the adopted record: an add it already holds, a removal or move whose entry is already gone (`listOpsOfPatch`), so a later edit there is never undone by it and nothing is left «this tab only». A removal or move that finds nothing leaves the record untouched, and one that empties a list drops the field, so a sparse record never gains an empty list (`removeFrom`). A pending op still re-applies over another tab's later edit of the same entry when this tab never read the record in between, the class a refused stop already had: T1 two tabs add different splits, one never having heard of the other's write → both stay; T2 a Return in one tab while the other adds a split → only the returned one goes; T3 kept-apart edits in two tabs → both apply; T4 a refused split stays in the tab («this tab only») across the other tab's write, laid on that tab's list, and is written by the first focused render storage takes (R6; after R3, the render after it); T5 a Reset or an Allow grouping in a tab that never showed another tab's newer split or anchor → that entry stays, an anchor another tab added on a page of the thread this tab draws whole included. The anchor rows, between R3 and R5 (storage = known, a re-anchor not yet held): A1 focused → the move joins the patch and is written once; A2 no focus → held in memory, written by the first focused render (R6); A2′ another tab wrote first → R3 adopts, and the next render re-anchors on that record; a pending move whose anchor another tab already moved or removed does nothing (it moves only an anchor still stored as this tab saw it); A3 two anchors moved onto one page → one entry. Unreadable storage or a later build's record → no re-anchor write.

**The grouping evidence (`IndexWork.evidence`, version 1; plan `muninn-wiki-work-thread-grouping`).** An additive block beside `threads`, for a client-side grouping layer; an older client ignores it. Every witness names FOCUS pages of the shipped threads, never threads, so a client can split or regroup without a request:

- `relations.series` / `.projects`: focus page → series census key (members by `seriesMembersByFoldKey`) / listing project.
- `relations.related`: `[from, to]` for each resolved authored `related:` entry between two focus pages, hubs included. `related:` is read from the raw entry text (D18, `readRelated`). Where YAML parses the frontmatter, else the entry alone, YAML decides: a `[[…]]` the wikilink scanner finds that YAML reads as a sequence node is a link spelled as written (`[[1.10]]` stays `1.10`; found by re-parsing with each span's inner text overwritten by an `[n]` mark), and the value is walked with nested lists flattened (depth 8, and a work budget linear in the parsed text) — strings as links as YAML spells them, or text; a map one `unread` entry, read for links only; any other non-string item, or the walk past its bounds, an `unread` entry, counted as skipped. Where neither parses, every span outside a YAML comment is a link, judged by the reader's own lexer (a span masks its own `#`, quotes and brackets). `frontmatter-lists.test.ts` checks the parsed case against a seeded YAML oracle. YAML alone reads `[[a]]` as a nested list and refuses `[[a]], [[b]]`. An entry resolves as a wikilink (`index.resolve`, the graph's rule), a `./`/`../` path, an absolute path under the root, a root-relative path with the extension implied (a leading `/` included), or a bare name (its own folder, then the root, each as spelled and then by its stem, then a stem, title or alias that names ONE page — `index.resolve` itself is first-registration-wins, so its `register` also records every page each key can reach, a stem-paired attachment's title only where nothing else claims it, and the uniqueness test reads that). Unresolved and ambiguous entries are counts (`relatedSkipped`), never incompleteness.
- `relations.issues`: `[key, owner, referrer]` — the key's UNIQUE `owns:` page (`ownerCensus`, check 14's census: reserved basenames in any case and culled pages own nothing) is a focus page, and another focus page names the key by a ref that counts (`facetJiraKeys`). Two owners give no edge and land in `ambiguousIssues`.
- `contributions.rows`: `[provider:id, owner page, thread key, kind, edits, firstMs, lastMs]` per non-pass event of a shipped thread's sessions, projected from `computeWorkFocus`'s own events after `buildThreads` (which now returns each shipped thread's sessions and kept focus pages); a hub the D16 rule moved is a `touch` in the thread that lost it. The session is spelled through `mapLedgerProvider` (`claude-code:<id>`), while a `thread.sessions` entry keeps the ledger's `claude`, so a client joins the two with `workSessionRef(session)`.

`owns`, `related`, `relatedSkipped` and `relatedAmbiguous` are index-only `WikiPageMeta` fields; `toListing` strips them on every caller. Completeness: `relations.complete` is false only when a list hit `WORK_EVIDENCE_RELATIONS_MAX`; `contributions.complete` when claude-usage clipped the sessions answer or the rows hit `WORK_EVIDENCE_CONTRIBUTIONS_MAX` — the cap cuts on a thread boundary (a thread's rows ship whole or not at all, in thread order, a later smaller thread may still fit) and names the threads it left out in `contributions.cut`; the `WORK_THREADS_MAX` cut is `threads: {candidates, shipped}` and incompletes neither, since the blocks cover the shipped threads.

**The grouping model (`views/components/wiki-work-groups.ts`, pure; preferences in `wiki-work-group-prefs.ts`).** `groupWorkThreads` derives one stop — Sessions, Threads, Related, Areas — over the FULL listing: units (a thread, or after the reader's boundaries a split page or a kept-apart thread, isolated: `applyWorkBoundaries` hands them in as `units`) ordered by `threadRankScore` at `workGroupingInstant` (`max(now, asOfMs)`, the instant `openThreadCards` also scores, names and assigns ownership at), then the server's index, then `sub` (a split's part), then key; each unit joins the FIRST anchor it connects to directly through a checked kind (OR; project only at Areas), never a child (D3). Names: a series every child holds (Related), the shared project then series (Areas), else `RELATED` under the anchor's title (the first child owning a page when the anchor owns none); among several, the anchor's TOP page's value, then the smallest label by code unit. Fold keys `group:series:` / `group:project:` / `group:anchor:<anchor key>` are assigned in grouping order before the pin, a repeated name taking the anchor form; a lone thread keeps `thread:<key>`. The pin moves its group first after that. Ownership runs in drawn order, so a hub has one owner. A group's witnesses are deduplicated, a related pair as an unordered pair. `projectWorkGroups` / `projectSessionCards` apply the pool and facets, drop empty children and cards, count (sessions deduped by `workSessionRef`) and cap. Session cards come from `contributions.rows` only (D19: newest session first, then session id as the server orders `thread.sessions`, then the ref; a page a row of the first card holding it, `alsoIn` after). `readWorkEvidence` validates relations and contributions apart: one malformed entry makes that part unreadable (`evidence-unreadable`), never a shorter list, and a contribution row must join its own shipped thread's sessions through `workSessionRef`; `threads`, `ambiguousIssues` and `relatedSkipped` are not read. Relations incomplete or unreadable, or no readable evidence, draws Threads with the reason; contributions incomplete or unreadable leaves grouping and marks the Sessions stop unavailable. A thread's split is available when contributions are complete, or incomplete only by `contributions-cap` with the thread not in `cut`; any other reason holds for every thread. `parseWorkGroupPrefs` returns null only for no record of version 1; inside one, each invalid field takes its own default and valid fields, `false` included, are kept. `resolveWorkGroupPrefs(null)` is D1, computed at read time and never stored. The thread helpers both this and `openThreadCards` read (`usableThreads`, `threadHoldsPin`, `newestFocusPage`, `threadRankScore`, `workGroupingInstant`) live in `wiki-thread-core.ts`.

Replay: `bun scripts/wiki-work-replay.ts --wiki <name> --at <iso> [--pos <relPath>]…` clones the wiki's repo at the newest first-parent commit committed at or before `at` (a rebased commit keeps an older author date), sets each file's mtime to its last commit's committer time clamped to `at` (`lutimes`, so a tracked symlink never moves its target), injects the three ledger answers with `now = at`, clips sessions that span `at` to the rows the ledger kept at `until = at` (`clipSessionsAt`), and prints the threads, the pre-lift Activity ranking (rows 1–10 with each derivation), the Work threads section, the post-lift Activity section and the series ghosts `buildRail` draws, and the Worked-on top 10 plus each `--pos` page's position, then the grouping evidence (edges by kind, completeness, bytes, contributions per thread) and the `related:`/`owns:` census, then the grouping model's cards (`--group-stop`, `--group-evidence <kinds|none>`, D1 by default; `--split <relPath>`, repeatable, applies Make own thread first and prints each split's sessions and its remainder's key and sessions) and the cards · largest matrix. `--sessions-json <path> --pre-json <path> [--summary-json <path>]` read captured ledger answers instead of calling claude-usage, so a reaped session cannot change the outcome; without `--summary-json` the worked ledger is not loaded. A capture of the wrong form says so first; then a capture whose echoed window (`since`/`until`, epoch ms) is missing, past this replay's window by any amount (a later `until`, an earlier `since`; the refusal says what the extra rows are), or more than 5 min inside it is refused, and one inside it by up to 5 min prints a Δ line. Capture all three with `until=<ms>`: muninn's live sessions and worked-ledger fetches ask without it, and claude-usage then echoes the time it answered on the sessions form and no `until` on the summary form. Every refusal prints the full `/api/files?root=…` route to capture that file with. Each git child the script spawns itself (rev-parse, clone, log, checkout, ls-files) runs as the leader of its own process group, under a watchdog in that group that SIGKILLs the group when the script's end of its stdin pipe closes, and that holds the group alive until then. When git exits, the script SIGKILLs its group, so whatever a hook left there (a `&` child with ppid 1) dies with it and cannot hold git's output open. SIGINT, SIGTERM, SIGHUP and SIGQUIT SIGKILL each running git child's group, wait for git to exit, then remove the clone and exit with 128 + the signal number; a second signal while that runs exits at once with its own code and may leave the clone. The terminal's Ctrl-C, Ctrl-\ and Ctrl-Z reach only the script's group, so the script passes each on: SIGTSTP SIGSTOPs the git groups and then the script, SIGCONT resumes them. A SIGKILL to the script or its group leaves the clone, and the watchdog then kills the git group. Not reached: a process that leaves the group (`setsid`, a daemon); a git group stopped by SIGTSTP when the script is SIGKILLed before SIGCONT (the stopped watchdog cannot run, so the group stays stopped until killed by hand). The read-only git children `buildWikiIndex` spawns through `git-dates.ts` are not tracked and not stopped. Its kode-wiki output is NAV data and stays local (D21).

Acceptance: `work-focus.test.ts` (with the contribution projection), `work-evidence.test.ts`, `frontmatter-lists.test.ts` (one case per `related:` form and resolver step), `work-sessions.test.ts`, `store-worked-kick.test.ts` (the nais gate), `routes/wiki-work-routes.test.ts` (the header and the rail row agree; related rows carry none; the evidence block's shape), `views/components/wiki-rail-input.test.ts` (byte-identical rail), `views/components/wiki-work-groups.test.ts` (the grouping model: evidence kinds, D3, order, pin, names, ownership, availability, Sessions), `views/components/wiki-work-group-prefs.test.ts` (the preference parser), `views/components/wiki-work-states.test.ts` (the state table row by row, built from `computeWorkFocus`), the D5/D12/D22 cases in `wiki-activity-rank.test.ts`, `wiki-filter.test.ts`, `wiki-groups.test.ts` and `wiki-recents.test.ts`, and `e2e/wiki-activity-worked.spec.ts` + `e2e/wiki-worked-recency.spec.ts` (whose fake ledgers answer the sessions form).

### Lint check 8 — the series checks, and the only lint that proposes a fix

The rail can only fold what somebody NAMED, and nothing told a reader which
pages a `series:` was missing from. Check 8 (`src/wiki/lint-series.ts`, run by
`lintWiki` beside the other checks in `LINT_CHECKS`) reads the index the rail
reads and reports three things — and its findings, alone among the lint checks,
carry a machine-readable `fix` the gardener turns into review-gate rows.

| check | what it reports |
|---|---|
| `same-work-no-link` (8.1) | two pages that are plainly one piece of work with no wikilink either way |
| `series-unnamed` (8.2) | a cluster of linked pages that declares no `series:` at all |
| `series-inconsistent` (8.3) | a series whose declaration is half-written |

**The four cuts are REUSED, never re-declared** — `isBookkeeping` (declared in
`strength.ts`, re-exported from `related.ts` for this), `RELATED_HUB_BACKLINKS` (25), `RELATED_DIGEST_PRS` (15)
and `RELATED_SHARED_PRS_MIN` (2), with the measurements in
`related-constants.ts`. Hubs and bookkeeping pages are cut from BOTH ends of
every pair, exactly as `computeRelated` cuts the open page: each says "this page
is not a piece of work", which is as true of one end as of the other. Explainers
are out — no frontmatter to write and no link graph to join.

**8.1** pairs two non-hub, non-bookkeeping pages with no `[[link]]` either way on
one of three signals, in this precedence: ≥2 shared `prRefs` (neither page a
digest), a shared `sessions:` id, or a `superseded_by` chain — read off the
store's own `pairedBy: "superseded"` pairing, so nothing re-parses frontmatter.
One finding per pair, filed against the **newer** page by `bySeriesDateDesc`,
which is also the page its fix writes on. Candidate pairs come from inverted
indexes over the two list fields plus the superseded pairing, so the cost is the
number of pages carrying a signal rather than the square of the wiki.

**8.2 and 8.3(c) run over NARRATIVE pages only** (`isNarrativePage`, exported):
a page carrying `plan_status`, or `status_date`, or a narrative `type:`
(blog/plan/archive/report/handover/postmortem), or sitting in a top-level
`plans`/`blogs`/`archive`. 8.1 keeps the wider candidate set — a missing link
between two pages that landed the same two PRs is worth reporting wherever they
live — but a SERIES is the stronger claim that these pages are episodes of one
effort with a head you can continue at. Measured on a mimir clone before the
predicate existed: the largest cluster ran to 68 pages, glued by
`projects/muninn/tracing.md` (21 backlinks, under the 25-backlink hub cut), and
8 of another's 12 rows were permanent reference pages — one Accept would have
put `series:` on the wiki's `overview.md`. It is a clarification of the plan's
own scan scope: the dry run scanned `plans/`, `blogs/` and `archive/` only.

**8.2 and 8.3(c) are ONE clustering, and that is load-bearing.** The edge is
*mutual wikilinks, OR one wikilink plus ≥1 shared PR ref (neither a digest), OR a
superseded chain* — stronger than 8.1's signal because a cluster is transitive
and a weak edge merges half the wiki (mimir's raw link graph has a 189-of-379
component). Per component of ≥2 pages:

- **no member names a series** ⇒ an 8.2 finding: coin `series: <the head's page
  stem>` on every member and `series_label: <the head's title, clipped to
  `SERIES_CONTINUE_MAX`>` on the head, where the head is `newestSeriesPlan` (the
  rail's own rule: a blog records the work, it never names it), falling back to
  the newest member;
- **exactly one member names one** ⇒ an 8.3 finding: the unnamed members join
  that key;
- **two or more keys** ⇒ nothing. Merging two named series is an editorial
  decision, not a lint fix.

Splitting those into two passes over two vertex sets was tried and is wrong: one
page could be proposed by both checks with two different keys, i.e. two
`wiki_proposals` rows on one `target_path` whose group applies stale each other.

A component over **`SERIES_CLUSTER_MAX` (12)** pages is proposed as its 12
newest, with the rest named in `detail` (`N more cut: …`) — a cut rather than a
refusal, because the cluster is real and 40 frontmatter edits behind one Accept
is not a review.

**An 8.2 component is PROPOSED only when ≥2 members carry a non-terminal
`plan_status`** (`SERIES_CLUSTER_MIN_PLANS`, the dry run's own `≥2 plans` gate).
Under it the component is still a FINDING — the count is the signal — but
carries no `fix`, so nothing is seeded and no Accept can name a series nobody is
working on. **Measured on mimir 2026-09-20** (547 pages): 44 `series-unnamed`
findings, of which **31 carry a fix** over **139 pages** and 13 are report-only.
The campaign's dry run counted 21 usable clusters, and that number is **not the
one to compare against**: it FILTERED components over `SERIES_CLUSTER_MAX` out
of its count, where the shipped rule keeps them and takes a 12-newest CUT — so
the two are counting different things, and an earlier version of this paragraph
claiming the shipped clustering "reproduces the dry run's 20-odd usable
clusters" was false in both directions. Re-derive with
`bun -e` over `buildWikiIndex` + `lintWiki`, counting `f.fix` and the distinct
`fix.edits[].relPath`.

**A coined key never collides with a series that already exists**
(`coinSeriesKey`, compared under `seriesCensusKey`): a stem is exactly the kind
of name somebody has already typed, and coining it twice merges two unrelated
pieces of work into one rail fold the moment the second fix applies. On a
collision the key takes a `-2`, `-3` suffix, and keys coined earlier in the same
pass are taken too. **No `series_label:` row is proposed when the head carries
no `title:`** — the store falls a title back to the page STEM, which is what the
key is, so the label would restate it.

**8.3's other two sub-rules read the AUTHORED key alone**, over the RAIL's own
census of each series (`seriesMembersByFoldKey`, exported from `wiki-groups.ts`
for this): hubs and bookkeeping pages are IN — the cuts answer "is this page a
piece of work", which is the PAIRING question, while a key somebody typed is a
declaration — and the two kinds of page the rail does not count are OUT, an
attachment child and a retired page whose successor left the series. Those
render under another page, so their key is not this series' to normalise and
their `series_label:` is not this series' label; censusing with a plain
`filter(key ===)` let the lint propose removing the very label the fold reads.
(a) one series spelled more than one way normalises to the head's spelling; (b)
more than one member carrying `series_label:` keeps the one the RAIL reads —
`seriesHead`, the newest LABELLED member, culled or not — and removes the rest
(never from a culled page). 8.3(c) joins
under that same head's spelling, never the spelling of whichever member the
cluster happened to touch: joining the met spelling adds a fresh variant of a
key rule (a) is normalising away in the same pass.
**One normalisation, stated once:** two keys are one series when
`seriesCensusKey` (trim + lower-case) agrees. ⚠️ That is NOT `seriesFoldKey`,
which prefixes `series:` for the folds STORE's flat namespace — a caller that
looked a series up with the prefixed form got `undefined` and silently fell
back.

⚠️ **Accepting an 8.1 fix can mint an 8.2 finding, and that is the rule
escalating rather than a treadmill.** The See-also line makes the pair linked,
and a link plus a shared PR ref IS the cluster edge — so a pair that was "one
piece of work with no link" becomes "a linked pair that declares no series". It
is pinned by `e2e/wiki-lint-proposals.spec.ts` so the behaviour is a decision
rather than a surprise.

The lint still WRITES NOTHING: `lintWiki(index, deps)` stays pure and the `fix`
is a payload. What turns it into rows — and what happens on Accept — is
`src/gardener/CLAUDE.md`.

Acceptance: `lint-series.test.ts` (each rule, each cut sized from the constants
AND driven at the boundary — a page at exactly 25 backlinks is not a hub and one
at exactly 15 refs is not a digest — the 12-cap with its cut line, the
two-named-series refusal, the superseded and same-session pairs, the newer-page
rule, link suppression in BOTH directions, the shared-title stem fallback, the
narrative predicate, the plans gate, the `-2` collision suffix, the label skip,
the head's spelling and the rail census), `src/gardener/lint-proposals.test.ts`
(the row builder, the claim, the order, the self-heal) and
`e2e/wiki-lint-proposals.spec.ts` (the chain end to end, including the file
bytes an Accept writes, the simultaneous overlap, the sequential self-heal and
the stopped path).

### Lint check 9 — report-page drift (`lint-drift.ts`)

Four report-only checks over LIVE report pages (`isLiveReportPage`: a
`plan_status` of `proposed`/`ready`/`in-flight`/`blocked`, or no `plan_status`
under `plans/`; reserved and culled pages excluded). Archived pages and settled
statuses are out. None proposes a fix. Rules, constants and the measured tuning
live in the module's docblock; the parts a caller can get wrong:

- **Every structural test walks `parseBlocks`**, so a lane, fence, table,
  `<CaseBoard>` or `<Fold>` quoted in a code fence counts as nothing.
- **`draft-lane-stale` counts what `countedNextMovesLanes` counts** (lanes
  directly inside an unsettled `<NextMoves>`), with ≥ 1 open item. Its `line`
  is exact or absent: the line scan maps onto the parser's lanes only when
  candidates and lanes match one-to-one: the same count, and each
  candidate's `kind`/`who`/`since` equal to the parser lane's at its index.
- **`case-table` needs a status CELL**: a later cell whose leading clause is a
  `CASE_STATUS_PHRASES` entry, alone or followed by a date or a
  `CASE_STATUS_TAIL_WORDS` word. A first-cell wikilink is read by its target.
- **`long-page-no-fold` counts lines like `wc -l`** and is the one finding with
  `severity: "info"`. The weekly watcher leaves info findings out of its alert;
  `/wiki/gardener` labels the group "(info)" from the findings' severity.
- **`status-date-behind` was measured and dropped**: these wikis set
  `status_date` when the status changes, so an edit after it is not drift.

Acceptance: `lint-drift.test.ts` (each rule as accepted/rejected rows, the
boundaries, the Oslo day, the lane-line decoys, and `lintWiki` over a temp git
repo) and the drift case in `wiki-gardener-routes.test.ts`.

### Lint check 11 — the top of a report page (`lint-report-top.ts`)

Two warnings on every page, report-only: `decision-first-sentence` (an id-led,
undimmed `<DecisionLog>` item whose first sentence, the text the Overview lens
shows, is over 160 visible chars: links count their text, code its content) and
`status-row-long` (a `<StatusRows>` row over 160 chars as written, the same
measure as mimir's brief-shape check, `scripts/plan-status/brief-shape.ts`). Both read the page through `parseBlocks`; the first sentence is the reader's
own guarded split (`decisionFirstSentence` in `src/web/web-format.ts`, which
skips a first sentence struck end to end on a decision item, as the row does;
a question keeps its struck question), so the finding and
the reader agree on where a sentence ends. Measured 2026-10-09
(fix round 1): `decision-first-sentence` fires on
31 items on 10 mimir pages and 11 on 7 kode-wiki pages;
`status-row-long` on none (no page carries `<StatusRows>` yet). Acceptance:
`lint-report-top.test.ts`.

Two more warnings on a `<StatusRows>` block (MDX visual components PR 2):
`status-tones` (on the tag line: in any view a `tones=` entry it cannot read, a
row named twice, or a label that matches no row — `statusToneWarnings` in
`src/format/report-top.ts`, matched as the renderer matches, a wikilinked row
label by its text, `[[t|l]]` → `l`, else `t`; and a non-empty `tones` on a
block not in `view="tiles"`, which colours nothing) and
`status-tile-long` (`view="tiles"` only, on the row's line: a first ` · ` part
over `STATUS_TILE_FIRST_MAX`, 24 visible chars, which does not read as a tile).
Measured 2026-10-20 with `view="tiles"` forced on every block of both wikis:
about half the rows run over 24, so tiles are opt-in per block, not a default. Acceptance: `src/format/status-tiles.test.ts`.

Its second half, `checkTldr`, holds the In short box rule (mdx-explainer
«Report genres» and «Reference page shape»): `missing-tldr` (warning) when the
first non-blank block after the leading `# ` heading is not a `<Tldr>`, and
`tldr-no-more` (info) when that `<Tldr>` holds no `<More>` at any depth. Scope
(`isTldrScope`): an `.mdx` page that is a live report page (`isLiveReportPage`,
check 9's predicate) or whose first path segment is `flows`, `concepts`,
`repos`, `integrations`, `projects` or `reading`. A `.md` page is out — it
renders no components, so it cannot carry the box — and so are reserved and
culled pages, as in check 9. Read through `parseBlocks`, so a `<Tldr>` in a
code fence or after a `<Callout>` is still a finding. The line is the first
non-blank line after the H1, where the box goes. Report-only (plan D3: the box
is written text). Measured 2026-10-13: `missing-tldr` on 36 live mimir plans
and 15 kode-wiki plans (the plan's inventory), `tldr-no-more` on none.

### Lint check 12 — role keys (`role-key`, in `lint.ts`)

A `<Lane role=>` whose value is not a key (`normalizeRoleKey`: letters,
digits, `_` or `-`, with no six-digit run — the `WIKI_ANSWER_GROUPS` group-name
grammar, one copy in `src/format/lane-roles.ts`), or names a key
`.wiki-reader.json` `roleKeys` does not list, on every wiki (a wiki with no
`roleKeys` flags every `role=`); and, on a wiki that declares `roleKeys`, a
`<Question to=>` or `questions_to:` entry with no `(IDENT)`, written as a key
(already lower-case — a capitalised entry is a person), that the list lacks.
The message names the missing key and the remedy — add it to `roleKeys` if it
is a group key, or write a person as `Name (IDENT)` — and claims no effect:
the reader marks lanes and asks groups through `WIKI_ANSWER_GROUPS`, not the
list. Each finding carries its own line: a lane's or question's is the
`line` the parser stores on the component block it built (`ComponentBlock` in
`src/format/markdown-ast.ts`), so a tag the parser does not make a block from
(single quotes, an unclosed tag, one past the depth cap) moves nothing; a
`questions_to:` finding names that key's line, since `parseFrontmatter` reads an
inline list only. The
membership itself lives in `WIKI_ANSWER_GROUPS`, so the check runs the same on
the laptop and the pod. Acceptance: `role-key-lint.test.ts`.

### Lint check 13 — CaseBoard labels (`case-board-labels`, in `lint.ts`)

A `<CaseBoard labels=>` entry the board cannot use (D42): a key that is not a
case status (`hold`, `wait`, `wrong`, `none`, `ok`), or an entry with no
`key:label` shape — the board ignores it and shows the status unlabelled — and
a key given twice, where the last label applies. The check also names a
`view="limit"` board the reader cannot draw, with the reader's own reason
(`readCaseLimit`), or the line the reader shows for a file it cannot use or
one with no case in it; with
no file read (a culled page), only what the attributes say by themselves. `pageTextFiles` therefore loads the files of a `.md` page with such
a board too. `number=`, `limit=` and `unit=` on a board with another view give
one finding, except beside a misspelled `view=` on a page check 15 judges, which
names that fault itself. Read through `parseBlocks` and
the renderer's own `parseCaseLabels`, so a tag in a fence counts as nothing;
the line is the board's tag line. Acceptance: `case-board-lint.test.ts`, `src/format/case-limit.test.ts`.

### Lint check 14 — state outside its home (`lint-state.ts`)

Three warnings, only on a wiki that declares `statePhrases` (living-facts D10: each volatile fact has one home, on the page whose `owns:` lists its key). Checks 1 and 2 read live report pages (`isLiveReportPage`) outside `archive/`, never reserved (`index`/`log`/`CLAUDE`) or culled pages; `archive/` is cut here only, not in `isLiveReportPage`.

- **Homes:** `<StatusRows>`; a paragraph opening with `**Status`, an optional date and an optional `:`/`.`, then `**` (`**Status:**`, `**Status.**`, `**Status 28.09:**`, `**Status 12.10.2026**`; not `**Statusen**`); both extents are read off `parseBlocks`, never re-decided by the check. A list item the parser makes whose item line opens with that label after its marker is a home to the item's own end — its item line and the continuation lines the parser keeps in it (`listItemLines`), so an unindented line, a `~~~` line or a fence opener after it is outside. A paragraph is a run of a parser text block (or of an item paragraph, `paragraphLines`) between empty lines, the reader's `\n\n` break (`paragraphGaps`); a line of spaces does not break it. It is a home when its first line opens with the label; a label mid-paragraph, or after a `+ ` or `1) ` the parser keeps as text, opens nothing. So a paragraph ends exactly where the parser starts another block: a closed component, a paired backtick fence, `---`/`----` or a spaced `* * *`/`- - -` break, a column-0 `#`–`######` heading, a column-0 `>` quote, a list the parser opens there, or a pipe table with its delimiter row. Every other line stays inside, as the reader shows it: an indented quote or heading, `***`, `___`, `===`, an html tag, an unclosed or stray component tag, a lone pipe row, a `~~~` line, an unclosed ` ``` ` opener, an inline `<Pill>`. A label that opens a blockquote, a heading or a table cell is no home (declared: the oracle in PR #730 counts those as Status units); a table of leading-pipe rows (rows without one render as text) whose nearest non-blank line above IS the ledger label (`PR ledger`/`PR-oversikt`, optionally as a heading, in `**…**`, with a trailing `:`/`.` or a parenthetical of up to 40 characters; `## Hvorfor PR-oversikt mangler:` is not one); and frontmatter `status_note`.
- **Exempt from both:** `<Timeline>`, `<DecisionLog>`, `<Historic>` — exactly where `parseBlocks` makes a block of them, so a tag the parser renders as text (a multi-line opener, an opener with a non-quoted attribute, a close mid-line, trailing prose after a one-line block, an opener after a list marker) opens nothing and its lines are linted; blockquote lines — a line opening with `>`; the reader renders an unprefixed line after a quote as its own text and `- > x` as a list item holding a `>`, so both are linted; code fences by the READER's rule (`readerFencedLines`, `markdown-ast.ts`: backticks only, and an opener with no closer stays prose, so a `~~~` block and the lines after an unclosed ` ``` ` are linted; the older `fencedLineMask` the other line-walking checks use is not used here); inline code; a table's HEADER row — the row `parseBlocks` makes the header of, read off the table block's `line` (a `TableBlock`, like a `ComponentBlock`, carries its source line), so check 14 asks the parser rather than re-deciding where a table starts: a pipe line above the header, a `|junk` line, and a run of pipe rows with no delimiter row are text the reader shows, and are linted. The header is column labels, and is neither linted nor a home. `<!-- -->` and `{/* */}` are linted: this reader renders them as visible text, so they are prose like any other line.
- **A clause** is the text between `·`, `;` or a `.`/`!`/`?` before whitespace or the end, a run of closing `*`/`_` allowed in between (`**Første natt (06.10).** 4 av 13 …` is two clauses). A `)`, `»` or `"` after the period is no end, so an abbreviation closing a parenthetical or a quote stays mid-sentence (`PR #45 (tester osv.) er merget` is one clause); an abbreviation in running text (`bl.a. merget`) does end one. Not inside a matched `[...]`, not at a date's own period (`13.10. merget`, `12. oktober`). A table row is one clause; a frontmatter `description` or `status_note`, with its continuation lines, is one text unit. Its own splitter (`stateClauses`): `trackers/jira.ts`'s `clauseBoundaries` splits a table row by cell and a date at its period.
- **`state-outside-home`**: a clause in a linted unit holds a phrase or a date qualifier (`per D.M`, `per D.M.YYYY`, `(D.M)`) AND an anchor in the SAME clause (D13, an orchestrator correction: measured, the line-level rule flagged domain verbs on long lines that named an unrelated PR elsewhere). Anchors: a Jira key; the bare number of a key the page's `jira:`/`owns:` names; a PR reference; a task word. The message names the anchor nearest the state. Frontmatter `description` (every continuation line, at its own line) is linted; lanes, plain tables and headings are linted.
- **`state-not-owner`**: a home clause where a phrase's nearest key is one some page `owns:`, on a page whose `owns:` does not list it. A clause with no key states the page's own work; a key nobody owns is never checked; a clause naming only a PR cannot be attributed (known gap).
- **`state-owns-unread`**: the frontmatter has an `owns` key and it names no Jira key — `owns:`, `owns: []`, `owns: ~`, `owns:  # later` with nothing under it, `owns: TBD`, a value that does not parse. One finding per page, on the `owns:` line, quoting the value; the page would otherwise own nothing in silence. An `owns:` that names a key drops its other entries quietly; a page with no `owns` key owns nothing and is not reported.

The rules every part reads:

- **Keys:** with tracker `projects`, a prefix among them and a number with no leading zero (`trackers/jira.ts`'s `NUM`); without, the shared `JIRA_KEY_SOURCE` and `JIRA_KEY_DENYLIST` (`UTF-8`, `SHA-256`, `ISO-8601` are not keys). Never followed by `-` and a digit (`DEMO-2026-09`). A key some page owns, or this page's `jira:`/`owns:` names, is a key whatever its prefix.
- **Bare numbers:** three or more digits (`i prod i 7 dager`, `Steg 2` name no key); not after `PR `/`#`, not inside a path or a longer number, not the day of a date (`120. oktober`). A number two keys share is attributed to neither.
- **PR references:** a pull URL, `PR #n`, `owner/repo#n`, `repo#n` (a lower-case repo, so `Shipyard#697` is another tracker) and a bare `#nnn`, over text whose link destinations and wikilinks are blanked (`[x](#1-intro)`, `[[plans/foo#3]]`), except a pull URL in a destination (`[her](https://github.com/o/r/pull/3538)`), with `store.ts`'s `PR_REF_SOURCE` left edge plus `#`/`&` (`foo.md#2`, `v1.2#5`). This differs from `prRefs` on purpose: `prRefs` pairs pages, where a bare `#N` is an anchor or a count, while the kode-wiki writes its PRs as a bare `#3538`; three digits keep `#1 prioritet` out, and `api #3523` matches as a bare `#nnn`.
- **Task words:** a word with an upper-case letter (`PR`, `PR-er`) matches as written, an all-lower-case one (`oppgave`) any case; never after a `.`/`/` (`e2e-pr.yml`), a hyphen allowed on the left (`api-PR 2`). A task word anchors only next to a number. A number after it, after at most one space, tab or no-break space and an optional `#`, names a piece of work (`PR 1`, `PR 1–4`, `oppgave #3`). A count before it counts pieces of work (`8 PR-er`, `7 av 8 PR-er`, `1-3 PR-er`, `1–3 PR-er`) and anchors a state PHRASE in its own clause only: beside a date qualifier alone it is a dated record (`| fdea6907 (11.09) | 3 PR-er | ca. $140 |`). The count form is `COUNT SEP WORD` (`taskWordsRes`, pinned row by row in `lint-state.test.ts`): COUNT is 1–3 ASCII digits, or a range of two such numbers joined by `-` or `–`, the two dashes alike everywhere (so `1000 PR`, `2026 PR` and `2026-10 PR` are no count, nor `３ PR` or `²-3 PR`); the character before COUNT is none of a letter, a digit of any script, `_`, `.`, `,`, `#`, `:`, `/`, `-` or `–` (`1.2 PR`, `06.10 PR`, `DEMO-8 PR`, `v2 PR`, `14:30 PR`, `6/10 PR`, `1,5 PR`, and the ranges `14:30–16 PR`, `1.5–3 PR`, `v1–3 PR`, `1-2-3 PR` are no count); SEP is exactly one space, tab or no-break space; WORD is followed by none of a letter, a digit, `_`, `/`, or a `.` with a letter or digit after it, while a hyphen may follow (`3 PR-en` counts as `3 PR`). A plural the wiki does not list is no count (`3 oppgaver` for `oppgave`), so a wiki lists its plurals as it lists `PR-er`; accepting `-r`/`-er`/`-ene` changed no kode-wiki finding (measured 2026-10-20). A bare one (`når PR-en er merget`, a `| Service-PR |` column, «PR-er merget gjennom køen») is rule prose about no piece of work. Measured on melosys-kode-wiki 2026-10-20: this and the header-row skip took check 14 from 62 to 46 findings; the 16 removed were a bare task word or a header row, and the count form kept «Per 06.10 er … 7 av 8 PR-er er merget».
- **`owns:`:** the frontmatter parsed by `Bun.YAML` (`readOwns`, in `frontmatter-lists.ts`), so any YAML form reads as YAML reads it. The frontmatter ends where the store's does (`frontmatterBodyLine`, `page-text.ts`, the line form of `splitFrontmatter`): at the first column-0 `---`, so an indented `---` inside a block scalar stays frontmatter and a `----` line ends it. `readOwns`, `readRelated`, `readFrontmatterLists` and `stateLineRoles` all read that boundary (`parseFrontmatter` reads the inline form only). `frontmatterEndLine` and `fencedLineMask`/`fenceLineStates` (`wiki-integrate.ts`) keep the older rule — the frontmatter also ends at an indented `---`, a `~~~` fence counts and an unclosed opener runs to the end — and not only for fact-check: the line-walking lint checks index-truncation, nested-annotation, unrendered-fact-mark, question-block, role-key and checks 9, 11, 16 and 17 read it. Check 10b mixes the two: what it finds comes from the reader's parse (`stripFrontmatter`, `parseBlocks`), while a card's line comes from the older rule (`questionTagLines`); a `question-no-card` line is the parser's own (`decisionLogEntryLine`, the entry's item line in the parsed body, moved past the frontmatter). So the linter has two rules for what the reader shows: check 14's, which is the reader's, and that older one. When the whole frontmatter is not valid YAML, only the `owns:` line and its continuation lines up to the next top-level key are parsed; when that fails too, the value names no key. A string is one entry and a list's strings are its entries (anything else is ignored); each entry goes through `stampedKeys`, so `"A-1 (kilde)"` and `Rune's A-1` name `A-1` and `A-1, B-2` names both, then `JIRA_KEY_DENYLIST` drops `UTF-8`-shaped keys, and the result is deduplicated. Reserved and culled pages own nothing. The sweep (claude-skills `plan-status-sweep/scripts/sweep-lib.ts`) reads `owns:` the same way; `lint-state.test.ts` and that repo's `sweep-lib.test.ts` carry the same form table.
- CRLF pages are read with the line endings folded.

The owner map is built over every page the loop reads, so the checks run after it. Known, not fixed: dated history prose outside `<Timeline>`, a resolved `<Callout>` and inline «…» quotes are linted. Acceptance: `lint-state.test.ts` (the block-form table, each rule above as accepted and rejected rows), `src/format/state-phrases.test.ts`.

### Lint check 15 — component values and attributes (`lint-components.ts`)

Two warnings on `.mdx` pages that are not culled, report-only: `component-value` (an attribute whose `COMPONENT_SPEC` `parse` reports `fellBack`, or a missing `required` attribute, Meter `value` or Chart `kind`) and `component-attr` (an attribute `COMPONENT_ATTRS` does not list, which `parseAttrs` drops, or an earlier spelling of a repeated attribute, which it drops for the last one). `message` says what the renderer does (`Callout tone="success" renders as info`); `detail` lists the accepted values and the hint. The words come from `component-docs.ts` (`accepts`, `alsoAccepts`, `onFallback`, `onFallbackWhen`, `onMissingRequired`); `scripts/component-reference.ts --teach wiki|chat` prints the signature lines from the same spec and docs. An empty value reads as a missing one in the spec readers, so it is reported only where missing is itself a fallback. **`<Check>` adds a third check, `check-placement`** (Owner step checks PR 1; `src/web/reference/notes.md` has the tag). A `<Check>` counts if and only if it is the trailing tag (`trailingCheck`, the renderer's own rule) on the first line of a list step `youListStepLines` returns (`src/format/step-done.ts`: the steps `listYouSteps` lists, refused ones such as «nested» included, each with its first source line) in a list that is no task list (a `[ ]`/`[x]` row makes the reader draw the list through `checklistHtml`, with no slot). A line scan (`checkMentions`: the reader's fences, `lineCodeSpanRanges`) finds each `<Check` outside code; on a step's first line the last one is that tag. Every other `<Check` gets one finding, its message naming its case: read as no tag (wrapped, unclosed, single-quoted, or an opener the render did not pair), the paired form, not on an open step's first line (a done `[x]` row included), on a task-list row, or not ending the step's first line after its text (a tag with no text before it included); a page whose steps cannot be read says so. `<Checklist>`/`<RunChecklist>` rows are steps with no list line, so a tag there is flagged. Placement does not come from the observer, except whether an opener is the paired form: an opener is paired only where the marked render (`locate`) read a Check at its offset, and that render runs only when the plain render read some Check. A `</Check>` elsewhere on the page decides nothing. Placement is always located. Values: one `component-value` per `parseCheckAttrs` problem (a malformed probe value, a bad `on`, «names no probe» only for a tag with no probe attribute) on each tag the render reads (the reader's slot hook reports a trailing tag, which the inline scanner never sees); an unknown attribute is the ordinary `component-attr`. Two known limits, measured on the PR 847 head and left as follow-ups: an opener the render did not pair gets the «read as no tag (… wrapped, unclosed or single-quoted)» message although none of those three reasons need be true. Lint cost grows quadratically with the number of PAIRED Checks on a page (32k paired paragraphs ≈ 6 s); no real page holds a paired Check, which would itself be a finding.

**The renderer decides which tags count.** `checkComponents` runs `renderWikiHtml` under `observeComponentTags` (`markdown-ast.ts`): `tryParseComponent` reports each block tag it accepts and `scanInlineComponents` each inline tag it matches, both with the raw attribute string. Frontmatter, fences, code spans, table cells and the depth cap are the renderer's own; the check masks nothing. The observer reports each tag the EMITTED render reads once (`src/format/component-observer.ts`): a guard render whose output is only compared (the DecisionLog split) runs under `withoutComponentTags`, and a component that renders its body again (`foldBodyHtml`, the DecisionLog item text) is scoped by `observeComponentScope`, which reports per tag the larger count of the walker's render and the component's. A tag's line comes from a second render with `muninnlintmark="N"` inserted after every `<Name` in the body, except inside the quoted value of a well-formed opener (the marker's quotes would end that value): a valid, unlisted attribute, so it changes no tag shape and `parseAttrs` drops it. That render's tags are used only when they equal the plain render's, tag for tag; otherwise the findings carry no line and are not deduped. **A `<CaseBoard>`'s data file is judged too** (arch review 2026-10, finding 76): the reader runs a case's `note` and `kort` through the inline renderer, so a tag there is a component on the page. `lintWiki` and `wiki-check` read the page's files through `loadPageFiles` (`pageTextFiles` in `lint.ts`, with its containment rules, so a ref outside the wiki root reads nothing) for every page check 15 judges and pass them as `checkComponents`' `files`. That reads every file the page names — each `<Query>` `csv=`/`sql=` and `<DeltaTable>` `src=` too, not only a `<CaseBoard>`'s YAML — on every lint run; a file with no component name in it is read and not rendered. For each file that holds a component name, the page is rendered with that file as its only file, and the tags it adds over the render with no files are judged, each distinct tag once; refs that resolve to one path (`c.yaml` and `./c.yaml`, or two boards on one file) are one file, named by its first ref in source order. Their findings carry no line and their message starts `In <ref>: `. The memo key includes each read file's hash. Located findings are deduped on their tag's exact source offset only, so two identical tags on one line are two findings; a tag the marked render reads with no marker (one inside a quoted value) has no line. Findings come located first, in source order, then unlocated, in the order the render read them. A repeated attribute gives one finding per earlier spelling, identical spellings included. Not reported: an unknown tag name, the `parseString` attributes, the other attributes of a component whose required attribute is unusable, and a `Lane` `kind` the page never reads (a lane that is not a direct lane of a `NextMoves` block, with a `who` and no role; the observer marks a direct lane `inNextMoves`). Known: a child the parser reads but the renderer never emits (a non-fence child of `<Diff>`, a stray child of `<CodeTabs>`) is reported, with the inline tags inside it.

A page holding no component name followed by an attribute, and no `<Meter` or `<Chart` (the components with a `required` attribute; both sets come from `COMPONENT_SPEC`), is not rendered. Results are memoized per render seam on relPath + content hash (`COMPONENT_MEMO_MAX`, 2000): a hit makes its entry the newest, and past the cap the least recently used entry is evicted. Measured 2026-10-18, lint phase cold / warm: mimir ~1000 / ~230 ms, jarvis ~240 / ~205 ms, melosys-kode-wiki ~505 / ~235 ms (before: ~1000 / ~980, ~460 / ~450, ~525 / ~520). The renderer reads an attribute after parking its wikilinks and code spans, so a finding judges that value but prints the source text read at the tag's offset, only when the tag is located, its source attributes line up with the renderer's key for key, and the source value parked the renderer's way gives the renderer's value. Otherwise each parked part prints as `…`.

`bun --no-env-file scripts/wiki-check.ts <absolute .mdx page or directory>` runs it, no index, one JSON line per finding, together with the other checks that read the page's own text (and check 15 the data files it names) (`checkPageText` in `lint.ts`: index-truncation, nested-annotation, unrendered-fact-mark, question-block, question-no-lane, question-no-recommendation, question-no-card, decision-first-sentence, status-row-long, status-tones, status-tile-long, role-key with `roleKeys` from the root's `.wiki-reader.json`, case-board-labels, chart-table, rule-tree, glossary, diagram-svg, steps-focus, system-map, story, try-rule, question-visit, text-diagram (on the `.mdx` pages `wiki-check` takes; most drawings sit on `.md` pages, which only `lintWiki` reads), missing-tldr and tldr-no-more; those two and question-no-card read `plan_status` from the page's frontmatter by `readPlanStatus`, as the index reads it, and check 26's genre-missing and genre-picture with `followups` read by `readFollowups`). `stale-updated` and check 9 run in `lintWiki` only: `stale-updated` and `draft-lane-stale` read the clock, and `checkDrift` runs the other three drift checks in the same pass. So does `missing-sources`, which reads the type the reader config resolves. `lintWiki` runs the same function per page, so the two agree on those checks wherever `wiki-check` finds the wiki root. With no `.wiki-reader.json` at or above the path the root is a guess, so `wiki-check` skips missing-tldr, tldr-no-more and text-diagram, which read the page's folder, and says so on stderr; a `<CaseBoard>` data file whose ref climbs above the guessed root (`../data/c.yaml` from a page checked alone) reads nothing, and a second stderr line names each such ref; only a ref whose path climbs above the guessed root is named. A ref that fails for another reason is not named: a typo or a `<Query>` or `<DeltaTable>` file, which the guess did not cause, but also a ref through a symlink to a folder outside the guessed root and inside the real one, which the loader refuses on its realpath here while the real root may read it, so check 15 skips it with no stderr line (a known gap). Before that, a question closed as `Lukket 17.10.2026 (S1)` (a question id where a decision id goes) passed `wiki-check` silently while `lintWiki` flagged it. A directory checks the pages `lintWiki` checks: the store's scan of the wiki root (`wikiPageRelPaths`: `include`, the pipeline-source drop), minus a same-stem-shadowed page; there a culled page gets every check but the Tldr, component and text-diagram checks, as in `lintWiki`. A single page reads its cull the same way, so a culled page named by path skips those checks too. An unreadable page is one stderr line and is skipped; exit 3 when none of a directory's pages could be read. Acceptance: `lint-components.test.ts`, `scripts/wiki-check.test.ts`.

**The writer's checks** (`src/wiki/writing-checks.ts`: `question-table-partial`, `question-table-not-drawn`, `question-table-late`, `question-table-cells`, `question-table-prices`, `question-no-table`, `code-names`) run from `scripts/wiki-check.ts` only, never from `lintWiki` or `checkPageText`, and are always `severity: "info"`: they are for the text being written now, and most existing pages would report them. They read a card with `question-table.ts`, the reader's own functions. No answer store is at hand, so the ones about tables read open cards only and say in the message never to change a card that may have been answered. A card gets one finding for why the reader draws no boxes, about one table (`meantTable`: the one the reader stops at, then a column per answer directly in the card, then the same inside something else, then a column for some of them). When no table is clearly the answers', the card gets `question-no-table`, which is true either way: each earlier guess (a choice as a word in a heading, a label on one heading alone, answers as rows) took ordinary data tables for the answers'. So a heading with a label (`A — Keep`, `A: Keep`, `Option A`) or in another case counts only when every answer has such a heading or its exact one, and only the components in `WRAPPERS` are searched, since `<Chart>`, `<StatusRows>` and others draw their table in their own way. It is not `SHAPE_TRANSPARENT` (`web-format.ts`), which says where the reader gives a page's own table its shapes: that one has `<Historic>`, whose text is old, and lacks `<Callout>`, where a writer may put the answers. `question-table-not-drawn` covers a table inside a wrapper, a quote or a list item, a heading that is not exactly the choice or is written twice, two columns for the state before, and two choices that look the same; `question-table-partial` a missing column, in a table directly in the card with nothing but answers besides the state before and a first column that names the rows. A table that lacks an answer and also has a fault of `tableFaults` is told the missing column first, and the other fault once that is put right. The faults of a table with a column per answer come from `tableFaults`, which the reader's own `readQuestionTable` refuses on. `question-table-cells` says the reader draws no boxes only when the extra cell is the sole reason. `question-table-prices` is about a table that looks like a package and that the reader still draws as «Compare answers». It says the reason `readPackage` (`question-table.ts`), the reader's own yes or no, gives: the first fault in a fixed order, one per table. It needs a ✓ under an answer and, outside the names and the answers, a column with money or a price's name; with no ✓ at all, only other marks (`–`, `x`, `ja`) and a price's name. A row with words under an answer (`later`) keeps it silent, since that is a comparison, and so does a number there unless the table also has a ✓ and a price's name. Money that stands only in the names or under the answers is not seen. It lists the forms in fixed words and never proposes a spelling for the cell: an earlier version did, and each new spelling was a new way to be wrong. When the total is not what the rows add up to, it gives both numbers and says to find out why; when there is no total, it never says the sum, since a writer would paste it. It also speaks about a table that is drawn as a package when the total has a ✓: that row has no tick box and is not in the sum, and the finding names it. A package whose rows cannot be told apart (one name twice, an empty name, a row called «nothing») is `question-table-not-drawn`. `code-names` finds names from the code in the «In short», «What» and «How» parts by their shape. A name that is a term in the page's `<Glossary>` is left out (`pageGlossaries` and `termPattern`, the reader's own, against the whole name; a term in backticks or of one letter counts here though the reader never marks it, and a name's last colon is left out as the glossary reader cuts a term's), and so is one in any `<Fold>`. A word joined by slashes counts only with a sign of a path besides the slash (`isPath`: it starts as one, holds a `src` folder, is a known folder ending in a slash, or ends in a file name), because the words joined by slashes on real pages are nearly all lists and choices, those with three parts too. So a bare `origin/main`, `owner/repo` or `docs/tests` is not found outside backticks. `Node.js` and other products (`PRODUCT_JS_RE`: any capitalised `X.js` but `App.js`, and a list of lower-case names) are no files. A line number, a filled bracket or an ending after a name is cut (`lint.ts:40`, `renderBox(card)`, `lint.ts-filen`), and a filled bracket makes no word a call, because `load(x)` looks the same as `part(ies)` and `note(1)`; `load()` is one. The shapes are a guess, so a clean run does not prove the text is plain. `writtenParts` opens a part at its bold word at the start of a paragraph, line or list item, and inside a line of an open part only as `**How.**`, `**How:**` or `**How**:` with a capital, since a sentence may stress `**how**` and go on with a dash or a question mark. A bold lead that opens a paragraph ends the part, in a list item too. It takes its line from the parser's own source lines; a quote, a table and a heading (`### How`) open none. `scripts/wiki-writing-count.ts <root> [--since <commit>]` counts with the same functions; its header says what counts as new.

### Lint check 16 — the decision chain (`lint-decision-chain.ts`)

Three info findings, the third in the next paragraph, page text only (they run in `checkPageText`, so `wiki-check` reports them): `ledger-row-state` (a PR ledger row whose state none of `pr-ledger.ts`'s three rules reads, only in a ledger whose header has a State/Status/Tilstand column; the line is the row's own) and `chain-close-conflict` (a decision says «Lukker Sn» / «Closes On» while Sn's own item closes on another decision; the question wins, the line is the claimant's). A page with no ledger label and no «Lukker»/«Closes» in a DecisionLog is skipped. The parsers are the reader's (`src/format/pr-ledger.ts`, `src/format/decision-chain.ts`), so the lint and the views cannot disagree.

`plan-no-ledger` (same file, info, `checkPageText`): an in-flight, blocked or shipped plan with two or more `prs:` and no PR ledger table directly on the page (`findLedgers` with `topLevelOnly`). A table inside a component block doesn't count, whether or not the reader shows that block, while the views draw both. The ledger may sit anywhere directly on the page, not only in the Brief. No genre is exempt, though «Report genres» relabels slot 5 for some: a plan that ran a slate of PRs still needs one state table, and a run-report's `<DeltaTable>` fires too. mimir's check 13 stays silent when any other pipe table sits directly in the Brief.

### Lint check 17 — `<Chart>` tables (`lint-chart.ts`)

`chart-table` on `.mdx` pages that are not culled, page text only (it runs in `checkPageText`, so `wiki-check` reports it). It reads each `<Chart>` with the reader's own `chartBody`/`chartTable`/`readChart` (`src/format/chart-block.ts`), wikilinks parked and read as their text the way `renderWikiHtml` does, so a table the reader draws raises no warning and a table it falls back on raises one. A finding is a **warning** when the chart renders as its table (fatal), and **info** when the chart still draws. Warnings: no pipe table; a missing required attribute (`needs value= naming a column`); an attribute naming no column, or a header written twice; two columns with one header; an empty or non-number value cell; no data rows (`has no step rows` for steps); a gate bar and a pass or hold value in different units (`%` against unitless); `normalize="ref"` without `ref=`, or `ref=` naming no row or several; a steps table with no column besides `x=` (`has no series columns`); a steps series with no values, or with no non-zero value in the ref row under `normalize`; a funnel with no `Av`/`Of` column or no count column, a negative count, an `Of` value matching no earlier row's count, or a count larger than its parent; a bars row whose currency sign or unit differs from the first row's (`$3 and 4 are not in the same unit`); a range cell that reads as no interval (`is not a number or a range`: two signs or two units, a `±`, or a date, time or year with no sign or unit), or whose low end is above its high end, or whose trailing unit differs from the first row's (a currency unit is a sign, not a unit); a bars or range value column of only dates, times or years (`holds dates, times or years, not numbers`; the shapes are in `src/web/CLAUDE.md`, Chart). Info: a gap cell that differs from target − value by more than half a unit of the gap cell's last decimal; a range row whose currency, a leading sign or a trailing `€`/`EUR`/`kr` …, differs from the first signed row's (`€ differs from $ in row "a"`). A mis-cased or unknown `kind` is check 15's `component-value`; check 17 skips that block. The line is the data row's own for a row finding, else the tag's.

### Lint check 18 — `<RuleTree>` (`lint-rule-tree.ts`)

`rule-tree` on `.mdx` pages that are not culled, page text only (it runs in `checkPageText`, so `wiki-check` reports it). A `<RuleTree>` on a `.md` page renders but is not linted. It reads each `<RuleTree>` with the reader's own `readRuleTree` (`src/format/rule-tree.ts`), wikilinks parked and read as their text the way `renderWikiHtml` does, and a tree nested in `<Fold>`, `<Lane>` or `<More>` is read like one at the top. Warnings: the block holds no list (fatal: it renders as written); an `outcomes=` entry it cannot read, naming the accepted words; a leaf with no outcome after `→`; an outcome with no tone, named once at its first leaf; a case id on two leaves unless each names a different year, where a leaf names the years of the deepest edge label on its path that names any (its own, else its parent's, and so on up) and both leaves must name years and share none. Prose, outcomes, the case tail and the title never count. A year is a 19xx/20xx token with no letter or digit on either side, in the edge label's visible text (code-span text counts; struck text and link destinations do not), and not inside a bare URL or a case id by grammar (`*See FY-2024:*`). A split under a parent that names both years (`- Rule changed between 2024 and 2025`, then `*2024:*` and `*2025:*` leaves) keeps its leaves apart, two leaves under one year parent share that year, and an incidental prose year (`→ Renew (rule since 2019)`) changes nothing. Info: an `outcomes=` label that names no leaf outcome, or names one twice; an item that starts like a leaf and is not read as one — its arrow (`→` or `->`) opens its text after an optional italic, bold or bold-italic lead and an optional emphasis run; an arrow inside prose is no finding, nor is one in a code span or link destination — with a remedy per shape: a bold or bold-italic lead («write the edge label in italics (*label:*)»), an ASCII arrow («write the arrow as →»), an emphasis run the reader does not take before `→` (`***→`), else «the text before → is not read as an edge label»; a leaf whose text after the last ` — ` reads as no case ids (`— LIB-1.`, `— lib-1`, `— LIB-7 og LIB-8`; a struck-only tail is none). On a CaseBoard page the lint reads no board, so it raises no case-tail finding there. Neither info finding changes what renders. The lint reads no CaseBoard file, so it counts a case id by `RULE_TREE_CASE_ID_RE` only; the reader also takes a board id. On a page with a CaseBoard (outside a fence), the lint reads a leaf's other ids as possible board ids, so it counts the leaf's grammar ids; where one of those other pieces is not a board id (an id the board lacks, a prose tail such as «see the desk», or any piece when the board's `src=` file is missing), the reader draws no cases on that leaf and the lint still counts them. A finding names the item by its visible text, on the item's own source line (the tag's for a block finding); frontmatter and fenced lines are skipped.

### Lint check 19 — `<Glossary>` (`lint-glossary.ts`)

`glossary` on `.mdx` pages that are not culled (`judgesComponents`, the gate check 15 shares), page text only (it runs in `checkPageText`, so `wiki-check` reports it). It reads the page through `pageGlossaries` (`render.ts`), the reading the reader marks from, and renders nothing. Warnings: a block that holds no term (nothing on the page is marked); a term defined twice on the page (the first definition is the one shown). Info: a list item with no emphasised term. It does not report a term the page never uses: a legend or enumeration entry names a word the page need not use as written, and the uses the reader marks include text from the page's data files (a CaseBoard's notes), which the glossary check does not read: `checkGlossaries` takes the page text alone, while only check 15 gets the loaded data files. The line is the item's or sentence's own source line (frontmatter and fenced lines skipped), else the tag's.

### Lint check 20 — text drawings (`lint-text-diagram.ts`)

`text-diagram`, info, page text only (`checkPageText`), on pages that are not under `archive/` or `plans/` (a path prefix: both wikis keep archive pages verbatim, and a plan is a work record), not reserved and not culled. A code fence with no language, or `text` in any case (`TEXT` and `Text` too), is a drawing when at least `TEXT_DIAGRAM_MIN_LINES` (2) of its lines are non-blank and at least `TEXT_DIAGRAM_MIN_SHARE` (1/3) of those hold a token: a box-drawing or pointer character (`─ ━ │ ┃ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ ═ ║ ╔ ╗ ╚ ╝ ╠ ╣ ╦ ╩ ╬ ▶ ◀ ► ◄ ▼ ▲`), `<--`, or an arrow (`→ ← ↓ ↑ ↔ ↕ ⇒ ⇐`, and `-->` outside an HTML comment) not glued between two word characters (`red→green` is prose, `n-->0` is code); a `-->` before a number that closes a parenthesis is code too (`while (n --> 0)`). Lines of rule characters only (`─ ═ ━`) count only beside another token line: alone they are a heading underline or a CLI table rule. The rule counts lines, not characters: the 30 drawings it flags hold 1.5–38% such characters (median 8%) while 33–100% of their lines (median 90%) hold one. Not drawings: a tree (half its lines `├`/`└` branches, no connector past the tree prefix; a `→` note beside a node is no connector) and a box table (a rule line with column joints, every other line a `│…│` row with no arrow). The finding sits on the opener's line and suggests `sequenceDiagram` when the first line names two or more participants (column heads three or more spaces apart, each a box's top edge such as `┌───┐` or `╔═══╗`, or holding a letter or digit and no token; any other head, an arrow or rule of any spelling such as `──>`, `->` or `↓`, makes the line a chain, so a chain over a numbered legend is a `flowchart`) and two or more lines are numbered messages (`1.`, `1)`, `(1)` or `①` opening the line, or those and `1:` after a lifeline or arrow stem: a box or pointer character, or an ASCII `|<>-` run of two or more, such as `│── 1.`, `|-- 1.` or `<-- 2.`; a single `- ` or `> ` marker is prose), `flowchart` otherwise. A code fence is one the reader renders as code (`readerFences`, `markdown-ast.ts`, the walk behind `readerFencedLines`): backticks only, so a `~~~` block is prose; an unclosed opener is prose; CRLF is folded; from the end of the frontmatter. Measured 2026-10-21: 23 findings on mimir, 7 on melosys-kode-wiki, none a false positive; two chain-over-captions drawings (one chain line in a fence of four or five lines, so over three or four caption lines, 20–25%) are missed. Acceptance: `lint-text-diagram.test.ts`.

### Lint check 21 — `<Diagram>` pictures (`lint-diagram.ts`)

`diagram-svg` on `.mdx` pages that are not culled, page text only (it runs in `checkPageText` over the files `pageTextFiles` loads, so `wiki-check` reports it). Warnings, on the tag's line, each worded in `DIAGRAM_FINDINGS`: the diagram file did not load (missing or unreadable, not a relative wiki path, over its 1 MB cap, not a diagram file, past the page's file limit or budget) or is not a JSON object (the reader shows one line); the HTML sibling is missing, holds no single `<svg>` or one the sanitizer refuses whole, contains the reserved text `__dgm-id__` (`DIAGRAM_ID_MARK`, which the reader writes its own ids with), is over its 2 MB cap or over the page budget (the reader shows the text form and a «Picture not shown» line); two diagram files of different kinds share one sibling (`x.architecture.json` and `x.workflow.json` both name `x.html`: archify writes one picture per file, so both blocks draw the same picture, which matches at most one of them; reported on each ref that loaded as a JSON object, naming the others; one kind named twice is not reported. Known gap, deferred to a follow-up: the sharers are every ref, so with `m.architecture.json` = `{}` and `m.workflow.json` = `[]` sharing `m.html`, only the architecture ref is reported, naming a workflow ref that draws nothing); the sanitizer dropped an element or attribute it has no rule for (a drop by design is not reported); the picture carries a class `DIAGRAM_CLASSES` does not style. Only refs a `<Diagram>` names are judged (`pageFileRefKinds`); check 15 judges the tag's attributes and the components in a page's loaded data files, and skips a file that did not load, so that file is this check's finding. The sibling is not a page file: it never joins `PAGE_FILE_KIND_EXTENSIONS` or the mirror's `DATA_EXTENSIONS`, but felles publish uploads it beside its diagram file (since muninn-nais #24), so felles Remove targets it with the page unless another local page uses it (`fellesRemoveDataFiles`, the felles Remove section above; `removeCases` in `page-file-refs.cases.json` pins the list). A targeted object publish never uploaded reads «not in the bucket» on delete, which counts as success. Acceptance: `page-files-diagram.test.ts`.

A `<Steps src>` names the same kind of file (`pageFileRefKinds` reads it as kind `diagram`) and draws the same picture, so this check judges its file and picture too; the finding then reads `<Steps src="…">`, after the tag on the ref's line. Its focus ids are check 22's. The tag lines come from a text search (`<Diagram` or `<Steps` and the ref on one unfenced line), not from the parser, so a prose code span that quotes the tag gets its own finding.

### Lint check 22 — `<Steps>` focus ids (`lint-steps.ts`)

`steps-focus`, warning, on `.mdx` pages that are not culled, page text only (`checkPageText` over the loaded files, so `wiki-check` reports it). A step whose focus ids (`stepItemFocus`, `src/format/steps-focus.ts`: the code spans that end the item's last paragraph that has any) include one the diagram file does not define, one finding per step, naming the unknown ids. It reads the JSON's ids, not the picture's: an id the JSON defines but the SVG does not draw passes here and dims nothing on the reader. A file's ids are its nodes' (`diagramNodeIds`: architecture `components`, workflow `nodes`, lifecycle `states`); mermaid node ids are not focus targets. With no list, the steps are the file's `meta.views`, judged the same way. A file that did not load, is not a JSON object or defines no node ids is check 21's finding, not this one's. The line is the item's own as the parser recorded it (`listItemLines`), else the tag's. Acceptance: `src/format/steps-block.test.ts`.

### Lint check 23 — `<SystemMap>` (`lint-system-map.ts`)

Two warnings, both reading a block through `readSystemMapBlock` (`src/format/system-map.ts`), the reader's own call: cells and `external=`/`groups=` as visible text, a wikilink as its target with its label as visible text. `system-map`: page text only (`checkPageText`, so `wiki-check` reports it), any page that is not culled (`.md` too, since the reader draws a map there; not check 15's `.mdx` gate): no pipe table or no From/Fra or To/Til column (fatal: the reader shows the table), a Status that is not `ok`/`wrong`, a `wrong` row with an empty Evidence/Bevis cell (D10), no Status column, an `external=` or `groups=` entry naming no row, a `groups=` entry with no `name=group` shape, the same directed pair and protocol (case-free) given twice or as both `ok` and `wrong`; on the row's line, else the tag's. `system-map-drift`: `lintWiki` only (it reads the whole wiki, so it is not in `PAGE_TEXT_LINT_CHECKS`), run after the page loop over the hub pages the loop collected. A node name that resolves to neither a `repos/` page (`resolve("repos/<name>")`, `.md` then `.mdx`, case-free, and the hit's relPath under `repos/`, so `../plans/x` is unresolved) nor an `external=` name is a finding on the first row line that names it. For pairs whose two ends both resolve to `repos/` pages, it compares the rows with the links in the two pages' link sections: a `wrong` row either page still links, unless an `ok` row exists for the same unordered pair (a link has no direction or protocol, so it is the link that row needs); an `ok` row neither page links; two table nodes linked with no row in either direction (one finding per pair). A row with no readable status takes part only in the last. Each drift message names every linking page as `relPath:line («heading»)`, the line of that page's first link to the other node; the two row kinds sit on the row's line, a link with no row on the first row line naming either node. Row lines count from the table's header: the first pipe line after the tag that an alignment row follows. Externals stay out of drift (D10); the map is the authored table, links only check it (D5). A link section is a heading named in `.wiki-reader.json` `systemMapLinkHeadings` (default External integrations, Related repos, Related, Integrasjoner; a set list replaces it), matched exactly (case included) after one trailing parenthetical is dropped from the page heading and the configured name alike (`linkHeadingName`; `null` reads as absent): «External integrations (all mocked)» matches, «Related concepts» does not. The section runs to the next heading of any level; its links are `[[wikilinks]]` (a link whose label holds a backtick included, `stripLineCodeSpansKeepingLinks`) and relative markdown links outside fences and code spans, paired as the reader pairs them (a markdown link whose label holds a backtick that a later backtick on the line closes is a code span there and links nothing), resolved as `broken-link` resolves them. Acceptance: `lint-system-map.test.ts`.

### Lint check 24 — status lines (`stale.ts`)

`status-line`, info (D27: `lintWiki` reads no verdicts, so a not-a-status hit must never reach the weekly alert). `lintWiki` reads `index.statusLineHits`, so lint, the summary route and the script give one answer; the rule is the status-line hit in «Stale check» below.

### Lint check 25 — declared efforts (`effort-unknown`, in `lint.ts`)

`effort-unknown`, warning. `checkDeclaredEfforts` flags a page whose `effort:` fails `EFFORT_ID_RE` (a–z, 0–9 and `-`, first character not `-`, at most 64 characters) or names an id in neither `efforts` nor `retired` of the wiki's `.work-map.json`. The run ignores such a value, so without the warning a typo leaves the page silently unplaced. Silent on a wiki without a map (or with an unparsable one); a culled page is not a subject. `lintWiki` reads the map file itself, so lint does not import the write seam.

Check 25b, `effort-label`, warning. `checkEffortLabels` flags an `effort_label:` (effort-names P2) that no effort reads: a second label on one effort, reported on each page `effortHead` did not pick and naming the one it did; a label on a page with no valid `effort:`; and a label equal (`sameEffortName`) to another effort's name in the map. A label counts for the effort its page declares now (plan D3), so a head page re-declared by hand takes its name along. The effort it left usually keeps the same name: the digest shows it the lost label as its previous name, and the model keeps a name it saw. This last case reports that clash every night until one of the two gets another label: at once when the moved page's label changes, after the next run when the other effort gets one (lint compares against the stored map); the label still counts for its own effort. Runs with or without a map (the last case needs one); culled pages are subjects, as they count for the head. No fix payload.

### Lint check 26 — genre and its picture (`lint-genre.ts`)

Two info findings, page text only (`checkPageText`, so `wiki-check` reports them), on `.mdx` pages under `plans/` or `archive/` that are not culled and not reserved. `genre-missing`: a picture-scope page (`isPictureScopePage`, `lint-drift.ts`: `isLiveReportPage`, or `plan_status: shipped` with the store's validated `followups: open`) with no `genre:` value (absent, or an empty key, which the message names apart); the message names the genre the four ordered rules suggest (`suggestGenre`: an `archive/` page's tags, then `<RunChecklist>`, `<DeltaTable>` on a page with no slate, `<Query>`/`<CaseBoard>`, then a slate of two or more PR ids — ledger and glance rows, `P1 —`/`PR 2:` and `PR A —` headings at levels 2–4 — else `none`). `genre-picture`: a `genre:` slug other than `none` whose first screen (`firstScreen`: after the `<Tldr>` box, else from the H1, to the first top-level `<Fold>`) holds none of what the genre accepts (`ACCEPTS`), or a `genre:` that is not a slug. A `campaign` on `proposed`/`ready` with a cost table the `range` reader parses (`hasCostTable`, D2) needs the range chart. Plan decision D7: on a `campaign`, a `<Meter>` whose value reaches its max counts on no `plan_status`, and a mermaid fence counts only with `plan_status: shipped`. A `<Story>` the reader draws counts wherever a mermaid fence does (`design`, `bug`, a shipped `campaign`); one with a fault counts nowhere. Plan question O9: on `plan_status: shipped`, a `<Meter>` counts at no value. Plan decision D13: a `<Chart kind="bars">` counts on an `investigation`, and on a `campaign` wherever a `<Meter>` does, because a page's own measurement beats a count of its PRs. Lint cannot tell what the bars measure, so PR counts drawn as bars pass here, and the skill carries that rule. A page with no top-level `<Fold>` has its whole body as its first screen, so a fence far down such a page counts. `genre:` and `tags:` are read as written on their last non-empty line (`writtenValue`, the parser already unquoted a fully quoted value) by `readCommentedScalar` (`store.ts`): a quoted value keeps its `#` and is unquoted once; an unquoted one drops a trailing `# comment`. A YAML block list under `genre:` reads as missing: the parser keeps no list. A third check, `chart-candidate` (a table a Chart kind could draw as it stands), was dropped before landing: two hand checks of 20 flagged tables scored 15 and 14 against the plan's 16. The rules are the plan `muninn-mdx-genre-pictures` state table's (rows A1–A89), and `lint-genre.test.ts` pins every row by id. `PageTextRef` carries `followups` for the scope; `wiki-check.ts` reads it with `readFollowups` (`store.ts`) at both ref sites.

### Lint check 27 — log kinds (`log-kind`, `lint-log-kind.ts`)

`log-kind`, warning, on `log.md`. `checkLogKinds` flags an entry header `## [YYYY-MM-DD] <kind> | <title>` whose kind is not in `.wiki-reader.json` `logKinds.kinds`, and one with no ` | ` after its date. `logKinds.since` (a day) leaves older entries alone: the log is append-only, so the list applies from the day a wiki adopts it. Every line is read, CRLF or LF, with no code-fence rule: one stray fence line would otherwise hide every entry after it, and neither wiki's log holds a fence (2026-11-11). A wiki with no `logKinds` is not checked; `parseLogKinds` drops an entry that is not a lower-case word (cased lower-case letters, digits, `-`, `+`, so `spørring` and `review+implement` are kinds; an uncased script or a decomposed `å` is refused, and kinds are compared byte for byte) and warns. Set `since` to the day the wiki adopts the list: without it every older entry is a finding, 1,012 in mimir and 474 in melosys-kode-wiki against a one-kind list on 2026-11-11, and each counts in the weekly lint alert. Not checked: a header with no brackets round its date or at another heading level, a `since` that is no real date (it compares as text), a log with lone-CR line ends.

### Lint check 33 — `<Story>` (`lint-story.ts`)

`story`, warning, on any page that is not culled (the reader draws a story on `.md` too), page text only (`checkPageText`, so `wiki-check` reports it). It reports each fault `readStory` (`src/format/story.ts`) gives, the function the reader's drawing uses, on the row it is about, else on its table or the tag. Rows and cells are counted first, then names and lengths, then the layout's limits, so a page can show new findings after the first are fixed. `linkedReaderText`, a cell as the text the reader prints with its wikilinks as their text, is exported for the writer's checks too.

### Lint check 34 — `<TryRule>` (`lint-try-rule.ts`)

`try-rule`, warning, on any page that is not culled, page text only (`checkPageText`, so `wiki-check` reports it). It reports each fault `workOutRule` (`src/format/try-rule-stops.ts`) gives, the function the reader's picture uses, on the row it is about, else on its table or the tag. A fault in the tables' shape hides those in the sums, and one in the sums hides those in the examples, so a page can show new findings after the first are fixed. The messages are in English, as every check's are; the reader says the first fault in the wiki's language.

### Lint check 35 — a card's visit (`question-visit`, `lint-visit.ts`)

A warning for each reason the reader shows the visit in a `<Question>` card as a table, on the line of the row it is about, else of the table's headings. The reasons are `readVisits`' own (`src/format/question-visit.ts`), so the reader says something exactly when the check does. A card has one visit: each later table of steps before the answers is reported on its headings. In a card with no visit, each entry under `Needs` that names no other row is reported on its row, but only when some cell in the column names a row, or fits several; else the column is text. The first 100 are told, then how many more. The card is parsed with its wikilinks as they print (`componentsAsRead`). What the picture is: `src/web/reference/notes.md`, «A visit under a package».

### `plan-not-folded`

Lint check 28: `plan-not-folded` (`lint-fold.ts`), warning, on a page under `plans/` with `plan_status: shipped`. A plan records work and a durable page (under `projects/`, `flows/`, `repos/`, `integrations/` or `concepts/`) says how the thing works now; at the flip to `shipped` the session writes the result into that page and names it in the plan's `folded_into:`, a list of wikilinks or the bare word `none` (the `mdx-explainer` skill, «Close-out at ship»). The check fires when the plan's `status_date` is on or after `.wiki-reader.json` `foldCheck.since` and `folded_into:` names nothing. A wiki with no `foldCheck` is not checked, and `parseFoldCheck` refuses anything but `{since: <real YYYY-MM-DD day>}` with a warning. Set `since` to the day the wiki adopts the rule: older shipped plans were never asked for the key. `foldedIntoNamed` reads the key with the reader `related:` has (`readLinkList`, `frontmatter-lists.ts`), not through `parseFrontmatter`, which returns no key for a bare `folded_into:` or a block list. So it takes the forms pages write `related:` in, among them an unquoted link followed by text and links separated by commas, which YAML refuses. The entry names something when that read holds a link or a text entry (`none`, a path). A bare key, `null`, `~`, `[]`, `[""]`, an empty link, a number, a boolean and a mapping without a link name nothing. With two `folded_into` keys the last one is read (what `Bun.YAML` keeps). When the whole frontmatter is not YAML, the key's own entry is read alone: its last top-level line (bare or quoted) and the lines under it up to the next top-level key. Not checked: whether a link in the entry resolves, a shipped plan with no readable `status_date` (nothing to hold against the cutoff), and a culled or reserved page. It reads `status_date`, which `PageTextRef` does not carry, so `lintWiki` reports it and `wiki-check` does not.

### `lint-cross-ref.ts`

Lint checks 29 and 30, ids from another page: `cross-page-id-unlinked` and `step-query-missing-case`, both warnings, on every page that is not reserved or culled. The reader links a cross-page id only in the form `Q-5 på [[plans/x|label]]` (`core/cross-ref.ts`; the web notes' «Cross-page ids»), so an id written any other way gives the reader no way to the item. Check 29 reports two shapes. `detail: "prose"`: an id run, `i`/`in`/`på`/`on`, then plain text (`Q-5 på vaktsaksiden`, `T-7 i 8371`), read by `xrefRunsBeforeConnector`, the linker's grammar read forwards. `detail: "step"`: an open `<NextMoves>` step (`countedNextMovesLanes`, so a step in a `<Historic>` or a done step is not read) that names an id with no connector after it. A step's line is the one the parser recorded for its list item (`listItemLines`, through `laneStepLines`), never a text search: a done item, a settled block or prose with the same words takes no step's line. A `<Checklist>` or `<RunChecklist>` row takes its block's opening line: the parser records the row's own line too (`listItemLines` on the component's inner list), and this walk does not read it yet. `laneStepLines` is a second copy of the parser's `laneSteps` walk (`step-done.ts` holds another, for `you` lanes); one exported walk in `markdown-ast.ts` that returns text and line would replace both and give a row its own line (follow-up, not built). In both, the id is one the page does not define, that is not one of its own labels (`localLabels`: an id in a heading, a bold id that opens an item, a paragraph or a table cell, a plain first cell of a table row) and that a neighbour defines. A neighbour is a page the page links to (`index.outgoing`) or a page of its `series:`. What a page defines is read off its source by `pageDefinedIds`: `<DecisionLog>` items and `<Query>` ids, an id two of them carry left out as in the reader. The message names the defining pages and the form to write; with one page that defines every id of the run it spells the link target, else `<page>`. No finding carries a `fix`: a `fix` is a write payload that becomes a gardener card (check 8), and the label after the `|` is the author's.

Never a finding: a tracker key; an id glued after a hyphen (`Q-R4` holds no `R4`; a hyphen right after another id is a range, so `D3-D5` is two ids); a connector that opens a state phrase (`Q-1 i prod`, from `STATUS_STATES`) or stands before a date (`on 14.11`, `i 2025`; `i 8371` is a page, not a date); a wikilink right after the connector, a `_` or a `~~` opening around it. A quote, a bracket or a markdown link after the connector is not the linked form: the reader's text before the link must end in the connector, so it links none of them; `__`, a lone `~`, `~~~` and `[[]]` are literal text in the reader and not the linked form either. Not read: frontmatter, fences and code spans, `<Timeline>`, `<DecisionLog>`, `<Historic>`, blockquote lines and table header rows (`stateExemptLines`, check 14's masks), a tag's attribute values (`summary=`), the inside of a link, a URL. An HTML comment is read: the reader draws it as text. A run, its connector and the text after it are read inside one block, as the reader reads one block's text (`blockSpans`): a blank line ends a block, a list item or a heading line opens one, and a heading line is one; a line break inside a paragraph ends nothing. A connector that ends its block points at nothing and gives no run. A `<CaseBoard>` case is a target in the reader and not in this check: prose names a case with `i`/`på` in ordinary sentences, and both such hits on melosys-kode-wiki were false. Not caught: an id in prose with no connector after it outside a step (`T-7 sjekket bare …`), which measured about two false in three when it was tried, and a link that stands before the id (`[[plans/x]] (S4 der)`) outside a step. Also not caught, where the reader does read the id or does not link: an id inside `_` or `~~` emphasis (`_Q-5_ på siden`), an emphasis mark opened before the link and never closed, four or more `~` around the link, `[[|]]`, and a blockquote line. `blockSpans` is close to the reader's blocks, not the renderer's rule: a line straight after a list item stays in the item here, where the reader ends the item, so `- D3 på` with the link on the next line is linked for this check and not in the reader, and `- D3,` with `D4 på siden` on the next line reads as one run; a `---` line, a component tag line and a table cell end no block, so a connector before one still gives a run. None of these forms stands on melosys-kode-wiki or mimir (2026-11-17). Two fix rounds of source rules each left new differences of this kind; the way to close the class is to read the rendered page as the reader does (follow-up, not built). `wiki-cross-refs.test.ts` («the linter's linked form is the reader's») runs the reader's linker and this scan over one table of forms and pins where they agree and where they differ on purpose; a new form goes into that table.

Check 30 reads the same steps, per clause (split at `;` and at a sentence end): a clause that names a `<Query>` card and a case key (two or more capitals, `-`, four or more digits, no tracker key), where the card's text (`queryCardText`: attributes, body, `sql=` and `csv=` files) holds two or more case keys and not that one. The card is the page's own, else the one neighbour that defines the id, else the one of several that the step links to. A card with no case key is a general query and one with a single key may hold an example row, so neither is a finding. Why: a step said to run a query for two cases, the card had been written for six others, and following the step gave no answer for one of them.

Measured 2026-11-17 on melosys-kode-wiki: 43 findings on 15 pages (39 prose, 4 step), check 30 none; on the wiki as it stood before the hand fix, check 30 fired on the three pages that carried the step. mimir: 8, where English `in`/`on` before ordinary words is the weaker half. The scan costs about 0.3 s over 489 pages.

### Decision chain route and dry run

`GET /api/wiki/decision-chain?wiki=&relPath=` answers the same chains as lineage lines (`{chains: string[], total}`, newest decision first, at most `DECISION_CHAIN_LINES_MAX` = 20), for plan-card. It shares `/api/wiki/page`'s resolution and 400/404/503 ladder, is on the wiki read slice (`WIKI_READ_SLICE_PATHS`) and reads the at-a-glance slate only on a `plan_status: proposed` page (read as the index reads it, `readPlanStatus`). The route, the reader's views, lint check 16 and the dry run all read one text, `decisionText` (`decision-text.ts`): frontmatter and live fact-check marker lines dropped, each `[[target|label]]` read as its label, else its target. `bun --no-env-file scripts/decision-chain-dry-run.ts <wiki root>…` prints per `plans/` page the chains, orphans, conflicts, unknown rows, prose edges and the views the reader renders (`views=`, with `noSlot=` for a view that would draw on a page with no top-level NextMoves or StatusRows), then aggregates.

## Stale check — free half (`stale.ts`, `GET /api/wiki/stale`, `scripts/wiki-stale.ts`)

What a page change may have made untrue elsewhere (plan `muninn-wiki-drift-check`, PR 1). No model call, no DB, nothing written.

- **Status-line hit:** on a living page (`isLivingPage`: not under `archive/`/`blogs/`, not type archive/report/blog/review/handoff/source, not a closed plan, not reserved or culled, not an explainer — html, which carries no frontmatter and no links as lint reads it), a status word between a `[[link]]` to a page with `plan_status` and the next wikilink on its line that names no word for the target's status today. Closed: shipped, superseded, abandoned (`done` is a word, not a status); ready reads as proposed; superseded and abandoned targets are skipped. Words (D18, every wiki; `status-words.ts`, which the reader's marks read too): proposed (proposed, forslag, foreslått, utkast, draft), in-flight (in-flight, pågår, i gang, påbegynt, under arbeid, ikke merget, not merged, open PR, open PRs, åpen PR, åpen PR-er, åpne PR-er, åpne PR-ene — not bare «åpne PR» or «åpne PR-en», the imperative «Åpne PR-en.»; accepted loss: the verb with a plural object, «kan åpne PR-er», «for å åpne PR-er», reads as in-flight), shipped (shipped, levert, landet, ferdig, done, merget, merged), blocked (blocked, blokkert), edged with `\p{L}`/`\p{N}` lookarounds because JS `\b` breaks on `æøå`. A negation (`ikke`/`not`, any whitespace, at most one of yet/ennå/enda/still/fortsatt) cancels a shipped word: a negated merget/merged is in-flight, any other names no status. Exempt: check 14's masks through `stateExemptLines` (`lint-state.ts`, the same calls `stateLineRoles` makes; a Status home is NOT exempt), inline code, and by this check's choice strikethrough spans (to the next `~~`, code and a single `~` inside), frontmatter `title`/`description`/`status_note` with their continuation lines, and a segment holding a markdown link — all read on the masked line, so a `](` inside code or a struck span drops nothing. An HTML comment is read like any text: `renderWikiHtml` draws it (`&lt;!-- … --&gt;`), and check 14's masks follow the reader.
- **In the build (D15, D30).** Phase A (`statusLineCandidates`) runs in the read pass on living pages: a raw `[[` before a plain-alternation probe match, then a segment on the line with its own in-line masks (`maskLine`: inline code, then strikethrough), and only then check 14's masks (a full `parseBlocks`). Masks only blank text in place, so the prefilter never rejects a line the masked parse accepts. Phase B (`resolveStatusLineHits`) runs once `resolve` exists and reads `isLivingPage` again on the final meta (after the attachment pass hands a parent's cull to its attachments); the hits are `index.statusLineHits`. Measured 2026-10-27, warm, median of 21 builds: 9.7 ms of stale work per mimir build (6.9 ms kode-wiki); phase A alone after fix round 2 (comment masking removed), median of 21, interleaved with the round-1 code: mimir 8.2–8.4 ms (round 1 8.5–8.7), kode-wiki 8.3–8.6 ms (round 1 8.3–8.7). After the class check (date rule and PR words rewritten), phase A on mimir, median of 15, interleaved 3× with the round-3 code: 8.0–8.4 ms (round 3 8.1–8.2). The edged `u` regexes as the probe cost 12 ms alone, which is why the probe is a plain alternation. Budget 20 ms; past it, the hits move to the lazy path.
- **Last change (D29):** `pageLastChangeMs` — newest of `workedMs`, `gitTouchedMs` (sweeps, metadata-only commits and Stale check fix commits already set aside by `git-dates.ts`) and, while `gitDirty`, `mtimeMs`. With `asOf`, newer signals drop and the commit steps back through `index.gitTouches` by the build's own rule (`newestEditAtOrBefore` in `git-dates.ts`: metadata-only and identical commits skipped, at most 8 steps), one `cat-file` round per step for every page with a commit after `asOf`, cached per index and `asOf`. A changed page last changed within 14 days before «now»: `asOf`, else `index.scannedAt`, so one index answers one way and its cache holds.
- **Net change (D34):** a page that passes that rule is a changed page only when its text at the window start differs by more than metadata (`classifyPageChange`: `metadata-only`/`identical` ⇒ not changed) from BOTH its text at its own newest touch at or before «now» and its text at «now». All three are read on the page's OWN first-parent history (`pageOwnHistories` in `git-dates.ts`: one `git log --first-parent --name-status -M` over the wiki subtree, every commit that touched the file, sweeps and `[stale-check] ` commits included, a rename followed back to its old path, an add ending it), each the blob after one own commit: start, the newest dated before `now − CHANGED_WINDOW_MS` (so a sweep before it counts; a commit exactly at the start is inside the window); «now», the newest at or before «now» (so a later sweep can UNDO a change: the kode-wiki 8371 plan, a 2-file `[lint] fix` rolled back by a 26-file sweep); touch, the newest own commit in `index.gitTouches` at or before «now» (no sweep, no Stale check fix commit, D29: a commit after the page's last real edit never makes a change). Other files' commits never change this page's text, so neither their dates nor their positions can hide or invent its change (fix round 1 mixed repo-wide position with author dates and lost two real edits, fix round 2). A page whose own commits are out of date order across the start or across «now» (one dated on one side sits below one dated on the other, `ownOrderAgreesAt`) keeps today's rule: no one commit is its text there. An order break elsewhere in its history does not. One `cat-file --batch` reads every candidate's three blobs, cached per index and «now» (`netChangeCache`). `isChangedNet` is the one rule `pageStaleFacts`, `changedPageOf` and `stalePageReport` read; `pageLastChange` (Check's commit window) stays off the round. Kept on today's rule: a dirty page, a page with no touch in the window (the change came from a worked write), an unreadable touch blob, any failed or timed-out read. A page with no own commit before the start (created in the window, or renamed in from outside the wiki) is `created` ⇒ changed. `pageNetChange` returns both texts when the change counts, for the STALE tab's net diff. Page dates (`gitTouchedMs`, recency) do not read it. Measured 2026-12-10 on the kode-wiki: changed pages 70 → 56, To check 42 → 24, all 14 flips a `[lint] fix` link and its rollback.
- **Buckets (D5), lazy:** `linkingBuckets` reads a changed page's backlinks (reserved pages left out) and caches the answer per index (a `WeakMap`; a rebuild starts empty). History first, whatever the dates; Changed since (changed after the page did); then, only when older than the page by more than 2 days: Pointers (every passage in frontmatter, under a Sources/See also/Related/References/Kilder/Se også/Relatert/Relaterte/Lenker heading (a prefix word; indented up to 3 spaces; a deeper subheading keeps it, a same-or-higher heading ends it), or a bare `- [[x]]` item with ≤ 30 characters after it), To check (a passage outside frontmatter with a status word, a date `D.M`/`DD.MM.YYYY`/ISO (`D.M` per `hasDateDM`, enumerated against an oracle in `stale.test.ts`. D and M are 1–2 digit numbers, and a `D.M` is a date when all hold: (1) 1 ≤ D ≤ 31 and 1 ≤ M ≤ 12. (2) `D.M.YYYY` is always a date, whatever precedes it; checked first. (3) Not followed by another digit, by `.digit` other than the year form, by `%`, `+` or `×`, by a unit word after a space (`DM_UNITS`: %, ×, x, ms, s, sek, sec, min, minutter, minutes, h, t, timer, hours, kB, KB, MB, GB, TB, k, oz, px, pt, em, rem; case-sensitive, with a word edge), by a range to a unit (`9.5–10.6 min`), or by a letter directly; a hyphen plus a letter (`-sakene`) excludes it only when D or M has one digit; a trailing `.` then space or end (`1.11.`) is fine. (4) Not glued to a letter, digit or `.` (`v1.2`, `sedVer4.4`, `1.2.3`, `D.2.1`) or to a letter plus hyphen (`GPT‑5.6`), and not one space after a version word — version, versjon, ver, v, section, seksjon, kapittel, kap., art., artikkel — matched case-insensitively as whole words only («over», «server», «Oliver», «however» are no version words). (5) A version, not a date, only when D and M both have one digit AND it follows one space after a word that starts with a capital or is capitals and digits with at least one capital (`Opus 4.6`, `CDM 4.4`, `Gemini 2.5`, `Bun 1.3`, `S4 2.1`); a two-digit D or M there is a date (`Rune 24.9`, `NAV 23.10`), and so is a word that starts lowercase (`macOS 2.3`, `iPhone 1.2`). Accepted losses: `bun 1.3`, `python 3.12`, `Node 22.12`, `§4.1`, `check 8.2` and `sedVer 4.4` read as dates, `Mandag 4.6` and `8.09-sakene` as no date), a PR `#NN…`/`PR N`, or an «N of M» count, links and code blanked first), else Mentions. A page inside the 2-day margin, or with every passage on an exempt line, is a Mention.
- **Moved with (D10):** `movedWith` groups `index.gitTouches` (the walk's non-sweep touches with their hashes, `touchCommits`) by commit: pages that shared a commit with this one in 28 days, most shared first, at most 10, reserved pages left out. Rides `/api/wiki/page` as `movedWith` (rows plus `movedN`), drawn by `wiki-moved-with.ts` through `connItemHtml` (culled pages marked) in Connections after Links to; «now» is `index.scannedAt`, as on the stale route; no git call per request. `linksTo` reads a passage's links with the backlink graph's own `extractWikilinks`/`extractMarkdownLinks` + `resolveMarkdownTargets`.
- **Route:** `GET /api/wiki/stale?wiki=&page=&asOf=` (tool half, so nais drops it; role `user` is denied by default; a read-only GET in `side-effecting-gets.test.ts`). With `page`: its hits, `changed`, `buckets` (null when not changed) and `movedWith`. Without: the summary (D31) — every changed page and every page with a hit, with `staleLines` and `toCheck` (D26). `session=<id>` answers the pages that session wrote (8 days), always from a refresh of the work-sessions memo that started after the request arrived — an older in-flight refresh is waited out, not joined — for at most 8 s (`SESSION_REFRESH_TIMEOUT_MS`; then the newest memo and `refreshTimedOut`); a refresh that failed in the last 30 s is not retried. A ledger row with no provider matches on its bare id. Every answer carries `readonly`, the 404/400/503 refusals included (an unknown wiki has no root, so only `"instance"` or `false`): `"instance"` (`MUNINN_WIKI_READONLY`), else `"root"` (the wiki's root in `WIKI_READONLY_ROOTS`), else `false`. `asOf=YYYY-MM-DD` is the end of that UTC day; an ISO instant must carry its zone (`Z`, `±HH:MM`, `±HHMM`), digits must be 13 with a leading 1–9 (epoch ms, 2001-09-09 to 2286-11-20), a day off the calendar is refused — each a 400.
- **Script (D23, D13):** `bun --no-env-file scripts/wiki-stale.ts --wiki <name> [--pages …] [--session <id>] [--as-of …] [--check [--send]]`, an HTTP client of the running muninn (`--base-url`, `WIKI_STALE_MUNINN_URL`, default 3010). Exits 0 always. An answer that is not JSON is «unexpected answer (not JSON) from <url>»; one whose fields the printers read have the wrong type is one «unexpected answer» line for that page, and the run goes on to the next page. `--check` runs Check (model half, below); a readonly instance adds «check unavailable: readonly instance», a readonly wiki root on a writable instance «… readonly wiki». The summary prints, per group, the rows with a stale line or a page to check, then one «+ N pages with nothing stale» line; `--json` keeps every row. The run's first report sends `refresh=1` (each GET until one is answered): the route then rebuilds the index (`getWikiIndex({ refresh: true })`) instead of serving the 5-minute cache, so a report right after a session's edits judges the new text; the rest of the run reads that index. Measured 2026-10-28 on `git clone --local` copies, in-process: a rebuild costs ~1.05 s on mimir (629 pages) and ~0.56 s on the kode-wiki (475), so not every request asks. The reader never sends it. `POST /api/wiki/stale/check` (and the other model-half POSTs through `staleRequest`) take `refresh: true`/`"1"` in the body or `?refresh=1` the same way; tool half only, so the read slice's refresh throttle does not apply.

Measured 2026-10-27 with `asOf` 2026-10-25: hits mimir 6 (3 real), kode-wiki 5 (2 real, 3 not a status claim); kode `repos/melosys-e2e-tests.md` 36 linking pages — To check 3, Mentions 8, Pointers 7, History 18, Changed since 0. Acceptance: `stale.test.ts`, `wiki-stale-routes.test.ts`, `scripts/wiki-stale.test.ts`.

## Stale check — model half (`stale-confirm.ts`, `wiki_stale_verdicts`, the STALE tab)

PR 2a of plan `muninn-wiki-drift-check`: the verdicts the free half (above) cannot give. A status-line hit shows in the reader only once one model call confirms it (D11); linking pages are checked only on request (D6).

- **Keys (D7, D22)** hash the verdict's validity inputs only; everything else the prompt carries is evidence and stays out of the key (the round-3 class check: round 2 keyed passages on the commit subjects, so every `sessions:` stamp and every daily-committer commit reset reader verdicts, and the CLI's `--as-of` Check and the tab's GET shared 0 of 3 keys on kode `repos/melosys-e2e-tests.md`). A status-line confirmation: sha256 over `status-line/v3`, the page, the hit's text (the window the model saw), its status words (`said`), the target plan, its `plan_status` (`hit.now`) and its own title — not its `status_note` or `description`, and no line number, so a shifted line keeps its verdict. A passage verdict: `passage/v4`, the linking page, its claim passages joined in line order (`linkingPassage`; one verdict per To-check page), the changed page, its content hash (`changedPageContentHash`: body, `plan_status`, `status_note` — so a provenance stamp or `updated:` resets nothing) and its own title, and the other plans the passage links to with their `plan_status` (`otherPlansIn`) — not the changed page's `description`, not the other plans' `status_note`, not the commit subjects and not `asOf`. So «Still true» holds until the changed page's content or the passage changes (D7), a Check under any `asOf` and the GET without it share a key, and editing a `description` or another plan's `status_note` resets nothing. Both keys read the target's own title (`meta.title`), never `displayTitle`: that label comes from stem collisions with other pages, so adding a same-stem page anywhere would reset every key on the target (fix round 2). Build keys through `statusLineVerdictKey` / `passageVerdictKey`, synchronous and read from the index, so the GET runs no `git log`; Check reads the commit subjects (`commitsFor`, one `git log` per request through a `SubjectsMemo`) for the prompt only. Rows under `status-line/v2` and `passage/v3` are orphans: the 90-day cleanup removes the model rows, and reader rows under the old tags stay (the cleanup never ages out a reader row). `asOf` scopes only Check's 14-day window (which linking pages are To check), never its prompt: the commit subjects run from the linking page's current last change (as the GET without `asOf` reads it, not the stepped-back one the buckets carry under `asOf`) up to now, so a Check with and without `asOf` sends one prompt for one passage and sharing the key is sound (PR 2b; PR 2a cut the subjects at `asOf` and stored the verdict under today's key). `e2e/wiki-stale-tab.spec.ts` spells the status-line formula out from outside the server.
- **A hit's text (A1)** is the trimmed line when it fits 360 characters, else a window around the segment (`hitWindow`): the link and the status word nearest it always inside, `…` at a cut end, ` … ` between a link piece and a words piece when they lie further apart than the cap. Never a head cut. **A passage line's text (A17)** is the same window around the link to the changed page (`linkSpanTo`, which reads the line's links with `lineLinks`: `WIKILINK_RE` and `store.ts`'s markdown link match on the code-masked line, the grammar `linksTo` reads, so a link whose text holds inline code is found and the link to the changed page wins over the line's first link) and the claim token (`passageClaimSpan`), in either order; a line with no claim keeps the window on its link. Measured 2026-10-27 at `asOf` 2026-10-25: of the 54 claim lines on kode To-check pages (32 past 360 characters), the head cut hid the link on 16; the window hides it on 0, and every `…`-separated piece is verbatim from its line. Fix round 2 (2026-10-28): every passage line on To-check pages, asOf 2026-10-25 and none (kode 101 and 77 lines, mimir 23 and 23), holds its link; over every line of both wikis, `lineLinks` finds the link for each of 8 039 (line, linked page) pairs, where the round-1 regex missed 194 (mimir `overview.md:15` among them).
- **Storage:** `wiki_stale_verdicts` (migration 085), unique on `(wiki, kind, key_hash)`, written by upsert (`src/db/wiki-stale-verdicts.ts`); kinds `status-line`, `passage` and PR 3's `fixed` (written by Apply and a Stale check Accept, «Stale check — the fix paths»); verdicts `stale`, `unsure`, `true`, `not-status`, `fixed`; `checked_by` is `model:<bot>` or `reader`. A reader's verdict holds until its key changes (A5, D7): a model write on a reader row's key is a no-op that returns the reader's row (the SQL `ON CONFLICT … WHERE`, mirrored by `memoryStaleVerdictStore`), and Check streams the stored row, so a click during a call wins. Model rows leave after 90 days in `retention-cleanup`; reader rows are never aged out (one row per click, and a dead key is never read). The routes read it through a store seam (`staleVerdictStore`, `__setStaleVerdictStoreForTest`), so the route tests need no database.
- **The call (D17):** `resolveWikiSynthesisBot` then `callHaikuWithFallback` with the bot's connector and `haikuBackend`, tool-less (`routedStaleModel`). Input: the passage, the linked page's `plan_status`/`status_note`/`description`, the subjects of its commits authored after a lower bound, up to now, whatever `asOf` says — for Check's passage call, the linking page's current last change as the GET without `asOf` reads it (D29: newest of its worked write, its newest edit commit and, while it has uncommitted body edits, its mtime; `currentLastChangeOf`), and for a status-line call the page's newest commit, else its worked write (`page.gitTouchedMs ?? page.workedMs` in `statusLineCallInput`; its uncommitted edits move no bound) — (one `git log -- <page>`, 5 s; the filter is on `%at` because `--since` reads the committer date), and for a passage the other plans it links to with their status. An uncommitted change says so instead of listing subjects. Wiki text in the prompt is defanged: a run of three `<`/`>` becomes `‹`/`›`, so no wiki text closes or forges the `<<<`/`>>>` passage fence, and one-line fields (title, notes, commit subjects) have their line breaks folded. The prompt lets `new` restate only facts stated in it, and makes `new` equal `home` when the inputs do not say the current fact. Output is validated strictly (`parseStaleAnswer`): an answer with no known verdict throws `StaleAnswerUnreadableError` (A4), so it is a failed call (an `error` on Check's stream, an error in the loop) and nothing is cached; the model's own `unsure` is a verdict and is cached. One repair runs first (`repairDanglingKey`): an object cut after a key's opening quote (`…,"`), the shape measured on kode `repos/melosys-e2e-tests.md:128`, loses the dangling key. An edit survives only on `stale` and only when its `old` text occurs exactly once across the passage's source pieces (its `\n`-joined rows, each cut at a window's `…` and trimmed next to it as placement cuts them, `windowPieces`) — the rule the prompt states, which also tells the model that `…` marks a cut or a gap and never goes into `old` — so it never spans a join; it neither cuts into nor lies inside a link on its piece; and `new` passes placement's own rule, `staleEditOnLine` in `stale-fix.ts`, on the row's FULL file line (`sourceLines`, read by both call sites: `statusLineCallInput` and Check), with the page (its `.mdx` rules) and the page's content (`sourceFile`, so a front-matter line is checked against the YAML). One source of truth: an edit Apply, Send or Accept would refuse is dropped at parse time, never stored as a draft the STALE tab offers. `new` is one line of at most 400 characters (`EDIT_TEXT_CAP`). `home`, the point-to-the-home variant (D8), is kept only when it passes the same rule as the `home` variant — it holds every link `old` holds as written (the whole `[[…]]`, `[text](url)` or `[…]` source span, alias, anchor, title and embed `!` included), as often, and adds none; a link inside inline code is no link.
- **The deadline.** `callHaikuWithFallback` passes `timeoutMs` to the backend attempt AND to the CLI fallback, so one call could take twice it. `HaikuRouterOptions.deadlineAt` bounds the whole call: a backend attempt gets `min(timeoutMs, half the time left)`, enforced by an abort signal (the Anthropic SDK stops its retries on it) and a race, so a hung backend or its SDK retries cannot eat the fallback's half; the CLI gets `min(timeoutMs, deadlineAt − now)`, which is the whole time when no backend ran (a CLI-only bot, a backend with no credentials), and throws instead of starting past it. `routedStaleModel` passes the whole time left as `timeoutMs` and races the await against `deadlineAt`. Callers that pass no `deadlineAt` are unchanged.
- **The confirm loop (D16):** `startStaleConfirmLoop` in `src/index.ts` beside the retention cleanup, stopped beside it on shutdown; on only with `SCHEDULER_ENABLED`, a writable instance, a profile other than `nais` and a wiki in `WIKI_STALE_CONFIRM_WIKIS` it can cover: registered, a writable root, a routing bot. Each name it cannot cover logs one warning at start and is left out (A13). Stop aborts the run in flight: no rebuild, call input, call or write starts after it, its pending await rejects, and shutdown waits at most 5 s for the run and the verdict writes its bound abandoned before the pool closes; a model call already sent is not cancelled, and its answer is dropped; a verdict write already sent is waited for and counted. Every start and stop bumps a generation, so a run that ends after a restart schedules nothing (A8). First run 60 s after boot, then 5 min after each run ENDS (a `setTimeout` chain, so runs never overlap). Per wiki: skip a readonly root, rebuild the index once (`refresh: true`, at most 60 s, `CONFIRM_REBUILD_MAX_MS`), skip a wiki with no `plan_status` page, resolve the bot, confirm the hits with no row. Wikis whose rebuild last failed (timed out or threw) rebuild last, oldest failure first, so one hung wiki costs each run one 60 s rebuild after the others (fix round 2). The hits of all wikis form one queue after the rebuilds: hits whose call never failed first, in index order, then failed ones, oldest failure first. A key that failed twice in a row (an unreadable answer or a failed call) sits out a backoff before its next call: 10 min after the 2nd failure, doubling per failure to a 6 h cap (`confirmBackoffMs`; an in-process map, dropped a day after the last failure; a success clears it), so an answer that is unreadable every time costs 1 call on each of runs 1, 2, 4 and 8 of 10, not 10. Failing hits never take a never-failed hit's place in the queue, but hung calls ahead of it still delay it: a run starts at least ⌈(180 s − R) / 65 s⌉ calls, R being its rebuild time (each call ahead takes at most 60 s for the model plus up to 5 s for its `git log`), so 3 with fast rebuilds and 2 with one wiki's rebuild hung. Identical hit lines on one page share a key (F68), and a shared key is bought once: the first line queues the call, every later line of that key counts as `deduped`, and the verdict confirms them all. Per wiki the trace row's counts add up, `hits = cached + backoff + calls + left + deduped` (calls and left count keys, a key being its first line), and `stale` counts hit lines confirmed stale, a shared key's lines included. At most 20 calls a run, failed ones included, none started after 3 min, each call's deadline at most 60 s out (`CONFIRM_CALL_MAX_MS`) and never past the run's 4 min. The rebuilds, the verdict reads and writes and the calls all race one 4-minute timer, so a run returns within 4 min whatever hangs (measured: a 3 s budget returned at 3 003 ms). A failed call writes nothing, so a later run retries it. One trace (`wiki_stale_confirm`) per run that sent a call or hit an error, finished on every way out, a run whose only calls stop cut included (`stopped` on the span) — a run with nothing new writes none, so `/traces` does not gain 288 empty rows a day.
- **Routes** (tool half, so nais drops them; role `user` is denied by default; JSON only — `write-route-json-gate.test.ts` probes the 415):
  - `GET /api/wiki/stale` now carries each hit's `confirmation` (a verdict, or `"unconfirmed"`), `staleLines` (confirmed stale only, D26) on the page answer, each To-check linking page's cached `verdict`, and on the summary `staleLines` per row and in `totals` as confirmed hits, beside `hits` (the free count). A verdict read that fails answers `verdicts: "unavailable"` with every hit unconfirmed, never a 5xx.
  - `POST /api/wiki/stale/check {wiki, page, asOf?}`: refuses on a readonly instance (`readonlyRefusal`) and a readonly root (`egressRefusal`), a non-JSON body, an unknown wiki or page, a bad `asOf` — all as JSON before the stream. Then SSE: `start {toCheck, cached, toCall, left}`, one `verdict` (cached ones first, `cached: true`) or `error` per page, `done {calls, joined, verdicts, errors, left}`; `app_error` when the page is not a changed page. At most 10 calls a request (`CHECK_MAX_CALLS`), 3 in flight, a 4-minute budget counted from the request's arrival, so the index and the buckets spend it too (A11). A call another Check has in flight for the same (wiki, kind, key) is joined, not bought again (`joined`, A9), and a client that disconnects starts no new call (one in flight finishes and is stored). Bun cuts a response at the server's 255 s `idleTimeout` however often it writes (measured on Bun 1.3.10: `idleTimeout: 1` with a write every 200 ms cut the stream at 4 s), so the route turns the timer off for the request (`server.timeout(req, 0)`) and ends the stream itself 15 s past the budget (`CHECK_STREAM_GRACE_MS`) with `app_error` `CHECK_TIMED_OUT`, whatever its calls are doing. A `: heartbeat` comment every 30 s (`CHECK_HEARTBEAT_MS`) is for a proxy's read timeout. A disconnect is seen through Hono's `onAbort`: its `write` swallows every error. `error` and `app_error` carry fixed text (`CHECK_CALL_FAILED`, `CHECK_ANSWER_UNREADABLE`, `CHECK_FAILED`); the raw error goes to the log. Check calls every page on every click, backoff or not, and a page whose call failed before gains «It failed N times in a row.» (`checkRepeatNote`; Check's own in-process failure map by flight key, cleared on success).
  - `POST /api/wiki/stale/verdict {wiki, page, kind, verdict: true|not-status, …}`: Still true / Not a status as a `reader` row. `kind: "status-line"` names the hit by `line` (+ `target`), `kind: "passage"` the changed `page` and its To-check `linking` page; the key is derived on the server from the page as it is now.
- **The STALE tab** (`wiki-stale-tab.ts`, pure; fetched and painted by `wiki-stale-controller.ts`, its buttons routed there by the shell's click delegate in `wiki-browser.ts`): an icon tab beside Connections, Ask and Explained (each named by its tooltip and an sr-only label), the badge «N · M» (confirmed stale lines · linking pages to check). Confirmed stale hits only, with reason, Draft fix (old → new and the point-to-the-home variant, each with Apply and Send to Gardener since PR 3) and Still true / Not a status; the five buckets with To check open, its verdicts and a Check button whose progress streams. A Check belongs to the page it started on: leaving that page aborts its stream (`abortStaleCheck`), and a stream that is not the open page's current run paints nothing (A9). Hidden on the read slice (`WIKI_READ_SLICE_HIDDEN_SELECTOR`) and on a read-only INSTANCE (`WIKI_READONLY_INSTANCE_HIDDEN_SELECTOR` under the `wiki-readonly-instance` body class, D25); on a read-only ROOT the tab stays, Check is dimmed as egress and the verdict buttons as writes.
- **Script:** `scripts/wiki-stale.ts --check` posts the check route for each changed page among `--pages`/`--session` and prints each verdict as its event arrives (every line is written as it is made, A10). The free reports share one 25 s budget (`RUN_DEADLINE_MS`, only their own time counts), and each page's Check has its own 5 min bound (`CHECK_PAGE_DEADLINE_MS`: the route's 4 plus a margin), so a slow Check never starves the next page; a handoff waits at most 25 s plus 5 min per changed page. `verdicts: "unavailable"` prints «stale status lines: unknown — the verdict store is unavailable», never 0. `--json` writes one JSON object per line, no blank lines. Each hit line is tagged `[stale: …]`, `[unconfirmed]`, `[still true]` or `[not a status]`.
- **Handoff mode** (`scripts/wiki-stale-handoff.ts`, PR 5): `wiki-stale.ts --handoff --pages <abs path>… [--session <id>] [--wiki <name>] [--main <dir>]`, then the same with `--check` after the session commits its own fixes. checkpoint-handoff's Stale step in two calls. Pages are absolute (a relative one is a `skipped … — not an absolute path` line); git maps each to its wiki-relative path and its repo's main checkout (`--git-common-dir`), and the wiki's name is that checkout's folder name unless `--wiki` names it. The gate pulls (`git fetch` of `<remote> <default>` unlocked, then `git merge --ff-only` under the cross-process write lock `.wiki-write.lock` of the checkout and of every registered wiki root inside it (`lockRootsFor`: jarvis's wiki is `data/wiki` inside its repo, where muninn's page write locks), taken in sorted realpath order and released together, held for the fast-forward only and never across the fetch, and released from the exit path on SIGINT/SIGTERM/SIGHUP too; a lock held past its wait is a note, the checkout as last pulled) only on the default branch (`<remote>/HEAD`, else `main`, else `master`), never stashes, resets or switches; offline and a remote without the branch are notes, not skips; each page is committed / uncommitted / carried / NOT carried / deleted (not a page to Check, never asked for) / missing, and the gate prints a fix path in text, never a git command to paste (Rune, 29.10): each page not ready by checkout with its state, a note when the main checkout holds uncommitted edits, then one by-hand line (carry your commits into the main checkout, commit only your own edits, push the default branch when there is a remote, rerun), or a push line when the default branch is ahead of its remote and nothing needs a carry; a main checkout off the default branch and a refused pull keep their worktree commands. The first call prints the free report and «fix by hand»: the hits and To-check pages on the session's own pages only; nothing is saved between the calls. The second reads the reports unprinted, runs Check on every changed page whose To-check verdicts are all cached plus the ones that spend model calls while there are at most 3 (`COSTED_PAGE_CAP`), sends, and prints the run's bound and one `Stale: <wiki> — …` line per wiki: what is open now, never a count of what was fixed. It covers every session page (`--pages` and the work memo's, `StaleLedger.sessionPages`) and every To-check page with an open outcome, one entry each from one precedence: checkout-wide gate skip, gate state to act on, no report (its reason), Check skipped, own item, To-check verdict. «nothing stale on the changed pages» only when nothing is open, a report was read and no wide skip held; a memo muninn did not answer is `session <id>'s pages not known (…)`. The line is built from `StaleLedger` (`runWikiStale`'s `ledger` dep), so every report, verdict and send that completed before a failure counts. git runs through `gitRunner`: no shell, a bound per call (fetch 30 s, others 10 s; past the bound SIGTERM, then SIGKILL after 1 s, plus 0.5 s for the pipes), `GIT_TERMINAL_PROMPT=0` and ssh in batch mode. The locked section is bounded tighter: from before the first lock is taken, `rev-parse HEAD`, the overwrite check's `git status` and `git merge --ff-only` share `LOCKED_SECTION_MS` (8 s, the locks' 10 s stale window less a 2 s margin), each call's bound being what is left less those 1.5 s of kill grace, so no writer takes the gate's lock over as stale while git still writes the checkout; the commit count runs after the release. Before any lock the gate resolves `<remote>/<default>` to one sha T, classifies HEAD H against it and measures a fast-forward; under the locks it re-checks HEAD and does git's own «would be overwritten» check itself, so git is never stopped half-way over a user's files; a fast-forward stopped at its bound anyway is listed, never undone automatically (the F13 class check removed round 2's byte-proven take-back, which deleted an empty or prefix user file and restored files deleted on purpose). Every skip below starts «git pull --ff-only», so it keeps the pull-failure fix path (a worktree); the notes are not skips.

  | row | state | test | outcome |
  |---|---|---|---|
  | A | unborn HEAD, or T/H unreadable | `rev-parse --verify -q` fails | skip «git pull --ff-only not tried (could not measure the fast-forward to origin/main: …); pull <checkout> by hand: git -C <checkout> pull --ff-only origin main» |
  | A | up to date | H == T | no lock, no merge; note «up to date with origin/main» |
  | A | ahead (unpushed commits) | T is an ancestor of H | no lock, no merge, never a size skip; note «ahead of origin/main, nothing to pull» |
  | A | diverged | neither is an ancestor of the other | no merge; skip «git pull --ff-only not tried (HEAD and origin/main have diverged, so there is no fast-forward); reconcile <checkout> with origin/main by hand» |
  | A | fast-forward over `FF_MAX` (5 000 paths or 100 MB; measured 20 000 files in 1.7 s) | H is an ancestor of T; `git diff-tree -r H T`, blob sizes from `ls-tree -l T` | no merge; skip «git pull --ff-only not tried (the fast-forward to origin/main touches N files, over 5000 / writes N MB, over 100 MB, too big to finish inside the wiki write lock's 10 s stale window); pull <checkout> by hand: …» |
  | B | lock held past its wait | | note «fetched origin/main, but the wiki write lock is held (…); the main checkout is as last pulled» |
  | B | HEAD moved since the measure | `rev-parse HEAD` ≠ H under the locks | no merge; note «fetched origin/main, but HEAD moved while the fast-forward was measured; …» |
  | B | the check cannot finish in the section | `git status --porcelain=v1 -z --no-renames --untracked-files=no` times out or fails, or no time is left | no merge; skip «git pull --ff-only not tried (could not check the checkout in time for files the fast-forward to origin/main would overwrite: …); pull <checkout> by hand: …» |
  | B | git would refuse | a path T adds has anything on disk (untracked, ignored, staged) or a file where it needs a folder; a tracked path T changes or deletes is dirty in the index or working tree | no merge; skip «git pull --ff-only not tried (git would refuse: <first 5 paths> hold uncommitted edits or files of your own where the fast-forward to origin/main writes); commit, move or remove them, then pull <checkout> by hand: …» |
  | B | lock waits and the check used the section | no time left for the merge | note «… left no time to fast-forward inside their stale window; the main checkout is as last pulled» |
  | B | clean | | `git merge --ff-only T` (the sha, never the ref, which a sync loop's unlocked fetch can move); note «pulled N commit(s) from origin/main» |
  | C | stopped, HEAD now T | | the merge finished as it was stopped: the pulled note |
  | C | stopped, HEAD neither H nor T | read after the release, and again under the locks taken a second time | nothing listed, nothing touched; skip «git pull --ff-only timed out (…); git was stopped part-way, and HEAD moved to <sha> since (another writer), so nothing is listed: run `git status` in <checkout> first, put back what it shows by hand, then pull it by hand: …» |
  | C | stopped, index file changed or `index.lock` left | | the same, «… and it may have changed the index, so nothing is listed: …» |
  | C | stopped, second lock hold refused or its status cannot finish | | the same, naming the lock or the status |
  | C | stopped, nothing written | | skip «… git was stopped before it wrote a file, so <checkout> is as last pulled; pull it by hand: …» |
  | C | stopped, files written | paths T adds that are on disk now (B proved them free) ∪ tracked paths T changes that are modified now (B proved them clean) | nothing deleted or restored; the lists go NUL-separated to `.git/muninn-stopped-ff-untracked` and `.git/muninn-stopped-ff-modified` (an earlier run's lists are removed first); skip «… git was stopped part-way, and nothing was deleted or restored: it had added U untracked file(s) (listed in …) and changed M tracked file(s) (listed in …). Undo them with: cd <checkout> && xargs -0 rm -f -- < <untracked list>; git -C <checkout> --literal-pathspecs restore --source=HEAD --worktree --pathspec-from-file=<modified list> --pathspec-file-nul; then pull it by hand: …» (`git clean` takes no `--pathspec-from-file`; both commands are run by the tests on paths with spaces, a quote, glob characters, a leading dash and non-ASCII) |

  Exits 0; every outcome ends in a `Stale:` line. Acceptance: `scripts/wiki-stale-handoff.test.ts` (temp repos: bare remote + clone, no remote, `master`, detached HEAD, worktree, deleted page).

Measured 2026-10-27 through the real routing (mimir → jarvis, `haikuBackend: anthropic`; kode-wiki → melosys, copilot), no DB writes: status-line confirmation agreed with the hand labels on 10 of 11 hits (91 %, the miss `plans/huginn-capra-notion-tail.mdx:15` read as stale), 2.4–8.2 s a call. Passage verdicts on the 3 To-check pages of kode `repos/melosys-e2e-tests.md` at `asOf` 2026-10-25, after one prompt revision (commit subjects bounded by `asOf`; the passage's other plans with their status — the measurement ran on that bounded prompt, and the shipped prompt no longer bounds the subjects by `asOf`, PR 2b): `repos/melosys-api.md` stale and `repos/melosys-console.md` stale (both as hand-labelled), `plans/2026-09-04-melosys-console-e2e-oversikt.mdx` true (hand: unsure). Acceptance: `stale-confirm.test.ts`, `wiki-stale-check-routes.test.ts`, `src/db/wiki-stale-verdicts.test.ts`, `wiki-stale-tab.test.ts`, `e2e/wiki-stale-tab.spec.ts`.

## Stale check — the counts everywhere (`wiki-stale-summary.ts`, `wiki-stale-marks.ts`)

PR 2b of plan `muninn-wiki-drift-check`: the STALE tab's two numbers (D26) on every other surface. Each surface reads one source, and every one says the tab's words (`staleCountsText`, `wiki-stale-tab.ts`).

- **Sources (D31).** The rail badge (`⚠ N · M` on the row's meta line, the words on hover) and the wiki home read the wiki-wide summary (`GET /api/wiki/stale` with no page); the article pill reads the open page's report, the one the tab renders. On the open page the rail takes the report's counts over the summary's row (`staleRailCounts`), so the rail, the pill and the tab never disagree there, even when the summary is older. The summary is fetched at boot, on each listing adopt, on each home render, and after a reader verdict or a Check, so a page's row is current once the reader leaves it. A summary or a report repaints the rail only when a badge would change (`adoptStaleSummaryCounts`, `staleRailPainted`): `e2e/wiki-refresh.spec.ts` pins one row render per navigation. Measured 2026-10-28 in process: the summary on a freshly built index 38 ms on kode-wiki (49 rows), 16 ms on mimir (44 rows), median of 7; warm 1.4–1.5 ms; the index build itself 549 and 1 062 ms. The summary and the page route agreed on all 49 kode and 44 mimir rows (54 and 49 at `asOf` 2026-10-25).
- **Navigation.** The pill and the marks paint only from the report for the page on screen (`staleFor === currentRelPath`, `paintStaleSurfaces`): a page whose report is in flight shows no pill and no marks, and a report for a page the reader left is dropped by `loadStale`'s own guard. The summary has its own sequence number, so an older summary answering late is dropped.
- **Verdict store down (F11).** One rule, `staleLinesUnknown` (`wiki-stale-tab.ts`): the stale-line count is unknown when the report or summary says `verdicts: "unavailable"` AND there are status-line hits (the report's `hits`, a summary row's `hits`, the summary's `totals.hits`). With no hits the count is a true 0 whatever the store, and To-check pages do not change it. `staleCounts` and the summary's rows set `StalePageCounts.verdicts` by it, the totals when the wiki's hits or any row's are unknown, and every surface reads that flag through `staleCountsText`, `staleCountsToken` (`?·M`) and `staleCountsShown`: the pill (`data-stale-pill="?·M"`), the rail row («⚠ ? · M»), the home line's totals, the home tab's head and rows, the STALE tab's badge («? · M», never «Nothing stale») and its head (`data-stale-lines="?"`). So no surface shows the clean zero while another shows unknown. M has the same rule, `toCheckUnknown`: the `fixed` rows (D29) live in the verdict store too, so with the store down (or the fixed read failing) the route marks the page answer, each summary row with a To check and the summary itself `fixed: "unavailable"`, M is an upper bound that may still count pages fixed through the Stale check, and `StalePageCounts.fixed` makes every surface above show it as `?` (`N·?`, «linking pages to check unknown (at most M, verdicts unavailable)»; the CLI prints «at most M»). With nothing to check, 0 is exact. The STALE tab keeps its own note. Pinned by the table test in `wiki-stale-summary.test.ts`.
- **Marks (D21).** Placed in the browser over the rendered article, never in the source. For each confirmed hit (D11): every `a.wiki-link` to the target, the line it sits on (a list item, a table row — one source line, so the cells after the link's cell count — a block, or a newline-separated line of bare text: the reader emits no `<p>`), the first status word of a kind in `said` between the link and the next wikilink, read with the server's own table (`src/wiki/status-words.ts`), inline code and struck text holding no word. A cell edge reads as ` | `, as in the row's source the server read, so a phrase never spans two cells (`| open | PR |` is no «open PR», `| not | merged |` is a plain shipped word); an element edge inside one cell is no cell edge. The rendered text carries no line numbers, so each candidate line is scored against the hit's text (its words in order, links left out, `lineScore`), at least 0.8; on a score tie the line with the higher share of its own words in the hit wins (`compareFit`), so the exact line beats a longer one holding all its words. A hit whose text is a cut window (`…`, `hitWindow`) holds only part of its line, so fit decides nothing there (`compareScore`) and a score tie stays a tie. A mark lands only on a unique best line: a tie (two identical lines, or a cut window another line also holds) or a link two hits both claim gets no mark, and the tab still lists the hit. A frontmatter hit has no rendered line and places no mark. Measured on the real pages with every hit forced confirmed: kode `repos/melosys-e2e-tests.md` L124 and L128 (and L129, L132) each get one mark on «forslag» (L129 «merget», L132 «utkast») in its list item; mimir `plans/huginn-nais-vertex-pgvector.mdx` L164 (a table cell) and L225, and `projects/muninn/dashboard.md` L104, one each.
- **The home.** A line beside the Index card (not in it: that card hides on a wiki with no search collections) with the totals and a Show button, and a Stale tab beside Hubs, Timeline and Atlas listing each page with something stale. `view=stale` is a start tab (`wiki-home.ts`); where the tab is absent it lands on Hubs (`readSliceStartTab`'s `stale` flag).
- **Where it hides (D25).** None of it renders, and the summary is never fetched, where the STALE tab is absent: the read slice and a read-only instance (`staleTabAvailable`). `STALE_COUNT_SURFACES` (`wiki-readonly-client.ts`) joins both hide selectors as the CSS backstop. A read-only ROOT on a writable instance shows them, like the tab.
- **The ⧗ «in review» states** read Stale check proposals: «Stale check — the fix paths» below.
- **Open work, not the bucket (slice R, D35–D37).** `toCheck` keeps its meaning (the To check bucket, fixed pages out; `scripts/wiki-stale.ts` and the `--handoff` gate read it). Inside it, one rule (`staleOpenState`, `src/wiki/stale-open.ts`, shared by the route and the bundle): `true`/`not-status`/`fixed` is settled, `stale` is out of date, none or `unsure` is unchecked. The summary rows and totals carry `unchecked` and `outOfDate` (the route reads `passageVerdicts` per row, as the page branch does; `passages: "unavailable"` when they cannot be read). Every badge (tab, rail, home rows) counts stale lines + out of date + unchecked (`staleOpenToken`), «⚠» only for a stale line, an out-of-date page or an unknown count; all settled ⇒ no badge and no home row. Unknown verdicts or `fixed` rows make the open counts `?` (`openUnknown`), never «agree». The pill leads with the open number in words (`staleCountsText`): «⚠ N linking pages out of date · M unchecked», «M linking pages to check against the change on DD.MM», «K of M linking pages checked against …», and the settled form «M linking pages agree with the change on DD.MM» (quiet, no ✓ or ⚠, its title scoped to that change), which follows the wiki's language like the zero form; «0 stale status lines» never stands beside another count. The tab opens with «What changed on this page» (`change` on the page report, `src/wiki/stale-change.ts`: the commits in the window from the bounded `git log`, then the net diff from R1's `pageNetChange` texts, Myers-aligned, metadata keys and blank lines out, 12 lines a side; a note for a dirty page, a created one or no texts), then one recommendation (Run Check / Fix N pages / Read N passages / Done; fix round 1: a confirmed stale status line keeps it at Fix, `unsure` pages Check already read ask the reader to mark them since Check never re-reads a cached verdict, the bar counts only agree/out-of-date as checked, a verdict with no draft says edit by hand, and a read-only root or instance names no Check, verdict, Apply or Send), a meter, the open cards and a folded «Agree (N)». Passages show link labels, mark the link to this page and the dates the claim rule reads. The server computes them as segments on the FULL line (`passageSegments`, `src/wiki/stale-passage.ts`: the graph's link grammar resolved through the index, `dateSpans(claimMask(line))`), cut on the window's pieces (`hitWindowPieces`); a link a window edge or the ` … ` gap cuts is a `cut` chip, never self, with no date. Only the page report's claim passages carry `segments` (not the summary, Apply or the carry); `text` stays the verdict key's input. The tab only draws them: never re-parse a cut window in the browser (fix round 2 removed a copy that drifted from the rule four times). Measured 2026-12-10 in process on the real wikis, median of 3: the summary cold 319 → 372 ms on kode-wiki (56 rows), 186 → 271 ms on mimir (61 rows); warm 4 → 11 ms and 3 → 9 ms.

Acceptance: `wiki-stale-summary.test.ts`, `wiki-stale-tab.test.ts`, `wiki-stale-marks.test.ts`, `wiki-stale-marks-dom.test.ts`, `src/wiki/stale-change.test.ts`, `e2e/wiki-stale-counts.spec.ts`.

## Stale check — the fix paths (PR 3: `stale-fix.ts`, `stale-fix-verdicts.ts`, Apply, Send to Gardener)

PR 3 of plan `muninn-wiki-drift-check`: a drafted fix (D8) lands through the existing write paths (D9). Each Draft fix variant (Update the text, Point to the home) on the STALE tab carries **Apply** and **Send to Gardener**; a fix a live Stale check card holds shows «⧗ In review in the Gardener» instead.

- **Which fix (`resolveStaleFix`).** The client names the fix — `kind: "status-line"` by `target` (+ `line`, a hint), `kind: "passage"` by its `linking` page, `variant`, and `old` as the tab showed it — and the server reads the edit off the stored verdict under a key it derives from the page as it is now. A stored `old` that differs from the client's is 409 «The drafted fix changed since the tab loaded»; no stale verdict with an edit is 404; a `home` variant the verdict lacks is 409. A status-line fix writes the open page; a passage fix writes the linking page.
- **Placement (`placeStaleEdit`, the PR 2a class check's deferred rule).** Every path places the edit again on the LIVE bytes: Apply inside `writeWikiPage`'s transform (the per-wiki queue, a byte CAS), Accept in `checkBeforeWrite` (the queue, a CAS on the card's `baseHash`). Send's redraft places it on each page's current bytes OUTSIDE any queue and with no byte CAS: it writes no page, only a draft stamped with the `baseHash` of the bytes it read, so Accept's CAS refuses the card if the page moved since. A blank `old` is refused before any search. The windows are recomputed (`staleFixRows`: the passage's claim rows via `linkPassagesIn`, else every passage line; or the status-line candidates for the hit's target, one per line), never read from a cached bucket or a stored line, so a line shift lands on the right line. `old` must occur exactly once across the rows' pieces (split at `…`, each piece without the whitespace next to a `…`, which may be the ` … ` join's own space — so the one place `old` sits on the line is a place the model was shown); the row names the line; on that FULL line `old` must occur once and neither cut into nor lie inside a link of any kind (`lineLinkSpans`: wikilinks and markdown links, autolinks, bare URLs, reference links and definitions, any other `[…]`), a code span (`lineCodeSpanRanges`) or an HTML/MDX tag or comment (`lineTagSpans`); an element with both tags on the line (`lineElementSpans`) and emphasis (`lineEmphasisSpans`: `**`, `*`, `__`, `_`, `~~`) it may lie inside or hold whole, never hold one delimiter of. Every construct comes off the full line, never off `old` re-parsed, since two stray backticks in `old` can mask a live link. The replacement is one line of at most 400 characters and differs from `old`; on the edited line every link, code span and tag outside it stays as it was and none straddles its edge; inside it the links are exactly those `old` holds, as written, for both variants (`STALE_FIX_ADDS_LINK`, `STALE_FIX_DROPS_LINK`, `STALE_FIX_HOME_DROPS_LINK`); it holds no tag, comment or `<` that could open one (any `<` on an `.mdx` page) and, on an `.mdx` page, no `{`/`}` outside code; the line starts the same way (fence, heading, quote, list, rule, table, tag) and a table row keeps its `|` count; on a front-matter line the YAML parses before and after and converts (`toJS` throws on an unresolved alias such as `*nope`, which refuses), and a value holds the replacement verbatim (which also refuses a key added to a flow mapping: `b: landed, c: 1}` parses). CRLF stays on the line written. Refusals are fixed sentences (`STALE_FIX_*`). Placement is total: the line rules live in `staleEditOnLine`, which `parseStaleAnswer` runs too, and both it and `placeStaleEdit` turn any throw into `STALE_FIX_UNCHECKED`, so no check can 500 Apply or fail a whole Send.
- **Apply (`POST /api/wiki/stale/apply`).** One page write through `writeWikiPage`: the per-wiki queue, read → CAS on the raw bytes → place → write → `log.md` (`stale-check | <page title>`, «line N, stale after [[link]], fixed via the wiki reader's Stale check»), the index refresh, then the commit tail `[stale-check] apply: <page>` outside the section, then a second index rebuild AFTER the commit (the write's own refresh ran while the page was uncommitted, which the mtime rule reads as a change) — so the counts drop on the next read. It refuses a page a live grouped Gardener row of any kind holds (409, a write would stale that card) and answers 503 when the proposals cannot be read. A placement refusal is 409 `refused: true` and writes nothing. A page with uncommitted changes is 409 `dirty: true` «<page> has uncommitted edits — commit them first», checked inside the section after the CAS (`writeWikiPage`'s `proceed` hook, `pageHasUncommittedChanges`: one `git status --porcelain -- <page>`; a failed status refuses too); Accept's `checkBeforeWrite` refuses such a `stale-check` row as `collision`, so the card goes back to draft and the Accept can be retried once the edit is committed.
- **A fix commit is not a page change (D29).** `git-dates.ts` reads each commit's subject (`--format=%H %at%x09%s`) and skips one starting `[stale-check] ` (`STALE_CHECK_COMMIT_PREFIX`; Apply `[stale-check] apply: …`, Accept `[stale-check] fix: …`) as it skips a sweep: no update date, no touch, so no `gitTouchedMs`, no *Moved with* pair and no `asOf` step-back lands on it. A fix never makes its page a changed page, and a status-line fix leaves the changed page's own last change where it was, so the wiki-wide total drops by the pages fixed instead of moving them to new changed pages. Neither path records a worked write (`workedMs` is claude-usage's ledger of agent-session writes; a muninn route write is not in it). That is why the dirty refusal above exists: a hand edit committed under a fix subject would be hidden from the rule. If the commit tail fails (`committed: false`), the page stays uncommitted and counts as changed by its mtime until someone commits it — accepted. The skip also takes the fixed page out of the rail's *Recently updated* (it reads `gitTouchedMs`).
- **«fixed» verdicts (D29).** After an Apply or a Stale check Accept writes a linking page, `writeFixedVerdicts` upserts a `fixed` row (`checked_by: reader`, never aged out) on the NEW passage's key, on the index built after the write. `GET /api/wiki/stale` counts a To-check page whose current passage carries one out of To check (it moves to Changed since with verdict `fixed`), on the page answer and the summary alike (`fixedLinkingPages`; the summary computes keys only for changed pages with a linking page in the store's `fixed` page set, `StaleVerdictStore.pages`). Without it, an Apply commit that a later step re-dates or hides (measured in `wiki-stale-fix-routes.test.ts`: the Apply commit re-dated a month back) puts the page back in To check. A status-line fix writes no `fixed` row: a hit is not dated, so no sweep can bring it back. Check reads `fixed` rows too: a To-check page whose current passage carries one is neither counted nor called, as the GET counts it Changed since (`runStaleCheck`; pinned by «Check skips a To-check page whose current passage carries a fixed row» in `wiki-stale-check-routes.test.ts`). Since a fix commit dates nothing, the fixed linking page keeps its old last change and stays in the To-check bucket by date; the `fixed` row is what counts it out.
- **Verdicts carry across a fix (`snapshotPassageKeys`, `carryPassageVerdicts`).** A passage key holds the changed page's content hash, so a fix that rewrites a page P (a status-line fix on the changed page, a card row on a page that is itself a changed page) would orphan every verdict on P's linking passages: drafts, «kept as written», reader rows and `fixed` rows. Apply and a Stale check Accept therefore snapshot, before the write, P's linking pages' passage keys under P's old hash (the bytes the CAS holds; every backlinker, changed page or not, `linkingPassagesOf`), and after the commit, on the rebuilt index, copy each `passage` and `fixed` row from the old key to the new one where the linking passage itself is unchanged and the new key has no row of that kind yet, `checked_by` kept. A hand edit outside muninn still changes the keys (D22): only a fix is a non-substantive edit by definition.
- **Send to Gardener (`POST /api/wiki/stale/send`, D20).** A Stale check card (`src/gardener/stale-proposals.ts`, proposal kind `stale-check`, rules in `src/gardener/CLAUDE.md`). Refused on a wiki the Gardener does not list (no bot and no collections), so a card is never sent where no gate shows it.
- **`scripts/wiki-stale.ts --check --send`** (the handoff's plumbing, D12). After the last page's report, each `stale` verdict with a drafted edit on a To-check page outside the run's own pages (`--pages` ∪ `--session`, matched on the relPath the route answered for each, and on the ref as given: the path, the path without its extension as its `.md`/`.mdx`, a bare stem) is POSTed to the send route as JSON through `fetch` (`{wiki, page: <changed>, kind: "passage", linking, variant: "new", old: <edit.old exactly>, asOf?}`), so wiki text never reaches a shell. One line per stale To-check page: sent (group, card pages), refused (status and error), «yours — fix it by hand», «stale, no drafted edit — fix by hand»; `--json` one `{"event": "send", outcome}` line each. A non-JSON 404 (a muninn without the route) is said once and ends the sends; a readonly instance or root sends nothing, one notice. The sends share one 30 s bound (`SEND_DEADLINE_MS`), apart from the Checks' and the free reports' budgets. Acceptance: `scripts/wiki-stale.test.ts` (a stub server on a real port).
- **⧗ «in review» (D31).** The page answer carries `inReview: {fixes, groupKey, edits}` for the live Stale check card about that page; the summary carries `inReview` per row, adds a row for a page with fixes in review and nothing else, and `totals.inReview`; a proposals read that fails adds `inReview: "unavailable"` and no ⧗. The pill gains «⧗ N fixes in review» (`stalePillHtml`), the rail badge «⧗ K» after the counts or alone (`staleRailBadgeHtml`); the home is unchanged. Fixes count edits, not pages.
- **Where Apply and Send hide (D25).** They live in the STALE tab, so they are absent wherever it is (the read slice, a read-only instance); on a read-only ROOT they are dimmed and blocked as writes (`[data-stale-apply]`, `[data-stale-send]` in `WIKI_READONLY_BLOCKED_SELECTOR`), and both routes refuse there like Check.
- **Routes** are tool-half (nais drops them), JSON only (415), role `user` denied by default, behind the origin guard.

Acceptance: `stale-fix.test.ts`, `wiki-stale-fix-routes.test.ts`, `src/gardener/stale-proposals.test.ts`, `e2e/wiki-stale-fix.spec.ts`.

## Status date check (`status-date-check.ts`, `GET /api/wiki/claim-check`)

For one page: is its frontmatter `status_date` an older Europe/Oslo day than the newest merge among the PRs its `prs:` names? The answer is one verdict, `late`, `clear` or `notChecked` with a reason. No client reads it yet.

- **It never asks GitHub.** A request for the work map card's check (`checkWorkMapPrs`, `work-map/gh-check.ts`) answers the card as before and then starts a second flight (`askPagePrs`) for the `prs:` of every live plan page that the card does not ask for itself. The request does not wait for that flight, and while the card's own refresh outlasts its wait the flight is left for the next request. The route reads both caches through `cachedPrFacts`, the card's first. It starts no `gh`, so it is in `READ_ONLY_GETS`, not `SIDE_EFFECTING_GETS`; like any page route it reads the wiki's index, and building a cold index runs git.
- **The pages' `prs:` have a cache of their own** (`pagePrCaches`: states, failure records, hourly cap of 500), a second instance of the card's. So a slow or failing query for a page's PR, or the PRs it spent, never shows in the card's body: no `refreshing`, no `notChecked`, no row left unchecked. A wiki can ask up to 1,000 PRs an hour, 500 for each.
- **`not-asked`** means neither cache holds a state under an hour old for one of the page's PRs: the card has not been asked since muninn started, was asked more than an hour ago, the pages' flight has not ended yet, the cap cut the PR, or its query timed out. A wiki whose card never asks (no work map, a theme map, a read-only root, `WORK_MAP_GH_CHECK` off) answers `not-asked` for every live page with `prs:`. `auth` and `no-gh` are the failure record for the PR's repo in either cache (`sso` and `no-access` read as `auth`), with the repos listed; a record is read for an hour after its query failed, then that repo's unknown PRs read `not-asked`.
- **`prs:` is read as the index reads it** (`prsRefsOf`: `WikiPageMeta.prs`, each entry through `normalizePrRef`). So `no-prs` means no `prs:` the index could read: a block list, which `parseFrontmatter` drops, is `no-prs`. An entry that is no PR reference (`TBD`, a bare `#838`, a list with a trailing comment) makes the page `unreadable-prs`, unless a known merge already makes it `late`.
- **Only the card's pages.** A page `isLiveCheckPage` does not count as live is `not-live`: the card never asks for its `prs:`.
- **Order of answers:** `not-live`, then `no-prs` or `unreadable-prs`, then `no-status-date`, then the rule. A known merge on a later day is `late` even beside an unknown entry. A PR GitHub answered NOT_FOUND for is left out, and a page whose entries are all NOT_FOUND is `no-prs`.
- **Measured 2026-11-10 with recorded PR facts and a stubbed `gh`:** the card's own flight asks 211 PRs on mimir and 85 on melosys-kode-wiki, as on main; the pages' flight adds 86 and 12, in 8 and 5 more queries. The card's body is byte-identical to main's on both.
- **The line in the article head** (first-screen-claims P3, `src/dashboard/views/components/wiki-status-date.ts`). The reader asks the route each time it loads the Stale report for a page (a page view, and after a Check, a verdict or a fix), by the wiki's name, for `.md`/`.mdx` pages only, and shows one line in a slot of its own after the Stale check's pill (`#wikiStatusDate`, the element after `#wikiStalePill`): «⚠ status older than a merged PR (muninn#802, 04.11)», «status dated on or after its last merged PR (…)», «status date checked: no merged PR in prs:», or «status date not checked…» with the reason (`not-asked`, `auth`, `no-gh`, `unreadable-prs`, `no-status-date`). `late` says «a merged PR», not «its last»: a later merge is `late` whatever the page's other PRs are, also ones with no state on hand. The hover text has both dates, or why nothing was compared. There is no line for `no-prs`, `not-live`, a refused or failed request, a verdict or reason the client does not know, a `late` or `clear` answer whose merge lacks its PR or its day, or an answer the wording cannot read (the answer is unchecked JSON; one guard in `statusDatePillHtml` keeps a throw out of the paint of the pill, the marks and the rail row), and none on a read-only instance or the read slice, where neither slot is rendered. The line waits for the Stale report, read or failed, so it is not painted before the pill; after a failed report it shows with no pill. It has its own slot because painting it into the pill's slot rebuilt the pill's button: putting focus back scrolled the article to the top, and a press under way was lost (#840 fix round 2). Every line names the comparison, because «✓ nothing stale» was read as proof of the whole page (F15); for the same reason the pill's zero case is now «0 stale status lines · 0 linking pages to check» on every surface that reads `staleCountsText`. `makeStatusDateLoader` holds the open page's answer: another page forgets it at once, and a late answer for a page the reader left is dropped. `not-asked` stays until the report is loaded again; the line does not poll. Known gaps, landed as-is (#840 class check): the `auth` hover text says GitHub did not let `gh` read the repo, also for gh exit 4, where `gh` holds no login and GitHub was never asked; its fallback for an empty `repos` reads «prs::»; the `not-asked` hover text names the work map card's check also on a wiki where no card check runs, so nothing says the line will never fill there. On the 213 live plan pages of both wikis (PR facts recorded 2026-11-09): 157 no line, 44 on or after, 1 no merged PR, 10 late, 1 no `status_date`; the longest text is 80 characters.

#### Key mentions (`mentions.ts`, `key-kinds.ts`, `GET /api/wiki/mentions`), which reads the same caches

Where a literal key (3–80 characters, no control character) is mentioned in one wiki: `{key, kind, files, commits, log, prs, totalLines, totalFiles, totalsAtLeast, truncated}`. Discuss v2 PR 2 (mimir plan muninn-wiki-discuss-v2); the hover peek (D5) and the Trace view (D4, PR 6) read it. No model call.

- **The key is a fixed string, never a pattern.** `grepTracked` (fixed-string `git grep` over tracked files), `grepRootLog` (the same, on the root `log.md` alone) and `historyFor` (`git log -S`). Every read goes through `tracked-files.ts`; `mentions.ts` reads no file itself (a test scans its source). A `keys` pattern in `.wiki-reader.json` only classifies `kind`; it never gates a search, so a key no pattern knows is still searched (`kind: null`). **A classified key counts only where it stands whole** (`wholeKey`, `wholeKeyCount`: no Unicode letter or digit right before or after it; `_` and `-` do not continue a key, so `MEL-1_notes` and `MEL-1-fix` mention MEL-1): its lines, totals, log lines and so its PR refs are filtered from the fixed-string grep, and its commits come from `-G` with a C-locale ERE (a superset), each candidate's `-U0` patch then counted per file (`-S`'s rule: removed against added). Before this, `MEL-1` on melosys-kode-wiki read 877 lines in 82 files, 50 commits and MEL-1029036's PRs; after, 6 lines in 3 files, 3 commits, no PR (1.4 s against 0.55 s: `-G` diffs every commit). A free phrase stays a substring.
- **`kind`:** a Jira tracker's id when the key is `PROJECT-n` for one of the tracker's `projects`, else the first `keys: [{name, pattern}]` entry whose pattern matches the WHOLE key (anchored, compiled once with the `u` flag; at most 200 characters; a bad entry warns and is dropped). Trackers win, so a `keys` entry cannot rename a Jira key.
- **A pattern outside the key grammar is dropped** when the config is read (`grammarReason`), because the key comes from the request and the Trace view will run the patterns over page bodies. The grammar is safe by construction for an anchored match: a sequence of atoms, each a literal character (a metacharacter escaped), `\d`, or a class `[...]` of literal characters, ranges and `\d` with no negation; each optionally followed by `?`, `{m}` or `{m,n}` with m, n ≤ 32, and only the last by `+`, `*` or `{m,}`. No group, alternation, anchor, lookaround, backreference, other escape, flag, modifier group or lazy quantifier. One more rule, checked exactly on code-point ranges: an atom with a variable count shares no character with the atoms after it, up to and including the first that must match one, so a count given back fails at once and a match costs O(key × pattern). Without that rule eight `\d{0,32}` before an `x` took 49.9 s on an 80-character key. It replaced a heuristic screen (fix round 2) that sampled character overlap and still let ten `(?:ab)+` groups before an `x` (1.2 s on 80 characters), `(?i:(?:a|A)+)x` and `(?i:[a-z]+[A-Z]+x)` through. Kept: `MEL-\d+` (the kode-wiki's), `[A-Z]{2,10}-\d+`, `MELOSYS-\d+`. Anchored-safe is not scan-safe: an unanchored scan of a line tries every start, so the Trace view (PR 6) needs its own line-length bound.
- **`log`** is the matched lines of the root `log.md` from a grep of its own (`grepRootLog`, up to 500 lines), so the whole-wiki grep's 500-line cap, filled in git's path order, cannot leave it empty: before this, MELOSYS on melosys-kode-wiki had 393 log hits and `log: []`. Each line carries the date and kind of the entry it sits in. The headers come from `rootLogHeaders` (`git grep -E '^##[^#]' -- log.md`, uncut, at most `LOG_HEADER_SCAN_LINES` = 10,000 lines; mimir had 1,355 on 2026-11-25), each parsed with the reader's `parseLogEntries` (`log-entries.ts`), so a `## [draft]` line stays body text; on mimir and melosys-kode-wiki the entries match a parse of the whole file line for line. A line above the first entry has null date and kind, and so does a line past the last header read when that bound was hit (`truncated` then). An untracked or symlinked `log.md` has no log: git grep does not follow a symlink.
- **`prs`** are parsed from the matched lines (the listed file lines and the `log` lines) with the live chips' `prMentions` and the wiki's `prGrammar`, with no home repo: a bare `#n` needs a page's `repos:` and a facts title, so it is not read. They are parsed from the uncut line (`grepTracked`'s `fullText`, with no per-line cap: realGit's 4 MB bound on git's output is the only one; mimir's `projects/muninn/dashboard.md:22` is 25,804 characters with 41 of its 47 `#n` past character 4,000, and a key on that line listed none of the 3 refs the parser reads there, all past 4,000, until the 4,000-character cap went), while `files[].lines` and `log[].line` keep the 300-character display cut: at 300, MELOSYS-7588 listed 2 of its 6 refs.
- **`totalLines`, `totalFiles`** count every matching line and file of the whole-wiki grep, `log.md` included, not only the listed 500; `totalsAtLeast` says the scan stopped at `GREP_SCAN_LINES` (5,000) and they are lower bounds. **`truncated`** says a bound cut something listed: the 500 lines, the 500 log lines, the header scan, or the 50 commits. `historyFor` is asked for 51, so exactly 50 is not truncated.
- **`gh` never runs on the request.** States come from `cachedPrFacts` (the card's, the pages' and the mentions' caches). A miss a refresh can ask is `state: "unknown", stale: true` and is handed to `askPrsInBackground`, which starts one background flight into a third cache with its own hourly cap of 500 answered PRs. While a flight runs for the wiki, the misses wait in a pending set, and when it ends one follow-up flight asks those still due. Not due: a repo whose last query failed (any cache) within the hour, and a repo whose last mentions query went unanswered (a timeout, a network error, exit 1 with stdout that is no JSON, an answer with none of the asked aliases) within `MENTION_UNANSWERED_RETRY_MS` (5 minutes), so a hung or offline `gh` is spawned at most once per repo per 5 minutes rather than per request. The card's and the pages' flights record the unanswered time too and never read it. A read-only root and `WORK_MAP_GH_CHECK=off` start none, and their misses are not stale (next bullet). A number GitHub says is no PR is `not-a-pr`.
- **`stale` means a refresh has been started or a later request will start one.** A ref whose repo failed within the hour in any cache (`no-gh`, `auth`, `sso`, `no-access`: GitHub's "Could not resolve to a Repository" is `no-access`) is `state: "not-checked"` with that `reason` and `stale: false`, since nothing asks for it before the hour is out; before this, a mimir ref in a repo GitHub could not resolve answered `unknown`/stale over three passes with no `gh` call. A ref in a repo inside the unanswered retry window stays `unknown`/stale: the first request past the window asks again. The same holds past the hourly cap. On a read-only root and with `WORK_MAP_GH_CHECK=off` no refresh ever starts, so a miss there is `not-checked`, `stale: false`, with `reason` `read-only` or `disabled`; a repo failure from the caches wins over both.
- **Not on the pod:** in the `wiki` tool group, which `MUNINN_PROFILE=nais` drops, and 404 whenever `MUNINN_AUTH` is not `off`. It spawns git per request, so it is on `SIDE_EFFECTING_GETS`.
- **A Discuss page turn reads it too** (mimir plan muninn-wiki-discuss-pane-room-and-stream, PR 2). When the question, or else its selection, names a key (`discussTurnKey`, `discuss-key.ts`: the first `keys` match or whole uppercase tracker key), the engine's page-turn branch runs the trace branch's mentions call and adds `keyMentionsSection` (`discuss-trace.ts`) above the question: the trace pack with each section bounded by `KEY_PACK_BUDGET`, and `complete` false when a section was cut or the route's search was (`truncated`, `totalsAtLeast`). Only with `MUNINN_AUTH` off, as for the route and a trace; a key no tracked file names, or a failed read, adds nothing. Why: Sonnet 5.5 holds its text after a tool result, so a pane «where else» that called `wiki_grep` arrived in one burst; with the pack it makes no tool call and streams (the PR's measurement on copilot-sdk).
- **Titles** come from the index's page meta (`displayTitleOf`); a tracked file that is no page (csv, sql, json) has `title: null`.
- **The reader's half (PR 5, the selection menu).** The key check lives in the dependency-free `mention-key.ts` (re-exported by `mentions.ts`), so the reader bundle runs the same `parseMentionKey` before it offers «Where else» and «History». The page payload's `reader.mentions` says the route answers here (the tool half registered, `MUNINN_AUTH` off, an admin viewer), and `reader.keyKinds` carries the validated `keys` kinds as `{name, pattern}`, which the client compiles again with `parseKeyKinds` and classifies with `classifyKey` (its parameters take only `id`/`projects` and `name`/`whole`). The client is `src/dashboard/views/components/wiki-selection-menu*.ts`; see `src/dashboard/reference/notes.md` (Selection menu).

## Work map (`src/wiki/work-map/`, `.work-map.json`, `WORK_MAP_WIKIS`)

A nightly, tool-less model run groups a wiki's recent activity into EFFORTS and writes them to `.work-map.json` at the wiki root, so every reader of the wiki reads one map (plan `muninn-wiki-work-map`, P1). P2 renders it as the start view's Your work card; P3 adds the effort page; P4 groups the rail's Activity by effort.

| File | What it owns |
|---|---|
| `schema.ts` | the zod schemas: the model's answer (`workMapAnswerSchema`, effort ids plain strings) and the stored map (`workMapSchema`, ids matching `EFFORT_ID_RE` = `^[a-z0-9][a-z0-9-]{0,63}$`, defined in `ids.ts` and re-exported here) |
| `digest.ts` | pure: the prompt from the rebuilt index, `log.md` and the previous map; short page ids (`p1`…) and the system prompt |
| `normalize.ts` | pure: the ordered steps after validation (its docblock; step 4 and step 8's retire half are P6), the `⟨p12⟩` → `⟦relPath⟧` sigil rewrite, daily activity |
| `ids.ts` | zod-free: `EFFORT_ID_RE`, `slugifyEffortId` and `osloDay`, re-exported by `schema.ts`/`normalize.ts`, read by the client bundle; also P6's `declaredEffortOf`, `roleFromFolder`, the reader's newness test `pageNewerThanRun` and `isWorkPage`, the one test for a page «Not in an effort» counts, and effort-names P2's head helpers (`effortHead`, `effortHeadOrder`, `effortLabelsOf`) and `sameEffortName`. `slugifyEffortId` changes some ids `EFFORT_ID_RE` accepts (`a--b` → `a-b`, `a-` → `a`) |
| `earlier.ts` | earlier work (below): the list's schema, its read rules, the nightly change and a script's change, and what the run is told |
| `earlier-history.ts` | the fill of that list from the map's git history, and its table; `scripts/work-map-earlier-history.ts` runs it |
| `placing.ts` | pure: the placing rule (below), as the nightly change and the series script run it |
| `earlier-series.ts` | the series script's checks and tables; `scripts/work-map-earlier-series.ts` runs it |
| `earlier-preview.ts` | the preview of the run over the rest: its schema, and `previewAdditions`, the one function that says what it adds to the list and map as they are |
| `earlier-rest.ts` | pure: which pages that run asks about, its prompt, the rules its answer is held to, and the tables |
| `earlier-rest-run.ts` | its `--run`: what refuses before the paid call, the saved answer, the replay; `scripts/work-map-earlier-rest.ts` runs it |
| `join.ts` | `joinWorkMap(map, pages, now, earlier)`: every surface joins the map to the live listing by relPath through it, declared pages included (P6); `declarationKey` for the card's re-join |
| `inputs.ts` | the warm-input gate |
| `run.ts` | the run, its `BotConfig`, the `organizable` predicate, the per-wiki single-flight |
| `write.ts` | the JSON write seam |
| `listing.ts` | the listing's `workMap: {runAt, kind?, earlierAt?, previewAt?, storiesAt?}` field (`kind: "themes"` and `storiesAt`, the stories file's time, on a themes map only), mtime-cached |
| `state.ts` | the attempt record, `~/.muninn/work-map/<wiki>.json`, and the story run's tries, `~/.muninn/work-map/theme-stories/<wiki>.json` |
| `gh-check.ts` | the Your work card's GitHub check behind `GET /api/wiki/work-map/checks`: the rows, the Needs you PRs, the `gh` runner and the per-wiki cache |
| `kind.ts` | zod-free: the `.wiki-reader.json` `workMap.kind` parse (`work`, `themes` or `areas`) and `readerJsonObject`, the BOM-dropping parse it shares with the `areas` block |
| `map-file.ts` | `readMapFile(text)`: `.work-map.json` parsed by its `kind` (a work map carries none); `previousMapOf(text, kind)` reads a map of the other kind as none |
| `theme-schema.ts`, `theme-digest.ts`, `theme-normalize.ts`, `theme-run.ts` | the `themes` kind (below) |
| `theme-finding.ts`, `theme-facts.ts` | what each source of a theme found, and its video's slides; the slide beside each turn of its story (below) |
| `theme-story-schema.ts`, `theme-story-prompt.ts`, `theme-story-rules.ts`, `theme-story-run.ts` | the themes' stories, `.theme-stories.json` (below) |
| `page-map.ts`, `page-map-place.ts`, `page-map-run.ts` | the page map, `.page-map.json`: its shape, the placing rule (pure) and the nightly run (below) |
| `page-map-types.ts`, `page-map-answer.ts`, `page-map-land.ts` | what the map's page gets: the types (no imports), the join and the land (both pure) |
| `theme-order.ts`, `theme-pictures.ts` | the order of the themes on the start page's card, and a picture for each (below) |
| `run-shared.ts` | the `Built` result all three kinds return; the model call and usage the work and themes kinds share |
| `areas-config.ts`, `areas-schema.ts`, `areas-build.ts`, `areas-run.ts` | the `areas` kind (below) |
| `dry-run.ts` | the deps behind `scripts/work-map-dry-run.ts` and `scripts/areas-dry-run.ts` |
| `loop.ts` | the process loop and its stop hook, wired in `src/index.ts` beside the stale confirm loop's |

Rules a caller can get wrong from outside:

- **Inputs must be warm, or the run refuses.** The run awaits a worked-ledger answer from a refresh that STARTED after it (`workedLedgerStartedAfter`: an older in-flight refresh is waited out, not joined), then the sessions (`workSessionsForSession`, 15 s, checked `memo.asOfMs ≥ runStart`), then rebuilds the index (`getWikiIndex({ refresh: true })`) and checks the rebuild folded both in and carries `gitTouches`. Any miss refuses with a reason and keeps the previous map; an unset `CLAUDE_USAGE_URL` refuses as «claude-usage not configured». A refusal costs no model call.
- **The active list reads `gitTouchedMs`, not raw commits.** A lint-accept or stamp burst on fewer than 10 pages is not a sweep, so only the metadata-only filter keeps it out. The walk now reports when that filter degraded (`WikiGitDates.metadataFilter` → `WikiIndex.gitMetadataFilter`: the 5 s budget, or a page whose last 8 touches are all metadata-only), and the map records it in `coverage` with a warning. Per-day commit counts come from `gitTouches`, which skips sweeps but not metadata-only commits.
- **The run's `BotConfig` is built from scratch** (`workMapBotConfig`): `claude-cli`, `WORK_MAP_MODEL`, `toolSurface: "none"`, the empty `.fenced` agent home as `dir`, and `spawnArgs` `--setting-sources "" --no-session-persistence --settings {"autoMemoryEnabled":false}`. `runFencedOneShot` gets `thinkingMaxTokens: null`, so no budget and no `--effort` is sent unless `WORK_MAP_EFFORT` names one; `spawnEnvOmit` removes a `MAX_THINKING_TOKENS` muninn inherited from its own env. `argv.test.ts` pins the spawned argv.
- **A failed or invalid run keeps the previous map.** Invalid JSON, a zod mismatch, a thrown model call or a write that did not land records a `failed` attempt and writes nothing. Every attempt lives in the state file, never in the committed map, so a failing hour makes no commit.
- **Earlier work (plan `muninn-wiki-rail-tabs`, PR 2 and 3, D19, D21–D31; `earlier.ts`, `placing.ts`).** The efforts that left the map, the pages that left an effort still in it, and the series no map held, are kept in `.work-map-earlier.json` beside the map: one entry per effort id, and per effort the last tree edge each page had. An entry of a living effort is its «Earlier in this effort».
  - **The nightly change** (`nightlyChange`, a `work` run only) is one unit with the map write, inside `writeWorkMapFile`'s locked section: the list, then the map, then the copy `.work-map-earlier.copy.json`. A map write that fails puts the old list back and leaves the copy. Never write the list in another order or outside that section. A script writes it through `writeEarlierFile`, which leaves the map alone.
  - **Reading.** A list that is missing, unreadable or broken is read from its copy. Missing on both sides is an empty list; any other failure of both refuses the run before the model call. Only `ENOENT` reads as missing. A stored map that does not parse is copied to `.work-map.unreadable.json`, and the run goes on with a warning in `coverage`; one that cannot be read refuses the run. The list is committed with the map; keep the other two files out of the wiki's git with `.gitignore`.
  - **Edges.** A remembered edge that would close a cycle with a newer one is dropped (`mergeEdges`): tonight's over the previous map's over the memory. A script fills in only a page that has none.
  - **The organizer** is shown every earlier id with a listed page through `previous.retired`, in memory only (`withEarlierIds`), so it can bring one back, and so can a page that declares one; the effort then takes its entry's one line unless the model wrote its own.
  - **The reader.** `GET /api/wiki/work-map` sends the list as `earlier` with `earlierAt`, or `earlierError` beside the map when it cannot be read; `joinWorkMap` puts its efforts in a field of their own, never among `efforts`. `earlierAt` is the file's mtime and travels in the listing too, so a write of the list alone is fetched.
  - **The history script** `bun scripts/work-map-earlier-history.ts --wiki <name or root>` replays the nightly change over every map in the wiki's git history and prints the table; `--apply` writes.
  - **The placing rule** (`placeEntries` in `placing.ts`) puts old pages that declare an effort (`declared`) and each series' pages (`series`) into entries. A series joins the effort that holds most of it, a sub-effort's count going to its parent when both hold pages (a tie goes to the effort a page of the series declares, a declared sub-effort speaking for the effort its count went to); with none it has an entry of its own, found again by the entry's `series` key. A page in an effort of the map, or in an entry as `map` or `run`, is held and never moved by its series; a declared page is moved. It places afresh every time (D31): nothing it placed is an input to the next run but the ids and names of the entries it made. A change that keeps a placement because it was there makes the result depend on the day the script ran.
  - **The mark** `placed` is set by the series script alone. Without it the nightly change never calls the rule and stores what PR 2 stored, byte for byte; with it entries are stored by id, and the rule's pages by path after the others. Every change carries it. A muninn at PR 2 drops it, and the entries' `series` keys, at its next write; the shelf is then back until the script runs again. That first apply takes over an entry left with `series` pages and no key. A list with the mark never does: an entry there can look the same for other reasons (a night the rule failed, a page the index lacked, a living effort's entry of `series` pages alone), and a takeover would give another effort's entry to a series.
  - **The order in a night** is the pages that leave and return, the rule, the remembered edges, the rule's link edges. A `series` page gets one edge, to the first older page of its series it links to. Before the remembered edges are merged, the edge of every page that is `series` in that entry is taken out, in the stored list and in tonight's: without the first a link edge is remembered as a map's once its page has moved, without the second a page that becomes `series` keeps the map's edge remembered for it one run too long, and a second run changes bytes. The links go in last: one that would close a cycle with a map's edge is dropped, and a `map` page keeps its map's edge and gets no link.
  - **The rule may cost only itself.** It reads keys people write, so a throw, or an answer the schema refuses, is logged and the night keeps the change without it (`earlierTonight` in `write.ts`). That night the stored links stand in for the rule's: one of a page that left its entry goes, one of a page that stays goes in last, so it never pushes out a map's edge.
  - **The series script** `bun scripts/work-map-earlier-series.ts --wiki <name or root> [--names <file>]` prints where each series goes; `--apply` writes and sets the mark. Its first apply refuses while the history script would still add a page. It leaves out a page newer than the map that no entry holds. `--names` (effort id → name) renames only entries made for a series.
  - **The run over the rest (PR 4)** `bun scripts/work-map-earlier-rest.ts --wiki <name or root>` asks the organizer's model once about the pages no effort holds. With no flag it prints the pages and the exact prompt. `--run` is paid: it needs the mark, a wiki in `WORK_MAP_WIKIS`, worked times from claude-usage and a prompt of at most `REST_PROMPT_MAX` characters, and refuses a preview that exists (`--replace`). An answer that adds nothing to the list as it is writes no preview and says what emptied it, by count (`nothingToAdd`). Only a new preview replaces an old one: with nothing to write the old one stays, also under `--replace`, since it may hold a person's edits and no git has it, and the output says which run it is from. It saves the raw answer under `~/.muninn/work-map/rest/` with the ids the model was shown before it reads it, so `--run --answer <file>` works the same answer through again on any day with no call. `--apply` writes the preview into the list and deletes it.
  - **The preview** `.work-map-preview.json` holds only what would be added, and may be edited by hand: rename an effort, move a page, take one out. `previewAdditions` works it out again at every read, for the GET (`earlierPreview`, `earlierPreviewError`, `previewAt`) and for `--apply`, so both give the same answer. A page a night placed in between is skipped, pages whose effort is gone are skipped, a new effort left with one page is dropped, and a taken id gets a suffix. Never store its result. The nightly run does not read the file. No script commits it, but the sync loop would: name it in the wiki's `.gitignore` before the first `--run`.
  - **What leaves the machine.** No line of the prompt holds a national identity number (`holdsIdentityNumber`, `src/utils/identity-number.ts`: the check digits decide, the date is not judged, and the groupings people write are found; the text is read in 18 ways, each combination of character references, markup and marks on letters as they stand, parted or gone, and a number in any of them counts, so a wider reading never hides what a plainer one finds; still missed is a number with a word, or any sign but a space, a dot or one dash, between its groups (a comma, a colon, two dashes, a table cell's edge), one written in other groups than `ddmmyy ddddd`, `dd mm yy` and `ddd dd`, one split by a named reference without its semicolon, and one a tag splits inside a group while a sign parts it from a digit beside it, or the other way round; a property test in `earlier-rest.test.ts` places one in a page's title, shown title, description, note, path, type, project, status, `desc` and body, and in an effort's id, name, label, one line and page titles). A description, note or excerpt that holds one is dropped whole and its page counted in `withheld`. A title, path or other fact that does leaves the page out (`HOLDS_NUMBER`). An effort line drops a name, one line or page title, and an effort whose id holds one is not shown (`withheldEfforts`). Each text is judged as it is and as it is cut. Every table and line for a person hides the digits (`maskIdentityNumber`), since a name withheld from the prompt is still printed. A new field in the prompt goes through the same check. Nothing but this number is looked for, and the nightly digest has no such check.
- **The write is a seam, not a page write.** `writeWorkMapFile` refuses on a readonly instance or root before opening anything, joins the per-wiki write queue and the cross-process `.wiki-write.lock`, commits `.work-map.json` (and the earlier list a work run wrote) OUTSIDE both (pushing where the repo has an upstream; no commit, and an info log line, when the map is untracked and git ignores it by any source: a `.gitignore` in the root or, when the root sits inside a larger repo, above it, `.git/info/exclude`, or the machine's global excludes file, which switches the commit off for every wiki on that machine; `git check-ignore` answers no for a tracked file), and writes NO `log.md` entry: a nightly line would feed the next digest and What's new. The index skips dot files, so the map never lists as a page.
- **The loop** starts only when `WORK_MAP_WIKIS` names a covered wiki, the scheduler is on, the instance is not readonly and the profile is not `nais`. A 60 s tick compares the clock with the previous tick (timers stop while a Mac sleeps); it checks about two minutes after boot (the first tick, at 60 s, is too early for the wait below), hourly, and after a wake, retrying a post-wake refusal every 5 minutes up to three times. A wiki is due past `WORK_MAP_HOUR` (Europe/Oslo) with no success in 20 h; two failures after the model call since the day's hour wait for the next day. No check starts, the triage's included, until the machine has been awake for two minutes (`AWAKE_BEFORE_RUN_MS`, `src/utils/slept.ts`; a process just started counts from its start): macOS wakes for seconds at a time at night. The wait records nothing and holds the loop only, not a run by hand. A model call that times out after the machine was awake for less than half of its 300 s and slept at least as long as the other half is stored `failed` with `slept: true`, and does not count towards the two; a short nap excuses no hung call. Its bound is a longer wait instead: after each slept run in a row that day the wiki's next one needs twice as long awake, 4, 8, 16 and at most 32 minutes (`workMapAwakeNeededMs`; a refusal in between does not end the count, any other ending does). The check goes on to the next wiki, and the first tick awake long enough for the shortest such wait checks the wikis again in the list's order, so an areas map still follows its work map. That extra check skips a wiki with a counted failure, Run now's included, that the last ordinary check (boot, wake, hourly, wake retry) had not seen: its second try waits for the next ordinary check. It asks a refused wiki again, once per distinct wait (at most four times in one wake), and a refusal in it leaves a planned wake retry as it is. The state file keeps the four newest slept runs past its ten attempts for this. The stop hook writes and commits nothing after it fires (a model call in flight is not cancelled, its answer is dropped) and waits for a write already in its section.
- **The routes** (`dashboard/routes/wiki-work-map.ts`, `wiki` tool group): `GET /api/wiki/work-map?wiki=` reads the file and adds `organizable` and, on that instance, the last attempt (`LOCAL` in `side-effecting-gets.test.ts`). `POST /api/wiki/work-map/refresh?wiki=[&force=1]` is JSON-gated, refuses 403 before any model call unless `organizable` holds here (a readonly root answers the egress body), joins a run in flight, answers 429 without `force=1` when a run succeeded less than 10 minutes ago (`lastSuccessAt`) or a run that failed started less than 10 minutes ago (`lastFailedAt`; an attempt's time is its start), neither recorded as an attempt, and otherwise starts the run and answers 202 at once: a run outlasts Bun's 255 s `idleTimeout`, so the card polls the GET.
- **The Your work card (P2)** takes What's new's slot on a wiki with a map (`views/components/wiki-work-card.ts` renders, `wiki-start-cards.ts` fetches and polls). The choice needs no serial fetch: `/api/wiki/pages` carries `workMap: {runAt}` only when `.work-map.json` parses (`listing.ts`, read per request and cached on the file's mtime and size; absent on the read slice), and the start view then never requests `/api/wiki/digest`. A GET that finds no map after all falls back to What's new for the page's life. The card joins the map to the live listing through `joinWorkMap` and escapes every map string; a `⟦relPath⟧` marker links (`data-relpath`) only to a listed page. Stale past 26 h (`WORK_MAP_STALE_MS`). A ✓ on a Needs-you item is stored in `muninn.wiki.workMapDone.v1:<wiki>` as `{runAt, items}`, keyed on the STORED item's `kind|title`, so a new run reads empty. ↻ renders only when the GET says `organizable`, never sends `force`, and polls the GET every 5 s (up to 20 min) until `runAtMs` moves or the attempt it started resolves (`pollState`: `lastAttempt.at ≥ startedAt`, nothing running). Effort names are `?effort=` links (`data-effort-link`, opened in the reader). Acceptance: `wiki-work-card.test.ts`, `listing.test.ts`, `e2e/wiki-work-card-{slot,board,strip}.spec.ts`.
- **The board (your-work board P3, `boardHtml` in `wiki-work-card.ts`).** On an efforts map the lanes are five columns, each a `<details class="wiki-wm-col" data-wm-lane>`: Waiting on you, Moving, Cooling, Quiet, Shipped. `boardColumn` puts an effort in `you` for a wait the strip counts on one of its pages (`livePages`, `waitsCounted`) or an open Needs you item with its direct effort id: not ✓ (`openNeeds`) and not struck (`needMarksReader`, the one reading the Needs you cards also use), else `BOARD_COLUMNS` by state. A sub-effort nests only in its parent's column; off it, it stands alone with «part of». Pills are counts and fixed labels, never a sentence. Page lists live on the effort page. Layout is CSS alone: `repeat(auto-fit, minmax(min(200px, 100%), 1fr))` in an inline-size container, Waiting on you spanning every row so the other columns flow beside it (`repeat(4, auto) 1fr`, the row gap a margin because a gap would also space the empty rows), and from 1040 px (five tracks) `::details-content` shows every column whatever `open` says, live under F or a resize, and `interactivity: inert` takes the head out of the tab order and of reach of Enter and Space, so each `<details>` carries a static `aria-label` (label plus count); every wide rule sits behind `@supports selector(::details-content)`, so a browser without it keeps working folds at every width, and a browser without `interactivity` keeps a head that Tab reaches and a key flips unseen. A head focused while crossing to wide falls to body. `stripKey` covers the listing inputs the board reads. A focused link whose effort lands in a shut column hands focus to that column's head (`focusCandidates`). A themes map keeps its lanes, and a theme name a new run moves into a shut lane parks focus on the heading for the next paint to retry.
- **The GitHub check (your-work board P2, `gh-check.ts`).** `GET /api/wiki/work-map/checks?wiki=` runs in the muninn that serves the card, outside `workMapCache`, so the rail, the effort page and the ↻ poll never ask for it; the rail's ✋, the effort page and the head card read the answer the card holds for that run (`workMapStruckSet`), and `onStruckMoved` draws them again when it changes; the model's digest gets no GitHub facts and nothing is written to the wiki. It is in the `wiki` tool group (off the pod) and on `SIDE_EFFECTING_GETS`, since it spawns `gh`. No work map, or a themes map, answers 404; a `WIKI_READONLY_ROOTS` root (PR numbers and repo names would leave the machine) or `WORK_MAP_GH_CHECK=off` answers `notChecked: {reason: "disabled"}`, and neither spawns. It reads the live plan pages (`isLiveCheckPage`) through `pageLedgers` with `everyRow`, so a row with no number is seen too, in a ledger or a glance table, and a header that opens with a state word (`Status og PR-er`) counts as the state column; every other reader keeps the numbered rows and the exact header. A glance row's state is `planned` by source, so its own PR can flag; a ledger with no state column can flag only through a state word opening its first, PR or Landed cell. A glance table inside a `<ComparisonTable>` is not read. `compared` is the checked rows that say open, not started or planned, the only ones that can contradict: the card's list says only that, and on a failed, older or not refreshed answer one line above the whole list and the cell's tooltip open with «From the last answer, not current». Each row lands in exactly one of `checked`, `unchecked`, `unlinked` or `skipped`: a row's PRs are `LedgerRow.ownPrs`, never `link`, because `link` falls through to a «Depends on» cell, and a row whose state cell links a page that `owns:` a Jira key in the row is skipped. A link in the state cell is the row's own only right after the state word that opens the cell. A contradiction reads `claimedState`, not `state`, which the strip and the lint still read: an `open`, `not started` or `planned` cell claims that of the row's own PR only if the whole of it is the word, its own PR links, a date, then a separator (`,` `:` `—` `–` ` - ` `(`) and anything; a link to another PR right after the word or the separator, or any other text, reads `unknown`. A row with several own PRs is one row: checked once all are known, flagged once none is open. A Needs you item's `#n` resolves through its pages' `prRefs` and ledger links only when exactly one repo matches; an unresolved or unanswered one is an entry with `state: null`, so it keeps the item from counting as done. An item asks for its PRs (`asksForIt`, the only thing that can strike it) only if its whole action, at most 200 characters, is `VERB [(eller|or|og|and) VERB] [QUALIFIER] REF [(og|and|,|&) REF]…`: the qualifier is `PR`, or the repo's name or one `-`-separated token of it, and every REF resolves to one PR. Anything else gets the neutral note at most. Title or action text past 200 characters names nothing. Only the PR states are cached (an hour each, and a null alias too, or an issue number would respawn on every request); the rows and marks are computed per request, so a new map matches at once. One flight per wiki; a request waits 10 s, then answers the old state or unchecked with `refreshing`, and the card fetches at most three more times, 15 s apart. A failed query caches nothing, counts as unchecked and is asked again on the next request; it does not spend the 500 PRs an hour. A malformed answer is a failed query, and so is `repository: null`, which GitHub answers both for a repo that is gone and for a private one this login cannot read: with a NOT_FOUND its reason is `no-access`, below `no-gh`, `auth` and `sso`. The reason reads `errors[].type` first (`FORBIDDEN` is `sso`, only `NOT_FOUND` names no other), then the parsed messages, then stderr if nothing was parsed; both text sources lose the requested `owner/repo` first, because they quote it and `acme/SAML-tools` is not a SAML block. A null alias beside a live repository stays cached. **`gh` runs on the machine's login, so its env is an allowlist**: `PATH`, `HOME` (the macOS keychain needs only this, measured), `GH_CONFIG_DIR`, `XDG_CONFIG_HOME`. No `GH_TOKEN`, `GITHUB_TOKEN`, `GH_HOST`, database URL or bot token: an env token outranks the login, so the card's `gh auth login` could not help, and a low-scope one reads private repos as missing. A proxy variable or a Linux keyring's `DBUS_SESSION_BUS_ADDRESS` is not on the list. The card (`ChecksView`, `needGhMarks`) repaints through `paintWorkCard`, so `stripKey` stays out of it. A failed fetch keeps the old count muted with «not checked» and this map's marks; `checked: 0` with rows unchecked reads «—», never a plain 0. A hung `gh` over states it already has answers `refreshing` while the 10 s wait beats the 10 s kill: once the three retries are spent the cell keeps the count, muted, with «not refreshed». With 9-12 jobs the flight outlasts one wait, so a later fetch joins a queued flight that ends inside its 10 s and answers without `refreshing`, and the states past their hour then count unchecked. On a failed or not refreshed answer a Needs you item keeps only its merged marks: a merge is final, while «#2 open» and «closed without merge» can have gone false and show no age. An answer with a failed fetch, a `notChecked` other than `disabled`, anything unchecked or `refreshing` left true is fetched again on a later start view, at most once a minute counted from the start of its last fetch (`checksLeftUnread`, `WORK_CHECKS_REASK_MS`, on `mount` only, so it cannot loop; every Hubs or Timeline click mounts, and each ask can spawn `gh`). A good answer stands for its hour.
- **The effort page (P3)** is `?effort=<id>` in the article pane (`views/components/wiki-effort-page.ts` renders, `renderEffort` in `wiki-effort-controller.ts` wires it, a branch in popstate and in boot routing, like the issue graph). It reads the map through the cache it shares with the card and the rail (`workMapFetchFor`, see P4). A wiki with no `workMap` field shows «no work map», never a blank pane. The strip spans every Oslo day the 28-day commit window touches (28–30 cells with DST), plus any older stored day; a day missing from `daily` reads as empty. The session run starts at the earlier of the sessions memo's first day and the oldest stored day with a session (`sessionsFromDay`); days before it are the commits-only run, labelled «earlier», and the session run's label and the summary name its first day. Needs you lists the map's items whose `effort` is this one, minus the ones ✓ on the card and the ones the GitHub check struck there, and counts those. Sub-efforts lists every child whose crumb names the effort (`isNestedEffort`), even one alone in another board column. A background listing refresh re-joins the page, skips the write when the markup is unchanged, puts focus back by `data-focus-key` (`withFocusKeys`), keeps the shown effort when the GET fails, and runs no navigation side effects. An effort that left the map opens from its entry (`earlierView`), before the view of a `retired` id. **Ids:** an exact id match always wins (`lookupEffort`, and `canonicalEffortParam` keeps any value `EFFORT_ID_RE` accepts as typed); only then is the value compared as its slug. A blank `?effort=` opens the start view and a case or slug variant (`Drift`) is rewritten to its slug, both with `replaceState`. An id the map does not hold is «no longer in the map»: the map stores nothing about a dropped effort's pages, so it links a current effort only when one of its aliases, or its name, slugifies to the id. `goToStart` pushes from an `?effort=` URL, since `sameStartUrl` reads it as the overview. Acceptance: `wiki-effort-page.test.ts`, `e2e/wiki-effort-page.spec.ts`.
- **The rail by effort (P4, reshaped by D14).** `group by effort` in the rail head's view-options pane (`#wikiGroupEfforts`, beside `group families`) folds Activity under the map's efforts; `views/components/wiki-effort-rail.ts` holds the index (`railEffortIndex`, through `joinWorkMap`, carrying each effort's `oneLine`, `next` and `why` (a theme's `takeaway` and `disagreement`), its Needs-you keys, each page's role, its `derivedFrom` source and its map index; a sub-effort is its own flat fold; a page two efforts list goes to the first) and the mode key. The mode defaults ON wherever the listing carries `workMap`, so the folds store holds its exception: `toggle:no-efforts` means off (a mode key, exempt from `FOLDS_MAX`); a wiki with no map draws plain Activity and hides the checkbox whatever is stored. **While effort folds draw, no Work threads draw** (no section, no label, no Group control, no card lifts a page out of Activity); Pick up stays, its rows pointing at no card, on an input handed no tab; the reader hands one, so it draws the tabs below instead. `railInputFor` hides the threads while the map GET is pending (so they never flash in before it lands) or while at least one fold forms (`foldedEffortIds`, computed once and passed to `buildRail` as `effortFolds`); a failed GET (`effortMapFailed`, which repaints the rail), an empty joined index or no fold draws them as with the box off (X1). Unchecking the box draws the pre-P4 rail. An effort with at least one page Activity ranked gets one fold at the slot of its newest DRAWN Activity page (all pinned: its newest Activity page), and that fold claims EVERY page of the effort in the filtered listing ahead of series and families (`railInputFor` subtracts them before grouping; `buildRail` skips them in `registerGroups`); a page outside the listing (facet, retired hidden) is left out, and so is a culled page even with retired shown (`effortFoldOf`, X2); an effort with no Activity page claims nothing and its pages stay ordinary rows. The fold draws its pages newest first by Activity's own age (the ranked row's age, else `activityAgeMs`, the age the page's own row would carry). It chooses the rows first, the newest `EFFORT_ROWS_SHOWN.all` (8) plus the forced row, with «+N more» (`effort-all:<id>`, stored = all; once pressed it stays as «Show fewer»), then orders the chosen set by lineage over itself only (`railLineageOrder`, plan `muninn-wiki-rail-effort-headings` D4): a row whose source is not shown is a root, roots by the newest row in their subtree, a source's derived rows in map order, a self-reference a root and a cycle as `lineageOrder` draws it. Each row carries its place on the tree (`tree`: level, the guide lines that continue past it, ├ or └), drawn as absolute guide lines at most three levels deep; the trunk runs on to «+N more»; an attachment child under a row keeps that row's continuing lines (`attachDraw`), and ghosts draw none. Each row has its role chip; an attachment child the map lists is the fold's own (lifted) row, and `splitLiftedChildren` gives every child of a ranked family that is in an effort and clears the Activity floor its own Activity row, dated by its own signal (so its effort folds), whether or not it was the child that earned the family row; the parent's row is rebuilt from its own signal and the children left under it (those in no effort stay under it as before), so a lifted child never earns the parent a row (X3). The summary is not in the rail: the heading's ⓘ opens a popover (`wiki-effort-popover.ts`, D3), one `role="dialog"` element on `<body>` keyed by effort id, with the `oneLine`, Next and «why together» (a theme: takeaway and disagreement) as plain text through the card's `proseText` and «Open effort →» at its foot. It opens on a click or Enter only, takes focus, and closes on Escape (focus to that effort's ⓘ as the rail is now), a pointer or focus outside it (not the focus a repaint puts back), a shortcut key outside it, its link, or a wheel, touch or scroll key over the rail list; Tab from its last stop goes to the heading's «Open →», Shift+Tab from its first to ⓘ. After each `renderList` it re-anchors to its effort's ⓘ or closes. A pinned page lifts to Pinned and the fold shows it as a ghost; the roll-up counts every page of the fold, hidden and pinned ones too; ✋ counts the map's Needs-you items for the effort minus those ✓ on the card and those the GitHub check struck there (`workMapSettledSet`, which `effortNeedsOpen` filters by), through the same `effortNeedItems` + `openNeeds` (`wiki-work-card.ts`) the effort page's Needs you counts with. At most `EFFORTS_OPEN_DEFAULT` (3) folds start open: the most recently active among efforts whose state is active, blocked or proposed (`EFFORT_MOVING_STATES`, Moving in the rail-only `WORK_MAP_LANES`) that draw a row. The open page forces the fold that lists it as a drawn row open and shows it even past the cut; else the fold that lists its parent's row, only while the page renders under that parent (not lifted by a pin or its own Activity rank); else nothing, so a pinned open page forces no fold. A table test in `wiki-effort-rail.test.ts` enumerates the cases. Effort keys (`effort:`, `closed:effort:`, `effort-all:`) are their own bounded class in `capFolds` (`EFFORT_FOLDS_MAX`, 40). Opening an effort keeps keyboard focus on «Open →» through the repaint, and a repaint keeps it on ⓘ (`railControlSelector` knows `data-effort-link` and `data-effort-info`; the refocus picks the control by its class), and opening an effort page repaints the rail, which releases it. A row inside a fold hovers as «In the <name> effort» (`railMemberWhy`). The heading (D2 of the effort-headings plan, amending the work map's D2) is a `button.wiki-effort-toggle` holding the 20 px chevron and the name, its `::after` stretched over the heading so a click anywhere on it folds (`data-fold-key`), `disabled` while forced open; ⓘ (`data-effort-info`) and «Open →» (`data-effort-link` to `?effort=<id>`, shown on hover and focus-within, always under `(hover: none)`, transparent with no pointer otherwise) sit above that layer. Line one is toggle · ⓘ · ✋ N · age, the toggle's title saying what ✋ and the age mean; line two is the state as a coloured word (D8) · N pages · plan-status roll-up. **The rail follows the lens** (effort-headings PR 2, D3, D5–D7, D10; `wiki-rail-lens.ts` holds the state, `wiki-rail-lens-view.ts` the markup). `RailInput.lens` is `overview` or `all`, and absent means All. In Overview an open fold draws its newest 3 rows (`EFFORT_ROWS_SHOWN.overview`) flat and newest first, with no tree: each row is `calm` and shows its title, ✋, its fold chip (a control) and a status pill only when in-flight or blocked (D6). The heading's line two becomes the state word · the first sentence of the summary (a theme's takeaway), clamped to one line (`firstSummarySentence`). All is PR 1's rail. The rail's lens resolves like the article's, minus `?lens=` and never Agent (`resolveRailLens`): the stored choice, then the listing's `defaultLens`, then All. It resolves at the first adopted listing (`adoptRailListing`), again at each page navigation where the article resolves its own (`reresolveRailLens`, never on an in-place reload or a background repaint, so another tab's choice arrives at the next navigation), and changes when the reader chooses Overview or All (`LENS_CHOSEN_EVENT`). An Agent choice and a reveal leave it alone. While an effort fold draws, the ACTIVITY heading carries an Overview/All switch (`data-rail-lens`, Oversikt/Alt on a `language: no` wiki) and a «?» (`data-rail-help`), both in `railControlSelector`, so focus survives the repaint a press causes. The switch calls `chooseReaderLens`, which also moves the open article. The «?» opens the ⓘ popover's element under the key `HELP_POP_ID` (`@help`, which no effort id can hold), with the text from `railHelpHtml`: what Activity is, what a heading, a derived row, ✋ and the state words mean, and what Overview is, in a themes map's own words (D10). Overview rows and the switch: `wiki-rail-lens.test.ts`, `wiki-effort-rail.test.ts` and the lens cases in `e2e/wiki-rail-efforts.spec.ts`; its width: `e2e/wiki-rail-width.spec.ts`. The card, the rail and the effort page read one map cache keyed on the listing's run time (`workMapCache` through `workMapFetchFor`; the card through `StartCardsDeps.fetchWorkMap`), so the reader sends one map GET per run time. A failed GET is not cached. The card's ↻ poll skips the cache (`fetchWorkMap(true)`) and hands a newer run to `adoptWorkMap`, which moves the run time, fills the cache and repaints the rail and an open effort page. Activity draws plain until the map GET lands, then repaints once. Acceptance: `wiki-effort-rail.test.ts`, the D14 block in `wiki-rail-work-boundaries.test.ts`, `e2e/wiki-rail-efforts.spec.ts`, and the effort-row and fold-body sweeps in `e2e/wiki-rail-width.spec.ts`.
- **The rail's tabs (plan `muninn-wiki-rail-tabs`, PR 1, D9, D13–D15).** In effort mode (a work or themes map, `group by effort` on, the index loaded) the rail draws one of three tabs, chosen in `#wikiRailTabs` above the list and stored per wiki (`muninn.wiki.railTab.v1:<wiki>`, `readRailTab`), Efforts first: `railInputFor` hands `buildRail` `tab`, the ordered `effortList` (`orderRailEfforts`: every effort with a page under the facets, by last work, a sub-effort right under its parent, `RailEffort.parent`) and `unplaced`. **Efforts** (Themes on a themes map): Pinned, then a fold for every effort of the list (not only those Activity ranks; fold state, the default-open three, the forced-open rules, «+N more» and the 40% series rule as in Activity), «Collapse all» on its head, then «Not in an effort yet» (pages newer than the map's run in no effort, never Bookkeeping). **Latest**: every page under the facets in the sort's order, day labels under a date sort, `LATEST_ROWS_STEP` (60) rows per «Show more», a row's effort chip opening that effort in Efforts, Bookkeeping at the foot. **Earlier**: the efforts that left the map (PR 2: newest last work first, all closed, «earlier · date» for the state word), then the «Earlier work» shelf by its own rules, without its header. On a placed list (`RailEarlier.placed`, PR 3) no tab draws a series: no shelf and no 40% fold, and Earlier gets its chips (`earlierChips`: All, Open ends, Finished, Not in an effort). An open end is `isSeriesOpenEnd` over all the effort's listed pages, not its stored state word. The newest-plan dots stay: `RailEarlier.beforePlacing` is the same reading without the rule's pages, and `dotSeries`, its series, is read for the dots alone. The chip is never stored: leaving the tab, a jump to an effort or a refresh that finds the mark gone sets All, and when it hides the open page's effort the D15 line names this tab. Never remove the shelf code: the one list outside the tabs, a wiki with no mark, a themes map and a list that could not be read all draw it. A living effort with an entry ends in a closed «Earlier in this effort». A page is claimed by its living effort, then its entry, then a folder (`railEarlierOf`), so it is in no series and drawn once; the 40% series rule counts a living effort's own pages only. These folds have their own keys (`earlier:`, `earlier-in:`) and budget (`EARLIER_FOLDS_MAX`). No rail outside the tabs reads the list. No Pick up, Work threads, Activity or Other pages draw; the family toggle does nothing in a tab. `shown` (`#wikiCount`) is the distinct pages of the tab's list, drawn or behind a closed heading or «Show more». The tab never switches by itself (D15): the open page outside the tab gets one `elsewhere` line naming it and the tab holding it (Efforts, then Earlier, then Latest), or the page alone when the facets hide it. Pressed with the keyboard, the line hands focus to the page's row, or to its effort's heading where a pin draws the row in another tab. A query or a Jira filter draws today's list (D14), and outside effort mode the rail is unchanged, Pick up included. Tests: `wiki-rail-tabs.test.ts`, `wiki-rail-earlier.test.ts`, `wiki-rail-placed.test.ts`, `e2e/wiki-rail-tabs.spec.ts`. **The preview** (PR 4) is drawn in Earlier alone: a line under the head whatever chip is on, and a fifth chip, Preview, that counts the headings it lists: new efforts, then the efforts that get pages, living ones too, each over only the pages it gets, as a tree in both lenses with no «+N more». Its headings start open and their folds are not stored (`data-preview-fold`). The chip goes back to All when the preview is gone. A row's hover says it is the preview. While the GET for a moved `earlierAt` or `previewAt` runs, and after one that failed, the rail draws the last body of the same run (`drawnWorkMap`), so an edit of the file never takes the tabs, the scroll place or the focus; a GET that failed is sent again once per listing response, an unchanged one too, never by a repaint (`retryFailedMap`); a moved `runAt` draws none of the old run. With no preview the rail is the one above.
- **Authored effort names (plan `muninn-wiki-effort-names`, P2a: the read side).** The effort's head page carries `effort_label:` (the name) and maybe `effort_label_declined:` (the proposal Keep turned down), read by `readEffortLabel` (`store.ts`) onto `effortLabel`/`effortLabelDeclined` from the written line, as YAML reads it (`readCommentedScalar`: a quoted `#` kept, an unquoted trailing `# comment` dropped, a bare block-scalar indicator absent), and metadata-only in `git-dates.ts`. Every reader picks the head through `effortHead` (`ids.ts`): the newest labelled page declaring the id by `effortHeadOrder` (UTC day, rung, raw ms, `normalizeRel` by code unit, so Oslo and UTC agree; culled pages count). A label counts for the effort its page declares now (plan D3): a head page re-declared into another effort takes its name there and that effort re-baselines on it. The effort it left loses its authored fields and takes whatever name the run gives it; that is usually the lost label (the digest shows it as the previous name, unmarked), so the two efforts share a name until one gets another label, and lint 25b reports it. When the run names it differently on the night the label goes, the lost label goes to `formerNames`; a rename on a later night records nothing, since an unauthored effort's names are the model's. `joinWorkMap` overlays the label on a work map's `name` at once and hides the proposal when the live label differs from `authoredName` or the proposal equals the name or the declined value; both keys are in `declarationKey`. The run (`applyAuthoredNames`, `normalize.ts`) sets `name`/`authoredName` to the label, re-baselines (`authoredPages`, `authoredAtMs`, `authoredDayPages`) when the label or declined value changed, measures growth against that baseline, drops a proposal on an effort that did not grow, carries the previous proposal on one that did, and keeps old names in `formerNames` → `aliases` (a removed or moved-away label joins them on the night it goes, unless the run keeps it as the name). The day set takes only pages added up to the run's start (`added <= nowMs`): a page written while the re-baselining run goes is growth on the next night. The digest marks the name `(authored)` with `declined: «…»`. Its doc comment is the rule list; the tests are `normalize-authored.test.ts`. The write route and the Rename/Keep buttons are P2b.
- **Declared efforts (P6).** A page names its effort in frontmatter `effort: <slug>`: one bare scalar, read by `readEffort` (`store.ts`) with `series:`' tolerance (a list reads as its first entry) and `readCull`'s trailing-comment and quote strip, onto `WikiPageMeta.effort` and the listing. It is metadata-only in `git-dates.ts`, so stamping it does not move `gitTouchedMs`. The run, the reader and lint use it only when it passes `EFFORT_ID_RE` as written (`declaredEffortOf`, never slugged). `/mdx-explainer` writes it on a page that has none, from the map; a hand edit may set or change it, a retired id included.
  - **Digest.** A declared page is marked `effort=<id> (declared, fixed)` only when the previous map holds the id in `efforts` or `retired`, so the model is never invited to mint a typo. The `retired` ids and names are listed so the model can reuse one. `series=` and `supersededBy=` are hints; `supersededBy=` is a short page id, and a successor outside the active set is left out.
  - **Step 4** (`declaredMoves` + `applyDeclaredEfforts`) moves each ACTIVE declared page into its effort S when the model returned S or the previous map holds it; an older declared page stays out of the map. If the model returned S, emptied or not, S keeps the model's text and state. If it did not, S is restored `quiet` from the previous entry (name, aliases, oneLine, why, next, confidence, parent, related; the re-run steps prune what dangles) or, for an id coming back from `retired`, with the fill values (`oneLine` = name, `why` = `next` = "", `confidence` 0, no aliases or related). Step 3's dangling-reference drop keeps references to a slug step 4 restores.
  - **Step 8** (`retiredEfforts`) writes `retired` = (previous `efforts` ∪ previous `retired`) ∩ declared slugs − tonight's efforts, `{id, name, lastActive}`, where `lastActive` is the newest `gitTouchedMs`/`workedMs` among the declaring pages. An effort the model kept alive with undeclared pages stays in `efforts` when its declared page went quiet. The field is optional, so a pre-P6 map parses. **Known degrade:** a missing or unparsable previous map starts `retired` empty, and an id last seen only in `retired` then becomes unknown (lint warns) until a run returns it.
  - **No series rule.** The normalizer never reads `series:`.
  - **Reader.** `joinWorkMap` moves a map page (in an effort or in loose) declaring another effort out of it (`movedOut`) and into S when S is in `efforts`, keeping its role. A declared page the map does not hold joins S only when it is newer than the run (`pageNewerThanRun`: `gitDirty` — uncommitted or untracked — or created, touched or worked after `runAt`; a clean page's mtime never counts, since a checkout or pull stamps it, so a page with no git dates or a degraded git walk joins only when dirty; a date more than 48 h past `max(now, runAt)` is ignored, `isImplausibleFutureDate`), with its folder's role (`roleFromFolder`) and no `derivedFrom`. Joined pages list first, newest first (`pageNewestMs`, which counts a dirty page's mtime as the reader's update signal does), so the effort page leads with them. A page declaring a retired id leaves its effort and shows on the retired effort page only. The card's board shows only an effort with a page, so one left empty by moves or deletions is off it. The effort page counts «no longer in the wiki» only for map pages the listing lacks, and lists moved pages under «Moved to another effort»; an effort left with no rows gets one note true for its mix of moved and gone pages (`emptyPagesNote`). The card re-joins on a listing adopt with an unchanged `runAt` when `declarationKey` changed, and only then. A retired id's effort page (`lookupEffort` → `retiredView`) shows its name, last-active date and the listing's pages that declare it; the card does not list retired efforts.
  - **Lint check 25** (`effort-unknown`) warns an invalid or unknown id; a retired one is not warned.
- **The `themes` kind (plan `muninn-wiki-theme-map`, P1)** is for a capture-driven wiki (jarvis), declared in its `.wiki-reader.json` (`workMap: {"kind": "themes"}`). `organizeSteps` reads the kind before the gate; the loop, state store, write seam, POST and `organizable` are shared, and the work branch runs as before. A themes run skips the claude-usage ledger and sessions waits: it needs a rebuilt index with `gitTouches` and refuses when no source was created in the window.
  - **Active set:** source pages (`type: source`, under `sources/` or `life/sources/`, not `Sources — *`, not culled, not an attachment) whose `created:` (else first-commit Oslo day) falls in the last 28 days. Hub pages (any linked non-source page, not bookkeeping, not culled) are context only, never members.
  - **Digest** (`theme-digest.ts`, ported from the probe): one line per source, newest first, at most 300 (a warning names the cut); one line per hub two or more active sources link (every printed hub name, hub lines and link targets alike, is unique over that set: the stem, else `folder/stem`, else the relPath; a shorter form a colliding page did not get is refused, `printedHubNames`), with its link count, `updated:` and the active sources created after it; the previous map's themes with member short ids and «+N not active now», and its retired themes. No log.md.
  - **Drift is runner-computed, from frontmatter dates, never `gitTouchedMs`** (the source drafter's `## See also` commit touches every hub it links). A hub qualifies at `sinceUpdate ≥ THEME_DRIFT_MIN_SINCE` (20) and `share ≥ 0.5`; measured on jarvis 2026-10-31 that is 11 of 107 digest hubs (at 5 it was 57). The digest marks qualifying hubs `DRIFT`.
  - **Stored map:** `themeMapSchema`, its own enums (`new|rising|steady|fading`, role `source`, needs kinds `gap|drift|contradiction|shift`), so a work map can never hold them; `WorkMap`/`parseWorkMap` are unchanged. A theme is an effort with `domain`, `hubs`, `readFirst`, `takeaway`, `disagreement`, `weekly`, `trend`; connections become both ends' `related`; worth-a-look items become `needsYou` with `hubs` and a runner-set `count` (a drift item's `sinceUpdate`, else its cited sources); `themes` holds the «AI & tech» and «Life» groups. Coverage: `activeSources`, `hubs`, `driftHubs`, `placed`, `digestChars`, `windowDays`, `warnings`.
  - **Normalize** (`theme-normalize.ts`, its docblock): a theme keeps its majority domain's sources; an unknown hub, a `readFirst` outside the theme and a connection to a missing theme are dropped; non-qualifying drift items go, then at most 2 drift items, then 6 items; every active source no theme holds is in loose.
  - **Trend:** last 14 days against days 15–28: `rising` at ≥ 2× with ≥ 3 recent, `fading` at ≤ 0.5×, else `steady`; `new` when a previous themes map holds the id in neither `efforts` nor `retired`. On the 2026-10-31 jarvis dry run, 1.5× marks 7 of 16 themes rising and 2× marks 5.
  - **`weekly`:** ISO weeks. Every week starting on or after the window start is recounted from tonight's members; earlier weeks are carried from the previous map unchanged (26 kept), marked `partial` when that run came before the week ended (Monday 00:00 Oslo). A straddling week the previous map lacks (a first run, a new or revived theme) is counted from the members in the window and marked `partial`; a missing earlier week (a gap between runs, a theme retired meanwhile) is stored as 0 and `partial`, so the list has no holes. A theme the model drops goes to `retired` with its weekly, `lastActive` (dropped after 26 quiet weeks) and `members`: its last members no theme holds tonight that are still active (`retiredWeekly`). Each night a retired theme's weeks inside the window are recounted from those members, so a loose source stays with it and a source another theme took is counted there once; earlier weeks are carried, the week it was last counted in keeps its `partial` verdict, and no week is added while it is retired. A revived id keeps its weeks and is not `new`.
  - **Readers:** the listing field, the GET and the previous map read through `readMapFile`, so a themes map advertises `runAt` and the GET serves it; lint check 25 keeps `parseWorkMap` and skips it. On a themes map `?effort=` draws the theme page (P3, below).
  - **Join and cache (P2):** `joinWorkMap` takes either kind (`AnyWorkMap`, `isThemeMap` in `join.ts`; overloads type the result per kind). A theme joins with no `why`/`next`, its `takeaway` and `disagreement` get the marker rewrite, every other theme field rides through, and a page declaring a theme joins it as a `source`. The work branch reads what it read before. The client's one map cache (`workMapCache`, `wiki-work-map-cache.ts`) and the card's `workBody` hold either kind.
  - **Card (P2, `themeCardHtml` in `wiki-work-card.ts`):** on a themes map the start slot's card reads «What you’re following»: the summary; **Moving most**, the first three that are not fading, Life apart (`THEME_LEADS`); **Worth a look** (one line for each item with the runner's `count` — «N new since update» on a drift item, «N sources» otherwise; its title is a button that opens the rest: why, action, hub chips and pages; ✓ keys and the done store as on a work map, so a dismissal lasts until the next run); **Also in motion**, the others of those; Fading (closed); the Life section (domain `life`, named by its stored group, open); **Connected** (`themeConnections`: each pair once, `A ↔ B: why`, left end the earlier theme that stores it, with its why; at most 6, picked greedily so a hub no longer fills every row: each next row is the remaining pair whose busier end is in the fewest rows so far, then the fewest rows over both ends, then the earliest pair in the card's order — a hub linked to six themes beside three pairs without it shows in 3 of 6 rows; greedy, not optimal, so some graphs put a theme in one row more than the best pick would), in a closed fold with the number of pairs; then «N sources in 28 days · N hubs». A part with nothing in it is left out. The order inside each part is `themesInOrder` (`theme-order.ts`): new themes first, then the most sources in two weeks (`trend.recent`), then the map's order. Each theme has its sources count and active week (`themeActiveLabel`), «N new in two weeks», a fold with its newest sources, a weekly bar strip over its newest 8 stored weeks (`weeklyStripHtml`: older weeks holding sources read «+N earlier», the week holding the map's run is framed dashed in `--text-primary` as still running while it has not ended at render time (once it has, it reads partial), a partial week dotted in `--text-soft`, each 1px off its bar so a full bar never swallows the frame) and hub chips. The layout (`wiki-theme-card-styles.ts`) follows the card's width, not the window's: Moving most by the class `wiki-th-wide` (from 440px inside the card, `sizeThemeCard`), the lists under it by their grid. No part of the card may be a size container: in Safari's engine every repaint of one throws the reader up the page. The slot state machine and ↻ are unchanged. `lastActiveDays` reads a theme's newest week with a source, counted from its Sunday.
  - **Rail (P2):** `railEffortIndex` marks a theme fold `kind: "themes"`, and the default-open set is per kind (`EFFORT_OPEN_STATES`, `effortMayStartOpen`): `new` and `rising` on a themes map, `EFFORT_MOVING_STATES` on a work map. View options names the toggle «group by theme» on a themes map (`effortsToggleWords`, from the listing's `workMap.kind`, so it holds with the fold off). Acceptance: the theme halves of `join.test.ts`, `wiki-work-card.test.ts` and `wiki-effort-rail.test.ts` (fixture `src/test/theme-map-fixture.ts`), `e2e/wiki-theme-card.spec.ts`, and the themes phase of `wiki-work-card-board.spec.ts`'s contrast sweep.
  - **Theme page (P3, `themeView` in `views/components/wiki-theme-page.ts`):** `paintEffort` picks it by the map's kind; `effortView` (the work map's page) is unchanged, so a work effort page renders byte-identically. It shows In short (`oneLine`, `takeaway`), Worth a look (each item's kind, the runner's `count` through the card's `needCountHtml`, every hub and its uncited sources; ✓ on the card hides an item here as on a work map), Read first, Where the sources disagree (only when stated), every hub (the card shows 4), the sources newest first by `createdDayOf` (undated last), and `weeklyStripHtml` over EVERY stored week (the card shows 8). The strip is drawn on the reader's clock (`now`), so the run's week reads as running only while it has not ended. The crumb names the theme's domain group (`themes[]`) instead of «Efforts»; the Connections pane lists every `related` theme as «Connected themes (N)» (the card shows 6), a retired one as retired and an unknown id as «no longer in the map», then a «Domain» section with the group's other themes; the footer and the confidence tooltip say theme. A retired id opens its retired view (last active, its stored weeks, its `members` and pages declaring it, and a sentence that says whether any in-window source still sits with it); the loading, error and no-map panes say theme and carry the «Themes» crumb when the listing's `workMap.kind` is `themes`, known before the map loads; an unknown id reads «no longer in the map», matched by name slug (`lookupEffort`, generic over both kinds). Acceptance: `wiki-theme-page.test.ts`, `e2e/wiki-theme-page.spec.ts` (with its contrast sweep of the two classes only the theme page paints).
  - **The card's pictures:** `GET /api/wiki/work-map` on a themes map carries `pictures: {<theme id>: {src, id, second}}`, picked by `themePictures` (`theme-pictures.ts`) in the card's order: the best kept slide of the theme's three `readFirst` pages, else of its newest source with one, never one of a video an earlier theme has. A theme without one is left out, and only a slide with text on it counts. It reads the slides' text and nothing else, keeps nothing between requests, and takes the page index that is there, however old (`lastWikiIndex`; it builds one only when there is none). A viewer `slidesShown` refuses gets no field. When the picking fails, the map comes without the field and one warning is logged. The map and its pictures are one body in the client's map cache, so the card draws them at once and nothing on it moves. A repaint puts the `<img>` elements that stood on the card back (`keepPictures` in `wiki-start-cards.ts`), so no picture loads again; a file that did not load leaves an empty box, and the next repaint tries it again.
  - **One log line for an opening of the start page:** the rail asks for the map on every page, so the map's GET cannot say it. The card sends `GET /api/wiki/theme-facts?wiki=` (no `id`) when it draws a themes map for the first time after the browser loaded the page; the route logs the line and answers `{}`.
  - **What each source found (`GET /api/wiki/theme-facts?wiki=&id=[&again=1]`):** the page paints from the map, then `askThemeFacts` (`views/components/wiki-theme-live.ts`) fetches this and puts what comes into the rows that stand. Nothing is drawn again, so a press, a selection and the focus outlive it, and what the reader uses or has at the pane's edge keeps its place (`fillHolding`); rows that wait keep room for the usual number of lines. `createSourceFacts` (`theme-facts.ts`) answers for the pages `joinWorkMap` gives the theme: `found` is the page's first `<Verdict>`, else the closing takeaway of its saved summary, else its opening (`from` says which), cut to whole sentences by `theme-finding.ts`. The saved document's id comes from the applied source proposals (`listSourcePagesAdded`), so only a bot's own wiki has takeaways. All huginn reads of one answer share 1.5 s, six at a time; what came is kept in memory by path and mtime, an opening that stands in for a late or failed read is not. `slides` (source, id, kept seconds, `best`) is left out for a viewer `slidesShown` (`routes/slides-shown.ts`, the page route's rule too) refuses. The route logs one line per opening; every later ask of an open page (a new map or list of sources, or a second try) says `again=1` and logs none. `standIns` counts the openings shown because a saved summary did not come; the page then says so in one line and, when no question is out, asks once more after 35 s (once for each run and list of sources). The marks «New» compare with the sources this browser has stored for the theme (`wiki-theme-seen.ts`): written once at each opening, never at a repaint, and put together with what was there (the 100 themes opened last, and at most 200 sources that a theme no longer has).
    - **Client state is per opening:** `renderEffort` calls `leaveTheme`, and an answer lands only on the opening that asked. A failed refresh keeps the facts it has. `writeEffortPanes` takes a `dress` for this page: it puts each source's own slide button back (the picture does not load again, and the viewer finds its button; another best slide goes into the same button), and keeps the control with the focus where it stood, when it is in sight, since rows above it grow; in a pane that is scrolled it else keeps the first one from the pane's edge down that still stands. A screen reader is told of a chosen stretch and of facts that did not come in one status line after the pane (`.wiki-tf-said`), which no redraw replaces and which is emptied when what it says is no longer on the page. Focus whose control in the section is gone goes to the Sources heading, or to the page's title when the section is gone.
    - **How far back** (`wiki-theme-sources.ts`): 1, 2 or 3 weeks is the last 7, 14 or 21 Oslo days with today; no control when every source is in the last week; not remembered. **New** (`wiki-theme-seen.ts`): the lists live in `localStorage` `muninn.wiki.themeSources.v1` (`{wiki: {theme: relPaths}}`), the tab's baseline in `sessionStorage`, so a reload keeps the marks.
  - **Stories («Where the story turned», `WIKI_THEME_STORIES`, `.theme-stories.json`):** after a themes map is saved, `startWorkMapRun` starts `startThemeStories` on its own: the map's promise, the loop and the button do not wait for it, a throw in it is logged, and it obeys the same stop.
  - **The stories on the theme page:** `GET /api/wiki/work-map` on a themes map carries `stories` (`turns`, `none`, `at`, `model` for each theme in the map that has one) and `storiesAt`, so the texts stand at the first paint. A file that cannot be read leaves `stories` out, with one warning for that version of the file. The listing's `storiesAt` is a key of the client's map cache, so a story saved while the page is open is fetched and drawn like a new map. `wiki-theme-story.ts` draws the section, pure, every text escaped. More than six turns: the oldest stand hidden in the same `<ol>` behind a button, never a new one, one after it, or one that stood open earlier in this opening (`firstTurn` in `wiki-theme-live.ts`). «New» has a key for each turn and one for the line under an overtaken one (`storyKeys`), stored apart from the sources (`openedTurns`). `at` is when the writer last read a source, also on a night that added nothing. The slides come with `theme-facts` as `turns`, for a viewer who may see slides: `turnSlides` (`theme-facts.ts`) takes the kept slide of the turn's sources whose words, on it and in `about.json`, share most with the turn; its place is in the markup from the start.
    - **A theme's try:** a writer call gives turns from the wiki pages, the rules in code (`readWriterAnswer`) take out a turn that breaks one, and a checker call holds the rest against the words spoken (`applyVerdicts`): the part of huginn's document after `## Transcript`, since what stands before it was written by a model. No valid verdict with a piece of what was said, no turn. That piece may stand in any transcript of the call; when the turn does not cite its source, the source is added. A source without a transcript is not given to the writer and stays unread. A theme with no turns is told from all its sources; one with turns gets only the unread ones, and a stored turn is never rewritten, only marked `overtaken`.
    - **Money:** the originals are fetched before the first call. A try is counted in the state file before it is paid for, on the day and the count of that moment: at most six in one Oslo day for a wiki on one machine, over all its runs. A tries file that is there and cannot be read stops the run; only a missing one is zero. A night with no new turn saves what it read, or it would be paid for again. A write of the stories that fails ends the run, and so do two themes in a row that failed at a model, and an API that gives no answer (two themes in a row, or the last one waiting). A document answered with an error is only left out. A call that timed out because the machine slept ends the run. The try is given back only when it was the writer's call; in the checker's, the writer is paid for and the theme has failed. The price in the closing line leaves out calls that failed or timed out. A source that moves to another theme is read and paid for again there.
    - **Order:** most unread sources first, then the themes whose last try failed, the one tried longest ago first. After three failed tries in a row, which can all be on one day, a theme is tried once a week. A theme that is away from the map keeps its failures for seven days after the last one. A stop is no failure, and a failed write is one.
    - **The file:** one that is there and does not read is left alone, and one that goes missing is not made again: during a run, or before it on a machine whose tries file says `saved` (a story of this wiki was saved from here). The warning names the ways on: take the file from the last commit that had it (`git log -1 --diff-filter=d -- .theme-stories.json`: the deletion itself may be committed by then), or delete the tries file. A machine that has only pulled the file takes a missing one for a first run. It is read again before each theme, so a story from another machine is kept and what it has read is not paid for. Each theme is written as it is done, without a commit. The last write marks the themes that left the map with that day (`left`; the story goes 28 days after it) and commits, also when it changes nothing, which takes along what a stopped run left; a quiet night writes and commits nothing. A read source leaves the list, with the theme's next news, when the index knows its day and that is before the map's window. `bucket-mirror.ts` does not know the file, so it does not reach the pod.
    - **A change to the prompts needs a new trial:** `bun scripts/theme-stories-dry-run.ts --wiki <name> --out <file> [--stories <file>] [--only <ids>] [--limit <n>] [--details <dir>]` runs on the saved map, with a price for each call, and writes nothing in the wiki.
  - **Dry run:** `bun scripts/work-map-dry-run.ts --wiki <name> --out <file> [--previous <file>] [--root <path>] [--save-answer <file>] [--answer <file>]` builds its own run config, keeps state in memory, reads the previous map from `--previous` (never the wiki root), refuses an output inside the wiki root by filesystem identity, not path spelling: the path is resolved link by link (a dangling link to where the write would land, at most 40 links), and it is inside when any existing ancestor has the root's `dev` and `ino`, so a case or NFD variant, a symlink and `/tmp` for `/private/tmp` all count, and any resolve error refuses the output. Not covered (a follow-up): a `..` after a component that does not exist yet (`missing/../link/x.json` skips `link`), and a hard link to a file inside the root. The dry run commits nothing. `--save-answer` stores the answer with its prompt and clock; `--answer` replays it at that clock without a model call and refuses when the digest no longer matches. Acceptance: `theme-map.test.ts`, the theme half of `schema-state.test.ts`, `dry-run.test.ts`, `listing.test.ts`, `wiki-work-map.test.ts`.
- **Page map (`WIKI_PAGE_MAPS`, `.page-map.json`, plan `muninn-wiki-map`):** a spot on a drawn map for each page under `sources/`, `concepts/`, `entities/` and `analyses/` (`isMapPage`), in named areas and places. A new page gets its spot at night; a page that has one, and a name, never moves.
  - **The run** (`runPageMap`) has its own hourly check in `loop.ts`, as the decision triage has: once a day from `WORK_MAP_HOUR`, at most three failed tries, both in memory only. A placing that never ends is given up after 15 minutes (`PAGE_MAP_BOUND_MS`): a failed try, and it writes nothing if it wakes later. It waits for no theme map and no story.
  - **The rule** (`placePages`): likeness is the likeness of the words (`mapWords`, the mean of the old pages taken away) plus that of the links, and the eight most like the page decide its area, its place and its spot. With words other than those the drawing was made from, fewer pages land where they belong: the index's `desc` gave 76% on the 82 newest pages, the first sentence 85%. A page with no vector is not placed, since links alone found the right area for only 61–66%. It waits, and the rest of the night is saved. Old pages tell whether the model is down. They are asked for first, and again after five silent new pages in a row and at the end when no new page got a vector: the next old ones, or the first that answered when none is left. When none answers, or more than 20 are without a vector, the run fails and nothing is written. `writtenDay` reads a `created` day that is not in the calendar as none, and the writer refuses a map that would not read again: every later night would stop at it.
  - **Pages that are gone** keep their line, marked with the day, for 60 days. A new page with the title of one that is gone takes over its line, its old day included, so a renamed folder moves nothing. Of several lines with the title, one that went missing tonight goes before one marked earlier, then the same file name, then the longest common end of the path. More than 20 lines with today's mark: the marks are saved and nothing is placed that day.
  - **The file has no other source than git.** One that is missing or does not read is never replaced, and the schema is strict, so a key a newer version adds refuses the file and is not dropped. A search of the whole wiki (`WHOLE_WIKI` in `tracked-files.ts`: «Where else», `wiki_grep`, `wiki_history`) leaves it out, since it has every title on a line of its own; a glob or a path still reaches it, and the two tools say so under the answer when the wiki has the file (`leftPageMapOut`).
  - **What the server answers** (`dashboard/routes/wiki-page-map.ts`; addresses and types in `page-map-types.ts`, which the browser may import). `GET /api/wiki/page-map` joins the file with the index (`page-map-answer.ts`) and draws the land (`page-map-land.ts`, the drawing's formulas and limits); it needs only the file, not `WIKI_PAGE_MAPS`. It answers from `lastWikiIndex` whatever its age, and the wiki is read again three seconds after the last question to the map or to the find box, which share one clock (`dashboard/routes/wiki-list-refresher.ts`). It waits only when there is no index, or once for each version of the file when the index's reading began before the file was saved (`startedAt`, not `scannedAt`) and it does not know a page without a mark; age alone would make every morning wait, since the night reads the index before it writes. With an old index the limit is `INDEX_TIMEOUT_MS`, and the old index answers then. With none it is 20 seconds (a first reading often takes longer than 2.5), then 503 with `loading: true`; a reading that failed is 503 without it. A first reading that was going on when the file was saved is held to the same rule as an old index. An answer can come later than its limit, since a reading holds up the server (3.1 seconds was seen with an old index). Questions that come while a reading goes on after its limit do not wait again. The answer is kept until the file, the index or the Oslo day changes. `GET …/card` gives a page's first sentence and the best slide of its own video, for pages on the map only, and 404 when the file is gone though the index has it. That sentence goes on after the short forms in `src/format/abbreviations.ts` («Dr.») and a single capital after a space, a bracket or a quote («Ann B.»), but still stops at «Prof.», «Jr.», «Ph.D.» and «J.R.R.»; the night's cut (`firstSentence`) stops at «Dr.» and at initials too, and must, since the words pages are placed by must not change. `POST …/opened` counts an opening in `WIKI_PAGE_MAP_LOG_DIR`: 400 without a name (`""` is the one wiki under `WIKI_DIR`, and its line has that name), 404 without a map, 413 over 4 KB.
  - **The page** (`/wiki/map`: `views/wiki-map-page.ts`, `views/page-map/`, all under `src/dashboard/`). `page-map-browser.ts` draws and listens; the files beside it hold the rest without a DOM, so `map-names.test.ts` runs the names over hundreds of views. Names are placed one at a time, the most important first, and while the map moves a name, a title or a number keeps its spot on the land or goes away; when the map rests what is missing is added, or the view gets the names it has when one comes to it directly (`rests()` in `map-keeper.ts`, the choice in `map-rest.ts`). What one looks at stands after the `#`; a choice is a step for Back, a move is not. The menu's row asks `pageMapShown()`, whose answer is kept in memory for ten seconds; a question after that looks at the disk before it answers, so the row is never more than ten seconds behind the file.
  - **A name** keeps the spot in the file while that is on its own area's land; else it stands where its pages stand closest on that land. An area or a place with no page left is not in the answer.
  - **Scripts:** `scripts/page-map-import.ts` made the first file from a drawing and refuses a wiki that has one. `scripts/page-map-dry-run.ts --data <data.json> --root <wiki root>` places 209 pages again and counts how many land where they were; run it after a change to the rule or the words.
- **The `areas` kind (plan `muninn-fag-wiki-areas`, P3)** is for a fag wiki: `.wiki-reader.json` `workMap: {"kind": "areas"}` plus an `areas` block (`areas-config.ts`: the work wiki's name, the area folders, the areas with their tags and words, the fallback, the «Whole wiki» effort ids, the catch-all epic patterns, the Jira project key, epic types and done statuses, an optional `jira.browseUrl` (http(s), P4b), the log join's stop words and scores). muninn's code holds no word list; a block that does not parse refuses the run with the first problem.
  - **No model call** (D3): `organizeSteps` hands it to `buildAreasKindMap`, which loads the inputs (`loadAreasInputs`: the area pages, `log.md`, the work wiki's `.work-map.json` and the pages its efforts list, the snapshot folder `WIKI_JIRA_SNAPSHOT_DIR`) and runs `buildAreasMap`, the prototype's `build-data.ts` rules ported as they were (its docblock lists each fallback chain). Every failure is a refusal. The loop runs it again, whatever the hour or its last success, when the work wiki's map is newer than the stored `workWiki.runAtMs` (`areasMapBehind`). The work wiki's map is its last success, so a failed work-wiki run leaves the previous efforts and `workWiki.runAtMs` dates them; `WORK_MAP_WIKIS` lists the work wiki first, since the loop runs the list in order.
  - **Matching is the cross-wiki matcher's** (D9): `sister:` entries through `resolveCrossWikiPath` and fag-wiki paths in page text through `fagPathsIn`, which cuts tokens around each target spelling and lets the matcher decide. The targets come from `crossWikiTargets` over the whole registry (a root's tail depends on every root) with a `pageOf` that answers for the area pages only. `sources.jira` is read by `sourcesJiraKeys`, its own line reader (D10); `parseFrontmatter` is unchanged.
  - **A majority tie goes to the area first in configured order**; a log-join tie to the effort first in `efforts`, then `retired`.
  - **Stored** (`areasMapSchema`): per area its pages, efforts, epics (catch-alls never), issues (own area, 60 Europe/Oslo calendar days back from `workWiki.runAtMs`'s day, no upper end; `inAreasWindow`, the reader's rule on the same `ids.ts` helpers, D14), people, content-change log entries (45 days the same way, an impossible heading date in none, none a «Whole wiki» effort owns); `wholeWiki`; `unplaced` (P4b: the 60-day issues no area fits; optional, so a map written before it still parses and the overview shows «—»); `pageJira` (every open issue a page cites, any age); `snapshotAt`; `workWiki: {name, runAtMs}`. relPaths and effort ids only, no href and no fag wiki name; dates UTC `…Z` or `YYYY-MM-DD`, never Jira's `+HHMM`.
  - **No work map to the work surfaces.** The listing marker carries `kind: "areas"` (a string), and the client reads it through `workSurfaceRunAt` (`kind.ts`), which takes it for none: no Your work card, no effort rail or headings. `GET /api/wiki/work-map` answers `map: null`, the checks route 404, the decision triage drops it. `GET /api/wiki/areas?wiki=` serves it with `withoutMe` (`WIKI_ANSWER_OWNER` without its `(IDENT)`), `jiraBrowseUrl` (P4b, read from `.wiki-reader.json` at request time, null when unset or the block does not parse; the map stores no href) and, when the file is there but reads as no map, `mapError`; nothing else. Lint check 25 skips an areas map, as a themes map. Acceptance: `areas-map.test.ts`, `wiki-work-map.test.ts`.
  - **Dry runs.** `scripts/areas-dry-run.ts` runs the real organize run through `dryRunDeps` with the registry from its arguments, `--jira` for the snapshot and `--config` in place of the wiki's own `.wiki-reader.json` (its kind, its `areas` block and the `rootAliases` the cross-wiki targets spell its root by); it needs no `.env`, and its clock is the work map's `runAtMs` (read through `readMapFile`) unless `--now` names one. `scripts/work-map-dry-run.ts --wiki <name>` runs the same kind from this checkout's registry and `WIKI_JIRA_SNAPSHOT_DIR`. The real-data comparison is `scripts/areas-dry-run.ts` against the prototype folder's untracked `reference-areas.ts`.
  - **The reader (P4).** The listing carries `areasWiki: true` when `.wiki-reader.json` declares the kind (off the read slice), so the rail knows an areas wiki before its first run. `wiki-areas-controller.ts` fetches `GET /api/wiki/areas` once per listing key (wiki + marker `runAt`) and draws the rail's Areas section ABOVE the rows (outside `railListHtml`, so an empty rail still says so), on by default; View options' map checkbox (`toggle:no-efforts`, one map kind per wiki) hides it. `?area=<id>` fills the article pane (`enterView("area")`): this wiki's content changes and pages, the work wiki's efforts, and the Jira epics with their issues (`<details>`) plus the issues no shown epic holds. Windows of 14/30/60 days count back from `workWiki.runAtMs` with no upper end, as `scripts/areas-dry-run.ts`'s `jira30`; «Without me» hides an issue the GET's `withoutMe` name is assigned to or reported, as the prototype did; both are kept per wiki in localStorage. An effort links to `?effort=` in the work wiki only when `#wikiSelect` offers that name, else plain text. A Jira key links to a listed page whose stem is the key (a stub), else plain. «no map yet», «could not read» (`mapError`) and a failed GET are three states. Words: `wiki-areas.ts` `WORDS`, by the listing's `language`. Status bar bands: `statusBand` (English and Norwegian Jira words, no config). Acceptance: `wiki-areas.test.ts`, `e2e/wiki-areas.spec.ts`.
  - **The rest of the D view (P4b).** The home (`?wiki=` with no `?area=`) of an areas wiki shows an «All areas» table in `#wikiAreasOverview` (`renderStart` → `areasOverviewSlotHtml`; `repaintArea` repaints it when no area is open): per area its pages, content changes, efforts, epics, issues and people, each counted by `areaView` so it always equals the card, then a «No area» row from `unplaced` in the window. The rail's cards start with an «All areas» entry that goes home (`goToStart`), selected while the home shows (`shownView() === "start"`). An effort row in the pane and a «Whole wiki» row in the rail fold out to its fag pages with how each is reached (`sister`, `path`, `jira:<KEY>`, `log`); the open state is kept by effort id in the controller. With `jiraBrowseUrl` every key and epic links to Jira (`target=_blank`), the stub page link second; without it keys behave as in P4. On `?area=` the Connections panel lists the area's pages, people (window and «Without me» applied) and efforts. New rows carry `data-fk`, which `withFocusKeys` and `railControlSelector` key focus by.
  - **The page line (P5).** `GET /api/wiki/page` adds `areas: {workWiki, efforts, issues, jiraBrowseUrl}` on an areas wiki (the reader config declares the kind), off the read slice like `areasWiki`, and only when the page has an effort or an open issue. `areasPageLine` (`page-line.ts`) reads the map and `.wiki-reader.json` through a stat cache (mtime, ctime, size, ino, as `listing.ts`), so a warm request costs two `stat` calls, and a failed read is not cached (the next request reads again); an absent, unreadable or other-kind map gives no field and never fails the page. Efforts are those whose `pages` list the page, «Whole wiki» ones left out (D6); issues are `pageJira[relPath]` (the build's open set, any age), newest `updated` first, undated last. Lookups are by NFC relPath. The client draws it after the twins in the status line (`pageAreasLineHtml` via `pageAreasLineFor`, D9): up to three effort chips (moving first, the rest «+N»), then an «I arbeid» button (`aria-expanded`/`aria-controls`) over up to ten issues and «+N til»; `statusLineHtml` puts that list after «Om siden», so it opens to a row of its own below every control and focus order is reading order (fix round 1). Acceptance: `page-line.test.ts`, the P5 tests in `wiki-routes.test.ts`, `wiki-read-slice-routes.test.ts` and `wiki-areas.test.ts`, and the P5 test in `e2e/wiki-areas.spec.ts`.
  - **On the pod (P6a).** `GET /api/wiki/areas` is in the `wiki-read` group and `WIKI_READ_SLICE_PATHS`. On the read slice it resolves read-only roots only, takes the kind from the map (`readMapFile`; the pod's copy has no `.wiki-reader.json`), serves no work or themes map (`map: null`) and leaves `withoutMe` out; the controller reads an absent `withoutMe` as null. The slice's listing carries `workMap: {runAt, kind: "areas"}` for an areas map (`areasListingField`; the effort file's marker otherwise, below) and never `areasWiki`, so the marker alone shows Areas there. `jiraBrowseUrl` still comes from `.wiki-reader.json`, so keys are plain text on the pod. The P5 page field stays off the slice. Acceptance: the P6a tests in `wiki-read-slice-routes.test.ts`, `zones.test.ts` and `wiki-areas-controller.test.ts`, and `e2e/wiki-nais-read.spec.ts`.
- **The pod's effort file (plan `muninn-wiki-rail-tabs`, slice 5, D35–D38): `.efforts.json`** at a wiki root is the work map and its earlier list with the prose taken out (`efforts-file.ts`): `version`, the map's `runAtMs`, the list's mark `placed`; each living effort's `id`, `name`, `state`, `parent` and pages (`id`, `role`, `derivedFrom`); each entry's `id`, `name`, `state`, `parent`, `lastWork` and pages (`id`, `role`, `source`), and the list's pairs whose both pages are pages of that entry, one record per entry. Efforts and entries in id order, pages and pairs in path order. Its schema is strict at every level, where the map's and the list's drop an unknown key, so the publisher's parse agrees with it on every case of `efforts-file.cases.json`.
  - **Who writes it:** muninn only, through `writeEffortsFile` (`write.ts`), under the per-wiki queue and the write lock, reading the map and the list as they are on disk. The nightly run calls it after its own write (`writeMap` in `run.ts`), and the history, series and rest scripts after an `--apply` (`efforts-script.ts`). It writes only for a work map whose list has the mark; no map, another kind or no mark removes a file that is there, and a map or list that cannot be read leaves it. Unchanged bytes are not written again; nothing is committed (the file is derived, and both wikis' `.gitignore` name it). A failure is logged and stops nothing. The temp file's prefix is `EFFORTS_TMP_PREFIX` (`isWikiWriteArtifact`).
  - **The day:** `lastWork` is the Oslo day (`osloDay`) of `earlierLastWorkMs` over the entry's listed pages, unpublished ones included. A writer with no worked times (a script run with no `CLAUDE_USAGE_URL`) keeps the day the file has for an entry and gives a new one its git day, or the day would follow whichever writer ran last. The stored earlier file still holds no day (D23): `lastWork` lives in `JoinableEarlierList` (`join.ts`), the type the route hands on and `joinWorkMap` takes, which reads it as noon UTC on that day when the listing gives the entry's pages no worked or git time.
  - **Who reads it:** the publisher (navikt/melosys-muninn) filters it to the published pages, checks and uploads it; the pod's mirror admits it (`ROOT_HIDDEN_FILES`). On the read slice the listing marker is `workMap: {runAt, earlierAt, slim: true}` (`effortsListingField`, an areas marker wins), and `GET /api/wiki/efforts` (`wiki-read`, `WIKI_READ_SLICE_PATHS`) answers in the work-map GET's shape (`effortsGetBody`: empty prose, no needs-you, no activity, `organizable: false`). The client keeps `slim` in `wiki-shell-state.ts` through every call that sets the map's times, fetches that route on it (`getWorkMap`), and keys its cache on it; the rail draws it unchanged, and the head card and the effort page leave out activity, confidence, the theme, related efforts and the run time on it. Acceptance: `efforts-file.test.ts`, `listing.test.ts`, `wiki-work-map.test.ts`, `wiki-work-map-cache.test.ts`, `wiki-efforts-slim.test.ts`, `e2e/wiki-nais-read.spec.ts`.

## Status run (`status-sweep/`)

`src/wiki/status-sweep/`, `STATUS_SWEEP_BIN`, `STATUS_SWEEP_WIKIS`. mimir plan `muninn-wiki-status-loop`, PR 1. A daily run of claude-skills' plan-status-sweep script over each listed wiki's open plans (`plan_status` `proposed`, `ready`, `in-flight` or `blocked`, `.md` and `.mdx`, from the index), with `--json --write-facts`.

- **The contract.** `parse.ts` reads the script's JSON by the contract in the skill's `SKILL.md` («The JSON contract»): `version` 1, `meta` an object, `report` an array of rows with a string `page`; nothing else is checked, so new fields pass. Exit 0 with JSON is `success`; exit 1 with JSON is `partial` (only the facts write failed: the result is kept, `meta.facts.error` is the attempt's error); a non-empty `meta.facts.searchFailures` makes any JSON run `partial` too, its error the count and the first key's message (a rate limit, seen live); a PR lookup that failed to answer (`lookup-failures.ts`: a timeout, a rate limit, any text but «Could not resolve…») does the same, while a ref GitHub has no PR for, and a release lookup that failed for a PR that was read, do not; two or more such lookups in a run where GitHub answered about no PR make it `failed`, so the last good result stays (`meta.prLookups.answered` is 0: only a PR's own `gh pr view` answers, never a key search that returns it, because that search has its own quota and still works when every `gh pr view` fails; the loop always passes `--write-facts`, so each PR a search returned gets a lookup of its own; for a script without that count, no row holds a PR in `prs[]` or `untracked[]` and no lookup said «Could not resolve…»); any other exit, no JSON or another `version` is `failed` with the first stderr line, and the stored result stays. `src/wiki/__fixtures__/status-sweep-output.json` is a copy of the skill's `scripts/fixtures/sweep-output.json`: copy it again when the contract moves.
- **The child.** `bun --no-env-file <bin> … --wiki <root> --wiki-name <name> --muninn <planCardMuninnUrl> [--jira-dir WIKI_JIRA_SNAPSHOT_DIR] <pages>`, through `runProc` with `processGroup: true` and an allowlisted env (`PATH`, `HOME`, `TMPDIR`, `GH_CONFIG_DIR`, `XDG_CONFIG_HOME`): `gh` finds its stored login through `HOME`, and no token of muninn's reaches it. Timeout 15 min (measured 2026-12-12: mimir 72 pages in 98 s, melosys-kode-wiki 53 in 165 s). `runProc`'s `signal` option is the stop: an abort kills the group as the timeout does and rejects with `ProcAbortedError`. Just before the child starts, the run records an `aborted` attempt (no `finishedAt`) with its `owner` (`process.pid` and a random id per module load), which its ending replaces; a run stopped or killed after that leaves it, so stop writes nothing. Once spawned (`runProc`'s `onSpawn`, whose throw `runProc` logs and ignores) the attempt is recorded again with the child's `pgid`. The store keeps one row per `startedAt`: a write replaces every row with its start, and an unfinished write never replaces an ending.
- **Run spacing: one rule** (`spacing.ts`, `decideStatusSweepStart`; its header is the state table). One run at a time across wikis in this process (`startStatusSweepRun`: the same wiki joins, another wiki is `busy`), and a child starts no sooner than `STATUS_SWEEP_RUN_GAP_MS` (60 s, one search window) after the newest end of any listed wiki: the sweep holds its PR search to 25 calls a minute only within its own process, and GitHub allows 30. A trusted unfinished attempt (started within 20 min of now, either side) is this boot's flight; an orphan (`owner.pid` this pid, another boot: a `bun --watch` restart re-boots in place, same pid, module state lost, no exit hook); another live process's (`kill(pid, 0)` succeeds or EPERM), which is never killed and reads as in flight (route 409, the tick ends, the run's spawn check refuses); a dead process's; or an unowned one (written before owners), waited for while its group is alive and never killed. The run's spawn check, just before the child and again after each kill and wait, SIGKILLs an orphan's or dead owner's live group and ends its attempt, ends one whose group is gone (exited, or a zombie leader: EPERM on the group) at the moment it is first seen gone, and then waits the full gap. Every interval (the gap, the loop's 30-min spacing, Run now's cooldown) reads a timestamp in the future as now at its first sighting, so a clock moved back holds a request for at most the interval (per boot: the sightings live in memory). Two processes can still both pass the spawn check in the milliseconds before either writes its start: the record is no lock.
- **What it keeps.** `~/.muninn/status-sweep/<wiki>.json` (the sweep's stdout) and `<wiki>.state.json` (the newest 10 attempts: start, end, outcome, error, `staleError` from `meta.stale.error`, page count, `slept`; older failed or aborted starts are kept past ten until two are held, so slept runs cannot evict them; and `lastSuccessAt`, which a partial run also moves). A wiki with no open plan starts no child (the script takes no empty list) and records a success with its result removed. The facts file is the script's own write, git-ignored in both wikis, so the run joins no write queue and no commit.
- **When.** `createLoop`, a check every 10 min (first 2 min after boot), on the write owner only: `statusSweepDue`: no start within 30 min of the last one of any outcome (`STATUS_SWEEP_RESTART_SPACING_MS`: a `--watch` restart re-boots in place with no exit hook, so the run's child keeps running with its `aborted` start recorded, and the next boot checks 2 min later; a start in the future holds 30 min from its first sighting), then the work map's `workMapDue` (past `WORK_MAP_HOUR` Europe/Oslo, no success in 20 h, under two failed or aborted starts since the day's hour; a timeout the machine slept through, measured as the work map's against the 15 min limit, is stored `slept: true` and not counted). A due run waits inside its tick until the machine has been awake for two minutes, then asks the due rule again; after slept runs it needs the work map's longer wait (`statusSweepAwakeNeededMs`), and with more than two minutes of it left the tick goes on to the next wiki and a later tick asks again. While a tick waits, the wikis after it wait too. Every tick looks at the clocks (a skipped one through `onSkip`), so the minutes awake count from the first tick after a sleep at the latest. Run now never waits. Off under the work map's gates, keyed to its own two variables, plus a `STATUS_SWEEP_BIN` that is relative or names no regular file (a directory is refused).
- **The routes** (`routes/wiki-status-sweep.ts`, the `wiki` group). `GET /api/wiki/status-sweep?wiki=` reads the state files and probes the recorded pids: `{wiki, configured, off?, state, stateFault?, result, running?, busyWith?}`; `stateFault` says why a state file that is there could not be read (`readWithFault`; `state` beside it is what this process last recorded, else null, which the due rule reads as no run; the next run writes the file again); `running` (`{wiki, startedAt}`) only while this wiki's run is in flight, `busyWith` the other wiki whose run is (here or in another process), never both. `POST /api/wiki/status-sweep/run?wiki=[&force=1]`: 415 non-JSON, 403 readonly instance, 400/404 the wiki, 403 `{error, readonly: true}` a readonly root, 403 `{error, off: true}` the gates or an unlisted wiki, 202 `{joined: true}` this wiki's run in flight in this process, 409 `{error, running}` another wiki's or any run of another process, 429 under 10 min after the wiki's last start (a future start: its first sighting; `retryAfterMs` at most 10 min) unless `force=1`, else 202.
- ⚠️ Built for `MUNINN_AUTH=off`: on an authenticating instance the sweep's GETs back into muninn are refused, and the script reports that as `meta.stale.error` rather than failing.

**Sources and the Sync tab** (`sources/entries.ts`, `routes/wiki-sources.ts`, `GET /api/wiki/sources`): mimir plan `muninn-wiki-status-loop`, PR 2. The Your work card (a work map's, never a themes card) has a tab row, Overview and Sync, and a pill from the worst source; `/models` has a Sources card with the same list (`GET /api/wiki/sources/overview`, the wikis in `WORK_MAP_WIKIS` and `STATUS_SWEEP_WIKIS`, each body with the Sync tab's own `syncListHtml`).

- **The rows.** `buildSources` (pure) turns one `SourceFacts` into ten entries, the plan's «The sources and their clocks» in order: work map, GitHub check, facts file, status sweep result, Jira snapshot, decision triage, Stale check, running muninn, repo sync, search index. Each has `at`, `ageMs`, a budget (amber and red ages, either null), a tone and a refresh: a Run now button (`status-sweep`, `work-map`) only where the run's own gate passes, else a sentence. `routes/wiki-sources.ts` reads the facts from the in-process state the existing GETs read, and spawns nothing: the card check's cache through `cardCheckCacheView` (no ask), the boot line through `lastOwnBootLine` (the last line `GET /api/wiki/boot-line` read in this process; null before the card first asks), the newest Stale check verdict (`newestStaleVerdictAt`), the repo sync ledger. A reader that throws gives its own row's off or amber answer, never a 500. Two rows decide by table (`entries.ts`): the status sweep's `SWEEP_TABLE` (last success × the newest attempt: live here, live in another process by `spacing.ts`'s own rows 3-4 test through `statusSweepLiveness`, unfinished and dead, or ended by outcome, newer than the success or not), and repo sync's `REPO_SYNC_TABLE` (last success × `/models`' own `syncTone`, computed in the route, so the two never classify one ledger twice).
- **Off is not red.** A source this machine does not have says «not set up on this machine» or «not recorded» and is `off`; the pill counts only good, amber and red, and reads `off` when nothing is recorded. A fault (a failed or partial newest run, a triage night not `ok`, a sync error, an unreadable Stale check, a restart, a damaged status sweep state file) is at least amber. The GitHub row is amber while the newest query for a repo the map asks for failed less than an hour ago, per repo (`cardCheckCacheView`), also before any answer.
- **Jira.** The Jira row is `meta.jiraSnapshot` in the stored sweep result, the snapshot's newest issue change (huginn records no refresh time), named so, and amber after `JIRA_SNAPSHOT_AMBER_MS` (2 days, a first guess); never red, never fetched (D2).
- **The client.** `wiki-sync-tab.ts` renders the tab row and Sync, pure; `wiki-start-cards.ts` keeps the tab per wiki in localStorage (`muninn.wiki.workTab.v1:<wiki>`), reads the sources once per card on the slot and again when Sync opens on an answer over a minute old, and polls every 4 s while a run shows in flight on an open Sync. Overview's panel is the card's markup before tabs, unchanged; only the chosen panel renders. The boot line stays the card's last child and is hidden on Sync by CSS. `[data-src-run]` is in `WIKI_READONLY_BLOCKED_SELECTOR`.

**The Status tab** (`status-sweep/verdicts.ts`, `status-row.ts`, `page-hash.ts`, `routes/wiki-plan-status.ts`, `views/components/wiki-status-tab.ts`): mimir plan `muninn-wiki-status-loop`, PR 3. A third tab between Overview and Sync, one row per open plan by the index.

- **Two halves.** The swept half is the stored sweep's row for the page (`~/.muninn/status-sweep/<wiki>.json`); the current half is read from the page file on every `GET /api/wiki/status?wiki=`: `plan_status`, `status_date`, the decoded `status_note`, the content hash and the whole-file hash (`sha256` of `Bun.file().text()`, the base a write sends). `page-hash.ts` ports the sweep's content hash and note decoding; `page-hash.test.ts` runs the skill's fixture pages (`__fixtures__/content-hash*`, copies: copy them again when the skill's rule moves).
- **Verdicts** (`planVerdicts`, `VERDICT_TABLE`; the header is the table). Raw fields only, never a flag's `text`. Own key = a Jira row whose `source` is `owns` or `strong`; `fallback` feeds only «Jira task done». A field a verdict needs that is missing or of another type makes it `unknown`. «A line is behind» and «PR not on the page» hide once the content hash differs, «Prod claim to check» once the decoded note differs. The Jira verdicts (Close, Jira task done, Jira is behind, PR not on the page) are on only where `.wiki-reader.json` declares a `jira` tracker with a project (`wikiHasJira`), and «Facts moved» then also reads the own keys' change days. «Prod claim to check» is on only for a wiki in `STATUS_PROD_CLAIM_WIKIS` (off everywhere by default); off, the row shows nothing for it. «A line is behind» is gated the same way by `STATUS_LINE_BEHIND_WIKIS`. «Quiet» waits on the others: any yes or hidden makes it no, and any unknown makes it unknown. The current `status_date` is read by `statusDayOfPage` (`status-day.ts`, rule D): the last top-level `status_date:` line's value as written, read once as YAML reads a scalar (so `"2026-12-01 # x"` is no date), then a bare day, or a timestamp (`T`/space, `HH:MM[:SS]`) as its Oslo day, in years 0000–9999; the index's `readStatusDate` still takes only a bare day, and reads `"2026-12-01 # x"` as 2026-12-01.
- **A failed PR lookup** (rule U). The row's unanswered lookups are `notChecked` and show as «not checked: app#12»: a «no» such a PR could have changed reads `unknown`, so the row is never «Quiet» nor «nothing behind». «Facts moved» stays «no» when `status_date` is the sweep's day or later (`sweptAt`), so Still right clears it. A PR that was read but whose release lookup failed is `releaseUnknown`, shown as «release not known: app#13»: it makes «A line is behind» unknown, and it keeps the row from «Quiet» and «nothing behind» also where both release verdicts are off. «Prod claim to check» matches a failed PR to the note by number (`noteNamesPr`), unless the note writes it with another repo as the sweep reads one (`owner/repo#n`, a pull URL, an alias or a lowercase hyphenated name). The Discuss text writes both lists out in the verdicts' words (`failedWords`). The lookups come from the script's `report[].failedLookups` (`{id, failure}`, a bare `#n` and a note-only PR included); a result without that field is matched from the run's `meta.facts` to the PRs the page names now (`withFailedLookups`), which misses a PR only the note names and a failed bare `#n` no page names in full.
- **The newest sweep failed**: `lastFailure` on the list (the newest attempt that is not `aborted`, when `failed`; a run in flight is stored `aborted` too, and the Sync row reports both) shows as a line under «swept <date>», with the machine's sleep named when that was why.
- ⚠️ A `prod-claim` flag's `pr` can be absent from `prs[]` (a PR only the status note names): the verdict reads the flag alone and never joins it against `prs[]`.
- **Writes.** `POST /api/wiki/plan-status?wiki=` `{relPath, action: "still-right" | "set-status", status?, baseHash}`: `setFrontmatterScalar(…, "status_date", today, {bareDay: true})` (a day written bare, as `setPlanStatus` writes it) or `setPlanStatus`, through `writeWikiPage` in no-log mode with the row's whole-file hash (409 `stale` when the page changed), refreshing the index. Commits follow the series editor's rule whole: `seriesCommitterWarning` null → a sync loop or sweeper commits it; else the route commits the page itself (`[status] <action>: <relPath>`, no push) only when `seriesSelfCommitBlocker` is null, and otherwise the 200 carries `warning`. melosys-kode-wiki has no git remote (checked 2026-12-12).
- **The client.** The list is read when the tab opens and after each write (a write that closes the plan patches its row and waits for ↻). Set status is a `<select>` whose change is the write; Still right and Set status render disabled on a read-only instance or wiki and are in `WIKI_READONLY_BLOCKED_SELECTOR`. Copy Jira comment copies `jiraComment` (`jiraCommentText`, Norwegian, a fixed template) to the clipboard.

**The Respond tab** (`work-map/respond-score.ts`, `respond-queue.ts`, `views/components/wiki-respond-tab.ts`, `wiki-inbox-answer.ts`): mimir plan `muninn-wiki-status-loop`, PR 4. A tab between Overview and Status: the map's Needs you items and the decision inbox's cards in one queue, built in the browser from what the card already fetched (the map, the GitHub check's answer, the inbox, `GET /api/wiki/status`); no route of its own.

- **The score** is a rule (D4), numbered in `respond-score.ts`'s header and checked cell by cell in `score-rules.test.ts`. `DUE_SCORED` is false: a `due` shows as «not scored yet» and gives no points or band until ten real `due` values have been read against their pages.
- **Overtaken** (D6): a Needs you item whose GitHub entries are all merged (an entry with no state takes the stored sweep's, when exactly one swept PR of its pages has that number). Its Done writes the card's own done store (`muninn.wiki.workMapDone.v1:<wiki>`), so the item leaves Overview too. A question card is never overtaken.
- **Sweep facts on a Needs you row** (the queue's rule 10, `RespondItem.sweepFacts`): under GitHub's notes, one line per PR the row's check reads as merged and whose check entry names its repo, `In prod: #n since DD.MM (release <tag>)`, `Not in prod: #n is in no published release yet`, or `Merged DD.MM: #n, this repo has no release` for a repo the wiki lists under `noProd` (`StatusPr.noProd`; a prod state the sweep did read, in prod or not, wins over the flag), from the stored sweep's entry for that PR on the first Status row that lists it as MERGED (`StatusPr.inProd`, `release`, `releaseDay`); then «Close the plan?» with the verdict's reason, for the first of the item's pages that has it. A state the sweep lacks adds no line. The lines move no score and no group: only Overview's strike overtakes (D9). Each line's tooltip names the sweep's time, because the sweep is a stored run and GitHub's note above it is a live check: nothing bounds how much older the sweep is. Every Needs you row has Done, in a band too.
- **`due` and `waits`** are optional on a Needs you item in the answer schema, the prompt, the normalizer and the stored schema; a map written before them still reads.
- **Take the default** sends each default-lane card's recommendation through the inbox's one-card POST (`postInboxAnswer`), one at a time, 30 s each; a lost reply (`write-reply.ts`), a timeout or a 403 stops the run and the rest are «not sent»; the lost one is settled as an inbox answer is, and the box shows the outcome. A card with an unsent note in the inbox is left out: the confirm step lists it, and the run reads the notes again before each card. There is no bulk undo.

**Ask about a row** (`status-sweep/status-facts.ts`, `discuss-body.ts`'s `statusRow`, `wiki-status-tab.ts`'s Ask): mimir plan `muninn-wiki-status-loop`, PR 5. A Status row's Ask is a plain link to the plan page with `&ask=status`; `wiki-discuss-tab.ts` reads it once at load, `wiki-explained.ts` opens the page card there with `STATUS_ASK_QUESTION` in its box, marked to send an Edit turn (`fillCardBoxForEdit`: «Send as edit», by «Change the wording»'s rule, so a box that no longer starts with the question sends Explore), the address drops `ask`, and that page's whole-page turns send `statusRow: true` for the document's life. Where Discuss is off the address drops `ask` too, and nothing opens or is flagged. The facts section's line about a body line that is behind follows whether the turn can propose an edit: an Edit turn, or an Explore turn whose rules have no paired Edit-only markers (`rulesSplitForEdit`, the scan `rulesForMode` uses).

- **Only the flag crosses.** A body with `statusFacts` is a 400; a trace turn refuses `statusRow`. The engine builds the text each turn (`statusFactsFor`, the same `statusRow` as the list over the stored sweep and the page the turn reads) into the pack's `statusFacts`, and `renderAgentTurnPrompt` fences it as data under «The page's status row». At most `STATUS_FACTS_MAX` (2,000) characters, cut at a line end with a marker; Jira keys come before PRs, so a long PR list is what the cut takes (measured 2026-12-13: 9 of 73 mimir rows, 9 of 56 melosys-kode-wiki rows).
- **Never an error.** No stored sweep, a page the sweep has no row for, a page that is not an open plan, and a status run that is off (`statusSweepRunnable`'s reason) are each said in the text; a read that throws becomes a line too.
- **Status changes stay on the row.** Apply still refuses any edit in the frontmatter; the section tells the agent to name Set status or Still right instead. The copy-prompt handoff route parses the flag and ignores it.

## Decision triage (`src/wiki/decision-triage/`, `DECISION_TRIAGE_REPO_ROOTS`)

Each night a tool-less model call reads every open `<Question>` with an id on the wikis in both `WORK_MAP_WIKIS` and `WIKI_ANSWER_WIKIS` (a `work` map only, no readonly root: `triageScope`, read at each check), and appends a verdict per card to `~/.muninn/decision-triage/<wiki>.jsonl`. It writes no page and closes nothing, and no reader shows a verdict yet (plan `muninn-wiki-decision-triage`, P2; the inbox is P3).

**The model call is off (D19, 2026-11-06).** The gate needed 8 positives and history held 6, so the stop trigger fired. One switch, `NIGHTLY_MODEL_OFF` (`scope.ts`), makes the nightly deps pass `call: null` and sets the loop's failure line to match: the night still gathers facts and writes a card line each, `NO_VERDICT` with reason `MODEL_OFF` (an `ANSWERED` line is unchanged), and its run line carries that reason: `ok` when every unanswered card gathered (or there was none), `partial` when some gathered and some did not, and `failed` when none did, which the state counts as a failed attempt and retries under `WORK_MAP_MODEL_FAILURES_PER_DAY` (review F6, 2026-11-16). A `partial` or `failed` model-off night logs one `log.warn`, as a night with the call on does. Every line of such a night carries `promptVersion: "off"` and `model: "none"` (`MODEL_OFF_VERSION`, `MODEL_OFF_MODEL`), so no reader of the current prompt's lines (the day, the answer window, the floor, the nights) counts it, and a retry's clock starts at its own first night; the score counts them apart as model-off lines. `--replay` keeps the real call, and `--since` is off by decision (an `OFF:` line, exit 2): part (2) has no verdict to score, and P3 orders the queue by rule. The text below describes the judge as built, kept for a retry.

| File | What it owns |
|---|---|
| `schema.ts` | the zod verdict, the two log lines, `DECISION_TRIAGE_PROMPT_VERSION` and its frozen date |
| `git.ts` | the one way page text reaches git: the token and repo-name checks, `--literal-pathspecs`, the allowlisted env, the line and byte caps, the group kill and race that bound a call, origin matching, the default branch, the fetch |
| `facts.ts` | `WikiView` (today's index, or one commit's tree), the page half and card half of the facts, live answers as of a moment |
| `cards.ts` | which cards a night reads |
| `prompt.ts` | the frozen system prompt, the batch message, the 25-card and 120k limits |
| `run.ts` | one pass: repos first, the `ANSWERED` branch, the batches, the run line; `realDecisionTriageModel` and its `BotConfig` |
| `log.ts` | the append and the tolerant read, the state store under `state/` |
| `scope.ts` | which wikis the triage covers, one definition for the loop and both scripts, and the one builder of a night's real deps |
| `loop-deps.ts` | the real half of the pass `work-map/loop.ts` starts, the two-missed-nights warning, the failed run's record |
| `replay.ts`, `baseline.ts` | a card as of its own answer; the baseline split into cards with no label, and labels for the scorer |
| `history.ts`, `floor.ts` | a card as answered from git; the floor on the run line |
| `score.ts`, `part2.ts` | pure: the label, the figures, both headlines, the nights; part (2)'s plan and assembly, which hold labels, so only the score script imports `part2.ts` |

Rules a caller can get wrong from outside:

- **Labels reach only the scorer.** `readBaselineCards` hands on seven fields. `facts.ts`, `prompt.ts`, `replay.ts` and `run.ts` import nothing that reads a label, and a test flips every label and compares the prompt byte for byte. `--dry-run` reads no label.
- **Never print a verdict on an open card.** The run script prints counts by kind. A replayed card can still be open, because its first answer can be a not-sure, text only or a colleague's, so the score script's hand samples take only cards closed today or answered today by the owner's real choice on today's wording (`cardDoneToday`, `handSample`); a card not on today's page counts as open, since it may have moved, and a group as owner counts closing alone. `--final` refuses before the final scoring: day 28, or the first scoring on or after day 14 that holds the floor. Rune reading a verdict on an open card would anchor the answer the judge is scored on.
- **The prompt is frozen.** A change takes a new `DECISION_TRIAGE_PROMPT_VERSION` by hand, which writes a new `replay-<version>.jsonl` and restarts part (2): card lines carry `promptVersion`, and the day, the nightly medians, the flips, `SETTLED` later answered and the scoring record read only the current version's lines (a line with no version counts as older), with the headline saying how many it left out. Answers count from `answerWindowMs`, the later of the day after the frozen date and the current version's first run line of any outcome. The run line's floor reads the same window, its own line included on a night the model ran (a model-off line opens no window); `--since` may reach back and is cut there, and a later day is refused, since it would count fewer answers than that floor.
- **`--out` and the log are different sinks.** `scripts/decision-triage-run.ts` writes only `--out`, keeps no state and refuses a path inside the wiki root or the log folder (`outInsideLog`: a folder not there yet holds nothing, but a path under its name still counts, because the append would create it), because the first `ok` line in the log starts part (2)'s clock. It also refuses a wiki `triageScope` does not cover, before any spend.
- **The pass runs beside the work map's check, never inside it.** The tick starts it with its own guard and hourly check and does not await it, so no triage state holds `checking`, the work map's wake retry or its `refused`, and a stalled work map does not hold the triage. It has no wake check and no wake retries: a refusal waits for the next hourly check, so at most one run line per wiki per hour past `WORK_MAP_HOUR`, plus one per restart. The whole pass is bounded by `TRIAGE_PASS_BOUND_MS` (2 h): past it the run's signal aborts, the wiki records a run line (`failed`, or `partial` if verdicts landed first), and the guard stays held until the pass returns. Shutdown aborts it and `stopWorkMapLoop` awaits it within its `waitMs`.
- **The label reads the card at its first answer**, by the first version's hash and time, and takes its choice from what that author settled on within 10 minutes. Reading the card at the correction's time instead moved one card from no label to «other» on the baseline's data (15 and 94 against the measured 15 and 93).
- **A refusal is not a verdict.** No repo resolving writes `refused` with reason `no-repo`, no model call and no clock, and retries at the next check. A throw while resolving repos refuses too, and so does a wiki with no `.md`/`.mdx` page in its index or none of its in-scope pages readable. Pages with no open card are a legitimate `ok` with 0 cards, and so is a night with only `ANSWERED` lines.
- **What a night records.** `failed`: cards went unjudged and none was judged, whatever stopped them (gather, batch, a malformed or absent verdict, the size limit); it retries once. `partial`: a batch or a gather fell over beside verdicts that landed; the state store records `ok`, so it keeps what landed and does not retry that night. A card the model dropped or got malformed beside verdicts is `partial` too; one over the size limit beside verdicts stays `ok`, with a reason. Every night that is not clean has a `reason` counting what happened and one `log.warn`; a clean night has neither. **The memory guard** (`RSS_GROWTH_GUARD_BYTES`, 2 GiB) stops gathering, card by card with reason `MEMORY_GUARD_REASON`, once the growth triage itself made that Oslo day reaches that much: each pass (a wiki, a retry, Run now) measures from its own start and adds what the day's earlier passes grew between their own start and end (`rssDay`, `loop-deps.ts`); growth between passes, from captures or other loops, never counts. The budget is module state, so a restart starts a fresh one. It reads growth, not level: the pass runs inside the server, which stood at 5.24 GiB on a laptop, and the old 3 GiB level check gathered nothing on 7 of 11 nights (review F5). The run script's own pass measures from its own start; replay, its own process, keeps the 3 GiB level check (`overRss`), on `ReplayDeps.rss` (the process's own by default): `facts.test.ts` passes `() => 0`, because the unit chain's first link is one bun process that can stand over 3 GiB (measured on a laptop; CI's shards stay below), where the guard refused every card and 24 replay tests failed. A pass that throws or hits its bound writes a run line with the pass's own run id and `at`, so its card lines are no orphans, and its real counts (`TriageProgress`): `usage` counts calls answered, not one in flight, `cards` counts card lines logged where a finished run's counts the open cards, and `reason` gives both. Verdicts logged before it make it `partial`, so the next check does not re-judge them; none make it `failed`. A stop writes no line and counts no failure, on every path.
- **A failed read is not an empty one.** `git grep` exits 1 on no match (`GitResult.exitCode`); any other exit, or none, puts `searchFailed` (`timed out` or `git error`, fixed words, since stderr names paths and varies between runs) on the token, the repo or the page, and the prompt says it is not absence. On a page it names the list, `linkedFrom` or `logEntries`, and a list named can be short rather than empty. On a repo, a failed tip read comes with no `tipDate`, and a failed read of the subjects marks the repo and keeps its `tipDate`. A past moment never carries today's tip, nor today's failure to read it. A file a commit does not hold (`fatal: path …`) is plain absence, any other `git show` failure throws `GitReadFailed`; a page read refuses its card with that reason, never «the page is not in that commit». `cat-file` tells `Not a valid object name` (the commit is not in this repo) from a read that failed (refuses as that). `fetch.failed` takes the same two words. `--dry-run` counts `searchFailures`, the cards whose message holds a mark or a `lookup failed`. A repo found under the roots only: a timeout while resolving it (`findRepo`, `defaultBranch`) still reads `found: false` with that step's reason, and tonight's `log.md` comes through the file seam, where any read error is null. A failed history read of the card gives `addedCommit: "lookup failed"` and no `subjectsSinceCard`, where `"none"` means uncommitted. A token no path can be (a URL, a climb out of the repo: `outside repository`, `Invalid path`) is only grepped and marks nothing. `addedCommit` searches `id="…"`, not the whole tag, so a later `to=` does not move it.
- **`cardAsAnswered` reads a page's whole log.** No count: an old answer needs the oldest commits, and a cap read a 112-commit page as `after-answer`. The call's timeout bounds it. A git failure on the log or on a commit reads `unreadable`, apart from `no-history`; a commit that deleted the page is neither. `labelsSince` sets `fault` on a root with no readable `HEAD`, before the answers are asked for, and when every answer read `unreadable`. `--since` and the floor refuse on a fault (a setup fault cannot read as a result), report modes print it and go on, and every run prints the no-history and unreadable counts.
- **A replay keeps a verdict only for the message it answered.** `replayDigest` is the prompt version plus the card and page as a call alone renders them, stamped as `messageDigest`; a line with another digest or none is not kept, and the key holds the wiki. So fixing a variable or a fact and re-running re-judges what moved, for a call each, and prints kept and re-judged. A fetch that fails on one run and not the next changes the message too. A `gc` does not: `subjectsSinceCard` and `pathLastChanged` carry `%H` cut to 10, since `%h` follows the packed object count, and `addedCommit` the full sha.
- **Part (2) decides what it can before the model.** `part2Plan` reads the day and the floor with no verdict, and `runPart2` calls the model only when `part2Stop` is null, so `TOO EARLY` and `TOO FEW` spend nothing and fix no verdict. A nightly `SETTLED` or `VOID` later answered blocks a pass whatever the hand sample; with fewer than 5 read and none later answered the headline says «not judged». The headline itself counts refused, failed and absent wiki-nights, says when the rule matches or most catches are `ASK_OTHER`, and today counts as absent only an hour past `WORK_MAP_HOUR` (`todayNightDue`).
- **Part (2) has one decision point (`scoringGate`).** A real `--since` from day 14 goes on `part2-scorings.jsonl` in the log folder, written before a result can print. The first such scoring decides, whatever it reads (too few and not scored included); after it nothing runs before day 28, the same day included, and after a pass nothing runs at all. The first scoring at or past day 28 is the final one, once. `TOO EARLY` and `--dry-run` record nothing and count for nothing. A broken record line or an unreadable file refuses, since reading it as empty would re-open the decision. `--hand` on a recorded pass or miss adds the sample to its stored figures once (`amendWithHand`) with no replay: it can only hold a result or turn a pass into a miss.
- **Bars read raw shares, and the headlines print what they read:** one decimal, more where one decimal would land on the bar or the rule's share (`shownPct`), with the bars on the line. `sharePct` is the contract's whole number and no headline prints it. Part (1) reads `shareRaw` and refuses its bars on a base other than 14 positives (`NO BARS`), and each night's share pools its wikis, so a small wiki at 0% and a big one at 60% read 50%, not 30%. Only float noise is forgiven (`atMost`): the median of 20% and 40% is exactly 30%.
- **`parseRecommendation` matches a choice by exact case**, at the start of the text after the marker, and skips fenced blocks: `a small fix` is prose, not choice `A`.
- **Replay never takes the `ANSWERED` branch.** Answers before the moment go in as facts; the question is what the card needed, not what somebody said earlier.
- **A replay call holds one wiki moment** (`momentOf`: the commit and the exact cut). Keying only the page slot would still leave a later page's text in the earlier card's message, and a coarser time would leave a later subject there, since tip and subjects cut to the second. `--dry-run` reads `cardsOnAnotherMoment` and `batchesWithTwoMoments` from the rendered messages (each card's `asOf` and its page slot, with the commit id from the item, since the message does not render it); both must be 0. Tonight is one moment and its message carries no `asOf` on a page slot.
- **`namesPage` is the one reading of "this text names the page"**, for `logEntriesNaming` and `commitView.linkers`: a wikilink, a relative markdown link or the plain relPath. `log.md` is never a linker in either view: its entries reach the card as `logEntries`.
- **A repo's tip then reads `--first-parent`.** A feature commit dated before the moment and merged after it is not there yet. It takes the wrong side of a pull-merge or a foxtrot, where main is the second parent: a commit on main before the cut can drop out of `code` and `subjectsSinceCard`. Three real repos hold that shape (20, 13 and 1 such merges on the first-parent chain), with 0 of the 98 baseline rows hit. It can leak too: `rev-list -1 --first-parent --before=<cut>` takes the first chain commit dated at or before the cut and assumes dates fall as the chain goes back, and a real repo has first-parent links whose parent's commit date is later than the child's, by up to 885 s, so a card answered in such a window can read a commit up to minutes after its answer. 0 of the 98 baseline rows hit; a follow-up PR takes it. A commit made before the moment and pushed after it cannot be detected.
- **A repo counts only if its origin's basename equals the `repos:` entry, case included.** A folder under a root with the right letters is not enough: the disk folds case, and a folder inside another repo reads that repo's origin.
- **The inbox (P3a: `inbox.ts`, `GET /api/wiki/decision-inbox`, `wiki-work-inbox.ts`).** `inboxLane` sorts on the rule alone, no verdict: «close?» when an author's latest live answer is anything but not sure (a text-only one included, marked «read it before closing») or `unclosedCards` flags the card; «pass on» when the resolved targets leave out the owner (`ownerAsked === false`, so a card naming the owner and someone else stays «ask you»); «ask you» for any other `melosys-kode-wiki` card (`ASK_WIKI`, by name); «take the default» for the rest. Oldest first by the commit that added the card, then the waiting lane's `since`, then now. The route reuses `gatherCardFacts` with `repos: []`, so it reads no code repo but does spawn one `git log` per card on the wiki itself: it is on `SIDE_EFFECTING_GETS`. It serves only `triageScope`'s covered wikis and answers 404 with the reason otherwise; the client then paints no section. Admin-only by the zone default, and not in the read slice. Answers go through `POST /api/wiki/answers` with the reader card's body and the card's `questionHash` (sha256 of the card's `hashInput`, the value `/api/wiki/page` renders as `data-question-hash`); a 409 `question_changed` says the card was reworded since the inbox loaded, drops the pick and reloads, so the row shows the new wording (F49); a 409 `already_answered` or `version_conflict` links the page and never retries the write. «Take» sends the note too, without the own-mix line of a card with `packageRows`. A reply without muninn's own JSON, or none in 30 s, is lost: one record per card (`LostWrite`, `wiki-inbox-answer.ts`) holds every answer sent since, and the inbox is read again up to 6 times, 5 s apart (`LostReplyReads`), each read bounded at 30 s too. Only a read sent after the card's last try ended settles it (`readLost`), or muninn's own yes to a later try; a refusal of a later try does not, so its words stand with what is still unknown. «Saved» only when the reader's stored answer (`viewerAnswer`) is one that was sent, and a letter picked or sent after it is named as not saved, except one that was already picked when the saved text was sent. A read that shows nothing counts from the second on, because a slow save can land after the first; the record stays, so a later read still finds it. No read says «Closed»: a card can leave the inbox for other reasons. (A «Close…» preview answered with a 2xx that is not JSON still does.) The row, Respond's batch box (`batchReplies`) and the lines above the lanes for a card with no row (`lostWithoutRow`, which stay until a reload) all say `lostText` or what `readLost` said. The note goes only if it is a text that was saved; a text with no field left is shown as not saved only when it differs from the stored one. The Status tab reads its list again in the same way, and names a plan that left the list meanwhile; the shelf's Undo asks muninn about that one page instead of reading the list. A «close?» row offers Close…, «Still open» and the page (P3b). Readable inbox (D1/D2 of mimir plans/muninn-decision-triage-visibility.mdx): the route renders each card server-side (`renderInboxBody`, from `ParsedQuestion.drawBody`, so a table is a table) to `question` (the leading lone `**…**` line), `bodyHtml` (the rest through `formatWebHtml`, which escapes raw HTML) and `structured` (`parseQuestionChoices`, `src/format/question-choices.ts`: rows `- **X — label:** why` matching `choices=` in order, plus `**Recommendation|Anbefaling: X.**`), so the client bundle carries no renderer and inserts those strings unescaped. The parser returns null whenever the parts would drop text (prose after the rows, a recommendation not opening with a choice); the card then prints `bodyHtml`. On the client, empty lanes fold into one «Nothing …» line, and the first lane holding cards opens. A card whose package has a visit (`question-visit.ts`, drawn or not) or a `Needs` that names rows, rightly or beside a mistake, is served as the page's own picture (`inboxPictureHtml`, with `pictureLanguage` on the card) instead of its tables, and outside the box that scrolls when the card does not split into rows; under a visit that is not drawn stands the page's reason, also on a card with no package, which keeps its tables: `paintInboxPicture` draws it for the row's form after every paint, and a press on a tick, an answer's name or «Tick it too» changes the form in place, because a paint would put the strip back to its start. Only those three can be pressed there, not the whole row, so the picture takes `wiki-wi-live` and the line `boardHint`, not the page's `qt-live` and `hint`. Every other card, a package with neither included, is `renderInboxBody`'s text byte for byte (`wiki-decision-inbox-table.test.ts`).
- **Closing a card (P3b: `src/format/question-close.ts`, `POST /api/wiki/decision-inbox/close`).** `closeCardEdit(text, id, ruling, today)` is pure: a `decision` ruling (the P1 hint's `Dn`) appends `Closed <today> (Dn).` to the end of the card's item's first paragraph; an `answer` ruling adds `D<max+1>`, past every D id the log defines or any log item names as a word outside a code span (a `D39` citing another plan is masked, as the parsers mask it; an orphan `Closed … (D2)` or a `superseded by D2` would otherwise tie that item to the new decision; F50 fix round 2), written as `Answer X on card Oy.` or the answer's text (each own-mix line it starts with, known by `mixSaid`'s lead words, ends in a full stop), then `<author>, DD.MM.YYYY.`, all on one line, after the log's last decision item and closes the item on it; an item-less card gets `- **Oy** — See the card. Closed …` before the new decision. Placement scans raw lines (`<DecisionLog>` regions outside fenced code, top-level items at the first item's indent), with fenced code read by `parseBlocks`' own rule (`fencedLines`: backticks only, 0–3 spaces, no backtick in the info string, a closer must follow). The result is then checked against the parser as a whole postcondition: every entry the page had is there in order with its text, except that the card's item gains the phrase at the end of its first paragraph; the inserted items are exactly the ones written; the card reads `decided`. Any other reading (a `---` under the item, a nested `Reopened`) is refused as `unplaceable`, never written. Author, choice, body and date go on the decision's one line, written as the reader shows each text on its own (arch review 2026-11-16 F50, `inertLine`): `<`, `&`, `{` and `}` raw, never entities (the reader prints `&lt;` as typed), and the owner's own code spans the only code. Code spans pair across the whole line, so when one text's backtick would pair with another's, every owner span is re-fenced longer than any run on the line and a stray run that still pairs gets a span of its own; a line that cannot be made to pair as the texts do is refused as `unplaceable`. Each owner text is put in NFC first, the form every parser reads (`maskCodeSpans`), so a decomposed `Gjenåpnet` is scanned as the parsers see it and a U+1FEF that NFC maps to a backtick pairs spans as they do. Grammar in the owner's prose, never inside their code spans, gets a U+2060 WORD JOINER after its first character, invisible in the reader and spanned by no parser's pattern: an inline tag's `<`; «Lukker/Closes On»; a close or reopen word before a date; a reversal word (`superseded`, `erstattet`, `reversed`, `snudd`, any case: `parseLogItem`'s «superseded by Dn» dim, also read through `withoutCodeSpans`' cruder pairing, and the chain's word after a struck lead sentence); and a prose «PR n» / «oppgave n». So the owner's words add no close, no question edge, no dim or reversal and no decision → PR edge: a PR the owner names is no output, and they link it in the ledger instead. As a backstop the written page is read back once more: the new decision must not be dim, and its chain (`analyzeDecisionChains`, ledgers left out) must hold only the card's own close edge, with no reversal and no output; anything else, such as a struck lead whose `~~` closes inside an owner span, is refused as `unplaceable`. The refusal blames the answer only when a neutral answer (no owner words) would pass; otherwise it says the page's log already ties the new id to another entry. Whether the page has a log is the parser's answer: none is `no-log` (D23). The route takes `requireJsonRequest`, the `readonlyRefusal` and `egressRefusal` passed in from `wiki-routes.ts` (`DecisionCloseGuards`), the inbox's own scope (404 outside it), then reads the ruling server-side (`closeRulingFor`: hint decision first, else the newest live non-not-sure answer by `authorKeyOf`, full body — the inbox's `AnswerFact` body is cut). `preview: true` answers `{lines, decision, baseHash}` and writes nothing; a write needs that `baseHash` and runs Apply's sequence (`writeWikiPage`: Gardener-held 409, CAS, `proceed` dirty-check 409, `log.md` `decision-inbox | <title>` inside the queue, commit `[decision-inbox] close Oy (Dn): <page>` after it, index rebuilt after the commit). A write whose commit did not land answers `committed: false` with `commitReason`, and `uncommitted: true` when that reason is `error` or `not-default-branch` (Done's shape); the inbox then shows the close as a warning that the page needs a commit by hand (review F7). «Still open» is client-only: `localStorage["muninn-inbox-kept"]` maps the card key to its evidence (answers' author/choice/at, hint decision/word); a changed evidence key shows the card again, and «Show N kept open» lists them tagged «kept open».
- **Done on a `you`-lane step (`src/format/step-done.ts`, `GET`/`POST /api/wiki/step-done`, `wiki-step-done.ts` in routes and in views/components).** A step is named by a key of the page's bytes and the step's place among the page's open `you` steps, so a key read from one page text names no step on any other: every Done starts from a new list (`GET`). `stepDoneEdit` deletes the item's lines (`listItemLines`, so a continuation line goes too), hands the deleted first item's number to the next item, drops the lane when nothing but blank lines is left in it and the `<NextMoves>` when it then holds no lane or text; a nested list, a paragraph or code under the item, a `<Checklist>` and a `<RunChecklist>` row are refused. The postcondition reads the result through `countedNextMovesLanes`: the target lane minus that step, every other lane unchanged. The route serves the close route's wikis (`triageScope`) and copies its write: readonly 403, scope 404, egress, base hash, a hash of what the preview showed, Gardener-held, `writeWikiPage` with a dirty-page `proceed` (409 «a session is editing»), commit after, index rebuilt after the commit; the response carries `uncommitted` when the commit failed. The `log.md` bullet and the commit subject say the step's lead sentence as the `/plans` board reads it (`leadSentence`), with a bold label kept in front (`keepLabel`): plain text, with `**`/`__` pairs, code ticks and link syntax removed (single `*` and `_` stay). The reader maps steps to rows by block source order (`data-nm-src`, stamped by the render, since the page render can draw a block above its place — D23) and lane order (`data-nm-order` where `applyLaneRoles` set it) and the GET's `laneRows` (top-level items per counted `you` lane), compares no text, and gives a lane whose rendered rows count differently no button; the preview says the renumbered steps in one line (`renumberLine`); after a write it fetches the page render again, and a page whose commit failed is not offered Done again in that tab. Acceptance sweep 2026-11-10: every open step in mimir's and melosys-kode-wiki's `plans/` (90 lanes, 248 steps) passes the postcondition. The list (`GET`) is asked on every page view with a `you` lane, so it answers 200 with `offered: false`, no steps and no `baseHash` for a wiki outside the scope and for a request with no wiki name (a bare `/wiki` on an unregistered `WIKI_DIR`); only a missing `relPath` is a 400, and a read-only root a 403. In the client, Reload shows after `stale`, `changed` and any answer that is not one of the route's own refusals (a status in 400, 403, 404, 409, 415, 503 with an `error` text; the auth middleware's JSON 403 and 503 read the same): no answer, the route's 500, a gateway's 502 or 504, a body that is not JSON. Known gaps, left as a follow-up: a JSON `null` body throws in the client and shows neither text nor Reload, an empty `error` text gets the «Reload the page» sentence with no Reload button, and the preview's own request does not read a gateway's answer this way.
- **The status (visibility PR 2: `status.ts`, `pass.ts`, `GET /api/wiki/decision-triage/status` and `/overview`).** Both read only the nightly log and the state under `DECISION_TRIAGE_DIR`, so they are plain GETs. A night is a run line's Oslo date; a card line counts on its run's night (a run killed before its line: its own), once per card, its latest line. `nextTriageDue` asks `workMapDue` itself at now, the 20 h end and each quarter hour for 3 days, so it cannot drift from the loop's rule. `triagePassView` reuses the loop's own gates (`workMapLoopOff`, `workMapCoverage`) and `triageScope`, but reads the config NOW: a registry or readonly change since boot shows here before the running loop holds it.
- **Run now (visibility PR 3: `POST /api/wiki/decision-triage/run`, `tryHoldTriagePass` in `loop-deps.ts`).** One pass at a time per process: the loop's hourly check and the route take the same hold, a click during the loop's check gets 409, and a check that finds a click's hold is skipped and retried on the next 60 s tick (not counted as the hour's check). No second pass starts while one runs: the loop's 2 h bound, `stopWorkMapLoop` and the route's bound never release the hold, which ends when the pass's own promise settles (the loop's `work.finally`, the route's `finally`). The loop's bound still records a run line at the abort; each run has one run line and one state record, whoever claims it first (the bound's `recordFailed`, a throw's, or the pass's own line, `Slot` in `realTriageLoopDeps`), and the pass reports a record's outcome only once that record landed, so its `/agents` row agrees with the line. One claim writes at a time and the others queue (`takeLine`/`finishLine`): a failed write hands the line to the next queued claim in the same step, so whoever finds it taken (the bound behind the pass, or the pass behind a record) writes the line itself when the holder's write fails. A record writes its line first and its state only after it lands; each pass drops its wiki's leftover slot on entry. A bound that fires between wikis starts no further pass. A pass that ignores its signal therefore holds Run now off, and its `/agents` row stays live, until it returns or the process exits. The release is owner-scoped and idempotent. Both paths share one `TriageLoopDeps` per config (`triageLoopDepsFor`), and the route calls `wikis()` first so the run line's floor covers the same wikis a night's would. `observedPass` wraps every pass in a `decision_triage` `/agents` run plus a stamped `decision-triage-pass` span; with the model on, each call would also add its own `runFencedOneShot` row, which the 409 keeps a button from reaching.

## Owner-step checks (`src/wiki/step-checks/`, `GET /api/wiki/step-checks`, `MUNINN_MACHINE`)

The chip on a `you` step whose first line ends in `<Check …/>` (Owner step checks PR 2; the tag is in `src/web/reference/notes.md`). The bar: never a false «checked». A probe answers `ok` only when it has proven the fact on this machine, `not-yet` when the fact provably does not hold yet, `unknown` for everything else (a failed read, a timeout, a repo it cannot find, a dropped attribute). A machine is `ok` only when every probe is and the step has no problem line (`stepCheck`'s: `readCheckRun`'s grammar lines, then `parseCheckAttrs`'s; then `checkedSteps`' line for any other `<Check` lint reports as `check-placement` in the step's item, its first line to the next top-level item of its lane or the lane's end, the page's end when the lane has no closing line or closes at or before the step's own line, so a one-line lane's step can read unknown for a tag in a later lane, never a false ✓), so a step is never `ok` when lint reports a Check finding (`check-placement`, `component-attr` or `component-value`) on any tag in its item; a step only when every machine it names is; any `not-yet` wins over `unknown`, and an empty set is `unknown` (`combineStates`).

| File | What it owns |
|---|---|
| `env-names.ts` | pure: takes the `.env` file's raw bytes; per key NAME it assigns, `set` or `unset`, or `lostTrack` with the first line out of its grammar (`lostLine`, 1-based). Nothing else leaves it: no value, no part of one |
| `probes.ts` | the probes and their bounds, all outside reads through `ProbeDeps` (except `pushed`'s `lstat` of in-progress files at paths git names); `restart` dispatches to `notProvableYet` |
| `answer.ts` | page → answer: `checkedSteps` (`youListStepLines` + `stepCheck`, the walk lint and Done read; task-list rows have no slot and no answer), machines, `ProbeCache`, the 8 s bound |
| `real-deps.ts` | the real readers: `.env` in the working directory, one `schema_migrations` read under a 2 s server-side statement timeout (`withStatementTimeout`, never cancelled from the client), the triage's `realGit` (its `stdin` option feeds `pushed`'s `--stdin` reads) |

The probe rules, each written from the false-`ok` side:

- **`env`**: `ok` only when the reader calls the key `set` AND `process.env` has it non-empty. In `.env` but not in the process: `not-yet` («restart»). In the process only: `not-yet` (not in `.env`). No `.env` at all: `not-yet` (nothing could load it); any other read failure: `unknown`. `readDotEnv` hands the reader the file's raw bytes (`Bun.file().bytes()`), never `.text()`: Bun's loader parses raw bytes, and `.text()` strips a leading UTF-8 BOM (while Bun does not load the first line's key under its name, so with that key exported in the shell the probe said `ok` falsely), decodes UTF-16 files Bun loads nothing from, and turns ill-formed UTF-8 into U+FFFD. The reader decodes each line (split on byte 0x0A, one trailing 0x0D dropped) with `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`: an ill-formed sequence loses track at its line, and a BOM stays U+FEFF. The reader is a closed allow-list grammar, not a list of what Bun reads oddly: it keeps track only when EVERY line is well-formed UTF-8 and empty, a comment (`#` as the line's first character, then any of tab, printable ASCII 0x20–0x7E and Unicode scalar values from U+00A0 up), or `[export ]KEY=VALUE` with `export` and exactly one space, KEY `[A-Za-z_][A-Za-z0-9_]*`, no whitespace around `=`, and VALUE empty (`unset`), one or more SAFE characters (`set`), or `"…"`/`'…'` closing at the line's end with a body of SAFE characters and spaces (`set` when it holds a SAFE character, `unset` when empty). SAFE is 0x21–0x7E minus `"` `'` `` ` `` `\` `$` `#`. Any other line (a spaces-only quoted body, leading or trailing whitespace, a tab or non-ASCII outside a comment, a C0 control but tab, DEL, a C1 control (U+0080–U+009F) anywhere, ill-formed UTF-8 anywhere, a BOM at the start of a line (so every file that starts with one, comment or not), an inline comment, a colon form, `$`, a backslash) sets `lostTrack`: no key is claimed and every key answers `unknown` («.env line N is not a form muninn can read the way Bun does», N the first such line, 1-based, nothing quoted from it). The last assignment of a key decides, as in Bun. Held to a child `bun --env-file` (Bun 1.3.10, names and value lengths only) in `env-names.test.ts`: every printable ASCII character plus tab, CR, FF, VT, NUL, U+00A0, U+FEFF, U+2028 and `é` in eight positions (832 files), every two-character value unquoted and in both quotes (27,075), every code point of U+0000–U+07FF, every 17th of the rest of the BMP, every 4096th astral one and named specials (U+0085, U+200B, U+2028, U+2029, U+202E, U+FEFF, U+FFFD–U+FFFF, U+10FFFF) inside and at the end of a comment between two keys, malformed UTF-8 in a comment read through `readDotEnv` (lost at its line; Bun loads the next key), and 400 seeded in-grammar files (comments drawn from ASCII, tab and non-ASCII) and 400 seeded arbitrary files, with the reader keeping track exactly where the grammar says and making no false `set`, `unset` or absence where it does; `ENV_NAMES_SWEEP=full` runs 20,000 of each seeded kind and the whole BMP plus every 251st astral code point (135,354 comment cases). Bun kept EVERY code point in a comment as comment content, controls included, and loaded the next key; controls stay out of the grammar because no file needs them. Every case enters as ONE byte array, written to Bun's temp file and handed unchanged to the reader; the test's `spec` scanner decodes with its own hand-written UTF-8 validator. The byte layer: (i) UTF-8, UTF-16LE/BE and UTF-32LE/BE BOMs, two BOMs, a BOM after a leading newline, at the start of line 2, inside a comment, inside a quoted value and at the end of the file, each before three bodies; (ii) whole UTF-16LE/BE files with and without a BOM and Latin-1 bytes 0x80–0xFF in a comment, a value and a key; (iii) every byte 0x00–0xFF in seven places (file start, mid-comment, comment end, unquoted value, quoted value, key, between CR and LF; 1,792 files); (iv) every lead 0xC0–0xFF with every continuation byte and every 5th other second byte (every second byte under `ENV_NAMES_SWEEP=full`, 32,860 cases) mid-comment and before the newline, plus overlongs, surrogates, out-of-range, truncated and F8–FF sequences; (v) 400 seeded byte files (20,000 full). Measured (Bun 1.3.10, `--env-file` and the cwd auto-load agree): `EF BB BF` + `K=1\nL=2\n` loads only L; `EF BB BF` + `# c\nK=1\n` or + `\nK=1\n` loads K, yet the reader loses track on every file that starts with a BOM (simplest, and no hand-written `.env` needs one); a UTF-16LE file with a BOM loads nothing. U+FFFD and U+FEFF in a comment are kept only as their own bytes (`EF BF BD`, `EF BB BF`), which Bun keeps as comment content. Measured before fixing the grammar: `=`, `:`, `%`, `;`, `{` and `}` are literal in every position, so SAFE keeps them. Only `.env` is read: a key Bun also loads from `.env.local` or a mode file is answered from `.env` alone, so `ok` still needs the process to hold it.
- **`migration`**: exact match on `schema_migrations.version` (the zero-padded prefix) in the applied set; a DB error or timeout is `unknown`.
- **`checkout`**: the repo via `DECISION_TRIAGE_REPO_ROOTS` (`findRepo`, unset roots ⇒ `unknown`; for `checkout` and `pushed` a `name=path` entry is the only candidate: when it is not that repo the answer is `unknown` «<repo>'s entry in the repo roots is not that repo», never another clone under a root dir, which `findRepo` still falls through to for decision triage), then origin's default branch AND its tip from one live `git ls-remote --symref origin HEAD` (5 s, `parseSymrefHead`): exactly one `ref: refs/heads/<b>\tHEAD` line and one `<sha>\tHEAD` line, anything else `unknown`. Never the local `origin/HEAD` (a fetch does not move an existing one, so a remote that switched its default from master to main read `ok` on master's tip; reproduced in `probes.test.ts` on throwaway repos) and never a guessed main/master; `decision-triage`'s `defaultBranch` keeps its own rule for its other callers. `cat-file -e <tip>`: exit 1 with nothing on stderr is a cleanly missing object, `not-yet` (the checkout cannot contain it); any other failure (128 is any fatal error, not only a missing object) is `unknown`. `merge-base --is-ancestor tip HEAD`: 0 `ok`, 1 `not-yet`, else `unknown`. Every git call it makes, `findRepo`'s included, carries `CHECKOUT_GIT_ENV` (through `GitRun`'s `env` option, which only the `checkout` and `pushed` probes pass): `GIT_NO_REPLACE_OBJECTS=1` and `GIT_GRAFT_FILE=/dev/null`, because a replace ref or an `info/grafts` line made an orphan HEAD read as containing the tip (reproduced in `probes.test.ts`; `--no-replace-objects` alone leaves grafts on, git 2.54), and `GIT_NO_LAZY_FETCH=1`. Before anything else it reads `git config --get-regexp '^(remote\..*\.promisor|extensions\.partialclone)$'`: a match is `unknown` («partial clone»), exit 1 with no stderr goes on, anything else `unknown`. In a partial clone `cat-file -e` of a missing object fetched it from the promisor remote (pack directory grew, the tip became present; measured), and older gits ignore `GIT_NO_LAZY_FETCH`, so a partial clone never reaches an object lookup. Then an operation in progress (`refuseInProgress`, the `pushed` list: a `pull --rebase` stopped on a conflict leaves HEAD on origin's tip, which read `ok`) and an origin that is not a network address (`refuseLocalOrigin`, `core.sshCommand` not refused here: checkout proves what the URL serves, not where a push goes) are `unknown`; real-git rows in `checkout-git.test.ts`. Its only network read is the `ls-remote`; it fetches nothing and writes nothing under `.git`.
- **`pushed`** (`probePushed`): `ok` only when no commit reachable from a local branch (`refs/heads/*`) or from ANY worktree's HEAD is missing from the branches the live origin has now, and no tracked file in ANY worktree is modified or staged, compared by content. The repo via `findRepo`, every call with `CHECKOUT_GIT_ENV` (replace refs, grafts, lazy fetch off; `checkoutGit` keeps them over a call's own `env`). In order, each `unknown` unless it says otherwise: a partial clone (`refusePartialClone`, shared with `checkoutCurrent`, before any object lookup); a shallow clone; an origin that does not push where `ls-remote` reads, or is not a network address (`refuseSplitOrigin`, one `config -z --get-regexp` read: `-z` because a `url.<base>` may hold a space; a failed, timed-out or capped read is `unknown`, since `realGit` keeps partial stdout on a timeout): not exactly one `remote.origin.url`; any `remote.origin.*` key outside an allowlist (`url fetch prune prunetags tagopt skipdefaultupdate skipfetchall followremotehead promisor partialclonefilter`, each steering fetch's local refs only), `pushurl` and `push` with their own sentences, the rest «has a <key> setting» (a key not `[a-z]+` reads «a setting muninn does not know»); a `url.*.pushInsteadOf` prefixing that url by git's rule, so an empty one matches every url; a `remote.pushDefault` or `branch.<x>.pushRemote` naming another remote; then `refuseLocalOrigin`: the url after `insteadOf` (`ls-remote --get-url origin`; not exactly one line reads «muninn cannot tell where <repo>'s origin is») must be a network url by a closed grammar (`isNetworkUrl`): lower-case `https`, `http`, `ssh` or `git` `://` with a host, or scp-like `[user@]host:path` as git's `url_is_local_not_ssh` (connect.c) decides it, a colon before any slash, no `::`. Everything else (a path, `file://`, `~`, `<transport>::`, another or upper-case scheme, a bundle) is «origin is not a network address»: a local path's identity cannot be proven (round 4 on PR #850 reproduced false `ok` 4 ways past a realpath + `--git-common-dir` identity check: a gitfile pointing at the clone, directly or via `insteadOf`, a bundle of the clone, a bare whose `refs`/`objects` are symlinks into the clone). Not closed: a network URL the owner points at this machine (ssh to localhost, `core.gitProxy`, an ssh config alias, an http proxy) can still serve the checkout itself. An ssh url with `core.sshCommand` set in any scope (read by the same `config` call) is `unknown`: `realGit`'s `GIT_SSH_COMMAND` overrides it for the probe while a push honours it. It was a per-key list of redirects until round 3 on PR #850, and twice missed one, each reproduced as a false `ok`: an `uploadpack` serving another repo (a mirror holding the unpushed commit, or the clone itself) while a push goes to `url`; a `url.<clone>.insteadOf` turning origin into the clone; an empty or space-holding `pushInsteadOf`. Then the worktrees from `worktree list --porcelain -z` (`parseWorktreeList`; a failed listing or any record of another shape is `unknown`): bare records skipped; more than `PUSHED_MAX_WORKTREES` (12) is `unknown`, because each worktree costs seven git calls run one after another (140–406 ms a worktree on the real muninn checkout, 51–106 ms on skills, five runs each with the first cold, measured 2026-11-13) inside the 7 s bound; then, before any cleanliness check, each record's directory must be proven the worktree git listed, so every check reads that record's index and HEAD (`refuseMisplacedWorktrees`, each miss `unknown`): no record `prunable` or unresolvable by `realpath` («missing its directory»); the probed directory exactly one record; no two records resolving to one directory («two worktrees … resolve to one directory»: a symlinked record path checked one directory twice and the other never); in each, `rev-parse --path-format=absolute --git-dir --git-common-dir --show-toplevel` (one call at a time, the probed worktree first; a failure, timeout, cap or a line count or relative path it cannot read is `unknown`) must name (i) the probed repo's common dir and (ii) that directory as its toplevel, each `realpath`'d; (iii) no two directories may share a git dir; (iv) the git dir G (`realpath`'d) is in exactly one of three cells: (1) G is the common dir, allowed for the main record only, and the main record must be there (git lists the main record from the common dir; by (iii) no other directory uses it); (2) G is a direct child of `<common>/worktrees` (`dirname(G)` equal, never a prefix match) whose `gitdir` file (gitrepository-layout: `<worktree>/.git`, absolute, or relative to that git dir under `--relative-paths`) names that directory, the one file the probe reads by hand, since no git command maps a record to its git dir: git lists every direct child whose `gitdir` it can read at the path that file names, so G is listed at that directory, the directories are distinct, so it is that record's own listing, and a direct child git does not list (its `gitdir` gone, empty or naming elsewhere) fails the back-link; (3) anything else (outside the common dir, nested deeper, `<common>/worktrees` itself, the common dir's parent) is `unknown`: git accepts such a git dir when it holds an absolute `commondir`, but lists none, so its index and HEAD are no record's. Misses (i), (ii) and (iv) read «a worktree of <repo> is not where git recorded it». Each was reproduced as a false `ok` or a false why (verify pass on PR #850): a worktree directory replaced by a fresh clone (git does not mark the record prunable: `<path>/.git` exists) read `ok` while the record's index held a staged file (i); a linked worktree of another repo standing at the path (i); a second record whose path is a symlink to the first (iii); another worktree of the same repo moved into the path after its own record lost its `gitdir` file, so git lists it nowhere (iv); two worktrees that swapped directories named the wrong branch in the why (iv); cell 3 (second verify pass on PR #850): w2's admin dir copied outside the common dir with an absolute `commondir` and w2's `.git` pointed at it read `ok` while the record's own index held a staged file, and the same copy nested inside w2's admin dir read `ok` over an unpushed commit checked out at w2, since the listing carries the record's HEAD, not the copy's; neither shows in `worktree list` or `worktree prune --dry-run`. Per worktree (`worktreeUncommitted`), the probed one first, the first answer that is not clean stands: an all-zero HEAD («no commit yet»); an operation in progress in that worktree's git dir (`MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `sequencer`, `BISECT_LOG`, `BISECT_START`, each path from `rev-parse --git-path`, never a guessed `.git/`, then `lstat`; an error other than ENOENT is `unknown`); any `filter.<x>.clean` or `.process` in a config scope git reads there, the repo's, the user's or the system's, whether or not an attribute uses it (`refuseFilters`, `config --get-regexp`, exit 1 with empty stderr is none; comparing an attributed file runs that command, and git-lfs's writes into the git dir; so a global `git lfs install` makes every repo `unknown`, and the why says «git's config for <repo> names a content filter command», never that the repo uses one); a gitlink (mode 160000) in `ls-files -v -s -z` («has submodules»: a submodule commit pushed nowhere read `ok`); an index entry flagged assume-unchanged (lower-case tag) or skip-worktree (`S`), so a sparse checkout stays `unknown` rather than reading its absent files as deleted. `ls-files` has no line cap, so a capped read hit the byte cap: «too many tracked files for muninn to read», a timeout «timed out». Then staged: `diff-index --cached --quiet HEAD` (index against tree, no stat data; exit 1 → `not-yet`, any other failure `unknown`). Then the files: `read-tree HEAD` into a fresh index (`GIT_INDEX_FILE`, a `mkdtemp` file under the OS tmpdir, `-c core.splitIndex=false`, a guard: git splits only an index it read or one asked to split, so `read-tree` into a fresh file wrote no `sharedindex.*` even under `core.splitIndex=true` or `splitIndex.maxPercentChange=0`, while `GIT_INDEX_FILE=<tmp> git update-index --split-index` does write one into the repo's git dir (measured, git 2.54); removed in `finally`) and `status --porcelain=v1 -z --untracked-files=no` against it (`freshIndexDirty`). That index has no stat data, no flags and no fsmonitor extension, so every tracked file is read and compared: the real index's stat cache, trusted under the repo's own `core.trustctime=false` or `core.checkStat=minimal`, hid a same-size edit with its mtime put back from `status` (reproduced, git 2.54), as an fsmonitor hook that reports nothing and assume-unchanged/skip-worktree bits did; with the fresh index each of those edits shows, and a clean tree under `core.autocrlf` or an `eol` attribute still reads clean. Nothing in the git dir changes but one mtime: any read of a split index (the real one, by `ls-files` and `diff-index`) freshens its `sharedindex.*` file's mtime (measured, git 2.54; the build before this one did the same). `-c core.fsmonitor=false` on `ls-files`, `diff-index`, `read-tree` and `status` keeps git from running the repo's fsmonitor hook; it does not stop other repo-config commands, which is why content filters are refused first. Those two, and any `remote.origin.uploadpack` (refused by the origin allowlist before `ls-remote`), are all the probe keeps from running: its `ls-remote` still runs credential helpers and the transport; `checkout`'s also runs an `uploadpack` (reproduced: an `uploadpack` of `touch <file>; git-upload-pack` created the file). A dirty worktree is `not-yet` («<repo> has uncommitted changes», or «… in another worktree (on <branch>)»); untracked files are not counted. After the worktrees: an unborn HEAD or no `refs/heads/*`: `unknown`. Every worktree's HEAD (`parseWorktreeHeads`: an all-zero sha is an unborn branch and skipped): `rev-list --branches HEAD` saw only the probed worktree's HEAD, so another worktree's detached commit read `ok`. Origin's tips from one live `ls-remote --heads origin` (5 s, at most `PUSHED_MAX_HEADS` lines; capped, failed or a line not `<sha>\trefs/heads/<name>` is `unknown`), never `refs/remotes/*`. Which tips are here: `cat-file --batch-check` on stdin (`presentTips`: a failed run says so; a tip naming a tree or tag reads «an origin branch points at an object that is not a commit»; any other line «an answer muninn cannot read»). `rev-list --count --branches HEAD --stdin` with every worktree HEAD and `^<tip>` for the PRESENT tips only on stdin (`GitRun`'s `stdin` option). 0 → `ok`, «… and no tracked file is modified or staged in its worktree / any of its N worktrees»; >0 with every tip here → `not-yet`, «N commits in <repo> are on no origin branch (one of them on <start>): push», the start from `log --source -n1` (a branch, `HEAD`, or «a worktree's HEAD <short sha>»; a branch name outside `[\w./-]{1,100}` is left out, the sentence keeps the count), a count and a start that are both true (the first build named one branch for all N); >0 with a tip absent → `unknown` («fetch first»). «origin branch» because a commit origin holds only under a tag or a pull ref reads `not-yet` by design. Not counted: commits reachable only from a local tag, the stash or the reflog; untracked files. Real-git rows: `pushed-git.test.ts`, `pushed-git-hidden.test.ts` (review findings 1–6 on PR #849), `pushed-git-content.test.ts` (stat-trust config, other worktrees, content filters, review of PR #850); `pushed-git-origin.test.ts` (the origin allowlist, `pushInsteadOf` and local-origin rows, rounds 3 and 4 on PR #850; its fixtures' origins are local bares, so `networkOrigin` in `src/test/hermetic-git.ts` answers `--get-url` with a network url); the fake-git truth table: `pushed.test.ts`.
- **`restart`: always `unknown`** («muninn cannot prove this yet»), spawning nothing and reading nothing (`notProvableYet`). The first probe dated HEAD and branch reflogs and dirty tracked files, so an edit loaded and then reverted (`git restore`, an editor undo: no reflog entry, a clean tree), untracked and gitignored files such as `.env`, preserved mtimes, and under `bun --watch` a client-only revert that leaves a stale served bundle all read restarted; the boot fingerprint of PR #849 that replaced it still had 6 false-ok paths, and review killed it. The tag parser and lint still accept the kind; `PROBES` keeps its slot. The earlier `pushed` followed `%(upstream:track)`, so a branch with no upstream, an upstream that is a local branch and a stale tracking ref all read pushed.

Machines: `MUNINN_MACHINE` (lower-cased; a non-name reads as unset and is warned about once, by the boot line after logging starts (`machineBootWarning`); never guessed from the hostname). No `on`: answered here, under this machine's name or null. `on="a,b"`: the name equal to `MUNINN_MACHINE` is answered here, every other through `PeerAnswerer` (given the probes, never a step key; a machine with no `MUNINN_PEERS` entry answers `unknown`, «no peer configured for <name>»); `MUNINN_MACHINE` unset makes every named machine `unknown`.

Peers (PR 4, `peer.ts`, `routes/checks-answer.ts`): `MUNINN_PEERS` (`parsePeers`, `src/config.ts`) keeps a url only when its lower-cased text is its parsed origin, optionally plus `/`, so nothing the URL parser rewrites slips through (`https:host`, dot segments, an explicit default port), with a DNS, IPv4 or bracketed-IPv6 host and a port other than 0; plain `http:` only to a loopback host (`localhost`, `127.x.x.x`, `[::1]`), because a reply over plain http to any other host can be forged on the path and the reply grammar cannot tell. Dropped entries, and a list set while `MUNINN_MACHINE` is not, are boot warnings that never print a url. `GET /api/checks/answer?v=1&machine=<name>&p=<kind>:<value>…` answers probes for THIS machine only: a `machine` other than `MUNINN_MACHINE` (or none set) answers every probe `unknown` naming both, so a mis-pointed url never reads as checked. It runs `answerProbesHere`, the local path's own runner (same cache, git slots and per-probe bounds) under a 6 s whole-answer bound (`PEER_ROUTE_BOUND_MS`, under the client's 7 s), takes no wiki, relPath or step key, validates each `p` through `parseCheckAttrs` (400 on a bad one, none, or over `MAX_PROBES_PER_PAGE`), has no peer so it never forwards, writes nothing (answers on a read-only instance), is on `SIDE_EFFECTING_GETS` (a server-side fetch sends neither `Origin` nor `Sec-Fetch-Site`, so it passes) and has no zone entry (admin under an authenticating mode). The client (`createPeerAnswerer`, one per process via `sharedPeerAnswerer`) batches every probe a page asks of one machine in its one synchronous pass into one request (a microtask later, chunks of 60), and refuses the whole reply, every probe `unknown`, on: non-200 or a handed-back redirect, a non-JSON content type, more than 64 KiB, `v` ≠ 1, `machine` ≠ the name asked, a results length ≠ asked, a result not echoing the asked kind and value at its index, a state outside the three, a non-text why. Its cache is its own, keyed (machine, kind, value): `ok`/`not-yet` kept 30 s, any `unknown` (transport, timeout, refused reply, the peer's own unknown) not kept, so a slow first answer never sticks. A peer's why reaches the chip prefixed `<machine>: `.

Peer limits (fix round 1 of PR 4, measured from the code): peering needs the ANSWERING muninn on `MUNINN_AUTH=off`: the client sends no credential and the route is admin-zone, so under `local`/`entra` the asker reads «answered HTTP 401/403». A peer's `ok` can be about 60 s old (the asker's 30 s cache on top of the answerer's 30 s `ProbeCache`). The route's 6 s bound is below `checkout`'s 6.5 s and `pushed`'s 7 s probe bounds, so a slow one of those reads `unknown` through a peer where it would have answered locally. The route takes 2 requests in flight per process (`PEER_ROUTE_MAX_IN_FLIGHT`); a third gets 429, which the asker shows as «is busy», `unknown`. The cap bounds requests, not the git-slot queue: jobs a request queued keep waiting after its 6 s bound, so a caller repeating requests can still grow that queue (unbounded today, a follow-up). Down window (`PEER_DOWN_WINDOW_MS`, 15 s, on both clocks, below): a request that fails as a whole (fetch threw or timed out, non-200 including 429, not JSON, a refused reply) makes that machine's uncached probes answer `unknown` at once, «was unreachable a moment ago (<reason>)», so a peer that is off costs one 7 s timeout per window instead of one per page open, and this machine's own chips stop waiting on it; it is per machine, a probe-level `unknown` in a valid reply opens none, a cached `ok`/`not-yet` is still served inside its 30 s TTL, and the window never yields one. The failure that opens a window logs one warn (`wiki/step-checks-peer`: machine name, reason, error `name`/`code`, the message with urls replaced by `<url>`; never the url), so at most one line per machine per 15 s. A thrown fetch's why comes from Bun's `name`/`code` only (observed on Bun 1.3.10): `AbortError`/`TimeoutError` «timed out», `code: "UnexpectedRedirect"` «answered with a redirect», and every other failure, whatever its code, «could not be reached», with the code in the log line (measured: a refused port and TLS spoken to a plain-http port arrive as `ConnectionRefused`, a self-signed certificate as `DEPTH_ZERO_SELF_SIGNED_CERT`, a hostname mismatch as `ERR_TLS_CERT_ALTNAME_INVALID`; DNS failure not measured). Clocks (`two-clock.ts`), for all three step-check timers: the local `ProbeCache` (30 s after an answer settles, and the drop of an entry still unsettled 30 s after it started), the peer cache's 30 s TTL and the 15 s down window. Each stores a stamp read from the wall clock (`Date.now`) and the monotonic clock (`performance.now`, assumed to stop while the machine sleeps: not measured, and if it counts sleep the rule is only stricter) at one instant, and is live only while `within(stamp, limit, now)`: the age is at least 0 and under the limit on BOTH clocks, and every number is finite. A wall step back makes the wall age negative (expired at once) or leaves the monotonic age to run out first; a wall step forward runs the wall age out early; a sleep runs the wall age out while the monotonic clock stands still. A step forward and a sleep expire the timer early, and after a step back it lives no longer than the monotonic limit; the next read then runs the probe again or makes a request. One residual the two readings cannot see: a sleep followed by a wall step back to within the limit of the stamp serves an answer as old as the sleep. A non-live peer-cache hit is deleted and read as a miss; a non-live window answers nothing and the next failure opens a fresh one. The chip line of an answered probe names the machine once (`<machine>: <why>`); a failure why on a several-machine step still names it twice (`<machine>: the peer for <machine> …`).

The route answers checks on exactly the pages Done is offered on: it resolves the wiki through Done's own `stepWikiScope` (`routes/wiki-step-done.ts`). A read-only root (`WIKI_READONLY_ROOTS`) and a wiki outside the triage scope answer 200 `{offered: false, reason, laneRows: [], steps: []}` before the page is read, so a page someone else authors (a bucket mirror, a colleague's wiki) or a drafted page can make this route run no git and read no `.env`; Done's list answers a read-only root 403 instead. That scope guards this route only: `GET /api/checks/answer` (below) answers probes the CALLER names (any env key name, migration version or folder name under the repo roots; names and booleans back, never values), runs git and reads `.env` for them, for anyone who can reach the dashboard (an admin under an authenticating mode). An empty wiki name (an unregistered `WIKI_DIR`) is the same 200, as Done's list is. A name not in the registry is 404, where Done's list answers 200 `offered: false`; an unknown page or a traversal is 404 in both. The one deliberate difference: the instance switch (`MUNINN_WIKI_READONLY`, the mini) does NOT refuse checks, since the route writes nothing and PR 4 has the mini answer for its own machine; Done's POST refuses it. Otherwise it reads one page (`resolveRelPath`) and answers `{relPath, hash, machine, laneRows, steps: [{key, lane, row, state, machines, problems}]}`, running no probe on a page with no checked step.

What one page may cost: its first 60 distinct (kind, value) probes that run anything run (`MAX_PROBES_PER_PAGE`; the largest real `you` lane has under 20 steps) and the rest answer `unknown` («too many checks on this page») without running, peers included; `restart` runs nothing, takes no seat and is never capped (`probeRuns`). Every `migration=` probe answers from ONE `SELECT version FROM schema_migrations` per cache window (`appliedMigrations`, shared through the cache under one key), read by `readAppliedMigrations` in a `withStatementTimeout` transaction (`SET LOCAL statement_timeout` 2 s, server side). It is never cancelled from the client: postgres.js pipelines onto a busy connection, and `cancel()` on a pipelined query sends a CancelRequest for the backend's pid that lands on whatever that backend runs then, usually another caller's statement (reproduced on the test database: one cancelled foreign statement per round, 30 of 30). The probe's answer is bounded by a plain timer race (its 3 s bound and the route's 8 s): a read not settled by then answers `unknown`, and the read is left to finish. It may sit in the pool's queue past the bound; it never cancels anyone and never answers late. A read that settles late fills the cache with its true set, stamped at settle; a rejected read is never cached (`src/db/step-check-migrations-read.test.ts`). A migration answer is not cached on its own, so it never outlives the set it came from. Git-spawning probes (`checkout`, `pushed`) take one of 4 process-wide slots (`GIT_PROBE_SLOTS`, `ProbeSlots`; 8 at once timed `ls-remote` out in review). A probe holds its slot until its git chain has SETTLED (`startProbe`'s `settled`: every call ended or hit its own timeout), not until its answer, which still comes at the probe's bound; so at most 4 git processes run at once whatever git's timing (`answer-slots.test.ts`). The probe's own bound starts once it holds a slot, and a finished run hands its slot straight to the first waiter, in arrival order. Other probe answers are cached per (kind, value) for 30 s after they settle and identical probes in flight share one run; `ProbeCache` holds at most 500 entries, drops expired ones on every miss, evicts oldest first, keeps no rejected read and stops sharing a read still unsettled a TTL after it started running; a checkout waiting for a slot is shared while it waits, and its age counts from slot acquisition (`startsLater`), not from queueing. At 8 s a probe still running answers `unknown` («timed out») and keeps running into the cache. None of the caps can make an answer `ok` that the direct probe would not give (`answer-limits.test.ts`, a seeded property test). On `SIDE_EFFECTING_GETS` (it spawns git). No `why` carries an env value, file contents or a path.

The chip (`enhanceStepChecks`, in `views/components/wiki-step-done.ts`, called from `enhanceStepDone` before Done's read-only gate, behind `wikiToolsFlag`): one GET when the article has a `.step-check` slot; rows paired by `pairStepRows` on the route's own `lane`/`row`/`laneRows` (never a slot's `data-check-*`); an error, a bad body or a `hash` other than the page's: no chips. The chip goes inside the reader-only slot, so Done's name and row text are unchanged.

The boot line (`boot-record.ts`, `boot-line.ts`, `GET /api/wiki/boot-line`, mimir plan «Drain the owner-step queue» P1). `src/index.ts` calls `startBootRecord()` as its first statement and never awaits it; static imports are already evaluated by then, so the record covers only code loaded later. The record reads, in the checkout holding `boot-record.ts` (not the working directory): `rev-parse --show-toplevel HEAD`, `symbolic-ref -q HEAD` (the FULL ref: `--short` prints `heads/main` when a tag shares the name), the tracked-file fingerprint (`readTracked`: `status --porcelain=v2 --branch -z --untracked-files=no`, then, only when an entry is listed, `diff HEAD --full-index -U0` hashed with the entries; a read past `TRACKED_MAX_LINES` or status's byte cap is `too-large`, never a hash of a prefix), and the subject's `(#N)`. A status `branch.oid` other than rev-parse's is «the checkout moved while muninn started». The route runs every local read on every request (a pull shows on the next read) and caches only origin's `ls-remote` answer, 30 s, in its own `ProbeCache` under its own key; `checkoutCompare` takes that cached read as `originHead`, so the partial-clone, in-progress and local-origin refusals and the contains-tip check stay live. Every call carries `CHECKOUT_GIT_ENV` and holds a slot of `sharedGitSlots`; the row, the tracked files and origin run in parallel under one `BOOT_LINE_BOUND_MS`, and a part still running then is named «… not read» (`unread`) without replacing the row. Past the bound, the request's git calls not yet started never start (`bootLineGit`'s cancel); origin's `ls-remote` is the exception in kind: it may be the route's shared cache entry, so it runs on a git the request cannot cancel (a cancelled read would sit in the cache for 30 s as a timeout no `ls-remote` ran), and an expired request does not begin it at all. The row needs no origin. A missing start commit is told by `cat-file -e <sha>^{commit}` exiting 128 «Not a valid object name» (plain `cat-file -e` exits 1, measured); a shallow clone, where descent cannot be told, says «moved since start». A merge commit (no squash) counts as a commit without a PR number. The client (`views/components/wiki-boot-line.ts`) is process-wide: it asks on each map load, on each return to the card from its cached body (a mount that loads no map), and when the tab turns visible and once a minute, those two only while the tab is visible and the card shows. A request still open after `BOOT_LINE_ABORT_MS` (20 s) is aborted so later asks go out. It places the line as the card's last child after every paint, outside the HTML the card compares; a landing equal to the line shown leaves the node in place (a selection on it survives), and a changed one waits out a held press or a selection on the card, as the card's own repaint does. The response carries no path. Not seen: code loaded from disk after start (the rows are the signal) and edits `git status` hides. Peer rows (P1b, `boot-line-peer.ts`, `GET /api/checks/boot-line`): with `MUNINN_PEERS` and `MUNINN_MACHINE` both set the payload adds `machine` (the local line's prefix) and `peers`, each peer's own line read over its peer route in parallel with the local one, bound by `PEER_BOOT_LINE_TIMEOUT_MS` (4 s; the peer bounds its own line at 3 s), so a slow peer reads «<name>: no answer» when its bound passes and never blanks the local row. Not a probe kind: a probe kind is a `<Check>` attribute a page can write. The request and the down-window code are the step-check peer client's (`peer-request.ts`), but the reader holds its own window instance: an older muninn that 404s the boot-line route must not make the step checks skip a peer that answers them; the reply check is its own (`readPeerBootLine`): `v`, `machine` equal to the name asked, a known row kind, every field present and typed, text ≤ 1,000 and unread names ≤ 100 chars run through the peer channel's unsafe-character strip after an invisible-character strip by Unicode class (Default_Ignorable_Code_Point, Cf, Co, Cn, U+2800, lone surrogates; a ZWJ emoji falls apart, a variation selector goes), a text with nothing visible left refusing the reply and such an unread name dropped, the branch only by `^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$` without `..`; anything off refuses the whole reply. An answer is kept 20 s per machine, a failure not (it opens the reader's 15 s down window). A row's reason (`why`, the «no answer» tooltip) alternates between asks for one down peer, so the unchanged check leaves it out and sets a changed reason on the row's `title` in place. The peer route answers only its own line, never its peers', so two instances that list each other do not loop. Without peers, or without `MUNINN_MACHINE` (as for step checks; the boot warning says so), nothing changes: no prefix, no rows, no peer request, so an unnamed laptop listing its own url never asks itself. The answering muninn needs `MUNINN_MACHINE` equal to the name the asker lists it under (its reply's `machine` is checked), and under `MUNINN_AUTH` ≠ off the peer route is admin-only: either way the row reads «no answer». The client draws one row per machine inside the same block (restart rows in `--tone-warn`, «no answer» in `--text-soft` italics), each row with its own tooltip (this muninn's on the local row, the machine's on an answer, the reason on «no answer»); the unchanged check compares every row (`data-boot-key`), a tooltip alone is synced in place.

## Related work (`related.ts`, `prRefs`, the Connections panel's top block)

The Connections panel's first section: the pages one hop from the open page,
newest first, each with the one line saying why it is there. It leads the panel
because it ANSWERS a question — "what else is this piece of work?" — while
`Linked from` and `Links to` under it are the raw lists it is derived from.

```
related = cites ∪ cited-by ∪ shares ≥2 PR refs ∪ shares a session, minus hubs, never transitive
```

Membership is ONE neighbour rule, `neighbours()` in `strength.ts`, which the
find palette's near map reads too (below). `computeRelated` turns each
neighbour into a why line and orders the rows newest first; the score the rule
also computes does not reach the row yet.

Deterministic: no model, no embedding, and it changes only when a page's text
changes. `Similar` in the same panel is the semantic answer; this one is the
answer a reader can reproduce.

**Never transitive**, and that is a measurement rather than a preference. The
largest connected component of mimir's raw link graph is 189 of 379 narrative
pages (`scripts/lint-series-dryrun.ts` in mimir, 2026-09-20), so "reachable"
groups half the wiki and says nothing. **Two shared PR refs, not one**: one
shared number pairs every page that mentions a busy week.

### `prRefs` — a derived index field

`WikiPageMeta.prRefs` is every PR a page names: the authored `prs:` list merged
with what the BODY names, normalized to `owner/repo#n` (the spelling
`PR_COORDINATE` in `provenance.ts` parses) and deduped case-insensitively.
`pagePrRefs` computes it in `buildWikiIndex`'s existing read pass, where the body
is already in hand — a derived field like `links`, so "no bodies in the index"
still holds. Absent, never `[]`, on a page naming none.

It is derived rather than authored because `prs:` is stamped on **0** of mimir's
379 narrative pages while the bodies name PRs constantly. Measured over the
whole wiki (547 pages, 2026-09-20): **156** carry at least one ref.

Three body shapes, in the order the one alternation regex tries them:

| Shape | Owner |
|---|---|
| `https://github.com/<owner>/<repo>/pull/N` | as written, any owner |
| `<owner>/<repo>#N` | as written — in PROSE, `PR_REF_OWNER` only |
| `<repo>#N` / `<repo> #N`, `PR_REF_REPOS` only | `PR_REF_OWNER` (`RuneLind`) |

Every clause of that is a shape the corpus contains:

- ⚠️ **Shape 2's owner is gated, and the two callers gate it differently.**
  `<a>/<b>#N` is also an anchor link, a wikilink fragment and a version string,
  so a BODY scan keeps it only for `PR_REF_OWNER`, matched without case. Without
  that gate `[x](plans/foo#3)`, `[[plans/index#3]]` and `v1.2/3.4#5` each minted
  a ref that pairs pages, and mimir's `log.md` carries a live `Jira-Cloud/PR#165`.
  One AUTHORED `prs:` entry keeps any owner (`normalizePrRef`, anchored end to
  end) — the documented frontmatter shape is
  `prs: [navikt/melosys-api#1234, RuneLind/muninn#543]` and `PR_COORDINATE` in
  `provenance.ts`, the single-value sibling, accepts any owner too. An authored
  entry is a declaration; a prose span is a guess. Measured cost of the gate on
  mimir: **822 → 819** refs over the same 156 pages — one false
  `Jira-Cloud/PR#165` and two prose spellings of `navikt/melosys-muninn#1`, both
  on pages the digest cut already excluded; the third occurrence of that PR is a
  pull URL and still pairs.
- **A bare `#N` is not a PR reference.** In this corpus it is a heading anchor or
  a count, so the third shape needs a known repo name in front of it.
  `PR_REF_REPOS` is `muninn`, `huginn`, `mimir`, `yggdrasil`, `claude-usage`,
  `claude-skills` and `claude-hivemind`. A name the list is missing costs a
  pairing, never a wrong one — the first two shapes stay open to every repo.
- **One optional space before the `#`, and no more.** The dry run allowed up to
  12 arbitrary characters there, which reads a repo named in one clause and a
  `#12` in the next as one reference.
- **The lookbehind keeps a longer path out.** In `src/wiki/store.ts` the `wiki`
  and `store.ts` segments are both preceded by `/`, so neither starts a match,
  and `x-muninn#5` is not `muninn#5`. `@` is in that class for the same reason:
  `rune@muninn#5` is a handle, not a PR.
- **An unparseable `prs:` entry is DROPPED.** `normalizePrRef` answers
  `undefined` and `pagePrRefs` leaves it out. The `jira` precedent (keep the
  typo, it pairs with nothing) does not transfer — two pages both parked on
  `TBD` carry two identical unparseable entries, which is exactly the
  `RELATED_SHARED_PRS_MIN` threshold. The provenance strip renders the page's own
  `meta.prs` verbatim; this is the DERIVED field.
- ⚠️ **Frontmatter is not body, and fenced and inline code is masked** —
  `stripFrontmatter` plus `markdownCodeRegions`, the two rules
  `extractEmbedTargets` already applies. Measured: both acceptance pages quote
  `prs: [navikt/melosys-api#1234, RuneLind/muninn#543]` inside a ```yaml fence
  documenting this very feature, and without the mask every page explaining
  provenance pairs with PR 543.

**The listing does not grow.** `toListing` strips `prRefs` on every caller and
opts it in for NONE — not even `includeProvenance`. It is the input to
`computeRelated`, which runs server-side and hands each row the refs it SHARES
with the open page (`signals.prs`, and the first two in its `why`); the raw
list is a dozen refs per page that no LIST renders. Measured on a 547-page
mimir clone, `GET /api/wiki/pages`:
**385,013 bytes before and after**, every row byte-identical.

### The rule (`computeRelated`, pure)

`computeRelated(index, relPath)` takes the built `WikiIndex` and answers the
DECISION — which pages, why and how strongly — never a listing row. Each row is
`{relPath, why, strength, signals}`: `strength` is `neighbours()`' score rounded
to one decimal, and `signals` is `{link: "out"|"in"|"both"|null, prs, sessions}`
in the open page's terms (`in` = the row cites the open page). `/api/wiki/page`
and `/api/wiki/related` map each decision onto `toListing` through one helper
(`relatedRows`), so a related row is the shape the panel's other rows are plus
those three fields, and this module stays testable without a Hono app.

Three cuts, each one a way the block fills with pages nobody meant — and **all
three are SYMMETRIC**: each says "this page is not a piece of work", which is as
true of the page you have open as of a candidate, so a bookkeeping or hub page
gets no block at all. Measured on the 547-page clone with the first two applied
to candidates only, opening `index.md` answered **340** rows (+220 KB on one
response), `plans/index.md` 246, `log.md` 189, and `flows/how-we-build.mdx` — cut
as a candidate at 27 backlinks — 36. Symmetric, the largest block was **33**
rows (`overview.md`) on the 547-page clone, 2026-09-20 — a past measurement of
the link graph's own bound; live mimir on 2026-10-04 (585 pages) gave 58
(`archive/mimir/2026-09-27-plan-backlog-triage.mdx`), still the largest on
2026-10-20 (617 pages): it links 59 pages with 40 words each, which the
index-shape cut below reads as a report, not an index. The memory wiki tops out
at 25 rows (189 before that cut). There is no `RELATED_MAX` cap,
because a cap drops rows from a page that really does have that many
neighbours. A FOURTH cut arrived with the session signal: a session stamped on
more than `STRENGTH_SESSION_DIGEST` (12) pages is a sweep and pairs nothing (see
"The neighbour rule and find" below). 12 is a forward-looking guard, not a
measurement: on 2026-10-04 no session sat on more than 3 mimir pages; revisit
after the provenance backfill.

- **Hubs**: a candidate with more than `RELATED_HUB_BACKLINKS` (25) backlinks is
  dropped, from EVERY source. A page cited by the whole wiki is not related work
  because this page cites it too. Measured on mimir, exactly two pages exceed it:
  `flows/how-we-build.mdx` (27) and `projects/muninn/dashboard.md` (26).
  An INDEX-SHAPED page is cut the same way, at both ends (`isIndexShaped`): more
  than `RELATED_HUB_OUTLINKS` (25) outlinks and fewer than
  `RELATED_INDEX_WORDS_PER_LINK` (32) words of its own per link
  (`WikiIndex.proseWords`, the body outside links and frontmatter). An index
  cites every page it lists and otherwise leads all their blocks (the memory
  wiki's muninn `MEMORY.md`: listed on 189 pages, row #1 on 156). The count
  alone cut content pages too — kode `concepts/arsavregning.md` (33 outlinks)
  lost its whole block and its place in 41 others. Measured 2026-10-20 over
  mimir, jarvis, kode and memory: index pages have 6–28.5 words per link,
  content pages 36–80. Cut: the three `MEMORY.md`, kode `archive/INDEX.md`,
  jarvis `Sources — RAG`/`Sources — Coding`, mimir `overview.md`, and one
  content page with a 33-link "See also" under 430 words (`life/sources/
  Filmmaking in the AI Era.md`, 13). Lint check 8 keeps the backlink cut alone.
- **Digests**: a page naming more than `RELATED_DIGEST_PRS` (15) refs is cut from
  the PR-sharing source — it names half the month by construction. It still
  appears through a real link, with the link as its reason. The cut is applied to
  BOTH ends of a pair: the inference is as false when the digest is the page you
  have open. Measured on mimir, 5 pages exceed it (`log.md` at 208,
  `plans/index.md` 83, the plans-index archive report 32, `index.md` 27, the
  review-9 blog 19), against 18 pages in the 6–15 band — the constant sits in a
  real gap.
- ⚠️ **Bookkeeping**: `index`, `log` and `CLAUDE`, by stem, in any folder
  (`isMetaStem`, the rail's own predicate). The hub cut does not reach them, and
  that is measured rather than assumed: on mimir `index.md` has **3** backlinks,
  `log.md` 4 and `plans/index.md` 6, because a catalog page LINKS OUT rather than
  being linked to. Without this cut they led the block on both acceptance pages.
  The campaign's dry run cut them by NAME; this is the same cut spelled as a
  predicate the reader already has. The stem comes from `pageStemOf`, the rail's
  own spelling, which strips ANY extension — `wikiPageStem` strips only
  `.md`/`.mdx`, so `plans/index.html` sat under `Bookkeeping` in the rail and
  arrived here as ordinary related work. ⚠️ `isMetaStem` is case-sensitive on
  all three stems, inherited from the rail.

**The open page's own ATTACHMENTS are excluded too** — a candidate whose `parent`
is the open page. The rail already shows them as that page's attachment chip, so
a row here is the same file twice on one screen (measured: opening
`plans/muninn-wiki-rail-grouping.mdx` listed its own
`-prototype.html`). Scoped to THIS page's children: an `.html` explainer
belonging to some other page is an ordinary candidate.

**Order is strongest first**, comparing the ROUNDED strength (so two rows that
print the same score are a tie), and a tie falls to `bySeriesDateDesc` —
`status_date`, else the durable git touch date, else mtime, at DAY granularity
with the rung as the tie-break, the rail's Series fold order. Ties are common:
every one-way link alone scores 1.0. The reader's `Newest` toggle re-sorts
client-side (below); the server has one order.

**The why line joins its reasons with ` · `** in a fixed source order —
`cites this page`, `cited by this page`, `shares <ref>, <ref>`, then
`shares session <ref>`. The shares reason names the first two shared refs in the
OPEN page's own `prRefs` order, in the full `RuneLind/<repo>#N` spelling: the
reader pastes that into a PR search, and a display form the ledger does not use
is one more spelling to reconcile. The session reason names at most two shared
sessions in the OPEN page's own deduplicated spelling (a bare ref is replaced by
its prefixed twin, whitespace trimmed), and the view wraps each ref in a
`<span class="wiki-why-sess">` so CSS can shorten it while the copied text stays
whole.

Series membership changes nothing here. A series member is an ordinary
candidate — the block is about links, and the rail already groups the series.

### Rendering

`relatedSectionHtml` (`views/components/wiki-related-view.ts` — pure string
building, in its own module so `bun test` loads it without a DOM) paints the block at the top of
`renderConnections`. Rows are the panel's own `.wiki-conn-item`, so the delegated
`[data-page]` handler opens them and there is no second click path; the why line
is a second line inside `.wiki-conn-text`, with each reason in an `<em>` and the
separators outside them.

**An empty block is omitted**, not rendered as a "nothing related" row: the two
sections under it already say `None` for the mechanism they name, and a third
saying it about a derived rule reads as a failure. `related` is `[]` on a page
with no neighbours and absent on an older server; both land as no block.

**The why line WRAPS.** `white-space: nowrap` + `text-overflow: ellipsis`
measured 353 px of line in a 248 px box at the default rail — 30% hidden, and the
hidden half is the `shares RuneLind/muninn#549, …` numbers the reason exists to
show, while a `toHaveText` assertion passed the whole time. The e2e measures the
element's own box AND intersects it with every clipping ancestor (the technique
`wiki-rail-series.spec.ts`'s census case uses), and counts the line boxes off an
explicit `line-height` so the row stays two lines.

**Contrast**: the why line is `--text-soft`, judged in all FOUR states a reader
meets — over `--bg-panel` at rest and over the row's own `:hover` fill, in both
themes: it carries the PR numbers the pairing rests on. A hovered row is not a transient
state: it is where the pointer is whenever a row is being read.

**Each row's meta line** (`relatedSectionHtml(items, editable, opts)`, all pure):
- **A strength bar** — one segment per counting signal (link, PRs, sessions),
  each as wide as what that signal adds (`strengthParts` in
  `related-constants.ts`, the one spelling of the weights that `strengthOf`
  sums), on the fixed scale of `STRENGTH_MAX`, so bars compare across pages.
  A digest's shared PRs draw no segment, since its `signals.prs` is `[]`.
  Segments are `--status-info` / `--status-magenta` / `--status-cyan`, each
  measured at ≥ 3:1 against the row at rest and hovered in both themes; the
  track is an outline, not a fill.
- **The score**, one decimal.
- **The NEIGHBOUR's age** (a proxy — a link carries no timestamp): the
  worked-on signal falling back to the update signal (`pageDateSignal(p,
  "worked", now)`), in the rail's spelling (`formatRailAge`), at the one
  `recencyNow()` instant. Its source marking (`workedAxisSource` + `workedChip`,
  the one derivation the rail's rows read too) is passed only while
  `workedAxisOn` is on; on a wiki the ledger does not cover (jarvis, the nais
  pod) the age has no `fallback` underline, as the rail hides its worked mode
  there. A listing that flips `workedAxisOn` repaints the block.
- **The series pill**, labelled from the rail's `seriesLabels`
  (`seriesLabelFor`). A row's LISTING fields — series included — are read from
  the listing the rail holds at render time, not from the page response, so a
  series write from the block's own `⋯` (whose forced listing refetch also
  repaints the block) moves the pill without reopening the page. The fresh
  listing entry REPLACES the row's listing fields (`freshenRelated` keeps only
  `why`, `strength` and `signals` from the row): `toListing` omits an absent
  optional key, so a merge kept a series the page had been removed from. Open
  hop rows are read the same way.

**`Strongest | Newest`** sits in the header once there are two rows, remembered
per wiki in `localStorage` (`muninn.wiki.related-order.v1:<wiki>`, every access
in try/catch). `Newest` sorts on the shown worked instant
(`pageDateSignal(p, "worked", now)`) at one instant — the date the age shows,
so the ages always read in order and a touched neighbour ranks by its touch
(D22), strength breaking a tie — and deliberately not the
`status_date`-first order the server's tie-break uses. Hop rows follow the same
toggle. Switching it keeps every open ▸ open, with its answer.

**▸ is the second hop.** It opens THAT row's own related work under the row:
`GET /api/wiki/related?wiki=&relPath=<row>&exclude=<open page>&limit=6` answers
`computeRelated` for the row's page minus the open page and the open page's
own attachments (compared through `normalizeRelPath`). `exclude` resolves
(`resolveExcludeRef`) as the relPath the listing spells (case-insensitive), the
same relPath without its extension, or a folder-less stem that exactly one
non-attachment page has — never a title or an alias, which `index.resolve`
would also match; one that resolves nothing is compared as given. `limit` is digits only (`parseRelatedHopLimit`), clamped to 1–20, and
anything else — signed, fractional, `1e3`, `0x10`, `5abc` — is the default 6
(`RELATED_HOP_LIMIT_DEFAULT`/`_MAX` in `related-constants.ts`, which the reader's
fetch reads too); `total` is the count before it. The client caches each
answer for the life of ONE page open — every `renderConnections` (a page open,
A → start → A, an in-place reload) resets it and bumps a generation, so an
answer arriving for an earlier open is dropped rather than cached for this one
— sends one request per hop while one is in flight, and does not cache a
failure: it shows `Related work unavailable.` and the next open asks again. ▸ carries `aria-controls` to
its body, which is `aria-live="polite"`. The block is still
one hop: this is an explicit request for another page's one hop, which is why
`related.ts`'s "never transitive" holds. The route is in the `wiki-read` group
and in `WIKI_READ_SLICE_PATHS` — a GET over data `/api/wiki/page` already
serves there, computed in process with no egress, so it is not on
`SIDE_EFFECTING_GETS`.

**Each row carries the series editor's `⋯` opener** (`seriesMenuBtnHtml`, on a
writable wiki and only where `canEditSeriesPage` allows — see Series → The editor). Which rows appear
does not depend on `series` or `series_label`.

Acceptance: `store.test.ts` (the three shapes, the fence mask, the frontmatter
merge, the bare-`#N` and unknown-repo refusals, the prose owner gate and its five
false shapes, the anchored normaliser and the dropped `prs:` entry),
`related.test.ts` (each source, the multi-reason why, the three cuts with the hub
threshold driven at 25 and 26, the same two cuts applied to the OPEN page, the
`.html` stem case, the attachment exclusion and its non-child control, the
never-transitive case, the shares reason's order and count, the case fold, the
self guard, the strength order and its tie), `wiki-related-view.test.ts` (the
empty-block guard — the shape a spec cannot reach, since an omitted block has no
element to assert on — the bar segments, the age marking, both orders, the hop
rows in the toggle's order, an open hop across a re-render and the ▸'s
`aria-controls`/`aria-live`, its body id stable across the toggle),
`routes/wiki-related-routes.test.ts` (the exclude cut, case-folded, with its
no-exclude control, an extensionless or stem `exclude`, a title, an alias, a
shared stem and an attachment's stem cutting nothing, the strict `limit` table
and the row shape),
`wiki-provenance.test.ts` (the strip on `/api/wiki/pages`, `related[]` on
`/api/wiki/page`) and `e2e/wiki-related-work.spec.ts` (the chain end to end, both
cuts against a real index, the listing's absent key, the why line's full
visibility, the contrast at rest AND hovered in both themes — bar segments at
3:1, score, age, ▸ and the toggle at 4.5:1 — strongest-first order, the toggle
and its remembered choice, the ▸ hop's cut, an open ▸ surviving the toggle, one
request for a ▸ re-clicked in flight, a refetch after A → start → A, an
answer for an earlier open dropped, a failed hop shown and refetched, a series
write from the block's `⋯` moving the pill, Remove from series taking it off
the row and an open hop, the worked axis flipped by a listing adopted at a
navigation that then fails, and a digest with no PR segment).
The spec sizes its fixture from `src/wiki/related-constants.ts` rather than re-typing the
numbers, so the FIXTURE TRACKS the constant and the boundary case holds at any
value — which is also why the import catches no drift by itself (measured:
25 → 10 and 25 → 30 both leave the spec green). The spec PINS each value
instead, one `toBe` per constant: a threshold is a measurement, and moving it
means re-measuring on the live wiki and moving the pin in the same edit.

## The neighbour rule and find (`strength.ts`, `session-refs.ts`, the `/` palette)

**One rule, two readers.** `neighbours(index, relPath)` answers the pages one
hop from a page, each with a score and the signals that put it there;
`computeRelated` (Related work) and `nearScores` (find) both call it.

| Signal | Counts when | Weight |
|---|---|---|
| Link | either direction | 1.0 one way, 1.6 both ways |
| Shared PR refs | ≥ `RELATED_SHARED_PRS_MIN` (2), both ends ≤ `RELATED_DIGEST_PRS` (15) refs | 0.6 per ref, max 1.8 |
| Shared stamped session | ≥ 1, the session on ≤ `STRENGTH_SESSION_DIGEST` (12) pages | 1.2 per session, max 2.4 |

A pair is a neighbour iff a signal counts, so every neighbour scores ≥ 1.0;
`STRENGTH_MAX` (5.8) is derived from the three ceilings in
`related-constants.ts`. Cuts and their sides: bookkeeping and hub on both ends
(an open page that is either gets nothing), the PR digest on both ends of the
PR signal, the session digest on the session (counted over every index page
stamping it), culled and the open page's own attachments on the candidate only;
an index-shaped page (more than `RELATED_HUB_OUTLINKS` (25) outlinks, under
`RELATED_INDEX_WORDS_PER_LINK` (32) words per link) is cut like a hub.
Sessions are keyed on the bare id (`claude-code:<id>` and `<id>` pair),
deduplicated per page and shape-checked — the helpers live in the leaf
`session-refs.ts`, which imports only `provenance.ts`, so nothing browser-side
pulls `session-ledger.ts`'s logging. PR and session sharing read inverted maps
built once per index object (a `WeakMap`), never per request. Pure, index-only,
age-free: `worked-order-invariant.test.ts` holds. Lint check 8.1 keeps its own
session pairing.

**The near map.** `GET /api/wiki/page` ships `near`: relPath → closeness for
the open page. A first-hop page scores `s/(s+1)` (≥ 0.5); a second-hop page
`near(parent) × 0.55 × s/(s+1)` (≤ ≈0.40), so no second hop outranks a first.
The walk never expands through a hub, keeps the best score per page and keeps
the `NEAR_MAX` (200) strongest. ⚠️ Keys are the listing's `relPath` spelling —
never the lowercased `normalizeRelPath` key, which zeroes the boost on any path
with a capital. Measured on mimir (585 pages, 2026-10-04): `computeRelated` +
`nearScores` together take 0.04 ms median, 0.84 ms max per page.

**The palette** (`views/components/wiki-find{,-view,-palette}.ts`). `/` (from
the page) and ⌘K (Ctrl-K off a Mac, from anywhere, a text field included) open
it; the rail's search box is unchanged. It ranks `allPages` in the browser
(the local rows; the Everywhere section below them is the one route, see
"Find everywhere" after this section). Grammar: free words soft-ANDed (below) and deduplicated after folding, a `"` on a free word dropped
(no phrase search) — but a quoted value after an unknown key stays one word
(`foo:"a b"` is the word `foo:a b`); `in:<text>`/`in:"<text>"` a substring of the series key or label;
`series:<key>` the series whose key IS that key, in the rail's fold (`"`
stripped on both sides) — what a series chip applies. A chip REPLACES the
query's `series:` tokens and keeps every other token, `in:` included, so its
count is what applying it yields for any listing and query (a seeded property
test in `wiki-find.test.ts` pins it): its full rows, plus at most
`PARTIAL_BAND_MAX` of its partial rows when that series alone has fewer than
`PARTIAL_BAND_MAX_FULL` full rows — the band rules run on the set the chip
produces, so a chip can count more rows than the current list shows for its
series. Chips sort by full rows first, then count. No row of chips is drawn: the
panel's series is the one a click filters by, and its chip gives the count;
`type:<prefix>`; `age:<N`/`age:>N` days on the worked-on axis, two bounds of
one direction keeping the tighter; `#tag` a tag prefix but `#<digits>` a
REQUIRED number word (a bare `12` stays a free word); `is:retired` admits culled pages; a known key with no value yet
(`in:`, `type:`, `#`, `age:<`) is ignored, and `<`/`>` alone counts as no value only after `age:` (a series
keyed `<` is a real value); any other `key:` is a free word. A free word
scores the fields it hits: title 3, series key/label 2, tags/aliases/file name 1.5
(the name without its date and ending, hyphens kept, so `team-rollout` and
`rollout` both find `x-team-rollout.mdx`),
description 1, `status_note` 1, relPath segment start 1. **Soft AND:** filters
stay hard; long free words do not. Every listed page hits every REQUIRED word —
a `#<digits>` word and any free word shorter than `FIND_SHORT_WORD` (3) folded
characters, since `i` or a half-typed `w` hits most pages (measured: "felles i"
listed 556 of 587 mimir pages before this rule). A page hitting all words is in
the full band, ranked as before; one hitting fewer but at least `findNeed(n)` of
the n LONG words (1 for n ≤ 2, ⌈n/2⌉ from 3) is in the partial band, strictly
below every full row — so a one-word query is plain AND. The partial band is a
bounded rescue: a query whose full band has `PARTIAL_BAND_MAX_FULL` (5) or more
rows gets no partial rows, and a weaker one gets at most `PARTIAL_BAND_MAX`
(10), ordered by words hit, then by the rarity of the long words the page hit
(Σ ln(1 + pool / pages hitting the word), over this query's filtered pool),
then score. Measured on mimir: `wiki` has 151 full rows, while `wiki retire`
has 4, so before the cap it listed 150 partial rows, 147 of them hitting only
`wiki`; now it lists 4 + 10, the 3 pages hitting `retire` first. Partial rows
past the cap are in none of `rows`, `groups`, `total`, `partials` or the
footer. A chip can still count them: its count is what its series-filtered
query returns, where the threshold and the cap apply to that series alone
(measured on mimir: under `wiki retire` the `wiki-provenance` chip counts 7
while 2 of its rows are listed). A series group never
spans two words-hit tiers, or a partial row would show inside a full group. A
partial row says which words it is without, stands under «Not every word» when
full rows stand above, and marks only its own words. The footer for rows past `FIND_ROWS_MAX` says "N more — narrow the
query": the largest partial result (4 + 10) fits under that row cap, which is
the palette's only limit, so only full rows are ever hidden, and another word
can drop them. A digit word matches a whole number outside any ISO date, in
the scorer and the highlighter alike, so `9` does not hit `2026-09-…`; it
scores in the title (4), the file name (1.5), the description and the
`status_note` (1) only, never in tags, series or the folders of the relPath. Series groups, keys and
labels are the rail's (`seriesKeyOf`, `seriesCensusKey`, `seriesHead`). Score = text × (1 + 0.8 × near) + 0.6 × e^(−age/30). The
pool drops bookkeeping pages, attachment children and (unless `is:retired`)
culled pages; a superseded page stays and names its successor. Rows group by
series, groups ordered by their best row; a no-series row is a group of one,
so the best match is always the first row. The groups give the order only: no
heading is drawn for them. The highlighter is ONE pass with a
combined pattern — word-by-word replacement corrupts its own `<mark>` markup.

⚠️ **The dialog root owns every key pressed inside it**: its keydown handles
the palette's keys and then stops propagation on every keydown, so no
document-level reader shortcut (`]`, `f`, `g`, `t`, `v`, the pane ladder's Escape)
fires from inside the palette. Capture-phase listeners still run first: the
graph card's Escape stands aside under `modalOpen`, and the ref-link peek's has
nothing to close, since opening hides any peek (`hideRefPeek`). Closing REMOVES
the node and returns focus to the opener. Opening is refused while another
dialog or menu is open. The header's menu, which `modalOpen` does not see,
refuses `/` (`navMenuOpen`) and is closed by ⌘K (`closeNavMenu`). A held Enter
counts once. A palette opened before the listing arrives says
"Loading pages…" and ranks when it lands, or says "Couldn't load pages." when
the boot request fails. Once it shows rows, a background adoption (focus
refetch, heartbeat) does NOT repaint it, which would move the rows under the
reader's eyes, so the rows re-rank over the new
listing on the next keystroke. Back/Forward closes it; a page load does not
(the boot's own `?relPath=` load lands after a palette opened during it, and a
load the reader starts from a row closes the palette first). The open page's
`near` is dropped when a load starts, so a failed or aborted load boosts
nothing. During an IME composition the root acts on
no key. Acceptance: `strength.test.ts`,
`session-refs.test.ts`, `routes/wiki-near.test.ts`,
`views/components/wiki-find.test.ts` and `e2e/wiki-find.spec.ts`.

**The slides in it** (`FIND_SLIDES_ID`, plan `muninn-jump-from-anywhere`, part 3). Between the names and Everywhere: `GET /api/slides/search?for=box`, asked 120 ms after the last letter, from three characters, and only where Everywhere is served. All shows four videos and «All slides with …»; the Slides tab has up to 24. A filter is about pages, so only the Slides tab looks past one. The answer stays while one is in a tab without slides. ⚠️ `slidesPainted` holds the markup on screen, without the chosen row: painting the same again would load every picture anew. A slide opens on the wiki page about its video (`&slide=<second>`), in the reader in place through `openPage(wiki, relPath, second)`, and in the slide search when the video has no page. Enter before the slides have come waits for them (`slidesEnter`) when nothing else was found. The browser tests are in `e2e/slide-viewer.spec.ts`, which has slides.

**The query log** (`find-log.ts`, `POST /api/wiki/find-log`). (A line can have an empty `q` when what was opened stood in the empty box: `section` `last`, `page`, `slide` or `go`.) The palette appends one line per event to `~/.muninn/wiki-find/queries.jsonl` (`WIKI_FIND_LOG_DIR`), unjudged: a row opened (Enter, Space on a focused row, a click, a new-tab open, a Meta, Ctrl or Shift click, a middle click through `auxclick`) or a dismissal with `opened: null` (Escape, a scrim click, the toggle key). Each line carries `session` (one palette opening), `q` (the box, two characters or more), `shown` (the text the rows on screen were ranked for; it differs from `q` inside the 120 ms debounce and is empty before the first rank of typed text), the row (wiki, relPath, `rank` from 0 inside its `local` or `everywhere` section) and the row counts, with `rows.everywhere` a count only when the answer held is for the free text in the box, else null (a filter, under three characters, a pending or failed fetch, an open IME composition). `session` is 32 hex characters from `crypto.getRandomValues`, because `randomUUID` is missing on plain http off loopback. Nothing is deduped in the browser: a miss is a session with no opened line, e.g. `jq -s 'group_by(.session) | map(select(all(.opened == null))) | map(last.q)' queries.jsonl`. Not logged: an Alt click (a download), a Back press, a tab closed or reloaded with the palette open. The route is JSON-gated and in the `wiki` group, so a pod has none; the palette sends only where Everywhere is served.

**Find everywhere** (`GET /api/wiki/find-everywhere?q=&limit=`, default 20,
max 50; core `src/wiki/find-everywhere.ts`, route
`dashboard/routes/wiki-find-everywhere.ts`). Tier 2 of the palette: one query
over EVERY registered wiki through three legs run in parallel, fused, no model
call. Registered in the `wiki` group (nais drops it, and the palette asks only
when `wikiToolsFlag()`), admin by the zone model's default-deny like
`/api/wiki/similar`, not in `WIKI_READ_SLICE_PATHS`, and on
`SIDE_EFFECTING_GETS` as an amplifier (a cross-site GET is 403 before any
upstream call). The query is capped first: `QUERY_MAX_CHARS` (200) code points,
then `QUERY_MAX_WORDS` (12) free words; filter tokens are dropped
(`findFreeTokens`, which reads the ranker's own classification: a token is a
filter exactly when `parseFindQuery` reads it as one, and a quoted phrase
after an unknown key counts as its words), and `sources.query.truncated` says
when a cap cut it. The text leg gets the free tokens as typed, so `#12` stays
a hard number there; the remote legs get `freeText` — the same tokens with
`#12` sent as `12`. A token's text form re-parses to itself: a word the
parser would read as a filter or a number when bare (`"type:plan"`, `"#tag"`,
`"#12"` typed quoted) is quoted, so the palette's request, the cap and the text
leg's own `rankFind` all read the same free words the box did
(`everywhereRequestQuery`). Text under 2 code points answers empty with every leg
`skipped` (`query too short`); the check reads the TEXT form, so `#5` still
runs the text leg while the remote legs skip its one-digit remote form.
- **text** — `rankFind` over each wiki's pages with every palette rule,
  merged by (words hit, score), top 30.
- **huginn** — ONE `/api/search` over the union of the loaded wikis'
  `collections`, `limit=15`, **`brief=true`, 3 s budget**, body capped at
  1 MB. `brief` is load-bearing: measured 2026-10-04, the default (reranked)
  search took 5–12 s, `brief` 50–210 ms with near-identical ranks. A hit is a
  page when a wiki holding its collection resolves its `id` as a relPath, and
  the FIRST wiki that resolves it decides: a page that wiki hides is dropped,
  never looked up again in another wiki at the same relPath. No registered
  wiki has collections ⇒ the leg is `unconfigured` (`no wiki collections`);
  some do, but none of their indexes loaded ⇒ `skipped`
  (`no wiki index loaded`).
- **sessions** — claude-usage `/api/search?limit=25`, read through
  `claudeUsageJson` (body capped at 2 MB, query string built by
  `URLSearchParams`, so a lone surrogate cannot throw) under a **3 s budget**,
  huginn's. claude-usage runs its ingest tick in its HTTP process and stalls:
  measured 2026-10-04, p50 70 ms, p95 215 ms, ~3 % over 2 s, max 6.8 s; at
  2 s (its own busy_timeout) a named target fell from #1 to #11 during a stall.
  Joined on the bare id onto every page whose `sessions:` names the session
  (`sessionPages`, one inverted index per index build). Page score =
  Σ 1/(60 + i) over the 0-based ranks of WELL-FORMED rows only (a malformed
  row shifts no later rank and no head gate). The `/api/sessions-by-id` title
  lookup runs after it under its own 400 ms budget and is optional, so it can
  never spend the search's budget: the leg's `ms` is the search alone, and
  `sources.sessions.titles` (`ok`, `timeout`, `failed`, `skipped`) reports the
  lookup. This is the leg that finds a page by the
  words of the sessions that WROTE it: "felles melosys-kode-wiki" never appears
  in `plans/melosys-muninn-shared-wiki.mdx`. `CLAUDE_USAGE_URL` unset ⇒
  `unconfigured`.

Both remote legs drop what the palette's pool drops (`inFindPool`): retired and
bookkeeping pages and attachment children (paired by stem, suffix or link, e.g.
a `plans/*-prototype.html`); the text leg has the pool already. Huginn
snippets are reduced to plain text (`plainSnippet`) before the ~200-character
clip. huginn cuts a chunk mid-markup, so every construct may arrive
unterminated: the `tags: …` / heading breadcrumb, fenced code (an unclosed
fence to the end), `<!-- -->`, MDX/HTML tags (attributes may carry `>` inside
quotes or braces; a tag the clip cut off ends the snippet) and `{…}`
expressions go; headings, bullets, checkboxes, table rows (cells joined by
` · `), blockquotes, `> [!type]` markers, inline code, `[[target|label]]`,
`[label](url)` and images flatten to their text, an unclosed `[[` or `[` keeps
its text, and five entities are decoded. A `<` opens a tag only before `/`,
`!`, or a letter with no word character in front, so `x<y and z>w` stays
prose. A tag or `{` with no closer ends the snippet only when it reads as cut
off — a tag to the end of the text with a bare name, an `=` or a `{`, or a `{`
before a non-space — so `when n <k the loop ends…` and `Use { to open a block`
stay prose. Inside `{…}` a quote counts only when paired (`{x | x's > 0}`
closes at its `}`); `__init__` stays (emphasis is stripped at word boundaries). Session snippets carry their
match spans as offsets (`marks`), not markup, so the client escapes the text
and wraps the spans itself.

**Bounds, in order.** The wiki indexes load FIRST, all in parallel under one
`INDEX_TIMEOUT_MS` (2.5 s). The route lists a root once (`uniqueWikiRoots`:
the first entry's name wins — `findRowsWikiName`'s rule — and the collections
are the union of every entry's), so an aliased root is not searched twice and
a hit in the second entry's collection still resolves. A wiki that misses the bound answers from its **last-good
index** (kept per root in `find-everywhere.ts`) and is named in
`sources.indexes.stale`: after the store's 5-minute TTL every expired wiki
rebuilds at once (measured 1.85–1.97 s for 5 wikis), so a modest slowdown
would otherwise empty the section. The late rebuild still lands as the next
request's last-good index; nothing waits on it past the bound. A wiki with no
last-good index, or whose load fails, is skipped and named in
`sources.indexes.skipped`. A request aborted during the load runs no leg and
reports all three `aborted`. Only then do the legs start, each on its
own timer combined (`AbortSignal.any`) with the request's own signal, so no
leg's `ms` includes the index wait, and a palette fetch the reader abandoned
(`c.req.raw.signal`) cancels the huginn and claude-usage calls behind it. Each
remote call is also raced against its signal, so a seam that ignores the
signal still cannot hold the leg past its budget. A failed leg says why:
`timeout`, `aborted`, `unreachable` (no answer), `HTTP <n>`, `bad response`
(not JSON, over the byte cap, or JSON that is not the contract), else
`failed`. A failing leg never fails the request.

**Fusion** is reciprocal rank fusion (k = 60, weight 1 per leg), then **heads
first**: every leg's heads move to the top, in fused order. Plain RRF dropped
"which gate runs count" from #3 to #7, because pages mediocre in two legs
outvoted huginn's #1. A leg's heads are its #1 plus every page TIED with it on
that leg's own score (a tie is never split by spelling) — with two
restrictions. A text #1 in the palette's partial band (it hit only some words)
is no head: a long `status_note` hits `which`/`from`/`count` by substring, and
one such plan was text #1 for two unrelated queries. A sessions #1 is a head
only when its session is in claude-usage's top `SESSIONS_HEAD_TOP` (5):
session search ranks loosely, and a page carried by the 20th session is a
vote, not an answer. Huginn ties on its `relevance` — and a huginn #1 (or a
page tied with it) is a head only on **agreement**: the text leg or the
sessions leg also returned that page for this query, at any rank
(`agreedHuginnHeads`); otherwise it only votes. `brief=true` relevance is
rank-derived, so nonsense ("qzxv wplkj frobnicate", "🧭🧭") gets a confident
#1. A word-list rule cannot close this: round 1 required a long query word in
the title, relPath or snippet, and "the qzxv wplkj" made an unrelated page a
head; round 2 added an English + Norwegian stopword list, and its verify pass
measured 11 more function words (`about`, `will`, `were`, `also`, `more`,
`jeg`, `noe`, `hvem`, `være`, `etter`, `mellom`) that still did on real
huginn. The text leg's cross-wiki merge, the sessions leg's page order and
`fuseLegs` break ties by code unit, never `localeCompare` (ICU ignores
`\u0000`, the key's separator). `rankFind`'s own per-wiki order is the
palette's and still ends on `localeCompare` by relPath (`byPath`).

A failed leg is logged: the first sighting of a (leg, label, host) warns,
repeats log `info`, an `aborted` leg logs nothing, and no line carries the
query (`logLegFailures`).

**Egress.** The reader's typed free text (capped as above) goes to
`knowledgeApiUrl` and `claudeUsageUrl`, and the session ids already stamped on
pages go to claude-usage's title lookup. Either can be another machine: on the
laptop `CLAUDE_USAGE_URL` is a tailnet address of the mini. Page CONTENT never
leaves: the legs send the query and ids, and answer with ids the route maps
onto the local index. That is why this route carries no `WIKI_READONLY_ROOTS`
prologue and still answers over read-only roots (see the egress list under
Readonly).

**The palette's Everywhere section** (`findEverywhereHtml`). `everywherePlan`
decides per query: off (the route is not served, or free text under 3 code
points), `filtered` (a token the ranker reads as a filter — `in:`, `series:`
and `type:` with a value, `age:<N`/`age:>N`, `is:retired`, a `#tag` — means
"narrow this wiki": no fetch, and one quiet line says the section is off; an
unfinished `type:` is no filter, and `is:foo` is a word), or a fetch KEYED on
`freeText`. An edit that keeps the free text (a trailing space, quotes, a
filter token, a chip) neither aborts nor refetches nor blanks the rows; only
the dedupe re-runs. A new key fetches 250 ms after the keystroke, aborts the
fetch it replaces and drops any answer for a key that is no longer the box's.
A filter typed inside that debounce cancels the fetch and keeps the last
answer, and free text that returns to the last answer's key (`felles t…` →
`felles type:`) reuses it rather than asking again; the request carries the
free words only (filters out, `#12` kept, filter-shaped words quoted), never
the box's raw text. During an IME composition nothing is fetched and the
last answer's rows stay on screen; `compositionend` fetches. A listing still
loading (or failed) leaves Everywhere as the list, its first row active; when
the listing lands or fails, the selected row and a focused row follow their
IDENTITY (wiki + relPath) to wherever the repaint put them, so focus never
drops to `<body>` and Enter never opens a different row, and
`aria-activedescendant` is re-synced on every paint. The section lists fused rows not
already shown locally. The route (not the core) adds `page` to a row, what the
lists the server holds tell about it. Which leg found a row is not shown; the
panel names the sessions that led to it, for a LOCAL row too. "This wiki" is the
name the page injects as `__WIKI_FIND_ROWS__` (`findRowsWikiName`): the FIRST
registry entry on the served root, the name the route's rows carry, so on
aliased roots (`a=/w,b=/w`) `?wiki=b` dedupes against `a`; under the
`WIKI_DIR` override (page name "") it is the registered root's name. Only the
palette reads it. `__WIKI_FIND_SELF__` (`findSelfWikiName`) stays the
REQUESTED name (`b`), because the answer cards, the answer export, new-since
and the Agent lens send it as `wiki`: answer rows and new-since baselines are
keyed by it and `WIKI_ANSWER_WIKIS` is checked against it. The
degrade line names every failed, unconfigured or skipped leg with its label
(a too-short query is not news), every skipped or stale index and a cut
query. The section paints alone — the local rows are never re-rendered when
it lands — so focus and the selection stay put (the #639 focus finding). The
arrow keys walk both sections; an Everywhere row of this wiki opens in place,
another wiki's loads its reader URL.

Two known limitations. **A session that searched for X makes its stamped page
match X**: the sessions leg joins on every session a page names, including
the session that went looking for the page, so the eval that measures this
leg excludes the campaign's own sessions. And **`e2eEnv()` does not blank
`KNOWLEDGE_API_URL`**: a spec that boots its own muninn points it at a stub or
a closed port, but the shared 3011 config server defaults to
`localhost:8321`, a live huginn on a developer machine. Acceptance:
`src/wiki/find-everywhere.test.ts`,
`views/components/wiki-find-everywhere-view.test.ts`,
`e2e/wiki-find-everywhere.spec.ts` and the nais case in
`e2e/wiki-nais-read.spec.ts`.

**The box on every other page** (`views/components/find-box.ts`, `find-box-browser.ts`; `GET /api/wiki/find-names?q=&wiki=`, `dashboard/routes/wiki-find-names.ts`). ⌘K, Ctrl+K and the button in the header open the same palette everywhere; `/` stays the reader's own. Three pieces:

- **The small piece** is in every header (`renderNav`): the key, the button and muninn's own pages. It draws the empty box and moves the focus at once, then loads the rest from `/find-box.js`. Until that has come it keeps the keys, closes on Escape and remembers one Enter and how far down the arrows went. In the reader (`renderNav(…, { reader: true })`) only the button and the list of pages are drawn: two pieces that both answer ⌘K would close what the other opened.
- **The palette** (`wiki-find-palette.ts`) has two sources, `port.names`: the reader's listing, ranked in the browser, or the server. With the server the rows on screen can belong to the letters before; then they are dimmed, none is chosen, the arrows are counted for the rows that come (never past the last name) and Enter waits for the answer to exactly what is typed (`settled()`). One more letter, Escape or an answer without rows drops that Enter.
- **The route** ranks the pages of all wikis in one list with `rankFind`, with `FIND_OPEN_WIKI_BONUS` for the wiki the browser opened last. It answers from the lists as last read and says how old the oldest is.

⚠️ **Reading a wiki stops the whole server**, about two seconds for the largest, so it must not start while someone types. `src/wiki/list-refresh.ts` waits until the questions have stopped for `REFRESH_PAUSE_MS`, then reads the old lists that were asked about one at a time, and stops between two when a new question comes, also when nothing was old at that question and a list turns old in the pause. The page map asks the same refresher (`dashboard/routes/wiki-list-refresher.ts`), about its own wiki only; a second one with its own clock read a wiki while someone typed. While it reads, the box asks the same question again by itself (`again=1`, which starts no clock) at most `FIND_AGAIN_MAX` times. «Read them again» (`read=1`) reads every wiki now. A wiki never read since the start is waited for up to `INDEX_TIMEOUT_MS`, then named in `lists.loading`; an Enter is not kept then, since the right page may be in that one. The box's Everywhere request sends `lists=last` for the same reason.

⚠️ **A window that covers the page and has no `role="dialog"`** is not seen by `modalOpen`, and the box would open under it. Such windows stand in `WINDOWS_ABOVE`; a new one goes there too. Giving them the role instead stops `j` and `k` on Summaries.

**What it draws** (`wiki-find-view.ts`, from `DrawnPage`). Rows and panel draw one shape, `drawnPage` in `wiki-find.ts`, made in the browser from the reader's listing and on the server by `routes/find-page-card.ts`. Rows, from the top: muninn's own pages, «Opened last» (empty box only, `localStorage` `muninn.find.last.v1`, without the page one is on), the names, Everywhere, and shortcuts («Go to» in an empty box, «Look further» under a search). One number walks them all (`rowAt`). A shortcut chosen only because nothing else had come gives way to the first real row, and Enter does not take it while something is still being looked for (`stillLooking`). The panel (`paintSide`) follows the chosen row, and moving the mouse chooses one. The reader's listing lacks a page's first line (`desc`), which most pages have for a summary, so there the panel asks `GET /api/wiki/find-card` for it, for the row the choice rests on. A row under «Opened last» is asked about on every page: the browser keeps only what lasts of it (title, type, address, first line), and the answer takes that row's place in the panel and in what is kept (`asTold`). A page that is gone stays a row there. **Tabs** (`FindTab`): Tab in the field goes to the next, past the last to the buttons, then round to the first. «Plans» is type `plan`, which a wiki gives its folder in `.wiki-reader.json`. The read slice has neither tabs nor shortcuts. The box's frame is in `findFrameStyles`, which every page's header carries; the rest comes with the code.

**Muninn's own pages** (`ownPagesFor`) are the header menu's entries, found by the start of their name or, from the third letter, of another name (`also` in `MENU`). They stand above the wiki pages, open at once, and leave out the page one is on. The query log's line carries `page`, the address the box was opened on, and `opened.section: "page"` with `href` for one of these. Not for role `user`, and not where the `wiki` group is dropped. Acceptance: `src/wiki/list-refresh.test.ts`, `routes/wiki-find-names.test.ts`, `wiki-find.test.ts`, `site-nav.test.ts` and `e2e/find-box.spec.ts`.

## Share (`POST /api/wiki/share`, `GET /api/wiki/share/presets`)

Turns one wiki page into a pasteable post — the reader's **📤 Share** breadcrumb action, beside 💬 Discuss. One fenced one-shot on the wiki's synthesis bot (`resolveWikiSynthesisBot`, same routing as Ask), streamed as markdown, and on completion three server-rendered strings. Prompt/preset/body-prep layers live in `src/share/` (see the Share row in the repo `CLAUDE.md`); the SSE runner is `dashboard/routes/share-sse.ts`, the dialog `dashboard/views/components/share-dialog.ts` (+ its pure half `wiki-share-dialog.ts`).

- **The page reference is `relPath` first, the page NAME as the rename fallback** — the shared `resolvePageRef` contract of Explain, fact-check and Similar, so an ambiguous stem 404s (see Registry). Resolving the stem alone could write a post from a different same-stem page than the one on screen.
- **POST, and the ordering is a requirement.** This is the FIRST POST+SSE route in the family (the other `streamFactcheckScaffold` callers are GETs). Every body check — missing `page`/`preset`, an unknown `lang`, both text caps, an **unknown preset id** — returns a plain JSON 400 BEFORE `streamShareSSE` is called; after `streamSSE` commits a 200 the only way to report a bad request is an `app_error` nothing can tell from a model failure. It is POST rather than GET because the reader can EDIT the prompt before generating.
- **Over-cap is a 400, never a truncation** (`SHARE_PROMPT_OVERRIDE_MAX` 8k, `SHARE_EXTRA_MAX` 2k). A silently shortened prompt changes what the model was asked without telling anyone, and the reader reads the result as an answer to the instruction they wrote.
- **An unknown preset id is refused, not defaulted.** `findSharePreset` returns undefined for a present-but-unknown id (an ABSENT id still means "the default"), so the route 400s instead of generating with the neutral prompt and reporting it as the picked preset's output. The check runs after the WIKI resolves (an unknown wiki reports the wiki, not the preset) and independently of the bot: a resolved bot's `prompts/share*.md` files override or extend the shipped set, and with no bot the shipped set (`resolveSharePresets(undefined)`) is the list.
- **The prompt is instruction → language rider → extra → fenced source, in that order.** The rider goes AFTER the reader's edit on purpose: an edit rewrites the SHAPE of the post, not the language toggle, and rider-first let "…in English" inside an edited prompt silently beat a toggle left on Norsk. Every interpolated field is fence-neutralized (`neutralizeShareFence`, the `neutralizePromptFence` treatment).
- **The web tools are fenced off** — `SHARE_EXCLUDED_TOOLS` (WebSearch/WebFetch) unioned onto `FENCED_EXCLUDED_TOOLS`. The product is a summary of a source the sender chose; a model that fetches the web mid-summary puts claims that are not in that page into a post going out under the sender's name. It also removes the latency tail from a call whose whole input is already in the prompt. Preflight therefore needs **no** web-tools connector and **no** collections (`resolveSharePreflight` is just unknown wiki → unloadable index → unknown page); a page that reduces to no prose is refused before the slot is taken.
- **Streaming needed a passthrough.** `FencedOneShotOptions` gained an additive `onProgress` (the underlying `tracedOneShot` always had one, it simply was not forwarded) — the two pre-existing fenced callers omit it and are unaffected.
- **Per-page single-flight, 409 `{state: "running", expiresAtMs}`** — the claim-retry registry pattern verbatim, including the lazily-evaluated expiry (`SHARE_TIMEOUT_MS` + `SHARE_SLOT_SLACK_MS`, so the slot outlives the run's teardown), the identity-checked release, the happy-path-only acquire and the release-on-synchronous-throw handover. Bounding the inputs is not bounding the rate: one POST buys a whole-page summarization, and a double-click, a reload mid-stream or a second tab each buy another.
- **The `done` payload is exactly `{markdown, slack, mailHtml}`** and the tabs are **Slack | email | markdown**. Telegram is OUT of v1 (product decision 2026-08-11): no tab, no fourth string, and deliberately not a disabled placeholder either — the send action arrives in a later PR. Rendering is server-side (`formatSlackMrkdwn` / `formatEmailHtml`, the same renderers delivery uses) so there is no second client implementation to drift.
- **The client consumes it with `fetch` + a ReadableStream, never EventSource** — the claim-retry rationale, and here it is the 409's `expiresAtMs` that would be unreadable, plus an auto-reconnect straight into the single-flight slot the first connection holds. Framing is the shared `makeSseFrameParser`.
- **`GET /api/wiki/share/presets?wiki=`** serves the merged preset list WITH its content (the dialog shows and edits the prompt) plus the language list. Read-only, model-free, 404 on an unknown wiki; a bot-less wiki still gets the shipped set with `bot: null`.
- **One dialog module, one copy per page.** `share-dialog.ts` owns the state and the document listeners; `share-dialog-browser.ts` publishes `openShareDialog` on `globalThis` for pages that cannot import (the `/summaries` mount). The /wiki reader IMPORTS it from inside `wiki-browser.ts`'s bundle and never loads the standalone script — doing both would put two module states and two listener sets on one page.

## Walk me through (`POST /api/wiki/walkthrough`)

A 🧭 button on each section heading opens a panel with steps and a quiz for that section. Pure half `walkthrough.ts`, wire `walkthrough-wire.ts`, runner `dashboard/routes/walkthrough-sse.ts`, panel `dashboard/views/components/wiki-walkthrough{,-view}.ts`.

- **A section is named by heading text + ordinal + count.** The reader decorates `.wiki-article > h1…h6`, which are exactly the TOP-LEVEL heading blocks of `parseBlocks(readerBody(page))` (`readerBody` is `renderWikiHtml`'s own preamble, exported): a heading in a `<Fold>` or another component is inside its wrapper, one in a fence is code. Both sides compare RENDERED text — the client `textContent` minus reader-only chrome, the server the heading rendered through `renderWikiHtml` and reduced by `htmlPlainText` — so inline code, links, emphasis and inline components agree. `headingLine` (`markdown-ast.ts`, a side table like `paragraphLines`) gives the source line; a section ends at the next heading of the same or a higher level, else at EOF. A heading inside a component gets no button but still ends a section, at the line of the top-level component that holds it: plan pages wrap every later `##` in a `<Fold>`, and counting top-level headings only made «Brief» run to the page's last section (110k characters on a real plan, refused by the 16k cap). A stale `hash` is a 409 `{stale: true}`, and the panel offers Reload (the reader's in-place reload, which re-adds the buttons with the fresh hash). Under a MATCHING hash a heading or `count` the server cannot place is a 422 `code: "heading_mismatch"`, logged at warn: the page is the one the reader rendered, so reloading would send the same identity. Without a hash a `count` mismatch stays the stale 409. The client reads the hash at click time, because the reader's own series write moves it (`adoptOwnSeriesHashes`) without re-rendering the article.
- **One plain text, two readers.** The model gets the section as `sectionPlainText` (rendered, whitespace collapsed). A quote matches when it is a substring of that text after `foldForMatch` on both sides: NFC, a small typography fold (curly and angle quotes to straight, dashes to `-`, arrows to `->`/`<-`/`=>`, `…` to `...`, soft hyphen and zero-width characters dropped; JS `\s` makes the BOM whitespace) and whitespace collapsed. The quote is never re-rendered as markdown, so literal `**` from a code span matches as written; failing that, `stripMarkdownSyntax` removes the quote's syntax and never its content — first line-start list, quote and heading markers and code-span backticks, then emphasis delimiter runs that pair under CommonMark's flanking rules — so `` `a_b_c` `` matches `a_b_c` and `**review gate**` matches `review gate`, while an intraword `_`, a lone `*`, a link destination or a wikilink target stays and matches nothing. A match must start and end on whole source characters (`>` does not match inside `→`). A kept item's `quote` becomes the matching span of the section's plain text, so the panel shows only section text, and a span under `WALKTHROUGH_QUOTE_MIN` (12) characters is dropped. Every step dropped is an `app_error` with `code: "all_dropped"`; an unparseable reply `code: "parse_failed"`; a malformed ITEM is a `malformed` drop, not a failure.
- **Guards are Share's.** JSON gate (415), every body, page and section check as plain JSON before the stream commits, `egressRefusal` before bot resolution, `toolSurface: "none"` plus the web pair excluded, no entries in `src/auth/` (default-deny keeps it admin-only), `wiki` group (nais drops it). Up to `WALKTHROUGH_MAX_INFLIGHT_PER_PAGE` (3) runs per page, since a closed panel aborts the client but not the model call.
- **The button stays out of the heading's text.** The 🧭 is CSS generated content on an empty `<button>`, so `textContent` of an `hN` is exactly its text for ref-link slugs, Explain's and Fact-check's `ctx`, and specs. The button is one tab stop per heading. The panel closes when the article holding its opener is swapped out (a `childList` observer on `#articleWrap`, which every page load, failed load and Ask answer replaces), not from each navigation path.
- **Escape closes the thing focus is in.** The panel's Escape fires only with focus inside the panel; focus on a 🧭, in the article or in the rail belongs to another owner (the fact-check card closes on any Escape from inside `.wiki-article`), so one Escape closes one thing. Owners that stop the event (peek, glossary tip, graph card, rail options, Share) never reach it; focus mode's `preventDefault` wins through the `defaultPrevented` guard, so with focus mode on the first Escape leaves focus mode and the second closes the panel. The panel is `role="region"`: `modalOpen()` reads every visible `[role="dialog"]` as a modal, and as a dialog the panel blocked the graph card's Escape and the page's single-key shortcuts. Focus: every open → Close; a re-render → Close if focus was inside; a quiz answer → its verdict; ✕/Escape → the opener; a close caused by an article swap moves nothing; Reload → the new 🧭 for the same heading text + ordinal, else the page title. One e2e test per row of that table in `e2e/wiki-walkthrough.spec.ts`.
- **Nothing is stored** (O2 = A). The client hides the button on a read-only wiki and under the read slice; `[data-walkthrough-btn]` is in `WIKI_READONLY_EGRESS_SELECTOR` as the backstop. Smoked in `e2e/wiki-walkthrough.spec.ts`.

## Provenance (`provenance.ts`, `provenance-service.ts`, `session-ledger.ts`, `lockfile.ts`)

Which agent sessions wrote a page, which Jira issue it serves, which PRs its work
landed as — four frontmatter keys, one flow list per line:

```yaml
sessions: [claude-code:5a2ee3f0-…, opencode:ses_7f3a9b2c1d]
sessions_backfilled: 2026-10-14
jira: [MELOSYS-8045]
prs: [navikt/melosys-api#1234, RuneLind/muninn#543]
```

**muninn NEVER writes them.** There is exactly ONE line-upsert implementation and
it lives in claude-usage (`src/wiki-stamp.ts`, driven by `scripts/wiki-stamp.ts`);
the Claude Code `PostToolUse` hook and the opencode plugin call it, and muninn's
**Stamp** route is its third caller — it SHELLS OUT to the same CLI
(`WIKI_STAMP_BIN`, see the Stamp section below) rather than growing a second
writer. Two writers of one frontmatter line lose each other's appends — which is
what the lockfile below exists for.

**The shape is checked in TWICE, byte for byte** —
`src/wiki/__fixtures__/wiki-stamp-shape.md` here,
`test/fixtures/wiki-stamp/shape.md` in claude-usage. **Each side pins its OWN
copy** — `provenance.test.ts`'s first describe block reads this file and asserts
the keys it READS, claude-usage's suite asserts the keys it WRITES — and neither
assertion can see the other file, so the two are compared by hand. One
opportunistic test here diffs them when a claude-usage checkout happens to sit at
`../claude-usage`, and SKIPS otherwise by design: CI clones one repo, and a
machine without the sibling must not go red over a file it does not have.

**What the store does with them** (`buildWikiIndex`, beside `project`): `sessions`
and `prs` verbatim and in FILE order (arrival order, never sorted), `jira`
normalized to trimmed UPPERCASE so a page's spelling and a query's cannot
disagree, `sessions_backfilled` as a trimmed string. All four are **absent, not
`[]`**, on a page carrying none — which is every page of every wiki until the
stamper has run on it, and an empty array per page is listing payload asserting
nothing. Jira keys are deliberately NOT shape-filtered: a value that is not a key
shape is a typo worth seeing in the facet, not one worth hiding.

**What reaches which payload** is a deliberate split, and `toListing` is where it
is made: `jira` is a listing FACET (the `project` twin) and rides the hot
`/api/wiki/pages` payload, with `jiraCounts(index.pages)` beside `projects:` —
`{}` on a wiki nothing has stamped, which is how the client knows to render no
facet at all. `sessions`/`prs`/`sessions_backfilled` are stripped by default and
opted in by the SINGLE-PAGE caller alone, through `includeProvenance` (the
`includeDesc` mechanism, whose comment names all three callers of that one
function).

**The reader's block** is `GET /api/wiki/page/provenance` (deferred — see
below); `GET /api/wiki/page` only answers `provenancePending: true`, and only
when `hasProvenance(meta)` — the ONE gate, shared with the store's other
callers — says the page carries any of the three LIST keys, or (on a wiki with a
tracker) at least one issue whose relations COUNT (`relationsCount`; a
link-only or mention-only key opens nothing). `sessions_backfilled` alone
opens nothing: it is a marker about a list that is not there. The reader's
placeholder reads its sibling `provenanceStripCertain` (the same minus `prs:`,
which may resolve to no strip), and the explainer path fetches the block too. The payload is
`{sessions, jira, prs, merges, totalCost, costedSessions, backfilled?, ledger,
mergesLedger}`.

Sessions are enriched SERVER-side in BATCHES of `SESSION_IDS_PER_CALL` (200)
against `GET <CLAUDE_USAGE_URL>/api/sessions-by-id?ids=…`, through the shared
`utils/claude-usage-fetch.ts` (the one fetch helper all three claude-usage
proxies use — the `/models` ledger card, the `/plans` board, this). Its
warn-once registry is keyed PER CALLER (`what`): the three churn at very
different rates, and one capped set cleared wholesale let this caller — once per
page open, with the failing endpoint in its key — evict the `/models` card's
single key and make it re-warn an outage in its tenth hour. One call for
every page anyone has actually stamped, but **not one by contract**: the batch
size is the cap, and a page naming 250 sessions makes two.

**SIX legs, ONE deadline, TWO dependent hops at worst.** Beside the session facts and
the huginn Jira lookup, a page open asks `GET <CLAUDE_USAGE_URL>/api/merges?sessions=…`
for the PRs those sessions merged (`fetchMergesForSessions`, the same batching,
the same id-shape gate, the same `SESSION_IDS_QUERY_MAX_BYTES` budget — the
16 KiB header block is a property of the SERVICE, not of one route). Every leg
shares one `PROVENANCE_BUDGET_MS` (10 s) `AbortSignal`, so a page open costs one
budget rather than the sum of its legs.

**The page open does not wait on that budget at all.** `GET /api/wiki/page`
answers `provenancePending: true` (absent, never `false`, on a page carrying
none of the keys — the client's one gate stays "is the key here") and joins
nothing; the reader renders a placeholder strip with a spinner under the title
and fetches **`GET /api/wiki/page/provenance`** (same `wiki`/`relPath`/`name`
resolution, `{ provenance }` or `{}` for an unstamped page, 404 for no page)
once the article is on screen. Measured before the split: a plan page naming
four sessions and three PRs opened seconds after its markdown was ready,
because the join's slowest leg gated the whole payload. The placeholder is a
`.wiki-prov-strip` like the real one, so the one writer, `placeProvStrip`,
replaces either; a fetch that fails outright becomes one
"provenance not loaded · retry" line — the retry matters because the Stamp
button lives inside the real strip — never a spinner that runs forever, and an
answer landing after the reader navigated away is dropped. Loads can also
OVERLAP for one page — leave and return before the first answer lands — and
there the rule is **the newest load wins**, and **there is ONE writer**:
every load, the Stamp redraw and the retry write through `placeProvStrip`,
which replaces whatever strip is on the page or inserts one when none is. An
older load's answer is dropped whatever it carries, and a Stamp redraw retires
the loads in flight, since its block is a re-resolve after the write. What a
load may write is decided before the writer runs: a block replaces anything, an
empty or failed answer replaces only a placeholder — a real strip stays, so a
Stamp refetch that re-reads a page which resolved to no keys does not remove
the strip the reader just stamped from. Two
writers with DOM rules of their own is how the page showed two strips twice
(#560's fix rounds 1 and 4 caused it, 2 and 5 removed it). The placeholder is rendered only when the
page names a session or a Jira key: a `prs:`-only page may resolve to no strip
at all, so it fetches with no spinner; a strip that comes back is inserted
after the meta row, and an empty or failed answer stays silent. The stamp route still
returns the block inline — it has just written the keys and owes the caller
the strip.

That signal is created in **`pageProvenance`** and passed down. It used to be
created inside `resolveProvenance` and never returned, which leaves a leg added
beside it either unbounded or armed with a second timer — and awaiting that
function before starting the new leg would make the page open sequential. The
conditional creation is unchanged: a page with nothing to ask still arms no
timer. `GET /api/wiki/page/provenance` passes its request signal in, combined
with the deadline (`AbortSignal.any`), so a reader who navigated away cancels
the claude-usage fetches (sessions, merges, handoffs, PR merges, the ghost hop
and the issue ledger all hand the signal to `fetch`). The two huginn reads (the
Jira-key corpus and the tracker issue fields) take a timeout, not a signal:
they are RACED, so the page stops waiting, and the fetch runs on to its own
bound. The Stamp route's inline call passes no request signal. Only the
DEADLINE reads as `links.timedOut`. A deadline and a real upstream failure both
warn (`<leg> degraded: …`, once per distinct error, on all four ledger legs);
only a call that the request's abort rejected logs `<leg> not read: request
aborted` at debug instead (`abortedByCaller` in `session-ledger.ts`; a deadline
aborts with a `TimeoutError`, a reader leaving does not). The same
classification covers the graph/board route: `GET /api/wiki/graph`
(`src/dashboard/routes/wiki-graph.ts`) hands `AbortSignal.any([req.signal,
deadline])` to the same ledger legs through `graphLedgerPort`.

The other four legs are PR 3's, and they all live in `pageProvenance` for the
merges leg's reason:

| Leg | Route | Input | Degrade |
|---|---|---|---|
| 3 | `/api/session-handoff?id=` ×N | each stamped id, in parallel | no handoff lines, no handoff ghosts; footer `handoffs not read` |
| | | | ⚠️ a **404** is upstream's documented "no such session" and counts as an ANSWER with no handoff — `reachable` stays true and nothing warns. It used to read as a failed call, so a page whose ids the ledger does not hold (the `missing` chip state) rendered `handoffs not read` against a healthy service and minted one warn per id. |
| 4 | `/api/merges?prs=` | the page's own `prs:` entries | no PR ghosts; footer `PR links not read: …` |
| 5 | `/api/sessions-by-id` | the ghost ids legs 3+4 found | ghost rows id-only: no cost, no title, neutral glyph, no Stamp |
| 6 | `/api/merges?sessions=` | the same ghost ids | ghost rows without their merge rows |

Legs 1–4 start together; 5 and 6 hang off the **leg-3 and leg-4 promises
only**, never off a `Promise.all` that also holds leg 1. Leg 1 is the huginn Jira
corpus and gives up only at the SHARED deadline, so awaiting all four put it on
the hop's critical path: on a page with a `jira:` key and a slow corpus the ghost
legs started on an already-aborted signal and reported `reachable: false` against
a claude-usage nobody asked. Measured at a 300 ms corpus, the hop fired at
302 ms; at a 25 ms budget both ghost legs came back unreachable. **Leg 3 has no
batch form** — `/api/session-handoff` takes one id — so it is N calls and is
capped at `HANDOFF_READS_MAX` (10): a page past the cap reads NO handoff at all
and the footer says so, rather than showing the first ten and being short for a
reason nothing states. Ten measured 0.14–0.56 s wall for the whole parallel set.
Leg 4's list is capped at `PR_READS_MAX` (10) client-side and filtered to the
coordinate shape first — a malformed coordinate is a 400 for the WHOLE request
upstream, so one typo in `prs:` must not take the leg down. `links`
(`{handoffs, prs, ghostFacts, ghostMerges, handoffsCapped, prsCapped, timedOut}`)
is what the footer reads; `timedOut` is the shared signal's own `aborted`, read
once when legs 1–4 and the ghost hop have settled rather than raced per leg — not
after the issue leg, which carries its deadline on each row's `ledger`, so a
page whose own legs finished (or never ran) is not blamed for it.

**A GHOST is a session the ledger links to the page that `sessions:` does not
name**, and the two sources are not interchangeable. Through a HANDOFF: a stamped
session's `ranBy` names it, which says only that it pasted the prompt — so the row
says `ran this session's handoff — may not have touched this page` and its Stamp
is a two-step confirm. Through a PR: `/api/merges?prs=` names the session that
merged a PR the page itself lists — real evidence, so a one-click Stamp.
Discovery is ONE hop (a ghost's own handoff is not read), ghosts ride their own
`ghosts` array and are **never in the cost sentence's denominator**, and their
`provider` goes through the ONE `claude → claude-code` mapping in
`enrichSessions` so a bare stamped ref, a ghost glyph and a Stamp ref all agree.
A provider the mapping's range does not hold renders the row with no Stamp and
says which provider it was — but only when the ledger actually NAMED one. A chip
the ledger never answered for (`unresolved`/`missing`/`invalid`) already carries
its own reason from `bareChipCopy`, and `noStampReason` returns `null` there
rather than adding "the ledger named no provider for this session" beside it: two
sentences on one row, one saying the lookup never answered and the other
reporting what the answer contained. `bareChipReason` is the predicate both use,
so they cannot disagree about which state the chip is in.

**The three sources of merge rows are deduped with `?sessions=` ahead of
`?prs=`.** `dedupeMerges` is first-wins on
`(sessionId, prNumber, mergedAt, repo)`; the caller's order is the stamped
sessions' rows, then the GHOSTS' rows (also a `?sessions=` read), then the
`?prs=` ones. The two forms can disagree about one merge — `?prs=` prefers the
confirmed `merge-cmd` row where `?sessions=` may answer the `squash-composed` one
— and with the `?prs=` rows in the middle, STAMPING a ghost moved its merge from
third place to first and flipped the rendered gate verdict (`✓ review floor` →
`no gate line` on a fixture where the forms differ). `repo` is in the key because
without it two BARE merges (`prNumber` null, `mergedAt` null) from different
repositories collapse into one.

**The merges leg lives in `pageProvenance`, NOT in `resolveProvenance`.** The two
reverse lookups share that function over up to `PROVENANCE_REFS_MAX` (1000)
refs, and a fan-out there would multiply the claude-usage calls one GET buys on a
route that renders no merge row. A test pins it, and it is the one test in that
file which is vacuous until someone moves the call — which is exactly why it is
there.

`mergesLedger` is `{asked, reachable, partial, truncated, limit?, errors?}` and
is deliberately NOT folded into `ledger`: the two legs hit the same service and fail independently, and the
reader must be able to tell "this page has no merges" from "the merges call did
not answer". A shared `reachable` would make the second unsayable, and would push
the cost sentence — which is about the FACTS leg — into a state the money it
reports never came from. A merge row with no `sessionId` is dropped (it is the
join back onto a chip); `mergeOk` is read as false only when EXPLICITLY false, so
an older ledger that does not send the field cannot turn every merge on the page
into `merge unconfirmed`.

`partial` is the THIRD state, the same one the facts leg has carried since #549:
some batches answered and some did not, so the rows on screen are real and there
are more of them. It matters exactly when there is more than one batch — measured
on 250 ids (batches of 200 + 50, the second throwing), which rendered one merge
under a silent footer. `reachable` alone cannot say it, and a half-answer read as
a whole one is the failure this whole block exists to prevent.

`fetchMerges` is a REQUIRED member of `SessionLedgerDeps` rather than an optional
one: an absent leg would be indistinguishable from a leg that answered nothing,
so a wiring mistake would render as "these sessions merged nothing" on every
page. Every construction site states what its merges leg does, and the compiler
is what enforces it.
The `provider:` prefix is muninn's, so the ids go BARE; a bare ref takes the
LEDGER's provider for its glyph, a prefixed one keeps the page's own spelling.
The browser never reaches port 8787 (tailnet viewers, mixed content under
`tailscale serve`), so the drill-down is the session id as copyable text plus an
optional `CLAUDE_USAGE_PUBLIC_URL` link.

**A bare chip has FOUR possible reasons and they are not interchangeable.** The
chip carries three booleans, at most one of them true (`bareChipReason` owns the
precedence), and every chip carries the SAME key set with an explicit `null`
where a fact is unknown:

| flag | meaning |
|---|---|
| `missing` | the ledger ANSWERED and does not hold this id — reaped, or another host's |
| `unresolved` | nobody asked: the batch carrying it failed, or this host is not pointed at a claude-usage |
| `invalid` | the value cannot BE a session id (over 128 chars, or outside `[A-Za-z0-9._-]`) and was refused before batching |

That third one is a bound, not fussiness: one malformed frontmatter entry sent
whole puts the request over claude-usage's 16 KiB header block, and the 431 that
comes back has no body naming the offender — so it takes every legitimate id in
its batch with it.

**`ledger` has three states, not two.** `asked` is the explicit third, and it
means a request was SENT: a `jira`-only page, a host with no
`CLAUDE_USAGE_URL`, and a page whose every session id was refused before
batching (all of them damaged) were never asked, and reporting
`reachable: false` about a call that did not happen reads as "the ledger is
down". That last case is why `asked` rides the ledger client's own result
(`SessionLedgerResult.asked`) rather than being derived from "a lookup
returned something" at the caller — `fetchSessionsById` returns a result for an
all-invalid page too, and reading THAT as "asked" put "claude-usage
unreachable" on a page whose only problem was one mangled frontmatter line.

`partial` is the fourth fact — some batch answered and some did not, so
`totalCost` is over a SUBSET — because `reachable: true` alone presents a
200-of-250 answer as complete. An UNCONFIGURED host never fetches at all
(`ledger: {asked:false, reachable:false, partial:false, configured:false}`, no
`baseUrl`): the `/models` card's "left unset and unreachable, hide it" rule, one
layer down, so an instance nobody pointed at a claude-usage does not pay a
connection refusal on every stamped page open. That answer is the FROZEN
`LEDGER_NOT_ASKED`, handed out by reference to every such page open, so it must
not be mutable.

**"Configured" has exactly ONE source: `sessionLedger.urlConfigured` on the
`ProvenanceContext`.** It decides both whether the ledger is fetched and what
the payload reports. A second context field beside it was two spellings of one
fact, wired from one expression at the route and free to disagree anywhere
else — including in a test, where the disagreement is invisible.

**Cost is labelled honestly.** `totalCost` is the sum over the sessions the ledger
PRICED and is never a per-page share — a session that wrote four pages cost what
it cost, and dividing it four ways would invent a number — with `costedSessions`
as the denominator that total is over. It is **rounded to cents at the seam**,
not at the renderer: the ledger's per-session costs carry full float precision
and summing them produces the `5.350000000000001` shape on a wire payload more
than one client renders. A session the ledger does not hold is a
`missing: true` chip contributing nothing, and is not a $0 session either;
`ledger.reachable` is what tells "this session is gone" from "I could not ask",
because the chip cannot.

**Two reverse lookups**, `GET /api/wiki/provenance` (`routes/wiki-provenance.ts`,
registered INSIDE the `wiki` route group so `MUNINN_PROFILE=nais` drops it with
the rest of the filesystem-bound surface):

| Query | Answer |
|---|---|
| `?jira=<KEY>` | every page in EVERY registered wiki serving that issue |
| `?session=<provider:id or bare id>` | every page that session wrote |

They are the one `/api/wiki/*` family that iterates the whole REGISTRY rather
than resolving one wiki — an issue is served by a page in the kode-wiki and
discussed in a mimir plan, and "which pages serve MELOSYS-8045" has no useful
per-wiki answer — so each row names its own `wiki`. The key is normalized before
matching (`melosys-8045` is what a shared URL carries) and a non-key shape is a
400; both params at once is a 400 rather than a silent preference; a key nothing
serves is an empty list, not a 404. A degraded ledger never 5xxes either route.

Four rules the route's SHAPE depends on:

- **The Jira key shape is `^[A-Z][A-Z0-9]*-[0-9]+$`** — byte for byte what
  claude-usage's `/api/jira-sessions` validates with. The `*` is load-bearing:
  upstream accepts a one-character project prefix, and requiring two made `X-1` a
  400 on the muninn side of a key the stamper had happily written. `jiraCounts`
  filters the LISTING facet to that shape for the same reason — the store keeps a
  typo (worth seeing on the page's own row), but a facet chip whose only
  behaviour is to 400 when clicked is not worth rendering.
- **`?session=` is validated too**, against claude-usage's own `session_id`
  shape, so a value that cannot be an id is refused before walking every wiki to
  match nothing.
- **Both 400 bodies echo the NORMALIZED key, clipped to 64 chars** — a 400 that
  reflects arbitrary caller bytes is a payload nobody asked this route to carry.
- **Both halves of the answer are CAPPED** — `PROVENANCE_PAGES_MAX` (500) page
  rows and `PROVENANCE_REFS_MAX` (1000) distinct session refs, with a top-level
  `truncated: true` saying the answer is a prefix. The second cap is the one that
  matters: at 200 ids per call it bounds the claude-usage fan-out ONE GET buys.
  That amplification is also why the route is on `SIDE_EFFECTING_GETS`
  (`src/auth/origin.ts`) — not a model call and not a write, but a cross-site GET
  that drives this host's outbound calls.

**`?session=` prices the session ASKED ABOUT**, not every session sharing a page
with it (`costOver`): summing those answers "what did these pages cost" under a
heading that says "what did this session cost". The page rows keep their own full
`sessions` lists. And the queried spelling is UPGRADED — `dedupeSessionRefs`
keeps the query's position at the head but prefers a matched page's prefixed
spelling, so a reader who pasted the bare id still gets the provider glyph on the
one chip the answer is about.

**Neither route carries the per-wiki egress prologue, deliberately.** The whole
request is a list of session ids and Jira keys going to a LOCAL ledger and a
local knowledge API — no page content leaves the machine and no model call is
spent — so a read-only INSTANCE (`MUNINN_WIKI_READONLY=1`, the mini serving
mimir) and a read-only ROOT both answer them in full. Provenance is a READ; only
the lock below touches a write seam. The amplification the route DOES have is
handled by the caps + `SIDE_EFFECTING_GETS` above, which is a cross-site-origin
question rather than an egress one.

**huginn's Jira corpus lookup NEGATIVELY caches a failure** for
`JIRA_KEY_INDEX_FAIL_TTL_MS` (60 s, `src/jira/verify-keys.ts`). The fetch carries
a 15 s timeout and nothing remembered that it had just expired, so a down huginn
cost every caller 15 s — and on this path that is once per stamped page open.
Short deliberately: the answer it suppresses is a degrade rather than a result.

### Tracker inference (`src/wiki/trackers/`, `.wiki-reader.json` `trackers`)

Pages name their issues in titles, file names, tags and links far more often
than in a stamped `jira:` line, so a wiki whose `.wiki-reader.json` declares a
`trackers` block gets `issues` inferred per page at index time
(`buildWikiIndex`, where the body is already in hand). Code outside the one
adapter file says tracker / issue / issue ref (`{tracker, key, relations}`);
`jira.ts` is the only adapter, registered in `index.ts`.

- **The block** is parsed with the rule every other block here follows: a bad
  field warns and drops alone, and in a list a bad ELEMENT drops alone — a
  `projects` entry must be a 2–16-character key prefix (the shape the mention
  scanner can find), a `hosts` entry a bare hostname with an optional port. An
  entry is dropped WHOLE only for an unknown `id`, a duplicate, or no usable
  `projects` — `projects` bounds every inferred key, so without it the entry
  could only guess. No usable entry ⇒ no tracker. Each warning names its
  config key (`trackers[0].hosts[1]`) as its own log property, the `activity`
  block's convention.
- **Relations**, strongest first: `stamped` (the adapter's `frontmatterKey`
  line: an entry that is itself exactly key-shaped is kept whatever its case,
  any other entry is prose and goes through `extractJiraKeys` — uppercase only,
  denylisted; NOT project-bounded — but a key the adapter's `parseKey` refuses,
  `X-1` or `DEMO-0145`, stays on the page's `jira` list and its strip and is
  never an issue ref, since the graph and the Stamp route could not take it
  back), `declared` (the configured
  `frontmatterKeys`, project-bounded), `created` ("created here": a `link` after
  a `createdMarkers` word in the same clause), `title` (the authored `title:`
  line only, never the stem fallback; UPPERCASE keys only, so a bot name like
  `demo-2` is not a key; shorthands `A-145/174` and `A-158 + 169`; an `.html`
  page's `<title>`), `stem` (case-insensitive; the two-key form
  `demo-7588-7969-notes` yields both), `tag`, `link` (`browse/KEY` on a
  configured host), `mention` (a bare uppercase key in the body). Every
  relation is kept per key.
- **What is not a key**, in every inferred rule: ASCII word edges on both sides
  (`xdemo-1`, `demo-12x`, `FOO_X-7`), a number with a leading zero
  (`DEMO-0145`), a run followed by `-` and a digit (`demo-2026-09-25`,
  `DEMO-1-2` — `extractJiraKeys` shares that rule, so the Jira composer's key
  check changed with it), and any key that is not ASCII key-shaped and in a
  configured project after normalization (a Kelvin sign `K` never becomes a
  `KODE` key: the key-scanning regexes carry no `u` — the created-marker
  regex does, which folds only the marker word — and the membership check is
  a second layer in the scan path; `stampedKeys` requires an exact entry to be ASCII key-shaped BEFORE
  it upper-cases it, since `toUpperCase` maps `ſ` to S and `ı` to I). A chained
  number — a title shorthand or the stem's second key — must have the base
  number's digit count, no leading zero and end cleanly, and must sit within
  1000 of the base, in the title and the stem alike (`DEMO-145/2026 rapport`,
  `DEMO-8045/2026`, `DEMO-8045 + 2025-kjøringen` and the stem
  `demo-8045-2026-notes` each yield the base key alone, while
  `DEMO-7588/7969 Nullable sats` yields both). Accepted residual:
  a same-width count within 1000 still chains (`DEMO-145 + 300 saker` mints
  `DEMO-300`). At most five expansions per base key. The `link` rule carries
  the same right edge (`browse/DEMO-12-3` and `browse/DEMO-77abc` are no link).
- **Masks.** Every body rule reads the body with fenced code, inline code and
  HTML comments blanked, same length; inline code is paired by the reader's
  own rule (`lineCodeSpanRanges`, `src/format/code-spans.ts`), so a key the
  reader renders as code is never a mention, and one it renders as prose is
  read. `mention` additionally blanks URLs,
  markdown link destinations and wikilink targets.
- **A clause** ends at a newline, `·`, `;`, a period followed by whitespace or
  the line's end, and — on a table row only — a `|` outside `[...]`/`[[...]]`,
  where only a `[` with a matching `]` later on the line opens a bracket.
  Never a character count. Boundaries are computed once per line that holds a
  link, and not at all on a wiki with no `createdMarkers`.
- **Bookkeeping pages** (`isMetaStem`) are never inferred from, and an `.html`
  page reads only its bounded `<head>` prefix (title, keywords).
- ⚠️ **`link` and `mention` are the DEMOTED tier** (`DEMOTED_RELATIONS`,
  `relationsCount` in `types.ts`). A key whose only relations are those two
  stays in the page's full `issues` — the single-page meta, for PR 3's "also
  linked" line — but is not a pill, not a facet key and not in a key's page
  count. `link` joined `mention` after measurement: on melosys-kode-wiki it was
  right on ~42 % of its 118 refs and ~23 % of the 88 where it stood alone
  (epics, "Relatert" lines, history tables). `created` still refines a link and
  counts; a key that is `link` plus anything stronger counts through that.
  `tag` sits above `link` in `RELATION_STRENGTH` for that reason, so
  `relations[0]` is always a counting relation on a counting key.
- **Payloads.** `WikiPageMeta.issues` is absent, never `[]`. The hot listing
  ships a COMPACT copy (`compactIssues`: only counting refs, `mention` relation
  dropped); the single-page `meta` carries the whole list. `/api/wiki/pages`
  also carries `trackers: [{id, label}]` on a wiki with a tracker (absent
  otherwise). Measured 2026-09-25 on melosys-kode-wiki (417 pages, 92 with a
  counting key, 45 facet keys): `/api/wiki/pages` 181,740 → 191,768 bytes.
- **The facet.** `facetJiraKeys` (`wiki-filter.ts`) is the ONE definition the
  four consumers share — `jiraCounts`, `filterPages`, `jiraChipCounts` and the
  listing field: a page carrying `issues` answers its counting Jira refs, a
  page without answers its stamped `jira` list. ⚠️ So a wiki with NO tracker
  is byte-identical to before — pinned by `trackers/store-issues.test.ts` and
  by the spec's second wiki. The reader's `?jira=` FILTER reads that facet
  (inferred keys included); the reverse lookup `GET /api/wiki/provenance?jira=`
  stays stamped-only, while the provenance strip draws the payload's `issues`
  (see Connections and Link). On a tracker wiki the chip row is
  labelled with the adapter's name and shows the top `JIRA_CHIPS_MAX` (8) plus
  the active key and a `+N` expander (`jiraChipRow`); on a wiki with none it is
  uncapped and unlabelled, as before.
- ⚠️ **An active Jira filter opens every fold** (`buildRail`'s `expandAll`):
  series, families, months, attachment groups and Bookkeeping render open with
  a disabled control saying why, so a chip's count is the rows on screen and
  `#wikiCount`. A tag filter makes no such promise and still counts pages a
  closed fold hides.
- **Rail issue mark** (`wiki-issue-pills.ts`; the file and class names
  predate it): ONE ticket glyph per row, plus a count when the page carries
  more than one key. The keys are not painted — every key and its relations
  are in the `title` (one per line) and the accessible name. Filled when the
  strongest ref is `stamped`, outline otherwise (a dashed box around an outline
  glyph blurred into a smudge at 1x). It sits in a column of its own inside
  `.wiki-list-title`, which becomes a wrapping flex pair (`has-issues`) — never
  inside the clamp, where a wrapped run was clipped. Still one row element (the
  no-row-element rule). The column sits BESIDE the text while the text keeps
  `RAIL_TITLE_MIN` and wraps UNDER it otherwise; `RAIL_ISSUE_PILLS_COL` (28px)
  is the mark's width budget, pinned by the e2e, not a CSS cap. Trade against
  the key pills it replaced (#633), measured on the e2e fixture at 300px: a
  one-key pill took 55.8px beside the title (two keys, 92px, wrapped under it);
  the mark is 11px (18.7px with a count) and costs the title 15px with its gap.
  But where a pill used to wrap under the title (260px) the mark now sits
  beside it, so a title right at the two-line edge can ellipsize there. A
  plan row with a status pill and ⚑ at 300px still wraps the mark under its
  title. On a hovered or active row the ink is `--text-secondary`.

Acceptance: `trackers/jira.test.ts` (each rule, the anchor line's 2/70/138
shape, Jira markup, the project bound, the not-a-key shapes and masks),
`trackers/index.test.ts` (the block's validation), `trackers/store-issues.test.ts`
(the index build through the route's own `toListing`, the demotion, the
count-equals-rows property, the no-tracker pin) and
`e2e/wiki-tracker-links.spec.ts` (mark geometry at three rail widths in both
themes, a fold-chip row's line structure and chip form against the same row
without a mark at 260–560px, the mark beside the title and no wider for a
long key, filled vs outline, contrast at
rest / hovered / active, a listing that drops the tracker, and chip = rows =
`#wikiCount` through a closed series and an `.html` twin).

### Live chips (`live-facts.ts`, `.wiki-facts.json`)

Living facts PR 3b; the chip text is `core/live-facts-chip.ts`. A chip shows only on a wiki with a readable `.wiki-facts.json` (written by the plan-status-sweep's `--write-facts`), and only after a mention that has an entry in it. The facts file is re-read only when its stat signature changes (inode, ctime, mtime, size, in nanoseconds: Bun's `ctimeMs` is whole milliseconds), and page opens that miss together share one read: a malformed file or a `version` other than 1 gives no chips and one warning per change of the file. Never a failed page open: when the chip render throws, the route renders the page without chips and drops any `facts` already collected, and warns on every such open (nothing dedupes it, so a page whose chip pass always throws warns each time it is opened). The warning names chips only when the plain re-render succeeds; when that throws too, the cause is not the chips and its error surfaces as the route's 500. `GET /api/wiki/page` is the only caller of the pass (`renderWikiHtml`'s `liveFacts`); `/api/wiki/ref`, the walkthrough, the gardener preview and the component lint render without it.

- What is marked is the sweep's `prRefs`/`pageKeys`, pinned by `__fixtures__/live-facts-*.json` (copies of claude-skills `plan-status-sweep/scripts/fixtures/`; case 1 of the reference-forms copy adds `frontmatterKeys`). Change a form on both sides together.
- The chip is a wikilink sentinel with an empty literal and an empty link text, inserted into `readerBody`'s string before the wikilink pass. In code or an attribute value it restores to nothing, and every plain-text reader of a sentinel reads nothing (`shownLinkText` pads only a non-empty link text). Source-side masking (code by the reader's own fence rule, `readerFencedLines`: backticks only, an unclosed fence stays prose; tags in HTML's attribute grammar, so an apostrophe in prose opens none; a link's title; headings, wikilinks, `stateLineRoles(body, { frontmatter: false }).home`: the body is already stripped, so a leading `---` is a rule) keeps the id out of the payload as well.
- A markdown link (inline, reference `[x][r]`, angle `<https://…>`) or a bare URL is one mention: the chip goes after `)`, `]`, `>` or the URL, never inside it. A reference definition prints literally, so its URL takes a chip like any bare URL.
- The chip changes nothing the renderer reads (class-check sweep B, pinned by `live-facts-chip-grid.test.ts` over site × before × after × context × marks). A site whose last character is an ASCII letter or digit and whose second-to-last is one too or `-`, `#` or `/` (every key and PR mention) parks its sentinel between them and `moveShiftedChips` (`render.ts`) moves it past the last one after the inline pass, so a `*`/`_` after the key still reads a word character (`MELOSYS-4763*foo*` stays literal). A link, reference link or autolink keeps its chip after `)`, `]` or `>`; the before → after rule reads a sentinel with no text and no source as nothing (`beforeAfterChipsHtml`'s `silent`), so `[a][r]<chip>1 → 2` still chips. A bare URL stops at `|` (a table cell's edge); one ending in a word character that cannot take a shifted chip puts it past a trimmed `*`/`_`. Known gap (sweep B's verify, deferred): a bare URL ending in a digit after a character outside that set (`…/pull/104?q=1`) keeps its chip at its end, so a `1 → 2` chain right after it loses its before → after chip; no tracked page of either wiki has one.
- `_…_` the reader renders as italics is no word boundary to the patterns (`_api #3538_` reads as the alias form, `_DEMO-12_` as a key), as `*…*` is not; the sweep's `prRefs` reads `_api` as one word and its bare `#n` needs `\b` before the closing `_`, so it finds nothing in `_api #3538_`: the reader marks a PR the sweep never extracted. The page key set stays the sweep's, read on the unmasked body, so `_DEMO-12_` gets its key chip but admits no bare `#n` whose title carries DEMO-12.
- One chip per PR at a site, whatever case the page spells it in (the first spelling is the chip's id), and one payload entry per PR under the facts file's id; the client looks a chip up ignoring case (`prOf`). A `repo #n` or alias form the grammar cannot qualify (no `owner`) still claims its span, as the sweep's does, so the bare `#n` inside it never resolves under the home repo.
- ⚠️ A component that repeats a rendered item (the question grid's row, the `<NextMoves>` summary) repeats its chip too: the 8332 page renders 20 chip spans for 19 marked sites.
- The client fills the chips inside `enhanceRefLinks` (its `facts`), not in the shell, for `wiki-browser.ts`'s line ratchet; the order against the linker does not matter, as both skip the chip (`REF_SKIP`); a key chip's Jira status arrives with the deferred provenance `issues` rows, so a page with no provenance gets key chips without Jira status.

### Connections and Link (`trackers/rows.ts`, `trackers/jira-lookup.ts`, `views/components/wiki-issue-rows.ts`)

On a wiki with a tracker, the Connections panel opens with the page's issues,
above the mini-graph (which draws up to four counting Jira keys as diamonds,
and counts the rest in its footer as `+N issues not drawn`).

- **One row shape, two paths** (`IssueRow`, `trackers/types.ts`). `GET
  /api/wiki/page` carries the index-local half inline as `issueRows` (key, url,
  this page's relations, `pageCount`, `planPages`) plus `issueStampable`, so
  the section renders with the page. The deferred `GET
  /api/wiki/page/provenance` carries the WHOLE row in `issues[]` — title, raw
  `status`, `category`, epic, `updated`, `known`, `ledger` — and the reader
  adopts it under the strip's own sequence guard (`adoptIssueRows`). Both are
  absent, never `[]`, on a page with none, and on every page of a wiki with no
  tracker — mimir's payloads are unchanged.
- **The key map.** `buildWikiIndex` builds `index.issueKeys` (`tracker:key` →
  every page related to it, with its relations and whether it is a plan).
  `pageProvenance(meta, ctx, wikiDir, index)` reads it and the index's resolved
  tracker config; both callers (the page route and the Stamp route) pass it.
- **Plan coverage.** A page is a plan when its RESOLVED type is `plan` (a
  `type: plan` the wiki's ontology accepts, or its `typeMap`), it sits in a
  top-level `plans/`, or its title matches `planTitle` and not
  `planTitleExclude`. A key is covered when a plan relates to it through
  `COVERAGE_RELATIONS` (`stamped`, `declared`, `created`, `title`, `stem`),
  over every relation that page has to the key. `tag` and `link` never cover.
- **Status.** `loadIssueFields` reads huginn's `jira-issues` listing with
  `include_issue_fields=true` ONLY (its own 10-minute cache and 60 s negative
  cache; past the TTL a failed refetch keeps serving the last good listing for
  up to `ISSUE_FIELDS_MAX_STALE_MS` (1 h) after it was read, and past that
  answers null like a host with none; the first failure warns, repeats log
  info, a success re-arms the warn). The key is `jiraKeyFromDocId`'s (`src/jira/retrieval.ts`), so the
  strip, Connections and the Jira composer agree on which keys huginn holds
  (measured 2026-09-25: all 2,386 live ids yield the same key both ways). A
  listing whose ids all fail to parse is a FAILED read here and in
  `loadJiraKeyIndex`, never "huginn holds none of these keys": it is the empty
  listing in another form (a renamed doc-id spelling). A
  stamp with an out-of-range component (`2026-13-01`, `+9999`) is unparseable,
  never rolled over. Twin documents: the newest
  PARSED `updated` wins (offsets `+0100`/`+02:00`, a stray `\:` unescaped), an
  unparseable one loses and is not served, a tie goes to the smaller id — a
  string max picks the wrong twin across an offset change. The status goes
  through the wiki's merged `statusMap`; unmapped is `unknown`, logged once per
  wiki and value. A lookup that degrades leaves the rows with no `category`, so no
  status pill and no Draft plan.
- **Cost.** `/api/jira?key=` on the claude-usage host, through the optional
  `SessionLedgerDeps.fetchIssueLedger` and the adapter's `ledgerPath`: at most
  `ISSUE_LEDGER_MAX` (8) counting keys a page, `ISSUE_LEDGER_CONCURRENCY` (4)
  at a time, strongest first, on the page's one `PROVENANCE_BUDGET_MS`
  deadline (raced as well as signalled). claude-usage records mentions only for
  its `JIRA_KEY_PREFIXES`, so a key outside the tracker's `ledgerProjects`
  (default: the adapter's mirror of that list; a wiki may name its own, and an
  empty or unusable one warns and keeps the default — never "nothing is
  tracked") renders "not tracked" and is never asked. The lookup and the ledger
  start together, so a slow huginn cannot spend the deadline claude-usage was
  never asked in. The key's project and the answer's shape are the adapter's
  (`projectOf`, `parseLedger`). `parseLedger` checks a row by the board's
  many-key rules (`ledgerCost`: a cost rounded to cents, finite and not
  negative; costed sessions a count no larger than the sessions), so one key
  never prices "$0.00" here and "—" on the board; a row that fails reads
  `unreachable`, a priced key that sessions mention but none costed says "no
  costed session", and one with no session says only "0 sessions mention
  it", never "$0.00". Every other unpriced row says why (`cap`,
  `deadline`, `unreachable`, `not-configured`, `demoted`).
- **Layout.** Counting keys are rows (dashed unless stamped; the strongest
  relation shown, all of them on hover). Link-only keys go on an "also linked"
  line, each with a Link that promotes it; mention-only keys on a "mentioned"
  line with no Link. **Draft plan** shows on an uncovered counting key in
  `todo`/`active` and opens the Discuss dialog in article mode with a leading
  "Draft a plan for KEY" chip and an empty question box.
- **The strip.** When the payload carries `issues`, the strip's chip row draws
  every counting Jira key from them (`stripChipViews`, strongest first,
  inferred ones dashed, ✓ from the lookup's `known`), then every stamped value
  that is not key-shaped as the same inert chip a wiki without a tracker draws.
  `jira` stays in the payload for that, the shape fixture and the reverse
  lookup, which stay stamped-only.
- **Link** is the Stamp route's second body form — see the Stamp section.
  Offered only when `stampable` and the page is markdown (the inline
  `issueStampable` is false on any other page); **Link all** writes the
  `declared`/`created`/`title`/`stem` keys (`LINK_ALL_RELATIONS`, the coverage
  relations minus `stamped`, so it never changes a verdict), one POST at a
  time. While any Link on a page is in flight every Link control there is
  disabled; the lock is keyed by wiki and relPath and survives a navigation
  away and back. After a Link the rows, the strip, the mini-graph and the rail
  row's pills and the Jira facet's chip row redraw from the route's
  re-resolved block. A redraw that replaces the focused control moves focus to
  the same kind of control for the same key (its anchor, its plan link, its
  Draft plan, its Link), else to the section itself; focus is moved ONTO a Link
  or Link all only from that same control, or from the section while it holds
  focus for the Link the reader just activated — never from a read control, so
  Enter on a key anchor cannot become a write.

Acceptance: `trackers/jira-lookup.test.ts`, `provenance-issues.test.ts` (the
gate, coverage, the deferred rows, the ledger cap and deadline, the page route,
the no-tracker pin), `views/components/wiki-issue-rows.test.ts`,
`wiki-stamp.test.ts` (the tracker form) and `e2e/wiki-tracker-connections.spec.ts`.

### Graph mode (`graph.ts`, `GET /api/wiki/graph`, `views/components/wiki-graph-view.ts`)

On a wiki with a tracker, the article pane has a **◇ Graph** toggle: four
lanes — issues, pages, sessions, PRs — with the article hidden under them
(hidden, not replaced; turning it off puts the article's scroll position back
where it was). A wiki with
no `trackers` block has no toggle, `g` does nothing there, and the route answers
404 `this wiki names no tracker`.

- **The route.** `GET /api/wiki/graph?wiki=&scope=page|issue|series|wiki&root=&depth=&level=`
  answers `{scope, root, depth, level, lanes, nodes, edges, truncated?,
  truncatedBy?, ledger}` (`graph-types.ts`, dependency-free, shared
  with the client). `root` is a relPath (`page`), `tracker:KEY` (`issue`), a
  series key (`series`, matched by the rail's `seriesCensusKey` — trim and
  lower-case — and echoed in that folded form), and ignored at `wiki` scope, whose roots are every
  key with a counting page. 400 names the bad parameter — including an issue
  root that is not `tracker:KEY` shaped (`parseIssueRoot`: a lowercase tracker
  id, one colon, a key with no colon or whitespace) or that the tracker cannot
  read as a key; 404 for an unknown wiki, page, series, a key no page counts,
  or a bookkeeping page as root. A 404 echoes the root through `echoQuery`
  (`PROVENANCE_ECHO_MAX`, `provenance.ts`). A missing `wiki=` answers 503 when
  the default wiki directory is absent. Registered inside the `wiki-read`
  route group — the read slice `MUNINN_PROFILE=nais` keeps, a user-zone path
  there only, over read-only roots only — and on `SIDE_EFFECTING_GETS` beside
  the two provenance paths. A kode-wiki mirror carries a `trackers` block, so
  on the pod it answers 200 and its huginn and claude-usage legs run, bounded
  like every other provenance leg.
- **Level** picks the lanes: 1 is issues and pages, 2 adds sessions, 3 adds
  PRs. **Depth** is hops from the root, walking only those lanes, over four
  edge kinds: issue–page (the key map, counting relations only), page–session
  (the page's stamped `sessions:` — the ONLY source of sessions), page–PR (the
  page's `prRefs`, so a PR is one hop from its page with no session stamped)
  and session–PR (`/api/merges?sessions=`). Defaults: `page` and `issue` depth
  2, level 3; `series` depth 2, level 1; `wiki` level 1 and a depth equal to
  its level (issues are its roots, so that reaches every lane it draws).
  `depth` is 0–4 (`GRAPH_DEPTH_MAX`).
- ⚠️ **`link` and `mention` are never edges.** A page whose only relations to a
  key are those two is not in that key's graph, and a mention-only key on the
  root page is not drawn. Level 1 makes no ledger call.
- ⚠️ **Never drawn:** bookkeeping pages (`isMetaStem` — `index`, `log`,
  `CLAUDE`, the set the index already keeps out of issue inference; `log.md`
  names every PR and fanned a depth-4 graph out to 90 pages), and session refs
  that fail `isSessionIdShape` (`see notes`, `x y`, a 5000-character value).
  Junk refs are neither nodes nor counted toward the session cap.
- **The ledger.** Session facts come from ONE batched `fetchSessionsById`
  after the walk; merges are asked per hop, for the sessions the walk EXPANDS
  — a session at the last hop is never asked, so an edge from it to a PR
  already drawn is not found. `/api/merges?prs=` is not asked: it would name
  sessions no page stamped. Every read shares one `PROVENANCE_BUDGET_MS`
  deadline, armed only at level 2 and up on a host with a claude-usage.
  Without one, sessions are drawn from the pages, `unresolved`, and PRs come
  from `prRefs` alone. The deadline is combined with the request's own signal
  (`AbortSignal.any`), so a client that goes away aborts the fan-out; only the
  deadline reads as `ledger.timedOut`. The merges leg follows the facts leg's
  rule: a call that sent nothing (every id refused) is not "the ledger did not
  answer". Its `partial` and `truncated` ride out as `ledger.mergesPartial` and
  `ledger.mergesTruncated`, and the reader says session–PR edges may be missing.
- **One PR, one node.** A merge row's PR is `owner/repo#n` off its GitHub URL;
  else the PR a page names (`prRefs`, anywhere in the wiki) with the same repo
  basename and number, case-insensitive (`knownPrRefs`, `mergePrRef`); else
  `<repo dir>#n`. The ledger answers `url: null` for a repo its own map does
  not name, and `repo` is a checkout path, so without the middle step the
  page's `owner/repo#n` and the row's `<dir>#n` were two nodes. ⚠️ Residual: a
  basename claimed by two owners (a fork, two repos sharing a name) resolves
  onto neither — the row keeps `<dir>#n`, a separate node. A row with no PR
  number names no PR. A PR whose every merge row has `mergeOk: false` carries
  `mergeUnconfirmed: true`: dashed, "merge unconfirmed" on the card, no
  "merged <date>" — qualified, never dropped, as provenance keeps it.
- **Caps.** `GRAPH_SESSIONS_MAX` (400) session nodes, `GRAPH_NODES_MAX` (1500)
  nodes and `GRAPH_EDGES_MAX` (6000) edges; past any of them the walk stops
  adding that kind — past the edge cap it also stops adding nodes, since a new
  node needs a new edge and would be drawn unconnected — the answer carries `truncated: true` and `truncatedBy`
  (`sessions`, `nodes`, `edges`), and the reader shows a banner. The edge cap
  exists because nodes alone do not bound the payload: 1,400 pages sharing one
  tag set drew 140,000 edges (14.5 MB).
- **What the nodes carry**: a page node its `prRefs`, `pageTimeMs` (the
  reader's recency key, `wiki-filter.ts`) and `plan` at every level; an issue
  node its key, label, `urlFor` link, counting `pageCount` and `planPages`.
  Nothing from huginn unless the board asks (`fields=issue`, see Issue board).
- **URL state.** `?display=graph` turns graph mode on and `issue=tracker:KEY`
  roots it at an issue (`readDisplayParams`, `urlWithDisplay`,
  `searchWithDisplay` in `wiki-filter.ts`). Not `view=`, which is the overview's
  start tab, and not stored per wiki: the address bar is the only place it
  lives. `articleUrl` carries both, after `jira=`, so every pushed article URL
  keeps the mode; `issue=` is independent of `jira=`, the facet filter, and is
  read only beside `display=graph`. Each toggle, `g` and Focus here PUSHES an
  entry, so Back restores the previous mode or root; popstate and boot re-read
  the URL. Back or Forward between two display states of the page on screen
  switches the display without refetching the page. A rail or wikilink click
  keeps graph mode and re-roots on the page it opens (`issue` cleared).
  Returning to the overview, and an Ask or Explain answer, leave graph mode (a
  citation then opens its page for reading). With `issue=` and no page, the
  pane shows the issue's own head and its graph; toggling off there pushes the
  overview's URL (`sameStartUrl` never reads a `display=` URL as the overview),
  so a reload stays on the overview.
- **`g`** toggles (`graphKeyToggles`), only while the toggle is on screen. A
  `G` with Caps Lock on counts; Shift+G does not. It shares its refusals with
  the pane keys (`readerKeyRefused`, `wiki-panes.ts`): a modifier (⌘G/Ctrl+G is
  find-next), key repeat, a modal, and focus in an input, textarea, select or
  contenteditable element — the Ask box, the follow-up input, the series
  editor. For `g` the modal test is global (`modalOpen`): an open
  `aria-modal`, `dialog[open]`, `role="dialog"` or `role="menu"` anywhere on
  the page refuses it, not only one around the focused element. `g` is inert
  while focus is inside an explainer or embed iframe. `]` and `f` stay the
  pane toggles', `t` the theme's.
- **Reading it.** Nodes stack per lane, root outlined; edges are curves from a
  node's right edge to the next lane's left (page–PR dashed, since it crosses
  the session lane), redrawn on resize with the lit set kept. Hover (or focus)
  lights the node, its neighbours and one path back to the root (`graphLit`
  over `graphAdjacency`, built once per drawn graph). A click opens the side
  card and moves focus into it; its node stays lit, and Escape or ✕ closes it
  and returns focus to the node (in focus mode, that Escape closes only the
  card). While another Escape owner is open (a modal, the series ★ menu, the
  Explain pill, the header's menu) the card yields: that owner takes the
  Escape and the card stays open, and the pane keys act as they do with no
  card, so the pill or the header's menu in focus mode also leaves focus mode.
  Escape typed in the search box closes the card. The card offers **Focus here** on an issue or
  a page that is not the root (an issue re-roots at the issue; a page opens
  that page, still in graph mode) — never on the root, a session or a PR —
  **Open** on a page (it leaves graph mode) and the tracker, PR or session
  link. At 720 px and below the card sits over the bottom of the viewport,
  since the article column can be a sliver there. The Lanes and Depth selects
  re-fetch; they survive a re-root but are not URL state, so a reload or a
  shared link opens at the defaults. Nothing is cached: every toggle-on
  fetches, so a Link, a reindex or a ledger that answered late shows on the
  next toggle; a new fetch, or leaving graph mode, aborts the one in flight.
  The Explain / Fact-check pill ignores a selection with either end in the
  graph section (its card included); the article head still offers it.

Acceptance: `graph.test.ts` (the walk, the counting rule, the caps,
the scopes and their defaults, PR identity, bookkeeping pages, junk refs, the
merges leg's state), `routes/wiki-graph.test.ts` (the 400/404 ladder, the
no-tracker answer, the ledger fan-out per level, the bounded echo, the client
disconnect),
`views/components/wiki-graph-view.test.ts` (the `g` rule, the URL helpers, the
markup, the card, `graphLit`) and `e2e/wiki-tracker-graph.spec.ts` (the four
lanes' counts on the created-keys page, no ledger call at `wiki` scope, no
toggle without a tracker, `g` and its refusals, the `issue=` deep link,
Back/Forward, a rail click re-rooting, the card, hover and the truncated
banner, plus fix round 1's toggle-off URL, scroll, no-refetch Back, Ask
teardown, the pill, the global modal refusal, card focus, the fetch abort,
the highlight across a redraw and the phone-width card; fix round 2's Back
after a failed Forward, Escape in focus mode, the title pill and the aborts
on every pane teardown).

### Issue board (`/wiki/issues`, `graph-board.ts`, `views/components/wiki-board-view.ts`)

On a wiki with a tracker, the reader's head carries a **▤** link to
`/wiki/issues?wiki=`: one row per key a page counts, with its status, plan
coverage, page count, sessions, mention cost, PRs, last activity and flags,
then a table of the pages that count no key. A row opens the graph rooted at
its key (`/wiki?wiki=&display=graph&issue=jira:KEY`, PR 4's deep link).

- **One read.** The page is a shell; its client makes ONE
  `GET /api/wiki/graph?scope=wiki&level=1&depth=0&keyless=1&fields=issue&ledger=keys`.
  The browser never calls huginn or claude-usage. `/wiki/issues` itself reads
  only the index (the tracker config), so it is not on `SIDE_EFFECTING_GETS`;
  the graph path it calls is.
- **The three opt-ins**, `scope=wiki` only (any other scope is a 400 naming the
  parameter, as is any value but the one shown — untrimmed, so `keyless=%201`
  is refused, and so is `keyless=%20` — and a repeat: the route reads every
  value, so `keyless=1&keyless=2` is a 400, not its first, and so is
  `keyless=&keyless=`, two empty values, "given once"). One empty value is
  absent. Without them the answer is byte-for-byte PR 4's.
  `applyBoardJoins` (`graph-board.ts`) runs the two network joins onto the
  built payload; the route only calls it.
  - `fields=issue` — index-local aggregates on every issue node, over the key's
    counting, non-bookkeeping pages in the WHOLE wiki (`issueAggregates`):
    `stampedCount`, `lastActivityMs` (newest `pageTimeMs`) and `prRefs`
    (deduped case-insensitively). Never from the drawn edges, which the caps
    can cut — so the board asks `depth=0`, draws only the roots, and no edge
    cap moves its numbers. ⚠️ The node cap does cut its ROWS: past
    `GRAPH_NODES_MAX` (1,500) keys the route keeps the first 1,500 in tracker
    and key order, so later keys drop and the board says "first 1500 keys"
    (latent: the largest tracker wiki has 45). Plus the tracker's lookup
    (`loadIssueFields`, through `lookupTrackerIssues`, applied by
    `applyIssueFact` — Connections' own step): `title`, `status`, `category`
    (the wiki's merged `statusMap`), `updated`, `known`, and
    `issueLookup: {available}`.
  - `ledger=keys` — `keyLedger` on every issue node through the adapter's
    `ledgerKeysPath` (`/api/jira/keys?keys=`, claude-usage #217), ONE call per
    `ledgerKeysMax` (200) keys, over the existing `fetchIssueLedger` leg, and
    `keysLedger: {configured, calls, answered, reachable, timedOut}` —
    `answered` counts the calls that came back in the route's shape, whatever
    their rows said. A key outside the
    tracker's `ledgerProjects` is `not-tracked` and never asked (Connections'
    rule); a row answering `tracked: false` is `not-tracked` too. A failed
    call — a claude-usage without the route answers 404 — or a malformed answer
    leaves its keys `unpriced` (`unreachable`, or `deadline`), never zero. An
    answer that holds no usable row for a key — omitted, malformed, a cost
    still negative after rounding to cents or not finite (rounded first:
    `1e308` is finite, ×100 is not; `-0.004` rounds to `-0` and is accepted,
    serializing as `0`), more
    costed than counted sessions — leaves only that key `unpriced: no-row`,
    and the board says how many. One failed batch of several reads "N keys
    could not be priced", not "Session ledger unavailable": the board says
    "unavailable" when `answered` is 0, or when no key is `unreachable` yet the leg is not reachable (a failed batch whose keys read `deadline` because the client went away). Row states cannot decide it —
    `not-tracked` comes from the config as well as from an answered
    `tracked: false` row.
  - `keyless=1` — `keylessPages`: every non-bookkeeping page with no counting
    key of a configured tracker (a `link`- or `mention`-only page is keyless),
    newest first, as page nodes on no edge. A field of their own, not graph
    nodes, so a graph client never draws an unconnected page. Cut at
    `GRAPH_NODES_MAX` with `keylessTruncated: true` — its own flag, because
    `truncated`/`truncatedBy` mean the drawn graph was cut. The KPI then reads
    `1500+`.
  - One `PROVENANCE_BUDGET_MS` deadline covers both network joins, armed when
    `fields=issue` is asked or `ledger=keys` is asked on a host with a
    claude-usage; the lookup and the ledger start together. The board is ONE
    call, so a hung claude-usage holds the whole board — rows included — for
    the full budget (10 s) before it renders the keys it could not price.
- **Flags** (`issueFlags`): `no plan` (no covering plan — `planPages` empty),
  `unknown key` (the lookup answered and does not hold the key — never when
  huginn is down, and the board then says the listing was unavailable),
  `0 stamped` (`stampedCount === 0`: no page carries the key on its `jira:`
  line, so every relation is inferred; `issue:`/`tickets:` frontmatter is
  `declared`, not stamped).
- ⚠️ **Never a cost total.** One session counts under every key it mentions,
  so the KPIs are counts only. A key the ledger did not price shows `—`, an
  untracked one "not tracked" — never `$0`. A priced key with no costed
  session shows `—` for cost and its session count.
- **Order**: newest last activity first, then project, then the key's number
  (`DEMO-9` before `DEMO-10`). Done keys are not sunk, unlike the prototype.
- **Dates** (`boardDay`): a bare frontmatter day (`Date.parse` makes it UTC
  midnight) shows as that day in every timezone — the rail's `calendarDay`
  rule — and any other stamp as the viewer's local day.
- **Filters** (the prototype's board tab): All, Open (every category but
  `done`; a key with no category is open), Open without a plan, Active in 14
  days (`BOARD_ACTIVE_DAYS`, calendar days over the row's shown day, so a page
  dated 14 days back is in at any time of day), Flagged, and a text box over
  key and title. URL state: `show=` and `q=`, replaced rather than pushed, so a
  reload or a shared link keeps the filter and Back leaves the board. A click
  writes the URL at once; typing writes it 300 ms after the last keystroke
  (Safari throws past ~100 `replaceState` calls in 30 s); the hash is kept,
  and a throwing write never skips the render. A pending write is flushed
  before a row click leaves (this tab, or a new one) and on `pagehide`, so
  Back returns to the filter the reader left. On `pageshow` a box the browser
  restored to other text than the URL's filter wins, and the table and URL
  follow it. ⚠️ A reload inside the 300 ms still loses the typing: the browser
  fixes a reload's URL before any page event (a flush on `pagehide` or
  `beforeunload` measured too late in Chromium); box, table and URL come back
  agreeing. Rows render only once the graph
  call answered: a filter before that keeps "Loading…", and after a failed load
  keeps the error, which names the HTTP status.
- **Row click**: a plain click opens the graph in this tab; Cmd/Ctrl/Shift or
  a middle click (`auxclick`) opens a new tab; a click on a link is the link's.
- **Refusal.** A wiki with no `trackers` block renders no head link (the link
  is in the markup hidden and shown only once the listing names a tracker)
  and `/wiki/issues` answers a 404 page saying so; an unknown wiki is a 404 too.
- The status pill is Connections' own (`statusHtml` and `ISSUE_STATUS_STYLES`,
  `wiki-issue-rows.ts`): the raw status in its category's colour, titled with
  the tracker's label.

Acceptance: `graph-board.test.ts` (the opt-ins' parsing, the aggregates at
depth 0, keyless pages and their cut past `GRAPH_NODES_MAX`, a padded or
repeated opt-in, the lookup join, the keys ledger's batching, 404, malformed
answer and row, `no-row`, `tracked: false`, the project bound and the
deadline, and that `applyBoardJoins` starts both joins together),
`trackers/jira.test.ts` (`parseJiraKeysLedger`), `routes/wiki-graph.test.ts`
(one keys call and one lookup, the opt-ins refused off wiki scope or repeated,
PR 4's answer unchanged without them, the board page's 200/404 and a refusal
with no intro), `views/components/wiki-board-view.test.ts` (flags, order, each
filter, bare days west of UTC, URL state, notes, no `$0`, no total) and
`e2e/wiki-tracker-board.spec.ts` (every fixture key's columns, one ledger call
and no browser call to a backend, the keyless table, the 404 ledger, each
filter, a row click landing on the graph, the head link, the no-tracker
refusal, a load error or pending load that filters cannot overwrite, a
non-JSON error's status, table semantics, modifier and middle clicks, a
throwing `replaceState`, the capped keyless KPI, and a filter typed inside the
debounce surviving a row click, a link out and Back).

### The client (`views/components/wiki-provenance-view.ts`)

**One surface: a collapsed line under the title that opens into the chain.**
Below `.wiki-meta-row`, a `.wiki-prov-strip` carries the Jira row, then a
`.wiki-prov-line` — the cost sentence plus one mark per event — and the
`.wiki-prov-chain` it discloses. The rail's `Sessions` section is GONE: it
repeated the strip in a 340 px column, and its two controls (⧉ and ↗) moved into
the chain rows. Both halves render only from the single-page payload's
`provenance` key — absent on an unstamped page, which is the one gate, and
cleared at the START of every navigation rather than when the next response
lands, so a slow load cannot leave the previous page's chain standing over the
new article. **`prs` renders nothing at all**: the frontmatter PR row ships with
campaign 2, and a half-built control is worse than none.

Every string and every fragment of markup lives in **one pure module** — no DOM,
no import from `wiki-article-controller.ts`, the strip's client — because that
module's code needs a DOM (it is reached through the shell's `boot()`, and
`wiki-shell-boot.test.ts` boots it in happy-dom),
so anything shaped there is costly to prove. `costLine` has **nine outcomes**, enumerated in a table
test, and the pair that must never collapse is *asked and unreachable*
("claude-usage unreachable, cost unknown") against *never asked and unconfigured*
("no claude-usage on this host") — plus the third the server's `asked` flag exists
for, a page whose every id is damaged ("N session refs — none could be looked
up"), and the fourth degrade the "over M of N" line used to swallow: a reachable
ledger that priced NOTHING says "the ledger holds none of them" rather than
`cost $0.00 in total over 0 of 1`, which is "we don't know" spelled as "it was
free". The ninth is PR 3's: a page with NO stamped session but a ghost the ledger links
says `the ledger links N sessions through #553 — $X`, which is what makes a
`prs:`-only page render a strip at all (`provStripHtml`'s early return is keyed on
the LINE, which is what let that state be added here rather than as a second
condition there). It rides `with_` like the other eight, so `backfilled` is not
dropped from the one state where it explains the most — why the page names no
session of its own. A page that HAS stamped sessions says it as a separate hint
after the marks instead (`ghostHint`), because the cost sentence is about the
sessions the page stamped.

**Both ghost sentences share `ghostLinkTail`, which COUNTS its sources and states
its denominator.** An earlier cut read `links 3 sessions through #553 — $15.00`
for a page whose three ghosts came through two PRs and a handoff, two of them
priced: it named the FIRST ghost's link as if it were the only one, and the money
read as the total for all three. Now: one PR is named (`through #553`), several
are counted (`through 2 PRs`), handoffs are appended rather than dropped
(`through #553 and a handoff`) since a handoff is the weaker evidence and the
sentence must not hide which kind it rests on, and a session id is never named
(the reader has no way to place one). The money carries ` over M of N` whenever
`M < N`, and no amount at all when nothing is priced — a ghost with no cost is not
a $0 session. Rounding happens once, in `money`'s own `toFixed(2)`. `backfilled` appends `· inferred from history YYYY-MM-DD`
to whichever line was built, degraded ones included: it qualifies the LIST, not the
money. The bare
reasons come from the server's own `bareChipReason`, imported rather than
re-derived, and each of the three gets its own sentence — `missing` is a session
that is gone, `unresolved` one nobody asked about. **`unresolved` splits on
`ledger.configured`** (`bareChipCopy`), for the reason `costLine`'s fourth and
fifth rows split: on a host with no `CLAUDE_USAGE_URL` the default sentence
blames a service that does not exist, under a strip already saying so. A bare
row carries the id and its reason and NO `CLAUDE_USAGE_PUBLIC_URL` drill-down:
for `missing`/`invalid` that link is a dead end by construction — the SERVER
builds the url for every chip and the client decides per row.

**The line is a real `<button aria-expanded>`**, not a `<summary>` and not a
clickable `<div>`: the keyboard reader gets it for free and the state is readable
by anything that asks. It ships collapsed, with no per-viewer memory; the chain
is `hidden` on the ELEMENT rather than behind a class, so a stylesheet that
failed to load leaves the chain closed rather than every row of every page
expanded. ⚠️ **A `display` declaration on a class beats the user agent's own
`[hidden]` rule** — measured: the first cut rendered the chain fully expanded
while the attribute said `hidden`, green through every unit test and caught by
the e2e — so `.wiki-prov-chain[hidden] { display: none; }` rides beside the
`display: flex`, and any later `display` on that element needs it too.

**The chain is `chainEvents`: sessions and merges on ONE spine, ascending.** A
session is dated by `first ?? last` (either end can be the only one the ledger
holds — both are optional in its answer and both default to `null`) and a
merge by `mergedAt`; a DATELESS event sorts LAST, in the page's own `sessions:`
order. That rule is stated rather than inherited from a sort because every bare
chip has `first: null` — `enrichSessions` fills the whole key set with nulls when
the ledger holds no facts — so the shape fixture's `missing` session and a
damaged ref's `invalid` chip would otherwise land wherever the comparator left
them. Ties keep input order (sessions before merges) through an explicit index,
not by relying on the sort being stable, and a stamp that does not parse is
treated as dateless rather than placed at epoch zero.

Stamps render `MM-DD HH:MM` **in the VIEWER's zone**, assembled from
`formatToParts` (a locale decides the order of its own date parts; this row's
layout is not the locale's business) with `hourCycle: "h23"` stated, since `h24`
renders midnight as `24` and `h12` as `12`. The row's `title` carries the
ledger's own ISO stamps, so the local-time label is never the only spelling of
the instant — and every test and spec that asserts an hour pins a zone
explicitly, or the assertion is a fact about the machine that ran it.

**A merge row is rendered from the merge's `url`, never from `repo`.** That
column is a CHECKOUT PATH on this corpus, and turning one into an `owner/repo` is
the guess claude-usage's own `planPrUrl` refuses to make; `url` is null for any
repo its `repoUrls` map does not name, and such a row renders `#n merged …` with
the checkout's BASENAME as a hover and no link at all. Only a `https://github.com/<owner>/<repo>/pull/<n>`
url is linked — an arbitrary href out of a ledger row is not this control. The PR
title is omitted (`subject` is null on every merge measured; it comes from the
confirm side). A **`mergeOk: false` row is QUALIFIED with `merge unconfirmed`,
never dropped**: false has three causes and the common two are ordinary — a UI
merge whose squash message was composed here, and a `gh pr merge` whose result
was never paired — so dropping them would hide the NAV flow's merges entirely
(measured 20 of 179 rows false, 2026-09-16).

**Each of PR 3's legs fails on its own too**, and `linksNotes` adds one footer
line per leg that has something to report: `handoffs not read`, `PR links not read:
claude-usage did not answer`, `handoff lines not shown: this page names more than
10 sessions`, `PR links read for the first 10 entries only`, and `some ledger reads
timed out` when the shared deadline fired mid-fan-out. Legs 5 and 6 report nothing
there: their degrade is already on screen as an id-only ghost row, and a footer
line about it would describe a row the reader can see.

**The merges leg fails on its own, and says so in one footer line.** `mergesNote`
answers most-severe first: `merges not shown: claude-usage did not answer` for a
leg that was asked and got nothing, `merges may be incomplete: claude-usage
answered for some sessions only` for a PARTIAL one, `merges list cut at <limit>
by claude-usage` for upstream's own `truncated`, and NOTHING for a leg that was
never asked — a host with no claude-usage has no merges call to have failed. The
cost sentence is about the FACTS leg and does not move for any of it.

The cut note names UPSTREAM's cap, off the payload's own `limit`, and says "list
cut" rather than "not shown": the rows it stands under ARE rendered. ⚠️ That
state is **unreachable today** and kept deliberately — `fetchMergesForSessions`
batches at exactly `SESSION_IDS_PER_CALL` (200), which is upstream's own
`SESSION_IDS_MAX`, and `truncated` over there is `ids.length > SESSION_IDS_MAX`
per CALL, so no call this side makes can trip it. It is upstream's cap that
decides, and it can move in a release muninn does not ship.

**A session row also carries `· <model>` after the host and `· $Y delegated`
after the cost** where the ledger sent them. The model renders SHORT — one rule,
`modelLabel`: drop a trailing `-YYYYMMDD` release stamp and keep the family — with
the raw id on the row's `title`, because which build answered is a fact worth
reading exactly. `delegatedCost` is a SLICE of the total, never an addition, so it
renders only beside a cost.

**A merge row carries the pipeline ledger's own gate verdict**, `gateVerdict`,
five outcomes in this order: nothing at all for a `gate: null` row (a bare
`gh pr merge`, where upstream deliberately left the data out), `gate not matched`
for `{matched: false}` (the join found no ledger row, which is not "ungated"),
`✓ review floor + split check` for a gated one (the kinds it carried, in the
ledger's own `ASSOCIABLE_GATE_KINDS` order, with an unknown kind named raw rather
than dropped), `no gate data before <date>` for a `preStandardization` row, and
`no gate line` otherwise. `preStandardization` sits BELOW gated and ABOVE
`no gate line` because it qualifies an ABSENCE — a 2026-06 merge has no gate data
to be missing, and calling it `no gate line` reads as a verdict about the merge.
The date is the merges envelope's own `rulesStandardizedDate`, carried rather than
restated.

**A handoff is a quiet row between two sessions**, sorted on the instant the later
session typed the prompt — which is what puts it between them — with both ids on
the hover. A GHOST row is amber on the spine the way a bare row is grey, says what
its evidence is, and carries the Stamp (see above) when `stampable`.

**The marks on the collapsed line are capped at `MARKS_MAX` (24), with one `+N`
tail mark carrying the rest on a hover.** Over the cap, the slots are reserved
PER KIND before they are filled: every kind present gets `floor(24 / kinds)`, and
what a kind does not need of its share passes on in render order (sessions, then
GHOSTS — a dashed ring — then merges). That reservation is why a page of 250 sessions and one merge still shows
the merge — sliced off one sessions-then-merges run it showed `session=24,
merge=0`, deleting the merges leg's whole contribution to the line. MEASURED on
a 60-session page in a 1100 px window: the marks are one inline-flex run beside
the sentence, and
uncapped they ended 44 px past the article column and took the caret with them.
The cap is the LEGIBILITY bound; the containment bound is CSS — `flex-wrap` on
the line, `flex-shrink: 0` + `max-width: 100%` on the marks, `min-width: 0` +
`overflow-wrap` on the cost — and neither alone is enough. The chain below still
lists every event.

The rail's empty state is still decided on the PAGE rows alone (`railListHtml`,
now one argument): the rows that motivated the rule have moved into the chain,
but "No pages match." is about the FILTER and nothing above it may stand in for
that answer. **The explainer path renders nothing** — a standalone `.html`
carries no frontmatter to stamp.

**The strip holds no client state at all.** It is re-rendered from each page's
own payload inside `articleHeadHtml`, which runs on every navigation as part of
replacing `#articleWrap`, so a page that carries no `provenance` key renders no
strip and the previous page's chain goes with the markup it lived in. The client
kept a `currentProvenance` module variable while the rail had a Sessions section
to repaint from it; with that section gone nothing read it, and a cleared-on-
navigation variable nobody reads is a stale-state trap waiting for its first
reader.

`wiki-browser.ts` wires five delegated controls on the document (four handlers
live in `wiki-article-controller.ts`, among them `retryProvStrip`; the Jira key's branch runs inline in the shell and calls the rail's `applyJiraFilter`), all delegated
because `#articleWrap`'s innerHTML is replaced on every page load: the Jira key
(`[data-prov-jira]`), the ⧉ copy button (`[data-sess-copy]`, which keeps its
contract from the rail rows), the Stamp (`[data-prov-stamp]`), the disclosure
(`[data-prov-toggle]`) and Retry (`[data-prov-retry]`, on the unavailable line that replaces the pending placeholder when the strip's fetch fails). The copy button and the Stamp are checked BEFORE the
disclosure, since both sit inside the chain the line opens. The two-step confirm
for a handoff ghost lives on the BUTTON rather than in a module flag, for
`toggleProvChain`'s reason: the strip is re-rendered from scratch on every page
load, so a flag would outlive the element it described. `data-prov-stamp-confirm`
is the SERVER's static fact ("this ghost needs confirming") and
`data-prov-stamp-armed` is the press that answered it — three failures came from
having only the first:

- **A double-click delivered both presses.** `dblclick` fires two `click` events
  milliseconds apart, so the confirm was armed and consumed inside one gesture
  and the write happened with the confirmation never on screen. Arming now
  DISABLES the button for `STAMP_ARM_MS` (500 ms), which drops the second click
  of a double-click and not a deliberate second press.
- **A failure disarmed it permanently.** The first press REMOVED the attribute,
  so after a 409 the next single click wrote with no confirmation at all. Every
  non-success path now runs `resetStampButton` — label back to `Stamp`, armed
  flag cleared, button live — so a retry asks again.
- **A 200 with no `provenance` disabled it forever.** The re-resolve can
  legitimately answer nothing; the button now re-enables and `refetchProvStrip`
  re-reads `GET /api/wiki/page/provenance`.

A 200 WITH a block redraws the strip in place from the route's own re-resolved
payload, with the chain left OPEN since the reader was reading it. A refusal goes
into its own `.wiki-chain-stamp-msg` span (`[data-prov-stamp-msg]`, rendered empty
and `hidden` by the view so the class is one spelling), written with
`textContent` — never into the button's LABEL, which is what made a failed Stamp
rename the control to a sentence. `toggleProvChain` reads and writes the DOM only — `aria-expanded` on the
button, `hidden` on the element `aria-controls` names — rather than a module
flag, which would outlive the element it described and report the wrong state on
the next page. Each ⧉ copies the bare id through the shared
`copyText`/`flashCopyResult` pair: the browser cannot reach claude-usage, so
copyable text IS the drill-down, and on the tailnet-over-plain-HTTP deployment
`navigator.clipboard` is absent and the `execCommand` fallback is the only path.

**Contrast**: every line a reader has to READ — the sentence, the dates,
the host, a bare row's reason, the title, the id, the copy control, the footer —
sits at `--text-muted`. Only the marks and the provider
glyph sit lower, and each carries a `title`: they are marks, not text.

**The Jira facet** is the `project` facet's twin, mirror for mirror — `?jira=` URL
state, a chip row inside the Filters disclosure, `resolveJiraParam` /
`jiraFilterAfterListing` / `searchWithJira` / `urlWithJira` beside their project
counterparts in `wiki-filter.ts`, and the same rule that a key this wiki does not
know is cleared AND dropped from the URL. Three differences: a page has ONE
project and SEVERAL Jira keys, so `filterPages` matches list membership; the
whole-wiki gate reads the LISTING PAYLOAD's `jira` map rather than the pages,
because that map is shape-filtered server-side while the store deliberately keeps
a typo on the page's own row — counting off the pages would render a chip whose
only behaviour, once clicked, is a 400 from the reverse-lookup route; and
`resolveJiraParam` UPPER-CASES before its membership test (`resolveProjectParam`
matches exactly), because the store normalizes every key and a shared link
routinely carries `?jira=melosys-8045`.

A Jira key has **two behaviours in the reader, and they are different controls**:
the rail search box JUMPS to the pages serving a key typed into it
(`e2e/wiki-rail-pins.spec.ts`), while the chip row and the strip's key FILTER the
listing through `?jira=`. The strip's key sets that facet — and renders as a
control at all only for a key the facet map holds, with `applyJiraFilter`
refusing anything `resolveJiraParam` would drop, so no entry point can set a
filter a reload would silently lose. Smoked end to end in `e2e/wiki-provenance.spec.ts`,
whose `node:http` stub plays claude-usage: it prices ONE of the shape fixture's
two sessions (which drives the `missing` row and the "over M of N" line in a real
browser), answers three merges covering the linked / unlinked / unconfirmed
shapes, and refuses `/api/merges` for one page's session so the footer degrade is
driven through a real page open. The spec pins `timezoneId`, since every rendered
stamp it asserts is otherwise a fact about the machine.

### Stamp (`POST /api/wiki/provenance/stamp`, `routes/wiki-stamp.ts`, `stamp-roots.ts`)

The ONE write the provenance feature makes, and muninn still writes no
frontmatter line: the route spawns claude-usage's CLI exactly as the hook does,
plus `--report`:

```
<WIKI_STAMP_BUN|bun> [--no-env-file] <WIKI_STAMP_BIN> --session <ref> --file <abs> --report
<WIKI_STAMP_BUN|bun> [--no-env-file] <WIKI_STAMP_BIN> <stampFlag> <KEY> --file <abs> --report
```

The second line is the **`{ tracker, key }` body form** — Connections' Link.
Exactly one of `ref` and `tracker`+`key` (both ⇒ 400). The adapter is resolved
(unknown ⇒ 400 `unknown-tracker`; a `null` `tracker` or `key` counts as
absent), the key read by its `parseKey` — ASCII key-shaped BEFORE any case
fold, a 2–16 character project and a number of at most eight digits with no
leading zero (⇒ 400 `bad-key`) — a wiki whose `.wiki-reader.json` names no such
tracker is refused 409 `no-tracker`, and a key in none of that tracker's
`projects` 409 `out-of-project`, all before any spawn. Every other check
below applies unchanged. The form refreshes the index on `unchanged` as well as
`written`, since an "already stamped" from the reader usually means a hand edit
the cache has not seen. The CLI's skip reasons reach the row as named states
(`not-inline-list`, `duplicate-key`, `skip-list`; any other one by name — a
non-markdown page never reaches the CLI, since confinement refuses it first).

through the shared bounded spawn helper (`src/utils/run-proc.ts`, hoisted out of
`src/video/media.ts` so a wiki route does not import the capture-vertical graph;
both its streams are capped at `RUN_PROC_MAX_OUTPUT_BYTES` (8 MB, the
claude-usage read cap) because the drain buffers the whole stream in this
process).

**The child env is an ALLOWLIST** — `PATH`, `HOME`, `TMPDIR` and
`WIKI_STAMP_ROOTS`, built by `stampChildEnv`. `WIKI_STAMP_BIN` names a `.ts` file
chosen by an environment variable, so the child is as trusted as whoever set that
variable and no more; `{ ...process.env, … }` handed it everything muninn holds
— how much is measured ONCE, in `stampChildEnv`'s docstring, which is the only
place that count lives (it is a fact about one machine at one moment, and two
independent counts of it disagreed). The three
inherited names are what the CLI needs to RUN — `PATH` so the interpreter is
findable (a bare `{ WIKI_STAMP_ROOTS }` drops it and lands every Stamp in the 502
bucket with an empty stderr), `HOME` for its skip record, `TMPDIR` for
`writeAtomic`'s sibling temp file. A test asserts `PATH` and `WIKI_STAMP_ROOTS`
present and `DATABASE_URL` absent. **`--no-env-file` is the other half**: Bun
loads `.env` from its working directory (muninn's repo root), which put
`DATABASE_URL` and the bot tokens back into an allowlisted child until
`stampInterpreterArgv` added the flag. It follows the interpreter only when
`WIKI_STAMP_BUN` names a Bun binary by basename (`bun`, `bun-<variant>`,
optional `.exe`); node and deno load no `.env` unasked and would reject the
flag. A real-Bun test with a `.env` in the child's cwd pins it.

Checks, in order, each BEFORE any spawn:

0. **The request itself**, `decideStampRequest` — see "Route-local CSRF" below.
1. `ref` against a copy of the CLI's `SESSION_REF_RE`
   (`/^[a-z][a-z0-9-]*:[A-Za-z0-9._-]{1,128}$/`) ⇒ **400** `bad-ref`. SHAPE only;
   the CLI stays the authority on meaning. It removes a wasted spawn, a NUL in
   `ref` (which `Bun.spawn` throws SYNCHRONOUSLY for, and which used to be
   reported as `stamp-timeout`) and a newline splitting this route's own success
   log line.
2. `wiki` present but not a string ⇒ **400**. `typeof` alone read it as `""`,
   which means "the default wiki" — a write to a page the caller never named.
3. `isPathConfined(relPath, { domain: "ai", kind: "concept", existingRelPath: relPath })`
   against the resolved root — the exact form `writeWikiPage` uses; without
   `existingRelPath` the helper refuses every page outside `expectedDir`, the
   acceptance page included. Outside ⇒ **400**.
4. **Realpath containment** ⇒ **400** `outside-root`. ⚠️ `isPathConfined` is
   LEXICAL (in any caller, not only this route), so a symlink inside the wiki that points outside it passes it:
   measured, `<root>/link.md -> /tmp/x.md` reached the CLI. Both sides are
   resolved the way the CLI's own `realOf` resolves them (the directory always,
   the file itself when it is a link), and the RESOLVED path is what is handed
   down — so muninn's gate and the CLI's classification ask about the same bytes,
   and nothing downstream re-derives a path from `relPath`. A page whose
   DIRECTORY is not on disk is **not** an escape: `realPageOf` resolves the
   deepest ancestor that exists and re-appends the spelled tail, so a typo'd
   folder reaches the CLI and comes back as **409 `missing-file`** — "no such
   page", which is what it is. (muninn resolves one step FURTHER than the CLI's
   `realOf`, which gives up at the first unresolvable directory; resolving more
   is the safe direction, and it is what keeps a wiki under a symlinked
   `/var/folders/…` root from being refused as outside its own root.) One
   branch this resolves LESS strictly than round 1 did: a DANGLING symlinked
   directory inside the wiki (`<root>/d -> /outside/nodir`) has no real path to
   resolve, so the spelled tail is re-appended under the root and the request
   reaches the CLI, which refuses it itself — `outside-roots` if the target ever
   exists, `missing-file` otherwise (`scripts/wiki-stamp.ts` `classifyPath`).
   muninn's gate is not the last check on that branch; the CLI's is.
5. `isWikiReadonly()` / `isReadonlyWikiRoot(root)` ⇒ **403**. AFTER the
   confinement, unlike `writeWikiPage`: deliberate, so a traversal never reaches
   the read-only test with an unresolved root.
6. `WIKI_STAMP_BIN` or `WIKI_STAMP_ROOTS` unset ⇒ **501** naming the variable.
   Below the 403, because an instance that must not write is unwritable however
   it is configured.
7. `isStampRoot(root, config.roots)` ⇒ **409** `not-a-stamp-root`. The equality
   rule below, enforced SERVER-SIDE. `stampable` on the payload is the same
   predicate, but it only hides a button: without this check a wiki registered at
   `<stamproot>/sub` answered `200 written` while the same instance's payload said
   `stampable: false` — two writers, two lock files, the lost append. A 409 rather
   than a 403 because the request is well-formed and permitted and the
   instance's CONFIGURATION is what refuses it.

**The `wiki` name resolves the way the READ routes resolve it.**
`resolveWikiRequest` returns no registry entry for the `WIKI_DIR` env-override
shape (`{envOverride: true, entry: undefined, unknownWiki: false}`), so a guard
keyed on the entry answered "no wiki configured for that name" on an instance
where no name was sent. The root is `entry?.root ?? resolveWikiRoot(undefined)`,
which is what `getWikiIndex` resolves through — and `wiki-routes.ts` passes the
same `resolveWikiRoot(entry?.root)` into `pageProvenance`, so `stampable` is
computed against the root that is actually served rather than `undefined`.

#### Route-local CSRF (`decideStampRequest`)

The route is **admin-zone by default-deny** (no `zones.ts` entry) and covered by
the global side-effect check in `auth/origin.ts` in an authenticating mode. With
`MUNINN_AUTH=off`, the one instance shape that can actually write, no zone
middleware is mounted and only the origin guard's looser `off` shape runs
(`src/index.ts`). Measured against a live `off` server before that guard existed:
a page on another origin appended a ref with
`fetch(url, {mode: "no-cors", headers: {"content-type": "text/plain"}})`, which
needs no preflight. So the route carries its own pure check, independent of the
mode, with three rules:

| rule | refusal |
|---|---|
| `content-type` is not `application/json` (parameters allowed) | **415** `unsupported-content-type` |
| `Sec-Fetch-Site: cross-site` or `same-site` | **403** `cross-origin` |
| an `Origin` that is not the request's own `Host` authority | **403** `cross-origin` |

Rule 1 is the one that closes it: a cross-origin `fetch` cannot set that header
without a CORS preflight, muninn answers no CORS headers, and the three types a
no-cors request or a `<form>` MAY set are exactly the three this refuses — the
same 415 `jira-routes.ts` mitigated its own measured cross-origin `text/plain`
POST with. ⚠️ Rule 3 compares `Origin` to `Host`, which `auth/origin.ts`
explicitly REFUSES to do for the global middleware (a DNS-rebound name the
attacker owns satisfies it). That argument holds here too: rule 3 is not the
defence, rules 1 and 2 are. It is kept because it refuses the plain cross-origin
POST one step earlier with a readable reason, and under `off` there is no
`MUNINN_ALLOWED_ORIGINS` to check against at all.

**Behind `tailscale serve`, rule 3 passes as written — MEASURED** (2026-09-17,
the author's laptop): the proxy passes `Host:` through UNCHANGED as the tailnet
name (`rune-macbook-pro-m4-max.tail7b311e.ts.net`), adds `X-Forwarded-Host` with
the same value and `X-Forwarded-Proto: https`, and a browser on that page sends
`Origin: https://<that host>`. So `Origin` and `Host` name one authority under
two schemes, which is exactly what `originMatchesHost` compares host+port for.
Nothing reads `X-Forwarded-*`: a forwarding header is client-settable on a direct
request, so trusting one would hand the comparison to the caller. No code change
came of the measurement; the proxied shape is a unit case.

**A refusal warns ONCE per reason, then logs `info`.** These refusals are
precisely what a cross-origin page produces, and nothing rate-limits it. The
change is to the CONSOLE only: the JSONL file sink writes `info` as well, so it
still receives one line per refused POST (measured 2026-09-17: 120 POSTs, 114
lines). A request-rate cap for refused writes is a follow-up shared with every
muninn write route reachable under `MUNINN_AUTH=off`; `ws-upgrade.ts` and
`introspect.ts` return without logging, a different discipline.

The CLI **always exits 0 and prints nothing without `--report`** (its banner
invariant), but only once it runs — so the route parses the LAST stdout line as
JSON and treats the exit code as information only when there is no report line:

| CLI result | Route |
|---|---|
| `written` | 200 + the RE-RESOLVED `provenance` block, so the client redraws with no second fetch |
| `unchanged` (`already-stamped`) | 200, same body — the append is idempotent |
| `skipped` | 409 `{reason}`, the CLI's own reason verbatim (`outside-roots`, `lock-timeout`, …) |
| no parseable report line | 502 `{exitCode, stderr: <first line>}` |
| the CLI printed more than `RUN_PROC_MAX_OUTPUT_BYTES` (8 MB) BEFORE its report line | 502, as "no parseable report line" — a stated limitation, see below |
| a report naming a different `path` than the one asked for | 502 `{reason: "path-mismatch"}` |
| muninn's own spawn timeout (`ProcTimeoutError`) | 409 `{reason: "stamp-timeout"}` |
| any OTHER throw out of the spawn | 502 `{error, exitCode: null}` |

The last two rows used to be one. `Bun.spawn` throws SYNCHRONOUSLY for an argv it
cannot build or a binary it cannot execute — a NUL in `ref` failed in ~10 ms —
and reporting that as "the CLI did not return" sends an operator looking for a
wedged child that never existed. `runProc` rejects with a typed `ProcTimeoutError`
so the two are told apart by type rather than by matching a message string.
**The 8 MB cap can eat the answer, and that is the accepted trade.** `runProc`
CANCELS a stream at the cap rather than draining it, so a CLI that printed 8 MB
before its report line loses the report and the Stamp answers 502 — a write that
may well have happened, reported as a failure. The cap is not negotiable (the
drain buffers in the dashboard's event loop and a fast writer reaches gigabytes
inside the 15 s budget), and the CLI's own banner invariant is that `--report`
prints ONE line and nothing else, so 8 MB of preamble is already a bug in the
child. The retry is safe: the append is idempotent and answers `unchanged`.

The `path-mismatch` row reads back the report's own `path`: the CLI was given one
file and nothing else, so a different one means the two sides do not agree about
which page was just written, which is the one thing a success must never hide. An
ABSENT `path` is tolerated (an older CLI printed none).

**After a `written` report the wiki index is REFRESHED before the re-resolve**
(`getWikiIndex({ root, refresh: true })`, the step `defaultPageWriteIo` runs for
muninn's own writes): `pageProvenance` reads `sessions:` off the TTL-cached index,
so without it the cache answers the pre-stamp frontmatter and the row stays amber
— the inert-fix shape, green in every test that does not open the page.

**No `baseHash` crosses the wire**: the append is idempotent
and the CLI holds the same per-root lock muninn's writers take across its whole
read-modify-write. A Stamp retires `sessions_backfilled` (the CLI does it), so the
`· inferred from history` tail leaves the cost line on the re-resolve.

**`stampable`** is a boolean on the payload beside `ledger`, and false hides every
Stamp button:

```
WIKI_STAMP_BIN && WIKI_STAMP_ROOTS && wikiDir EQUALS one of the parsed roots
  && !isWikiReadonly() && !isReadonlyWikiRoot(wikiDir)
```

**EQUALITY, not containment** (`stamp-roots.ts`): the CLI locks the longest
matching STAMP root and muninn locks the WIKI root, so a wiki registered at a
strict subdirectory of a stamp root gets two different lock files and no mutual
exclusion — the lost-append the single-writer rule exists to prevent, and what
makes "nothing for a hash to protect" true. `…/mimir-old` is not `…/mimir` and
`…/mimir/plans` is not `…/mimir`; both are false, and both would be true under
the prefix tests this replaces. muninn re-implements the roots parse rather than
importing it (`:`-separated like `PATH`, relative entries dropped, `/` refused,
normalized, deduped — `claude-usage/src/wiki-stamp.ts`'s `parseRoots` semantics).
The mini — a stamping host with both variables set AND `MUNINN_WIKI_READONLY=1` —
is the case that makes the read-only half necessary.

### The cross-process lockfile (`lockfile.ts`)

`runWikiWriteExclusive` serializes muninn's own writers against each other. It
cannot serialize muninn against ANOTHER PROCESS, and there is one: `wiki-stamp`,
spawned from a `PostToolUse` hook, appends a session id to a page's `sessions:`
line while the model is mid-turn on that same file. So both sides take
`<root>/.wiki-write.lock` with `openSync(path, "wx")` (`O_CREAT|O_EXCL`).

**The lock is taken on EVERY registered wiki root a writer touches**, not on two
named ones — so every root has to tolerate the file. mimir's `.gitignore` names
both it and `.wiki-stamp.*.tmp`; the jarvis wiki's own repo (`huginn-jarvis`,
which is a repo of its own — the outer `huginn` checkout's directory rule is a
different repo answering a different question) ignores NEITHER, and muninn does
not edit that repo. So `isWikiWriteArtifact` (`lockfile.ts`) skips both by
BASENAME at the three places that enumerate a wiki's dirty files —
`listWikiSubtreeDirty` (the daily `wiki-committer` sweeper, which would otherwise
commit a LIVE lockfile and delete it again on the next sweep, forever),
`listDirtyEntries` (the repo-sync loop, which holds the lock across its own
`git status`, so the file is dirty by construction on every tick) and
`wikiDirtyStat` (the Index card's badge, which would report a wiki as having
uncommitted changes for the two seconds a write holds it).

| | wiki-stamp | muninn |
|---|---|---|
| wait | 250 ms | `WIKI_LOCK_WAIT_MS` (2 s) |
| stale takeover | 10 s | `WIKI_LOCK_STALE_MS` (10 s, the same) |
| on timeout | skip the stamp, record it | `locked` outcome, nothing written |

The gardener's single apply and undo (`runWikiWriteLocked`, `queue.ts`) wait 15 s
and then write anyway: they have no `locked` answer. On the jarvis wiki an add
holds the lock for about 1 s and an undo for about 2 s, and a stamp that comes in
that time is skipped.

muninn waits eight times longer because it is the LONG holder — its section spans
read → CAS → write → log.md, while the stamp is a read-modify-write of four
lines — and because a hook is synchronous on a tool call while a human clicking ➕
can wait. The stale window is the same on both sides: shorter here and muninn
seizes a lock the stamper still holds; longer and muninn waits behind an
interrupted stamp longer than the stamper would wait for itself.
Known gap: the stale takeover can delete a lock it did not measure (a lock
another process re-created between the stale check and the unlink) — finding 23
of arch review 2026-10, deferred to a follow-up by the #720 class check.

**On acquire muninn writes ONE JSON line into the file** — `{pid, host, op, at}`.
For an operator it answers "who is holding this, and since when" from a file that
was otherwise zero bytes. For the code it is a FENCE: `release()` unlinks only
while the file still carries OUR line, so a lockfile a third process took over as
stale — and is now holding for its own write — is never deleted by our late
release; acquire verifies the same way, re-reading after the write, because a
stale takeover elsewhere can unlink and recreate the file between our `O_EXCL`
create and our write. ⚠️ **The fence is ONE-SIDED today**: `wiki-stamp` writes an
empty lockfile and unlinks unconditionally, so it can still drop a lock muninn
holds once muninn's has aged past the stale window. Follow-up in claude-usage
(write an owner line, verify before unlinking); until then this half stops muninn
from being the one that does it. ⚠️ **The Stamp route makes that one-sidedness
READER-TRIGGERABLE**: until PR 3 the CLI only ran from a `PostToolUse` hook on
this machine's own tool calls, and it now also runs whenever a reader presses
Stamp. The exposure is unchanged in KIND (the same CLI, the same unconditional
unlink) and landed as-is; what changed is who can time it. The window needs
muninn's own lock to have aged past `WIKI_LOCK_STALE_MS` (10 s) first, which a
wiki write does not do in normal operation.

Three rules are load-bearing:

- **Two locks, in this order.** The in-process QUEUE first (it is what the chain
  is keyed on), the FILE lock inside it, released before the section returns — so
  the commit tail, which enqueues on a different chain, never runs holding it.
  Taking the file lock outside the queue would make every queued writer wait on
  it in turn while the one ahead held the chain: a deadlock shape, not a wait.
- **A non-numeric `waitMs` is REFUSED, not defaulted.** The wait becomes a
  deadline (`now() + waitMs`) and every `now() >= until` test against NaN is
  false, so a held lock would be polled without end while the caller holds
  whatever it holds. `takeWikiWriteLock` throws a `TypeError` on anything that is
  not a finite, non-negative number. Not hypothetical: this function's second
  argument changed from a positional `waitMs` to an options object and one call
  site kept passing the object positionally.
- **Only a HELD lock refuses a write.** EEXIST means someone has it: wait, poll,
  take over once stale. Any OTHER errno — ENOENT on a root that does not exist,
  EACCES on a 0555 checkout, EROFS on a read-only mount — means waiting cannot
  help, so muninn proceeds with a warn. The lock is an advisory interlock with a
  best-effort stamper (which records `lock-unavailable` and skips on the same
  errnos); a root muninn genuinely cannot write to fails at the WRITE, which is
  where that failure belongs.
- **`locked` is its own `PageWriteOutcome` variant**, not `error`: nothing failed
  and nothing was written, so every route maps it to **409 `{error, locked:
  true}`** beside `stale` — the fact-check append, the integrate apply and both
  `/plans` writes. Those routes map outcomes with `if` chains whose fall-through
  is success, so a new variant that is not named there reports a write that never
  happened.

**The `locked` 409 is a RETRY, not a reload — and the clients say so.** Two
conditions answer 409 at these routes and their recoveries are opposite, so the
body's `locked` flag decides, never the status: the `/plans` board renders a
sentence with `reload: false` (`classifyWriteFailure`), and the reader's ➕ and ✎
bars and the series menu show it instead of their stale copy (`lockedError` in
`core/write-answer.ts`). The sentence is the server's: `writeWikiPage` composes one
for a held lock and one for a wiki whose git waits for a person, and no client has
its own. The same file has the one note for a change written while its commit did not
land (`uncommittedNote`, over `commitFailureFields`). Branching on the status alone told a
reader whose only problem was a two-second lock contention that their page had
changed on disk, and disabled the control until they reloaded something that was
never stale.

**The repo-sync loop takes it too** (`src/sync/run.ts`, `withWikiFileLock`), per
affected root, INSIDE that root's in-process queue and held over the local
section only — status → add/commit → rebase, all local git, so it holds no
network I/O. `git rebase` is the one operation in that file that rewrites a
working tree wholesale, and a stamper that read a page before the rebase and
renamed its replacement over it afterwards reverts whatever the rebase pulled in;
the NEXT tick commits and pushes that revert as if a human had made it. A held
lock is a hard `deferred` carrying `sectionSkipped`, which withholds the sweeper
evidence stamp — an ordinary `deferred` means "the commit path ran and the loop
chose to wait", and this one means nothing ran at all.

`applyWikiProposal` and undo take both, through `runWikiWriteLocked`. After 15 s
of a busy lock they write anyway, with a warning: their outcomes have no `locked`
variant, and mapping the wait onto `error` would flip the row to a TERMINAL state.
The writers that take the in-process queue and **not** the file lock:

- `writePlanQueue` is genuinely SAFE — it writes `plans/queue.yaml`, which is not
  a page and carries no frontmatter, so the stamper will never touch it.
- A group apply (lint, Stale check) and a group Dismiss's settle are NOT: a group
  rewrites EXISTING pages, which is exactly what the stamper appends to. **The
  residual is a lost edit or a lost stamp** on a page being applied and stamped in
  the same instant.

**A read-only INSTANCE does not hold this lock at all** — on the mini
(`MUNINN_WIKI_READONLY=1`) `writeWikiPage` refuses at its `forbidden` guard,
which runs BEFORE the lock is taken, so nothing is created and nothing is waited
on there. The sync loop and the sweeper still run on that host and still take it;
they are git operations, which neither read-only mechanism gates.

⚠️ **`WIKI_STAMP_ROOTS` (claude-usage) and muninn's registered roots must name the
SAME directories.** The lock is per ROOT, so two processes configured with
different roots lock at different paths and share nothing. In particular a wiki
registered at a strict SUBDIRECTORY of a stamp root gets no mutual exclusion:
the stamper locks the parent, muninn locks the child, and both writes proceed.

## Index single-flight (`getWikiIndex`, `store.ts`)

Builds are single-flight per root: at most one running and one queued. A caller that accepts the cache joins the running build; a `refresh: true` caller never does, because that build may have read the disk before the caller's own write — it gets the queued build (started after the running one settles, shared by every refresher that arrives meanwhile). Every programmatic writer passes `refresh: true` after it lands and relies on that. Measured before it existed: 20 parallel HTTP refreshes on the 422-page kode-wiki under nais stalled `/api/live` for 4.98 s (~395 ms per build). The HTTP `?refresh=1` on `/api/wiki/pages` is additionally throttled under the nais read slice (`WIKI_HTTP_REFRESH_MIN_INTERVAL_MS`, 15 s per root, else answered from the cache); in-process callers and the default profile are not throttled. Pinned in `store-single-flight.test.ts` and `routes/wiki-read-slice-routes.test.ts`.

## Write queue (`queue.ts`)

Per-wiki write queue, realpath-keyed on the wiki ROOT. `log.md` is wiki-GLOBAL, so every read-modify-writer of it (gardener apply, fact-check append/integrate, `writeWikiPage`) must serialize on this one chain. `writePlanQueue` joins it too — it writes no `log.md`, but it shares mimir's working tree with the page writers and the sync loop's staging.

**No-log mode (`logKind: null`, `PageWriteNoLogOptions`).** The write, the CAS, the queue and the wiki-store cache refresh all still happen; the `log.md` entry and the huginn reindex fan-out do not, and the commit tail stages the page alone. It exists for metadata writes — the `/plans` board's priority flips — where a triage sitting is a burst of 60 clicks: one curated log line each would bury the 4,100-line log those entries are FOR, and 60 reindex calls would re-embed a page whose prose never moved. A separate interface rather than three optional fields, so the ordinary path still cannot compile without its title and line. The CAS's `staleReason` is a caller option for the same reason: the default is the fact-check wording this helper was extracted from, and it is the whole explanation a reader gets for a refused click. Rules for joining: the queued section must span read→CAS→write→log.md, and the commit tail must run OUTSIDE the queue (push is dispatched un-awaited and bounded only by `GIT_NETWORK_TIMEOUT_MS` (60s) — an unreachable origin would otherwise park every writer for that minute). Full rationale: `src/gardener/CLAUDE.md`.

## Readonly — two independent mechanisms (`readonly.ts`)

There are **two** read-only switches, and they answer different questions. Neither implies the other; both, either or neither can be on.

| | `MUNINN_WIKI_READONLY` | `WIKI_READONLY_ROOTS` |
|---|---|---|
| Scope | the whole INSTANCE | one wiki ROOT (comma-separated list) |
| Question | "does this machine own wiki writes?" | "may muninn do anything but read THIS root?" |
| Forbids | page content writes | page content writes **+ every model call / web reach / chat seed** on that wiki (one exception: the source check of a chat answer, `src/answer-sources/`, on a root also in `WIKI_MODEL_ROOTS`) |
| Predicate | `isWikiReadonly()` | `isReadonlyWikiRoot(root)` |
| Refusal copy | `WIKI_READONLY_REASON` | `wikiReadonlyRootReason(root)` / `wikiNoEgressReason(wiki, root)` — **neither names a filesystem path**: both land verbatim in a 403 body, and interpolating the root published an absolute home-directory path on a reader-facing API (the `wikis[].root` rule). `root` only picks the sentence (`WIKI_MODEL_ROOT_REASON` on a `WIKI_MODEL_ROOTS` root). `wikiNoEgressReason("", root)` drops the quoted name for the `WIKI_DIR` env-override shape. |

### The instance switch (`MUNINN_WIKI_READONLY`)

`MUNINN_WIKI_READONLY=1` marks an instance as NOT the wiki write owner. Muninn runs on two machines against the same wiki working trees, and `SCHEDULER_ENABLED=false` closes only the scheduler — on the default profile `createDashboardRoutes` registers every route group (only `MUNINN_PROFILE=nais` drops some), so the whole HTTP write surface stays live on the non-owner.

**It forbids page CONTENT writes, not git.** Enforced at exactly four seams, each taking an injectable `isReadonly` that defaults to `isWikiReadonly()` (so a call site added later is guarded by default, and a test drives one seam without touching the process env):

- `writeWikiPage` → new `forbidden` outcome variant, returned BEFORE the read (nothing is opened, no `log.md` is created). `appendBlockToPage` propagates it.
- `applyWikiProposal` → same variant, returned before the write queue is entered.
- `writePlanQueue` (`src/plans/write.ts`) → same variant, before the file is opened. It is the third content seam because `writeWikiPage` cannot carry `plans/queue.yaml` (path confinement admits `.md`/`.mdx` only, correctly), so it repeats the guard, the per-wiki queue and the sha256 CAS rather than routing around them.
- `writeWorkMapFile` (`src/wiki/work-map/write.ts`) → same variant, before anything is opened, for `.work-map.json` (the same `.md`/`.mdx` reason). It also refuses a `WIKI_READONLY_ROOTS` root. Every other write in that file goes through the same guard, `writeThemeStoriesFile` (`.theme-stories.json`, which only the story run calls, after a nightly map or one made with the button) and `writePageMapFile` (`.page-map.json`) among them.

All three map to **403** with the SAME body everywhere — `{error, readonly: true}` — deliberately not collapsed into the generic `error` (⇒ 500), since a refusal is not a failure.

The mutation routes additionally refuse as their FIRST statement (`readonlyRefusal`, one per route file), so the answer costs no DB round-trip, no model call and no status CAS — and each refusal is `log.info`d with its route path, because a route guard answers *before* the seams (which warn on their own), so a refused POST otherwise left no trace at all:

- **Applies + drafting:** `proposals/:id/approve` (before the draft→approved CAS, so the row stays reviewable for the write owner), `gardener/backlog-run`, `gardener/source-draft-{run,backlog,doc}`, `atlas/draft-synthesis`, and `factcheck/integrate` (the PROPOSE half — it writes nothing, but its only consumer is the guarded `/apply`, so its ~90s one-shot could only ever buy a preview nothing can commit). Guarded even though they persist proposals rather than pages: a readonly instance must not build a gate backlog it can never apply.
- **Backlog state verbs:** `gardener/backlog-{reset,cancel,recover,dismiss}` and the prune verbs `gardener/backlog-docs-{dismiss,undismiss,dismiss-reset}` + `gardener/backlog-doc-delete` (the last four share one guarded prologue, `resolvePruneTarget`). They write no wiki page, but they mutate the watcher snapshots the write owner's in-flight drain reads back — and delete reaches huginn. **`backlog-doc-delete` also deletes the `source` proposals drafted FROM the doc** (`deleteSourceProposalsForDoc`, inside the same mutex — pinned by a test whose seam asserts a second `runExclusive` is refused — after huginn's DELETE succeeded, and again on huginn's 404, so a second Delete clears the drafts a degraded first one left; never on a 502, and the snapshot prunes never run on a 404): a review-gate card whose source is gone is not reviewable, and approving it would write a page from a deleted document. `applied` rows are KEPT and named in the response (`proposals.kept`) — their wiki page still exists. It also clears the WHOLE summaries stats cache, not one bot's key: that cache is keyed on the stats route's `?bot=` fallback (`"jarvis"`), which is not in general the deleting bot. The `/summaries` doc panel's 🗑 Delete posts to this same route with an explicit `?wiki=` the PAGE resolved (`src/summaries/delete-target.ts`: the default bot wiki, else the first; no button at all on a read-only instance/root or with no bot wiki), so there is ONE delete path, not two — and the one gate the page cannot pre-check, a seeded `wiki-gardener` watcher, surfaces as the route's 404 in the page notice. **The delete is a summary WRITER**: before huginn's DELETE it takes the shared `summarySaveClaims` claim on the doc's shelf id (`src/summaries/CLAUDE.md`), answers `409 in_flight` while a re-run or fact-check save holds it, and releases it before the client's reindex poll.
- **`POST /api/watchers/:id/trigger`** (`data-routes.ts`), for the wiki-DRAFTING watcher types only (`wiki-gardener`, `consolidation-gardener` — `WIKI_DRAFTING_WATCHER_TYPES`). Non-wiki watchers (email/x/anthropic), the report-only `wiki-linter` and the git-only `wiki-committer` stay triggerable.
- **`POST /api/wiki/felles-publish`**, every action and dry runs included, after the same-origin gate. Not a content write: it writes a bucket. `GET /api/wiki/felles-status` stays open.
- **The SCHEDULED run of those same two types** — `runChecker` (`src/watchers/runner.ts`) returns `[]` with one `log.info` before dispatching either gardener. Guarding only the route was a hole, not a design: a readonly instance left with `SCHEDULER_ENABLED=true` kept minting weekly proposals (and spending model calls) that only the write owner can apply. Both call sites read the SAME `WIKI_DRAFTING_WATCHER_TYPES`, which lives in `src/watchers/wiki-drafting.ts` for exactly that reason. The run still advances `last_run_at` (the skip is not an error), and `wiki-linter`/`wiki-committer` stay unguarded on this path too.
- **`triggerSourceDraftFromCapture`** (`src/gardener/source-drafter-run.ts`) — not a route but the widest entry point: fire-and-forget from six capture summarizers, all reachable over the tokenless HTTP surface. The check lives in the trigger function, NOT at the six call sites, so a seventh caller is guarded by default. Its `isReadonly`/`run` seams are injectable for the same reason the write seams' are.

**Not guarded, on purpose:** `commitWikiChange` (the repo-sync loop on the readonly instance commits and pushes through it), the `wiki-committer` watcher (it commits stray dirty files, writes no page content), `proposals/:id/reject` (a DB status flip that mutates no wiki), `/api/wiki/remember` (a DB memory — but it IS on the per-wiki egress list below, since it spends a Haiku distill + an embedding) and `/api/wiki/reindex` (huginn indexing — but it IS on the per-wiki egress list below, since it ships page bodies off the machine). Offline scripts writing via a bare `Bun.write` are out of scope — this guards the HTTP surface.

### The per-wiki switch (`WIKI_READONLY_ROOTS`)

`WIKI_READONLY_ROOTS` is a comma-separated list of wiki **ROOTS** a write-owning instance may only READ. It exists for `~/.claude/projects` — Claude Code's own auto-memory, browsable as the `memory` wiki — whose files are loaded into a session's context at start, so an HTTP write there edits the developer's own instructions.

**Three design decisions carry it.**

1. **Keyed on the resolved ROOT, not the registry name.** Every enforcement point already holds the root at its refusal (`writeWikiPage`'s `wikiDir`, `applyWikiProposal`'s `deps.wikiDir`, `writePlanQueue`'s `opts.wikiDir`, an egress route's `entry.root`), so the predicate is a string comparison against a value in hand — no registry lookup, and therefore no `registry-memo.ts` → `bots/config.ts` → `db/` import pull into the store and the page writer. A NAME key would need a name→root translation whose typo path fails **open**; the root key's typo path names a root nothing writes, i.e. fails closed for itself. Paths resolve through the shared `resolveConfiguredPath`, and matching additionally tries the realpath form so a symlinked (or, on a case-insensitive filesystem, differently-cased) spelling of the same directory still matches. Matching is **root-EXACT, never a prefix**: a wiki registered at a subdirectory of a listed root is NOT covered, so list each root you mean. One exception, the source check of a chat answer: `maySendWikiFile` asks the nearest root around the page's own file, so a listed root inside a wiki that may be sent stays closed. The single realpath-aware comparison is `sameWikiRoot`, shared by the guard and by `unmatchedReadonlyWikiRoots` (the `registry-memo.ts` drift report + the `/models` card) — the pure registry builder used to re-spell it normalize-only, which warned "matches no registered wiki root" for every symlinked root while the entry it named carried `readonly: true`.
2. **In the environment, not in `.wiki-reader.json`.** `readWikiReaderConfig` degrades a missing/unreadable/malformed file to `null`; for an ontology that is right, for a write guard it means "degrade to writable", silently and invisibly to any test run against a well-formed config. The file carries cosmetics (`include`), the environment carries safety.
3. **Enforcement never reads `WikiRegistryEntry.readonly`.** That flag exists for the `/models` card only (the client half reads `readonlyWiki`, from the root); a stale memo or a registry built without the roots must not be able to open the guard.

**Registration buys THREE surfaces, not two,** which is why this switch forbids more than writes: file writes (the three seams), local reads (bounded by `DASHBOARD_HOST=127.0.0.1`) — and a set of `?wiki=`-steerable routes that spend a **model call** on page content, two of which reach the **live web** through the fact-check prompt's WebFetch/search instructions. Loopback does not bound that. Nor does bot-lessness: `resolveWikiSynthesisBot` falls through to `resolveResearchBot` for any entry with no pin and `source !== "bot"` (`bots/config.ts`), so every one of these routes resolves a bot and runs.

So each of them carries a **per-wiki prologue** (`egressRefusal` in `src/dashboard/routes/wiki-egress.ts`) placed immediately after the entry resolves and BEFORE bot resolution / the index read / the DB thread / the `/agents` run registration / the one-shot — and it keys on the **resolved ROOT, entry or no entry**: `resolveWikiRequest` returns `entry: undefined` for the `WIKI_DIR` env-override shape while the routes go on serving `resolveWikiRoot(undefined)`, so an entry-keyed refusal failed OPEN on exactly the root an operator pointed the var at — the mirror image of `readonlyRefusal`, which is a route's FIRST statement precisely because it needs no wiki:

| Route | What it would spend |
|---|---|
| `GET /api/wiki/factcheck` | claim extraction + per-claim verification — **live web** |
| `GET /api/wiki/factcheck/claim` | one re-verification — **live web** |
| `POST /api/wiki/share` | one fenced one-shot turning the page into a pasteable post |
| `POST /api/wiki/walkthrough` | one fenced, tool-less one-shot turning one section into steps and a quiz |
| `POST /api/wiki/ask/chat` | a DB thread + conversation shell seeded with page content (**all three modes**) |
| `POST /api/wiki/factcheck/integrate` | the ~90 s editor one-shot over the whole page |
| `GET /api/wiki/digest` | a `log.md` summarization one-shot — gated by nothing else, so it fires on the reader's first start-view load |
| `GET /api/wiki/ask` / `GET /api/wiki/explain` | retrieval + cited synthesis (collection-gated today; a `WIKI_EXTRA` 3rd segment lights them up) |
| `POST /api/wiki/remember` | a Haiku distill + an embedding (it writes a Postgres row, not a file — hence egress list, not write list) |
| `POST /api/wiki/atlas/draft-synthesis` | the drafting one-shot + a proposal the seam guard then refuses forever |
| `POST /api/wiki/reindex` | every page BODY shipped to huginn's embedder (collection-gated today, which is one `WIKI_EXTRA` third segment away from being untrue) |
| `GET /api/wiki/similar` | the page's title, tags and first body paragraph shipped to huginn's embedder on every page open — no model call, the highest-volume egress the reader has |

**Egress that deliberately carries NO prologue: `GET /api/wiki/find-everywhere`.** It does send data off the machine — the reader's typed free text (≤ 200 code points, ≤ 12 words) to `knowledgeApiUrl` and `claudeUsageUrl`, plus the session ids already stamped on pages to claude-usage's title lookup — and either URL may be another host (on the laptop `CLAUDE_USAGE_URL` is the mini's tailnet address). It answers over read-only roots anyway, because nothing it sends is PAGE CONTENT: the query is what the reader typed, the ids are frontmatter refs pointing back at claude-usage's own rows, and the answers are ids the route maps onto the local index. It spends no model call. A read-only root's pages therefore appear in its results like any other wiki's; the route is still admin-only (zone default-deny) and on `SIDE_EFFECTING_GETS`.

**The prologue's entry-less fallback is scoped to the requests it actually serves.** `resolveWikiRequest` answers `entry: undefined` for two unrelated shapes — the `WIKI_DIR` env override (no `?wiki=`/`?bot=` given), which the routes really do serve from `resolveWikiRoot(undefined)` and which therefore must be guarded, and an UNKNOWN name, which they serve not at all. `readonlyCandidateRoot(entry, unknownWiki)` separates them (`null` ⇒ no root ⇒ no refusal): keying on `entry === undefined` alone made a typo inherit the env root's policy, so with `WIKI_DIR` naming a read-only root `?wiki=typo` answered 403 "this wiki is read-only" about a wiki nobody asked for, and `/wiki?wiki=typo` rendered the banner + disabled Ask box to match. An unknown name keeps the preflight error each route already has. The same helper feeds the `/wiki` render flag, so page and routes cannot disagree.

`/api/wiki/digest` is the one refusal that does not use the shared `error` key: the What's-new card reads `data.error` as "generation FAILED — keep the old digest, offer a retry", and a policy refusal is not a failure, so it answers 403 with `{digest: null, readonly: true, reason}` and the card simply hides.

The **`readonlyRefusal` route guards (`route-utils.ts`) are deliberately untouched** — inverting their ordering at every site to make them per-wiki is a much larger change than the surface warrants. What covers the gardener/backlog family instead, and both halves were corrected after review:

- **`resolveBacklogBot` refuses a read-only root explicitly**, with the family's ONE shape — 403 + `readonly: true`, rendered by the shared `backlogRefusal(c, …)` rather than spelled at each of its ten call sites (a 400 reads as "your request was malformed", which is the one thing the caller cannot fix). Its `source !== "bot"` check covers a standalone read-only wiki; it does NOT cover a BOT whose own `wikiDir` is listed, and every drafting POST in that file (backlog-run, source-draft-{run,backlog,doc}, backlog-doc-delete) funnels through that one prologue.
- **`proposals/:id/approve` refuses BEFORE the draft→approved CAS.** The root-keyed `applyWikiProposal` guard is reached only AFTER it, so — measured — approve returned 403 with the row left in `approved`, where the gate offers no verb at all (reject 409s "not reviewable"): stuck forever on a refusal that changed nothing. The cheap half of the apply-target lookup (wiki name → registry root, else bot → `wikiDir`) is hoisted above the CAS for it; the failing half stays below, since it flips the row to `error`. The read and the CAS are `BacklogRouteDeps` seams precisely so a test can drive the gap between them.
- **`isGardenerWiki` excludes read-only wikis cosmetically** — a picker filter and nothing more (its three consumers are all read-side).

**Non-HTTP surfaces carry the same check**, since a scheduled run spends exactly what a route would. The one exception is the source check of a chat answer (`checkAnswerSources`, `src/answer-sources/check.ts`): it also sends the pages of a root in `WIKI_MODEL_ROOTS`, and only lines that the bot's own tool had returned in that turn. The others: `checkWikiGardener` and `checkConsolidationGardener` skip a read-only root with one `log.info` (stated explicitly rather than left to the collection check, which stops a read-only root today only by coincidence of configuration and would report a POLICY decision as a source-health ERROR), `triggerSourceDraftFromCapture` skips at the same seam its instance-flag guard uses, and `POST /api/watchers/:id/trigger` answers 403 rather than queueing a forced run that can only no-op — via `wikiDraftingTarget` (`src/watchers/wiki-drafting.ts`), which gates on the SHARED `WIKI_DRAFTING_WATCHER_TYPES` set the instance guard reads and returns `unhandled` (warn + 403, fail-closed) for a member it has no root resolver for, rather than the hardcoded pair of type names that silently answered "allow" for anything else. `wiki-linter` (report-only, no model call, no write) and `wiki-committer` (git, which both mechanisms deliberately leave open) are NOT guarded.

Diagnostics: a `WIKI_READONLY_ROOTS` entry matching no registered wiki root is warned about loudly in `registry-memo.ts` (someone edited one var and not the other) — NOT in the pure builder, which had to re-spell the root comparison and got it wrong for symlinks; the warn and the `/models` card share `unmatchedReadonlyWikiRoots`. The `/models` **Machine** card renders matched and unmatched roots as SEPARATE rows beside `MUNINN_WIKI_READONLY`, with each registered wiki tagged `read-only` — one count over both read as protection for an entry that guards nothing. The unmatched row renders in the LOUD `warn` style, not the muted `none` one that means "absent value".

### Client half

The pages inject `window.__WIKI_READONLY__` (instance) and `window.__WIKI_READONLY_WIKI__` (the OPEN wiki's per-wiki flag, from the resolved entry) and `wiki-readonly-client.ts` stamps `body.wiki-readonly` (+ `body.wiki-readonly-wiki`) + installs the capture-phase blockers `wikiReadonlyGuardPlan(instance, perWiki)` returns — one per `{type, selector}` pair.

**`click` alone was not enough for a read-only WIKI — and is exactly enough for a read-only INSTANCE, which is why the plan is computed from the flags rather than fixed.** Three egress buttons are activated from a **`mousedown`** delegate (`WIKI_READONLY_MOUSEDOWN_SELECTOR` = `#wikiExplainBtn`, `#wikiFactcheckBtn`, `#wikiFactcheckArticleBtn` — mousedown so `preventDefault` keeps the text selection alive), which fires BEFORE `click` and had already spent the call by the time the click listener ran; and two more are reachable from the **keyboard** with no pointer event at all (`WIKI_READONLY_KEYDOWN_SELECTOR` — Enter in `#wikiAskInput` and in `#wikiFollowupInput`). The keydown listener cancels only ACTIVATING keys (`wikiReadonlyKeyActivates` — Enter/Space): cancelling Tab would trap focus, and cancelling character keys buys nothing, since the activation is what spends the model call.

**Neither of those two listeners is installed for the INSTANCE flag, and that is load-bearing.** Every cancel ends in `stopImmediatePropagation()`, so an installed listener is an event taken away from the page's own delegates on the same node — and `wiki-browser.ts` owns a bubble-phase `mousedown` delegate on `document` whose fall-through dismisses the Explain button. Installing the mousedown cancel unconditionally meant a mousedown on ANY write control (➕, ✎, a gardener verb) killed that delegate and left the Explain button on screen for the rest of the session. The instance plan is therefore byte-identical to what shipped before `WIKI_READONLY_ROOTS` existed: the click cancel alone, over the write controls, which are click-activated. The per-wiki mousedown cancel is scoped to the three mousedown-ACTIVATED ids for the same reason — a write control's mousedown is nobody's business, its click is already refused. Driven through a fake DOM in `views/components/wiki-readonly-client.test.ts` (capture → bubble, asserting on the SECOND listener), because a selector assertion cannot see a listener that should not exist.

**Beyond cancelling the event, two things state the refusal before the click:** the two question inputs render `disabled` with a shared read-only placeholder (`WIKI_READONLY_DISABLED_INPUTS` — set server-side on `#wikiAskInput` and at RENDER time in `askFollowupHtml`, because that bar is repainted on every turn switch and a boot-time DOM sweep would be undone by the next paint; they are in the SELECTOR too, which is the half that survives those repaints); and the Ask rail's copy is replaced (`WIKI_READONLY_ASK_HINT`) while the "Answered by <bot> … research-bot fallback" line is dropped entirely — it describes a call this wiki can never make. There is no banner: the controls are dimmed by CSS keyed on `body.wiki-readonly-wiki`, and a blocked click shows a transient toast (`.wiki-readonly-note`, `showReadonlyNote`, hidden after 6 s) with the sentence `wikiBlockedMessageFor` picks. **And the four dialog openers are gated on the FLAG, not only on the cancelled click** (`openChatOptions`, `openArticleShare`, plus `submitChatOptions` and the share dialog's `generate`, the two statements that actually spend), so a path that never dispatches a click cannot walk into a dialog whose only outcome is a 403.

**Two selector lists, not one.** `WIKI_READONLY_BLOCKED_SELECTOR` is the write controls (unchanged); `WIKI_READONLY_EGRESS_SELECTOR` adds 📤 Share, both 🔎/✓ Fact check buttons, ✨ Explain, 💬 Discuss, Ask/New chat/follow-up/Remember, the chat-escalate bar, the claim-retry ↻ and the two Enter-submitting inputs. A read-only WIKI installs the union; a read-only INSTANCE installs only the first — folding the egress ids into the shared list would dim Share and Fact check on the mini, where the server serves both happily. The sentence differs for the same reason: `WIKI_READONLY_WIKI_MESSAGE` must not claim `MUNINN_WIKI_READONLY=1` on a host that writes every other wiki. `wikiBlockedSelectorFor`/`wikiBlockedMessageFor` are pure and unit-tested; neither flag ⇒ empty selector ⇒ no listener installed at all. Deliberately not a per-render `disabled` sweep — the gardener strip and the answer pane replace their innerHTML on every poll/SSE event, so any state written into a button is gone by the next paint; a body class is a selector and survives. The blocked list uses the SAME attributes the real delegated handlers key on, so the two cannot drift.

`isBlockedByReadonly` capability-tests `target.closest` before calling it, and **fails SOFT** — it never throws. `e.target` is only *usually* an Element (a click dispatched at `document`, a synthetic event, a text node), and a capture-phase listener that THROWS never reaches its `preventDefault`, so a TypeError there let clicks through on *every* blocked control on the page. Returning `false` for a non-Element loses nothing blockable: a non-Element cannot match a selector, so it was never a mutation control.

**`WIKI_READONLY_BLOCKED_SELECTOR`'s deliberate absences,** each for its own reason: `[data-action="reject"]` (a DB status flip that mutates no wiki — the server leaves it unguarded too); the inspector's `data-inspect-bucket` filters and its `close`/`more` controls (reads and pagination — only its `bulk-dismiss` verb writes); and `[data-backlog-action="cancel"]`, which is the confirm PANEL's close button (not the drain's `cancel-run`) — blocking it would strand the panel open with no way to dismiss it. Everything else behind a guarded route is listed, including `confirm` (the panel opener: every action inside it is refused, so it is a dead end here).

Which instance is which is readable on `/models` (the **Machine** card: hostname, `SCHEDULER_ENABLED`, `MUNINN_WIKI_READONLY`, the resolved `WIKI_READONLY_ROOTS`, bots, registered wikis — each tagged `read-only` where it applies — and whether this instance owns writes) — the profile is env-only, so it is shown rather than implied. The write-owner row's copy is conditional for the same reason: "this instance writes wiki pages" stops being true the moment `WIKI_READONLY_ROOTS` names one, so it becomes "…except the read-only roots below". It is also stated once at boot (`src/index.ts`) when the flag is ON.

Three accuracy rules the card follows, each closing a way it could lie: the readonly row reads `isWikiReadonly()` — the SAME function the seams enforce with, never the env one level below it; a registry that THREW renders as **unknown**, not `none` (`machine.wikisKnown`, detail in `errors[]`), since "no wikis" makes a readonly instance look harmless; and `machine.bots` carries `{name, polling}` rather than bare names, because `discoverAllBots` lists every folder while the process only starts the token-carrying ones — typically none of them on the mini. The payload publishes no wiki `root` (absolute on-disk paths on a reader-facing API, rendered nowhere).

**Test hermeticity:** the mini's `.env` carries the flag, and Bun auto-loads `.env` for `bun test` too — 45 pre-existing wiki/gardener write tests failed there because the seams read it through their default. `bunfig.toml`'s `[test] preload` runs `src/test/preload.ts`, which clears `MUNINN_WIKI_READONLY` for tests only. The flag's own tests never relied on the env (they drive `__setWikiReadonlyForTest`), so nothing is lost. **Run the suite from the repo root on a flag-bearing host:** that preload path is resolved against the CWD (not against `bunfig.toml`) and an unresolvable bunfig preload is ignored silently, so `cd src/wiki && bun test ./page-write.test.ts` reintroduces the exact 9 failures the preload exists to prevent — from a subdirectory, pass it yourself (`bun test --preload ../test/preload.ts …`).

## Bucket mirror (`bucket-mirror.ts`, `WIKI_BUCKET_MIRRORS`)

A read-only wiki fed from a GCS bucket instead of a working tree, for a pod with
no git checkout. Each entry polls the bucket's JSON API, downloads objects whose
`generation` changed, deletes files whose objects are gone, and rebuilds the
index under the REGISTRY's spelling of the root (the store caches by that
string). With a prefix, the reader config is the object
`<prefix>/.wiki-reader.json`. Three hidden objects are admitted, all at the
root: that reader config, an areas map `.work-map.json` (P6a of plan
muninn-fag-wiki-areas; a nested one is refused as a hidden segment), and the
`.quiz/` quiz bank (P4 of plan muninn-fag-quiz): `.quiz/<name>.md` one level
deep, lowercase `.md` only, at the page byte cap. `.quiz/sub/x.md` is refused as
deeper than one level, `.quiz/x.json` and `.quiz/x.MD` as not ending in
lowercase `.md`, and `a/.quiz/x.md` as a hidden segment. The on-disk rebuild
after a restart walks into `.quiz/` itself (no folder below it) and no other
dot directory, so a bank file left from an earlier run is adopted and deleted
once the bucket drops it.
The wiki scan skips dot folders, so a bank file is never a page. The deploy registers the root in `WIKI_EXTRA` and
`WIKI_READONLY_ROOTS`; without both the entry is refused.

Invariants:

- **It deletes only manifest files** — paths it wrote or adopted under its own
  marker — only regular files, never through a symlinked directory. A manifest
  entry whose file is gone from disk is forgotten at the start of the next poll,
  so a still-listed object is downloaded again.
- **Aliases are decided by the filesystem.** APFS folds names further than
  lowercase+NFC (`ass.md`/`aß.md`, `aσ.md`/`aς.md`, `aﬁ.md`/`afi.md` are one
  file there), so a delete whose file has the same `dev:ino` as a kept name is
  only forgotten, never unlinked, and a new name that lands on a kept name's file
  is resolved in favour of the code-unit-smallest name (warned). The
  lowercase+NFC fold remains as the cheap filter before any download.
- **A skipped object loses its local copy.** An object that is listed but
  skipped (listed size over the cap, a collision loser) is treated as absent,
  so its old copy is deleted. NOT covered (follow-up): an object whose listed
  size is under the cap but whose body is over it (a `gcloud storage cp -Z`
  upload) fails the download and keeps the old copy; the publish script never
  produces one.
- **A failed or empty listing never mass-deletes.** A failed list throws before
  any write. The guard counts pages only (`.md`, `.mdx`, `.html` outside a
  hidden segment): a listing that would delete every mirrored page and lists
  no page is refused with a warn naming the page count, and the copy kept,
  whatever data file, `.quiz/` file or root hidden file it keeps, adds or
  updates. A full rename (every old page dropped, new pages listed) runs. A
  manifest with no page (data files or the `.quiz/` bank only) falls back to
  the whole manifest: a listing that would delete every file and write none is
  refused. It catches only TOTAL deletion; a listing that drops most pages
  still runs.
- **Purging a mirror**: remove every object from the bucket, then start a new
  pod (a fresh `emptyDir`); on a laptop, stop muninn, delete the root, start it.
  Never delete the root's dotfiles under a running process: without the
  `.bucket-mirror` marker the entry stops.
- **The root is re-verified before every poll's writes and deletes**: a plain
  directory (not a symlink), the realpath `prepare()` claimed, the marker still
  there. Otherwise the entry stops with a warn. A lock no longer holding this
  process's pid (a stale-lock reclaim race lost to another process) is not
  terminal: the entry lets go and claims the root again on a later poll.
- **The token goes only to the real host.** A `WIKI_BUCKET_MIRROR_GCS_BASE`
  other than `https://storage.googleapis.com` gets no Authorization header.
- **Bucket ownership can be pinned.** Bucket names are global, so another
  project can create a name first. With `WIKI_BUCKET_MIRROR_PROJECT_NUMBER` set,
  `GET /storage/v1/b/<bucket>?fields=projectNumber` must answer that number
  before anything is listed — on the first poll, then at most hourly, and after
  any failed poll. A mismatch warns with both numbers and backs off; it is not
  terminal. Unset against the real host, boot warns once.
- **One writer per root**: `.bucket-mirror.lock`, created `O_EXCL` with the
  owner's pid, released on every exit (refusal, `stop()`, a throw after the lock
  was taken). A live holder makes the entry wait and retry; a dead pid, or this
  process's own pid with no mirror here holding it (a container restart keeps the
  `emptyDir` and repeats pid 1), is reclaimed. The marker names the source
  (`gs://bucket/prefix`), and a root marked for another source is refused, as are
  two entries whose realpath-resolved roots are equal or nested.
- **Not in the wiki write queue**: the mirror is the root's only writer (the
  lock), and the root is read-only to everything else (`WIKI_READONLY_ROOTS`).
- **Bounded reads**: downloads ask for `Accept-Encoding: identity` and stream
  through `readBoundedBytes` with a 2 MB cap (`MAX_OBJECT_BYTES`) for a page and
  1 MB (`MAX_DATA_OBJECT_BYTES` = `PAGE_FILE_MAX_BYTES`, the most the reader
  serves) for a data file, the listed size checked against the same cap
  (`maxObjectBytesFor`); a list page is
  capped at 8 MB, an error body at 64 KB; a listing over 2000 objects is refused
  whole.
- **Names**: pages (`.md .mdx .html`), data files (`.csv .sql .yaml .yml` and
  the five archify suffixes, read by `pageFileExtension`, never a bare `.json`;
  `PAGE_FILE_KIND_EXTENSIONS` — any such object in the bucket, whether a page
  names it or not; same lifecycle as a page: downloaded on a new generation,
  deleted when gone from the listing; the page index lists only pages), the
  root `.wiki-reader.json` and `.work-map.json`, and the root `.quiz/<name>.md`;
  refused are `.`/`..`/empty segments, backslashes, C0/C1 controls, U+2028/2029,
  bidi overrides, any other hidden segment and segments over 211 bytes (255
  minus the 44-byte temp-file affix). Every name in a log line is JSON-escaped.
- **Page dates** are the object's `updated` time, set as the file's mtime.

A failed poll backs off, doubling, capped at the larger of the interval and
5 min. `stop()` aborts the in-flight poll and releases the lock.

**Health** (`bucket-mirror-status.ts`, architecture review 2026-10 finding 32):
each mirror reports `starting`, `ok`, `degraded` (the poll listed the bucket
but a download, the index rebuild or the mass-delete guard left the copy
behind), `failing` (the listing or the ownership check throws) or `refused`,
with the time of the last poll that brought every object in. `/api/wiki/pages`
carries it as `mirror` on a mirrored root only while it is not `ok`, so a
healthy listing is unchanged; the reader shows one rail line under the felles
chip (`views/components/wiki-mirror-status.ts`). The line paints from every
listing that reaches `receivePages` and is not stale, through its `onMirror`
hook, so a listing held back under an open page or unchanged since the last one
still updates it. A fetch that fails, or a response that does not parse,
carries no `pages` array, or carries an `error` with no pages, stops in
`handlePagesResponse` before `receivePages` and leaves the line as it was; a 1-minute tick redraws its age between listings. Both come from
`installMirrorStatus` (the reader passes its clock and timer). Only the health
message is a live region (`role="status"`, written only when it changes); the
age sits beside it, so the minute tick does not re-announce the line. The wiring
is pinned by `wiki-mirror-status.test.ts` and the last case of
`e2e/wiki-bucket-mirror.spec.ts`. Counts and a timestamp only:
no object name, path or error text. The backoff is unchanged: a degraded poll
still counts as a poll that answered.

Acceptance: `bucket-mirror.test.ts`, `bucket-mirror-hardening.test.ts`,
`bucket-mirror-round2.test.ts`, `store-mirror-contract.test.ts` and
`e2e/wiki-bucket-mirror.spec.ts`. The round-2 file branches on a filesystem
probe; run it with `TMPDIR` on a case-sensitive volume for the Linux half.

## Repo sync loop (`src/sync/`, `SYNC_REPOS`, `POST /api/sync/run`)

Two machines (laptop + Mac mini) edit the same repos — mimir, huginn-jarvis (a wiki
nested in a bigger repo), the skills repo, muninn itself — and converge ONLY through
GitHub. The loop is one endpoint driven by two triggers: a 15-minute launchd `curl`
and the `/models` **Repo sync** card's Sync now / Sync all buttons.

**The loop's own contract — locking, deferral semantics, the quiet period, the
non-obvious git rules — lives in `src/sync/CLAUDE.md`, stated once.** Config surface
+ mode semantics: the `SYNC_REPOS` row in the repo `CLAUDE.md`. Route contract: the
`sync-routes.ts` row in `src/dashboard/CLAUDE.md`. What matters from the WIKI side:

- **It joins this directory's two queues, in a pinned order** — the commit queue
  (`runExclusiveQueued`, now exported from `commit.ts`) FIRST, the per-wiki write
  queue (`runWikiWriteExclusive`) SECOND — for a short, entirely local section
  (status → path-scoped add/commit → rebase). Network I/O is outside both, so a hung
  push can park the sync but never a page write. The deadlock invariant that makes
  that order safe is the one stated in `queue.ts` + `src/gardener/CLAUDE.md`: every
  current writer keeps its commit tail OUTSIDE its write section. A `plain`-mode
  entry over a repo CONTAINING a registered wiki takes that wiki's write lock too —
  its rebase rewrites the wiki's working tree.
- **Git timeouts are network-verb only**, at `GIT_NETWORK_TIMEOUT_MS` (60s), and a
  timed call runs in its own process group so the kill reaches the transport. Local
  verbs stay untimed deliberately — a killed `add`/`commit` leaves `.git/index.lock`
  behind, which the sync's own pre-flight escalates to a human. One exception:
  `src/sync/coverage.ts` times its read-only local reads (5 s) on roots no
  `SYNC_REPOS` entry covers; they take no `index.lock`, so a kill wedges nothing.
- **Every `git status` in `commit.ts` runs `--no-optional-locks`** — a plain status
  opportunistically rewrites `.git/index` (measured), i.e. takes `index.lock`, from
  unlocked read paths that race the loop's own locked `git add`.
- **It commits wiki pages behind a 5-minute quiet period**, with the deletion-hold
  and rename-pair rules, over `listDirtyEntries`/`parsePorcelainZWithStatus`
  (`--porcelain -z -uall`, both flags load-bearing for the same reasons the sweeper
  documents). The denylist is UNTRACKED-only: a tracked denied path stays dirty and
  would refuse the rebase every tick.
- **Post-sync it refreshes the reader cache** (`getWikiIndex({root, refresh: true})`)
  for a wiki whose HEAD moved — including a head that moved during the push retry's
  second rebase — else the 5-minute TTL keeps a pulled page invisible. Then a
  CONDITIONAL, silent huginn reindex through the SHARED `buildReindexResponse` +
  `postCollectionUpdate` (`src/wiki/reindex.ts`), so huginn's CAS 409 reads as
  `already-running` rather than a failure.
- **Sweeper subsumption:** `checkWikiCommitter` stands down for a repo a `wiki`-mode
  entry covers only on EVIDENCE — a tick that got THROUGH its LOCAL (commit) section
  without failing in it within ~26h (`syncSubsumesSweeper`) — plus the one `blocked`
  case, which subsumes regardless of freshness because a sweep would commit the
  half-finished merge; the sweeper also runs the loop's tree check
  (`treeOperationBlock`) itself on every tick, since the ledger is in memory and
  a restart empties it (F37). Every other
  state falls through once the evidence is stale. Configuration alone used to stand it
  down forever; so did a tick that errored at the fetch having committed nothing; and
  so did one that reached `git commit` and failed there (a broken signing key, a
  refusing hook) — all three the 2026-07-23 page-loss shape with a new cause. The rule
  exactly as implemented: an `error`, `transient` or `blocked` outcome from BEFORE or
  INSIDE the local section stamps no evidence — but one from AFTER it (a failed push,
  the no-upstream `blocked`) DOES stamp, because the local commit path genuinely
  worked and the sweeper could add nothing the loop did not already commit (except a
  failure INSIDE the push retry's second local section, which stamps nothing). Two
  residuals, accepted: (a) a loop whose PUSH has failed for days keeps subsuming and
  the daily warn stays silent (the `/models` Repo sync card is red with a FRESH "last
  commit pass" — the diagnosis is the push, not the commit); (b) a repeating hard
  `deferred` with nothing in-subtree dirty stamps evidence without ever invoking `git
  commit`, so a broken signing key is undetected in that state until in-subtree dirt
  appears. The warn is separate from the stand-down: no
  commit pass in ~26h always warns, subsumed or not. Marked `ok`, not `skipped`.
- **`log.md merge=union`:** mimir declares it and a fixture test asserts both
  machines' entries survive a rebase. A wiki that does NOT declare it gets a standing
  card warning (`git check-attr merge -- <wiki>/log.md`, memoized per repo) — the
  conflict it prevents is one whose correct resolution is always "keep both".

## Auto-commit (`commit.ts`, `wikiAutoCommit`)

Per-bot `wikiAutoCommit` config: `{ push?: boolean, catalogKinds?: string[] }`. After a gardener apply / source-drafter write / fact-check "Add to article" append / fact-check "Integrate into article" apply, muninn stages exactly the touched files and commits them (message `[gardener] apply: <page>` / `[source-drafter] draft: <page>` / `[fact-check] annotate: <page>` / `[fact-check] integrate: <page>`), on the wiki repo's **default branch only** (a feature-branch checkout is left for the sweeper), then pushes that branch to its upstream, unless another branch has been checked out before the push starts: the commit then goes with the next push.

- **`push`** defaults ON for any repo with a remote+upstream (never creates one); `{ "push": false }` commits locally without pushing.
- **`catalogKinds`** — which page kinds get a `- [[Title]] — …` index.md catalog line when applied (default `["concept"]`; jarvis sets `["concept", "source"]` so source pages are cataloged under `## Sources`). **Entities are never cataloged** regardless of this list (their index is split People/Organizations/Products, not derivable).

**While git waits for a person** (a rebase, merge, cherry-pick, revert or bisect in progress, unmerged paths anywhere in the repo, or a stale `index.lock`; `conflictBlock`; the sync loop and the daily sweeper have their own `treeOperationBlock`) nothing is staged: `git add` would mark the conflict as resolved, and after a conflicted `git stash pop` the commit would land. Two checks: `writeWikiPage` (only when the write commits), a gardener apply, a group settle and an undo ask `wikiGitBlock` inside the write section and refuse before the page changes (`locked` with `git: true`, `collision`, `busy`), and `commitInner` asks again and answers `git-operation` with the reason in `detail`. The question belongs inside the write section: the sync loop holds that queue through its own rebase, so outside it that rebase reads as a person's. A young `index.lock` alone refuses nothing: the commit waits for it (`gitWhenFree`) and looks at the tree and then the branch again before every `git add` and the `git commit`, because the holder can be making a conflict or switching branch. A commit that stops there leaves what it had staged in the index, and a switch carries that along. A conflict or a switch between that look and git taking the lock (some milliseconds) is not seen. A writer with no such check (the work map) writes its files, and its commit is reported as not landed.

All commit failures are non-fatal (warn, never block the write). Never runs clean/checkout/restore/reset. Catalog code: `catalogPage`/`buildIndexEntry` in `src/gardener/wire.ts`. The `wiki-committer` daily watcher backstops the per-write commit seam by sweeping uncommitted wiki-subtree changes on the default branch.


<!-- moved out of the root CLAUDE.md by /doctor on 2026-09-08 -->

## `WIKI_DIR` — the full entry from the root `CLAUDE.md` env table

Explicit override for the bare `/wiki` root. Per-bot `wikiDir` and `?wiki=`/`?bot=` still take precedence.

## `MUNINN_WIKI_READONLY` — the full entry from the root `CLAUDE.md` env table

Set to `1` on a SECOND muninn instance (e.g. the Mac mini) to forbid programmatic wiki **page content** writes: the three content seams (`writeWikiPage`, `applyWikiProposal`, `writePlanQueue`) return `forbidden` and the gardener/fact-check/atlas mutation routes 403. An INSTANCE switch — the per-wiki sibling is `WIKI_READONLY_ROOTS` below, and the two are independent. Deliberately does NOT gate git — `commitWikiChange` still commits/pushes, so the repo-sync loop keeps working. `SCHEDULER_ENABLED=false` is not a substitute: it gates the runner only, and every dashboard route stays registered. Surfaced on `/models` (Machine card).

## `WIKI_EXTRA` — the full entry from the root `CLAUDE.md` env table

Comma-separated `name=path[=coll1+coll2][=botpin]` pairs registering **standalone** wikis (owned by no bot) in the `/wiki` picker — e.g. `notes=/abs/path,team-wiki=../team-wiki=team-wiki`. A root muninn should only READ (e.g. `memory=~/.claude/projects`) must ALSO be listed in `WIKI_READONLY_ROOTS`: registration alone makes it writable and model-reachable over HTTP. A wiki root muninn does not own the layout of can scope its own scan with an `include` glob list in `.wiki-reader.json`.

## `WIKI_READONLY_ROOTS` — the full entry from the root `CLAUDE.md` env table

Comma-separated wiki **ROOTS** (same `~`/relative/absolute dialect as `WIKI_EXTRA`, resolved through the same `resolveConfiguredPath`) that this instance may only READ — however many other wikis it owns. Keyed on the resolved root, not the registry name, because every enforcement point already holds the root: the three content seams refuse before opening anything, and a **per-wiki prologue** on every `?wiki=`-steerable EGRESS route (`/api/wiki/{digest,ask,explain,factcheck,factcheck/claim,share,remember,ask/chat,factcheck/integrate,atlas/draft-synthesis,reindex,similar}`) 403s before any model call, DB thread seed or `/agents` run registration. One model call is allowed: the source check of a chat answer, on a root also in `WIKI_MODEL_ROOTS` (below). Registration buys three surfaces, not two — file writes, local reads, and routes that spend a model call on page content, two of which reach the **live web** via the fact-check prompt's WebFetch/search instructions; `DASHBOARD_HOST=127.0.0.1` bounds only the second. An entry matching no registered wiki fails **closed for itself** (it names a root nothing writes) and is warned about loudly. Unknown roots are writable, so the mechanism is inert until used. **Matching is root-EXACT, not prefix** (normalized + realpath-aware, so a symlinked or differently-cased spelling of the same directory matches, but a wiki registered at a SUBDIRECTORY of a listed root is NOT covered — list each root you mean). One read path deliberately stays outside it: `src/wiki/ingest-backlog.ts`'s `collectWikiRefs` sweep walks **every** `.md` under the root without honouring `.wiki-reader.json`'s `include` — harmless today because it is reached only through bot-wiki gardener routes, which a read-only root now refuses. Surfaced on `/models` (Machine card) and injected into the reader as `__WIKI_READONLY_WIKI__`, which dims + blocks the write AND egress affordances. Set on this laptop for `~/.claude/projects` — Claude Code's own auto-memory, loaded into a session's context at start, so an HTTP write there edits the developer's instructions.

**Model-allowed read-only roots (`WIKI_MODEL_ROOTS`).** A read-only root listed in `WIKI_MODEL_ROOTS` is one whose pages a bot's own search tool (an external MCP server the bot runs, not muninn) may send to a model. It opens one thing in muninn: the source check of a chat answer (`src/answer-sources/`) sends the lines that tool returned to the bot's own model once more, for a bot with `answerSources` in its `config.json`. The texts for readers name both uses in one sentence that also holds with the setting off. Otherwise it changes only what users are told: no other code reads it to allow anything, so every refusal of a read-only root still holds on such a root. The bot's tool (muninn-nais `build/wiki-sok-kjerne.ts`, `rotGodkjent`) serves a root only when its plain `path.resolve` equals an entry of both lists after plain `path.resolve`: no `~` expansion, relative entries against its own cwd, no symlinks. muninn decides the same way: an entry is accepted only when it is absolute and `path.resolve`s to an absolute `WIKI_READONLY_ROOTS` entry, and `isModelWikiRoot(root)` (`readonly.ts`) is true only when the served root is absolute and `path.resolve`s to an accepted entry (and `isReadonlyWikiRoot(root)` holds). `readonly-roots.test.ts` pins the agreement against a copy of `rotGodkjent`. Any other entry is refused with its reason (`~`, relative, or not in `WIKI_READONLY_ROOTS` as the same absolute path): warned at boot (`src/index.ts`) and shown as «Model roots refused» on `/models`. An accepted entry no registered wiki is served at (spelled the same way) is warned at registry build (`registry-memo.ts`, `unmatchedModelWikiRoots`) and shown as «Model roots unmatched». What it switches: `wikiNoEgressReason(name, root)` returns `WIKI_MODEL_ROOT_REASON` on all six egress refusals; `/wiki` injects `__WIKI_MODEL_ALLOWED__` and renders `WIKI_MODEL_ASK_HINT` / `WIKI_MODEL_INPUT_PLACEHOLDER`, and the guard's toast is `WIKI_MODEL_WIKI_MESSAGE`; /chat's thread read carries `modelAllowed`, which picks `CHAT_WIKI_CLOSED_MODEL_TEXT`; the Machine card's rows come from `modelRoots` / `readonlyRootsClosed`, which `models-overview.ts` splits with `isModelWikiRoot` on each matched root's served wiki roots (a root serving both kinds is on both rows). `scripts/wiki-stale.ts` reads either refusal sentence as «readonly wiki» (`READONLY_WIKI_REFUSAL`). A Discuss send the reader refuses itself (`wikiDiscussRefusedMessage`) says that the question was not sent, and why, in words of its own; one the route refuses gives the route's, because the page's flags are then old.

## Discuss handoff (`discuss-locate.ts`)

mimir plan muninn-wiki-discuss, P1. «Ask Claude Code» in the reader copies a prompt for Claude Code: the page's absolute path, the passage's own line range, the passage, the question (last) and, for a page with `plan_status` in a plan-card root, the card command (`planCardTargetFor`, `src/wiki/plan-card.ts`: `PLAN_CARD_BIN` when it names an absolute path, else `~/.claude/skills/plan-card/plan-card.ts`; a relative `PLAN_CARD_BIN` falls back to the skill's script too). No model call, no child process. A wiki opts in with `"discuss": {"handoff": true}` in `.wiki-reader.json` (`parseDiscussReaderConfig`; a bad value warns and reads as off). The page payload's `reader.discussHandoff` is true only where the route is registered (the tool half, so never under `MUNINN_PROFILE=nais`), on an opted-in wiki, for an admin, because the route answers an absolute path. The route (`POST /api/wiki/discuss/handoff`) refuses in order: 403 not admin, 415 not JSON, 413 a body over `HANDOFF_BODY_MAX`, 400 a malformed body or a field past its bound, the page ladder, 404 `reason: "off"`. A blank `selection` is a 400, never a whole-page prompt. It logs one `info` per handoff with the wiki, the page, how the passage was found and the prompt's length, never the question, the passage or its context.

- **The one outcome that must hold: the prompt never states a line range that is not the passage's own.** `found: "exact"` is the only result whose range the prompt states as the passage's (`passageWhere`); `section` says «not placed exactly: <why>» and names the heading's section and every match's line; `none` says «not placed» with no range, and the pack carries no section (`section: null`). Never the head of the page. A section is named only when it is known to hold the passage: exactly one heading in the source has the text the client sent, and when the selection has matches, at least one starts inside that section. A heading text that repeats (38 of 990 real pages have one) names none, so it is `none` with every match's line. A heading inside a `<Diagram>` or `<Embed>` body is no heading to `pageHeadings` (the reader shows none of it): not a section boundary and never the named section; the collapse and `pageHeadings` share one hidden-body rule (`hiddenBodyLines`).
- **The context chooses the match, whether the source holds one or several.** The client sends, beside the selection, the text it reads just before and just after it (`before`, `after`: up to `DISCUSS_CONTEXT_KEY_CHARS` = 160 key characters each, reader additions left out, `atStart`/`atEnd` when it reached the article's edge). `locatePassage` compares, for every match of the selection in the collapsed source, the nearest `CONTEXT_NEAR_CHARS` = 48 key characters on each side (`sideState`, five states; `discuss-locate.test.ts` pins them by example in 51 rows, a sample and not every combination of client length band, client edge, source length against client length, source edge and where the first difference falls). A side disagrees at the first position where a character differs, where the source runs out before the client's text (the client read text where the source holds none), or where the client reached the article's edge and the source goes on; the client's edge counts for a window only when its whole text fits in it. `full`: no disagreement and at least `CONTEXT_FULL_MIN` = 12 characters sent, or both at the page's edge; `agrees`: no disagreement, 1–11 characters; `open`: nothing sent and not at the edge; `partial`: the first disagreement at `CONTEXT_PARTIAL_MIN` = 8 or later; `contradicted`: nearer. So a side whose source runs out is never `full` or `open`, in the near check or the far one: before this rule it counted as agreement, and a copy at the page's top or end won over the true one (a paragraph repeated in an untitled `<Fold>`, a `<Checklist>` item repeated with ✓/✗). A match is accepted only when both sides are full (`contextAccepts`): a side that is `partial`, `agrees` or `open` is not enough, whether the source holds one match or several. One accepted match is `exact`. Several: the one whose far context (all 160) agrees in full on both sides, when it is the only one; else `section`, `ambiguous`. None: `section`, `no-agreement`. A request with empty context gets an exact line only when it sets an edge flag and the match sits at that same edge of the page: empty is then the full context on that side.
- **Why that rule, measured** (2026-11-18, the reviewers' marker-checked sweep over 206 real pages, one selection per row, ground truth from a marker inserted at the returned raw offset and found at the selection's start and end in the re-rendered article): 2,825 selections, 0 placed wrong; of the 2,627 up to 1,500 characters, 2,588 exact (98.5%), 37 to the section, 2 with no range. 887 selections that start in reader-added text all went to the section or no range. The first build: 2,576 exact of 2,687 and 20 confident wrong in 3,241. A wrong match needs its own neighbours to agree with what the client read for 12+ key characters on both sides, while the true place does not. Reader chrome next to the selection that the collapse does not hold makes the true place disagree; then nothing is accepted and it falls back, unless another copy has that chrome's words in the source beside it (the labels fixed below; an unknown addition still can). The one shape text alone cannot tell apart, two copies whose neighbours are the same for the whole 160 characters (or a reordered list whose items swap places verbatim), is ambiguous or handled in the client (authored order for reordered lists).
- **Both sides, not one** (round 2, 2026-11-18). The rule above first accepted a match with one side full and neither contradicted. When the reader showed text beside the true copy that the collapse did not hold (an untitled Fold's «Details» label, also when a Fold summary follows it, or a callout's «Note»; the context leaves these labels out since P1b, below, and keeps the summary, which is the file's), the true copy was refused, and a copy whose neighbours agree in full on one side and only partly on the other (first difference at 8 key characters or later) was the only one accepted, so it got an exact line that was not the passage's. Measured on the same harness (209 real pages, 3,082 selections, marker-checked): the both-sides rule placed 0 wrong; of the 2,896 selections up to 1,500 characters, 2,886 exact, 8 to the section, 2 with no range, and 2,873 of the exact ones verified by marker or substitution (99.2%; the other 13 cannot be checked: 6 span several DecisionLog items, which the reader reorders, and 7 change the render when a marker is inserted). Against the one-side rule on the same selections, 2 moved from exact to the section, both a single match with its right side `partial`. On synthetic pages built to hold each sentence in blocks the reader frames differently (11 seeds of 250 pages, 23,132 selections through the reader's whole chain; the generator's multiplier overflows a double, so seeds repeat pages and the 2,750 hold 1,833 distinct ones), the one-side rule gave 3 wrong exact lines (one each on seeds 3, 10 and 11) and the both-sides rule 0, at the cost of 13,059 exact against 17,446: those pages are made of the frames that make a side partial. Accepting one-side matches only when the source holds a single match (the alternative measured) also gave 0 wrong, with 13,708 exact there; it was not needed, since the strict rule kept 99.2% on real pages. `wiki-discuss-cases.test.ts` runs a bounded copy of the synthetic sweep (seeds 3, 10 and 16, 150 pages each, 326 distinct) and fails on any exact line that is not the selection's; under the one-side rule its three seeds fail on one and the same page.
- **Fixed (P1b, 2026-11-19): reader text beside one copy, the same words in the source beside another.** Text the reader writes where the file has none (an untitled Fold's «Details», a title-less `> [!type]` callout's type name) was in the client's context and not in the collapse, so the true copy disagreed on that side and was refused; when the page held the passage a second time with those words written in the source beside it, between the same neighbours (a `Details` line, a `### Details` heading, `Note: …`), that copy agreed in full on both sides and took the exact line (the 2026-11-18 verify pass: 84 wrong of 8,931 selections on a generator that writes such pairs). Each such addition now has a class `DISCUSS_TEXT_SKIP` names, so the context leaves it out and a selection that starts or ends in one goes to the section: `.fold-label-default` (a span inside the `<summary>`) and `.callout-title-default` (beside `callout-title`, from `upgradeObsidianCallouts`); a body-less Verdict's «Yes»/«No» (`.verdict-default`); a resolved Callout's ✓, date and the « · » before its title (`.callout-resolved-mark`, `.callout-resolved-date`, `.callout-resolved-sep`; the title is the file's); an AnnotatedCode's file name (`.annotated-code-file`); a FactCheck's counts (`.fc-count`, the toolbar's clone included); a DeltaTable's «Two runs are needed» note and its warning lines (`.dt-note`, `.dt-warning`), and a DeltaTable built from its `src` CSV, whole (`.dt-file`); a Diagram's or Steps' text form from its file (`.dgm-text`); a `<Lane>` outside `<NextMoves>`'s who/since line (`.lane-plain-head`, reader only). A title or Verdict word the author wrote stays in the context. No locator change. `wiki-discuss-cases.test.ts` holds label-pair pages, reader copy first and written copy first, for every addition except `.dt-file`, `.dgm-text` and `.lane-plain-head`, which only the parity test pins. On real pages (2026-11-19, through `readerArticle`, `discussContext` and `locatePassage`): the huginn-jarvis wiki's 40 title-less callouts outside code, on 34 pages, each selected right after its label, went from 0 exact (39 to the section, 1 none) to 40 exact on the passage's own line; mimir has no untitled Fold or title-less callout outside code. The parity fixture holds a row for every `COMPONENT_SPEC` component (a test checks that); its in-order assertion (every piece `discussTextParts` keeps starts where the previous one ended in the collapse) names any addition in the fixture that the skip list misses.
- **Known gaps after P1b.** Text the reader MOVES rather than adds is not handled by the skip list: a `blocked` lane in an «Oppfølging» block renders after the other lanes (`renderedLaneOrder`, `src/web/web-format.ts`), and Question cards are spliced into an «Oppfølging» block ahead of where they are written; a selection there can get the exact line of a written copy with the same neighbours. Both were on main before P1b (a P1 follow-up). Server-side: an Obsidian callout nested in a list item shows `[!note]` in the reader while the collapse drops it, and a DeltaTable overflow row's dropped cell is in the file and not in the render.
- **Tiers.** The whole selection; when it is not found and is longer than `LOCATE_EDGE_CHARS` (80) key characters, its first 80 with its last 80 after them within `2 × length + 200` (each pair a candidate, scored like a whole match; a start without an end is a miss). The whole selection is located however long (up to `HANDOFF_SELECTION_MAX`, 20,000, the client's, the route's and the pack's one bound); the prompt cuts the quote, with a visible mark, never the range.
- **What the client marks** (`edge`): `added` when the selection starts or ends in reader-added text, `reordered` when it spans lanes the reader reordered. Both go to the section, even with one agreeing match.
- **The key** (`locate-key.ts`, shared with the client) drops whitespace and `` * _ ` ~ | # < > \ : - + `` and lowercases, on both sides. A bullet, quote marker, heading `#`, table pipe or emphasis then needs no stripping; a numbered marker does, on exactly the lines where the reader's own parser starts a list item (`readerListLines`: `parseBlocks` on the body, item lines from `listItemLines`). The reader's rule is not CommonMark's and not a line pattern: `1)` is never a marker, a column-0 `N.` opens a list under prose whatever its number, an indented `N.` under prose is text, under an item's text only `1.` opens a child list (any number after a blank line), one marker per line, and a bare `2.` with nothing after it is text. The same walk drops a checklist row's `[x]`/`[ ]` (a `<Checklist>`'s first list, a `<RunChecklist>`'s step lists, the task list of a `<Lane>` directly in a `<NextMoves>`, and the lists under their rows; a Lane elsewhere shows `[x]` as text) and a dated `<Timeline>` item's `—`/`–` separator, which the reader shows as ✓/✗ and not at all.
- **The collapse is the reader's reading, measured, not CommonMark's.** The reader shows HTML entities, backslash escapes and HTML comments as written, hides an Obsidian callout's `[!type]`, shows a body-less `<FileRef path=… />`'s path, a Fold's `title` then its `summary` and a Callout's `title`, and draws a `<Diagram>` or frames an `<Embed>` without showing a word of its body (dropped whole). A block component's tag is markup only where the reader's own parser takes it (`readerTagLines`, mirroring `tryParseComponent`): the trimmed line matches `COMPONENT_OPEN_RE` (double-quoted attributes only, the whole tag on one line), and it self-closes where allowed, or closes on its own line, or has a matching `</Name>` line (same-name nesting counted). A bare attribute (`open`), a single-quoted value, a tag over several lines or an unclosed opener shows as text, and so it is text in the collapse. Fence openers and closers are dropped, a mermaid fence's body too; a CRLF line's `\r` is white space (`pageHeadings` reads `## C#` as «C#»: a closing `#` run needs white space before it).
- **The parity test reads the article after every step the reader runs on it** (`src/dashboard/views/wiki-boot/wiki-discuss-parity.test.ts`), because a selection is made on that article; the end-to-end cases are `wiki-discuss-cases.test.ts` beside it. Both build the article with one helper, `readerArticle` in `discuss-reader-article.ts`, whose `READER_CHAIN` lists `fetchAndRenderPage`'s steps in its order: all run (the network stubbed: every request 404, the answer list empty) except `enhanceMermaid` (a CDN script happy-dom does not run; the fence and the SVG are both skipped), `mountAnswerExport` (outside the article) and `revealHashTarget` (only opens folds). A new step there joins the helper. Both tests install happy-dom's globals, hence the own-process directory. A new component that shows an attribute, or a new reader addition, gets a form in the parity table and a place in the fixture, and a class in `DISCUSS_TEXT_SKIP` when the reader adds text the source does not hold (the Query explorer's `.qx-bar` is one), or in `DISCUSS_TEXT_HIDDEN` when it stands where the source has markup the collapse drops (`.check-mark`, `.rc-num`); the `discuss-reading` CSS rule is built from `DISCUSS_TEXT_HIDDEN`, so the two cannot drift.
- **The pack** (`buildContextPack`) holds the whole passage, the section it sits in, masked (`packMask`: frontmatter and block-component tag lines blank, line for line; code and fact wrappers kept) and cut at 12,000 characters with a marked cut, the heading list with line ranges and the heading trail. A passage not placed carries no section. P1's prompt reads none of the section text; P2b's agent will.

- **The wiki agent (P2b: `discuss-agent.ts`, `POST /api/wiki/discuss`, `wiki_discuss_turns`).** A wiki with `.wiki-agent.md` at its root gets the agent; without one the route answers 404 `no-agent` and the reader keeps today's Discuss. The route (`src/dashboard/routes/wiki-discuss.ts`) runs ONE one-shot per turn through `executeOneShot`, never the chat pipeline: no persona, memory or goal block, no extractor. Driver: `scripts/wiki-discuss.ts` (`--url` a running muninn, or `--in-process` with `--memories`).
- **The rules file is prose only.** `readWikiAgentRules` reads it per turn, refuses a symlink and a file over `WIKI_AGENT_RULES_MAX_BYTES` (16 KiB; refused, never cut) and puts it in the system prompt inside `<wiki_rules>`. No guard, tool or surface reads it.
- **The surface is the route's, by the owning bot's connector type** (`resolveWikiSynthesisBot`, then `discussSurfaceKind`): claude-cli and claude-sdk get `{ readSearch }` over the wiki's snapshot plus one code snapshot per repo in reach; copilot-sdk gets `{ mcpTools: COPILOT_DISCUSS_TOOLS }` (knowledge `search_knowledge`, yggdrasil's six listing and graph tools; `get_document` left out), plus research's `wiki_grep`/`wiki_read`/`wiki_history` when `copilotDiscussReach` finds research in the bot's `.mcp.json`, none of the three in its `excludedTools`, and this process's research server serving them for the bot (`servesWikiTools`). Any other connector is 422 `connector` in the preflight, and `toolSurfaceBlocker` runs on a probe surface before any snapshot or row exists.
- **Repos in reach** (`reposInReach`): the page's `repos:`, else its listing `project`; a name is in reach only when `.wiki-reader.json` `discuss.repos` lists it AND `DECISION_TRIAGE_REPO_ROOTS` finds a checkout (`findRepo`). A missing or unparsable config puts none in reach. A name equal to the wiki's own origin basename is the wiki itself. Every miss is written into the pack as «not in reach on this wiki»; no snapshot is built for it.
- **The pack names snapshot paths, never live ones**: the page file is `<wiki snapshot>/<relPath>`, and the card's live root is rewritten to the snapshot's (`cardForSnapshot`). The section text carries the file's line numbers.
- **The card** is plan-card's output (`runPlanCard`, moved to `src/wiki/plan-card-run.ts` so the route needs no route import), built once per discussion: an earlier turn's stored `card` on the same page hash is reused.
- **A turn outlives its reader.** The row is inserted `running` before the stream; nothing in the turn reads the request's abort signal and every stream write is guarded, so a closed tab still ends in `done`/`error`/`timeout` with `reader_left = true`. The timeout is `DISCUSS_TURN_TIMEOUT_MS` (5 min), not the bot's, and bounds only the model call. A failed turn stores the text and tool calls it streamed; a done one, the result's. Liveness is the row's `heartbeat_at`, touched every `DISCUSS_HEARTBEAT_MS` (15 s) from insert to end, never `created_at`: the snapshots and the card before the model are unbounded. A `running` row whose heartbeat is older than `DISCUSS_STALE_RUNNING_MS` (3 min) is a dead process, closed `abandoned` by the next start on its discussion (in the insert's transaction) and by `startDiscussTurnSweep` (boot, then every minute; `src/index.ts`). Both then tell /chat (`publishAbandonedTurns`, `src/chat/wiki-mirror.ts`), so an open page shows the turn's stored message with no reload; left out are a turn this process still runs, since it ends itself, a turn whose end the page was already shown, and one whose thread has a later question already told. Left open: a page that read the «(unfinished)» row before a turn of a slept process came back keeps it until the page is reloaded or the thread is opened again, because the answer comes under the id of a message that is already drawn.
- **The proposed edit** is read from the answer's last fenced block holding `"edits"` with `parseEditList` and stored in `proposed_edit` (`overLimit` when more than one). P2b applies nothing; P4 does.
- **Discuss v2: wiki threads (PR 3, `discuss-engine.ts`, migration 094).** The preflight and the turn moved out of the route into `src/wiki/discuss-engine.ts` (features layer, beside the other model-calling wiki agents), which both entry points call: the reader's cards (`POST /api/wiki/discuss`; the pane's Discuss tab until P6) and /chat's send for a `threads.kind = 'wiki'` thread (`src/chat/wiki-mirror.ts`). The engine never imports chat state: each route passes a mirror factory. A turn runs on the page's live wiki thread (one per user, bot and page; `getOrCreateWikiThread`, never active) whose id is the discussion id, so the ledger stays the prompt's history; it stores two `messages` rows (`source 'wiki'`, `platform 'web'`): the question with one quoted selection line, and the answer with its edit block replaced by `STORED_EDIT_MARKER` (`stripProposedEdit`), «(unfinished)» and the reason, as the reader's sentence, when it did not end done (the abandoned sweep writes that one too). The thread is created only after every refusal; a given `discussionId` must be a live wiki thread of the same page, user and bot (an old one-shot id is refused, so it stays read-only). The user is the body's `userId` (refused unless `loadChatConfig(bot)` lists it), else `bot_default_user`, else 422 `no-user` with the user list. /chat turns are Explore turns on the wiki's pinned bot: `body.connector` and the thread's `connector_id` are never read, and `updateThreadConnector`/`createThread`/`switchThread` refuse a wiki thread. A rules file marks its Edit-only part with a `<!-- discuss:edit -->` line where it starts and a `<!-- /discuss:edit -->` line where it ends (D8): `rulesForMode` drops start-through-end in Explore and only the two marker lines in Edit, by a plain line scan (a line is a marker when its trimmed text equals one exactly; no markdown reading, so a marker inside a code fence counts). Pairs that do not alternate start, end (a start with no end, an end with no start, a nested start) send the file whole in both modes and log one warning naming the line; a file with no marker is sent whole. It replaced a heading-based marker read through marked's lexer, whose two fix rounds each added a defect (a 16 KiB file of short Setext headings cost ~5 s per turn, deep `>` nesting overflowed the stack). ⚠️ `processMessage` throws on a wiki thread (`getThreadKind`, its own module so threads.ts mocks cannot break it): nothing may run one through the chat pipeline.
- **Apply (P4: `discuss-apply.ts`, `POST /api/wiki/discuss/apply`).** The client sends a turn id, never old and new text: `{turnId, preview: true}` answers the diff, the `checkPageText` findings the edit adds (per check and message, so moved lines do not count), the base hash and a hash of what was shown; `{turnId, baseHash, previewHash}` writes. `resolveDiscussEdit` reads the stored edit again with `parseEditList`, takes exactly one, resolves it with `applyEdits` over `matchMaskBody` on the page with fact wrappers stripped (`stripFactWrappersWithMap`) and maps the range back to the file; it splices into the FILE text and never writes the stripped view. Refused with a `code`: a zone (`frontmatter`, `fence`, `fact-check-block`, `component-tag`, named by finding the old text inside one), `ambiguous`, `not-found`, `fact-wrapper` (the range inside a wrapper, across its tag, or longer in the file than in the stripped view), `fact-tag` (the old text quotes `<Fact` or `<FactCheck` outside its own code spans), and an edit that touches or changes the page's markup. The markup is `pageMarkup` (`discuss-apply.ts`): `markdownMarkup` (`src/format/markdown-ast.ts`) plus every fact-check sentinel, in code too (the reader drops a sentinel line, but `findExclusionZones` reads a pair as the fact check's block). `markdownMarkup` reads fences, tags and code spans as the reader renders them (block context is not read yet: a list marker before a self-closing tag, table cells, text inside `[[…]]`): the frontmatter block, every fence line the reader renders (`readerFences`: backticks, at most 3 spaces of indent, closed; a `~~~` pair, ```` ``` ```` lines indented 4 spaces or a tab, and an unclosed opener are prose, so tags between them are tokens), and every known component's tag outside frontmatter, those fences and inline code spans, in the parser's attribute grammar, so a multi-line opener is one token and a quoted `>` stays inside it. Each tag also records where it stands, which decides whether the reader renders it: `lead` (only white space before it on its line: a block tag must start its line), `rest` (only white space after it: a multi-line opener owns its line) and `gap` (`inline` when no line break lies since the previous tag: an inline component's tags must share a line). A tag the reader prints as text is still a token, so an edit that makes it live changes a token. The token lists are read on the page before the edit and on the page with the edit made. A range that overlaps a token is refused (`component-tag`, `fence`, `frontmatter`, `fact-check-block`, or `fact-tag` for a Fact tag); otherwise the two lists must be equal, where each tag stands included, a token after the range shifted by the edit's change in length, or the edit is refused by the first token that differs in the edited page: `new-fence`, `new-frontmatter`, `fact-check-block`, `fact-tag` or `new-markup`. So a fence line or tag the new text builds with the page's own characters counts, as do a tag a removed backtick takes out of a code span, a line joined onto a block tag, a list or quote marker in front of one, prose added beside one on its line and a line break inside an inline component. A blank line before a block tag is not compared: the reader renders the tag either way. The class check in `discuss-apply.test.ts` holds this to the reader: it renders generated pages with `renderWikiHtml`, checks every tag the reader renders live has a token and every line the guard reads as fenced code is code in the reader, and checks that each generated edit the guard lets through leaves the reader's markup skeleton (the `pre` and classed elements) as it was. A `<Name>` that is no component (`<Y`, `<Factory>`, `<SPEC>`) and a code span the new text adds are prose. Markup changes go to Claude Code. An edit whose result is the page as it is is refused too (`no-change`), so nothing is written, logged or committed and the turn is not claimed. On the collapsed tier the matched range holds none of the old text's edge white space, so the range is first widened over the edge white space the old text spells where the page holds it, CRLF read as one line break: an old text with a blank line (`\n\n`) never matches a CRLF page exactly, so without this a CRLF page refused a blank line's removal that an LF page applies. On an LF page the widening changes what is written too: edge white space the new text drops is removed (a paragraph merged into the one before or after), as the exact tier writes the same edit. Edge white space the page does not hold is dropped from the new text as much as from the old (a break the new text adds beyond the old one's stays), and an edit that changes nothing but such white space is refused as `edge-space`, not `no-change`. Without the drop, an old text with trailing white space whose new text kept it added an extra break. An exact old text starting with a line break can match the LF half of a CRLF pair (`\nB.` on `A.\r\n\r\nB.`); the range then takes the CR. The edge white space the new text keeps as it is (the common prefix and suffix within the range's edge white space, `keptEdges`) is then left out of the range, so the range holds only white space the edit removes or changes, and a line break the page's markup owns stays out of it when the new text keeps it: the frontmatter block's last, a fence line's CR on a CRLF page. Edge white space left in the range that the markup owns (`edgeMarkup`: the frontmatter block, a fence line or a line holding a fact-check sentinel, each with its line break and indent) is a markup change, refused `new-frontmatter`, `new-fence` or `fact-check-block` before the guard runs: the old text's words matched outside the zone, so it is never named as an old text inside one, and an exact match that takes a sentinel line's break is refused as the collapsed match on the CRLF copy is (the guard alone reads the sentinel, not its line). The guard then runs on that range with the text that replaces it. The class check (widening) in `discuss-apply.test.ts` holds this over what precedes or follows the range × the old text's edge white space × what the new text does with it × tier × LF/CRLF: an edit that applies writes what the old text asked as the page holds it, the CRLF copy the same with CRLF endings, and a refusal names a markup change the reader shows. The new text's line breaks take the ending of the line the range sits on (the first line break at or after its start, else the last before it), not the page's: a mixed-ending page keeps each paragraph's own. A page with CR-only line endings is not handled (its multi-line new text is written with LF). A leading BOM is kept (the route reads with `ignoreBOM`, since `Bun.file().text()` drops it); the preview's `pageChangedSinceTurn` hashes the page with the BOM dropped, as the discuss route stored the turn's hash, while the base hash and the write's CAS keep it. The route copies Done's sequence (read-only instance and root, base hash, preview hash, Gardener-held, `writeWikiPage` with the dirty-page `proceed`, `log.md` kind `update`, commit after, index rebuilt after the commit) with the scope «a `.wiki-agent.md` the agent accepts»; it also refuses a turn that did not end `done`, one with a newer turn in its discussion (`superseded`), and one already applied. Applied is recorded as `proposed_edit.appliedAt` (`markDiscussEditApplied`, no migration), beside `handed_over_at` for the use count; since Discuss v3 P3 the claim also merges the plan's `after`, `beforeCtx` and `afterCtx` beside it (`DiscussEditPlace`), where the card finds the new text after a reload, and `releaseDiscussEditClaim` removes all four. That conditional update is the claim: it runs inside the write section (the `proceed` after the dirty check), before the write, so one turn's edit is written at most once even when its new text still holds its old text and a second tab previews it again while the first Apply commits; a claim that fails answers 409 `applied`, and a write that does not happen gives the claim back (`releaseDiscussEditClaim`, only the stamp it set). A wiki no bot owns pushes on Apply, as Done does: `scripts/discuss-apply-scratch.ts` runs Apply on a copy of a real wiki with its remotes removed.
- **The payload key and the hand-over (P3; the reader's tab, removed in Discuss v3 P6, now the cards).** The page payload's `reader.discussAgent` (`readerPayload`, `src/wiki/render.ts`) is true where the discuss route is registered (the tool half), the viewer is admin and `readWikiAgentRules` reads a `.wiki-agent.md` at the wiki root that the route would accept (state `ok`: a symlink, a file over 16 KiB or an unreadable one is false, since the route answers those 503 `rules-unreadable` / 422 `rules-too-large`; read only for such a viewer); it needs no `discuss.handoff`. The route's 404 `no-agent` and its two rules refusals stay, for a file removed or changed after the page loaded, and the reader words each one (`discussRefusalMessage`). «Continue in Claude Code» is `POST /api/wiki/discuss/continue` `{turnId}` (same file, same admin and JSON gate, the turn's wiki's egress prologue, 409 on a running turn): it answers `renderContinuePrompt` (`discuss-prompt.ts`: the page path and every turn up to the one handed over, oldest answers dropped first past `CONTINUE_PROMPT_MAX`; a turn whose `page_hash` differs from the live page's sha256, or whose page is gone, gets no line numbers and says the page has changed since, because its stored lines were placed on the older text) and sets `handed_over_at` (migration 091, `markDiscussTurnHandedOver`: the first hand-over's moment, kept). The reader half is in `src/dashboard/reference/notes.md` (Discuss turns and the page card).

## Discuss who answers (`discuss-engine.ts`)

Discuss v3 P1: the reader names the bot, model, connector and user a Discuss turn will run on before any turn (the selection bar's «Runs as» line, the who box, a card's head).

- **The payload field.** The per-page JSON route computes `reader.discussWho` (`discussWhoHere`, `discuss-engine.ts`: bot, origin, connector, planned model) where `agentRulesOk` holds (tools registered, admin, `.wiki-agent.md` readable), null on a read-only root (the turn is refused 403 there; `askBot` likewise names no bot), and passes it into `readerPayload`, which stays pure (bot config sits a layer above `render.ts`) and sends it only with `discussAgent`. The bot follows the thread read's rule (`resolveDiscussBot`: a pinned wiki runs on its pin or on nothing), not `askBot`'s: on a wiki pinned to a missing bot the field is null while the shell's Ask line still falls back. The model is `discussPlannedModel` (`bot.model ?? config.claudeModel`, else null), the same function the engine's `turn` frame uses, so the tooltip and the turn's first frame cannot disagree (`askBot` keeps its own `CLAUDE_MODEL || "sonnet"`).
- **The light read.** `GET /api/wiki/discuss/thread?who=1`: after the same page, bot and `resolveUser` checks as the full read, it answers `userId`, `userName`, `userChoosable`, `users`, `thread` (`{ id }` of the live thread, or null), `bot` and (Discuss v3 P5) `messages`, the live thread's messages each joined to its turn as the full read sends them (`turnOnFirstMessage`; read through `DiscussThreadStore.messages`, default `listThreadMessagesWithTurns`), with no closed list or one-shot turns: the reader's Explained tab and ✨ marks need the turns on every page open, in one request. Both reads, the trace read and the engine's `turn` frame also send `userPostable`: whether the engine would take that `userId` if a request posted it (`discussUserPostable` in `discuss-engine.ts`, the one helper all four use, over `resolveUser`'s own chat-user list whatever `MUNINN_AUTH` hides from `users`, which stays `[]` on an authenticating instance). The client's `userListed` is that boolean for that exact id and nothing else: rounds 1–2 derived it on the client (from `users`, from holding the thread, from a send answered as the user) and missed a case each round, the last one an authenticating instance where `users` is empty, so a chat user holding the thread was never posted and a send went out as a moved default user (409). The `turn` frame carries `userName` too, so the view's name follows the user the turn ran as. A default user who is not listed has `userName` null and `userPostable` false: the reader names it by id and never posts it.
- **The memo.** Both run on every page navigation, so both resolve the bot through `resolveDiscussBotHere` (the thread read only when `deps.bots` is not injected): one discovery per wiki entry, kept until `wikiSynthesisInputsKey()` (`src/bots/config.ts`) changes, a key built by `readdir` and `stat` alone from the bots root, each bot folder, each `config.json`, each stamped by ctime in nanoseconds and size, and the `RESEARCH_BOT`/`SUMMARIZER_BOT` override and env. ctime, not mtime: it moves on every content write, chmod and utimes, so a permission-only change or a write with its old mtime restored (`touch -r`, `cp -p`, a tar extract) is seen; nanoseconds, because Bun's `ctimeMs` is a whole millisecond (fix round 2 batch 2, pinned in `discuss-bot-memo.test.ts`). The key reads no config.json, so no discovery warn fires; `resolveBotsDir`/`readBotsDirEntries` may warn once per value on a bad `MUNINN_BOTS_DIR`. Without it each navigation walked every bot folder, parsed each config.json (with its unknown-key warns) and, on a wiki pinned to a missing bot, logged the resolver's warn. A bot config edit shows on the next navigation; a turn and Ask still discover afresh.
- **A card's head (R6).** An inline turn card names the id its own POST carried (`DiscussTurnView.sentUser`, recorded when the send starts), placed named when a read knows that id's name; a POST that carried no id (the engine's default user runs it) reserves «…» and is filled once from its `turn` frame's user, never from «Runs as»: a read that lands while the POST is in flight may name a default user who moved after the engine took the turn (fix round 3). It says «not sent» when the route refused its POST, and keeps the nameless line when its turn ended or left the discussion before naming a user. A pick afterwards (the who box, which closes turn cards; the Discuss tab's picker, which left them open, went with the tab in P6) never names its user in an older card (fix round 2 batch 2).

## Discuss follow-up (`discuss-engine.ts`, migration 095)

Discuss v3 P2 (mimir plan muninn-wiki-discuss-v3, D9/D12): a reader card's follow-ups. The reader half is `src/dashboard/reference/notes.md` (Selection menu, «Follow up»).

- **Three columns on `wiki_discuss_turns`** (migration 095, `ADD COLUMN IF NOT EXISTS`, the same in `db/init.sql`; null on older rows, no backfill): `origin_turn_id` (a follow-up's card's first turn, `ON DELETE SET NULL`), `passage` (any turn with a selection and no origin, a card's first turn, or before P6 a tab «Ask here» turn: `DiscussStoredPassage`, the reader's `before`/`after`/`heading`/edge flags plus the DOM-order `held` passage) and `sent_from` (`card`, `chat`, `tab`, `trace`, checked). The table's older `card` column is the prompt's context card and has nothing to do with the reader's cards.
- **The body** (`parseDiscussBody`): `originTurnId` (a uuid, else 400), `sentFrom` (`card` or `tab` only: 400 for anything else, null when absent, as a reader tab opened before the restart sends none) and `held` (`{before, after, at, passage?}`; sides at most `HANDOFF_CONTEXT_MAX`, `at` a finite number ≥ 0, `passage` at most `HANDOFF_SELECTION_MAX`; refused on a trace, on a follow-up and without a selection). The route's bound is `DISCUSS_BODY_MAX` (256 KiB, two selections at four bytes a character with room for the rest); the handoff route keeps `HANDOFF_BODY_MAX`.
- **Where `sent_from` comes from.** Never from the engine's own reading of the body: each entry point passes `DiscussRequest.sentFrom`. The reader's route (`POST /api/wiki/discuss`) writes `trace` for a key's turn whatever the body says, else the body's `card`/`tab` (the reader sends only `card` since P6; the route still takes `tab`); /chat's entry (`runWikiThreadTurnFromChat`) writes `chat`, on a trace thread too, since it counts where the reader typed.
- **The origin check (D9)** runs in the preflight after the thread is resolved and checked (unknown, other page, closed, other user, other bot come first), before `busy`: the origin must be a turn of the thread this turn runs on (`store.list(thread.id)`) with its own `originTurnId` null AND a stored `passage` (and selection) (D12). That is a card's first turn, and also a tab «Ask here» turn, since `storedPassageFor` stores a passage on any turn with a selection and no origin. It leaves out a whole-page tab question, a /chat or trace turn, an older row and a follow-up whose origin was deleted (`ON DELETE SET NULL` clears its origin, but it stored no passage). The follow-up's `selection` must then be the origin's, compared with white space dropped as the reader's `compact` does; a missing one does not match. Anything else, no thread yet included, is a 409 `origin` (the mismatched selection has its own error text, same reason; the reader's `discussRefusalMessage` has no `origin` case, so it shows the generic «The turn could not start: <error> (409).»), plain JSON before the stream. Grouping by passage text is rejected. Route tests «a whole-page tab turn …», «a /chat turn …», «a follow-up whose selection is not its origin's …».
- **The stored passage (`storedPassageFor`)** is written only on a turn with a selection and no origin. The held passage's text is kept only when it differs from `selection` with white space ignored: the held text reads in DOM order and `selection` in authored order, and they part on a selection across DecisionLog items shown newest first. The two sets of sides have different readers: `held` goes to the reader's `findSamePassage` (DOM order), `before`/`after` to `findPassage` (authored order) and, above all, back into a follow-up's body, so the locator finds the same copy in the source: a follow-up sends its card's stored context, never a live selection (route test «a POST that names an origin and the stored passage … locates the second copy»).
- **The `turn` frame** carries `originTurnId` and `sentFrom`; the thread read's rows carry `originTurnId`, `passage` and `sentFrom` through `mapRow`.

## Fag quiz

Plan muninn-fag-quiz, P1 and P2: `src/wiki/quiz/`, `GET /api/wiki/quiz`, the verdict POST, the export and its confirm (`dashboard/routes/wiki-quiz.ts`). A bank is a directory of `.md` files named per wiki by `WIKI_QUIZ_BANKS`; each question is one fenced `quiz` block of YAML (`bank.ts` documents the fields). `read.ts` reads an entry only when its name passes the mirror's own `validateMirrorRelPath(".quiz/" + name)` (lowercase `.md`, no dot file, no backslash or control character, a name of at most 211 bytes) and it is a regular file at the top of the directory of at most 1 MB (the mirror's cap is 2 MiB). Any other entry (`x.MD`, a name the mirror refuses, a symlink, a folder, a dot file, an over-cap or unreadable file) is a problem, an error in `quiz-lint` and a `skipped` count in the GET, never a silent drop; the mirror's own `.<name>.bmtmp-<uuid>` temp file is skipped without one, and only a name ending in a real UUID counts as one. A missing directory is `loading` only while the wiki has no pages (the mirror's first poll); after that it is an empty bank, because the mirror prunes an emptied `.quiz/`. The publisher uploads every file under its NFC name, so a `rests_on` path that is not NFC is an error, and each segment is matched case-exactly against the NFC form of the directory's entries: an NFD-named file on the laptop is found by its NFC spelling, as on the pod, and a case-only spelling is missing on both. `evaluate.ts` decides Øv: `confirmed.hash` equals the current hash, no `objection:` on it and no stored `fag` objection (P2), the `rests_on` quote still occurs in a published page (`concepts/`, `entities/`, `analyses/`, no `Lint …`), and the question is not `fag_decides`. The GET filters on the server: no group gets the Øv set; a member of any answer group gets every question in Kontroll, whatever its `audience`, plus Øv (D12; only `fag` rows confirm or block, D8). `scripts/quiz-lint.ts <bank> <wiki root>` checks a bank: errors exit 1, warnings do not.

- ⚠️ The bank lives beside the wiki, never in it. Every model reader is scoped to the wiki root (huginn's nav-wiki collections, `wiki_grep`, the Discuss snapshot's `git ls-files`), and `leak.test.ts` pins that with a canary. A bank moved inside the root reaches all three. `quizBankPlacementProblem` (`placement.ts`) refuses a bank at or under any registered root, through every `rootForms` spelling, except under a dot-folder directly below a root named in `WIKI_BUCKET_MIRRORS` (the pod's `<mirror>/.quiz`, whose only writer is the mirror). On a laptop root a `.quiz/` is inside a git-tracked wiki: the Discuss snapshot (`git ls-files -co`), `wiki-committer` and repo sync all pick it up, so it is refused. The check runs in four places: the GET checks per request and answers `error`, boot warns, and `quiz-lint`/`preview:role --quiz-bank` refuse it. `placement.ts` loads under Node (no `registry.ts`), because `preview-role.ts` imports it and Playwright specs import that.
- A `quiz` block opens only at the top level. `parseBankFile` follows CommonMark fences (backticks or tildes; a fence of N closes on the same character, N or more; an outer fence never closed runs to the end of the file and is a problem), not `readerFencedLines`, so a `quiz` example inside a ````markdown fence in a bank README is text.
- `skipped` (blocks the bank could not read) goes to a group member only; the server leaves it out for everyone else.
- ⚠️ The YAML is parsed with the failsafe schema: every scalar is a string. A hash such as `1234e56789012345` would otherwise parse as a float and never match. A flag is the word `true`/`false`.
- The hash (`quizHash`, 16 hex) is over D5's normal form of what Øv shows: question, options with notes and key, explanation, the Confluence note, the sources and the `rests_on` quote, plus the `audience` (P2: a question moved from `fag` to `utvikler` must not keep a `fag` confirmation); not the page path, the code note, `confirmed:`, `objection:` or `picks:`. Changing what goes in moves every stored confirmation. A hash in `confirmed:`, `objection:` or `picks:` is read lowercased, and the verdict POST lowercases the one it is sent.
- P2, verdicts (`wiki_quiz_verdicts`, migration 096): `POST /api/wiki/quiz/verdict` stores one row per author, question and hash; a re-save replaces it (same id, `revision` + 1, `exported_at` cleared), and a re-save equal to the stored row writes nothing. The route refuses a viewer in no answer group; a member of any group may judge any question (D12); an ordinary question takes a verdict and no option, a «fag must decide» question an option stored with the verdict `usikker`, or (P8b, D17) the verdict `usikker` with no option, a row the D9 pick count skips. The comment goes through `WIKI_ANSWER_SCANNER`; on `nais` with none, a comment is a 503 `comments_not_stored` and the client saves the verdict alone; a set scanner that fails is a 503 `scanner_unavailable`, an error with nothing saved. The view's save protocol is one state table (PR #986, «Class check, save protocol»). A role user's saves are capped at twice the bank's question count per 10 minutes. The GET hides a question from Øv when a `fag` member's `feil`/`bred` is stored on its current hash (status `objection`), and fails rather than show Øv when those rows cannot be read. `fag` membership is read from the CURRENT `WIKI_ANSWER_GROUPS` against the row's stored NAV ident.
- P2, the export: `GET /api/wiki/quiz/export?wiki=` (admin) lists the unexported rows grouped by bank file and question with each row's id and revision, marks a question that meets D8 in this export, counts «fag must decide» picks per option (distinct `fag` authors on the current hash, D9), and states the instance (`MUNINN_PROFILE`, `NAIS_APP_NAME`, `NAIS_CLUSTER_NAME`) in its header; a `json` fence carries the same for the script. `POST /api/wiki/quiz/export/confirm {wiki, rows}` marks the listed `[id, revision]` pairs, so a row re-saved since stays in the next export. Take the confirm only after the updated bank is published: an exported row falls under the 30-day window.
- P2, `scripts/quiz-confirm.ts <export> <bank dir> [--dry-run]` applies D8/D9 (`src/wiki/quiz/confirm.ts`): it refuses a non-pod export for a bank that resolves to `huginn-nav/quiz`, counts `fag` rows on the TARGET bank's current hash only, writes or clears `confirmed:`, writes `objection:`, merges `picks:` (counts per export, never summed) and writes no key: it reports a key ready (two authors agree, none differs) or a conflict for Rune. Every edited file is parsed again and must read back, or nothing is written.
- The retention sweep covers `wiki_quiz_verdicts` on the answers' two windows, in the same hourly run (`runQuizVerdictRetentionSweep`).
- ⚠️ The verdict controls are not in `WIKI_READONLY_BLOCKED_SELECTOR`: on the pod the fag wiki is a read-only root under the read slice, which HIDES that list (`WIKI_READ_SLICE_HIDDEN_SELECTOR`), and the route writes a DB row, which no read-only switch refuses. `wiki-quiz.test.ts` pins it.
- D5's normaliser (`normalise.ts`) flattens every wikilink as huginn-nav's `lenketekst` does, strips emphasis and folds white space. `lenketekst-table.json` is generated from the Python by `scripts/quiz-lenketekst-table.py` and pinned by `normalise.test.ts`; regenerate it with `--write` when huginn-nav's flattening changes, and run `--check` there before a publish.
