/**
 * Whether a cached scroll position may be restored on entry.
 *
 * The cache stores the slice of messages around the last view plus whether the
 * view was at the end. While the user is away, new messages arrive, and the
 * cache only prepends them when the cached view was at the end — so a cached
 * mid-history slice does not contain the newest messages. Restoring such a
 * slice on entry would pin the view away from the end, and the channel page
 * would acknowledge the channel with the real latest message while the newest
 * messages were never displayed. Only a read channel (which keeps its position
 * across visits) or a cached at-end view (whose slice is up to date) may be
 * restored; an unread channel in the middle of its history is discarded so the
 * normal fetch-at-end path runs and the channel can be acknowledged.
 *
 * @param state.unread Whether the channel is currently unread
 * @param state.atEnd Whether the cached position was at the end
 */
export function shouldRestoreCache({
  unread,
  atEnd,
}: {
  unread: boolean;
  atEnd: boolean;
}): boolean {
  return !unread || atEnd;
}
