/**
 * @vitest-environment jsdom
 *
 * The roster resync against injected globals, timers, document, store and GET:
 * the shape of the pass and the `{error}` a non-ok status or a throw carries, the
 * two misses a ghost needs before it is dropped, the guild coverage the `servers`
 * field answers — a channel is only trimmed when its own guild is in it — the local
 * user the pass spares, the `connected` hook and the `visibilitychange` hook, the
 * 5-minute cadence, and what `dispose()` unwinds.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatRosterResync } from "./stoatRosterResync";
import { createStoatRosterResync } from "./stoatRosterResync";
import type { StoatVoiceAdminRequestInit } from "./stoatVoiceAdminCore";
import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** The ring entry a dropping pass writes */
const TRACE = "roster:resync";

/** The endpoint the roster is read from */
const STATE = "/voice-admin/state";

/** One channel the client's own store carries, with its voice roster */
interface RosterChannel {
  id?: string;
  _id?: string;
  serverId?: string;
  voiceParticipants: Map<string, unknown> | null;
}

/** A roster that refuses to let a ghost go */
class SealedRoster extends Map<string, unknown> {
  override delete(): boolean {
    throw new Error("boom");
  }
}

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

/** The auth `localStorage` carrying the token and the local identity */
const auth = (): StoatVoiceAdminStorage =>
  store(JSON.stringify({ session: { token: "tok", userId: "me" } }));

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }>;
  rooms: unknown[];
  servers: unknown;
  channels: RosterChannel[];
  binds: Array<[string, (...args: unknown[]) => void]>;
  traces: Array<[string, Record<string, unknown> | undefined]>;
  resync: StoatRosterResync;
}

/** A pass over injected doubles, with the interval and the two hooks armed */
const createHarness = (
  parts: {
    rooms?: unknown[];
    servers?: unknown;
    channels?: RosterChannel[];
    ok?: boolean;
    status?: number;
    body?: unknown;
    jsonThrows?: boolean;
    fetchThrows?: boolean;
    document?: Document | null;
  } = {},
): Harness => {
  const posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }> = [];
  const binds: Array<[string, (...args: unknown[]) => void]> = [];
  const traces: Array<[string, Record<string, unknown> | undefined]> = [];
  const rooms: unknown[] = parts.rooms ?? [];
  const servers: unknown = parts.servers ?? ["s1"];
  const channels: RosterChannel[] = parts.channels ?? [];

  vi.useFakeTimers();

  const globals: StoatVoiceAdminGlobals = {
    __stoatState: {
      channels: { toList: () => channels },
      on: (event, handler) => {
        binds.push([event, handler]);
      },
    },
    __stoatTrace: (kind, data) => {
      traces.push([kind, data]);
    },
  };

  const resync = createStoatRosterResync({
    globals: () => globals,
    timers: REAL_TIMERS,
    document: parts.document ?? null,
    local: auth(),
    fetch: (url, init) => {
      posts.push({ url, init });
      if (parts.fetchThrows) throw new Error("boom");
      const body = parts.body === undefined ? { rooms, servers } : parts.body;
      return Promise.resolve({
        ok: parts.ok ?? true,
        status: parts.status ?? 200,
        json: () =>
          parts.jsonThrows
            ? Promise.reject(new Error("boom"))
            : Promise.resolve(body),
      });
    },
  });

  return { globals, posts, rooms, servers, channels, binds, traces, resync };
};

/** The tab the visibility hook listens on */
const visible = (): void => {
  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the pass", () => {
  test("it reads the roster through the session token", async () => {
    const { posts, resync } = createHarness();

    await resync.resync();

    expect(posts).toEqual([
      {
        url: STATE,
        init: {
          method: "GET",
          headers: { "X-Session-Token": "tok" },
          body: undefined,
        },
      },
    ]);
  });

  test("a live participant is kept and nothing is traced", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
      rooms: [{ channel: "ch1", users: [{ id: "u1" }] }],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });

  test("a ghost survives one miss and is dropped on the second", async () => {
    const { channels, traces, rooms, resync } = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);

    rooms.push({ channel: "ch1" });

    expect(await resync.resync()).toEqual({ removed: 1 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(false);
    expect(traces).toEqual([[TRACE, { removed: 1 }]]);
  });

  test("the local user's own entry is never dropped", async () => {
    const { channels, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new Map([
            ["me", {}],
            ["u1", {}],
          ]),
        },
      ],
    });

    await resync.resync();
    await resync.resync();

    expect(channels[0].voiceParticipants?.has("me")).toBe(true);
    expect(channels[0].voiceParticipants?.has("u1")).toBe(false);
  });

  test("a participant in a second channel survives its own channel's", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new Map([
            ["u1", {}],
            ["u2", {}],
          ]),
        },
        { id: "ch2", serverId: "s1", voiceParticipants: new Map([["u3", {}]]) },
      ],
      rooms: [{ channel: "ch1", users: [{ id: "u1" }] }],
    });

    await resync.resync();
    expect(await resync.resync()).toEqual({ removed: 2 });

    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(channels[0].voiceParticipants?.has("u2")).toBe(false);
    expect(channels[1].voiceParticipants?.has("u3")).toBe(false);
    expect(traces).toEqual([[TRACE, { removed: 2 }]]);
  });

  test("a channel with no roster is skipped", async () => {
    const { channels, resync } = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map() },
        { id: "ch2", serverId: "s1", voiceParticipants: null },
      ],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels).toHaveLength(2);
  });
});

