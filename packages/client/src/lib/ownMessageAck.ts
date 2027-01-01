/**
 * The own-message acknowledgement.
 *
 * Sending a message is a write, not a read. The server stores it and broadcasts
 * it back to us, but it never moves our read position in the channel we posted
 * in, so a channel can come back unread on *our* own message: the sidebar's dot
 * and the unread flag are both derived from that read position. Two paths hit it
 * — a message that reaches us over the socket before we have seen it (the
 * `Message` case in `events/v1.ts`), and a send whose acknowledgement the socket
 * event never got to because `Channel.sendMessage` had already created the
 * message locally. A big attachment uploaded while we were in another channel is
 * the second one.
 *
 * Both sites therefore acknowledge their own message, and share this predicate so
 * the two cannot drift. It decides on the state captured *before* the new id is
 * written:
 *   - the channel has to have been fully read already, i.e. the read position
 *     sits at the channel's last message. If it sat behind, our own message would
 *     acknowledge other people's unread messages for us as well;
 *   - the read position must not already be at our own message, so the other
 *     pass over the same message is a no-op instead of a second acknowledgement.
 */

/**
 * Whether a message we sent should move the channel's read position to it.
 *
 * @param params.ackId Read position before the message was written
 * @param params.lastMessageId Channel's last message before it was written
 * @param params.messageId Id of the message we sent
 */
export function shouldAckOwnMessage(params: {
  ackId: string | undefined;
  lastMessageId: string | undefined;
  messageId: string;
}): boolean {
  const { ackId, lastMessageId, messageId } = params;

  return !!ackId && ackId === lastMessageId && ackId !== messageId;
}
