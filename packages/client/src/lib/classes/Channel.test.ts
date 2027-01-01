import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Client } from "../Client";
import type { ChannelCollection } from "../collections/ChannelCollection";
import { ChannelUnreadCollection } from "../collections/ChannelUnreadCollection";
import { Channel } from "./Channel";

const CHANNEL = "01MA8MWVBVRSG7143RXGVKPRM5";
const LATEST = "01MB5575PPS6VZR8NTFQN3WMWZ";
const MENTION = "01MB07G6CQQVTQJT0M3HNSH8G9";
const OLDER = "01MAQC6MGBWN916BXDVNJ5BQD7";
const SENT = "01MB7XAW1E3QTFRVBKJ8C1XNQWZD";
const USER = "01MAKQ8KED1W7E4MDKVA5NXN8Z";

type Underlying = {
  id: string;
  channelType: string;
  lastMessageId: string | undefined;
};

function setup(
  lastId: string | null,
  mentions: string[],
  syncUnreads = true,
): {
  channel: Channel;
  channelUnreads: ChannelUnreadCollection;
  client: Client;
  underlying: Underlying;
} {
  const underlying: Underlying = {
    id: CHANNEL,
    channelType: "TextChannel",
    lastMessageId: LATEST,
  };

  const advance = (
    id: string,
    key: "lastMessageId",
    value: string | undefined,
  ): void => {
    if (id === CHANNEL) underlying[key] = value;
  };

  const client = {
    api: {
      put: vi.fn(),
      post: vi.fn(() => Promise.resolve({ _id: SENT })),
    },
    channels: { updateUnderlyingObject: advance },
    messages: { getOrCreate: vi.fn() },
    user: { id: USER },
    options: {
      channelExclusiveMuted: () => false,
      syncUnreads,
    },
  } as unknown as Client;

  const channelUnreads = new ChannelUnreadCollection(client);
  (
    client as unknown as { channelUnreads: ChannelUnreadCollection }
  ).channelUnreads = channelUnreads;

  channelUnreads.getOrCreate(CHANNEL, {
    _id: { channel: CHANNEL, user: USER },
    last_id: lastId,
    mentions,
  });

  const channel = new Channel(
    {
      getUnderlyingObject: () => underlying,
      updateUnderlyingObject: advance,
      client,
      closed: false,
    } as unknown as ChannelCollection,
    CHANNEL,
  );

  return { channel, channelUnreads, client, underlying };
}

describe("Channel", () => {
  test("is unread while a mention is pending", () => {
    const { channel } = setup(LATEST, [MENTION]);

    expect(channel.unread).toBe(true);
  });

  test("is unread while the read position is behind the latest message", () => {
    const { channel } = setup(OLDER, []);

    expect(channel.unread).toBe(true);
  });

  test("acknowledging clears the mention and advances the read position", async () => {
    const { channel, client } = setup(LATEST, [MENTION]);

    await channel.ack(undefined, true);

    expect(channel.unread).toBe(false);
    expect(client.api.put).toHaveBeenCalledWith(
      `/channels/${CHANNEL}/ack/${LATEST}`,
    );
  });

  test("acknowledging at a message stops the read position at that message", async () => {
    const { channel, client } = setup(OLDER, [MENTION]);

    await channel.ack(MENTION, true);

    expect(channel.unread).toBe(true);
    expect(client.api.put).toHaveBeenCalledWith(
      `/channels/${CHANNEL}/ack/${MENTION}`,
    );
  });

  test("acknowledging at a message clears the mentions up to that message", async () => {
    const { channel, channelUnreads } = setup(OLDER, [MENTION]);

    await channel.ack(MENTION, true);

    expect(channelUnreads.get(CHANNEL)!.messageMentionIds.size).toBe(0);
  });

  test("acknowledging at an older message still clears newer mentions", async () => {
    const newer = "01MB5575PPS6VZR8NTFQN3WMWZ";
    const { channel, channelUnreads } = setup(OLDER, [newer]);

    await channel.ack(MENTION, true);

    expect(channelUnreads.get(CHANNEL)!.messageMentionIds.size).toBe(0);
  });
});

describe("Channel.sendMessage", () => {
  // Channel.ack debounces the request, so the acknowledgement is only observable
  // once the timer fires
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("acknowledges the message it sent in a channel that was read", async () => {
    const { channel, channelUnreads, client } = setup(LATEST, []);

    await channel.sendMessage("hello");

    expect(channel.lastMessageId).toBe(SENT);
    expect(channelUnreads.get(CHANNEL)!.lastMessageId).toBe(SENT);
    expect(channel.unread).toBe(false);

    await vi.advanceTimersByTimeAsync(1500);

    expect(client.api.put).toHaveBeenCalledWith(
      `/channels/${CHANNEL}/ack/${SENT}`,
    );
  });

  test("leaves a channel with unread messages alone", async () => {
    const { channel, channelUnreads, client } = setup(OLDER, []);

    await channel.sendMessage("hello");

    expect(channel.lastMessageId).toBe(LATEST);
    expect(channelUnreads.get(CHANNEL)!.lastMessageId).toBe(OLDER);
    expect(channel.unread).toBe(true);

    await vi.advanceTimersByTimeAsync(1500);

    expect(client.api.put).not.toHaveBeenCalled();
  });

  test("does not acknowledge twice when the event already did", async () => {
    // The Message event handled the message first and moved the read position to
    // it, so the send finds nothing left to do
    const { channel, channelUnreads, client, underlying } = setup(SENT, []);
    underlying.lastMessageId = SENT;

    await channel.sendMessage("hello");

    expect(channelUnreads.get(CHANNEL)!.lastMessageId).toBe(SENT);
    expect(channel.lastMessageId).toBe(SENT);

    await vi.advanceTimersByTimeAsync(1500);

    expect(client.api.put).not.toHaveBeenCalled();
  });

  test("does not acknowledge when unread syncing is off", async () => {
    const { channel, channelUnreads, client } = setup(LATEST, [], false);

    await channel.sendMessage("hello");

    expect(channelUnreads.get(CHANNEL)!.lastMessageId).toBe(LATEST);
    expect(channel.lastMessageId).toBe(LATEST);

    await vi.advanceTimersByTimeAsync(1500);

    expect(client.api.put).not.toHaveBeenCalled();
  });
});
