/**
 * A draggable size for the docked voice-call card, ported from the patch-web
 * `patch-cardresize.js` bundle patch.
 *
 * The call card is a fixed portal (`#floating > div > div`, positioned with an
 * inline transform) docked over the top of `<main>` at 40 vh (or over the whole
 * content area when expanded). This module adds a thin separator on its bottom
 * edge: drag it (or focus + ArrowUp/Down, double-click to reset) to make the
 * video area bigger or smaller. The chat keeps its full height underneath — the
 * card simply covers more or less of it — and the ratio is kept in
 * localStorage["stoat-call-card-size"] (default 0.44 of the content height).
 *
 * Height is driven by an attribute + `--stoat-call-h` custom property with an
 * `!important` rule, never by writing an inline height, so the client's own
 * values (expanded 100%, collapsed 56 px, floating CSS) come back intact the
 * moment the resize is not applied. Only the docked and expanded layouts are
 * resizable; floating/collapsed/fullscreen and the not-in-call preview are left
 * alone.
 *
 * The resizer is off on a server voice channel (CUSTOMIZATIONS.md §9): patch-
 * voicetext.js gates the channel's text chat away, so the card is the whole page
 * and the client's own expanded layout already fills the column. While `<main>`
 * carries `data-stoat-voice-only`, apply() clears whatever height the resizer left
 * behind and hides the separator — the card keeps its own fullscreen / collapse
 * controls. DM, Group and text channels keep resizing.
 *
 * Two layout decisions live here as well:
 *   - the call card has no "maximize" step: the expand control (open_in_full) is
 *     hidden and the card is put in the expanded layout on join, because the
 *     separator already decides how tall it is;
 *   - in fullscreen the video is the whole screen — the video wrapper is tagged
 *     so it goes edge to edge and the control bar floats over the image instead
 *     of sitting in a strip below it. Docs: CUSTOMIZATIONS.md §1.4 / §1.2k.
 *
 * An exit from fullscreen that does not go through the button (Esc, the OS
 * gesture, a script) must still put the card back. fullscreenchange is fired at
 * the fullscreen element — #floating here — and bubbles to the document, so a
 * listener on #floating sees it only when that element is the target; the
 * document listener sees every exit, whatever element the event targets, and
 * resets the layout. Without that listener the layout stayed on "fullscreen" and
 * the card kept its 100dvh box over the sidebar. resetFullscreenLayout() resets
 * it with a grace period so an in-flight requestFullscreen() is not undone, and
 * the 250 ms tick recovers an exit whose event was missed.
 *
 * The card is also widened to fit its action bar (fitCards): the floating mini
 * card is 300 px while the controls (after the Soundboard button) need ~356 px
 * incl. padding; narrow viewports scroll the bar inside the card instead.
 * Docs: CUSTOMIZATIONS.md §1.2l / ARCHITECTURE.md §8 invariant 20.
 *
 * The docked mini card also takes a double-click: two clicks inside it, within
 * ~550 ms and ~10 px of each other, press its stock "Return to voice channel"
 * button — the same navigation the button itself does. The button is found by its
 * icon text (`arrow_top_left`), never by its localized label, and only when the
 * card is the mini one, so expanded, collapsed and fullscreen cards are no-ops.
 * Clicks inside a control (return, mute, ...) are excluded; a hit on the hover
 * tooltip portal resolves to a card without the button and resets the pair. The
 * detector lives on `document` in capture phase: apply() returns early on a
 * voice-only page, and the listener has to survive card remounts.
 * Docs: CUSTOMIZATIONS.md §1.4 / ARCHITECTURE.md §10.
 *
 * Unlike the patch, the feature is mounted from the call card itself
 * (`mountCardResize(voice)` from `VoiceCallCard.tsx`), so it reads the layout and
 * the channel from the `useVoice()` view instead of `window.__stoatRtc`, and it
 * keeps the patch's own wiring: the MutationObserver on `#floating`, the 250 ms
 * safety-net tick, and the `window.__stoatCardResize` handle the pop-out and the
 * diagnostics panel read.
 */
import { VOICE_ONLY_MARKER } from "../interface/channels/voiceOnly";

/** localStorage key holding the resize ratio, a fraction of `<main>`'s height */
export const STORAGE_KEY = "stoat-call-card-size";
/** fraction of `<main>`'s height the card takes while nothing is stored */
export const DEFAULT_RATIO = 0.44;
/** px the call card may shrink to */
export const MIN_H = 140;
/** below this `<main>` width the separator is not offered */
export const MIN_WIDTH = 480;
/** bounds every ratio passes through, stored value included */
export const RATIO_MIN = 0.1;
export const RATIO_MAX = 0.95;
/** px one ArrowUp / ArrowDown press moves the separator */
export const KEYBOARD_STEP_PX = 24;
/** two clicks this close in time and space are one double-click */
export const PAIR_MS = 550;
export const PAIR_PX = 10;
/** how long an in-flight requestFullscreen() is protected from a reset */
export const FS_RESET_GRACE_MS = 1500;
/** the safety-net tick */
export const TICK_MS = 250;
/** how long the observer waits for `#floating` to be mounted */
export const FLOAT_RETRY_MS = 500;
/** the card is put in the expanded layout at most once per this */
export const EXPAND_THROTTLE_MS = 500;
/** the card glides between docked and expanded for this long (transition: all .3s) */
export const GLIDE_MS = 300;

/** the stylesheet the separator and the fullscreen tags need */
export const STYLE_ID = "stoat-cardresize-style";
/** the separator element */
export const SPLITTER_ID = "stoat-card-resize";

/** attribute the call card's mount element carries, so the marker is findable */
export const CARD_MARKER_ATTR = "data-stoat-call-marker";
/** attribute marking a card whose height the resizer is driving */
export const CARD_RESIZE_ATTR = "data-stoat-card-resize";
/** custom property holding the height apply() writes */
export const HEIGHT_VAR = "--stoat-call-h";
/** attribute marking a card widened to fit its action bar */
export const FIT_ATTR = "data-stoat-card-fit";
/** attribute marking a card whose action bar does not fit the viewport */
export const TIGHT_ATTR = "data-stoat-card-tight";
/** attribute marking the action bar itself */
export const ACT_ATTR = "data-stoat-call-actions";
/** attribute marking the row the action bar sits in */
export const ROW_ATTR = "data-stoat-call-row";
/** attribute marking a floating card whose width the resizer set */
export const FLT_SET_ATTR = "data-stoat-flt-set";
/** the attributes the resizer tags elements with while the card is fullscreen */
export const FS_TAGS = [
  "data-stoat-fsroot",
  "data-stoat-fspad",
  "data-stoat-fsvideo",
  "data-stoat-fsbar",
  "data-stoat-fsgrid",
  "data-stoat-fs-cols",
];

