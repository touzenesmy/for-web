/**
 * Noise chain, ported from the patch-web `patch-noise.js` bundle patch: the
 * `patch: stoat-chain` HELPER that was appended to the bundle. It wired the
 * output stage for the mic and for boosted playback, and the input gate: the
 * limiter (`/audio/stoat-limiter-worklet.js`) as the last node before the
 * destination, the gate (`/audio/stoat-gate-worklet.js`) as the first stage of
 * the mic path, threshold and PTT pushed from the voice store, a private
 * 48 kHz `getUserMedia` context for the Settings preview meter, and the status
 * objects the diagnostics panel reads.
 *
 * The patch ran once against one page and reached for globals and constructors
 * directly; this ports the body verbatim and lifts every browser-facing read
 * into an injected dep:
 *   - `globals()` replaces `window.__stoatVoiceStore`, `__stoatVoiceSettings`
 *     and `window.__stoatNoise`
 *   - `storage` replaces the `localStorage` kill-switch reads
 *   - `createWorkletNode` replaces the `new AudioWorkletNode(ctx, ...)` in
 *     `makeLimiter`, `makeGate` and the preview's RNNoise node
 *   - `createAudioContext` replaces the `new AudioContext({ sampleRate: 48000 })`
 *     in `startPreview`
 *   - `mediaDevices` and `mediaStream` replace `navigator.mediaDevices.getUserMedia`
 *     and `new MediaStream([track])`
 *   - `fetch` and `compile` replace the RNNoise wasm fallback in `startPreview`
 *   - `noise()` reads `window.__stoatNoise` through `NoiseChainNoiseView`
 *   - `now` replaces `Date.now()`, `console` the four warn/error lines
 *   - `limiterUrl`, `gateUrl`, `rnnoiseWorkletUrl` and `rnnoiseWasmUrl` replace
 *     the four baked-in `/audio/...` URLs
 *
 * Deviations from the patch:
 *   - one instance owns one chain: `loads`, `gateLoads`, `ready`, `gateReady`,
 *     `gateDown`, `stats`, `registry`, `meter` and `preview` live on the chain,
 *     so a second chain is a second runtime
 *   - the preview is reached through `preview()` instead of a bare-object getter,
 *     and `dispose()` stops the preview the patch left running
 *   - gate nodes carry a typed `NoiseChainGateMeta` instead of an ad-hoc
 *     `__stoatGateMeta` property; `status()` reads it through `?.` so a node
 *     without one reports undefined fields, as the patch's `|| {}` did
 *   - worklet report fields are coerced on read, so a malformed report cannot
 *     write `NaN` into the counters or the meter
 *   - `attach()` guards a null context, and `startPreview()` throws
 *     `preview: no media devices` when `navigator.mediaDevices` is missing,
 *     instead of reading through to a TypeError on the browser's shape
 *   - the crash paths report the error count to `console.error` rather than the
 *     raw `processorerror` event, which the patch only ever logged whole
 *   - `after()` re-checks `lim`, `gate` and `exit` for truthiness in the branches
 *     that connect them, so the nodes it just built keep their narrowed type
 *     without a cast
 *
 * The four URLs stay baked in as defaults, as in the patch: `public/audio/*`,
 * served at `/audio/...`.
 */

import type {
  NoiseAudioContext,
  NoiseWasmModule,
  NoiseWorkletNode,
} from "./noiseEngine";

/** The limiter worklet module */
const LIMITER_WORKLET = "/audio/stoat-limiter-worklet.js";

/** The gate worklet module */
const GATE_WORKLET = "/audio/stoat-gate-worklet.js";

/** The RNNoise worklet module the preview loads for `enhanced` */
const RNNOISE_WORKLET = "/audio/RNNoiseWorklet.js";

/** The RNNoise wasm the preview fetches when the engine holds no module */
const RNNOISE_WASM = "/audio/rnnoise.wasm";

/** The preview context's sample rate; the mic contexts vary */
const PREVIEW_SAMPLE_RATE = 48000;

/** The preview highpass, so the gate sees speech and not rumble */
const PREVIEW_HPF_HZ = 50;
const PREVIEW_HPF_Q = Math.SQRT1_2;

/** How long a preview gate yields to a call gate before it publishes, ms */
const PREVIEW_CALL_WINDOW_MS = 2000;

/** The gate's sensitivity window, dB; -80 is off (exact unity, meter stays live) */
const THRESHOLD_MIN_DB = -80;
const THRESHOLD_MAX_DB = -10;
const THRESHOLD_DEFAULT_DB = -60;

/** The quietest level the meter reports, dB */
const METER_IDLE_DB = -120;

/** The kill-switch keys, per browser */
const LIMITER_KEY = "stoat.limiter";
const GATE_KEY = "stoat.gate";

/** The limiter processor options, per path */
const OPTS: {
  send: NoiseChainLimiterOptions;
  playback: NoiseChainLimiterOptions;
} = {
  // Mic ceiling -2 dBFS: the Opus encode/decode round trip overshoots limited
  // peaks by ~1 dB (measured in a Chrome WebRTC loopback: -1 dBFS in -> 0 dBFS
  // out), so -1 left no room. Playback has no codec after it: -1 dBFS.
  send: { ceilingDb: -2, lookaheadMs: 5, releaseMs: 150 },
  playback: { ceilingDb: -1, lookaheadMs: 5, releaseMs: 150 },
};

/** A message the worklets send back on their ports */
export interface NoiseChainMessageEvent {
  data?: {
    type?: string;
    reductionDb?: number;
    overs?: number;
    nan?: number;
    levelDb?: number;
    open?: boolean;
    gainDb?: number;
  };
}

