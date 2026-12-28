/**
 * @vitest-environment jsdom
 *
 * The watch controller against injected globals, document, session store and
 * fake timers: the enabled preference it remembers, the debug reader, the gate's
 * `desired()` rule, the share lookups the sidebar row and the sound sink read,
 * the plate and tile decoration, the watch menu the tile's context menu opens,
 * everything one tick decides and unsubscribes, the sound that follows the video,
 * the sweep, and the disposal that unwinds every timer it armed.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  StoatRoomView,
  StoatRtcView,
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatWatchParticipantView,
  StoatWatchPublicationView,
  StoatWatchPublicationWrite,
  StoatWatchRef,
  StoatWatchView,
  StoatWatchVoiceView,
} from "./stoatVoiceAdminGlobals";
import type { StoatWatch } from "./stoatWatch";
import { createStoatWatch } from "./stoatWatch";

/** The session key the enabled preference is remembered under */
const WATCH_KEY = "stoat-watch-enabled";

/** The source a screen-share video track is published with */
const SCREEN_SHARE_SOURCE = "screen_share";

/** The source a screen-share's system audio is published with */
const SCREEN_SHARE_AUDIO_SOURCE = "screen_share_audio";

/** The name the soundboard publishes its own audio under */
const SOUNDBOARD_TRACK_NAME = "stoat-soundboard";

/** The eight room events the watch re-ticks on */
const WATCH_EVENTS = [
  "trackSubscribed",
  "trackUnsubscribed",
  "trackPublished",
  "trackUnpublished",
  "participantDisconnected",
  "trackMuted",
  "trackUnmuted",
  "participantConnected",
];

/** The track sid a ref points at, "" when it has none */
const sid = (ref: unknown): string =>
  (ref as StoatWatchRef | null)?.publication?.trackSid ?? "";

/** The track sid a sharer publishes its screen share with */
const shareSid = (name: string): string =>
  name === "Alice" ? "TR_SHARE" : `TR_SHARE_${name.toUpperCase()}`;

/** One participant's share, and the sound that goes with it */
interface Shares {
  part: StoatWatchParticipantView;
  pub: PublicationDouble;
  audio: PublicationDouble | null;
  ref: StoatWatchRef;
}

/** A track publication that records what it was asked to subscribe */
interface PublicationDouble {
  view: StoatWatchPublicationWrite;
  calls: boolean[];
}

/** `window.__stoatVoice`, as far as the watch reads it */
interface VoiceDouble {
  view: StoatWatchVoiceView;
  tracks: StoatWatchRef[];
  focus: StoatWatchRef | null;
  toggles: unknown[];
}

/** `window.__stoatRtc.room()`, recording the events `bind()` asks for */
interface RoomDouble {
  view: StoatRoomView;
  handlers: Map<string, () => void>;
  binds: string[];
}

