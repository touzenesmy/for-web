/**
 * @vitest-environment jsdom
 *
 * Settings behaviour: the sidebar row the patch injected after the Emojis nav item, the
 * card it opens inside `.settings_cont`, the clip table with its drag reorder, the clip
 * editor and the two upload dialogs. The fake engine and fake panel below are the whole
 * outside world the settings slice touches, so a test can assert the row landed next to
 * Emojis, that the editor patched the clip, or that a dialog kept the panel from closing
 * without building the audio graph or the settings dialog the real host owns.
 */

import { beforeEach, describe, expect, test } from "vitest";

import type { SoundboardTrim } from "./soundboardCore";
import { SB_GLYPH, SB_MAX } from "./soundboardCore";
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
import type { SoundboardPanel } from "./soundboardPanel";
import { STYLE_ID } from "./soundboardPanel";
import type {
  SoundboardSettings,
  SoundboardSettingsDeps,
} from "./soundboardSettings";
import { createSoundboardSettings } from "./soundboardSettings";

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

/** One clip row, with the settings-relevant fields defaulted */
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

/** An uploaded file, as far as the engine reads it */
function file(name: string): SoundboardUploadFile {
  return {
    name,
    type: "audio/mpeg",
    size: 1024,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
  };
}

/** A decoded buffer with `n` samples, all `peak` */
function buffer(n: number, peak: number): unknown {
  const samples = new Float32Array(n);
  samples.fill(peak);
  return { getChannelData: () => samples };
}

/** Every rect the waveform stub recorded, with the fill it was drawn in */
interface WaveRect {
  fill: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const wave: { rects: WaveRect[] } = { rects: [] };

/** The fill the next rect was drawn in, tracked beside the rects */
let pendingFill = "";

/** jsdom has no canvas, so the editor waveform is stubbed and its draws recorded */
function stubCanvas(): void {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      get fillStyle(): string {
        return pendingFill;
      },
      set fillStyle(v: string) {
        pendingFill = v;
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        wave.rects.push({ fill: pendingFill, x, y, w, h });
      },
    }),
  });
}

/** The engine the settings drive: every member the interface names, stubbed */
class FakeEngine implements SoundboardEngine {
  clipList: SoundboardClip[] = [];
  registryRows: SoundboardRegistryInput[] | null = null;
  currentPreview: SoundboardPreview | null = null;
  liveClip: SoundboardClip | null = null;
  listeners = new Set<() => void>();
  statusMsg = "";
  sid: string | null = "srv-1";
  rightsOn = true;
  users = new Map<string, SoundboardUser>();
  participant: SoundboardLocalParticipant | null = null;
  roomChanged: (() => void) | null = null;
  patchFail = false;
  removeFail = false;
  refreshes = 0;
  previewStops = 0;
  stops = 0;
  previews: SoundboardClip[] = [];
  previewVolumes: number[] = [];
  patches: Array<[string, SoundboardClipFields]> = [];
  removes: string[] = [];
  orders: string[][] = [];
  reorders: Array<[string[], string, string]> = [];
  uploads: SoundboardUploadFile[] = [];
  uploadHooks: Array<SoundboardUploadHooks | undefined> = [];
  disposes = 0;

  play(clip: SoundboardClip): void {
    this.stops++;
    this.liveClip = clip;
  }

  stop(): void {
    this.stops++;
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
    return Promise.resolve(undefined);
  }

  syncServerContext(): boolean {
    return this.sid !== null;
  }

  clearServerState(): void {
    this.clipList = [];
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
    return this.patchFail
      ? Promise.reject(new Error("no"))
      : Promise.resolve(undefined);
  }

  setTrim(aid: string, trim: SoundboardTrim | null): Promise<unknown> {
    void aid;
    void trim;
    return Promise.resolve(undefined);
  }

  remove(aid: string): Promise<unknown> {
    this.removes.push(aid);
    return this.removeFail
      ? Promise.reject(new Error("no"))
      : Promise.resolve(undefined);
  }

  order(aids: string[]): Promise<unknown> {
    this.orders.push(aids);
    return Promise.resolve(undefined);
  }

