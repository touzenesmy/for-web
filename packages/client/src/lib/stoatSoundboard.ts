/**
 * Soundboard installer, ported from the patch-web `patch-soundboard.js` bundle
 * patch: the tail IIFE that built the engine, the panel and the settings slice, armed
 * their timers, watched the DOM for the call bar to appear and published
 * `window.__stoatSoundboard`. The engine (`soundboardEngine.ts`), the panel
 * (`soundboardPanel.ts`) and the settings slice (`soundboardSettings.ts`) own the
 * machinery; this owns the wiring between them and the outside world.
 *
 * Deviations from the patch:
 *   - the patch ran once against one page; this is a factory, so one mount is one
 *     instance and `dispose()` unwinds exactly that instance, and `install()` is
 *     idempotent so a second installer leaves the published object alone
 *   - the patch read and wrote `window` directly; the installer routes both through
 *     `globals()`, which defaults to `window`, so no `declare global` is needed and a
 *     test can inject a plain object
 *   - the patch's three `setInterval`s, its `requestAnimationFrame` debounce and its
 *     `MutationObserver` reached for globals; `scheduler` and `observe` inject them
 *   - the installer owns the panel deps object, so the panel's `store`, `uploadFile`
 *     and `onRender` hooks are wired here instead of by the panel itself
 *   - the panel is built before the settings slice, which closes over it, and the
 *     settings slice gets no `onRender`: the panel's `onRender` already refreshes the
 *     card, so wiring it back would recurse
 *   - the patch's `resize`, `scroll` and `pagehide` listeners are not re-added here;
 *     `soundboardPanel.ts` wires its own
 *   - `window.__stoatSbRights` is still written at install, in the 500 ms tick and in
 *     the mutation-observer run, so runtime QA can read the rights the engine resolved
 */

import type { SoundboardTrim } from "./soundboardCore";
import type {
  SoundboardClip,
  SoundboardClipFields,
  SoundboardEngine,
  SoundboardGlobals,
  SoundboardPreview,
  SoundboardRegistryInput,
  SoundboardUploadFile,
} from "./soundboardEngine";
import { createSoundboardEngine } from "./soundboardEngine";
import type { SoundboardPanel, SoundboardPanelDeps } from "./soundboardPanel";
import { createSoundboardPanel } from "./soundboardPanel";
import type {
  SoundboardSettings,
  SoundboardSettingsDeps,
} from "./soundboardSettings";
import { createSoundboardSettings } from "./soundboardSettings";

/** A timer handle, whatever the environment types it as */
export type IntervalHandle = ReturnType<typeof setInterval>;

/** The timers and frames the installer arms */
export interface StoatSoundboardScheduler {
  interval(fn: () => void, ms: number): IntervalHandle;
  clear(handle: IntervalHandle): void;
  frame(fn: () => void): void;
}

/** The globals the installer reads and writes, `window` in production */
export interface StoatSoundboardGlobals extends SoundboardGlobals {
  __stoatSoundboard?: StoatSoundboardApi | null;
}

/** The patch-compatible global the installer publishes */
export interface StoatSoundboardApi {
  isTrack(ref: unknown): boolean;
  volumeFor(): number;
  mutedFor(): boolean;
  serverId(): string | null;
  currentServerId(): string | null;
  refresh(): Promise<unknown>;
  clips(): SoundboardClip[];
  play(clip: SoundboardClip): void;
  stop(): void;
  upload(file: SoundboardUploadFile): Promise<unknown>;
  openPanel(): void;
  closePanel(): void;
  status(msg?: string): string;
  registry(): SoundboardRegistryInput[] | null;
  preview(clip: SoundboardClip): void;
  previewState(): SoundboardPreview | null;
  rights(): boolean;
  patch(aid: string, fields: SoundboardClipFields): Promise<unknown>;
  setTrim(aid: string, trim: SoundboardTrim | null): Promise<unknown>;
  remove(aid: string): Promise<unknown>;
  order(aids: string[]): Promise<unknown>;
  openSettings(): void;
  closeSettings(): void;
  settingsOpen(): boolean;
}

/** Everything a test can hand the installer */
export interface StoatSoundboardDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatSoundboardGlobals;
  /** The document the panel and the settings slice touch; `document` by default */
  document?: Document | null;
  /** The timers and frames to arm; the real ones by default */
  scheduler?: StoatSoundboardScheduler;
  /** Build the engine; `createSoundboardEngine()` by default */
  createEngine?: () => SoundboardEngine;
  /** Build the panel; `createSoundboardPanel()` by default */
  createPanel?: (
    engine: SoundboardEngine,
    deps: SoundboardPanelDeps,
  ) => SoundboardPanel;
  /** Build the settings slice; `createSoundboardSettings()` by default */
  createSettings?: (
    engine: SoundboardEngine,
    deps: SoundboardSettingsDeps,
  ) => SoundboardSettings;
  /** Watch a root for DOM changes and return the teardown; `MutationObserver` by default */
  observe?: (root: Element | null, onMutate: () => void) => () => void;
}

