/**
 * @vitest-environment jsdom
 *
 * The screen share settings dialog: a quality button group, an audio checkbox,
 * a "don't ask me again" checkbox, and the Dialog Go action that writes the
 * choice back to the voice store.
 *
 * The Dialog probe records its props AND renders children — unlike the picker
 * tests, where the stock form never mounts — so the ButtonGroup buttons and
 * Checkboxes land in the container. The Go action drives `onSubmit` directly;
 * `Form2.useSubmitHandler` is stubbed to a no-op submit.
 *
 * Checkbox order follows the JSX: with audio, [0] is "Share audio" and [1] is
 * "Don't ask me again"; without audio only the dontAsk box renders.
 */
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ScreenShareSettingsModal } from "./ScreenShareSettings";

/* eslint-disable solid/reactivity */

/**
 * The prop shape of the modal component.
 */
type SettingsProps = Parameters<typeof ScreenShareSettingsModal>[0];

/**
 * The props the Dialog probe records: the action list (Go), the close handler,
 * and the children it renders.
 */
type DialogProps = {
  actions?: Array<{ onClick?: () => unknown }>;
  onClose?: () => unknown;
  children?: unknown;
};

/**
 * Shared state across tests: the Dialog props the component pushed, and the
 * voice store slice the dialog reads and writes.
 */
const settingsState = vi.hoisted(() => ({
  dialogProps: [] as Array<DialogProps>,
  voice: {
    screenShareAudio: false,
    screenShareQuality: "low" as string | undefined,
    screenShareQualityAsk: true,
  },
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({ voice: settingsState.voice }),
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

vi.mock("@revolt/rtc/components/RoomVideoTrack", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    RoomVideoTrack: () => h("div", { "data-probe": "video-track" }),
  };
});

vi.mock("@revolt/ui", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Column: (props: { children?: unknown }) =>
      h("div", { "data-probe": "column" }, props.children),
    Dialog: (props: DialogProps) => {
      settingsState.dialogProps.push(props);
      return h("div", { "data-probe": "dialog" }, props.children);
    },
    Form2: Object.assign(() => h("div"), {
      ButtonGroup: (props: {
        buttonDefinitions: Array<{ children: unknown; value: unknown }>;
        control: { setValue: (value: unknown) => void };
      }) =>
        h(
          "div",
          { "data-probe": "button-group" },
          props.buttonDefinitions.map((def) =>
            h(
              "button",
              {
                "data-value": String(def.value),
                onClick: () => props.control.setValue(def.value),
              },
              def.children,
            ),
          ),
        ),
      Checkbox: (props: {
        control: { value: boolean; setValue: (value: boolean) => void };
      }) =>
        h("input", {
          type: "checkbox",
          "data-probe": "checkbox",
          checked: props.control.value,
          onChange: (e: Event) =>
            props.control.setValue((e.target as HTMLInputElement).checked),
        }),
      useSubmitHandler: () => () => false,
    }),
  };
});

/**
 * Render the settings dialog into a fresh container and return the DOM handle
 * plus the local callback/onClose/onCancel refs (the props carry them as
 * functions, so the test can assert on them without reaching through `props`).
 */
function renderSettings(overrides: Record<string, unknown> = {}) {
  const callback = vi.fn();
  const onClose = vi.fn();
  const onCancel = vi.fn();
  const props = {
    type: "screen_share_settings",
    show: true,
    trackReference: {
      participant: {},
      publication: {},
      source: "screen_share",
    },
    qualities: [
      { name: "low", fullName: "720p 60FPS" },
      { name: "high", fullName: "1080p 60FPS" },
    ],
    audio: true,
    callback,
    onClose,
    onCancel,
    ...overrides,
  } as unknown as SettingsProps;
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(render(() => ScreenShareSettingsModal(props), container));
  return { container, props, callback, onClose, onCancel };
}

const checkboxes = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
  );

/**
 * The Dialog's Go action — the second action entry, whose onClick runs
 * `onSubmit` and returns false.
 */
const go = () => settingsState.dialogProps[0]!["actions"]![1]!.onClick!();

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
  settingsState.dialogProps.length = 0;
  settingsState.voice.screenShareAudio = false;
  settingsState.voice.screenShareQuality = "low";
  settingsState.voice.screenShareQualityAsk = true;
});

describe("ScreenShareSettingsModal", () => {
  test("Go submits the current quality and closes", async () => {
    const { container, callback, onClose } = renderSettings();
    const boxes = checkboxes(container);
    expect(boxes.length).toBe(2);
    expect(boxes[0]!.checked).toBe(false);
    expect(boxes[1]!.checked).toBe(false);
    go();
    await flush();
    expect(callback).toHaveBeenCalledWith("low", false);
    expect(settingsState.voice.screenShareQuality).toBe("low");
    expect(settingsState.voice.screenShareQualityAsk).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("choosing a quality updates the voice store", async () => {
    const { container, callback } = renderSettings();
    container.querySelector<HTMLButtonElement>('[data-value="high"]')!.click();
    await flush();
    go();
    await flush();
    expect(callback).toHaveBeenCalledWith("high", false);
    expect(settingsState.voice.screenShareQuality).toBe("high");
    expect(settingsState.voice.screenShareQualityAsk).toBe(true);
  });

  test("don't ask me again persists the audio choice", async () => {
    const { container, callback } = renderSettings();
    const boxes = checkboxes(container);
    boxes[0]!.checked = true;
    boxes[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    boxes[1]!.checked = true;
    boxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    go();
    await flush();
    expect(settingsState.voice.screenShareQualityAsk).toBe(false);
    expect(settingsState.voice.screenShareAudio).toBe(true);
    expect(callback).toHaveBeenCalledWith("low", true);
  });

  test("without audio the checkbox is gone and the note shows", async () => {
    const { container, callback } = renderSettings({ audio: false });
    const boxes = checkboxes(container);
    expect(boxes.length).toBe(1);
    expect(container.textContent ?? "").toContain("Audio disabled by browser");
    go();
    await flush();
    expect(callback).toHaveBeenCalledWith("low", false);
    expect(settingsState.voice.screenShareAudio).toBe(false);
  });

  test("the dialog close cancels then closes", () => {
    const { onClose, onCancel } = renderSettings();
    settingsState.dialogProps[0]!["onClose"]!();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
