import { afterEach, describe, expect, test, vi } from "vitest";

import type { Client } from "../Client.js";
import { VoiceParticipant } from "../classes/VoiceParticipant.js";
import type { StoatVoiceAdminGlobals } from "../stoatVoiceAdminGlobals.js";
import { type UserVoiceState, handleEvent } from "./v1.js";

type Event = Parameters<typeof handleEvent>[1];

const channels = new Map<
  string,
  { id: string; voiceParticipants: Map<string, VoiceParticipant> }
>();

const client = {
  disposed: false,
  options: { debug: false },
  user: { id: "ME" },
  channels: {
    get: (id: string) => channels.get(id),
    getOrPartial: (id: string) => {
      let channel = channels.get(id);
      if (!channel) {
        channel = { id, voiceParticipants: new Map() };
        channels.set(id, channel);
      }
      return channel;
    },
    toList: () => [...channels.values()],
  },
} as unknown as Client;

const setReady = () => {};

/**
 * The window the trace and the admin core read the channel and the user off
 */
const windowGlobals = (): StoatVoiceAdminGlobals => {
  const globals: StoatVoiceAdminGlobals = {};
  vi.stubGlobal("window", globals);
  return globals;
};

function join(
  channelId: string,
  user: string,
  over: Partial<UserVoiceState> = {},
): Event {
  return {
    type: "VoiceChannelJoin",
    id: channelId,
    state: {
      id: user,
      joined_at: 1000,
      is_receiving: true,
      is_publishing: true,
      screensharing: false,
      camera: false,
      ...over,
    },
  };
}

function update(
  channelId: string,
  user: string,
  data: Partial<UserVoiceState>,
): Event {
  return {
    type: "UserVoiceStateUpdate",
    id: user,
    channel_id: channelId,
    data,
  };
}

function leave(channelId: string, user: string): Event {
  return { type: "VoiceChannelLeave", id: channelId, user };
}

