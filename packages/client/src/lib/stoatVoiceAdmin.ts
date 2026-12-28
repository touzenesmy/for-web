/**
 * The voice-admin foundation installer, ported from the tail of the patch-web
 * `patch-voiceadmin.js` bundle patch's UI section: the patch ran in one pass over
 * one page, publishing the trace readers (`__stoatTrace`, `__stoatTraceUpload`,
 * `__stoatVoiceTrace`, `__stoatVoiceTraceDump`, `__stoatVoiceTraceClear`), the
 * admin core (`__voiceAdmin`), the reconnect pill's hide
 * (`__stoatRejoinPillHide`), the sound gate's five globals
 * (`__stoatMicBusy`, `__stoatMicMark`, `__stoatCanPublish`, `__stoatSound`,
 * `__stoatJoinSound`), the watch controller (`__stoatWatch`), the AFK watcher's
 * three (`__stoatAfkChannel`, `__stoatAfkWatch`, `__stoatAfkTarget`), the server
 * mute and deafen mirrors with the icons and predicates they carry
 * (`__stoatServerMuted`, `__stoatServerMutedByServer`, `__stoatServerDeafened`,
 * `__stoatServerDeafenedByServer`, `__stoatIsServerMuted`,
 * `__stoatIsServerDeafened`, `__stoatServerMuteRefresh`,
 * `__stoatServerDeafenRefresh`, `__stoatServerFlagSync`, `__stoatServerFlag`,
 * `__stoatSelfFlag`, `__stoatServerId`, `__stoatSelfId`), the sidebar row's camera and
 * screenshare flags (`__stoatSidebarFlags`), the roster resync
 * (`__stoatRosterResync`), the move notice and the toast (`__stoatMoved`, `__stoatToast`),
 * the activity report and its two debug readers (`__stoatReportActivity`, `__stoatAfk`) and
 * the deafen report (`__stoatReportDeafen`), the cross-tab call lock's release
 * (`__stoatCallLockRelease`), the stamp (`__stoatStampRejoin`), the cancel
 * (`__stoatCancelReconnect`), the ladder (`__stoatConnectWithRetry`) and the
 * screen-share resume's three (`__stoatShareResumeClear`, `__stoatShareRemember`,
 * `__stoatOnVoiceConnected`), the admin dialogs and the sidebar drag (`__voiceAdminUI`), then
 * booting the ring with a `boot` entry and one upload. The republish watcher publishes nothing:
 * it reads `__stoatCanPublish`, `__stoatRtc` and `__stoatTrace` and asks
 * `syncMicrophone()`, all of which the earlier modules already published. The stale
 * service-worker check publishes nothing either: it reads `/build.txt` and reloads once when
 * the served id differs from the one the bundle carries.
 * This is the same wiring as a factory: one mount is one instance of each module,
 * `install()` publishes them and `dispose()` unwinds exactly that instance.
 *
 * Deviations from the patch:
 *   - the patch guarded on `window.__voiceAdminUI` and ran once; `install()`
 *     guards on `window.__stoatTrace` instead, so a second installer leaves the
 *     first one's modules and published globals alone
 *   - the patch inlined `BUILD`, the sha256 over the injected bundles computed at
 *     deploy time, into every snapshot and the boot entry; this carries the id
 *     `buildStamp.plugin.ts` defines at build time and hands it to every snapshot, and
 *     only falls back to `collectBuildStamp()` at install when the bundle carries none
 *   - the patch ran the stale service-worker check inline in the one pass, as a promise
 *     it never awaited; the installer builds it after the screen-share resume and calls its
 *     `check()` once at install. The check arms nothing and publishes nothing, so there is
 *     nothing for `dispose()` to unwind, and it is reachable through the installer's
 *     `staleSw()`
 *   - the patch reached for `window`, `document` and `setTimeout` directly; the
 *     installer routes all three through `globals()`, `document` and `timers()`,
 *     and hands each module its own deps so a test can inject plain objects
 *   - the boot upload's 4 s timer is remembered, so `dispose()` clears it
 *   - `dispose()` deletes each published global only when it still holds the
 *     function this installer published, so a foreign one is left alone.
 *     `__stoatAfkChannel` is the one that is a value rather than a function, and
 *     the AFK module rewrites it on every successful `GET /afk`, so it is
 *     compared against the channel the module holds now and not against the one
 *     it published
 *   - the patch read the call state off its own locals; the installer builds the RTC
 *     state readers once and hands them to the activity sampler as its `inCall()` and
 *     `channelId()`, so `deps.rtcState` injects them
 *   - the patch built the call lock, the markers, the ladder, the stale self pass and the
 *     screen-share resume inline in the one pass, sharing its own locals; the installer builds
 *     the five as modules in the same order and shares one instance of each: the markers, the
 *     lock, the RTC state and the pill go into the ladder, the ghost and the share resume, so a
 *     test can inject each of the five through `deps.callLock`, `deps.markers`, `deps.ladder`,
 *     `deps.ghost` and `deps.shareResume`
 *   - the patch built the AFK settings dialog, the move dialog and the four context-menu
 *     actions inline in the one pass; the installer builds them as two modules in the same
 *     order, after the screen-share resume, and shares one instance of each, so a test can
 *     inject them through `deps.ui` and `deps.drag`. The drag publishes no global of its own:
 *     it is reachable through the installer's `drag()`, and its listeners go on the document
 *     the installer hands it
 *   - the markers have no `dispose()`: they only read and write stores, so there is nothing to
 *     unwind, and `dispose()` disposes the other four
 */

