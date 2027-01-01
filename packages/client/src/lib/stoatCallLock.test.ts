/**
 * The cross-tab active-call lock against an injected globals, Web Locks manager and
 * clock: what a live call asks for, the second sync that does not ask again, the
 * release that resolves the hold and aborts the pending request, the intent the
 * ladder sets, and the query that tells another tab's call apart from ours.
 */

import { describe, expect, test } from "vitest";
import type {
  StoatLockGrant,
  StoatLockOptions,
  StoatLockSnapshot,
  StoatLocksManager,
} from "./stoatCallLock";
import { createStoatCallLock } from "./stoatCallLock";
import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The lock name the port asks for */
const LOCK_NAME = "stoat-voice-call";

/** A lock over injected doubles */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  lock: ReturnType<typeof createStoatCallLock>;
  calls: { inCall: boolean; connecting: boolean };
  requests: { name: string; options: StoatLockOptions }[];
  granted: StoatLockSnapshot | null;
  settled: number;
  clientId: string;
  /** Hand the manager's pending callback its grant */
  flush: () => void;
}

/** The grant the fake manager hands back */
const GRANT: StoatLockGrant = { name: LOCK_NAME, clientId: "tab-a" };

/**
 * A manager whose methods insist on their receiver, the way a browser's do: a browser
 * brand-checks `this`, so `request` or `query` reached through a detached reference
 * throws an illegal invocation instead of answering.
 */
class StrictLocksManager implements StoatLocksManager {
  requests: { name: string; options: StoatLockOptions }[] = [];
  holds: unknown[] = [];
  snapshot: StoatLockSnapshot = { held: [] };

  request(
    name: string,
    options: StoatLockOptions,
    callback: (lock: StoatLockGrant) => unknown,
  ): unknown {
    if (!(this instanceof StrictLocksManager)) {
      throw new TypeError("Illegal invocation");
    }
    this.requests.push({ name, options });
    const hold = callback({ name, clientId: "tab-a" });
    this.holds.push(hold);
    return hold;
  }

  query(): Promise<StoatLockSnapshot> {
    if (!(this instanceof StrictLocksManager)) {
      throw new TypeError("Illegal invocation");
    }
    return Promise.resolve(this.snapshot);
  }
}

const createHarness = (
  parts: {
    inCall?: boolean;
    connecting?: boolean;
    autoReconnect?: boolean | undefined;
    granted?: StoatLockSnapshot | null;
    manager?: StoatLocksManager | null;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  if (parts.autoReconnect !== undefined)
    globals.__stoatAutoReconnect = parts.autoReconnect;
  const calls = {
    inCall: parts.inCall ?? false,
    connecting: parts.connecting ?? false,
  };
  const requests: { name: string; options: StoatLockOptions }[] = [];
  const pending: ((lock: StoatLockGrant) => unknown)[] = [];
  const granted = parts.granted ?? null;
  const clientId = "tab-a";
  const defaults: StoatLocksManager = {};
  const manager: StoatLocksManager | null =
    parts.manager === undefined ? defaults : parts.manager;
  let settled = 0;

  if (parts.manager === undefined) {
    defaults.request = (name, options, callback) => {
      requests.push({ name, options });
      pending.push(callback);
      return undefined;
    };
    defaults.query = () => Promise.resolve(granted ?? { held: [] });
  }

  const lock = createStoatCallLock({
    globals: () => globals,
    locks: () => manager,
    abortController: () => new AbortController(),
    inCall: () => calls.inCall,
    connecting: () => calls.connecting,
  });

  return {
    globals,
    lock,
    calls,
    requests,
    granted,
    get settled() {
      return settled;
    },
    clientId,
    flush: () => {
      while (pending.length) {
        const callback = pending.shift();
        const hold: unknown = callback?.(GRANT);
        if (hold instanceof Promise) {
          settled++;
          void hold.then(() => undefined);
        }
      }
    },
  };
};

/** Let the microtasks the hold and the manager's own settle run */
const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("the acquisition", () => {
  test("a live call asks for the lock", () => {
    const h = createHarness({ inCall: true });

    h.lock.sync();

    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.name).toBe(LOCK_NAME);
  });

  test("the request carries the exclusive mode and a signal", () => {
    const h = createHarness({ inCall: true });

    h.lock.sync();

    expect(h.requests[0]?.options.mode).toBe("exclusive");
    expect(h.requests[0]?.options.signal instanceof AbortSignal).toBe(true);
  });

  test("a connecting call asks for it too", () => {
    const h = createHarness({ connecting: true });

    h.lock.sync();

    expect(h.requests).toHaveLength(1);
  });

  test("a second sync while held does not ask again", () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    h.flush();

    h.lock.sync();
    h.lock.sync();

    expect(h.requests).toHaveLength(1);
  });

  test("a pending request is not asked for again", () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();

    h.lock.sync();

    expect(h.requests).toHaveLength(1);
  });

  test("a stale callback does not take the lock", async () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    h.lock.release();
    h.flush();
    await settle();

    h.lock.sync();

    expect(h.requests).toHaveLength(2);
  });

  test("a manager without a request is skipped", () => {
    const h = createHarness({
      inCall: true,
      manager: { query: () => Promise.resolve({ held: [] }) },
    });

    h.lock.sync();

    expect(h.requests).toHaveLength(0);
  });

  test("no manager at all is skipped", () => {
    const h = createHarness({ inCall: true, manager: null });

    expect(() => h.lock.sync()).not.toThrow();
    expect(h.requests).toHaveLength(0);
  });

  test("a manager that throws is survived", () => {
    let broken = true;
    let attempts = 0;
    const asked: { name: string; options: StoatLockOptions }[] = [];
    const holds: unknown[] = [];
    const manager: StoatLocksManager = {
      request: (name, options, callback) => {
        attempts++;
        asked.push({ name, options });
        if (broken) throw new Error("no Web Locks");
        holds.push(callback(GRANT));
        return undefined;
      },
    };
    const h = createHarness({ inCall: true, manager });

    expect(() => h.lock.sync()).not.toThrow();
    // the throw came out of the attempt, not out of a manager that was skipped
    expect(attempts).toBe(1);
    expect(asked[0]?.name).toBe(LOCK_NAME);

    // the manager answers once it stops throwing: the next sync asks again
    broken = false;
    h.lock.sync();

    expect(attempts).toBe(2);
    expect(holds).toHaveLength(1);
    expect(holds[0] instanceof Promise).toBe(true);
  });

  test("a manager that insists on its receiver is asked on itself", () => {
    const manager = new StrictLocksManager();
    const h = createHarness({ inCall: true, manager });

    h.lock.sync();

    expect(manager.requests).toHaveLength(1);
    expect(manager.requests[0]?.name).toBe(LOCK_NAME);
    expect(manager.requests[0]?.options.mode).toBe("exclusive");
    expect(manager.holds[0] instanceof Promise).toBe(true);
  });

  test("the lock a receiver-strict manager took is held", () => {
    const manager = new StrictLocksManager();
    const h = createHarness({ inCall: true, manager });

    h.lock.sync();
    h.lock.sync();

    expect(manager.requests).toHaveLength(1);
  });
});

