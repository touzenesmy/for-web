/**
 * The voice-admin core and its dialog, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch: the four admin endpoints
 * `window.__voiceAdmin` posts to the voice-admin service (`/state`, `/kick`,
 * `/move`, `/server-deafen`), the shared `GET` the AFK watcher and the two
 * server-flag mirrors read through, the `X-Session-Token` read off
 * `localStorage.auth`, the channel and user names the roster resolves through
 * `window.__stoatState`,
 * and the dialog the roster rows open — backdrop, card, list and error footer —
 * styled with the app's own design tokens so it follows the theme.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `localStorage`, `fetch` and `document`
 *     directly; every read is an injected dep (`globals()`, `local`, `fetch`,
 *     `document`) with the browser default, so a test can inject plain objects
 *   - the patch's bundle-level `call(path)` was one arrow function the whole
 *     section shared; `stoatVoiceAdminCall()` builds it once per caller, with the
 *     same `X-Session-Token`, the same `no session` throw and the same `error` /
 *     status fallback, and `createStoatVoiceAdminCore()` keeps its own for the
 *     four endpoints
 *   - the drag-and-drop and the UI dialogs post bodies as well as reading, so
 *     `stoatVoiceAdminPost(path, body)` builds the same call with a `POST` when
 *     there is a body and a `GET` when there is none, the way the core's own
 *     `call()` does
 *   - the patch's `token()` returned `JSON.parse(localStorage.auth).session.token`
 *     and returned `null` on a parse failure; this reads it through the shared
 *     `stoatVoiceAdminSessionToken()` and `call()` throws `no session` when there
 *     is none
 *   - the patch read `c.name` / `u.displayName` straight off the channel or user
 *     out of the client's store; `StoatStateView` types those reads as `unknown`,
 *     so `textOf()` narrows at runtime — the same reads, `displayName` included
 *   - the patch appended the dialog to `document.body` and the stylesheet to
 *     `document.head`; this appends the dialog to `document.body ??
 *     document.documentElement` so a document with no body still lands
 *   - the patch's `window.__voiceAdmin` was one object literal of arrow
 *     functions; `createStoatVoiceAdminCore()` builds the same four methods once,
 *     with the two name lookups the roster needs beside them
 */

import type {
  StoatStateView,
  StoatVoiceAdminApi,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminSessionToken,
} from "./stoatVoiceAdminGlobals";

/** Where the admin endpoints live */
const BASE = "/voice-admin";

/** The stylesheet the dialog carries, injected once as `#va-css` */
const CSS_ID = "va-css";

/** The stylesheet, styled with the app's own design tokens */
const CSS = [
  ".va-backdrop{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;",
  "background:color-mix(in srgb,#000 55%,transparent);backdrop-filter:blur(3px);font:13px/1.45 system-ui,sans-serif}",
  ".va-card{width:370px;max-width:calc(100vw - 40px);padding:16px 16px 12px;border-radius:var(--borderRadius-lg,14px);",
  "background:var(--md-sys-color-surface-container-high,#1d1d24);color:var(--md-sys-color-on-surface,#e6e6ea);",
  "box-shadow:0 18px 48px rgba(0,0,0,.55);border:1px solid color-mix(in srgb,currentColor 12%,transparent)}",
  ".va-title{font-size:14px;font-weight:600;margin:0 0 2px}",
  ".va-sub{font-size:12px;opacity:.65;margin:0 0 12px}",
  ".va-list{display:flex;flex-direction:column;gap:3px;max-height:46vh;overflow:auto}",
  ".va-chan{display:flex;align-items:center;gap:9px;width:100%;padding:8px 10px;border-radius:9px;border:1px solid transparent;",
  "background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s ease,border-color .12s ease}",
  ".va-chan:hover{background:color-mix(in srgb,currentColor 10%,transparent);border-color:color-mix(in srgb,currentColor 16%,transparent)}",
  ".va-chan .material-symbols-outlined{font-size:18px;opacity:.75}",
  ".va-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".va-count{font-size:11px;opacity:.55;font-variant-numeric:tabular-nums}",
  ".va-foot{display:flex;align-items:center;gap:10px;margin-top:12px}",
  ".va-err{flex:1;color:#ff8f8f;font-size:12px;min-height:1em}",
  ".va-btn{padding:6px 12px;border-radius:9px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);",
  "background:transparent;color:inherit;font:inherit;cursor:pointer}",
  ".va-btn:hover{background:color-mix(in srgb,currentColor 8%,transparent)}",
].join("");

