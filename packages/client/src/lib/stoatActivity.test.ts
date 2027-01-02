/**
 * @vitest-environment jsdom
 *
 * The activity sampler against injected globals, document, window, timers, store, fetch,
 * clock, call state and observer: the 20 s trailing window and the rank it carries, the four
 * listeners, the watch-idle sampler's observer path and its viewport fallback, the platform
 * idle tick, the room binding, the deafen report and its retry, the orphan re-report pair, and
 * what `dispose()` unwinds.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  StoatActivity,
  StoatIntersectionEntry,
  StoatIntersectionFactory,
} from "./stoatActivity";
import { createStoatActivity } from "./stoatActivity";
import type { StoatVoiceAdminRequestInit } from "./stoatVoiceAdminCore";
import type {
  StoatActivityKind,
  StoatActivityWindowView,
  StoatNativeView,
  StoatRoomView,
  StoatRtcView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimers,
  StoatWatchView,
} from "./stoatVoiceAdminGlobals";

/** The endpoint the activity report posts to */
const ACTIVITY = "/voice-admin/activity";

/** The endpoint the idle second posts to */
const IDLE = "/voice-admin/idle";

/** The endpoint the deafen report posts to */
const VOICE_STATE = "/voice-admin/voice-state";

/** The retries a deafen report with no retries reads as */
const NO_RETRIES = undefined as unknown as number;

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** A key/value store that remembers what it was given */
const store = (initial: string | null = null): StoatVoiceAdminStorage => {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};

/** The auth `localStorage` carrying the token and the local identity */
const auth = (): StoatVoiceAdminStorage =>
  store(JSON.stringify({ session: { token: "tok", userId: "me" } }));

/** A rectangle the viewport fallback reads */
interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/** A rectangle at a size */
const rect = (
  left: number,
  top: number,
  width: number,
  height: number,
): Rect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

/** The watch controller as far as the sampler reads it */
const watchOf = (pins: string[], enabled = true): StoatWatchView =>
  ({ enabled, pins: new Set(pins) }) as unknown as StoatWatchView;

/** The focused voice as far as the sampler reads it */
const voiceOf = (focusId: string | undefined): StoatRtcView =>
  ({ focusId: () => focusId }) as unknown as StoatRtcView;

/** A room the speakers binding listens on */
interface RoomDouble {
  view: StoatRoomView;
  binds: string[];
  handlers: Map<string, (...args: unknown[]) => void>;
  unbinds: string[];
  unhandlers: Map<string, (...args: unknown[]) => void>;
}

/** A room that records what the binding asked for */
const room = (): RoomDouble => {
  const binds: string[] = [];
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const unbinds: string[] = [];
  const unhandlers = new Map<string, (...args: unknown[]) => void>();
  return {
    view: {
      on: (event, handler) => {
        binds.push(event);
        handlers.set(event, handler);
      },
      off: (event, handler) => {
        unbinds.push(event);
        unhandlers.set(event, handler);
      },
    },
    binds,
    handlers,
    unbinds,
    unhandlers,
  };
};

/** A video element in the document, as far as the sampler reads it */
const video = (
  parts: {
    srcObject?: unknown;
    paused?: boolean;
    offsetWidth?: number;
    rect?: Rect;
  } = {},
): HTMLVideoElement => {
  const el = document.createElement("video");
  document.body.append(el);
  const box = parts.rect ?? rect(0, 0, 100, 100);
  el.getBoundingClientRect = () => box as DOMRect;
  Object.defineProperty(el, "srcObject", {
    value: parts.srcObject === undefined ? { id: "stream" } : parts.srcObject,
    configurable: true,
  });
  Object.defineProperty(el, "paused", {
    value: parts.paused ?? false,
    configurable: true,
  });
  Object.defineProperty(el, "offsetWidth", {
    value: parts.offsetWidth ?? 100,
    configurable: true,
  });
  return el;
};

/** The tab the sampler looks at */
const visible = (): void => {
  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
};

/** Drain a promise chain, so an async tick lands */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** One listener the window carries */
interface Listener {
  type: string;
  handler: (event: Event) => void;
  options: unknown;
}

/** A document that records the listeners it carries */
interface DocDouble {
  view: Document;
  listeners: Listener[];
  removed: Listener[];
}

