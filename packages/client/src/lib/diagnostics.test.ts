/**
 * Unit tests for the in-app Diagnostics panel, ported from the patch-web
 * `patch-diagnostics.js` bundle patch.
 *
 * Every test gets a fresh jsdom document and a fresh module instance: the panel
 * keeps its root and refresh timer in module state, and the keybind is a
 * capture-phase listener on `document`, so installing twice against one
 * document would double-toggle.
 */
import type {
  CallSnapshot,
  DiagnosticsSnapshot,
  StreamRow,
} from "./diagnostics";

import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** User agent of the desktop build: the panel truncates it, the report keeps it */
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Stoat/3.2.1 Electron/38.1.0";

/** Fixed clock, so the report header is exact */
const NOW = new Date("2026-12-24T10:11:12.000Z");

/** Stubbed jsdom window/document, one per test */
let win: Window & typeof globalThis;
let doc: Document;

/** The panel module, re-imported per test so its module state is fresh */
let diag: typeof import("./diagnostics");

/** `fetch` stub, routed by path */
let fetchMock: ReturnType<typeof vi.fn>;

/** `navigator.clipboard.writeText` stub */
let writeText: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  win = dom.window as Window & typeof globalThis;
  doc = win.document;

  // jsdom has no layout engine and reports `offsetParent` as null for
  // everything, which would empty the panel's focusable list: give every
  // connected element a parent.
  Object.defineProperty(win.HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get(this: Element): Element | null {
      return this.isConnected ? doc.body : null;
    },
  });

  fetchMock = vi.fn();
  writeText = vi.fn().mockResolvedValue(undefined);
  doc.execCommand = vi.fn().mockReturnValue(true);

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { userAgent: UA, clipboard: { writeText } });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => {});

  vi.useFakeTimers();
  vi.setSystemTime(NOW);

  vi.resetModules();
  diag = await import("./diagnostics");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Install the panel into the stubbed window */
const install = (): void => {
  diag.installDiagnostics();
};

/** Attach the debug globals the panel reads through its optional window view */
const setGlobals = (globals: Record<string, unknown>): void => {
  Object.assign(win, globals);
};

/** The launcher button */
const launcherButton = (): HTMLElement | null =>
  doc.getElementById("stoat-diag-btn");

/** How many launchers are mounted */
const launcherCount = (): number =>
  doc.querySelectorAll("#stoat-diag-btn").length;

/** The open panel, if any */
const panelRoot = (): HTMLElement | null =>
  doc.querySelector<HTMLElement>('[role="dialog"]');

/** The monospace box that follows a section heading */
const sectionBox = (title: string): HTMLElement => {
  const heading = [...doc.querySelectorAll("h4")].find(
    (h) => h.textContent === title,
  );
  return heading?.nextElementSibling as HTMLElement;
};

/** The rendered text of a section */
const sectionText = (title: string): string =>
  sectionBox(title).textContent ?? "";

/** The key/value rows of a section, as `[key, value]` pairs */
const rowsOf = (title: string): [string, string][] =>
  Array.from(sectionBox(title).children).map((line) => {
    const spans = line.querySelectorAll("span");
    return [spans[0]?.textContent ?? "", spans[1]?.textContent ?? ""] as [
      string,
      string,
    ];
  });

/** Press a key into the document, the way a key press in the composer arrives */
const press = (
  key: string,
  init: { ctrlKey?: boolean; shiftKey?: boolean } = {},
): void => {
  doc.body.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
};

