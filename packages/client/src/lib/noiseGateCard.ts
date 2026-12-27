/**
 * The input-gate Settings card, ported from the patch-web `patch-noise.js` bundle
 * patch: the `patch: stoat-gate-helper` HELPER appended after the gate runtime. It
 * renders the "Input sensitivity" card into the Voice settings page — an -80..-10 dB
 * slider that reads the voice store and writes through it, a live level meter with a
 * threshold marker at the current setting, an open/closed dot and a status line — and
 * places it right after the Input Volume group, found structurally: exactly two range
 * inputs with min=0 / max=3 / step=0.1.
 *
 * The card drives the gate runtime the noise chain published as `window.__stoatGate`:
 * it starts a private mic preview while it is shown outside a call, restarts it when the
 * filter signature changes, releases it once a call owns the mic, and reads the live
 * meter off `window.__stoatGateMeter` — a `source: "call"` sample while a live call gate
 * node is in the registry, otherwise the preview sample. With no fresh sample the bar
 * decays toward -120 and the status reads "no signal".
 *
 * The patch ran once against one page and reached for the DOM, the globals and the
 * timers directly; this ports the body verbatim and lifts every browser-facing read into
 * an injected dep:
 *   - `globals()` replaces `window.__stoatRtc`, `__stoatGate`, `__stoatGateMeter`,
 *     `__stoatVoiceStore` and `__stoatVoiceSettings`
 *   - `document` replaces the `document` the card queries, creates and appends to
 *   - `window` replaces the `window.addEventListener` / `removeEventListener` pair
 *   - `dispatch` replaces `window.dispatchEvent(new CustomEvent("stoat-voice-gate-changed"))`
 *   - `setInterval` and `clearInterval` replace the two interval ids the patch leaked
 *   - `now` replaces `Date.now()` in the 1500 ms meter freshness window
 *
 * Deviations from the patch:
 *   - one instance owns one card: `dragging`, `startPending`, `disp`, the two tick ids and
 *     the three listeners live on the card, so a second card is a second runtime
 *   - `mount()` is the startup the patch ran at the end of its IIFE — the style, the first
 *     sync/poll/render, the listeners and the two intervals — and is idempotent; `dispose()`
 *     clears both intervals, removes the listeners, removes the card (which releases the
 *     preview with it) and deletes `__stoatGateHelper` only when it still holds this object
 *   - `Array.from(list).filter(...)` replaces `Array.prototype.filter.call(NodeList, ...)`
 *   - the registry the call-node scan walks is typed `Set<NoiseChainWorkletNode>`, so
 *     `__stoatGateMeta` reads through the interface instead of an ad-hoc property
 *   - `settings()` keeps the patch's three-step fallback (the store's dict, then the store
 *     itself, then the raw settings object) over a typed union instead of a runtime shape
 *     check, so a store whose `get()` came back empty still falls through to the store
 *   - the queries are generic (`querySelector<HTMLInputElement>`), and the guards they need
 *     are dead code by construction: the card's own markup carries every id it looks for
 *
 * `window.__stoatGateHelper` is this object; `stoatNoiseGateCard.ts` publishes it.
 */

import type {
  NoiseChainGateConfig,
  NoiseChainMeter,
  NoiseChainMeterSource,
  NoiseChainPreview,
  NoiseChainVoiceStore,
  NoiseChainWorkletNode,
} from "./noiseChain";

/** The style element the card puts in `document.head`, kept across re-mounts */
export const GATE_STYLE_ID = "stoat-gate-styles";

/** The event the raw-settings write path dispatches */
const GATE_CHANGED = "stoat-voice-gate-changed";

/** The meter sample stops counting as fresh past this age */
const METER_FRESH_MS = 1500;

/** The section poll: re-detect the page, re-sync the slider, re-check the preview */
const SECTION_TICK_MS = 1000;

/** The meter tick: redraw the bar, the dot and the status line */
const METER_TICK_MS = 100;

/** The sensitivity floor, and where the card reports it off */
const MIN_DB = -80;
const MAX_DB = -10;

/** The value the card reads when the store holds nothing usable */
const DEFAULT_DB = -60;

/** The meter floor the bar decays toward, and where a dead sample reports */
const FLOOR_DB = -120;

