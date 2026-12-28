import { afterEach, describe, expect, test, vi } from "vitest";

import type { Client } from "../Client.js";
import { VoiceParticipant } from "../classes/VoiceParticipant.js";
import type { StoatVoiceAdminGlobals } from "../stoatVoiceAdminGlobals.js";
import { type UserVoiceState, handleEvent } from "./v1.js";

type Event = Parameters<typeof handleEvent>[1];

const channels = new Map<
  string,
  { voiceParticipants: Map<string, VoiceParticipant> }
>();

const client = {
  disposed: false,
  options: { debug: false },
  channels: {
    getOrPartial: (id: string) => {
      let channel = channels.get(id);
      if (!channel) {
        channel = { voiceParticipants: new Map() };
        channels.set(id, channel);
      }
      return channel;
    },
  },
} as unknown as Client;

const setReady = () => {};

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

describe("handleEvent publishes the client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * The window the trace and the admin core read the channel and the user off
   */
  const windowGlobals = (): StoatVoiceAdminGlobals => {
    const globals: StoatVoiceAdminGlobals = {};
    vi.stubGlobal("window", globals);
    return globals;
  };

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
