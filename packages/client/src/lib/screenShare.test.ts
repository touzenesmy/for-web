/**
 * Unit tests for the screen share tuning module: the source-audio rule the
 * picker submits with, and the quality ladder the voice store offers.
 *
 * The audio cases mirror the nine-source matrix the native patch was tested
 * with: a display, an application window, a window that reports no system
 * audio, and two pre-kind sources (a display and a window) that fall back to
 * the display/window distinction.
 *
 * The ladder cases pin the labels, bitrates and frame rates the patch tuned,
 * the resolution gate on the reported display limits, and the Source rung's
 * cap: 1920x1080 at 60fps, never upscaling. Node has no `screen`, so the cap
 * stands in for the native resolution.
 */
import { describe, expect, test } from "vitest";

import {
  type ScreenShareSource,
  SCREEN_SHARE_LOW,
  screenShareQualities,
  screenShareSourceAudio,
} from "./screenShare";

const screenSource: ScreenShareSource = {
  idx: 0,
  name: "Screen 1",
  isFullScreen: true,
  audio: "system",
};
const windowAppSource: ScreenShareSource = {
  idx: 1,
  name: "Game",
  isFullScreen: false,
  audio: "app",
};
const windowNoneSource: ScreenShareSource = {
  idx: 2,
  name: "Notepad",
  isFullScreen: false,
  audio: "none",
};
const oldScreenSource: ScreenShareSource = {
  idx: 3,
  name: "Screen 1",
  isFullScreen: true,
};
const oldWindowSource: ScreenShareSource = {
  idx: 4,
  name: "Game",
  isFullScreen: false,
};

describe("screenShareSourceAudio", () => {
  test("a system source follows the box", () => {
    expect(screenShareSourceAudio(screenSource, true)).toBe(true);
    expect(screenShareSourceAudio(screenSource, false)).toBe(false);
  });

  test("an app source follows the box", () => {
    expect(screenShareSourceAudio(windowAppSource, true)).toBe(true);
    expect(screenShareSourceAudio(windowAppSource, false)).toBe(false);
  });

  test("a none source never contributes audio", () => {
    expect(screenShareSourceAudio(windowNoneSource, true)).toBe(false);
    expect(screenShareSourceAudio(windowNoneSource, false)).toBe(false);
  });

  test("a pre-kind display falls back to the display distinction", () => {
    expect(screenShareSourceAudio(oldScreenSource, true)).toBe(true);
    expect(screenShareSourceAudio(oldScreenSource, false)).toBe(false);
  });

  test("a pre-kind window never contributes audio", () => {
    expect(screenShareSourceAudio(oldWindowSource, true)).toBe(false);
    expect(screenShareSourceAudio(oldWindowSource, false)).toBe(false);
  });

  test("an unknown idx contributes nothing", () => {
    const sources = [
      screenSource,
      windowAppSource,
      windowNoneSource,
      oldScreenSource,
      oldWindowSource,
    ];
    expect(
      screenShareSourceAudio(
        sources.find((s) => s.idx === 99),
        true,
      ),
    ).toBe(false);
  });

  test("no source list contributes nothing", () => {
    expect(screenShareSourceAudio(undefined, true)).toBe(false);
  });
});

describe("screenShareQualities", () => {
  test("low is always offered", () => {
    const qualities = screenShareQualities([3840, 2160]);
    expect(qualities.low).toEqual({
      name: "low",
      fullName: "720p 60FPS",
      contentHint: "motion",
      resolution: {
        width: 1280,
        height: 720,
        frameRate: 60,
        aspectRatio: 16 / 9,
      },
      encoding: { maxBitrate: 6e6, maxFramerate: 60, priority: "medium" },
    });
    expect(qualities.low).toBe(SCREEN_SHARE_LOW);
  });

  test("a reported 1080p display unlocks 1080p and Source", () => {
    const qualities = screenShareQualities([3840, 2160]);
    expect(qualities.high?.fullName).toBe("1080p 60FPS");
    expect(qualities.high?.resolution).toEqual({
      width: 1920,
      height: 1080,
      frameRate: 60,
      aspectRatio: 16 / 9,
    });
    expect(qualities.high?.encoding?.maxBitrate).toBe(2e7);
    expect(qualities.text?.fullName).toBe("Source 1080p 60FPS");
    expect(qualities.text?.contentHint).toBe("motion");
    expect(qualities.text?.encoding?.maxBitrate).toBe(3e7);
    expect(qualities.text?.encoding?.maxFramerate).toBe(60);
  });

  test("unreported limits (0, 0) unlock 1080p and Source too", () => {
    const qualities = screenShareQualities([0, 0]);
    expect(Object.keys(qualities)).toEqual(["low", "high", "text"]);
  });

  test("a 720p display offers only low", () => {
    const qualities = screenShareQualities([1280, 720]);
    expect(Object.keys(qualities)).toEqual(["low"]);
  });

  test("Source caps at the native resolution without upscaling", () => {
    // node has no `screen`: the cap stands in for the native resolution
    const qualities = screenShareQualities([3840, 2160]);
    expect(qualities.text?.resolution).toEqual({
      width: 1920,
      height: 1080,
      frameRate: 60,
      aspectRatio: 1920 / 1080,
    });
  });

  test("every rung keeps 60fps and a motion hint", () => {
    const qualities = screenShareQualities([3840, 2160]);
    for (const quality of Object.values(qualities)) {
      expect(quality?.resolution.frameRate).toBe(60);
      expect(quality?.contentHint).toBe("motion");
      expect(quality?.encoding?.maxFramerate).toBe(60);
    }
  });
});
