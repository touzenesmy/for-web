/**
 * @vitest-environment jsdom
 *
 * Installer behaviour: the deps it hands the panel, the settings slice it builds around
 * that panel, the three ticks, the mutation observer that lands the settings row in the
 * sidebar's first paint, the engine subscription that keeps the card live, the startup
 * wiring and `dispose()`. The fakes below are the whole outside world the installer
 * touches, so a test can assert the published global delegates to the engine, that a
 * tick refreshes only when the context or the call changed, and that `dispose()` unwinds
 * settings, panel and engine in order without building the audio graph.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { SoundboardTrim } from "./soundboardCore";
import type {
  FrequentRanked,
  SoundboardAnalyser,
  SoundboardBufferSource,
  SoundboardClip,
  SoundboardClipFields,
  SoundboardEngine,
  SoundboardGainNode,
  SoundboardLocalParticipant,
  SoundboardPreview,
  SoundboardRegistryInput,
  SoundboardRoom,
  SoundboardUploadFile,
  SoundboardUploadHooks,
  SoundboardUser,
  SoundboardVoiceChannelView,
} from "./soundboardEngine";
import type { SoundboardPanel, SoundboardPanelDeps } from "./soundboardPanel";
import type {
  SoundboardSettings,
  SoundboardSettingsDeps,
} from "./soundboardSettings";
import type {
  IntervalHandle,
  StoatSoundboardApi,
  StoatSoundboardGlobals,
  StoatSoundboardInstaller,
} from "./stoatSoundboard";
import {
  createSoundboardInstaller,
  installStoatSoundboard,
} from "./stoatSoundboard";

/** A buffer source with no graph behind it */
function fakeSrc(): SoundboardBufferSource {
  return {
    buffer: null,
    onended: null,
    start: () => undefined,
    stop: () => undefined,
    connect: (node: unknown) => node,
    disconnect: () => undefined,
  };
}

/** A gain node whose value nothing reads */
function fakeGain(): SoundboardGainNode {
  return {
    gain: { value: 1 },
    connect: (node: unknown) => node,
    disconnect: () => undefined,
  };
}

/** An analyser with the fft size the engine asks for */
function fakeAnalyser(): SoundboardAnalyser {
  return {
    fftSize: 2048,
    connect: (node: unknown) => node,
    disconnect: () => undefined,
  };
}

/** One clip in the list */
function clip(id = "clip-1"): SoundboardClip {
  return {
    id,
    url: `sb://cache/${id}`,
    label: id,
    trim: null,
    playable: true,
    error: null,
    emoji: null,
    volume: 1,
    by: null,
    local: false,
    serverId: "srv-1",
  };
}

/** One file the upload row picked */
function uploadFile(name = "clip.wav"): SoundboardUploadFile {
  return {
    name,
    type: "audio/wav",
    size: 1024,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
  };
}

/** The engine the installer drives: every member the interface names, stubbed */
class FakeEngine implements SoundboardEngine {
  trace: string[];
  clipList: SoundboardClip[] = [];
  registryRows: SoundboardRegistryInput[] | null = null;
  currentPreview: SoundboardPreview | null = null;
  liveClip: SoundboardClip | null = null;
  listeners = new Set<() => void>();
  statusMsg = "";
  sid: string | null = "srv-1";
  rightsOn = true;
  rtc = "CONNECTED";
  refreshAt = Date.now();
  users = new Map<string, SoundboardUser>();
  participant: SoundboardLocalParticipant | null = null;
  roomChanged: (() => void) | null = null;
  /** Method names that throw, so a tick can be proven to survive them */
  boom = new Set<string>();
  disposes = 0;

  refreshes = 0;
  syncCalls = 0;
  pushChecks = 0;
  applyGains = 0;
  subscribes = 0;
  plays: SoundboardClip[] = [];
  previews: SoundboardClip[] = [];
  previewStops = 0;
  previewVolumes: number[] = [];
  uploads: SoundboardUploadFile[] = [];
  uploadHooks: Array<SoundboardUploadHooks | undefined> = [];
  patches: Array<[string, SoundboardClipFields]> = [];
  trimAids: Array<[string, SoundboardTrim | null]> = [];
  removes: string[] = [];
  orders: string[][] = [];
  reorders: Array<[string[], string, string]> = [];

