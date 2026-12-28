/**
 * @vitest-environment jsdom
 *
 * The foundation installer over injected globals, an injected document, timers,
 * href, stamp and build id: the forty-four globals it publishes and the module
 * handles it hands back, the guard that leaves a first installer alone, the boot
 * entry, the build stamp landing after it and the embedded build id winning over
 * the resolved one, the 4 s boot upload, the stale service-worker check's single
 * read at install and its one reload, what `dispose()` unwinds, that the published
 * `__voiceAdmin` authenticates off the browser's `localStorage.auth`, and the
 * import-time self-install `index.tsx` relies on.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatStaleSwRequestInit } from "./stoatStaleSw";
import type {
  StoatVoiceAdminDeps,
  StoatVoiceAdminInstaller,
} from "./stoatVoiceAdmin";
import { createStoatVoiceAdminInstaller } from "./stoatVoiceAdmin";
import type { StoatVoiceAdminRequestInit } from "./stoatVoiceAdminCore";
import type {
  StoatSidebarFlags,
  StoatTraceEntry,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminUi,
  StoatWatchView,
} from "./stoatVoiceAdminGlobals";
import type { StoatTraceRequestInit } from "./stoatVoiceTrace";

/** The posted upload */
interface Posted {
  url: string;
  init: StoatTraceRequestInit;
}

/** The request the published `__voiceAdmin` posts */
interface AdminPosted {
  url: string;
  init: StoatVoiceAdminRequestInit;
}

/** The read the stale service-worker check makes */
interface StaleRequested {
  url: string;
  init: StoatStaleSwRequestInit;
}

/** The epoch-scale clock the stale check runs against */
const STALE_NOW = 1_700_000_000_000;

/** The payload the boot upload posts */
interface PostedPayload {
  reason: string;
  build: string | null;
  call: { channel: string; deafen: boolean; mic: boolean };
  entries: StoatTraceEntry[];
}

/** The forty-four globals the installer publishes */
const PUBLISHED = [
  "__stoatTrace",
  "__stoatTraceUpload",
  "__stoatVoiceTrace",
  "__stoatVoiceTraceDump",
  "__stoatVoiceTraceClear",
  "__voiceAdmin",
  "__stoatRejoinPillHide",
  "__stoatMicBusy",
  "__stoatMicMark",
  "__stoatCanPublish",
  "__stoatSound",
  "__stoatJoinSound",
  "__stoatWatch",
  "__stoatAfkChannel",
  "__stoatAfkWatch",
  "__stoatAfkTarget",
  "__stoatServerMuted",
  "__stoatServerMutedByServer",
  "__stoatServerDeafened",
  "__stoatServerDeafenedByServer",
  "__stoatIsServerMuted",
  "__stoatIsServerDeafened",
  "__stoatServerMuteRefresh",
  "__stoatServerDeafenRefresh",
  "__stoatServerFlagSync",
  "__stoatServerFlag",
  "__stoatSelfFlag",
  "__stoatServerId",
  "__stoatSelfId",
  "__stoatSidebarFlags",
  "__stoatRosterResync",
  "__stoatMoved",
  "__stoatToast",
  "__stoatReportActivity",
  "__stoatAfk",
  "__stoatReportDeafen",
  "__stoatCallLockRelease",
  "__stoatStampRejoin",
  "__stoatCancelReconnect",
  "__stoatConnectWithRetry",
  "__stoatShareResumeClear",
  "__stoatShareRemember",
  "__stoatOnVoiceConnected",
  "__voiceAdminUI",
] as const;

/** A key/value store that remembers what it was given */
const store = (): StoatVoiceAdminStorage => {
  let value: string | null = null;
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

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  posted: Posted[];
  /** Every read the stale service-worker check made */
  stale: StaleRequested[];
  installer: StoatVoiceAdminInstaller;
  /** Build another installer over the same globals */
  build: (overrides?: StoatVoiceAdminDeps) => StoatVoiceAdminInstaller;
  advance: (ms: number) => void;
}