/** A worklet node's port, as far as the chain uses it */
export interface NoiseChainPort {
  onmessage: ((e: NoiseChainMessageEvent) => void) | null;
  postMessage(message: unknown): void;
}

/** An audio node, as far as the chain rewires it */
export interface NoiseChainAudioNode {
  connect(target: NoiseChainAudioNode): void;
  disconnect(): void;
}

/** A gain node, as far as the chain sets it */
export interface NoiseChainGainNode extends NoiseChainAudioNode {
  gain: { value: number };
}

/** A biquad filter, as far as the preview highpass sets it */
export interface NoiseChainBiquadNode extends NoiseChainAudioNode {
  type: string;
  frequency: { value: number };
  Q: { value: number };
}

/** A worklet node, as far as the chain builds and stops it */
export interface NoiseChainWorkletNode extends NoiseChainAudioNode {
  context: NoiseChainAudioContext;
  port: NoiseChainPort;
  onprocessorerror: ((e: unknown) => void) | null;
  __stoatGateMeta?: NoiseChainGateMeta | null;
}

/** An audio context, as far as the chain loads modules and builds the preview */
export interface NoiseChainAudioContext {
  state: string;
  destination: NoiseChainAudioNode;
  audioWorklet: { addModule(url: string): Promise<unknown> };
  resume(): Promise<unknown>;
  close(): Promise<unknown>;
  createGain(): NoiseChainGainNode;
  createBiquadFilter(): NoiseChainBiquadNode;
  createMediaStreamSource(stream: unknown): NoiseChainAudioNode;
}

/** The options the chain passes when it builds a worklet node */
export interface NoiseChainWorkletOptions {
  numberOfInputs: number;
  numberOfOutputs: number;
  channelCount?: number;
  channelCountMode?: string;
  outputChannelCount?: number[];
  processorOptions?: unknown;
}

/** The node constructor the chain calls */
export type NoiseChainWorkletNodeFactory = (
  ctx: NoiseChainAudioContext,
  name: string,
  options: NoiseChainWorkletOptions,
) => NoiseChainWorkletNode;

/** The context constructor the preview calls */
export type NoiseChainAudioContextFactory = (options: {
  sampleRate: number;
}) => NoiseChainAudioContext;

/** The limiter processor options */
export interface NoiseChainLimiterOptions {
  ceilingDb: number;
  lookaheadMs: number;
  releaseMs: number;
}

/** A track the preview stops */
export interface NoiseChainTrack {
  stop(): void;
  readyState?: string;
}

/** The stream `getUserMedia` hands back */
export interface NoiseChainMediaStream {
  getAudioTracks(): NoiseChainTrack[];
}

/** The constraints the preview asks for */
export interface NoiseChainMediaConstraints {
  audio: {
    echoCancellation: boolean;
    autoGainControl: boolean;
    noiseSuppression: boolean;
    voiceIsolation: boolean;
    deviceId?: string;
  };
}

/** The media devices the preview reads */
export interface NoiseChainMediaDevices {
  getUserMedia(
    constraints: NoiseChainMediaConstraints,
  ): Promise<NoiseChainMediaStream>;
}

/** The stream the preview wraps its track in */
export type NoiseChainMediaStreamFactory = (
  tracks: NoiseChainTrack[],
) => NoiseChainMediaStream;

