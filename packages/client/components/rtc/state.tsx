import {
  Accessor,
  batch,
  createContext,
  createEffect,
  createSignal,
  JSX,
  on,
  Setter,
  useContext,
} from "solid-js";
import {
  RoomContext,
  TrackReferenceOrPlaceholder,
  useTracks,
} from "solid-livekit-components";

import { Channel } from "@stoat/lib";
import {
  type ScreenShareQuality,
  SCREEN_SHARE_LOW,
  screenShareQualities,
} from "@stoat/lib/screenShare";
import { stoatVoiceAdminGlobals } from "@stoat/lib/stoatVoiceAdminGlobals";
import {
  AudioPresets,
  LocalTrackPublication,
  Room,
  Track,
  VideoPresets,
} from "livekit-client";

import { SoundController, useSound } from "@revolt/client";
import { useInstance } from "@revolt/instance";
import { ModalController, useModals } from "@revolt/modal";
import { useState } from "@revolt/state";
import {
  NoiseSuppresionState,
  ScreenShareQualityName,
  Voice as VoiceSettings,
} from "@revolt/state/stores/Voice";
import { VoiceCallCardContext } from "@revolt/ui/components/features/voice/callCard/VoiceCallCard";

import { Device, useDevice } from "@revolt/common";
import { InRoom } from "./components/InRoom";
import { RoomAudioManager } from "./components/RoomAudioManager";
import { VoiceKeybinds } from "./components/VoiceKeybinds";
import { VoiceProcessor } from "./VoiceProcessor";

type State =
  | "READY"
  | "DISCONNECTED"
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING";

export type VoiceLayout = "fullscreen" | "expanded" | "collapsed" | undefined;

/** `livekit-client`'s `DisconnectReason`, by number, the way the ring logged it */
const DISCONNECT_REASONS: Record<number, string> = {
  0: "UNKNOWN",
  1: "CLIENT_INITIATED",
  2: "DUPLICATE_IDENTITY",
  3: "SERVER_SHUTDOWN",
  4: "PARTICIPANT_REMOVED",
  5: "ROOM_DELETED",
  6: "STATE_MISMATCH",
  7: "JOIN_FAILURE",
  8: "MIGRATION",
  9: "SIGNAL_CLOSE",
  10: "ROOM_CLOSED",
  11: "USER_UNAVAILABLE",
};

/** Reasons that end the call, so a transient-disconnect ladder must not chase them */
const TERMINAL_DISCONNECT_REASONS = [1, 2, 4, 5, 6, 7, 10, 11];

/** The same endings, by name, for a room that reports the reason as a string */
const TERMINAL_DISCONNECT_NAMES =
  /CLIENT_INITIATED|DUPLICATE_IDENTITY|PARTICIPANT_REMOVED|ROOM_DELETED|ROOM_CLOSED|STATE_MISMATCH|JOIN_FAILURE|USER_UNAVAILABLE/i;

/**
 * Run one marker cleanup on its own, so a store that throws cannot take the
 * rest down with it
 */
const quiet = (fn: () => void) => {
  try {
    fn();
  } catch {
    /* the marker stays; the next leave tries again */
  }
};

/**
 * Voice call state and controls
 */
export class Voice {
  #settings: VoiceSettings;

  channel: Accessor<Channel | undefined>;
  #setChannel: Setter<Channel | undefined>;

  room: Accessor<Room | undefined>;
  #setRoom: Setter<Room | undefined>;

  vidTracks: Accessor<TrackReferenceOrPlaceholder[]>;

  state: Accessor<State>;
  #setState: Setter<State>;

  deafen: Accessor<boolean>;
  microphone: Accessor<boolean>;

  video: Accessor<boolean>;
  #setVideo: Setter<boolean>;

  screenshare: Accessor<boolean>;
  #setScreenshare: Setter<boolean>;

  layout: Accessor<VoiceLayout>;
  #setLayout: Setter<VoiceLayout>;

  focusId: Accessor<string | undefined>;
  #setFocus: Setter<string | undefined>;

  showBar: Accessor<boolean>;
  #setShowBar: Setter<boolean>;

  /**
   * Push to talk is held, or was let go less than the release delay ago
   */
  pushToTalkActive: Accessor<boolean>;
  #setPushToTalkActive: Setter<boolean>;
  #pushToTalkTimer?: ReturnType<typeof setTimeout>;

