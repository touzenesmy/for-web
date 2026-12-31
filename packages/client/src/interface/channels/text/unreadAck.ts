/**
 * Whether a channel entered at a highlighted message should acknowledge it.
 *
 * A message link to a message the user was mentioned in lands the channel in
 * the middle of its history, so the at-the-end check in the channel page never
 * fires and the read position stays frozen: the mention keeps the channel
 * unread, and every later visit anchors back to the same message. The channel
 * counts as read when the user was taken straight to the mention.
 *
 * @param state.unread Whether the channel is currently unread
 * @param state.atEnd Whether the channel is positioned at its end
 * @param state.messageId The message id highlighted by the current route
 * @param state.mentionedIds Message ids the user was mentioned in
 */
export function shouldAckMention({
  unread,
  atEnd,
  messageId,
  mentionedIds,
}: {
  unread: boolean;
  atEnd: boolean;
  messageId: string | undefined;
  mentionedIds: Iterable<string> | undefined;
}): boolean {
  return (
    unread &&
    !atEnd &&
    messageId !== undefined &&
    mentionedIds !== undefined &&
    [...mentionedIds].includes(messageId)
  );
}

/**
 * Whether the "new messages" anchor should be cleared once a channel is no
 * longer unread.
 *
 * The anchor is set when a channel is entered while unread and only cleared by
 * dismissing it, jumping to the end, or re-entering the channel as read. When
 * the channel is marked as read while the anchor is still showing, the bar
 * would otherwise stay on screen until it is dismissed.
 *
 * @param state.unread Whether the channel is currently unread
 * @param state.anchor The last unread message id the bar points at
 */
export function shouldClearAnchor({
  unread,
  anchor,
}: {
  unread: boolean;
  anchor: string | undefined;
}): boolean {
  return !unread && anchor !== undefined;
}
