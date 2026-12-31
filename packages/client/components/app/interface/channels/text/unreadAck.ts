/**
 * Whether the cached scroll position of a channel should be restored on entry.
 *
 * A channel that is still unread and was last viewed in the middle of its
 * history keeps its cached position, which pins the view away from the end:
 * the acknowledge effect in the channel page only marks the channel read when
 * it is positioned at the end, so the read position never advances, the
 * mention keeps the channel unread, and every later visit lands back in the
 * middle of the history. Restoring the position only for read channels (or
 * when the cache says we were at the end) lets an unread channel land at the
 * end and be acknowledged.
 *
 * @param state.unread Whether the channel is currently unread
 * @param state.atEnd Whether the cached position was at the end
 */
export function shouldRestoreScroll({
  unread,
  atEnd,
}: {
  unread: boolean;
  atEnd: boolean;
}): boolean {
  return !unread || atEnd;
}
