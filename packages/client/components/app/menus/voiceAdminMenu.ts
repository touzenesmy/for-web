/**
 * The guard pair and the eight entry whens of the sidebar entries the user
 * context menu grows, ported from `patch-voiceadmin.js` (#28 and #29): the
 * patch hung `window.__stoatCanMove` and `window.__stoatCanMute` off the menu
 * component — the move guard re-stamped on every render — so each entry's `when`
 * could read the guard pair and the watch, AFK and server-flag globals without
 * the menu passing anything down.
 *
 * Deviations from the patch: the guard takes the menu's `user` and `member` as
 * arguments instead of closing over the props object; the move guard's record
 * carries the same `server` field as the mute guard's (the patch's move record
 * omitted it); the server id is the member server's `id`, where the patch read
 * `id || _id` off the raw object; the permission checks call `havePermission`
 * through optional chaining, so a server object without the method reads as no
 * permission instead of throwing; and the whens are computed once per render in
 * the component body instead of as lazy getters — the menu reads them in the
 * same pass either way.
 */
import type { ServerMember } from "@stoat/lib";
import type { StoatVoiceAdminGlobals } from "@stoat/lib/stoatVoiceAdminGlobals";

/** Which guard record a pass stamps: the move guard `__vaLast`, the mute guard
 * `__vaLastM` */
export type VoiceAdminGuardRecord = "__vaLast" | "__vaLastM";

/**
 * Run one guard pass — the move guard (`MoveMembers`) or the mute guard
 * (`MuteMembers`) — and stamp what it saw onto the record the menu component
 * exposed. `!user.self && !!member && (owner or the permission)` is the
 * patch's verdict; the record is the bookkeeping a later inspection reads.
 */
export function voiceAdminGuard(
  globals: StoatVoiceAdminGlobals,
  user: { self: boolean },
  member: ServerMember | undefined,
  permission: "MoveMembers" | "MuteMembers",
  record: VoiceAdminGuardRecord,
): boolean {
  const r =
    !user.self &&
    !!member &&
    !!(
      member?.server?.owner?.self ||
      member?.server?.havePermission?.(permission)
    );
  try {
    globals[record] = {
      self: user.self,
      mem: !!member,
      owner: !!(
        member &&
        member.server &&
        member.server.owner &&
        member.server.owner.self
      ),
      perm: !!(
        member &&
        member.server &&
        member.server.havePermission &&
        member.server.havePermission(permission)
      ),
      server: member?.server?.id,
      r,
    };
  } catch {
    /* nothing to record */
  }
  return r;
}

/** The eight whens of the sidebar entries, one render pass of the guards and
 * the four flag globals */
export interface VoiceAdminEntryWhens {
  move: boolean;
  disconnect: boolean;
  stopWatching: boolean;
  allowAfk: boolean;
  serverMute: boolean;
  serverUnmute: boolean;
  serverDeafen: boolean;
  serverUndeafen: boolean;
}

/**
 * Evaluate the eight entry whens of the sidebar entries: Move / Disconnect read
 * the move guard, Stop watching the watch global, Allow speech in AFK the move
 * guard plus the AFK global, and the four server entries read the mute guard
 * with the server-side mute / deafen flags — each pair shows whichever of
 * mute / unmute (deafen / undeafen) the member does not have yet.
 */
export function voiceAdminEntryWhens(
  globals: StoatVoiceAdminGlobals,
  userId: string,
  serverId: string | undefined,
): VoiceAdminEntryWhens {
  const canMove = globals.__stoatCanMove?.() ?? false;
  const canMute = globals.__stoatCanMute?.() ?? false;
  const serverMuted = globals.__stoatIsServerMuted;
  const serverDeafened = globals.__stoatIsServerDeafened;
  return {
    move: canMove,
    disconnect: canMove,
    stopWatching: !!globals.__stoatWatch?.watchingUser(userId),
    allowAfk: canMove && !!globals.__stoatAfkTarget?.(userId),
    serverMute: !!(canMute && serverMuted && !serverMuted(userId, serverId)),
    serverUnmute: !!(canMute && serverMuted && serverMuted(userId, serverId)),
    serverDeafen: !!(
      canMute &&
      serverDeafened &&
      !serverDeafened(userId, serverId)
    ),
    serverUndeafen: !!(
      canMute &&
      serverDeafened &&
      serverDeafened(userId, serverId)
    ),
  };
}
