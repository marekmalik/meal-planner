import { describe, expect, it } from 'vitest';
import { formatNakup, parseNakup } from '../../src/recipes/nakup.js';

describe('parseNakup', () => {
  it('parses query and grams', () => {
    expect(parseNakup('kuřecí prsa | 500 g')).toEqual({
      raw: 'kuřecí prsa | 500 g',
      dotaz: 'kuřecí prsa',
      mnozstvi: 500,
      jednotka: 'g',
      bio: true,
      spiz: false,
    });
  });

  it('converts litres with a decimal comma to ml', () => {
    expect(parseNakup('mléko | 1,5 l')).toMatchObject({ dotaz: 'mléko', mnozstvi: 1500, jednotka: 'ml' });
  });

  it('converts kg to g', () => {
    expect(parseNakup('mouka | 1.25 KG')).toMatchObject({ mnozstvi: 1250, jednotka: 'g' });
  });

  it('parses the spiz flag', () => {
    expect(parseNakup('sůl | spiz')).toMatchObject({ dotaz: 'sůl', mnozstvi: null, jednotka: null, spiz: true, bio: true });
  });

  it('parses the nebio flag', () => {
    expect(parseNakup('smetana | 300 ml | nebio')).toMatchObject({ dotaz: 'smetana', mnozstvi: 300, jednotka: 'ml', bio: false });
  });

  it('reports errors', () => {
    expect(parseNakup(' | 500 g')).toEqual({ error: 'missing query' });
    expect(parseNakup('mouka | 500 g | 1 kg')).toEqual({ error: 'more than one amount' });
    expect(parseNakup('mouka | hodně')).toEqual({ error: 'unknown part "hodně"' });
  });

  it('roundtrips through formatNakup', () => {
    for (const [input, canonical] of [
      ['kuřecí prsa | 500 g', 'kuřecí prsa | 500 g'],
      ['mléko | 1,5 l', 'mléko | 1500 ml'],
      ['sůl | SPIZ', 'sůl | spiz'],
      ['smetana | nebio | 300ml', 'smetana | 300 ml | nebio'],
      ['citron | 1 ks', 'citron | 1 ks'],
      ['máslo | 0.25 kg | spiz | nebio', 'máslo | 250 g | nebio | spiz'],
    ] as const) {
      const parsed = parseNakup(input);
      if ('error' in parsed) throw new Error(parsed.error);
      const formatted = formatNakup(parsed);
      expect(formatted).toBe(canonical);
      expect(formatNakup(parseNakup(formatted) as Exclude<ReturnType<typeof parseNakup>, { error: string }>)).toBe(canonical);
    }
  });

  it('formats decimals without trailing zeros', () => {
    expect(formatNakup({ dotaz: 'x', mnozstvi: 1.5, jednotka: 'ks', bio: true, spiz: false })).toBe('x | 1.5 ks');
  });
});