/** Click an element, the way a pointer click arrives */
const click = (target: Element): void => {
  target.dispatchEvent(
    new win.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
};

/** Toggle the panel open, the way Ctrl+Shift+D does */
const toggleOpen = (): void => {
  press("D", { ctrlKey: true, shiftKey: true });
};

/** Let the panel's async render settle */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** Stub `fetch`, routed by path (the panel appends a cache-buster) */
const stubFetch = (
  routes: Record<
    string,
    { status?: number; json?: unknown; text?: string }
  > = {},
): void => {
  fetchMock.mockImplementation((url: unknown) => {
    const route = routes[String(url).split("?")[0]] ?? {};
    const status = route.status ?? 200;
    return Promise.resolve({
      ok: status < 400,
      status,
      json: () => Promise.resolve(route.json ?? {}),
      text: () => Promise.resolve(route.text ?? ""),
    });
  });
};

/** One stream row, as `window.__stoatStats()` reports it */
const row = (overrides: Partial<StreamRow> = {}): StreamRow => ({
  dir: "in",
  kind: "audio",
  codec: "opus",
  mid: "0",
  tid: "0",
  kbps: 96,
  fps: "",
  res: "",
  frames: "",
  encoded: "",
  dropped: "",
  freeze: "",
  loss: "",
  enc: "",
  ql: "",
  cpu: "",
  bw: "",
  jitter: "",
  ...overrides,
});

/** A call snapshot with nothing in it */
const emptyCall = (): CallSnapshot => ({
  state: null,
  channel: null,
  participants: null,
  noise: null,
  echo: null,
  agc: null,
  self: null,
});

/** A report snapshot with the given parts replaced */
const snapshot = (
  overrides: Partial<DiagnosticsSnapshot> = {},
): DiagnosticsSnapshot => ({
  status: null,
  stamp: null,
  userAgent: UA,
  appVersion: "browser (no native bridge)",
  call: emptyCall(),
  audio: { audio: null, chain: null },
  streams: [],
  ...overrides,
});

describe("installDiagnostics", () => {
  test("adds the launcher, the keybind, and a public handle", () => {
    install();

    expect(console.log).toHaveBeenCalledWith(
      "[stoat] diagnostics panel ready — Ctrl+Shift+D",
    );
    expect(Object.keys(win.__stoatDiag ?? {}).sort()).toEqual([
      "close",
      "open",
      "report",
      "toggle",
    ]);

    const button = launcherButton();
    expect(button?.id).toBe("stoat-diag-btn");
    expect(button?.title).toBe("Diagnostics (Ctrl+Shift+D)");
    expect(button?.innerHTML).toBe(
      '<span class="material-symbols-outlined" style="font-size:19px">troubleshoot</span>',
    );
    expect(button?.style.position).toBe("fixed");
    expect(button?.style.right).toBe("12px");
    expect(button?.style.bottom).toBe("72px");
    expect(button?.style.width).toBe("32px");
    expect(button?.style.height).toBe("32px");
    expect(button?.style.borderRadius).toBe("9px");
    expect(button?.style.zIndex).toBe("2147482000");
  });

  test("is idempotent", () => {
    install();
    const handle = win.__stoatDiag;
    const button = launcherButton();

    diag.installDiagnostics();

    expect(console.log).toHaveBeenCalledTimes(1);
    expect(win.__stoatDiag).toBe(handle);
    expect(launcherCount()).toBe(1);
    expect(launcherButton()).toBe(button);

    // a duplicate keydown listener would toggle twice and leave it closed
    toggleOpen();
    expect(panelRoot()).not.toBeNull();
  });

  test("re-asserts the launcher every 5 s", () => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    install();

    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 5000);
    expect(launcherCount()).toBe(1);

    // the app re-renders the shell on login: a wiped launcher comes back
    launcherButton()!.remove();
    vi.advanceTimersByTime(5000);
    expect(launcherCount()).toBe(1);

    // ...and a present one is not added twice
    vi.advanceTimersByTime(5000);
    expect(launcherCount()).toBe(1);
  });
});

describe("collectAppVersion", () => {
  test("falls back in the browser", () => {
    expect(diag.collectAppVersion()).toBe("browser (no native bridge)");
  });

  test("falls back when the bridge has no update member", () => {
    setGlobals({ native: {} });
    expect(diag.collectAppVersion()).toBe("browser (no native bridge)");

    setGlobals({ native: { update: {} } });
    expect(diag.collectAppVersion()).toBe("browser (no native bridge)");
  });

  test("reads the native version", () => {
    setGlobals({
      native: { update: { state: () => ({ current: "3.2.1" }) } },
    });
    expect(diag.collectAppVersion()).toBe("3.2.1");
  });

  test("falls back on an empty version and on a throwing bridge", () => {
    setGlobals({ native: { update: { state: () => ({ current: "" }) } } });
    expect(diag.collectAppVersion()).toBe("browser (no native bridge)");

    setGlobals({
      native: {
        update: {
          state: () => {
            throw new Error("bridge down");
          },
        },
      },
    });
    expect(diag.collectAppVersion()).toBe("browser (no native bridge)");
  });
});

