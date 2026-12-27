/**
 * Soundboard engine tests: the ported engine driven through fakes for the
 * window globals, the key/value store, fetch and Web Audio. Each test builds a
 * harness, swaps the views and responses it cares about, then drives the engine
 * the way the panel, the tiles and the settings manager do.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SoundboardPushPayload } from "./soundboardCore";
import {
  FREQ_COLLAPSED_KEY,
  FREQ_KEY,
  KILL_KEY,
  MAX_BYTES,
  MAX_SECONDS,
  TRACK_NAME,
  cacheKey,
} from "./soundboardCore";
import type {
  SoundboardAnalyser,
  SoundboardAudioContext,
  SoundboardBufferSource,
  SoundboardClip,
  SoundboardDecodedBuffer,
  SoundboardEngine,
  SoundboardGainNode,
  SoundboardGlobals,
  SoundboardLocalParticipant,
  SoundboardLocation,
  SoundboardMediaStreamDestination,
  SoundboardPublishResult,
  SoundboardRequestInit,
  SoundboardResponse,
  SoundboardRoom,
  SoundboardVoiceChannelView,
} from "./soundboardEngine";
import { createSoundboardEngine } from "./soundboardEngine";

/** One decode request the engine handed to the audio context */
interface FakeDecodeCall {
  buf: ArrayBuffer;
  success: (decoded: SoundboardDecodedBuffer) => void;
  error: (() => void) | undefined;
}

/** Call log of one buffer source */
interface FakeSourceRec {
  connects: unknown[];
  disconnects: number;
  starts: (number | undefined)[][];
  stops: (number | undefined)[][];
}

/** Call log of one gain, analyser or stream destination */
interface FakeNodeRec {
  connects: unknown[];
  disconnects: number;
}

interface FakeCtxOptions {
  duration?: number;
  decodeFails?: boolean;
  state?: string;
}

interface FakeCtx {
  ctx: SoundboardAudioContext;
  destination: unknown;
  sources: SoundboardBufferSource[];
  gains: SoundboardGainNode[];
  analysers: SoundboardAnalyser[];
  dests: SoundboardMediaStreamDestination[];
  tracks: unknown[];
  decodeCalls: FakeDecodeCall[];
  sourceRecs: FakeSourceRec[];
  gainRecs: FakeNodeRec[];
  analyserRecs: FakeNodeRec[];
  destRecs: FakeNodeRec[];
  counters: { resumes: number };
}

/**
 * A Web Audio stand-in: every node the engine creates is recorded so the graph
 * wiring, the start/stop calls and the decode results can be asserted.
 */
function fakeCtx(opts: FakeCtxOptions = {}): FakeCtx {
  const sources: SoundboardBufferSource[] = [];
  const gains: SoundboardGainNode[] = [];
  const analysers: SoundboardAnalyser[] = [];
  const dests: SoundboardMediaStreamDestination[] = [];
  const sourceRecs: FakeSourceRec[] = [];
  const gainRecs: FakeNodeRec[] = [];
  const analyserRecs: FakeNodeRec[] = [];
  const destRecs: FakeNodeRec[] = [];
  const decodeCalls: FakeDecodeCall[] = [];
  const tracks: unknown[] = [{ id: "sb-track" }];
  const destination: unknown = { kind: "destination" };
  const counters = { resumes: 0 };

  const ctx: SoundboardAudioContext = {
    state: opts.state ?? "running",
    resume: () => {
      counters.resumes++;
      return Promise.resolve();
    },
    destination,
    createBufferSource: () => {
      const rec: FakeSourceRec = {
        connects: [],
        disconnects: 0,
        starts: [],
        stops: [],
      };
      sourceRecs.push(rec);
      const node: SoundboardBufferSource = {
        buffer: null,
        onended: null,
        start: (...args: (number | undefined)[]) => {
          rec.starts.push(args);
        },
        stop: (...args: (number | undefined)[]) => {
          rec.stops.push(args);
        },
        connect: (target: unknown) => {
          rec.connects.push(target);
          return target;
        },
        disconnect: () => {
          rec.disconnects++;
        },
      };
      sources.push(node);
      return node;
    },
    createGain: () => {
      const rec: FakeNodeRec = { connects: [], disconnects: 0 };
      gainRecs.push(rec);
      const node: SoundboardGainNode = {
        gain: { value: 1 },
        connect: (target: unknown) => {
          rec.connects.push(target);
          return target;
        },
        disconnect: () => {
          rec.disconnects++;
        },
      };
      gains.push(node);
      return node;
    },
    createAnalyser: () => {
      const rec: FakeNodeRec = { connects: [], disconnects: 0 };
      analyserRecs.push(rec);
      const node: SoundboardAnalyser = {
        fftSize: 0,
        connect: (target: unknown) => {
          rec.connects.push(target);
          return target;
        },
        disconnect: () => {
          rec.disconnects++;
        },
      };
      analysers.push(node);
      return node;
    },
    createMediaStreamDestination: () => {
      const rec: FakeNodeRec = { connects: [], disconnects: 0 };
      destRecs.push(rec);
      const node: SoundboardMediaStreamDestination = {
        stream: { getAudioTracks: () => tracks },
        connect: (target: unknown) => {
          rec.connects.push(target);
          return target;
        },
        disconnect: () => {
          rec.disconnects++;
        },
      };
      dests.push(node);
      return node;
    },
    decodeAudioData: (buf, success, error) => {
      decodeCalls.push({ buf, success, error });
      if (opts.decodeFails) {
        error?.();
        return;
      }
      success({ duration: opts.duration ?? 5 });
    },
  };

  return {
    ctx,
    destination,
    sources,
    gains,
    analysers,
    dests,
    tracks,
    decodeCalls,
    sourceRecs,
    gainRecs,
    analyserRecs,
    destRecs,
    counters,
  };
}

interface ResponseOptions {
  status?: number;
  body?: unknown;
  arrayBuffer?: ArrayBuffer;
  headers?: Record<string, string>;
}

/** One response the engine reads */
function response(opts: ResponseOptions = {}): SoundboardResponse {
  const status = opts.status ?? 200;
  const headers = opts.headers ?? null;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: headers
      ? { get: (name: string) => (name in headers ? headers[name] : null) }
      : null,
    json: () => Promise.resolve(opts.body ?? null),
    arrayBuffer: () => Promise.resolve(opts.arrayBuffer ?? new ArrayBuffer(8)),
  };
}

/** A publish result whose `then`/`catch` callbacks the test fires by hand */
interface PublishStub {
  result: SoundboardPublishResult | null;
  thenCb: (() => void) | null;
  catchCb: (() => void) | null;
}

function publishStub(): PublishStub {
  const stub: PublishStub = { result: null, thenCb: null, catchCb: null };
  stub.result = {
    then: (cb: () => void) => {
      stub.thenCb = cb;
      return {
        catch: (cb2: () => void) => {
          stub.catchCb = cb2;
        },
      };
    },
    catch: (cb: () => void) => {
      stub.catchCb = cb;
    },
  };
  return stub;
}

/** What the local participant does with a publish */
type PublishMode = "thenable" | "sync" | "throw";

interface HarnessOptions {
  origin?: string;
  pathname?: string;
  duration?: number;
  decodeFails?: boolean;
  ctxState?: string;
  rtcState?: string;
  channel?: SoundboardVoiceChannelView | null;
  responses?: SoundboardResponse[];
  publishMode?: PublishMode;
  noAudioContext?: boolean;
}

