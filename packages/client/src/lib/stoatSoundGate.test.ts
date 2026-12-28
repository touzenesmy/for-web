/**
 * @vitest-environment jsdom
 *
 * The sound gate against injected globals, timers and clock: how long the mic is
 * held quiet, the filter stamp a DFN mic mark resets and leaves alone when the node
 * is already built, the publish permission read, the call-generation bail, the
 * filter settle a join waits for, the first-join flag it sets, and the disposal of a
 * sound still waiting out its budget.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatSoundGate } from "./stoatSoundGate";
import { createStoatSoundGate } from "./stoatSoundGate";
import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The mic's quiet hold, ms */
const MIC_QUIET_MS = 350;

/** How often a held sound is re-examined, ms */
const POLL_MS = 40;

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  gate: StoatSoundGate;
  /** Walk the fake timers; `now()` reads the mocked `Date`, so the deadlines move */
  advance: (ms: number) => void;
}

/** Where the fake clock starts, ms */
const START = 1000;

afterEach(() => {
  vi.useRealTimers();
});

/** A gate over an injected globals object, pinned to a fake clock */
const createHarness = (
  parts: { globals?: StoatVoiceAdminGlobals } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = parts.globals ?? {};

  vi.useFakeTimers();
  vi.setSystemTime(START);

  const gate = createStoatSoundGate({
    globals: () => globals,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
  });

  return {
    globals,
    gate,
    advance: (ms: number) => {
      vi.advanceTimersByTime(ms);
    },
  };
};

/** How many times a held sound ran */
const counter = (): { count: number } => ({ count: 0 });

describe("the mic hold", () => {
  test("a sound waits out the mic's quiet hold", () => {
    const { gate, advance } = createHarness();
    const sound = counter();

    gate.micBusy();
    gate.sound(() => {
      sound.count++;
    });
    expect(sound.count).toBe(0);

    advance(MIC_QUIET_MS);
    expect(sound.count).toBe(0);

    advance(MIC_QUIET_MS * 3);
    expect(sound.count).toBe(1);
  });

  test("a told sound waits its budget at most", () => {
    const { gate, advance } = createHarness();
    const sound = counter();

    gate.micBusy();
    gate.sound(() => {
      sound.count++;
    }, 100);
    expect(sound.count).toBe(0);

    advance(200);
    expect(sound.count).toBe(1);
  });

  test("a mic mark holds the blips too", () => {
    const { gate, advance } = createHarness();
    const sound = counter();

    expect(gate.micMark(true)).toBe(true);
    gate.sound(() => {
      sound.count++;
    });
    expect(sound.count).toBe(0);

    advance(MIC_QUIET_MS);
    expect(sound.count).toBe(0);

    advance(MIC_QUIET_MS * 3);
    expect(sound.count).toBe(1);
  });
});

describe("the filter stamp", () => {
  test("a DFN mic mark resets it when the node is not built", () => {
    const ready: boolean[] = [];
    const { globals, gate } = createHarness({
      globals: {
        __stoatVoiceSettings: { noiseSupression: "dfn" },
        __stoatNoiseReadyAt: 500,
        __stoatNoise: {
          isReadyFor: () => {
            ready.push(true);
            return false;
          },
        },
      },
    });

    gate.micMark(true);

    expect(globals.__stoatNoiseReadyAt).toBe(0);
    expect(ready).toHaveLength(1);
  });

  test("a DFN mic mark leaves it alone when the node is already built", () => {
    const { globals, gate } = createHarness({
      globals: {
        __stoatVoiceSettings: { noiseSupression: "dfn" },
        __stoatNoiseReadyAt: 500,
        __stoatNoise: { isReadyFor: () => true },
      },
    });

    gate.micMark(true);

    expect(globals.__stoatNoiseReadyAt).toBe(500);
  });

  test("a mic mark off only holds the blips", () => {
    const { globals, gate } = createHarness({
      globals: {
        __stoatVoiceSettings: { noiseSupression: "dfn" },
        __stoatNoiseReadyAt: 500,
        __stoatNoise: { isReadyFor: () => false },
      },
    });

    expect(gate.micMark(false)).toBe(false);
    expect(globals.__stoatNoiseReadyAt).toBe(500);
  });

  test("a non-DFN mic mark leaves it alone", () => {
    const { globals, gate } = createHarness({
      globals: {
        __stoatVoiceSettings: { noiseSupression: "rnnoise" },
        __stoatNoiseReadyAt: 500,
        __stoatNoise: { isReadyFor: () => false },
      },
    });

    gate.micMark(true);

    expect(globals.__stoatNoiseReadyAt).toBe(500);
  });
});