describe("collectStatus", () => {
  test("fetches once and caches", async () => {
    stubFetch({
      "/patch-status.json": {
        json: {
          bundle: "assets/index-abc.js",
          scripts: [{ name: "diagnostics", applied: 1 }],
        },
      },
    });

    const first = await diag.collectStatus();
    const second = await diag.collectStatus();

    expect(first).toEqual({
      bundle: "assets/index-abc.js",
      scripts: [{ name: "diagnostics", applied: 1 }],
    });
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // cache-busted with the current time, and never served from cache
    expect(fetchMock.mock.calls[0][0]).toMatch(/^\/patch-status\.json\?t=\d+$/);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/patch-status.json?t="),
      {
        cache: "no-store",
      },
    );
  });

  test("degrades to an error row", async () => {
    stubFetch({ "/patch-status.json": { status: 404 } });
    expect(await diag.collectStatus()).toEqual({ err: "HTTP 404" });

    vi.resetModules();
    diag = await import("./diagnostics");
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await diag.collectStatus()).toEqual({ err: "Error: ECONNREFUSED" });
  });

  test("truncates a long error", async () => {
    fetchMock.mockRejectedValue(new Error("x".repeat(200)));
    const status = (await diag.collectStatus()) as { err: string };
    expect(status.err).toHaveLength(80);
  });
});