  reorderAids(aids: string[], dragAid: string, targetId: string): string[] {
    this.reorders.push([aids, dragAid, targetId]);
    const listed = aids.slice();
    const from = listed.indexOf(dragAid);
    const to = listed.indexOf(targetId);
    if (from < 0 || to < 0) return listed;
    listed.splice(from, 1);
    listed.splice(to, 0, dragAid);
    return listed;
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
    return "CONNECTED";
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

  ensurePushListener(): void {}

  applyGain(): void {}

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

/** The panel the settings mirror their dialog flag into */
class FakePanel implements SoundboardPanel {
  dialogCalls: boolean[] = [];
  rendered = 0;
  ensuredStyles = 0;
  ensures = 0;
  builds = 0;
  opens = 0;
  closes = 0;
  toggles = 0;
  positions = 0;
  syncs = 0;
  starts = 0;
  disposes = 0;
  open = false;
  panelEl: HTMLElement | null = null;
  buttonEl: HTMLElement | null = null;

  ensureStyle(): void {
    this.ensuredStyles++;
  }

  ensureButton(): void {
    this.ensures++;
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
    this.open = !this.open;
  }

  positionPanel(): void {
    this.positions++;
  }

  syncPanel(): void {
    this.syncs++;
  }

  render(): void {
    this.rendered++;
  }

  renderList(): void {
    this.rendered++;
  }

  renderVolume(): void {}

  renderStatus(): void {}

  start(): void {
    this.starts++;
  }

  dispose(): void {
    this.disposes++;
  }

  isOpen(): boolean {
    return this.open;
  }

  setDialogsOpen(open: boolean): void {
    this.dialogCalls.push(open);
  }

  panel(): HTMLElement | null {
    return this.panelEl;
  }

  button(): HTMLElement | null {
    return this.buttonEl;
  }
}

/** The settings dialog: a sidebar of nav items and the container they switch */
function settingsDialog(): { side: HTMLElement; cont: HTMLElement } {
  const wrap = document.createElement("div");
  wrap.className = "settings_container";
  const side = document.createElement("div");
  side.className = "settings_sidebar";
  const cont = document.createElement("div");
  cont.className = "settings_cont";
  for (const [text, sel] of [
    ["General", "true"],
    ["Emojis", "false"],
    ["Roles", "false"],
  ] as const) {
    const item = document.createElement("div");
    item.setAttribute("aria-selected", sel);
    item.textContent = text;
    side.appendChild(item);
  }
  for (const name of ["appearance", "clips"]) {
    const section = document.createElement("section");
    section.className = "settings-section";
    section.id = "settings-" + name;
    const inner = document.createElement("span");
    inner.textContent = name;
    section.appendChild(inner);
    cont.appendChild(section);
  }
  wrap.appendChild(side);
  wrap.appendChild(cont);
  document.body.appendChild(wrap);
  return { side, cont };
}

/** Every instance mounted so far, disposed between tests */
const mounted: SoundboardSettings[] = [];

/** Mount the settings slice against the fake engine and the fake panel */
function mount(deps?: SoundboardSettingsDeps): SoundboardSettings {
  panel = new FakePanel();
  const settings = createSoundboardSettings(engine, { panel, ...deps });
  mounted.push(settings);
  return settings;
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

/** The sidebar nav items */
function navItems(side: HTMLElement): HTMLElement[] {
  return Array.from(side.querySelectorAll<HTMLElement>("[aria-selected]"));
}

/** Select one nav item by its text */
function select(items: HTMLElement[], text: string): void {
  for (const item of items) {
    item.setAttribute(
      "aria-selected",
      String((item.textContent ?? "").includes(text)),
    );
  }
}

/** The clip rows of the card, in DOM order */
function clipRows(): HTMLElement[] {
  return Array.from(
    byId("stoat-soundboard-settings-list").querySelectorAll<HTMLElement>(
      "tr[data-stoat-sb-clip]",
    ),
  );
}

/** The one element matching a selector */
function one(root: Element, sel: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error("no " + sel);
  return el;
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

/** Dispatch a keydown */
function key(el: Element, k: string): void {
  el.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: k,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** Dispatch an input event, the one the editor fields listen for */
function input(el: Element): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Dispatch a drag event carrying a transfer that records what it got */
function drag(el: Element, type: string): { text: string; value: string } {
  const seen = { text: "", value: "" };
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", {
    value: {
      setData: (t: string, v: string) => {
        seen.text = t;
        seen.value = v;
      },
    },
  });
  el.dispatchEvent(e);
  return seen;
}

/** Set a value jsdom would sanitise away, like a range past its max */
function force(el: HTMLInputElement, value: string): void {
  Object.defineProperty(el, "value", { configurable: true, value });
}

/** Flush the promise chains the module started */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** The clip editor's controls */
interface Editor {
  box: HTMLElement;
  label: HTMLInputElement;
  emoji: HTMLInputElement;
  volume: HTMLInputElement;
  start: HTMLInputElement;
  end: HTMLInputElement;
  msg: HTMLElement;
  save: HTMLElement;
  cancel: HTMLElement;
  preview: HTMLElement;
}

/** The editor that is on screen */
function editor(): Editor {
  return {
    box: byId("stoat-soundboard-editor"),
    label: inputById("stoat-soundboard-editor-label"),
    emoji: inputById("stoat-soundboard-editor-emoji"),
    volume: inputById("stoat-soundboard-editor-volume"),
    start: inputById("stoat-soundboard-editor-trim-start"),
    end: inputById("stoat-soundboard-editor-trim-end"),
    msg: byId("stoat-soundboard-editor-msg"),
    save: byId("stoat-soundboard-editor-save"),
    cancel: byId("stoat-soundboard-editor-cancel"),
    preview: byId("stoat-soundboard-editor-preview"),
  };
}

/** The number of times `isDialogOpen` was consulted */
let probes = 0;

let engine: FakeEngine;
let panel: FakePanel;
let dialog: { side: HTMLElement; cont: HTMLElement };

beforeEach(() => {
  for (const s of mounted) s.dispose();
  mounted.length = 0;
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  stubCanvas();
  wave.rects = [];
  pendingFill = "";
  probes = 0;
  engine = new FakeEngine();
  engine.clipList = [clip("a")];
  dialog = settingsDialog();
});

describe("sidebar row", () => {
  test("lands right after the Emojis nav item", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    const items = navItems(dialog.side);
    expect(items[1].textContent).toBe("Emojis");
    expect(row.parentElement).toBe(dialog.side);
    expect(dialog.side.children[2]).toBe(row);
    expect(settings.row()).toBe(row);
  });

  test("carries the button semantics, the icon and the label", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    expect(row.getAttribute("role")).toBe("button");
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.getAttribute("aria-selected")).toBe("false");
    expect(textOf(one(row, ".material-symbols-outlined"))).toBe("music_note");
    expect(textOf(row.lastElementChild as HTMLElement)).toBe("Soundboard");
  });

  test("keeps one row across syncs", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    settings.sectionSync();
    settings.sectionSync();
    expect(dialog.side.querySelectorAll("#stoat-soundboard-tab").length).toBe(
      1,
    );
    expect(settings.row()).toBe(row);
  });

