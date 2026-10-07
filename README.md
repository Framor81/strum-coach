# Strum Coach

A browser app for two kinds of guitar practice:

1. **Strumming:** follow a strum pattern with a synchronized metronome and big arrow guide, record a take, and get a transparent timing grade with replayable evidence of each mistake.
2. **Chords:** a chord appears with a fingering diagram. Strum it whenever you're ready, and a local model listens and says whether it was the right chord. It's untimed and endless, with an optional hidden-fingering test mode.

Everything runs locally in the browser. There are no accounts, no backend and no paid APIs. Audio and video never leave the tab.

## Quick start

Requirements: Node 20+ and desktop Chrome.

```bash
npm install
npm run dev        # http://localhost:5173
```

```bash
npm test           # unit + synthetic-audio tests (Vitest)
npm run build      # type-check and build static files into dist/
```

`dist/` is a static site. Host it anywhere that serves **https**: browsers only allow mic and camera on https or `localhost`.

## The app

Five pages in the left sidebar:

- **Strumming:** one calm screen.
  - Pick the pattern, tempo and length in the control bar.
  - The main card shows the bar counter, progress, beat dots and the arrow strip: down strokes green, up strokes red (or amber/blue), ghost strokes as dashed outline arrows, and the current stroke highlighted.
  - **Start take** asks for the mic (and optional camera), runs a ~10 s calibration the first time, then gives a giant 4 → 1 count-in and records. **Preview** plays the guide without recording, with live tempo changes.
  - The Camera and Microphone cards show framing ("Hand visible") and the input level. After a take, **Last take** shows the score, timing, missed and extra counts, a per-position timing chart, top feedback and an evidence thumbnail.
- **Chords:** chord practice.
  - **Diagrams:** each chord is drawn as a standard chart, with ○ for an open string, ✕ for "don't play", and dots where fingers go, numbered and coloured per finger (index blue, middle green, ring amber, pinky purple). Barres are drawn as bars.
  - **Rotation:** pick exactly which chords appear (31 chords: majors, minors, 7ths, maj7s, m7s, sus/add), or let it choose **N random chords**. Order is shuffle or in order.
  - **Saved sets:** save the current selection under a name. "My list" (A, Amaj7/AM7, Dmaj7, D7, Em) is included; add your own, e.g. a set per song.
  - **The loop:** a chord appears → it waits as long as you like for a strum → about 0.8 s later you get ✓ correct, ✗ "sounded more like Dmaj7", or ? "not sure, strum again". It also shows which chord notes it heard or missed, and which string didn't seem to ring. Auto-advance after a correct chord is optional.
  - **Hide fingering:** the diagram stays hidden until you've been graded.
  - **Session stats:** correct, accuracy, best streak and per-chord accuracy. "Not sure" attempts don't count against you.
- **Sessions:** full review of each strumming take in this tab (up to 10): evidence grid, flagged events, segment replay with an overlaid timeline, audio findings vs camera observations, scoring breakdown, download and delete.
- **Patterns:** strum pattern presets plus an editor (click a position to toggle strum/ghost), with explanations and preview.
- **Settings:** metronome sound, pitch, volume and "&" click; visual flash; arrow colours; camera and mirror; calibration; latency adjustment; and a **beep/flash sync check** for output delay the browser doesn't report (e.g. Bluetooth headphones).

**Persistence:** takes and chord-session stats live only in the tab's memory and are gone after a refresh. Settings, chosen chords and saved chord sets are kept in `localStorage`.

## Why this stack

The project started empty, so it uses the lightest setup that keeps the signal processing testable: **Vite + TypeScript, no UI framework, no runtime dependencies**. All DSP and models (FFT, strum detection, grading, chord recognition, motion analysis) are plain TypeScript in `src/core/`. It runs in both the browser and Node, so Vitest checks it against synthetic audio.

## How it works

| Concern | Approach |
|---|---|
| Timing | Everything runs on the `AudioContext` clock. A take's clicks are scheduled up front, sample-accurately. Visuals follow the *audible* clock (the later of `getOutputTimestamp()` and the reported output latency, plus any delay set in the sync check), drawn ~25 ms ahead to cover display latency, and switch on instantly so they land with the beep. |
| Recording | An `AudioWorklet` captures raw mono PCM stamped with `currentFrame`. Browser echo cancellation, noise suppression and AGC are disabled. Chord practice streams the same capture continuously into a 4 s ring buffer. |
| Latency | Expected strum time = scheduled click + speaker output delay + mic input delay (reported, else 10 ms assumed) + sync-check delay + optional manual adjustment. |
| Click rejection | Clicks are Gaussian-windowed sine tones (Low 880/659 Hz by default, Medium, or High). The strum detector ignores ±350 Hz around them and their 2nd harmonics. |
| Strum detection | Log band-energy flux (≈10.7 ms frames, 2.7 ms hop, ~300 Hz bands). Each band is compared with its own maximum over the previous ~30 ms, so beating strings don't trigger. **Background noise always comes from moments you aren't playing:** calibration, the pre-roll/count-in, or quiet stretches, never from the ringing guitar. A re-strum over ringing strings counts if it rises ≥ 2 dB or has a strong spectral attack. |
| Chord recognition | Analysis by synthesis (details below). |
| Video | `MediaRecorder` video is aligned to the raw capture by cross-correlating its audio track. If that fails, it falls back to the recorder start time, and the UI says so. |
| Camera motion | Frame differencing at 160×120 inside a movable "strumming zone": motion energy and the vertical centroid of changed pixels, per frame. |

