import { AudioProcessorOptions, Track, TrackProcessor } from "livekit-client";
import { createEffect, createRoot, on } from "solid-js";

import { Voice } from "@revolt/state/stores/Voice";
import type {
  NoiseChainAudioNode,
  NoiseChainWorkletNode,
} from "@stoat/lib/noiseChain";
import type { StoatNoiseApi } from "@stoat/lib/stoatNoise";
import type {
  StoatNoiseChainApi,
  StoatNoiseChainGateApi,
} from "@stoat/lib/stoatNoiseChain";

import { createRnnoiseNode, loadRnnoiseModule } from "./rnnoiseNode";

/**
 * The mic processor, ported from the patched bundle:
 *
 * - the noise context is persistent for the page. `noise.ctx()` hands back one
 *   `AudioContext` per document, so rebuilding a filter does not throw the old
 *   context away and stutter the whole mix;
 * - the chain is `source -> highpass -> [rnnoise | DeepFilterNet] -> compressor
 *   -> trim -> gain -> destination`, with the trim cancelling the compressor's
 *   make-up boost before the input volume;
 * - `window.__stoatChain.after()` splices the limiter and gate worklets in behind
 *   the gain node once their modules are loaded;
 * - the DeepFilterNet module is prepared off the critical path: `init()` and
 *   `restart()` kick off `prepare()`/`prefetch()` and never block the call on them,
 *   `rebuild()` waits for it, and a failure leaves unfiltered audio wired.
 *
 * Deviations from the patched bundle:
 *
 * - the RNNoise worklet node comes from `./rnnoiseNode` instead of the
 *   `livekit-rnnoise-processor` import, so the processor no longer reads
 *   `CONFIGURATION.RNNOISE_WORKLET_CDN_URL`;
 * - the chain fields are public, because `after()` rewires them through
 *   `window.__stoatChain`;
 * - the ready stamps are stamped once per build in `stampReady()` rather than
 *   inline in `build()`.
 */
export class VoiceProcessor implements TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> {
  readonly name = "stoat-voice-processor";
  processedTrack?: MediaStreamTrack;

  audioContext?: AudioContext;
  noiseSuppressionNode?: AudioNode;
  sourceNode?: MediaStreamAudioSourceNode;
  highpassNode?: BiquadFilterNode;
  compressorNode?: DynamicsCompressorNode;
  gainNode?: GainNode;
  destinationNode?: MediaStreamAudioDestinationNode;
  /** The -2 dB trim the compressor sits behind */
  __stoatTrim?: NoiseChainAudioNode | null;
  __stoatLimiter?: NoiseChainWorkletNode | null;
  __stoatLimiterDest?: NoiseChainAudioNode | null;
  __stoatGate?: NoiseChainWorkletNode | null;
  __stoatGateDest?: NoiseChainAudioNode | null;

  private settings: Voice;

  private disposeSolidjsContext: () => void = () => {};

  constructor(voiceSettings: Voice) {
    this.settings = voiceSettings;

    // Create a solid root to track changes to the settings
    createRoot((dispose) => {
      // On input volume setting change, set the gain
      createEffect(() => {
        this.setGain(this.getSettings().inputVolume);
      });

      // On noise suppression setting change, toggle noise suppression
      createEffect(
        on(
          () => this.getSettings().noiseSupression,
          (newNoiseSupression, oldNoiseSuppression) => {
            // Only rebuild if noise suppression changed to or from `enhanced`
            // or `dfn`
            if (
              newNoiseSupression === "enhanced" ||
              oldNoiseSuppression === "enhanced" ||
              newNoiseSupression === "dfn" ||
              oldNoiseSuppression === "dfn"
            ) {
              this.rebuild();
            }
          },
        ),
      );

      // This is needed to destroy the solid context on unload
      this.disposeSolidjsContext = dispose;
    });
  }

  private noise(): StoatNoiseApi | null {
    return globals().__stoatNoise ?? null;
  }

  private chain(): StoatNoiseChainApi | null {
    return globals().__stoatChain ?? null;
  }

  private getSettings(): Voice {
    return this.settings;
  }

  private setGain(newGain: number) {
    if (this.gainNode) {
      this.gainNode.gain.value = newGain;
    }
  }