interface Harness {
  engine: SoundboardEngine;
  storage: Map<string, string>;
  globals: SoundboardGlobals;
  location: SoundboardLocation;
  ctx: FakeCtx;
  fetchCalls: { url: string; init?: SoundboardRequestInit }[];
  responses: SoundboardResponse[];
  room: SoundboardRoom;
  roomOn: {
    event: string;
    listener: (payload: SoundboardPushPayload) => void;
  }[];
  roomOff: {
    event: string;
    listener: (payload: SoundboardPushPayload) => void;
  }[];
  publishCalls: { track: unknown; options: { source: string; name: string } }[];
  unpublishCalls: unknown[];
  publishStubs: PublishStub[];
  publishMode: PublishMode;
  statuses: string[];
  clock: { value: number };
  channel: SoundboardVoiceChannelView | null;
  rtcState: string;
  push(payload: SoundboardPushPayload): void;
}

/**
 * One engine plus everything it reads. `channel`, `rtcState` and `publishMode`
 * are mutable so a test can flip the view between calls. Responses come off a
 * queue: while more than one is left the engine shifts, and the last one sticks
 * so a suite does not have to refill it.
 */
function createHarness(opts: HarnessOptions = {}): Harness {
  const storage = new Map<string, string>();
  const location: SoundboardLocation = {
    origin: opts.origin ?? "https://stoat.test",
    pathname: opts.pathname ?? "/",
  };
  const ctx = fakeCtx({
    duration: opts.duration,
    decodeFails: opts.decodeFails,
    state: opts.ctxState,
  });
  const responses: SoundboardResponse[] = opts.responses ?? [response()];
  const fetchCalls: { url: string; init?: SoundboardRequestInit }[] = [];
  const roomOn: Harness["roomOn"] = [];
  const roomOff: Harness["roomOff"] = [];
  const publishCalls: Harness["publishCalls"] = [];
  const unpublishCalls: unknown[] = [];
  const publishStubs: PublishStub[] = [];
  const statuses: string[] = [];
  const clock = { value: 0 };
  const globals: SoundboardGlobals = {};

  const lp: SoundboardLocalParticipant = {
    publishTrack: (track, options) => {
      publishCalls.push({ track, options });
      if (h.publishMode === "throw") throw new Error("publish failed");
      if (h.publishMode === "sync") return null;
      const stub = publishStub();
      publishStubs.push(stub);
      return stub.result;
    },
    unpublishTrack: (track) => {
      unpublishCalls.push(track);
      return null;
    },
  };

  const room: SoundboardRoom = {
    localParticipant: lp,
    on: (event, listener) => {
      roomOn.push({ event, listener });
    },
    off: (event, listener) => {
      roomOff.push({ event, listener });
    },
  };

  globals.__stoatRtc = {
    state: () => h.rtcState,
    channel: () => h.channel,
    room: () => room,
  };

  const engine = createSoundboardEngine({
    fetch: (url, init) => {
      fetchCalls.push({ url, init });
      let next: SoundboardResponse | undefined;
      if (responses.length > 1) next = responses.shift();
      else next = responses[responses.length - 1];
      if (!next) next = response();
      return Promise.resolve(next);
    },
    createAudioContext: () => (opts.noAudioContext ? null : ctx.ctx),
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
    location,
    globals: () => globals,
    onStatus: (msg: string) => {
      statuses.push(msg);
    },
    now: () => clock.value,
  });

  const h: Harness = {
    engine,
    storage,
    globals,
    location,
    ctx,
    fetchCalls,
    responses,
    room,
    roomOn,
    roomOff,
    publishCalls,
    unpublishCalls,
    publishStubs,
    publishMode: opts.publishMode ?? "thenable",
    statuses,
    clock,
    channel:
      opts.channel !== undefined ? opts.channel : { server: { id: "!server" } },
    rtcState: opts.rtcState ?? "CONNECTED",
    push: (payload: SoundboardPushPayload) => {
      let listener: ((payload: SoundboardPushPayload) => void) | null = null;
      for (const call of roomOn) {
        if (call.event === "dataReceived") listener = call.listener;
      }
      listener?.(payload);
    },
  };

  return h;
}

/** Register `aids` as registry rows and wait for every decode to land */
async function registerRows(
  h: Harness,
  aids: string[],
): Promise<SoundboardClip[]> {
  h.engine.setRegistryForServer(
    "!server",
    aids.map((aid) => ({ aid, label: "clip" })),
    false,
  );
  const clips = h.engine.clips();
  await vi.waitFor(() => {
    expect(clips.every((c) => c.duration === 5)).toBe(true);
  });
  return clips;
}

/** One decoded registry clip, with overrides folded in: the graph tests need a
 *  row the membership check accepts, without waiting on the decode queue */
async function liveRow(
  h: Harness,
  overrides: Partial<SoundboardClip> = {},
): Promise<SoundboardClip> {
  const [c] = await registerRows(h, ["!clip"]);
  return { ...c, ...overrides };
}

/** The engine's own API calls: registerRows decodes each clip's bytes through
 *  fetch too, so the /voice-admin calls are the ones under test */
function apiCalls(h: Harness): { url: string; init?: SoundboardRequestInit }[] {
  return h.fetchCalls.filter((c) => c.url.includes("/voice-admin/"));
}

/** One uploaded file */
function uploadFile(
  overrides: Partial<{
    name: string;
    type: string | null;
    size: number;
  }> = {},
): {
  name: string;
  type: string | null;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
} {
  return {
    name: overrides.name ?? "clip.mp3",
    type: overrides.type ?? "audio/mpeg",
    size: overrides.size ?? 1024,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
  };
}

/** A clip row for the direct play/preview tests */
function clip(overrides: Partial<SoundboardClip> = {}): SoundboardClip {
  const base: SoundboardClip = {
    id: "!clip",
    url: "https://stoat.test/autumn/attachments/!clip",
    label: "clip",
    trim: null,
    playable: true,
    error: null,
    emoji: null,
    volume: 1,
    by: null,
    local: false,
    serverId: "!server",
    duration: 5,
    buffer: { duration: 5 },
  };
  return { ...base, ...overrides };
}

beforeEach(() => {
  vi.useRealTimers();
});

describe("server id", () => {
  test("the window override wins over the channel and the route", () => {
    const h = createHarness();
    h.globals.__stoatSoundboardServerId = "!override";
    expect(h.engine.serverId()).toBe("!override");
  });

  test("reads the voice channel server", () => {
    const h = createHarness({ channel: { server: { id: "!chan" } } });
    expect(h.engine.serverId()).toBe("!chan");
  });

  test("falls back to the channel _id", () => {
    const h = createHarness({ channel: { server: { _id: "!old" } } });
    expect(h.engine.serverId()).toBe("!old");
  });

  test("serverIdOf prefers the server object, then the flat id", () => {
    const h = createHarness();
    expect(h.engine.serverIdOf({ server: { id: "!a" } })).toBe("!a");
    expect(h.engine.serverIdOf({ server: { _id: "!b" } })).toBe("!b");
    expect(h.engine.serverIdOf({ serverId: "!c" })).toBe("!c");
    expect(h.engine.serverIdOf({ server: {}, serverId: "!d" })).toBe("!d");
    expect(h.engine.serverIdOf(null)).toBeNull();
    expect(h.engine.serverIdOf(undefined)).toBeNull();
  });

  test("routeServerId decodes the /server/ segment", () => {
    const h = createHarness({ pathname: "/app/server/%21route%21/inbox" });
    expect(h.engine.routeServerId()).toBe("!route!");
  });

  test("routeServerId drops the query and the fragment", () => {
    const h = createHarness({ pathname: "/server/!x!/foo?bar#baz" });
    expect(h.engine.routeServerId()).toBe("!x!");
  });

  test("routeServerId is null without a /server/ segment", () => {
    const h = createHarness({ pathname: "/app/inbox" });
    expect(h.engine.routeServerId()).toBeNull();
  });

  test("currentServerId falls back to the route when no channel is joined", () => {
    const h = createHarness({ channel: null, pathname: "/server/!route!/" });
    expect(h.engine.currentServerId()).toBe("!route!");
  });

  test("currentServerId falls back to the route when the channel throws", () => {
    const h = createHarness({ pathname: "/server/!route!/" });
    h.globals.__stoatRtc = {
      channel: () => {
        throw new Error("boom");
      },
    };
    expect(h.engine.currentServerId()).toBe("!route!");
  });

  test("serverId is null with no channel, no route and no override", () => {
    const h = createHarness({ channel: null, pathname: "/" });
    expect(h.engine.serverId()).toBeNull();
  });
});

