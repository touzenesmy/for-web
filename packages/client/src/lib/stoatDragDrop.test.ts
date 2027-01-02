/**
 * @vitest-environment jsdom
 *
 * The sidebar drag-and-drop over injected globals, document, window, timers,
 * local storage and fetch: the participant row read off the avatar `src` and off
 * the roster when there is no avatar, the row walk and its four-step bound, the
 * pointer-down gate and the four window listeners it arms, the 6 px promotion,
 * the chip and its styles, the hover outline and its restore, the move POST and
 * its failure card, the click replay, the click swallow, the touch clone, and the
 * three document listeners `dispose()` unwinds.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoatDragDrop } from "./stoatDragDrop";
import { createStoatDragDrop } from "./stoatDragDrop";
import type {
  StoatVoiceAdminFetch,
  StoatVoiceAdminRequestInit,
  StoatVoiceAdminResponse,
} from "./stoatVoiceAdminCore";
import type {
  StoatActivityWindowView,
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimerHandle,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";

/** The endpoint that answered */
interface Posted {
  url: string;
  init: StoatVoiceAdminRequestInit;
}

/** A timer the module armed, with the handle it handed back */
interface TimerArm {
  fn: () => void;
  ms: number;
  handle: StoatVoiceAdminTimerHandle;
}

/** A listener the module put on the window, as it put it there */
interface WinListener {
  type: string;
  handler: (event: Event) => void;
  options: boolean | AddEventListenerOptions | undefined;
}

/** The participant row a test presses, as the parts it reads */
interface RowParts {
  li: HTMLElement;
  row: HTMLElement;
  target: Element;
  img: Element | null;
}

/** A channel of the store, as `canMove()` and `isCallable()` read it */
interface ChannelFixture {
  id: string;
  serverId?: string;
  voice?: boolean;
}

/** A roster user, as the row's name fallback matches them */
interface UserFixture {
  id: string;
  username?: string;
  displayName?: string;
}

/** The server `canMove()` asks about the MoveMembers permission */
interface ServerFixture {
  owner?: { self?: boolean } | null;
  havePermission?: (name: string) => unknown;
}

/** Everything a test can assert against */
interface Harness {
  globals: StoatVoiceAdminGlobals;
  view: StoatActivityWindowView;
  timers: StoatVoiceAdminTimers;
  fetch: StoatVoiceAdminFetch;
  posted: Posted[];
  timeouts: TimerArm[];
  added: WinListener[];
  removed: WinListener[];
  queue: StoatVoiceAdminResponse[];
  drag: StoatDragDrop;
}

/** The parts a test can inject */
interface HarnessParts {
  state?: StoatStateView;
  queue?: StoatVoiceAdminResponse[];
}

/** The 26-character id the avatar `src` carries */
const USER = "ABCDEFGHIJKLMNOP0123456789";

/** Every instance this file has built, so `afterEach` can unwind them */
const live: StoatDragDrop[] = [];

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

/** The store, with a channel whose own object carries the `voice` field when it
 * is a voice channel */
const stateOf = (
  over: {
    channels?: ChannelFixture[];
    users?: UserFixture[];
    server?: ServerFixture | null;
  } = {},
): StoatStateView => {
  const channels = over.channels ?? [];
  const users = over.users ?? [];
  const server: ServerFixture = over.server ?? { owner: { self: true } };
  return {
    channels: {
      get: (cid) => channels.find((c) => c.id === cid) ?? null,
      getUnderlyingObject: (cid) => {
        const found = channels.find((c) => c.id === cid);
        return found?.voice ? { voice: true } : {};
      },
      toList: () => channels,
    },
    users: {
      get: (uid) => users.find((u) => u.id === uid) ?? null,
      toList: () => users,
    },
    servers: { get: () => server },
  };
};

/** The store every test starts on: two voice channels, a text one, and a roster */
const defaultState = (): StoatStateView =>
  stateOf({
    channels: [
      { id: "c1", serverId: "s1", voice: true },
      { id: "c2", serverId: "s1", voice: true },
      { id: "c3", serverId: "s1" },
    ],
    users: [{ id: USER, username: "samy" }],
  });

