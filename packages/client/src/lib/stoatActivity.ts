/**
 * The voice activity report, ported from the patch-web `patch-voiceadmin.js` bundle
 * patch's "voice activity and move notice" section's activity half — the move notice's
 * own half lives in `stoatToast.ts`: AFK detection lives in voice-admin and needs to
 * know when *you* last spoke, which only the client knows. Voice activity alone flags a
 * quiet listener as AFK, so four sources report into one throttled window: a voice in the
 * call, a watched screen share, pointer or key input, and — on the desktop app — the
 * platform's own idle counter, which covers a user working in another window that no
 * in-app event can see.
 *
 * Reporting is trailing-edge: an event inside the 20 s window marks the window dirty and
 * the flush sends once at its end, so a burst of activity right after a report is not
 * dropped. The sources are ranked, so one window carries the strongest thing the user did
 * and a machine-idle report cannot override someone talking. The watch-idle sampler
 * decides "on screen" with `IntersectionObserver` against the viewport rather than by size
 * alone: a share scrolled out of view or hidden behind a collapsed card is not being
 * watched, and a watcher who is still watching is still present, so there is no time limit.
 * `reportDeafen()` is the section's last member: deafen is a client-only state, so the
 * roster is told the live receive and publish state and the service republishes it. Two
 * members keep that report converged: a 20 s tick re-reports the live state while in a call,
 * and coming back to a visible tab re-reports it with retries, so a report lost in a
 * channel-switch or toggle burst does not leave a stale flag until the next manual change.
 * Several callers can arm a report at once — a connect, a deafen or a push-to-mute flip,
 * the 20 s tick and a visible tab among them — so `reportDeafen()` supersedes the chain it
 * replaces: it raises a generation, clears the pending retry, and a response from an older
 * generation schedules nothing of its own.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`, `fetch`, `Date.now()` and
 *     `setTimeout` directly; `globals()`, `document`, `window`, `local`, `fetch`, `timers`,
 *     `now` and `observe` are injected, so a test can inject plain objects and fake timers
 *   - `inCall()` and the channel id come from `createStoatRtcState()` unless a dep overrides
 *     them, and the idle sampler asks the injected `inCall()`
 *   - the patch declared `rank` and `pendingKind` *after* `noteActivity()` and the listener
 *     loop that read them, which works because both only run later; the port keeps that
 *     declaration order, so the two files read the same
 *   - `note()` and the watch tick compare with `<` and `report()` with `>`, so a report only
 *     ever raises the rank and never lowers it, which is what the patch's three comparisons
 *     did
 *   - the idle path calls `report("input")` and the room path `report("voice")` directly,
 *     where the patch called back into `window.__stoatReportActivity`, so a mount that had
 *     not published the global still reports
 *   - the watch-idle sampler reads `__stoatVoice` as `StoatFocusVoiceView`: the watch
 *     controller casts it to `StoatWatchVoiceView`, and `focusId()` is the one member this
 *     section needs
 *   - `IntersectionObserver` is behind `observe()`, so a browser without one — or a test —
 *     can inject a factory; the viewport-rectangle fallback is the patch's own
 *   - `reportDeafen()` lives here because the patch puts it in the same section, and it is
 *     the only member that reads `__stoatRtc` and `__stoatCanPublish`
 *   - the patch puts the orphan re-report pair — the 20 s tick and the visible-tab listener —
 *     in the call-lock section next to the marker stamps, so it reaches the report through
 *     `window.__stoatReportDeafen`; the port lands it here, where `reportDeafen()` already
 *     lives, and calls it directly
 *   - the retry is a tracked timer, so `dispose()` clears it, and the four window listeners,
 *     the `visibilitychange` listener and the fifth interval are removed on unwind
 *   - `StoatReportDeafen`'s parameter is named `kind` on the global and `retries` here; the
 *     port reads it through `retries || 0`, so an undefined retries is the no-retry case the
 *     patch's `(retries || 0) > 0` guard produced
 *   - the `activeSpeakersChanged` binding is never torn down: the patch bound it once per
 *     room and left it there, and the port only re-binds when the room changes
 */

import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatVoiceAdminFetch,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import type {
  StoatActivityKind,
  StoatActivityWindowView,
  StoatAfkDebug,
  StoatFocusVoiceView,
  StoatRoomView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminSessionToken,
  stoatVoiceAdminTimers,
  stoatVoiceAdminUserId,
} from "./stoatVoiceAdminGlobals";

/** Where the admin endpoints live */
const ADMIN_BASE = "/voice-admin";

