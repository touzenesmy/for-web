/**
 * Tests for the spellcheck nudge applied when an editor opens with preloaded
 * text (the message edit box). Chromium only scans a focused editable after it
 * changes, so the nudge makes a transient edit that leaves the document and the
 * selection identical and adds nothing to the undo history.
 *
 * @see TextEditor2.tsx
 */
import { describe, expect, test } from "vitest";

import { history, undo, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";

import { spellcheckNudge } from "./spellcheckNudge";

function nudged(doc: string, anchor: number, head = anchor) {
  let state = EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [history()],
  });
  const before = state;
  for (const spec of spellcheckNudge(doc.length))
    state = state.update(spec).state;
  return { state, before };
}

describe("spellcheckNudge", () => {
  test("leaves an empty document alone", () => {
    expect(spellcheckNudge(0)).toStrictEqual([]);
  });

  test("restores the exact document text and selection", () => {
    const { state } = nudged("as sda", 2, 5);
    expect(state.sliceDoc()).toBe("as sda");
    expect(state.selection.main.anchor).toBe(2);
    expect(state.selection.main.head).toBe(5);
  });

  test("adds nothing to the undo history", () => {
    const { state } = nudged("as sda", 6);
    expect(undoDepth(state)).toBe(0);
    const view = {
      state,
      dispatch: (tr: { state: EditorState }) => {
        view.state = tr.state;
      },
    };
    expect(undo(view)).toBe(false);
    expect(view.state.sliceDoc()).toBe("as sda");
  });

  test("does not leave a trailing space", () => {
    const { state } = nudged("as sda", 6);
    expect(state.sliceDoc().endsWith(" ")).toBe(false);
    expect(state.doc.length).toBe(6);
  });
});
