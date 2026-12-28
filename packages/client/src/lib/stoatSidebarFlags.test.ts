/**
 * The sidebar flags against injected globals: the roster participant's two
 * accessors first, the live room's publication as the fallback, and the two false
 * defaults when nothing says otherwise.
 */

import { describe, expect, test } from "vitest";
import { createStoatSidebarFlags } from "./stoatSidebarFlags";
import type {
  StoatFlagChannelView,
  StoatRoomView,
  StoatRtcView,
  StoatSidebarFlags,
  StoatSidebarParticipantView,
  StoatSidebarPublicationView,
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceParticipantView,
  StoatWatchParticipantView,
} from "./stoatVoiceAdminGlobals";

/** The channel the roster asks the store for */
const CHANNEL = "ch1";

/** The user the participant row asks for */
const USER = "u1";

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  flags: (userId: string) => StoatSidebarFlags;
}

/** The flags over injected doubles */
const createHarness = (
  parts: {
    rtc?: StoatRtcView | null | undefined;
    state?: StoatStateView | null | undefined;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = {};
  if (parts.rtc !== undefined) globals.__stoatRtc = parts.rtc;
  if (parts.state !== undefined) globals.__stoatState = parts.state;

  return {
    globals,
    flags: createStoatSidebarFlags({ globals: () => globals }).flags,
  };
};

/** The roster channel view, over one participant map */
const channelView = (
  voiceParticipants: Map<string, StoatVoiceParticipantView> | null | undefined,
): StoatFlagChannelView => ({ voiceParticipants });

/** The store, over one channel view */
const storeView = (
  channel: StoatFlagChannelView | null | undefined,
): StoatStateView => ({
  channels: { get: (cid: string) => (cid === CHANNEL ? channel : null) },
});

/** A roster participant, over the two accessors */
const rosterParticipant = (
  parts: {
    isCamera?: () => unknown;
    isScreensharing?: () => unknown;
  } = {},
): StoatVoiceParticipantView => ({ ...parts });

/** The room, over a local participant and the remote roster */
const roomView = (
  parts: {
    local?: StoatSidebarParticipantView | null | undefined;
    remote?: Map<string, StoatWatchParticipantView> | null | undefined;
  } = {},
): StoatRoomView => ({
  localParticipant: parts.local ?? null,
  remoteParticipants: parts.remote ?? null,
});

/** A participant the room fallback can ask, over two publications */
const publications = (
  camera: StoatSidebarPublicationView | null,
  share: StoatSidebarPublicationView | null,
): StoatSidebarParticipantView => ({
  identity: USER,
  getTrackPublication: (source: string) =>
    source === "camera" ? camera : share,
});

/** A local participant that does not match, over the getter the room asks */
const otherLocal = (
  getTrackPublication: (source: string) => unknown,
): StoatSidebarParticipantView => ({
  identity: "someone-else",
  getTrackPublication,
});

/** A remote participant, carrying one identity and the getter */
const remoteParticipant = (
  sid: string,
  identity: string,
  getTrackPublication: (source: string) => unknown,
): StoatWatchParticipantView & StoatSidebarParticipantView => ({
  sid,
  identity,
  trackPublications: new Map(),
  getTrackPublication,
});

describe("the roster path", () => {
  test("both accessors true is true", () => {
    const { flags } = createHarness({
      rtc: { channel: () => ({ id: CHANNEL }) },
      state: storeView(
        channelView(
          new Map([
            [
              USER,
              rosterParticipant({
                isCamera: () => true,
                isScreensharing: () => true,
              }),
            ],
          ]),
        ),
      ),
    });

    expect(flags(USER)).toEqual({
      camera: true,
      screenshare: true,
    } satisfies StoatSidebarFlags);
  });

  test("accessors that say false are false", () => {
    const { flags } = createHarness({
      rtc: { channel: () => ({ id: CHANNEL }) },
      state: storeView(
        channelView(
          new Map([
            [
              USER,
              rosterParticipant({
                isCamera: () => false,
                isScreensharing: () => false,
              }),
            ],
          ]),
        ),
      ),
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a participant with neither accessor is false", () => {
    const { flags } = createHarness({
      rtc: { channel: () => ({ id: CHANNEL }) },
      state: storeView(channelView(new Map([[USER, rosterParticipant()]]))),
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("the channel id falls back to _id", () => {
    const { flags } = createHarness({
      rtc: { channel: () => ({ _id: CHANNEL }) },
      state: storeView(
        channelView(
          new Map([[USER, rosterParticipant({ isCamera: () => true })]]),
        ),
      ),
    });

    expect(flags(USER).camera).toBe(true);
  });

  test("the roster wins over the room", () => {
    const { flags } = createHarness({
      rtc: {
        channel: () => ({ id: CHANNEL }),
        room: () =>
          roomView({ local: publications({ track: {} }, { track: {} }) }),
      },
      state: storeView(
        channelView(
          new Map([
            [
              USER,
              rosterParticipant({
                isCamera: () => true,
                isScreensharing: () => false,
              }),
            ],
          ]),
        ),
      ),
    });

    expect(flags(USER)).toEqual({ camera: true, screenshare: false });
  });

  test("a store without the channel falls to the room", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: publications({ track: {} }, null) }),
      },
      state: storeView(null),
    });

    expect(flags(USER)).toEqual({ camera: true, screenshare: false });
  });

  test("a channel without a roster falls to the room", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: publications({ track: {} }, null) }),
      },
      state: storeView(channelView(null)),
    });

    expect(flags(USER).camera).toBe(true);
  });

  test("a channels.get that throws falls to the room", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: publications({ track: {} }, null) }),
      },
      state: {
        channels: {
          get(): never {
            throw new Error("boom");
          },
        },
      },
    });

    expect(flags(USER).camera).toBe(true);
  });

  test("an accessor that throws falls to the room", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: publications({ track: {} }, null) }),
      },
      state: storeView(
        channelView(
          new Map([
            [
              USER,
              rosterParticipant({
                isCamera(): never {
                  throw new Error("boom");
                },
                isScreensharing: () => true,
              }),
            ],
          ]),
        ),
      ),
    });

    expect(flags(USER)).toEqual({ camera: true, screenshare: false });
  });
});