/** A response the preview reads the RNNoise bytes through */
export interface NoiseChainResponse {
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The fetch the preview calls; wraps the global fetch by default */
export type NoiseChainFetch = (url: string) => Promise<NoiseChainResponse>;

/** The wasm compiler the preview calls */
export type NoiseChainCompile = (
  bytes: ArrayBuffer,
) => Promise<NoiseWasmModule>;

/** The voice store, `window.__stoatVoiceStore` */
export interface NoiseChainVoiceStore {
  get(): unknown;
}

/** The `window.__stoatNoise` entry the preview reaches through */
export interface NoiseChainNoiseApi {
  prepare(
    ctx: NoiseAudioContext | null,
    want: boolean,
  ): Promise<NoiseWorkletNode | null>;
  create(ctx: NoiseAudioContext | null): NoiseWorkletNode;
  readonly module: NoiseWasmModule | null;
}

/**
 * The noise engine as the preview sees it: the two methods it calls plus the
 * precompiled RNNoise module, adapted from `NoiseChainNoiseApi`
 */
export interface NoiseChainNoiseView {
  prepare(
    ctx: NoiseChainAudioContext,
    want: boolean,
  ): Promise<NoiseChainWorkletNode | null>;
  create(ctx: NoiseChainAudioContext): NoiseChainWorkletNode;
  readonly module: NoiseWasmModule | null;
}

/** The globals the chain reads, resolved fresh per access */
export interface NoiseChainGlobals {
  __stoatVoiceStore?: NoiseChainVoiceStore | null;
  __stoatVoiceSettings?: Record<string, unknown> | null;
  __stoatNoise?: NoiseChainNoiseApi | null;
}

/** The kill-switch storage the chain reads */
export interface NoiseChainStorage {
  getItem(key: string): string | null;
}

/** The console lines the chain writes */
export interface NoiseChainConsole {
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

/** Everything a test can hand the chain */
export interface NoiseChainDeps {
  /** The globals to read; `window` by default */
  globals?: () => NoiseChainGlobals;
  /** Read the kill switches; `localStorage` by default */
  storage?: NoiseChainStorage;
  /** Construct a worklet node; `new AudioWorkletNode(...)` by default */
  createWorkletNode?: NoiseChainWorkletNodeFactory;
  /** Construct the preview context; `new AudioContext(...)` by default */
  createAudioContext?: NoiseChainAudioContextFactory;
  /** `navigator.mediaDevices`, or null off the browser */
  mediaDevices?: () => NoiseChainMediaDevices | undefined;
  /** Wrap the preview track in a stream; `new MediaStream(...)` by default */
  mediaStream?: NoiseChainMediaStreamFactory;
  /** Compile the RNNoise bytes; `WebAssembly.compile` by default */
  compile?: NoiseChainCompile;
  /** Fetch the RNNoise bytes; the global `fetch` by default */
  fetch?: NoiseChainFetch;
  /** The noise engine; `window.__stoatNoise` by default */
  noise?: () => NoiseChainNoiseView | null;
  /** Stamp every `at`/`last`; `Date.now` by default */
  now?: () => number;
  /** Write the warn/error lines; the real console by default */
  console?: NoiseChainConsole;
  /** The limiter worklet URL */
  limiterUrl?: string;
  /** The gate worklet URL */
  gateUrl?: string;
  /** The RNNoise worklet URL */
  rnnoiseWorkletUrl?: string;
  /** The RNNoise wasm URL */
  rnnoiseWasmUrl?: string;
}

/** The counters a limiter or the gate reports, reset by `fresh()` */
export interface NoiseChainFreshStats {
  reductionDb: number;
  overs: number;
  nan: number;
  errors: number;
  last: number;
}

/** The send (mic) side of the stats */
export interface NoiseChainSendStats extends NoiseChainFreshStats {
  /** Whether the chain is wired */
  active: boolean;
  /** Why it is not, when the wiring fell back to the legacy chain */
  fallback: string | null;
}

/** The playback side of the stats */
export interface NoiseChainPlaybackStats extends NoiseChainFreshStats {
  /** How many times a playback limiter was inserted */
  inserted: number;
}

/** `__stoatChainStatus()`, what the diagnostics panel renders */
export interface NoiseChainStatus {
  enabled: boolean;
  send: NoiseChainSendStats & { lastReportAgoMs: number | null };
  playback: NoiseChainPlaybackStats & { lastReportAgoMs: number | null };
  gate: {
    enabled: boolean;
    nodes: number;
    errors: number;
    lastReportAgoMs: number | null;
  };
}

/** One live gate node, as `__stoatGateStatus()` reports it */
export interface NoiseChainGateNodeStatus {
  active: true;
  state: string | undefined;
  thresholdDb: number | undefined;
  enabled: boolean | undefined;
  ptt: boolean | undefined;
  levelDb: number | undefined;
  open: boolean | undefined;
  gainDb: number | undefined;
  nan: number | undefined;
}

/** Which gate a meter reading comes from */
export type NoiseChainMeterSource = "call" | "preview";

/** The live meter, published as `window.__stoatGateMeter` */
export interface NoiseChainMeter {
  source: NoiseChainMeterSource | null;
  enabled: boolean;
  levelDb: number;
  open: boolean;
  gainDb: number;
  at: number;
}

/** Which gate reports a meta block */
export type NoiseChainGateKind = "call" | "preview";

/** Where a gate node stands */
export type NoiseChainGateState =
  | "LOADING"
  | "LIVE"
  | "OFF"
  | "STOPPED"
  | "BYPASSED";

/** The gate state a node carries on `__stoatGateMeta` */
export interface NoiseChainGateMeta {
  kind: NoiseChainGateKind;
  state: NoiseChainGateState;
  thresholdDb: number;
  enabled: boolean;
  ptt: boolean;
  levelDb: number;
  open: boolean;
  gainDb: number;
  nan: number;
  at: number;
  upstream: string | null;
}

/** The config `apply()` pushes to every live gate node */
export interface NoiseChainGateConfig {
  thresholdDb: number;
  enabled: boolean;
  ptt: boolean;
}

/**
 * The client's `VoiceProcessor`, as `after()` rewires it: the gain node, the
 * track, the filter and compressor nodes, the source, and the nodes the chain
 * hangs off it
 */
export interface NoiseChainProcessor {
  gainNode?: NoiseChainAudioNode | null;
  destinationNode?: NoiseChainAudioNode | null;
  noiseSuppressionNode?: NoiseChainAudioNode | null;
  compressorNode?: NoiseChainAudioNode | null;
  sourceNode?: NoiseChainAudioNode | null;
  audioContext?: NoiseChainAudioContext | null;
  /** The -2 dB trim the compressor sits behind */
  __stoatTrim?: NoiseChainAudioNode | null;
  __stoatLimiter?: NoiseChainWorkletNode | null;
  __stoatLimiterDest?: NoiseChainAudioNode | null;
  __stoatGate?: NoiseChainWorkletNode | null;
  __stoatGateDest?: NoiseChainAudioNode | null;
}

/** A mic preview: one private context, one track, one gate */
export interface NoiseChainPreview {
  ctx: NoiseChainAudioContext | null;
  track: NoiseChainTrack | null;
  source: NoiseChainAudioNode | null;
  filter: NoiseChainAudioNode | null;
  rnnoise: NoiseChainWorkletNode | null;
  dfn: NoiseChainWorkletNode | null;
  gate: NoiseChainWorkletNode | null;
  sink: NoiseChainGainNode | null;
  kind: "preview";
  error: string | null;
  /** The constraints signature the card changes to retry a start */
  snapshot: string;
}

/** The chain the installer publishes */
export interface NoiseChain {
  /** Register the limiter module in a context, once per context */
  load(ctx: NoiseChainAudioContext | null): Promise<boolean>;
  /** Register the gate module in a context, once per context */
  loadGate(ctx: NoiseChainAudioContext | null): Promise<boolean>;
  /** Rewire a processor's chain after the client wired its own */
  after(
    p: NoiseChainProcessor | null | undefined,
    ctx: NoiseChainAudioContext | null | undefined,
  ): void;
  /** Insert the playback limiter under a boosted gain node */
  attach(ctx: NoiseChainAudioContext | null, gain: NoiseChainAudioNode): void;
  /** Whether the limiter kill switch is off */
  enabled(): boolean;
  /** Whether the gate kill switch is off */
  gateEnabled(): boolean;
  /** Push the store's threshold and PTT to every live gate node */
  apply(store?: unknown): NoiseChainGateConfig;
  /** Every live gate node's meta */
  status(): NoiseChainGateNodeStatus[];
  /** The meter object, mutated in place */
  readonly meter: NoiseChainMeter;
  /** Every live gate node, call and preview */
  readonly registry: Set<NoiseChainWorkletNode>;
  /** The running preview, or null */
  preview(): NoiseChainPreview | null;
  /** Start the preview */
  startPreview(): Promise<void>;
  /** Stop the preview and unwind it */
  stopPreview(): void;
  /** Stop one gate node and drop it from the registry */
  stopNode(node: NoiseChainWorkletNode): void;
  /** The whole status object */
  chainStatus(): NoiseChainStatus;
  /** Unwind: the preview, if one is running */
  dispose(): void;
}

/** `Number(v)` for what the voice settings carry: a number, a string, or null */
const asNumber = (v: unknown): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string" || v === null) return Number(v);
  // undefined, objects, functions and symbols all stringify to NaN here
  return NaN;
};

/** A worklet counter or level, 0 when the worklet did not report it */
const num = (v: unknown): number => (typeof v === "number" ? v : 0);

/** A worklet flag, false unless the worklet said true */
const bool = (v: unknown): boolean => v === true;

/** The kill switches, `localStorage` */
const defaultStorage: NoiseChainStorage = {
  getItem: (key) =>
    typeof localStorage === "undefined" ? null : localStorage.getItem(key),
};

/** The node constructor, `new AudioWorkletNode(...)` */
const defaultCreateWorkletNode: NoiseChainWorkletNodeFactory = (
  ctx,
  name,
  options,
) =>
  new AudioWorkletNode(
    ctx as unknown as AudioContext,
    name,
    options as AudioWorkletNodeOptions,
  ) as unknown as NoiseChainWorkletNode;

/** The context constructor, `new AudioContext(...)` */
const defaultCreateAudioContext: NoiseChainAudioContextFactory = (options) =>
  new AudioContext(options) as unknown as NoiseChainAudioContext;

/** The media devices, `navigator.mediaDevices` */
const defaultMediaDevices = (): NoiseChainMediaDevices | undefined =>
  typeof navigator === "undefined" || !navigator.mediaDevices
    ? undefined
    : (navigator.mediaDevices as unknown as NoiseChainMediaDevices);

/** The stream wrapper, `new MediaStream([track])` */
const defaultMediaStream: NoiseChainMediaStreamFactory = (tracks) =>
  new MediaStream(
    tracks as unknown as MediaStreamTrack[],
  ) as unknown as NoiseChainMediaStream;

/** The fetch, the global one */
const defaultFetch: NoiseChainFetch = (url) => fetch(url);

/** The compiler, `WebAssembly.compile` */
const defaultCompile: NoiseChainCompile = (bytes) => WebAssembly.compile(bytes);

/** The stamp, `Date.now()` */
const defaultNow = (): number => Date.now();

/** The console lines, the real console */
const defaultConsole: NoiseChainConsole = {
  warn: (message, detail) => console.warn(message, detail),
  error: (message, detail) => console.error(message, detail),
};

/** The window view, empty off the browser */
const defaultGlobals = (): NoiseChainGlobals =>
  typeof window === "undefined" ? {} : (window as unknown as NoiseChainGlobals);

/**
 * The noise engine behind `window.__stoatNoise`, typed the way the preview calls
 * it; null when nothing published one
 */
const defaultNoise = (): NoiseChainNoiseView | null => {
  const api = defaultGlobals().__stoatNoise;
  if (!api) return null;
  return {
    prepare: async (ctx, want) => {
      const node = await api.prepare(ctx as unknown as NoiseAudioContext, want);
      return (node as unknown as NoiseChainWorkletNode | null) ?? null;
    },
    create: (ctx) =>
      api.create(
        ctx as unknown as NoiseAudioContext,
      ) as unknown as NoiseChainWorkletNode,
    get module() {
      return api.module;
    },
  };
};

/** The output stage, the gate runtime and the preview */
export function createNoiseChain(deps?: NoiseChainDeps): NoiseChain {
  const globals = deps?.globals ?? defaultGlobals;
  const storage = deps?.storage ?? defaultStorage;
  const createWorkletNode = deps?.createWorkletNode ?? defaultCreateWorkletNode;
  const createAudioContext =
    deps?.createAudioContext ?? defaultCreateAudioContext;
  const readMediaDevices = deps?.mediaDevices ?? defaultMediaDevices;
  const mediaStream = deps?.mediaStream ?? defaultMediaStream;
  const compile = deps?.compile ?? defaultCompile;
  const fetchFn = deps?.fetch ?? defaultFetch;
  const readNoise = deps?.noise ?? defaultNoise;
  const now = deps?.now ?? defaultNow;
  const log = deps?.console ?? defaultConsole;
  const limiterUrl = deps?.limiterUrl ?? LIMITER_WORKLET;
  const gateUrl = deps?.gateUrl ?? GATE_WORKLET;
  const rnnoiseWorkletUrl = deps?.rnnoiseWorkletUrl ?? RNNOISE_WORKLET;
  const rnnoiseWasmUrl = deps?.rnnoiseWasmUrl ?? RNNOISE_WASM;

  const loads = new WeakMap<NoiseChainAudioContext, Promise<boolean>>(); // context -> Promise<boolean>
  const ready = new WeakSet<NoiseChainAudioContext>(); // contexts with the limiter registered
  const gateLoads = new WeakMap<NoiseChainAudioContext, Promise<boolean>>();
  const gateReady = new WeakSet<NoiseChainAudioContext>(); // contexts with the gate registered
  const gateDown = new WeakSet<NoiseChainAudioContext>(); // contexts whose gate module failed to load
  const stats: {
    send: NoiseChainSendStats;
    playback: NoiseChainPlaybackStats;
  } = {
    send: { active: false, fallback: null, ...fresh() },
    playback: { inserted: 0, ...fresh() },
  };
  const registry = new Set<NoiseChainWorkletNode>(); // every live gate node, call and preview
  let gateLast = 0; // last gate report, any kind
  let callAt = 0; // last report from a call gate (the preview yields to it)
  let gateErrors = 0;
  let preview: NoiseChainPreview | null = null;
  let previewStarting = false;
  const meter: NoiseChainMeter = {
    source: null,
    enabled: true,
    levelDb: METER_IDLE_DB,
    open: false,
    gainDb: 0,
    at: 0,
  };

  function fresh(): NoiseChainFreshStats {
    return { reductionDb: 0, overs: 0, nan: 0, errors: 0, last: 0 };
  }

  /** Whether the limiter kill switch is off for this browser */
  function enabled(): boolean {
    try {
      return storage.getItem(LIMITER_KEY) !== "off";
    } catch {
      return true;
    }
  }

  /** Whether the gate kill switch is off for this browser */
  function gateEnabled(): boolean {
    try {
      return storage.getItem(GATE_KEY) !== "off";
    } catch {
      return true;
    }
  }

  /** Register the limiter module in a context; one load per context */
  function load(ctx: NoiseChainAudioContext | null): Promise<boolean> {
    if (!ctx || !enabled()) return Promise.resolve(false);
    const target: NoiseChainAudioContext = ctx;
    let p = loads.get(target);
    if (!p) {
      p = ctx.audioWorklet.addModule(limiterUrl).then(
        () => {
          ready.add(target);
          return true;
        },
        (e) => {
          log.warn(
            "stoat-chain: limiter module did not load, keeping the old chain",
            e,
          );
          return false;
        },
      );
      loads.set(target, p);
    }
    return p;
  }

  /** Register the gate module in a context; one load per context */
  function loadGate(ctx: NoiseChainAudioContext | null): Promise<boolean> {
    if (!ctx || !gateEnabled()) return Promise.resolve(false);
    const target: NoiseChainAudioContext = ctx;
    let p = gateLoads.get(target);
    if (!p) {
      p = ctx.audioWorklet.addModule(gateUrl).then(
        () => {
          gateReady.add(target);
          return true;
        },
        (e) => {
          log.warn(
            "stoat-chain: gate module did not load, wiring without it",
            e,
          );
          gateDown.add(target);
          return false;
        },
      );
      gateLoads.set(target, p);
    }
    return p;
  }

  /**
   * kind "send": mic path, 1 channel. kind "playback": output follows the input
   * (stereo stays stereo)
   */
  function makeLimiter(
    ctx: NoiseChainAudioContext,
    kind: "send" | "playback",
    onDead?: () => void,
  ): NoiseChainWorkletNode {
    const st = stats[kind];
    const node = createWorkletNode(
      ctx,
      "stoat-limiter",
      kind === "send"
        ? {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: "explicit",
            outputChannelCount: [1],
            processorOptions: OPTS.send,
          }
        : {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            processorOptions: OPTS.playback,
          },
    );
    node.port.onmessage = (e) => {
      const d = e.data;
      if (!d || d.type !== "stoat-limiter") return;
      st.last = now();
      st.reductionDb = Math.min(0, num(d.reductionDb)); // deepest reduction in the last ~100 ms
      st.overs = Math.max(st.overs, num(d.overs)); // must stay 0
      st.nan = Math.max(st.nan, num(d.nan)); // non-finite samples replaced by silence
    };
    // a processor that throws outputs silence: route around it instead of muting
    node.onprocessorerror = () => {
      st.errors++;
      log.error("stoat-chain: limiter crashed, bypassing it", st.errors);
      try {
        onDead?.();
      } catch {
        /* a bad bypass must not stop the counter */
      }
    };
    return node;
  }

  /** The gate node, with the meta block `apply()` and `status()` read */
  function makeGate(
    ctx: NoiseChainAudioContext,
    onDead?: () => void,
  ): NoiseChainWorkletNode {
    const node = createWorkletNode(ctx, "stoat-gate", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
    });
    node.__stoatGateMeta = {
      kind: "call",
      state: "LOADING",
      thresholdDb: THRESHOLD_DEFAULT_DB,
      enabled: true,
      ptt: false,
      levelDb: METER_IDLE_DB,
      open: false,
      gainDb: 0,
      nan: 0,
      at: now(),
      upstream: null,
    };
    registry.add(node);
    node.port.onmessage = (e) => {
      const d = e.data;
      if (!d || d.type !== "stoat-gate") return;
      const meta = node.__stoatGateMeta;
      if (meta) {
        meta.levelDb = num(d.levelDb);
        meta.open = bool(d.open);
        meta.gainDb = num(d.gainDb);
        meta.nan = num(d.nan);
        meta.at = now();
      }
      gateLast = now();
      if (meta && meta.kind === "call") {
        callAt = meta.at;
        publish("call", meta);
      } else if (
        meta &&
        meta.kind === "preview" &&
        now() - callAt > PREVIEW_CALL_WINDOW_MS
      )
        publish("preview", meta);
    };
    // a processor that throws outputs silence: route around it instead of muting
    node.onprocessorerror = () => {
      gateErrors++;
      log.error("stoat-chain: gate crashed, bypassing it", gateErrors);
      try {
        onDead?.();
      } catch {
        /* a bad bypass must not stop the counter */
      }
    };
    return node;
  }

