/**
 * @vitest-environment jsdom
 *
 * Unit tests for the call-card resizer, ported from the patch-web
 * `patch-cardresize.js` bundle patch.
 *
 * The pure helpers cover the decisions the patch made inline — ratio bounds, the
 * height a ratio asks for, the docked test, the double-click pair test — and the
 * DOM half drives a real `#floating > div > div` card so the attribute, the
 * `--stoat-call-h` variable, the separator geometry and the pair detector are
 * asserted the way the browser sees them. jsdom lays every element out at 0x0 and
 * never resolves a real transform, so every geometry assertion stubs a rect and
 * the style attribute the app would have written.
 *
 * The live behaviour (drag, keyboard, double-click return, the mosaic) is covered
 * by the Playwright suites; those stay acceptance-only.
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { VOICE_ONLY_MARKER } from "../interface/channels/voiceOnly";
import {
  type CardResizeApi,
  type CardResizeVoice,
  type PairHit,
  type ResizableState,
  type TranslateTarget,
  ACT_ATTR,
  CALL_END_ICON,
  CARD_MARKER_ATTR,
  CARD_RESIZE_ATTR,
  DEFAULT_RATIO,
  FIT_ATTR,
  FLT_SET_ATTR,
  HEIGHT_VAR,
  KEYBOARD_STEP_PX,
  MIN_H,
  MIN_WIDTH,
  PAIR_MS,
  PAIR_PX,
  RATIO_MAX,
  RATIO_MIN,
  RETURN_ICON,
  SPLITTER_ID,
  STORAGE_KEY,
  TIGHT_ATTR,
  clampRatio,
  heightFor,
  isDocked,
  isResizable,
  keyboardStep,
  mountCardResize,
  pairMatches,
  readStoredRatio,
  translateTarget,
  writeStoredRatio,
} from "./cardResize";

/** the frame callbacks the resizer schedules, drained by flush() */
const frames: ((time: number) => void)[] = [];

/**
 * jsdom only implements requestAnimationFrame when the document pretends to be
 * visual, which the vitest jsdom environment does not promise: capture the
 * callback instead, so a pass runs exactly when a test says so.
 */
beforeAll(() => {
  window.requestAnimationFrame = (cb: (time: number) => void) => {
    frames.push(cb);
    return frames.length;
  };
  window.cancelAnimationFrame = () => {};
});

/** jsdom lays everything out at 0x0, so every geometry test stubs a rect */
function stubRect(
  el: Element,
  r: { x: number; y: number; width: number; height: number },
): void {
  const rect = {
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    top: r.y,
    left: r.x,
    right: r.x + r.width,
    bottom: r.y + r.height,
  };
  el.getBoundingClientRect = () => rect as DOMRect;
}

/** the width the docked test reads off `<main>` */
function stubClientWidth(el: Element, width: number): void {
  Object.defineProperty(el, "clientWidth", {
    value: width,
    configurable: true,
  });
}

/** run the scheduled passes */
function flush(): void {
  for (const cb of frames.splice(0)) cb(0);
}

/**
 * The page the resizer looks at: `<main>` with the call card's mount element
 * inside it, and the card itself in the portal the client mounts (`#floating` is
 * a plain div, so `#floating > div > div` is the `Float` element carrying the
 * inline transform and width).
 */
interface Fixture {
  main: HTMLElement;
  marker: HTMLElement;
  card: HTMLElement;
}

function fixture(): Fixture {
  document.body.replaceChildren();
  const main = document.createElement("main");
  const marker = document.createElement("div");
  marker.setAttribute(CARD_MARKER_ATTR, "1");
  main.append(marker);
  document.body.append(main);
  stubRect(main, { x: 0, y: 0, width: 300, height: 500 });
  stubClientWidth(main, 800);
  stubRect(marker, { x: 12, y: 34, width: 300, height: 220 });

  const floating = document.createElement("div");
  floating.id = "floating";
  const container = document.createElement("div");
  const card = document.createElement("div");
  card.setAttribute("style", "transform: translate(12px, 34px); width: 300px");
  stubRect(card, { x: 12, y: 34, width: 300, height: 220 });
  container.append(card);
  floating.append(container);
  document.body.append(floating);
  return { main, marker, card };
}

