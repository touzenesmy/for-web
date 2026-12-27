/**
 * The noise chain and gate runtime, against fake audio contexts, worklet nodes,
 * ports, storage, media devices, fetches and compiles: no browser, no wasm, no
 * network. The clock is virtual, so the 2000 ms window a preview gate yields to a
 * call gate over, and every `at` stamp, run without waiting.
 */

import { describe, expect, test } from "vitest";
import type {
  NoiseChain,
  NoiseChainAudioContext,
  NoiseChainAudioNode,
  NoiseChainBiquadNode,
  NoiseChainCompile,
  NoiseChainConsole,
  NoiseChainFetch,
  NoiseChainGainNode,
  NoiseChainGateMeta,
  NoiseChainMediaConstraints,
  NoiseChainMediaDevices,
  NoiseChainMediaStream,
  NoiseChainMessageEvent,
  NoiseChainNoiseView,
  NoiseChainPort,
  NoiseChainProcessor,
  NoiseChainStorage,
  NoiseChainTrack,
  NoiseChainWorkletNode,
  NoiseChainWorkletOptions,
} from "./noiseChain";
import { createNoiseChain } from "./noiseChain";
import type { StoatNoiseChainGlobals } from "./stoatNoiseChain";
import { createStoatNoiseChainInstaller } from "./stoatNoiseChain";

/** One edge the chain made, from the node that made it to the node it reached */
type Edge = [NoiseChainAudioNode, NoiseChainAudioNode];

/** A gate report, the shape the worklets post back */
type Report = NonNullable<NoiseChainMessageEvent["data"]>;

/** The RNNoise bytes the fake fetch hands back */
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d]).buffer;

/** The module the fake compile hands back */
const MODULE = { name: "rnnoise" };

/** A worklet port: keeps `onmessage`, and records every `postMessage` */
class FakePort implements NoiseChainPort {
  onmessage: ((e: NoiseChainMessageEvent) => void) | null = null;
  sent: unknown[] = [];

  postMessage(message: unknown): void {
    this.sent.push(message);
  }
}

/** An audio node that records every edge it makes, in order */
class FakeNodeBase implements NoiseChainAudioNode {
  readonly log: Edge[];
  disconnects = 0;

  constructor(log: Edge[]) {
    this.log = log;
  }

  connect(target: NoiseChainAudioNode): void {
    this.log.push([this, target]);
  }

  disconnect(): void {
    this.disconnects++;
  }
}

/** An RNNoise node the fake noise engine hands back */
class DfnNode extends FakeNodeBase implements NoiseChainWorkletNode {
  context: NoiseChainAudioContext;
  port = new FakePort();
  onprocessorerror: ((e: unknown) => void) | null = null;
  __stoatGateMeta: NoiseChainGateMeta | null = null;

  constructor(ctx: NoiseChainAudioContext, log: Edge[]) {
    super(log);
    this.context = ctx;
  }
}

/** A gain node, as far as the chain sets it */
class FakeGainNode extends FakeNodeBase implements NoiseChainGainNode {
  gain = { value: 1 };
}

/** A biquad filter, as far as the preview highpass sets it */
class FakeBiquadNode extends FakeNodeBase implements NoiseChainBiquadNode {
  type = "";
  frequency = { value: 0 };
  Q = { value: 0 };
}

/** A worklet node: a port that keeps `onmessage`, and the meta block */
class FakeWorkletNode extends FakeNodeBase implements NoiseChainWorkletNode {
  context: NoiseChainAudioContext;
  port = new FakePort();
  onprocessorerror: ((e: unknown) => void) | null = null;
  __stoatGateMeta: NoiseChainGateMeta | null = null;
  name: string;
  options: NoiseChainWorkletOptions;

  constructor(
    ctx: NoiseChainAudioContext,
    name: string,
    options: NoiseChainWorkletOptions,
    log: Edge[] = [],
  ) {
    super(log);
    this.context = ctx;
    this.name = name;
    this.options = options;
  }
}

/** An audio context: mutable state, recorded worklet URLs, counted resume/close */
class FakeCtx implements NoiseChainAudioContext {
  state: string;
  urls: string[] = [];
  failModule = false;
  resumed = 0;
  closed = 0;
  gains: FakeGainNode[] = [];
  biquads: FakeBiquadNode[] = [];
  sources: FakeNodeBase[] = [];
  streams: unknown[] = [];
  destination: FakeNodeBase;
  audioWorklet = {
    addModule: (url: string): Promise<unknown> => {
      this.urls.push(url);
      return this.failModule
        ? Promise.reject(new Error(`no module for ${url}`))
        : Promise.resolve(undefined);
    },
  };
  readonly log: Edge[];

  constructor(log: Edge[], state = "running") {
    this.log = log;
    this.state = state;
    this.destination = new FakeNodeBase(log);
  }

  resume(): Promise<unknown> {
    this.resumed++;
    return Promise.resolve(undefined);
  }

  close(): Promise<unknown> {
    this.closed++;
    return Promise.resolve(undefined);
  }

  createGain(): FakeGainNode {
    const gain = new FakeGainNode(this.log);
    this.gains.push(gain);
    return gain;
  }

  createBiquadFilter(): FakeBiquadNode {
    const filter = new FakeBiquadNode(this.log);
    this.biquads.push(filter);
    return filter;
  }

  createMediaStreamSource(stream: unknown): FakeNodeBase {
    const source = new FakeNodeBase(this.log);
    this.sources.push(source);
    this.streams.push(stream);
    return source;
  }
}