describe("the publish permission", () => {
  test("the server lets a member publish when the room is unknown", () => {
    const { gate } = createHarness();

    expect(gate.canPublish()).toBe(true);
  });

  test("the server lets a member publish when the participant is unknown", () => {
    const { gate } = createHarness({
      globals: { __stoatRtc: { room: () => ({}) } },
    });

    expect(gate.canPublish()).toBe(true);
  });

  test("the server denies a member the room says so", () => {
    const { gate } = createHarness({
      globals: {
        __stoatRtc: {
          room: () => ({
            localParticipant: { permissions: { canPublish: false } },
          }),
        },
      },
    });

    expect(gate.canPublish()).toBe(false);
  });

  test("a read that throws is survived", () => {
    const { gate } = createHarness({
      globals: {
        __stoatRtc: {
          get room(): never {
            throw new Error("boom");
          },
        },
      },
    });

    expect(gate.canPublish()).toBe(true);
  });
});

describe("a held sound", () => {
  test("it is dropped when the call moved on", () => {
    const { globals, gate, advance } = createHarness();
    const sound = counter();
    globals.__stoatCallGen = 1;

    gate.sound(() => {
      sound.count++;
    });
    globals.__stoatCallGen = 2;
    advance(2500 + POLL_MS * 4);

    expect(sound.count).toBe(0);
  });

  test("it waits out a build in flight, then plays", () => {
    const { globals, gate, advance } = createHarness();
    const sound = counter();
    let pending = 2;
    globals.__stoatVoiceSettings = { noiseSupression: "dfn" };
    globals.__stoatNoise = {
      pending: () => {
        pending--;
        return pending;
      },
      isReadyFor: () => true,
    };

    gate.joinSound(() => {
      sound.count++;
    });
    advance(POLL_MS);
    expect(sound.count).toBe(0);
    expect(pending).toBe(0);

    advance(9000);
    expect(sound.count).toBe(1);
  });

  test("a join sets the first-join flag", () => {
    const { globals, gate, advance } = createHarness();
    const sound = counter();

    gate.joinSound(() => {
      sound.count++;
    });
    expect(globals.__stoatFirstJoinDone).toBeUndefined();

    advance(2500);
    expect(globals.__stoatFirstJoinDone).toBeUndefined();
    expect(sound.count).toBe(0);

    advance(1200);
    expect(globals.__stoatFirstJoinDone).toBe(true);
    expect(sound.count).toBe(1);
  });

  test("a join waits for the filter to settle before it plays", () => {
    const { globals, gate, advance } = createHarness();
    const sound = counter();
    globals.__stoatNoiseReadyAt = 1000;

    gate.joinSound(() => {
      sound.count++;
    });
    advance(500);
    expect(sound.count).toBe(0);

    advance(600);
    expect(sound.count).toBe(1);
  });

  test("a sound that throws does not break the gate", () => {
    const { gate, advance } = createHarness();
    const sound = counter();

    gate.sound(() => {
      throw new Error("boom");
    });
    advance(POLL_MS);
    gate.sound(() => {
      sound.count++;
    });
    advance(POLL_MS);

    expect(sound.count).toBe(1);
  });

  test("a disposal drops the sounds still waiting", () => {
    const { gate, advance } = createHarness();
    const sound = counter();
    gate.micBusy();

    gate.sound(() => {
      sound.count++;
    });
    gate.dispose();
    advance(MIC_QUIET_MS * 3);

    expect(sound.count).toBe(0);
  });
});
