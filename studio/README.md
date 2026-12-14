# Auto-Toon

A browser vocal tuner and mini-DAW. Drop in a vocal (or record one), and it reads the pitch, finds the
key, pulls every note into tune, and sets up a vocal chain. Then everything is editable: the notes on a
piano roll, the tuning feel, the mix, and stacked doubles and harmonies.

No build step, no server, no dependencies, nothing uploaded.

**Open it: https://autotoon.vercel.app** (or open `studio/index.html` in Chrome or Edge).

## Using it

1. **+ Vocal** (wav, mp3, m4a, flac, ogg), the red **● REC** to record with the mic, or *Try the demo take*.
2. The key is detected (change it in the top bar, or click the piano keys in **Tune** to allow or forbid
   single notes). Pick a **preset** (59 of them, see below) — or step through them with ‹ › or `[` `]`.
3. **Load beat** to hear the vocal in context. Its tempo and key are read too; the key guess uses both.
4. Edit, then **Export**: full mix, vocal with effects, the dry tuned vocal, or stems (24-bit WAV).
5. **☰ → Save project** (Ctrl+S) writes one `.toon` file with the take, the beat and every setting.

The session (take, beat, every setting and edit) is also kept in the browser and restored on reload.

### Transport

⏮ start · ▶ play · **● REC** · ▾ recording options · ⟲ loop · ♩ metronome (`,` `.` jump a bar)  · the time display (click: minutes ↔ bars.beats) · tempo in BPM (read from the
beat, or typed; drives the click, the bar grid and tempo-locked echoes).

### Recording

- **Hear yourself**: off, dry (lowest delay), **tuned** (live auto-tune with the current key, scale and
  retune speed, ~20–30 ms), or **tuned + FX** (through the whole vocal chain). The take itself is always
  recorded clean and tuned at full quality when you stop. Use headphones.
- **Live mic**: hear yourself tuned without recording — change key, preset or retune speed while you sing.
- **Count-in** of 1 or 2 bars, and the click during recording if you want it.
- **Punch in**: drag a range on the ruler, set the mode to *punch in*, press ●. It plays a little before the
  range, replaces only that part of the take (with crossfades) and stops by itself. Undo brings the old
  part back.
- **Takes**: every take of the session is listed in the recording setup; switch between them.
- With a beat loaded it plays while you sing, and the take is lined up with it (latency compensated).

### Timeline and mixer

- **VOX / BEAT lanes** under the ruler: drag either clip to slide it in time (snaps to 1/16 notes when
  **Snap** is on; Alt = free).
- Drag on the ruler to select a range — it loops, and the **☰** menu works on it: delete the range (closing the
  gap), silence, crop, fade in, fade out, ±3 dB. Every audio edit is undoable.
- **Mixer** (X): faders, pan, mute and solo for the lead, each stack voice, the vocal bus and the beat, plus
  the master, with meters.

### The editor

| do | how |
|---|---|
| play / pause | Space |
| move the playhead | click empty space or the ruler |
| loop | drag on the ruler, or select notes and press L |
| re-pitch a note | drag it up or down (snaps to the scale; hold Alt for free pitch) |
| move by scale step / octave / 10 cents | ↑ ↓ / Shift+↑↓ / Alt+↑↓ |
| move the cut between two notes | drag the line where they touch |
| split / merge | double-click the note (or S at the playhead) / M |
| leave a note as sung | Delete |
| back to automatic | R |
| select several | Shift-click, or drag a box |
| zoom time / pitch | Ctrl+wheel / Alt+wheel |
| hear the untouched take | B |
| undo / redo | Ctrl+Z / Ctrl+Shift+Z |

Grey line = what was sung. Green line = what you will hear. Pink blobs = the notes.

### Tune

- **Retune speed** — how fast pitch is pulled to the note. 0 is the hard-tune snap, 20–60 ms is modern
  pop, 100+ is invisible.
- **Humanize** — relaxes the pull on the held part of long notes; short notes stay tight.
- **Amount** — how much of the correction is applied.
- **Flex** — leaves big bends and slides alone, tunes only what is already near a note.
- **Rap protect** — spoken, sliding syllables (rap, talky lines) keep their own pitch; only held, sung
  notes are tuned. 0% tunes everything (the robot-rap effect). Rap takes are detected on load and get the
  *Rap + tuned melodies* preset.
- **Tracking** — how noisy or breathy a sound may be and still be tuned (strict for vocals pulled out of a
  song with a vocal remover).
- **Voice range** — like Auto-Tune's input type: where the tracker looks, which stops octave jumps.
- **Note glide** — slide time between joined notes (0 = stepped).
- **Vibrato** — scale the singer's own (0–200%), or add a made one (depth, rate, delay).
- **Transpose / Formant / Tuning ref** — move the whole vocal, change throat size, shift the grid off A=440.

Every note can also have its own fine pitch, retune speed, vibrato, formant and volume (**Notes** tab).

### Mix

Auto level → gate → level rider → low cut → de-esser → 4-band EQ → compressor → saturation (tape, tube,
fuzz, bit-crush) → creative filter (phone, radio, underwater, cassette) → width (micro-shift double) →
delay (free or tempo-locked) → reverb (room / plate / hall) → limiter. Delay and reverb can **duck** while
you sing, so they bloom in the gaps. Double-click any control to reset it; every section has a ↺ that puts the section back to the preset, and the top-bar **↺ Reset** clears note edits, puts the sound back, or resets everything.