/** another portal card, as a hover tooltip or a second float renders one */
function addCard(parent: Element, style: string): HTMLElement {
  const card = document.createElement("div");
  card.setAttribute("style", style);
  parent.append(card);
  return card;
}

/** the call bar's icon span, as the app renders it */
function iconButton(card: HTMLElement, icon: string): HTMLElement {
  const button = document.createElement("button");
  const span = document.createElement("span");
  span.className = "material-symbols-outlined";
  span.textContent = icon;
  button.append(span);
  card.append(button);
  return button;
}

/** a `useVoice()` view: in a call, docked, no controller members unless given */
function voice(overrides: Partial<CardResizeVoice> = {}): CardResizeVoice {
  return { channel: () => ({}), layout: () => undefined, ...overrides };
}

let dispose: (() => void) | null = null;

function mount(v: CardResizeVoice): CardResizeApi {
  dispose = mountCardResize(v);
  return window.__stoatCardResize as CardResizeApi;
}

function splitter(): HTMLDivElement | null {
  return document.getElementById(SPLITTER_ID) as HTMLDivElement | null;
}

/** everything apply() decides from, on the fixture's page */
function state(f: Fixture, over: Partial<ResizableState> = {}): ResizableState {
  return {
    main: f.main,
    marker: f.marker,
    card: f.card,
    layout: undefined,
    voiceOnly: false,
    inCall: true,
    mainWidth: 800,
    ...over,
  };
}

afterEach(() => {
  dispose?.();
  dispose = null;
  frames.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", {
    value: 1024,
    configurable: true,
  });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("clampRatio", () => {
  test("holds a ratio inside RATIO_MIN..RATIO_MAX", () => {
    expect(clampRatio(0.05)).toBe(RATIO_MIN);
    expect(clampRatio(0.99)).toBe(RATIO_MAX);
    expect(clampRatio(DEFAULT_RATIO)).toBe(DEFAULT_RATIO);
  });
});

describe("heightFor", () => {
  test("takes the ratio of <main>'s height", () => {
    expect(heightFor(0.44, 500)).toBe(220);
  });

  test("never shrinks below MIN_H", () => {
    expect(heightFor(0.1, 500)).toBe(MIN_H);
    expect(heightFor(0.05, 500)).toBe(MIN_H);
  });

  test("never grows past the 8px the separator needs", () => {
    expect(heightFor(RATIO_MAX, 500)).toBe(475);
    expect(heightFor(0.99, 500)).toBe(492);
  });
});

describe("keyboardStep", () => {
  test("is 24px as a fraction of <main>'s height", () => {
    expect(keyboardStep(500)).toBeCloseTo(KEYBOARD_STEP_PX / 500);
    expect(keyboardStep(500) * 500).toBeCloseTo(KEYBOARD_STEP_PX);
  });
});

describe("the stored ratio", () => {
  test("round-trips", () => {
    writeStoredRatio(0.6);
    expect(localStorage.getItem(STORAGE_KEY)).toBe("0.6");
    expect(readStoredRatio()).toBe(0.6);
  });

  test("keeps the default when nothing is stored", () => {
    expect(readStoredRatio()).toBe(DEFAULT_RATIO);
  });

  test("keeps the default when the stored value is not a number", () => {
    localStorage.setItem(STORAGE_KEY, "wide");
    expect(readStoredRatio()).toBe(DEFAULT_RATIO);
  });

  test("clamps an out-of-range value instead of rejecting it", () => {
    localStorage.setItem(STORAGE_KEY, "0.99");
    expect(readStoredRatio()).toBe(RATIO_MAX);
    localStorage.setItem(STORAGE_KEY, "0.02");
    expect(readStoredRatio()).toBe(RATIO_MIN);
  });

  test("keeps the default when the origin denies localStorage", () => {
    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    vi.spyOn(proto, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readStoredRatio()).toBe(DEFAULT_RATIO);
  });

  test("survives a write the origin denies", () => {
    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    vi.spyOn(proto, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => writeStoredRatio(0.7)).not.toThrow();
  });
});

