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
  - **Rotation:** pick exactly which chords appear, or let it choose **N random chords**. The library has 58 chords: open and barre majors and minors, 7ths, maj7s, m7s, 6ths, sus/add, power chords, and slash chords (thumb-over shapes such as D/F# show a **T** marker). Order is shuffle, in order, or **Focus weak**, which shows chords you miss more often more often, using your all-time results kept in this browser.
  - **Saved sets:** save the current selection under a name. "My list" (A, Amaj7/AM7, Dmaj7, D7, Em) is included; add your own, e.g. a set per song.
  - **The loop:** a chord appears → it waits as long as you like for a strum → about 0.8 s later you get ✓ correct, ✗ "sounded more like Dmaj7", or ? "not sure, strum again". It also shows which chord notes it heard or missed, and which string didn't seem to ring. Auto-advance after a correct chord is optional.
  - **Hide fingering:** the diagram stays hidden until you've been graded.
  - **Progression mode:** switch from *Single chords* to *Progression* and play a sequence in order, looping. Start from a preset (I–V–vi–IV in G/C/D, 50s, I–IV–V, Am–F–C–G, ii–V–I, 12-bar blues in A, Canon in D, or your A → Amaj7 → Dmaj7 → D7 → Em list), or build your own: add any chord, reorder, remove, repeat chords, and save it under a name. The stage shows the whole progression, marking each chord ✓ (first try), ↻ (after a retry) or skipped, plus an **Up next** diagram so you can prepare the change. It moves on as soon as it hears the right chord, and times each **change** (from one correct strum to the next). Stats show your average change, clean loops (every chord right first time), best loop time, and your **slowest changes** so you know which transition to drill. Still untimed: pauses over 15 s aren't counted as slow changes.
  - **Camera finger check (beta):** MediaPipe's hand tracker runs in the browser. After a one-time 4-tap fretboard setup (nut and 5th fret, on the low E and high e strings), the app estimates which string and fret each fingertip is on, and adds a camera verdict next to the audio one, e.g. "ring finger looks like it's on the e string, fret 2 (should be B string, fret 2)". Only your **fretting hand** is tracked and drawn; the strumming hand is ignored (choose left or right for the hand on the neck). Grading still comes from the sound. The ~8 MB model downloads once from Google and video stays in the browser.
  - **Session stats:** correct, accuracy, best streak and per-chord accuracy. "Not sure" attempts don't count against you.
- **Listen:** hear what a pattern should sound like before you play it. Type it with D and U (e.g. `D D U U DU U DU U DU`), set the tempo, and type the chords (`A A Amaj7 Dmaj7 D7`; names like AM7 or Eminor work too). A synthesized acoustic guitar plays it on loop using the real chord shapes (a physical model, no samples: strings tuned to within a fraction of a cent, two vibration planes per string, a pick-shaped attack with scrape noise, guitar-body resonances and a small stereo room; `npx vite-node scripts/render-listen.ts out.wav` renders it to a file). **Sound:** Acoustic or Electric (a clean, mellow neck-pickup tone through a small amp with a slow chorus wave and a bigger reverb, in the spirit of wave to earth or Malcolm Todd), each Warm (default), Medium or Bright, level-matched so switching doesn't jump in volume: downstrokes hit every sounded string low→high, upstrokes catch the top strings high→low and softer, and beat 1 is slightly accented. The arrows and the current/next chord follow along, and tempo changes apply while it plays. Letters are placed by hand direction (down on the counts, up on the "&"s), so `D D` automatically gets a silent upstroke between: the strip shows exactly how it was read. Choose eighth notes or sixteenths, how long each chord lasts (one pass of the pattern, or 1/2/4 bars), the click, and the guitar volume. Presets come from the Patterns page and the chord progressions.
- **Sessions:** full review of each strumming take in this tab (up to 10): evidence grid, flagged events, segment replay with an overlaid timeline, audio findings vs camera observations, scoring breakdown, download and delete.
- **Grading on/off (Strumming):** switch **Grading** off for plain practice. **▶ Start practice** plays the guide with a count-in; nothing is recorded or scored and the mic isn't used.
- **Random patterns (Strumming):** **🎲 New** at **Easy / Medium / Hard**, with the next pattern shown as **Up next** (**Use it now →**). In plain practice it can move on by itself every 4 or 8 bars, exactly on a bar line, with a countdown.
  - **Easy:** one bar, downs and ups only, always a standard pattern (four downs, D DU D DU, eighths, D DU U DU…).
  - **Medium:** downs and ups only, usually two bars, with syncopation (skipped downbeats); bar 2 varies bar 1. "D D U U DU U DU U DU" is in this pool.
  - **Hard:** two bars that don't just repeat, more syncopation, **accents** (">": hit harder, usually on an "&"), and in about 60% of patterns **slaps** ("X": chop the strings with the strumming hand) on 2 and 4.
  - For timing and grading, accents and slaps count as ordinary strums. Listen plays them too: type `X` for a slap and `>` before a letter for an accent, e.g. `D XU >U DU`.
- **Guitar while you practise (Strumming):** **Guitar: Off / Play along / Example first** plays the Listen guitar in time with the guide (in plain practice or Preview, never while recording). It uses the chords and sound set on Listen, moving to the next chord each time the pattern comes round. **Play along** strums every stroke with you. **Example first** plays each new pattern for 2 bars ("🎧 Listen"), then goes quiet ("Your turn") so you play it from memory until the next random pattern takes over. Pattern switches are decided on the audio scheduling clock, so the guitar plays the new pattern from its first stroke.
- **Random on Listen:** the same Easy / Medium / Hard generator with 🎲 and Up next. The next pattern takes over after 1, 2 or 4 loops, exactly on the loop boundary. **Hear it, then your turn** mutes the guitar on every other loop (the click keeps going), and the switch to the next pattern comes after your turn.
- **Patterns:** strum pattern presets plus an editor (click a position to toggle strum/ghost), with explanations and preview. Patterns can be **1 or 2 bars** long (Length: 1 bar / 2 bars, on this page and on Strumming). A 2-bar pattern alternates: take bars 1, 3, 5… use its first bar and 2, 4, 6… its second, with both strips shown and the active one highlighted. Grading is per slot as before; the per-position chart and the "repeatedly late on…" notes cover all 16 positions ("1& of bar 2"). Two 2-bar presets are included, one of them the "D D U U DU U DU U DU" pattern. **Hear it on guitar →** opens the pattern on Listen, and Listen's **Practise this** sends any eighth-note pattern of up to 2 bars back to Strumming.
- **USB guitar input (optional):** guitars that send audio over USB-C (e.g. Enya Nova Go Sonic / Nova Go with the pickup) are detected automatically. In *Settings → Audio input* the default "Auto" switches to the guitar the moment it's plugged in (outside a take) and back to the mic when it's unplugged; a toast says which input is in use, and the Strumming page shows a **DIRECT · USB** badge. You can also pick any input by hand, which turns off auto-switching. A direct signal has no room noise or metronome bleed, so detection is cleaner. The trade-off is that latency can't be measured from the click and falls back to the browser's estimate (use the sync check or timing offset if hits are consistently early or late). Turn the guitar's onboard reverb/chorus off: effects smear attacks. USB inputs with generic names ("USB Audio Device") aren't switched to automatically; the app asks "Is it your guitar?" instead.
- **Settings:** audio input, metronome sound, pitch, volume and "&" click; visual flash; arrow colours; camera and mirror; calibration; latency adjustment; and a **beep/flash sync check** for output delay the browser doesn't report (e.g. Bluetooth headphones).

**Persistence:** takes and chord-session stats live only in the tab's memory and are gone after a refresh. Settings, chosen chords and saved chord sets are kept in `localStorage`.

## Why this stack

The project started empty, so it uses the lightest setup that keeps the signal processing testable: **Vite + TypeScript, no UI framework, no runtime dependencies**. All DSP and models (FFT, strum detection, grading, chord recognition, motion analysis) are plain TypeScript in `src/core/`. It runs in both the browser and Node, so Vitest checks it against synthetic audio.

## How it works

| Concern | Approach |
|---|---|
| Timing | Everything runs on the `AudioContext` clock. A take's clicks are scheduled up front, sample-accurately. Visuals follow the *audible* clock (the later of `getOutputTimestamp()` and the reported output latency, plus any delay set in the sync check), drawn ~25 ms ahead to cover display latency, and switch on instantly so they land with the beep. |
| Recording | An `AudioWorklet` captures raw mono PCM stamped with `currentFrame`. Browser echo cancellation, noise suppression and AGC are disabled. Chord practice streams the same capture continuously into a 4 s ring buffer. |
| Latency | **Measured on every take when the click reaches the mic** (speakers): each count-in click is found by narrow-band demodulation at its pitch, and the median delay (≥ 3 clicks agreeing within 3 ms) is the true round trip. Otherwise (headphones) it's estimated: speaker output delay + mic input delay (reported, else 10 ms) + sync-check delay. Your manual adjustment is added either way. |
| Click rejection | Clicks are Gaussian-windowed sine tones (Low 880/659 Hz by default, Medium, or High). The strum detector ignores ±350 Hz around them and their 2nd harmonics. |
| Strum detection | **Grid-informed** (see below). The onset curve is log band-energy flux (≈10.7 ms frames, 2.7 ms hop, ~300 Hz bands, the guitar's full 80 Hz–8 kHz range), with each band compared with its own maximum over the previous ~30 ms, plus a *breadth* curve: the share of bands rising at once. **Background noise always comes from moments you aren't playing**, never from the ringing guitar. |
| Click handling | Click tones are suppressed only **at the moments a click is heard** (time-gated, ±35 ms, ±400 Hz around the click tones), and only if the take shows the click reaching the mic. Between clicks, the detector hears the whole guitar spectrum. |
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

### Grid-informed strum detection

A blind detector needs one threshold everywhere, and generic onset detectors manage only ~75–80% F1 on strums even on clean pickup audio (Murgul et al., ISMIR 2025). The app knows where each strum *should* be, so:

1. **Search windows:** each expected position gets a window of ±min(35% of an eighth, 120 ms).
2. **Thresholds learned from the take:**
   - **Background:** the onset curve before you play and between the windows.
   - **"False strum" level:** the 95th-percentile *peak* of that background (ringing blooms, beating).
   - **Typical strum strength:** the median of the stronger half of strum peaks.
   - **Strum threshold:** the largest of background + 5×spread, 1.25× the background peak level, 6% of a typical strum, and 0.15.
3. **A strum** needs that strength **and** breadth: ≥ 12% of bands rising at once. Ringing strings that bloom between strums are strong enough but too narrow.
4. **Timing** is the leading edge (where the curve first reaches 40% of the peak), approximating first-string contact across a 10–40 ms strum sweep.
5. **Uncertain:** a suggestive but sub-threshold rise is marked **?** (too faint to judge) and left out of the score, not called missed.
6. **Extras:** ghost positions, second hits and off-grid sounds need 20% more than the strum threshold *and* ≥ 20% breadth, so ringing never counts as a ghost hit.
7. **Offset check:** if the strums line up best with the grid shifted by more than the on-time window, the app says so (a latency problem, or genuine dragging/rushing). If the shift exceeds a quarter of an eighth, it searches around where the strums actually are, but still grades against the real beat.

### Camera finger check

The 4 taps define a homography between the camera image and a flat fretboard plane, where fret positions follow real fret spacing (fret f at 1 − 2^(−f/12) of the scale length). Fingertip landmarks from the frames around each strum (−0.3 s to +0.8 s) are mapped into that plane. The fretting hand is picked per frame: the hand's palm (wrist and knuckles) must sit over the first ~9 frets of the calibrated neck, and at least two fingertips must land on the strings between the nut and the 8th fret. A strumming hand near the sound hole fails the palm test even when its fingertips swing over the neck. MediaPipe's left/right label only breaks ties, using the "fretting hand" setting. The median string and fret per finger is compared with the diagram: ±0.6 string spacing, and between the right fret wires with some slack. With fewer than 3 usable frames, or fewer than half the fingers visible, it says "couldn't see your fretting hand" rather than guessing. Hand-landmark chord classifiers reach ~88–98% in recent studies, but no published method locates frets automatically, hence the manual setup. See `docs/RESEARCH.md`.

## Strumming score

- **Matching:** each detected attack belongs to the nearest eighth-note position (within half an eighth). Each expected strum takes at most one attack. Other attacks are **double** extras, and attacks at ghost positions are **hits on a ghost**. Ghost positions never count as missed.
- **On-time window:** `±clamp(20% of an eighth note, 30 ms, 70 ms)`, which scales with tempo.
- **Score** = `100 × max(0, (onTime + 0.5 × (early + late) − 0.5 × extras) / expectedStrums)`.
- **Uncertain** strums (marked ?) are excluded from the score entirely.
- **Detection confidence is separate from the score.** The take is refused only when measuring is impossible: a nearly silent recording, missing audio, nothing louder than the background while you should be playing, strums that don't stand out, more than half the strums too faint to judge, or more than 3 strong off-beat sounds per bar. Otherwise it grades and explains anything that lowers confidence.

## Verification

`npm test` runs 95 tests on controlled, synthesized input: Karplus–Strong strings, room noise, metronome bleed and detuning.

**Strumming:**
- Drift-free scheduling and tempo changes.
- Correct on-time / early / late / missed / ghost-hit / double outcomes, tempo-scaled windows and latency compensation.
- Ghost strokes are never missed.
- The detector finds every strum within 10 ms with click bleed at all three pitches.
- **Soft upstrokes over strings that keep ringing** are all detected (regression test for the "ringing raises the level" issue).
- **Realistic strums** (no pick snap, dark tone, slow 25/15 ms sweep, long sustain, quieter upstrokes; true latency 65 ms vs a 20 ms estimate):
  - With the click audible, latency is measured within 3 ms and on-time takes score ≥ 95 at 70/100/130 BPM, with no misses.
  - Skipped strums are never credited.
  - Real late upstrokes are still caught.
  - With headphones, every strum is still found, and a consistent offset is pointed out.
  - Very soft upstrokes become "too faint" rather than a refusal.
  - Before this change, the same perfectly played takes scored 30–60 at 130 BPM and 53 with soft upstrokes.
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

## Research and roadmap

See [`docs/RESEARCH.md`](RESEARCH.md) for findings from real recordings, the literature on each part of the system, and a ranked list of what to build next (per-user strum profile, one-tap corrections, strum direction from hand tracking, chord-changes drill, practice history, and more).

## Limitations (honest list)

- **Tuned on synthetic audio.** Real guitars, rooms and mics vary. Both the strum detector and the chord model were validated on synthesized strings, not recordings of your guitar. Expect occasional "not sure" results, and tell me what you see.
- **Chord recognition limits:** some shapes are nearly indistinguishable by sound alone (G / G7 / Gmaj7, C / Cadd9). Strings whose note is an overtone of another string (e.g. the high e in A) can't be confirmed silent. Very out-of-tune guitars (> 45 cents) won't match. The app recognises the chords in its library only.
- **Camera finger check** depends on the fretboard setup and a clear view of the fretting hand. Fingers hide each other, and a moved camera needs a new setup. It's only verified on synthetic landmark data and a live model load, not yet on a real hand.
- **Song chord sets** aren't built in. Make a set for each song you're learning in the chord picker.
- **Rhythm grading doesn't check chords,** and audio can't tell down from up strokes.
- **Latency is estimated, not loop-measured.** Use the sync check for Bluetooth headphones.
- **Camera analysis is a heuristic, not hand tracking.** Low-confidence observations are labeled uncertain.
- **Desktop Chrome** is the target. Takes aren't stored after refresh. Strumming supports 4/4 with eighth-note subdivisions only.

## Hosting at franciscomoralespuente.com/strum

Production builds use the base path `/strum/` (set in `vite.config.ts`), so every asset URL in `dist/` starts with `/strum/`. The dev server still runs at the root.

1. Build:

   ```bash
   npm install
   npm run build
   ```

   `npm run build` copies MediaPipe's wasm into `public/mediapipe/wasm`, type-checks, and writes the site to `dist/`.

2. Copy the contents of `dist/` into the website repo's `public/strum/` folder, replacing whatever was there:

   ```bash
   rm -rf ../website/public/strum
   cp -R dist ../website/public/strum
   ```

   (Adjust `../website` to wherever the Next.js repo lives.)

3. Next.js serves `public/strum/index.html` at `/strum/index.html`, but not at `/strum` on its own. Add a rewrite in the website's `next.config`:

   ```js
   async rewrites() {
     return [{ source: '/strum', destination: '/strum/index.html' }];
   }
   ```

4. Mic and camera only work over https, which the site already has. If the site sets a `Permissions-Policy` header, it must allow `microphone` and `camera` for its own origin.

To check a build locally before copying it, run `npm run preview` and open http://localhost:4173/strum/.

Notes:

- `dist/` is about 38 MB, almost all of it MediaPipe's wasm. There are three builds of it (SIMD, no SIMD, module); a browser downloads only the one it needs, about 12 MB before compression.
- The hand-tracking model (about 8 MB) is not in `dist/`. The camera finger check downloads it from Google's model storage the first time it is turned on, and the browser caches it.
