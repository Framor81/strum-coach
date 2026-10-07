# Strum Coach

A browser app for practicing guitar strumming patterns. Pick a pattern, follow the synchronized metronome and moving highlight, and record a short take. Afterwards you get a transparent timing grade, a per-stroke evidence map, and synchronized replay of each flagged mistake.

Everything runs locally in the browser. There are no accounts, no backend and no paid APIs. Recordings never leave the tab.

## Quick start

Requirements: Node 20+ and desktop Chrome.

```bash
npm install
npm run dev        # http://localhost:5173
```

Other commands:

```bash
npm test           # unit + end-to-end synthetic-audio tests (Vitest)
npm run build      # type-check and build static files into dist/
```

`dist/` is a static site and can be hosted anywhere served over **https** (browsers only allow mic and camera on https or `localhost`).

### Practice loop

The app has four pages in a left sidebar:

- **Practice** (one calm screen). Pick the pattern, tempo and length in the control bar. The main card shows the bar counter, progress, beat dots and the arrow strip: down strokes green, up strokes red (or amber/blue in Settings), ghost strokes as dashed outline arrows, and the current stroke highlighted. Press **Start take**: the first time, the app asks for the mic (and camera) and runs a ~10 s calibration. Then there's a giant 4 → 1 count-in and the take. **Preview** plays the guide without recording (pause/resume/reset, live tempo changes). The Camera and Microphone cards show the framing box ("Hand visible"), a level meter and signal status. After a take, the **Last take** card shows the score, timing, missed and extra counts, a per-position timing chart, the top feedback and an evidence thumbnail.
- **Sessions:** the full review for each take in this tab (up to 10): evidence grid, flagged events, segment replay with an overlaid timeline, audio findings vs camera observations, scoring breakdown, download and delete.
- **Patterns:** presets plus an editor (click a position to toggle strum/ghost), with an explanation and preview.
- **Settings:** click sound, pitch, volume and "&" click; visual flash; arrow colours; camera and mirror; calibration and latency adjustment; a **beep/flash sync check** for output delay the browser doesn't report (e.g. Bluetooth headphones), which also feeds grading.

**Persistence:** a take lives only in the tab's memory. Refreshing, closing the tab, deleting, or recording a new take discards it. Settings (tempo, pattern, options, zone) are saved in `localStorage`.

## Why this stack

The project folder was empty, so I picked the lightest setup that keeps the signal-processing code testable: **Vite + TypeScript, no UI framework, no runtime dependencies**. The DSP (FFT, onset detection, grading, motion analysis) is plain TypeScript in `src/core/` and runs in both the browser and Node, so Vitest can check it against synthetic audio. The UI is a few hundred lines of DOM code, which a three-screen app doesn't need a framework for.

## How it works

| Concern | Approach |
|---|---|
| Timing source | Everything runs on the `AudioContext` clock. A take's clicks are all scheduled up front, sample-accurately. Visuals follow the *audible* clock: the later of `getOutputTimestamp()` and the reported output latency, plus any extra delay you set in the sync check, drawn ~25 ms ahead to cover display latency. Highlights switch on instantly (no fade-in), so they land with the beep. |
| Recording | An `AudioWorklet` captures raw mono PCM stamped with `currentFrame`, so recorded audio and the schedule share one clock. Browser echo cancellation, noise suppression and AGC are disabled. |
| Latency | Expected strum time = scheduled click + speaker output delay (measured from `getOutputTimestamp`) + mic input delay (reported by the track, else an assumed 10 ms) + optional manual adjustment. Calibration reports your median test-strum offset and can add it to the adjustment. |
| Click rejection | Clicks are sine tones with a Gaussian envelope, so they stay spectrally narrow. You pick the pitch: Low 880/659 Hz (default), Medium 1319/988 Hz, or High 2093/1568 Hz. The detector ignores ±350 Hz around the chosen tones and their 2nd harmonics. All three pitches are tested for click rejection and strum sensitivity. |
| Strum detection | Log band-energy flux (~10.7 ms frames, 2.7 ms hop, ~300 Hz bands, 80 Hz–8 kHz). Each band is floored at the measured noise + 6 dB and compared with its own maximum over the previous ~30 ms. This avoids false triggers from strings beating against each other. Peaks closer than min(80 ms, 45% of an eighth) merge into one strum. |
| Video | `MediaRecorder` records camera + mic. The recording is aligned to the raw capture by cross-correlating its audio track. If that fails, it falls back to the recorder start time, and the UI says so. |
| Camera motion | Frame differencing at 160×120 inside a user-placed "strumming zone": motion energy and the vertical centroid of changed pixels for each frame (`requestVideoFrameCallback`). |

