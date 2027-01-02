/**
 * Unit tests for the notification worker's exclusion list, and for the worker's
 * own call site: `message.systemMessage` is a model `SystemMessage`, so the type
 * the helper accepts has to take it without a cast.
 */
import type { SystemMessage } from "@stoat/lib";

import { describe, expect, test } from "vitest";

import { isQuietSystemMessage } from "./stoatNotify";

/**
 * Every other system message the API can send: each one still notifies
 */
const NOTIFYING = [
  "text",
  "user_added",
  "user_remove",
  "user_joined",
  "user_left",
  "user_kicked",
  "user_banned",
  "channel_renamed",
  "channel_description_changed",
  "channel_icon_changed",
  "channel_ownership_changed",
  "message_pinned",
  "message_unpinned",
] as const;

describe("isQuietSystemMessage", () => {
  test("ignores the voice 'started a call' card", () => {
    expect(isQuietSystemMessage({ type: "call_started" })).toBe(true);
  });

  test("does not ignore a message carrying no system message", () => {
    expect(isQuietSystemMessage(null)).toBe(false);
    expect(isQuietSystemMessage(undefined)).toBe(false);
    expect(isQuietSystemMessage({})).toBe(false);
    expect(isQuietSystemMessage({ type: undefined })).toBe(false);
  });

  test.each(NOTIFYING)("keeps notifying %s", (type) => {
    expect(isQuietSystemMessage({ type })).toBe(false);
  });

  test("does not match a type that merely contains 'call_started'", () => {
    expect(isQuietSystemMessage({ type: "call_started_call" })).toBe(false);
    expect(isQuietSystemMessage({ type: "user_call_started" })).toBe(false);
  });

  test("reads only the type", () => {
    const system: { type: string; by: string; finished_at: null } = {
      type: "call_started",
      by: "01ARZ3NDEK",
      finished_at: null,
    };
    expect(isQuietSystemMessage(system)).toBe(true);
  });
});

describe("the worker's call site", () => {
  /**
   * `onMessage` hands `message.systemMessage` straight over, which is a model
   * `SystemMessage` or nothing at all
   */
  const accept: (system: SystemMessage | undefined) => boolean =
    isQuietSystemMessage;

  test("accepts the message system message without a cast", () => {
    expect(accept).toBe(isQuietSystemMessage);
    expect(accept({ type: "call_started" } as SystemMessage)).toBe(true);
    expect(accept(undefined)).toBe(false);
  });
});
