import { describe, expect, test } from "vitest";

import type { NoiseChainVoiceStore } from "@stoat/lib/noiseChain";
import type { StoatNoiseChainGateApi } from "@stoat/lib/stoatNoiseChain";

import type { State } from "..";

import { TypeVoice, Voice } from "./Voice";

describe("Voice store: joinOnDoubleClick", () => {
  const store = new Voice({} as State);

  test("is on by default", () => {
    expect(store.default().joinOnDoubleClick).toBe(true);
    expect(store.clean({}).joinOnDoubleClick).toBe(true);
  });

  test("keeps a stored boolean", () => {
    expect(store.clean({ joinOnDoubleClick: false }).joinOnDoubleClick).toBe(
      false,
    );
  });

  test("ignores values that are not booleans", () => {
    expect(
      store.clean({ joinOnDoubleClick: "false" as unknown as boolean })
        .joinOnDoubleClick,
    ).toBe(true);
  });
});

describe("Voice store: push to talk", () => {
  const store = new Voice({} as State);

  test("defaults to voice activity with a short release delay", () => {
    expect(store.clean({}).inputMode).toBe("voice_activity");
    expect(store.clean({}).pushToTalkReleaseDelay).toBe(200);
  });

  test("keeps valid values and drops bad ones", () => {
    expect(store.clean({ inputMode: "push_to_talk" }).inputMode).toBe(
      "push_to_talk",
    );
    expect(store.clean({ inputMode: "always" as never }).inputMode).toBe(
      "voice_activity",
    );
    expect(
      store.clean({ pushToTalkReleaseDelay: -5 }).pushToTalkReleaseDelay,
    ).toBe(200);
  });
});

describe("Voice store: soundboard volume", () => {
  const store = new Voice({} as State);

  test("is on by default", () => {
    expect(store.default().soundboardVolume).toBe(1);
    expect(store.clean({}).soundboardVolume).toBe(1);
  });

  test("keeps a stored number", () => {
    expect(store.clean({ soundboardVolume: 0.5 }).soundboardVolume).toBe(0.5);
  });

  test("clamps to the 0 to 2 range", () => {
    expect(store.clean({ soundboardVolume: -1 }).soundboardVolume).toBe(0);
    expect(store.clean({ soundboardVolume: 3 }).soundboardVolume).toBe(2);
  });

  test("ignores values that are not numbers", () => {
    expect(
      store.clean({ soundboardVolume: "1" as unknown as number })
        .soundboardVolume,
    ).toBe(1);
  });
});

describe("Voice store: soundboard mute", () => {
  const store = new Voice({} as State);

  test("is off by default", () => {
    expect(store.default().soundboardMuted).toBe(false);
    expect(store.clean({}).soundboardMuted).toBe(false);
  });

  test("keeps a stored boolean", () => {
    expect(store.clean({ soundboardMuted: true }).soundboardMuted).toBe(true);
  });

  test("ignores values that are not booleans", () => {
    expect(
      store.clean({ soundboardMuted: "true" as unknown as boolean })
        .soundboardMuted,
    ).toBe(false);
  });
});

describe("Voice store: soundboard accessors", () => {
  test("soundboard volume and mute round-trip through the store", () => {
    const stored: TypeVoice = new Voice({} as State).default();
    const store = new Voice({
      get: () => stored,
      set: (...args: unknown[]) => {
        const [path, value] = args.slice(2) as [keyof TypeVoice, unknown];
        stored[path] = value as never;
      },
    } as unknown as State);

    store.soundboardVolume = 0.5;
    expect(store.soundboardVolume).toBe(0.5);
    expect(stored.soundboardVolume).toBe(0.5);

    store.soundboardMuted = true;
    expect(store.soundboardMuted).toBe(true);
    expect(stored.soundboardMuted).toBe(true);
  });
});

