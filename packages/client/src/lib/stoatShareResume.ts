/**
 * The one-click screen-share resume, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's "one-click screen-share resume" section:
 * the marker in `localStorage` that remembers the source the share is up on, the
 * one-second watch tick that keeps it stamped and drops it when the call comes
 * back without the share, the `getDisplayMedia()` wrapper that writes the marker
 * the moment a capture resolves, and the centred Resume/Dismiss prompt the
 * reconnect paths paint back into.
 *
 * A share that was up while connected is offered back once the call reconnects —
 * an update relaunch, a reload-rejoin or a transient reconnect. Nothing auto-captures:
 * `resume()` reuses the saved source through the shell hint (`native.screenPickerResume()`)
 * when the shell still remembers it and otherwise falls through to the normal picker,
 * and Dismiss, leaving the call, stopping the share, a stale or a wrong-account marker
 * all clear it. `__stoatShareRemember(source, quality, audio)` is the share button's own
 * call, which remembers the source the picker submitted before the share starts;
 * `__stoatOnVoiceConnected()` is what the connected path calls to repaint the prompt.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage`,
 *     `navigator.mediaDevices`, `Date.now()`, `setInterval()`, `setTimeout()` and
 *     `console` directly; `globals()`, `document`, `local()`, `mediaDevices()`, `timers()`,
 *     `now()` and `log()`/`warn()` are injected, and the two console lines carry no detail
 *   - `inCall()` and `channelId()` come from `createStoatRtcState()` unless a dep overrides
 *     them, `userId()` from `stoatVoiceAdminUserId()`, and `onChannelPage()` from the same
 *     RTC state the private `channelServerId()` reads the route through. The patch's
 *     `channelServerId(null, cid)` only ever passed a null channel, so this one takes the id
 *   - the patch's `callLockIntent` and `syncCallLock()` were the section's own locals; the
 *     injected `StoatCallLock` carries them as `setIntent(false)` and `sync()`
 *   - `shareActiveSince` is written on the transition to an active share and read nowhere in
 *     the patch, so it is dropped
 *   - `p.catch()` is read through `catchOf()`, which hands back the method bound to the
 *     value it came off, or null when the result carries no `catch`, where the patch let the
 *     missing method throw into its own catch
 *   - the section armed its interval, its four listeners and its prompt DOM with no teardown,
 *     and `__stoatShareResume` / `__stoatDisplayCapture` were plain window values; `dispose()`
 *     unwinds the interval, the hint timer, the listeners, the prompt element and the original
 *     `getDisplayMedia()`, and the installer deletes the three globals it published
 */

import type { StoatCallLock } from "./stoatCallLock";
import { createStoatCallLock } from "./stoatCallLock";
import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatActivityWindowView,
  StoatDisplayCapture,
  StoatFlagChannelView,
  StoatShareResumeRecord,
  StoatShareSourceView,
  StoatTraceChannel,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
  stoatVoiceAdminUserId,
  stoatVoiceAdminWindow,
} from "./stoatVoiceAdminGlobals";

/** Where the share marker lives */
const SHARE_RESUME_KEY = "stoat-screen-resume";

/** How long a share marker is honoured, ms */
const SHARE_RESUME_TTL = 600000;

/** How often the marker is re-stamped while the share is up, ms */
const SHARE_STAMP_MS = 15000;

/** How long a remembered source is offered back as-is, ms */
const SHARE_SOURCE_MS = 15000;

/** How long a share that never came up is given before the marker is dropped, ms */
const SHARE_PENDING_GRACE_MS = 5000;

/** How long the shell hint is left up before it is dropped, ms */
const SHARE_HINT_SETTLE_MS = 2000;

/** How often the marker and the prompt are re-checked, ms */
const SHARE_WATCH_MS = 1000;

/** The one-line console lines the dismissed and resumed lines carry */
export type StoatShareResumeLog = (text: string) => void;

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

/** The document the prompt is built in, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The window the unload listeners go on */
const defaultWindow = (): StoatActivityWindowView => stoatVoiceAdminWindow();

/** The clock the marker measures against */
const defaultNow = (): number => Date.now();

/** The console, for the resumed line */
const defaultLog: StoatShareResumeLog = (text) => {
  if (typeof console === "undefined") return;
  console.log(text);
};

/** The console, for the dismissed line */
const defaultWarn: StoatShareResumeLog = (text) => {
  if (typeof console === "undefined") return;
  console.warn(text);
};

/** `navigator.mediaDevices`, absent off the browser or without one */
const defaultMediaDevices = (): StoatMediaDevicesView | null => {
  const nav = typeof navigator === "undefined" ? null : navigator;
  const devices = nav ? nav.mediaDevices : null;
  return devices ? (devices as unknown as StoatMediaDevicesView) : null;
};

/** `navigator.mediaDevices`, as far as the hook reads it: the capture entry point
 * the wrapper replaces */
export interface StoatMediaDevicesView {
  getDisplayMedia?: (constraints?: unknown) => unknown;
}

/** The marker on a wrapper, so a second mount leaves the first one's alone */
interface StoatHookMarkedView {
  __stoatShareHook?: boolean;
}

/** The stream a capture resolved to, as far as the source fallback reads it */
export interface StoatMediaStreamView {
  getVideoTracks?: () => unknown[];
  getAudioTracks?: () => unknown[];
}

