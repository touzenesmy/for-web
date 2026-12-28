import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "@stoat/lib/stoatVoiceAdminGlobals";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Stand-in for a LiveKit room. `connect()` only settles when the test says
 * so, which lets the test switch channels while a connection is still being
 * set up. Like the real thing, a connect that is already under way can
 * still complete after `disconnect()` was called.
 */
class FakeRoom {
  static instances: FakeRoom[] = [];

  connected = false;
  localParticipant = {
    isMicrophoneEnabled: false,
    getTrackPublication: vi.fn(() => undefined),
    setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
      this.localParticipant.isMicrophoneEnabled = enabled;
      // like LiveKit, hand back the track only when the mic was turned on
      return enabled ? {} : undefined;
    }),
  };
  remoteParticipants = new Map();

  private finishConnect?: () => void;
  private listeners = new Map<string, (...args: unknown[]) => void>();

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
   * Register a listener for `emit()` to call back
   */
  addListener(event: string, listener: (...args: unknown[]) => void) {
    this.listeners.set(event, listener);
    return this;
  }

  /**
   * Tell one of the registered listeners, the way LiveKit would
   */
  emit(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.(...args);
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
    limits: () => ({}),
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

type VoiceState = InstanceType<typeof Voice>;

/**
 * Rooms still connected to the server that the client no longer tracks,
 * so nothing will ever disconnect them
 */
const zombies = (voice: VoiceState) =>
  FakeRoom.instances.filter(
    (room) => room.connected && room !== (voice.room() as unknown),
  );

/**
 * Channel whose `joinCall()` only settles when `finishJoin()` is called
 */
const channel = (id: string) => {
  let finishJoin = () => {};
  const joined = new Promise<{ url: string; token: string }>((resolve) => {
    finishJoin = () => resolve({ url: `wss://${id}`, token: id });
  });

  return {
    id,
    havePermission: () => true,
    joinCall: vi.fn(() => joined),
    finishJoin: () => finishJoin(),
  };
};

type TestChannel = ReturnType<typeof channel>;

/**
 * Let pending promise callbacks run
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Voice state with stubbed settings, modals, sounds and device
 */
const createVoice = (
  settings: Record<string, unknown> = {},
  sound: { playSound: (name: string) => void } = { playSound: vi.fn() },
) =>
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
        { openModal: vi.fn() } as never,
        sound as never,
        { setWakeLocked: vi.fn(), releaseWakeLock: vi.fn() } as never,
      ),
  );

/**
 * Check that the client ended up in `target`'s call: its room connected with
 * that channel's credentials, the microphone is on, and nothing else is
 * connected or has its microphone turned on
 */
const expectOnlyIn = (voice: VoiceState, target: TestChannel) => {
  const room = voice.room() as unknown as FakeRoom;

  expect(voice.channel()?.id).toBe(target.id);
  expect(voice.state()).toBe("CONNECTED");
  expect(target.joinCall).toHaveBeenCalledTimes(1);
  expect(room.connect).toHaveBeenCalledWith(
    `wss://${target.id}`,
    target.id,
    expect.anything(),
  );
  expect(room.connected).toBe(true);
  expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalled();

  expect(zombies(voice)).toEqual([]);
  FakeRoom.instances
    .filter((other) => other !== room)
    .forEach((other) =>
      expect(
        other.localParticipant.setMicrophoneEnabled,
      ).not.toHaveBeenCalled(),
    );
};

/**
 * Start joining the given channel
 */
const join = (voice: VoiceState, target: TestChannel) =>
  voice.connect(target as never);

/**
 * The window the ported modules read, stubbed in for the tests that need it
 */
const windowGlobals = (): StoatVoiceAdminGlobals => {
  const globals: StoatVoiceAdminGlobals = {};
  vi.stubGlobal("window", globals);
  return globals;
};

/**
 * Join a call, finish the room, and let the connect settle
 */