  /** Copy a gate's meta onto the meter */
  function publish(
    source: NoiseChainMeterSource,
    meta: NoiseChainGateMeta,
  ): void {
    meter.source = source;
    meter.enabled = meta.enabled !== false;
    meter.levelDb = num(meta.levelDb);
    meter.open = bool(meta.open);
    meter.gainDb = num(meta.gainDb);
    meter.at = meta.at;
  }

  /** Stop a node: cut its edges and tell its processor */
  function stop(node: NoiseChainWorkletNode): void {
    try {
      node.disconnect();
    } catch {
      /* a dead node still gets the stop message */
    }
    try {
      node.port.postMessage({ type: "stop" });
    } catch {
      /* a dead port still unwinds */
    }
  }

  /** Stop a gate node: mark it, drop it from the registry, then stop it */
  function stopNode(node: NoiseChainWorkletNode): void {
    const meta = node.__stoatGateMeta;
    if (meta) {
      meta.state = "STOPPED";
      meta.at = now();
    }
    registry.delete(node);
    stop(node);
  }

  /**
   * The voice store (`window.__stoatVoiceStore`) or its raw settings object
   * (`window.__stoatVoiceSettings`): either shape, read the same way
   */
  function settingsOf(store?: unknown): Record<string, unknown> {
    const g = globals();
    const s: unknown =
      store ?? g.__stoatVoiceStore ?? g.__stoatVoiceSettings ?? null;
    let d: unknown = null;
    try {
      d =
        s && typeof (s as { get?: unknown }).get === "function"
          ? (s as NoiseChainVoiceStore).get()
          : null;
    } catch {
      /* a store that throws reads as its raw shape */
    }
    if (!d && s && typeof s === "object") d = s;
    return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  }

