/**
 * @vitest-environment jsdom
 *
 * Unit tests for the UI sound controller and the assets backing each sound event.
 *
 * The upstream placeholders were one 3.7 KB Ogg of digital silence reused for every
 * event, so the port imports one MP3 per event from `public/assets/sounds` and maps
 * each `TypeSounds` key onto its own asset in `scripts/assets_fallback/sounds`.
 * These tests pin every event's asset by basename (the import resolves to a URL,
 * so the filename is the stable part) and
 * drive the controller against a stubbed global `Audio` to prove the play path —
 * `canPlay` gate, `force` bypass, `lastPlayedSound`, playback — goes through that
 * mapping rather than through some other constant.
 */
import type { Sounds, TypeSounds } from "@revolt/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SOUND_ASSETS, SoundController } from "./Sounds";

/**
 * The controller only ever touches the store through `enabled`; `useState` is reached
 * by `SoundContext` at render time. The real barrel drags the whole UI module graph in
 * (lingui macros and friends), so the mock keeps the suite off it.
 */
vi.mock("@revolt/state", () => ({
  useState: () => ({ sounds: {} }),
}));

/**
 * The event → asset mapping the port must reproduce, one row per `TypeSounds` key:
 * the file each event plays, matched by basename.
 */
const MAPPING: ReadonlyArray<readonly [keyof TypeSounds, string]> = [
  ["deafen", "deafen.mp3"],
  ["message", "message1.mp3"],
  ["mute", "mute.mp3"],
  ["ringtoneIncoming", "call_ringing.mp3"],
  ["ringtoneOutgoing", "call_calling.mp3"],
  ["streamEnd", "stream_ended.mp3"],
  ["streamStart", "stream_started.mp3"],
  ["streamViewerJoin", "stream_user_joined.mp3"],
  ["streamViewerLeave", "stream_user_left.mp3"],
  ["undeafen", "undeafen.mp3"],
  ["unmute", "unmute.mp3"],
  ["userJoinVoice", "user_join.mp3"],
  ["userLeaveVoice", "user_leave.mp3"],
  ["userMoved", "user_moved.mp3"],
];

/**
 * Every element constructed by the controller during a test: the stub records the src
 * it was built with and counts `play` calls.
 */
const audioInstances: MockAudio[] = [];

/** Stand-in for the `Audio` element: records its src and counts plays. */
class MockAudio {
  readonly src: string;
  paused = false;
  plays = 0;

  constructor(src: string) {
    this.src = src;
    audioInstances.push(this);
  }

  play() {
    this.plays += 1;
  }
}

/** Per-event sound settings the fake store reports; unset means enabled. */
const disabled = new Set<keyof TypeSounds>();

const sounds = {
  enabled: (sound: keyof TypeSounds) => !disabled.has(sound),
} as Sounds;

beforeEach(() => {
  audioInstances.length = 0;
  disabled.clear();
  vi.stubGlobal("Audio", MockAudio);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SOUND_ASSETS", () => {
  test("has one entry per sound event", () => {
    expect(Object.keys(SOUND_ASSETS).sort()).toEqual(
      MAPPING.map(([event]) => event).sort(),
    );
  });

  for (const [event, file] of MAPPING) {
    test(`${event} maps to ${file}`, () => {
      const asset = SOUND_ASSETS[event];
      expect(asset).toBeTruthy();
      expect(asset!.split("/").pop()).toBe(file);
    });
  }
});

describe("SoundController", () => {
  test("playSound loads the mapped asset and plays it", () => {
    const sound = new SoundController(sounds);

    expect(sound.playSound("userJoinVoice")).toBe(true);
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0]!.src).toBe(SOUND_ASSETS.userJoinVoice);
    expect(audioInstances[0]!.plays).toBe(1);
    expect(sound.lastPlayedSound).toBe("userJoinVoice");
  });

  test("playSound plays every event from its own asset", () => {
    const sound = new SoundController(sounds);

    for (const [event, file] of MAPPING) {
      expect(sound.playSound(event)).toBe(true);
      const last = audioInstances[audioInstances.length - 1]!;
      expect(last.src.split("/").pop()).toBe(file);
      expect(last.plays).toBe(1);
      expect(sound.lastPlayedSound).toBe(event);
    }
  });

  test("a disabled sound is skipped without touching Audio", () => {
    disabled.add("userJoinVoice");
    const sound = new SoundController(sounds);

    expect(sound.playSound("userJoinVoice")).toBe(false);
    expect(audioInstances).toHaveLength(0);
    expect(sound.lastPlayedSound).toBeUndefined();
  });

  test("force bypasses the disabled check", () => {
    disabled.add("ringtoneIncoming");
    const sound = new SoundController(sounds);

    expect(sound.playSound("ringtoneIncoming", true)).toBe(true);
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0]!.src).toBe(SOUND_ASSETS.ringtoneIncoming);
    expect(sound.lastPlayedSound).toBe("ringtoneIncoming");
  });

  test("canPlay reports the per-event setting", () => {
    const sound = new SoundController(sounds);

    expect(sound.canPlay("userMoved")).toBe(true);
    disabled.add("userMoved");
    expect(sound.canPlay("userMoved")).toBe(false);
  });

  test("lastPlayedSound tracks the last event actually played", () => {
    const sound = new SoundController(sounds);

    sound.playSound("mute");
    expect(sound.lastPlayedSound).toBe("mute");

    sound.playSound("unmute");
    expect(sound.lastPlayedSound).toBe("unmute");

    // Blocked by the setting: the recorded event must stay the one that played.
    disabled.add("mute");
    sound.playSound("mute");
    expect(sound.lastPlayedSound).toBe("unmute");
    expect(audioInstances).toHaveLength(2);
  });

  test("isPlaying reports the node's paused flag as-is", () => {
    const sound = new SoundController(sounds);

    expect(sound.isPlaying()).toBe(false);
    sound.playSound("message");

    // The upstream quirk, preserved: the controller returns `node?.paused ?? false`,
    // so a playing node (paused=false) reads as false and a paused node reads true.
    expect(audioInstances[0]!.paused).toBe(false);
    expect(sound.isPlaying()).toBe(false);

    audioInstances[0]!.paused = true;
    expect(sound.isPlaying()).toBe(true);
  });
});
