// stoat-limiter-worklet.js — look-ahead peak limiter, last stage of a voice path.
//
// Guarantees |output| <= ceiling on every channel, every sample. Below the
// ceiling the signal is untouched (only delayed by the look-ahead). No make-up
// gain, no compression of normal speech: it only acts on peaks that would clip.
// Channels are linked (one gain for all), so stereo keeps its image.
//
// Gain path, per sample:
//   need = ceiling / max|x| over channels (1 when under the ceiling)
//   m    = minimum of `need` over the next L samples (sliding-window minimum)
//   avg  = mean of the last L values of m (a ramp that reaches the needed gain
//          exactly when the peak leaves the delay line — no overshoot possible)
//   g    = avg when going down (instant), exponential release when going up
// Output = x delayed by L samples, times g, then a final clamp at the ceiling
// (a guard against float rounding; `overs` counts any sample it had to touch).
//
// Construct with:
//   new AudioWorkletNode(ctx, "stoat-limiter", {
//     numberOfInputs: 1, numberOfOutputs: 1,
//     // mic chain: channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1]
//     // playback:  leave the defaults (output follows the input's channel count)
//     processorOptions: { ceilingDb: -1, lookaheadMs: 5, releaseMs: 150 },
//   })
// Reports {type:"stoat-limiter", reductionDb, overs, nan} every ~100 ms on
// port: reductionDb = deepest gain reduction in that window (0 = idle),
// overs = samples clamped since start (expected 0), nan = non-finite input
// samples replaced by 0 since start.
// Never stops on its own (a wired limiter must never go silent). The owner sends
// port.postMessage({type:"stop"}) to a limiter it has replaced; process() then
// returns false and the node can be collected. With nothing connected it runs a
// cheap idle path (outputs silence, skips the DSP loop).
class StoatLimiter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    const fs = sampleRate;
    this.C = Math.pow(10, (o.ceilingDb ?? -1) / 20);
    this.Cg = this.C * 0.99999; // gain target 0.0001 dB under the clamp: float rounding can never reach the clamp
    this.L = Math.max(1, Math.round(((o.lookaheadMs ?? 5) / 1000) * fs));
    this.aRel = Math.exp(-1 / (((o.releaseMs ?? 150) / 1000) * fs));
    const L = this.L;
    this.dl = [new Float32Array(L), new Float32Array(L)]; // delay lines (max 2 channels)
    this.pos = 0;
    this.cap = L + 2; // monotonic deque of (need, index) over the window [n-L, n]
    this.qv = new Float64Array(this.cap);
    this.qi = new Float64Array(this.cap);
    this.qh = 0;
    this.qt = 0;
    this.qn = 0;
    this.avg = new Float64Array(L).fill(1); // last L window minimums
    this.ap = 0;
    this.asum = L;
    this.n = 0;
    this.g = 1;
    this.minG = 1;
    this.overs = 0;
    this.nan = 0;
    this.zeros = 0; // consecutive zero input samples (idle path once the delay line is clean)
    this.stopped = false;
    this.port.onmessage = (e) => { if (e.data && e.data.type === "stop") this.stopped = true; };
    this.since = 0;
    this.every = Math.round(0.1 * fs);
  }
  process(inputs, outputs) {
    const ins = inputs[0] || [];
    const outs = outputs[0] || [];
    const frames = outs.length ? outs[0].length : 128;
    if (this.stopped) return false;
    if (ins.length === 0 && this.zeros >= this.L && this.g > 0.99999) {
      // idle: nothing connected and nothing left in the delay line
      for (let c = 0; c < outs.length; c++) outs[c].fill(0);
      return this.report(frames);
    }
    const C = this.C, Cg = this.Cg, L = this.L, cap = this.cap, qv = this.qv, qi = this.qi, avg = this.avg;
    const nIn = Math.min(ins.length, 2);
    const a0 = nIn > 0 ? ins[0] : null, a1 = nIn > 1 ? ins[1] : null;
    const d0 = this.dl[0], d1 = this.dl[1];
    const o0 = outs.length > 0 ? outs[0] : null, o1 = outs.length > 1 ? outs[1] : null;
    for (let k = 0; k < frames; k++) {
      let x0 = a0 ? a0[k] : 0;
      if (!Number.isFinite(x0)) { x0 = 0; this.nan++; }
      let x1 = x0; // mono input feeds both delay lines
      if (a1) { x1 = a1[k]; if (!Number.isFinite(x1)) { x1 = 0; this.nan++; } }
      this.zeros = x0 === 0 && x1 === 0 ? this.zeros + 1 : 0;
      const p0 = x0 < 0 ? -x0 : x0, p1 = x1 < 0 ? -x1 : x1;
      const peak = p0 > p1 ? p0 : p1;
      const need = peak > Cg ? Cg / peak : 1;
      // push `need`, keeping the deque increasing from head to tail
      while (this.qn > 0) {
        const last = this.qt === 0 ? cap - 1 : this.qt - 1;
        if (qv[last] >= need) { this.qt = last; this.qn--; } else break;
      }
      qv[this.qt] = need;
      qi[this.qt] = this.n;
      this.qt = this.qt + 1 === cap ? 0 : this.qt + 1;
      this.qn++;
      while (qi[this.qh] < this.n - L) { this.qh = this.qh + 1 === cap ? 0 : this.qh + 1; this.qn--; }
      const m = qv[this.qh];
      this.asum += m - avg[this.ap];
      avg[this.ap] = m;
      this.ap = this.ap + 1 === L ? 0 : this.ap + 1;
      if ((this.n & 0xffff) === 0) { let t = 0; for (let j = 0; j < L; j++) t += avg[j]; this.asum = t; }
      const target = this.asum / L;
      this.g = target < this.g ? target : this.aRel * this.g + (1 - this.aRel) * target;
      // delayed samples out
      const y0d = d0[this.pos], y1d = d1[this.pos];
      d0[this.pos] = x0;
      d1[this.pos] = x1;
      this.pos = this.pos + 1 === L ? 0 : this.pos + 1;
      let y0 = y0d * this.g, y1 = y1d * this.g;
      if (y0 > C) { y0 = C; this.overs++; } else if (y0 < -C) { y0 = -C; this.overs++; }
      if (y1 > C) { y1 = C; this.overs++; } else if (y1 < -C) { y1 = -C; this.overs++; }
      if (o0) o0[k] = y0;
      if (o1) o1[k] = y1;
      if (this.g < this.minG) this.minG = this.g;
      this.n++;
    }
    for (let c = 2; c < outs.length; c++) outs[c].fill(0);
    return this.report(frames);
  }
  report(frames) {
    this.since += frames;
    if (this.since >= this.every) {
      this.since = 0;
      this.port.postMessage({ type: "stoat-limiter", reductionDb: 20 * Math.log10(this.minG), overs: this.overs, nan: this.nan });
      this.minG = 1;
    }
    return true;
  }
}
registerProcessor("stoat-limiter", StoatLimiter);