  /**
   * Push {thresholdDb, enabled, ptt} to every live gate node and update its meta.
   * Called when a gate is wired and by the store setters / Settings card.
   */
  function apply(store?: unknown): NoiseChainGateConfig {
    const d = settingsOf(store);
    const raw = asNumber(d.inputSensitivityDb);
    const th = Number.isFinite(raw)
      ? Math.max(THRESHOLD_MIN_DB, Math.min(THRESHOLD_MAX_DB, raw))
      : THRESHOLD_DEFAULT_DB;
    const en = th > THRESHOLD_MIN_DB; // -80 dB: off (exact unity, meter stays live)
    const ptt = d.inputMode === "push_to_talk";
    const up = typeof d.noiseSupression === "string" ? d.noiseSupression : null;
    for (const node of registry) {
      const meta = node.__stoatGateMeta;
      if (meta) {
        meta.thresholdDb = th;
        meta.enabled = en;
        meta.ptt = ptt;
        meta.upstream = up;
        meta.state = en ? "LIVE" : "OFF";
      }
      try {
        node.port.postMessage({
          type: "stoat-gate-config",
          thresholdDb: th,
          enabled: en,
          ptt,
        });
      } catch {
        /* a dead port keeps its meta */
      }
    }
    return { thresholdDb: th, enabled: en, ptt };
  }

