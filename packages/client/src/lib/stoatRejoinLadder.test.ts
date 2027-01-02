/**
 * @vitest-environment jsdom
 *
 * The connect retry ladder and the three rejoin boots against injected globals, timers,
 * window, document, markers, call lock, RTC state, pill, navigate, console and clock: the
 * six delays and every stop line, the cancel, the defer cap, the reload and the
 * update-relaunch boots, and what `dispose()` unwinds.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoatCallLock } from "./stoatCallLock";
import type { StoatRejoinLadder } from "./stoatRejoinLadder";
import { createStoatRejoinLadder } from "./stoatRejoinLadder";
import type {
  StoatNavRecord,
  StoatPersistRecord,
  StoatRejoinMarkers,
  StoatRejoinRecord,
  StoatRelaunchInfo,
} from "./stoatRejoinMarkers";
import type { StoatRejoinPill } from "./stoatRejoinPill";
import type { StoatRtcState } from "./stoatRtcState";
import type {
  StoatActivityWindowView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** The channel the ladder reconnects to */
const CHANNEL = { id: "chan-abc" };

/** The persistent record the update relaunch reads */
const PERSIST: StoatPersistRecord = {
  channel: "chan-abc",
  server: "srv",
  at: 0,
  user: "me",
};

/** The doubles a test turns */
interface Flags {
  /** A call is live */
  inCall: boolean;
  /** A join is still being set up */
  connecting: boolean;
  /** The route carries the channel the RTC state checks */
  onPage: boolean;
  /** The route carries the channel and the server the markers check */
  onRoute: boolean;
  /** Another tab holds the call lock */
  busy: boolean;
  /** The shell reports relaunch info */
  hasRelaunchInfo: boolean;
  /** A reload marker names this route's channel */
  hasReloadMarker: boolean;
  /** What the shell reported for this launch */
  relaunch: StoatRelaunchInfo | null;
  /** The persistent record */
  persist: StoatPersistRecord | null;
  /** The navigation record */
  nav: StoatNavRecord | null;
  /** The session reload record */
  reload: StoatRejoinRecord | null;
}

const DEFAULT_FLAGS: Flags = {
  inCall: false,
  connecting: false,
  onPage: true,
  onRoute: true,
  busy: false,
  hasRelaunchInfo: false,
  hasReloadMarker: false,
  relaunch: null,
  persist: PERSIST,
  nav: null,
  reload: null,
};

/** What the call lock double records */
interface LockRecorder {
  syncs: number;
  intents: boolean[];
  releases: number;
  intent: boolean;
}

/** A window that remembers every listener it is given */
interface WinDouble {
  view: StoatActivityWindowView;
  added: string[];
  removed: string[];
  fire: (type: string) => void;
}

interface Harness {
  flags: Flags;
  globals: StoatVoiceAdminGlobals;
  ladder: StoatRejoinLadder;
  win: WinDouble;
  markers: string[];
  lock: LockRecorder;
  pill: string[];
  logs: string[];
  warns: string[];
  navigations: string[];
  connects: unknown[];
  disconnects: number;
}

const fakeWindow = (): WinDouble => {
  const added: string[] = [];
  const removed: string[] = [];
  const handlers: [string, (event: Event) => void][] = [];
  const view: StoatActivityWindowView = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (type, handler) => {
      added.push(type);
      handlers.push([type, handler]);
    },
    removeEventListener: (type) => removed.push(type),
  };
  return {
    view,
    added,
    removed,
    fire: (type) => {
      for (const [name, handler] of handlers)
        if (name === type) handler(new Event(type));
    },
  };
};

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
      return false;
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
      return ch ? String(ch.serverId ?? null) : null;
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
      return "me";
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
      return flags.reload;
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

/** The call lock double, recording the intent the ladder sets */
const createLock = (flags: Flags, lock: LockRecorder): StoatCallLock => ({
  sync: () => {
    lock.syncs++;
  },
  release: () => {
    lock.releases++;
  },
  heldByAnotherTab: () => Promise.resolve(flags.busy),
  setIntent: (on) => {
    lock.intents.push(on);
    lock.intent = on;
  },
  intent: () => lock.intent,
  dispose: () => {
    lock.releases++;
  },
});

