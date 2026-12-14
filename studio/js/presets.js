/* Auto-Toon — the preset library.
   Every preset sets the tuning feel, the vocal chain and the stack in one go, starting from the chain
   defaults (mix.js) so a preset always sounds the same whatever was set before. Key and scale are kept.

   Where the numbers come from (summarised in `why` on each preset):
   - Retune speed: 0 ms is the classic hard snap (Cher "Believe", T-Pain); 0–10 ms is the trap / rage
     effect; 20–40 ms is where most modern pop and R&B sit; 35–50 ms holds notes but keeps vibrato;
     50+ ms with Flex-Tune is transparent correction (gospel / worship live use 25–50 with Flex).
     Antares, Sweetwater, MusicRadar, Reverb.com and producer guides agree on these bands.
   - Slapback: ~135 ms, no feedback (Sun Studio / Elvis), 90–130 ms for rockabilly, 80–150 ms generally.
     Doubling: delays under ~50 ms read as a second voice, not an echo (Yamaha, Sweetwater).
   - Afrobeats: smoother tuning than trap (≈20–40), tempo-locked 1/4 or dotted-1/8 delay, short plate
     0.8–1.5 s with 30–70 ms pre-delay, tight doubles (Antares Afrobeats guide and engineers' guides).
   - UK drill: dry and in your face, room/plate under 0.8 s, presence 2.5–4 kHz, HPF 80–100 Hz.
   - Phone / ad-lib filter: band-pass ~300 Hz–3 kHz with some drive.
   - "Underwater" (the Drake / Noah "40" Shebib sound): an aggressive low-pass on the vocal, down to a
     few hundred Hz for the deep version.
   - Bedroom-intimate (Billie Eilish / Finneas): largely dry, close, barely tuned; reverb only as a
     separate effect; width from a micro-shift.
   - Prismizer (Bon Iver / Francis and the Lights / Frank Ocean): hard-tuned harmonies stacked from one
     voice (Antares Harmony Engine + Auto-Tune, played from MIDI).
   - "Heartbreak" (808s & Heartbreak): Auto-Tune + distortion + octave, per producer Jeff Bhasker.
   - Hyperpop: 0 ms correction, pitch up ~2 st with a smaller formant shift (~+1.5), distortion.
   - "Baby voice": fast correction with the formant raised +2..+4 st.
   - Pitched-up "Nikes": the vocal is estimated ~5 semitones up (tape-style, so the formant moves too).
   - Tame Impala: Kevin Parker double-tracks nearly every vocal, tape-style echo, room/spring reverb.
   - Desi / South Asian vocals: ornaments (murki, harkat, meend) are fast pitch movement that a hard
     tune flattens, so those presets keep Flex up and retune moderate.
   Numbers are starting points, by ear, not anyone's actual session. */
