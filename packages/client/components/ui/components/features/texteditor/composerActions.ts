import type { EditorView } from "@codemirror/view";

import {
  type ComposerFormatAction,
  COMPOSER_FORMAT_ACTIONS,
  computeComposerFormatEdit,
} from "./composerFormat";

/**
 * Marker attribute set on the root element of a composer editor, so the
 * desktop native context menu can tell a right-click on the composer from
 * one anywhere else.
 */
export const COMPOSER_MARKER = "data-stoat-composer";

/**
 * Composer editors registered for native context-menu formatting, keyed by
 * their root element
 */
const editors = new Map<HTMLElement, EditorView>();

/**
 * Register a composer editor view for the formatting actions
 *
 * @param root Root element the editor was parented into
 * @param view Editor view to edit
 */
export function registerComposerEditor(
  root: HTMLElement,
  view: EditorView,
): void {
  editors.set(root, view);
}

/**
 * Unregister a composer editor view, e.g. when its component is torn down
 *
 * @param root Root element the editor was parented into
 */
export function unregisterComposerEditor(root: HTMLElement): void {
  editors.delete(root);
}

/**
 * Resolve the registered editor of the composer that currently holds focus
 */
function focusedComposerEditor(): EditorView | undefined {
  const root = document.activeElement?.closest<HTMLElement>(
    `[${COMPOSER_MARKER}]`,
  );
  return root ? editors.get(root) : undefined;
}

/**
 * Apply a formatting action to the focused composer, and select the result.
 * Called by the desktop native context menu through
 * `window.__stoatComposerFormat.apply(action)`.
 *
 * @param action Formatting action to apply
 * @returns Whether an edit was applied
 */
export function applyComposerFormat(action: string): boolean {
  if (!COMPOSER_FORMAT_ACTIONS.includes(action as ComposerFormatAction))
    return false;

  const view = focusedComposerEditor();
  if (!view) return false;

  const selection = view.state.selection.main;
  const edit = computeComposerFormatEdit(
    view.state.doc.toString(),
    selection.from,
    selection.to,
    action as ComposerFormatAction,
  );

  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.anchor, head: edit.head },
  });
  return true;
}

declare global {
  interface Window {
    __stoatComposerFormat?: { apply: (action: string) => boolean };
  }
}

// install on import: TextEditor2 imports this module, so the API is in place
// by the time any composer is mounted
if (typeof window !== "undefined") {
  window.__stoatComposerFormat = { apply: applyComposerFormat };
}
