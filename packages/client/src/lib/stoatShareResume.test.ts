/**
 * @vitest-environment jsdom
 *
 * The one-click screen-share resume over injected globals, document, window, timers,
 * store, media devices, clock and call lock: the marker the share button remembers and
 * the watch tick that keeps it stamped or drops it, the four ways a marker goes away, the
 * shell hint the resume path sends and settles, the centred Resume/Dismiss prompt, the
 * `getDisplayMedia()` wrapper that writes the marker off a resolved capture, and what
 * `dispose()` unwinds.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatCallLock } from "./stoatCallLock";
import type {
  StoatMediaDevicesView,
  StoatShareResume,
  StoatShareResumeDeps,
} from "./stoatShareResume";
import { createStoatShareResume } from "./stoatShareResume";
import type {
  StoatActivityWindowView,
  StoatShareResumeRecord,
  StoatShareSourceView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** Where the marker lives */
const KEY = "stoat-screen-resume";

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** A key/value store over a map */
const store = (): StoatVoiceAdminStorage => {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
};

/** The marker a remember leaves behind, before a test bends it */
const marker = (
  overrides: Partial<StoatShareResumeRecord> = {},
): StoatShareResumeRecord => ({
  channel: "ch1",
  server: "sv-ch1",
  user: "u1",
  at: 1000,
  sourceId: "src1",
  sourceName: "Screen 1",
  isFullScreen: false,
  audio: true,
  quality: "low",
  active: true,
  ...overrides,
});

/** The source the share button remembers */
const source = (): StoatShareSourceView => ({
  id: "src1",
  name: "Screen 1",
  isFullScreen: false,
});

/** The prompt in the document */
const prompt = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("#stoat-share-resume");

/** The prompt's buttons, in document order */
const buttons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("#stoat-share-resume button"),
];

/** The prompt's body text */
const bodyText = (): string | null =>
  document.querySelector<HTMLElement>("#stoat-share-resume-text")
    ?.textContent ?? null;

/** Whether the tab is backgrounded, for the visibility listener */
let hidden = false;

Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});

/** The instances a file built, so `afterEach()` can unwind them */
const BUILT: StoatShareResume[] = [];

/** The counters and switches a test reads and turns */
interface Box {
  toggles: number;
  lockSync: number;
  hintResult: unknown;
  qualities: boolean;
  published: boolean;
}

/** The call, the share and the route a test drives */
interface ShareState {
  connected: boolean;
  channel: string | null;
  share: boolean;
  roomShare: boolean;
  audio: boolean;
}

/** The clock the marker measures against */
interface Clock {
  at: number;
}

/** The hint the shell was asked for */
type HintCall = {
  id: string;
  name: string;
  isFullScreen: boolean;
  audio: boolean;
} | null;

/** Everything a test can assert against */
interface Harness {
  share: StoatShareResume;
  globals: StoatVoiceAdminGlobals;
  local: StoatVoiceAdminStorage;
  devices: StoatMediaDevicesView;
  logged: string[];
  warned: string[];
  hints: HintCall[];
  traced: Array<[string, unknown]>;
  lockIntent: boolean[];
  call: ShareState;
  clock: Clock;
  box: Box;
  build: (overrides?: StoatShareResumeDeps) => StoatShareResume;
  advance: (ms: number) => void;
}

