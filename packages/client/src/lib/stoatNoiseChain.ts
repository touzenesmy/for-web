/**
 * Noise chain installer, ported from the tail of the patch-web `patch-noise.js`
 * bundle patch: the `patch: stoat-chain` HELPER published six globals off the one
 * chain runtime it built — `window.__stoatChain` (the loader the client calls from
 * `updateNoiseSuppression`), `window.__stoatPlayback` (the boosted-playback
 * limiter), `window.__stoatGate` (the gate runtime the Settings card drives),
 * `window.__stoatGateStatus`, `window.__stoatChainStatus` and
 * `window.__stoatGateMeter`, the last three of which the diagnostics panel reads.
 * The runtime (`noiseChain.ts`) owns the machinery; this owns the wiring between it
 * and the outside world.
 *
 * Deviations from the patch:
 *   - the patch ran once against one page and guarded on `window.__stoatChain`;
 *     this is a factory, so one mount is one instance and `dispose()` unwinds
 *     exactly that instance, and `install()` is idempotent so a second installer
 *     leaves the published object alone
 *   - the patch reached for `window` directly; the installer routes it through
 *     `globals()`, which defaults to `window`, so no `declare global` is needed
 *     and a test can inject a plain object
 *   - `__stoatGateStatus` and `__stoatChainStatus` are published as the functions
 *     the gate object and the status object share, so a reader and the panel read
 *     one runtime, as the patch did
 *   - `__stoatGateMeter` is published once and mutated in place by the runtime, so
 *     the panel keeps its reference
 *   - `dispose()` stops the preview through `chain.dispose()` and deletes each
 *     published global only when it still holds the object this installer
 *     published, so a foreign object is left alone
 */

import type {
  NoiseChain,
  NoiseChainAudioContext,
  NoiseChainAudioNode,
  NoiseChainGateConfig,
  NoiseChainGateNodeStatus,
  NoiseChainGlobals,
  NoiseChainMeter,
  NoiseChainPreview,
  NoiseChainProcessor,
  NoiseChainStatus,
  NoiseChainWorkletNode,
} from "./noiseChain";
import { createNoiseChain } from "./noiseChain";

/** The globals the installer reads and writes, `window` in production */
export interface StoatNoiseChainGlobals extends NoiseChainGlobals {
  __stoatChain?: StoatNoiseChainApi | null;
  __stoatPlayback?: StoatNoiseChainPlaybackApi | null;
  __stoatGate?: StoatNoiseChainGateApi | null;
  __stoatGateStatus?: (() => NoiseChainGateNodeStatus[]) | null;
  __stoatChainStatus?: (() => NoiseChainStatus) | null;
  __stoatGateMeter?: NoiseChainMeter | null;
}

/** The patch-compatible global the client calls from `updateNoiseSuppression` */
export interface StoatNoiseChainApi {
  /** Register the limiter module in a context, once per context */
  load(ctx: NoiseChainAudioContext | null): Promise<boolean>;
  /** Rewire a processor's chain after the client wired its own */
  after(
    p: NoiseChainProcessor | null | undefined,
    ctx: NoiseChainAudioContext | null | undefined,
  ): void;
  /** Whether the limiter kill switch is off */
  enabled(): boolean;
}

/** The patch-compatible global the client calls for boosted playback */
export interface StoatNoiseChainPlaybackApi {
  /** Insert the playback limiter under a boosted gain node */
  attach(ctx: NoiseChainAudioContext | null, gain: NoiseChainAudioNode): void;
}

/** The patch-compatible global the Settings card and the gate tests drive */
export interface StoatNoiseChainGateApi {
  /** Push the store's threshold and PTT to every live gate node */
  apply(store?: unknown): NoiseChainGateConfig;
  /** Every live gate node's meta */
  status(): NoiseChainGateNodeStatus[];
  /** The meter object, mutated in place */
  meter: NoiseChainMeter;
  /** The running preview, or null */
  readonly preview: NoiseChainPreview | null;
  /** Start the preview */
  startPreview(): Promise<void>;
  /** Stop the preview and unwind it */
  stopPreview(): void;
  /** Stop one gate node and drop it from the registry */
  stop(node: NoiseChainWorkletNode): void;
  /** Every live gate node, call and preview */
  registry: Set<NoiseChainWorkletNode>;
}

/** Everything a test can hand the installer */
export interface StoatNoiseChainDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => StoatNoiseChainGlobals;
  /** Build the chain runtime; `createNoiseChain({ globals })` by default */
  createChain?: (globals: () => StoatNoiseChainGlobals) => NoiseChain;
}

