/**
 * @vitest-environment jsdom
 *
 * Selecting a block of messages that contains an edited one must not pull the "(edited)"
 * marker into the selection: the marker sits inside the selectable gutter and header, so a
 * drag across messages would otherwise end on it. Both layouts the marker appears in render
 * it through their own element — the tail gutter's timestamp div and the header row's
 * edited span — and each must carry the non-selectable class the fix computes. The compact
 * layout marks its edit symbol through Symbol.tsx, which sets `user-select: none` itself.
 *
 * The contexts the container reads — the message, the device, the locale macro — and the
 * toolbar, ripple and typography it pulls in are mocked the way the other render tests do
 * it, so MessageContainer renders with no app around it and the test reads the classes back
 * off the markers.
 */
import { JSX } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { default as h } from "solid-js/h";
import { css } from "styled-system/css";

import { MessageContainer } from "./Container";

/**
 * The mocked components read `props` outside a tracked scope on purpose: they exist to
 * render their children and values, not to react to their props.
 */
/* eslint-disable solid/reactivity */

vi.mock("@revolt/app", () => ({
  useMessage: () => ({ message: { id: "message-id" } }),
}));

vi.mock("@revolt/common", () => ({
  useDevice: () => ({ isMobile: false, isIOSTouch: false }),
}));

vi.mock("@revolt/ui/components/utils", async () => {
  const { default: h } = await import("solid-js/h");
  const { Symbol } = await import("@revolt/ui/components/utils/Symbol");
  return {
    HookScope: (props: { children?: unknown }) =>
      h("div", null, props.children),
    NonBreakingText: (props: { children?: unknown }) =>
      h("div", null, props.children),
    OverflowingText: (props: { children?: unknown }) =>
      h("div", null, props.children),
    Symbol,
    Time: (props: { value?: unknown }) => h("time", null, String(props.value)),
  };
});

vi.mock("@lingui/solid/macro", () => ({
  useLingui: () => ({
    /**
     * The macro is not compiled in tests, so `t` receives the uncompiled tagged-template
     * form: the strings array, then the values it is missing. A message with no placeholders
     * arrives as a single string.
     */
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
}));

vi.mock("./MessageToolbar", async () => {
  const { default: h } = await import("solid-js/h");
  return { MessageToolbar: () => h("div") };
});

vi.mock("@revolt/ui/components/design", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Ripple: () => h("div"),
    typography: { raw: () => ({}) },
  };
});

/**
 * `use:floating` compiles down to a reference to the directive, which a vite build resolves
 * against the bundle scope. Rendering the container directly leaves it unbound, so the test
 * stands in for it.
 */
vi.stubGlobal("floating", () => undefined);

/**
 * The class the fix computes for every edited marker: the same `css` call the component makes,
 * hashed by the same styled-system instance, so the expected name is known without a
 * stylesheet.
 */
const noSelect = css({ userSelect: "none" });

const TIMESTAMP = new Date("2026-12-30T12:00:00.000Z");
const EDITED = new Date("2026-12-30T13:00:00.000Z");

type MessageProps = Parameters<typeof MessageContainer>[0];

/**
 * Disposer of every render, so a container left holding an effect does not leak it into the
 * next test.
 */
const disposers: Array<() => void> = [];

/** Render one message container into a fresh body slot. */
function renderMessage(props: Partial<MessageProps>) {
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(
    render(
      () =>
        MessageContainer({
          avatar: h("div") as unknown as JSX.Element,
          username: h("span", null, "user") as unknown as JSX.Element,
          children: h(
            "span",
            null,
            "message content",
          ) as unknown as JSX.Element,
          timestamp: TIMESTAMP,
          ...props,
        }),
      container,
    ),
  );
  return container;
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
});

describe("MessageContainer", () => {
  test("the edited marker in the tail gutter drops out of a selection", () => {
    const container = renderMessage({ tail: true, edited: EDITED });

    const marker = container.querySelector(
      '[data-part="timestamp"]',
    )?.firstElementChild;

    expect(marker?.className.split(" ")).toContain(noSelect);
    expect(marker?.textContent).toBe("(edited)");
  });

  test("the edited marker in the header drops out of a selection", () => {
    const container = renderMessage({ edited: EDITED });

    const marker = container.querySelector('[data-part="edited"]');

    expect(marker?.className.split(" ")).toContain(noSelect);
    expect(marker?.textContent).toBe("(edited)");
  });

  test("the compact layout keeps its edit symbol out of a selection", () => {
    const container = renderMessage({ compact: true, edited: EDITED });

    const symbol = container.querySelector(".material-symbols-outlined");

    /**
     * The class Symbol.tsx computes for the glyph: the same `css` call it makes for the
     * symbol, so the compact marker is checked against what the component actually renders.
     */
    const symbolClasses = css({
      fontSize: "inherit",
      fontWeight: `${undefined} !important`,
      userSelect: "none",
    }).split(" ");

    const renderedClasses = symbol?.className.split(" ") ?? [];
    for (const name of symbolClasses) expect(renderedClasses).toContain(name);
  });
});
