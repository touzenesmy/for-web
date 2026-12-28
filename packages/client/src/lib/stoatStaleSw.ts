/**
 * The stale service-worker reload, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's self-update block: a stale cache used to leave
 * clients on old JS until they reloaded twice, so the check compares the build id the
 * bundle carries with the one `/build.txt` serves and reloads once when the two differ,
 * at most once a minute.
 *
 * Deviations from the patch:
 *   - the patch reached for `sessionStorage`, `fetch`, `location`, `Date.now()` and
 *     `console` directly; every read is an injected dep (`session`, `fetch`,
 *     `location`, `now`, `log`, `currentId`) with the browser default, so a test can
 *     inject plain objects and assert the log line
 *   - the patch inlined `BUILD`, the sha256 over the injected bundles computed at deploy
 *     time; the ported bundle carries the id `buildStamp.plugin.ts` defines at build
 *     time, so `currentId()` defaults to `stoatBuildId()`, which reads that constant and
 *     returns "" when a build did not define it
 *   - the patch ran the check inline in the one pass at load, as a promise it never
 *     awaited; `createStoatStaleSw()` returns a `check()` the installer calls once at
 *     install. Nothing is armed and nothing is written beyond the throttle key, so there
 *     is nothing for `dispose()` to unwind
 *
 * The minute-long throttle, the `?t=` param, the `no-store` cache, the trim, the
 * set-then-reload order and the swallowed failures are the patch's.
 */

import type { StoatVoiceAdminStorage } from "./stoatVoiceAdminGlobals";

/** Where the last reload is remembered */
const RELOAD_KEY = "stoat-reload-at";

/** How long a reload is remembered, ms */
const RELOAD_THROTTLE_MS = 60000;

/** The served build id */
const BUILD_PATH = "/build.txt";

/** The line the check raises */
const LOG_PREFIX = "[stoat-voice-admin]";

/** The response the check reads: `ok` and the body */
export interface StoatStaleSwResponse {
  ok: boolean;
  text(): Promise<string>;
}

/** The request the check sends */
export interface StoatStaleSwRequestInit {
  cache: string;
}

/** The fetch the served id is read through */
export type StoatStaleSwFetch = (
  url: string,
  init: StoatStaleSwRequestInit,
) => Promise<StoatStaleSwResponse>;

/** The window the check reloads through */
export interface StoatStaleSwLocation {
  reload(): void;
}

/** Everything the check reads from the outside world */
export interface StoatStaleSwDeps {
  /** The fetch to read the served id through; the real one by default */
  fetch?: StoatStaleSwFetch;
  /** `sessionStorage`, where the last reload is remembered */
  session?: StoatVoiceAdminStorage;
  /** The window to reload; `location` by default */
  location?: StoatStaleSwLocation;
  /** `Date.now()`, for the throttle */
  now?: () => number;
  /** The console line the reload raises; the real one by default */
  log?: (text: string) => void;
  /** The build id this bundle carries; the embedded constant by default */
  currentId?: () => string;
}

/** The stale service-worker check */
export interface StoatStaleSw {
  /** One comparison, at most once a minute */
  check(): Promise<void>;
}

/** The empty store, off the browser */
const emptySession = (): StoatVoiceAdminStorage => {
  let value: string | null = null;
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

/** `sessionStorage`, empty off the browser */
const defaultSession = (): StoatVoiceAdminStorage =>
  typeof sessionStorage === "undefined"
    ? emptySession()
    : (sessionStorage as unknown as StoatVoiceAdminStorage);

/** The real fetch */
const defaultFetch: StoatStaleSwFetch = (url, init) =>
  fetch(url, {
    cache: init.cache as RequestCache,
  }) as Promise<StoatStaleSwResponse>;

/** The real console */
const defaultLog = (text: string): void => {
  if (typeof console !== "undefined") console.log(text);
};

/** `location`, a no-op off the browser */
const defaultLocation = (): StoatStaleSwLocation =>
  typeof location === "undefined" ? { reload: () => undefined } : location;

/** The build id the bundle carries, or "" when the build did not define it */
export const stoatBuildId = (): string =>
  typeof __STOAT_BUILD_ID__ === "string" ? __STOAT_BUILD_ID__ : "";

/** Build the check over the outside world */
export function createStoatStaleSw(deps?: StoatStaleSwDeps): StoatStaleSw {
  const fetchBuild = deps?.fetch ?? defaultFetch;
  const session = deps?.session ?? defaultSession();
  const win = deps?.location ?? defaultLocation();
  const now = deps?.now ?? (() => Date.now());
  const log = deps?.log ?? defaultLog;
  const currentId = deps?.currentId ?? stoatBuildId;

  async function check(): Promise<void> {
    try {
      const last = Number(session.getItem(RELOAD_KEY) ?? "0");
      if (now() - last < RELOAD_THROTTLE_MS) return;
      const res = await fetchBuild(BUILD_PATH + "?t=" + now(), {
        cache: "no-store",
      });
      if (!res.ok) return;
      const served = (await res.text()).trim();
      const current = currentId();
      if (!served || served === current) return;
      log(
        LOG_PREFIX +
          " new build " +
          served +
          " (running " +
          current +
          "), reloading",
      );
      session.setItem(RELOAD_KEY, String(now()));
      win.reload();
    } catch {
      /* the served id may be gone, or the store or the window may be */
    }
  }

  return { check };
}
