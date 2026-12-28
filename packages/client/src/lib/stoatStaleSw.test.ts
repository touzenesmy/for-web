/**
 * The stale service-worker check over injected fetch, session, window, clock, console
 * and current id: the minute-long throttle, the cache-busted `no-store` read, the four
 * ways a served id changes nothing, the log line, the remembered reload and the single
 * reload, and what a throwing fetch, body, window or store swallows.
 */

import { describe, expect, test } from "vitest";

import type {
  StoatStaleSwDeps,
  StoatStaleSwRequestInit,
  StoatStaleSwResponse,
} from "./stoatStaleSw";
import { createStoatStaleSw, stoatBuildId } from "./stoatStaleSw";

/** Where the last reload is remembered */
const KEY = "stoat-reload-at";

/** The epoch-scale clock the check runs against: the throttle compares `now()` with
 * the remembered time, so a clock near the epoch would look like a reload a minute ago */
const NOW = 1_700_000_000_000;

/** The read the check makes */
interface Requested {
  url: string;
  init: StoatStaleSwRequestInit;
}

/** A response over a body, and whether it is ok */
const response = (
  text: string | (() => Promise<string>),
  ok = true,
): StoatStaleSwResponse => ({
  ok,
  text: typeof text === "function" ? text : () => Promise.resolve(text),
});

/** Everything a test can assert against */
interface Harness {
  /** What the store holds */
  session: Map<string, string>;
  /** Every read the check made */
  requested: Requested[];
  /** Every line the check raised */
  logged: string[];
  /** How many times the window reloaded */
  reloads: number;
  /** What the fetch answers with */
  served: StoatStaleSwResponse;
  /** Build another check over the same harness */
  build: (
    overrides?: StoatStaleSwDeps,
  ) => ReturnType<typeof createStoatStaleSw>;
}

/** A check over injected fetch, session, window, clock and console */
const createHarness = (): Harness => {
  const session = new Map<string, string>();
  const requested: Requested[] = [];
  const logged: string[] = [];

  const harness: Harness = {
    session,
    requested,
    logged,
    reloads: 0,
    served: response(""),
    build: (overrides: StoatStaleSwDeps = {}) =>
      createStoatStaleSw({
        fetch: (url, init) => {
          requested.push({ url, init });
          return Promise.resolve(harness.served);
        },
        session: {
          getItem: (key) => session.get(key) ?? null,
          setItem: (key, value) => {
            session.set(key, value);
          },
          removeItem: (key) => {
            session.delete(key);
          },
        },
        location: {
          reload: () => {
            harness.reloads += 1;
          },
        },
        now: () => NOW,
        log: (text) => {
          logged.push(text);
        },
        ...overrides,
      }),
  };

  return harness;
};

