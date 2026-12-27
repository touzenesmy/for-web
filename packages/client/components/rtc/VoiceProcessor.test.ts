/**
 * The mic processor's noise chain, driven against fakes: one context that
 * records every connection as `from->to`, an RNNoise node built by the global
 * `AudioWorkletNode` the loader reaches for, and the three globals the patched
 * bundle reads off `window`.
 */

import type { Setter } from "solid-js";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { AudioProcessorOptions } from "livekit-client";

import type { NoiseSuppresionState, Voice } from "@revolt/state/stores/Voice";
import type {
  NoiseChainAudioContext,
  NoiseChainAudioNode,
  NoiseChainWorkletNode,
} from "@stoat/lib/noiseChain";
import type {
  NoiseAudioContext,
  NoiseWorkletNode,
} from "@stoat/lib/noiseEngine";
import type { StoatNoiseApi } from "@stoat/lib/stoatNoise";
import type {
  StoatNoiseChainApi,
  StoatNoiseChainGateApi,
} from "@stoat/lib/stoatNoiseChain";

import type { VoiceProcessorGlobals } from "./VoiceProcessor";
import { VoiceProcessor } from "./VoiceProcessor";

const ORIGIN = "https://app.revolt.chat";
const WORKLET = `${ORIGIN}/audio/RNNoiseWorklet.js`;

/** The window the processor reads its globals off */
type TestGlobals = VoiceProcessorGlobals & { location: { href: string } };

/** The one member the processor needs off a track */
class FakeTrack {
  stopped = false;

  stop = vi.fn(() => {
    this.stopped = true;
  });
}

/** The stream the source node is built from */
class FakeMediaStream {
  tracks: unknown[];

  constructor(tracks: unknown[]) {
    this.tracks = tracks;
  }
}

/**
 * A node that records what it is connected to, so the chain reads as
 * `source->highpass->rnnoise` rather than as a pile of instances
 */
class FakeNode {
  label: string;

  private readonly context: FakeContext;

  constructor(label: string, context: FakeContext) {
    this.label = label;
    this.context = context;
  }

  connect(target: FakeNode): void {
    this.context.edges.push(`${this.label}->${target.label}`);
  }

  disconnect(): void {
    const prefix = `${this.label}->`;
    this.context.edges = this.context.edges.filter(
      (edge) => !edge.startsWith(prefix),
    );
  }
}

class FakeGain extends FakeNode {
  readonly gain = { value: 1 };

  constructor(context: FakeContext, label: string) {
    super(label, context);
  }
}

class FakeBiquad extends FakeNode {
  readonly frequency = { value: 0 };
  readonly Q = { value: 0 };

  type = "";

  constructor(context: FakeContext) {
    super("highpass", context);
  }
}

class FakeCompressor extends FakeNode {
  readonly threshold = { value: 0 };
  readonly knee = { value: 0 };
  readonly ratio = { value: 0 };
  readonly attack = { value: 0 };
  readonly release = { value: 0 };

  constructor(context: FakeContext) {
    super("compressor", context);
  }
}

class FakeSource extends FakeNode {
  constructor(context: FakeContext) {
    super("source", context);
  }
}

class FakeDestination extends FakeNode {
  readonly stream = {
    getAudioTracks: () => [this.track],
  };

  readonly track = new FakeTrack();

  constructor(label: string, context: FakeContext) {
    super(label, context);
  }
}

/** Every RNNoise node the global `AudioWorkletNode` stub built */
const rnnoiseNodes: FakeWorkletNode[] = [];

/** A worklet node: an RNNoise node, a DeepFilterNet node, a limiter or a gate */
class FakeWorkletNode extends FakeNode {
  readonly port: {
    onmessage: ((event: { data?: { event?: string } }) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };

  options?: AudioWorkletNodeOptions;

  __stoatReadyHooked?: boolean;

  constructor(label: string, context: FakeContext) {
    super(label, context);
    this.port = { onmessage: null, postMessage: vi.fn() };
  }
}

/** What `new AudioWorkletNode(context, name, options)` builds */
class FakeAudioWorkletNode extends FakeWorkletNode {
  constructor(
    context: FakeContext,
    name: string,
    options: AudioWorkletNodeOptions,
  ) {
    super(name, context);
    this.options = options;
    rnnoiseNodes.push(this);
  }
}

/** The context the processor builds its chain in */
class FakeContext {
  edges: string[] = [];
  urls: string[] = [];
  gains = 0;
  state = "running";
  closed = false;

  readonly addModule = vi.fn((url: string) => {
    this.urls.push(url);
    return Promise.resolve(undefined);
  });
  readonly audioWorklet = { addModule: this.addModule };

