/**
 * @vitest-environment jsdom
 *
 * The admin dialogs and the four menu actions over injected globals, document,
 * timers, pathname, local storage and fetch: the settings dialog's read, its card,
 * its picker and its per-second rebuild, the save and its two failure paths, the
 * move dialog's room resolution and channel list, the disconnect, the allow-speech
 * in AFK, and the two server flags with their mirrors and their server precedence.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  StoatVoiceAdminRequestInit,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import type {
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import { createStoatVoiceAdminUi } from "./stoatVoiceAdminUI";

/** The endpoint that answered */
interface Posted {
  url: string;
  init: StoatVoiceAdminRequestInit;
}

/** A timer the module armed, with the handle it handed back */
interface TimerArm {
  fn: () => void;
  ms: number;
  handle: StoatVoiceAdminTimerHandle;
}

/** The counters the globals carry */
interface Counters {
  syncs: number;
}

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  posted: Posted[];
  toasts: string[];
  timeouts: TimerArm[];
  intervals: TimerArm[];
  cleared: StoatVoiceAdminTimerHandle[];
  counters: Counters;
  queue: StoatVoiceAdminResponse[];
  ui: ReturnType<typeof createStoatVoiceAdminUi>;
}

/** The parts a test can inject */
interface HarnessParts {
  state?: StoatStateView;
  pathname?: string;
  queue?: StoatVoiceAdminResponse[];
  document?: Document | null;
}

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

/** The auth `localStorage` the session token is read out of */
const auth = (token: string | null): StoatVoiceAdminStorage =>
  store(token === null ? null : JSON.stringify({ session: { token } }));

/** The response an injected fetch hands back */
const response = (
  over: { ok?: boolean; status?: number; json?: unknown } = {},
): StoatVoiceAdminResponse => ({
  ok: over.ok ?? over.status === undefined,
  status: over.status ?? 200,
  json: () => Promise.resolve(over.json),
});

/** One channel of the store, as the dialogs read it */
interface ChannelFixture {
  id: string;
  name: string;
  serverId?: string;
  voice?: boolean;
}

/** A roster user, as `userName()` reads them */
interface UserFixture {
  id: string;
  username?: string;
  displayName?: string;
}

/** The store, with a channel whose own object carries the `voice` field when it
 * is a voice channel, and the roster the dialog's titles read */
const channelsOf = (
  list: ChannelFixture[],
  users: UserFixture[] = [],
): StoatStateView => ({
  channels: {
    get: (cid) => list.find((c) => c.id === cid),
    getUnderlyingObject: (cid) => {
      const found = list.find((c) => c.id === cid);
      return found?.voice ? { voice: true } : {};
    },
    toList: () => list,
  },
  users: {
    get: (uid) => users.find((u) => u.id === uid),
    toList: () => users,
  },
});

/** One element matching a selector, as one type */
const one = <T extends Element>(
  root: Element | null,
  selector: string,
): T | null => (root?.querySelector(selector) as T | null) ?? null;

/** Every element matching a selector, as one type */
const many = <T extends Element>(
  root: Element | null,
  selector: string,
): T[] => (root ? (Array.from(root.querySelectorAll(selector)) as T[]) : []);

/** The card the dialog has open */
const cardOf = (): HTMLElement | null =>
  document.body.querySelector(".va-card") as HTMLElement | null;

/** The backdrop the dialog has open */
const backdropOf = (): Element | null =>
  document.body.querySelector(".va-backdrop");

/** The body one endpoint posted */
const bodyOf = (posted: Posted[], index: number): unknown =>
  JSON.parse(posted[index]?.init.body ?? "null");

/** The text of every `p.va-sub` in the card */
const subsOf = (): string[] =>
  many<Element>(cardOf(), "p.va-sub").map((el) => el.textContent ?? "");

