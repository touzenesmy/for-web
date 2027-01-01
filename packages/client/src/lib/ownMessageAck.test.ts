/**
 * Unit tests for the own-message acknowledgement decision.
 *
 * The predicate is pure, so these run in the default node environment: a channel
 * that was fully read before the send, a channel whose read position sat behind
 * (other people's unread messages), the second pass over a message the read
 * position already sits at, and the missing read positions.
 */
import { describe, expect, test } from "vitest";

import { shouldAckOwnMessage } from "./ownMessageAck";

const LATEST = "01MB5575PPS6VZR8NTFQN3WMWZ";
const OLDER = "01MAQC6MGBWN916BXDVNJ5BQD7";
const SENT = "01MB7XAW1E3QTFRVBKJ8C1XNQWZD";

describe("the own-message acknowledgement", () => {
  test("a channel that was fully read acknowledges the message we sent", () => {
    expect(
      shouldAckOwnMessage({
        ackId: LATEST,
        lastMessageId: LATEST,
        messageId: SENT,
      }),
    ).toBe(true);
  });

  test("a channel whose read position sat behind does not acknowledge", () => {
    expect(
      shouldAckOwnMessage({
        ackId: OLDER,
        lastMessageId: LATEST,
        messageId: SENT,
      }),
    ).toBe(false);
  });

  test("the second pass over a message the read position sits at is a no-op", () => {
    // Whether the second pass is the Message event after a send, or a send after
    // the event, both sites capture the read position the first one left behind
    expect(
      shouldAckOwnMessage({
        ackId: SENT,
        lastMessageId: SENT,
        messageId: SENT,
      }),
    ).toBe(false);
  });

  test("a channel with no read position does not acknowledge", () => {
    expect(
      shouldAckOwnMessage({
        ackId: undefined,
        lastMessageId: LATEST,
        messageId: SENT,
      }),
    ).toBe(false);
    expect(
      shouldAckOwnMessage({
        ackId: undefined,
        lastMessageId: undefined,
        messageId: SENT,
      }),
    ).toBe(false);
  });
});
