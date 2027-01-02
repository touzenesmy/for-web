/**
 * Gate card installer, ported from the IIFE the patch-web `patch-noise.js` bundle
 * patch: `patch: stoat-gate-helper` ran in one pass — the guard on
 * `window.__stoatGateHelper`, the startup (style, first sync, listeners, the two
 * intervals) and the published global. This is the same wiring as a factory: the
 * card is `createNoiseGateCard({ globals })`, `install()` publishes it as
 * `window.__stoatGateHelper` and mounts it, and `dispose()` unwinds it.
 *
 * Deviations from the patch:
 *   - the patch guarded on `window.__stoatGateHelper` and returned early from the
 *     IIFE; `install()` returns the already-published object instead, so a second
 *     installer leaves the first one's card, listeners and intervals alone
 *   - the patch ran the startup inline and published the object at the end, so the
 *     first `pollPreview()` could see the globals it had just set; `install()`
 *     publishes first and mounts second, which is the order the patch's IIFE
 *     reached by falling through
 *   - `dispose()` calls `api.dispose()` (the ticks, the listeners, the preview, the
 *     card) and then deletes the global only when it still holds the object this
 *     installer published, so a foreign helper is left alone
 *   - `index.tsx` imports this after `stoatNoiseChain`, so `__stoatGate` and
 *     `__stoatGateMeter` exist by the time the card builds
 */

import type { NoiseGateCardApi, NoiseGateCardGlobals } from "./noiseGateCard";
import { createNoiseGateCard } from "./noiseGateCard";

/** Everything a test can hand the installer */
export interface StoatNoiseGateCardDeps {
  /** The globals to read and write; `window` by default */
  globals?: () => NoiseGateCardGlobals;
  /** Build the card; `createNoiseGateCard({ globals })` by default */
  createCard?: (globals: () => NoiseGateCardGlobals) => NoiseGateCardApi;
}

/** The handle the installer returns */
export interface StoatNoiseGateCardInstaller {
  /** Build, publish and mount unless something is already published */
  install(): NoiseGateCardApi;
  /** Whatever this installer published, or the object it published */
  card(): NoiseGateCardApi | null;
  /** Unwind: the card, then the published global */
  dispose(): void;
}

/** The card, reading `window`, the document and the browser */
const defaultCreateCard: (
  globals: () => NoiseGateCardGlobals,
) => NoiseGateCardApi = (globals) => createNoiseGateCard({ globals });

/** The window view, empty off the browser */
const defaultGlobals = (): NoiseGateCardGlobals =>
  typeof window === "undefined"
    ? {}
    : (window as unknown as NoiseGateCardGlobals);

/** Build, publish and mount the Settings card */
export function createStoatNoiseGateCardInstaller(
  deps?: StoatNoiseGateCardDeps,
): StoatNoiseGateCardInstaller {
  const globals = deps?.globals ?? defaultGlobals;
  const createCard = deps?.createCard ?? defaultCreateCard;

  let built: NoiseGateCardApi | null = null;

  function install(): NoiseGateCardApi {
    const existing = globals().__stoatGateHelper;
    if (existing) return existing;
    if (built) {
      globals().__stoatGateHelper = built;
      return built;
    }

    const api = createCard(globals);
    built = api;
    globals().__stoatGateHelper = api;
    api.mount();
    return api;
  }

  function dispose(): void {
    const api = built;
    built = null;
    if (!api) return;
    api.dispose();
    const g = globals();
    if (g.__stoatGateHelper === api) delete g.__stoatGateHelper;
  }

  return {
    install,
    card: () => globals().__stoatGateHelper ?? built,
    dispose,
  };
}

/** Build, publish and mount: the side-effect install `index.tsx` imports */
export function installStoatNoiseGateCard(
  deps?: StoatNoiseGateCardDeps,
): StoatNoiseGateCardInstaller {
  const installer = createStoatNoiseGateCardInstaller(deps);
  installer.install();
  return installer;
}

// install on import: index.tsx imports this module after the noise chain
// installer, so the gate runtime and the meter exist before the card builds
if (typeof window !== "undefined") installStoatNoiseGateCard();