/** The first video track of a capture, which carries the source id and label */
export interface StoatMediaTrackView {
  id?: unknown;
  label?: unknown;
  getSettings?: () => unknown;
}

/** What the track's own settings said about the surface it came from */
export interface StoatMediaSettingsView {
  displaySurface?: unknown;
}

/** The room's local participant, which is where the share is published */
export interface StoatLocalParticipantView {
  isScreenShareEnabled?: unknown;
  getTrackPublication?: (name: string) => unknown;
}

/** A track publication, which the share and its audio are published as */
export interface StoatTrackPublicationView {
  isMuted?: unknown;
  track?: unknown;
  trackSid?: unknown;
}

/** The remembered source, which the share carries between a picker submission and
 * the share coming up: the marker's own fields with `active` optional, because the
 * resume path carries one before the share is up */
interface StoatPendingShare extends Omit<StoatShareResumeRecord, "active"> {
  active?: boolean;
}

/** Narrow an unknown to a media track, or null when it is not one */
const trackOf = (value: unknown): StoatMediaTrackView | null =>
  value && typeof value === "object" ? (value as StoatMediaTrackView) : null;

/** Narrow an unknown to the track settings, or null when they are not an object */
const settingsOf = (value: unknown): StoatMediaSettingsView | null =>
  value && typeof value === "object" ? (value as StoatMediaSettingsView) : null;

/** Narrow an unknown to the stream a capture resolved to, or null */
const streamOf = (value: unknown): StoatMediaStreamView | null =>
  value && typeof value === "object" ? (value as StoatMediaStreamView) : null;

/** Narrow an unknown to the room's local participant, or null */
const participantOf = (value: unknown): StoatLocalParticipantView | null =>
  value && typeof value === "object"
    ? (value as StoatLocalParticipantView)
    : null;

/** Narrow an unknown to a track publication, or null */
const publicationOf = (value: unknown): StoatTrackPublicationView | null =>
  value && typeof value === "object"
    ? (value as StoatTrackPublicationView)
    : null;

/** `value.catch(onRejected)` when `value` is a promise-like, for the rejection the
 * resume path unwinds, bound to the value so the hand-off keeps its receiver */
const catchOf = (
  value: unknown,
): ((onRejected: () => void) => unknown) | null => {
  if (!value || typeof value !== "object") return null;
  const view = value as { catch?: unknown };
  if (typeof view.catch !== "function") return null;
  const drop = view.catch as (onRejected: () => void) => unknown;
  return drop.bind(view);
};

/** The first track of a stream, or null when there is none */
const firstTrackOf = (value: StoatMediaStreamView | null): unknown => {
  if (!value || !value.getVideoTracks) return null;
  try {
    const tracks = value.getVideoTracks();
    return tracks && tracks.length ? tracks[0] : null;
  } catch {
    /* a stream the tracks cannot be read off */
  }
  return null;
};

/** Everything a test can hand the share resume */
export interface StoatShareResumeDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document the prompt is built in; `document` by default, null off the
   * browser */
  document?: Document | null;
  /** The window the unload listeners go on; `window` by default */
  window?: StoatActivityWindowView;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The store the marker lives in; `localStorage` by default */
  local?: StoatVoiceAdminStorage;
  /** The media devices to hook; `navigator.mediaDevices` by default */
  mediaDevices?: () => StoatMediaDevicesView | null | undefined;
  /** The clock the marker measures against; `Date.now()` by default */
  now?: () => number;
  /** Whether a call is live; the RTC state's own by default */
  inCall?: () => boolean;
  /** The channel the controller is on; the RTC state's own by default */
  channelId?: () => string | null;
  /** The signed-in user the marker is checked against; the `session.userId` by
   * default */
  userId?: () => string | null;
  /** The call lock the connected path releases; a locally built one by default */
  lock?: StoatCallLock;
  /** The route the channel page check reads; `location.pathname` by default */
  pathname?: () => string;
  /** The console for the resumed line; `console.log()` by default */
  log?: StoatShareResumeLog;
  /** The console for the dismissed line; `console.warn()` by default */
  warn?: StoatShareResumeLog;
}

/** The one-click screen-share resume */
export interface StoatShareResume {
  /** `window.__stoatShareRemember(source, quality, audio)`: the share button's own
   * call, which remembers the source so the resume prompt can offer it back */
  remember(
    source: StoatShareSourceView,
    quality: string,
    audio: boolean,
  ): StoatShareResumeRecord | null;
  /** Drop the marker, the remembered source and the prompt; `withHint` false keeps the
   * shell hint up */
  clear(withHint?: boolean): void;
  /** `window.__stoatShareResumeClear()`: drop the marker and the shell hint */
  clearWithHint(): void;
  /** The marker as it stands, or null when there is none */
  read(): StoatShareResumeRecord | null;
  /** Whether a share is up right now */
  sharing(): boolean;
  /** Write the marker as soon as a capture actually started */
  note(): StoatShareResumeRecord | null;
  /** Re-stamp the marker while the share is up */
  stamp(force?: boolean): void;
  /** One watch tick: keep the marker stamped, drop it when it goes stale, and repaint
   * or hide the prompt */
  tick(): void;
  /** The Resume button: re-offer the saved source, through the shell hint when the
   * shell still remembers it */
  resume(): Promise<void>;
  /** `window.__stoatOnVoiceConnected()`: release the lock and repaint the prompt */
  onVoiceConnected(): void;
  /** Show the prompt when a valid marker is waiting and no share is up */
  show(): boolean;
  /** Repaint or hide the prompt against a marker and a connection state */
  syncPrompt(rec: StoatShareResumeRecord | null, connected: boolean): void;
  /** Unwind: the interval, the hint timer, the listeners, the prompt and the hook */
  dispose(): void;
}

