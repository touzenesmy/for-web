/**
 * The shared window view for the voice-admin port, sliced out of the patch-web
 * `patch-voiceadmin.js` bundle patch: the globals the trace ring, the admin
 * core, the reconnect pill, the sound gate, the watch controller, the AFK
 * watcher, the server mute and deafen mirrors with the icons they paint and the
 * server-unmute republish watcher read and write, plus the three self-exposures
 * `components/rtc/state.tsx` and `src/lib/events/v1.ts` publish —
 * `window.__stoatRtc` and `window.__stoatVoice` (the `Voice` controller) and
 * `window.__stoatState` (the `Client`) — and the bookkeeping the controller's own
 * connect and disconnect paths keep: the room owner stamp, the join blip
 * one-shot, the disconnect ring and the cross-slice callbacks.
 *
 * The roster resync and the activity reporting add the six they publish —
 * `__stoatRosterResync`, `__stoatMoved`, `__stoatToast`, `__stoatReportActivity`,
 * `__stoatAfk` and `__stoatReportDeafen` — plus the two views they read: the
 * window's `native.systemIdle` the idle sampler asks, and the focus id the
 * watch-idle sampler reads off `__stoatVoice`.
 *
 * The event-dispatch deltas in `src/lib/events/v1.ts` read and write the move
 * dedupe (`__stoatMoveTo`), the follow-along callback (`__stoatMoved`) and the
 * three server-flag refreshes too.
 *
 * The call lock and the rejoin ladder add the four the rejoin paths publish —
 * `__stoatCallLockRelease`, `__stoatStampRejoin`, `__stoatCancelReconnect` and
 * `__stoatConnectWithRetry` — plus `__stoatConnectRetry`, `__stoatInternalRtc`,
 * `__stoatAutoReconnect`, `__stoatPageLeaving` and `__stoatRejoinPillHide`, and the
 * two views they read: the window's `native.update.relaunchInfo()` and the window
 * itself, which the rejoin paths attach their listeners to.
 *
 * The screen-share resume adds the three the share paths publish —
 * `__stoatShareResumeClear`, `__stoatShareRemember` and `__stoatOnVoiceConnected` —
 * and the four values it reads and writes: `__stoatShareResume`, `__stoatDisplayCapture`,
 * `__stoatVoiceStore` and `native.screenPickerResume()`, with the three `StoatRtcView`
 * members the share reads (`screenshare()`, `toggleScreenshare()` and
 * `getEnabledScreenShareQualities()`).
 *
 * The sidebar row's camera and screenshare flags read `__stoatSidebarFlags`, which the
 * installer publishes from `stoatSidebarFlags.ts`: the roster participant's two
 * accessors, then the live room's publication as the fallback, through the two views it
 * declares — `StoatSidebarParticipantView` and `StoatSidebarPublicationView`.
 *
 * One module owns the names so every ported module can import the view instead
 * of each merging its own fields into the `Window` interface the way
 * `stoatPopout.ts` does.
 *
 * Deviations from the patch: the patch reached for `window` directly; each
 * ported module routes it through an injected `globals()`, which defaults to
 * `window` through `stoatVoiceAdminGlobals()`, so no `declare global` is needed
 * and a test can inject a plain object.
 */

import type { Channel } from "./classes/Channel.js";

/** A timer handle, whatever the environment types it as */
export type StoatVoiceAdminTimerHandle = ReturnType<typeof setTimeout>;

/** The timers the ported modules arm */
export interface StoatVoiceAdminTimers {
  timeout(fn: () => void, ms: number): StoatVoiceAdminTimerHandle;
  clearTimeout(handle: StoatVoiceAdminTimerHandle): void;
  interval(fn: () => void, ms: number): StoatVoiceAdminTimerHandle;
  clearInterval(handle: StoatVoiceAdminTimerHandle): void;
}

/** A key/value store: `sessionStorage` holds the trace ring, `localStorage` the auth */
export interface StoatVoiceAdminStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where the auth token is read from */
export const AUTH_KEY = "auth";