/** The kill switches, `localStorage` */
class FakeStorage implements NoiseChainStorage {
  values: Record<string, string> = {};

  getItem(key: string): string | null {
    return this.values[key] ?? null;
  }
}

/** A mic track the preview stops */
class FakeTrack implements NoiseChainTrack {
  readyState = "live";
  stopped = 0;

  stop(): void {
    this.stopped++;
  }
}

/** The stream `getUserMedia` hands back */
class FakeStream implements NoiseChainMediaStream {
  tracks: NoiseChainTrack[];

  constructor(tracks: NoiseChainTrack[]) {
    this.tracks = tracks;
  }

  getAudioTracks(): NoiseChainTrack[] {
    return this.tracks;
  }
}

/** The media devices the preview reads */
class FakeDevices implements NoiseChainMediaDevices {
  calls: NoiseChainMediaConstraints[] = [];
  private queue: NoiseChainTrack[][];

  constructor(queue: NoiseChainTrack[][]) {
    this.queue = queue;
  }

  getUserMedia(
    constraints: NoiseChainMediaConstraints,
  ): Promise<NoiseChainMediaStream> {
    this.calls.push(constraints);
    const tracks = this.queue.shift();
    if (!tracks) return Promise.reject(new Error("preview: no media devices"));
    return Promise.resolve(new FakeStream(tracks));
  }
}

/** Whether one exact edge exists */
function hasEdge(
  log: Edge[],
  from: NoiseChainAudioNode,
  to: NoiseChainAudioNode,
): boolean {
  return log.some(([f, t]) => f === from && t === to);
}

/** Deliver a report to a node's port */
function report(node: NoiseChainWorkletNode, data?: Report): void {
  node.port.onmessage?.({ data });
}

/** Crash a node's processor */
function crash(node: NoiseChainWorkletNode): void {
  node.onprocessorerror?.(new Error("processorerror"));
}

/** The last message a node's port received */
function lastMessage(node: FakeWorkletNode): unknown {
  const sent = node.port.sent;
  return sent[sent.length - 1];
}

/** The preview's mic track, typed the way the tests stop it */
function previewTrack(chain: NoiseChain): FakeTrack | undefined {
  return chain.preview()?.track as FakeTrack | undefined;
}

/** The gate nodes among everything the chain built */
function gateNodes(nodes: FakeWorkletNode[]): FakeWorkletNode[] {
  return nodes.filter((node) => node.name === "stoat-gate");
}

/** The limiter nodes among everything the chain built */
function limiterNodes(nodes: FakeWorkletNode[]): FakeWorkletNode[] {
  return nodes.filter((node) => node.name === "stoat-limiter");
}

/** Let every pending microtask and macrotask in the chain settle */
async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

interface HarnessOptions {
  /** Fetch the RNNoise bytes through the fake fetch */
  fetchFails?: boolean;
  /** Compile the bytes through the fake compile */
  compileFails?: boolean;
  /** Hand the preview a `window.__stoatNoise` view */
  noise?: boolean;
}

interface Harness {
  chain: NoiseChain;
  globals: StoatNoiseChainGlobals;
  storage: FakeStorage;
  edges: Edge[];
  ctxs: FakeCtx[];
  nodes: FakeWorkletNode[];
  /** The DFN nodes the fake noise engine handed back */
  dfns: DfnNode[];
  builds: {
    ctx: NoiseChainAudioContext;
    name: string;
    options: NoiseChainWorkletOptions;
  }[];
  warns: [string, unknown][];
  errors: [string, unknown][];
  fetches: string[];
  compiles: ArrayBuffer[];
  streamCalls: NoiseChainTrack[][];
  devices: FakeDevices | undefined;
  /** The settings object published as `__stoatVoiceSettings` */
  settings: Record<string, unknown>;
  /** Advance the virtual clock */
  advance(ms: number): void;
  at(): number;
  /** A processor wired to a context, with the nodes the tests assert against */
  makeProcessor(
    ctx: FakeCtx,
    options?: {
      filter?: boolean;
      compressor?: boolean;
      source?: boolean;
      trim?: boolean;
    },
  ): NoiseChainProcessor & {
    gainNode: FakeNodeBase;
    destinationNode: FakeNodeBase;
    noiseSuppressionNode?: FakeNodeBase;
    compressorNode?: FakeNodeBase;
    sourceNode?: FakeNodeBase;
    trimNode?: FakeNodeBase;
  };
  makeCtx(state?: string): FakeCtx;
}

