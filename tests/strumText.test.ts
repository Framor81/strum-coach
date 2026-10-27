import { describe, expect, it } from 'vitest';
import { countLabels, parseStrumText, strumToText } from '../src/core/strumText';

describe('typed strum patterns', () => {
  it('places letters by hand direction, with ghosts between repeats', () => {
    const p = parseStrumText('D DU UDU');
    expect(strumToText(p.slots, 8)).toBe('D-DU-UDU'); // the classic folk pattern
    expect(p.bars).toBe(1);
    expect(p.strokes).toBe(6);
  });

  it('reads "D D U U DU U DU U DU" as two bars of eighths', () => {
    const p = parseStrumText('D D U U DU U DU U DU');
    expect(p.bars).toBe(2);
    expect(p.strokes).toBe(12);
    expect(strumToText(p.slots, 8)).toBe('D-DU-UDU | -UDU-UDU');
  });

  it('fits the same letters into one bar of sixteenths', () => {
    const p = parseStrumText('D D U U DU U DU U DU', 16);
    expect(p.bars).toBe(1);
    expect(strumToText(p.slots, 16)).toBe('D-DU-UDU-UDU-UDU');
  });

  it('supports explicit ghosts, bar lines, lowercase and reports junk', () => {
    expect(strumToText(parseStrumText('d - d u').slots, 8)).toBe('D-DU----');
    expect(strumToText(parseStrumText('D | D').slots, 8)).toBe('D------- | D-------');
    expect(parseStrumText('D Q U').unknown).toEqual(['Q']);
    expect(parseStrumText('').bars).toBe(1);
  });

  it('labels counts', () => {
    expect(countLabels(8).join(' ')).toBe('1 & 2 & 3 & 4 &');
    expect(countLabels(16).slice(0, 5).join(' ')).toBe('1 e & a 2');
  });
});
