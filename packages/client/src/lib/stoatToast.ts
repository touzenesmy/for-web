/**
 * The move notice and the toast, ported from the patch-web `patch-voiceadmin.js`
 * bundle patch's "voice activity and move notice" section: AFK detection lives in
 * voice-admin and needs to know when *you* last spoke, so the server writes
 * `{reason, channel, at}` just before an AFK move. Only the caller can read their own
 * record, and only a fresh record for *this* channel is shown, so a moderator move
 * never gets labelled AFK — which is why the notice reads `GET /afk/last` and checks
 * the channel and the age the server sent. A local clock that is hours off must not
 * hide a fresh reason, so the age is the server's own measure and not a subtraction.
 *
 * The toast is the notice's own chrome: one fixed pill at the bottom of the viewport,
 * styled with the app's design tokens, appended to `document.body`, and removed once
 * its `ms` have passed. `moved()` raises it through this module rather than through
 * the `__stoatToast` global the patch called back into, so a mount that published the
 * global and one that did not both raise the same notice.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`, `fetch` and
 *     `setTimeout` directly; `document`, `local`, `fetch` and `timers` are injected, so
 *     a test can inject plain objects and fake timers
 *   - `moved()` calls its own `toast()`; the patch called `window.__stoatToast` and
 *     guarded on it being there, so the notice would have been silent on a mount that
 *     had not published it
 *   - the removal timers are tracked and cleared by `dispose()`, so an unwound mount
 *     leaves no pill in the document
 *   - the pill carries `class="stoat-toast"`, which the patch's element did not, so a
 *     test and a stylesheet can find one
 *   - `channel.name` is read through a narrowing helper, because `moved()` takes the
 *     channel as `unknown`
 */

import type {
  StoatVoiceAdminFetch,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import type {
  StoatAfkLastRecord,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminSessionToken,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** Where the admin endpoints live */
const ADMIN_BASE = "/voice-admin";

/** How long a notice stays up when the caller says nothing, ms */
const TOAST_MS = 5000;

/** How long the move notice and its AFK reason stay up, ms */
const MOVED_TOAST_MS = 9000;

/** How recent an AFK move has to be for the reason to be shown, ms */
const AFK_REASON_MS = 60000;

/** The endpoint the last move's reason is read from */
const AFK_LAST_PATH = "/afk/last";

/** The class the pill carries, so a test or a stylesheet can find one */
const TOAST_CLASS = "stoat-toast";

/** The notice's chrome, one fixed pill at the bottom of the viewport */
const TOAST_CSS = [
  "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;",
  "padding:9px 13px;border-radius:9px;pointer-events:none;",
  "background:var(--md-sys-color-surface-container-high,#1d1d24);color:var(--md-sys-color-on-surface,#e6e6ea);",
  "border:1px solid color-mix(in srgb,currentColor 16%,transparent);box-shadow:0 10px 28px rgba(0,0,0,.5);",
  "font:12px/1.4 system-ui,sans-serif",
].join("");

/** What the move notice says when the channel has no name */
const MOVED_FALLBACK_NAME = "another channel";

/** The notice raised for a move */
const MOVED_PREFIX = "You were moved to ";

/** The reason notice's own two ends */
const AFK_PREFIX = "AFK: ";
const AFK_SUFFIX = " (moved to ";

/** Everything a test can hand the toast */
export interface StoatToastDeps {
  /** The document to build in; `document` by default, null off the browser */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `localStorage`, where the session token lives */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** The move notice and the toast: the notice, the pill, the reason */
export interface StoatToast {
  /** Raise one notice, up for `ms` or for 5 s */
  toast(text: string, ms?: number): void;
  /** The controller followed a private move: notice, then the AFK reason */
  moved(channel: unknown, channelId: string): void;
  /** Unwind: every removal timer */
  dispose(): void;
}

/** The empty store, off the browser */
const emptyStorage = (): StoatVoiceAdminStorage => {
  let value: string | null = null;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};

/** The store for a key, empty off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The real fetch */
const defaultFetch: StoatVoiceAdminFetch = (url, init) =>
  fetch(url, init) as Promise<StoatVoiceAdminResponse>;

/** One string field of a value the store did not type, `null` when it is not one */
const textOf = (source: unknown, key: string): string | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
};

/** Build the notice and the pill over the outside world */
export function createStoatToast(deps?: StoatToastDeps): StoatToast {
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const local = deps?.local ?? defaultLocal();
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const fetchAdmin = deps?.fetch ?? defaultFetch;

  /** `localStorage.auth`, `session.token`, or null */
  const token = (): string | null => stoatVoiceAdminSessionToken(local);

  const removals: StoatVoiceAdminTimerHandle[] = [];

  function toast(text: string, ms?: number): void {
    try {
      if (!doc) return;
      const el = doc.createElement("div");
      el.className = TOAST_CLASS;
      el.textContent = text;
      el.style.cssText = TOAST_CSS;
      (doc.body ?? doc.documentElement).append(el);
      removals.push(
        timers.timeout(() => {
          el.remove();
        }, ms ?? TOAST_MS),
      );
    } catch {
      /* a document with nowhere to append raises nothing */
    }
  }

  function moved(channel: unknown, channelId: string): void {
    const name = textOf(channel, "name") ?? MOVED_FALLBACK_NAME;
    toast(MOVED_PREFIX + name);
    try {
      fetchAdmin(ADMIN_BASE + AFK_LAST_PATH, {
        method: "GET",
        headers: { "X-Session-Token": token() ?? "" },
        body: undefined,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((body) => {
          const last = (body as StoatAfkLastRecord | null) ?? null;
          if (!last || !last.reason) return;
          if (last.channel !== channelId) return;
          const age = typeof last.age === "number" ? last.age : Infinity;
          if (!(age <= AFK_REASON_MS)) return;
          toast(
            AFK_PREFIX + last.reason + AFK_SUFFIX + name + ")",
            MOVED_TOAST_MS,
          );
        })
        .catch(() => undefined);
    } catch {
      /* the first notice already went up */
    }
  }

  function dispose(): void {
    for (const handle of removals) timers.clearTimeout(handle);
    removals.length = 0;
  }

  return { toast, moved, dispose };
}