/** The RTC state readers */
const createRtcState = (flags: Flags): StoatRtcState => ({
  state: () => null,
  inCall: () => flags.inCall,
  connecting: () => flags.connecting,
  channelId: () => null,
  onChannelPage: (id) => (id ? flags.onPage : true),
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

const createHarness = (
  parts: {
    flags?: Partial<Flags>;
    roster?: Record<string, unknown>;
    connect?: (channel: unknown) => unknown;
    disconnect?: () => void;
  } = {},
): Harness => {
  const flags: Flags = { ...DEFAULT_FLAGS, ...parts.flags };
  const roster = parts.roster ?? {};
  const markers: string[] = [];
  const lock: LockRecorder = {
    syncs: 0,
    intents: [],
    releases: 0,
    intent: false,
  };
  const pill: string[] = [];
  const logs: string[] = [];
  const warns: string[] = [];
  const navigations: string[] = [];
  const connects: unknown[] = [];
  const win = fakeWindow();
  let disconnects = 0;

  const globals: StoatVoiceAdminGlobals = {
    __stoatRtc: {
      connect: (channel) => {
        connects.push(channel);
        return parts.connect ? parts.connect(channel) : undefined;
      },
      disconnect: () => {
        disconnects++;
        parts.disconnect?.();
      },
    },
    __stoatState: {
      channels: { get: (cid) => roster[cid] },
    },
  };

  const ladder = createStoatRejoinLadder({
    globals: () => globals,
    timers: REAL_TIMERS,
    window: win.view,
    document,
    markers: createMarkers(flags, markers),
    lock: createLock(flags, lock),
    rtcState: createRtcState(flags),
    pill: createPill(pill),
    navigate: (url) => navigations.push(url),
    log: (text) => logs.push(text),
    warn: (text) => warns.push(text),
  });

  return {
    flags,
    globals,
    ladder,
    win,
    markers,
    lock,
    pill,
    logs,
    warns,
    navigations,
    connects,
    get disconnects() {
      return disconnects;
    },
  };
};

/** Let the microtasks the lock query and the relaunch info run */
const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

/** A reload marker naming the channel, fresh */
const freshReload = (): StoatRejoinRecord => ({
  channel: "chan-abc",
  at: Date.now(),
});

describe("the attempt ladder", () => {
  test("no controller is skipped", () => {
    const h = createHarness();
    h.globals.__stoatRtc = null;

    h.ladder.withRetry(CHANNEL, "ladder");

    expect(h.connects).toHaveLength(0);
    expect(h.lock.intents).toHaveLength(0);
    expect(h.pill).toHaveLength(0);
  });

  test("no channel is skipped", () => {
    const h = createHarness();

    h.ladder.withRetry(null, "ladder");

    expect(h.connects).toHaveLength(0);
    expect(h.lock.intents).toHaveLength(0);
  });

  test("a controller without a connect is skipped", () => {
    const h = createHarness();
    h.globals.__stoatRtc = { disconnect: () => undefined };

    h.ladder.withRetry(CHANNEL, "ladder");

    expect(h.connects).toHaveLength(0);
    expect(h.pill).toHaveLength(0);
  });

  test("the first attempt counts down a second, then connects", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);

    expect(h.connects).toEqual([CHANNEL]);
    expect(h.logs).toEqual(["[stoat-rtc] ladder: attempt 1/6"]);
    expect(h.pill).toContain("show:Reconnecting to voice… · attempt 1/6");
  });

  test("the token is bumped to the attempt it guards", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");

    expect(h.globals.__stoatConnectRetry).toBe(1);
    expect(h.lock.intents).toEqual([true]);
    expect(h.lock.syncs).toBe(1);
  });

  test("the countdown ticks every 250 ms before it fires", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    expect(h.pill).toEqual(["show:Reconnecting to voice in 1s · attempt 1/6"]);

    vi.advanceTimersByTime(750);
    expect(h.connects).toHaveLength(0);
    expect(h.pill).toHaveLength(4);

    vi.advanceTimersByTime(250);
    expect(h.connects).toHaveLength(1);
  });

  test("a call that came back during the countdown clears the intent", () => {
    const h = createHarness();
    h.flags.inCall = true;

    h.ladder.withRetry(CHANNEL, "ladder");

    expect(h.lock.intents).toEqual([true, false]);
    expect(h.lock.syncs).toBe(2);
    expect(h.pill).toEqual(["hide"]);
  });

  test("an auto-reconnect disable stops the ladder", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    h.globals.__stoatAutoReconnect = false;
    vi.advanceTimersByTime(5000);

    expect(h.connects).toHaveLength(0);
    expect(h.pill).toHaveLength(1);
  });

  test("leaving the channel page stops the ladder", () => {
    const h = createHarness();
    h.flags.onPage = false;

    h.ladder.withRetry(CHANNEL, "ladder");

    expect(h.warns).toEqual([
      "[stoat-rtc] ladder: stopped — left the channel page",
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.pill).toContain("hide");
    expect(h.lock.intents).toEqual([true, false]);
  });

  test("the success check re-arms every 500 ms until the window closes", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);
    expect(h.disconnects).toBe(0);

    vi.advanceTimersByTime(5000);
    expect(h.disconnects).toBe(0);

    vi.advanceTimersByTime(5300);
    expect(h.disconnects).toBe(1);
  });

  test("the internal depth wraps the connect and comes back down", () => {
    const depths: number[] = [];
    const h = createHarness({
      connect: () => {
        depths.push(h.globals.__stoatInternalRtc ?? 0);
        return undefined;
      },
    });

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);

    expect(depths).toEqual([1]);

    vi.advanceTimersByTime(1);
    expect(h.globals.__stoatInternalRtc).toBe(0);
  });

  test("a fast rejection retries at the ladder cadence", async () => {
    const h = createHarness({
      connect: () => Promise.reject(new Error("no server")),
    });

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);
    await settle();
    vi.advanceTimersByTime(2000);

    expect(h.warns).toEqual([
      "[stoat-rtc] ladder attempt 1 failed, retrying in 2s",
    ]);
    expect(h.disconnects).toBe(1);
  });

  test("a connect that throws is a fast failure", () => {
    const h = createHarness({
      connect: () => {
        throw new Error("no controller");
      },
    });

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(2800);

    expect(h.warns).toEqual([
      "[stoat-rtc] ladder attempt 1 failed, retrying in 2s",
    ]);
  });

  test("the ladder walks all six delays and then gives up", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(200000);

    expect(h.connects).toHaveLength(6);
    expect(h.warns).toEqual([
      "[stoat-rtc] ladder attempt 1 failed, retrying in 2s",
      "[stoat-rtc] ladder attempt 2 failed, retrying in 5s",
      "[stoat-rtc] ladder attempt 3 failed, retrying in 10s",
      "[stoat-rtc] ladder attempt 4 failed, retrying in 30s",
      "[stoat-rtc] ladder attempt 5 failed, retrying in 60s",
      "[stoat-rtc] ladder: stopped — gave up after 6 attempts",
    ]);
    expect(h.logs).toEqual([
      "[stoat-rtc] ladder: attempt 1/6",
      "[stoat-rtc] ladder: attempt 2/6",
      "[stoat-rtc] ladder: attempt 3/6",
      "[stoat-rtc] ladder: attempt 4/6",
      "[stoat-rtc] ladder: attempt 5/6",
      "[stoat-rtc] ladder: attempt 6/6",
    ]);
    expect(h.pill).toContain("flash:Could not reconnect to voice");
    expect(h.markers).toContain("clear()");
  });

  test("the second attempt waits two seconds after the first fails", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(10300);
    expect(h.connects).toHaveLength(1);

    vi.advanceTimersByTime(1999);
    expect(h.connects).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(h.connects).toHaveLength(2);
    expect(h.logs).toHaveLength(2);
  });
});