/** A resume over injected doubles, the real jsdom document and window */
const createHarness = (): Harness => {
  vi.useFakeTimers();

  const globals: StoatVoiceAdminGlobals = {};
  const local = store();
  const devices: StoatMediaDevicesView = {
    getDisplayMedia: (constraints) => Promise.resolve(constraints),
  };
  const call: ShareState = {
    connected: true,
    channel: "ch1",
    share: false,
    roomShare: false,
    audio: false,
  };
  const clock: Clock = { at: 1000 };
  const box: Box = {
    toggles: 0,
    lockSync: 0,
    hintResult: true,
    qualities: true,
    published: false,
  };
  const logged: string[] = [];
  const warned: string[] = [];
  const hints: HintCall[] = [];
  const traced: Array<[string, unknown]> = [];
  const lockIntent: boolean[] = [];

  globals.__stoatVoiceStore = {};
  globals.__stoatState = {
    channels: {
      get: (cid) => ({ serverId: { id: "sv-" + cid } }),
    },
  };
  globals.__stoatRtc = {
    state: () => (call.connected ? "CONNECTED" : "IDLE"),
    channel: () => (call.channel ? { id: call.channel } : null),
    screenshare: () => call.share,
    toggleScreenshare: () => {
      box.toggles += 1;
      return Promise.resolve(undefined);
    },
    getEnabledScreenShareQualities: () =>
      box.qualities ? { low: 1, high: 1, text: 1 } : undefined,
    room: () => ({
      localParticipant: {
        isScreenShareEnabled: call.roomShare,
        getTrackPublication: (name: string) => {
          if (name === "screen_share_audio" && call.audio)
            return { track: { id: "audio1" } };
          if (name === "screen_share" && box.published)
            return { track: { id: "video1" } };
          return undefined;
        },
      },
    }),
  };
  globals.native = {
    screenPickerResume: (hint) => {
      hints.push(hint);
      return box.hintResult;
    },
  };

  const lock: StoatCallLock = {
    sync: () => {
      box.lockSync += 1;
    },
    release: () => undefined,
    heldByAnotherTab: () => Promise.resolve(false),
    setIntent: (on) => {
      lockIntent.push(on);
    },
    intent: () => lockIntent[lockIntent.length - 1] ?? false,
    dispose: () => undefined,
  };

  const build = (overrides: StoatShareResumeDeps = {}): StoatShareResume => {
    const share = createStoatShareResume({
      globals: () => globals,
      document,
      window: window as unknown as StoatActivityWindowView,
      timers: REAL_TIMERS,
      local,
      mediaDevices: () => devices,
      now: () => clock.at,
      inCall: () => call.connected,
      channelId: () => call.channel,
      userId: () => "u1",
      lock,
      log: (text) => {
        logged.push(text);
      },
      warn: (text) => {
        warned.push(text);
      },
      ...overrides,
    });
    BUILT.push(share);
    return share;
  };

  const share = build();

  return {
    share,
    globals,
    local,
    devices,
    logged,
    warned,
    hints,
    traced,
    lockIntent,
    call,
    clock,
    box,
    build,
    advance: (ms: number) => {
      clock.at += ms;
      vi.advanceTimersByTime(ms);
    },
  };
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  for (const built of BUILT) built.dispose();
  BUILT.length = 0;
  hidden = false;
});

