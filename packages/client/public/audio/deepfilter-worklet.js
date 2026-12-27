// deepfilter-worklet.js — DeepFilterNet3 as an AudioWorklet, vendored.
//
// Upstream: @lofcz/deepfilternet-web 0.1.0 (MIT OR Apache-2.0), a WASM SIMD
//           build of libDF / DeepFilterNet3 (tract) with the model weights
//           baked into the wasm. Upstream model: Rikorose/DeepFilterNet3
//           (MIT OR Apache-2.0).
// Served locally at /audio/deepfilter-worklet.js, wasm at
// /audio/deepfilter.wasm.gz (gzip, ~12.6 MB; the client gunzips and compiles
// it once).
//
// Local changes:
//   a) TextDecoder guard (three lines) — see below.
//   b) Resampling: the model is 48 kHz only, and the client's AudioContext runs
//      at the device rate (44.1 kHz on plenty of machines). Frames are resampled
//      44.1k->48k on the way in and 48k->44.1k on the way out, with the same
//      bounds-checked resampler the RNNoise worklet uses. Pass-through at 48 kHz.
//  the wasm-bindgen glue builds a
// TextDecoder at module scope, but AudioWorkletGlobalScope has no
// TextDecoder — the module died there, addModule still resolved, and the
// processor name never registered ("node name 'deepfilternet-processor' is
// not defined"). The decoder is only used to render wasm error strings, so
// it is now optional and the fallback returns "".
//
// Registered as processor name "deepfilternet-processor"; 480-sample frames
// at 48 kHz (same framing as the RNNoise worklet), so the client's resampling
// shell applies at any non-48 kHz AudioContext.
// See CUSTOMIZATIONS.md section 8.
"use strict";
(() => {
  // pkg/df.js
  var DFState = class {
    __destroy_into_raw() {
      const ptr = this.__wbg_ptr;
      this.__wbg_ptr = 0;
      DFStateFinalization.unregister(this);
      return ptr;
    }
    free() {
      const ptr = this.__destroy_into_raw();
      wasm.__wbg_dfstate_free(ptr, 0);
    }
  };
  if (Symbol.dispose) DFState.prototype[Symbol.dispose] = DFState.prototype.free;
  function df_create_default(atten_lim) {
    const ret = wasm.df_create_default(atten_lim);
    return ret >>> 0;
  }
  function df_get_frame_length(st) {
    const ret = wasm.df_get_frame_length(st);
    return ret >>> 0;
  }
  function df_process_frame(st, input) {
    const ptr0 = passArrayF32ToWasm0(input, wasm.__wbindgen_malloc_command_export);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.df_process_frame(st, ptr0, len0);
    return ret;
  }
  function df_set_atten_lim(st, lim_db) {
    wasm.df_set_atten_lim(st, lim_db);
  }
  function __wbg_get_imports() {
    const import0 = {
      __proto__: null,
      __wbg___wbindgen_throw_6b64449b9b9ed33c: function(arg0, arg1) {
        throw new Error(getStringFromWasm0(arg0, arg1));
      },
      __wbg_getRandomValues_cc7f052a444bb2ce: function() {
        return handleError(function(arg0, arg1) {
          globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
        }, arguments);
      },
      __wbg_new_from_slice_b6858b485924da4e: function(arg0, arg1) {
        const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
        return ret;
      },
      __wbindgen_init_externref_table: function() {
        const table = wasm.__wbindgen_externrefs;
        const offset = table.grow(4);
        table.set(0, void 0);
        table.set(offset + 0, void 0);
        table.set(offset + 1, null);
        table.set(offset + 2, true);
        table.set(offset + 3, false);
      }
    };
    return {
      __proto__: null,
      "./df_bg.js": import0
    };
  }
  var DFStateFinalization = typeof FinalizationRegistry === "undefined" ? { register: () => {
  }, unregister: () => {
  } } : new FinalizationRegistry((ptr) => wasm.__wbg_dfstate_free(ptr >>> 0, 1));
  function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc_command_export();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
  }
  function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
  }
  function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
  }
  var cachedFloat32ArrayMemory0 = null;
  function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
      cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
  }
  function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(ptr, len);
  }
  var cachedUint8ArrayMemory0 = null;
  function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
      cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
  }
  function handleError(f, args) {
    try {
      return f.apply(this, args);
    } catch (e) {
      const idx = addToExternrefTable0(e);
      wasm.__wbindgen_exn_store_command_export(idx);
    }
  }
  function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
  }
  var cachedTextDecoder = typeof TextDecoder === "undefined" ? null : new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
  cachedTextDecoder && cachedTextDecoder.decode();
  var MAX_SAFARI_DECODE_BYTES = 2146435072;
  var numBytesDecoded = 0;
  function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
      cachedTextDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
      cachedTextDecoder && cachedTextDecoder.decode();
      numBytesDecoded = len;
    }
    return cachedTextDecoder ? cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len)) : "";
  }
  var WASM_VECTOR_LEN = 0;
  var wasmModule;
  var wasm;
  function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
  }
  function initSync(module) {
    if (wasm !== void 0) return wasm;
    if (module !== void 0) {
      if (Object.getPrototypeOf(module) === Object.prototype) {
        ({ module } = module);
      } else {
        console.warn("using deprecated parameters for `initSync()`; pass a single object instead");
      }
    }
    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
      module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
  }

  // src/worklet.ts
  var PROCESSOR_NAME = "deepfilternet-processor";
  var WORKLET_QUANTUM = 128;
  // Local change: the upstream resampler (linear interpolation up, block average