/** Drain the microtask queue the async handlers post through */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** The dialogs over injected doubles */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const posted: Posted[] = [];
  const toasts: string[] = [];
  const timeouts: TimerArm[] = [];
  const intervals: TimerArm[] = [];
  const cleared: StoatVoiceAdminTimerHandle[] = [];
  const counters: Counters = { syncs: 0 };
  const queue: StoatVoiceAdminResponse[] = parts.queue ?? [];
  const globals: StoatVoiceAdminGlobals = {
    __stoatState: parts.state ?? channelsOf([]),
    __stoatToast: (text) => {
      toasts.push(text);
    },
    __stoatServerMuted: new Set<string>(),
    __stoatServerMutedByServer: new Map<string, Set<string>>(),
    __stoatServerDeafened: new Set<string>(),
    __stoatServerDeafenedByServer: new Map<string, Set<string>>(),
    __stoatServerFlagSync: () => {
      counters.syncs += 1;
    },
  };
  const timers: StoatVoiceAdminTimers = {
    timeout: (fn, ms) => {
      const arm: TimerArm = { fn, ms, handle: setTimeout(fn, ms) };
      timeouts.push(arm);
      return arm.handle;
    },
    clearTimeout: (handle) => clearTimeout(handle),
    interval: (fn, ms) => {
      const arm: TimerArm = { fn, ms, handle: setInterval(fn, ms) };
      intervals.push(arm);
      return arm.handle;
    },
    clearInterval: (handle) => {
      cleared.push(handle);
      clearInterval(handle);
    },
  };
  const ui = createStoatVoiceAdminUi({
    globals: () => globals,
    document: parts.document === undefined ? document : parts.document,
    timers,
    pathname: () => parts.pathname ?? "/app/server/s1/channel/c1",
    local: auth("tok"),
    fetch: (url, init) => {
      posted.push({ url, init });
      const next = queue.shift();
      return Promise.resolve(next ?? response());
    },
  });

  return {
    globals,
    posted,
    toasts,
    timeouts,
    intervals,
    cleared,
    counters,
    queue,
    ui,
  };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

