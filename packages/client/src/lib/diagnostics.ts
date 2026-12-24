/**
 * The in-app Diagnostics panel, ported from the patch-web `patch-diagnostics.js`
 * bundle patch.
 *
 * Measurements normally need Chrome's DevTools, which the desktop fork does not
 * expose (`src/native/window.ts` calls `setMenu(null)` and leaves
 * `openDevTools()` commented out). The panel is plain DOM, like the watch menu
 * and the AFK dialog — no minified anchors, so a for-web rebuild cannot break
 * it. It shows:
 *
 *   - build: desktop app version (native bridge), served bundle, bundle build
 *     stamp, user agent
 *   - customizations: every patch and its applied count from `/patch-status.json`,
 *     with the missing ones in red
 *   - call: connection state, channel, participant count, noise mode
 *   - audio: WebAudio state/sample rate/underruns (`__stoatAudioStats`), mic
 *     limiter and playback limiter (`__stoatChainStatus`)
 *   - streams: per-stream kbps/fps/resolution/loss/freeze (`__stoatStats`)
 *
 * and a Copy button that produces a plain-text report for a chat message.
 *
 * Usage: click the small "troubleshoot" button (bottom right) or Ctrl+Shift+D.
 * `src/index.tsx` calls `installDiagnostics()` at startup.
 */

/** One entry of `/patch-status.json`: a customization the log says did not apply */
export interface PatchMissing {
  /** The patch name, e.g. `patch-stats.js` */
  script: string;
  /** What the patch log said, e.g. `no __stoatStats` */
  what: string;
}

/** One entry of `/patch-status.json`: a customization that did apply */
export interface PatchApplied {
  /** The patch name */
  name: string;
  /** How many replacements it applied, or `"ok"` */
  applied: string | number;
}

/** `/patch-status.json`, or the error row substituted when it cannot be read */
export interface PatchStatus {
  /** When the container wrote it */
  at?: string;
  /** The entry bundle it scanned, e.g. `assets/index-abc.js` */
  bundle?: string;
  /** The customizations that did not apply */
  missing?: PatchMissing[];
  /** The customizations that did */
  scripts?: PatchApplied[];
  /** The patch log it scanned */
  log?: string;
  /** `HTTP <status>`, or the error, when the file could not be read */
  err?: string;
}

/** `window.__stoatAudioStats()`, or the error row substituted when it throws */
export interface AudioStats {
  /** `AudioContext.state` */
  err?: string;
  state?: string;
  sampleRate?: number;
  /** Seconds; the panel renders it as milliseconds */
  baseLatency?: number;
  underrunEvents?: number;
  /** Seconds */
  underrunDuration?: number;
}

/** One limiter's last report, as `__stoatChainStatus()` reports it */
export interface LimiterSide {
  /**
   * Milliseconds since the limiter last reported, or null when it has never
   * reported — the playback limiter is only inserted once the volume exceeds
   * 100%, and may never report.
   */
  lastReportAgoMs?: number | null;
  /** Worklet counters, absent when the worklet does not report them */
  overs?: number;
  nan?: number;
}

/** `window.__stoatChainStatus()`, or the error row substituted when it throws */
export interface ChainStatus {
  err?: string;
  /** Whether both limiters are switched on */
  enabled?: boolean;
  send?: LimiterSide;
  playback?: LimiterSide;
}

/** What the panel knows about the call, read through the debug globals */
export interface CallSnapshot {
  /** `RTCPeerConnectionState`, or null when no call is tracked */
  state: string | null;
  channel: string | null;
  /** Remote participants plus self */
  participants: number | null;
  noise: string | null;
  echo: boolean | null;
  agc: boolean | null;
  /** `localParticipant.identity` */
  self: string | null;
}

/** The audio half of a snapshot */
export interface AudioSnapshot {
  audio: AudioStats | null;
  chain: ChainStatus | null;
}

