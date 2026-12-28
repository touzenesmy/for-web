/**
 * @vitest-environment jsdom
 *
 * The move notice and the toast against an injected document, timers, store and GET:
 * the pill the notice appends and removes once its `ms` have passed, the notice the move
 * raises and the fallback name, the reason read back from `/afk/last` and the four guards
 * on it, and what `dispose()` unwinds.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import type { StoatToast } from "./stoatToast";
import { createStoatToast } from "./stoatToast";
import type { StoatVoiceAdminRequestInit } from "./stoatVoiceAdminCore";
import type {
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** The endpoint the last move's reason is read from */
const AFK_LAST = "/voice-admin/afk/last";

/** The real timers, so `vi.useFakeTimers()` drives them */
const REAL_TIMERS: StoatVoiceAdminTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  interval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle),
};

/** A key/value store that remembers what it was given */
const store = (initial: string | null = null): StoatVoiceAdminStorage => {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};

/** The auth `localStorage` carrying the token */
const auth = (): StoatVoiceAdminStorage =>
  store(JSON.stringify({ session: { token: "tok", userId: "me" } }));

/** The pills in the document */
const pills = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".stoat-toast"),
];

/** The pill text, in document order */
const texts = (): string[] => pills().map((pill) => pill.textContent);

/** Drain the notice's chain, so the reason it read back is raised */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** Everything a test can assert against */
interface Harness {
  toast: StoatToast;
  posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }>;
}

/** What a harness is built over */
interface HarnessParts {
  document?: Document | null;
  ok?: boolean;
  status?: number;
  body?: unknown;
  jsonThrows?: boolean;
  fetchThrows?: boolean;
}

/** A notice over injected doubles, with the real jsdom document */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const posts: Array<{ url: string; init: StoatVoiceAdminRequestInit }> = [];

  vi.useFakeTimers();

  const toast = createStoatToast({
    document: parts.document === undefined ? document : parts.document,
    timers: REAL_TIMERS,
    local: auth(),
    fetch: (url, init) => {
      posts.push({ url, init });
      if (parts.fetchThrows) throw new Error("boom");
      return Promise.resolve({
        ok: parts.ok ?? true,
        status: parts.status ?? 200,
        json: () =>
          parts.jsonThrows
            ? Promise.reject(new Error("boom"))
            : Promise.resolve(parts.body),
      });
    },
  });

  return { toast, posts };
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the pill", () => {
  test("it is appended to the body", () => {
    const { toast } = createHarness();

    toast.toast("hi");

    expect(texts()).toEqual(["hi"]);
    const pill = pills()[0];
    expect(pill.style.position).toBe("fixed");
    expect(pill.style.bottom).toBe("24px");
    expect(pill.parentElement).toBe(document.body);
  });

  test("it is removed after 5 s", async () => {
    const { toast } = createHarness();

    toast.toast("hi");
    await vi.advanceTimersByTimeAsync(4999);
    expect(texts()).toEqual(["hi"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(texts()).toEqual([]);
  });

  test("the caller's own duration is honoured", async () => {
    const { toast } = createHarness();

    toast.toast("hi", 1234);
    await vi.advanceTimersByTimeAsync(1233);
    expect(texts()).toEqual(["hi"]);

    await vi.advanceTimersByTimeAsync(1);
    expect(texts()).toEqual([]);
  });

  test("two notices stack", () => {
    const { toast } = createHarness();

    toast.toast("first");
    toast.toast("second");

    expect(texts()).toEqual(["first", "second"]);
  });
});

describe("the move notice", () => {
  test("it names the channel and asks for the reason", async () => {
    const { toast, posts } = createHarness();

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
    expect(posts).toEqual([
      {
        url: AFK_LAST,
        init: {
          method: "GET",
          headers: { "X-Session-Token": "tok" },
          body: undefined,
        },
      },
    ]);
  });

  test("a channel with no name is named by its fallback", () => {
    const { toast } = createHarness();

    toast.moved({}, "ch1");
    toast.moved(null, "ch1");
    toast.moved({ name: "" }, "ch1");

    expect(texts()).toEqual([
      "You were moved to another channel",
      "You were moved to another channel",
      "You were moved to another channel",
    ]);
  });

  test("a fresh record for this channel raises the reason", async () => {
    const { toast } = createHarness({
      body: { reason: "AFK move", channel: "ch1", age: 1000 },
    });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual([
      "You were moved to voice",
      "AFK: AFK move (moved to voice)",
    ]);
  });
});

describe("the reason", () => {
  test("no reason raises no pill", async () => {
    const { toast } = createHarness({ body: { channel: "ch1", age: 1000 } });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("a record for another channel raises no pill", async () => {
    const { toast } = createHarness({
      body: { reason: "AFK move", channel: "ch2", age: 1000 },
    });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("a record older than a minute raises no pill", async () => {
    const { toast } = createHarness({
      body: { reason: "AFK move", channel: "ch1", age: 60001 },
    });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("an age that is not a number raises no pill", async () => {
    const { toast } = createHarness({
      body: { reason: "AFK move", channel: "ch1", age: "1000" },
    });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("a non-ok response raises no pill", async () => {
    const { toast } = createHarness({ ok: false, status: 404 });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("a json() that throws raises no pill", async () => {
    const { toast } = createHarness({ jsonThrows: true });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
  });

  test("a fetch that throws raises no pill", async () => {
    const { toast, posts } = createHarness({ fetchThrows: true });

    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual(["You were moved to voice"]);
    expect(posts).toHaveLength(1);
  });
});

describe("off the browser", () => {
  test("a null document raises nothing and still asks", async () => {
    const { toast, posts } = createHarness({ document: null });

    toast.toast("hi");
    toast.moved({ name: "voice" }, "ch1");
    await settle();

    expect(texts()).toEqual([]);
    expect(posts).toHaveLength(1);
  });
});

describe("dispose()", () => {
  test("it clears the removal timers", async () => {
    const { toast } = createHarness();

    toast.toast("hi");
    toast.moved({ name: "voice" }, "ch1");
    await settle();
    expect(texts()).toHaveLength(2);

    toast.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(texts()).toHaveLength(2);
  });
});