/** A document with the `visibilitychange` listener recorded */
const docDouble = (): DocDouble => {
  const listeners: Listener[] = [];
  const removed: Listener[] = [];
  const view = {
    visibilityState: "visible",
    addEventListener: (
      type: string,
      handler: (event: Event) => void,
      options?: unknown,
    ) => {
      listeners.push({ type, handler, options });
    },
    removeEventListener: (
      type: string,
      handler: (event: Event) => void,
      options?: unknown,
    ) => {
      removed.push({ type, handler, options });
    },
  };
  return { view: view as unknown as Document, listeners, removed };
};

/** One observer the sampler built */
interface Observer {
  callback: (entries: StoatIntersectionEntry[]) => void;
  options: { threshold: number[] };
}

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  rtc: StoatRtcView;
  slot: { room: StoatRoomView | null };
  posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }>;
  listeners: Listener[];
  removed: Listener[];
  observers: Observer[];
  traces: Array<[string, Record<string, unknown> | undefined]>;
  clock: { at: number };
  activity: StoatActivity;
}

/** What a harness is built over */
interface HarnessParts {
  rtc?: StoatRtcView | null;
  voice?: StoatRtcView | null;
  watch?: StoatWatchView | null;
  canPublish?: (() => boolean) | null;
  native?: StoatNativeView | null;
  room?: StoatRoomView | null;
  document?: Document | null;
  inCall?: () => boolean;
  observe?: StoatIntersectionFactory;
  ok?: boolean;
  status?: number;
  rejects?: boolean;
  body?: unknown;
}

/** A sampler over injected doubles, with the four intervals armed */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }> = [];
  const listeners: Listener[] = [];
  const removed: Listener[] = [];
  const observers: Observer[] = [];
  const traces: Array<[string, Record<string, unknown> | undefined]> = [];
  const clock = { at: 0 };
  const slot = { room: parts.room ?? null };
  const rtc: StoatRtcView = parts.rtc ?? { channel: () => ({ id: "ch1" }) };
  rtc.room = () => slot.room;

  const globals: StoatVoiceAdminGlobals = {};
  globals.__stoatRtc = rtc;
  if (parts.voice !== undefined) globals.__stoatVoice = parts.voice;
  if (parts.watch !== undefined) globals.__stoatWatch = parts.watch;
  if (parts.canPublish !== undefined)
    globals.__stoatCanPublish = parts.canPublish;
  if (parts.native !== undefined) globals.native = parts.native;
  globals.__stoatTrace = (kind, data) => {
    traces.push([kind, data]);
  };

  const win: StoatActivityWindowView = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: (type, handler, options) => {
      listeners.push({ type, handler, options });
    },
    removeEventListener: (type, handler, options) => {
      removed.push({ type, handler, options });
    },
  };

  vi.useFakeTimers();

  const recordObserve: StoatIntersectionFactory = (callback, options) => {
    observers.push({ callback, options });
    return { observe: () => undefined };
  };

  const activity = createStoatActivity({
    globals: () => globals,
    document: parts.document === undefined ? document : parts.document,
    window: win,
    timers: REAL_TIMERS,
    local: auth(),
    fetch: (url, init) => {
      posts.push({ url, init });
      if (parts.rejects) return Promise.reject(new Error("boom"));
      return Promise.resolve({
        ok: parts.ok ?? true,
        status: parts.status ?? 200,
        json: () => Promise.resolve(parts.body),
      });
    },
    now: () => clock.at,
    inCall: parts.inCall,
    observe: parts.observe ?? recordObserve,
  });

  return {
    globals,
    rtc,
    slot,
    posts,
    listeners,
    removed,
    observers,
    traces,
    clock,
    activity,
  };
};

/** Drive one watch-idle pass until the share counts as watched */
const watchThrough = (harness: Harness, el: Element): void => {
  harness.activity.watchTick();
  harness.observers[0]?.callback([
    { target: el, isIntersecting: true, intersectionRatio: 0.25 },
  ]);
  harness.activity.watchTick();
};

/** The bodies of the posts so far, in order */
const bodies = (posts: Harness["posts"]): unknown[] =>
  posts.map((post) => JSON.parse(post.init.body ?? "{}"));