import { collectBuildStamp } from "./diagnostics";
import type { StoatActivity, StoatActivityDeps } from "./stoatActivity";
import { createStoatActivity } from "./stoatActivity";
import type { StoatAfk, StoatAfkDeps } from "./stoatAfk";
import { createStoatAfk } from "./stoatAfk";
import type { StoatCallLock, StoatCallLockDeps } from "./stoatCallLock";
import { createStoatCallLock } from "./stoatCallLock";
import type { StoatDragDrop, StoatDragDropDeps } from "./stoatDragDrop";
import { createStoatDragDrop } from "./stoatDragDrop";
import type {
  StoatRejoinLadder,
  StoatRejoinLadderDeps,
} from "./stoatRejoinLadder";
import { createStoatRejoinLadder } from "./stoatRejoinLadder";
import type {
  StoatRejoinMarkers,
  StoatRejoinMarkersDeps,
} from "./stoatRejoinMarkers";
import { createStoatRejoinMarkers } from "./stoatRejoinMarkers";
import type { StoatRejoinPill, StoatRejoinPillDeps } from "./stoatRejoinPill";
import { createStoatRejoinPill } from "./stoatRejoinPill";
import type {
  StoatRosterResync,
  StoatRosterResyncDeps,
} from "./stoatRosterResync";
import { createStoatRosterResync } from "./stoatRosterResync";
import type { StoatRtcStateDeps } from "./stoatRtcState";
import { createStoatRtcState } from "./stoatRtcState";
import type { StoatSelfGhost, StoatSelfGhostDeps } from "./stoatSelfGhost";
import { createStoatSelfGhost } from "./stoatSelfGhost";
import type {
  StoatServerFlags,
  StoatServerFlagsDeps,
} from "./stoatServerFlags";
import { createStoatServerFlags } from "./stoatServerFlags";
import type {
  StoatServerRepublish,
  StoatServerRepublishDeps,
} from "./stoatServerRepublish";
import { createStoatServerRepublish } from "./stoatServerRepublish";
import type {
  StoatShareResume,
  StoatShareResumeDeps,
} from "./stoatShareResume";
import { createStoatShareResume } from "./stoatShareResume";
import type {
  StoatSidebarFlagsDeps,
  StoatSidebarFlagsModule,
} from "./stoatSidebarFlags";
import { createStoatSidebarFlags } from "./stoatSidebarFlags";
import type { StoatSoundGate, StoatSoundGateDeps } from "./stoatSoundGate";
import { createStoatSoundGate } from "./stoatSoundGate";
import type { StoatStaleSw, StoatStaleSwDeps } from "./stoatStaleSw";
import { createStoatStaleSw, stoatBuildId } from "./stoatStaleSw";
import type { StoatToast, StoatToastDeps } from "./stoatToast";
import { createStoatToast } from "./stoatToast";
import type {
  StoatVoiceAdminCore,
  StoatVoiceAdminCoreDeps,
  StoatVoiceAdminDialog,
  StoatVoiceAdminDialogDeps,
} from "./stoatVoiceAdminCore";
import {
  createStoatVoiceAdminCore,
  createStoatVoiceAdminDialog,
} from "./stoatVoiceAdminCore";
import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import type {
  StoatVoiceAdminUiDeps,
  StoatVoiceAdminUiModule,
} from "./stoatVoiceAdminUI";
import { createStoatVoiceAdminUi } from "./stoatVoiceAdminUI";
import type { StoatVoiceTrace, StoatVoiceTraceDeps } from "./stoatVoiceTrace";
import { createStoatVoiceTrace } from "./stoatVoiceTrace";
import type { StoatWatch, StoatWatchDeps } from "./stoatWatch";
import { createStoatWatch } from "./stoatWatch";