const joinAndSettle = async (
  voice: VoiceState,
  target: TestChannel,
): Promise<void> => {
  const joining = join(voice, target);
  target.finishJoin();
  await settle();
  FakeRoom.instances.forEach((room) => room.completeConnect());
  await joining;
};

/**
 * A key/value store in memory, standing in for `sessionStorage` and
 * `localStorage`, which node has neither of
 */
const memoryStorage = () => {
  const items = new Map<string, string>();
  const store: StoatVoiceAdminStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
  return { store, items };
};

describe("Voice: switching channels quickly", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
    // the stamp that guards against a stale connect, shared as it is in the
    // browser
    windowGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("joining a single channel connects to it", async () => {
    const voice = createVoice();
    const a = channel("a");

    const joining = join(voice, a);
    a.finishJoin();
    await settle();
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;

    expect(FakeRoom.instances).toHaveLength(1);
    expectOnlyIn(voice, a);
  });

  test("a channel left before its call was joined never connects", async () => {
    const voice = createVoice();
    const a = channel("a");
    const b = channel("b");

    const joiningA = join(voice, a);
    await settle(); // A is now waiting for joinCall()

    const joiningB = join(voice, b);
    await settle();

    a.finishJoin(); // A's join completes after the user already moved on
    b.finishJoin();
    await settle();
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await Promise.allSettled([joiningA, joiningB]);

    const [roomA, roomB] = FakeRoom.instances;
    expect(voice.room()).toBe(roomB);
    expect(roomA.connect).not.toHaveBeenCalled();
    expectOnlyIn(voice, b);
  });

  test("a channel left while its room was connecting does not stay connected", async () => {
    const voice = createVoice();
    const a = channel("a");
    const b = channel("b");

    const joiningA = join(voice, a);
    a.finishJoin();
    await settle(); // A's room.connect() is now under way

    const joiningB = join(voice, b);
    b.finishJoin();
    await settle();

    FakeRoom.instances.forEach((room) => room.completeConnect());
    await Promise.allSettled([joiningA, joiningB]);
    await settle();

    const [, roomB] = FakeRoom.instances;
    expect(voice.room()).toBe(roomB);
    expectOnlyIn(voice, b);
  });

  test("many quick switches leave only the last channel connected", async () => {
    const voice = createVoice();
    const channels = ["a", "b", "c", "d", "e"].map(channel);

    const joins = channels.map((target) => join(voice, target));
    await settle();

    // complete everything in reverse order, the worst case for stale joins
    [...channels].reverse().forEach((target) => target.finishJoin());
    await settle();
    [...FakeRoom.instances].reverse().forEach((room) => room.completeConnect());
    await Promise.allSettled(joins);
    await settle();

    const connected = FakeRoom.instances.filter((room) => room.connected);
    expect(connected).toEqual([FakeRoom.instances.at(-1)]);
    expect(voice.room()).toBe(FakeRoom.instances.at(-1));
    expectOnlyIn(voice, channels[4]);
  });
});

