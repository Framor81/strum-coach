# Strum Coach: research notes and improvement roadmap

What the research says about each part of the system, what's already done, and what to build next, ranked by expected impact on accuracy and learning. Dates and figures are from the sources linked; items marked *(my suggestion)* are engineering judgment, not findings.

## What real data has shown so far

Two real takes (115 BPM, folk pattern, medium click, speakers), re-analysed with the current detector:

- **Latency really varies between takes.** It was 63 ms in one take and 94 ms in another a minute later (12 clicks per take agreeing within ~3 ms), while the browser's estimate said 72 ms both times. Measuring it on every take from the count-in clicks is essential. That's now done.
- **Take 2:** the score went from 58 (old detector) to **90**: 41/48 on time, 3 missed, 2 too faint.
- **Take 1:** 60 → 71. The first three bars were consistently ~100 ms behind the beat, then settled. The remaining misses are mostly "2&" upstrokes, which are much weaker on this guitar (onset strength 0.2–0.5 vs 1–7 for downstrokes).
- **Splitting the onset curve into low and high bands made these real takes worse** (71→64, 90→77), even though it looked promising on paper. Every change must be checked on real recordings, not just synthetic audio.

## Accuracy

### 1. Strum timing (audio)
- **Done:**
  - grid-informed detection with thresholds learned per take;
  - attack-breadth check;
  - "too faint" outcome;
  - measured latency from click bleed;
  - time-gated click suppression;
  - offset hint.
- **Generic onset detectors manage only ~74–80% F1 on strums,** and upstrokes ~68–78%, even on clean pickup audio. A trained strum CRNN reached 97.6% on pickup audio and 92.8% on phone-mic audio; its weights aren't public. ([Murgul et al., ISMIR 2025](https://arxiv.org/abs/2508.07973))
- **Next (high): per-user strum profile.**
  - Calibrate with 8 eighth-note strums, deliberately including upstrokes.
  - Learn this guitar's typical down/up onset strength and breadth.
  - Use them as the reference instead of estimating from the take.
  - This targets the weak-upstroke misses seen in real take 1.
- **Next (high): one-tap corrections that build a labeled dataset.**
  - On any flagged event, "I did play that" / "that wasn't me" corrects the grade.
  - It also records a labeled example locally.
  - After ~20 labels, per-user thresholds (strum/uncertain/breadth) can be fit to them.
  - *(my suggestion)* This is the cheapest path to real accuracy numbers, and it's the same semi-automatic labeling the ISMIR 2025 authors used.
- **Later: strum-specific model.**
  - Train a small CNN on the user's labeled takes plus synthetic strums (the 2025 paper found hybrid synthetic + real data worked best), and ship the weights as plain TypeScript.
  - basic-pitch (Apache-2.0, ~0.9 MB) is the only permissively licensed pretrained candidate, but it transcribes notes, not strums.