/** A key/value store that remembers what it was given */
const sessionStore = (saved: string | null = null): StoatVoiceAdminStorage => {
  let value: string | null = saved;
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

/** A session store that refuses every write */
const refusing = (): StoatVoiceAdminStorage => ({
  getItem: () => null,
  setItem: () => {
    throw new Error("quota");
  },
  removeItem: () => undefined,
});

/** A voice over tracks and a focus the tests can move */
const voiceStore = (): VoiceDouble => {
  const double: VoiceDouble = {
    view: {},
    tracks: [],
    focus: null,
    toggles: [],
  };

  double.view = {
    vidTracks: () => double.tracks,
    focusId: () => (double.focus ? sid(double.focus) : undefined),
    focusTrack: () => double.focus,
    trackId: (track) => sid(track),
    // Refs are rebuilt on every read, so the focus is compared by sid the way
    // the app's own voice store does it.
    isFocus: (track) =>
      double.focus !== null && sid(track) === sid(double.focus),
    toggleFocus: (track) => {
      const next = track as StoatWatchRef | undefined;
      double.toggles.push(next);
      double.focus =
        next === undefined ? null : double.focus === next ? null : next;
    },
  };

  return double;
};

/** A publication that records the subscriptions it is asked for */
const publication = (
  overrides: Partial<StoatWatchPublicationWrite> = {},
): PublicationDouble => {
  const calls: boolean[] = [];
  const view: StoatWatchPublicationWrite = {
    source: SCREEN_SHARE_SOURCE,
    trackSid: "TR_SHARE",
    isSubscribed: false,
    ...overrides,
  };
  view.setSubscribed = (subscribed: boolean) => {
    calls.push(subscribed);
    view.isSubscribed = subscribed;
    return undefined;
  };
  return { view, calls };
};

/** A participant with no publications */
const participant = (
  overrides: Partial<StoatWatchParticipantView> = {},
): StoatWatchParticipantView => ({
  sid: "PART_ALICE",
  identity: "alice",
  name: "Alice",
  trackPublications: new Map(),
  ...overrides,
});

/** A participant sharing its screen, keyed by its display name */
const sharer = (
  video: Partial<StoatWatchPublicationWrite> = {},
  audio: Partial<StoatWatchPublicationWrite> | null = null,
  name = "Alice",
): Shares => {
  // Alice keeps the sid the tests name; every other sharer gets one of its own,
  // so a pin on one share cannot match the other.
  const pub = publication({ trackSid: shareSid(name), ...video });
  const aud =
    audio === null
      ? null
      : publication({
          source: SCREEN_SHARE_AUDIO_SOURCE,
          trackSid: "TR_AUD",
          trackName: "share-audio",
          ...audio,
        });
  const tracks = new Map<string, StoatWatchPublicationView>([
    ["video", pub.view],
  ]);
  if (aud) tracks.set("audio", aud.view);
  const part = participant({
    sid: `PART_${name.toUpperCase()}`,
    identity: name.toLowerCase(),
    name,
    trackPublications: tracks,
  });
  return { part, pub, audio: aud, ref: refOf(part, pub.view) };
};

/** A room over participants, keyed by identity like LiveKit's own map */
const roomOf = (parts: StoatWatchParticipantView[]): RoomDouble => {
  const handlers = new Map<string, () => void>();
  const binds: string[] = [];
  return {
    view: {
      remoteParticipants: new Map(parts.map((part) => [part.identity, part])),
      on: (event, handler) => {
        binds.push(event);
        handlers.set(event, handler);
      },
    },
    handlers,
    binds,
  };
};

/** A room with no participants map at all */
const maplessRoom = (): RoomDouble => ({
  view: {},
  handlers: new Map(),
  binds: [],
});

/** One share's participant and publication pair */
const refOf = (
  part: StoatWatchParticipantView,
  pub: StoatWatchPublicationView,
): StoatWatchRef => ({
  participant: part,
  publication: pub,
  source: pub.source,
});

/** A voice the `desired()` legs pass explicitly */
const voiceOf = (
  tracks: unknown[],
  isFocus: (track: unknown) => boolean = () => false,
): StoatWatchVoiceView => ({ vidTracks: () => tracks, isFocus });

/** A state store whose users carry display names */
const stateOf = (users: Record<string, unknown>): StoatStateView => ({
  users: { get: (uid) => users[uid] },
});

/** A call card carrying one participant's screen share */
const tileOf = (name: string): HTMLElement => {
  const tile = document.createElement("div");
  tile.className = "vc_tile";
  const video = document.createElement("video");
  video.dataset.lkSource = "screen_share";
  const label = document.createElement("span");
  label.textContent = name;
  video.append(label);
  tile.append(video);
  document.body.append(tile);
  return tile;
};

/** The cover over an unsubscribed share's tile */
const plates = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".stoat-watch-btn"),
];

/** The menu the tile's context menu opens */
const menu = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(".stoat-watch-menu");

/** The menu's rows */
const menuButtons = (): HTMLElement[] => [
  ...(menu()?.querySelectorAll("button") ?? []),
];

/** The menu's row labels */
const menuItems = (): string[] =>
  menuButtons().map((button) => button.textContent ?? "");

/** Right-click a tile, the way the watch menu is opened */
const contextmenu = (tile: HTMLElement): void => {
  tile.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 50,
    }),
  );
};

