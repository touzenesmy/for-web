/**
 * The voice-admin dialogs and the four context-menu actions, ported from the
 * patch-web `patch-voiceadmin.js` bundle patch's `window.__voiceAdminUI` section:
 * the AFK settings dialog — the channel picker, the two timings, the mute-in-AFK
 * checkbox and the per-second rebuild that picks up a channel created while the
 * dialog is open — the move dialog a sidebar row raises for one user, and the
 * actions the context menus raise: the notice, the disconnect, the allow-speech
 * in AFK, and the two server flags, which mirror `__stoatServerMuted` /
 * `__stoatServerDeafened` and ask the icon sync to refresh.
 *
 * `window.__voiceAdminUI` is the whole section: `notice(title, message)` raises the
 * error card the roster rows fall back to, `afkSettings()` raises the settings
 * dialog, `pickMove(from, userId)` raises the move dialog, `kick(channel, userId,
 * seconds)` disconnects one user from the call — the service blocks rejoining for
 * the given number of seconds, so the toast says how long — `allowAfk(userId)` lets
 * one user speak again while they sit in AFK, and `serverMute` / `deafen` post the
 * two server-imposed flags and mirror them locally.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`, `fetch`,
 *     `location.pathname`, `setInterval()` and `clearInterval()` directly; `globals()`,
 *     `document`, `local`, `fetch`, `pathname()`, `timers()` and the dialog are injected,
 *     and the dialog defaults to one built over the document
 *   - the patch's bundle-level `call(path, body)` became `stoatVoiceAdminPost()`, which
 *     posts a body and reads a bodyless one through the same `X-Session-Token` and the
 *     same `error` / status fallback
 *   - `notice()` is the dialog's own `error()` card — the patch's `errCard()` and the
 *     dialog's are byte-identical in DOM shape, so the UI section raises notices through
 *     the dialog rather than through a second copy
 *   - the patch read the channel and user names off the bundle's own `chanName()` /
 *     `userName()`; the dialogs resolve them through module-locals over `__stoatState`,
 *     so this module does not depend on the admin core for names
 *   - `serverMute()` and `deafen()` were two copies of one body; `serverFlag()` serves
 *     both, taking the kind, which picks the endpoint, the payload key, the two mirrors
 *     and the two toast lines
 *   - the patch resolved the server off `__vaLastM.server` and then off the route; the
 *     route read goes through the injected `pathname()`
 *   - `afkSettings()` armed its 1 s sync interval with no teardown, and closed the dialog
 *     through the bundle's `close()`; `dispose()` clears the interval and closes the dialog,
 *     and the sync tick also clears it once the card is off the document
 *   - the save toast interpolated the raw `saved.timeoutMin`; this narrows the field through
 *     `numberOf()`, so a stringly response still reads as the number of minutes it is
 *   - `afkSettings()` reads `document.createElement()` off a live document; with no document
 *     to build in it returns after reading the config, the way the dialog does
 */

import type {
  StoatVoiceAdminDialog,
  StoatVoiceAdminFetch,
  StoatVoiceAdminPost,
} from "./stoatVoiceAdminCore";
import {
  createStoatVoiceAdminDialog,
  stoatVoiceAdminPost,
} from "./stoatVoiceAdminCore";
import type {
  StoatServerFlagKind,
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
  StoatVoiceAdminUi,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** How often the channel picker is rebuilt while the settings dialog is open, ms */
const AFK_SYNC_MS = 1000;

/** Everything the UI reads from the outside world */
export interface StoatVoiceAdminUiDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The dialog to raise the cards in; one built over `document` by default */
  dialog?: StoatVoiceAdminDialog;
  /** The POST the endpoints go through; `stoatVoiceAdminPost()` by default */
  call?: StoatVoiceAdminPost;
  /** The document to build the form in; `document` by default, null off the browser */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** `location.pathname`, for the server the route says */
  pathname?: () => string;
  /** `localStorage`, where the session token lives */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** The module: the view the installer publishes and the one thing to unwind */
export interface StoatVoiceAdminUiModule {
  /** `window.__voiceAdminUI` */
  view: StoatVoiceAdminUi;
  /** Unwind: the settings dialog's sync interval, then the open dialog */
  dispose(): void;
}

/** A channel, as the dialogs read it: the id under either spelling, the name and
 * the server it belongs to under any of its three spellings */
interface StoatChannelView {
  id?: unknown;
  _id?: unknown;
  name?: unknown;
  serverId?: unknown;
  server_id?: unknown;
  server?: unknown;
}

/** `GET /voice-admin/afk`: the settings the dialog reads and writes back */
interface StoatAfkConfigView {
  channel?: unknown;
  timeoutMin?: unknown;
  tickSec?: unknown;
  mute?: unknown;
}

/** A room of `GET /voice-admin/state`: the channel the users sit in and their ids */
interface StoatMoveRoomView {
  channel?: unknown;
  users?: unknown;
}

/** One channel the move dialog offers, with the store object behind it */
interface StoatMoveChannel {
  id: string;
  name: string;
  view: StoatChannelView | null;
}

/** One channel the settings dialog offers */
interface StoatChannelOption {
  id: string;
  name: string;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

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

/** `localStorage`, empty off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The pathname the server falls back to, empty off the browser */
const defaultPathname = (): string =>
  typeof location === "undefined" ? "" : location.pathname;

/** One string field of a value the store did not type, `null` when it is not one */
const textOf = (source: unknown, key: string): string | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
};

/** One field of a value the store did not type, whatever it holds */
const fieldOf = (source: unknown, key: string): unknown =>
  typeof source === "object" && source !== null
    ? (source as Record<string, unknown>)[key]
    : undefined;

/** The number a field of an untyped response carries, `null` when it is not one */
const numberOf = (source: unknown, key: string): number | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "number" ? value : null;
};

