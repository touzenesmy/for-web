/**
 * Noise engine, ported from the patch-web `patch-noise.js` bundle patch: the
 * `patch: stoat-noise` HELPER that was appended to the bundle. It kept one
 * DeepFilterNet `AudioContext` for the page, loaded the worklet module per
 * context, compiled the gzip'd wasm once, waited for each node's constructor to
 * greet, published `window.__stoatNoise`, and precompiled RNNoise at launch so
 * the first join did not pay the compile on the audio thread.
 *
 * The patch ran once against one page and reached for globals directly; this
 * ports the body verbatim and lifts every browser-facing read into an injected
 * dep:
 *   - `globals()` replaces `window.__stoatNoiseCtx`, `__stoatNoiseReadyAt`,
 *     `__stoatVoiceCtx` and `__stoatRtc`, resolved fresh per access
 *   - `fetch` wraps the global `fetch` into the `NoiseResponse` the two wasm
 *     loads read (`ok`, `status`, `arrayBuffer`)
 *   - `compile` replaces `WebAssembly.compile` for both the DeepFilterNet bytes
 *     and the RNNoise bytes
 *   - `streams` replaces the gzip inflate plumbing: `stream()` for the `Blob`
 *     side, `gzip()` for the `DecompressionStream` (null when the environment has
 *     none, which is the patch's "gzip body but no DecompressionStream" throw),
 *     and `drain()` for the `Response` read-back
 *   - `createAudioContext` replaces the `new AudioContext({ sampleRate: 48000,
 *     latencyHint: "interactive" })` in `ctxFor`
 *   - `createWorkletNode` replaces the `new AudioWorkletNode(ctx, ...)` in
 *     `makeNode`
 *   - `timers` replaces the `setTimeout`/`setInterval`/`clearTimeout` calls in
 *     `makeNodeWhenReady`, `whenConstructed` and `armSuspend`
 *   - `now` replaces `Date.now()` for the `__stoatNoiseReadyAt` stamps
 *   - `console` replaces the two `stoat-nc` log lines
 *
 * Deviations from the patch:
 *   - one instance owns one chain: `loaded`, `live`, `builds`, `constructed` and
 *     `noiseCtx` live on the engine, so a second engine is a second chain
 *   - `inflate` reaches the streams through `NoiseStreams`; `NoiseStream` is a
 *     marker interface and only the head of a pipe carries `pipeThrough`
 *   - the HELPER precompiled RNNoise at module scope; this exposes
 *     `precompileRnnoise()` and `stoatNoise.ts` calls it at install
 *   - `audioStats()`, `armSuspend()`, `precompileRnnoise()` and `dispose()` are
 *     engine members; the patch only published the first two on `window`
 *   - `dispose()` clears the idle timer, which the patch left armed
 *
 * The three URLs stay baked in, as in the patch: `public/audio/*`, served at
 * `/audio/...`.
 */

/** The DeepFilterNet worklet module, as the context loads it */
const WORKLET = "/audio/deepfilter-worklet.js";

/** The gzipped DeepFilterNet wasm, served with `Content-Encoding: gzip` */
const WASM = "/audio/deepfilter.wasm.gz";

/** The RNNoise wasm, precompiled at launch */
const RNNOISE = "/audio/rnnoise.wasm";

/** The worklet processor name the context registers */
const PROCESSOR = "deepfilternet-processor";

/** The noise chain's context sample rate; the mic contexts vary */
const SAMPLE_RATE = 48000;

/** Gzip magic bytes, `1f 8b`, to tell an inflated body from a raw gzip */
const GZIP_FIRST = 0x1f;
const GZIP_SECOND = 0x8b;

/** How long `makeNodeWhenReady` waits between constructions, ms */
const BUILD_RETRY_MS = 50;

/** How long `whenConstructed` waits for the greeting, ms */
const CONSTRUCT_TIMEOUT_MS = 8000;

/** How often `whenConstructed` re-checks the context for closure, ms */
const CONSTRUCT_WATCH_MS = 100;

/** How long after a node is built the ping pokes it, ms */
const PING_MS = 30;

/** How quiet the session must be before the context suspends, ms */
const IDLE_SUSPEND_MS = 3000;

/** A timer handle, whatever the environment types it as */
export type NoiseTimerHandle = ReturnType<typeof setTimeout>;

/** The timers the engine arms */
export interface NoiseTimers {
  timeout(fn: () => void, ms: number): NoiseTimerHandle;
  interval(fn: () => void, ms: number): NoiseTimerHandle;
  clearTimeout(handle: NoiseTimerHandle): void;
  clearInterval(handle: NoiseTimerHandle): void;
}