describe("Voice store: noise suppression", () => {
  const store = new Voice({} as State);

  test("defaults to RNNoise", () => {
    expect(store.default().noiseSupression).toBe("enhanced");
    expect(store.clean({}).noiseSupression).toBe("enhanced");
  });

  test("keeps the dfn state", () => {
    expect(store.clean({ noiseSupression: "dfn" }).noiseSupression).toBe("dfn");
  });

  test("ignores an unknown state", () => {
    expect(
      store.clean({ noiseSupression: "deepfilter" as never }).noiseSupression,
    ).toBe("enhanced");
  });
});

describe("Voice store: input sensitivity", () => {
  const store = new Voice({} as State);

  test("defaults to -60 dB", () => {
    expect(store.default().inputSensitivityDb).toBe(-60);
    expect(store.clean({}).inputSensitivityDb).toBe(-60);
  });

  test("keeps a stored number", () => {
    expect(store.clean({ inputSensitivityDb: -40 }).inputSensitivityDb).toBe(
      -40,
    );
  });

  test("clamps to the -80 to -10 range", () => {
    expect(store.clean({ inputSensitivityDb: -120 }).inputSensitivityDb).toBe(
      -80,
    );
    expect(store.clean({ inputSensitivityDb: 0 }).inputSensitivityDb).toBe(-10);
  });

  test("ignores values that are not numbers", () => {
    expect(
      store.clean({ inputSensitivityDb: "-40" as unknown as number })
        .inputSensitivityDb,
    ).toBe(-60);
  });
});

describe("Voice store: gate hook", () => {
  /** A store whose settings live in `stored`, with the write path wired up */
  const storeOver = (stored: TypeVoice): Voice =>
    new Voice({
      get: () => stored,
      set: (...args: unknown[]) => {
        const [path, value] = args.slice(2) as [keyof TypeVoice, unknown];
        stored[path] = value as never;
      },
    } as unknown as State);

  /** The fake window the gate tests install */
  interface GateWindow {
    __stoatGate?: Partial<StoatNoiseChainGateApi>;
    __stoatVoiceStore?: NoiseChainVoiceStore | null;
    dispatchEvent(event: CustomEvent): boolean;
  }

  /**
   * Install a fake `window` for the duration of the body. The store reads it at
   * construction and on every gate write.
   */
  const withGateWindow = (
    run: (harness: {
      window: GateWindow;
      applied: unknown[];
      events: string[];
    }) => void,
  ): void => {
    const applied: unknown[] = [];
    const events: string[] = [];
    const gateWindow: GateWindow = {
      __stoatGate: {
        apply: (store?: unknown) => {
          applied.push(store ?? null);
          return { thresholdDb: -60, enabled: true, ptt: false };
        },
      },
      dispatchEvent: (event: CustomEvent) => {
        events.push(event.type);
        return true;
      },
    };

    const scope = globalThis as unknown as { window?: GateWindow };
    const previous = scope.window;
    scope.window = gateWindow;

    try {
      run({ window: gateWindow, applied, events });
    } finally {
      if (previous === undefined) delete scope.window;
      else scope.window = previous;
    }
  };

  test("the constructor registers the store", () => {
    withGateWindow(({ window: win }) => {
      const store = new Voice({} as State);
      expect(win.__stoatVoiceStore).toBe(store);
    });
  });

  test("the sensitivity setter applies the gate and dispatches the event", () => {
    withGateWindow(({ applied, events }) => {
      const store = storeOver(new Voice({} as State).default());

      store.inputSensitivityDb = -50;

      expect(store.inputSensitivityDb).toBe(-50);
      expect(applied).toHaveLength(1);
      expect(applied[0]).toBe(store);
      expect(events).toStrictEqual(["stoat-voice-gate-changed"]);
    });
  });

  test("the input mode setter re-applies the gate", () => {
    withGateWindow(({ applied, events }) => {
      const store = storeOver(new Voice({} as State).default());

      store.inputMode = "push_to_talk";

      expect(store.inputMode).toBe("push_to_talk");
      expect(applied).toHaveLength(1);
      expect(applied[0]).toBe(store);
      expect(events).toStrictEqual([]);
    });
  });

  test("writes without a window", () => {
    const store = storeOver(new Voice({} as State).default());

    store.inputSensitivityDb = -50;

    expect(store.inputSensitivityDb).toBe(-50);
  });
});