/** A tile carrying an unwatched share */
interface Watched {
  h: Harness;
  tile: HTMLElement;
  share: Shares;
}

/** A tile carrying an unwatched share, over a two-track call */
const watchedTile = (): Watched => {
  const tile = tileOf("Alice");
  const share = sharer({
    track: { attachedElements: [tile.querySelector("video")] },
  });
  const other = sharer({}, null, "Bob");
  const h = createHarness({ room: roomOf([share.part, other.part]) });
  h.voice.tracks = [share.ref, other.ref];
  h.view.tick();
  return { h, tile, share };
};

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  watch: StoatWatch;
  view: StoatWatchView;
  voice: VoiceDouble;
  session: StoatVoiceAdminStorage;
  advance: (ms: number) => void;
}

/** What a harness is built over */
interface HarnessParts {
  room?: RoomDouble | null;
  session?: StoatVoiceAdminStorage;
  state?: StoatStateView | null;
}

/** A watch over injected globals, an injected document and fake timers */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  const session = parts.session ?? sessionStore();
  const voice = voiceStore();

  globals.__stoatRtc = { room: () => parts.room?.view ?? null };
  globals.__stoatVoice = voice.view as unknown as StoatRtcView;
  if (parts.state) globals.__stoatState = parts.state;

  vi.useFakeTimers();

  const watch = createStoatWatch({
    globals: () => globals,
    document,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
    session,
  });

  return {
    globals,
    watch,
    view: watch.view,
    voice,
    session,
    advance: (ms: number) => {
      vi.advanceTimersByTime(ms);
    },
  };
};

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the enabled preference", () => {
  test("watching is on when nothing is stored", () => {
    const h = createHarness();
    expect(h.view.enabled).toBe(true);
    expect(h.session.getItem(WATCH_KEY)).toBeNull();
  });

  test("a stored zero reads back off", () => {
    const h = createHarness({ session: sessionStore("0") });
    expect(h.view.enabled).toBe(false);
  });

  test("setEnabled() remembers what it was told", () => {
    const h = createHarness();
    expect(h.view.setEnabled(false)).toBe(false);
    expect(h.session.getItem(WATCH_KEY)).toBe("0");
    expect(h.view.setEnabled(true)).toBe(true);
    expect(h.session.getItem(WATCH_KEY)).toBe("1");
  });

  test("switching off subscribes every share at once", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.setEnabled(false);
    expect(share.pub.calls).toContain(true);
    expect(share.pub.view.isSubscribed).toBe(true);
  });

  test("a session store that refuses the write is survived", () => {
    const h = createHarness({ session: refusing() });
    expect(h.view.setEnabled(false)).toBe(false);
    expect(h.view.enabled).toBe(false);
  });
});

describe("watch.info()", () => {
  test("it reports the tracks, the focus, the pins and the gate", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.voice.tracks = [share.ref];
    h.voice.focus = share.ref;
    h.view.pins.add("TR_SHARE");

    expect(h.view.info()).toEqual({
      vids: 1,
      focus: "TR_SHARE",
      pins: ["TR_SHARE"],
      enabled: true,
      ok: true,
    });
  });

  test("it reports the throw it caught", () => {
    const h = createHarness();
    h.voice.view.vidTracks = () => {
      throw new Error("boom");
    };
    expect(h.view.info()).toEqual({ err: "Error: boom" });
  });
});

describe("watch.ok()", () => {
  test("all six members are there", () => {
    const h = createHarness();
    expect(h.view.ok()).toBe(true);
  });

  test("one missing member is not", () => {
    const h = createHarness();
    delete (h.globals.__stoatVoice as unknown as StoatWatchVoiceView)
      .toggleFocus;
    expect(h.view.ok()).toBe(false);
  });
});