describe("collectBuildStamp", () => {
  test("trims, fetches once and caches", async () => {
    stubFetch({ "/build.txt": { text: "  abc123\n" } });

    const first = await diag.collectBuildStamp();
    const second = await diag.collectBuildStamp();

    expect(first).toBe("abc123");
    expect(second).toBe("abc123");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("degrades to an error row", async () => {
    stubFetch({ "/build.txt": { status: 500 } });
    expect(await diag.collectBuildStamp()).toBe("HTTP 500");
  });

  test("truncates a long error", async () => {
    vi.resetModules();
    diag = await import("./diagnostics");
    fetchMock.mockRejectedValue(new Error("x".repeat(200)));
    const stamp = await diag.collectBuildStamp();
    expect(stamp).toHaveLength(40);
  });
});

describe("collectCall", () => {
  test("degrades when no rtc helper is installed", () => {
    expect(diag.collectCall()).toEqual(emptyCall());
  });

  test("reads the call, the channel and the noise settings", () => {
    setGlobals({
      __stoatRtc: {
        state: () => "CONNECTED",
        channel: () => ({ name: "voice", id: "abc" }),
        room: () => ({
          remoteParticipants: { size: 2 },
          localParticipant: { identity: "@me:stoat.chat" },
        }),
      },
      __stoatVoiceSettings: {
        noiseSupression: "dfn",
        echoCancellation: true,
        autoGainControl: false,
      },
    });

    expect(diag.collectCall()).toEqual({
      state: "CONNECTED",
      channel: "voice",
      participants: 3,
      noise: "dfn",
      echo: true,
      agc: false,
      self: "@me:stoat.chat",
    });
  });

  test("falls back through the channel ids and counts no channel as null", () => {
    setGlobals({
      __stoatRtc: { channel: () => ({ id: "abc" }) },
    });
    expect(diag.collectCall().channel).toBe("abc");

    setGlobals({ __stoatRtc: { channel: () => ({ _id: "id-1" }) } });
    expect(diag.collectCall().channel).toBe("id-1");

    setGlobals({ __stoatRtc: { channel: () => ({}) } });
    expect(diag.collectCall().channel).toBe("?");
  });

  test("degrades when the helpers throw", () => {
    setGlobals({
      __stoatRtc: {
        state: () => {
          throw new Error("boom");
        },
        channel: () => {
          throw new Error("boom");
        },
        room: () => {
          throw new Error("boom");
        },
      },
    });
    expect(diag.collectCall()).toEqual({
      ...emptyCall(),
      echo: null,
      agc: null,
    });
  });
});

describe("collectAudio", () => {
  test("degrades when no audio helper is installed", () => {
    expect(diag.collectAudio()).toEqual({ audio: null, chain: null });
  });

  test("reads the audio stats and the chain status", () => {
    setGlobals({
      __stoatAudioStats: () => ({
        state: "running",
        sampleRate: 48000,
        baseLatency: 0.01,
        underrunEvents: 1,
        underrunDuration: 0.25,
      }),
      __stoatChainStatus: () => ({
        enabled: true,
        send: { lastReportAgoMs: 120 },
        playback: { lastReportAgoMs: 130 },
      }),
    });

    expect(diag.collectAudio()).toEqual({
      audio: {
        state: "running",
        sampleRate: 48000,
        baseLatency: 0.01,
        underrunEvents: 1,
        underrunDuration: 0.25,
      },
      chain: {
        enabled: true,
        send: { lastReportAgoMs: 120 },
        playback: { lastReportAgoMs: 130 },
      },
    });
  });

  test("keeps a throwing helper as an error row", () => {
    setGlobals({
      __stoatAudioStats: () => {
        throw new Error("no context");
      },
      __stoatChainStatus: () => {
        throw new Error("no chain");
      },
    });

    const { audio, chain } = diag.collectAudio();
    expect(audio).toEqual({ err: "Error: no context" });
    expect(chain).toEqual({ err: "Error: no chain" });
  });
});

describe("collectStreams", () => {
  test("degrades when no stats helper is installed", async () => {
    expect(await diag.collectStreams()).toEqual([]);
  });

  test("awaits a promise helper, and keeps only an array", async () => {
    setGlobals({ __stoatStats: () => Promise.resolve([row()]) });
    expect(await diag.collectStreams()).toEqual([row()]);

    setGlobals({ __stoatStats: () => [row({ kbps: 12 })] });
    expect(await diag.collectStreams()).toEqual([row({ kbps: 12 })]);
  });

  test("degrades when the helper throws", async () => {
    setGlobals({
      __stoatStats: () => {
        throw new Error("boom");
      },
    });
    expect(await diag.collectStreams()).toEqual([]);
  });

  test("degrades when the promise rejects", async () => {
    setGlobals({ __stoatStats: () => Promise.reject(new Error("boom")) });
    expect(await diag.collectStreams()).toEqual([]);
  });
});

describe("buildDiagnosticsReport", () => {
  test("writes the header, the app, the bundle, the stamp and the full user agent", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          status: { bundle: "assets/index-abc.js" },
          stamp: "abc123",
        }),
      )
      .split("\n");

    expect(lines[0]).toBe("Stoat diagnostics — 2026-12-24T10:11:12.000Z");
    expect(lines[1]).toBe("app: browser (no native bridge)");
    expect(lines[2]).toBe("bundle: assets/index-abc.js  build: abc123");
    expect(lines[3]).toBe(`ua: ${UA}`);
  });

  test("falls back to ? without a status and a stamp", () => {
    const lines = diag.buildDiagnosticsReport(snapshot()).split("\n");
    expect(lines[2]).toBe("bundle: ?  build: ?");
  });

  test("lists the missing patches, or every applied one", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          status: {
            missing: [
              { script: "patch-stats.js", what: "window.__stoatStats missing" },
              { script: "patch-noise.js", what: "__stoatChainStatus missing" },
            ],
          },
        }),
      )
      .split("\n");
    expect(lines[4]).toBe(
      "MISSING: patch-stats.js (window.__stoatStats missing); patch-noise.js (__stoatChainStatus missing)",
    );

    const applied = diag
      .buildDiagnosticsReport(
        snapshot({
          status: {
            scripts: [
              { name: "diagnostics", applied: 1 },
              { name: "stats", applied: 3 },
            ],
          },
        }),
      )
      .split("\n");
    expect(applied[4]).toBe(
      "customizations: all applied — diagnostics=1 stats=3",
    );
  });

  test("writes the call line", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          call: {
            ...emptyCall(),
            state: "CONNECTED",
            channel: "voice",
            participants: 3,
            noise: "dfn",
          },
        }),
      )
      .split("\n");
    expect(lines[5]).toBe(
      "call: CONNECTED  channel: voice  participants: 3  noise: dfn",
    );
  });

  test("writes dashes for an empty call", () => {
    const lines = diag.buildDiagnosticsReport(snapshot()).split("\n");
    expect(lines[5]).toBe("call: none  channel: -  participants: -  noise: -");
  });

  test("writes the audio and limiter lines", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          audio: {
            audio: {
              state: "running",
              sampleRate: 48000,
              underrunEvents: 2,
              underrunDuration: 0.25,
            },
            chain: { enabled: true },
          },
        }),
      )
      .split("\n");
    expect(lines[6]).toBe("audio: running 48000Hz underruns 2/0.250s");
    expect(lines[7]).toBe(
      "limiters: mic enabled, no reports yet, playback enabled, no reports yet",
    );
  });

  test("writes the limiter line with freshness and counters", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          audio: {
            audio: null,
            chain: {
              enabled: true,
              send: { lastReportAgoMs: 120, overs: 3, nan: 1 },
              playback: { lastReportAgoMs: 61_330_152 },
            },
          },
        }),
      )
      .split("\n");
    expect(lines[6]).toBe(
      "limiters: mic engaged, last report 120 ms ago, overs 3, nan 1, playback idle (stale, last report 17.0 h ago)",
    );
  });

  test("omits the audio and limiter lines without them", () => {
    const lines = diag.buildDiagnosticsReport(snapshot()).split("\n");
    expect(lines[6]).toBeUndefined();
  });

  test("writes one stream line per row", () => {
    const lines = diag
      .buildDiagnosticsReport(
        snapshot({
          streams: [
            row({
              dir: "in",
              kind: "video",
              kbps: 1200,
              fps: 30,
              res: "1920x1080",
              loss: 0,
              freeze: 1,
            }),
            row({ dir: "out", kind: "audio", kbps: 96 }),
          ],
        }),
      )
      .split("\n");
    expect(lines[6]).toBe(
      "stream: in video 1200kbps 30fps 1920x1080 loss 0 freeze 1",
    );
    // `filter(Boolean)` keeps the labelled-but-empty counters, so a row without
    // loss/freeze still reports them, with their trailing spaces
    expect(lines[7]).toBe("stream: out audio 96kbps loss  freeze ");
  });
});

