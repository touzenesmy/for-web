import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Stand-in for a LiveKit room that can also screen share: `setScreenShareEnabled`
 * flips the flag the state reads back and hands back a track with an `on`
 * method — the state registers the window-closed listener on it — and a
 * `videoTrack` the state re-applies screen share constraints to.
 */
class FakeRoom {
  static instances: FakeRoom[] = [];

  connected = false;
  videoTrack = { applyScreenShareConstraints: vi.fn() };
  localParticipant = {
    isMicrophoneEnabled: false,
    setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
      this.localParticipant.isMicrophoneEnabled = enabled;
      // like LiveKit, hand back the track only when the mic was turned on
      return enabled ? {} : undefined;
    }),
    isScreenShareEnabled: false,
    setScreenShareEnabled: vi.fn(async (enabled: boolean) => {
      this.localParticipant.isScreenShareEnabled = enabled;
      return enabled ? { on: vi.fn(), videoTrack: this.videoTrack } : undefined;
    }),
    getTrackPublication: vi.fn(() => undefined),
  };
  remoteParticipants = new Map();

  private finishConnect?: () => void;
  private listeners = new Map<string, () => void>();

  /**
   * Construct a room and remember it for the assertions
   */
  constructor() {
    FakeRoom.instances.push(this);
  }

  /**
   * Start connecting; finishes once `completeConnect()` is called
   */
  connect = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        this.finishConnect = () => {
          this.connected = true;
          resolve();
          this.listeners.get("connected")?.();
        };
      }),
  );

  /**
   * Let a pending `connect()` finish and tell the listeners
   */
  completeConnect() {
    this.finishConnect?.();
  }

  /**
   * Leave the room
   */
  disconnect() {
    this.connected = false;
    return Promise.resolve();
  }

  /**
   * Register a listener, only "connected" is ever called
   */
  addListener(event: string, listener: () => void) {
    this.listeners.set(event, listener);
    return this;
  }

  /**
   * Forget all listeners
   */
  removeAllListeners() {
    this.listeners.clear();
    return this;
  }
}

vi.mock("livekit-client", () => ({
  Room: FakeRoom,
  Track: {
    Source: {
      Camera: "camera",
      Microphone: "microphone",
      ScreenShare: "screen_share",
      ScreenShareAudio: "screen_share_audio",
    },
  },
  VideoPresets: { h720: { resolution: {}, encoding: {} } },
  ScreenSharePresets: {
    h720fps30: { resolution: {}, encoding: {} },
    h1080fps30: { resolution: {}, encoding: {} },
    original: { resolution: {}, encoding: {} },
  },
  AudioPresets: { musicHighQualityStereo: {} },
}));

vi.mock("solid-livekit-components", () => ({
  RoomContext: {},
  useTracks: () => () => [],
}));

vi.mock("@revolt/client", () => ({ useSound: vi.fn() }));
vi.mock("@revolt/common", () => ({ useDevice: vi.fn() }));
vi.mock("@revolt/modal", () => ({ useModals: vi.fn() }));
vi.mock("@revolt/state", () => ({ useState: vi.fn() }));
vi.mock("@revolt/instance", () => ({
  useInstance: () => ({
    config: {
      features: {
        livekit: { nodes: [{ name: "node", public_url: "wss://node" }] },
      },
    },
    // the picker reads video_resolution[0]; without it the quality lookup throws
    limits: () => ({ video_resolution: [0, 0] }),
  }),
}));
vi.mock("@revolt/ui/components/features/voice/callCard/VoiceCallCard", () => ({
  VoiceCallCardContext: () => null,
}));
vi.mock("./components/InRoom", () => ({ InRoom: () => null }));
vi.mock("./components/RoomAudioManager", () => ({
  RoomAudioManager: () => null,
}));
vi.mock("./components/VoiceKeybinds", () => ({ VoiceKeybinds: () => null }));
vi.mock("./VoiceProcessor", () => ({ VoiceProcessor: class {} }));

const { Voice } = await import("./state");

/**
 * The native bridge the screen share picker talks to
 */
const onceScreenPicker = vi.fn();
const screenPickerCallback = vi.fn();
const native = { onceScreenPicker, screenPickerCallback };

const win = { native } as unknown as Partial<Window>;

/**
 * The modal the state opens when the picker answers
 */
type ScreenSharePickerModal = {
  type: string;
  onCancel: () => void;
  sources: unknown[];
};

const openModal = vi.fn();

/**
 * The channel to join, with credentials that settle immediately
 */
const channel = {
  id: "call",
  havePermission: () => true,
  joinCall: vi.fn(() => Promise.resolve({ url: "wss://call", token: "call" })),
};