describe("translateTarget", () => {
  const parse = (style: string): TranslateTarget | null => {
    const card = document.createElement("div");
    card.setAttribute("style", style);
    return translateTarget(card);
  };

  test("reads the inline transform the app positions the card with", () => {
    expect(parse("transform: translate(12px, 34px); width: 300px")).toEqual({
      x: 12,
      y: 34,
      width: 300,
    });
  });

  test("reads a negative origin", () => {
    expect(parse("transform: translate(-12px, -34px); width: 300px")).toEqual({
      x: -12,
      y: -34,
      width: 300,
    });
  });

  test("is null without a transform", () => {
    expect(parse("width: 300px")).toBeNull();
  });

  test("is null without a width", () => {
    expect(parse("transform: translate(12px, 34px)")).toBeNull();
  });

  test("is null without a card", () => {
    expect(translateTarget(null)).toBeNull();
  });
});

describe("isDocked", () => {
  test("matches the marker the card is docked over", () => {
    const f = fixture();
    expect(isDocked(f.card, f.marker, f.main)).toBe(true);
  });

  test("matches <main> when the marker is gone", () => {
    const f = fixture();
    stubRect(f.marker, { x: 400, y: 34, width: 300, height: 220 });
    stubRect(f.main, { x: 12, y: 34, width: 300, height: 500 });
    expect(isDocked(f.card, f.marker, f.main)).toBe(true);
  });

  test("allows 2px of drift", () => {
    const f = fixture();
    f.card.setAttribute(
      "style",
      "transform: translate(14px, 36px); width: 300px",
    );
    expect(isDocked(f.card, f.marker, f.main)).toBe(true);
  });

  test("misses past 2px", () => {
    const f = fixture();
    f.card.setAttribute(
      "style",
      "transform: translate(15px, 34px); width: 300px",
    );
    expect(isDocked(f.card, f.marker, f.main)).toBe(false);
  });
});

describe("isResizable", () => {
  test("resizes a docked card in a call", () => {
    const f = fixture();
    expect(isResizable(state(f))).toBe(true);
  });

  test("resizes the expanded layout", () => {
    const f = fixture();
    expect(isResizable(state(f, { layout: "expanded" }))).toBe(true);
  });

  test("leaves the collapsed layout alone", () => {
    const f = fixture();
    expect(isResizable(state(f, { layout: "collapsed" }))).toBe(false);
  });

  test("leaves the fullscreen layout alone", () => {
    const f = fixture();
    expect(isResizable(state(f, { layout: "fullscreen" }))).toBe(false);
  });

  test("leaves a voice-only channel alone", () => {
    const f = fixture();
    expect(isResizable(state(f, { voiceOnly: true }))).toBe(false);
  });

  test("leaves the not-in-call preview alone", () => {
    const f = fixture();
    expect(isResizable(state(f, { inCall: false }))).toBe(false);
  });

  test("needs a wide enough <main>", () => {
    const f = fixture();
    expect(isResizable(state(f, { mainWidth: MIN_WIDTH - 80 }))).toBe(false);
  });

  test("needs <main>", () => {
    const f = fixture();
    expect(isResizable(state(f, { main: null }))).toBe(false);
  });

  test("needs the marker", () => {
    const f = fixture();
    expect(isResizable(state(f, { marker: null }))).toBe(false);
  });

  test("needs a card", () => {
    const f = fixture();
    expect(isResizable(state(f, { card: null }))).toBe(false);
  });

  test("needs the card over the chat", () => {
    const f = fixture();
    stubRect(f.marker, { x: 400, y: 34, width: 300, height: 220 });
    stubRect(f.main, { x: 400, y: 34, width: 300, height: 500 });
    expect(isResizable(state(f))).toBe(false);
  });
});

