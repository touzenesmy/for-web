/**
 * The stale self after a crash or a Task Manager kill against injected globals, timers,
 * markers, call lock, RTC state, pill, navigate, console and clock: the two bails, the
 * lock query, the prune and its traces, the reload, update and clean-exit gates, the
 * marker match, the navigation record, the wait's five exits, and the poll and boot.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoatCallLock } from "./stoatCallLock";
import type {
  StoatNavRecord,
  StoatPersistRecord,
  StoatRejoinMarkers,
  StoatRelaunchInfo,
} from "./stoatRejoinMarkers";
import type { StoatRejoinPill } from "./stoatRejoinPill";
import type { StoatRtcState } from "./stoatRtcState";
import type { StoatGhostChannelView, StoatSelfGhost } from "./stoatSelfGhost";
import { createStoatSelfGhost } from "./stoatSelfGhost";
import type {
  StoatTraceChannel,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimers,
  StoatVoiceParticipantView,
} from "./stoatVoiceAdminGlobals";

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** The signed-in user the roster carries */
const ME = "me";

/** The channel the roster carries and the marker names */
const CHANNEL_ID = "chan-abc";

/** The server the channel belongs to */
const SERVER = "srv";

/** The channel the ghost hands to the retry ladder */
const CHANNEL: StoatTraceChannel = { id: CHANNEL_ID };

/** The persistent record the ghost rejoins from */
const PERSIST: StoatPersistRecord = {
  channel: CHANNEL_ID,
  server: SERVER,
  at: 0,
  user: ME,
};

/** The doubles a test turns */
interface Flags {
  /** A call is live */
  inCall: boolean;
  /** A join is still being set up */
  connecting: boolean;
  /** The route carries the channel the markers check */
  onRoute: boolean;
  /** Another tab holds the call lock */
  busy: boolean;
  /** A reload marker names this route's channel */
  hasReloadMarker: boolean;
  /** The shell reports relaunch info */
  hasRelaunchInfo: boolean;
  /** What the shell reported for this launch */
  relaunch: StoatRelaunchInfo | null;
  /** A clean exit was recorded */
  cleanExit: boolean;
  /** The persistent record */
  persist: StoatPersistRecord | null;
  /** The navigation record */
  nav: StoatNavRecord | null;
  /** The signed-in user */
  userId: string | null;
  /** The shell still auto-reconnects */
  autoReconnect: boolean;
}

const DEFAULT_FLAGS: Flags = {
  inCall: false,
  connecting: false,
  onRoute: true,
  busy: false,
  hasReloadMarker: false,
  hasRelaunchInfo: false,
  relaunch: null,
  cleanExit: false,
  persist: PERSIST,
  nav: null,
  userId: ME,
  autoReconnect: true,
};

/** What the call lock double records */
interface LockRecorder {
  syncs: number;
  tabChecks: number;
  intent: boolean;
}

/** What the roster reads and writes are counted over */
interface Counters {
  rosterReads: number;
  lookups: number;
}

/** A channel carrying us in its voice roster, under either id spelling */
const ghostChannel = (
  id: string,
  server?: string,
  me: string | null = ME,
): StoatGhostChannelView => ({
  id,
  serverId: server,
  voiceParticipants: new Map<string, StoatVoiceParticipantView>(
    me === null ? [] : [[me, {}]],
  ),
});

interface HarnessOptions {
  flags?: Partial<Flags>;
  roster?: Record<string, unknown>;
  list?: unknown[] | null;
  /** Turned during the lock query, so a test can flip a flag mid-pass */
  onTabQuery?: (flags: Flags) => void;
}

interface Harness {
  flags: Flags;
  globals: StoatVoiceAdminGlobals;
  ghost: StoatSelfGhost;
  list: unknown[] | null;
  markers: string[];
  lock: LockRecorder;
  counts: Counters;
  pill: string[];
  logs: string[];
  warns: string[];
  navigations: string[];
  retries: { channel: StoatTraceChannel | null | undefined; reason: string }[];
  traces: string[];
}

