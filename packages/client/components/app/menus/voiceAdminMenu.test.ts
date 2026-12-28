import type { ServerMember } from "@stoat/lib";
import type { StoatVoiceAdminGlobals } from "@stoat/lib/stoatVoiceAdminGlobals";
import { describe, expect, test, vi } from "vitest";

import { voiceAdminEntryWhens, voiceAdminGuard } from "./voiceAdminMenu";

interface FakeServer {
  id?: string;
  owner?: { self: boolean };
  havePermission?: (permission: string) => boolean;
}

function fakeMember(server: FakeServer | undefined): ServerMember {
  return { server } as unknown as ServerMember;
}

describe("voiceAdminGuard", () => {
  test("no member reads as no permission and stamps the record", () => {
    const globals: StoatVoiceAdminGlobals = {};

    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        undefined,
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(false);
    expect(globals.__vaLast).toEqual({
      self: false,
      mem: false,
      owner: false,
      perm: false,
      server: undefined,
      r: false,
    });
  });

  test("the server owner passes", () => {
    const globals: StoatVoiceAdminGlobals = {};

    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        fakeMember({ id: "s1", owner: { self: true } }),
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(true);
    expect(globals.__vaLast?.owner).toBe(true);
    expect(globals.__vaLast?.server).toBe("s1");
  });

  test("the permission passes and is recorded", () => {
    const globals: StoatVoiceAdminGlobals = {};

    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        fakeMember({ id: "s1", havePermission: () => true }),
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(true);
    expect(globals.__vaLast?.perm).toBe(true);
  });

  test("a server without the permission or the owner fails", () => {
    const globals: StoatVoiceAdminGlobals = {};

    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        fakeMember({ id: "s1" }),
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(false);
    expect(globals.__vaLast?.perm).toBe(false);
    expect(globals.__vaLast?.r).toBe(false);
  });

  test("a self user never passes", () => {
    const globals: StoatVoiceAdminGlobals = {};

    expect(
      voiceAdminGuard(
        globals,
        { self: true },
        fakeMember({ id: "s1", owner: { self: true } }),
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(false);
    expect(globals.__vaLast?.self).toBe(true);
    expect(globals.__vaLast?.owner).toBe(true);
    expect(globals.__vaLast?.r).toBe(false);
  });

  test("the mute guard reads MuteMembers, not MoveMembers", () => {
    const globals: StoatVoiceAdminGlobals = {};
    const member = fakeMember({
      id: "s1",
      havePermission: (permission) => permission === "MoveMembers",
    });

    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        member,
        "MoveMembers",
        "__vaLast",
      ),
    ).toBe(true);
    expect(
      voiceAdminGuard(
        globals,
        { self: false },
        member,
        "MuteMembers",
        "__vaLastM",
      ),
    ).toBe(false);
    expect(globals.__vaLastM?.perm).toBe(false);
  });

  test("a later mute pass leaves the move record alone", () => {
    const globals: StoatVoiceAdminGlobals = {};
    const member = fakeMember({ id: "s1", owner: { self: true } });

    voiceAdminGuard(
      globals,
      { self: false },
      member,
      "MoveMembers",
      "__vaLast",
    );
    voiceAdminGuard(
      globals,
      { self: false },
      member,
      "MuteMembers",
      "__vaLastM",
    );

    expect(globals.__vaLast?.r).toBe(true);
    expect(globals.__vaLastM?.r).toBe(true);
  });
});

describe("voiceAdminEntryWhens", () => {
  test("the move entries follow the move guard, watch and AFK their globals", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatCanMove: () => true,
      __stoatCanMute: () => false,
      __stoatWatch: {
        enabled: true,
        pins: new Set<string>(),
        _room: null,
        ok: () => false,
        setEnabled: () => true,
        info: () => ({}),
        desired: () => true,
        bind: () => undefined,
        shareOf: () => null,
        watchingUser: () => true,
        audioWanted: () => true,
        forgetDisabled: () => undefined,
        shareBySid: () => null,
        watch: () => undefined,
        unwatch: () => undefined,
        stopFor: vi.fn(),
        closeMenu: () => undefined,
        openMenu: () => undefined,
        shareTile: () => null,
        decorate: () => undefined,
        guardPub: () => undefined,
        sweep: () => undefined,
        tick: () => undefined,
      },
      __stoatAfkTarget: (userId) => userId === "u2",
      __stoatIsServerMuted: (userId) => userId === "u1",
      __stoatIsServerDeafened: () => false,
    };

    expect(voiceAdminEntryWhens(globals, "u1", "s1")).toEqual({
      move: true,
      disconnect: true,
      stopWatching: true,
      allowAfk: false,
      serverMute: false,
      serverUnmute: false,
      serverDeafen: false,
      serverUndeafen: false,
    });
  });

  test("the server entries show whichever flag the member does not have", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatCanMute: () => true,
      __stoatIsServerMuted: (userId) => userId === "u1",
      __stoatIsServerDeafened: () => true,
    };

    expect(voiceAdminEntryWhens(globals, "u1", "s1")).toEqual({
      move: false,
      disconnect: false,
      stopWatching: false,
      allowAfk: false,
      serverMute: false,
      serverUnmute: true,
      serverDeafen: false,
      serverUndeafen: true,
    });
  });

  test("empty globals read every entry as off", () => {
    expect(voiceAdminEntryWhens({}, "u1", undefined)).toEqual({
      move: false,
      disconnect: false,
      stopWatching: false,
      allowAfk: false,
      serverMute: false,
      serverUnmute: false,
      serverDeafen: false,
      serverUndeafen: false,
    });
  });

  test("a mute flag matching another user still shows server mute", () => {
    const globals: StoatVoiceAdminGlobals = {
      __stoatCanMute: () => true,
      __stoatIsServerMuted: (userId) => userId === "u2",
    };

    const whens = voiceAdminEntryWhens(globals, "u1", "s1");

    expect(whens.serverMute).toBe(true);
    expect(whens.serverUnmute).toBe(false);
  });
});