  test("re-inserts the row when it sits in the wrong container", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    dialog.cont.appendChild(row);
    settings.sectionSync();
    expect(row.parentElement).toBe(dialog.side);
    expect(dialog.side.children[2]).toBe(row);
  });

  test("drops the row when the user cannot customise", () => {
    const settings = mount();
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).not.toBeNull();
    engine.rightsOn = false;
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).toBeNull();
  });

  test("reads the rights off the deps when they are there", () => {
    let allowed = false;
    const settings = mount({ rights: () => allowed });
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).toBeNull();
    allowed = true;
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).not.toBeNull();
    allowed = false;
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).toBeNull();
  });

  test("drops the row when the Emojis item is gone and the section is shut", () => {
    const settings = mount();
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).not.toBeNull();
    navItems(dialog.side)[1].remove();
    settings.sectionSync();
    expect(byIdOrNull("stoat-soundboard-tab")).toBeNull();
  });

  test("toggles on click, Enter and space", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    click(row);
    expect(settings.isOpen()).toBe(true);
    click(row);
    expect(settings.isOpen()).toBe(false);
    key(row, "Enter");
    expect(settings.isOpen()).toBe(true);
    key(row, "Enter");
    expect(settings.isOpen()).toBe(false);
    key(row, " ");
    expect(settings.isOpen()).toBe(true);
    key(row, "x");
    expect(settings.isOpen()).toBe(true);
  });
});

describe("open and close", () => {
  test("appends the card and hides the sections beside it", () => {
    const settings = mount();
    settings.sectionSync();
    settings.openSection();
    const card = settings.card();
    expect(card).not.toBeNull();
    expect(card?.parentElement).toBe(dialog.cont);
    expect(dialog.cont.children.length).toBe(3);
    expect(dialog.cont.lastElementChild).toBe(card);
    const hidden = (Array.from(dialog.cont.children) as HTMLElement[]).filter(
      (kid) => kid !== card,
    );
    expect(hidden.length).toBe(2);
    for (const kid of hidden) {
      expect(kid.getAttribute("data-stoat-sb")).toBe("hidden");
      expect(kid.style.display).toBe("none");
    }
    expect(byId("stoat-soundboard-tab").className).toBe("on");
    expect(engine.refreshes).toBe(1);
  });

  test("restores the siblings and drops the card on close", () => {
    const settings = mount();
    settings.sectionSync();
    settings.openSection();
    settings.closeSection();
    expect(settings.isOpen()).toBe(false);
    expect(settings.card()?.parentElement).toBeNull();
    const kids = Array.from(dialog.cont.children) as HTMLElement[];
    for (const kid of kids) {
      expect(kid.getAttribute("data-stoat-sb")).toBeNull();
      expect(kid.style.display).toBe("");
    }
    expect(byId("stoat-soundboard-tab").className).toBe("");
    expect(engine.previewStops).toBe(1);
  });

  test("closes on an outside click", () => {
    const settings = mount();
    settings.openSection();
    click(document.body);
    expect(settings.isOpen()).toBe(false);
  });

  test("keeps the section open for clicks on the row and the card", () => {
    const settings = mount();
    settings.sectionSync();
    const row = byId("stoat-soundboard-tab");
    click(row);
    expect(settings.isOpen()).toBe(true);
    click(one(settings.card() as HTMLElement, ".sb-set-head"));
    expect(settings.isOpen()).toBe(true);
    click(document.body);
    expect(settings.isOpen()).toBe(false);
  });

  test("keeps the section open while a dialog is up", () => {
    let open = false;
    const settings = mount({
      isDialogOpen: () => {
        probes++;
        return open;
      },
    });
    settings.openSection();
    click(document.body);
    expect(settings.isOpen()).toBe(false);
    expect(probes).toBe(1);
    settings.openSection();
    open = true;
    click(document.body);
    expect(settings.isOpen()).toBe(true);
    expect(probes).toBe(2);
    open = false;
    click(document.body);
    expect(settings.isOpen()).toBe(false);
  });

  test("does not consult the dialog probe while the local flag is set", () => {
    const settings = mount({
      isDialogOpen: () => {
        probes++;
        return false;
      },
    });
    settings.openSection();
    settings.setDialogsOpen(true);
    click(document.body);
    expect(settings.isOpen()).toBe(true);
    expect(probes).toBe(0);
    expect(panel.dialogCalls).toEqual([true]);
    click(document.body);
    expect(settings.isOpen()).toBe(true);
    expect(probes).toBe(0);
  });

  test("closes when the selected nav item changed", () => {
    const settings = mount();
    settings.openSection();
    expect(settings.isOpen()).toBe(true);
    select(navItems(dialog.side), "Roles");
    settings.sectionSync();
    expect(settings.isOpen()).toBe(false);
  });

  test("re-attaches the card when the container was rebuilt", () => {
    const settings = mount();
    settings.openSection();
    dialog.cont.removeChild(dialog.cont.lastElementChild as HTMLElement);
    dialog.cont.appendChild(settings.card() as HTMLElement);
    expect(settings.isOpen()).toBe(true);
    settings.sectionSync();
    expect(settings.isOpen()).toBe(true);
    expect(settings.card()?.parentElement).toBe(dialog.cont);
  });

  test("closes when a fresh container already holds the card", () => {
    const settings = mount();
    settings.openSection();
    const cont = dialog.cont;
    cont.remove();
    settings.sectionSync();
    expect(settings.isOpen()).toBe(false);
    document.body.appendChild(cont);
    expect(settings.card()?.parentElement).toBe(cont);
    settings.sectionSync();
    expect(settings.isOpen()).toBe(false);
    expect(byIdOrNull("stoat-soundboard-settings")).toBeNull();
    expect(cont.children.length).toBe(2);
  });
});

