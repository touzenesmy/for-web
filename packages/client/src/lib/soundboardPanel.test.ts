/**
 * @vitest-environment jsdom
 *
 * Panel behaviour: the call-bar button, the panel DOM and its controls, the clip
 * grid the patch built inside `renderList`, placement against the button, and the
 * listeners the factory arms. The fake engine below is the whole outside world the
 * panel touches, so a test can assert the panel wrote the voice store, called
 * `upload`, or stopped a preview without building the audio graph the engine owns.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";

import type { SoundboardTrim } from "./soundboardCore";
import { TRACK_NAME } from "./soundboardCore";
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
  SoundboardVoiceStore,
} from "./soundboardEngine";
import type { SoundboardPanel, SoundboardPanelDeps } from "./soundboardPanel";
import { STYLE_ID, createSoundboardPanel } from "./soundboardPanel";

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

/** One clip row, with the panel-relevant fields defaulted */
function clip(
  id: string,
  overrides: Partial<SoundboardClip> = {},
): SoundboardClip {
  return {
    id,
    url: "https://cdn.stoat.dev/" + id,
    label: "clip " + id,
    trim: null,
    playable: true,
    error: null,
    emoji: "🔊",
    volume: 1,
    by: null,
    local: false,
    serverId: "srv-1",
    duration: 1.5,
    ...overrides,
  };
}

/** The engine the panel drives: every member the interface names, stubbed */
class FakeEngine implements SoundboardEngine {
  clipList: SoundboardClip[] = [];
  frequent: FrequentRanked[] = [];
  store: SoundboardVoiceStore = {};
  currentPreview: SoundboardPreview | null = null;
  liveClip: SoundboardClip | null = null;
  listeners = new Set<() => void>();
  statusMsg = "";
  rtc = "CONNECTED";
  kill = false;
  sid: string | null = "srv-1";
  collapsed = false;
  rightsOn = true;
  users = new Map<string, SoundboardUser>();
  participant: SoundboardLocalParticipant | null = null;
  roomChanged: (() => void) | null = null;
  persist: boolean | undefined;
  registryLen = 0;

  refreshes = 0;
  previewStops = 0;
  stops = 0;
  applyGains = 0;
  freqToggles = 0;
  subscribes = 0;
  clearServerCalls = 0;
  syncCalls = 0;
  pushChecks = 0;
  disposes = 0;
  bumps: string[] = [];
  refusePlay = false;
  plays: SoundboardClip[] = [];
  previews: SoundboardClip[] = [];
  uploads: SoundboardUploadFile[] = [];
  uploadHooks: Array<SoundboardUploadHooks | undefined> = [];
  uploadRegions: Array<
    [
      SoundboardUploadFile,
      string,
      SoundboardTrim | null | undefined,
      number | null | undefined,
    ]
  > = [];
  uploadDecodedCalls: Array<
    [SoundboardUploadFile, string, SoundboardUploadHooks | undefined]
  > = [];
  decodeCalls: SoundboardClip[] = [];
  trimCalls: Array<[SoundboardClip, SoundboardTrim | null | undefined]> = [];
  patches: Array<[string, SoundboardClipFields]> = [];
  trimAids: Array<[string, SoundboardTrim | null]> = [];
  removes: string[] = [];
  orders: string[][] = [];
  reorders: Array<[string[], string, string]> = [];
  registrySids: string[] = [];
  mutations: string[] = [];
  hydrated: string[] = [];
  rooms: Array<SoundboardRoom | null | undefined> = [];
  clipEntries: Array<[string, string, string]> = [];
  clipByIds: string[] = [];

  play(clip: SoundboardClip): void {
    this.plays.push(clip);
    this.currentPreview = null;
    if (this.refusePlay) {
      this.notify();
      return;
    }
    if (this.liveClip === clip) {
      this.liveClip = null;
      this.notify();
      return;
    }
    this.liveClip = clip;
    this.notify();
  }

  stop(): void {
    this.stops++;
    this.liveClip = null;
    this.notify();
  }

  playingClip(): SoundboardClip | null {
    return this.liveClip;
  }

  preview(clip: SoundboardClip): void {
    this.previews.push(clip);
    this.liveClip = null;
    this.currentPreview = {
      clip,
      src: fakeSrc(),
      gain: fakeGain(),
      analyser: fakeAnalyser(),
      tap: fakeGain(),
      vol: 1,
    };
    this.notify();
  }

  previewStop(): void {
    this.previewStops++;
    this.currentPreview = null;
    this.notify();
  }

  previewState(): SoundboardPreview | null {
    return this.currentPreview;
  }

  setPreviewVolume(vol: number): void {
    if (this.currentPreview) this.currentPreview.vol = vol;
  }

  refresh(): Promise<unknown> {
    this.refreshes++;
    return Promise.resolve(undefined);
  }

  syncServerContext(): boolean {
    this.syncCalls++;
    return this.sid !== null;
  }

  clearServerState(): void {
    this.clearServerCalls++;
    this.clipList = [];
    this.frequent = [];
  }

