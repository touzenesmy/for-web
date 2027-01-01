/**
 * The reload-rejoin markers against injected stores, route, clock, roster and shell:
 * the session record a live call stamps every 20 s, the persistent record and the
 * server it resolves from the roster or the route, the clean-exit marker the one-shot
 * read and `markCleanExit()` write, the navigation record the update rejoin remembers,
 * and the relaunch info the shell answers once per document.
 */

import { describe, expect, test } from "vitest";
import type { StoatRejoinMarkers } from "./stoatRejoinMarkers";
import { createStoatRejoinMarkers } from "./stoatRejoinMarkers";
import type {
  StoatNativeView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";

/** Where the reload marker lives */
const REJOIN_KEY = "stoat-voice-rejoin";

/** Where the persistent record lives */
const PERSIST_KEY = "stoat-voice-rejoin-persist";

/** Where the navigation record lives */
const NAV_KEY = "stoat-voice-rejoin-nav";

/** Where the clean-exit marker lives */
const CLEAN_EXIT_KEY = "stoat-voice-clean-exit";

/** Where the auth token lives */
const AUTH_KEY = "auth";

/** How long a persistent record is honoured, ms */
const TTL = 600000;

/** The clock every timestamp measures against */
const START = 1000000;

/** The route the channel-page check reads */
const ROUTE = "/channel/ch1";

/** A store over a plain map */
const createStore = (items: Map<string, string>): StoatVoiceAdminStorage => ({
  getItem: (key) => items.get(key) ?? null,
  setItem: (key, value) => {
    items.set(key, value);
  },
  removeItem: (key) => {
    items.delete(key);
  },
});

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  markers: StoatRejoinMarkers;
  session: Map<string, string>;
  local: Map<string, string>;
  calls: { inCall: boolean; connecting: boolean; channel: string | null };
  setRoute(route: string): void;
  setNow(now: number): void;
}

/** The markers over injected doubles */
const createHarness = (
  parts: {
    inCall?: boolean;
    connecting?: boolean;
    channel?: string | null;
    route?: string;
    now?: number;
    auth?: unknown;
    sessionSeed?: Record<string, string>;
    localSeed?: Record<string, string>;
    roster?: Record<string, unknown>;
    native?: StoatNativeView | null;
  } = {},
): Harness => {
  const sessionItems = new Map<string, string>(
    Object.entries(parts.sessionSeed ?? {}),
  );
  const localItems = new Map<string, string>(
    Object.entries(parts.localSeed ?? {}),
  );
  if (parts.auth !== undefined) {
    localItems.set(
      AUTH_KEY,
      JSON.stringify({ session: { userId: parts.auth } }),
    );
  }
  const roster = parts.roster ?? {};
  let route = parts.route ?? ROUTE;
  let clock = parts.now ?? START;
  const calls = {
    inCall: parts.inCall ?? false,
    connecting: parts.connecting ?? false,
    channel: parts.channel ?? null,
  };
  const globals: StoatVoiceAdminGlobals = {};
  if (parts.roster) {
    globals.__stoatState = { channels: { get: (cid: string) => roster[cid] } };
  }
  if (parts.native !== undefined) globals.native = parts.native;

  const markers = createStoatRejoinMarkers({
    globals: () => globals,
    session: createStore(sessionItems),
    local: createStore(localItems),
    pathname: () => route,
    now: () => clock,
    inCall: () => calls.inCall,
    connecting: () => calls.connecting,
    channelId: () => calls.channel,
  });

  return {
    globals,
    markers,
    session: sessionItems,
    local: localItems,
    calls,
    setRoute: (next) => {
      route = next;
    },
    setNow: (next) => {
      clock = next;
    },
  };
};

/** The session record the store holds, or null */
const sessionRecord = (h: Harness): unknown =>
  JSON.parse(h.session.get(REJOIN_KEY) ?? "null");

/** The persistent record the store holds, or null */
const persistRecord = (h: Harness): unknown =>
  JSON.parse(h.local.get(PERSIST_KEY) ?? "null");

