/**
 * @vitest-environment jsdom
 *
 * The server mute and deafen mirrors and the icons they paint against injected
 * globals, local storage, GET, timers and document: the union and the per-server
 * map the two mirrors fill, the identity the map keeps, a failed GET keeping the
 * previous mirror, the predicates' per-server precedence, the server id's four
 * spellings and its route fallback, the local identity out of `localStorage.auth`,
 * `serverFlag()` / `selfFlag()`, and the renderer's row climb, its injected and
 * stock icons, the `#floating` skip, the self-muted icon in the normal colour and
 * the call bar's mic and headset.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatServerFlags } from "./stoatServerFlags";
import { createStoatServerFlags } from "./stoatServerFlags";
import type { StoatVoiceAdminCall } from "./stoatVoiceAdminCore";
import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";

/** The two endpoints the mirrors read */
const MUTE = "/server-mute";
const DEAFEN = "/server-deafen";

/** The red a server-imposed state paints in */
const RED = "var(--md-sys-color-error)";

/** The icon the mute state carries */
const MUTE_ICON = "mic_off";

/** The icon the deafen state carries */
const DEAF_ICON = "headset_off";

/** The class the icon font uses */
const CLASS = "material-symbols-outlined";

/** The attribute the injected icons are marked with */
const ATTR = "data-stoat-sb-icon";

/** One of the two mirror endpoints */
type MirrorPath = "/server-mute" | "/server-deafen";

/** What the injected GET answers with, per endpoint */
type Replies = Partial<Record<MirrorPath, unknown>>;

/** The two mirrors the injected GET answers with */
const DEFAULT_REPLIES: Replies = {
  [MUTE]: { muted: ["u1"], servers: { s1: ["u1", "u2"] } },
  [DEAFEN]: { deafened: ["u3"] },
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

/** The auth `localStorage` the local identity is read out of */
const auth = (userId: string | null): StoatVoiceAdminStorage =>
  store(userId === null ? null : JSON.stringify({ session: { userId } }));

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  paths: string[];
  flags: StoatServerFlags;
}