  clips(): SoundboardClip[] {
    return this.clipList;
  }

  registry(): SoundboardRegistryInput[] | null {
    return null;
  }

  clipById(id: string): SoundboardClip | null {
    this.clipByIds.push(id);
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
    this.clipEntries.push([id, url, label]);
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
    this.decodeCalls.push(clip);
  }

  applyTrim(
    clip: SoundboardClip,
    trim: SoundboardTrim | null | undefined,
  ): void {
    this.trimCalls.push([clip, trim]);
  }

  setRegistryForServer(
    sid: string,
    registry: SoundboardRegistryInput[],
    persist?: boolean,
  ): void {
    this.registrySids.push(sid);
    this.registryLen = registry.length;
    this.persist = persist;
  }

  hydrateCache(sid: string): boolean {
    this.hydrated.push(sid);
    return true;
  }

  applyCachedMutation(
    sid: string,
    fn: (base: SoundboardRegistryInput[]) => SoundboardRegistryInput[],
  ): void {
    this.mutations.push(sid + ":" + fn(this.registry() ?? []).length);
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
    this.uploadRegions.push([file, sid, trim, duration]);
    return Promise.resolve(undefined);
  }

  uploadDecoded(
    file: SoundboardUploadFile,
    sid: string,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown> {
    this.uploadDecodedCalls.push([file, sid, hooks]);
    return Promise.resolve(undefined);
  }

  rights(): boolean {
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
    return this.store.soundboardVolume ?? 1;
  }

  outVolume(): number {
    return this.store.outputVolume ?? 1;
  }

  sbMuted(): boolean {
    return !!this.store.soundboardMuted;
  }

  isDeafened(): boolean {
    return !!this.store.deafen;
  }

  rtcState(): string {
    return this.rtc;
  }

  localParticipant(): SoundboardLocalParticipant | null {
    return this.participant;
  }

  killSwitch(): boolean {
    return this.kill;
  }

  isTrack(ref: unknown): boolean {
    return ref === TRACK_NAME;
  }

  volumeFor(): number {
    return this.sbMuted() ? 0 : this.sbVolume();
  }

  mutedFor(): boolean {
    return this.sbMuted();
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
    return this.frequent;
  }

  frequentBump(id: string): void {
    this.bumps.push(id);
  }

  freqCollapsed(): boolean {
    return this.collapsed;
  }

  freqToggle(): void {
    this.collapsed = !this.collapsed;
    this.freqToggles++;
    this.notify();
  }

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
    this.rooms.push(room);
    if (onChanged) this.roomChanged = onChanged;
  }

  detachRoomPushListener(): void {
    this.rooms.push(null);
  }

  ensurePushListener(): void {
    this.pushChecks++;
  }

  applyGain(): void {
    this.applyGains++;
  }

  gainValue(): number {
    return 1;
  }

  previewBase(clip: SoundboardClip | null | undefined): number {
    return clip ? clip.volume : 1;
  }

  lastRefreshAt(): number {
    return this.refreshes;
  }

  dispose(): void {
    this.disposes++;
  }
}

/** The call bar the button is injected into, with the `call_end` icon in it */
function callBar(): { bar: HTMLElement; end: HTMLElement } {
  const bar = document.createElement("div");
  bar.className = "callbar";
  const end = document.createElement("button");
  end.className = "callbar-btn";
  const icon = document.createElement("span");
  icon.className = "material-symbols-outlined";
  icon.textContent = "call_end";
  end.appendChild(icon);
  bar.appendChild(end);
  document.body.appendChild(bar);
  return { bar, end };
}

/** Mount a panel against the fake engine, with the style and the button in place */
function mount(deps?: SoundboardPanelDeps): SoundboardPanel {
  if (!document.querySelector(".callbar-btn")) callBar();
  const panel = createSoundboardPanel(engine, {
    store: () => engine.store,
    ...deps,
  });
  panel.ensureStyle();
  panel.ensureButton();
  return panel;
}

/** The element an id points at */
function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error("no element with id " + id);
  return el;
}

/** The input an id points at */
function inputById(id: string): HTMLInputElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLInputElement))
    throw new Error("no input with id " + id);
  return el;
}

/** The soundboard button */
function sbBtn(): HTMLElement {
  return byId("stoat-soundboard-btn");
}

/** The soundboard button, when it may be absent */
function sbBtnOrNull(): HTMLElement | null {
  return document.getElementById("stoat-soundboard-btn");
}

/** The panel element */
function panelEl(): HTMLElement {
  return byId("stoat-soundboard-panel");
}

/** The tiles in a subtree, in DOM order */
function tilesIn(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(".sb-tile"));
}

/** The tile carrying one clip id */
function tileFor(id: string): HTMLElement {
  const tile = document.querySelector<HTMLElement>(
    '#stoat-soundboard-list .sb-tile[data-stoat-soundboard-clip="' + id + '"]',
  );
  if (!tile) throw new Error("no tile for " + id);
  return tile;
}

