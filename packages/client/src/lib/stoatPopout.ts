/**
 * Detachable screen shares: pull watched shares out of the app into their own
 * always-on-top windows, reusing the *same* MediaStreamTrack so nothing is
 * unsubscribed or renegotiated. Two transports, one code path per window:
 *
 *   - native window (the desktop app): the preload exposes
 *     `window.native.pip.supported`, and the shell honours a renderer request
 *     for `window.open("about:blank", "stoat-popout-<sid>", "popup=yes,...")`
 *     with a frameless always-on-top child in the same process. The child
 *     starts blank and shares the opener's renderer, so this module writes the
 *     MediaStreamTrack straight into `child.document`. One window per share:
 *     each open stream gets its own `stoat-popout-<sid>` window.
 *   - Document PiP (browser fallback): `documentPictureInPicture.requestWindow`
 *     gives one window the whole document. Only one stream can live there at a
 *     time, so opening a second share closes the previous Document PiP pop-out
 *     first. The native transport wins whenever both are available.
 *
 * Behaviour:
 *   - A small "Pop out" button appears on every share tile — live track, or the
 *     watch plate of an unwatched share (docked/compact cards) — and clicking it
 *     opens that share's window (watching it first when needed).
 *   - The window shows the share full-window with a "Return to app" control;
 *     native windows are frameless, so they also carry a drag strip across the
 *     top. Audio stays with the app's room mixer either way.
 *   - Closing a window (the button, the OS close button, the share ending, or
 *     the tab going away) hands that publication's quality back to the app and
 *     removes that entry. "Return to app" keeps the subscription alive: the pin
 *     stays until the share really ends.
 *   - Size and position persist in localStorage["stoat-pip-geo"] (the Document
 *     PiP API only takes width/height on the request; native windows take the
 *     full geometry in the features string). New windows without a remembered
 *     position cascade from `screen.availLeft/Top` so several do not stack.
 *   - While popped out, the share is added to the watch set so the app cannot
 *     drop its subscription underneath the window.
 *
 * Feature check: the desktop shell sets `window.native.pip`; browsers expose
 * `documentPictureInPicture` (Chromium 116+). When neither is there the button
 * is not rendered and the client behaves exactly as before.
 */

/** Which transport opened a pop-out window */
export type PopoutTransport = "window" | "document";

/** A remembered window geometry: size, and (native windows only) position */
export type PopoutGeo = {
  width: number;
  height: number;
  x?: number;
  y?: number;
};

/**
 * The localStorage record under "stoat-pip-geo": a top-level fallback geometry
 * plus per-stream records keyed by track sid.
 */
export type PopoutGeoRecord = {
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  streams?: Record<string, PopoutGeo>;
};

/**
 * The publication's video track as the pop-out needs it: the MediaStreamTrack
 * to re-attach, plus the track-object event hooks that signal the stream end.
 */
export type PopoutVideoTrack = {
  mediaStreamTrack?: MediaStreamTrack;
  on?(event: string, cb: () => void): void;
  off?(event: string, cb: () => void): void;
};

/** One track publication as the pop-out reads it */
export type PopoutPublication = {
  trackSid: string;
  source: string;
  track?: { attachedElements?: (Element | null | undefined)[] } | null;
  videoTrack?: PopoutVideoTrack;
  isSubscribed?: boolean;
  requestedMaxQuality?: number;
  setVideoQuality?(quality?: number): void;
};

/** A remote participant as the pop-out reads it */
export type PopoutParticipant = {
  trackPublications: Map<string, PopoutPublication>;
};

/** The room as the pop-out reads it */
export type PopoutRoom = {
  remoteParticipants: Map<string, PopoutParticipant>;
};

/** The `window.__stoatRtc` handle the pop-out reads rooms through */
export type StoatRtcApi = {
  room(): PopoutRoom | null;
};

/** The `window.__stoatWatch` handle the pop-out pins shares through */
export type StoatWatchApi = {
  pins: Set<string>;
  tick(): void;
  shareTile?(part: PopoutParticipant, sid: string): HTMLElement | null;
};

/** The `window.__voiceAdminUI` handle the pop-out reports through */
export type VoiceAdminUiApi = {
  notice?(title: string, text: string): void;
};

