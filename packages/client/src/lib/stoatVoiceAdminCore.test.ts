/**
 * @vitest-environment jsdom
 *
 * The admin core and its dialog against injected globals, local storage, fetch
 * and document: the session token read, the four endpoints' methods and bodies,
 * the error a non-ok status throws, the two roster name lookups and the fallbacks
 * behind them, and the dialog's backdrop, its stylesheet, the three ways it closes
 * and the error card.
 */

import { afterEach, describe, expect, test } from "vitest";
import type {
  StoatVoiceAdminRequestInit,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import {
  createStoatVoiceAdminCore,
  createStoatVoiceAdminDialog,
} from "./stoatVoiceAdminCore";
import type {
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
} from "./stoatVoiceAdminGlobals";

/** The endpoint that answers */
interface Posted {
  url: string;
  init: StoatVoiceAdminRequestInit;
}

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

/** The auth `localStorage` the session token is read out of */
const auth = (token: string | null): StoatVoiceAdminStorage =>
  store(token === null ? null : JSON.stringify({ session: { token } }));

/** The response an injected fetch hands back */
const response = (
  over: { ok?: boolean; status?: number; json?: unknown } = {},
): StoatVoiceAdminResponse => ({
  ok: over.ok ?? over.status === undefined,
  status: over.status ?? 200,
  json: () => Promise.resolve(over.json),
});

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  posted: Posted[];
  core: ReturnType<typeof createStoatVoiceAdminCore>;
}

/** A core over injected doubles */
const createHarness = (
  parts: {
    globals?: StoatVoiceAdminGlobals;
    local?: StoatVoiceAdminStorage;
    fetch?: (
      url: string,
      init: StoatVoiceAdminRequestInit,
    ) => Promise<StoatVoiceAdminResponse>;
  } = {},
): Harness => {
  const globals: StoatVoiceAdminGlobals = parts.globals ?? {};
  const posted: Posted[] = [];

  const core = createStoatVoiceAdminCore({
    globals: () => globals,
    local: parts.local ?? auth("tok"),
    fetch:
      parts.fetch ??
      ((url, init) => {
        posted.push({ url, init });
        return Promise.resolve(response());
      }),
  });

  return { globals, posted, core };
};

/** The client the roster resolves through `window.__stoatState` */
const client = (
  over: Partial<StoatVoiceAdminGlobals["__stoatState"]> = {},
): StoatVoiceAdminGlobals["__stoatState"] => ({
  channels: { get: () => undefined },
  users: { get: () => undefined },
  ...over,
});

/** The last thing appended to the document */
const lastBackdrop = (): Element | null =>
  document.body.querySelector(".va-backdrop");

afterEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

describe("the session token", () => {
  test("it is read out of localStorage.auth and posted as a header", async () => {
    const { core, posted } = createHarness();

    await core.state();

    expect(posted[0].init.headers["X-Session-Token"]).toBe("tok");
  });

  test("an auth with no token counts as no session", async () => {
    const { core } = createHarness({
      local: store(JSON.stringify({ session: {} })),
    });

    await expect(core.state()).rejects.toThrow("no session");
  });
});

describe("the endpoints", () => {
  test("state() is a GET with no body", async () => {
    const { posted, core } = createHarness();

    await core.state();

    expect(posted[0].url).toBe("/voice-admin/state");
    expect(posted[0].init.method).toBe("GET");
    expect(posted[0].init.body).toBeUndefined();
    expect(posted[0].init.headers["X-Session-Token"]).toBe("tok");
    expect(posted[0].init.headers["Content-Type"]).toBe("application/json");
  });

  test("kick() posts the channel only when there is one", async () => {
    const { posted, core } = createHarness();

    await core.kick("chan", "user", 30);
    await core.kick(null, "user", 30);

    expect(posted[0].url).toBe("/voice-admin/kick");
    expect(JSON.parse(posted[0].init.body ?? "{}")).toEqual({
      channel: "chan",
      user: "user",
      seconds: 30,
    });
    expect(JSON.parse(posted[1].init.body ?? "{}")).toEqual({
      user: "user",
      seconds: 30,
    });
  });

  test("move() posts from only when there is one", async () => {
    const { posted, core } = createHarness();

    await core.move("chan", "to", "user");
    await core.move(null, "to", "user");

    expect(posted[0].url).toBe("/voice-admin/move");
    expect(JSON.parse(posted[0].init.body ?? "{}")).toEqual({
      from: "chan",
      to: "to",
      user: "user",
    });
    expect(JSON.parse(posted[1].init.body ?? "{}")).toEqual({
      to: "to",
      user: "user",
    });
  });

  test("deafen() posts server only when there is one", async () => {
    const { posted, core } = createHarness();

    await core.deafen("user", true, "server");
    await core.deafen("user", false);

    expect(posted[0].url).toBe("/voice-admin/server-deafen");
    expect(JSON.parse(posted[0].init.body ?? "{}")).toEqual({
      server: "server",
      user: "user",
      deafened: true,
    });
    expect(JSON.parse(posted[1].init.body ?? "{}")).toEqual({
      user: "user",
      deafened: false,
    });
  });

  test("no session throws instead of posting", async () => {
    const { posted, core } = createHarness({ local: store() });

    await expect(core.state()).rejects.toThrow("no session");
    expect(posted).toHaveLength(0);
  });

  test("an unparseable auth counts as no session", async () => {
    const { posted, core } = createHarness({ local: store("not json") });

    await expect(core.state()).rejects.toThrow("no session");
    expect(posted).toHaveLength(0);
  });

  test("a non-ok status throws the payload's error", async () => {
    const { core } = createHarness({
      fetch: () =>
        Promise.resolve(response({ status: 403, json: { error: "denied" } })),
    });

    await expect(core.state()).rejects.toThrow("denied");
  });

  test("a non-ok status with no error falls back to the status", async () => {
    const { core } = createHarness({
      fetch: () => Promise.resolve(response({ status: 503 })),
    });

    await expect(core.state()).rejects.toThrow("503");
  });
});

