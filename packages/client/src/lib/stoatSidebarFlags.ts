/**
 * The sidebar row's camera and screenshare flags, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's early helper block (`__stoatSidebarFlags`),
 * which the live-call participant row adapter reads: `ParticipantLive()` in
 * `components/ui/components/features/voice/VoiceChannelPreview.tsx` asks
 * `__stoatSidebarFlags(participant().identity)` for both flags, because the stock
 * adapter hardcodes them false and the channel's screen-share icon vanished once you
 * joined a call.
 *
 * The roster is read first — the same source the pre-join fallback reads — and the
 * live room's publication is the fallback for the instant between clicking share and
 * the roster event landing, which is why a share restart shows the icon immediately.
 * A flag is true when the participant says so, and false for both when nothing says
 * otherwise: no controller, no channel, no channel in the store, no such participant,
 * no room, no publication, a muted publication or one with no track and no `trackSid`.
 *
 * Deviations from the patch:
 *   - the patch reached for `window` directly; `globals()` is injected, so a test can
 *     inject a plain object
 *   - the patch read the roster participant's `isCamera()` and `isScreensharing()`, the
 *     room's `getTrackPublication()` and the publication's `isMuted`, `track` and
 *     `trackSid` off untyped `window` reads; the port narrows the roster through
 *     `StoatVoiceParticipantView`, the room's participants through
 *     `StoatSidebarParticipantView` and the publications through
 *     `StoatSidebarPublicationView`
 *   - the patch picked the local participant on a truthy `rm.localParticipant` and read
 *     its `identity` unguarded; the port narrows it through the same view the remote
 *     scan uses, which requires the identity it matches on
 *   - the patch spelled the two publication sources inline; `SOURCE_CAMERA` and
 *     `SOURCE_SHARE` carry them
 */

import type {
  StoatFlagChannelView,
  StoatSidebarFlags,
  StoatSidebarParticipantView,
  StoatSidebarPublicationView,
  StoatVoiceAdminGlobals,
  StoatVoiceParticipantView,
} from "./stoatVoiceAdminGlobals";
import { stoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The publication source a camera track carries */
const SOURCE_CAMERA = "camera";

/** The publication source a screen share carries */
const SOURCE_SHARE = "screen_share";

/** Everything a test can hand the sidebar flags */
export interface StoatSidebarFlagsDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
}

/** The sidebar flags the participant row's two getters read */
export interface StoatSidebarFlagsModule {
  /** The camera and screenshare flags for one user */
  flags(userId: string): StoatSidebarFlags;
}

/** The voice participants a channel view holds, or null when it has none */
const participantsOf = (
  item: unknown,
): Map<string, StoatVoiceParticipantView> | null => {
  const found = (item as StoatFlagChannelView | null | undefined)
    ?.voiceParticipants;
  return found && typeof found.get === "function" ? found : null;
};

/** A participant the flags can match on, or null when it carries no identity */
const participantOf = (item: unknown): StoatSidebarParticipantView | null => {
  const found = item as StoatSidebarParticipantView | null | undefined;
  return found && typeof found.identity === "string" ? found : null;
};

/** A track publication, or null when there is none */
const publicationOf = (item: unknown): StoatSidebarPublicationView | null => {
  const found = item as StoatSidebarPublicationView | null | undefined;
  return found && typeof found === "object" ? found : null;
};

/** Build the sidebar flags over the outside world */
export function createStoatSidebarFlags(
  deps?: StoatSidebarFlagsDeps,
): StoatSidebarFlagsModule {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;

  const flags = (userId: string): StoatSidebarFlags => {
    try {
      const cid = globals().__stoatRtc?.channel?.();
      const id = cid ? cid.id || cid._id : "";
      const found = id ? globals().__stoatState?.channels?.get?.(id) : null;
      const participant = participantsOf(found)?.get(userId);
      if (participant) {
        return {
          camera: !!(participant.isCamera && participant.isCamera()),
          screenshare: !!(
            participant.isScreensharing && participant.isScreensharing()
          ),
        };
      }
    } catch {
      /* the controller may not be published yet, or the store may not have the channel */
    }
    try {
      const room = globals().__stoatRtc?.room?.();
      if (room) {
        let part: StoatSidebarParticipantView | null = null;
        const local = participantOf(room.localParticipant);
        if (local && (local.identity === userId || !userId)) part = local;
        if (!part) {
          const remote = room.remoteParticipants;
          if (remote) {
            for (const value of remote.values()) {
              const candidate = participantOf(value);
              if (candidate && candidate.identity === userId) {
                part = candidate;
                break;
              }
            }
          }
        }
        if (part) {
          const matched = part;
          const publication = (
            source: string,
          ): StoatSidebarPublicationView | null => {
            try {
              const found = matched.getTrackPublication
                ? matched.getTrackPublication(source)
                : null;
              return publicationOf(found);
            } catch {
              /* the getter may not be there */
            }
            return null;
          };
          const camera = publication(SOURCE_CAMERA);
          const share = publication(SOURCE_SHARE);
          return {
            camera: !!(
              camera &&
              !camera.isMuted &&
              (camera.track || camera.trackSid)
            ),
            screenshare: !!(
              share &&
              !share.isMuted &&
              (share.track || share.trackSid)
            ),
          };
        }
      }
    } catch {
      /* the room may not be there yet */
    }
    return { camera: false, screenshare: false };
  };

  return { flags };
}