(function (root) {
  'use strict';

  // voice templates for the stack (mode 'scale' = scale steps, follows the key; 'semi' = fixed semitones)
  const VOICES = {
    dblL: { name: 'Double L', mode: 'semi', amount: 0, cents: -9, formant: -0.15, level: -9, pan: -0.8, delay: 14 },
    dblR: { name: 'Double R', mode: 'semi', amount: 0, cents: 9, formant: 0.15, level: -9, pan: 0.8, delay: 23 },
    tightL: { name: 'Tight dbl L', mode: 'semi', amount: 0, cents: -6, formant: -0.1, level: -12, pan: -0.3, delay: 8 },
    tightR: { name: 'Tight dbl R', mode: 'semi', amount: 0, cents: 6, formant: 0.1, level: -12, pan: 0.3, delay: 12 },
    adtL: { name: 'ADT L', mode: 'semi', amount: 0, cents: -5, formant: 0, level: -6, pan: -1, delay: 26 },
    adtR: { name: 'ADT R', mode: 'semi', amount: 0, cents: 5, formant: 0, level: -6, pan: 1, delay: 31 },
    third: { name: '3rd above', mode: 'scale', amount: 2, cents: 4, formant: 0.5, level: -11, pan: -0.6, delay: 9 },
    thirdDn: { name: '3rd below', mode: 'scale', amount: -2, cents: -4, formant: -0.4, level: -11, pan: 0.6, delay: 11 },
    fifth: { name: '5th above', mode: 'scale', amount: 4, cents: 3, formant: 0.8, level: -13, pan: 0.5, delay: 12 },
    sixthDn: { name: '6th below', mode: 'scale', amount: -5, cents: -3, formant: -0.6, level: -12, pan: -0.5, delay: 13 },
    octUp: { name: 'Octave up', mode: 'semi', amount: 12, cents: 0, formant: 1.5, level: -15, pan: 0, delay: 6 },
    octDn: { name: 'Octave down', mode: 'semi', amount: -12, cents: 0, formant: -1.5, level: -10, pan: 0, delay: 6 },
    custom: { name: 'Voice', mode: 'semi', amount: 0, cents: 0, formant: 0, level: -10, pan: 0, delay: 10 }
  };

  const CATS = ['Experimental', 'Natural', 'Pop', 'R&B', 'Hip-hop', 'Trap & melodic', 'Afro & Latin', 'Desi', 'Vintage', 'Creative FX', 'Utility'];

  const P = (o) => Object.assign({ tune: {}, mix: {}, voices: [] }, o);
  const LIST = [
    // ---------------- Natural ----------------
    P({ id: 'invisible', cat: 'Natural', name: 'Invisible tuning',
      desc: 'Centres notes, leaves every scoop, slide and vibrato alone. Nobody hears the tuner.',
      why: 'Slow retune (120 ms) + Flex so only near-misses are touched; amount below 100% keeps the character.',
      tune: { speech: 0.9, retune: 120, humanize: 0.6, flex: 0.45, amount: 0.85, vibrato: 1 },
      mix: { comp: { thresh: -20, ratio: 2.5, makeup: 2.5 }, eq: { mudG: -1.5, presG: 1.5, airG: 2 }, delay: { on: false }, reverb: { type: 'room', decay: 0.9, level: -20 } } }),
    P({ id: 'ballad', cat: 'Natural', name: 'Ballad', ref: 'piano ballads, slow pop',
      desc: 'Held notes sit dead centre but keep their vibrato; long plate and a soft quarter-note echo.',
      why: '70 ms retune with humanize holds sustained notes without flattening vibrato; slower compressor attack keeps consonants.',
      tune: { speech: 0.8, retune: 70, humanize: 0.6, flex: 0.3, vibrato: 1.1 },
      mix: { comp: { thresh: -22, ratio: 3, attack: 12, release: 180, makeup: 3.5 }, eq: { lowG: 1, presG: 1.5, airG: 3 },
        delay: { sync: '1/4', time: 500, fb: 0.25, tone: 3000, level: -22, duck: 0.5 }, reverb: { type: 'plate', decay: 2.6, pre: 40, level: -15, duck: 0.2 } } }),
    P({ id: 'acoustic', cat: 'Natural', name: 'Singer-songwriter', ref: 'acoustic guitar + voice',
      desc: 'Warm, close and honest. Light tuning, small room, no obvious effects.',
      why: 'A touch of low shelf for chest, gentle 3:1 compression, room under a second.',
      tune: { speech: 0.85, retune: 90, humanize: 0.5, flex: 0.35, amount: 0.9 },
      mix: { hpf: { freq: 80 }, comp: { thresh: -21, ratio: 3, attack: 10, makeup: 3 }, eq: { lowG: 1.5, mudG: -2, presG: 1, airG: 2 }, delay: { on: false }, reverb: { type: 'room', decay: 1.1, level: -19 } } }),
    P({ id: 'worship', cat: 'Natural', name: 'Gospel / worship', ref: 'church, live worship',
      desc: 'Runs and melisma survive; the long notes land. Big hall.',
      why: 'Retune 35 ms with heavy Flex — the setting worship engineers use live — so fast runs pass through.',
      tune: { speech: 0.7, retune: 35, humanize: 0.5, flex: 0.55, vibrato: 1 },
      mix: { comp: { thresh: -24, ratio: 4, makeup: 4 }, eq: { presG: 2, airG: 3 }, delay: { on: false }, reverb: { type: 'hall', decay: 2.8, pre: 30, level: -14, duck: 0.2 } } }),
    P({ id: 'intimate', cat: 'Natural', name: 'Close & dry (bedroom)', ref: 'Billie Eilish, bedroom pop',
      desc: 'Whisper-close and almost dry, like she is next to your ear. Barely tuned.',
      why: 'Finneas keeps vocals largely dry for intimacy and rarely corrects pitch; proximity warmth, fast heavy compression, lots of air, a micro-shift for width instead of reverb.',
      tune: { speech: 0.9, retune: 110, humanize: 0.6, flex: 0.5, amount: 0.75 },
      mix: { hpf: { freq: 75 }, deess: { thresh: -33 }, eq: { lowG: 2, mudG: -1, presG: 1, airG: 4.5 }, comp: { thresh: -27, ratio: 4, attack: 3, release: 90, makeup: 6.5 },
        width: { on: true, amt: 0.3 }, delay: { on: false }, reverb: { type: 'room', decay: 0.6, level: -27 } } }),

    // ---------------- Pop ----------------
    P({ id: 'pop', cat: 'Pop', name: 'Pop polish', ref: 'radio pop',
      desc: 'Clean, bright, in tune. Two doubles, plate and a ducked echo. The all-rounder.',
      why: 'Retune 25 ms sits in the 20–40 ms band most pop uses; doubles 14/23 ms late, ±9 cents, panned wide.',
      tune: { speech: 0.6, retune: 25, humanize: 0.35 },
      mix: { comp: { thresh: -24, ratio: 4, makeup: 5 }, eq: { presG: 2.5, airG: 4 }, delay: { level: -20, duck: 0.5 }, reverb: { type: 'plate', decay: 1.6, level: -15 } },
      voices: ['dblL', 'dblR'] }),
    P({ id: 'popwide', cat: 'Pop', name: 'Big chorus', ref: 'stadium pop choruses',
      desc: 'Huge and wide: doubles, a third above, a quiet octave, dotted-eighth echo.',
      why: 'Stacking doubles and a harmony is how choruses lift over verses; dotted-1/8 delay ducked under the words so it only fills the gaps.',
      tune: { speech: 0.55, retune: 20, humanize: 0.3 },
      mix: { comp: { thresh: -25, ratio: 4, makeup: 5 }, eq: { mudG: -2.5, presG: 2.5, airG: 4.5 }, width: { on: true, amt: 0.35 },
        delay: { sync: '1/8d', fb: 0.3, level: -18, duck: 0.6 }, reverb: { type: 'plate', decay: 1.8, pre: 30, level: -15, duck: 0.3 } },
      voices: ['dblL', 'dblR', 'third', { k: 'octUp', level: -19 }] }),
    P({ id: 'kpop', cat: 'Pop', name: 'K-pop stack', ref: 'K-pop idol vocals',
      desc: 'Bright, tight, flawless. Tight doubles near the centre, harmonies further out.',
      why: 'K-pop leans on stacking: doubles ±10 ms, panned ~30%, harmonies ~60%; fast tuning and a lot of top end.',
      tune: { speech: 0.5, retune: 15, humanize: 0.2 },
      mix: { comp: { thresh: -26, ratio: 4, attack: 4, makeup: 6 }, eq: { mudG: -2.5, presG: 3, presF: 4500, airG: 5 }, deess: { thresh: -33 },
        delay: { sync: '1/8', fb: 0.2, level: -21, duck: 0.6 }, reverb: { type: 'plate', decay: 1.4, level: -16 } },
      voices: ['tightL', 'tightR', 'third', 'thirdDn'] }),
    P({ id: 'edm', cat: 'Pop', name: 'Dance topline', ref: 'EDM / house vocals',
      desc: 'Pinned to the grid, compressed hard, long washes that duck out of the way.',
      why: 'Dance vocals sit on top of loud drops: fast retune, 6:1 compression, delay and reverb ducked so the words stay clear.',
      tune: { speech: 0.45, retune: 10, humanize: 0.15 },
      mix: { hpf: { freq: 120 }, comp: { thresh: -28, ratio: 6, attack: 3, makeup: 7 }, eq: { mudG: -3, presG: 3, airG: 5 }, width: { on: true, amt: 0.3 },
        delay: { sync: '1/4', fb: 0.35, level: -16, duck: 0.7 }, reverb: { type: 'hall', decay: 2.4, level: -14, duck: 0.5 } },
      voices: ['tightL', 'tightR'] }),
    P({ id: 'eighties', cat: 'Pop', name: '80s plate', ref: '80s pop, synthwave',
      desc: 'Big shiny plate, quarter-note echo, a bit of shimmer. Retro but polished.',
      why: '80s records put a long, bright plate and a tempo echo right on the lead; short pre-delay so it blooms from the word.',
      tune: { speech: 0.6, retune: 40, humanize: 0.4 },
      mix: { comp: { thresh: -23, ratio: 4, makeup: 4 }, eq: { presG: 2, airG: 3 }, width: { on: true, amt: 0.35 },
        delay: { sync: '1/4', fb: 0.3, level: -18, tone: 4500 }, reverb: { type: 'plate', decay: 2.8, pre: 10, tone: 9000, level: -11 } } }),
    P({ id: 'indie', cat: 'Pop', name: 'Psych indie double', ref: 'Tame Impala',
      desc: 'Double-tracked, warm tape echo, washed but not drowned.',
      why: 'Kevin Parker double-tracks nearly every vocal and uses a tape-style echo plus room/spring reverb; doubles here are nearly as loud as the lead.',
      tune: { speech: 0.7, retune: 60, humanize: 0.5, flex: 0.3 },
      mix: { hpf: { freq: 120 }, eq: { airG: 1.5, presG: 1.5, mudG: -2 }, sat: { on: true, drive: 0.35, mode: 'tape' },
        delay: { time: 380, fb: 0.35, tone: 2500, level: -16 }, reverb: { type: 'room', decay: 1.3, pre: 15, level: -16 } },
      voices: [{ k: 'dblL', level: -5, pan: -0.55 }, { k: 'dblR', level: -5, pan: 0.55 }] }),

    // ---------------- R&B ----------------
    P({ id: 'rnb', cat: 'R&B', name: 'R&B silk', ref: 'modern R&B',
      desc: 'Smooth, glossy, notes glide into each other. A third above sweetens the line.',
      why: 'Moderate 35 ms retune with note glide keeps runs liquid; airy top, plate, harmony panned off-centre.',
      tune: { speech: 0.6, retune: 35, humanize: 0.5, flex: 0.2, vibrato: 1.1, glide: 40 },
      mix: { comp: { thresh: -22, ratio: 3.5, makeup: 4 }, eq: { lowG: 1, presG: 1.5, airG: 4 }, delay: { time: 420, level: -19, duck: 0.5 }, reverb: { type: 'plate', decay: 2.1, level: -13 } },
      voices: ['third', 'dblL', 'dblR'] }),
    P({ id: 'darkrnb', cat: 'R&B', name: 'After-hours R&B', ref: 'The Weeknd',
      desc: 'Dark, wet and cinematic: saturated lead, long hall with a late start, low octave.',
      why: 'Illangelo used saturation (Little Radiator / Decapitator), Auto-Tune EFX and tape echo on the lead; hall with 35–55 ms pre-delay and quiet, dark echoes.',
      tune: { speech: 0.5, retune: 15, humanize: 0.2, vibrato: 0.8 },
      mix: { sat: { on: true, drive: 0.35, mode: 'tube' }, eq: { mudG: -3, presG: 2.5, airG: 3.5 }, comp: { thresh: -24, ratio: 4, makeup: 5 },
        delay: { sync: '1/4', fb: 0.3, tone: 2500, level: -20, duck: 0.5 }, reverb: { type: 'hall', decay: 2.6, pre: 45, tone: 6000, level: -13 } },
      voices: [{ k: 'dblL', level: -12 }, { k: 'dblR', level: -12 }, { k: 'octDn', level: -16 }] }),
    P({ id: 'neosoul', cat: 'R&B', name: 'Neo-soul warm', ref: 'D\'Angelo, Erykah Badu',
      desc: 'Loose and human. Thick low mids, slow optical-style compression, small room.',
      why: 'Neo-soul celebrates pitch bends, so retune is slow with lots of Flex; slow attack/release imitates an LA-2A.',
      tune: { speech: 0.8, retune: 90, humanize: 0.6, flex: 0.45, vibrato: 1.2 },
      mix: { sat: { on: true, drive: 0.3, mode: 'tape' }, eq: { lowG: 2, mudG: -1, presG: 1, airG: 1 }, comp: { thresh: -22, ratio: 3, attack: 15, release: 260, makeup: 3.5 },
        delay: { on: false }, reverb: { type: 'room', decay: 1.3, level: -18 } } }),
    P({ id: 'slowjam', cat: 'R&B', name: 'Slow jam harmonies', ref: '90s R&B groups',
      desc: 'Three-part harmony under the lead, warm hall. Instant group sound.',
      why: 'Scale-aware 3rd above, 6th below and a 5th make a stacked triad that always stays in key.',
      tune: { speech: 0.6, retune: 30, humanize: 0.4, vibrato: 1 },
      mix: { comp: { thresh: -23, ratio: 3.5, makeup: 4 }, eq: { lowG: 1, presG: 1.5, airG: 3 }, delay: { on: false }, reverb: { type: 'hall', decay: 2.2, level: -13 } },
      voices: ['third', 'sixthDn', { k: 'fifth', level: -15 }] }),

    // ---------------- Hip-hop ----------------
    P({ id: 'rapdry', cat: 'Hip-hop', name: 'Rap — upfront', ref: 'modern rap lead',
      desc: 'Loud, clear, in your face. Fast compression, presence, almost no space.',
      why: 'Rap leads sit dry on top of the beat: 1176-style fast attack around 4–5:1, presence at ~3 kHz, de-essing so it can be loud without hurting.',
      tune: { speech: 0.95, retune: 120, amount: 0.5, humanize: 0.5 },
      mix: { hpf: { freq: 100 }, deess: { thresh: -33 }, eq: { mudG: -3, presG: 3, presF: 3200, airG: 3 }, comp: { thresh: -28, ratio: 5, attack: 3, release: 80, makeup: 7 },
        sat: { on: true, drive: 0.2, mode: 'tape' }, delay: { sync: '1/8', fb: 0.1, level: -26, duck: 0.7 }, reverb: { type: 'room', decay: 0.7, level: -24 } } }),
    P({ id: 'raptune', cat: 'Hip-hop', name: 'Rap + tuned melodies', ref: 'MC Stan, Drake, modern rap',
      desc: 'Bars stay natural; every held, sung note gets the modern auto-tune pull. The default for rap takes.',
      why: 'Engineers tune rap by leaving spoken lines alone and correcting the sung notes. Rap protect does that automatically: short gliding syllables keep their own pitch, held notes snap at 10 ms.',
      tune: { speech: 0.9, tracking: 0.45, retune: 10, humanize: 0.15, vibrato: 0.6 },
      mix: { hpf: { freq: 100 }, deess: { thresh: -33 }, eq: { mudG: -3, presG: 3, presF: 3200, airG: 3 }, comp: { thresh: -28, ratio: 5, attack: 3, release: 80, makeup: 7 },
        sat: { on: true, drive: 0.2, mode: 'tape' }, delay: { sync: '1/8', fb: 0.2, level: -22, duck: 0.7 }, reverb: { type: 'plate', decay: 1.0, level: -22, duck: 0.4 } },
      voices: [{ k: 'tightL', level: -16 }, { k: 'tightR', level: -16 }] }),
    P({ id: 'boombap', cat: 'Hip-hop', name: 'Boom bap', ref: '90s New York rap',
      desc: 'Gritty and mid-forward, a dark quarter echo, no shine.',
      why: 'Old-school chains were console + compressor, no air boost; a little tube grit and a dark echo for space.',
      tune: { speech: 1, amount: 0, retune: 200 },
      mix: { hpf: { freq: 110 }, eq: { lowG: 1, mudG: -2, presG: 2, airG: -2 }, comp: { thresh: -26, ratio: 4, attack: 5, makeup: 6 }, sat: { on: true, drive: 0.3, mode: 'tube' },
        delay: { sync: '1/4', fb: 0.15, tone: 2000, level: -24 }, reverb: { type: 'room', decay: 0.8, level: -22 } } }),
    P({ id: 'drill', cat: 'Hip-hop', name: 'UK drill', ref: 'Central Cee, UK drill',
      desc: 'Dry, aggressive, clear even on fast flows. Tiny room, quick echo.',
      why: 'Drill vocals stay dry (reverb under 0.8 s), firm presence at 2.5–4 kHz, HPF 80–100 Hz, broad de-essing.',
      tune: { speech: 0.85, retune: 20, amount: 0.7, humanize: 0.2 },
      mix: { hpf: { freq: 95 }, deess: { thresh: -34 }, eq: { mudG: -3, presG: 3.5, presF: 3200, airG: 2 }, comp: { thresh: -28, ratio: 6, attack: 2, release: 70, makeup: 7 },
        delay: { sync: '1/8', fb: 0.1, level: -26, duck: 0.7 }, reverb: { type: 'room', decay: 0.7, level: -22 } } }),
    P({ id: 'adlib', cat: 'Hip-hop', name: 'Ad-lib phone', ref: 'trap ad-libs',
      desc: 'Thin, crunchy phone-speaker sound for ad-libs and hooks you want to stand apart.',
      why: 'Band-pass ~300 Hz–3 kHz with drive is the classic phone/ad-lib treatment; an eighth echo throws it around.',
      tune: { speech: 0.3, retune: 5, humanize: 0 },
      mix: { filter: { on: true, lo: 300, hi: 3000, res: 3 }, sat: { on: true, drive: 0.45, mode: 'fuzz' }, comp: { thresh: -26, ratio: 6, makeup: 5 },
        delay: { sync: '1/8', fb: 0.25, level: -18 }, reverb: { on: false } } }),
    P({ id: 'desirap', cat: 'Hip-hop', name: 'Desi hip-hop', ref: 'Indian hip-hop',
      desc: 'Upfront rap with a lightly tuned hook voice and an eighth echo.',
      why: 'Same dry rap chain, with fast-ish tuning so sung hooks lock without hurting the bars.',
      tune: { speech: 0.8, retune: 12, amount: 0.8, humanize: 0.2 },
      mix: { hpf: { freq: 100 }, eq: { mudG: -3, presG: 3, airG: 3 }, comp: { thresh: -27, ratio: 5, attack: 3, makeup: 6.5 }, sat: { on: true, drive: 0.2 },
        delay: { sync: '1/8', fb: 0.2, level: -21, duck: 0.6 }, reverb: { type: 'plate', decay: 1.0, level: -20 } } }),

    // ---------------- Trap & melodic ----------------
    P({ id: 'hard', cat: 'Trap & melodic', name: 'Hard tune — the snap', ref: 'T-Pain',
      desc: 'Instant, robotic note jumps. The effect everyone knows.',
      why: 'Retune 0 with no humanize snaps each frame to the nearest scale note; vibrato flattened.',
      tune: { speech: 0.2, retune: 0, humanize: 0, vibrato: 0 },
      mix: { comp: { thresh: -26, ratio: 5, makeup: 6 }, eq: { presG: 3, airG: 5 }, delay: { level: -16, fb: 0.35 }, reverb: { type: 'plate', decay: 1.9, level: -14 } },
      voices: ['dblL', 'dblR'] }),
    P({ id: 'trap', cat: 'Trap & melodic', name: 'Melodic trap', ref: 'Lil Baby, Gunna, Future',
      desc: 'Locked, smooth-robotic lead, crunch, quarter echo into a hall.',
      why: 'Trap producers run 0–10 ms retune; the chain is tune → delay → reverb with the echo doing a lot of the work.',
      tune: { speech: 0.35, retune: 3, humanize: 0, vibrato: 0.35 },
      mix: { comp: { thresh: -26, ratio: 5, makeup: 6 }, eq: { mudG: -3, presG: 3, airG: 5 }, sat: { on: true, drive: 0.22 },
        delay: { sync: '1/4', fb: 0.4, level: -14, duck: 0.4 }, reverb: { type: 'hall', decay: 2.6, level: -13 } },
      voices: ['dblL', 'dblR'] }),
    P({ id: 'space', cat: 'Trap & melodic', name: 'Space trap', ref: 'Travis Scott / Mike Dean',
      desc: 'Psychedelic: hard tune drenched in long echoes and a huge hall, octave underneath.',
      why: 'On those records the delay does as much as the pitch correction: tune first, then delay, then reverb. Octave layers thicken the lead.',
      tune: { speech: 0.3, retune: 0, humanize: 0, vibrato: 0.3 },
      mix: { sat: { on: true, drive: 0.3, mode: 'tube' }, eq: { mudG: -3, presG: 2.5, airG: 4 }, comp: { thresh: -26, ratio: 5, makeup: 6 }, width: { on: true, amt: 0.3 },
        delay: { sync: '1/4', fb: 0.45, tone: 2800, level: -13, duck: 0.4 }, reverb: { type: 'hall', decay: 3.5, pre: 40, level: -11, duck: 0.2 } },
      voices: [{ k: 'octDn', level: -14 }, { k: 'dblL', level: -12 }, { k: 'dblR', level: -12 }] }),
    P({ id: 'emo', cat: 'Trap & melodic', name: 'Emo rap', ref: 'Juice WRLD, The Kid LAROI',
      desc: 'Emotional, tuned but not robotic, bright and wide with a dotted echo.',
      why: 'Emo-rap guides cite retune 10–25 ms, no humanize, Flex on, minor key; a 1176-style 4:1 fast compressor.',
      tune: { speech: 0.45, retune: 15, humanize: 0, flex: 0.15 },
      mix: { eq: { lowG: 1, presG: 2.5, airG: 4 }, comp: { thresh: -26, ratio: 4, attack: 3, release: 60, makeup: 6 }, sat: { on: true, drive: 0.25 },
        delay: { sync: '1/8d', fb: 0.3, level: -17, duck: 0.5 }, reverb: { type: 'hall', decay: 2.2, level: -14 } },
      voices: [{ k: 'dblL', level: -11 }, { k: 'dblR', level: -11 }] }),
    P({ id: 'rage', cat: 'Trap & melodic', name: 'Rage', ref: 'Playboi Carti era rage beats',
      desc: 'Blown-out, hard-snapped and loud, with an octave on top.',
      why: 'Rage vocals use 0–5 ms retune and heavy distortion; high-pass high so the 808s keep the low end.',
      tune: { speech: 0.2, retune: 0, humanize: 0, vibrato: 0 },
      mix: { hpf: { freq: 150 }, sat: { on: true, drive: 0.55, mode: 'fuzz' }, eq: { mudG: -3, presG: 4, airG: 5 }, comp: { thresh: -30, ratio: 8, attack: 2, makeup: 7 },
        delay: { sync: '1/8', fb: 0.25, level: -17 }, reverb: { type: 'hall', decay: 2.0, level: -15 } },
      voices: [{ k: 'octUp', level: -16 }, 'dblL', 'dblR'] }),
    P({ id: 'babyvoice', cat: 'Trap & melodic', name: 'Baby voice', ref: 'Playboi Carti "baby voice"',
      desc: 'Same notes, smaller throat: high, squeaky and cartoonish.',
      why: 'Fast correction plus a +2..+4 semitone formant shift; pitch stays where it was sung.',
      tune: { speech: 0.3, retune: 5, humanize: 0, formant: 3 },
      mix: { hpf: { freq: 140 }, eq: { presG: 3, airG: 4 }, comp: { thresh: -26, ratio: 5, makeup: 6 }, delay: { sync: '1/8', fb: 0.2, level: -19 }, reverb: { type: 'plate', decay: 1.4, level: -17 } } }),
    P({ id: 'pluggnb', cat: 'Trap & melodic', name: 'Pluggnb glide', ref: 'pluggnb, melodic underground',
      desc: 'Soft and dreamy: tuned tight but notes slide, a third above, long plate.',
      why: 'Fast retune with note glide gives the gliding auto-tune sound; harmony and echoes make it lush.',
      tune: { speech: 0.4, retune: 5, humanize: 0.1, glide: 25 },
      mix: { sat: { on: true, drive: 0.2 }, eq: { presG: 2, airG: 4.5 }, comp: { thresh: -25, ratio: 4, makeup: 5 },
        delay: { sync: '1/4', fb: 0.35, level: -16, duck: 0.5 }, reverb: { type: 'plate', decay: 2.2, level: -13 } },
      voices: [{ k: 'third', level: -14 }, 'dblL', 'dblR'] }),

    // ---------------- Afro & Latin ----------------
    P({ id: 'afro', cat: 'Afro & Latin', name: 'Afrobeats smooth', ref: 'Wizkid, Burna Boy, Rema, Tems',
      desc: 'Smooth tuning, tight doubles, dotted echo that bounces with the groove, short plate.',
      why: 'Afrobeats runs smoother correction than trap (≈20–40 ms) with humanize, tempo-locked 1/4 or dotted-1/8 delay, plate 0.8–1.5 s with 30–70 ms pre-delay.',
      tune: { speech: 0.55, retune: 30, humanize: 0.4, flex: 0.1 },
      mix: { eq: { presG: 2, airG: 4.5 }, comp: { thresh: -24, ratio: 4, makeup: 5 },
        delay: { sync: '1/8d', fb: 0.3, level: -17, duck: 0.5 }, reverb: { type: 'plate', decay: 1.1, pre: 50, level: -15 } },
      voices: ['tightL', 'tightR'] }),
    P({ id: 'afroslap', cat: 'Afro & Latin', name: 'Afro slapback', ref: 'Afro-fusion',
      desc: 'Close slap echo that thickens the lead, plus a short plate.',
      why: 'Afro engineers\' guides put a ~90–110 ms slap behind the lead and keep the reverb short.',
      tune: { speech: 0.6, retune: 25, humanize: 0.4 },
      mix: { eq: { presG: 2, airG: 4 }, comp: { thresh: -24, ratio: 4, makeup: 5 },
        delay: { time: 100, fb: 0.05, tone: 4000, level: -17, wide: true }, reverb: { type: 'plate', decay: 1.0, pre: 40, level: -17 } },
      voices: ['tightL', 'tightR'] }),
    P({ id: 'reggaeton', cat: 'Afro & Latin', name: 'Reggaeton', ref: 'Bad Bunny, J Balvin',
      desc: 'Auto-tune worn proudly, bright reverb, eighth-note echo.',
      why: 'Reggaeton leans into the tuner rather than hiding it; the lead reverb is noticeably bright and fed by an eighth echo.',
      tune: { speech: 0.4, retune: 10, humanize: 0.1 },
      mix: { eq: { mudG: -2, presG: 3, airG: 5 }, comp: { thresh: -26, ratio: 5, makeup: 6 },
        delay: { sync: '1/8', fb: 0.25, level: -19, duck: 0.6 }, reverb: { type: 'plate', decay: 1.5, pre: 25, tone: 10000, level: -15 } },
      voices: [{ k: 'dblL', level: -13 }, { k: 'dblR', level: -13 }] }),
    P({ id: 'latintrap', cat: 'Afro & Latin', name: 'Latin trap', ref: 'Anuel AA, Myke Towers',
      desc: 'Darker and harder: snap tune, crunch, octave under, long hall.',
      why: 'Same backbone as trap (0 ms, delay → reverb) with a lower, darker voice from the octave layer.',
      tune: { speech: 0.3, retune: 0, humanize: 0, vibrato: 0.3 },
      mix: { sat: { on: true, drive: 0.3, mode: 'tube' }, eq: { mudG: -3, presG: 2.5, airG: 3 }, comp: { thresh: -27, ratio: 5, makeup: 6 },
        delay: { sync: '1/4', fb: 0.35, level: -16, duck: 0.5 }, reverb: { type: 'hall', decay: 2.6, level: -14 } },
      voices: [{ k: 'octDn', level: -15 }, 'dblL', 'dblR'] }),

    // ---------------- Desi ----------------
    P({ id: 'punjabi', cat: 'Desi', name: 'Punjabi pop', ref: 'AP Dhillon, Diljit Dosanjh',
      desc: 'Modern and polished but the murkis survive. Wide echo, big hall.',
      why: 'Fast ornaments (murki, harkat) get flattened by a hard tune, so retune is quick but Flex is high; quarter echo + hall for the anthemic space.',
      tune: { speech: 0.6, retune: 20, humanize: 0.3, flex: 0.4 },
      mix: { eq: { presG: 2.5, airG: 4 }, comp: { thresh: -24, ratio: 4, makeup: 5 },
        delay: { sync: '1/4', fb: 0.3, level: -17, duck: 0.5 }, reverb: { type: 'hall', decay: 2.2, level: -14 } },
      voices: [{ k: 'dblL', level: -13 }, { k: 'dblR', level: -13 }] }),
    P({ id: 'bollywood', cat: 'Desi', name: 'Bollywood romantic', ref: 'Arijit Singh-style ballads',
      desc: 'Lush and sweet: gentle tuning that keeps the meend and vibrato, long hall.',
      why: 'Slower retune with lots of Flex keeps the slides (meend) and ornaments; long hall with pre-delay is the filmy sound.',
      tune: { speech: 0.7, retune: 45, humanize: 0.5, flex: 0.45, vibrato: 1.1 },
      mix: { eq: { lowG: 1, presG: 1.5, airG: 4 }, comp: { thresh: -23, ratio: 3.5, attack: 10, makeup: 4 },
        delay: { sync: '1/4', fb: 0.3, level: -20, duck: 0.5 }, reverb: { type: 'hall', decay: 2.8, pre: 40, level: -12, duck: 0.2 } } }),
    P({ id: 'sufi', cat: 'Desi', name: 'Sufi / ghazal', ref: 'qawwali, ghazal, classical-leaning',
      desc: 'Almost untouched: the gamak, taans and microtones stay. Deep, long hall.',
      why: 'Classical styles use pitches between the Western notes on purpose; amount is low and Flex high so only real misses move.',
      tune: { speech: 0.9, retune: 160, humanize: 0.7, flex: 0.65, amount: 0.6 },
      mix: { comp: { thresh: -20, ratio: 2.5, attack: 15, makeup: 2.5 }, eq: { lowG: 1, presG: 1, airG: 2.5 }, delay: { on: false }, reverb: { type: 'hall', decay: 3.4, pre: 35, level: -13 } } }),
    P({ id: 'lofidesi', cat: 'Desi', name: 'Lo-fi reverb', ref: 'slowed + reverb edits',
      desc: 'Soft, dusty and drowned in reverb. Highs rolled off like an old cassette.',
      why: 'Band-limited (150 Hz–5 kHz) with tape saturation and a very long, loud reverb is the lo-fi edit sound.',
      tune: { speech: 0.6, retune: 30, humanize: 0.4, flex: 0.3, formant: -0.5 },
      mix: { filter: { on: true, lo: 150, hi: 5000, res: 0 }, sat: { on: true, drive: 0.45, mode: 'tape' }, comp: { thresh: -24, ratio: 4, makeup: 4 },
        delay: { sync: '1/4', fb: 0.3, tone: 1800, level: -20 }, reverb: { type: 'hall', decay: 3.6, pre: 20, tone: 4000, level: -10 } } }),

    // ---------------- Vintage ----------------
    P({ id: 'slapback', cat: 'Vintage', name: '50s slapback', ref: 'Elvis at Sun Studio',
      desc: 'One quick echo right behind the voice, no tail. Rockabilly instantly.',
      why: 'The Sun Studio slap: ~135 ms, zero feedback, tape-darkened; almost no reverb.',
      tune: { speech: 0.85, retune: 120, amount: 0.6, humanize: 0.6 },
      mix: { eq: { lowG: 1, presG: 2, airG: 0 }, sat: { on: true, drive: 0.25, mode: 'tube' }, comp: { thresh: -22, ratio: 4, makeup: 4 },
        delay: { time: 135, fb: 0, tone: 3000, level: -13, wide: false }, reverb: { type: 'room', decay: 0.8, level: -24 } } }),
    P({ id: 'adt', cat: 'Vintage', name: '60s double (ADT)', ref: 'the Beatles at Abbey Road',
      desc: 'Artificial double tracking: two slightly late, slightly detuned copies spread hard left and right.',
      why: 'Under ~50 ms a delayed copy reads as a second performance; ADT ran a varying tape delay of tens of ms. Chamber-style room.',
      tune: { speech: 0.85, retune: 100, amount: 0.6, humanize: 0.6 },
      mix: { sat: { on: true, drive: 0.2, mode: 'tube' }, eq: { presG: 2, airG: 1 }, comp: { thresh: -22, ratio: 4, attack: 10, makeup: 4 },
        delay: { on: false }, reverb: { type: 'room', decay: 1.4, level: -16 } },
      voices: ['adtL', 'adtR'] }),
    P({ id: 'soul70', cat: 'Vintage', name: '70s soul plate', ref: 'Motown / Philly soul',
      desc: 'Warm tube colour, slow compressor, a classic plate. Untuned feel.',
      why: 'Soul vocals of the era: no tuner (so slow retune and Flex), optical-style compression, plate reverb.',
      tune: { speech: 0.85, retune: 110, humanize: 0.6, flex: 0.5, amount: 0.75 },
      mix: { sat: { on: true, drive: 0.25, mode: 'tube' }, eq: { lowG: 1.5, presG: 1.5, airG: 1 }, comp: { thresh: -22, ratio: 4, attack: 20, release: 220, makeup: 4 },
        delay: { on: false }, reverb: { type: 'plate', decay: 2.2, pre: 20, level: -14 } } }),
    P({ id: 'tape', cat: 'Vintage', name: 'Cassette lo-fi', ref: 'bedroom lo-fi, demos',
      desc: 'Bandwidth of an old tape deck, soft saturation, a dark echo.',
      why: 'Cassette rolls off below ~200 Hz and above ~5–6 kHz; tape saturation and a dark echo finish it.',
      tune: { speech: 0.7, retune: 40, humanize: 0.4 },
      mix: { filter: { on: true, lo: 200, hi: 5500, res: 1 }, sat: { on: true, drive: 0.5, mode: 'tape' }, comp: { thresh: -24, ratio: 4, makeup: 4 },
        delay: { sync: '1/4', fb: 0.3, tone: 1800, level: -20 }, reverb: { type: 'room', decay: 1.0, level: -16 } } }),

    // ---------------- Creative FX ----------------
    P({ id: 'robot', cat: 'Creative FX', name: 'Robot steps', ref: 'Cher "Believe"',
      desc: 'Slides turn into steps; every note is a perfect, glassy pitch.',
      why: 'Retune 0 with nothing humanized: where the singer slides between notes, the output jumps from scale note to scale note instead of gliding — the 1998 effect.',
      tune: { speech: 0, retune: 0, humanize: 0, vibrato: 0, flex: 0 },
      mix: { comp: { thresh: -24, ratio: 4, makeup: 5 }, eq: { presG: 2.5, airG: 4 }, width: { on: true, amt: 0.3 }, delay: { sync: '1/8d', fb: 0.25, level: -20 }, reverb: { type: 'plate', decay: 1.8, level: -14 } } }),
    P({ id: 'prism', cat: 'Creative FX', name: 'Prismizer choir', ref: 'Bon Iver, Francis and the Lights, Frank Ocean',
      desc: 'One voice becomes a glassy hard-tuned choir.',
      why: 'The Prismizer stacks hard-tuned harmonies of the same voice (Harmony Engine + Auto-Tune from MIDI). Here: hard tune plus four scale harmonies.',
      tune: { speech: 0.1, retune: 0, humanize: 0, vibrato: 0 },
      mix: { comp: { thresh: -24, ratio: 4, makeup: 4 }, eq: { mudG: -2, presG: 2, airG: 3.5 }, delay: { on: false }, reverb: { type: 'hall', decay: 2.6, level: -13 } },
      voices: [{ k: 'third', level: -9 }, { k: 'fifth', level: -10 }, { k: 'thirdDn', level: -10 }, { k: 'octDn', level: -11, pan: 0.2 }, { k: 'sixthDn', level: -12 }] }),
    P({ id: 'heartbreak', cat: 'Creative FX', name: 'Heartbreak', ref: 'Kanye West, 808s & Heartbreak',
      desc: 'Cold, distorted and lonely: snap tune, fuzz, an octave below.',
      why: 'Jeff Bhasker described the album\'s vocal as Auto-Tune + distortion + octave.',
      tune: { speech: 0.1, retune: 0, humanize: 0, vibrato: 0 },
      mix: { sat: { on: true, drive: 0.45, mode: 'fuzz' }, eq: { mudG: -2, presG: 2, airG: 2 }, comp: { thresh: -26, ratio: 5, makeup: 5 },
        delay: { sync: '1/4', fb: 0.3, level: -18 }, reverb: { type: 'hall', decay: 2.5, level: -14 } },
      voices: [{ k: 'octDn', level: -8 }] }),
    P({ id: 'underwater', cat: 'Creative FX', name: 'Underwater', ref: 'Drake / Noah "40" Shebib',
      desc: 'Muffled, distant, late-night. Like the vocal is in the next room.',
      why: 'The 40 sound is an aggressive low-pass on the vocal — a few hundred Hz for the deep version — with long ambience.',
      tune: { speech: 0.6, retune: 25, humanize: 0.3 },
      mix: { filter: { on: true, lo: 20, hi: 700, res: 4 }, comp: { thresh: -24, ratio: 4, makeup: 6 }, eq: { airG: 0, presG: 0 },
        delay: { sync: '1/4', fb: 0.35, tone: 1500, level: -17 }, reverb: { type: 'hall', decay: 2.8, tone: 3000, level: -12 } } }),
    P({ id: 'phone', cat: 'Creative FX', name: 'Telephone / radio', ref: 'intros, skits, bridges',
      desc: 'Small speaker: thin, mid-only, a little broken.',
      why: 'Band-pass 300 Hz–3 kHz with drive; no reverb so it sounds like a device, not a room.',
      tune: { speech: 0.6, retune: 30, humanize: 0.3 },
      mix: { filter: { on: true, lo: 320, hi: 3200, res: 4 }, sat: { on: true, drive: 0.5, mode: 'fuzz' }, comp: { thresh: -26, ratio: 6, makeup: 6 },
        eq: { airG: 0, presG: 2, presF: 1800 }, delay: { on: false }, reverb: { on: false } } }),
    P({ id: 'hyperpop', cat: 'Creative FX', name: 'Hyperpop', ref: '100 gecs, glaive',
      desc: 'Pitched up, snapped, crushed and bright. Maximalist.',
      why: 'Hyperpop guides: 0 ms correction, +2 st pitch with a smaller +1.5 st formant shift, distortion, lots of top.',
      tune: { speech: 0.1, retune: 0, humanize: 0, vibrato: 0, transpose: 2, formant: 1.5 },
      mix: { hpf: { freq: 150 }, sat: { on: true, drive: 0.5, mode: 'fuzz' }, eq: { mudG: -3, presG: 4, airG: 6 }, comp: { thresh: -30, ratio: 8, attack: 2, makeup: 7 },
        delay: { sync: '1/16', fb: 0.3, level: -18 }, reverb: { type: 'plate', decay: 1.2, level: -16 } },
      voices: [{ k: 'octUp', level: -12 }] }),
    P({ id: 'chipmunk', cat: 'Creative FX', name: 'Chipmunk / nightcore', ref: 'nightcore edits',
      desc: 'Higher and tinier: up a fourth with a much smaller throat.',
      why: 'Raising pitch and formant together (+5 st / +6 st) is what speeding a tape up does to a voice.',
      tune: { speech: 0.3, retune: 10, humanize: 0, transpose: 5, formant: 6 },
      mix: { hpf: { freq: 160 }, eq: { presG: 2, airG: 3 }, comp: { thresh: -25, ratio: 4, makeup: 5 }, delay: { sync: '1/8', fb: 0.2, level: -20 }, reverb: { type: 'plate', decay: 1.3, level: -17 } } }),
    P({ id: 'pitchup', cat: 'Creative FX', name: 'Pitched up +5', ref: 'Frank Ocean "Nikes"',
      desc: 'Up five semitones, tape-style: higher, younger, dreamlike.',
      why: 'The "Nikes" vocal is estimated at about five semitones up; tape-style means formant moves with the pitch.',
      tune: { speech: 0.5, retune: 40, humanize: 0.4, transpose: 5, formant: 5 },
      mix: { eq: { presG: 1.5, airG: 3 }, comp: { thresh: -23, ratio: 3.5, makeup: 4 }, delay: { sync: '1/4', fb: 0.3, level: -20 }, reverb: { type: 'hall', decay: 2.6, level: -13 } } }),
    P({ id: 'demon', cat: 'Creative FX', name: 'Demon / deep', ref: 'horror-core, dark trap',
      desc: 'Low, huge and menacing: the lead dropped with a bigger throat and an octave under it.',
      why: 'Formant down makes the voice sound physically bigger; an octave-down layer and distortion make it inhuman.',
      tune: { speech: 0.4, retune: 10, humanize: 0, transpose: -3, formant: -3 },
      mix: { sat: { on: true, drive: 0.35, mode: 'tube' }, eq: { lowG: 2, mudG: -2, presG: 2, airG: 0 }, comp: { thresh: -26, ratio: 5, makeup: 6 },
        delay: { sync: '1/4', fb: 0.3, tone: 2000, level: -18 }, reverb: { type: 'hall', decay: 3.0, level: -14 } },
      voices: [{ k: 'octDn', level: -6, formant: -3 }] }),
    P({ id: 'crushed', cat: 'Creative FX', name: 'Bit-crushed robot', ref: 'video-game, glitch',
      desc: 'Hard tune into a crunchy low-bit-depth sound.',
      why: 'Retune 0 for flat robotic pitch, then amplitude quantisation for the 8-bit grain.',
      tune: { speech: 0, retune: 0, humanize: 0, vibrato: 0, formant: -0.8 },
      mix: { sat: { on: true, drive: 0.55, mode: 'crush' }, filter: { on: true, lo: 120, hi: 7000, res: 2 }, comp: { thresh: -24, ratio: 5, makeup: 5 },
        delay: { sync: '1/16', fb: 0.3, level: -18 }, reverb: { type: 'room', decay: 0.8, level: -20 } } }),

    // ---------------- Experimental (the Lab tools) ----------------
    P({ id: 'talkbox', cat: 'Experimental', name: 'Talkbox', ref: 'Roger Troutman, Daft Punk',
      desc: 'Your words played by a synth that follows your tuned melody. Funk robot.',
      why: 'A talkbox puts a synth through the singer\'s mouth; a vocoder fed with the tuned melody as carrier is the studio version. Consonants mixed back for clarity.',
      tune: { speech: 0, retune: 0, humanize: 0, vibrato: 0 },
      mix: { vocoder: { on: true, carrier: 'melody', wave: 'sawtooth', oct: 0, level: 0, dry: -60, sib: -8 }, comp: { thresh: -24, ratio: 4, makeup: 5 }, eq: { presG: 2, airG: 3 },
        delay: { sync: '1/8d', fb: 0.25, level: -20 }, reverb: { type: 'plate', decay: 1.4, level: -17 } } }),
    P({ id: 'vocchoir', cat: 'Experimental', name: 'Vocoder choir', ref: 'Imogen Heap "Hide and Seek"',
      desc: 'Every sung note becomes a full chord of your own voice-shaped synth. Hymn from another planet.',
      why: 'That record is a vocoder/harmonizer (the NPR correction), not Auto-Tune: the voice shapes a chord. Here each note gets its scale triad as carrier.',
      tune: { speech: 0.2, retune: 10, humanize: 0.2 },
      mix: { vocoder: { on: true, carrier: 'triad', wave: 'sawtooth', oct: 0, level: 0, dry: -60, sib: -12 }, comp: { thresh: -24, ratio: 3, makeup: 3 }, eq: { mudG: -2, airG: 3 },
        delay: { on: false }, reverb: { type: 'hall', decay: 3.2, pre: 30, level: -12 } } }),
    P({ id: 'monk', cat: 'Experimental', name: 'Drone monk', ref: 'ambient, dark techno vocals',
      desc: 'Words carved into a low drone on the key note. Hypnotic, ritual.',
      why: 'A drone carrier (root, fifth, octave below) ignores the melody completely, so only the rhythm and vowels of the words survive.',
      tune: { speech: 0, retune: 0, humanize: 0 },
      mix: { vocoder: { on: true, carrier: 'drone', wave: 'sawtooth', oct: 0, level: -3, dry: -26, sib: -14 }, sat: { on: true, drive: 0.3, mode: 'tube' },
        delay: { sync: '1/4', fb: 0.45, tone: 1800, level: -16 }, reverb: { type: 'hall', decay: 4.5, level: -11 } } }),
    P({ id: 'glitch', cat: 'Experimental', name: 'Glitch gate', ref: 'trance gates, glitch-hop',
      desc: 'The vocal chopped into a sixteenth-note pattern with the echoes ringing through the holes.',
      why: 'A tempo-locked gate before the time effects: the cuts are hard but the dotted echo and plate fill them in rhythm.',
      tune: { speech: 0.3, retune: 0, humanize: 0, vibrato: 0 },
      mix: { tgate: { on: true, steps: [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0], rate: '1/16', depth: 1, smooth: 3 }, comp: { thresh: -26, ratio: 5, makeup: 6 }, eq: { presG: 3, airG: 4 },
        delay: { sync: '1/8d', fb: 0.4, level: -15 }, reverb: { type: 'plate', decay: 1.8, level: -14 } },
      voices: [{ k: 'octUp', level: -16 }] }),
    P({ id: 'alien', cat: 'Experimental', name: 'Alien throat', ref: 'sci-fi, experimental pop',
      desc: 'The throat slowly grows and shrinks while the pitch warbles. Not quite human.',
      why: 'A slow LFO on the formant (±2.5 st at 0.3 Hz) changes the apparent size of the singer; fast made vibrato on top.',
      tune: { speech: 0.2, retune: 0, humanize: 0, vibrato: 0, fmDepth: 2.5, fmRate: 0.3, vibDepth: 45, vibRate: 6.8, vibDelay: 120 },
      mix: { sat: { on: true, drive: 0.3, mode: 'crush' }, width: { on: true, amt: 0.5 }, eq: { presG: 2, airG: 4 },
        delay: { sync: '1/8', fb: 0.35, level: -18 }, reverb: { type: 'hall', decay: 3.0, level: -13 } },
      voices: [{ k: 'octDn', level: -14, formant: -2 }] }),
    P({ id: 'chopwob', cat: 'Experimental', name: 'Broken radio choir', ref: 'hyperpop, digicore',
      desc: 'Phone-filtered triad vocoder, chopped in 32nds, with a wobbling throat. Maximum weird.',
      why: 'Stacks three Lab tools: chord vocoder for harmony, a band-pass for the broken-speaker tone, a fast gate for the glitch.',
      tune: { speech: 0.1, retune: 0, humanize: 0, fmDepth: 1.5, fmRate: 1.2 },
      mix: { vocoder: { on: true, carrier: 'triad', wave: 'square', oct: 0, level: -9, dry: -20, sib: -14 }, filter: { on: true, lo: 400, hi: 4200, res: 5 },
        tgate: { on: true, steps: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1], rate: '1/32', depth: 0.9, smooth: 2 }, sat: { on: true, drive: 0.4, mode: 'fuzz' },
        delay: { sync: '1/16', fb: 0.3, level: -18 }, reverb: { type: 'room', decay: 1.2, level: -16 } } }),

    // ---------------- Utility ----------------
    P({ id: 'dry', cat: 'Utility', name: 'Tune only — no effects', desc: 'Just the tuning. Nothing else touches the sound.',
      why: 'For checking the tuning on its own or sending to another DAW.',
      tune: { speech: 0.6, retune: 25, humanize: 0.35 },
      mix: { hpf: { on: false }, deess: { on: false }, eq: { on: false }, comp: { on: false }, delay: { on: false }, reverb: { on: false } } }),
    P({ id: 'mixready', cat: 'Utility', name: 'Mix-ready (no time FX)', desc: 'Tuned, cleaned and levelled, with no echo or reverb — hand it to a mix engineer.',
      why: 'Engineers want corrective processing printed and time effects left to them.',
      tune: { speech: 0.7, retune: 30, humanize: 0.4 },
      mix: { comp: { thresh: -22, ratio: 3, makeup: 3.5 }, eq: { presG: 1.5, airG: 2 }, delay: { on: false }, reverb: { on: false } } }),
    P({ id: 'spoken', cat: 'Utility', name: 'Spoken / podcast', desc: 'Voice-over: no tuning, gate between sentences, levels evened out, clear and close.',
      why: 'Speech is not tuned; a gate and a level rider do the heavy lifting, then a broadcast-style EQ.',
      tune: { speech: 1, amount: 0, retune: 200 },
      mix: { gate: { on: true, thresh: -50, range: 18 }, rider: { on: true, amt: 0.6 }, hpf: { freq: 80 }, eq: { mudG: -3, presG: 2, airG: 2 },
        comp: { thresh: -24, ratio: 3, makeup: 4 }, delay: { on: false }, reverb: { on: false } } }),
    P({ id: 'guide', cat: 'Utility', name: 'Demo / scratch vocal', desc: 'Quick and flattering for writing sessions: tuned, a little room, nothing fancy.',
      why: 'Enough polish to judge the song, nothing that takes time to tweak.',
      tune: { speech: 0.6, retune: 25, humanize: 0.35 },
      mix: { delay: { on: false }, reverb: { type: 'room', decay: 1.0, level: -18 } } })
  ];

  // keys of the gate/rider and the levels are kept when a preset is applied (they are about the take, not the sound)
  const KEEP_MIX = ['vocal', 'lead', 'beat', 'master', 'input'];

  function voiceFrom(item) {
    const o = typeof item === 'string' ? { k: item } : item;
    const v = Object.assign({}, VOICES[o.k]);
    for (const k of Object.keys(o)) if (k !== 'k') v[k] = o[k];
    return v;
  }

  /* apply(preset, state, scope): returns { tune, mix, voices } to use.
     scope: 'all' | 'tune' | 'mix' | 'stack'. state: { tune, mix, voices, defaultTune(), defaultMix() } */
  function build(preset, cur, defTune, defMix, scope) {
    scope = scope || 'all';
    const out = { tune: cur.tune, mix: cur.mix, voices: cur.voices };
    if (scope === 'all' || scope === 'tune') {
      const keep = { key: cur.tune.key, scale: cur.tune.scale, custom: cur.tune.custom, ref: cur.tune.ref };
      out.tune = Object.assign(defTune(), keep, preset.tune);
      if (preset.tune.transpose == null) out.tune.transpose = 0;
    }
    if (scope === 'all' || scope === 'mix') {
      const m = defMix();
      const pm = JSON.parse(JSON.stringify(preset.mix || {}));
      for (const k of Object.keys(pm)) Object.assign(m[k], pm[k]);
      for (const k of KEEP_MIX) m[k] = Object.assign({}, cur.mix[k]);
      if (!preset.mix || !preset.mix.gate) m.gate = Object.assign({}, cur.mix.gate);
      if (!preset.mix || !preset.mix.rider) m.rider = Object.assign({}, cur.mix.rider);
      out.mix = m;
    }
    if (scope === 'all' || scope === 'stack') out.voices = (preset.voices || []).map(voiceFrom);
    return out;
  }

  // one-line summary of what a preset does, for the browser
  function summary(p) {
    const t = Object.assign({ retune: 25, humanize: 0.35, amount: 1 }, p.tune), m = p.mix || {}, bits = [];
    bits.push(t.amount === 0 ? 'no tuning' : t.retune === 0 ? 'hard 0 ms' : 'retune ' + t.retune + ' ms');
    if (t.transpose) bits.push((t.transpose > 0 ? '+' : '') + t.transpose + ' st');
    if (t.formant) bits.push('formant ' + (t.formant > 0 ? '+' : '') + t.formant);
    if (m.filter && m.filter.on) bits.push('filter ' + (m.filter.lo > 30 ? m.filter.lo + '–' : '<') + (m.filter.hi >= 1000 ? (m.filter.hi / 1000) + 'k' : m.filter.hi));
    if (m.sat && m.sat.on) bits.push(m.sat.mode || 'tape');
    const d = Object.assign({ on: true, sync: 'off', time: 340 }, m.delay);
    if (d.on) bits.push('echo ' + (d.sync !== 'off' ? d.sync : d.time + ' ms'));
    const r = Object.assign({ on: true, type: 'plate', decay: 1.6 }, m.reverb);
    if (r.on) bits.push(r.type + ' ' + r.decay + ' s');
    if (m.vocoder && m.vocoder.on) bits.push('vocoder ' + m.vocoder.carrier);
    if (m.tgate && m.tgate.on) bits.push('gate ' + m.tgate.rate);
    if (t.fmDepth) bits.push('wobble');
    if (p.voices && p.voices.length) bits.push(p.voices.length + (p.voices.length > 1 ? ' voices' : ' voice'));
    return bits.join(' · ');
  }

  root.MachinePresets = { LIST, CATS, VOICES, build, summary, voiceFrom };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MachinePresets;
})(typeof self !== 'undefined' ? self : globalThis);