// down) has no anti-imaging or anti-alias filtering, so at any context rate other
// than 48 kHz its images fold back into the voice: measured +21 dB (RNNoise) and
// +24 dB (DFN3) between 8 and 20 kHz, audible as static on every word. Replaced
// with a Blackman-windowed sinc: 32 taps at 1:1, and the window widens as the
// decimation ratio grows (a fixed 32-tap kernel only manages -39 dB at 96k -> 48k,
// where 30 kHz folds to 18 kHz). Images land at -94 dB at 44.1 kHz and -75 dB at
// 96 kHz, passband flat to 15 kHz. See CUSTOMIZATIONS.md 8.1d.
class Resampler{sourceSampleRate;targetSampleRate;bufferSize;passthroughRate;step;cutoff;kern;hist;age;outBuffer;half;
  static KERNEL_HALF=16;
  static KERNEL_MAX_HALF=64;
  static KERNEL_TABLE=4096;
  static kernel(cutoff,half){const T=this.KERNEL_TABLE,k=new Float32Array(T+1);
    for(let i=0;i<=T;i++){const u=(i/T)*half,x=cutoff*u,s=x===0?1:Math.sin(Math.PI*x)/(Math.PI*x),r=u/half,
      w=.42+.5*Math.cos(Math.PI*r)+.08*Math.cos(2*Math.PI*r);k[i]=cutoff*s*w}
    return k}
  constructor(rateIn,rateOut,block){this.sourceSampleRate=rateIn,this.targetSampleRate=rateOut,this.bufferSize=block,
    this.passthroughRate=rateIn===rateOut,this.step=rateIn/rateOut,this.cutoff=Math.min(1,rateOut/rateIn);
    const C=this.constructor;
    this.half=Math.min(C.KERNEL_MAX_HALF,Math.round(C.KERNEL_HALF/this.cutoff));
    this.kern=C.kernel(this.cutoff,this.half),this.hist=new Float32Array(this.half*2),this.age=this.half,
    this.outBuffer=new Float32Array(Math.ceil(block*(rateOut/rateIn))+8)}
  tap(u){const H=this.half,dist=u<0?-u:u;if(dist>=H)return 0;
    const pos=(dist/H)*this.constructor.KERNEL_TABLE,i=pos|0,f=pos-i,k=this.kern;return k[i]*(1-f)+k[i+1]*f}
  resample(x){if(this.passthroughRate)return x;
    const hist=this.hist,taps=hist.length,out=this.outBuffer,H=this.half;let n=0;
    for(let s=0;s<x.length;s++){hist.copyWithin(1,0,taps-1),hist[0]=Number.isFinite(x[s])?x[s]:0,this.age+=1;
      while(this.age>=H){let acc=0,sum=0;
        for(let a=0;a<taps;a++){const c=this.tap(a-this.age);acc+=hist[a]*c,sum+=c}
        if(sum>1e-6)acc/=sum;
        if(n>=out.length)break;
        out[n++]=Number.isFinite(acc)?acc:0,this.age-=this.step}
      if(n>=out.length)break}
    return out.slice(0,n)}}
  var DeepFilterProcessor = class extends AudioWorkletProcessor {
    #handle = 0;
    #frameLength = 0;
    #input = new Float32Array(0);
    #output = new Float32Array(0);
    #temp = new Float32Array(0);
    #write = 0;
    #readIn = 0;
    #writeOut = 0;
    #readOut = 0;
    #ready = false;
    #readySent = false;
    #stopped = false;
    #bypass = false;
    #lastInputAt = null;
    #clock = 0;
    #mute = 0;
    #inRes = null;
    #outRes = null;
    constructor(options) {
      super();
      const opts = options.processorOptions;
      this.#inRes = new Resampler(sampleRate, 48000, 960);
      this.#outRes = new Resampler(48000, sampleRate, 960);
      try {
        initSync({ module: opts.wasmModule });
        this.#handle = df_create_default(opts.attenuationLimit ?? 100);
        this.#frameLength = df_get_frame_length(this.#handle);
        const ring = this.#frameLength * 4;
        this.#input = new Float32Array(ring);
        this.#output = new Float32Array(ring);
        this.#temp = new Float32Array(this.#frameLength);
        // Local change: the first inference costs ~17 ms (measured, 6x a 128-sample
        // quantum at 48 kHz) because of lazy wasm compilation; do it here on silence
        // so it never lands mid-stream.
        try {
          df_process_frame(this.#handle, this.#temp);
        } catch {
          /* warm-up is best effort */
        }
        this.#ready = true;
      } catch (e) {
        // Local change: say so, instead of silently passing audio through forever
        this.#ready = false;
        this.port.postMessage({
          type: "stoat-nc",
          event: "init-failed",
          processor: "deepfilternet",
          error: String(e && e.message ? e.message : e),
        });
      }
      // Local change: the constructor does 0.8-1 s of wasm work on the audio
      // thread. Say when it is over so the page can wait for it (the node object
      // exists long before this line runs).
      this.port.postMessage({ type: "stoat-nc", event: "constructed", processor: "deepfilternet", ok: this.#ready });
      this.port.onmessage = (event) => {
        const data = event.data || {};
        if (data.type === "stoat-ping") {
          // the page may have attached its listener after the greeting above
          this.port.postMessage({ type: "stoat-nc", event: "constructed", processor: "deepfilternet", ok: this.#ready });
          return;
        }
        if (data.type === "stoat-stop") {
          // a node the page threw away must not keep a DFState alive in the
          // context's wasm memory; returning false ends the processor
          this.#stopped = true;
          return;
        }
        if (data.type === "setAttenuationLimit" && typeof data.value === "number") {
          if (this.#ready) df_set_atten_lim(this.#handle, data.value);
        }
        if (data.type === "setEnabled") {
          this.#bypass = data.value === false;
        }
      };
    }
    #available(write, read) {
      return (write - read + this.#input.length) % this.#input.length;
    }
    #flush() {
      this.#mute = 4;          // ~the model's latency, in processed frames
      this.#input.fill(0);
      this.#output.fill(0);
      if (this.#temp) this.#temp.fill(0);
      this.#write = 0;
      this.#readIn = 0;
      this.#writeOut = 0;
      this.#readOut = 0;
    }
    process(inputs, outputs) {
      if (this.#stopped) return false;
      const input = inputs[0]?.[0];
      const output = outputs[0]?.[0];
      // the node is kept for the whole call (one per context); when the mic comes
      // back after a real gap its rings still hold the old audio and the model
      // state is stale, which replayed ~37 ms of speech at -6 dBFS on a mode
      // switch back. A short restart (~30 ms) must NOT flush.
      // no global currentTime here: the worklet can also be driven by the offline
      // test harness, so keep our own clock (one quantum per call)
      this.#clock += WORKLET_QUANTUM / (typeof sampleRate === "number" ? sampleRate : 48000);
      if (input) {
        if (this.#lastInputAt !== null && this.#clock - this.#lastInputAt > 0.1) this.#flush();
        this.#lastInputAt = this.#clock;
      }
      if (!input || !output) return true;
      if (!this.#ready || this.#bypass) {
        for (const dest of outputs) {
          for (const channel of dest) channel.set(input);
        }
        return true;
      }
      const ring = this.#input.length;
      const up = this.#inRes.resample(input);
      for (let i = 0; i < up.length; i++) {
        this.#input[this.#write] = Number.isFinite(up[i]) ? up[i] : 0;
        this.#write = (this.#write + 1) % ring;
      }
      while (this.#available(this.#write, this.#readIn) >= this.#frameLength) {
        for (let i = 0; i < this.#frameLength; i++) {
          this.#temp[i] = this.#input[this.#readIn];
          this.#readIn = (this.#readIn + 1) % ring;
        }
        const processed = df_process_frame(this.#handle, this.#temp);
        if (this.#mute > 0) { this.#mute -= 1; processed.fill(0); }
        const down = this.#outRes.resample(processed);
        for (let i = 0; i < down.length; i++) {
          this.#output[this.#writeOut] = Number.isFinite(down[i]) ? down[i] : 0;
          this.#writeOut = (this.#writeOut + 1) % ring;
        }
      }
      // Local change: always write the block. The old version left it untouched
      // when the output ring had fewer than 128 samples (the first ~4 quanta of
      // every engagement), and an untouched buffer keeps whatever was in it.
      const have = this.#available(this.#writeOut, this.#readOut);
      const take = Math.min(WORKLET_QUANTUM, have);
      for (const dest of outputs) {
        for (const channel of dest) {
          let pos = this.#readOut;
          for (let i = 0; i < WORKLET_QUANTUM; i++) {
            channel[i] = i < take ? this.#output[pos] : 0;
            if (i < take) pos = (pos + 1) % ring;
          }
        }
      }
      this.#readOut = (this.#readOut + take) % ring;
      // Local change: tell the page the filter is live. The join blip waits for
      // this instead of guessing: the node's constructor does ~0.5-1 s of wasm
      // work on the audio thread, and a blip started before it lands in the hole.
      if (!this.#readySent && this.#ready) {
        this.#readySent = true;
        this.port.postMessage({ type: "stoat-nc", event: "ready", processor: "deepfilternet" });
      }
      return true;
    }
  };
  registerProcessor(PROCESSOR_NAME, DeepFilterProcessor);
})();