/** A stream in the inflate pipe; only its head can be piped through */
export interface NoiseStream {
  pipeThrough?(next: NoiseStream): NoiseStream;
}

/** The stream plumbing the gzip path needs */
export interface NoiseStreams {
  /** The bytes as a readable stream, from `Blob.stream()` */
  stream(bytes: ArrayBuffer): NoiseStream;
  /** The gzip transform, or null when the environment has none */
  gzip(): NoiseStream | null;
  /** Read a stream back to bytes, from `Response.arrayBuffer()` */
  drain(stream: NoiseStream): Promise<ArrayBuffer>;
}

/** A compiled wasm module, as far as the engine holds it */
export type NoiseWasmModule = object;

/** One response the engine reads */
export interface NoiseResponse {
  status: number;
  ok: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The fetch the engine calls; wraps the global fetch by default */
export type NoiseFetch = (url: string) => Promise<NoiseResponse>;

/** A message the worklet sends back on its port */
export interface NoiseMessageEvent {
  data?: {
    type?: string;
    event?: string;
    ok?: boolean;
    error?: unknown;
  };
}

/** A worklet node's port, as far as the engine uses it */
export interface NoisePort {
  addEventListener(
    type: string,
    listener: (e: NoiseMessageEvent) => void,
  ): void;
  removeEventListener(
    type: string,
    listener: (e: NoiseMessageEvent) => void,
  ): void;
  start(): void;
  postMessage(message: unknown): void;
}

/** An audio context, as far as the engine uses it */
export interface NoiseAudioContext {
  state: string;
  resume(): Promise<unknown>;
  suspend(): Promise<unknown>;
  audioWorklet: { addModule(url: string): Promise<unknown> };
}

/** A worklet node, as far as the engine uses it */
export interface NoiseWorkletNode {
  port: NoisePort;
}

/** The options the engine passes when it builds a node */
export interface NoiseWorkletOptions {
  numberOfInputs: number;
  numberOfOutputs: number;
  channelCount: number;
  processorOptions: {
    wasmModule: NoiseWasmModule | null;
    attenuationLimit: number;
  };
}

/** The node constructor the engine calls */
export type NoiseWorkletNodeFactory = (
  ctx: NoiseAudioContext | null,
  name: string,
  options: NoiseWorkletOptions,
) => NoiseWorkletNode;

/** The context constructor the engine calls */
export type NoiseAudioContextFactory = (options: {
  sampleRate: number;
  latencyHint: "interactive";
}) => NoiseAudioContext;

/** The wasm compiler the engine calls */
export type NoiseCompile = (bytes: ArrayBuffer) => Promise<NoiseWasmModule>;

/** The voice context the underrun counters read */
export interface NoiseVoiceContext {
  state: string;
  sampleRate: number;
  baseLatency: number;
  playbackStats?: {
    underrunEvents?: number | undefined;
    underrunDuration?: number | undefined;
  };
}

/** The rtc view the idle suspend reads */
export interface NoiseRtcView {
  channel?: () => unknown;
}

/** The globals the engine reads and writes, resolved fresh per access */
export interface NoiseGlobals {
  __stoatNoiseCtx?: NoiseAudioContext | null;
  __stoatNoiseReadyAt?: number;
  __stoatVoiceCtx?: NoiseVoiceContext | null;
  __stoatRtc?: NoiseRtcView | null;
}

/** The underrun counters for the audio graph */
export interface NoiseAudioStats {
  state: string;
  sampleRate: number;
  baseLatency: number;
  underrunEvents: number | undefined;
  underrunDuration: number | undefined;
}

/** The console lines the engine writes */
export interface NoiseConsole {
  warn(message: string, detail?: unknown): void;
  log(message: string): void;
}

/** Everything a test can hand the engine */
export interface NoiseEngineDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => NoiseGlobals;
  /** Fetch the wasm; the global `fetch` by default */
  fetch?: NoiseFetch;
  /** Compile the bytes; `WebAssembly.compile` by default */
  compile?: NoiseCompile;
  /** The gzip plumbing; `Blob`/`DecompressionStream`/`Response` by default */
  streams?: NoiseStreams;
  /** Construct the noise context; `new AudioContext(...)` by default */
  createAudioContext?: NoiseAudioContextFactory;
  /** Construct a worklet node; `new AudioWorkletNode(...)` by default */
  createWorkletNode?: NoiseWorkletNodeFactory;
  /** The timers to arm; the real ones by default */
  timers?: NoiseTimers;
  /** Stamp `__stoatNoiseReadyAt`; `Date.now` by default */
  now?: () => number;
  /** Write the `stoat-nc` lines; the real console by default */
  console?: NoiseConsole;
}

