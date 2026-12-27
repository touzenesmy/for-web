/**
 * The noise engine runtime and the installer that publishes it, against fake
 * audio contexts, worklet nodes, ports, streams, timers and fetches: no browser,
 * no wasm, no network. The clock is virtual, so the 50 ms build retries, the 30 ms
 * ping, the 100 ms closure watch, the 8 s greeting timeout and the 3 s idle
 * suspend all run without waiting.
 */

import { describe, expect, test } from "vitest";
import type {
  NoiseAudioContext,
  NoiseCompile,
  NoiseEngine,
  NoiseFetch,
  NoiseGlobals,
  NoiseMessageEvent,
  NoisePort,
  NoiseStream,
  NoiseStreams,
  NoiseTimerHandle,
  NoiseTimers,
  NoiseWasmModule,
  NoiseWorkletNode,
  NoiseWorkletNodeFactory,
} from "./noiseEngine";
import { createNoiseEngine } from "./noiseEngine";
import type { StoatNoiseApi, StoatNoiseGlobals } from "./stoatNoise";
import { createStoatNoiseInstaller } from "./stoatNoise";

/** A port that records its listeners, its start and every message posted */
class FakePort implements NoisePort {
  listeners: ((e: NoiseMessageEvent) => void)[] = [];
  started = 0;
  sent: unknown[] = [];

  addEventListener(
    type: string,
    listener: (e: NoiseMessageEvent) => void,
  ): void {
    if (type === "message") this.listeners.push(listener);
  }

  removeEventListener(
    type: string,
    listener: (e: NoiseMessageEvent) => void,
  ): void {
    if (type !== "message") return;
    const at = this.listeners.indexOf(listener);
    if (at >= 0) this.listeners.splice(at, 1);
  }

  start(): void {
    this.started++;
  }

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  /** Deliver a message to every listener, in registration order */
  emit(data: NoiseMessageEvent["data"]): void {
    for (const listener of [...this.listeners]) listener({ data });
  }
}

/** A worklet node with a working port */
class FakeNode implements NoiseWorkletNode {
  port = new FakePort();
}

/** An audio context: mutable state, recorded worklet URLs, counted resume/suspend */
class FakeCtx implements NoiseAudioContext {
  state: string;
  urls: string[] = [];
  resumed = 0;
  suspended = 0;
  audioWorklet = {
    addModule: (url: string): Promise<unknown> => {
      this.urls.push(url);
      return Promise.resolve(undefined);
    },
  };

  constructor(state: string) {
    this.state = state;
  }

  resume(): Promise<unknown> {
    this.resumed++;
    return Promise.resolve(undefined);
  }

  suspend(): Promise<unknown> {
    this.suspended++;
    return Promise.resolve(undefined);
  }
}

/** A virtual clock behind `NoiseTimers` */
interface ClockTimer {
  id: number;
  fn: () => void;
  at: number;
  every?: number;
}

function createClock(): {
  timers: NoiseTimers;
  advance(ms: number): void;
  at(): number;
  size(): number;
} {
  let time = 0;
  let next = 0;
  const timers = new Map<number, ClockTimer>();

  const arm = (
    fn: () => void,
    ms: number,
    every?: number,
  ): NoiseTimerHandle => {
    const id = ++next;
    timers.set(id, { id, fn, at: time + ms, every });
    return id as unknown as NoiseTimerHandle;
  };
  const drop = (handle: NoiseTimerHandle): void => {
    timers.delete(handle as unknown as number);
  };

  return {
    timers: {
      timeout: (fn, ms) => arm(fn, ms),
      interval: (fn, ms) => arm(fn, ms, ms),
      clearTimeout: drop,
      clearInterval: drop,
    },
    advance(ms: number): void {
      const end = time + ms;
      for (;;) {
        let soonest: ClockTimer | null = null;
        for (const timer of timers.values())
          if (timer.at <= end && (!soonest || timer.at < soonest.at))
            soonest = timer;
        if (!soonest) break;
        time = soonest.at;
        if (soonest.every !== undefined) soonest.at = time + soonest.every;
        else timers.delete(soonest.id);
        soonest.fn();
      }
      time = end;
    },
    at: () => time,
    size: () => timers.size,
  };
}