  /**
   * The page's persistent noise context. The engine types it as its own
   * `NoiseAudioContext` view, but it is the page's `AudioContext`: the chain
   * loader needs the DOM surface (`destination`, `close`).
   */
  private persistentContext(): AudioContext | null {
    const context = this.noise()?.ctx() as AudioContext | null | undefined;
    return context ?? null;
  }

  /** DeepFilterNet node, typed as a connectable node: the engine types a worklet node as its port alone */
  private dfnNode(context: AudioContext): AudioNode {
    const node = this.noise()?.create(context);
    return node as unknown as AudioNode;
  }

  private markReady(warm: boolean): void {
    globals().__stoatNoiseReadyAt = Date.now();
    if (warm) {
      globals().__stoatNoiseWarmAt = globals().__stoatNoiseReadyAt;
    }
  }

  /** Stamps when the filter started producing audio, for the noise card */
  private stampReady(): void {
    const mode = this.settings.noiseSupression;
    const node = this.noiseSuppressionNode as NoiseFilterNode | undefined;
    try {
      if (mode === "enhanced" || mode === "dfn") {
        if (node?.port) {
          if (mode === "dfn" && this.noise()?.isReady(node)) {
            this.markReady(true);
          } else if (!node.__stoatReadyHooked) {
            node.__stoatReadyHooked = true;
            node.port.onmessage = (event) => {
              if (event.data?.event === "ready") {
                globals().__stoatNoiseReadyAt = Date.now();
              }
            };
          }
        } else if (mode !== "dfn") {
          this.markReady(false);
        }
      } else {
        this.markReady(false);
      }
    } catch {
      this.markReady(false);
    }
  }

  private rebuild(): void {
    const context = this.audioContext;
    const noise = this.noise();
    if (!context || !noise) {
      return;
    }
    const prepare = noise.prepare(
      context,
      this.settings.noiseSupression === "dfn",
    );
    prepare.then(() => {
      try {
        this.updateNoiseSuppression(context);
      } catch (error) {
        if (noise.pending()) {
          console.log(
            "stoat-nc: DeepFilterNet still loading, publishing unfiltered audio",
            error,
          );
        } else {
          console.warn(
            "stoat-nc: noise filter rebuild failed, keeping unfiltered audio",
            error,
          );
        }
        try {
          this.sourceNode?.connect(this.gainNode!);
        } catch {
          // The dry fallback is already wired
        }
      }
    });
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    const context = this.persistentContext() ?? opts.audioContext ?? null;
    await loadRnnoiseModule(context);
    const dfn = this.settings.noiseSupression === "dfn";
    const noise = this.noise();
    if (context) {
      if (dfn) {
        await noise?.prepare(context, true);
        noise?.prefetch(context, true);
      } else {
        noise?.prefetch(context, false, () => this.rebuild());
      }
      await this.chain()?.load(context);
    }
    return this.build(opts);
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    const context =
      this.persistentContext() ??
      this.audioContext ??
      opts.audioContext ??
      null;
    const dfn = this.settings.noiseSupression === "dfn";
    const noise = this.noise();
    if (context) {
      await this.chain()?.load(context);
      if (dfn) {
        try {
          await noise?.prepare(context, true);
        } catch {
          // The mic keeps the old filter
        }
      }
      noise?.prefetch(context, dfn, dfn ? undefined : () => this.rebuild());
    }
    return this.build(opts);
  }

  async destroy(): Promise<void> {
    try {
      const limiter = this.__stoatLimiter;
      if (limiter) {
        limiter.port.postMessage({ type: "stop" });
        limiter.disconnect();
      }
      this.__stoatLimiter = null;
      this.__stoatLimiterDest = null;
    } catch {
      // The limiter is already gone
    }
    try {
      const gate = this.__stoatGate;
      if (gate) {
        globals().__stoatGate?.stop(gate);
      }
      this.__stoatGate = null;
      this.__stoatGateDest = null;
    } catch {
      // The gate is already gone
    }
    try {
      this.processedTrack?.stop();
    } catch {
      // The track is already stopped
    }
    // Destroy the solid context on processor destruction
    this.disposeSolidjsContext();
    this.audioContext = undefined;
    return this.teardown();
  }

  private updateNoiseSuppression(context: AudioContext): void {
    try {
      globals().__stoatVoiceSettings = this.settings;
      return this.legacyChain(context);
    } finally {
      this.chain()?.after(this, context);
    }
  }