/** The array a field holds, empty when it holds no array */
const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** The id a value carries under either spelling, `null` when it carries none */
const idOf = (value: unknown): string | null => {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (typeof value !== "object") return null;
  const id = fieldOf(value, "id") ?? fieldOf(value, "_id");
  return typeof id === "string" && id ? id : null;
};

/** The first id any of the candidates carries, `null` when none does */
const firstId = (...candidates: unknown[]): string | null => {
  for (const candidate of candidates) {
    const id = idOf(candidate);
    if (id) return id;
  }
  return null;
};

/** A value, read as a channel */
const channelOf = (value: unknown): StoatChannelView | null =>
  typeof value === "object" && value !== null
    ? (value as StoatChannelView)
    : null;

/** Whether a channel's own store object carries a `voice` field */
const hasVoice = (value: unknown): boolean =>
  typeof value === "object" && value !== null && "voice" in value;

/** The id the route says, `null` when it does not carry one */
const serverFromPath = (pathname: string): string | null => {
  const found = /\/server\/([^/]+)/.exec(pathname || "");
  return found ? found[1] : null;
};

/** The message a throw carries */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The id a name falls back to */
const shortId = (id: string): string => String(id).slice(0, 8) + "…";

/** Whether one of the select's options holds the value */
const hasOption = (sel: HTMLSelectElement, value: string): boolean => {
  for (let i = 0; i < sel.options.length; i++) {
    if (sel.options.item(i)?.value === value) return true;
  }
  return false;
};

