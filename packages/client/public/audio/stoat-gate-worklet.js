// stoat-gate-worklet.js — input noise gate, first stage of the mic path.
//
// Sits between the noise filter and Input Volume: when the (post-filter) level
// drops below a threshold the gate closes (gain -> 0) so the filtered noise floor
// stays out of the encoder; speech above the threshold opens it (unity gain).
// The threshold is independent of Input Volume: the gate runs before it.
// Detection: RMS over a ~10 ms ring (480 samples @ 48 kHz), one-pole smoothed
// (tau ~ 30 ms), levelDb = 20*log10(rms) with full-scale 1.0, floored at -120.
// Open when levelDb >= thresholdDb; close after ~200 ms below thresholdDb - 6
// (6 dB of hysteresis keeps it from chattering inside the band). Open ramp ~10 ms,
// close ramp ~50 ms (per-sample one-pole toward the target). thresholdDb -80 means
// off: the helper sends enabled:false, the gate is exact unity and reports open
// (meter stays live).
// PTT (ptt:true) forces unity while levelDb keeps reporting, so the meter never
// blinks while holding the talk button.
//
// Construct with:
//   new AudioWorkletNode(ctx, "stoat-gate", {
//     numberOfInputs: 1, numberOfOutputs: 1,
//     channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1],
//   })
// Config in on port:  {type:"stoat-gate-config", thresholdDb, enabled, ptt}
// Reports out on port every ~33 ms: {type:"stoat-gate", levelDb, open, gainDb, nan}
//   levelDb = pre-gate (post-filter) input level, floored at -120
//   open    = gate state (off and PTT hold unity, so both report open:true)
//   gainDb  = current gain in dB (0 when open, -> -120 while closed)
//   nan     = non-finite input samples replaced by 0 since start
// Never stops on its own (a wired gate must never go silent): the owner sends
// port.postMessage({type:"stop"}) to a gate it has replaced; process() then returns
// false. With nothing connected it runs a cheap idle path (outputs silence, skips
// the DSP loop).
class StoatGate extends AudioWorkletProcessor {
  constructor() {
    super();
    const fs = sampleRate;
    this.win = Math.max(1, Math.round(0.01 * fs)); // ~10 ms detector window
    this.rb = new Float32Array(this.win);
    this.rp = 0;
    this.sums = 0; // running sum of squares over the window (recomputed periodically)
    this.n = 0;
    this.tau = 0.03 * fs; // one-pole smoothing of the linear RMS
    this.holdNeed = 0.2 * fs; // frames below the hysteresis floor before closing
    this.aUp = Math.exp(-1 / (0.01 * fs)); // open ramp, tau ~ 10 ms
    this.aDn = Math.exp(-1 / (0.05 * fs)); // close ramp, tau ~ 50 ms
    this.th = -60;
    this.enabled = true;
    this.ptt = false;
    this.open = false;
    this.hold = 0;
    this.g = 1;
    this.amp = 0;
    this.levelDb = -120;
    this.nan = 0;
    this.stopped = false;
    this.since = 0;
    this.every = Math.round(fs / 30); // report every ~33 ms (~30 Hz)
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === "stoat-gate-config") {
        const t = Number.isFinite(d.thresholdDb) ? Math.max(-80, Math.min(-10, d.thresholdDb)) : -60;
        this.th = t;
        this.enabled = d.enabled !== false;
        this.ptt = d.ptt === true;
        if (this.ptt || !this.enabled) { this.open = true; this.hold = 0; }
      } else if (d.type === "stop") {
        this.stopped = true;
      }
    };
  }
  process(inputs, outputs) {
    const ins = inputs[0] || [];
    const outs = outputs[0] || [];
    const frames = outs.length ? outs[0].length : 128;
    if (this.stopped) return false;
    if (ins.length === 0 && this.g > 0.99999) {
      // idle: nothing connected and nothing left moving
      for (let c = 0; c < outs.length; c++) outs[c].fill(0);
      return this.report(frames);
    }
    const ch = ins[0] || [];
    const o0 = outs.length ? outs[0] : null;
    const win = this.win, rb = this.rb;
    const k = 1 - Math.exp(-frames / this.tau); // smoothing step for this block
    const target = this.enabled ? (this.open ? 1 : 0) : 1;
    for (let i = 0; i < frames; i++) {
      let x = ch.length ? ch[i] : 0;
      if (!Number.isFinite(x)) { x = 0; this.nan++; }
      // ring: sum of squares, outgoing sample removed, new sample added
      const old = rb[this.rp];
      this.sums += x * x - old * old;
      rb[this.rp] = x;
      this.rp = this.rp + 1 === win ? 0 : this.rp + 1;
      if (this.enabled) {
        this.g += (target - this.g) * (target > this.g ? 1 - this.aUp : 1 - this.aDn);
      } else {
        this.g = 1; // off: exact unity
      }
      if (o0) o0[i] = x * this.g;
      this.n++;
    }
    if ((this.n & 0xffff) === 0) { // incremental sums drift: recompute from the ring
      let t = 0;
      for (let j = 0; j < win; j++) t += rb[j] * rb[j];
      this.sums = t;
    }
    const rms = Math.sqrt(Math.max(0, this.sums) / win);
    this.amp += (rms - this.amp) * k;
    this.levelDb = 20 * Math.log10(Math.max(this.amp, 1e-6));
    if (this.ptt) { this.open = true; this.hold = 0; }
    else if (!this.enabled) { this.open = true; /* off: unity, meter only */ }
    else if (this.levelDb >= this.th) { this.open = true; this.hold = 0; }
    else if (this.levelDb < this.th - 6) {
      this.hold += frames;
      if (this.hold >= this.holdNeed) { this.open = false; this.hold = 0; }
    }
    for (let c = 1; c < outs.length; c++) outs[c].fill(0);
    return this.report(frames);
  }
  report(frames) {
    this.since += frames;
    if (this.since >= this.every) {
      this.since = 0;
      this.port.postMessage({
        type: "stoat-gate",
        levelDb: this.levelDb,
        open: this.open,
        gainDb: 20 * Math.log10(Math.max(this.g, 1e-6)),
        nan: this.nan,
      });
    }
    return true;
  }
}
registerProcessor("stoat-gate", StoatGate);