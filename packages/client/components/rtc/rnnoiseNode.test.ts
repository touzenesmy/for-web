import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { NoiseAudioContext } from "@stoat/lib/noiseEngine";

import type { RnnoiseLoaderDeps } from "./rnnoiseNode";

import {
  createRnnoiseLoader,
  createRnnoiseNode,
  loadRnnoiseModule,
} from "./rnnoiseNode";

const ORIGIN = "https://app.revolt.chat";
const WORKLET = `${ORIGIN}/audio/RNNoiseWorklet.js`;
const WASM = `${ORIGIN}/audio/rnnoise.wasm`;

const compiledModule = { compiled: true };
const bytes = new Uint8Array([1, 2, 3]).buffer;

/** The one member the loader needs, plus what the test asserts on */
class FakeContext {
  urls: string[] = [];
  state = "running";
  resume = () => Promise.resolve();
  suspend = () => Promise.resolve();
  addModule = vi.fn((url: string) => {
    this.urls.push(url);
    return Promise.resolve(undefined);
  });
  audioWorklet = { addModule: this.addModule };
}

const contextOf = (fake: FakeContext): NoiseAudioContext =>
  fake as unknown as NoiseAudioContext;

const audioContextOf = (fake: FakeContext): AudioContext =>
  fake as unknown as AudioContext;

/** The node the loader created, with the options it was built with */
class FakeWorkletNode {
  port = { onmessage: null, postMessage: vi.fn() };
  name: string;
  options: AudioWorkletNodeOptions;

  constructor(
    context: AudioContext,
    name: string,
    options: AudioWorkletNodeOptions,
  ) {
    this.name = name;
    this.options = options;
  }
}

const createWorkletNode = vi.fn(
  (context: AudioContext, name: string, options: AudioWorkletNodeOptions) =>
    new FakeWorkletNode(context, name, options) as unknown as AudioWorkletNode,
);

const fetchBytes = vi.fn(() =>
  Promise.resolve({ arrayBuffer: () => Promise.resolve(bytes) }),
);
const warn = vi.fn();

const loader = (overrides: RnnoiseLoaderDeps = {}) =>
  createRnnoiseLoader({
    globals: () => ({ __stoatNoise: { module: compiledModule } }),
    fetch: fetchBytes,
    createWorkletNode,
    console: { warn },
    ...overrides,
  });

const lastCall = () => {
  const calls = createWorkletNode.mock.calls;
  return calls[calls.length - 1];
};

const processorOptions = (): Record<string, unknown> | undefined =>
  lastCall()?.[2].processorOptions as Record<string, unknown> | undefined;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  createWorkletNode.mockClear();
  fetchBytes.mockClear();
  warn.mockClear();
  vi.stubGlobal("window", {
    location: { href: `${ORIGIN}/channels/general` },
    __stoatNoise: { module: compiledModule },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createRnnoiseLoader", () => {
  test("adds the worklet module once per context, from the page origin", async () => {
    const first = new FakeContext();
    const second = new FakeContext();
    const rnnoise = loader();

    expect(await rnnoise.loadModule(contextOf(first))).toBe(true);
    expect(first.urls).toEqual([WORKLET]);

    await rnnoise.loadModule(contextOf(first));
    expect(first.addModule).toHaveBeenCalledTimes(1);

    await rnnoise.loadModule(contextOf(second));
    expect(second.urls).toEqual([WORKLET]);
    expect(first.addModule).toHaveBeenCalledTimes(1);
  });

  test("uses an explicit url when the caller has one", async () => {
    const context = new FakeContext();
    await loader().loadModule(contextOf(context), "/audio/other-worklet.js");
    expect(context.urls).toEqual(["/audio/other-worklet.js"]);
  });

  test("falls back to the loader's own worklet url", async () => {
    const context = new FakeContext();
    await loader({ workletUrl: "/audio/mine.js" }).loadModule(
      contextOf(context),
    );
    expect(context.urls).toEqual(["/audio/mine.js"]);
  });

  test("reports false and warns when the module did not load", async () => {
    const context = new FakeContext();
    const rnnoise = loader();
    context.addModule.mockImplementation(() =>
      Promise.reject(new Error("404")),
    );

    expect(await rnnoise.loadModule(contextOf(context))).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "stoat-nc: rnnoise worklet module did not load, keeping the old chain",
      expect.any(Error),
    );
  });

  test("reports false when there is no context", async () => {
    expect(await loader().loadModule(null)).toBe(false);
  });

  test("shares the in-flight module load between callers", async () => {
    const context = new FakeContext();
    let finish = () => {};
    context.addModule.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    const rnnoise = loader();

    const first = rnnoise.loadModule(contextOf(context));
    const second = rnnoise.loadModule(contextOf(context));
    finish();

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(context.addModule).toHaveBeenCalledTimes(1);
  });

  test("passes the wasm buffer and the compiled module to the node", async () => {
    const rnnoise = loader();
    const context = new FakeContext();

    rnnoise.create(audioContextOf(context));
    expect(lastCall()?.[1]).toBe("RNNoiseWorklet");
    expect(lastCall()?.[2].numberOfInputs).toBe(1);
    expect(lastCall()?.[2].numberOfOutputs).toBe(1);
    // the wasm is still in flight, so the first node leans on the compiled module
    expect(processorOptions()?.rnnoiseBuffer).toBeNull();
    expect(processorOptions()?.rnnoiseModule).toBe(compiledModule);
    expect(processorOptions()?.debugLogs).toBe(false);
    expect(processorOptions()?.vadLogs).toBe(false);

    await settle();
    expect(fetchBytes).toHaveBeenCalledTimes(1);
    expect(fetchBytes).toHaveBeenCalledWith(WASM);

    rnnoise.create(audioContextOf(context));
    expect(processorOptions()?.rnnoiseBuffer).toBe(bytes);
    expect(fetchBytes).toHaveBeenCalledTimes(1);
  });

  test("honours the log flags", async () => {
    const rnnoise = loader();
    rnnoise.create(audioContextOf(new FakeContext()), {
      debugLogs: true,
      vadLogs: true,
    });
    expect(processorOptions()?.debugLogs).toBe(true);
    expect(processorOptions()?.vadLogs).toBe(true);
  });

  test("warns when the wasm did not load", async () => {
    const rnnoise = loader({
      fetch: () => Promise.reject(new Error("404")),
    });
    rnnoise.create(audioContextOf(new FakeContext()));
    await settle();
    expect(warn).toHaveBeenCalledWith(
      "stoat-nc: rnnoise.wasm did not load, falling back to the compiled module",
      expect.any(Error),
    );
  });

  test("the wrappers load the module and the node from the page", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("fetch", fetchBytes);

    const context = new FakeContext();
    expect(await loadRnnoiseModule(contextOf(context))).toBe(true);
    expect(context.urls).toEqual([WORKLET]);

    const node = createRnnoiseNode(
      audioContextOf(context),
    ) as unknown as FakeWorkletNode;
    expect(node.name).toBe("RNNoiseWorklet");
    expect(node.options.numberOfInputs).toBe(1);
    expect(node.options.processorOptions.rnnoiseModule).toBe(compiledModule);
    expect(fetchBytes).toHaveBeenCalledWith(WASM);
  });
});
