/**
 * Focused tests for the pop-out module: transport choice, geometry memory,
 * duplicate-open sharing, liveness/rebind/close, watch-on-demand, notices,
 * tile decoration and the public handle.
 *
 * Harness follows diagnostics.test.ts: a jsdom window per test, globals
 * stubbed onto it, and the module re-imported per test so every install gets
 * fresh state. The default transport is Document PiP; native-transport tests
 * publish `window.native.pip` before opening.
 */
import { JSDOM } from "jsdom";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  PopoutGeoRecord,
  PopoutParticipant,
  PopoutPublication,
  PopoutRoom,
  PopoutVideoTrack,
  StoatPopoutApi,
  StoatWatchApi,
} from "./stoatPopout";

/** The repo's jsdom shim declares only the one-arg constructor; these
 *  tests build windows with a url, so the constructor is re-typed here */
const newDom = JSDOM as unknown as new (
  markup?: string,
  options?: { url?: string },
) => { window: Window & typeof globalThis };

// --- fakes -------------------------------------------------------------------

class FakeTrack {
  readyState: "live" | "ended" = "live";
  private listeners: (() => void)[] = [];
  addEventListener(_type: string, cb: () => void): void {
    this.listeners.push(cb);
  }
  removeEventListener(_type: string, cb: () => void): void {
    const i = this.listeners.indexOf(cb);
    if (i >= 0) this.listeners.splice(i, 1);
  }
  get listenerCount(): number {
    return this.listeners.length;
  }
  fireEnded(): void {
    this.readyState = "ended";
    for (const cb of [...this.listeners]) cb();
  }
}

type FakeTrackObject = {
  mediaStreamTrack: FakeTrack;
  on(event: string, cb: () => void): void;
  off(event: string, cb: () => void): void;
  fireObjectEnded(): void;
  objectListenerCount: number;
};

function makeTrackObject(): FakeTrackObject {
  const listeners: (() => void)[] = [];
  return {
    mediaStreamTrack: new FakeTrack(),
    on(_event: string, cb: () => void): void {
      listeners.push(cb);
    },
    off(_event: string, cb: () => void): void {
      const i = listeners.indexOf(cb);
      if (i >= 0) listeners.splice(i, 1);
    },
    fireObjectEnded(): void {
      for (const cb of [...listeners]) cb();
    },
    get objectListenerCount(): number {
      return listeners.length;
    },
  };
}

class FakeMediaStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[]) {
    this.tracks = tracks;
    mediaStreams.push(this);
  }
}