/** The gzip body the fake fetch hands back, magic bytes and all */
const GZIP_BODY = new Uint8Array([0x1f, 0x8b, 4, 5, 6]).buffer;

/** The plain body the fake fetch hands back when the server already inflated */
const PLAIN_BODY = new Uint8Array([0x00, 0x01, 0x02, 0x03]).buffer;

/** The bytes the fake streams inflate to */
const INFLATED = new Uint8Array([0x09, 0x08, 0x07]).buffer;

/** Let every pending microtask and macrotask in the chain settle */
async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

interface HarnessOptions {
  createWorkletNode?: NoiseWorkletNodeFactory;
  fetch?: NoiseFetch;
  compile?: NoiseCompile;
  streams?: NoiseStreams;
  createAudioContext?: () => NoiseAudioContext;
  now?: () => number;
}

interface Harness {
  engine: NoiseEngine;
  globals: NoiseGlobals;
  clock: ReturnType<typeof createClock>;
  ctxs: FakeCtx[];
  nodes: FakeNode[];
  fetches: string[];
  warns: [string, unknown][];
  logs: string[];
  compiles: ArrayBuffer[];
  /** The two stream markers the fake pipe hands around, by identity */
  markers: { piped: NoiseStream; gzip: NoiseStream };
  /** The module the fake compile hands back, by identity */
  sentinel: NoiseWasmModule;
  streamLog: {
    streams: ArrayBuffer[];
    pipes: [ArrayBuffer, NoiseStream][];
    drains: NoiseStream[];
  };
  responses: {
    wasmBody: ArrayBuffer;
    rnnoiseBody: ArrayBuffer;
    wasmStatus: number;
    rnnoiseStatus: number;
    gzip: boolean;
    /** Reject every fetch, to fail the wasm load */
    offline: boolean;
  };
  makeCtx(state?: string): FakeCtx;
}

/** The engine, wired to fakes; every dep the engine reads is recorded */
function createHarness(options: HarnessOptions = {}): Harness {
  const globals: NoiseGlobals = {};
  const clock = createClock();
  const ctxs: FakeCtx[] = [];
  const nodes: FakeNode[] = [];
  const fetches: string[] = [];
  const warns: [string, unknown][] = [];
  const logs: string[] = [];
  const compiles: ArrayBuffer[] = [];
  const streamLog: Harness["streamLog"] = {
    streams: [],
    pipes: [],
    drains: [],
  };
  const responses: Harness["responses"] = {
    wasmBody: GZIP_BODY,
    rnnoiseBody: new Uint8Array([0x00, 0x0f]).buffer,
    wasmStatus: 200,
    rnnoiseStatus: 200,
    gzip: true,
    offline: false,
  };
  const sentinel: NoiseWasmModule = { sentinel: true };

  const piped: NoiseStream = {};
  const gzipMarker: NoiseStream = {};
  const streams: NoiseStreams = options.streams ?? {
    stream: (bytes) => {
      streamLog.streams.push(bytes);
      return {
        pipeThrough: (next) => {
          streamLog.pipes.push([bytes, next]);
          return piped;
        },
      };
    },
    gzip: () => (responses.gzip ? gzipMarker : null),
    drain: (stream) => {
      streamLog.drains.push(stream);
      return Promise.resolve(INFLATED);
    },
  };

  const engine = createNoiseEngine({
    globals: () => globals,
    fetch:
      options.fetch ??
      ((url) => {
        fetches.push(url);
        if (responses.offline) return Promise.reject(new Error("offline"));
        if (url === "/audio/rnnoise.wasm")
          return Promise.resolve({
            status: responses.rnnoiseStatus,
            ok: responses.rnnoiseStatus >= 200 && responses.rnnoiseStatus < 300,
            arrayBuffer: () => Promise.resolve(responses.rnnoiseBody),
          });
        return Promise.resolve({
          status: responses.wasmStatus,
          ok: responses.wasmStatus >= 200 && responses.wasmStatus < 300,
          arrayBuffer: () => Promise.resolve(responses.wasmBody),
        });
      }),
    compile:
      options.compile ??
      ((bytes) => {
        compiles.push(bytes);
        return Promise.resolve(sentinel);
      }),
    streams,
    createAudioContext:
      options.createAudioContext ??
      (() => {
        const ctx = new FakeCtx("running");
        ctxs.push(ctx);
        return ctx;
      }),
    createWorkletNode:
      options.createWorkletNode ??
      (() => {
        const node = new FakeNode();
        nodes.push(node);
        return node;
      }),
    timers: clock.timers,
    now: options.now ?? (() => 1000),
    console: {
      warn: (message, detail) => warns.push([message, detail]),
      log: (message) => logs.push(message),
    },
  });

  return {
    engine,
    globals,
    clock,
    ctxs,
    nodes,
    fetches,
    warns,
    logs,
    compiles,
    markers: { piped, gzip: gzipMarker },
    sentinel,
    streamLog,
    responses,
    makeCtx: (state = "running") => {
      const ctx = new FakeCtx(state);
      ctxs.push(ctx);
      return ctx;
    },
  };
}