describe("the defer", () => {
  test("a manual join in flight is waited out", () => {
    const h = createHarness();
    h.flags.connecting = true;

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);
    expect(h.connects).toHaveLength(0);

    h.flags.connecting = false;
    vi.advanceTimersByTime(2000);

    expect(h.connects).toHaveLength(1);
  });

  test("a join that becomes a call stops the ladder", () => {
    const h = createHarness();
    h.flags.connecting = true;

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);

    h.flags.inCall = true;
    vi.advanceTimersByTime(2000);

    expect(h.connects).toHaveLength(0);
    expect(h.pill).toContain("hide");
    expect(h.lock.intents).toEqual([true, false]);
  });

  test("a defer that leaves the channel page stops the ladder", () => {
    const h = createHarness();
    h.flags.connecting = true;
    h.flags.onPage = false;

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(2000);

    expect(h.warns).toEqual([
      "[stoat-rtc] ladder: stopped — left the channel page",
    ]);
  });

  test("a stuck join is capped at fifteen deferrals", () => {
    const h = createHarness();
    h.flags.connecting = true;

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(31000);

    expect(h.connects).toHaveLength(0);
    expect(h.warns).toEqual([
      "[stoat-rtc] ladder: stopped — a join is stuck connecting",
    ]);
  });
});

