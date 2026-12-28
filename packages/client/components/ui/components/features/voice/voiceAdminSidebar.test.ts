import type { VoiceParticipant } from "@stoat/lib";
import type { StoatVoiceAdminGlobals } from "@stoat/lib/stoatVoiceAdminGlobals";
import { describe, expect, test, vi } from "vitest";

import { voiceAdminDeafened } from "./voiceAdminSidebar";

function participant(isReceiving: boolean): VoiceParticipant {
  return { isReceiving: () => isReceiving } as unknown as VoiceParticipant;
}

describe("voiceAdminDeafened", () => {
  test("no channel reads as not deafened and traces nothing", () => {
    const trace = vi.fn();
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => null },
      __stoatTrace: trace,
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
    expect(trace).not.toHaveBeenCalled();
  });

  test("the roster entry is the source of truth when the channel keeps one", () => {
    const trace = vi.fn();
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }) },
      __stoatState: {
        channels: {
          get: () => ({
            voiceParticipants: new Map([["u1", participant(false)]]),
          }),
        },
      },
      __stoatTrace: trace,
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(true);
    expect(trace).toHaveBeenCalledWith("icon:deafened", {
      user: "u1",
      value: true,
      roster: true,
      channel: "ch",
    });
    expect(globals.__stoatIconLast?.u1).toBe(true);
  });

  test("a roster entry that is receiving reads as not deafened", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }) },
      __stoatState: {
        channels: {
          get: () => ({
            voiceParticipants: new Map([["u1", participant(true)]]),
          }),
        },
      },
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
  });

  test("the local user's own deafen state covers a user with no roster entry", () => {
    const trace = vi.fn();
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }), deafen: () => true },
      __stoatState: { channels: { get: () => ({}) } },
      __stoatSelfId: () => "u1",
      __stoatTrace: trace,
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(true);
    expect(trace).toHaveBeenCalledWith("icon:deafened", {
      user: "u1",
      value: true,
      roster: false,
      channel: "ch",
    });
  });

  test("the local participant's identity covers a user with no roster entry", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: {
        channel: () => ({ id: "ch" }),
        deafen: () => true,
        room: () => ({ localParticipant: { identity: "u1" } }),
      },
      __stoatState: { channels: { get: () => ({}) } },
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(true);
  });

  test("a local participant with another identity does not deafen the user", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: {
        channel: () => ({ id: "ch" }),
        deafen: () => true,
        room: () => ({ localParticipant: { identity: "u2" } }),
      },
      __stoatState: { channels: { get: () => ({}) } },
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
  });

  test("the deafen state must read true, not merely exist", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }), deafen: () => 1 },
      __stoatState: { channels: { get: () => ({}) } },
      __stoatSelfId: () => "u1",
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
  });

  test("the trace only fires when the value changes", () => {
    const trace = vi.fn();
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }) },
      __stoatState: {
        channels: {
          get: () => ({
            voiceParticipants: new Map([["u1", participant(false)]]),
          }),
        },
      },
      __stoatTrace: trace,
    };

    voiceAdminDeafened(globals, "u1");
    voiceAdminDeafened(globals, "u1");

    expect(trace).toHaveBeenCalledTimes(1);
  });

  test("a channel with only _id still traces under that channel id", () => {
    const trace = vi.fn();
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ _id: "ch2" }) },
      __stoatState: { channels: { get: () => ({}) } },
      __stoatTrace: trace,
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
    expect(trace).toHaveBeenCalledWith("icon:deafened", {
      user: "u1",
      value: false,
      roster: false,
      channel: "ch2",
    });
  });

  test("an empty user id still reads the local participant's state", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: {
        channel: () => ({ id: "ch" }),
        deafen: () => true,
        room: () => ({ localParticipant: { identity: "u1" } }),
      },
      __stoatState: { channels: { get: () => ({}) } },
    };

    expect(voiceAdminDeafened(globals, "")).toBe(true);
  });

  test("a channel that throws reads as not deafened", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: {
        channel: () => {
          throw new Error("no channel");
        },
      },
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(false);
  });

  test("a trace that throws still returns the value", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatRtc: { channel: () => ({ id: "ch" }) },
      __stoatState: {
        channels: {
          get: () => ({
            voiceParticipants: new Map([["u1", participant(false)]]),
          }),
        },
      },
      __stoatTrace: () => {
        throw new Error("ring full");
      },
    };

    expect(voiceAdminDeafened(globals, "u1")).toBe(true);
  });
});
