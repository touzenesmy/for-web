/**
 * The server-unmute republish watcher against injected globals and fake timers:
 * the edge the permission deny and its way back up leave behind, the four guards
 * the repair reads off the room and the controller, the ask it makes through
 * `syncMicrophone()` and the trace it carries, the 2 s interval, `dispose()`, and
 * the ask happening once rather than every tick.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatServerRepublish } from "./stoatServerRepublish";
import { createStoatServerRepublish } from "./stoatServerRepublish";
import type {
  StoatRtcRepublishView,
  StoatTracePush,
  StoatVoiceAdminGlobals,
} from "./stoatVoiceAdminGlobals";

/** The ring entry the ask carries */
const TRACE = "servermute:republish";

/** The room state a microphone may be published in */
const CONNECTED = "CONNECTED";

/** Everything the watcher reads out of the outside world, and what a test flips */
interface Conditions {
  allowed: boolean;
  wants: boolean;
  room: unknown;
  permission: boolean;
  transmitting: boolean;
  published: boolean;
}

/** A room that is connected, a member whose microphone is on, and nothing held */
const DEFAULTS: Conditions = {
  allowed: true,
  wants: true,
  room: CONNECTED,
  permission: true,
  transmitting: true,
  published: false,
};

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  flags: Conditions;
  traces: Array<[string, Record<string, unknown> | undefined]>;
  syncs: { at: number };
  republish: StoatServerRepublish;
}

/** A watcher over injected doubles, with the interval armed */
const createHarness = (
  parts: {
    flags?: Partial<Conditions>;
    ask?: boolean;
    trace?: StoatTracePush | null;
  } = {},
): Harness => {
  const flags: Conditions = { ...DEFAULTS, ...parts.flags };
  const traces: Array<[string, Record<string, unknown> | undefined]> = [];
  const syncs = { at: 0 };

  vi.useFakeTimers();

  const rtc: StoatRtcRepublishView = {
    state: () => flags.room,
    get speakingPermission() {
      return flags.permission;
    },
    transmitting: () => flags.transmitting,
    room: () => ({
      localParticipant: { isMicrophoneEnabled: flags.published },
    }),
    ...(parts.ask === false
      ? {}
      : {
          syncMicrophone: () => {
            syncs.at += 1;
          },
        }),
  };

  const globals: StoatVoiceAdminGlobals = {
    __stoatCanPublish: () => flags.allowed,
    __stoatVoice: { microphone: () => flags.wants },
    __stoatRtc: rtc,
  };

  globals.__stoatTrace =
    parts.trace === undefined
      ? (kind, data) => {
          traces.push([kind, data]);
        }
      : parts.trace;

  const republish = createStoatServerRepublish({
    globals: () => globals,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
  });

  return { globals, flags, traces, syncs, republish };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("the edge", () => {
  test("the way down raises nothing and the way back up asks", () => {
    const { flags, traces, syncs, republish } = createHarness();

    flags.allowed = false;
    republish.tick();
    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);

    flags.allowed = true;
    republish.tick();

    expect(traces).toEqual([[TRACE, {}]]);
    expect(syncs.at).toBe(1);
  });

  test("the way up without a way down asks through the guards", () => {
    const { traces, syncs, republish } = createHarness();

    republish.tick();

    expect(traces).toEqual([[TRACE, { repair: true }]]);
    expect(syncs.at).toBe(1);
  });

  test("the edge outranks the guards", () => {
    const { flags, traces, syncs, republish } = createHarness();

    flags.allowed = false;
    republish.tick();
    flags.allowed = true;
    flags.published = true;
    republish.tick();

    expect(traces).toEqual([[TRACE, {}]]);
    expect(syncs.at).toBe(1);
  });

  test("the edge survives a second denied tick", () => {
    const { flags, traces, syncs, republish } = createHarness();

    flags.allowed = false;
    republish.tick();
    republish.tick();
    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);

    flags.allowed = true;
    republish.tick();

    expect(traces).toEqual([[TRACE, {}]]);
    expect(syncs.at).toBe(1);
  });
});

describe("the repair guards", () => {
  test("a room that is not connected holds", () => {
    const { traces, syncs, republish } = createHarness({
      flags: { room: "IDLE" },
    });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);
  });

  test("the permission the member may not have holds", () => {
    const { traces, syncs, republish } = createHarness({
      flags: { permission: false },
    });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);
  });

  test("a microphone that does not transmit holds", () => {
    const { traces, syncs, republish } = createHarness({
      flags: { transmitting: false },
    });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);
  });

  test("a member who muted themselves holds", () => {
    const { traces, syncs, republish } = createHarness({
      flags: { wants: false },
    });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);
  });
});

describe("the ask", () => {
  test("a controller without `syncMicrophone()` holds", () => {
    const { traces, syncs, republish } = createHarness({ ask: false });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(0);
  });

  test("a trace that threw still asks", () => {
    const { traces, syncs, republish } = createHarness({
      trace: () => {
        throw new Error("boom");
      },
    });

    republish.tick();

    expect(traces).toEqual([]);
    expect(syncs.at).toBe(1);
  });
});

describe("the interval", () => {
  test("it runs one pass every 2 s", async () => {
    const { syncs } = createHarness();

    await vi.advanceTimersByTimeAsync(1999);
    expect(syncs.at).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(syncs.at).toBe(1);
  });

  test("dispose() clears it", async () => {
    const { syncs, republish } = createHarness();

    republish.dispose();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(syncs.at).toBe(0);
  });

  test("a tick that throws is swallowed", async () => {
    const { globals, syncs } = createHarness();

    globals.__stoatCanPublish = () => {
      throw new Error("boom");
    };

    await vi.advanceTimersByTimeAsync(2000);

    expect(syncs.at).toBe(0);
  });
});

describe("the ask happens once", () => {
  test("the room reporting the microphone live silences the repair", () => {
    const { flags, traces, syncs, republish } = createHarness();

    republish.tick();
    expect(traces).toEqual([[TRACE, { repair: true }]]);

    flags.published = true;
    republish.tick();
    republish.tick();

    expect(traces).toHaveLength(1);
    expect(syncs.at).toBe(1);
  });
});
