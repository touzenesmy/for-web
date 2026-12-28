/**
 * The server-imposed mute and deafen mirrors and the icons they paint, ported from
 * the patch-web `patch-voiceadmin.js` bundle patch's "server mute", "server deafen"
 * and "server-imposed mute/deafen icons" sections: the admin service holds which
 * users a server has muted or deafened, so the client mirrors `GET /server-mute`
 * and `GET /server-deafen` every 2.5 s — a mirror of the service's answer, never a
 * second authority — so the icons turn within one tick of a post, the context menu
 * can pick "Server mute" or "Server unmute" per row without a round trip, and the
 * sidebar row can read the same flags.
 *
 * The renderer only touches the rendered DOM, so it cannot break joining the way
 * the old minified-React patch did. Server-muted rows carry a red `mic_off`,
 * server-deafened rows a red `headset_off`; a row that is muted or deafened by the
 * member's own switch carries the same icon in the normal colour, derived as "the
 * voice state says so, no server flag". The member's own call-bar mic and headset
 * buttons go red while the server holds that state for them.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`, `setInterval`,
 *     `location` and the bundle's own `call()` directly; `globals()`, `document`,
 *     `timers`, `local`, `fetch`, `call` and `pathname` are injected, and
 *     `dispose()` clears the 2.5 s interval
 *   - the patch reassigned `window.__stoatServerMutedByServer` to a fresh `Map` on
 *     every refresh; the port mutates the map in place so the identity the
 *     installer publishes never changes
 *   - the patch read `(row.innerText || "")` to decide when the row climb had
 *     reached text; jsdom has no `innerText`, so the port falls back to
 *     `textContent`, which is what the climb needs in a test
 *   - the patch assigned `window.__stoatServerId()` into a `sid` local before the
 *     row walk and never read it; the port drops the line, since `serverFlag()`
 *     resolves the server on every call anyway
 *   - the patch read `row.closest ? row.closest("#floating") : null` to fail open
 *     on a document without it; every `Element` here has `closest()`
 */

import type {
  StoatVoiceAdminCall,
  StoatVoiceAdminFetch,
} from "./stoatVoiceAdminCore";
import { stoatVoiceAdminCall } from "./stoatVoiceAdminCore";
import type {
  StoatFlagChannelView,
  StoatServerFlagKind,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
  StoatVoiceParticipantView,
} from "./stoatVoiceAdminGlobals";
import {
  AUTH_KEY,
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How often both mirrors refresh, ms */
const SYNC_MS = 2500;

/** The two endpoints the mirrors read */
const MUTE_PATH = "/server-mute";
const DEAFEN_PATH = "/server-deafen";

/** How far up the DOM the row climb goes */
const ROW_CLIMB = 10;

/** The icon the mute state carries */
const ICON_MUTE = "mic_off";

/** The icon the deafen state carries */
const ICON_DEAF = "headset_off";

/** The class the icon font uses */
const ICON_CLASS = "material-symbols-outlined";

/** The attribute the injected icons are marked with */
const ICON_ATTR = "data-stoat-sb-icon";

/** The colour a server-imposed state paints in */
const ICON_RED = "var(--md-sys-color-error)";

/** The size the injected icon is drawn at */
const ICON_FONT_SIZE = "16px";

/** The gap the injected icon keeps from the text */
const ICON_MARGIN = "2px";

/** The avatar src the renderer looks for */
const AVATAR_SELECTOR = "img[src*='/users/']";

/** The user id an avatar `src` points at */
const USER_ID = /\/users\/([A-Za-z0-9_-]+)\//;

/** The route the server id falls back to */
const SERVER_ROUTE = /^\/server\/([^/]+)/;

/** A user's voice state, as `voiceStateOf()` reads it */
interface StoatVoiceState {
  publishing: boolean | null;
  receiving: boolean | null;
}

/** Everything a test can hand the server-flag module */
export interface StoatServerFlagsDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document to render the icons in; `document` by default */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `localStorage`, where the session token and the identity live */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through, for the default `call` */
  fetch?: StoatVoiceAdminFetch;
  /** The GET the mirrors read through; `stoatVoiceAdminCall()` by default */
  call?: StoatVoiceAdminCall;
  /** `location.pathname`, for the server id fallback */
  pathname?: () => string;
}