/** The engine the installer publishes as `window.__stoatNoise` */
export interface NoiseEngine {
  /** Load the worklet, compile the wasm once, build and greet one node */
  prepare(
    ctx: NoiseAudioContext | null,
    want: boolean,
  ): Promise<NoiseWorkletNode | null>;
  /** Prepare in the background and call back once the node is live */
  prefetch(
    ctx: NoiseAudioContext | null,
    want: boolean,
    callback?: () => void,
  ): void;
  /** True while a `prepare()` is in flight */
  pending(): boolean;
  /** The node for a context, building one when it is not there yet */
  create(ctx: NoiseAudioContext | null): NoiseWorkletNode;
  /** The noise context, resuming or rebuilding it */
  ctx(): NoiseAudioContext | null;
  /** Whether a node's constructor finished */
  isReady(node: unknown): boolean;
  /** Whether the node for a context is constructed */
  isReadyFor(ctx: NoiseAudioContext | null): boolean;
  /** The precompiled RNNoise module, or null until it lands */
  readonly module: NoiseWasmModule | null;
  /** The underrun counters for the voice context */
  audioStats(): NoiseAudioStats | null;
  /** Suspend the noise context once the session goes quiet */
  armSuspend(): void;
  /** Compile the RNNoise bytes on the page */
  precompileRnnoise(): void;
  /** Unwind: the idle timer */
  dispose(): void;
}