describe("rights", () => {
  test("false without a state view", () => {
    const h = createHarness();
    expect(h.engine.rights()).toBe(false);
  });

  test("false without a servers view", () => {
    const h = createHarness();
    h.globals.__stoatState = {};
    expect(h.engine.rights()).toBe(false);
  });

  test("false when the server view is missing", () => {
    const h = createHarness();
    h.globals.__stoatState = { servers: { get: () => null } };
    expect(h.engine.rights()).toBe(false);
  });

  test("true when the server owns itself", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      servers: { get: () => ({ owner: { self: true } }) },
    };
    expect(h.engine.rights()).toBe(true);
  });

  test("true via ManageCustomisation", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      servers: {
        get: () => ({
          havePermission: (perm: string) => perm === "ManageCustomisation",
        }),
      },
    };
    expect(h.engine.rights()).toBe(true);
  });

  test("false when the permission check says no", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      servers: { get: () => ({ havePermission: () => false }) },
    };
    expect(h.engine.rights()).toBe(false);
  });

  test("false when the permission check throws", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      servers: {
        get: () => ({
          havePermission: () => {
            throw new Error("boom");
          },
        }),
      },
    };
    expect(h.engine.rights()).toBe(false);
  });

  test("false without a server id", () => {
    const h = createHarness({ channel: null, pathname: "/" });
    h.globals.__stoatState = {
      servers: { get: () => ({ owner: { self: true } }) },
    };
    expect(h.engine.rights()).toBe(false);
  });
});

describe("api", () => {
  test("patch sends the session token, the JSON type and the server", async () => {
    const h = createHarness();
    h.storage.set("auth", JSON.stringify({ session: { token: "tok" } }));
    await h.engine.patch("!a", { label: "renamed" });
    const call = h.fetchCalls[0];
    expect(call.url).toBe("https://stoat.test/voice-admin/soundboard/clip/!a");
    expect(call.init?.method).toBe("PATCH");
    expect(call.init?.headers?.["X-Session-Token"]).toBe("tok");
    expect(call.init?.headers?.["Content-Type"]).toBe("application/json");
    expect(call.init?.body).toBe(
      JSON.stringify({ server: "!server", label: "renamed" }),
    );
  });

  test("a GET sends no body and no content type", async () => {
    const h = createHarness();
    await h.engine.refresh();
    const call = h.fetchCalls[0];
    expect(call.url).toBe(
      "https://stoat.test/voice-admin/soundboard?server=!server",
    );
    expect(call.init?.method).toBe("GET");
    expect(call.init?.body).toBeUndefined();
    expect(call.init?.headers?.["Content-Type"]).toBeUndefined();
  });

  test("retries a 429 after the retry-after header", async () => {
    vi.useFakeTimers();
    const h = createHarness({
      responses: [
        response({ status: 429, headers: { "retry-after": "1" } }),
        response({ body: { clip: { aid: "!a", label: "renamed" } } }),
      ],
    });
    const pending = h.engine.patch("!a", { label: "renamed" });
    expect(h.fetchCalls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetchCalls.length).toBe(2);
    await expect(pending).resolves.toEqual({
      clip: { aid: "!a", label: "renamed" },
    });
  });

  test("waits 2000 ms when the 429 carries no header", async () => {
    vi.useFakeTimers();
    const h = createHarness({
      responses: [
        response({ status: 429 }),
        response({ body: { clip: { aid: "!a" } } }),
      ],
    });
    const pending = h.engine.patch("!a", { label: "x" });
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.fetchCalls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fetchCalls.length).toBe(2);
    await pending;
  });

  test("caps the retry-after header at 5000 ms", async () => {
    vi.useFakeTimers();
    const h = createHarness({
      responses: [
        response({ status: 429, headers: { "retry-after": "10" } }),
        response({ body: { clip: { aid: "!a" } } }),
      ],
    });
    const pending = h.engine.patch("!a", { label: "x" });
    await vi.advanceTimersByTimeAsync(4999);
    expect(h.fetchCalls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fetchCalls.length).toBe(2);
    await pending;
  });

  test("throws the path and the status on a non-ok response", async () => {
    const h = createHarness({ responses: [response({ status: 500 })] });
    await expect(h.engine.patch("!a", {})).rejects.toThrow(
      "api /voice-admin/soundboard/clip/!a -> 500",
    );
  });

  test("remove deletes the row, folds the cache and revalidates", async () => {
    const h = createHarness();
    await registerRows(h, ["!a", "!b"]);
    await h.engine.remove("!a");
    const calls = apiCalls(h);
    expect(calls[0].url).toBe(
      "https://stoat.test/voice-admin/soundboard/clip/!a?server=!server",
    );
    expect(calls[0].init?.method).toBe("DELETE");
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!b"]);
    expect(calls[1].url).toBe(
      "https://stoat.test/voice-admin/soundboard?server=!server",
    );
  });

  test("order posts the aids and folds the reply", async () => {
    const h = createHarness({
      responses: [
        response({ body: { clips: [{ aid: "!b" }, { aid: "!a" }] } }),
      ],
    });
    await registerRows(h, ["!a", "!b"]);
    await h.engine.order(["!b", "!a"]);
    const call = apiCalls(h)[0];
    expect(call.url).toBe("https://stoat.test/voice-admin/soundboard/order");
    expect(call.init?.method).toBe("POST");
    expect(call.init?.body).toBe(
      JSON.stringify({ server: "!server", aids: ["!b", "!a"] }),
    );
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!b", "!a"]);
  });

  test("setTrim patches, applies the trim live and revalidates", async () => {
    const h = createHarness();
    const [a] = await registerRows(h, ["!a"]);
    await h.engine.setTrim("!a", { start: 1, end: 4 });
    const calls = apiCalls(h);
    expect(calls[0].url).toBe(
      "https://stoat.test/voice-admin/soundboard/clip/!a",
    );
    expect(a.trim).toEqual({ start: 1, end: 4 });
    expect(calls[1].url).toBe(
      "https://stoat.test/voice-admin/soundboard?server=!server",
    );
  });
});