/** The chain, wired to fakes; every dep the chain reads is recorded */
function createHarness(options: HarnessOptions = {}): Harness {
  const globals: StoatNoiseChainGlobals = {};
  const edges: Edge[] = [];
  const ctxs: FakeCtx[] = [];
  const nodes: FakeWorkletNode[] = [];
  const builds: Harness["builds"] = [];
  const warns: [string, unknown][] = [];
  const errors: [string, unknown][] = [];
  const fetches: string[] = [];
  const compiles: ArrayBuffer[] = [];
  const streamCalls: NoiseChainTrack[][] = [];
  const settings: Record<string, unknown> = {};
  globals.__stoatVoiceSettings = settings;
  let time = 0;
  let devices: FakeDevices | undefined = undefined;
  const consoleRecorder: NoiseChainConsole = {
    warn: (message, detail) => warns.push([message, detail]),
    error: (message, detail) => errors.push([message, detail]),
  };
  const storage = new FakeStorage();
  const fetchFn: NoiseChainFetch = async (url) => {
    fetches.push(url);
    if (options.fetchFails) throw new Error("offline");
    return { arrayBuffer: async () => WASM };
  };
  const compile: NoiseChainCompile = async (bytes) => {
    compiles.push(bytes);
    if (options.compileFails) throw new Error("bad wasm");
    return MODULE;
  };
  const dfns: DfnNode[] = [];
  const noiseView: NoiseChainNoiseView = {
    prepare: async (ctx: NoiseChainAudioContext) => {
      const node = new DfnNode(ctx, edges);
      dfns.push(node);
      return node;
    },
    create: (ctx: NoiseChainAudioContext) => {
      const node = new DfnNode(ctx, edges);
      dfns.push(node);
      return node;
    },
    module: MODULE,
  };

  const chain = createNoiseChain({
    globals: () => globals,
    storage,
    createWorkletNode: (ctx, name, nodeOptions) => {
      builds.push({ ctx, name, options: nodeOptions });
      const node = new FakeWorkletNode(ctx, name, nodeOptions, edges);
      nodes.push(node);
      return node;
    },
    createAudioContext: () => {
      const ctx = new FakeCtx(edges);
      ctxs.push(ctx);
      return ctx;
    },
    mediaDevices: () => devices,
    mediaStream: (tracks) => {
      streamCalls.push(tracks);
      return new FakeStream(tracks);
    },
    compile,
    fetch: fetchFn,
    noise: () => (options.noise ? noiseView : null),
    now: () => time,
    console: consoleRecorder,
  });

  return {
    chain,
    globals,
    storage,
    edges,
    ctxs,
    nodes,
    dfns,
    builds,
    warns,
    errors,
    fetches,
    compiles,
    streamCalls,
    get devices(): FakeDevices | undefined {
      return devices;
    },
    set devices(value: FakeDevices | undefined) {
      devices = value;
    },
    settings,
    advance: (ms: number) => {
      time += ms;
    },
    at: () => time,
    makeProcessor: (ctx, options2 = {}) => {
      const p: NoiseChainProcessor & {
        gainNode: FakeNodeBase;
        destinationNode: FakeNodeBase;
        noiseSuppressionNode?: FakeNodeBase;
        compressorNode?: FakeNodeBase;
        sourceNode?: FakeNodeBase;
        trimNode?: FakeNodeBase;
      } = {
        gainNode: new FakeNodeBase(edges),
        destinationNode: ctx.destination,
        audioContext: ctx,
      };
      if (options2.filter) p.noiseSuppressionNode = new FakeNodeBase(edges);
      if (options2.compressor) p.compressorNode = new FakeNodeBase(edges);
      if (options2.source) p.sourceNode = new FakeNodeBase(edges);
      if (options2.trim) {
        const trimNode = new FakeNodeBase(edges);
        p.__stoatTrim = trimNode;
        p.trimNode = trimNode;
      }
      return p;
    },
    makeCtx: (state?: string) => {
      const ctx = new FakeCtx(edges, state);
      ctxs.push(ctx);
      return ctx;
    },
  };
}

describe("load and loadGate", () => {
  test("registers the limiter module once per context", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    expect(await h.chain.load(ctx)).toBe(true);
    expect(ctx.urls).toEqual(["/audio/stoat-limiter-worklet.js"]);
    expect(await h.chain.load(ctx)).toBe(true);
    expect(ctx.urls).toHaveLength(1);
  });

  test("registers the gate module once per context", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    expect(await h.chain.loadGate(ctx)).toBe(true);
    expect(ctx.urls).toEqual(["/audio/stoat-gate-worklet.js"]);
    expect(await h.chain.loadGate(ctx)).toBe(true);
    expect(ctx.urls).toHaveLength(1);
  });

  test("returns false without a context", async () => {
    const h = createHarness();
    expect(await h.chain.load(null)).toBe(false);
    expect(await h.chain.loadGate(null)).toBe(false);
  });

  test("returns false when the kill switch is off", async () => {
    const h = createHarness();
    h.storage.values["stoat.limiter"] = "off";
    h.storage.values["stoat.gate"] = "off";
    const ctx = h.makeCtx();
    expect(h.chain.enabled()).toBe(false);
    expect(h.chain.gateEnabled()).toBe(false);
    expect(await h.chain.load(ctx)).toBe(false);
    expect(await h.chain.loadGate(ctx)).toBe(false);
    expect(ctx.urls).toHaveLength(0);
  });

  test("warns and resolves false when the limiter module fails", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    ctx.failModule = true;
    expect(await h.chain.load(ctx)).toBe(false);
    expect(h.warns).toHaveLength(1);
    expect(h.warns[0]?.[0]).toBe(
      "stoat-chain: limiter module did not load, keeping the old chain",
    );
    expect(ctx.urls).toHaveLength(1);
  });

  test("warns and marks the context down when the gate module fails", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    ctx.failModule = true;
    expect(await h.chain.loadGate(ctx)).toBe(false);
    expect(h.warns[0]?.[0]).toBe(
      "stoat-chain: gate module did not load, wiring without it",
    );
    // the context stays down: after() does not retry the module on every call,
    // it only brings up the limiter it has not loaded yet
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    expect(gateNodes(h.nodes)).toHaveLength(0);
    expect(ctx.urls).toEqual([
      "/audio/stoat-gate-worklet.js",
      "/audio/stoat-limiter-worklet.js",
    ]);
    expect(h.warns).toHaveLength(2);
    expect(h.warns[1]?.[0]).toBe(
      "stoat-chain: limiter module did not load, keeping the old chain",
    );
  });
});