/** The channel the trace and the admin core read (`ch.id || ch._id`) */
export interface StoatTraceChannel {
  id?: string;
  _id?: string;
}

/** What one `GET /voice-admin/state` resync returned: the ghosts it dropped, or
 * the status code or the throw that stopped the pass */
export interface StoatRosterResyncResult {
  removed?: number;
  error?: number | string;
}

/** `window.__stoatRosterResync()`: one pass, awaited by the smoke test's two
 * passes over the same roster */
export type StoatRosterResyncCall = () => Promise<StoatRosterResyncResult>;

/** The room the sound gate and the watch controller read
 * (`room()?.localParticipant`, `room()?.remoteParticipants`) */
export interface StoatRoomView {
  localParticipant?: unknown;
  remoteParticipants?: Map<string, StoatWatchParticipantView> | null;
  /** the room event the activity binding listens on. The handler takes whatever
   * the room passes — `activeSpeakersChanged` hands it the speaker list — so the
   * signature carries the arguments rather than none of them */
  on?(event: string, handler: (...args: unknown[]) => void): void;
  /** the way back off the same event, which `dispose()` takes so a room the
   * activity module stopped watching does not keep the handler alive */
  off?(event: string, handler: (...args: unknown[]) => void): void;
}

/** `window.__stoatRtc`: the `Voice` controller */
export interface StoatRtcView {
  channel?: () => StoatTraceChannel | null | undefined;
  state?: () => unknown;
  deafen?: () => unknown;
  microphone?: () => unknown;
  layout?: () => unknown;
  room?: () => StoatRoomView | null | undefined;
  disconnect?: () => void;
  /** The controller's `havePermission("Speak")` getter, which the republish watcher
   * reads before it asks for a microphone it may not have the permission for */
  speakingPermission?: unknown;
  /** `transmitting()`: the microphone the user's own preference says is on, and the
   * permission says may go out */
  transmitting?: () => unknown;
  /** `screenshare()`: whether a screen share is up */
  screenshare?: () => unknown;
  /** `toggleScreenshare()`: start or stop the share, which the resume path calls */
  toggleScreenshare?: () => unknown;
  /** `getEnabledScreenShareQualities()`: the qualities the picker offers, keyed by
   * the name the marker carries */
  getEnabledScreenShareQualities?: () => unknown;
  /** `window.__stoatRtc.connect(channel, auth)`: connect to a channel. The
   * controller is the only implementation, so both parameters mirror its own
   * `connect` */
  connect?: (
    channel: Channel,
    auth?: { url: string; token: string },
  ) => unknown;
}

/** `window.__stoatRtc`, as the server-unmute republish watcher reads it: the
 * controller keeps `syncMicrophone()` private, and a private member does not
 * satisfy the public one a view would declare, so the watcher reads the
 * controller through this view while the write in `components/rtc/state.tsx`
 * keeps satisfying `StoatRtcView` */
export type StoatRtcRepublishView = StoatRtcView & {
  syncMicrophone?: () => unknown;
};

/** `window.__stoatState`: the `Client`. The two readers only need one string
 * out of a `Channel` or a `User`, so the values stay `unknown` and the readers
 * narrow at runtime */
export interface StoatStateView {
  channels?: {
    get?: (cid: string) => unknown;
    /** the whole roster, which the server-flag icon renderer walks to find one
     * user's voice state without knowing which channel they are in */
    toList?: () => unknown[];
    /** the channel's own store object, which the drag-and-drop and the move
     * dialog ask whether it has a `voice` field, and which server it belongs to */
    getUnderlyingObject?: (cid: string) => unknown;
  };
  users?: {
    get?: (uid: string) => unknown;
    /** the whole roster, which the drag-and-drop walks to match a row's name
     * against a user when its avatar is not there to read the id off */
    toList?: () => unknown[];
  };
  /** `Client.servers`, which the drag-and-drop asks whether the local user may
   * move members out of a channel */
  servers?: { get?: (sid: string) => unknown };
  /** `Client.on(event, handler)`: the client's own event bus, which the roster
   * resync hooks `connected` onto. The handler takes whatever the client passes,
   * and the return is void, so an unsubscribe is not reachable */
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
}