/** The handle the installer returns */
export interface StoatSoundboardInstaller {
  /** Build and publish unless something is already published; returns the global */
  install(): StoatSoundboardApi;
  /** Whatever this installer published, or the object it published */
  api(): StoatSoundboardApi | null;
  engine(): SoundboardEngine | null;
  panel(): SoundboardPanel | null;
  settings(): SoundboardSettings | null;
  /** Unwind: timers, observer, subscription, settings, panel, engine, global */
  dispose(): void;
}

/** The timers, once per frame batch instead of once per mutation */
const defaultScheduler: StoatSoundboardScheduler = {
  interval: (fn, ms) => setInterval(fn, ms),
  clear: (handle) => clearInterval(handle),
  frame: (fn) => {
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => fn());
    else setTimeout(fn, 16);
  },
};

/** The engine, reading `window`, `localStorage`, `fetch` and `AudioContext` */
const defaultCreateEngine = (): SoundboardEngine => createSoundboardEngine();

/** The panel, over the deps this installer builds */
const defaultCreatePanel = (
  engine: SoundboardEngine,
  deps: SoundboardPanelDeps,
): SoundboardPanel => createSoundboardPanel(engine, deps);

/** The settings slice, closing over the panel */
const defaultCreateSettings = (
  engine: SoundboardEngine,
  deps: SoundboardSettingsDeps,
): SoundboardSettings => createSoundboardSettings(engine, deps);

/** The window view, empty off the browser */
const defaultGlobals = (): StoatSoundboardGlobals =>
  typeof window === "undefined"
    ? {}
    : (window as unknown as StoatSoundboardGlobals);

/** The document, empty off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** Watch a root, or nothing when there is no `MutationObserver` */
const defaultObserve = (
  root: Element | null,
  onMutate: () => void,
): (() => void) => {
  if (!root || typeof MutationObserver === "undefined") return () => undefined;
  const mo = new MutationObserver(onMutate);
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
};

/** Swallow a rejected refresh: the engine already reports through its status */
function swallow(p: unknown): void {
  if (p instanceof Promise) void p.catch(() => undefined);
}

