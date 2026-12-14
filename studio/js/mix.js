/* Auto-Toon — the vocal chain and master bus, built from stock Web Audio nodes so the same
   graph runs live and inside an OfflineAudioContext for export.
   vocal in -> gate/rider automation -> low cut -> de-esser -> EQ -> compressor -> saturation -> filter
            -> dry + width (micro-shift) + delay send + reverb send (returns ducked while singing)
            -> fader/pan -> master -> limiter -> out
   beat in  -> latency-matching delay -> fader ---------------^                                   */
(function () {
  'use strict';
  const dbToLin = db => Math.pow(10, db / 20);

  function defaults() {
    return {
      input: { gain: 0 },
      gate: { on: false, thresh: -48, range: 30 },
      rider: { on: false, amt: 0.5 },
      hpf: { on: true, freq: 90 },
      deess: { on: true, freq: 6200, thresh: -30, ratio: 6 },
      eq: { on: true, lowF: 180, lowG: 0, mudF: 320, mudG: -2, presF: 3800, presG: 2, airF: 11000, airG: 3 },
      comp: { on: true, thresh: -22, ratio: 3.5, attack: 6, release: 140, makeup: 4 },
      sat: { on: false, drive: 0.25, mode: 'tape' },
      filter: { on: false, lo: 20, hi: 20000, res: 0 },
      width: { on: false, amt: 0.4 },
      // experimental
      vocoder: { on: false, carrier: 'melody', wave: 'sawtooth', oct: 0, level: 0, dry: -60, sib: -10 },
      tgate: { on: false, steps: [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0], rate: '1/16', depth: 1, smooth: 4 },
      delay: { on: true, time: 340, sync: 'off', fb: 0.28, tone: 3600, wide: true, level: -18, duck: 0 },
      reverb: { on: true, type: 'plate', decay: 1.6, pre: 25, tone: 7000, level: -15, duck: 0 },
      vocal: { level: 0, pan: 0, mute: false, solo: false },   // the vocal bus: lead + stack, after the chain
      lead: { level: 0, mute: false, solo: false },             // the lead alone, before the chain
      beat: { level: -4, mute: false, solo: false },
      master: { level: 0, limit: true }
    };
  }

  /* DynamicsCompressorNode adds make-up gain on its own (per spec: the 0.6 power of the inverse of the
     curve's gain at 0 dBFS). This reproduces the curve so the chain can cancel it and keep levels honest. */
  function compAutoMakeup(thr, knee, ratio) {
    const lin = dbToLin(thr), todb = v => 20 * Math.log10(v);
    const kneeCurve = (x, k) => x < lin ? x : lin + (1 - Math.exp(-k * (x - lin))) / k;
    const slopeAt = (x, k) => {
      if (x < lin) return 1;
      const x2 = x * 1.001;
      return (todb(kneeCurve(x2, k)) - todb(kneeCurve(x, k))) / (todb(x2) - todb(x));
    };
    let k = 5;
    if (knee > 0) {
      const xk = dbToLin(thr + knee); let lo = 0.1, hi = 10000;
      for (let i = 0; i < 15; i++) { if (slopeAt(xk, k) < 1 / ratio) hi = k; else lo = k; k = Math.sqrt(lo * hi); }
    }
    const kneeDb = thr + knee, kneeLin = dbToLin(kneeDb), yKnee = todb(kneeCurve(kneeLin, k));
    const full = 1 < kneeLin ? kneeCurve(1, k) : dbToLin(yKnee + (0 - kneeDb) / ratio);
    return Math.pow(1 / full, 0.6);
  }

  // Reverb impulse: decaying stereo noise, highs dying faster than lows.
  function makeIR(ctx, type, decay, tone) {
    const sr = ctx.sampleRate, len = Math.max(64, Math.ceil(sr * Math.min(9, decay * 1.25 + 0.15)));
    const buf = ctx.createBuffer(2, len, sr);
    const build = type === 'hall' ? 0.045 : type === 'room' ? 0.004 : 0.008;
    let seed = 1234567;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2147483648 - 1; };
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0, hp = 0, hx = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr, env = Math.exp(-6.9 * t / decay) * (1 - Math.exp(-t / build));
        const fc = Math.max(900, tone * Math.exp(-1.6 * t / decay));
        const a = 1 - Math.exp(-2 * Math.PI * fc / sr);
        lp += a * (rnd() - lp);
        hp = lp - hx + 0.985 * hp; hx = lp;                 // keep the low mud out of the tail
        d[i] = hp * env;
      }
      if (type === 'room') {                                 // a few early slaps
        for (let k = 0; k < 9; k++) { const p = Math.floor(sr * (0.004 + 0.006 * k + 0.003 * (rnd() + 1))); if (p < len) d[p] += (rnd() > 0 ? 1 : -1) * 0.5 * Math.exp(-k / 4); }
      }
    }
    // unit energy per channel: a sustained input comes back out of the reverb at about its own level,
    // so the send level means what it says (-15 dB send = reverb 15 dB under the dry voice)
    for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); let e = 0; for (let i = 0; i < len; i++) e += d[i] * d[i]; const g = e > 0 ? 1 / Math.sqrt(e) : 0; for (let i = 0; i < len; i++) d[i] *= g; }
    return buf;
  }

  /* Saturation curves. tape: symmetric tanh (odd harmonics, soft). tube: asymmetric, adds even
     harmonics (warmer). fuzz: hard clip after heavy gain. crush: amplitude quantised (bit-crush).
     Small-signal gain is pulled back so switching on does not just make it louder. */
  function satCurve(drive, on, mode) {
    const n = 4097, c = new Float32Array(n), k = 1 + 7 * drive;
    const norm = Math.pow(Math.tanh(k) / k, 0.7);
    const bits = Math.round(12 - 9 * drive), q = Math.pow(2, bits - 1);
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1) * 2 - 1;
      let y = x;
      if (on) {
        if (mode === 'tube') { const b = 0.18 * drive; y = (Math.tanh(k * (x + b)) - Math.tanh(k * b)) / Math.tanh(k) * norm; }
        else if (mode === 'fuzz') { const kk = 1 + 30 * drive * drive + 3 * drive; y = Math.max(-1, Math.min(1, kk * x)) * 0.92 * Math.pow(1 / kk, 0.55); }
        else if (mode === 'crush') { y = Math.round(x * q) / q; }
        else y = Math.tanh(k * x) / Math.tanh(k) * norm;
      }
      c[i] = y;
    }
    return c;
  }
  function clipCurve() {
    const n = 4097, c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1) * 2 - 1) * 2, a = Math.abs(x);   // input range -2..2
      c[i] = Math.sign(x) * (a < 0.85 ? a : 0.85 + 0.14 * Math.tanh((a - 0.85) / 0.14));
    }
    return c;
  }

  const SYNC = { '1/4': 1, '1/8': 0.5, '1/8d': 0.75, '1/16': 0.25, '1/4t': 2 / 3 };

  /* create(ctx, lat): lat = { comp, chain } latencies in seconds (see measure()). */
  function create(ctx, lat) {
    lat = lat || { comp: 0.006, chain: 0.012 };
    const G = v => { const g = ctx.createGain(); g.gain.value = v == null ? 1 : v; return g; };
    // note: for lowpass/highpass the Web Audio Q is in dB, so Butterworth (0.707) is -3.01
    const BW = -3.0103;
    const BQ = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q) b.Q.value = q; return b; };
    const DC = () => ctx.createDynamicsCompressor();
    const DL = (max, t) => { const d = ctx.createDelay(max); d.delayTime.value = t; return d; };

    const vocalIn = G(), trim = G(), gate = G();
    const hpf = BQ('highpass', 90, BW), hpf2 = BQ('highpass', 90, BW);
    // de-esser: Linkwitz-Riley split, compress only the top band
    const lo1 = BQ('lowpass', 6000, BW), lo2 = BQ('lowpass', 6000, BW), loDelay = DL(0.1, lat.comp);
    const hi1 = BQ('highpass', 6000, BW), hi2 = BQ('highpass', 6000, BW), deComp = DC(), deComp2 = G(), deSum = G();
    const eqLow = BQ('lowshelf', 180), eqMud = BQ('peaking', 320, 1.1), eqPres = BQ('peaking', 3800, 0.9), eqAir = BQ('highshelf', 11000);
    const comp = DC(), compTrim = G();
    const sat = ctx.createWaveShaper(); sat.curve = satCurve(0, false);
    const fLo = BQ('highpass', 20, BW), fHi = BQ('lowpass', 20000, BW);
    const dry = G(), fader = G(), pan = ctx.createStereoPanner(), mute = G();
    // width: two short modulated delays panned apart (the micro-shift doubling trick)
    const wSend = G(0), wL = DL(0.05, 0.0115), wR = DL(0.05, 0.0157), wPL = ctx.createStereoPanner(), wPR = ctx.createStereoPanner();
    const lfoL = ctx.createOscillator(), lfoR = ctx.createOscillator(), lfoGL = G(0.0009), lfoGR = G(0.0011);
    lfoL.frequency.value = 0.47; lfoR.frequency.value = 0.61; lfoR.type = 'triangle';
    lfoL.connect(lfoGL); lfoGL.connect(wL.delayTime); lfoR.connect(lfoGR); lfoGR.connect(wR.delayTime);
    lfoL.start(0); lfoR.start(0);
    wPL.pan.value = -1; wPR.pan.value = 1;
    const dDuck = G(), rDuck = G();
    /* vocoder: the vocal's spectrum (20 bands, envelope-followed) is printed onto a synth carrier that the
       app plays along the tuned melody or as chords. Envelope = |band| through a 2-pole 30 Hz low-pass,
       wired straight into the gain of the matching carrier band. The vocal's own hiss above 5 kHz is
       mixed back in so consonants stay intelligible. */
    const tgate = G(), dryMix = G(), carrierIn = G(), vocOut = G(0), vocSib = BQ('highpass', 5000, BW), vocSibG = G(0), anIn = G();
    const absCurve = new Float32Array(1025); for (let i = 0; i < 1025; i++) absCurve[i] = Math.abs(i / 512 - 1);
    const NB = 20;
    for (let b = 0; b < NB; b++) {
      const f = 140 * Math.pow(7500 / 140, b / (NB - 1)), Q = 5;
      const ab = BQ('bandpass', f, Q), rect = ctx.createWaveShaper(), e1 = BQ('lowpass', 30, BW), e2 = BQ('lowpass', 30, BW), eg = G(14);
      rect.curve = absCurve;
      anIn.connect(ab); ab.connect(rect); rect.connect(e1); e1.connect(e2); e2.connect(eg);
      const cb = BQ('bandpass', f, Q), cg = G(0);
      carrierIn.connect(cb); cb.connect(cg); eg.connect(cg.gain); cg.connect(vocOut);
    }
    let vocLive = false;
    // delay: two cross-fed lines (ping-pong)
    const dSend = G(0), dIn = G(), dL = DL(2.5, 0.34), dR = DL(2.5, 0.34), dToneL = BQ('lowpass', 3600, BW), dToneR = BQ('lowpass', 3600, BW);
    const dFbL = G(0.3), dFbR = G(0.3), dPanL = ctx.createStereoPanner(), dPanR = ctx.createStereoPanner(), dHp = BQ('highpass', 180, BW);
    // reverb
    const rSend = G(0), rPre = DL(0.5, 0.025), conv = ctx.createConvolver(), rOut = G(1);
    conv.normalize = false;                                  // the IR is calibrated in makeIR
    const beatIn = G(), beatDelay = DL(0.2, lat.chain), beatGain = G();
    const meterVocal = ctx.createAnalyser(), meterBeat = ctx.createAnalyser();
    meterVocal.fftSize = meterBeat.fftSize = 1024;
    const master = G(), limiter = DC(), limTrim = G(), clip = ctx.createWaveShaper(), out = G();
    clip.curve = clipCurve();
    const preClip = G(0.5), postClip = G(1);                // waveshaper input is -1..1, feed it half scale

    vocalIn.connect(trim); trim.connect(gate); gate.connect(hpf); hpf.connect(hpf2);
    hpf2.connect(lo1); lo1.connect(lo2); lo2.connect(loDelay); loDelay.connect(deSum);
    hpf2.connect(hi1); hi1.connect(hi2); hi2.connect(deComp); deComp.connect(deComp2); deComp2.connect(deSum);
    deSum.connect(eqLow); eqLow.connect(eqMud); eqMud.connect(eqPres); eqPres.connect(eqAir);
    eqAir.connect(comp); comp.connect(compTrim); compTrim.connect(sat); sat.connect(fLo); fLo.connect(fHi); fHi.connect(tgate);
    tgate.connect(dryMix); dryMix.connect(dry);
    tgate.connect(vocSib); vocSib.connect(vocSibG); vocSibG.connect(vocOut); vocOut.connect(dry);
    dry.connect(fader);
    dry.connect(wSend); wSend.connect(wL); wSend.connect(wR); wL.connect(wPL); wR.connect(wPR); wPL.connect(fader); wPR.connect(fader);
    dry.connect(dSend); dSend.connect(dHp); dHp.connect(dIn); dIn.connect(dL);
    dL.connect(dToneL); dToneL.connect(dPanL); dToneL.connect(dFbL); dFbL.connect(dR);
    dR.connect(dToneR); dToneR.connect(dPanR); dToneR.connect(dFbR); dFbR.connect(dL);
    dPanL.connect(dDuck); dPanR.connect(dDuck); dDuck.connect(fader);
    dry.connect(rSend); rSend.connect(rPre); rPre.connect(conv); conv.connect(rOut); rOut.connect(rDuck); rDuck.connect(fader);
    fader.connect(pan); pan.connect(mute); mute.connect(master); mute.connect(meterVocal);
    beatIn.connect(beatDelay); beatDelay.connect(beatGain); beatGain.connect(master); beatGain.connect(meterBeat);
    master.connect(limiter); limiter.connect(limTrim); limTrim.connect(preClip); preClip.connect(clip); clip.connect(postClip); postClip.connect(out);

    let irKey = '';
    const offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
    const set = (param, v, tc) => {
      if (offline) param.value = v;
      else param.setTargetAtTime(v, ctx.currentTime, tc || 0.02);
    };
    const eqNodes = [hpf, hpf2, eqLow, eqMud, eqPres, eqAir, fLo, fHi];

    function apply(m, env) {
      env = env || {};
      set(trim.gain, dbToLin(m.input.gain + (env.autoGain || 0)));
      set(hpf.frequency, m.hpf.on ? m.hpf.freq : 10); set(hpf2.frequency, m.hpf.on ? m.hpf.freq : 10);
      for (const n of [lo1, lo2, hi1, hi2]) set(n.frequency, m.deess.freq);
      const dThr = m.deess.on ? m.deess.thresh : 0, dRat = m.deess.on ? m.deess.ratio : 1;
      deComp.threshold.value = dThr; deComp.ratio.value = dRat; deComp.knee.value = 0;
      deComp.attack.value = 0.001; deComp.release.value = 0.06;
      set(deComp2.gain, 1 / compAutoMakeup(dThr, 0, dRat));
      const e = m.eq, on = e.on ? 1 : 0;
      set(eqLow.frequency, e.lowF); set(eqLow.gain, e.lowG * on);
      set(eqMud.frequency, e.mudF); set(eqMud.gain, e.mudG * on);
      set(eqPres.frequency, e.presF); set(eqPres.gain, e.presG * on);
      set(eqAir.frequency, e.airF); set(eqAir.gain, e.airG * on);
      const c = m.comp, knee = c.on ? 8 : 0, cThr = c.on ? c.thresh : 0, cRat = c.on ? c.ratio : 1;
      comp.threshold.value = cThr; comp.ratio.value = cRat; comp.knee.value = knee;
      comp.attack.value = c.attack / 1000; comp.release.value = c.release / 1000;
      set(compTrim.gain, dbToLin(c.on ? c.makeup : 0) / compAutoMakeup(cThr, knee, cRat));
      const sk = (m.sat.on ? 'y' : 'n') + m.sat.drive.toFixed(3) + (m.sat.mode || 'tape');
      if (sat._k !== sk) { sat._k = sk; sat.curve = satCurve(m.sat.drive, m.sat.on, m.sat.mode); }
      const fl = m.filter, fOn = fl.on;
      set(fLo.frequency, fOn ? fl.lo : 10); set(fHi.frequency, fOn ? fl.hi : 22000);
      fLo.Q.value = fHi.Q.value = fOn ? BW + (fl.res || 0) : BW;
      set(wSend.gain, m.width.on ? m.width.amt * 0.7 : 0);
      const vc = m.vocoder || { on: false };
      if (vc.on !== vocLive) { vocLive = !!vc.on; if (vocLive) tgate.connect(anIn); else tgate.disconnect(anIn); }
      set(dryMix.gain, vc.on ? (vc.dry <= -60 ? 0 : dbToLin(vc.dry)) : 1);
      set(vocOut.gain, vc.on ? dbToLin(vc.level) : 0);
      set(vocSibG.gain, vc.on ? (vc.sib <= -40 ? 0 : dbToLin(vc.sib)) : 0);
      const d = m.delay;
      let dt = d.time / 1000;
      if (d.sync !== 'off' && env.bpm) dt = 60 / env.bpm * SYNC[d.sync];
      dt = Math.min(2.4, Math.max(0.02, dt));
      set(dL.delayTime, dt, 0.05); set(dR.delayTime, dt, 0.05);
      set(dFbL.gain, d.fb); set(dFbR.gain, d.fb);
      set(dToneL.frequency, d.tone); set(dToneR.frequency, d.tone);
      set(dPanL.pan, d.wide ? -0.75 : 0); set(dPanR.pan, d.wide ? 0.75 : 0);
      set(dSend.gain, d.on ? dbToLin(d.level) : 0);
      const r = m.reverb, key = r.type + '|' + r.decay.toFixed(2) + '|' + Math.round(r.tone);
      if (key !== irKey) { irKey = key; conv.buffer = makeIR(ctx, r.type, r.decay, r.tone); }
      set(rPre.delayTime, r.pre / 1000); set(rSend.gain, r.on ? dbToLin(r.level) : 0);
      set(fader.gain, dbToLin(m.vocal.level)); set(pan.pan, m.vocal.pan);
      const mu = env.mute || {};
      set(mute.gain, mu.vocal ? 0 : 1);
      set(beatGain.gain, mu.beat ? 0 : dbToLin(m.beat.level));
      set(master.gain, dbToLin(m.master.level));
      const lOn = m.master.limit;
      limiter.threshold.value = lOn ? -3 : 0; limiter.ratio.value = lOn ? 20 : 1; limiter.knee.value = 0;
      limiter.attack.value = 0.002; limiter.release.value = 0.09;
      set(limTrim.gain, 1 / compAutoMakeup(lOn ? -3 : 0, 0, lOn ? 20 : 1));
    }

    // magnitude response (dB) of the EQ section, for drawing
    function eqResponse(freqs) {
      const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length), tot = new Float32Array(freqs.length);
      for (const n of eqNodes) { n.getFrequencyResponse(freqs, mag, ph); for (let i = 0; i < tot.length; i++) tot[i] += 20 * Math.log10(Math.max(mag[i], 1e-6)); }
      return tot;
    }
    return { vocalIn, beatIn, out, gate, dDuck, rDuck, tgate, carrierIn, comp, deComp, limiter, apply, eqResponse, meterVocal, meterBeat };
  }

  /* Measure the look-ahead of the browser's compressor and of the whole vocal chain by pushing an
     impulse through them offline, so the low band, the beat and exports can be lined up to the sample. */
  async function measure(sr) {
    const peakAt = async (build) => {
      const off = new OfflineAudioContext(2, 4096, sr), buf = off.createBuffer(1, 8, sr);
      buf.getChannelData(0)[0] = 1;
      const src = off.createBufferSource(); src.buffer = buf; build(off, src); src.start();
      const r = await off.startRendering(), d = r.getChannelData(0);
      let pk = 0, at = 0; for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > pk) { pk = Math.abs(d[i]); at = i; }
      return at / sr;
    };
    let comp = 0.006, chain = 0.012, total = 0.018;
    try {
      comp = await peakAt((off, src) => { const c = off.createDynamicsCompressor(); c.threshold.value = 0; c.ratio.value = 1; c.knee.value = 0; src.connect(c); c.connect(off.destination); });
      const neutral = defaults();
      for (const k of ['gate', 'rider', 'hpf', 'deess', 'eq', 'comp', 'sat', 'filter', 'width', 'vocoder', 'tgate', 'delay', 'reverb']) neutral[k].on = false;
      neutral.master.limit = false; neutral.beat.level = 0;
      // the beat path is given zero compensation here, so its peak shows the limiter alone
      const lim = await peakAt((off, src) => { const ch = create(off, { comp, chain: 0 }); ch.apply(neutral); src.connect(ch.beatIn); ch.out.connect(off.destination); });
      const voc = await peakAt((off, src) => { const ch = create(off, { comp, chain: 0 }); ch.apply(neutral); src.connect(ch.vocalIn); ch.out.connect(off.destination); });
      chain = Math.max(0, voc - lim); total = voc;
    } catch (e) { console.warn('latency probe failed, using defaults', e); }
    return { comp, chain, total };
  }

  // EQ + low-cut magnitude (dB) for a settings object, without touching the live graph
  let eqCtx = null, eqN = null;
  function eqCurve(m, freqs) {
    if (!eqCtx) {
      eqCtx = new OfflineAudioContext(1, 1, 44100);
      eqN = ['highpass', 'highpass', 'lowshelf', 'peaking', 'peaking', 'highshelf', 'highpass', 'lowpass'].map(t => { const b = eqCtx.createBiquadFilter(); b.type = t; return b; });
      eqN[0].Q.value = eqN[1].Q.value = -3.0103; eqN[3].Q.value = 1.1; eqN[4].Q.value = 0.9;
    }
    const e = m.eq, on = e.on ? 1 : 0, hp = m.hpf.on ? m.hpf.freq : 10, fl = m.filter || { on: false };
    eqN[6].Q.value = eqN[7].Q.value = -3.0103 + (fl.on ? fl.res || 0 : 0);
    const vals = [[hp, 0], [hp, 0], [e.lowF, e.lowG * on], [e.mudF, e.mudG * on], [e.presF, e.presG * on], [e.airF, e.airG * on], [fl.on ? fl.lo : 10, 0], [fl.on ? fl.hi : 22000, 0]];
    const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length), tot = new Float32Array(freqs.length);
    eqN.forEach((n, i) => {
      n.frequency.value = vals[i][0]; n.gain.value = vals[i][1];
      n.getFrequencyResponse(freqs, mag, ph);
      for (let k = 0; k < tot.length; k++) tot[k] += 20 * Math.log10(Math.max(mag[k], 1e-6));
    });
    return tot;
  }

  const root = typeof self !== 'undefined' ? self : globalThis;
  root.MachineMix = { defaults, create, measure, compAutoMakeup, eqCurve, SYNC };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MachineMix;
})();
