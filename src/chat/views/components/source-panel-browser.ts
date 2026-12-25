/// <reference lib="dom" />
/**
 * The source panel: the places in the wiki that an answer rests on, and the
 * page itself beside the answer. Browser entrypoint; the chat page's script
 * calls `makeSourcePanel` by its bare name.
 *
 * On a wide window the cards stand in the side column. Under `NARROW` that
 * column is a drawer, a pressed number opens its card under the paragraph, and
 * the page covers the chat.
 */
import type { ShownClaim, ShownMark } from "../../../answer-sources/shown.ts";
import { MAX_CHECKED_CLAIMS } from "../../../answer-sources/limits.ts";
import { MODAL_SELECTOR } from "../../../dashboard/views/components/wiki-panes.ts";
import { button, cardOf, el, keyOf, misfits, newTabLink, putUnder, sign, withoutOf, type CardHost } from "./source-panel-cards.ts";
import { cardOfClaim, headingOf, markName, panelAnswer, placeKey, type PanelAnswer, type SourceCard } from "./source-panel-model.ts";
import { FIELDS, pageFrame, type PageOutcome } from "./source-panel-page.ts";
import { SOURCE_PANEL_NARROW } from "./source-panel-styles.ts";
import { PANEL_TEXTS, type PanelLanguage } from "./source-panel-texts.ts";

/** One answer's check, as `source-checks.ts` keeps it. */
interface Check {
  reason?: string;
  marks?: ShownMark[];
  claims?: ShownClaim[];
  at: number;
  /** The state the answer was drawn with. */
  shown?: "running" | "done" | "failed" | "left-out" | "none";
}

interface Host {
  language: PanelLanguage;
  /** Role `user`: the sources have the side column to themselves. */
  alone: boolean;
  chat: HTMLElement;
  checks: Map<string, Check>;
  /** Whether the answers of the open thread are checked. */
  checksAnswers: () => boolean;
  /** Turns the side column to the sources. */
  showTab: () => void;
}

