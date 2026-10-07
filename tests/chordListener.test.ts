import { describe, expect, it } from 'vitest';
import { ChordListener } from '../src/app/chordListener';
import type { AudioEngine } from '../src/app/audio';
import { CHORD_BY_ID, chordMidi } from '../src/core/chords';
import type { ChordJudgement } from '../src/core/chordModel';
import { renderTake, synthChord } from '../src/core/synth';

const SR = 48000;

/** Fake engine: lets the test push mic audio into the listener in 4096-sample chunks. */
function rig() {
  let cb: ((d: Float32Array) => void) | null = null;
  const engine = { ctx: { sampleRate: SR }, startStream: (f: (d: Float32Array) => void) => (cb = f), stopStream: () => (cb = null) } as unknown as AudioEngine;
  const results: ChordJudgement[] = [];
  const listener = new ChordListener(engine, (j) => results.push(j), () => {});
  listener.start();
  const feed = (x: Float32Array) => {
    for (let i = 0; i < x.length; i += 4096) cb!(x.subarray(i, Math.min(x.length, i + 4096)));
  };
  return { listener, results, feed };
}

/** A take: room noise with strums of `id` at the given times (seconds), strings ringing a long time. */
function audio(seconds: number, strums: { at: number; id: string; level?: number }[]) {
  const x = renderTake({ sampleRate: SR, seconds, strums: [], noiseLevel: 0.002, seed: 2 });
  strums.forEach((s, k) => {
    // decay 0.9993: strings keep ringing for several seconds, like a real acoustic guitar.
    const ch = synthChord(SR, chordMidi(CHORD_BY_ID.get(s.id)!), { seconds: 4, seed: 30 + k, decay: 0.9993 });
    const off = Math.round(s.at * SR);
    for (let i = 0; i < ch.length && off + i < x.length; i++) x[off + i] += ch[i] * (s.level ?? 1);
  });
  return x;
}

describe('chord listener', () => {
  it('waits for a strum, then judges it', () => {
    const { listener, results, feed } = rig();
    feed(audio(0.8, []));
    listener.arm(CHORD_BY_ID.get('A')!);
    feed(audio(2.5, [{ at: 1.0, id: 'A' }]));
    expect(results).toHaveLength(1);
    expect(results[0].verdict).toBe('correct');
  });

  it('hears a re-strum while the previous chord is still ringing', () => {
    const { listener, results, feed } = rig();
    feed(audio(0.8, []));
    listener.arm(CHORD_BY_ID.get('Dmaj7')!);
    // First strum is the wrong chord and keeps ringing; the player re-strums (same loudness) 1.5 s later.
    const x = audio(5, [
      { at: 0.5, id: 'D7' },
      { at: 2.0, id: 'Dmaj7' },
      { at: 3.5, id: 'Dmaj7', level: 0.7 },
    ]);
    const cut = Math.round(1.6 * SR);
    feed(x.subarray(0, cut));
    expect(results.map((r) => r.verdict)).toEqual(['wrong']);
    listener.arm(CHORD_BY_ID.get('Dmaj7')!);
    feed(x.subarray(cut, Math.round(3.0 * SR)));
    expect(results.map((r) => r.verdict)).toEqual(['wrong', 'correct']);
    // And a softer third strum over the ringing still registers.
    listener.arm(CHORD_BY_ID.get('Dmaj7')!);
    feed(x.subarray(Math.round(3.0 * SR)));
    expect(results.map((r) => r.verdict)).toEqual(['wrong', 'correct', 'correct']);
  });

  it('ignores ringing and room noise when nothing is strummed', () => {
    const { listener, results, feed } = rig();
    feed(audio(0.5, []));
    const x = audio(4, [{ at: 0.2, id: 'G' }]);
    feed(x.subarray(0, Math.round(1.2 * SR)));
    listener.arm(CHORD_BY_ID.get('G')!); // armed after the strum: the ringing tail must not count
    feed(x.subarray(Math.round(1.2 * SR)));
    expect(results).toHaveLength(0);
  });
});
