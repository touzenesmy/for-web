/**
 * The server-unmute republish watcher, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's "server unmute: publish the microphone
 * again" section: revoking `can_publish` in place makes the client drop its own
 * microphone publication, and an unmute writes `can_publish` back on the member
 * record without asking the client to publish again, so the member stays
 * inaudible until they toggle their own mic or reconnect. The watcher reads the
 * permission it lost and, on the way back up, asks `syncMicrophone()` to publish
 * with the user's own preference — a member who muted themselves stays silent,
 * because their preference decides and not the server's. The AFK channel
 * restoring permission in place takes the same path, and so does a leave out of
 * it.
 *
 * The edge alone can miss: `__stoatCanPublish()` answers true while the room or
 * its permissions are not yet in place, so a channel-switch reconnect samples a
 * true between the revoke and the reconnect's own deny, and that one true
 * consumes the edge — `publishDenied` stays false and the unmute that follows has
 * nothing to rise from. The repair reads that state directly instead of waiting
 * for an edge: permission allowed, the member's own switch says the microphone is
 * on, the room says it is not published. Every condition `syncMicrophone()` would
 * need is checked here, so a self-muted, push-to-talk or deafened member is never
 * polled into a publish, and the repair asks once — the room then reports the
 * microphone live and the next tick finds nothing to do.
 *
 * The patch is a section of one bundle: the 2 s interval the patch armed next to
 * `serverMuteRepublish()` is armed by the factory, and `dispose()` clears it.
 *
 * Deviations from the patch:
 *   - the patch reached for `window` and `setInterval` directly; `globals()` and
 *     `timers` are injected, so a test can inject plain objects and fake timers
 *   - `rtc.state()` and `rtc.transmitting()` are optional members of
 *     `StoatRtcView`, so the port reads `state()` through a local and calls
 *     `transmitting()` through the optional member: a controller without them
 *     skips the repair instead of throwing into the interval's catch
 *   - the controller declares `syncMicrophone()` private, so the globals view the
 *     write in `components/rtc/state.tsx` satisfies cannot carry it; the port reads
 *     `__stoatRtc` through `StoatRtcRepublishView`, which adds the member the ask
 *     needs, the same way `stoatWatch.ts` casts `__stoatVoice`
 *   - the patch read `room.localParticipant` and touched `isMicrophoneEnabled`
 *     off it; the room view types the participant `unknown`, so the port narrows
 *     it to the one field it reads
 */

import type {
  StoatRtcRepublishView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How often the watcher runs, ms */
const REPUBLISH_MS = 2000;

/** The room state a microphone may be published in */
const CONNECTED = "CONNECTED";

/** The ring entry the ask carries */
const TRACE_REPUBLISH = "servermute:republish";

/** Everything a test can hand the republish watcher */
export interface StoatServerRepublishDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
}

/** The republish watcher: one pass every 2 s */
export interface StoatServerRepublish {
  /** One pass: the edge, then the four repair guards, then the ask */
  tick(): void;
  /** Unwind: the 2 s interval */
  dispose(): void;
}

/** Build the republish watcher over the outside world */
export function createStoatServerRepublish(
  deps?: StoatServerRepublishDeps,
): StoatServerRepublish {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;

  let publishDenied = false;
  let timer: StoatVoiceAdminTimerHandle | null = null;

  function tick(): void {
    const canPublish = globals().__stoatCanPublish;
    const denied = !!canPublish && !canPublish();
    const back = publishDenied && !denied;
    publishDenied = denied;

    const rtc = globals().__stoatRtc as
      | StoatRtcRepublishView
      | null
      | undefined;
    if (!rtc || typeof rtc.syncMicrophone !== "function") return;

    const voice = globals().__stoatVoice;
    const wants = !!(
      voice &&
      typeof voice.microphone === "function" &&
      voice.microphone()
    );
    if (!wants) return;

    if (!back) {
      if (denied) return;
      const state = rtc.state ? rtc.state() : null;
      if (state !== CONNECTED) return;
      if (!rtc.speakingPermission) return;
      if (!rtc.transmitting?.()) return;
      const room = typeof rtc.room === "function" ? rtc.room() : null;
      const lp = room?.localParticipant as
        | { isMicrophoneEnabled?: unknown }
        | null
        | undefined;
      if (!lp || lp.isMicrophoneEnabled !== false) return;
    }

    const payload: Record<string, unknown> = back ? {} : { repair: true };
    const trace = globals().__stoatTrace;
    try {
      trace?.(TRACE_REPUBLISH, payload);
    } catch {
      /* a trace that threw leaves the ring one entry short */
    }
    try {
      rtc.syncMicrophone();
    } catch {
      /* a sync that threw leaves the microphone one tick stale */
    }
  }

  function dispose(): void {
    if (timer) timers.clearInterval(timer);
    timer = null;
  }

  timer = timers.interval(() => {
    try {
      tick();
    } catch {
      /* one tick that threw leaves the microphone one tick stale */
    }
  }, REPUBLISH_MS);

  return { tick, dispose };
}