class FakePopoutWindow {
  closed = false;
  focusCount = 0;
  innerWidth = 960;
  innerHeight = 540;
  screenX = 100;
  screenY = 50;
  document: Document;
  private listeners = new Map<string, ((ev?: unknown) => void)[]>();
  constructor() {
    this.document = new newDom("<!doctype html><body></body>", {
      url: "http://localhost/",
    }).window.document;
  }
  addEventListener(type: string, cb: (ev?: unknown) => void): void {
    const list = this.listeners.get(type) || [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, cb: (ev?: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  }
  dispatch(type: string): void {
    for (const cb of [...(this.listeners.get(type) || [])]) cb();
  }
  close(): void {
    this.closed = true;
  }
  focus(): void {
    this.focusCount += 1;
  }
}

/** A window whose document never becomes ready: `body` stays null, so the wait
 *  polls until it gives up */
const stalledWindow = (): FakePopoutWindow => {
  const w = new FakePopoutWindow();
  w.document = { body: null } as unknown as Document;
  return w;
};

/** A window whose document is ready but whose body the child build throws on */
const brokenBodyWindow = (): FakePopoutWindow => {
  const w = new FakePopoutWindow();
  w.document.body.replaceChildren = () => {
    throw new Error("the body refuses the child");
  };
  return w;
};

// --- module state -------------------------------------------------------------

type ShareRec = {
  partKey: string;
  part: PopoutParticipant;
  pub: PopoutPublication;
  obj: FakeTrackObject;
};

type NativePip = { supported?: boolean; focusMain?: () => void };

let win: Window & typeof globalThis;
let doc: Document;
let room: PopoutRoom;
let watch: StoatWatchApi;
let tickSpy: Mock<() => void>;
let noticeSpy: Mock<(title: string, text: string) => void>;
let openWindows: FakePopoutWindow[] = [];
let pipWindows: FakePopoutWindow[] = [];
let pipRequests: ({ width?: number; height?: number } | undefined)[] = [];
let openCalls: {
  url: string | null;
  name: string | null;
  features: string | null;
}[] = [];
let mediaStreams: FakeMediaStream[] = [];
let shareRegistry: Map<string, ShareRec> = new Map();
/** A window the PiP request hands back instead of a fresh fake */
let pipWindowOverride: FakePopoutWindow | null = null;
let partN = 0;
let openReturnsNull = false;

function openStub(
  targetUrl?: string | null,
  windowName?: string,
  features?: string,
): Window | null {
  openCalls.push({
    url: targetUrl ?? null,
    name: windowName ?? null,
    features: features ?? null,
  });
  if (openReturnsNull) return null;
  const w = new FakePopoutWindow();
  openWindows.push(w);
  return w as unknown as Window;
}

const api = (): StoatPopoutApi => win.__stoatPopout!;
const popoutWindow = (sid: string): FakePopoutWindow =>
  api().entries.get(sid)!.win as unknown as FakePopoutWindow;
const childVideo = (sid: string): HTMLVideoElement | null =>
  api().entries.get(sid)!.video;
const childDoc = (sid: string): Document => popoutWindow(sid).document;

/** The track the child video was built with (jsdom video has no real srcObject
 *  property; the assignment round-trips as an expando) */
function srcTrackOf(video: HTMLVideoElement | null): FakeTrack | undefined {
  const so = video && (video as unknown as { srcObject?: unknown }).srcObject;
  if (so instanceof FakeMediaStream && so.tracks.length) return so.tracks[0];
  const last = mediaStreams[mediaStreams.length - 1];
  return last && last.tracks.length ? last.tracks[0] : undefined;
}

function addTile(): HTMLElement {
  const tile = doc.createElement("div");
  tile.className = "vc_tile";
  doc.body.append(tile);
  return tile;
}

function withNative(pip: NativePip | undefined): void {
  (win as unknown as { native?: { pip?: NativePip } }).native = pip
    ? { pip }
    : undefined;
}

function seedGeo(record: unknown): void {
  win.localStorage.setItem("stoat-pip-geo", JSON.stringify(record));
}

function geoRecord(): PopoutGeoRecord | null {
  const raw = win.localStorage.getItem("stoat-pip-geo");
  return raw ? (JSON.parse(raw) as PopoutGeoRecord) : null;
}

function addShare(
  sid: string,
  opts: {
    track?: { attachedElements?: (Element | null | undefined)[] };
    isSubscribed?: boolean;
    requestedMaxQuality?: number;
  } = {},
): ShareRec {
  partN += 1;
  const obj = makeTrackObject();
  const pub: PopoutPublication = {
    trackSid: sid,
    source: "screen_share",
    track: opts.track ?? { attachedElements: [] },
    videoTrack: obj as unknown as PopoutVideoTrack,
    isSubscribed: opts.isSubscribed ?? true,
    requestedMaxQuality: opts.requestedMaxQuality ?? 1,
    setVideoQuality: vi.fn(),
  };
  const part: PopoutParticipant = {
    trackPublications: new Map([[`pub-${sid}`, pub]]),
  };
  const partKey = `p${partN}`;
  room.remoteParticipants.set(partKey, part);
  const rec: ShareRec = { partKey, part, pub, obj };
  shareRegistry.set(sid, rec);
  return rec;
}

function removeShare(sid: string): void {
  const rec = shareRegistry.get(sid);
  if (!rec) return;
  room.remoteParticipants.delete(rec.partKey);
  shareRegistry.delete(sid);
}

const qualitySpyOf = (sid: string): ReturnType<typeof vi.fn> =>
  shareRegistry.get(sid)!.pub.setVideoQuality as unknown as ReturnType<
    typeof vi.fn
  >;

const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number): Promise<unknown> =>
  vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  const created = new newDom("<!doctype html><body></body>", {
    url: "http://localhost/",
  });
  win = created.window as Window & typeof globalThis;
  doc = win.document;
  room = { remoteParticipants: new Map() };
  shareRegistry = new Map();
  partN = 0;
  openWindows = [];
  pipWindows = [];
  pipRequests = [];
  openCalls = [];
  mediaStreams = [];
  openReturnsNull = false;
  pipWindowOverride = null;
  tickSpy = vi.fn<() => void>();
  noticeSpy = vi.fn<(title: string, text: string) => void>();
  watch = { pins: new Set<string>(), tick: tickSpy };
  win.__stoatRtc = { room: () => room };
  win.__stoatWatch = watch;
  win.__voiceAdminUI = { notice: noticeSpy };
  win.documentPictureInPicture = {
    requestWindow: async (options?: {
      width?: number;
      height?: number;
    }): Promise<Window> => {
      pipRequests.push(options);
      if (pipWindowOverride) return pipWindowOverride as unknown as Window;
      const w = new FakePopoutWindow();
      pipWindows.push(w);
      return w as unknown as Window;
    },
  };
  win.open = openStub as typeof win.open;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", win.localStorage);
  vi.stubGlobal("screen", { availLeft: 0, availTop: 0 });
  vi.stubGlobal(
    "getComputedStyle",
    (el: Element): CSSStyleDeclaration => win.getComputedStyle(el),
  );
  vi.stubGlobal("MediaStream", FakeMediaStream);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.resetModules();
  await import("./stoatPopout");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// --- transport choice ----------------------------------------------------------

describe("transport choice", () => {
  test("native: window.open with cascaded features, drag strip and return control", async () => {
    withNative({ supported: true });
    const rec = addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls).toHaveLength(1);
    const call = openCalls[0];
    expect(call.url).toBe("about:blank");
    expect(call.name).toBe("stoat-popout-s1");
    expect(call.features).toBe("popup=yes,width=960,height=540,left=48,top=48");
    const cd = childDoc("s1");
    expect(cd.title).toBe("Stoat stream");
    const video = childVideo("s1");
    expect(srcTrackOf(video)).toBe(rec.obj.mediaStreamTrack);
    expect(video!.dataset.stoatDrag).toBe("drag");
    const strip = cd.querySelector<HTMLElement>(".stoat-popout-strip");
    expect(strip).toBeTruthy();
    expect(strip!.dataset.stoatDrag).toBe("drag");
    const back = cd.querySelector<HTMLElement>("button");
    expect(back!.textContent).toBe("Return to app");
    expect(back!.style.zIndex).toBe("20");
    expect(back!.dataset.stoatDrag).toBe("no-drag");
    expect(api().transport()).toBe("window");
  });

  test("document: requestWindow takes the remembered geometry", async () => {
    const rec = addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(pipRequests).toEqual([{ width: 960, height: 540 }]);
    expect(openCalls).toHaveLength(0);
    const cd = childDoc("s1");
    expect(cd.querySelector(".stoat-popout-strip")).toBeNull();
    expect(srcTrackOf(childVideo("s1"))).toBe(rec.obj.mediaStreamTrack);
    expect(api().transport()).toBe("document");
  });

  test("neither transport: no handle is installed", async () => {
    const win2 = new newDom("<!doctype html><body></body>", {
      url: "http://localhost/",
    }).window as Window & typeof globalThis;
    vi.stubGlobal("window", win2);
    vi.stubGlobal("document", win2.document);
    vi.resetModules();
    await import("./stoatPopout");
    expect(win2.__stoatPopout).toBeUndefined();
  });

  test("window.open returns null: error, warn and notice", async () => {
    withNative({ supported: true });
    openReturnsNull = true;
    addShare("s1");
    expect(await api().open("s1")).toBe(false);
    expect(api().lastError()).toBe(
      "window.open returned null (the window is blocked or was refused)",
    );
    expect(console.warn).toHaveBeenCalledWith(
      "stoat-popout: window.open failed for",
      "s1",
      "—",
      "window.open returned null (the window is blocked or was refused)",
    );
    expect(noticeSpy).toHaveBeenCalledWith(
      "Detached window unavailable",
      "This client could not open a floating stream window. Open Stoat in a browser to detach streams.",
    );
    expect(api().entries.size).toBe(0);
  });

  test("requestWindow throws: error, warn and notice", async () => {
    addShare("s1");
    win.documentPictureInPicture = {
      requestWindow: async (): Promise<Window> => {
        throw new Error("pip denied");
      },
    };
    expect(await api().open("s1")).toBe(false);
    expect(api().lastError()).toBe("pip denied");
    expect(console.warn).toHaveBeenCalledWith(
      "stoat-popout: requestWindow failed —",
      "pip denied",
    );
    expect(noticeSpy).toHaveBeenCalledWith(
      "Detached window unavailable",
      "This client could not open a floating stream window. Open Stoat in a browser to detach streams.",
    );
    expect(api().entries.size).toBe(0);
  });
});