describe("the live room", () => {
  test("the local participant's publications are the fallback", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: publications({ trackSid: "s1" }, { track: {} }),
          }),
      },
    });

    expect(flags(USER)).toEqual({
      camera: true,
      screenshare: true,
    } satisfies StoatSidebarFlags);
  });

  test("an empty id matches the local participant", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: otherLocal((source: string) =>
              source === "camera" ? { track: {} } : null,
            ),
            remote: new Map([
              ["remote-1", remoteParticipant("remote-1", "", () => null)],
            ]),
          }),
      },
    });

    expect(flags("")).toEqual({ camera: true, screenshare: false });
  });

  test("the remote scan matches on identity", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: otherLocal(() => null),
            remote: new Map([
              [
                "remote-1",
                remoteParticipant("remote-1", USER, (source: string) =>
                  source === "camera" ? { track: {} } : null,
                ),
              ],
            ]),
          }),
      },
    });

    expect(flags(USER)).toEqual({ camera: true, screenshare: false });
  });

  test("a muted publication is false", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: publications(
              { track: {}, isMuted: true },
              { track: {}, isMuted: true },
            ),
          }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a publication with no track and no trackSid is false", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: publications({}, {}) }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a getter that throws is false", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: {
              identity: USER,
              getTrackPublication(): never {
                throw new Error("boom");
              },
            },
          }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a getter that throws for one source only affects that flag", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: {
              identity: USER,
              getTrackPublication: (source: string) => {
                if (source === "camera") throw new Error("boom");
                return { track: {} };
              },
            },
          }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: true });
  });
});

describe("the defaults", () => {
  test("no controller is false", () => {
    const { flags } = createHarness();

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a controller without a channel or a room is false", () => {
    const { flags } = createHarness({ rtc: {} });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a room with no participant is false", () => {
    const { flags } = createHarness({
      rtc: { room: () => roomView({}) },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a local participant that does not match with no remote match is false", () => {
    const { flags } = createHarness({
      rtc: {
        room: () =>
          roomView({
            local: otherLocal(() => ({ track: {} })),
            remote: new Map([
              [
                "remote-1",
                remoteParticipant("remote-1", "someone-else", () => ({
                  track: {},
                })),
              ],
            ]),
          }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });

  test("a participant without the getter is false", () => {
    const { flags } = createHarness({
      rtc: {
        room: () => roomView({ local: { identity: USER } }),
      },
    });

    expect(flags(USER)).toEqual({ camera: false, screenshare: false });
  });
});
