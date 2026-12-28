/**
 * Sound gating, ported from the patch-web `patch-voiceadmin.js` bundle patch's
 * "sound gating" section: every UI blip is a fresh audio element, and measured on
 * the client a blip starts 4–6 ms after LiveKit's `setMicrophoneEnabled` promise
 * resolves — while the capture device is still being opened or torn down, so the
 * OS switches the output endpoint under a sound that just started (the "zzZ"
 * crackle on join+deafen). The gate holds a blip until the mic has been quiet for
 * `MIC_QUIET_MS`, and the join blip additionally waits for the noise filter to
 * have processed its first frame.
 *
 * The patch is a section of one bundle: `micQuietUntil` and the three deadlines
 * become one factory, and `__stoatMicBusy`, `__stoatMicMark`, `__stoatCanPublish`,
 * `__stoatSound` and `__stoatJoinSound` are published by the installer.
 *
 * Deviations from the patch:
 *   - the patch reached for `window` and `Date.now()` directly; `globals()` and
 *     `now()` are injected, so a test can inject a plain object and a fake clock
 *   - the patch armed the retry with a bare `setTimeout(run, …)` it never tracked;
 *     every arm goes through `arm()`, which remembers the handle so `dispose()`
 *     clears a sound still waiting out its budget
 *   - the join blip's filter wait also covers a DFN call that is not the first join
 *     (`dfnMode`), which is what the patch did; only the first join pays the settle
 *     time when RNNoise is not involved
 *   - the patch's inner `try { … } catch (_) {}` around the settings read in
 *     `__stoatMicMark` is gone: the read is an optional-property access, which
 *     cannot throw
 *   - `pending()` is typed `unknown`, so the port casts it to `number` for the
 *     `> 0` test rather than comparing `unknown`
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

/** How long the mic must be quiet before a blip plays, ms */
const MIC_QUIET_MS = 350;

/** Stop waiting for the filter: ready + 500 ms, 2.5 s at most, ms */
const FILTER_WAIT_MS = 2500;

/** A first-ever DFN use downloads 12.6 MB, ms */
const FILTER_LOAD_MS = 8000;

/** How often a held sound is re-examined, ms */
const POLL_MS = 40;

/** How long the mic's quiet tail is re-checked at, ms */
const QUIET_POLL_CAP = 130;

/** The extra the quiet tail asks for past the last mic mark, ms */
const QUIET_SLACK = 15;

/** A sound waits this long at most when it is not told, ms */
const DEFAULT_BUDGET_MS = 2500;

/** Everything the sound gate reads from the outside world */
export interface StoatSoundGateDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `Date.now()`, for the deadlines */
  now?: () => number;
}

/** The sound gate */
export interface StoatSoundGate {
  /** The mic just moved: hold blips for `MIC_QUIET_MS` */
  micBusy(): void;
  /** `window.__stoatMicMark(value)`: as `micBusy()`, and reset the filter stamp */
  micMark(value: boolean): boolean;
  /** Whether the server would let this member publish, `true` when unknown */
  canPublish(): boolean;
  /** `window.__stoatSound(fn, budget)`: run `fn` once quiet */
  sound(fn: () => void, budget?: number): void;
  /** `window.__stoatJoinSound(fn, budget)`: run `fn` once quiet and filtered */
  joinSound(fn: () => void, budget?: number): void;
  /** Hold `fn` until the mic is quiet, and — when `waitForFilter` — the filter too */
  runWhenQuiet(fn: () => void, budget?: number, waitForFilter?: boolean): void;
  /** Unwind: every held sound */
  dispose(): void;
}

/** The local participant's publish permission, as the gate reads it */
interface StoatPublishPermission {
  permissions?: { canPublish?: unknown };
}

