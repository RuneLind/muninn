/// <reference lib="dom" />
/** Browser entrypoint of `/search/slides`. What comes from the server goes in as text, never as HTML. */
import type { SlideCard, SlideSearchAnswer } from "./slide-search-answer.ts";

const PAGE = 48;
/** The route gives no more than this. */
const MOST = 200;
const WAIT_MS = 110;
/** A pause this long ends a search: the next one gets its own step in the browser's history. */
const PAUSE_MS = 1_500;

const KINDS = [["", "All"], ["numbers", "With figures"], ["text", "Text"], ["code", "Code"], ["screen", "Screen recordings"]] as const;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = byId<HTMLInputElement>("q");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

const amount = (n: number, what: string) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`;
const two = (n: number) => String(n).padStart(2, "0");
const clock = (s: number) => (s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`);
const day = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const categoryName = (category: string) => (category === "ai" ? "AI" : category.charAt(0).toUpperCase() + category.slice(1));

const fromAddress = () => {
  const params = new URLSearchParams(location.search);
  return { q: params.get("q") ?? "", kind: params.get("kind") ?? "", cat: params.get("cat") ?? "" };
};
let search = fromAddress();
let shown = PAGE;
let asked = 0;
let newStep = false;

function paramsOf(values: Record<string, string>): string {
  const params = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
  return params.size > 0 ? `?${params}` : "";
}

/** The question goes along to the search in the documents. */
function linkDocuments(): void {
  const q = search.q.trim();
  const href = `/search${paramsOf({ q })}`;
  byId<HTMLAnchorElement>("otherSearch").href = href;
  const elsewhere = byId("elsewhere");
  elsewhere.hidden = !q;
  const link = elsewhere.querySelector("a")!;
  link.href = href;
  link.textContent = `Search summaries and transcripts for «${q}»`;
}

async function run(): Promise<void> {
  const mine = ++asked;
  const address = location.pathname + paramsOf(search);
  if (address !== location.pathname + location.search) {
    history[newStep ? "pushState" : "replaceState"](null, "", address);
    newStep = false;
  }
  linkDocuments();
  let answer: SlideSearchAnswer | null = null;
  try {
    const res = await fetch(`/api/slides/search${paramsOf({ ...search, n: String(shown) })}`);
    if (res.ok) answer = (await res.json()) as SlideSearchAnswer;
  } catch {
    // Said below.
  }
  // A newer search has been asked for since.
  if (mine !== asked) return;
  if (answer) show(answer);
  else byId("count").textContent = "The search did not answer. Type again to try once more.";
}

function show(answer: SlideSearchAnswer): void {
  showChips(answer);
  showCount(answer);
  byId("cards").replaceChildren(...answer.hits.map(card));
  byId("more").hidden = answer.hits.length >= answer.videos || shown >= MOST;
}

function showCount({ slides, videos, ofSlides, ofVideos, ms }: SlideSearchAnswer): void {
  const count = byId("count");
  const say = (first: string, rest: string) => count.replaceChildren(el("b", "", first), rest);
  if (ofSlides === 0) say("No slide has been read yet", "");
  else if (search.q.trim()) {
    const most = videos > MOST ? ` The best ${MOST} are shown.` : "";
    say(slides ? `${amount(slides, "slide")} in ${amount(videos, "video")}` : "No slide says that", ` · ${amount(ofSlides, "slide")} searched in ${ms < 1 ? "under 1" : Math.round(ms)} ms.${most}`);
  } else say("Newest first", ` · one from each video. ${amount(ofSlides, "slide")} in ${amount(ofVideos, "video")}.`);
}