describe("afkSettings()", () => {
  test("reads the config, notes the channel and builds the card", async () => {
    const { posted, globals, ui } = createHarness({
      queue: [response({ json: { channel: "", timeoutMin: 15, tickSec: 30 } })],
    });

    await ui.view.afkSettings?.();

    expect(posted).toEqual([
      {
        url: "/voice-admin/afk",
        init: {
          method: "GET",
          headers: {
            "X-Session-Token": "tok",
            "Content-Type": "application/json",
          },
          body: undefined,
        },
      },
    ]);
    expect(globals.__stoatAfkChannel).toBe("");
    expect(cardOf()).not.toBeNull();
  });

  test("lays out the settings card", async () => {
    const h = createHarness();
    const { ui } = h;

    await ui.view.afkSettings?.();

    const card = cardOf();
    expect(one<HTMLElement>(card, "p.va-title")?.textContent).toBe(
      "AFK detection",
    );
    const subs = subsOf();
    expect(subs).toHaveLength(8);
    expect(subs[0]).toBe(
      "Members are moved to AFK only if none of these is true: they spoke, they used their computer " +
        "(desktop app: any program, from the system idle time), they are presenting a screen share, " +
        "they are watching a share that is on screen, or their camera is on for under an hour.",
    );
    expect(subs[1]).toBe(
      "Listening with the computer idle counts as AFK. In the browser, only input inside Stoat is visible; " +
        "the desktop app sends just the machine's idle time (one number; no keystrokes or window contents), " +
        "and only while you are in a call.",
    );
    expect(subs[2]).toBe("AFK channel (voice channels only)");
    expect(subs[4]).toBe("Move after (minutes)");
    expect(subs[5]).toBe("Check every (seconds)");
    expect(subs[6]).toBe("Mute in AFK");

    const labels = many<HTMLElement>(card, "p.va-sub");
    expect(labels[2]?.style.margin).toBe("10px 0px 4px");
    expect(labels[4]?.style.margin).toBe("10px 0px 4px");
    expect(labels[5]?.style.margin).toBe("10px 0px 4px");
    expect(labels[6]?.style.margin).toBe("10px 0px 4px");
    expect(labels[3]?.style.margin).toBe("6px 0px 0px");
    expect(labels[7]?.style.margin).toBe("4px 0px 0px");

    const sel = one<HTMLSelectElement>(card, "select");
    expect(sel?.style.width).toBe("100%");
    expect(sel?.style.padding).toBe("8px 10px");
    expect(sel?.style.borderRadius).toBe("9px");
    expect(sel?.style.border).toBe(
      "1px solid color-mix(in srgb, currentcolor 25%, transparent)",
    );
    expect(sel?.style.background).toBe("transparent");

    const mins = one<HTMLInputElement>(card, 'input[type="number"]');
    expect(mins?.min).toBe("1");
    expect(mins?.max).toBe("240");
    expect(mins?.value).toBe("15");

    const inputs = many<HTMLInputElement>(card, 'input[type="number"]');
    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.min).toBe("2");
    expect(inputs[1]?.max).toBe("600");
    expect(inputs[1]?.value).toBe("30");

    const box = one<HTMLInputElement>(card, 'input[type="checkbox"]');
    expect(box?.checked).toBe(true);
    const wrap = one<HTMLElement>(card, "label");
    expect(wrap?.style.display).toBe("flex");
    expect(wrap?.style.gap).toBe("8px");
    expect(wrap?.style.cursor).toBe("pointer");
    expect(wrap?.textContent).toBe(
      "Stop publishing (microphone, camera and screen share) while in AFK",
    );
    expect(cardOf()?.querySelector("p.va-sub:last-of-type")?.textContent).toBe(
      "Leaving AFK gives publishing back. A moderator can allow speech inside AFK; the rule then stays off until that member leaves.",
    );

    const foot = one<HTMLElement>(card, ".va-foot");
    expect(one<HTMLElement>(foot, "span.va-err")).not.toBeNull();
    const buttons = many<HTMLButtonElement>(foot, "button.va-btn");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toBe("Cancel");
    expect(buttons[1]?.textContent).toBe("Save");
  });

  test("lists the voice channels in store order", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Text Two" },
        { id: "c3", name: "Voice Three", voice: true },
      ]),
      queue: [response({ json: { channel: "c1" } })],
    });

    await h.ui.view.afkSettings?.();

    const sel = one<HTMLSelectElement>(cardOf(), "select");
    expect(Array.from(sel?.options ?? []).map((o) => o.value)).toEqual([
      "",
      "c1",
      "c3",
    ]);
    expect(Array.from(sel?.options ?? []).map((o) => o.textContent)).toEqual([
      "Disabled (no AFK channel)",
      "Voice One",
      "Voice Three",
    ]);
    expect(sel?.value).toBe("c1");
  });

  test("keeps the hint in place when the store has voice channels", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
    });

    await h.ui.view.afkSettings?.();

    expect(subsOf()[3]).toBe(
      "Only voice channels are listed. Missing one? It may be a text channel, or it will appear here within a second.",
    );
  });

  test("says so when the store has no voice channel", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Text One" }]),
    });

    await h.ui.view.afkSettings?.();

    expect(subsOf()[3]).toBe(
      "No voice channels in this server yet — create one as a Voice channel.",
    );
  });

  test("offers the saved channel when the store does not carry it", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c9", name: "Voice Nine" },
      ]),
      queue: [response({ json: { channel: "c9" } })],
    });

    await h.ui.view.afkSettings?.();

    const sel = one<HTMLSelectElement>(cardOf(), "select");
    const options = Array.from(sel?.options ?? []);
    expect(options.map((o) => o.value)).toEqual(["", "c1", "c9"]);
    expect(options[2]?.textContent).toBe(
      "Voice Nine (saved, but not a voice channel)",
    );
    expect(sel?.value).toBe("c9");
  });

  test("saves the picker, the two timings and the checkbox", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Voice Two", voice: true },
      ]),
      queue: [
        response({ json: { channel: "c1", timeoutMin: 15, tickSec: 30 } }),
        response({ json: { channel: "c2", timeoutMin: 20 } }),
      ],
    });

    await h.ui.view.afkSettings?.();

    const card = cardOf();
    one<HTMLSelectElement>(card, "select")!.value = "c2";
    many<HTMLInputElement>(card, 'input[type="number"]')[0].value = "20";
    many<HTMLInputElement>(card, 'input[type="number"]')[1].value = "45";
    one<HTMLInputElement>(card, 'input[type="checkbox"]')!.checked = false;
    many<HTMLButtonElement>(
      one<HTMLElement>(card, ".va-foot"),
      "button.va-btn",
    )[1].click();
    await settle();

    expect(h.posted[1]?.url).toBe("/voice-admin/afk");
    expect(h.posted[1]?.init.method).toBe("POST");
    expect(bodyOf(h.posted, 1)).toEqual({
      channel: "c2",
      timeoutMin: 20,
      tickSec: 45,
      mute: false,
    });
    expect(h.toasts).toEqual([
      "AFK: idle members move to Voice Two after 20 min",
    ]);
    expect(h.globals.__stoatAfkChannel).toBe("c2");
    expect(backdropOf()).toBeNull();
  });

  test("toasts the disabled form when the save clears the channel", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
      queue: [
        response({ json: { channel: "c1" } }),
        response({ json: { channel: "" } }),
      ],
    });

    await h.ui.view.afkSettings?.();

    one<HTMLButtonElement>(
      cardOf(),
      ".va-foot button.va-btn:nth-of-type(2)",
    )?.click();
    await settle();

    expect(h.toasts).toEqual(["AFK detection disabled"]);
  });

  test("puts a save failure in the card and re-enables Save", async () => {
    const h = createHarness({
      queue: [
        response({ json: { channel: "c1" } }),
        response({ ok: false, status: 500, json: { error: "boom" } }),
      ],
    });

    await h.ui.view.afkSettings?.();

    const buttons = many<HTMLButtonElement>(
      one<HTMLElement>(cardOf(), ".va-foot"),
      "button.va-btn",
    );
    buttons[1].click();
    await settle();

    expect(one<HTMLElement>(cardOf(), ".va-foot .va-err")?.textContent).toBe(
      "boom",
    );
    expect(buttons[1].disabled).toBe(false);
    expect(backdropOf()).not.toBeNull();
  });

  test("raises the error card when the read fails", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 503, json: { error: "down" } })],
    });

    await h.ui.view.afkSettings?.();

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "AFK settings",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe(
      "could not read the current settings: down",
    );
    expect(many<HTMLSelectElement>(cardOf(), "select")).toHaveLength(0);
    expect(h.intervals).toHaveLength(0);
  });

  test("rebuilds the picker every second", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
      queue: [response({ json: { channel: "c1" } })],
    });

    await h.ui.view.afkSettings?.();

    expect(h.intervals).toHaveLength(1);
    expect(h.intervals[0]?.ms).toBe(1000);
    expect(
      Array.from(one<HTMLSelectElement>(cardOf(), "select")?.options ?? []).map(
        (o) => o.value,
      ),
    ).toEqual(["", "c1"]);

    h.globals.__stoatState = channelsOf([
      { id: "c1", name: "Voice One", voice: true },
      { id: "c4", name: "Voice Four", voice: true },
    ]);
    h.intervals[0]?.fn();

    expect(
      Array.from(one<HTMLSelectElement>(cardOf(), "select")?.options ?? []).map(
        (o) => o.value,
      ),
    ).toEqual(["", "c1", "c4"]);
  });

  test("clears the interval once the card leaves the document", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
    });

    await h.ui.view.afkSettings?.();

    const card = cardOf();
    card?.remove();
    h.globals.__stoatState = channelsOf([
      { id: "c1", name: "Voice One", voice: true },
      { id: "c4", name: "Voice Four", voice: true },
    ]);
    h.intervals[0]?.fn();

    expect(h.cleared).toEqual([h.intervals[0]?.handle]);
    expect(
      Array.from(one<HTMLSelectElement>(card, "select")?.options ?? []).map(
        (o) => o.value,
      ),
    ).toEqual(["", "c1"]);
  });

  test("dispose() clears the interval and closes the dialog", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
    });

    await h.ui.view.afkSettings?.();
    h.ui.dispose();

    expect(h.cleared).toEqual([h.intervals[0]?.handle]);
    expect(backdropOf()).toBeNull();
  });

  test("returns after reading the config when there is no document", async () => {
    const h = createHarness({
      document: null,
      queue: [response({ json: { channel: "c1" } })],
    });

    await h.ui.view.afkSettings?.();

    expect(h.posted).toHaveLength(1);
    expect(h.globals.__stoatAfkChannel).toBe("c1");
    expect(backdropOf()).toBeNull();
    expect(h.intervals).toHaveLength(0);
  });

  test("notice() raises the error card", () => {
    const h = createHarness();

    h.ui.view.notice?.("Move member", "no room");

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Move member",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe("no room");
    const ok = many<HTMLButtonElement>(
      one<HTMLElement>(cardOf(), ".va-foot"),
      "button.va-btn",
    );
    expect(ok[0]?.textContent).toBe("Close");
    ok[0]?.click();
    expect(backdropOf()).toBeNull();
  });
});

