/**
 * The reload-rejoin markers, ported from the patch-web `patch-voiceadmin.js` bundle
 * patch's "reload-rejoin marker" section: the `{channel, at}` record the ladder writes
 * into `sessionStorage` every 20 s while connected and again on the way out, the
 * persistent `{channel, server, at, user}` record in `localStorage` that survives an app
 * restart for the update-relaunch rejoin (10 min TTL), the navigation record that says
 * which channel route the update rejoin already tried, and the one-shot clean-exit marker
 * `beforeunload`/`pagehide` set when the user closes or quits a live call.
 *
 * The clean-exit marker is read and deleted once at construction, so a quick reopen after
 * an intentional exit prunes the local ghost without auto-rejoining, while a crash or a
 * Task Manager kill — no unload handler runs — keeps crash-rejoin. The persistent record is
 * validated exactly the way the update-relaunch path validates it: TTL, a sane timestamp,
 * and a matching signed-in user, with a malformed, stale or wrong-account record dropped.
 *
 * Deviations from the patch:
 *   - the patch reached for `sessionStorage`, `localStorage`, `location.pathname`,
 *     `Date.now()` and `window.native` directly; `session()`, `local()`, `pathname()`,
 *     `now()` and `globals()` are injected, so a test can inject plain objects
 *   - `inCall()`, `connecting()`, `channelId()` and `onChannelPage()` come from
 *     `createStoatRtcState()` unless a dep overrides them, and `userId()` from
 *     `stoatVoiceAdminUserId()`, which returns null for a `session.userId` that is not a
 *     string where the patch stringified it
 *   - the two intervals and the four listeners the section arms sit in `stoatRejoinLadder.ts`,
 *     so this module only reads and writes the records and arms nothing of its own; there is
 *     no `dispose()`
 *   - `stampRejoin()` is the one-argument `(channel: string) => void` the `__stoatStampRejoin`
 *     global carries, so the global does not publish the two-argument `stamp()`
 *   - `markCleanExit()` takes the ladder's intent as an argument, where the patch read the
 *     section's own `callLockIntent` lexically
 */

import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatFlagChannelView,
  StoatNativeView,
  StoatTraceChannel,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminUserId,
} from "./stoatVoiceAdminGlobals";

/** Where the reload marker lives */
const REJOIN_KEY = "stoat-voice-rejoin";

/** Where the persistent rejoin record lives */
const REJOIN_PERSIST_KEY = "stoat-voice-rejoin-persist";

/** Where the navigation record lives */
const REJOIN_NAV_KEY = "stoat-voice-rejoin-nav";

/** Where the clean-exit marker lives */
const CLEAN_EXIT_KEY = "stoat-voice-clean-exit";

/** How long a persistent rejoin record is honoured, ms */
const REJOIN_PERSIST_TTL = 600000;

/** The session record: `{channel, at}`, refreshed every 20 s while in a call */
export interface StoatRejoinRecord {
  channel: string;
  at: number;
}

/** The persistent record: the channel, the server it belongs to, when it was stamped,
 * and the signed-in user it was stamped by */
export interface StoatPersistRecord {
  channel: string;
  server: string;
  at: number;
  user: string | null;
}

/** The navigation record: the channel route the update rejoin already navigated to */
export interface StoatNavRecord {
  channel: string;
  server: string;
  at: number;
}

