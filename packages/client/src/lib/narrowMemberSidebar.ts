/**
 * The narrow-desktop member-list collapse.
 *
 * The left column — the server rail and the channel sidebar — keeps its place at
 * every desktop width. Below 1100px the member list (248px) folds instead: three
 * columns beside main leave it under ~548px, the floor where two 250px tiles still
 * fit side by side, and the call card crushes what is left of it. The header's
 * "members" toggle still opens the list by hand at any width.
 *
 * `Interface.tsx` wires `narrowMemberSidebar` directly to `window.innerWidth` on
 * mount and on every `resize` event, so the predicate is the single source of
 * truth for the viewport width the collapse decision uses.
 */

/** Viewport width in pixels the member list needs to stay open */
export const NARROW_MEMBER_SIDEBAR_WIDTH = 1100;

/**
 * Whether a viewport width is too narrow for the rail, channel sidebar, member
 * list and main to sit side by side. Fail-open: a zero, negative, NaN or infinite
 * width keeps the member list open.
 *
 * @param width Viewport width in pixels
 */
export function narrowMemberSidebar(width: number): boolean {
  return (
    Number.isFinite(width) &&
    width > 0 &&
    width < NARROW_MEMBER_SIDEBAR_WIDTH
  );
}