/** A channel, as the server-flag icon renderer reads it: the server the channel
 * belongs to under any of its three spellings, and the voice roster whose
 * participants carry the publishing and receiving state. `serverId` is a
 * non-enumerable getter on the real `Channel`, so all three are read as
 * `unknown` and narrowed at runtime */
export interface StoatFlagChannelView {
  serverId?: unknown;
  server_id?: unknown;
  server?: unknown;
  voiceParticipants?: Map<string, StoatVoiceParticipantView> | null;
}

/** A voice participant, as `sbVoiceStateOf()` and the sidebar flags read it: the
 * publishing and receiving state, plus the two accessors the sidebar row asks for the
 * camera and screenshare icons */
export interface StoatVoiceParticipantView {
  isPublishing?: () => unknown;
  isReceiving?: () => unknown;
  isCamera?: () => unknown;
  isScreensharing?: () => unknown;
}

/** `window.__stoatServerFlag(userId, kind)` / `__stoatSelfFlag(kind)`: which of
 * the two server-imposed states a flag is asked for */
export type StoatServerFlagKind = "mute" | "deafen";

/** `GET /voice-admin/afk`: the AFK config the watcher caches for 30 s. `mute` is
 * `false` when the channel only detects AFK and lets publishing through, which is
 * what decides which of the two notices the client raises */
export interface StoatAfkConfig {
  channel?: string | null;
  mute?: unknown;
}

/** `GET /voice-admin/afk/last`: the reason the local user was last moved into the
 * AFK channel. `age` is the server's own measure of how long ago the move
 * happened, so a local clock hours off cannot hide a fresh reason */
export interface StoatAfkLastRecord {
  reason?: string;
  channel?: string;
  age?: unknown;
}

/** `window.__stoatSidebarFlags(userId)`: the camera and screenshare flags the
 * sidebar row reads for one user */
export interface StoatSidebarFlags {
  camera: boolean;
  screenshare: boolean;
}

/** A participant, as the sidebar flags read it: the identity the row matches on, and
 * the publication getter the live room's fallback asks. `StoatWatchParticipantView`
 * carries the identity the watch matches on but not the getter, so the sidebar reads
 * every view through this one */
export interface StoatSidebarParticipantView {
  identity: string;
  getTrackPublication?: (source: string) => unknown;
}

/** A track publication, as the sidebar flags read it: whether it is muted, and the
 * track or `trackSid` that says a track is out */
export interface StoatSidebarPublicationView {
  isMuted?: unknown;
  track?: unknown;
  trackSid?: unknown;
}

/** `window.__stoatVoice`, as far as the watch controller reads it: the six
 * members it asks the `Voice` controller for. Every member is optional because
 * the controller publishes itself before it is wired up, and `ok()` is what
 * checks that all six are there. The parameters are `unknown` because only the
 * watch casts `__stoatVoice` to this view — nothing assigns one to the other */
export interface StoatWatchVoiceView {
  vidTracks?: () => unknown[];
  focusId?: () => string | undefined;
  focusTrack?: () => unknown;
  trackId?: (track: unknown) => string;
  isFocus?: (track: unknown) => boolean;
  toggleFocus?: (track?: unknown) => unknown;
}

/** `window.__stoatVoice`, as far as the watch-idle sampler reads it: the id of the
 * focused track, which is what makes a screen share the one being watched. The
 * watch casts `__stoatVoice` to `StoatWatchVoiceView`, so the activity sampler
 * reads it through this intersection instead */
export interface StoatFocusVoiceView {
  focusId?: () => string | undefined;
}

/** A remote participant, as the watch controller reads it */
export interface StoatWatchParticipantView {
  sid: string;
  identity: string;
  name?: string;
  trackPublications: Map<string, StoatWatchPublicationView>;
}

/** A track publication, as the watch controller reads it */
export interface StoatWatchPublicationView {
  source: string;
  trackSid?: string | null;
  trackName?: string;
  isSubscribed?: boolean;
  isDesired?: boolean;
  track?: { attachedElements?: unknown[] } | null;
  setSubscribed?: (subscribed: boolean) => unknown;
  /** the guard `guardPub()` stamps once per publication */
  __stoatGuard?: boolean;
}