/** A markers double that records every call, over the flags a test turns */
const createMarkers = (flags: Flags, calls: string[]): StoatRejoinMarkers => {
  const note = (name: string, ...args: unknown[]): void => {
    const shown = args.filter((arg) => arg !== undefined);
    calls.push(
      shown.length
        ? `${name}(${shown.map((arg) => String(arg)).join(", ")})`
        : `${name}()`,
    );
  };
  return {
    cleanExitFresh: () => {
      note("cleanExitFresh");
      return flags.cleanExit;
    },
    clear: () => {
      note("clear");
    },
    readPersist: () => {
      note("readPersist");
      return flags.persist;
    },
    stamp: (channel, force) => {
      note("stamp", channel, force);
    },
    stampRejoin: (channel) => {
      note("stampRejoin", channel);
    },
    markCleanExit: (intent) => {
      note("markCleanExit", intent);
    },
    channelServerId: (ch, id) => {
      note("channelServerId", id);
      return typeof ch?.serverId === "string" ? ch.serverId : null;
    },
    onChannelRoute: (id, server) => {
      note("onChannelRoute", id, server);
      return flags.onRoute;
    },
    hasReloadMarker: () => {
      note("hasReloadMarker");
      return flags.hasReloadMarker;
    },
    userId: () => {
      note("userId");
      return flags.userId;
    },
    readNav: () => {
      note("readNav");
      return flags.nav;
    },
    writeNav: (channel, server) => {
      note("writeNav", channel, server);
    },
    clearNav: () => {
      note("clearNav");
    },
    readReload: () => {
      note("readReload");
      return null;
    },
    clearReload: () => {
      note("clearReload");
    },
    hasRelaunchInfo: () => {
      note("hasRelaunchInfo");
      return flags.hasRelaunchInfo;
    },
    readRelaunchInfo: () => {
      note("readRelaunchInfo");
      return Promise.resolve(flags.relaunch);
    },
  };
};

/** The call lock double, recording the tab query and the sync after a rejoin */
const createLock = (
  flags: Flags,
  lock: LockRecorder,
  onTabQuery?: (flags: Flags) => void,
): StoatCallLock => ({
  sync: () => {
    lock.syncs++;
  },
  release: () => undefined,
  heldByAnotherTab: () => {
    lock.tabChecks++;
    onTabQuery?.(flags);
    return Promise.resolve(flags.busy);
  },
  setIntent: (on) => {
    lock.intent = on;
  },
  intent: () => lock.intent,
  dispose: () => undefined,
});

/** The RTC state readers */
const createRtcState = (flags: Flags): StoatRtcState => ({
  state: () => null,
  inCall: () => flags.inCall,
  connecting: () => flags.connecting,
  channelId: () => null,
  onChannelPage: (id) => (id ? flags.onRoute : true),
});

/** The pill, recording every text it is asked to put up */
const createPill = (pill: string[]): StoatRejoinPill => ({
  show: (text) => pill.push(`show:${text}`),
  hide: () => pill.push("hide"),
  flash: (text, ms) =>
    pill.push(ms === undefined ? `flash:${text}` : `flash:${text}:${ms}`),
  element: () => null,
  dispose: () => pill.push("dispose"),
});

const createHarness = (parts: HarnessOptions = {}): Harness => {
  const flags: Flags = { ...DEFAULT_FLAGS, ...parts.flags };
  const roster = parts.roster ?? { [CHANNEL_ID]: CHANNEL };
  const markers: string[] = [];
  const lock: LockRecorder = { syncs: 0, tabChecks: 0, intent: false };
  const counts: Counters = { rosterReads: 0, lookups: 0 };
  const pill: string[] = [];
  const logs: string[] = [];
  const warns: string[] = [];
  const navigations: string[] = [];
  const retries: Harness["retries"] = [];
  const traces: string[] = [];
  const list: unknown[] | null = parts.list ?? [
    ghostChannel(CHANNEL_ID, SERVER, ME),
  ];

  const globals: StoatVoiceAdminGlobals = {
    __stoatRtc: {},
    __stoatState: {
      channels: {
        get: (cid) => {
          counts.lookups++;
          return roster[cid];
        },
        toList: () => {
          counts.rosterReads++;
          return list ?? [];
        },
      },
    },
    __stoatTrace: (kind, data) => {
      traces.push(`${kind}|${JSON.stringify(data ?? {})}`);
    },
    __stoatConnectWithRetry: (channel, reason) => {
      retries.push({ channel, reason });
    },
  };

  const ghost = createStoatSelfGhost({
    globals: () => globals,
    timers: REAL_TIMERS,
    markers: createMarkers(flags, markers),
    lock: createLock(flags, lock, parts.onTabQuery),
    rtcState: createRtcState(flags),
    pill: createPill(pill),
    navigate: (url) => navigations.push(url),
    log: (text, detail) =>
      logs.push(detail === undefined ? text : `${text} ${String(detail)}`),
    warn: (text, detail) =>
      warns.push(detail === undefined ? text : `${text} ${String(detail)}`),
  });

  return {
    flags,
    globals,
    ghost,
    list,
    markers,
    lock,
    counts,
    pill,
    logs,
    warns,
    navigations,
    retries,
    traces,
  };
};

