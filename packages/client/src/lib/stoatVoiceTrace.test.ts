/**
 * @vitest-environment jsdom
 *
 * The trace ring against injected globals, session and local storage, an injected
 * fetch, console and clipboard: the entry shape, the 400-entry ring cap, the
 * 250 ms debounce that writes the last 300 entries back, the snapshot the three
 * readers return, the upload payload and its session token, and the disposal of a
 * pending flush.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";
import type { StoatTraceRequestInit, StoatVoiceTrace } from "./stoatVoiceTrace";
import { createStoatVoiceTrace } from "./stoatVoiceTrace";

const TRACE_KEY = "stoat-vt";
const UPLOAD_PATH = "/voice-admin/client-trace";

type FakeStorage = ReturnType<typeof store>;

/** The controller the readers pull a call off the window */
const rtc = (
  over: Partial<NonNullable<StoatVoiceAdminGlobals["__stoatRtc"]>> = {},
) => ({
  channel: () => ({ id: "abc" }),
  state: () => "CONNECTED",
  deafen: () => true,
  microphone: () => false,
  layout: () => "sidebar",
  ...over,
});

/** A key/value store that remembers what it was given */
const store = (initial: string | null = null): StoatVoiceAdminStorage => {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};

/** The posted upload */
interface Posted {
  url: string;
  init: StoatTraceRequestInit;
}

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  session: FakeStorage;
  local: FakeStorage;
  trace: StoatVoiceTrace;
  posted: Posted[];
  logged: string[];
  copied: string[];
}

/** The session, local storage and globals the harness was built over */
interface HarnessParts {
  session?: FakeStorage;
  local?: FakeStorage;
  globals?: StoatVoiceAdminGlobals;
  build?: () => string | null;
}

/** A trace over injected doubles, with the ring and the storage it was given */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const globals: StoatVoiceAdminGlobals = parts.globals ?? {};
  const session = parts.session ?? store();
  const local = parts.local ?? store();
  const posted: Posted[] = [];
  const logged: string[] = [];
  const copied: string[] = [];

  const trace = createStoatVoiceTrace({
    globals: () => globals,
    session,
    local,
    fetch: (url, init) => {
      posted.push({ url, init });
      return Promise.resolve({ ok: true });
    },
    log: (text) => logged.push(text),
    clipboard: {
      writeText: (text) => {
        copied.push(text);
        return Promise.resolve();
      },
    },
    href: () => "https://stoat.chat/app",
    userAgent: () => "test ua",
    build: parts.build ?? (() => "stamp"),
    now: () => 1000,
  });

  return { globals, session, local, trace, posted, logged, copied };
};

/** A storage holding `count` entries */
const persistedRing = (count: number): string =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      t: 1000,
      iso: new Date(1000).toISOString(),
      kind: `old${i}`,
    })),
  );

describe("the trace ring", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("an entry carries the time, the iso and whatever the caller passed", () => {
    const { globals, trace } = createHarness();

    trace.push("toggle:deafen", { value: true });

    expect(globals.__stoatVT).toEqual([
      {
        t: 1000,
        iso: new Date(1000).toISOString(),
        kind: "toggle:deafen",
        value: true,
      },
    ]);
  });

  test("the ring holds 400 entries and drops the oldest", () => {
    const { globals, trace } = createHarness();

    for (let i = 0; i < 450; i++) trace.push(`n${i}`);

    expect(globals.__stoatVT).toHaveLength(400);
    expect(trace.entries()[0].kind).toBe("n50");
    expect(trace.entries().at(-1)?.kind).toBe("n449");
  });

  test("entries(limit) reads the tail", () => {
    const { trace } = createHarness();
    trace.push("a");
    trace.push("b");
    trace.push("c");

    expect(trace.entries(2).map((e) => e.kind)).toEqual(["b", "c"]);
  });

  test("the flush is debounced and writes the last 300 entries back", async () => {
    const { globals, session, trace } = createHarness();

    for (let i = 0; i < 350; i++) trace.push(`n${i}`);
    expect(globals.__stoatVTPending).toBe(true);
    expect(session.getItem(TRACE_KEY)).toBeNull();

    await vi.advanceTimersByTimeAsync(250);

    expect(globals.__stoatVTPending).toBe(false);
    const written = JSON.parse(session.getItem(TRACE_KEY) ?? "[]");
    expect(written).toHaveLength(300);
    expect(written[0].kind).toBe("n50");
  });

  test("a push inside the window does not arm a second flush", async () => {
    const { session, trace } = createHarness();

    trace.push("a");
    await vi.advanceTimersByTimeAsync(100);
    trace.push("b");
    await vi.advanceTimersByTimeAsync(100);

    expect(session.getItem(TRACE_KEY)).toBeNull();
    await vi.advanceTimersByTimeAsync(150);

    const written = JSON.parse(session.getItem(TRACE_KEY) ?? "[]");
    expect(written.map((e: { kind: string }) => e.kind)).toEqual(["a", "b"]);
  });

  test("a full storage is survived", async () => {
    const { globals, trace } = createHarness({
      session: {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
        removeItem: () => undefined,
      },
    });

    expect(() => trace.push("a")).not.toThrow();
    await vi.advanceTimersByTimeAsync(250);
    expect(globals.__stoatVTPending).toBe(false);
  });

  test("dispose clears the pending flush", async () => {
    const { session, trace } = createHarness();

    trace.push("a");
    trace.dispose();
    await vi.advanceTimersByTimeAsync(1000);

    expect(session.getItem(TRACE_KEY)).toBeNull();
  });
});