describe("pairMatches", () => {
  const hit = (card: Element, x: number, time: number): PairHit => ({
    card,
    btn: document.createElement("button"),
    x,
    y: 0,
    time,
  });

  test("pairs two clicks on one card", () => {
    const card = document.createElement("div");
    expect(pairMatches(hit(card, 0, 1000), hit(card, 4, 1400), 1400)).toBe(
      true,
    );
  });

  test("needs the same card", () => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    expect(pairMatches(hit(a, 0, 1000), hit(b, 0, 1400), 1400)).toBe(false);
  });

  test("expires past PAIR_MS", () => {
    const card = document.createElement("div");
    const first = hit(card, 0, 1000);
    expect(
      pairMatches(first, hit(card, 0, 1000 + PAIR_MS + 1), 1000 + PAIR_MS + 1),
    ).toBe(false);
    expect(
      pairMatches(first, hit(card, 0, 1000 + PAIR_MS), 1000 + PAIR_MS),
    ).toBe(true);
  });

  test("expires past PAIR_PX", () => {
    const card = document.createElement("div");
    expect(
      pairMatches(hit(card, 0, 1000), hit(card, PAIR_PX + 1, 1000), 1000),
    ).toBe(false);
    expect(
      pairMatches(hit(card, 0, 1000), hit(card, PAIR_PX, 1000), 1000),
    ).toBe(true);
  });

  test("needs two clicks", () => {
    const card = document.createElement("div");
    expect(pairMatches(null, hit(card, 0, 1000), 1000)).toBe(false);
    expect(pairMatches(hit(card, 0, 1000), null, 1000)).toBe(false);
  });
});

describe("apply()", () => {
  test("drives the card height and the separator geometry", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();

    expect(f.card.getAttribute(CARD_RESIZE_ATTR)).toBe("1");
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("220px");
    const s = splitter();
    expect(s?.style.display).toBe("block");
    expect(s?.style.left).toBe("12px");
    expect(s?.style.width).toBe("300px");
    expect(s?.style.top).toBe("249px");
    expect(s?.getAttribute("role")).toBe("separator");
    expect(s?.getAttribute("aria-orientation")).toBe("horizontal");
    expect(s?.getAttribute("aria-label")).toBe("Resize the call video area");
    expect(s?.getAttribute("aria-valuenow")).toBe("220");
    expect(s?.getAttribute("aria-valuemin")).toBe(String(MIN_H));
    expect(s?.getAttribute("aria-valuemax")).toBe("492");
  });

  test("recomputes when the ratio changes", () => {
    const f = fixture();
    const api = mount(voice());
    api.ratio = RATIO_MAX;
    api.apply();
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("475px");
    expect(splitter()?.style.top).toBe("504px");
  });

  test("clears the height on a voice-only channel", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(true);

    f.main.setAttribute(VOICE_ONLY_MARKER, "1");
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("");
    expect(splitter()?.style.display).toBe("none");
  });

  test("clears the height in the collapsed layout", () => {
    const f = fixture();
    const api = mount(voice({ layout: () => "collapsed" }));
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
    // nothing was ever resizable, so no separator was created to hide
    expect(splitter()).toBeNull();
  });

  test("clears the height in fullscreen", () => {
    const f = fixture();
    const api = mount(voice({ layout: () => "fullscreen" }));
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
  });

  test("clears the height on the not-in-call preview", () => {
    const f = fixture();
    const api = mount(voice({ channel: () => undefined }));
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
  });

  test("clears the height on a narrow <main>", () => {
    const f = fixture();
    stubClientWidth(f.main, 400);
    const api = mount(voice());
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
  });

  test("clears a stale height off every card that still carries one", () => {
    const f = fixture();
    const container = (document.getElementById("floating") as HTMLElement)
      .firstElementChild as HTMLElement;
    const stale = addCard(container, "transform: translate(12px, 34px)");
    stale.setAttribute(CARD_RESIZE_ATTR, "1");
    stale.style.setProperty(HEIGHT_VAR, "220px");

    const api = mount(voice());
    api.apply();
    // the client moved the card and cleared its inline transform: no card to
    // resize, and the height the resizer left behind must not stay on either
    f.card.removeAttribute("style");
    api.apply();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
    expect(stale.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
    expect(stale.style.getPropertyValue(HEIGHT_VAR)).toBe("");
  });

  test("finds the marker on a client built without the attribute", () => {
    const f = fixture();
    f.marker.remove();
    const childless = document.createElement("div");
    f.main.append(childless);
    stubRect(childless, { x: 12, y: 34, width: 300, height: 220 });

    const api = mount(voice());
    api.apply();
    expect(f.card.getAttribute(CARD_RESIZE_ATTR)).toBe("1");
    expect(childless.getAttribute(CARD_MARKER_ATTR)).toBe("1");
  });

  test("resizes the transformed card, not the tooltip portal", () => {
    const f = fixture();
    const floating = document.getElementById("floating") as HTMLElement;
    const container = floating.firstElementChild as HTMLElement;
    // a hover tooltip portal: it matches the card selector but carries no
    // transform, so it is not the card
    addCard(container, "width: 300px");

    const api = mount(voice());
    api.apply();
    expect(f.card.getAttribute(CARD_RESIZE_ATTR)).toBe("1");
    expect(container.querySelectorAll(`[${CARD_RESIZE_ATTR}]`)).toHaveLength(1);
  });
});