beforeEach(() => {
  visible();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the window", () => {
  test("a report in a closed window posts the kind", () => {
    const { posts, clock, activity } = createHarness();

    clock.at = 20000;
    activity.report("input");

    expect(posts).toEqual([
      {
        url: ACTIVITY,
        init: {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-Token": "tok",
          },
          body: '{"kind":"input"}',
        },
      },
    ]);
  });

  test("an earlier report is held until the window closes", () => {
    const { posts, clock, activity } = createHarness();

    clock.at = 10000;
    activity.report("input");

    expect(posts).toEqual([]);
    expect(activity.afk.reporting()).toBe(true);

    activity.flush(false);
    expect(posts).toHaveLength(0);

    clock.at = 20000;
    activity.flush(false);
    expect(bodies(posts)).toEqual([{ kind: "input" }]);
  });

  test("flush(true) sends whatever is pending", () => {
    const { posts, activity } = createHarness();

    activity.report("input");
    activity.flush(true);

    expect(bodies(posts)).toEqual([{ kind: "input" }]);
  });

  test("nothing pending posts nothing", () => {
    const { posts, clock, activity } = createHarness();

    clock.at = 20000;
    activity.flush(false);
    activity.flush(true);

    expect(posts).toEqual([]);
  });

  test("the strongest source wins", () => {
    const { posts, activity } = createHarness();

    activity.report("input");
    activity.report("watch");
    activity.report("voice");
    activity.flush(true);

    expect(bodies(posts)).toEqual([{ kind: "voice" }]);
  });

  test("a weaker source does not lower it", () => {
    const { posts, activity } = createHarness();

    activity.report("voice");
    activity.report("input");
    activity.flush(true);

    expect(bodies(posts)).toEqual([{ kind: "voice" }]);
  });

  test("the window resets after a flush", () => {
    const { posts, clock, activity } = createHarness();

    clock.at = 20000;
    activity.report("voice");
    expect(bodies(posts)).toEqual([{ kind: "voice" }]);

    clock.at = 40000;
    activity.report("input");
    expect(bodies(posts)).toEqual([{ kind: "voice" }, { kind: "input" }]);
  });

  test("a kind that is neither watch nor input is voice", () => {
    const { posts, activity } = createHarness();

    activity.report("nope" as StoatActivityKind);
    activity.flush(true);

    expect(bodies(posts)).toEqual([{ kind: "voice" }]);
  });

  test("a rejecting fetch is swallowed", async () => {
    const { posts, clock, activity } = createHarness({ rejects: true });

    clock.at = 20000;
    activity.report("input");
    await settle();

    expect(posts).toHaveLength(1);
    expect(activity.afk.reporting()).toBe(false);
  });
});

describe("the listeners", () => {
  test("the four events go on the window", () => {
    const { listeners } = createHarness();

    expect(listeners.map((listener) => listener.type)).toEqual([
      "pointermove",
      "keydown",
      "wheel",
      "touchstart",
    ]);
    expect(listeners[0].options).toEqual({ capture: true, passive: true });
  });

  test("one event marks the window dirty", () => {
    const { listeners, posts, activity } = createHarness();

    listeners[0].handler(new Event("pointermove"));

    expect(activity.afk.reporting()).toBe(true);
    activity.flush(true);
    expect(bodies(posts)).toEqual([{ kind: "input" }]);
  });

  test("a hidden tab raises nothing", () => {
    const { listeners, activity } = createHarness();
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });

    listeners[0].handler(new Event("pointermove"));

    expect(activity.afk.reporting()).toBe(false);
  });

  test("a null document raises nothing", () => {
    const { listeners, activity } = createHarness({ document: null });

    listeners[0].handler(new Event("pointermove"));

    expect(activity.afk.reporting()).toBe(false);
  });

  test("dispose() removes the four with capture", () => {
    const { listeners, removed, activity } = createHarness();

    activity.dispose();

    expect(removed.map((listener) => listener.type)).toEqual(
      listeners.map((listener) => listener.type),
    );
    expect(removed[0].options).toEqual({ capture: true });
    expect(removed[0].handler).toBe(listeners[0].handler);
  });
});