/** How long after boot the ring is uploaded, ms */
const BOOT_UPLOAD_MS = 4000;

/** Everything a test can hand the installer */
export interface StoatVoiceAdminDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document to build the pill and dialog in; `document` by default */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The deps of the trace module */
  trace?: StoatVoiceTraceDeps;
  /** The deps of the admin core */
  core?: StoatVoiceAdminCoreDeps;
  /** The deps of the dialog */
  dialog?: StoatVoiceAdminDialogDeps;
  /** The deps of the reconnect pill */
  pill?: StoatRejoinPillDeps;
  /** The deps of the sound gate */
  gate?: StoatSoundGateDeps;
  /** The deps of the watch controller */
  watch?: StoatWatchDeps;
  /** The deps of the AFK watcher */
  afk?: StoatAfkDeps;
  /** The deps of the server mute and deafen mirrors */
  flags?: StoatServerFlagsDeps;
  /** The deps of the sidebar row's camera and screenshare flags */
  sidebarFlags?: StoatSidebarFlagsDeps;
  /** The deps of the server-unmute republish watcher */
  republish?: StoatServerRepublishDeps;
  /** The deps of the RTC state readers */
  rtcState?: StoatRtcStateDeps;
  /** The deps of the roster resync */
  resync?: StoatRosterResyncDeps;
  /** The deps of the move notice and the toast */
  toast?: StoatToastDeps;
  /** The deps of the activity sampler */
  activity?: StoatActivityDeps;
  /** The deps of the cross-tab call lock */
  callLock?: StoatCallLockDeps;
  /** The deps of the rejoin markers */
  markers?: StoatRejoinMarkersDeps;
  /** The deps of the reconnect ladder */
  ladder?: StoatRejoinLadderDeps;
  /** The deps of the stale self pass */
  ghost?: StoatSelfGhostDeps;
  /** The deps of the one-click screen-share resume */
  shareResume?: StoatShareResumeDeps;
  /** The deps of the stale service-worker check */
  staleSw?: StoatStaleSwDeps;
  /** The deps of the admin UI dialogs */
  ui?: StoatVoiceAdminUiDeps;
  /** The deps of the sidebar drag-and-drop */
  drag?: StoatDragDropDeps;
  /** The build stamp; `collectBuildStamp()` by default */
  stamp?: () => Promise<string>;
  /** The build id the bundle carries; the embedded constant by default */
  buildId?: () => string;
  /** `location.href`, for the boot entry */
  href?: () => string;
}

