/**
 * Client guards the bundle cannot provide, ported from the stoat patch:
 *
 * 1. Capture — Electron answers every refused picker with "Invalid capture
 *    constraints", whether the picker was dismissed or the constraints were
 *    rejected. The wrapper normalises the constraint object and turns that
 *    message into NotAllowedError, which the client already treats as
 *    "user cancelled": no dialog, no retry.
 * 2. Audio pre-warm — the join blip is the first sound the process plays, and
 *    on the first join after launch the output device is being set up at the
 *    same moment. Playing 100ms of silence through an <audio> element at
 *    startup initialises that path before any real blip.
 */

/**
 * What the capture guard leaves behind when the picker refuses, so the native
 * bridge can tell a cancelled picker apart from a failed capture
 */
export type StoatCaptureRecord = {
  cancelled: true;
  viaClientModal: boolean;
  lastError: string;
};

/**
 * The API published on window.__stoatGuards once the guards are installed
 */
export type StoatGuardsApi = {
  capture: { wrapped: boolean } | null;
  warm(): void;
  readonly warmed: boolean;
};

declare global {
  interface Window {
    __stoatGuards?: StoatGuardsApi;
    __stoatCapture?: StoatCaptureRecord;
    __stoatPickerCancelledAt?: number;
  }
}

/**
 * Whether the client-side picker cancelled within the last 30 seconds
 */
function cancelledRecently(): boolean {
  try {
    return Date.now() - (window.__stoatPickerCancelledAt || 0) < 30000;
  } catch (_) {
    return false;
  }
}

/**
 * Wrap getDisplayMedia: strip the members the bridge sent as undefined plus
 * the controller key, and report a refused picker as an aborted request
 */
function wrapCapture(): StoatGuardsApi["capture"] {
  try {
    const md = navigator.mediaDevices;
    const orig = md && md.getDisplayMedia;
    if (typeof orig !== "function") return null;

    const strip = (options: unknown): DisplayMediaStreamOptions => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(
        (options ?? {}) as Record<string, unknown>,
      )) {
        if (v === undefined) continue;
        if (k === "controller") continue;
        out[k] = v;
      }
      return out as DisplayMediaStreamOptions;
    };

    md.getDisplayMedia = async function (constraints) {
      const clean = strip(constraints);
      try {
        return await orig.call(md, clean);
      } catch (e) {
        const msg = String(
          (e as { message?: string } | undefined)?.message || e,
        );
        const isConstraints =
          /invalid capture constraints|constraints are not supported/i.test(
            msg,
          );
        if (!isConstraints) throw e;
        console.warn("stoat-capture: picker refused —", msg);
        window.__stoatCapture = {
          cancelled: true,
          viaClientModal: cancelledRecently(),
          lastError: msg,
        };
        throw new DOMException(
          "The user aborted a request.",
          "NotAllowedError",
        );
      }
    };

    return { wrapped: true };
  } catch (_) {
    return null;
  }
}

/**
 * Install both guards; the second install against the same window does nothing
 */
export function installStoatGuards(): void {
  if (window.__stoatGuards) return;

  const capture = wrapCapture();
  let warmed = false;

  const warm = () => {
    if (warmed) return;
    try {
      const rate = 48000;
      const n = Math.round(rate * 0.1); // 100ms of silence
      const buf = new ArrayBuffer(44 + n * 2);
      const v = new DataView(buf);
      const w = (o: number, s: string) => {
        for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
      };
      w(0, "RIFF");
      v.setUint32(4, 36 + n * 2, true);
      w(8, "WAVEfmt ");
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true);
      v.setUint16(22, 1, true);
      v.setUint32(24, rate, true);
      v.setUint32(28, rate * 2, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);
      w(36, "data");
      v.setUint32(40, n * 2, true);
      const a = new Audio();
      a.src = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
      a.volume = 0;
      a.play()
        .then(() => {
          warmed = true;
        })
        .catch(() => {
          // playback stayed locked; the next timer or gesture retries
        });
    } catch (_) {
      // no audio surface; the capture guard still wrapped
    }
  };
  warm();
  setTimeout(warm, 1500);
  setTimeout(warm, 6000);
  // a gesture unlocks playback in a plain browser; harmless in the app
  try {
    window.addEventListener("pointerdown", warm, { once: true, capture: true });
  } catch (_) {
    // no event surface; the timers still retry
  }

  window.__stoatGuards = {
    capture,
    warm: () => {
      warmed = false;
      warm();
    },
    get warmed() {
      return warmed;
    },
  };
}

if (typeof window !== "undefined") installStoatGuards();
