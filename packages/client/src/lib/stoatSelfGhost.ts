/**
 * The stale self after a crash or a Task Manager kill, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's "stale self after a crash / Task Manager
 * kill" section: a force-closed app leaves its old LiveKit/roster entry on the
 * server until the SFU timeout or the next force-disconnect, so a normal reopen
 * carries that stale voice state and the client renders itself as a ghost in the
 * channel. Two seconds after boot, while this client is neither in nor entering a
 * call, the roster is polled until it has channels and the controller is up; then
 * our own entry is pruned from the local roster and, only when a fresh persistent
 * rejoin marker matches that same channel and user — and neither the reload nor the
 * update rejoin owns the launch — the channel is handed to the retry ladder, whose
 * `connect()` calls `joinCall(force_disconnect)` and replaces the dead session.
 *
 * The boot waits for the roster rather than the clock: a poll every 500 ms until the
 * state has channels, giving up after 60 s. The prune is local and unconditional,
 * while everything after it is gated, so another device's active call is never
 * force-disconnected without a matching fresh marker, and a manual join is left
 * alone. A clean exit prunes without rejoining; the navigation record stops a
 * rejoin that already tried the channel route once.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `sessionStorage`, `location`, `Date.now()`,
 *     `setTimeout` and `console` directly; `globals()`, `timers()`, `now()`,
 *     `log()`/`warn()` and `navigate(url)` are injected, and `log()`/`warn()` carry
 *     the four two-argument console lines as `(text, detail)`
 *   - the markers, the lock, the RTC state and the pill are injected, and each
 *     defaults to an internally built instance, so one installer can share a single
 *     instance across the five modules
 *   - `navigate(url)` replaces the `location.assign()` with its `location.href`
 *     fallback, so a test can record the route the ghost rejoin asked for
 *   - `boot()` is the schedule the patch's trailing `setTimeout` ran, and `handle()`
 *     is the handler it ran, so a test can drive both without waiting for the timer
 *   - the trace lines go through a local `trace()` helper reading
 *     `globals().__stoatTrace`, as the activity sampler does, so there is no `trace`
 *     dep of its own
 */

import type { StoatCallLock } from "./stoatCallLock";
import { createStoatCallLock } from "./stoatCallLock";
import type { StoatRejoinMarkers } from "./stoatRejoinMarkers";
import { createStoatRejoinMarkers } from "./stoatRejoinMarkers";
import type { StoatRejoinPill } from "./stoatRejoinPill";
import { createStoatRejoinPill } from "./stoatRejoinPill";
import type { StoatRtcState } from "./stoatRtcState";
import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatFlagChannelView,
  StoatTraceChannel,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How long after boot the ghost boot looks for a roster, ms */
const SELF_GHOST_BOOT_MS = 2000;

/** How often the boot re-checks for a roster, ms */
const POLL_TICK_MS = 500;

/** How long the wait for a connectable channel runs, ms */
const REJOIN_START_MS = 800;

/** How often the wait for a connectable channel re-checks, ms */
const REJOIN_TICK_MS = 1000;

/** How long the app may take to be ready, ms */
const REJOIN_BUDGET_MS = 60000;

/** `console.log(text[, detail])`, as the two-argument logs read it */
export type StoatSelfGhostLog = (text: string, detail?: unknown) => void;

/** A channel, as the prune reads it: the id under either spelling, and the voice
 * roster whose participants carry the local user */
export type StoatGhostChannelView = StoatFlagChannelView & {
  id?: string;
  _id?: string;
};

/** One pruned ghost: the channel it was in, and the server that channel belongs to
 * when the roster or the route said */
export interface StoatGhostEntry {
  id: string;
  server: string | null;
}

/** The document the pill builds in, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The clock the waits measure against */
const defaultNow = (): number => Date.now();

/** The console, off the browser */
const defaultLog: StoatSelfGhostLog = (text, detail) => {
  if (typeof console === "undefined") return;
  if (detail === undefined) console.log(text);
  else console.log(text, detail);
};

/** The console, for the lines that are warnings */
const defaultWarn: StoatSelfGhostLog = (text, detail) => {
  if (typeof console === "undefined") return;
  if (detail === undefined) console.warn(text);
  else console.warn(text, detail);
};

