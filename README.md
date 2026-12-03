# Strum Coach

A browser app I built to practice guitar: it listens through the mic, grades your strumming against the beat, and tells you whether you played the right chord.

![Strumming practice: the arrow strip, timing chart and score](docs/images/strumming.png)

**Live demo:** https://franciscomoralespuente.com/strum

Works best in desktop Chrome with a mic and headphones. Nothing is uploaded: audio and video stay in your browser, and there is no account or backend.

## What it does

- **Strumming practice.** Follow a 1- or 2-bar pattern with a metronome and arrow guide, record a take, and get a 0 to 100 timing score. Every early, late, missed or extra strum is marked on a chart you can replay.
- **Chord practice.** Strum the chord on screen and the app says whether it heard that chord, or names the one it heard instead. It has 58 chords, a progression mode that times your chord changes, and an optional camera check of finger placement.
- **Listen.** Type a pattern like `D D U U DU U DU U DU` and a synthesized guitar plays it over your chords at your tempo, so you hear how it should sound before you play it.
- **Random patterns.** Easy, medium and hard patterns (hard adds accents and slaps), with an option to hear each one first and then play it from memory.

## How to use it

1. Open the demo in desktop Chrome and allow the microphone when asked. Headphones keep the click out of the recording.
2. **Strumming:** pick a pattern and tempo, then press **Start take**. The first take runs a short calibration (stay quiet, then strum four times). Turn **Grading** off to just play along.
3. **Chords:** pick chords or a progression, press **Start chord practice** (or **Start progression**), and strum each chord when you are ready. There is no timer.
4. **Listen:** type a pattern and your chords, then press **Play**.

![Listen page playing a pattern](docs/images/listen.gif)

## How it works

| Part | Approach |
|---|---|
| Timing clock | Clicks, visuals and recording all run on the Web Audio clock. When the mic can hear the count-in clicks, the audio round trip is measured from them on every take; with headphones it is estimated. |
| Strum detection | Band-energy onset detection written from scratch, searching only where the pattern says a strum should be, with thresholds learned from each take. |
| Chord recognition | For each chord, the app predicts the harmonics of every string in its fingering and fits them to the heard spectrum (non-negative least squares). The chord that explains the most sound wins. No trained model. |
| Camera check | MediaPipe hand landmarks are mapped onto the fretboard with a 4-tap setup (a homography), then each fingertip's string and fret is compared with the chord diagram. |
| Listen guitar | A physical model of plucked strings (Karplus-Strong with fractional-delay tuning), voiced from the real chord shapes, with body resonances and a small room. No samples. |

## Engineering notes

- About 9,000 lines of TypeScript with no UI framework. The only runtime dependency is MediaPipe. The signal processing (FFT, onset detection, chord fitting, the guitar model) is in `src/core` and runs in both the browser and Node.
- 137 Vitest tests check it against synthesized audio with known answers: strum timing, chord identity, detuning, room noise and metronome bleed. A built-in test harness (`?harness`) replaces the mic and camera with a scripted virtual guitarist, so the whole app can be checked end to end in a browser.
- Real recordings changed the design. In two takes a minute apart, the measured audio latency was 63 ms and 94 ms while the browser reported 72 ms both times, so the app now measures it on every take. Reworking detection on those takes raised one score from 58 to 90.

## Limitations

- Detection is tuned on synthesized audio and a small number of real takes, so expect occasional "not sure" results on a new guitar or room.
- Strumming supports 4/4 with eighth notes. Takes are kept only until you refresh.
- The camera finger check is a beta and needs a clear view of the fretting hand.

## Run it locally

Requires Node 20+.

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # Vitest
npm run build   # static site in dist/, served from /strum/
```

```
src/core   signal processing, grading, chord model, guitar synth (no browser APIs)
src/app    audio engine, mic and camera, session state
src/ui     pages and components
tests      Vitest tests on synthesized audio
```

More screenshots: [Chords](docs/images/chords.png), [Listen](docs/images/listen.png). Every feature, the scoring math, test details and hosting steps: [docs/DETAILS.md](docs/DETAILS.md). Research notes: [docs/RESEARCH.md](docs/RESEARCH.md). Plans: [docs/ROADMAP.md](docs/ROADMAP.md).
