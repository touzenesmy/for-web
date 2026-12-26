/**
 * Screen share tuning ported from the stoat patch: the quality ladder, the
 * source-content resolution cap and the source-audio rule.
 *
 * The patch rewrote the quality ladder in the bundle (720p and 1080p at 60fps,
 * Source at 1080p 60fps, motion hint everywhere, no 640x480@5 clamp) and the
 * rule the picker used to decide whether a window source contributes system
 * audio. Everything here is structural: the values are handed to
 * livekit-client as plain objects, so no livekit import is needed.
 */
import type { ScreenShareQualityName } from "@revolt/state/stores/Voice";

/**
 * A capture source the native screen picker reported: a display, an
 * application's windows or a single window. `id` and `requestId` are optional
 * bridge metadata used to correlate thumbnail batches. `audio` describes how
 * the source contributes system audio, and is only sent by newer bridges —
 * sources without it fall back to the display/window distinction.
 */
export type ScreenShareSource = {
  idx: number;
  name: string;
  isFullScreen: boolean;
  image?: string;
  id?: string;
  audio?: "system" | "app" | "none";
  requestId?: string | number;
};

/**
 * One batch of thumbnails for the sources of a single picker request
 */
export type ScreenShareThumbnailBatch = {
  requestId: string | number;
  thumbnails: {
    id?: string;
    name: string;
    isFullScreen: boolean;
    image: string;
  }[];
};

/**
 * One rung of the screen share quality ladder
 */
export type ScreenShareQuality = {
  name: ScreenShareQualityName;
  fullName: string;
  contentHint: "motion";
  resolution: {
    width: number;
    height: number;
    frameRate: number;
    aspectRatio: number;
  };
  encoding: {
    maxBitrate: number;
    maxFramerate?: number;
    priority?: "low" | "high" | "medium";
  };
};

/**
 * The low rung: 720p60 at 6 Mbps. Also the room's default screenShareEncoding,
 * used while nothing has been picked yet
 */
export const SCREEN_SHARE_LOW: ScreenShareQuality = {
  name: "low",
  fullName: "720p 60FPS",
  contentHint: "motion",
  resolution: { width: 1280, height: 720, frameRate: 60, aspectRatio: 16 / 9 },
  encoding: { maxBitrate: 6e6, maxFramerate: 60, priority: "medium" },
};

/**
 * The resolution the display actually reports, scaled by the device pixel
 * ratio. undefined outside a browser, where the hard cap stands in for it
 */
function nativeResolution(): {
  width: number | undefined;
  height: number | undefined;
} {
  if (typeof screen === "undefined")
    return { width: undefined, height: undefined };
  const dpr =
    typeof devicePixelRatio !== "undefined" ? devicePixelRatio : undefined;
  return {
    width: Math.round(screen.width * (dpr ?? 1)),
    height: Math.round(screen.height * (dpr ?? 1)),
  };
}

/**
 * The Source rung's resolution: the monitor's own resolution capped at
 * 1920x1080, never upscaling. A zero in the limit means "no resize" — the
 * bridge did not report a resolution — so the cap alone applies
 */
function sourceResolution(limit: number[]): ScreenShareQuality["resolution"] {
  const native = nativeResolution();
  const width =
    limit[0] > 0
      ? Math.min(limit[0], 1920, native.width ?? 1920)
      : Math.min(1920, native.width ?? 1920);
  const height =
    limit[1] > 0
      ? Math.min(limit[1], 1080, native.height ?? 1080)
      : Math.min(1080, native.height ?? 1080);
  return {
    width,
    height,
    frameRate: 60,
    aspectRatio: width > 0 && height > 0 ? width / height : 0,
  };
}

/**
 * The quality ladder for a pair of reported display limits. Low is always
 * offered; 1080p and Source only when the display can actually carry them —
 * a zero in a limit means the bridge did not report one
 */
export function screenShareQualities(
  limit: number[],
): Partial<Record<ScreenShareQualityName, ScreenShareQuality>> {
  const qualities: Partial<Record<ScreenShareQualityName, ScreenShareQuality>> =
    {
      low: SCREEN_SHARE_LOW,
    };
  const bigScreen =
    (limit[0] === 0 || limit[0] >= 1920) &&
    (limit[1] === 0 || limit[1] >= 1080);
  if (!bigScreen) return qualities;
  qualities.high = {
    name: "high",
    fullName: "1080p 60FPS",
    contentHint: "motion",
    resolution: {
      width: 1920,
      height: 1080,
      frameRate: 60,
      aspectRatio: 16 / 9,
    },
    encoding: { maxBitrate: 2e7, maxFramerate: 60, priority: "medium" },
  };
  qualities.text = {
    name: "text",
    fullName: "Source 1080p 60FPS",
    contentHint: "motion",
    resolution: sourceResolution(limit),
    encoding: { maxBitrate: 3e7, maxFramerate: 60, priority: "medium" },
  };
  return qualities;
}

/**
 * Whether a source contributes system audio to the share. Sources that declare
 * a kind use it; sources without one fall back to the display/window
 * distinction — only a display carries system audio on its own
 */
export function screenShareSourceAudio(
  source: ScreenShareSource | undefined,
  box: boolean,
): boolean {
  const kind = source?.audio;
  if (kind === "none") return false;
  if (kind === "system" || kind === "app") return Boolean(box);
  return source?.isFullScreen ? Boolean(box) : false;
}

declare global {
  interface Window {
    /** A picker result waiting to be consumed by the next screenshare start */
    __stoatShareResume?: {
      quality: ScreenShareQualityName;
      audio: boolean;
    } | null;
    /** Remembers what a picker submission picked, for the native side */
    __stoatShareRemember?: (
      source: ScreenShareSource,
      quality: string,
      audio: boolean,
    ) => void;
    /** The sources of the most recent picker submission */
    __stoatPickerSources?: ScreenShareSource[];
  }
}