  /**
   * Push to mute is held, only does anything in voice activity
   */
  pushToMuteActive: Accessor<boolean>;
  #setPushToMuteActive: Setter<boolean>;

  // queue mic changes so a quick press and release can't overlap
  #micSync: Promise<void> = Promise.resolve();

  private sound: SoundController;
  private device: Device;

  private openModal;
  private config;
  private limits;
  private screenShareTracks: Set<string>;
  private voiceProcessor?: VoiceProcessor;

  constructor(
    voiceSettings: VoiceSettings,
    modals: ModalController,
    sound: SoundController,
    device: Device,
  ) {
    this.#settings = voiceSettings;
    this.sound = sound;
    this.device = device;

    const [channel, setChannel] = createSignal<Channel>();
    this.channel = channel;
    this.#setChannel = setChannel;

    const [room, setRoom] = createSignal<Room>();
    this.room = room;
    this.#setRoom = setRoom;

    this.vidTracks = () => [];

    const [state, setState] = createSignal<State>("READY");
    this.state = state;
    this.#setState = setState;

    this.deafen = () => voiceSettings.deafen;
    this.microphone = () => voiceSettings.micOn && !voiceSettings.deafen;

    // The icons, the admin UI and the reconnect pill read the controller back off
    // the window, so they can see what the voice overlay shows without going
    // through the component tree.
    stoatVoiceAdminGlobals().__stoatVoice = this;

    const [video, setVideo] = createSignal(false);
    this.video = video;
    this.#setVideo = setVideo;

    const [screenshare, setScreenshare] = createSignal(false);
    this.screenshare = screenshare;
    this.#setScreenshare = setScreenshare;

    const [layout, setLayout] = createSignal<VoiceLayout>();
    this.layout = layout;
    this.#setLayout = setLayout;

    const [focus, setFocus] = createSignal<string>();
    this.focusId = focus;
    this.#setFocus = setFocus;

    const [showBar, setShowBar] = createSignal(true);
    this.showBar = showBar;
    this.#setShowBar = setShowBar;

    const [pushToTalkActive, setPushToTalkActive] = createSignal(false);
    this.pushToTalkActive = pushToTalkActive;
    this.#setPushToTalkActive = setPushToTalkActive;

    const [pushToMuteActive, setPushToMuteActive] = createSignal(false);
    this.pushToMuteActive = pushToMuteActive;
    this.#setPushToMuteActive = setPushToMuteActive;

    const inst = useInstance();
    this.config = inst.config;
    this.limits = inst.limits;
    this.openModal = modals.openModal;

    this.screenShareTracks = new Set();

    // The sound gate and the trace read the live room off the window
    stoatVoiceAdminGlobals().__stoatRtc = this;

    // Setup settings listeners
    this.settingsListeners();
  }

  // Dynamically set echo cancellation and gain control when the settings are changed
  // These functions are needed to maintain reactivity. Don't ask me why but if you make them not functions it breaks.
  private settingsListeners() {
    const getSettings = () => this.#settings;

    const setEchoCancellation = (echoCancellation: boolean) => {
      const track = this.getMicrophoneTrack()?.audioTrack;
      if (track) {
        track.constraints.echoCancellation = echoCancellation;
      }
    };

    const setAutoGainControl = (autoGainControl: boolean) => {
      const track = this.getMicrophoneTrack()?.audioTrack;
      if (track) {
        track.constraints.autoGainControl = autoGainControl;
      }
    };

    const setNoiseSuppression = (noiseSuppression: NoiseSuppresionState) => {
      const track = this.getMicrophoneTrack()?.audioTrack;
      if (track) {
        if (noiseSuppression === "browser") {
          track.constraints.noiseSuppression = true;
          //@ts-expect-error voiceIsolation is not yet standard, but it supported by livekit and most chromium based browsers, including electron.
          track.constraints.voiceIsolation = true;
        } else {
          track.constraints.noiseSuppression = false;
          //@ts-expect-error voiceIsolation is not yet standard, but it supported by livekit and most chromium based browsers, including electron.
          track.constraints.voiceIsolation = false;
        }
      }
    };

    const restartTrack = () => {
      const track = this.getMicrophoneTrack()?.audioTrack;
      if (track) {
        track.restartTrack();
      }
    };

    createEffect(() => {
      setEchoCancellation(getSettings().echoCancellation ?? true);
      setAutoGainControl(getSettings().autoGainControl ?? true);
      setNoiseSuppression(getSettings().noiseSupression ?? "browser");
      restartTrack();
    });

    // switching input mode mid call
    createEffect(
      on(
        () => getSettings().inputMode,
        () => this.syncMicrophone(),
        { defer: true },
      ),
    );
  }