/** One element matching a selector, as one type */
const as = <T extends Element>(selector: string): T | null =>
  document.querySelector(selector) as T | null;

/** The name element a pointer down lands on */
const nameEl = (): HTMLElement => {
  const target = document.querySelector<HTMLElement>(".name");
  if (!target) throw new Error("no participant row");
  return target;
};

/** The default participant row: the link, the row, the avatar and the name */
const rowOf = (): RowParts => {
  document.body.innerHTML =
    `<ul role="list"><li role="listitem">` +
    '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
    '<div class="row">' +
    `<img class="avatar" src="/api/users/${USER}/avatar">` +
    '<span class="name">samy</span>' +
    "</div></li></ul>";
  const li = as<HTMLElement>('li[role="listitem"]');
  const row = as<HTMLElement>(".row");
  const target = as<HTMLElement>(".name");
  if (!li || !row || !target) throw new Error("no participant row");
  return { li, row, target, img: as<Element>(".avatar") };
};

/** A further list item: a channel the pointer can be over */
const channelLi = (href: string): HTMLElement => {
  const li = document.createElement("li");
  li.setAttribute("role", "listitem");
  const link = document.createElement("a");
  link.setAttribute("href", href);
  li.append(link);
  document.body.append(li);
  return li;
};

/** A pointer down on a row */
const press = (target: Element, x: number, y: number, button = 0): void => {
  target.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button,
      clientX: x,
      clientY: y,
    }),
  );
};

/** A touch press on a row, as the touchstart the drag-and-drop listens for */
const tap = (target: Element, x = 0, y = 0): void => {
  const ev = new Event("touchstart", { bubbles: true });
  Object.defineProperty(ev, "touches", {
    value: [{ clientX: x, clientY: y }],
  });
  target.dispatchEvent(ev);
};

/** A pointer move, and the pointer up, on the window */
const move = (x: number, y: number): void => {
  window.dispatchEvent(
    new MouseEvent("pointermove", { clientX: x, clientY: y }),
  );
};

const release = (): void => {
  window.dispatchEvent(new MouseEvent("pointerup", { clientX: 0, clientY: 0 }));
};

/** A click on the row, as the app raises one after a pointer up */
const clickRow = (row: Element): void => {
  row.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
};

/** The chip the drag is following, if it put one up */
const chipOf = (): HTMLElement | null => {
  for (const el of Array.from(document.body.children)) {
    if (el instanceof HTMLElement && el.style.position === "fixed") {
      return el;
    }
  }
  return null;
};

/** The body one endpoint posted */
const bodyOf = (posted: Posted[], index: number): unknown =>
  JSON.parse(posted[index]?.init.body ?? "null");

/** Drain the microtask queue the async handlers post through */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** The drag-and-drop over injected doubles */
const createHarness = (parts: HarnessParts = {}): Harness => {
  const posted: Posted[] = [];
  const timeouts: TimerArm[] = [];
  const added: WinListener[] = [];
  const removed: WinListener[] = [];
  const queue: StoatVoiceAdminResponse[] = parts.queue ?? [];
  const globals: StoatVoiceAdminGlobals = {
    __stoatState: parts.state ?? defaultState(),
  };
  const timers: StoatVoiceAdminTimers = {
    timeout: (fn, ms) => {
      const arm: TimerArm = { fn, ms, handle: setTimeout(fn, ms) };
      timeouts.push(arm);
      return arm.handle;
    },
    clearTimeout: (handle) => clearTimeout(handle),
    interval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle),
  };
  const view: StoatActivityWindowView = {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    addEventListener: (type, handler, options) => {
      added.push({ type, handler, options });
      window.addEventListener(type, handler, options);
    },
    removeEventListener: (type, handler, options) => {
      removed.push({ type, handler, options });
      window.removeEventListener(type, handler, options);
    },
  };
  const fetchAdmin: StoatVoiceAdminFetch = (url, init) => {
    posted.push({ url, init });
    const next = queue.shift();
    return Promise.resolve(next ?? response());
  };
  const drag = createStoatDragDrop({
    globals: () => globals,
    window: view,
    timers,
    local: auth("tok"),
    fetch: fetchAdmin,
  });
  live.push(drag);

  return {
    globals,
    view,
    timers,
    fetch: fetchAdmin,
    posted,
    timeouts,
    added,
    removed,
    queue,
    drag,
  };
};

