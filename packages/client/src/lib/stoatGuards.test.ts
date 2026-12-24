import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { installStoatGuards } from "./stoatGuards";

const STREAM = {} as MediaStream;

type GetDisplayMedia = (
  options: Record<string, unknown>,
) => Promise<MediaStream>;

/**
 * Stand-in for an <audio> element. Every instance the guards create is kept so
 * the tests can inspect what was played; `playResolves` decides whether
 * playback succeeds (the output is "unlocked") or stays pending forever.
 */
class FakeAudio {
  static instances: FakeAudio[] = [];

  src = "";
  volume = 1;
  play = vi.fn(
    (): Promise<void> =>
      playResolves ? Promise.resolve() : new Promise(() => {}),
  );

  constructor() {
    FakeAudio.instances.push(this);
  }
}

/**
 * Stand-in for a Blob: keeps the parts so the tests can read the WAV header
 * back out of the buffer the guards built.
 */
class FakeBlob {
  static instances: FakeBlob[] = [];

  parts: unknown[];
  type: string;

  constructor(parts: unknown[], options?: { type?: string }) {
    this.parts = parts;
    this.type = options?.type ?? "";
    FakeBlob.instances.push(this);
  }
}

let playResolves = true;

/**
 * Stub the browser globals the guards touch and return the handles the tests
 * assert on
 */
const setup = (mediaDevices?: { getDisplayMedia?: GetDisplayMedia }) => {
  const md = mediaDevices ?? {
    getDisplayMedia: vi.fn(() => Promise.resolve(STREAM)),
  };
  const addEventListener = vi.fn();
  const win: Partial<Window> = { addEventListener };

  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", { mediaDevices: md });
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:audio") });
  vi.stubGlobal("Blob", FakeBlob);

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  return { win, md, addEventListener, warn };
};

beforeEach(() => {
  playResolves = true;
  FakeAudio.instances = [];
  FakeBlob.instances = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("stoatGuards: capture guard", () => {
  test("wraps getDisplayMedia and reports it", () => {
    const { win } = setup();
    installStoatGuards();

    expect(win.__stoatGuards?.capture).toEqual({ wrapped: true });
  });

  test("does nothing when mediaDevices has no getDisplayMedia", () => {
    const { win } = setup({});
    installStoatGuards();

    expect(win.__stoatGuards?.capture).toBeNull();
  });

  test("strips undefined-valued keys and the controller key", async () => {
    const getDisplayMedia = vi.fn((_options: Record<string, unknown>) =>
      Promise.resolve(STREAM),
    );
    const { md } = setup({ getDisplayMedia });
    installStoatGuards();

    await md.getDisplayMedia!({
      video: true,
      audio: undefined,
      controller: {},
      scaleFactor: "mirror-screen",
    });

    const [clean] = getDisplayMedia.mock.calls[0];
    expect(Object.keys(clean)).toEqual(["video", "scaleFactor"]);
    expect(clean.video).toBe(true);
  });

  test("calls the original bound to mediaDevices", async () => {
    const getDisplayMedia = vi.fn(function (this: unknown) {
      return Promise.resolve(STREAM);
    });
    const { md } = setup({ getDisplayMedia });
    installStoatGuards();

    await md.getDisplayMedia!({ video: true });

    expect(getDisplayMedia.mock.instances[0]).toBe(md);
  });

  test("a refused picker becomes a user cancel", async () => {
    const getDisplayMedia = vi.fn(() =>
      Promise.reject(
        new DOMException("Invalid capture constraints", "NotAllowedError"),
      ),
    );
    const { win, md, warn } = setup({ getDisplayMedia });
    installStoatGuards();

    await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
      name: "NotAllowedError",
      message: "The user aborted a request.",
    });

    expect(win.__stoatCapture).toEqual({
      cancelled: true,
      viaClientModal: false,
      lastError: "Invalid capture constraints",
    });
    expect(warn).toHaveBeenCalledWith(
      "stoat-capture: picker refused —",
      "Invalid capture constraints",
    );
  });

  test("recognises the other phrasing of a refused picker", async () => {
    const getDisplayMedia = vi.fn(() =>
      Promise.reject(new Error("Constraints are not supported")),
    );
    const { win, md } = setup({ getDisplayMedia });
    installStoatGuards();

    await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
      name: "NotAllowedError",
    });
    expect(win.__stoatCapture?.lastError).toBe("Constraints are not supported");
  });

  test("another error is rethrown unchanged", async () => {
    const original = new TypeError("NotFoundError");
    const getDisplayMedia = vi.fn(() => Promise.reject(original));
    const { win, md, warn } = setup({ getDisplayMedia });
    installStoatGuards();

    await expect(md.getDisplayMedia!({ video: true })).rejects.toBe(original);
    expect(win.__stoatCapture).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  test("a refused picker is not retried", async () => {
    const getDisplayMedia = vi.fn(() =>
      Promise.reject(
        new DOMException("Invalid capture constraints", "NotAllowedError"),
      ),
    );
    const { md } = setup({ getDisplayMedia });
    installStoatGuards();

    await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
      name: "NotAllowedError",
    });
    await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
      name: "NotAllowedError",
    });

    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
  });

  test("records whether the client modal cancelled the picker", async () => {
    const getDisplayMedia = vi.fn(() =>
      Promise.reject(
        new DOMException("Invalid capture constraints", "NotAllowedError"),
      ),
    );
    const { win, md } = setup({ getDisplayMedia });
    win.__stoatPickerCancelledAt = Date.now();
    installStoatGuards();

    await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
      name: "NotAllowedError",
    });
    expect(win.__stoatCapture?.viaClientModal).toBe(true);
  });

  test("the cancel timestamp expires after 30 seconds", async () => {
    const getDisplayMedia = vi.fn(() =>
      Promise.reject(
        new DOMException("Invalid capture constraints", "NotAllowedError"),
      ),
    );
    const { win, md } = setup({ getDisplayMedia });
    win.__stoatPickerCancelledAt = Date.now();
    installStoatGuards();

    const refuse = async () => {
      win.__stoatCapture = undefined;
      await expect(md.getDisplayMedia!({ video: true })).rejects.toMatchObject({
        name: "NotAllowedError",
      });
    };

    await refuse();
    expect(win.__stoatCapture?.viaClientModal).toBe(true);

    vi.advanceTimersByTime(29_999);
    await refuse();
    expect(win.__stoatCapture?.viaClientModal).toBe(true);

    vi.advanceTimersByTime(1);
    await refuse();
    expect(win.__stoatCapture?.viaClientModal).toBe(false);
  });

  test("the rtc clamp wrapper composes on top of the guard", async () => {
    const getDisplayMedia = vi.fn((_options: Record<string, unknown>) =>
      Promise.resolve(STREAM),
    );
    const { md } = setup({ getDisplayMedia });
    installStoatGuards();

    // the rtc wrapper clamps the video and passes everything else through
    const guard = md.getDisplayMedia!;
    md.getDisplayMedia = function (options) {
      return guard({
        ...options,
        video: {
          frameRate: { ideal: 5, max: 5 },
          width: { ideal: 640, max: 640 },
          height: { ideal: 480, max: 480 },
        },
      });
    };

    await md.getDisplayMedia!({ video: { width: 1920 }, controller: {} });

    const [clean] = getDisplayMedia.mock.calls[0];
    expect(Object.keys(clean)).not.toContain("controller");
    expect(clean.video).toEqual({
      frameRate: { ideal: 5, max: 5 },
      width: { ideal: 640, max: 640 },
      height: { ideal: 480, max: 480 },
    });
  });

  test("installing twice keeps a single wrapper and schedule", () => {
    const getDisplayMedia = vi.fn((_options: Record<string, unknown>) =>
      Promise.resolve(STREAM),
    );
    const { win, md, addEventListener } = setup({ getDisplayMedia });
    installStoatGuards();
    const wrapper = md.getDisplayMedia;
    const api = win.__stoatGuards;

    installStoatGuards();

    expect(md.getDisplayMedia).toBe(wrapper);
    expect(win.__stoatGuards).toBe(api);
    expect(getDisplayMedia).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(2);
    expect(addEventListener).toHaveBeenCalledTimes(1);
  });
});

