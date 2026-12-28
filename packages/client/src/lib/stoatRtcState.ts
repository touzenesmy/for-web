/**
 * The RTC state readers, ported from the patch-web `patch-voiceadmin.js` bundle
 * patch's "voice activity and the move notice" section's helper block: the
 * controller's connection state, whether a call is live, whether one is still
 * being set up, the channel the controller is on, and whether the current route
 * is that channel's page. The idle sampler asks `inCall()` before it posts an
 * idle second, and the reconnect paths read the rest.
 *
 * The patch is a section of one bundle: these five were plain arrow functions the
 * whole section shared beside `__stoatCancelReconnect`; `createStoatRtcState()`
 * builds them once per caller, with the same optional-member guards and the same
 * `location.pathname` read.
 *
 * Deviations from the patch:
 *   - the patch reached for `window` and `location` directly; `globals()` and
 *     `pathname` are injected, so a test can inject plain objects
 *   - `rtc.channel()` returns `StoatTraceChannel | null | undefined`, so the port
 *     narrows the `id || _id` read through the same view the trace and the admin
 *     core use, and returns `null` when there is no channel at all
 *   - `onChannelPage()` short-circuits on an empty id before it reads the route,
 *     which is what the patch's `!id` guard did, so a caller with no id never asks
 *     for the pathname
 */

import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";
import { stoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

/** The room state a call is live in */
const CONNECTED = "CONNECTED";

/** The room state a call is still being set up in */
const CONNECTING = "CONNECTING";

/** Everything a test can hand the readers */
export interface StoatRtcStateDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The route the channel page check reads; `location.pathname` by default */
  pathname?: () => string;
}

/** The RTC state readers */
export interface StoatRtcState {
  /** The controller's `state()`, or null when there is no controller */
  state(): unknown;
  /** Whether the controller reports `CONNECTED` */
  inCall(): boolean;
  /** Whether the controller reports `CONNECTING` */
  connecting(): boolean;
  /** The channel the controller is on, `id || _id`, or null */
  channelId(): string | null;
  /** Whether the current route carries the channel's id */
  onChannelPage(id: string | null | undefined): boolean;
}

/** The pathname, empty off the browser */
const defaultPathname = (): string =>
  typeof location === "undefined" ? "" : location.pathname;

/** Build the RTC state readers over the outside world */
export function createStoatRtcState(deps?: StoatRtcStateDeps): StoatRtcState {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const pathname = deps?.pathname ?? defaultPathname;

  const rtcState = (): unknown => {
    try {
      const rtc = globals().__stoatRtc;
      return rtc && rtc.state ? rtc.state() : null;
    } catch {
      /* the controller may not be published yet */
    }
    return null;
  };

  const channelId = (): string | null => {
    try {
      const live = globals().__stoatRtc?.channel?.();
      const id = live ? live.id || live._id || null : null;
      return id;
    } catch {
      /* the controller may not be published yet */
    }
    return null;
  };

  const inCall = (): boolean => rtcState() === CONNECTED;

  const connecting = (): boolean => rtcState() === CONNECTING;

  const onChannelPage = (id: string | null | undefined): boolean => {
    try {
      return !id || pathname().includes(String(id));
    } catch {
      /* the route may not be readable */
    }
    return true;
  };

  return { state: rtcState, inCall, connecting, channelId, onChannelPage };
}