/** One open pop-out window and everything needed to close it again */
export type PopoutEntry = {
  sid: string;
  pub: PopoutPublication;
  win: Window;
  video: HTMLVideoElement | null;
  transport: PopoutTransport;
  /** the quality the app had chosen, handed back when the window closes */
  prevQuality: number | undefined;
  qualitySet: boolean;
  track?: MediaStreamTrack;
  onTrackEnded?: () => void;
  trackObj?: PopoutVideoTrack | null;
  onTrackObjectEnded?: (() => void) | null;
};

/** The handle published as `window.__stoatPopout` */
export type StoatPopoutApi = {
  open(sid: string): Promise<boolean>;
  close(sid?: string | null): void;
  closeAll(): void;
  isOpen(sid?: string | null): boolean;
  sid(): string | null;
  sids(): string[];
  video(sid?: string | null): HTMLVideoElement | null;
  geo(sid?: string): PopoutGeo;
  transport(): PopoutTransport | null;
  lastError(): string | null;
  entries: Map<string, PopoutEntry>;
};

declare global {
  interface Window {
    /** Debug handle for the pop-out windows */
    __stoatPopout?: StoatPopoutApi;
    /** Document PiP (Chromium 116+) */
    documentPictureInPicture?: {
      requestWindow(options?: {
        width?: number;
        height?: number;
      }): Promise<Window>;
    };
    __stoatRtc?: StoatRtcApi;
    __stoatWatch?: StoatWatchApi;
    __voiceAdminUI?: VoiceAdminUiApi;
  }
}

/** localStorage key holding remembered pop-out geometries */
const GEO_KEY = "stoat-pip-geo";
/** track sids the pop-out accepts */
const SID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_GEO: PopoutGeo = { width: 960, height: 540 };

/** Sleep `ms` — every wait loop below is bounded by it */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** `err` rendered as text, the way the patch did */
const errText = (err: unknown): string => {
  const e = err as { message?: unknown } | null;
  return String(e && e.message ? e.message : e);
};

/** The desktop shell's preload `pip` surface */
type NativePipApi = {
  supported?: boolean;
  focusMain?(): Promise<void> | void;
};

/** Read the preload's pip surface through a local view so the app's `native`
 *  Window declaration (components/app/interface/settings/user/Native.tsx)
 *  stays untouched */
const nativePip = (): NativePipApi | undefined => {
  try {
    const n = window as unknown as { native?: { pip?: NativePipApi } };
    return n.native ? n.native.pip : undefined;
  } catch {
    return undefined;
  }
};

/** The desktop shell exposes a frameless always-on-top window transport */
const nativePipSupported = (): boolean => {
  const pip = nativePip();
  return !!(pip && pip.supported === true);
};

/** Browsers expose Document PiP (Chromium 116+) */
const documentPipSupported = (): boolean => {
  try {
    return !!(
      window.documentPictureInPicture &&
      typeof window.documentPictureInPicture.requestWindow === "function"
    );
  } catch {
    return false;
  }
};

/** A geometry record that could size a window (320×180 minimum) */
const validGeo = (
  g: PopoutGeo | PopoutGeoRecord | null | undefined,
): g is PopoutGeo => {
  const o = g as PopoutGeo | undefined;
  return (
    !!o &&
    typeof o.width === "number" &&
    o.width >= 320 &&
    typeof o.height === "number" &&
    o.height >= 180
  );
};

/**
 * Install `window.__stoatPopout` (fresh state per install). No-ops when a
 * handle is already published, or when neither transport is available.
 */