describe("clip card", () => {
  test("counts the registry rows when the server sent them", () => {
    const settings = mount();
    engine.registryRows = [{ aid: "a" }, { aid: "b" }, { aid: "c" }];
    settings.openSection();
    expect(textOf(one(settings.card() as HTMLElement, ".sb-set-count"))).toBe(
      "3 used · " + (SB_MAX - 3) + " available",
    );
  });

  test("counts the clips otherwise", () => {
    const settings = mount();
    settings.openSection();
    expect(textOf(one(settings.card() as HTMLElement, ".sb-set-count"))).toBe(
      "1 used · " + (SB_MAX - 1) + " available",
    );
  });

  test("hints when there are no clips", () => {
    const settings = mount();
    engine.clipList = [];
    settings.openSection();
    const list = byId("stoat-soundboard-settings-list");
    expect(textOf(one(list, ".sb-hint"))).toBe("No audio clips yet");
    expect(list.children.length).toBe(1);
    engine.sid = null;
    settings.render();
    expect(textOf(one(list, ".sb-hint"))).toBe("No server selected");
  });

  test("renders the headers and the clip cells", () => {
    engine.users.set("u1", {
      id: "u1",
      displayName: "Alice",
      name: "alice",
    });
    engine.clipList = [
      clip("a", { by: "u1", emoji: null }),
      clip("b", { label: "second" }),
    ];
    const settings = mount();
    settings.openSection();
    const list = byId("stoat-soundboard-settings-list");
    const heads = Array.from(list.querySelectorAll("thead th")).map((th) =>
      textOf(th),
    );
    expect(heads).toEqual(["Emoji", "Name", "Uploaded by", ""]);
    const rows = clipRows();
    expect(rows.length).toBe(2);
    expect(textOf(one(rows[0], ".sb-set-emoji"))).toBe(SB_GLYPH);
    expect(textOf(one(rows[1], ".sb-set-emoji"))).toBe("🔊");
    expect(textOf(one(rows[1], ".sb-set-name"))).toBe("second");
    expect(one(rows[1], ".sb-set-name").getAttribute("aria-label")).toBe(
      "second",
    );
    expect(textOf(one(rows[0], ".sb-set-by"))).toBe("Alice");
    expect(one(rows[0], ".sb-set-by").title).toBe("alice");
  });

  test("falls back to the glyph from the deps", () => {
    engine.clipList = [clip("a", { emoji: null })];
    const settings = mount({ glyph: "🎵" });
    settings.openSection();
    expect(textOf(one(clipRows()[0], ".sb-set-emoji"))).toBe("🎵");
  });

  test("does not redraw when nothing that matters changed", () => {
    const settings = mount();
    settings.openSection();
    const row = clipRows()[0];
    engine.clipList = [clip("a", { url: "https://cdn.stoat.dev/other" })];
    settings.render();
    expect(clipRows()[0]).toBe(row);
  });

  test("redraws when a field in the signature changed", () => {
    const settings = mount();
    settings.openSection();
    engine.clipList = [clip("a", { label: "renamed" })];
    settings.render();
    expect(textOf(one(clipRows()[0], ".sb-set-name"))).toBe("renamed");
  });

  test("removes a clip and reports through the status", async () => {
    const settings = mount();
    settings.openSection();
    click(one(clipRows()[0], ".sb-set-remove"));
    await settle();
    expect(engine.removes).toEqual(["a"]);
    expect(engine.statusMsg).toBe("Removed");
  });

  test("reports a failed removal", async () => {
    const settings = mount();
    settings.openSection();
    engine.removeFail = true;
    click(one(clipRows()[0], ".sb-set-remove"));
    await settle();
    expect(engine.removes).toEqual(["a"]);
    expect(engine.statusMsg).toBe("Remove failed");
  });

  test("previews a clip", () => {
    const settings = mount();
    settings.openSection();
    click(one(clipRows()[0], ".sb-set-play"));
    expect(engine.previews.length).toBe(1);
    expect(engine.previews[0]).toBe(engine.clipList[0]);
    settings.closeSection();
    expect(engine.previewStops).toBe(1);
  });
});

