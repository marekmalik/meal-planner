import { describe, expect, it } from 'vitest';
import { mealName, parseSlotKey, weekMeals } from '../../src/ops/describe.js';
import type { PlannedMeal } from '../../src/types.js';

describe('mealName', () => {
  it('gives the bare day for the only main dish of a day', () => {
    const sat = { day: 'sat', slot: 1, category: 'hlavni-jidlo' } as const;
    expect(mealName(sat, [{ day: 'thu', slot: 1, category: 'hlavni-jidlo' }, sat])).toBe('sat');
  });

  it('adds the category of another meal that is alone on its day', () => {
    const sat = { day: 'sat', slot: 1, category: 'polevka' } as const;
    expect(mealName(sat, [sat])).toBe('sat polevka');
  });

  it('numbers the meals of a day that has more of them', () => {
    const soup = { day: 'sat', slot: 1, category: 'polevka' } as const;
    const main = { day: 'sat', slot: 2, category: 'hlavni-jidlo' } as const;
    expect(mealName(soup, [soup, main])).toBe('sat-1 polevka');
    expect(mealName(main, [soup, main])).toBe('sat-2 hlavni-jidlo');
  });

  it('treats a missing slot and category as the first main dish', () => {
    expect(mealName({ day: 'thu' }, [{ day: 'thu' }, { day: 'sat' }])).toBe('thu');
    expect(mealName({ day: 'thu' }, [{ day: 'thu' }, { day: 'thu', slot: 2 }])).toBe('thu-1 hlavni-jidlo');
  });
});

describe('weekMeals', () => {
  it('lists one main dish per cooking day when no meals are set', () => {
    expect(weekMeals({ cookDays: ['thu', 'sat'], meals: null })).toBe('thu hlavni-jidlo, sat hlavni-jidlo');
  });

  it('joins the categories of a day and counts repeated ones', () => {
    const meals: PlannedMeal[] = [
      { day: 'mon', category: 'polevka' },
      { day: 'tue', category: 'hlavni-jidlo' },
      { day: 'mon', category: 'hlavni-jidlo' },
      { day: 'tue', category: 'hlavni-jidlo' },
    ];
    expect(weekMeals({ cookDays: ['mon', 'tue'], meals })).toBe('mon polevka + hlavni-jidlo, tue 2× hlavni-jidlo');
  });
});

describe('parseSlotKey', () => {
  it.each([
    ['sat', 'sat'],
    [' Sobota ', 'sat'],
    ['čtvrtek', 'thu'],
    ['sat-2', 'sat-2'],
    ['sobota 2', 'sat-2'],
    ['čt 1', 'thu-1'],
    ['Thursday-3', 'thu-3'],
    ['ne4', 'sun-4'],
  ])('reads "%s" as %s', (value, key) => {
    expect(parseSlotKey(value)).toBe(key);
  });

  it.each(['sat-5', 'sat-0', 'sat-12', 'someday', 'someday 2', '2', ''])('rejects "%s"', (value) => {
    expect(parseSlotKey(value)).toBeNull();
  });
});
