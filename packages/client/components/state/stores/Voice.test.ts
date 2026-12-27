import { describe, expect, test } from "vitest";

import type { State } from "..";

import { TypeVoice, Voice } from "./Voice";

describe("Voice store: joinOnDoubleClick", () => {
  const store = new Voice({} as State);

  test("is on by default", () => {
    expect(store.default().joinOnDoubleClick).toBe(true);
    expect(store.clean({}).joinOnDoubleClick).toBe(true);
  });

  test("keeps a stored boolean", () => {
    expect(store.clean({ joinOnDoubleClick: false }).joinOnDoubleClick).toBe(
      false,
    );
  });

  test("ignores values that are not booleans", () => {
    expect(
      store.clean({ joinOnDoubleClick: "false" as unknown as boolean })
        .joinOnDoubleClick,
    ).toBe(true);
  });
});

describe("Voice store: push to talk", () => {
  const store = new Voice({} as State);

  test("defaults to voice activity with a short release delay", () => {
    expect(store.clean({}).inputMode).toBe("voice_activity");
    expect(store.clean({}).pushToTalkReleaseDelay).toBe(200);
  });

  test("keeps valid values and drops bad ones", () => {
    expect(store.clean({ inputMode: "push_to_talk" }).inputMode).toBe(
      "push_to_talk",
    );
    expect(store.clean({ inputMode: "always" as never }).inputMode).toBe(
      "voice_activity",
    );
    expect(
      store.clean({ pushToTalkReleaseDelay: -5 }).pushToTalkReleaseDelay,
    ).toBe(200);
  });
});

describe("Voice store: soundboard volume", () => {
  const store = new Voice({} as State);

  test("is on by default", () => {
    expect(store.default().soundboardVolume).toBe(1);
    expect(store.clean({}).soundboardVolume).toBe(1);
  });

  test("keeps a stored number", () => {
    expect(store.clean({ soundboardVolume: 0.5 }).soundboardVolume).toBe(0.5);
  });

  test("clamps to the 0 to 2 range", () => {
    expect(store.clean({ soundboardVolume: -1 }).soundboardVolume).toBe(0);
    expect(store.clean({ soundboardVolume: 3 }).soundboardVolume).toBe(2);
  });

  test("ignores values that are not numbers", () => {
    expect(
      store.clean({ soundboardVolume: "1" as unknown as number })
        .soundboardVolume,
    ).toBe(1);
  });
});

describe("Voice store: soundboard mute", () => {
  const store = new Voice({} as State);

  test("is off by default", () => {
    expect(store.default().soundboardMuted).toBe(false);
    expect(store.clean({}).soundboardMuted).toBe(false);
  });

  test("keeps a stored boolean", () => {
    expect(store.clean({ soundboardMuted: true }).soundboardMuted).toBe(true);
  });

  test("ignores values that are not booleans", () => {
    expect(
      store.clean({ soundboardMuted: "true" as unknown as boolean })
        .soundboardMuted,
    ).toBe(false);
  });
});

describe("Voice store: soundboard accessors", () => {
  test("soundboard volume and mute round-trip through the store", () => {
    const stored: TypeVoice = new Voice({} as State).default();
    const store = new Voice({
      get: () => stored,
      set: (...args: unknown[]) => {
        const [path, value] = args.slice(2) as [keyof TypeVoice, unknown];
        stored[path] = value as never;
      },
    } as unknown as State);

    store.soundboardVolume = 0.5;
    expect(store.soundboardVolume).toBe(0.5);
    expect(stored.soundboardVolume).toBe(0.5);

    store.soundboardMuted = true;
    expect(store.soundboardMuted).toBe(true);
    expect(stored.soundboardMuted).toBe(true);
  });
});