describe("the watch-idle sampler", () => {
  test("no watch controller settles on nothing", () => {
    const { activity } = createHarness();

    activity.watchTick();

    expect(activity.afk.watching()).toBeNull();
  });

  test("a disabled controller settles on nothing", () => {
    const { globals, activity } = createHarness({
      watch: watchOf(["u1"], false),
    });
    globals.__stoatVoice = voiceOf("f1");

    activity.watchTick();

    expect(activity.afk.watching()).toBeNull();
  });

  test("no focused voice settles on nothing", () => {
    const h = createHarness({ watch: watchOf(["u1"]) });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("the focused track wins over a pin", () => {
    const h = createHarness({
      watch: watchOf(["p1"]),
      voice: voiceOf("f1"),
    });
    const el = video();

    watchThrough(h, el);

    expect(h.activity.afk.watching()).toBe("f1");
  });

  test("the pin is the fallback", () => {
    const h = createHarness({
      watch: watchOf(["p1"]),
      voice: voiceOf(undefined),
    });
    const el = video();

    watchThrough(h, el);

    expect(h.activity.afk.watching()).toBe("p1");
  });

  test("neither a focus nor a pin settles on nothing", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf(undefined),
    });
    video();

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("a video counts once its observer entry says it is on screen", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
    });
    const el = video();

    h.activity.watchTick();
    expect(h.activity.afk.watching()).toBeNull();
    expect(h.observers).toHaveLength(1);

    h.observers[0].callback([
      { target: el, isIntersecting: true, intersectionRatio: 0.25 },
    ]);

    h.activity.watchTick();
    expect(h.activity.afk.watching()).toBe("f1");
  });

  test("an entry below a quarter does not count", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
    });
    const el = video();
    h.activity.watchTick();

    h.observers[0].callback([
      { target: el, isIntersecting: true, intersectionRatio: 0.2 },
    ]);

    h.activity.watchTick();
    expect(h.activity.afk.watching()).toBeNull();
  });

  test("a video with no stream does not count", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    video({ srcObject: null });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
    expect(h.observers).toHaveLength(0);
  });

  test("a paused video does not count", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    video({ paused: true });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("a video with no width does not count", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    video({ offsetWidth: 0 });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("a video narrower than the minimum does not count", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    video({ rect: rect(0, 0, 39, 100) });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("the observer is asked for four thresholds", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    video();

    h.activity.watchTick();

    expect(h.observers[0].options).toEqual({
      threshold: [0, 0.25, 0.5, 0.75],
    });
  });

  test("no observer falls back to the viewport rectangle", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
      observe: () => {
        throw new Error("boom");
      },
    });
    video();

    h.activity.watchTick();

    expect(h.observers).toHaveLength(0);
    expect(h.activity.afk.watching()).toBe("f1");
  });

  test("the fallback does not count a rectangle off screen", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
      observe: () => {
        throw new Error("boom");
      },
    });
    video({ rect: rect(900, 0, 100, 100) });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
  });

  test("a hidden tab settles on nothing", () => {
    const h = createHarness({ watch: watchOf([]), voice: voiceOf("f1") });
    const el = video();
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });

    h.activity.watchTick();

    expect(h.activity.afk.watching()).toBeNull();
    expect(h.observers).toHaveLength(0);
    expect(el).toBeTruthy();
  });

  test("the tick ranks watch", () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
    });
    const el = video();
    watchThrough(h, el);

    h.activity.flush(true);

    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].url).toBe(ACTIVITY);
    expect(h.posts[0].init.body).toBe('{"kind":"watch"}');
  });
});