describe("the separator's keyboard", () => {
  test("ArrowDown makes the card taller and persists it", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    const s = splitter() as HTMLDivElement;

    s.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(api.ratio).toBeCloseTo(DEFAULT_RATIO + KEYBOARD_STEP_PX / 500);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("244px");
    expect(readStoredRatio()).toBeCloseTo(
      DEFAULT_RATIO + KEYBOARD_STEP_PX / 500,
    );
  });

  test("ArrowUp makes the card shorter", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    const s = splitter() as HTMLDivElement;

    s.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(api.ratio).toBeCloseTo(DEFAULT_RATIO - KEYBOARD_STEP_PX / 500);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("196px");
  });

  test("ignores another key", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    const s = splitter() as HTMLDivElement;
    const before = api.ratio;

    s.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(api.ratio).toBe(before);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("220px");
  });
});

describe("dragging the separator", () => {
  test("sets the ratio from the pointer and persists it", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    const s = splitter() as HTMLDivElement;

    s.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientY: 249 }),
    );
    expect(s.getAttribute("data-dragging")).toBe("1");
    expect(f.card.style.getPropertyValue("transition")).toBe("none");

    s.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientY: 300 }),
    );
    flush();
    expect(api.ratio).toBeCloseTo((300 - 34) / 500);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("266px");

    s.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, clientY: 300 }),
    );
    expect(s.hasAttribute("data-dragging")).toBe(false);
    expect(readStoredRatio()).toBeCloseTo((300 - 34) / 500);
  });

  test("clamps to the bounds while dragging", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    const s = splitter() as HTMLDivElement;

    s.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    s.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientY: 5000 }),
    );
    flush();
    expect(api.ratio).toBe(RATIO_MAX);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("475px");

    s.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientY: 0 }),
    );
    flush();
    expect(api.ratio).toBeCloseTo(MIN_H / 500);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe(`${MIN_H}px`);
  });
});

describe("double-clicking the separator", () => {
  test("resets the ratio to the default", () => {
    const f = fixture();
    const api = mount(voice());
    api.ratio = RATIO_MAX;
    api.apply();
    const s = splitter() as HTMLDivElement;

    s.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(api.ratio).toBe(DEFAULT_RATIO);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("220px");
    expect(readStoredRatio()).toBe(DEFAULT_RATIO);
  });
});