describe("pickMove()", () => {
  const rooms = (
    list: Array<{ channel: string; users: Array<{ id: string }> }>,
  ): StoatVoiceAdminResponse => response({ json: { rooms: list } });

  test("resolves the room the member is in", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Voice Two", voice: true },
      ]),
      queue: [
        rooms([
          { channel: "c1", users: [{ id: "u1" }] },
          { channel: "c2", users: [{ id: "u2" }] },
        ]),
      ],
    });

    await h.ui.view.pickMove?.(null, "u1");

    expect(h.posted[0]?.url).toBe("/voice-admin/state");
    const buttons = many<HTMLButtonElement>(cardOf(), "button.va-chan");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.dataset.to).toBe("c2");
    buttons[0]?.click();
    await settle();
    expect(bodyOf(h.posted, 1)).toEqual({ from: "c1", to: "c2", user: "u1" });
  });

  test("keeps an explicit origin", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Voice Two", voice: true },
      ]),
      queue: [rooms([{ channel: "c9", users: [{ id: "u1" }] }])],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    const buttons = many<HTMLButtonElement>(cardOf(), "button.va-chan");
    expect(buttons.map((b) => b.dataset.to)).toEqual(["c2"]);
    buttons[0]?.click();
    await settle();
    expect(bodyOf(h.posted, 1)).toEqual({ from: "c1", to: "c2", user: "u1" });
  });

  test("offers one button per channel, with its name and its count", async () => {
    const h = createHarness({
      state: channelsOf(
        [
          { id: "c1", name: "Voice One", voice: true },
          { id: "c2", name: "Voice Two", voice: true },
        ],
        [{ id: "u1", displayName: "Samy", username: "samy" }],
      ),
      queue: [
        rooms([
          { channel: "c1", users: [{ id: "u1" }] },
          { channel: "c2", users: [{ id: "u1" }, { id: "u2" }] },
        ]),
      ],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    const card = cardOf();
    expect(one<HTMLElement>(card, "p.va-title")?.textContent).toBe("Move Samy");
    expect(one<HTMLElement>(card, "p.va-sub")?.textContent).toBe(
      "Choose a voice channel",
    );
    const buttons = many<HTMLButtonElement>(card, "button.va-chan");
    expect(buttons).toHaveLength(1);
    const spans = many<HTMLSpanElement>(buttons[0] ?? null, "span");
    expect(spans).toHaveLength(3);
    expect(spans[0]?.textContent).toBe("volume_up");
    expect(spans[0]?.className).toBe("material-symbols-outlined");
    expect(spans[1]?.textContent).toBe("Voice Two");
    expect(spans[1]?.className).toBe("va-name");
    expect(spans[2]?.textContent).toBe("2");
    expect(spans[2]?.className).toBe("va-count");
    const foot = one<HTMLElement>(card, ".va-foot");
    expect(many<HTMLButtonElement>(foot, "button.va-btn")[0]?.textContent).toBe(
      "Cancel",
    );
  });

  test("titles the move with the username when there is no display name", async () => {
    const h = createHarness({
      state: channelsOf(
        [
          { id: "c1", name: "Voice One", voice: true },
          { id: "c2", name: "Voice Two", voice: true },
        ],
        [{ id: "u1", username: "samy" }],
      ),
      queue: [rooms([{ channel: "c1", users: [{ id: "u1" }] }])],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Move samy",
    );
  });

  test("posts only to and user when the origin is unknown", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Voice Two", voice: true },
      ]),
      queue: [rooms([{ channel: "c9", users: [] }])],
    });

    await h.ui.view.pickMove?.(null, "u1");

    const buttons = many<HTMLButtonElement>(cardOf(), "button.va-chan");
    expect(buttons.map((b) => b.dataset.to)).toEqual(["c1", "c2"]);
    buttons[0]?.click();
    await settle();
    expect(bodyOf(h.posted, 1)).toEqual({ to: "c1", user: "u1" });
  });

  test("reports a failed move in the card", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", voice: true },
        { id: "c2", name: "Voice Two", voice: true },
      ]),
      queue: [
        rooms([{ channel: "c1", users: [{ id: "u1" }] }]),
        response({ ok: false, status: 500, json: { error: "boom" } }),
      ],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    const buttons = many<HTMLButtonElement>(cardOf(), "button.va-chan");
    buttons[0]?.click();
    await settle();

    expect(one<HTMLElement>(cardOf(), ".va-foot .va-err")?.textContent).toBe(
      "move failed: boom",
    );
    expect(buttons[0]?.disabled).toBe(false);
  });

  test("says so when there is no other channel", async () => {
    const h = createHarness({
      state: channelsOf([{ id: "c1", name: "Voice One", voice: true }]),
      queue: [rooms([{ channel: "c1", users: [{ id: "u1" }] }])],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    expect(many<HTMLButtonElement>(cardOf(), "button.va-chan")).toHaveLength(0);
    const list = one<HTMLElement>(cardOf(), ".va-list");
    expect(one<HTMLElement>(list, "p.va-sub")?.textContent).toBe(
      "No other channel available.",
    );
  });

  test("raises the error card when the state cannot be read", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 500, json: { error: "down" } })],
    });

    await h.ui.view.pickMove?.(null, "u1");

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Move member",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe(
      "could not read the call state: down",
    );
  });

  test("keeps the channels of the origin's server", async () => {
    const h = createHarness({
      state: channelsOf([
        { id: "c1", name: "Voice One", serverId: "s1", voice: true },
        { id: "c2", name: "Voice Two", serverId: "s1", voice: true },
        { id: "c3", name: "Voice Three", serverId: "s2", voice: true },
        { id: "c4", name: "Voice Four", voice: true },
      ]),
      queue: [rooms([{ channel: "c1", users: [{ id: "u1" }] }])],
    });

    await h.ui.view.pickMove?.("c1", "u1");

    const buttons = many<HTMLButtonElement>(cardOf(), "button.va-chan");
    expect(buttons.map((b) => b.dataset.to)).toEqual(["c2", "c4"]);
  });
});

