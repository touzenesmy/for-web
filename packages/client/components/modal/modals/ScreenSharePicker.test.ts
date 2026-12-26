/**
 * @vitest-environment jsdom
 *
 * The screen share picker, both ways the component can build itself.
 *
 * Stock mode: the modal is a dialog with a virtual list of sources, a quality
 * button group and an audio checkbox, submitted through the dialog's Go
 * action.
 *
 * Custom mode: when the native bridge can push thumbnails (`onScreenPickerThumbnails`)
 * and the payload carries a request epoch (`sources[0].requestId`), the stock
 * dialog is replaced by the card grid overlay built over `document.body` —
 * tabs for applications vs entire screens, quality chips, an audio checkbox,
 * and Cancel/Share buttons.
 *
 * The bridge is stubbed at module level: `installNative()` plants a
 * `window.native` whose `onScreenPickerThumbnails` hands back the unsubscribe
 * function so tests can watch cleanup, and whose `screenPickerCallback` records
 * the native-side notification. Each render creates its own bridge instance;
 * tests that need the bridge call `installNative()` first.
 *
 * `@revolt/ui` probes: `Dialog` records its props (so tests can drive the
 * stock Go action and onClose) but does not render children — the stock form
 * never mounts in the picker tests; `Form2.ButtonGroup`/`VirtualSelect`/
 * `Checkbox` are inert divs; `Column` renders children.
 *
 * The custom picker lives in `document.body`, not in the Solid render
 * container, so tests query it through `document` selectors: `.stoat-picker`
 * is the inner dialog, `.sp-card` are the source cards, `[data-tab]` the tab
 * buttons, `.sp-btn-primary`/`.sp-btn-secondary` the footer buttons,
 * `.sp-chip` the quality chips, `.sp-audio .sp-checkbox` the audio box.
 *
 * When a superseding request falls back to stock — no request epoch, or a shell
 * without the bridge — the modal retires the live custom picker before the
 * stock dialog renders; the retirement-across-stock-fallbacks tests assert the
 * first picker's overlay, listeners, bridge subscription and buttons are gone.
 */
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  type ScreenShareSource,
  type ScreenShareThumbnailBatch,
} from "@stoat/lib/screenShare";
import { ScreenSharePickerModal } from "./ScreenSharePicker";

/* eslint-disable solid/reactivity */

/**
 * The prop shape of the modal component: the bridge stubs and probes read it,
 * and the stock Dialog probe records it.
 */
type PickerProps = Parameters<typeof ScreenSharePickerModal>[0];

/**
 * Shared state across tests: the Dialog props the stock branch pushed, and the
 * voice store slice the picker reads (`screenShareQuality`, `screenShareAudio`).
 */
/**
 * The props the stock Dialog probe records: the action list (Go/cancel) and
 * the close handler the assertions drive.
 */
type DialogProps = {
  actions?: Array<{ onClick?: () => unknown }>;
  onClose?: () => unknown;
};

const pickerState = vi.hoisted(() => ({
  dialogProps: [] as Array<DialogProps>,
  voice: {
    screenShareAudio: false,
    screenShareQuality: undefined as string | undefined,
  },
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({ voice: pickerState.voice }),
}));

vi.mock("@lingui/solid/macro", () => ({
  useLingui: () => ({
    t: (message: unknown, ...values: unknown[]) => {
      if (Array.isArray(message)) {
        return message.reduce((text, part, index) =>
          index === 0
            ? String(part)
            : String(text) + String(values[index - 1]) + String(part),
        );
      }
      return String(message).replace(/\{(\d+)\}/g, (_, index) =>
        String(values[Number(index)] ?? ""),
      );
    },
  }),
  Trans: (props: { children?: unknown }) => props.children,
}));

vi.mock("@revolt/ui", async () => {
  const { default: h } = await import("solid-js/h");
  const probe = (label: string) => (props: { children?: unknown }) =>
    h("div", { "data-probe": label }, props.children);
  return {
    Avatar: probe("avatar"),
    Column: probe("column"),
    Dialog: (props: DialogProps) => {
      pickerState.dialogProps.push(props);
      return h("div", { "data-probe": "dialog" });
    },
    Form2: Object.assign(() => h("div"), {
      VirtualSelect: probe("virtual-select"),
      ButtonGroup: probe("button-group"),
      Checkbox: probe("checkbox"),
      useSubmitHandler: () => () => false,
    }),
    Ripple: probe("ripple"),
  };
});

