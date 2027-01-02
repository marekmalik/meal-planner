import { describe, expect, it } from 'vitest';
import { DARK, LIGHT, type Palette } from '../../src/design/tokens.js';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT: [keyof Palette, keyof Palette][] = [
  ['text', 'bg'],
  ['text', 'band'],
  ['muted', 'bg'],
  ['muted', 'band'],
  ['novinka', 'bg'],
  ['actionText', 'actionBg'],
];
const CONTROLS: [keyof Palette, keyof Palette][] = [
  ['actionBg', 'bg'],
  ['control', 'bg'],
  ['control', 'band'],
];

describe.each([
  ['light', LIGHT],
  ['dark', DARK],
])('%s palette meets WCAG 2.2 AA', (_name, p) => {
  it.each(TEXT)('text %s on %s', (a, b) => expect(contrast(p[a], p[b])).toBeGreaterThanOrEqual(4.5));
  it.each(CONTROLS)('control %s on %s', (a, b) => expect(contrast(p[a], p[b])).toBeGreaterThanOrEqual(3));
});