/** Build the dialogs over the outside world */
export function createStoatVoiceAdminUi(
  deps?: StoatVoiceAdminUiDeps,
): StoatVoiceAdminUiModule {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const pathname = deps?.pathname ?? defaultPathname;
  const call =
    deps?.call ??
    stoatVoiceAdminPost({
      local: deps?.local ?? defaultLocal(),
      fetch: deps?.fetch,
    });
  const dialog = deps?.dialog ?? createStoatVoiceAdminDialog({ document: doc });

  let afkTimer: StoatVoiceAdminTimerHandle | null = null;

  /** `window.__stoatState`, the `Client` `src/lib/events/v1.ts` publishes */
  const client = (): StoatStateView | null | undefined =>
    globals().__stoatState;

  /** The channel's name, or its id when the store does not have it */
  function chanName(id: string): string {
    try {
      const found = client()?.channels?.get?.(id);
      return textOf(found, "name") ?? shortId(id);
    } catch {
      /* the store may not have the channel */
    }
    return shortId(id);
  }

  /** The user's display name, or their username, or their id */
  function userName(id: string): string {
    try {
      const found = client()?.users?.get?.(id);
      return (
        textOf(found, "displayName") ?? textOf(found, "username") ?? shortId(id)
      );
    } catch {
      /* the store may not have the user */
    }
    return shortId(id);
  }

  /** The channel's own store object, which carries the `voice` field */
  const underlying = (id: string): StoatChannelView | null => {
    try {
      return channelOf(client()?.channels?.getUnderlyingObject?.(id) ?? {});
    } catch {
      /* the store may not have the channel */
    }
    return null;
  };

  /** `window.__stoatToast(text)`, when there is one */
  const showToast = (text: string): void => {
    const toast = globals().__stoatToast;
    if (typeof toast === "function") toast(text);
  };

  /** `window.__stoatAfkChannel`, the channel the last successful read reported */
  const noteAfkChannel = (config: unknown): void => {
    globals().__stoatAfkChannel = textOf(config, "channel") ?? "";
  };

  async function afkSettings(): Promise<void> {
    let cfg: StoatAfkConfigView = { channel: "", timeoutMin: 15, tickSec: 30 };
    try {
      const read = await call("/afk", null);
      if (read && typeof read === "object") cfg = read as StoatAfkConfigView;
      noteAfkChannel(cfg);
    } catch (error) {
      dialog.error(
        "AFK settings",
        "could not read the current settings: " + messageOf(error),
      );
      return;
    }

    const d = doc;
    if (!d) return;

    const card = dialog.mk("div", "va-card");
    card.append(dialog.mk("p", "va-title", "AFK detection"));
    card.append(
      dialog.mk(
        "p",
        "va-sub",
        "Members are moved to AFK only if none of these is true: they spoke, they used their computer " +
          "(desktop app: any program, from the system idle time), they are presenting a screen share, " +
          "they are watching a share that is on screen, or their camera is on for under an hour.",
      ),
    );
    card.append(
      dialog.mk(
        "p",
        "va-sub",
        "Listening with the computer idle counts as AFK. In the browser, only input inside Stoat is visible; " +
          "the desktop app sends just the machine's idle time (one number; no keystrokes or window contents), " +
          "and only while you are in a call.",
      ),
    );
    const label = (text: string): HTMLElement => {
      const el = dialog.mk("p", "va-sub", text);
      el.style.margin = "10px 0 4px";
      return el;
    };

    card.append(label("AFK channel (voice channels only)"));
    const sel = d.createElement("select");
    sel.style.cssText =
      "width:100%;padding:8px 10px;border-radius:9px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;font:inherit";
    card.append(sel);
    const hint = dialog.mk("p", "va-sub", "");
    hint.style.margin = "6px 0 0";
    card.append(hint);

    /** The voice channels, in store order */
    const voiceChannels = (): StoatChannelOption[] => {
      const out: StoatChannelOption[] = [];
      try {
        for (const entry of listOf(client()?.channels?.toList?.() ?? [])) {
          const ch = channelOf(entry);
          const id = idOf(ch);
          if (!id) continue;
          if (!hasVoice(underlying(id))) continue;
          out.push({ id, name: textOf(ch, "name") ?? chanName(id) });
        }
      } catch {
        /* the store may not be there */
      }
      return out;
    };

    let lastSigOf = "";

    /** The picker and the hint, rebuilt when the list or the saved channel changes */
    const sync = (): void => {
      if (!card.isConnected) {
        if (afkTimer) timers.clearInterval(afkTimer);
        return;
      }
      const list = voiceChannels();
      const saved = textOf(cfg, "channel") ?? "";
      const sig = list.map((c) => c.id).join(",") + "|" + saved;
      if (sig === lastSigOf) return;
      lastSigOf = sig;
      const keep = sel.value || saved;
      sel.textContent = "";
      const off = d.createElement("option");
      off.value = "";
      off.textContent = "Disabled (no AFK channel)";
      sel.append(off);
      for (const c of list) {
        const opt = d.createElement("option");
        opt.value = c.id;
        opt.textContent = c.name;
        sel.append(opt);
      }
      if (saved && !list.some((c) => c.id === saved)) {
        const opt = d.createElement("option");
        opt.value = saved;
        opt.textContent = chanName(saved) + " (saved, but not a voice channel)";
        sel.append(opt);
      }
      sel.value = hasOption(sel, keep) ? keep : saved || "";
      hint.textContent = list.length
        ? "Only voice channels are listed. Missing one? It may be a text channel, or it will appear here within a second."
        : "No voice channels in this server yet — create one as a Voice channel.";
    };

    card.append(label("Move after (minutes)"));
    const mins = d.createElement("input");
    mins.type = "number";
    mins.min = "1";
    mins.max = "240";
    mins.value = String(cfg.timeoutMin || 15);
    mins.style.cssText = sel.style.cssText + ";box-sizing:border-box";
    card.append(mins);

    card.append(label("Check every (seconds)"));
    const tick = d.createElement("input");
    tick.type = "number";
    tick.min = "2";
    tick.max = "600";
    tick.value = String(cfg.tickSec || 30);
    tick.style.cssText = mins.style.cssText;
    card.append(tick);

    card.append(label("Mute in AFK"));
    const muteWrap = d.createElement("label");
    muteWrap.style.cssText =
      "display:flex;align-items:center;gap:8px;font:13px/1.4 system-ui,sans-serif;cursor:pointer";
    const muteBox = d.createElement("input");
    muteBox.type = "checkbox";
    muteBox.checked = cfg.mute !== false;
    muteWrap.append(
      muteBox,
      d.createTextNode(
        "Stop publishing (microphone, camera and screen share) while in AFK",
      ),
    );
    card.append(muteWrap);
    const muteHint = dialog.mk(
      "p",
      "va-sub",
      "Leaving AFK gives publishing back. A moderator can allow speech inside AFK; the rule then stays off until that member leaves.",
    );
    muteHint.style.margin = "4px 0 0";
    card.append(muteHint);

    const foot = dialog.mk("div", "va-foot");
    const err = dialog.mk("span", "va-err");
    const cancel = dialog.mk("button", "va-btn", "Cancel");
    cancel.onclick = dialog.close;
    const save = dialog.mk("button", "va-btn", "Save") as HTMLButtonElement;
    save.onclick = async () => {
      save.disabled = true;
      try {
        const saved = await call("/afk", {
          channel: sel.value,
          timeoutMin: Number(mins.value),
          tickSec: Number(tick.value),
          mute: muteBox.checked,
        });
        noteAfkChannel(saved);
        dialog.close();
        const after = textOf(saved, "channel") ?? "";
        const afterMin = numberOf(saved, "timeoutMin");
        showToast(
          after
            ? "AFK: idle members move to " +
                chanName(after) +
                " after " +
                (afterMin ?? "") +
                " min"
            : "AFK detection disabled",
        );
      } catch (error) {
        err.textContent = messageOf(error);
        save.disabled = false;
      }
    };
    foot.append(err, cancel, save);
    card.append(foot);
    dialog.open(card);
    sync();
    afkTimer = timers.interval(sync, AFK_SYNC_MS);
  }

  async function pickMove(
    origin: string | null,
    userId: string,
  ): Promise<void> {
    const rooms: StoatMoveRoomView[] = [];
    try {
      const read = await call("/state", null);
      for (const entry of listOf(fieldOf(read, "rooms"))) {
        if (typeof entry === "object" && entry !== null) {
          rooms.push(entry as StoatMoveRoomView);
        }
      }
    } catch (error) {
      dialog.error(
        "Move member",
        "could not read the call state: " + messageOf(error),
      );
      return;
    }

    let from = origin;
    if (!from) {
      const room = rooms.find((r) =>
        listOf(r.users).some((u) => fieldOf(u, "id") === userId),
      );
      from = textOf(room, "channel") ?? null;
    }

    const counts = new Map<string, number>();
    for (const room of rooms) {
      counts.set(textOf(room, "channel") ?? "", listOf(room.users).length);
    }

    let fromServer: string | null = null;
    try {
      const ch = from ? channelOf(client()?.channels?.get?.(from)) : null;
      const under = from ? underlying(from) : null;
      fromServer = firstId(
        ch?.serverId,
        ch?.server_id,
        ch?.server,
        under?.server,
        under?.serverId,
        under?.server_id,
      );
    } catch {
      /* the store may not have the channel */
    }

    const all: unknown[] = [];
    try {
      for (const entry of listOf(client()?.channels?.toList?.() ?? [])) {
        all.push(entry);
      }
    } catch {
      /* the store may not be there */
    }

    /** The channels that are not the one the user is in */
    const pickChannels = (voiceOnly: boolean): StoatMoveChannel[] => {
      const out: StoatMoveChannel[] = [];
      for (const entry of all) {
        const view = channelOf(entry);
        const id = idOf(view);
        if (!id || id === from) continue;
        if (voiceOnly && !hasVoice(underlying(id))) continue;
        out.push({ id, name: textOf(view, "name") ?? chanName(id), view });
      }
      return out;
    };

    let channels = pickChannels(true);
    if (!channels.length) channels = pickChannels(false);
    if (fromServer) {
      channels = channels.filter((c) => {
        const under = underlying(c.id);
        const cs = firstId(
          c.view?.serverId,
          c.view?.server_id,
          c.view?.server,
          under?.server,
          under?.serverId,
          under?.server_id,
        );
        return !cs || cs === fromServer;
      });
    }

    const card = dialog.mk("div", "va-card");
    card.append(
      dialog.mk("p", "va-title", "Move " + userName(userId)),
      dialog.mk("p", "va-sub", "Choose a voice channel"),
    );
    const list = dialog.mk("div", "va-list");
    for (const c of channels) {
      const btn = dialog.mk("button", "va-chan") as HTMLButtonElement;
      btn.dataset.to = c.id;
      btn.append(
        dialog.mk("span", "material-symbols-outlined", "volume_up"),
        dialog.mk("span", "va-name", c.name),
        dialog.mk(
          "span",
          "va-count",
          counts.get(c.id) ? String(counts.get(c.id)) : "",
        ),
      );
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          await call(
            "/move",
            from
              ? { from, to: c.id, user: userId }
              : { to: c.id, user: userId },
          );
          dialog.close();
        } catch (error) {
          err.textContent = "move failed: " + messageOf(error);
          btn.disabled = false;
        }
      };
      list.append(btn);
    }
    if (!channels.length)
      list.append(dialog.mk("p", "va-sub", "No other channel available."));
    const foot = dialog.mk("div", "va-foot");
    const err = dialog.mk("span", "va-err");
    const cancel = dialog.mk("button", "va-btn", "Cancel");
    cancel.onclick = dialog.close;
    foot.append(err, cancel);
    card.append(list, foot);
    dialog.open(card);
  }

  async function kick(
    channel: string | null,
    userId: string,
    seconds?: number | null,
  ): Promise<void> {
    try {
      const payload: Record<string, unknown> = { user: userId };
      if (channel) payload.channel = channel;
      if (seconds !== undefined && seconds !== null) payload.seconds = seconds;
      const j = await call("/kick", payload);
      const secs =
        numberOf(j, "seconds") ??
        (typeof seconds === "number" ? seconds : null);
      showToast(
        secs
          ? "Disconnected from voice (rejoin blocked for " + secs + " s)"
          : "Disconnected from voice",
      );
    } catch (error) {
      dialog.error("Disconnect member", "failed: " + messageOf(error));
    }
  }

  async function allowAfk(userId: string): Promise<void> {
    try {
      await call("/afk/allow", { user: userId });
      showToast("Speech allowed in AFK for this stay");
    } catch (error) {
      dialog.error("Allow speech in AFK", "failed: " + messageOf(error));
    }
  }

  async function serverFlag(
    userId: string,
    value: boolean,
    serverId: string | null | undefined,
    kind: StoatServerFlagKind,
  ): Promise<void> {
    const path = kind === "mute" ? "/server-mute" : "/server-deafen";
    const title = kind === "mute" ? "Server mute" : "Server deafen";
    try {
      const sid =
        serverId ||
        textOf(globals().__vaLastM, "server") ||
        serverFromPath(pathname()) ||
        null;
      const payload: Record<string, unknown> = { user: userId };
      payload[kind === "mute" ? "muted" : "deafened"] = value;
      if (sid) payload.server = sid;
      const j = await call(path, payload);
      const rsid = textOf(j, "server") ?? sid;
      const g = globals();
      const set =
        kind === "mute" ? g.__stoatServerMuted : g.__stoatServerDeafened;
      const by =
        kind === "mute"
          ? g.__stoatServerMutedByServer
          : g.__stoatServerDeafenedByServer;
      if (set) {
        if (value) set.add(userId);
        else set.delete(userId);
      }
      if (rsid && by) {
        const found = by.get(rsid);
        const next = found ?? new Set<string>();
        if (value) next.add(userId);
        else next.delete(userId);
        by.set(rsid, next);
      }
      const sync = g.__stoatServerFlagSync;
      if (typeof sync === "function") sync();
      showToast(
        kind === "mute"
          ? value
            ? "Server muted"
            : "Server unmuted"
          : value
            ? "Server deafened"
            : "Server undeafened",
      );
    } catch (error) {
      dialog.error(title, "failed: " + messageOf(error));
    }
  }

  function notice(title: string, message: string): void {
    dialog.error(title, message);
  }

  function dispose(): void {
    if (afkTimer !== null) {
      timers.clearInterval(afkTimer);
      afkTimer = null;
    }
    dialog.close();
  }

  return {
    view: {
      notice,
      afkSettings,
      pickMove,
      kick,
      allowAfk,
      serverMute: (userId, muted, serverId) =>
        serverFlag(userId, muted, serverId, "mute"),
      deafen: (userId, deafened, serverId) =>
        serverFlag(userId, deafened, serverId, "deafen"),
    },
    dispose,
  };
}