/** What `native.update.relaunchInfo()` returned, as far as the port reads it */
export interface StoatRelaunchInfo {
  relaunchedForUpdate?: unknown;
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

/** `sessionStorage`, empty off the browser */
const defaultSession = (): StoatVoiceAdminStorage =>
  typeof sessionStorage === "undefined" ? emptyStorage() : sessionStorage;

/** `localStorage`, empty off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The clock the records measure against */
const defaultNow = (): number => Date.now();

/** The pathname, empty off the browser */
const defaultPathname = (): string =>
  typeof location === "undefined" ? "" : location.pathname;

/** Everything a test can hand the markers */
export interface StoatRejoinMarkersDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The store the reload and navigation records live in; `sessionStorage` by default */
  session?: StoatVoiceAdminStorage;
  /** The store the persistent record and the clean-exit marker live in; `localStorage`
   * by default */
  local?: StoatVoiceAdminStorage;
  /** The route the channel page check reads; `location.pathname` by default */
  pathname?: () => string;
  /** The clock the timestamps measure against; `Date.now()` by default */
  now?: () => number;
  /** Whether a call is live; the RTC state's own by default */
  inCall?: () => boolean;
  /** Whether a call is still being set up; the RTC state's own by default */
  connecting?: () => boolean;
  /** The channel the controller is on; the RTC state's own by default */
  channelId?: () => string | null;
}

/** The reload-rejoin markers */
export interface StoatRejoinMarkers {
  /** Whether a clean exit was recorded within the TTL */
  cleanExitFresh(): boolean;
  /** Drop all three records */
  clear(): void;
  /** The persistent record, validated, or null */
  readPersist(): StoatPersistRecord | null;
  /** Stamp the session record, and the persistent one when the server is known */
  stamp(channel?: string | StoatTraceChannel | null, force?: boolean): void;
  /** `window.__stoatStampRejoin(channel)`: stamp whatever channel was handed over */
  stampRejoin(channel: string): void;
  /** Record that a live call is going away on purpose, where `intent` is the ladder's
   * own: a rejoin still in flight counts as a call the user meant to leave */
  markCleanExit(intent: boolean): void;
  /** The server the channel belongs to, from the roster or the route, or null */
  channelServerId(
    ch: StoatFlagChannelView | null,
    id: string | null,
  ): string | null;
  /** Whether the route already carries the channel and the server */
  onChannelRoute(id: string, server: string): boolean;
  /** Whether a fresh session reload marker names this route's channel */
  hasReloadMarker(): boolean;
  /** The signed-in user, or null */
  userId(): string | null;
  /** The navigation record, or null */
  readNav(): StoatNavRecord | null;
  /** Remember the channel route the update rejoin navigated to */
  writeNav(channel: string, server: string): void;
  /** Drop the navigation record */
  clearNav(): void;
  /** The session reload record, or null */
  readReload(): StoatRejoinRecord | null;
  /** Drop the session reload record */
  clearReload(): void;
  /** Whether the shell reports relaunch info at all */
  hasRelaunchInfo(): boolean;
  /** What the shell reported for this launch, once per document */
  readRelaunchInfo(): Promise<StoatRelaunchInfo | null>;
}