/** every element the resizer looks at: the call card itself */
export const CARD_SELECTOR = "#floating > div > div";
/** every card still carrying a height the resizer set, however far up it moved */
export const CARD_RESIZE_SELECTOR = "#floating [data-stoat-card-resize]";
/** what a click on the card counts as hitting instead of the card */
export const CONTROL_SELECTOR =
  "button,[role=button],a,input,textarea,select,[contenteditable]";
/** the icon span the app renders, whose text is the icon name */
export const ICON_CLASS = ".material-symbols-outlined";
export const CALL_END_ICON = "call_end";
/** the mini card's "Return to voice channel" button */
export const RETURN_ICON = "arrow_top_left";
/** the card's maximize controls, hidden because the separator decides the height */
export const EXPAND_ICONS = ["open_in_full", "close_fullscreen"];
/** the inline transform the app positions the card with */
export const TRANSLATE = /translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\s*\)/;

/**
 * The layout the resizer branches on, as `@revolt/rtc`'s `VoiceLayout` spells it:
 * `"docked"` is the only layout without a name, so `undefined` is the docked card.
 */
export type CardResizeLayout =
  | "fullscreen"
  | "expanded"
  | "collapsed"
  | undefined;

/**
 * The voice view the resizer reads. `Voice` from `@revolt/rtc` is assignable to
 * it; the members are method signatures so the `Accessor` members of `Voice`
 * match without importing the controller.
 */
export interface CardResizeVoice {
  /** the channel the card is in, or nothing when the preview is showing */
  channel(): unknown;
  /** the card's layout */
  layout(): CardResizeLayout;
  /** put the card in a layout; only called from the docked state */
  toggleLayout?(layout: CardResizeLayout): void;
  /** drop back to the docked layout */
  resetLayout?(): void;
  /** whether the app's Show/Hide Others state says the strip is up */
  showBar?(): boolean;
}

/** `window.__stoatCardResize`, the handle the pop-out and diagnostics read */
export interface CardResizeApi {
  /** recompute the height and the separator geometry */
  apply(): void;
  /** the resize ratio, clamped to RATIO_MIN..RATIO_MAX */
  ratio: number;
}

declare global {
  interface Window {
    __stoatCardResize?: CardResizeApi;
  }
}

/**
 * Clamp a value into a range, as every ratio and height does.
 *
 * @param v Value to clamp
 * @param lo Low bound
 * @param hi High bound
 */
export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Clamp a resize ratio, the only place a stored or set value is trusted.
 *
 * @param v Ratio to clamp
 */
export function clampRatio(v: number): number {
  return clamp(v, RATIO_MIN, RATIO_MAX);
}

/**
 * The stored ratio, or the default when nothing usable is stored. A corrupt or
 * out-of-range value is clamped rather than rejected, so a stale 0.9 still opens
 * near where it was left.
 */
export function readStoredRatio(): number {
  try {
    const stored = parseFloat(localStorage.getItem(STORAGE_KEY) || "");
    if (isFinite(stored)) return clampRatio(stored);
  } catch {
    // no localStorage (private mode, a denied origin): keep the default
  }
  return DEFAULT_RATIO;
}

/**
 * Remember the ratio, so the next channel visit opens the card where it was left.
 *
 * @param ratio Ratio to store
 */
export function writeStoredRatio(ratio: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(ratio));
  } catch {
    // a denied origin or a full quota: the ratio still applies this session
  }
}

/**
 * The card height a ratio asks for: the ratio of `<main>`'s height, held between
 * MIN_H and the 8 px the separator needs below the card.
 *
 * @param ratio Resize ratio
 * @param mainHeight Height of `<main>` in px
 */
export function heightFor(ratio: number, mainHeight: number): number {
  return Math.round(clamp(ratio * mainHeight, MIN_H, mainHeight - 8));
}

/**
 * How much one keyboard press moves the ratio, as a fraction of `<main>`'s height
 * so the step is the same 24 px on every viewport.
 *
 * @param mainHeight Height of `<main>` in px
 */
export function keyboardStep(mainHeight: number): number {
  return KEYBOARD_STEP_PX / mainHeight;
}

/** The geometry the app actually set on the card: inline translate + width */
export interface TranslateTarget {
  x: number;
  y: number;
  width: number;
}

/**
 * The card's own geometry, read from the inline transform instead of its rect.
 * The card glides between docked and expanded, so its animated rect matches
 * neither the marker nor `<main>` for ~300 ms and the resizer used to unpin
 * mid-glide (the card shot to full height, then snapped back).
 *
 * @param card Card element, or null when there is none
 */
export function translateTarget(
  card: HTMLElement | null,
): TranslateTarget | null {
  if (!card) return null;
  const m = TRANSLATE.exec(card.style.transform || "");
  const w = parseFloat(card.style.width);
  return m && isFinite(w) ? { x: +m[1], y: +m[2], width: w } : null;
}

/**
 * Whether a card sits over the marker (or over `<main>` when the marker is gone):
 * the inline translate within 2 px of it, which is what "docked over the chat"
 * means. The expanded layout matches `<main>`, so it stays resizable.
 *
 * @param card Card element to test
 * @param marker The card's mount element, or null
 * @param main `<main>`, or null
 */
export function isDocked(
  card: HTMLElement,
  marker: Element | null,
  main: Element | null,
): boolean {
  const c = translateTarget(card) ?? card.getBoundingClientRect();
  const m = marker?.getBoundingClientRect();
  const a = main?.getBoundingClientRect();
  const near = (r: DOMRect | undefined) =>
    !!r &&
    Math.abs(c.x - r.x) <= 2 &&
    Math.abs(c.y - r.y) <= 2 &&
    Math.abs(c.width - r.width) <= 2;
  return near(m) || near(a);
}

/** Everything apply() decides from, gathered so each case is one assertion */
export interface ResizableState {
  /** `<main>`, the element the ratio is a fraction of */
  main: Element | null;
  /** the call card's mount element */
  marker: Element | null;
  /** the card the resizer would resize */
  card: HTMLElement | null;
  /** the card's layout */
  layout: CardResizeLayout;
  /** whether `<main>` carries the voice-only marker */
  voiceOnly: boolean;
  /** whether the card is in a call, or showing the not-in-call preview */
  inCall: boolean;
  /** `<main>`'s client width */
  mainWidth: number;
}

/**
 * Whether the resizer drives a height right now: a call in the docked or expanded
 * layout, over the chat, on a viewport wide enough for the separator.
 *
 * Floating (the mini card away from its channel), collapsed, fullscreen and the
 * not-in-call preview are all left alone — the card keeps the height the client
 * gives it. A server voice channel is off too: the card is the whole page there,
 * with nothing left to split.
 *
 * @param state Everything the decision reads
 */
