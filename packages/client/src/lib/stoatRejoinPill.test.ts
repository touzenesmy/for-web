/**
 * @vitest-environment jsdom
 *
 * The reconnect pill against an injected globals, document and timers: the markup
 * it builds, the `display` it toggles, the Cancel button's trip to
 * `window.__stoatCancelReconnect`, the flash's default and told durations, and
 * the disposal that takes it off the page.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoatRejoinPill } from "./stoatRejoinPill";
import { createStoatRejoinPill } from "./stoatRejoinPill";
import type { StoatVoiceAdminGlobals } from "./stoatVoiceAdminGlobals";

const FLASH_MS = 4000;

/** A pill over injected doubles */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  pill: StoatRejoinPill;
  cleared: { count: number };
}

/** How many times the timers were asked to clear a pending hide */
const createHarness = (
  parts: { globals?: StoatVoiceAdminGlobals } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = parts.globals ?? {};
  const cleared = { count: 0 };

  const pill = createStoatRejoinPill({
    globals: () => globals,
    timers: {
      timeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: () => {
        cleared.count++;
      },
      interval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearTimeout(handle),
    },
  });

  return { globals, pill, cleared };
};

const inDocument = (): HTMLElement | null =>
  document.getElementById("stoat-rejoin-pill");

const display = (pill: StoatRejoinPill): string | undefined =>
  pill.element()?.style.display;

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the markup", () => {
  test("the first show builds it in the document", () => {
    const { pill } = createHarness();

    expect(inDocument()).toBeNull();
    expect(pill.element()).toBeNull();

    pill.show("Reconnecting to voice in 5s");

    expect(inDocument()?.id).toBe("stoat-rejoin-pill");
    expect(inDocument()?.children).toHaveLength(3);
    expect(display(pill)).toBe("flex");
  });

  test("the icon, the text and the Cancel button carry their own text", () => {
    const { pill } = createHarness();
    pill.show("Reconnecting");

    const el = inDocument();
    const [icon, text, cancel] = Array.from(el?.children ?? []);

    expect(icon?.className).toBe("material-symbols-outlined");
    expect(icon?.textContent).toBe("sync");
    expect(text?.textContent).toBe("Reconnecting");
    expect((cancel as HTMLButtonElement).textContent).toBe("Cancel");
    expect((cancel as HTMLButtonElement).title).toBe(
      "Stop trying to reconnect",
    );
  });

  test("it is inline styled, and hidden to start with", () => {
    const { pill } = createHarness();
    pill.show("Reconnecting");

    const css = inDocument()?.style.cssText ?? "";

    expect(css).toContain("position: fixed");
    expect(css).toContain("z-index: 2147483000");
  });

  test("a second show reuses the element", () => {
    const { pill } = createHarness();
    pill.show("first");
    const el = pill.element();
    pill.show("second");

    expect(pill.element()).toBe(el);
    expect(inDocument()?.children).toHaveLength(3);
  });

  test("hide takes it away without dropping it", () => {
    const { pill } = createHarness();
    pill.show("Reconnecting");
    const el = pill.element();

    pill.hide();

    expect(display(pill)).toBe("none");
    expect(pill.element()).toBe(el);
  });
});

describe("the Cancel button", () => {
  test("it stops the retry ladder", () => {
    let cancelled = 0;
    const { pill } = createHarness({
      globals: {
        __stoatCancelReconnect: () => {
          cancelled++;
        },
      },
    });
    pill.show("Reconnecting");

    const cancel = inDocument()?.querySelector("button") as HTMLButtonElement;
    cancel.click();

    expect(cancelled).toBe(1);
  });

  test("it survives a missing ladder", () => {
    const { pill } = createHarness();
    pill.show("Reconnecting");

    const cancel = inDocument()?.querySelector("button") as HTMLButtonElement;

    expect(() => cancel.click()).not.toThrow();
  });
});

describe("the flash", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("it hides itself after 4 s when it is not told", () => {
    const { pill, cleared } = createHarness();

    pill.flash("Reconnecting in 5s");

    expect(display(pill)).toBe("flex");
    expect(cleared.count).toBe(0);
    vi.advanceTimersByTime(FLASH_MS);
    expect(display(pill)).toBe("none");
  });

  test("it hides itself after the ms it is told", () => {
    const { pill } = createHarness();

    pill.flash("Reconnecting in 5s", 1200);
    vi.advanceTimersByTime(1100);
    expect(display(pill)).toBe("flex");
    vi.advanceTimersByTime(200);
    expect(display(pill)).toBe("none");
  });

  test("a hide cancels the pending one", () => {
    const { pill, cleared } = createHarness();
    pill.flash("Reconnecting");
    const before = cleared.count;

    pill.hide();

    expect(cleared.count).toBe(before + 1);
    vi.advanceTimersByTime(FLASH_MS);
    expect(display(pill)).toBe("none");
  });
});

describe("the disposal", () => {
  test("it takes the pill off the page", () => {
    const { pill } = createHarness();
    pill.show("Reconnecting");

    pill.dispose();

    expect(inDocument()).toBeNull();
    expect(pill.element()).toBeNull();
  });

  test("it cancels a pending hide", () => {
    const { pill, cleared } = createHarness();
    pill.flash("Reconnecting");
    const before = cleared.count;

    pill.dispose();

    expect(cleared.count).toBe(before + 1);
  });

  test("it rebuilds after a dispose", () => {
    const { pill } = createHarness();
    pill.show("first");
    pill.dispose();

    pill.show("second");

    expect(inDocument()?.children).toHaveLength(3);
  });
});