  /** Every live gate node's meta, as the gate status reports it */
  function status(): NoiseChainGateNodeStatus[] {
    return [...registry].map((node) => {
      const m = node.__stoatGateMeta;
      return {
        active: true,
        state: m?.state,
        thresholdDb: m?.thresholdDb,
        enabled: m?.enabled,
        ptt: m?.ptt,
        levelDb: m?.levelDb,
        open: m?.open,
        gainDb: m?.gainDb,
        nan: m?.nan,
      };
    });
  }

  /** How long ago a stamp happened, null when it never did */
  const ago = (t: number): number | null => (t ? now() - t : null);

  /** The whole status object the diagnostics panel reads */
  function chainStatus(): NoiseChainStatus {
    return {
      enabled: enabled(),
      send: { ...stats.send, lastReportAgoMs: ago(stats.send.last) },
      playback: {
        ...stats.playback,
        lastReportAgoMs: ago(stats.playback.last),
      },
      gate: {
        enabled: gateEnabled(),
        nodes: registry.size,
        errors: gateErrors,
        lastReportAgoMs: ago(gateLast),
      },
    };
  }

  /**
   * Called (in a finally) after the client's own `updateNoiseSuppression(ctx)`
   * ran, whether it succeeded or threw. Only rewires; never creates filter nodes.
   */
  function after(
    p: NoiseChainProcessor | null | undefined,
    ctx: NoiseChainAudioContext | null | undefined,
  ): void {
    if (
      !p ||
      !p.gainNode ||
      !p.destinationNode ||
      !ctx ||
      p.audioContext !== ctx
    )
      return;
    if (preview) stopPreview(); // a call connected: release the Settings preview
    const limOn = enabled();
    const gateOn = gateEnabled();
    if (!limOn && !gateOn) {
      stats.send.active = false;
      return; // legacy chain untouched
    }
    let pending = false;
    if (limOn && !ready.has(ctx)) {
      pending = true;
      void load(ctx).then((ok) => {
        if (ok) after(p, ctx);
      });
    }
    if (gateOn && !gateReady.has(ctx) && !gateDown.has(ctx)) {
      pending = true;
      void loadGate(ctx).then(() => after(p, ctx));
    }
    if (pending) return;
    const gain = p.gainNode;
    const dest = p.destinationNode;
    const ns = p.noiseSuppressionNode;
    const comp = p.compressorNode;
    const exit = ns || p.sourceNode || null; // the node leaving the filter / the source
    const filtered = !!ns;
    const trim = p.__stoatTrim;
    const gDown = limOn ? gain : filtered && comp ? comp : gain;
    let nsDetached = false;
    try {
      let lim = p.__stoatLimiter ?? null;
      if (limOn) {
        const old = lim;
        if (!old || old.context !== ctx || p.__stoatLimiterDest !== dest) {
          lim = makeLimiter(ctx, "send", () => {
            try {
              gain.disconnect();
            } catch {
              /* the gain may already be gone */
            }
            try {
              gain.connect(dest);
            } catch {
              /* the track may already be gone */
            }
            stats.send.active = false;
            stats.send.fallback = "limiter crashed";
          });
          lim.connect(dest); // the limiter is the last node before the destination
          p.__stoatLimiter = lim;
          p.__stoatLimiterDest = dest;
          if (old) stop(old);
        }
      } else if (lim) {
        stop(lim);
        p.__stoatLimiter = null;
        p.__stoatLimiterDest = null;
      }
      // 1. Input Volume -> limiter (or straight to the track) -> track
      gain.disconnect();
      gain.connect(limOn && lim ? lim : dest);
      // Legacy edges: with the limiter off the compressor (and its -2 dB trim)
      // sit between the gate's downstage and Input Volume; with it on the gate
      // feeds the limiter directly, so the comp/trim edges are cut.
      if (limOn) {
        if (comp) comp.disconnect();
        if (trim) trim.disconnect();
      } else if (comp) {
        comp.disconnect();
        comp.connect(trim || gain);
        if (trim) {
          trim.disconnect();
          trim.connect(gain);
        }
      }
      // 2. exit -> GATE -> downstage (gate regardless of the limiter)
      const gateNode = p.__stoatGate ?? null;
      const gateWired =
        gateEnabled() &&
        !!exit &&
        (gateReady.has(ctx) || (gateNode && gateNode.context === ctx));
      if (gateWired && exit) {
        const old = gateNode;
        const next: NoiseChainWorkletNode =
          old && old.context === ctx && p.__stoatGateDest === dest
            ? old
            : makeGate(ctx, () => {
                try {
                  exit.disconnect();
                } catch {
                  /* the source may already be gone */
                }
                try {
                  exit.connect(gDown);
                } catch {
                  /* the downstage may already be gone */
                }
                try {
                  next.disconnect();
                } catch {
                  /* the gate may already be gone */
                }
                const meta = next.__stoatGateMeta;
                if (meta) {
                  meta.state = "BYPASSED";
                  meta.at = now();
                }
              });
        p.__stoatGate = next;
        p.__stoatGateDest = dest;
        if (old && old !== next) stopNode(old);
        next.disconnect();
        next.connect(gDown);
        exit.disconnect();
        exit.connect(next);
        apply();
      } else {
        // gate off: stop the old node, exit straight to downstage
        if (p.__stoatGate) {
          stopNode(p.__stoatGate);
          p.__stoatGate = null;
          p.__stoatGateDest = null;
        }
        if (exit) {
          exit.disconnect();
          nsDetached = true;
          exit.connect(gDown);
          nsDetached = false;
        }
      }
      stats.send.active = true;
      stats.send.fallback = null;
    } catch (e) {
      log.warn("stoat-chain: chain not wired, mic goes out without it", e);
      try {
        gain.disconnect();
      } catch {
        /* the gain may already be gone */
      }
      try {
        gain.connect(dest);
      } catch {
        /* the track may already be gone */
      }
      if (nsDetached) {
        try {
          exit?.connect(p.__stoatGate || gain);
        } catch {
          /* the source may already be gone */
        }
      }
      stats.send.active = false;
      stats.send.fallback = String((e as { message?: unknown })?.message || e);
    }
  }