/** How far the decayed bar moves toward the floor per render */
const DECAY = 0.05;

/** The card's markup, exactly as the patch wrote it */
const CARD_HTML =
  "<h3>Input sensitivity</h3>" +
  '<div id="stoat-gate-row">' +
  '<input type="range" id="stoat-gate-slider" min="-80" max="-10" step="1" aria-label="Input sensitivity">' +
  '<span id="stoat-gate-readout"></span>' +
  "</div>" +
  '<div id="stoat-gate-hint">Lower = more sensitive · −80 dB = off</div>' +
  '<div id="stoat-gate-statusrow"><span id="stoat-gate-dot"></span>' +
  '<span id="stoat-gate-status-text"></span></div>' +
  '<div id="stoat-gate-meter"><div class="stoat-gate-meter-fill"></div>' +
  '<div class="stoat-gate-meter-mark"></div></div>';

/** The card's stylesheet */
const CSS = [
  "#stoat-gate-card{margin:0 0 18px;padding:14px 16px;border-radius:12px;",
  "  background:var(--md-sys-color-surface-container-high,#1d1d24);",
  "  color:var(--md-sys-color-on-surface,#e6e6ea);",
  "  font:400 13px/1.4 var(--font-family,system-ui,sans-serif)}",
  "#stoat-gate-card h3{margin:0 0 10px;font-size:13px;font-weight:600}",
  "#stoat-gate-row{display:flex;align-items:center;gap:12px}",
  "#stoat-gate-slider{flex:1;min-width:0;accent-color:var(--md-sys-color-primary,#8b7cf0)}",
  "#stoat-gate-readout{min-width:64px;text-align:right;font-variant-numeric:tabular-nums;opacity:.85}",
  "#stoat-gate-hint{margin-top:6px;font-size:12px;opacity:.7}",
  "#stoat-gate-statusrow{display:flex;align-items:center;gap:8px;margin-top:10px;",
  "  font-size:12px;font-variant-numeric:tabular-nums}",
  "#stoat-gate-dot{flex:none;width:9px;height:9px;border-radius:50%;",
  "  background:var(--md-sys-color-outline,#8a8a92)}",
  "#stoat-gate-dot.open{background:#6fcf6f}",
  "#stoat-gate-meter{position:relative;height:22px;margin-top:10px;border-radius:6px;",
  "  background:var(--md-sys-color-surface,#14141a);overflow:hidden}",
  ".stoat-gate-meter-fill{position:absolute;left:0;top:0;bottom:0;width:0;",
  "  background:linear-gradient(90deg,#3d7a3d,#6fcf6f 60%,#d8b84d 85%,#d8663d);",
  "  transition:width .1s linear}",
  ".stoat-gate-meter-mark{position:absolute;top:0;bottom:0;width:2px;",
  "  background:var(--md-sys-color-on-surface,#e6e6ea);opacity:.65}",
].join("");

/** The `window.__stoatRtc` view `inCall()` reads */
export interface NoiseGateCardRtc {
  state?: (() => string) | null;
  channel?: (() => unknown) | null;
}

/** The gate runtime the card drives: the members it touches of `window.__stoatGate` */
export interface NoiseGateCardGate {
  /** Push the store's threshold and PTT to every live gate node */
  apply(): NoiseChainGateConfig;
  /** The running preview, or null */
  readonly preview: NoiseChainPreview | null;
  /** Start the preview */
  startPreview(): Promise<unknown>;
  /** Stop the preview and unwind it */
  stopPreview(): void;
  /** Every live gate node, call and preview */
  readonly registry: Set<NoiseChainWorkletNode>;
}

/** The voice store: `get()` for the settings, the setter for the write */
export interface NoiseGateCardVoiceStore extends NoiseChainVoiceStore {
  inputSensitivityDb?: number;
}

/** The globals the card reads, resolved fresh per access */
export interface NoiseGateCardGlobals {
  __stoatRtc?: NoiseGateCardRtc | null;
  __stoatGate?: NoiseGateCardGate | null;
  __stoatGateMeter?: NoiseChainMeter | null;
  __stoatVoiceStore?: NoiseGateCardVoiceStore | null;
  __stoatVoiceSettings?: Record<string, unknown> | null;
  /** The published helper; `dispose()` deletes it only when it holds the card */
  __stoatGateHelper?: NoiseGateCardApi | null;
}