describe("hydrate and clear", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("hydrate reads the persisted ring back, capped at 300", () => {
    const session = store(persistedRing(350));
    const { globals, trace } = createHarness({ session });

    trace.hydrate();

    expect(globals.__stoatVT).toHaveLength(300);
    expect(globals.__stoatVT?.[0].kind).toBe("old50");
  });

  test("hydrate drops a corrupt ring", () => {
    const session = store("not json");
    const { globals, trace } = createHarness({ session });

    expect(() => trace.hydrate()).not.toThrow();
    expect(globals.__stoatVT).toBeUndefined();
  });

  test("clear drops the ring and the persisted copy", async () => {
    const { globals, session, trace } = createHarness();
    trace.push("a");
    await vi.advanceTimersByTimeAsync(250);
    expect(session.getItem(TRACE_KEY)).not.toBeNull();

    trace.clear();

    expect(globals.__stoatVT).toEqual([]);
    expect(session.getItem(TRACE_KEY)).toBeNull();
  });
});

describe("the snapshot", () => {
  test("it carries the build, the page, the call and the ring", () => {
    const { trace } = createHarness({
      globals: { __stoatRtc: rtc() },
    });
    trace.push("boot");

    const snapshot = trace.voiceTrace();

    expect(snapshot).toEqual({
      at: new Date(1000).toISOString(),
      build: "stamp",
      href: "https://stoat.chat/app",
      ua: "test ua",
      call: {
        channel: "abc",
        state: "CONNECTED",
        deafen: true,
        mic: false,
        layout: "sidebar",
      },
      entries: [
        {
          t: 1000,
          iso: new Date(1000).toISOString(),
          kind: "boot",
        },
      ],
    });
  });

  test("it reads the legacy _id field", () => {
    const { trace } = createHarness({
      globals: { __stoatRtc: rtc({ channel: () => ({ _id: "xyz" }) }) },
    });

    expect(trace.voiceTrace().call?.channel).toBe("xyz");
  });

  test("it reports no call without the controller", () => {
    const { trace } = createHarness();

    const snapshot = trace.voiceTrace();

    expect(snapshot.call).toBeNull();
    expect(snapshot.entries).toEqual([]);
  });

  test("it limits the entries it reads", () => {
    const { trace } = createHarness();
    trace.push("a");
    trace.push("b");
    trace.push("c");

    expect(trace.voiceTrace(2).entries).toHaveLength(2);
  });

  test("it falls back to the error when the reader throws", () => {
    const { trace } = createHarness({
      globals: {
        __stoatRtc: {
          get channel(): never {
            throw new Error("boom");
          },
        },
      },
    });

    expect(trace.voiceTrace()).toEqual({ error: "Error: boom" });
  });

  test("the dump prints, copies and returns the snapshot", () => {
    const { trace, logged, copied } = createHarness();
    trace.push("boot");

    const dumped = trace.dump();

    expect(logged).toHaveLength(1);
    expect(logged[0]).toBe(dumped);
    expect(copied).toEqual([dumped]);
    expect(JSON.parse(dumped)).toMatchObject({ build: "stamp" });
  });
});

describe("the upload", () => {
  test("it posts the ring with the session token", () => {
    const { posted, trace } = createHarness({
      globals: {
        __stoatRtc: rtc(),
      },
      local: store(JSON.stringify({ session: { token: "tok" } })),
    });
    for (let i = 0; i < 200; i++) trace.push(`n${i}`);

    trace.upload("boot");

    expect(posted).toHaveLength(1);
    expect(posted[0].url).toBe(UPLOAD_PATH);
    expect(posted[0].init.method).toBe("POST");
    expect(posted[0].init.headers["X-Session-Token"]).toBe("tok");
    expect(posted[0].init.headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(posted[0].init.body ?? "{}");
    expect(body.reason).toBe("boot");
    expect(body.build).toBe("stamp");
    expect(body.call).toEqual({
      channel: "abc",
      state: "CONNECTED",
      deafen: true,
      mic: false,
    });
    expect(body.entries).toHaveLength(120);
  });

  test("it posts nothing without a channel", () => {
    const { posted, trace } = createHarness({
      local: store(JSON.stringify({ session: { token: "tok" } })),
    });

    trace.upload("boot");

    expect(posted).toHaveLength(0);
  });

  test("an empty session token still posts", () => {
    const { posted, trace } = createHarness({
      globals: { __stoatRtc: rtc() },
      local: store(null),
    });

    trace.upload("boot");

    expect(posted[0].init.headers["X-Session-Token"]).toBe("");
  });

  test("a failed upload is swallowed", () => {
    const { globals } = createHarness({
      globals: { __stoatRtc: rtc() },
      local: store(JSON.stringify({ session: { token: "tok" } })),
    });
    const failing = createStoatVoiceTrace({
      globals: () => globals,
      local: store(JSON.stringify({ session: { token: "tok" } })),
      fetch: () => Promise.reject(new Error("offline")),
      log: () => undefined,
      clipboard: null,
      href: () => "",
      userAgent: () => "",
      build: () => null,
      now: () => 1000,
    });

    expect(() => failing.upload("boot")).not.toThrow();
  });
});
