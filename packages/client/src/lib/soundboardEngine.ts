/**
 * Soundboard engine, ported from the patch-web `patch-soundboard.js` bundle
 * patch: the per-server clip state, the Web Audio playback/preview graph, the
 * publish race, the registry cache mutations, the uploads, and the push
 * listener. Everything the patch did against `window` and `localStorage`
 * directly, this takes through `SoundboardEngineDeps`; the UI (panel, tiles,
 * settings manager) subscribes and renders off the returned object.
 *
 * The patch ran one module with UI closures baked in; this ports the engine
 * half verbatim and lifts the browser-facing reads into injected deps:
 *   - `fetch` wraps the global `fetch` into the small `SoundboardResponse`
 *     shape the engine reads (`status`, `ok`, `headers.get`, `json`,
 *     `arrayBuffer`)
 *   - `createAudioContext` replaces the `window.AudioContext ||
 *     window.webkitAudioContext` lookups in `decodeCtxGet` and
 *     `previewCtxGet`; the play path used to construct one inline with no
 *     null guard and now reports `"Playback unavailable"` instead
 *   - `storage` replaces `localStorage` (the kill switch, the frequent map
 *     and the registry cache read through it; the auth token reads the
 *     `"auth"` item and falls back to `""` when it is not a string)
 *   - `location` replaces `location.origin`/`location.pathname`
 *   - `globals()` replaces every `window.__stoat*` read, resolved fresh per
 *     access so a test or the app can swap the views between calls
 *
 * Render-side deviations from the patch:
 *   - every `render()` becomes `notify()` over the `subscribe` listeners
 *   - every `ensureButton()` is dropped; the call-bar button is UI state now
 *   - `renderStatus()` becomes `onStatus(message)`; the status text also
 *     returns the message on its set path, so the UI can render it directly
 *
 * Other documented deviations: `killSwitch()` reads through the `storage`
 * dep; `uploadRegion` throws `String(message)` or `"upload -> " + status`
 * instead of the patch's truthy-check; `refresh()` drops its `quiet`
 * parameter, which the patch body never read; `subscribe`, `notify`,
 * `attachRoomPushListener`, `detachRoomPushListener`, `dispose` and
 * `lastRefreshAt` are additions for the UI.
 */

import type { SoundboardTrackReference } from "../../components/rtc/soundboardSink";
import { isSoundboardTrack } from "../../components/rtc/soundboardSink";
import type {
  SoundboardCacheClip,
  SoundboardCacheRecord,
  SoundboardFrequentMap,
  SoundboardPushPayload,
  SoundboardRegistryEntry,
  SoundboardTrim,
} from "./soundboardCore";
import {
  AUDIO_EXT,
  FREQ_COLLAPSED_KEY,
  FREQ_KEY,
  KILL_KEY,
  MAX_BYTES,
  MAX_SECONDS,
  TRACK_NAME,
  bumpFrequent,
  cacheKey,
  clipUrl,
  clipVolume,
  extOf,
  frequentCount,
  frequentTime,
  parseFrequent,
  parseSoundboardPush,
  readCache,
  retryAfterMs,
  sbLabelOf,
  trimValid,
  writeCache,
} from "./soundboardCore";

/** Tail after the last trimmed sample before the track is torn down, ms */
const TAIL_MS = 300;

/** A clip row as the engine holds it, after decode and trim resolution */
export interface SoundboardClip {
  id: string;
  url: string;
  label: string;
  trim: SoundboardTrim | null;
  playable: boolean;
  error: string | null;
  emoji: string | null;
  volume: number;
  by: string | null;
  local: boolean;
  serverId: string | null;
  duration?: number;
  buffer?: unknown;
  /** scratch rows (editor previews) bypass the registry membership check */
  previewOnly?: boolean;
  /** set when a decode landed after the server context moved on */
  __stale?: boolean;
}

/** One live preview: the graph plus the volume slider value it tracks */
export interface SoundboardPreview {
  clip: SoundboardClip;
  src: SoundboardBufferSource;
  gain: SoundboardGainNode;
  analyser: SoundboardAnalyser;
  tap: SoundboardGainNode;
  vol: number;
}

/** A ranked frequent clip: the clip object plus its counter row */
export interface FrequentRanked {
  clip: SoundboardClip;
  n: number;
  t: number;
}

/** A registry row: what the server sends or the cache stores */
export type SoundboardRegistryInput =
  | SoundboardRegistryEntry
  | SoundboardCacheClip;

/** A registry row merged with editor fields (duration is editor-only) */
type MergedEntry = SoundboardRegistryEntry & { duration?: number };

/** A decoded audio buffer, as far as the engine reads it */
export interface SoundboardDecodedBuffer {
  duration: number;
}

/** An audio context, as far as the engine uses it */
export interface SoundboardAudioContext {
  state: string;
  resume: unknown;
  destination: unknown;
  createBufferSource(): SoundboardBufferSource;
  createGain(): SoundboardGainNode;
  createAnalyser(): SoundboardAnalyser;
  createMediaStreamDestination(): SoundboardMediaStreamDestination;
  decodeAudioData(
    buf: ArrayBuffer,
    success: (decoded: SoundboardDecodedBuffer) => void,
    error?: () => void,
  ): void;
}

/** A buffer source node */
export interface SoundboardBufferSource {
  buffer: unknown;
  onended: (() => void) | null;
  start(when?: number, trimStart?: number, trimEnd?: number): void;
  stop(when?: number): void;
  connect(node: unknown): unknown;
  disconnect(): void;
}

/** A gain node */
export interface SoundboardGainNode {
  gain: { value: number };
  connect(node: unknown): unknown;
  disconnect(): void;
}

/** An analyser node */
export interface SoundboardAnalyser {
  fftSize: number;
  connect(node: unknown): unknown;
  disconnect(): void;
}

/** A media stream destination, as far as the engine uses it */
export interface SoundboardMediaStreamDestination {
  stream: { getAudioTracks(): unknown[] };
  connect(node: unknown): unknown;
  disconnect(): void;
}

/** An audio-param destination (ctx.destination) */
export interface SoundboardDestination {
  connect(node: unknown): unknown;
}

/** One response the engine reads */
export interface SoundboardResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null } | null;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** One request the engine sends */
export interface SoundboardRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** The fetch the engine calls; wraps the global fetch by default */
export type SoundboardFetch = (
  url: string,
  init?: SoundboardRequestInit,
) => Promise<SoundboardResponse>;

/** The window globals the engine reads, resolved fresh per access */
export interface SoundboardGlobals {
  __stoatSoundboardServerId?: unknown;
  __stoatSbRights?: boolean;
  __stoatVoiceStore?: SoundboardVoiceStore;
  __stoatVoice?: SoundboardVoiceView;
  __stoatRtc?: SoundboardRtcView;
  __stoatState?: SoundboardStateView;
  AudioContext?: new () => SoundboardAudioContext;
  webkitAudioContext?: new () => SoundboardAudioContext;
}

/** The voice store fields the engine reads */
export interface SoundboardVoiceStore {
  soundboardVolume?: number;
  outputVolume?: number;
  soundboardMuted?: boolean;
  deafen?: boolean;
}

