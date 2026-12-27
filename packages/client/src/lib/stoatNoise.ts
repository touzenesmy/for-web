/**
 * Noise installer, ported from the tail of the patch-web `patch-noise.js`
 * bundle patch: the `patch: stoat-noise` HELPER published three globals off the
 * one engine it built — `window.__stoatNoise` (the patch-compatible loader),
 * `window.__stoatAudioStats` and `window.__stoatNoiseIdle` — and precompiled the
 * RNNoise bytes at launch. The engine (`noiseEngine.ts`) owns the machinery;
 * this owns the wiring between it and the outside world.
 *
 * Deviations from the patch:
 *   - the patch ran once against one page and guarded on `window.__stoatNoise`;
 *     this is a factory, so one mount is one instance and `dispose()` unwinds
 *     exactly that instance, and `install()` is idempotent so a second installer
 *     leaves the published object alone
 *   - the patch reached for `window` directly; the installer routes it through
 *     `globals()`, which defaults to `window`, so no `declare global` is needed
 *     and a test can inject a plain object
 *   - the patch precompiled RNNoise at module scope; the installer calls
 *     `engine.precompileRnnoise()` after publishing, so a test can inject a fake
 *     engine and assert the precompile ran
 *   - `dispose()` clears the idle timer through `engine.dispose()` and deletes
 *     each published global only when it still holds the object this installer
 *     published, so a foreign object is left alone
 *
 * `__stoatNoiseCtx` and `__stoatNoiseReadyAt` are the engine's to write; this
 * installer publishes nothing else, so `__stoatChain`, `__stoatPlayback`,
 * `__stoatGate` and `__stoatGateHelper` stay for the chain slice.
 */

import type {
  NoiseAudioContext,
  NoiseAudioStats,
  NoiseEngine,
  NoiseGlobals,
  NoiseWasmModule,
  NoiseWorkletNode,
} from "./noiseEngine";
import { createNoiseEngine } from "./noiseEngine";

/** The globals the installer reads and writes, `window` in production */
export interface StoatNoiseGlobals extends NoiseGlobals {
  __stoatNoise?: StoatNoiseApi | null;
  __stoatAudioStats?: (() => NoiseAudioStats | null) | null;
  __stoatNoiseIdle?: (() => void) | null;
}

/** The patch-compatible global the installer publishes */
export interface StoatNoiseApi {
  prepare(
    ctx: NoiseAudioContext | null,
    want: boolean,
  ): Promise<NoiseWorkletNode | null>;
  prefetch(
    ctx: NoiseAudioContext | null,
    want: boolean,
    callback?: () => void,
  ): void;
  pending(): boolean;
  create(ctx: NoiseAudioContext | null): NoiseWorkletNode;
  ctx(): NoiseAudioContext | null;
  isReady(node: unknown): boolean;
  isReadyFor(ctx: NoiseAudioContext | null): boolean;
  readonly module: NoiseWasmModule | null;
}

/** Everything a test can hand the installer */
export interface StoatNoiseDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatNoiseGlobals;
  /** Build the engine; `createNoiseEngine()` by default */
  createEngine?: () => NoiseEngine;
}

/** The handle the installer returns */
export interface StoatNoiseInstaller {
  /** Build and publish unless something is already published; returns the global */
  install(): StoatNoiseApi;
  /** Whatever this installer published, or the object it published */
  api(): StoatNoiseApi | null;
  engine(): NoiseEngine | null;
  /** Unwind: the idle timer, then the published globals */
  dispose(): void;
}

/** The engine, reading `window`, `fetch` and `WebAssembly` */
const defaultCreateEngine = (): NoiseEngine => createNoiseEngine();

/** The window view, empty off the browser */
const defaultGlobals = (): StoatNoiseGlobals =>
  typeof window === "undefined" ? {} : (window as unknown as StoatNoiseGlobals);

/** The noise runtime, published as `window.__stoatNoise` */
export function createStoatNoiseInstaller(
  deps?: StoatNoiseDeps,
): StoatNoiseInstaller {
  const globals = deps?.globals ?? defaultGlobals;
  const createEngine = deps?.createEngine ?? defaultCreateEngine;

  let built: StoatNoiseApi | null = null;
  let engineRef: NoiseEngine | null = null;
  let statsRef: (() => NoiseAudioStats | null) | null = null;
  let idleRef: (() => void) | null = null;

  function install(): StoatNoiseApi {
    const existing = globals().__stoatNoise;
    if (existing) return existing;
    if (built) {
      globals().__stoatNoise = built;
      return built;
    }

    const engine = createEngine();
    engineRef = engine;
    statsRef = () => engine.audioStats();
    idleRef = () => engine.armSuspend();

    built = {
      prepare: (ctx, want) => engine.prepare(ctx, want),
      prefetch: (ctx, want, callback) => engine.prefetch(ctx, want, callback),
      pending: () => engine.pending(),
      create: (ctx) => engine.create(ctx),
      ctx: () => engine.ctx(),
      isReady: (node) => engine.isReady(node),
      isReadyFor: (ctx) => engine.isReadyFor(ctx),
      get module() {
        return engine.module;
      },
    };

    globals().__stoatAudioStats = statsRef;
    globals().__stoatNoiseIdle = idleRef;
    globals().__stoatNoise = built;
    engine.precompileRnnoise();
    return built;
  }

  function dispose(): void {
    const engine = engineRef;
    engineRef = null;
    const api = built;
    built = null;
    const stats = statsRef;
    statsRef = null;
    const idle = idleRef;
    idleRef = null;
    if (engine) engine.dispose();
    const g = globals();
    if (api && g.__stoatNoise === api) delete g.__stoatNoise;
    if (stats && g.__stoatAudioStats === stats) delete g.__stoatAudioStats;
    if (idle && g.__stoatNoiseIdle === idle) delete g.__stoatNoiseIdle;
  }

  return {
    install,
    api: () => globals().__stoatNoise ?? built,
    engine: () => engineRef,
    dispose,
  };
}

/** Build and publish: the side-effect install `index.tsx` imports */
export function installStoatNoise(deps?: StoatNoiseDeps): StoatNoiseInstaller {
  const installer = createStoatNoiseInstaller(deps);
  installer.install();
  return installer;
}

// install on import: index.tsx imports this module after the soundboard, so the
// loader exists before the first voice channel opens
if (typeof window !== "undefined") installStoatNoise();