describe("watch.desired()", () => {
  test("one track is watched without a pin", () => {
    const share = sharer();
    const h = createHarness();
    expect(h.view.desired(voiceOf([share.ref]), share.ref)).toBe(true);
  });

  test("two tracks leave an unpinned share unwatched", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness();
    const v = voiceOf([one.ref, two.ref]);
    expect(h.view.desired(v, one.ref)).toBe(false);
  });

  test("a pin is watched whatever the focus says", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness();
    const v = voiceOf([one.ref, two.ref]);
    h.view.pins.add("TR_SHARE");
    expect(h.view.desired(v, one.ref)).toBe(true);
    expect(h.view.desired(v, two.ref)).toBe(false);
  });

  test("both pins are watched", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness();
    const v = voiceOf([one.ref, two.ref]);
    h.view.pins.add("TR_SHARE");
    h.view.pins.add(sid(two.ref));
    expect(h.view.desired(v, one.ref)).toBe(true);
    expect(h.view.desired(v, two.ref)).toBe(true);
  });

  test("the focus watches the track it points at", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness();
    const v = voiceOf([one.ref, two.ref], (track) => track === two.ref);
    expect(h.view.desired(v, two.ref)).toBe(true);
    expect(h.view.desired(v, one.ref)).toBe(false);
  });

  test("a voice without an isFocus member watches nothing", () => {
    const one = sharer();
    const h = createHarness();
    expect(h.view.desired({ vidTracks: () => [{}, {}] }, one.ref)).toBe(false);
  });
});

describe("the share lookups", () => {
  test("shareOf() finds a user's screen share", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    const found = h.view.shareOf("alice");
    expect(found?.part.identity).toBe("alice");
    expect(found?.pub.trackSid).toBe("TR_SHARE");
  });

  test("shareOf() finds nothing for a user with no share", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    expect(h.view.shareOf("bob")).toBeNull();
  });

  test("shareOf() finds nothing without a participants map", () => {
    const h = createHarness({ room: maplessRoom() });
    expect(h.view.shareOf("alice")).toBeNull();
  });

  test("shareBySid() finds a share by its track sid", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    expect(h.view.shareBySid("TR_SHARE")?.pub.trackSid).toBe("TR_SHARE");
  });

  test("shareBySid() matches the source as well as the sid", () => {
    const aud = publication({
      source: SCREEN_SHARE_AUDIO_SOURCE,
      trackSid: "TR_SHARE",
      trackName: "share-audio",
    });
    const part = participant({
      trackPublications: new Map([["audio", aud.view]]),
    });
    const h = createHarness({ room: roomOf([part]) });
    expect(h.view.shareBySid("TR_SHARE")).toBeNull();
  });

  test("shareBySid() finds nothing without a sid", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    expect(h.view.shareBySid("")).toBeNull();
  });
});

describe("watch.shareTile()", () => {
  test("it matches the participant's name", () => {
    const tile = tileOf("Alice");
    const h = createHarness();
    expect(h.view.shareTile(participant(), "TR_SHARE")).toBe(tile);
  });

  test("it matches the display name the state store knows", () => {
    const tile = tileOf("Alice B.");
    const h = createHarness({
      state: stateOf({ alice: { displayName: "Alice B." } }),
    });
    const part = participant({ name: undefined });
    expect(h.view.shareTile(part, "TR_SHARE")).toBe(tile);
  });

  test("two matching tiles are ambiguous", () => {
    tileOf("Alice");
    tileOf("Alice");
    const h = createHarness();
    expect(h.view.shareTile(participant(), "TR_SHARE")).toBeNull();
  });

  test("a tile another share claims is skipped", () => {
    const tile = tileOf("Alice");
    tile.dataset.stoatSid = "TR_OTHER";
    const h = createHarness();
    expect(h.view.shareTile(participant(), "TR_SHARE")).toBeNull();
  });

  test("a tile the same share claims still matches", () => {
    const tile = tileOf("Alice");
    tile.dataset.stoatSid = "TR_SHARE";
    const h = createHarness();
    expect(h.view.shareTile(participant(), "TR_SHARE")).toBe(tile);
  });

  test("a tile with no screen-share video is skipped", () => {
    const tile = document.createElement("div");
    tile.className = "vc_tile";
    tile.textContent = "Alice";
    document.body.append(tile);
    const h = createHarness();
    expect(h.view.shareTile(participant(), "TR_SHARE")).toBeNull();
  });

  test("no names leave it without a tile", () => {
    tileOf("Alice");
    const h = createHarness();
    expect(
      h.view.shareTile(participant({ name: undefined }), "TR_SHARE"),
    ).toBeNull();
  });
});

