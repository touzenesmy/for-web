import { describe, expect, test } from "vitest";

import { shouldRestoreScroll } from "./unreadAck";

describe("shouldRestoreScroll", () => {
  test("restores the cached position of a read channel", () => {
    expect(shouldRestoreScroll({ unread: false, atEnd: false })).toBe(true);
  });

  test("restores when the cached position was at the end", () => {
    expect(shouldRestoreScroll({ unread: false, atEnd: true })).toBe(true);
    expect(shouldRestoreScroll({ unread: true, atEnd: true })).toBe(true);
  });

  test("does not restore for an unread channel in the middle of its history", () => {
    expect(shouldRestoreScroll({ unread: true, atEnd: false })).toBe(false);
  });
});