  private legacyChain(context: AudioContext): void {
    this.compressorNode?.disconnect();
    this.noiseSuppressionNode?.disconnect();
    this.highpassNode?.disconnect();
    this.sourceNode?.disconnect();

    const dfn = this.settings.noiseSupression === "dfn";
    if (this.settings.noiseSupression === "enhanced" || dfn) {
      // Create a new highpass filter
      const highpass = context.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 50;
      highpass.Q.value = Math.SQRT1_2;
      this.highpassNode = highpass;

      // RNNoise, or DeepFilterNet when selected
      const filter = dfn ? this.dfnNode(context) : createRnnoiseNode(context);
      this.noiseSuppressionNode = filter;
      highpass.connect(filter);

      // Create a new dynamics compressor
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -3;
      compressor.knee.value = 0;
      compressor.ratio.value = 20;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.05;
      this.compressorNode = compressor;
      filter.connect(compressor);

      // 2 dB of trim: the compressor's make-up boost clips the send above 100%
      const trim = context.createGain();
      trim.gain.value = 0.794;
      this.__stoatTrim = trim;
      compressor.connect(trim);
      trim.connect(this.gainNode!);

      // Lastly, connect the source to the highpass node to complete loop
      this.sourceNode!.connect(highpass);
    } else {
      // Bypass noise suppression and remove all unused nodes
      this.compressorNode = undefined;
      this.noiseSuppressionNode = undefined;
      this.highpassNode = undefined;
      this.sourceNode!.connect(this.gainNode!);
    }
  }

  private async build(opts: AudioProcessorOptions): Promise<void> {
    await this.teardown();
    // One persistent context for the page, else the context LiveKit handed us
    const context = this.persistentContext() ?? opts.audioContext ?? null;
    if (!context) {
      return;
    }
    this.audioContext = context;

    this.sourceNode = context.createMediaStreamSource(
      new MediaStream([opts.track]),
    );

    // Create the target gain node for input volume
    this.gainNode = context.createGain();
    this.gainNode.gain.value = this.settings.inputVolume;

    // Create the destination node, connect the gain node and send it off to livekit
    this.destinationNode = context.createMediaStreamDestination();
    this.gainNode.connect(this.destinationNode);
    this.processedTrack = this.destinationNode.stream.getAudioTracks()[0];

    try {
      this.updateNoiseSuppression(context);
    } catch (error) {
      if (this.noise()?.pending()) {
        console.log(
          "stoat-nc: DeepFilterNet still loading, publishing unfiltered audio",
          error,
        );
      } else {
        console.warn(
          "stoat-nc: noise filter failed, keeping unfiltered audio",
          error,
        );
      }
      try {
        this.sourceNode?.connect(this.gainNode!);
      } catch {
        // The dry fallback is already wired
      }
    }

    this.stampReady();
    globals().__stoatVoiceCtx = context;
  }

  private async teardown(): Promise<void> {
    this.sourceNode?.disconnect();
    this.highpassNode?.disconnect();
    this.noiseSuppressionNode?.disconnect();
    this.compressorNode?.disconnect();
    this.__stoatTrim?.disconnect();
    this.gainNode?.disconnect();
    this.destinationNode?.disconnect();
    this.sourceNode = undefined;
    this.highpassNode = undefined;
    this.noiseSuppressionNode = undefined;
    this.compressorNode = undefined;
    this.__stoatTrim = undefined;
    this.gainNode = undefined;
    this.destinationNode = undefined;
  }
}

/** The globals the patched bundle reaches for on `window` */
export interface VoiceProcessorGlobals {
  __stoatNoise?: StoatNoiseApi | null;
  __stoatChain?: StoatNoiseChainApi | null;
  __stoatGate?: StoatNoiseChainGateApi | null;
  __stoatVoiceSettings?: unknown;
  __stoatVoiceCtx?: AudioContext | null;
  __stoatNoiseReadyAt?: number;
  __stoatNoiseWarmAt?: number;
}

/** An RNNoise or DeepFilterNet node, as far as the ready stamp hooks its port */
type NoiseFilterNode = AudioWorkletNode & {
  __stoatReadyHooked?: boolean;
};

function globals(): VoiceProcessorGlobals {
  if (typeof window === "undefined") {
    return {};
  }
  return window as unknown as VoiceProcessorGlobals;
}
