import { describe, expect, test } from "vitest";

import { shouldAckMention, shouldShowBar } from "./unreadAck";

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
        focused: true,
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
        focused: true,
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
        focused: true,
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
        focused: true,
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
        focused: true,
      }),
    ).toBe(false);
  });

  test("is false when the window is unfocused", () => {
    expect(
      shouldAckMention({
        unread: true,
        atEnd: false,
        messageId: "01MB07G6CQQVTQJT0M3HNSH8G9",
        mentionedIds,
        focused: false,
      }),
    ).toBe(false);
  });
});

describe("shouldShowBar", () => {
  test("shows the bar while the channel is unread with an anchor", () => {
    expect(shouldShowBar({ unread: true, anchor })).toBe(true);
  });

  test("hides the bar once the channel is marked read, keeping the anchor", () => {
    expect(shouldShowBar({ unread: false, anchor })).toBe(false);
  });

  test("is false when there is no anchor", () => {
    expect(shouldShowBar({ unread: true, anchor: undefined })).toBe(false);
  });
});