### 2. Strum direction (down vs up)
- **Done:** pixel-change heuristic in a camera zone, reported only when confident.
- **Evidence:**
  - audio-only up/down classifiers reached only ~70–72.5%;
  - with a hand-mounted motion sensor, up/down reached 85–92% F1 ([Murgul & Heizmann 2022](https://publikationen.bibliothek.kit.edu/1000183784)).
- **Next (high): direction from MediaPipe hand landmarks.**
  - The hand tracker added for chords also sees the strumming hand.
  - Wrist and knuckle vertical velocity at each strum time is effectively a camera "motion sensor": much more reliable than pixel differencing, and it gives per-stroke direction and ghost-stroke continuity.
  - *(my suggestion; no peer-reviewed camera result found, only student projects, e.g. [Stanford CS231N](https://cs231n.stanford.edu/papers/text_file_840587651-CS231N_Project-7.pdf))*

### 3. Chord recognition (audio)
- **Done:**
  - analysis-by-synthesis model;
  - silent-note penalty;
  - "related chords" handling for chords that share all their notes, and for power chords;
  - 58-chord library.
  - Synthetic results: 54/58 accepted, the right chord is almost never called wrong, ~1% false accepts, almost all between near-identical relatives.
- **No browser-ready pretrained guitar chord model exists.**
  - [autochord](https://pypi.org/project/autochord/) only covers 25 major/minor classes at 67% on Billboard, and runs in Python.
  - GuitarSet-trained models (TabCNN etc.) do tablature, not chords. ([Fretiq](https://arxiv.org/pdf/2607.18303) shows browser-native string classification is feasible.)
- **Next (medium): adapt to the user's guitar.** Learn per-string harmonic amplitudes and tuning from calibration strums, and use them in the predicted spectra.
- **Next (medium): fuse audio with the camera check.**
  - If the camera confidently sees a finger on the wrong string, an "unsure" audio verdict can name the likely mistake.
  - If both agree, confidence rises.
- **Later: train a CQT CNN** on GuitarSet chord annotations plus synthetic voicings, export it to ONNX/TF.js, and A/B it against the current model on the user's labeled strums.

### 4. Chord fingering (camera)
- **Done:**
  - MediaPipe Hand Landmarker (runs in the browser);
  - 4-tap fretboard setup → homography → fingertip string/fret;
  - per-finger check; "unclear" when the hand isn't visible.
- **Evidence:**
  - Classifiers on MediaPipe landmarks reach ~97.6% on 7 chords ([2025, 1D CNN](https://jurnal.polibatam.ac.id/index.php/JAIC/article/view/11339)), ~88% with a distance classifier, and >85% with RGB-D ([3D vision chords](https://labs.sonicfield.org/library/three-dimensional-vision-based-recognition-of-guitar-chords)).
  - **No source shows MediaPipe locating frets.** That's why the app asks for a 4-tap setup ([Burns & Wanderley fingering retrieval](https://www.idmil.org/project/guitar-fingering-recognition/)).
  - Tilted or occluded necks are the known failure mode.
- **Next (medium): learn the user's own shapes.** Store landmark vectors from takes the audio graded "correct", and train a tiny per-user classifier (the 1D-CNN approach) to compare against. That removes the fretboard setup for familiar chords.
- **Later: automatic neck/fret detection** with classical CV (strong parallel lines + fret wires), to remove the manual setup.

## Learning tools

### 5. Chord changes drill: high
- **Done (progression mode):** times every change from one recognised strum to the next, ranks the slowest transitions, and counts clean loops. Changes-per-minute history across days is still to do.
- **The drill:** "One Minute Changes" means counting clean changes between two chords in 60 s, with a target of ~60. It's a widely used teaching method, but there are no controlled studies ([JustinGuitar](https://justinguitar.com/guitar-lessons/one-minute-changes-exercise-b1-110)).
- **The plan:** the chord listener already hears each strum, so the app can count *recognised* changes per minute per pair and chart them over days.
- **Forum advice to fold in:** short, spaced sessions, a light touch, and stop if it hurts.

### 6. Spaced and interleaved practice
- **Done:** "Focus weak" order weights chords by all-time error rate, stored in this browser.
- **Evidence:**
  - Spacing motor practice improved proficiency in surgical training: 65% vs 21% at the end of training, with better retention at 2 weeks and 1 year ([summary](https://www.springermedicine.com/increasing-efficiency-of-surgical-training-effects-of-spacing-pr/21146062)).
  - Spacing benefits often appear later, as the skill stabilises.
  - Interleaved and repetitive practice gave equal retention for a grip task, so interleaving costs nothing.
- **Next:** a practice log with daily streaks, and a "review due" list using per-chord last-seen dates and error rates (a light SM-2-style schedule).

### 7. Tempo ladder for strumming: medium
- **Done:** fixed tempo per take.
- **Next:**
  - After a take scoring ≥ 90 with high confidence, offer +5 BPM; under 70, suggest −5.
  - Track best clean tempo per pattern.
- *(my suggestion; a standard practice technique)*

### 8. Feedback design
- **Done:** feedback after the take (summary), not during.
- **Evidence:** the guidance hypothesis says too much concurrent feedback can create dependence and hurt retention. Newer work, including sonified feedback, finds frequent or concurrent feedback can help, depending on the task ([Fujii et al. 2016](https://pmc.ncbi.nlm.nih.gov/articles/PMC4893479); [Dyer et al. 2017](https://mijn.bsl.nl/transposing-musical-skill-sonification-of-movement-as-concurrent/10207924)). It's unresolved.
- **Next:** a "fade the guide" option for strumming. Hide the arrows after N clean bars, like "hide fingering" for chords, so players practise from memory and the app still grades.

### 9. Progress over time: medium
- **Today:** takes and session stats are lost on refresh.
- **Next:** store score summaries (not audio) in IndexedDB, showing trends per pattern and tempo, recurring late positions, and per-chord accuracy over weeks.

### 10. Song mode: later
- **Partly done:** progression mode plays a chord sequence untimed; Listen plays a pattern over a chord progression; strumming patterns can be 2 bars.
- **Next:** a song is a list of sections (verse, chorus…), each a pattern plus chords per bar. Play it along with the Listen guitar, then record and grade the whole song: timing from the strum detector on every slot, and chord identity from the chord model at each chord change.
- It reuses both graders: timing from the strum detector, chord identity from the chord model at each bar's first strum.

## Sources
- [Murgul, Schimper, Heizmann, Joint Transcription of Acoustic Guitar Strumming Directions and Chords (ISMIR 2025)](https://arxiv.org/abs/2508.07973) · [HTML](https://arxiv.org/html/2508.07973v1)
- [Murgul & Heizmann, multimodal strumming analysis (2022)](https://publikationen.bibliothek.kit.edu/1000183784)
- [Comparative Analysis of 1D CNN Architectures for Guitar Chord Recognition from Static Hand Landmarks (2025)](https://jurnal.polibatam.ac.id/index.php/JAIC/article/view/11339)
- [Three-dimensional vision-based recognition of guitar chords](https://labs.sonicfield.org/library/three-dimensional-vision-based-recognition-of-guitar-chords)
- [Real-time guitar chord recognition using keypoint detection (Telkom University thesis)](https://repositori.telkomuniversity.ac.id/pustaka/213558/real-time-guitar-chord-recognition-using-keypoint-detection-and-neural-network-based-inter-keypoint-distance-classifier-dalam-bentuk-buku-karya-ilmiah.html)
- [IDMIL guitar fingering recognition](https://www.idmil.org/project/guitar-fingering-recognition/) · [Computer vision method for guitarist fingering retrieval](https://www.idmil.org/publication/computer-vision-method-for-guitarist-fingering-retrieval)
- [MediaPipe Hand Landmarker (Google)](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker)
- [Stanford CS231N project: MediaPipe strumming](https://cs231n.stanford.edu/papers/text_file_840587651-CS231N_Project-7.pdf) · [CyberStrum](https://hackaday.io/project/205165-cyberstrum)
- [autochord](https://pypi.org/project/autochord/) · [Fretiq (browser string classification)](https://arxiv.org/pdf/2607.18303) · [Guitar chord sensing with multi-task learning (Sensors 2020)](https://www.mdpi.com/1424-8220/20/21/6077)
- [JustinGuitar: One Minute Changes](https://justinguitar.com/guitar-lessons/one-minute-changes-exercise-b1-110) · [community discussion](https://community.justinguitar.com/t/beating-down-on-one-minute-chord-changes/393121)
- [Spacing in surgical skill training](https://www.springermedicine.com/increasing-efficiency-of-surgical-training-effects-of-spacing-pr/21146062) · [Spaced vs massed skill learning (NINDS)](https://www.ninds.nih.gov/health-information/clinical-trials/spaced-versus-massed-skill-learning)
- [Fujii, Lulic & Chen 2016, feedback frequency (Frontiers)](https://pmc.ncbi.nlm.nih.gov/articles/PMC4893479) · [Dyer et al. 2017, sonified feedback](https://mijn.bsl.nl/transposing-musical-skill-sonification-of-movement-as-concurrent/10207924)