export function isResizable(state: ResizableState): boolean {
  if (!state.main || !state.marker || !state.card) return false;
  if (state.voiceOnly) return false;
  if (!state.inCall) return false;
  if (state.layout === "fullscreen" || state.layout === "collapsed")
    return false;
  if (state.mainWidth < MIN_WIDTH) return false;
  return isDocked(state.card, state.marker, state.main);
}

/** One click of a double-click pair, as the detector matched it */
export interface PairHit {
  card: Element;
  btn: Element;
  x: number;
  y: number;
  time: number;
}

/**
 * Whether two clicks are one double-click: the same card, within PAIR_MS and
 * PAIR_PX of each other.
 *
 * @param prev The first click, or null when the last hit resolved to no card
 * @param hit The second click, or null the same way
 * @param now Timestamp of the second click
 */
export function pairMatches(
  prev: PairHit | null,
  hit: PairHit | null,
  now: number,
): boolean {
  if (!prev || !hit) return false;
  if (prev.card !== hit.card) return false;
  if (now - prev.time > PAIR_MS) return false;
  return Math.hypot(prev.x - hit.x, prev.y - hit.y) <= PAIR_PX;
}

/**
 * The icon name an element renders, as the app spells it in the icon span. The
 * return, hang-up and expand buttons are found by this text, never by their
 * localized label.
 *
 * @param el Element whose icon to read
 */
export function iconOf(el: Element): string {
  const icon = el.querySelector(ICON_CLASS);
  return ((icon?.textContent as string | undefined) || "").trim();
}

/**
 * The stylesheet every tag and the separator need. It is appended once, next to
 * the app's own styles, and never removed on dispose: the rules only match tagged
 * elements, so leaving it costs nothing.
 */
export const STYLE_CSS =
  "#floating > div > div[data-stoat-card-resize]{height:var(--stoat-call-h)!important}" +
  // 50: this app's own layers are call card 10 (90 fullscreen), Settings 100,
  // dialogs 998, context menus and selects 1000 — the separator belongs above
  // the card it splits and below every overlay. At 9000 (and still at 2000)
  // the line drew over Settings and its 10 px strip swallowed clicks there.
  "#stoat-card-resize{position:fixed;height:10px;z-index:50;cursor:row-resize;display:none;touch-action:none;background:transparent;outline:none}" +
  "#stoat-card-resize::after{content:'';position:absolute;left:0;right:0;top:4px;height:2px;border-radius:2px;background:rgba(128,128,128,.35);transition:background .12s ease}" +
  "#stoat-card-resize:hover::after,#stoat-card-resize:focus-visible::after,#stoat-card-resize[data-dragging]::after{background:rgba(128,128,128,.8)}" +
  "#stoat-card-resize:focus-visible{outline:2px solid rgba(128,128,128,.6);outline-offset:-2px}" +
  // fullscreen: video edge to edge, controls floating over it
  "#floating:fullscreen [data-stoat-fsroot]{position:relative!important}" +
  // the column that holds video + controls: its 8px padding was the frame
  "#floating:fullscreen [data-stoat-fspad]{padding:0!important;height:100%!important}" +
  "#floating:fullscreen [data-stoat-fsvideo]{position:absolute!important;inset:0!important;margin:0!important;width:100%!important;height:100%!important}" +
  "#floating:fullscreen [data-stoat-fsvideo] [style*='--vc-w']{--vc-w:100vw!important;--vc-h:100vh!important}" +
  // Discord-style mosaic: 1 tile fills, 2 sit side by side, 3-4 make a 2x2,
  // 5+ go to 3 columns. The track counts are doubled (4 or 6 sub-columns) so a
  // partially filled row can be centred by a half-cell offset, and each tile
  // gets an explicit grid-row / grid-column from updateMosaic().
  "#floating:fullscreen [data-stoat-fsgrid]{display:grid!important;gap:4px!important;width:100%!important;height:100%!important;grid-auto-rows:1fr!important;align-content:stretch!important;align-items:stretch!important;justify-items:stretch!important;padding:0!important}" +
  "#floating:fullscreen [data-stoat-fsgrid][data-stoat-fs-cols='1']{grid-template-columns:1fr!important}" +
  "#floating:fullscreen [data-stoat-fsgrid][data-stoat-fs-cols='2']{grid-template-columns:repeat(4,1fr)!important}" +
  "#floating:fullscreen [data-stoat-fsgrid][data-stoat-fs-cols='3']{grid-template-columns:repeat(6,1fr)!important}" +
  "#floating:fullscreen [data-stoat-fsgrid] > *{width:100%!important;min-width:0!important;height:100%!important;min-height:0!important;margin:0!important;border-radius:0!important}" +
  // a focused tile fills the stage and the other participants float above the
  // bar; the mosaic tags are off while a tile is focused
  "#floating:fullscreen [data-stoat-fsfocus]{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;margin:0!important;padding:0!important}" +
  "#floating:fullscreen [data-stoat-fsfocus] > *{width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;border-radius:0!important}" +
  "#floating:fullscreen [data-stoat-fsstrip]{position:absolute!important;left:0!important;right:0!important;bottom:84px!important;height:auto!important;z-index:4!important;display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:center!important;justify-content:safe center!important;gap:6px!important;background:transparent!important;padding:0!important;overflow-x:auto!important;overflow-y:hidden!important}" +
  // the app's Show/Hide Others button, pinned above the strip / above the bar
  "#floating:fullscreen [data-stoat-fstoggle]{position:absolute!important;left:50%!important;transform:translateX(-50%)!important;height:auto!important;z-index:5!important}" +
  "#floating:fullscreen [data-stoat-fstoggle='up']{bottom:191px!important}" +
  "#floating:fullscreen [data-stoat-fstoggle='down']{bottom:84px!important}" +
  "#floating:fullscreen [data-stoat-fsstrip] > *{width:180px!important;min-width:0!important;height:101px!important;flex:0 0 auto!important;border-radius:6px!important}" +
  // controls float over the image instead of sitting in a strip below it
  "#floating:fullscreen [data-stoat-fsbar]{position:absolute!important;left:0!important;right:0!important;bottom:0!important;z-index:3!important;background:transparent!important;padding-bottom:14px!important}" +
  // any letterbox around a tile is black, like Discord, not the app's grey
  "#floating:fullscreen,#floating:fullscreen>div,#floating:fullscreen>div>div," +
  "#floating:fullscreen [data-stoat-fsroot],#floating:fullscreen [data-stoat-fspad]," +
  "#floating:fullscreen [data-stoat-fsvideo]{background:#000!important}" +
  "#floating:fullscreen{border-radius:0!important}" +
  // the action bar must stay inside the card (the mini/floating card is only
  // 300 px wide; the controls need ~340 px bar + 16 px padding = ~356 px).
  // fitCards() widens the card up to the viewport and marks a viewport
  // narrower than the bar as tight: then the bar scrolls inside itself
  // instead of spilling past the card.
  "[data-stoat-card-tight] [data-stoat-call-actions]{max-width:100%!important;overflow-x:auto!important;overflow-y:hidden!important;margin-inline:auto!important;box-sizing:border-box!important;scrollbar-width:none}" +
  "[data-stoat-card-tight] [data-stoat-call-actions]::-webkit-scrollbar{display:none}" +
  "[data-stoat-card-tight] [data-stoat-call-row]{display:block!important;overflow:hidden!important}" +
  "[data-stoat-card-tight] [data-stoat-call-row] > :not([data-stoat-call-actions]){display:none!important}";

