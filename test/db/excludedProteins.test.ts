import { describe, expect, it } from 'vitest';
import { excludedFromRow } from '../../src/db/repo.js';

const ORIGINAL = ['kure', 'hovezi', 'veprove', 'ryba', 'morske-plody', 'kruta', 'kachna', 'husa', 'kralik'];

describe('excluded proteins of a settings row', () => {
  it('reads the column and ignores values the app does not know', () => {
    expect(excludedFromRow({ excluded_bilkovina: ['vejce', 'veprove', 'jednorozec'], allowed_bilkovina: ['kure'] })).toEqual(['veprove', 'vejce']);
    expect(excludedFromRow({ excluded_bilkovina: [] })).toEqual([]);
  });

  it('before the migration excludes nothing for the original list', () => {
    expect(excludedFromRow({ allowed_bilkovina: ORIGINAL })).toEqual([]);
  });

  it('before the migration keeps a list the household changed', () => {
    expect(excludedFromRow({ allowed_bilkovina: [...ORIGINAL, 'lusteniny', 'bez-masa'] })).toEqual(['vejce', 'tofu']);
    expect(excludedFromRow({ allowed_bilkovina: ORIGINAL.filter((b) => b !== 'veprove') })).toEqual([
      'veprove', 'lusteniny', 'vejce', 'syr', 'tofu', 'bez-masa',
    ]);
  });
});
