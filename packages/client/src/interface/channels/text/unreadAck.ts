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
 * @param state.focused Whether the window has focus (acknowledging an unfocused
 *   window would mark the channel read without the user looking at it)
 */
export function shouldAckMention({
  unread,
  atEnd,
  messageId,
  mentionedIds,
  focused,
}: {
  unread: boolean;
  atEnd: boolean;
  messageId: string | undefined;
  mentionedIds: Iterable<string> | undefined;
  focused: boolean;
}): boolean {
  return (
    unread &&
    !atEnd &&
    focused &&
    messageId !== undefined &&
    mentionedIds !== undefined &&
    [...mentionedIds].includes(messageId)
  );
}

/**
 * Whether the "new messages" bar should show for the current read state.
 *
 * The anchor (`lastId`) is kept as the divider anchor for the whole visit — the
 * unread divider marks where the new messages start, and the bar points at the
 * same message. The bar's own visibility follows the read state: while the
 * channel is unread the bar shows; once the channel is marked read the bar
 * clears by itself, without dropping the anchor (which would also remove the
 * unread divider in the normal flow).
 *
 * @param state.unread Whether the channel is currently unread
 * @param state.anchor The last unread message id the bar points at
 */
export function shouldShowBar({
  unread,
  anchor,
}: {
  unread: boolean;
  anchor: string | undefined;
}): boolean {
  return unread && anchor !== undefined;
}