describe("after", () => {
  test("does nothing without a processor", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    h.chain.after(null, ctx);
    h.chain.after(undefined, ctx);
    expect(h.nodes).toHaveLength(0);
  });

  test("does nothing without a gain node or a destination", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    h.chain.after({ gainNode: null, destinationNode: ctx.destination }, ctx);
    h.chain.after(
      { gainNode: new FakeNodeBase(h.edges), destinationNode: null },
      ctx,
    );
    expect(h.nodes).toHaveLength(0);
  });

  test("does nothing without a context, or for another context", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const other = h.makeCtx();
    const p = h.makeProcessor(ctx);
    h.chain.after(p, null);
    h.chain.after(p, other);
    expect(h.nodes).toHaveLength(0);
    expect(h.chain.status()[0]).toBeUndefined();
  });

  test("wires the limiter and the gate around a filtered mic", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, {
      filter: true,
      compressor: true,
      trim: true,
    });
    const gain = p.gainNode;
    const dest = p.destinationNode;
    const ns = p.noiseSuppressionNode;
    const comp = p.compressorNode;
    const trim = p.trimNode;
    await h.chain.load(ctx);
    await h.chain.loadGate(ctx);
    h.chain.after(p, ctx);

    const lim = limiterNodes(h.nodes)[0];
    const gate = gateNodes(h.nodes)[0];
    expect(lim).toBeDefined();
    expect(gate).toBeDefined();
    // gain -> limiter -> destination, the limiter last before the destination
    expect(hasEdge(h.edges, gain, lim!)).toBe(true);
    expect(hasEdge(h.edges, lim!, dest)).toBe(true);
    // the filter's exit feeds the gate, and the gate feeds Input Volume
    expect(hasEdge(h.edges, ns!, gate!)).toBe(true);
    expect(hasEdge(h.edges, gate!, gain)).toBe(true);
    // the limiter cuts the comp and trim edges; the gate feeds the limiter direct
    expect(h.edges.some(([f]) => f === comp)).toBe(false);
    expect(h.edges.some(([f]) => f === trim)).toBe(false);
    expect(h.chain.status()[0]?.state).toBe("LIVE");
  });

  test("feeds the gate from the source when there is no filter", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    const src = p.sourceNode;
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    expect(hasEdge(h.edges, src!, gate!)).toBe(true);
  });

  test("keeps the legacy comp and trim edges when the limiter is off", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    h.storage.values["stoat.limiter"] = "off";
    const p = h.makeProcessor(ctx, {
      filter: true,
      compressor: true,
      trim: true,
    });
    const gain = p.gainNode;
    const dest = p.destinationNode;
    const comp = p.compressorNode;
    const trim = p.trimNode;
    const ns = p.noiseSuppressionNode;
    h.chain.after(p, ctx);
    await flush();
    expect(limiterNodes(h.nodes)).toHaveLength(0);
    expect(hasEdge(h.edges, gain, dest)).toBe(true);
    expect(hasEdge(h.edges, comp!, trim!)).toBe(true);
    expect(hasEdge(h.edges, trim!, gain)).toBe(true);
    expect(hasEdge(h.edges, ns!, gateNodes(h.nodes)[0])).toBe(true);
  });

  test("leaves the legacy chain untouched when both kill switches are off", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    h.storage.values["stoat.limiter"] = "off";
    h.storage.values["stoat.gate"] = "off";
    const p = h.makeProcessor(ctx, { filter: true });
    h.chain.after(p, ctx);
    expect(h.nodes).toHaveLength(0);
    expect(h.chain.chainStatus().send.active).toBe(false);
    expect(ctx.urls).toHaveLength(0);
  });

  test("waits for the modules, then rewires", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    expect(h.chain.status()).toHaveLength(0);
    await flush();
    expect(ctx.urls).toEqual([
      "/audio/stoat-limiter-worklet.js",
      "/audio/stoat-gate-worklet.js",
    ]);
    expect(gateNodes(h.nodes)).toHaveLength(1);
    expect(h.chain.chainStatus().send.active).toBe(true);
    expect(h.chain.chainStatus().send.fallback).toBeNull();
  });

  test("reuses a limiter whose destination still matches", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const first = limiterNodes(h.nodes)[0];
    h.chain.after(p, ctx);
    const second = limiterNodes(h.nodes)[0];
    expect(second).toBe(first);
    expect(h.chain.chainStatus().send.active).toBe(true);
  });

  test("rebuilds and stops the old limiter when the destination moved", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const first = limiterNodes(h.nodes)[0];
    const moved = new FakeNodeBase(h.edges);
    p.destinationNode = moved;
    h.chain.after(p, ctx);
    await flush();
    const second = limiterNodes(h.nodes)[1];
    expect(second).not.toBe(first);
    expect(first.port.sent).toEqual([{ type: "stop" }]);
    expect(hasEdge(h.edges, second!, moved)).toBe(true);
  });

  test("bypasses a crashed limiter", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    const gain = p.gainNode;
    const dest = p.destinationNode;
    h.chain.after(p, ctx);
    await flush();
    const lim = limiterNodes(h.nodes)[0];
    crash(lim!);
    expect(h.errors[0]?.[0]).toBe("stoat-chain: limiter crashed, bypassing it");
    expect(hasEdge(h.edges, gain, dest)).toBe(true);
    expect(h.chain.chainStatus().send.active).toBe(false);
    expect(h.chain.chainStatus().send.fallback).toBe("limiter crashed");
    expect(h.chain.chainStatus().send.errors).toBe(1);
  });

  test("bypasses a crashed gate", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    const src = p.sourceNode;
    const gain = p.gainNode;
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    crash(gate!);
    expect(h.errors[0]?.[0]).toBe("stoat-chain: gate crashed, bypassing it");
    expect(hasEdge(h.edges, src!, gain)).toBe(true);
    expect(gate!.__stoatGateMeta?.state).toBe("BYPASSED");
    expect(h.chain.chainStatus().gate.errors).toBe(1);
  });

  test("stops the preview when a call connects", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    expect(h.chain.preview()).not.toBeNull();
    const track = previewTrack(h.chain);
    h.chain.after(p, ctx);
    expect(h.chain.preview()).toBeNull();
    expect(track?.stopped).toBe(1);
  });

  test("stops an old gate node when the gate turns off", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    expect(h.chain.registry.size).toBe(1);
    h.storage.values["stoat.gate"] = "off";
    h.chain.after(p, ctx);
    await flush();
    expect(p.__stoatGate).toBeNull();
    expect(p.__stoatGateDest).toBeNull();
    expect(lastMessage(gate)).toEqual({ type: "stop" });
    expect(gate.__stoatGateMeta?.state).toBe("STOPPED");
    expect(h.chain.registry.size).toBe(0);
    expect(hasEdge(h.edges, p.sourceNode!, p.gainNode)).toBe(true);
  });
});