describe("watch.watchingUser()", () => {
  test("a pinned share is watched", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.pins.add("TR_SHARE");
    expect(h.view.watchingUser("alice")).toBe(true);
  });

  test("a focused share is watched", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.voice.focus = share.ref;
    expect(h.view.watchingUser("alice")).toBe(true);
  });

  test("the gate off means nothing is watched", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.setEnabled(false);
    expect(h.view.watchingUser("alice")).toBe(false);
  });

  test("a user with no screen share is not watched", () => {
    const cam = publication({ source: "camera" });
    const part = participant({
      trackPublications: new Map([["camera", cam.view]]),
    });
    const h = createHarness({ room: roomOf([part]) });
    expect(h.view.watchingUser("alice")).toBe(false);
  });

  test("it touches the focus signal so the entry re-renders", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    const touched = { count: 0 };
    h.voice.view.focusId = () => {
      touched.count++;
      return undefined;
    };
    h.view.watchingUser("alice");
    expect(touched.count).toBe(1);
  });
});

describe("watch.audioWanted()", () => {
  test("the gate off means the sound plays", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.setEnabled(false);
    expect(h.view.audioWanted("alice")).toBe(true);
  });

  test("a user with no share plays its sound", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    expect(h.view.audioWanted("bob")).toBe(true);
  });

  test("an unwatched share plays no sound", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    expect(h.view.audioWanted("alice")).toBe(false);
  });

  test("a pinned share plays its sound", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    h.view.pins.add("TR_SHARE");
    expect(h.view.audioWanted("alice")).toBe(true);
  });

  test("a focus that throws still plays the sound", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    h.voice.view.focusId = () => {
      throw new Error("boom");
    };
    expect(h.view.audioWanted("alice")).toBe(true);
  });
});

describe("watch.forgetDisabled()", () => {
  test("it clears the cached disabled flag", () => {
    const share = sharer();
    const pub: StoatWatchPublicationWrite = {
      ...share.pub.view,
      requestedDisabled: true,
    };
    const h = createHarness();
    h.view.forgetDisabled(pub);
    expect(pub.requestedDisabled).toBeUndefined();
  });

  test("a publication without the key gains none", () => {
    const share = sharer();
    const h = createHarness();
    h.view.forgetDisabled(share.pub.view);
    expect("requestedDisabled" in share.pub.view).toBe(false);
  });
});

describe("watch.guardPub()", () => {
  test("it stamps and wraps a publication once", () => {
    const share = sharer();
    const h = createHarness();
    h.view.guardPub(share.pub.view, share.ref);
    h.view.guardPub(share.pub.view, share.ref);
    expect(share.pub.view.__stoatGuard).toBe(true);
    share.pub.view.setSubscribed?.(true);
    expect(share.pub.calls).toEqual([true]);
  });

  test("it blocks the auto-subscribe of an unwatched share", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    h.view.guardPub(one.pub.view, one.ref);
    one.pub.view.setSubscribed?.(true);
    expect(one.pub.calls).toEqual([]);
    expect(one.pub.view.isSubscribed).toBe(false);
  });

  test("it lets the auto-subscribe through when the share is pinned", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    h.view.pins.add("TR_SHARE");
    h.view.guardPub(one.pub.view, one.ref);
    one.pub.view.setSubscribed?.(true);
    expect(one.pub.calls).toEqual([true]);
    expect(one.pub.view.isSubscribed).toBe(true);
  });

  test("it lets a false through", () => {
    const share = sharer();
    const h = createHarness();
    h.view.guardPub(share.pub.view, share.ref);
    share.pub.view.setSubscribed?.(false);
    expect(share.pub.calls).toEqual([false]);
  });

  test("it returns early when the sound is already off", () => {
    const share = sharer({ isSubscribed: false, isDesired: false });
    const h = createHarness();
    h.view.guardPub(share.pub.view, share.ref);
    share.pub.view.setSubscribed?.(false);
    expect(share.pub.calls).toEqual([]);
  });

  test("it returns early when the share is already subscribed", () => {
    const share = sharer({ isSubscribed: true });
    const h = createHarness();
    h.voice.tracks = [share.ref];
    h.view.guardPub(share.pub.view, share.ref);
    share.pub.view.setSubscribed?.(true);
    expect(share.pub.calls).toEqual([]);
  });

  test("a publication without setSubscribed is stamped but not wrapped", () => {
    const share = sharer();
    delete share.pub.view.setSubscribed;
    const h = createHarness();
    h.view.guardPub(share.pub.view, share.ref);
    expect(share.pub.view.__stoatGuard).toBe(true);
    expect(share.pub.view.setSubscribed).toBeUndefined();
  });
});