/** The upload label the panel keeps as the first control of its row */
function addEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    "#stoat-soundboard-panel .sb-add",
  );
  if (!el) throw new Error("no upload control");
  return el;
}

/** The one element matching a selector */
function one(root: Element, sel: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error("no " + sel);
  return el;
}

/** The Server Sounds grid: the only direct child grid of the list */
function serverGrid(): Element {
  const list = byId("stoat-soundboard-list");
  for (const child of Array.from(list.children)) {
    if (child.getAttribute("class") === "sb-grid") return child;
  }
  throw new Error("no server grid");
}

/** An element's text, never null */
function textOf(el: Element | null): string {
  return el ? (el.textContent ?? "") : "";
}

/** Dispatch a click that bubbles and can be cancelled */
function click(el: Element): void {
  el.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
}

/** Where the panel thinks the button is */
function stubRect(
  el: HTMLElement,
  r: { top: number; left: number; bottom: number; right: number },
): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      top: r.top,
      left: r.left,
      bottom: r.bottom,
      right: r.right,
      width: r.right - r.left,
      height: r.bottom - r.top,
      x: r.left,
      y: r.top,
    }),
  });
}

/** jsdom lays everything out at 0x0, so the panel height is stubbed */
function stubHeight(el: HTMLElement, h: number): void {
  Object.defineProperty(el, "offsetHeight", {
    configurable: true,
    get: () => h,
  });
}

/** jsdom reports a 1024x768 viewport whatever the test set */
function stubViewport(w: number, h: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: h,
  });
}

/** A dialog the panel does not own, with something clickable inside it */
function dialogBox(id: string): HTMLElement {
  const box = document.createElement("div");
  box.id = id;
  const inner = document.createElement("span");
  inner.textContent = "inside";
  box.appendChild(inner);
  document.body.appendChild(box);
  return inner;
}

let engine: FakeEngine;

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  stubViewport(1024, 800);
  engine = new FakeEngine();
  engine.clipList = [clip("a")];
});

describe("call-bar button", () => {
  test("is injected before the call_end button and copies its class", () => {
    const { bar } = callBar();
    const panel = mount();
    const btn = sbBtn();
    expect(bar.children.length).toBe(2);
    expect(bar.children[0]).toBe(btn);
    expect(btn.className).toBe("callbar-btn");
    expect(textOf(btn.querySelector(".material-symbols-outlined"))).toBe(
      "music_note",
    );
    expect(btn.getAttribute("aria-label")).toBe("Soundboard");
    expect(btn.title).toBe("Soundboard");
    expect(panel.button()).toBe(btn);
  });

  test("is not injected when there is no server or no clips", () => {
    const panel = mount();
    expect(sbBtnOrNull()).not.toBeNull();
    engine.sid = null;
    panel.ensureButton();
    expect(sbBtnOrNull()).toBeNull();
    engine.sid = "srv-1";
    panel.ensureButton();
    expect(sbBtnOrNull()).not.toBeNull();
    engine.clipList = [];
    panel.ensureButton();
    expect(sbBtnOrNull()).toBeNull();
  });

  test("is not injected while out of the call or killed", () => {
    const panel = mount();
    expect(sbBtnOrNull()).not.toBeNull();
    engine.rtc = "IDLE";
    panel.ensureButton();
    expect(sbBtnOrNull()).toBeNull();
    engine.rtc = "CONNECTED";
    panel.ensureButton();
    expect(sbBtnOrNull()).not.toBeNull();
    engine.kill = true;
    panel.ensureButton();
    expect(sbBtnOrNull()).toBeNull();
  });

  test("dropping the button for a lost call closes the open panel", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    expect(panel.isOpen()).toBe(true);
    engine.clipList = [];
    panel.ensureButton();
    expect(panel.isOpen()).toBe(false);
    expect(engine.previewStops).toBe(1);
    expect(sbBtnOrNull()).toBeNull();
  });

  test("is re-injected when the call bar re-rendered it away", () => {
    const panel = mount();
    const btn = sbBtn();
    const parent = btn.parentElement;
    if (!parent) throw new Error("no parent");
    parent.removeChild(btn);
    expect(sbBtnOrNull()).toBeNull();
    panel.ensureButton();
    const again = sbBtn();
    expect(again).not.toBe(btn);
    expect(document.querySelector(".callbar")?.children[0]).toBe(again);
  });

  test("clicking it toggles the panel", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    click(sbBtn());
    expect(panel.isOpen()).toBe(true);
    expect(panelEl()).not.toBeNull();
    click(sbBtn());
    expect(panel.isOpen()).toBe(false);
  });
});