describe("the covered servers", () => {
  test("a channel whose guild the roster did not cover keeps its participants", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        {
          id: "ch2",
          serverId: "s2",
          voiceParticipants: new Map([["u1", {}]]),
        },
      ],
      rooms: [{ channel: "ch2" }],
      servers: ["s1"],
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });

  test("a channel with no serverId is never trimmed", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [{ id: "ch1", voiceParticipants: new Map([["u1", {}]]) }],
      rooms: [{ channel: "ch1" }],
      servers: ["s1"],
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });

  test("a payload with no servers field removes nothing, over two passes", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new Map([["u1", {}]]),
        },
      ],
      body: { rooms: [{ channel: "ch1" }] },
    });

    expect(await resync.resync()).toEqual({ removed: 0 });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });

  test("a servers field that is not an array removes nothing, over two passes", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new Map([["u1", {}]]),
        },
      ],
      rooms: [{ channel: "ch1" }],
      servers: "nope",
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });

  test("servers: [] trims nothing", async () => {
    const { channels, traces, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new Map([["u1", {}]]),
        },
      ],
      rooms: [{ channel: "ch1" }],
      servers: [],
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
    expect(traces).toEqual([]);
  });
});

describe("the reply", () => {
  test("a non-ok status carries the code", async () => {
    const { resync } = createHarness({ ok: false, status: 404 });

    expect(await resync.resync()).toEqual({ error: 404 });
  });

  test("a json() that throws carries the message", async () => {
    const { resync } = createHarness({ jsonThrows: true });

    expect(await resync.resync()).toEqual({ error: "Error: boom" });
  });

  test("a fetch that throws carries the message", async () => {
    const { resync } = createHarness({ fetchThrows: true });

    expect(await resync.resync()).toEqual({ error: "Error: boom" });
  });

  test("a body with no rooms array drops nothing", async () => {
    const missing = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
    });

    expect(await missing.resync.resync()).toEqual({ removed: 0 });

    const { resync } = createHarness({
      body: { rooms: "nope" },
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
  });

  test("rooms that are not objects are ignored", async () => {
    const { channels, resync } = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
      rooms: [null, 42, { channel: "ch1", users: [{ id: "u1" }] }],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
  });

  test("a user whose id is not a string is not live", async () => {
    const { channels, resync } = createHarness({
      channels: [
        { id: "ch1", serverId: "s1", voiceParticipants: new Map([["u1", {}]]) },
      ],
      rooms: [{ channel: "ch1", users: [{ id: 42 }, "u1", null] }],
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(true);
  });

  test("a channel with neither id nor _id still drops its ghost", async () => {
    const { channels, resync } = createHarness({
      channels: [{ serverId: "s1", voiceParticipants: new Map([["u1", {}]]) }],
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 1 });
    expect(channels[0].voiceParticipants?.has("u1")).toBe(false);
  });

  test("a roster that refuses to let the ghost go is not an error", async () => {
    const { traces, resync } = createHarness({
      channels: [
        {
          id: "ch1",
          serverId: "s1",
          voiceParticipants: new SealedRoster([["u1", {}]]),
        },
      ],
    });

    await resync.resync();

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(traces).toEqual([]);
  });
});

describe("the connected hook", () => {
  test("the client is asked for `connected`", () => {
    const { binds } = createHarness();

    expect(binds).toEqual([["connected", expect.any(Function)]]);
  });

  test("a client without `on()` is not an error", async () => {
    const posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }> = [];
    const resync = createStoatRosterResync({
      globals: () => ({ __stoatState: { channels: { toList: () => [] } } }),
      timers: REAL_TIMERS,
      fetch: (url, init) => {
        posts.push({ url, init });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ rooms: [], servers: ["s1"] }),
        });
      },
    });

    expect(await resync.resync()).toEqual({ removed: 0 });
    expect(posts).toHaveLength(1);
  });

  test("the pass runs 3 s after it", async () => {
    const { binds, posts } = createHarness();

    binds[0][1]();
    await vi.advanceTimersByTimeAsync(2999);
    expect(posts).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toHaveLength(1);
  });
});

describe("the visibility hook", () => {
  test("the pass runs 2 s after the tab becomes visible", async () => {
    visible();
    const { posts } = createHarness({ document: document });

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1999);
    expect(posts).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toHaveLength(1);
  });

  test("a hidden tab raises no pass", async () => {
    const { posts } = createHarness({ document: document });
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5000);

    expect(posts).toEqual([]);
  });
});

describe("the interval", () => {
  test("it runs one pass every 5 minutes", async () => {
    const { posts } = createHarness();

    await vi.advanceTimersByTimeAsync(299_999);
    expect(posts).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toHaveLength(1);
  });

  test("dispose() clears it, the hook timers and the listener", async () => {
    visible();
    const { binds, posts, resync } = createHarness({ document: document });

    binds[0][1]();
    document.dispatchEvent(new Event("visibilitychange"));
    resync.dispose();

    await vi.advanceTimersByTimeAsync(300_000);
    expect(posts).toEqual([]);
  });
});
