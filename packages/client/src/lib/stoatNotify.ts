/**
 * The notification worker's exclusion list: the system messages it must not
 * announce.
 *
 * Voice-ingress posts a `call_started` card — "X started a call", rendered by
 * `SystemMessage.tsx` from the user mention it carries — into the voice channel's
 * text chat, and into the dump channel, every time somebody joins a voice channel.
 * A busy server mints one on every join, so the card is a transcript of a join
 * rather than something the recipient was told about. The worker's `systemMessage`
 * switch has no case for the type, so `body` stayed `undefined` while the title
 * still resolved: a toast reading "@JohnWayne (#Gaming, MapleGaming)" with no body,
 * the message sound and a desktop popup, for nobody in particular.
 *
 * `isQuietSystemMessage` answers whether a system message is one the worker ignores
 * outright, before any title, body, icon or sound is computed. Only `call_started`
 * is quiet; every other system type keeps notifying as before — `user_joined`,
 * `user_left`, `message_pinned` and the rest all still raise a notification.
 */

/**
 * Whether the notification worker must ignore this system message
 * @param system System message carried by the incoming message
 * @returns True when the message is a voice "started a call" card and is therefore
 *   not notification-worthy, so the worker returns early and plays no sound either
 */
export function isQuietSystemMessage(
  system: { type?: string } | null | undefined,
): boolean {
  return system?.type === "call_started";
}
