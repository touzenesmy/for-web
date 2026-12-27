/**
 * Pure soundboard core, ported from the patch-web `patch-soundboard.js`
 * bundle patch: the helpers that need no DOM, no Web Audio and no storage of
 * their own. The callers own the wiring — the voice store interprets push
 * messages, the panel reads the registry cache, the admin bridge uploads
 * files — and everything needed to read registry rows, counters and pushes
 * lives here.
 *
 * Groups:
 *   - filename parsing (`extOf`, `stripExt`, `sbLabelOf`) and the audio check
 *     used when adding a clip (`isLocalAudioFile`)
 *   - trim and volume normalisation (`trimValid`, `clipVolume`) and playback
 *     URL building (`clipUrl`)
 *   - the frequent-usage counters (`parseFrequent`, `frequentCount`,
 *     `frequentTime`, `bumpFrequent`, `topFrequentClips`)
 *   - the per-server registry cache (`cacheKey`, `readCache`, `writeCache`,
 *     `registryEntryId`)
 *   - push parsing (`pushText`, `parseSoundboardPush`) and the 429 retry
 *     backoff (`retryAfterMs`)
 */

/** Track name a soundboard publication is announced under */
export const TRACK_NAME = "stoat-soundboard";

/** localStorage key that kills the whole soundboard feature */
export const KILL_KEY = "stoat.soundboard";

/** Upload size ceiling, bytes */
export const MAX_BYTES = 10485760;

/** Trim and clip length ceiling, seconds */
export const MAX_SECONDS = 30;

/** Max clips the panel grid holds */
export const SB_MAX = 50;

/** Label length ceiling, characters */
export const SB_LABEL_MAX = 120;

/** Speaker glyph used for clip labels */
export const SB_GLYPH = "🔊";

/** Extensions treated as audio when the MIME type is unknown */
export const AUDIO_EXT: readonly string[] = [
  "mp3",
  "ogg",
  "opus",
  "wav",
  "m4a",
  "aac",
  "flac",
];

/** localStorage prefix for the per-server registry cache */
export const CACHE_PREFIX = "stoat.soundboard.cache.";

/** localStorage key holding the frequent-usage counter map */
export const FREQ_KEY = "stoat.soundboard.frequent";

/** localStorage key holding the frequent section's collapsed flag */
export const FREQ_COLLAPSED_KEY = "stoat.soundboard.freqCollapsed";

/** A trim window: playback starts and ends at these seconds */
export interface SoundboardTrim {
  start: number;
  end: number;
}

/** A registry row as the server stores it */
export interface SoundboardRegistryEntry {
  aid?: string;
  id?: string;
  label?: string;
  trim?: SoundboardTrim | null;
  emoji?: string | null;
  volume?: number | string | null;
  by?: string | null;
  tag?: string;
  storage?: string;
  mime?: string;
}

/** A clip as the cache stores it: the registry shape with a guaranteed
 *  non-empty string `aid` */
export interface SoundboardCacheClip {
  aid: string;
  label?: string;
  trim?: SoundboardTrim | null;
  emoji?: string | null;
  volume?: number | string | null;
  by?: string | null;
  tag?: string;
  storage?: string;
  mime?: string;
  id?: string;
}

/** One cached page of a server's registry */
export interface SoundboardCacheRecord {
  clips: SoundboardCacheClip[];
  at: number;
}

/** One frequent-usage counter entry */
export interface SoundboardFrequentEntry {
  n: number;
  t: number;
}

/** Counter map keyed by clip aid; legacy rows may store a bare number */
export type SoundboardFrequentMap = Record<
  string,
  SoundboardFrequentEntry | number
>;

/** A frequent clip ranked for the panel */
export interface SoundboardFrequentClip {
  id: string;
  n: number;
  t: number;
}

/** A `soundboard-changed` push message, server id stringified */
export interface SoundboardPush {
  server: string;
}

/** Payload shapes the data channel hands to `parseSoundboardPush`: strings,
 *  binary views, or anything carrying a `buffer` */
export type SoundboardPushPayload =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | { buffer?: unknown; byteOffset?: number; byteLength?: number };