describe("drag reorder", () => {
  test("reorders the clips on a drop over another row", () => {
    engine.clipList = [clip("a"), clip("b")];
    const settings = mount();
    settings.openSection();
    const rows = clipRows();
    const seen = drag(rows[0], "dragstart");
    expect(seen.text).toBe("text/plain");
    expect(seen.value).toBe("a");
    expect(rows[0].classList.contains("dragging")).toBe(true);
    drag(rows[1], "drop");
    expect(engine.reorders).toEqual([[["a", "b"], "a", "b"]]);
    expect(engine.orders).toEqual([["b", "a"]]);
  });

  test("does not reorder a drop on the row being dragged", () => {
    engine.clipList = [clip("a"), clip("b")];
    const settings = mount();
    settings.openSection();
    const rows = clipRows();
    drag(rows[0], "dragstart");
    drag(rows[0], "drop");
    expect(engine.reorders).toEqual([]);
    expect(engine.orders).toEqual([]);
  });

  test("forgets the drag on dragend", () => {
    engine.clipList = [clip("a"), clip("b")];
    const settings = mount();
    settings.openSection();
    const rows = clipRows();
    drag(rows[0], "dragstart");
    drag(rows[0], "dragend");
    expect(rows[0].classList.contains("dragging")).toBe(false);
    drag(rows[1], "drop");
    expect(engine.reorders).toEqual([]);
  });
});