// --- geometry --------------------------------------------------------------------

describe("geometry", () => {
  test("no remembered geometry: default size cascaded from the work area", async () => {
    withNative({ supported: true });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=960,height=540,left=48,top=48",
    );
  });

  test("the per-stream record wins over the default", async () => {
    withNative({ supported: true });
    seedGeo({ streams: { s1: { width: 800, height: 600 } } });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=800,height=600,left=48,top=48",
    );
  });

  test("the top-level record is the fallback", async () => {
    withNative({ supported: true });
    seedGeo({ width: 1000, height: 700 });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=1000,height=700,left=48,top=48",
    );
  });

  test("a remembered position wins over the cascade", async () => {
    withNative({ supported: true });
    seedGeo({ streams: { s1: { width: 800, height: 600, x: 120, y: 90 } } });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=800,height=600,left=120,top=90",
    );
  });

  test("out-of-range sizes fall back to the default", async () => {
    withNative({ supported: true });
    seedGeo({ streams: { s1: { width: 319, height: 540 } } });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=960,height=540,left=48,top=48",
    );
    api().close("s1");
    seedGeo({ width: 960, height: 179 });
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[1].features).toBe(
      "popup=yes,width=960,height=540,left=48,top=48",
    );
  });

  test("rememberGeo records size and native position", async () => {
    withNative({ supported: true });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(geoRecord()).toEqual({
      width: 960,
      height: 540,
      x: 100,
      y: 50,
      streams: { s1: { width: 960, height: 540, x: 100, y: 50 } },
    });
  });

  test("document windows remember size without position", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const rec = geoRecord();
    expect(rec?.streams?.s1).toEqual({ width: 960, height: 540 });
    expect(rec?.x).toBeUndefined();
    expect(rec?.y).toBeUndefined();
  });

  test("matching geometry does not rewrite storage", async () => {
    withNative({ supported: true });
    seedGeo({
      width: 960,
      height: 540,
      x: 100,
      y: 50,
      streams: { s1: { width: 960, height: 540, x: 100, y: 50 } },
      marker: 7,
    });
    const before = win.localStorage.getItem("stoat-pip-geo");
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(win.localStorage.getItem("stoat-pip-geo")).toBe(before);
    expect((JSON.parse(before!) as { marker?: number }).marker).toBe(7);
  });

  test("resize updates the remembered size", async () => {
    withNative({ supported: true });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const w = popoutWindow("s1");
    w.innerWidth = 800;
    w.innerHeight = 600;
    w.dispatch("resize");
    expect(geoRecord()?.width).toBe(800);
    expect(geoRecord()?.streams?.s1?.width).toBe(800);
  });

  test("new windows cascade by the number already open", async () => {
    withNative({ supported: true });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(openCalls[0].features).toBe(
      "popup=yes,width=960,height=540,left=48,top=48",
    );
    seedGeo({ width: 960, height: 540, streams: {} });
    addShare("s2");
    expect(await api().open("s2")).toBe(true);
    expect(openCalls[1].features).toBe(
      "popup=yes,width=960,height=540,left=76,top=76",
    );
  });
});