describe("Voice: push to talk", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * Join a call with push to talk on and return the room
   */
  const joinPushToTalk = async (settings: Record<string, unknown> = {}) => {
    const voice = createVoice({
      inputMode: "push_to_talk",
      pushToTalkReleaseDelay: 200,
      ...settings,
    });
    const a = channel("a");
    const joining = join(voice, a);
    a.finishJoin();
    await settle();
    FakeRoom.instances[0].completeConnect();
    await joining;
    await settle();
    return { voice, room: FakeRoom.instances[0] };
  };

  test("joining doesn't turn the mic on or change the saved mic state", async () => {
    const { voice, room } = await joinPushToTalk();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(true);
    expect(voice.transmitting()).toBe(false);
  });

  test("holding the key sends audio and letting go stops after the delay", async () => {
    const { voice, room } = await joinPushToTalk();
    vi.useFakeTimers();

    voice.setPushToTalk(true);
    await vi.runAllTimersAsync();
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);
    expect(voice.transmitting()).toBe(true);

    voice.setPushToTalk(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.transmitting()).toBe(false);
  });

  test("pressing again during the delay keeps the mic on", async () => {
    const { voice, room } = await joinPushToTalk();
    vi.useFakeTimers();

    voice.setPushToTalk(true);
    voice.setPushToTalk(false);
    await vi.advanceTimersByTimeAsync(150);
    voice.setPushToTalk(true);
    await vi.advanceTimersByTimeAsync(500);

    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);
  });

  test("the key does nothing while muted or deafened", async () => {
    for (const settings of [{ micOn: false }, { deafen: true }]) {
      FakeRoom.instances = [];
      const { voice, room } = await joinPushToTalk(settings);

      voice.setPushToTalk(true);
      await settle();
      expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    }
  });

  test("muting while holding the key cuts the mic", async () => {
    const { voice, room } = await joinPushToTalk();

    voice.setPushToTalk(true);
    await settle();
    await voice.toggleMute();
    await settle();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(false);
  });

  test("the key is ignored in voice activity mode", async () => {
    const voice = createVoice({ inputMode: "voice_activity" });
    voice.setPushToTalk(true);
    expect(voice.pushToTalkActive()).toBe(false);
  });
});

describe("Voice: push to mute", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Join a call in voice activity mode and return the room
   */
  const joinVoiceActivity = async (settings: Record<string, unknown> = {}) => {
    const voice = createVoice({ inputMode: "voice_activity", ...settings });
    const a = channel("a");
    const joining = join(voice, a);
    a.finishJoin();
    await settle();
    FakeRoom.instances[0].completeConnect();
    await joining;
    await settle();
    return { voice, room: FakeRoom.instances[0] };
  };

  test("holding mutes and letting go unmutes, without touching saved state", async () => {
    const { voice, room } = await joinVoiceActivity();
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);

    voice.setPushToMute(true);
    await settle();
    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(true);
    expect(voice.transmitting()).toBe(false);

    voice.setPushToMute(false);
    await settle();
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);
  });

  test("muting while held stays muted after letting go", async () => {
    const { voice, room } = await joinVoiceActivity();

    voice.setPushToMute(true);
    await settle();
    await voice.toggleMute();
    voice.setPushToMute(false);
    await settle();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(false);
  });

  test("muting right after letting go stays muted", async () => {
    const { voice, room } = await joinVoiceActivity();

    voice.setPushToMute(true);
    await settle();
    // the mic is still turning back on when mute is pressed
    voice.setPushToMute(false);
    await voice.toggleMute();
    await settle();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(false);
  });

  test("muting while the mic is still starting stays muted", async () => {
    const voice = createVoice({ inputMode: "voice_activity" });
    const a = channel("a");
    const joining = join(voice, a);
    a.finishJoin();
    await settle();

    // the mic doesn't start until the test says so, like a permission prompt
    const room = FakeRoom.instances[0];
    let finish!: () => void;
    room.localParticipant.setMicrophoneEnabled.mockImplementationOnce(
      (enabled) =>
        new Promise((resolve) => {
          finish = () => {
            room.localParticipant.isMicrophoneEnabled = enabled;
            resolve({});
          };
        }),
    );
    room.completeConnect();
    await joining;
    await settle();

    const muting = voice.toggleMute();
    finish();
    await muting;
    await settle();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(voice.microphone()).toBe(false);
  });

  test("unmuting without mic permission stays muted and retries next time", async () => {
    const { voice, room } = await joinVoiceActivity({ micOn: false });
    const denied = Object.assign(new Error("denied"), {
      name: "NotAllowedError",
    });
    room.localParticipant.setMicrophoneEnabled.mockRejectedValueOnce(denied);

    await voice.toggleMute();
    expect(voice.microphone()).toBe(false);
    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);

    await voice.toggleMute();
    expect(voice.microphone()).toBe(true);
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);
  });

  test("letting go while muted doesn't turn the mic on", async () => {
    const { voice, room } = await joinVoiceActivity({ micOn: false });

    voice.setPushToMute(true);
    voice.setPushToMute(false);
    await settle();

    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
  });

  test("is ignored in push to talk mode", () => {
    const voice = createVoice({ inputMode: "push_to_talk" });
    voice.setPushToMute(true);
    expect(voice.pushToMuteActive()).toBe(false);
  });
});