### Lab (experimental)

- **Dice** — rolls a whole new sound (echo, space, colour, filter, width, gate, sometimes a vocoder or a stack).
- **Vocoder / talkbox** — your words played by a synth: following your tuned melody (talkbox), as a chord
  on every note (the "Hide and Seek" choir), power chords, or a drone on the key note.
- **Rhythm gate** — 16-step pattern locked to the tempo chops the vocal before its echoes, so tails ring on.
- **Wobble** — a slow LFO on the throat size (formant) plus made vibrato: alien.
- **Melody mutator** — re-sing in another mode (minor → major, dorian, phrygian…), flip upside down,
  backwards melody, mutate 30%, octave jumps, diatonic up/down, one-note robot, back to what you sang.
- **Range FX** on a ruler range — reverse, tape stop, 1/16 stutter, reverse-reverb swell into the first word.
- Six **Experimental** presets use them: Talkbox, Vocoder choir, Drone monk, Glitch gate, Alien throat,
  Broken radio choir.

### Presets

59 presets in eleven groups, each setting the tuning feel, the chain and the stack, with a short *why* and a
*think:* reference. Apply everything, or only the tuning, the mix or the stack. Save your own (kept in
the browser, exportable as a file).

| group | presets |
|---|---|
| Experimental | Talkbox, Vocoder choir, Drone monk, Glitch gate, Alien throat, Broken radio choir |
| Natural | Invisible tuning, Ballad, Singer-songwriter, Gospel / worship, Close & dry (bedroom) |
| Pop | Pop polish, Big chorus, K-pop stack, Dance topline, 80s plate, Psych indie double |
| R&B | R&B silk, After-hours R&B, Neo-soul warm, Slow jam harmonies |
| Hip-hop | Rap — upfront, Boom bap, UK drill, Ad-lib phone, Desi hip-hop |
| Trap & melodic | Hard tune, Melodic trap, Space trap, Emo rap, Rage, Baby voice, Pluggnb glide |
| Afro & Latin | Afrobeats smooth, Afro slapback, Reggaeton, Latin trap |
| Desi | Punjabi pop, Bollywood romantic, Sufi / ghazal, Lo-fi reverb |
| Vintage | 50s slapback, 60s double (ADT), 70s soul plate, Cassette lo-fi |
| Creative FX | Robot steps, Prismizer choir, Heartbreak, Underwater, Telephone / radio, Hyperpop, Chipmunk, Pitched up +5, Demon / deep, Bit-crushed robot |
| Utility | Tune only, Mix-ready (no time FX), Spoken / podcast, Demo / scratch vocal |

Where the numbers come from is written at the top of `js/presets.js`: published retune-speed bands
(0 ms hard snap, 0–10 trap, 20–40 pop/R&B, 50+ with Flex for transparent), slapback and doubling times,
genre guides (Afrobeats plate and dotted delays, drill's dry presence, the phone band-pass, the "40"
low-pass), and what producers have said about specific records (Finneas, Illangelo, Jeff Bhasker,
Kevin Parker, the Prismizer). They are starting points for your ears, not anyone's session files.

### Stack

Extra voices made from the take: doubles (detuned, late, panned) and harmonies that follow the key
(3rd above is always a note of the scale) or sit at fixed semitones. Up to eight.

## How it works

| stage | file | what |
|---|---|---|
| pitch tracking | `js/dsp/pitch.js` | YIN difference function by FFT, up to 5 period candidates per 5.8 ms frame, Viterbi path with an unvoiced state (the pYIN idea) |
| notes | `js/dsp/pitch.js` | dynamic program fitting a staircase of scale notes to the pitch line; scoops and slides fold into the note they arrive at |
| key | `js/dsp/core.js` | pitch-class histogram against Krumhansl-Kessler profiles; chroma + onset autocorrelation for the beat's key and tempo |
| correction | `js/dsp/tune.js` | `out = sung + amount × (noteOffset − tracker)`: the offset centres the note, a one-pole tracker removes what is still off at the retune speed |
| resynthesis | `js/dsp/psola.js` | TD-PSOLA: pitch marks placed by period-to-period cross-correlation, two-period grains re-spaced (pitch) and resampled (formant), neighbouring grains blended; unvoiced audio is copied through untouched |
| presets | `js/presets.js` | the library and how a preset is laid over the defaults |
| live tune | `js/livetune.js` | real-time pitch tracking + PSOLA-style shifting in an AudioWorklet, for monitoring |
| mix | `js/mix.js` | stock Web Audio nodes, same graph live and offline; compressor look-ahead is measured so bands, beat and exports line up to the sample |
| editor | `js/editor.js` | canvas piano roll |
| app | `js/app.js` | state, render worker, playback, panels, undo, export, recording, session |

Resynthesis runs in a worker and is cached per voiced phrase, so moving one note re-renders only that
phrase (tens of milliseconds); a global change on a three-minute take takes a second or two per voice.
With the correction off the output is bit-identical to the input.

## Tests

```bash
node studio/test/dsp.test.js
node studio/test/livetune.test.js
node studio/test/presets.test.js
```

Sings a synthetic out-of-tune phrase and checks the tracker against the true pitch, the note and key
detection, transparency at zero correction, and that the resynthesized audio lands on the requested
pitch (re-measured) for natural and hard tuning, ±7 semitone shifts and formant moves.

## Next

Beat maker, comping between takes, note timing edits.