/**
 * Voice state with stubbed settings, modals, sounds and device
 */
const createVoice = (settings: Record<string, unknown> = {}) =>
  createRoot(
    () =>
      new Voice(
        {
          echoCancellation: true,
          autoGainControl: true,
          noiseSupression: "browser",
          micOn: true,
          deafen: false,
          ...settings,
        } as never,
        { openModal } as never,
        { playSound: vi.fn() } as never,
        { setWakeLocked: vi.fn(), releaseWakeLock: vi.fn() } as never,
      ),
  );

/**
 * Let pending promise callbacks run
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Voice: screen picker cancel", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    onceScreenPicker.mockClear();
    screenPickerCallback.mockClear();
    openModal.mockClear();
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { fullscreenElement: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("cancelling the picker stamps the timestamp before the native callback", async () => {
    const voice = createVoice();
    const joining = voice.connect(channel as never);
    await settle();
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;

    await voice.toggleScreenshare();

    expect(onceScreenPicker).toHaveBeenCalledTimes(1);
    const [pickerCallback] = onceScreenPicker.mock.calls[0] as [
      (sources: unknown[]) => void,
    ];
    pickerCallback([]);

    expect(openModal).toHaveBeenCalledTimes(1);
    const [modal] = openModal.mock.calls[0] as [ScreenSharePickerModal];
    expect(modal.type).toBe("screen_share_picker");
    expect(modal.sources).toEqual([]);

    // the stamp must already be set when the cancel callback runs, which is
    // what the capture guard reads to tell a cancelled picker apart
    let timestampAtCallback: number | undefined;
    screenPickerCallback.mockImplementation(() => {
      timestampAtCallback = win.__stoatPickerCancelledAt;
    });

    modal.onCancel();

    expect(typeof win.__stoatPickerCancelledAt).toBe("number");
    expect(typeof timestampAtCallback).toBe("number");
    expect(screenPickerCallback.mock.calls[0]).toEqual([-1, false]);
  });
});

describe("Voice: screen share start", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    onceScreenPicker.mockClear();
    screenPickerCallback.mockClear();
    openModal.mockClear();
    win.__stoatShareResume = null;
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { fullscreenElement: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    win.__stoatShareResume = null;
  });

  /**
   * Join the room, then flip screenshare on. The bridge is on `win`, so the
   * start path opens the picker modal; with no sources it never answers, and
   * the capture proceeds on the defaults.
   */
  const start = async (settings: Record<string, unknown> = {}) => {
    const voice = createVoice(settings);
    const joining = voice.connect(channel as never);
    await settle();
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;
    await voice.toggleScreenshare();
    await settle();
  };

  test("a remembered picker result is consumed", async () => {
    win.__stoatShareResume = { quality: "text", audio: true };
    await start();
    const videoTrack = FakeRoom.instances[0]!.videoTrack;
    expect(videoTrack.applyScreenShareConstraints).toHaveBeenCalledTimes(1);
    expect(videoTrack.applyScreenShareConstraints).toHaveBeenCalledWith(
      {
        resolution: { frameRate: 60, width: 1920, height: 1080 },
        contentHint: "motion",
      },
      { maxBitrate: 3e7, maxFramerate: 60, priority: "medium" },
    );
    expect(win.__stoatShareResume).toBe(null);
  });

  test("capture asks for the low quality screen share", async () => {
    await start();
    const localParticipant = FakeRoom.instances[0]!.localParticipant;
    expect(localParticipant.setScreenShareEnabled.mock.calls[0]).toEqual([
      true,
      {
        resolution: {
          width: 1280,
          height: 720,
          frameRate: 60,
          aspectRatio: 16 / 9,
        },
        contentHint: "motion",
        audio: {
          autoGainControl: false,
          echoCancellation: false,
          noiseSuppression: false,
          voiceIsolation: false,
          restrictOwnAudio: true,
        },
      },
      {
        screenShareEncoding: {
          maxBitrate: 6e6,
          maxFramerate: 60,
          priority: "medium",
        },
        degradationPreference: "balanced",
      },
    ]);
    expect(
      FakeRoom.instances[0]!.videoTrack.applyScreenShareConstraints,
    ).not.toHaveBeenCalled();
  });

  test("an unknown remembered quality is dropped", async () => {
    win.__stoatShareResume = {
      quality: "bogus",
      audio: true,
    } as unknown as NonNullable<typeof win.__stoatShareResume>;
    await start();
    expect(
      FakeRoom.instances[0]!.videoTrack.applyScreenShareConstraints,
    ).not.toHaveBeenCalled();
    expect(win.__stoatShareResume).toBe(null);
  });
});
