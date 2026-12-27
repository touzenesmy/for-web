/**
 * Soundboard sink rules for the audio sink in RoomAudioManager.
 *
 * The soundboard publishes its audio as extra room tracks marked with the
 * `stoat-soundboard` track name and the `screen_share_audio` source. The sink
 * needs three decisions per track: the volume to play it at, whether to mute
 * it, and whether to (re)subscribe it when the watch gate says a share is not
 * being watched. These helpers carry that logic out of the component.
 */

/** The track name the soundboard publishes its audio under */
export const SOUNDBOARD_TRACK_NAME = "stoat-soundboard";

/** The source soundboard audio tracks are published with */
const SCREEN_SHARE_AUDIO_SOURCE = "screen_share_audio";

/** A remote track publication, as far as the soundboard sink cares */
export interface SoundboardTrackPublication {
  trackName?: string;
  source?: string;
  isDesired?: boolean;
  isSubscribed?: boolean;
  setSubscribed?(subscribed: boolean): void;
}

/** A track reference from the room, as far as the soundboard sink cares */
export interface SoundboardTrackReference {
  participant: { identity: string };
  publication?: SoundboardTrackPublication;
  source?: string;
}

/** The voice settings the sink reads */
export interface SoundboardVoice {
  outputVolume: number;
  soundboardVolume: number;
  soundboardMuted: boolean;
  getUserVolume(userId: string): number;
  getScreenShareVolume(userId: string): number;
  getUserMuted(userId: string): boolean;
  getScreenShareMuted(userId: string): boolean;
}

/** The watch gate the voice admin UI installs on `window` */
export interface WatchGate {
  audioWanted(userId: string): boolean;
  forgetDisabled?(publication: SoundboardTrackPublication): void;
}

/**
 * The watch gate installed by the voice admin UI, if it is running
 */
const watchGate = (): WatchGate | undefined => {
  if (typeof window === "undefined") return undefined;

  const gate = (
    window as unknown as {
      __stoatWatch?: WatchGate;
    }
  ).__stoatWatch;

  return gate ?? undefined;
};

/**
 * Whether a track is a soundboard track: its publication is named
 * `stoat-soundboard` and its source is screen share audio. A microphone track
 * that merely carries the name stays a normal track governed by the
 * publisher's per-user volume and mute.
 */
export function isSoundboardTrack(track: SoundboardTrackReference): boolean {
  const publication = track.publication;

  if (!publication || publication.trackName !== SOUNDBOARD_TRACK_NAME) {
    return false;
  }

  const publicationSource = publication.source;

  if (
    publicationSource != null &&
    publicationSource !== SCREEN_SHARE_AUDIO_SOURCE
  ) {
    return false;
  }

  const source = track.source != null ? track.source : publicationSource;

  return source === SCREEN_SHARE_AUDIO_SOURCE;
}

/**
 * The volume the audio sink should play a track at: soundboard tracks stack
 * the soundboard volume onto the publisher's per-user volume, shares use the
 * publisher's share volume and everyone else uses the per-user volume.
 */
export function soundboardVolumeFor(
  track: SoundboardTrackReference,
  voice: SoundboardVoice,
): number {
  const identity = track.participant.identity;

  if (isSoundboardTrack(track)) {
    return (
      voice.outputVolume *
      voice.soundboardVolume *
      voice.getUserVolume(identity)
    );
  }

  if (track.source === SCREEN_SHARE_AUDIO_SOURCE) {
    return voice.outputVolume * voice.getScreenShareVolume(identity);
  }

  return voice.outputVolume * voice.getUserVolume(identity);
}

/**
 * Whether the audio sink should mute a track: soundboard tracks stack the
 * soundboard mute onto the publisher's per-user mute, shares follow the share
 * mute and the watch gate, everyone else follows the per-user mute. Deafening
 * mutes everything.
 */
export function soundboardMutedFor(
  track: SoundboardTrackReference,
  voice: SoundboardVoice,
  deafen: boolean,
): boolean {
  const identity = track.participant.identity;

  if (isSoundboardTrack(track)) {
    return voice.soundboardMuted || voice.getUserMuted(identity) || deafen;
  }

  if (track.source === SCREEN_SHARE_AUDIO_SOURCE) {
    const gate = watchGate();

    return (
      voice.getScreenShareMuted(identity) ||
      (!!gate && !gate.audioWanted(identity)) ||
      deafen
    );
  }

  return voice.getUserMuted(identity) || deafen;
}

/**
 * Apply the subscription rule to a remote audio track: a share whose sound is
 * not being watched is unsubscribed (unless the server already wants it
 * disabled) and everything else is subscribed. Soundboard tracks are exempt
 * from the skip, so they stay subscribed while their share is unwatched.
 */
export function applyTrackSubscription(track: SoundboardTrackReference): void {
  const publication = track.publication;

  if (!publication) {
    return;
  }

  const gate = watchGate();
  const skip =
    !!gate &&
    track.source === SCREEN_SHARE_AUDIO_SOURCE &&
    !isSoundboardTrack(track) &&
    !gate.audioWanted(track.participant.identity);

  if (skip) {
    if (typeof gate?.forgetDisabled === "function") {
      gate.forgetDisabled(publication);
    }

    if (publication.setSubscribed && publication.isDesired !== false) {
      publication.setSubscribed(false);
    }
  } else if (publication.setSubscribed && publication.isSubscribed !== true) {
    publication.setSubscribed(true);
  }
}