describe("the marker", () => {
  test("remember() writes the marker and hands it back", () => {
    const { share, local } = createHarness();

    const rec = share.remember(source(), "low", true);

    expect(rec).toEqual(marker());
    expect(local.getItem(KEY)).toBe(JSON.stringify(rec));
    expect(share.read()).toEqual(marker());
  });

  test("remember() needs a live call", () => {
    const h = createHarness();
    h.call.connected = false;

    expect(h.share.remember(source(), "low", true)).toBeNull();
    expect(h.local.getItem(KEY)).toBeNull();
  });

  test("remember() needs a channel", () => {
    const h = createHarness();
    h.call.channel = null;

    expect(h.share.remember(source(), "low", true)).toBeNull();
    expect(h.local.getItem(KEY)).toBeNull();
  });

  test("remember() falls back to the route for the server", () => {
    const h = createHarness();
    h.globals.__stoatState = null;

    expect(h.share.remember(source(), "low", true)).toBeNull();

    const routed = h.build({ pathname: () => "/server/sv1/channel/ch1" });

    expect(routed.remember(source(), "low", true)?.server).toBe("sv1");
  });

  test("remember() keeps a quality the picker offers and falls back for one it does not", () => {
    const { share } = createHarness();

    expect(share.remember(source(), "4k", false)?.quality).toBe("low");
    expect(share.remember(source(), "high", false)?.quality).toBe("high");
  });

  test("remember() without the picker's list keeps only the three names", () => {
    const h = createHarness();
    h.box.qualities = false;

    expect(h.share.remember(source(), "4k", false)?.quality).toBe("low");
    expect(h.share.remember(source(), "high", false)?.quality).toBe("high");
  });

  test("remember() falls back on the name and the id", () => {
    const { share } = createHarness();

    expect(share.remember({ id: "src1" }, "low", true)?.sourceName).toBe(
      "Screen share",
    );
    expect(share.remember({ name: "Screen 1" }, "low", true)?.sourceId).toBe(
      "",
    );
  });

  test("remember() traces the share", () => {
    const h = createHarness();
    h.globals.__stoatTrace = (kind, data) => {
      h.traced.push([kind, data]);
    };

    h.share.remember(source(), "low", true);

    expect(h.traced).toEqual([
      ["share:remember", { channel: "ch1", audio: true, quality: "low" }],
    ]);
  });

  test("sharing() reads the controller, the room flag and the publication", () => {
    const h = createHarness();

    expect(h.share.sharing()).toBe(false);

    h.call.share = true;
    expect(h.share.sharing()).toBe(true);

    h.call.share = false;
    h.call.roomShare = true;
    expect(h.share.sharing()).toBe(true);

    h.call.roomShare = false;
    h.box.published = true;
    expect(h.share.sharing()).toBe(true);
  });
});

describe("the watch tick", () => {
  test("a marker past the TTL is dropped, and one from the future too", () => {
    const h = createHarness();
    h.clock.at = 1000000;

    h.local.setItem(KEY, JSON.stringify(marker({ at: 1000000 - 600001 })));
    h.share.tick();
    expect(h.share.read()).toBeNull();

    h.local.setItem(KEY, JSON.stringify(marker({ at: 1000001 })));
    h.share.tick();
    expect(h.share.read()).toBeNull();
  });

  test("a marker from another account is dropped", () => {
    const h = createHarness();
    h.local.setItem(KEY, JSON.stringify(marker({ user: "u2" })));

    h.share.tick();

    expect(h.share.read()).toBeNull();
  });

  test("a marker from another channel is dropped while the share is down", () => {
    const h = createHarness();
    h.local.setItem(KEY, JSON.stringify(marker({ channel: "ch9" })));

    h.share.tick();

    expect(h.share.read()).toBeNull();
  });

  test("a marker from another channel is rewritten onto the live one while the share is up", () => {
    const h = createHarness();
    h.call.share = true;
    h.local.setItem(KEY, JSON.stringify(marker({ channel: "ch9" })));

    h.share.tick();

    expect(h.share.read()?.channel).toBe("ch1");
    expect(h.share.read()?.server).toBe("sv-ch1");
  });

  test("a share that never came up is dropped past the pending grace", () => {
    const h = createHarness();
    h.share.note();

    h.advance(5000);
    expect(h.share.read()).not.toBeNull();

    h.advance(1000);
    expect(h.share.read()).toBeNull();
  });

  test("a share that stopped while connected drops the marker", () => {
    const h = createHarness();
    h.call.share = true;
    h.share.tick();
    expect(h.share.read()).not.toBeNull();

    h.call.share = false;
    h.share.tick();

    expect(h.share.read()).toBeNull();
  });

  test("the watch re-checks the marker every second", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    expect(h.share.show()).toBe(true);

    h.advance(1000);
    expect(h.share.read()).not.toBeNull();
    expect(prompt()?.style.display).toBe("flex");

    h.clock.at = 601000;
    h.share.tick();
    expect(h.share.read()).not.toBeNull();

    h.clock.at = 601001;
    h.share.tick();
    expect(h.share.read()).toBeNull();
  });
});