describe("clip editor", () => {
  test("opens from the row's edit button", () => {
    const settings = mount();
    settings.openSection();
    click(one(clipRows()[0], ".sb-set-edit"));
    expect(document.getElementById("stoat-soundboard-editor")).not.toBeNull();
    expect(byId("stoat-soundboard-editor").parentElement).toBe(document.body);
  });

  test("defaults the fields from the clip", () => {
    const settings = mount();
    settings.openClipEditor(
      clip("a", {
        label: "boom",
        emoji: "🎉",
        volume: 1.5,
        trim: { start: 0.5, end: 1 },
      }),
    );
    const ed = editor();
    expect(ed.label.value).toBe("boom");
    expect(ed.emoji.value).toBe("🎉");
    expect(ed.volume.value).toBe("1.5");
    expect(ed.volume.min).toBe("0");
    expect(ed.volume.max).toBe("2");
    expect(ed.volume.step).toBe("0.1");
    expect(ed.start.value).toBe("0.5");
    expect(ed.end.value).toBe("1");
  });

  test("derives the trim from the duration when the clip has none", () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { duration: 45.34 }));
    const ed = editor();
    expect(ed.start.value).toBe("0");
    expect(ed.end.value).toBe("30");
  });

  test("leaves the trim blank when the clip has no duration", () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { duration: undefined }));
    const ed = editor();
    expect(ed.start.value).toBe("");
    expect(ed.end.value).toBe("");
  });

  test("labels the fields it shows", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const captions = Array.from(
      editor().box.querySelectorAll("label span"),
    ).map((s) => textOf(s));
    expect(captions).toEqual([
      "Sound Name",
      "Unicode Related Emoji",
      "Sound Volume",
    ]);
    expect(textOf(one(editor().box, ".sb-edit-wave"))).toBe("");
  });

  test("draws the waveform around the trim", () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { trim: { start: 0.5, end: 1 } }));
    expect(wave.rects.map((r) => [r.x, r.y, r.w, r.h])).toEqual([
      [0, 0, 276, 56],
      [0, 0, 92, 56],
      [184, 0, 92, 56],
      [92, 0, 1, 56],
      [184, 0, 1, 56],
    ]);
  });

  test("redraws the waveform when a trim field changes", () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { trim: { start: 0.5, end: 1 } }));
    expect(wave.rects.length).toBe(5);
    force(editor().start, "0");
    input(editor().start);
    expect(wave.rects.length).toBe(9);
    expect(wave.rects[5]).toEqual({
      fill: "rgba(147,143,153,.15)",
      x: 0,
      y: 0,
      w: 276,
      h: 56,
    });
  });

  test("draws one bar per bucket of the decoded channel", () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { buffer: buffer(96, 0.5) }));
    const bars = wave.rects.filter((r) => r.fill === "rgba(208,188,255,.85)");
    expect(bars.length).toBe(48);
    expect(bars[0]).toEqual({
      fill: "rgba(208,188,255,.85)",
      x: 1,
      y: 16,
      w: 4,
      h: 25,
    });
  });

  test("previews the scratch clip the fields describe", () => {
    const settings = mount();
    const base = clip("a", { trim: { start: 0.5, end: 1 } });
    settings.openClipEditor(base);
    const ed = editor();
    ed.label.value = "";
    ed.emoji.value = "";
    click(ed.preview);
    const scratch = engine.previews[0];
    expect(scratch.id).toBe("a:editor");
    expect(scratch.previewOnly).toBe(true);
    expect(scratch.serverId).toBe("srv-1");
    expect(scratch.trim).toEqual({ start: 0.5, end: 1 });
    expect(scratch.volume).toBe(1);
    expect(scratch.label).toBe("clip a");
    expect(scratch.emoji).toBeNull();
  });

  test("drops an unusable trim from the scratch clip", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const ed = editor();
    ed.start.value = "1";
    ed.end.value = "1";
    click(ed.preview);
    expect(engine.previews[0].trim).toBeNull();
  });

  test("tracks the volume only while its clip is previewing", () => {
    const settings = mount();
    const base = clip("a");
    settings.openClipEditor(base);
    const ed = editor();
    input(ed.volume);
    expect(engine.previewVolumes).toEqual([]);
    engine.preview(clip("z"));
    input(ed.volume);
    expect(engine.previewVolumes).toEqual([]);
    engine.preview(base);
    input(ed.volume);
    expect(engine.previewVolumes).toEqual([1]);
  });

  test("clamps the volume it feeds the preview", () => {
    const settings = mount();
    const base = clip("a");
    settings.openClipEditor(base);
    const ed = editor();
    engine.preview(base);
    force(ed.volume, "3");
    input(ed.volume);
    expect(engine.previewVolumes).toEqual([2]);
  });

  test("keeps tracking the volume while the scratch clip previews", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const ed = editor();
    click(ed.preview);
    expect(engine.previewVolumes).toEqual([]);
    input(ed.volume);
    expect(engine.previewVolumes).toEqual([1]);
  });

  test("asks for a name", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    editor().label.value = "  ";
    click(editor().save);
    expect(textOf(editor().msg)).toBe("Name must not be empty");
    expect(engine.patches).toEqual([]);
  });

  test("asks for a shorter emoji", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const ed = editor();
    ed.emoji.value = "123456789";
    click(ed.save);
    expect(textOf(ed.msg)).toBe("Emoji is longer than 8 characters");
  });

  test("asks for a volume between 0 and 2", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const ed = editor();
    force(ed.volume, "3");
    click(ed.save);
    expect(textOf(ed.msg)).toBe("Volume must be between 0 and 2");
  });

  test("asks for a sane trim region", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    const ed = editor();
    ed.start.value = "-1";
    ed.end.value = "2";
    click(ed.save);
    expect(textOf(ed.msg)).toBe("Start must be 0 or more");
    ed.start.value = "2";
    ed.end.value = "2";
    click(ed.save);
    expect(textOf(ed.msg)).toBe("End must be after start");
    ed.start.value = "1";
    ed.end.value = "40";
    click(ed.save);
    expect(textOf(ed.msg)).toBe("Region is longer than 30 s");
    ed.start.value = "1";
    ed.end.value = "9";
    click(ed.save);
    expect(textOf(ed.msg)).toBe("End is past the end of the clip");
  });

  test("patches the clip on save", async () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { trim: { start: 0.5, end: 1 } }));
    const ed = editor();
    ed.label.value = " boom ";
    ed.emoji.value = "";
    ed.start.value = "0";
    ed.end.value = "1";
    click(ed.save);
    await settle();
    expect(engine.patches).toEqual([
      [
        "a",
        {
          label: "boom",
          emoji: null,
          volume: 1,
          trim: { start: 0, end: 1 },
        },
      ],
    ]);
    expect(engine.statusMsg).toBe("Clip saved");
    expect(engine.refreshes).toBe(1);
    expect(document.getElementById("stoat-soundboard-editor")).toBeNull();
    expect(engine.previewStops).toBe(1);
  });

  test("saves a null trim when both trim fields are empty", async () => {
    const settings = mount();
    settings.openClipEditor(clip("a", { duration: undefined }));
    const ed = editor();
    click(ed.save);
    await settle();
    expect(engine.patches[0][1].trim).toBeNull();
  });

  test("keeps the box when the save fails", async () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    engine.patchFail = true;
    click(editor().save);
    await settle();
    expect(textOf(editor().msg)).toBe("Save failed");
    expect(engine.statusMsg).toBe("Save failed");
    expect(document.getElementById("stoat-soundboard-editor")).not.toBeNull();
  });

  test("closes on cancel", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    click(editor().cancel);
    expect(document.getElementById("stoat-soundboard-editor")).toBeNull();
    expect(engine.previewStops).toBe(1);
  });

  test("reopens with one editor and stops the scratch preview", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    click(editor().preview);
    expect(engine.previewStops).toBe(0);
    settings.openClipEditor(clip("a"));
    expect(document.querySelectorAll("#stoat-soundboard-editor").length).toBe(
      1,
    );
    expect(engine.previewStops).toBe(1);
  });
});