describe("volumes and deafness", () => {
  test("the soundboard volume clamps into [0, 2] and defaults to 1", () => {
    const h = createHarness();
    expect(h.engine.sbVolume()).toBe(1);
    h.globals.__stoatVoiceStore = { soundboardVolume: 0.5 };
    expect(h.engine.sbVolume()).toBe(0.5);
    h.globals.__stoatVoiceStore = { soundboardVolume: -1 };
    expect(h.engine.sbVolume()).toBe(0);
    h.globals.__stoatVoiceStore = { soundboardVolume: 9 };
    expect(h.engine.sbVolume()).toBe(2);
    h.globals.__stoatVoiceStore = { soundboardVolume: Number.NaN };
    expect(h.engine.sbVolume()).toBe(1);
  });

  test("the output volume clamps into [0, 3] and defaults to 1", () => {
    const h = createHarness();
    expect(h.engine.outVolume()).toBe(1);
    h.globals.__stoatVoiceStore = { outputVolume: 9 };
    expect(h.engine.outVolume()).toBe(3);
    h.globals.__stoatVoiceStore = { outputVolume: -2 };
    expect(h.engine.outVolume()).toBe(0);
    h.globals.__stoatVoiceStore = { outputVolume: Number.NaN };
    expect(h.engine.outVolume()).toBe(1);
  });

  test("volumeFor stacks the output volume onto the soundboard volume", () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.5 };
    expect(h.engine.volumeFor()).toBe(1);
  });

  test("mutedFor follows the soundboard mute flag", () => {
    const h = createHarness();
    expect(h.engine.mutedFor()).toBe(false);
    h.globals.__stoatVoiceStore = { soundboardMuted: true };
    expect(h.engine.mutedFor()).toBe(true);
  });

  test("isDeafened reads the voice view, the store and the rtc view", () => {
    const h = createHarness();
    expect(h.engine.isDeafened()).toBe(false);
    h.globals.__stoatVoice = { deafen: () => true };
    expect(h.engine.isDeafened()).toBe(true);
    h.globals.__stoatVoice = undefined;
    h.globals.__stoatVoiceStore = { deafen: true };
    expect(h.engine.isDeafened()).toBe(true);
    h.globals.__stoatVoiceStore = { deafen: false };
    expect(h.engine.isDeafened()).toBe(false);
    h.globals.__stoatRtc = { deafen: () => true };
    expect(h.engine.isDeafened()).toBe(true);
  });

  test("isDeafened is false when every view throws", () => {
    const h = createHarness();
    h.globals.__stoatVoice = {
      deafen: () => {
        throw new Error("boom");
      },
    };
    h.globals.__stoatVoiceStore = {
      get deafen(): boolean {
        throw new Error("boom");
      },
    };
    h.globals.__stoatRtc = {
      deafen: () => {
        throw new Error("boom");
      },
    };
    expect(h.engine.isDeafened()).toBe(false);
  });

  test("gainValue zeroes the monitor when muted or deafened", () => {
    const h = createHarness();
    expect(h.engine.gainValue()).toBe(1);
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.5 };
    expect(h.engine.gainValue()).toBe(1);
    h.globals.__stoatVoiceStore = { soundboardMuted: true };
    expect(h.engine.gainValue()).toBe(0);
    h.globals.__stoatVoice = { deafen: () => true };
    expect(h.engine.gainValue()).toBe(0);
  });

  test("previewBase stacks the output volume, previewOnly skipping sbVolume", () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.25 };
    expect(h.engine.previewBase(clip({ previewOnly: true }))).toBe(2);
    expect(h.engine.previewBase(clip())).toBe(0.5);
    expect(h.engine.previewBase(null)).toBe(0.5);
  });

  test("applyGain re-shapes the playback graph in place", async () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.5 };
    const row = await liveRow(h, { volume: 1.5 });
    h.engine.play(row);
    const gains = h.ctx.gains.map((g) => g.gain.value);
    expect(gains).toEqual([1.5, 1, 0.5]);
    h.globals.__stoatVoiceStore = { outputVolume: 3, soundboardVolume: 0.25 };
    h.engine.applyGain();
    expect(h.ctx.gains.map((g) => g.gain.value)).toEqual([1.5, 0.75, 0.25]);
  });

  test("applyGain tracks the preview volume slider", async () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 1, soundboardVolume: 1 };
    const row = await liveRow(h);
    h.engine.preview(row);
    expect(h.ctx.gains[0].gain.value).toBe(1);
    h.engine.setPreviewVolume(0.5);
    expect(h.ctx.gains[0].gain.value).toBe(0.5);
    h.globals.__stoatVoiceStore = { outputVolume: 3, soundboardVolume: 0.25 };
    h.engine.applyGain();
    expect(h.ctx.gains[0].gain.value).toBe(0.375);
  });
});

describe("isTrack", () => {
  test("needs a track object", () => {
    const h = createHarness();
    expect(h.engine.isTrack(null)).toBe(false);
    expect(h.engine.isTrack(undefined)).toBe(false);
    expect(h.engine.isTrack("track")).toBe(false);
    expect(h.engine.isTrack({})).toBe(false);
  });

  test("needs the soundboard track name on the publication", () => {
    const h = createHarness();
    expect(h.engine.isTrack({ publication: { trackName: "mic" } })).toBe(false);
    expect(
      h.engine.isTrack({
        trackName: TRACK_NAME,
        source: "screen_share_audio",
      }),
    ).toBe(false);
  });

  test("rejects a publication sourced from a mic", () => {
    const h = createHarness();
    expect(
      h.engine.isTrack({
        source: "mic",
        publication: { trackName: TRACK_NAME },
      }),
    ).toBe(false);
    expect(
      h.engine.isTrack({
        publication: { trackName: TRACK_NAME, source: "mic" },
      }),
    ).toBe(false);
  });

  test("accepts screen share audio on the track or the publication", () => {
    const h = createHarness();
    expect(
      h.engine.isTrack({
        source: "screen_share_audio",
        publication: { trackName: TRACK_NAME },
      }),
    ).toBe(true);
    expect(
      h.engine.isTrack({
        publication: {
          trackName: TRACK_NAME,
          source: "screen_share_audio",
        },
      }),
    ).toBe(true);
  });
});

describe("users", () => {
  const ada = { displayName: "ada lovelace", id: "!ada" };

  test("userOf reads the view, then the list", () => {
    const h = createHarness();
    expect(h.engine.userOf("!ada")).toBeNull();
    h.globals.__stoatState = {
      users: { get: (uid: string) => (uid === "!ada" ? ada : null) },
    };
    expect(h.engine.userOf("!ada")).toBe(ada);
    expect(h.engine.userOf("!nobody")).toBeNull();
    h.globals.__stoatState = {
      users: {
        get: () => null,
        toList: () => [{ name: "grace", _id: "!grace" }],
      },
    };
    expect(h.engine.userOf("!grace")?.name).toBe("grace");
  });

  test("initialsOf takes the first letter of both given names", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      users: { get: (uid: string) => (uid === "!ada" ? ada : null) },
    };
    expect(h.engine.initialsOf("!ada")).toBe("AL");
    expect(h.engine.initialsOf("!nobody")).toBe("");
  });

  test("byLabelOf falls back to the id, then Unknown", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      users: { get: (uid: string) => (uid === "!ada" ? ada : null) },
    };
    expect(h.engine.byLabelOf("!ada")).toBe("AL");
    expect(h.engine.byLabelOf("!grace")).toBe("!grace");
    expect(h.engine.byLabelOf("")).toBe("Unknown");
  });

  test("byTitleOf prefers the full name", () => {
    const h = createHarness();
    h.globals.__stoatState = {
      users: { get: (uid: string) => (uid === "!ada" ? ada : null) },
    };
    expect(h.engine.byTitleOf("!ada")).toBe("ada lovelace");
    expect(h.engine.byTitleOf("!nobody")).toBe("!nobody");
  });
});

