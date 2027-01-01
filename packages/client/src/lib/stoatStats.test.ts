/**
 * Unit tests for the `window.__stoatStats()` WebRTC stats helper ported from
 * the patch-web `patch-stats.js` bundle patch.
 *
 * Everything runs against a stubbed window: `window.RTCPeerConnection` is a
 * fake constructor, and each fake peer connection serves canned `getStats()`
 * reports, so no real peer connection is needed.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { installStoatStats } from "./stoatStats";

/** One entry of a canned `getStats()` report, in the shape the helper reads */
interface FakeEntry {
  id: string;
  type: string;
  [field: string]: unknown;
}

/**
 * Fake `RTCPeerConnection`. Instances only matter when constructed through
 * the wrapper the helper installs; `entries` are served as one stats report.
 */
class FakePeerConnection {
  static marker = "native-static";

  entries: FakeEntry[] = [];

  /** Set to make this pc stand in for a closed one: `getStats()` rejects */
  closes = false;

  getStats = vi.fn(
    (): Promise<Map<string, FakeEntry>> =>
      this.closes
        ? Promise.reject(
            new DOMException(
              "Failed to read getStats on RTCPeerConnection: InvalidStateError",
            ),
          )
        : Promise.resolve(
            new Map(this.entries.map((entry) => [entry.id, entry])),
          ),
  );
}

/**
 * Stubbed window the helper installs into. `RTCPeerConnection` is retyped to
 * the fake constructor: the real global types it as the native constructor,
 * which the fake class doesn't satisfy structurally.
 */
let win: Partial<Window> & { RTCPeerConnection?: typeof FakePeerConnection };

/** Current fake `performance.now()` value, in ms */
let now: number;

beforeEach(() => {
  win = {};
  vi.stubGlobal("window", win);

  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);

  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "table").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Replace the window constructor and install the helper */
const install = () => {
  win.RTCPeerConnection = FakePeerConnection;
  installStoatStats();
  return win.__stoatStats!;
};

/** Construct a peer connection through whatever window.RTCPeerConnection is */
const construct = (): FakePeerConnection =>
  new (win.RTCPeerConnection as new () => FakePeerConnection)();

describe("installStoatStats", () => {
  test("skips when there is no RTCPeerConnection or a helper is installed", () => {
    // no RTCPeerConnection on the window at all
    installStoatStats();

    expect(win.RTCPeerConnection).toBeUndefined();
    expect(win.__stoatStats).toBeUndefined();

    // an existing helper wins over the window constructor
    const existing = vi.fn(() => Promise.resolve([]));
    win.__stoatStats = existing;
    win.RTCPeerConnection = FakePeerConnection;
    installStoatStats();

    expect(win.__stoatStats).toBe(existing);
    expect(win.RTCPeerConnection).toBe(FakePeerConnection);
  });

  test("is idempotent: installing twice keeps one wrapper", () => {
    win.RTCPeerConnection = FakePeerConnection;
    installStoatStats();
    const wrapped = win.RTCPeerConnection;
    const helper = win.__stoatStats;

    installStoatStats();

    expect(win.RTCPeerConnection).toBe(wrapped);
    expect(win.__stoatStats).toBe(helper);
    expect(wrapped).not.toBe(FakePeerConnection);
  });

  test("preserves the native prototype and statics through the wrapper", () => {
    win.RTCPeerConnection = FakePeerConnection;
    installStoatStats();

    const pc = construct();
    const wrapped =
      win.RTCPeerConnection as unknown as typeof FakePeerConnection;

    expect(pc).toBeInstanceOf(FakePeerConnection);
    expect(wrapped.prototype).toBe(FakePeerConnection.prototype);
    expect(wrapped.marker).toBe("native-static");
  });

  test("logs the ready message on install", () => {
    win.RTCPeerConnection = FakePeerConnection;
    installStoatStats();

    expect(console.log).toHaveBeenCalledWith(
      "%c[stoat] __stoatStats() ready — call it twice ~2s apart during a call for real kbps",
      "color:#7c5cff",
    );
  });
});