  constructor(trace: string[]) {
    this.trace = trace;
  }

  throwing(name: string): boolean {
    return this.boom.has(name);
  }

  play(clip: SoundboardClip): void {
    this.plays.push(clip);
    this.liveClip = clip;
  }

  stop(): void {
    this.liveClip = null;
  }

  playingClip(): SoundboardClip | null {
    return this.liveClip;
  }

  preview(clip: SoundboardClip): void {
    this.previews.push(clip);
    this.currentPreview = {
      clip,
      src: fakeSrc(),
      gain: fakeGain(),
      analyser: fakeAnalyser(),
      tap: fakeGain(),
      vol: 1,
    };
  }

  previewStop(): void {
    this.previewStops++;
    this.currentPreview = null;
  }

  previewState(): SoundboardPreview | null {
    return this.currentPreview;
  }

  setPreviewVolume(vol: number): void {
    this.previewVolumes.push(vol);
    if (this.currentPreview) this.currentPreview.vol = vol;
  }

  refresh(): Promise<unknown> {
    this.refreshes++;
    this.refreshAt = Date.now();
    if (this.throwing("refresh")) throw new Error("refresh");
    return Promise.resolve(undefined);
  }

  syncServerContext(): boolean {
    this.syncCalls++;
    if (this.throwing("syncServerContext")) throw new Error("sync");
    return this.sid !== null;
  }

  clearServerState(): void {
    this.clipList = [];
    this.registryRows = null;
  }

  clips(): SoundboardClip[] {
    return this.clipList;
  }

  registry(): SoundboardRegistryInput[] | null {
    return this.registryRows;
  }

  clipById(id: string): SoundboardClip | null {
    return this.clipList.find((c) => c.id === id) ?? null;
  }

  clipEntry(
    id: string,
    url: string,
    label: string,
    trim: SoundboardTrim | null | undefined,
    emoji: string | null | undefined,
    volume: number | string | null | undefined,
    by: string | null | undefined,
    local: boolean,
  ): SoundboardClip {
    return {
      id,
      url,
      label,
      trim: trim ?? null,
      playable: true,
      error: null,
      emoji: emoji ?? null,
      volume: Number(volume ?? 1),
      by: by ?? null,
      local,
      serverId: this.sid,
    };
  }

  decodeClip(clip: SoundboardClip): void {
    void clip;
  }

  applyTrim(
    clip: SoundboardClip,
    trim: SoundboardTrim | null | undefined,
  ): void {
    void clip;
    void trim;
  }

  setRegistryForServer(
    sid: string,
    registry: SoundboardRegistryInput[],
    persist?: boolean,
  ): void {
    void sid;
    void registry;
    void persist;
  }

  hydrateCache(sid: string): boolean {
    return !!sid;
  }

  applyCachedMutation(
    sid: string,
    fn: (base: SoundboardRegistryInput[]) => SoundboardRegistryInput[],
  ): void {
    void sid;
    void fn;
  }

  hasClipsFor(sid: string): boolean {
    return !!sid && this.clipList.length > 0;
  }

  patch(aid: string, fields: SoundboardClipFields): Promise<unknown> {
    this.patches.push([aid, fields]);
    return Promise.resolve(undefined);
  }

  setTrim(aid: string, trim: SoundboardTrim | null): Promise<unknown> {
    this.trimAids.push([aid, trim]);
    return Promise.resolve(undefined);
  }

  remove(aid: string): Promise<unknown> {
    this.removes.push(aid);
    return Promise.resolve(undefined);
  }

  order(aids: string[]): Promise<unknown> {
    this.orders.push(aids);
    return Promise.resolve(undefined);
  }

  reorderAids(aids: string[], dragAid: string, targetId: string): string[] {
    this.reorders.push([aids, dragAid, targetId]);
    return aids;
  }

