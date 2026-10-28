import { describe, expect, it } from 'vitest';
import { generatePattern, generatedBars, type GeneratedPattern } from '../src/core/patternGen';
import { patternText, PRESETS } from '../src/core/patterns';
import { rng } from '../src/core/synth';

const many = (d: 'easy' | 'medium' | 'hard', n = 300) => {
  const r = rng(42);
  return Array.from({ length: n }, () => generatePattern(d, () => (r() + 1) / 2));
};
const audible = (p: GeneratedPattern) => p.strokes.filter((s) => s === 'strum').length;
const has = (p: GeneratedPattern, m: 'accent' | 'slap') => p.marks.includes(m);

describe('random strum patterns', () => {
  it('easy: one bar, downs and ups only, always a standard pattern, always starting on a down', () => {
    const ps = many('easy');
    expect(ps.every((p) => generatedBars(p) === 1 && !has(p, 'accent') && !has(p, 'slap'))).toBe(true);
    expect(ps.every((p) => p.strokes[0] === 'strum')).toBe(true);
    expect(new Set(ps.map((p) => p.text)).size).toBeLessThanOrEqual(6);
    expect(ps.map((p) => p.text)).toContain('D DU U DU');
  });

  it('medium: downs and ups only, longer and syncopated, and includes D D U U DU U DU U DU', () => {
    const ps = many('medium');
    expect(ps.every((p) => !has(p, 'accent') && !has(p, 'slap'))).toBe(true);
    expect(ps.filter((p) => generatedBars(p) === 2).length / ps.length).toBeGreaterThan(0.6);
    expect(ps.every((p) => /-U|^U| U/.test(p.strokes.map((s, i) => (s === 'ghost' ? '-' : i % 2 ? 'U' : 'D')).join('')))).toBe(true);
    expect(ps.map((p) => p.text)).toContain('D DU U DU | U DU U DU');
    expect(new Set(ps.map((p) => p.text)).size).toBeGreaterThan(30);
  });

  it('hard: two bars that differ, accents on every pattern, slaps (x) on downs in many', () => {
    const ps = many('hard');
    expect(ps.every((p) => generatedBars(p) === 2)).toBe(true);
    expect(ps.every((p) => p.strokes.slice(0, 8).join() !== p.strokes.slice(8).join() || p.marks.slice(0, 8).join() !== p.marks.slice(8).join())).toBe(true);
    expect(ps.every((p) => has(p, 'accent'))).toBe(true);
    const slapShare = ps.filter((p) => has(p, 'slap')).length / ps.length;
    expect(slapShare).toBeGreaterThan(0.4);
    expect(slapShare).toBeLessThan(0.8);
    expect(ps.every((p) => p.marks.every((m, i) => m !== 'slap' || i % 2 === 0))).toBe(true);
    expect(ps.every((p) => p.marks.every((m, i) => !m || p.strokes[i] === 'strum'))).toBe(true);
  });

  it('gets harder: more syncopation and more strokes per bar as difficulty rises', () => {
    const sync = (p: GeneratedPattern) => p.strokes.filter((s, i) => i % 2 === 0 && s === 'ghost' && p.strokes[i + 1] === 'strum').length / generatedBars(p);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const [e, m, h] = (['easy', 'medium', 'hard'] as const).map((d) => mean(many(d).map(sync)));
    expect(e).toBeLessThan(m);
    expect(m).toBeLessThan(h);
    expect(mean(many('medium').map(audible))).toBeGreaterThan(mean(many('easy').map(audible)));
  });

  it('never hands back the same pattern as "next"', () => {
    for (const d of ['easy', 'medium', 'hard'] as const) {
      const a = generatePattern(d);
      for (let i = 0; i < 30; i++) expect(generatePattern(d, Math.random, a.text).text).not.toBe(a.text);
    }
  });

  it('writes patterns as letters per beat, with accents and slaps', () => {
    const folk = PRESETS.find((p) => p.id === 'folk')!.strokes;
    expect(patternText(folk)).toBe('D DU U DU');
    const marks = folk.map((_, i) => (i === 2 ? 'slap' : i === 5 ? 'accent' : null));
    expect(patternText(folk, marks)).toBe('D XU >U DU');
  });
});