/** Let the microtasks the lock query and the relaunch info run */
const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the stale self pass", () => {
  test("a call in progress is not pruned", async () => {
    const h = createHarness({ flags: { inCall: true } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([]);
    expect(h.traces).toEqual([]);
    expect(h.counts.rosterReads).toBe(0);
  });

  test("a join still being set up is not pruned", async () => {
    const h = createHarness({ flags: { connecting: true } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([]);
    expect(h.counts.rosterReads).toBe(0);
  });

  test("another tab holding the lock stops the pass", async () => {
    const h = createHarness({ flags: { busy: true } });

    await h.ghost.handle();
    await settle();

    expect(h.lock.tabChecks).toBe(1);
    expect(h.markers).toEqual([]);
    expect(h.pill).toEqual([]);
    expect(h.navigations).toEqual([]);
  });

  test("a call that came back during the lock query is not pruned", async () => {
    const h = createHarness({
      onTabQuery: (flags) => {
        flags.inCall = true;
      },
    });

    await h.ghost.handle();
    await settle();

    expect(h.lock.tabChecks).toBe(1);
    expect(h.markers).toEqual([]);
    expect(h.counts.rosterReads).toBe(0);
  });

  test("no signed-in user is not pruned", async () => {
    const h = createHarness({ flags: { userId: null } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual(["userId()"]);
    expect(h.traces).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  test("a roster that does not carry us is left alone", async () => {
    const h = createHarness({
      list: [ghostChannel(CHANNEL_ID, SERVER, null)],
    });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual(["userId()"]);
    expect(h.logs).toEqual([]);
  });

  test("our own entry is pruned, traced and logged", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([
      "userId()",
      `channelServerId(${CHANNEL_ID})`,
      "hasReloadMarker()",
      "readRelaunchInfo()",
      "cleanExitFresh()",
      "readPersist()",
      `onChannelRoute(${CHANNEL_ID}, ${SERVER})`,
      "clearNav()",
    ]);
    expect(h.traces).toEqual([
      `ghost:self|${JSON.stringify({ channel: CHANNEL_ID, server: SERVER })}`,
    ]);
    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
    ]);
    expect(h.list?.[0]).toBeDefined();
    const vp = (h.list?.[0] as StoatGhostChannelView).voiceParticipants;
    expect(vp?.has(ME)).toBe(false);
  });

  test("the trace carries a null server", async () => {
    const h = createHarness({ list: [ghostChannel(CHANNEL_ID)] });

    await h.ghost.handle();
    await settle();

    expect(h.traces).toEqual([
      `ghost:self|${JSON.stringify({ channel: CHANNEL_ID, server: null })}`,
    ]);
  });

  test("a roster whose participants cannot be read is skipped", async () => {
    const h = createHarness({
      list: [{ id: CHANNEL_ID, voiceParticipants: null }],
    });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual(["userId()"]);
    expect(h.logs).toEqual([]);
  });

  test("a channel under the alternate id spelling is pruned", async () => {
    const h = createHarness({
      list: [
        {
          _id: CHANNEL_ID,
          voiceParticipants: new Map<string, unknown>([[ME, {}]]),
        },
      ],
    });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toContain(`channelServerId(${CHANNEL_ID})`);
    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
    ]);
  });

  test("a roster the delete cannot reach is survived", async () => {
    const vp = new Map<string, unknown>([[ME, {}]]);
    vp.delete = () => {
      throw new Error("a frozen roster");
    };
    const h = createHarness({
      list: [{ id: CHANNEL_ID, serverId: SERVER, voiceParticipants: vp }],
    });

    await h.ghost.handle();
    await settle();

    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
    ]);
    expect(h.markers).toContain(`channelServerId(${CHANNEL_ID})`);
  });

  test("auto-reconnect off prunes without rejoining", async () => {
    const h = createHarness();
    h.globals.__stoatAutoReconnect = false;

    await h.ghost.handle();
    await settle();

    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
    ]);
    expect(h.markers).toEqual(["userId()", `channelServerId(${CHANNEL_ID})`]);
    expect(h.pill).toEqual([]);
  });

  test("the reload marker owns the launch", async () => {
    const h = createHarness({ flags: { hasReloadMarker: true } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([
      "userId()",
      `channelServerId(${CHANNEL_ID})`,
      "hasReloadMarker()",
    ]);
  });

  test("the update relaunch owns it", async () => {
    const h = createHarness({
      flags: { relaunch: { relaunchedForUpdate: true } },
    });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([
      "userId()",
      `channelServerId(${CHANNEL_ID})`,
      "hasReloadMarker()",
      "readRelaunchInfo()",
    ]);
  });

  test("a clean exit prunes without rejoining", async () => {
    const h = createHarness({ flags: { cleanExit: true } });

    await h.ghost.handle();
    await settle();

    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
      "[stoat-voice-admin] clean exit: stale self ghost pruned; not rejoining",
    ]);
    expect(h.traces).toEqual([
      `ghost:self|${JSON.stringify({ channel: CHANNEL_ID, server: SERVER })}`,
      `ghost:clean-exit|${JSON.stringify({ channel: CHANNEL_ID, server: SERVER })}`,
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.markers).not.toContain(`onChannelRoute(${CHANNEL_ID}, ${SERVER})`);
  });

  test("no persistent record rejoins nothing", async () => {
    const h = createHarness({ flags: { persist: null } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toEqual([
      "userId()",
      `channelServerId(${CHANNEL_ID})`,
      "hasReloadMarker()",
      "readRelaunchInfo()",
      "cleanExitFresh()",
      "readPersist()",
    ]);
  });

  test("a marker for another channel is not a match", async () => {
    const h = createHarness({
      flags: {
        persist: { channel: "chan-xyz", server: SERVER, at: 0, user: ME },
      },
    });

    await h.ghost.handle();
    await settle();

    expect(h.markers).not.toContain(`onChannelRoute(${CHANNEL_ID}, ${SERVER})`);
    expect(h.pill).toEqual([]);
  });

  test("a marker from another server is not a match", async () => {
    const h = createHarness({ list: [ghostChannel(CHANNEL_ID, "other")] });

    await h.ghost.handle();
    await settle();

    expect(h.markers).not.toContain(`onChannelRoute(${CHANNEL_ID}, ${SERVER})`);
  });

  test("a ghost that carries no server matches no marker's server", async () => {
    const h = createHarness({ list: [ghostChannel(CHANNEL_ID)] });

    await h.ghost.handle();
    await settle();

    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
    ]);
    expect(h.markers).not.toContain(`onChannelRoute(${CHANNEL_ID}, ${SERVER})`);
    expect(h.navigations).toEqual([]);
    expect(h.pill).toEqual([]);
  });

  test("a navigation record means the rejoin already tried", async () => {
    const h = createHarness({
      flags: {
        onRoute: false,
        nav: { channel: CHANNEL_ID, server: SERVER, at: 0 },
      },
    });

    await h.ghost.handle();
    await settle();

    expect(h.warns).toEqual([
      "[stoat-voice-admin] stale self rejoin: navigation did not land on the channel",
    ]);
    expect(h.markers).toContain("readNav()");
    expect(h.markers).toContain("clear()");
    expect(h.markers).not.toContain(`writeNav(${CHANNEL_ID}, ${SERVER})`);
    expect(h.navigations).toEqual([]);
    expect(h.pill).toEqual([]);
  });

  test("off the channel page it writes the navigation record and navigates", async () => {
    const h = createHarness({ flags: { onRoute: false } });

    await h.ghost.handle();
    await settle();

    expect(h.markers).toContain(`writeNav(${CHANNEL_ID}, ${SERVER})`);
    expect(h.logs).toContain(
      "[stoat-voice-admin] stale self ghost: navigating to the last voice channel",
    );
    expect(h.navigations).toEqual(["/server/srv/channel/chan-abc"]);
    expect(h.pill).toEqual([]);
    expect(h.retries).toEqual([]);
  });

  test("on the channel page it clears the navigation record and rejoins", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();
    vi.advanceTimersByTime(800);

    expect(h.markers).toContain("clearNav()");
    expect(h.pill).toEqual(["show:Reconnecting to voice…"]);
    expect(h.logs).toEqual([
      "[stoat-voice-admin] stale self ghost pruned: chan-abc",
      "[stoat-voice-admin] rejoining after restart: chan-abc",
    ]);
    expect(h.retries).toEqual([
      { channel: CHANNEL, reason: "rejoin after restart" },
    ]);
    expect(h.lock.syncs).toBe(1);
  });

  test("the wait hides the pill when a call came back", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();
    h.flags.inCall = true;
    vi.advanceTimersByTime(800);

    expect(h.pill).toEqual(["show:Reconnecting to voice…", "hide"]);
    expect(h.retries).toEqual([]);
  });

  test("auto-reconnect off during the wait clears and hides", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();
    h.globals.__stoatAutoReconnect = false;
    vi.advanceTimersByTime(800);

    expect(h.pill).toEqual(["show:Reconnecting to voice…", "hide"]);
    expect(h.markers).toContain("clear()");
    expect(h.retries).toEqual([]);
  });

  test("leaving the channel page aborts the wait", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();
    h.flags.onRoute = false;
    vi.advanceTimersByTime(800);

    expect(h.warns).toEqual([
      "[stoat-voice-admin] stale self rejoin aborted: left the channel page",
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.pill).toEqual(["show:Reconnecting to voice…", "hide"]);
  });

  test("the wait gives up after 60 s", async () => {
    const h = createHarness({ roster: {} });

    await h.ghost.handle();
    await settle();
    vi.advanceTimersByTime(61000);

    expect(h.warns).toEqual([
      "[stoat-voice-admin] stale self rejoin aborted: app not ready after 60 s",
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.pill).toEqual(["show:Reconnecting to voice…", "hide"]);
  });

  test("a marker cleared during the wait stops the rejoin", async () => {
    const h = createHarness();

    await h.ghost.handle();
    await settle();
    h.flags.persist = null;
    vi.advanceTimersByTime(800);

    expect(h.pill).toEqual(["show:Reconnecting to voice…", "hide"]);
    expect(h.retries).toEqual([]);
  });

  test("the wait re-arms while the roster has no channel", async () => {
    const h = createHarness({ roster: {} });

    await h.ghost.handle();
    await settle();
    vi.advanceTimersByTime(3000);

    expect(h.counts.lookups).toBeGreaterThan(2);
    expect(h.retries).toEqual([]);
  });
});

