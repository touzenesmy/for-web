/**
 * Tests for the composer editor registry and the `window.__stoatComposerFormat`
 * API the desktop native context menu calls into.
 *
 * @see composerActions.ts
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import type { EditorView } from "@codemirror/view";

import {
  COMPOSER_MARKER,
  applyComposerFormat,
  registerComposerEditor,
  unregisterComposerEditor,
} from "./composerActions";

/**
 * A fake editor view recording the transactions dispatched to it.
 *
 * @param text Document text
 * @param from Selection start
 * @param to Selection end
 */
function fakeView(text: string, from: number, to: number) {
  const dispatched: {
    changes: { from: number; to: number; insert: string };
    selection: { anchor: number; head: number };
  }[] = [];
  const view = {
    state: {
      doc: { toString: () => text },
      selection: { main: { from, to } },
    },
    dispatch: (tr: (typeof dispatched)[number]) => void dispatched.push(tr),
  };
  return { view: view as unknown as EditorView, dispatched };
}

/**
 * A fake focused element whose `closest` answers the composer marker.
 *
 * @param root Composer root, or null when nothing matches
 */
function fakeDocument(
  root: {
    closest: (selector: string) => unknown;
  } | null,
) {
  return {
    activeElement: root
      ? { closest: (selector: string) => root.closest(selector) }
      : null,
  };
}

describe("applyComposerFormat", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("the marker matches the desktop contract", () => {
    expect(COMPOSER_MARKER).toBe("data-stoat-composer");
  });

  test("applies the edit to the focused composer", () => {
    const root = { closest: () => root };
    const { view, dispatched } = fakeView("hello world", 0, 5);
    registerComposerEditor(root as never, view);
    vi.stubGlobal("document", fakeDocument(root));

    expect(applyComposerFormat("bold")).toBe(true);
    expect(dispatched).toStrictEqual([
      {
        changes: { from: 0, to: 5, insert: "**hello**" },
        selection: { anchor: 2, head: 7 },
      },
    ]);
    unregisterComposerEditor(root as never);
  });

  test("an unknown action is rejected", () => {
    const root = { closest: () => root };
    const { view, dispatched } = fakeView("hello", 0, 5);
    registerComposerEditor(root as never, view);
    vi.stubGlobal("document", fakeDocument(root));

    expect(applyComposerFormat("underline")).toBe(false);
    expect(dispatched).toStrictEqual([]);
    unregisterComposerEditor(root as never);
  });

  test("no focused composer is a no-op", () => {
    const { view, dispatched } = fakeView("hello", 0, 5);
    const root = { closest: () => root };
    registerComposerEditor(root as never, view);
    vi.stubGlobal("document", fakeDocument(null));

    expect(applyComposerFormat("bold")).toBe(false);
    expect(dispatched).toStrictEqual([]);
    unregisterComposerEditor(root as never);
  });

  test("an unregistered focused composer is a no-op", () => {
    const focused = { closest: () => focused };
    vi.stubGlobal("document", fakeDocument(focused));

    expect(applyComposerFormat("bold")).toBe(false);
  });
});
