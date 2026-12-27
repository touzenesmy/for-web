/**
 * Soundboard panel UI, ported from the patch-web `patch-soundboard.js` bundle
 * patch: the call-bar button, the floating panel, the clip grid and its search
 * box, the upload row, the volume/mute controls and the status line. The engine
 * (see `soundboardEngine.ts`) owns the clip state and the Web Audio graph; this
 * module owns the DOM the patch built inside its single IIFE.
 *
 * Deviations from the patch:
 *   - the patch's UI state lived in module closures; this is a factory, so one
 *     mount is one instance and `dispose()` unwinds exactly that instance
 *   - the patch's 500 ms sync loop, its 100 ms button tick and its
 *     `MutationObserver` are the installer's; the panel subscribes to
 *     `engine.subscribe` instead and takes an optional `intervalMs` when the
 *     installer wants polling instead of notifications
 *   - `renderSbCard()` belongs to the settings slice, so `render()` ends in an
 *     `onRender` hook; the panel keeps its own upload label and hides it when the
 *     user may not customise, reading `deps.rights` or falling back to `engine.rights()`
 *   - the patch read the live voice store off `window.__stoatVoiceStore`; the panel
 *     writes `soundboardVolume`/`soundboardMuted` through a `store` dep instead
 *   - a tile's `playing` class reads the engine's live playing clip, and
 *     `deps.playingClip` overrides it when the installer knows better
 *   - the patch kept one CSS string shared with the settings card; this keeps the
 *     panel-scoped rules and the visually hidden file input, and the settings slice
 *     adds its own rules
 */

import { SB_GLYPH } from "./soundboardCore";
import type {
  SoundboardClip,
  SoundboardEngine,
  SoundboardUploadFile,
  SoundboardVoiceStore,
} from "./soundboardEngine";

/** The style element the panel puts in `document.head`, kept across re-mounts */
export const STYLE_ID = "stoat-soundboard-style";

/** Everything the installer can hand the panel */
export interface SoundboardPanelDeps {
  /** The live voice store, for `soundboardVolume`/`soundboardMuted` writes */
  store?: () => SoundboardVoiceStore | null | undefined;
  /** Upload one file; defaults to `engine.upload` */
  uploadFile?: (file: SoundboardUploadFile) => unknown;
  /** A dialog is up, so an outside click must not close the panel */
  isDialogOpen?: () => boolean;
  /** The clip published in the call, when something outside the panel knows */
  playingClip?: () => SoundboardClip | null | undefined;
  /** Whether the user may upload; defaults to `engine.rights()` */
  rights?: () => boolean | null | undefined;
  /** Runs at the end of every `render()`; the settings slice refreshes its card */
  onRender?: () => void;
  /** Poll `syncPanel()` this often instead of only on engine notifications */
  intervalMs?: number;
  /** The glyph a clip without an emoji falls back to */
  glyph?: string;
}

/** The handle the installer drives */
export interface SoundboardPanel {
  /** Put the style element in `document.head`, once */
  ensureStyle(): void;
  /** Inject the call-bar button, or drop it when it must not be there */
  ensureButton(): void;
  /** Build the panel DOM; idempotent, called by `openPanel` */
  buildPanel(): void;
  openPanel(): void;
  closePanel(): void;
  togglePanel(): void;
  /** Re-place the panel against the call-bar button */
  positionPanel(): void;
  /** Volume, status and list, then close when the call is gone */
  syncPanel(): void;
  /** List, volume, status, position, then the `onRender` hook */
  render(): void;
  renderList(): void;
  renderVolume(): void;
  renderStatus(): void;
  /** Arm the listeners and the engine subscription (the factory does this) */
  start(): void;
  /** Unwind: listeners, subscription, interval, panel and button removed */
  dispose(): void;
  isOpen(): boolean;
  /** True while a dialog the panel does not own is up */
  setDialogsOpen(open: boolean): void;
  panel(): HTMLElement | null;
  button(): HTMLElement | null;
}

/** The panel-scoped CSS the patch wrote into the same style element */
const CSS = [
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
  "#stoat-soundboard-panel .sb-add input[type=file]{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;margin:0;padding:0;border:0;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;}",
].join("");