describe("__stoatStats()", () => {
  test("returns [] and logs when no peer connections were constructed", async () => {
    const stats = install();

    expect(await stats()).toEqual([]);
    expect(console.log).toHaveBeenCalledWith(
      "[stoat] no active peer connections — join a call first",
    );
    expect(console.table).not.toHaveBeenCalled();
  });

  test("tracks only connections constructed through the wrapper", async () => {
    const stats = install();

    // constructed directly: never seen by the wrapper
    const direct = new FakePeerConnection();
    direct.entries = [
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
      },
    ];

    const tracked = construct();
    tracked.entries = [
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
      },
    ];

    const rows = await stats();
    expect(rows).toHaveLength(1);
  });

  test("maps inbound and outbound rows with codecs", async () => {
    const stats = install();
    const pc = construct();
    pc.entries = [
      { id: "codec-vp8", type: "codec", mimeType: "video/vp8" },
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        codecId: "codec-vp8",
        mid: "1",
        trackIdentifier: "tid-1",
        bytesReceived: 1000,
        framesPerSecond: 30,
        frameWidth: 1280,
        frameHeight: 720,
        framesDecoded: 10,
        framesReceived: 12,
        packetsLost: 2,
        jitter: 0.015,
      },
      {
        id: "out-1",
        type: "outbound-rtp",
        kind: "video",
        mediaType: "video",
        mid: "2",
        bytesSent: 5000,
        framesEncoded: 40,
        framesDropped: 3,
        encoderImplementation: "openhang",
        qualityLimitationReason: "bandwidth",
        qualityLimitationDurations: { cpu: 1.234, bandwidth: 5.678 },
      },
    ];

    const rows = await stats();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      dir: "in",
      kind: "video",
      codec: "video/vp8",
      mid: "1",
      tid: "tid-1",
      fps: 30,
      res: "1280x720",
      frames: "10/12",
      encoded: "",
      loss: 2,
      jitter: 15,
    });
    expect(rows[1]).toMatchObject({
      dir: "out",
      kind: "video",
      mid: "2",
      frames: "",
      encoded: 40,
      dropped: 3,
      enc: "openhang",
      ql: "bandwidth",
      cpu: 1.2,
      bw: 5.7,
    });
    expect(console.table).toHaveBeenCalledWith(rows);
  });

  test("missing fields fall back to empty strings", async () => {
    const stats = install();
    const pc = construct();
    pc.entries = [
      // no kind or mediaType: skipped entirely
      { id: "skip", type: "inbound-rtp" },
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        codecId: "codec-missing",
      },
      {
        id: "in-2",
        type: "inbound-rtp",
        kind: "audio",
        mediaType: "audio",
      },
    ];

    const rows = await stats();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      dir: "in",
      kind: "video",
      codec: "",
      mid: "",
      tid: "",
      kbps: 0,
      fps: "",
      res: "",
      frames: "/",
      encoded: "",
      dropped: "",
      freeze: "",
      loss: "",
      enc: "",
      ql: "",
      cpu: "",
      bw: "",
      jitter: "",
    });
    expect(rows[1].frames).toBe("");
  });

  test("kbps is the bytes delta over elapsed time", async () => {
    const stats = install();
    const pc = construct();
    pc.entries = [
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        bytesReceived: 250_000,
      },
    ];

    // the first sample only primes the counters (t > 0 so the helper's
    // "no prior sample" guard doesn't mistake it for a missing timestamp)
    now = 1000;
    expect((await stats())[0].kbps).toBe(0);

    // 2 s later, 250 000 bytes more: (250000 * 8) / 1000 / 2 = 1000 kbps
    now = 3000;
    pc.entries[0].bytesReceived = 500_000;
    expect((await stats())[0].kbps).toBe(1000);

    // the same timestamp again: dt is zero, guarded to 0
    pc.entries[0].bytesReceived = 900_000;
    expect((await stats())[0].kbps).toBe(0);

    // time going backwards is guarded too
    now = 2000;
    pc.entries[0].bytesReceived = 1_000_000;
    expect((await stats())[0].kbps).toBe(0);

    // counters resetting downwards clamp to 0 as well
    now = 4000;
    pc.entries[0].bytesReceived = 100;
    expect((await stats())[0].kbps).toBe(0);
  });

  test("skips a pc whose getStats rejects and keeps the other rows", async () => {
    const stats = install();

    const good = construct();
    good.entries = [
      {
        id: "in-1",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        trackIdentifier: "tid-1",
      },
    ];
    const closed = construct();
    closed.entries = [
      {
        id: "in-2",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        trackIdentifier: "tid-2",
      },
    ];
    closed.closes = true;
    const also = construct();
    also.entries = [
      {
        id: "in-3",
        type: "inbound-rtp",
        kind: "video",
        mediaType: "video",
        trackIdentifier: "tid-3",
      },
    ];

    const rows = await stats();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.tid)).toEqual(["tid-1", "tid-3"]);
    expect(console.table).toHaveBeenCalledWith(rows);
  });
});
