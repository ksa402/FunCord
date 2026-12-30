// What happens to the microphone before anybody hears it, on the sound's own thread: noise is taken out if one asked
// for it (GTCRN, a very small network that runs here and sends nothing anywhere), and while nobody speaks nothing passes.
const FRAME = 512, LOOK = 1024; // the door is decided every 11 ms and opens for what came 21 ms before, so no word loses its beginning
const db = (power) => 10 * Math.log10(power + 1e-10);
class Filter { // second order; `low` or high pass
  constructor(hz, low) { const w = (2 * Math.PI * hz) / sampleRate, a = Math.sin(w) / Math.SQRT2, c = Math.cos(w), k = low ? 1 - c : 1 + c; Object.assign(this, { b0: k / 2 / (1 + a), b1: (low ? k : -k) / (1 + a), a1: (-2 * c) / (1 + a), a2: (1 - a) / (1 + a), x1: 0, x2: 0, y1: 0, y2: 0 }); }
  run(x) { const y = this.b0 * (x + this.x2) + this.b1 * this.x1 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; return (this.y1 = Math.abs(y) < 1e-20 ? 0 : y); }
}
class Cleaner {
  constructor(bytes) {
    const e = new WebAssembly.Instance(new WebAssembly.Module(bytes), { a: { a() { throw new Error("gtcrn"); }, b: () => 0 } }).exports; e.d();
    this.run = e.j; this.state = e.e(); this.at = e.k(3072); this.to = e.k(3072); this.memory = e.c; this.view(); this.n = 0; this.out = new Float32Array(768);
  }
  view() { this.from = new Float32Array(this.memory.buffer, this.at, 768); this.back = new Float32Array(this.memory.buffer, this.to, 768); }
  block(x) {
    const n = this.n; this.from.set(x, n); x.set(this.out.subarray(n, n + 128)); this.n = n + 128;
    if (this.n === 768) { this.n = 0; this.run(this.state, this.at, this.to); if (!this.from.length) this.view(); this.out.set(this.back); }
  }
}
class Voice extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super(); this.x = new Float32Array(128); this.rumble = new Filter(80); this.above = new Filter(140); this.below = new Filter(3800, true); this.soft = new Filter(900, true);
    this.late = new Float32Array(LOOK); this.at = 0; this.n = 0; this.power = this.whole = 0; this.step = Math.max(1, Math.round(sampleRate / 6000)); this.few = new Float32Array(256); this.sum = this.count = 0;
    this.floor = -55; this.run = this.hold = this.plain = 0; this.open = false; this.gain = 0; this.rest = 0; this.told = 0; this.age = 0; this.even = 0; this.mean = -100; this.set(o); this.port.onmessage = ({ data }) => this.set(data);
  }
  set(o) {
    if ("limit" in o) this.limit = o.limit; if ("watch" in o) this.watch = o.watch; // limit: "auto", or decibels; -100 lets everything through
    if (o.engine) { try { this.cleaner = new Cleaner(o.engine); } catch (e) { this.port.postMessage({ failed: String(e) }); } } if ("clean" in o) this.clean = o.clean; if (o.end) this.over = true;
  }
  // How much the last 40 ms repeat themselves the way a voice does. A click, a tap or breath does not.
  voiced() {
    const d = this.few, N = 150; let best = 0, e0 = 0; for (let i = 256 - N; i < 256; i++) e0 += d[i] * d[i]; if (e0 < 1e-9) return false;
    for (let lag = Math.round(sampleRate / this.step / 400), end = Math.min(255 - N, Math.round(sampleRate / this.step / 75)); lag <= end; lag++) { let c = 0, e = 0; for (let i = 256 - N; i < 256; i++) { c += d[i] * d[i - lag]; e += d[i - lag] * d[i - lag]; } best = Math.max(best, c / Math.sqrt(e0 * e + 1e-12)); }
    return best > 0.62;
  }
  // Called every 11 ms: is somebody speaking?
  decide() {
    const level = db(this.power / FRAME), whole = db(this.whole / FRAME), ms = (FRAME / sampleRate) * 1000; this.power = this.whole = 0; let limit = this.limit;
    if (limit === "auto") {
      limit = Math.max(-62, Math.min(-20, this.floor + (this.floor > -45 ? 6 : 9))); const up = level > limit; let voice = up && this.voiced();
      // A hum repeats itself like a voice, but it never changes: what stays the same for three seconds is not somebody speaking.
      this.even = voice && Math.abs(level - this.mean) < 2.5 ? this.even + ms : 0; this.mean += (level - this.mean) * 0.1; if (this.even > 3000) voice = false; this.age += ms; this.run = up ? this.run + 1 : 0; this.plain = !up || voice ? 0 : this.plain + ms;
      if (voice ? this.run >= 2 : this.run >= 7) { this.open = true; this.hold = 320; } else if (this.open && (this.hold -= ms) <= 0) this.open = false;
      // The room's own noise: followed down at once, up slowly, and quickly when something steady without a voice goes on.
      this.floor = Math.max(-75, Math.min(-29, level < this.floor ? this.floor + (level - this.floor) * 0.25 : this.floor + (Math.min(level - this.floor, this.plain > (this.age < 3000 ? 200 : 900) ? (this.age < 3000 ? 45 : 14) : voice ? 0.2 : 3) * ms) / 1000));
    } else if (limit <= -100 || whole > limit) { this.open = true; this.hold = 260; } else if (whole < limit - 3 && (this.hold -= ms) <= 0) this.open = false;
    if (this.watch && ++this.told >= 4) { this.told = 0; this.port.postMessage({ level: this.limit === "auto" ? level : whole, limit, open: this.open }); }
  }
  process([input], [output]) {
    if (this.over) return false; const x = this.x, from = input?.[0]; if (!output?.[0]) return true; let still = !from;
    if (from) { x.set(from); still = x.every((v) => v === 0); }
    // A microphone that is closed costs nothing: after a second of true silence no work is done.
    if (!still) this.rest = 0; else { x.fill(0); if ((this.rest += 128) > sampleRate) { this.open = false; this.gain = 0; if (this.watch && this.rest % (128 * 40) === 0) this.port.postMessage({ level: -100, limit: this.limit === "auto" ? this.floor + 9 : this.limit, open: false }); return true; } }
    if (this.clean || this.limit === "auto") for (let i = 0; i < 128; i++) x[i] = this.rumble.run(x[i]);
    if (this.clean && this.cleaner) this.cleaner.block(x);
    const auto = this.limit === "auto", all = this.limit <= -100, to = output[0], fast = 1 - Math.exp(-1 / (0.003 * sampleRate)), slow = 1 - Math.exp(-1 / (0.045 * sampleRate));
    for (let i = 0; i < 128; i++) {
      const v = x[i]; this.whole += v * v;
      if (auto) { const b = this.below.run(this.above.run(v)); this.power += b * b; this.sum += this.soft.run(v); if (++this.count === this.step) { this.few.set(this.few.subarray(1)); this.few[255] = this.sum / this.step; this.sum = this.count = 0; } }
      if (all) { to[i] = v; continue; } // nothing is held back, so nothing is late
      const late = this.late[this.at]; this.late[this.at] = v; this.at = (this.at + 1) % LOOK; const goal = this.open ? 1 : 0; this.gain += (goal - this.gain) * (goal > this.gain ? fast : slow); to[i] = this.gain < 0.0005 ? 0 : late * this.gain;
    }
    if ((this.n += 128) >= FRAME) { this.n = 0; this.decide(); }
    for (let c = 1; c < output.length; c++) output[c].set(to); return true;
  }
}
registerProcessor("funcord-voice", Voice);