describe("the panel", () => {
  test("Ctrl+Shift+D opens it", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();

    const root = panelRoot();
    expect(root).not.toBeNull();
    expect(root?.getAttribute("role")).toBe("dialog");
    expect(root?.getAttribute("aria-modal")).toBe("true");
    expect(root?.getAttribute("aria-label")).toBe("Diagnostics");
    expect(root?.tabIndex).toBe(-1);
    expect(root?.style.position).toBe("fixed");
    expect(root?.style.zIndex).toBe("2147482999");
    expect(root?.querySelector("#sd-when")).not.toBeNull();
    expect(root?.querySelector("#sd-x")).not.toBeNull();
    expect(root?.querySelector("#sd-body")).not.toBeNull();
    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copy report");
    expect(doc.getElementById("sd-refresh")?.textContent).toBe("Refresh");
  });

  test("the launcher and the public handle open and close it", async () => {
    stubFetch();
    install();

    click(launcherButton()!);
    await settle();
    expect(panelRoot()).not.toBeNull();

    click(doc.getElementById("sd-x")!);
    expect(panelRoot()).toBeNull();

    win.__stoatDiag?.open();
    expect(panelRoot()).not.toBeNull();
    win.__stoatDiag?.close();
    expect(panelRoot()).toBeNull();

    win.__stoatDiag?.toggle();
    expect(panelRoot()).not.toBeNull();
    win.__stoatDiag?.toggle();
    expect(panelRoot()).toBeNull();
  });

  test("a click on the backdrop closes it, a click inside does not", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();

    click(panelRoot()!.firstElementChild!);
    expect(panelRoot()).not.toBeNull();

    click(panelRoot()!);
    expect(panelRoot()).toBeNull();
  });

  test("renders every section", async () => {
    stubFetch({
      "/patch-status.json": {
        json: {
          bundle: "assets/index-abc.js",
          scripts: [{ name: "diagnostics", applied: 1 }],
          missing: [],
        },
      },
      "/build.txt": { text: "abc123\n" },
    });
    setGlobals({
      __stoatRtc: {
        state: () => "CONNECTED",
        channel: () => ({ name: "voice" }),
        room: () => ({
          remoteParticipants: { size: 2 },
          localParticipant: { identity: "@me:stoat.chat" },
        }),
      },
      __stoatVoiceSettings: {
        noiseSupression: "dfn",
        echoCancellation: true,
        autoGainControl: false,
      },
      __stoatAudioStats: () => ({
        state: "running",
        sampleRate: 48000,
        baseLatency: 0.01,
        underrunEvents: 1,
        underrunDuration: 0.25,
      }),
      __stoatChainStatus: () => ({
        enabled: true,
        send: { lastReportAgoMs: 120 },
        playback: { lastReportAgoMs: 130 },
      }),
      __stoatStats: () => [
        row({
          kind: "video",
          kbps: 1200,
          fps: 30,
          res: "1920x1080",
          loss: 0,
          freeze: 1,
        }),
      ],
    });

    install();
    toggleOpen();
    await settle();

    expect([...doc.querySelectorAll("h4")].map((h) => h.textContent)).toEqual([
      "Build",
      "Customizations",
      "Call",
      "Audio",
      "Streams",
    ]);

    expect(rowsOf("Build")).toEqual([
      ["app", "browser (no native bridge)"],
      ["bundle", "assets/index-abc.js"],
      ["build stamp", "abc123"],
      ["user agent", UA.replace(/^Mozilla\/5\.0\s*/, "").slice(0, 110)],
    ]);
    const customizations = rowsOf("Customizations");
    expect(customizations[0]).toEqual(["status", "all applied"]);
    // the applied line is a bare div, not a key/value row
    expect(customizations[1]).toEqual(["", ""]);
    expect(sectionBox("Customizations").lastElementChild?.textContent).toBe(
      "diagnostics=1",
    );
    expect(rowsOf("Call")).toEqual([
      ["state", "CONNECTED"],
      ["channel", "voice"],
      ["participants", "3"],
      ["noise", "dfn + echo cancellation"],
      ["identity", "@me:stoat.chat"],
    ]);
    expect(rowsOf("Audio")).toEqual([
      ["context", "running"],
      ["sample rate", "48000 Hz"],
      ["base latency", "10 ms"],
      ["underruns", "1 (0.250 s)"],
      ["mic limiter", "engaged, last report 120 ms ago"],
      ["playback limiter", "engaged, last report 130 ms ago"],
    ]);

    const table = sectionBox("Streams").querySelector("table");
    expect(
      [...table!.querySelectorAll("th")].map((th) => th.textContent),
    ).toEqual(["dir", "kind", "kbps", "fps", "res", "loss", "freeze"]);
    expect(
      [...table!.querySelectorAll("tr")]
        .slice(1)
        .map((tr) =>
          [...tr.querySelectorAll("td")].map((td) => td.textContent),
        ),
    ).toEqual([["in", "video", "1200", "30", "1920x1080", "0", "1"]]);
    expect(doc.getElementById("sd-when")?.textContent).toMatch(/\d/);
  });

  test("marks a missing patch and a failed stamp", async () => {
    stubFetch({
      "/patch-status.json": {
        json: {
          bundle: "assets/index-abc.js",
          missing: [{ script: "patch-stats.js", what: "no __stoatStats" }],
        },
      },
      "/build.txt": { text: "HTTP 500" },
    });
    install();
    toggleOpen();
    await settle();

    const rows = rowsOf("Customizations");
    expect(rows[0]).toEqual(["status", "1 missing"]);
    expect(rows[1]).toEqual(["patch-stats.js", "no __stoatStats"]);

    const build = rowsOf("Build");
    const stamp = build.find(([key]) => key === "build stamp");
    expect(stamp?.[1]).toBe("HTTP 500");
    expect(
      sectionBox("Build").querySelector("span[style*='color']"),
    ).not.toBeNull();
  });

  test("says so without a call audio context", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();

    expect(rowsOf("Audio")).toEqual([
      ["context", "no call audio context (join a call)"],
    ]);
    expect(sectionText("Streams")).toBe("no data");
  });

  test("refreshes every 3 s while open and stops on close", async () => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const clearInterval = vi.spyOn(globalThis, "clearInterval");
    stubFetch();
    install();
    toggleOpen();
    await settle();

    const renderCall = setInterval.mock.calls.find(([, ms]) => ms === 3000);
    expect(renderCall).toBeDefined();
    const renderId = setInterval.mock.results[1].value;

    // still ticking
    vi.advanceTimersByTime(3000);
    await settle();
    expect(vi.getTimerCount()).toBe(2);

    press("Escape");
    expect(clearInterval).toHaveBeenCalledWith(renderId);
    expect(vi.getTimerCount()).toBe(1);
  });

  test("moves focus into the dialog and back out", async () => {
    stubFetch();
    install();

    const composer = doc.createElement("div");
    composer.tabIndex = 0;
    composer.textContent = "half written message";
    doc.body.append(composer);
    composer.focus();

    toggleOpen();
    await settle();
    expect(panelRoot()!.contains(doc.activeElement)).toBe(true);

    press("Escape");
    expect(doc.activeElement).toBe(composer);
    expect(composer.textContent).toBe("half written message");
  });

  test("Escape closes without reaching an app-level listener", async () => {
    let appEsc = 0;
    doc.addEventListener("keydown", () => {
      appEsc++;
    });
    stubFetch();
    install();
    toggleOpen();
    await settle();

    const event = new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    doc.body.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(panelRoot()).toBeNull();
    expect(appEsc).toBe(0);
  });

  test("keeps the Tab focus inside the dialog", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();

    const close = doc.getElementById("sd-x")!;
    const refresh = doc.getElementById("sd-refresh")!;

    refresh.focus();
    press("Tab");
    expect(doc.activeElement).toBe(close);

    close.focus();
    press("Tab", { shiftKey: true });
    expect(doc.activeElement).toBe(refresh);
  });

  test("reports the full user agent while the panel truncates it", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();

    expect(rowsOf("Build")[3][1]).toHaveLength(110);

    click(doc.getElementById("sd-copy")!);
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain(`ua: ${UA}`);
  });
});

