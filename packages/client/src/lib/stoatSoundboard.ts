/* eslint-disable no-var, @typescript-eslint/no-explicit-any */
/**
 * Server-level soundboard, ported from patch-web/patch-soundboard.js into the
 * client source. A clip plays through Web Audio into a LiveKit track published as
 * `screen_share_audio` named `stoat-soundboard`; the registry lives in voice-admin
 * (`stoat:soundboard:<serverId>`), and every DOM id / class / data attribute /
 * window API / localStorage key is kept identical to the patch so the existing
 * runtime suite (`patch-web/soundboard-test.js`) and `ui-regression-test.js` are
 * the acceptance tests.
 *
 * The patch still ships the same code for stock/rollback images and stands aside
 * when this source-built module is present (see `patch-soundboard.js`).
 */
export function installStoatSoundboard(): void {
  const win = window as any;

  if (win.__stoatSoundboard) return;
  var TRACK_NAME = "stoat-soundboard";
  var KILL_KEY = "stoat.soundboard";
  var MAX_BYTES = 10485760;
  var MAX_SECONDS = 30;
  var SB_MAX = 50;
  var SB_LABEL_MAX = 120;
  var SB_GLYPH = "🔊";
  var TAIL_MS = 300;
  var AUDIO_EXT = ["mp3", "ogg", "opus", "wav", "m4a", "aac", "flac"];
  var clips: any = [];
  var playing: any = null;
  var playGen = 0;
  var refreshGen = 0;
  var stateServer: any = null;
  var contextReady = false;
  var playCtx: any = null;
  var decodeCtx: any = null;
  var tailTimer: any = null;
  var statusMsg = "";
  var statusUntil = 0;
  var panelOpen = false;
  var dragging = false;
  var clipCache: any = {};
  var sbRegistry: any = null;
  var sbDragAid: any = null;
  var sbSec: any = {
    open: false,
    card: null,
    list: null,
    count: null,
    sig: null,
    nav: "",
  };
  var sbDialogOpen = false;
  var panel: any = null,
    listEl: any = null,
    volEl: any = null,
    volVal: any = null,
    muteEl: any = null,
    statusEl: any = null,
    btnEl: any = null,
    addEl: any = null;
  var preview: any = null;
  var previewCtx: any = null;
  var sbEditorScratch: any = null;
  var searchQ = "";
  var listSig = "";
  var freqSeq = 0;
  var sbCache: any = {};
  var CACHE_PREFIX = "stoat.soundboard.cache.";
  var pushRoom: any = null;
  var pushRefreshTimer: any = null;
  var lastRefreshAt = 0;
  var wasInCall = false;
  var ensureScheduled = false;
  var STYLE_ID = "stoat-soundboard-style";
  var CSS = [
    "#stoat-soundboard-panel{position:fixed;z-index:2147483000;width:min(620px,calc(100vw - 16px));box-sizing:border-box;max-height:min(70vh,calc(100vh - 16px));overflow-y:auto;",
    "border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.4);padding:10px;",
    "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);",
    "border:1px solid var(--md-sys-color-outline,#938f99);font:inherit;}",
    "#stoat-soundboard-panel .sb-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;}",
    "#stoat-soundboard-panel .sb-title{font-weight:600;}",
    "#stoat-soundboard-search{display:block;width:100%;box-sizing:border-box;padding:6px 8px;margin-bottom:8px;",
    "border-radius:8px;border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;}",
    ".sb-section{margin:8px 0 4px;font-weight:600;color:var(--md-sys-color-outline,#938f99);}",
    "button.sb-section{display:flex;align-items:center;gap:6px;width:100%;padding:0 2px;border:0;background:transparent;font:inherit;cursor:pointer;text-align:left;}",
    "button.sb-section::after{content:'▾';font-weight:400;}",
    "button.sb-section[aria-expanded=false]::after{content:'▸';}",
    "button.sb-section:focus-visible{outline:2px solid var(--md-sys-color-primary,#d0bcff);outline-offset:2px;}",
    ".sb-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}",
    "@media (max-width:411px){.sb-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}",
    "@media (max-width:283px){.sb-grid{grid-template-columns:1fr;}}",
    ".sb-tile{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:8px;min-width:0;",
    "border:1px solid var(--md-sys-color-outline,#938f99);",
    "background:var(--md-sys-color-surface-variant,#424050);color:var(--md-sys-color-on-surface,#e6e1e5);}",
    ".sb-tile.playing{border-color:var(--md-sys-color-primary,#d0bcff);}",
    ".sb-tile.previewing{border-color:var(--md-sys-color-secondary,#d0bcff);}",
    ".sb-edit-wave{display:block;width:100%;height:56px;}",
    ".sb-tile-name{display:flex;align-items:center;gap:6px;min-width:0;}",
    ".sb-tile-body{display:flex;flex-direction:column;gap:2px;cursor:pointer;}",
    ".sb-emoji{flex:none;}",
    ".sb-tile-label{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:break-word;}",
    ".sb-tile-meta{color:var(--md-sys-color-outline,#938f99);font-size:11px;}",
    ".sb-tile-actions{display:flex;gap:4px;}",
    ".sb-tile button{flex:1;padding:2px 6px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);min-width:0;overflow:hidden;text-overflow:ellipsis;",
    "background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;}",
    ".sb-tile button:disabled{opacity:.5;cursor:default;}",
    "#stoat-soundboard-panel .sb-hint{padding:8px 2px;color:var(--md-sys-color-outline,#938f99);}",
    "#stoat-soundboard-panel .sb-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;}",
    "#stoat-soundboard-panel .sb-add{position:relative;display:inline-flex;align-items:center;justify-content:center;padding:6px 12px;border-radius:8px;font-weight:600;line-height:1.2;cursor:pointer;user-select:none;",
    "background:var(--md-sys-color-primary,#d0bcff);color:var(--md-sys-color-on-primary,#381e72);border:1px solid transparent;}",
    "#stoat-soundboard-panel .sb-add:hover{filter:brightness(1.06);}",
    "#stoat-soundboard-panel .sb-add:active{filter:brightness(.94);}",
    "#stoat-soundboard-panel .sb-add:focus-visible,#stoat-soundboard-panel .sb-add:focus-within{outline:2px solid var(--md-sys-color-primary,#d0bcff);outline-offset:2px;}",
    "#stoat-soundboard-panel input[type=range]{width:140px;}",
    "#stoat-soundboard-status{min-height:16px;margin-top:8px;color:var(--md-sys-color-outline,#938f99);}",
    "#stoat-soundboard-tab.on{background:color-mix(in srgb,currentColor 12%,transparent);}",
    "#stoat-soundboard-settings{padding:12px 10px;border-radius:12px;border:1px solid var(--md-sys-color-outline,#938f99);",
    "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);font:inherit;",
    "box-sizing:border-box;width:min(680px,calc(100vw - 16px));overflow-x:auto;}",
    "#stoat-soundboard-settings .sb-set-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;}",
    "#stoat-soundboard-settings .sb-set-count{color:var(--md-sys-color-outline,#938f99);}",
    "#stoat-soundboard-settings .sb-set-table{width:100%;border-collapse:collapse;table-layout:fixed;}",
    "#stoat-soundboard-settings .sb-set-table th{text-align:left;padding:4px 6px;color:var(--md-sys-color-outline,#938f99);}",
    "#stoat-soundboard-settings .sb-set-table td{padding:4px 6px;vertical-align:middle;",
    "border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent);}",
    "#stoat-soundboard-settings .sb-set-table tr.dragging{opacity:.5;}",
    "#stoat-soundboard-settings .sb-set-table th:nth-child(1),#stoat-soundboard-settings .sb-set-table td:nth-child(1){width:3em;}",
    "#stoat-soundboard-settings .sb-set-table th:nth-child(3),#stoat-soundboard-settings .sb-set-table td:nth-child(3){width:6em;}",
    "#stoat-soundboard-settings .sb-set-table th:nth-child(4),#stoat-soundboard-settings .sb-set-table td:nth-child(4){width:224px;white-space:nowrap;}",
    "#stoat-soundboard-settings .sb-set-emoji{min-width:1.5em;}",
    "#stoat-soundboard-settings .sb-set-name{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    "#stoat-soundboard-settings .sb-set-by{color:var(--md-sys-color-outline,#938f99);white-space:nowrap;}",
    ".sb-set-actions{display:flex;gap:4px;flex-wrap:nowrap;}",
    "#stoat-soundboard-settings button{padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);",
    "background:transparent;color:inherit;font:inherit;cursor:pointer;}",
    "#stoat-soundboard-settings .sb-set-add{position:relative;display:inline-flex;align-items:center;justify-content:center;padding:8px 14px;margin-top:8px;border-radius:8px;font-weight:600;line-height:1.2;cursor:pointer;user-select:none;",
    "background:var(--md-sys-color-primary,#d0bcff);color:var(--md-sys-color-on-primary,#381e72);border:1px solid transparent;}",
    "#stoat-soundboard-settings .sb-set-add:hover{filter:brightness(1.06);}",
    "#stoat-soundboard-settings .sb-set-add:active{filter:brightness(.94);}",
    "#stoat-soundboard-settings .sb-set-add:focus-visible,#stoat-soundboard-settings .sb-set-add:focus-within{outline:2px solid var(--md-sys-color-primary,#d0bcff);outline-offset:2px;}",
    "#stoat-soundboard-panel .sb-add input[type=file],#stoat-soundboard-settings .sb-set-add input[type=file]{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;margin:0;padding:0;border:0;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;}",
    "@media (max-width:480px){#stoat-soundboard-settings .sb-set-table th:nth-child(3),#stoat-soundboard-settings .sb-set-table td:nth-child(3){display:none;}",
    "#stoat-soundboard-settings .sb-set-table th:nth-child(4),#stoat-soundboard-settings .sb-set-table td:nth-child(4){width:150px;}",
    ".sb-set-actions{flex-wrap:wrap;}}",
  ].join("");

  function store() {
    return win.__stoatVoiceStore;
  }
  function clamp01_2(v: any) {
    if (typeof v !== "number" || !isFinite(v)) return 1;
    return Math.min(2, Math.max(0, v));
  }
  function clamp01_3(v: any) {
    if (typeof v !== "number" || !isFinite(v)) return 1;
    return Math.min(3, Math.max(0, v));
  }
  function sbVolume() {
    var st = store();
    return st ? clamp01_2(st.soundboardVolume) : 1;
  }
  function outVolume() {
    var st = store();
    return st ? clamp01_3(st.outputVolume) : 1;
  }
  function sbMuted() {
    var st = store();
    return !!(st && st.soundboardMuted);
  }
  // A soundboard publication is identified by BOTH the track name and the
  // screen_share_audio source: a mic (or other) track named "stoat-soundboard"
  // must stay a normal track governed by the publisher's per-user volume/mute.
  function isTrack(ref: any) {
    if (!ref || !ref.publication || ref.publication.trackName !== TRACK_NAME)
      return false;
    var psrc = ref.publication.source;
    if (psrc != null && psrc !== "screen_share_audio") return false;
    var rsrc = ref.source != null ? ref.source : psrc;
    return rsrc === "screen_share_audio";
  }
  function volumeFor() {
    return outVolume() * sbVolume();
  }
  function mutedFor() {
    return sbMuted() || isDeafened();
  }
  function isDeafened() {
    try {
      if (
        win.__stoatVoice &&
        typeof win.__stoatVoice.deafen === "function" &&
        win.__stoatVoice.deafen()
      )
        return true;
    } catch (_) {
      /* ignore */
    }
    try {
      if (win.__stoatVoiceStore && win.__stoatVoiceStore.deafen === true)
        return true;
    } catch (_) {
      /* ignore */
    }
    try {
      if (
        win.__stoatRtc &&
        typeof win.__stoatRtc.deafen === "function" &&
        win.__stoatRtc.deafen()
      )
        return true;
    } catch (_) {
      /* ignore */
    }
    return false;
  }
  function rtcState() {
    try {
      if (win.__stoatRtc && typeof win.__stoatRtc.state === "function")
        return String(win.__stoatRtc.state()) || "";
    } catch (_) {
      /* ignore */
    }
    try {
      if (win.__stoatVoice && typeof win.__stoatVoice.state === "function")
        return String(win.__stoatVoice.state()) || "";
    } catch (_) {
      /* ignore */
    }
    return "";
  }
  function localParticipant() {
    try {
      var room = win.__stoatRtc.room();
      if (room && room.localParticipant) return room.localParticipant;
    } catch (_) {
      /* ignore */
    }
    return null;
  }
  function serverIdOf(ch: any) {
    if (!ch) return null;
    if (ch.server && (ch.server.id || ch.server._id))
      return ch.server.id || ch.server._id;
    return ch.serverId || null;
  }
  function currentVoiceChannel() {
    try {
      return win.__stoatRtc.channel() || null;
    } catch (_) {
      /* ignore */
    }
    return null;
  }
  function routeServerId() {
    try {
      var p = String(location.pathname || "");
      var i = p.indexOf("/server/");
      if (i < 0) return null;
      var seg = p
        .slice(i + 8)
        .split("/")[0]
        .split("?")[0]
        .split("#")[0];
      return seg ? decodeURIComponent(seg) : null;
    } catch (_) {
      return null;
    }
  }
  function currentServerId() {
    try {
      var sid = serverIdOf(currentVoiceChannel());
      if (sid) return sid;
    } catch (_) {
      /* ignore */
    }
    return routeServerId();
  }
  function serverId() {
    var override = win.__stoatSoundboardServerId;
    if (typeof override === "string" && override) return override;
    return currentServerId();
  }
  function token() {
    try {
      return JSON.parse(localStorage.getItem("auth") || "{}").session.token;
    } catch (_) {
      /* ignore */
    }
    return "";
  }
  function retryAfterMs(r: any, attempt: any) {
    var ra = parseFloat(
      (r.headers && r.headers.get && r.headers.get("retry-after")) || "",
    );
    if (isFinite(ra) && ra > 0) return Math.min(ra * 1000, 5000);
    return attempt <= 1 ? 2000 : 5000;
  }
  function api(path: any, method?: any, body?: any, attempt?: any) {
    attempt = attempt || 0;
    var headers: any = { "X-Session-Token": token() };
    if (body) headers["Content-Type"] = "application/json";
    return fetch(location.origin + path, {
      method: method || "GET",
      headers: headers,
      body: body
        ? typeof body === "string"
          ? body
          : JSON.stringify(body)
        : undefined,
    }).then(function (r) {
      if (r.status === 429 && attempt < 2) {
        var d = retryAfterMs(r, attempt);
        return new Promise(function (res) {
          setTimeout(function () {
            res(api(path, method, body, attempt + 1));
          }, d);
        });
      }
      if (!r.ok) throw new Error("api " + path + " -> " + r.status);
      return r.json().catch(function () {
        return null;
      });
    });
  }
  function extOf(name: any) {
    var s = String(name || "");
    var i = s.lastIndexOf(".");
    return i >= 0 ? s.slice(i + 1).toLowerCase() : "";
  }
  function stripExt(name: any) {
    var s = String(name || "");
    var i = s.lastIndexOf(".");
    return i > 0 ? s.slice(0, i) : s;
  }
  function sbLabelOf(name: any) {
    var l = stripExt(name) || "clip";
    return l.length > SB_LABEL_MAX ? l.slice(0, SB_LABEL_MAX) : l;
  }
  function clipUrl(id: any, entry: any, sid: any) {
    if (entry && entry.storage === "local") {
      return (
        location.origin +
        "/voice-admin/soundboard/file/" +
        encodeURIComponent(id) +
        "?server=" +
        encodeURIComponent(sid || "")
      );
    }
    return (
      location.origin +
      "/autumn/" +
      ((entry && entry.tag) || "attachments") +
      "/" +
      id
    );
  }
  function decodeCtxGet(): any {
    if (decodeCtx) {
      if (decodeCtx.state === "suspended") {
        try {
          decodeCtx.resume();
        } catch (_) {
          /* ignore */
        }
      }
      return decodeCtx;
    }
    var C = window.AudioContext || win.webkitAudioContext;
    if (!C) return null;
    decodeCtx = new C();
    if (decodeCtx.state === "suspended") {
      try {
        decodeCtx.resume();
      } catch (_) {
        /* ignore */
      }
    }
    return decodeCtx;
  }
  function trimValid(tr: any, duration: any) {
    if (!tr || typeof tr !== "object") return false;
    var s = Number(tr.start),
      e = Number(tr.end);
    if (!isFinite(s) || !isFinite(e)) return false;
    if (!(s >= 0) || !(s < e)) return false;
    if (e - s > MAX_SECONDS + 0.05) return false;
    if (duration != null && isFinite(duration) && e > duration + 0.05)
      return false;
    return true;
  }
  function applyTrim(clip: any, trim: any) {
    clip.trim = trim || null;
    var d = clip.duration;
    if (d == null) {
      clip.playable = false;
      clip.error = "loading";
      clipCache[clip.id] = clip;
      return;
    }
    clip.playable = d <= MAX_SECONDS + 0.05 || trimValid(clip.trim, d);
    clip.error = clip.playable
      ? null
      : d > MAX_SECONDS + 0.05
        ? "too long"
        : null;
    clipCache[clip.id] = clip;
  }
  function clipById(id: any): any {
    for (var i = 0; i < clips.length; i++)
      if (clips[i].id === id) return clips[i];
    return null;
  }
  function sbResolveRights() {
    try {
      var st = win.__stoatState;
      if (!st || !st.servers) return false;
      var sid = serverId();
      if (!sid) return false;
      var srv = null;
      try {
        if (typeof st.servers.get === "function") srv = st.servers.get(sid);
      } catch (_) {
        /* ignore */
      }
      if (!srv) return false;
      try {
        if (srv.owner && srv.owner.self) return true;
      } catch (_) {
        /* ignore */
      }
      try {
        if (typeof srv.havePermission === "function")
          return !!srv.havePermission("ManageCustomisation");
      } catch (_) {
        /* ignore */
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function clipVolume(clip: any) {
    var v = clip && clip.volume != null ? Number(clip.volume) : 1;
    return isFinite(v) && v >= 0 ? Math.min(2, v) : 1;
  }
  function userOf(uid: any) {
    try {
      var st = win.__stoatState;
      if (!st || !st.users) return null;
      if (typeof st.users.get === "function") {
        var u = st.users.get(uid);
        if (u) return u;
      }
      var list = st.users.toList ? st.users.toList() : null;
      if (Array.isArray(list))
        for (var i = 0; i < list.length; i++)
          if ((list[i].id || list[i]._id) === uid) return list[i];
    } catch (_) {
      /* ignore */
    }
    return null;
  }
  function initialsOf(uid: any) {
    var u = userOf(uid);
    var name = u
      ? String(u.displayName || u.name || u.username || "").trim()
      : "";
    if (!name) return "";
    var parts = name.split(/\s+/);
    var out = parts[0].charAt(0);
    if (parts[1]) out += parts[1].charAt(0);
    return out.toUpperCase();
  }
  function byLabelOf(uid: any) {
    var ini = initialsOf(uid);
    if (ini) return ini;
    var s = String(uid || "").trim();
    return s || "Unknown";
  }
  function byTitleOf(uid: any) {
    var u = userOf(uid);
    var name = u
      ? String(u.displayName || u.name || u.username || "").trim()
      : "";
    if (name) return name;
    var s = String(uid || "").trim();
    return s || "Unknown";
  }
  function frequentMap() {
    try {
      var m = JSON.parse(
        localStorage.getItem("stoat.soundboard.frequent") || "{}",
      );
      return m && typeof m === "object" ? m : {};
    } catch (_) {
      return {};
    }
  }
  function frequentN(e: any) {
    return e && typeof e === "object" ? Number(e.n) || 0 : Number(e) || 0;
  }
  function frequentT(e: any) {
    return e && typeof e === "object" ? Number(e.t) || 0 : 0;
  }
  function frequentBump(id: any) {
    var m = frequentMap();
    m[id] = { n: frequentN(m[id]) + 1, t: Date.now() };
    freqSeq++;
    var keys = Object.keys(m);
    if (keys.length > 64) {
      keys.sort(function (a, b) {
        return frequentT(m[b]) - frequentT(m[a]);
      });
      for (var i = 64; i < keys.length; i++) delete m[keys[i]];
    }
    try {
      localStorage.setItem("stoat.soundboard.frequent", JSON.stringify(m));
    } catch (_) {
      /* ignore */
    }
  }
  function frequentClips() {
    var m = frequentMap();
    var out = [];
    for (var i = 0; i < clips.length; i++) {
      var c = clips[i];
      var n = frequentN(m[c.id]);
      if (n > 0) out.push({ clip: c, n: n, t: frequentT(m[c.id]) });
    }
    out.sort(function (a, b) {
      return b.n - a.n || b.t - a.t;
    });
    return out.slice(0, 8);
  }
  var FREQ_COLLAPSED_KEY = "stoat.soundboard.freqCollapsed";
  function freqCollapsed() {
    try {
      return localStorage.getItem(FREQ_COLLAPSED_KEY) === "1";
    } catch (_) {
      return false;
    }
  }
  function freqToggle() {
    try {
      localStorage.setItem(FREQ_COLLAPSED_KEY, freqCollapsed() ? "0" : "1");
    } catch (_) {
      /* ignore */
    }
    renderList();
  }

  function closeClipEditor() {
    var old = document.getElementById("stoat-soundboard-editor");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    sbEditorScratch = null;
  }
  // Per-server registry cache (memory + localStorage). Speed layer only: the
  // server registry stays authoritative, every mutation/read updates it, and
  // refreshes (join, 45 s in-call revalidate, panel open, push) revalidate it.
  function cacheRead(sid: any) {
    if (!sid) return null;
    if (sbCache[sid]) return sbCache[sid];
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + sid);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.clips)) return null;
      var list = parsed.clips.filter(function (e: any) {
        return e && typeof e === "object" && typeof e.aid === "string" && e.aid;
      });
      var rec = { clips: list, at: Number(parsed.at) || 0 };
      sbCache[sid] = rec;
      return rec;
    } catch (_) {
      return null;
    }
  }
  function cacheWrite(sid: any, entries: any) {
    if (!sid || !Array.isArray(entries)) return;
    var list = entries.filter(function (e) {
      return e && typeof e === "object" && typeof e.aid === "string" && e.aid;
    });
    var rec = { clips: list, at: Date.now() };
    sbCache[sid] = rec;
    try {
      localStorage.setItem(CACHE_PREFIX + sid, JSON.stringify(rec));
    } catch (_) {
      /* ignore */
    }
  }
  function registryToClips(registry: any, sid: any) {
    var out = [];
    for (var i = 0; i < registry.length; i++) {
      var e = registry[i];
      var aid = e && (e.aid || e.id);
      if (!aid) continue;
      out.push(
        clipEntry(
          aid,
          clipUrl(aid, e, sid),
          e.label || "clip",
          e.trim || null,
          e.emoji || null,
          e.volume,
          e.by || null,
          e.storage === "local",
        ),
      );
    }
    return out;
  }
  function setRegistryForServer(sid: any, registry: any, persist: any) {
    if (!sid || !Array.isArray(registry)) return;
    if (persist) cacheWrite(sid, registry);
    if (serverId() !== sid) return;
    sbRegistry = registry;
    clips = registryToClips(registry, sid);
    freqSeq++;
    render();
    ensureButton();
  }
  function hydrateCache(sid: any) {
    if (!sid || serverId() !== sid) return false;
    var rec = cacheRead(sid);
    if (!rec || !rec.clips.length) return false;
    sbRegistry = rec.clips;
    clips = registryToClips(rec.clips, sid);
    freqSeq++;
    render();
    ensureButton();
    return true;
  }
  function applyCachedMutation(sid: any, fn: any) {
    if (!sid) return;
    var rec = cacheRead(sid);
    var base =
      rec && Array.isArray(rec.clips)
        ? rec.clips.slice()
        : serverId() === sid && Array.isArray(sbRegistry)
          ? sbRegistry.slice()
          : null;
    if (!base) return;
    var next = fn(base);
    if (!Array.isArray(next)) return;
    cacheWrite(sid, next);
    if (serverId() === sid) {
      sbRegistry = next;
      clips = registryToClips(next, sid);
      freqSeq++;
      render();
      ensureButton();
    }
  }
  function hasClipsFor(sid: any) {
    if (!sid) return false;
    if (clips.length > 0) return true;
    var rec = cacheRead(sid);
    return !!(rec && rec.clips.length > 0);
  }
  function clearServerState() {
    refreshGen++;
    clips = [];
    sbRegistry = null;
    clipCache = {};
    sbSec.sig = null;
    listSig = "";
    closeClipEditor();
    previewStop();
    teardownPlaying();
    try {
      win.__stoatSbRights = sbResolveRights();
    } catch (_) {
      /* ignore */
    }
    render();
  }
  function syncServerContext() {
    var sid = serverId();
    if (!contextReady) {
      contextReady = true;
      stateServer = sid;
      return !!sid;
    }
    if (sid === stateServer) return false;
    stateServer = sid;
    clearServerState();
    return true;
  }
  function refresh(quiet?: any) {
    lastRefreshAt = Date.now();
    var sid = serverId();
    if (!contextReady) {
      contextReady = true;
      stateServer = sid;
    } else if (sid !== stateServer) {
      stateServer = sid;
      clearServerState();
    }
    var gen = ++refreshGen;
    if (!sid) {
      clips = [];
      sbRegistry = null;
      render();
      ensureButton();
      return Promise.resolve();
    }
    if (!clips.length && !sbRegistry) hydrateCache(sid);
    // Keep the last known list (and the call-bar button/panel) while this
    // same-server refresh is in flight; clearing clips here made ensureButton()
    // close an open panel and remove the button on its 500 ms tick before the
    // GET returned. A server switch still clears via clearServerState() above.
    return api(
      "/voice-admin/soundboard?server=" + encodeURIComponent(sid),
      "GET",
      null,
    )
      .then(function (r) {
        return r && Array.isArray(r.clips) ? r.clips : null;
      })
      .catch(function () {
        return null;
      })
      .then(function (registry) {
        if (gen !== refreshGen) return; // stale: a newer refresh or mutation took over
        if (!registry) {
          render();
          ensureButton();
          return;
        } // failed/malformed refresh: fail open, keep the stale list
        setRegistryForServer(sid, registry, true);
      })
      .catch(function () {
        if (gen === refreshGen) {
          render();
          ensureButton();
        }
      });
  }
  function clipEntry(
    id: any,
    url: any,
    label: any,
    trim: any,
    emoji: any,
    volume: any,
    by: any,
    local: any,
  ) {
    var sidNow = serverId();
    var existing = clipCache[id];
    if (existing) {
      existing.url = url;
      existing.label = label;
      existing.emoji = emoji || null;
      existing.volume = volume == null ? 1 : Number(volume);
      existing.by = by || null;
      existing.local = !!local;
      existing.serverId = sidNow;
      applyTrim(existing, trim);
      return existing;
    }
    var clip = {
      id: id,
      url: url,
      label: label,
      trim: trim || null,
      playable: false,
      error: "loading",
      emoji: emoji || null,
      volume: volume == null ? 1 : Number(volume),
      by: by || null,
      local: !!local,
      serverId: sidNow,
    };
    decodeClip(clip);
    return clip;
  }
  function decodeClip(clip: any) {
    var ctx = decodeCtxGet();
    if (!ctx) {
      clip.error = "decode";
      clipCache[clip.id] = clip;
      render();
      return;
    }
    function stale() {
      return !!(clip.serverId && clip.serverId !== serverId());
    }
    var opts = clip.local
      ? { headers: { "X-Session-Token": token() } }
      : undefined;
    fetch(clip.url, opts)
      .then(function (r) {
        return r.ok ? r.arrayBuffer() : null;
      })
      .then(function (buf) {
        if (stale()) {
          clip.__stale = true;
          return null;
        }
        if (!buf) {
          clip.error = "decode";
          clipCache[clip.id] = clip;
          render();
          return;
        }
        return new Promise(function (resolve) {
          try {
            ctx.decodeAudioData(
              buf,
              function (decoded: any) {
                resolve(decoded);
              },
              function () {
                resolve(null);
              },
            );
          } catch (_) {
            resolve(null);
          }
        });
      })
      .then(function (decoded: any) {
        if (clip.__stale || stale()) return;
        if (decoded) {
          clip.duration = decoded.duration;
          clip.buffer = decoded;
          applyTrim(clip, clip.trim);
        } else {
          clip.error = "decode";
        }
        clipCache[clip.id] = clip;
        render();
      })
      .catch(function () {
        if (clip.__stale || stale()) return;
        clip.error = "decode";
        clipCache[clip.id] = clip;
        render();
      });
  }

  function gainValue() {
    return mutedFor() ? 0 : outVolume() * sbVolume();
  }
  // Settings previews (new/edit clip scratch) ignore the in-call soundboard
  // volume; list previews follow it.
  function previewBase(clip: any) {
    return outVolume() * (clip && clip.previewOnly ? 1 : sbVolume());
  }
  function applyGain() {
    if (playing) {
      try {
        playing.gain.gain.value = gainValue();
      } catch (_) {
        /* ignore */
      }
      try {
        playing.send.gain.value = sbVolume();
      } catch (_) {
        /* ignore */
      }
    }
    if (preview && preview.gain) {
      try {
        preview.gain.gain.value =
          previewBase(preview.clip) *
          (preview.vol != null ? preview.vol : clipVolume(preview.clip));
      } catch (_) {
        /* ignore */
      }
    }
  }
  function unpublishTrack(track: any) {
    var lp = localParticipant();
    if (lp && lp.unpublishTrack) {
      try {
        var pr = lp.unpublishTrack(track);
        if (pr && pr.catch)
          pr.catch(function () {
            /* ignore */
          });
      } catch (_) {
        /* ignore */
      }
    }
  }
  function teardownPlaying() {
    playGen++;
    if (tailTimer) {
      try {
        clearTimeout(tailTimer);
      } catch (_) {
        /* ignore */
      }
      tailTimer = null;
    }
    var p = playing;
    playing = null;
    if (p) {
      if (p.src) {
        try {
          p.src.onended = null;
        } catch (_) {
          /* ignore */
        }
        try {
          p.src.stop();
        } catch (_) {
          /* ignore */
        }
        try {
          p.src.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      if (p.clipGain) {
        try {
          p.clipGain.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      if (p.gain) {
        try {
          p.gain.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      if (p.send) {
        try {
          p.send.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      if (p.dest) {
        try {
          p.dest.disconnect();
        } catch (_) {
          /* ignore */
        }
      }
      if (p.track) unpublishTrack(p.track);
    }
    render();
  }
  function stopPlayback() {
    teardownPlaying();
  }
  function startSrc(src: any, tr: any) {
    try {
      if (tr) src.start(0, tr.start, tr.end - tr.start);
      else src.start();
    } catch (_) {
      /* ignore */
    }
  }
  function previewCtxGet() {
    if (previewCtx) {
      if (previewCtx.state === "suspended") {
        try {
          previewCtx.resume();
        } catch (_) {
          /* ignore */
        }
      }
      return previewCtx;
    }
    var C = window.AudioContext || win.webkitAudioContext;
    if (!C) return null;
    previewCtx = new C();
    if (previewCtx.state === "suspended") {
      try {
        previewCtx.resume();
      } catch (_) {
        /* ignore */
      }
    }
    return previewCtx;
  }
  function previewStop() {
    if (!preview) return;
    var p = preview;
    preview = null;
    if (p.src) {
      try {
        p.src.onended = null;
      } catch (_) {
        /* ignore */
      }
      try {
        p.src.stop();
      } catch (_) {
        /* ignore */
      }
      try {
        p.src.disconnect();
      } catch (_) {
        /* ignore */
      }
    }
    if (p.gain) {
      try {
        p.gain.disconnect();
      } catch (_) {
        /* ignore */
      }
    }
    if (p.analyser) {
      try {
        p.analyser.disconnect();
      } catch (_) {
        /* ignore */
      }
    }
    if (p.tap) {
      try {
        p.tap.disconnect();
      } catch (_) {
        /* ignore */
      }
    }
    render();
  }
  function clipIsCurrent(clip: any) {
    if (!clip) return false;
    var sid = serverId();
    if (!sid) return false;
    if (clip.serverId && clip.serverId !== sid) return false;
    if (clip.previewOnly) return true;
    for (var i = 0; i < clips.length; i++)
      if (clips[i] === clip || clips[i].id === clip.id) return true;
    return false;
  }
  function previewPlay(clip: any) {
    if (killSwitch()) {
      status("Soundboard is disabled (kill switch)");
      return;
    }
    if (!clipIsCurrent(clip)) {
      status(
        serverId() ? "That clip is no longer available" : "No server selected",
      );
      render();
      return;
    }
    if (preview && preview.clip === clip) {
      previewStop();
      return;
    }
    if (playing) teardownPlaying();
    previewStop();
    if (!clip.buffer) {
      status(
        clip.duration == null
          ? "Clip is still decoding"
          : "Clip has no decoded audio",
      );
      render();
      return;
    }
    var ctx = previewCtxGet();
    if (!ctx) {
      status("Preview unavailable");
      render();
      return;
    }
    var src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    var gain = ctx.createGain();
    var pvVol = clipVolume(clip);
    gain.gain.value = previewBase(clip) * pvVol;
    var analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    var tap = ctx.createGain();
    tap.gain.value = 0;
    src.connect(gain);
    gain.connect(ctx.destination);
    gain.connect(analyser);
    analyser.connect(tap);
    tap.connect(ctx.destination);
    src.onended = function () {
      if (preview && preview.src === src) previewStop();
    };
    preview = {
      clip: clip,
      src: src,
      gain: gain,
      analyser: analyser,
      tap: tap,
      vol: pvVol,
    };
    if (!clip.previewOnly) frequentBump(clip.id);
    status("Previewing " + clip.label);
    var tr = trimValid(clip.trim, clip.duration) ? clip.trim : null;
    try {
      startSrc(src, tr);
    } catch (_) {
      previewStop();
    }
    render();
  }
  function play(clip: any) {
    if (localStorage.getItem(KILL_KEY) === "off") {
      status("Soundboard is disabled (kill switch)");
      return;
    }
    if (!clipIsCurrent(clip)) {
      status(
        serverId() ? "That clip is no longer available" : "No server selected",
      );
      render();
      return;
    }
    if (preview) previewStop();
    if (playing && playing.clip === clip) {
      teardownPlaying();
      return;
    }
    teardownPlaying();
    var gen = playGen;
    var lp = localParticipant();
    if (!lp || rtcState() !== "CONNECTED") {
      status("Join a voice channel first");
      render();
      return;
    }
    var ctx = playCtx;
    if (!ctx) {
      var C = window.AudioContext || win.webkitAudioContext;
      ctx = playCtx = new C();
    }
    if (ctx.state === "suspended") {
      try {
        ctx.resume();
      } catch (_) {
        /* ignore */
      }
    }
    if (!clip.buffer) {
      status(
        clip.duration == null
          ? "Clip is still decoding"
          : "Clip has no decoded audio",
      );
      render();
      return;
    }
    if (clip.duration != null && !clip.playable) {
      status(
        clip.error === "too long"
          ? "Clip is longer than 30 s — set a trim"
          : "Clip is not playable",
      );
      render();
      return;
    }
    var src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    // The clip's own volume and the player's soundboard volume shape the
    // shared stream; the local monitor adds the player's output volume and
    // mute/deafen without double-applying the clip volume.
    var clipGain = ctx.createGain();
    clipGain.gain.value = clipVolume(clip);
    var gain = ctx.createGain();
    gain.gain.value = gainValue();
    var send = ctx.createGain();
    send.gain.value = sbVolume();
    var dest = ctx.createMediaStreamDestination();
    src.connect(clipGain);
    clipGain.connect(gain);
    gain.connect(ctx.destination);
    clipGain.connect(send);
    send.connect(dest);
    var track = dest.stream.getAudioTracks()[0];
    playing = {
      clip: clip,
      src: src,
      clipGain: clipGain,
      gain: gain,
      send: send,
      dest: dest,
      track: track,
    };
    src.onended = function () {
      tailTimer = setTimeout(teardownPlaying, TAIL_MS);
    };
    var tr = trimValid(clip.trim, clip.duration) ? clip.trim : null;
    status("Playing " + clip.label);
    frequentBump(clip.id);
    render();
    try {
      var pr = lp.publishTrack(track, {
        source: "screen_share_audio",
        name: TRACK_NAME,
      });
      if (pr && pr.then) {
        pr.then(function () {
          // torn down mid-publish: teardown's unpublish may have raced this publish landing,
          // so unpublish again instead of leaving a track published behind the teardown
          if (gen !== playGen) {
            unpublishTrack(track);
            return;
          }
          if (!(playing && playing.src === src)) {
            unpublishTrack(track);
            return;
          }
          startSrc(src, tr);
        }).catch(function () {
          if (gen !== playGen) return;
          teardownPlaying();
          status("You can't play soundboard right now");
        });
      } else {
        startSrc(src, tr);
      }
    } catch (_) {
      teardownPlaying();
      status("You can't play soundboard right now");
    }
  }

  function status(msg?: any) {
    if (msg === undefined) return statusUntil > Date.now() ? statusMsg : "";
    statusMsg = msg;
    statusUntil = Date.now() + 4000;
    renderStatus();
  }
  function askTrim(duration: any, file: any) {
    return new Promise(function (resolve) {
      var box = document.createElement("div");
      box.id = "stoat-soundboard-trim";
      box.style.cssText =
        "position:fixed;z-index:2147483001;left:50%;top:50%;transform:translate(-50%,-50%);" +
        "width:300px;max-width:calc(100vw - 16px);box-sizing:border-box;border-radius:12px;padding:12px;" +
        "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);" +
        "border:1px solid var(--md-sys-color-outline,#938f99);font:inherit;";
      var head = document.createElement("div");
      head.style.cssText = "margin-bottom:8px;";
      head.textContent =
        file.name +
        " is " +
        duration.toFixed(1) +
        " s — pick a region (max 30 s)";
      box.appendChild(head);
      var row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
      var ts = document.createElement("input");
      ts.id = "stoat-soundboard-trim-start";
      ts.type = "number";
      ts.step = "0.1";
      ts.min = "0";
      ts.value = "0";
      ts.style.cssText =
        "width:70px;padding:4px 6px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;";
      var te = document.createElement("input");
      te.id = "stoat-soundboard-trim-end";
      te.type = "number";
      te.step = "0.1";
      te.min = "0";
      te.value = String(Math.round(Math.min(duration, MAX_SECONDS) * 10) / 10);
      te.style.cssText = ts.style.cssText;
      var commit = document.createElement("button");
      commit.id = "stoat-soundboard-trim-commit";
      commit.type = "button";
      commit.textContent = "Upload region";
      commit.style.cssText =
        "padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;cursor:pointer;";
      var cancel = document.createElement("button");
      cancel.id = "stoat-soundboard-trim-cancel";
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.style.cssText = commit.style.cssText;
      var msg = document.createElement("div");
      msg.style.cssText =
        "width:100%;min-height:14px;color:var(--md-sys-color-outline,#938f99);";
      row.appendChild(ts);
      row.appendChild(te);
      row.appendChild(commit);
      row.appendChild(cancel);
      row.appendChild(msg);
      box.appendChild(row);
      sbDialogOpen = true;
      (document.querySelector(".settings_cont") || document.body).appendChild(
        box,
      );
      function done(r: any) {
        sbDialogOpen = false;
        if (box.parentNode) box.parentNode.removeChild(box);
        resolve(r);
      }
      cancel.addEventListener("click", function () {
        done(null);
      });
      commit.addEventListener("click", function () {
        var s = parseFloat(ts.value),
          e = parseFloat(te.value);
        if (!(s >= 0)) {
          msg.textContent = "Start must be 0 or more";
          return;
        }
        if (!(s < e)) {
          msg.textContent = "End must be after start";
          return;
        }
        if (e - s > MAX_SECONDS + 0.05) {
          msg.textContent = "Region is longer than 30 s";
          return;
        }
        if (e > duration + 0.05) {
          msg.textContent = "End is past the end of the file";
          return;
        }
        done({ start: s, end: e });
      });
    });
  }
  function askUploadConfirm(file: any) {
    return new Promise(function (resolve) {
      var box = document.createElement("div");
      box.id = "stoat-soundboard-confirm";
      box.style.cssText =
        "position:fixed;z-index:2147483001;left:50%;top:50%;transform:translate(-50%,-50%);" +
        "width:300px;max-width:calc(100vw - 16px);box-sizing:border-box;border-radius:12px;padding:12px;" +
        "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);" +
        "border:1px solid var(--md-sys-color-outline,#938f99);font:inherit;";
      var head = document.createElement("div");
      head.style.cssText = "margin-bottom:8px;";
      head.textContent =
        "Upload “" + file.name + "” as “" + sbLabelOf(file.name) + "”?";
      box.appendChild(head);
      var row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
      var ok = document.createElement("button");
      ok.id = "stoat-soundboard-confirm-ok";
      ok.type = "button";
      ok.textContent = "Confirm";
      ok.style.cssText =
        "padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;cursor:pointer;";
      var cancel = document.createElement("button");
      cancel.id = "stoat-soundboard-confirm-cancel";
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.style.cssText = ok.style.cssText;
      row.appendChild(ok);
      row.appendChild(cancel);
      box.appendChild(row);
      sbDialogOpen = true;
      (document.querySelector(".settings_cont") || document.body).appendChild(
        box,
      );
      var onClick = function (e: any) {
        if (!box.contains(e.target)) {
          e.stopPropagation();
          e.preventDefault();
          done(false);
        }
      };
      var onKey = function (e: any) {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          done(false);
        }
      };
      function done(v: any) {
        sbDialogOpen = false;
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("keydown", onKey, true);
        if (box.parentNode) box.parentNode.removeChild(box);
        resolve(v);
      }
      // capture on document so an outside click or Escape cancels the dialog before the
      // settings modal's own handlers see them — the settings behind it stay open
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", onKey, true);
      ok.addEventListener("click", function () {
        done(true);
      });
      cancel.addEventListener("click", function () {
        done(false);
      });
    });
  }
  function upload(file: any) {
    var sid = serverId();
    var ext = extOf(file.name);
    var isAudio =
      String(file.type || "").indexOf("audio/") === 0 ||
      AUDIO_EXT.indexOf(ext) >= 0;
    if (!isAudio) {
      status("Only audio files");
      return;
    }
    if (file.size > MAX_BYTES) {
      status("File too large (max 10 MB)");
      return;
    }
    if (!sid) {
      status("No server selected");
      return;
    }
    return askUploadConfirm(file)
      .then(function (ok) {
        if (!ok) {
          status("Upload cancelled");
          return;
        }
        return uploadDecoded(file, sid);
      })
      .then(function (r) {
        // cancel resolves undefined, decode/trim/POST failures resolve null — nothing was uploaded
        if (r === null || r === undefined) return;
        refresh();
      })
      .catch(function () {
        status("Upload failed");
      });
  }
  function uploadDecoded(file: any, sid: any) {
    return file
      .arrayBuffer()
      .then(function (buf: any) {
        var ctx = decodeCtxGet();
        if (!ctx) {
          status("Could not decode file");
          return null;
        }
        return new Promise(function (resolve) {
          try {
            ctx.decodeAudioData(buf, resolve, function () {
              resolve(null);
            });
          } catch (_) {
            resolve(null);
          }
        });
      })
      .then(function (decoded: any) {
        if (!decoded) {
          status("Could not decode file");
          return null;
        }
        if (decoded.duration > MAX_SECONDS + 0.05) {
          return askTrim(decoded.duration, file).then(function (r) {
            return r ? uploadRegion(file, sid, r, decoded.duration) : null;
          });
        }
        return uploadRegion(file, sid, null, decoded.duration);
      });
  }
  function uploadRegion(file: any, sid: any, trim: any, duration: any) {
    if (!sid || serverId() !== sid) {
      status("No server selected");
      return null;
    }
    var mime = String(file.type || "").trim() || "application/octet-stream";
    var qs =
      "server=" +
      encodeURIComponent(sid) +
      "&label=" +
      encodeURIComponent(sbLabelOf(file.name)) +
      "&filename=" +
      encodeURIComponent(file.name) +
      "&duration=" +
      encodeURIComponent(String(duration));
    if (trim) qs += "&trim=" + encodeURIComponent(JSON.stringify(trim));
    function post(n: any) {
      return fetch(location.origin + "/voice-admin/soundboard/file?" + qs, {
        method: "POST",
        headers: { "Content-Type": mime, "X-Session-Token": token() },
        body: file,
      }).then(function (r) {
        if (r.status === 429 && n < 2) {
          var d = retryAfterMs(r, n);
          return new Promise(function (res) {
            setTimeout(function () {
              res(post(n + 1));
            }, d);
          });
        }
        return r
          .json()
          .catch(function () {
            return null;
          })
          .then(function (j) {
            if (!r.ok)
              throw new Error((j && j.error) || "upload -> " + r.status);
            return j;
          });
      });
    }
    return post(0).then(function (res) {
      status("Uploaded " + file.name);
      if (res && Array.isArray(res.clips))
        setRegistryForServer(sid, res.clips, true);
      else if (res && res.clip) {
        applyCachedMutation(sid, function (list: any) {
          var next = list.slice();
          next.push(res.clip);
          return next;
        });
      }
      return res;
    });
  }
  function sbPatch(aid: any, fields: any) {
    var sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    var body: any = { server: sid };
    if (fields.label !== undefined) body.label = fields.label;
    if (fields.trim !== undefined) body.trim = fields.trim;
    if (fields.duration !== undefined) body.duration = fields.duration;
    if (fields.emoji !== undefined) body.emoji = fields.emoji;
    if (fields.volume !== undefined) body.volume = fields.volume;
    if (fields.tag !== undefined) body.tag = fields.tag;
    return api(
      "/voice-admin/soundboard/clip/" + encodeURIComponent(aid),
      "PATCH",
      body,
    ).then(function (r) {
      var clip = r && r.clip ? r.clip : null;
      applyCachedMutation(sid, function (list: any) {
        for (var i = 0; i < list.length; i++) {
          if ((list[i].aid || list[i].id) !== aid) continue;
          var next = list.slice();
          if (clip) next[i] = Object.assign({}, clip, { aid: clip.aid || aid });
          else {
            var merged = Object.assign({}, list[i]);
            if (fields.label !== undefined) merged.label = fields.label;
            if (fields.trim !== undefined) merged.trim = fields.trim;
            if (fields.duration !== undefined)
              merged.duration = fields.duration;
            if (fields.emoji !== undefined) merged.emoji = fields.emoji;
            if (fields.volume !== undefined) merged.volume = fields.volume;
            if (fields.tag !== undefined) merged.tag = fields.tag;
            next[i] = merged;
          }
          return next;
        }
        return list;
      });
      return r;
    });
  }
  function sbSetTrim(aid: any, trim: any) {
    return sbPatch(aid, { trim: trim })
      .then(function () {
        var c = clipById(aid);
        if (c) applyTrim(c, trim);
        render();
      })
      .then(function () {
        refresh();
      });
  }
  function sbRemove(aid: any) {
    var sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    return api(
      "/voice-admin/soundboard/clip/" +
        encodeURIComponent(aid) +
        "?server=" +
        encodeURIComponent(sid),
      "DELETE",
      null,
    ).then(function (r) {
      applyCachedMutation(sid, function (list: any) {
        return list.filter(function (e: any) {
          return (e.aid || e.id) !== aid;
        });
      });
      return refresh().then(function () {
        return r;
      });
    });
  }
  function sbOrder(aids: any) {
    var sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    return api("/voice-admin/soundboard/order", "POST", {
      server: sid,
      aids: aids,
    }).then(function (r) {
      if (r && Array.isArray(r.clips)) setRegistryForServer(sid, r.clips, true);
      return refresh().then(function () {
        return r;
      });
    });
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }
  function buildPanel() {
    panel = document.createElement("div");
    panel.id = "stoat-soundboard-panel";
    var head = document.createElement("div");
    head.className = "sb-head";
    var title = document.createElement("span");
    title.className = "sb-title";
    title.textContent = "Soundboard";
    var refreshBtn = document.createElement("button");
    refreshBtn.id = "stoat-soundboard-refresh";
    refreshBtn.type = "button";
    refreshBtn.textContent = "Refresh";
    refreshBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      refresh();
    });
    head.appendChild(title);
    head.appendChild(refreshBtn);
    var search = document.createElement("input");
    search.id = "stoat-soundboard-search";
    search.type = "search";
    search.placeholder = "Search clips";
    search.addEventListener("input", function () {
      searchQ = String(search.value || "")
        .trim()
        .toLowerCase();
      renderList();
    });
    listEl = document.createElement("div");
    listEl.id = "stoat-soundboard-list";
    var row = document.createElement("div");
    row.className = "sb-row";
    var addLabel = document.createElement("label");
    addLabel.className = "sb-add";
    addLabel.textContent = "Upload clip";
    addEl = addLabel;
    var fileInput = document.createElement("input");
    fileInput.id = "stoat-soundboard-upload";
    fileInput.type = "file";
    fileInput.accept = "audio/*";
    // value reset first: re-picking the same file after a cancel must fire change again
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files[0]) {
        var f = fileInput.files[0];
        fileInput.value = "";
        upload(f);
      }
    });
    addLabel.appendChild(fileInput);
    volEl = document.createElement("input");
    volEl.id = "stoat-soundboard-volume";
    volEl.type = "range";
    volEl.min = "0";
    volEl.max = "200";
    volEl.step = "5";
    volEl.addEventListener("pointerdown", function () {
      dragging = true;
    });
    volEl.addEventListener("pointerup", function () {
      dragging = false;
      renderVolume();
    });
    volEl.addEventListener("input", function () {
      var st = store();
      if (st) st.soundboardVolume = Number(volEl.value) / 100;
      applyGain();
      renderVolume();
    });
    volVal = document.createElement("span");
    volVal.id = "stoat-soundboard-volume-val";
    muteEl = document.createElement("input");
    muteEl.id = "stoat-soundboard-mute";
    muteEl.type = "checkbox";
    muteEl.addEventListener("change", function () {
      var st = store();
      if (st) st.soundboardMuted = !!muteEl.checked;
      applyGain();
    });
    row.appendChild(addLabel);
    row.appendChild(volEl);
    row.appendChild(volVal);
    row.appendChild(muteEl);
    statusEl = document.createElement("div");
    statusEl.id = "stoat-soundboard-status";
    panel.appendChild(head);
    panel.appendChild(search);
    panel.appendChild(listEl);
    panel.appendChild(row);
    panel.appendChild(statusEl);
    document.body.appendChild(panel);
  }
  function openPanel() {
    ensureStyle();
    if (!panel) buildPanel();
    panel.style.display = "block";
    panelOpen = true;
    positionPanel();
    render();
    refresh();
  }
  function closePanel() {
    panelOpen = false;
    previewStop();
    if (panel) panel.style.display = "none";
  }
  function togglePanel() {
    if (panelOpen) closePanel();
    else openPanel();
  }
  function positionPanel() {
    if (!panel || !panelOpen) return;
    var btn = document.getElementById("stoat-soundboard-btn");
    var w = Math.min(620, window.innerWidth - 16);
    panel.style.width = w + "px";
    var h = panel.offsetHeight;
    var x = 16,
      y = 16;
    if (btn) {
      var r = btn.getBoundingClientRect();
      if (r.top - h - 8 >= 8) y = r.top - h - 8;
      else y = r.bottom + 8;
      x = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
      y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8));
    }
    panel.style.left = x + "px";
    panel.style.top = y + "px";
  }
  function inCall() {
    return rtcState() === "CONNECTED";
  }
  function killSwitch() {
    return localStorage.getItem(KILL_KEY) === "off";
  }
  function ensureButton() {
    if (btnEl && !document.body.contains(btnEl)) btnEl = null; // a re-render detached the button; fall through to re-inject
    var hasClips = hasClipsFor(serverId());
    if (btnEl) {
      if (!inCall() || killSwitch() || !hasClips) {
        if (panelOpen) closePanel();
        if (btnEl.parentNode) btnEl.parentNode.removeChild(btnEl);
        btnEl = null;
      }
    }
    if (btnEl) return;
    if (!inCall() || killSwitch() || !hasClips) return;
    var ref = null;
    var icons = document.querySelectorAll(".material-symbols-outlined");
    for (var i = 0; i < icons.length; i++) {
      if (icons[i].textContent.trim() === "call_end") {
        ref = icons[i].closest("button");
        break;
      }
    }
    if (!ref || !ref.parentNode) return;
    var button = document.createElement("button");
    button.id = "stoat-soundboard-btn";
    if (ref.className) button.className = ref.className;
    var span = document.createElement("span");
    span.className = "material-symbols-outlined";
    span.textContent = "music_note";
    button.appendChild(span);
    button.title = "Soundboard";
    button.setAttribute("aria-label", "Soundboard");
    button.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
    ref.parentNode.insertBefore(button, ref);
    btnEl = button;
    if (panelOpen) positionPanel();
  }
  function syncPanel() {
    renderVolume();
    renderStatus();
    renderList();
    if (panelOpen && rtcState() !== "CONNECTED") closePanel();
  }
  function tileClip(clip: any) {
    var tile = document.createElement("div");
    tile.className =
      "sb-tile" +
      (playing && playing.clip === clip ? " playing" : "") +
      (preview && preview.clip === clip ? " previewing" : "");
    tile.setAttribute("data-stoat-soundboard-clip", clip.id);
    var body = document.createElement("div");
    body.className = "sb-tile-body";
    body.setAttribute("role", "button");
    body.setAttribute("tabindex", "0");
    body.setAttribute("aria-label", "Preview " + clip.label);
    body.addEventListener("click", function () {
      previewPlay(clip);
    });
    body.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        previewPlay(clip);
      }
    });
    var name = document.createElement("div");
    name.className = "sb-tile-name";
    var em = document.createElement("span");
    em.className = "sb-emoji";
    em.textContent = clip.emoji || SB_GLYPH;
    var lbl = document.createElement("span");
    lbl.className = "sb-tile-label";
    lbl.textContent = clip.label;
    name.appendChild(em);
    name.appendChild(lbl);
    body.appendChild(name);
    var meta = document.createElement("span");
    meta.className = "sb-tile-meta";
    if (clip.playable && clip.duration != null)
      meta.textContent = clip.duration.toFixed(1) + "s";
    else if (clip.error) meta.textContent = clip.error;
    body.appendChild(meta);
    var actions = document.createElement("div");
    actions.className = "sb-tile-actions";
    var prev = document.createElement("button");
    prev.type = "button";
    prev.setAttribute("data-stoat-soundboard-preview", "");
    prev.textContent = "Preview";
    prev.setAttribute("aria-label", "Preview " + clip.label);
    if (!clip.playable) prev.disabled = true;
    prev.addEventListener("click", function () {
      previewPlay(clip);
    });
    var pb = document.createElement("button");
    pb.type = "button";
    pb.setAttribute("data-stoat-soundboard-play", "");
    pb.textContent = "Play";
    pb.setAttribute("aria-label", "Play in call");
    if (!clip.playable) pb.disabled = true;
    pb.addEventListener("click", function () {
      play(clip);
    });
    actions.appendChild(prev);
    actions.appendChild(pb);
    tile.appendChild(body);
    tile.appendChild(actions);
    return tile;
  }
  function listSigOf() {
    var pid = preview && preview.clip ? preview.clip.id : "";
    var plid = playing && playing.clip ? playing.clip.id : "";
    return [searchQ, serverId(), pid, plid, freqSeq, freqCollapsed()]
      .concat(
        clips.map(function (c: any) {
          return [
            c.id,
            c.label,
            c.emoji,
            c.playable,
            c.error,
            c.trim ? c.trim.start + "-" + c.trim.end : "",
            c.duration,
          ].join("~");
        }),
      )
      .join("|");
  }
  function renderList() {
    if (!listEl) return;
    var sig = listSigOf();
    if (sig === listSig) return;
    listSig = sig;
    listEl.textContent = "";
    if (!serverId()) {
      var hint0 = document.createElement("div");
      hint0.className = "sb-hint";
      hint0.textContent = "No server selected";
      listEl.appendChild(hint0);
      return;
    }
    if (!clips.length) {
      var hint1 = document.createElement("div");
      hint1.className = "sb-hint";
      hint1.textContent = "No audio clips yet";
      listEl.appendChild(hint1);
      return;
    }
    var shown = clips.filter(function (c: any) {
      return (
        !searchQ ||
        c.label.toLowerCase().indexOf(searchQ) >= 0 ||
        (c.emoji && c.emoji.toLowerCase().indexOf(searchQ) >= 0)
      );
    });
    if (!shown.length) {
      var hint2 = document.createElement("div");
      hint2.className = "sb-hint";
      hint2.textContent = "No clips match " + searchQ;
      listEl.appendChild(hint2);
      return;
    }
    var freq = frequentClips();
    var freqShown = freq.filter(function (f) {
      return shown.indexOf(f.clip) >= 0;
    });
    if (freqShown.length) {
      var sec = document.createElement("div");
      sec.setAttribute("data-stoat-sb-frequent", "");
      var collapsed = freqCollapsed();
      var shead = document.createElement("button");
      shead.type = "button";
      shead.className = "sb-section sb-freq-toggle";
      shead.setAttribute("data-stoat-sb-freq-toggle", "");
      shead.setAttribute("aria-expanded", collapsed ? "false" : "true");
      shead.setAttribute("aria-controls", "stoat-soundboard-freq-grid");
      shead.textContent = "Frequently Used";
      shead.addEventListener("click", freqToggle);
      sec.appendChild(shead);
      if (!collapsed) {
        var fgrid = document.createElement("div");
        fgrid.id = "stoat-soundboard-freq-grid";
        fgrid.className = "sb-grid";
        for (var i = 0; i < freqShown.length; i++)
          fgrid.appendChild(tileClip(freqShown[i].clip));
        sec.appendChild(fgrid);
      }
      listEl.appendChild(sec);
    }
    var sec2 = document.createElement("div");
    sec2.className = "sb-section";
    sec2.textContent = "Server Sounds";
    var grid = document.createElement("div");
    grid.className = "sb-grid";
    for (var j = 0; j < shown.length; j++) grid.appendChild(tileClip(shown[j]));
    listEl.appendChild(sec2);
    listEl.appendChild(grid);
  }
  function renderVolume() {
    if (volEl && !dragging) volEl.value = String(Math.round(sbVolume() * 100));
    if (volVal) volVal.textContent = Math.round(sbVolume() * 100) + "%";
    if (muteEl) muteEl.checked = sbMuted();
  }
  function renderStatus() {
    if (statusEl) statusEl.textContent = status();
  }
  function render() {
    renderList();
    renderVolume();
    renderStatus();
    renderSbCard();
    positionPanel();
    if (addEl) addEl.style.display = win.__stoatSbRights ? "" : "none";
  }

  function buildSbRow(after: any) {
    var row = document.createElement("div");
    row.id = "stoat-soundboard-tab";
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-selected", "false");
    row.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;cursor:pointer;user-select:none;";
    var icon = document.createElement("span");
    icon.className = "material-symbols-outlined";
    icon.textContent = "music_note";
    var lbl = document.createElement("span");
    lbl.textContent = "Soundboard";
    row.appendChild(icon);
    row.appendChild(lbl);
    row.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      sbRowToggle();
    });
    row.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        sbRowToggle();
      }
    });
    try {
      after.parentNode.insertBefore(row, after.nextSibling);
    } catch (_) {
      /* ignore */
    }
  }
  function hideSbSiblings(cont: any) {
    var kids = Array.prototype.slice.call(cont.children);
    for (var i = 0; i < kids.length; i++) {
      if (kids[i] === sbSec.card) continue;
      kids[i].style.display = "none";
      kids[i].setAttribute("data-stoat-sb", "hidden");
    }
  }
  function unhideSbSiblings(cont: any) {
    var kids = Array.prototype.slice.call(cont.children);
    for (var i = 0; i < kids.length; i++) {
      if (
        kids[i].getAttribute &&
        kids[i].getAttribute("data-stoat-sb") === "hidden"
      ) {
        kids[i].style.display = "";
        kids[i].removeAttribute("data-stoat-sb");
      }
    }
  }
  function buildSbCard() {
    var card = document.createElement("div");
    card.id = "stoat-soundboard-settings";
    var head = document.createElement("div");
    head.className = "sb-set-head";
    var title = document.createElement("span");
    title.textContent = "Soundboard clips";
    sbSec.count = document.createElement("span");
    sbSec.count.className = "sb-set-count";
    head.appendChild(title);
    head.appendChild(sbSec.count);
    sbSec.list = document.createElement("div");
    sbSec.list.id = "stoat-soundboard-settings-list";
    var add = document.createElement("label");
    add.className = "sb-set-add";
    add.textContent = "Upload Sound";
    var fi = document.createElement("input");
    fi.type = "file";
    fi.accept = "audio/*";
    fi.addEventListener("change", function () {
      if (fi.files && fi.files[0]) {
        var f = fi.files[0];
        fi.value = "";
        upload(f);
      }
    });
    add.appendChild(fi);
    card.appendChild(head);
    card.appendChild(sbSec.list);
    card.appendChild(add);
    sbSec.card = card;
    ensureStyle();
  }
  function renderSbCard() {
    if (!sbSec.card) return;
    var n = sbRegistry ? sbRegistry.length : clips.length;
    if (sbSec.count)
      sbSec.count.textContent = n + " used · " + (SB_MAX - n) + " available";
    var sig = clips
      .map(function (c: any) {
        return [
          c.id,
          c.label,
          c.emoji,
          c.volume,
          c.by,
          c.playable,
          c.error,
          c.trim ? c.trim.start + "-" + c.trim.end : "",
          c.duration,
        ].join("~");
      })
      .join("|");
    if (sig === sbSec.sig) return;
    sbSec.sig = sig;
    var list = sbSec.list;
    list.textContent = "";
    if (!clips.length) {
      var hint = document.createElement("div");
      hint.className = "sb-hint";
      hint.textContent = serverId()
        ? "No audio clips yet"
        : "No server selected";
      list.appendChild(hint);
      return;
    }
    var table = document.createElement("table");
    table.className = "sb-set-table";
    var thead = document.createElement("thead");
    var hrow = document.createElement("tr");
    ["Emoji", "Name", "Uploaded by", ""].forEach(function (t) {
      var th = document.createElement("th");
      th.textContent = t;
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    clips.forEach(function (clip: any) {
      var tr = document.createElement("tr");
      tr.setAttribute("data-stoat-sb-clip", clip.id);
      tr.draggable = true;
      var tdE = document.createElement("td");
      var em = document.createElement("span");
      em.className = "sb-set-emoji";
      em.textContent = clip.emoji || SB_GLYPH;
      tdE.appendChild(em);
      var tdN = document.createElement("td");
      var nm = document.createElement("span");
      nm.className = "sb-set-name";
      nm.textContent = clip.label;
      nm.title = clip.label;
      nm.setAttribute("aria-label", clip.label);
      tdN.appendChild(nm);
      var tdB = document.createElement("td");
      var by = document.createElement("span");
      by.className = "sb-set-by";
      by.textContent = byLabelOf(clip.by);
      by.title = byTitleOf(clip.by);
      tdB.appendChild(by);
      var tdA = document.createElement("td");
      var acts = document.createElement("div");
      acts.className = "sb-set-actions";
      var eb = document.createElement("button");
      eb.type = "button";
      eb.className = "sb-set-edit";
      eb.textContent = "Edit";
      eb.addEventListener("click", function () {
        openClipEditor(clip);
      });
      var pb = document.createElement("button");
      pb.type = "button";
      pb.className = "sb-set-play";
      pb.textContent = "Preview";
      pb.setAttribute("aria-label", "Preview locally");
      pb.addEventListener("click", function () {
        previewPlay(clip);
      });
      var db = document.createElement("button");
      db.type = "button";
      db.className = "sb-set-remove";
      db.textContent = "Remove";
      db.addEventListener("click", function () {
        sbRemove(clip.id)
          .then(function () {
            status("Removed");
          })
          .catch(function () {
            status("Remove failed");
          });
      });
      acts.appendChild(eb);
      acts.appendChild(pb);
      acts.appendChild(db);
      tdA.appendChild(acts);
      tr.appendChild(tdE);
      tr.appendChild(tdN);
      tr.appendChild(tdB);
      tr.appendChild(tdA);
      tr.addEventListener("dragstart", function (e) {
        sbDragAid = clip.id;
        try {
          e.dataTransfer?.setData("text/plain", clip.id);
        } catch (_) {
          /* ignore */
        }
        tr.classList.add("dragging");
      });
      tr.addEventListener("dragend", function () {
        sbDragAid = null;
        tr.classList.remove("dragging");
      });
      tr.addEventListener("dragover", function (e) {
        e.preventDefault();
      });
      tr.addEventListener("drop", function (e) {
        e.preventDefault();
        if (!sbDragAid || sbDragAid === clip.id) return;
        var listed: any = [];
        clips.forEach(function (c: any) {
          listed.push(c.id);
        });
        var from = listed.indexOf(sbDragAid),
          to = listed.indexOf(clip.id);
        if (from < 0 || to < 0) return;
        listed.splice(from, 1);
        listed.splice(to, 0, sbDragAid);
        sbDragAid = null;
        sbOrder(listed);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    list.appendChild(table);
  }
  function openClipEditor(clip: any) {
    var old = document.getElementById("stoat-soundboard-editor");
    if (old) {
      if (sbEditorScratch && preview && preview.clip === sbEditorScratch)
        previewStop();
      if (old.parentNode) old.parentNode.removeChild(old);
    }
    var box = document.createElement("div");
    box.id = "stoat-soundboard-editor";
    box.style.cssText =
      "position:fixed;z-index:2147483001;left:50%;top:50%;transform:translate(-50%,-50%);" +
      "width:300px;max-width:calc(100vw - 16px);box-sizing:border-box;border-radius:12px;padding:12px;" +
      "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);" +
      "border:1px solid var(--md-sys-color-outline,#938f99);font:inherit;";
    var inputCss =
      "width:100%;box-sizing:border-box;padding:4px 6px;border-radius:6px;" +
      "border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;";
    function field(labelText: any, input: any) {
      var f = document.createElement("label");
      f.style.cssText = "display:block;margin-top:6px;";
      var s = document.createElement("span");
      s.textContent = labelText;
      s.style.cssText =
        "display:block;color:var(--md-sys-color-outline,#938f99);";
      f.appendChild(s);
      f.appendChild(input);
      return f;
    }
    var labelEl = document.createElement("input");
    labelEl.id = "stoat-soundboard-editor-label";
    labelEl.type = "text";
    labelEl.value = clip.label;
    labelEl.style.cssText = inputCss;
    var emojiEl = document.createElement("input");
    emojiEl.id = "stoat-soundboard-editor-emoji";
    emojiEl.type = "text";
    emojiEl.value = clip.emoji || "";
    emojiEl.style.cssText = inputCss;
    var volumeEl = document.createElement("input");
    volumeEl.id = "stoat-soundboard-editor-volume";
    volumeEl.type = "range";
    volumeEl.min = "0";
    volumeEl.max = "2";
    volumeEl.step = "0.1";
    volumeEl.value = String(clip.volume != null ? clip.volume : 1);
    volumeEl.style.cssText = inputCss;
    var trimS = document.createElement("input");
    trimS.id = "stoat-soundboard-editor-trim-start";
    trimS.type = "number";
    trimS.step = "0.1";
    trimS.min = "0";
    trimS.style.cssText = inputCss;
    var trimE = document.createElement("input");
    trimE.id = "stoat-soundboard-editor-trim-end";
    trimE.type = "number";
    trimE.step = "0.1";
    trimE.min = "0";
    trimE.style.cssText = inputCss;
    if (clip.trim) {
      trimS.value = String(clip.trim.start);
      trimE.value = String(clip.trim.end);
    } else if (clip.duration != null) {
      trimS.value = "0";
      trimE.value = String(
        Math.round(Math.min(clip.duration, MAX_SECONDS) * 10) / 10,
      );
    }
    var pvScratch: any = null;
    var waveCv = document.createElement("canvas");
    waveCv.className = "sb-edit-wave";
    waveCv.width = 276;
    waveCv.height = 56;
    function drawWave() {
      var c = waveCv.getContext("2d") as any;
      var W = waveCv.width,
        H = waveCv.height;
      c.fillStyle = "rgba(147,143,153,.15)";
      c.fillRect(0, 0, W, H);
      if (clip.buffer) {
        var ch = clip.buffer.getChannelData(0);
        var n = 48;
        var per = Math.max(1, Math.floor(ch.length / n));
        c.fillStyle = "rgba(208,188,255,.85)";
        for (var i = 0; i < n; i++) {
          var peak = 0;
          for (var j = 0; j < per; j++) {
            var v = Math.abs(ch[i * per + j] || 0);
            if (v > peak) peak = v;
          }
          var h = Math.max(1, Math.round(peak * (H - 6)));
          c.fillRect(
            Math.round(i * (W / n)) + 1,
            Math.round((H - h) / 2),
            Math.max(1, Math.round(W / n) - 2),
            h,
          );
        }
      }
      var dur = clip.duration;
      if (dur != null && dur > 0) {
        var s0 = parseFloat(trimS.value);
        var s1 = parseFloat(trimE.value);
        if (!isFinite(s0) || s0 < 0) s0 = clip.trim ? clip.trim.start : 0;
        if (!isFinite(s1) || s1 <= s0)
          s1 = clip.trim ? clip.trim.end : Math.min(dur, MAX_SECONDS);
        if (s1 > dur) s1 = dur;
        var x0 = Math.min(1, Math.max(0, s0 / dur)) * W;
        var x1 = Math.min(1, Math.max(0, s1 / dur)) * W;
        c.fillStyle = "rgba(28,27,31,.6)";
        if (x0 > 0) c.fillRect(0, 0, x0, H);
        if (x1 < W) c.fillRect(x1, 0, W - x1, H);
        c.fillStyle = "rgba(208,188,255,.9)";
        c.fillRect(Math.round(x0), 0, 1, H);
        c.fillRect(Math.round(x1), 0, 1, H);
      }
    }
    trimS.addEventListener("input", drawWave);
    trimE.addEventListener("input", drawWave);
    volumeEl.addEventListener("input", function () {
      var vol = parseFloat(volumeEl.value);
      if (isFinite(vol)) vol = Math.min(2, Math.max(0, vol));
      if (
        preview &&
        (preview.clip === clip || preview.clip === pvScratch) &&
        preview.gain
      ) {
        preview.vol = vol;
        try {
          preview.gain.gain.value = previewBase(preview.clip) * vol;
        } catch (_) {
          /* ignore */
        }
      }
    });
    var msg = document.createElement("div");
    msg.id = "stoat-soundboard-editor-msg";
    msg.style.cssText =
      "min-height:14px;color:var(--md-sys-color-outline,#938f99);";
    var btnCss =
      "padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;cursor:pointer;";
    var save = document.createElement("button");
    save.id = "stoat-soundboard-editor-save";
    save.type = "button";
    save.textContent = "Save";
    save.style.cssText = btnCss;
    var cancel = document.createElement("button");
    cancel.id = "stoat-soundboard-editor-cancel";
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.style.cssText = btnCss;
    var pvBtn = document.createElement("button");
    pvBtn.id = "stoat-soundboard-editor-preview";
    pvBtn.type = "button";
    pvBtn.textContent = "Preview";
    pvBtn.style.cssText = btnCss + "display:block;width:100%;margin-top:6px;";
    pvBtn.addEventListener("click", function () {
      var tr = null;
      var sv = parseFloat(trimS.value),
        ev = parseFloat(trimE.value);
      if (
        isFinite(sv) &&
        isFinite(ev) &&
        sv >= 0 &&
        sv < ev &&
        ev - sv <= MAX_SECONDS + 0.05 &&
        (clip.duration == null || ev <= clip.duration + 0.05)
      )
        tr = { start: sv, end: ev };
      var vol = parseFloat(volumeEl.value);
      if (!isFinite(vol)) vol = 1;
      vol = Math.min(2, Math.max(0, vol));
      var lbl = String(labelEl.value || "").trim() || clip.label;
      var emj = String(emojiEl.value || "").trim();
      pvScratch = {
        id: clip.id + ":editor",
        buffer: clip.buffer,
        duration: clip.duration,
        trim: tr,
        volume: vol,
        label: lbl,
        emoji: emj || null,
        previewOnly: true,
        serverId: serverId(),
      };
      sbEditorScratch = pvScratch;
      previewPlay(pvScratch);
    });
    var btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:6px;margin-top:8px;";
    btns.appendChild(save);
    btns.appendChild(cancel);
    var trimWrap = document.createElement("div");
    trimWrap.style.cssText = "display:block;margin-top:6px;";
    var trimLbl = document.createElement("span");
    trimLbl.textContent = "Trim (s)";
    trimLbl.style.cssText =
      "display:block;color:var(--md-sys-color-outline,#938f99);";
    var trimRow = document.createElement("div");
    trimRow.style.cssText = "display:flex;align-items:center;gap:6px;";
    trimRow.appendChild(trimS);
    trimRow.appendChild(trimE);
    trimWrap.appendChild(trimLbl);
    trimWrap.appendChild(trimRow);
    box.appendChild(waveCv);
    box.appendChild(pvBtn);
    box.appendChild(field("Sound Name", labelEl));
    box.appendChild(field("Unicode Related Emoji", emojiEl));
    box.appendChild(field("Sound Volume", volumeEl));
    box.appendChild(trimWrap);
    box.appendChild(msg);
    box.appendChild(btns);
    document.body.appendChild(box);
    drawWave();
    function done() {
      sbEditorScratch = null;
      previewStop();
      if (box.parentNode) box.parentNode.removeChild(box);
    }
    cancel.addEventListener("click", done);
    save.addEventListener("click", function () {
      var v = String(labelEl.value || "").trim();
      if (!v) {
        msg.textContent = "Name must not be empty";
        return;
      }
      if (v.length > SB_LABEL_MAX) v = v.slice(0, SB_LABEL_MAX);
      var e2 = String(emojiEl.value || "");
      if (Array.from(e2).length > 8) {
        msg.textContent = "Emoji is longer than 8 characters";
        return;
      }
      var vol = parseFloat(volumeEl.value);
      if (!(vol >= 0) || vol > 2) {
        msg.textContent = "Volume must be between 0 and 2";
        return;
      }
      var sv = trimS.value.trim(),
        ev = trimE.value.trim();
      var tr = null;
      if (sv || ev) {
        var s = parseFloat(sv),
          e = parseFloat(ev);
        if (!(s >= 0)) {
          msg.textContent = "Start must be 0 or more";
          return;
        }
        if (!(s < e)) {
          msg.textContent = "End must be after start";
          return;
        }
        if (e - s > MAX_SECONDS + 0.05) {
          msg.textContent = "Region is longer than 30 s";
          return;
        }
        if (clip.duration != null && e > clip.duration + 0.05) {
          msg.textContent = "End is past the end of the clip";
          return;
        }
        tr = { start: s, end: e };
      }
      sbPatch(clip.id, { label: v, emoji: e2 || null, volume: vol, trim: tr })
        .then(function () {
          done();
          status("Clip saved");
          refresh();
        })
        .catch(function () {
          msg.textContent = "Save failed";
          status("Save failed");
        });
    });
  }
  function openSbSection() {
    var cont = document.querySelector(".settings_cont");
    if (!cont) return;
    sbSec.open = true;
    sbSec.nav = sbNavSel();
    if (!sbSec.card) buildSbCard();
    if (!cont.contains(sbSec.card)) cont.appendChild(sbSec.card);
    hideSbSiblings(cont);
    var row = document.getElementById("stoat-soundboard-tab");
    if (row) row.classList.add("on");
    refresh();
    renderSbCard();
  }
  function closeSbSection() {
    previewStop();
    sbSec.open = false;
    var cont = document.querySelector(".settings_cont");
    if (cont) {
      if (sbSec.card && cont.contains(sbSec.card)) cont.removeChild(sbSec.card);
      unhideSbSiblings(cont);
    }
    var row = document.getElementById("stoat-soundboard-tab");
    if (row) row.classList.remove("on");
  }
  function sbNavSel() {
    var side = document.querySelector(".settings_sidebar");
    if (!side) return "";
    var items = side.querySelectorAll("[aria-selected]");
    for (var i = 0; i < items.length; i++) {
      var sel = items[i].getAttribute("aria-selected");
      if (sel && sel !== "false")
        return String(items[i].textContent || "").trim();
    }
    return "";
  }
  function sbSectionSync() {
    var side = document.querySelector(".settings_sidebar");
    var cont = document.querySelector(".settings_cont");
    win.__stoatSbRights = sbResolveRights();
    var rights = !!win.__stoatSbRights;
    var emojis = null;
    if (side) {
      var items = side.querySelectorAll("[aria-selected]");
      for (var i = 0; i < items.length; i++) {
        var t = (items[i].textContent || "").toLowerCase();
        if (t.indexOf("emoji") >= 0) {
          emojis = items[i];
          break;
        }
      }
    }
    var row = document.getElementById("stoat-soundboard-tab");
    if (!rights) {
      if (sbSec.open) closeSbSection();
      if (row && row.parentNode) row.parentNode.removeChild(row);
    } else if (emojis) {
      if (!row) buildSbRow(emojis);
      else if (row.parentNode !== emojis.parentNode) {
        // Move only when the row sits in the wrong container. Re-inserting on adjacency
        // instead would detach + re-attach the row on almost every sync whenever Solid
        // adds a sibling after Emojis — Playwright then never sees a stable element.
        try {
          emojis.parentNode?.insertBefore(row, emojis.nextSibling);
        } catch (_) {
          /* ignore */
        }
      }
    } else if (!sbSec.open && row && row.parentNode) {
      row.parentNode.removeChild(row);
    }
    if (!cont) {
      if (sbSec.open) closeSbSection();
      return;
    }
    if (sbSec.open) {
      if (!sbSec.card || !cont.contains(sbSec.card)) {
        if (!sbSec.card) buildSbCard();
        cont.appendChild(sbSec.card);
        hideSbSiblings(cont);
      }
      var nav = sbNavSel();
      if (nav && sbSec.nav && nav !== sbSec.nav) closeSbSection();
      sbSec.nav = nav;
    } else if (sbSec.card && cont.contains(sbSec.card)) {
      closeSbSection();
    }
  }

  document.addEventListener(
    "click",
    function (e) {
      if (sbDialogOpen) return;
      if (!panelOpen) return;
      var t: any = e.target;
      if (panel && panel.contains(t)) return;
      if (btnEl && btnEl.contains(t)) return;
      var ed = document.getElementById("stoat-soundboard-editor");
      if (ed && t && ed.contains(t)) return;
      var confirmBox = document.getElementById("stoat-soundboard-confirm");
      var trimBox = document.getElementById("stoat-soundboard-trim");
      if (confirmBox && confirmBox.contains(t)) return;
      if (trimBox && trimBox.contains(t)) return;
      closePanel();
    },
    true,
  );
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && panelOpen) closePanel();
  });
  document.addEventListener(
    "click",
    function (e) {
      if (sbDialogOpen) return;
      var t: any = e.target;
      var row = document.getElementById("stoat-soundboard-tab");
      if (row && t && row.contains(t)) return; // the row's own click handler toggles; don't toggle twice
      if (!sbSec.open) return;
      if (sbSec.card && t && sbSec.card.contains(t)) return;
      var ed2 = document.getElementById("stoat-soundboard-editor");
      if (ed2 && t && ed2.contains(t)) return;
      var confirmBox2 = document.getElementById("stoat-soundboard-confirm");
      var trimBox2 = document.getElementById("stoat-soundboard-trim");
      if (confirmBox2 && confirmBox2.contains(t)) return;
      if (trimBox2 && trimBox2.contains(t)) return;
      closeSbSection();
    },
    true,
  );
  function sbRowToggle() {
    if (sbSec.open) closeSbSection();
    else openSbSection();
  }
  function pushText(payload: any) {
    if (typeof payload === "string") return payload;
    var bytes = null;
    if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
    else if (payload && typeof payload.length === "number") bytes = payload;
    else if (payload && payload.buffer instanceof ArrayBuffer) {
      try {
        bytes = new Uint8Array(
          payload.buffer,
          payload.byteOffset || 0,
          payload.byteLength || undefined,
        );
      } catch (_) {
        /* ignore */
      }
    }
    if (!bytes) return "";
    if (typeof TextDecoder !== "undefined") {
      try {
        return new TextDecoder().decode(bytes);
      } catch (_) {
        /* ignore */
      }
    }
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    try {
      return decodeURIComponent(escape(out));
    } catch (_) {
      return out;
    }
  }
  function onSoundboardData(payload: any) {
    try {
      var msg = JSON.parse(pushText(payload) || "null");
      if (!msg || msg.__stoat !== "soundboard-changed") return;
      if (String(msg.server) !== String(serverId())) return;
      if (pushRefreshTimer) return; // debounce bursts into one refresh
      pushRefreshTimer = setTimeout(function () {
        pushRefreshTimer = null;
        try {
          refresh();
          ensureButton();
        } catch (_) {
          /* ignore */
        }
      }, 120);
    } catch (_) {
      /* ignore */
    }
  }
  function ensurePushListener() {
    var room = null;
    try {
      room =
        win.__stoatRtc && win.__stoatRtc.room ? win.__stoatRtc.room() : null;
    } catch (_) {
      /* ignore */
    }
    if (!room || room === pushRoom) return;
    if (typeof room.on !== "function") return;
    try {
      if (pushRoom && typeof pushRoom.off === "function") {
        try {
          pushRoom.off("dataReceived", onSoundboardData);
        } catch (_) {
          /* ignore */
        }
      }
      room.on("dataReceived", onSoundboardData);
      pushRoom = room;
    } catch (_) {
      /* ignore */
    }
  }
  function scheduleEnsureButton() {
    if (ensureScheduled) return;
    ensureScheduled = true;
    var run = function () {
      ensureScheduled = false;
      try {
        ensureButton();
        ensurePushListener();
      } catch (_) {
        /* ignore */
      }
      // The settings row rides this hook too: mounting the settings sidebar fires the
      // observer above, so sbSectionSync() lands the row in the sidebar's first paint
      // instead of a second later on the 1 s interval near the tail.
      try {
        sbSectionSync();
      } catch (_) {
        /* ignore */
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  try {
    if (typeof MutationObserver !== "undefined") {
      var moRoot = document.body || document.documentElement;
      if (moRoot)
        new MutationObserver(scheduleEnsureButton).observe(moRoot, {
          childList: true,
          subtree: true,
        });
    }
  } catch (_) {
    /* ignore */
  }
  window.addEventListener("pagehide", function () {
    stopPlayback();
    previewStop();
  });
  window.addEventListener("resize", function () {
    try {
      positionPanel();
    } catch (_) {
      /* ignore */
    }
    requestAnimationFrame(function () {
      try {
        positionPanel();
      } catch (_) {
        /* ignore */
      }
    });
  });
  window.addEventListener(
    "scroll",
    function () {
      try {
        positionPanel();
      } catch (_) {
        /* ignore */
      }
    },
    true,
  );
  wasInCall = inCall();
  setInterval(function () {
    try {
      var ctxChanged = syncServerContext();
      win.__stoatSbRights = sbResolveRights();
      if (ctxChanged) refresh();
      if (inCall() && Date.now() - lastRefreshAt > 45000) refresh();
      ensureButton();
      ensurePushListener();
      syncPanel();
      applyGain();
      if (panelOpen) positionPanel();
    } catch (_) {
      /* ignore */
    }
  }, 500);
  // Fast button/listener tick: with a warm cache the button joins the call bar
  // as soon as it renders instead of waiting for the registry GET; the mutation
  // observer above also fires it on the DOM change that creates the call bar.
  setInterval(function () {
    try {
      var nowInCall = inCall();
      if (nowInCall && !wasInCall) refresh();
      wasInCall = nowInCall;
      ensureButton();
      ensurePushListener();
    } catch (_) {
      /* ignore */
    }
  }, 100);
  setInterval(function () {
    try {
      sbSectionSync();
    } catch (_) {
      /* ignore */
    }
  }, 1000);
  ensureButton();
  ensurePushListener();
  win.__stoatSbRights = sbResolveRights();
  try {
    if (serverId()) refresh();
  } catch (_) {
    /* ignore */
  }

  win.__stoatSoundboard = {
    isTrack: isTrack,
    volumeFor: volumeFor,
    mutedFor: mutedFor,
    serverId: serverId,
    currentServerId: currentServerId,
    refresh: refresh,
    clips: function () {
      return clips;
    },
    play: play,
    stop: stopPlayback,
    upload: upload,
    openPanel: openPanel,
    closePanel: closePanel,
    status: status,
    registry: function () {
      return sbRegistry;
    },
    preview: previewPlay,
    previewState: function () {
      return preview;
    },
    rights: sbResolveRights,
    patch: sbPatch,
    setTrim: sbSetTrim,
    remove: sbRemove,
    order: sbOrder,
    openSettings: openSbSection,
    closeSettings: closeSbSection,
    settingsOpen: function () {
      return sbSec.open;
    },
  };
}

if (typeof window !== "undefined") installStoatSoundboard();