/** The rtc view (`window.__stoatRtc`) */
export interface SoundboardRtcView {
  deafen?: () => boolean;
  state?: () => unknown;
  channel?: () => SoundboardVoiceChannelView | null | undefined;
  room?: () => SoundboardRoom | null | undefined;
}

/** The voice view (`window.__stoatVoice`) */
export interface SoundboardVoiceView {
  deafen?: () => boolean;
  state?: () => unknown;
}

/** The state view (`window.__stoatState`) */
export interface SoundboardStateView {
  servers?: {
    get?: (sid: string) => SoundboardServerView | null | undefined;
  };
  users?: {
    get?: (uid: string) => SoundboardUser | null | undefined;
    toList?: () => SoundboardUser[] | null | undefined;
  };
}

/** One server the engine reads */
export interface SoundboardServerView {
  owner?: { self?: boolean } | null;
  havePermission?: (perm: string) => boolean | null | undefined;
}

/** One user the engine reads */
export interface SoundboardUser {
  displayName?: string;
  name?: string;
  username?: string;
  id?: string;
  _id?: string;
}

/** The current voice channel the engine reads */
export interface SoundboardVoiceChannelView {
  server?: { id?: string; _id?: string } | null;
  serverId?: string | null;
}

/** The room the engine reads (push listener and local participant) */
export interface SoundboardRoom {
  localParticipant?: SoundboardLocalParticipant | null;
  on?(event: string, listener: (payload: SoundboardPushPayload) => void): void;
  off?(event: string, listener: (payload: SoundboardPushPayload) => void): void;
}

/** The local participant the engine publishes through */
export interface SoundboardLocalParticipant {
  publishTrack(
    track: unknown,
    options: { source: string; name: string },
  ): SoundboardPublishResult | null | undefined;
  unpublishTrack?(track: unknown): SoundboardPublishResult | null | undefined;
}

/** The publish result: thenable, catchable */
export interface SoundboardPublishResult {
  then(onFulfilled: () => void): SoundboardCatchable;
  catch(onRejected: () => void): void;
}

/** The tail of a publish result chain */
export interface SoundboardCatchable {
  catch(onRejected: () => void): void;
}