describe("cancel()", () => {
  test("it bumps the token, clears the markers, hides the pill and warns", () => {
    const h = createHarness();
    h.globals.__stoatConnectRetry = 4;

    h.ladder.cancel();

    expect(h.globals.__stoatConnectRetry).toBe(5);
    expect(h.markers).toContain("clear()");
    expect(h.pill).toContain("hide");
    expect(h.warns).toEqual(["[stoat-rtc] reconnect cancelled"]);
  });

  test("it disconnects an attempt that is connecting", () => {
    const h = createHarness();
    h.flags.connecting = true;

    h.ladder.cancel();

    expect(h.disconnects).toBe(1);
    expect(h.globals.__stoatInternalRtc).toBe(0);
  });

  test("it leaves the depth counter alone when nothing is connecting", () => {
    const h = createHarness();
    h.globals.__stoatInternalRtc = 2;

    h.ladder.cancel();

    expect(h.disconnects).toBe(0);
    expect(h.globals.__stoatInternalRtc).toBe(2);
  });

  test("it releases the cross-tab lock", () => {
    const h = createHarness();
    let released = 0;
    h.globals.__stoatCallLockRelease = () => released++;

    h.ladder.cancel();

    expect(released).toBe(1);
  });

  test("a cancelled ladder stops ticking", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    h.ladder.cancel();
    vi.advanceTimersByTime(5000);

    expect(h.connects).toHaveLength(0);
  });
});

describe("stamp() and syncLock()", () => {
  test("stamp() re-stamps the markers", () => {
    const h = createHarness();

    h.ladder.stamp();

    expect(h.markers).toContain("stamp()");
  });

  test("syncLock() takes the lock or lets it go", () => {
    const h = createHarness();

    h.ladder.syncLock();

    expect(h.lock.syncs).toBe(1);
  });

  test("the 20 s interval re-stamps", () => {
    const h = createHarness();

    vi.advanceTimersByTime(20000);

    expect(h.markers.filter((call) => call === "stamp()")).toHaveLength(1);
  });

  test("the 1 s interval syncs the lock, and hides the pill in a call", () => {
    const h = createHarness();

    vi.advanceTimersByTime(1000);
    expect(h.lock.syncs).toBe(1);
    expect(h.pill).toHaveLength(0);

    h.flags.inCall = true;
    vi.advanceTimersByTime(1000);
    expect(h.lock.syncs).toBe(2);
    expect(h.pill).toContain("hide");
  });
});

describe("the listeners", () => {
  test("pagehide stamps and marks a clean exit with the ladder's intent", () => {
    const h = createHarness();

    h.win.fire("pagehide");

    expect(h.markers).toEqual(["stamp()", "markCleanExit(false)"]);
  });

  test("beforeunload does the same", () => {
    const h = createHarness();
    h.lock.intent = true;

    h.win.fire("beforeunload");

    expect(h.markers).toContain("markCleanExit(true)");
  });

  test("the window carries both listeners", () => {
    const h = createHarness();

    expect(h.win.added).toEqual(["pagehide", "beforeunload"]);
  });

  test("visibilitychange stamps only when the tab goes to the back", () => {
    const h = createHarness();

    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(h.markers).toEqual(["stamp()"]);

    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(h.markers).toEqual(["stamp()"]);
  });

  test("dispose() clears the four timers and every listener", () => {
    const h = createHarness();

    expect(vi.getTimerCount()).toBe(4);

    h.ladder.dispose();

    expect(vi.getTimerCount()).toBe(0);
    expect(h.win.removed).toEqual(["pagehide", "beforeunload"]);
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.markers).toHaveLength(0);
  });
});