  readonly resume = vi.fn(() => Promise.resolve());
  readonly suspend = vi.fn(() => Promise.resolve());
  readonly close = vi.fn(() => {
    this.closed = true;
    return Promise.resolve();
  });

  readonly destination = new FakeDestination("destination", this);

  /**
   * Gains are labelled in creation order, so the recorded chain reads
   * `compressor->trim->gain` instead of three ambiguous `gain` hops
   */
  createGain = vi.fn(() => {
    this.gains += 1;
    const label =
      this.gains === 1
        ? "gain"
        : this.gains === 2
          ? "trim"
          : `trim${this.gains}`;
    return new FakeGain(this, label);
  });
  createBiquadFilter = vi.fn(() => new FakeBiquad(this));
  createDynamicsCompressor = vi.fn(() => new FakeCompressor(this));
  createMediaStreamSource = vi.fn(() => new FakeSource(this));
  createMediaStreamDestination = vi.fn(() => this.destination);
}

/** Every DeepFilterNet node the noise engine handed back */
const dfnNodes: FakeWorkletNode[] = [];

const noiseApi = (overrides: Partial<StoatNoiseApi> = {}): StoatNoiseApi => ({
  prepare: vi.fn(async (): Promise<NoiseWorkletNode | null> => null),
  prefetch: vi.fn(),
  pending: vi.fn(() => false),
  create: vi.fn((ctx: NoiseAudioContext | null) => {
    const node = new FakeWorkletNode("dfn", ctx as FakeContext);
    dfnNodes.push(node);
    return node as unknown as NoiseWorkletNode;
  }),
  ctx: vi.fn(() => null),
  isReady: vi.fn(() => false),
  isReadyFor: vi.fn(() => false),
  module: null,
  ...overrides,
});

const chainApi = (
  overrides: Partial<StoatNoiseChainApi> = {},
): StoatNoiseChainApi => ({
  load: vi.fn(async () => true),
  after: vi.fn(),
  enabled: vi.fn(() => true),
  ...overrides,
});

const gateApi = (
  overrides: Partial<StoatNoiseChainGateApi> = {},
): StoatNoiseChainGateApi =>
  ({ stop: vi.fn(), ...overrides }) as unknown as StoatNoiseChainGateApi;

const fetchBytes = vi.fn(() =>
  Promise.resolve({
    arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
  }),
);

const options = (context: FakeContext): AudioProcessorOptions =>
  ({
    track: new FakeTrack(),
    audioContext: context as unknown as AudioContext,
  }) as unknown as AudioProcessorOptions;

/** The private members the tests reach for */
interface Internals {
  teardown(): Promise<void>;
  updateNoiseSuppression(context: AudioContext): void;
}

const internals = (processor: VoiceProcessor): Internals =>
  processor as unknown as Internals;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let globals: TestGlobals;

/** The signals behind the settings, and the setters that move them */
interface Settings {
  voice: Voice;
  setNoiseSupression: Setter<NoiseSuppresionState>;
  setVolume: Setter<number>;
}

/**
 * The settings the processor tracks, each test with its own signals so the
 * effects an earlier test left behind stay out of the way
 */
const settings = (): Settings => {
  const [noiseSupression, setNoiseSupression] =
    createSignal<NoiseSuppresionState>("enhanced");
  const [volume, setVolume] = createSignal(1);

  return {
    voice: {
      get inputVolume() {
        return volume();
      },
      get noiseSupression() {
        return noiseSupression();
      },
    } as unknown as Voice,
    setNoiseSupression,
    setVolume,
  };
};

beforeEach(() => {
  globals = { location: { href: `${ORIGIN}/channels/general` } };
  rnnoiseNodes.length = 0;
  dfnNodes.length = 0;
  vi.stubGlobal("window", globals);
  vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  vi.stubGlobal("MediaStream", FakeMediaStream);
  vi.stubGlobal("fetch", fetchBytes);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VoiceProcessor", () => {
  test("wires the whole chain when noise suppression is enhanced", async () => {
    const context = new FakeContext();
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(context.edges).toEqual([
      "gain->destination",
      "highpass->RNNoiseWorklet",
      "RNNoiseWorklet->compressor",
      "compressor->trim",
      "trim->gain",
      "source->highpass",
    ]);
    expect(rnnoiseNodes.length).toBe(1);
    expect(processor.highpassNode?.type).toBe("highpass");
    expect(processor.highpassNode?.frequency.value).toBe(50);
    expect(processor.highpassNode?.Q.value).toBe(Math.SQRT1_2);
    expect(processor.compressorNode?.threshold.value).toBe(-3);
    expect(processor.compressorNode?.knee.value).toBe(0);
    expect(processor.compressorNode?.ratio.value).toBe(20);
    expect(processor.compressorNode?.attack.value).toBe(0.003);
    expect(processor.compressorNode?.release.value).toBe(0.05);
    expect((processor.__stoatTrim as unknown as FakeGain).gain.value).toBe(
      0.794,
    );
    expect(processor.gainNode?.gain.value).toBe(1);
  });

  test("hands the processed track back off the destination", async () => {
    const context = new FakeContext();
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    const destination = processor.destinationNode as unknown as FakeDestination;
    expect(processor.processedTrack).toBe(destination.track);
  });

  test("adds the worklet module, loads the chain and publishes the settings", async () => {
    const context = new FakeContext();
    const chain = chainApi();
    globals.__stoatChain = chain;
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(context.urls).toEqual([WORKLET]);
    expect(chain.load).toHaveBeenCalledWith(
      context as unknown as NoiseChainAudioContext,
    );
    expect(chain.after).toHaveBeenCalledWith(processor, context);
    expect(globals.__stoatVoiceSettings).toBe(voice);
    expect(globals.__stoatVoiceCtx as unknown as FakeContext).toBe(context);
  });

  test("prefers the persistent context over the one LiveKit handed it", async () => {
    const persistent = new FakeContext();
    const livekit = new FakeContext();
    globals.__stoatNoise = noiseApi({
      ctx: vi.fn(() => persistent as unknown as NoiseAudioContext),
    });
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(livekit));

    expect(livekit.edges).toEqual([]);
    expect(persistent.edges).toContain("source->highpass");
    expect(processor.audioContext as unknown as FakeContext).toBe(persistent);
  });

  test("builds the DeepFilterNet node and prepares it when dfn is selected", async () => {
    const context = new FakeContext();
    const noise = noiseApi();
    globals.__stoatNoise = noise;
    const { voice, setNoiseSupression } = settings();
    setNoiseSupression("dfn");
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(noise.create).toHaveBeenCalledWith(
      context as unknown as NoiseAudioContext,
    );
    expect(noise.prepare).toHaveBeenCalledWith(
      context as unknown as NoiseAudioContext,
      true,
    );
    expect(noise.prefetch).toHaveBeenCalledWith(
      context as unknown as NoiseAudioContext,
      true,
    );
    expect(dfnNodes.length).toBe(1);
    expect(context.edges).toContain("highpass->dfn");
    expect(context.edges).toContain("dfn->compressor");
    expect(processor.noiseSuppressionNode).toBe(dfnNodes[0]);
  });

  test("restarts on the context it already has", async () => {
    const context = new FakeContext();
    const other = new FakeContext();
    const noise = noiseApi();
    const chain = chainApi();
    globals.__stoatNoise = noise;
    globals.__stoatChain = chain;
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));
    await processor.restart(options(other));

    // the load, the prefetch and the rebuild all point at the old context
    expect(chain.load).toHaveBeenLastCalledWith(
      context as unknown as NoiseChainAudioContext,
    );
    expect(noise.prefetch).toHaveBeenLastCalledWith(
      context as unknown as NoiseAudioContext,
      false,
      expect.any(Function),
    );
    // build() takes the options it was handed, so the chain lands in the new one
    expect(other.edges).toContain("source->highpass");
    expect(processor.audioContext as unknown as FakeContext).toBe(other);
  });

  test("leaves source -> gain when noise suppression is off", async () => {
    const context = new FakeContext();
    const { voice, setNoiseSupression } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));
    setNoiseSupression("disabled");
    await processor.restart(options(context));

    // the gain node keeps the label it was created with, however often the chain rebuilt
    const gain = processor.gainNode as unknown as FakeNode;
    expect(context.edges).toEqual([
      `${gain.label}->destination`,
      `source->${gain.label}`,
    ]);
    expect(processor.highpassNode).toBeUndefined();
    expect(processor.noiseSuppressionNode).toBeUndefined();
    expect(processor.compressorNode).toBeUndefined();
    expect(processor.__stoatTrim).toBeUndefined();
  });

  test("tears the chain down", async () => {
    const context = new FakeContext();
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));
    await internals(processor).teardown();

    expect(context.edges).toEqual([]);
    expect(processor.sourceNode).toBeUndefined();
    expect(processor.highpassNode).toBeUndefined();
    expect(processor.noiseSuppressionNode).toBeUndefined();
    expect(processor.compressorNode).toBeUndefined();
    expect(processor.__stoatTrim).toBeUndefined();
    expect(processor.gainNode).toBeUndefined();
    expect(processor.destinationNode).toBeUndefined();
  });

  test("follows the input volume setting", async () => {
    const context = new FakeContext();
    const { voice, setVolume } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));
    setVolume(0.5);
    await settle();

    expect(processor.gainNode?.gain.value).toBe(0.5);
  });

  test("rebuilds when noise suppression moves to or from enhanced or dfn", async () => {
    const context = new FakeContext();
    const chain = chainApi();
    globals.__stoatNoise = noiseApi();
    globals.__stoatChain = chain;
    const { voice, setNoiseSupression } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));
    expect(chain.after).toHaveBeenCalledTimes(1);

    setNoiseSupression("browser");
    await settle();
    expect(chain.after).toHaveBeenCalledTimes(2);

    setNoiseSupression("disabled");
    await settle();
    expect(chain.after).toHaveBeenCalledTimes(2);

    setNoiseSupression("dfn");
    await settle();
    expect(chain.after).toHaveBeenCalledTimes(3);
    expect(processor.noiseSuppressionNode).toBe(dfnNodes[0]);
  });

  test("publishes unfiltered audio when the filter fails", async () => {
    const context = new FakeContext();
    const { voice, setNoiseSupression } = settings();
    setNoiseSupression("dfn");
    globals.__stoatNoise = noiseApi({
      create: vi.fn(() => {
        throw new Error("boom");
      }),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(warn).toHaveBeenCalledWith(
      "stoat-nc: noise filter failed, keeping unfiltered audio",
      expect.any(Error),
    );
    expect(context.edges).toEqual(["gain->destination", "source->gain"]);
  });

  test("says the filter is still loading when DeepFilterNet is pending", async () => {
    const context = new FakeContext();
    const { voice, setNoiseSupression } = settings();
    setNoiseSupression("dfn");
    globals.__stoatNoise = noiseApi({
      pending: vi.fn(() => true),
      create: vi.fn(() => {
        throw new Error("boom");
      }),
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(log).toHaveBeenCalledWith(
      "stoat-nc: DeepFilterNet still loading, publishing unfiltered audio",
      expect.any(Error),
    );
    expect(context.edges).toEqual(["gain->destination", "source->gain"]);
  });

  test("hooks the RNNoise port to stamp when it started producing audio", async () => {
    const context = new FakeContext();
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    const node = processor.noiseSuppressionNode as unknown as FakeWorkletNode;
    expect(node.__stoatReadyHooked).toBe(true);
    expect(node.port.onmessage).toBeTypeOf("function");
    expect(globals.__stoatNoiseReadyAt).toBeUndefined();

    node.port.onmessage?.({ data: { event: "ready" } });
    expect(globals.__stoatNoiseReadyAt).toBeTypeOf("number");
  });

  test("stamps warm when DeepFilterNet is already ready", async () => {
    const context = new FakeContext();
    const { voice, setNoiseSupression } = settings();
    setNoiseSupression("dfn");
    globals.__stoatNoise = noiseApi({ isReady: vi.fn(() => true) });
    const processor = new VoiceProcessor(voice);

    await processor.init(options(context));

    expect(globals.__stoatNoiseReadyAt).toBeTypeOf("number");
    expect(globals.__stoatNoiseWarmAt).toBe(globals.__stoatNoiseReadyAt);
  });

  test("destroys the limiter, the gate and the processed track", async () => {
    const context = new FakeContext();
    const { voice } = settings();
    const processor = new VoiceProcessor(voice);
    await processor.init(options(context));

    const limiter = new FakeWorkletNode("limiter", context);
    const limiterDest = new FakeDestination("limiter-dest", context);
    const gate = new FakeWorkletNode("gate", context);
    processor.__stoatLimiter = limiter as unknown as NoiseChainWorkletNode;
    processor.__stoatLimiterDest =
      limiterDest as unknown as NoiseChainAudioNode;
    processor.__stoatGate = gate as unknown as NoiseChainWorkletNode;
    processor.__stoatGateDest =
      context.destination as unknown as NoiseChainAudioNode;
    globals.__stoatGate = gateApi();

    await processor.destroy();

    expect(limiter.port.postMessage).toHaveBeenCalledWith({ type: "stop" });
    expect(globals.__stoatGate?.stop).toHaveBeenCalledWith(
      gate as unknown as NoiseChainWorkletNode,
    );
    expect((processor.processedTrack as unknown as FakeTrack).stopped).toBe(
      true,
    );
    expect(context.edges).toEqual([]);
    expect(processor.__stoatLimiter).toBeNull();
    expect(processor.__stoatLimiterDest).toBeNull();
    expect(processor.__stoatGate).toBeNull();
    expect(processor.__stoatGateDest).toBeNull();
    expect(processor.audioContext).toBeUndefined();
  });
});
