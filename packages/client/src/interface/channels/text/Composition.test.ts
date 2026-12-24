import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";

const source = readFileSync(
  fileURLToPath(new URL("./Composition.tsx", import.meta.url)),
  "utf-8",
);

/**
 * The marker the messageLength function starts with in Composition.tsx
 */
const MARKER = "const messageLength = ";

/**
 * Lift the messageLength function out of the component source, skipping
 * strings so a semicolon inside quotes never ends the scan early
 */
function messageLengthSource(): string {
  const start = source.indexOf(MARKER);
  if (start === -1)
    throw new Error(`${MARKER} is missing from Composition.tsx`);
  let depth = 0;
  let i = start + MARKER.length;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      i++;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === "\\") i++;
        i++;
      }
    } else if (ch === ";" && depth === 0) {
      return source.slice(start + MARKER.length, i).trim();
    }
    i++;
  }
  throw new Error("messageLength is not terminated by a semicolon");
}

/**
 * Call messageLength against a fake draft store
 */
function evaluateMessageLength(draft: () => Record<string, unknown>): number {
  const evaluate = new Function(
    "draft",
    `return (${messageLengthSource()})`,
  ) as (draft: () => Record<string, unknown>) => () => number;
  return evaluate(draft)();
}

describe("Composition: messageLength", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("counts UTF-8 bytes, not UTF-16 units", () => {
    expect(evaluateMessageLength(() => ({ content: "abc" }))).toBe(3);
    expect(evaluateMessageLength(() => ({ content: "é" }))).toBe(2);
    expect(evaluateMessageLength(() => ({ content: "😀" }))).toBe(4);
  });

  test("missing or empty content counts as zero", () => {
    expect(evaluateMessageLength(() => ({ content: "" }))).toBe(0);
    expect(evaluateMessageLength(() => ({ content: undefined }))).toBe(0);
    expect(evaluateMessageLength(() => ({}))).toBe(0);
  });

  test("falls back to characters when the encoder is unavailable", () => {
    vi.stubGlobal(
      "TextEncoder",
      class {
        encode() {
          throw new TypeError("encode is unavailable");
        }
      },
    );
    expect(evaluateMessageLength(() => ({ content: "é" }))).toBe(1);
  });

  test("keeps the byte counter shape", () => {
    const fn = messageLengthSource();
    expect(fn).toContain("new TextEncoder().encode(");
    expect(fn).toContain('draft().content ?? ""');
    expect(fn).toContain("draft().content?.length ?? 0");
  });
});