/** Lowercase extension after the last dot, "" without one */
export function extOf(name: string | null | undefined): string {
  const s = String(name || "");
  const i = s.lastIndexOf(".");
  return i >= 0 ? s.slice(i + 1).toLowerCase() : "";
}

/** Name without its extension; a dot at index 0 keeps the whole name */
export function stripExt(name: string | null | undefined): string {
  const s = String(name || "");
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(0, i) : s;
}

/** Display label for a clip name, capped at SB_LABEL_MAX */
export function sbLabelOf(name: string | null | undefined): string {
  const l = stripExt(name) || "clip";
  return l.length > SB_LABEL_MAX ? l.slice(0, SB_LABEL_MAX) : l;
}

/** True when the MIME type or extension marks an upload as audio */
export function isLocalAudioFile(
  name: string | null | undefined,
  mime: string | null | undefined,
): boolean {
  return (
    String(mime || "").indexOf("audio/") === 0 ||
    AUDIO_EXT.indexOf(extOf(name)) >= 0
  );
}

/**
 * Sane trim window: finite, non-negative, ordered, at most MAX_SECONDS long,
 * and not past the source duration when one is known.
 */
export function trimValid(
  trim: SoundboardTrim | null | undefined,
  duration?: number | null,
): boolean {
  if (!trim || typeof trim !== "object") return false;
  const s = Number(trim.start);
  const e = Number(trim.end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return false;
  if (!(s >= 0) || !(s < e)) return false;
  if (e - s > MAX_SECONDS + 0.05) return false;
  if (duration != null && Number.isFinite(duration) && e > duration + 0.05)
    return false;
  return true;
}

/** Per-clip playback volume, clamped into [0, 2], defaulting to 1 */
export function clipVolume(volume: number | string | null | undefined): number {
  const v = volume != null ? Number(volume) : 1;
  return Number.isFinite(v) && v >= 0 ? Math.min(2, v) : 1;
}

/** URL the player fetches a clip from; local storage goes through the
 *  voice-admin endpoint, attachments through /autumn (unencoded) */
export function clipUrl(
  id: string,
  entry: SoundboardRegistryEntry | null | undefined,
  serverId: string | null | undefined,
  origin: string,
): string {
  if (entry && entry.storage === "local") {
    return (
      origin +
      "/voice-admin/soundboard/file/" +
      encodeURIComponent(id) +
      "?server=" +
      encodeURIComponent(serverId || "")
    );
  }
  return (
    origin + "/autumn/" + ((entry && entry.tag) || "attachments") + "/" + id
  );
}

/** Parse the frequent map from its localStorage string; bad input → {} */
export function parseFrequent(
  raw: string | null | undefined,
): SoundboardFrequentMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    parsed = {};
  }
  return parsed && typeof parsed === "object"
    ? (parsed as SoundboardFrequentMap)
    : {};
}

/** Usage count of one entry; legacy bare numbers count as-is */
export function frequentCount(
  entry: SoundboardFrequentEntry | number | null | undefined,
): number {
  return entry && typeof entry === "object"
    ? Number(entry.n) || 0
    : Number(entry) || 0;
}

/** Last-used timestamp of one entry; 0 for legacy bare numbers */
export function frequentTime(
  entry: SoundboardFrequentEntry | number | null | undefined,
): number {
  return entry && typeof entry === "object" ? Number(entry.t) || 0 : 0;
}

/**
 * Copy of `map` with `id` bumped and the 64-key cap re-applied: entries are
 * ordered by last use, so the oldest fall off past 64 keys.
 */
export function bumpFrequent(
  map: SoundboardFrequentMap,
  id: string,
  now: number,
): SoundboardFrequentMap {
  const next: SoundboardFrequentMap = { ...map };
  next[id] = { n: frequentCount(next[id]) + 1, t: now };
  const keys = Object.keys(next);
  if (keys.length > 64) {
    keys.sort((a, b) => frequentTime(next[b]) - frequentTime(next[a]));
    for (let i = 64; i < keys.length; i++) delete next[keys[i]];
  }
  return next;
}