export function installStoatPopout(): void {
  if (window.__stoatPopout) return;
  if (!nativePipSupported() && !documentPipSupported()) return;

  const entries = new Map<string, PopoutEntry>();
  let lastError: string | null = null;

  const transportOf = (): PopoutTransport =>
    nativePipSupported() ? "window" : "document";
  const sids = (): string[] =>
    [...entries.keys()].filter((k) => {
      const e = entries.get(k);
      return e && e.win && !e.win.closed;
    });

  function notify(text: string): void {
    try {
      if (window.__voiceAdminUI && window.__voiceAdminUI.notice) {
        window.__voiceAdminUI.notice("Detached window unavailable", text);
        return;
      }
    } catch {
      // a throwing notice handle must not stop the toast below
    }
    try {
      const el = document.createElement("div");
      // the fallback toast must carry the notice's heading, or a user (or test)
      // that only sees the toast never learns what went wrong
      el.textContent = "Detached window unavailable — " + text;
      el.style.cssText =
        "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483000;" +
        "padding:9px 13px;border-radius:9px;background:#1d1d24;color:#e6e6ea;border:1px solid rgba(255,255,255,.16);" +
        "font:12px/1.4 system-ui,sans-serif;box-shadow:0 10px 28px rgba(0,0,0,.5)";
      document.body.append(el);
      setTimeout(() => el.remove(), 9000);
    } catch {
      // no body to append to: the notice stays best-effort
    }
  }

  const room = (): PopoutRoom | null | undefined => {
    try {
      return (
        window.__stoatRtc && window.__stoatRtc.room && window.__stoatRtc.room()
      );
    } catch {
      return null;
    }
  };
  const shares = (): {
    part: PopoutParticipant;
    pub: PopoutPublication;
  }[] => {
    const out: { part: PopoutParticipant; pub: PopoutPublication }[] = [];
    const r = room();
    if (!r) return out;
    for (const part of r.remoteParticipants.values())
      for (const pub of part.trackPublications.values())
        if (pub.source === "screen_share") out.push({ part, pub });
    return out;
  };
  const tileOf = (pub: PopoutPublication): HTMLElement | null => {
    const el = ((pub.track && pub.track.attachedElements) || [])[0];
    return el && el.closest ? el.closest<HTMLElement>(".vc_tile") : null;
  };
  // A publication left behind after its participant leaves keeps a track
  // object whose MediaStreamTrack has ended; existence alone is not liveness.
  const trackAlive = (pub: PopoutPublication | null | undefined): boolean => {
    try {
      const track = pub && pub.videoTrack;
      const mt = track && track.mediaStreamTrack;
      if (!mt || mt.readyState === "ended") return false;
      const isSub = pub ? pub.isSubscribed : undefined;
      if (typeof isSub === "boolean" && !isSub) return false;
      return true;
    } catch {
      return false;
    }
  };

  // --- geometry ---------------------------------------------------------------
  const readGeo = (): PopoutGeoRecord | null => {
    try {
      return JSON.parse(
        localStorage.getItem(GEO_KEY) || "null",
      ) as PopoutGeoRecord | null;
    } catch {
      return null;
    }
  };
  const saveGeo = (g: PopoutGeoRecord): void => {
    try {
      localStorage.setItem(GEO_KEY, JSON.stringify(g));
    } catch {
      // a denied origin or a full quota: the geometry still applies this session
    }
  };
  const geo = (sid?: string): PopoutGeo => {
    const g = readGeo();
    const stream = sid ? g?.streams?.[sid] : undefined;
    if (validGeo(stream)) return stream;
    if (validGeo(g)) return g;
    return DEFAULT_GEO;
  };
  // Remember this window's size (and, for native windows, its position) into
  // both the per-stream record and the top-level fallback.
  function rememberGeo(sid: string): void {
    const e = entries.get(sid);
    const win = e && e.win;
    if (!win) return;
    let w = 0;
    let h = 0;
    try {
      w = Math.round(win.innerWidth);
      h = Math.round(win.innerHeight);
    } catch {
      // a refused geometry read leaves w/h at 0, which skips the record
    }
    if (w < 320 || h < 180) return;
    let x: number = Number.NaN;
    let y: number = Number.NaN;
    // Document PiP has no meaningful screen coordinates (and the API cannot
    // consume them); only a native window's position is worth remembering.
    if (e.transport === "window") {
      try {
        x = win.screenX;
        y = win.screenY;
      } catch {
        // a refused position read stays absent from the record
      }
    }
    // a window position we could not read must not churn localStorage: compare
    // normalized shapes (x/y absent when non-finite) on both sides
    const nx = Number.isFinite(x) ? x : undefined;
    const ny = Number.isFinite(y) ? y : undefined;
    const norm = (r: PopoutGeo | PopoutGeoRecord | undefined): string => {
      const o: {
        width?: number;
        height?: number;
        x?: number;
        y?: number;
      } = { width: r?.width, height: r?.height };
      if (r?.x !== undefined && Number.isFinite(r.x)) o.x = r.x;
      if (r?.y !== undefined && Number.isFinite(r.y)) o.y = r.y;
      return JSON.stringify(o);
    };
    const g = readGeo() || {};
    const streams: Record<string, PopoutGeo> =
      g.streams && typeof g.streams === "object" ? g.streams : {};
    const mine: PopoutGeo = { width: w, height: h };
    if (nx !== undefined) mine.x = nx;
    if (ny !== undefined) mine.y = ny;
    if (norm(streams[sid] || {}) === norm(mine) && norm(g) === norm(mine))
      return;
    streams[sid] = mine;
    const top: PopoutGeoRecord = { width: w, height: h, streams };
    if (nx !== undefined) top.x = nx;
    if (ny !== undefined) top.y = ny;
    saveGeo(top);
  }

  // --- child window ----------------------------------------------------------
  async function waitForBody(win: Window): Promise<Document | null> {
    for (let i = 0; i < 40; i += 1) {
      if (win.closed) return null;
      let d: Document | null = null;
      try {
        d = win.document;
      } catch {
        // a document that is not readable yet just keeps the poll going
      }
      if (d && d.body) return d;
      await sleep(120);
    }
    return null;
  }

  // When the tracked track ends the streamer left/stopped — unless the
  // publication already carries a different live track, i.e. a re-subscribe
  // superseded the one this window was built on: rebind the popup to the
  // current track instead of closing on the stale one's ended event.
  function watchTrackEnded(e: PopoutEntry): void {
    const onEnded = () => {
      // a listener left behind by a superseded entry (rebind or reopen) must
      // not act on a newer entry for the same sid
      if (entries.get(e.sid) !== e) return;
      try {
        let cur: PopoutPublication | null = null;
        try {
          const r =
            window.__stoatRtc &&
            window.__stoatRtc.room &&
            window.__stoatRtc.room();
          if (r)
            for (const part of r.remoteParticipants.values())
              for (const pp of part.trackPublications.values())
                if (pp.source === "screen_share" && pp.trackSid === e.sid)
                  cur = pp;
        } catch {
          // a refused lookup leaves cur null, which closes on the ended track
        }
        const nt = cur && cur.videoTrack;
        const nmt = nt && nt.mediaStreamTrack;
        const live = !!(
          nmt &&
          nmt.readyState !== "ended" &&
          (!cur || typeof cur.isSubscribed !== "boolean" || cur.isSubscribed)
        );
        if (live && cur && nmt && nmt !== e.track) {
          // superseded track: rebind the popup to the publication's current track
          try {
            if (e.track && e.onTrackEnded)
              e.track.removeEventListener("ended", e.onTrackEnded);
          } catch {
            // a listener that refuses removal is superseded anyway
          }
          // the track-object listener may sit on the OLD track object after a
          // swap: off the saved object, not pub.videoTrack (already the new one)
          try {
            if (
              e.trackObj &&
              e.onTrackObjectEnded &&
              typeof e.trackObj.off === "function"
            )
              e.trackObj.off("ended", e.onTrackObjectEnded);
          } catch {
            // off() threw: the old track object is stale regardless
          }
          e.trackObj = null;
          e.onTrackObjectEnded = null;
          if (e.video) e.video.srcObject = new MediaStream([nmt]);
          e.pub = cur;
          watchTrackEnded(e); // re-attach with the new track object
          return;
        }
        close(e.sid);
      } catch {
        try {
          close(e.sid);
        } catch {
          // the fallback close threw too: the window is gone anyway
        }
      }
    };
    try {
      const mt = e.pub && e.pub.videoTrack && e.pub.videoTrack.mediaStreamTrack;
      if (mt && typeof mt.addEventListener === "function") {
        mt.addEventListener("ended", onEnded);
        e.onTrackEnded = onEnded;
        e.track = mt;
      }
      const tv = e.pub && e.pub.videoTrack;
      if (tv && typeof tv.on === "function") {
        tv.on("ended", onEnded);
        e.trackObj = tv;
        e.onTrackObjectEnded = onEnded;
      }
    } catch {
      // a track that refuses listeners: tick() reaps the window instead
    }
  }

  function buildChild(e: PopoutEntry): void {
    const win = e.win;
    const doc = win.document;
    const pub = e.pub;
    doc.title = "Stoat stream";
    doc.body.replaceChildren(); // a reused window must not stack a second video on the first
    doc.body.style.cssText = "margin:0;background:#000;overflow:hidden";
    const video = doc.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true; // audio stays with the app's room mixer
    const mt = pub.videoTrack && pub.videoTrack.mediaStreamTrack;
    if (!mt) throw new Error("the publication has no track");
    video.srcObject = new MediaStream([mt]);
    // close when the remote track ends (streamer leaves/stops), or rebind to
    // the publication's current track when a re-subscribe superseded this one
    watchTrackEnded(e);
    video.style.cssText =
      "width:100vw;height:100vh;object-fit:contain;background:#000;display:block";
    if (e.transport === "window") {
      // the whole native window is draggable, not only the top strip
      doc.body.style.setProperty("-webkit-app-region", "drag");
      video.style.setProperty("-webkit-app-region", "drag");
      video.dataset.stoatDrag = "drag";
    }
    doc.body.append(video);
    e.video = video;

    if (e.transport === "window") {
      // frameless native window: a drag strip across the top
      const strip = doc.createElement("div");
      strip.className = "stoat-popout-strip";
      strip.style.cssText =
        "position:fixed;left:0;top:0;right:0;height:26px;z-index:10";
      strip.style.setProperty("-webkit-app-region", "drag");
      strip.dataset.stoatDrag = "drag";
      doc.body.append(strip);
    }

    const back = doc.createElement("button");
    back.textContent = "Return to app";
    back.style.cssText =
      "position:fixed;right:10px;top:10px;padding:6px 10px;border-radius:8px;" +
      "border:1px solid rgba(255,255,255,.25);background:rgba(0,0,0,.55);color:#fff;" +
      "font:12px/1.3 system-ui,sans-serif;cursor:pointer;opacity:.75";
    if (e.transport === "window") {
      back.style.zIndex = "20";
      back.style.setProperty("-webkit-app-region", "no-drag");
      back.dataset.stoatDrag = "no-drag";
    }
    back.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      close(e.sid);
      try {
        const pip = nativePip();
        if (pip && typeof pip.focusMain === "function")
          Promise.resolve(pip.focusMain()).catch(() => {});
      } catch {
        // focusMain threw: the app keeps whatever focus it had
      }
    });
    doc.body.append(back);

    win.addEventListener("resize", () => rememberGeo(e.sid));
    win.addEventListener("pagehide", () => {
      rememberGeo(e.sid);
      cleanup(e.sid);
    });
  }

  // --- open --------------------------------------------------------------------
  /** Pin the share in the watch controller, so its guard keeps the share
   * subscribed for as long as this pop-out is open */
  function pinShare(sid: string): void {
    try {
      const w = window.__stoatWatch;
      if (w && w.pins) w.pins.add(sid);
    } catch {
      // a throwing watch handle: the share is popped out regardless
    }
  }

  /** Drop the pin this pop-out put, when its window never came up */
  function unpinShare(sid: string): void {
    try {
      const w = window.__stoatWatch;
      if (w && w.pins) w.pins.delete(sid);
    } catch {
      // a throwing watch handle: the guard prunes it when the share leaves
    }
  }

  function featuresFor(sid: string): string {
    const g = geo(sid);
    let f = "popup=yes,width=" + g.width + ",height=" + g.height;
    let x: number | null =
      g.x !== undefined && Number.isFinite(g.x) ? g.x : null;
    let y: number | null =
      g.y !== undefined && Number.isFinite(g.y) ? g.y : null;
    if (x === null || y === null) {
      // no remembered position: cascade from the work area so several windows
      // do not stack on top of each other
      let left = 0;
      let top = 0;
      try {
        const sc = screen as unknown as {
          availLeft?: number;
          availTop?: number;
        };
        if (Number.isFinite(sc.availLeft as number))
          left = sc.availLeft as number;
        if (Number.isFinite(sc.availTop as number)) top = sc.availTop as number;
      } catch {
        // a refused work-area read cascades from the origin
      }
      const n = sids().length;
      x = left + 48 + n * 28;
      y = top + 48 + n * 28;
    }
    if (x !== null && Number.isFinite(x)) f += ",left=" + Math.round(x);
    if (y !== null && Number.isFinite(y)) f += ",top=" + Math.round(y);
    return f;
  }

  // Two rapid clicks must not run the watch-and-open dance twice: the second
  // would re-look-up while the first waits for the subscription, and both would
  // record the same entry's quality hand-back from different moments. The
  // in-flight promise is shared per sid.
  const pending = new Map<string, Promise<boolean>>();
  function open(sid: string): Promise<boolean> {
    const key = String(sid);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const started = openStream(sid);
    // store and return the very same promise: an async wrapper would hand every
    // caller a fresh promise and defeat the shared-in-flight contract
    const tracked = started.finally(() => pending.delete(key));
    pending.set(key, tracked);
    return tracked;
  }

  async function openStream(sid: string): Promise<boolean> {
    lastError = null;
    const good = typeof sid === "string" && SID_RE.test(sid);
    if (good) {
      // drop a stale entry (its window died without a cleanup running) so the
      // quality hand-back happens before the new window is opened
      const old = entries.get(sid);
      if (old && old.win && old.win.closed) cleanup(sid);
    }
    let found = good ? shares().find((s) => s.pub.trackSid === sid) : null;
    if (found && !trackAlive(found.pub)) {
      // watch-on-demand leaves an unwatched share unsubscribed; clicking pop-out
      // on its tile (e.g. in the docked/compact call card) should subscribe it
      // and pop it out instead of refusing with "click it to watch first".
      const staleTrack = found.pub.videoTrack || null;
      try {
        const w = window.__stoatWatch;
        if (w && w.pins && w.tick) {
          w.pins.add(sid);
          w.tick();
        }
      } catch {
        // a throwing watch handle: the wait below still bounds the round-trip
      }
      // the wait covers the subscribe round-trip. The pin stays even when the
      // wait times out: popping out implies the intent to watch, the watch guard
      // prunes the pin when the share unpublishes, and the next click re-checks
      // liveness. The grace is bounded: a swap that has not arrived within 2 s
      // will not arrive before the track ends.
      for (let i = 0; i < 60 && !trackAlive(found.pub); i += 1)
        await sleep(100);
      if (
        trackAlive(found.pub) &&
        staleTrack &&
        found.pub.videoTrack === staleTrack
      ) {
        // the subscribe round-trip can flip isSubscribed before LiveKit swaps
        // the track object; prefer the swapped-in track. A re-subscribe that
        // keeps the same track object is the current one — accept it after a grace.
        const pub0 = found.pub;
        const freshTrack = () => {
          const cur = pub0.videoTrack;
          const mt = cur && cur.mediaStreamTrack;
          return (
            trackAlive(pub0) &&
            !!mt &&
            mt.readyState !== "ended" &&
            (!staleTrack || cur !== staleTrack)
          );
        };
        // videoTrack can be briefly null/undefined mid-swap: ride out the gap
        // instead of exiting the wait on it and refusing with "not playing yet"
        for (let i = 0; i < 20 && !freshTrack(); i += 1) await sleep(100);
      }
      if (trackAlive(found.pub))
        found =
          shares().find((s) => s.pub.trackSid === sid && trackAlive(s.pub)) ||
          found;
    }
    if (!found || !trackAlive(found.pub)) {
      if (!good) {
        lastError = "invalid stream id: " + String(sid).slice(0, 64);
        console.warn("stoat-popout: open rejected sid —", lastError);
      }
      notify(
        good
          ? "That share is not playing yet — click it to watch, then pop it out."
          : "Pop-out was asked for a stream id the client does not recognise.",
      );
      return false;
    }
    const pub = found.pub;
    const e = entries.get(sid);
    if (e && e.win && !e.win.closed) {
      e.win.focus();
      return true;
    }
    const transport = transportOf();
    if (transport === "document") {
      // one Document PiP window serves the whole document: close any pop-out
      for (const k of sids()) if (k !== sid) close(k);
    }
    let win: Window | null = null;
    if (transport === "window") {
      try {
        win = window.open(
          "about:blank",
          "stoat-popout-" + sid,
          featuresFor(sid),
        );
      } catch (err) {
        lastError = errText(err).slice(0, 200);
      }
      if (!win) {
        if (!lastError)
          lastError =
            "window.open returned null (the window is blocked or was refused)";
        console.warn(
          "stoat-popout: window.open failed for",
          sid,
          "—",
          lastError,
        );
        notify(
          "This client could not open a floating stream window. Open Stoat in a browser to detach streams.",
        );
        return false;
      }
    } else {
      const g = geo(sid);
      let pipWin: Window;
      try {
        pipWin = await window.documentPictureInPicture!.requestWindow({
          width: g.width,
          height: g.height,
        });
      } catch (err) {
        lastError = errText(err).slice(0, 200);
        console.warn("stoat-popout: requestWindow failed —", lastError);
        notify(
          "This client could not open a floating stream window. Open Stoat in a browser to detach streams.",
        );
        return false;
      }
      win = pipWin;
    }
    const entry: PopoutEntry = {
      sid,
      pub,
      win,
      video: null,
      transport,
      prevQuality: pub.requestedMaxQuality,
      qualitySet: false,
    };
    // Pin before the entry exists: the wait below can run for seconds, and the
    // watch guard's sweep would otherwise unsubscribe an unpinned share — which
    // makes `trackAlive` false, and the pop-out's own tick then closes the window
    // this very call just opened.
    pinShare(sid);
    entries.set(sid, entry);
    const doc = await waitForBody(win);
    if (!doc) {
      lastError = "the stream window's document never became ready";
      console.warn("stoat-popout: window document never became ready for", sid);
      notify("The stream window opened but its document never became ready.");
      unpinShare(sid);
      cleanup(sid);
      return false;
    }
    try {
      buildChild(entry);
      try {
        if (pub.setVideoQuality) {
          entry.qualitySet = true;
          pub.setVideoQuality(2);
        }
      } catch {
        // a refused quality request: qualitySet stays false, so nothing is
        // handed back
      }
      try {
        const w = window.__stoatWatch;
        if (w && w.tick) w.tick();
      } catch {
        // same for the tick: the pin above is what matters
      }
      rememberGeo(sid);
      return true;
    } catch (err) {
      lastError = errText(err).slice(0, 200);
      console.warn("stoat-popout: open failed for", sid, "—", lastError);
      notify("The stream window opened but its document never became ready.");
      unpinShare(sid);
      cleanup(sid);
      return false;
    }
  }

  // --- close -------------------------------------------------------------------
  function cleanup(sid: string): void {
    const e = entries.get(sid);
    if (!e) return;
    entries.delete(sid);
    try {
      if (e.track && e.onTrackEnded)
        e.track.removeEventListener("ended", e.onTrackEnded);
      if (
        e.trackObj &&
        e.onTrackObjectEnded &&
        typeof e.trackObj.off === "function"
      )
        e.trackObj.off("ended", e.onTrackObjectEnded);
    } catch {
      // listeners that refuse removal: the entry is already deleted
    }
    try {
      if (e.win && !e.win.closed) e.win.close();
    } catch {
      // a refused close leaves an orphan window; the entry is already gone
    }
    // hand layer selection back to the app (undefined = let adaptiveStream decide)
    try {
      if (e.qualitySet && e.pub && e.pub.setVideoQuality)
        e.pub.setVideoQuality(e.prevQuality);
    } catch {
      // a refused hand-back: the app keeps the popped-out selection
    }
  }
  function close(sid?: string | null): void {
    if (sid != null) return cleanup(sid);
    for (const k of [...entries.keys()]) cleanup(k);
  }
  const closeAll = (): void => close();

  const isOpen = (sid?: string | null): boolean => {
    if (sid != null) {
      const e = entries.get(sid);
      return !!(e && e.win && !e.win.closed);
    }
    return entries.size > 0;
  };
  const sid = (): string | null => {
    const l = sids();
    return l.length ? l[l.length - 1] : null;
  };
  const video = (sid?: string | null): HTMLVideoElement | null => {
    if (sid != null) {
      const e = entries.get(sid);
      return (e && e.video) || null;
    }
    const l = sids();
    const e = l.length ? entries.get(l[l.length - 1]) : null;
    return (e && e.video) || null;
  };
  const transport = (): PopoutTransport | null => {
    const l = sids();
    const e = l.length ? entries.get(l[l.length - 1]) : null;
    return e ? e.transport : null;
  };

  function plateTiles(sid: string): HTMLElement[] {
    // the watch plate carries the sid in its dataset in every layout (docked,
    // compact, grid), so this lookup works where the name-matching shareTile
    // would break on renamed or duplicated participant names
    const out: HTMLElement[] = [];
    try {
      for (const plate of document.querySelectorAll(".stoat-watch-btn")) {
        if ((plate as HTMLElement).dataset.sid !== sid) continue;
        const tile = plate.closest<HTMLElement>(".vc_tile");
        if (tile && !out.includes(tile)) out.push(tile);
      }
    } catch {
      // a throwing query finds no tiles this pass
    }
    return out;
  }

  function decorate(part: PopoutParticipant, pub: PopoutPublication): void {
    const sid = pub.trackSid || "";
    const own = tileOf(pub);
    let tiles = own ? [own] : plateTiles(sid);
    if (
      !tiles.length &&
      window.__stoatWatch &&
      typeof window.__stoatWatch.shareTile === "function" &&
      part
    ) {
      // last resort for layouts whose plate is not yet in the DOM: the watch
      // guard's name-matching tile lookup
      try {
        const watch = window.__stoatWatch;
        const fallback =
          watch && watch.shareTile ? watch.shareTile(part, pub.trackSid) : null;
        if (fallback) tiles = [fallback];
      } catch {
        // a throwing lookup leaves the tile list as-is
      }
    }
    for (const tile of tiles) decorateTile(tile, sid, pub);
  }

  function decorateTile(
    tile: HTMLElement,
    sid: string,
    pub: PopoutPublication,
  ): void {
    if (tile.dataset.stoatPopSid && tile.dataset.stoatPopSid !== sid) {
      // the tile was reused for a new publication: drop the old stream's button
      const old = tile.querySelector<HTMLElement>(".stoat-popout-btn");
      if (old) old.remove();
    }
    if (tile.dataset.stoatPopSid !== sid) tile.dataset.stoatPopSid = sid;
    const live = !!pub.videoTrack;
    let btn = tile.querySelector<HTMLElement>(".stoat-popout-btn");
    if (btn) {
      // A transient track loss (layer switch, re-render) must not eat the button;
      // just show that it is not usable right now.
      btn.style.opacity = live ? ".6" : ".35";
      btn.style.cursor = "pointer";
      return;
    }
    try {
      if (getComputedStyle(tile).position === "static")
        tile.style.position = "relative";
    } catch {
      // a tile whose style throws is already positioned
    }
    btn = document.createElement("button");
    (btn as HTMLButtonElement).type = "button";
    btn.className = "stoat-popout-btn";
    btn.title = "Pop out this stream";
    btn.textContent = "open_in_new";
    btn.style.cssText =
      "position:absolute;right:6px;top:6px;z-index:6;padding:2px;border:0;border-radius:6px;" +
      "background:rgba(0,0,0,.55);color:#fff;cursor:pointer;line-height:1;opacity:.6";
    btn.style.fontFamily = "Material Symbols Outlined";
    btn.style.fontSize = "18px";
    btn.addEventListener("mouseenter", () => {
      btn.style.opacity = "1";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.opacity = ".6";
    });
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      open(pub.trackSid).catch(() => false);
    });
    tile.append(btn);
  }

  function tick(): void {
    try {
      const list = shares();
      for (const s of list) decorate(s.part, s.pub);
      // drop buttons whose publication is gone (tiles can be re-used)
      for (const btn of document.querySelectorAll(".stoat-popout-btn")) {
        const tile = btn.closest<HTMLElement>(".vc_tile");
        const sid = tile && tile.dataset.stoatPopSid;
        const alive = !!sid && list.some((s) => s.pub.trackSid === sid);
        if (!alive) btn.remove();
      }
      for (const sid of [...entries.keys()]) {
        const e = entries.get(sid);
        if (!e) continue;
        if (!list.some((s) => s.pub.trackSid === sid && trackAlive(s.pub))) {
          cleanup(sid);
          continue;
        }
        if (!e.win || e.win.closed) {
          cleanup(sid);
          continue;
        }
        rememberGeo(sid);
      }
    } catch {
      // a throwing pass is retried by the next interval
    }
  }

  window.__stoatPopout = {
    open,
    close,
    closeAll,
    isOpen,
    sid,
    sids,
    video,
    geo,
    transport,
    lastError: () => lastError,
    entries,
  };
  window.addEventListener("pagehide", () => {
    for (const s of sids()) rememberGeo(s);
    closeAll();
  });
  setInterval(tick, 1000);
  tick();
}

if (typeof window !== "undefined") installStoatPopout();
