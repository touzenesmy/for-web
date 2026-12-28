/**
 * The cross-tab active-call lock, ported from the patch-web `patch-voiceadmin.js`
 * bundle patch's "cross-tab active-call lock" section: while a tab is in a call it
 * holds an exclusive Web Lock on `stoat-voice-call`, so another tab booting — a
 * reload, a duplicated window, or the stale-self boot check — can see the live call
 * and leave it alone instead of pruning the roster and force-disconnecting the call
 * it shares. The browser releases the lock on unload or close, `sync()` runs from the
 * one-second interval, and the patched disconnect releases it immediately on an
 * intentional leave.
 *
 * The lock is held for as long as the callback returns a promise that does not
 * resolve, which is why the acquisition keeps a `hold` promise per entry and releases
 * it by calling that entry's own resolve: an `AbortController` signal cancels the
 * pending request without resolving the hold, and `stale` marks an entry a release
 * already walked past so the callback does not take the lock back.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `navigator.locks` and `AbortController` directly;
 *     `globals()`, `locks()` and `abortController()` are injected, so a test can inject
 *     a plain object and read the manager per sync rather than once at boot
 *   - `inCall()` and `connecting()` come from `createStoatRtcState()` unless a dep
 *     overrides them, so the lock does not re-read the controller's state itself
 *   - the Web Locks views live here rather than in `stoatVoiceAdminGlobals.ts`: the
 *     patch's `request()` callback is the only reader of `clientId`, and the module is
 *     the only place a lock is ever asked for
 *   - `setIntent()` and `intent()` expose the two locals the ladder and the ghost set
 *     from outside, where the patch's section reached for them lexically
 *   - `dispose()` is the release: nothing else is armed, so unwinding only lets go of
 *     the lock and the pending request
 */

import { createStoatRtcState } from "./stoatRtcState";
import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";
import { stoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The lock name the call holds, which another tab's query looks for by name */
const CALL_LOCK_NAME = "stoat-voice-call";

/** One pending acquisition: the hold, the entry's own resolve, and its signal */
interface StoatLockEntry {
  stale: boolean;
  release: (() => void) | null;
  controller: AbortController | null;
}

/** The lock the manager handed back, as far as the port reads it */
export interface StoatLockGrant {
  name?: string;
  clientId?: string;
}

/** The options the ported acquisition passes */
export interface StoatLockOptions {
  mode?: string;
  signal?: AbortSignal;
}

/** `locks.query()`, as far as `heldByAnotherTab()` reads it */
export interface StoatLockSnapshot {
  held?: StoatLockGrant[];
}

/** `navigator.locks`, both members the port asks for */
export interface StoatLocksManager {
  request?: (
    name: string,
    options: StoatLockOptions,
    callback: (lock: StoatLockGrant) => unknown,
  ) => unknown;
  query?: () => Promise<StoatLockSnapshot>;
}

/** The manager, absent off the browser or on one without Web Locks */
const defaultLocks = (): StoatLocksManager | null => {
  const nav = typeof navigator === "undefined" ? null : navigator;
  const locks = nav ? nav.locks : null;
  return locks ? (locks as unknown as StoatLocksManager) : null;
};

/** A fresh controller, or null on an environment without one */
const defaultAbortController = (): AbortController | null =>
  typeof AbortController === "function" ? new AbortController() : null;

/** Everything a test can hand the call lock */
export interface StoatCallLockDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The Web Locks manager to acquire through; `navigator.locks` by default */
  locks?: () => StoatLocksManager | null;
  /** The controller to abort with; the real `AbortController` by default */
  abortController?: () => AbortController | null;
  /** Whether a call is live; the RTC state's own by default */
  inCall?: () => boolean;
  /** Whether a call is still being set up; the RTC state's own by default */
  connecting?: () => boolean;
}