// --- duplicate opens -------------------------------------------------------------

describe("duplicate opens", () => {
  test("the in-flight open is shared per sid", async () => {
    addShare("s1");
    const p1 = api().open("s1");
    const p2 = api().open("s1");
    expect(p1).toBe(p2);
    expect(await p1).toBe(true);
    expect(await p2).toBe(true);
    expect(pipWindows).toHaveLength(1);
    expect(api().entries.size).toBe(1);
  });

  test("reopening a live window focuses it instead of opening another", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    expect(await api().open("s1")).toBe(true);
    const w = popoutWindow("s1");
    expect(w.focusCount).toBe(1);
    expect(pipWindows).toHaveLength(1);
  });

  test("a stale closed window is cleaned up before reopening", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const w1 = popoutWindow("s1");
    w1.closed = true;
    expect(await api().open("s1")).toBe(true);
    expect(pipWindows).toHaveLength(2);
    expect(api().entries.size).toBe(1);
    expect(qualitySpyOf("s1").mock.calls).toEqual([[2], [1], [2]]);
  });
});

// --- liveness, rebind and close ---------------------------------------------------

describe("liveness, rebind and close", () => {
  test("the share ending closes the window and hands quality back", async () => {
    const rec = addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const w = popoutWindow("s1");
    rec.obj.mediaStreamTrack.fireEnded();
    expect(w.closed).toBe(true);
    expect(api().entries.size).toBe(0);
    expect(rec.obj.mediaStreamTrack.listenerCount).toBe(0);
    expect(rec.obj.objectListenerCount).toBe(0);
    expect(qualitySpyOf("s1").mock.calls).toEqual([[2], [1]]);
  });

  test("a superseded track rebinds the window instead of closing it", async () => {
    const rec = addShare("s1");
    const objB = makeTrackObject();
    expect(await api().open("s1")).toBe(true);
    rec.pub.videoTrack = objB as unknown as PopoutVideoTrack;
    rec.obj.mediaStreamTrack.fireEnded();
    expect(rec.obj.mediaStreamTrack.listenerCount).toBe(0);
    expect(rec.obj.objectListenerCount).toBe(0);
    expect(objB.mediaStreamTrack.listenerCount).toBe(1);
    expect(objB.objectListenerCount).toBe(1);
    expect(srcTrackOf(childVideo("s1"))).toBe(objB.mediaStreamTrack);
    expect(api().entries.get("s1")!.pub).toBe(rec.pub);
    expect(popoutWindow("s1").closed).toBe(false);
    const w = popoutWindow("s1");
    objB.mediaStreamTrack.fireEnded();
    expect(w.closed).toBe(true);
    expect(api().entries.size).toBe(0);
  });

  test("the track object ending closes the window", async () => {
    const rec = addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const w = popoutWindow("s1");
    rec.obj.fireObjectEnded();
    expect(w.closed).toBe(true);
    expect(api().entries.size).toBe(0);
  });

  test("tick cleans up a publication that left the room", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const w = popoutWindow("s1");
    const spy = qualitySpyOf("s1");
    removeShare("s1");
    await advance(1000);
    expect(api().entries.size).toBe(0);
    expect(w.closed).toBe(true);
    expect(spy.mock.calls).toEqual([[2], [1]]);
  });

  test("tick cleans up an entry whose window died", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    popoutWindow("s1").closed = true;
    await advance(1000);
    expect(api().entries.size).toBe(0);
  });

  test("closeAll closes every pop-out", async () => {
    withNative({ supported: true });
    addShare("s1");
    addShare("s2");
    expect(await api().open("s1")).toBe(true);
    expect(await api().open("s2")).toBe(true);
    expect(openWindows).toHaveLength(2);
    api().closeAll();
    expect(api().entries.size).toBe(0);
    expect(openWindows.every((w) => w.closed)).toBe(true);
  });

  test("the child window's pagehide remembers geometry and cleans up", async () => {
    withNative({ supported: true });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    popoutWindow("s1").dispatch("pagehide");
    expect(api().entries.size).toBe(0);
    expect(openWindows[0].closed).toBe(true);
    expect(geoRecord()?.streams?.s1).toBeDefined();
  });

  test("Return to app closes the window and focuses the shell", async () => {
    const focusMain = vi.fn();
    withNative({ supported: true, focusMain });
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const back = childDoc("s1").querySelector<HTMLElement>("button");
    expect(back).toBeTruthy();
    back!.click();
    expect(api().entries.size).toBe(0);
    expect(openWindows[0].closed).toBe(true);
    expect(focusMain).toHaveBeenCalledTimes(1);
  });
});