/** The rule that tells the panel half of the style element from the settings half */
const PANEL_MARKER = "#stoat-soundboard-panel{";

/** Swallow a rejected promise: the engine already reports through its status */
function swallow(p: unknown): void {
  if (p instanceof Promise) void p.catch(() => undefined);
}

/** Build the panel and wire it to the engine */
export function createSoundboardPanel(
  engine: SoundboardEngine,
  deps?: SoundboardPanelDeps,
): SoundboardPanel {
  const glyph = deps?.glyph ?? SB_GLYPH;

  let panel: HTMLElement | null = null;
  let listEl: HTMLElement | null = null;
  let volEl: HTMLInputElement | null = null;
  let volVal: HTMLElement | null = null;
  let muteEl: HTMLInputElement | null = null;
  let statusEl: HTMLElement | null = null;
  let btnEl: HTMLElement | null = null;
  let addEl: HTMLElement | null = null;

  let panelOpen = false;
  let dragging = false;
  let searchQ = "";
  let listSig = "";
  let dialogsOpen = false;
  let wired = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let unsubscribe: (() => void) | null = null;

  function store(): SoundboardVoiceStore | null | undefined {
    const read = deps?.store;
    return read ? read() : null;
  }

  /** Whether the user may upload: `deps.rights` wins over the engine */
  function canManage(): boolean {
    const read = deps?.rights;
    return read ? !!read() : engine.rights();
  }

  /** The clip published in the call: the injected reader wins over the engine */
  function playingClip(): SoundboardClip | null {
    const injected = deps?.playingClip?.();
    return injected ?? engine.playingClip();
  }

  function uploadFile(file: SoundboardUploadFile): void {
    const fn = deps?.uploadFile;
    swallow(fn ? fn(file) : engine.upload(file));
  }

  /**
   * The settings slice builds the settings card before the panel ever opens, so the
   * element may already exist holding only the settings rules: append the panel ones
   * unless their marker is there.
   */
  function ensureStyle(): void {
    const el = document.getElementById(STYLE_ID);
    if (!el) {
      const fresh = document.createElement("style");
      fresh.id = STYLE_ID;
      fresh.textContent = CSS;
      document.head.appendChild(fresh);
      return;
    }
    if ((el.textContent ?? "").indexOf(PANEL_MARKER) !== -1) return;
    el.textContent = (el.textContent ?? "") + CSS;
  }

  function buildPanel(): void {
    panel = document.createElement("div");
    panel.id = "stoat-soundboard-panel";

    const head = document.createElement("div");
    head.className = "sb-head";
    const title = document.createElement("span");
    title.className = "sb-title";
    title.textContent = "Soundboard";
    const refreshBtn = document.createElement("button");
    refreshBtn.id = "stoat-soundboard-refresh";
    refreshBtn.type = "button";
    refreshBtn.textContent = "Refresh";
    refreshBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      swallow(engine.refresh());
    });
    head.appendChild(title);
    head.appendChild(refreshBtn);

    const search = document.createElement("input");
    search.id = "stoat-soundboard-search";
    search.type = "search";
    search.placeholder = "Search clips";
    search.addEventListener("input", () => {
      searchQ = String(search.value || "")
        .trim()
        .toLowerCase();
      renderList();
    });

    listEl = document.createElement("div");
    listEl.id = "stoat-soundboard-list";

    const row = document.createElement("div");
    row.className = "sb-row";
    const addLabel = document.createElement("label");
    addLabel.className = "sb-add";
    addLabel.textContent = "Upload clip";
    addEl = addLabel;
    const fileInput = document.createElement("input");
    fileInput.id = "stoat-soundboard-upload";
    fileInput.type = "file";
    fileInput.accept = "audio/*";
    // value reset first: re-picking the same file after a cancel must fire change
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        const f = fileInput.files[0];
        fileInput.value = "";
        uploadFile(f);
      }
    });
    addLabel.appendChild(fileInput);

    const vol = document.createElement("input");
    vol.id = "stoat-soundboard-volume";
    vol.type = "range";
    vol.min = "0";
    vol.max = "200";
    vol.step = "5";
    vol.addEventListener("pointerdown", () => {
      dragging = true;
    });
    vol.addEventListener("pointerup", () => {
      dragging = false;
      renderVolume();
    });
    vol.addEventListener("input", () => {
      const st = store();
      if (st) st.soundboardVolume = Number(vol.value) / 100;
      engine.applyGain();
      renderVolume();
    });
    volEl = vol;

    volVal = document.createElement("span");
    volVal.id = "stoat-soundboard-volume-val";

    const mute = document.createElement("input");
    mute.id = "stoat-soundboard-mute";
    mute.type = "checkbox";
    mute.addEventListener("change", () => {
      const st = store();
      if (st) st.soundboardMuted = !!mute.checked;
      engine.applyGain();
    });
    muteEl = mute;

    row.appendChild(addLabel);
    row.appendChild(vol);
    row.appendChild(volVal);
    row.appendChild(mute);

    statusEl = document.createElement("div");
    statusEl.id = "stoat-soundboard-status";

    panel.appendChild(head);
    panel.appendChild(search);
    panel.appendChild(listEl);
    panel.appendChild(row);
    panel.appendChild(statusEl);
    document.body.appendChild(panel);
    if (addEl) addEl.style.display = canManage() ? "" : "none";
  }

  function openPanel(): void {
    ensureStyle();
    if (!panel) buildPanel();
    if (!panel) return;
    panel.style.display = "block";
    panelOpen = true;
    positionPanel();
    render();
    swallow(engine.refresh());
  }

  function closePanel(): void {
    panelOpen = false;
    engine.previewStop();
    if (panel) panel.style.display = "none";
  }

  function togglePanel(): void {
    if (panelOpen) closePanel();
    else openPanel();
  }

  function positionPanel(): void {
    if (!panel || !panelOpen) return;
    const btn = document.getElementById("stoat-soundboard-btn");
    const w = Math.min(620, window.innerWidth - 16);
    panel.style.width = w + "px";
    const h = panel.offsetHeight;
    let x = 16;
    let y = 16;
    if (btn) {
      const r = btn.getBoundingClientRect();
      if (r.top - h - 8 >= 8) y = r.top - h - 8;
      else y = r.bottom + 8;
      x = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
      y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8));
    }
    panel.style.left = x + "px";
    panel.style.top = y + "px";
  }

  function inCall(): boolean {
    return engine.rtcState() === "CONNECTED";
  }

  function ensureButton(): void {
    // a re-render detached the button; fall through to re-inject
    if (btnEl && !document.body.contains(btnEl)) btnEl = null;
    const hasClips = engine.hasClipsFor(engine.serverId() ?? "");
    if (btnEl) {
      if (!inCall() || engine.killSwitch() || !hasClips) {
        if (panelOpen) closePanel();
        if (btnEl.parentNode) btnEl.parentNode.removeChild(btnEl);
        btnEl = null;
      }
    }
    if (btnEl) return;
    if (!inCall() || engine.killSwitch() || !hasClips) return;
    let ref: Element | null = null;
    const icons = document.querySelectorAll(".material-symbols-outlined");
    for (let i = 0; i < icons.length; i++) {
      const text = icons[i].textContent;
      if (text && text.trim() === "call_end") {
        ref = icons[i].closest("button");
        break;
      }
    }
    if (!ref || !ref.parentNode) return;
    const button = document.createElement("button");
    button.id = "stoat-soundboard-btn";
    if (ref.className) button.className = ref.className;
    const span = document.createElement("span");
    span.className = "material-symbols-outlined";
    span.textContent = "music_note";
    button.appendChild(span);
    button.title = "Soundboard";
    button.setAttribute("aria-label", "Soundboard");
    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
    ref.parentNode.insertBefore(button, ref);
    btnEl = button;
    if (panelOpen) positionPanel();
  }

  function tileClip(clip: SoundboardClip): HTMLElement {
    const preview = engine.previewState();
    const nowPlaying = playingClip();
    const tile = document.createElement("div");
    tile.className =
      "sb-tile" +
      (nowPlaying && nowPlaying === clip ? " playing" : "") +
      (preview && preview.clip === clip ? " previewing" : "");
    tile.setAttribute("data-stoat-soundboard-clip", clip.id);

    const body = document.createElement("div");
    body.className = "sb-tile-body";
    body.setAttribute("role", "button");
    body.setAttribute("tabindex", "0");
    body.setAttribute("aria-label", "Preview " + clip.label);
    body.addEventListener("click", () => {
      engine.preview(clip);
    });
    body.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        engine.preview(clip);
      }
    });

    const name = document.createElement("div");
    name.className = "sb-tile-name";
    const em = document.createElement("span");
    em.className = "sb-emoji";
    em.textContent = clip.emoji || glyph;
    const lbl = document.createElement("span");
    lbl.className = "sb-tile-label";
    lbl.textContent = clip.label;
    name.appendChild(em);
    name.appendChild(lbl);
    body.appendChild(name);

    const meta = document.createElement("span");
    meta.className = "sb-tile-meta";
    if (clip.playable && clip.duration != null) {
      meta.textContent = clip.duration.toFixed(1) + "s";
    } else if (clip.error) {
      meta.textContent = clip.error;
    }
    body.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "sb-tile-actions";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.setAttribute("data-stoat-soundboard-preview", "");
    prev.textContent = "Preview";
    prev.setAttribute("aria-label", "Preview " + clip.label);
    if (!clip.playable) prev.disabled = true;
    prev.addEventListener("click", () => {
      engine.preview(clip);
    });
    const pb = document.createElement("button");
    pb.type = "button";
    pb.setAttribute("data-stoat-soundboard-play", "");
    pb.textContent = "Play";
    pb.setAttribute("aria-label", "Play in call");
    if (!clip.playable) pb.disabled = true;
    pb.addEventListener("click", () => {
      engine.play(clip);
    });
    actions.appendChild(prev);
    actions.appendChild(pb);

    tile.appendChild(body);
    tile.appendChild(actions);
    return tile;
  }

  function listSigOf(): string {
    const preview = engine.previewState();
    const pid = preview?.clip?.id ?? "";
    const nowPlaying = playingClip();
    const plid = nowPlaying ? nowPlaying.id : "";
    const freq = engine.frequentClips();
    const freqSig = freq
      .map((f) => f.clip.id + "~" + f.n + "~" + f.t)
      .join(",");
    return [
      searchQ,
      engine.serverId() ?? "",
      pid,
      plid,
      freqSig,
      String(engine.freqCollapsed()),
    ]
      .concat(
        engine
          .clips()
          .map((c) =>
            [
              c.id,
              c.label,
              c.emoji,
              c.playable,
              c.error,
              c.trim ? c.trim.start + "-" + c.trim.end : "",
              c.duration,
            ].join("~"),
          ),
      )
      .join("|");
  }

  function hint(text: string): HTMLElement {
    const el = document.createElement("div");
    el.className = "sb-hint";
    el.textContent = text;
    return el;
  }

  function renderList(): void {
    if (!listEl) return;
    const sig = listSigOf();
    if (sig === listSig) return;
    listSig = sig;
    listEl.textContent = "";

    if (!engine.serverId()) {
      listEl.appendChild(hint("No server selected"));
      return;
    }
    const clips = engine.clips();
    if (!clips.length) {
      listEl.appendChild(hint("No audio clips yet"));
      return;
    }
    const shown = clips.filter(
      (c) =>
        !searchQ ||
        c.label.toLowerCase().indexOf(searchQ) >= 0 ||
        !!(c.emoji && c.emoji.toLowerCase().indexOf(searchQ) >= 0),
    );
    if (!shown.length) {
      listEl.appendChild(hint("No clips match " + searchQ));
      return;
    }

    const freq = engine.frequentClips();
    const freqShown = freq.filter((f) => shown.indexOf(f.clip) >= 0);
    if (freqShown.length) {
      const sec = document.createElement("div");
      sec.setAttribute("data-stoat-sb-frequent", "");
      const collapsed = engine.freqCollapsed();
      const shead = document.createElement("button");
      shead.type = "button";
      shead.className = "sb-section sb-freq-toggle";
      shead.setAttribute("data-stoat-sb-freq-toggle", "");
      shead.setAttribute("aria-expanded", collapsed ? "false" : "true");
      shead.setAttribute("aria-controls", "stoat-soundboard-freq-grid");
      shead.textContent = "Frequently Used";
      shead.addEventListener("click", () => {
        engine.freqToggle();
      });
      sec.appendChild(shead);
      if (!collapsed) {
        const fgrid = document.createElement("div");
        fgrid.id = "stoat-soundboard-freq-grid";
        fgrid.className = "sb-grid";
        for (const f of freqShown) fgrid.appendChild(tileClip(f.clip));
        sec.appendChild(fgrid);
      }
      listEl.appendChild(sec);
    }

    const sec2 = document.createElement("div");
    sec2.className = "sb-section";
    sec2.textContent = "Server Sounds";
    const grid = document.createElement("div");
    grid.className = "sb-grid";
    for (const c of shown) grid.appendChild(tileClip(c));
    listEl.appendChild(sec2);
    listEl.appendChild(grid);
  }

  function renderVolume(): void {
    const vol = engine.sbVolume();
    if (volEl && !dragging) volEl.value = String(Math.round(vol * 100));
    if (volVal) volVal.textContent = Math.round(vol * 100) + "%";
    if (muteEl) muteEl.checked = engine.sbMuted();
  }

  function renderStatus(): void {
    if (statusEl) statusEl.textContent = engine.status();
  }

  function render(): void {
    renderList();
    renderVolume();
    renderStatus();
    positionPanel();
    if (addEl) addEl.style.display = canManage() ? "" : "none";
    deps?.onRender?.();
  }

  function syncPanel(): void {
    renderVolume();
    renderStatus();
    renderList();
    if (panelOpen && engine.rtcState() !== "CONNECTED") closePanel();
  }

  const onDocClick = (e: Event): void => {
    if (dialogsOpen || deps?.isDialogOpen?.()) return;
    if (!panelOpen) return;
    const t = e.target instanceof Node ? e.target : null;
    if (panel && t && panel.contains(t)) return;
    if (btnEl && t && btnEl.contains(t)) return;
    const ed = document.getElementById("stoat-soundboard-editor");
    if (ed && t && ed.contains(t)) return;
    const confirmBox = document.getElementById("stoat-soundboard-confirm");
    if (confirmBox && t && confirmBox.contains(t)) return;
    const trimBox = document.getElementById("stoat-soundboard-trim");
    if (trimBox && t && trimBox.contains(t)) return;
    closePanel();
  };

  const onDocKey = (e: Event): void => {
    const key = (e as KeyboardEvent).key;
    if (key === "Escape" && panelOpen) closePanel();
  };

  const onResize = (): void => {
    positionPanel();
    requestAnimationFrame(() => positionPanel());
  };

  const onScroll = (): void => {
    positionPanel();
  };

  const onPageHide = (): void => {
    engine.stop();
    engine.previewStop();
  };

  function wire(): void {
    if (wired) return;
    wired = true;
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onDocKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("pagehide", onPageHide);
    unsubscribe = engine.subscribe(() => syncPanel());
    const ms = deps?.intervalMs;
    if (ms && ms > 0) interval = setInterval(() => syncPanel(), ms);
  }

  function unwire(): void {
    if (!wired) return;
    wired = false;
    document.removeEventListener("click", onDocClick, true);
    document.removeEventListener("keydown", onDocKey);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("pagehide", onPageHide);
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (interval) {
      clearInterval(interval);
      interval = null;
    }
  }

  function start(): void {
    wire();
  }

  function dispose(): void {
    unwire();
    if (btnEl && btnEl.parentNode) btnEl.parentNode.removeChild(btnEl);
    btnEl = null;
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    panel = null;
    listEl = null;
    volEl = null;
    volVal = null;
    muteEl = null;
    statusEl = null;
    addEl = null;
    panelOpen = false;
    dragging = false;
    searchQ = "";
    listSig = "";
    dialogsOpen = false;
  }

  wire();

  return {
    ensureStyle,
    ensureButton,
    buildPanel,
    openPanel,
    closePanel,
    togglePanel,
    positionPanel,
    syncPanel,
    render,
    renderList,
    renderVolume,
    renderStatus,
    start,
    dispose,
    isOpen: () => panelOpen,
    setDialogsOpen: (open: boolean) => {
      dialogsOpen = open;
    },
    panel: () => panel,
    button: () => btnEl,
  };
}
