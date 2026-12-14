/* Auto-Toon — app: state, audio engine, render worker, panels, undo, export, recording, session. */
(function () {
  'use strict';
  const D = window.MachineDSP, Mix = window.MachineMix;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const dbToLin = D.dbToLin, clone = o => JSON.parse(JSON.stringify(o));

  const S = {
    ctx: null, chain: null, lat: null,
    vocal: null, an: null, notes: [], nid: 1, corr: null, hOut: [], hCurves: {},
    tune: D.defaultTune(), mix: Mix.defaults(), voices: [], vid: 1, style: 'pop', range: 'auto', tempo: 120, timeMode: 'time', snap: true, metro: false,
    bufs: {}, beat: null, vStart: 0, bStart: 0,
    sel: new Set(), view: { t0: -0.15, pps: 120, p0: 52, ppst: 18 },
    play: { playing: false, t0: 0, pos0: 0, pos: 0, nodes: [] }, loop: null, loopOn: false, bypass: false,
    peaks: null, rmsMax: 1, autoGain: 0, levelCurve: null, keyCands: [],
    token: 0, seq: 0, rendering: false, renderDirty: false,
    undo: [], redo: [], last: '',
    total() { return Math.max(this.vocal ? this.vStart + this.vocal.x.length / this.vocal.sr : 0, this.beat ? this.bStart + this.beat.buffer.duration : 0); }
  };
  window.MachineStudio = S;                                    // handy in the console and for tests

  // ---------- presets ----------
  const PR = window.MachinePresets, V = PR.VOICES;
  const USER_KEY = 'machine-studio-user-presets';
  const lsGet = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  let userPresets = []; try { userPresets = JSON.parse(lsGet(USER_KEY) || '[]') || []; } catch (_) { userPresets = []; }
  const allPresets = () => PR.LIST.concat(userPresets);
  const findPreset = id => allPresets().find(p => p.id === id);
  function applyPreset(id, scope, silent) {
    const p = findPreset(id); if (!p) return;
    const o = PR.build(p, { tune: S.tune, mix: S.mix, voices: S.voices }, D.defaultTune, Mix.defaults, scope || 'all');
    S.tune = o.tune; S.mix = o.mix;
    if (o.voices !== S.voices) S.voices = o.voices.map(v => Object.assign({ id: 'v' + S.vid++, on: true, mute: false, solo: false }, v));
    if (!scope || scope === 'all') S.style = id;
    if (!silent) { syncAll(); renderStack(); renderPresets(); applyMix(); updateLevelCurve(); requestRender(); commit(); pushLiveParams(); }
  }
  function saveUserPreset(name) {
    const id = 'u' + Date.now().toString(36);
    const strip = v => { const o = Object.assign({}, v); delete o.id; delete o.on; delete o.mute; delete o.solo; return o; };
    const tune = clone(S.tune); delete tune.key; delete tune.scale; delete tune.custom; delete tune.ref;
    const mix = clone(S.mix); for (const k of ['vocal', 'lead', 'beat', 'master', 'input']) delete mix[k];
    const p = { id, cat: 'Mine', name: name || 'My preset', desc: 'Saved ' + new Date().toLocaleDateString(), user: true, tune, mix, voices: S.voices.filter(v => v.on).map(strip) };
    userPresets.push(p); lsSet(USER_KEY, JSON.stringify(userPresets));
    S.style = id; commit(); renderPresets(); syncAll();
    status('Saved preset "' + p.name + '".');
  }

  // ---------- audio engine ----------
  let ctxPromise = null;
  function ensureCtx() {
    if (ctxPromise) return ctxPromise;
    ctxPromise = (async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ latencyHint: 'interactive' });
      S.lat = await Mix.measure(ctx.sampleRate);
      S.chain = Mix.create(ctx, S.lat);
      const split = ctx.createChannelSplitter(2);
      S.meters = [ctx.createAnalyser(), ctx.createAnalyser()];
      S.meters.forEach((a, i) => { a.fftSize = 1024; split.connect(a, i); });
      S.chain.out.connect(split); S.chain.out.connect(ctx.destination);
      S.metroOut = ctx.createGain(); S.metroOut.gain.value = 0.5; S.metroOut.connect(ctx.destination);   // click is never exported
      S.ctx = ctx; applyMix();
      return ctx;
    })();
    return ctxPromise;
  }
  const mkBuf = x => { const b = S.ctx.createBuffer(1, x.length, S.ctx.sampleRate); b.copyToChannel(x, 0); return b; };
  function mixEnv() { return { autoGain: S.autoGain, bpm: S.tempo }; }
  function applyMix() {
    if (!S.chain) return;
    S.chain.apply(S.mix, mixEnv());
    drawEq();
  }
  // vocal activity per analysis frame (0..1), with a fast attack and a slow release: drives the ducking
  function duckEnv(an) {
    const T = an.frames, dt = an.hop / an.sr, env = new Float32Array(T), act = new Uint8Array(T);
    const vals = []; for (let t = 0; t < T; t++) if (an.midi[t]) vals.push(20 * Math.log10(an.rms[t] + 1e-9));
    const thr = vals.length ? D.median(vals, 0, vals.length) - 18 : -50;
    for (let t = 0; t < T; t++) act[t] = an.midi[t] || 20 * Math.log10(an.rms[t] + 1e-9) > thr ? 1 : 0;
    const up = 1 - Math.exp(-dt / 0.012), dn = 1 - Math.exp(-dt / 0.28);
    let e = 0; for (let t = 0; t < T; t++) { const tg = act[t]; e += (tg > e ? up : dn) * (tg - e); env[t] = e; }
    return env;
  }
  function updateLevelCurve() {
    S.levelCurve = null; S.duck = null;
    if (S.an && (S.mix.gate.on || S.mix.rider.on)) {
      const db = D.levelCurve(S.an, { gateOn: S.mix.gate.on, gateThresh: S.mix.gate.thresh - S.autoGain, gateRange: S.mix.gate.range, riderOn: S.mix.rider.on, rider: S.mix.rider.amt });
      const lin = new Float32Array(db.length);
      for (let i = 0; i < db.length; i++) lin[i] = dbToLin(db[i]);
      S.levelCurve = lin;
    }
    const dA = S.mix.delay.on ? S.mix.delay.duck || 0 : 0, rA = S.mix.reverb.on ? S.mix.reverb.duck || 0 : 0;
    if (S.an && (dA > 0 || rA > 0)) {
      if (!S.duckEnv) S.duckEnv = duckEnv(S.an);
      const mk = a => { if (!(a > 0)) return null; const c = new Float32Array(S.duckEnv.length); for (let i = 0; i < c.length; i++) c[i] = dbToLin(-18 * a * S.duckEnv[i]); return c; };
      S.duck = { d: mk(dA), r: mk(rA) };
    }
    if (S.play.playing && !rec) scheduleAuto(S.ctx, S.chain, S.ctx.currentTime + 0.03, currentPos() + 0.03 - S.vStart);
    else if (S.chain) resetAuto(S.chain);
  }
  function resetAuto(chain) {
    for (const p of [chain.gate.gain, chain.dDuck.gain, chain.rDuck.gain, chain.tgate.gain]) { p.cancelScheduledValues(0); p.setValueAtTime(1, chain.gate.context.currentTime); }
  }
  // gate / rider and the delay + reverb ducking, played as gain automation from the analysis frames
  function scheduleAuto(ctx, chain, when, vpos) {
    const hopSec = S.an ? S.an.hop / S.an.sr : 0.01;
    const one = (p, curve) => {
      p.cancelScheduledValues(0);
      if (!curve) { p.setValueAtTime(1, Math.max(0, ctx.currentTime)); return; }
      let f = Math.floor(vpos / hopSec), start = when;
      if (f < 0) { start = when - vpos; f = 0; }
      const c = curve.subarray(f);
      if (c.length < 2) { p.setValueAtTime(1, Math.max(0, ctx.currentTime)); return; }
      p.setValueAtTime(1, Math.max(0, ctx.currentTime));
      p.setValueAtTime(c[0], Math.max(0, start - 0.001));
      p.setValueCurveAtTime(c, start, c.length * hopSec);
    };
    one(chain.gate.gain, S.levelCurve);
    // rhythm gate: a 16-step pattern locked to the bar grid, on the vocal before its echoes (so tails ring on)
    const tg = S.mix.tgate, gp = chain.tgate.gain;
    gp.cancelScheduledValues(0); gp.setValueAtTime(1, Math.max(0, ctx.currentTime));
    if (tg && tg.on) {
      const sd = spb() * ({ '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 }[tg.rate] || 0.25), o = gridOrigin(), lo = 1 - tg.depth, sm = Math.max(0.001, tg.smooth / 1000);
      const pos = vpos + S.vStart, end = Math.max(S.total(), pos) + 1;
      let k = Math.floor((pos - o) / sd), prev = 1, cnt = 0;
      for (; o + k * sd < end && cnt < 40000; k++, cnt++) {
        const at = when + (o + k * sd - pos), v = tg.steps[((k % 16) + 16) % 16] ? 1 : lo;
        if (v === prev) continue;
        const a = Math.max(when, at);
        gp.setValueAtTime(prev, a); gp.linearRampToValueAtTime(v, a + sm); prev = v;
      }
    }
    one(chain.dDuck.gain, S.duck && S.duck.d);
    one(chain.rDuck.gain, S.duck && S.duck.r);
  }

  // mute / solo: lead, each stack voice and the beat are tracks; the vocal bus mutes or solos all vocals
  function anySolo() { const m = S.mix; return m.lead.solo || m.beat.solo || m.vocal.solo || S.voices.some(v => v.on && v.solo); }
  function trackGain(kind, v) {
    const m = S.mix, so = anySolo();
    const solo = kind === 'beat' ? m.beat.solo : m.vocal.solo || (kind === 'lead' ? m.lead.solo : v.solo);
    const mute = kind === 'beat' ? m.beat.mute : m.vocal.mute || (kind === 'lead' ? m.lead.mute : v.mute);
    if (mute || (so && !solo)) return 0;
    return kind === 'lead' ? dbToLin(m.lead.level) : kind === 'voice' ? dbToLin(v.level) : 1;
  }

  // sources for a transport start at timeline position pos; shared by live playback and export
  function addSources(ctx, chain, when, pos, opt) {
    const nodes = [];
    const add = (buf, dest, at, offset, gain, pan, id) => {
      if (!buf || offset >= buf.duration) return null;
      const src = ctx.createBufferSource(), g = ctx.createGain(), p = ctx.createStereoPanner();
      src.buffer = buf; g.gain.value = gain; p.pan.value = pan;
      src.connect(g); g.connect(p); p.connect(dest);
      if (offset < 0) src.start(at - offset, 0); else src.start(at, offset);
      const n = { id, src, g, p };
      if (!opt.offline) { n.an = ctx.createAnalyser(); n.an.fftSize = 512; p.connect(n.an); }
      nodes.push(n); return n;
    };
    if (S.vocal && opt.vocal) {
      const vpos = pos - S.vStart;
      add(S.bypass && !opt.offline ? S.bufs.orig : S.bufs.lead, chain.vocalIn, when, vpos, trackGain('lead'), 0, 'lead');
      if (!S.bypass || opt.offline) for (const v of S.voices) if (v.on && S.bufs[v.id]) add(S.bufs[v.id], chain.vocalIn, when + v.delay / 1000, vpos, trackGain('voice', v), v.pan, v.id);
      if (!opt.noAuto) scheduleAuto(ctx, chain, when, vpos);
      if (S.mix.vocoder.on && S.carriers && S.an) {
        const hopSec = S.an.hop / S.an.sr; let f = Math.floor(vpos / hopSec), start = when;
        if (f < 0) { start = when - vpos; f = 0; }
        const n = S.carriers.length;
        S.carriers.forEach((curve, ci) => {
          const c = curve.subarray(f); if (c.length < 2) return;
          for (const det of [-7, 7]) {                    // two slightly detuned oscillators per voice
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.type = S.mix.vocoder.wave || 'sawtooth'; o.detune.value = det + ci * 3; g.gain.value = 0.32 / Math.sqrt(n);
            o.frequency.setValueAtTime(c[0], 0); o.frequency.setValueCurveAtTime(c, start, c.length * hopSec);
            o.connect(g); g.connect(chain.carrierIn); o.start(Math.max(when, start - 0.05)); o.stop(start + c.length * hopSec + 0.1);
            nodes.push({ id: 'voc', src: o, g, p: g });
          }
        });
      }
      // punch-in: the old take is silent inside the range being replaced
      if (opt.punch) for (const n of nodes) {
        const a = when + (opt.punch.a - pos), b = when + (opt.punch.b - pos), lvl = n.g.gain.value;
        if (b <= when) continue;
        n.g.gain.setValueAtTime(lvl, Math.max(when, a - 0.012)); n.g.gain.linearRampToValueAtTime(0, Math.max(when, a));
        n.g.gain.setValueAtTime(0, Math.max(when, b)); n.g.gain.linearRampToValueAtTime(lvl, Math.max(when, b) + 0.012);
      }
    }
    if (S.beat && opt.beat) add(S.beat.buffer, chain.beatIn, when, pos - S.bStart, trackGain('beat'), 0, 'beat');
    return nodes;
  }
  function liveGains() {
    if (!S.ctx) return;
    for (const n of S.play.nodes) {
      if (n.punch) continue;
      const v = S.voices.find(q => q.id === n.id), now = S.ctx.currentTime;
      const g = n.id === 'lead' ? trackGain('lead') : n.id === 'beat' ? trackGain('beat') : v ? trackGain('voice', v) : null;
      if (g == null) continue;
      n.g.gain.setTargetAtTime(g, now, 0.015);
      if (v) n.p.pan.setTargetAtTime(v.pan, now, 0.02);
    }
  }
  function currentPos() {
    const p = S.play;
    return p.playing ? p.pos0 + Math.max(0, S.ctx.currentTime - p.t0) : p.pos;
  }
  function stopSources() {
    const now = S.ctx ? S.ctx.currentTime : 0;
    for (const n of S.play.nodes) { try { n.g.gain.cancelScheduledValues(0); n.g.gain.setTargetAtTime(0, now, 0.006); n.src.stop(now + 0.04); } catch (_) {} }
    S.play.nodes = [];
    metroStop();
  }
  async function play(from, opt) {
    await ensureCtx();
    if (S.ctx.state !== 'running') await S.ctx.resume();
    opt = opt || {};
    if (!S.vocal && !S.beat && !opt.force) return;
    stopSources();
    let pos = from != null ? from : S.play.pos;
    if (!opt.force && pos >= S.total() - 0.03) pos = S.loopOn && S.loop ? S.loop.a : 0;
    const t0 = S.ctx.currentTime + 0.05;
    if (!S.play.playing) S.play.startPos = pos;
    S.play.playing = true; S.play.t0 = t0; S.play.pos0 = pos; S.play.pos = pos;
    S.play.nodes = addSources(S.ctx, S.chain, t0, pos, { vocal: opt.vocal != null ? opt.vocal : !rec, beat: opt.beat !== false, punch: opt.punch, noAuto: !!rec });
    if (rec) resetAuto(S.chain);
    metroStart(opt.clickUntil);
    $('btnPlay').textContent = '⏸'; $('btnPlay').classList.add('on');
    tick();
  }
  function pause() {
    if (!S.play.playing) return;
    S.play.pos = Math.max(0, currentPos()); S.play.playing = false; stopSources();
    $('btnPlay').textContent = '▶'; $('btnPlay').classList.remove('on');
    editor.draw(); showTime();
  }
  // stop: playing → stop and go back to where play started; stopped → back to the start
  function stop() {
    if (rec) { stopRec(false); return; }
    if (S.play.playing) { const back = S.play.startPos || 0; pause(); S.play.pos = Math.max(0, back); }
    else S.play.pos = 0;
    editor.draw(); showTime();
  }
  function seek(t) {
    t = D.clamp(t, 0, Math.max(0, S.total()));
    if (S.play.playing && !rec) play(t); else if (!rec) { S.play.pos = t; editor.draw(); showTime(); }
  }
  const spb = () => 60 / (S.tempo || 120);                       // seconds per beat
  const gridOrigin = () => S.beat ? S.bStart : 0;
  function skipBar(dir) {
    const bar = spb() * 4, o = gridOrigin(), p = S.play.playing ? currentPos() : S.play.pos;
    const k = (p - o) / bar, nk = dir > 0 ? Math.floor(k + 1e-6) + 1 : Math.ceil(k - 1e-6) - 1;
    seek(o + Math.max(dir > 0 ? 0 : -1e9, nk) * bar);
  }
  let raf = 0;
  function tick() {
    cancelAnimationFrame(raf);
    const loop = () => {
      if (S.play.playing) {
        let pos = currentPos();
        if (rec && rec.punch && pos >= rec.punch.b + 0.3) { stopRec(false); return; }
        if (!rec && S.loopOn && S.loop && pos >= S.loop.b) { play(S.loop.a); return; }
        if (!rec && pos >= S.total()) {
          if (S.loopOn) { play(S.loop ? S.loop.a : 0); return; }
          pause(); S.play.pos = 0; editor.draw(); showTime(); return;
        }
        S.play.pos = pos; editor.follow(); editor.draw(); showTime();
      }
      drawMeters();
      if (S.play.playing || rec) raf = requestAnimationFrame(loop);
      else setTimeout(() => { if (!S.play.playing) drawMeters(true); }, 300);
    };
    raf = requestAnimationFrame(loop);
  }

  // ---------- metronome (look-ahead scheduler; the click goes straight to the speakers, never into exports) ----------
  let metroTimer = 0, metroBeat = 0;
  function metroStart(clickUntil) {
    metroStop();
    if (!S.metro && clickUntil == null) return;
    const b = spb(), o = gridOrigin();
    metroBeat = Math.ceil((S.play.pos0 - o) / b - 1e-6);
    const run = () => {
      if (!S.play.playing) return;
      const horizon = S.ctx.currentTime + 0.12;
      for (;;) {
        const tl = o + metroBeat * b, at = S.play.t0 + (tl - S.play.pos0);
        if (at > horizon) break;
        if (at >= S.ctx.currentTime - 0.01 && (S.metro || (clickUntil != null && tl < clickUntil - 1e-6))) click(at, ((metroBeat % 4) + 4) % 4 === 0);
        metroBeat++;
      }
    };
    run(); metroTimer = setInterval(run, 25);
  }
  function metroStop() { clearInterval(metroTimer); metroTimer = 0; }
  function click(at, accent) {
    const ctx = S.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(accent ? 0.9 : 0.55, at + 0.002); g.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    o.connect(g); g.connect(S.metroOut); o.start(at); o.stop(at + 0.06);
  }

  const mbuf = new Float32Array(1024);
  const peakDb = (an) => { if (!an) return -100; const n = Math.min(an.fftSize, mbuf.length), b = mbuf.subarray(0, n); an.getFloatTimeDomainData(b); let pk = 0; for (let k = 0; k < n; k++) pk = Math.max(pk, Math.abs(b[k])); return D.linToDb(pk); };
  const meterPct = db => D.clamp((db + 48) / 48, 0, 1) * 100 + '%';
  function drawMeters(zero) {
    if (!S.meters) return;
    const lr = S.meters.map(a => zero ? -100 : peakDb(a));
    $('meterL').style.width = meterPct(lr[0]); $('meterR').style.width = meterPct(lr[1]);
    const gr = $('grComp');
    if (gr) gr.style.width = (zero ? 0 : D.clamp(-S.chain.comp.reduction / 18, 0, 1) * 100) + '%';
    const gd = $('grDe');
    if (gd) gd.style.width = (zero ? 0 : D.clamp(-S.chain.deComp.reduction / 12, 0, 1) * 100) + '%';
    if (!$('mixer').hidden) {
      const set = (id, db) => { const e = document.getElementById('vm-' + id); if (e) e.style.height = meterPct(db); };
      set('master-l', lr[0]); set('master-r', lr[1]);
      set('bus', zero ? -100 : peakDb(S.chain.meterVocal)); set('beat', zero ? -100 : peakDb(S.chain.meterBeat));
      const seen = new Set();
      for (const n of S.play.nodes) if (n.an && n.id !== 'beat') { set('t-' + n.id, zero ? -100 : peakDb(n.an)); seen.add(n.id); }
      for (const id of ['lead'].concat(S.voices.map(v => v.id))) if (!seen.has(id)) set('t-' + id, -100);
    }
  }
  const fmtTime = t => { const neg = t < 0; t = Math.abs(t); const m = Math.floor(t / 60), s = t - m * 60; return (neg ? '-' : '') + m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); };
  const fmtBars = t => { const b = (t - gridOrigin()) / spb(), bar = Math.floor(b / 4), beat = Math.floor(b - bar * 4), six = Math.floor((b - Math.floor(b)) * 4); return (bar + 1) + '.' + (beat + 1) + '.' + (six + 1); };
  function showTime() {
    const tot = S.total();
    $('time').textContent = S.timeMode === 'bars' ? fmtBars(S.play.pos) + ' / ' + fmtBars(tot) : fmtTime(S.play.pos) + ' / ' + fmtTime(tot);
  }
  const status = t => { $('status').textContent = t; };
  let busyT = 0;
  function busy(text, p) {
    $('busy').hidden = text == null;
    clearTimeout(busyT); $('busyX').hidden = true;
    if (text != null) {
      $('busyText').textContent = text; $('busyBar').style.width = Math.round((p || 0) * 100) + '%';
      busyT = setTimeout(() => { $('busyX').hidden = false; }, 15000);     // never trap anyone behind a stuck screen
    }
  }

  // ---------- render worker ----------
  function workerMain() {
    let prep = null, caches = {};
    self.onmessage = e => {
      const m = e.data;
      try {
        if (m.type === 'analyze') {
          const an = D.analyzePitch(m.samples, m.sr, m.opts || {}, p => self.postMessage({ type: 'progress', token: m.token, stage: 'Reading the pitch…', p: p * 0.85 }));
          prep = D.prepare(m.samples, an, p => self.postMessage({ type: 'progress', token: m.token, stage: 'Finding every vocal period…', p: 0.85 + p * 0.15 }));
          caches = {};
          self.postMessage({ type: 'analysis', token: m.token, an: { f0: an.f0, midi: an.midi, conf: an.conf, rms: an.rms, hop: an.hop, frames: an.frames, sr: an.sr } });
        } else if (m.type === 'prepare') {
          prep = D.prepare(m.samples, m.an, p => self.postMessage({ type: 'progress', token: m.token, stage: 'Getting the take ready…', p }));
          caches = {};
          self.postMessage({ type: 'analysis', token: m.token, an: m.an });
        } else if (m.type === 'render') {
          for (const id of Object.keys(caches)) if (!m.voices.some(v => v.id === id)) delete caches[id];
          // one message per voice, lead first, so the main vocal updates before the stacks are done
          m.voices.forEach((v, i) => {
            const patches = D.renderVoice(prep, v, caches[v.id] || (caches[v.id] = {}));
            self.postMessage({ type: 'rendered', token: m.token, seq: m.seq, id: v.id, patches, last: i === m.voices.length - 1 }, patches.map(p => p.data.buffer));
          });
        }
      } catch (err) { self.postMessage({ type: 'error', message: String((err && err.stack) || err) }); }
    };
  }
  const worker = new Worker(URL.createObjectURL(new Blob([D.workerSource(), '\n(', workerMain.toString(), ')();'], { type: 'application/javascript' })));
  worker.onmessage = e => {
    const m = e.data;
    if (m.type === 'error') { busy(null); S.rendering = false; status('Engine error: ' + m.message.split('\n')[0]); console.error(m.message); return; }
    if (m.token !== S.token) return;
    if (m.type === 'progress') busy(m.stage, m.p);
    else if (m.type === 'analysis') onAnalysis(m.an);
    else if (m.type === 'rendered') onRendered(m);
  };

  // ---------- loading ----------
  async function decodeFile(file) {
    await ensureCtx();
    const data = await file.arrayBuffer(), keep = data.slice(0);
    const buf = await new Promise((res, rej) => S.ctx.decodeAudioData(data, res, rej));
    return { buf, bytes: keep };
  }
  function toMono(buf) {
    const n = buf.length, x = new Float32Array(n), nch = buf.numberOfChannels;
    for (let c = 0; c < nch; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) x[i] += d[i] / nch; }
    return x;
  }
  async function loadVocalFile(file) {
    try {
      busy('Decoding ' + file.name + '…', 0);
      const { buf } = await decodeFile(file);
      if (buf.duration > 600) { busy(null); status('That file is over 10 minutes — trim it to the vocal take first.'); return; }
      if (!S.beat) { S.vStart = 0; S.bStart = 0; }
      addTake(toMono(buf), buf.sampleRate, file.name, S.vStart);
      loadVocal(toMono(buf), buf.sampleRate, file.name);
    } catch (err) { busy(null); status('Could not read that file as audio.'); console.error(err); }
  }
  // voice range (Auto-Tune's "input type"): where the pitch tracker may look. Narrower = no octave jumps.
  const RANGES = { auto: {}, high: { fmin: 150, fmax: 1100 }, mid: { fmin: 85, fmax: 750 }, low: { fmin: 62, fmax: 450 }, bass: { fmin: 48, fmax: 300 } };
  /* Every version of the vocal audio gets an id, so audio edits (cut, fade, punch-in…) can be undone.
     Old versions are kept while they fit in a memory budget. */
  const AUD = new Map(); let audSeq = 1;
  function storeAudio(x, sr, name) {
    const id = 'a' + audSeq++;
    AUD.set(id, { x, sr, name, an: null });
    let total = 0; const ids = Array.from(AUD.keys()).reverse();
    for (const k of ids) { total += AUD.get(k).x.length; if (total > 40e6 && k !== id) AUD.delete(k); }
    return id;
  }
  function makePeaks(x) {
    const nb = 1400, pk = new Float32Array(nb * 2), per = x.length / nb;
    for (let i = 0; i < nb; i++) { let lo = 0, hi = 0; for (let k = Math.floor(i * per); k < Math.floor((i + 1) * per); k++) { if (x[k] < lo) lo = x[k]; if (x[k] > hi) hi = x[k]; } pk[i * 2] = lo; pk[i * 2 + 1] = hi; }
    let mx = 0; for (let i = 0; i < pk.length; i++) mx = Math.max(mx, Math.abs(pk[i]));
    if (mx > 0) for (let i = 0; i < pk.length; i++) pk[i] /= mx;
    return pk;
  }
  let restoreNotes = null, afterAnalysis = null, offAfterEdit = null;
  // mode: undefined = new take (clears undo), 'restore' = notes given (session / project), 'edit' = audio edit (undoable), 'swap' = undo/redo
  async function loadVocal(x, sr, name, restore, mode, audioId) {
    await ensureCtx();
    pause(); S.token++;
    mode = mode || (restore ? 'restore' : 'new');
    S.vocal = { x, sr, name }; S.an = null; S.corr = null; S.hOut = []; S.duckEnv = null;
    if (mode === 'new' || mode === 'restore') { S.notes = []; S.sel.clear(); S.loop = null; }
    S.audioId = audioId || storeAudio(x, sr, name);
    S.bufs = { orig: mkBuf(x), lead: mkBuf(x) };
    S.peaks = makePeaks(x);
    if (mode === 'new' || mode === 'restore') S.play.pos = 0;
    restoreNotes = restore || null; afterAnalysis = mode;
    if (mode === 'new') { S.undo = []; S.redo = []; }
    $('empty').hidden = true;
    busy(mode === 'edit' || mode === 'swap' ? 'Updating the take…' : 'Reading the pitch…', 0);
    const ent = AUD.get(S.audioId), copy = x.slice();
    if (ent && ent.an && ent.range === S.range) worker.postMessage({ type: 'prepare', token: S.token, samples: copy, an: ent.an }, [copy.buffer]);
    else worker.postMessage({ type: 'analyze', token: S.token, samples: copy, sr, opts: RANGES[S.range] || {} }, [copy.buffer]);
    if (mode !== 'restore') saveVocal();
    renderNotePanel();
  }
  function onAnalysis(an) {
    S.an = an;
    let mx = 0, acc = 0, cnt = 0;
    for (let t = 0; t < an.frames; t++) { if (an.rms[t] > mx) mx = an.rms[t]; if (an.midi[t]) { acc += 20 * Math.log10(an.rms[t] + 1e-9); cnt++; } }
    S.rmsMax = mx || 1;
    S.autoGain = cnt ? D.clamp(-20 - acc / cnt, -12, 30) : 0;
    const ent = AUD.get(S.audioId); if (ent) { ent.an = an; ent.range = S.range; }
    const mode = afterAnalysis || 'new';
    if (restoreNotes) { S.notes = restoreNotes.filter(n => n.e <= an.frames && n.s < n.e); S.nid = S.notes.reduce((a, n) => Math.max(a, n.id + 1), S.nid || 1); if (mode === 'edit') { const had = new Set(S.notes.map(n => n.id)); fillGaps(); if (offAfterEdit) { const [a, b] = offAfterEdit; S.notes.forEach(n => { if (!had.has(n.id) && n.s >= a - 2 && n.e <= b + 2) { n.off = true; n.edited = true; } }); } } offAfterEdit = null; if (mode === 'restore') detectKey(true); }
    else { detectKey(false); S.notes = []; resegment(); }
    restoreNotes = null; afterAnalysis = null;
    // rap or singing? share of voiced time that sits in short, gliding (spoken) notes
    let spoken = 0, all = 0;
    for (const n of S.notes) { const d = n.e - n.s; all += d; spoken += d * (1 - D.noteSinging(an, n)); }
    S.rapness = all ? spoken / all : 0;
    let rapMsg = '';
    if (mode === 'new' && S.rapness > 0.55 && (S.style === 'pop' || !findPreset(S.style))) { applyPreset('raptune', 'all', true); rapMsg = ' · sounds like rap: bars kept natural, sung notes tuned (preset "Rap + tuned melodies")'; }
    busy(null);
    syncAll(); applyMix(); updateLevelCurve();
    if (mode === 'new' || mode === 'restore') editor.fit(); else editor.draw();
    requestRender(true); renderNotePanel(); renderMixer(); showTime();
    if (mode === 'edit') { commit(); return; }
    if (mode === 'swap') { S.last = snapshot(); saveState(); return; }
    S.last = snapshot();
    const voiced = cnt * an.hop / an.sr;
    status(cnt ? S.notes.length + ' notes found · key ' + keyName() + ' · ' + fmtTime(S.vocal.x.length / S.vocal.sr) + (S.autoGain > 1 ? ' · level raised ' + S.autoGain.toFixed(0) + ' dB' : '')
      : 'No sung pitch found in this file — is it a vocal?');
    if (rapMsg) status($('status').textContent + rapMsg);
    if (voiced < 0.3 && cnt) status('Very little sung pitch found — tuning works on a solo voice, not a full mix.');
  }
  const keyName = () => S.tune.custom ? 'custom' : D.NOTE_NAMES[S.tune.key] + ' ' + D.SCALES[S.tune.scale].name.toLowerCase();
  function detectKey(keepCurrent) {
    if (!S.an) return;
    const vk = D.keysFromChroma(D.chromaFromNotes(D.segmentNotes(S.an.midi)));
    const score = {};
    for (const k of vk) score[k.key + k.scale] = k.score;
    if (S.beat && S.beat.keys) for (const k of S.beat.keys) score[k.key + k.scale] = (score[k.key + k.scale] || 0) + k.score * 1.2;
    const all = vk.map(k => ({ key: k.key, scale: k.scale, score: score[k.key + k.scale] })).sort((a, b) => b.score - a.score);
    S.keyCands = all.slice(0, 4);
    if (!keepCurrent && all.length) { S.tune.key = all[0].key; S.tune.scale = all[0].scale; S.tune.custom = null; }
  }
  async function loadBeatFile(file) {
    try {
      busy('Decoding ' + file.name + '…', 0);
      const { buf, bytes } = await decodeFile(file);
      await setBeat(buf, file.name, bytes);
      saveBeat(bytes, file.name);
    } catch (err) { status('Could not read that beat as audio.'); console.error(err); }
    busy(null);
  }
  async function setBeat(buf, name, bytes) {
    pause();
    busy('Reading the beat (key, tempo)…', 0.5);
    await new Promise(r => setTimeout(r, 30));
    try { readBeat(buf, name, bytes); } finally { busy(null); }
  }
  function readBeat(buf, name, bytes) {
    const mono = toMono(buf);
    const head = mono.subarray(0, Math.min(mono.length, buf.sampleRate * 90));
    S.beat = { buffer: buf, name, bytes, keys: D.keysFromChroma(D.chromaFromAudio(head, buf.sampleRate)).slice(0, 6), bpm: D.detectTempo(head, buf.sampleRate) };
    S.beat.peaks = makePeaks(mono);
    if (S.beat.bpm) S.tempo = S.beat.bpm;
    if (S.an) { detectKey(!!S.undo.length); resegment(); requestRender(); }
    applyMix(); syncAll(); editor.fit(); showTime();
    const k = S.beat.keys[0];
    status('Beat loaded · ' + (S.beat.bpm ? S.beat.bpm + ' BPM · ' : '') + 'sounds like ' + D.NOTE_NAMES[k.key] + ' ' + k.scale);
  }
  function loadDemo() {
    ensureCtx().then(ctx => {
      busy('Singing the demo take…', 0.2);
      setTimeout(() => { const { x } = D.synthVocal(ctx.sampleRate, D.demoNotes(), 7); if (!S.beat) { S.vStart = 0; S.bStart = 0; } loadVocal(x, ctx.sampleRate, 'Demo take'); }, 30);
    });
  }

  // ---------- notes ----------
  const newNote = n => Object.assign({ id: S.nid++, manual: null, off: false, retune: null, vib: null, formant: 0, gain: 0, edited: false }, n);
  // (re)read the notes from the pitch line, leaving alone every note the user has touched
  function resegment(dropEdits) {
    if (!S.an) return;
    const mask = D.tuneMask(S.tune), kept = dropEdits ? [] : S.notes.filter(n => n.edited).sort((a, b) => a.s - b.s);
    const out = []; let at = 0;
    for (const k of kept.concat([{ s: S.an.frames, e: S.an.frames, end: true }])) {
      if (k.s > at) for (const n of D.segmentRange(S.an.midi, at, k.s, mask, S.tune.ref)) out.push(newNote(n));
      if (!k.end) out.push(k);
      at = Math.max(at, k.e);
    }
    S.notes = out;
    const ids = new Set(out.map(n => n.id));
    for (const id of Array.from(S.sel)) if (!ids.has(id)) S.sel.delete(id);
  }
  // keep every current note, read new notes only where there are none (after an audio edit)
  function fillGaps() {
    if (!S.an) return;
    const mask = D.tuneMask(S.tune), kept = S.notes.slice().sort((a, b) => a.s - b.s), out = []; let at = 0;
    for (const k of kept.concat([{ s: S.an.frames, e: S.an.frames, end: true }])) {
      if (k.s > at) for (const n of D.segmentRange(S.an.midi, at, k.s, mask, S.tune.ref)) out.push(newNote(n));
      if (!k.end) out.push(k);
      at = Math.max(at, k.e);
    }
    S.notes = out;
  }
  const selNotes = () => S.notes.filter(n => S.sel.has(n.id));
  function splitNote(n, f) {
    if (f - n.s < 3 || n.e - f < 3) { status('Too close to the edge of the note to split.'); return; }
    const i = S.notes.indexOf(n), b = newNote(Object.assign({}, n, { id: undefined, s: f }));
    b.id = S.nid++; n.e = f;
    for (const q of [n, b]) { q.center = D.noteCenter(S.an.midi, q.s, q.e); q.manual = null; q.edited = true; }
    S.notes.splice(i + 1, 0, b);
    S.sel.clear(); S.sel.add(b.id);
    requestRender(); commit(); renderNotePanel(); status('Split. Drag either half to its own pitch.');
  }
  function splitAtPlayhead() {
    if (!S.an) return;
    const f = Math.round((S.play.pos - S.vStart) * S.an.sr / S.an.hop), n = S.notes.find(q => f > q.s && f < q.e);
    if (n) splitNote(n, f); else status('Put the playhead inside a note first (click in the editor).');
  }
  function mergeSel() {
    const sel = selNotes(); let did = false;
    for (let i = S.notes.length - 2; i >= 0; i--) {
      const a = S.notes[i], b = S.notes[i + 1];
      if (S.sel.has(a.id) && S.sel.has(b.id) && a.e === b.s) {
        a.e = b.e; a.center = D.noteCenter(S.an.midi, a.s, a.e); a.edited = true;
        S.notes.splice(i + 1, 1); S.sel.delete(b.id); did = true;
      }
    }
    if (did) { requestRender(); commit(); renderNotePanel(); }
    else status(sel.length < 2 ? 'Select two or more touching notes to merge (shift-click or drag a box).' : 'Those notes do not touch — only joined notes can merge.');
  }
  function editSel(fn, label) {
    const sel = selNotes(); if (!sel.length) return;
    sel.forEach(n => { fn(n); n.edited = true; });
    requestRender(); commit(); renderNotePanel(); if (label) status(label);
  }
  function resetSel() {
    const sel = selNotes(); if (!sel.length) return;
    sel.forEach(n => { n.manual = null; n.off = false; n.retune = null; n.vib = null; n.formant = 0; n.gain = 0; n.edited = false; });
    resegment(); requestRender(); commit(); renderNotePanel(); status('Back to automatic.');
  }
  function nudgeSel(steps, mode) {
    if (!S.corr) return;
    const mask = D.tuneMask(S.tune), off = (S.tune.ref || 0) / 100;
    S.notes.forEach((n, i) => {
      if (!S.sel.has(n.id)) return;
      const t = S.corr.targets[i];
      n.manual = mode === 'cents' ? Math.round((t + steps * 0.1) * 100) / 100 : mode === 'oct' ? t + 12 * steps : D.shiftDegrees(t - off, steps, mask) + off;
      n.edited = true; n.off = false;
    });
    requestRender(); commit(); renderNotePanel();
  }

  // ---------- render pipeline ----------
  function computeAll() {
    if (!S.an) return;
    S.corr = D.computeCorrection(S.an, S.notes, S.tune);
    S.carriers = carrierCurves();
    S.hOut = []; S.hCurves = {};
    for (const v of S.voices) if (v.on) { const h = D.harmonyCurves(S.an, S.notes, S.tune, S.corr, v); S.hCurves[v.id] = h; S.hOut.push({ id: v.id, out: h.out }); }
  }
  /* vocoder carriers: one pitch curve (Hz per analysis frame) per synth voice.
     melody = the tuned line itself; triad = a chord built on each note from the scale (1-3-5);
     power = note, fifth and octave below; drone = the key's root and fifth, never moving. */
  function carrierCurves() {
    const v = S.mix.vocoder; if (!v || !v.on || !S.an || !S.corr) return null;
    const T = S.an.frames, out = S.corr.out, mask = D.tuneMask(S.tune), tr = S.tune.transpose || 0, sh = 12 * (v.oct || 0);
    const tgt = new Float32Array(T), mel = new Float32Array(T);
    S.notes.forEach((n, i) => { for (let t = n.s; t < n.e && t < T; t++) tgt[t] = S.corr.targets[i] + tr; });
    let lastT = 0, lastM = 0;
    for (let t = 0; t < T; t++) { if (tgt[t]) lastT = tgt[t]; else tgt[t] = lastT; if (out[t]) lastM = out[t]; else mel[t] = lastM; if (out[t]) mel[t] = out[t]; }
    const first = tgt.find(x => x) || 57, firstM = mel.find(x => x) || first;
    for (let t = 0; t < T && !tgt[t]; t++) tgt[t] = first;
    for (let t = 0; t < T && !mel[t]; t++) mel[t] = firstM;
    const root = 48 + S.tune.key;
    const voices = v.carrier === 'triad' ? [m => m, m => D.shiftDegrees(m, 2, mask), m => D.shiftDegrees(m, 4, mask)]
      : v.carrier === 'power' ? [m => m, m => m + 7, m => m - 12]
      : v.carrier === 'drone' ? [() => root, () => root + 7, () => root - 12] : [null];
    return voices.map(f => { const c = new Float32Array(T); for (let t = 0; t < T; t++) c[t] = D.midiToHz((f ? f(tgt[t]) : mel[t]) + sh); return c; });
  }
  let renderTimer = 0, renderPending = false;
  function requestRender(now) {
    if (!S.an) return;
    computeAll(); editor.draw();
    clearTimeout(renderTimer); renderPending = true;
    renderTimer = setTimeout(doRender, now ? 0 : 110);
  }
  function doRender() {
    renderPending = false;
    if (!S.an) return;
    if (S.rendering) { S.renderDirty = true; return; }
    S.rendering = true;
    const voices = [{ id: 'lead', st: S.corr.st, fo: S.corr.fo, gain: S.corr.gain }];
    for (const v of S.voices) if (v.on) { const h = S.hCurves[v.id]; voices.push({ id: v.id, st: h.st, fo: h.fo, gain: h.gain }); }
    for (const id of Object.keys(S.bufs)) if (id !== 'orig' && !voices.some(v => v.id === id)) delete S.bufs[id];
    for (const v of voices) if (!S.bufs[v.id]) S.bufs[v.id] = mkBuf(S.vocal.x);
    $('status').classList.add('work');
    worker.postMessage({ type: 'render', token: S.token, seq: ++S.seq, voices });
  }
  function onRendered(m) {
    const buf = S.bufs[m.id];
    let changed = false;
    if (buf) { const ch = buf.getChannelData(0); for (const p of m.patches) { ch.set(p.data, p.start); changed = true; } }
    if (m.last) {
      S.rendering = false; $('status').classList.remove('work');
      if (S.renderDirty) { S.renderDirty = false; doRender(); }
    }
    if (changed && S.play.playing && !rec) play(currentPos());
  }
  const renderIdle = () => new Promise(res => { const chk = () => (S.rendering || S.renderDirty || renderPending) ? setTimeout(chk, 50) : res(); chk(); });

  // ---------- undo ----------
  const snapshot = () => JSON.stringify({ tune: S.tune, notes: S.notes, voices: S.voices, mix: S.mix, vStart: S.vStart, bStart: S.bStart, style: S.style, tempo: S.tempo, audioId: S.audioId, range: S.range });
  function commit() {
    const s = snapshot();
    if (s === S.last) return;
    if (S.last) { S.undo.push(S.last); if (S.undo.length > 120) S.undo.shift(); }
    S.redo = []; S.last = s; saveState();
  }
  function restore(json) {
    const o = JSON.parse(json);
    S.tune = o.tune; S.voices = o.voices; S.mix = o.mix; S.vStart = o.vStart; S.bStart = o.bStart; S.style = o.style;
    if (o.tempo) S.tempo = o.tempo;
    const ids = new Set(o.notes.map(n => n.id));
    for (const id of Array.from(S.sel)) if (!ids.has(id)) S.sel.delete(id);
    S.last = json;
    if (o.audioId && o.audioId !== S.audioId && AUD.has(o.audioId)) {
      // the audio itself changed (an edit or a punch-in): bring that version back, with its notes
      const a = AUD.get(o.audioId);
      S.notes = o.notes;
      syncAll(); renderStack(); renderPresets(); applyMix();
      loadVocal(a.x, a.sr, a.name, o.notes, 'swap', o.audioId);
      return;
    }
    S.notes = o.notes;
    syncAll(); renderStack(); renderPresets(); renderNotePanel(); applyMix(); updateLevelCurve(); requestRender(); saveState();
  }
  function undo() { if (!S.undo.length) return; S.redo.push(S.last); restore(S.undo.pop()); status('Undo'); }
  function redo() { if (!S.redo.length) return; S.undo.push(S.last); restore(S.redo.pop()); status('Redo'); }

  // ---------- panels ----------
  const syncers = [];
  function syncAll() {
    for (const f of syncers) f();
    $('selKey').value = S.tune.key; $('selScale').value = S.tune.custom ? 'custom' : S.tune.scale;
    const pr = findPreset(S.style); $('prName').textContent = pr ? pr.name : S.style === 'dice' ? '🎲 Rolled' : 'Custom';
    $('btnAB').classList.toggle('on', S.bypass); $('btnLoop').classList.toggle('on', S.loopOn);
    $('btnMetro').classList.toggle('on', S.metro); $('btnSnap').classList.toggle('on', S.snap);
    if (document.activeElement !== $('tempo')) $('tempo').value = Math.round(S.tempo * 10) / 10;
    drawKeys(); drawEq();
  }
  function changed(kind) {
    if (kind === 'tune' || kind === 'scale') pushLiveParams();
    if (kind === 'tune' || kind === 'voice' || kind === 'note') requestRender();
    else if (kind === 'scale') { resegment(); requestRender(); renderNotePanel(); }
    else if (kind === 'mix') applyMix();
    else if (kind === 'level') { applyMix(); updateLevelCurve(); }
    else if (kind === 'live') { liveGains(); if (!$('mixer').hidden) renderMixer(); }
    else if (kind === 'duck') { applyMix(); updateLevelCurve(); }
    else if (kind === 'voc') { applyMix(); computeAll(); if (S.play.playing && !rec) play(currentPos()); }
    else if (kind === 'tgate') { if (S.play.playing && !rec) scheduleAuto(S.ctx, S.chain, S.ctx.currentTime + 0.03, currentPos() + 0.03 - S.vStart); }
    else if (kind === 'offset') { editor.draw(); showTime(); if (S.play.playing) play(currentPos()); }
  }
  function slider(host, o) {
    const row = el('label', 'ctl'); if (o.tip) row.title = o.tip;
    const name = el('span', 'n', o.label), inp = el('input'), val = el('span', 'v');
    inp.type = 'range'; inp.min = o.min; inp.max = o.max; inp.step = o.step || 1;
    const show = () => { val.textContent = o.fmt ? o.fmt(+inp.value) : inp.value; };
    const sync = () => { inp.value = o.get(); show(); };
    inp.addEventListener('input', () => { o.set(+inp.value); show(); changed(o.kind); });
    inp.addEventListener('change', commit);
    row.addEventListener('dblclick', e => { if (o.def == null) return; e.preventDefault(); o.set(o.def); sync(); changed(o.kind); commit(); });
    row.append(name, inp, val); host.append(row);
    if (!o.temp) syncers.push(sync);
    sync(); return row;
  }
  function section(host, title, toggle, rs) {
    const sec = el('div', 'sec'), h = el('h3'), t = el('span', null, title);
    h.append(t);
    rs = rs || (toggle && toggle.g ? { g: toggle.g } : null);
    if (rs) {
      const r = el('button', 'rst', '↺'); r.type = 'button';
      r.title = 'Reset ' + title.split(' —')[0].toLowerCase() + ' — back to ' + (findPreset(S.style) ? 'the preset' : 'the default');
      r.addEventListener('click', e => { e.preventDefault(); resetPart(rs, title.split(' —')[0]); });
      h.append(r);
    }
    if (toggle) {
      const cb = el('input', 'tog'); cb.type = 'checkbox';
      const sync = () => { cb.checked = toggle.get(); sec.classList.toggle('off', !cb.checked); };
      cb.addEventListener('change', () => { toggle.set(cb.checked); sec.classList.toggle('off', !cb.checked); changed(toggle.kind); commit(); });
      syncers.push(sync); sync(); h.append(cb);
    }
    sec.append(h); host.append(sec);
    return sec;
  }
  const pct = v => Math.round(v * 100) + '%', dB = v => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB', hz = v => v >= 1000 ? (v / 1000).toFixed(1) + ' kHz' : Math.round(v) + ' Hz';
  const stf = v => (v > 0 ? '+' : '') + (Math.round(v * 10) / 10) + ' st';
  const T = (k, kind) => ({ get: () => S.tune[k], set: v => { S.tune[k] = v; }, kind: kind || 'tune' });
  const M = (g, k, kind) => ({ get: () => S.mix[g][k], set: v => { S.mix[g][k] = v; }, kind: kind || 'mix' });
  const MT = (g, kind) => ({ g, get: () => S.mix[g].on, set: v => { S.mix[g].on = v; }, kind: kind || (g === 'delay' || g === 'reverb' ? 'duck' : 'mix') });

  // ---------- reset ----------
  // what "reset" goes back to: the active preset's value if there is one, else the plain default
  function baseline() {
    const p = findPreset(S.style) || findPreset('pop');
    return PR.build(p, { tune: S.tune, mix: S.mix, voices: S.voices }, D.defaultTune, Mix.defaults, 'all');
  }
  function refreshAll() {
    syncAll(); renderStack(); renderPresets(); renderNotePanel(); applyMix(); updateLevelCurve(); requestRender(); commit(); pushLiveParams();
    if (S.play.playing && !rec) play(currentPos());
  }
  // rs: {g: mix group} | {t: [tune keys]} | {scale: true} | {levels: true}
  function resetPart(rs, label) {
    const b = baseline();
    if (rs.g) S.mix[rs.g] = clone(b.mix[rs.g]);
    if (rs.t) for (const k of rs.t) S.tune[k] = b.tune[k];
    if (rs.scale) S.tune.custom = null;
    if (rs.levels) { const d = Mix.defaults(); for (const k of ['vocal', 'lead', 'beat', 'master', 'input']) S.mix[k] = d[k]; S.voices.forEach(v => { v.mute = false; v.solo = false; }); }
    refreshAll();
    status('Reset ' + label.toLowerCase() + '.');
  }
  function resetAll(kind) {
    if (kind === 'sound') {
      const id = findPreset(S.style) ? S.style : 'pop';
      applyPreset(id); status('Sound back to ' + findPreset(id).name + ' (tuning, mix and stack). Your note edits are kept.');
    } else if (kind === 'notes') {
      if (!S.an) { status('No notes yet.'); return; }
      S.sel.clear(); resegment(true); refreshAll(); status('All note edits cleared — every note is automatic again.');
    } else if (kind === 'everything') {
      const keep = { key: S.tune.key, scale: S.tune.scale, ref: 0 };
      S.mix = Mix.defaults(); S.tune = Object.assign(D.defaultTune(), keep); S.voices = [];
      S.loop = null; S.loopOn = false; S.bypass = false; S.sel.clear();
      if (S.an) resegment(true);
      applyPreset('pop', 'all', true);
      refreshAll(); status('Everything reset to a clean start (Pop polish). Your take and beat are still here — Ctrl+Z undoes this.');
    }
  }

  let keyBtns = [];
  function buildTune() {
    const host = $('tab-tune');
    let s = section(host, 'Scale notes', null, { scale: true });
    const keys = el('div', 'keys');
    keyBtns = D.NOTE_NAMES.map((nm, pc) => {
      const b = el('button', [1, 3, 6, 8, 10].includes(pc) ? 'blk' : '', nm);
      b.title = 'Allow or forbid ' + nm + '. Forbidden notes are pulled to the nearest allowed one.';
      b.addEventListener('click', () => {
        const m = D.tuneMask(S.tune); m[pc] = !m[pc];
        if (!m.some(Boolean)) return;
        S.tune.custom = m; syncAll(); changed('scale'); commit();
      });
      keys.append(b); return b;
    });
    s.append(keys);
    const cands = el('div', 'rowb'); cands.id = 'keyCands'; s.append(cands);

    s = section(host, 'Correction', null, { t: ['retune', 'humanize', 'amount', 'flex', 'glide', 'speech', 'tracking'] });
    slider(s, Object.assign({ label: 'Retune speed', min: 0, max: 400, step: 1, def: 25, fmt: v => v === 0 ? 'hard' : v + ' ms',
      tip: 'How fast the pitch is pulled to the note. 0 = instant, the hard-tune sound. 20-60 = modern pop. 100+ = natural.' }, T('retune')));
    slider(s, Object.assign({ label: 'Humanize', min: 0, max: 1, step: 0.01, def: 0.35, fmt: pct,
      tip: 'Relaxes the pull on the held part of long notes so they do not go flat and lifeless. Short notes stay tight.' }, T('humanize')));
    slider(s, Object.assign({ label: 'Amount', min: 0, max: 1, step: 0.01, def: 1, fmt: pct,
      tip: 'How much of the correction is applied. 0% is the untouched take.' }, T('amount')));
    slider(s, Object.assign({ label: 'Flex', min: 0, max: 1, step: 0.01, def: 0, fmt: pct,
      tip: 'Leaves big bends, slides and scoops alone and only tunes what is already near a note.' }, T('flex')));
    slider(s, Object.assign({ label: 'Note glide', min: 0, max: 250, step: 1, def: 0, fmt: v => v + ' ms',
      tip: 'Slide time between two joined notes. 0 = stepped, the classic effect.' }, T('glide')));
    slider(s, Object.assign({ label: 'Rap protect', min: 0, max: 1, step: 0.01, def: 0.6, fmt: pct,
      tip: 'Leaves spoken, sliding syllables (rap, speech, talky lines) at their own pitch and tunes only held, sung notes. 0% tunes everything — the robot-rap effect.' }, T('speech')));
    slider(s, Object.assign({ label: 'Tracking', min: 0, max: 1, step: 0.01, def: 0.5, fmt: v => v < 0.34 ? 'strict' : v > 0.66 ? 'relaxed' : 'normal',
      tip: 'How noisy, breathy or bleedy a sound may be and still get tuned. Strict for vocals pulled out of a song with a vocal remover; relaxed for clean, close takes.' }, T('tracking')));
    {
      const row = el('label', 'ctl'), sel = el('select');
      [['auto', 'Auto'], ['high', 'High (soprano / female)'], ['mid', 'Mid (alto / tenor)'], ['low', 'Low (baritone / low male)'], ['bass', 'Very low (bass)']].forEach(([k, l]) => sel.append(new Option(l, k)));
      row.title = 'Like Auto-Tune\'s input type: where to look for the pitch. Pick your range if the line jumps an octave in places.';
      sel.addEventListener('change', () => {
        S.range = sel.value;
        if (S.vocal && S.an) { const kept = S.notes.filter(n => n.edited).map(n => Object.assign({}, n)); loadVocal(S.vocal.x, S.vocal.sr, S.vocal.name, kept, 'edit', S.audioId); status('Re-reading the pitch in the ' + sel.options[sel.selectedIndex].text.toLowerCase() + ' range…'); }
      });
      syncers.push(() => { sel.value = S.range || 'auto'; });
      row.append(el('span', 'n', 'Voice range'), sel, el('span', 'v', '')); s.append(row);
    }

    s = section(host, 'Vibrato', null, { t: ['vibrato', 'vibDepth', 'vibRate', 'vibDelay'] });
    slider(s, Object.assign({ label: 'Natural', min: 0, max: 2, step: 0.01, def: 1, fmt: pct,
      tip: 'The singer\'s own vibrato: 0% irons it flat, 100% leaves it, 200% doubles it.' }, T('vibrato')));
    slider(s, Object.assign({ label: 'Add depth', min: 0, max: 100, step: 1, def: 0, fmt: v => v + ' c',
      tip: 'Adds a made vibrato to held notes (cents).' }, T('vibDepth')));
    slider(s, Object.assign({ label: 'Add rate', min: 3, max: 8, step: 0.1, def: 5.5, fmt: v => v.toFixed(1) + ' Hz' }, T('vibRate')));
    slider(s, Object.assign({ label: 'Add after', min: 0, max: 1000, step: 10, def: 250, fmt: v => v + ' ms',
      tip: 'How long a note is held before the added vibrato fades in.' }, T('vibDelay')));

    s = section(host, 'Voice', null, { t: ['transpose', 'formant', 'ref'] });
    slider(s, Object.assign({ label: 'Transpose', min: -12, max: 12, step: 1, def: 0, fmt: stf,
      tip: 'Moves the whole vocal up or down in semitones, keeping the voice character.' }, T('transpose')));
    slider(s, Object.assign({ label: 'Formant', min: -6, max: 6, step: 0.1, def: 0, fmt: stf,
      tip: 'Throat size. Down = bigger, darker voice. Up = smaller, brighter. Pitch does not change.' }, T('formant')));
    slider(s, Object.assign({ label: 'Tuning ref', min: -50, max: 50, step: 1, def: 0, fmt: v => (v > 0 ? '+' : '') + v + ' c',
      tip: 'Shifts the whole note grid if the beat is not tuned to A = 440 Hz.' }, T('ref', 'scale')));
  }
  function drawKeys() {
    const mask = D.tuneMask(S.tune);
    keyBtns.forEach((b, pc) => { b.classList.toggle('in', mask[pc]); b.classList.toggle('root', !S.tune.custom && pc === S.tune.key); });
    const host = $('keyCands'); if (!host) return;
    host.textContent = '';
    if (!S.keyCands.length) return;
    host.append(el('span', 'lbl', 'heard'));
    const top = S.keyCands[0].score;
    S.keyCands.forEach(k => {
      const b = el('button', 'pill', D.NOTE_NAMES[k.key] + (k.scale === 'minor' ? 'm' : ''));
      b.title = D.NOTE_NAMES[k.key] + ' ' + k.scale + ' — match ' + Math.round(100 * k.score / top) + '% of the best guess';
      if (!S.tune.custom && k.key === S.tune.key && k.scale === S.tune.scale) b.classList.add('on');
      b.addEventListener('click', () => { S.tune.key = k.key; S.tune.scale = k.scale; S.tune.custom = null; syncAll(); changed('scale'); commit(); });
      host.append(b);
    });
  }

  let eqCanvas = null;
  function pills(host, items, get, set) {
    const row = el('div', 'rowb');
    items.forEach(([k, label, tip]) => {
      const b = el('button', 'pill', label); if (tip) b.title = tip;
      const sync = () => b.classList.toggle('on', get() === k);
      b.addEventListener('click', () => { set(k); syncAll(); applyMix(); commit(); });
      syncers.push(sync); row.append(b);
    });
    host.append(row); return row;
  }
  function buildMix() {
    const host = $('tab-mix');
    let s = section(host, 'Levels', null, { levels: true });
    slider(s, Object.assign({ label: 'Vocal', min: -30, max: 12, step: 0.5, def: 0, fmt: dB }, M('vocal', 'level')));
    slider(s, Object.assign({ label: 'Vocal pan', min: -1, max: 1, step: 0.02, def: 0, fmt: v => Math.abs(v) < 0.01 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100) }, M('vocal', 'pan')));
    slider(s, Object.assign({ label: 'Beat', min: -40, max: 6, step: 0.5, def: -4, fmt: dB }, M('beat', 'level')));
    // vocal against beat: typed in seconds, nudged in 10 ms steps
    {
      const row = el('label', 'ctl'), inp = el('input', 'num'), nud = el('span', 'rowb');
      row.title = 'Slides the vocal against the beat. Positive = the vocal comes in later.';
      inp.type = 'number'; inp.step = '0.01';
      const setOff = v => { if (v >= 0) { S.vStart = v; S.bStart = 0; } else { S.vStart = 0; S.bStart = -v; } };
      const sync = () => { inp.value = (S.vStart - S.bStart).toFixed(3); };
      inp.addEventListener('change', () => { setOff(parseFloat(inp.value) || 0); sync(); changed('offset'); commit(); });
      [['−', -0.01], ['+', 0.01]].forEach(([t, d]) => { const b = el('button', 'btn sm icon', t); b.type = 'button'; b.title = (d > 0 ? 'Later' : 'Earlier') + ' by 10 ms'; b.addEventListener('click', e => { e.preventDefault(); setOff(S.vStart - S.bStart + d); sync(); changed('offset'); commit(); }); nud.append(b); });
      const wrap = el('span', 'rowb'); wrap.append(inp, nud);
      row.append(el('span', 'n', 'Vocal start'), wrap, el('span', 'v', 's')); s.append(row); syncers.push(sync);
    }
    slider(s, Object.assign({ label: 'Input trim', min: -12, max: 12, step: 0.5, def: 0, fmt: dB,
      tip: 'The take is levelled automatically before the chain; this is a manual trim on top.' }, M('input', 'gain')));
    slider(s, Object.assign({ label: 'Master', min: -24, max: 6, step: 0.5, def: 0, fmt: dB }, M('master', 'level')));

    s = section(host, 'Gate — silence between phrases', MT('gate', 'level'));
    slider(s, Object.assign({ label: 'Threshold', min: -70, max: -20, step: 1, def: -48, fmt: v => v + ' dB' }, M('gate', 'thresh', 'level')));
    slider(s, Object.assign({ label: 'Reduce by', min: 6, max: 60, step: 1, def: 30, fmt: v => v + ' dB' }, M('gate', 'range', 'level')));
    s = section(host, 'Level rider — even out phrases', MT('rider', 'level'));
    slider(s, Object.assign({ label: 'Amount', min: 0, max: 1, step: 0.01, def: 0.5, fmt: pct }, M('rider', 'amt', 'level')));

    s = section(host, 'Low cut', MT('hpf'));
    slider(s, Object.assign({ label: 'Frequency', min: 40, max: 250, step: 1, def: 90, fmt: hz }, M('hpf', 'freq')));

    s = section(host, 'De-esser', MT('deess'));
    slider(s, Object.assign({ label: 'Threshold', min: -50, max: -10, step: 1, def: -30, fmt: v => v + ' dB', tip: 'Lower = more s and t taming.' }, M('deess', 'thresh')));
    slider(s, Object.assign({ label: 'Above', min: 3500, max: 9000, step: 50, def: 6200, fmt: hz }, M('deess', 'freq')));
    const gd = el('div', 'gr'); gd.append(Object.assign(el('i'), { id: 'grDe' })); s.append(gd);

    s = section(host, 'EQ', MT('eq'));
    eqCanvas = el('canvas', 'eq'); s.append(eqCanvas);
    slider(s, Object.assign({ label: 'Body', min: -9, max: 9, step: 0.5, def: 0, fmt: dB, tip: 'Low shelf around 180 Hz.' }, M('eq', 'lowG')));
    slider(s, Object.assign({ label: 'Mud', min: -9, max: 6, step: 0.5, def: -2, fmt: dB, tip: 'Cut around 320 Hz to clear boxiness.' }, M('eq', 'mudG')));
    slider(s, Object.assign({ label: 'Presence', min: -6, max: 9, step: 0.5, def: 2, fmt: dB, tip: 'Around 3.8 kHz: pushes the voice forward.' }, M('eq', 'presG')));
    slider(s, Object.assign({ label: 'Presence at', min: 1500, max: 7000, step: 50, def: 3800, fmt: hz }, M('eq', 'presF')));
    slider(s, Object.assign({ label: 'Air', min: -9, max: 9, step: 0.5, def: 3, fmt: dB, tip: 'High shelf from 11 kHz: shine and breath.' }, M('eq', 'airG')));

    s = section(host, 'Compressor', MT('comp'));
    slider(s, Object.assign({ label: 'Threshold', min: -45, max: -5, step: 1, def: -22, fmt: v => v + ' dB' }, M('comp', 'thresh')));
    slider(s, Object.assign({ label: 'Ratio', min: 1.5, max: 12, step: 0.5, def: 3.5, fmt: v => v.toFixed(1) + ' : 1' }, M('comp', 'ratio')));
    slider(s, Object.assign({ label: 'Attack', min: 1, max: 60, step: 1, def: 6, fmt: v => v + ' ms' }, M('comp', 'attack')));
    slider(s, Object.assign({ label: 'Release', min: 30, max: 500, step: 5, def: 140, fmt: v => v + ' ms' }, M('comp', 'release')));
    slider(s, Object.assign({ label: 'Make-up', min: 0, max: 18, step: 0.5, def: 4, fmt: dB }, M('comp', 'makeup')));
    const gc = el('div', 'gr'); gc.title = 'Gain reduction'; gc.append(Object.assign(el('i'), { id: 'grComp' })); s.append(gc);

    s = section(host, 'Saturation', MT('sat'));
    pills(s, [['tape', 'tape', 'Soft and smooth: odd harmonics'], ['tube', 'tube', 'Warm: even harmonics, a little asymmetric'], ['fuzz', 'fuzz', 'Hard clipping: aggressive, blown-out'], ['crush', 'crush', 'Bit-crush: low bit depth grain']], () => S.mix.sat.mode, v => { S.mix.sat.mode = v; });
    slider(s, Object.assign({ label: 'Drive', min: 0, max: 1, step: 0.01, def: 0.25, fmt: pct }, M('sat', 'drive')));

    s = section(host, 'Filter — phone, radio, underwater', MT('filter'));
    pills(s, [['phone', 'phone', 'Band-pass 300 Hz – 3 kHz'], ['radio', 'radio', 'Band-pass 500 Hz – 4.5 kHz'], ['under', 'underwater', 'Low-pass at 700 Hz'], ['tape', 'cassette', '200 Hz – 5.5 kHz']], () => '', v => {
      const f = { phone: [320, 3200, 4], radio: [500, 4500, 3], under: [20, 700, 4], tape: [200, 5500, 1] }[v];
      Object.assign(S.mix.filter, { on: true, lo: f[0], hi: f[1], res: f[2] });
    });
    slider(s, Object.assign({ label: 'Low cut', min: 20, max: 1500, step: 5, def: 20, fmt: v => v <= 20 ? 'off' : hz(v) }, M('filter', 'lo')));
    slider(s, Object.assign({ label: 'High cut', min: 300, max: 20000, step: 50, def: 20000, fmt: v => v >= 20000 ? 'off' : hz(v) }, M('filter', 'hi')));
    slider(s, Object.assign({ label: 'Resonance', min: 0, max: 12, step: 0.5, def: 0, fmt: v => '+' + v + ' dB', tip: 'A peak at both cut-offs: makes the small-speaker sound more nasal.' }, M('filter', 'res')));

    s = section(host, 'Width — micro-shift double', MT('width'));
    s.append(el('p', null, 'Two very short, slowly drifting copies spread left and right: wide without sounding like an echo.'));
    slider(s, Object.assign({ label: 'Amount', min: 0, max: 1, step: 0.01, def: 0.4, fmt: pct }, M('width', 'amt')));

    s = section(host, 'Delay', MT('delay'));
    const row = el('div', 'rowb');
    ['off', '1/4', '1/8', '1/8d', '1/16'].forEach(k => {
      const b = el('button', 'pill', k === 'off' ? 'free' : k);
      b.title = k === 'off' ? 'Delay time in milliseconds' : 'Locked to the project tempo (top bar)';
      const sync = () => b.classList.toggle('on', S.mix.delay.sync === k);
      b.addEventListener('click', () => { S.mix.delay.sync = k; syncAll(); applyMix(); commit(); if (k !== 'off') status('Echo locked to ' + k + ' at ' + Math.round(S.tempo * 10) / 10 + ' BPM.'); });
      syncers.push(sync); row.append(b);
    });
    s.append(row);
    slider(s, Object.assign({ label: 'Time', min: 40, max: 1200, step: 5, def: 340, fmt: v => v + ' ms' }, M('delay', 'time')));
    slider(s, Object.assign({ label: 'Repeats', min: 0, max: 0.85, step: 0.01, def: 0.28, fmt: pct }, M('delay', 'fb')));
    slider(s, Object.assign({ label: 'Tone', min: 600, max: 12000, step: 50, def: 3600, fmt: hz }, M('delay', 'tone')));
    slider(s, Object.assign({ label: 'Level', min: -40, max: 0, step: 0.5, def: -18, fmt: dB }, M('delay', 'level')));
    slider(s, Object.assign({ label: 'Duck', min: 0, max: 1, step: 0.01, def: 0, fmt: v => v ? '−' + Math.round(v * 18) + ' dB' : 'off', tip: 'Turns the echoes down while you sing and back up in the gaps, so the words stay clear.' }, M('delay', 'duck', 'duck')));

    s = section(host, 'Reverb', MT('reverb'));
    const row2 = el('div', 'rowb');
    ['room', 'plate', 'hall'].forEach(k => {
      const b = el('button', 'pill', k);
      const sync = () => b.classList.toggle('on', S.mix.reverb.type === k);
      b.addEventListener('click', () => { S.mix.reverb.type = k; syncAll(); applyMix(); commit(); });
      syncers.push(sync); row2.append(b);
    });
    s.append(row2);
    slider(s, Object.assign({ label: 'Decay', min: 0.3, max: 6, step: 0.1, def: 1.6, fmt: v => v.toFixed(1) + ' s' }, M('reverb', 'decay')));
    slider(s, Object.assign({ label: 'Pre-delay', min: 0, max: 120, step: 1, def: 25, fmt: v => v + ' ms' }, M('reverb', 'pre')));
    slider(s, Object.assign({ label: 'Tone', min: 1500, max: 14000, step: 100, def: 7000, fmt: hz }, M('reverb', 'tone')));
    slider(s, Object.assign({ label: 'Level', min: -40, max: 0, step: 0.5, def: -15, fmt: dB }, M('reverb', 'level')));
    slider(s, Object.assign({ label: 'Duck', min: 0, max: 1, step: 0.01, def: 0, fmt: v => v ? '−' + Math.round(v * 18) + ' dB' : 'off', tip: 'Turns the reverb down while you sing so it blooms in the gaps.' }, M('reverb', 'duck', 'duck')));

    s = section(host, 'Limiter', { get: () => S.mix.master.limit, set: v => { S.mix.master.limit = v; }, kind: 'mix' }, { levels: true });
    s.append(el('p', null, 'Catches peaks on the master so the export does not clip.'));
  }
  function drawEq() {
    if (!eqCanvas || !eqCanvas.clientWidth) return;
    const w = eqCanvas.clientWidth, h = eqCanvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    eqCanvas.width = w * dpr; eqCanvas.height = h * dpr;
    const g = eqCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = 160, fr = new Float32Array(n);
    for (let i = 0; i < n; i++) fr[i] = 30 * Math.pow(20000 / 30, i / (n - 1));
    const resp = Mix.eqCurve(S.mix, fr);
    g.clearRect(0, 0, w, h);
    g.strokeStyle = '#2e2538'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.strokeStyle = '#41e6ff'; g.lineWidth = 1.5; g.beginPath();
    for (let i = 0; i < n; i++) { const x = i / (n - 1) * w, y = h / 2 - D.clamp(resp[i], -18, 18) / 18 * (h / 2 - 3); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
  }

  function renderStack() {
    renderMixer();
    const host = $('tab-stack'); host.textContent = '';
    const s = el('div', 'sec'); s.append(Object.assign(el('h3'), { textContent: 'Add a voice' }));
    s.append(el('p', null, 'Extra voices are made from your take: doubles for width, harmonies that follow the key.'));
    const row = el('div', 'rowb');
    [['Double', ['dblL', 'dblR']], ['3rd above', ['third']], ['3rd below', ['thirdDn']], ['5th above', ['fifth']], ['6th below', ['sixthDn']], ['Octave up', ['octUp']], ['Octave down', ['octDn']], ['Custom', ['custom']]].forEach(([label, kinds]) => {
      const b = el('button', 'pill', '+ ' + label);
      b.addEventListener('click', () => {
        if (S.voices.length + kinds.length > 8) { status('Eight extra voices is the limit.'); return; }
        kinds.forEach(k => S.voices.push(Object.assign({ id: 'v' + S.vid++, on: true, mute: false, solo: false }, V[k])));
        renderStack(); requestRender(); commit();
      });
      row.append(b);
    });
    s.append(row);
    if (S.voices.length) { const c = el('button', 'btn sm', '↺ Remove all voices'); c.addEventListener('click', () => { S.voices = []; renderStack(); requestRender(); commit(); status('Stack cleared.'); }); s.append(c); }
    host.append(s);
    S.voices.forEach(v => {
      const sec = el('div', 'sec voice'), h = el('h3'), nm = el('input'), cb = el('input', 'tog'), x = el('button', 'x', '✕'), right = el('span', 'rowb');
      nm.type = 'text'; nm.value = v.name; nm.addEventListener('change', () => { v.name = nm.value; commit(); });
      cb.type = 'checkbox'; cb.checked = v.on; sec.classList.toggle('off', !v.on);
      cb.addEventListener('change', () => { v.on = cb.checked; sec.classList.toggle('off', !v.on); requestRender(); commit(); });
      x.title = 'Remove this voice';
      x.addEventListener('click', () => { S.voices = S.voices.filter(q => q !== v); renderStack(); requestRender(); commit(); });
      right.append(cb, x); h.append(nm, right); sec.append(h);
      const modes = el('div', 'rowb');
      [['scale', 'follows the key'], ['semi', 'fixed semitones']].forEach(([m, label]) => {
        const b = el('button', 'pill' + (v.mode === m ? ' on' : ''), label);
        b.addEventListener('click', () => { v.mode = m; v.amount = D.clamp(Math.round(v.amount), m === 'scale' ? -7 : -12, m === 'scale' ? 7 : 12); renderStack(); requestRender(); commit(); });
        modes.append(b);
      });
      sec.append(modes);
      const W = (k, kind) => ({ get: () => v[k], set: q => { v[k] = q; }, kind, temp: true });
      slider(sec, Object.assign(v.mode === 'scale'
        ? { label: 'Interval', min: -7, max: 7, step: 1, fmt: q => q === 0 ? 'unison' : (Math.abs(q) + 1) + ['', 'st', 'nd', 'rd', 'th', 'th', 'th', 'th', 'th'][Math.abs(q) + 1] + (q > 0 ? ' above' : ' below'), tip: 'Scale steps from the lead note, so the harmony always stays in key.' }
        : { label: 'Interval', min: -12, max: 12, step: 1, fmt: stf }, W('amount', 'voice')));
      slider(sec, Object.assign({ label: 'Detune', min: -30, max: 30, step: 1, def: 0, fmt: q => (q > 0 ? '+' : '') + q + ' c', tip: 'A few cents off makes a double sound like a second take.' }, W('cents', 'voice')));
      slider(sec, Object.assign({ label: 'Formant', min: -4, max: 4, step: 0.05, def: 0, fmt: stf, tip: 'Gives the voice a slightly different throat so it does not sound like a copy.' }, W('formant', 'voice')));
      slider(sec, Object.assign({ label: 'Level', min: -30, max: 3, step: 0.5, def: -10, fmt: dB }, W('level', 'live')));
      slider(sec, Object.assign({ label: 'Pan', min: -1, max: 1, step: 0.02, def: 0, fmt: q => Math.abs(q) < 0.01 ? 'C' : (q < 0 ? 'L' : 'R') + Math.round(Math.abs(q) * 100) }, W('pan', 'live')));
      slider(sec, Object.assign({ label: 'Late by', min: 0, max: 60, step: 1, def: 10, fmt: q => q + ' ms', tip: 'A little lateness sells it as another performance.' }, W('delay', 'offset')));
      host.append(sec);
    });
  }
  // ---------- preset browser ----------
  let prCat = 'All', prQuery = '', prScope = 'all';
  function renderPresets() {
    const host = $('tab-presets'); if (!host) return;
    const keepFocus = document.activeElement && document.activeElement.classList.contains('psearch');
    host.textContent = '';
    const top = el('div', 'sec');
    const q = el('input', 'psearch'); q.type = 'search'; q.placeholder = 'Search presets: trap, ballad, Weeknd, phone…'; q.value = prQuery;
    q.addEventListener('input', () => { prQuery = q.value; renderPresets(); });
    top.append(q);
    const cats = el('div', 'cats');
    const cl = ['All'].concat(PR.CATS, userPresets.length ? ['Mine'] : []);
    cl.forEach(c => { const b = el('button', 'pill' + (c === prCat ? ' on' : ''), c); b.addEventListener('click', () => { prCat = c; renderPresets(); }); cats.append(b); });
    top.append(cats);
    const sc = el('div', 'scope'); sc.append(el('span', null, 'Apply'));
    [['all', 'everything'], ['tune', 'tuning only'], ['mix', 'mix only'], ['stack', 'stack only']].forEach(([k, label]) => {
      const b = el('button', 'pill' + (prScope === k ? ' on' : ''), label);
      b.title = k === 'all' ? 'Tuning feel + vocal chain + stacked voices' : 'Take only this part of a preset and keep the rest of what you have';
      b.addEventListener('click', () => { prScope = k; renderPresets(); }); sc.append(b);
    });
    top.append(sc);
    host.append(top);
    const ql = prQuery.trim().toLowerCase();
    const list = allPresets().filter(p => (prCat === 'All' || p.cat === prCat) && (!ql || [p.name, p.cat, p.desc, p.ref, p.why].join(' ').toLowerCase().includes(ql)));
    const wrap = el('div', 'plist');
    if (!list.length) wrap.append(el('p', null, 'No preset matches that.'));
    list.forEach(p => {
      const c = el('div', 'pcard' + (S.style === p.id ? ' on' : '')); c.tabIndex = 0;
      const nm = el('div', 'pn'); nm.append(el('span', null, p.name), el('span', 'pc', p.cat)); c.append(nm);
      if (p.ref) c.append(el('div', 'pr', 'think: ' + p.ref));
      c.append(el('div', 'pd', p.desc));
      c.append(el('div', 'ps', PR.summary(p)));
      if (p.why) c.append(el('div', 'pw', 'Why: ' + p.why));
      const go = () => { applyPreset(p.id, prScope); status((prScope === 'all' ? 'Preset: ' : 'Took the ' + (prScope === 'tune' ? 'tuning' : prScope) + ' from ') + p.name + (S.an ? '' : ' — load or record a vocal to hear it.')); };
      c.addEventListener('click', go);
      c.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      if (p.user) {
        const x = el('button', 'x', '✕ delete'); x.title = 'Delete this preset';
        x.addEventListener('click', e => { e.stopPropagation(); userPresets = userPresets.filter(u => u !== p); lsSet(USER_KEY, JSON.stringify(userPresets)); renderPresets(); syncAll(); });
        c.append(x);
      }
      wrap.append(c);
    });
    host.append(wrap);
    const mine = el('div', 'sec'); mine.append(Object.assign(el('h3'), { textContent: 'Your presets' }));
    const row = el('div', 'rowb');
    const nm = el('input', 'psearch'); nm.placeholder = 'Name for the current sound'; nm.style.flex = '1';
    const sv = el('button', 'btn sm', 'Save'); sv.title = 'Save the current tuning, chain and stack as a preset (kept in this browser)';
    sv.addEventListener('click', () => { saveUserPreset(nm.value.trim() || 'My preset ' + (userPresets.length + 1)); });
    nm.addEventListener('keydown', e => { if (e.key === 'Enter') sv.click(); });
    row.append(nm, sv); mine.append(row);
    const row2 = el('div', 'rowb');
    const ex = el('button', 'btn sm', 'Export…'); ex.title = 'Download your presets as a file, to back them up or share';
    ex.addEventListener('click', () => { if (!userPresets.length) { status('No saved presets yet.'); return; } downloadBlob(new Blob([JSON.stringify(userPresets, null, 1)], { type: 'application/json' }), 'machine-studio-presets.json'); });
    const im = el('button', 'btn sm', 'Import…'); im.title = 'Load presets from a file';
    im.addEventListener('click', () => {
      const f = el('input'); f.type = 'file'; f.accept = '.json,application/json';
      f.addEventListener('change', async () => {
        try {
          const arr = JSON.parse(await f.files[0].text()); let n = 0;
          for (const p of Array.isArray(arr) ? arr : [arr]) if (p && p.tune && p.mix) { p.id = 'u' + Date.now().toString(36) + n; p.user = true; p.cat = 'Mine'; userPresets.push(p); n++; }
          lsSet(USER_KEY, JSON.stringify(userPresets)); renderPresets(); status('Imported ' + n + ' preset' + (n === 1 ? '' : 's') + '.');
        } catch (_) { status('That file is not a preset file.'); }
      });
      f.click();
    });
    row2.append(ex, im); mine.append(row2);
    host.append(mine);
    if (keepFocus) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }
  function stepPreset(d) {
    const L = allPresets(); let i = L.findIndex(p => p.id === S.style);
    i = ((i < 0 ? (d > 0 ? -1 : 0) : i) + d + L.length) % L.length;
    applyPreset(L[i].id); status('Preset: ' + L[i].name + '  (' + L[i].cat + ')');
  }

  // ---------- lab: the experimental stuff ----------
  const rnd = (a, b) => a + Math.random() * (b - a), pick = a => a[Math.floor(Math.random() * a.length)];
  function buildLab() {
    const host = $('tab-lab');
    let s = el('div', 'sec'); s.append(Object.assign(el('h3'), { textContent: 'Dice' }));
    s.append(el('p', null, 'Rolls a new sound: echo, space, colour, filter, width, gate, sometimes a vocoder or a stack. Keep rolling; undo goes back.'));
    const db = el('button', 'btn dice', '🎲 Roll a sound'); db.addEventListener('click', dice); s.append(db); host.append(s);

    const V = (k, kind) => ({ get: () => S.mix.vocoder[k], set: v => { S.mix.vocoder[k] = v; }, kind: kind || 'mix' });
    s = section(host, 'Vocoder / talkbox', { g: 'vocoder', get: () => S.mix.vocoder.on, set: v => { S.mix.vocoder.on = v; }, kind: 'voc' });
    s.append(el('p', null, 'Your words played by a synth. Melody follows your tuned line (talkbox); triad turns every note into a chord (the "Hide and Seek" choir); power and drone go darker.'));
    labPills(s, [['melody', 'melody'], ['triad', 'triad'], ['power', 'power'], ['drone', 'drone']], () => S.mix.vocoder.carrier, v => { S.mix.vocoder.carrier = v; }, 'voc');
    labPills(s, [['sawtooth', 'saw'], ['square', 'square'], ['triangle', 'soft']], () => S.mix.vocoder.wave, v => { S.mix.vocoder.wave = v; }, 'voc');
    slider(s, Object.assign({ label: 'Octave', min: -2, max: 1, step: 1, def: 0, fmt: v => (v > 0 ? '+' : '') + v }, V('oct', 'voc')));
    slider(s, Object.assign({ label: 'Synth', min: -24, max: 12, step: 0.5, def: 0, fmt: dB }, V('level')));
    slider(s, Object.assign({ label: 'Real voice', min: -60, max: 0, step: 1, def: -60, fmt: v => v <= -60 ? 'off' : dB(v), tip: 'Blend your own voice back under the vocoder.' }, V('dry')));
    slider(s, Object.assign({ label: 'Consonants', min: -40, max: 0, step: 1, def: -10, fmt: v => v <= -40 ? 'off' : dB(v), tip: 'Your s, t and k on top so the words stay clear.' }, V('sib')));

    s = section(host, 'Rhythm gate — stutter chop', { g: 'tgate', get: () => S.mix.tgate.on, set: v => { S.mix.tgate.on = v; }, kind: 'tgate' });
    s.append(el('p', null, 'Chops the vocal in time with the tempo. Lit steps play, dark steps cut — the echo and reverb keep ringing through the gaps.'));
    const grid = el('div', 'steps');
    for (let i = 0; i < 16; i++) {
      const b = el('button'); b.title = 'Step ' + (i + 1);
      const sync = () => b.classList.toggle('on', !!S.mix.tgate.steps[i]);
      b.addEventListener('click', () => { S.mix.tgate.steps[i] = S.mix.tgate.steps[i] ? 0 : 1; sync(); changed('tgate'); commit(); });
      syncers.push(sync); grid.append(b);
    }
    s.append(grid);
    const PAT = { trance: [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0], offbeat: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0], stutter: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1], dotted: [1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 1, 0] };
    labPills(s, [['trance', 'trance'], ['offbeat', 'off-beat'], ['stutter', 'stutter'], ['dotted', 'dotted'], ['random', 'random']], () => '', v => { S.mix.tgate.steps = v === 'random' ? Array.from({ length: 16 }, (_, i) => i % 4 === 0 || Math.random() < 0.55 ? 1 : 0) : PAT[v].slice(); S.mix.tgate.on = true; }, 'tgate');
    labPills(s, [['1/8', '1/8'], ['1/16', '1/16'], ['1/32', '1/32']], () => S.mix.tgate.rate, v => { S.mix.tgate.rate = v; }, 'tgate');
    slider(s, Object.assign({ label: 'Depth', min: 0, max: 1, step: 0.01, def: 1, fmt: pct }, M('tgate', 'depth', 'tgate')));
    slider(s, Object.assign({ label: 'Edge', min: 1, max: 40, step: 1, def: 4, fmt: v => v + ' ms', tip: 'Short = hard chop, long = pulsing.' }, M('tgate', 'smooth', 'tgate')));

    s = section(host, 'Wobble', null, { t: ['fmDepth', 'fmRate', 'vibDepth', 'vibRate'] });
    s.append(el('p', null, 'Throat that breathes in and out, pitch that warbles. Slow and deep gets alien.'));
    slider(s, Object.assign({ label: 'Throat', min: 0, max: 4, step: 0.1, def: 0, fmt: v => v ? '±' + v.toFixed(1) + ' st' : 'off' }, T('fmDepth')));
    slider(s, Object.assign({ label: 'Throat rate', min: 0.05, max: 8, step: 0.05, def: 0.5, fmt: v => v.toFixed(2) + ' Hz' }, T('fmRate')));
    slider(s, Object.assign({ label: 'Warble', min: 0, max: 100, step: 1, def: 0, fmt: v => v ? v + ' c' : 'off', tip: 'Made vibrato on every held note.' }, T('vibDepth')));
    slider(s, Object.assign({ label: 'Warble rate', min: 3, max: 8, step: 0.1, def: 5.5, fmt: v => v.toFixed(1) + ' Hz' }, T('vibRate')));

    s = el('div', 'sec'); s.append(Object.assign(el('h3'), { textContent: 'Melody mutator' })); host.append(s);
    s.append(el('p', null, 'Rewrites what you sang. Works on the selected notes, or all of them. Undo to get back.'));
    const mrow = el('div', 'rowb'), msel = el('select');
    Object.keys(D.SCALES).filter(k => k !== 'chromatic').forEach(k => msel.append(new Option(D.SCALES[k].name, k)));
    const mb = el('button', 'btn sm', 'Re-sing in this mode'); mb.title = 'Every note keeps its place in the scale but moves into the new mode: a minor song sung in major, dorian, phrygian…';
    mb.addEventListener('click', () => melodyOp('mode', msel.value)); mrow.append(msel, mb); s.append(mrow);
    const g = el('div', 'labgrid');
    [['invert', 'Flip upside down', 'Mirror the melody around the key note'], ['retro', 'Backwards melody', 'Same rhythm, the pitches in reverse order'],
      ['mutate', 'Mutate 30%', 'Nudges a random third of the notes by a step or two'], ['octave', 'Octave jumps', 'Throws random notes up or down an octave'],
      ['up', 'Up a scale step', 'Diatonic transpose: stays in key'], ['down', 'Down a scale step', 'Diatonic transpose: stays in key'],
      ['mono', 'One-note robot', 'Every note on the key note: chant / drone rap'], ['reset', 'Back to what I sang', 'Clears the pitch rewrites']].forEach(([k, label, tip]) => {
      const b = el('button', 'btn sm', label); b.title = tip; b.addEventListener('click', () => melodyOp(k)); g.append(b);
    });
    s.append(g);

    s = el('div', 'sec'); s.append(Object.assign(el('h3'), { textContent: 'Range FX' })); host.append(s);
    s.append(el('p', null, 'Drag a range on the time ruler first. These change the audio of the take (undoable).'));
    const g2 = el('div', 'labgrid');
    [['reverse', 'Reverse'], ['tapestop', 'Tape stop'], ['stutter', 'Stutter 1/16'], ['swell', 'Reverse-reverb swell']].forEach(([k, label]) => {
      const b = el('button', 'btn sm', label); b.addEventListener('click', () => audioEdit(k)); g2.append(b);
    });
    s.append(g2);
  }
  function labPills(host, items, get, set, kind) {
    const row = el('div', 'rowb');
    items.forEach(([k, label]) => {
      const b = el('button', 'pill', label);
      const sync = () => b.classList.toggle('on', get() === k);
      b.addEventListener('click', () => { set(k); syncAll(); changed(kind); commit(); });
      syncers.push(sync); row.append(b);
    });
    host.append(row);
  }
  function melodyOp(kind, arg) {
    if (!S.corr || !S.notes.length) { status('Load a vocal first.'); return; }
    const all = kind === 'mode', sel = !all && S.sel.size ? S.notes.filter(n => S.sel.has(n.id)) : S.notes.slice();
    const idx = new Map(S.notes.map((n, i) => [n, i])), mask = D.tuneMask(S.tune), off = (S.tune.ref || 0) / 100, key = S.tune.key;
    const T0 = n => S.corr.targets[idx.get(n)] - off;           // grid pitch, without the tuning-ref offset
    const tg = sel.map(T0), med = tg.slice().sort((a, b) => a - b)[tg.length >> 1] || 60;
    const axis = Math.round((med - key) / 12) * 12 + key;          // the key note nearest the middle of the melody
    const set = (n, m) => { n.manual = m + off; n.edited = true; n.off = false; };
    let msg = '';
    if (kind === 'mode') {
      if (S.tune.custom) { status('Mode swap works from a named scale, not a custom one.'); return; }
      const from = D.SCALES[S.tune.scale].steps, to = D.SCALES[arg].steps;
      sel.forEach((n, i) => { const t = tg[i], r = Math.round(t), pc = ((r - key) % 12 + 12) % 12, j = from.indexOf(pc); if (j < 0) return; const k2 = Math.min(to.length - 1, Math.round(j * to.length / from.length)); set(n, r - pc + to[k2] + (t - r)); });
      S.tune.scale = arg; msg = 'Re-sung in ' + D.NOTE_NAMES[key] + ' ' + D.SCALES[arg].name.toLowerCase() + '.';
    } else if (kind === 'invert') { const mid = D.snapToScale(med, mask, 0); sel.forEach((n, i) => set(n, D.snapToScale(2 * mid - tg[i], mask, 0))); msg = 'Melody flipped around ' + D.noteName(mid) + ': highs become lows.'; }
    else if (kind === 'retro') { const r = tg.slice().reverse(); sel.forEach((n, i) => set(n, r[i])); msg = 'Pitches played backwards, rhythm kept.'; }
    else if (kind === 'mutate') { let c = 0; sel.forEach((n, i) => { if (Math.random() < 0.3) { set(n, D.shiftDegrees(tg[i], pick([-2, -1, 1, 2]), mask)); c++; } }); msg = 'Mutated ' + c + ' notes. Roll again for another.'; }
    else if (kind === 'octave') { let c = 0; sel.forEach((n, i) => { if (Math.random() < 0.3) { set(n, tg[i] + pick([-12, 12])); c++; } }); msg = c + ' notes jumped an octave.'; }
    else if (kind === 'up' || kind === 'down') { sel.forEach((n, i) => set(n, D.shiftDegrees(tg[i], kind === 'up' ? 1 : -1, mask))); msg = 'Moved ' + (kind === 'up' ? 'up' : 'down') + ' a scale step.'; }
    else if (kind === 'mono') { sel.forEach(n => set(n, axis)); msg = 'Everything on ' + D.noteName(axis) + '.'; }
    else if (kind === 'reset') { sel.forEach(n => { n.manual = null; }); msg = 'Back to the sung melody.'; }
    syncAll(); requestRender(); commit(); renderNotePanel(); status(msg + ' (' + sel.length + ' notes)');
  }
  function dice() {
    const m = S.mix;
    m.sat = { on: Math.random() < 0.6, mode: pick(['tape', 'tube', 'fuzz', 'crush']), drive: +rnd(0.15, 0.6).toFixed(2) };
    if (m.sat.mode === 'crush') m.sat.drive = +rnd(0.2, 0.45).toFixed(2);
    m.delay = Object.assign(m.delay, { on: Math.random() < 0.9, sync: pick(['1/4', '1/8', '1/8d', '1/16', 'off']), time: Math.round(rnd(90, 600)), fb: +rnd(0.1, 0.6).toFixed(2), tone: Math.round(rnd(1500, 6000)), level: Math.round(rnd(-24, -12)), duck: +rnd(0, 0.7).toFixed(2) });
    m.reverb = Object.assign(m.reverb, { on: Math.random() < 0.9, type: pick(['room', 'plate', 'hall']), decay: +rnd(0.6, 4.2).toFixed(1), pre: Math.round(rnd(0, 80)), tone: Math.round(rnd(2500, 11000)), level: Math.round(rnd(-24, -10)), duck: +rnd(0, 0.5).toFixed(2) });
    const f = pick([[320, 3200, 4], [500, 4500, 3], [20, 700, 4], [200, 5500, 1], [900, 20000, 6], [20, 1800, 8]]);
    m.filter = Math.random() < 0.25 ? { on: true, lo: f[0], hi: f[1], res: f[2] } : Object.assign(m.filter, { on: false });
    m.width = { on: Math.random() < 0.5, amt: +rnd(0.2, 0.6).toFixed(2) };
    m.tgate = Object.assign(m.tgate, { on: Math.random() < 0.2, steps: Array.from({ length: 16 }, (_, i) => i % 4 === 0 || Math.random() < 0.55 ? 1 : 0), rate: pick(['1/16', '1/16', '1/8', '1/32']) });
    m.vocoder = Object.assign(m.vocoder, { on: Math.random() < 0.12, carrier: pick(['melody', 'triad', 'power', 'drone']), wave: pick(['sawtooth', 'square']), dry: Math.random() < 0.5 ? -60 : -12 });
    S.tune.retune = pick([0, 0, 5, 15, 30, 60]);
    S.tune.fmDepth = Math.random() < 0.15 ? +rnd(0.5, 3).toFixed(1) : 0; S.tune.fmRate = +rnd(0.1, 2).toFixed(2);
    if (Math.random() < 0.4) {
      const opts = [['dblL', 'dblR'], ['third'], ['octDn'], ['octUp'], ['third', 'sixthDn'], ['tightL', 'tightR', 'fifth']];
      S.voices = pick(opts).map(k => Object.assign({ id: 'v' + S.vid++, on: true, mute: false, solo: false }, V[k]));
    }
    S.style = 'dice';
    syncAll(); renderStack(); renderPresets(); applyMix(); updateLevelCurve(); requestRender(); commit(); pushLiveParams();
    status('🎲 ' + PR.summary({ tune: S.tune, mix: m, voices: S.voices }));
  }

  // ---------- mixer ----------
  function renderMixer() {
    const host = $('mixer'); if (!host) return;
    host.textContent = '';
    const strip = (o) => {
      const st = el('div', 'strip' + (o.master ? ' master' : '')); st.dataset.k = o.key;
      st.append(Object.assign(el('div', 'sn', o.name), { title: o.tip || o.name }));
      const fz = el('div', 'fz'), f = el('input', 'fader'); f.type = 'range'; f.min = o.min; f.max = o.max; f.step = 0.5; f.value = o.get();
      f.title = 'Fader — double-click for ' + o.def + ' dB';
      const db = el('div', 'db');
      const show = () => { db.textContent = (+f.value > 0 ? '+' : '') + (+f.value).toFixed(1); };
      f.addEventListener('input', () => { o.set(+f.value); show(); o.apply(); });
      f.addEventListener('change', commit);
      f.addEventListener('dblclick', () => { o.set(o.def); f.value = o.def; show(); o.apply(); commit(); });
      const vm = el('div', 'vm'); (o.meters || []).forEach(id => { const i = el('i'), b = el('b'); b.id = 'vm-' + id; i.append(b); vm.append(i); });
      fz.append(f, vm); st.append(fz, db); show();
      if (o.pan) {
        const pn = el('input', 'pan'); pn.type = 'range'; pn.min = -1; pn.max = 1; pn.step = 0.02; pn.value = o.pan.get(); pn.title = 'Pan — double-click to centre';
        pn.addEventListener('input', () => { o.pan.set(+pn.value); o.apply(); });
        pn.addEventListener('change', commit);
        pn.addEventListener('dblclick', () => { o.pan.set(0); pn.value = 0; o.apply(); commit(); });
        st.append(pn);
      } else st.append(el('div', 'pan'));
      if (o.ms) {
        const ms = el('div', 'ms');
        const m = el('button', 'm' + (o.ms.mute() ? ' on' : ''), 'M'), so = el('button', 's' + (o.ms.solo() ? ' on' : ''), 'S');
        m.title = 'Mute'; so.title = 'Solo (Alt-click: solo only this)';
        m.addEventListener('click', () => { o.ms.setMute(!o.ms.mute()); liveGains(); renderMixerValues(); commit(); });
        so.addEventListener('click', e => {
          const v = !o.ms.solo();
          if (e.altKey) { S.mix.lead.solo = S.mix.beat.solo = S.mix.vocal.solo = false; S.voices.forEach(q => { q.solo = false; }); }
          o.ms.setSolo(v); liveGains(); renderMixerValues(); commit();
        });
        ms.append(m, so); st.append(ms);
      }
      host.append(st);
    };
    const mixFx = () => { applyMix(); };
    strip({ key: 'lead', name: 'Lead', tip: 'The tuned lead vocal, before the vocal chain', min: -30, max: 12, def: 0, get: () => S.mix.lead.level, set: v => { S.mix.lead.level = v; }, apply: liveGains, meters: ['t-lead'],
      ms: { mute: () => S.mix.lead.mute, solo: () => S.mix.lead.solo, setMute: v => { S.mix.lead.mute = v; }, setSolo: v => { S.mix.lead.solo = v; } } });
    S.voices.forEach(v => {
      if (!v.on) return;
      strip({ key: v.id, name: v.name, tip: v.name + ' (stack voice)', min: -30, max: 3, def: -10, get: () => v.level, set: q => { v.level = q; }, apply: liveGains, meters: ['t-' + v.id],
        pan: { get: () => v.pan, set: q => { v.pan = q; } },
        ms: { mute: () => !!v.mute, solo: () => !!v.solo, setMute: q => { v.mute = q; }, setSolo: q => { v.solo = q; } } });
    });
    strip({ key: 'bus', name: 'Vocal bus', tip: 'All vocals after the chain (EQ, comp, echo, reverb)', min: -30, max: 12, def: 0, get: () => S.mix.vocal.level, set: v => { S.mix.vocal.level = v; }, apply: mixFx, meters: ['bus'],
      pan: { get: () => S.mix.vocal.pan, set: q => { S.mix.vocal.pan = q; } },
      ms: { mute: () => S.mix.vocal.mute, solo: () => S.mix.vocal.solo, setMute: v => { S.mix.vocal.mute = v; }, setSolo: v => { S.mix.vocal.solo = v; } } });
    strip({ key: 'beat', name: 'Beat', tip: S.beat ? S.beat.name : 'No beat loaded', min: -40, max: 6, def: -4, get: () => S.mix.beat.level, set: v => { S.mix.beat.level = v; }, apply: mixFx, meters: ['beat'],
      ms: { mute: () => S.mix.beat.mute, solo: () => S.mix.beat.solo, setMute: v => { S.mix.beat.mute = v; }, setSolo: v => { S.mix.beat.solo = v; } } });
    strip({ key: 'master', name: 'Master', master: true, min: -24, max: 6, def: 0, get: () => S.mix.master.level, set: v => { S.mix.master.level = v; }, apply: mixFx, meters: ['master-l', 'master-r'] });
    renderMixerValues();
  }
  // dim the strips that cannot be heard because of mute / solo
  function renderMixerValues() {
    const host = $('mixer'); if (!host) return;
    const g = { lead: trackGain('lead'), beat: trackGain('beat') };
    S.voices.forEach(v => { g[v.id] = trackGain('voice', v); });
    host.querySelectorAll('.strip').forEach(st => { const k = st.dataset.k; if (k in g) st.classList.toggle('dim', g[k] === 0); });
  }
  function toggleMixer(on) {
    const m = $('mixer'); m.hidden = on == null ? !m.hidden : !on;
    $('btnMixer').classList.toggle('on', !m.hidden); $('stage').classList.toggle('mixopen', !m.hidden);
    if (!m.hidden) renderMixer();
  }

  function renderNotePanel() {
    const host = $('tab-note'); host.textContent = '';
    const sel = selNotes();
    if (!S.an) { host.append(Object.assign(el('div', 'sec'), { innerHTML: '<p>Load a vocal to see its notes.</p>' })); return; }
    const head = el('div', 'sec');
    if (!sel.length) {
      head.append(Object.assign(el('h3'), { textContent: 'No note selected' }));
      head.append(el('p', null, 'Click a note in the editor. Drag it up or down to change its pitch, drag the line between two notes to move the cut, double-click to split.'));
    } else {
      const idx = S.notes.indexOf(sel[0]), off = (S.tune.ref || 0) / 100;
      const names = sel.slice(0, 6).map(n => D.noteName(S.corr.targets[S.notes.indexOf(n)] - off)).join(' ');
      head.append(Object.assign(el('h3'), { textContent: sel.length + (sel.length > 1 ? ' notes' : ' note') }));
      head.append(el('div', 'big', names + (sel.length > 6 ? ' …' : '')));
      const sung = sel[0].center, tg = S.corr.targets[idx];
      head.append(el('p', null, sel.length === 1 ? 'Sung at ' + D.noteName(sung) + ' ' + ((sung - Math.round(sung)) >= 0 ? '+' : '') + Math.round((sung - Math.round(sung)) * 100) + ' cents · moved ' + (tg - sung >= 0 ? '+' : '') + Math.round((tg - sung) * 100) + ' cents' : 'Changes apply to all selected notes.'));
      const row = el('div', 'rowb');
      const btn = (label, tip, fn) => { const b = el('button', 'btn sm', label); b.title = tip; b.addEventListener('click', fn); row.append(b); };
      btn('▲', 'Up one scale note (↑)', () => nudgeSel(1));
      btn('▼', 'Down one scale note (↓)', () => nudgeSel(-1));
      btn(sel.every(n => n.off) ? 'Tune on' : 'Tune off', 'Leave this note exactly as it was sung (Del)', () => { const all = sel.every(n => n.off); editSel(n => { n.off = !all; }); });
      btn('Split', 'Cut the note at the playhead (S) — or double-click the note', splitAtPlayhead);
      btn('Merge', 'Join the selected touching notes (M)', mergeSel);
      btn('Reset', 'Back to automatic (R)', resetSel);
      head.append(row);
    }
    host.append(head);
    if (sel.length) {
      const first = sel[0], apply = fn => { sel.forEach(n => { fn(n); n.edited = true; }); };
      const s = el('div', 'sec'); s.append(Object.assign(el('h3'), { textContent: 'This note' }));
      const N = (get, set) => ({ get, set, kind: 'note', temp: true });
      slider(s, Object.assign({ label: 'Fine pitch', min: -100, max: 100, step: 1, def: 0, fmt: v => (v > 0 ? '+' : '') + v + ' c', tip: 'Cents away from the note. Use it for blue notes and deliberate bends.' },
        N(() => { const t = S.corr.targets[S.notes.indexOf(first)] - (S.tune.ref || 0) / 100; return Math.round((t - Math.round(t)) * 100); },
          v => { S.notes.forEach((n, i) => { if (S.sel.has(n.id)) { const t = S.corr.targets[i] - (S.tune.ref || 0) / 100; n.manual = Math.round(t) + v / 100 + (S.tune.ref || 0) / 100; n.edited = true; n.off = false; } }); })));
      slider(s, Object.assign({ label: 'Retune speed', min: -1, max: 400, step: 1, def: -1, fmt: v => v < 0 ? 'song' : v === 0 ? 'hard' : v + ' ms', tip: 'Own retune speed for this note. Far left = use the song setting.' },
        N(() => first.retune == null ? -1 : first.retune, v => apply(n => { n.retune = v < 0 ? null : v; }))));
      slider(s, Object.assign({ label: 'Vibrato', min: -0.02, max: 2, step: 0.02, def: -0.02, fmt: v => v < 0 ? 'song' : pct(v), tip: 'Own vibrato amount for this note. Far left = use the song setting.' },
        N(() => first.vib == null ? -0.02 : first.vib, v => apply(n => { n.vib = v < 0 ? null : v; }))));
      slider(s, Object.assign({ label: 'Formant', min: -6, max: 6, step: 0.1, def: 0, fmt: stf }, N(() => first.formant, v => apply(n => { n.formant = v; }))));
      slider(s, Object.assign({ label: 'Volume', min: -24, max: 12, step: 0.5, def: 0, fmt: dB, tip: 'Turn one note up or down — fix a shouted or swallowed word.' }, N(() => first.gain, v => apply(n => { n.gain = v; }))));
      host.append(s);
    }
    const g = el('div', 'sec'); g.append(Object.assign(el('h3'), { textContent: 'All notes' }));
    const row = el('div', 'rowb');
    const b1 = el('button', 'btn sm', 'Select all'); b1.addEventListener('click', () => { S.notes.forEach(n => S.sel.add(n.id)); renderNotePanel(); editor.draw(); });
    const b2 = el('button', 'btn sm', 'Read notes again'); b2.title = 'Throws away every manual edit and re-detects the notes';
    b2.addEventListener('click', () => { S.sel.clear(); resegment(true); requestRender(); commit(); renderNotePanel(); status('Notes re-read from the take.'); });
    row.append(b1, b2); g.append(row);
    const edited = S.notes.filter(n => n.edited).length;
    g.append(el('p', null, S.notes.length + ' notes' + (edited ? ' · ' + edited + ' edited by hand' : '')));
    host.append(g);
  }

  // ---------- export ----------
  function downloadBlob(blob, name) {
    if (window.MachineSave) return window.MachineSave(blob, name);    // a host that saves files its own way
    const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  }
  const download = (buf, name) => downloadBlob(new Blob([buf], { type: 'audio/wav' }), name);
  async function exportAudio(kind) {
    if (!S.vocal && !(kind === 'mix' && S.beat)) { status('Nothing to export yet.'); return; }
    busy('Rendering…', 0.2);
    await renderIdle();
    const sr = S.ctx.sampleRate, base = (S.vocal ? S.vocal.name : S.beat.name).replace(/\.[^.]+$/, '');
    try {
      if (kind === 'dry') { download(D.encodeWav([S.bufs.lead.getChannelData(0)], sr, 24), base + ' - tuned.wav'); busy(null); status('Exported the tuned vocal (dry).'); return; }
      if (kind === 'stems') { await exportStems(base); busy(null); return; }
      const out = await renderMix(kind === 'mix');
      download(D.encodeWav(out, sr, 24), base + (kind === 'mix' ? ' - mix.wav' : ' - vocal fx.wav'));
      status('Exported ' + (kind === 'mix' ? 'the full mix.' : 'the vocal with effects.'));
    } catch (err) { console.error(err); status('Export failed: ' + err.message); }
    busy(null);
  }
  // stems: every track dry, each padded so they all start at 0:00 of the timeline and line up in any DAW
  async function exportStems(base) {
    const sr = S.ctx.sampleRate, files = [];
    const pad = (x, at) => { const off = Math.max(0, Math.round(at * sr)), y = new Float32Array(off + x.length); y.set(x, off); return y; };
    if (S.vocal) {
      files.push([base + ' - stem lead.wav', [pad(S.bufs.lead.getChannelData(0), S.vStart)]]);
      S.voices.forEach((v, i) => { if (v.on && S.bufs[v.id]) files.push([base + ' - stem ' + (i + 1) + ' ' + v.name.replace(/[\\/:*?"<>|]/g, '') + '.wav', [pad(S.bufs[v.id].getChannelData(0), S.vStart + v.delay / 1000)]]); });
    }
    if (S.beat) { const b = S.beat.buffer; files.push([base + ' - stem beat.wav', Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => pad(b.getChannelData(c), S.bStart))]); }
    for (const [name, ch] of files) { try { await download(D.encodeWav(ch, sr, 24), name); } catch (_) {} await new Promise(r => setTimeout(r, 350)); }
    status('Exported ' + files.length + ' stems (dry, all starting at 0:00). Your browser may ask to allow several downloads.');
  }
  async function renderMix(withBeat) {
    const sr = S.ctx.sampleRate, lat = S.lat.total;
    const dur = withBeat ? S.total() : S.vStart + S.vocal.x.length / sr;
    const tail = (S.mix.reverb.on ? S.mix.reverb.decay : 0) + (S.mix.delay.on ? 1.5 : 0) + 0.3;
    const off = new OfflineAudioContext(2, Math.ceil((dur + tail + lat) * sr), sr), ch = Mix.create(off, S.lat);
    ch.apply(S.mix, mixEnv()); ch.out.connect(off.destination);
    addSources(off, ch, 0, 0, { vocal: !!S.vocal, beat: withBeat, offline: true });
    const r = await off.startRendering(), skip = Math.round(lat * sr);
    return [r.getChannelData(0).subarray(skip), r.getChannelData(1).subarray(skip)];
  }
  S.renderMix = renderMix;

  // ---------- recording ----------
  const REC_KEY = 'machine-studio-rec';
  const recCfg = Object.assign({ device: '', monitor: 'tuned', monLevel: 0, countIn: 1, click: false, mode: 'take' }, (() => { try { return JSON.parse(lsGet(REC_KEY) || '{}'); } catch (_) { return {}; } })());
  const saveRecCfg = () => lsSet(REC_KEY, JSON.stringify(recCfg));
  let rec = null, live = null, recReady = false, tuneReady = false;
  S.takes = []; let takeN = 0;
  function addTake(x, sr, name, vStart) {
    S.takes.push({ x, sr, name, vStart, when: Date.now() });
    while (S.takes.length > 10) S.takes.shift();
  }
  const REC_SRC = 'class R extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0;this.t=0}process(i){const c=i[0]&&i[0][0];if(c){if(!this.n)this.t=currentTime;this.b.set(c,this.n);this.n+=c.length;if(this.n>=2048){this.port.postMessage({b:this.b.slice(0,this.n),t:this.t});this.n=0}}return true}}registerProcessor("machine-rec",R)';
  const blobUrl = src => URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
  async function openMic() {
    await ensureCtx(); await S.ctx.resume();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    if (recCfg.device) audio.deviceId = { exact: recCfg.device };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (err) { if (recCfg.device && err.name === 'OverconstrainedError') { delete audio.deviceId; stream = await navigator.mediaDevices.getUserMedia({ audio }); } else throw err; }
    return { stream, src: S.ctx.createMediaStreamSource(stream) };
  }
  const liveParams = () => ({ mask: D.tuneMask(S.tune), ref: S.tune.ref || 0, retune: S.tune.retune, amount: S.tune.amount, transpose: S.tune.transpose || 0 });
  // hear yourself: dry (lowest delay), tuned (live auto-tune), or tuned through the whole vocal chain
  async function startMonitor(src, mode) {
    if (mode === 'off') return null;
    const g = S.ctx.createGain(); g.gain.value = dbToLin(recCfg.monLevel);
    let head = src, tuner = null;
    if ((mode === 'tuned' || mode === 'fx') && window.MachineLiveTune) {
      if (!tuneReady) { await S.ctx.audioWorklet.addModule(blobUrl(window.MachineLiveTune.workletSource())); tuneReady = true; }
      tuner = new AudioWorkletNode(S.ctx, 'machine-livetune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
      tuner.port.postMessage(liveParams());
      tuner.port.onmessage = e => showLiveNote(e.data);
      src.connect(tuner); head = tuner;
    }
    head.connect(g);
    if (mode === 'fx') g.connect(S.chain.vocalIn); else g.connect(S.ctx.destination);
    return { g, tuner, head, src };
  }
  function stopMonitor(m) { if (!m) return; try { m.src.disconnect(); m.head.disconnect(); m.g.disconnect(); if (m.tuner) m.tuner.port.onmessage = null; } catch (_) {} }
  function showLiveNote(d) {
    const e = $('recNote'); if (!e) return;
    if (!d.midi) { e.textContent = ''; return; }
    const tg = d.target || d.midi, c = Math.round((d.midi - Math.round(d.midi)) * 100);
    e.textContent = D.noteName(d.midi) + (c >= 0 ? ' +' : ' ') + c + 'c → ' + D.noteName(tg);
  }
  function pushLiveParams() { for (const m of [rec && rec.mon, live && live.mon]) if (m && m.tuner) m.tuner.port.postMessage(liveParams()); }

  function micProblem(err) {
    const framed = window.self !== window.top, blocked = !navigator.mediaDevices || err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'TypeError';
    if (framed && blocked) { $('micHelp').hidden = false; status('This preview window cannot use your microphone.'); return; }
    status(err.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the browser address bar (the 🎤 / lock icon) and press REC again.' : err.name === 'NotFoundError' ? 'No microphone found — plug one in and press REC again.' : 'Could not start recording: ' + err.message);
  }
  async function startRec() {
    if (rec) return;
    if (live) stopLive();
    try {
      const { stream, src } = await openMic();
      if (!recReady) { await S.ctx.audioWorklet.addModule(blobUrl(REC_SRC)); recReady = true; }
      pause();
      const punch = recCfg.mode === 'punch' && S.vocal && S.loop && S.loop.b - S.loop.a > 0.2 ? { a: S.loop.a, b: S.loop.b } : null;
      if (recCfg.mode === 'punch' && !punch) status('Punch-in needs a take and a range — drag on the ruler first. Recording a new take instead.');
      const recStart = punch ? punch.a : S.play.pos;
      const pre = recCfg.countIn > 0 ? recCfg.countIn * 4 * spb() : punch ? 1.5 : 0;
      const node = new AudioWorkletNode(S.ctx, 'machine-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
      rec = { stream, src, node, chunks: [], t0: 0, len: 0, punch, recStart, playPos0: recStart - pre, playT0: 0, inLat: (stream.getAudioTracks()[0].getSettings().latency || 0.01) };
      node.port.onmessage = e => {
        if (!rec) return;
        if (!rec.chunks.length) rec.t0 = e.data.t;
        rec.chunks.push(e.data.b); rec.len += e.data.b.length;
        let pk = 0; for (let i = 0; i < e.data.b.length; i++) pk = Math.max(pk, Math.abs(e.data.b[i]));
        $('recMeter').style.width = meterPct(D.linToDb(pk));
        $('recTime').textContent = fmtTime(rec.len / S.ctx.sampleRate);
      };
      src.connect(node);
      rec.mon = await startMonitor(src, recCfg.monitor);
      $('recbox').hidden = false; $('empty').hidden = true; $('btnRec').classList.add('on'); $('recNote').textContent = '';
      await play(rec.playPos0, { force: true, vocal: !!punch, beat: true, punch, clickUntil: recCfg.click ? Infinity : pre > 0 && recCfg.countIn > 0 ? recStart : null });
      rec.playT0 = S.play.t0;
      status((punch ? 'Pre-roll, then punching in ' + fmtTime(punch.a) + '–' + fmtTime(punch.b) + ' — it stops by itself. ' : (recCfg.countIn > 0 ? 'Count-in, then recording… ' : 'Recording… ') + 'Press Space or ■ to stop. ') + (S.beat || recCfg.monitor !== 'off' ? 'Wear headphones so nothing bleeds into the mic.' : ''));
    } catch (err) {
      console.error(err); if (rec) { try { rec.stream.getTracks().forEach(t => t.stop()); } catch (_) {} } rec = null; $('btnRec').classList.remove('on');
      micProblem(err);
    }
  }
  function stopRec(cancel) {
    if (!rec) return;
    const r = rec; rec = null;
    try { r.src.disconnect(); r.node.port.onmessage = null; r.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
    stopMonitor(r.mon);
    pause(); $('recbox').hidden = true; $('btnRec').classList.remove('on');
    const sr = S.ctx.sampleRate;
    if (cancel || r.len < sr * 0.3) { S.play.pos = Math.max(0, r.recStart); if (!S.vocal) $('empty').hidden = false; editor.draw(); showTime(); status(cancel ? 'Recording discarded.' : 'That was too short to use.'); return; }
    let x = new Float32Array(r.len), o = 0;
    for (const c of r.chunks) { x.set(c, o); o += c.length; }
    // where on the timeline the first recorded sample belongs: what was playing when it was sung
    const lag = (S.ctx.outputLatency || 0) + (S.ctx.baseLatency || 0) + r.inLat;
    let start = r.playPos0 + (r.t0 - r.playT0) - lag;
    if (r.punch) { punchIn(x, start, r.punch); return; }
    if (start < 0) { x = x.subarray(Math.min(x.length, Math.round(-start * sr))); start = 0; }
    if (S.beat) { const beatAt = start - S.bStart; if (beatAt >= 0) { S.vStart = beatAt; S.bStart = 0; } else { S.vStart = 0; S.bStart = -beatAt; } }
    else { S.vStart = start; S.bStart = 0; }
    const name = 'Take ' + (++takeN), take = x.slice();
    addTake(take, sr, name, S.vStart);
    loadVocal(take, sr, name);
    renderRecSet();
  }
  // replace the selected range of the take with what was just sung, with short crossfades at both ends
  function punchIn(rx, start, P) {
    const sr = S.vocal.sr, old = S.vocal.x, hop = S.an ? S.an.hop : 256;
    const shiftSmp = S.vStart > P.a ? Math.ceil((S.vStart - P.a) * sr / hop) * hop : 0;   // grow the take at the front, in whole frames
    const T0 = S.vStart - shiftSmp / sr, end = Math.max(S.vStart + old.length / sr, P.b + 0.05);
    const y = new Float32Array(Math.ceil((end - T0) * sr));
    y.set(old, shiftSmp);
    const ia = Math.round((P.a - T0) * sr), ib = Math.round((P.b - T0) * sr), xf = Math.round(0.012 * sr), off = Math.round((T0 - start) * sr);
    for (let i = Math.max(0, ia - xf); i < Math.min(y.length, ib + xf); i++) {
      const w = Math.min(1, (i - (ia - xf)) / xf, (ib + xf - i) / xf), j = i + off;
      const v = j >= 0 && j < rx.length ? rx[j] : 0;
      y[i] = y[i] * (1 - w) + v * w;
    }
    const fs = shiftSmp / hop, k = sr / hop, fa = (P.a - T0) * k - 6, fb = (P.b - T0) * k + 6;
    const kept = S.notes.map(n => Object.assign({}, n, { s: n.s + fs, e: n.e + fs })).filter(n => n.e <= fa || n.s >= fb);
    S.vStart = T0; if (S.vStart < 0) S.vStart = 0;
    loadVocal(y, sr, S.vocal.name, kept, 'edit');
    status('Punched in ' + fmtTime(P.a) + '–' + fmtTime(P.b) + '. Undo brings the old part back.');
  }
  // live mic: hear yourself tuned without recording
  async function startLive() {
    if (rec || live) return;
    try {
      const { stream, src } = await openMic();
      const mode = recCfg.monitor === 'off' || recCfg.monitor === 'dry' ? 'tuned' : recCfg.monitor;
      live = { stream, src, mon: await startMonitor(src, mode) };
      const an = S.ctx.createAnalyser(); an.fftSize = 1024; src.connect(an); live.an = an;
      const meter = () => { if (!live) return; $('recMeter').style.width = meterPct(peakDb(an)); requestAnimationFrame(meter); }; meter();
      $('recbox').hidden = false; $('recbox').classList.add('live'); $('recTime').textContent = 'LIVE'; $('recNote').textContent = '';
      $('recStop').textContent = 'Stop live mic';
      status('Live mic: you hear yourself ' + (mode === 'fx' ? 'tuned and through the vocal chain' : 'tuned') + '. Change the key, scale or retune speed while you sing. Headphones!');
      renderRecSet();
    } catch (err) { console.error(err); live = null; micProblem(err); }
  }
  function stopLive() {
    if (!live) return;
    const l = live; live = null;
    stopMonitor(l.mon); try { l.src.disconnect(); l.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
    $('recbox').hidden = true; $('recbox').classList.remove('live'); $('recStop').textContent = 'Stop & tune';
    status('Live mic off.'); renderRecSet();
  }
  async function renderRecSet() {
    const host = $('popRec'); if (!host) return;
    host.textContent = '';
    const h = t => host.append(el('h4', null, t));
    const pillRow = (items, get, set) => { const r = el('div', 'rowb'); items.forEach(([k, label, tip]) => { const b = el('button', 'pill' + (get() === k ? ' on' : ''), label); if (tip) b.title = tip; b.addEventListener('click', e => { e.stopPropagation(); set(k); saveRecCfg(); renderRecSet(); }); r.append(b); }); host.append(r); };
    h('Input');
    const sel = el('select'); sel.append(new Option('Default microphone', ''));
    try { (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default').forEach((d, i) => sel.append(new Option(d.label || 'Microphone ' + (i + 1), d.deviceId))); } catch (_) {}
    sel.value = recCfg.device; if (sel.value !== recCfg.device) sel.value = '';
    sel.addEventListener('change', () => { recCfg.device = sel.value; saveRecCfg(); });
    host.append(sel);
    h('Hear yourself while recording');
    pillRow([['off', 'off'], ['dry', 'dry', 'Straight from the mic — the lowest delay'], ['tuned', 'tuned', 'Live auto-tune with the current key and retune speed (adds ~20–30 ms)'], ['fx', 'tuned + FX', 'Live auto-tune through the whole vocal chain (echo, reverb…)']], () => recCfg.monitor, v => { recCfg.monitor = v; });
    const lv = el('label', 'ctl'), li = el('input'); li.type = 'range'; li.min = -24; li.max = 6; li.step = 0.5; li.value = recCfg.monLevel;
    const lvv = el('span', 'v', dB(+recCfg.monLevel));
    li.addEventListener('input', () => { recCfg.monLevel = +li.value; lvv.textContent = dB(+li.value); for (const m of [rec && rec.mon, live && live.mon]) if (m) m.g.gain.setTargetAtTime(dbToLin(+li.value), S.ctx.currentTime, 0.02); });
    li.addEventListener('change', saveRecCfg);
    lv.append(el('span', 'n', 'Monitor level'), li, lvv); host.append(lv);
    host.append(el('p', null, 'The take itself is always recorded clean and tuned properly afterwards; this is only what you hear. Use headphones.'));
    h('Count-in');
    pillRow([[0, 'off'], [1, '1 bar'], [2, '2 bars']], () => recCfg.countIn, v => { recCfg.countIn = v; });
    pillRow([[true, 'click while recording'], [false, 'click only in count-in']], () => recCfg.click, v => { recCfg.click = v; });
    h('Record');
    pillRow([['take', 'new take', 'Record a new take from the playhead'], ['punch', 'punch in', 'Replace only the selected ruler range of the current take — plays a little before it so you can come in on time']], () => recCfg.mode, v => { recCfg.mode = v; });
    const lb = el('button', 'btn', live ? '■ Stop live mic' : '🎤 Live mic — hear yourself tuned (no recording)');
    lb.addEventListener('click', e => { e.stopPropagation(); live ? stopLive() : startLive(); $('popRec').hidden = true; });
    host.append(lb);
    if (S.takes.length) {
      h('Takes this session');
      S.takes.slice().reverse().forEach(t => {
        const row = el('div', 'take' + (S.vocal && S.vocal.x === t.x ? ' cur' : '')), use = el('button', 'btn sm', S.vocal && S.vocal.x === t.x ? 'current' : 'use');
        row.append(el('span', null, t.name + ' · ' + fmtTime(t.x.length / t.sr)), use);
        use.addEventListener('click', e => { e.stopPropagation(); if (S.vocal && S.vocal.x === t.x) return; S.vStart = t.vStart; if (!S.beat) S.bStart = 0; loadVocal(t.x, t.sr, t.name); $('popRec').hidden = true; });
        host.append(row);
      });
    }
  }

  // ---------- session (IndexedDB) ----------
  let db = null;
  const idb = () => new Promise(res => {
    if (db) return res(db);
    try {
      const rq = indexedDB.open('machine-studio', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('s');
      rq.onsuccess = () => { db = rq.result; res(db); };
      rq.onerror = () => res(null);
    } catch (_) { res(null); }
  });
  const put = async (k, v) => { const d = await idb(); if (!d) return; try { d.transaction('s', 'readwrite').objectStore('s').put(v, k); } catch (_) {} };
  const get = async k => { const d = await idb(); if (!d) return null; return new Promise(res => { try { const rq = d.transaction('s').objectStore('s').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); } catch (_) { res(null); } }); };
  const saveVocal = () => { if (S.vocal) put('vocal', { x: S.vocal.x, sr: S.vocal.sr, name: S.vocal.name }); };
  const saveBeat = (bytes, name) => put('beat', { bytes, name });
  let saveT = 0;
  function saveState() { clearTimeout(saveT); saveT = setTimeout(() => put('state', S.last), 400); }
  // put saved settings (session or project file) back
  function applyState(o) {
    S.tune = Object.assign(D.defaultTune(), o.tune);
    S.voices = (o.voices || []).map(v => Object.assign({ mute: false, solo: false }, v)); S.vid = S.voices.length + 100;
    S.vStart = o.vStart || 0; S.bStart = o.bStart || 0; S.style = o.style || 'pop'; if (o.tempo) S.tempo = o.tempo; S.range = o.range || 'auto';
    const m = Mix.defaults(); for (const k of Object.keys(m)) Object.assign(m[k], (o.mix || {})[k]); S.mix = m;
    return o.notes;
  }
  async function decodeBeat(bytes, name) {
    const buf = await new Promise((res, rej) => S.ctx.decodeAudioData(bytes.slice(0), res, rej));
    await setBeat(buf, name, bytes);
  }
  async function restoreSession() {
    const v = await get('vocal'), b = await get('beat');
    if ((!v || !v.x || !v.x.length) && !(b && b.bytes)) return;
    await ensureCtx();
    const st = await get('state'); let notes = null, o = null;
    if (st) { try { o = JSON.parse(st); notes = applyState(o); } catch (_) {} }
    if (b && b.bytes) { try { await decodeBeat(b.bytes, b.name); if (o && o.tempo) S.tempo = o.tempo; if (o) { S.vStart = o.vStart || 0; S.bStart = o.bStart || 0; } } catch (_) {} }
    renderStack(); renderPresets(); syncAll();
    if (v && v.x && v.x.length) {
      if (v.sr === S.ctx.sampleRate) loadVocal(v.x, v.sr, v.name, notes && notes.length ? notes : null);
      else { v.x = resample(v.x, v.sr, S.ctx.sampleRate); v.sr = S.ctx.sampleRate; loadVocal(v.x, v.sr, v.name); }   // audio output changed rate (e.g. Bluetooth headphones)
      addTake(v.x, v.sr, v.name, S.vStart);
    } else { busy(null); $('empty').hidden = !!S.beat; editor.fit(); showTime(); }
    status('Picked up where you left off.');
  }
  async function newSession() {
    if (rec) stopRec(true);
    if (live) stopLive();
    pause(); S.token++;
    S.vocal = null; S.an = null; S.notes = []; S.corr = null; S.hOut = []; S.beat = null; S.bufs = {}; S.peaks = null; S.sel.clear(); S.loop = null; S.loopOn = false;
    S.vStart = S.bStart = 0; S.play.pos = 0; S.undo = []; S.redo = []; S.last = ''; S.takes = []; S.tempo = 120;
    const d = await idb(); if (d) try { d.transaction('s', 'readwrite').objectStore('s').clear(); } catch (_) {}
    $('empty').hidden = false; syncAll(); renderNotePanel(); renderMixer(); editor.draw(); showTime(); status('New session.');
  }

  // ---------- project files (.toon: settings + the take + the beat in one file) ----------
  async function saveProject() {
    if (!S.vocal && !S.beat) { status('Nothing to save yet.'); return; }
    const meta = { app: 'machine-studio', v: 1, state: S.last || snapshot(), vocal: S.vocal ? { name: S.vocal.name, sr: S.vocal.sr, n: S.vocal.x.length } : null, beat: S.beat && S.beat.bytes ? { name: S.beat.name, n: S.beat.bytes.byteLength } : null };
    const js = new TextEncoder().encode(JSON.stringify(meta));
    const head = new Uint32Array([0x5054534d, 1, js.length]);       // "MSTP"
    const parts = [head, js];
    const pad = (4 - (js.length % 4)) % 4; if (pad) parts.push(new Uint8Array(pad));
    if (S.vocal) parts.push(S.vocal.x);
    if (meta.beat) parts.push(new Uint8Array(S.beat.bytes));
    const name = ((S.vocal || S.beat).name || 'project').replace(/\.[^.]+$/, '') + '.toon';
    downloadBlob(new Blob(parts, { type: 'application/octet-stream' }), name);
    status('Project saved as ' + name + ' — open it again with File → Open project.');
  }
  async function openProject(file) {
    try {
      busy('Opening ' + file.name + '…', 0.1);
      const buf = await file.arrayBuffer(), h = new Uint32Array(buf, 0, 3);
      if (h[0] !== 0x5054534d) throw new Error('not an Auto-Toon project');
      const jl = h[2], meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, jl)));
      let at = 12 + jl + (4 - (jl % 4)) % 4;
      await ensureCtx(); if (rec) stopRec(true); pause(); S.token++;
      S.beat = null; S.vocal = null; S.an = null; S.notes = []; S.takes = []; S.loop = null;
      let x = null;
      if (meta.vocal) { x = new Float32Array(buf.slice(at, at + meta.vocal.n * 4)); at += meta.vocal.n * 4; }
      const o = JSON.parse(meta.state); const notes = applyState(o);
      if (meta.beat) { await decodeBeat(buf.slice(at, at + meta.beat.n), meta.beat.name); put('beat', { bytes: buf.slice(at, at + meta.beat.n), name: meta.beat.name }); }
      if (o.tempo) S.tempo = o.tempo; S.vStart = o.vStart || 0; S.bStart = o.bStart || 0;
      renderStack(); renderPresets(); syncAll();
      if (x) {
        if (meta.vocal.sr !== S.ctx.sampleRate) { x = resample(x, meta.vocal.sr, S.ctx.sampleRate); status('Resampled the take to ' + S.ctx.sampleRate + ' Hz — note edits were re-read.'); loadVocal(x, S.ctx.sampleRate, meta.vocal.name); }
        else loadVocal(x, meta.vocal.sr, meta.vocal.name, notes && notes.length ? notes : null);
        addTake(x, S.ctx.sampleRate, meta.vocal.name, S.vStart);
      } else { busy(null); $('empty').hidden = true; editor.fit(); showTime(); }
      status('Opened ' + file.name + '.');
    } catch (err) { busy(null); console.error(err); status('Could not open that project: ' + err.message); }
  }
  function resample(x, from, to) {
    const n = Math.round(x.length * to / from), y = new Float32Array(n), r = from / to;
    for (let i = 0; i < n; i++) { const p = i * r, k = Math.floor(p), f = p - k; y[i] = (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f; }
    return y;
  }

  // ---------- audio edits on the selected ruler range (undoable: every version of the take is kept) ----------
  function audioEdit(kind) {
    if (!S.vocal || !S.an) { status('Load a vocal first.'); return; }
    if (!S.loop) { status('Drag on the time ruler to select a range of the take first.'); return; }
    const x = S.vocal.x, sr = S.vocal.sr, hop = S.an.hop;
    let sa = D.clamp(Math.round((S.loop.a - S.vStart) * sr), 0, x.length), sb = D.clamp(Math.round((S.loop.b - S.vStart) * sr), 0, x.length);
    if (sb - sa < sr * 0.01) { status('The selected range does not cover the take.'); return; }
    const fa = sa / hop - 2, fb = sb / hop + 2, cp = n => Object.assign({}, n);
    let y, kept, label;
    if (kind === 'cut' || kind === 'crop') {
      sa = Math.floor(sa / hop) * hop; sb = Math.min(x.length, sa + Math.round((sb - sa) / hop) * hop);
      const df = (sb - sa) / hop, fsa = sa / hop, fsb = sb / hop;
      if (kind === 'cut') {
        y = new Float32Array(x.length - (sb - sa)); y.set(x.subarray(0, sa)); y.set(x.subarray(sb), sa);
        const xf = Math.min(256, sa, x.length - sb);
        for (let i = 0; i < xf; i++) { const w = (i + 0.5) / xf; y[sa + i] = x[sa + i] * (1 - w) + x[sb + i] * w; }
        kept = S.notes.filter(n => n.e <= fsa).map(cp).concat(S.notes.filter(n => n.s >= fsb).map(n => Object.assign(cp(n), { s: n.s - df, e: n.e - df })));
        label = 'Deleted ' + ((sb - sa) / sr).toFixed(2) + ' s; everything after moved up.';
      } else {
        y = x.slice(sa, sb);
        kept = S.notes.filter(n => n.s >= fsa && n.e <= fsb).map(n => Object.assign(cp(n), { s: n.s - fsa, e: n.e - fsa }));
        S.vStart += sa / sr; label = 'Cropped the take to the range.';
      }
      S.loop = null; S.loopOn = false; $('btnLoop').classList.remove('on');
    } else if (kind === 'swell') { reverseSwell(sa, sb); return; }
    else if (kind === 'reverse' || kind === 'tapestop' || kind === 'stutter') {
      y = x.slice(); const L = sb - sa, ed = Math.min(Math.round(0.004 * sr), L >> 2);
      const edge = i => Math.min(1, (i + 0.5) / ed, (L - i - 0.5) / ed);
      if (kind === 'reverse') for (let i = 0; i < L; i++) y[sa + i] = x[sb - 1 - i] * edge(i);
      else if (kind === 'tapestop') {
        // the tape slows from full speed to a stop across the range: read position = i - i²/2L, pitch falls with it
        for (let i = 0; i < L; i++) { const p = sa + i - i * i / (2 * L), k = Math.floor(p), f = p - k; y[sa + i] = (x[k] * (1 - f) + x[k + 1] * f) * Math.min(1, (L - i) / (0.04 * L)); }
      } else {
        // repeat the first 1/16 of the range; the last quarter rolls twice as fast
        let sl = Math.round(spb() / 4 * sr); if (sl * 2 > L) sl = Math.max(64, L >> 2);
        const fe = Math.min(Math.round(0.003 * sr), sl >> 3);
        for (let i = 0; i < L; i++) { const len = i > L * 0.75 ? sl >> 1 : sl, j = i % len; y[sa + i] = x[sa + j] * Math.min(1, (j + 0.5) / fe, (len - j - 0.5) / fe); }
      }
      kept = S.notes.filter(n => n.e <= fa || n.s >= fb).map(cp);
      if (kind === 'tapestop') offAfterEdit = [fa, fb];
      label = { reverse: 'Reversed the range.', tapestop: 'Tape stop. The slowdown is left untuned on purpose.', stutter: 'Stuttered in 1/16s.' }[kind];
    } else {
      y = x.slice(); const L = sb - sa, ed = Math.min(Math.round(0.005 * sr), L >> 1);
      const env = i => Math.min(1, (i + 0.5) / ed, (L - i - 0.5) / ed);       // 5 ms edges so nothing clicks
      for (let i = 0; i < L; i++) {
        const t = (i + 0.5) / L; let g;
        if (kind === 'silence') g = 1 - env(i);
        else if (kind === 'fadein') g = t * t;
        else if (kind === 'fadeout') g = (1 - t) * (1 - t);
        else g = 1 + (dbToLin(kind === 'up' ? 3 : -3) - 1) * env(i);
        y[sa + i] *= g;
      }
      kept = kind === 'up' || kind === 'down' ? S.notes.map(cp) : S.notes.filter(n => n.e <= fa || n.s >= fb).map(cp);
      label = { silence: 'Silenced the range.', fadein: 'Faded in.', fadeout: 'Faded out.', up: 'Range +3 dB.', down: 'Range −3 dB.' }[kind];
    }
    loadVocal(y, sr, S.vocal.name, kept, 'edit');
    status(label + ' Undo with Ctrl+Z.');
  }

  /* reverse-reverb swell: the start of the range is reversed, sent through a long hall, reversed back
     and laid in so the reverb rises INTO the first word (the classic ghostly lead-in). */
  async function reverseSwell(sa, sb) {
    const x = S.vocal.x, sr = S.vocal.sr, hop = S.an.hop;
    const segN = Math.min(Math.round(0.9 * sr), sb - sa), tailN = Math.round(2.2 * sr), N = segN + tailN;
    busy('Growing the swell…', 0.4);
    try {
      const off = new OfflineAudioContext(1, N, sr), conv = off.createConvolver(), ir = off.createBuffer(1, tailN, sr), d = ir.getChannelData(0);
      let seed = 99; for (let i = 0; i < tailN; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; d[i] = (seed / 2147483648 - 1) * Math.exp(-6.9 * i / sr / 2.0); }
      conv.buffer = ir;
      const src = off.createBufferSource(), b = off.createBuffer(1, segN, sr), seg = b.getChannelData(0);
      for (let i = 0; i < segN; i++) seg[i] = x[sa + segN - 1 - i];
      src.buffer = b; src.connect(conv); conv.connect(off.destination); src.start();
      const r = (await off.startRendering()).getChannelData(0);
      let pk = 0, pk0 = 0; for (let i = 0; i < N; i++) pk = Math.max(pk, Math.abs(r[i])); for (let i = 0; i < segN; i++) pk0 = Math.max(pk0, Math.abs(seg[i]));
      const g = pk > 0 ? 0.7 * pk0 / pk : 0;
      const grow = Math.max(0, Math.ceil((tailN - sa) / hop) * hop), start = sa + grow - tailN;
      const y = new Float32Array(x.length + grow); y.set(x, grow);
      // reversed wet: index j lines up with original sample start + j; keep only what comes before the word
      for (let j = 0; j < tailN; j++) { const w = j / tailN; y[start + j] += r[N - 1 - j] * g * w * w; }
      const fs = grow / hop, kept = S.notes.map(n => Object.assign({}, n, { s: n.s + fs, e: n.e + fs }));
      if (grow) { S.vStart = Math.max(0, S.vStart - grow / sr); S.loop = null; S.loopOn = false; }
      offAfterEdit = [start / hop, (sa + grow) / hop];
      busy(null);
      loadVocal(y, sr, S.vocal.name, kept, 'edit');
      status('Swell added before the range. Undo with Ctrl+Z.');
    } catch (err) { busy(null); console.error(err); status('Could not make the swell: ' + err.message); }
  }

  // ---------- wiring ----------
  const editor = window.MachineEditor($('ed'), S, {
    seek, status, commit, requestRender, splitNote,
    recompute() { computeAll(); editor.draw(); },
    selectionChanged() { renderNotePanel(); if (S.sel.size && !$('tab-note').classList.contains('on') && autoTab) showTab('note'); },
    loopChanged() { if (S.loop && S.loop.b - S.loop.a > 0.05) { S.loopOn = true; } else { S.loop = null; } $('btnLoop').classList.toggle('on', S.loopOn); },
    setOffset(vocalMinusBeat) { setOff(vocalMinusBeat); showTime(); syncAll(); },
    offsetDone() { if (S.play.playing) play(currentPos()); commit(); },
    snapT(t, free) { if (!S.snap || free) return t; const g = spb() / 4, o = gridOrigin(); return o + Math.round((t - o) / g) * g; },
    spb, gridOrigin
  });
  function setOff(v) { if (v >= 0) { S.vStart = v; S.bStart = 0; } else { S.vStart = 0; S.bStart = -v; } }
  let autoTab = true;
  function showTab(name) {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + name));
    if (name === 'mix') drawEq();
    S.showHarm = name === 'stack'; editor.draw();
  }
  $('tabs').addEventListener('click', e => { const t = e.target.dataset.tab; if (t) { showTab(t); autoTab = t === 'note' || t === 'tune'; } });

  D.NOTE_NAMES.forEach((n, i) => $('selKey').append(new Option(n, i)));
  Object.keys(D.SCALES).forEach(k => $('selScale').append(new Option(D.SCALES[k].name, k)));
  $('selScale').append(new Option('Custom', 'custom'));
  $('selKey').addEventListener('change', e => { S.tune.key = +e.target.value; if (S.tune.custom) { S.tune.custom = null; } syncAll(); changed('scale'); commit(); status('Key: ' + keyName()); });
  $('selScale').addEventListener('change', e => { if (e.target.value === 'custom') S.tune.custom = D.tuneMask(S.tune); else { S.tune.scale = e.target.value; S.tune.custom = null; } syncAll(); changed('scale'); commit(); });
  $('btnAutoKey').addEventListener('click', () => { if (!S.an) return; detectKey(false); syncAll(); changed('scale'); commit(); status('Key set to ' + keyName() + '.'); });
  $('prPrev').addEventListener('click', () => stepPreset(-1));
  $('prNext').addEventListener('click', () => stepPreset(1));
  $('prName').addEventListener('click', () => { showTab('presets'); const c = document.querySelector('.pcard.on'); if (c) c.scrollIntoView({ block: 'center' }); });

  $('btnVocal').addEventListener('click', () => $('fileVocal').click());
  $('emptyLoad').addEventListener('click', () => $('fileVocal').click());
  $('btnBeat').addEventListener('click', () => $('fileBeat').click());
  $('fileVocal').addEventListener('change', e => { if (e.target.files[0]) loadVocalFile(e.target.files[0]); e.target.value = ''; });
  $('fileBeat').addEventListener('change', e => { if (e.target.files[0]) loadBeatFile(e.target.files[0]); e.target.value = ''; });
  $('fileProject').addEventListener('change', e => { if (e.target.files[0]) openProject(e.target.files[0]); e.target.value = ''; });
  $('emptyDemo').addEventListener('click', loadDemo);
  $('btnRec').addEventListener('click', () => rec ? stopRec(false) : startRec());
  $('emptyRec').addEventListener('click', startRec);
  $('recStop').addEventListener('click', () => live ? stopLive() : stopRec(false));
  $('recCancel').addEventListener('click', () => live ? stopLive() : stopRec(true));
  $('btnPlay').addEventListener('click', () => S.play.playing ? (rec ? stopRec(false) : pause()) : play());
  $('btnStop').addEventListener('click', stop);
  $('btnStart').addEventListener('click', () => seek(0));
  $('btnBack').addEventListener('click', () => skipBar(-1));
  $('btnFwd').addEventListener('click', () => skipBar(1));
  function toggleMetro() { S.metro = !S.metro; syncAll(); if (S.play.playing) metroStart(rec ? null : undefined); status(S.metro ? 'Click on (' + Math.round(S.tempo * 10) / 10 + ' BPM).' : 'Click off.'); }
  $('btnMetro').addEventListener('click', toggleMetro);
  $('time').addEventListener('click', () => { S.timeMode = S.timeMode === 'bars' ? 'time' : 'bars'; showTime(); editor.draw(); });
  $('tempo').addEventListener('change', e => {
    const v = parseFloat(e.target.value);
    if (v >= 40 && v <= 240) { S.tempo = Math.round(v * 100) / 100; applyMix(); commit(); if (S.play.playing && !rec) play(currentPos()); editor.draw(); showTime(); status('Tempo ' + S.tempo + ' BPM.'); }
    syncAll();
  });
  $('btnSnap').addEventListener('click', () => { S.snap = !S.snap; syncAll(); status(S.snap ? 'Snap to the beat grid on (hold Alt to move freely).' : 'Snap off.'); });
  $('btnMixer').addEventListener('click', () => toggleMixer());
  function toggleLoop() {
    if (S.loopOn) { S.loopOn = false; S.loop = null; }
    else {
      S.loopOn = true;
      const sel = selNotes();
      if (sel.length && S.an) { const k = S.an.hop / S.an.sr; S.loop = { a: S.vStart + Math.min(...sel.map(n => n.s)) * k - 0.15, b: S.vStart + Math.max(...sel.map(n => n.e)) * k + 0.15 }; S.loop.a = Math.max(0, S.loop.a); }
    }
    $('btnLoop').classList.toggle('on', S.loopOn); editor.draw();
    status(S.loopOn ? (S.loop ? 'Looping the selection.' : 'Looping the whole take. Drag on the time ruler to loop a part.') : 'Loop off.');
  }
  $('btnLoop').addEventListener('click', toggleLoop);
  function toggleAB() { S.bypass = !S.bypass; $('btnAB').classList.toggle('on', S.bypass); editor.draw(); if (S.play.playing) play(currentPos()); status(S.bypass ? 'Hearing the original take (still through the mix chain).' : 'Hearing the tuned vocal.'); }
  $('btnAB').addEventListener('click', toggleAB);
  $('btnUndo').addEventListener('click', undo); $('btnRedo').addEventListener('click', redo);
  $('zoomIn').addEventListener('click', () => editor.zoom(1.5)); $('zoomOut').addEventListener('click', () => editor.zoom(1 / 1.5)); $('zoomFit').addEventListener('click', () => editor.fit());

  // menus
  const menus = [['btnMenu', 'popMenu'], ['btnExport', 'popExport'], ['btnRecSet', 'popRec'], ['btnReset', 'popReset']];
  let nukeArmed = 0;
  $('popReset').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const k = b.dataset.r;
    if (k === 'over') {
      if (Date.now() - nukeArmed > 4000) { nukeArmed = Date.now(); b.textContent = 'Click again to clear the take, beat and everything'; e.stopPropagation(); return; }
      nukeArmed = 0; b.textContent = 'Start over — clear everything'; newSession(); return;
    }
    resetAll(k);
  });
  const closeMenus = except => menus.forEach(([, p]) => { if (p !== except) $(p).hidden = true; });
  menus.forEach(([b, p]) => {
    $(b).addEventListener('click', e => { e.stopPropagation(); const open = $(p).hidden; closeMenus(p); $(p).hidden = !open; if (open && p === 'popRec') renderRecSet(); if (open && p === 'popMenu') syncEditMenu(); if (open && p === 'popReset') { nukeArmed = 0; $('popReset').querySelector('[data-r="over"]').textContent = 'Start over — clear everything'; } });
    $(p).addEventListener('click', e => { if (p === 'popRec') e.stopPropagation(); });
  });
  document.addEventListener('click', () => closeMenus());
  function syncEditMenu() {
    const hasRange = !!(S.vocal && S.loop);
    $('popMenu').querySelectorAll('[data-e]').forEach(b => { const k = b.dataset.e; b.disabled = ['cut', 'silence', 'crop', 'fadein', 'fadeout', 'up', 'down', 'reverse', 'tapestop', 'stutter', 'swell'].includes(k) ? !hasRange : k === 'undo' ? !S.undo.length : k === 'redo' ? !S.redo.length : !S.an; });
  }
  $('popMenu').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const f = b.dataset.f;
    if (f) {
      if (f === 'vocal') $('fileVocal').click(); else if (f === 'beat') $('fileBeat').click(); else if (f === 'demo') loadDemo();
      else if (f === 'open') $('fileProject').click(); else if (f === 'save') saveProject(); else if (f === 'new') newSession();
      else if (f === 'ab') toggleAB(); else if (f === 'help') $('help').hidden = false;
      else if (f === 'key') { if (S.an) { detectKey(false); syncAll(); changed('scale'); commit(); status('Key set to ' + keyName() + '.'); } }
      return;
    }
    const k = b.dataset.e; if (!k) return;
    if (k === 'undo') undo(); else if (k === 'redo') redo(); else if (k === 'split') splitAtPlayhead();
    else if (k === 'all') { S.notes.forEach(n => S.sel.add(n.id)); renderNotePanel(); editor.draw(); }
    else audioEdit(k);
  });
  $('popExport').addEventListener('click', e => { const k = e.target.dataset.x; if (k) exportAudio(k); });
  $('btnHelp').addEventListener('click', e => { e.stopPropagation(); $('help').hidden = false; });
  $('helpClose').addEventListener('click', () => { $('help').hidden = true; });
  $('busyX').addEventListener('click', () => { busy(null); status('Loading screen closed. If something is missing, load the file again.'); });
  $('micHelpClose').addEventListener('click', () => { $('micHelp').hidden = true; });
  $('help').addEventListener('click', e => { if (e.target.id === 'help') $('help').hidden = true; });

  const stage = $('stage');
  // with a vocal loaded, the left half of the editor replaces the vocal and the right half loads a beat
  const dropKind = e => { if (!S.vocal) return 'vocal'; const r = stage.getBoundingClientRect(); return e.clientX - r.left < r.width / 2 ? 'vocal' : 'beat'; };
  ['dragenter', 'dragover'].forEach(t => stage.addEventListener(t, e => {
    e.preventDefault(); stage.classList.add('drag');
    stage.dataset.drop = !S.vocal ? 'Drop the vocal (or a .toon project)' : dropKind(e) === 'vocal' ? '◀ Replace the vocal' : 'Load as the beat ▶';
  }));
  stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) stage.classList.remove('drag'); });
  stage.addEventListener('drop', e => {
    e.preventDefault(); stage.classList.remove('drag');
    const f = e.dataTransfer.files[0]; if (!f) return;
    if (/\.(toon|mstudio)$/i.test(f.name)) openProject(f);
    else if (dropKind(e) === 'beat') loadBeatFile(f); else loadVocalFile(f);
  });

  document.addEventListener('keydown', e => {
    const t = e.target, typing = t && (t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox'));
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    if (mod && k.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
    if (mod && k.toLowerCase() === 'o') { e.preventDefault(); $('fileProject').click(); return; }
    if (typing) return;
    if (k === 'Escape' && !$('help').hidden) { $('help').hidden = true; return; }
    if (k === ' ') { e.preventDefault(); if (t && t.blur && t.tagName === 'BUTTON') t.blur(); if (rec) stopRec(false); else S.play.playing ? pause() : play(); }
    else if (mod && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && k.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (mod && k.toLowerCase() === 'a') { e.preventDefault(); S.notes.forEach(n => S.sel.add(n.id)); renderNotePanel(); editor.draw(); }
    else if (mod) return;
    else if (k === 'Home' || k === 'Enter') { if (k === 'Enter' && t !== document.body && t.id !== 'ed') return; seek(0); }
    else if (k === 'Escape') { if (rec) stopRec(true); else { S.sel.clear(); renderNotePanel(); editor.draw(); } }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { if (!S.sel.size || t.type === 'range') return; e.preventDefault(); nudgeSel(k === 'ArrowUp' ? 1 : -1, e.altKey ? 'cents' : e.shiftKey ? 'oct' : 'scale'); }
    else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      if (t.type === 'range' || !S.notes.length) return; e.preventDefault();
      const cur = S.notes.findIndex(n => S.sel.has(n.id)), nx = D.clamp(cur < 0 ? 0 : cur + (k === 'ArrowRight' ? 1 : -1), 0, S.notes.length - 1);
      S.sel.clear(); S.sel.add(S.notes[nx].id); renderNotePanel(); editor.draw();
    }
    else if (k === 'Delete' || k === 'Backspace') { const sel = selNotes(); if (sel.length) { e.preventDefault(); const all = sel.every(n => n.off); editSel(n => { n.off = !all; }, all ? 'Tuning back on.' : 'Left as sung.'); } }
    else if (k === 'R' && e.shiftKey) { rec ? stopRec(false) : startRec(); }
    else if (k === 's' || k === 'S') splitAtPlayhead();
    else if (k === 'm' || k === 'M') mergeSel();
    else if (k === 'r') resetSel();
    else if (k === 'l' || k === 'L') toggleLoop();
    else if (k === 'b' || k === 'B') toggleAB();
    else if (k === 'k' || k === 'K') toggleMetro();
    else if (k === 'x' || k === 'X') toggleMixer();
    else if (k === ',') skipBar(-1);
    else if (k === '.') skipBar(1);
    else if (k === '[') stepPreset(-1);
    else if (k === ']') stepPreset(1);
    else if (k === '?') $('help').hidden = !$('help').hidden;
    else if (k === '+' || k === '=') editor.zoom(1.4);
    else if (k === '-') editor.zoom(1 / 1.4);
  });
  // Space is the transport everywhere: stop it from also pressing whatever button has focus
  document.addEventListener('keyup', e => { if (e.key === ' ' && e.target && e.target.tagName === 'BUTTON') e.preventDefault(); });
  window.addEventListener('beforeunload', () => { if (S.last) put('state', S.last); });

  applyPreset('pop', null, true);
  buildTune(); buildMix(); buildLab(); renderStack(); renderPresets(); renderNotePanel(); syncAll(); showTime();
  editor.resize();
  restoreSession();
})();