describe("confirm dialog", () => {
  test("asks for the proposed sound name", async () => {
    const settings = mount();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    const box = byId("stoat-soundboard-confirm");
    expect(box.parentElement).toBe(dialog.cont);
    expect(textOf(box.firstElementChild as HTMLElement)).toBe(
      "Upload “boom.mp3” as “boom”?",
    );
    click(byId("stoat-soundboard-confirm-ok"));
    await expect(pending).resolves.toBe(true);
    expect(document.getElementById("stoat-soundboard-confirm")).toBeNull();
  });

  test("falls back to the body when there is no container", async () => {
    document.body.innerHTML = "";
    const settings = mount();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    expect(byId("stoat-soundboard-confirm").parentElement).toBe(document.body);
    click(byId("stoat-soundboard-confirm-cancel"));
    await expect(pending).resolves.toBe(false);
  });

  test("cancels on Escape", async () => {
    const settings = mount();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    key(document.body, "Escape");
    await expect(pending).resolves.toBe(false);
  });

  test("cancels on a click outside the box", async () => {
    const settings = mount();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    click(dialog.cont.querySelector("section") as HTMLElement);
    await expect(pending).resolves.toBe(false);
  });

  test("keeps the dialog for a click inside it", async () => {
    const settings = mount();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    const box = byId("stoat-soundboard-confirm");
    click(box.firstElementChild as HTMLElement);
    expect(document.getElementById("stoat-soundboard-confirm")).not.toBeNull();
    click(byId("stoat-soundboard-confirm-cancel"));
    await expect(pending).resolves.toBe(false);
  });

  test("tells the panel the dialog is up", async () => {
    const settings = mount();
    settings.openSection();
    const pending = settings.askUploadConfirm(file("boom.mp3"));
    expect(panel.dialogCalls).toEqual([true]);
    click(document.body);
    await expect(pending).resolves.toBe(false);
    expect(panel.dialogCalls).toEqual([true, false]);
  });
});

describe("trim dialog", () => {
  test("asks for a region of the file", async () => {
    const settings = mount();
    const pending = settings.askTrim(45, file("boom.mp3"));
    const box = byId("stoat-soundboard-trim");
    expect(box.parentElement).toBe(dialog.cont);
    expect(textOf(box.firstElementChild as HTMLElement)).toBe(
      "boom.mp3 is 45.0 s — pick a region (max 30 s)",
    );
    expect(inputById("stoat-soundboard-trim-start").value).toBe("0");
    expect(inputById("stoat-soundboard-trim-end").value).toBe("30");
    force(inputById("stoat-soundboard-trim-start"), "10");
    force(inputById("stoat-soundboard-trim-end"), "20");
    click(byId("stoat-soundboard-trim-commit"));
    await expect(pending).resolves.toEqual({ start: 10, end: 20 });
    expect(document.getElementById("stoat-soundboard-trim")).toBeNull();
  });

  test("defaults the end to the file length when it is short", async () => {
    const settings = mount();
    const pending = settings.askTrim(12.34, file("boom.mp3"));
    expect(inputById("stoat-soundboard-trim-end").value).toBe("12.3");
    click(byId("stoat-soundboard-trim-cancel"));
    await expect(pending).resolves.toBeNull();
  });

  test("asks for a sane region", async () => {
    const settings = mount();
    const pending = settings.askTrim(45, file("boom.mp3"));
    const box = byId("stoat-soundboard-trim");
    const msg = box.children[1].lastElementChild as HTMLElement;
    force(inputById("stoat-soundboard-trim-start"), "-1");
    click(byId("stoat-soundboard-trim-commit"));
    expect(textOf(msg)).toBe("Start must be 0 or more");
    force(inputById("stoat-soundboard-trim-start"), "5");
    force(inputById("stoat-soundboard-trim-end"), "5");
    click(byId("stoat-soundboard-trim-commit"));
    expect(textOf(msg)).toBe("End must be after start");
    force(inputById("stoat-soundboard-trim-end"), "40");
    click(byId("stoat-soundboard-trim-commit"));
    expect(textOf(msg)).toBe("Region is longer than 30 s");
    force(inputById("stoat-soundboard-trim-start"), "40");
    force(inputById("stoat-soundboard-trim-end"), "46");
    click(byId("stoat-soundboard-trim-commit"));
    expect(textOf(msg)).toBe("End is past the end of the file");
    force(inputById("stoat-soundboard-trim-start"), "1");
    force(inputById("stoat-soundboard-trim-end"), "31");
    click(byId("stoat-soundboard-trim-commit"));
    await expect(pending).resolves.toEqual({ start: 1, end: 31 });
  });

  test("ignores Escape", async () => {
    const settings = mount();
    const pending = settings.askTrim(45, file("boom.mp3"));
    key(document.body, "Escape");
    expect(document.getElementById("stoat-soundboard-trim")).not.toBeNull();
    click(byId("stoat-soundboard-trim-cancel"));
    await expect(pending).resolves.toBeNull();
  });

  test("tells the panel the dialog is up", async () => {
    const settings = mount();
    settings.openSection();
    const pending = settings.askTrim(45, file("boom.mp3"));
    expect(panel.dialogCalls).toEqual([true]);
    click(document.body);
    expect(settings.isOpen()).toBe(true);
    click(byId("stoat-soundboard-trim-cancel"));
    await expect(pending).resolves.toBeNull();
    expect(panel.dialogCalls).toEqual([true, false]);
  });
});

