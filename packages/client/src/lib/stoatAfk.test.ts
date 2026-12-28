/**
 * The AFK watcher against injected globals, timers, clock and GET: the 30 s cache
 * of the config, the channel it publishes for the menu gate, the two notices it
 * raises on the way in and the latch that raises one per visit, `target()` against
 * the roster, the default GET's session token read off the browser's `localStorage`,
 * the 2 s interval, `dispose()` and the two failures the pass swallows.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoatAfk } from "./stoatAfk";
import { createStoatAfk } from "./stoatAfk";
import type {
  StoatVoiceAdminCall,
  StoatVoiceAdminRequestInit,
} from "./stoatVoiceAdminCore";
import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The endpoint the config is read from */
const AFK = "/afk";

/** The `localStorage` key the session token is read from */
const AUTH = "auth";

/** The auth the browser's `localStorage` carries */
const TOKEN = JSON.stringify({ session: { token: "tok" } });

/** An injected store's auth, to tell it apart from the browser's */
const DEP_TOKEN = JSON.stringify({ session: { token: "dep" } });

/** The detect-only notice */
const DETECT = "AFK channel — detection only, publishing is allowed";

/** The notice when the AFK channel takes the microphone away */
const MUTE = "AFK channel: microphone, camera and screen share are off here";

/** The config the injected GET answers with */
type Reply = { channel?: string | null; mute?: unknown } | null;

/** The notices raised, and the globals they are raised through */
interface Voice {
  toasts: Array<[string, number | undefined]>;
  globals: StoatVoiceAdminGlobals;
}

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  paths: string[];
  clock: { at: number };
  afk: StoatAfk;
}

/** The globals of a local user sitting in one channel, with the notices collected */
const voice = (channelId: string | null = "afk"): Voice => {
  const toasts: Array<[string, number | undefined]> = [];
  return {
    toasts,
    globals: {
      __stoatRtc: {
        channel: () => (channelId === null ? null : { id: channelId }),
      },
      __stoatToast: (text, ms) => {
        toasts.push([text, ms]);
      },
    },
  };
};