/**
 * Append the stylesheet once. Tags without it do nothing, so every entry point
 * that writes one calls this first.
 */
export function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement("style");
  st.id = STYLE_ID;
  st.textContent = STYLE_CSS;
  document.head.append(st);
}

/** `<main>`, the element the ratio is a fraction of */
function mainElement(): Element | null {
  return document.querySelector("main");
}

/**
 * The call card's mount element: the marker `VoiceChannelCallCardMount` renders,
 * or the first childless element of `<main>` tagged on the spot when the client
 * has not been built with the attribute.
 */
function markerElement(): Element | null {
  const main = mainElement();
  if (!main) return null;
  let el = main.querySelector(`[${CARD_MARKER_ATTR}]`);
  if (!el) {
    const first = main.firstElementChild;
    if (first && first.children.length === 0) {
      el = first;
      (first as HTMLElement).setAttribute(CARD_MARKER_ATTR, "1");
    }
  }
  return el;
}

/** Every element the resizer looks at as a card */
function cardElements(): HTMLElement[] {
  return [...document.querySelectorAll(CARD_SELECTOR)] as HTMLElement[];
}

/**
 * The call card: the largest portal card positioned with a transform that
 * intersects `<main>`. The transform requirement is what keeps the hover tooltip
 * portal and a stray floating card out of the way.
 */
function cardElement(): HTMLElement | null {
  let best: HTMLElement | null = null,
    area = 0;
  const main = mainElement();
  const m = main?.getBoundingClientRect();
  for (const el of cardElements()) {
    if (!/translate\(/.test(el.getAttribute("style") || "")) continue;
    const r = el.getBoundingClientRect();
    if (
      m &&
      (r.right < m.left ||
        r.left > m.right ||
        r.bottom < m.top ||
        r.top > m.bottom)
    )
      continue;
    const a = r.width * r.height;
    if (a > area) {
      area = a;
      best = el;
    }
  }
  return best;
}

/**
 * The largest portal card, however it is positioned: the fallback for the layouts
 * that clear the inline transform (fullscreen does), and the reason `cardElement()`
 * insists on one. Never falls back to `document`, which hid every open_in_full
 * button in the app (image viewers, popouts).
 */
function biggestCard(): HTMLElement | null {
  let best: HTMLElement | null = null,
    area = 0;
  for (const el of cardElements()) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) {
      area = r.width * r.height;
      best = el;
    }
  }
  return best;
}

/**
 * Drop the fit markers off a card: the widened width, the tight tag, the shifted
 * origin and the row tag, so a card that stopped carrying a call bar is measured
 * again from scratch.
 *
 * @param float Card element to clean
 */
function clearCardFit(float: HTMLElement): void {
  if (!float) return;
  try {
    float.removeAttribute(FIT_ATTR);
    float.removeAttribute(TIGHT_ATTR);
    if (float.style.minWidth) float.style.removeProperty("min-width");
    if (float.style.left) float.style.removeProperty("left");
    if (float.getAttribute(FLT_SET_ATTR) === "1") {
      float.style.removeProperty("--flt-w");
      float.removeAttribute(FLT_SET_ATTR);
    }
    float
      .querySelectorAll(`[${ROW_ATTR}]`)
      .forEach((el) => el.removeAttribute(ROW_ATTR));
  } catch {
    // a card whose style throws is already clean enough
  }
}

/**
 * The call-card resizer: one instance per mounted call card, holding the ratio,
 * the separator, the drag state and the fullscreen tags. `mountCardResize()`
 * installs it and returns the disposer.
 */
class CardResize {
  #voice: CardResizeVoice;
  #ratio = DEFAULT_RATIO;
  #splitter: HTMLDivElement | null = null;
  #dragging = false;
  #raf = 0;
  #fsTagged = false;
  #lastExpand = 0;
  #fsAt = 0;
  #lastTrigger = 0;
  #pending: PairHit | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #observer: MutationObserver | null = null;
  #obsBusy = false;
  #disposed = false;

  constructor(voice: CardResizeVoice) {
    this.#voice = voice;
    this.#ratio = readStoredRatio();
  }

  /** the card's layout, as the resizer branches on it */
  layout(): CardResizeLayout {
    return this.#voice.layout();
  }

  /** the resize ratio, 0.1..0.95 */
  get ratio(): number {
    return this.#ratio;
  }

  set ratio(v: number) {
    this.#ratio = clampRatio(v);
  }

