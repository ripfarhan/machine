/* Machine Studio — live tune: real-time pitch correction for the monitoring path (hear yourself tuned
   in the headphones while recording; the take itself is re-tuned offline afterwards).

   Method
   1. Pitch: YIN (cumulative-mean-normalised difference) on a copy decimated to ~12 kHz through a
      64-tap Blackman-sinc low-pass, every 64 decimated samples (~5.3 ms), over the last two longest
      periods (~27 ms). First dip under an adaptive threshold, then a dip at 1/2, 1/3 or 1/4 of that lag
      wins if it is nearly as deep (YIN's normalisation slightly favours long lags), parabolic
      interpolation, an octave-continuity check against the previous estimate, 3-point median.
      Voiced = dip under 0.22 (0.35 to stay voiced) + level gate; two unvoiced frames to drop out, and a
      dropout shorter than 50 ms continues the same note.
   2. Target: nearest allowed note (grid shifted by ref), with hysteresis that ignores vibrato: an instant
      switch needs the voice 0.6 st nearer the new note (more if the singer's recent vibrato is wider than
      that); smaller moves switch once the ~150 ms mean pitch is nearer the new note, or after ~27 ms
      for a steady (vibrato-free) voice. Someone sitting between two notes does not make it flip.
   3. Shift (semitones) = amount * correction + transpose, where correction = target - pitch, smoothed
      by a one-pole with time constant = retune ms (0 = instant; with retune > 0 a note starts
      uncorrected, so the attack is natural).
   4. Pitch shifting: real-time TD-PSOLA. Pitch marks are laid one period apart on the input, each one
      placed by cross-correlation with the period before it (so every grain is cut at the same point of
      the waveform) and gently held on the period's energy peak. Output grains are Hann windows +-1 input
      period wide, taken around the latest mark at or before the delayed read position and laid at the
      corrected output period. The output pitch is the grain spacing itself, so at retune 0 it is exactly
      the note whatever small error the detector has. Grains are not resampled, so formants stay put.
      Fractional positions are kept (Catmull-Rom read), so high notes do not jitter.
   5. Unvoiced input, or nothing to do (amount 0 and no transpose): the input delayed by the same
      latency. Dry and shifted paths meet with 8 ms smoothstep crossfades; the shifted path starts
      sample-aligned with the dry one, about one period after the note is detected.

   Latency (constant): a grain centred at output time c must be written by time c - P and reads input up
   to its mark + P, with the mark at or before c - latency. So latency = 2 * longest period + 8 samples:
   lowestHz = 75 (default) -> 1184 samples = 26.8 ms at 44.1 kHz, 1288 samples = 26.8 ms at 48 kHz.
   minHz below lowestHz is clamped; new LiveTuneCore(sr, {lowestHz}) trades range for latency
   (e.g. 100 Hz -> 20 ms).

   process() allocates nothing and its output does not depend on the block size. ~1% of one core.
   LiveTuneCore has no DOM or worklet dependency (it runs in Node). Defaults: chromatic, ref 0,
   retune 20 ms, amount 1, transpose 0, minHz 75, maxHz 1000. */