export function makeSourcePanel(host: Host) {
  const t = PANEL_TEXTS[host.language];
  const { chat, checks } = host;
  const layout = document.querySelector<HTMLElement>(".sim-layout")!;
  const list = document.getElementById("inspectorSources")!;
  const side = list.closest<HTMLElement>(".sim-inspector")!;
  const narrow = typeof matchMedia === "function" ? matchMedia(SOURCE_PANEL_NARROW) : null;
  const isNarrow = () => !!narrow?.matches;

  /** The answer the reader chose, by pressing one of its marks. */
  let chosen: string | null = null;
  /** The mark whose card is open. */
  let pressed: { id: string; index: number } | null = null;
  let inline: HTMLElement | null = null;
  let drawn = "";
  let open: SourceCard | null = null;
  /** What opened the page: closing it goes back there. */
  let openedBy: "card" | "number" = "card";
  let refused = false;
  /** How far down the side column was when the page came over it. */
  let sideAt = 0;
  /** What was learnt of a place when its page was opened. A load that failed says nothing of it. */
  const learnt = new Map<string, "shown" | "changed" | "gone">();
  const placeOf = (card: SourceCard) => placeKey(card.place);

  // ── The page beside the answer ──
  const back = button("src-back", "", () => closePage());
  const head = el("div", "src-over-where");
  const line = el("p", "src-over-line");
  line.setAttribute("role", "status");
  const strip = el("div", "src-over-says");
  const tab = el("span", "");
  const holder = el("div", "src-over-page");
  const over = el("section", "src-over", el("div", "src-over-head", back, head, tab), strip, line, holder);
  over.hidden = true;
  side.append(over);
  const lastOfHead = () => tab.querySelector("a") ?? back;
  const frame = pageFrame(holder, () => lastOfHead().focus({ preventScroll: true }));
  over.addEventListener("keydown", (e) => {
    const at = e.target as HTMLElement;
    if (e.key === "Tab" && !e.shiftKey && at === lastOfHead() && frame.enter(at)) e.preventDefault();
  });

  const said = (outcome: PageOutcome | undefined) =>
    outcome === "changed" ? t.changed : outcome === "gone" ? t.gone : outcome === "failed" ? t.notNow : "";

  const cardHost: CardHost = {
    t,
    note: (card) => (refused ? t.refused : said(learnt.get(placeOf(card)))),
    refused: () => refused,
    open: (card) => openPage(card, "card"),
  };

  function openPage(card: SourceCard, by: typeof openedBy): void {
    const id = current()?.dataset.msgId ?? pressed?.id;
    if (refused || !id) return;
    openedBy = by;
    const kept = pressed?.id === id && card.claims.some((c) => c.index === pressed!.index);
    // The card counts as pressed: its own number is lit, also under the paragraph on a narrow window.
    if (!kept) pressed = { id, index: card.claims[0]!.index };
    chosen = id;
    const { title } = card.place;
    const heading = headingOf(card.place);
    if (!open) sideAt = side.scrollTop;
    keepMark(() => {
      open = card;
      back.textContent = `← ${isNarrow() ? t.backToAnswer : t.allSources}`;
      head.replaceChildren(sign(card.kind, card.no), el("b", "", title), heading ? el("small", "", heading) : "");
      strip.replaceChildren(...misfits(card, t));
      tab.replaceChildren(newTabLink(card, t, "src-tab"));
      line.textContent = t.opening;
      over.setAttribute("aria-label", title);
      over.hidden = false;
      coverPage();
      light();
    });
    back.focus({ preventScroll: true });
    frame.show(card.place, title, (outcome) => {
      line.textContent = said(outcome);
      if (outcome === "failed") return;
      if (outcome !== "refused") return void learnt.set(placeOf(card), outcome);
      // Every page comes from the same server: no other one will open either.
      refused = true;
      closePage(true);
    });
  }

  /** The layout, and what cannot be reached while the page covers the chat. */
  function coverPage(): void {
    const covers = !!open && isNarrow();
    layout.classList.toggle("page-in", !!open);
    if (covers) {
      over.setAttribute("role", "dialog");
      over.setAttribute("aria-modal", "true");
    } else {
      over.removeAttribute("role");
      over.removeAttribute("aria-modal");
    }
    const outside = [...document.body.children, ...layout.children, ...side.children].filter((n) => n !== layout && n !== side && n !== over);
    for (const node of outside) if (!/^(?:SCRIPT|STYLE)$/.test(node.tagName)) (node as HTMLElement).inert = covers;
    if (open) back.textContent = `← ${isNarrow() ? t.backToAnswer : t.allSources}`;
  }

  // ── Where the focus goes ──
  // Only when what goes away has it: to what opened that, on the screen. Asked before the change, which drops it.

  const holds = (node: Element | null | undefined) => !!node?.contains(document.activeElement);

  function focusOn(node: HTMLElement | null | undefined): void {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  }

  function closePage(toCard = false): void {
    if (!open) return;
    const held = holds(over);
    frame.close();
    keepMark(() => {
      open = null;
      over.hidden = true;
      coverPage();
      draw(true);
      drawInline();
      side.scrollTop = sideAt;
    });
    if (!held) return;
    if (toCard) focusCard();
    else focusOn((openedBy === "card" && cardNow()?.querySelector<HTMLElement>(".src-open")) || markNow());
  }

  // ── The answers ──
  const answers = () => [...chat.querySelectorAll<HTMLElement>(".msg-bot[data-msg-id]")].filter((n) => !n.dataset.stale && !n.dataset.failure);
  const checkOf = (node: HTMLElement) => checks.get(node.dataset.msgId!);

  /** Which answer's sources the panel shows. */
  function current(): HTMLElement | undefined {
    const all = answers().filter((n) => checkOf(n)?.shown);
    if (all.every((n) => checkOf(n)!.shown === "none")) return undefined;
    return all.find((n) => n.dataset.msgId === chosen) ?? all.at(-1);
  }

  const contentOf = (check: Check): PanelAnswer | null => (check.shown === "done" ? panelAnswer(check.marks ?? [], check.claims ?? []) : null);

  function questionOf(node: HTMLElement): string {
    for (let n = node.previousElementSibling; n; n = n.previousElementSibling) {
      if (n.classList.contains("msg-user")) return n.querySelector(".msg-body")?.textContent?.trim() ?? "";
    }
    return "";
  }

  /** Draws the list again when it would say something else, and leaves it alone otherwise. */
  function draw(again = false): void {
    const node = current();
    const check = node && checkOf(node);
    const several = answers().filter((n) => (checkOf(n)?.shown ?? "none") !== "none").length > 1;
    const now = JSON.stringify([node?.dataset.msgId, check?.at, check?.shown, several, host.checksAnswers()]);
    if (now === drawn && !again) return;
    drawn = now;
    const top = el("div", "src-head", el("h3", "", t.sources));
    list.replaceChildren(top);
    if (!node || !check) {
      top.append(el("p", "src-line", host.checksAnswers() ? t.comes : t.neverHere));
      return;
    }
    const question = several && questionOf(node);
    if (question) top.append(el("p", "src-for", t.answerTo(question)));
    const content = contentOf(check);
    if (!content) {
      const why = check.reason === "other_source" ? t.otherSource : check.reason === "no_wiki_text" ? t.noWikiText : "";
      const said = check.shown === "running" ? t.running : check.shown === "failed" ? t.failed : [t.notChecked, why].filter(Boolean).join(" ");
      top.append(el("p", "src-line", said));
      return;
    }
    if (!check.marks!.length) {
      top.append(el("p", "src-line", t.empty));
      return;
    }
    if (content.sources.length) top.append(el("p", "src-sum", t.summary(content.sources.length, content.pages)));
    if (content.unchecked) top.append(el("p", "src-line", t.unchecked(MAX_CHECKED_CLAIMS)));
    top.append(keyOf(t));
    for (const card of [...content.reds, ...content.sources]) {
      const item = cardOf(card, cardHost);
      item.dataset.claims = JSON.stringify(card.claims.map((c) => c.index));
      list.append(item);
    }
    if (content.without.length) list.append(withoutOf(content.without, t));
    light();
  }

  /** Marks the pressed number and its card. */
  function light(): void {
    chat.querySelectorAll(".src-slot.is-on").forEach((n) => n.classList.remove("is-on"));
    list.querySelectorAll(".is-on").forEach((n) => n.classList.remove("is-on"));
    if (!pressed) return;
    slotOf(pressed)?.classList.add("is-on");
    if (current()?.dataset.msgId === pressed.id) listed()?.classList.add("is-on");
  }

  /** The pressed mark's place in the list: its card, or its line among the claims with no source. */
  function listed(): HTMLElement | null {
    if (!pressed) return null;
    const { index } = pressed;
    return [...list.querySelectorAll<HTMLElement>("[data-claims]")].find((n) => (JSON.parse(n.dataset.claims!) as number[]).includes(index))
      ?? list.querySelector<HTMLElement>(`[data-claim="${index}"]`);
  }

  function slotOf({ id, index }: { id: string; index: number }): HTMLElement | null {
    const node = answers().find((n) => n.dataset.msgId === id);
    return node?.querySelectorAll<HTMLElement>(".msg-body .src-slot")[index] ?? null;
  }

  // ── Pressing a mark ──

  /** Runs a change that moves the text, and scrolls so that the pressed mark, or else what is on the screen, stays where it was. */
  function keepMark(change: () => void): void {
    const box = chat.getBoundingClientRect();
    const seen = (n: Element) => n.getBoundingClientRect().bottom > box.top && n.getBoundingClientRect().top < box.bottom;
    const slot = pressed && slotOf(pressed);
    const anchor = slot && seen(slot) ? slot : [...chat.querySelectorAll(".src-slot")].find(seen) ?? answers().find(seen);
    const was = anchor?.getBoundingClientRect().top;
    change();
    if (anchor && was !== undefined) chat.scrollTop += anchor.getBoundingClientRect().top - was;
  }

  function drawInline(): void {
    if (inline) {
      const around = inline.parentNode!;
      inline.remove();
      around.normalize();
      inline = null;
    }
    if (!pressed || !isNarrow()) return;
    const slot = slotOf(pressed);
    const content = slot && contentOf(checks.get(pressed.id)!);
    if (!slot || !content) return;
    const card = cardOfClaim(content, pressed.index);
    const without = content.without.filter((c) => c.index === pressed!.index);
    if (!card && !without.length) return;
    inline = card ? cardOf(card, cardHost) : withoutOf(without, t);
    inline.classList.add("is-inline", "is-on");
    const shut = button("src-shut", "×", () => release());
    shut.setAttribute("aria-label", t.close);
    inline.prepend(shut);
    putUnder(slot.closest<HTMLElement>(".msg-body")!, slot, inline);
  }

  /** The pressed card where the reader sees it: in the list, also in the drawer, or under its paragraph. */
  const cardNow = () => (isNarrow() && !layout.classList.contains("side-open") ? inline : listed());

  /** What a card or a page goes back to: the pressed number. */
  const markNow = () => (pressed && slotOf(pressed)?.querySelector("button")) || document.getElementById("chatInput");

  function focusCard(): void {
    const node = cardNow();
    node?.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  }

  /** Puts the card away. On a wide window it stays in the list, and only the focus leaves it. */
  function release(): void {
    const mark = markNow();
    const held = holds(document.activeElement?.closest(".src-card, .src-without"));
    if (isNarrow()) {
      keepMark(() => {
        pressed = null;
        drawInline();
        light();
      });
    }
    if (held) focusOn(mark);
  }

  function press(id: string, index: number): void {
    // The same number again puts its card away.
    if (isNarrow() && inline && pressed?.id === id && pressed.index === index) return release();
    const wasOpen = !!open;
    shutDrawers();
    pressed = { id, index };
    chosen = id;
    host.showTab();
    keepMark(() => {
      draw();
      drawInline();
      light();
    });
    const content = contentOf(checks.get(id)!);
    const card = content && cardOfClaim(content, index);
    if (wasOpen && card) return openPage(card, "number");
    if (wasOpen) closePage(true);
    focusCard();
  }

  // ── Escape: one layer at a time ──

  /**
   * What the site itself closes with Escape. Asked before its handlers on
   * `document` run, for most leave no trace. The theme menu's runs before this:
   * it keeps the key when the menu or nothing has the focus, and else lets it go on.
   */
  const SITES_OWN = `${MODAL_SELECTOR}, details.nav-dropdown[open], [data-wiki-earlier-list][open], #docOverlay.visible, .thread-modal-backdrop.visible`;
  let sitesOwn = false;
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") sitesOwn = [...document.querySelectorAll(SITES_OWN)].some((n) => n !== over && n.getClientRects().length > 0);
  }, true);

  document.addEventListener("keydown", (e) => {
    const at = e.target as Element | null;
    if (e.key !== "Escape" || e.defaultPrevented || sitesOwn || !at?.closest) return;
    const drawer = drawers.some((d) => layout.classList.contains(d.name));
    const inDrawer = drawer && !!at.closest(".sim-sidebar, .sim-inspector");
    if (at.closest("header") || (!inDrawer && at.closest(FIELDS))) return;
    const ours = at === document.body || !!at.closest(".msg-bot, .src-card, .src-without, .src-over, .drawer-btn");
    if (open) {
      if (ours && !frame.closeDrawing()) closePage();
    } else if (drawer) shutDrawers();
    else if (pressed && ours) release();
  });

  // The browser takes the focus from a card as soon as its column is hidden, before «change» is heard.
  let cardHadFocus = false;
  document.addEventListener("focusin", (e) => { cardHadFocus = !!(e.target as Element).closest?.(".src-card, .src-without"); });

  /** The wide window's card and the narrow one's change places. */
  narrow?.addEventListener("change", () => {
    const held = cardHadFocus;
    shutDrawers();
    if (pressed) host.showTab();
    drawInline();
    draw(true);
    coverPage();
    if (held && !open) focusCard();
  });

  // ── The two columns as drawers ──
  const drawers = [
    { name: "threads-open", column: layout.querySelector(".sim-sidebar"), button: document.getElementById("threadsBtn"), text: t.threads },
    { name: "side-open", column: side, button: document.getElementById("sideBtn"), text: host.alone ? t.sources : "Details" },
  ];
  for (const { name, button: toggle, text } of drawers) {
    if (!toggle) continue;
    toggle.textContent = text;
    toggle.setAttribute("aria-expanded", "false");
    toggle.addEventListener("click", () => {
      const opens = !layout.classList.contains(name);
      shutDrawers();
      layout.classList.toggle(name, opens);
      toggle.setAttribute("aria-expanded", String(opens));
    });
  }
  function shutDrawers(): void {
    for (const { name, column, button: toggle } of drawers) {
      if (!layout.classList.contains(name)) continue;
      const held = holds(column);
      layout.classList.remove(name);
      toggle?.setAttribute("aria-expanded", "false");
      if (held) toggle?.focus();
    }
  }
  // A drawer is over the chat: a press beside it, or a thread that was picked, shuts it.
  document.addEventListener("click", (e) => {
    const at = e.target as Element;
    if (!at.closest?.(".sim-sidebar, .sim-inspector, #threadsBtn, #sideBtn") || at.closest(".thread-item")) shutDrawers();
  });

  // ── What the page's script calls ──

  /** Puts a mark's button into its place, or takes it away. */
  function drawMark(slot: HTMLElement, id: string, index: number, mark: ShownMark | undefined, claim: ShownClaim | undefined): void {
    const name = mark ? markName(t, mark, claim) : "";
    const was = slot.querySelector("button");
    slot.className = `src-slot${name ? ` src-${mark!.mark}` : ""}`;
    if (!name) {
      was?.remove();
      delete slot.dataset.sign;
      return;
    }
    slot.dataset.sign = String(mark!.no ?? (mark!.mark === "red" ? "!" : "?"));
    // The button is kept over a new read of the thread: it may have the focus.
    const node = (was as HTMLButtonElement | null) ?? button("", "", () => press(id, index));
    node.setAttribute("aria-label", name);
    node.title = name;
    if (!was) slot.append(node);
  }

  /** How many claims do not fit, as a button for the line under the answer. */
  function misfitLine(id: string, marks: readonly ShownMark[]): HTMLElement | null {
    const reds = marks.flatMap((m, i) => (m.mark === "red" ? [i] : []));
    if (!reds.length) return null;
    const node = button("src-misfit", "", () => press(id, reds[0]!));
    node.append(sign("red"), t.misfits(reds.length));
    return node;
  }

  return {
    drawMark,
    misfitLine,
    /** An answer's check was drawn. */
    drawn(id: string): void {
      if (pressed?.id === id && !slotOf(pressed)?.querySelector("button")) pressed = null;
      if (pressed?.id === id && isNarrow() && !inline?.isConnected) drawInline();
      draw();
      light();
    },
    refresh: () => draw(),
    /** The thread is left: nothing of it stays open. */
    left(): void {
      // A login that ran out looks like a refusal, and it passes.
      refused = false;
      if (open) {
        frame.close();
        open = null;
        over.hidden = true;
        coverPage();
      }
      inline?.remove();
      inline = null;
      pressed = null;
      chosen = null;
      draw();
    },
    /** Whether the side column has something to say of sources in this thread. */
    has: () => host.checksAnswers() || !!current(),
    tabName: t.sources,
    alone: host.alone,
  };
}

Object.assign(globalThis, { makeSourcePanel });