describe("the platform idle tick", () => {
  test("no bridge posts nothing", async () => {
    const { rtc, posts, clock, activity } = createHarness();
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toEqual([]);
  });

  test("no live call posts nothing", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "idle", seconds: 12 }) },
    });
    rtc.state = () => "IDLE";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toEqual([]);
  });

  test("an injected inCall() is asked", async () => {
    const { posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "idle", seconds: 12 }) },
      inCall: () => true,
    });

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(IDLE);
    expect(posts[0].init.body).toBe('{"idlesec":12}');
  });

  test("unknown posts nothing", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "unknown", seconds: 12 }) },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toEqual([]);
  });

  test("active reports input", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "active" }) },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(ACTIVITY);
    expect(posts[0].init.body).toBe('{"kind":"input"}');
  });

  test("idle posts the seconds", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "idle", seconds: 12 }) },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toEqual([
      {
        url: IDLE,
        init: {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-Token": "tok",
          },
          body: '{"idlesec":12}',
        },
      },
    ]);
  });

  test("the post is throttled to a minute", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "idle", seconds: 12 }) },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    activity.idleTick();
    await settle();

    expect(posts).toHaveLength(1);
  });

  test("a settled watch suppresses the post", async () => {
    const h = createHarness({
      watch: watchOf([]),
      voice: voiceOf("f1"),
      native: { systemIdle: () => ({ state: "idle", seconds: 12 }) },
    });
    h.rtc.state = () => "CONNECTED";
    const el = video();
    watchThrough(h, el);
    expect(h.activity.afk.watching()).toBe("f1");

    h.clock.at = 100000;
    h.activity.idleTick();
    await settle();

    expect(h.posts).toEqual([]);
  });

  test("negative seconds floor at zero", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: { systemIdle: () => ({ state: "idle", seconds: -5 }) },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts[0].init.body).toBe('{"idlesec":0}');
  });

  test("a rejecting systemIdle is swallowed", async () => {
    const { rtc, posts, clock, activity } = createHarness({
      native: {
        systemIdle: () => Promise.reject(new Error("boom")),
      },
    });
    rtc.state = () => "CONNECTED";

    clock.at = 100000;
    activity.idleTick();
    await settle();

    expect(posts).toEqual([]);
  });
});