describe("the plate", () => {
  test("decorate() covers an unsubscribed share's tile", () => {
    const w = watchedTile();
    expect(plates().length).toBe(1);
    expect(plates()[0].dataset.sid).toBe("TR_SHARE");
    expect(w.tile.classList.contains("stoat-unwatched")).toBe(true);
    expect(w.tile.style.position).toBe("relative");
    expect(w.tile.dataset.stoatSid).toBe("TR_SHARE");
    expect(w.tile.dataset.stoatCtx).toBe("1");
  });

  test("decorate() uncovers a subscribed share's tile", () => {
    const w = watchedTile();
    w.h.view.pins.add("TR_SHARE");
    w.h.view.tick();
    expect(plates().length).toBe(0);
    expect(w.tile.classList.contains("stoat-unwatched")).toBe(false);
    expect(w.tile.dataset.stoatSid).toBeUndefined();
  });

  test("decorate() falls back to the tile's name", () => {
    const tile = tileOf("Alice");
    const share = sharer();
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);
    expect(plates().length).toBe(1);
    expect(tile.querySelector(".stoat-watch-btn")).not.toBeNull();
  });

  test("two matching tiles are ambiguous and nothing is decorated", () => {
    tileOf("Alice");
    tileOf("Alice");
    const share = sharer();
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);
    expect(plates().length).toBe(0);
  });

  test("a tile another share claims is left alone", () => {
    const tile = tileOf("Alice");
    tile.dataset.stoatSid = "TR_OTHER";
    const share = sharer();
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);
    expect(plates().length).toBe(0);
  });

  test("decorate() twice leaves one plate", () => {
    const tile = tileOf("Alice");
    const share = sharer({
      track: { attachedElements: [tile.querySelector("video")] },
    });
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);
    h.view.decorate(share.pub.view, share.ref, false);
    expect(plates().length).toBe(1);
  });

  test("clicking the plate pins, subscribes and re-ticks", () => {
    const w = watchedTile();
    const ticks = vi.spyOn(w.h.view, "tick");
    expect(ticks).toHaveBeenCalledTimes(0);

    plates()[0].click();
    expect(w.h.view.pins.has("TR_SHARE")).toBe(true);
    expect(w.share.pub.calls).toContain(true);
    expect(plates().length).toBe(0);
    expect(ticks).toHaveBeenCalledTimes(1);

    w.h.advance(60);
    expect(ticks).toHaveBeenCalledTimes(2);
  });

  test("a plate for a dead sid does not pin", () => {
    const w = watchedTile();
    w.h.view.liveSids = new Set(["TR_OTHER"]);
    plates()[0].click();
    expect(w.h.view.pins.size).toBe(0);
    expect(plates().length).toBe(1);
  });
});