/** The publication `forgetDisabled()` writes to. LiveKit keeps the cached
 * disabled flag on the subscription entry and declares it `protected` on
 * `RemoteTrackPublication`, so it cannot sit on the view the watch reads and the
 * write goes through this intersection */
export type StoatWatchPublicationWrite = StoatWatchPublicationView & {
  requestedDisabled?: unknown;
};

/** One share's participant and publication pair, as `decorate()` and the plate
 * carry it */
export interface StoatWatchRef {
  participant: StoatWatchParticipantView;
  publication: StoatWatchPublicationView;
  source: string;
}

/** A participant and one of its screen-share publications */
export interface StoatWatchShare {
  part: StoatWatchParticipantView;
  pub: StoatWatchPublicationView;
}

/** `watch.info()`: what the debug reader reports, or the throw it caught */
export interface StoatWatchInfo {
  vids?: number;
  focus?: string | null;
  pins?: string[];
  enabled?: boolean;
  ok?: boolean;
  err?: string;
}

/** `window.__stoatWatch`: watch-on-demand for screen shares. The sidebar row and
 * the user menu read `watchingUser()` and `stopFor()`; the sound sink's muted
 * getter reads `audioWanted()` and `forgetDisabled()`; `stoatPopout.ts` pins
 * shares through `pins` and finds tiles through `shareTile()` */
export interface StoatWatchView {
  enabled: boolean;
  pins: Set<string>;
  /** the room the last `bind()` attached to, so a repeat is a no-op */
  _room: StoatRoomView | null;
  /** the track sids the last tick saw live, which the plate checks before pinning */
  liveSids?: Set<string>;
  ok(): boolean;
  setEnabled(on: boolean): boolean;
  info(): StoatWatchInfo;
  desired(voice: StoatWatchVoiceView | undefined, ref: StoatWatchRef): boolean;
  bind(room: StoatRoomView | null | undefined): void;
  shareOf(userId: string): StoatWatchShare | null;
  watchingUser(userId: string): boolean;
  audioWanted(userId: string): boolean;
  forgetDisabled(pub: StoatWatchPublicationView | null | undefined): void;
  shareBySid(sid: string): StoatWatchShare | null;
  watch(sid: string | null, ref: StoatWatchRef | null): void;
  unwatch(sid: string | null | undefined): void;
  stopFor(userId: string): boolean;
  closeMenu(): void;
  openMenu(ev: MouseEvent, tile: HTMLElement, sid: string): void;
  shareTile(part: StoatWatchParticipantView, sid: string): HTMLElement | null;
  decorate(
    pub: StoatWatchPublicationView,
    ref: StoatWatchRef,
    subscribed: boolean,
  ): void;
  guardPub(pub: StoatWatchPublicationView, ref: StoatWatchRef): void;
  sweep(liveSids: Set<string>): void;
  tick(): void;
}

/** What one guard pass recorded: the move guard stamps `__vaLast`, the mute
 * guard `__vaLastM`, so a later inspection can tell what the menu saw */
export interface StoatGuardRecord {
  self: boolean;
  mem: boolean;
  owner: boolean;
  perm: boolean;
  server: string | undefined;
  r: boolean;
}

/** `window.__stoatNoise`, as the sound gate reads it */
export interface StoatNoiseView {
  pending?(): unknown;
  isReadyFor?(ctx: unknown): unknown;
  ctx?(): unknown;
  prepare?(ctx: unknown, want: boolean): Promise<unknown>;
}

/** One `window.__stoatVT` entry: `{ t, iso, kind }` plus whatever the caller passed */
export interface StoatTraceEntry {
  t: number;
  iso: string;
  kind: string;
  [data: string]: unknown;
}

/** The call fields the trace snapshot and the upload payload carry */
export interface StoatTraceCall {
  channel: string | null;
  state: unknown;
  deafen: boolean;
  mic: boolean;
  layout?: unknown;
}