describe("reloadRejoin()", () => {
  test("no marker is skipped", () => {
    const h = createHarness();

    h.ladder.reloadRejoin();

    expect(h.pill).toHaveLength(0);
  });

  test("a stale marker is dropped", () => {
    const h = createHarness();
    h.flags.reload = { channel: "chan-abc", at: Date.now() - 120001 };

    h.ladder.reloadRejoin();

    expect(h.markers).toContain("clearReload()");
    expect(h.pill).toHaveLength(0);
  });

  test("a marker for a channel this route is not on is dropped", () => {
    const h = createHarness();
    h.flags.reload = freshReload();
    h.flags.onPage = false;

    h.ladder.reloadRejoin();

    expect(h.markers).toContain("clearReload()");
  });

  test("an auto-reconnect disable is skipped", () => {
    const h = createHarness();
    h.flags.reload = freshReload();
    h.globals.__stoatAutoReconnect = false;

    h.ladder.reloadRejoin();

    expect(h.markers).not.toContain("readPersist()");
    expect(h.pill).toHaveLength(0);
  });

  test("another tab holding the lock leaves it alone", async () => {
    const h = createHarness();
    h.flags.reload = freshReload();
    h.flags.busy = true;

    h.ladder.reloadRejoin();
    await settle();
    vi.advanceTimersByTime(5000);

    expect(h.pill).toHaveLength(0);
  });

  test("it rejoins after the reload", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.reload = freshReload();

    h.ladder.reloadRejoin();
    await settle();
    vi.advanceTimersByTime(1800);

    expect(h.pill).toContain("show:Reconnecting to voice…");
    expect(h.logs).toContain("[stoat-voice-admin] rejoining after reload:");
    expect(h.connects).toHaveLength(1);
    expect(h.lock.intents).toContain(true);
  });

  test("the wait re-arms every second while the roster has no channel", async () => {
    const h = createHarness();
    h.flags.reload = freshReload();

    h.ladder.reloadRejoin();
    await settle();
    vi.advanceTimersByTime(9000);

    expect(h.connects).toHaveLength(0);
  });

  test("the wait hides once a call is live", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.reload = freshReload();

    h.ladder.reloadRejoin();
    await settle();
    h.flags.inCall = true;
    vi.advanceTimersByTime(800);

    expect(h.pill).toContain("hide");
    expect(h.connects).toHaveLength(0);
  });

  test("the wait aborts after 60 s", async () => {
    const h = createHarness();
    h.flags.reload = freshReload();

    h.ladder.reloadRejoin();
    await settle();
    vi.advanceTimersByTime(62000);

    expect(h.warns).toEqual([
      "[stoat-voice-admin] rejoin aborted: app not ready after 60 s",
    ]);
    expect(h.pill).toContain("hide");
  });

  test("the boot timer hands it a fresh marker at 1500 ms", () => {
    const h = createHarness();
    h.flags.reload = freshReload();

    vi.advanceTimersByTime(1500);
    expect(h.markers).toContain("readReload()");

    return settle().then(() => {
      expect(h.pill).toContain("show:Reconnecting to voice…");
    });
  });
});