/**
 * One inbound/outbound RTP stream row, as `window.__stoatStats()` reports it.
 * Same shape as `StoatStatsRow` in `lib/stoatStats.ts`; empty strings mean "the
 * stream has no such counter".
 */
export interface StreamRow {
  dir: "in" | "out";
  kind: string;
  codec: string;
  mid: string;
  tid: string;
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

/** Everything the panel renders and the report copies */
export interface DiagnosticsSnapshot {
  status: PatchStatus | null;
  stamp: string | null;
  userAgent: string;
  appVersion: string;
  call: CallSnapshot;
  audio: AudioSnapshot;
  streams: StreamRow[];
}

/** The panel handle published as `window.__stoatDiag` */
export interface StoatDiagnostics {
  open: () => void;
  close: () => void;
  toggle: () => void;
  report: () => Promise<string>;
}

declare global {
  interface Window {
    /** Debug handle for the Diagnostics panel */
    __stoatDiag?: StoatDiagnostics;
  }
}

/** The app theme colors the panel reads, with the patch's fallbacks */
const SURFACE = "var(--md-sys-color-surface-container-high, #1d1d24)";
const TEXT = "var(--md-sys-color-on-surface, #e6e6ea)";
const ERR = "var(--md-sys-color-error, #ff6b6b)";

/** The columns of the Streams table, in order */
const STREAM_COLUMNS = ["dir", "kind", "kbps", "fps", "res", "loss", "freeze"];

/** The connection helpers `patch-rtc.js` installs next to the app */
interface RtcHelpers {
  state?: () => string;
  channel?: () => { name?: string; id?: string; _id?: string } | undefined;
  room?: () =>
    | {
        remoteParticipants: { size: number };
        localParticipant?: { identity: string };
      }
    | undefined;
}

/** The voice settings `patch-noise.js` records */
interface VoiceSettings {
  noiseSupression?: string;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
}

/**
 * The debug globals the panel reads, every one of them optional: a browser
 * without the patches simply reports less. Read through a local view rather
 * than merged into `Window`, so the debug helpers stay out of the app's types.
 */
interface DiagnosticsGlobals {
  native?: { update?: { state?: () => unknown } };
  __stoatRtc?: RtcHelpers;
  __stoatVoiceSettings?: VoiceSettings;
  __stoatAudioStats?: () => AudioStats;
  __stoatChainStatus?: () => ChainStatus;
  __stoatStats?: () => StreamRow[] | Promise<StreamRow[]>;
}

const globals = (): DiagnosticsGlobals =>
  window as unknown as DiagnosticsGlobals;

/** Cached after the first read, so the panel does not refetch on every render */
let statusCache: PatchStatus | null = null;
let stampCache: string | null = null;

/** The open panel, its refresh timer, and the element focus came from */
let root: HTMLElement | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let prevFocus: Element | null = null;

/**
 * Read `/patch-status.json`, cached after the first call. Degrades to an error
 * row instead of throwing, so the panel can say what went wrong.
 */
export async function collectStatus(): Promise<PatchStatus> {
  if (statusCache) return statusCache;
  let status: PatchStatus;
  try {
    const response = await fetch(`/patch-status.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    status = response.ok
      ? await response.json()
      : { err: `HTTP ${response.status}` };
  } catch (e) {
    status = { err: String(e).slice(0, 80) };
  }
  statusCache = status;
  return status;
}

/**
 * Read `/build.txt`, the build stamp the container writes, trimmed. Cached
 * after the first call, like the patch status.
 */
export async function collectBuildStamp(): Promise<string> {
  if (stampCache != null) return stampCache;
  try {
    const response = await fetch(`/build.txt?t=${Date.now()}`, {
      cache: "no-store",
    });
    stampCache = response.ok
      ? (await response.text()).trim()
      : `HTTP ${response.status}`;
  } catch (e) {
    stampCache = String(e).slice(0, 40);
  }
  return stampCache;
}

/**
 * The desktop app version from the native bridge. The preload's `update.state()`
 * returns a promise, so a live bridge lands on the fallback; the patch behaves
 * the same way.
 */
export function collectAppVersion(): string {
  const fallback = "browser (no native bridge)";
  try {
    const state = globals().native?.update?.state?.() as
      | { current?: string }
      | undefined;
    return state?.current ? state.current : fallback;
  } catch {
    return fallback;
  }
}

/**
 * The call, read through the debug globals. Every part is guarded on its own, so
 * one throwing helper does not cost the others their values.
 */
export function collectCall(): CallSnapshot {
  const out: CallSnapshot = {
    state: null,
    channel: null,
    participants: null,
    noise: null,
    echo: null,
    agc: null,
    self: null,
  };
  const helpers = globals();
  const rtc = helpers.__stoatRtc;

  try {
    out.state = rtc?.state?.() ?? null;
  } catch {
    // the rtc helper threw; keep the state null
  }
  try {
    const channel = rtc?.channel?.();
    out.channel = channel
      ? channel.name || channel.id || channel._id || "?"
      : null;
  } catch {
    // the channel threw; keep it null
  }
  try {
    const room = rtc?.room?.();
    out.participants = room ? room.remoteParticipants.size + 1 : null;
    out.self = room?.localParticipant?.identity ?? null;
  } catch {
    // the room threw; keep both null
  }
  try {
    const settings = helpers.__stoatVoiceSettings;
    out.noise = settings ? settings.noiseSupression || "?" : null;
    out.echo = settings ? !!settings.echoCancellation : null;
    out.agc = settings ? !!settings.autoGainControl : null;
  } catch {
    // the voice settings threw; keep them null
  }
  return out;
}

/** The audio context stats and the limiter chain status */
export function collectAudio(): AudioSnapshot {
  const helpers = globals();
  const out: AudioSnapshot = { audio: null, chain: null };

  try {
    out.audio = helpers.__stoatAudioStats ? helpers.__stoatAudioStats() : null;
  } catch (e) {
    out.audio = { err: String(e).slice(0, 60) };
  }
  try {
    out.chain = helpers.__stoatChainStatus
      ? helpers.__stoatChainStatus()
      : null;
  } catch (e) {
    out.chain = { err: String(e).slice(0, 60) };
  }
  return out;
}

/**
 * Per-stream rows. `__stoatStats()` is async, so the helper is awaited before
 * the result is checked; a helper that throws, rejects, or returns something
 * else yields no rows.
 */
export async function collectStreams(): Promise<StreamRow[]> {
  try {
    const helper = globals().__stoatStats;
    const rows = helper ? await helper() : [];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** Everything the panel renders, from the caches and the debug globals */
export async function collectSnapshot(): Promise<DiagnosticsSnapshot> {
  return {
    status: statusCache,
    stamp: stampCache,
    userAgent: navigator.userAgent,
    appVersion: collectAppVersion(),
    call: collectCall(),
    audio: collectAudio(),
    streams: await collectStreams(),
  };
}

/**
 * A limiter report older than this counts as idle rather than engaged. The
 * worklet reports about twice a second while a limiter is engaged.
 */
const LIMITER_STALE_MS = 2000;

/** A duration, human-readable: ms below a second, then s, m, h, d */
function humanAge(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} m`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)} h`;
  return `${(ms / 86_400_000).toFixed(1)} d`;
}

/**
 * One limiter's row, shared by the panel and the report. Switched off, on with
 * no reports yet, engaged on a fresh report, or idle on a stale one, with the
 * worklet counters appended when the limiter reports them.
 */
function limiterStatus(
  side: LimiterSide | undefined,
  enabled: boolean | undefined,
): string {
  if (!enabled) return "off";
  const s = side ?? {};
  const ago = s.lastReportAgoMs;
  let status: string;
  if (ago == null) status = "enabled, no reports yet";
  else if (ago <= LIMITER_STALE_MS)
    status = `engaged, last report ${humanAge(ago)} ago`;
  else status = `idle (stale, last report ${humanAge(ago)} ago)`;
  const counters = [
    typeof s.overs === "number" ? `overs ${s.overs}` : "",
    typeof s.nan === "number" ? `nan ${s.nan}` : "",
  ].filter(Boolean);
  return counters.length ? `${status}, ${counters.join(", ")}` : status;
}

/**
 * The plain-text report the Copy button puts on the clipboard: one line per
 * fact, so it survives being pasted into a chat message.
 */
export function buildDiagnosticsReport(state: DiagnosticsSnapshot): string {
  const { status, stamp, call, audio, streams } = state;
  const missing = status?.missing ?? [];
  const applied = status?.scripts ?? [];
  const lines: string[] = [];

  lines.push(`Stoat diagnostics — ${new Date().toISOString()}`);
  lines.push(`app: ${state.appVersion}`);
  lines.push(`bundle: ${status?.bundle || "?"}  build: ${stamp || "?"}`);
  lines.push(`ua: ${state.userAgent}`);

  if (missing.length) {
    lines.push(
      `MISSING: ${missing.map((m) => `${m.script} (${m.what})`).join("; ")}`,
    );
  } else {
    lines.push(
      `customizations: all applied — ${applied
        .map((s) => `${s.name}=${s.applied}`)
        .join(" ")}`,
    );
  }

  lines.push(
    `call: ${call.state || "none"}  channel: ${call.channel || "-"}  ` +
      `participants: ${call.participants == null ? "-" : call.participants}  ` +
      `noise: ${call.noise || "-"}`,
  );
  if (audio.audio) {
    const stats = audio.audio;
    lines.push(
      `audio: ${[
        stats.state,
        stats.sampleRate ? `${stats.sampleRate}Hz` : "",
        `underruns ${stats.underrunEvents ?? 0}/${Number(
          stats.underrunDuration ?? 0,
        ).toFixed(3)}s`,
      ]
        .filter(Boolean)
        .join(" ")}`,
    );
  }
  if (audio.chain) {
    lines.push(
      `limiters: mic ${limiterStatus(audio.chain.send, audio.chain.enabled)}, playback ${limiterStatus(audio.chain.playback, audio.chain.enabled)}`,
    );
  }
  for (const row of streams) {
    lines.push(
      `stream: ${[
        row.dir,
        row.kind,
        `${row.kbps}kbps`,
        row.fps ? `${row.fps}fps` : "",
        row.res,
        `loss ${row.loss}`,
        `freeze ${row.freeze}`,
      ]
        .filter(Boolean)
        .join(" ")}`,
    );
  }
  return lines.join("\n");
}

/** An element with a cssText and optional text */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  css: string,
  text?: string | number,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (css) node.style.cssText = css;
  if (text != null) node.textContent = String(text);
  return node;
}

/** A section heading and the monospace box that follows it */
function section(parent: HTMLElement, title: string): HTMLElement {
  parent.append(
    el(
      "h4",
      "margin:14px 0 6px;font:600 12px/1.2 system-ui,sans-serif;" +
        "letter-spacing:.4px;text-transform:uppercase;opacity:.65",
      title,
    ),
  );
  const box = el(
    "div",
    "font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace",
  );
  parent.append(box);
  return box;
}

/** A key/value row, red when the value is a failure */
function kv(
  box: HTMLElement,
  key: string,
  value: string | number | null | undefined,
  bad = false,
): void {
  const line = el("div", "display:flex;gap:10px;padding:1px 0");
  line.append(el("span", "min-width:150px;flex:0 0 150px;opacity:.6", key));
  line.append(
    el(
      "span",
      bad ? `color:${ERR};word-break:break-all` : "word-break:break-all",
      value == null ? "—" : value,
    ),
  );
  box.append(line);
}

/** A table of stream rows, or a "no data" line */
function table(box: HTMLElement, columns: string[], rows: StreamRow[]): void {
  if (!rows.length) {
    box.append(el("div", "opacity:.6", "no data"));
    return;
  }
  const node = el(
    "table",
    "border-collapse:collapse;width:100%;font-size:11px",
  );
  const head = el("tr", "");
  for (const column of columns) {
    head.append(
      el(
        "th",
        "text-align:left;padding:2px 8px 2px 0;opacity:.6;font-weight:600",
        column,
      ),
    );
  }
  node.append(head);
  for (const row of rows) {
    const tr = el("tr", "");
    for (const column of columns) {
      const value = row[column as keyof StreamRow];
      tr.append(
        el(
          "td",
          "padding:1px 8px 1px 0;white-space:nowrap",
          value == null ? "" : String(value),
        ),
      );
    }
    node.append(tr);
  }
  box.append(node);
}

/** Fill the panel body from a snapshot */
function renderBody(body: HTMLElement, state: DiagnosticsSnapshot): void {
  const { status, stamp, call, audio, streams } = state;
  const missing = status?.missing ?? [];
  const applied = status?.scripts ?? [];

  const build = section(body, "Build");
  kv(build, "app", state.appVersion);
  kv(build, "bundle", status?.bundle || status?.err || "?");
  kv(build, "build stamp", stamp, !stamp || /HTTP|Error/.test(String(stamp)));
  kv(
    build,
    "user agent",
    navigator.userAgent.replace(/^Mozilla\/5\.0\s*/, "").slice(0, 110),
  );

  const customizations = section(body, "Customizations");
  kv(
    customizations,
    "status",
    missing.length ? `${missing.length} missing` : "all applied",
    missing.length > 0,
  );
  for (const m of missing) kv(customizations, m.script, m.what, true);
  if (applied.length) {
    customizations.append(
      el(
        "div",
        "margin-top:4px;opacity:.75",
        applied.map((s) => `${s.name}=${s.applied}`).join("  "),
      ),
    );
  }

  const callSection = section(body, "Call");
  kv(
    callSection,
    "state",
    call.state || "not connected",
    !!call.state && call.state !== "CONNECTED",
  );
  kv(callSection, "channel", call.channel || "—");
  kv(
    callSection,
    "participants",
    call.participants == null ? "—" : call.participants,
  );
  kv(
    callSection,
    "noise",
    call.noise
      ? `${call.noise}${call.echo ? " + echo cancellation" : ""}${
          call.agc ? " + AGC" : ""
        }`
      : "—",
  );
  kv(callSection, "identity", call.self || "—");

  const audioSection = section(body, "Audio");
  if (audio.audio) {
    const stats = audio.audio;
    kv(audioSection, "context", stats.state || "—");
    kv(
      audioSection,
      "sample rate",
      stats.sampleRate ? `${stats.sampleRate} Hz` : "—",
    );
    kv(
      audioSection,
      "base latency",
      stats.baseLatency != null
        ? `${Math.round(stats.baseLatency * 1000)} ms`
        : "—",
    );
    kv(
      audioSection,
      "underruns",
      stats.underrunEvents == null
        ? "—"
        : `${stats.underrunEvents} (${Number(
            stats.underrunDuration ?? 0,
          ).toFixed(3)} s)`,
    );
  } else {
    kv(audioSection, "context", "no call audio context (join a call)");
  }
  if (audio.chain) {
    const send = audio.chain.send ?? {};
    const playback = audio.chain.playback ?? {};
    const clamped = (side: LimiterSide): boolean =>
      (side.overs ?? 0) > 0 || (side.nan ?? 0) > 0;
    kv(
      audioSection,
      "mic limiter",
      limiterStatus(send, audio.chain.enabled),
      clamped(send),
    );
    kv(
      audioSection,
      "playback limiter",
      limiterStatus(playback, audio.chain.enabled),
      clamped(playback),
    );
  }

  const streamSection = section(body, "Streams");
  table(streamSection, STREAM_COLUMNS, streams);
}

/** Clear the body, refetch, and fill it in */
async function render(): Promise<void> {
  const panel = root;
  if (!panel) return;
  const body = panel.querySelector<HTMLElement>("#sd-body");
  if (!body) return;
  body.textContent = "";

  const status = await collectStatus();
  const stamp = await collectBuildStamp();
  renderBody(body, { ...(await collectSnapshot()), status, stamp });

  const when = panel.querySelector<HTMLElement>("#sd-when");
  if (when) when.textContent = new Date().toLocaleTimeString();
}

/** Open the panel over the app */
function open(): void {
  if (root) return;
  prevFocus = document.activeElement;

  root = el(
    "div",
    "position:fixed;inset:0;z-index:2147482999;display:flex;align-items:center;" +
      "justify-content:center;background:rgba(0,0,0,.55);font:13px/1.5 " +
      `system-ui,sans-serif;color:${TEXT}`,
  );
  // a modal that leaves focus in the composer behind it: Enter would send the
  // message the user was typing. Focus moves in, and back out on close.
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Diagnostics");
  root.tabIndex = -1;

  const box = el(
    "div",
    "width:min(760px,94vw);max-height:82vh;display:flex;flex-direction:column;" +
      `background:${SURFACE};border:1px solid color-mix(in srgb,currentColor 18%,transparent);` +
      "border-radius:12px;box-shadow:0 18px 48px rgba(0,0,0,.55);overflow:hidden",
  );

  const head = el(
    "div",
    "display:flex;align-items:center;gap:10px;padding:12px 14px;" +
      "border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)",
  );
  head.append(el("b", "font-size:14px", "Diagnostics"));
  const when = el("span", "font-size:11px;opacity:.55");
  when.id = "sd-when";
  head.append(when);
  head.append(el("span", "flex:1"));

  const closeButton = el(
    "button",
    "border:0;background:transparent;color:inherit;font-size:18px;" +
      "cursor:pointer;padding:0 4px",
    "×",
  );
  closeButton.id = "sd-x";
  closeButton.title = "Close (Esc)";
  closeButton.addEventListener("click", close);
  head.append(closeButton);
  box.append(head);

  const body = el("div", "overflow:auto;padding:4px 14px 14px");
  body.id = "sd-body";
  box.append(body);

  const foot = el(
    "div",
    "display:flex;align-items:center;gap:8px;padding:10px 14px;" +
      "border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)",
  );
  const button = (
    id: string,
    label: string,
    onClick: () => void | Promise<void>,
  ): HTMLElement => {
    const node = el(
      "button",
      "border:1px solid color-mix(in srgb,currentColor 25%,transparent);" +
        "background:transparent;color:inherit;font:12px system-ui,sans-serif;" +
        "padding:5px 10px;border-radius:7px;cursor:pointer",
      label,
    );
    node.id = id;
    node.addEventListener("click", onClick);
    return node;
  };
  const copyButton = button("sd-copy", "Copy report", async () => {
    const text = buildDiagnosticsReport(await collectSnapshot());
    try {
      await navigator.clipboard.writeText(text);
      copyButton.textContent = "Copied";
    } catch {
      // no clipboard permission: fall back to the legacy copy command
      const textarea = el("textarea", "position:fixed;left:-9999px", text);
      document.body.append(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
        copyButton.textContent = "Copied";
      } catch {
        copyButton.textContent = "Copy failed";
      }
      textarea.remove();
    }
    setTimeout(() => {
      copyButton.textContent = "Copy report";
    }, 1500);
  });
  foot.append(copyButton);
  foot.append(button("sd-refresh", "Refresh", () => render()));
  foot.append(el("span", "flex:1"));
  foot.append(
    el("span", "font-size:11px;opacity:.5", "Ctrl+Shift+D toggles, Esc closes"),
  );
  box.append(foot);

  root.append(box);
  root.addEventListener("click", (e) => {
    if (e.target === root) close();
  });
  document.body.append(root);
  try {
    closeButton.focus();
  } catch {
    // no focus() on this browser: focus the panel itself
    root.focus();
  }
  render();
  timer = setInterval(render, 3000);
}

/** Close the panel and give the focus back */
function close(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  if (root) {
    root.remove();
    root = null;
  }
  if (prevFocus && document.contains(prevFocus)) {
    try {
      // everything the panel gives focus to is an HTMLElement
      (prevFocus as HTMLElement).focus();
    } catch {
      // the element it came from cannot take focus again
    }
  }
  prevFocus = null;
}

/** Open when closed, close when open */
function toggle(): void {
  if (root) close();
  else open();
}

/** The small launcher button, re-asserted when the shell re-renders */
function launcher(): void {
  if (document.getElementById("stoat-diag-btn")) return;
  // above the message composer: at bottom:10 it sat on the send button
  const button = el(
    "button",
    "position:fixed;right:12px;bottom:72px;z-index:2147482000;width:32px;" +
      "height:32px;border-radius:9px;display:flex;align-items:center;" +
      "justify-content:center;border:1px solid rgba(255,255,255,.18);" +
      "background:rgba(0,0,0,.45);color:#fff;cursor:pointer;opacity:.55;" +
      "transition:opacity .15s",
    "",
  );
  button.id = "stoat-diag-btn";
  button.title = "Diagnostics (Ctrl+Shift+D)";
  button.innerHTML =
    '<span class="material-symbols-outlined" style="font-size:19px">troubleshoot</span>';
  button.addEventListener("mouseenter", () => {
    button.style.opacity = "1";
  });
  button.addEventListener("mouseleave", () => {
    button.style.opacity = document.body.contains(button) ? ".55" : "1";
  });
  button.addEventListener("click", toggle);
  document.body.append(button);
}

/** The panel's keyboard-reachable elements */
function focusables(): HTMLElement[] {
  if (!root) return [];
  const nodes = root.querySelectorAll<HTMLElement>(
    "button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])",
  );
  return [...nodes].filter(
    (node) =>
      !(node as HTMLButtonElement).disabled && node.offsetParent !== null,
  );
}

/** Escape closes, Tab stays trapped, Ctrl+Shift+D toggles */
function onKeydown(event: KeyboardEvent): void {
  if (root) {
    if (event.key === "Escape") {
      event.preventDefault();
      // the app also listens for Esc (cancel reply/edit)
      event.stopImmediatePropagation();
      close();
      return;
    }
    if (event.key === "Tab") {
      // keep the keyboard inside the dialog while it is open
      const focusable = focusables();
      if (focusable.length) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const inside = root.contains(document.activeElement);
        if (event.shiftKey && (!inside || document.activeElement === first)) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (!inside || document.activeElement === last)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }
  }
  if (
    event.ctrlKey &&
    event.shiftKey &&
    (event.key === "D" || event.key === "d")
  ) {
    event.preventDefault();
    event.stopImmediatePropagation();
    toggle();
  }
}

/**
 * Install the Diagnostics panel: the launcher button, the Ctrl+Shift+D
 * keybind and the `window.__stoatDiag` handle. No-op when already installed.
 */
export function installDiagnostics(): void {
  if (window.__stoatDiag) return;

  launcher();
  // the app re-renders the shell on login, which can drop the launcher
  setInterval(launcher, 5000);
  document.addEventListener("keydown", onKeydown, true);

  window.__stoatDiag = {
    open,
    close,
    toggle,
    report: async () => buildDiagnosticsReport(await collectSnapshot()),
  };
  console.log("[stoat] diagnostics panel ready — Ctrl+Shift+D");
}
