/**
 * @vitest-environment jsdom
 *
 * The entry install for the desktop update UI: `index.tsx` imports
 * `./lib/stoatUpdate` for the side effect, so the module-load footer installs
 * `window.__stoatUpdate` while the bundle evaluates, the pill is on screen before
 * the first render, and the deploy-time `patch-update.js` sees the marker in the
 * entry and stands aside on a source build.
 *
 * Separate from `stoatUpdate.test.ts` because it re-imports the module through
 * `vi.resetModules()`. That file's `setup()` binds the statically imported
 * `installStoatUpdate`, and a fresh instance publishing its own
 * `window.__stoatUpdate` would short-circuit it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { StoatUpdateApi } from "./stoatUpdate";

const ID = "stoat-update-btn";

/**
 * The entry source, read the way `Composition.test.ts` reads its component. The
 * jsdom environment resolves `new URL` against the jsdom location, so this file
 * joins paths instead of resolving one.
 */
const entry = readFileSync(
  join(import.meta.dirname!, "..", "index.tsx"),
  "utf-8",
);

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setNative(native: unknown) {
  (window as unknown as { native: unknown }).native = native;
}

/** Drop the bridge the shell would publish, as a plain browser does */
function clearNative() {
  delete (window as unknown as { native?: unknown }).native;
}

const pill = () => document.getElementById(ID) as HTMLElement | null;
const label = () =>
  pill()?.querySelector(".stoat-update-label") as HTMLElement | null;

/** The shell's preload bridge, publishing a downloaded 1.6.10 release */
function bridge() {
  return {
    update: {
      state: vi.fn(() =>
        Promise.resolve({
          phase: "downloaded",
          current: "3.4.2",
          latest: "1.6.10",
        }),
      ),
      restart: vi.fn(),
    },
    versions: { desktop: () => "3.4.2" },
  };
}

/** Import a fresh copy of the module, the way the entry build evaluates it */
async function importFresh() {
  vi.resetModules();
  await import("./stoatUpdate");
}

beforeEach(() => {
  document.body.replaceChildren();
  document.head.replaceChildren();
  delete window.__stoatUpdate;
  clearNative();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the entry install", () => {
  test("installs on module load when the shell publishes a bridge", async () => {
    setNative(bridge());
    await importFresh();

    expect(window.__stoatUpdate).toBeDefined();
    await flush();
    expect(pill()).not.toBeNull();
    expect(label()?.textContent).toBe("Update 1.6.10");
  });

  test("keeps an earlier installation", async () => {
    const earlier: StoatUpdateApi = {
      refresh: () => undefined,
      phase: "idle",
      channel: "main",
      rollback: false,
      element: () => null,
      overlay: () => null,
      section: () => null,
    };
    window.__stoatUpdate = earlier;

    setNative(bridge());
    await importFresh();

    expect(window.__stoatUpdate).toBe(earlier);
    expect(pill()).toBeNull();
  });
});

describe("a browser with no bridge", () => {
  test("installs nothing on module load", async () => {
    await importFresh();

    expect(window.__stoatUpdate).toBeUndefined();
    expect(pill()).toBeNull();
  });

  test("installs nothing when the bridge has no state()", async () => {
    setNative({ update: {} });
    await importFresh();

    expect(window.__stoatUpdate).toBeUndefined();
    expect(pill()).toBeNull();
  });
});

describe("the entry import", () => {
  test("index.tsx imports the update UI", () => {
    expect(entry).toContain('import "./lib/stoatUpdate";');
  });
});
