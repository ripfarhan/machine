// node studio/test/livetune.test.js [--wav <dir>]  — checks the live (monitoring) tuner on a synthetic singer.
const D = require('./load.js');
const LT = require('../js/livetune.js');
const fs = require('fs'), path = require('path');

let fails = 0;
const ok = (name, cond, info) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!cond) fails++; };
const wavDir = process.argv.includes('--wav') ? process.argv[process.argv.indexOf('--wav') + 1] : null;
const saveWav = (name, x, sr) => { if (wavDir) fs.writeFileSync(path.join(wavDir, name), Buffer.from(D.encodeWav([x], sr, 16))); };
const AMIN = D.scaleMask(9, 'minor');
const pct = (arr, p) => { if (!arr.length) return NaN; const s = Float64Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const f1 = v => v.toFixed(1);

// Run a signal through the core in 128-sample blocks; the input is padded so the delayed tail comes out.
function run(x, sr, params, opts) {
  const core = new LT.Core(sr, opts);
  core.setParams(params);
  const L = core.latency, n = x.length + L + 128;
  const xin = new Float32Array(n); xin.set(x);
  const y = new Float32Array(n);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i += 128) core.process(xin.subarray(i, Math.min(n, i + 128)), y.subarray(i, Math.min(n, i + 128)));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { y, core, L, ms, xin };
}

// Pitch of y in note interiors (skip 60 ms at both ends), frames mapped back to input time.
function interior(y, sr, L, notes) {
  const an = D.analyzePitch(y, sr), edge = 0.06 * sr, out = [];
  let unv = 0;
  for (let t = 0; t < an.frames; t++) {
    const s = t * an.hop - L;
    const nt = notes.find(q => s >= q.t * sr + edge && s <= (q.t + q.dur) * sr - edge);
    if (!nt) continue;
    if (!an.midi[t]) { unv++; continue; }
    out.push({ m: an.midi[t], note: nt, t });
  }
  return { fr: out, unv };
}
const scaleDist = (fr, mask, ref) => fr.map(f => Math.abs(100 * (f.m - D.snapToScale(f.m, mask, ref || 0))));
// frame-to-frame pitch movement inside notes (warble / jitter measure)
const steps = fr => { const d = []; for (let i = 1; i < fr.length; i++) if (fr[i].t === fr[i - 1].t + 1 && fr[i].note === fr[i - 1].note) d.push(Math.abs(100 * (fr[i].m - fr[i - 1].m))); return d; };
const maxJump = a => { let m = 0; for (let i = 1; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1])); return m; };