/** The response an endpoint returns (`ok`, `status` and the parsed body) */
export interface StoatVoiceAdminResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The request an endpoint sends */
export interface StoatVoiceAdminRequestInit {
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** The fetch the endpoints post through */
export type StoatVoiceAdminFetch = (
  url: string,
  init: StoatVoiceAdminRequestInit,
) => Promise<StoatVoiceAdminResponse>;

/** Everything the core reads from the outside world */
export interface StoatVoiceAdminCoreDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** `localStorage`, where the session token lives */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** Everything the dialog reads from the outside world */
export interface StoatVoiceAdminDialogDeps {
  /** The document to build in; `document` by default, null off the browser */
  document?: Document | null;
}

/** The voice-admin core: `window.__voiceAdmin` and the name lookups */
export interface StoatVoiceAdminCore extends StoatVoiceAdminApi {
  /** The channel's name, or its id when the store does not have it */
  chanName(id: string): string;
  /** The user's display name, or their username, or their id */
  userName(id: string): string;
}

/** The dialog: one backdrop, one Escape, one pointerdown-outside to close */
export interface StoatVoiceAdminDialog {
  /** Open the dialog over `card`, closing whatever was open */
  open(card: Element): Element | null;
  /** Close it, and drop the Escape listener */
  close(): void;
  /** Build an element with a class and, when given, its text */
  mk(tag: string, cls?: string, text?: string): HTMLElement;
  /** The error card the rows fall back to */
  error(title: string, message: string): void;
  /** Unwind: the open dialog */
  dispose(): void;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The empty store, off the browser */
const emptyLocal = (): StoatVoiceAdminStorage => {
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

/** `localStorage`, where the auth lives, or the empty store off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyLocal() : localStorage;

/** The real fetch */
const defaultFetch: StoatVoiceAdminFetch = (url, init) =>
  fetch(url, init) as Promise<StoatVoiceAdminResponse>;

/** One string field of a value the store did not type, `null` when it is not one */
const textOf = (source: unknown, key: string): string | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
};

/** The id a name falls back to */
const shortId = (id: string): string => String(id).slice(0, 8) + "…";

/** Build the admin core over the outside world */
export function createStoatVoiceAdminCore(
  deps?: StoatVoiceAdminCoreDeps,
): StoatVoiceAdminCore {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const local = deps?.local ?? defaultLocal();
  const fetchAdmin = deps?.fetch ?? defaultFetch;

  /** `localStorage.auth`, `session.token`, or null */
  const token = (): string | null => stoatVoiceAdminSessionToken(local);

  /** `window.__stoatState`, the `Client` `src/lib/events/v1.ts` publishes */
  const client = (): StoatStateView | null | undefined =>
    globals().__stoatState;

  async function call(path: string, body: object | null): Promise<unknown> {
    const t = token();
    if (!t) throw new Error("no session");
    const res = await fetchAdmin(BASE + path, {
      method: body ? "POST" : "GET",
      headers: { "X-Session-Token": t, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(textOf(payload, "error") ?? String(res.status));
    }
    return res.json();
  }

  function chanName(id: string): string {
    try {
      const found = client()?.channels?.get?.(id);
      return textOf(found, "name") ?? shortId(id);
    } catch {
      /* the store may not have the channel */
    }
    return shortId(id);
  }

  function userName(id: string): string {
    try {
      const found = client()?.users?.get?.(id);
      return (
        textOf(found, "displayName") ?? textOf(found, "username") ?? shortId(id)
      );
    } catch {
      /* the store may not have the user */
    }
    return shortId(id);
  }

  return {
    state: () => call("/state", null),
    kick: (channel, user, seconds) =>
      call(
        "/kick",
        Object.assign({}, channel ? { channel } : null, { user, seconds }),
      ),
    move: (from, to, user) =>
      call("/move", from ? { from, to, user } : { to, user }),
    deafen: (user, deafened, server) =>
      call(
        "/server-deafen",
        Object.assign({}, server ? { server } : null, { user, deafened }),
      ),
    chanName,
    userName,
  };
}

/** The GET the AFK watcher and the two mirrors read through */
export type StoatVoiceAdminCall = (path: string) => Promise<unknown>;

/** Everything the shared GET reads from the outside world */
export interface StoatVoiceAdminCallDeps {
  /** `localStorage`, where the session token lives */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** Build the shared GET over the outside world */
export function stoatVoiceAdminCall(
  deps?: StoatVoiceAdminCallDeps,
): StoatVoiceAdminCall {
  const local = deps?.local ?? defaultLocal();
  const fetchAdmin = deps?.fetch ?? defaultFetch;

  return async (path: string) => {
    const t = stoatVoiceAdminSessionToken(local);
    if (!t) throw new Error("no session");
    const res = await fetchAdmin(BASE + path, {
      method: "GET",
      headers: { "X-Session-Token": t, "Content-Type": "application/json" },
      body: undefined,
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(textOf(payload, "error") ?? String(res.status));
    }
    return res.json();
  };
}

/** The POST the drag-and-drop and the UI dialogs post through */
export type StoatVoiceAdminPost = (
  path: string,
  body: object | null,
) => Promise<unknown>;

/** Build the shared POST over the outside world */
export function stoatVoiceAdminPost(
  deps?: StoatVoiceAdminCallDeps,
): StoatVoiceAdminPost {
  const local = deps?.local ?? defaultLocal();
  const fetchAdmin = deps?.fetch ?? defaultFetch;

  return async (path: string, body: object | null) => {
    const t = stoatVoiceAdminSessionToken(local);
    if (!t) throw new Error("no session");
    const res = await fetchAdmin(BASE + path, {
      method: body ? "POST" : "GET",
      headers: { "X-Session-Token": t, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(textOf(payload, "error") ?? String(res.status));
    }
    return res.json();
  };
}

/** Build the dialog over the document */
export function createStoatVoiceAdminDialog(
  deps?: StoatVoiceAdminDialogDeps,
): StoatVoiceAdminDialog {
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;

  let dialog: Element | null = null;

  function ensureCss(): void {
    if (!doc) return;
    if (doc.getElementById(CSS_ID)) return;
    const el = doc.createElement("style");
    el.id = CSS_ID;
    el.textContent = CSS;
    doc.head.append(el);
  }

  function close(): void {
    if (!dialog) return;
    dialog.remove();
    dialog = null;
    doc?.removeEventListener("keydown", onKey);
  }

  function onKey(event: Event): void {
    if ((event as KeyboardEvent).key === "Escape") close();
  }

  function open(card: Element): Element | null {
    close();
    if (!doc) return null;
    ensureCss();
    const backdrop = doc.createElement("div");
    backdrop.className = "va-backdrop";
    backdrop.append(card);
    backdrop.addEventListener("pointerdown", (event: Event) => {
      if (event.target === backdrop) close();
    });
    doc.addEventListener("keydown", onKey);
    (doc.body ?? doc.documentElement).append(backdrop);
    dialog = backdrop;
    return backdrop;
  }

  function mk(tag: string, cls?: string, text?: string): HTMLElement {
    if (!doc) throw new Error("no document");
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function error(title: string, message: string): void {
    const card = mk("div", "va-card");
    card.append(mk("p", "va-title", title), mk("p", "va-sub", message));
    const foot = mk("div", "va-foot");
    const ok = mk("button", "va-btn", "Close");
    ok.onclick = close;
    foot.append(mk("span", "va-err"), ok);
    card.append(foot);
    open(card);
  }

  return {
    open,
    close,
    mk,
    error,
    dispose: close,
  };
}