describe("the room binding", () => {
  test("no room binds nothing", () => {
    const { posts, activity } = createHarness();

    activity.roomTick();

    expect(posts).toEqual([]);
  });

  test("a room binds the speakers and reports voice", () => {
    const double = room();
    const { posts, slot, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();

    expect(double.binds).toEqual(["activeSpeakersChanged"]);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(ACTIVITY);
    expect(posts[0].init.body).toBe('{"kind":"voice"}');
  });

  test("the same room does not re-bind", () => {
    const double = room();
    const { slot, posts, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();
    activity.roomTick();

    expect(double.binds).toEqual(["activeSpeakersChanged"]);
    expect(posts).toHaveLength(1);
  });

  test("a speaker who is me reports and another does not", () => {
    const double = room();
    const { slot, posts, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();
    expect(posts).toHaveLength(1);

    clock.at = 60000;
    double.handlers.get("activeSpeakersChanged")?.([{ identity: "me" }]);
    expect(posts).toHaveLength(2);

    clock.at = 80000;
    double.handlers.get("activeSpeakersChanged")?.([{ identity: "u1" }]);
    expect(posts).toHaveLength(2);
  });

  test("a handler whose list is not an array reports nothing", () => {
    const double = room();
    const { slot, posts, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();

    double.handlers.get("activeSpeakersChanged")?.("nope");
    double.handlers.get("activeSpeakersChanged")?.([{ identity: 42 }]);

    expect(posts).toHaveLength(1);
  });
});

describe("the deafen report", () => {
  test("no channel id posts nothing", () => {
    const { rtc, posts, activity } = createHarness();
    rtc.channel = () => null;

    activity.reportDeafen(1);

    expect(posts).toEqual([]);
  });

  test("the payload carries the channel and both flags", () => {
    const { rtc, posts, activity } = createHarness();
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(0);

    expect(posts).toEqual([
      {
        url: VOICE_STATE,
        init: {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Session-Token": "tok",
          },
          body: '{"channel":"ch1","receiving":true,"publishing":true}',
        },
      },
    ]);
  });

  test("deafened and a blocked publisher are both false", () => {
    const { rtc, posts, activity } = createHarness({
      canPublish: () => false,
    });
    rtc.deafen = () => true;
    rtc.transmitting = () => true;

    activity.reportDeafen(0);

    expect(posts[0].init.body).toBe(
      '{"channel":"ch1","receiving":false,"publishing":false}',
    );
  });

  test("the microphone reader is the fallback", () => {
    const { rtc, posts, activity } = createHarness();
    rtc.microphone = () => true;

    activity.reportDeafen(0);

    expect(posts[0].init.body).toBe(
      '{"channel":"ch1","receiving":true,"publishing":true}',
    );
  });

  test("the send and the result are traced", async () => {
    const { rtc, traces, activity } = createHarness();
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(0);
    await settle();

    expect(traces).toEqual([
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 0 },
      ],
      [
        "report:result",
        { status: 200, channel: "ch1", receiving: true, publishing: true },
      ],
    ]);
  });

  test("a 404 retries down to zero", async () => {
    const { rtc, posts, traces, activity } = createHarness({ status: 404 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(2);
    await settle();
    expect(posts).toHaveLength(1);
    expect(traces.filter(([kind]) => kind === "report:retry")).toEqual([
      ["report:retry", { left: 1, channel: "ch1" }],
    ]);

    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(3);
    expect(traces.filter(([kind]) => kind === "report:retry")).toEqual([
      ["report:retry", { left: 1, channel: "ch1" }],
      ["report:retry", { left: 0, channel: "ch1" }],
    ]);
  });

  test("a 5xx retries once", async () => {
    const { rtc, posts, activity } = createHarness({ status: 500 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    await settle();
    expect(posts).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(2);
  });

  test("two fresh calls inside the retry window produce one chain", async () => {
    const { rtc, posts, traces, activity } = createHarness({ status: 404 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    await settle();
    activity.reportDeafen(1);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);

    expect(posts).toHaveLength(3);
    expect(traces.filter(([kind]) => kind === "report:send")).toEqual([
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 1 },
      ],
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 1 },
      ],
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 0 },
      ],
    ]);
  });

  test("a superseded retry does not post", async () => {
    const { rtc, posts, traces, activity } = createHarness({ status: 404 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    activity.reportDeafen(1);
    await settle();
    await vi.advanceTimersByTimeAsync(1500);

    expect(posts).toHaveLength(3);
    expect(traces.filter(([kind]) => kind === "report:retry")).toEqual([
      ["report:retry", { left: 0, channel: "ch1" }],
    ]);
  });

  test("a 500 with retries left still retries once", async () => {
    const { rtc, posts, traces, activity } = createHarness({ status: 500 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);

    expect(posts).toHaveLength(2);
    expect(traces.filter(([kind]) => kind === "report:retry")).toEqual([
      ["report:retry", { left: 0, channel: "ch1" }],
    ]);
  });

  test("a 200 does not retry", async () => {
    const { rtc, posts, activity } = createHarness();
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(2);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);

    expect(posts).toHaveLength(1);
  });

  test("an undefined retries is the no-retry case", async () => {
    const { rtc, posts, traces, activity } = createHarness({ status: 404 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(NO_RETRIES);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);

    expect(posts).toHaveLength(1);
    expect(traces.filter(([kind]) => kind === "report:retry")).toEqual([]);
  });

  test("a rejection traces the error", async () => {
    const { rtc, posts, traces, activity } = createHarness({ rejects: true });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    await settle();

    expect(posts).toHaveLength(1);
    expect(traces).toEqual([
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 1 },
      ],
      ["report:error", { err: "Error: boom", channel: "ch1" }],
    ]);
  });
});

describe("the orphan re-report", () => {
  test("the tick re-reports while in a call", async () => {
    const { rtc, traces } = createHarness();
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    await vi.advanceTimersByTimeAsync(20000);

    expect(traces.filter(([kind]) => kind === "report:send")).toEqual([
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 0 },
      ],
    ]);
  });

  test("the tick posts nothing without a channel", async () => {
    const { posts } = createHarness({ rtc: {} });

    await vi.advanceTimersByTimeAsync(20000);

    expect(posts).toEqual([]);
  });

  test("the tick posts nothing without a controller", async () => {
    const { globals, posts } = createHarness();
    delete globals.__stoatRtc;

    await vi.advanceTimersByTimeAsync(20000);

    expect(posts).toEqual([]);
  });

  test("the visibilitychange listener goes on the document", () => {
    const doc = docDouble();
    createHarness({ document: doc.view });

    expect(doc.listeners.map((listener) => listener.type)).toEqual([
      "visibilitychange",
    ]);
    expect(doc.listeners[0]?.options).toBeUndefined();
  });

  test("a null document carries no listener", () => {
    const doc = docDouble();
    const { activity } = createHarness({ document: null });

    activity.dispose();

    expect(doc.listeners).toEqual([]);
    expect(doc.removed).toEqual([]);
  });

  test("coming back to a visible tab re-reports with retries", async () => {
    const doc = docDouble();
    const { rtc, posts, traces } = createHarness({ document: doc.view });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    doc.listeners[0]?.handler(new Event("visibilitychange"));

    expect(traces.filter(([kind]) => kind === "report:send")).toEqual([
      [
        "report:send",
        { channel: "ch1", receiving: true, publishing: true, retries: 2 },
      ],
    ]);
    expect(bodies(posts)).toEqual([
      { channel: "ch1", receiving: true, publishing: true },
    ]);
  });

  test("a hidden tab re-reports nothing", async () => {
    const doc = docDouble();
    Object.defineProperty(doc.view, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    const { posts } = createHarness({ document: doc.view });

    doc.listeners[0]?.handler(new Event("visibilitychange"));

    expect(posts).toEqual([]);
  });

  test("a visible tab without a channel re-reports nothing", async () => {
    const doc = docDouble();
    const { posts } = createHarness({
      document: doc.view,
      rtc: {},
    });

    doc.listeners[0]?.handler(new Event("visibilitychange"));

    expect(posts).toEqual([]);
  });

  test("a visible tab without a controller re-reports nothing", async () => {
    const doc = docDouble();
    const { globals, posts } = createHarness({ document: doc.view });
    delete globals.__stoatRtc;

    doc.listeners[0]?.handler(new Event("visibilitychange"));

    expect(posts).toEqual([]);
  });

  test("a 404 retry from a visible tab keeps its own count", async () => {
    const doc = docDouble();
    const { rtc, posts } = createHarness({
      document: doc.view,
      status: 404,
    });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    doc.listeners[0]?.handler(new Event("visibilitychange"));
    await settle();
    expect(posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1500);
    expect(posts).toHaveLength(3);
  });
});

