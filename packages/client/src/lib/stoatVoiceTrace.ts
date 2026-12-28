/**
 * The action/state trace, ported from the patch-web `patch-voiceadmin.js`
 * bundle patch's "action/state trace" section: the ring buffer of the
 * voice-state pipeline (toggles, reports, RTC events, the sidebar icon's
 * computed value), persisted in `sessionStorage` so a reload does not erase it,
 * the four readers `window.__stoatVoiceTrace()` / `__stoatVoiceTraceDump()` /
 * `__stoatVoiceTraceClear()` and the uploader `window.__stoatTraceUpload()`
 * that posts the ring to the voice-admin service so a failure can be inspected
 * server-side without copy/paste.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `sessionStorage`, `localStorage`,
 *     `fetch`, `location`, `navigator` and `console` directly; every read is an
 *     injected dep (`globals()`, `session`, `local`, `fetch`, `href`,
 *     `userAgent`, `log`, `clipboard`) with the browser default, so a test can
 *     inject plain objects and assert the payload
 *   - the patch inlined `BUILD`, the sha256 over the injected bundles computed
 *     at deploy time; this takes `build()` instead, which the installer resolves
 *     through `collectBuildStamp()` and which is `null` until the stamp lands
 *   - the patch read `JSON.parse(localStorage.auth).session.token` inline for the
 *     upload header; the token is read through the shared
 *     `stoatVoiceAdminSessionToken()`, which the admin core uses too
 *   - the patch read `ch.id || ch._id` into `channel`, which can be `undefined`
 *     when neither field exists; `channelId()` normalises it to `null`
 *   - `window.__stoatTrace` is one method here; the patch's `window.__stoatVT`
 *     ring and its 400-entry cap stay the same
 *
 * The ring cap, the persist cap, the flush debounce and the snippet limits are
 * the patch's: 400 entries in memory, the last 300 written to storage, 200 read
 * by a snapshot, 120 uploaded.
 */

