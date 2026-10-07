// Re-run the analysis on a take saved with "Save for debugging" and print what happened.
// Usage: npx vite-node scripts/inspect-take.ts recordings/strum-debug-XXXX.json
import { readFileSync } from 'node:fs';
import { analyzeTake } from '../src/core/analyze';
import { detectOnsets, clickExcludeHz, rmsDb } from '../src/core/onsets';
import { buildTakeSchedule } from '../src/core/timing';

function readWav(path: string): { samples: Float32Array; sampleRate: number } {
  const b = readFileSync(path);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const sampleRate = v.getUint32(24, true);
  let off = 12;
  while (off < b.length - 8) {
    const id = b.toString('ascii', off, off + 4);
    const size = v.getUint32(off + 4, true);
    if (id === 'data') {
      const n = size / 2;
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) s[i] = v.getInt16(off + 8 + i * 2, true) / 32768;
      return { samples: s, sampleRate };
    }
    off += 8 + size;
  }
  throw new Error('no data chunk');
}

const jsonPath = process.argv[2];
if (!jsonPath) throw new Error('usage: inspect-take.ts <file.json>');
const d = JSON.parse(readFileSync(jsonPath, 'utf8'));
const { samples, sampleRate } = readWav(jsonPath.replace(/\.json$/, '.wav'));
const startTime = d.schedule.countIn[0] - (60 / d.bpm) * 0; // schedule is absolute; rebuild with same start
const schedule = buildTakeSchedule({ startTime: d.schedule.countIn[0], bpm: d.bpm, bars: d.bars, strokes: d.strokes });
void startTime;
const latency = d.latency.total;
console.log(`take: ${d.bpm} BPM, ${d.bars} bars, latency ${(latency * 1000).toFixed(0)} ms, click ${d.clickSound ? d.clickPitch : 'off'}, sr ${sampleRate}`);
console.log(`saved verdict: score ${d.grade.score}, gradable ${d.confidence.gradable} (${d.confidence.level}) ${d.confidence.reasons.join(' / ')}`);
console.log(`signal: peak ${d.signal.peakDb.toFixed(1)} dBFS, clip ${(d.signal.clipFraction * 100).toFixed(2)}%, noise ${d.noiseDb.toFixed(1)} dBFS, calibration ${JSON.stringify(d.calibration)}`);

const r = analyzeTake({ samples, sampleRate, sampleStart: d.recording.startTime, schedule, latency, manualOffset: d.latency.manual, calibration: null, metronomeAudible: d.clickSound, clickPitch: d.clickPitch, gapFraction: 0, motion: null });
console.log(`re-run: score ${r.grade.score}, gradable ${r.confidence.gradable} (${r.confidence.level}), counts ${JSON.stringify(r.grade.counts)}`);
console.log(`latency used ${(r.latencyUsed * 1000).toFixed(0)} ms (${r.latencySource}${r.clickDelay ? `, ${r.clickDelay.found} clicks, MAD ${r.clickDelay.madMs.toFixed(1)} ms` : ''}), grid offset hint ${r.offsetHintMs ?? '—'} ms`);
console.log(`detection: ${JSON.stringify(Object.fromEntries(Object.entries(r.detection).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(3) : v])))}`);
console.log(`reasons: ${r.confidence.reasons.join(' / ')}`);

// Raw detector output with a low threshold, to see what was nearly detected.
const det = detectOnsets(samples, { sampleRate, excludeHz: clickExcludeHz(d.clickPitch), threshold: 0.2, minIoi: 0.05 });
console.log('\nslot  expected(s)  outcome     | nearest raw onsets within ±half-slot (offset ms, strength, level dB, rise dB)');
for (const s of r.grade.slots) {
  const e = s.expected - d.recording.startTime;
  const near = det.onsets.filter((o) => Math.abs(o.time - e) <= s.slot.dur / 2).map((o) => `${((o.time - e) * 1000).toFixed(0)}ms s${o.strength.toFixed(2)} ${o.levelDb.toFixed(0)}dB +${o.riseDb.toFixed(1)}`);
  const lvl = rmsDb(samples, e * sampleRate, (e + 0.05) * sampleRate).toFixed(0);
  console.log(`${String(s.slot.bar + 1).padStart(2)}.${s.slot.pos} ${s.slot.stroke.padEnd(5)} ${e.toFixed(3).padStart(7)}  ${s.outcome.padEnd(9)} lvl ${lvl}dB | ${near.join('  ') || '—'}`);
}