function showChips({ kinds, categories }: SlideSearchAnswer): void {
  const chips = byId("chips");
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.chip : undefined;
  const chip = (part: "kind" | "cat", value: string, label: string, count?: number) => {
    const button = el("button", "", label);
    button.type = "button";
    button.dataset.chip = `${part}:${value}`;
    button.setAttribute("aria-pressed", String(search[part] === value));
    if (count !== undefined) button.append(" ", el("small", "", count.toLocaleString("en")));
    button.addEventListener("click", () => choose({ ...search, [part]: search[part] === value ? "" : value }));
    return button;
  };
  const chosen = search.cat && !(search.cat in categories) ? { [search.cat]: 0 } : {};
  const ofCategories = Object.entries({ ...categories, ...chosen }).sort(([, a], [, b]) => b - a);
  chips.replaceChildren(
    ...KINDS.filter(([kind]) => !kind || kinds[kind] || search.kind === kind).map(([kind, label]) => chip("kind", kind, label, kind ? (kinds[kind] ?? 0) : undefined)),
    ...(ofCategories.length > 0 ? [el("i")] : []),
    ...ofCategories.map(([category, count]) => chip("cat", category, categoryName(category), count)),
  );
  if (focused) [...chips.querySelectorAll("button")].find((button) => button.dataset.chip === focused)?.focus();
}

function choose(next: typeof search): void {
  search = next;
  shown = PAGE;
  newStep = true;
  void run();
}

function card(hit: SlideCard, i: number): HTMLElement {
  const at = clock(hit.second);
  const link = el("a", "card");
  if (/^https?:\/\//.test(hit.url)) link.href = hit.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", `${hit.title}, at ${at}`);
  const facts = [at, hit.author, hit.date && day(hit.date), hit.more && `${hit.more.toLocaleString("en")} more in this video`];
  link.append(picture(hit, at), el("b", "", hit.title));
  if (hit.line) {
    const said = el("span", "said", `«${hit.line}»`);
    said.id = `said-${i}`;
    link.setAttribute("aria-describedby", said.id);
    link.append(said);
  }
  link.append(el("span", "", facts.filter(Boolean).join(" · ")));
  return link;
}

function picture({ src, id, second, line, marks }: SlideCard, at: string): HTMLElement {
  const shot = el("div", "shot");
  const inner = el("div");
  const img = el("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = `Slide at ${at}${line ? `: ${line}` : ""}`;
  // The marks are placed on the picture, so their box takes its shape.
  img.addEventListener("load", () => {
    const shape = img.naturalWidth / img.naturalHeight / (16 / 9);
    inner.style.width = `${Math.min(1, shape) * 100}%`;
    inner.style.height = `${Math.min(1, 1 / shape) * 100}%`;
  });
  img.src = `/api/frames/${encodeURIComponent(src)}/${encodeURIComponent(id)}/${second}.jpg`;
  inner.append(img);
  for (const [left, top, width, height] of marks) {
    const mark = el("mark");
    Object.assign(mark.style, { left: `${left / 10}%`, top: `${top / 10}%`, width: `${width / 10}%`, height: `${height / 10}%` });
    inner.append(mark);
  }
  shot.append(inner);
  return shot;
}

let typing: ReturnType<typeof setTimeout> | undefined;
let pause: ReturnType<typeof setTimeout> | undefined;
field.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    search = { ...search, q: field.value };
    shown = PAGE;
    void run();
  }, WAIT_MS);
  clearTimeout(pause);
  pause = setTimeout(() => {
    newStep = true;
  }, PAUSE_MS);
});

addEventListener("popstate", () => {
  clearTimeout(typing);
  search = fromAddress();
  shown = PAGE;
  field.value = search.q;
  newStep = true;
  void run();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("input, textarea, select")) return;
  e.preventDefault();
  field.focus();
});

byId("more").addEventListener("click", async () => {
  const before = byId("cards").children.length;
  shown = Math.min(shown + PAGE, MOST);
  await run();
  (byId("cards").children[before] as HTMLElement | undefined)?.focus({ preventScroll: true });
});

field.value = search.q;
if (innerWidth > 720) field.focus();
void run().then(() => {
  newStep = true;
});