/** The server-flag mirrors, their predicates and the icon renderer */
export interface StoatServerFlags {
  /** The union of the server-muted ids, `GET /server-mute`'s `muted` */
  readonly muted: Set<string>;
  /** The union of the server-deafened ids, `GET /server-deafen`'s `deafened` */
  readonly deafened: Set<string>;
  /** The per-server mute sets, `GET /server-mute`'s `servers` */
  readonly mutedByServer: Map<string, Set<string>>;
  /** The per-server deafen sets, `GET /server-deafen`'s `servers` */
  readonly deafenedByServer: Map<string, Set<string>>;
  /** Whether one user is server-muted, on one server or on any */
  isServerMuted(userId: string, serverId?: string | null): boolean;
  /** Whether one user is server-deafened, on one server or on any */
  isServerDeafened(userId: string, serverId?: string | null): boolean;
  /** One `GET /server-mute`, then the icons */
  refreshMute(): Promise<void>;
  /** One `GET /server-deafen`, then the icons */
  refreshDeafen(): Promise<void>;
  /** Paint the icons over whatever the document holds */
  syncIcons(): void;
  /** The server the current channel belongs to, or the one the route says */
  serverId(): string | null;
  /** The identity of the local participant, from `localStorage.auth` */
  selfId(): string | null;
  /** Whether one user carries a server-imposed flag, straight off the mirrors */
  serverFlag(userId: string, kind: StoatServerFlagKind): boolean;
  /** `serverFlag(selfId(), kind)` */
  selfFlag(kind: StoatServerFlagKind): boolean;
  /** Unwind: the 2.5 s interval */
  dispose(): void;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The pathname the server id falls back to */
const defaultPathname = (): string =>
  typeof location === "undefined" ? "" : location.pathname;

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

/** `localStorage`, where the auth lives, or the empty store off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The voice participants a channel view holds, or null when it has none */
const participantsOf = (
  item: unknown,
): Map<string, StoatVoiceParticipantView> | null => {
  const found = (item as StoatFlagChannelView | null | undefined)
    ?.voiceParticipants;
  return found && typeof found.get === "function" ? found : null;
};

/** Build the mirrors, the predicates and the renderer over the outside world */
export function createStoatServerFlags(
  deps?: StoatServerFlagsDeps,
): StoatServerFlags {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const local = deps?.local ?? defaultLocal();
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const pathname = deps?.pathname ?? defaultPathname;
  const call = deps?.call ?? stoatVoiceAdminCall({ local, fetch: deps?.fetch });

  const muted = new Set<string>();
  const deafened = new Set<string>();
  const mutedByServer = new Map<string, Set<string>>();
  const deafenedByServer = new Map<string, Set<string>>();
  let timer: StoatVoiceAdminTimerHandle | null = null;

  async function mirror(
    path: string,
    field: "muted" | "deafened",
    union: Set<string>,
    byServer: Map<string, Set<string>>,
  ): Promise<void> {
    try {
      const payload = (await call(path)) as Record<string, unknown> | null;
      const listed = payload?.[field];
      const next = new Set<string>(
        Array.isArray(listed) ? (listed as string[]) : [],
      );
      union.clear();
      for (const id of next) union.add(id);
      byServer.clear();
      const servers = payload?.servers;
      if (servers && typeof servers === "object") {
        for (const sid of Object.keys(servers)) {
          const entries = (servers as Record<string, unknown>)[sid];
          byServer.set(
            sid,
            new Set<string>(
              Array.isArray(entries) ? (entries as string[]) : [],
            ),
          );
        }
      }
      try {
        syncIcons();
      } catch {
        /* a renderer that threw leaves the icons one tick stale */
      }
    } catch {
      /* a failed GET leaves the previous mirror in place */
    }
  }

  function refreshMute(): Promise<void> {
    return mirror(MUTE_PATH, "muted", muted, mutedByServer);
  }

  function refreshDeafen(): Promise<void> {
    return mirror(DEAFEN_PATH, "deafened", deafened, deafenedByServer);
  }

  function isServerMuted(userId: string, serverId?: string | null): boolean {
    try {
      const by = serverId ? mutedByServer.get(serverId) : undefined;
      if (by) return by.has(userId);
    } catch {
      /* the map may not be there */
    }
    return muted.has(userId);
  }

  function isServerDeafened(userId: string, serverId?: string | null): boolean {
    try {
      const by = serverId ? deafenedByServer.get(serverId) : undefined;
      if (by) return by.has(userId);
    } catch {
      /* the map may not be there */
    }
    return deafened.has(userId);
  }

  function serverId(): string | null {
    try {
      const cid = globals().__stoatRtc?.channel?.();
      const id = cid ? cid.id || cid._id : null;
      const found = (id && globals().__stoatState?.channels?.get?.(id)) as
        | StoatFlagChannelView
        | null
        | undefined;
      if (found) {
        const raw = found.serverId || found.server_id || found.server;
        if (raw) {
          if (typeof raw === "object") {
            const object = raw as { id?: unknown; _id?: unknown };
            const resolved = object.id || object._id;
            return resolved ? String(resolved) : null;
          }
          return String(raw);
        }
      }
    } catch {
      /* the store may not have the channel */
    }
    try {
      const match = SERVER_ROUTE.exec(pathname());
      if (match) return decodeURIComponent(match[1]);
    } catch {
      /* a pathname that cannot be decoded */
    }
    return null;
  }

  function selfId(): string | null {
    try {
      const auth = JSON.parse(local.getItem(AUTH_KEY) ?? "null") as {
        session?: { userId?: unknown };
      };
      const id = auth?.session?.userId;
      return id ? String(id) : null;
    } catch {
      /* no auth, or one the parse cannot read */
    }
    return null;
  }

  function voiceStateOf(userId: string): StoatVoiceState | null {
    try {
      const list = globals().__stoatState?.channels?.toList?.() ?? [];
      for (const item of list) {
        const vp = participantsOf(item);
        if (!vp) continue;
        const found = vp.get(userId);
        if (!found) continue;
        return {
          publishing: found.isPublishing ? !!found.isPublishing() : null,
          receiving: found.isReceiving ? !!found.isReceiving() : null,
        };
      }
    } catch {
      /* the store may not have the channels */
    }
    return null;
  }

  function ensureIcon(
    row: Element,
    kind: StoatServerFlagKind,
    present: boolean,
    red: boolean,
  ): void {
    try {
      const name = kind === "mute" ? ICON_MUTE : ICON_DEAF;
      let mine = row.querySelector<HTMLElement>(`[${ICON_ATTR}="${kind}"]`);
      const stock = [
        ...row.querySelectorAll<HTMLElement>(`.${ICON_CLASS}`),
      ].find(
        (el) => el.textContent.trim() === name && !el.hasAttribute(ICON_ATTR),
      );
      if (present) {
        if (stock) {
          stock.style.color = red ? ICON_RED : "";
          mine?.remove();
          return;
        }
        if (!mine) {
          if (!doc) return;
          const created = doc.createElement("span");
          created.className = ICON_CLASS;
          created.setAttribute(ICON_ATTR, kind);
          created.textContent = name;
          created.style.fontSize = ICON_FONT_SIZE;
          created.style.marginLeft = ICON_MARGIN;
          created.style.verticalAlign = "middle";
          row.append(created);
          mine = created;
        }
        mine.style.color = red ? ICON_RED : "";
      } else {
        mine?.remove();
        if (stock) stock.style.color = "";
      }
    } catch {
      /* one row that threw leaves its icon one tick stale */
    }
  }

  function syncIcons(): void {
    try {
      const isMuted = globals().__stoatIsServerMuted;
      const isDeaf = globals().__stoatIsServerDeafened;
      if (typeof isMuted !== "function" || typeof isDeaf !== "function") return;
      if (!doc) return;
      try {
        for (const img of doc.querySelectorAll(AVATAR_SELECTOR)) {
          const match = USER_ID.exec(img.getAttribute("src") ?? "");
          if (!match) continue;
          const uid = match[1];
          let row = img.parentElement;
          for (let up = 0; up < ROW_CLIMB && row; up++) {
            if ((row.innerText ?? row.textContent ?? "").trim().length > 0)
              break;
            row = row.parentElement;
          }
          if (!row) continue;
          // The floating call card is not a control row: the preview's avatar
          // climbs to the Preview, and an icon appended there is a fifth flex child
          // in the fixed 120 px card, which squeezes the subtitle from 20 px to
          // 10 px and clips it.
          if (row.closest("#floating")) continue;
          const sm = serverFlag(uid, "mute");
          const sd = serverFlag(uid, "deafen");
          const vs = voiceStateOf(uid);
          const selfMuted = !!vs && vs.publishing === false && !sm;
          const selfDeaf = !!vs && vs.receiving === false && !sd;
          ensureIcon(row, "mute", sm || selfMuted, sm);
          ensureIcon(row, "deafen", sd || selfDeaf, sd);
        }
      } catch {
        /* one image that threw leaves its row one tick stale */
      }
      const self = selfId();
      if (self) {
        const smSelf = serverFlag(self, "mute");
        const sdSelf = serverFlag(self, "deafen");
        try {
          for (const button of doc.querySelectorAll("button")) {
            const ic = button.querySelector<HTMLElement>(`.${ICON_CLASS}`);
            if (!ic) continue;
            const text = ic.textContent.trim();
            if (text === "mic" || text === ICON_MUTE)
              ic.style.color = smSelf ? ICON_RED : "";
            if (text === "headset" || text === ICON_DEAF)
              ic.style.color = sdSelf ? ICON_RED : "";
          }
        } catch {
          /* a button that threw leaves its icon one tick stale */
        }
      }
    } catch {
      /* a sync that threw leaves the icons one tick stale */
    }
  }

  function serverFlag(userId: string, kind: StoatServerFlagKind): boolean {
    try {
      const fn =
        kind === "deafen"
          ? globals().__stoatIsServerDeafened
          : globals().__stoatIsServerMuted;
      if (typeof fn !== "function" || !userId) return false;
      return fn(String(userId), serverId()) === true;
    } catch {
      /* a predicate that threw */
    }
    return false;
  }

  function selfFlag(kind: StoatServerFlagKind): boolean {
    const self = selfId();
    return self ? serverFlag(self, kind) : false;
  }

  function dispose(): void {
    if (timer) timers.clearInterval(timer);
    timer = null;
  }

  timer = timers.interval(() => {
    refreshMute();
    refreshDeafen();
  }, SYNC_MS);

  refreshDeafen();

  return {
    muted,
    deafened,
    mutedByServer,
    deafenedByServer,
    isServerMuted,
    isServerDeafened,
    refreshMute,
    refreshDeafen,
    syncIcons,
    serverId,
    selfId,
    serverFlag,
    selfFlag,
    dispose,
  };
}
