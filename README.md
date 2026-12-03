# Strum Coach

A browser app I built to practise guitar: it listens through the mic, grades your strumming against the beat, and tells you whether you played the right chord.

![Strumming practice: the arrow strip, timing chart and score](docs/images/strumming.png)

**Live demo:** https://franciscomoralespuente.com/strum (desktop Chrome; allow the mic)

## Features

- **Strumming practice.** Follow a 1- or 2-bar pattern with a metronome and arrow guide, record a take, and get a 0 to 100 timing score with every early, late, missed or extra strum shown on a chart you can replay.
- **Chord practice.** Strum the chord on screen and the app says whether it heard that chord, or names the one it heard instead. Includes 58 chords, a progression mode that times your chord changes, and an optional camera check of finger placement.
- **Listen.** Type a pattern like `D D U U DU U DU U DU` and a synthesized guitar plays it over your chords at your tempo, so you know how it should sound before you play it.
- **Random patterns.** Easy, medium and hard patterns (hard adds accents and slaps), with an option to hear each one first and then play it from memory.

Everything runs in the browser. There is no backend, no account and no paid API, and audio and video never leave the tab.

## How it works

| Part | Approach |
|---|---|
| Timing clock | Clicks, visuals and recording all run on the Web Audio clock. When the mic can hear the count-in clicks, the audio round trip is measured from them on every take; with headphones it is estimated. |
| Strum detection | Band-energy onset detection written from scratch, searching only where the pattern says a strum should be, with thresholds learned from each take. |
| Chord recognition | For each chord, the app predicts the harmonics of every string in its fingering and fits them to the heard spectrum (non-negative least squares). The chord that explains the most sound wins. No trained model. |
| Camera check | MediaPipe hand landmarks are mapped onto the fretboard with a 4-tap setup (a homography), then each fingertip's string and fret is compared with the chord diagram. |

![Listen page playing a pattern](docs/images/listen.gif)

## Quick start

Requires Node 20+ and desktop Chrome.

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # unit and synthetic-audio tests (Vitest)
```

More screenshots: [Chords](docs/images/chords.png), [Listen](docs/images/listen.png).

Full details (every feature, the detection and scoring math, tests, limitations, hosting): [docs/DETAILS.md](docs/DETAILS.md). Research notes: [docs/RESEARCH.md](docs/RESEARCH.md). Plans: [docs/ROADMAP.md](docs/ROADMAP.md).