/** The window the card adds its listeners to, `window` in production */
export interface NoiseGateCardWindow {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** Everything a test can hand the card */
export interface NoiseGateCardDeps {
  /** The globals to read; `window` by default */
  globals?: () => NoiseGateCardGlobals;
  /** The document to query and build in; the global `document` by default */
  document?: Document;
  /** The window to listen on; `window` by default */
  window?: NoiseGateCardWindow;
  /** Arm a repeating tick; the global `setInterval` by default */
  setInterval?: (tick: () => void, ms: number) => number;
  /** Disarm a tick; the global `clearInterval` by default */
  clearInterval?: (id: number) => void;
  /** Stamp the meter sample; `Date.now` by default */
  now?: () => number;
  /** Dispatch `stoat-voice-gate-changed`; `window.dispatchEvent` by default */
  dispatch?: (type: string) => void;
}

/** The card, and the surface its tests drive */
export interface NoiseGateCardApi {
  /** The published version */
  version: 1;
  /** `#stoat-gate-card`, or null when the page holds no card */
  readonly card: HTMLElement | null;
  /** `#stoat-gate-slider`, or null when the card is gone */
  readonly slider: HTMLInputElement | null;
  /** `#stoat-gate-meter`, or null when the card is gone */
  readonly meter: HTMLElement | null;
  /** `#stoat-gate-status-text`, or null when the card is gone */
  readonly statusText: string | null;
  /** Whether the slider is mid-drag, and the poll leaves it alone */
  readonly dragging: boolean;
  /** Whether a voice channel owns the mic */
  inCall(): boolean;
  /** Whether a live call gate node is in the registry */
  hasCallNode(): boolean;
  /** The device/echo/AGC/mode signature the preview restarts on */
  currentSig(): string;
  /** The stored sensitivity, clamped to -80..-10 */
  currentDb(): number;
  /** Write the sensitivity through the store, or the raw settings */
  writeDb(db: number): void;
  /** Style, first sync, listeners and the two ticks; idempotent */
  mount(): void;
  /** Re-detect the page and insert, re-sync or remove the card */
  syncSection(): void;
  /** Re-read the store into the slider, the readout and the marker */
  syncSlider(): void;
  /** Redraw the bar, the dot and the status line */
  renderMeter(): void;
  /** Start, restart or release the preview */
  pollPreview(): void;
  /** Stop the preview, if one is running */
  stopPreview(): void;
  /** Remove the card and stop the preview */
  removeCard(): void;
  /** Unwind: the ticks, the listeners, the preview, the card, the global */
  dispose(): void;
}

/** What the meter shows, redrawn every tick */
export interface NoiseGateCardDisplay {
  levelDb: number;
  open: boolean;
  source: NoiseChainMeterSource | null;
  enabled: boolean;
}

/** The window view, empty off the browser */
const defaultGlobals = (): NoiseGateCardGlobals =>
  typeof window === "undefined"
    ? {}
    : (window as unknown as NoiseGateCardGlobals);

/** The listener surface, a no-op off the browser */
const noopWindow: NoiseGateCardWindow = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const defaultWindow = (): NoiseGateCardWindow =>
  typeof window === "undefined"
    ? noopWindow
    : (window as unknown as NoiseGateCardWindow);

/**
 * The interval armer, the browser one. `-1` is the id the off-browser no-op
 * hands back; `window.setInterval` keeps the id a plain `number`
 */
const defaultSetInterval: (tick: () => void, ms: number) => number = (
  tick,
  ms,
) => (typeof window === "undefined" ? -1 : window.setInterval(tick, ms));

const defaultClearInterval: (id: number) => void = (id) => {
  if (typeof window === "undefined") return;
  window.clearInterval(id);
};

const defaultNow = (): number => Date.now();

/** The gate-changed dispatch, the global one */
const defaultDispatch: (type: string) => void = (type) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(type));
};

