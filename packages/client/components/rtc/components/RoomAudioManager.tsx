import { createEffect, createMemo } from "solid-js";
import { AudioTrack, useTracks } from "solid-livekit-components";

import { getTrackReferenceId, isLocal } from "@livekit/components-core";
import { Key } from "@solid-primitives/keyed";
import { RemoteTrackPublication, Track } from "livekit-client";

import { useState } from "@revolt/state";

import type { SinkTrack, WatchGate } from "../soundboardSink";
import {
  applySinkSubscription,
  sinkMuted,
  sinkVolume,
} from "../soundboardSink";
import { useVoice } from "../state";

const watchGate = (): WatchGate | undefined =>
  (
    window as unknown as {
      __stoatWatch?: WatchGate;
    }
  ).__stoatWatch;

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
      applySinkSubscription(track as unknown as SinkTrack, watchGate());
      console.info(track.publication as RemoteTrackPublication);
    }
  });

  return (
    <div style={{ display: "none" }}>
      <Key each={filteredTracks()} by={(item) => getTrackReferenceId(item)}>
        {(track) => (
          <AudioTrack
            trackRef={track()}
            volume={sinkVolume(state.voice, track() as unknown as SinkTrack)}
            muted={sinkMuted(
              state.voice,
              track() as unknown as SinkTrack,
              watchGate(),
              voice.deafen(),
            )}
            enableBoosting
          />
        )}
      </Key>
    </div>
  );
}