describe("attach", () => {
  test("does nothing without a context", () => {
    const h = createHarness();
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(null, gain);
    expect(h.edges).toHaveLength(0);
  });

  test("connects the gain to the destination straight away", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(ctx, gain);
    expect(hasEdge(h.edges, gain, ctx.destination)).toBe(true);
    expect(limiterNodes(h.nodes)).toHaveLength(0);
  });

  test("inserts the limiter once its module is up", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(ctx, gain);
    await flush();
    const lim = limiterNodes(h.nodes)[0];
    expect(lim).toBeDefined();
    expect(hasEdge(h.edges, lim!, ctx.destination)).toBe(true);
    expect(hasEdge(h.edges, gain, lim!)).toBe(true);
    expect(h.chain.chainStatus().playback.inserted).toBe(1);
  });

  test("inserts a playback limiter with the playback options", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(ctx, gain);
    await flush();
    const build = h.builds.find((b) => b.name === "stoat-limiter");
    expect(build?.options).toEqual({
      numberOfInputs: 1,
      numberOfOutputs: 1,
      processorOptions: { ceilingDb: -1, lookaheadMs: 5, releaseMs: 150 },
    });
  });

  test("skips a closed context", async () => {
    const h = createHarness();
    const ctx = h.makeCtx("closed");
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(ctx, gain);
    await flush();
    expect(limiterNodes(h.nodes)).toHaveLength(0);
    expect(h.chain.chainStatus().playback.inserted).toBe(0);
  });

  test("skips the insert when the module failed", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    ctx.failModule = true;
    const gain = new FakeNodeBase(h.edges);
    h.chain.attach(ctx, gain);
    await flush();
    expect(limiterNodes(h.nodes)).toHaveLength(0);
    expect(h.warns.some((w) => w[0].includes("limiter module"))).toBe(true);
  });
});

describe("apply", () => {
  test("clamps the threshold into the window", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    // after() re-enters once per module load, so the wiring configured the gate twice
    expect(gate.port.sent).toHaveLength(2);

    expect(h.chain.apply({ inputSensitivityDb: -95 })).toEqual({
      thresholdDb: -80,
      enabled: false,
      ptt: false,
    });
    expect(lastMessage(gate)).toEqual({
      type: "stoat-gate-config",
      thresholdDb: -80,
      enabled: false,
      ptt: false,
    });
    expect(gate.__stoatGateMeta?.state).toBe("OFF");

    expect(h.chain.apply({ inputSensitivityDb: -5 })).toEqual({
      thresholdDb: -10,
      enabled: true,
      ptt: false,
    });
    expect(gate.__stoatGateMeta?.state).toBe("LIVE");
  });

  test("defaults a non-finite or missing threshold", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    expect(h.chain.apply({ inputSensitivityDb: "loud" }).thresholdDb).toBe(-60);
    expect(h.chain.apply({}).thresholdDb).toBe(-60);
    // Number(null) is 0: finite, so it clamps into the window instead of defaulting
    expect(h.chain.apply({ inputSensitivityDb: null }).thresholdDb).toBe(-10);
  });

  test("reads PTT and the upstream filter", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    h.chain.apply({
      inputMode: "push_to_talk",
      noiseSupression: "dfn",
      inputSensitivityDb: -40,
    });
    expect(lastMessage(gate)).toEqual({
      type: "stoat-gate-config",
      thresholdDb: -40,
      enabled: true,
      ptt: true,
    });
    expect(gate.__stoatGateMeta?.upstream).toBe("dfn");
    expect(gate.__stoatGateMeta?.ptt).toBe(true);
  });

  test("reads the store shapes", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);

    h.globals.__stoatVoiceStore = { get: () => ({ inputSensitivityDb: -30 }) };
    expect(h.chain.apply().thresholdDb).toBe(-30);

    h.globals.__stoatVoiceStore = null;
    h.globals.__stoatVoiceSettings = { inputSensitivityDb: -25 };
    expect(h.chain.apply().thresholdDb).toBe(-25);

    h.globals.__stoatVoiceSettings = null;
    expect(
      h.chain.apply({ get: () => ({ inputSensitivityDb: -20 }) }).thresholdDb,
    ).toBe(-20);
  });

  test("reads a store that throws as its raw shape", () => {
    const h = createHarness();
    h.globals.__stoatVoiceStore = {
      get() {
        throw new Error("nope");
      },
      inputSensitivityDb: -15,
    } as unknown as { get(): unknown };
    expect(h.chain.apply().thresholdDb).toBe(-15);
  });
});