describe("frequent", () => {
  test("frequentBump counts and stamps the clock", () => {
    const h = createHarness();
    h.engine.frequentBump("!a");
    expect(h.storage.get(FREQ_KEY)).toBe('{"!a":{"n":1,"t":0}}');
    h.clock.value = 5000;
    h.engine.frequentBump("!a");
    expect(h.storage.get(FREQ_KEY)).toBe('{"!a":{"n":2,"t":5000}}');
  });

  test("frequentClips ranks by count, then by recency", async () => {
    const h = createHarness();
    await registerRows(h, ["!a", "!b", "!c"]);
    h.engine.frequentBump("!a");
    h.clock.value = 100;
    h.engine.frequentBump("!b");
    h.clock.value = 300;
    h.engine.frequentBump("!c");
    h.engine.frequentBump("!c");
    const ranked = h.engine.frequentClips();
    expect(ranked.map((r) => r.clip.id)).toEqual(["!c", "!b", "!a"]);
    expect(ranked[0].n).toBe(2);
    expect(ranked[0].t).toBe(300);
  });

  test("frequentClips keeps the top eight", async () => {
    const h = createHarness();
    const aids = Array.from({ length: 10 }, (_, i) => `!c${i}`);
    await registerRows(h, aids);
    for (const aid of aids) h.engine.frequentBump(aid);
    expect(h.engine.frequentClips().length).toBe(8);
  });

  test("freqCollapsed reads the collapsed flag", () => {
    const h = createHarness();
    expect(h.engine.freqCollapsed()).toBe(false);
    h.storage.set(FREQ_COLLAPSED_KEY, "1");
    expect(h.engine.freqCollapsed()).toBe(true);
    h.storage.set(FREQ_COLLAPSED_KEY, "0");
    expect(h.engine.freqCollapsed()).toBe(false);
  });

  test("freqToggle flips the flag and notifies", () => {
    const h = createHarness();
    let changed = 0;
    h.engine.subscribe(() => {
      changed++;
    });
    h.engine.freqToggle();
    expect(h.storage.get(FREQ_COLLAPSED_KEY)).toBe("1");
    expect(changed).toBe(1);
    h.engine.freqToggle();
    expect(h.storage.get(FREQ_COLLAPSED_KEY)).toBe("0");
    expect(changed).toBe(2);
  });
});

describe("cache", () => {
  test("persisting another server's registry writes the cache and keeps clips", () => {
    const h = createHarness();
    h.engine.setRegistryForServer("!other", [{ aid: "!x" }], true);
    expect(h.storage.get(cacheKey("!other"))).toBe(
      '{"clips":[{"aid":"!x"}],"at":0}',
    );
    expect(h.engine.clips()).toEqual([]);
  });

  test("hydrateCache drops rows without an aid", () => {
    const h = createHarness();
    h.storage.set(
      cacheKey("!other"),
      '{"clips":[{"id":"!noaid"},{"aid":"!a"}],"at":0}',
    );
    h.globals.__stoatSoundboardServerId = "!other";
    expect(h.engine.hydrateCache("!other")).toBe(true);
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!a"]);
  });

  test("hydrateCache is false without a record", () => {
    const h = createHarness();
    expect(h.engine.hydrateCache("!server")).toBe(false);
  });

  test("hydrateCache is false on an unparseable record", () => {
    const h = createHarness();
    h.storage.set(cacheKey("!server"), "not json");
    expect(h.engine.hydrateCache("!server")).toBe(false);
  });

  test("hasClipsFor reads the live rows, then the cache", async () => {
    const h = createHarness();
    await registerRows(h, ["!a"]);
    expect(h.engine.hasClipsFor("!server")).toBe(true);
    expect(h.engine.hasClipsFor("")).toBe(false);
    h.engine.clearServerState();
    expect(h.engine.hasClipsFor("!server")).toBe(false);
    h.storage.set(cacheKey("!other"), '{"clips":[{"aid":"!x"}],"at":0}');
    h.globals.__stoatSoundboardServerId = "!other";
    expect(h.engine.hasClipsFor("!other")).toBe(true);
  });

  test("applyCachedMutation folds the live registry and rewrites the cache", async () => {
    const h = createHarness();
    await registerRows(h, ["!a", "!b"]);
    h.engine.applyCachedMutation("!server", (list) =>
      list.filter((e) => e.aid !== "!a"),
    );
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!b"]);
    expect(h.storage.get(cacheKey("!server"))).toBe(
      '{"clips":[{"aid":"!b","label":"clip"}],"at":0}',
    );
  });

  test("applyCachedMutation rebuilds the clips when another server is current", () => {
    const h = createHarness();
    h.engine.setRegistryForServer("!other", [{ aid: "!x" }], true);
    h.globals.__stoatSoundboardServerId = "!other";
    h.engine.applyCachedMutation("!other", (list) => [...list, { aid: "!y" }]);
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!x", "!y"]);
    expect(h.storage.get(cacheKey("!other"))).toBe(
      '{"clips":[{"aid":"!x"},{"aid":"!y"}],"at":0}',
    );
  });

  test("applyCachedMutation does nothing without a base", () => {
    const h = createHarness();
    h.engine.applyCachedMutation("!server", (list) => list);
    expect(h.storage.get(cacheKey("!server"))).toBeUndefined();
  });

  test("clearServerState drops the clips, the graph and the preview", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.engine.clearServerState();
    expect(h.engine.clips()).toEqual([]);
    expect(h.engine.registry()).toBeNull();
    expect(h.engine.previewState()).toBeNull();
    expect(h.unpublishCalls.length).toBe(1);
    expect(h.globals.__stoatSbRights).toBe(false);
  });

  test("syncServerContext reports the first run, then a server switch", () => {
    const h = createHarness();
    expect(h.engine.syncServerContext()).toBe(true);
    expect(h.engine.syncServerContext()).toBe(false);
    h.globals.__stoatSoundboardServerId = "!other";
    expect(h.engine.syncServerContext()).toBe(true);
  });
});

describe("refresh", () => {
  test("a malformed reply fails open and keeps the stale list", async () => {
    const h = createHarness({
      responses: [response({ body: { clips: [{ aid: "!a" }] } }), response({})],
    });
    const [a] = await registerRows(h, ["!a"]);
    let changed = 0;
    h.engine.subscribe(() => {
      changed++;
    });
    await h.engine.refresh();
    expect(changed).toBe(1);
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!a"]);
    expect(a.duration).toBe(5);
  });

  test("a 500 fails open and keeps the stale list", async () => {
    const h = createHarness({
      responses: [
        response({ body: { clips: [{ aid: "!a" }] } }),
        response({ status: 500 }),
      ],
    });
    await registerRows(h, ["!a"]);
    await h.engine.refresh();
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!a"]);
    expect(apiCalls(h).length).toBe(1);
  });

  test("a stale generation drops the older registry", async () => {
    const h = createHarness();
    h.engine.setRegistryForServer(
      "!server",
      [{ aid: "!a" }, { aid: "!b" }],
      false,
    );
    h.responses.length = 0;
    h.responses.push(
      response({ body: { clips: [{ aid: "!a" }, { aid: "!b" }] } }),
      response({ body: { clips: [{ aid: "!c" }] } }),
    );
    await Promise.all([h.engine.refresh(), h.engine.refresh()]);
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!c"]);
    expect(apiCalls(h).length).toBe(2);
  });

  test("a server switch clears the clips and refetches", async () => {
    const h = createHarness({
      responses: [response({ body: { clips: [{ aid: "!b" }] } })],
    });
    await registerRows(h, ["!a"]);
    h.globals.__stoatSoundboardServerId = "!other";
    await h.engine.refresh();
    const calls = apiCalls(h);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe(
      "https://stoat.test/voice-admin/soundboard?server=!other",
    );
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!b"]);
  });

  test("no server id clears the clips without fetching", async () => {
    const h = createHarness();
    await liveRow(h);
    h.channel = null;
    await h.engine.refresh();
    expect(h.engine.clips()).toEqual([]);
    expect(apiCalls(h).length).toBe(0);
  });

  test("lastRefreshAt stamps the clock", async () => {
    const h = createHarness();
    h.clock.value = 1234;
    await h.engine.refresh();
    expect(h.engine.lastRefreshAt()).toBe(1234);
  });
});

