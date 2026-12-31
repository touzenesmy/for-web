import { describe, expect, test } from "vitest";

import { shouldRestoreCache } from "./unreadAck";

describe("shouldRestoreCache", () => {
  test("restores the cached position of a read channel", () => {
    expect(shouldRestoreCache({ unread: false, atEnd: false })).toBe(true);
  });

  test("restores when the cached position was at the end", () => {
    expect(shouldRestoreCache({ unread: false, atEnd: true })).toBe(true);
    expect(shouldRestoreCache({ unread: true, atEnd: true })).toBe(true);
  });

  test("does not restore for an unread channel in the middle of its history", () => {
    expect(shouldRestoreCache({ unread: true, atEnd: false })).toBe(false);
  });
});
