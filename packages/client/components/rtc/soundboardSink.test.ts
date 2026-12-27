import { describe, expect, test } from "vitest";

import {
  type SinkTrack,
  type WatchGate,
  applySinkSubscription,
  isSoundboardTrack,
  sinkMuted,
  sinkVolume,
  skipsUnwatchedShare,
} from "./soundboardSink";

const track = (over: Partial<SinkTrack> = {}): SinkTrack => ({
  source: "screen_share_audio",
  publication: { trackName: "stoat-soundboard", source: "screen_share_audio" },
  participant: { identity: "member-1" },
  ...over,
});

const volumeState = {
  outputVolume: 0.8,
  soundboardVolume: 0.5,
  getScreenShareVolume: () => 0.25,
  getUserVolume: () => 0.75,
};

const muteState = {
  soundboardMuted: false,
  getScreenShareMuted: () => false,
  getUserMuted: () => false,
};

const watch = (wanted: boolean): WatchGate => ({
  audioWanted: () => wanted,
});

describe("isSoundboardTrack", () => {
  test("needs both the name and the screen_share_audio source", () => {
    expect(isSoundboardTrack(track())).toBe(true);
    expect(
      isSoundboardTrack(
        track({
          source: "microphone",
          publication: { trackName: "stoat-soundboard", source: "microphone" },
        }),
      ),
    ).toBe(false);
    expect(
      isSoundboardTrack(
        track({
          publication: {
            trackName: "not-soundboard",
            source: "screen_share_audio",
          },
        }),
      ),
    ).toBe(false);
    expect(isSoundboardTrack(undefined)).toBe(false);
  });
});

describe("sinkVolume", () => {
  test("stacks output × soundboard × per-member volume", () => {
    expect(sinkVolume(volumeState, track())).toBeCloseTo(0.8 * 0.5 * 0.75);
  });

  test("keeps screen-share audio and normal audio on their own branches", () => {
    expect(
      sinkVolume(
        volumeState,
        track({
          publication: { trackName: "share", source: "screen_share_audio" },
        }),
      ),
    ).toBeCloseTo(0.8 * 0.25);
    expect(
      sinkVolume(
        volumeState,
        track({
          source: "microphone",
          publication: { trackName: "mic", source: "microphone" },
        }),
      ),
    ).toBeCloseTo(0.8 * 0.75);
  });
});

describe("sinkMuted", () => {
  test("soundboard mute, member mute and deafen all silence it", () => {
    expect(sinkMuted(muteState, track(), watch(true), false)).toBe(false);
    expect(
      sinkMuted(
        { ...muteState, soundboardMuted: true },
        track(),
        watch(true),
        false,
      ),
    ).toBe(true);
    expect(
      sinkMuted(
        { ...muteState, getUserMuted: () => true },
        track(),
        watch(true),
        false,
      ),
    ).toBe(true);
    expect(sinkMuted(muteState, track(), watch(true), true)).toBe(true);
  });

  test("an unwatched screen-share track is silent; a soundboard track is exempt", () => {
    const share = track({
      publication: { trackName: "share", source: "screen_share_audio" },
    });
    expect(sinkMuted(muteState, share, watch(false), false)).toBe(true);
    expect(sinkMuted(muteState, share, watch(true), false)).toBe(false);
    expect(sinkMuted(muteState, track(), watch(false), false)).toBe(false);
  });
});

describe("watched-share subscription", () => {
  test("skips only unwatched screen-share audio", () => {
    const share = track({
      publication: { trackName: "share", source: "screen_share_audio" },
    });
    expect(skipsUnwatchedShare(share, watch(false))).toBe(true);
    expect(skipsUnwatchedShare(share, watch(true))).toBe(false);
    expect(skipsUnwatchedShare(track(), watch(false))).toBe(false);
    expect(skipsUnwatchedShare(share, undefined)).toBe(false);
  });

  test("forgets the disabled flag and unsubscribes a skipped publication", () => {
    const calls: string[] = [];
    const publication = {
      trackName: "share",
      source: "screen_share_audio",
      isSubscribed: true,
      isDesired: true,
      setSubscribed: (v: boolean) => calls.push(`sub:${v}`),
    };
    const gate: WatchGate = {
      audioWanted: () => false,
      forgetDisabled: () => calls.push("forget"),
    };
    const ref: SinkTrack = {
      source: "screen_share_audio",
      publication,
      participant: { identity: "member-1" },
    };
    expect(applySinkSubscription(ref, gate)).toBe("skip");
    expect(calls).toStrictEqual(["forget", "sub:false"]);
  });

  test("subscribes a wanted publication once and keeps it after", () => {
    const calls: string[] = [];
    const publication = {
      trackName: "stoat-soundboard",
      source: "screen_share_audio",
      isSubscribed: false,
      setSubscribed: (v: boolean) => {
        calls.push(`sub:${v}`);
        publication.isSubscribed = v;
      },
    };
    const ref = track({ publication });
    expect(applySinkSubscription(ref, watch(false))).toBe("subscribe");
    expect(applySinkSubscription(ref, watch(false))).toBe("keep");
    expect(calls).toStrictEqual(["sub:true"]);
  });
});
