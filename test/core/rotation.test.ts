import { describe, expect, it } from 'vitest';
import { pickWeek, type RotationInput } from '../../src/core/rotation.js';
import { addDays, dateOfDay, diffDays } from '../../src/core/week.js';
import { CATEGORY_DIR, type Bilkovina, type Day, type HistoryEntry, type Omacka, type Recipe, type RecipeStav, type RecipeTyp } from '../../src/types.js';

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
  makeRecipe('kureci-prsa-s-kremovou-houbovou-omackou', 'overeno', 'kure', 'smetanova', 30),
  makeRecipe('kureci-nudlicky-s-kokosovym-mlekem', 'overeno', 'kure', 'kokosova', 30),
  makeRecipe('kremove-rajcatove-testoviny', 'overeno', 'bez-masa', 'rajcatova', 25),
  makeRecipe('dusena-krkovice-s-cibuli-a-bylinkami', 'overeno', 'veprove', 'vyvarova', 120),
  makeRecipe('hovezi-dusene-se-zeleninou-z-pomaleho-hrnce', 'overeno', 'hovezi', 'vyvarova', 360),
  makeRecipe('hovezi-zadni-ala-licka-z-pomaleho-hrnce', 'overeno', 'hovezi', 'vyvarova', 360),
  makeRecipe('pecena-zelenina-s-noky-a-pestem', 'overeno', 'bez-masa', 'bez-omacky', 40),
  makeRecipe('korejske-hovezi-misky-s-ryzi', 'novinka', 'hovezi', 'asijska', 30),
  makeRecipe('cesnekove-spagety-s-krevetami-na-olivovem-oleji', 'novinka', 'morske-plody', 'olejova', 20),
  makeRecipe('chana-masala', 'novinka', 'lusteniny', 'kokosova', 35),
  makeRecipe('palacinky', 'overeno', null, null, null, 'snidane-a-svacina'),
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

const slugs = (r: { picks: Partial<Record<Day, Recipe>> }) =>
  Object.fromEntries(Object.entries(r.picks).map(([d, rec]) => [d, rec!.slug]));

describe('rotation', () => {
  it('is deterministic for a seed', () => {
    for (let seed = 1; seed <= 10; seed++) {
      expect(slugs(pickWeek(base(seed)))).toEqual(slugs(pickWeek(base(seed))));
    }
  });

  it('respects hard rules for many seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { picks } = pickWeek(base(seed));
      const thu = picks.thu!;
      const sat = picks.sat!;
      expect(thu.bilkovina).not.toBe(sat.bilkovina);
      expect(thu.omacka).not.toBe(sat.omacka);
      expect(thu.stav).not.toBe('novinka');
      expect(thu.slug).not.toBe('palacinky');
      expect(sat.slug).not.toBe('palacinky');
    }
  });

  it('reroll keeps thursday and avoids excluded slugs', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const first = pickWeek(base(seed));
      const thu = first.picks.thu!;
      const sat = first.picks.sat!;
      const reroll = pickWeek(base(seed + 1000, { days: ['sat'], keep: { thu }, exclude: { sat: [sat.slug] } }));
      expect(Object.keys(reroll.picks)).toEqual(['sat']);
      const newSat = reroll.picks.sat!;
      expect(newSat.slug).not.toBe(sat.slug);
      expect(newSat.slug).not.toBe(thu.slug);
      expect(newSat.bilkovina).not.toBe(thu.bilkovina);
      expect(newSat.omacka).not.toBe(thu.omacka);
    }
  });

  it('12-week simulation stays within the rules', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const history: HistoryEntry[] = [];
      let relaxedCount = 0;
      for (let w = 0; w < 12; w++) {
        const weekStart = addDays('2026-11-02', 7 * w);
        const result = pickWeek(base(seed * 100 + w, { history: [...history], weekStart }));
        relaxedCount += result.relaxed.length;
        const thu = result.picks.thu!;
        const sat = result.picks.sat!;
        expect(thu.bilkovina).not.toBe(sat.bilkovina);
        expect(thu.omacka).not.toBe(sat.omacka);
        expect(thu.stav).not.toBe('novinka');
        for (const [day, r] of [['thu', thu], ['sat', sat]] as const) {
          history.push({
            date: dateOfDay(weekStart, day),
            day,
            recipeSlug: r.slug,
            bilkovina: r.bilkovina,
            omacka: r.omacka,
            stav: r.stav,
          });
        }
      }
      expect(relaxedCount, `seed ${seed}`).toBeLessThanOrEqual(2);
      const novinky = history.filter((h) => h.stav === 'novinka');
      for (let i = 1; i < novinky.length; i++) {
        expect(diffDays(novinky[i]!.date, novinky[i - 1]!.date)).toBeGreaterThanOrEqual(14);
      }
    }
  });
});