describe("updateRelaunchRejoin()", () => {
  test("no relaunch info is skipped", () => {
    const h = createHarness();

    h.ladder.updateRelaunchRejoin();

    expect(h.navigations).toHaveLength(0);
  });

  test("relaunch info that is not true is skipped", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: "yes" };

    h.ladder.updateRelaunchRejoin();
    await settle();

    expect(h.navigations).toHaveLength(0);
    expect(h.pill).toHaveLength(0);
  });

  test("a reload marker is skipped", () => {
    const h = createHarness();
    h.flags.hasReloadMarker = true;

    h.ladder.updateRelaunchRejoin();

    expect(h.navigations).toHaveLength(0);
  });

  test("no persistent record is skipped", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };
    h.flags.persist = null;

    h.ladder.updateRelaunchRejoin();
    await settle();

    expect(h.navigations).toHaveLength(0);
    expect(h.markers).toContain("readPersist()");
  });

  test("a navigation record that already matches means the navigation did not land", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };
    h.flags.onRoute = false;
    h.flags.nav = { channel: "chan-abc", server: "srv", at: 0 };

    h.ladder.updateRelaunchRejoin();
    await settle();

    expect(h.warns).toEqual([
      "[stoat-voice-admin] update rejoin: navigation did not land on the channel",
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.navigations).toHaveLength(0);
  });

  test("off the channel route it writes the record and navigates", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };
    h.flags.onRoute = false;

    h.ladder.updateRelaunchRejoin();
    await settle();

    expect(h.markers).toContain("writeNav(chan-abc, srv)");
    expect(h.logs).toContain(
      "[stoat-voice-admin] update relaunch: navigating to the last voice channel",
    );
    expect(h.navigations).toEqual(["/server/srv/channel/chan-abc"]);
  });

  test("on the channel route it clears the record and rejoins", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    vi.advanceTimersByTime(1800);

    expect(h.markers).toContain("clearNav()");
    expect(h.logs).toContain("[stoat-voice-admin] rejoining after update:");
    expect(h.connects).toHaveLength(1);
  });

  test("the wait hides once a call is live", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    h.flags.inCall = true;
    vi.advanceTimersByTime(800);

    expect(h.pill).toContain("hide");
    expect(h.connects).toHaveLength(0);
  });

  test("the wait clears when auto-reconnect is disabled", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    h.globals.__stoatAutoReconnect = false;
    vi.advanceTimersByTime(800);

    expect(h.markers).toContain("clear()");
    expect(h.pill).toContain("hide");
  });

  test("the wait aborts when the route leaves the channel", async () => {
    const h = createHarness({ roster: { "chan-abc": CHANNEL } });
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    h.flags.onRoute = false;
    vi.advanceTimersByTime(800);

    expect(h.warns).toEqual([
      "[stoat-voice-admin] update rejoin aborted: left the channel page",
    ]);
    expect(h.markers).toContain("clear()");
  });

  test("the wait aborts after 60 s", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    vi.advanceTimersByTime(62000);

    expect(h.warns).toEqual([
      "[stoat-voice-admin] update rejoin aborted: app not ready after 60 s",
    ]);
    expect(h.markers).toContain("clear()");
    expect(h.pill).toContain("hide");
  });

  test("the boot timer asks the shell at 1800 ms", () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    vi.advanceTimersByTime(1800);

    return settle().then(() => {
      expect(h.markers).toContain("readRelaunchInfo()");
    });
  });
});

describe("the timers a run arms", () => {
  test("dispose() clears the defer wait the ladder armed", () => {
    const h = createHarness();
    h.flags.connecting = true;

    h.ladder.withRetry(CHANNEL, "ladder");
    expect(vi.getTimerCount()).toBe(5);

    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(5);

    h.ladder.dispose();

    expect(vi.getTimerCount()).toBe(0);

    h.flags.connecting = false;
    vi.advanceTimersByTime(30000);

    expect(h.connects).toHaveLength(0);
  });

  test("dispose() clears the success check the ladder armed", () => {
    const h = createHarness();

    h.ladder.withRetry(CHANNEL, "ladder");
    vi.advanceTimersByTime(1000);

    expect(h.connects).toHaveLength(1);
    // the four boot timers, the 0 ms depth unmask and the success check
    expect(vi.getTimerCount()).toBe(6);

    h.ladder.dispose();

    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(30000);

    expect(h.connects).toHaveLength(1);
  });

  test("dispose() clears the wait the reload rejoin armed", async () => {
    const h = createHarness();
    h.flags.reload = freshReload();

    h.ladder.reloadRejoin();
    await settle();

    expect(vi.getTimerCount()).toBe(5);

    h.ladder.dispose();

    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(62000);

    expect(h.warns).toEqual([]);
  });

  test("dispose() clears the wait the update relaunch armed", async () => {
    const h = createHarness();
    h.flags.hasRelaunchInfo = true;
    h.flags.relaunch = { relaunchedForUpdate: true };

    h.ladder.updateRelaunchRejoin();
    await settle();
    vi.advanceTimersByTime(800);

    expect(vi.getTimerCount()).toBe(5);

    h.ladder.dispose();

    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(62000);

    expect(h.warns).toEqual([]);
  });
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});