describe("upload", () => {
  test("uploads the picked file through the engine", async () => {
    const settings = mount();
    settings.openSection();
    const fi = document.querySelector<HTMLInputElement>(
      "#stoat-soundboard-settings .sb-set-add input[type=file]",
    );
    if (!fi) throw new Error("no file input");
    const picked = file("boom.mp3");
    Object.defineProperty(fi, "files", {
      configurable: true,
      value: [picked],
    });
    fi.dispatchEvent(new Event("change", { bubbles: true }));
    expect(engine.uploads[0]).toBe(picked);
    expect(fi.value).toBe("");
    const hooks = engine.uploadHooks[0];
    expect(hooks?.confirm).toBeTypeOf("function");
    expect(hooks?.askTrim).toBeTypeOf("function");
  });

  test("resolves the confirm hook through the dialog", async () => {
    const settings = mount();
    settings.openSection();
    const picked = file("boom.mp3");
    settings.uploadFile(picked);
    expect(engine.uploads).toEqual([picked]);
    const hooks = engine.uploadHooks[0];
    const pending = hooks?.confirm?.(picked);
    expect(document.getElementById("stoat-soundboard-confirm")).not.toBeNull();
    click(byId("stoat-soundboard-confirm-ok"));
    await expect(pending).resolves.toBe(true);
  });

  test("resolves the trim hook through the dialog", async () => {
    const settings = mount();
    settings.openSection();
    const picked = file("boom.mp3");
    settings.uploadFile(picked);
    const hooks = engine.uploadHooks[0];
    const pending = hooks?.askTrim?.(45);
    expect(document.getElementById("stoat-soundboard-trim")).not.toBeNull();
    expect(
      textOf(byId("stoat-soundboard-trim").firstElementChild as HTMLElement),
    ).toBe("boom.mp3 is 45.0 s — pick a region (max 30 s)");
    click(byId("stoat-soundboard-trim-commit"));
    await expect(pending).resolves.toEqual({ start: 0, end: 30 });
  });

  test("uploads through the deps when they override it", () => {
    const seen: SoundboardUploadFile[] = [];
    const settings = mount({
      uploadFile: (f) => {
        seen.push(f);
        return undefined;
      },
    });
    const picked = file("boom.mp3");
    settings.uploadFile(picked);
    expect(seen).toEqual([picked]);
    expect(engine.uploads).toEqual([]);
  });
});

describe("style element", () => {
  test("puts the settings rules in the style element", () => {
    const settings = mount();
    settings.openSection();
    const el = document.getElementById(STYLE_ID);
    expect(el).not.toBeNull();
    expect(textOf(el)).toContain("#stoat-soundboard-tab.on");
  });

  test("appends the settings rules to the panel's style element", () => {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = "#stoat-soundboard-panel{color:red;}";
    document.head.appendChild(style);
    const settings = mount();
    settings.openSection();
    expect(textOf(style)).toContain("#stoat-soundboard-panel{color:red;}");
    expect(textOf(style)).toContain("#stoat-soundboard-tab.on");
  });
});

describe("dispose", () => {
  test("removes the row, the card and the listeners", () => {
    const settings = mount();
    settings.openSection();
    expect(settings.isOpen()).toBe(true);
    settings.dispose();
    expect(settings.isOpen()).toBe(false);
    expect(byIdOrNull("stoat-soundboard-tab")).toBeNull();
    expect(byIdOrNull("stoat-soundboard-settings")).toBeNull();
    expect(panel.dialogCalls).toEqual([false]);
    click(document.body);
    expect(settings.isOpen()).toBe(false);
  });

  test("stops the scratch preview it left playing", () => {
    const settings = mount();
    settings.openClipEditor(clip("a"));
    click(editor().preview);
    settings.dispose();
    expect(engine.previewStops).toBe(1);
  });

  test("unwires the outside-click listener", () => {
    const settings = mount({
      isDialogOpen: () => {
        probes++;
        return false;
      },
    });
    settings.openSection();
    click(document.body);
    expect(probes).toBe(1);
    expect(settings.isOpen()).toBe(false);
    settings.openSection();
    settings.dispose();
    click(document.body);
    expect(probes).toBe(1);
    settings.start();
    click(document.body);
    expect(probes).toBe(2);
  });
});

/** An element by id, when it may be gone */
function byIdOrNull(id: string): HTMLElement | null {
  return document.getElementById(id);
}