/** An installer over injected globals, a null document, fake timers */
const createHarness = (): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  const posted: Posted[] = [];
  const stale: StaleRequested[] = [];

  vi.useFakeTimers();

  const build = (
    overrides: StoatVoiceAdminDeps = {},
  ): StoatVoiceAdminInstaller =>
    createStoatVoiceAdminInstaller({
      globals: () => globals,
      document: null,
      timers: {
        timeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => clearTimeout(handle),
        interval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle),
      },
      href: () => "https://stoat.chat/app",
      stamp: () => Promise.resolve("stamp"),
      buildId: () => "",
      staleSw: {
        fetch: (url, init) => {
          stale.push({ url, init });
          return Promise.resolve({
            ok: true,
            text: () => Promise.resolve(""),
          });
        },
        session: store(),
        location: { reload: () => undefined },
        now: () => STALE_NOW,
        log: () => undefined,
      },
      trace: {
        session: store(),
        local: store(),
        fetch: (url, init) => {
          posted.push({ url, init });
          return Promise.resolve({ ok: true });
        },
        now: () => 1000,
      },
      ...overrides,
    });

  return {
    globals,
    posted,
    stale,
    installer: build(),
    build,
    advance: (ms: number) => {
      vi.advanceTimersByTime(ms);
    },
  };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the installer", () => {
  test("install() publishes the forty-four globals and hands the modules back", () => {
    const { globals, installer } = createHarness();

    expect(installer.install()).toBe(true);

    expect(PUBLISHED).toHaveLength(44);
    for (const name of PUBLISHED) {
      expect(globals[name]).toBeDefined();
    }
    expect(installer.trace()?.push).toBe(globals.__stoatTrace);
    expect(installer.pill()).not.toBeNull();
    expect(installer.gate()).not.toBeNull();
    expect(installer.watch()).not.toBeNull();
    expect(installer.afk()).not.toBeNull();
    expect(installer.flags()).not.toBeNull();
    expect(installer.sidebarFlags()).not.toBeNull();
    expect(installer.sidebarFlags()?.flags).toBe(globals.__stoatSidebarFlags);
    expect(installer.republish()).not.toBeNull();
    expect(installer.resync()).not.toBeNull();
    expect(installer.toast()).not.toBeNull();
    expect(installer.activity()).not.toBeNull();
    expect(installer.markers()).not.toBeNull();
    expect(installer.callLock()).not.toBeNull();
    expect(installer.ladder()).not.toBeNull();
    expect(installer.ghost()).not.toBeNull();
    expect(installer.shareResume()).not.toBeNull();
    expect(installer.staleSw()).not.toBeNull();
    expect(installer.ui()).not.toBeNull();
    expect(installer.drag()).not.toBeNull();
    expect(installer.admin()).not.toBeNull();
    expect(installer.afk()?.watch).toBe(globals.__stoatAfkWatch);
    expect(installer.flags()?.isServerMuted).toBe(globals.__stoatIsServerMuted);
    expect(installer.resync()?.resync).toBe(globals.__stoatRosterResync);
    expect(installer.toast()?.moved).toBe(globals.__stoatMoved);
    expect(installer.toast()?.toast).toBe(globals.__stoatToast);
    expect(installer.activity()?.report).toBe(globals.__stoatReportActivity);
    expect(installer.activity()?.afk).toBe(globals.__stoatAfk);
    expect(installer.activity()?.reportDeafen).toBe(
      globals.__stoatReportDeafen,
    );
    expect(installer.callLock()?.release).toBe(globals.__stoatCallLockRelease);
    expect(installer.markers()?.stampRejoin).toBe(globals.__stoatStampRejoin);
    expect(installer.ladder()?.cancel).toBe(globals.__stoatCancelReconnect);
    expect(installer.ladder()?.withRetry).toBe(globals.__stoatConnectWithRetry);
    expect(installer.shareResume()?.clearWithHint).toBe(
      globals.__stoatShareResumeClear,
    );
    expect(installer.shareResume()?.remember).toBe(
      globals.__stoatShareRemember,
    );
    expect(installer.shareResume()?.onVoiceConnected).toBe(
      globals.__stoatOnVoiceConnected,
    );
    expect(installer.ui()?.view).toBe(globals.__voiceAdminUI);
  });

  test("a second installer leaves the first one alone", () => {
    const { globals, build } = createHarness();
    const first = build();
    first.install();

    const second = build();

    expect(second.install()).toBe(false);
    expect(globals.__stoatTrace).toBe(first.trace()?.push);
    expect(second.trace()).toBeNull();
  });

  test("the boot entry carries the href and no build stamp yet", async () => {
    const { globals, installer } = createHarness();
    installer.install();
    await Promise.resolve();
    await Promise.resolve();

    expect(globals.__stoatVT).toEqual([
      {
        t: 1000,
        iso: new Date(1000).toISOString(),
        kind: "boot",
        build: null,
        href: "https://stoat.chat/app",
      },
    ]);
  });

  test("the build stamp lands in the snapshot after it resolves", async () => {
    const { globals, installer } = createHarness();
    installer.install();

    expect(globals.__stoatVoiceTrace?.().build).toBeNull();
    await Promise.resolve();
    await Promise.resolve();

    expect(globals.__stoatVoiceTrace?.().build).toBe("stamp");
  });

  test("a stamp that rejects is survived", async () => {
    const { globals, build } = createHarness();
    const installer = build({ stamp: () => Promise.reject(new Error("nope")) });

    expect(installer.install()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(globals.__stoatVoiceTrace?.().build).toBeNull();
  });

  test("the embedded build id wins over the resolved stamp", async () => {
    const { globals, build } = createHarness();
    const installer = build({ buildId: () => "embedded" });
    installer.install();
    await Promise.resolve();
    await Promise.resolve();

    expect(globals.__stoatVoiceTrace?.().build).toBe("embedded");
  });

  test("install() reads the served build id once", async () => {
    const { build, stale } = createHarness();
    const installer = build();
    installer.install();
    await Promise.resolve();
    await Promise.resolve();

    expect(stale).toEqual([
      { url: `/build.txt?t=${STALE_NOW}`, init: { cache: "no-store" } },
    ]);
  });

  test("the check reloads once when the served id differs", async () => {
    let reloads = 0;
    const { build, stale } = createHarness();
    const installer = build({
      staleSw: {
        fetch: (url, init) => {
          stale.push({ url, init });
          return Promise.resolve({
            ok: true,
            text: () => Promise.resolve("other"),
          });
        },
        session: store(),
        location: {
          reload: () => {
            reloads += 1;
          },
        },
        now: () => STALE_NOW,
        log: () => undefined,
        currentId: () => "embedded",
      },
    });
    installer.install();
    await Promise.resolve();
    await Promise.resolve();

    expect(stale).toEqual([
      { url: `/build.txt?t=${STALE_NOW}`, init: { cache: "no-store" } },
    ]);
    expect(reloads).toBe(1);
  });

  test("the boot upload posts the ring once the timer fires", () => {
    const { globals, installer, posted, advance } = createHarness();
    installer.install();
    globals.__stoatRtc = { channel: () => ({ id: "ch1" }) };

    advance(3999);
    expect(posted).toHaveLength(0);

    advance(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe("/voice-admin/client-trace");
    expect(posted[0]?.init.method).toBe("POST");
    expect(posted[0]?.init.headers["Content-Type"]).toBe("application/json");
    expect(posted[0]?.init.headers["X-Session-Token"]).toBe("");

    const payload = JSON.parse(posted[0]?.init.body ?? "{}") as PostedPayload;
    expect(payload.reason).toBe("boot");
    expect(payload.build).toBeNull();
    expect(payload.call).toEqual({
      channel: "ch1",
      deafen: false,
      mic: false,
    });
    expect(payload.entries.map((entry) => entry.kind)).toEqual(["boot"]);
  });

  test("dispose() unwinds the modules and the globals it published", () => {
    const { globals, installer, posted, advance } = createHarness();
    installer.install();
    globals.__stoatRtc = { channel: () => ({ id: "ch1" }) };

    installer.dispose();

    expect(globals.__stoatTrace).toBeUndefined();
    expect(globals.__stoatTraceUpload).toBeUndefined();
    expect(globals.__stoatVoiceTrace).toBeUndefined();
    expect(globals.__stoatVoiceTraceDump).toBeUndefined();
    expect(globals.__stoatVoiceTraceClear).toBeUndefined();
    expect(globals.__voiceAdmin).toBeUndefined();
    expect(globals.__stoatRejoinPillHide).toBeUndefined();
    expect(globals.__stoatMicBusy).toBeUndefined();
    expect(globals.__stoatMicMark).toBeUndefined();
    expect(globals.__stoatCanPublish).toBeUndefined();
    expect(globals.__stoatSound).toBeUndefined();
    expect(globals.__stoatJoinSound).toBeUndefined();
    expect(globals.__stoatWatch).toBeUndefined();
    expect(globals.__stoatAfkChannel).toBeUndefined();
    expect(globals.__stoatAfkWatch).toBeUndefined();
    expect(globals.__stoatAfkTarget).toBeUndefined();
    expect(globals.__stoatServerMuted).toBeUndefined();
    expect(globals.__stoatServerMutedByServer).toBeUndefined();
    expect(globals.__stoatServerDeafened).toBeUndefined();
    expect(globals.__stoatServerDeafenedByServer).toBeUndefined();
    expect(globals.__stoatIsServerMuted).toBeUndefined();
    expect(globals.__stoatIsServerDeafened).toBeUndefined();
    expect(globals.__stoatServerMuteRefresh).toBeUndefined();
    expect(globals.__stoatServerDeafenRefresh).toBeUndefined();
    expect(globals.__stoatServerFlagSync).toBeUndefined();
    expect(globals.__stoatServerFlag).toBeUndefined();
    expect(globals.__stoatSelfFlag).toBeUndefined();
    expect(globals.__stoatServerId).toBeUndefined();
    expect(globals.__stoatSelfId).toBeUndefined();
    expect(globals.__stoatSidebarFlags).toBeUndefined();
    expect(globals.__stoatRosterResync).toBeUndefined();
    expect(globals.__stoatMoved).toBeUndefined();
    expect(globals.__stoatToast).toBeUndefined();
    expect(globals.__stoatReportActivity).toBeUndefined();
    expect(globals.__stoatAfk).toBeUndefined();
    expect(globals.__stoatReportDeafen).toBeUndefined();
    expect(globals.__stoatCallLockRelease).toBeUndefined();
    expect(globals.__stoatStampRejoin).toBeUndefined();
    expect(globals.__stoatCancelReconnect).toBeUndefined();
    expect(globals.__stoatConnectWithRetry).toBeUndefined();
    expect(globals.__stoatShareResumeClear).toBeUndefined();
    expect(globals.__stoatShareRemember).toBeUndefined();
    expect(globals.__stoatOnVoiceConnected).toBeUndefined();
    expect(globals.__voiceAdminUI).toBeUndefined();
    expect(installer.trace()).toBeNull();
    expect(installer.pill()).toBeNull();
    expect(installer.gate()).toBeNull();
    expect(installer.watch()).toBeNull();
    expect(installer.afk()).toBeNull();
    expect(installer.flags()).toBeNull();
    expect(installer.sidebarFlags()).toBeNull();
    expect(installer.republish()).toBeNull();
    expect(installer.resync()).toBeNull();
    expect(installer.toast()).toBeNull();
    expect(installer.activity()).toBeNull();
    expect(installer.markers()).toBeNull();
    expect(installer.callLock()).toBeNull();
    expect(installer.ladder()).toBeNull();
    expect(installer.ghost()).toBeNull();
    expect(installer.shareResume()).toBeNull();
    expect(installer.staleSw()).toBeNull();
    expect(installer.ui()).toBeNull();
    expect(installer.drag()).toBeNull();
    expect(installer.admin()).toBeNull();

    advance(4000);
    expect(posted).toHaveLength(0);
  });

  test("__stoatAfkChannel is unwound against the channel the module holds now", async () => {
    const { globals, build } = createHarness();
    const installer = build({
      afk: { call: () => Promise.resolve({ channel: "afk" }) },
    });
    installer.install();
    const afk = installer.afk();

    await afk?.watch();
    expect(globals.__stoatAfkChannel).toBe("afk");

    installer.dispose();

    expect(globals.__stoatAfkChannel).toBeUndefined();
  });

  test("a global someone else published survives the disposal", () => {
    const { globals, installer } = createHarness();
    installer.install();
    const foreign: (value: boolean) => boolean = () => true;
    globals.__stoatMicMark = foreign;
    const foreignWatch: StoatWatchView = {
      enabled: true,
      pins: new Set<string>(),
      _room: null,
      ok: () => true,
      setEnabled: () => true,
      info: () => ({}),
      desired: () => true,
      bind: () => undefined,
      shareOf: () => null,
      watchingUser: () => false,
      audioWanted: () => true,
      forgetDisabled: () => undefined,
      shareBySid: () => null,
      watch: () => undefined,
      unwatch: () => undefined,
      stopFor: () => false,
      closeMenu: () => undefined,
      openMenu: () => undefined,
      shareTile: () => null,
      decorate: () => undefined,
      guardPub: () => undefined,
      sweep: () => undefined,
      tick: () => undefined,
    };
    globals.__stoatWatch = foreignWatch;
    const foreignUi: StoatVoiceAdminUi = { notice: () => undefined };
    globals.__voiceAdminUI = foreignUi;
    const foreignFlags: (userId: string) => StoatSidebarFlags = () => ({
      camera: true,
      screenshare: true,
    });
    globals.__stoatSidebarFlags = foreignFlags;

    installer.dispose();

    expect(globals.__stoatMicMark).toBe(foreign);
    expect(globals.__stoatSound).toBeUndefined();
    expect(globals.__stoatWatch).toBe(foreignWatch);
    expect(globals.__voiceAdminUI).toBe(foreignUi);
    expect(globals.__stoatSidebarFlags).toBe(foreignFlags);
  });

  test("the published __voiceAdmin posts the browser's session token", async () => {
    const posted: AdminPosted[] = [];
    localStorage.setItem("auth", JSON.stringify({ session: { token: "tok" } }));
    vi.stubGlobal("fetch", (url: string, init: StoatVoiceAdminRequestInit) => {
      posted.push({ url, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
      });
    });

    const { globals, installer } = createHarness();
    installer.install();

    const api = globals.__voiceAdmin;
    expect(api).toBeDefined();
    await api?.state();

    // the flags mirror posts its own `GET /server-deafen` as it is built
    const state = posted.find((one) => one.url === "/voice-admin/state");
    expect(state?.init.method).toBe("GET");
    expect(state?.init.headers["X-Session-Token"]).toBe("tok");
  });
});

describe("the import-time install", () => {
  test("importing the module publishes the globals on window", async () => {
    const g = window as unknown as StoatVoiceAdminGlobals;
    vi.useFakeTimers();
    vi.resetModules();
    await import("./stoatVoiceAdmin");

    expect(typeof g.__stoatTrace).toBe("function");
    expect(typeof g.__stoatVoiceTraceDump).toBe("function");
    expect(g.__voiceAdmin).not.toBeNull();
    expect(typeof g.__stoatSound).toBe("function");
    expect(typeof g.__stoatSidebarFlags).toBe("function");
    expect(typeof g.__voiceAdminUI?.notice).toBe("function");
  });

  test("a second import on the same window is a no-op", async () => {
    const g = window as unknown as StoatVoiceAdminGlobals;
    const first = g.__stoatTrace;
    vi.resetModules();
    await import("./stoatVoiceAdmin");

    expect(g.__stoatTrace).toBe(first);
  });
});