/** Another instance over the same doubles, so a test can spy on the document
 * before it registers */
const alsoOver = (h: Harness): StoatDragDrop => {
  const drag = createStoatDragDrop({
    globals: () => h.globals,
    window: h.view,
    timers: h.timers,
    local: auth("tok"),
    fetch: h.fetch,
  });
  live.push(drag);
  return drag;
};

/** The capture flag a document listener was added with */
const flagOf = (
  options: AddEventListenerOptions | boolean | undefined,
): unknown =>
  typeof options === "boolean" ? options : (options?.capture ?? false);

beforeEach(() => {
  vi.useFakeTimers();
  document.elementFromPoint = () => null;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const instance of live.splice(0)) instance.dispose();
  document.elementFromPoint = () => null;
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

describe("row(target)", () => {
  test("reads the user off the row's avatar src", () => {
    const { drag } = createHarness();
    const parts = rowOf();

    const info = drag.row(parts.target);

    expect(info?.userId).toBe(USER);
    expect(info?.from).toBe("c1");
    expect(info?.img).toBe(parts.img);
  });

  test("returns null when the list item has no channel link", () => {
    const { drag } = createHarness();
    document.body.innerHTML =
      '<ul role="list"><li role="listitem"><span class="name">samy</span></li></ul>';
    const target = as<HTMLElement>(".name");

    expect(target && drag.row(target)).toBeNull();
  });

  test("returns null when the target is inside the link, so the row is the channel", () => {
    const { drag } = createHarness();
    const parts = rowOf();
    const link = as<HTMLElement>(".chan");

    expect(link && drag.row(link)).toBeNull();
    expect(drag.row(parts.target)?.userId).toBe(USER);
  });

  test("returns null when the link carries no server segment", () => {
    const { drag } = createHarness();
    const link = as<HTMLElement>(".chan");
    link?.setAttribute("href", "/channel/c1");

    expect(drag.row(as<HTMLElement>(".name"))).toBeNull();
  });

  test("walks up to the node holding the avatar", () => {
    const { drag } = createHarness();
    document.body.innerHTML =
      '<ul role="list"><li role="listitem">' +
      '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
      '<div class="row">' +
      `<img class="avatar" src="/api/users/${USER}/avatar">` +
      '<span class="name">samy</span>' +
      "</div></li></ul>";
    const row = as<HTMLElement>(".row");

    const info = drag.row(as<HTMLElement>(".name"));

    expect(info?.row).toBe(row);
    expect(info?.li).toBe(as('li[role="listitem"]'));
  });

  test("bounds the walk at four levels and still reads the avatar", () => {
    const { drag } = createHarness();
    document.body.innerHTML =
      '<ul role="list"><li role="listitem">' +
      '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
      '<div class="l0">' +
      `<img class="avatar" src="/api/users/${USER}/avatar">` +
      '<div class="l1"><div class="l2"><div class="l3">' +
      '<span class="name">samy</span>' +
      "</div></div></div></div></li></ul>";
    const l0 = as<HTMLElement>(".l0");

    const info = drag.row(as<HTMLElement>(".name"));

    expect(info?.row).toBe(l0);
    expect(info?.img).toBe(as(".avatar"));
    expect(info?.userId).toBe(USER);
  });

  test("falls back to the roster when there is no avatar", () => {
    const { drag } = createHarness();
    document.body.innerHTML =
      '<ul role="list"><li role="listitem">' +
      '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
      '<span class="name">samy</span></li></ul>';
    const li = as<HTMLElement>('li[role="listitem"]');
    Object.defineProperty(li, "innerText", {
      value: "samy\n2 more",
      configurable: true,
    });

    const info = drag.row(li);

    expect(info?.userId).toBe(USER);
    expect(info?.img).toBeNull();
    expect(info?.row).toBe(li);
  });

  test("returns null when the roster holds no such name", () => {
    const { drag } = createHarness({
      state: stateOf({
        channels: [{ id: "c1", serverId: "s1", voice: true }],
        users: [{ id: "OTHERUSER0123456789ABCD", username: "someone" }],
      }),
    });
    document.body.innerHTML =
      '<ul role="list"><li role="listitem">' +
      '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
      '<span class="name">samy</span></li></ul>';
    const li = as<HTMLElement>('li[role="listitem"]');
    Object.defineProperty(li, "innerText", {
      value: "samy",
      configurable: true,
    });

    expect(drag.row(li)).toBeNull();
  });
});

describe("pointer down", () => {
  test("ignores a pointer down on a button other than the left", () => {
    const h = createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0, 2);

    expect(h.added).toEqual([]);
  });

  test("ignores a pointer down outside a participant row", () => {
    const h = createHarness();
    rowOf();

    press(document.body, 0, 0);

    expect(h.added).toEqual([]);
  });

  test("ignores a row whose channel the local user may not move out of", () => {
    const h = createHarness({
      state: stateOf({
        channels: [{ id: "c1", serverId: "s1", voice: true }],
        users: [{ id: USER, username: "samy" }],
        server: { owner: null, havePermission: () => false },
      }),
    });
    const parts = rowOf();

    press(parts.target, 0, 0);

    expect(h.added).toEqual([]);
  });

  test("arms the four window listeners in the capture phase", () => {
    const h = createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);

    expect(h.added.map((l) => l.type)).toEqual([
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
    ]);
    expect(h.added.map((l) => l.options)).toEqual([true, true, true, true]);
  });
});

