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
 * Enter on the edit box saves the text, and the text is compared with the text already on
 * the message: unchanged text has nothing to save, so the edit is dropped and the focus goes
 * back to the message box instead of the message saving its own content. The mocked state,
 * modals and query hook record every focus, clear and save, so a test presses Enter through
 * the editor's `onComplete` and reads back what the component did with the text.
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

/**
 * The draft, the modals and the mutation the component talks to, recording what it did with
 * the text it was given: the content the editor holds, how often the edit was cleared, where
 * focus was sent, what was saved, what the message was asked to save, and the modal opened.
 */
const edit = vi.hoisted(() => ({
  content: "editing",
  cleared: 0,
  focused: [] as Array<readonly (string | "_focus")[]>,
  mutated: [] as string[],
  edited: [] as string[],
  modals: [] as Array<Record<string, unknown>>,
}));

vi.mock("@revolt/client", () => ({
  useClient: () => () => ({}),
}));

vi.mock("@revolt/modal", () => ({
  useModals: () => ({
    isOpen: () => false,
    openModal: (modal: Record<string, unknown>) => {
      edit.modals.push(modal);
    },
    pop: () => undefined,
    showError: () => undefined,
  }),
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({
    draft: {
      get editingMessageContent() {
        return edit.content;
      },
      setEditingMessage: () => {
        edit.cleared += 1;
      },
      setEditingMessageContent: (content: string) => {
        edit.content = content;
      },
      _setNodeReplacement: (id: readonly (string | "_focus")[]) => {
        edit.focused.push(id);
      },
    },
  }),
}));

vi.mock("@revolt/keybinds", () => ({
  KeybindAction: { CHAT_CANCEL_EDITING: "chat_cancel_editing" },
  createKeybind: () => undefined,
}));

vi.mock("@tanstack/solid-query", () => ({
  useMutation: (options: unknown) => {
    const resolved = (typeof options === "function" ? options() : options) as {
      mutationFn?: (content: string) => unknown;
      onSuccess?: () => unknown;
    };

    return {
      isPending: false,
      mutate: (content: string) => {
        edit.mutated.push(content);
        resolved.mutationFn?.(content);
        resolved.onSuccess?.();
      },
    };
  },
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
    edit: ({ content }: { content: string }) => {
      edit.edited.push(content);
    },
  } as unknown as Message;

  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(render(() => EditMessage({ message }), container));
  return container;
}

/** Press Enter on the edit box, the way the editor does when the key lands in it. */
function pressEnter() {
  (editor.props?.onComplete as () => void)();
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  editor.props = undefined;
  edit.content = "editing";
  edit.cleared = 0;
  edit.focused = [];
  edit.mutated = [];
  edit.edited = [];
  edit.modals = [];
  document.body.replaceChildren();
});

describe("EditMessage", () => {
  test("the editor it draws is marked for formatting", () => {
    const container = renderEdit();

    expect(container.querySelector('[data-probe="editor"]')).not.toBe(null);
    expect(editor.props?.formatting).toBe(true);
  });

  test("Enter on unchanged text drops the edit instead of saving the same content", () => {
    renderEdit();

    pressEnter();

    expect(edit.cleared).toBe(1);
    expect(edit.focused).toEqual([["_focus"]]);
    expect(edit.mutated).toEqual([]);
    expect(edit.edited).toEqual([]);
  });

  test("Enter on changed text saves it and clears the edit", () => {
    edit.content = "editing again";
    renderEdit();

    pressEnter();

    expect(edit.mutated).toEqual(["editing again"]);
    expect(edit.edited).toEqual(["editing again"]);
    expect(edit.cleared).toBe(1);
    expect(edit.focused).toEqual([["_focus"]]);
  });

  test("Enter on an empty edit box asks to delete the message", () => {
    edit.content = "";
    renderEdit();

    pressEnter();

    expect(edit.modals).toHaveLength(1);
    expect(edit.modals[0]).toMatchObject({ type: "delete_message" });
    expect(edit.mutated).toEqual([]);
  });
});