describe("dispose()", () => {
  test("the flush interval stops", async () => {
    const live = createHarness();
    live.clock.at = 20000;
    live.activity.report("input");
    live.activity.report("input");
    live.clock.at = 41000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(live.posts).toHaveLength(2);

    const { posts, clock, activity } = createHarness();
    clock.at = 20000;
    activity.report("input");
    activity.report("input");
    activity.dispose();
    clock.at = 41000;
    await vi.advanceTimersByTimeAsync(60000);
    expect(posts).toHaveLength(1);
  });

  test("the retry timer is cleared", async () => {
    const { rtc, posts, activity } = createHarness({ status: 404 });
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    activity.reportDeafen(1);
    await settle();
    expect(posts).toHaveLength(1);

    activity.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(posts).toHaveLength(1);
  });

  test("the re-report interval stops", async () => {
    const { rtc, posts, activity } = createHarness();
    rtc.deafen = () => false;
    rtc.transmitting = () => true;

    await vi.advanceTimersByTimeAsync(20000);
    expect(posts).toHaveLength(1);

    activity.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(posts).toHaveLength(1);
  });

  test("the visibilitychange listener is removed", () => {
    const doc = docDouble();
    const { activity } = createHarness({ document: doc.view });

    activity.dispose();

    expect(doc.removed.map((listener) => listener.type)).toEqual([
      "visibilitychange",
    ]);
    expect(doc.removed[0]?.handler).toBe(doc.listeners[0]?.handler);
  });

  test("the room unwinds the speaker handler it bound", () => {
    const double = room();
    const { slot, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();

    expect(double.unbinds).toEqual([]);

    activity.dispose();

    expect(double.unbinds).toEqual(["activeSpeakersChanged"]);
    expect(double.unhandlers.get("activeSpeakersChanged")).toBe(
      double.handlers.get("activeSpeakersChanged"),
    );
  });

  test("the room is let go, so a later roomTick binds again", () => {
    const double = room();
    const { slot, clock, activity } = createHarness();

    clock.at = 40000;
    slot.room = double.view;
    activity.roomTick();

    expect(double.binds).toEqual(["activeSpeakersChanged"]);

    activity.dispose();
    activity.roomTick();

    expect(double.binds).toEqual([
      "activeSpeakersChanged",
      "activeSpeakersChanged",
    ]);
  });
});