describe("the drag", () => {
  test("does not promote below the threshold", () => {
    createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(2, 0);
    move(0, 4);

    expect(chipOf()).toBeNull();
    expect(document.body.style.userSelect).toBe("");
  });

  test("promotes past the threshold, disables selection on the body and follows the pointer", () => {
    createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);

    const chip = chipOf();
    expect(chip?.style.left).toBe("100px");
    expect(chip?.style.top).toBe("100px");
    expect(document.body.style.userSelect).toBe("none");
  });

  test("builds the chip from the row's avatar and the user's name", () => {
    createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(10, 0);

    const chip = chipOf();
    expect(chip?.querySelector("img")?.getAttribute("src")).toBe(
      `/api/users/${USER}/avatar`,
    );
    expect(chip?.querySelector("img")?.style.width).toBe("20px");
    expect(chip?.textContent).toBe("samy");
  });

  test("builds the chip without an avatar when the row had none", () => {
    createHarness({
      state: stateOf({
        channels: [{ id: "c1", serverId: "s1", voice: true }],
        users: [{ id: USER, displayName: "Samy" }],
      }),
    });
    document.body.innerHTML =
      '<ul role="list"><li role="listitem">' +
      '<a class="chan" href="/server/s1/channel/c1">c1</a>' +
      '<span class="name">Samy</span></li></ul>';
    const li = as<HTMLElement>('li[role="listitem"]');
    if (!li) throw new Error("no participant row");
    Object.defineProperty(li, "innerText", {
      value: "Samy",
      configurable: true,
    });

    press(li, 0, 0);
    move(10, 0);

    const chip = chipOf();
    expect(chip?.querySelector("img")).toBeNull();
    expect(chip?.textContent).toBe("Samy");
  });

  test("lays the chip out", () => {
    createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(10, 0);

    const chip = chipOf();
    expect(chip?.style.position).toBe("fixed");
    expect(chip?.style.zIndex).toBe("10001");
    expect(chip?.style.pointerEvents).toBe("none");
    expect(chip?.style.display).toBe("flex");
    expect(chip?.style.gap).toBe("8px");
    expect(chip?.style.transform).toBe("translate(14px, 10px)");
    expect(chip?.style.opacity).toBe("0.96");
    expect(chip?.style.boxShadow).toBe("0 10px 26px rgba(0,0,0,.45)");
  });

  test("outlines the channel under the pointer", () => {
    createHarness();
    rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(nameEl(), 0, 0);
    move(10, 0);
    move(100, 100);

    expect(li2.style.outline).toBe(
      "2px solid var(--md-sys-color-primary, #7c5cff)",
    );
    expect(li2.style.outlineOffset).toBe("-2px");
  });

  test("keeps the hover on the channel it is already over", () => {
    createHarness();
    rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;
    li2.style.outline = "1px dashed rgb(1, 2, 3)";
    const before = li2.style.outline;
    const beforeOffset = li2.style.outlineOffset;

    press(nameEl(), 0, 0);
    move(10, 0);
    move(100, 100);
    expect(li2.style.outline).toBe(
      "2px solid var(--md-sys-color-primary, #7c5cff)",
    );
    move(150, 150);
    expect(li2.style.outline).toBe(
      "2px solid var(--md-sys-color-primary, #7c5cff)",
    );
    expect(li2.style.outlineOffset).toBe("-2px");

    document.elementFromPoint = () => null;
    move(200, 200);
    expect(li2.style.outline).toBe(before);
    expect(li2.style.outlineOffset).toBe(beforeOffset);
  });

  test("does not outline the channel the member already sits in", () => {
    createHarness();
    rowOf();
    const li1 = channelLi("/server/s1/channel/c1");
    document.elementFromPoint = () => li1;

    press(nameEl(), 0, 0);
    move(10, 0);
    move(100, 100);
    release();

    expect(li1.style.outline).toBe("");
  });

  test("does not outline a channel with no voice", () => {
    createHarness();
    rowOf();
    const li3 = channelLi("/server/s1/channel/c3");
    document.elementFromPoint = () => li3;

    press(nameEl(), 0, 0);
    move(10, 0);
    move(100, 100);

    expect(li3.style.outline).toBe("");
    expect(li3.style.outlineOffset).toBe("");
  });

  test("restores the outline when the pointer leaves the channel", () => {
    createHarness();
    rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(nameEl(), 0, 0);
    move(10, 0);
    move(100, 100);
    expect(li2.style.outline).toBe(
      "2px solid var(--md-sys-color-primary, #7c5cff)",
    );

    document.elementFromPoint = () => null;
    move(200, 200);

    expect(li2.style.outline).toBe("");
    expect(li2.style.outlineOffset).toBe("");
  });

  test("unwinds the drag on Escape", () => {
    const h = createHarness();
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    expect(chipOf()).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(chipOf()).toBeNull();
    expect(li2.style.outline).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(h.removed.map((l) => l.type)).toEqual([
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
    ]);
  });

  test("unwinds the drag on pointercancel", () => {
    const h = createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(10, 0);

    window.dispatchEvent(
      new MouseEvent("pointercancel", { clientX: 0, clientY: 0 }),
    );

    expect(chipOf()).toBeNull();
    expect(h.removed.map((l) => l.type)).toEqual([
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
    ]);
  });
});