/** Build the one-click screen-share resume over the outside world */
export function createStoatShareResume(
  deps?: StoatShareResumeDeps,
): StoatShareResume {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const win = deps?.window === undefined ? defaultWindow() : deps.window;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const local = deps?.local ?? defaultLocal();
  const readDevices = deps?.mediaDevices ?? defaultMediaDevices;
  const now = deps?.now ?? defaultNow;
  const say = deps?.log ?? defaultLog;
  const shout = deps?.warn ?? defaultWarn;
  const pathname = deps?.pathname ?? defaultPathname;
  const rtc = createStoatRtcState({ globals, pathname });
  const inCall = deps?.inCall ?? rtc.inCall;
  const channelId = deps?.channelId ?? rtc.channelId;
  const userId =
    deps?.userId ?? ((): string | null => stoatVoiceAdminUserId(local));
  const lock = deps?.lock ?? createStoatCallLock({ globals, inCall });

  let shareWasActive = false;
  let shareLastStamp = 0;
  let explicitShare: StoatPendingShare | null = null;
  let explicitShareAt = 0;
  let lastCapture: StoatDisplayCapture | null = null;
  let shareStartPending = false;
  let shareStartPendingAt = 0;
  let sharePromptEl: HTMLElement | null = null;
  let sharePromptText: HTMLElement | null = null;
  let sharePromptShown = false;
  let hintTimer: StoatVoiceAdminTimerHandle | null = null;

  /** The marker as it stands, or null when there is none */
  function readShareResume(): StoatShareResumeRecord | null {
    try {
      const rec = JSON.parse(local.getItem(SHARE_RESUME_KEY) || "null");
      return rec && typeof rec === "object"
        ? (rec as StoatShareResumeRecord)
        : null;
    } catch {
      /* a store the read cannot reach */
    }
    return null;
  }

  /** Write the marker, and say whether it landed */
  function writeShareResume(rec: StoatShareResumeRecord): boolean {
    try {
      local.setItem(SHARE_RESUME_KEY, JSON.stringify(rec));
      return true;
    } catch {
      /* a store the write cannot reach */
    }
    return false;
  }

  /** Drop the shell's own hint, so the picker does not re-open on the source */
  function clearDesktopShareHint(): void {
    try {
      const nat = globals().native;
      if (nat && typeof nat.screenPickerResume === "function") {
        const r = nat.screenPickerResume(null);
        const drop = catchOf(r);
        if (drop) drop(() => undefined);
      }
    } catch {
      /* the shell may not carry the bridge */
    }
  }

  /** Drop the marker, the remembered source and the prompt */
  function clearShareResume(withHint?: boolean): void {
    try {
      local.removeItem(SHARE_RESUME_KEY);
    } catch {
      /* a store the read cannot reach */
    }
    explicitShare = null;
    explicitShareAt = 0;
    lastCapture = null;
    shareStartPending = false;
    shareStartPendingAt = 0;
    shareLastStamp = 0;
    hideShareResumePrompt();
    if (withHint !== false) clearDesktopShareHint();
  }

  /** `window.__stoatShareResumeClear()`: drop the marker and the shell hint */
  function clearWithHint(): void {
    clearShareResume(true);
  }

  /** The qualities the picker offers, keyed by the name the marker carries */
  function shareQualities(): object | null {
    try {
      const rtcView = globals().__stoatRtc;
      if (
        rtcView &&
        typeof rtcView.getEnabledScreenShareQualities === "function"
      ) {
        const qs = rtcView.getEnabledScreenShareQualities();
        if (qs && typeof qs === "object") return qs as object;
      }
    } catch {
      /* the controller may not be published yet */
    }
    return null;
  }

  /** The quality the marker may carry, or null when the picker does not offer it */
  function validShareQuality(name: unknown): string | null {
    if (!name || typeof name !== "string") return null;
    const qs = shareQualities();
    if (qs) return Object.prototype.hasOwnProperty.call(qs, name) ? name : null;
    return name === "low" || name === "high" || name === "text" ? name : null;
  }

  /** Whether a share is up on the local participant, and whether it carries audio */
  function localScreenShareInfo(): { active: boolean; audio: boolean } {
    const idle = { active: false, audio: false };
    try {
      const rtcView = globals().__stoatRtc;
      if (!rtcView) return idle;
      let active = false;
      try {
        if (rtcView.screenshare && rtcView.screenshare()) active = true;
      } catch {
        /* the controller may not carry the getter */
      }
      const room = rtcView.room ? rtcView.room() : null;
      const lp = participantOf(room?.localParticipant);
      if (lp) {
        try {
          if (lp.isScreenShareEnabled) active = true;
        } catch {
          /* the participant may not carry the flag */
        }
        try {
          const pub = publicationOf(lp.getTrackPublication?.("screen_share"));
          if (pub && !pub.isMuted && (pub.track || pub.trackSid)) active = true;
        } catch {
          /* the participant may not carry the lookup */
        }
      }
      let audio = false;
      if (lp) {
        try {
          const apub = publicationOf(
            lp.getTrackPublication?.("screen_share_audio"),
          );
          if (apub && !apub.isMuted && (apub.track || apub.trackSid))
            audio = true;
        } catch {
          /* the participant may not carry the lookup */
        }
      }
      return { active: active, audio: audio };
    } catch {
      /* the controller may not be published yet */
    }
    return idle;
  }

  /** Whether a call is live and a share is up on it */
  const sharingNow = (): boolean => inCall() && localScreenShareInfo().active;

  /** The server the channel belongs to, from the roster or the route, or null */
  function channelServerId(id: string | null): string | null {
    try {
      let found: StoatFlagChannelView | null = null;
      if (id) {
        const raw = globals().__stoatState?.channels?.get?.(id);
        found =
          raw && typeof raw === "object" ? (raw as StoatFlagChannelView) : null;
      }
      if (found) {
        const raw = found.serverId || found.server_id || found.server;
        if (raw && typeof raw === "object") {
          const holder = raw as StoatTraceChannel;
          return holder.id || holder._id
            ? String(holder.id || holder._id)
            : null;
        }
        if (raw) return String(raw);
      }
    } catch {
      /* the roster may not be published yet */
    }
    try {
      if (id && rtc.onChannelPage(id)) {
        const match = /^\/server\/([^/]+)\/channel\//.exec(pathname() || "");
        if (match) return decodeURIComponent(match[1]);
      }
    } catch {
      /* the route may not be readable */
    }
    return null;
  }

  /** The marker a source describes, or null when the call, the channel, the server or
   * the user is not known yet */
  function shareResumeFromSource(
    source: StoatShareSourceView | null,
    quality: string,
    audio: boolean,
  ): StoatShareResumeRecord | null {
    try {
      if (!source || typeof source !== "object") return null;
      if (!inCall()) return null;
      const cid = channelId();
      if (!cid) return null;
      const server = channelServerId(cid);
      const user = userId();
      if (!server || !user) return null;
      const name = source.name ? String(source.name) : "Screen share";
      const q = validShareQuality(quality) || "low";
      return {
        channel: String(cid),
        server: String(server),
        user: String(user),
        at: now(),
        sourceId:
          source.id === undefined || source.id === null
            ? ""
            : String(source.id),
        sourceName: name,
        isFullScreen: Boolean(source.isFullScreen),
        audio: Boolean(audio),
        quality: q,
        active: true,
      };
    } catch {
      /* the call may not be published yet */
    }
    return null;
  }

  /** `window.__stoatShareRemember(source, quality, audio)`: remember the source */
  function rememberShareResume(
    source: StoatShareSourceView,
    quality: string,
    audio: boolean,
  ): StoatShareResumeRecord | null {
    try {
      const rec = shareResumeFromSource(source, quality, audio);
      if (!rec) return null;
      if (!writeShareResume(rec)) return null;
      if (!sharingNow()) {
        explicitShare = rec;
        explicitShareAt = now();
      } else {
        explicitShare = null;
        explicitShareAt = 0;
      }
      shareLastStamp = rec.at;
      hideShareResumePrompt();
      try {
        globals().__stoatTrace?.("share:remember", {
          channel: rec.channel,
          audio: rec.audio,
          quality: rec.quality,
        });
      } catch {
        /* the ring may not be published yet */
      }
      return rec;
    } catch {
      /* the call may not be published yet */
    }
    return null;
  }

  /** Write the marker as soon as a capture actually started: the shell-resume exact
   * source in `explicitShare` wins over the track id and label from the last capture,
   * and a normal or browser start falls back to the track-derived source plus the
   * current quality store. */
  function noteShareStarted(): StoatShareResumeRecord | null {
    try {
      const stamp = now();
      const qStore = globals().__stoatVoiceStore?.screenShareQuality;
      const rec0 = readShareResume();
      let base: StoatShareResumeRecord | null = null;
      if (explicitShare && stamp - explicitShareAt < SHARE_SOURCE_MS) {
        base = shareResumeFromSource(
          {
            id: explicitShare.sourceId,
            name: explicitShare.sourceName,
            isFullScreen: explicitShare.isFullScreen,
          },
          explicitShare.quality,
          explicitShare.audio ?? false,
        );
      } else if (lastCapture && stamp - lastCapture.at < SHARE_SOURCE_MS) {
        base = shareResumeFromSource(
          {
            id: lastCapture.sourceId,
            name: lastCapture.sourceName,
            isFullScreen: lastCapture.isFullScreen,
          },
          validShareQuality(qStore) ||
            (rec0 && validShareQuality(rec0.quality)) ||
            "low",
          lastCapture.audio,
        );
      } else if (rec0) {
        base = shareResumeFromSource(
          {
            id: rec0.sourceId,
            name: rec0.sourceName,
            isFullScreen: rec0.isFullScreen,
          },
          validShareQuality(qStore) || validShareQuality(rec0.quality) || "low",
          rec0.audio,
        );
      } else {
        base = shareResumeFromSource(
          { id: "", name: "Screen share", isFullScreen: true },
          validShareQuality(qStore) || "low",
          localScreenShareInfo().audio,
        );
      }
      if (base && writeShareResume(base)) {
        shareLastStamp = stamp;
        if (!sharingNow()) {
          shareStartPending = true;
          shareStartPendingAt = stamp;
        }
        return base;
      }
    } catch {
      /* the store or the call may not be reachable */
    }
    return null;
  }

  /** Whether a marker describes this call, this user and a source, and optionally
   * clear the one that does not */
  function validShareResume(
    rec: StoatShareResumeRecord | null,
    clearInvalid?: boolean,
  ): boolean {
    let bad = false;
    if (!rec || typeof rec !== "object") {
      bad = true;
    } else {
      const stamp = now();
      const at = Number(rec.at);
      const age = stamp - at;
      const me = userId();
      const cid = channelId();
      const server = cid ? channelServerId(cid) : null;
      if (!isFinite(at) || at <= 0 || age < 0 || age > SHARE_RESUME_TTL)
        bad = true;
      else if (!me || !rec.user || String(rec.user) !== String(me)) bad = true;
      else if (!cid || String(rec.channel) !== String(cid)) bad = true;
      else if (!server || String(rec.server) !== String(server)) bad = true;
      else if (
        typeof rec.sourceId !== "string" ||
        typeof rec.sourceName !== "string" ||
        !rec.sourceName ||
        typeof rec.isFullScreen !== "boolean" ||
        typeof rec.audio !== "boolean" ||
        typeof rec.quality !== "string"
      )
        bad = true;
    }
    if (bad) {
      if (clearInvalid) clearShareResume();
      return false;
    }
    return true;
  }

  /** The prompt's own rules, which the injected document carries no stylesheet for */
  const SHARE_PROMPT_CSS = [
    "#stoat-share-resume, #stoat-share-resume * { box-sizing: border-box; }",
    "#stoat-share-resume button { font: inherit; appearance: none; -webkit-appearance: none; margin: 0; }",
    "#stoat-share-resume .sp-resume-btn { min-height: 38px; padding: 9px 18px; border-radius: 8px; border: 1px solid #5865f2; background: #5865f2; color: #ffffff; font: 600 13.5px/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif; cursor: pointer; white-space: nowrap; transition: background-color 0.12s ease, border-color 0.12s ease, transform 0.08s ease; }",
    "#stoat-share-resume .sp-resume-btn:hover:not(:disabled) { background: #4752c4; border-color: #4752c4; }",
    "#stoat-share-resume .sp-resume-btn:active:not(:disabled) { transform: translateY(1px); }",
    "#stoat-share-resume .sp-resume-btn:disabled { background: #4e5058; border-color: #4e5058; color: #a3a6aa; opacity: 0.7; cursor: not-allowed; }",
    "#stoat-share-resume .sp-dismiss-btn { min-height: 38px; padding: 9px 16px; border-radius: 8px; border: 1px solid #4e5058; background: #2b2d31; color: #dbdee1; font: 600 13.5px/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif; cursor: pointer; white-space: nowrap; transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease, transform 0.08s ease; }",
    "#stoat-share-resume .sp-dismiss-btn:hover { background: #35373c; border-color: #5b5f6b; color: #ffffff; }",
    "#stoat-share-resume .sp-dismiss-btn:active { transform: translateY(1px); }",
    "#stoat-share-resume .sp-resume-btn:focus-visible, #stoat-share-resume .sp-dismiss-btn:focus-visible { outline: 2px solid #5865f2; outline-offset: 2px; }",
  ].join("\n");

  /** Build the prompt once, and hand back the element */
  function ensureShareResumePrompt(): HTMLElement | null {
    if (sharePromptEl && sharePromptEl.isConnected) return sharePromptEl;
    if (!doc) return null;
    const el = doc.createElement("div");
    el.id = "stoat-share-resume";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Resume screen share");
    el.style.cssText = [
      "position:fixed",
      "left:50%",
      "top:50%",
      "transform:translate(-50%,-50%)",
      "width:min(440px, calc(100vw - 32px))",
      "max-height:calc(100vh - 32px)",
      "overflow:auto",
      "z-index:2147483600",
      "display:none",
      "flex-direction:column",
      "gap:14px",
      "padding:20px 22px",
      "border-radius:12px",
      "font:13.5px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif",
      "background:#313338",
      "color:#f2f3f5",
      "border:1px solid #3f4147",
      "box-shadow:0 18px 48px rgba(0,0,0,0.6)",
      "box-sizing:border-box",
    ].join(";");
    const styleEl = doc.createElement("style");
    styleEl.id = "stoat-share-resume-style";
    styleEl.textContent = SHARE_PROMPT_CSS;
    el.appendChild(styleEl);

    const header = doc.createElement("div");
    header.id = "stoat-share-resume-header";
    header.style.cssText =
      "display:flex;align-items:center;gap:12px;min-width:0;box-sizing:border-box";
    const glyph = doc.createElement("span");
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = "🖥";
    glyph.style.cssText =
      "width:38px;height:38px;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;border-radius:10px;background:rgba(88,101,242,0.16);color:#a8b4ff;font-size:20px;line-height:1;box-sizing:border-box";
    const title = doc.createElement("span");
    title.id = "stoat-share-resume-title";
    title.textContent = "Resume screen share?";
    title.style.cssText =
      "font-size:16px;font-weight:600;line-height:1.3;color:#f2f3f5;min-width:0;box-sizing:border-box";

    header.append(glyph, title);
    el.appendChild(header);

    const body = doc.createElement("div");
    body.id = "stoat-share-resume-body";
    body.style.cssText =
      "display:flex;flex-direction:column;gap:6px;min-width:0;box-sizing:border-box";
    sharePromptText = doc.createElement("span");
    sharePromptText.id = "stoat-share-resume-text";
    sharePromptText.style.cssText =
      "display:block;font-size:14px;font-weight:500;line-height:1.45;color:#f2f3f5;white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0;box-sizing:border-box";
    const hint = doc.createElement("span");
    hint.id = "stoat-share-resume-hint";
    hint.textContent = "Your share stopped when the call reconnected.";
    hint.style.cssText =
      "display:block;font-size:12.5px;line-height:1.4;color:#b5bac1;box-sizing:border-box";
    body.append(sharePromptText, hint);
    el.appendChild(body);

    const actions = doc.createElement("div");
    actions.id = "stoat-share-resume-actions";
    actions.style.cssText =
      "display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;width:100%;box-sizing:border-box";
    const dismissBtn = doc.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.textContent = "Dismiss";
    dismissBtn.setAttribute("data-action", "dismiss");
    dismissBtn.className = "sp-dismiss-btn";
    dismissBtn.addEventListener("click", (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      clearShareResume();
      shout("[stoat-share] resume dismissed");
    });
    const resumeBtn = doc.createElement("button");
    resumeBtn.type = "button";
    resumeBtn.textContent = "Resume";
    resumeBtn.setAttribute("data-action", "resume");
    resumeBtn.className = "sp-resume-btn";
    resumeBtn.addEventListener("click", (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      void resumeScreenShare();
    });
    actions.append(dismissBtn, resumeBtn);
    el.appendChild(actions);
    (doc.body || doc.documentElement).append(el);
    sharePromptEl = el;
    return el;
  }

  /** Hide the prompt, without dropping the marker */
  function hideShareResumePrompt(): void {
    try {
      if (sharePromptEl) sharePromptEl.style.display = "none";
    } catch {
      /* an element the style cannot be written to */
    }
  }

  /** Show the prompt when a valid marker is waiting and no share is up */
  function showShareResumePromptIfValid(): boolean {
    try {
      if (!inCall() || sharingNow()) {
        hideShareResumePrompt();
        return false;
      }
      const rec = readShareResume();
      if (!rec) {
        hideShareResumePrompt();
        return false;
      }
      if (!validShareResume(rec, true)) {
        hideShareResumePrompt();
        return false;
      }
      ensureShareResumePrompt();
      const text = 'Resume sharing "' + rec.sourceName + '"';
      if (sharePromptText && sharePromptText.textContent !== text)
        sharePromptText.textContent = text;
      if (sharePromptText) sharePromptText.title = rec.sourceName;
      if (sharePromptEl) sharePromptEl.style.display = "flex";
      sharePromptShown = true;
      return true;
    } catch {
      /* the store or the document may not be reachable */
    }
    return false;
  }

  /** Repaint or hide the prompt against a marker and a connection state */
  function syncShareResumePrompt(
    rec: StoatShareResumeRecord | null,
    connected: boolean,
  ): void {
    try {
      if (!connected) {
        hideShareResumePrompt();
        return;
      }
      if (
        !sharePromptShown ||
        !sharePromptEl ||
        sharePromptEl.style.display === "none"
      )
        return;
      if (sharingNow() || !rec || !validShareResume(rec, false)) {
        hideShareResumePrompt();
        return;
      }
      const text = 'Resume sharing "' + rec.sourceName + '"';
      if (sharePromptText && sharePromptText.textContent !== text)
        sharePromptText.textContent = text;
      if (sharePromptText) sharePromptText.title = rec.sourceName;
    } catch {
      /* the store or the element may not be reachable */
    }
  }

  /** The Resume button: re-offer the saved source */
  async function resumeScreenShare(): Promise<void> {
    try {
      const rec = readShareResume();
      if (!rec || !validShareResume(rec, true) || !inCall() || sharingNow()) {
        hideShareResumePrompt();
        return;
      }
      const rtcView = globals().__stoatRtc;
      if (!rtcView || typeof rtcView.toggleScreenshare !== "function") return;
      const store = globals().__stoatVoiceStore || {};
      const q = validShareQuality(rec.quality);
      if (q) {
        try {
          store.screenShareQuality = q;
        } catch {
          /* a store the write cannot reach */
        }
      }
      const source = {
        id: rec.sourceId,
        name: rec.sourceName,
        isFullScreen: rec.isFullScreen,
        audio: rec.audio,
      };
      const quality = q || rec.quality || "low";
      clearShareResume(false);
      hideShareResumePrompt();
      const nat = globals().native;
      let hinted = false;
      if (
        nat &&
        typeof nat.screenPickerResume === "function" &&
        typeof source.id === "string" &&
        source.id.length > 0
      ) {
        explicitShare = {
          channel: rec.channel,
          server: rec.server,
          user: rec.user,
          at: now(),
          sourceId: source.id,
          sourceName: source.name,
          isFullScreen: Boolean(source.isFullScreen),
          audio: Boolean(source.audio),
          quality: quality,
        };
        explicitShareAt = now();
        try {
          const ok = await nat.screenPickerResume?.({
            id: source.id,
            name: source.name,
            isFullScreen: Boolean(source.isFullScreen),
            audio: Boolean(source.audio),
          });
          hinted = ok !== false;
        } catch {
          hinted = false;
        }
        if (!hinted) {
          explicitShare = null;
          explicitShareAt = 0;
        }
      }
      if (!inCall() || sharingNow()) {
        explicitShare = null;
        explicitShareAt = 0;
        if (hinted) {
          try {
            nat?.screenPickerResume?.(null);
          } catch {
            /* the hint the shell already dropped */
          }
        }
        return;
      }
      globals().__stoatShareResume = { quality: quality, audio: source.audio };
      const clearPending = (): void => {
        try {
          globals().__stoatShareResume = null;
        } catch {
          /* a globals object the write cannot reach */
        }
        if (hinted) {
          hinted = false;
          try {
            nat?.screenPickerResume?.(null);
          } catch {
            /* the hint the shell already dropped */
          }
        }
      };
      try {
        const pending = rtcView.toggleScreenshare?.();
        const drop = catchOf(pending);
        if (
          pending &&
          typeof (pending as { then?: unknown }).then === "function" &&
          drop
        ) {
          drop(() => {
            explicitShare = null;
            explicitShareAt = 0;
            clearPending();
          });
        }
      } catch {
        explicitShare = null;
        explicitShareAt = 0;
        clearPending();
        return;
      }
      if (hinted) {
        hintTimer = timers.timeout(() => {
          try {
            nat?.screenPickerResume?.(null);
          } catch {
            /* the hint the shell already dropped */
          }
          if (!sharingNow()) {
            explicitShare = null;
            explicitShareAt = 0;
          }
        }, SHARE_HINT_SETTLE_MS);
      }
      say("[stoat-share] resuming screen share");
    } catch {
      /* the store or the controller may not be reachable */
    }
  }

  /** `window.__stoatOnVoiceConnected()`: release the lock and repaint the prompt */
  function onVoiceConnected(): void {
    try {
      lock.setIntent(false);
      lock.sync();
      showShareResumePromptIfValid();
    } catch {
      /* the lock may not be published yet */
    }
  }

  /** Re-stamp the marker while the share is up */
  function stampShareResume(force?: boolean): void {
    try {
      if (!inCall() || !sharingNow()) return;
      const stamp = now();
      if (!force && stamp - shareLastStamp < SHARE_STAMP_MS) return;
      const rec = readShareResume();
      if (!rec) return;
      const cid = channelId();
      const me = userId();
      const server = cid ? channelServerId(cid) : null;
      if (!cid || !me || !server) return;
      rec.at = stamp;
      rec.channel = String(cid);
      rec.server = String(server);
      rec.user = String(me);
      rec.active = true;
      if (writeShareResume(rec)) shareLastStamp = stamp;
    } catch {
      /* the store or the call may not be reachable */
    }
  }

  /** One watch tick: keep the marker stamped, drop it when it goes stale, and repaint
   * or hide the prompt */
  function shareWatchTick(): void {
    try {
      const active = sharingNow();
      const stamp = now();
      const cid = channelId();
      const me = userId();
      let rec = readShareResume();

      if (rec) {
        const recAt = Number(rec.at);
        if (
          !isFinite(recAt) ||
          recAt <= 0 ||
          stamp - recAt < 0 ||
          stamp - recAt > SHARE_RESUME_TTL
        ) {
          clearShareResume();
          rec = null;
        } else if (me && rec.user && String(rec.user) !== String(me)) {
          clearShareResume();
          rec = null;
        } else if (cid && rec.channel && String(rec.channel) !== String(cid)) {
          if (active) {
            const server = channelServerId(cid);
            if (server && me) {
              rec = Object.assign({}, rec, {
                channel: String(cid),
                server: String(server),
                user: String(me),
                at: stamp,
              });
              if (writeShareResume(rec)) shareLastStamp = stamp;
            } else {
              clearShareResume();
              rec = null;
            }
          } else {
            clearShareResume();
            rec = null;
          }
        }
      }

      if (active) {
        shareStartPending = false;
        shareStartPendingAt = 0;
        if (!shareWasActive) {
          const base = noteShareStarted();
          if (base) rec = base;
          explicitShare = null;
          explicitShareAt = 0;
          lastCapture = null;
        } else if (rec) {
          let changed = false;
          const q = validShareQuality(
            globals().__stoatVoiceStore?.screenShareQuality,
          );
          if (q && rec.quality !== q) {
            rec.quality = q;
            changed = true;
          }
          if (rec.active !== true) {
            rec.active = true;
            changed = true;
          }
          if (stamp - shareLastStamp >= SHARE_STAMP_MS) {
            rec.at = stamp;
            changed = true;
          }
          if (changed && writeShareResume(rec)) shareLastStamp = stamp;
        }
        hideShareResumePrompt();
      } else {
        if (
          inCall() &&
          shareStartPending &&
          stamp - shareStartPendingAt > SHARE_PENDING_GRACE_MS
        ) {
          clearShareResume();
          rec = null;
        } else if (shareWasActive && inCall()) {
          clearShareResume();
          rec = null;
        }
        if (!inCall()) {
          syncShareResumePrompt(null, false);
        } else {
          const recNow = readShareResume();
          if (recNow && !validShareResume(recNow, true)) {
            syncShareResumePrompt(null, false);
          } else {
            syncShareResumePrompt(recNow, true);
          }
        }
      }
      shareWasActive = active;
    } catch {
      /* the store or the call may not be reachable */
    }
  }

  /** The way out of a live call, which stamps the marker against the share going away */
  function onLeave(): void {
    globals().__stoatPageLeaving = true;
    stampShareResume(true);
  }

  /** The way back, which clears the leaving flag */
  function onReturn(): void {
    globals().__stoatPageLeaving = false;
  }

  /** A backgrounded tab must not drop the marker, so it only stamps */
  function onVisibility(): void {
    if (doc?.visibilityState === "hidden") stampShareResume(true);
  }

  const attached: string[] = [];
  for (const ev of ["pagehide", "beforeunload"]) {
    try {
      win.addEventListener(ev, onLeave);
      attached.push(ev);
    } catch {
      /* one event the window does not carry */
    }
  }
  try {
    win.addEventListener("pageshow", onReturn);
    attached.push("pageshow");
  } catch {
    /* one event the window does not carry */
  }
  try {
    doc?.addEventListener("visibilitychange", onVisibility);
    if (doc) attached.push("visibilitychange");
  } catch {
    /* a document the listener does not fit */
  }

  const watchTimer = timers.interval(shareWatchTick, SHARE_WATCH_MS);

  /** The capture the wrapper replaced, so `dispose()` can put it back */
  let hook: {
    devices: StoatMediaDevicesView;
    original: StoatMediaDevicesView["getDisplayMedia"];
    wrapped: (constraints?: unknown) => Promise<unknown>;
  } | null = null;

  /** Wrap `getDisplayMedia()` so a capture that resolved writes the marker */
  function hookDevices(): void {
    const devices = readDevices();
    const original = devices?.getDisplayMedia;
    if (!devices || typeof original !== "function") return;
    if ((original as StoatHookMarkedView).__stoatShareHook) return;
    const wrapped = async (constraints?: unknown): Promise<unknown> => {
      const stream = await original.call(devices, constraints);
      try {
        const track = trackOf(firstTrackOf(streamOf(stream)));
        let settings: StoatMediaSettingsView | null = null;
        try {
          settings = track?.getSettings
            ? settingsOf(track.getSettings())
            : null;
        } catch {
          /* a track the settings cannot be read off */
        }
        const surface = settings ? settings.displaySurface : undefined;
        const view = streamOf(stream);
        lastCapture = {
          sourceId: track && track.id ? String(track.id) : "",
          sourceName: track?.label ? String(track.label) : "Screen share",
          isFullScreen: !surface || surface === "monitor",
          audio: Boolean(
            view?.getAudioTracks ? view.getAudioTracks().length : 0,
          ),
          at: now(),
        };
        try {
          globals().__stoatDisplayCapture = lastCapture;
        } catch {
          /* a globals object the write cannot reach */
        }
        hideShareResumePrompt();
        noteShareStarted();
      } catch {
        /* a capture the source cannot be read off */
      }
      return stream;
    };
    try {
      Object.defineProperty(wrapped, "__stoatShareHook", { value: true });
    } catch {
      (wrapped as StoatHookMarkedView).__stoatShareHook = true;
    }
    devices.getDisplayMedia = wrapped;
    hook = { devices, original, wrapped };
  }

  hookDevices();

  function dispose(): void {
    timers.clearInterval(watchTimer);
    if (hintTimer !== null) {
      timers.clearTimeout(hintTimer);
      hintTimer = null;
    }
    for (const ev of attached) {
      try {
        if (ev === "visibilitychange")
          doc?.removeEventListener(ev, onVisibility);
        else
          win.removeEventListener(ev, ev === "pageshow" ? onReturn : onLeave);
      } catch {
        /* one the window does not carry */
      }
    }
    attached.length = 0;
    try {
      sharePromptEl?.remove();
    } catch {
      /* an element the document already dropped */
    }
    sharePromptEl = null;
    sharePromptText = null;
    sharePromptShown = false;
    const owned = hook;
    hook = null;
    if (owned && owned.devices.getDisplayMedia === owned.wrapped) {
      owned.devices.getDisplayMedia = owned.original;
    }
  }

  return {
    remember: rememberShareResume,
    clear: clearShareResume,
    clearWithHint,
    read: readShareResume,
    sharing: sharingNow,
    note: noteShareStarted,
    stamp: stampShareResume,
    tick: shareWatchTick,
    resume: resumeScreenShare,
    onVoiceConnected,
    show: showShareResumePromptIfValid,
    syncPrompt: syncShareResumePrompt,
    dispose,
  };
}

/** The pathname the channel page check reads, empty off the browser */
const defaultPathname = (): string =>
  typeof location === "undefined" ? "" : location.pathname;