describe("the session record", () => {
  test("a live call stamps the channel and the clock", () => {
    const h = createHarness({ inCall: true, channel: "ch1" });

    h.markers.stamp();

    expect(sessionRecord(h)).toEqual({ channel: "ch1", at: START });
  });

  test("an idle call does not stamp", () => {
    const h = createHarness();

    h.markers.stamp();

    expect(h.session.has(REJOIN_KEY)).toBe(false);
  });

  test("force stamps an idle call", () => {
    const h = createHarness();

    h.markers.stamp("ch5", true);

    expect(sessionRecord(h)).toEqual({ channel: "ch5", at: START });
  });

  test("the channel object's own id", () => {
    const h = createHarness({ inCall: true });

    h.markers.stamp({ id: "ch7" });

    expect(sessionRecord(h)).toEqual({ channel: "ch7", at: START });
  });

  test("the channel object's store id", () => {
    const h = createHarness({ inCall: true });

    h.markers.stamp({ _id: "ch8" });

    expect(sessionRecord(h)).toEqual({ channel: "ch8", at: START });
  });

  test("no channel falls back to the controller", () => {
    const h = createHarness({ inCall: true, channel: "ch9" });

    h.markers.stamp();

    expect(sessionRecord(h)).toEqual({ channel: "ch9", at: START });
  });

  test("neither a channel nor a controller writes nothing", () => {
    const h = createHarness({ inCall: true });

    h.markers.stamp();

    expect(h.session.has(REJOIN_KEY)).toBe(false);
  });

  test("a stamp clears a stale clean-exit flag", () => {
    const h = createHarness({
      inCall: true,
      localSeed: { [CLEAN_EXIT_KEY]: "123" },
    });

    h.markers.stamp();

    expect(h.local.has(CLEAN_EXIT_KEY)).toBe(false);
  });

  test("stampRejoin() stamps whatever channel was handed over", () => {
    const h = createHarness();

    h.markers.stampRejoin("ch5");

    expect(sessionRecord(h)).toEqual({ channel: "ch5", at: START });
  });
});

describe("the persistent record", () => {
  test("the roster's server is stamped into it", () => {
    const h = createHarness({
      inCall: true,
      channel: "ch1",
      roster: { ch1: { serverId: "srv1" } },
    });

    h.markers.stamp();

    expect(persistRecord(h)).toEqual({
      channel: "ch1",
      server: "srv1",
      at: START,
    });
  });

  test("the signed-in user travels with it", () => {
    const h = createHarness({
      inCall: true,
      channel: "ch1",
      auth: "u1",
      roster: { ch1: { serverId: "srv1" } },
    });

    h.markers.stamp();

    expect(persistRecord(h)).toEqual({
      channel: "ch1",
      server: "srv1",
      at: START,
      user: "u1",
    });
  });

  test("the route's server is stamped into it", () => {
    const h = createHarness({
      inCall: true,
      channel: "ch1",
      route: "/server/srv2/channel/ch1",
    });

    h.markers.stamp();

    expect(persistRecord(h)).toEqual({
      channel: "ch1",
      server: "srv2",
      at: START,
    });
  });

  test("a channel with no server writes no record", () => {
    const h = createHarness({ inCall: true, channel: "ch1" });

    h.markers.stamp();

    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });
});

describe("cleanExitFresh()", () => {
  test("no marker is not fresh", () => {
    const h = createHarness();

    expect(h.markers.cleanExitFresh()).toBe(false);
  });

  test("a marker read at construction is fresh, and dropped", () => {
    const h = createHarness({
      localSeed: { [CLEAN_EXIT_KEY]: String(START) },
    });

    expect(h.markers.cleanExitFresh()).toBe(true);
    expect(h.local.has(CLEAN_EXIT_KEY)).toBe(false);
  });

  test("a marker at the TTL edge is fresh", () => {
    const h = createHarness({
      localSeed: { [CLEAN_EXIT_KEY]: String(START - TTL) },
    });

    expect(h.markers.cleanExitFresh()).toBe(true);
  });

  test("a marker older than the TTL is stale", () => {
    const h = createHarness({
      localSeed: { [CLEAN_EXIT_KEY]: String(START - TTL - 1) },
    });

    expect(h.markers.cleanExitFresh()).toBe(false);
  });

  test("a marker from the future is stale", () => {
    const h = createHarness({
      localSeed: { [CLEAN_EXIT_KEY]: String(START + 1) },
    });

    expect(h.markers.cleanExitFresh()).toBe(false);
  });
});