describe("pointer up", () => {
  test("posts the move to the channel under the pointer", async () => {
    const h = createHarness();
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    release();
    await settle();

    expect(h.posted).toEqual([
      {
        url: "/voice-admin/move",
        init: {
          method: "POST",
          headers: {
            "X-Session-Token": "tok",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ user: USER, to: "c2" }),
        },
      },
    ]);
    expect(chipOf()).toBeNull();
    expect(li2.style.outline).toBe("");
  });

  test("posts nothing when the pointer never reached a channel", async () => {
    const h = createHarness();
    const parts = rowOf();

    press(parts.target, 0, 0);
    move(10, 0);
    release();
    await settle();

    expect(h.posted).toEqual([]);
    expect(chipOf()).toBeNull();
  });

  test("raises the error card when the move fails", async () => {
    const h = createHarness({
      queue: [response({ ok: false, status: 400, json: { error: "no room" } })],
    });
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    release();
    await settle();

    expect(bodyOf(h.posted, 0)).toEqual({ user: USER, to: "c2" });
    const card = document.body.querySelector(".va-card") as HTMLElement | null;
    expect(card?.querySelector("p.va-title")?.textContent).toBe("Move member");
    expect(card?.querySelector("p.va-sub")?.textContent).toBe(
      "failed: no room",
    );
  });

  test("a touch press that never moved replays the click on the row", () => {
    const h = createHarness();
    const parts = rowOf();
    const clicks: string[] = [];
    parts.row.addEventListener("click", () => {
      clicks.push("row");
    });

    tap(parts.target);
    release();

    expect(clicks).toEqual([]);
    expect(h.timeouts.map((t) => t.ms)).toEqual([0]);
    vi.advanceTimersByTime(1);
    expect(clicks).toEqual(["row"]);
  });

  test("a mouse press that never moved replays nothing: the browser clicks", () => {
    const h = createHarness();
    const parts = rowOf();
    const clicks: string[] = [];
    parts.row.addEventListener("click", () => {
      clicks.push("row");
    });

    press(parts.target, 0, 0);
    release();

    expect(clicks).toEqual([]);
    expect(h.timeouts).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(clicks).toEqual([]);
  });
});

