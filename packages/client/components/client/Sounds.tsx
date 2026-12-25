import { createContext, JSXElement, useContext } from "solid-js";

import { Sounds, TypeSounds, useState } from "@revolt/state";
import callCallingSound from "../../public/assets/sounds/call_calling.mp3";
import callRingingSound from "../../public/assets/sounds/call_ringing.mp3";
import deafenSound from "../../public/assets/sounds/deafen.mp3";
import messageSound from "../../public/assets/sounds/message1.mp3";
import muteSound from "../../public/assets/sounds/mute.mp3";
import streamEndSound from "../../public/assets/sounds/stream_ended.mp3";
import streamStartSound from "../../public/assets/sounds/stream_started.mp3";
import streamViewerJoinSound from "../../public/assets/sounds/stream_user_joined.mp3";
import streamViewerLeaveSound from "../../public/assets/sounds/stream_user_left.mp3";
import undeafenSound from "../../public/assets/sounds/undeafen.mp3";
import unmuteSound from "../../public/assets/sounds/unmute.mp3";
import userJoinVoiceSound from "../../public/assets/sounds/user_join.mp3";
import userLeaveVoiceSound from "../../public/assets/sounds/user_leave.mp3";
import userMovedSound from "../../public/assets/sounds/user_moved.mp3";

/**
 * The asset every UI sound event plays.
 *
 * The upstream placeholders were 3.7 KB Ogg files of digital silence (all of
 * them the same bytes), so every blip was inaudible; these are the per-event
 * MP3s the instance ships instead, one asset per event so the mapping is
 * readable in source rather than recovered from a minified bundle.
 */
export const SOUND_ASSETS: Record<keyof TypeSounds, string> = {
  deafen: deafenSound,
  message: messageSound,
  mute: muteSound,
  ringtoneIncoming: callRingingSound,
  ringtoneOutgoing: callCallingSound,
  streamEnd: streamEndSound,
  streamStart: streamStartSound,
  streamViewerJoin: streamViewerJoinSound,
  streamViewerLeave: streamViewerLeaveSound,
  undeafen: undeafenSound,
  unmute: unmuteSound,
  userJoinVoice: userJoinVoiceSound,
  userLeaveVoice: userLeaveVoiceSound,
  userMoved: userMovedSound,
};

/**
 * A controller class for making sure sounds are managed in one place and to prevent undesirable sound overlaps
 */
export class SoundController {
  readonly soundState: Sounds;

  node?: HTMLAudioElement;

  lastPlayedSound?: keyof TypeSounds;

  constructor(soundState: Sounds) {
    this.soundState = soundState;

    this.isPlaying = this.isPlaying.bind(this);
    this.canPlay = this.canPlay.bind(this);
    this.playSound = this.playSound.bind(this);
  }

  /**
   * Get whether a sound is currently being played by the sound controller
   *
   * @returns Whether a sound is currently playing
   */
  isPlaying(): boolean {
    return this.node?.paused ?? false;
  }

  /**
   * Get whether a sound can be played right now
   *
   * @param newSound Sound to check for playability
   * @returns Whether the sound passed is playable currently
   */
  canPlay(newSound: keyof TypeSounds): boolean {
    // Never let a sound turned off play
    if (!this.soundState.enabled(newSound)) {
      return false;
    }

    // Always let the sound play if nothing is currently playing
    if (!this.isPlaying()) {
      return true;
    }

    // If there are any cases where you don't want sound collisions, put them here.
    // None for now.
    return true;
  }

  /**
   * Play a sound, following the rules of sound playability unless force is true
   *
   * @param sound The sound to play
   * @param force Bypass canPlay check
   * @returns Whether the sound played
   */
  playSound(sound: keyof TypeSounds, force?: boolean): boolean {
    if (!force && !this.canPlay(sound)) {
      return false;
    }
    this.node = new Audio(SOUND_ASSETS[sound]);
    this.lastPlayedSound = sound;
    this.node.play();
    return true;
  }
}

const soundContext = createContext(null! as SoundController);

export function SoundContext(props: { children: JSXElement }) {
  const { sounds } = useState();

  const controller = new SoundController(sounds);

  return (
    <soundContext.Provider value={controller}>
      {props.children}
    </soundContext.Provider>
  );
}

export function useSound(): SoundController {
  return useContext(soundContext);
}
