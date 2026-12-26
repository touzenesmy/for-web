/**
 * Tests for the pure composer format edit computation.
 *
 * @see composerFormat.ts
 */
import { describe, expect, test } from "vitest";

import { EditorState } from "@codemirror/state";

import {
  COMPOSER_FORMAT_ACTIONS,
  computeComposerFormatEdit,
} from "./composerFormat";

/**
 * Apply a computed edit to a document, the way a CodeMirror view would, and
 * read back the resulting text and selection.
 *
 * @param text Document text
 * @param edit Edit to apply
 */
function applyEdit(
  text: string,
  edit: ReturnType<typeof computeComposerFormatEdit>,
): { text: string; anchor: number; head: number } {
  const state = EditorState.create({ doc: text });
  const transaction = state.update({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.anchor, head: edit.head },
  });
  const applied = transaction.state;
  return {
    text: applied.sliceDoc(),
    anchor: applied.selection.main.anchor,
    head: applied.selection.main.head,
  };
}

describe("computeComposerFormatEdit", () => {
  test("bold wraps a selection", () => {
    const edit = computeComposerFormatEdit("hello world", 0, 5, "bold");
    expect(edit).toStrictEqual({
      from: 0,
      to: 5,
      insert: "**hello**",
      anchor: 2,
      head: 7,
    });
    expect(applyEdit("hello world", edit).text).toBe("**hello** world");
  });

  test("italic wraps a collapsed cursor by inserting empty markers", () => {
    const edit = computeComposerFormatEdit("hi", 2, 2, "italic");
    expect(edit).toStrictEqual({
      from: 2,
      to: 2,
      insert: "**",
      anchor: 3,
      head: 3,
    });
    const applied = applyEdit("hi", edit);
    expect(applied.text).toBe("hi**");
    expect(applied.anchor).toBe(3);
  });

  test("bold unwraps surrounding markers", () => {
    const edit = computeComposerFormatEdit("a **bold** tail", 4, 8, "bold");
    expect(edit).toStrictEqual({
      from: 2,
      to: 10,
      insert: "bold",
      anchor: 2,
      head: 6,
    });
    expect(applyEdit("a **bold** tail", edit).text).toBe("a bold tail");
  });

  test("bold unwraps surrounding markers with a collapsed selection", () => {
    const edit = computeComposerFormatEdit("a **** tail", 4, 4, "bold");
    expect(edit).toStrictEqual({
      from: 2,
      to: 6,
      insert: "",
      anchor: 2,
      head: 2,
    });
    expect(applyEdit("a **** tail", edit).text).toBe("a  tail");
  });

  test("italic unwraps surrounding markers", () => {
    const edit = computeComposerFormatEdit("a *it* tail", 3, 5, "italic");
    expect(edit).toStrictEqual({
      from: 2,
      to: 6,
      insert: "it",
      anchor: 2,
      head: 4,
    });
    expect(applyEdit("a *it* tail", edit).text).toBe("a it tail");
  });

  test("inlineCode unwraps surrounding backticks", () => {
    const edit = computeComposerFormatEdit("`code` here", 1, 5, "inlineCode");
    expect(edit).toStrictEqual({
      from: 0,
      to: 6,
      insert: "code",
      anchor: 0,
      head: 4,
    });
    expect(applyEdit("`code` here", edit).text).toBe("code here");
  });

  test("spoiler unwraps surrounding pipes", () => {
    const edit = computeComposerFormatEdit("||spoiled||", 2, 9, "spoiler");
    expect(edit).toStrictEqual({
      from: 0,
      to: 11,
      insert: "spoiled",
      anchor: 0,
      head: 7,
    });
    expect(applyEdit("||spoiled||", edit).text).toBe("spoiled");
  });

  test("bold unwraps markers the selection itself carries", () => {
    const edit = computeComposerFormatEdit("**bold** text", 0, 8, "bold");
    expect(edit).toStrictEqual({
      from: 0,
      to: 8,
      insert: "bold",
      anchor: 0,
      head: 4,
    });
    expect(applyEdit("**bold** text", edit).text).toBe("bold text");
  });

  test("italic-on-bold does not unwrap to the inner star", () => {
    const edit = computeComposerFormatEdit("**bold** text", 0, 8, "italic");
    expect(edit).toStrictEqual({
      from: 0,
      to: 8,
      insert: "***bold***",
      anchor: 1,
      head: 9,
    });
    expect(applyEdit("**bold** text", edit).text).toBe("***bold*** text");
  });

  test("bold re-wraps when the selection only starts with the marker", () => {
    const edit = computeComposerFormatEdit("a **bold* tail", 0, 4, "bold");
    expect(edit.insert).toBe("**a ****");
    expect(edit.anchor).toBe(2);
    expect(edit.head).toBe(6);
  });

  test("multiline selection keeps line breaks", () => {
    const edit = computeComposerFormatEdit("one\n**two**\nthree", 0, 4, "bold");
    expect(edit).toStrictEqual({
      from: 0,
      to: 4,
      insert: "**one\n**",
      anchor: 2,
      head: 6,
    });
    expect(applyEdit("one\n**two**\nthree", edit).text).toBe(
      "**one\n****two**\nthree",
    );
  });

  test("codeBlock wraps the touched lines in a fence", () => {
    const edit = computeComposerFormatEdit("a\nb\n", 2, 3, "codeBlock");
    expect(edit).toStrictEqual({
      from: 2,
      to: 3,
      insert: "```\nb\n```",
      anchor: 6,
      head: 7,
    });
    expect(applyEdit("a\nb\n", edit).text).toBe("a\n```\nb\n```\n");
  });

  test("codeBlock unwraps a fenced block", () => {
    const edit = computeComposerFormatEdit(
      "```\nhello\n```\n",
      0,
      13,
      "codeBlock",
    );
    expect(edit).toStrictEqual({
      from: 0,
      to: 13,
      insert: "hello",
      anchor: 0,
      head: 5,
    });
    expect(applyEdit("```\nhello\n```\n", edit).text).toBe("hello\n");
  });

  test("quote adds a prefix to unquoted lines", () => {
    const edit = computeComposerFormatEdit("hello\nworld", 0, 5, "quote");
    expect(edit).toStrictEqual({
      from: 0,
      to: 5,
      insert: "> hello",
      anchor: 2,
      head: 7,
    });
    expect(applyEdit("hello\nworld", edit).text).toBe("> hello\nworld");
  });

  test("quote strips the prefix from quoted lines", () => {
    const edit = computeComposerFormatEdit("> quoted line", 0, 5, "quote");
    expect(edit.insert).toBe("quoted line");
    expect(applyEdit("> quoted line", edit).text).toBe("quoted line");
  });

  test("quote toggles the first line and shifts the selection", () => {
    const edit = computeComposerFormatEdit("a\n> b\n> c", 0, 1, "quote");
    expect(edit).toStrictEqual({
      from: 0,
      to: 1,
      insert: "> a",
      anchor: 2,
      head: 3,
    });
    expect(applyEdit("a\n> b\n> c", edit).text).toBe("> a\n> b\n> c");
  });

  test("quote unquotes the middle line and shifts the selection", () => {
    const edit = computeComposerFormatEdit("a\n> b\n> c", 2, 3, "quote");
    expect(edit).toStrictEqual({
      from: 2,
      to: 5,
      insert: "b",
      anchor: 0,
      head: 1,
    });
    expect(applyEdit("a\n> b\n> c", edit).text).toBe("a\nb\n> c");
  });

  test("every action produces an edit that applies cleanly", () => {
    const text = "some **bold** text and\n> quotes";
    for (const action of COMPOSER_FORMAT_ACTIONS) {
      const edit = computeComposerFormatEdit(text, 5, 11, action);
      const applied = applyEdit(text, edit);
      expect(applied.text.length).toBeGreaterThan(0);
      expect(applied.anchor).toBeLessThanOrEqual(applied.text.length);
      expect(applied.head).toBeLessThanOrEqual(applied.text.length);
    }
  });
});
