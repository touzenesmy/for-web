/**
 * Watch-on-demand for screen shares, ported from the patch-web
 * `patch-voiceadmin.js` bundle patch's "watch-on-demand for screen shares"
 * section: with two or more video tracks in the call the client decoded every
 * share at once, and only the share the viewer asked for should stay subscribed.
 * The rest are unsubscribed and covered by a "Click to watch" plate, with a
 * context menu on the tile offering "User menu…" and "Watch this stream" or
 * "Stop watching". The chosen share is remembered by `trackSid`, not by the
 * app's focus: focus can point at a track that has ended, and the app refuses to
 * focus at all when fewer than two video tracks exist, so a focus-only rule could
 * leave a share permanently unwatchable. Focus is still adopted when it is valid
 * (clicking the tile itself zooms and watches), and a dangling focus id is
 * cleared so it cannot poison the next choice.
 *
 * The patch is a section of one bundle: `__stoatWatch` becomes one factory whose
 * view is published by the installer, and the 1.5 s sweep the patch armed next to
 * the object literal is armed by the factory.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `sessionStorage`, `setTimeout`
 *     and `setInterval` directly; `globals()`, `document`, `session()` and
 *     `timers` are injected, so a test can inject plain objects and fake timers,
 *     and `dispose()` clears the sweep interval, every armed timer and the open
 *     menu
 *   - `desired()` asks for `isFocus` through `!!v?.isFocus?.(ref)` where the
 *     patch let a voice without one throw into its `catch` and return `true`; the
 *     view type makes every member optional, so the port asks instead of throwing
 *   - the plate's click handler read `window.__stoatWatch` in the patch; the port
 *     reads the closure's own view, which is what the installer published
 *   - `openMenu()`, `decorate()`, `shareTile()` and `sweep()` do nothing without
 *     an injected `document`
 *   - the patch kept `_menu` and `_menuClose` on the view; they are closure state
 *     here, so only `closeMenu()`, `openMenu()` and `tick()` reach them
 */

import { SOUNDBOARD_TRACK_NAME } from "../../components/rtc/soundboardSink";
import type {
  StoatRoomView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
  StoatWatchInfo,
  StoatWatchParticipantView,
  StoatWatchPublicationView,
  StoatWatchPublicationWrite,
  StoatWatchRef,
  StoatWatchShare,
  StoatWatchView,
  StoatWatchVoiceView,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** The session key the enabled preference is remembered under */
const WATCH_KEY = "stoat-watch-enabled";

/** How long a room event waits before the tick that answers it, ms */
const KICK_MS = 80;

/** How often the plate sweep runs, ms */
const SWEEP_MS = 1500;

/** How long after a watch the plate is re-created, ms */
const POST_WATCH_TICK_MS = 60;

/** The source a screen-share video track is published with */
const SCREEN_SHARE_SOURCE = "screen_share";

/** The source a screen-share's system audio is published with */
const SCREEN_SHARE_AUDIO_SOURCE = "screen_share_audio";

/** The eight room events the watch re-ticks on */
const WATCH_EVENTS = [
  "trackSubscribed",
  "trackUnsubscribed",
  "trackPublished",
  "trackUnpublished",
  "participantDisconnected",
  "trackMuted",
  "trackUnmuted",
  "participantConnected",
];

/** The cover over an unsubscribed share's tile */
const WATCH_PLATE_CSS =
  "position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;" +
  "align-items:center;justify-content:center;gap:6px;border:0;padding:0;" +
  "background:rgba(0,0,0,.62);color:#fff;font:12px/1.3 system-ui,sans-serif;cursor:pointer";

/** The watch menu the tile's context menu opens */
const WATCH_MENU_CSS =
  "position:fixed;z-index:2147483000;min-width:186px;padding:5px;border-radius:9px;" +
  "background:var(--md-sys-color-surface-container-high,#1d1d24);color:var(--md-sys-color-on-surface,#e6e6ea);" +
  "border:1px solid color-mix(in srgb,currentColor 16%,transparent);box-shadow:0 10px 28px rgba(0,0,0,.5);" +
  "font:13px/1.3 system-ui,sans-serif";

/** One row of the watch menu */
const WATCH_MENU_ITEM_CSS =
  "display:block;width:100%;text-align:left;padding:7px 10px;border:0;border-radius:6px;" +
  "background:transparent;color:inherit;font:inherit;cursor:pointer";

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The session store, null off the browser */
const defaultSession = (): StoatVoiceAdminStorage | null =>
  typeof sessionStorage === "undefined" ? null : sessionStorage;

/** One share's participant and publication pair */
const watchRef = (
  part: StoatWatchParticipantView,
  pub: StoatWatchPublicationView,
): StoatWatchRef => ({
  participant: part,
  publication: pub,
  source: pub.source,
});

/** The track sid a ref points at, null when it has none */
const watchSid = (ref: StoatWatchRef | null | undefined): string | null =>
  (ref?.publication?.trackSid as string | null | undefined) || null;

/** The remote participants a room view carries, none when it has no map */
const remoteParts = (
  room: StoatRoomView,
): Iterable<StoatWatchParticipantView> =>
  room.remoteParticipants?.values() ?? [];

/** Everything the watch controller reads from the outside world */
export interface StoatWatchDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document to decorate and menu in; `document` by default */
  document?: Document | null;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The session store the enabled preference is written to; `sessionStorage` by default */
  session?: StoatVoiceAdminStorage | null;
}