describe("streams from an async helper", () => {
  test("the panel renders the rows the promise resolves to", async () => {
    stubFetch();
    setGlobals({ __stoatStats: () => Promise.resolve([row({ kbps: 96 })]) });
    install();
    toggleOpen();
    await settle();

    const table = sectionBox("Streams").querySelector("table");
    expect(table).not.toBeNull();
    expect(
      [...table!.querySelectorAll("tr")]
        .slice(1)
        .map((tr) =>
          [...tr.querySelectorAll("td")].map((td) => td.textContent),
        ),
    ).toEqual([["in", "audio", "96", "", "", "", ""]]);
  });

  test("the copy button reports the rows", async () => {
    stubFetch();
    setGlobals({ __stoatStats: () => Promise.resolve([row()]) });
    install();
    toggleOpen();
    await settle();

    click(doc.getElementById("sd-copy")!);
    await settle();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain("stream: in audio 96kbps");
  });

  test("the public handle reports the rows", async () => {
    stubFetch();
    setGlobals({ __stoatStats: () => Promise.resolve([row()]) });
    install();

    const report = await win.__stoatDiag?.report();
    expect(report).toContain("stream: in audio 96kbps loss  freeze ");
  });
});

describe("limiter status", () => {
  /** The value of a key/value row, by key */
  const pair = (rows: [string, string][], key: string): string | undefined =>
    rows.find(([k]) => k === key)?.[1];

  /** Open the panel with a chain status, and read the Audio rows */
  const audioRows = async (
    chain: Record<string, unknown>,
  ): Promise<[string, string][]> => {
    stubFetch();
    setGlobals({ __stoatChainStatus: () => chain });
    install();
    toggleOpen();
    await settle();
    return rowsOf("Audio");
  };

  test("reads off from the switch", async () => {
    const rows = await audioRows({ enabled: false });
    expect(pair(rows, "mic limiter")).toBe("off");
    expect(pair(rows, "playback limiter")).toBe("off");
  });

  test("reads no reports yet from a null age", async () => {
    const rows = await audioRows({
      enabled: true,
      send: { lastReportAgoMs: null },
      playback: { lastReportAgoMs: null },
    });
    expect(pair(rows, "mic limiter")).toBe("enabled, no reports yet");
    expect(pair(rows, "playback limiter")).toBe("enabled, no reports yet");
  });

  test("reads engaged with the worklet counters, red-flagged", async () => {
    const rows = await audioRows({
      enabled: true,
      send: { lastReportAgoMs: 120, overs: 3, nan: 1 },
      playback: { lastReportAgoMs: 130 },
    });
    expect(pair(rows, "mic limiter")).toBe(
      "engaged, last report 120 ms ago, overs 3, nan 1",
    );
    expect(pair(rows, "playback limiter")).toBe(
      "engaged, last report 130 ms ago",
    );

    // the counters flag the row red; the row without them stays plain
    const line = [...sectionBox("Audio").children].find(
      (l) => l.querySelector("span")?.textContent === "mic limiter",
    );
    expect(line?.querySelectorAll("span")[1]?.getAttribute("style")).toContain(
      "--md-sys-color-error",
    );
    const plain = [...sectionBox("Audio").children].find(
      (l) => l.querySelector("span")?.textContent === "playback limiter",
    );
    expect(
      plain?.querySelectorAll("span")[1]?.getAttribute("style"),
    ).not.toContain("--md-sys-color-error");
  });

  test("reads idle and stale when the last report is old", async () => {
    const rows = await audioRows({
      enabled: true,
      send: { lastReportAgoMs: 61_330_152 },
      playback: { lastReportAgoMs: 90_000 },
    });
    expect(pair(rows, "mic limiter")).toBe(
      "idle (stale, last report 17.0 h ago)",
    );
    expect(pair(rows, "playback limiter")).toBe(
      "idle (stale, last report 1.5 m ago)",
    );
  });
});