describe("the name lookups", () => {
  test("a channel is named off the store", () => {
    const { core } = createHarness({
      globals: {
        __stoatState: client({
          channels: { get: () => ({ name: "Voice" }) },
        }),
      },
    });

    expect(core.chanName("chan")).toBe("Voice");
  });

  test("a channel with no name falls back to its id", () => {
    const { core } = createHarness();

    expect(core.chanName("abcdef1234")).toBe("abcdef12…");
  });

  test("a channel the store cannot find falls back to its id", () => {
    const { core } = createHarness({
      globals: {
        __stoatState: client({
          channels: { get: () => ({ name: "" }) },
        }),
      },
    });

    expect(core.chanName("abcdef1234")).toBe("abcdef12…");
  });

  test("a lookup that throws falls back to the id", () => {
    const { core } = createHarness({
      globals: {
        __stoatState: {
          channels: {
            get(): never {
              throw new Error("boom");
            },
          },
          users: { get: () => undefined },
        },
      },
    });

    expect(core.chanName("abcdef1234")).toBe("abcdef12…");
  });

  test("a user prefers the display name", () => {
    const { core } = createHarness({
      globals: {
        __stoatState: client({
          users: { get: () => ({ displayName: "Sama", username: "sama" }) },
        }),
      },
    });

    expect(core.userName("user")).toBe("Sama");
  });

  test("a user with no display name falls back to their username", () => {
    const { core } = createHarness({
      globals: {
        __stoatState: client({ users: { get: () => ({ username: "sama" }) } }),
      },
    });

    expect(core.userName("user")).toBe("sama");
  });

  test("a user with neither falls back to their id", () => {
    const { core } = createHarness();

    expect(core.userName("abcdef1234")).toBe("abcdef12…");
  });
});

describe("the dialog", () => {
  const card = (): HTMLElement => {
    const el = document.createElement("div");
    el.className = "va-card";
    return el;
  };

  test("open wraps the card in a backdrop and injects the stylesheet once", () => {
    const dialog = createStoatVoiceAdminDialog();

    const first = dialog.open(card());
    dialog.open(card());

    expect(lastBackdrop()?.children).toHaveLength(1);
    expect(document.head.querySelectorAll("#va-css")).toHaveLength(1);
    expect(first?.className).toBe("va-backdrop");
  });

  test("Escape closes it", () => {
    const dialog = createStoatVoiceAdminDialog();
    dialog.open(card());

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(lastBackdrop()).toBeNull();
  });

  test("a pointerdown on the backdrop closes it", () => {
    const dialog = createStoatVoiceAdminDialog();
    dialog.open(card());

    lastBackdrop()?.dispatchEvent(new Event("pointerdown", { bubbles: true }));

    expect(lastBackdrop()).toBeNull();
  });

  test("a pointerdown on the card leaves it up", () => {
    const dialog = createStoatVoiceAdminDialog();
    const el = card();
    dialog.open(el);

    el.dispatchEvent(new Event("pointerdown", { bubbles: true }));

    expect(lastBackdrop()).not.toBeNull();
  });

  test("close() takes it away", () => {
    const dialog = createStoatVoiceAdminDialog();
    dialog.open(card());

    dialog.close();

    expect(lastBackdrop()).toBeNull();
  });

  test("mk builds an element with a class and its text", () => {
    const dialog = createStoatVoiceAdminDialog();

    const el = dialog.mk("p", "va-title", "hello");

    expect(el.className).toBe("va-title");
    expect(el.textContent).toBe("hello");
  });

  test("the error card carries a title, a message and a Close button", () => {
    const dialog = createStoatVoiceAdminDialog();

    dialog.error("Kick failed", "no session");

    const backdrop = lastBackdrop();
    expect(backdrop?.querySelector(".va-title")?.textContent).toBe(
      "Kick failed",
    );
    expect(backdrop?.querySelector(".va-sub")?.textContent).toBe("no session");
    const button = backdrop?.querySelector<HTMLButtonElement>(".va-btn");
    expect(button?.textContent).toBe("Close");
    button?.click();
    expect(lastBackdrop()).toBeNull();
  });

  test("mk and open throw without a document", () => {
    const dialog = createStoatVoiceAdminDialog({ document: null });

    expect(() => dialog.mk("p")).toThrow("no document");
    expect(dialog.open(document.createElement("div"))).toBeNull();
  });
});