/** The watch controller */
export interface StoatWatch {
  /** The view the installer publishes as `window.__stoatWatch` */
  view: StoatWatchView;
  /** Unwind: the sweep interval, every armed timer, the open menu */
  dispose(): void;
}

/** Build the watch controller over the outside world */
export function createStoatWatch(deps?: StoatWatchDeps): StoatWatch {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const session = deps?.session === undefined ? defaultSession() : deps.session;

  const pending = new Set<StoatVoiceAdminTimerHandle>();
  let menu: HTMLElement | null = null;
  let menuClose: ((e: Event) => void) | null = null;
  let sweepTimer: StoatVoiceAdminTimerHandle | null = null;

  /** `window.__stoatVoice`, cast to the six members the watch asks for */
  const voice = (): StoatWatchVoiceView | undefined => {
    const g = globals().__stoatVoice;
    return g ? (g as unknown as StoatWatchVoiceView) : undefined;
  };

  /** Arm `fn`, remembering the handle so `dispose()` can clear it */
  function arm(fn: () => void, ms: number): void {
    const handle: StoatVoiceAdminTimerHandle = timers.timeout(() => {
      pending.delete(handle);
      fn();
    }, ms);
    pending.add(handle);
  }

  function readEnabled(): boolean {
    try {
      return (session?.getItem(WATCH_KEY) ?? "1") !== "0";
    } catch {
      return true;
    }
  }

  function persistEnabled(on: boolean): void {
    try {
      session?.setItem(WATCH_KEY, on ? "1" : "0");
    } catch {
      /* a session store that refuses the write */
    }
  }

  function ok(): boolean {
    const v = voice();
    return !!(
      v &&
      typeof v.vidTracks === "function" &&
      typeof v.isFocus === "function" &&
      typeof v.toggleFocus === "function" &&
      typeof v.trackId === "function" &&
      typeof v.focusId === "function" &&
      typeof v.focusTrack === "function"
    );
  }

  function setEnabled(on: boolean): boolean {
    view.enabled = !!on;
    persistEnabled(view.enabled);
    view.tick();
    return view.enabled;
  }

  function info(): StoatWatchInfo {
    try {
      const v = voice();
      const tracks = v?.vidTracks ? v.vidTracks() : [];
      return {
        vids: tracks.length,
        focus: v?.focusId ? (v.focusId() ?? null) : null,
        pins: [...view.pins],
        enabled: view.enabled,
        ok: ok(),
      };
    } catch (e) {
      return { err: String(e).slice(0, 60) };
    }
  }

  function desired(
    v: StoatWatchVoiceView | undefined,
    ref: StoatWatchRef,
  ): boolean {
    let tracks: unknown[] = [];
    try {
      tracks = v?.vidTracks ? v.vidTracks() : [];
    } catch {
      /* no tracks to count */
    }
    if (tracks.length <= 1) return true;
    const sid = watchSid(ref);
    if (sid && view.pins.has(sid)) return true;
    return !!v?.isFocus?.(ref);
  }

  function bind(room: StoatRoomView | null | undefined): void {
    if (!room || view._room === room) return;
    view._room = room;
    const kick = (): void => {
      arm(() => {
        view.tick();
      }, KICK_MS);
    };
    for (const event of WATCH_EVENTS) {
      try {
        room.on?.(event, kick);
      } catch {
        /* a room without that event */
      }
    }
  }

  function shareOf(userId: string): StoatWatchShare | null {
    try {
      const room = globals().__stoatRtc?.room?.();
      if (!room || !userId) return null;
      const part = room.remoteParticipants?.get(userId);
      if (!part) return null;
      for (const pub of part.trackPublications.values())
        if (pub.source === SCREEN_SHARE_SOURCE) return { part, pub };
    } catch {
      /* a room that cannot be read */
    }
    return null;
  }

  function watchingUser(userId: string): boolean {
    // The app renders this inside a Show whose condition is a memo: reading a
    // plain property would evaluate once and never update. Touching the voice
    // store's focus signal (which every watch/stop action changes) is what makes
    // the menu entry appear and disappear reactively.
    try {
      voice()?.focusId?.();
    } catch {
      /* a voice without a focus store */
    }
    // Only meaningful while that user actually has a live screen-share
    // publication AND this client is subscribed to it. With the gate disabled
    // everything is watched by definition, so the entry would be a no-op.
    if (!view.enabled) return false;
    const s = shareOf(userId);
    if (!s || !s.pub.trackSid) return false;
    if (view.pins.has(s.pub.trackSid)) return true;
    try {
      const ref = watchRef(s.part, s.pub);
      const v = voice();
      return !!(v && v.isFocus && v.isFocus(ref));
    } catch {
      return false;
    }
  }

  // A share's sound belongs to the share: the stock audio sink subscribes every
  // audio track of a participant, screen-share system audio included, so the
  // sound kept playing after the watch was stopped and the tile was gone. Read
  // from the sink's muted getter (which is why focusId() is touched: that signal
  // is what makes the getter re-run) and from tick(), so it must stay cheap and
  // must never throw — a throw inside the getter breaks every audio element.
  function audioWanted(userId: string): boolean {
    try {
      if (!view.enabled) return true;
      voice()?.focusId?.();
      const s = shareOf(userId);
      if (!s || !s.pub) return true;
      return desired(voice(), watchRef(s.part, s.pub));
    } catch {
      return true;
    }
  }

  // livekit-server keeps a subscriber's per-track settings on the subscription
  // entry and drops them when that entry goes away. After we unsubscribe a
  // share's sound the client's cached "disabled" flag has to go with it:
  // setEnabled() returns early when the cached value already matches, so a
  // re-watched muted share would never be told to the SFU, which would then
  // forward audio to an element the app thinks is silent. Silent at 100 %, but
  // the >100 % boost path plays through Web Audio and ignores the element's
  // muted flag, so it is audible.
  function forgetDisabled(
    pub: StoatWatchPublicationView | null | undefined,
  ): void {
    try {
      if (pub && "requestedDisabled" in pub)
        (pub as StoatWatchPublicationWrite).requestedDisabled = undefined;
    } catch {
      /* a publication that cannot be written to */
    }
  }

  function shareBySid(sid: string): StoatWatchShare | null {
    try {
      const room = globals().__stoatRtc?.room?.();
      if (!room || !sid) return null;
      for (const part of remoteParts(room))
        for (const pub of part.trackPublications.values())
          if (pub.source === SCREEN_SHARE_SOURCE && pub.trackSid === sid)
            return { part, pub };
    } catch {
      /* a room that cannot be read */
    }
    return null;
  }

  function watch(sid: string | null, ref: StoatWatchRef | null): void {
    if (!sid) return;
    // Watching is additive: several streams can be subscribed at once, and the
    // one you clicked also takes the layout focus (it stays visible in the grid
    // together with the others).
    view.pins.add(sid);
    try {
      const v = voice();
      if (v && ref && v.toggleFocus && !(v.isFocus && v.isFocus(ref)))
        v.toggleFocus(ref);
    } catch {
      /* a voice without a focus store */
    }
    view.tick();
  }

  function unwatch(sid: string | null | undefined): void {
    view.pins.delete(sid ?? "");
    try {
      const s = sid ? shareBySid(sid) : null;
      const v = voice();
      if (s && v && v.isFocus && v.isFocus(watchRef(s.part, s.pub)))
        v.toggleFocus?.(watchRef(s.part, s.pub));
    } catch {
      /* a share that cannot be unfocused */
    }
    view.tick();
  }

  function stopFor(userId: string): boolean {
    const s = shareOf(userId);
    if (!s) return false;
    view.unwatch(s.pub.trackSid);
    return true;
  }

  function closeMenu(): void {
    if (menu) {
      try {
        menu.remove();
      } catch {
        /* a menu already gone */
      }
      menu = null;
    }
    if (menuClose) {
      doc?.removeEventListener("pointerdown", menuClose, true);
      doc?.removeEventListener("keydown", menuClose, true);
      menuClose = null;
    }
  }

  function openMenu(ev: MouseEvent, tile: HTMLElement, sid: string): void {
    if (!doc) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation?.();
    view.closeMenu();
    const m = doc.createElement("div");
    m.className = "stoat-watch-menu";
    m.style.cssText = WATCH_MENU_CSS;
    const width = doc.defaultView?.innerWidth ?? 0;
    const height = doc.defaultView?.innerHeight ?? 0;
    m.style.left = `${Math.max(4, Math.min(ev.clientX, width - 200))}px`;
    m.style.top = `${Math.max(4, Math.min(ev.clientY, height - 80))}px`;
    m.addEventListener(
      "contextmenu",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        view.closeMenu();
      },
      true,
    );
    const item = (label: string, fn: () => void): void => {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = WATCH_MENU_ITEM_CSS;
      b.addEventListener("mouseenter", () => {
        b.style.background = "rgba(255,255,255,.08)";
      });
      b.addEventListener("mouseleave", () => {
        b.style.background = "transparent";
      });
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        view.closeMenu();
        fn();
      });
      m.append(b);
    };
    item("User menu…", () => {
      // Hand the event back to the app: our listener returns early when this
      // flag is set, so the app's own user menu opens as usual.
      tile.dataset.stoatPass = "1";
      try {
        tile.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: ev.clientX,
            clientY: ev.clientY,
          }),
        );
      } finally {
        arm(() => {
          delete tile.dataset.stoatPass;
        }, 0);
      }
    });
    if (view.pins.has(sid)) {
      item("Stop watching", () => {
        view.unwatch(sid);
      });
    } else {
      item("Watch this stream", () => {
        const live = view.liveSids;
        if (live && live.size && !live.has(sid)) return;
        const share = view.shareBySid(sid);
        view.watch(sid, share ? watchRef(share.part, share.pub) : null);
      });
    }
    doc.body.append(m);
    menu = m;
    const close: (e: Event) => void = (e) => {
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      if (e.target instanceof Node && m.contains(e.target)) return;
      view.closeMenu();
    };
    menuClose = close;
    arm(() => {
      doc.addEventListener("pointerdown", close, true);
      doc.addEventListener("keydown", close, true);
    }, 0);
  }

  // An unsubscribed share has no track object, so the attached-element walk in
  // decorate() finds no tile and no plate renders. Find the tile in the DOM
  // instead: the single .vc_tile carrying this participant's screen-share video,
  // matched on the participant's displayed name (the API knows the username; the
  // sidebar shows the display name). An ambiguous match resolves to nothing.
  function shareTile(
    part: StoatWatchParticipantView,
    sid: string,
  ): HTMLElement | null {
    const names: string[] = [];
    const push = (value: unknown): void => {
      if (typeof value === "string" && value.trim()) names.push(value.trim());
    };
    try {
      push(part?.name);
    } catch {
      /* a name that cannot be read */
    }
    try {
      const st = globals().__stoatState;
      const u = st?.users?.get?.(part?.identity) as
        | Record<string, unknown>
        | null
        | undefined;
      if (u) {
        push(u.displayName);
        push(u.display_name);
        push(u.username);
        push(u.name);
      }
    } catch {
      /* a state store that cannot be read */
    }
    if (!names.length) return null;
    let found: HTMLElement | null = null;
    let hits = 0;
    for (const tile of doc?.querySelectorAll<HTMLElement>(".vc_tile") ?? []) {
      if (!tile.querySelector('video[data-lk-source="screen_share"]')) continue;
      const text = tile.textContent || "";
      if (!names.some((n) => text.includes(n))) continue;
      const claimed = tile.dataset.stoatSid;
      if (claimed && claimed !== sid) continue;
      hits++;
      found = tile;
    }
    return hits === 1 ? found : null;
  }

  function decorate(
    pub: StoatWatchPublicationView,
    ref: StoatWatchRef,
    subscribed: boolean,
  ): void {
    if (!doc) return;
    const sid = watchSid(ref) || "";
    const tiles: HTMLElement[] = [];
    for (const el of pub.track?.attachedElements ?? []) {
      const tile = (el as Element | null | undefined)?.closest?.(".vc_tile") as
        | HTMLElement
        | null
        | undefined;
      if (tile) tiles.push(tile);
    }
    if (!tiles.length) {
      const tile = view.shareTile(ref.participant, sid);
      if (tile) tiles.push(tile);
    }
    for (const tile of tiles) {
      // The plate is absolutely positioned, so the tile must be a positioned
      // ancestor — without this it anchors to the call card and covers every
      // stream in the window.
      tile.style.position = "relative";
      if (subscribed) delete tile.dataset.stoatSid;
      else tile.dataset.stoatSid = sid;
      if (!tile.dataset.stoatCtx) {
        tile.dataset.stoatCtx = "1";
        tile.addEventListener(
          "contextmenu",
          (ev) => {
            if (tile.dataset.stoatPass === "1") return; // app menu pass-through
            const s = tile.dataset.stoatSid;
            if (!s) return;
            view.openMenu(ev as MouseEvent, tile, s);
          },
          true,
        );
      }
      if (subscribed) {
        tile.classList.remove("stoat-unwatched");
        const old = tile.querySelector(".stoat-watch-btn");
        if (old) old.remove();
        continue;
      }
      if (tile.querySelector(".stoat-watch-btn")) continue;
      tile.classList.add("stoat-unwatched");
      const plate = doc.createElement("button");
      plate.type = "button";
      plate.className = "stoat-watch-btn";
      plate.dataset.sid = sid;
      plate.style.cssText = WATCH_PLATE_CSS;
      plate.innerHTML =
        '<span class="material-symbols-outlined" style="font-size:22px;opacity:.85">visibility</span>' +
        "<span>Click to watch</span>";
      plate.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        // A re-shared publication gets a new sid; a click on the leftover plate
        // must not pin the dead one. The next tick re-creates the plate.
        const fresh = watchSid(ref);
        const live = view.liveSids ?? new Set<string>();
        if (fresh && live.size && !live.has(fresh)) return;
        view.watch(fresh, ref);
        arm(() => {
          view.tick();
        }, POST_WATCH_TICK_MS);
      });
      tile.append(plate);
    }
  }

  // The bundle auto-subscribes a publication whose tile is on screen
  // (manageSubscription), and for an unwatched share that fights this gate: the
  // effect sets subscribed=true, tick() sets it back, and the tile flickers while
  // media events and "cannot update track settings" warnings pile up. The guard is
  // installed once per publication and lets every call the gate makes through
  // untouched (a false stays a false); only a true is checked — the component's
  // automatic true is let through exactly when the gate wants the share watched,
  // and blocked when it does not.
  function guardPub(pub: StoatWatchPublicationView, ref: StoatWatchRef): void {
    if (pub.__stoatGuard) return;
    pub.__stoatGuard = true;
    const orig = pub.setSubscribed?.bind(pub);
    if (!orig) return;
    pub.setSubscribed = (subscribed: boolean): unknown => {
      try {
        if (subscribed === true) {
          if (view.enabled && !view.desired(voice(), ref)) return; // block the component's auto-subscribe
          if (pub.isSubscribed === true) return; // already subscribed: LiveKit re-sends UpdateSubscription
        } else if (pub.isSubscribed === false && pub.isDesired === false) {
          return; // already off
        }
      } catch {
        /* a publication whose state cannot be read */
      }
      return orig(subscribed);
    };
  }

  function sweep(liveSids: Set<string>): void {
    for (const plate of doc?.querySelectorAll<HTMLElement>(
      ".stoat-watch-btn",
    ) ?? []) {
      if (liveSids.has(plate.dataset.sid ?? "")) continue;
      const tile = plate.closest(".vc_tile") as HTMLElement | null;
      if (tile) tile.classList.remove("stoat-unwatched");
      plate.remove();
    }
  }

  function tick(): void {
    try {
      // An open menu must not outlive the call: room() goes null on leave and the
      // early return below would otherwise skip the cleanup.
      if (menu && !doc?.body.contains(menu)) view.closeMenu();
      const v = voice();
      const room = globals().__stoatRtc?.room?.();
      if (!v || !room) {
        view.closeMenu();
        return;
      }
      view.bind(room);

      // A focus id that no longer matches a live video track would otherwise make
      // every share "not focused" forever; clear it.
      let tracks: unknown[] = [];
      try {
        tracks = v.vidTracks ? v.vidTracks() : [];
      } catch {
        /* no tracks to count */
      }
      const focus = v.focusId ? v.focusId() : null;
      if (focus) {
        // Focus is a second way to watch (zooming a tile subscribes it), so a
        // dangling focus id is cleared; a live one simply keeps counting.
        let alive: unknown = null;
        for (const t of tracks) {
          try {
            if (v.trackId?.(t) === focus) {
              alive = t;
              break;
            }
          } catch {
            /* a track that cannot be named */
          }
        }
        if (!alive) {
          try {
            v.toggleFocus?.();
          } catch {
            /* a focus that cannot be cleared */
          }
        }
      }

      const liveSids = new Set<string>();
      const shares: { pub: StoatWatchPublicationView; ref: StoatWatchRef }[] =
        [];
      for (const part of remoteParts(room)) {
        for (const pub of part.trackPublications.values()) {
          if (pub.source !== SCREEN_SHARE_SOURCE) continue;
          const sid = pub.trackSid;
          if (sid) liveSids.add(sid);
          shares.push({ pub, ref: watchRef(part, pub) });
        }
      }
      view.liveSids = liveSids;
      for (const sid of [...view.pins])
        if (!liveSids.has(sid)) view.pins.delete(sid);

      for (const { pub, ref } of shares) {
        view.guardPub(pub, ref);
        // NB: an unsubscribed publication has no track object, so it must not be
        // skipped here — otherwise subscribing again could never happen.
        const want = view.enabled ? view.desired(v, ref) : true;
        if (pub.isSubscribed !== want) {
          try {
            pub.setSubscribed?.(want);
          } catch {
            /* a publication that cannot be subscribed */
          }
        }
        view.decorate(pub, ref, want);
      }
      // The sound goes with the video. The stock sink subscribes every audio track
      // of a participant, so an unwatched share used to keep playing (and pulling
      // its audio) with no tile left to control it. The sink's muted getter covers
      // focus-driven changes; this covers the rest (a pin added or dropped while
      // another share holds the focus).
      for (const part of remoteParts(room)) {
        let apub: StoatWatchPublicationView | null = null;
        let vpub: StoatWatchPublicationView | null = null;
        for (const pub of part.trackPublications.values()) {
          if (pub.source === SCREEN_SHARE_AUDIO_SOURCE) {
            if (pub.trackName === SOUNDBOARD_TRACK_NAME) continue;
            apub = pub;
          } else if (pub.source === SCREEN_SHARE_SOURCE) vpub = pub;
        }
        if (!apub || !vpub) continue;
        const want = view.enabled
          ? view.desired(v, watchRef(part, vpub))
          : true;
        if (apub.isSubscribed !== want) {
          if (!want) view.forgetDisabled(apub);
          try {
            apub.setSubscribed?.(want);
          } catch {
            /* a publication that cannot be subscribed */
          }
        }
      }
      view.sweep(liveSids);
      if (menu && !doc?.body.contains(menu)) view.closeMenu();
    } catch {
      /* a tick that threw */
    }
  }

  const view: StoatWatchView = {
    enabled: readEnabled(),
    pins: new Set<string>(),
    _room: null,
    ok,
    setEnabled,
    info,
    desired,
    bind,
    shareOf,
    watchingUser,
    audioWanted,
    forgetDisabled,
    shareBySid,
    watch,
    unwatch,
    stopFor,
    closeMenu,
    openMenu,
    shareTile,
    decorate,
    guardPub,
    sweep,
    tick,
  };

  sweepTimer = timers.interval(() => {
    try {
      view.tick();
    } catch {
      /* a tick that threw */
    }
  }, SWEEP_MS);

  function dispose(): void {
    for (const handle of pending) timers.clearTimeout(handle);
    pending.clear();
    if (sweepTimer) timers.clearInterval(sweepTimer);
    sweepTimer = null;
    view.closeMenu();
    view._room = null;
  }

  return { view, dispose };
}