/** The cross-tab active-call lock */
export interface StoatCallLock {
  /** Take the lock when a call is live, connecting, or a rejoin is in flight */
  sync(): void;
  /** Let go of the held lock and cancel the pending request */
  release(): void;
  /** Whether another tab holds the lock under a different client id */
  heldByAnotherTab(): Promise<boolean>;
  /** Whether the ladder is still trying: set on the first attempt, cleared on every
   * stop, a successful connect, or an auto-reconnect disable */
  setIntent(on: boolean): void;
  /** The ladder's intent, as `sync()` reads it */
  intent(): boolean;
  /** Unwind: let go of the lock */
  dispose(): void;
}

/** Build the cross-tab active-call lock over the outside world */
export function createStoatCallLock(deps?: StoatCallLockDeps): StoatCallLock {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const readLocks = deps?.locks ?? defaultLocks;
  const readAbort = deps?.abortController ?? defaultAbortController;
  const rtc = createStoatRtcState({ globals });
  const inCall = deps?.inCall ?? rtc.inCall;
  const connecting = deps?.connecting ?? rtc.connecting;

  let desired = false;
  let held = false;
  let heldRelease: (() => void) | null = null;
  let pending: StoatLockEntry | null = null;
  let clientId: string | null = null;
  let intent = false;

  function acquire(locks: StoatLocksManager): void {
    const entry: StoatLockEntry = {
      stale: false,
      release: null,
      controller: null,
    };
    let releaseFn: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => {
      releaseFn = resolve;
    });
    entry.release = releaseFn;
    entry.controller = readAbort();
    pending = entry;
    const options: StoatLockOptions = { mode: "exclusive" };
    if (entry.controller) options.signal = entry.controller.signal;
    if (!locks.request) return;
    let result: unknown;
    try {
      // `request()` is a host method, so it keeps its receiver: a detached copy loses
      // `this`, and a real manager answers an illegal invocation instead of the lock.
      result = locks.request(CALL_LOCK_NAME, options, (lock) => {
        if (pending === entry) pending = null;
        if (lock && lock.clientId) clientId = lock.clientId;
        if (entry.stale || !desired) return Promise.resolve();
        held = true;
        heldRelease = releaseFn;
        return hold;
      });
    } catch {
      entry.stale = true;
      if (pending === entry) pending = null;
      return;
    }
    Promise.resolve(result).then(
      () => {
        if (pending === entry) pending = null;
        if (heldRelease === releaseFn) {
          held = false;
          heldRelease = null;
        }
      },
      () => {
        if (pending === entry) pending = null;
      },
    );
  }

  function release(): void {
    if (pending) {
      const stale = pending;
      pending = null;
      stale.stale = true;
      try {
        if (stale.controller) stale.controller.abort();
      } catch {
        /* an already aborted controller raises nothing */
      }
    }
    if (held) {
      const releaseFn = heldRelease;
      held = false;
      heldRelease = null;
      try {
        if (releaseFn) releaseFn();
      } catch {
        /* a resolve the manager already settled raises nothing */
      }
    }
  }

  function sync(): void {
    try {
      // A successful connect hands the lock over to inCall(); an explicit
      // auto-reconnect disable drops any ladder intent.
      if (inCall()) intent = false;
      if (globals().__stoatAutoReconnect === false) intent = false;
      const locks = readLocks();
      if (!locks || typeof locks.request !== "function") return;
      const want = inCall() || connecting() || intent;
      desired = want;
      if (want) {
        if (!held && !pending) acquire(locks);
      } else {
        release();
      }
    } catch {
      /* the manager may not be there */
    }
  }

  async function heldByAnotherTab(): Promise<boolean> {
    try {
      const locks = readLocks();
      if (!locks || typeof locks.query !== "function") return false;
      const snap = await locks.query();
      const grants = snap && Array.isArray(snap.held) ? snap.held : [];
      for (const lock of grants) {
        if (!lock || lock.name !== CALL_LOCK_NAME) continue;
        if (clientId && lock.clientId === clientId) continue;
        return true;
      }
      return false;
    } catch {
      /* the query may not answer */
    }
    return false;
  }

  return {
    sync,
    release,
    heldByAnotherTab,
    setIntent: (on: boolean) => {
      intent = on;
    },
    intent: () => intent,
    dispose: release,
  };
}
