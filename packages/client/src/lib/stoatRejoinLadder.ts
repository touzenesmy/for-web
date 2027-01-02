/**
 * The connect retry ladder and the three rejoin boots, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's "connect retry ladder", "reload-rejoin" and
 * "update-relaunch rejoin" sections: one ladder for every automatic (re)join, 1 s,
 * 2 s, 5 s, 10 s, 30 s and 60 s between attempts and then stop. Success is the RTC
 * controller's own state — `CONNECTED`, not `rtc.channel()`, because `connect()` sets
 * the channel synchronously and a join that failed still left the channel set, which is
 * why no retry ever ran after a cold boot. Before every attempt the ladder re-checks
 * that the user has not already rejoined and is still on the channel's page, and a manual
 * join cancels the pending ladder through `cancel()`.
 *
 * The two boots run shortly after the app is up: a reload finds a fresh marker stamped on
 * the way out and hands the channel to the ladder once the Web Lock says no other tab is
 * already in the call, and an update relaunch finds the call remembered in `localStorage`
 * and navigates to the last voice channel before the ladder takes over. The section also
 * owns the intervals and listeners the marker section shares: the 20 s stamp, the one-second
 * pill-and-lock sync, and the unload and visibility handlers that stamp and mark a clean
 * exit.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `sessionStorage`, `location`, `Date.now()`,
 *     `setTimeout` and `console` directly; `globals()`, `document()`, `window()`, `timers()`,
 *     `now()` and `log()`/`warn()` are injected, and `log()`/`warn()` carry the four two-argument
 *     console lines as `(text, detail)`
 *   - the markers, the lock, the RTC state and the pill are injected, and each defaults to an
 *     internally built instance, so one installer can share a single instance across the five
 *     modules
 *   - `navigate(url)` replaces the `location.assign()` with its `location.href` fallback, so a
 *     test can record the route the update rejoin asked for
 *   - the two boot paths live here rather than in a module of their own: all three exist to
 *     start the ladder, and the two boot timers are armed and unwound with the intervals
 *   - every timer a ladder, a reload wait or an update-relaunch wait arms is recorded in a map
 *     the invocation owns and `dispose()` unwinds, since a countdown tick or a success check
 *     can still be pending when the caller tears the module down
 *   - `start()` references `defer()` before its declaration and `failed()` references
 *     `attempt()` before its declaration, which works because both only run later; the port
 *     keeps that declaration order, so the two files read the same
 *   - `cancel()` decrements `__stoatInternalRtc` in a synchronous `finally`, where the ladder's
 *     own paths defer it to a 0 ms timer; the port keeps both
 */

import type { Channel } from "./classes/Channel.js";
import type { StoatCallLock } from "./stoatCallLock";
import { createStoatCallLock } from "./stoatCallLock";
import type { StoatRejoinMarkers } from "./stoatRejoinMarkers";
import { createStoatRejoinMarkers } from "./stoatRejoinMarkers";
import type { StoatRejoinPill } from "./stoatRejoinPill";
import { createStoatRejoinPill } from "./stoatRejoinPill";
import type { StoatRtcState } from "./stoatRtcState";
import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatActivityWindowView,
  StoatTraceChannel,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
  stoatVoiceAdminWindow,
} from "./stoatVoiceAdminGlobals";

/** How long between the ladder's attempts, ms */
const DELAYS = [1000, 2000, 5000, 10000, 30000, 60000];

/** How often a countdown re-reads the clock, ms */
const COUNTDOWN_TICK_MS = 250;

/** How often the attempt's success is re-checked, ms */
const CHECK_TICK_MS = 500;

/** How long one attempt is watched before it counts as a failure, ms */
const CHECK_WINDOW_MS = 10000;

/** How long a fast rejection waits before the ladder retries, ms */
const FAST_FAIL_MS = 1500;

/** How long the ladder waits for a manual join to settle, ms */
const DEFER_MS = 2000;

