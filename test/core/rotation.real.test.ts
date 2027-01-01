import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickWeek } from '../../src/core/rotation.js';
import { addDays, dateOfDay } from '../../src/core/week.js';
import { LocalRecipeSource } from '../../src/recipes/local.js';
import { plannable } from '../../src/ops/common.js';
import { DEFAULT_ALLOWED_BILKOVINA, type Day, type HistoryEntry } from '../../src/types.js';

// Guards the rules against the real, small recipe pool (migrated fixtures).
describe('rotation over the real recipes', async () => {
  const all = await new LocalRecipeSource(join(import.meta.dirname, '../fixtures/recepty')).list();
  const candidates = all.filter((r) => plannable(r, { allowedBilkovina: [...DEFAULT_ALLOWED_BILKOVINA] }));
  const days: Day[] = ['thu', 'sat'];

  it('has enough tried main dishes to rotate', () => {
    expect(candidates.filter((r) => r.stav === 'overeno').length).toBeGreaterThanOrEqual(5);
    expect(candidates.every((r) => r.bilkovina !== 'bez-masa' && r.bilkovina !== 'lusteniny')).toBe(true);
  });

  it.each(Array.from({ length: 20 }, (_, i) => i + 1))('12 weeks with seed %i keep the hard rules', (seed) => {
    const history: HistoryEntry[] = [];
    let relaxations = 0;
    for (let w = 0; w < 12; w++) {
      const weekStart = addDays('2026-11-02', 7 * w);
      const res = pickWeek({ candidates, history, weekStart, days, cooldownDays: 14, seed: seed * 100 + w });
      relaxations += res.relaxed.length;
      const thu = res.picks.thu!;
      const sat = res.picks.sat!;
      expect(thu.bilkovina).not.toBe(sat.bilkovina);
      expect(thu.omacka).not.toBe(sat.omacka);
      expect(thu.stav).not.toBe('novinka');
      for (const day of days) {
        const r = res.picks[day]!;
        history.push({ date: dateOfDay(weekStart, day), day, recipeSlug: r.slug, bilkovina: r.bilkovina, omacka: r.omacka, stav: r.stav });
      }
    }
    expect(relaxations).toBeLessThanOrEqual(2);
  });

  it('rarely repeats the protein across the week boundary (sat -> next thu)', () => {
    let boundaries = 0;
    let sameProtein = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const history: HistoryEntry[] = [];
      let lastSat: HistoryEntry | null = null;
      for (let w = 0; w < 12; w++) {
        const weekStart = addDays('2026-11-02', 7 * w);
        const res = pickWeek({ candidates, history, weekStart, days, cooldownDays: 14, seed: seed * 100 + w });
        const thu = res.picks.thu!;
        if (lastSat !== null) {
          boundaries++;
          if (lastSat.bilkovina === thu.bilkovina) sameProtein++;
        }
        for (const day of days) {
          const r = res.picks[day]!;
          history.push({ date: dateOfDay(weekStart, day), day, recipeSlug: r.slug, bilkovina: r.bilkovina, omacka: r.omacka, stav: r.stav });
        }
        lastSat = history[history.length - 1]!;
      }
    }
    expect(sameProtein / boundaries).toBeLessThan(0.25);
  });
});