/** The output stage, the gate runtime and the preview */
export function createNoiseGateCard(
  deps?: NoiseGateCardDeps,
): NoiseGateCardApi {
  const globals = deps?.globals ?? defaultGlobals;
  const doc = deps?.document ?? document;
  const win = deps?.window ?? defaultWindow();
  const armInterval = deps?.setInterval ?? defaultSetInterval;
  const disarmInterval = deps?.clearInterval ?? defaultClearInterval;
  const now = deps?.now ?? defaultNow;
  const dispatch = deps?.dispatch ?? defaultDispatch;

  let dragging = false;
  /** `startPreview()` guards internally; this keeps the poll from re-firing */
  let startPending = false;
  let mounted = false;
  let sectionTick = -1;
  let meterTick = -1;

  function ensureStyle(): void {
    if (doc.getElementById(GATE_STYLE_ID)) return;
    const st = doc.createElement("style");
    st.id = GATE_STYLE_ID;
    st.textContent = CSS;
    doc.head.appendChild(st);
  }

  function inCall(): boolean {
    try {
      const r = globals().__stoatRtc;
      if (!r) return false;
      if (r.state && r.state() === "CONNECTED") return true;
      return !!(r.channel && r.channel());
    } catch {
      return false;
    }
  }

  function hasCallNode(): boolean {
    try {
      const g = globals().__stoatGate;
      if (!g || !g.registry) return false;
      for (const n of g.registry) {
        const m = n.__stoatGateMeta;
        if (m && m.kind === "call") return true;
      }
    } catch {
      /* a foreign registry still reads as no call */
    }
    return false;
  }

  /**
   * The voice store (`window.__stoatVoiceStore`) or its raw settings object
   * (`window.__stoatVoiceSettings`): either shape, read the same way
   */
  function settings(): Record<string, unknown> {
    const store = globals().__stoatVoiceStore;
    const raw = globals().__stoatVoiceSettings;
    let d: unknown = null;
    try {
      d = store ? store.get() : null;
    } catch {
      /* a broken store still falls through to the raw settings */
    }
    if (!d && store) d = store;
    if (!d && raw && typeof raw === "object") d = raw;
    return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  }

  function currentDb(): number {
    const raw = Number(settings().inputSensitivityDb);
    return Number.isFinite(raw)
      ? Math.max(MIN_DB, Math.min(MAX_DB, raw))
      : DEFAULT_DB;
  }

  /**
   * Same signature the preview takes in the chain: restart when either piece
   * changes
   */
  function currentSig(): string {
    const d = settings();
    const rawDev = d.preferredAudioInputDevice;
    const dev = typeof rawDev === "string" && rawDev ? rawDev : "";
    const mode =
      typeof d.noiseSupression === "string" ? d.noiseSupression : "browser";
    const echo = d.echoCancellation !== false;
    const agc = d.autoGainControl !== false;
    return [dev, echo, agc, mode].join("|");
  }

  function writeDb(db: number): void {
    try {
      const s = globals().__stoatVoiceStore;
      // the patched setter applies the gate config and dispatches the event
      if (s) {
        s.inputSensitivityDb = db;
        return;
      }
      const raw = globals().__stoatVoiceSettings;
      if (raw && typeof raw === "object") raw.inputSensitivityDb = db;
    } catch {
      /* a frozen raw object still writes through */
    }
    try {
      globals().__stoatGate?.apply();
    } catch {
      /* the gate may be mid rebuild */
    }
    try {
      dispatch(GATE_CHANGED);
    } catch {
      /* a listener may already be gone */
    }
  }

  const fmtDb = (v: number): string =>
    v > FLOOR_DB ? v.toFixed(1) + " dB" : "-120 dB";

  const pct = (v: number): string =>
    (((Math.max(MIN_DB, Math.min(0, v)) + 80) / 80) * 100).toFixed(2) + "%";

  const disp: NoiseGateCardDisplay = {
    levelDb: FLOOR_DB,
    open: false,
    source: null,
    enabled: true,
  };

  function buildCard(): HTMLElement {
    ensureStyle();
    const card = doc.createElement("section");
    card.id = "stoat-gate-card";
    card.innerHTML = CARD_HTML;
    const slider = card.querySelector<HTMLInputElement>("#stoat-gate-slider");
    if (slider) {
      slider.addEventListener("input", () => {
        const n = Number(slider.value);
        const db = Number.isFinite(n)
          ? Math.max(MIN_DB, Math.min(MAX_DB, Math.round(n)))
          : currentDb();
        slider.value = String(db);
        const ro = card.querySelector<HTMLElement>("#stoat-gate-readout");
        if (ro) ro.textContent = `${db} dB`;
        writeDb(db);
      });
      slider.addEventListener("pointerdown", () => {
        dragging = true;
      });
    }
    return card;
  }

  /**
   * Climb from the Input Volume slider to the section group that holds both volume
   * sliders; the card goes right after it. Fallbacks: the first wide ancestor holding
   * both sliders, then the page container itself
   */
  function anchorAfter(cont: Element, vols: HTMLInputElement[]): Element {
    let node = vols[0].parentElement;
    while (node && node.parentElement) {
      const p = node.parentElement;
      if (
        node.children.length === 2 &&
        p.children.length >= 3 &&
        p.contains(vols[1])
      )
        return node;
      if (node.children.length >= 4 && p.contains(vols[1])) return node;
      node = node.parentElement;
    }
    return cont;
  }

  function stopPreview(): void {
    try {
      globals().__stoatGate?.stopPreview();
    } catch {
      /* the preview may already be gone */
    }
  }

  function removeCard(): void {
    const card = doc.getElementById("stoat-gate-card");
    if (card && card.parentElement) card.parentElement.removeChild(card);
    stopPreview();
  }

  function syncSlider(): void {
    const card = doc.getElementById("stoat-gate-card");
    if (!card) return;
    const slider = card.querySelector<HTMLInputElement>("#stoat-gate-slider");
    if (!slider) return;
    const db = currentDb();
    if (!dragging) slider.value = String(db);
    const ro = card.querySelector<HTMLElement>("#stoat-gate-readout");
    if (ro) ro.textContent = `${db} dB`;
    const mark = card.querySelector<HTMLElement>(".stoat-gate-meter-mark");
    if (mark) {
      const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
      mark.style.left = (((clamped + 80) / 80) * 100).toFixed(2) + "%";
    }
  }

  function syncSection(): void {
    const cont = doc.querySelector<HTMLElement>(".settings_cont");
    const card = doc.getElementById("stoat-gate-card");
    const vols = cont
      ? Array.from(
          cont.querySelectorAll<HTMLInputElement>('input[type="range"]'),
        ).filter((r) => r.min === "0" && r.max === "3" && r.step === "0.1")
      : [];
    if (!cont || vols.length !== 2) {
      if (card) removeCard();
      return;
    }
    if (card && card.isConnected) {
      syncSlider();
      return;
    }
    const fresh = buildCard();
    const target = anchorAfter(cont, vols);
    if (target === cont) cont.appendChild(fresh);
    else target.insertAdjacentElement("afterend", fresh);
    syncSlider();
  }

  function kickStart(g: NoiseGateCardGate): void {
    startPending = true;
    Promise.resolve(g.startPreview()).then(
      () => {
        startPending = false;
      },
      () => {
        startPending = false;
      },
    );
  }

  function pollPreview(): void {
    const card = doc.getElementById("stoat-gate-card");
    if (!card) {
      if (globals().__stoatGate?.preview) stopPreview();
      return;
    }
    const g = globals().__stoatGate;
    if (!g) return;
    if (inCall()) {
      // a call owns the mic; release the preview even if after() never built a chain
      if (g.preview) stopPreview();
      return;
    }
    const pv = g.preview;
    if (pv) {
      // the filter settings changed: rebuild the preview
      if (pv.snapshot !== currentSig()) {
        try {
          g.stopPreview();
        } catch {
          /* the old preview may already be gone */
        }
        kickStart(g);
      }
      return;
    }
    if (startPending) return;
    kickStart(g);
  }

  function renderMeter(): void {
    const card = doc.getElementById("stoat-gate-card");
    if (!card) {
      disp.levelDb = FLOOR_DB;
      disp.open = false;
      disp.source = null;
      disp.enabled = true;
      return;
    }
    let src: NoiseChainMeter | null = null;
    const m = globals().__stoatGateMeter;
    if (m && now() - m.at < METER_FRESH_MS) {
      if (m.source === "call" && hasCallNode()) src = m;
      else if (m.source === "preview") src = m;
    }
    if (src) {
      disp.levelDb = src.levelDb;
      disp.open = src.open;
      disp.source = src.source;
      disp.enabled = src.enabled !== false;
    } else {
      disp.levelDb = Math.max(
        FLOOR_DB,
        disp.levelDb + (FLOOR_DB - disp.levelDb) * DECAY,
      );
      disp.open = false;
      disp.source = null;
      disp.enabled = true;
    }
    const fill = card.querySelector<HTMLElement>(".stoat-gate-meter-fill");
    if (fill) fill.style.width = pct(disp.levelDb);
    const dot = card.querySelector<HTMLElement>("#stoat-gate-dot");
    if (dot) dot.className = !disp.enabled ? "" : disp.open ? "open" : "";
    const txt = card.querySelector<HTMLElement>("#stoat-gate-status-text");
    if (txt) {
      let text: string;
      if (disp.source) {
        const state = !disp.enabled ? "off" : disp.open ? "open" : "closed";
        text = `${disp.source} · ${state} · ${fmtDb(disp.levelDb)}`;
      } else {
        const pv = globals().__stoatGate?.preview ?? null;
        if (pv && pv.error) text = `preview error · ${pv.error}`;
        else if (currentDb() <= MIN_DB) text = "off (−80 dB)";
        else text = "no signal";
      }
      txt.textContent = text;
    }
  }

  function onDragEnd(): void {
    dragging = false;
    try {
      syncSlider();
    } catch {
      /* the card may be gone mid drag */
    }
  }

  function onGateChanged(): void {
    try {
      syncSlider();
    } catch {
      /* the card may already be gone */
    }
  }

  function onPageHide(): void {
    stopPreview();
  }

  const api: NoiseGateCardApi = {
    version: 1,
    get card() {
      return doc.getElementById("stoat-gate-card");
    },
    get slider() {
      const card = doc.getElementById("stoat-gate-card");
      return card
        ? card.querySelector<HTMLInputElement>("#stoat-gate-slider")
        : null;
    },
    get meter() {
      return doc.getElementById("stoat-gate-meter");
    },
    get statusText() {
      const el = doc.getElementById("stoat-gate-status-text");
      return el ? el.textContent : null;
    },
    inCall,
    hasCallNode,
    currentSig,
    currentDb,
    writeDb,
    get dragging() {
      return dragging;
    },
    mount() {
      if (mounted) return;
      mounted = true;
      try {
        ensureStyle();
      } catch {
        /* the stylesheet may already be there */
      }
      try {
        syncSection();
        pollPreview();
        renderMeter();
      } catch {
        /* a partial mount still leaves the listeners */
      }
      doc.addEventListener("pointerup", onDragEnd);
      doc.addEventListener("pointercancel", onDragEnd);
      win.addEventListener(GATE_CHANGED, onGateChanged);
      win.addEventListener("pagehide", onPageHide);
      sectionTick = armInterval(() => {
        try {
          syncSection();
          pollPreview();
        } catch {
          /* one bad tick must not stop the next */
        }
      }, SECTION_TICK_MS);
      meterTick = armInterval(() => {
        try {
          renderMeter();
        } catch {
          /* one bad tick must not stop the next */
        }
      }, METER_TICK_MS);
    },
    syncSection,
    syncSlider,
    renderMeter,
    pollPreview,
    stopPreview,
    removeCard,
    dispose() {
      mounted = false;
      disarmInterval(sectionTick);
      disarmInterval(meterTick);
      sectionTick = -1;
      meterTick = -1;
      doc.removeEventListener("pointerup", onDragEnd);
      doc.removeEventListener("pointercancel", onDragEnd);
      win.removeEventListener(GATE_CHANGED, onGateChanged);
      win.removeEventListener("pagehide", onPageHide);
      // removeCard() releases the preview with the node it was anchored to
      try {
        removeCard();
      } catch {
        /* the card may already be gone */
      }
      const g = globals();
      if (g.__stoatGateHelper === api) delete g.__stoatGateHelper;
    },
  };

  return api;
}
