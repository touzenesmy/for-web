/**
 * The build id plugin's hash over injected entries, and over the real client root:
 * the same tree hashes the same whatever order the walk returns, both the path and
 * the bytes take part, and the id is eight hex chars.
 */

import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";
import type { BuildStampEntry } from "./buildStamp.plugin";
import { buildStampId, collectBuildStampId } from "./buildStamp.plugin";

const root = fileURLToPath(new URL(".", import.meta.url));

/** One file */
const file = (path: string, text: string): BuildStampEntry => ({
  path,
  bytes: new TextEncoder().encode(text),
});

describe("buildStampId", () => {
  test("the same files hash the same whatever order they arrive in", () => {
    const a = buildStampId([file("src/a.ts", "a"), file("src/b.ts", "b")]);
    const b = buildStampId([file("src/b.ts", "b"), file("src/a.ts", "a")]);

    expect(a).toBe(b);
  });

  test("the path takes part, so the same bytes under two paths differ", () => {
    const a = buildStampId([file("src/a.ts", "same")]);
    const b = buildStampId([file("src/b.ts", "same")]);

    expect(a).not.toBe(b);
  });

  test("the bytes take part, so the same path under two contents differ", () => {
    const a = buildStampId([file("src/a.ts", "one")]);
    const b = buildStampId([file("src/a.ts", "two")]);

    expect(a).not.toBe(b);
  });

  test("the id is eight hex chars, and stable across calls", () => {
    const entries = [file("src/a.ts", "a"), file("src/b.ts", "b")];

    expect(buildStampId(entries)).toMatch(/^[0-9a-f]{8}$/);
    expect(buildStampId(entries)).toBe(buildStampId(entries));
  });
});

describe("collectBuildStampId", () => {
  test("the client root hashes to eight hex chars, twice over", () => {
    const first = collectBuildStampId(root);
    const second = collectBuildStampId(root);

    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(second).toBe(first);
  });
});