describe("the double-click pair detector", () => {
  // a pair is matched on two clicks anywhere in the card that did not land on a
  // control; the button the resizer presses is found by its icon
  const click = (el: Element, x: number) =>
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: x, clientY: 100 }),
    );

  test("presses the return button on two clicks in the mini card", () => {
    const f = fixture();
    const pressed = vi.spyOn(iconButton(f.card, RETURN_ICON), "click");
    mount(voice());

    click(f.card, 100);
    expect(pressed).toHaveBeenCalledTimes(0);
    click(f.card, 104);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  test("misses when the two clicks land apart", () => {
    const f = fixture();
    const pressed = vi.spyOn(iconButton(f.card, RETURN_ICON), "click");
    mount(voice());

    click(f.card, 100);
    click(f.card, 200);
    expect(pressed).toHaveBeenCalledTimes(0);
  });

  test("ignores a click inside a control", () => {
    const f = fixture();
    const btn = iconButton(f.card, RETURN_ICON);
    const pressed = vi.spyOn(btn, "click");
    mount(voice());

    // the second click lands on the return button itself: a control click resets
    // the pending pair instead of completing it
    click(f.card, 100);
    click(btn, 100);
    expect(pressed).toHaveBeenCalledTimes(0);
  });

  test("swallows the rest of the gesture after a trigger", () => {
    const f = fixture();
    const pressed = vi.spyOn(iconButton(f.card, RETURN_ICON), "click");
    mount(voice());

    click(f.card, 100);
    click(f.card, 104);
    expect(pressed).toHaveBeenCalledTimes(1);
    click(f.card, 104);
    click(f.card, 104);
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});

describe("keepExpanded", () => {
  test("hides the expand controls and expands the docked card", () => {
    const f = fixture();
    const open = iconButton(f.card, "open_in_full");
    const close = iconButton(f.card, "close_fullscreen");
    const toggleLayout = vi.fn();
    mount(voice({ toggleLayout }));
    flush();

    expect(toggleLayout).toHaveBeenCalledWith("expanded");
    expect(open.style.display).toBe("none");
    expect(close.style.display).toBe("none");
  });

  test("leaves a deliberate layout alone", () => {
    const f = fixture();
    iconButton(f.card, "open_in_full");
    const toggleLayout = vi.fn();
    mount(voice({ layout: () => "expanded", toggleLayout }));
    flush();

    expect(toggleLayout).toHaveBeenCalledTimes(0);
  });
});

describe("resetFullscreenLayout", () => {
  test("puts the card back on a fullscreenchange the card never saw", () => {
    fixture();
    const resetLayout = vi.fn();
    mount(voice({ layout: () => "fullscreen", resetLayout }));
    flush();
    // the grace period only protects the enter direction
    expect(resetLayout).toHaveBeenCalledTimes(0);

    document.dispatchEvent(new Event("fullscreenchange"));
    expect(resetLayout).toHaveBeenCalledTimes(1);
  });

  test("leaves a docked card alone", () => {
    fixture();
    const resetLayout = vi.fn();
    mount(voice({ resetLayout }));
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(resetLayout).toHaveBeenCalledTimes(0);
  });
});

describe("fitCards", () => {
  const callBar = (card: HTMLElement): HTMLElement => {
    const actions = document.createElement("div");
    const button = document.createElement("button");
    const endIcon = document.createElement("span");
    endIcon.className = "material-symbols-outlined";
    endIcon.textContent = CALL_END_ICON;
    button.append(endIcon);
    actions.append(button);
    card.append(actions);
    Object.defineProperty(actions, "scrollWidth", {
      value: 400,
      configurable: true,
    });
    return actions;
  };

  test("widens the card to its action bar", () => {
    const f = fixture();
    stubRect(f.main, { x: 0, y: 0, width: 800, height: 500 });
    callBar(f.card);

    mount(voice());
    flush();

    // the fixture card carries an inline width, so the bar is reached with
    // min-width: a floating card instead sets --flt-w
    expect(f.card.style.minWidth).toBe("400px");
    expect(f.card.hasAttribute(FIT_ATTR)).toBe(true);
    expect(f.card.hasAttribute(TIGHT_ATTR)).toBe(false);
    expect(f.card.hasAttribute(FLT_SET_ATTR)).toBe(false);
  });

  test("tags a viewport narrower than the bar as tight", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 360,
      configurable: true,
    });
    const f = fixture();
    stubRect(f.main, { x: 0, y: 0, width: 700, height: 500 });
    callBar(f.card);

    mount(voice());
    flush();

    expect(f.card.style.minWidth).toBe("344px");
    expect(f.card.hasAttribute(TIGHT_ATTR)).toBe(true);
  });

  test("keeps a widened card inside its column", () => {
    const f = fixture();
    callBar(f.card);

    mount(voice());
    flush();

    // the fixture's main is 300px wide: the bar needs 400, but the card may not
    // grow past the column it sits in, so the bar scrolls inside the card
    expect(f.card.style.minWidth).toBe("");
    expect(f.card.hasAttribute(FIT_ATTR)).toBe(false);
    expect(f.card.hasAttribute(TIGHT_ATTR)).toBe(true);
  });

  test("never shifts a widened card left of its column", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1000,
      configurable: true,
    });
    const f = fixture();
    stubRect(f.main, { x: 304, y: 0, width: 696, height: 500 });
    f.card.setAttribute(
      "style",
      "transform: translate(320px, 34px); width: 696px",
    );
    stubRect(f.card, { x: 320, y: 34, width: 696, height: 220 });
    callBar(f.card);

    mount(voice());
    flush();

    // the column ends 8px short of the viewport edge, so the viewport shift
    // fires — but the card's origin sits 16px right of the column's left edge,
    // so the shift stops there instead of covering the sidebar
    expect(f.card.style.left).toBe("-16px");
    expect(f.card.style.minWidth).toBe("");
  });

  test("a floating card widens past its column", () => {
    const f = fixture();
    f.card.setAttribute("style", "transform: translate(12px, 34px)");
    stubRect(f.card, { x: 12, y: 34, width: 300, height: 220 });
    callBar(f.card);

    mount(voice());
    flush();

    // the floating branch is bounded by the viewport, not the column
    expect(f.card.style.getPropertyValue("--flt-w")).toBe("400px");
    expect(f.card.hasAttribute(FLT_SET_ATTR)).toBe(true);
    expect(f.card.hasAttribute(FIT_ATTR)).toBe(true);
  });

  test("drops the tags off a card with no call bar", () => {
    const f = fixture();
    const actions = callBar(f.card);
    actions.setAttribute(ACT_ATTR, "1");
    f.card.setAttribute(FIT_ATTR, "1");

    actions.remove();
    mount(voice());
    flush();

    expect(f.card.hasAttribute(ACT_ATTR)).toBe(false);
    expect(f.card.hasAttribute(FIT_ATTR)).toBe(false);
  });
});

