import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type {
  SoundboardTrackPublication,
  SoundboardTrackReference,
  SoundboardVoice,
  WatchGate,
} from "./soundboardSink";

import {
  applyTrackSubscription,
  isSoundboardTrack,
  soundboardMutedFor,
  soundboardVolumeFor,
} from "./soundboardSink";

const trackRef = (
  overrides: Partial<SoundboardTrackReference> = {},
): SoundboardTrackReference => ({
  participant: { identity: "alice" },
  publication: { trackName: "some-track" },
  ...overrides,
});

const soundboardPublication = (
  overrides: Partial<SoundboardTrackPublication> = {},
): SoundboardTrackPublication => ({
  trackName: "stoat-soundboard",
  source: "screen_share_audio",
  setSubscribed: vi.fn(),
  ...overrides,
});

const sharePublication = (
  overrides: Partial<SoundboardTrackPublication> = {},
): SoundboardTrackPublication => ({
  trackName: "some-track",
  source: "screen_share_audio",
  setSubscribed: vi.fn(),
  ...overrides,
});

const voice = (overrides: Partial<SoundboardVoice> = {}): SoundboardVoice => ({
  outputVolume: 1,
  soundboardVolume: 1,
  soundboardMuted: false,
  getUserVolume: vi.fn(() => 1),
  getScreenShareVolume: vi.fn(() => 1),
  getUserMuted: vi.fn(() => false),
  getScreenShareMuted: vi.fn(() => false),
  ...overrides,
});

const watchGate = (overrides: Partial<WatchGate> = {}): WatchGate => ({
  audioWanted: vi.fn(() => true),
  ...overrides,
});

const setGate = (gate: WatchGate | undefined): void => {
  (window as unknown as { __stoatWatch?: WatchGate }).__stoatWatch = gate;
};

beforeEach(() => {
  vi.stubGlobal("window", {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isSoundboardTrack", () => {
  test("is true for a screen share audio track named stoat-soundboard", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          source: "screen_share_audio",
          publication: { trackName: "stoat-soundboard" },
        }),
      ),
    ).toBe(true);
  });

  test("falls back to the publication source when the track has none", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          publication: {
            trackName: "stoat-soundboard",
            source: "screen_share_audio",
          },
        }),
      ),
    ).toBe(true);
  });

  test("accepts a track whose source matches the publication", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          source: "screen_share_audio",
          publication: {
            trackName: "stoat-soundboard",
            source: "screen_share_audio",
          },
        }),
      ),
    ).toBe(true);
  });

  test("is false for a microphone track named stoat-soundboard", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          source: "screen_share_audio",
          publication: {
            trackName: "stoat-soundboard",
            source: "microphone",
          },
        }),
      ),
    ).toBe(false);
  });

  test("is false for a differently named track", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          source: "screen_share_audio",
          publication: {
            trackName: "some-track",
            source: "screen_share_audio",
          },
        }),
      ),
    ).toBe(false);
  });

  test("is false without a publication", () => {
    expect(
      isSoundboardTrack(
        trackRef({
          source: "screen_share_audio",
          publication: undefined,
        }),
      ),
    ).toBe(false);
  });

  test("is false when neither the track nor the publication has a source", () => {
    expect(
      isSoundboardTrack(
        trackRef({ publication: { trackName: "stoat-soundboard" } }),
      ),
    ).toBe(false);
  });
});

describe("soundboardVolumeFor", () => {
  test("stacks the soundboard volume onto the per-user volume", () => {
    expect(
      soundboardVolumeFor(
        trackRef({
          source: "screen_share_audio",
          publication: soundboardPublication(),
        }),
        voice({
          outputVolume: 2,
          soundboardVolume: 0.5,
          getUserVolume: vi.fn(() => 3),
        }),
      ),
    ).toBe(3);
  });

  test("uses the share volume for screen share audio tracks", () => {
    expect(
      soundboardVolumeFor(
        trackRef({ source: "screen_share_audio" }),
        voice({
          outputVolume: 2,
          soundboardVolume: 0.5,
          getScreenShareVolume: vi.fn(() => 0.25),
        }),
      ),
    ).toBe(0.5);
  });

  test("uses the per-user volume for microphone tracks", () => {
    expect(
      soundboardVolumeFor(
        trackRef(),
        voice({
          outputVolume: 2,
          getUserVolume: vi.fn(() => 0.25),
        }),
      ),
    ).toBe(0.5);
  });

  test("is 1 with default volumes", () => {
    expect(soundboardVolumeFor(trackRef(), voice())).toBe(1);
  });
});