  async connect(channel: Channel, auth?: { url: string; token: string }) {
    const globals = stoatVoiceAdminGlobals();
    const viaLadder = !!globals.__stoatInternalRtc;
    globals.__stoatRtc = this;

    // A deep-filter chain takes a moment to warm up, and the mic is still hot
    // while it does, so give it a head start before the room is torn down. The
    // race keeps a prepare that never resolves from hanging the connect.
    await (async () => {
      try {
        const noise = globals.__stoatNoise;
        if (this.#settings.noiseSupression === "dfn" && noise?.prepare) {
          await Promise.race([
            noise.prepare?.(noise.ctx?.() ?? undefined, true),
            new Promise<null>((resolve) => {
              setTimeout(resolve, 1500);
            }),
          ]);
        }
      } catch {
        /* a broken noise chain is not worth blocking the connect over */
      }
    })();

    // Remember which channels the member left, so a stale `UserVoiceStateUpdate`
    // for a channel they left seconds ago can be told from a real one, and stamp
    // when they joined each of them
    (() => {
      try {
        const current = this.channel();
        const from = current?.id ?? null;
        const to = channel?.id ?? null;
        const leftAt = globals.__stoatLeftAt ?? (globals.__stoatLeftAt = {});
        const now = Date.now();
        for (const key in leftAt) {
          if (now - leftAt[key] > 12000) delete leftAt[key];
        }
        if (to) delete leftAt[to];
        if (from && to !== from) leftAt[from] = now;
        if (to) {
          const joinedAt = (globals.__stoatJoinedAt ??= {});
          joinedAt[to] = now;
        }
        globals.__stoatTrace?.("connect", { from, to });
      } catch {
        /* nothing to record */
      }
    })();

    (() => {
      if (viaLadder) {
        globals.__stoatInternalRtc = (globals.__stoatInternalRtc ?? 0) + 1;
      }
      globals.__stoatSwitching = 1;
      try {
        this.disconnect();
      } finally {
        globals.__stoatSwitching = 0;
        if (viaLadder) {
          globals.__stoatInternalRtc = (globals.__stoatInternalRtc ?? 0) - 1;
        }
      }
    })();

    this.device.setWakeLocked();

    const room = new Room({
      audioCaptureDefaults: {
        deviceId: this.#settings.preferredAudioInputDevice,
        echoCancellation: this.#settings.echoCancellation,
        noiseSuppression: this.#settings.noiseSupression === "browser",
        autoGainControl: this.#settings.autoGainControl,
        voiceIsolation: this.#settings.noiseSupression === "browser",
      },
      audioOutput: {
        deviceId: this.#settings.preferredAudioOutputDevice,
      },
      videoCaptureDefaults: {
        // TODO: Support higher resolutions based on limits
        resolution: VideoPresets.h720.resolution,
        deviceId: this.#settings.preferredVideoDevice,
      },
      adaptiveStream: true,
      dynacast: true,
      publishDefaults: {
        videoEncoding: VideoPresets.h720.encoding,
        screenShareEncoding: SCREEN_SHARE_LOW.encoding,
        videoCodec: "h264",
        audioPreset: AudioPresets.musicHighQualityStereo,
      },
    });

    this.vidTracks = useTracks(
      [
        { source: Track.Source.Camera, withPlaceholder: true },
        { source: Track.Source.ScreenShare, withPlaceholder: false },
      ],
      // use the new room instead of the old room
      { room: () => room, onlySubscribed: false },
    );

    // The effect below may not have flushed when a fast second join reads the
    // ownership guard, so stamp the owner synchronously, before it is queued
    globals.__stoatRoomOwner = room;

    batch(() => {
      this.#setRoom(room);
      this.#setChannel(channel);
      this.#setState("CONNECTING");
      this.#setVideo(false);
      this.#setScreenshare(false);
    });

    room.addListener("connected", () => {
      globals.__stoatJoinBlip = 0;
      globals.__stoatVoiceCtx = null;
      // a ready mic does not need a warm-up wait; an unavailable one does
      globals.__stoatNoiseReadyAt =
        this.speakingPermission &&
        this.#settings.micOn &&
        !this.#settings.deafen &&
        this.keysAllowMic()
          ? 0
          : Date.now();
      if (globals.__stoatJoinBlipT) clearTimeout(globals.__stoatJoinBlipT);
      this.#setState("CONNECTED");
      globals.__stoatConnectRetry = (globals.__stoatConnectRetry ?? 0) + 1;
      (() => {
        try {
          const cid = channel?.id ?? null;
          if (cid) {
            sessionStorage.setItem(
              "stoat-voice-rejoin",
              JSON.stringify({ channel: cid, at: Date.now() }),
            );
            globals.__stoatStampRejoin?.(cid);
            globals.__stoatTrace?.("connected", { channel: cid });
            globals.__stoatOnVoiceConnected?.(cid);
          }
          setTimeout(() => globals.__stoatTraceUpload?.("connected"), 3000);
        } catch {
          /* nothing to record */
        }
      })();
      setTimeout(() => globals.__stoatReportDeafen?.(5), 600);
      setTimeout(() => globals.__stoatReportDeafen?.(3), 2500);
      // through the mic queue, so muting while the mic is still starting sticks
      this.syncMicrophone();
      globals.__stoatMicBusy?.();
      // the blip rides the mic switch instead of the join, and only the first
      // one does: a channel switch must not blip twice
      if (!globals.__stoatJoinBlip) {
        globals.__stoatJoinBlip = 1;
        if (globals.__stoatJoinBlipT) clearTimeout(globals.__stoatJoinBlipT);
        const blip = () => {
          try {
            this.sound.playSound("userJoinVoice");
          } catch {
            /* the soundboard threw */
          }
        };
        if (globals.__stoatJoinSound) globals.__stoatJoinSound(blip, 3000);
        else setTimeout(blip, 80);
      }
      for (const p of room.remoteParticipants.values()) {
        const screenShareTrack = p.getTrackPublication(
          Track.Source.ScreenShare,
        );
        if (screenShareTrack) {
          this.screenShareTracks.add(screenShareTrack.trackSid);
        }
      }
    });

    room.addListener("disconnected", (reason) => {
      this.#setState("DISCONNECTED");
      const globals = stoatVoiceAdminGlobals();
      try {
        const rs = String(reason);
        const cid = channel?.id ?? null;
        const ring =
          globals.__stoatDisconnects ?? (globals.__stoatDisconnects = []);
        ring.push({ t: Date.now(), reason: rs, channel: cid });
        if (ring.length > 20) ring.shift();
        globals.__stoatTrace?.("disconnected", { reason: rs, channel: cid });
        console.warn("stoat-rtc: disconnected (" + rs + ")");
        if (/DUPLICATE_IDENTITY/i.test(rs) || Number(rs) === 2) {
          globals.__voiceAdminUI?.notice?.(
            "Voice disconnected",
            "Your account joined the call from another session (browser or desktop app), so this one was replaced.",
          );
        }
        if (globals.__stoatAutoReconnect === false) return;
        const rn = Number(rs);
        const reasonName = DISCONNECT_REASONS[rn];
        if (reasonName && !rs.startsWith(reasonName)) {
          console.warn(
            "stoat-rtc: disconnect reason " + rn + " (" + reasonName + ")",
          );
        }
        if (
          TERMINAL_DISCONNECT_REASONS.includes(rn) ||
          TERMINAL_DISCONNECT_NAMES.test(rs)
        ) {
          console.warn(
            "stoat-rtc: not reconnecting (" + (reasonName || rs) + ")",
          );
          return;
        }
        // a transient one: let the ladder reconnect, or reconnect straight away
        if (globals.__stoatConnectWithRetry) {
          globals.__stoatConnectWithRetry(channel, "reconnect");
        } else {
          this.connect(channel);
        }
      } catch {
        /* nothing to record */
      }
    });

    room.addListener("localTrackPublished", (pub) => {
      if (pub.audioTrack && pub.audioTrack.source === Track.Source.Microphone) {
        if (!pub.audioTrack.getProcessor()) {
          pub.audioTrack?.setProcessor(
            (this.voiceProcessor = new VoiceProcessor(this.#settings)),
          );
        }
      }
    });

    room.addListener("participantConnected", () => {
      this.sound.playSound("userJoinVoice");
    });

    room.addListener("participantDisconnected", () => {
      this.sound.playSound("userLeaveVoice");
    });

    room.addListener("trackPublished", (pub) => {
      if (pub.source === Track.Source.ScreenShare) {
        pub.once("subscribed", (track) => {
          // Play the sound once playback starts, which might be quite a bit after subscription
          // as it starts paused for the screen share settings modal.
          track.once("videoPlaybackStarted", () => {
            this.sound.playSound("streamStart");
            if (track.sid) {
              this.screenShareTracks.add(track.sid);
            }
          });
        });
      }
    });

    room.addListener("trackUnpublished", (unpub) => {
      if (this.screenShareTracks.has(unpub.trackSid)) {
        this.sound.playSound("streamEnd");
        this.screenShareTracks.delete(unpub.trackSid);
      }
    });

    // Another connect() or disconnect() may run while this one is waiting,
    // e.g. when quickly switching channels. Stop as soon as this room is no
    // longer the current one, so it can't stay connected in the background.
    // The stamped owner accepts as well as the signal, so the guard does not
    // depend on when the deferred effect happens to flush.
    const isCurrent = () =>
      globals.__stoatRoomOwner === room || this.room() === room;

    // Gather latency
    const selected = await Promise.any(
      this.config.features.livekit.nodes.map(async (node) => {
        return fetch(node.public_url.replace("wss", "https")).then(() => {
          return node.name;
        });
      }),
    );
    if (!isCurrent()) return;

    if (!auth) {
      auth = await channel.joinCall(selected);
      if (!isCurrent()) return;
    }

    try {
      await room.connect(auth.url, auth.token, {
        autoSubscribe: false,
      });
    } finally {
      // disconnect() may have been called while connecting
      if (!isCurrent()) room.disconnect();
    }
  }

  disconnect() {
    const globals = stoatVoiceAdminGlobals();
    globals.__stoatCallGen = (globals.__stoatCallGen ?? 0) + 1;
    globals.__stoatNoiseIdle?.();
    try {
      // a user leave clears the reload and share-resume markers; an internal
      // (ladder or switch) disconnect keeps them
      if (!globals.__stoatInternalRtc) {
        quiet(() => globals.__stoatCallLockRelease?.());
        quiet(() => sessionStorage.removeItem("stoat-voice-rejoin"));
        quiet(() => localStorage.removeItem("stoat-voice-rejoin-persist"));
        quiet(() => sessionStorage.removeItem("stoat-voice-rejoin-nav"));
        quiet(() => {
          if (globals.__stoatSwitching || globals.__stoatPageLeaving) return;
          if (globals.__stoatShareResumeClear) {
            globals.__stoatShareResumeClear();
          } else {
            localStorage.removeItem("stoat-screen-resume");
          }
        });
        quiet(() => {
          globals.__stoatConnectRetry = (globals.__stoatConnectRetry ?? 0) + 1;
          globals.__stoatRejoinPillHide?.();
        });
      }
    } catch {
      /* a broken marker store is not worth the leave */
    }
    this.device.releaseWakeLock();
    clearTimeout(this.#pushToTalkTimer);
    this.#setPushToTalkActive(false);
    this.#setPushToMuteActive(false);
    try {
      const room = this.room();
      if (!room) return;

      room.removeAllListeners();
      room.disconnect();

      batch(() => {
        this.#setState("READY");
        this.#setRoom();
        this.#setChannel();
        this.#setLayout();
        this.vidTracks = () => [];
      });

      this.screenShareTracks = new Set();

      // a channel switch calls disconnect() from connect(): the leave sound
      // would play under the new channel's join sound and get chopped by the
      // mic opening
      if (!globals.__stoatSwitching) this.sound.playSound("userLeaveVoice");
    } catch (e) {
      this.onErr(e);
    }
  }

  async toggleDeafen(fromMute?: boolean) {
    const globals = stoatVoiceAdminGlobals();
    if (!this.room()) return this.onErr("invalid state");

    this.#settings.deafen = !this.#settings.deafen;
    if (fromMute) this.#settings.micOn = true;
    globals.__stoatMicBusy?.();
    globals.__stoatTrace?.("toggle:deafen", {
      deafen: this.#settings.deafen,
      micOn: this.#settings.micOn,
    });
    setTimeout(() => globals.__stoatTraceUpload?.("toggle"), 600);
    setTimeout(() => globals.__stoatReportDeafen?.(3), 50);
    // bound before the wait, so a second flip inside the wait window does not
    // rewrite what the queued blip plays
    const label = this.#settings.deafen ? "deafen" : "undeafen";
    if (globals.__stoatSound) {
      globals.__stoatSound(() => {
        try {
          this.sound.playSound(label);
        } catch {
          /* the soundboard threw */
        }
      });
    } else {
      this.sound.playSound(label);
    }
    await this.syncMicrophone();
  }

  async toggleMute() {
    const globals = stoatVoiceAdminGlobals();
    if (this.#settings.deafen) {
      return this.toggleDeafen(true);
    }
    if (!this.room()) return this.onErr("invalid state");

    // flip the saved state and let the mic queue catch up, so a toggle right
    // after letting go of a key can't read a mic that's still changing
    this.#settings.micOn = !this.#settings.micOn;
    globals.__stoatMicBusy?.();
    globals.__stoatTrace?.("toggle:mute", { micOn: this.#settings.micOn });
    setTimeout(() => globals.__stoatTraceUpload?.("toggle"), 600);
    setTimeout(() => globals.__stoatReportDeafen?.(3), 50);
    // bound before the wait, so a second flip inside the wait window does not
    // rewrite what the queued blip plays
    const label = this.#settings.micOn ? "unmute" : "mute";
    if (globals.__stoatSound) {
      globals.__stoatSound(() => {
        try {
          this.sound.playSound(label);
        } catch {
          /* the soundboard threw */
        }
      });
    } else {
      this.sound.playSound(label);
    }
    await this.syncMicrophone();
  }

  /**
   * Whether push to talk is the input mode
   */
  pushToTalk() {
    return this.#settings.inputMode === "push_to_talk";
  }

  /**
   * Whether the held keys currently allow sending audio
   */
  private keysAllowMic() {
    return this.pushToTalk()
      ? this.pushToTalkActive()
      : !this.pushToMuteActive();
  }

  /**
   * Whether we're actually sending mic audio right now
   */
  transmitting() {
    return this.microphone() && this.keysAllowMic();
  }

  /**
   * Push to talk key went down or up. Doesn't care where the key came from,
   * so a desktop global shortcut can call this the same way.
   * @param held Whether it's held
   */
  setPushToTalk(held: boolean) {
    const globals = stoatVoiceAdminGlobals();
    clearTimeout(this.#pushToTalkTimer);

    // report after the flip, so is_publishing follows the held key
    if (held) {
      if (!this.pushToTalk()) return;
      this.#setPushToTalkActive(true);
      setTimeout(() => globals.__stoatReportDeafen?.(3), 50);
      this.syncMicrophone();
    } else if (this.pushToTalkActive()) {
      // short delay so the end of what you said doesn't get cut off
      this.#pushToTalkTimer = setTimeout(() => {
        this.#setPushToTalkActive(false);
        setTimeout(() => globals.__stoatReportDeafen?.(3), 50);
        this.syncMicrophone();
      }, this.#settings.pushToTalkReleaseDelay ?? 200);
    }
  }

  /**
   * Push to mute key went down or up, only does anything in voice activity
   * @param held Whether it's held
   */
  setPushToMute(held: boolean) {
    const globals = stoatVoiceAdminGlobals();
    if (held && this.pushToTalk()) return;
    if (this.pushToMuteActive() === held) return;

    this.#setPushToMuteActive(held);
    setTimeout(() => globals.__stoatReportDeafen?.(3), 50);
    this.syncMicrophone();
  }

  /**
   * Turn the mic on or off to match mute, deafen and the held keys,
   * without touching the saved mic state
   */
  private syncMicrophone() {
    const globals = stoatVoiceAdminGlobals();
    return (this.#micSync = this.#micSync
      .then(async () => {
        const room = this.room();
        if (!room || this.state() !== "CONNECTED" || !this.speakingPermission)
          return;

        // a publish-denied channel (AFK) still forces the mic target off
        const canPublish = globals.__stoatCanPublish;
        const enabled =
          canPublish && !canPublish()
            ? false
            : this.#settings.micOn &&
              !this.#settings.deafen &&
              this.keysAllowMic();

        if (room.localParticipant.isMicrophoneEnabled !== enabled) {
          try {
            globals.__stoatMicBusy?.();
            await room.localParticipant.setMicrophoneEnabled(
              globals.__stoatMicMark
                ? globals.__stoatMicMark(enabled)
                : enabled,
            );
            globals.__stoatMicBusy?.();
          } catch (e) {
            // re-stamp it on the way out, so a rejected publish still lets the
            // blip through, and show it muted so the next click tries again
            globals.__stoatMicBusy?.();
            if (enabled) this.#settings.micOn = false;
            throw e;
          }
        }
      })
      .catch((e) => this.onErr(e)));
  }

  async toggleCamera() {
    try {
      const room = this.room();
      if (!room) throw "invalid state";
      await room.localParticipant.setCameraEnabled(
        !room.localParticipant.isCameraEnabled,
      );

      this.#setVideo(room.localParticipant.isCameraEnabled);
    } catch (e) {
      this.onErr(e);
    }
  }

  /**
   * Get the enabled screen share qualities. "low" will always be enabled.
   * Each screen share quality is checked against the limit if the limit is available on the client.
   *
   * TODO: Translate the fullNames here, I can't figure out how to do it.
   *
   * @param name The name of the screen share quality to get
   * @returns A partial record of ScreenShareQualityName to ScreenShareQuality. Will always contain "low" quality.
   */
  getEnabledScreenShareQualities(): Partial<
    Record<ScreenShareQualityName, ScreenShareQuality>
  > {
    return screenShareQualities(this.limits().video_resolution);
  }

  async toggleScreenshare() {
    const room = this.room();
    if (!room) throw "invalid state";

    if (this.screenshare()) {
      await room.localParticipant.setScreenShareEnabled(false);

      this.#setScreenshare(room.localParticipant.isScreenShareEnabled);

      this.sound.playSound("streamEnd");
    } else {
      // Exit fullscreen before starting a screen share (screen picker cannot show in fullscreen)
      if (document.fullscreenElement) document.exitFullscreen();
      const qualities = this.getEnabledScreenShareQualities();
      let screenPickerQualityName: ScreenShareQualityName | undefined;
      let screenPickerAudio: boolean | undefined;

      // A picker result the native bridge stashed before this start: consume
      // it here so a resumed share skips the picker modal entirely
      const resume = window.__stoatShareResume;
      window.__stoatShareResume = null;
      if (resume) {
        if (qualities[resume.quality]) screenPickerQualityName = resume.quality;
        screenPickerAudio = !!resume.audio;
      }

      // Register the modal on screen picker handler if it exists
      if (window.native && window.native.onceScreenPicker) {
        window.native.onceScreenPicker((sources) => {
          this.openModal({
            type: "screen_share_picker",
            onCancel: () => {
              // record the cancel for the capture guard before the bridge
              // callback, which the guard reads to tell it apart
              window.__stoatPickerCancelledAt = Date.now();
              window.native.screenPickerCallback(-1, false);
            },
            callback: (
              idx: number,
              qualityName: ScreenShareQualityName,
              audio: boolean,
            ) => {
              window.native.screenPickerCallback(idx, audio);
              screenPickerQualityName = qualityName;
              screenPickerAudio = audio;
            },
            sources: sources,
            qualities: Object.keys(qualities).map((k) => {
              const v = qualities[k as ScreenShareQualityName]!;
              return { name: k, fullName: v.fullName };
            }),
          });
        });
      }

      try {
        const chosenQuality =
          this.getEnabledScreenShareQualities()[
            this.#settings.screenShareQuality || "low"
          ];
        const localTrack = await room.localParticipant.setScreenShareEnabled(
          true,
          {
            resolution: chosenQuality?.resolution,
            contentHint: chosenQuality?.contentHint,
            audio: {
              autoGainControl: false,
              echoCancellation: false,
              noiseSuppression: false,
              voiceIsolation: false,
              restrictOwnAudio: true,
            },
          },
          {
            screenShareEncoding: chosenQuality?.encoding,
            degradationPreference: "balanced",
          },
        );

        const screenAudioTrack = room.localParticipant.getTrackPublication(
          Track.Source.ScreenShareAudio,
        );

        this.#setScreenshare(room.localParticipant.isScreenShareEnabled);

        if (localTrack) {
          // This event is only fired if the screen share is ended by closing the window being streamed.
          // This catches the ending and disables screen sharing on our side. If this weren't here,
          // livekit would still share stream audio after closing the window being streamed.
          localTrack.on("ended", () => {
            this.toggleScreenshare();
            const oldAudioTrack = room.localParticipant.getTrackPublication(
              Track.Source.ScreenShareAudio,
            );
            if (oldAudioTrack && oldAudioTrack.track) {
              room.localParticipant.unpublishTrack(oldAudioTrack.track);
            }
          });

          const callback = async (
            qualityName: ScreenShareQualityName,
            audio: boolean,
          ) => {
            const quality = qualities[qualityName] || qualities.low!;

            if (localTrack.videoTrack) {
              await localTrack.videoTrack.applyScreenShareConstraints(
                {
                  resolution: {
                    frameRate: quality.resolution.frameRate,
                    width: quality.resolution.width,
                    height: quality.resolution.height,
                  },
                  contentHint: quality.contentHint,
                },
                quality.encoding,
              );
              if (!audio && screenAudioTrack?.track) {
                room.localParticipant.unpublishTrack(screenAudioTrack.track);
              }
              this.sound.playSound("streamStart");
            }
          };

          if (screenPickerQualityName) {
            callback(
              screenPickerQualityName || "low",
              screenPickerAudio || false,
            );
          } else if (this.#settings.screenShareQualityAsk) {
            if (Object.keys(qualities).length > 1) {
              localTrack.pauseUpstream();
              screenAudioTrack?.pauseUpstream();
              this.openModal({
                onCancel: async () => {
                  await room.localParticipant.setScreenShareEnabled(false);
                  this.#setScreenshare(
                    room.localParticipant.isScreenShareEnabled,
                  );
                },
                type: "screen_share_settings",
                trackReference: {
                  participant: room.localParticipant,
                  publication: localTrack,
                  source: Track.Source.ScreenShare,
                },
                qualities: Object.keys(qualities).map((k) => {
                  const v = qualities[k as ScreenShareQualityName]!;
                  return { name: k, fullName: v.fullName };
                }),
                audio: !!screenAudioTrack,
                callback: async (qualityName, audio) => {
                  callback(qualityName, audio);
                  localTrack.resumeUpstream();
                  if (audio) {
                    screenAudioTrack?.resumeUpstream();
                  }
                },
              });
            } else {
              callback(
                this.#settings.screenShareQuality || "low",
                this.#settings.screenShareAudio,
              );
            }
          }
        }
      } catch (e) {
        this.onErr(e);
      }
    }
  }

  resetLayout() {
    this.#setLayout();
  }

  toggleLayout(type: VoiceLayout) {
    this.#setLayout((l) => (l === type ? undefined : type));
  }

  trackId(t: TrackReferenceOrPlaceholder) {
    return `${t.source}_${t.participant.sid}`;
  }

  toggleFocus(t?: TrackReferenceOrPlaceholder) {
    const id = t ? this.trackId(t) : undefined;
    this.#setFocus(
      this.focusId() === id || this.vidTracks().length < 2 ? undefined : id,
    );
  }

  isFocus(t: TrackReferenceOrPlaceholder) {
    return this.trackId(t) === this.focusId();
  }

  focusTrack() {
    const id = this.focusId();
    return id
      ? this.vidTracks().find((t) => this.trackId(t) === id)
      : undefined;
  }

  toggleShowBar() {
    this.#setShowBar((s) => !s);
  }

  getConnectedUser(userId: string) {
    return this.room()?.getParticipantByIdentity(userId);
  }

  showCard(channel: Channel) {
    return (
      channel.isVoice &&
      (this.channel()?.id === channel.id ||
        channel.type === "TextChannel" ||
        !!channel.voiceParticipants.size)
    );
  }

  getMicrophoneTrack(): LocalTrackPublication | undefined {
    const track = this.room()?.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    );
    return track;
  }

  get listenPermission() {
    return !!this.channel()?.havePermission("Listen");
  }

  get speakingPermission() {
    return !!this.channel()?.havePermission("Speak");
  }

  private onErr(e: unknown) {
    if ((e as Error).name !== "NotAllowedError")
      this.openModal({ type: "error2", error: e });
  }
}

const voiceContext = createContext<Voice>(null as unknown as Voice);

/**
 * Mount global voice context and room audio manager
 */
export function VoiceContext(props: { children: JSX.Element }) {
  const state = useState();
  const modals = useModals();
  const sound = useSound();
  const device = useDevice();
  const voice = new Voice(state.voice, modals, sound, device);

  return (
    <voiceContext.Provider value={voice}>
      <RoomContext.Provider value={voice.room}>
        <VoiceCallCardContext>{props.children}</VoiceCallCardContext>
        <InRoom>
          <RoomAudioManager />
          <VoiceKeybinds />
        </InRoom>
      </RoomContext.Provider>
    </voiceContext.Provider>
  );
}

export const useVoice = () => useContext(voiceContext);