describe("stoatGuards: audio pre-warm", () => {
  test("plays 100ms of silence at volume 0", async () => {
    const { win } = setup();
    installStoatGuards();

    expect(FakeAudio.instances).toHaveLength(1);
    const audio = FakeAudio.instances[0];
    expect(audio.volume).toBe(0);
    expect(audio.src).toBe("blob:audio");
    expect(audio.play).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    expect(win.__stoatGuards?.warmed).toBe(true);
  });

  test("warmed stays false while playback is pending", () => {
    playResolves = false;
    const { win } = setup();
    installStoatGuards();

    expect(win.__stoatGuards?.warmed).toBe(false);
  });

  test("the clip is a valid 100ms WAV header", () => {
    setup();
    installStoatGuards();

    expect(FakeBlob.instances).toHaveLength(1);
    expect(FakeBlob.instances[0].type).toBe("audio/wav");

    const buf = FakeBlob.instances[0].parts[0] as ArrayBuffer;
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    const text = (start: number, end: number) =>
      new TextDecoder().decode(bytes.slice(start, end));

    expect(buf.byteLength).toBe(44 + 4800 * 2);
    expect(text(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 4800 * 2);
    expect(text(8, 12)).toBe("WAVE");
    expect(text(12, 16)).toBe("fmt ");
    expect(view.getUint16(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(96000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36, 40)).toBe("data");
    expect(view.getUint32(40, true)).toBe(4800 * 2);
  });

  test("warms again on the 1.5s and 6s timers until playback succeeds", () => {
    playResolves = false;
    setup();
    installStoatGuards();

    expect(FakeAudio.instances).toHaveLength(1);

    vi.advanceTimersByTime(1500);
    expect(FakeAudio.instances).toHaveLength(2);

    vi.advanceTimersByTime(4500);
    expect(FakeAudio.instances).toHaveLength(3);
  });

  test("the first pointer gesture warms playback", () => {
    playResolves = false;
    const { addEventListener } = setup();
    installStoatGuards();

    expect(addEventListener).toHaveBeenCalledWith(
      "pointerdown",
      expect.any(Function),
      { once: true, capture: true },
    );

    const [event, handler] = addEventListener.mock.calls[0] as unknown as [
      string,
      (event?: unknown) => void,
      { once: boolean; capture: boolean },
    ];
    expect(event).toBe("pointerdown");
    handler();

    expect(FakeAudio.instances).toHaveLength(2);
  });

  test("warm() replays even after playback succeeded", async () => {
    const { win } = setup();
    installStoatGuards();

    await Promise.resolve();
    expect(win.__stoatGuards?.warmed).toBe(true);
    expect(FakeAudio.instances).toHaveLength(1);

    win.__stoatGuards!.warm();

    expect(FakeAudio.instances).toHaveLength(2);
    expect(win.__stoatGuards?.warmed).toBe(false);

    await Promise.resolve();
    expect(win.__stoatGuards?.warmed).toBe(true);
  });

  test("exposes capture, warm and warmed", () => {
    const { win } = setup();
    installStoatGuards();

    expect(Object.keys(win.__stoatGuards!)).toEqual([
      "capture",
      "warm",
      "warmed",
    ]);
  });
});