describe("mountCardResize", () => {
  test("installs the handle, disposes it and clears the height", () => {
    const f = fixture();
    const api = mount(voice());
    api.apply();
    expect(window.__stoatCardResize).toBe(api);

    dispose?.();
    expect(window.__stoatCardResize).toBeUndefined();
    expect(splitter()).toBeNull();
    expect(f.card.hasAttribute(CARD_RESIZE_ATTR)).toBe(false);
    expect(f.card.style.getPropertyValue(HEIGHT_VAR)).toBe("");
  });

  test("a second mount disposes the first", () => {
    fixture();
    const first = mount(voice());
    first.apply();
    expect(document.querySelectorAll(`#${SPLITTER_ID}`)).toHaveLength(1);

    const second = mount(voice());
    second.apply();
    expect(window.__stoatCardResize).toBe(second);
    expect(document.querySelectorAll(`#${SPLITTER_ID}`)).toHaveLength(1);
  });

  test("the handle reports and sets the ratio", () => {
    fixture();
    const api = mount(voice());
    api.ratio = 0.9;
    expect(api.ratio).toBe(0.9);
    api.ratio = 5;
    expect(api.ratio).toBe(RATIO_MAX);
  });

  test("watches #floating while it is installed", async () => {
    fixture();
    mount(voice());
    frames.length = 0;

    const container = (document.getElementById("floating") as HTMLElement)
      .firstElementChild as HTMLElement;
    container.append(document.createElement("div"));
    await new Promise((r) => setTimeout(r, 0));

    expect(frames).toHaveLength(1);
  });

  test("stops watching #floating once disposed", async () => {
    fixture();
    const api = mount(voice());
    api.apply();
    dispose?.();
    frames.length = 0;

    const container = (document.getElementById("floating") as HTMLElement)
      .firstElementChild as HTMLElement;
    container.append(document.createElement("div"));
    await new Promise((r) => setTimeout(r, 0));

    expect(frames).toHaveLength(0);
  });
});