describe("clip rows", () => {
  test("a new row is loading until its bytes decode", async () => {
    const h = createHarness();
    h.engine.setRegistryForServer(
      "!server",
      [{ aid: "!a", volume: "0.5", by: "!ada" }],
      false,
    );
    const row = h.engine.clips()[0];
    expect(row.playable).toBe(false);
    expect(row.error).toBe("loading");
    await vi.waitFor(() => {
      expect(row.duration).toBe(5);
    });
    expect(row.volume).toBe(0.5);
    expect(row.by).toBe("!ada");
    expect(row.playable).toBe(true);
    expect(row.error).toBeNull();
  });

  test("an existing row is re-shaped in place", async () => {
    const h = createHarness();
    const first = h.engine.clipEntry(
      "!a",
      "https://stoat.test/autumn/attachments/!a",
      "clip",
      null,
      null,
      1,
      null,
      false,
    );
    await vi.waitFor(() => {
      expect(first.duration).toBe(5);
    });
    const again = h.engine.clipEntry(
      "!a",
      "https://stoat.test/autumn/attachments/!a?tag=clips",
      "renamed",
      { start: 1, end: 4 },
      "🎧",
      1.5,
      "!ada",
      true,
    );
    expect(again).toBe(first);
    expect(again.label).toBe("renamed");
    expect(again.volume).toBe(1.5);
    expect(again.by).toBe("!ada");
    expect(again.local).toBe(true);
    expect(again.emoji).toBe("🎧");
    expect(again.trim).toEqual({ start: 1, end: 4 });
  });

  test("a local row decodes through the session token", async () => {
    const h = createHarness();
    h.storage.set("auth", JSON.stringify({ session: { token: "tok" } }));
    h.engine.setRegistryForServer(
      "!server",
      [{ aid: "!a", storage: "local" }],
      false,
    );
    const call = h.fetchCalls[0];
    expect(call.url).toBe(
      "https://stoat.test/voice-admin/soundboard/file/!a?server=!server",
    );
    expect(call.init?.headers?.["X-Session-Token"]).toBe("tok");
  });

  test("a remote row decodes without init", async () => {
    const h = createHarness();
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    const call = h.fetchCalls[0];
    expect(call.url).toBe("https://stoat.test/autumn/attachments/!a");
    expect(call.init).toBeUndefined();
  });

  test("a decode that lands after the server moved on is dropped", async () => {
    const h = createHarness();
    const c = h.engine.clipEntry(
      "!a",
      "https://stoat.test/autumn/attachments/!a",
      "clip",
      null,
      null,
      1,
      null,
      false,
    );
    c.serverId = "!other";
    await vi.waitFor(() => {
      expect(c.__stale).toBe(true);
    });
    expect(c.duration).toBeUndefined();
  });

  test("a failed decode marks the row", async () => {
    const h = createHarness({ decodeFails: true });
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    const row = h.engine.clips()[0];
    await vi.waitFor(() => {
      expect(row.error).toBe("decode");
    });
  });

  test("no audio context fails the decode without fetching", () => {
    const h = createHarness({ noAudioContext: true });
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    const row = h.engine.clips()[0];
    expect(row.error).toBe("decode");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("a missing duration leaves the row loading", () => {
    const h = createHarness();
    const c = clip();
    c.duration = undefined;
    h.engine.applyTrim(c, null);
    expect(c.playable).toBe(false);
    expect(c.error).toBe("loading");
  });

  test("over 30 s needs a trim inside the window", () => {
    const h = createHarness();
    const c = clip();
    c.duration = 40;
    h.engine.applyTrim(c, { start: 0, end: 60 });
    expect(c.playable).toBe(false);
    expect(c.error).toBe("too long");
    h.engine.applyTrim(c, { start: 2, end: 8 });
    expect(c.playable).toBe(true);
    expect(c.error).toBeNull();
  });
});

describe("play", () => {
  test("the graph publishes a screen share audio track", async () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.5 };
    const row = await liveRow(h, { volume: 1.5 });
    h.engine.play(row);
    expect(h.ctx.sources.length).toBe(1);
    expect(h.ctx.gains.length).toBe(3);
    expect(h.ctx.dests.length).toBe(1);
    expect(h.ctx.gains[0].gain.value).toBe(1.5);
    expect(h.ctx.gains[1].gain.value).toBe(1);
    expect(h.ctx.gains[2].gain.value).toBe(0.5);
    expect(h.ctx.sourceRecs[0].connects).toEqual([h.ctx.gains[0]]);
    expect(h.ctx.gainRecs[0].connects).toEqual([
      h.ctx.gains[1],
      h.ctx.gains[2],
    ]);
    expect(h.ctx.gainRecs[1].connects).toEqual([h.ctx.destination]);
    expect(h.ctx.gainRecs[2].connects).toEqual([h.ctx.dests[0]]);
    expect(h.publishCalls[0].options).toEqual({
      source: "screen_share_audio",
      name: TRACK_NAME,
    });
    expect(h.publishCalls[0].track).toBe(h.ctx.tracks[0]);
    expect(h.engine.status()).toBe("Playing clip");
    expect(h.storage.get(FREQ_KEY)).toBe('{"!clip":{"n":1,"t":0}}');
  });

  test("a valid trim starts the source inside the window", async () => {
    const h = createHarness();
    const row = await liveRow(h, { trim: { start: 1, end: 4 } });
    h.engine.play(row);
    expect(h.ctx.sourceRecs[0].starts).toEqual([]);
    h.publishStubs[0].thenCb?.();
    expect(h.ctx.sourceRecs[0].starts).toEqual([[0, 1, 3]]);
  });

  test("a synchronous publish starts the source immediately", async () => {
    const h = createHarness({ publishMode: "sync" });
    const row = await liveRow(h);
    h.engine.play(row);
    expect(h.ctx.sourceRecs[0].starts).toEqual([[]]);
  });

  test("an invalid trim is dropped", async () => {
    const h = createHarness({ publishMode: "sync" });
    const row = await liveRow(h, { trim: { start: 0, end: 40 } });
    h.engine.play(row);
    expect(h.ctx.sourceRecs[0].starts).toEqual([[]]);
  });

  test("a torn down publish unpublishes instead of starting", async () => {
    const h = createHarness();
    const [a, b] = await registerRows(h, ["!a", "!b"]);
    h.engine.play(a);
    h.engine.play(b);
    expect(h.unpublishCalls.length).toBe(1);
    h.publishStubs[0].thenCb?.();
    expect(h.unpublishCalls.length).toBe(2);
    expect(h.ctx.sourceRecs[0].starts).toEqual([]);
    h.publishStubs[1].thenCb?.();
    expect(h.ctx.sourceRecs[1].starts).toEqual([[]]);
  });

  test("a rejected publish tears the playback down", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.publishStubs[0].catchCb?.();
    expect(h.unpublishCalls.length).toBe(1);
    expect(h.engine.status()).toBe("You can't play soundboard right now");
  });

  test("a throwing publish tears the playback down", async () => {
    const h = createHarness({ publishMode: "throw" });
    const row = await liveRow(h);
    h.engine.play(row);
    expect(h.unpublishCalls.length).toBe(1);
    expect(h.engine.status()).toBe("You can't play soundboard right now");
  });

  test("playing the live clip again stops it", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.engine.play(row);
    expect(h.ctx.sources.length).toBe(1);
    expect(h.unpublishCalls.length).toBe(1);
  });

  test("the tail timer outlives a 299 ms window", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    vi.useFakeTimers();
    h.ctx.sources[0].onended?.();
    await vi.advanceTimersByTimeAsync(299);
    expect(h.unpublishCalls.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.unpublishCalls.length).toBe(1);
  });

  test("the kill switch stops playback before the graph", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.storage.set(KILL_KEY, "off");
    h.engine.play(row);
    expect(h.ctx.sources.length).toBe(0);
    expect(h.engine.status()).toBe("Soundboard is disabled (kill switch)");
  });

  test("a clip outside the registry is refused", () => {
    const h = createHarness();
    h.engine.play(clip({ id: "!ghost" }));
    expect(h.ctx.sources.length).toBe(0);
    expect(h.engine.status()).toBe("That clip is no longer available");
  });

  test("no server id refuses playback", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.channel = null;
    h.engine.play(row);
    expect(h.engine.status()).toBe("No server selected");
  });

  test("a disconnected channel refuses playback", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.rtcState = "DISCONNECTED";
    h.engine.play(row);
    expect(h.engine.status()).toBe("Join a voice channel first");
  });

  test("an undecoded row is still decoding", () => {
    const h = createHarness();
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    h.engine.play(h.engine.clips()[0]);
    expect(h.engine.status()).toBe("Clip is still decoding");
  });

  test("a row without a buffer has no decoded audio", async () => {
    const h = createHarness();
    const row = await liveRow(h, { buffer: undefined });
    h.engine.play(row);
    expect(h.engine.status()).toBe("Clip has no decoded audio");
  });

  test("an over-long clip asks for a trim", async () => {
    const h = createHarness({ duration: MAX_SECONDS + 10 });
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    const row = h.engine.clips()[0];
    await vi.waitFor(() => {
      expect(row.duration).toBe(40);
    });
    expect(row.playable).toBe(false);
    h.engine.play(row);
    expect(h.engine.status()).toBe("Clip is longer than 30 s — set a trim");
  });

  test("no audio context refuses playback", () => {
    const h = createHarness({ noAudioContext: true });
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], false);
    const row = h.engine.clips()[0];
    row.duration = 5;
    row.buffer = { duration: 5 };
    row.playable = true;
    h.engine.play(row);
    expect(h.engine.status()).toBe("Playback unavailable");
  });
});