## Scoring

- **Matching:** each detected attack belongs to the nearest eighth-note position, as long as it's within half an eighth note. Each expected strum takes at most one attack (the closest). Other attacks at a strum position are **double** extras. Any attack at a ghost position is a **hit on a ghost** (extra). Ghost positions never count as missed.
- **On-time window:** `±clamp(20% of an eighth note, 30 ms, 70 ms)`. That's ±70 ms at 60 BPM, ±50 ms at 120 BPM and ±30 ms at 200 BPM. Matched attacks outside the window are early or late.
- **Score** = `100 × max(0, (onTime × 1 + (early + late) × 0.5 − extras × 0.5) / expectedStrums)`.
- **Timing accuracy** = on-time ÷ expected strums. The average signed offset shows rushing (−) or dragging (+).
- **Detection confidence is separate from the score.** The take is **not graded** (no number shown) when strums are less than 8 dB above the noise, the recording peaks below −50 dBFS, there are fewer than 30% as many attacks as expected strums, there are more than 1.5 attacks per eighth-note position, or more than 5% of the audio is missing. Confidence is **medium** when strums are 8–15 dB above noise, more than 1% of samples clip, calibration found click bleed with an audible metronome, or there are small audio gaps. Interrupted takes are graded on completed bars only.

## Verification

`npm test` runs 57 tests. The detection and grading tests use controlled, synthesized input: Karplus–Strong strums with string spread, room noise and metronome bleed.

- **Synchronization:** schedules stay drift-free over 16 bars at awkward tempos, the preview clock keeps a continuous pulse across tempo changes, and grading stays correct at 60/140/200 BPM over repeated bars.
- **Outcomes:** on-time, early, late, missed, ghost hit and double hits are each produced from controlled attack lists and from rendered audio. Each attack is matched at most once, the window scales with tempo, attacks during the count-in are ignored, and latency compensation is applied.
- **Ghost strokes** never count as missed.
- **Detector:** all strums are found within 10 ms at 44.1/48 kHz and 60–180 BPM with click bleed. It reports nothing for noise alone, nothing for loud clicks alone, and one attack for a long ringing chord.
- **Low confidence:** silent and noise-buried takes are refused with reasons. Interrupted takes grade only completed bars.
- **Camera:** direction is reported when motion is regular, inverted motion is flagged without inventing a technique explanation, random motion is labeled uncertain, and stalls on ghost strokes are detected. A/V alignment recovers a known offset within 3 ms.

**Browser end-to-end (Chrome, via the harness below):**

| Scenario | Result |
|---|---|
| Mixed mistakes (scripted: 2& +95 ms, 4 −85 ms, 3& missed, ghost on 3 hit, double +110 ms) | Detected: late +94, early −86, missed, ghost hit, double +119. Score 88 = (21 + 2×0.5 − 2×0.5)/24 |
| Every "&" late ~90 ms | 12 late, score 75. Notes: "Repeatedly late: 2&, 3&, 4& (+89 ms)" and "&" vs numbers +89 vs −1 ms |
| Loud metronome bleed through the "mic" | 100, no false attacks. Calibration reports that the click is audible but filtered |
| Silent / very noisy | Not graded, with reasons. Calibration reports 0/4 test strums |
| Stopped during bar 3 | "Stopped early" banner, 2 of 4 bars graded |
| Hand freezes on ghosts (virtual camera) | "Movement continued through 0 of 8 ghost strokes", stalls listed per position; direction matched 24/24 |
| Clean take with camera | 8/8 ghosts moving, direction matched 32/32 |
| Evidence alignment | Video matched to mic audio (corr 0.99). The strum frame appears 25–55 ms after the audio attack (≈1–1.5 frames at 30 fps), and no flash appears at the missed strum |
| Mic/camera blocked | Explains how to re-allow in Chrome, offers Retry and metronome-only practice |