/** The handle the installer returns */
export interface StoatNoiseChainInstaller {
  /** Build and publish unless something is already published; returns the global */
  install(): StoatNoiseChainApi;
  /** Whatever this installer published, or the object it published */
  gate(): StoatNoiseChainGateApi | null;
  chain(): NoiseChain | null;
  /** Unwind: the preview, then the published globals */
  dispose(): void;
}

/** The chain runtime, reading `window`, `localStorage` and the browser */
const defaultCreateChain: (
  globals: () => StoatNoiseChainGlobals,
) => NoiseChain = (globals) => createNoiseChain({ globals });

/** The window view, empty off the browser */
const defaultGlobals = (): StoatNoiseChainGlobals =>
  typeof window === "undefined"
    ? {}
    : (window as unknown as StoatNoiseChainGlobals);

/** The noise chain and gate runtime, published as six globals */
export function createStoatNoiseChainInstaller(
  deps?: StoatNoiseChainDeps,
): StoatNoiseChainInstaller {
  const globals = deps?.globals ?? defaultGlobals;
  const createChain = deps?.createChain ?? defaultCreateChain;

  let built: StoatNoiseChainApi | null = null;
  let chainRef: NoiseChain | null = null;
  let playbackRef: StoatNoiseChainPlaybackApi | null = null;
  let gateRef: StoatNoiseChainGateApi | null = null;
  let gateStatusRef: (() => NoiseChainGateNodeStatus[]) | null = null;
  let chainStatusRef: (() => NoiseChainStatus) | null = null;
  let meterRef: NoiseChainMeter | null = null;

  function install(): StoatNoiseChainApi {
    const existing = globals().__stoatChain;
    if (existing) return existing;
    if (built) {
      globals().__stoatChain = built;
      return built;
    }

    const chain = createChain(globals);
    chainRef = chain;
    const meter = chain.meter;
    const registry = chain.registry;
    const status = () => chain.status();
    const chainStatus = () => chain.chainStatus();

    built = {
      load: (ctx) => chain.load(ctx),
      after: (p, ctx) => chain.after(p, ctx),
      enabled: () => chain.enabled(),
    };
    playbackRef = {
      attach: (ctx, gain) => chain.attach(ctx, gain),
    };
    gateRef = {
      apply: (store) => chain.apply(store),
      status,
      meter,
      get preview() {
        return chain.preview();
      },
      startPreview: () => chain.startPreview(),
      stopPreview: () => chain.stopPreview(),
      stop: (node) => chain.stopNode(node),
      registry,
    };
    gateStatusRef = status;
    chainStatusRef = chainStatus;
    meterRef = meter;

    const g = globals();
    g.__stoatPlayback = playbackRef;
    g.__stoatGate = gateRef;
    g.__stoatGateStatus = gateStatusRef;
    g.__stoatChainStatus = chainStatusRef;
    g.__stoatGateMeter = meterRef;
    g.__stoatChain = built;
    return built;
  }

  function dispose(): void {
    const chain = chainRef;
    chainRef = null;
    const api = built;
    built = null;
    const playback = playbackRef;
    playbackRef = null;
    const gate = gateRef;
    gateRef = null;
    const gateStatus = gateStatusRef;
    gateStatusRef = null;
    const chainStatus = chainStatusRef;
    chainStatusRef = null;
    const meter = meterRef;
    meterRef = null;
    if (chain) chain.dispose();
    const g = globals();
    if (api && g.__stoatChain === api) delete g.__stoatChain;
    if (playback && g.__stoatPlayback === playback) delete g.__stoatPlayback;
    if (gate && g.__stoatGate === gate) delete g.__stoatGate;
    if (gateStatus && g.__stoatGateStatus === gateStatus)
      delete g.__stoatGateStatus;
    if (chainStatus && g.__stoatChainStatus === chainStatus)
      delete g.__stoatChainStatus;
    if (meter && g.__stoatGateMeter === meter) delete g.__stoatGateMeter;
  }

  return {
    install,
    gate: () => globals().__stoatGate ?? gateRef,
    chain: () => chainRef,
    dispose,
  };
}

/** Build and publish: the side-effect install `index.tsx` imports */
export function installStoatNoiseChain(
  deps?: StoatNoiseChainDeps,
): StoatNoiseChainInstaller {
  const installer = createStoatNoiseChainInstaller(deps);
  installer.install();
  return installer;
}

// install on import: index.tsx imports this module after the noise installer, so
// the chain exists before the first voice channel opens
if (typeof window !== "undefined") installStoatNoiseChain();