/** The timers, the real ones */
const defaultTimers: NoiseTimers = {
  timeout: (fn, ms) => setTimeout(fn, ms),
  interval: (fn, ms) => setInterval(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
  clearInterval: (handle) => clearInterval(handle),
};

/** The fetch, the global one */
const defaultFetch: NoiseFetch = (url) => fetch(url);

/** The compiler, `WebAssembly.compile` */
const defaultCompile: NoiseCompile = (bytes) => WebAssembly.compile(bytes);

/** The streams, `Blob`/`DecompressionStream`/`Response` */
const defaultStreams: NoiseStreams = {
  stream: (bytes) => new Blob([bytes]).stream() as unknown as NoiseStream,
  gzip: () =>
    typeof DecompressionStream === "function"
      ? (new DecompressionStream("gzip") as unknown as NoiseStream)
      : null,
  drain: (stream) => new Response(stream as unknown as BodyInit).arrayBuffer(),
};

/** The context constructor, `new AudioContext(...)` */
const defaultCreateAudioContext: NoiseAudioContextFactory = (options) =>
  new AudioContext(options);

/** The node constructor, `new AudioWorkletNode(...)` */
const defaultCreateWorkletNode: NoiseWorkletNodeFactory = (
  ctx,
  name,
  options,
) =>
  new AudioWorkletNode(
    ctx as unknown as AudioContext,
    name,
    options as AudioWorkletNodeOptions,
  ) as unknown as NoiseWorkletNode;

/** The stamp, `Date.now()` */
const defaultNow = (): number => Date.now();

/** The console lines, the real console */
const defaultConsole: NoiseConsole = {
  warn: (message, detail) => console.warn(message, detail),
  log: (message) => console.log(message),
};

/** The window view, empty off the browser */
const defaultGlobals = (): NoiseGlobals =>
  typeof window === "undefined" ? {} : (window as unknown as NoiseGlobals);

/** The DeepFilterNet chain, one context and one node per context */
export function createNoiseEngine(deps?: NoiseEngineDeps): NoiseEngine {
  const globals = deps?.globals ?? defaultGlobals;
  const fetchFn = deps?.fetch ?? defaultFetch;
  const compile = deps?.compile ?? defaultCompile;
  const streams = deps?.streams ?? defaultStreams;
  const createAudioContext =
    deps?.createAudioContext ?? defaultCreateAudioContext;
  const createWorkletNode = deps?.createWorkletNode ?? defaultCreateWorkletNode;
  const timers = deps?.timers ?? defaultTimers;
  const now = deps?.now ?? defaultNow;
  const log = deps?.console ?? defaultConsole;

  const loaded = new WeakSet<NoiseAudioContext>();
  const live = new WeakMap<NoiseAudioContext, NoiseWorkletNode>();
  const builds = new WeakMap<NoiseAudioContext, Promise<NoiseWorkletNode>>();
  const constructed = new WeakSet<NoiseWorkletNode>();
  let noiseCtx: NoiseAudioContext | null = null;
  let compiled: NoiseWasmModule | null = null;
  let compiling: Promise<void> | null = null;
  let inFlight = 0;
  let rnnoiseModule: NoiseWasmModule | null = null;
  let idleTimer: NoiseTimerHandle | 0 = 0;

  /** One context for the whole chain; a build in a second one drops the mic's echo cancellation */
  function ctxFor(): NoiseAudioContext | null {
    try {
      if (noiseCtx && noiseCtx.state !== "closed") {
        if (noiseCtx.state === "suspended")
          void noiseCtx.resume().catch(() => undefined);
        return noiseCtx;
      }
      noiseCtx = createAudioContext({
        sampleRate: SAMPLE_RATE,
        latencyHint: "interactive",
      });
      globals().__stoatNoiseCtx = noiseCtx;
      return noiseCtx;
    } catch {
      return null;
    }
  }

  /** Inflate a gzip body, or hand back the bytes the server already inflated */
  async function inflate(buf: ArrayBuffer): Promise<ArrayBuffer> {
    const head = new Uint8Array(buf.slice(0, 2));
    if (head[0] !== GZIP_FIRST || head[1] !== GZIP_SECOND) return buf;
    const gzip = streams.gzip();
    if (!gzip) throw new Error("gzip body but no DecompressionStream");
    const source = streams.stream(buf);
    const chain = source.pipeThrough ? source.pipeThrough(gzip) : source;
    return await streams.drain(chain);
  }

  /** Build the DFN node; the wasm module travels with it */
  const makeNode = (ctx: NoiseAudioContext | null): NoiseWorkletNode =>
    createWorkletNode(ctx, PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      processorOptions: {
        wasmModule: compiled,
        attenuationLimit: 100,
      },
    });

  /** Right after the first `addModule()`, the worklet scope may not be up yet */
  async function makeNodeWhenReady(
    ctx: NoiseAudioContext | null,
  ): Promise<NoiseWorkletNode> {
    for (let i = 0; i < 40; i++) {
      if (ctx && ctx.state === "closed") throw new Error("context closed");
      try {
        return makeNode(ctx);
      } catch (e) {
        if (i === 39) throw e;
        await new Promise((resolve) => {
          timers.timeout(() => resolve(undefined), BUILD_RETRY_MS);
        });
      }
    }
    // unreachable: every iteration either returns, throws, or sleeps
    throw new Error("context closed");
  }

  /** The node object exists immediately; its constructor greets minutes later */
  function whenConstructed(
    node: NoiseWorkletNode,
    ctx: NoiseAudioContext | null,
    ms: number,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        try {
          node.port.removeEventListener("message", onMsg);
        } catch {
          /* a dead port still clears the watch */
        }
        timers.clearInterval(watch);
        resolve(ok);
      };
      const onMsg = (e: NoiseMessageEvent): void => {
        const d = e.data || {};
        if (d.type === "stoat-nc" && d.event === "constructed")
          finish(d.ok !== false);
      };
      // a call that ends while the model loads must not hold pending() for
      // seconds: its context is closed, nothing can be built there any more
      const watch = timers.interval(() => {
        if (!ctx || ctx.state === "closed") finish(false);
      }, CONSTRUCT_WATCH_MS);
      try {
        node.port.addEventListener("message", onMsg);
        node.port.start();
      } catch {
        /* the greeting may never arrive; the timeout ends the wait */
      }
      timers.timeout(() => {
        try {
          node.port.postMessage({ type: "stoat-ping" });
        } catch {
          /* the poke is best effort */
        }
      }, PING_MS);
      timers.timeout(() => finish(false), ms || CONSTRUCT_TIMEOUT_MS);
    });
  }

  /** One processor per context: a discarded node never stops by itself */
  function adopt(node: NoiseWorkletNode): NoiseWorkletNode {
    try {
      node.port.addEventListener("message", (e) => {
        const d = e.data || {};
        if (d.type === "stoat-nc" && d.event === "init-failed") {
          globals().__stoatNoiseReadyAt = now();
          log.warn(
            "stoat-nc: DeepFilterNet init failed, keeping unfiltered audio",
            d.error,
          );
        }
      });
    } catch {
      /* a port that cannot listen is still a usable node */
    }
    return node;
  }

  async function prepare(
    ctx: NoiseAudioContext | null,
    want: boolean,
  ): Promise<NoiseWorkletNode | null> {
    if (!want || !ctx) return null;
    // already built for this context: return at once, so a warm join does not
    // look like a load and the gate does not settle for nothing
    const ready = live.get(ctx);
    if (ready && constructed.has(ready)) return ready;
    inFlight++;
    try {
      if (!loaded.has(ctx)) {
        await ctx.audioWorklet.addModule(WORKLET);
        loaded.add(ctx);
      }
      if (ctx.state === "closed") return null;
      if (!compiled) {
        compiling =
          compiling ??
          (async (): Promise<void> => {
            const res = await fetchFn(WASM);
            if (!res.ok) throw new Error("deepfilter wasm: HTTP " + res.status);
            compiled = await compile(await inflate(await res.arrayBuffer()));
          })();
        try {
          await compiling;
        } finally {
          compiling = null;
        }
      }
      let node = live.get(ctx);
      if (!node) {
        // two callers can arrive together (a rebuild and a restart): share one
        // build instead of leaking a node
        let build = builds.get(ctx);
        if (!build) {
          build = makeNodeWhenReady(ctx)
            .then((n) => {
              const a = adopt(n);
              live.set(ctx, a);
              return a;
            })
            .finally(() => builds.delete(ctx));
          builds.set(ctx, build);
        }
        node = await build;
      }
      if (!compiled) return null;
      if (!ctx || ctx.state === "closed") return null;
      await whenConstructed(node, ctx, CONSTRUCT_TIMEOUT_MS);
      if (ctx.state === "closed") return null;
      constructed.add(node);
      return node;
    } catch (e) {
      compiling = null;
      if (!ctx || ctx.state === "closed") return null; // the call is gone; do not stamp
      log.warn(
        "stoat-nc: DeepFilterNet unavailable, falling back to unfiltered audio",
        e,
      );
      globals().__stoatNoiseReadyAt = now(); // a failed filter must not stall the blip
      return null;
    } finally {
      inFlight = Math.max(0, inFlight - 1);
    }
  }

  /** Fire and forget: the call starts unfiltered and the filter swaps in */
  function prefetch(
    ctx: NoiseAudioContext | null,
    want: boolean,
    callback?: () => void,
  ): void {
    if (!want || !ctx) return;
    void prepare(ctx, true).then((node) => {
      if (!compiled || !node) return;
      try {
        callback?.();
      } catch {
        /* a bad callback must not fail the load */
      }
    });
  }

  function create(ctx: NoiseAudioContext | null): NoiseWorkletNode {
    const node = ctx ? live.get(ctx) : undefined;
    if (node) return node;
    if (!compiled) throw new Error("DeepFilterNet not prepared");
    const fresh = adopt(makeNode(ctx));
    if (ctx) live.set(ctx, fresh);
    return fresh;
  }

  /** Underrun counters: these numbers say whether the blip lost blocks */
  function audioStats(): NoiseAudioStats | null {
    try {
      const c = globals().__stoatVoiceCtx;
      if (!c) return null;
      const s = c.playbackStats || {};
      return {
        state: c.state,
        sampleRate: c.sampleRate,
        baseLatency: c.baseLatency,
        underrunEvents: s.underrunEvents,
        underrunDuration: s.underrunDuration,
      };
    } catch {
      return null;
    }
  }

  /** RNNoise compiles on the audio thread at the first join; do it here instead */
  function precompileRnnoise(): void {
    try {
      void fetchFn(RNNOISE)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((b) => (b ? compile(b) : null))
        .then((m) => {
          if (m) {
            rnnoiseModule = m;
            log.log("stoat-nc: rnnoise compiled at launch");
          }
        })
        .catch(() => undefined);
    } catch {
      /* a throwing fetch is swallowed, as in the patch */
    }
  }

  /** Clear the idle timer, whatever the environment types the handle as */
  function clearIdle(): void {
    if (!idleTimer) return;
    try {
      timers.clearTimeout(idleTimer);
    } catch {
      /* a broken handle must not stop the arm */
    }
  }

  /** Between calls the chain has nothing to render: suspend it and resume later */
  function armSuspend(): void {
    clearIdle();
    idleTimer = timers.timeout(() => {
      try {
        if (!noiseCtx || noiseCtx.state !== "running") return;
        if (inFlight > 0) return;
        const rtc = globals().__stoatRtc;
        if (rtc && rtc.channel && rtc.channel()) return; // still in a call
        void noiseCtx.suspend().catch(() => undefined);
      } catch {
        /* the context may be gone */
      }
    }, IDLE_SUSPEND_MS);
  }

  return {
    prepare,
    prefetch,
    pending: () => inFlight > 0,
    create,
    ctx: ctxFor,
    isReady: (node) => !!node && constructed.has(node as NoiseWorkletNode),
    isReadyFor: (ctx) => {
      const n = ctx ? live.get(ctx) : undefined;
      return !!n && constructed.has(n);
    },
    get module() {
      return rnnoiseModule;
    },
    audioStats,
    armSuspend,
    precompileRnnoise,
    dispose: clearIdle,
  };
}