/** How long one report window is, ms */
const ACTIVITY_WINDOW_MS = 20000;

/** How often the window is flushed, ms */
const FLUSH_TICK_MS = 1000;

/** How often the watch-idle sampler ticks, ms */
const WATCH_TICK_MS = 1000;

/** How often the platform's idle state is sampled, ms */
const IDLE_TICK_MS = 20000;

/** How often an idle second is posted at most, ms */
const IDLE_POST_MS = 60000;

/** How often the room binding is re-checked, ms */
const ROOM_TICK_MS = 2000;

/** How long after a failed report the retry waits, ms */
const REPORT_RETRY_MS = 1500;

/** How often the live report is re-sent while in a call, ms */
const REREPORT_TICK_MS = 20000;

/** How many retries the visible-tab re-report gets; the periodic one gets none */
const REREPORT_RETRIES = 2;

/** The four events that mean someone is at the machine */
const ACTIVITY_EVENTS = ["pointermove", "keydown", "wheel", "touchstart"];

/** The elements the watch-idle sampler looks at */
const VIDEO_SELECTOR = "video";

/** Smallest a playing video may be to count as watched, px */
const VIDEO_MIN = 40;

/** How much of a share has to be visible to count as watched */
const ON_SCREEN_RATIO = 0.25;

/** The ratios the observer reports at */
const IO_THRESHOLD = [0, 0.25, 0.5, 0.75];

/** The endpoint the report posts to */
const ACTIVITY_PATH = "/activity";

/** The endpoint the idle second posts to */
const IDLE_PATH = "/idle";

/** The endpoint the deafen report posts to */
const VOICE_STATE_PATH = "/voice-state";

/** The ring entries the deafen report writes */
const TRACE_SEND = "report:send";
const TRACE_RESULT = "report:result";
const TRACE_RETRY = "report:retry";
const TRACE_ERROR = "report:error";

/** The two platform idle states that change what the tick does */
const IDLE_ACTIVE = "active";
const IDLE_UNKNOWN = "unknown";

/** The room event the voice binding listens on */
const SPEAKERS_EVENT = "activeSpeakersChanged";

/** The three sources, named where a report or a rank asks for one */
const VOICE = "voice";
const INPUT = "input";

/** One entry the observer handed over, as far as the sampler reads it */
export interface StoatIntersectionEntry {
  target: Element;
  isIntersecting: boolean;
  intersectionRatio: number;
}

/** The observer the sampler keeps, as far as it uses it */
export interface StoatIntersectionObserver {
  observe(target: Element): void;
}

/** Build one observer: the real one in a browser, a factory in a test */
export type StoatIntersectionFactory = (
  callback: (entries: StoatIntersectionEntry[]) => void,
  options: { threshold: number[] },
) => StoatIntersectionObserver;

/** The real `IntersectionObserver` */
const defaultObserve: StoatIntersectionFactory = (callback, options) =>
  new IntersectionObserver((entries) => {
    callback(entries);
  }, options);

/** The platform's idle reading, both fields untyped */
interface StoatIdleState {
  state?: unknown;
  seconds?: unknown;
}

/** The idle reading, whatever shape the bridge returned */
const idleState = (value: unknown): StoatIdleState | null =>
  typeof value === "object" && value !== null
    ? (value as StoatIdleState)
    : null;

/** The identity one speaker carries, whatever shape the room passed */
const identity = (speaker: unknown): string | undefined => {
  if (typeof speaker !== "object" || speaker === null) return undefined;
  const value = (speaker as Record<string, unknown>)["identity"];
  return typeof value === "string" ? value : undefined;
};

/** The window view, off the browser */
const offWindow: StoatActivityWindowView = {
  innerWidth: 0,
  innerHeight: 0,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

/** The window the four listeners go on */
const defaultWindow = (): StoatActivityWindowView =>
  typeof window === "undefined"
    ? offWindow
    : (window as unknown as StoatActivityWindowView);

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

/** The clock the window measures against */
const defaultNow = (): number => Date.now();

/** Everything a test can hand the activity sampler */
export interface StoatActivityDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document to read and listen on; `document` by default, null off the browser */
  document?: Document | null;
  /** The window the four listeners go on; `window` by default, empty off the browser */
  window?: StoatActivityWindowView;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `localStorage`, where the session token and the identity live */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
  /** The clock the 20 s window measures against; `Date.now()` by default */
  now?: () => number;
  /** Whether a call is live, for the idle sampler; the RTC state's own by default */
  inCall?: () => boolean;
  /** The channel the deafen report names; the RTC state's own by default */
  channelId?: () => string | null;
  /** The observer to build; the real `IntersectionObserver` by default */
  observe?: StoatIntersectionFactory;
}