/** The channel route the ghost rejoin navigates to */
const defaultNavigate = (url: string): void => {
  try {
    location.assign(url);
  } catch {
    /* an assign the shell refused falls back to a href write */
    location.href = url;
  }
};

/** Everything a test can hand the ghost boot */
export interface StoatSelfGhostDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The route to navigate to; `location.assign()` with a `location.href` fallback
   * by default */
  navigate?: (url: string) => void;
  /** The console for the prune lines; `console.log()` by default */
  log?: StoatSelfGhostLog;
  /** The console for the aborted lines; `console.warn()` by default */
  warn?: StoatSelfGhostLog;
  /** The clock the waits measure against; `Date.now()` by default */
  now?: () => number;
  /** The markers to read and write; a locally built one by default */
  markers?: StoatRejoinMarkers;
  /** The call lock to consult; a locally built one by default */
  lock?: StoatCallLock;
  /** The RTC state readers; a locally built one by default */
  rtcState?: StoatRtcState;
  /** The reconnect pill; a locally built one by default */
  pill?: StoatRejoinPill;
}

/** The stale self boot */
export interface StoatSelfGhost {
  /** `scheduleSelfGhostBoot()`: wait for a roster, then handle one ghost pass */
  boot(): void;
  /** `handleSelfGhostBoot()`: one pass — prune, then rejoin when the marker says
   * so */
  handle(): Promise<void>;
  /** Unwind: the boot timer */
  dispose(): void;
}