describe("playing state", () => {
  test("the playing clip is null until play, then the live clip", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    expect(h.engine.playingClip()).toBeNull();
    h.engine.play(row);
    expect(h.engine.playingClip()).toBe(row);
  });

  test("stop clears the playing clip", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.engine.stop();
    expect(h.engine.playingClip()).toBeNull();
  });

  test("the tail timer clearing playback clears the playing clip", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    vi.useFakeTimers();
    h.ctx.sources[0].onended?.();
    await vi.advanceTimersByTimeAsync(299);
    expect(h.engine.playingClip()).toBe(row);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.engine.playingClip()).toBeNull();
  });

  test("a rejected publish clears the playing clip", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.publishStubs[0].catchCb?.();
    expect(h.engine.playingClip()).toBeNull();
  });

  test("a throwing publish clears the playing clip", async () => {
    const h = createHarness({ publishMode: "throw" });
    const row = await liveRow(h);
    h.engine.play(row);
    expect(h.engine.playingClip()).toBeNull();
  });

  test("a refused play leaves the playing clip null", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.storage.set(KILL_KEY, "off");
    h.engine.play(row);
    expect(h.engine.playingClip()).toBeNull();
  });

  test("playing the live clip again clears the playing clip", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.engine.play(row);
    expect(h.engine.playingClip()).toBeNull();
  });
});

describe("preview", () => {
  test("the preview graph taps the analyser without publishing", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.preview(row);
    expect(h.ctx.sources.length).toBe(1);
    expect(h.ctx.gains.length).toBe(2);
    expect(h.ctx.analysers[0].fftSize).toBe(2048);
    expect(h.ctx.gains[0].gain.value).toBe(1);
    expect(h.ctx.gains[1].gain.value).toBe(0);
    expect(h.ctx.sourceRecs[0].connects).toEqual([h.ctx.gains[0]]);
    expect(h.ctx.gainRecs[0].connects).toEqual([
      h.ctx.destination,
      h.ctx.analysers[0],
    ]);
    expect(h.ctx.analyserRecs[0].connects).toEqual([h.ctx.gains[1]]);
    expect(h.ctx.gainRecs[1].connects).toEqual([h.ctx.destination]);
    expect(h.publishCalls.length).toBe(0);
    expect(h.ctx.sourceRecs[0].starts).toEqual([[]]);
    expect(h.engine.status()).toBe("Previewing clip");
    expect(h.engine.previewState()?.vol).toBe(1);
    expect(h.storage.get(FREQ_KEY)).toBe('{"!clip":{"n":1,"t":0}}');
  });

  test("previewOnly skips the soundboard volume and the counter", async () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = { outputVolume: 2, soundboardVolume: 0.5 };
    const row = await liveRow(h, { previewOnly: true });
    h.engine.preview(row);
    expect(h.ctx.gains[0].gain.value).toBe(2);
    expect(h.storage.get(FREQ_KEY)).toBeUndefined();
  });

  test("previewing the live clip again stops it", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.preview(row);
    h.engine.preview(row);
    expect(h.engine.previewState()).toBeNull();
    expect(h.ctx.sourceRecs[0].stops).toEqual([[]]);
  });

  test("onended stops the preview", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.preview(row);
    h.ctx.sources[0].onended?.();
    expect(h.engine.previewState()).toBeNull();
  });

  test("the kill switch stops preview before the graph", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.storage.set(KILL_KEY, "off");
    h.engine.preview(row);
    expect(h.ctx.sources.length).toBe(0);
    expect(h.engine.status()).toBe("Soundboard is disabled (kill switch)");
  });

  test("previewing a playing clip unpublishes its track", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    h.engine.play(row);
    h.engine.preview(row);
    expect(h.unpublishCalls.length).toBe(1);
    expect(h.engine.previewState()?.clip).toBe(row);
  });
});

