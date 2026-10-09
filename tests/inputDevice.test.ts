import { describe, expect, it } from 'vitest';
import { cleanLabel, isGuitarInput, maybeGuitarInput, pickInput } from '../src/core/inputDevice';

const MAC = { deviceId: 'mac', label: 'MacBook Air Microphone (Built-in)' };
const PHONE = { deviceId: 'phone', label: 'Alex’s iPhone Microphone' };
const ENYA = { deviceId: 'enya', label: 'ENYA NOVA GO SONIC (2e8a:00f3)' };
const GENERIC = { deviceId: 'usb', label: 'USB Audio Device (0d8c:0014)' };
const DEFAULT = { deviceId: 'default', label: 'Default - MacBook Air Microphone (Built-in)' };

describe('input device choice', () => {
  it('auto prefers a guitar-named USB input over the built-in mic', () => {
    expect(pickInput([DEFAULT, MAC, PHONE, ENYA], 'auto')).toEqual({ device: ENYA, why: 'guitar' });
  });

  it('auto uses the system default when no guitar is connected', () => {
    expect(pickInput([DEFAULT, MAC, PHONE, GENERIC], 'auto')).toEqual({ device: null, why: 'default' });
  });

  it('a chosen device is used by id, or re-found by label when its id changed', () => {
    expect(pickInput([MAC, ENYA], 'mac').device).toBe(MAC);
    expect(pickInput([MAC, { ...ENYA, deviceId: 'new-id' }], 'enya', ENYA.label).device?.deviceId).toBe('new-id');
    expect(pickInput([MAC], 'enya', ENYA.label)).toEqual({ device: null, why: 'chosen-missing' });
  });

  it('classifies labels', () => {
    expect(isGuitarInput(ENYA.label)).toBe(true);
    expect(isGuitarInput(MAC.label)).toBe(false);
    expect(maybeGuitarInput(GENERIC.label)).toBe(true);
    expect(maybeGuitarInput('USB Audio Headset')).toBe(false);
    expect(maybeGuitarInput(PHONE.label)).toBe(false);
    expect(cleanLabel(DEFAULT.label)).toBe('MacBook Air Microphone (Built-in)');
    expect(cleanLabel(ENYA.label)).toBe('ENYA NOVA GO SONIC');
  });
});

import { listableInputs } from '../src/core/inputDevice';
describe('listable inputs', () => {
  it('drops the default alias only when it duplicates a real device', () => {
    expect(listableInputs([DEFAULT, MAC, ENYA]).map((d) => d.deviceId)).toEqual(['mac', 'enya']);
    const lone = { deviceId: 'default', label: 'Fake Default Audio Input' };
    expect(listableInputs([lone, ENYA]).map((d) => d.deviceId)).toEqual(['default', 'enya']);
  });
});

describe('choosing the system default', () => {
  it('is honoured (no auto-switch, not reported missing)', () => {
    expect(pickInput([DEFAULT, MAC, ENYA], 'default')).toEqual({ device: null, why: 'chosen' });
  });
});