/** How many deferrals a stuck join may cost before the ladder gives up */
const DEFER_MAX = 15;

/** How long the first success check waits after a connect, ms */
const START_CHECK_MS = 800;

/** How long the wait for a connectable channel runs, ms */
const REJOIN_START_MS = 800;

/** How often the wait for a connectable channel re-checks, ms */
const REJOIN_TICK_MS = 1000;

/** How long the app may take to be ready, ms */
const REJOIN_BUDGET_MS = 60000;

/** How stale a reload marker may be before it is dropped, ms */
const RELOAD_STALE_MS = 120000;

/** How often the markers are re-stamped, ms */
const STAMP_TICK_MS = 20000;

/** How often the pill and the lock are synced, ms */
const LOCK_TICK_MS = 1000;

/** How long after boot the reload rejoin looks for a marker, ms */
const RELOAD_BOOT_MS = 1500;

/** How long after boot the update-relaunch rejoin asks the shell, ms */
const RELAUNCH_BOOT_MS = 1800;

/** How many seconds the countdown shows before it fires, ms */
const SECOND_MS = 1000;

/** `console.log(text[, detail])`, as the two-argument logs read it */
export type StoatRejoinLog = (text: string, detail?: unknown) => void;

/** The window the unload listeners go on */
const defaultWindow = (): StoatActivityWindowView => stoatVoiceAdminWindow();

/** The document the visibility listener goes on, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The clock the waits measure against */
const defaultNow = (): number => Date.now();

/** The console, off the browser */
const defaultLog: StoatRejoinLog = (text, detail) => {
  if (typeof console === "undefined") return;
  if (detail === undefined) console.log(text);
  else console.log(text, detail);
};

/** The console, for the lines that are warnings */
const defaultWarn: StoatRejoinLog = (text, detail) => {
  if (typeof console === "undefined") return;
  if (detail === undefined) console.warn(text);
  else console.warn(text, detail);
};

/** The channel route the update relaunch navigates to */
const defaultNavigate = (url: string): void => {
  try {
    location.assign(url);
  } catch {
    /* an assign the shell refused falls back to a href write */
    location.href = url;
  }
};

/** Everything a test can hand the ladder */
export interface StoatRejoinLadderDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The window the unload listeners go on; `window` by default */
  window?: StoatActivityWindowView;
  /** The document the visibility listener goes on; `document` by default, null off the
   * browser */
  document?: Document | null;
  /** The markers to read and write; a locally built one by default */
  markers?: StoatRejoinMarkers;
  /** The call lock to hold; a locally built one by default */
  lock?: StoatCallLock;
  /** The RTC state readers; a locally built one by default */
  rtcState?: StoatRtcState;
  /** The reconnect pill; a locally built one by default */
  pill?: StoatRejoinPill;
  /** The route to navigate to; `location.assign()` with a `location.href` fallback by
   * default */
  navigate?: (url: string) => void;
  /** The console for the attempt lines; `console.log()` by default */
  log?: StoatRejoinLog;
  /** The console for the stopped and aborted lines; `console.warn()` by default */
  warn?: StoatRejoinLog;
  /** The clock the waits measure against; `Date.now()` by default */
  now?: () => number;
}

/** The connect retry ladder and the three rejoin boots */
export interface StoatRejoinLadder {
  /** `window.__stoatConnectWithRetry(channel, label)`: one ladder, six delays */
  withRetry(channel: StoatTraceChannel | null | undefined, label: string): void;
  /** `window.__stoatCancelReconnect()`: the user said stop */
  cancel(): void;
  /** Re-stamp the markers, as the 20 s interval does */
  stamp(): void;
  /** `syncCallLock()`: take the lock or let it go */
  syncLock(): void;
  /** `tryReloadRejoin()`: hand a fresh marker to the ladder */
  reloadRejoin(): void;
  /** `tryUpdateRelaunchRejoin()`: navigate, then hand the channel to the ladder */
  updateRelaunchRejoin(): void;
  /** Unwind: the intervals, the boot timers, every timer the ladders armed and the listeners */
  dispose(): void;
}

