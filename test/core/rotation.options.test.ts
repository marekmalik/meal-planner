import { describe, expect, it } from 'vitest';
import { pickWeek, weekOptions, type RotationInput, type WeekOption } from '../../src/core/rotation.js';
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

const keyOf = (o: WeekOption) =>
  (Object.keys(o.picks) as Day[]).map((d) => `${d}=${o.picks[d]!.slug}`).join('|');

// Last Saturday before the 2026-11-02 week.
const lastSat: HistoryEntry = {
  date: '2026-10-31',
  day: 'sat',
  recipeSlug: 'kremove-citronovo-peprove-kure',
  bilkovina: 'kure',
  omacka: 'smetanova',
  stav: 'overeno',
};

describe('weekOptions', () => {
  it('every option satisfies the hard rules', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const options = weekOptions(base(seed), 8);
      expect(options.length).toBeGreaterThan(0);
      for (const o of options) {
        const thu = o.picks.thu!;
        const sat = o.picks.sat!;
        expect(Object.keys(o.picks).sort()).toEqual(['sat', 'thu']);
        expect(thu.slug).not.toBe(sat.slug);
        expect(thu.bilkovina).not.toBe(sat.bilkovina);
        expect(thu.omacka).not.toBe(sat.omacka);
        expect([thu, sat].filter((r) => r.stav === 'novinka').length).toBeLessThanOrEqual(1);
        expect(thu.stav).not.toBe('novinka');
        expect(thu.slug).not.toBe('palacinky');
        expect(sat.slug).not.toBe('palacinky');
      }
    }
  });

  it('sorts options by score and caps them at limit', () => {
    for (const limit of [1, 3, 8]) {
      const options = weekOptions(base(7), limit);
      expect(options.length).toBe(limit);
      for (let i = 1; i < options.length; i++) {
        expect(options[i - 1]!.score).toBeGreaterThanOrEqual(options[i]!.score);
      }
    }
    const all = weekOptions(base(7), 10_000);
    const keys = all.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('reroll keeps the rules vs thursday and avoids excluded slugs', () => {
    const thu = POOL[0]!;
    const excludedSlug = 'dusena-krkovice-s-cibuli-a-bylinkami';
    for (let seed = 1; seed <= 30; seed++) {
      const options = weekOptions(base(seed, { days: ['sat'], keep: { thu }, exclude: { sat: [excludedSlug] } }), 8);
      expect(options.length).toBeGreaterThan(0);
      for (const o of options) {
        expect(Object.keys(o.picks)).toEqual(['sat']);
        const sat = o.picks.sat!;
        expect(sat.slug).not.toBe(excludedSlug);
        expect(sat.slug).not.toBe(thu.slug);
        expect(sat.bilkovina).not.toBe(thu.bilkovina);
        expect(sat.omacka).not.toBe(thu.omacka);
      }
    }
  });

  it('scores a never-cooked quick thursday recipe at 60', () => {
    const options = weekOptions(base(1, { days: ['thu'] }), 8);
    expect(options[0]!.score).toBe(60);
    expect(options[0]!.picks.thu!.casMin).toBeLessThanOrEqual(45);
    // Slow weekday recipes lose 30.
    const slow = weekOptions(base(1, { days: ['thu'] }), 10_000).find((o) => o.picks.thu!.casMin! > 45)!;
    expect(slow.score).toBe(30);
  });

  it('returns [] when every combination conflicts', () => {
    const candidates = [
      makeRecipe('a', 'overeno', 'kure', 'smetanova', 20),
      makeRecipe('b', 'overeno', 'kure', 'rajcatova', 20),
    ];
    expect(weekOptions(base(1, { candidates }), 8)).toEqual([]);
  });

  it('returns [] when a day has an empty pool', () => {
    const candidates = [makeRecipe('a', 'overeno', 'kure', 'smetanova', 20)];
    expect(weekOptions(base(1, { candidates, days: ['sat'], exclude: { sat: ['a'] } }), 8)).toEqual([]);
  });

  it('penalizes a thursday that repeats the previous dish protein or sauce', () => {
    const satRecipe = makeRecipe('sat-dish', 'overeno', 'hovezi', 'vyvarova', 60);
    const candidates = [
      makeRecipe('thu-chicken', 'overeno', 'kure', 'kokosova', 20),
      makeRecipe('thu-cream', 'overeno', 'veprove', 'smetanova', 20),
      makeRecipe('thu-other', 'overeno', 'morske-plody', 'rajcatova', 20),
      satRecipe,
    ];
    // Two weeks back, so the last-week terms do not apply.
    const history: HistoryEntry[] = [{ ...lastSat, date: '2026-10-24' }];
    const options = weekOptions(base(1, { candidates, history, weekStart: '2026-11-02' }), 10_000);
    const byThu = (slug: string) => options.find((o) => o.picks.thu!.slug === slug && o.picks.sat!.slug === 'sat-dish')!;
    expect(byThu('thu-other').score - byThu('thu-chicken').score).toBe(40);
    expect(byThu('thu-other').score - byThu('thu-cream').score).toBe(25);
    // Saturday is not the first day, so it gets no adjacency term.
    const satChicken = options.find((o) => o.picks.thu!.slug === 'thu-other' && o.picks.sat!.slug === 'thu-chicken')!;
    const satCream = options.find((o) => o.picks.thu!.slug === 'thu-other' && o.picks.sat!.slug === 'thu-cream')!;
    expect(satChicken.score).toBe(satCream.score);
  });

  it('pickWeek prefers a non-chicken thursday after a chicken saturday', () => {
    const candidates = [
      makeRecipe('thu-chicken', 'overeno', 'kure', 'kokosova', 20),
      makeRecipe('thu-pork', 'overeno', 'veprove', 'rajcatova', 20),
      makeRecipe('sat-beef', 'overeno', 'hovezi', 'vyvarova', 60),
    ];
    const history: HistoryEntry[] = [{ ...lastSat, date: '2026-10-24' }];
    // pickWeek draws among the top 3 weighted by score, so compare frequencies.
    const chickenThursdays = (h: HistoryEntry[]) => {
      let n = 0;
      for (let seed = 1; seed <= 200; seed++) {
        if (pickWeek(base(seed, { candidates, history: h })).picks.thu!.bilkovina === 'kure') n++;
      }
      return n;
    };
    const withAdjacency = chickenThursdays(history);
    expect(withAdjacency).toBeLessThan(20);
    expect(withAdjacency).toBeLessThan(chickenThursdays([]));
  });

  it('is deterministic', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const a = weekOptions(base(seed, { history: [lastSat] }), 8).map((o) => [keyOf(o), o.score]);
      const b = weekOptions(base(seed, { history: [lastSat] }), 8).map((o) => [keyOf(o), o.score]);
      expect(a).toEqual(b);
    }
  });
});