describe("soundboardMutedFor", () => {
  test("stacks the soundboard mute onto the per-user mute", () => {
    const track = trackRef({
      source: "screen_share_audio",
      publication: soundboardPublication(),
    });

    expect(
      soundboardMutedFor(track, voice({ soundboardMuted: true }), false),
    ).toBe(true);
    expect(
      soundboardMutedFor(
        track,
        voice({ getUserMuted: vi.fn(() => true) }),
        false,
      ),
    ).toBe(true);
    expect(soundboardMutedFor(track, voice(), true)).toBe(true);
    expect(soundboardMutedFor(track, voice(), false)).toBe(false);
  });

  test("follows the share mute and the watch gate for shares", () => {
    const track = trackRef({ source: "screen_share_audio" });

    expect(
      soundboardMutedFor(
        track,
        voice({ getScreenShareMuted: vi.fn(() => true) }),
        false,
      ),
    ).toBe(true);
  });

  test("mutes an unwatched share", () => {
    setGate(watchGate({ audioWanted: vi.fn(() => false) }));

    expect(
      soundboardMutedFor(
        trackRef({ source: "screen_share_audio" }),
        voice(),
        false,
      ),
    ).toBe(true);
  });

  test("keeps a watched share unmuted", () => {
    setGate(watchGate());

    expect(
      soundboardMutedFor(
        trackRef({ source: "screen_share_audio" }),
        voice(),
        false,
      ),
    ).toBe(false);
  });

  test("does not consult the watch gate when none is installed", () => {
    expect(
      soundboardMutedFor(
        trackRef({ source: "screen_share_audio" }),
        voice(),
        false,
      ),
    ).toBe(false);
  });

  test("follows the per-user mute for microphone tracks", () => {
    expect(
      soundboardMutedFor(
        trackRef(),
        voice({ getUserMuted: vi.fn(() => true) }),
        false,
      ),
    ).toBe(true);
    expect(soundboardMutedFor(trackRef(), voice(), true)).toBe(true);
  });
});

describe("applyTrackSubscription", () => {
  test("unsubscribes an unwatched share", () => {
    const publication = sharePublication();
    setGate(watchGate({ audioWanted: vi.fn(() => false) }));

    applyTrackSubscription(
      trackRef({ source: "screen_share_audio", publication }),
    );

    expect(publication.setSubscribed).toHaveBeenCalledWith(false);
    expect(publication.setSubscribed).toHaveBeenCalledTimes(1);
  });

  test("forgets the disabled state before unsubscribing", () => {
    const forgetDisabled = vi.fn();
    setGate(
      watchGate({
        audioWanted: vi.fn(() => false),
        forgetDisabled,
      }),
    );

    const publication = sharePublication();

    applyTrackSubscription(
      trackRef({
        source: "screen_share_audio",
        publication,
      }),
    );

    expect(forgetDisabled).toHaveBeenCalledWith(publication);
    expect(publication.setSubscribed).toHaveBeenCalledWith(false);
  });

  test("keeps the server's desired state", () => {
    const forgetDisabled = vi.fn();
    setGate(
      watchGate({
        audioWanted: vi.fn(() => false),
        forgetDisabled,
      }),
    );

    const publication: SoundboardTrackPublication = {
      ...sharePublication(),
      isDesired: false,
    };

    applyTrackSubscription(
      trackRef({
        source: "screen_share_audio",
        publication,
      }),
    );

    expect(forgetDisabled).toHaveBeenCalledWith(publication);
    expect(publication.setSubscribed).not.toHaveBeenCalled();
  });

  test("subscribes a watched share", () => {
    setGate(watchGate());

    const publication = sharePublication();

    applyTrackSubscription(
      trackRef({ source: "screen_share_audio", publication }),
    );

    expect(publication.setSubscribed).toHaveBeenCalledWith(true);
  });

  test("keeps an already subscribed track", () => {
    const publication = sharePublication();

    applyTrackSubscription(
      trackRef({
        source: "screen_share_audio",
        publication: { ...publication, isSubscribed: true },
      }),
    );

    expect(publication.setSubscribed).not.toHaveBeenCalled();
  });

  test("exempts soundboard tracks from the skip", () => {
    const forgetDisabled = vi.fn();
    setGate(
      watchGate({
        audioWanted: vi.fn(() => false),
        forgetDisabled,
      }),
    );

    const publication = soundboardPublication();

    applyTrackSubscription(
      trackRef({ source: "screen_share_audio", publication }),
    );

    expect(forgetDisabled).not.toHaveBeenCalled();
    expect(publication.setSubscribed).toHaveBeenCalledWith(true);
  });

  test("subscribes tracks when no watch gate is installed", () => {
    const publication = sharePublication();

    applyTrackSubscription(trackRef({ publication }));

    expect(publication.setSubscribed).toHaveBeenCalledWith(true);
  });

  test("does not throw when the gate has no forgetDisabled", () => {
    setGate(watchGate({ audioWanted: vi.fn(() => false) }));

    const publication = sharePublication();

    applyTrackSubscription(
      trackRef({ source: "screen_share_audio", publication }),
    );

    expect(publication.setSubscribed).toHaveBeenCalledWith(false);
  });

  test("does nothing without a publication", () => {
    setGate(watchGate({ audioWanted: vi.fn(() => false) }));

    expect(() =>
      applyTrackSubscription(
        trackRef({ source: "screen_share_audio", publication: undefined }),
      ),
    ).not.toThrow();
  });
});
