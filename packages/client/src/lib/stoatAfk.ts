/**
 * The AFK watcher, ported from the patch-web `patch-voiceadmin.js` bundle patch's
 * "AFK: the channel stops publishing" section: the service revokes `can_publish`
 * for everyone in the AFK channel, so the microphone, the camera and the screen
 * share all stop, and the client's two jobs are to say why once the local user
 * walks in, and to leave the microphone the way the user had it once they walk out
 * — a server cannot re-apply their preference for them. The 30 s cache of
 * `GET /afk` is also the refresh cadence of `__stoatAfkChannel`, which is what the
 * context menu's "Allow speech in AFK" gate reads, so there is no second timer.
 *
 * The patch is a section of one bundle: the 2 s interval the patch armed next to
 * `window.__stoatAfkWatch` is armed by the factory, and `dispose()` clears it.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `Date.now()`, `setInterval` and the bundle's
 *     own `call()` directly; `globals()`, `timers`, `now`, `call`, `local` and
 *     `fetch` are injected, so a test can inject plain objects and fake timers
 *   - `__stoatAfkTarget()` read `window.__stoatAfkChannel` off the window in the
 *     patch; the port reads its own cached copy, which the module writes to the
 *     global on every successful `GET /afk`, so the menu gate reads the same id
 *   - `channel` is a live getter on the handle rather than a plain string, which is
 *     what lets the installer compare the global against the value the module
 *     wrote after it published, instead of the one it published
 */

import type {
  StoatVoiceAdminCall,
  StoatVoiceAdminFetch,
} from "./stoatVoiceAdminCore";
import { stoatVoiceAdminCall } from "./stoatVoiceAdminCore";
import type {
  StoatAfkConfig,
  StoatFlagChannelView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How often the watcher runs, ms */
const AFK_WATCH_MS = 2000;

/** How long one `GET /afk` is remembered, ms */
const AFK_CONFIG_MS = 30000;

/** How long the notice stays up, ms */
const AFK_TOAST_MS = 6000;

/** The notice when the AFK channel only detects and lets publishing through */
const AFK_TOAST_DETECT = "AFK channel — detection only, publishing is allowed";

/** The notice when the AFK channel also takes the microphone away */
const AFK_TOAST_MUTE =
  "AFK channel: microphone, camera and screen share are off here";

/** The endpoint the config is read from */
const AFK_PATH = "/afk";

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

/** `localStorage`, where the session token is read from, or the empty store off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** Everything a test can hand the AFK watcher */
export interface StoatAfkDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `localStorage`, where the session token is read from, for the default `call` */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through, for the default `call` */
  fetch?: StoatVoiceAdminFetch;
  /** The clock the cache ages against; `Date.now()` by default */
  now?: () => number;
  /** The GET the config is read through; `stoatVoiceAdminCall()` by default */
  call?: StoatVoiceAdminCall;
}

/** The AFK watcher: one pass every 2 s, the cached channel, the menu gate */
export interface StoatAfk {
  /** One pass: refetch when the cache is stale, then raise the notice */
  watch(): Promise<void>;
  /** Whether one user is held in the AFK channel right now */
  target(userId: string): boolean;
  /** The channel the last successful `GET /afk` reported, `""` before it does */
  readonly channel: string;
  /** Unwind: the 2 s interval */
  dispose(): void;
}

/** Build the AFK watcher over the outside world */
export function createStoatAfk(deps?: StoatAfkDeps): StoatAfk {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const now = deps?.now ?? (() => Date.now());
  const local = deps?.local ?? defaultLocal();
  const call = deps?.call ?? stoatVoiceAdminCall({ local, fetch: deps?.fetch });

  let cached: StoatAfkConfig | null = null;
  let cachedAt = 0;
  let channel = "";
  let inside = false;
  let timer: StoatVoiceAdminTimerHandle | null = null;

  async function configCached(force: boolean): Promise<StoatAfkConfig | null> {
    if (!force && cached && now() - cachedAt < AFK_CONFIG_MS) return cached;
    try {
      const next = (await call(AFK_PATH)) as StoatAfkConfig | null;
      cached = next;
      cachedAt = now();
      channel = next?.channel || "";
      globals().__stoatAfkChannel = channel;
    } catch {
      /* a failing GET simply retries on the next watcher tick */
    }
    return cached;
  }

  async function watch(): Promise<void> {
    const cfg = await configCached(false);
    if (!cfg || !cfg.channel) return;
    const rtc = globals().__stoatRtc;
    if (!rtc || !rtc.channel) return;
    const live = rtc.channel();
    const id = live && (live.id || live._id);
    const nowInside = !!id && id === cfg.channel;
    if (nowInside && !inside) {
      inside = true;
      const toast = globals().__stoatToast;
      if (toast) {
        toast(
          cfg.mute === false ? AFK_TOAST_DETECT : AFK_TOAST_MUTE,
          AFK_TOAST_MS,
        );
      }
    } else if (!nowInside && inside) {
      inside = false;
      // Nothing to re-apply here: the stock "connected" handler calls
      // setMicrophoneEnabled(micOn && !deafen) in the new room, which is exactly
      // the user's previous status. Forcing it on from here unmuted deafened
      // members, because Stoat keeps micOn=true while deafened.
    }
  }

  function target(userId: string): boolean {
    try {
      if (!channel) return false;
      const found = globals().__stoatState?.channels?.get?.(channel) as
        | StoatFlagChannelView
        | null
        | undefined;
      return !!(
        found &&
        found.voiceParticipants &&
        found.voiceParticipants.has(userId)
      );
    } catch {
      /* the store may not have the channel */
    }
    return false;
  }

  function dispose(): void {
    if (timer) timers.clearInterval(timer);
    timer = null;
  }

  const handle: StoatAfk = {
    watch,
    target,
    dispose,
    get channel() {
      return channel;
    },
  };

  timer = timers.interval(() => {
    watch().catch(() => undefined);
  }, AFK_WATCH_MS);

  return handle;
}