describe("the copy button", () => {
  const copyClick = async (): Promise<void> => {
    click(doc.getElementById("sd-copy")!);
    await settle();
  };

  test("copies the report and confirms", async () => {
    stubFetch({
      "/patch-status.json": {
        json: { scripts: [{ name: "diagnostics", applied: 1 }] },
      },
      "/build.txt": { text: "abc123" },
    });
    setGlobals({
      __stoatRtc: {
        state: () => "CONNECTED",
        channel: () => ({ name: "voice" }),
      },
    });
    install();
    toggleOpen();
    await settle();

    await copyClick();

    const report = writeText.mock.calls[0][0] as string;
    expect(report).toMatch(/^Stoat diagnostics — \d{4}-\d{2}-\d{2}T/);
    expect(report).toContain("call: CONNECTED  channel: voice");
    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copied");
  });

  test("resets the label after 1.5 s", async () => {
    stubFetch();
    install();
    toggleOpen();
    await settle();
    await copyClick();
    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copied");

    await vi.advanceTimersByTime(1500);
    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copy report");
  });

  test("falls back to execCommand", async () => {
    const execCommand = vi.fn().mockReturnValue(true);
    doc.execCommand = execCommand;
    writeText.mockRejectedValue(new Error("no clipboard"));
    stubFetch();
    install();
    toggleOpen();
    await settle();

    await copyClick();

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copied");
    expect(doc.querySelector("textarea")).toBeNull();
  });

  test("reports a failure", async () => {
    doc.execCommand = vi.fn().mockImplementation(() => {
      throw new Error("no execCommand");
    });
    writeText.mockRejectedValue(new Error("no clipboard"));
    stubFetch();
    install();
    toggleOpen();
    await settle();

    await copyClick();

    expect(doc.getElementById("sd-copy")?.textContent).toBe("Copy failed");
    expect(doc.querySelector("textarea")).toBeNull();
  });
});