/** Rank clip ids by usage count, most recent first on ties */
export function topFrequentClips(
  clipIds: readonly string[],
  map: SoundboardFrequentMap,
  limit = 8,
): SoundboardFrequentClip[] {
  const out: SoundboardFrequentClip[] = [];
  for (const clipId of clipIds) {
    const n = frequentCount(map[clipId]);
    if (n > 0) out.push({ id: clipId, n, t: frequentTime(map[clipId]) });
  }
  out.sort((a, b) => b.n - a.n || b.t - a.t);
  return out.slice(0, limit);
}

/** localStorage key for one server's registry cache */
export function cacheKey(serverId: string): string {
  return CACHE_PREFIX + serverId;
}

/** Cache entries need a non-empty string `aid`; `id` alone is not enough */
function isCacheClip(entry: unknown): entry is SoundboardCacheClip {
  return (
    !!entry &&
    typeof entry === "object" &&
    typeof (entry as { aid?: unknown }).aid === "string" &&
    !!(entry as { aid?: unknown }).aid
  );
}

/** Parse one cached registry page; unparseable or clip-less → null */
export function readCache(
  raw: string | null | undefined,
): SoundboardCacheRecord | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as { clips?: unknown; at?: unknown };
  if (!Array.isArray(record.clips)) return null;
  return {
    clips: (record.clips as unknown[]).filter(isCacheClip),
    at: Number(record.at) || 0,
  };
}

/** Cache record for a registry page, dropping non-cacheable rows */
export function writeCache(
  clips: readonly (SoundboardRegistryEntry | null | undefined)[],
  now: number,
): SoundboardCacheRecord {
  return { clips: clips.filter(isCacheClip), at: now };
}

/** The aid a registry row is stored under: `aid`, falling back to `id` */
export function registryEntryId(
  entry: SoundboardRegistryEntry | null | undefined,
): string | undefined {
  const aid = entry ? entry.aid || entry.id : undefined;
  return aid || undefined;
}

/**
 * Decode one data-channel payload to text: strings pass through, ArrayBuffers
 * and typed arrays decode as UTF-8, and anything else with a `buffer` (a
 * DataView) decodes through it. Unusable payloads → "".
 */
export function pushText(payload: SoundboardPushPayload): string {
  if (typeof payload === "string") return payload;
  let bytes: Uint8Array | ArrayBufferView | null = null;
  if (payload instanceof ArrayBuffer) {
    bytes = new Uint8Array(payload);
  } else if (payload) {
    const probe = payload as {
      length?: unknown;
      buffer?: unknown;
      byteOffset?: number;
      byteLength?: number;
    };
    if (typeof probe.length === "number") {
      bytes = payload as ArrayBufferView;
    } else if (probe.buffer instanceof ArrayBuffer) {
      try {
        bytes = new Uint8Array(
          probe.buffer,
          probe.byteOffset || 0,
          probe.byteLength || undefined,
        );
      } catch {
        bytes = null;
      }
    }
  }
  if (!bytes) return "";
  return new TextDecoder().decode(bytes);
}

/**
 * Parse one `soundboard-changed` push message: the `__stoat` tag plus a
 * non-empty server id, stringified. Anything else → null. The sink-side
 * server comparison and the 120 ms refresh debounce stay with the caller.
 */
export function parseSoundboardPush(
  payload: SoundboardPushPayload,
): SoundboardPush | null {
  let msg: unknown;
  try {
    msg = JSON.parse(pushText(payload) || "null");
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object") return null;
  const record = msg as { __stoat?: unknown; server?: unknown };
  if (record.__stoat !== "soundboard-changed") return null;
  if (record.server == null) return null;
  const server = String(record.server);
  return server ? { server } : null;
}

/**
 * Backoff after a 429: the `retry-after` header in seconds when positive and
 * finite, capped at 5000 ms; otherwise the attempt schedule (2000 ms on the
 * first attempts, 5000 ms after).
 */
export function retryAfterMs(
  headerValue: string | null | undefined,
  attempt: number,
): number {
  const ra = parseFloat(headerValue || "");
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, 5000);
  return attempt <= 1 ? 2000 : 5000;
}