/** Build the reload-rejoin markers over the outside world */
export function createStoatRejoinMarkers(
  deps?: StoatRejoinMarkersDeps,
): StoatRejoinMarkers {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const session = deps?.session ?? defaultSession();
  const local = deps?.local ?? defaultLocal();
  const pathname = deps?.pathname ?? defaultPathname;
  const clock = deps?.now ?? defaultNow;
  const rtc = createStoatRtcState({ globals, pathname });
  const inCall = deps?.inCall ?? rtc.inCall;
  const connecting = deps?.connecting ?? rtc.connecting;
  const currentChannelId = deps?.channelId ?? rtc.channelId;

  let cleanExitAt = 0;
  try {
    const rawClean = local.getItem(CLEAN_EXIT_KEY);
    if (rawClean) {
      cleanExitAt = Number(rawClean) || 0;
      local.removeItem(CLEAN_EXIT_KEY);
    }
  } catch {
    /* a store the read cannot reach */
  }

  /** The signed-in user the persistent record is checked against */
  const userId = (): string | null => stoatVoiceAdminUserId(local);

  /** Whether a clean exit was recorded within the TTL */
  function cleanExitFresh(): boolean {
    if (!cleanExitAt || !isFinite(cleanExitAt)) return false;
    const age = clock() - cleanExitAt;
    return age >= 0 && age <= REJOIN_PERSIST_TTL;
  }

  /** Drop all three records */
  function clear(): void {
    try {
      session.removeItem(REJOIN_KEY);
    } catch {
      /* a store the read cannot reach */
    }
    try {
      local.removeItem(REJOIN_PERSIST_KEY);
    } catch {
      /* a store the read cannot reach */
    }
    try {
      session.removeItem(REJOIN_NAV_KEY);
    } catch {
      /* a store the read cannot reach */
    }
  }

  /** The server the channel belongs to, from the roster or the route, or null */
  function channelServerId(
    ch: StoatFlagChannelView | null,
    id: string | null,
  ): string | null {
    try {
      let found: StoatFlagChannelView | null = ch;
      if (!found && id) {
        const raw = globals().__stoatState?.channels?.get?.(id);
        found =
          raw && typeof raw === "object" ? (raw as StoatFlagChannelView) : null;
      }
      if (found) {
        const raw = found.serverId || found.server_id || found.server;
        if (raw && typeof raw === "object") {
          const holder = raw as StoatTraceChannel;
          return holder.id || holder._id
            ? String(holder.id || holder._id)
            : null;
        }
        if (raw) return String(raw);
      }
    } catch {
      /* the roster may not be published yet */
    }
    try {
      if (id && rtc.onChannelPage(id)) {
        const match = /^\/server\/([^/]+)\/channel\//.exec(pathname() || "");
        if (match) return decodeURIComponent(match[1]);
      }
    } catch {
      /* the route may not be readable */
    }
    return null;
  }

  /** The persistent record, validated, or null */
  function readPersist(): StoatPersistRecord | null {
    let rec: unknown = null;
    try {
      rec = JSON.parse(local.getItem(REJOIN_PERSIST_KEY) || "null");
    } catch {
      /* a record the parse cannot read */
    }
    const drop = (): void => {
      try {
        local.removeItem(REJOIN_PERSIST_KEY);
      } catch {
        /* a store the read cannot reach */
      }
    };
    const record =
      rec && typeof rec === "object" ? (rec as Record<string, unknown>) : null;
    if (!record || !record.channel || !record.server) {
      if (record) drop();
      return null;
    }
    const at = Number(record.at);
    const age = clock() - at;
    if (!isFinite(at) || at <= 0 || age < 0 || age > REJOIN_PERSIST_TTL) {
      drop();
      return null;
    }
    const me = userId();
    // The session is not parsed yet: an unowned record cannot be attributed to
    // another account, so leave it on disk for the boot that knows the user rather
    // than dropping it on a guess. Once `me` is known, only that user's record counts.
    if (!me) return null;
    const user = record.user ? String(record.user) : "";
    if (!user || user !== String(me)) {
      drop();
      return null;
    }
    return {
      channel: String(record.channel),
      server: String(record.server),
      at,
      user,
    };
  }

  /** Stamp the session record, and the persistent one when the server is known */
  function stamp(
    channel?: string | StoatTraceChannel | null,
    force?: boolean,
  ): void {
    try {
      if (!force && !inCall()) return;
      // An active call clears any stale clean-exit flag (also one set by an
      // older crash-rejoined session before this connect).
      try {
        local.removeItem(CLEAN_EXIT_KEY);
      } catch {
        /* a store the read cannot reach */
      }
      const raw =
        channel && typeof channel === "object"
          ? channel.id || channel._id
          : channel;
      const id = raw || currentChannelId();
      if (!id) return;
      const now = clock();
      session.setItem(REJOIN_KEY, JSON.stringify({ channel: id, at: now }));
      const server = channelServerId(null, id);
      const user = userId();
      if (server) {
        const rec: Record<string, unknown> = {
          channel: String(id),
          server,
          at: now,
        };
        if (user) rec.user = user;
        local.setItem(REJOIN_PERSIST_KEY, JSON.stringify(rec));
      }
    } catch {
      /* a store the write cannot reach */
    }
  }

  /** `window.__stoatStampRejoin(channel)`: stamp whatever channel was handed over */
  const stampRejoin = (channel: string): void => {
    stamp(channel, true);
  };

  /** Record that a live call is going away on purpose */
  function markCleanExit(intent: boolean): void {
    try {
      if (inCall() || connecting() || intent) {
        local.setItem(CLEAN_EXIT_KEY, String(clock()));
      }
    } catch {
      /* a store the write cannot reach */
    }
  }

  /** Whether the route already carries the channel and the server */
  function onChannelRoute(id: string, server: string): boolean {
    try {
      const route = decodeURIComponent(pathname() || "");
      return route.indexOf("/server/" + server + "/channel/" + id) >= 0;
    } catch {
      /* the route may not be readable */
    }
    return false;
  }

  /** Whether a fresh session reload marker names this route's channel */
  function hasReloadMarker(): boolean {
    try {
      const rec = JSON.parse(session.getItem(REJOIN_KEY) || "null");
      return !!(rec && rec.channel && rtc.onChannelPage(rec.channel));
    } catch {
      /* a record the parse cannot read */
    }
    return false;
  }

  /** The session reload record, or null */
  function readReload(): StoatRejoinRecord | null {
    try {
      const rec = JSON.parse(session.getItem(REJOIN_KEY) || "null");
      if (!rec || !rec.channel) return null;
      return { channel: String(rec.channel), at: Number(rec.at) || 0 };
    } catch {
      /* a record the parse cannot read */
    }
    return null;
  }

  /** Drop the session reload record */
  function clearReload(): void {
    try {
      session.removeItem(REJOIN_KEY);
    } catch {
      /* a store the read cannot reach */
    }
  }

  /** The navigation record, or null */
  function readNav(): StoatNavRecord | null {
    try {
      const rec = JSON.parse(session.getItem(REJOIN_NAV_KEY) || "null");
      if (!rec) return null;
      return rec as StoatNavRecord;
    } catch {
      /* a record the parse cannot read */
    }
    return null;
  }

  /** Remember the channel route the update rejoin navigated to */
  function writeNav(channel: string, server: string): void {
    try {
      session.setItem(
        REJOIN_NAV_KEY,
        JSON.stringify({ channel, server, at: clock() }),
      );
    } catch {
      /* a store the write cannot reach */
    }
  }

  /** Drop the navigation record */
  function clearNav(): void {
    try {
      session.removeItem(REJOIN_NAV_KEY);
    } catch {
      /* a store the read cannot reach */
    }
  }

  /** `window.native.update`, or null when the shell does not carry it */
  function relaunchUpdate(): StoatNativeView["update"] | null {
    const nat = globals().native;
    return nat ? (nat.update ?? null) : null;
  }

  /** Whether the shell reports relaunch info at all */
  function hasRelaunchInfo(): boolean {
    const nat = relaunchUpdate();
    return !!nat && typeof nat.relaunchInfo === "function";
  }

  let relaunchInfoPromise: Promise<StoatRelaunchInfo | null> | null = null;

  /** What the shell reported for this launch, once per document */
  function readRelaunchInfo(): Promise<StoatRelaunchInfo | null> {
    if (!relaunchInfoPromise) {
      relaunchInfoPromise = (async () => {
        try {
          const nat = relaunchUpdate();
          if (!nat || typeof nat.relaunchInfo !== "function") return null;
          const info = await nat.relaunchInfo?.();
          return info && typeof info === "object"
            ? (info as StoatRelaunchInfo)
            : null;
        } catch {
          /* the shell may not answer */
        }
        return null;
      })();
    }
    return relaunchInfoPromise;
  }

  return {
    cleanExitFresh,
    clear,
    readPersist,
    stamp,
    stampRejoin,
    markCleanExit,
    channelServerId,
    onChannelRoute,
    hasReloadMarker,
    userId,
    readNav,
    writeNav,
    clearNav,
    readReload,
    clearReload,
    hasRelaunchInfo,
    readRelaunchInfo,
  };
}
