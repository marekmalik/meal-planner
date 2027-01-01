import { describe, expect, it } from 'vitest';
import { pickWeek, type RotationInput } from '../../src/core/rotation.js';
import { CATEGORY_DIR, type Bilkovina, type HistoryEntry, type Omacka, type Recipe, type RecipeStav, type RecipeTyp } from '../../src/types.js';

function makeRecipe(
  slug: string,
  stav: RecipeStav,
  bilkovina: Bilkovina | null,
  omacka: Omacka | null,
  casMin: number | null,
  typ: RecipeTyp = 'hlavni-jidlo',
): Recipe {
  return {
    slug,
    path: `recepty/${CATEGORY_DIR[typ]}/${slug}.md`,
    title: slug,
    typ,
    stav,
    porce: 4,
    casMin,
    bilkovina,
    omacka,
    priprava: null,
    kuchyne: null,
    zdroj: null,
    stitky: [],
    nakup: [],
    nakupHash: null,
    ingredients: [],
    body: '',
    raw: '',
  };
}

const POOL: Recipe[] = [
  makeRecipe('kremove-citronovo-peprove-kure', 'overeno', 'kure', 'smetanova', 20),
  makeRecipe('creamy-garlic-chicken', 'overeno', 'kure', 'smetanova', 30),
  makeRecipe('kureci-nudlicky-s-kokosovym-mlekem', 'overeno', 'kure', 'kokosova', 30),
  makeRecipe('kremove-rajcatove-testoviny', 'overeno', 'bez-masa', 'rajcatova', 25),
  makeRecipe('dusena-krkovice-s-cibuli-a-bylinkami', 'overeno', 'veprove', 'vyvarova', 120),
  makeRecipe('hovezi-dusene-se-zeleninou-z-pomaleho-hrnce', 'overeno', 'hovezi', 'vyvarova', 360),
  makeRecipe('pecena-zelenina-s-noky-a-pestem', 'overeno', 'bez-masa', 'bez-omacky', 40),
  makeRecipe('korejske-hovezi-misky-s-ryzi', 'novinka', 'hovezi', 'asijska', 30),
  makeRecipe('cesnekove-spagety-s-krevetami-na-olivovem-oleji', 'novinka', 'morske-plody', 'olejova', 20),
  makeRecipe('chana-masala', 'novinka', 'lusteniny', 'kokosova', 35),
];

const base = (seed: number, over: Partial<RotationInput> = {}): RotationInput => ({
  candidates: POOL,
  history: [],
  weekStart: '2026-11-02',
  days: ['thu', 'sat'],
  cooldownDays: 14,
  seed,
  ...over,
});

const seeds = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

function satNovinkaCount(over: Partial<RotationInput>): number {
  return seeds(200).filter((seed) => pickWeek(base(seed, over)).picks.sat?.stav === 'novinka').length;
}

function novinkaEntry(date: string): HistoryEntry {
  return { date, day: 'sat', recipeSlug: 'chana-masala', bilkovina: 'lusteniny', omacka: 'kokosova', stav: 'novinka' };
}

describe('novinky modes', () => {
  it('none never picks a novinka', () => {
    for (const seed of seeds(200)) {
      const { picks } = pickWeek(base(seed, { novinky: 'none' }));
      expect(Object.values(picks).some((r) => r?.stav === 'novinka')).toBe(false);
    }
  });

  it('often picks a novinka on Saturday clearly more often than sometimes', () => {
    const often = satNovinkaCount({ novinky: 'often' });
    const sometimes = satNovinkaCount({ novinky: 'sometimes' });
    expect(sometimes).toBeGreaterThan(0);
    expect(often).toBeGreaterThan(1.5 * sometimes);
  });

  it('often respects the 7-day gap', () => {
    // Saturday 2026-11-07: a novinka 5 days earlier blocks, one 8 days earlier does not.
    expect(satNovinkaCount({ novinky: 'often', history: [novinkaEntry('2026-11-02')] })).toBe(0);
    expect(satNovinkaCount({ novinky: 'often', history: [novinkaEntry('2026-10-30')] })).toBeGreaterThan(0);
  });

  it('absent mode behaves as sometimes', () => {
    for (const seed of seeds(50)) {
      const implicit = pickWeek(base(seed));
      const explicit = pickWeek(base(seed, { novinky: 'sometimes' }));
      expect(implicit.picks).toEqual(explicit.picks);
    }
  });
});

describe('hard-rule relaxation', () => {
  it('fills days with distinct slugs when only one protein is available', () => {
    const chicken = POOL.filter((r) => r.bilkovina === 'kure');
    const result = pickWeek(base(1, { candidates: chicken, novinky: 'none' }));
    const thu = result.picks.thu!;
    const sat = result.picks.sat!;
    expect(thu).toBeDefined();
    expect(sat).toBeDefined();
    expect(thu.slug).not.toBe(sat.slug);
    expect(result.log).toContain('hard rules relaxed for sat');
  });

  it('still throws when a single recipe must fill two days', () => {
    const single = POOL.filter((r) => r.slug === 'creamy-garlic-chicken');
    expect(() => pickWeek(base(1, { candidates: single }))).toThrow(/No recipe satisfies the rules for sat/);
  });
});
