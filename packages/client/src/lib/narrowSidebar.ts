/**
 * The narrow-desktop sidebar collapse.
 *
 * At 1180px the server rail (56px), the channel sidebar (248px) and main still sit
 * side by side; below it the voice call card — sized when a call joins — covers the
 * channel sidebar, and the channel list crushes main to a sliver. The sidebar
 * collapses itself below the threshold and the header's toggle opens it back up.
 *
 * `Interface.tsx` wires `narrowSidebar` directly to `window.innerWidth` on mount and
 * on every `resize` event, so the predicate is the single source of truth for the
 * viewport width the collapse decision uses.
 */

/** Viewport width in pixels the sidebar needs to stay open */
export const NARROW_SIDEBAR_WIDTH = 1180;

/** Media query for the narrow-desktop range: matches whenever the viewport is narrower than the width the sidebar needs */
export const NARROW_SIDEBAR_QUERY = `(max-width: ${NARROW_SIDEBAR_WIDTH - 1}px)`;

/**
 * Whether a viewport width is too narrow for the rail, channel sidebar and main to
 * sit side by side. Fail-open: a zero, negative, NaN or infinite width keeps the
 * sidebar open.
 *
 * @param width Viewport width in pixels
 */
export function narrowSidebar(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width < NARROW_SIDEBAR_WIDTH;
}