describe("reports", () => {
  test("a limiter report updates the send counters", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const lim = limiterNodes(h.nodes)[0];
    report(lim!, { type: "stoat-limiter", reductionDb: -3, overs: 0, nan: 0 });
    expect(h.chain.chainStatus().send.reductionDb).toBe(-3);
    expect(h.chain.chainStatus().send.overs).toBe(0);
    report(lim!, { type: "stoat-limiter", reductionDb: 4 });
    expect(h.chain.chainStatus().send.reductionDb).toBe(0);
    report(lim!, { type: "stoat-limiter", overs: 2 });
    expect(h.chain.chainStatus().send.overs).toBe(2);
    report(lim!, { type: "stoat-limiter", nan: 1 });
    expect(h.chain.chainStatus().send.nan).toBe(1);
  });

  test("ignores a report of another type", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const lim = limiterNodes(h.nodes)[0];
    report(lim!, { type: "stoat-gate", reductionDb: -3 });
    report(lim!, undefined);
    expect(h.chain.chainStatus().send.reductionDb).toBe(0);
    expect(h.chain.chainStatus().send.lastReportAgoMs).toBeNull();
  });

  test("a gate report publishes the meter as the call source", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    h.advance(1000);
    report(gate!, {
      type: "stoat-gate",
      levelDb: -34,
      open: true,
      gainDb: -6,
      nan: 0,
    });
    expect(h.chain.meter).toEqual({
      source: "call",
      enabled: true,
      levelDb: -34,
      open: true,
      gainDb: -6,
      at: 1000,
    });
    expect(h.chain.chainStatus().gate.lastReportAgoMs).toBe(0);
    expect(gate.__stoatGateMeta?.levelDb).toBe(-34);
  });

  test("a preview gate yields to a call gate for 2000 ms", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    h.advance(100);
    report(gate!, { type: "stoat-gate", levelDb: -30 });
    expect(h.chain.meter.source).toBe("call");
    gate.__stoatGateMeta!.kind = "preview";
    h.advance(1999);
    report(gate!, { type: "stoat-gate", levelDb: -21 });
    expect(h.chain.meter.levelDb).toBe(-30);
    h.advance(2);
    report(gate!, { type: "stoat-gate", levelDb: -22 });
    expect(h.chain.meter.source).toBe("preview");
    expect(h.chain.meter.levelDb).toBe(-22);
  });
});

describe("status and chainStatus", () => {
  test("reports every live gate node", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    h.chain.apply({ inputSensitivityDb: -45, inputMode: "push_to_talk" });
    expect(h.chain.status()).toEqual([
      {
        active: true,
        state: "LIVE",
        thresholdDb: -45,
        enabled: true,
        ptt: true,
        levelDb: -120,
        open: false,
        gainDb: 0,
        nan: 0,
      },
    ]);
    expect(gate.__stoatGateMeta?.thresholdDb).toBe(-45);
  });

  test("reports a node without a meta block as undefined", () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const node = new FakeWorkletNode(ctx, "stoat-gate", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
    });
    h.chain.registry.add(node);
    expect(h.chain.status()).toEqual([
      {
        active: true,
        state: undefined,
        thresholdDb: undefined,
        enabled: undefined,
        ptt: undefined,
        levelDb: undefined,
        open: undefined,
        gainDb: undefined,
        nan: undefined,
      },
    ]);
  });

  test("shapes the whole status object", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    h.advance(500);
    report(gateNodes(h.nodes)[0], { type: "stoat-gate", levelDb: -30 });
    h.advance(500);
    expect(h.chain.chainStatus()).toEqual({
      enabled: true,
      send: {
        active: true,
        fallback: null,
        reductionDb: 0,
        overs: 0,
        nan: 0,
        errors: 0,
        last: 0,
        lastReportAgoMs: null,
      },
      playback: {
        inserted: 0,
        reductionDb: 0,
        overs: 0,
        nan: 0,
        errors: 0,
        last: 0,
        lastReportAgoMs: null,
      },
      gate: {
        enabled: true,
        nodes: 1,
        errors: 0,
        lastReportAgoMs: 500,
      },
    });
  });
});

