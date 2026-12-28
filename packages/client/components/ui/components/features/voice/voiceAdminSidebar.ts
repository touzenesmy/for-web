/**
 * Whether one sidebar participant is deafened, ported from
 * `patch-voiceadmin.js` (#26): the LiveKit variant read the row's own
 * participant flags, while the current-call variant hardcoded `false`, so the
 * deafen icon only ever followed the roster. The patch reads the roster entry
 * the controller keeps for the channel the client is in, falls back to the
 * local participant's own deafen state when the user has no roster entry, and
 * traces the icon value whenever it changes.
 *
 * Deviations from the patch: the channel and roster reads go through optional
 * chaining and the channel object is cast to the roster shape it keeps
 * (`voiceParticipants`), where the patch truthy-checked each link; the icon
 * bookkeeping reuses `__stoatIconLast ??= {}`; and the trace pushes through
 * `__stoatTrace?.()` instead of a truthy check.
 */
import type { VoiceParticipant } from "@stoat/lib";
import type { StoatVoiceAdminGlobals } from "@stoat/lib/stoatVoiceAdminGlobals";

/** The roster shape the channel keeps for its voice participants */
interface VoiceRoster {
  voiceParticipants?: Map<string, VoiceParticipant>;
}

/**
 * The deafened icon value for one sidebar participant: the roster entry when
 * the channel keeps one, otherwise the local participant's own deafen state.
 * Traces `icon:deafened` whenever the value changes, and reads `false` when
 * anything throws.
 */
export function voiceAdminDeafened(
  globals: StoatVoiceAdminGlobals,
  userId: string,
): boolean {
  try {
    const v = globals.__stoatRtc?.channel?.();
    if (!v) return false;
    const cid = v.id || v._id;
    const channel = cid
      ? (globals.__stoatState?.channels?.get?.(cid) as VoiceRoster | undefined)
      : undefined;
    const p = channel?.voiceParticipants?.get(userId);
    const sd = (() => {
      try {
        const r = globals.__stoatRtc;
        if (!r?.deafen || r.deafen() !== true) return false;
        const s = globals.__stoatSelfId?.();
        return !!s && s === userId;
      } catch {
        return false;
      }
    })();
    const localDeafened = (() => {
      try {
        const r = globals.__stoatRtc;
        const rm = r?.room?.();
        const lp = rm?.localParticipant as { identity?: string } | undefined;
        if (lp && (lp.identity === userId || !userId) && r?.deafen)
          return !!r.deafen();
      } catch {
        /* no local participant, or no deafen state to read */
      }
      return false;
    })();
    const val = p ? !p.isReceiving() || sd : sd || localDeafened;
    try {
      const last = (globals.__stoatIconLast ??= {});
      if (last[userId] !== val) {
        last[userId] = val;
        globals.__stoatTrace?.("icon:deafened", {
          user: userId,
          value: val,
          roster: !!p,
          channel: cid,
        });
      }
    } catch {
      /* the trace ring is bookkeeping */
    }
    return val;
  } catch {
    return false;
  }
}
