import { type TransactionSpec, Transaction } from "@codemirror/state";

/**
 * Chromium only spells the text in an editable after it has been mutated while
 * focused. Text preloaded into the editor (such as a message being edited) is
 * inserted while the editor is still unfocused, so the browser never scans it
 * and no misspellings are underlined. A transient edit, reverted in the same
 * tick, dirties the focused content without changing the value or touching
 * history.
 */
export function spellcheckNudge(textLength: number): TransactionSpec[] {
  if (!textLength) return [];
  return [
    {
      changes: { from: textLength, insert: " " },
      annotations: Transaction.addToHistory.of(false),
    },
    {
      changes: { from: textLength, to: textLength + 1 },
      annotations: Transaction.addToHistory.of(false),
    },
  ];
}