  /**
   * Boosted playback (volume > 100%): replaces `gain.connect(ctx.destination)`
   */
  function attach(
    ctx: NoiseChainAudioContext | null,
    gain: NoiseChainAudioNode,
  ): void {
    if (!ctx) return;
    gain.connect(ctx.destination); // sound starts now; the limiter is swapped in once its module is up
    if (!enabled()) return;
    void load(ctx).then((ok) => {
      if (!ok || ctx.state === "closed") return;
      try {
        const lim = makeLimiter(ctx, "playback", () => {
          try {
            gain.disconnect();
          } catch {
            /* the gain may already be gone */
          }
          try {
            gain.connect(ctx.destination);
          } catch {
            /* the speakers may already be gone */
          }
        });
        lim.connect(ctx.destination);
        gain.disconnect();
        gain.connect(lim);
        stats.playback.inserted++;
      } catch (e) {
        log.warn("stoat-chain: playback limiter not inserted", e);
        try {
          gain.disconnect();
        } catch {
          /* the gain may already be gone */
        }
        try {
          gain.connect(ctx.destination);
        } catch {
          /* the speakers may already be gone */
        }
      }
    });
  }

  /** Unwind one preview: its track, its nodes, its context */
  function cleanupPreview(pv: NoiseChainPreview): void {
    try {
      pv.track?.stop();
    } catch {
      /* a dead track still unwinds the rest */
    }
    try {
      pv.source?.disconnect();
    } catch {
      /* the source may already be gone */
    }
    try {
      pv.filter?.disconnect();
    } catch {
      /* the filter may already be gone */
    }
    try {
      pv.rnnoise?.port.postMessage({ message: "DESTROY" });
    } catch {
      /* a dead port still unwinds */
    }
    try {
      pv.dfn?.port.postMessage({ type: "stoat-stop" });
    } catch {
      /* a dead port still unwinds */
    }
    try {
      if (pv.gate) stopNode(pv.gate);
    } catch {
      /* a dead gate still unwinds */
    }
    try {
      pv.sink?.disconnect();
    } catch {
      /* the sink may already be gone */
    }
    try {
      if (pv.ctx) void pv.ctx.close();
    } catch {
      /* a closed context still unwinds */
    }
  }