// --- watch on demand ---------------------------------------------------------------

describe("watch on demand", () => {
  test("an unwatched share is pinned and waited for", async () => {
    const rec = addShare("s1", { isSubscribed: false });
    tickSpy.mockImplementation(() => {
      rec.pub.isSubscribed = true;
    });
    const p = api().open("s1");
    await advance(3000);
    expect(await p).toBe(true);
    expect(watch.pins.has("s1")).toBe(true);
    expect(srcTrackOf(childVideo("s1"))).toBe(rec.obj.mediaStreamTrack);
  });

  test("the wait times out with a notice and keeps the pin", async () => {
    addShare("s1", { isSubscribed: false });
    const p = api().open("s1");
    await advance(7000);
    expect(await p).toBe(false);
    expect(watch.pins.has("s1")).toBe(true);
    expect(noticeSpy).toHaveBeenCalledWith(
      "Detached window unavailable",
      "That share is not playing yet — click it to watch, then pop it out.",
    );
    expect(api().entries.size).toBe(0);
  });

  test("a track swap during the wait wins over the stale track", async () => {
    const rec = addShare("s1", { isSubscribed: false });
    const objB = makeTrackObject();
    tickSpy.mockImplementation(() => {
      rec.pub.isSubscribed = true;
      setTimeout(() => {
        rec.pub.videoTrack = objB as unknown as PopoutVideoTrack;
      }, 500);
    });
    const p = api().open("s1");
    await advance(700);
    expect(await p).toBe(true);
    expect(srcTrackOf(childVideo("s1"))).toBe(objB.mediaStreamTrack);
  });
});