### Chord recognition model

When a strum is heard, the model analyses the ringing chord 80–750 ms after the attack:

1. **Spectrum:** average magnitude spectrum (16k-point FFT, ≈3 Hz resolution, 70 Hz–4.5 kHz), square-root compressed, broadband floor removed.
2. **Prediction per chord:** each sounding string of the chord's fingering predicts a comb of harmonic peaks at its exact (slightly stretched) frequencies.
3. **Fit:** per-string loudnesses are fitted with non-negative least squares. **Score = fraction of the spectrum the chord explains**, minus 0.03 for each chord note that clearly didn't ring. (Notes hidden under another string's overtones are exempt, since they can't be confirmed either way.)
4. **Tuning:** tried from −45 to +45 cents, so a slightly out-of-tune guitar still matches.
5. **Verdict:**
   - **correct:** the shown chord scores best (or within 0.005 of best) and explains ≥ 35% of the sound
   - **wrong:** another chord scores > 0.02 higher; the app names it
   - **unsure:** anything in between

It's a hand-built model, not a trained network, so its reasoning is inspectable. The "heard notes" display comes from the same fit across all guitar notes.

## Strumming score

- **Matching:** each detected attack belongs to the nearest eighth-note position (within half an eighth). Each expected strum takes at most one attack. Other attacks are **double** extras, and attacks at ghost positions are **hits on a ghost**. Ghost positions never count as missed.
- **On-time window:** `±clamp(20% of an eighth note, 30 ms, 70 ms)`, which scales with tempo.
- **Score** = `100 × max(0, (onTime + 0.5 × (early + late) − 0.5 × extras) / expectedStrums)`.
- **Detection confidence is separate from the score.** If strums are less than 8 dB above the noise, the audio is nearly silent, there are implausibly few or many attacks, or audio is missing, the take is **not graded** and the reasons are shown.

## Verification

`npm test` runs 72 tests on controlled, synthesized input: Karplus–Strong strings, room noise, metronome bleed and detuning.

**Strumming:**
- Drift-free scheduling and tempo changes.
- Correct on-time / early / late / missed / ghost-hit / double outcomes, tempo-scaled windows and latency compensation.
- Ghost strokes are never missed.
- The detector finds every strum within 10 ms with click bleed at all three pitches.
- **Soft upstrokes over strings that keep ringing** are all detected (regression test for the "ringing raises the level" issue).
- Silent and noisy takes are refused, and interrupted takes are graded on completed bars.
- Camera motion analysis and A/V alignment are tested too.

**Chords:**
- Every chord shape sounds exactly its intended notes, and every fretted string has a finger.
- All 31 chords are recognised clean, and on an out-of-tune (−35 cents), noisy guitar.
- Within your list (A, Amaj7, Dmaj7, D7, Em), every wrong chord is judged **wrong**, never accepted.
- Room noise gives "unsure"; a muted B string is noticed and named.
- **Listener:** waits for the strum, hears a **re-strum while the previous chord still rings** (including a softer one), and ignores a ringing tail when nothing new is strummed.
- **Full decision matrix** (31 chords played × 31 expected, four tuning/noise conditions): the right chord is never rejected as wrong (at worst "not sure"), and wrong chords are falsely accepted in ≤ 7 of 930 cases. Those are acoustically near-identical shapes: G / G7 / Gmaj7, C / Cadd9, and occasionally minor vs major when strings are ±10 cents out of tune. The app says when two chords are too close to tell apart.

**Browser end-to-end** (Chrome, via the harness):
- Scripted strumming mistakes are detected as scripted (e.g. late +94 vs +95 ms).
- Video frames line up with audio events within about 1–1.5 frames.
- Chord practice grades virtual strums ✓ / ✗ ("sounded more like Amaj7") 0.7–0.9 s after the strum, including a correct re-strum over a still-ringing wrong chord.

**Harness:** `http://localhost:5173/?harness` replaces the mic and camera with a scripted virtual guitarist that runs through the real pipeline. The Chords page gains "virtual strum" buttons. A banner is always shown, and the harness is never used in normal practice.

## Limitations (honest list)

- **Tuned on synthetic audio.** Real guitars, rooms and mics vary. Both the strum detector and the chord model were validated on synthesized strings, not recordings of your guitar. Expect occasional "not sure" results, and tell me what you see.
- **Chord recognition limits:** some shapes are nearly indistinguishable by sound alone (G / G7 / Gmaj7, C / Cadd9). Strings whose note is an overtone of another string (e.g. the high e in A) can't be confirmed silent. Very out-of-tune guitars (> 45 cents) won't match. The app recognises the chords in its library only.
- **Song chord sets** aren't built in. Make a set for each song you're learning in the chord picker.
- **Rhythm grading doesn't check chords,** and audio can't tell down from up strokes.
- **Latency is estimated, not loop-measured.** Use the sync check for Bluetooth headphones.
- **Camera analysis is a heuristic, not hand tracking.** Low-confidence observations are labeled uncertain.
- **Desktop Chrome** is the target. Takes aren't stored after refresh. Strumming supports 4/4 with eighth-note subdivisions only.
