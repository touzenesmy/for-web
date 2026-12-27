/**
 * Soundboard-aware audio sink rules, shared by `RoomAudioManager` and the
 * source unit tests. A soundboard track is identified by BOTH the track name
 * and the `screen_share_audio` source, so a microphone track merely named
 * `stoat-soundboard` stays a normal track governed by the member's own volume
 * and mute. A soundboard sink stacks the per-member volume/mute on top of the
 * soundboard volume/mute, and the watch gate never unsubscribes a full
 * soundboard track.
 */
export const SOUNDBOARD_TRACK_NAME = "stoat-soundboard";
const SCREEN_SHARE_AUDIO = "screen_share_audio";

/** The track fields the sink rules read (a LiveKit TrackReference fits) */
export type SinkTrack = {
  source?: string;
  publication?: {
    trackName?: string;
    source?: string;
    isSubscribed?: boolean;
    isDesired?: boolean;
    setSubscribed?(value: boolean): void;
  };
  participant: { identity: string };
};

/** The `window.__stoatWatch` gate (patch-voiceadmin; absent when unpatched) */
export type WatchGate = {
  audioWanted(identity: string): boolean;
  forgetDisabled?(publication: unknown): void;
};

/** Volume inputs from the voice store */
export type SinkVolumeState = {
  outputVolume: number;
  soundboardVolume: number;
  getScreenShareVolume(identity: string): number;
  getUserVolume(identity: string): number;
};

/** Mute inputs from the voice store */
export type SinkMuteState = {
  soundboardMuted: boolean;
  getScreenShareMuted(identity: string): boolean;
  getUserMuted(identity: string): boolean;
};

/** True when the track is a soundboard publication (name AND source) */
export function isSoundboardTrack(track: SinkTrack | undefined): boolean {
  if (!track || !track.publication) return false;
  if (track.publication.trackName !== SOUNDBOARD_TRACK_NAME) return false;
  const publicationSource = track.publication.source;
  if (publicationSource != null && publicationSource !== SCREEN_SHARE_AUDIO)
    return false;
  const source = track.source != null ? track.source : publicationSource;
  return source === SCREEN_SHARE_AUDIO;
}

/** True when the watch gate wants this screen-share audio skipped */
export function skipsUnwatchedShare(
  track: SinkTrack,
  watch: WatchGate | undefined,
): boolean {
  return (
    !!watch &&
    track.source === SCREEN_SHARE_AUDIO &&
    !isSoundboardTrack(track) &&
    !watch.audioWanted(track.participant.identity)
  );
}

/** Apply the sink subscription rule for one track, returning the action taken */
export function applySinkSubscription(
  track: SinkTrack,
  watch: WatchGate | undefined,
): "skip" | "subscribe" | "keep" {
  const publication = track.publication;
  if (!publication) return "keep";
  if (skipsUnwatchedShare(track, watch)) {
    watch?.forgetDisabled?.(publication);
    if (publication.isDesired !== false) publication.setSubscribed?.(false);
    return "skip";
  }
  if (publication.isSubscribed !== true) {
    publication.setSubscribed?.(true);
    return "subscribe";
  }
  return "keep";
}

/** Effective volume for a remote audio sink */
export function sinkVolume(state: SinkVolumeState, track: SinkTrack): number {
  const identity = track.participant.identity;
  if (isSoundboardTrack(track)) {
    return (
      state.outputVolume *
      state.soundboardVolume *
      state.getUserVolume(identity)
    );
  }
  if (track.source === SCREEN_SHARE_AUDIO) {
    return state.outputVolume * state.getScreenShareVolume(identity);
  }
  return state.outputVolume * state.getUserVolume(identity);
}

/** Whether a remote audio sink must be silent (stock mute or watch gate) */
export function sinkMuted(
  state: SinkMuteState,
  track: SinkTrack,
  watch: WatchGate | undefined,
  deafen: boolean,
): boolean {
  const identity = track.participant.identity;
  if (isSoundboardTrack(track)) {
    return state.soundboardMuted || state.getUserMuted(identity) || deafen;
  }
  if (track.source === SCREEN_SHARE_AUDIO) {
    return (
      state.getScreenShareMuted(identity) ||
      (!!watch && !watch.audioWanted(identity)) ||
      deafen
    );
  }
  return state.getUserMuted(identity) || deafen;
}