/** A watcher over injected doubles, with the interval armed */
const createHarness = (
  parts: {
    globals?: StoatVoiceAdminGlobals;
    call?: StoatVoiceAdminCall;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = parts.globals ?? {};
  const paths: string[] = [];
  const clock = { at: 0 };

  vi.useFakeTimers();

  const afk = createStoatAfk({
    globals: () => globals,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
    now: () => clock.at,
    call:
      parts.call ??
      ((path: string) => {
        paths.push(path);
        const reply: Reply = { channel: "afk" };
        return Promise.resolve(reply);
      }),
  });

  return { globals, paths, clock, afk };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("the config cache", () => {
  test("the first watch() reads the config", async () => {
    const { paths, afk } = createHarness();

    await afk.watch();

    expect(paths).toEqual([AFK]);
  });

  test("a second watch() inside the window does not read again", async () => {
    const { paths, clock, afk } = createHarness();

    await afk.watch();
    clock.at += 29_999;
    await afk.watch();

    expect(paths).toEqual([AFK]);
  });

  test("the cache ages out after 30 s", async () => {
    const { paths, clock, afk } = createHarness();

    await afk.watch();
    clock.at += 30_000;
    await afk.watch();

    expect(paths).toEqual([AFK, AFK]);
  });

  test("a failing GET retries on the next tick", async () => {
    let reads = 0;
    const { afk } = createHarness({
      call: () => {
        reads += 1;
        return Promise.reject(new Error("boom"));
      },
    });

    await afk.watch();
    await afk.watch();

    expect(reads).toBe(2);
    expect(afk.channel).toBe("");
  });
});

describe("the published channel", () => {
  test("it is written on every successful GET", async () => {
    const { globals, afk } = createHarness();
    expect(globals.__stoatAfkChannel).toBeUndefined();

    await afk.watch();

    expect(globals.__stoatAfkChannel).toBe("afk");
    expect(afk.channel).toBe("afk");
  });

  test("a config with no channel publishes the empty string", async () => {
    const { globals, afk } = createHarness({
      call: () => Promise.resolve(null),
    });

    await afk.watch();

    expect(globals.__stoatAfkChannel).toBe("");
  });

  test("a config with an empty channel publishes the empty string", async () => {
    const { globals, afk } = createHarness({
      call: () => Promise.resolve({ channel: "" }),
    });

    await afk.watch();

    expect(globals.__stoatAfkChannel).toBe("");
  });

  test("the handle follows a later successful GET", async () => {
    let at = 0;
    const afk = createStoatAfk({
      globals: () => ({}),
      timers: {
        timeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => clearTimeout(handle),
        interval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle),
      },
      now: () => at,
      call: (path) =>
        Promise.resolve({ channel: path === AFK ? "afk" : "other" }),
    });

    await afk.watch();
    at += 30_000;
    await afk.watch();

    expect(afk.channel).toBe("afk");
  });
});

describe("the notice", () => {
  test("it is raised once on the way in, with the duration", async () => {
    const v = voice();
    const { afk } = createHarness({ globals: v.globals });

    await afk.watch();
    await afk.watch();

    expect(v.toasts).toEqual([[MUTE, 6000]]);
    expect(afk.channel).toBe("afk");
  });

  test("the AFK channel that only detects carries the detect notice", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: v.globals,
      call: () => Promise.resolve({ channel: "afk", mute: false }),
    });

    await afk.watch();

    expect(v.toasts).toEqual([[DETECT, 6000]]);
  });

  test("the AFK channel that takes the microphone carries the mute notice", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: v.globals,
      call: () => Promise.resolve({ channel: "afk", mute: true }),
    });

    await afk.watch();

    expect(v.toasts).toEqual([[MUTE, 6000]]);
  });

  test("a config with no mute flag carries the mute notice", async () => {
    const v = voice();
    const { afk } = createHarness({ globals: v.globals });

    await afk.watch();

    expect(v.toasts).toEqual([[MUTE, 6000]]);
  });

  test("a caller with no toast function is not an error", async () => {
    const { afk } = createHarness({
      globals: { __stoatRtc: { channel: () => ({ id: "afk" }) } },
    });

    await afk.watch();

    expect(afk.channel).toBe("afk");
  });

  test("a caller outside the AFK channel raises nothing", async () => {
    const v = voice("somewhere");
    const { afk } = createHarness({ globals: v.globals });

    await afk.watch();

    expect(v.toasts).toEqual([]);
  });

  test("re-entering raises one notice per visit", async () => {
    const v = voice("somewhere");
    let inAfk = false;
    const globals: StoatVoiceAdminGlobals = {
      ...v.globals,
      __stoatRtc: { channel: () => ({ id: inAfk ? "afk" : "somewhere" }) },
    };
    const { afk } = createHarness({ globals });

    await afk.watch();
    expect(v.toasts).toEqual([]);

    inAfk = true;
    await afk.watch();
    await afk.watch();
    expect(v.toasts).toEqual([[MUTE, 6000]]);

    inAfk = false;
    await afk.watch();
    inAfk = true;
    await afk.watch();
    expect(v.toasts).toEqual([
      [MUTE, 6000],
      [MUTE, 6000],
    ]);
  });
});