/** Build the connect retry ladder over the outside world */
export function createStoatRejoinLadder(
  deps?: StoatRejoinLadderDeps,
): StoatRejoinLadder {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const win = deps?.window === undefined ? defaultWindow() : deps.window;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const clock = deps?.now ?? defaultNow;
  const say = deps?.log ?? defaultLog;
  const shout = deps?.warn ?? defaultWarn;
  const navigate = deps?.navigate ?? defaultNavigate;
  const rtc = deps?.rtcState ?? createStoatRtcState({ globals });
  const markers = deps?.markers ?? createStoatRejoinMarkers({ globals });
  const lock =
    deps?.lock ??
    createStoatCallLock({
      globals,
      inCall: rtc.inCall,
      connecting: rtc.connecting,
    });
  const pill =
    deps?.pill ?? createStoatRejoinPill({ globals, document: doc, timers });

  const inCall = rtc.inCall;
  const connecting = rtc.connecting;
  const onChannelPage = rtc.onChannelPage;

  /** Bump the depth counter, so a `disconnect()` inside `connect()` is ours */
  const bumpInternal = (): void => {
    globals().__stoatInternalRtc = (globals().__stoatInternalRtc || 0) + 1;
  };

  /** Drop one depth, never below zero */
  const unbumpInternal = (): void => {
    globals().__stoatInternalRtc = Math.max(
      0,
      (globals().__stoatInternalRtc || 0) - 1,
    );
  };

  /** Bump the token, so a pending ladder stops */
  const bumpRetry = (): void => {
    globals().__stoatConnectRetry = (globals().__stoatConnectRetry || 0) + 1;
  };

  /** Every handle one invocation armed, keyed so a rearm drops the earlier one */
  const sites: Map<string, StoatVoiceAdminTimerHandle>[] = [];

  /** Arm `fn` after `ms`, unwinding the arm this key holds */
  const arm = (
    held: Map<string, StoatVoiceAdminTimerHandle>,
    key: string,
    fn: () => void,
    ms: number,
  ): void => {
    const previous = held.get(key);
    if (previous !== undefined) timers.clearTimeout(previous);
    held.set(key, timers.timeout(fn, ms));
  };

  /** The channel the roster has under the id, or null */
  const channelOf = (id: string): StoatTraceChannel | null => {
    const raw = globals().__stoatState?.channels?.get?.(id);
    return raw ? (raw as StoatTraceChannel) : null;
  };

  /** The channel route the update relaunch navigates to */
  const channelRoute = (server: string, target: string): string =>
    "/server/" +
    encodeURIComponent(server) +
    "/channel/" +
    encodeURIComponent(target);

  /** `window.__stoatCancelReconnect()`: the user said stop */
  function cancel(): void {
    bumpRetry();
    // Abort an attempt that is already connecting, and forget the reload marker:
    // the user said stop, so a later reload must not try again.
    try {
      if (rtc.connecting()) {
        bumpInternal();
        try {
          globals().__stoatRtc?.disconnect?.();
        } finally {
          unbumpInternal();
        }
      }
    } catch {
      /* the controller may not be published yet */
    }
    try {
      globals().__stoatCallLockRelease?.();
    } catch {
      /* a release the lock already settled */
    }
    markers.clear();
    pill.hide();
    shout("[stoat-rtc] reconnect cancelled");
  }

  /** `window.__stoatConnectWithRetry(channel, label)`: one ladder, six delays */
  function withRetry(
    channel: StoatTraceChannel | null | undefined,
    label: string,
  ): void {
    const rtcView = globals().__stoatRtc;
    if (!rtcView || !channel || !rtcView.connect) return;
    // Everything this ladder arms lands in its own map, so `dispose()` can drop
    // the arms that outlive it: a countdown tick, a success check and a defer
    // wait can each still be pending when the caller unwinds the module.
    const held: Map<string, StoatVoiceAdminTimerHandle> = new Map();
    sites.push(held);
    const targetId = channel.id || channel._id || null;
    const token = (globals().__stoatConnectRetry || 0) + 1;
    globals().__stoatConnectRetry = token;
    // Keep the cross-tab lock for the whole ladder, including the DISCONNECTED
    // gaps between failed attempts and retry delays; a second tab must not see
    // a gap and steal the call with its own force-disconnect rejoin.
    lock.setIntent(true);
    lock.sync();
    const alive = (): boolean =>
      globals().__stoatConnectRetry === token &&
      globals().__stoatAutoReconnect !== false;
    const stop = (why: string, msg?: string): void => {
      if (globals().__stoatConnectRetry === token) bumpRetry();
      lock.setIntent(false);
      lock.sync();
      shout("[stoat-rtc] " + label + ": stopped — " + why);
      markers.clear();
      if (msg) pill.flash(msg);
      else pill.hide();
    };
    const countdown = (ms: number, i: number, done: () => void): void => {
      const end = clock() + ms;
      const tick = (): void => {
        if (inCall()) {
          lock.setIntent(false);
          lock.sync();
          pill.hide();
          return;
        } // success hands the lock to inCall
        if (!alive()) return;
        if (!onChannelPage(targetId)) {
          stop("left the channel page");
          return;
        }
        const left = Math.max(0, Math.ceil((end - clock()) / SECOND_MS));
        if (left <= 0) return done();
        pill.show(
          "Reconnecting to voice in " +
            left +
            "s · attempt " +
            (i + 1) +
            "/" +
            DELAYS.length,
        );
        arm(held, "countdown", tick, COUNTDOWN_TICK_MS);
      };
      tick();
    };
    let deferrals = 0;
    const start = (i: number): void => {
      if (inCall()) {
        lock.setIntent(false);
        lock.sync();
        pill.hide();
        return;
      } // already rejoined (same or another channel)
      if (!alive()) return;
      if (!onChannelPage(targetId)) {
        stop("left the channel page");
        return;
      }
      if (connecting()) {
        defer(i);
        return;
      } // a manual join is in flight
      deferrals = 0;
      pill.show(
        "Reconnecting to voice… · attempt " + (i + 1) + "/" + DELAYS.length,
      );
      say(
        "[stoat-rtc] " + label + ": attempt " + (i + 1) + "/" + DELAYS.length,
      );
      // Mark the disconnect() that connect() does internally as ours, so it
      // neither cancels this ladder nor clears the reload marker. A depth
      // counter, not a boolean: two internal disconnects must not unmask each
      // other when their deferred resets interleave.
      bumpInternal();
      let failedFast = false;
      try {
        Promise.resolve(rtcView.connect?.(channel as Channel, undefined)).then(
          () => {},
          () => {
            failedFast = true;
          },
        );
      } catch {
        failedFast = true;
      }
      arm(
        held,
        "unmask",
        () => {
          unbumpInternal();
        },
        0,
      );
      const started = clock();
      const failed = (): void => {
        bumpInternal();
        try {
          rtcView.disconnect?.();
        } catch {
          /* the controller may not be published yet */
        }
        arm(
          held,
          "unmask-failed",
          () => {
            unbumpInternal();
          },
          0,
        );
        if (i + 1 < DELAYS.length) {
          shout(
            "[stoat-rtc] " +
              label +
              " attempt " +
              (i + 1) +
              " failed, retrying in " +
              DELAYS[i + 1] / SECOND_MS +
              "s",
          );
          attempt(i + 1);
        } else {
          stop(
            "gave up after " + DELAYS.length + " attempts",
            "Could not reconnect to voice",
          );
        }
      };
      const check = (): void => {
        if (inCall()) {
          lock.setIntent(false);
          lock.sync();
          pill.hide();
          return;
        } // success before the token: a successful
        if (!alive()) return; // connect bumps the token
        const elapsed = clock() - started;
        // Fast path: the connect promise rejected (no server / join_call error) —
        // retry at the ladder cadence instead of waiting the full window.
        if (failedFast && elapsed > FAST_FAIL_MS) return failed();
        if (elapsed < CHECK_WINDOW_MS) {
          arm(held, "check", check, CHECK_TICK_MS);
          return;
        }
        failed();
      };
      arm(held, "check", check, START_CHECK_MS);
    };
    // A manual join is CONNECTING: re-check every 2 s instead of stomping it,
    // then start this attempt immediately once it settles. Capped so a join that
    // is stuck connecting cannot keep the ladder (and the pill) alive forever.
    const defer = (i: number): void => {
      if (++deferrals > DEFER_MAX) {
        stop("a join is stuck connecting");
        return;
      }
      arm(
        held,
        "defer",
        () => {
          if (inCall()) {
            lock.setIntent(false);
            lock.sync();
            pill.hide();
            return;
          }
          if (!alive()) return;
          if (!onChannelPage(targetId)) {
            stop("left the channel page");
            return;
          }
          if (connecting()) {
            defer(i);
            return;
          }
          start(i);
        },
        DEFER_MS,
      );
    };
    const attempt = (i: number): void => {
      countdown(DELAYS[i], i, () => start(i));
    };
    attempt(0);
  }

  /** `tryReloadRejoin()`: hand a fresh marker to the ladder */
  function reloadRejoin(): void {
    if (globals().__stoatAutoReconnect === false) return; // disabled globally
    const rec = markers.readReload();
    if (!rec) return;
    const held: Map<string, StoatVoiceAdminTimerHandle> = new Map();
    sites.push(held);
    const age = clock() - rec.at;
    if (age > RELOAD_STALE_MS || !onChannelPage(rec.channel)) {
      markers.clearReload();
      return;
    }
    const target = String(rec.channel);
    // A duplicated tab copies sessionStorage, so the reload marker can belong to
    // a call still alive in another tab; the Web Lock tells us to leave it alone.
    void lock.heldByAnotherTab().then((busy) => {
      if (busy || globals().__stoatAutoReconnect === false) return;
      const started = clock();
      pill.show("Reconnecting to voice…");
      const wait = (): void => {
        if (inCall()) {
          pill.hide();
          return;
        }
        if (clock() - started > REJOIN_BUDGET_MS) {
          shout("[stoat-voice-admin] rejoin aborted: app not ready after 60 s");
          pill.hide();
          return;
        }
        try {
          const ch = channelOf(target);
          if (globals().__stoatRtc && ch) {
            say(
              "[stoat-voice-admin] rejoining after reload:",
              target.slice(0, 8),
            );
            withRetry(ch, "rejoin after reload");
            return;
          }
        } catch {
          /* the roster may not be published yet */
        }
        arm(held, "rejoin", wait, REJOIN_TICK_MS);
      };
      arm(held, "rejoin", wait, REJOIN_START_MS);
    });
  }

  /** `tryUpdateRelaunchRejoin()`: navigate, then hand the channel to the ladder */
  function updateRelaunchRejoin(): void {
    const held: Map<string, StoatVoiceAdminTimerHandle> = new Map();
    sites.push(held);
    const run = async (): Promise<void> => {
      try {
        if (globals().__stoatAutoReconnect === false) return;
        if (markers.hasReloadMarker()) return;
        if (!markers.hasRelaunchInfo()) return;
        const info = await markers.readRelaunchInfo();
        if (!info || info.relaunchedForUpdate !== true) return;
        if (
          globals().__stoatAutoReconnect === false ||
          markers.hasReloadMarker()
        )
          return;
        const marker = markers.readPersist();
        if (!marker) return;
        const target = marker.channel;
        const server = marker.server;
        if (!markers.onChannelRoute(target, server)) {
          const nav = markers.readNav();
          if (nav && nav.channel === target && nav.server === server) {
            shout(
              "[stoat-voice-admin] update rejoin: navigation did not land on the channel",
            );
            markers.clear();
            return;
          }
          markers.writeNav(target, server);
          say(
            "[stoat-voice-admin] update relaunch: navigating to the last voice channel",
          );
          navigate(channelRoute(server, target));
          return;
        }
        markers.clearNav();
        const started = clock();
        pill.show("Reconnecting to voice…");
        const wait = (): void => {
          if (inCall()) {
            pill.hide();
            return;
          }
          if (globals().__stoatAutoReconnect === false) {
            markers.clear();
            pill.hide();
            return;
          }
          if (!markers.onChannelRoute(target, server)) {
            shout(
              "[stoat-voice-admin] update rejoin aborted: left the channel page",
            );
            markers.clear();
            pill.hide();
            return;
          }
          if (clock() - started > REJOIN_BUDGET_MS) {
            shout(
              "[stoat-voice-admin] update rejoin aborted: app not ready after 60 s",
            );
            markers.clear();
            pill.hide();
            return;
          }
          try {
            const ch = channelOf(target);
            if (globals().__stoatRtc && ch) {
              say(
                "[stoat-voice-admin] rejoining after update:",
                target.slice(0, 8),
              );
              withRetry(ch, "rejoin after update");
              return;
            }
          } catch {
            /* the roster may not be published yet */
          }
          arm(held, "rejoin", wait, REJOIN_TICK_MS);
        };
        arm(held, "rejoin", wait, REJOIN_START_MS);
      } catch {
        /* the shell or the roster may not be there */
      }
    };
    void run();
  }

  /** Re-stamp the markers, as the 20 s interval does */
  function stamp(): void {
    markers.stamp();
  }

  /** `syncCallLock()`: take the lock or let it go */
  function syncLock(): void {
    lock.sync();
  }

  /** Stamp the markers and record that a live call is going away on purpose */
  function onUnload(): void {
    markers.stamp();
    markers.markCleanExit(lock.intent());
  }

  /** A backgrounded tab must not suppress crash-rejoin, so it only stamps */
  function onVisibility(): void {
    if (doc?.visibilityState === "hidden") markers.stamp();
  }

  const attached: string[] = [];
  for (const ev of ["pagehide", "beforeunload"]) {
    try {
      win.addEventListener(ev, onUnload);
      attached.push(ev);
    } catch {
      /* one event the window does not carry */
    }
  }
  try {
    doc?.addEventListener("visibilitychange", onVisibility);
    if (doc) attached.push("visibilitychange");
  } catch {
    /* a document the listener does not fit */
  }

  const stampTimer = timers.interval(stamp, STAMP_TICK_MS);
  const lockTimer = timers.interval(() => {
    if (inCall()) pill.hide();
    lock.sync();
  }, LOCK_TICK_MS);
  const reloadBootTimer = timers.timeout(() => {
    reloadRejoin();
  }, RELOAD_BOOT_MS);
  const relaunchBootTimer = timers.timeout(() => {
    updateRelaunchRejoin();
  }, RELAUNCH_BOOT_MS);

  function dispose(): void {
    timers.clearInterval(stampTimer);
    timers.clearInterval(lockTimer);
    timers.clearTimeout(reloadBootTimer);
    timers.clearTimeout(relaunchBootTimer);
    // The arms a ladder, a reload wait or an update-relaunch wait still holds:
    // they were armed against the module, so they die with it.
    for (const held of sites) {
      for (const handle of held.values()) timers.clearTimeout(handle);
      held.clear();
    }
    sites.length = 0;
    for (const ev of attached) {
      try {
        if (ev === "visibilitychange")
          doc?.removeEventListener(ev, onVisibility);
        else win.removeEventListener(ev, onUnload);
      } catch {
        /* one the window does not carry */
      }
    }
    attached.length = 0;
  }

  return {
    withRetry,
    cancel,
    stamp,
    syncLock,
    reloadRejoin,
    updateRelaunchRejoin,
    dispose,
  };
}
