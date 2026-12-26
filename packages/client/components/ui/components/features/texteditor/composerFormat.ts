/**
 * Actions offered by the desktop native context menu on the composer.
 */
export type ComposerFormatAction =
  | "bold"
  | "italic"
  | "strikethrough"
  | "inlineCode"
  | "codeBlock"
  | "quote"
  | "spoiler";

/**
 * Formatting actions in menu order (no underline: Stoat's markdown has none)
 */
export const COMPOSER_FORMAT_ACTIONS: readonly ComposerFormatAction[] = [
  "bold",
  "italic",
  "strikethrough",
  "inlineCode",
  "codeBlock",
  "quote",
  "spoiler",
];

/**
 * A document edit to apply to the composer, in new-document coordinates.
 * `from`/`to` replace the document range `[from, to)` with `insert`; the
 * selection is set to `[anchor, head]` afterwards.
 */
export interface ComposerFormatEdit {
  from: number;
  to: number;
  insert: string;
  anchor: number;
  head: number;
}

const INLINE_MARKERS: Record<
  Exclude<ComposerFormatAction, "codeBlock" | "quote">,
  string
> = {
  bold: "**",
  italic: "*",
  strikethrough: "~~",
  inlineCode: "`",
  spoiler: "||",
};

const CODE_FENCE = "```";
const QUOTE_PREFIX = "> ";

/**
 * Compute the edit a formatting action performs on a document.
 *
 * Inline actions wrap the selection in their markers, unwrap it when the
 * selection already carries them (surrounding, internal, or both), and keep
 * the selection on the text when wrapped. `codeBlock` and `quote` work on the
 * whole lines the selection touches.
 *
 * @param text Current document text
 * @param from Selection start
 * @param to Selection end
 * @param action Formatting action to apply
 */
export function computeComposerFormatEdit(
  text: string,
  from: number,
  to: number,
  action: ComposerFormatAction,
): ComposerFormatEdit {
  const length = text.length;
  const start = Math.max(0, Math.min(length, Math.min(from, to)));
  const end = Math.max(0, Math.min(length, Math.max(from, to)));
  const selected = text.slice(start, end);

  if (action === "codeBlock") {
    return codeBlockEdit(text, start, end);
  }

  if (action === "quote") {
    return quoteEdit(text, start, end);
  }

  const marker = INLINE_MARKERS[action];
  const len = marker.length;

  // Unwrap the markers surrounding the selection
  if (
    start >= len &&
    end + len <= length &&
    text.slice(start - len, start) === marker &&
    text.slice(end, end + len) === marker
  ) {
    return {
      from: start - len,
      to: end + len,
      insert: selected,
      anchor: start - len,
      head: start - len + selected.length,
    };
  }

  // Unwrap markers the selection itself starts and ends with
  const inner = selected.slice(len, selected.length - len);
  if (
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    selected.length > 2 * len &&
    !inner.startsWith(marker) &&
    !inner.endsWith(marker)
  ) {
    return {
      from: start,
      to: end,
      insert: inner,
      anchor: start,
      head: start + inner.length,
    };
  }

  // Wrap the selection
  return {
    from: start,
    to: end,
    insert: `${marker}${selected}${marker}`,
    anchor: start + len,
    head: end + len,
  };
}

/**
 * Toggle a fenced code block over the lines the selection touches.
 *
 * @param text Current document text
 * @param start Selection start
 * @param end Selection end
 */
function codeBlockEdit(
  text: string,
  start: number,
  end: number,
): ComposerFormatEdit {
  const blockStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
  const searchFrom = start === end ? start : end - 1;
  const newline = text.indexOf("\n", searchFrom);
  const blockEnd = newline === -1 ? text.length : newline;
  const block = text.slice(blockStart, blockEnd);

  if (
    block.startsWith(CODE_FENCE) &&
    block.endsWith(CODE_FENCE) &&
    block.length > CODE_FENCE.length
  ) {
    const firstNl = block.indexOf("\n");
    const inner =
      firstNl === -1 ? "" : block.slice(firstNl + 1, block.lastIndexOf("\n"));
    const map = (position: number): number =>
      blockStart + Math.min(position - blockStart, inner.length);
    return {
      from: blockStart,
      to: blockEnd,
      insert: inner,
      anchor: map(start),
      head: map(end),
    };
  }

  const insert = `${CODE_FENCE}\n${block}\n${CODE_FENCE}`;
  return {
    from: blockStart,
    to: blockEnd,
    insert,
    anchor: start + CODE_FENCE.length + 1,
    head: end + CODE_FENCE.length + 1,
  };
}

/**
 * Toggle quote markers on the lines the selection touches. Lines already
 * quoted lose their prefix, others gain one; selection positions shift by the
 * per-line deltas.
 *
 * @param text Current document text
 * @param start Selection start
 * @param end Selection end
 */
function quoteEdit(
  text: string,
  start: number,
  end: number,
): ComposerFormatEdit {
  const blockStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
  const searchFrom = start === end ? start : end - 1;
  const newline = text.indexOf("\n", searchFrom);
  const blockEnd = newline === -1 ? text.length : newline;
  const lines = text.slice(blockStart, blockEnd).split("\n");

  const deltas = lines.map((line) =>
    line.startsWith(QUOTE_PREFIX) ? -QUOTE_PREFIX.length : QUOTE_PREFIX.length,
  );
  const insert = lines
    .map((line, i) =>
      deltas[i] > 0 ? QUOTE_PREFIX + line : line.slice(QUOTE_PREFIX.length),
    )
    .join("\n");

  const shift = (position: number): number => {
    let offset = blockStart;
    for (let i = 0; i < lines.length; i++) {
      const lineEnd = offset + lines[i].length;
      if (position <= lineEnd) return position + deltas[i];
      offset = lineEnd + 1;
    }
    return position + deltas[deltas.length - 1];
  };

  return {
    from: blockStart,
    to: blockEnd,
    insert,
    anchor: Math.max(0, shift(start)),
    head: Math.max(0, shift(end)),
  };
}