describe("panel DOM", () => {
  test("holds the head, search, list, row and status in order", () => {
    const panel = mount();
    panel.openPanel();
    expect(
      Array.from(panelEl().children).map(
        (c) => c.id || c.getAttribute("class"),
      ),
    ).toEqual([
      "sb-head",
      "stoat-soundboard-search",
      "stoat-soundboard-list",
      "sb-row",
      "stoat-soundboard-status",
    ]);
    expect(textOf(one(panelEl(), ".sb-title"))).toBe("Soundboard");
    expect(textOf(byId("stoat-soundboard-refresh"))).toBe("Refresh");
    expect(inputById("stoat-soundboard-search").placeholder).toBe(
      "Search clips",
    );
    const row = one(panelEl(), ".sb-row");
    expect(row.children.length).toBe(4);
    expect(row.children[0].getAttribute("class")).toBe("sb-add");
    expect(textOf(row.children[0]).trim()).toBe("Upload clip");
    expect(row.children[1].id).toBe("stoat-soundboard-volume");
    expect(row.children[2].id).toBe("stoat-soundboard-volume-val");
    expect(row.children[3].id).toBe("stoat-soundboard-mute");
    expect(inputById("stoat-soundboard-upload").accept).toBe("audio/*");
    expect(inputById("stoat-soundboard-upload").type).toBe("file");
  });

  test("the range spans 0..200 in steps of 5", () => {
    mount().openPanel();
    const vol = inputById("stoat-soundboard-volume");
    expect(vol.type).toBe("range");
    expect(vol.min).toBe("0");
    expect(vol.max).toBe("200");
    expect(vol.step).toBe("5");
  });

  test("writes one style element, kept across mounts", () => {
    mount();
    mount();
    expect(document.querySelectorAll("#" + STYLE_ID).length).toBe(1);
    const css = document.getElementById(STYLE_ID)?.textContent ?? "";
    expect(css).toContain(
      "#stoat-soundboard-panel .sb-add input[type=file]{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0",
    );
    expect(css).toContain("button.sb-section[aria-expanded=false]");
    expect(css).toContain(
      ".sb-tile-meta{color:var(--md-sys-color-outline,#938f99);font-size:11px;}",
    );
  });

  test("appends the panel rules to a style element the settings slice wrote", () => {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = "#stoat-soundboard-tab.on{background:blue;}";
    document.head.appendChild(style);
    const panel = createSoundboardPanel(engine, {
      store: () => engine.store,
    });
    panel.openPanel();
    const css = document.getElementById(STYLE_ID)?.textContent ?? "";
    expect(css).toContain("#stoat-soundboard-tab.on{background:blue;}");
    expect(css).toContain("#stoat-soundboard-panel{");
    panel.ensureStyle();
    expect(document.querySelectorAll("#" + STYLE_ID).length).toBe(1);
    expect(document.getElementById(STYLE_ID)?.textContent).toBe(css);
  });

  test("does not append the panel rules to a style element it wrote itself", () => {
    const panel = createSoundboardPanel(engine, {
      store: () => engine.store,
    });
    panel.ensureStyle();
    const css = document.getElementById(STYLE_ID)?.textContent ?? "";
    panel.ensureStyle();
    expect(document.querySelectorAll("#" + STYLE_ID).length).toBe(1);
    expect(document.getElementById(STYLE_ID)?.textContent).toBe(css);
    expect(css).toContain("#stoat-soundboard-panel{");
  });

  test("the refresh button refreshes without closing the panel", () => {
    const panel = mount();
    panel.openPanel();
    expect(engine.refreshes).toBe(1);
    click(byId("stoat-soundboard-refresh"));
    expect(engine.refreshes).toBe(2);
    expect(panel.isOpen()).toBe(true);
  });
});

describe("upload", () => {
  test("uploads the picked file through the engine and resets the input", () => {
    mount().openPanel();
    const file: SoundboardUploadFile = {
      name: "boing.mp3",
      type: "audio/mpeg",
      size: 4,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    };
    const input = inputById("stoat-soundboard-upload");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(engine.uploads).toEqual([file]);
    expect(input.value).toBe("");
  });

  test("does nothing without a file, and prefers the injected uploadFile", () => {
    const seen: SoundboardUploadFile[] = [];
    mount({ uploadFile: (f) => seen.push(f) }).openPanel();
    const input = inputById("stoat-soundboard-upload");
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(engine.uploads).toEqual([]);
    expect(seen).toEqual([]);
    const file: SoundboardUploadFile = {
      name: "boing.mp3",
      size: 4,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    };
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(seen).toEqual([file]);
    expect(engine.uploads).toEqual([]);
  });

  test("keeps the upload control visible for a member who may customise", () => {
    engine.rightsOn = true;
    mount().openPanel();
    expect(getComputedStyle(addEl()).display).not.toBe("none");
  });

  test("hides the upload control for a plain member and shows it again", () => {
    const panel = mount();
    engine.rightsOn = false;
    panel.openPanel();
    expect(getComputedStyle(addEl()).display).toBe("none");
    engine.rightsOn = true;
    panel.render();
    expect(getComputedStyle(addEl()).display).not.toBe("none");
  });

  test("honours an injected rights reader over the engine", () => {
    let mayManage = false;
    engine.rightsOn = true;
    const panel = mount({ rights: () => mayManage });
    panel.openPanel();
    expect(getComputedStyle(addEl()).display).toBe("none");
    mayManage = true;
    panel.render();
    expect(getComputedStyle(addEl()).display).not.toBe("none");
  });
});

