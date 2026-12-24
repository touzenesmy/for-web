/**
 * Voice-only channels, ported from the patch-web `patch-voicetext.js` bundle
 * patch.
 *
 * A server voice channel is stored as a `channels` document with
 * `channel_type: "TextChannel"` plus `voice: Some(..)`, so the client renders the
 * same chat page for it as for a text channel: the message list, the search
 * panel, the pinned-message panel and the composer all appear underneath the call
 * card, and the server now refuses SendMessage on those channels. `isVoiceOnly`
 * is the single test every gated block calls, so the chat page stops drawing a
 * place to type and lets the call card take the full column.
 *
 * The module self-installs `window.__stoatVoiceOnly(channel)` on import, which is
 * how the patch-web bundle exposes the same predicate; `src/index.tsx` imports it
 * early so it is on `window` before anything renders.
 */
import type { Channel } from "@stoat/lib";

declare global {
  interface Window {
    __stoatVoiceOnly?: (channel: Channel | undefined | null) => boolean;
  }
}

/**
 * Attribute the voice-only marker sets on `<main>`. patch-cardresize.js reads it
 * and behaves as though the resizer were not active, while keeping the card's own
 * collapse / fullscreen / expand controls working.
 */
export const VOICE_ONLY_MARKER = "data-stoat-voice-only";

/**
 * Whether a channel is a server voice channel: a `TextChannel` carrying a `voice`
 * document. DM, Group and SavedMessages never match, so their chat page stays
 * untouched.
 *
 * @param channel Channel to test
 */
export function isVoiceOnly(channel: Channel | undefined | null): boolean {
  try {
    return !!channel && channel.type === "TextChannel" && !!channel.isVoice;
  } catch {
    // a channel whose fields throw is not a voice channel
    return false;
  }
}

/**
 * Mark `<main>` voice-only while the open channel is a voice channel, and drop the
 * marker otherwise, so the attribute never goes stale across a channel switch.
 *
 * @param element The `<main>` element to mark
 * @param channel Channel currently open in it
 */
export function setVoiceOnlyMarker(
  element: HTMLElement,
  channel: Channel | undefined | null,
): void {
  if (isVoiceOnly(channel)) element.setAttribute(VOICE_ONLY_MARKER, "");
  else element.removeAttribute(VOICE_ONLY_MARKER);
}

// install on import: index.tsx imports this module early, and an installation
// already on window (the patch-web bundle's) is kept
if (typeof window !== "undefined" && !window.__stoatVoiceOnly) {
  window.__stoatVoiceOnly = isVoiceOnly;
}