/** `window.__stoatVoiceTrace()`: the snapshot, or `{ error }` when it threw */
export interface StoatTraceSnapshot {
  at?: string;
  build?: string | null;
  href?: string;
  ua?: string;
  call?: StoatTraceCall | null;
  entries?: StoatTraceEntry[];
  error?: string;
}

/** `window.__stoatTrace(kind, data)`: one ring entry */
export type StoatTracePush = (
  kind: string,
  data?: Record<string, unknown>,
) => void;

/** `window.__stoatTraceUpload(reason)`: upload the ring for inspection */
export type StoatTraceUpload = (reason: string) => void;

/** `window.__stoatSound` / `window.__stoatJoinSound`: run `fn` once quiet */
export type StoatSoundRunner = (fn: () => void, budget?: number) => void;

/** One `window.__stoatDisconnects` ring entry: the last twenty disconnects */
export interface StoatDisconnect {
  t: number;
  reason: string;
  channel: string | null;
}

/** `window.__stoatConnectWithRetry(channel, reason)`: let the ladder reconnect */
export type StoatConnectWithRetry = (
  channel: StoatTraceChannel | null | undefined,
  reason: string,
) => void;

/** `window.__stoatReportDeafen(kind)`: report `is_receiving` / `is_publishing` */
export type StoatReportDeafen = (kind: number) => void;

/** The three sources of activity the report ranks: a voice in the call, a watched
 * screen share, and pointer or key input */
export type StoatActivityKind = "voice" | "watch" | "input";

/** `window.__stoatReportActivity(kind)`: record that one source just made noise */
export type StoatReportActivity = (kind: StoatActivityKind) => void;

/** `window.__stoatAfk`: the two debug readers the activity sampler exposes — the
 * id the watch-idle tick settled on, and whether an activity report is pending */
export interface StoatAfkDebug {
  watching(): string | null;
  reporting(): boolean;
}

/** `window.__voiceAdminUI`: the admin dialog, as the controller raises notices,
 * and as the sidebar row and the context menus raise their actions */
export interface StoatVoiceAdminUi {
  notice?: (title: string, message: string) => void;
  /** `afkSettings()`: raise the dialog's AFK settings tab */
  afkSettings?: () => unknown;
  /** `pickMove(from, userId)`: raise the move dialog for a sidebar user */
  pickMove?: (from: string | null, userId: string) => unknown;
  /** `kick(channel, userId, seconds)`: disconnect a sidebar user from the call */
  kick?: (channel: string | null, userId: string, seconds?: number) => unknown;
  /** `allowAfk(userId)`: let one user speak again while they sit in AFK */
  allowAfk?: (userId: string) => unknown;
  /** `serverMute(userId, muted, serverId)`: mute a user on the server */
  serverMute?: (
    userId: string,
    muted: boolean,
    serverId?: string | null,
  ) => unknown;
  /** `deafen(userId, deafened, serverId)`: deafen a user on the server */
  deafen?: (
    userId: string,
    deafened: boolean,
    serverId?: string | null,
  ) => unknown;
}

/** `window.__voiceAdmin`: the four admin endpoints */
export interface StoatVoiceAdminApi {
  state(): Promise<unknown>;
  kick(channel: string | null, user: string, seconds: number): Promise<unknown>;
  move(from: string | null, to: string | null, user: string): Promise<unknown>;
  deafen(
    user: string,
    deafened: boolean,
    server?: string | null,
  ): Promise<unknown>;
}

/** The window's own geometry, which the watch-idle sampler falls back to when
 * `IntersectionObserver` is not there, and the four listeners the activity sampler
 * attaches to */