describe("the stamp", () => {
  test("stamp() re-stamps at the 15 s boundary", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.call.share = true;

    h.clock.at = 15999;
    h.share.stamp();
    expect(h.share.read()?.at).toBe(1000);

    h.clock.at = 16000;
    h.share.stamp();
    expect(h.share.read()?.at).toBe(16000);

    h.clock.at = 16001;
    h.share.stamp(true);
    expect(h.share.read()?.at).toBe(16001);
  });

  test("stamp() needs a live call and a share up", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.clock.at = 5000;

    h.share.stamp();
    expect(h.share.read()?.at).toBe(1000);

    h.call.share = true;
    h.share.stamp(true);
    expect(h.share.read()?.at).toBe(5000);
  });
});

describe("the leaving listeners", () => {
  test("pagehide stamps the marker against the share going away", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.call.share = true;
    h.clock.at = 5000;

    window.dispatchEvent(new Event("pagehide"));

    expect(h.globals.__stoatPageLeaving).toBe(true);
    expect(h.share.read()?.at).toBe(5000);

    window.dispatchEvent(new Event("beforeunload"));
    expect(h.share.read()?.at).toBe(5000);

    window.dispatchEvent(new Event("pageshow"));
    expect(h.globals.__stoatPageLeaving).toBe(false);
  });

  test("a backgrounded tab only stamps", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.call.share = true;
    h.clock.at = 5000;

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));

    expect(h.share.read()?.at).toBe(5000);
    expect(h.globals.__stoatPageLeaving).toBeUndefined();

    hidden = false;
    h.clock.at = 9000;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.share.read()?.at).toBe(5000);
  });
});

describe("the shell hint", () => {
  test("clear() drops it, clear(false) keeps it up and clearWithHint() drops it", () => {
    const h = createHarness();

    h.share.remember(source(), "low", true);
    h.share.clear();
    expect(h.hints).toEqual([null]);

    h.share.remember(source(), "low", true);
    h.share.clear(false);
    expect(h.hints).toEqual([null]);

    h.share.clearWithHint();
    expect(h.hints).toEqual([null, null]);
  });
});

describe("the prompt", () => {
  test("show() builds it in the body and offers the source back", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);

    expect(h.share.show()).toBe(true);

    const el = prompt();
    expect(el).not.toBeNull();
    expect(el?.parentElement).toBe(document.body);
    expect(el?.getAttribute("role")).toBe("dialog");
    expect(el?.getAttribute("aria-label")).toBe("Resume screen share");
    expect(el?.firstElementChild?.id).toBe("stoat-share-resume-style");
    expect(el?.style.display).toBe("flex");
    expect(el?.style.borderRadius).toBe("12px");
    expect(buttons().map((btn) => btn.textContent)).toEqual([
      "Dismiss",
      "Resume",
    ]);
    expect(buttons().map((btn) => btn.getAttribute("data-action"))).toEqual([
      "dismiss",
      "resume",
    ]);
    expect(buttons().map((btn) => btn.className)).toEqual([
      "sp-dismiss-btn",
      "sp-resume-btn",
    ]);
    expect(
      document.querySelector<HTMLElement>("#stoat-share-resume-title")
        ?.textContent,
    ).toBe("Resume screen share?");
    expect(bodyText()).toBe('Resume sharing "Screen 1"');
    expect(
      document.querySelector<HTMLElement>("#stoat-share-resume-text")?.title,
    ).toBe("Screen 1");
    expect(
      document.querySelector<HTMLElement>("#stoat-share-resume-hint")
        ?.textContent,
    ).toBe("Your share stopped when the call reconnected.");
    const css = document.querySelector<HTMLElement>(
      "#stoat-share-resume-style",
    )?.textContent;
    expect(css).toContain("min-height: 38px");
    expect(css).toContain("#5865f2");
    expect(css).toContain("#2b2d31");
  });

  test("show() hides it when a share is up", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    expect(h.share.show()).toBe(true);

    h.call.share = true;

    expect(h.share.show()).toBe(false);
    expect(prompt()?.style.display).toBe("none");
    expect(h.share.read()).not.toBeNull();
  });

  test("show() returns false when there is no marker", () => {
    const { share } = createHarness();

    expect(share.show()).toBe(false);
    expect(prompt()).toBeNull();
  });

  test("show() returns false and drops an invalid marker", () => {
    const h = createHarness();
    h.local.setItem(KEY, JSON.stringify(marker({ user: "u2" })));

    expect(h.share.show()).toBe(false);
    expect(h.share.read()).toBeNull();
    expect(prompt()).toBeNull();
  });

  test("Dismiss drops the marker and says so", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    expect(h.share.show()).toBe(true);

    buttons()[0]?.click();

    expect(h.share.read()).toBeNull();
    expect(h.warned).toEqual(["[stoat-share] resume dismissed"]);
    expect(prompt()?.style.display).toBe("none");
  });

  test("syncPrompt() repaints or hides it", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    expect(h.share.show()).toBe(true);

    h.share.syncPrompt(h.share.read(), true);
    expect(prompt()?.style.display).toBe("flex");
    expect(bodyText()).toBe('Resume sharing "Screen 1"');

    h.share.syncPrompt(null, true);
    expect(prompt()?.style.display).toBe("none");

    h.share.syncPrompt(h.share.read(), false);
    expect(prompt()?.style.display).toBe("none");

    h.share.syncPrompt(h.share.read(), true);
    expect(prompt()?.style.display).toBe("none");
  });
});

