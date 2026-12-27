/**
 * Local stand-in for the `livekit-rnnoise-processor` RNNoise worklet node.
 *
 * The processor used to load `RNNoiseWorklet` from a jsDelivr URL out of
 * `CONFIGURATION.RNNOISE_WORKLET_CDN_URL`. The same worklet is vendored at
 * `public/audio/RNNoiseWorklet.js` next to the other noise assets, so the module is
 * loaded from the same origin as the app:
 *
 * - `loadModule(context)` adds the module once per context and caches the promise, so
 *   a rebuild does not re-add it;
 * - the worklet needs an RNNoise program. It takes either a raw `rnnoise.wasm` buffer or
 *   an already-compiled `rnnoiseModule`. The buffer is fetched once and memoised, and the
 *   compiled module comes from the noise engine (`window.__stoatNoise.module`) when it has
 *   one.
 *
 * Deviations from the upstream package:
 *
 * - the worklet URL is resolved against `window.location.href` instead of the CDN env var;
 * - the wasm is fetched asynchronously while a worklet node is created synchronously, so the
 *   first node built before the fetch resolves may carry `rnnoiseBuffer: null` and rely on
 *   `rnnoiseModule`;
 * - `loadModule()` resolves `true` once `addModule()` settled and warns on failure rather than
 *   throwing, so a failed worklet still publishes unfiltered audio instead of breaking the
 *   build.
 */

import type { NoiseAudioContext } from "@stoat/lib/noiseEngine";

const AUDIO_DIR = "/audio/";
const WORKLET_FILE = "RNNoiseWorklet.js";
const WASM_FILE = "rnnoise.wasm";
const PROCESSOR = "RNNoiseWorklet";

export interface RnnoiseWorkletGlobals {
  __stoatNoise?: { module?: unknown } | null;
}

export interface RnnoiseResponse {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface RnnoiseLoaderDeps {
  /** Globals are read fresh per access, so tests can stub `globalThis.window`. */
  globals?: () => RnnoiseWorkletGlobals | undefined;
  fetch?: (url: string) => Promise<RnnoiseResponse>;
  createWorkletNode?: (
    context: AudioContext,
    name: string,
    options: AudioWorkletNodeOptions,
  ) => AudioWorkletNode;
  console?: { warn(message: string, data?: unknown): void };
  /** Overrides for tests and for a non-default asset host. */
  workletUrl?: string;
  wasmUrl?: string;
}

export interface RnnoiseOptions {
  debugLogs?: boolean;
  vadLogs?: boolean;
}

export interface RnnoiseLoader {
  /** Adds the worklet module to the context. `true` once it settled. */
  loadModule(
    context: NoiseAudioContext | AudioContext | null | undefined,
    url?: string,
  ): Promise<boolean>;
  /** Creates the RNNoise node; the caller wires it into the chain. */
  create(context: AudioContext, options?: RnnoiseOptions): AudioWorkletNode;
}

function assetUrl(file: string): string {
  if (typeof window === "undefined") {
    return AUDIO_DIR + file;
  }
  return new URL(AUDIO_DIR + file, window.location.href).href;
}

function defaultGlobals(): RnnoiseWorkletGlobals | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  return window as unknown as RnnoiseWorkletGlobals;
}

function defaultCreateWorkletNode(
  context: AudioContext,
  name: string,
  options: AudioWorkletNodeOptions,
): AudioWorkletNode {
  return new AudioWorkletNode(context, name, options);
}

function defaultFetch(url: string): Promise<RnnoiseResponse> {
  return fetch(url);
}

export function createRnnoiseLoader(
  deps: RnnoiseLoaderDeps = {},
): RnnoiseLoader {
  const readGlobals = deps.globals ?? defaultGlobals;
  const workletUrl = deps.workletUrl;
  const wasmUrl = deps.wasmUrl;
  const fetchBuffer = deps.fetch ?? defaultFetch;
  const createWorkletNode = deps.createWorkletNode ?? defaultCreateWorkletNode;
  const warn = deps.console?.warn ?? console.warn.bind(console);

  const inflight = new WeakMap<NoiseAudioContext, Promise<boolean>>();
  let buffer: ArrayBuffer | null = null;
  let fetching: Promise<ArrayBuffer | null> | null = null;

  function loadWasm(): Promise<ArrayBuffer | null> {
    if (buffer) {
      return Promise.resolve(buffer);
    }
    if (!fetching) {
      fetching = fetchBuffer(wasmUrl ?? assetUrl(WASM_FILE))
        .then((response) => response.arrayBuffer())
        .then((bytes) => {
          buffer = bytes;
          return buffer;
        })
        .catch((error) => {
          warn(
            "stoat-nc: rnnoise.wasm did not load, falling back to the compiled module",
            error,
          );
          return null;
        });
    }
    return fetching;
  }

  return {
    async loadModule(context, url) {
      if (!context) {
        return false;
      }
      const cached = inflight.get(context);
      if (cached) {
        return cached;
      }
      const loading = (async () => {
        try {
          await context.audioWorklet.addModule(
            url ?? workletUrl ?? assetUrl(WORKLET_FILE),
          );
          return true;
        } catch (error) {
          warn(
            "stoat-nc: rnnoise worklet module did not load, keeping the old chain",
            error,
          );
          return false;
        }
      })();
      inflight.set(context, loading);
      return loading;
    },
    create(context, options) {
      const { debugLogs = false, vadLogs = false } = options ?? {};
      void loadWasm();
      const module = readGlobals()?.__stoatNoise?.module;
      return createWorkletNode(context, PROCESSOR, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        processorOptions: {
          debugLogs,
          vadLogs,
          rnnoiseBuffer: buffer,
          rnnoiseModule: module ?? null,
        },
      });
    },
  };
}

const defaultLoader = createRnnoiseLoader();

export function loadRnnoiseModule(
  context: NoiseAudioContext | AudioContext | null | undefined,
  url?: string,
): Promise<boolean> {
  return defaultLoader.loadModule(context, url);
}

export function createRnnoiseNode(
  context: AudioContext,
  options?: RnnoiseOptions,
): AudioWorkletNode {
  return defaultLoader.create(context, options);
}
