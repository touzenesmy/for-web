import { describe, expect, test } from "vitest";

import type { State } from "..";

import { Voice } from "./Voice";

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

  test("defaults to full volume and unmuted", () => {
    expect(store.default().soundboardVolume).toBe(1.0);
    expect(store.default().soundboardMuted).toBe(false);
    expect(store.clean({}).soundboardVolume).toBe(1.0);
    expect(store.clean({}).soundboardMuted).toBe(false);
  });

  test("clamps the stored volume to 0..2", () => {
    expect(store.clean({ soundboardVolume: 0.4 }).soundboardVolume).toBe(0.4);
    expect(store.clean({ soundboardVolume: -1 }).soundboardVolume).toBe(0);
    expect(store.clean({ soundboardVolume: 5 }).soundboardVolume).toBe(2);
    expect(
      store.clean({ soundboardVolume: "1" as unknown as number })
        .soundboardVolume,
    ).toBe(1.0);
  });

  test("keeps a stored mute boolean and ignores non-booleans", () => {
    expect(store.clean({ soundboardMuted: true }).soundboardMuted).toBe(true);
    expect(
      store.clean({ soundboardMuted: "yes" as unknown as boolean })
        .soundboardMuted,
    ).toBe(false);
  });
});