describe("startPreview and stopPreview", () => {
  test("records the error when there are no media devices", async () => {
    const h = createHarness();
    await h.chain.startPreview();
    const pv = h.chain.preview();
    expect(pv?.error).toBe("preview: no media devices");
    expect(h.chain.preview()).not.toBeNull();
  });

  test("records the error when there is no audio track", async () => {
    const h = createHarness();
    h.devices = new FakeDevices([[]]);
    await h.chain.startPreview();
    expect(h.chain.preview()?.error).toBe("preview: no audio track");
  });

  test("asks for the mic with the store's constraints", async () => {
    const h = createHarness();
    h.settings.preferredAudioInputDevice = "mic-1";
    h.settings.noiseSupression = "browser";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    expect(h.devices?.calls).toHaveLength(1);
    expect(h.devices?.calls[0]).toEqual({
      audio: {
        echoCancellation: true,
        autoGainControl: true,
        noiseSuppression: true,
        voiceIsolation: true,
        deviceId: "mic-1",
      },
    });
    expect(h.chain.preview()?.snapshot).toBe("mic-1|true|true|browser");
  });

  test("wires the preview in browser mode", async () => {
    const h = createHarness();
    const track = new FakeTrack();
    h.devices = new FakeDevices([[track]]);
    await h.chain.startPreview();
    const pv = h.chain.preview();
    expect(pv?.error).toBeNull();
    const ctx = h.ctxs[0];
    expect(ctx.urls).toEqual(["/audio/stoat-gate-worklet.js"]);
    expect(ctx.resumed).toBe(1);
    expect(h.streamCalls).toHaveLength(1);
    const source = ctx.sources[0];
    const gate = gateNodes(h.nodes)[0];
    const sink = ctx.gains[0];
    expect(sink.gain.value).toBe(0);
    expect(hasEdge(h.edges, source!, gate!)).toBe(true);
    expect(hasEdge(h.edges, gate!, sink)).toBe(true);
    expect(hasEdge(h.edges, sink, ctx.destination)).toBe(true);
    expect(gate.__stoatGateMeta?.kind).toBe("preview");
    expect(pv?.gate).toBe(gate);
    expect(pv?.sink).toBe(sink);
    expect(pv?.track).toBe(track);
  });

  test("starts only one preview", async () => {
    const h = createHarness();
    h.devices = new FakeDevices([[new FakeTrack()], [new FakeTrack()]]);
    await h.chain.startPreview();
    await h.chain.startPreview();
    expect(h.devices?.calls).toHaveLength(1);
    expect(h.ctxs).toHaveLength(1);
  });

  test("loads RNNoise in enhanced mode", async () => {
    const h = createHarness({ noise: true });
    h.settings.noiseSupression = "enhanced";
    const track = new FakeTrack();
    h.devices = new FakeDevices([[track]]);
    await h.chain.startPreview();
    const ctx = h.ctxs[0];
    expect(ctx.urls).toEqual([
      "/audio/stoat-gate-worklet.js",
      "/audio/RNNoiseWorklet.js",
    ]);
    const hp = ctx.biquads[0];
    expect(hp.type).toBe("highpass");
    expect(hp.frequency.value).toBe(50);
    expect(hp.Q.value).toBeCloseTo(Math.SQRT1_2);
    const rn = h.builds.find((b) => b.name === "RNNoiseWorklet");
    expect(rn?.options.processorOptions).toEqual({ rnnoiseModule: MODULE });
    expect(h.chain.preview()?.rnnoise).toBe(
      h.nodes.find((n) => n.name === "RNNoiseWorklet"),
    );
    expect(
      hasEdge(h.edges, hp, h.nodes.find((n) => n.name === "RNNoiseWorklet")!),
    ).toBe(true);
  });

  test("fetches and compiles the wasm when the engine holds no module", async () => {
    const h = createHarness();
    h.settings.noiseSupression = "enhanced";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    expect(h.fetches).toEqual(["/audio/rnnoise.wasm"]);
    expect(h.compiles).toHaveLength(1);
    const rn = h.builds.find((b) => b.name === "RNNoiseWorklet");
    expect(rn?.options.processorOptions).toEqual({ rnnoiseModule: MODULE });
  });

  test("keeps the highpass when the wasm cannot be had", async () => {
    const h = createHarness({ fetchFails: true });
    h.settings.noiseSupression = "enhanced";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    expect(h.fetches).toEqual(["/audio/rnnoise.wasm"]);
    const rn = h.builds.find((b) => b.name === "RNNoiseWorklet");
    expect(rn?.options.processorOptions).toEqual({ rnnoiseModule: null });
    expect(h.chain.preview()?.error).toBeNull();
  });

  test("prepares DFN in dfn mode", async () => {
    const h = createHarness({ noise: true });
    h.settings.noiseSupression = "dfn";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    const ctx = h.ctxs[0];
    const hp = ctx.biquads[0];
    const dfn = h.chain.preview()?.dfn;
    expect(dfn).not.toBeNull();
    expect(hasEdge(h.edges, hp!, dfn!)).toBe(true);
    expect(h.chain.preview()?.error).toBeNull();
  });

  test("unwinds the preview", async () => {
    const h = createHarness({ noise: true });
    h.settings.noiseSupression = "enhanced";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    const ctx = h.ctxs[0];
    const track = previewTrack(h.chain);
    const rn = h.nodes.find((n) => n.name === "RNNoiseWorklet");
    const gate = gateNodes(h.nodes)[0];
    h.chain.stopPreview();
    expect(h.chain.preview()).toBeNull();
    expect(track?.stopped).toBe(1);
    expect(rn?.port.sent).toEqual([{ message: "DESTROY" }]);
    expect(ctx.closed).toBe(1);
    expect(lastMessage(gate)).toEqual({ type: "stop" });
    expect(gate.__stoatGateMeta?.state).toBe("STOPPED");
    expect(h.chain.registry.size).toBe(0);
  });

  test("unwinds the DFN node in dfn mode", async () => {
    const h = createHarness({ noise: true });
    h.settings.noiseSupression = "dfn";
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    h.chain.stopPreview();
    expect(h.dfns).toHaveLength(1);
    expect(h.dfns[0]?.port.sent).toEqual([{ type: "stoat-stop" }]);
  });

  test("bails out when a call connected mid-start", async () => {
    const h = createHarness();
    h.devices = new FakeDevices([[new FakeTrack()]]);
    const starting = h.chain.startPreview();
    h.chain.stopPreview();
    await starting;
    expect(h.chain.preview()).toBeNull();
    expect(h.ctxs).toHaveLength(0);
  });
});