describe("clip list", () => {
  test("hints when there is no server, no clips, or no match", () => {
    engine.clipList = [];
    const panel = mount();
    panel.openPanel();
    engine.sid = null;
    panel.render();
    expect(textOf(byId("stoat-soundboard-list"))).toBe("No server selected");
    engine.sid = "srv-1";
    panel.render();
    expect(textOf(byId("stoat-soundboard-list"))).toBe("No audio clips yet");
    engine.clipList = [clip("a", { label: "boing" })];
    const search = inputById("stoat-soundboard-search");
    search.value = "zzz";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(textOf(byId("stoat-soundboard-list"))).toBe("No clips match zzz");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(tilesIn(serverGrid()).length).toBe(1);
  });

  test("renders tiles with a body, name, meta and Play/Preview actions", () => {
    engine.clipList = [clip("a"), clip("b")];
    mount().openPanel();
    expect(tilesIn(serverGrid()).length).toBe(2);
    const tile = tileFor("a");
    expect(tile.getAttribute("data-stoat-soundboard-clip")).toBe("a");
    const body = one(tile, ".sb-tile-body");
    expect(body.getAttribute("role")).toBe("button");
    expect(body.getAttribute("tabindex")).toBe("0");
    expect(body.getAttribute("aria-label")).toBe("Preview clip a");
    expect(textOf(one(tile, ".sb-tile-label"))).toBe("clip a");
    expect(textOf(one(tile, ".sb-emoji"))).toBe("🔊");
    expect(textOf(one(tile, ".sb-tile-meta"))).toBe("1.5s");
    const buttons = Array.from(tile.querySelectorAll("button"));
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toBe("Preview");
    expect(buttons[0].getAttribute("aria-label")).toBe("Preview clip a");
    expect(buttons[1].textContent).toBe("Play");
    expect(buttons[1].getAttribute("aria-label")).toBe("Play in call");
    expect(buttons[0].disabled).toBe(false);
    expect(buttons[1].disabled).toBe(false);
  });

  test("shows the error as the meta and disables both actions when unplayable", () => {
    engine.clipList = [clip("a")];
    engine.clipList[0].playable = false;
    engine.clipList[0].error = "too long";
    engine.clipList[0].duration = undefined;
    mount().openPanel();
    const tile = tileFor("a");
    expect(textOf(one(tile, ".sb-tile-meta"))).toBe("too long");
    const buttons = Array.from(tile.querySelectorAll("button"));
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[1].disabled).toBe(true);
  });

  test("leaves the meta empty when playable and undated", () => {
    engine.clipList = [clip("a", { duration: undefined })];
    mount().openPanel();
    expect(textOf(one(tileFor("a"), ".sb-tile-meta"))).toBe("");
  });

  test("falls back to the glyph for a clip with no emoji", () => {
    engine.clipList = [clip("a", { emoji: null })];
    mount().openPanel();
    expect(textOf(one(tileFor("a"), ".sb-emoji"))).toBe("🔊");
    document.body.innerHTML = "";
    mount({ glyph: "🎵" }).openPanel();
    expect(textOf(one(tileFor("a"), ".sb-emoji"))).toBe("🎵");
  });

  test("Play publishes the clip and Preview starts it", () => {
    const a = clip("a");
    engine.clipList = [a];
    const panel = mount();
    panel.openPanel();
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    expect(engine.plays).toEqual([a]);
    expect(tileFor("a").getAttribute("class")).toContain("playing");

    const b = clip("b");
    engine.clipList = [a, b];
    panel.render();
    click(one(tileFor("b"), "[data-stoat-soundboard-preview]"));
    expect(engine.previews).toEqual([b]);
    expect(engine.previewState()?.clip).toBe(b);
    expect(tileFor("b").getAttribute("class")).toContain("previewing");
    expect(tileFor("b").getAttribute("class")).not.toContain("playing");
  });

  test("the tile body previews on click and on Enter or space", () => {
    const a = clip("a");
    engine.clipList = [a];
    mount().openPanel();
    const body = one(tileFor("a"), ".sb-tile-body");
    click(body);
    expect(engine.previews).toEqual([a]);
    body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(engine.previews.length).toBe(2);
    body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(engine.previews.length).toBe(3);
  });

  test("filters tiles by label or emoji while the search box is typed into", () => {
    engine.clipList = [
      clip("a", { label: "boing" }),
      clip("b", { label: "boom" }),
    ];
    const panel = mount();
    panel.openPanel();
    const search = inputById("stoat-soundboard-search");
    search.value = "BOI";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(
      tilesIn(serverGrid()).map((t) =>
        t.getAttribute("data-stoat-soundboard-clip"),
      ),
    ).toEqual(["a"]);
    search.value = "🔊";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(tilesIn(serverGrid()).length).toBe(2);
  });
});