/** A pair of mirrors over injected doubles, with the interval armed */
const createHarness = (
  parts: {
    replies?: Replies;
    call?: StoatVoiceAdminCall;
    local?: StoatVoiceAdminStorage;
    pathname?: () => string;
    globals?: Partial<StoatVoiceAdminGlobals>;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  const paths: string[] = [];

  vi.useFakeTimers();
  Object.assign(globals, parts.globals ?? {});

  const call: StoatVoiceAdminCall =
    parts.call ??
    ((path: string) => {
      paths.push(path);
      const replies: Replies = parts.replies ?? DEFAULT_REPLIES;
      return Promise.resolve(replies[path as MirrorPath]);
    });

  const flags = createStoatServerFlags({
    globals: () => globals,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
    local: parts.local ?? auth("u1"),
    call,
    pathname: parts.pathname ?? (() => "/server/s1"),
  });

  globals.__stoatIsServerMuted = flags.isServerMuted;
  globals.__stoatIsServerDeafened = flags.isServerDeafened;

  return { globals, paths, flags };
};

/** One sidebar row, an avatar and a name */
const row = (uid: string): HTMLElement => {
  const el = document.createElement("div");
  el.className = "row";
  el.innerHTML =
    `<div class="avatar"><img src="/cdn/users/${uid}/a.png"></div>` +
    `<span>Sama</span>`;
  document.body.append(el);
  return el;
};

/** The icon the renderer injected into a row, if any */
const injected = (el: Element, kind: "mute" | "deafen"): HTMLElement | null =>
  el.querySelector<HTMLElement>(`[${ATTR}="${kind}"]`);

/** The stock icon of a row, the one the client's own markup carries */
const stock = (el: Element, name: string): HTMLElement | null =>
  [...el.querySelectorAll<HTMLElement>(`.${CLASS}`)].find(
    (item) => item.textContent.trim() === name,
  ) ?? null;

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("the mirrors", () => {
  test("the boot pass reads the deafen mirror and the interval reads both", async () => {
    const { paths, flags } = createHarness();

    expect(paths).toEqual([DEAFEN]);

    await vi.advanceTimersByTimeAsync(2500);

    expect(paths).toEqual([DEAFEN, MUTE, DEAFEN]);
    expect(flags.muted.has("u1")).toBe(true);
    expect(flags.deafened.has("u3")).toBe(true);
  });

  test("the per-server map fills beside the union", async () => {
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(flags.mutedByServer.get("s1")).toEqual(new Set(["u1", "u2"]));
    expect(flags.deafenedByServer.size).toBe(0);
  });

  test("a server entry that is not an array becomes an empty set", async () => {
    const { flags } = createHarness({
      replies: { [MUTE]: { muted: [], servers: { s1: "u1" } } },
    });

    await flags.refreshMute();

    expect(flags.mutedByServer.get("s1")?.size).toBe(0);
  });

  test("a reply with no servers leaves the map empty", async () => {
    const { flags } = createHarness({ replies: { [MUTE]: { muted: ["u1"] } } });

    await flags.refreshMute();

    expect(flags.mutedByServer.size).toBe(0);
  });

  test("the map keeps its identity across two refreshes", async () => {
    const { flags } = createHarness();
    const byServer = flags.mutedByServer;
    const muted = flags.muted;

    await flags.refreshMute();
    await flags.refreshMute();

    expect(byServer).toBe(flags.mutedByServer);
    expect(muted).toBe(flags.muted);
    expect(byServer.get("s1")?.size).toBe(2);
  });

  test("a failed GET keeps the previous mirror", async () => {
    let boom = false;
    const { flags } = createHarness({
      call: (path: string) => {
        if (boom && path === MUTE) return Promise.reject(new Error("boom"));
        const replies: Replies = DEFAULT_REPLIES;
        return Promise.resolve(replies[path as MirrorPath]);
      },
    });

    await flags.refreshMute();
    expect(flags.muted.has("u1")).toBe(true);

    boom = true;
    await flags.refreshMute();

    expect(flags.muted.has("u1")).toBe(true);
    expect(flags.mutedByServer.get("s1")?.size).toBe(2);
  });

  test("dispose() clears it", async () => {
    const { paths, flags } = createHarness();

    flags.dispose();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(paths).toEqual([DEAFEN]);
  });
});

describe("the predicates", () => {
  test("the per-server set wins over the union", async () => {
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(flags.isServerMuted("u2", "s1")).toBe(true);
    expect(flags.isServerMuted("u2")).toBe(false);
    expect(flags.isServerMuted("u2", "s9")).toBe(false);
  });

  test("a server the map does not have falls back to the union", async () => {
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(flags.isServerMuted("u1", "s9")).toBe(true);
  });

  test("the deafen predicate reads the deafen mirror", async () => {
    const { flags } = createHarness();

    await flags.refreshDeafen();

    expect(flags.isServerDeafened("u3")).toBe(true);
    expect(flags.isServerDeafened("u3", "s1")).toBe(true);
    expect(flags.isServerDeafened("u1")).toBe(false);
  });
});

describe("the server id", () => {
  const channel = (found: unknown): Partial<StoatVoiceAdminGlobals> => ({
    __stoatRtc: { channel: () => ({ id: "c1" }) },
    __stoatState: { channels: { get: () => found } },
  });

  test("the channel's server object resolves through its id", () => {
    const { flags } = createHarness({
      globals: channel({ serverId: { id: "s1" } }),
      pathname: () => "/app",
    });

    expect(flags.serverId()).toBe("s1");
  });

  test("the underscored spellings resolve the same way", () => {
    const { flags: withId } = createHarness({
      globals: channel({ server_id: { _id: "s2" } }),
      pathname: () => "/app",
    });
    const { flags: withString } = createHarness({
      globals: channel({ server: "s3" }),
      pathname: () => "/app",
    });

    expect(withId.serverId()).toBe("s2");
    expect(withString.serverId()).toBe("s3");
  });

  test("an object with neither id holds no server", () => {
    const { flags } = createHarness({
      globals: channel({ title: "General" }),
      pathname: () => "/app",
    });

    expect(flags.serverId()).toBeNull();
  });

  test("the route is the fallback, decoded", () => {
    const { flags } = createHarness({ pathname: () => "/server/a%20b" });

    expect(flags.serverId()).toBe("a b");
  });

  test("a route that is not a server holds no server", () => {
    const { flags } = createHarness({ pathname: () => "/app" });

    expect(flags.serverId()).toBeNull();
  });
});

describe("the local identity", () => {
  test("it is read out of localStorage.auth", () => {
    const { flags } = createHarness();

    expect(flags.selfId()).toBe("u1");
  });

  test("no auth holds no identity", () => {
    const { flags } = createHarness({ local: store() });

    expect(flags.selfId()).toBeNull();
  });

  test("an unparseable auth holds no identity", () => {
    const { flags } = createHarness({ local: store("not json") });

    expect(flags.selfId()).toBeNull();
  });

  test("an auth with no user holds no identity", () => {
    const { flags } = createHarness({
      local: store(JSON.stringify({ session: {} })),
    });

    expect(flags.selfId()).toBeNull();
  });
});

describe("the flags", () => {
  test("a muted user carries the mute flag and no deafen flag", async () => {
    const { flags } = createHarness();

    await flags.refreshMute();
    await flags.refreshDeafen();

    expect(flags.serverFlag("u1", "mute")).toBe(true);
    expect(flags.serverFlag("u2", "mute")).toBe(true);
    expect(flags.serverFlag("u3", "mute")).toBe(false);
    expect(flags.serverFlag("u1", "deafen")).toBe(false);
  });

  test("a deafened user carries the deafen flag", async () => {
    const { flags } = createHarness();

    await flags.refreshDeafen();

    expect(flags.serverFlag("u3", "deafen")).toBe(true);
    expect(flags.serverFlag("u1", "deafen")).toBe(false);
  });

  test("an empty user id carries nothing", () => {
    const { flags } = createHarness();

    expect(flags.serverFlag("", "mute")).toBe(false);
  });

  test("a predicate off the globals that is not there carries nothing", () => {
    const { globals, flags } = createHarness();
    globals.__stoatIsServerMuted = null;

    expect(flags.serverFlag("u1", "mute")).toBe(false);
  });

  test("selfFlag() reads the flag of the local identity", async () => {
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(flags.selfFlag("mute")).toBe(true);
    expect(flags.selfFlag("deafen")).toBe(false);
  });

  test("selfFlag() with no identity carries nothing", () => {
    const { flags } = createHarness({ local: store() });

    expect(flags.selfFlag("mute")).toBe(false);
  });
});

describe("the row icon", () => {
  test("a server-muted row carries a red mic_off", async () => {
    const el = row("u1");
    const { flags } = createHarness();

    await flags.refreshMute();

    const icon = injected(el, "mute");
    expect(icon?.className).toBe("material-symbols-outlined");
    expect(icon?.textContent).toBe(MUTE_ICON);
    expect(icon?.style.color).toBe(RED);
    expect(icon?.style.fontSize).toBe("16px");
    expect(icon?.style.marginLeft).toBe("2px");
    expect(injected(el, "deafen")).toBeNull();
  });

  test("a server-deafened row carries a red headset_off", async () => {
    const el = row("u3");
    const { flags } = createHarness();

    await flags.refreshDeafen();

    const icon = injected(el, "deafen");
    expect(icon?.textContent).toBe(DEAF_ICON);
    expect(icon?.style.color).toBe(RED);
  });

  test("a stock icon wins and is recoloured", async () => {
    const el = row("u1");
    el.querySelector(".avatar")?.after(
      Object.assign(document.createElement("span"), {
        className: "material-symbols-outlined",
        textContent: MUTE_ICON,
      }),
    );
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(injected(el, "mute")).toBeNull();
    expect(stock(el, MUTE_ICON)?.style.color).toBe(RED);
  });

  test("clearing the mirror takes the icon away and restores the stock colour", async () => {
    const el = row("u1");
    el.querySelector(".avatar")?.after(
      Object.assign(document.createElement("span"), {
        className: "material-symbols-outlined",
        textContent: MUTE_ICON,
      }),
    );
    const replies: Replies = {
      [MUTE]: { muted: ["u1"], servers: { s1: ["u1"] } },
      [DEAFEN]: {},
    };
    const { flags } = createHarness({ replies });

    await flags.refreshMute();
    expect(stock(el, MUTE_ICON)?.style.color).toBe(RED);

    replies[MUTE] = { muted: [], servers: {} };
    await flags.refreshMute();

    expect(injected(el, "mute")).toBeNull();
    expect(stock(el, MUTE_ICON)?.style.color).toBe("");
  });

  test("a stock icon marked as one of ours is not duplicated", async () => {
    const el = row("u1");
    el.querySelector(".avatar")?.after(
      Object.assign(document.createElement("span"), {
        className: "material-symbols-outlined",
        textContent: MUTE_ICON,
      }),
    );
    const { flags } = createHarness();

    await flags.refreshMute();

    const marked = [...el.querySelectorAll<HTMLElement>(`.${CLASS}`)];
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toBe(MUTE_ICON);
    expect(marked[0]?.style.color).toBe(RED);
  });

  test("a stock icon that appears beside an injected one wins", async () => {
    const el = row("u1");
    const { flags } = createHarness();

    await flags.refreshMute();
    expect(injected(el, "mute")).not.toBeNull();

    el.querySelector(".avatar")?.after(
      Object.assign(document.createElement("span"), {
        className: "material-symbols-outlined",
        textContent: MUTE_ICON,
      }),
    );
    await flags.refreshMute();

    expect(el.querySelectorAll(`[${ATTR}]`)).toHaveLength(0);
    expect(stock(el, MUTE_ICON)?.style.color).toBe(RED);
  });

  test("a row inside the floating card is skipped", async () => {
    const wrap = document.createElement("div");
    wrap.id = "floating";
    document.body.append(wrap);
    wrap.append(row("u1"));
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(injected(wrap.querySelector(".row") ?? wrap, "mute")).toBeNull();
  });

  test("a member who muted themselves carries the icon in the normal colour", async () => {
    const el = row("u9");
    const { globals, flags } = createHarness();
    globals.__stoatState = {
      channels: {
        toList: () => [
          {
            voiceParticipants: new Map([["u9", { isPublishing: () => false }]]),
          },
        ],
      },
    };

    await flags.refreshMute();

    const icon = injected(el, "mute");
    expect(icon?.style.color).toBe("");
  });

  test("a member the voice state cannot find carries nothing", async () => {
    const el = row("u9");
    const { globals, flags } = createHarness();
    globals.__stoatState = {
      channels: {
        toList: () => [
          {
            voiceParticipants: new Map([["u8", { isPublishing: () => false }]]),
          },
        ],
      },
    };

    await flags.refreshMute();

    expect(injected(el, "mute")).toBeNull();
  });
});

describe("the call bar", () => {
  const bar = (): HTMLElement => {
    const el = document.createElement("div");
    el.innerHTML =
      '<button><span class="material-symbols-outlined">mic</span></button>' +
      '<button><span class="material-symbols-outlined">headset</span></button>';
    document.body.append(el);
    return el;
  };

  test("the server-held state reddens the local user's buttons", async () => {
    bar();
    const { flags } = createHarness();

    await flags.refreshMute();

    const icons = [
      ...document.querySelectorAll<HTMLElement>(
        "button .material-symbols-outlined",
      ),
    ];
    expect(icons[0].style.color).toBe(RED);
    expect(icons[1].style.color).toBe("");
  });

  test("the deafen flag reddens the headset alone", async () => {
    bar();
    const { flags } = createHarness({
      replies: { [DEAFEN]: { deafened: ["u1"] } },
    });

    await flags.refreshDeafen();

    const icons = [
      ...document.querySelectorAll<HTMLElement>(
        "button .material-symbols-outlined",
      ),
    ];
    expect(icons[0].style.color).toBe("");
    expect(icons[1].style.color).toBe(RED);
  });

  test("an off-mic button is reddened the same way", async () => {
    const el = document.createElement("div");
    el.innerHTML =
      '<button><span class="material-symbols-outlined">' +
      MUTE_ICON +
      "</span></button>";
    document.body.append(el);
    const { flags } = createHarness();

    await flags.refreshMute();

    expect(
      el.querySelector<HTMLElement>(".material-symbols-outlined")?.style.color,
    ).toBe(RED);
  });

  test("no local identity leaves the buttons alone", async () => {
    bar();
    const { flags } = createHarness({ local: store() });

    await flags.refreshMute();

    const icons = [
      ...document.querySelectorAll<HTMLElement>(
        "button .material-symbols-outlined",
      ),
    ];
    expect(icons[0].style.color).toBe("");
  });
});