  /** Stop the preview and unwind it */
  function stopPreview(): void {
    const pv = preview;
    preview = null;
    if (pv) cleanupPreview(pv);
  }

  /**
   * A private mic preview for the Settings card: `getUserMedia` mirroring the call
   * constraints -> [HPF -> RNNoise|DFN] -> GATE -> GainNode(0) -> destination
   * (never audible)
   */
  async function startPreview(): Promise<void> {
    if (preview || previewStarting) return;
    previewStarting = true;
    const d = settingsOf();
    const rawDev = d.preferredAudioInputDevice;
    const dev = typeof rawDev === "string" && rawDev ? rawDev : undefined;
    const mode =
      typeof d.noiseSupression === "string" ? d.noiseSupression : "browser";
    const echo = d.echoCancellation !== false;
    const agc = d.autoGainControl !== false;
    const sig = [dev || "", echo, agc, mode].join("|");
    const constraints: NoiseChainMediaConstraints = {
      audio: {
        echoCancellation: echo,
        autoGainControl: agc,
        noiseSuppression: mode === "browser",
        voiceIsolation: mode === "browser",
      },
    };
    if (dev) constraints.audio.deviceId = dev;
    const pv: NoiseChainPreview = {
      ctx: null,
      track: null,
      source: null,
      filter: null,
      rnnoise: null,
      dfn: null,
      gate: null,
      sink: null,
      kind: "preview",
      error: null,
      snapshot: sig,
    };
    preview = pv;
    let tail: NoiseChainAudioNode | null = null;
    try {
      const devices = readMediaDevices();
      if (!devices) throw new Error("preview: no media devices");
      const stream = await devices.getUserMedia(constraints);
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error("preview: no audio track");
      pv.track = track;
      if (preview !== pv) {
        cleanupPreview(pv);
        return; // a call connected mid-start
      }
      const ctx = createAudioContext({ sampleRate: PREVIEW_SAMPLE_RATE });
      pv.ctx = ctx;
      try {
        await ctx.resume();
      } catch {
        /* a suspended context resumes when the card opens it */
      }
      // the preview context is private and never passes through loadGate(), which
      // short-circuits on the kill switch: register the worklet here or makeGate()
      // below cannot construct it
      await ctx.audioWorklet.addModule(gateUrl);
      const source = ctx.createMediaStreamSource(mediaStream([track]));
      pv.source = source;
      tail = source;
      if (mode === "enhanced" || mode === "dfn") {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = PREVIEW_HPF_HZ;
        hp.Q.value = PREVIEW_HPF_Q;
        source.connect(hp);
        tail = hp;
        if (mode === "enhanced") {
          try {
            await ctx.audioWorklet.addModule(rnnoiseWorkletUrl);
            let mod = readNoise()?.module ?? null;
            if (!mod) {
              try {
                const buf = await (await fetchFn(rnnoiseWasmUrl)).arrayBuffer();
                mod = await compile(buf);
              } catch {
                /* RNNoise unavailable: the module stays null */
              }
            }
            const rn = createWorkletNode(ctx, "RNNoiseWorklet", {
              processorOptions: { rnnoiseModule: mod },
              numberOfInputs: 1,
              numberOfOutputs: 1,
            });
            hp.connect(rn);
            tail = rn;
            pv.rnnoise = rn;
          } catch {
            /* RNNoise unavailable: highpass only */
          }
        } else {
          try {
            const view = readNoise();
            const prepared = view
              ? await view.prepare(ctx, true).catch(() => null)
              : null;
            const dfn = prepared || (view ? view.create(ctx) : null);
            if (dfn) {
              hp.connect(dfn);
              tail = dfn;
              pv.dfn = dfn;
            }
          } catch {
            /* DFN unavailable: highpass only */
          }
        }
      }
      if (preview !== pv) {
        cleanupPreview(pv);
        return; // a call connected mid-start
      }
      const sinkNode = ctx.createGain();
      sinkNode.gain.value = 0; // never audible
      sinkNode.connect(ctx.destination);
      pv.sink = sinkNode;
      const tailNode = tail;
      let gateNode: NoiseChainWorkletNode | null = null;
      gateNode = makeGate(ctx, () => {
        try {
          tailNode.disconnect();
        } catch {
          /* the tail may already be gone */
        }
        try {
          tailNode.connect(sinkNode);
        } catch {
          /* the sink may already be gone */
        }
        try {
          gateNode?.disconnect();
        } catch {
          /* the gate may already be gone */
        }
        const meta = gateNode?.__stoatGateMeta;
        if (meta) {
          meta.state = "BYPASSED";
          meta.at = now();
        }
      });
      const meta = gateNode.__stoatGateMeta;
      if (meta) meta.kind = "preview";
      tailNode.connect(gateNode);
      gateNode.connect(sinkNode);
      pv.filter = tailNode;
      pv.gate = gateNode;
      apply();
    } catch (e) {
      pv.error = String((e as { message?: unknown })?.message || e);
      cleanupPreview(pv); // the card shows the error; a sig change retries
    } finally {
      previewStarting = false;
    }
  }

  return {
    load,
    loadGate,
    after,
    attach,
    enabled,
    gateEnabled,
    apply,
    status,
    get meter() {
      return meter;
    },
    get registry() {
      return registry;
    },
    preview: () => preview,
    startPreview,
    stopPreview,
    stopNode,
    chainStatus,
    dispose: stopPreview,
  };
}
