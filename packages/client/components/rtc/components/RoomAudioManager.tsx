import { createEffect, createMemo } from "solid-js";
import { useTracks } from "solid-livekit-components";

import { getTrackReferenceId, isLocal } from "@livekit/components-core";
import { Key } from "@solid-primitives/keyed";
import { Track } from "livekit-client";

import { useState } from "@revolt/state";

import {
  applyTrackSubscription,
  soundboardMutedFor,
  soundboardVolumeFor,
} from "../soundboardSink";
import { useVoice } from "../state";
import { RoomAudioTrack } from "./RoomAudioTrack";

export function RoomAudioManager() {
  const voice = useVoice();
  const state = useState();

  const tracks = useTracks(
    [
      Track.Source.Microphone,
      Track.Source.ScreenShareAudio,
      Track.Source.Unknown,
    ],
    {
      updateOnlyOn: [],
      onlySubscribed: false,
    },
  );

  const filteredTracks = createMemo(() =>
    tracks().filter(
      (track) =>
        !isLocal(track.participant) &&
        track.publication.kind === Track.Kind.Audio,
    ),
  );

  createEffect(() => {
    const tracks = filteredTracks();
    console.info("[rtc] filtered tracks", filteredTracks());
    for (const track of tracks) {
      applyTrackSubscription(track);
      console.info(track.publication);
    }
  });

  return (
    <div style={{ display: "none" }}>
      <Key each={filteredTracks()} by={(item) => getTrackReferenceId(item)}>
        {(track) => (
          <RoomAudioTrack
            trackRef={track()}
            volume={soundboardVolumeFor(track(), state.voice)}
            muted={soundboardMutedFor(track(), state.voice, voice.deafen())}
            enableBoosting
          />
        )}
      </Key>
    </div>
  );
}
