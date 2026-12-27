// RNNoiseWorklet.js — vendored copy of the AudioWorklet that stoat's client loads
// as the "enhanced" noise-suppression stage (stoat-voice-processor).
//
// Upstream: github.com/dadadah/livekit-rnnoise-processor @ 5edbd8a06a95c2c1736d38458ed34793e8d90bae
//           (Apache-2.0), served unmodified from jsDelivr until 2026-12-06.
// Served locally at /audio/RNNoiseWorklet.js; rnnoise.wasm sits beside it.
//
// Local changes — all of them are bug fixes; the rnnoise model itself is untouched:
//   1. linear() resampler no longer reads past the end of its input block.
//      Out-of-range reads on a Float32Array yield undefined -> NaN, and at a
//      44.1 kHz AudioContext (i.e. any client whose audio device is not 48 kHz)
//      a handful of NaN samples poisoned RNNoise's recursive state: from ~70 ms
//      into the call every output frame was NaN and the published mic track was
//      silent (measured: 98% NaN, RMS 0). This is the actual bug.
//   2. No non-finite sample is written into the rnnoise heap.
//   3. No non-finite sample leaves the worklet.
//   4. If the wasm module is not ready, the microphone is passed through
//      instead of emitting silence, so a failed model load degrades to
//      "unfiltered audio" instead of "muted mic".
//   5. The resampler is a Blackman-windowed sinc (32 taps) instead of linear
//      interpolation up / block average down. The upstream one has no
//      anti-imaging or anti-alias filter: at 44.1 kHz it sprayed +21 dB into
//      8-20 kHz (audible static on every word), and at 16 kHz (Bluetooth HFP)
//      it was worse. Images are now at -94 dB. Reproduce with a 44.1 kHz
//      AudioContext and compare input/output band energy.
//
// See CUSTOMIZATIONS.md for the verification commands.
async function e(e={}){var t=e,r=!!globalThis.AudioWorkletGlobalScope;console.log.bind(console);var s,i,n,o,a,h=console.error.bind(console),u=!1,l=!1;function f(){var e=m.buffer;a=new Uint8Array(e),t.HEAPF32=new Float32Array(e),new BigInt64Array(e),new BigUint64Array(e)}function c(){return r?"rnnoise.wasm":t.locateFile?(e="rnnoise.wasm",t.locateFile?t.locateFile(e,""):""+e):new URL("rnnoise.wasm",import.meta.url).href;var e}async function p(e){if(!s)try{var t=await(void 0)(e);return new Uint8Array(t)}catch{}return function(e){if(e==o&&s)return new Uint8Array(s);throw"both async and sync fetching of the wasm failed"}(e)}async function g(e,r){try{var s=await p(e);return await WebAssembly.instantiate(s,r)}catch(e){h(`failed to asynchronously prepare wasm: ${e}`),function(e){t.onAbort?.(e),h(e=`Aborted(${e})`),u=!0,e+=". Build with -sASSERTIONS for more info.";var r=new WebAssembly.RuntimeError(e);throw n?.(r),r}(e)}}var m,_=e=>{for(;e.length>0;)e.shift()(t)},d=[],R=e=>d.push(e),y=[],b=e=>y.push(e),w=(e,t)=>Math.ceil(e/t)*t,v=e=>{var t=(e-m.buffer.byteLength+65535)/65536|0;try{return m.grow(t),f(),1}catch(e){}};if(t.noExitRuntime&&t.noExitRuntime,t.print&&t.print,t.printErr&&(h=t.printErr),t.wasmBinary&&(s=t.wasmBinary),t.arguments&&t.arguments,t.thisProgram&&t.thisProgram,t.preInit)for("function"==typeof t.preInit&&(t.preInit=[t.preInit]);t.preInit.length>0;)t.preInit.shift()();var W,S={a:e=>{var t=a.length,r=104857600;if((e>>>=0)>r)return!1;for(var s=1;s<=4;s*=2){var i=t*(1+.2/s);i=Math.min(i,e+100663296);var n=Math.min(r,w(Math.max(e,i),65536));if(v(n))return!0}return!1}};return W=await async function(){function e(e,r){return function(e){t._malloc=e.d,t._free=e.e,t._rnnoise_init=e.f,t._rnnoise_create=e.g,t._rnnoise_destroy=e.h,t._rnnoise_process_frame=e.i,m=e.b,e.__indirect_function_table}(W=e.exports),f(),W}var r={a:S};return t.instantiateWasm?new Promise((s,i)=>{t.instantiateWasm(r,(t,r)=>{s(e(t))})}):(o??=c(),function(t){return e(t.instance)}(await async function(e,t,r){if(!e)try{var s=fetch(t,{credentials:"same-origin"});return await WebAssembly.instantiateStreaming(s,r)}catch(e){h(`wasm streaming compile failed: ${e}`),h("falling back to ArrayBuffer instantiation")}return g(t,r)}(s,o,r)))}(),function(){function e(){t.calledRun=!0,u||(l=!0,W.c(),i?.(t),t.onRuntimeInitialized?.(),function(){if(t.postRun)for("function"==typeof t.postRun&&(t.postRun=[t.postRun]);t.postRun.length;)R(t.postRun.shift());_(d)}())}!function(){if(t.preRun)for("function"==typeof t.preRun&&(t.preRun=[t.preRun]);t.preRun.length;)b(t.preRun.shift());_(y)}(),t.setStatus?(t.setStatus("Running..."),setTimeout(()=>{setTimeout(()=>t.setStatus(""),1),e()},1)):e()}(),l?t:new Promise((e,t)=>{i=e,n=t})}// Local change: the upstream resampler (linear interpolation up, block average
// down) has no anti-imaging or anti-alias filtering, so at any context rate other
// than 48 kHz its images fold back into the voice: measured +21 dB (RNNoise) and
// +24 dB (DFN3) between 8 and 20 kHz, audible as static on every word. Replaced
// with a Blackman-windowed sinc: 32 taps at 1:1, and the window widens as the
// decimation ratio grows (a fixed 32-tap kernel only manages -39 dB at 96k -> 48k,
// where 30 kHz folds to 18 kHz). Images land at -94 dB at 44.1 kHz and -75 dB at
// 96 kHz, passband flat to 15 kHz. See CUSTOMIZATIONS.md 8.1d.
class t{sourceSampleRate;targetSampleRate;bufferSize;passthroughRate;step;cutoff;kern;hist;age;outBuffer;half;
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
    return out.slice(0,n)}}const r=480;class s extends AudioWorkletProcessor{_rnWasmInterface;_rnContext=0;_rnPtr=0;_queueSize=4;_outputBuffer=[];_frameBufferIndex=0;_destroyed=!1;_initFailed=!1;_nonFinite=0;_nonFinitePosted=0;_qRing=new Float32Array(8192);_qLen=0;_qPos=0;_primed=!1;_debugLogs=!1;_vadLogs=!1;_shouldDenoise=!0;_inputResampler;_outputResampler;constructor(r){super(),this._debugLogs=r.processorOptions?.debugLogs??!1,this._vadLogs=r.processorOptions?.vadLogs??!1,this._debugLogs&&console.log(`Received a sample rate of ${sampleRate}`),this._debugLogs&&console.log("RNNoiseWorklet.constructor options:",r),this._inputResampler=new t(sampleRate,48e3,960),this._outputResampler=new t(48e3,sampleRate,960),this._handleEvent();const s=r.processorOptions?.rnnoiseBuffer,pre=r.processorOptions?.rnnoiseModule;if(!s&&!pre)throw"RNNoiseWorklet must be initialized with an rnnoise array buffer!";e({instantiateWasm:(e,t)=>{try{if(pre){t(new WebAssembly.Instance(pre,e),pre);return}const r=new WebAssembly.Module(s);t(new WebAssembly.Instance(r,e),r)}catch(x){this._initFailed=!0,this._rnWasmInterface=void 0,console.warn("stoat-nc: rnnoise failed to initialise, passing the mic through",x),this.port.postMessage({type:"stoat-nc",event:"init-failed",error:String(x&&x.message||x)})}}}).then(e=>{this.initRNNoise(e)}).catch(e=>{this._initFailed=!0,this._rnWasmInterface=void 0,console.warn("stoat-nc: rnnoise failed to initialise, passing the mic through",e),this.port.postMessage({type:"stoat-nc",event:"init-failed",error:String(e&&e.message||e)})})}initRNNoise(e){try{this._rnWasmInterface=e,this._rnContext=this._rnWasmInterface._rnnoise_create(),this._rnPtr=this._rnWasmInterface._malloc(r*this._queueSize),this._debugLogs&&console.log("RNNoiseWorklet context:",this._rnContext)}catch(e){this._debugLogs&&console.error("RNNoiseWorklet.constructor error",e),this._initFailed=!0,this._rnWasmInterface=void 0,this._rnContext=0,this._rnPtr=0,this.port.postMessage({type:"stoat-nc",event:"init-failed",error:String(e&&e.message||e)})}}removeNoise(){if(this._shouldDenoise)if(this._rnWasmInterface){const e=this._rnWasmInterface._rnnoise_process_frame(this._rnContext,this._rnPtr,this._rnPtr);this._readySent||(this._readySent=!0,this.port.postMessage({type:"stoat-nc",event:"ready"}));this._debugLogs&&this._vadLogs&&console.log("RNNoiseWorklet.process vad:",e)}else console.error("RNNoiseWorklet tried to process noise without the rnnoise wasm module")}process(e,t){if(this._destroyed||!this._inputResampler||!this._outputResampler)return!1;const _s=e[0],_i=t[0];if(!this._rnWasmInterface){if(_i&&_i[0]&&_s&&_s[0])for(const ch of _i)for(let k=0;k<ch.length;k++){const v=_s[0][k];ch[k]=Number.isFinite(v)?v:0}return!0}const s=e[0],i=t[0];if(this._debugLogs&&(s&&i&&s[0]&&i[0]&&s.length==i.length&&s[0].length==i[0].length||console.log("Inputs or outputs were not as expected:",s,i)),!s[0])return!0;const n=this._inputResampler.resample(s[0]);for(const e of n)this._rnWasmInterface.HEAPF32[(this._rnPtr>>2)+this._frameBufferIndex]=32768*(Number.isFinite(e)?e:0),this._frameBufferIndex++,this._frameBufferIndex>=r&&(this.removeNoise(),(()=>{const S=this._scratch||(this._scratch=new Float32Array(r)),H=this._rnWasmInterface.HEAPF32,b=this._rnPtr>>2;for(let j=0;j<r;j++)S[j]=H[b+j]/32768;const o=this._outputResampler.resample(S),R=this._qRing,M=R.length-1;for(let j=0;j<o.length;j++){R[(this._qPos+this._qLen)&M]=Number.isFinite(o[j])?o[j]:0,this._qLen=Math.min(this._qLen+1,M)}})(),this._frameBufferIndex=0);(()=>{const need=i[0].length;if(!need)return;const R=this._qRing,M=R.length-1;this._primed||(this._qLen>=512&&(this._primed=!0)),this._qLen>4096&&(this._qPos=(this._qPos+this._qLen-4096)&M,this._qLen=4096);const avail=this._primed?Math.min(need,this._qLen):0;let bad=0;i.forEach(e=>{for(let t=0;t<need;t++){const v=t<avail?R[(this._qPos+t)&M]:0;Number.isFinite(v)||bad++,e[t]=Number.isFinite(v)?v:0}}),this._qPos=(this._qPos+avail)&M,this._qLen-=avail,bad&&(this._nonFinite+=bad,this._nonFinite-this._nonFinitePosted>=1000&&(this._nonFinitePosted=this._nonFinite,this.port.postMessage({type:"stoat-nc",event:"non-finite",count:this._nonFinite}))) })(),this._debugLogs&&128!==i[0].length&&console.log("Output length was not 128 it was",i[0].length),!0}destroy(){this._destroyed?this._debugLogs&&console.log("Destroying an already destroyed RNNoiseWorklet."):(this._destroyed=!0,this._rnContext&&(this._debugLogs&&console.log("Destroying rnnoise module"),this._rnWasmInterface?._rnnoise_destroy(this._rnContext),this._rnWasmInterface?._free(this._rnPtr),this._rnWasmInterface=void 0,this._rnContext=0,this._rnPtr=0),this.port.close(),this._outputBuffer=[],this._inputResampler=void 0,this._outputResampler=void 0)}_handleEvent(){this.port.onmessage=e=>{"SET_ENABLED"===e.data.message?(this._shouldDenoise=e.data.enable??this._shouldDenoise,this._debugLogs&&console.log("RNNoiseWorklet.SET_ENABLED: ",this._shouldDenoise)):"DESTROY"===e.data.message&&(this._debugLogs&&console.log("RNNoiseWorklet.DESTROY"),this.destroy())}}}registerProcessor("RNNoiseWorklet",s);