describe("the stale service-worker check", () => {
  test("a reload inside the minute skips the fetch", async () => {
    const h = createHarness();
    h.session.set(KEY, String(NOW - 59999));
    h.served = response("deadbeef");

    await h.build().check();

    expect(h.requested).toEqual([]);
    expect(h.logged).toEqual([]);
    expect(h.reloads).toBe(0);
  });

  test("the read cache-busts and skips the cache", async () => {
    const h = createHarness();
    h.session.set(KEY, String(NOW - 60000));
    h.served = response("deadbeef");

    await h.build().check();

    expect(h.requested).toEqual([
      { url: `/build.txt?t=${NOW}`, init: { cache: "no-store" } },
    ]);
  });

  test("nothing remembered is not throttled", async () => {
    const h = createHarness();
    h.served = response("deadbeef");

    await h.build().check();

    expect(h.requested).toHaveLength(1);
    expect(h.requested[0]?.url).toBe(`/build.txt?t=${NOW}`);
  });

  test("a response that is not ok changes nothing", async () => {
    const h = createHarness();
    h.served = response("deadbeef", false);

    await h.build().check();

    expect(h.requested).toHaveLength(1);
    expect(h.logged).toEqual([]);
    expect(h.session.get(KEY)).toBeUndefined();
    expect(h.reloads).toBe(0);
  });

  test("an empty served id changes nothing", async () => {
    const h = createHarness();
    h.served = response("   ");

    await h.build().check();

    expect(h.logged).toEqual([]);
    expect(h.session.get(KEY)).toBeUndefined();
    expect(h.reloads).toBe(0);
  });

  test("the served id the bundle carries changes nothing", async () => {
    const h = createHarness();
    h.served = response("  " + stoatBuildId() + "\n");

    await h.build().check();

    expect(h.logged).toEqual([]);
    expect(h.session.get(KEY)).toBeUndefined();
    expect(h.reloads).toBe(0);
  });

  test("an injected current id is what the comparison uses", async () => {
    const h = createHarness();
    h.served = response("abc");
    const same = h.build({ currentId: () => "abc" });

    await same.check();
    expect(h.reloads).toBe(0);

    await h.build({ currentId: () => "abc" }).check();
    h.served = response("abd");
    await h.build({ currentId: () => "abc" }).check();

    expect(h.logged).toEqual([
      "[stoat-voice-admin] new build abd (running abc), reloading",
    ]);
    expect(h.session.get(KEY)).toBe(String(NOW));
    expect(h.reloads).toBe(1);
  });

  test("a different id logs, remembers and reloads once", async () => {
    const h = createHarness();
    h.served = response("  deadbeef\n");

    await h.build().check();

    expect(h.logged).toEqual([
      `[stoat-voice-admin] new build deadbeef (running ${stoatBuildId()}), reloading`,
    ]);
    expect(h.session.get(KEY)).toBe(String(NOW));
    expect(h.reloads).toBe(1);
  });

  test("a fetch that throws is swallowed", async () => {
    const h = createHarness();

    await expect(
      h
        .build({
          fetch: () => {
            throw new Error("offline");
          },
        })
        .check(),
    ).resolves.toBeUndefined();

    expect(h.logged).toEqual([]);
    expect(h.reloads).toBe(0);
  });

  test("a fetch that rejects is swallowed", async () => {
    const h = createHarness();

    await expect(
      h
        .build({
          fetch: () => Promise.reject(new Error("offline")),
        })
        .check(),
    ).resolves.toBeUndefined();

    expect(h.logged).toEqual([]);
    expect(h.reloads).toBe(0);
  });

  test("a body that throws is swallowed, and nothing is remembered", async () => {
    const h = createHarness();
    h.served = response(() => Promise.reject(new Error("no body")), false);

    await expect(h.build().check()).resolves.toBeUndefined();

    expect(h.session.get(KEY)).toBeUndefined();
    expect(h.reloads).toBe(0);
  });

  test("a window that throws on reload is swallowed, after the key is set", async () => {
    const h = createHarness();
    h.served = response("deadbeef");

    await expect(
      h
        .build({
          location: {
            reload: () => {
              throw new Error("gone");
            },
          },
        })
        .check(),
    ).resolves.toBeUndefined();

    expect(h.session.get(KEY)).toBe(String(NOW));
  });

  test("a store that throws is swallowed", async () => {
    const h = createHarness();

    await expect(
      h
        .build({
          session: {
            getItem: () => {
              throw new Error("no store");
            },
            setItem: () => undefined,
            removeItem: () => undefined,
          },
        })
        .check(),
    ).resolves.toBeUndefined();

    expect(h.requested).toEqual([]);
  });

  test("the current id defaults to the embedded constant", async () => {
    const h = createHarness();
    h.served = response("deadbeef");

    await h.build().check();

    expect(stoatBuildId()).toMatch(/^[0-9a-f]{8}$/);
    expect(h.logged).toEqual([
      `[stoat-voice-admin] new build deadbeef (running ${stoatBuildId()}), reloading`,
    ]);
  });

  test("the defaults survive off the browser", async () => {
    await expect(createStoatStaleSw().check()).resolves.toBeUndefined();
  });
});