/**
 * The native bridge the picker talks to. `subs` collects the thumbnail
 * callbacks; `off` is handed back as the unsubscribe so `cleanup` can call it.
 */
type Bridge = {
  subs: Array<(batch: ScreenShareThumbnailBatch) => void>;
  off: ReturnType<typeof vi.fn>;
  screenPickerCallback: ReturnType<typeof vi.fn>;
};

let bridge: Bridge;

function installNative() {
  const subs: Bridge["subs"] = [];
  const off = vi.fn();
  const screenPickerCallback = vi.fn();
  (window as unknown as { native?: unknown }).native = {
    onScreenPickerThumbnails: (
      cb: (batch: ScreenShareThumbnailBatch) => void,
    ) => {
      subs.push(cb);
      return off;
    },
    screenPickerCallback,
  };
  bridge = { subs, off, screenPickerCallback };
}

/**
 * The default quality list the stock branch and custom picker share.
 */
const DEFAULT_QUALITIES = [
  { name: "low", fullName: "720p 60FPS" },
  { name: "high", fullName: "1080p 60FPS" },
] as const;

/**
 * Three sources: two application windows and one entire screen.
 */
function baseSources(): ScreenShareSource[] {
  return [
    {
      idx: 0,
      name: "Browser",
      isFullScreen: false,
      id: "win-browser",
      requestId: "req-1",
    },
    {
      idx: 1,
      name: "Editor",
      isFullScreen: false,
      id: "win-editor",
      requestId: "req-1",
    },
    {
      idx: 2,
      name: "Screen 1",
      isFullScreen: true,
      id: "screen-1",
      requestId: "req-1",
    },
  ];
}

/**
 * Render the picker into a fresh container and return the DOM handles plus the
 * local callback/onClose/onCancel refs (the props carry them as functions, so
 * the test can assert on them without reaching through `props`).
 */
function renderPicker(overrides: Partial<PickerProps> = {}) {
  const callback = vi.fn();
  const onClose = vi.fn();
  const onCancel = vi.fn();
  const props = {
    type: "screen_share_picker",
    sources: baseSources(),
    qualities: DEFAULT_QUALITIES,
    callback,
    onClose,
    onCancel,
    show: true,
    ...overrides,
  } as PickerProps;
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(render(() => ScreenSharePickerModal(props), container));
  return { container, props, callback, onClose, onCancel };
}

const picker = () => document.querySelector<HTMLElement>(".stoat-picker");
const cards = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".sp-card"));
const tabs = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-tab]"));
const shareButton = () =>
  document.querySelector<HTMLButtonElement>(".sp-btn-primary")!;
const audioBox = () =>
  document.querySelector<HTMLInputElement>(".sp-audio .sp-checkbox")!;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const disposers: Array<() => void> = [];

beforeEach(() => {
  pickerState.dialogProps.length = 0;
  pickerState.voice.screenShareAudio = false;
  pickerState.voice.screenShareQuality = undefined;
});

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
  (window as unknown as Record<string, unknown>).native = undefined;
  bridge = undefined as unknown as Bridge;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.__stoatPickerSources = undefined;
  window.__stoatShareResume = null;
  window.__stoatShareRemember = undefined;
  window.__stoatPickerCancelledAt = undefined;
});