describe("the watch menu", () => {
  test("it offers the user menu and a watch", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    expect(menu()?.className).toBe("stoat-watch-menu");
    expect(menuItems()).toEqual(["User menu…", "Watch this stream"]);
  });

  test("a pinned share offers a stop", () => {
    const w = watchedTile();
    w.h.view.pins.add("TR_SHARE");
    contextmenu(w.tile);
    expect(menuItems()).toEqual(["User menu…", "Stop watching"]);
  });

  test("Watch this stream pins, subscribes and closes the menu", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    menuButtons()[1].click();
    expect(menu()).toBeNull();
    expect(w.h.view.pins.has("TR_SHARE")).toBe(true);
    expect(w.share.pub.calls).toContain(true);
    expect(plates().length).toBe(0);
  });

  test("Stop watching unpins the share and closes the menu", () => {
    const w = watchedTile();
    w.h.view.pins.add("TR_SHARE");
    contextmenu(w.tile);
    menuButtons()[1].click();
    expect(menu()).toBeNull();
    expect(w.h.view.pins.size).toBe(0);
  });

  test("Escape closes it", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    w.h.advance(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu()).toBeNull();
  });

  test("a pointerdown outside closes it", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    w.h.advance(1);
    document.body.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true }),
    );
    expect(menu()).toBeNull();
  });

  test("a pointerdown on the menu itself does not close it", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    w.h.advance(1);
    menu()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(menu()).not.toBeNull();
  });

  test("a second right-click leaves one menu", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    contextmenu(w.tile);
    expect(document.querySelectorAll(".stoat-watch-menu").length).toBe(1);
  });

  test("User menu… hands the event back to the app", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    const seen: Event[] = [];
    w.tile.addEventListener("contextmenu", (e) => seen.push(e));

    menuButtons()[0].click();
    expect(menu()).toBeNull();
    expect(w.tile.dataset.stoatPass).toBe("1");
    expect(seen.length).toBe(1);
    expect(w.tile.dataset.stoatCtx).toBe("1");

    w.h.advance(1);
    expect(w.tile.dataset.stoatPass).toBeUndefined();
  });

  test("a tile the app has claimed opens no menu", () => {
    const w = watchedTile();
    w.tile.dataset.stoatPass = "1";
    contextmenu(w.tile);
    expect(menu()).toBeNull();
  });
});

describe("what one tick decides", () => {
  test("two tracks leave an unpinned share unsubscribed", () => {
    const one = sharer({ isSubscribed: true });
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];

    h.view.tick();
    expect(one.pub.calls).toEqual([false]);

    h.view.pins.add("TR_SHARE");
    h.view.tick();
    expect(one.pub.calls).toEqual([false, true]);
  });

  test("unwatch() unsubscribes the share it drops", () => {
    const one = sharer();
    const two = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([one.part, two.part]) });
    h.voice.tracks = [one.ref, two.ref];
    h.view.pins.add("TR_SHARE");

    h.view.tick();
    expect(one.pub.calls).toEqual([true]);

    h.view.unwatch("TR_SHARE");
    expect(one.pub.calls).toEqual([true, false]);
  });

  test("one track is subscribed with nothing pinned", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.voice.tracks = [share.ref];
    h.view.tick();
    expect(share.pub.calls).toEqual([true]);
  });

  test("it binds the eight room events once", () => {
    const share = sharer();
    const room = roomOf([share.part]);
    const h = createHarness({ room });

    h.view.tick();
    expect(room.binds.length).toBe(WATCH_EVENTS.length);

    h.view.tick();
    expect(room.binds.length).toBe(WATCH_EVENTS.length);
  });

  test("a room event re-ticks", () => {
    const one = sharer({ isSubscribed: true });
    const two = sharer({}, null, "Bob");
    const room = roomOf([one.part, two.part]);
    const h = createHarness({ room });
    h.voice.tracks = [one.ref, two.ref];
    h.view.tick();
    expect(one.pub.calls).toEqual([false]);

    h.voice.tracks = [one.ref];
    room.handlers.get("trackSubscribed")?.();
    h.advance(80);
    expect(one.pub.calls).toEqual([false, true]);
  });

  test("a pin whose share is gone is dropped", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.pins.add("TR_DOES_NOT_EXIST");
    h.view.tick();
    expect([...h.view.pins]).toEqual([]);
  });

  test("a focus no track matches is cleared", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.voice.focus = share.ref;
    h.voice.tracks = [];

    h.view.tick();
    expect(h.voice.toggles).toEqual([undefined]);
    expect(h.voice.focus).toBeNull();
  });

  test("a focus on a live track is kept", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.voice.focus = share.ref;
    h.voice.tracks = [share.ref];

    h.view.tick();
    expect(h.voice.toggles).toEqual([]);
  });

  test("an open menu does not outlive the call", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    expect(menu()).not.toBeNull();

    w.h.globals.__stoatRtc = { room: () => null };
    w.h.view.tick();
    expect(menu()).toBeNull();
  });

  test("the share's sound follows the video", () => {
    const share = sharer({ isSubscribed: true }, { isSubscribed: true });
    const other = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([share.part, other.part]) });
    h.voice.tracks = [share.ref, other.ref];

    h.view.tick();
    expect(share.audio?.calls).toEqual([false]);

    h.view.pins.add("TR_SHARE");
    h.view.tick();
    expect(share.audio?.calls).toEqual([false, true]);
  });

  test("the cached disabled flag goes with the sound", () => {
    const share = sharer(
      { isSubscribed: true },
      {
        isSubscribed: true,
        requestedDisabled: true,
      },
    );
    const other = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([share.part, other.part]) });
    h.voice.tracks = [share.ref, other.ref];

    h.view.tick();
    expect(share.audio?.view.requestedDisabled).toBeUndefined();
  });

  test("the soundboard's own audio is left alone", () => {
    const share = sharer(
      { isSubscribed: true },
      {
        isSubscribed: true,
        trackName: SOUNDBOARD_TRACK_NAME,
      },
    );
    const other = sharer({}, null, "Bob");
    const h = createHarness({ room: roomOf([share.part, other.part]) });
    h.voice.tracks = [share.ref, other.ref];

    h.view.tick();
    expect(share.audio?.calls).toEqual([]);
  });

  test("a plate whose share ended is swept", () => {
    const w = watchedTile();
    w.share.pub.view.trackSid = "TR_OTHER";
    w.h.view.tick();
    expect(plates().length).toBe(0);
    expect(w.tile.classList.contains("stoat-unwatched")).toBe(false);
  });

  test("a tick that throws is swallowed", () => {
    const h = createHarness();
    h.globals.__stoatRtc = {
      room: () => {
        throw new Error("boom");
      },
    };
    expect(() => h.view.tick()).not.toThrow();
  });
});