describe("playing class", () => {
  test("marks the played tile and drops the class when the engine stops", () => {
    const a = clip("a");
    engine.clipList = [a];
    mount().openPanel();
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    expect(tileFor("a").getAttribute("class")).toContain("playing");
    engine.stop();
    expect(tileFor("a").getAttribute("class")).not.toContain("playing");
  });

  test("a refused play does not mark the tile playing", () => {
    const a = clip("a");
    engine.clipList = [a];
    mount().openPanel();
    engine.refusePlay = true;
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    expect(engine.plays).toEqual([a]);
    expect(tileFor("a").getAttribute("class")).not.toContain("playing");
  });

  test("playing the live clip again clears the class", () => {
    const a = clip("a");
    engine.clipList = [a];
    mount().openPanel();
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    expect(tileFor("a").getAttribute("class")).toContain("playing");
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    expect(tileFor("a").getAttribute("class")).not.toContain("playing");
  });

  test("Preview clears the playing class", () => {
    const a = clip("a");
    engine.clipList = [a];
    mount().openPanel();
    click(one(tileFor("a"), "[data-stoat-soundboard-play]"));
    click(one(tileFor("a"), "[data-stoat-soundboard-preview]"));
    expect(tileFor("a").getAttribute("class")).toContain("previewing");
    expect(tileFor("a").getAttribute("class")).not.toContain("playing");
  });
});

describe("frequent section", () => {
  test("heads the list with an expandable button and its own grid", () => {
    const a = clip("a");
    engine.clipList = [a, clip("b")];
    engine.frequent = [{ clip: a, n: 5, t: 1000 }];
    mount().openPanel();
    const sec = document.querySelector("[data-stoat-sb-frequent]");
    if (!sec) throw new Error("no frequent section");
    const head = one(sec, ".sb-section");
    expect(head.tagName).toBe("BUTTON");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(head.getAttribute("aria-controls")).toBe(
      "stoat-soundboard-freq-grid",
    );
    expect(head.textContent).toBe("Frequently Used");
    expect(tilesIn(byId("stoat-soundboard-freq-grid")).length).toBe(1);
    expect(tilesIn(serverGrid()).length).toBe(2);
  });

  test("the header collapses the grid and the engine toggles back", () => {
    const a = clip("a");
    engine.clipList = [a];
    engine.frequent = [{ clip: a, n: 5, t: 1000 }];
    const panel = mount();
    panel.openPanel();
    const head = one(
      document.querySelector("[data-stoat-sb-frequent]") as Element,
      ".sb-section",
    );
    click(head);
    expect(engine.freqToggles).toBe(1);
    expect(document.getElementById("stoat-soundboard-freq-grid")).toBeNull();
    const after = one(
      document.querySelector("[data-stoat-sb-frequent]") as Element,
      ".sb-section",
    );
    expect(after.getAttribute("aria-expanded")).toBe("false");
    expect(tilesIn(serverGrid()).length).toBe(1);
    engine.collapsed = false;
    panel.render();
    const head2 = one(
      document.querySelector("[data-stoat-sb-frequent]") as Element,
      ".sb-section",
    );
    expect(head2.getAttribute("aria-expanded")).toBe("true");
    expect(tilesIn(byId("stoat-soundboard-freq-grid")).length).toBe(1);
  });

  test("only shows frequent clips that are in the list", () => {
    engine.clipList = [clip("a")];
    engine.frequent = [{ clip: clip("gone"), n: 9, t: 1 }];
    mount().openPanel();
    expect(document.querySelector("[data-stoat-sb-frequent]")).toBeNull();
  });
});

describe("volume, mute and status", () => {
  test("the slider writes the store, applies gain and shows the value", () => {
    const panel = mount();
    panel.openPanel();
    expect(textOf(byId("stoat-soundboard-volume-val"))).toBe("100%");
    const vol = inputById("stoat-soundboard-volume");
    vol.value = "125";
    vol.dispatchEvent(new Event("input", { bubbles: true }));
    expect(engine.store.soundboardVolume).toBe(1.25);
    expect(engine.applyGains).toBe(1);
    expect(textOf(byId("stoat-soundboard-volume-val"))).toBe("125%");
    expect(vol.value).toBe("125");
  });

  test("keeps the slider where the user dragged it until the drag ends", () => {
    const panel = mount();
    panel.openPanel();
    const vol = inputById("stoat-soundboard-volume");
    vol.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    engine.store.soundboardVolume = 0.25;
    panel.renderVolume();
    expect(vol.value).toBe("100");
    expect(textOf(byId("stoat-soundboard-volume-val"))).toBe("25%");
    vol.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    expect(vol.value).toBe("25");
  });

  test("the checkbox writes the mute flag without touching the slider", () => {
    const panel = mount();
    panel.openPanel();
    expect(inputById("stoat-soundboard-mute").checked).toBe(false);
    engine.store.soundboardVolume = 0.5;
    const mute = inputById("stoat-soundboard-mute");
    mute.checked = true;
    mute.dispatchEvent(new Event("change", { bubbles: true }));
    expect(engine.store.soundboardMuted).toBe(true);
    expect(engine.applyGains).toBe(1);
    expect(inputById("stoat-soundboard-volume").value).toBe("100");
  });

  test("reads volume, mute and status back from the engine", () => {
    const panel = mount();
    panel.openPanel();
    engine.store.soundboardVolume = 1.5;
    engine.store.soundboardMuted = true;
    engine.statusMsg = "Playing boing";
    panel.render();
    expect(inputById("stoat-soundboard-volume").value).toBe("150");
    expect(textOf(byId("stoat-soundboard-volume-val"))).toBe("150%");
    expect(inputById("stoat-soundboard-mute").checked).toBe(true);
    expect(textOf(byId("stoat-soundboard-status"))).toBe("Playing boing");
  });
});

