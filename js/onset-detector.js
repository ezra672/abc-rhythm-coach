// Drum-hit (onset) detector. Runs one sample at a time so the exact same code is used
// live (inside the AudioWorklet) and offline (tests, re-analysis of recordings).
//
// Idea: high-pass the signal, follow its peak envelope, and call it a hit when the envelope
// jumps above (a) an absolute threshold set by the sensitivity slider, (b) a multiple of the
// room's noise floor, and (c) a multiple of the recent level (so the ring of the last hit
// does not re-trigger). A short "refractory" gap stops one stroke counting twice.

export const DEFAULT_DETECTOR = {
  sensitivity: 42,     // 0..100, maps to an absolute threshold of -12..-60 dBFS (42 = -32 dBFS)
  highpassHz: 120,     // remove rumble / handling noise
  refractoryMs: 120,   // ignore re-triggers this soon after a hit (app sets it per song)
  riseRatio: 2.2,      // envelope must jump this much above the recent level
  noiseRatio: 4,       // ...and this much above the noise floor
  peakHoldMs: 15,      // measure the hit's loudness over this time after the trigger
};

export function sensitivityToThreshold(sensitivity) {
  // Bottom end extended from -20 to -12 dBFS (Dec 2026): the old lowest setting was still too sensitive.
  const db = -12 - 0.48 * Math.max(0, Math.min(100, sensitivity));
  return Math.pow(10, db / 20);
}

export class OnsetDetector {
  constructor(sampleRate, params = {}) {
    this.sr = sampleRate;
    this.setParams({ ...DEFAULT_DETECTOR, ...params });
    this.reset();
  }

  setParams(p) {
    this.p = { ...(this.p || DEFAULT_DETECTOR), ...p };
    const sr = this.sr;
    const rc = 1 / (2 * Math.PI * this.p.highpassHz);
    this.hpA = rc / (rc + 1 / sr);
    this.fastRel = Math.exp(-1 / (0.005 * sr));   // 5 ms release
    this.slowCoef = Math.exp(-1 / (0.12 * sr));   // 120 ms smoothing
    this.noiseUp = Math.exp(-1 / (2.0 * sr));     // noise floor rises slowly (2 s)
    this.noiseDown = Math.exp(-1 / (0.05 * sr));  // ...and falls quickly
    this.threshold = sensitivityToThreshold(this.p.sensitivity);
    this.refractory = Math.round(this.p.refractoryMs / 1000 * sr);
    this.peakHold = Math.round(this.p.peakHoldMs / 1000 * sr);
  }

  reset() {
    this.prevX = 0; this.prevY = 0;
    this.fast = 0; this.slow = 0; this.noise = 1e-4;
    this.sinceLast = 1e9;
    this.pending = null; // { frame, peak, left }
  }

  // Process one block. `startFrame` is the absolute frame index of block[0].
  // Calls onHit(frame, peak) for each hit (frame = when the hit started).
  process(block, startFrame, onHit) {
    const p = this.p;
    for (let i = 0; i < block.length; i++) {
      const x = block[i];
      const y = this.hpA * (this.prevY + x - this.prevX);
      this.prevX = x; this.prevY = y;
      const a = y < 0 ? -y : y;

      const slowBefore = this.slow;
      this.fast = a > this.fast ? a : this.fast * this.fastRel;
      this.slow = this.slowCoef * this.slow + (1 - this.slowCoef) * this.fast;
      const nc = this.fast > this.noise ? this.noiseUp : this.noiseDown;
      this.noise = nc * this.noise + (1 - nc) * this.fast;
      this.sinceLast++;

      if (this.pending) {
        if (this.fast > this.pending.peak) this.pending.peak = this.fast;
        if (--this.pending.left <= 0) {
          onHit(this.pending.frame, this.pending.peak);
          this.pending = null;
        }
        continue;
      }

      if (
        this.sinceLast > this.refractory &&
        this.fast > this.threshold &&
        this.fast > this.noise * p.noiseRatio &&
        this.fast > slowBefore * p.riseRatio
      ) {
        this.sinceLast = 0;
        this.pending = { frame: startFrame + i, peak: this.fast, left: this.peakHold };
      }
    }
  }

  // Current level (for meters).
  level() { return this.fast; }
}

// Offline helper: run the detector over a whole buffer, return hit times in seconds.
export function detectOnsets(samples, sampleRate, params = {}, blockSize = 128) {
  const det = new OnsetDetector(sampleRate, params);
  const hits = [];
  for (let s = 0; s < samples.length; s += blockSize) {
    det.process(samples.subarray(s, Math.min(s + blockSize, samples.length)), s,
      (frame, peak) => hits.push({ t: frame / sampleRate, peak }));
  }
  return hits;
}
