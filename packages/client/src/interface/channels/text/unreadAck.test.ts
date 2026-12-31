import { describe, expect, test } from "vitest";

import { shouldAckMention, shouldClearAnchor } from "./unreadAck";

const mentionedIds = new Set(["01MB07G6CQQVTQJT0M3HNSH8G9"]);
const anchor = "01MAQC6MGBWN916BXDVNJ5BQD7";

describe("shouldAckMention", () => {
  test("is true when the entry message is a pending mention", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: false,
        messageId: "01MB07G6CQQVTQJT0M3HNSH8G9",
        mentionedIds,
      }),
    ).toBe(true);
  });

  test("is false when positioned at the end", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: true,
        messageId: "01MB07G6CQQVTQJT0M3HNSH8G9",
        mentionedIds,
      }),
    ).toBe(false);
  });

  test("is false when the entry message is not a mention", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: false,
        messageId: anchor,
        mentionedIds,
      }),
    ).toBe(false);
  });

  test("is false when there are no pending mentions", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: false,
        messageId: "01MB07G6CQQVTQJT0M3HNSH8G9",
        mentionedIds: undefined,
      }),
    ).toBe(false);
  });

  test("is false when there is no entry message", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: false,
        messageId: undefined,
        mentionedIds,
      }),
    ).toBe(false);
  });
});

describe("shouldClearAnchor", () => {
  test("is true when the channel was just marked read with an anchor", () => {
    expect(shouldClearAnchor({ unread: false, anchor })).toBe(true);
  });

  test("is false when there is no anchor", () => {
    expect(shouldClearAnchor({ unread: false, anchor: undefined })).toBe(false);
  });

  test("is false while the channel is still unread", () => {
    expect(shouldClearAnchor({ unread: true, anchor })).toBe(false);
  });
});