describe("placement", () => {
  test("opens above the button and widths to the viewport", () => {
    const panel = mount();
    stubRect(sbBtn(), { top: 400, left: 100, bottom: 440, right: 160 });
    panel.openPanel();
    stubHeight(panelEl(), 300);
    panel.positionPanel();
    expect(panelEl().style.width).toBe("620px");
    expect(panelEl().style.left).toBe("100px");
    expect(panelEl().style.top).toBe("92px");
    expect(panelEl().style.display).toBe("block");
  });

  test("opens below the button when there is no room above", () => {
    const panel = mount();
    stubRect(sbBtn(), { top: 20, left: 100, bottom: 60, right: 160 });
    panel.openPanel();
    stubHeight(panelEl(), 300);
    panel.positionPanel();
    expect(panelEl().style.top).toBe("68px");
  });

  test("clamps against the top of the viewport", () => {
    const panel = mount();
    stubViewport(1024, 500);
    stubRect(sbBtn(), { top: 250, left: 100, bottom: 290, right: 160 });
    panel.openPanel();
    stubHeight(panelEl(), 300);
    panel.positionPanel();
    expect(panelEl().style.top).toBe("192px");
  });

  test("clamps horizontally at both edges", () => {
    const panel = mount();
    panel.openPanel();
    stubHeight(panelEl(), 300);
    stubRect(sbBtn(), { top: 400, left: 5, bottom: 440, right: 65 });
    panel.positionPanel();
    expect(panelEl().style.left).toBe("8px");
    stubRect(sbBtn(), { top: 400, left: 1000, bottom: 440, right: 1060 });
    panel.positionPanel();
    expect(panelEl().style.left).toBe("396px");
  });

  test("narrows the width when the viewport is narrow", () => {
    const panel = mount();
    stubViewport(400, 800);
    stubRect(sbBtn(), { top: 400, left: 100, bottom: 440, right: 160 });
    panel.openPanel();
    stubHeight(panelEl(), 300);
    panel.positionPanel();
    expect(panelEl().style.width).toBe("384px");
  });

  test("falls back to the corner when there is no button", () => {
    const panel = mount();
    panel.openPanel();
    stubHeight(panelEl(), 300);
    const btn = sbBtn();
    const parent = btn.parentElement;
    if (!parent) throw new Error("no parent");
    parent.removeChild(btn);
    panel.positionPanel();
    expect(panelEl().style.left).toBe("16px");
    expect(panelEl().style.top).toBe("16px");
  });

  test("re-places itself on resize and on scroll", () => {
    const panel = mount();
    const btn = sbBtn();
    stubRect(btn, { top: 400, left: 100, bottom: 440, right: 160 });
    panel.openPanel();
    stubHeight(panelEl(), 300);
    panel.positionPanel();
    expect(panelEl().style.top).toBe("92px");
    stubRect(btn, { top: 300, left: 200, bottom: 340, right: 260 });
    window.dispatchEvent(new Event("resize"));
    expect(panelEl().style.top).toBe("348px");
    expect(panelEl().style.left).toBe("200px");
    stubRect(btn, { top: 400, left: 100, bottom: 440, right: 160 });
    window.dispatchEvent(new Event("scroll"));
    expect(panelEl().style.top).toBe("92px");
  });
});