/** Prepare one context and greet the node it builds */
async function prepared(
  h: Harness,
  ctx: FakeCtx,
): Promise<NoiseWorkletNode | null> {
  const pending = h.engine.prepare(ctx, true);
  await flush();
  h.nodes[h.nodes.length - 1].port.emit({
    type: "stoat-nc",
    event: "constructed",
    ok: true,
  });
  return pending;
}

describe("noise engine", () => {
  describe("ctxFor", () => {
    test("constructs one context for the page and publishes it", () => {
      const h = createHarness();
      const ctx = h.engine.ctx();
      expect(ctx).not.toBeNull();
      expect(h.ctxs).toHaveLength(1);
      expect(h.globals.__stoatNoiseCtx).toBe(ctx);
    });

    test("reuses the context without publishing it twice", () => {
      const h = createHarness();
      const first = h.engine.ctx();
      const second = h.engine.ctx();
      expect(second).toBe(first);
      expect(h.ctxs).toHaveLength(1);
    });

    test("resumes a suspended context and keeps it", () => {
      const h = createHarness();
      h.engine.ctx();
      const ctx = h.ctxs[0];
      ctx.state = "suspended";
      expect(h.engine.ctx()).toBe(ctx);
      expect(ctx.resumed).toBe(1);
      ctx.state = "running";
      expect(h.engine.ctx()).toBe(ctx);
      expect(ctx.resumed).toBe(1);
    });

    test("rebuilds when the context closed", () => {
      const h = createHarness();
      h.engine.ctx();
      const first = h.ctxs[0];
      first.state = "closed";
      const second = h.engine.ctx();
      expect(second).not.toBe(first);
      expect(h.ctxs).toHaveLength(2);
      expect(h.globals.__stoatNoiseCtx).toBe(second);
    });

    test("returns null when the constructor throws", () => {
      let thrown = true;
      const h = createHarness({
        createAudioContext: () => {
          if (thrown) throw new Error("no audio");
          return h.makeCtx();
        },
      });
      expect(h.engine.ctx()).toBeNull();
      thrown = false;
      expect(h.engine.ctx()).not.toBeNull();
    });
  });

  describe("prepare", () => {
    test("returns null when nothing wants it", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      expect(await h.engine.prepare(ctx, false)).toBeNull();
      expect(await h.engine.prepare(null, true)).toBeNull();
      expect(ctx.urls).toEqual([]);
      expect(h.nodes).toHaveLength(0);
      expect(h.fetches).toEqual([]);
    });

    test("loads the worklet once per context", async () => {
      const h = createHarness();
      const first = h.makeCtx();
      const second = h.makeCtx();
      await prepared(h, first);
      expect(first.urls).toEqual(["/audio/deepfilter-worklet.js"]);
      await prepared(h, second);
      expect(second.urls).toEqual(["/audio/deepfilter-worklet.js"]);
      await prepared(h, first);
      expect(first.urls).toHaveLength(1);
    });

    test("builds one node, greets it and caches it as constructed", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const node = await prepared(h, ctx);
      expect(node).toBe(h.nodes[0]);
      expect(h.nodes[0].port.started).toBe(1);
      expect(h.engine.isReady(h.nodes[0])).toBe(true);
      expect(h.engine.isReady(null)).toBe(false);
      expect(h.engine.isReadyFor(ctx)).toBe(true);
      expect(h.engine.isReadyFor(h.makeCtx())).toBe(false);
    });

    test("fetches and compiles the wasm once, across two contexts", async () => {
      const h = createHarness();
      const first = h.makeCtx();
      const second = h.makeCtx();
      const a = h.engine.prepare(first, true);
      const b = h.engine.prepare(second, true);
      await flush();
      expect(h.fetches).toEqual(["/audio/deepfilter.wasm.gz"]);
      expect(h.compiles).toHaveLength(1);
      expect(h.compiles[0]).toBe(INFLATED);
      for (const node of h.nodes)
        node.port.emit({ type: "stoat-nc", event: "constructed", ok: true });
      expect(await a).toBe(h.nodes[0]);
      expect(await b).toBe(h.nodes[1]);
      expect(h.compiles).toHaveLength(1);
    });

    test("inflates a gzip body and passes the plain body straight through", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      h.responses.wasmBody = GZIP_BODY;
      await prepared(h, ctx);
      expect(h.streamLog.streams).toEqual([GZIP_BODY]);
      expect(h.streamLog.pipes).toHaveLength(1);
      expect(h.streamLog.pipes[0][0]).toBe(GZIP_BODY);
      expect(h.streamLog.pipes[0][1]).toBe(h.markers.gzip);
      expect(h.streamLog.drains).toHaveLength(1);
      expect(h.streamLog.drains[0]).toBe(h.markers.piped);
      expect(h.compiles[0]).toBe(INFLATED);
    });

    test("skips the streams when the body is not gzip", async () => {
      const h = createHarness();
      h.responses.wasmBody = PLAIN_BODY;
      const ctx = h.makeCtx();
      await prepared(h, ctx);
      expect(h.streamLog.streams).toEqual([]);
      expect(h.streamLog.pipes).toEqual([]);
      expect(h.compiles[0]).toBe(PLAIN_BODY);
    });

    test("falls back when the body is gzip but there is no DecompressionStream", async () => {
      const h = createHarness();
      h.responses.gzip = false;
      const ctx = h.makeCtx();
      const node = await h.engine.prepare(ctx, true);
      expect(node).toBeNull();
      expect(h.warns).toEqual([
        [
          "stoat-nc: DeepFilterNet unavailable, falling back to unfiltered audio",
          expect.any(Error),
        ],
      ]);
      expect((h.warns[0][1] as Error).message).toBe(
        "gzip body but no DecompressionStream",
      );
      expect(h.globals.__stoatNoiseReadyAt).toBe(1000);
      expect(h.engine.pending()).toBe(false);
    });

    test("shares one build between concurrent prepares", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const a = h.engine.prepare(ctx, true);
      const b = h.engine.prepare(ctx, true);
      await flush();
      expect(h.nodes).toHaveLength(1);
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      expect(await a).toBe(h.nodes[0]);
      expect(await b).toBe(h.nodes[0]);
    });

    test("retries the construction until the worklet scope is up", async () => {
      let attempts = 0;
      const h = createHarness({
        createWorkletNode: (_ctx, _name, _options) => {
          attempts++;
          if (attempts <= 2) throw new Error("No execution context available");
          const node = new FakeNode();
          h.nodes.push(node);
          return node;
        },
      });
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      expect(attempts).toBe(1);
      h.clock.advance(50);
      await flush();
      expect(attempts).toBe(2);
      h.clock.advance(50);
      await flush();
      expect(attempts).toBe(3);
      expect(h.nodes).toHaveLength(1);
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      expect(await pending).toBe(h.nodes[0]);
    });

    test("fails the construction after 40 attempts", async () => {
      let attempts = 0;
      const h = createHarness({
        createWorkletNode: () => {
          attempts++;
          throw new Error("No execution context available");
        },
      });
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      expect(attempts).toBe(1);
      for (let i = 0; i < 39; i++) {
        h.clock.advance(50);
        await flush();
      }
      expect(await pending).toBeNull();
      expect(attempts).toBe(40);
      expect(h.nodes).toHaveLength(0);
      expect(h.warns).toHaveLength(1);
      expect(h.globals.__stoatNoiseReadyAt).toBe(1000);
      expect(h.engine.pending()).toBe(false);
    });

    test("throws when the context closed under a build", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      ctx.state = "closed";
      const node = await h.engine.prepare(ctx, true);
      expect(node).toBeNull();
      expect(ctx.urls).toEqual(["/audio/deepfilter-worklet.js"]);
      expect(h.nodes).toHaveLength(0);
      expect(h.warns).toEqual([]);
      expect(h.globals.__stoatNoiseReadyAt).toBeUndefined();
    });

    test("does not stamp readyAt when the call is gone", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      h.responses.wasmBody = PLAIN_BODY;
      const fetch: NoiseFetch = (url) => {
        h.fetches.push(url);
        ctx.state = "closed";
        return Promise.reject(new Error("offline"));
      };
      const engine = createNoiseEngine({
        globals: () => h.globals,
        fetch,
        createAudioContext: () => ctx,
        createWorkletNode: () => new FakeNode(),
        timers: h.clock.timers,
        console: {
          warn: (message, detail) => h.warns.push([message, detail]),
          log: (message) => h.logs.push(message),
        },
      });
      expect(await engine.prepare(ctx, true)).toBeNull();
      expect(h.warns).toEqual([]);
      expect(h.globals.__stoatNoiseReadyAt).toBeUndefined();
      expect(engine.pending()).toBe(false);
    });

    test("clears the compile so a later prepare retries it", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      h.responses.offline = true;
      expect(await h.engine.prepare(ctx, true)).toBeNull();
      expect(h.warns).toHaveLength(1);
      expect(h.globals.__stoatNoiseReadyAt).toBe(1000);
      expect(h.compiles).toHaveLength(0);
      h.responses.offline = false;
      const node = await prepared(h, ctx);
      expect(node).not.toBeNull();
      expect(h.fetches).toEqual([
        "/audio/deepfilter.wasm.gz",
        "/audio/deepfilter.wasm.gz",
      ]);
      expect(h.compiles).toHaveLength(1);
    });
  });

  describe("whenConstructed", () => {
    test("pokes the node once, 30 ms after the build", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      expect(h.nodes[0].port.sent).toEqual([]);
      h.clock.advance(30);
      expect(h.nodes[0].port.sent).toEqual([{ type: "stoat-ping" }]);
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      expect(await pending).toBe(h.nodes[0]);
    });

    test("gives up at the timeout and still returns the node", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      h.clock.advance(8000);
      expect(await pending).toBe(h.nodes[0]);
      expect(h.engine.isReady(h.nodes[0])).toBe(true);
      expect(h.clock.size()).toBe(0);
      expect(h.nodes[0].port.listeners).toHaveLength(1);
    });

    test("finishes when the context closes while the model loads", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      ctx.state = "closed";
      h.clock.advance(100);
      expect(await pending).toBeNull();
      expect(h.engine.pending()).toBe(false);
      // the 8 s greeting timeout stays armed: only the closure watch is cleared
      expect(h.clock.size()).toBe(1);
      expect(h.nodes[0].port.listeners).toHaveLength(1);
    });
  });

  describe("adopt", () => {
    test("stamps readyAt and warns when the constructor failed", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "init-failed",
        error: "no wasm memory",
      });
      expect(h.globals.__stoatNoiseReadyAt).toBe(1000);
      expect(h.warns).toEqual([
        [
          "stoat-nc: DeepFilterNet init failed, keeping unfiltered audio",
          "no wasm memory",
        ],
      ]);
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      expect(await pending).toBe(h.nodes[0]);
    });

    test("keeps a node whose port cannot listen", async () => {
      const deaf: NoisePort = {
        addEventListener() {
          throw new Error("no port");
        },
        removeEventListener() {},
        start() {},
        postMessage() {
          throw new Error("no port");
        },
      };
      const node: NoiseWorkletNode = { port: deaf };
      const h = createHarness({ createWorkletNode: () => node });
      const ctx = h.makeCtx();
      const pending = h.engine.prepare(ctx, true);
      await flush();
      h.clock.advance(8000);
      expect(await pending).toBe(node);
      expect(h.warns).toEqual([]);
    });
  });

  describe("prefetch", () => {
    test("does nothing when nothing wants it", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      let calls = 0;
      h.engine.prefetch(ctx, false, () => calls++);
      h.engine.prefetch(null, true, () => calls++);
      await flush();
      expect(calls).toBe(0);
      expect(h.fetches).toEqual([]);
    });

    test("calls back once the node is constructed", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      let calls = 0;
      h.engine.prefetch(ctx, true, () => calls++);
      await flush();
      expect(h.nodes).toHaveLength(1);
      expect(calls).toBe(0);
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      await flush();
      expect(calls).toBe(1);
    });

    test("calls back once the timeout hands the node over", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      let calls = 0;
      h.engine.prefetch(ctx, true, () => calls++);
      await flush();
      h.clock.advance(8000);
      await flush();
      expect(calls).toBe(1);
    });

    test("does not call back when the prepare came back empty", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      let calls = 0;
      h.engine.prefetch(ctx, true, () => calls++);
      await flush();
      ctx.state = "closed";
      h.clock.advance(100);
      await flush();
      expect(calls).toBe(0);
    });
  });

  describe("create", () => {
    test("throws before the wasm is compiled", () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      expect(() => h.engine.create(ctx)).toThrow("DeepFilterNet not prepared");
      expect(() => h.engine.create(null)).toThrow("DeepFilterNet not prepared");
    });

    test("reuses the live node for a prepared context", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const node = await prepared(h, ctx);
      expect(h.engine.create(ctx)).toBe(node);
      expect(h.nodes).toHaveLength(1);
    });

    test("builds a fresh node for another context", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      await prepared(h, ctx);
      const other = h.makeCtx();
      const fresh = h.engine.create(other);
      expect(fresh).toBe(h.nodes[1]);
      expect(h.engine.isReadyFor(other)).toBe(false);
      expect(h.engine.create(other)).toBe(fresh);
    });
  });

  describe("pending", () => {
    test("is true while a prepare is in flight", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      expect(h.engine.pending()).toBe(false);
      const pending = h.engine.prepare(ctx, true);
      expect(h.engine.pending()).toBe(true);
      await flush();
      h.nodes[0].port.emit({
        type: "stoat-nc",
        event: "constructed",
        ok: true,
      });
      await pending;
      expect(h.engine.pending()).toBe(false);
    });

    test("never goes below zero", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      h.responses.wasmBody = PLAIN_BODY;
      const engine = createNoiseEngine({
        globals: () => h.globals,
        fetch: () => Promise.reject(new Error("offline")),
        createAudioContext: () => ctx,
        createWorkletNode: () => new FakeNode(),
        timers: h.clock.timers,
        console: {
          warn: (message, detail) => h.warns.push([message, detail]),
          log: (message) => h.logs.push(message),
        },
      });
      expect(await engine.prepare(ctx, true)).toBeNull();
      expect(engine.pending()).toBe(false);
      expect(h.warns).toHaveLength(1);
    });
  });

  describe("precompileRnnoise", () => {
    test("compiles the bytes on the page and logs it", async () => {
      const h = createHarness();
      h.engine.precompileRnnoise();
      await flush();
      expect(h.fetches).toEqual(["/audio/rnnoise.wasm"]);
      expect(h.compiles).toHaveLength(1);
      expect(h.compiles[0]).toBe(h.responses.rnnoiseBody);
      expect(h.logs).toEqual(["stoat-nc: rnnoise compiled at launch"]);
      expect(h.engine.module).toBe(h.sentinel);
    });

    test("does not compile a response that was not ok", async () => {
      const h = createHarness();
      h.responses.rnnoiseStatus = 404;
      h.engine.precompileRnnoise();
      await flush();
      expect(h.compiles).toEqual([]);
      expect(h.logs).toEqual([]);
      expect(h.engine.module).toBeNull();
    });

    test("swallows a throwing fetch", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      const engine = createNoiseEngine({
        globals: () => h.globals,
        fetch: () => {
          h.fetches.push("/audio/rnnoise.wasm");
          throw new Error("no fetch");
        },
        createAudioContext: () => ctx,
        createWorkletNode: () => new FakeNode(),
        timers: h.clock.timers,
      });
      engine.precompileRnnoise();
      await flush();
      expect(h.fetches).toEqual(["/audio/rnnoise.wasm"]);
      expect(h.logs).toEqual([]);
      expect(h.compiles).toEqual([]);
      expect(engine.module).toBeNull();
    });
  });

  describe("audioStats", () => {
    test("returns null without a voice context", () => {
      const h = createHarness();
      expect(h.engine.audioStats()).toBeNull();
    });

    test("maps the counters, with the stats when there are some", () => {
      const h = createHarness();
      h.globals.__stoatVoiceCtx = {
        state: "running",
        sampleRate: 48000,
        baseLatency: 0.01,
        playbackStats: { underrunEvents: 3, underrunDuration: 42 },
      };
      expect(h.engine.audioStats()).toEqual({
        state: "running",
        sampleRate: 48000,
        baseLatency: 0.01,
        underrunEvents: 3,
        underrunDuration: 42,
      });
      h.globals.__stoatVoiceCtx = {
        state: "running",
        sampleRate: 44100,
        baseLatency: 0.02,
      };
      expect(h.engine.audioStats()).toEqual({
        state: "running",
        sampleRate: 44100,
        baseLatency: 0.02,
        underrunEvents: undefined,
        underrunDuration: undefined,
      });
    });

    test("returns null when the counters throw", () => {
      const h = createHarness();
      h.globals.__stoatVoiceCtx = {
        get state(): string {
          throw new Error("gone");
        },
        sampleRate: 48000,
        baseLatency: 0.01,
      };
      expect(h.engine.audioStats()).toBeNull();
    });
  });

  describe("armSuspend", () => {
    test("waits three seconds, then suspends a running idle context", async () => {
      const h = createHarness();
      h.engine.ctx();
      const ctx = h.ctxs[0];
      h.engine.armSuspend();
      h.clock.advance(2999);
      expect(ctx.suspended).toBe(0);
      h.clock.advance(1);
      expect(ctx.suspended).toBe(1);
    });

    test("keeps a context that is not running", async () => {
      const h = createHarness();
      h.engine.ctx();
      const ctx = h.ctxs[0];
      ctx.state = "suspended";
      h.engine.armSuspend();
      h.clock.advance(3000);
      expect(ctx.suspended).toBe(0);
    });

    test("keeps a context with a build in flight", async () => {
      const h = createHarness();
      const ctx = h.makeCtx();
      h.engine.prepare(ctx, true);
      h.engine.armSuspend();
      h.clock.advance(3000);
      expect(ctx.suspended).toBe(0);
      expect(h.engine.pending()).toBe(true);
    });

    test("keeps a context while a call is live", async () => {
      const h = createHarness();
      h.engine.ctx();
      const ctx = h.ctxs[0];
      h.globals.__stoatRtc = { channel: () => ({ id: "voice" }) };
      h.engine.armSuspend();
      h.clock.advance(3000);
      expect(ctx.suspended).toBe(0);
    });

    test("suspends once when the session goes quiet again", async () => {
      const h = createHarness();
      h.engine.ctx();
      const ctx = h.ctxs[0];
      h.engine.armSuspend();
      h.clock.advance(1000);
      h.engine.armSuspend();
      h.clock.advance(3000);
      expect(ctx.suspended).toBe(1);
      expect(h.clock.size()).toBe(0);
    });

    test("clears its timer on dispose", () => {
      const h = createHarness();
      h.engine.armSuspend();
      expect(h.clock.size()).toBe(1);
      h.engine.dispose();
      expect(h.clock.size()).toBe(0);
    });
  });
});