export interface StoatActivityWindowView {
  innerWidth: number;
  innerHeight: number;
  addEventListener(
    type: string,
    handler: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    handler: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

/** `window.native`, the Electron and CEF bridge the idle sampler asks: the idle
 * state the platform reports, which on Wayland comes back `"unknown"`. `update` is
 * the updater's own half, which the update-relaunch rejoin asks whether the app just
 * relaunched to apply an update */
export interface StoatNativeView {
  systemIdle?: () => unknown;
  /** `screenPickerResume(hint)`: ask the shell to re-open the picker at a source it
   * still remembers, or `null` to drop the hint. The resume path sends the four
   * fields the picker needs and awaits whatever comes back */
  screenPickerResume?:
    | ((
        hint: {
          id: string;
          name: string;
          isFullScreen: boolean;
          audio: boolean;
        } | null,
      ) => unknown)
    | null;
  update?: {
    relaunchInfo?: () => unknown;
  } | null;
}

/** A source a share can resume from: the picker's own entry, which carries the
 * source id, the display name and whether it is the whole screen or one window.
 * `unknown` because the picker's entry and a remembered marker both satisfy it,
 * so the module never has to import the picker's type */
export interface StoatShareSourceView {
  id?: unknown;
  name?: unknown;
  isFullScreen?: unknown;
}

/** `localStorage["stoat-screen-resume"]`: the share that was up while connected,
 * which is what a call that comes back offers to resume. All the values are
 * strings or booleans because the marker survives a JSON round trip through
 * `localStorage` */
export interface StoatShareResumeRecord {
  channel: string;
  server: string;
  user: string;
  at: number;
  sourceId: string;
  sourceName: string;
  isFullScreen: boolean;
  audio: boolean;
  quality: string;
  active: boolean;
}

/** `window.__stoatDisplayCapture`: what the last `getDisplayMedia()` resolved to,
 * which is where the track id and label the resume path falls back to come from */
export interface StoatDisplayCapture {
  sourceId: string;
  sourceName: string;
  isFullScreen: boolean;
  audio: boolean;
  at: number;
}

/** The globals the ported modules read and write, `window` in production */
export interface StoatVoiceAdminGlobals {
  __stoatRtc?: StoatRtcView | null;
  __stoatVoice?: StoatRtcView | null;
  __stoatState?: StoatStateView | null;
  __stoatLeftAt?: Record<string, number>;
  __stoatJoinedAt?: Record<string, number>;
  /** `window.__stoatMoveTo`: the last follow-along move, so the event dispatch
   * can dedupe a repeat within a second */
  __stoatMoveTo?: { id: string; at: number } | null;
  /** `window.__stoatMoved(channel, channelId)`: the controller follows a
   * private move to another channel */
  __stoatMoved?: ((channel: unknown, channelId: string) => void) | null;
  /** `window.__stoatServerFlagSync`, `__stoatServerMuteRefresh` and
   * `__stoatServerDeafenRefresh`: refresh the server-side flags once an event
   * has touched the voice rosters */
  __stoatServerFlagSync?: (() => void) | null;
  __stoatServerMuteRefresh?: (() => void) | null;
  __stoatServerDeafenRefresh?: (() => void) | null;
  __stoatSwitching?: number;
  __stoatInternalRtc?: number;
  /** `window.__stoatRoomOwner`: the room `connect()` created, stamped before
   * the deferred effect writes it into the signal, so the ownership guard does
   * not depend on when that effect flushes. `unknown` because the guard only
   * ever compares it by identity against a `Room` */
  __stoatRoomOwner?: unknown;
  __stoatJoinBlip?: number;
  __stoatJoinBlipT?: StoatVoiceAdminTimerHandle | null;
  __stoatDisconnects?: StoatDisconnect[];
  __stoatConnectRetry?: number;
  __stoatPageLeaving?: boolean;
  __stoatAutoReconnect?: boolean;
  __stoatVT?: StoatTraceEntry[];
  __stoatVTPending?: boolean;
  __stoatTrace?: StoatTracePush | null;
  __stoatTraceUpload?: StoatTraceUpload | null;
  __stoatVoiceTrace?: (limit?: number) => StoatTraceSnapshot;
  __stoatVoiceTraceDump?: (() => string) | null;
  __stoatVoiceTraceClear?: (() => void) | null;
  __voiceAdmin?: StoatVoiceAdminApi | null;
  __voiceAdminUI?: StoatVoiceAdminUi | null;
  __stoatRejoinPillHide?: (() => void) | null;
  __stoatCancelReconnect?: (() => void) | null;
  __stoatStampRejoin?: ((channel: string) => void) | null;
  __stoatOnVoiceConnected?: ((channel: string) => void) | null;
  __stoatReportDeafen?: StoatReportDeafen | null;
  __stoatConnectWithRetry?: StoatConnectWithRetry | null;
  __stoatShareResumeClear?: (() => void) | null;
  /** `window.__stoatShareRemember(source, quality, audio)`: the share button's own
   * call, which remembers the source so the resume prompt can offer it back */
  __stoatShareRemember?:
    | ((
        source: StoatShareSourceView,
        quality: string,
        audio: boolean,
      ) => StoatShareResumeRecord | null)
    | null;
  /** `window.__stoatShareResume`: the quality the last resume asked for, which the
   * share button reads once the share is up */
  __stoatShareResume?: { quality: string; audio: boolean } | null;
  /** `window.__stoatDisplayCapture`: the last `getDisplayMedia()` result */
  __stoatDisplayCapture?: StoatDisplayCapture | null;
  /** `window.__stoatVoiceStore`: the reactive voice store, which the share reads its
   * quality out of and the resume path writes it back into */
  __stoatVoiceStore?: { screenShareQuality?: unknown } | null;
  __stoatCallLockRelease?: (() => void) | null;
  __stoatNoiseIdle?: (() => void) | null;
  __stoatMicBusy?: (() => void) | null;
  __stoatMicMark?: (value: boolean) => boolean;
  __stoatCanPublish?: (() => boolean) | null;
  __stoatSound?: StoatSoundRunner | null;
  __stoatJoinSound?: StoatSoundRunner | null;
  __stoatFirstJoinDone?: boolean;
  __stoatCallGen?: number;
  __stoatNoise?: StoatNoiseView | null;
  __stoatNoiseReadyAt?: number;
  __stoatNoiseWarmAt?: number;
  __stoatNoiseCtx?: unknown;
  __stoatVoiceCtx?: unknown;
  __stoatVoiceSettings?: { noiseSupression?: string } | null;
  /** `window.__stoatCanMove()`: the sidebar menu's Move / Disconnect guard */
  __stoatCanMove?: (() => boolean) | null;
  /** `window.__stoatCanMute()`: the sidebar menu's server mute / deafen guard */
  __stoatCanMute?: (() => boolean) | null;
  /** `window.__stoatIsServerMuted(userId, serverId)`: the server-side mute flag */
  __stoatIsServerMuted?:
    | ((userId: string, serverId?: string | null) => boolean)
    | null;
  /** `window.__stoatIsServerDeafened(userId, serverId)`: the server-side deafen
   * flag */
  __stoatIsServerDeafened?:
    | ((userId: string, serverId?: string | null) => boolean)
    | null;
  /** `window.__stoatSidebarFlags(userId)`: the camera and screenshare flags the
   * sidebar row reads */
  __stoatSidebarFlags?: ((userId: string) => StoatSidebarFlags) | null;
  /** `window.__stoatSelfId()`: the identity of the local participant, so the
   * deafened icon can tell the local user's own state apart */
  __stoatSelfId?: (() => string | null) | null;
  /** `window.__stoatWatch`: watch-on-demand, as the Stop watching entry reads it */
  __stoatWatch?: StoatWatchView | null;
  /** `window.__stoatAfkTarget(userId)`: whether one user is held in AFK */
  __stoatAfkTarget?: ((userId: string) => boolean) | null;
  /** `window.__stoatAfkChannel`: the AFK channel the last successful `GET /afk`
   * reported, which is what the "Allow speech in AFK" menu gate reads */
  __stoatAfkChannel?: string | null;
  /** `window.__stoatAfkWatch()`: one AFK pass, the 2 s watcher's own body */
  __stoatAfkWatch?: (() => unknown) | null;
  /** `window.__stoatServerMuted` / `__stoatServerMutedByServer`: the mirror of
   * `GET /server-mute`, the union of the server-muted ids and the per-server
   * map the predicates fall back to */
  __stoatServerMuted?: Set<string> | null;
  __stoatServerMutedByServer?: Map<string, Set<string>> | null;
  /** `window.__stoatServerDeafened` / `__stoatServerDeafenedByServer`: the same
   * mirror of `GET /server-deafen` */
  __stoatServerDeafened?: Set<string> | null;
  __stoatServerDeafenedByServer?: Map<string, Set<string>> | null;
  /** `window.__stoatServerFlag(userId, kind)`: the server-imposed flag straight
   * off the mirrors, never off the reactive store, which can lag a write */
  __stoatServerFlag?:
    | ((userId: string, kind: StoatServerFlagKind) => boolean)
    | null;
  /** `window.__stoatSelfFlag(kind)`: `__stoatServerFlag(__stoatSelfId(), kind)` */
  __stoatSelfFlag?: ((kind: StoatServerFlagKind) => boolean) | null;
  /** `window.__stoatServerId()`: the server the current channel belongs to, or
   * the one the route says, or null */
  __stoatServerId?: (() => string | null) | null;
  /** `window.__stoatToast(text, ms)`: the notice the AFK watcher raises when it
   * sees the local user join the AFK channel */
  __stoatToast?: ((text: string, ms?: number) => void) | null;
  /** `window.__stoatIconLast`: the last icon value per user, so the deafened
   * icon only traces when it changes */
  __stoatIconLast?: Record<string, boolean> | null;
  /** `window.__stoatRosterResync()`: one pass over the roster, dropping a ghost
   * on its second miss */
  __stoatRosterResync?: StoatRosterResyncCall | null;
  /** `window.__stoatReportActivity(kind)`: record activity of one of the three
   * sources, and flush it on the 20 s window */
  __stoatReportActivity?: StoatReportActivity | null;
  /** `window.__stoatAfk`: the two debug readers over the watch-idle tick and the
   * pending activity */
  __stoatAfk?: StoatAfkDebug | null;
  /** `window.native`: the platform bridge, which the idle sampler reads
   * `systemIdle` from */
  native?: StoatNativeView | null;
  /** `window.__vaLast` / `__vaLastM`: what the move guard and the mute guard
   * recorded on their last pass */
  __vaLast?: StoatGuardRecord | null;
  __vaLastM?: StoatGuardRecord | null;
}

/** The window view, empty off the browser */
export const stoatVoiceAdminGlobals = (): StoatVoiceAdminGlobals =>
  typeof window === "undefined"
    ? {}
    : (window as unknown as StoatVoiceAdminGlobals);

/** The window view with nothing on it, off the browser */
const offWindowView: StoatActivityWindowView = {
  innerWidth: 0,
  innerHeight: 0,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

/** `window`, as the geometry and the four listeners read it: the ladder's and the
 * ghost's rejoin paths attach their listeners there, so both share one view */
export const stoatVoiceAdminWindow = (): StoatActivityWindowView =>
  typeof window === "undefined"
    ? offWindowView
    : (window as unknown as StoatActivityWindowView);

/** The timers the ported modules arm by default */
export const stoatVoiceAdminTimers: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** `JSON.parse(localStorage.auth).session.token`, or null when there is none */
export const stoatVoiceAdminSessionToken = (
  local: StoatVoiceAdminStorage,
): string | null => {
  try {
    const raw = local.getItem(AUTH_KEY);
    if (raw === null) return null;
    const auth = JSON.parse(raw) as { session?: { token?: unknown } };
    const token = auth?.session?.token;
    return typeof token === "string" ? token : null;
  } catch {
    /* no auth, or one the parse cannot read */
  }
  return null;
};

/** `JSON.parse(localStorage.auth).session.userId`, or null when there is none:
 * the identity the roster resync spares its own entry, and the one the
 * `activeSpeakersChanged` binding looks for in the speaker list */
export const stoatVoiceAdminUserId = (
  local: StoatVoiceAdminStorage,
): string | null => {
  try {
    const raw = local.getItem(AUTH_KEY);
    if (raw === null) return null;
    const auth = JSON.parse(raw) as { session?: { userId?: unknown } };
    const userId = auth?.session?.userId;
    return typeof userId === "string" ? userId : null;
  } catch {
    /* no auth, or one the parse cannot read */
  }
  return null;
};