/** The soundboard, wired to the world around it */
export function createSoundboardInstaller(
  deps?: StoatSoundboardDeps,
): StoatSoundboardInstaller {
  const globals = deps?.globals ?? defaultGlobals;
  const doc =
    deps?.document === undefined ? defaultDocument() : (deps.document ?? null);
  const scheduler = deps?.scheduler ?? defaultScheduler;
  const createEngine = deps?.createEngine ?? defaultCreateEngine;
  const createPanel = deps?.createPanel ?? defaultCreatePanel;
  const createSettings = deps?.createSettings ?? defaultCreateSettings;
  const observe = deps?.observe ?? defaultObserve;

  let built: StoatSoundboardApi | null = null;
  let engineRef: SoundboardEngine | null = null;
  let panelRef: SoundboardPanel | null = null;
  let settingsRef: SoundboardSettings | null = null;
  let handles: IntervalHandle[] = [];
  let stopObserve: (() => void) | null = null;
  let unsub: (() => void) | null = null;
  let scheduled = false;
  let wasInCall = false;

  /** Publish the rights the engine resolved, for runtime QA */
  function writeRights(): void {
    const engine = engineRef;
    if (!engine) return;
    try {
      globals().__stoatSbRights = engine.rights();
    } catch {
      /* a broken rights view must not stop the tick */
    }
  }

  /** Re-place the button and the settings row after a DOM change */
  function ensureRun(): void {
    const engine = engineRef;
    const panel = panelRef;
    const settings = settingsRef;
    if (!engine || !panel || !settings) return;
    try {
      panel.ensureButton();
      engine.ensurePushListener();
    } catch {
      /* the call bar may not have rendered yet */
    }
    try {
      settings.sectionSync();
    } catch {
      /* the sidebar may not be mounted yet */
    }
  }

  function scheduleEnsure(): void {
    if (scheduled) return;
    scheduled = true;
    scheduler.frame(() => {
      scheduled = false;
      ensureRun();
    });
  }

  /** The slow tick: server context, rights, the refresh, the panel, the gain */
  function tickSync(): void {
    const engine = engineRef;
    const panel = panelRef;
    if (!engine || !panel) return;
    try {
      const ctxChanged = engine.syncServerContext();
      writeRights();
      if (ctxChanged) swallow(engine.refresh());
      if (
        engine.rtcState() === "CONNECTED" &&
        Date.now() - engine.lastRefreshAt() > 45000
      )
        swallow(engine.refresh());
      panel.ensureButton();
      engine.ensurePushListener();
      panel.syncPanel();
      engine.applyGain();
      if (panel.isOpen()) panel.positionPanel();
    } catch {
      /* the DOM may be half-built, and the next tick retries */
    }
  }

  /** The fast tick: the button joins the call bar, plus one refresh on entry */
  function tickCall(): void {
    const engine = engineRef;
    const panel = panelRef;
    if (!engine || !panel) return;
    try {
      const nowInCall = engine.rtcState() === "CONNECTED";
      if (nowInCall && !wasInCall) swallow(engine.refresh());
      wasInCall = nowInCall;
      panel.ensureButton();
      engine.ensurePushListener();
    } catch {
      /* the same, on the fast tick */
    }
  }

  /** The settings tick: the row rides the DOM, not the settings dialog */
  function tickSection(): void {
    const settings = settingsRef;
    if (!settings) return;
    try {
      settings.sectionSync();
    } catch {
      /* the row may be mid-mount */
    }
  }

  function install(): StoatSoundboardApi {
    const existing = globals().__stoatSoundboard;
    if (existing) return existing;
    if (built) {
      globals().__stoatSoundboard = built;
      return built;
    }

    const engine = createEngine();
    const panel = createPanel(engine, {
      store: () => globals().__stoatVoiceStore,
      uploadFile: (file) => {
        const settings = settingsRef;
        return settings ? settings.uploadFile(file) : engine.upload(file);
      },
      onRender: () => settingsRef?.renderCard(),
    });
    const settings = createSettings(engine, { panel });
    engineRef = engine;
    panelRef = panel;
    settingsRef = settings;

    unsub = engine.subscribe(() => settingsRef?.renderCard());
    handles = [
      scheduler.interval(tickSync, 500),
      scheduler.interval(tickCall, 100),
      scheduler.interval(tickSection, 1000),
    ];
    const root = doc ? (doc.body ?? doc.documentElement) : null;
    stopObserve = observe(root, scheduleEnsure);

    built = {
      isTrack: (ref) => engine.isTrack(ref),
      volumeFor: () => engine.volumeFor(),
      mutedFor: () => engine.mutedFor(),
      serverId: () => engine.serverId(),
      currentServerId: () => engine.currentServerId(),
      refresh: () => engine.refresh(),
      clips: () => engine.clips(),
      play: (clip) => engine.play(clip),
      stop: () => engine.stop(),
      upload: (file) =>
        engine.upload(file, {
          confirm: (f) => settings.askUploadConfirm(f),
          askTrim: (duration) => settings.askTrim(duration, file),
        }),
      openPanel: () => panel.openPanel(),
      closePanel: () => panel.closePanel(),
      status: (msg) => engine.status(msg),
      registry: () => engine.registry(),
      preview: (clip) => engine.preview(clip),
      previewState: () => engine.previewState(),
      rights: () => engine.rights(),
      patch: (aid, fields) => engine.patch(aid, fields),
      setTrim: (aid, trim) => engine.setTrim(aid, trim),
      remove: (aid) => engine.remove(aid),
      order: (aids) => engine.order(aids),
      openSettings: () => settings.openSection(),
      closeSettings: () => settings.closeSection(),
      settingsOpen: () => settings.isOpen(),
    };

    wasInCall = engine.rtcState() === "CONNECTED";
    panel.ensureButton();
    engine.ensurePushListener();
    writeRights();
    if (engine.serverId()) swallow(engine.refresh());
    globals().__stoatSoundboard = built;
    return built;
  }

  function dispose(): void {
    for (const handle of handles) scheduler.clear(handle);
    handles = [];
    const stop = stopObserve;
    stopObserve = null;
    if (stop) stop();
    const off = unsub;
    unsub = null;
    if (off) off();
    const settings = settingsRef;
    settingsRef = null;
    const panel = panelRef;
    panelRef = null;
    const engine = engineRef;
    engineRef = null;
    const api = built;
    built = null;
    if (settings) settings.dispose();
    if (panel) panel.dispose();
    if (engine) engine.dispose();
    const g = globals();
    if (api && g.__stoatSoundboard === api) delete g.__stoatSoundboard;
  }

  return {
    install,
    api: () => globals().__stoatSoundboard ?? built,
    engine: () => engineRef,
    panel: () => panelRef,
    settings: () => settingsRef,
    dispose,
  };
}

/** Build and publish: the side-effect install `index.tsx` imports */
export function installStoatSoundboard(
  deps?: StoatSoundboardDeps,
): StoatSoundboardInstaller {
  const installer = createSoundboardInstaller(deps);
  installer.install();
  return installer;
}

// install on import: index.tsx imports this module after the guards, so the
// engine, the panel and the settings row exist before the first render
if (typeof window !== "undefined") installStoatSoundboard();
