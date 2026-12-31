import { describe, expect, test, vi } from "vitest";

import type { Client } from "../Client";
import type { ChannelCollection } from "../collections/ChannelCollection";
import { ChannelUnreadCollection } from "../collections/ChannelUnreadCollection";
import { Channel } from "./Channel";

const CHANNEL = "01MA8MWVBVRSG7143RXGVKPRM5";
const LATEST = "01MB5575PPS6VZR8NTFQN3WMWZ";
const MENTION = "01MB07G6CQQVTQJT0M3HNSH8G9";
const OLDER = "01MAQC6MGBWN916BXDVNJ5BQD7";
const USER = "01MAKQ8KED1W7E4MDKVA5NXN8Z";

function setup(lastId: string | null, mentions: string[]) {
  const client = {
    api: { put: vi.fn() },
    user: { id: USER },
    options: { channelExclusiveMuted: () => false },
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
      getUnderlyingObject: () => ({
        id: CHANNEL,
        channelType: "TextChannel",
        lastMessageId: LATEST,
      }),
      client,
      closed: false,
    } as unknown as ChannelCollection,
    CHANNEL,
  );

  return { channel, channelUnreads, client };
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