function move(from: string, to: string): Event {
  return { type: "UserMoveVoiceChannel", node: "N", token: "T", from, to };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("handleEvent voice state", () => {
  test("update applies to an existing record", async () => {
    await handleEvent(client, join("CH1", "U1"), setReady);
    await handleEvent(
      client,
      update("CH1", "U1", { is_publishing: false }),
      setReady,
    );
    const record = channels.get("CH1")!.voiceParticipants.get("U1")!;
    expect(record.isPublishing()).toBe(false);
    expect(channels.get("CH1")!.voiceParticipants.size).toBe(1);
  });

  test("update before Join is stashed and drained by the Join", async () => {
    await handleEvent(
      client,
      update("CH2", "U2", { is_publishing: false }),
      setReady,
    );
    expect(channels.get("CH2")!.voiceParticipants.size).toBe(0);
    await handleEvent(client, join("CH2", "U2"), setReady);
    expect(
      channels.get("CH2")!.voiceParticipants.get("U2")!.isPublishing(),
    ).toBe(false);
  });

  test("stashed updates merge in arrival order, later keys override", async () => {
    await handleEvent(
      client,
      update("CH3", "U3", { is_publishing: false }),
      setReady,
    );
    await handleEvent(
      client,
      update("CH3", "U3", { is_receiving: false, is_publishing: true }),
      setReady,
    );
    await handleEvent(client, join("CH3", "U3"), setReady);
    const record = channels.get("CH3")!.voiceParticipants.get("U3")!;
    expect(record.isPublishing()).toBe(true);
    expect(record.isReceiving()).toBe(false);
  });

  test("drain is addressed per channel and user", async () => {
    await handleEvent(
      client,
      update("CH-A", "U1", { is_publishing: false }),
      setReady,
    );
    await handleEvent(client, join("CH-A", "U2"), setReady);
    expect(
      channels.get("CH-A")!.voiceParticipants.get("U2")!.isPublishing(),
    ).toBe(true);
    await handleEvent(client, join("CH-B", "U1"), setReady);
    expect(
      channels.get("CH-B")!.voiceParticipants.get("U1")!.isPublishing(),
    ).toBe(true);
    await handleEvent(client, join("CH-A", "U1"), setReady);
    expect(
      channels.get("CH-A")!.voiceParticipants.get("U1")!.isPublishing(),
    ).toBe(false);
  });

  test("replayed Join with the same joined_at keeps the existing record", async () => {
    await handleEvent(client, join("CH5", "U5"), setReady);
    const first = channels.get("CH5")!.voiceParticipants.get("U5");
    await handleEvent(client, join("CH5", "U5"), setReady);
    expect(channels.get("CH5")!.voiceParticipants.get("U5")).toBe(first);
  });

  test("newer session replaces the record", async () => {
    await handleEvent(client, join("CH6", "U6"), setReady);
    const first = channels.get("CH6")!.voiceParticipants.get("U6");
    await handleEvent(client, join("CH6", "U6", { joined_at: 2000 }), setReady);
    const second = channels.get("CH6")!.voiceParticipants.get("U6");
    expect(second).not.toBe(first);
    expect(second!.joinedAt.getTime()).toBe(2000);
  });

  test("older replay keeps the newer record", async () => {
    await handleEvent(client, join("CH7", "U7", { joined_at: 2000 }), setReady);
    const newer = channels.get("CH7")!.voiceParticipants.get("U7");
    await handleEvent(client, join("CH7", "U7", { joined_at: 1000 }), setReady);
    expect(channels.get("CH7")!.voiceParticipants.get("U7")).toBe(newer);
  });

  test("leave removes the record", async () => {
    await handleEvent(client, join("CH8", "U8"), setReady);
    await handleEvent(client, leave("CH8", "U8"), setReady);
    expect(channels.get("CH8")!.voiceParticipants.size).toBe(0);
  });

  test("update after Leave does not recreate the record", async () => {
    await handleEvent(client, join("CH9", "U9"), setReady);
    await handleEvent(client, leave("CH9", "U9"), setReady);
    expect(channels.get("CH9")!.voiceParticipants.size).toBe(0);
    await handleEvent(
      client,
      update("CH9", "U9", { is_publishing: false }),
      setReady,
    );
    expect(channels.get("CH9")!.voiceParticipants.size).toBe(0);
    await handleEvent(client, join("CH9", "U9", { joined_at: 2000 }), setReady);
    expect(
      channels.get("CH9")!.voiceParticipants.get("U9")!.isPublishing(),
    ).toBe(false);
  });

  test("pending updates drain onto a rejoin", async () => {
    await handleEvent(client, join("CH10", "U10"), setReady);
    await handleEvent(client, leave("CH10", "U10"), setReady);
    await handleEvent(
      client,
      update("CH10", "U10", { is_publishing: false, is_receiving: false }),
      setReady,
    );
    await handleEvent(
      client,
      join("CH10", "U10", { joined_at: 2000 }),
      setReady,
    );
    const record = channels.get("CH10")!.voiceParticipants.get("U10")!;
    expect(record.isPublishing()).toBe(false);
    expect(record.isReceiving()).toBe(false);
  });

  test("stashed updates expire after the TTL", async () => {
    vi.useFakeTimers();
    await handleEvent(
      client,
      update("CH11", "U11", { is_publishing: false }),
      setReady,
    );
    vi.advanceTimersByTime(30_001);
    await handleEvent(client, join("CH11", "U11"), setReady);
    expect(
      channels.get("CH11")!.voiceParticipants.get("U11")!.isPublishing(),
    ).toBe(true);
    vi.useRealTimers();
  });

  test("cap evicts the oldest stashed updates", async () => {
    for (let i = 0; i < 65; i++) {
      await handleEvent(
        client,
        update("CH12", `user_${i}`, { is_publishing: false }),
        setReady,
      );
    }
    await handleEvent(client, join("CH12", "user_0"), setReady);
    expect(
      channels.get("CH12")!.voiceParticipants.get("user_0")!.isPublishing(),
    ).toBe(true);
    await handleEvent(client, join("CH12", "user_64"), setReady);
    expect(
      channels.get("CH12")!.voiceParticipants.get("user_64")!.isPublishing(),
    ).toBe(false);
  });
});

describe("handleEvent voice admin deltas", () => {
  test("Join drops the user from the other channels", async () => {
    windowGlobals();
    await handleEvent(client, join("CH-J1", "U1"), setReady);
    await handleEvent(client, join("CH-J2", "U1"), setReady);
    expect(channels.get("CH-J2")!.voiceParticipants.size).toBe(1);
    await handleEvent(client, join("CH-J1", "U1"), setReady);
    expect(channels.get("CH-J1")!.voiceParticipants.size).toBe(1);
    expect(channels.get("CH-J2")!.voiceParticipants.size).toBe(0);
  });

  test("update drops the user from the other channels", async () => {
    windowGlobals();
    await handleEvent(client, join("CH-K1", "U1"), setReady);
    await handleEvent(client, join("CH-K2", "U1"), setReady);
    await handleEvent(
      client,
      update("CH-K2", "U1", { is_publishing: false }),
      setReady,
    );
    expect(channels.get("CH-K1")!.voiceParticipants.size).toBe(0);
    expect(
      channels.get("CH-K2")!.voiceParticipants.get("U1")!.isPublishing(),
    ).toBe(false);
  });

  test("a stale self update drops the entry before the hooks", async () => {
    const globals = windowGlobals();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }) };
    globals.__stoatLeftAt = { "CH-OLD": Date.now() };
    globals.__stoatTrace = vi.fn();
    globals.__stoatServerFlagSync = vi.fn();
    globals.__stoatServerMuteRefresh = vi.fn();
    globals.__stoatServerDeafenRefresh = vi.fn();
    await handleEvent(client, join("CH-OLD", "ME"), setReady);
    await handleEvent(
      client,
      update("CH-OLD", "ME", { is_publishing: false }),
      setReady,
    );
    expect(channels.get("CH-OLD")!.voiceParticipants.size).toBe(0);
    expect(globals.__stoatTrace).toHaveBeenCalledWith("event:stale", {
      channel: "CH-OLD",
      data: { is_publishing: false },
      cur: "CH-RTC",
    });
    expect(globals.__stoatServerFlagSync).not.toHaveBeenCalled();
    expect(globals.__stoatServerMuteRefresh).not.toHaveBeenCalled();
    expect(globals.__stoatServerDeafenRefresh).not.toHaveBeenCalled();
  });

  test("the stale window expires after ten seconds", async () => {
    const globals = windowGlobals();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }) };
    globals.__stoatLeftAt = { "CH-AGE": Date.now() };
    vi.useFakeTimers();
    vi.advanceTimersByTime(10_001);
    await handleEvent(client, join("CH-AGE", "ME"), setReady);
    await handleEvent(
      client,
      update("CH-AGE", "ME", { is_publishing: false }),
      setReady,
    );
    vi.useRealTimers();
    expect(channels.get("CH-AGE")!.voiceParticipants.size).toBe(1);
    expect(
      channels.get("CH-AGE")!.voiceParticipants.get("ME")!.isPublishing(),
    ).toBe(false);
  });

  test("an update for the channel we are in is never stale", async () => {
    const globals = windowGlobals();
    globals.__stoatRtc = { channel: () => ({ id: "CH-CUR" }) };
    globals.__stoatLeftAt = { "CH-CUR": Date.now() };
    await handleEvent(client, join("CH-CUR", "ME"), setReady);
    await handleEvent(
      client,
      update("CH-CUR", "ME", { is_publishing: false }),
      setReady,
    );
    expect(channels.get("CH-CUR")!.voiceParticipants.size).toBe(1);
    expect(
      channels.get("CH-CUR")!.voiceParticipants.get("ME")!.isPublishing(),
    ).toBe(false);
  });

  test("a self update traces the roster", async () => {
    const globals = windowGlobals();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }) };
    globals.__stoatTrace = vi.fn();
    await handleEvent(client, join("CH-SELF", "ME"), setReady);
    await handleEvent(
      client,
      update("CH-SELF", "ME", { is_publishing: false }),
      setReady,
    );
    expect(globals.__stoatTrace).toHaveBeenCalledWith("event:self", {
      channel: "CH-SELF",
      data: { is_publishing: false },
      roster: { receiving: true, publishing: false },
      cur: "CH-RTC",
      staleSelf: false,
    });
  });

  test("a self update with no roster record traces self-no-roster", async () => {
    const globals = windowGlobals();
    globals.__stoatRtc = { channel: () => ({ id: "CH-EMPTY" }) };
    globals.__stoatTrace = vi.fn();
    await handleEvent(
      client,
      update("CH-EMPTY", "ME", { is_publishing: false }),
      setReady,
    );
    expect(globals.__stoatTrace).toHaveBeenCalledWith("event:self", {
      channel: "CH-EMPTY",
      data: { is_publishing: false },
      roster: null,
      cur: "CH-EMPTY",
      staleSelf: false,
    });
    expect(globals.__stoatTrace).toHaveBeenCalledWith("event:self-no-roster", {
      channel: "CH-EMPTY",
    });
  });

  test("a self move-join follows once a second", async () => {
    const globals = windowGlobals();
    const moved = vi.fn();
    const connect = vi.fn();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }), connect };
    globals.__stoatMoved = moved;
    await handleEvent(client, join("CH-MV", "OTHER"), setReady);
    await handleEvent(
      client,
      update("CH-MV", "ME", { is_publishing: false }),
      setReady,
    );
    expect(moved).toHaveBeenCalledTimes(1);
    expect(moved).toHaveBeenCalledWith(channels.get("CH-MV"), "CH-MV");
    expect(connect).toHaveBeenCalledWith(channels.get("CH-MV"), undefined);
    expect(globals.__stoatMoveTo?.id).toBe("CH-MV");
    await handleEvent(
      client,
      update("CH-MV", "ME", { is_receiving: false }),
      setReady,
    );
    expect(moved).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    vi.advanceTimersByTime(1_000);
    await handleEvent(
      client,
      update("CH-MV", "ME", { camera: true }),
      setReady,
    );
    vi.useRealTimers();
    expect(moved).toHaveBeenCalledTimes(2);
  });

  test("the move event follows the private move once a second", async () => {
    const globals = windowGlobals();
    const moved = vi.fn();
    const connect = vi.fn();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }), connect };
    globals.__stoatMoved = moved;
    globals.__stoatTrace = vi.fn();
    await handleEvent(client, join("CH-DST", "OTHER"), setReady);
    await handleEvent(client, move("CH-RTC", "CH-DST"), setReady);
    expect(globals.__stoatTrace).toHaveBeenCalledWith("event:move", {
      source: "private",
      from: "CH-RTC",
      to: "CH-DST",
    });
    expect(moved).toHaveBeenCalledWith(channels.get("CH-DST"), "CH-DST");
    expect(connect).toHaveBeenCalledWith(channels.get("CH-DST"), undefined);
    expect(globals.__stoatMoveTo?.id).toBe("CH-DST");
    await handleEvent(client, move("CH-RTC", "CH-DST"), setReady);
    expect(moved).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    vi.advanceTimersByTime(1_000);
    await handleEvent(client, move("CH-RTC", "CH-DST"), setReady);
    vi.useRealTimers();
    expect(moved).toHaveBeenCalledTimes(2);
  });

  test("the move event ignores other sources and same-channel targets", async () => {
    const globals = windowGlobals();
    const moved = vi.fn();
    globals.__stoatRtc = { channel: () => ({ id: "CH-RTC" }) };
    globals.__stoatMoved = moved;
    await handleEvent(client, join("CH-OTHER2", "OTHER"), setReady);
    await handleEvent(client, move("CH-OTHER1", "CH-OTHER2"), setReady);
    expect(moved).not.toHaveBeenCalled();
    await handleEvent(client, move("CH-RTC", "CH-RTC"), setReady);
    expect(moved).not.toHaveBeenCalled();
  });

  test("an update runs the server flag hooks", async () => {
    const globals = windowGlobals();
    globals.__stoatServerFlagSync = vi.fn();
    globals.__stoatServerMuteRefresh = vi.fn();
    globals.__stoatServerDeafenRefresh = vi.fn();
    await handleEvent(client, join("CH-HOOK", "U1"), setReady);
    expect(globals.__stoatServerFlagSync).not.toHaveBeenCalled();
    await handleEvent(
      client,
      update("CH-HOOK", "U1", { is_publishing: false }),
      setReady,
    );
    expect(globals.__stoatServerFlagSync).toHaveBeenCalledTimes(1);
    expect(globals.__stoatServerMuteRefresh).toHaveBeenCalledTimes(1);
    expect(globals.__stoatServerDeafenRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("handleEvent publishes the client", () => {
  test("every event hands the client to the window", async () => {
    const globals = windowGlobals();

    await handleEvent(client, join("CH1", "U1"), setReady);

    expect(globals.__stoatState).toBe(client);
  });

  test("a disposed client is published before the bail", async () => {
    const globals = windowGlobals();
    const disposed = { ...client, disposed: true } as unknown as Client;

    await handleEvent(disposed, join("CH99", "U1"), setReady);

    expect(globals.__stoatState).toBe(disposed);
    expect(channels.get("CH99")?.voiceParticipants.size ?? 0).toBe(0);
  });
});