const notes = D.demoNotes();
for (const sr of [44100, 48000]) {
  console.log(`--- ${sr} Hz ---`);
  const { x } = D.synthVocal(sr, notes, 7);
  const probe = new LT.Core(sr);
  console.log(`latency ${probe.latency} samples = ${(1000 * probe.latency / sr).toFixed(2)} ms`);
  ok(`latency <= 30 ms (${sr})`, probe.latency / sr <= 0.030);
  if (sr === 48000) saveWav('live_in.wav', x, sr);

  // 1. amount 0: the input, delayed by exactly `latency`
  {
    const { y, L } = run(x, sr, { amount: 0, transpose: 0 });
    let md = 0; for (let i = 0; i < y.length; i++) md = Math.max(md, Math.abs(y[i] - (i >= L && i - L < x.length ? x[i - L] : 0)));
    ok(`amount 0 = input delayed by latency (${sr})`, md < 1e-6, 'max diff ' + md.toExponential(2));
  }

  // 2. hard tune
  const inFr = interior(x, sr, 0, notes);
  const inD = scaleDist(inFr.fr, AMIN);
  console.log(`   input: median ${f1(pct(inD, 0.5))}c  p90 ${f1(pct(inD, 0.9))}c from the nearest A-minor note`);
  {
    const { y, L } = run(x, sr, { mask: AMIN, ref: 0, retune: 0, amount: 1, transpose: 0 });
    const r = interior(y, sr, L, notes), d = scaleDist(r.fr, AMIN), st = steps(r.fr);
    const lost = r.unv / (r.unv + r.fr.length);
    ok(`retune 0: in tune (${sr})`, pct(d, 0.5) < 12 && pct(d, 0.9) < 30,
      `median ${f1(pct(d, 0.5))}c  p90 ${f1(pct(d, 0.9))}c  p99 ${f1(pct(d, 0.99))}c  unvoiced ${f1(100 * lost)}%`);
    ok(`retune 0: steady notes, no warble (${sr})`, pct(st, 0.5) < 2 && pct(st, 0.95) < 8 && lost < 0.03,
      `frame-to-frame median ${pct(st, 0.5).toFixed(2)}c  p95 ${pct(st, 0.95).toFixed(2)}c`);
    const wrong = r.fr.filter(f => Math.abs(D.snapToScale(f.m, AMIN, 0) - f.note.midi) > 0.5).length / r.fr.length;
    // (the few misses are legato moves of under half a semitone, which the note hysteresis holds on purpose)
    ok(`retune 0: lands on the sung notes (${sr})`, wrong < 0.05, f1(100 * wrong) + '% of frames on another note');
    const jx = maxJump(x), jy = maxJump(y);
    ok(`no clicks: max sample jump (${sr})`, jy <= 1.5 * jx, `out ${jy.toFixed(4)} vs in ${jx.toFixed(4)} (x${(jy / jx).toFixed(2)})`);
    let ex = 0, ey = 0; for (let i = 0; i < x.length; i++) { ex += x[i] * x[i]; ey += y[i + L] * y[i + L]; }
    console.log(`   level change ${(10 * Math.log10(ey / ex)).toFixed(2)} dB`);
    if (sr === 48000) saveWav('live_hard.wav', y, sr);
  }

  // 3. slower retune: pulled toward the note, less tightly
  {
    const { y, L } = run(x, sr, { mask: AMIN, retune: 80, amount: 1, transpose: 0 });
    const d = scaleDist(interior(y, sr, L, notes).fr, AMIN);
    ok(`retune 80 ms: pulled in (${sr})`, pct(d, 0.5) < 25, `median ${f1(pct(d, 0.5))}c  p90 ${f1(pct(d, 0.9))}c`);
    if (sr === 48000) saveWav('live_soft.wav', y, sr);
  }

  // 4. transpose +5
  {
    const { y, L } = run(x, sr, { mask: AMIN, retune: 0, amount: 1, transpose: 5 });
    const r = interior(y, sr, L, notes);
    const err = r.fr.map(f => 100 * (f.m - f.note.midi - 5)), ae = err.map(Math.abs);
    const oct = ae.filter(e => e > 600).length / ae.length;
    ok(`transpose +5 (${sr})`, pct(ae, 0.5) < 20 && oct <= 0.02, `median |err| ${f1(pct(ae, 0.5))}c  p90 ${f1(pct(ae, 0.9))}c  octave errors ${f1(100 * oct)}%`);
    if (sr === 48000) saveWav('live_up5.wav', y, sr);
  }

  // 5. grid shifted by ref
  {
    const { y, L } = run(x, sr, { mask: AMIN, ref: 30, retune: 0, amount: 1, transpose: 0 });
    const d = scaleDist(interior(y, sr, L, notes).fr, AMIN, 30);
    ok(`ref +30 cents (${sr})`, pct(d, 0.5) < 12, `median ${f1(pct(d, 0.5))}c from the shifted grid`);
  }

  // 6. sustained sawtooth 40 cents sharp of A3
  {
    const f0 = 220 * Math.pow(2, 40 / 1200), n = Math.round(1.5 * sr), s = new Float32Array(n);
    for (let k = 1; k * f0 < 0.45 * sr; k++) { const w = 2 * Math.PI * k * f0 / sr, a = 0.25 / k; for (let i = 0; i < n; i++) s[i] += a * Math.sin(w * i); }
    const { y, L } = run(s, sr, { mask: new Array(12).fill(true), retune: 0, amount: 1, transpose: 0 });
    const an = D.analyzePitch(y, sr), v = [];
    for (let t = 0; t < an.frames; t++) { const ts = t * an.hop - L; if (ts > 0.3 * sr && ts < n - 0.1 * sr && an.midi[t]) v.push(100 * (an.midi[t] - 57)); }
    const md = pct(v, 0.5);
    ok(`sawtooth +40c -> A3 (${sr})`, Math.abs(md) < 5 && v.length > 50, `median ${md.toFixed(2)}c  spread p5..p95 ${pct(v, 0.05).toFixed(2)}..${pct(v, 0.95).toFixed(2)}c`);
  }

  // 7. silence and noise
  {
    const { y } = run(new Float32Array(sr), sr, { amount: 1, retune: 0 });
    ok(`silence in -> silence out (${sr})`, maxJump(y) === 0 && Math.abs(y[0]) < 1e-6 && y.every(v => Math.abs(v) < 1e-6));
    let rs = 99; const nz = new Float32Array(2 * sr);
    for (let i = 0; i < nz.length; i++) { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; nz[i] = 0.6 * (rs / 4294967296 - 0.5); }
    const r = run(nz, sr, { amount: 1, retune: 0, transpose: 7 });
    let pk = 0, finite = true; for (const v of r.y) { if (!Number.isFinite(v)) finite = false; pk = Math.max(pk, Math.abs(v)); }
    ok(`white noise -> bounded (${sr})`, finite && pk < 4 * 0.3, `peak ${pk.toFixed(3)} vs input 0.300`);
    const bad = new Float32Array(sr).fill(NaN); bad.fill(Infinity, 1000, 1100);
    const rb = run(bad, sr, { amount: 1 });
    ok(`NaN / Inf in -> finite out (${sr})`, rb.y.every(Number.isFinite));
  }

  // 8. a wide vibrato 35 cents sharp must not flip between notes (chromatic, the hardest case)
  {
    const v = D.synthVocal(sr, [{ t: 0.2, dur: 2, midi: 57, cents: 35, vowel: 'a', vib: 45, drift: 12 }], 3).x;
    const core = new LT.Core(sr); core.setParams({ mask: new Array(12).fill(true), retune: 0, amount: 1, transpose: 0 });
    const y = new Float32Array(v.length); const seen = new Set();
    for (let i = 0; i + 128 <= v.length; i += 128) { core.process(v.subarray(i, i + 128), y.subarray(i, i + 128)); if (core.target && core.level > 0.05) seen.add(Math.round(core.target)); }
    ok(`vibrato holds one note (${sr})`, seen.size === 1, 'targets ' + [...seen].join(','));
  }

  // 9. block size must not change the output
  {
    const seg = x.subarray(0, Math.round(3 * sr)), outs = [];
    for (const bs of [128, 1, 37, 1000]) {
      const core = new LT.Core(sr); core.setParams({ mask: AMIN, retune: 30, amount: 1, transpose: 2 });
      const y = new Float32Array(seg.length);
      for (let i = 0; i < seg.length; i += bs) core.process(seg.subarray(i, Math.min(seg.length, i + bs)), y.subarray(i, Math.min(seg.length, i + bs)));
      outs.push(y);
    }
    let bd = 0; for (let k = 1; k < outs.length; k++) for (let i = 0; i < seg.length; i++) bd = Math.max(bd, Math.abs(outs[k][i] - outs[0][i]));
    ok(`block size independent (${sr})`, bd === 0, 'blocks 1, 37, 128, 1000');
  }

  // 10. speed
  {
    const { ms } = run(x, sr, { mask: AMIN, retune: 0, amount: 1, transpose: 3 });
    const rt = (x.length / sr) / (ms / 1000);
    ok(`speed (${sr})`, rt >= 20, `${rt.toFixed(0)}x real time (${((ms / 1000) / (x.length / sr) * 100).toFixed(2)}% of one core)`);
  }
}

// worklet source builds and registers
{
  const src = LT.workletSource();
  let name = null, Proc = null;
  class AudioWorkletProcessor { constructor() { this.port = { postMessage: m => { this.last = m; } }; } }
  new Function('registerProcessor', 'AudioWorkletProcessor', 'sampleRate', src)((n, c) => { name = n; Proc = c; }, AudioWorkletProcessor, 48000);
  const p = new Proc({ processorOptions: {} });
  p.port.onmessage({ data: { amount: 1, retune: 0 } });
  const inp = new Float32Array(128).map((_, i) => Math.sin(i / 10)), out = [[new Float32Array(128)]];
  let keep = true; for (let i = 0; i < 400; i++) keep = keep && p.process([[inp]], out) === true;
  ok('worklet source registers machine-livetune', name === 'machine-livetune' && keep && p.last && 'midi' in p.last && 'target' in p.last && 'level' in p.last);
}

console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
