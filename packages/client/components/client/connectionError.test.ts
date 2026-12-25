/**
 * Unit tests for the connection error text the reconnecting UI draws.
 *
 * `events.lastError` holds whatever the client recorded before the socket dropped: a Stoat API
 * error, a browser `Event`, or a plain `Error`. The three shapes carry their text in different
 * places, and a message can hold a request URL with a token in it, an `Authorization` header, or
 * a pasted base64 payload. `sanitizeConnectionError` unwraps the envelope, picks the text, and
 * redacts what should not reach the screen.
 */
import { describe, expect, test } from "vitest";

import {
  MAX_ERROR_LENGTH,
  sanitizeConnectionError,
  unwrap,
} from "./connectionError";

describe("unwrapping", () => {
  test("a socket envelope keeps its kind and payload", () => {
    const data = { message: "socket" };
    expect(unwrap({ type: "socket", data })).toEqual({
      kind: "socket",
      data,
    });
  });

  test("revolt and protocol envelopes are unwrapped too", () => {
    expect(unwrap({ type: "revolt", data: "boom" })).toEqual({
      kind: "revolt",
      data: "boom",
    });
    expect(unwrap({ type: "protocol", data: "bad json" })).toEqual({
      kind: "protocol",
      data: "bad json",
    });
  });

  test("an envelope-shaped error the client did not record is left alone", () => {
    // The client's own `SocketError` marker uses the same shape
    expect(unwrap({ type: "SocketError" })).toEqual({
      kind: undefined,
      data: { type: "SocketError" },
    });
  });

  test("an envelope without a payload is left alone", () => {
    expect(unwrap({ type: "socket", type_: 1 })).toEqual({
      kind: undefined,
      data: { type: "socket", type_: 1 },
    });
  });

  test("a bare value is passed through", () => {
    expect(unwrap("Rate limited")).toEqual({
      kind: undefined,
      data: "Rate limited",
    });
    expect(unwrap(undefined)).toEqual({ kind: undefined, data: undefined });
  });
});

describe("drawing the message", () => {
  test("prefers the message over the reason", () => {
    expect(
      sanitizeConnectionError({
        type: "revolt",
        data: { message: "  Rate limited  ", reason: "Too many requests" },
      }),
    ).toBe("Rate limited");
  });

  test("falls back to the reason", () => {
    expect(
      sanitizeConnectionError({
        type: "revolt",
        data: { reason: "Too many requests" },
      }),
    ).toBe("Too many requests");
  });

  test("falls back to the type of an API or protocol error", () => {
    expect(
      sanitizeConnectionError({
        type: "protocol",
        data: { type: "SyntaxError" },
      }),
    ).toBe("SyntaxError");
  });

  test("does not draw the type of a socket event", () => {
    // A browser Event carries its own `type: "error"`, which is not a message
    expect(
      sanitizeConnectionError({ type: "socket", data: { type: "error" } }),
    ).toBe(undefined);
  });

  test("draws a bare string error", () => {
    expect(sanitizeConnectionError("  Failed to fetch  ")).toBe(
      "Failed to fetch",
    );
  });

  test("draws a plain object with a message", () => {
    expect(sanitizeConnectionError({ message: "Failed to fetch" })).toBe(
      "Failed to fetch",
    );
  });

  test("draws nothing when there is no text", () => {
    expect(sanitizeConnectionError(undefined)).toBe(undefined);
    expect(sanitizeConnectionError({ type: "socket", data: {} })).toBe(
      undefined,
    );
    expect(sanitizeConnectionError({ message: "   " })).toBe(undefined);
  });
});

describe("sanitizing", () => {
  test("collapses whitespace", () => {
    expect(sanitizeConnectionError({ message: "Failed to\n\tconnect" })).toBe(
      "Failed to connect",
    );
  });

  test("redacts a token in the query string", () => {
    expect(
      sanitizeConnectionError({
        message: "GET https://api.example.com/socket?access_token=abc123",
      }),
    ).toBe("GET https://api.example.com/socket?access_token=[redacted]");
  });

  test("redacts every secret-bearing parameter", () => {
    expect(
      sanitizeConnectionError({
        message: "https://api.example.com?api_key=abc&foo=bar&secret=shh",
      }),
    ).toBe(
      "https://api.example.com?api_key=[redacted]&foo=bar&secret=[redacted]",
    );
  });

  test("redacts a secret-bearing header", () => {
    expect(
      sanitizeConnectionError({
        message: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9",
      }),
    ).toBe("Authorization: [redacted]");
  });

  test("stops a header at the next comma", () => {
    expect(
      sanitizeConnectionError({
        message: "Cookie: session=abc, then a note",
      }),
    ).toBe("Cookie: [redacted], then a note");
  });

  test("redacts a long opaque run", () => {
    expect(
      sanitizeConnectionError({ message: `token ${"a".repeat(40)}` }),
    ).toBe("token [redacted]");
  });

  test("keeps a short run of the same characters", () => {
    expect(sanitizeConnectionError({ message: "token aaaa" })).toBe(
      "token aaaa",
    );
  });

  test("truncates a long message", () => {
    // The cut lands mid-word, so nothing is trimmed away before the ellipsis
    const message = "ab ".repeat(80).trim();
    const sanitized = sanitizeConnectionError({ message });

    expect(sanitized?.length).toBe(MAX_ERROR_LENGTH + 1);
    expect(sanitized?.startsWith("ab")).toBe(true);
    expect(sanitized?.endsWith("…")).toBe(true);
  });

  test("keeps a message that fits", () => {
    const message = "word ".repeat(20).trim();
    expect(sanitizeConnectionError({ message })).toBe(message);
  });
});