describe("the stock branch", () => {
  test("no bridge means the stock dialog renders", () => {
    const { props } = renderPicker();
    expect(pickerState.dialogProps.length).toBe(1);
    expect(document.querySelector(".stoat-picker")).toBe(null);
    expect(window.__stoatPickerSources).toBe(props.sources);
  });

  test("a bridge without a requestId on the first source falls back to stock", () => {
    installNative();
    const sources = baseSources();
    sources[0]!.requestId = undefined;
    const { props } = renderPicker({ sources });
    expect(pickerState.dialogProps.length).toBe(1);
    expect(document.querySelector(".stoat-picker")).toBe(null);
    expect(window.__stoatPickerSources).toBe(props.sources);
  });

  test("a bridge whose quality list throws falls back to stock", () => {
    installNative();
    const raw: { name: string; fullName: string }[] = [...DEFAULT_QUALITIES];
    let first = true;
    // a real array cannot redefine `length`, so the throwing list is a proxy
    const qualities = new Proxy(raw, {
      get(target, prop, receiver) {
        if (prop === "length" && first) {
          first = false;
          throw new Error("boom");
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    renderPicker({ qualities });
    expect(pickerState.dialogProps.length).toBe(1);
    expect(document.querySelector(".stoat-picker")).toBe(null);
  });

  test("Go submits the first source at low quality with no audio", async () => {
    const { callback, onClose } = renderPicker();
    const actions = pickerState.dialogProps[0]!["actions"]!;
    actions[1]!.onClick!();
    await flush();
    expect(callback).toHaveBeenCalledWith(0, "low", false);
    expect(pickerState.voice.screenShareQuality).toBe("low");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Dialog onClose cancels and closes", () => {
    const { onClose, onCancel } = renderPicker();
    pickerState.dialogProps[0]!["onClose"]!();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the custom branch", () => {
  test("renders the card grid overlay over document.body", async () => {
    installNative();
    const { container } = renderPicker();
    await flush();
    const dialog = picker()!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("Screen share");
    expect(document.getElementById("stoat-screenpicker-style")).toBeTruthy();
    expect(document.body.contains(dialog.parentElement!)).toBe(true);
    const placeholder = container.querySelector("span");
    expect((placeholder as HTMLElement).style.display).toBe("none");
  });

  test("cards carry their source index", async () => {
    installNative();
    renderPicker();
    await flush();
    expect(cards().map((c) => c.getAttribute("data-idx"))).toEqual([
      "0",
      "1",
      "2",
    ]);
  });

  test("the apps tab shows only app windows, the screens tab only the screen", async () => {
    installNative();
    renderPicker();
    await flush();
    const displays = () => cards().map((c) => c.style.display);
    expect(displays()).toEqual(["", "", "none"]);
    tabs()[1]!.click();
    await flush();
    expect(displays()).toEqual(["none", "none", ""]);
    tabs()[0]!.click();
    await flush();
    expect(displays()).toEqual(["", "", "none"]);
  });

  test("selection follows the tab to the first visible card", async () => {
    installNative();
    renderPicker();
    await flush();
    expect(cards()[0]!.getAttribute("data-selected")).toBe("true");
    tabs()[1]!.click();
    await flush();
    expect(cards()[2]!.getAttribute("data-selected")).toBe("true");
    tabs()[0]!.click();
    await flush();
    expect(cards()[0]!.getAttribute("data-selected")).toBe("true");
  });

  test("an empty tab disables Share and shows its empty state", async () => {
    installNative();
    const { callback } = renderPicker({
      sources: [
        {
          idx: 0,
          name: "Browser",
          isFullScreen: false,
          id: "win-browser",
          requestId: "req-1",
        },
        {
          idx: 1,
          name: "Editor",
          isFullScreen: false,
          id: "win-editor",
          requestId: "req-1",
        },
      ],
    });
    await flush();
    tabs()[1]!.click();
    await flush();
    expect(shareButton().disabled).toBe(true);
    const empties = Array.from(
      document.querySelectorAll<HTMLElement>(".sp-empty"),
    ).map((el) => [el.style.display, el.textContent]);
    expect(empties).toEqual([
      ["none", "No applications to share."],
      ["", "No screens found."],
    ]);
    shareButton().click();
    await flush();
    expect(callback).not.toHaveBeenCalled();
  });

  test.each([
    ["system audio, checked", true, { audio: "system" as const }, true],
    ["system audio, unchecked", false, { audio: "system" as const }, false],
    ["app audio, checked", true, { audio: "app" as const }, true],
    ["none audio, checked", true, { audio: "none" as const }, false],
    ["screen without a kind, checked", true, { isFullScreen: true }, true],
    ["window without a kind, checked", true, { isFullScreen: false }, false],
  ])("the audio rule for %s", async (_label, checked, patch, expected) => {
    installNative();
    const source: ScreenShareSource = {
      idx: 0,
      name: "Source",
      isFullScreen: false,
      id: "src",
      requestId: "req-1",
      ...patch,
    };
    const { callback } = renderPicker({ sources: [source] });
    await flush();
    if (source.isFullScreen) tabs()[1]!.click();
    await flush();
    audioBox().checked = checked;
    shareButton().click();
    await flush();
    expect(callback).toHaveBeenCalledWith(0, "low", expected);
  });

  test("submit remembers the pick and writes the quality back", async () => {
    installNative();
    const remember = vi.fn();
    (window as unknown as Record<string, unknown>).__stoatShareRemember =
      remember;
    const { callback, onClose, props } = renderPicker({
      sources: [
        {
          idx: 0,
          name: "Browser",
          isFullScreen: false,
          id: "win-browser",
          requestId: "req-1",
          audio: "system",
        },
        ...baseSources().slice(1),
      ],
    });
    await flush();
    audioBox().checked = true;
    document.querySelector<HTMLElement>('[data-quality="high"]')!.click();
    await flush();
    expect(
      document
        .querySelector<HTMLElement>('[data-quality="high"]')!
        .getAttribute("data-selected"),
    ).toBe("true");
    expect(
      document
        .querySelector<HTMLElement>('[data-quality="low"]')!
        .getAttribute("data-selected"),
    ).toBe("");
    shareButton().click();
    await flush();
    expect(callback).toHaveBeenCalledWith(0, "high", true);
    expect(pickerState.voice.screenShareQuality).toBe("high");
    expect(remember.mock.calls[0]).toEqual([props.sources[0], "high", true]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Cancel stamps the timestamp, notifies the bridge and retires the overlay", async () => {
    installNative();
    const { callback, onClose } = renderPicker();
    await flush();
    const overlay = picker()!.parentElement as HTMLElement;
    const cancelBtn = document.querySelector<HTMLElement>(".sp-btn-secondary")!;
    cancelBtn.click();
    await flush();
    expect(typeof window.__stoatPickerCancelledAt).toBe("number");
    expect(bridge.screenPickerCallback).toHaveBeenCalledTimes(1);
    expect(bridge.screenPickerCallback).toHaveBeenCalledWith(-1, false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
    expect(document.body.contains(overlay)).toBe(false);
    // a second click on the detached button hits the settled guard
    cancelBtn.click();
    expect(bridge.screenPickerCallback).toHaveBeenCalledTimes(1);
  });

  test("Escape cancels the picker", async () => {
    installNative();
    const { callback, onClose } = renderPicker();
    await flush();
    const overlay = picker()!.parentElement as HTMLElement;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
    expect(typeof window.__stoatPickerCancelledAt).toBe("number");
    expect(bridge.screenPickerCallback).toHaveBeenCalledWith(-1, false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
    expect(document.body.contains(overlay)).toBe(false);
  });

  test("thumbnail batches land by exact key and stop after settle", async () => {
    installNative();
    const { callback } = renderPicker();
    await flush();
    const card0Img = () =>
      cards()[0]!.querySelector<HTMLImageElement>(".sp-preview img")!;
    bridge.subs[0]!({
      requestId: "req-1",
      thumbnails: [
        {
          id: "win-browser",
          name: "Browser",
          isFullScreen: false,
          image: "data:image/png;base64,AA",
        },
        {
          id: "win-browser",
          name: "Browser ",
          isFullScreen: false,
          image: "data:image/png;base64,BB",
        },
      ],
    });
    await flush();
    expect(card0Img().getAttribute("src")).toBe("data:image/png;base64,AA");
    expect(card0Img().style.objectFit).toBe("cover");
    expect(card0Img().style.display).toBe("");
    expect(
      cards()[1]!
        .querySelector<HTMLImageElement>(".sp-preview img")!
        .getAttribute("src"),
    ).toBe(null);
    bridge.subs[0]!({
      requestId: "req-2",
      thumbnails: [
        {
          id: "win-browser",
          name: "Browser",
          isFullScreen: false,
          image: "data:image/png;base64,CC",
        },
      ],
    });
    await flush();
    expect(card0Img().getAttribute("src")).toBe("data:image/png;base64,AA");
    // submit retires the overlay, so the image handle is captured up front
    const img = card0Img();
    shareButton().click();
    await flush();
    bridge.subs[0]!({
      requestId: "req-1",
      thumbnails: [
        {
          id: "win-browser",
          name: "Browser",
          isFullScreen: false,
          image: "data:image/png;base64,DD",
        },
      ],
    });
    await flush();
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AA");
    expect(callback).toHaveBeenCalledTimes(1);
  });

  test("a superseding open retires the first picker", async () => {
    installNative();
    renderPicker();
    await flush();
    const firstOverlay = picker()!.parentElement as HTMLElement;
    const { callback } = renderPicker();
    await flush();
    expect(document.querySelectorAll(".stoat-picker").length).toBe(1);
    expect(bridge.off).toHaveBeenCalledTimes(1);
    expect(bridge.subs.length).toBe(2);
    // the retired entry's cancel button is detached and guarded
    firstOverlay.querySelector<HTMLElement>(".sp-btn-secondary")!.click();
    expect(bridge.screenPickerCallback).not.toHaveBeenCalled();
    shareButton().click();
    await flush();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  test("the grid follows the viewport width", async () => {
    installNative();
    renderPicker();
    await flush();
    const grid = document.querySelector<HTMLElement>(".sp-grid")!;
    expect(grid.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    vi.stubGlobal("innerWidth", 500);
    window.dispatchEvent(new Event("resize"));
    await flush();
    expect(grid.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");
  });

  test("the overlay applies its positioning and layer styles as CSS properties", async () => {
    installNative();
    renderPicker();
    await flush();
    const overlay = picker()!.parentElement as HTMLElement;
    expect(overlay.style.position).toBe("fixed");
    expect(overlay.style.inset).toBe("0");
    expect(overlay.style.zIndex).toBe("1300");
    expect(overlay.style.justifyContent).toBe("center");
    expect(overlay.style.alignItems).toBe("center");
  });
});

describe("retirement across stock fallbacks", () => {
  test("a superseding request without a request epoch retires the first picker", async () => {
    installNative();
    const first = renderPicker();
    await flush();
    const firstOverlay = picker()!.parentElement as HTMLElement;
    const firstShare =
      firstOverlay.querySelector<HTMLElement>(".sp-btn-primary")!;
    const firstCancel =
      firstOverlay.querySelector<HTMLElement>(".sp-btn-secondary")!;
    // The spies go in before the superseding render: retirement runs inside it,
    // so the removals it performs are the ones recorded.
    const removeDocument = vi.spyOn(document, "removeEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const sources = baseSources();
    sources[0]!.requestId = undefined;
    const second = renderPicker({ sources });
    await flush();
    expect(pickerState.dialogProps.length).toBe(1);
    expect(document.querySelector(".stoat-picker")).toBe(null);
    expect(document.body.contains(firstOverlay)).toBe(false);
    expect(removeDocument).toHaveBeenCalledWith(
      "keydown",
      expect.any(Function),
    );
    expect(removeWindow).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(bridge.off).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(bridge.screenPickerCallback).not.toHaveBeenCalled();
    firstShare.click();
    firstCancel.click();
    expect(first.callback).not.toHaveBeenCalled();
    expect(bridge.screenPickerCallback).not.toHaveBeenCalled();
    expect(first.onClose).not.toHaveBeenCalled();
    expect(second.onClose).not.toHaveBeenCalled();
  });

  test("a superseding request from a shell without the bridge retires the first picker", async () => {
    installNative();
    const first = renderPicker();
    await flush();
    const firstOverlay = picker()!.parentElement as HTMLElement;
    const firstShare =
      firstOverlay.querySelector<HTMLElement>(".sp-btn-primary")!;
    const firstCancel =
      firstOverlay.querySelector<HTMLElement>(".sp-btn-secondary")!;
    const removeDocument = vi.spyOn(document, "removeEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const win = window as unknown as { native: Record<string, unknown> };
    delete win.native.onScreenPickerThumbnails;
    const second = renderPicker();
    await flush();
    expect(pickerState.dialogProps.length).toBe(1);
    expect(document.querySelector(".stoat-picker")).toBe(null);
    expect(document.body.contains(firstOverlay)).toBe(false);
    expect(removeDocument).toHaveBeenCalledWith(
      "keydown",
      expect.any(Function),
    );
    expect(removeWindow).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(bridge.off).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(bridge.screenPickerCallback).not.toHaveBeenCalled();
    firstShare.click();
    firstCancel.click();
    expect(first.callback).not.toHaveBeenCalled();
    expect(bridge.screenPickerCallback).not.toHaveBeenCalled();
    expect(first.onClose).not.toHaveBeenCalled();
    expect(second.onClose).not.toHaveBeenCalled();
  });
});