describe("the menu gate", () => {
  test("no channel yet holds nobody", async () => {
    const { afk } = createHarness();

    expect(afk.target("u1")).toBe(false);
  });

  test("a user in the AFK channel's roster is held", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: {
        ...v.globals,
        __stoatRtc: v.globals.__stoatRtc,
        __stoatState: {
          channels: {
            get: () => ({
              voiceParticipants: new Map([["u1", {}]]),
            }),
          },
        },
      },
    });

    await afk.watch();

    expect(afk.target("u1")).toBe(true);
    expect(afk.target("u2")).toBe(false);
  });

  test("a channel with no roster holds nobody", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: {
        ...v.globals,
        __stoatRtc: v.globals.__stoatRtc,
        __stoatState: {
          channels: { get: () => ({ voiceParticipants: null }) },
        },
      },
    });

    await afk.watch();

    expect(afk.target("u1")).toBe(false);
  });

  test("the store the channel is not in holds nobody", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: {
        ...v.globals,
        __stoatRtc: v.globals.__stoatRtc,
        __stoatState: { channels: { get: () => undefined } },
      },
    });

    await afk.watch();

    expect(afk.target("u1")).toBe(false);
  });

  test("a store that throws holds nobody", async () => {
    const v = voice();
    const { afk } = createHarness({
      globals: {
        ...v.globals,
        __stoatRtc: v.globals.__stoatRtc,
        __stoatState: {
          channels: {
            get(): never {
              throw new Error("boom");
            },
          },
        },
      },
    });

    await afk.watch();

    expect(afk.target("u1")).toBe(false);
  });
});

describe("the interval", () => {
  test("it runs one pass every 2 s", async () => {
    const { paths } = createHarness();

    await vi.advanceTimersByTimeAsync(1999);
    expect(paths).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(paths).toEqual([AFK]);
  });

  test("dispose() clears it", async () => {
    const { paths, afk } = createHarness();

    afk.dispose();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(paths).toEqual([]);
  });

  test("a pass that throws is swallowed", async () => {
    const { paths } = createHarness({
      globals: {
        __stoatRtc: {
          channel(): never {
            throw new Error("boom");
          },
        },
      },
    });

    await vi.advanceTimersByTimeAsync(2000);

    expect(paths).toEqual([AFK]);
  });
});

describe("the browser default", () => {
  const posted: { url: string; init: StoatVoiceAdminRequestInit }[] = [];

  /** Stub the browser: the auth in `localStorage`, and the fetch that answers */
  const stubBrowser = (auth: string | null): void => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === AUTH ? auth : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.stubGlobal("fetch", (url: string, init: StoatVoiceAdminRequestInit) => {
      posted.push({ url, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve<Reply>({ channel: "afk" }),
      });
    });
  };

  beforeEach(() => {
    posted.length = 0;
    // the factory arms the 2 s interval with the timers it is given
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("the default GET carries the session token off the browser's store", async () => {
    stubBrowser(TOKEN);
    const v = voice();
    const afk = createStoatAfk({ globals: () => v.globals });

    await afk.watch();

    expect(posted).toHaveLength(1);
    expect(posted[0].url).toBe("/voice-admin/afk");
    expect(posted[0].init.headers["X-Session-Token"]).toBe("tok");
  });

  test("the published channel and the notice come through the default GET", async () => {
    stubBrowser(TOKEN);
    const v = voice();
    const afk = createStoatAfk({ globals: () => v.globals });

    await afk.watch();

    expect(afk.channel).toBe("afk");
    expect(v.globals.__stoatAfkChannel).toBe("afk");
    expect(v.toasts).toEqual([[MUTE, 6000]]);
  });

  test("with no auth in the store nothing is posted", async () => {
    stubBrowser(null);
    const v = voice();
    const afk = createStoatAfk({ globals: () => v.globals });

    await afk.watch();

    expect(posted).toEqual([]);
    expect(v.globals.__stoatAfkChannel).toBeUndefined();
    expect(v.toasts).toEqual([]);
  });

  test("an injected local store is read instead of the browser's", async () => {
    stubBrowser(TOKEN);
    const v = voice();
    const afk = createStoatAfk({
      globals: () => v.globals,
      local: {
        getItem: (key: string) => (key === AUTH ? DEP_TOKEN : null),
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    });

    await afk.watch();

    expect(posted[0].init.headers["X-Session-Token"]).toBe("dep");
  });
});
