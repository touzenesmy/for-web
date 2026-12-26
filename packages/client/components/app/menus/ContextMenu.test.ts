/**
 * @vitest-environment jsdom
 *
 * The shared context menu root, and the marker that makes it findable: every menu the
 * page draws for a right-click — messages, channels, users, notifications — renders
 * through this root, and the desktop client's native menu hit-tests the click point
 * against `[data-stoat-context-menu]` in the page to decide whether the page already
 * drew a menu over it. The attribute is the contract between the two sides, so it has
 * to sit on the root of every menu, and survive the caller's props being spread onto
 * the root after it.
 *
 * `@revolt/ui` is mocked the way the other render tests do it — the primitives only
 * have to import — and the real `ContextMenu` renders into jsdom: the root carries the
 * marker, the menu's children land inside it, and a caller's class coexists with the
 * marker instead of displacing it.
 */
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ContextMenu } from "./ContextMenu";

vi.mock("@revolt/ui", () => ({
  Symbol: () => null,
  Text: () => null,
  useActionSheet: () => ({}),
}));

/**
 * Disposer of every render, so a menu left holding a floating-ui reference does not
 * leak it into the next test.
 */
const disposers: Array<() => void> = [];

/** Render one menu into a container the way a menu component draws it. */
function renderMenu(className?: string) {
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(
    render(
      () =>
        ContextMenu({
          class: className,
          children: "Copy link",
        }),
      container,
    ),
  );
  return container;
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
});

describe("ContextMenu", () => {
  test("the root carries the marker the desktop client looks for", () => {
    const container = renderMenu();
    const root = container.firstElementChild;
    expect(root?.hasAttribute("data-stoat-context-menu")).toBe(true);
  });

  test("the marker survives the caller's props and keeps children inside the root", () => {
    const container = renderMenu("menu");
    const root = container.firstElementChild as HTMLElement;
    expect(root.hasAttribute("data-stoat-context-menu")).toBe(true);
    expect(root.classList.contains("menu")).toBe(true);
    expect(root.textContent).toBe("Copy link");
  });
});