describe("the click swallow", () => {
  test("swallows the click that follows a drag and releases it on the next macrotask", () => {
    createHarness();
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;
    const clicks: string[] = [];
    parts.row.addEventListener("click", () => {
      clicks.push("row");
    });

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    release();

    clickRow(parts.row);
    expect(clicks).toEqual([]);

    vi.advanceTimersByTime(1);
    clickRow(parts.row);
    expect(clicks).toEqual(["row"]);
  });
});

describe("touchstart", () => {
  test("clones the touch event and drags from it", () => {
    const h = createHarness();
    const parts = rowOf();
    const ev = new Event("touchstart", { bubbles: true });
    Object.defineProperty(ev, "touches", {
      value: [{ clientX: 0, clientY: 0 }],
    });

    parts.target.dispatchEvent(ev);

    expect(h.added.map((l) => l.type)).toEqual([
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
    ]);
    move(10, 0);
    expect(chipOf()).not.toBeNull();
  });

  test("ignores a touch with no touches", () => {
    const h = createHarness();
    const parts = rowOf();

    parts.target.dispatchEvent(new Event("touchstart", { bubbles: true }));

    expect(h.added).toEqual([]);
  });
});

describe("dispose()", () => {
  test("unwinds the in-flight drag", () => {
    const h = createHarness();
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    expect(chipOf()).not.toBeNull();

    h.drag.dispose();

    expect(chipOf()).toBeNull();
    expect(li2.style.outline).toBe("");
    expect(li2.style.outlineOffset).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(h.removed.map((l) => l.type)).toEqual([
      "pointermove",
      "pointerup",
      "pointercancel",
      "keydown",
    ]);
  });

  test("removes the mousedown and touchstart listeners", () => {
    const h = createHarness();
    const parts = rowOf();
    const ev = new Event("touchstart", { bubbles: true });
    Object.defineProperty(ev, "touches", {
      value: [{ clientX: 0, clientY: 0 }],
    });

    h.drag.dispose();
    press(parts.target, 0, 0);
    expect(h.added).toEqual([]);
    parts.target.dispatchEvent(ev);
    expect(h.added).toEqual([]);
  });

  test("removes the click listener", () => {
    const h = createHarness();
    const parts = rowOf();
    const li2 = channelLi("/server/s1/channel/c2");
    document.elementFromPoint = () => li2;
    const clicks: string[] = [];
    parts.row.addEventListener("click", () => {
      clicks.push("row");
    });

    press(parts.target, 0, 0);
    move(10, 0);
    move(100, 100);
    release();
    h.drag.dispose();
    clickRow(parts.row);

    expect(clicks).toEqual(["row"]);
  });

  test("removes exactly the handlers it added, in the capture phase", () => {
    const h = createHarness();
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");

    alsoOver(h);

    expect(add.mock.calls.map((call) => call[0])).toEqual([
      "mousedown",
      "touchstart",
      "click",
    ]);
    expect(add.mock.calls.map((call) => flagOf(call[2]))).toEqual([
      true,
      true,
      true,
    ]);
    expect(remove.mock.calls.map((call) => call[0])).toEqual([]);
    expect(remove.mock.calls.map((call) => flagOf(call[2]))).toEqual([]);
  });
});
