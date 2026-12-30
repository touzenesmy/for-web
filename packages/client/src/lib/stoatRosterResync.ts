/**
 * The roster resync, ported from the patch-web `patch-voiceadmin.js` bundle patch's
 * "roster resync" section: `channel.voiceParticipants` is fed only by the join and
 * leave events and by a full channel refetch, so one dropped leave leaves a ghost in
 * this client until it reloads — seen 2026-12-06, a user showed in the channel while
 * LiveKit had 0 rooms and Redis was clean. The pass reconciles the client's own
 * rosters against the SFU, which is the authority: on socket (re)connect, when the
 * tab becomes visible, and every 5 minutes. Removal needs two consecutive misses, so
 * a join that has not reached the SFU yet is never dropped, and the local user's own
 * entry is left to the voice state logic.
 *
 * The payload also answers which guilds the roster covered, `servers`: a channel is
 * only trimmed when its own guild is one of them, because the endpoint lists the
 * rooms of the guilds the caller moderates and a moderator of one guild never trims
 * another guild's channels. A channel whose `serverId` is missing or uncovered is
 * skipped entirely — no miss counted, no deletion — and a payload that carries no
 * `servers` array at all (an older backend) removes nothing: the coverage is unknown,
 * so the pass fails safe.
 *
 * The patch is a section of one bundle: the 5-minute interval the patch armed at the
 * end of the section is armed by the factory, and `dispose()` clears it, the hook timer
 * and the visibility listener too. A hook arms its pass through one tracked handle, so a
 * `connected` and a `visibilitychange` inside the same window raise one pass rather than
 * two. The `connected` hook cannot be unsubscribed — `StoatStateView.on()` returns void —
 * so `dispose()` leaves the listener and clears the timer it armed.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`, `fetch` and
 *     `setInterval` directly; `globals()`, `document`, `local`, `fetch` and `timers`
 *     are injected, so a test can inject plain objects and fake timers
 *   - the patch armed each hook's `setTimeout` anonymously, so a `connected` and a
 *     `visibilitychange` inside the same window raised two passes and neither could be
 *     cancelled; the port arms both through one handle, so the second replaces the first
 *     and `dispose()` cancels it
 *   - the pass reads `GET /state` through `StoatVoiceAdminFetch` rather than the
 *     shared `stoatVoiceAdminCall()`, which throws on a non-ok status and so cannot
 *     report the `{error: res.status}` the pass returns
 *   - the patch sent the GET with no `method` and no session-token header when there
 *     was no auth; the port sends `method: "GET"` and an empty token, so the request
 *     is the same shape every time
 *   - `window.__stoatTrace("roster:resync", …)` was a bundle-level arrow the section
 *     shared; the port reads it off the globals on the pass that drops a ghost
 *   - `state().channels.toList()` is read through `StoatStateView`, so the roster is
 *     narrowed channel by channel, and `cid` is `""` when a channel carries neither
 *     `id` nor `_id`, which keeps `live.get()` a string lookup
 */

