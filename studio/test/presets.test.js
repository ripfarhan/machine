// node studio/test/presets.test.js — every preset builds, uses only real settings, and stays inside the controls' ranges.
const D = require('./load.js');
const Mix = require('../js/mix.js');
const PR = require('../js/presets.js');
let fails = 0;
const ok = (name, cond, info) => { if (!cond) { console.log('FAIL ' + name + (info ? '  ' + info : '')); fails++; } };

// ranges of the controls in the UI (app.js); a preset outside them could not be reproduced by hand
const R = {
  tune: { retune: [0, 400], humanize: [0, 1], amount: [0, 1], flex: [0, 1], glide: [0, 250], vibrato: [0, 2], vibDepth: [0, 100], vibRate: [3, 8], vibDelay: [0, 1000], transpose: [-12, 12], formant: [-6, 6], ref: [-50, 50], fmDepth: [0, 4], fmRate: [0.05, 8], speech: [0, 1], tracking: [0, 1] },
  mix: {
    hpf: { freq: [40, 250] }, deess: { thresh: [-50, -10], freq: [3500, 9000] },
    eq: { lowG: [-9, 9], mudG: [-9, 6], presG: [-6, 9], presF: [1500, 7000], airG: [-9, 9] },
    comp: { thresh: [-45, -5], ratio: [1.5, 12], attack: [1, 60], release: [30, 500], makeup: [0, 18] },
    sat: { drive: [0, 1], mode: ['tape', 'tube', 'fuzz', 'crush'] }, filter: { lo: [20, 1500], hi: [300, 20000], res: [0, 12] }, width: { amt: [0, 1] },
    delay: { time: [40, 1200], fb: [0, 0.85], tone: [600, 12000], level: [-40, 0], duck: [0, 1], sync: ['off', '1/4', '1/8', '1/8d', '1/16'] },
    reverb: { decay: [0.3, 6], pre: [0, 120], tone: [1500, 14000], level: [-40, 0], duck: [0, 1], type: ['room', 'plate', 'hall'] },
    gate: { thresh: [-70, -20], range: [6, 60] }, rider: { amt: [0, 1] },
    vocoder: { carrier: ['melody', 'triad', 'power', 'drone'], wave: ['sawtooth', 'square', 'triangle'], oct: [-2, 1], level: [-24, 12], dry: [-60, 0], sib: [-40, 0] },
    tgate: { rate: ['1/8', '1/16', '1/32'], depth: [0, 1], smooth: [1, 40] }
  },
  voice: { amount: [-12, 12], cents: [-30, 30], formant: [-4, 4], level: [-30, 3], pan: [-1, 1], delay: [0, 60] }
};
const inR = (v, r) => Array.isArray(r) && typeof r[0] === 'string' ? r.includes(v) : typeof v === 'boolean' || (v >= r[0] && v <= r[1]);

const ids = new Set(), defT = D.defaultTune(), defM = Mix.defaults();
for (const p of PR.LIST) {
  ok('unique id ' + p.id, !ids.has(p.id)); ids.add(p.id);
  ok(p.id + ' has a category', PR.CATS.includes(p.cat), p.cat);
  ok(p.id + ' has name/desc/why', p.name && p.desc && p.why);
  for (const [k, v] of Object.entries(p.tune)) { ok(p.id + ' tune.' + k + ' exists', k in defT); ok(p.id + ' tune.' + k + ' in range', !R.tune[k] || inR(v, R.tune[k]), v); }
  for (const [g, o] of Object.entries(p.mix)) {
    ok(p.id + ' mix.' + g + ' exists', g in defM);
    for (const [k, v] of Object.entries(o)) { ok(p.id + ' mix.' + g + '.' + k + ' exists', defM[g] && k in defM[g]); const r = R.mix[g] && R.mix[g][k]; if (r) ok(p.id + ' mix.' + g + '.' + k + ' in range', inR(v, r), v); }
  }
  for (const it of p.voices) {
    const k = typeof it === 'string' ? it : it.k;
    ok(p.id + ' voice ' + k + ' exists', k in PR.VOICES);
    const v = PR.voiceFrom(it);
    for (const [q, r] of Object.entries(R.voice)) if (v.mode === 'semi' || q !== 'amount') ok(p.id + ' voice ' + k + '.' + q + ' in range', inR(v[q], r), v[q]);
  }
  ok(p.id + ' at most 8 voices', p.voices.length <= 8);
  // build onto a state with a key and an existing stack: key kept, everything else from the preset
  const cur = { tune: Object.assign(D.defaultTune(), { key: 4, scale: 'minor', retune: 333 }), mix: Mix.defaults(), voices: [{ name: 'old' }] };
  cur.mix.vocal.level = -3; cur.mix.beat.level = -9;
  const o = PR.build(p, cur, D.defaultTune, Mix.defaults, 'all');
  ok(p.id + ' keeps key', o.tune.key === 4 && o.tune.scale === 'minor');
  ok(p.id + ' sets retune', o.tune.retune === (p.tune.retune != null ? p.tune.retune : defT.retune));
  ok(p.id + ' keeps levels', o.mix.vocal.level === -3 && o.mix.beat.level === -9);
  ok(p.id + ' replaces stack', o.voices.length === p.voices.length);
  const t = PR.build(p, cur, D.defaultTune, Mix.defaults, 'tune');
  ok(p.id + ' tune-only keeps mix and stack', t.mix === cur.mix && t.voices === cur.voices);
  ok(p.id + ' summary', PR.summary(p).length > 5);
}
// the presets should really be different from each other
const sig = p => JSON.stringify([p.tune, p.mix, p.voices]);
const sigs = new Set(PR.LIST.map(sig));
ok('no two presets identical', sigs.size === PR.LIST.length);
const perCat = {}; for (const p of PR.LIST) perCat[p.cat] = (perCat[p.cat] || 0) + 1;
console.log(PR.LIST.length + ' presets: ' + Object.entries(perCat).map(([c, n]) => c + ' ' + n).join(', '));
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