// --- the pin ---------------------------------------------------------------------------

describe("the pin", () => {
  test("the pin lands before the wait, so the guard cannot unsubscribe the share", async () => {
    addShare("s1");
    pipWindowOverride = stalledWindow();
    const p = api().open("s1");
    await settle();
    expect(api().entries.has("s1")).toBe(true);
    expect(watch.pins.has("s1")).toBe(true);
    await advance(5000);
    expect(await p).toBe(false);
    expect(api().entries.size).toBe(0);
    expect(watch.pins.has("s1")).toBe(false);
  });

  test("an open whose child build throws drops the pin it put", async () => {
    addShare("s1");
    pipWindowOverride = brokenBodyWindow();
    expect(await api().open("s1")).toBe(false);
    expect(watch.pins.has("s1")).toBe(false);
    expect(api().entries.size).toBe(0);
    expect(api().lastError()).toBe("the body refuses the child");
  });
});

// --- notices ------------------------------------------------------------------------

describe("notices", () => {
  test("without the admin UI the toast carries the heading and self-removes", async () => {
    withNative({ supported: true });
    openReturnsNull = true;
    win.__voiceAdminUI = undefined;
    addShare("s1");
    expect(await api().open("s1")).toBe(false);
    const toast = doc.body.lastElementChild as HTMLElement | null;
    expect(toast).toBeTruthy();
    expect(toast!.textContent).toBe(
      "Detached window unavailable — This client could not open a floating stream window. Open Stoat in a browser to detach streams.",
    );
    await advance(9000);
    expect(doc.body.lastElementChild).toBeNull();
  });
});

// --- decorate and tick ---------------------------------------------------------------