**In-browser harness.** Open `http://localhost:5173/?harness` to replace the mic and camera with a scripted virtual guitarist: synthesized strums in the AudioContext plus a canvas "camera". This exercises the real pipeline end to end (worklet capture, MediaRecorder, motion tracking, alignment, grading, UI). Choose a scenario in Setup. A banner is always shown in this mode, and it is never used in normal practice.

## Implemented

- Pattern presets and an editor, plus explanations (including auto-generated ones for custom patterns)
- Adjustable tempo, start/pause/reset preview, count-in, optional beat flash, click pitch (low/medium/high), click on "&", volume, silent metronome
- Large pattern indicator with down/up arrows, distinct strum/ghost styling and a moving highlight through every position
- Session length in bars, countdown, bar counter, progress
- Calibration: noise floor, click-leak check, 4 test strums, suggested latency offset, camera zone check
- Camera preview with a movable strumming zone, a live motion meter and mirroring
- Mic-based attack detection, one-to-one matching, tempo-scaled tolerance, transparent score, timing accuracy, missed and extra counts, confidence kept separate from score, refusal to grade unreliable takes
- Evidence grid, flagged-event list, segment replay with an overlaid timeline (expected stroke, on-time window, detected attack, motion trace), slow motion, full-take playback
- Grounded audio notes (repeated late/early/missed positions, "&" vs number offsets, ghost hits, doubles, overall drift, first-half vs second-half). Camera notes are only reported above confidence thresholds and are otherwise labeled uncertain.
- Graceful handling of a pending permission prompt (guidance plus a way back), audio device failure (timeout plus Retry), denied or missing mic (retry plus metronome-only practice), denied or missing camera (audio-only), mic unplugged, camera stopped, tab hidden, audio interruption, and manual stop (partial grading)
- WAV/WebM download, delete take

## Limitations (honest list)

- **Rhythm only.** The app grades attack timing. It can't tell whether you played the right chord, and it can't tell down from up strokes using audio.
- **Thresholds are tuned on synthetic audio.** Real guitars, rooms and mics vary. Very soft upstrokes at fast tempos in noisy rooms can be missed, and percussive noises near the guitar can count as attacks. The confidence checks catch the obvious cases, not every one.
- **Latency is estimated, not loop-measured.** Output delay comes from the browser and input delay from the device report (or a 10 ms assumption). Bluetooth headphones add delay Chrome may not report, so use the manual adjustment. The calibration offset mixes device delay with your own timing.
- **Camera analysis is a heuristic, not hand tracking.** It sees *where pixels change* in the zone. Direction is only reported when motion is clearly periodic at the beat rate, which needs good light, ≥3 frames per stroke (fast tempos at 30 fps are borderline), the hand dominating the zone, and an upright camera. Otherwise observations are labeled uncertain and the synchronized video is the evidence.
- **Video sync** is accurate to roughly a frame (~33 ms) when audio matching succeeds. The fallback estimate can be off by ~100 ms, and the UI says which method was used.
- **Real-hardware testing:** the pipeline was verified with synthetic input (unit tests + harness), plus the permission-denied path in a real browser. It hasn't been tuned against recordings of a real guitar in this build, so expect to adjust the latency offset once.
- **Desktop Chrome only** has been targeted. Takes are not stored after refresh, there is no take history, only 4/4 with eighth-note subdivisions is supported, and there's no count-in-length option.