describe("stopNode and dispose", () => {
  test("stops one gate node and drops it from the registry", async () => {
    const h = createHarness();
    const ctx = h.makeCtx();
    const p = h.makeProcessor(ctx, { source: true });
    h.chain.after(p, ctx);
    await flush();
    const gate = gateNodes(h.nodes)[0];
    h.chain.stopNode(gate!);
    expect(h.chain.registry.size).toBe(0);
    expect(lastMessage(gate)).toEqual({ type: "stop" });
    expect(gate.__stoatGateMeta?.state).toBe("STOPPED");
  });

  test("dispose stops the preview", async () => {
    const h = createHarness();
    h.devices = new FakeDevices([[new FakeTrack()]]);
    await h.chain.startPreview();
    const track = previewTrack(h.chain);
    h.chain.dispose();
    expect(h.chain.preview()).toBeNull();
    expect(track?.stopped).toBe(1);
  });
});

describe("the installer", () => {
  test("publishes the six globals off one chain", () => {
    const globals: StoatNoiseChainGlobals = {};
    const chain = createNoiseChain();
    const installer = createStoatNoiseChainInstaller({
      globals: () => globals,
      createChain: () => chain,
    });
    const api = installer.install();
    expect(globals.__stoatChain).toBe(api);
    expect(globals.__stoatPlayback?.attach).toBeTypeOf("function");
    expect(globals.__stoatGate?.status).toBeTypeOf("function");
    expect(globals.__stoatGateStatus).toBe(globals.__stoatGate?.status);
    expect(globals.__stoatChainStatus).toBeTypeOf("function");
    expect(globals.__stoatGateMeter).toBe(chain.meter);
    expect(installer.gate()).toBe(globals.__stoatGate);
    expect(installer.chain()).toBe(chain);
  });

  test("routes the published calls through the chain", async () => {
    const globals: StoatNoiseChainGlobals = {};
    const ctx = new FakeCtx([]);
    const chain = createNoiseChain({
      globals: () => globals,
      createAudioContext: () => ctx,
    });
    const installer = createStoatNoiseChainInstaller({
      globals: () => globals,
      createChain: () => chain,
    });
    const api = installer.install();
    const gate = installer.gate();
    expect(await api.load(ctx)).toBe(true);
    expect(ctx.urls).toEqual(["/audio/stoat-limiter-worklet.js"]);
    expect(api.enabled()).toBe(true);
    expect(gate?.status()).toEqual([]);
    expect(globals.__stoatGateStatus?.()).toEqual([]);
    expect(globals.__stoatChainStatus?.().enabled).toBe(true);
  });

  test("leaves a foreign __stoatChain alone", () => {
    const globals: StoatNoiseChainGlobals = {};
    const foreign = { load: () => Promise.resolve(true) };
    globals.__stoatChain =
      foreign as unknown as StoatNoiseChainGlobals["__stoatChain"];
    const installer = createStoatNoiseChainInstaller({
      globals: () => globals,
    });
    expect(installer.install()).toBe(foreign);
    expect(globals.__stoatGate).toBeUndefined();
  });

  test("dispose stops the preview and deletes only its own globals", async () => {
    const h = createHarness();
    const track = new FakeTrack();
    h.devices = new FakeDevices([[track]]);
    const chain = h.chain;
    const installer = createStoatNoiseChainInstaller({
      globals: () => h.globals,
      createChain: () => chain,
    });
    installer.install();
    await chain.startPreview();
    installer.dispose();
    expect(h.globals.__stoatChain).toBeUndefined();
    expect(h.globals.__stoatPlayback).toBeUndefined();
    expect(h.globals.__stoatGate).toBeUndefined();
    expect(h.globals.__stoatGateStatus).toBeUndefined();
    expect(h.globals.__stoatChainStatus).toBeUndefined();
    expect(h.globals.__stoatGateMeter).toBeUndefined();
    expect(chain.preview()).toBeNull();
    expect(track.stopped).toBe(1);
  });

  test("dispose leaves a foreign object published", () => {
    const globals: StoatNoiseChainGlobals = {};
    const installer = createStoatNoiseChainInstaller({
      globals: () => globals,
    });
    installer.install();
    const foreignMeter = { source: null } as never;
    globals.__stoatGateMeter = foreignMeter;
    globals.__stoatChainStatus = (() => ({
      enabled: false,
    })) as unknown as NonNullable<StoatNoiseChainGlobals["__stoatChainStatus"]>;
    installer.dispose();
    expect(globals.__stoatChain).toBeUndefined();
    expect(globals.__stoatGateMeter).toBe(foreignMeter);
    expect(globals.__stoatChainStatus).toBeTypeOf("function");
  });
});