import type {
  StoatTraceChannel,
  StoatTraceEntry,
  StoatTraceSnapshot,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminSessionToken,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** Where the ring is persisted */
const TRACE_KEY = "stoat-vt";

/** The voice-admin endpoint the trace is uploaded to */
const UPLOAD_PATH = "/voice-admin/client-trace";

/** How many entries the ring holds in memory */
const RING_CAP = 400;

/** How many of them survive a reload */
const PERSIST_CAP = 300;

/** How long after the last push the ring is written, ms */
const FLUSH_MS = 250;

/** How many entries a snapshot reads when it is not told */
const SNAPSHOT_LIMIT = 200;

/** How many entries an upload carries */
const UPLOAD_LIMIT = 120;

/** The response the trace upload needs (`ok` only) */
export interface StoatTraceResponse {
  ok: boolean;
}

/** The upload request */
export interface StoatTraceRequestInit {
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** The fetch the trace and the upload use */
export type StoatTraceFetch = (
  url: string,
  init: StoatTraceRequestInit,
) => Promise<StoatTraceResponse>;

/** The clipboard the dump copies to, when the environment has one */
export interface StoatClipboard {
  writeText(text: string): Promise<void>;
}

/** Everything the trace reads from the outside world */
export interface StoatVoiceTraceDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** `sessionStorage`, where the ring is persisted */
  session?: StoatVoiceAdminStorage;
  /** `localStorage`, where the auth token lives */
  local?: StoatVoiceAdminStorage;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The fetch the upload posts through */
  fetch?: StoatTraceFetch;
  /** The console line the dump prints; the real one by default */
  log?: (text: string) => void;
  /** The clipboard the dump copies to; `navigator.clipboard` by default */
  clipboard?: StoatClipboard | null;
  /** `location.href`, per snapshot */
  href?: () => string;
  /** `navigator.userAgent`, per snapshot */
  userAgent?: () => string;
  /** The build stamp, `null` until it resolves */
  build?: () => string | null;
  /** `Date.now()`, for the entry and snapshot timestamps */
  now?: () => number;
}

/** The trace module */
export interface StoatVoiceTrace {
  /** One ring entry, `window.__stoatTrace(kind, data)` */
  push(kind: string, data?: Record<string, unknown>): void;
  /** The ring, the whole of it or the last `limit` entries */
  entries(limit?: number): StoatTraceEntry[];
  /** `window.__stoatVoiceTrace(limit)`: the snapshot, or `{ error }` */
  voiceTrace(limit?: number): StoatTraceSnapshot;
  /** `window.__stoatTraceUpload(reason)`: post the ring, no channel, no upload */
  upload(reason: string): void;
  /** `window.__stoatVoiceTraceDump()`: print, copy and return the snapshot */
  dump(): string;
  /** `window.__stoatVoiceTraceClear()`: drop the ring and the persisted copy */
  clear(): void;
  /** Read the persisted ring back, as the patch does at load */
  hydrate(): void;
  /** Unwind: the pending flush */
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
const defaultStorage = (
  read: () => Storage | undefined,
): StoatVoiceAdminStorage => {
  const store = read();
  if (!store) return emptyStorage();
  return store as unknown as StoatVoiceAdminStorage;
};

const defaultSession = (): StoatVoiceAdminStorage =>
  defaultStorage(() =>
    typeof sessionStorage === "undefined" ? undefined : sessionStorage,
  );

const defaultLocal = (): StoatVoiceAdminStorage =>
  defaultStorage(() =>
    typeof localStorage === "undefined" ? undefined : localStorage,
  );

/** The real timers */
const defaultTimers: StoatVoiceAdminTimers = stoatVoiceAdminTimers;

/** The real fetch */
const defaultFetch: StoatTraceFetch = (url, init) =>
  fetch(url, init) as Promise<StoatTraceResponse>;

/** The real console */
const defaultLog = (text: string): void => {
  if (typeof console !== "undefined") console.log(text);
};

/** The clipboard the dump copies to */
const defaultClipboard = (): StoatClipboard | null => {
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & { clipboard?: StoatClipboard | null };
  return nav.clipboard ?? null;
};

/** The href the snapshot reports */
const defaultHref = (): string =>
  typeof location === "undefined" ? "" : location.href;

/** The user agent the snapshot reports */
const defaultUserAgent = (): string =>
  typeof navigator === "undefined" ? "" : navigator.userAgent;

/** The id the trace reads off a channel: `ch.id || ch._id` */
const channelId = (channel: StoatTraceChannel | null): string | null =>
  channel?.id || channel?._id || null;

/** Build the trace over the outside world */
export function createStoatVoiceTrace(
  deps?: StoatVoiceTraceDeps,
): StoatVoiceTrace {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const session = deps?.session ?? defaultSession();
  const local = deps?.local ?? defaultLocal();
  const timers = deps?.timers ?? defaultTimers;
  const fetchTrace = deps?.fetch ?? defaultFetch;
  const log = deps?.log ?? defaultLog;
  const clipboard =
    deps?.clipboard === undefined ? defaultClipboard() : deps.clipboard;
  const href = deps?.href ?? defaultHref;
  const userAgent = deps?.userAgent ?? defaultUserAgent;
  const build = deps?.build ?? (() => null);
  const now = deps?.now ?? (() => Date.now());

  let flush: StoatVoiceAdminTimerHandle | null = null;

  function writeRing(): void {
    try {
      session.setItem(TRACE_KEY, JSON.stringify(ring().slice(-PERSIST_CAP)));
    } catch {
      /* the ring may be gone, or storage may be full */
    }
  }

  /** The ring, creating it on first push */
  function ring(): StoatTraceEntry[] {
    const g = globals();
    return g.__stoatVT ?? (g.__stoatVT = []);
  }

  function push(kind: string, data?: Record<string, unknown>): void {
    try {
      const t = now();
      const arr = ring();
      arr.push({ t, iso: new Date(t).toISOString(), kind, ...(data ?? {}) });
      if (arr.length > RING_CAP) arr.splice(0, arr.length - RING_CAP);
      if (!globals().__stoatVTPending) {
        globals().__stoatVTPending = true;
        flush = timers.timeout(() => {
          globals().__stoatVTPending = false;
          writeRing();
        }, FLUSH_MS);
      }
    } catch {
      /* bookkeeping only */
    }
  }

  function entries(limit?: number): StoatTraceEntry[] {
    const arr = globals().__stoatVT ?? [];
    return limit === undefined ? arr.slice() : arr.slice(-limit);
  }

  function voiceTrace(limit?: number): StoatTraceSnapshot {
    try {
      const rtc = globals().__stoatRtc;
      const ch = rtc?.channel?.() ?? null;
      return {
        at: new Date(now()).toISOString(),
        build: build(),
        href: href(),
        ua: userAgent(),
        call: rtc
          ? {
              channel: channelId(ch),
              state: rtc.state?.(),
              deafen: !!rtc.deafen?.(),
              mic: !!rtc.microphone?.(),
              layout: rtc.layout ? rtc.layout() : null,
            }
          : null,
        entries: entries(limit ? limit : SNAPSHOT_LIMIT),
      };
    } catch (e) {
      return { error: String(e) };
    }
  }

  function upload(reason: string): void {
    try {
      const rtc = globals().__stoatRtc;
      const ch = rtc?.channel?.() ?? null;
      if (!ch) return;
      const token = stoatVoiceAdminSessionToken(local);
      const payload = {
        reason,
        build: build(),
        call: {
          channel: channelId(ch),
          state: rtc?.state?.(),
          deafen: !!rtc?.deafen?.(),
          mic: !!rtc?.microphone?.(),
        },
        entries: entries(UPLOAD_LIMIT),
      };
      fetchTrace(UPLOAD_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-Token": token ?? "",
        },
        body: JSON.stringify(payload),
      }).catch(() => {
        /* the upload is best-effort */
      });
    } catch {
      /* no channel, no token, no upload */
    }
  }

  function dump(): string {
    try {
      const out = JSON.stringify(voiceTrace(), null, 1);
      log(out);
      try {
        /* the patch leaves the promise to the console */
        clipboard?.writeText(out).catch(() => undefined);
      } catch {
        /* no clipboard */
      }
      return out;
    } catch (e) {
      return "trace dump failed: " + String(e);
    }
  }

  function clear(): void {
    try {
      globals().__stoatVT = [];
      session.removeItem(TRACE_KEY);
    } catch {
      /* the ring may already be gone */
    }
  }

  function hydrate(): void {
    try {
      const prev = JSON.parse(session.getItem(TRACE_KEY) ?? "[]") as unknown;
      if (Array.isArray(prev)) globals().__stoatVT = prev.slice(-PERSIST_CAP);
    } catch {
      /* a corrupt ring is dropped */
    }
  }

  function dispose(): void {
    if (flush !== null) {
      timers.clearTimeout(flush);
      flush = null;
    }
  }

  return { push, entries, voiceTrace, upload, dump, clear, hydrate, dispose };
}