describe("the resume", () => {
  test("Resume re-offers the source through the shell hint and settles it", async () => {
    const h = createHarness();
    h.share.remember(source(), "high", true);

    await h.share.resume();

    expect(h.box.toggles).toBe(1);
    expect(h.hints).toEqual([
      { id: "src1", name: "Screen 1", isFullScreen: false, audio: true },
    ]);
    expect(h.globals.__stoatShareResume).toEqual({
      quality: "high",
      audio: true,
    });
    expect(h.globals.__stoatVoiceStore?.screenShareQuality).toBe("high");
    expect(h.share.read()).toBeNull();
    expect(h.logged).toEqual(["[stoat-share] resuming screen share"]);

    h.advance(2000);
    expect(h.hints).toHaveLength(2);
    expect(h.hints[1]).toBeNull();
  });

  test("Resume falls through to the picker when the shell has no bridge", async () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.globals.native = null;

    await h.share.resume();

    expect(h.box.toggles).toBe(1);
    expect(h.hints).toEqual([]);
    expect(h.globals.__stoatShareResume).toEqual({
      quality: "low",
      audio: true,
    });
  });

  test("Resume keeps the hint up when the shell refused it", async () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.box.hintResult = false;

    await h.share.resume();

    expect(h.hints).toHaveLength(1);

    h.advance(2000);
    expect(h.hints).toHaveLength(1);
  });

  test("Resume does nothing while a share is already up", async () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);
    h.call.share = true;

    await h.share.resume();

    expect(h.box.toggles).toBe(0);
    expect(h.hints).toEqual([]);
    expect(h.share.read()).not.toBeNull();
    expect(h.globals.__stoatShareResume).toBeUndefined();
  });
});

describe("the connected path", () => {
  test("onVoiceConnected() releases the lock and repaints the prompt", () => {
    const h = createHarness();
    h.share.remember(source(), "low", true);

    h.share.onVoiceConnected();

    expect(h.lockIntent).toEqual([false]);
    expect(h.box.lockSync).toBe(1);
    expect(prompt()?.style.display).toBe("flex");
  });
});

