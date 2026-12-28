/**
 * @vitest-environment jsdom
 *
 * The editing editor is the composer's editor: a message being edited offers the same
 * native formatting the message box does, so EditMessage has to hand the `formatting` flag
 * to TextEditor2 the way MessageBox does. The flag is what marks the editor root for the
 * desktop context menu and registers its view for the formatting actions, so the proof sits
 * at the seam: the real EditMessage renders into jsdom with a mocked TextEditor2 that
 * records the props it was given, and the test reads the flag back off the editor.
 *
 * The contexts the component reads — client, modals, application state, keybinds — and the
 * query hook are mocked the way the other render tests do it, so EditMessage renders with
 * no app around it.
 */
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { Message } from "@stoat/lib";

import { EditMessage } from "./EditMessage";

/**
 * The props the mocked editor was last given, so a test can read them back.
 */
const editor = vi.hoisted(() => ({
  props: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@revolt/client", () => ({
  useClient: () => () => ({}),
}));

vi.mock("@revolt/modal", () => ({
  useModals: () => ({
    isOpen: () => false,
    openModal: () => undefined,
    pop: () => undefined,
    showError: () => undefined,
  }),
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({
    draft: {
      editingMessageContent: "editing",
      setEditingMessage: () => undefined,
      setEditingMessageContent: () => undefined,
      _setNodeReplacement: () => undefined,
    },
  }),
}));

vi.mock("@revolt/keybinds", () => ({
  KeybindAction: { CHAT_CANCEL_EDITING: "chat_cancel_editing" },
  createKeybind: () => undefined,
}));

vi.mock("@tanstack/solid-query", () => ({
  useMutation: () => ({ isPending: false, mutate: () => undefined }),
}));

vi.mock("@revolt/ui", async () => {
  const { HookScope } =
    await import("@revolt/ui/components/utils/selectorHooks");
  return { HookScope, Text: () => null };
});

vi.mock("@revolt/ui/components/features/texteditor/TextEditor2", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    TextEditor2: (props: Record<string, unknown>) => {
      editor.props = props;
      return h("div", { "data-probe": "editor" });
    },
  };
});

/**
 * Disposer of every render, so an editor left holding a keybind does not leak it into the
 * next test.
 */
const disposers: Array<() => void> = [];

/** Render the edit box the way the message list draws it. */
function renderEdit() {
  const message = {
    content: "editing",
    edit: () => undefined,
  } as unknown as Message;

  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(render(() => EditMessage({ message }), container));
  return container;
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  editor.props = undefined;
  document.body.replaceChildren();
});

describe("EditMessage", () => {
  test("the editor it draws is marked for formatting", () => {
    const container = renderEdit();

    expect(container.querySelector('[data-probe="editor"]')).not.toBe(null);
    expect(editor.props?.formatting).toBe(true);
  });
});