describe("stoat noise installer", () => {
  /** A fake engine that records every call the installer makes */
  function fakeEngine() {
    const calls: string[] = [];
    const engine: NoiseEngine = {
      prepare: (_ctx, _want) => {
        calls.push("prepare");
        return Promise.resolve(new FakeNode());
      },
      prefetch: (_ctx, _want, callback) => {
        calls.push("prefetch");
        callback?.();
      },
      pending: () => {
        calls.push("pending");
        return true;
      },
      create: (_ctx) => {
        calls.push("create");
        return new FakeNode();
      },
      ctx: () => {
        calls.push("ctx");
        return new FakeCtx("running");
      },
      isReady: (node) => {
        calls.push("isReady");
        return !!node;
      },
      isReadyFor: (ctx) => {
        calls.push("isReadyFor");
        return !!ctx;
      },
      module: { rnnoise: true },
      audioStats: () => {
        calls.push("audioStats");
        return {
          state: "running",
          sampleRate: 48000,
          baseLatency: 0.01,
          underrunEvents: undefined,
          underrunDuration: undefined,
        };
      },
      armSuspend: () => calls.push("armSuspend"),
      precompileRnnoise: () => calls.push("precompileRnnoise"),
      dispose: () => calls.push("dispose"),
    };
    return { engine, calls };
  }

  test("publishes the three globals the patch published", () => {
    const g: StoatNoiseGlobals = {};
    const fake = fakeEngine();
    const installer = createStoatNoiseInstaller({
      globals: () => g,
      createEngine: () => fake.engine,
    });
    const api = installer.install();
    expect(Object.keys(api).sort()).toEqual(
      [
        "create",
        "ctx",
        "isReady",
        "isReadyFor",
        "module",
        "pending",
        "prefetch",
        "prepare",
      ].sort(),
    );
    expect(g.__stoatNoise).toBe(api);
    expect(g.__stoatAudioStats).toBeTruthy();
    expect(g.__stoatNoiseIdle).toBeTruthy();
    expect(fake.calls).toEqual(["precompileRnnoise"]);
    expect(api.module).toEqual({ rnnoise: true });
    expect(g.__stoatAudioStats?.()).toEqual(
      expect.objectContaining({ state: "running", sampleRate: 48000 }),
    );
    expect(fake.calls).toEqual(["precompileRnnoise", "audioStats"]);
    g.__stoatNoiseIdle?.();
    expect(fake.calls).toEqual([
      "precompileRnnoise",
      "audioStats",
      "armSuspend",
    ]);
    expect(api.pending()).toBe(true);
    expect(api.ctx()).toBeTruthy();
    expect(api.isReady("node")).toBe(true);
    expect(api.isReadyFor(new FakeCtx("running"))).toBe(true);
    expect(api.isReady(null)).toBe(false);
    expect(api.isReadyFor(null)).toBe(false);
  });

  test("installs once and leaves a second installer alone", () => {
    const g: StoatNoiseGlobals = {};
    const first = fakeEngine();
    const a = createStoatNoiseInstaller({
      globals: () => g,
      createEngine: () => first.engine,
    });
    const api = a.install();
    const b = createStoatNoiseInstaller({
      globals: () => g,
      createEngine: () => fakeEngine().engine,
    });
    expect(b.install()).toBe(api);
    expect(b.api()).toBe(api);
    expect(first.calls).toEqual(["precompileRnnoise"]);
    expect(g.__stoatNoise).toBe(api);
  });

  test("returns a foreign global without rebuilding", () => {
    const foreign: StoatNoiseApi = {
      prepare: () => Promise.resolve(null),
      prefetch: () => undefined,
      pending: () => false,
      create: () => new FakeNode(),
      ctx: () => null,
      isReady: () => false,
      isReadyFor: () => false,
      module: null,
    };
    const g: StoatNoiseGlobals = { __stoatNoise: foreign };
    const installer = createStoatNoiseInstaller({ globals: () => g });
    expect(installer.install()).toBe(foreign);
    expect(g.__stoatNoise).toBe(foreign);
  });

  test("prefetch and prepare reach the engine", () => {
    const g: StoatNoiseGlobals = {};
    const fake = fakeEngine();
    const installer = createStoatNoiseInstaller({
      globals: () => g,
      createEngine: () => fake.engine,
    });
    const api = installer.install();
    let calls = 0;
    api.prefetch(null, true, () => calls++);
    expect(calls).toBe(1);
    expect(api.create(null)).toBeTruthy();
    expect(installer.engine()).toBe(fake.engine);
  });

  test("dispose removes the globals and leaves foreign ones alone", () => {
    const g: StoatNoiseGlobals = {};
    const fake = fakeEngine();
    const installer = createStoatNoiseInstaller({
      globals: () => g,
      createEngine: () => fake.engine,
    });
    installer.install();
    const idle: () => void = () => undefined;
    g.__stoatNoiseIdle = idle;
    installer.dispose();
    expect(g.__stoatNoise).toBeUndefined();
    expect(g.__stoatAudioStats).toBeUndefined();
    expect(g.__stoatNoiseIdle).toBe(idle);
    expect(fake.calls).toEqual(["precompileRnnoise", "dispose"]);
    expect(installer.engine()).toBeNull();

    installer.install();
    g.__stoatAudioStats = () => null;
    installer.dispose();
    expect(g.__stoatNoise).toBeUndefined();
    expect(g.__stoatNoiseIdle).toBeUndefined();
  });
});