describe("decorate and tick", () => {
  test("a share tile grows a pop-out button", async () => {
    const tile = addTile();
    addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    expect(tile.dataset.stoatPopSid).toBe("s1");
    const btn = tile.querySelector<HTMLButtonElement>(".stoat-popout-btn");
    expect(btn).toBeTruthy();
    expect(btn!.textContent).toBe("open_in_new");
    expect(btn!.title).toBe("Pop out this stream");
    expect(btn!.type).toBe("button");
    expect(btn!.style.fontFamily).toBe("Material Symbols Outlined");
    expect(btn!.style.fontSize).toBe("18px");
    expect(btn!.style.opacity).toBe("0.6");
  });

  test("hover brightens the button", async () => {
    const tile = addTile();
    addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    const btn = tile.querySelector<HTMLButtonElement>(".stoat-popout-btn")!;
    btn.dispatchEvent(new win.Event("mouseenter"));
    expect(btn.style.opacity).toBe("1");
    btn.dispatchEvent(new win.Event("mouseleave"));
    expect(btn.style.opacity).toBe("0.6");
  });

  test("clicking the button opens the share's window", async () => {
    const tile = addTile();
    addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    const btn = tile.querySelector<HTMLButtonElement>(".stoat-popout-btn")!;
    btn.click();
    await settle();
    expect(api().entries.size).toBe(1);
  });

  test("the watch plate's tile is decorated when the track carries no tile", async () => {
    const tile = doc.createElement("div");
    tile.className = "vc_tile";
    const plate = doc.createElement("div");
    plate.className = "stoat-watch-btn";
    plate.dataset.sid = "s1";
    tile.append(plate);
    doc.body.append(tile);
    addShare("s1");
    await advance(1000);
    expect(tile.querySelector(".stoat-popout-btn")).toBeTruthy();
  });

  test("shareTile is the last resort for layouts without a plate", async () => {
    const tile = addTile();
    const rec = addShare("s1");
    const shareTile = vi.fn(() => tile);
    win.__stoatWatch = { pins: new Set<string>(), tick: tickSpy, shareTile };
    await advance(1000);
    expect(shareTile).toHaveBeenCalledWith(rec.part, "s1");
    expect(tile.querySelector(".stoat-popout-btn")).toBeTruthy();
  });

  test("tick removes buttons whose publication is gone", async () => {
    const tile = addTile();
    addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    expect(tile.querySelector(".stoat-popout-btn")).toBeTruthy();
    removeShare("s1");
    await advance(1000);
    expect(tile.querySelector(".stoat-popout-btn")).toBeNull();
  });

  test("a tile reused for another share keeps a single button", async () => {
    const tile = addTile();
    addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    addShare("s2", { track: { attachedElements: [tile] } });
    await advance(1000);
    expect(tile.querySelectorAll(".stoat-popout-btn")).toHaveLength(1);
    expect(tile.dataset.stoatPopSid).toBe("s2");
  });

  test("a transient track loss dims the button instead of eating it", async () => {
    const tile = addTile();
    const rec = addShare("s1", { track: { attachedElements: [tile] } });
    await advance(1000);
    const btn = tile.querySelector<HTMLButtonElement>(".stoat-popout-btn")!;
    expect(btn.style.opacity).toBe("0.6");
    rec.pub.videoTrack = undefined;
    await advance(1000);
    expect(btn.style.opacity).toBe("0.35");
  });
});

// --- document PiP single window -------------------------------------------------------

describe("document PiP single window", () => {
  test("opening a second share closes the first Document PiP window", async () => {
    addShare("s1");
    addShare("s2");
    expect(await api().open("s1")).toBe(true);
    expect(pipWindows).toHaveLength(1);
    expect(await api().open("s2")).toBe(true);
    expect(pipWindows[0].closed).toBe(true);
    expect(api().sids()).toEqual(["s2"]);
    expect(pipRequests).toHaveLength(2);
    expect(api().entries.size).toBe(1);
  });
});

// --- api surface ------------------------------------------------------------------------

describe("api surface", () => {
  test("the handle reports sids, video, transport and geometry", async () => {
    withNative({ supported: true });
    addShare("s1");
    addShare("s2");
    expect(await api().open("s1")).toBe(true);
    expect(await api().open("s2")).toBe(true);
    const a = api();
    expect(a.sid()).toBe("s2");
    expect(a.sids()).toEqual(["s1", "s2"]);
    expect(a.video("s1")).toBe(childVideo("s1"));
    expect(a.video()).toBe(childVideo("s2"));
    expect(a.transport()).toBe("window");
    expect(a.isOpen("s1")).toBe(true);
    expect(a.isOpen()).toBe(true);
    expect(a.lastError()).toBeNull();
    expect(a.entries.size).toBe(2);
    expect(a.geo().width).toBe(960);
  });
});

// --- install idempotency ------------------------------------------------------------------

describe("install idempotency", () => {
  test("a second install keeps the first handle", async () => {
    addShare("s1");
    expect(await api().open("s1")).toBe(true);
    const first = win.__stoatPopout;
    vi.resetModules();
    await import("./stoatPopout");
    expect(win.__stoatPopout).toBe(first);
    expect(api().entries.size).toBe(1);
  });
});

// --- invalid sid -------------------------------------------------------------------------

describe("invalid sid", () => {
  test("an unrecognised stream id is rejected with a notice", async () => {
    expect(await api().open("bad sid")).toBe(false);
    expect(api().lastError()).toBe("invalid stream id: bad sid");
    expect(console.warn).toHaveBeenCalledWith(
      "stoat-popout: open rejected sid —",
      "invalid stream id: bad sid",
    );
    expect(noticeSpy).toHaveBeenCalledWith(
      "Detached window unavailable",
      "Pop-out was asked for a stream id the client does not recognise.",
    );
  });
});
