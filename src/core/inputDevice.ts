// Choosing the audio input: a guitar plugged in over USB (e.g. Enya Nova Go with USB-C audio out)
// gives a clean direct signal, so in "auto" mode it is preferred over the built-in mic when present.

export interface InputInfo {
  deviceId: string;
  label: string;
}

/** Labels that clearly name a guitar or instrument interface (brand names seen on USB guitars and guitar interfaces). */
const GUITAR_LABEL = /\b(enya|nova ?go|guitar|instrument|hi-?z|irig|guitarlink|rocksmith|line ?6|katana|spark ?(go|mini|40)?|jamstik|fishman)\b/i;
/** Generic names many USB class-compliant audio devices use (could be a guitar, a headset or a USB mic). */
const GENERIC_USB = /\busb\b.*\b(audio|codec|device)\b|\bcodec\b/i;
/** Inputs that are certainly microphones or headsets. */
const MIC_LABEL = /\b(microphone|mic|webcam|camera|airpods|headset|headphones|iphone|ipad|buds|bluetooth|hands-?free)\b/i;

export function isGuitarInput(label: string): boolean {
  return GUITAR_LABEL.test(label);
}

/** A USB audio input that might be a guitar (offered, but not switched to automatically). */
export function maybeGuitarInput(label: string): boolean {
  return isGuitarInput(label) || (GENERIC_USB.test(label) && !MIC_LABEL.test(label));
}

/** Strip Chrome's "Default - " prefix and a trailing USB id like "(1234:abcd)". */
export function cleanLabel(label: string): string {
  return label.replace(/^(default|communications)\s*-\s*/i, '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim() || 'Audio input';
}

/** Inputs to list in a picker: Chrome's "default"/"communications" aliases are dropped when they duplicate a listed device. */
export function listableInputs<T extends InputInfo>(devices: T[]): T[] {
  const alias = (d: InputInfo) => d.deviceId === 'default' || d.deviceId === 'communications';
  const real = devices.filter((d) => !alias(d));
  return devices.filter((d) => !alias(d) || (d.deviceId === 'default' && !real.some((r) => cleanLabel(r.label) === cleanLabel(d.label))));
}

export type InputPick = { device: InputInfo | null; why: 'chosen' | 'guitar' | 'default' | 'chosen-missing' };

/**
 * `pref` is 'auto' or a deviceId. `prefLabel` is the label saved with it (deviceIds can change between
 * sessions, so the label is matched as a fallback). Returns null device for "use the system default".
 */
export function pickInput(devices: InputInfo[], pref: string, prefLabel = ''): InputPick {
  const real = devices.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  if (pref === 'default') return { device: null, why: 'chosen' }; // "system default", chosen on purpose
  if (pref !== 'auto') {
    const hit = real.find((d) => d.deviceId === pref) ?? (prefLabel ? real.find((d) => cleanLabel(d.label) === cleanLabel(prefLabel)) : undefined);
    return hit ? { device: hit, why: 'chosen' } : { device: null, why: 'chosen-missing' };
  }
  const guitar = real.find((d) => isGuitarInput(d.label));
  return guitar ? { device: guitar, why: 'guitar' } : { device: null, why: 'default' };
}