describe("the capture hook", () => {
  test("the wrapper writes the capture and the marker off the resolved track", async () => {
    const h = createHarness();
    h.devices.getDisplayMedia = () =>
      Promise.resolve({
        getVideoTracks: () => [
          {
            id: "track1",
            label: "Second monitor",
            getSettings: () => ({ displaySurface: "monitor" }),
          },
        ],
        getAudioTracks: () => [{}],
      });
    const share = h.build();

    await h.devices.getDisplayMedia?.();

    expect(h.globals.__stoatDisplayCapture).toEqual({
      sourceId: "track1",
      sourceName: "Second monitor",
      isFullScreen: true,
      audio: true,
      at: 1000,
    });
    expect(share.read()).toEqual(
      marker({
        sourceId: "track1",
        sourceName: "Second monitor",
        isFullScreen: true,
      }),
    );
  });

  test("a stream with no track falls back to a blank source", async () => {
    const h = createHarness();
    h.devices.getDisplayMedia = () =>
      Promise.resolve({ getVideoTracks: () => [], getAudioTracks: () => [] });
    const share = h.build();

    await h.devices.getDisplayMedia?.();

    expect(h.globals.__stoatDisplayCapture).toEqual({
      sourceId: "",
      sourceName: "Screen share",
      isFullScreen: true,
      audio: false,
      at: 1000,
    });
    expect(share.read()).toEqual(
      marker({
        sourceId: "",
        sourceName: "Screen share",
        isFullScreen: true,
        audio: false,
      }),
    );
  });

  test("a second instance does not re-wrap the capture entry point", () => {
    const h = createHarness();
    const own: StoatMediaDevicesView = {
      getDisplayMedia: () => Promise.resolve({ getVideoTracks: () => [] }),
    };
    const pristine = own.getDisplayMedia;

    const first = h.build({ mediaDevices: () => own });
    const wrapped = own.getDisplayMedia;

    expect(wrapped).not.toBe(pristine);

    const second = h.build({ mediaDevices: () => own });
    expect(own.getDisplayMedia).toBe(wrapped);

    first.dispose();
    expect(own.getDisplayMedia).toBe(pristine);

    second.dispose();
    expect(own.getDisplayMedia).toBe(pristine);
  });
});

describe("dispose()", () => {
  test("dispose() unwinds the watch, the listeners, the prompt and the hook", () => {
    const h = createHarness();
    const own: StoatMediaDevicesView = {
      getDisplayMedia: () => Promise.resolve({ getVideoTracks: () => [] }),
    };
    const pristine = own.getDisplayMedia;
    const hooked = h.build({ mediaDevices: () => own });

    expect(own.getDisplayMedia).not.toBe(pristine);

    h.share.remember(source(), "low", true);
    expect(h.share.show()).toBe(true);

    hooked.dispose();
    h.share.dispose();

    expect(prompt()).toBeNull();
    expect(own.getDisplayMedia).toBe(pristine);
    expect(h.share.read()).not.toBeNull();

    h.globals.__stoatPageLeaving = false;
    window.dispatchEvent(new Event("pagehide"));
    expect(h.globals.__stoatPageLeaving).toBe(false);

    h.clock.at = 900000;
    h.advance(5000);
    expect(h.share.read()).not.toBeNull();
  });
});

describe("the module with no deps", () => {
  test("it builds over window, localStorage and the real document", () => {
    const g = window as unknown as StoatVoiceAdminGlobals;
    g.__stoatRtc = {
      state: () => "CONNECTED",
      channel: () => ({ id: "ch1" }),
      screenshare: () => false,
      getEnabledScreenShareQualities: () => ({ low: 1, high: 1 }),
    };
    g.__stoatState = { channels: { get: () => ({ serverId: { id: "sv1" } }) } };
    localStorage.setItem("auth", JSON.stringify({ session: { userId: "u1" } }));

    const share = createStoatShareResume();

    const rec = share.remember({ id: "src1", name: "Screen 1" }, "low", true);

    expect(rec?.server).toBe("sv1");
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify(rec));
    expect(share.show()).toBe(true);
    expect(bodyText()).toBe('Resume sharing "Screen 1"');

    share.dispose();
    delete g.__stoatRtc;
    delete g.__stoatState;
    localStorage.removeItem("auth");
    localStorage.removeItem(KEY);
  });
});
