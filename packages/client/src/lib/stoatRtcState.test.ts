/**
 * The RTC state readers against injected globals and an injected route: the
 * controller's `state()`, `inCall()` and `connecting()` against the two room
 * states, `channelId()` against `id` and `_id`, and `onChannelPage()` against the
 * route — including the empty id that never asks for it.
 */

import { describe, expect, test } from "vitest";
import type { StoatRtcState } from "./stoatRtcState";
import { createStoatRtcState } from "./stoatRtcState";
import type {
  StoatRtcView,
  StoatVoiceAdminGlobals,
} from "./stoatVoiceAdminGlobals";

/** The route the channel-page check reads by default */
const ROUTE = "/channel/ch1";

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  state: StoatRtcState;
}

/** The readers over injected doubles */
const createHarness = (
  parts: {
    rtc?: StoatRtcView | null | undefined;
    pathname?: () => string;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  if (parts.rtc !== undefined) globals.__stoatRtc = parts.rtc;

  const state = createStoatRtcState({
    globals: () => globals,
    pathname: parts.pathname ?? (() => ROUTE),
  });

  return { globals, state };
};

describe("the controller state", () => {
  test("state() reads the controller", () => {
    const { state } = createHarness({
      rtc: { state: () => "CONNECTED" },
    });

    expect(state.state()).toBe("CONNECTED");
  });

  test("no controller is null", () => {
    const { state } = createHarness();

    expect(state.state()).toBeNull();
  });

  test("a controller without state() is null", () => {
    const { state } = createHarness({ rtc: {} });

    expect(state.state()).toBeNull();
  });

  test("a state() that throws is null", () => {
    const { state } = createHarness({
      rtc: {
        state(): never {
          throw new Error("boom");
        },
      },
    });

    expect(state.state()).toBeNull();
  });

  test("globals() that throws is null", () => {
    const state = createStoatRtcState({
      globals: () => {
        throw new Error("boom");
      },
    });

    expect(state.state()).toBeNull();
  });
});

describe("inCall() and connecting()", () => {
  test("CONNECTED is a live call", () => {
    const { state } = createHarness({ rtc: { state: () => "CONNECTED" } });

    expect(state.inCall()).toBe(true);
    expect(state.connecting()).toBe(false);
  });

  test("CONNECTING is a call being set up", () => {
    const { state } = createHarness({ rtc: { state: () => "CONNECTING" } });

    expect(state.inCall()).toBe(false);
    expect(state.connecting()).toBe(true);
  });

  test("any other state is neither", () => {
    const { state } = createHarness({ rtc: { state: () => "IDLE" } });

    expect(state.inCall()).toBe(false);
    expect(state.connecting()).toBe(false);
  });

  test("no controller is neither", () => {
    const { state } = createHarness();

    expect(state.inCall()).toBe(false);
    expect(state.connecting()).toBe(false);
  });
});

describe("the channel id", () => {
  test("the channel's id", () => {
    const { state } = createHarness({
      rtc: { channel: () => ({ id: "ch1" }) },
    });

    expect(state.channelId()).toBe("ch1");
  });

  test("the store's id when the channel carries no id", () => {
    const { state } = createHarness({
      rtc: { channel: () => ({ _id: "ch2" }) },
    });

    expect(state.channelId()).toBe("ch2");
  });

  test("no channel is null", () => {
    const { state } = createHarness({ rtc: {} });

    expect(state.channelId()).toBeNull();
  });

  test("a channel() that returns null is null", () => {
    const { state } = createHarness({
      rtc: { channel: () => null },
    });

    expect(state.channelId()).toBeNull();
  });

  test("a channel() that throws is null", () => {
    const { state } = createHarness({
      rtc: {
        channel(): never {
          throw new Error("boom");
        },
      },
    });

    expect(state.channelId()).toBeNull();
  });
});

describe("the channel page", () => {
  test("an empty id never asks for the route", () => {
    const routes: string[] = [];
    const state = createStoatRtcState({
      globals: () => ({}),
      pathname: () => {
        routes.push("read");
        return ROUTE;
      },
    });

    expect(state.onChannelPage("")).toBe(true);
    expect(routes).toEqual([]);
  });

  test("null and undefined are the channel page", () => {
    const state = createHarness({ rtc: {} }).state;

    expect(state.onChannelPage(null)).toBe(true);
    expect(state.onChannelPage(undefined)).toBe(true);
  });

  test("a route carrying the id is the channel page", () => {
    const { state } = createHarness();

    expect(state.onChannelPage("ch1")).toBe(true);
  });

  test("a route that does not carry it is not", () => {
    const { state } = createHarness();

    expect(state.onChannelPage("ch9")).toBe(false);
  });

  test("a route that throws is the channel page", () => {
    const state = createStoatRtcState({
      globals: () => ({}),
      pathname: () => {
        throw new Error("boom");
      },
    });

    expect(state.onChannelPage("ch1")).toBe(true);
  });
});