describe("the sweep", () => {
  test("it removes a plate whose sid is gone", () => {
    const tile = tileOf("Alice");
    const share = sharer({
      track: { attachedElements: [tile.querySelector("video")] },
    });
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);

    h.view.sweep(new Set());
    expect(plates().length).toBe(0);
    expect(tile.classList.contains("stoat-unwatched")).toBe(false);
  });

  test("it leaves a live plate alone", () => {
    const tile = tileOf("Alice");
    const share = sharer({
      track: { attachedElements: [tile.querySelector("video")] },
    });
    const h = createHarness();
    h.view.decorate(share.pub.view, share.ref, false);

    h.view.sweep(new Set(["TR_SHARE"]));
    expect(plates().length).toBe(1);
  });
});

describe("dispose()", () => {
  test("the sweep interval stops ticking", () => {
    const h = createHarness();
    const ticks = vi.spyOn(h.view, "tick");
    h.advance(1500 * 3);
    expect(ticks).toHaveBeenCalledTimes(3);

    h.watch.dispose();
    h.advance(1500 * 3);
    expect(ticks).toHaveBeenCalledTimes(3);
  });

  test("an armed re-tick does not fire", () => {
    const w = watchedTile();
    const ticks = vi.spyOn(w.h.view, "tick");
    plates()[0].click();
    expect(ticks).toHaveBeenCalledTimes(1);

    w.h.watch.dispose();
    w.h.advance(200);
    expect(ticks).toHaveBeenCalledTimes(1);
  });

  test("an open menu is removed", () => {
    const w = watchedTile();
    contextmenu(w.tile);
    expect(menu()).not.toBeNull();

    w.h.watch.dispose();
    expect(menu()).toBeNull();
  });

  test("the room it bound is forgotten", () => {
    const share = sharer();
    const h = createHarness({ room: roomOf([share.part]) });
    h.view.tick();
    expect(h.view._room).not.toBeNull();

    h.watch.dispose();
    expect(h.view._room).toBeNull();
  });
});