/** The handle the installer returns */
export interface StoatVoiceAdminInstaller {
  /** Build and publish unless the ring is already published */
  install(): boolean;
  /** Whatever this installer published, or the module it published */
  trace(): StoatVoiceTrace | null;
  pill(): StoatRejoinPill | null;
  gate(): StoatSoundGate | null;
  watch(): StoatWatch | null;
  afk(): StoatAfk | null;
  flags(): StoatServerFlags | null;
  sidebarFlags(): StoatSidebarFlagsModule | null;
  republish(): StoatServerRepublish | null;
  resync(): StoatRosterResync | null;
  toast(): StoatToast | null;
  activity(): StoatActivity | null;
  markers(): StoatRejoinMarkers | null;
  callLock(): StoatCallLock | null;
  ladder(): StoatRejoinLadder | null;
  ghost(): StoatSelfGhost | null;
  shareResume(): StoatShareResume | null;
  staleSw(): StoatStaleSw | null;
  ui(): StoatVoiceAdminUiModule | null;
  drag(): StoatDragDrop | null;
  admin(): StoatVoiceAdminCore | null;
  /** Unwind: every module, the boot upload, then the published globals */
  dispose(): void;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The href the boot entry carries */
const defaultHref = (): string =>
  typeof location === "undefined" ? "" : location.href;

/** Build, publish and boot the voice-admin foundation */
export function createStoatVoiceAdminInstaller(
  deps?: StoatVoiceAdminDeps,
): StoatVoiceAdminInstaller {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const href = deps?.href ?? defaultHref;
  const stamp = deps?.stamp ?? collectBuildStamp;
  const buildId = deps?.buildId ?? stoatBuildId;

  let traceRef: StoatVoiceTrace | null = null;
  let coreRef: StoatVoiceAdminCore | null = null;
  let dialogRef: StoatVoiceAdminDialog | null = null;
  let pillRef: StoatRejoinPill | null = null;
  let gateRef: StoatSoundGate | null = null;
  let watchRef: StoatWatch | null = null;
  let afkRef: StoatAfk | null = null;
  let flagsRef: StoatServerFlags | null = null;
  let sidebarFlagsRef: StoatSidebarFlagsModule | null = null;
  let republishRef: StoatServerRepublish | null = null;
  let resyncRef: StoatRosterResync | null = null;
  let toastRef: StoatToast | null = null;
  let activityRef: StoatActivity | null = null;
  let markersRef: StoatRejoinMarkers | null = null;
  let callLockRef: StoatCallLock | null = null;
  let ladderRef: StoatRejoinLadder | null = null;
  let ghostRef: StoatSelfGhost | null = null;
  let shareResumeRef: StoatShareResume | null = null;
  let staleSwRef: StoatStaleSw | null = null;
  let uiRef: StoatVoiceAdminUiModule | null = null;
  let dragRef: StoatDragDrop | null = null;
  let bootTimer: StoatVoiceAdminTimerHandle | null = null;
  let buildStamp: string | null = buildId() || null;

  function install(): boolean {
    if (globals().__stoatTrace) return false;

    const trace = createStoatVoiceTrace({
      globals,
      timers,
      build: () => buildStamp,
      ...deps?.trace,
    });
    const core = createStoatVoiceAdminCore({ globals, ...deps?.core });
    const dialog = createStoatVoiceAdminDialog({
      document: doc,
      ...deps?.dialog,
    });
    const pill = createStoatRejoinPill({
      globals,
      document: doc,
      timers,
      ...deps?.pill,
    });
    const gate = createStoatSoundGate({ globals, timers, ...deps?.gate });
    const watch = createStoatWatch({
      globals,
      document: doc,
      timers,
      ...deps?.watch,
    });
    const afk = createStoatAfk({ globals, timers, ...deps?.afk });
    const flags = createStoatServerFlags({
      globals,
      document: doc,
      timers,
      ...deps?.flags,
    });
    const sidebar = createStoatSidebarFlags({
      globals,
      ...deps?.sidebarFlags,
    });
    const republish = createStoatServerRepublish({
      globals,
      timers,
      ...deps?.republish,
    });
    const rtc = createStoatRtcState({ globals, ...deps?.rtcState });
    const resync = createStoatRosterResync({
      globals,
      timers,
      document: doc,
      ...deps?.resync,
    });
    const toast = createStoatToast({
      document: doc,
      timers,
      ...deps?.toast,
    });
    const activity = createStoatActivity({
      globals,
      document: doc,
      timers,
      inCall: rtc.inCall,
      channelId: rtc.channelId,
      ...deps?.activity,
    });
    const markers = createStoatRejoinMarkers({
      globals,
      inCall: rtc.inCall,
      connecting: rtc.connecting,
      channelId: rtc.channelId,
      ...deps?.markers,
    });
    const callLock = createStoatCallLock({
      globals,
      inCall: rtc.inCall,
      connecting: rtc.connecting,
      ...deps?.callLock,
    });
    const ladder = createStoatRejoinLadder({
      globals,
      timers,
      document: doc,
      markers,
      lock: callLock,
      rtcState: rtc,
      pill,
      ...deps?.ladder,
    });
    const ghost = createStoatSelfGhost({
      globals,
      timers,
      markers,
      lock: callLock,
      rtcState: rtc,
      pill,
      ...deps?.ghost,
    });
    const shareResume = createStoatShareResume({
      globals,
      document: doc,
      timers,
      inCall: rtc.inCall,
      channelId: rtc.channelId,
      lock: callLock,
      ...deps?.shareResume,
    });
    const staleSw = createStoatStaleSw(deps?.staleSw);
    const ui = createStoatVoiceAdminUi({
      globals,
      document: doc,
      timers,
      ...deps?.ui,
    });
    const drag = createStoatDragDrop({
      globals,
      document: doc,
      timers,
      ...deps?.drag,
    });
    traceRef = trace;
    coreRef = core;
    dialogRef = dialog;
    pillRef = pill;
    gateRef = gate;
    watchRef = watch;
    afkRef = afk;
    flagsRef = flags;
    sidebarFlagsRef = sidebar;
    republishRef = republish;
    resyncRef = resync;
    toastRef = toast;
    activityRef = activity;
    markersRef = markers;
    callLockRef = callLock;
    ladderRef = ladder;
    ghostRef = ghost;
    shareResumeRef = shareResume;
    staleSwRef = staleSw;
    uiRef = ui;
    dragRef = drag;

    const g = globals();
    g.__stoatTrace = trace.push;
    g.__stoatTraceUpload = trace.upload;
    g.__stoatVoiceTrace = trace.voiceTrace;
    g.__stoatVoiceTraceDump = trace.dump;
    g.__stoatVoiceTraceClear = trace.clear;
    g.__voiceAdmin = core;
    g.__stoatRejoinPillHide = pill.hide;
    g.__stoatMicBusy = gate.micBusy;
    g.__stoatMicMark = gate.micMark;
    g.__stoatCanPublish = gate.canPublish;
    g.__stoatSound = gate.sound;
    g.__stoatJoinSound = gate.joinSound;
    g.__stoatWatch = watch.view;
    g.__stoatAfkChannel = afk.channel;
    g.__stoatAfkWatch = afk.watch;
    g.__stoatAfkTarget = afk.target;
    g.__stoatServerMuted = flags.muted;
    g.__stoatServerMutedByServer = flags.mutedByServer;
    g.__stoatServerDeafened = flags.deafened;
    g.__stoatServerDeafenedByServer = flags.deafenedByServer;
    g.__stoatIsServerMuted = flags.isServerMuted;
    g.__stoatIsServerDeafened = flags.isServerDeafened;
    g.__stoatServerMuteRefresh = flags.refreshMute;
    g.__stoatServerDeafenRefresh = flags.refreshDeafen;
    g.__stoatServerFlagSync = flags.syncIcons;
    g.__stoatServerFlag = flags.serverFlag;
    g.__stoatSelfFlag = flags.selfFlag;
    g.__stoatServerId = flags.serverId;
    g.__stoatSelfId = flags.selfId;
    g.__stoatSidebarFlags = sidebar.flags;
    g.__stoatRosterResync = resync.resync;
    g.__stoatMoved = toast.moved;
    g.__stoatToast = toast.toast;
    g.__stoatReportActivity = activity.report;
    g.__stoatAfk = activity.afk;
    g.__stoatReportDeafen = activity.reportDeafen;
    g.__stoatCallLockRelease = callLock.release;
    g.__stoatStampRejoin = markers.stampRejoin;
    g.__stoatCancelReconnect = ladder.cancel;
    g.__stoatConnectWithRetry = ladder.withRetry;
    g.__stoatShareResumeClear = shareResume.clearWithHint;
    g.__stoatShareRemember = shareResume.remember;
    g.__stoatOnVoiceConnected = shareResume.onVoiceConnected;
    g.__voiceAdminUI = ui.view;

    trace.hydrate();
    trace.push("boot", { build: buildStamp, href: href() });
    void staleSw.check();
    stamp()
      .then((value) => {
        if (buildStamp === null) buildStamp = value;
      })
      .catch(() => undefined);
    bootTimer = timers.timeout(() => trace.upload("boot"), BOOT_UPLOAD_MS);
    return true;
  }

  function dispose(): void {
    const trace = traceRef;
    traceRef = null;
    const core = coreRef;
    coreRef = null;
    const dialog = dialogRef;
    dialogRef = null;
    const pill = pillRef;
    pillRef = null;
    const gate = gateRef;
    gateRef = null;
    const watch = watchRef;
    watchRef = null;
    const afk = afkRef;
    afkRef = null;
    const flags = flagsRef;
    flagsRef = null;
    const sidebar = sidebarFlagsRef;
    sidebarFlagsRef = null;
    const republish = republishRef;
    republishRef = null;
    const resync = resyncRef;
    resyncRef = null;
    const toast = toastRef;
    toastRef = null;
    const activity = activityRef;
    activityRef = null;
    const markers = markersRef;
    markersRef = null;
    const callLock = callLockRef;
    callLockRef = null;
    const ladder = ladderRef;
    ladderRef = null;
    const ghost = ghostRef;
    ghostRef = null;
    const shareResume = shareResumeRef;
    shareResumeRef = null;
    staleSwRef = null;
    const ui = uiRef;
    uiRef = null;
    const drag = dragRef;
    dragRef = null;
    const boot = bootTimer;
    bootTimer = null;
    if (boot !== null) timers.clearTimeout(boot);
    trace?.dispose();
    dialog?.dispose();
    pill?.dispose();
    gate?.dispose();
    watch?.dispose();
    afk?.dispose();
    flags?.dispose();
    republish?.dispose();
    resync?.dispose();
    toast?.dispose();
    activity?.dispose();
    callLock?.dispose();
    ladder?.dispose();
    ghost?.dispose();
    shareResume?.dispose();
    ui?.dispose();
    drag?.dispose();

    const g = globals();
    if (trace) {
      if (g.__stoatTrace === trace.push) delete g.__stoatTrace;
      if (g.__stoatTraceUpload === trace.upload) delete g.__stoatTraceUpload;
      if (g.__stoatVoiceTrace === trace.voiceTrace) delete g.__stoatVoiceTrace;
      if (g.__stoatVoiceTraceDump === trace.dump)
        delete g.__stoatVoiceTraceDump;
      if (g.__stoatVoiceTraceClear === trace.clear)
        delete g.__stoatVoiceTraceClear;
    }
    if (core && g.__voiceAdmin === core) delete g.__voiceAdmin;
    if (pill && g.__stoatRejoinPillHide === pill.hide)
      delete g.__stoatRejoinPillHide;
    if (gate) {
      if (g.__stoatMicBusy === gate.micBusy) delete g.__stoatMicBusy;
      if (g.__stoatMicMark === gate.micMark) delete g.__stoatMicMark;
      if (g.__stoatCanPublish === gate.canPublish) delete g.__stoatCanPublish;
      if (g.__stoatSound === gate.sound) delete g.__stoatSound;
      if (g.__stoatJoinSound === gate.joinSound) delete g.__stoatJoinSound;
    }
    if (watch && g.__stoatWatch === watch.view) delete g.__stoatWatch;
    if (afk) {
      if (g.__stoatAfkChannel === afk.channel) delete g.__stoatAfkChannel;
      if (g.__stoatAfkWatch === afk.watch) delete g.__stoatAfkWatch;
      if (g.__stoatAfkTarget === afk.target) delete g.__stoatAfkTarget;
    }
    if (flags) {
      if (g.__stoatServerMuted === flags.muted) delete g.__stoatServerMuted;
      if (g.__stoatServerMutedByServer === flags.mutedByServer)
        delete g.__stoatServerMutedByServer;
      if (g.__stoatServerDeafened === flags.deafened)
        delete g.__stoatServerDeafened;
      if (g.__stoatServerDeafenedByServer === flags.deafenedByServer)
        delete g.__stoatServerDeafenedByServer;
      if (g.__stoatIsServerMuted === flags.isServerMuted)
        delete g.__stoatIsServerMuted;
      if (g.__stoatIsServerDeafened === flags.isServerDeafened)
        delete g.__stoatIsServerDeafened;
      if (g.__stoatServerMuteRefresh === flags.refreshMute)
        delete g.__stoatServerMuteRefresh;
      if (g.__stoatServerDeafenRefresh === flags.refreshDeafen)
        delete g.__stoatServerDeafenRefresh;
      if (g.__stoatServerFlagSync === flags.syncIcons)
        delete g.__stoatServerFlagSync;
      if (g.__stoatServerFlag === flags.serverFlag) delete g.__stoatServerFlag;
      if (g.__stoatSelfFlag === flags.selfFlag) delete g.__stoatSelfFlag;
      if (g.__stoatServerId === flags.serverId) delete g.__stoatServerId;
      if (g.__stoatSelfId === flags.selfId) delete g.__stoatSelfId;
    }
    if (sidebar && g.__stoatSidebarFlags === sidebar.flags)
      delete g.__stoatSidebarFlags;
    if (resync && g.__stoatRosterResync === resync.resync)
      delete g.__stoatRosterResync;
    if (toast) {
      if (g.__stoatMoved === toast.moved) delete g.__stoatMoved;
      if (g.__stoatToast === toast.toast) delete g.__stoatToast;
    }
    if (activity) {
      if (g.__stoatReportActivity === activity.report)
        delete g.__stoatReportActivity;
      if (g.__stoatAfk === activity.afk) delete g.__stoatAfk;
      if (g.__stoatReportDeafen === activity.reportDeafen)
        delete g.__stoatReportDeafen;
    }
    if (callLock && g.__stoatCallLockRelease === callLock.release)
      delete g.__stoatCallLockRelease;
    if (markers && g.__stoatStampRejoin === markers.stampRejoin)
      delete g.__stoatStampRejoin;
    if (ladder && g.__stoatCancelReconnect === ladder.cancel)
      delete g.__stoatCancelReconnect;
    if (ladder && g.__stoatConnectWithRetry === ladder.withRetry)
      delete g.__stoatConnectWithRetry;
    if (shareResume) {
      if (g.__stoatShareResumeClear === shareResume.clearWithHint)
        delete g.__stoatShareResumeClear;
      if (g.__stoatShareRemember === shareResume.remember)
        delete g.__stoatShareRemember;
      if (g.__stoatOnVoiceConnected === shareResume.onVoiceConnected)
        delete g.__stoatOnVoiceConnected;
    }
    if (ui && g.__voiceAdminUI === ui.view) delete g.__voiceAdminUI;
  }

  return {
    install,
    trace: () => traceRef,
    pill: () => pillRef,
    gate: () => gateRef,
    watch: () => watchRef,
    afk: () => afkRef,
    flags: () => flagsRef,
    sidebarFlags: () => sidebarFlagsRef,
    republish: () => republishRef,
    resync: () => resyncRef,
    toast: () => toastRef,
    activity: () => activityRef,
    markers: () => markersRef,
    callLock: () => callLockRef,
    ladder: () => ladderRef,
    ghost: () => ghostRef,
    shareResume: () => shareResumeRef,
    staleSw: () => staleSwRef,
    ui: () => uiRef,
    drag: () => dragRef,
    admin: () => coreRef,
    dispose,
  };
}

/** Build, publish and boot: the side-effect install `index.tsx` imports */
export function installStoatVoiceAdmin(
  deps?: StoatVoiceAdminDeps,
): StoatVoiceAdminInstaller {
  const installer = createStoatVoiceAdminInstaller(deps);
  installer.install();
  return installer;
}

// install on import: index.tsx imports this module after the gate card, so the
// ring, the admin core, the pill and the sound gate exist before the first voice
// channel opens
if (typeof window !== "undefined") installStoatVoiceAdmin();