describe("kick()", () => {
  test("posts the channel and the seconds, and says how long", async () => {
    const h = createHarness();

    await h.ui.view.kick?.("c1", "u1", 30);

    expect(h.posted[0]?.url).toBe("/voice-admin/kick");
    expect(bodyOf(h.posted, 0)).toEqual({
      user: "u1",
      channel: "c1",
      seconds: 30,
    });
    expect(h.toasts).toEqual([
      "Disconnected from voice (rejoin blocked for 30 s)",
    ]);
  });

  test("falls back to the plain toast when the response carries no seconds", async () => {
    const h = createHarness({
      queue: [response({ json: { seconds: 45 } })],
    });

    await h.ui.view.kick?.(null, "u1");

    expect(bodyOf(h.posted, 0)).toEqual({ user: "u1" });
    expect(h.toasts).toEqual([
      "Disconnected from voice (rejoin blocked for 45 s)",
    ]);

    const plain = createHarness();
    await plain.ui.view.kick?.(null, "u1");
    expect(plain.toasts).toEqual(["Disconnected from voice"]);
  });

  test("raises the error card when the kick fails", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 500, json: { error: "boom" } })],
    });

    await h.ui.view.kick?.("c1", "u1", 30);

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Disconnect member",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe(
      "failed: boom",
    );
  });
});