describe("markCleanExit()", () => {
  test("a live call records it", () => {
    const h = createHarness({ inCall: true });

    h.markers.markCleanExit(false);

    expect(h.local.get(CLEAN_EXIT_KEY)).toBe(String(START));
  });

  test("a connecting call records it", () => {
    const h = createHarness({ connecting: true });

    h.markers.markCleanExit(false);

    expect(h.local.get(CLEAN_EXIT_KEY)).toBe(String(START));
  });

  test("the ladder's intent records it while idle", () => {
    const h = createHarness();

    h.markers.markCleanExit(true);

    expect(h.local.get(CLEAN_EXIT_KEY)).toBe(String(START));
  });

  test("an idle call with no intent records nothing", () => {
    const h = createHarness();

    h.markers.markCleanExit(false);

    expect(h.local.has(CLEAN_EXIT_KEY)).toBe(false);
  });
});

describe("clear()", () => {
  test("it drops all three records", () => {
    const h = createHarness({
      sessionSeed: { [REJOIN_KEY]: "{}", [NAV_KEY]: "{}" },
      localSeed: { [PERSIST_KEY]: "{}" },
    });

    h.markers.clear();

    expect(h.session.has(REJOIN_KEY)).toBe(false);
    expect(h.session.has(NAV_KEY)).toBe(false);
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });
});