describe("outside clicks, Escape and sync", () => {
  test("closes on a click outside the panel and the button", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    click(document.body);
    expect(panel.isOpen()).toBe(false);
    expect(engine.previewStops).toBe(1);
  });

  test("stays open for clicks inside the panel, the button and the dialogs", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    click(panelEl());
    click(one(panelEl(), ".sb-head"));
    click(inputById("stoat-soundboard-search"));
    expect(panel.isOpen()).toBe(true);
    click(sbBtn());
    expect(panel.isOpen()).toBe(false);
    click(sbBtn());
    expect(panel.isOpen()).toBe(true);
    click(dialogBox("stoat-soundboard-editor"));
    expect(panel.isOpen()).toBe(true);
    click(dialogBox("stoat-soundboard-confirm"));
    expect(panel.isOpen()).toBe(true);
    click(dialogBox("stoat-soundboard-trim"));
    expect(panel.isOpen()).toBe(true);
    click(document.body);
    expect(panel.isOpen()).toBe(false);
  });

  test("stays open while a dialog it does not own is up", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    panel.setDialogsOpen(true);
    click(document.body);
    expect(panel.isOpen()).toBe(true);
    panel.setDialogsOpen(false);
    click(document.body);
    expect(panel.isOpen()).toBe(false);
  });

  test("honours an injected isDialogOpen", () => {
    let dialogOpen = true;
    const panel = mount({ isDialogOpen: () => dialogOpen });
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    click(document.body);
    expect(panel.isOpen()).toBe(true);
    dialogOpen = false;
    click(document.body);
    expect(panel.isOpen()).toBe(false);
  });

  test("closes on Escape but not on another key", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    expect(panel.isOpen()).toBe(true);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(panel.isOpen()).toBe(false);
  });

  test("closes itself when sync sees the call is gone", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    engine.rtc = "DISCONNECTED";
    panel.syncPanel();
    expect(panel.isOpen()).toBe(false);
    expect(engine.previewStops).toBe(1);
  });
});

describe("lifecycle", () => {
  test("renders the list again only when the signature changes", () => {
    const a = clip("a");
    engine.clipList = [a];
    const panel = mount();
    panel.openPanel();
    tileFor("a").dataset.mark = "kept";
    panel.render();
    expect(
      document.querySelector("#stoat-soundboard-list [data-mark]"),
    ).not.toBeNull();
    engine.clipList[0].label = "boing";
    panel.render();
    expect(
      document.querySelector("#stoat-soundboard-list [data-mark]"),
    ).toBeNull();
    expect(textOf(one(tileFor("a"), ".sb-tile-label"))).toBe("boing");
  });

  test("unwinds the listeners, the subscription and the DOM, keeps the style", () => {
    const onDoc = vi.spyOn(document, "addEventListener");
    const offDoc = vi.spyOn(document, "removeEventListener");
    const onWin = vi.spyOn(window, "addEventListener");
    const offWin = vi.spyOn(window, "removeEventListener");
    const panel = mount();
    panel.openPanel();
    expect(engine.subscribes).toBe(1);
    expect(onDoc).toHaveBeenCalledWith("click", expect.any(Function), true);
    expect(onDoc).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(onWin).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(onWin).toHaveBeenCalledWith("scroll", expect.any(Function), true);
    expect(onWin).toHaveBeenCalledWith("pagehide", expect.any(Function));

    panel.dispose();
    expect(offDoc).toHaveBeenCalledWith("click", expect.any(Function), true);
    expect(offDoc).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(offWin).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(offWin).toHaveBeenCalledWith("scroll", expect.any(Function), true);
    expect(offWin).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(engine.listeners.size).toBe(0);
    expect(document.getElementById("stoat-soundboard-panel")).toBeNull();
    expect(document.getElementById("stoat-soundboard-btn")).toBeNull();
    expect(document.getElementById(STYLE_ID)).not.toBeNull();
    expect(panel.panel()).toBeNull();
    expect(panel.button()).toBeNull();
    expect(panel.isOpen()).toBe(false);
    vi.restoreAllMocks();
  });

  test("start() twice does not subscribe twice", () => {
    const panel = mount();
    panel.start();
    panel.start();
    expect(engine.subscribes).toBe(1);
    expect(engine.listeners.size).toBe(1);
    engine.notify();
    expect(engine.refreshes).toBe(0);
  });

  test("polls syncPanel on the interval and clears it on dispose", () => {
    vi.useFakeTimers();
    engine.statusMsg = "Playing boing";
    const panel = mount({ intervalMs: 50 });
    panel.openPanel();
    expect(textOf(byId("stoat-soundboard-status"))).toBe("Playing boing");
    engine.statusMsg = "Playing klaxon";
    vi.advanceTimersByTime(50);
    expect(textOf(byId("stoat-soundboard-status"))).toBe("Playing klaxon");
    expect(vi.getTimerCount()).toBe(1);
    panel.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  test("stops the clip and the preview when the page hides", () => {
    const panel = mount();
    engine.clipList = [clip("a")];
    panel.ensureButton();
    panel.openPanel();
    window.dispatchEvent(new Event("pagehide"));
    expect(engine.stops).toBe(1);
    expect(engine.previewStops).toBe(1);
  });

  test("runs the onRender hook at the end of every render", () => {
    let renders = 0;
    const panel = mount({ onRender: () => renders++ });
    panel.render();
    panel.render();
    expect(renders).toBe(2);
    panel.syncPanel();
    expect(renders).toBe(2);
    panel.openPanel();
    expect(renders).toBe(3);
  });

  test("prefers an injected playing clip over the engine", () => {
    const b = clip("b");
    engine.clipList = [clip("a"), b];
    mount({ playingClip: () => b }).openPanel();
    expect(tileFor("b").getAttribute("class")).toContain("playing");
    expect(tileFor("a").getAttribute("class")).not.toContain("playing");
  });
});