describe("allowAfk()", () => {
  test("posts the user and toasts", async () => {
    const h = createHarness();

    await h.ui.view.allowAfk?.("u1");

    expect(h.posted[0]?.url).toBe("/voice-admin/afk/allow");
    expect(bodyOf(h.posted, 0)).toEqual({ user: "u1" });
    expect(h.toasts).toEqual(["Speech allowed in AFK for this stay"]);
  });

  test("raises the error card when it fails", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 500, json: { error: "boom" } })],
    });

    await h.ui.view.allowAfk?.("u1");

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Allow speech in AFK",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe(
      "failed: boom",
    );
  });
});

describe("serverMute() and deafen()", () => {
  test("mutes on /server-mute and mirrors the flag", async () => {
    const h = createHarness();

    await h.ui.view.serverMute?.("u1", true, "s1");

    expect(h.posted[0]?.url).toBe("/voice-admin/server-mute");
    expect(bodyOf(h.posted, 0)).toEqual({
      user: "u1",
      muted: true,
      server: "s1",
    });
    expect(h.globals.__stoatServerMuted?.has("u1")).toBe(true);
    expect(h.globals.__stoatServerMutedByServer?.get("s1")?.has("u1")).toBe(
      true,
    );
    expect(h.counters.syncs).toBe(1);
    expect(h.toasts).toEqual(["Server muted"]);
  });

  test("unmutes by deleting from both mirrors", async () => {
    const h = createHarness();
    h.globals.__stoatServerMuted = new Set(["u1"]);
    h.globals.__stoatServerMutedByServer = new Map([["s1", new Set(["u1"])]]);

    await h.ui.view.serverMute?.("u1", false, "s1");

    expect(h.globals.__stoatServerMuted?.has("u1")).toBe(false);
    expect(h.globals.__stoatServerMutedByServer?.get("s1")?.has("u1")).toBe(
      false,
    );
    expect(h.counters.syncs).toBe(1);
    expect(h.toasts).toEqual(["Server unmuted"]);
  });

  test("deafens on /server-deafen", async () => {
    const h = createHarness();

    await h.ui.view.deafen?.("u1", true, "s1");

    expect(h.posted[0]?.url).toBe("/voice-admin/server-deafen");
    expect(bodyOf(h.posted, 0)).toEqual({
      user: "u1",
      deafened: true,
      server: "s1",
    });
    expect(h.globals.__stoatServerDeafened?.has("u1")).toBe(true);
    expect(h.globals.__stoatServerDeafenedByServer?.get("s1")?.has("u1")).toBe(
      true,
    );
    expect(h.counters.syncs).toBe(1);
    expect(h.toasts).toEqual(["Server deafened"]);

    await h.ui.view.deafen?.("u1", false, "s1");
    expect(h.globals.__stoatServerDeafened?.has("u1")).toBe(false);
    expect(h.toasts).toEqual(["Server deafened", "Server undeafened"]);
  });

  test("takes the server off __vaLastM, then the route, then omits it", async () => {
    const guard = {
      self: false,
      mem: false,
      owner: false,
      perm: false,
      server: "s1",
      r: false,
    };

    const explicit = createHarness();
    await explicit.ui.view.serverMute?.("u1", true, "s7");
    expect(bodyOf(explicit.posted, 0)).toEqual({
      user: "u1",
      muted: true,
      server: "s7",
    });

    const remembered = createHarness({ pathname: "/app/channel/c1" });
    remembered.globals.__vaLastM = guard;
    await remembered.ui.view.serverMute?.("u1", true);
    expect(bodyOf(remembered.posted, 0)).toEqual({
      user: "u1",
      muted: true,
      server: "s1",
    });

    const routed = createHarness({ pathname: "/app/server/s9/channel/c1" });
    await routed.ui.view.serverMute?.("u1", true);
    expect(bodyOf(routed.posted, 0)).toEqual({
      user: "u1",
      muted: true,
      server: "s9",
    });

    const bare = createHarness({ pathname: "/app/channel/c1" });
    await bare.ui.view.serverMute?.("u1", true);
    expect(bodyOf(bare.posted, 0)).toEqual({ user: "u1", muted: true });
  });

  test("raises the error card when the flag fails", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 500, json: { error: "boom" } })],
    });

    await h.ui.view.deafen?.("u1", true, "s1");

    expect(one<HTMLElement>(cardOf(), "p.va-title")?.textContent).toBe(
      "Server deafen",
    );
    expect(one<HTMLElement>(cardOf(), "p.va-sub")?.textContent).toBe(
      "failed: boom",
    );
    expect(h.counters.syncs).toBe(0);
  });
});