describe("upload", () => {
  test("a non-audio file is refused before any fetch", async () => {
    const h = createHarness();
    await expect(
      h.engine.upload({
        name: "clip.png",
        type: "image/png",
        size: 1024,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
      }),
    ).resolves.toBeUndefined();
    expect(h.engine.status()).toBe("Only audio files");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("a file over the byte cap is refused", async () => {
    const h = createHarness();
    await expect(
      h.engine.upload(uploadFile({ size: MAX_BYTES + 1 })),
    ).resolves.toBeUndefined();
    expect(h.engine.status()).toBe("File too large (max 10 MB)");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("a file with no server is refused", async () => {
    const h = createHarness({ channel: null });
    await expect(h.engine.upload(uploadFile())).resolves.toBeUndefined();
    expect(h.engine.status()).toBe("No server selected");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("a declined confirm cancels the upload", async () => {
    const h = createHarness();
    await expect(
      h.engine.upload(uploadFile(), { confirm: () => Promise.resolve(false) }),
    ).resolves.toBeUndefined();
    expect(h.engine.status()).toBe("Upload cancelled");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("a file the context cannot decode is refused", async () => {
    const h = createHarness({ decodeFails: true });
    await expect(h.engine.upload(uploadFile())).resolves.toBeUndefined();
    expect(h.engine.status()).toBe("Could not decode file");
  });

  test("a clip over 30 s uploads the region the user picked", async () => {
    const h = createHarness({ duration: MAX_SECONDS + 10 });
    await expect(
      h.engine.upload(uploadFile(), {
        askTrim: () => Promise.resolve({ start: 2, end: 8 }),
      }),
    ).resolves.toBeUndefined();
    expect(h.fetchCalls[0].url).toBe(
      "https://stoat.test/voice-admin/soundboard/file?server=!server" +
        "&label=clip&filename=clip.mp3&duration=40" +
        "&trim=%7B%22start%22%3A2%2C%22end%22%3A8%7D",
    );
    expect(h.fetchCalls[0].init?.headers).toEqual({
      "Content-Type": "audio/mpeg",
      "X-Session-Token": "",
    });
    expect(h.engine.status()).toBe("Uploaded clip.mp3");
  });

  test("a 429 retries once the retry-after header has passed", async () => {
    const h = createHarness({
      responses: [
        response({ status: 429, headers: { "retry-after": "1" } }),
        response(),
      ],
    });
    vi.useFakeTimers();
    const pending = h.engine.upload(uploadFile());
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toBeUndefined();
    expect(apiCalls(h).length).toBe(2);
  });

  test("three 429s reject with the status", async () => {
    const h = createHarness({ responses: [response({ status: 429 })] });
    vi.useFakeTimers();
    const pending = h.engine.uploadRegion(uploadFile(), "!server");
    const rejection = expect(pending).rejects.toThrow("upload -> 429");
    await vi.advanceTimersByTimeAsync(4000);
    await rejection;
    expect(apiCalls(h).length).toBe(3);
  });

  test("a reply carrying clips replaces the registry", async () => {
    const h = createHarness({
      responses: [
        response({ body: { clips: [{ aid: "!a" }, { aid: "!b" }] } }),
      ],
    });
    await h.engine.upload(uploadFile());
    expect(h.engine.clips().map((c) => c.id)).toEqual(["!a", "!b"]);
  });

  test("a reply carrying a clip appends it to the cache", async () => {
    const h = createHarness({
      responses: [
        response({ body: { clip: { aid: "!new", label: "fresh" } } }),
      ],
    });
    h.engine.setRegistryForServer("!server", [{ aid: "!a" }], true);
    await h.engine.upload(uploadFile());
    expect(h.storage.get(cacheKey("!server"))).toBe(
      '{"clips":[{"aid":"!a"},{"aid":"!new","label":"fresh"}],"at":0}',
    );
  });

  test("uploadRegion refuses when the server moved on", async () => {
    const h = createHarness();
    h.globals.__stoatSoundboardServerId = "!other";
    await expect(
      h.engine.uploadRegion(uploadFile(), "!server"),
    ).resolves.toBeNull();
    expect(h.engine.status()).toBe("No server selected");
  });

  test("uploadDecoded posts the whole file when it is short", async () => {
    const h = createHarness();
    await h.engine.uploadDecoded(uploadFile(), "!server");
    expect(h.fetchCalls[0].url).toBe(
      "https://stoat.test/voice-admin/soundboard/file?server=!server" +
        "&label=clip&filename=clip.mp3&duration=5",
    );
  });
});

describe("mutations", () => {
  test("a patch with no clip reply folds the fields into the live row", async () => {
    const h = createHarness();
    await registerRows(h, ["!a"]);
    await h.engine.patch("!a", { label: "renamed", volume: "1.5" });
    const [c] = h.engine.clips();
    expect(c.label).toBe("renamed");
    expect(c.volume).toBe(1.5);
    expect(c.emoji).toBeNull();
  });

  test("a patch reply replaces the row it returned", async () => {
    const h = createHarness({
      responses: [
        response({
          body: { clip: { aid: "!a", label: "renamed", volume: "1.5" } },
        }),
      ],
    });
    h.engine.setRegistryForServer(
      "!server",
      [{ aid: "!a", emoji: "🎧" }],
      true,
    );
    await h.engine.patch("!a", { label: "renamed", volume: "1.5" });
    const [c] = h.engine.clips();
    expect(c.label).toBe("renamed");
    expect(c.emoji).toBeNull();
  });

  test("patch, remove and order all need a server", async () => {
    const h = createHarness({ channel: null });
    const patch = h.engine.patch("!a", { label: "renamed" });
    const remove = h.engine.remove("!a");
    const order = h.engine.order(["!a"]);
    await expect(patch).rejects.toThrow("No server selected");
    await expect(remove).rejects.toThrow("No server selected");
    await expect(order).rejects.toThrow("No server selected");
    expect(h.fetchCalls.length).toBe(0);
  });

  test("reorderAids moves the dragged clip onto the target", () => {
    const h = createHarness();
    const aids = ["!a", "!b", "!c"];
    expect(h.engine.reorderAids(aids, "!a", "!c")).toEqual(["!b", "!c", "!a"]);
    expect(h.engine.reorderAids(aids, "!d", "!c")).toEqual(aids);
    expect(h.engine.reorderAids(aids, "!a", "!d")).toEqual(aids);
  });
});

describe("push listener", () => {
  test("ensuring twice attaches one listener", () => {
    const h = createHarness();
    h.engine.ensurePushListener();
    h.engine.ensurePushListener();
    expect(h.roomOn.length).toBe(1);
    expect(h.roomOn[0].event).toBe("dataReceived");
  });

  test("a push for another server is ignored", () => {
    const h = createHarness();
    h.engine.ensurePushListener();
    h.push('{"__stoat":"soundboard-changed","server":"!other"}');
    expect(apiCalls(h).length).toBe(0);
  });

  test("a burst of pushes collapses into one refresh", async () => {
    const h = createHarness();
    let changed = 0;
    h.engine.attachRoomPushListener(h.room, () => {
      changed++;
    });
    expect(h.roomOn.length).toBe(1);
    vi.useFakeTimers();
    const push = '{"__stoat":"soundboard-changed","server":"!server"}';
    h.push(push);
    h.push(push);
    expect(apiCalls(h).length).toBe(0);
    await vi.advanceTimersByTimeAsync(119);
    expect(apiCalls(h).length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(apiCalls(h).length).toBe(1);
    expect(changed).toBe(1);
    h.engine.detachRoomPushListener();
    expect(h.roomOff.length).toBe(1);
  });

  test("a new room takes the listener over", () => {
    const h = createHarness();
    h.engine.ensurePushListener();
    const events: string[] = [];
    const offs: string[] = [];
    const next: SoundboardRoom = {
      on: (event: string) => {
        events.push(event);
      },
      off: (event: string) => {
        offs.push(event);
      },
    };
    h.globals.__stoatRtc = { room: () => next };
    h.engine.ensurePushListener();
    expect(h.roomOff.length).toBe(1);
    expect(h.roomOff[0].event).toBe("dataReceived");
    expect(events).toEqual(["dataReceived"]);
    expect(offs).toEqual([]);
  });
});

describe("subscriptions", () => {
  test("a listener hears every notify until it unsubscribes", () => {
    const h = createHarness();
    let count = 0;
    const off = h.engine.subscribe(() => {
      count++;
    });
    h.engine.notify();
    expect(count).toBe(1);
    off();
    h.engine.notify();
    expect(count).toBe(1);
  });

  test("play notifies the listeners until one unsubscribes", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    let count = 0;
    const off = h.engine.subscribe(() => {
      count++;
    });
    h.engine.play(row);
    // the teardown of the previous playback and the render each notify
    expect(count).toBe(2);
    off();
    h.engine.play(row);
    expect(count).toBe(2);
  });
});

describe("dispose", () => {
  test("dispose stops playback, detaches the listener and cancels the timers", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    const before = apiCalls(h).length;
    vi.useFakeTimers();
    h.engine.play(row);
    h.engine.attachRoomPushListener(h.room);
    h.push('{"__stoat":"soundboard-changed","server":"!server"}');
    h.engine.dispose();
    expect(h.unpublishCalls.length).toBe(1);
    expect(h.roomOff.length).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(apiCalls(h).length).toBe(before);
  });

  test("dispose cancels a pending tail timer", async () => {
    const h = createHarness();
    const row = await liveRow(h);
    vi.useFakeTimers();
    h.engine.play(row);
    h.ctx.sources[0].onended?.();
    h.engine.dispose();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.ctx.sourceRecs[0].stops).toEqual([[]]);
  });
});

describe("status", () => {
  test("the message reads back for four seconds", () => {
    const h = createHarness();
    expect(h.engine.status("hello")).toBe("hello");
    expect(h.statuses).toEqual(["hello"]);
    expect(h.engine.status()).toBe("hello");
    h.clock.value = 4000;
    expect(h.engine.status()).toBe("");
  });
});