describe("the boot poll", () => {
  test("a call in progress is not polled", () => {
    const h = createHarness({ flags: { inCall: true } });

    h.ghost.boot();

    expect(h.counts.rosterReads).toBe(0);
  });

  test("a join still being set up is not polled", () => {
    const h = createHarness({ flags: { connecting: true } });

    h.ghost.boot();

    expect(h.counts.rosterReads).toBe(0);
  });

  test("no controller is not polled", () => {
    const h = createHarness();
    h.globals.__stoatRtc = null;

    h.ghost.boot();
    vi.advanceTimersByTime(500);

    expect(h.markers).toEqual([]);
    expect(h.counts.rosterReads).toBe(2);
  });

  test("no state is not polled", () => {
    const h = createHarness();
    h.globals.__stoatState = null;

    h.ghost.boot();

    expect(h.markers).toEqual([]);
    expect(h.counts.rosterReads).toBe(0);
  });

  test("an empty roster is not polled", () => {
    const h = createHarness({ list: [] });

    h.ghost.boot();

    expect(h.markers).toEqual([]);
    expect(h.counts.rosterReads).toBe(1);
  });

  test("the poll gives up after 60 s", () => {
    const h = createHarness();
    h.globals.__stoatRtc = null;

    h.ghost.boot();
    vi.advanceTimersByTime(61000);
    const before = h.counts.rosterReads;
    vi.advanceTimersByTime(5000);

    expect(h.counts.rosterReads).toBe(before);
  });

  test("boot() twice polls once", () => {
    const h = createHarness();

    h.ghost.boot();
    h.ghost.boot();

    expect(h.counts.rosterReads).toBe(1);
  });

  test("the boot timer waits two seconds", () => {
    const h = createHarness();

    expect(h.counts.rosterReads).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(h.counts.rosterReads).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(h.counts.rosterReads).toBe(1);
  });

  test("dispose() clears the boot timer", () => {
    const h = createHarness();

    h.ghost.dispose();
    vi.advanceTimersByTime(5000);

    expect(h.counts.rosterReads).toBe(0);
  });
});
