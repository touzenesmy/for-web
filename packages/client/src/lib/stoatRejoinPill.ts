/**
 * The reconnect pill, ported from the patch-web `patch-voiceadmin.js` bundle
 * patch's "reconnect pill" section: the small floating status ("Reconnecting to
 * voice in 5s · attempt 2/6") over the call, inline-styled so it does not depend
 * on the app's stylesheet, with a Cancel button that stops the retry ladder.
 *
 * The patch is a section of one bundle: `showPill`, `hidePill`, `flashPill` and
 * the module-local `pill`, `pillText` and `pillHideTimer` become one factory, and
 * the hide is published as `window.__stoatRejoinPillHide` by the installer.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document` and `setTimeout` directly;
 *     `globals()`, `document` and `timers` are injected, so a test can inject a
 *     plain object and a fake timer set
 *   - the pill is appended to `document.body ?? document.documentElement`, so a
 *     document with no body still lands
 *   - the patch's `flashPill` cleared the pending hide twice (once inside
 *     `showPill`, once itself); the port clears it once, then arms it
 *   - `dispose()` clears the pending hide and removes the pill, which the patch
 *     left on the page
 */

import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How long a flash stays up when it is not told, ms */
const FLASH_MS = 4000;

/** Everything the pill reads from the outside world */
export interface StoatRejoinPillDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document to build in; `document` by default, null off the browser */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
}

/** The pill */
export interface StoatRejoinPill {
  /** Put the text up */
  show(text: string): void;
  /** Put it away */
  hide(): void;
  /** Put the text up and take it away again after `ms` */
  flash(text: string, ms?: number): void;
  /** The element, or null when nothing has built it */
  element(): HTMLElement | null;
  /** Unwind: the pending hide, then the pill */
  dispose(): void;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** Build the pill over the document */
export function createStoatRejoinPill(
  deps?: StoatRejoinPillDeps,
): StoatRejoinPill {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;

  let pill: HTMLElement | null = null;
  let pillText: HTMLElement | null = null;
  let hideTimer: StoatVoiceAdminTimerHandle | null = null;

  function ensurePill(): HTMLElement | null {
    if (pill && pill.isConnected) return pill;
    if (!doc) return null;
    const el = doc.createElement("div");
    el.id = "stoat-rejoin-pill";
    el.style.cssText = [
      "position:fixed",
      "left:16px",
      "bottom:16px",
      "z-index:2147483000",
      "display:none",
      "align-items:center",
      "gap:8px",
      "max-width:360px",
      "padding:7px 11px",
      "border-radius:8px",
      "font:12px/1.35 system-ui,sans-serif",
      "background:var(--md-sys-color-surface-container-high,#1d1d24)",
      "color:var(--md-sys-color-on-surface,#e6e6ea)",
      "border:1px solid color-mix(in srgb,currentColor 16%,transparent)",
      "box-shadow:0 6px 20px rgba(0,0,0,.45)",
    ].join(";");
    const icon = doc.createElement("span");
    icon.className = "material-symbols-outlined";
    icon.textContent = "sync";
    icon.style.cssText = "font-size:16px;opacity:.7";
    const text = doc.createElement("span");
    const cancel = doc.createElement("button");
    cancel.textContent = "Cancel";
    cancel.title = "Stop trying to reconnect";
    cancel.style.cssText =
      "all:unset;cursor:pointer;opacity:.7;text-decoration:underline;font:inherit;padding:0 2px";
    cancel.onclick = (event?: Event) => {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      globals().__stoatCancelReconnect?.();
    };
    el.append(icon, text, cancel);
    (doc.body ?? doc.documentElement).append(el);
    pill = el;
    pillText = text;
    return el;
  }

  function clearTimer(): void {
    if (hideTimer !== null) {
      timers.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function show(text: string): void {
    try {
      clearTimer();
      ensurePill();
      if (pillText) pillText.textContent = text;
      if (pill) pill.style.display = "flex";
    } catch {
      /* the document may be gone */
    }
  }

  function hide(): void {
    try {
      clearTimer();
      if (pill) pill.style.display = "none";
    } catch {
      /* the pill may be gone */
    }
  }

  function flash(text: string, ms?: number): void {
    show(text);
    clearTimer();
    hideTimer = timers.timeout(() => {
      hideTimer = null;
      hide();
    }, ms || FLASH_MS);
  }

  function dispose(): void {
    clearTimer();
    pill?.remove();
    pill = null;
    pillText = null;
  }

  return { show, hide, flash, element: () => pill, dispose };
}