import type {
  StoatVoiceAdminFetch,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import type {
  StoatRosterResyncResult,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminSessionToken,
  stoatVoiceAdminTimers,
  stoatVoiceAdminUserId,
} from "./stoatVoiceAdminGlobals";

/** Where the admin endpoints live */
const ADMIN_BASE = "/voice-admin";

/** How often the pass runs, ms */
const RESYNC_MS = 300000;

/** How long after a socket (re)connect the pass runs, ms */
const CONNECT_HOOK_MS = 3000;

/** How long after the tab becomes visible the pass runs, ms */
const VISIBLE_HOOK_MS = 2000;

/** Consecutive misses before a ghost is dropped */
const GHOST_MISSES = 2;

/** The endpoint the roster is read from */
const STATE_PATH = "/state";

/** The ring entry one dropping pass writes */
const TRACE_RESYNC = "roster:resync";

/** One room the SFU reported: the channel and the users in it, both untyped */
interface StoatRosterRoom {
  channel?: unknown;
  users?: unknown;
}

/** A channel the client's own store carries, as far as the pass reads it */
interface StoatRosterChannel {
  id?: string;
  _id?: string;
  serverId?: string;
  voiceParticipants?: Map<string, unknown> | null;
}

/** Everything a test can hand the roster resync */
export interface StoatRosterResyncDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The document to listen on; `document` by default, null off the browser */
  document?: Document | null;
  /** `localStorage`, where the session token and the identity live */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** The roster resync: one pass over the roster, and the three hooks */
export interface StoatRosterResync {
  /** One pass: reconcile against the SFU, dropping a ghost on its second miss */
  resync(): Promise<StoatRosterResyncResult>;
  /** Unwind: the 5-minute interval, the hook timers and the listener */
  dispose(): void;
}

/** The empty store, off the browser */
const emptyStorage = (): StoatVoiceAdminStorage => {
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

/** The store for a key, empty off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The real fetch */
const defaultFetch: StoatVoiceAdminFetch = (url, init) =>
  fetch(url, init) as Promise<StoatVoiceAdminResponse>;

/** The rooms the pass read, whatever shape the body carried */
const roomsOf = (payload: unknown): StoatRosterRoom[] => {
  if (typeof payload !== "object" || payload === null) return [];
  const rooms = (payload as Record<string, unknown>)["rooms"];
  if (!Array.isArray(rooms)) return [];
  return rooms.filter(
    (room): room is StoatRosterRoom =>
      typeof room === "object" && room !== null,
  );
};

/**
 * The guild ids the roster covered, or null when the payload carries no `servers`
 * array: an older backend says nothing about coverage, and a pass that does not know
 * what it covered trims nothing.
 */
const serversOf = (payload: unknown): Set<string> | null => {
  if (typeof payload !== "object" || payload === null) return null;
  const servers = (payload as Record<string, unknown>)["servers"];
  if (!Array.isArray(servers)) return null;
  return new Set(
    servers.filter((server): server is string => typeof server === "string"),
  );
};

/** The ids of one room's users */
const idsOf = (users: unknown): Set<string> => {
  const ids = new Set<string>();
  for (const user of Array.isArray(users) ? users : []) {
    const id =
      typeof user === "object" && user !== null
        ? (user as Record<string, unknown>)["id"]
        : undefined;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
};

/** Build the roster resync over the outside world */
export function createStoatRosterResync(
  deps?: StoatRosterResyncDeps,
): StoatRosterResync {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const local = deps?.local ?? defaultLocal();
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const fetchAdmin = deps?.fetch ?? defaultFetch;

  /** `localStorage.auth`, `session.token`, or null */
  const token = (): string | null => stoatVoiceAdminSessionToken(local);

  /** `localStorage.auth`, `session.userId`, or null */
  const userId = (): string | null => stoatVoiceAdminUserId(local);

  /** The client's own rosters, which the pass walks to find a ghost */
  const roster = (): StoatRosterChannel[] => {
    const list = globals().__stoatState?.channels?.toList?.() ?? [];
    return list.filter(
      (channel): channel is StoatRosterChannel =>
        typeof channel === "object" && channel !== null,
    );
  };

  const ghostMisses = new Map<string, number>();
  let hook: StoatVoiceAdminTimerHandle | null = null;
  let timer: StoatVoiceAdminTimerHandle | null = null;

  async function resync(): Promise<StoatRosterResyncResult> {
    try {
      const res = await fetchAdmin(ADMIN_BASE + STATE_PATH, {
        method: "GET",
        headers: { "X-Session-Token": token() ?? "" },
        body: undefined,
      });
      if (!res.ok) return { error: res.status };
      const payload = await res.json();
      const live = new Map<string, Set<string>>();
      for (const room of roomsOf(payload)) {
        const channel = typeof room.channel === "string" ? room.channel : "";
        live.set(channel, idsOf(room.users));
      }
      const covered = serversOf(payload);
      if (!covered) return { removed: 0 };
      const me = userId();
      let removed = 0;
      for (const channel of roster()) {
        const cid = channel.id || channel._id || "";
        const set = channel.voiceParticipants;
        if (!set || !set.size) continue;
        const sid = channel.serverId || "";
        if (!sid || !covered.has(sid)) continue;
        const here = live.get(cid) ?? new Set<string>();
        for (const uid of [...set.keys()]) {
          if (uid === me) continue;
          const key = cid + ":" + uid;
          if (here.has(uid)) {
            ghostMisses.delete(key);
            continue;
          }
          const misses = (ghostMisses.get(key) || 0) + 1;
          if (misses < GHOST_MISSES) {
            ghostMisses.set(key, misses);
            continue;
          }
          ghostMisses.delete(key);
          try {
            set.delete(uid);
            removed += 1;
          } catch {
            /* the store may not let the ghost go */
          }
        }
      }
      if (removed) globals().__stoatTrace?.(TRACE_RESYNC, { removed });
      return { removed };
    } catch (e) {
      return { error: String(e).slice(0, 80) };
    }
  }

  /** Arm one pass, replacing the one already armed */
  const armHook = (ms: number): void => {
    if (hook) timers.clearTimeout(hook);
    hook = timers.timeout(() => {
      void resync();
    }, ms);
  };

  const onVisible = (): void => {
    if (doc?.visibilityState !== "visible") return;
    armHook(VISIBLE_HOOK_MS);
  };

  function dispose(): void {
    if (timer) timers.clearInterval(timer);
    timer = null;
    if (hook) timers.clearTimeout(hook);
    hook = null;
    if (doc) doc.removeEventListener("visibilitychange", onVisible);
  }

  try {
    const client = globals().__stoatState;
    if (client && typeof client.on === "function") {
      client.on("connected", () => {
        armHook(CONNECT_HOOK_MS);
      });
    }
  } catch {
    /* the client may not be published yet */
  }

  doc?.addEventListener("visibilitychange", onVisible);

  timer = timers.interval(() => {
    void resync();
  }, RESYNC_MS);

  return { resync, dispose };
}