describe("the release", () => {
  test("it resolves the hold", async () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    h.flush();
    await settle();

    h.lock.release();
    await settle();

    expect(h.settled).toBe(1);
  });

  test("it aborts the pending request", () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    const signal = h.requests[0]?.options.signal;

    h.lock.release();

    expect(signal?.aborted).toBe(true);
  });

  test("it lets the next sync ask again", () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    h.flush();

    h.lock.release();
    h.lock.sync();

    expect(h.requests).toHaveLength(2);
  });

  test("a release with nothing held does nothing", () => {
    const h = createHarness();

    expect(() => h.lock.release()).not.toThrow();
    expect(h.requests).toHaveLength(0);
  });

  test("dispose is the release", () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();
    h.flush();

    h.lock.dispose();
    h.lock.sync();

    expect(h.requests).toHaveLength(2);
  });
});

describe("the intent", () => {
  test("an intent asks for the lock with no call", () => {
    const h = createHarness();
    h.lock.setIntent(true);

    h.lock.sync();

    expect(h.requests).toHaveLength(1);
    expect(h.lock.intent()).toBe(true);
  });

  test("a successful connect clears it", () => {
    const h = createHarness();
    h.lock.setIntent(true);
    h.calls.inCall = true;

    h.lock.sync();

    expect(h.lock.intent()).toBe(false);
  });

  test("an auto-reconnect disable clears it", () => {
    const h = createHarness();
    h.lock.setIntent(true);
    h.globals.__stoatAutoReconnect = false;

    h.lock.sync();

    expect(h.lock.intent()).toBe(false);
  });

  test("a cleared intent lets go of the lock", () => {
    const h = createHarness();
    h.lock.setIntent(true);
    h.lock.sync();
    h.flush();
    h.globals.__stoatAutoReconnect = false;

    h.lock.sync();

    expect(h.requests).toHaveLength(1);
  });
});

describe("heldByAnotherTab()", () => {
  test("another tab holding it says yes", async () => {
    const h = createHarness({
      inCall: true,
      granted: { held: [{ name: LOCK_NAME, clientId: "tab-b" }] },
    });
    h.lock.sync();
    h.flush();

    expect(await h.lock.heldByAnotherTab()).toBe(true);
  });

  test("our own grant says no", async () => {
    const h = createHarness({
      inCall: true,
      granted: { held: [{ name: LOCK_NAME, clientId: "tab-a" }] },
    });
    h.lock.sync();
    h.flush();

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("no grant yet says no", async () => {
    const h = createHarness({ inCall: true });
    h.lock.sync();

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("another lock's name says no", async () => {
    const h = createHarness({
      inCall: true,
      granted: { held: [{ name: "stoat-something-else", clientId: "tab-b" }] },
    });
    h.lock.sync();
    h.flush();

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("an empty held list says no", async () => {
    const h = createHarness({ inCall: true, granted: { held: [] } });

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("a manager without a query says no", async () => {
    const h = createHarness({
      inCall: true,
      manager: {
        request: () => undefined,
      },
    });

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("a throwing query says no", async () => {
    const h = createHarness({
      inCall: true,
      manager: {
        request: () => undefined,
        query: () => {
          throw new Error("no query");
        },
      },
    });

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });

  test("a query that insists on its receiver is asked on itself", async () => {
    const manager = new StrictLocksManager();
    manager.snapshot = { held: [{ name: LOCK_NAME, clientId: "tab-b" }] };
    const h = createHarness({ inCall: true, manager });

    expect(await h.lock.heldByAnotherTab()).toBe(true);
  });

  test("the grant a receiver-strict manager handed back is the one we match", async () => {
    const manager = new StrictLocksManager();
    manager.snapshot = { held: [{ name: LOCK_NAME, clientId: "tab-a" }] };
    const h = createHarness({ inCall: true, manager });
    h.lock.sync();

    expect(await h.lock.heldByAnotherTab()).toBe(false);
  });
});