/** Build the sound gate over the outside world */
export function createStoatSoundGate(
  deps?: StoatSoundGateDeps,
): StoatSoundGate {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const now = deps?.now ?? (() => Date.now());

  let micQuietUntil = 0;
  const armed = new Set<StoatVoiceAdminTimerHandle>();

  /** Arm `fn` again, remembering the handle so `dispose()` can clear it */
  function arm(fn: () => void, ms: number): void {
    const handle: StoatVoiceAdminTimerHandle = timers.timeout(() => {
      armed.delete(handle);
      fn();
    }, ms);
    armed.add(handle);
  }

  function micBusy(): void {
    micQuietUntil = now() + MIC_QUIET_MS;
  }

  function micMark(value: boolean): boolean {
    micBusy();
    if (value) {
      const g = globals();
      const st = g.__stoatVoiceSettings;
      if (st && st.noiseSupression === "dfn") {
        // a live-mic call already has its (constructed) node: leave the stamp
        // alone so an unmute sound is not delayed. Only a genuine first build
        // for this call resets it.
        const ready =
          !!g.__stoatNoise?.isReadyFor &&
          g.__stoatNoise.isReadyFor(g.__stoatNoiseCtx ?? g.__stoatVoiceCtx);
        if (!ready) g.__stoatNoiseReadyAt = 0;
      }
    }
    return value;
  }

  // Publishing can be denied by the server (the AFK channel does exactly that).
  // livekit-client then throws PublishTrackError from setMicrophoneEnabled, which
  // used to open the error modal and leave micOn/deafen unchanged — so a member
  // in AFK could neither mute nor deafen, and left for the next channel with the
  // mic still "on". These toggles change the preference instead when that happens.
  function canPublish(): boolean {
    try {
      const room = globals().__stoatRtc?.room?.();
      const lp = room?.localParticipant as StoatPublishPermission | undefined;
      if (!lp || !lp.permissions) return true;
      return lp.permissions.canPublish !== false;
    } catch {
      return true;
    }
  }

  function runWhenQuiet(
    fn: () => void,
    budget?: number,
    waitForFilter?: boolean,
  ): void {
    const end = now() + (budget || DEFAULT_BUDGET_MS);
    const filterEnd = now() + FILTER_WAIT_MS;
    const loadEnd = now() + FILTER_LOAD_MS;
    // Only the FIRST join after launch pays the extra settle time: measured at
    // the first join, the join sound's output had ~8 silent 10 ms blocks in its
    // first 220 ms (the audio thread still catching up after the chain start).
    const first = !globals().__stoatFirstJoinDone;
    let sawLoading = false;
    let clearedAt = 0;
    const gen = globals().__stoatCallGen || 0;
    const run = (): void => {
      const live = globals();
      // the call this sound belongs to is over: drop it (a quick channel jump used
      // to fire every held join sound on the next channel's stamp)
      if ((live.__stoatCallGen || 0) !== gen) return;
      // an unmute/deafen sound in a DFN call lands on the same audio thread the
      // model builds on: wait for any build in flight, whichever sound it is
      const pending =
        !!live.__stoatNoise &&
        typeof live.__stoatNoise.pending === "function" &&
        (live.__stoatNoise.pending() as number) > 0;
      if (pending) sawLoading = true;
      else if (sawLoading && !clearedAt) clearedAt = now();
      if (pending && now() < loadEnd) {
        arm(run, POLL_MS);
        return;
      }
      const quiet = micQuietUntil - now();
      if (quiet > 0 && now() < end) {
        arm(run, Math.min(quiet + QUIET_SLACK, QUIET_POLL_CAP));
        return;
      }
      const st = live.__stoatVoiceSettings;
      const dfnMode = !!(st && st.noiseSupression === "dfn");
      if (waitForFilter || dfnMode) {
        // DFN's node builds on a *new* AudioContext per join (a new Room), and its
        // constructor blocks the audio thread for ~0.5-1 s, so every DFN join
        // waits for the worklet's "ready"; RNNoise is compiled at launch, so only
        // its first join used to need the wait.
        if (first || dfnMode) {
          const readyAt = live.__stoatNoiseReadyAt || 0;
          // a wait that saw a build in flight keeps the extended deadline: once the
          // build finishes, filterEnd is already in the past and the 500 ms settle
          // would be skipped (measured: sound 21 ms after ready on a slow load)
          const warm = !!readyAt && live.__stoatNoiseWarmAt === readyAt;
          const settle = Math.max(
            readyAt ? readyAt + (warm ? 0 : 500) : 0,
            clearedAt ? clearedAt + 500 : 0,
          );
          const deadline = Math.max(
            filterEnd,
            sawLoading ? loadEnd : 0,
            settle,
          );
          if ((!readyAt || now() < settle) && now() < deadline) {
            arm(run, POLL_MS);
            return;
          }
        }
      }
      if (waitForFilter) live.__stoatFirstJoinDone = true;
      try {
        fn();
      } catch {
        /* a sound that throws */
      }
    };
    arm(run, 0);
  }

  const sound = (fn: () => void, budget?: number): void =>
    runWhenQuiet(fn, budget, false);
  const joinSound = (fn: () => void, budget?: number): void =>
    runWhenQuiet(fn, budget, true);

  function dispose(): void {
    for (const handle of armed) timers.clearTimeout(handle);
    armed.clear();
    micQuietUntil = 0;
  }

  return {
    micBusy,
    micMark,
    canPublish,
    sound,
    joinSound,
    runWhenQuiet,
    dispose,
  };
}