(function (root) {
  'use strict';

  class LiveTuneCore {
    constructor(sampleRate, opts) {
      opts = opts || {};
      const sr = this.sr = sampleRate || 48000;
      this.lowHz = Math.max(40, opts.lowestHz || 75);
      const pmax = this.pmax = Math.ceil(sr / this.lowHz);
      this.pmin = Math.max(8, Math.floor(sr / 1500));
      this.latency = 2 * pmax + 8;
      let N = 1024; while (N < 6 * pmax + 1024) N <<= 1;
      this.M = N - 1;
      this.x = new Float32Array(N);            // input ring
      this.acc = new Float32Array(N);          // PSOLA output accumulator (absolute output time)

      // decimator for the detector
      const dec = this.dec = Math.max(1, Math.round(sr / 12000)), T = dec > 1 ? 16 * dec : 1;
      this.srd = sr / dec;
      this.h = new Float32Array(T);
      if (T === 1) this.h[0] = 1;
      else {
        const fc = 0.35 / dec; let s = 0;
        for (let i = 0; i < T; i++) {
          const k = i - (T - 1) / 2, a = 2 * Math.PI * i / (T - 1);
          const v = (Math.sin(2 * Math.PI * fc * k) / (Math.PI * k)) * (0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a));
          this.h[i] = v; s += v;
        }
        for (let i = 0; i < T; i++) this.h[i] /= s;
      }
      const W = this.W = Math.ceil(this.srd / this.lowHz) + 1;      // YIN window = longest lag
      let ND = 256; while (ND < 2 * W + 256) ND <<= 1;
      this.xd = new Float32Array(ND); this.MD = ND - 1; this.nd = 0;
      this.frame = new Float64Array(2 * W + 2);
      this.df = new Float64Array(W + 2); this.cm = new Float64Array(W + 2);
      this.hop = 64 * dec; this.hopDt = this.hop / sr;

      // pitch marks (small ring) and grain state
      this.mPos = new Float64Array(16); this.mPer = new Float64Array(16); this.mNud = new Float64Array(16);
      this.mHead = 0; this.mCur = 0;
      this.active = false; this.outC = 0; this.outP = 0; this.rampStart = 0;
      this.wet = 0; this.wetT = false; this.fadeStep = 1 / Math.round(0.008 * sr);

      // detector / control state
      this.voiced = false; this.unv = 0; this.lastV = -1e9; this.det = 0; this.pdet = 0;
      this.hist = new Float64Array(3); this.hn = 0; this.guardRun = 0;
      this.hp = new Float64Array(32); this.hi = 0; this.hc = 0; this.hK = Math.min(32, Math.round(0.15 / this.hopDt)); this.hS = Math.max(3, Math.round(0.027 / this.hopDt));
      this.tgtNote = 0; this.pendN = 0; this.corr = 0; this.shift = 0;
      this.n = 0; this.decPh = 0; this.hopPh = 0; this.sumsq = 0;
      this._tau = 0.5; this._val = 0.5; this._r = 0.5; this._ea = 0.5; this._P = 0.5; this._dl = 0.5; this._lo = 0.5; this._hi = 0.5;

      // read-only meter state
      this.midi = 0; this.target = 0; this.level = 0;
      this.lvl2 = 0; this.lvlA = 1 - Math.exp(-this.hopDt / 0.05);

      this.mask = new Uint8Array(12).fill(1);
      this.ref = 0; this.retune = 20; this.amount = 1; this.transpose = 0; this.minHz = 75; this.maxHz = 1000;
    }

    setParams(p) {
      if (!p) return;
      if (p.mask && p.mask.length >= 12) {
        let any = 0;
        for (let i = 0; i < 12; i++) any |= (this.mask[i] = p.mask[i] ? 1 : 0);
        if (!any) this.mask.fill(1);                 // nothing allowed = chromatic
      }
      const num = LiveTuneCore.num;
      this.ref = num(p.ref, -100, 100, this.ref);
      this.retune = num(p.retune, 0, 2000, this.retune);
      this.amount = num(p.amount, 0, 1, this.amount);
      this.transpose = num(p.transpose, -12, 12, this.transpose);
      this.minHz = num(p.minHz, 20, 2000, this.minHz);
      this.maxHz = num(p.maxHz, 60, 3000, this.maxHz);
    }

    static num(v, lo, hi, d) { return (typeof v === 'number' && v === v) ? Math.min(hi, Math.max(lo, v)) : d; }

    process(input, output) {
      const x = this.x, acc = this.acc, M = this.M, L = this.latency, h = this.h, T = h.length;
      const len = output.length, fs = this.fadeStep;
      for (let i = 0; i < len; i++) {
        let v = input[i];
        if (!(v > -64 && v < 64)) v = v > 0 ? 64 : v < 0 ? -64 : 0;   // NaN -> 0, Inf -> clamped
        if (this.n >= 1073741824) this.rebase();
        const n = this.n;
        x[n & M] = v; this.sumsq += v * v;
        if (++this.decPh >= this.dec) {
          this.decPh = 0;
          let s = 0; for (let k = 0; k < T; k++) s += h[k] * x[(n - k) & M];
          this.xd[this.nd & this.MD] = s; if (++this.nd >= 1073741824) this.nd -= 536870912;
        }
        if (++this.hopPh >= this.hop) { this.hopPh = 0; this.analyze(n); }
        if (this.active) while (this.outC <= n + this.pmax) this.placeGrain(n);

        const dry = x[(n - L) & M], j = n & M;
        let y = dry;
        if (this.active) {
          const want = this.wetT && n >= this.rampStart;
          let w = this.wet;
          if (want) { if (w < 1) w = Math.min(1, w + fs); } else if (w > 0) w = Math.max(0, w - fs);
          this.wet = w;
          if (w > 0) { const ws = w * w * (3 - 2 * w); y = dry + (acc[j] - dry) * ws; }
          else if (!this.wetT) this.stop(n);
        }
        acc[j] = 0;
        output[i] = y > 4 ? 4 : y < -4 ? -4 : y;
        this.n = n + 1;
      }
    }

    // Keep absolute sample times small integers in very long sessions (every ~6 h at 48 kHz). The shift
    // is a multiple of the ring sizes, so ring positions do not move.
    rebase() {
      const R = 536870912;
      this.n -= R; this.outC -= R; this.rampStart -= R; this.lastV -= R;
      for (let k = 0; k < 16; k++) this.mPos[k] -= R;
    }

    // ---- detector + control, once per hop ----
    analyze(n) {
      const ms = this.sumsq / this.hop; this.sumsq = 0;
      this.lvl2 += (ms - this.lvl2) * this.lvlA; this.level = Math.sqrt(this.lvl2);   // meter: ~50 ms RMS
      const srd = this.srd, W = this.W, f = this.frame, df = this.df, cm = this.cm, xd = this.xd, MD = this.MD;
      const tm = Math.min(W, Math.ceil(srd / Math.max(this.minHz, this.lowHz)) + 1);
      const tn = Math.max(3, Math.floor(srd / Math.min(this.maxHz, srd / 4)));
      const len = W + tm, st = this.nd - len;
      let e = 0;
      for (let j = 0; j < len; j++) { const v = xd[(st + j) & MD]; f[j] = v; e += v * v; }
      let on = false;
      if (Math.sqrt(e / len) > 0.0015 && ms > 2.5e-7 && tn + 2 < tm) {
        for (let t = 1; t <= tm; t++) {
          let s = 0; for (let j = 0; j < W; j++) { const d = f[j] - f[j + t]; s += d * d; }
          df[t] = s;
        }
        let run = 0; cm[0] = 1;
        for (let t = 1; t <= tm; t++) { run += df[t]; cm[t] = run > 1e-12 ? df[t] * t / run : 1; }
        let gmin = 2; for (let t = tn; t < tm; t++) if (cm[t] < gmin) gmin = cm[t];
        // first dip under the threshold (short lags win: no octave-low errors), then down to its floor.
        // The threshold follows the deepest dip, but is capped: in a transition every dip is shallow.
        const thr = Math.min(0.25, Math.max(0.12, gmin + 0.1));
        let t = tn; while (t < tm - 1 && cm[t] >= thr) t++;
        while (t < tm - 1 && cm[t + 1] < cm[t]) t++;
        this.refine(t, tm);
        let tau = this._tau, val = this._val;
        // YIN's normalisation favours longer lags a little: a dip at a half / third / quarter of the chosen
        // lag that is nearly as deep is the real period (the chosen lag is a multiple of it)
        for (let k = 4; k >= 2; k--) {
          if (tau / k < tn + 1) continue;
          const s = this.minNear(Math.max(tn, Math.floor(tau / k * 0.92)), Math.min(tm - 1, Math.ceil(tau / k * 1.08)));
          if (s > tn && cm[s] <= cm[s - 1] && cm[s] <= cm[s + 1] && cm[s] < 0.25 && cm[s] < val + 0.12) {
            this.refine(s, tm); tau = this._tau; val = this._val; break;
          }
        }
        // continuity: an exact octave (or 3x, 4x) jump inside a note is only believed if it is not clearly worse
        if (this.voiced && this.det > 0 && this.guardRun < 12) {
          const pt = srd / (440 * Math.pow(2, (this.det - 69) / 12)), r = tau / pt, ri = Math.round(r);
          let alt = 0;
          const ki = Math.round(1 / r);
          if (r > 0.42 && r < 0.58) {                                   // half the previous period
            alt = this.minNear(Math.max(tn, Math.floor(2 * tau * 0.92)), Math.min(tm - 1, Math.ceil(2 * tau * 1.08)));
            if (alt && !(val > 0.05 && cm[alt] < 0.5 * val)) alt = 0;
          } else if ((ki === 3 || ki === 4) && Math.abs(r * ki - 1) < 0.15) {   // a third / quarter: never sung in 5 ms
            alt = this.minNear(Math.max(tn, Math.floor(pt * 0.92)), Math.min(tm - 1, Math.ceil(pt * 1.08)));
            if (alt && cm[alt] > val + 0.05) alt = 0;
          } else if (ri >= 2 && ri <= 4 && Math.abs(r - ri) < 0.15 * ri) {   // a multiple of it
            alt = this.minNear(Math.max(tn, Math.floor(pt * 0.92)), Math.min(tm - 1, Math.ceil(pt * 1.08)));
            if (alt && cm[alt] > thr + 0.12) alt = 0;
          }
          if (alt) { this.refine(alt, tm); tau = this._tau; val = this._val; this.guardRun++; } else this.guardRun = 0;
        } else this.guardRun = 0;
        on = val < (this.voiced ? 0.35 : 0.22);
        if (on) {
          const m = 69 + 12 * Math.log2(srd / tau / 440);
          const onset = !this.voiced && n - this.lastV > 0.05 * this.sr;   // short dropouts continue the note
          if (onset) this.hn = 0;
          const hs = this.hist; hs[0] = hs[1]; hs[1] = hs[2]; hs[2] = m;
          if (this.hn < 3) this.hn++;
          let d = m;
          if (this.hn === 3) { const a = hs[0], b = hs[1], c = hs[2]; d = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c)); }
          this.det = d; this.setPitch(onset);
          this.voiced = true; this.unv = 0; this.lastV = n;
        }
      }
      if (!on && this.voiced && ++this.unv >= 2) { this.voiced = false; this.guardRun = 0; }
      this.wetT = this.voiced && (this.amount > 0 || this.transpose !== 0);
      this.midi = this.voiced ? this.det : 0;
      this.target = this.voiced ? this.tgtNote + this.ref / 100 : 0;
      if (this.wetT && !this.active) this.start(n);
    }

    // parabolic interpolation of the difference function around lag t
    refine(t, tm) {
      const df = this.df;
      let off = 0;
      if (t > 1 && t < tm) {
        const a = df[t - 1], b = df[t], c = df[t + 1], den = a - 2 * b + c;
        if (den > 1e-12) off = Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
      }
      this._tau = t + off; this._val = this.cm[t];
    }
    // deepest CMNDF lag in [lo, hi] (callers pass +-8% around a lag)
    minNear(lo, hi) {
      let bi = 0, bv = 2;
      for (let t = lo; t <= hi; t++) if (this.cm[t] < bv) { bv = this.cm[t]; bi = t; }
      return bi;
    }

    setPitch(onset) {
      const det = this.det;
      this.pdet = Math.min(this.pmax, Math.max(this.pmin, this.sr / (440 * Math.pow(2, (det - 69) / 12))));
      // Target note. Pitch history since the last note change: its mean over ~one vibrato cycle and
      // its spread (vibrato depth) make the decision vibrato-proof.
      const hp = this.hp, mask = this.mask, off = this.ref / 100;
      if (onset) this.hc = 0;
      this.hi = (this.hi + 1) & 31; hp[this.hi] = det; if (this.hc < 32) this.hc++;
      const K = Math.min(this.hc, this.hK);
      let avg = 0; for (let k = 0; k < K; k++) avg += hp[(this.hi - k) & 31]; avg /= K;
      // vibrato depth = largest distance from the straight-line fit (a glide is a line, vibrato is not)
      let sxy = 0, sxx = 0;
      for (let k = 0; k < K; k++) { const u = k - (K - 1) / 2; sxy += u * hp[(this.hi - k) & 31]; sxx += u * u; }
      const slope = sxx > 0 ? sxy / sxx : 0;
      let dev = 0; for (let k = 0; k < K; k++) dev = Math.max(dev, Math.abs(hp[(this.hi - k) & 31] - avg - slope * (k - (K - 1) / 2)));
      const cur = this.tgtNote;
      let next = cur;
      if (onset || !cur || !mask[((cur % 12) + 12) % 12]) next = this.snap(det - off);
      else {
        // clear, sudden move: switch now, unless it is no bigger than the singer's own vibrato
        const cf = this.snap(det - off), af = Math.abs(det - off - cur) - Math.abs(det - off - cf);
        if (cf !== cur && af > Math.min(1.2, 0.6 + Math.max(0, dev - 0.1))) next = cf;
        else {
          // slow drift: the averaged pitch must be nearer another note for two frames
          const cs = this.snap(avg - off), as = Math.abs(avg - off - cur) - Math.abs(avg - off - cs);
          if (cs !== cur && as > 0.15) { if (++this.pendN >= 2) next = cs; } else this.pendN = 0;
          // steady voice (no vibrato before the last ~27 ms): five frames in a row nearer one other note
          const S = this.hS;
          if (next === cur && K >= S + 6) {
            const c1 = this.snap(det - off);
            let all = c1 !== cur;
            for (let k = 0; k < S && all; k++) {
              const v = hp[(this.hi - k) & 31] - off;
              all = this.snap(v) === c1 && Math.abs(v - cur) - Math.abs(v - c1) > 0.15;
            }
            if (all) {
              let m = 0; for (let k = S; k < K; k++) m += hp[(this.hi - k) & 31]; m /= K - S;
              let d = 0; for (let k = S; k < K; k++) d = Math.max(d, Math.abs(hp[(this.hi - k) & 31] - m));
              if (d < 0.15) next = c1;
            }
          }
        }
      }
      if (next !== cur) { this.tgtNote = next; this.pendN = 0; if (!onset) { this.hc = 1; } }
      const raw = this.tgtNote + off - det;
      if (this.retune <= 0) this.corr = raw;
      else if (onset) this.corr = 0;                    // let the attack through, then pull in
      else this.corr += (1 - Math.exp(-this.hopDt * 1000 / this.retune)) * (raw - this.corr);
      let sh = this.amount * this.corr + this.transpose;
      sh = sh < -13 ? -13 : sh > 13 ? 13 : sh;
      this.shift = sh;
      const P = this.sr / (440 * Math.pow(2, (det + sh - 69) / 12));
      this.outP = Math.min(3 * this.pmax, Math.max(this.pmin * 0.5, P));
    }
    snap(m) {
      const base = Math.round(m), mask = this.mask;
      let best = base, bd = 1e9;
      for (let k = -6; k <= 6; k++) {
        const c = base + k;
        if (!mask[((c % 12) + 12) % 12]) continue;
        const d = Math.abs(c - m);
        if (d < bd - 1e-9) { bd = d; best = c; }
      }
      return best;
    }

    // ---- PSOLA ----
    // Start the shifted path as early as the buffer allows: the first grain is centred about one period
    // from now (its input is already here, since latency > 2 periods), on the energy peak, sample-aligned
    // with the dry path. Earlier grains on the same mark fill the overlap, so the crossfade can begin at once.
    start(n) {
      // (search no later than n - 1.5P - 3, so the whole grain around the first mark is already in)
      const P = this.pdet, S = this.outP, c = Math.min(n + P - this.latency, n - 1.5 * P - 3), b = Math.max(2, Math.round(P / 8));
      const m0 = this.energyPeak(Math.round(c - 0.5 * P), Math.round(c + 0.5 * P), b, Math.max(b + 1, Math.round(0.5 * P)));
      this.mHead = 0; this.mCur = 0; this.mPos[0] = m0; this.mPer[0] = P; this.mNud[0] = 0;
      const c0 = m0 + this.latency;
      this.outC = c0 - Math.floor((P - 1) / S) * S;
      this.rampStart = c0;
      this.active = true; this.wet = 0;
    }
    // Where a period's pulse sits: the position in [a0, a1] with the largest box energy (+-b, about P/8)
    // relative to the energy around it (+-q), so a note that is still swelling does not pull it to the
    // late edge. Reads input up to a1 + q. (Hot-path helpers take and return integers only: a double
    // passed to or returned from a call that is not inlined would be allocated.)
    energyPeak(a0, a1, b, q) {
      const x = this.x, M = this.M;
      let e = 0, E = 0;
      for (let k = a0 - b; k <= a0 + b; k++) e += x[k & M] * x[k & M];
      for (let k = a0 - q; k <= a0 + q; k++) E += x[k & M] * x[k & M];
      let best = e / (E + 1e-12), bi = a0;
      for (let k = a0 + 1; k <= a1; k++) {
        const u = x[(k + b) & M], w = x[(k - b - 1) & M], U = x[(k + q) & M], V = x[(k - q - 1) & M];
        e += u * u - w * w; E += U * U - V * V;
        const r = e / (E + 1e-12);
        if (r > best) { best = r; bi = k; }
      }
      return bi;
    }
    stop(n) {
      this.active = false; this.wet = 0;
      const acc = this.acc, M = this.M;
      for (let k = 1, e = 2 * this.pmax + 8; k <= e; k++) acc[(n + k) & M] = 0;
    }
    // Expected next period: the detector's (it leads after gaps and octave moves) or, while the two
    // agree within 20%, anything between it and the last measured period (which follows fast glides
    // the detector, averaging over ~27 ms, is still catching up with).
    // -> this._P (expected period), this._lo / this._hi (lag search range, +- this._dl)
    lagRange(li) {
      const P = this.voiced ? this.pdet : this.mPer[li], q = this.mPer[li], near = Math.abs(q - P) < 0.2 * P;
      this._P = P; this._dl = 0.07 * P + 2;
      this._lo = near ? Math.min(P, q) : P; this._hi = near ? Math.max(P, q) : P;
    }
    // normalised cross-correlation of x around a with x around a + lag (half width hw) -> this._r
    ncc(a, lag, hw) {
      const x = this.x, M = this.M; let s = 0, eb = 0;
      for (let j = -hw; j <= hw; j++) { const u = x[(a + j) & M], v = x[(a + lag + j) & M]; s += u * v; eb += v * v; }
      this._r = s / Math.sqrt(this._ea * eb + 1e-20);
    }
    // next mark: one period after the last, refined by normalised cross-correlation with the last period
    genMark() {
      const x = this.x, M = this.M, li = this.mHead & 15, mL = this.mPos[li];
      this.lagRange(li);
      const P = this._P, dl = this._dl, a = Math.round(mL), hw = Math.max(4, Math.round(P * 0.5));
      let lag = P;
      let ea = 0; for (let j = -hw; j <= hw; j++) { const u = x[(a + j) & M]; ea += u * u; }
      this._ea = ea;
      if (ea > 1e-9) {
        const lo = Math.max(this.pmin, Math.floor(this._lo - dl)), hi = Math.min(this.pmax, Math.ceil(this._hi + dl));
        const step = Math.max(1, Math.floor(P / 120));
        let best = -2, bl = Math.round(P);
        for (let L = lo; L <= hi; L += step) { this.ncc(a, L, hw); if (this._r > best) { best = this._r; bl = L; } }
        if (step > 1) {
          const c = bl;
          for (let L = Math.max(lo, c - step + 1); L <= Math.min(hi, c + step - 1); L++) {
            if (L === c) continue;
            this.ncc(a, L, hw); if (this._r > best) { best = this._r; bl = L; }
          }
        }
        if (best > 0.5) {
          this.ncc(a, bl - 1, hw); const ra = this._r;
          this.ncc(a, bl + 1, hw); const rc = this._r, den = ra - 2 * best + rc;
          lag = bl + (den < -1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (ra - rc) / den)) : 0);
        }
      }
      // Correlation keeps grains consistent but can creep off the pulse over vowel and pitch changes.
      // Pull the mark toward the period's energy peak; placeGrain moves the output grid by the same
      // amount, so the output pulse train (the pitch) is untouched and only the window re-centres.
      let pos = mL + lag, nud = 0;
      if (ea > 1e-9) {
        const b = Math.max(2, Math.round(lag / 8));        // search +-P/4, normalise over +-3P/8: reads to pos + 0.63 P
        const d = this.energyPeak(Math.round(pos - 0.25 * lag), Math.round(pos + 0.25 * lag), b, Math.max(b + 1, Math.round(0.375 * lag))) - pos;
        if (Math.abs(d) > 0.1 * lag) nud = Math.max(-0.06 * lag, Math.min(0.06 * lag, 0.3 * d));
      }
      const ni = (++this.mHead) & 15;
      this.mPos[ni] = pos + nud; this.mNud[ni] = nud;
      this.mPer[ni] = Math.min(this.pmax, Math.max(this.pmin, lag));
    }
    // one output grain centred at outC (fractional), then step outC by the output period
    placeGrain(n) {
      const x = this.x, acc = this.acc, M = this.M, t = this.outC - this.latency + 1;
      for (let g = 0; g < 8; g++) {                       // make sure the mark after t is known
        const li = this.mHead & 15;
        this.lagRange(li);
        if (this.mPos[li] + this._lo - this._dl > t) break;
        this.genMark();
      }
      let c = this.outC;
      while (this.mCur < this.mHead && this.mPos[(this.mCur + 1) & 15] <= t) { this.mCur++; c += this.mNud[this.mCur & 15]; }
      this.outC = c;
      if (c > n + this.pmax) return;                       // pushed past the horizon: place it later
      const k = this.mCur & 15, m = this.mPos[k], H = this.mPer[k], S = this.outP;
      let r = H / S; r = r < 0.5 ? 0.5 : r > 2.5 ? 2.5 : r;
      const g = 1 / Math.sqrt(r);                          // loudness: mean window overlap is H/S
      const o = m - c, oi = Math.floor(o), fr = o - oi, f2 = fr * fr, f3 = f2 * fr;
      const w0 = 0.5 * (-f3 + 2 * f2 - fr), w1 = 0.5 * (3 * f3 - 5 * f2 + 2), w2 = 0.5 * (-3 * f3 + 4 * f2 + fr), w3 = 0.5 * (f3 - f2);
      const i0 = Math.max(n, Math.floor(c - H) + 1), i1 = Math.ceil(c + H) - 1, dl = Math.PI / H, k2 = 2 * Math.cos(dl);
      let c0 = Math.cos((i0 - c) * dl), c1 = Math.cos((i0 + 1 - c) * dl);
      for (let i = i0; i <= i1; i++) {
        const b = i + oi;
        const s = w0 * x[(b - 1) & M] + w1 * x[b & M] + w2 * x[(b + 1) & M] + w3 * x[(b + 2) & M];
        acc[i & M] += g * (0.5 + 0.5 * c0) * s;
        const c2 = k2 * c1 - c0; c0 = c1; c1 = c2;
      }
      this.outC = c + S;
    }
  }

  // AudioWorklet module source: the same class text plus the processor 'machine-livetune' (mono in, mono
  // out; several input channels are averaged). Optional processorOptions: {lowestHz, params}. Params go in
  // through port.postMessage(p) (same fields as setParams); it posts {midi, target, level, latency} ~30x/s.
  function workletSource() {
    return '"use strict";\nconst LiveTuneCore = ' + LiveTuneCore.toString() + ';\n' +
      'registerProcessor("machine-livetune", class extends AudioWorkletProcessor {\n' +
      '  constructor(o) {\n' +
      '    super();\n' +
      '    const po = (o && o.processorOptions) || {};\n' +
      '    this.core = new LiveTuneCore(sampleRate, po);\n' +
      '    if (po.params) this.core.setParams(po.params);\n' +
      '    this.port.onmessage = e => this.core.setParams(e.data);\n' +
      '    this.mix = new Float32Array(128); this.cnt = 0; this.every = Math.round(sampleRate / 30);\n' +
      '  }\n' +
      '  process(inputs, outputs) {\n' +
      '    const out = outputs[0] && outputs[0][0];\n' +
      '    if (!out) return true;\n' +
      '    const chs = inputs[0] || [], n = out.length;\n' +
      '    if (this.mix.length !== n) this.mix = new Float32Array(n);\n' +
      '    let src = this.mix;\n' +
      '    if (chs.length === 1 && chs[0].length === n) src = chs[0];\n' +
      '    else {\n' +
      '      src.fill(0);\n' +
      '      for (let c = 0; c < chs.length; c++) { const ch = chs[c]; if (ch.length === n) for (let i = 0; i < n; i++) src[i] += ch[i] / chs.length; }\n' +
      '    }\n' +
      '    this.core.process(src, out);\n' +
      '    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);\n' +
      '    this.cnt += n;\n' +
      '    if (this.cnt >= this.every) {\n' +
      '      this.cnt -= this.every;\n' +
      '      const k = this.core;\n' +
      '      this.port.postMessage({ midi: k.midi, target: k.target, level: k.level, latency: k.latency });\n' +
      '    }\n' +
      '    return true;\n' +
      '  }\n' +
      '});\n';
  }
  LiveTuneCore.workletSource = workletSource;

  root.MachineLiveTune = { Core: LiveTuneCore, workletSource };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MachineLiveTune;
})(typeof self !== 'undefined' ? self : globalThis);
