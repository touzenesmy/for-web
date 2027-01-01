/**
 * Client-side WebRTC stats helper (`window.__stoatStats()`), ported from the
 * patch-web `patch-stats.js` bundle patch.
 *
 * LiveKit's server API exposes no bitrate at all, so per-stream numbers have
 * to come from the client. This wraps `window.RTCPeerConnection` before the
 * app creates any peer connections, tracks every connection it constructs,
 * and reports each inbound/outbound RTP stream as a row: dir, kind, mid,
 * codec, kbps, fps, resolution, decoded/received frames, drops, freezes,
 * loss and jitter.
 *
 * kbps comes from the byte delta between consecutive calls, so call it twice
 * ~2 s apart during a call for a real number:
 *
 *   __stoatStats()          // first call primes the counters (kbps 0)
 *   setTimeout(__stoatStats, 2000)
 *
 * The module self-installs on import, and `src/index.tsx` imports it first so
 * the wrapper is in place before anything else can construct a peer
 * connection.
 */

/** One inbound/outbound RTP stream row, as reported by `window.__stoatStats()` */
export interface StoatStatsRow {
  /** `"in"` for inbound-rtp, `"out"` for outbound-rtp */
  dir: "in" | "out";
  kind: string;
  codec: string;
  mid: string;
  tid: string;
  /** kbps since the previous `__stoatStats()` call, 0 on the first sample */
  kbps: number;
  fps: number | "";
  res: string;
  frames: string;
  encoded: number | "";
  dropped: number | "";
  freeze: number | "";
  loss: number | "";
  enc: string;
  ql: string;
  cpu: number | "";
  bw: number | "";
  jitter: number | "";
}

/** A `getStats()` report entry, in the shape the helper reads it */
interface StatsEntry {
  id?: string;
  type?: string;
  kind?: string;
  mediaType?: string;
  mimeType?: string;
  codecId?: string;
  mid?: string;
  trackIdentifier?: string;
  bytesReceived?: number;
  bytesSent?: number;
  framesPerSecond?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesDecoded?: number;
  framesReceived?: number;
  framesEncoded?: number;
  framesDropped?: number;
  freezeCount?: number;
  packetsLost?: number;
  encoderImplementation?: string;
  qualityLimitationReason?: string;
  qualityLimitationDurations?: { cpu?: number; bandwidth?: number };
  jitter?: number;
}

declare global {
  interface Window {
    /**
     * Debug helper installed by this module: one row per active RTP stream.
     * Returns `[]` (and logs why) when no peer connections are tracked.
     */
    __stoatStats?: () => Promise<StoatStatsRow[]>;
  }
}

/**
 * Wrap `window.RTCPeerConnection` and install `window.__stoatStats()`.
 *
 * No-op when a helper is already installed, or when the environment has no
 * `RTCPeerConnection` to wrap (e.g. Node before globals are stubbed).
 */
export function installStoatStats(): void {
  if (window.__stoatStats || typeof window.RTCPeerConnection !== "function")
    return;

  const Native = window.RTCPeerConnection;
  const pcs: RTCPeerConnection[] = [];

  const Wrapped = function (...args: unknown[]) {
    const pc = new Native(
      ...(args as ConstructorParameters<typeof RTCPeerConnection>),
    );
    pcs.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;

  // keep instanceof, prototype identity and statics working through the wrapper
  Wrapped.prototype = Native.prototype;
  Object.setPrototypeOf(Wrapped, Native);
  window.RTCPeerConnection = Wrapped;

  /** Last bytes/timestamp sample per stream id, for kbps */
  const prev = new Map<string | undefined, { bytes: number; t: number }>();

  /** kbps from the byte delta since this stream's previous sample */
  const rate = (id: string | undefined, bytes: number, now: number) => {
    const p = prev.get(id);
    prev.set(id, { bytes, t: now });
    if (!p || !p.t) return 0;
    const dt = (now - p.t) / 1000;
    return dt > 0 ? Math.max(0, ((bytes - p.bytes) * 8) / 1000 / dt) : 0;
  };

  window.__stoatStats = async () => {
    const now = performance.now();
    const rows: StoatStatsRow[] = [];

    for (const pc of pcs) {
      // pcs are never pruned: a closed connection is still listed, and a closed
      // RTCPeerConnection rejects getStats() — one must not cost the whole table
      let stats: Map<string, StatsEntry>;
      try {
        stats = await pc.getStats();
      } catch {
        continue;
      }
      const codecs = new Map<string | undefined, string | undefined>();

      stats.forEach((entry: StatsEntry) => {
        if (entry.type === "codec") codecs.set(entry.id, entry.mimeType);
      });

      stats.forEach((entry: StatsEntry) => {
        if (entry.type !== "inbound-rtp" && entry.type !== "outbound-rtp")
          return;
        if (!entry.kind && !entry.mediaType) return;

        const bytes = entry.bytesReceived ?? entry.bytesSent ?? 0;
        const inbound = entry.type === "inbound-rtp";

        rows.push({
          dir: inbound ? "in" : "out",
          kind: entry.kind || entry.mediaType || "",
          codec: entry.codecId ? codecs.get(entry.codecId) || "" : "",
          mid: entry.mid ?? "",
          tid: entry.trackIdentifier ?? "",
          kbps: +rate(entry.id, bytes, now).toFixed(1),
          fps: entry.framesPerSecond ?? "",
          res:
            entry.frameWidth && entry.frameHeight
              ? `${entry.frameWidth}x${entry.frameHeight}`
              : "",
          frames:
            inbound && entry.kind === "video"
              ? `${entry.framesDecoded ?? ""}/${entry.framesReceived ?? ""}`
              : "",
          encoded: !inbound ? (entry.framesEncoded ?? "") : "",
          dropped: entry.framesDropped ?? "",
          freeze: entry.freezeCount ?? "",
          loss: entry.packetsLost ?? "",
          enc: entry.encoderImplementation ?? "",
          ql: entry.qualityLimitationReason ?? "",
          cpu: entry.qualityLimitationDurations
            ? +(entry.qualityLimitationDurations.cpu ?? 0).toFixed(1)
            : "",
          bw: entry.qualityLimitationDurations
            ? +(entry.qualityLimitationDurations.bandwidth ?? 0).toFixed(1)
            : "",
          jitter: entry.jitter ? +(entry.jitter * 1000).toFixed(1) : "",
        });
      });
    }

    if (rows.length === 0) {
      console.log("[stoat] no active peer connections — join a call first");
      return [];
    }

    console.table(rows);
    return rows;
  };

  console.log(
    "%c[stoat] __stoatStats() ready — call it twice ~2s apart during a call for real kbps",
    "color:#7c5cff",
  );
}

// install on import: index.tsx imports this module first, so the wrapper is
// in place before any other module in the graph can construct a peer connection
if (typeof window !== "undefined") installStoatStats();