/** One uploaded file */
export interface SoundboardUploadFile {
  name: string;
  type?: string | null;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The clip fields `patch` sends */
export interface SoundboardClipFields {
  label?: string;
  trim?: SoundboardTrim | null;
  duration?: number;
  emoji?: string | null;
  volume?: number | string | null;
  tag?: string;
}

/** The upload dialogs: both resolve a value the engine awaits */
export interface SoundboardUploadHooks {
  /** confirm the proposed sound name before decoding; default yes */
  confirm?: (file: SoundboardUploadFile) => Promise<boolean>;
  /** pick a region when the file is longer than 30 s; default no trim */
  askTrim?: (duration: number) => Promise<SoundboardTrim | null>;
}

/** The key/value store the engine reads (kill switch, cache, frequent map) */
export interface SoundboardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The location the engine reads (origin for URLs, pathname for routes) */
export interface SoundboardLocation {
  origin: string;
  pathname: string;
}

/** Everything the engine reads from the outside world */
export interface SoundboardEngineDeps {
  fetch?: SoundboardFetch;
  createAudioContext?: () => SoundboardAudioContext | null;
  storage?: SoundboardStorage;
  location?: SoundboardLocation;
  globals?: () => SoundboardGlobals;
  onStatus?: (message: string) => void;
  now?: () => number;
}

/** The engine object the UI drives */
export interface SoundboardEngine {
  play(clip: SoundboardClip): void;
  stop(): void;
  playingClip(): SoundboardClip | null;
  preview(clip: SoundboardClip): void;
  previewStop(): void;
  previewState(): SoundboardPreview | null;
  setPreviewVolume(vol: number): void;
  refresh(): Promise<unknown>;
  syncServerContext(): boolean;
  clearServerState(): void;
  clips(): SoundboardClip[];
  registry(): SoundboardRegistryInput[] | null;
  clipById(id: string): SoundboardClip | null;
  clipEntry(
    id: string,
    url: string,
    label: string,
    trim: SoundboardTrim | null | undefined,
    emoji: string | null | undefined,
    volume: number | string | null | undefined,
    by: string | null | undefined,
    local: boolean,
  ): SoundboardClip;
  decodeClip(clip: SoundboardClip): void;
  applyTrim(
    clip: SoundboardClip,
    trim: SoundboardTrim | null | undefined,
  ): void;
  setRegistryForServer(
    sid: string,
    registry: SoundboardRegistryInput[],
    persist?: boolean,
  ): void;
  hydrateCache(sid: string): boolean;
  applyCachedMutation(
    sid: string,
    fn: (base: SoundboardRegistryInput[]) => SoundboardRegistryInput[],
  ): void;
  hasClipsFor(sid: string): boolean;
  patch(aid: string, fields: SoundboardClipFields): Promise<unknown>;
  setTrim(aid: string, trim: SoundboardTrim | null): Promise<unknown>;
  remove(aid: string): Promise<unknown>;
  order(aids: string[]): Promise<unknown>;
  reorderAids(aids: string[], dragAid: string, targetId: string): string[];
  upload(
    file: SoundboardUploadFile,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown>;
  uploadRegion(
    file: SoundboardUploadFile,
    sid: string,
    trim?: SoundboardTrim | null,
    duration?: number | null,
  ): Promise<unknown>;
  uploadDecoded(
    file: SoundboardUploadFile,
    sid: string,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown>;
  rights(): boolean;
  serverId(): string | null;
  currentServerId(): string | null;
  routeServerId(): string | null;
  serverIdOf(
    channel: SoundboardVoiceChannelView | null | undefined,
  ): string | null;
  sbVolume(): number;
  outVolume(): number;
  sbMuted(): boolean;
  isDeafened(): boolean;
  rtcState(): string;
  localParticipant(): SoundboardLocalParticipant | null;
  killSwitch(): boolean;
  isTrack(ref: unknown): boolean;
  volumeFor(): number;
  mutedFor(): boolean;
  userOf(uid: string): SoundboardUser | null;
  initialsOf(uid: string): string;
  byLabelOf(uid: string): string;
  byTitleOf(uid: string): string;
  frequentClips(): FrequentRanked[];
  frequentBump(id: string): void;
  freqCollapsed(): boolean;
  freqToggle(): void;
  status(msg?: string): string;
  subscribe(listener: () => void): () => void;
  notify(): void;
  attachRoomPushListener(
    room: SoundboardRoom | null | undefined,
    onChanged?: () => void,
  ): void;
  detachRoomPushListener(): void;
  ensurePushListener(): void;
  applyGain(): void;
  gainValue(): number;
  previewBase(clip: SoundboardClip | null | undefined): number;
  lastRefreshAt(): number;
  dispose(): void;
}

/** The default `Date.now` clock */
const defaultNow = (): number => Date.now();

/** The default window view, empty off the browser */
const defaultGlobals = (): SoundboardGlobals =>
  typeof window === "undefined" ? {} : (window as unknown as SoundboardGlobals);

/** The default location view, empty off the browser */
const defaultLocation = (): SoundboardLocation =>
  typeof location === "undefined"
    ? { origin: "", pathname: "" }
    : { origin: location.origin, pathname: location.pathname };

/** The default storage: localStorage, or a Map when it is not there */
const defaultStorage = (): SoundboardStorage => {
  if (typeof localStorage !== "undefined") return localStorage;
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

/** The default fetch: wrap the global fetch into a SoundboardResponse */
const defaultFetch: SoundboardFetch = (url, init) =>
  fetch(url, init as RequestInit).then((r) => ({
    status: r.status,
    ok: r.ok,
    headers: { get: (name: string) => r.headers.get(name) },
    json: () => r.json(),
    arrayBuffer: () => r.arrayBuffer(),
  }));

/** The default AudioContext constructor lookup, via the globals view */
const defaultCreateAudioContext =
  (globals: () => SoundboardGlobals): (() => SoundboardAudioContext | null) =>
  () => {
    const g = globals();
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) return null;
    return new Ctor();
  };

/** Clamp a volume into [0, 2], non-numbers and infinities → 1 */
function clamp01_2(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 1;
  return Math.min(2, Math.max(0, v));
}

/** Clamp a volume into [0, 3], non-numbers and infinities → 1 */
function clamp01_3(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 1;
  return Math.min(3, Math.max(0, v));
}

/**
 * Build the engine. Every dep falls back to the patch's own browser read when
 * absent, so the factory works with no arguments outside the browser too.
 */
export function createSoundboardEngine(
  deps?: SoundboardEngineDeps,
): SoundboardEngine {
  const globals = deps?.globals ?? defaultGlobals;
  const fetchImpl = deps?.fetch ?? defaultFetch;
  const createAudioContext =
    deps?.createAudioContext ?? defaultCreateAudioContext(globals);
  const storage = deps?.storage ?? defaultStorage();
  const loc = deps?.location ?? defaultLocation();
  const onStatus = deps?.onStatus;
  const now = deps?.now ?? defaultNow;

  /** One live playback: the graph plus the track published into the room */
  type PlayingState = {
    clip: SoundboardClip;
    src: SoundboardBufferSource;
    clipGain: SoundboardGainNode;
    gain: SoundboardGainNode;
    send: SoundboardGainNode;
    dest: SoundboardMediaStreamDestination;
    track: unknown;
  };

  let clips: SoundboardClip[] = [];
  let playing: PlayingState | null = null;
  let playGen = 0;
  let refreshGen = 0;
  let stateServer: string | null = null;
  let contextReady = false;
  let playCtx: SoundboardAudioContext | null = null;
  let decodeCtx: SoundboardAudioContext | null = null;
  let tailTimer: ReturnType<typeof setTimeout> | null = null;
  let statusMsg = "";
  let statusUntil = 0;
  let clipCache: Record<string, SoundboardClip> = {};
  let sbRegistry: SoundboardRegistryInput[] | null = null;
  let preview: SoundboardPreview | null = null;
  let previewCtx: SoundboardAudioContext | null = null;
  let freqSeq = 0;
  const sbCache: Record<string, SoundboardCacheRecord> = {};
  let pushRoom: SoundboardRoom | null = null;
  let pushRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let pushChanged: (() => void) | null = null;
  let lastRefreshAt = 0;
  const listeners = new Set<() => void>();

  function store(): SoundboardVoiceStore | undefined {
    return globals().__stoatVoiceStore;
  }

  function sbVolume(): number {
    const st = store();
    return st ? clamp01_2(st.soundboardVolume) : 1;
  }

  function outVolume(): number {
    const st = store();
    return st ? clamp01_3(st.outputVolume) : 1;
  }

  function sbMuted(): boolean {
    const st = store();
    return !!(st && st.soundboardMuted);
  }

  /**
   * A soundboard publication is identified by BOTH the track name and the
   * screen_share_audio source: a mic (or other) track named
   * "stoat-soundboard" must stay a normal track governed by the publisher's
   * per-user volume/mute.
   */
  function isTrack(ref: unknown): boolean {
    if (!ref || typeof ref !== "object") return false;
    return isSoundboardTrack(ref as SoundboardTrackReference);
  }

  function volumeFor(): number {
    return outVolume() * sbVolume();
  }

  function mutedFor(): boolean {
    return sbMuted() || isDeafened();
  }

  function isDeafened(): boolean {
    try {
      const voice = globals().__stoatVoice;
      if (voice && typeof voice.deafen === "function" && voice.deafen()) {
        return true;
      }
    } catch {
      /* a broken view must not decide deafness */
    }
    try {
      const st = globals().__stoatVoiceStore;
      if (st && st.deafen === true) return true;
    } catch {
      /* a broken store must not decide deafness */
    }
    try {
      const rtc = globals().__stoatRtc;
      if (rtc && typeof rtc.deafen === "function" && rtc.deafen()) return true;
    } catch {
      /* a broken rtc view must not decide deafness */
    }
    return false;
  }

  function rtcState(): string {
    try {
      const rtc = globals().__stoatRtc;
      if (rtc && typeof rtc.state === "function") {
        return String(rtc.state()) || "";
      }
    } catch {
      /* a broken rtc view falls through to the voice view */
    }
    try {
      const voice = globals().__stoatVoice;
      if (voice && typeof voice.state === "function") {
        return String(voice.state()) || "";
      }
    } catch {
      /* a broken voice view falls through to "" */
    }
    return "";
  }

  function localParticipant(): SoundboardLocalParticipant | null {
    try {
      const rtc = globals().__stoatRtc;
      const room =
        rtc && typeof rtc.room === "function" ? rtc.room() : undefined;
      if (room && room.localParticipant) return room.localParticipant;
    } catch {
      /* no room, no local participant */
    }
    return null;
  }

  function serverIdOf(
    channel: SoundboardVoiceChannelView | null | undefined,
  ): string | null {
    if (!channel) return null;
    const server = channel.server;
    if (server) {
      const sid = server.id || server._id;
      if (sid) return sid;
    }
    return channel.serverId || null;
  }

  function currentVoiceChannel(): SoundboardVoiceChannelView | null {
    try {
      const rtc = globals().__stoatRtc;
      if (rtc && typeof rtc.channel === "function") {
        return rtc.channel() ?? null;
      }
    } catch {
      /* no channel */
    }
    return null;
  }

  function routeServerId(): string | null {
    try {
      const p = String(loc.pathname || "");
      const i = p.indexOf("/server/");
      if (i < 0) return null;
      const seg = p
        .slice(i + 8)
        .split("/")[0]
        .split("?")[0]
        .split("#")[0];
      return seg ? decodeURIComponent(seg) : null;
    } catch {
      return null;
    }
  }

  function currentServerId(): string | null {
    try {
      const sid = serverIdOf(currentVoiceChannel());
      if (sid) return sid;
    } catch {
      /* fall back to the route */
    }
    return routeServerId();
  }

  function serverId(): string | null {
    const override = globals().__stoatSoundboardServerId;
    if (typeof override === "string" && override) return override;
    return currentServerId();
  }

  function token(): string {
    try {
      const parsed = JSON.parse(storage.getItem("auth") || "{}") as {
        session?: { token?: unknown };
      };
      const t = parsed?.session?.token;
      return typeof t === "string" ? t : "";
    } catch {
      return "";
    }
  }

  function retryOf(r: SoundboardResponse, attempt: number): number {
    const hv = r.headers ? r.headers.get("retry-after") : null;
    return retryAfterMs(hv, attempt);
  }

  function api(
    path: string,
    method?: string,
    body?: unknown,
    attempt = 0,
  ): Promise<unknown> {
    const headers: Record<string, string> = { "X-Session-Token": token() };
    if (body) headers["Content-Type"] = "application/json";
    return fetchImpl(loc.origin + path, {
      method: method || "GET",
      headers,
      body: body
        ? typeof body === "string"
          ? body
          : JSON.stringify(body)
        : undefined,
    }).then((r) => {
      if (r.status === 429 && attempt < 2) {
        const d = retryOf(r, attempt);
        return new Promise((res) => {
          setTimeout(() => res(api(path, method, body, attempt + 1)), d);
        });
      }
      if (!r.ok) throw new Error("api " + path + " -> " + r.status);
      return r.json().catch(() => null);
    });
  }

  function resumeCtx(ctx: SoundboardAudioContext): void {
    if (ctx.state !== "suspended") return;
    try {
      const resume = ctx.resume;
      if (typeof resume === "function") (resume as () => void).call(ctx);
    } catch {
      /* a context that cannot resume yet is fine */
    }
  }

  function decodeCtxGet(): SoundboardAudioContext | null {
    if (decodeCtx) {
      resumeCtx(decodeCtx);
      return decodeCtx;
    }
    const ctx = createAudioContext();
    if (!ctx) return null;
    decodeCtx = ctx;
    resumeCtx(ctx);
    return ctx;
  }

  function previewCtxGet(): SoundboardAudioContext | null {
    if (previewCtx) {
      resumeCtx(previewCtx);
      return previewCtx;
    }
    const ctx = createAudioContext();
    if (!ctx) return null;
    previewCtx = ctx;
    resumeCtx(ctx);
    return ctx;
  }

  function applyTrim(
    clip: SoundboardClip,
    trim: SoundboardTrim | null | undefined,
  ): void {
    clip.trim = trim || null;
    const d = clip.duration;
    if (d == null) {
      clip.playable = false;
      clip.error = "loading";
      clipCache[clip.id] = clip;
      return;
    }
    clip.playable = d <= MAX_SECONDS + 0.05 || trimValid(clip.trim, d);
    clip.error = clip.playable
      ? null
      : d > MAX_SECONDS + 0.05
        ? "too long"
        : null;
    clipCache[clip.id] = clip;
  }

  function clipById(id: string): SoundboardClip | null {
    for (const clip of clips) if (clip.id === id) return clip;
    return null;
  }

  function rights(): boolean {
    try {
      const st = globals().__stoatState;
      if (!st || !st.servers) return false;
      const sid = serverId();
      if (!sid) return false;
      let srv: SoundboardServerView | null = null;
      try {
        if (typeof st.servers.get === "function") {
          srv = st.servers.get(sid) ?? null;
        }
      } catch {
        /* a broken server view means no rights */
      }
      if (!srv) return false;
      try {
        if (srv.owner && srv.owner.self) return true;
      } catch {
        /* a broken owner field means no rights */
      }
      try {
        if (typeof srv.havePermission === "function") {
          return !!srv.havePermission("ManageCustomisation");
        }
      } catch {
        /* a broken permission check means no rights */
      }
      return false;
    } catch {
      return false;
    }
  }

  function userOf(uid: string): SoundboardUser | null {
    try {
      const st = globals().__stoatState;
      if (!st || !st.users) return null;
      if (typeof st.users.get === "function") {
        const u = st.users.get(uid);
        if (u) return u;
      }
      const list = st.users.toList ? st.users.toList() : null;
      if (Array.isArray(list)) {
        for (const u of list) if ((u.id || u._id) === uid) return u;
      }
    } catch {
      /* unknown user */
    }
    return null;
  }

  function initialsOf(uid: string): string {
    const u = userOf(uid);
    const name = u
      ? String(u.displayName || u.name || u.username || "").trim()
      : "";
    if (!name) return "";
    const parts = name.split(/\s+/);
    let out = parts[0].charAt(0);
    if (parts[1]) out += parts[1].charAt(0);
    return out.toUpperCase();
  }

  function byLabelOf(uid: string): string {
    const ini = initialsOf(uid);
    if (ini) return ini;
    const s = String(uid || "").trim();
    return s || "Unknown";
  }

  function byTitleOf(uid: string): string {
    const u = userOf(uid);
    const name = u
      ? String(u.displayName || u.name || u.username || "").trim()
      : "";
    if (name) return name;
    const s = String(uid || "").trim();
    return s || "Unknown";
  }

  function frequentMap(): SoundboardFrequentMap {
    return parseFrequent(storage.getItem(FREQ_KEY));
  }

  function frequentBump(id: string): void {
    const next = bumpFrequent(frequentMap(), id, now());
    freqSeq++;
    try {
      storage.setItem(FREQ_KEY, JSON.stringify(next));
    } catch {
      /* the counter map is best-effort */
    }
  }

  function frequentClips(): FrequentRanked[] {
    const m = frequentMap();
    const out: FrequentRanked[] = [];
    for (const clip of clips) {
      const n = frequentCount(m[clip.id]);
      if (n > 0) {
        out.push({ clip, n, t: frequentTime(m[clip.id]) });
      }
    }
    out.sort((a, b) => b.n - a.n || b.t - a.t);
    return out.slice(0, 8);
  }

  function freqCollapsed(): boolean {
    try {
      return storage.getItem(FREQ_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function freqToggle(): void {
    try {
      storage.setItem(FREQ_COLLAPSED_KEY, freqCollapsed() ? "0" : "1");
    } catch {
      /* the collapsed flag is best-effort */
    }
    notify();
  }

  /** Per-server registry cache (memory + storage). Speed layer only: the
   *  server registry stays authoritative, every mutation/read updates it, and
   *  refreshes (join, 45 s in-call revalidate, panel open, push) revalidate
   *  it. */
  function cacheRead(sid: string | null): SoundboardCacheRecord | null {
    if (!sid) return null;
    const hit = sbCache[sid];
    if (hit) return hit;
    try {
      const rec = readCache(storage.getItem(cacheKey(sid)));
      if (!rec) return null;
      sbCache[sid] = rec;
      return rec;
    } catch {
      return null;
    }
  }

  function cacheWrite(
    sid: string,
    entries: readonly SoundboardRegistryInput[] | null | undefined,
  ): void {
    if (!sid || !Array.isArray(entries)) return;
    const rec = writeCache(entries, now());
    sbCache[sid] = rec;
    try {
      storage.setItem(cacheKey(sid), JSON.stringify(rec));
    } catch {
      /* the cache is best-effort */
    }
  }

  function registryToClips(
    registry: readonly SoundboardRegistryInput[],
    sid: string,
  ): SoundboardClip[] {
    const out: SoundboardClip[] = [];
    for (const e of registry) {
      const aid = e && (e.aid || e.id);
      if (!aid) continue;
      out.push(
        clipEntry(
          aid,
          clipUrl(aid, e, sid, loc.origin),
          e.label || "clip",
          e.trim || null,
          e.emoji || null,
          e.volume,
          e.by || null,
          e.storage === "local",
        ),
      );
    }
    return out;
  }

  function setRegistryForServer(
    sid: string,
    registry: SoundboardRegistryInput[],
    persist?: boolean,
  ): void {
    if (!sid || !Array.isArray(registry)) return;
    if (persist) cacheWrite(sid, registry);
    if (serverId() !== sid) return;
    sbRegistry = registry;
    clips = registryToClips(registry, sid);
    freqSeq++;
    notify();
  }

  function hydrateCache(sid: string): boolean {
    if (!sid || serverId() !== sid) return false;
    const rec = cacheRead(sid);
    if (!rec || !rec.clips.length) return false;
    sbRegistry = rec.clips;
    clips = registryToClips(rec.clips, sid);
    freqSeq++;
    notify();
    return true;
  }

  function applyCachedMutation(
    sid: string,
    fn: (base: SoundboardRegistryInput[]) => SoundboardRegistryInput[],
  ): void {
    if (!sid) return;
    const rec = cacheRead(sid);
    const base =
      rec && Array.isArray(rec.clips)
        ? rec.clips.slice()
        : serverId() === sid && Array.isArray(sbRegistry)
          ? sbRegistry.slice()
          : null;
    if (!base) return;
    const next = fn(base);
    if (!Array.isArray(next)) return;
    cacheWrite(sid, next);
    if (serverId() === sid) {
      sbRegistry = next;
      clips = registryToClips(next, sid);
      freqSeq++;
      notify();
    }
  }

  function hasClipsFor(sid: string): boolean {
    if (!sid) return false;
    if (clips.length > 0) return true;
    const rec = cacheRead(sid);
    return !!(rec && rec.clips.length > 0);
  }

  function clearServerState(): void {
    refreshGen++;
    clips = [];
    sbRegistry = null;
    clipCache = {};
    previewStop();
    teardownPlaying();
    try {
      globals().__stoatSbRights = rights();
    } catch {
      /* the rights view is best-effort */
    }
    notify();
  }

  function syncServerContext(): boolean {
    const sid = serverId();
    if (!contextReady) {
      contextReady = true;
      stateServer = sid;
      return !!sid;
    }
    if (sid === stateServer) return false;
    stateServer = sid;
    clearServerState();
    return true;
  }

  function refresh(): Promise<unknown> {
    lastRefreshAt = now();
    const sid = serverId();
    if (!contextReady) {
      contextReady = true;
      stateServer = sid;
    } else if (sid !== stateServer) {
      stateServer = sid;
      clearServerState();
    }
    const gen = ++refreshGen;
    if (!sid) {
      clips = [];
      sbRegistry = null;
      notify();
      return Promise.resolve();
    }
    if (!clips.length && !sbRegistry) hydrateCache(sid);
    // Keep the last known list while this same-server refresh is in flight;
    // clearing clips here closed an open panel and removed the button on its
    // 500 ms tick before the GET returned. A server switch still clears via
    // clearServerState() above.
    return api(
      "/voice-admin/soundboard?server=" + encodeURIComponent(sid),
      "GET",
      null,
    )
      .then((r) => {
        const rec = r as { clips?: unknown } | null;
        return rec && Array.isArray(rec.clips)
          ? (rec.clips as SoundboardRegistryInput[])
          : null;
      })
      .catch(() => null)
      .then((registry) => {
        if (gen !== refreshGen) return; // stale: a newer refresh took over
        if (!registry) {
          // failed/malformed refresh: fail open, keep the stale list
          notify();
          return;
        }
        setRegistryForServer(sid, registry, true);
      })
      .catch(() => {
        if (gen === refreshGen) notify();
      });
  }
  /** The clip row the engine holds for a registry entry, decoding it on the
   *  first sight of an id and re-shaping it after that */
  function clipEntry(
    id: string,
    url: string,
    label: string,
    trim: SoundboardTrim | null | undefined,
    emoji: string | null | undefined,
    volume: number | string | null | undefined,
    by: string | null | undefined,
    local: boolean,
  ): SoundboardClip {
    const sidNow = serverId();
    const existing = clipCache[id];
    if (existing) {
      existing.url = url;
      existing.label = label;
      existing.emoji = emoji || null;
      existing.volume = volume == null ? 1 : Number(volume);
      existing.by = by || null;
      existing.local = !!local;
      existing.serverId = sidNow;
      applyTrim(existing, trim);
      return existing;
    }
    const clip: SoundboardClip = {
      id,
      url,
      label,
      trim: trim || null,
      playable: false,
      error: "loading",
      emoji: emoji || null,
      volume: volume == null ? 1 : Number(volume),
      by: by || null,
      local: !!local,
      serverId: sidNow,
    };
    decodeClip(clip);
    return clip;
  }

  /** Fetch and decode one clip's bytes; every failure path is `error: "decode"` */
  function decodeClip(clip: SoundboardClip): void {
    const ctx = decodeCtxGet();
    if (!ctx) {
      clip.error = "decode";
      clipCache[clip.id] = clip;
      notify();
      return;
    }
    const stale = (): boolean =>
      !!(clip.serverId && clip.serverId !== serverId());
    const opts = clip.local
      ? { headers: { "X-Session-Token": token() } }
      : undefined;
    fetchImpl(clip.url, opts)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf): Promise<SoundboardDecodedBuffer | null> | null => {
        if (stale()) {
          clip.__stale = true;
          return null;
        }
        if (!buf) {
          clip.error = "decode";
          clipCache[clip.id] = clip;
          notify();
          return null;
        }
        return new Promise<SoundboardDecodedBuffer | null>((resolve) => {
          try {
            ctx.decodeAudioData(
              buf,
              (decoded) => resolve(decoded),
              () => resolve(null),
            );
          } catch {
            resolve(null);
          }
        });
      })
      .then((decoded: SoundboardDecodedBuffer | null) => {
        if (clip.__stale || stale()) return;
        if (decoded) {
          clip.duration = decoded.duration;
          clip.buffer = decoded;
          applyTrim(clip, clip.trim);
        } else {
          clip.error = "decode";
        }
        clipCache[clip.id] = clip;
        notify();
      })
      .catch(() => {
        if (clip.__stale || stale()) return;
        clip.error = "decode";
        clipCache[clip.id] = clip;
        notify();
      });
  }

  /** The in-call soundboard gain: output volume times soundboard volume, zeroed
   *  when the soundboard is muted or we are deafened */
  function gainValue(): number {
    return mutedFor() ? 0 : outVolume() * sbVolume();
  }

  /** Settings previews (new/edit clip scratch) ignore the in-call soundboard
   *  volume; list previews follow it */
  function previewBase(clip: SoundboardClip | null | undefined): number {
    return outVolume() * (clip && clip.previewOnly ? 1 : sbVolume());
  }

  /** Re-apply every gain node after a volume/mute change */
  function applyGain(): void {
    if (playing) {
      try {
        playing.gain.gain.value = gainValue();
      } catch {
        /* a torn-down node cannot be re-gained */
      }
      try {
        playing.send.gain.value = sbVolume();
      } catch {
        /* a torn-down node cannot be re-gained */
      }
    }
    if (preview && preview.gain) {
      try {
        preview.gain.gain.value =
          previewBase(preview.clip) *
          (preview.vol != null ? preview.vol : clipVolume(preview.clip.volume));
      } catch {
        /* a torn-down node cannot be re-gained */
      }
    }
  }

  /** Follow the preview volume slider while a preview is live */
  function setPreviewVolume(vol: number): void {
    if (!preview) return;
    preview.vol = vol;
    try {
      preview.gain.gain.value = previewBase(preview.clip) * vol;
    } catch {
      /* a torn-down node cannot be re-gained */
    }
  }

  function unpublishTrack(track: unknown): void {
    const lp = localParticipant();
    if (!lp || !lp.unpublishTrack) return;
    try {
      const pr = lp.unpublishTrack(track);
      if (pr && pr.catch) pr.catch(() => {});
    } catch {
      /* an unpublished track is not worth reporting */
    }
  }

  /** Drop the live playback graph and un-publish its track */
  function teardownPlaying(): void {
    playGen++;
    if (tailTimer) {
      try {
        clearTimeout(tailTimer);
      } catch {
        /* nothing to cancel */
      }
      tailTimer = null;
    }
    const p = playing;
    playing = null;
    if (p) {
      if (p.src) {
        try {
          p.src.onended = null;
        } catch {
          /* nothing to detach */
        }
        try {
          p.src.stop();
        } catch {
          /* an already-ended source cannot be stopped twice */
        }
        try {
          p.src.disconnect();
        } catch {
          /* an already-disconnected source is fine */
        }
      }
      if (p.clipGain) {
        try {
          p.clipGain.disconnect();
        } catch {
          /* an already-disconnected node is fine */
        }
      }
      if (p.gain) {
        try {
          p.gain.disconnect();
        } catch {
          /* an already-disconnected node is fine */
        }
      }
      if (p.send) {
        try {
          p.send.disconnect();
        } catch {
          /* an already-disconnected node is fine */
        }
      }
      if (p.dest) {
        try {
          p.dest.disconnect();
        } catch {
          /* an already-disconnected node is fine */
        }
      }
      if (p.track) unpublishTrack(p.track);
    }
    notify();
  }

  function startSrc(src: SoundboardBufferSource, tr: SoundboardTrim | null) {
    try {
      if (tr) src.start(0, tr.start, tr.end - tr.start);
      else src.start();
    } catch {
      /* a source that already started is fine */
    }
  }

  function previewStop(): void {
    if (!preview) return;
    const p = preview;
    preview = null;
    if (p.src) {
      try {
        p.src.onended = null;
      } catch {
        /* nothing to detach */
      }
      try {
        p.src.stop();
      } catch {
        /* an already-ended source cannot be stopped twice */
      }
      try {
        p.src.disconnect();
      } catch {
        /* an already-disconnected source is fine */
      }
    }
    if (p.gain) {
      try {
        p.gain.disconnect();
      } catch {
        /* an already-disconnected node is fine */
      }
    }
    if (p.analyser) {
      try {
        p.analyser.disconnect();
      } catch {
        /* an already-disconnected node is fine */
      }
    }
    if (p.tap) {
      try {
        p.tap.disconnect();
      } catch {
        /* an already-disconnected node is fine */
      }
    }
    notify();
  }

  /** Is this clip still one the current server serves (or a scratch preview)? */
  function clipIsCurrent(clip: SoundboardClip | null | undefined): boolean {
    if (!clip) return false;
    const sid = serverId();
    if (!sid) return false;
    if (clip.serverId && clip.serverId !== sid) return false;
    if (clip.previewOnly) return true;
    for (const c of clips) {
      if (c === clip || c.id === clip.id) return true;
    }
    return false;
  }

  /** Preview one clip locally, or stop the preview when it is already live */
  function previewPlay(clip: SoundboardClip): void {
    if (killSwitch()) {
      status("Soundboard is disabled (kill switch)");
      return;
    }
    if (!clipIsCurrent(clip)) {
      status(
        serverId() ? "That clip is no longer available" : "No server selected",
      );
      notify();
      return;
    }
    if (preview && preview.clip === clip) {
      previewStop();
      return;
    }
    if (playing) teardownPlaying();
    previewStop();
    if (!clip.buffer) {
      status(
        clip.duration == null
          ? "Clip is still decoding"
          : "Clip has no decoded audio",
      );
      notify();
      return;
    }
    const ctx = previewCtxGet();
    if (!ctx) {
      status("Preview unavailable");
      notify();
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    const gain = ctx.createGain();
    const pvVol = clipVolume(clip.volume);
    gain.gain.value = previewBase(clip) * pvVol;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    const tap = ctx.createGain();
    tap.gain.value = 0;
    src.connect(gain);
    gain.connect(ctx.destination);
    gain.connect(analyser);
    analyser.connect(tap);
    tap.connect(ctx.destination);
    src.onended = () => {
      if (preview && preview.src === src) previewStop();
    };
    preview = { clip, src, gain, analyser, tap, vol: pvVol };
    if (!clip.previewOnly) frequentBump(clip.id);
    status("Previewing " + clip.label);
    const tr = trimValid(clip.trim, clip.duration) ? clip.trim : null;
    try {
      startSrc(src, tr);
    } catch {
      previewStop();
    }
    notify();
  }

  /** Play one clip through the voice channel, or stop it when it is already
   *  live */
  function play(clip: SoundboardClip): void {
    if (killSwitch()) {
      status("Soundboard is disabled (kill switch)");
      return;
    }
    if (!clipIsCurrent(clip)) {
      status(
        serverId() ? "That clip is no longer available" : "No server selected",
      );
      notify();
      return;
    }
    if (preview) previewStop();
    if (playing && playing.clip === clip) {
      teardownPlaying();
      return;
    }
    teardownPlaying();
    const gen = playGen;
    const lp = localParticipant();
    if (!lp || rtcState() !== "CONNECTED") {
      status("Join a voice channel first");
      notify();
      return;
    }
    const ctx = playCtx ?? createAudioContext();
    if (!ctx) {
      status("Playback unavailable");
      notify();
      return;
    }
    playCtx = ctx;
    resumeCtx(ctx);
    if (!clip.buffer) {
      status(
        clip.duration == null
          ? "Clip is still decoding"
          : "Clip has no decoded audio",
      );
      notify();
      return;
    }
    if (clip.duration != null && !clip.playable) {
      status(
        clip.error === "too long"
          ? "Clip is longer than 30 s — set a trim"
          : "Clip is not playable",
      );
      notify();
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    // The clip's own volume and the player's soundboard volume shape the shared
    // stream; the local monitor adds the player's output volume and mute/deafen
    // without double-applying the clip volume.
    const clipGain = ctx.createGain();
    clipGain.gain.value = clipVolume(clip.volume);
    const gain = ctx.createGain();
    gain.gain.value = gainValue();
    const send = ctx.createGain();
    send.gain.value = sbVolume();
    const dest = ctx.createMediaStreamDestination();
    src.connect(clipGain);
    clipGain.connect(gain);
    gain.connect(ctx.destination);
    clipGain.connect(send);
    send.connect(dest);
    const track = dest.stream.getAudioTracks()[0];
    playing = { clip, src, clipGain, gain, send, dest, track };
    src.onended = () => {
      tailTimer = setTimeout(teardownPlaying, TAIL_MS);
    };
    const tr = trimValid(clip.trim, clip.duration) ? clip.trim : null;
    status("Playing " + clip.label);
    frequentBump(clip.id);
    notify();
    try {
      const pr = lp.publishTrack(track, {
        source: "screen_share_audio",
        name: TRACK_NAME,
      });
      if (pr && pr.then) {
        pr.then(() => {
          // torn down mid-publish: teardown's unpublish may have raced this
          // publish landing, so unpublish again instead of leaving a track
          // published behind the teardown
          if (gen !== playGen) {
            unpublishTrack(track);
            return;
          }
          if (!(playing && playing.src === src)) {
            unpublishTrack(track);
            return;
          }
          startSrc(src, tr);
        }).catch(() => {
          if (gen !== playGen) return;
          teardownPlaying();
          status("You can't play soundboard right now");
        });
      } else {
        startSrc(src, tr);
      }
    } catch {
      teardownPlaying();
      status("You can't play soundboard right now");
    }
  }

  /** The status line: read it back while it is fresh, else set it */
  function status(msg?: string): string {
    if (msg === undefined) return statusUntil > now() ? statusMsg : "";
    statusMsg = msg;
    statusUntil = now() + 4000;
    onStatus?.(msg);
    return msg;
  }

  function killSwitch(): boolean {
    try {
      return storage.getItem(KILL_KEY) === "off";
    } catch {
      return false;
    }
  }

  /** Upload an audio file: confirm the name, decode, pick a region when it is
   *  longer than 30 s, then POST the raw bytes */
  function upload(
    file: SoundboardUploadFile,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown> {
    const sid = serverId();
    const ext = extOf(file.name);
    const isAudio =
      String(file.type || "").indexOf("audio/") === 0 ||
      AUDIO_EXT.indexOf(ext) >= 0;
    if (!isAudio) {
      status("Only audio files");
      return Promise.resolve();
    }
    if (file.size > MAX_BYTES) {
      status("File too large (max 10 MB)");
      return Promise.resolve();
    }
    if (!sid) {
      status("No server selected");
      return Promise.resolve();
    }
    const confirm = hooks?.confirm ?? (() => Promise.resolve(true));
    const askTrim =
      hooks?.askTrim ?? (() => Promise.resolve<SoundboardTrim | null>(null));
    return confirm(file)
      .then((ok) => {
        if (!ok) {
          status("Upload cancelled");
          return;
        }
        return uploadDecoded(file, sid, { confirm, askTrim });
      })
      .then((r) => {
        // cancel resolves undefined, decode/trim/POST failures resolve null —
        // nothing was uploaded
        if (r === null || r === undefined) return;
        refresh();
      })
      .catch(() => {
        status("Upload failed");
      });
  }

  /** Decode the file locally, then upload the region the user picked */
  function uploadDecoded(
    file: SoundboardUploadFile,
    sid: string,
    hooks?: SoundboardUploadHooks,
  ): Promise<unknown> {
    const ask =
      hooks?.askTrim ?? (() => Promise.resolve<SoundboardTrim | null>(null));
    return file
      .arrayBuffer()
      .then((buf) => {
        const ctx = decodeCtxGet();
        if (!ctx) {
          status("Could not decode file");
          return null;
        }
        return new Promise<SoundboardDecodedBuffer | null>((resolve) => {
          try {
            ctx.decodeAudioData(buf, resolve, () => resolve(null));
          } catch {
            resolve(null);
          }
        });
      })
      .then((decoded: SoundboardDecodedBuffer | null | undefined) => {
        if (!decoded) {
          status("Could not decode file");
          return null;
        }
        if (decoded.duration > MAX_SECONDS + 0.05) {
          return ask(decoded.duration).then((r) =>
            r ? uploadRegion(file, sid, r, decoded.duration) : null,
          );
        }
        return uploadRegion(file, sid, null, decoded.duration);
      });
  }

  /** POST one region to the server; 429s retry twice, honouring retry-after */
  function uploadRegion(
    file: SoundboardUploadFile,
    sid: string,
    trim?: SoundboardTrim | null,
    duration?: number | null,
  ): Promise<unknown> {
    if (!sid || serverId() !== sid) {
      status("No server selected");
      return Promise.resolve(null);
    }
    const mime = String(file.type || "").trim() || "application/octet-stream";
    let qs =
      "server=" +
      encodeURIComponent(sid) +
      "&label=" +
      encodeURIComponent(sbLabelOf(file.name)) +
      "&filename=" +
      encodeURIComponent(file.name) +
      "&duration=" +
      encodeURIComponent(String(duration));
    if (trim) qs += "&trim=" + encodeURIComponent(JSON.stringify(trim));
    const post = (n: number): Promise<unknown> =>
      fetchImpl(loc.origin + "/voice-admin/soundboard/file?" + qs, {
        method: "POST",
        headers: { "Content-Type": mime, "X-Session-Token": token() },
        body: file,
      }).then((r) => {
        if (r.status === 429 && n < 2) {
          const d = retryOf(r, n);
          return new Promise((res) => {
            setTimeout(() => res(post(n + 1)), d);
          });
        }
        return r
          .json()
          .catch(() => null)
          .then((j) => {
            const message = (j as { error?: unknown } | null)?.error;
            if (!r.ok) {
              throw new Error(
                message ? String(message) : "upload -> " + r.status,
              );
            }
            return j;
          });
      });
    return post(0).then((res) => {
      status("Uploaded " + file.name);
      const rec = res as { clip?: unknown; clips?: unknown } | null;
      if (rec && Array.isArray(rec.clips)) {
        setRegistryForServer(sid, rec.clips as SoundboardRegistryInput[], true);
      } else if (rec && rec.clip) {
        applyCachedMutation(sid, (list) => {
          const next = list.slice();
          next.push(rec.clip as SoundboardRegistryInput);
          return next;
        });
      }
      return res;
    });
  }

  /** Edit one clip: send the fields, then fold the reply into the cache */
  function patch(aid: string, fields: SoundboardClipFields): Promise<unknown> {
    const sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    const body: SoundboardClipFields & { server: string } = { server: sid };
    if (fields.label !== undefined) body.label = fields.label;
    if (fields.trim !== undefined) body.trim = fields.trim;
    if (fields.duration !== undefined) body.duration = fields.duration;
    if (fields.emoji !== undefined) body.emoji = fields.emoji;
    if (fields.volume !== undefined) body.volume = fields.volume;
    if (fields.tag !== undefined) body.tag = fields.tag;
    return api(
      "/voice-admin/soundboard/clip/" + encodeURIComponent(aid),
      "PATCH",
      body,
    ).then((r) => {
      const rec = r as { clip?: SoundboardRegistryInput } | null;
      const clip = rec && rec.clip ? rec.clip : null;
      applyCachedMutation(sid, (list) => {
        for (let i = 0; i < list.length; i++) {
          if ((list[i].aid || list[i].id) !== aid) continue;
          const next = list.slice();
          if (clip) {
            next[i] = Object.assign({}, clip, { aid: clip.aid || aid });
          } else {
            const merged = Object.assign({}, list[i]) as MergedEntry;
            if (fields.label !== undefined) merged.label = fields.label;
            if (fields.trim !== undefined) merged.trim = fields.trim;
            if (fields.duration !== undefined)
              merged.duration = fields.duration;
            if (fields.emoji !== undefined) merged.emoji = fields.emoji;
            if (fields.volume !== undefined) merged.volume = fields.volume;
            if (fields.tag !== undefined) merged.tag = fields.tag;
            next[i] = merged;
          }
          return next;
        }
        return list;
      });
      return r;
    });
  }

  /** Set a trim, fold it into the live clip, then revalidate the registry */
  function setTrim(aid: string, trim: SoundboardTrim | null): Promise<unknown> {
    return patch(aid, { trim })
      .then(() => {
        const c = clipById(aid);
        if (c) applyTrim(c, trim);
        notify();
      })
      .then(() => refresh());
  }

  /** Remove one clip, fold it out of the cache, then revalidate */
  function remove(aid: string): Promise<unknown> {
    const sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    return api(
      "/voice-admin/soundboard/clip/" +
        encodeURIComponent(aid) +
        "?server=" +
        encodeURIComponent(sid),
      "DELETE",
      null,
    ).then((r) => {
      applyCachedMutation(sid, (list) =>
        list.filter((e) => (e.aid || e.id) !== aid),
      );
      return refresh().then(() => r);
    });
  }

  /** Reorder the registry, fold the new order in, then revalidate */
  function order(aids: string[]): Promise<unknown> {
    const sid = serverId();
    if (!sid) return Promise.reject(new Error("No server selected"));
    return api("/voice-admin/soundboard/order", "POST", {
      server: sid,
      aids,
    }).then((r) => {
      const rec = r as { clips?: unknown } | null;
      if (rec && Array.isArray(rec.clips)) {
        setRegistryForServer(sid, rec.clips as SoundboardRegistryInput[], true);
      }
      return refresh().then(() => r);
    });
  }

  /** Move the dragged clip onto the target row: the order the UI sends */
  function reorderAids(
    aids: string[],
    dragAid: string,
    targetId: string,
  ): string[] {
    const listed = aids.slice();
    const from = listed.indexOf(dragAid);
    const to = listed.indexOf(targetId);
    if (from < 0 || to < 0) return listed;
    listed.splice(from, 1);
    listed.splice(to, 0, dragAid);
    return listed;
  }

  /** A `soundboard-changed` push for the current server schedules one refresh */
  function onSoundboardData(payload: SoundboardPushPayload): void {
    const msg = parseSoundboardPush(payload);
    if (!msg) return;
    if (msg.server !== String(serverId())) return;
    if (pushRefreshTimer) return; // debounce bursts into one refresh
    pushRefreshTimer = setTimeout(() => {
      pushRefreshTimer = null;
      try {
        refresh();
        pushChanged?.();
      } catch {
        /* a broken refresh is retried by the next push */
      }
    }, 120);
  }

  function ensurePushListener(): void {
    let room: SoundboardRoom | null = null;
    try {
      const rtc = globals().__stoatRtc;
      room =
        rtc && typeof rtc.room === "function" ? (rtc.room() ?? null) : null;
    } catch {
      /* no room, no listener */
    }
    if (!room || room === pushRoom) return;
    if (typeof room.on !== "function") return;
    try {
      if (pushRoom && typeof pushRoom.off === "function") {
        try {
          pushRoom.off("dataReceived", onSoundboardData);
        } catch {
          /* a listener that cannot be removed is fine */
        }
      }
      room.on?.("dataReceived", onSoundboardData);
      pushRoom = room;
    } catch {
      /* a room that cannot be listened to is fine */
    }
  }

  /** Attach the push listener to a room the caller already holds */
  function attachRoomPushListener(
    room: SoundboardRoom | null | undefined,
    onChanged?: () => void,
  ): void {
    pushChanged = onChanged ?? null;
    if (!room || room === pushRoom) return;
    if (typeof room.on !== "function") return;
    try {
      if (pushRoom && typeof pushRoom.off === "function") {
        try {
          pushRoom.off("dataReceived", onSoundboardData);
        } catch {
          /* a listener that cannot be removed is fine */
        }
      }
      room.on?.("dataReceived", onSoundboardData);
      pushRoom = room;
    } catch {
      /* a room that cannot be listened to is fine */
    }
  }

  function detachRoomPushListener(): void {
    try {
      if (pushRoom && typeof pushRoom.off === "function") {
        pushRoom.off("dataReceived", onSoundboardData);
      }
    } catch {
      /* a listener that cannot be removed is fine */
    }
    pushRoom = null;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function notify(): void {
    for (const l of listeners) l();
  }

  /** Stop every timer, playback, preview and listener */
  function dispose(): void {
    if (tailTimer) {
      try {
        clearTimeout(tailTimer);
      } catch {
        /* nothing to cancel */
      }
      tailTimer = null;
    }
    if (pushRefreshTimer) {
      try {
        clearTimeout(pushRefreshTimer);
      } catch {
        /* nothing to cancel */
      }
      pushRefreshTimer = null;
    }
    teardownPlaying();
    previewStop();
    detachRoomPushListener();
    listeners.clear();
  }

  return {
    play,
    stop: teardownPlaying,
    playingClip: () => playing?.clip ?? null,
    preview: previewPlay,
    previewStop,
    previewState: () => preview,
    setPreviewVolume,
    refresh,
    syncServerContext,
    clearServerState,
    clips: () => clips,
    registry: () => sbRegistry,
    clipById,
    clipEntry,
    decodeClip,
    applyTrim,
    setRegistryForServer,
    hydrateCache,
    applyCachedMutation,
    hasClipsFor,
    patch,
    setTrim,
    remove,
    order,
    reorderAids,
    upload,
    uploadRegion,
    uploadDecoded,
    rights,
    serverId,
    currentServerId,
    routeServerId,
    serverIdOf,
    sbVolume,
    outVolume,
    sbMuted,
    isDeafened,
    rtcState,
    localParticipant,
    killSwitch,
    isTrack,
    volumeFor,
    mutedFor,
    userOf,
    initialsOf,
    byLabelOf,
    byTitleOf,
    frequentClips,
    frequentBump,
    freqCollapsed,
    freqToggle,
    status,
    subscribe,
    notify,
    attachRoomPushListener,
    detachRoomPushListener,
    ensurePushListener,
    applyGain,
    gainValue,
    previewBase,
    lastRefreshAt: () => lastRefreshAt,
    dispose,
  };
}
