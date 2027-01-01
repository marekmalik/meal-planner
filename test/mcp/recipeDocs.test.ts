import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('embedded recipe docs', () => {
  it('match docs/ (run npm run gen:docs after editing them)', async () => {
    // @ts-expect-error plain JS script without types
    const { render, OUT } = await import('../../scripts/gen-recipe-docs.mjs');
    expect(readFileSync(OUT, 'utf8')).toBe(render());
  });
});