  /** recompute the height and the separator geometry */
  apply(): void {
    const main = mainElement(),
      marker = markerElement();
    if (!main || !marker) {
      // the page may have lost <main> or the marker (the client renders the marker
      // only on the call's own channel page) while the override is still set:
      // clear it, or the floating mini card keeps our tall !important height.
      this.clearAll();
      this.hideSplitter();
      return;
    }
    const card = cardElement();
    const active = isResizable({
      main,
      marker,
      card,
      layout: this.layout(),
      // the voice channel has no text chat, so the card is the whole page: it
      // takes the full height the client gives it and there is nothing left to
      // split. keepExpanded() still runs from the tick, so the card stays expanded
      // and keeps its own fullscreen / collapse controls.
      voiceOnly: main.hasAttribute(VOICE_ONLY_MARKER),
      inCall: !!this.#voice.channel(),
      mainWidth: main.clientWidth,
    });

    if (!active) {
      // cardElement() cannot see the card once the app clears its inline transform
      // (that is exactly what the fullscreen layout does), so clearing only the
      // element it returned left the attribute and the !important height behind:
      // fullscreen stayed 342px tall and a collapsed card could not shrink.
      this.clearAll(card);
      this.hideSplitter();
      return;
    }
    // isResizable() is false without a card, so the two above are one case
    if (!card) {
      this.clearAll(card);
      this.hideSplitter();
      return;
    }

    const a = main.getBoundingClientRect();
    const c = translateTarget(card) ?? card.getBoundingClientRect(); // not the animated rect
    const h = heightFor(this.#ratio, a.height);
    if (card.style.getPropertyValue(HEIGHT_VAR) !== h + "px")
      card.style.setProperty(HEIGHT_VAR, h + "px");
    if (card.getAttribute(CARD_RESIZE_ATTR) !== "1")
      card.setAttribute(CARD_RESIZE_ATTR, "1");

    const s = this.ensureSplitter();
    s.style.display = "block";
    const fitMin = parseFloat(card.style.minWidth) || 0;
    const fitShift = parseFloat(card.style.left) || 0;
    s.style.left = c.x + fitShift + "px";
    s.style.width = Math.max(c.width, fitMin) + "px";
    s.style.top = c.y + h - 5 + "px";
    s.setAttribute("aria-valuenow", String(h));
    s.setAttribute("aria-valuemin", String(MIN_H));
    s.setAttribute("aria-valuemax", String(Math.round(a.height - 8)));
  }

  /** hide the separator without touching the card it splits */
  hideSplitter(): void {
    if (this.#splitter) this.#splitter.style.display = "none";
  }

  /**
   * Drop every height the resizer left behind: the card it was given, every card
   * still carrying the attribute however far up it moved, and any portal card
   * still holding the variable.
   *
   * @param card Card element to clear first
   */
  clearAll(card?: HTMLElement | null): void {
    const clear = (el: Element) => {
      try {
        el.removeAttribute(CARD_RESIZE_ATTR);
        (el as HTMLElement).style.removeProperty(HEIGHT_VAR);
      } catch {
        // an element whose style throws is already clear
      }
    };
    if (card) clear(card);
    document.querySelectorAll(CARD_RESIZE_SELECTOR).forEach(clear);
    document.querySelectorAll(CARD_SELECTOR).forEach((el) => {
      try {
        if ((el as HTMLElement).style.getPropertyValue(HEIGHT_VAR)) clear(el);
      } catch {
        // a card whose style throws keeps whatever it had
      }
    });
  }

  /**
   * The separator element, with its drag, keyboard and double-click behaviour.
   * `role=separator` + `aria-orientation` make it a separator for assistive
   * technology, and `aria-valuenow/min/max` report the height it is dragging.
   */
  ensureSplitter(): HTMLDivElement {
    if (this.#splitter && this.#splitter.isConnected) return this.#splitter;
    ensureStyle();
    const splitter = (this.#splitter = document.createElement("div"));
    splitter.id = SPLITTER_ID;
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "horizontal");
    splitter.setAttribute("aria-label", "Resize the call video area");
    splitter.tabIndex = 0;

    const start = (e: PointerEvent) => {
      const card = cardElement();
      if (card) card.style.transition = "none";
      this.#dragging = true;
      splitter.setAttribute("data-dragging", "1");
      try {
        splitter.setPointerCapture(e.pointerId);
      } catch {
        // a pointer already captured elsewhere, or no capture support: the move
        // handler still tracks the drag while the button is held
      }
      document.body.style.userSelect = "none";
      try {
        splitter.focus({ preventScroll: true });
      } catch {
        // focus() without options on an old engine
      }
      e.preventDefault();
    };
    const move = (e: PointerEvent) => {
      if (!this.#dragging) return;
      const main = mainElement(),
        card = cardElement();
      if (!main || !card) return;
      const a = main.getBoundingClientRect(),
        c = card.getBoundingClientRect();
      const h = clamp(e.clientY - c.y, MIN_H, a.height - 8);
      this.#ratio = clampRatio(h / a.height);
      this.schedule();
    };
    const end = (e: PointerEvent) => {
      if (!this.#dragging) return;
      this.#dragging = false;
      splitter.removeAttribute("data-dragging");
      try {
        splitter.releasePointerCapture(e.pointerId);
      } catch {
        // the capture was already released, or never taken
      }
      const card = cardElement();
      if (card)
        setTimeout(() => {
          card.style.transition = "";
        }, 200);
      document.body.style.userSelect = "";
      writeStoredRatio(this.#ratio);
    };
    splitter.addEventListener("pointerdown", start);
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", end);
    splitter.addEventListener("pointercancel", end);
    splitter.addEventListener("dblclick", () => {
      this.#ratio = DEFAULT_RATIO;
      writeStoredRatio(this.#ratio);
      this.apply();
    });
    splitter.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const main = mainElement();
      if (!main) return;
      const step = keyboardStep(main.getBoundingClientRect().height);
      this.#ratio = clampRatio(
        this.#ratio + (e.key === "ArrowDown" ? step : -step),
      );
      writeStoredRatio(this.#ratio);
      this.apply();
      e.preventDefault();
    });
    document.body.append(splitter);
    return splitter;
  }

  /**
   * Widen every card with a call bar to fit it, and tag a viewport narrower than
   * the controls as tight so the bar scrolls inside itself instead of leaving the
   * card. Fullscreen is untouched.
   */
  fitCards(): void {
    ensureStyle();
    const floats = cardElements();
    for (const float of floats) {
      const endIcon = [...float.querySelectorAll(ICON_CLASS)].find(
        (x) => (x.textContent || "").trim() === CALL_END_ICON,
      );
      if (!endIcon) {
        float
          .querySelectorAll(`[${ACT_ATTR}]`)
          .forEach((el) => el.removeAttribute(ACT_ATTR));
        if (float.hasAttribute(FIT_ATTR) || float.hasAttribute(TIGHT_ATTR))
          clearCardFit(float);
        continue;
      }
      const endBtn = endIcon.closest("button,[role=button]");
      const actions = endBtn?.parentElement as HTMLElement | null;
      if (!actions || actions === float || !float.contains(actions)) {
        clearCardFit(float);
        continue;
      }
      actions.setAttribute(ACT_ATTR, "1");
      const layout = this.layout();
      const fs = document.fullscreenElement;
      if (
        layout === "fullscreen" ||
        (fs && (fs === float || fs.contains(float)))
      ) {
        clearCardFit(float);
        continue;
      }

      // Measure with the tight override removed so hidden row holders count.
      float.removeAttribute(TIGHT_ATTR);
      let row: HTMLElement | null = null;
      const parent = actions.parentElement;
      if (parent && parent !== float) {
        const pcs = getComputedStyle(parent);
        if (
          pcs.display.includes("flex") &&
          (pcs.flexDirection === "row" || pcs.flexDirection.startsWith("row"))
        )
          row = parent;
      }
      if (row) row.setAttribute(ROW_ATTR, "1");
      float.querySelectorAll(`[${ROW_ATTR}]`).forEach((el) => {
        if (el !== row) el.removeAttribute(ROW_ATTR);
      });

      const isFloating = !float.style.width;
      let base: number;
      if (isFloating) {
        base = parseFloat(float.dataset.stoatBaseW || "");
        if (!isFinite(base) || base <= 0) {
          base =
            parseFloat(getComputedStyle(float).getPropertyValue("--flt-w")) ||
            300;
          float.dataset.stoatBaseW = String(base);
        }
      } else {
        base = parseFloat(float.style.width);
        if (!isFinite(base) || base <= 0)
          base = float.getBoundingClientRect().width;
      }

      const start = row ?? actions;
      let need =
        start === actions
          ? Math.ceil(
              Math.max(
                actions.scrollWidth,
                actions.getBoundingClientRect().width,
              ),
            )
          : Math.ceil(start.scrollWidth);
      for (
        let el: Element | null = start;
        el && el !== float;
        el = el.parentElement
      ) {
        const cs = getComputedStyle(el);
        if (el === start) {
          need +=
            (parseFloat(cs.marginLeft) || 0) +
            (parseFloat(cs.marginRight) || 0);
        } else {
          need +=
            (parseFloat(cs.paddingLeft) || 0) +
            (parseFloat(cs.paddingRight) || 0) +
            (parseFloat(cs.borderLeftWidth) || 0) +
            (parseFloat(cs.borderRightWidth) || 0);
        }
      }
      const vw = window.innerWidth || document.documentElement.clientWidth || 0;
      const column = isFloating ? null : mainElement();
      const columnRect = column ? column.getBoundingClientRect() : null;
      const columnWidth = columnRect ? columnRect.width : 0;
      // A widened card belongs to its column: it may not grow past the main area
      // it sits in, or it covers the channel sidebar. Fail open to the viewport
      // when the column is missing or measures zero.
      const maxW = Math.max(
        120,
        isFloating || columnWidth <= 0
          ? vw - 16
          : Math.min(vw - 16, columnWidth),
      );
      const width = Math.min(Math.max(base, need), maxW);
      // A non-floating card cannot shrink below the app's inline width via
      // min-width, so compare the controls against what will actually render.
      const rendered = isFloating ? width : Math.max(base, width);
      const tight = need > rendered + 0.5;

      if (isFloating) {
        if (float.style.minWidth) float.style.removeProperty("min-width");
        if (float.style.left) float.style.removeProperty("left");
        if (Math.abs(width - base) > 0.5) {
          if (float.style.getPropertyValue("--flt-w") !== width + "px")
            float.style.setProperty("--flt-w", width + "px");
          float.setAttribute(FLT_SET_ATTR, "1");
          float.setAttribute(FIT_ATTR, "1");
        } else {
          if (float.getAttribute(FLT_SET_ATTR) === "1") {
            float.style.removeProperty("--flt-w");
            float.removeAttribute(FLT_SET_ATTR);
          }
          float.removeAttribute(FIT_ATTR);
        }
      } else {
        if (float.getAttribute(FLT_SET_ATTR) === "1") {
          float.style.removeProperty("--flt-w");
          float.removeAttribute(FLT_SET_ATTR);
        }
        if (need > base + 0.5 && width > base + 0.5) {
          if (float.style.minWidth !== width + "px")
            float.style.setProperty("min-width", width + "px");
          float.setAttribute(FIT_ATTR, "1");
        } else {
          if (float.style.minWidth) float.style.removeProperty("min-width");
          float.removeAttribute(FIT_ATTR);
        }
        // Keep a widened card inside the viewport by shifting its fixed origin.
        let shift = 0;
        const m = TRANSLATE.exec(float.style.transform || "");
        if (m) {
          const x = +m[1];
          const rendered = Math.max(
            base,
            parseFloat(float.style.minWidth) || 0,
          );
          const right = x + rendered;
          if (right > vw - 8) shift = right - (vw - 8);
          if (x - shift < 8) shift = Math.max(0, x - 8);
          // A shifted card stays inside its column: never move it left of the
          // column's left edge, or it covers the channel sidebar it belongs to.
          const columnLeft = columnRect ? columnRect.left : 8;
          if (shift > x - columnLeft) shift = Math.max(0, x - columnLeft);
        }
        if (shift > 0.5) {
          const s = -Math.round(shift * 10) / 10 + "px";
          if (float.style.left !== s) float.style.left = s;
        } else if (float.style.left) {
          float.style.removeProperty("left");
        }
      }
      if (tight) float.setAttribute(TIGHT_ATTR, "1");
      else float.removeAttribute(TIGHT_ATTR);
    }
  }

  /** every mosaic tag and grid placement, in one scope */
  clearMosaic(scope?: Element | Document): void {
    const root = scope ?? document;
    root.querySelectorAll("[data-stoat-fsgrid]").forEach((el) => {
      el.removeAttribute("data-stoat-fsgrid");
      el.removeAttribute("data-stoat-fs-cols");
    });
    root
      .querySelectorAll(
        "[data-stoat-fsfocus],[data-stoat-fsstrip],[data-stoat-fstoggle]",
      )
      .forEach((el) => {
        el.removeAttribute("data-stoat-fsfocus");
        el.removeAttribute("data-stoat-fsstrip");
        el.removeAttribute("data-stoat-fstoggle");
      });
    // the mosaic writes grid-row/grid-column on the tiles; drop them so the
    // docked flex layout (or the app's focus layout) never inherits a placement
    root.querySelectorAll("[class*='vc_tile']").forEach((el) => {
      const style = (el as HTMLElement).style;
      if (style.gridRow || style.gridColumn) {
        style.removeProperty("grid-row");
        style.removeProperty("grid-column");
      }
    });
  }

  /** undo the fullscreen tags, and the mosaic with them */
  clearFsTags(): void {
    if (!this.#fsTagged && !document.querySelector("[data-stoat-fsroot]"))
      return; // nothing to undo
    for (const attr of FS_TAGS)
      document
        .querySelectorAll(`[${attr}]`)
        .forEach((el) => el.removeAttribute(attr));
    this.clearMosaic(document);
    this.#fsTagged = false;
  }

  /**
   * Tag the video wrapper and the control bar while the card is fullscreen: the
   * app asks for fullscreen on #floating, and if a build moves that, any
   * fullscreen element containing the call card counts.
   */
  tagFullscreen(): void {
    const fsEl = document.fullscreenElement;
    if (!fsEl) {
      this.clearFsTags();
      return; // nothing to measure outside fullscreen
    }
    ensureStyle(); // tags without the stylesheet do nothing
    const card = biggestCard();
    const on =
      !!fsEl && (fsEl.id === "floating" || (card && fsEl.contains(card)));
    if (!on || !card) {
      this.clearFsTags();
      return;
    }
    const tagged = card.querySelector("[data-stoat-fsvideo]");
    if (tagged) {
      this.updateMosaic(tagged as HTMLElement);
      return;
    }
    const endBtn = [...card.querySelectorAll("button,[role=button]")].find(
      (b) => iconOf(b) === CALL_END_ICON,
    );
    if (!endBtn) return; // no call buttons: not the active card
    // the control bar is the ancestor of the hang-up button whose parent also
    // holds the video grid; the padded stage is that parent
    let bar: Element = endBtn,
      pad: HTMLElement | null = null;
    while (bar.parentElement) {
      const parent = bar.parentElement;
      if (
        parent.querySelector('[style*="--vc-w"]') &&
        parent.querySelector("button,[role=button]")
      ) {
        pad = parent;
        break;
      }
      bar = parent;
    }
    if (!pad) return;
    // the video box is the element that *carries* the inline grid size, or one
    // that contains it — querySelector alone misses the carrier itself
    const hasGrid = (el: Element) =>
      el.matches('[style*="--vc-w"]') ||
      !!el.querySelector('[style*="--vc-w"]');
    const video = [...pad.children].find((el) => el !== bar && hasGrid(el)) as
      | HTMLElement
      | undefined;
    const root = pad.parentElement;
    if (!video || !root) return;
    root.setAttribute("data-stoat-fsroot", "1");
    pad.setAttribute("data-stoat-fspad", "1");
    video.setAttribute("data-stoat-fsvideo", "1");
    bar.setAttribute("data-stoat-fsbar", "1");
    this.#fsTagged = true;
    this.updateMosaic(video);
  }

  /**
   * Mosaic: 1 tile fills, 2 sit side by side, 3-4 make a 2x2 (an odd last row is
   * centred), 5+ go to 3 columns. Recomputed every tick so joins and leaves while
   * in fullscreen re-flow the grid.
   *
   * @param video The element tagged as the video box
   */
  updateMosaic(video: HTMLElement): void {
    // The participant grid is the only element the app sets --vc-tile-width on.
    // When one tile is focused the app renders it *outside* that grid (before it
    // in the DOM), and the mosaic must not touch the focus layout: a focused tile
    // fills the stage on its own and the others become a strip.
    const grid = video.querySelector(
      '[style*="--vc-tile-width"]',
    ) as HTMLElement | null;
    const all = [...video.querySelectorAll("[class*='vc_tile']")];
    const outside = all.filter((t) => !grid || !grid.contains(t));
    const dropFocusTags = () =>
      video
        .querySelectorAll(
          "[data-stoat-fsfocus],[data-stoat-fsstrip],[data-stoat-fstoggle]",
        )
        .forEach((el) => {
          el.removeAttribute("data-stoat-fsfocus");
          el.removeAttribute("data-stoat-fsstrip");
          el.removeAttribute("data-stoat-fstoggle");
        });
    if (!grid || outside.length) {
      this.clearMosaic(video);
      // one tile outside the grid = the app's focus layout: that tile fills the
      // stage and the grid becomes a strip floating above the bar
      if (grid && outside.length === 1) {
        const focus = outside[0];
        const wrap = focus.parentElement;
        if (wrap) wrap.setAttribute("data-stoat-fsfocus", "1");
        // The app hides the strip by setting height: 0 on the grid, so only style
        // it as a strip while the app's own Show/Hide Others state says it is up;
        // otherwise a forced height would keep the hidden strip on screen.
        const shown = this.#voice.showBar
          ? this.#voice.showBar() !== false
          : true;
        if (shown) grid.setAttribute("data-stoat-fsstrip", "1");
        // the Show/Hide Others button lives in the zero-height holder between the
        // focus box and the grid; with both of those positioned it would be left
        // at the top of the stage, so pin it above the strip (or above the bar)
        const holder = grid.previousElementSibling;
        if (
          holder &&
          holder !== wrap &&
          holder.querySelector("button,[role=button]")
        )
          holder.setAttribute("data-stoat-fstoggle", shown ? "up" : "down");
      } else {
        dropFocusTags();
      }
      return;
    }
    dropFocusTags();
    const tiles = [...grid.children].filter((el) =>
      /(^|\s)vc_tile(\s|$)/.test(el.getAttribute("class") || ""),
    );
    const n = tiles.length;
    if (!n) return;
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
    grid.setAttribute("data-stoat-fsgrid", "1");
    grid.setAttribute("data-stoat-fs-cols", String(cols));
    if (cols === 1) {
      const first = tiles[0] as HTMLElement;
      first.style.gridRow = "1";
      first.style.gridColumn = "1";
    } else {
      tiles.forEach((el, i) => {
        const row = Math.floor(i / cols);
        const inRow = i - row * cols;
        const countInRow = Math.min(cols, n - row * cols);
        // half-cell offset per free cell: the row is centred, not left-aligned
        const offset = cols - countInRow;
        (el as HTMLElement).style.gridRow = String(row + 1);
        (el as HTMLElement).style.gridColumn =
          offset + inRow * 2 + 1 + " / span 2";
      });
    }
  }

  /**
   * No maximize step: the separator already sets the height, so the expand
   * controls are hidden and the docked card is put in the expanded layout on
   * join. Also re-expands after leaving fullscreen, which drops the card back to
   * docked.
   */
  keepExpanded(): void {
    const ch = this.#voice.channel();
    if (!ch) return;
    const card = cardElement() ?? biggestCard();
    if (!card) return;
    const btns = (
      [...card.querySelectorAll("button,[role=button]")] as HTMLElement[]
    ).filter((x) => EXPAND_ICONS.includes(iconOf(x)));
    for (const b of btns) b.style.display = "none";
    // "docked" is the only layout without a name; expanded, collapsed and
    // fullscreen are all deliberate, so leave those alone.
    const layout = this.layout();
    if (layout !== undefined || document.fullscreenElement) return;
    const now = Date.now();
    if (now - this.#lastExpand < EXPAND_THROTTLE_MS) return;
    this.#lastExpand = now;
    // Clicking the (hidden) button goes through IconButton, which defers onPress
    // by 32 ms — long enough for the card to appear docked and then change shape.
    // The controller's toggle is a toggle: only call it from the docked state.
    if (typeof this.#voice.toggleLayout === "function") {
      try {
        this.#voice.toggleLayout("expanded");
        return;
      } catch {
        // a controller that rejects the layout: fall through to the button
      }
    }
    const btn = btns.find((b) => iconOf(b) === "open_in_full") as
      | HTMLElement
      | undefined;
    if (btn) {
      try {
        btn.click();
      } catch {
        // a button whose click throws is not worth a tick
      }
    }
  }

  /**
   * Put the card back after an exit from fullscreen that did not go through the
   * button. The grace period only protects the enter direction:
   * requestFullscreen() is async, so between toggleLayout("fullscreen") and the
   * element being set a tick would otherwise undo the layout mid-enter.
   *
   * @param immediate Skip the grace period (the fullscreenchange event path)
   */
  resetFullscreenLayout(immediate = false): void {
    const layout = this.layout();
    if (layout !== "fullscreen") {
      this.#fsAt = 0;
      return;
    }
    if (document.fullscreenElement) return;
    const now = Date.now();
    if (!this.#fsAt) this.#fsAt = now;
    if (!immediate && now - this.#fsAt < FS_RESET_GRACE_MS) return;
    if (typeof this.#voice.resetLayout !== "function") return;
    try {
      this.#voice.resetLayout();
    } catch {
      // a controller that throws is reset on the next tick
    }
  }

  /**
   * Coalesce a pass onto the next frame: resetFullscreenLayout() first, because
   * keepExpanded() and apply() branch on the layout, then the fit pass, the
   * fullscreen tags, and apply() itself.
   */
  schedule(): void {
    if (this.#raf) return;
    this.#raf = requestAnimationFrame(() => {
      this.#raf = 0;
      try {
        this.resetFullscreenLayout();
      } catch {
        // a view whose layout throws is retried on the next tick
      }
      try {
        this.keepExpanded();
      } catch {
        // a card whose buttons throw is retried on the next tick
      }
      try {
        this.fitCards();
      } catch {
        // a card whose computed style throws is retried on the next tick
      }
      try {
        this.tagFullscreen();
      } catch {
        // a fullscreen element that went away mid-pass is retried
      }
      this.apply();
    });
  }

  /**
   * Two clicks inside the docked mini card, within PAIR_MS and PAIR_PX, press its
   * stock "Return to voice channel" button. One detector for both click and
   * dblclick: the browser's own double-click sometimes comes without a click count
   * (raw down/up scripts) or with movement past the tolerance, so the pair is
   * matched on the two clicks themselves and the dblclick event is only a backstop.
   *
   * @param event The click, in capture phase, anywhere in the document
   */
  pair(event: MouseEvent): void {
    const now = Date.now();
    // A trigger swallows the rest of the gesture: the second click of the pair
    // and the dblclick that follows it. Written before returning, in the handler
    // that fires, or one double-click returns twice.
    if (now - this.#lastTrigger < PAIR_MS) {
      this.#pending = null;
      return;
    }
    const target = event.target as Element | null;
    const card = target?.closest ? target.closest(CARD_SELECTOR) : null;
    // The tooltip portal also matches the card selector, and it has no return
    // button, so a hit on it resolves to no button and resets the pending pair.
    const btn =
      card && target?.closest && !target.closest(CONTROL_SELECTOR)
        ? [...card.querySelectorAll("button,[role=button]")].find(
            (b) => iconOf(b) === RETURN_ICON,
          )
        : null;
    const hit: PairHit | null =
      btn && card
        ? {
            card,
            btn,
            x: event.clientX,
            y: event.clientY,
            time: now,
          }
        : null;
    const prev = this.#pending;
    this.#pending = hit;
    if (!pairMatches(prev, hit, now)) return;
    event.preventDefault();
    (hit?.btn as HTMLElement).click();
    this.#lastTrigger = now;
    this.#pending = null;
  }

  /**
   * Watch the floating layer: the card is created there and the app writes
   * width/transform on it. apply() is idempotent, so the observer's own wake-up
   * costs one no-op pass. It retries every FLOAT_RETRY_MS until `#floating`
   * exists, which it does not before the client mounts.
   */
  watchFloating(): void {
    const host = document.getElementById("floating");
    if (!host) {
      this.#retry = setTimeout(() => this.watchFloating(), FLOAT_RETRY_MS);
      return;
    }
    this.#observer = new MutationObserver(() => {
      if (this.#obsBusy) return;
      this.#obsBusy = true;
      requestAnimationFrame(() => {
        this.#obsBusy = false;
        this.schedule();
      });
    });
    this.#observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
  }

  /** attach the listeners, the timers and the window handle */
  install(): void {
    window.__stoatCardResize = cardResizeApi(this);
    this.#timer = setInterval(() => this.schedule(), TICK_MS);
    window.addEventListener("resize", this.#onResize);
    document.addEventListener("fullscreenchange", this.#onFullscreen, true);
    document.addEventListener("click", this.#onClick, true);
    document.addEventListener("dblclick", this.#onClick, true);
    this.watchFloating();
    this.schedule();
  }

  /** undo everything install() did, plus the height the resizer left behind */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#retry) clearTimeout(this.#retry);
    if (this.#raf) cancelAnimationFrame(this.#raf);
    window.removeEventListener("resize", this.#onResize);
    document.removeEventListener("fullscreenchange", this.#onFullscreen, true);
    document.removeEventListener("click", this.#onClick, true);
    document.removeEventListener("dblclick", this.#onClick, true);
    this.#observer?.disconnect();
    this.clearAll();
    this.#splitter?.remove();
    this.#splitter = null;
    delete window.__stoatCardResize;
  }

  #onResize = () => this.schedule();
  #onFullscreen = () => {
    // A fullscreen transition changes the card's layout synchronously, so clear
    // right away instead of showing a stale height.
    try {
      this.resetFullscreenLayout(true);
      this.schedule();
    } catch {
      // a view that throws here is reset by the tick
    }
  };
  #onClick = (event: MouseEvent) => this.pair(event);
}

/**
 * The `window.__stoatCardResize` handle, bound to one mounted card: the pop-out
 * and diagnostics read the ratio through it and drive apply().
 */
function cardResizeApi(card: CardResize): CardResizeApi {
  return {
    apply: () => card.apply(),
    get ratio() {
      return card.ratio;
    },
    set ratio(v: number) {
      card.ratio = v;
    },
  };
}

/**
 * The installed instance. A second mount disposes the first, mirroring the
 * patch's `if (window.__stoatCardResize) return;`: one call card at a time.
 */
let mounted: CardResize | null = null;

/**
 * Install the resizer for a mounted call card and return its disposer.
 *
 * @param voice The `useVoice()` view of the call state
 */
export function mountCardResize(voice: CardResizeVoice): () => void {
  mounted?.dispose();
  const card = (mounted = new CardResize(voice));
  card.install();
  return () => {
    card.dispose();
    if (mounted === card) mounted = null;
  };
}