  upload(
    file: SoundboardUploadFile,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown> {
    this.uploads.push(file);
    this.uploadHooks.push(hooks);
    return Promise.resolve(undefined);
  }

  uploadRegion(
    file: SoundboardUploadFile,
    sid: string,
    trim?: SoundboardTrim | null,
    duration?: number | null,
  ): Promise<unknown> {
    void file;
    void sid;
    void trim;
    void duration;
    return Promise.resolve(undefined);
  }

  uploadDecoded(
    file: SoundboardUploadFile,
    sid: string,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown> {
    void file;
    void sid;
    void hooks;
    return Promise.resolve(undefined);
  }

  rights(): boolean {
    if (this.throwing("rights")) throw new Error("rights");
    return this.rightsOn;
  }

  serverId(): string | null {
    return this.sid;
  }

  currentServerId(): string | null {
    return this.sid;
  }

  routeServerId(): string | null {
    return this.sid;
  }

  serverIdOf(
    channel: SoundboardVoiceChannelView | null | undefined,
  ): string | null {
    return channel && channel.serverId ? channel.serverId : null;
  }

  sbVolume(): number {
    return 1;
  }

  outVolume(): number {
    return 1;
  }

  sbMuted(): boolean {
    return false;
  }

  isDeafened(): boolean {
    return false;
  }

  rtcState(): string {
    if (this.throwing("rtcState")) throw new Error("rtc");
    return this.rtc;
  }

  localParticipant(): SoundboardLocalParticipant | null {
    return this.participant;
  }

  killSwitch(): boolean {
    return false;
  }

  isTrack(ref: unknown): boolean {
    return ref === "stoat-soundboard";
  }

  volumeFor(): number {
    return 1;
  }

  mutedFor(): boolean {
    return false;
  }

  userOf(uid: string): SoundboardUser | null {
    return this.users.get(uid) ?? null;
  }

  initialsOf(uid: string): string {
    const user = this.users.get(uid);
    const name = user?.displayName || user?.name || uid;
    return name.slice(0, 2).toUpperCase();
  }

  byLabelOf(uid: string): string {
    return this.users.get(uid)?.displayName ?? uid;
  }

  byTitleOf(uid: string): string {
    return this.users.get(uid)?.name ?? uid;
  }

  frequentClips(): FrequentRanked[] {
    return [];
  }

  frequentBump(id: string): void {
    void id;
  }

  freqCollapsed(): boolean {
    return false;
  }

  freqToggle(): void {}

  status(msg?: string): string {
    if (msg !== undefined) this.statusMsg = msg;
    return this.statusMsg;
  }

  subscribe(listener: () => void): () => void {
    this.subscribes++;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notify(): void {
    for (const listener of Array.from(this.listeners)) listener();
  }

  attachRoomPushListener(
    room: SoundboardRoom | null | undefined,
    onChanged?: () => void,
  ): void {
    void room;
    if (onChanged) this.roomChanged = onChanged;
  }

  detachRoomPushListener(): void {}

  ensurePushListener(): void {
    this.pushChecks++;
    if (this.throwing("ensurePushListener")) throw new Error("push");
  }

  applyGain(): void {
    this.applyGains++;
    if (this.throwing("applyGain")) throw new Error("gain");
  }

  gainValue(): number {
    return 1;
  }

  previewBase(clip: SoundboardClip | null | undefined): number {
    return clip ? clip.volume : 1;
  }

  lastRefreshAt(): number {
    return this.refreshAt;
  }

  dispose(): void {
    this.trace.push("engine");
    this.disposes++;
  }
}

/** The panel the installer builds */
class FakePanel implements SoundboardPanel {
  trace: string[];
  ensuredButtons = 0;
  syncs = 0;
  positions = 0;
  opens = 0;
  closes = 0;
  toggles = 0;
  builds = 0;
  styles = 0;
  renders = 0;
  starts = 0;
  disposes = 0;
  dialogOpen = false;
  open = false;

  constructor(trace: string[]) {
    this.trace = trace;
  }

  ensureStyle(): void {
    this.styles++;
  }

  ensureButton(): void {
    this.ensuredButtons++;
  }

  buildPanel(): void {
    this.builds++;
  }

  openPanel(): void {
    this.opens++;
    this.open = true;
  }

  closePanel(): void {
    this.closes++;
    this.open = false;
  }

  togglePanel(): void {
    this.toggles++;
  }

  positionPanel(): void {
    this.positions++;
  }

  syncPanel(): void {
    this.syncs++;
  }

  render(): void {
    this.renders++;
  }

  renderList(): void {
    void 0;
  }

  renderVolume(): void {
    void 0;
  }

  renderStatus(): void {
    void 0;
  }

  start(): void {
    this.starts++;
  }

  dispose(): void {
    this.trace.push("panel");
    this.disposes++;
  }

  isOpen(): boolean {
    return this.open;
  }

  setDialogsOpen(open: boolean): void {
    this.dialogOpen = open;
  }

  panel(): HTMLElement | null {
    return null;
  }

  button(): HTMLElement | null {
    return null;
  }
}

/** The settings slice the installer builds around the panel */
class FakeSettings implements SoundboardSettings {
  trace: string[];
  sectionSyncs = 0;
  openSectionCalls = 0;
  closeSectionCalls = 0;
  toggleSectionCalls = 0;
  renderCalls = 0;
  renderCards = 0;
  editorClips: SoundboardClip[] = [];
  confirmFiles: SoundboardUploadFile[] = [];
  trimCalls: Array<[number, SoundboardUploadFile]> = [];
  uploadFiles: SoundboardUploadFile[] = [];
  starts = 0;
  disposes = 0;
  open = false;
  dialogOpen = false;

  constructor(trace: string[]) {
    this.trace = trace;
  }

  sectionSync(): void {
    this.sectionSyncs++;
  }

  openSection(): void {
    this.openSectionCalls++;
    this.open = true;
  }

  closeSection(): void {
    this.closeSectionCalls++;
    this.open = false;
  }

  toggleSection(): void {
    this.toggleSectionCalls++;
  }

  render(): void {
    this.renderCalls++;
  }

  renderCard(): void {
    this.renderCards++;
  }

  openClipEditor(clip: SoundboardClip): void {
    this.editorClips.push(clip);
  }

  askUploadConfirm(file: SoundboardUploadFile): Promise<boolean> {
    this.confirmFiles.push(file);
    return Promise.resolve(true);
  }

  askTrim(
    duration: number,
    file: SoundboardUploadFile,
  ): Promise<SoundboardTrim | null> {
    this.trimCalls.push([duration, file]);
    return Promise.resolve({ start: 0, end: duration });
  }

  uploadFile(file: SoundboardUploadFile): void {
    this.uploadFiles.push(file);
  }

  start(): void {
    this.starts++;
  }

  dispose(): void {
    this.trace.push("settings");
    this.disposes++;
  }

  isOpen(): boolean {
    return this.open;
  }

  setDialogsOpen(open: boolean): void {
    this.dialogOpen = open;
  }

  row(): HTMLElement | null {
    return null;
  }

  card(): HTMLElement | null {
    return null;
  }
}

/** Everything one installer instance can be asserted against */
interface Harness {
  globals: StoatSoundboardGlobals;
  engine: FakeEngine;
  panel: FakePanel;
  settings: FakeSettings;
  ticks: Array<[() => void, number]>;
  frames: Array<() => void>;
  clears: IntervalHandle[];
  roots: Array<[Element | null, () => void]>;
  state: { builds: number; unobserves: number };
  trace: string[];
  deps: {
    panel: SoundboardPanelDeps | null;
    settings: SoundboardSettingsDeps | null;
  };
  installer: StoatSoundboardInstaller;
  install(): StoatSoundboardApi;
  tick(ms: number): void;
  framesRun(): void;
  mutate(): void;
}

/** One installer, its fakes and a scheduler that records instead of runs */
function createHarness(): Harness {
  const globals: StoatSoundboardGlobals = {};
  const trace: string[] = [];
  const engine = new FakeEngine(trace);
  const panel = new FakePanel(trace);
  const settings = new FakeSettings(trace);
  const ticks: Array<[() => void, number]> = [];
  const frames: Array<() => void> = [];
  const clears: IntervalHandle[] = [];
  const roots: Array<[Element | null, () => void]> = [];
  const state = { builds: 0, unobserves: 0 };
  const deps: Harness["deps"] = { panel: null, settings: null };

  const installer = createSoundboardInstaller({
    globals: () => globals,
    document,
    scheduler: {
      interval: (fn, ms) => {
        ticks.push([fn, ms]);
        return setInterval(fn, ms);
      },
      clear: (handle) => {
        clears.push(handle);
        clearInterval(handle);
      },
      frame: (fn) => {
        frames.push(fn);
      },
    },
    createEngine: () => {
      state.builds++;
      return engine;
    },
    createPanel: (eng, panelDeps) => {
      deps.panel = panelDeps;
      void eng;
      return panel;
    },
    createSettings: (eng, settingsDeps) => {
      deps.settings = settingsDeps;
      void eng;
      return settings;
    },
    observe: (root, onMutate) => {
      roots.push([root, onMutate]);
      return () => {
        state.unobserves++;
      };
    },
  });

  return {
    globals,
    engine,
    panel,
    settings,
    ticks,
    frames,
    clears,
    roots,
    state,
    deps,
    trace,
    installer,
    install() {
      return installer.install();
    },
    tick(ms: number) {
      for (const [fn, at] of ticks) if (at === ms) fn();
    },
    framesRun() {
      for (const fn of frames.splice(0)) fn();
    },
    mutate() {
      for (const [, onMutate] of roots) onMutate();
    },
  };
}

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers();
  h = createHarness();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the published global", () => {
  test("publishes the patch's keys, in the patch's order", () => {
    const api = h.install();
    expect(Object.keys(api)).toEqual([
      "isTrack",
      "volumeFor",
      "mutedFor",
      "serverId",
      "currentServerId",
      "refresh",
      "clips",
      "play",
      "stop",
      "upload",
      "openPanel",
      "closePanel",
      "status",
      "registry",
      "preview",
      "previewState",
      "rights",
      "patch",
      "setTrim",
      "remove",
      "order",
      "openSettings",
      "closeSettings",
      "settingsOpen",
    ]);
    expect(h.globals.__stoatSoundboard).toBe(api);
  });

  test("delegates the read-only getters to the engine", () => {
    const api = h.install();
    h.engine.clipList = [clip("c1")];
    h.engine.registryRows = [{ aid: "r1", label: "registry" }];
    h.engine.sid = "srv-9";
    h.engine.rightsOn = false;
    h.engine.statusMsg = "";

    expect(api.clips()).toBe(h.engine.clipList);
    expect(api.registry()).toBe(h.engine.registryRows);
    expect(api.serverId()).toBe("srv-9");
    expect(api.currentServerId()).toBe("srv-9");
    expect(api.rights()).toBe(false);
    expect(api.isTrack("stoat-soundboard")).toBe(true);
    expect(api.volumeFor()).toBe(1);
    expect(api.mutedFor()).toBe(false);
    expect(api.status("hello")).toBe("hello");
    expect(h.engine.statusMsg).toBe("hello");
  });

  test("delegates previewState and the playback calls", () => {
    const api = h.install();
    const preview = h.engine.previewState();
    expect(preview).toBeNull();

    const c = clip("c2");
    api.preview(c);
    expect(h.engine.previews).toEqual([c]);
    expect(api.previewState()).toBe(h.engine.previewState());

    api.play(c);
    expect(h.engine.plays).toEqual([c]);
    api.stop();
    expect(h.engine.playingClip()).toBeNull();
  });

  test("delegates patch, trim, remove and order", async () => {
    const api = h.install();
    const fields: SoundboardClipFields = { label: "renamed" };
    const trim: SoundboardTrim = { start: 1, end: 2 };

    await api.patch("a1", fields);
    await api.setTrim("a1", trim);
    await api.remove("a1");
    await api.order(["a1", "a2"]);

    expect(h.engine.patches).toEqual([["a1", fields]]);
    expect(h.engine.trimAids).toEqual([["a1", trim]]);
    expect(h.engine.removes).toEqual(["a1"]);
    expect(h.engine.orders).toEqual([["a1", "a2"]]);
  });

  test("opens and closes the panel through the panel", () => {
    const api = h.install();
    api.openPanel();
    expect(h.panel.opens).toBe(1);
    api.closePanel();
    expect(h.panel.closes).toBe(1);
    expect(api.settingsOpen()).toBe(false);
  });

  test("opens and closes the settings section", () => {
    const api = h.install();
    api.openSettings();
    expect(h.settings.openSectionCalls).toBe(1);
    expect(api.settingsOpen()).toBe(true);
    api.closeSettings();
    expect(h.settings.closeSectionCalls).toBe(1);
    expect(api.settingsOpen()).toBe(false);
  });

  test("routes upload through the settings dialogs", async () => {
    const api = h.install();
    const file = uploadFile("ding.wav");

    const pending = api.upload(file);
    const hooks = h.engine.uploadHooks[0];
    expect(h.engine.uploads).toEqual([file]);
    expect(hooks).toBeTruthy();
    expect(hooks && typeof hooks.confirm).toBe("function");
    expect(hooks && typeof hooks.askTrim).toBe("function");

    expect(await hooks?.confirm?.(file)).toBe(true);
    expect(h.settings.confirmFiles).toEqual([file]);
    expect(await hooks?.askTrim?.(12)).toEqual({ start: 0, end: 12 });
    await pending;
  });

  test("askTrim hands the file back to the settings dialog", async () => {
    const api = h.install();
    const file = uploadFile("ding.wav");
    const hooks = h.engine.uploadHooks;

    api.upload(file);
    await hooks[0]?.askTrim?.(9);

    expect(h.settings.trimCalls).toEqual([[9, file]]);
  });
});

describe("install", () => {
  test("builds the engine, the panel and the settings around it", () => {
    h.install();
    expect(h.state.builds).toBe(1);
    expect(h.installer.engine()).toBe(h.engine);
    expect(h.installer.panel()).toBe(h.panel);
    expect(h.installer.settings()).toBe(h.settings);
  });

  test("hands the panel the voice store, the upload hook and the card refresh", () => {
    const store = { soundboardVolume: 0.5, soundboardMuted: true };
    h.globals.__stoatVoiceStore = store;
    h.install();

    const deps = h.deps.panel;
    expect(deps && typeof deps.store).toBe("function");
    expect(deps?.store?.()).toBe(store);
    expect(deps?.uploadFile?.(uploadFile("a.wav"))).toBe(undefined);
    expect(h.settings.uploadFiles.map((f) => f.name)).toEqual(["a.wav"]);
    expect(h.panel.renders).toBe(0);
    deps?.onRender?.();
    expect(h.settings.renderCards).toBe(1);
  });

  test("hands the settings the panel", () => {
    h.install();
    expect(h.deps.settings?.panel).toBe(h.panel);
    expect(h.deps.settings?.onRender).toBeUndefined();
  });

  test("is a no-op the second time it runs", () => {
    const first = h.install();
    h.install();
    expect(h.state.builds).toBe(1);
    expect(h.ticks.length).toBe(3);
    expect(h.roots.length).toBe(1);
    expect(h.globals.__stoatSoundboard).toBe(first);
  });

  test("keeps an object something else published", () => {
    const foreign = { marker: true } as unknown as StoatSoundboardApi;
    h.globals.__stoatSoundboard = foreign;
    expect(h.installer.install()).toBe(foreign);
    expect(h.state.builds).toBe(0);
    expect(h.ticks.length).toBe(0);
  });

  test("rebuilds after dispose", () => {
    h.install();
    h.installer.dispose();
    const again = h.install();
    expect(h.state.builds).toBe(2);
    expect(h.globals.__stoatSoundboard).toBe(again);
  });
});

describe("the 500 ms tick", () => {
  test("syncs the server context and publishes the rights", () => {
    h.install();
    h.engine.sid = null;
    h.engine.rightsOn = false;
    h.tick(500);
    expect(h.engine.syncCalls).toBe(1);
    expect(h.globals.__stoatSbRights).toBe(false);
  });

  test("refreshes when the server context changed", () => {
    h.install();
    h.engine.refreshes = 0;
    h.engine.sid = "srv-2";
    h.tick(500);
    expect(h.engine.refreshes).toBe(1);
  });

  test("refreshes when the call is stale, and not when it is recent", () => {
    h.install();
    h.engine.refreshes = 0;
    h.engine.sid = null;
    h.engine.rtc = "CONNECTED";
    h.engine.refreshAt = Date.now() - 46000;
    h.tick(500);
    expect(h.engine.refreshes).toBe(1);

    h.engine.refreshAt = Date.now() - 1000;
    h.tick(500);
    expect(h.engine.refreshes).toBe(1);
  });

  test("does not refresh a stale call that is not connected", () => {
    h.install();
    h.engine.refreshes = 0;
    h.engine.sid = null;
    h.engine.rtc = "CONNECTED";
    h.engine.refreshAt = Date.now() - 60000;
    h.tick(500);
    expect(h.engine.refreshes).toBe(1);

    h.engine.rtc = "DISCONNECTED";
    h.engine.refreshAt = Date.now() - 60000;
    h.tick(500);
    expect(h.engine.refreshes).toBe(1);
  });

  test("re-places the button, the listener, the panel and the gain", () => {
    h.install();
    h.tick(500);
    expect(h.panel.ensuredButtons).toBe(2);
    expect(h.engine.pushChecks).toBe(2);
    expect(h.panel.syncs).toBe(1);
    expect(h.engine.applyGains).toBe(1);
  });

  test("positions the panel only while it is open", () => {
    h.install();
    h.tick(500);
    expect(h.panel.positions).toBe(0);

    h.panel.open = true;
    h.tick(500);
    expect(h.panel.positions).toBe(1);
  });

  test("a throwing engine call is caught, and the tick stops there", () => {
    h.install();
    h.engine.boom.add("ensurePushListener");
    expect(() => h.tick(500)).not.toThrow();
    expect(h.panel.ensuredButtons).toBe(2);
    expect(h.panel.syncs).toBe(0);
  });

  test("the rights write catches on its own", () => {
    h.install();
    expect(h.globals.__stoatSbRights).toBe(true);
    h.engine.boom.add("rights");
    expect(() => h.tick(500)).not.toThrow();
    expect(h.globals.__stoatSbRights).toBe(true);
    expect(h.panel.syncs).toBe(1);
  });
});

describe("the 100 ms tick", () => {
  test("refreshes once when the call starts", () => {
    h.install();
    h.engine.rtc = "DISCONNECTED";
    h.engine.refreshes = 0;
    h.tick(100);
    expect(h.engine.refreshes).toBe(0);

    h.engine.rtc = "CONNECTED";
    h.tick(100);
    expect(h.engine.refreshes).toBe(1);
  });

  test("does not refresh again while the call stays up", () => {
    h.install();
    h.tick(100);
    expect(h.engine.refreshes).toBe(1);
    h.tick(100);
    expect(h.engine.refreshes).toBe(1);
  });

  test("re-places the button and the listener every tick", () => {
    h.install();
    h.tick(100);
    expect(h.panel.ensuredButtons).toBe(2);
    expect(h.engine.pushChecks).toBe(2);
  });
});

describe("the 1000 ms tick", () => {
  test("syncs the settings section", () => {
    h.install();
    h.tick(1000);
    expect(h.settings.sectionSyncs).toBe(1);
  });
});

describe("the mutation observer", () => {
  test("watches the body", () => {
    h.install();
    expect(h.roots.length).toBe(1);
    expect(h.roots[0][0]).toBe(document.body);
  });

  test("batches a burst of mutations into one frame", () => {
    h.install();
    h.mutate();
    h.mutate();
    h.mutate();
    expect(h.frames.length).toBe(1);
    expect(h.panel.ensuredButtons).toBe(1);
  });

  test("the frame places the button, the listener and the settings row", () => {
    h.install();
    h.mutate();
    h.framesRun();
    expect(h.panel.ensuredButtons).toBe(2);
    expect(h.engine.pushChecks).toBe(2);
    expect(h.settings.sectionSyncs).toBe(1);
  });

  test("schedules again after the frame ran", () => {
    h.install();
    h.mutate();
    h.framesRun();
    expect(h.frames.length).toBe(0);
    h.mutate();
    expect(h.frames.length).toBe(1);
  });

  test("a throwing engine call does not kill the frame", () => {
    h.install();
    h.engine.boom.add("ensurePushListener");
    h.mutate();
    expect(() => h.framesRun()).not.toThrow();
    expect(h.settings.sectionSyncs).toBe(1);
  });
});

describe("engine notifications", () => {
  test("refreshes the card when the engine notifies", () => {
    h.install();
    expect(h.engine.listeners.size).toBe(1);
    h.engine.notify();
    expect(h.settings.renderCards).toBe(1);
  });

  test("stops refreshing the card after dispose", () => {
    h.install();
    h.installer.dispose();
    expect(h.engine.listeners.size).toBe(0);
    h.engine.notify();
    expect(h.settings.renderCards).toBe(0);
  });
});

describe("startup", () => {
  test("places the button, the listener and the rights", () => {
    h.engine.rightsOn = true;
    h.install();
    expect(h.panel.ensuredButtons).toBe(1);
    expect(h.engine.pushChecks).toBe(1);
    expect(h.globals.__stoatSbRights).toBe(true);
  });

  test("refreshes only when a server is already selected", () => {
    h.engine.sid = null;
    h.install();
    expect(h.engine.refreshes).toBe(0);

    h.engine.sid = "srv-3";
    h.installer.dispose();
    h.install();
    expect(h.engine.refreshes).toBe(1);
  });

  test("arms the three ticks", () => {
    h.install();
    expect(h.ticks.map(([, ms]) => ms)).toEqual([500, 100, 1000]);
  });
});

describe("dispose", () => {
  test("clears the ticks, disconnects the observer and unsubscribes", () => {
    h.install();
    h.installer.dispose();
    expect(h.clears.length).toBe(3);
    expect(h.state.unobserves).toBe(1);
    expect(h.engine.listeners.size).toBe(0);
  });

  test("unwinds settings, then the panel, then the engine", () => {
    h.install();
    h.installer.dispose();
    expect(h.trace).toEqual(["settings", "panel", "engine"]);
    expect(h.settings.disposes).toBe(1);
    expect(h.panel.disposes).toBe(1);
    expect(h.engine.disposes).toBe(1);
  });

  test("drops the published object and the handles", () => {
    h.install();
    h.installer.dispose();
    expect(h.globals.__stoatSoundboard).toBeUndefined();
    expect(h.installer.api()).toBeNull();
    expect(h.installer.engine()).toBeNull();
    expect(h.installer.panel()).toBeNull();
    expect(h.installer.settings()).toBeNull();
  });

  test("leaves an object something else published alone", () => {
    const foreign = { marker: true } as unknown as StoatSoundboardApi;
    h.install();
    h.globals.__stoatSoundboard = foreign;
    h.installer.dispose();
    expect(h.globals.__stoatSoundboard).toBe(foreign);
  });

  test("clears the ticks once", () => {
    h.install();
    h.installer.dispose();
    h.installer.dispose();
    expect(h.clears.length).toBe(3);
  });
});

describe("installStoatSoundboard", () => {
  const win = () => window as unknown as StoatSoundboardGlobals;

  test("the import-time install published the patch's keys", () => {
    const api = win().__stoatSoundboard;
    expect(api).toBeTruthy();
    expect(api && Object.keys(api).length).toBe(24);
  });

  test("publishes on window with the default globals", () => {
    win().__stoatSoundboard = undefined;
    const installer = installStoatSoundboard({
      createEngine: () => h.engine,
      createPanel: (eng) => {
        void eng;
        return h.panel;
      },
      createSettings: (eng) => {
        void eng;
        return h.settings;
      },
    });
    const api = win().__stoatSoundboard;
    expect(api).toBe(installer.api());
    expect(installer.engine()).toBe(h.engine);
    installer.dispose();
    expect(win().__stoatSoundboard).toBeUndefined();
  });

  test("keeps the object already published on window", () => {
    const foreign = { marker: true } as unknown as StoatSoundboardApi;
    win().__stoatSoundboard = foreign;
    const spy = vi.spyOn(globalThis, "setInterval");
    const installer = installStoatSoundboard();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(installer.api()).toBe(foreign);
    expect(installer.engine()).toBeNull();
  });
});