describe("Voice: the voice-admin exposures", () => {
  beforeEach(() => {
    FakeRoom.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("the controller publishes itself on the window", () => {
    const globals = windowGlobals();

    const voice = createVoice();

    expect(globals.__stoatVoice).toBe(voice);
    expect(globals.__stoatRtc).toBe(voice);
  });

  test("a connect stamps the channels it left and joined, and traces the move", async () => {
    const globals = windowGlobals();
    const voice = createVoice();
    const a = channel("a");
    const b = channel("b");

    await joinAndSettle(voice, a);

    const pushed: { kind: string; data?: Record<string, unknown> }[] = [];
    globals.__stoatTrace = (kind, data) => {
      pushed.push({ kind, data });
    };

    await joinAndSettle(voice, b);

    expect(pushed).toEqual([
      { kind: "connect", data: { from: "a", to: "b" } },
      { kind: "connected", data: { channel: "b" } },
    ]);
    expect(Object.keys(globals.__stoatLeftAt ?? {})).toEqual(["a"]);
    expect(Object.keys(globals.__stoatJoinedAt ?? {})).toEqual(["a", "b"]);
    expect(globals.__stoatSwitching).toBe(0);
  });

  test("a connect through the internal ladder counts the switch", async () => {
    const globals = windowGlobals();
    globals.__stoatInternalRtc = 1;
    const voice = createVoice();
    const switching: (number | undefined)[] = [];
    voice.disconnect = () => {
      switching.push(globals.__stoatSwitching);
    };

    await joinAndSettle(voice, channel("b"));

    expect(switching).toEqual([1]);
    expect(globals.__stoatSwitching).toBe(0);
    expect(globals.__stoatInternalRtc).toBe(1);
  });

  test("a connect without the ladder leaves the counter alone", async () => {
    const globals = windowGlobals();
    const voice = createVoice();
    const switching: (number | undefined)[] = [];
    voice.disconnect = () => {
      switching.push(globals.__stoatSwitching);
    };

    await joinAndSettle(voice, channel("b"));

    expect(switching).toEqual([1]);
    expect(globals.__stoatInternalRtc).toBeUndefined();
  });

  test("a deep-filter chain is prepared before the room is torn down", async () => {
    const globals = windowGlobals();
    const voice = createVoice({ noiseSupression: "dfn" });
    const ctx = { sampleRate: 48000 };
    const log: string[] = [];
    let prepared: [unknown, boolean] | undefined;
    globals.__stoatNoise = {
      ctx: () => ctx,
      prepare: (context, want) => {
        prepared = [context, want];
        log.push("prepare");
        return Promise.resolve(null);
      },
    };
    voice.disconnect = () => {
      log.push("disconnect");
    };

    await joinAndSettle(voice, channel("b"));

    expect(log).toEqual(["prepare", "disconnect"]);
    expect(prepared).toEqual([ctx, true]);
  });

  test("a prepare that never resolves is released by the race", async () => {
    const globals = windowGlobals();
    vi.useFakeTimers();
    const voice = createVoice({ noiseSupression: "dfn" });
    globals.__stoatNoise = {
      prepare: () => new Promise<null>(() => {}),
    };

    const b = channel("b");
    const joining = join(voice, b);
    await vi.advanceTimersByTimeAsync(1500);

    b.finishJoin();
    // under the fake timers the join and the room each need a drain to be seen
    await vi.advanceTimersByTimeAsync(0);
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;

    expect(Object.keys(globals.__stoatJoinedAt ?? {})).toEqual(["b"]);
  });
});

describe("Voice: the RTC controller", () => {
  let session = memoryStorage();
  let local = memoryStorage();

  beforeEach(() => {
    FakeRoom.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response())),
    );
    session = memoryStorage();
    local = memoryStorage();
    vi.stubGlobal("sessionStorage", session.store);
    vi.stubGlobal("localStorage", local.store);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /**
   * Join a call under the fake timers, which `settle()` cannot wait for: the
   * join and the room each need a drain before the next one can see them
   */
  const joinSettled = async (
    voice: VoiceState,
    target: TestChannel,
  ): Promise<void> => {
    const joining = join(voice, target);
    target.finishJoin();
    await vi.advanceTimersByTimeAsync(0);
    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;
    await vi.advanceTimersByTimeAsync(0);
  };

  /**
   * The window's warnings, so a test can read one back without a DOM
   */
  const warnLines = () => {
    const lines: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => {
      lines.push(args.join(" "));
    });
    return lines;
  };

  test("a connect stamps the room owner before the effect writes it", async () => {
    const globals = windowGlobals();
    const voice = createVoice();
    const a = channel("a");

    const joining = join(voice, a);
    a.finishJoin();
    await settle();

    expect(globals.__stoatRoomOwner).toBe(FakeRoom.instances[0]);
    expect(FakeRoom.instances[0].connected).toBe(false);

    FakeRoom.instances.forEach((room) => room.completeConnect());
    await joining;
  });

  test("the ownership guard reads the stamp when the signal never flushes", async () => {
    windowGlobals();
    const voice = createVoice();
    // the deferred effect that writes the signal into the room never runs
    voice.room = () => undefined;
    const a = channel("a");

    await joinAndSettle(voice, a);

    expect(FakeRoom.instances[0].connected).toBe(true);
  });

  test("the ownership guard drops a room whose stamp was cleared", async () => {
    const globals = windowGlobals();
    const voice = createVoice();
    voice.room = () => undefined;
    const a = channel("a");
    a.joinCall = vi.fn(() => {
      // the stamp dies after the guard has already read it once
      globals.__stoatRoomOwner = null;
      return Promise.resolve({ url: "wss://a", token: "a" });
    });

    await joinAndSettle(voice, a);

    expect(FakeRoom.instances[0].connect).not.toHaveBeenCalled();
  });

  test("the connected listener stamps the marker, the callbacks and the reports", async () => {
    vi.useFakeTimers();
    const globals = windowGlobals();
    const voice = createVoice();
    const stamped: string[] = [];
    const connected: string[] = [];
    globals.__stoatStampRejoin = (cid) => {
      stamped.push(cid);
    };
    globals.__stoatOnVoiceConnected = (cid) => {
      connected.push(cid);
    };
    const reports: number[] = [];
    globals.__stoatReportDeafen = (kind) => {
      reports.push(kind);
    };
    const uploads: string[] = [];
    globals.__stoatTraceUpload = (reason) => {
      uploads.push(reason);
    };

    await joinSettled(voice, channel("a"));
    // the reports and the upload ride timers, and the connect trace waits the
    // full three seconds
    await vi.advanceTimersByTimeAsync(3000);

    const marker = JSON.parse(
      session.items.get("stoat-voice-rejoin") ?? "null",
    ) as { channel: string; at: number };
    expect(marker.channel).toBe("a");
    expect(typeof marker.at).toBe("number");
    expect(stamped).toEqual(["a"]);
    expect(connected).toEqual(["a"]);
    // connect() tears the old room down through disconnect(), which bumps the
    // counter once, and the connected listener bumps it once more
    expect(globals.__stoatConnectRetry).toBe(2);
    expect(reports).toEqual([5, 3]);
    expect(uploads).toEqual(["connected"]);
  });

  test("the connected listener resets the blip one-shot and re-arms it", async () => {
    const globals = windowGlobals();
    const voice = createVoice();
    globals.__stoatJoinBlip = 0;
    globals.__stoatVoiceCtx = "stale";
    const handle = setTimeout(() => {}, 1000);
    globals.__stoatJoinBlipT = handle;
    const clear = vi.spyOn(globalThis, "clearTimeout");

    await joinAndSettle(voice, channel("a"));

    // the head of the listener resets the one-shot, the tail arms it again so a
    // channel switch does not blip twice
    expect(globals.__stoatJoinBlip).toBe(1);
    expect(globals.__stoatVoiceCtx).toBeNull();
    expect(clear).toHaveBeenCalledWith(handle);
  });

  test("a ready mic needs no warm-up wait", async () => {
    const globals = windowGlobals();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));

    expect(globals.__stoatNoiseReadyAt).toBe(0);
  });

  test("a mic that isn't ready waits for the noise chain", async () => {
    const globals = windowGlobals();
    const voice = createVoice({ micOn: false });
    const before = Date.now();

    await joinAndSettle(voice, channel("a"));

    expect(globals.__stoatNoiseReadyAt).toBeGreaterThanOrEqual(before);
  });

  test("the blip waits for the sound gate", async () => {
    const globals = windowGlobals();
    const held: (() => void)[] = [];
    globals.__stoatJoinSound = (fn) => {
      held.push(fn);
    };
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });

    await joinAndSettle(voice, channel("a"));

    expect(held).toHaveLength(1);
    expect(sounds).toEqual([]);
    held[0]();
    expect(sounds).toEqual(["userJoinVoice"]);
  });

  test("the blip waits on its own when there is no sound gate", async () => {
    vi.useFakeTimers();
    windowGlobals();
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });

    await joinSettled(voice, channel("a"));

    expect(sounds).toEqual([]);
    await vi.advanceTimersByTimeAsync(80);
    expect(sounds).toEqual(["userJoinVoice"]);
  });

  test("the mic switch rides the busy counter and the mark", async () => {
    const globals = windowGlobals();
    let busy = 0;
    globals.__stoatMicBusy = () => {
      busy++;
    };
    globals.__stoatMicMark = (value) => !value;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));

    expect(
      FakeRoom.instances[0].localParticipant.setMicrophoneEnabled,
    ).toHaveBeenCalledWith(false);
    expect(busy).toBeGreaterThanOrEqual(2);
  });

  test("a publish-denied channel forces the mic target off", async () => {
    const globals = windowGlobals();
    globals.__stoatCanPublish = () => false;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));

    const room = FakeRoom.instances[0];
    expect(voice.microphone()).toBe(true);
    expect(room.localParticipant.isMicrophoneEnabled).toBe(false);
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  test("a transient disconnect hands the reconnect to the ladder", async () => {
    const globals = windowGlobals();
    const retries: [string | null, string][] = [];
    globals.__stoatConnectWithRetry = (ch, reason) => {
      retries.push([ch?.id ?? null, reason]);
    };
    warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    FakeRoom.instances[0].emit("disconnected", 3);

    expect(retries).toEqual([["a", "reconnect"]]);
    expect(voice.state()).toBe("DISCONNECTED");
    expect(
      globals.__stoatDisconnects?.map((entry) => [entry.reason, entry.channel]),
    ).toEqual([["3", "a"]]);
  });

  test("a terminal disconnect does not chase a reconnect", async () => {
    const globals = windowGlobals();
    const retries: string[] = [];
    globals.__stoatConnectWithRetry = (_ch, reason) => {
      retries.push(reason);
    };
    const lines = warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    FakeRoom.instances[0].emit("disconnected", 1);

    expect(retries).toEqual([]);
    expect(lines).toContain("stoat-rtc: not reconnecting (CLIENT_INITIATED)");
  });

  test("a duplicate identity disconnect raises the admin notice", async () => {
    const globals = windowGlobals();
    const notices: [string, string][] = [];
    globals.__voiceAdminUI = {
      notice: (title, message) => {
        notices.push([title, message]);
      },
    };
    warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    FakeRoom.instances[0].emit("disconnected", 2);

    expect(notices).toEqual([
      [
        "Voice disconnected",
        "Your account joined the call from another session (browser or desktop app), so this one was replaced.",
      ],
    ]);
  });

  test("a disabled auto reconnect keeps the ring entry", async () => {
    const globals = windowGlobals();
    const retries: string[] = [];
    globals.__stoatConnectWithRetry = (_ch, reason) => {
      retries.push(reason);
    };
    globals.__stoatAutoReconnect = false;
    warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    FakeRoom.instances[0].emit("disconnected", 3);

    expect(retries).toEqual([]);
    expect(globals.__stoatDisconnects).toHaveLength(1);
  });

  test("a transient disconnect without the ladder reconnects the channel", async () => {
    windowGlobals();
    warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    const connect = vi.spyOn(voice, "connect");
    FakeRoom.instances[0].emit("disconnected", 3);

    expect(connect.mock.calls.map(([ch]) => ch.id)).toEqual(["a"]);
  });

  test("the disconnect ring keeps the last twenty", async () => {
    const globals = windowGlobals();
    warnLines();
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    for (let reason = 0; reason < 25; reason++) {
      FakeRoom.instances[0].emit("disconnected", reason);
    }

    const ring = globals.__stoatDisconnects ?? [];
    expect(ring).toHaveLength(20);
    expect(ring.map((entry) => entry.reason)).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i + 5)),
    );
  });

  test("toggling deafen traces it, reports and blips", async () => {
    const globals = windowGlobals();
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });
    await joinAndSettle(voice, channel("a"));
    vi.useFakeTimers();

    const held: (() => void)[] = [];
    globals.__stoatSound = (fn) => {
      held.push(fn);
    };
    const pushed: { kind: string; data?: Record<string, unknown> }[] = [];
    globals.__stoatTrace = (kind, data) => {
      pushed.push({ kind, data });
    };
    const reports: number[] = [];
    globals.__stoatReportDeafen = (kind) => {
      reports.push(kind);
    };
    const uploads: string[] = [];
    globals.__stoatTraceUpload = (reason) => {
      uploads.push(reason);
    };

    await voice.toggleDeafen();

    expect(pushed).toEqual([
      { kind: "toggle:deafen", data: { deafen: true, micOn: true } },
    ]);
    await vi.advanceTimersByTimeAsync(600);
    expect(reports).toEqual([3]);
    expect(uploads).toEqual(["toggle"]);
    expect(sounds).toEqual([]);
    held[0]();
    expect(sounds).toEqual(["deafen"]);
  });

  test("toggling mute traces it and blips", async () => {
    const globals = windowGlobals();
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });
    await joinAndSettle(voice, channel("a"));
    vi.useFakeTimers();

    const held: (() => void)[] = [];
    globals.__stoatSound = (fn) => {
      held.push(fn);
    };
    const pushed: { kind: string; data?: Record<string, unknown> }[] = [];
    globals.__stoatTrace = (kind, data) => {
      pushed.push({ kind, data });
    };

    await voice.toggleMute();

    expect(pushed).toEqual([{ kind: "toggle:mute", data: { micOn: false } }]);
    expect(sounds).toEqual([]);
    held[0]();
    expect(sounds).toEqual(["mute"]);
  });

  test("push to talk reports on the press and on the release", async () => {
    const globals = windowGlobals();
    const reports: number[] = [];
    globals.__stoatReportDeafen = (kind) => {
      reports.push(kind);
    };
    const voice = createVoice({
      inputMode: "push_to_talk",
      pushToTalkReleaseDelay: 200,
    });
    await joinAndSettle(voice, channel("a"));
    vi.useFakeTimers();

    voice.setPushToTalk(true);
    await vi.advanceTimersByTimeAsync(50);
    voice.setPushToTalk(false);
    await vi.advanceTimersByTimeAsync(250);

    expect(reports).toEqual([3, 3]);
  });

  test("push to mute reports on the hold", async () => {
    const globals = windowGlobals();
    const reports: number[] = [];
    globals.__stoatReportDeafen = (kind) => {
      reports.push(kind);
    };
    const voice = createVoice();
    await joinAndSettle(voice, channel("a"));
    vi.useFakeTimers();

    voice.setPushToMute(true);
    await vi.advanceTimersByTimeAsync(50);

    expect(reports).toEqual([3]);
  });

  /**
   * Seed the four markers a user leave clears. The join is settled first, so the
   * `disconnect()` connect() runs internally cannot clear them for free
   */
  const seedMarkers = () => {
    session.store.setItem("stoat-voice-rejoin", "1");
    session.store.setItem("stoat-voice-rejoin-nav", "1");
    local.store.setItem("stoat-voice-rejoin-persist", "1");
    local.store.setItem("stoat-screen-resume", "1");
  };

  test("a user leave clears the markers and bumps the counters", async () => {
    const globals = windowGlobals();
    const idle = vi.fn();
    globals.__stoatNoiseIdle = idle;
    const callLock = vi.fn();
    globals.__stoatCallLockRelease = callLock;
    const pillHide = vi.fn();
    globals.__stoatRejoinPillHide = pillHide;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    seedMarkers();
    // seeded after the join, whose own internal disconnect() has already bumped
    // both counters
    globals.__stoatCallGen = 1;
    globals.__stoatConnectRetry = 2;
    voice.disconnect();

    expect(globals.__stoatCallGen).toBe(2);
    expect(idle).toHaveBeenCalled();
    expect(callLock).toHaveBeenCalled();
    expect(pillHide).toHaveBeenCalled();
    expect(globals.__stoatConnectRetry).toBe(3);
    expect(session.items.size).toBe(0);
    expect(local.items.size).toBe(0);
  });

  test("an internal disconnect keeps the markers", async () => {
    const globals = windowGlobals();
    globals.__stoatInternalRtc = 1;
    const callLock = vi.fn();
    globals.__stoatCallLockRelease = callLock;
    const pillHide = vi.fn();
    globals.__stoatRejoinPillHide = pillHide;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    seedMarkers();
    voice.disconnect();

    expect(globals.__stoatCallGen).toBe(2);
    expect(callLock).not.toHaveBeenCalled();
    expect(pillHide).not.toHaveBeenCalled();
    expect(session.items.size).toBe(2);
    expect(local.items.size).toBe(2);
  });

  test("a page leave keeps the screen-resume marker", async () => {
    const globals = windowGlobals();
    globals.__stoatPageLeaving = true;
    const shareResumeClear = vi.fn();
    globals.__stoatShareResumeClear = shareResumeClear;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    seedMarkers();
    voice.disconnect();

    expect(shareResumeClear).not.toHaveBeenCalled();
    expect(local.items.has("stoat-screen-resume")).toBe(true);
  });

  test("the share-resume clear wins over the store", async () => {
    const globals = windowGlobals();
    const shareResumeClear = vi.fn();
    globals.__stoatShareResumeClear = shareResumeClear;
    const voice = createVoice();

    await joinAndSettle(voice, channel("a"));
    seedMarkers();
    voice.disconnect();

    expect(shareResumeClear).toHaveBeenCalled();
    expect(local.items.has("stoat-screen-resume")).toBe(true);
  });

  test("a channel switch does not play the leave sound", async () => {
    const globals = windowGlobals();
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });

    await joinAndSettle(voice, channel("a"));
    globals.__stoatSwitching = 1;
    voice.disconnect();

    expect(sounds).toEqual([]);
  });

  test("leaving the call plays the leave sound", async () => {
    windowGlobals();
    const sounds: string[] = [];
    const voice = createVoice({}, { playSound: (name) => sounds.push(name) });

    await joinAndSettle(voice, channel("a"));
    voice.disconnect();

    expect(sounds).toEqual(["userLeaveVoice"]);
  });
});