/** Build the stale self boot over the outside world */
export function createStoatSelfGhost(
  deps?: StoatSelfGhostDeps,
): StoatSelfGhost {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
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
    deps?.pill ??
    createStoatRejoinPill({
      globals,
      document: defaultDocument(),
      timers,
    });

  const inCall = rtc.inCall;
  const connecting = rtc.connecting;

  /** The roster's channels, or null when there is no roster to read them from */
  const channelList = (): unknown[] | null => {
    const channels = globals().__stoatState?.channels;
    return channels && typeof channels.toList === "function"
      ? channels.toList()
      : null;
  };

  /** The channel the roster has under the id, or null */
  const channelOf = (id: string): StoatTraceChannel | null => {
    const raw = globals().__stoatState?.channels?.get?.(id);
    return raw ? (raw as StoatTraceChannel) : null;
  };

  /** The channel route the ghost rejoin navigates to */
  const channelRoute = (server: string, target: string): string =>
    "/server/" +
    encodeURIComponent(server) +
    "/channel/" +
    encodeURIComponent(target);

  /** The channel's own entry in the local roster, pruned in place */
  const trace = (kind: string, data: Record<string, unknown>): void => {
    globals().__stoatTrace?.(kind, data);
  };

  /** `selfGhostChannels(me)`: every channel whose roster still carries us */
  function selfGhostChannels(me: string): StoatGhostEntry[] {
    const found: StoatGhostEntry[] = [];
    try {
      const list = channelList() ?? [];
      for (const item of list) {
        const c = item as StoatGhostChannelView | null;
        if (!c) continue;
        const vp = c.voiceParticipants;
        if (!vp || typeof vp.has !== "function" || !vp.has(me)) continue;
        const cid = c.id || c._id;
        if (!cid) continue;
        try {
          vp.delete(me);
        } catch {
          /* a roster the delete cannot reach */
        }
        found.push({
          id: String(cid),
          server: markers.channelServerId(c, cid),
        });
      }
    } catch {
      /* the roster may not be published yet */
    }
    return found;
  }

  let bootStarted = false;
  let startedAt = 0;

  /** The wait for a connectable channel, once the route carries it */
  const rejoin = (target: string, server: string): void => {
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
          "[stoat-voice-admin] stale self rejoin aborted: left the channel page",
        );
        markers.clear();
        pill.hide();
        return;
      }
      if (clock() - started > REJOIN_BUDGET_MS) {
        shout(
          "[stoat-voice-admin] stale self rejoin aborted: app not ready after 60 s",
        );
        markers.clear();
        pill.hide();
        return;
      }
      try {
        const ch = channelOf(target);
        if (globals().__stoatRtc && ch) {
          // Cancel/leave/manual join clears the marker; do not resurrect the
          // ladder after the user stopped it during the startup wait.
          const still = markers.readPersist();
          if (!still || still.channel !== target || still.server !== server) {
            pill.hide();
            return;
          }
          say(
            "[stoat-voice-admin] rejoining after restart:",
            target.slice(0, 8),
          );
          globals().__stoatConnectWithRetry?.(ch, "rejoin after restart");
          lock.sync();
          return;
        }
      } catch {
        /* the roster may not be published yet */
      }
      timers.timeout(wait, REJOIN_TICK_MS);
    };
    timers.timeout(wait, REJOIN_START_MS);
  };

  /** `handleSelfGhostBoot()`: one pass */
  async function handle(): Promise<void> {
    try {
      if (inCall() || connecting()) return;
      // Another tab in this profile is already in the call: our own roster entry
      // is live, not a ghost. Do nothing at all (no prune, marker read/drop,
      // pill, navigation or ladder). Missing/query-throwing Web Locks fails open.
      if (await lock.heldByAnotherTab()) return;
      if (inCall() || connecting()) return;
      const me = markers.userId();
      if (!me) return;
      const ghosts = selfGhostChannels(me);
      if (!ghosts.length) return;
      for (const g of ghosts) {
        trace("ghost:self", { channel: g.id, server: g.server || null });
      }
      say(
        "[stoat-voice-admin] stale self ghost pruned:",
        ghosts[0].id.slice(0, 8),
      );
      if (globals().__stoatAutoReconnect === false) return;
      if (markers.hasReloadMarker()) return; // reload-rejoin already owns this launch
      const info = await markers.readRelaunchInfo();
      if (info && info.relaunchedForUpdate === true) return; // update rejoin owns it
      if (globals().__stoatAutoReconnect === false || inCall() || connecting())
        return;
      // Ordering matters: reload/update ownership ran above, so a clean exit
      // only suppresses the normal-reopen ghost path. Prune locally and drop
      // the rejoin markers (safer: a later boot must not resurrect this call).
      if (markers.cleanExitFresh()) {
        say(
          "[stoat-voice-admin] clean exit: stale self ghost pruned; not rejoining",
        );
        trace("ghost:clean-exit", {
          channel: ghosts[0].id,
          server: ghosts[0].server || null,
        });
        markers.clear();
        return;
      }
      const marker = markers.readPersist();
      if (!marker) return;
      let match: StoatGhostEntry | null = null;
      for (const g of ghosts) {
        if (g.id !== marker.channel) continue;
        // the marker always carries the server its channel belongs to: a ghost whose
        // own server is unknown cannot be the channel the marker names
        if (!g.server || g.server !== marker.server) continue;
        match = g;
        break;
      }
      if (!match) return; // fresh marker for another channel: prune locally only
      const target = marker.channel;
      const server = marker.server;
      if (!markers.onChannelRoute(target, server)) {
        const nav = markers.readNav();
        if (nav && nav.channel === target && nav.server === server) {
          shout(
            "[stoat-voice-admin] stale self rejoin: navigation did not land on the channel",
          );
          markers.clear();
          return;
        }
        markers.writeNav(target, server);
        say(
          "[stoat-voice-admin] stale self ghost: navigating to the last voice channel",
        );
        navigate(channelRoute(server, target));
        return;
      }
      markers.clearNav();
      rejoin(target, server);
    } catch {
      /* the shell or the roster may not be there */
    }
  }

  /** The poll: wait for a roster and a controller, then handle one pass */
  const poll = (): void => {
    // A manual join or another automatic rejoin that is already CONNECTING
    // must not be fought; the client is not "stuck out of call" then.
    if (inCall() || connecting()) return;
    const chs = channelList();
    if (globals().__stoatRtc && globals().__stoatState && chs && chs.length) {
      void handle();
      return;
    }
    if (clock() - startedAt > REJOIN_BUDGET_MS) return;
    timers.timeout(poll, POLL_TICK_MS);
  };

  /** `scheduleSelfGhostBoot()`: wait for a roster, then handle one ghost pass */
  function boot(): void {
    if (bootStarted) return;
    bootStarted = true;
    startedAt = clock();
    poll();
  }

  const bootTimer = timers.timeout(() => {
    boot();
  }, SELF_GHOST_BOOT_MS);

  function dispose(): void {
    timers.clearTimeout(bootTimer);
  }

  return { boot, handle, dispose };
}