describe("readPersist()", () => {
  test("a valid record reads back", () => {
    const h = createHarness({
      auth: "u1",
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START,
          user: "u1",
        }),
      },
    });

    expect(h.markers.readPersist()).toEqual({
      channel: "ch1",
      server: "srv1",
      at: START,
      user: "u1",
    });
  });

  test("the recorded user reads back", () => {
    const h = createHarness({
      auth: "u1",
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START,
          user: "u1",
        }),
      },
    });

    expect(h.markers.readPersist()?.user).toBe("u1");
  });

  test("no record is null", () => {
    const h = createHarness();

    expect(h.markers.readPersist()).toBeNull();
  });

  test("a stale record is dropped", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START - TTL - 1,
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("a future record is dropped", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START + 1,
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("a zero record is dropped", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: 0,
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("a non-finite record is dropped", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: "soon",
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("a wrong-account record is dropped", () => {
    const h = createHarness({
      auth: "u1",
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START,
          user: "u2",
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("an unparsed session returns null and keeps the record", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START,
          user: "u1",
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(true);
  });

  test("a record with no user is dropped for a signed-in user", () => {
    const h = createHarness({
      auth: "u1",
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({
          channel: "ch1",
          server: "srv1",
          at: START,
        }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("a record without a channel or server is dropped", () => {
    const h = createHarness({
      localSeed: {
        [PERSIST_KEY]: JSON.stringify({ server: "srv1", at: START }),
      },
    });

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.has(PERSIST_KEY)).toBe(false);
  });

  test("malformed JSON reads null and stays", () => {
    const h = createHarness();
    h.local.set(PERSIST_KEY, "not json");

    expect(h.markers.readPersist()).toBeNull();
    expect(h.local.get(PERSIST_KEY)).toBe("not json");
  });
});

describe("channelServerId()", () => {
  test("the roster's serverId", () => {
    const h = createHarness({ roster: { ch1: { serverId: "srv1" } } });

    expect(h.markers.channelServerId(null, "ch1")).toBe("srv1");
  });

  test("the roster's server_id", () => {
    const h = createHarness({ roster: { ch1: { server_id: "srv4" } } });

    expect(h.markers.channelServerId(null, "ch1")).toBe("srv4");
  });

  test("the roster's server object id", () => {
    const h = createHarness({ roster: { ch1: { server: { id: "srv5" } } } });

    expect(h.markers.channelServerId(null, "ch1")).toBe("srv5");
  });

  test("the roster's server object store id", () => {
    const h = createHarness({ roster: { ch1: { server: { _id: "srv6" } } } });

    expect(h.markers.channelServerId(null, "ch1")).toBe("srv6");
  });

  test("a server object with no id is null", () => {
    const h = createHarness({ roster: { ch1: { server: {} } } });

    expect(h.markers.channelServerId(null, "ch1")).toBeNull();
  });

  test("a passed channel beats the roster", () => {
    const h = createHarness({ roster: { ch1: { serverId: "srv1" } } });

    expect(h.markers.channelServerId({ serverId: "srv7" }, "ch1")).toBe("srv7");
  });

  test("the route's server", () => {
    const h = createHarness({ route: "/server/srv8/channel/ch1" });

    expect(h.markers.channelServerId(null, "ch1")).toBe("srv8");
  });

  test("an escaped route server is decoded", () => {
    const h = createHarness({ route: "/server/a%2Fb/channel/ch1" });

    expect(h.markers.channelServerId(null, "ch1")).toBe("a/b");
  });

  test("the route is only read on the channel page", () => {
    const h = createHarness({ route: "/server/srv8/channel/ch1" });

    expect(h.markers.channelServerId(null, "ch9")).toBeNull();
  });

  test("no server is null", () => {
    const h = createHarness();

    expect(h.markers.channelServerId(null, "ch1")).toBeNull();
  });
});

describe("onChannelRoute()", () => {
  test("the route carrying both says yes", () => {
    const h = createHarness({ route: "/server/srv1/channel/ch1" });

    expect(h.markers.onChannelRoute("ch1", "srv1")).toBe(true);
  });

  test("a route missing the server says no", () => {
    const h = createHarness({ route: "/server/srv9/channel/ch1" });

    expect(h.markers.onChannelRoute("ch1", "srv1")).toBe(false);
  });

  test("an escaped channel is decoded", () => {
    const h = createHarness({ route: "/server/srv1/channel/a%2Fb" });

    expect(h.markers.onChannelRoute("a/b", "srv1")).toBe(true);
  });
});

describe("hasReloadMarker()", () => {
  test("a record naming the route's channel says yes", () => {
    const h = createHarness({
      sessionSeed: {
        [REJOIN_KEY]: JSON.stringify({ channel: "ch1", at: START }),
      },
    });

    expect(h.markers.hasReloadMarker()).toBe(true);
  });

  test("a record naming another channel says no", () => {
    const h = createHarness({
      sessionSeed: {
        [REJOIN_KEY]: JSON.stringify({ channel: "ch9", at: START }),
      },
    });

    expect(h.markers.hasReloadMarker()).toBe(false);
  });

  test("no record says no", () => {
    const h = createHarness();

    expect(h.markers.hasReloadMarker()).toBe(false);
  });
});

describe("the navigation record", () => {
  test("writeNav() stores the route it navigated to", () => {
    const h = createHarness();

    h.markers.writeNav("ch1", "srv1");

    expect(h.markers.readNav()).toEqual({
      channel: "ch1",
      server: "srv1",
      at: START,
    });
  });

  test("no record is null", () => {
    const h = createHarness();

    expect(h.markers.readNav()).toBeNull();
  });

  test("clearNav() drops it", () => {
    const h = createHarness();
    h.markers.writeNav("ch1", "srv1");

    h.markers.clearNav();

    expect(h.markers.readNav()).toBeNull();
  });
});

describe("the signed-in user", () => {
  test("the auth session's userId", () => {
    const h = createHarness({ auth: "u1" });

    expect(h.markers.userId()).toBe("u1");
  });

  test("a non-string userId is null", () => {
    const h = createHarness({ auth: 42 });

    expect(h.markers.userId()).toBeNull();
  });

  test("no auth is null", () => {
    const h = createHarness();

    expect(h.markers.userId()).toBeNull();
  });
});

describe("the relaunch info", () => {
  test("no shell reports none", () => {
    const h = createHarness();

    expect(h.markers.hasRelaunchInfo()).toBe(false);
  });

  test("a shell without update reports none", () => {
    const h = createHarness({ native: {} });

    expect(h.markers.hasRelaunchInfo()).toBe(false);
  });

  test("the shell's relaunchInfo is asked once per document", async () => {
    let asked = 0;
    const info = { relaunchedForUpdate: true };
    const h = createHarness({
      native: {
        update: {
          relaunchInfo: () => {
            asked++;
            return info;
          },
        },
      },
    });

    expect(h.markers.hasRelaunchInfo()).toBe(true);
    const first = await h.markers.readRelaunchInfo();
    const second = await h.markers.readRelaunchInfo();

    expect(first).toEqual({ relaunchedForUpdate: true });
    expect(second).toBe(first);
    expect(asked).toBe(1);
  });

  test("a relaunchInfo that throws reads null", async () => {
    const h = createHarness({
      native: {
        update: {
          relaunchInfo: () => {
            throw new Error("no relaunch");
          },
        },
      },
    });

    expect(await h.markers.readRelaunchInfo()).toBeNull();
  });

  test("a relaunchInfo returning a string reads null", async () => {
    const h = createHarness({
      native: { update: { relaunchInfo: () => "yes" } },
    });

    expect(await h.markers.readRelaunchInfo()).toBeNull();
  });
});