/** The activity sampler: the report, the watch tick, the idle tick, the room tick and the
 * orphan re-report */
export interface StoatActivity {
  /** Record that one source just made noise, and flush the window */
  report(kind: StoatActivityKind): void;
  /** Send the window if it is dirty and old enough, or always when `force` */
  flush(force: boolean): void;
  /** One pointer, key, wheel or touch event while the tab is visible */
  note(): void;
  /** One watch-idle pass: which share is on screen, if any */
  watchTick(): void;
  /** One platform idle pass, for the desktop app */
  idleTick(): void;
  /** Re-bind the speakers if the room changed */
  roomTick(): void;
  /** Tell the service the local receive and publish state, retrying on a 404 or 5xx */
  reportDeafen(retries: number): void;
  /** Re-report the live state while in a call, so a lost report does not leave a stale flag */
  reReport(): void;
  /** The two debug readers: what the watch tick settled on, and whether a report is pending */
  readonly afk: StoatAfkDebug;
  /** Unwind: the five intervals, the retry timer, the four window listeners and the
   * `visibilitychange` listener */
  dispose(): void;
}

/** Build the activity sampler over the outside world */
export function createStoatActivity(deps?: StoatActivityDeps): StoatActivity {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const local = deps?.local ?? defaultLocal();
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const win = deps?.window === undefined ? defaultWindow() : deps.window;
  const fetchAdmin = deps?.fetch ?? defaultFetch;
  const clock = deps?.now ?? defaultNow;
  const observe = deps?.observe ?? defaultObserve;
  const rtc = createStoatRtcState({ globals });
  const inCall = deps?.inCall ?? rtc.inCall;
  const channelId = deps?.channelId ?? rtc.channelId;

  /** `localStorage.auth`, `session.token`, or null */
  const token = (): string | null => stoatVoiceAdminSessionToken(local);

  /** `localStorage.auth`, `session.userId`, or null */
  const userId = (): string | null => stoatVoiceAdminUserId(local);

  /** One ring entry, on the pass that writes it */
  const trace = (kind: string, data: Record<string, unknown>): void => {
    try {
      globals().__stoatTrace?.(kind, data);
    } catch {
      /* the ring may not be published yet */
    }
  };

  let lastActivityAt = 0;
  let pendingActivity = false;

  function note(): void {
    try {
      if (doc?.visibilityState !== "visible") return;
      if ((rank[pendingKind] || 0) < rank.input) pendingKind = "input";
      pendingActivity = true;
    } catch {
      /* a document with no visibility raises nothing */
    }
  }

  const attached: string[] = [];
  for (const ev of ACTIVITY_EVENTS) {
    try {
      win.addEventListener(ev, note, { capture: true, passive: true });
      attached.push(ev);
    } catch {
      /* one event the window does not carry */
    }
  }

  let pendingKind: StoatActivityKind | "" = "";
  const rank: Record<string, number> = {
    input: 1,
    watch: 2,
    voice: 3,
  };

  function report(kind: StoatActivityKind): void {
    const k = kind === "watch" || kind === "input" ? kind : VOICE;
    if ((rank[k] || 0) > (rank[pendingKind] || 0)) pendingKind = k;
    pendingActivity = true;
    // trailing flush: the 1 s tick sends at most once per 20 s
    flush(false);
  }

  function flush(force: boolean): void {
    const now = clock();
    if (!pendingActivity) return;
    if (!force && now - lastActivityAt < ACTIVITY_WINDOW_MS) return;
    const kind = pendingKind || VOICE;
    pendingActivity = false;
    pendingKind = "";
    lastActivityAt = now;
    try {
      fetchAdmin(ADMIN_BASE + ACTIVITY_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-Token": token() ?? "",
        },
        body: JSON.stringify({ kind }),
      }).catch(() => undefined);
    } catch {
      /* the store or the fetch threw */
    }
  }

  const onScreen = new WeakMap<Element, boolean>();
  let iob: StoatIntersectionObserver | null = null;

  function observer(): StoatIntersectionObserver | null {
    if (iob) return iob;
    try {
      // 25% visible: a share with a sliver showing is not being watched
      iob = observe(
        (entries) => {
          for (const e of entries)
            onScreen.set(
              e.target,
              e.isIntersecting && e.intersectionRatio >= ON_SCREEN_RATIO,
            );
        },
        { threshold: IO_THRESHOLD },
      );
    } catch {
      iob = null;
    }
    return iob;
  }

  function playingOnScreen(): boolean {
    let found = false;
    if (!doc) return false;
    for (const el of doc.querySelectorAll<HTMLVideoElement>(VIDEO_SELECTOR)) {
      if (!el.srcObject || el.paused || !el.offsetWidth) continue;
      const r = el.getBoundingClientRect();
      if (r.width < VIDEO_MIN || r.height < VIDEO_MIN) continue;
      if (!onScreen.has(el)) {
        const o = observer();
        if (o) {
          o.observe(el);
          continue;
        }
        // no IntersectionObserver: fall back to the viewport rectangle
        const w = Math.min(r.right, win.innerWidth) - Math.max(r.left, 0);
        const h = Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0);
        if (w > 0 && h > 0 && (w * h) / (r.width * r.height) >= ON_SCREEN_RATIO)
          found = true;
        continue;
      }
      if (onScreen.get(el)) {
        found = true;
        break;
      }
    }
    return found;
  }

  function watchTick(): void {
    try {
      if (doc?.visibilityState !== "visible") {
        watchId = null;
        return;
      }
      const w = globals().__stoatWatch;
      const v = globals().__stoatVoice as
        | StoatFocusVoiceView
        | undefined
        | null;
      if (!w || !w.enabled || !v) {
        watchId = null;
        return;
      }
      const focused = v.focusId ? v.focusId() : null;
      const pinned = w.pins && w.pins.size ? [...w.pins][0] : null;
      const id = focused || pinned;
      if (!id || !playingOnScreen()) {
        watchId = null;
        return;
      }
      watchId = id;
      if ((rank[pendingKind] || 0) < rank.watch) pendingKind = "watch";
      pendingActivity = true;
    } catch {
      /* the controller or the document may not be there */
    }
  }

  let watchId: string | null = null;

  function idleTick(): void {
    try {
      const api = globals().native?.systemIdle;
      if (typeof api !== "function" || !inCall()) return;
      Promise.resolve(api())
        .then((s) => {
          const reading = idleState(s);
          const state = reading?.state;
          const sec = Math.max(0, Number(reading?.seconds) || 0);
          if (state === IDLE_UNKNOWN) return; // no trustworthy signal here
          if (state === IDLE_ACTIVE) {
            report(INPUT);
            return;
          }
          // a watcher is present even if the machine is otherwise untouched
          if (watchId) return;
          // idle or locked: a claim that the machine is unattended
          const now = clock();
          if (now - lastIdlePost < IDLE_POST_MS) return;
          lastIdlePost = now;
          try {
            fetchAdmin(ADMIN_BASE + IDLE_PATH, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Session-Token": token() ?? "",
              },
              body: JSON.stringify({ idlesec: Math.round(sec) }),
            }).catch(() => undefined);
          } catch {
            /* the store or the fetch threw */
          }
        })
        .catch(() => undefined);
    } catch {
      /* the bridge or the call state may not be there */
    }
  }

  let lastIdlePost = 0;
  let activityRoom: StoatRoomView | null = null;

  /** The speaker handler the bound room carries, so `dispose()` can take it off */
  let activityRoomHandler: ((...args: unknown[]) => void) | null = null;

  function roomTick(): void {
    try {
      const room = globals().__stoatRtc?.room?.() ?? null;
      if (!room || room === activityRoom) return;
      activityRoom = room;
      const me = userId();
      activityRoomHandler = (raw: unknown) => {
        const speakers = Array.isArray(raw) ? raw : [];
        if (speakers.some((s) => identity(s) === me)) report(VOICE);
      };
      room.on?.(SPEAKERS_EVENT, activityRoomHandler);
      report(VOICE); // joining the call counts
    } catch {
      /* the room may not be published yet */
    }
  }

  let retryTimer: StoatVoiceAdminTimerHandle | null = null;

  /** The generation of the newest report: an older POST schedules no retry */
  let reportGen = 0;

  /** The POST still in flight, as far as the retry guard reads it */
  let inFlight: { channel: string; gen: number } | null = null;

  /** Every fresh report supersedes the chain it replaces: a new generation, no
   * pending retry, and whatever that chain's response says is not honoured */
  function reportDeafen(retries: number): void {
    reportGen += 1;
    if (retryTimer) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
    sendDeafen(retries, reportGen);
  }

  function sendDeafen(retries: number, gen: number): void {
    try {
      const cid = channelId();
      if (!cid) return;
      const view = globals().__stoatRtc;
      const receiving = !(view && view.deafen && view.deafen());
      const micLive =
        view && view.transmitting
          ? !!view.transmitting()
          : !!(view && view.microphone && view.microphone());
      const canPublish = globals().__stoatCanPublish;
      const publishing = micLive && !(canPublish && !canPublish());
      const left = retries || 0;
      trace(TRACE_SEND, { channel: cid, receiving, publishing, retries: left });
      inFlight = { channel: cid, gen };
      const mine = (): boolean =>
        gen === reportGen &&
        inFlight !== null &&
        inFlight.channel === cid &&
        inFlight.gen === gen;
      /** Releases this POST, and answers whether it is still the newest one */
      const release = (): boolean => {
        const live = mine();
        if (live && inFlight) inFlight = null;
        return live;
      };
      fetchAdmin(ADMIN_BASE + VOICE_STATE_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-Token": token() ?? "",
        },
        body: JSON.stringify({ channel: cid, receiving, publishing }),
      })
        .then((r) => {
          trace(TRACE_RESULT, {
            status: r.status,
            channel: cid,
            receiving,
            publishing,
          });
          const live = release();
          if (
            live &&
            (r.status === 404 || r.status >= 500) &&
            left > 0 &&
            gen === reportGen
          ) {
            trace(TRACE_RETRY, { left: left - 1, channel: cid });
            retryTimer = timers.timeout(() => {
              retryTimer = null;
              // A report newer than this chain took over, or a POST for the
              // channel is already live: dropping this retry keeps them stacked.
              if (gen !== reportGen) return;
              sendDeafen(left - 1, gen);
            }, REPORT_RETRY_MS);
          }
        })
        .catch((e) => {
          trace(TRACE_ERROR, {
            err: String(e).slice(0, 100),
            channel: cid,
          });
          release();
        });
    } catch {
      /* the controller may not be published yet */
    }
  }

  function reReport(): void {
    try {
      if (globals().__stoatRtc?.channel?.()) reportDeafen(0);
    } catch {
      /* the controller may not be published yet */
    }
  }

  let visibilityAttached = false;

  function onVisibility(): void {
    try {
      if (
        doc?.visibilityState === "visible" &&
        globals().__stoatRtc?.channel?.()
      ) {
        reportDeafen(REREPORT_RETRIES);
      }
    } catch {
      /* a document with no visibility raises nothing */
    }
  }

  if (doc) {
    try {
      doc.addEventListener("visibilitychange", onVisibility);
      visibilityAttached = true;
    } catch {
      /* a document the listener does not fit */
    }
  }

  /** The two debug readers the patch published as `window.__stoatAfk` */
  const afk: StoatAfkDebug = {
    watching: () => watchId,
    reporting: () => pendingActivity,
  };

  const flushTimer = timers.interval(() => {
    flush(false);
  }, FLUSH_TICK_MS);
  const watchTimer = timers.interval(() => {
    watchTick();
  }, WATCH_TICK_MS);
  const idleTimer = timers.interval(() => {
    idleTick();
  }, IDLE_TICK_MS);
  const roomTimer = timers.interval(() => {
    roomTick();
  }, ROOM_TICK_MS);
  const reReportTimer = timers.interval(() => {
    reReport();
  }, REREPORT_TICK_MS);

  function dispose(): void {
    timers.clearInterval(flushTimer);
    timers.clearInterval(watchTimer);
    timers.clearInterval(idleTimer);
    timers.clearInterval(roomTimer);
    timers.clearInterval(reReportTimer);
    if (retryTimer) timers.clearTimeout(retryTimer);
    retryTimer = null;
    iob = null;
    if (activityRoom && activityRoomHandler) {
      try {
        activityRoom.off?.(SPEAKERS_EVENT, activityRoomHandler);
      } catch {
        /* a room the handler never fit */
      }
    }
    activityRoom = null;
    activityRoomHandler = null;
    inFlight = null;
    for (const ev of attached) {
      try {
        win.removeEventListener(ev, note, { capture: true });
      } catch {
        /* one the window does not carry */
      }
    }
    attached.length = 0;
    if (visibilityAttached) {
      try {
        doc?.removeEventListener("visibilitychange", onVisibility);
      } catch {
        /* a document the listener never fit */
      }
      visibilityAttached = false;
    }
  }

  return {
    report,
    flush,
    note,
    watchTick,
    idleTick,
    roomTick,
    reportDeafen,
    reReport,
    afk,
    dispose,
  };
}
