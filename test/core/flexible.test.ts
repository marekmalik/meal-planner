import { describe, expect, it } from 'vitest';
import { pickWeek, weekOptions, type RotationInput } from '../../src/core/rotation.js';
import { dateOfDay, isSendDue, pragueToUtc, sendDateFor, sendsWeekAhead, sortKeys, windowClosed } from '../../src/core/week.js';
import { verifyToken, newNonce, signToken } from '../../src/links/token.js';
import { mealSlots, mealLabel, targetLabelCs, targetOf, itemsForTarget } from '../../src/ops/common.js';
import { BILKOVINA, DAYS, OMACKA, type ActionTarget, type Recipe, type RecipeTyp, type SlotKey } from '../../src/types.js';
import { makeRecipe } from '../helpers/fakes.js';

const WEEK = '2027-01-04';

function mains(n: number): Recipe[] {
  return Array.from({ length: n }, (_, i) =>
    makeRecipe(`main-${i}`, 'overeno', BILKOVINA[i % BILKOVINA.length]!, OMACKA[i % OMACKA.length]!, 20 + i),
  );
}

function others(typ: RecipeTyp, n: number): Recipe[] {
  return Array.from({ length: n }, (_, i) =>
    makeRecipe(`${typ}-${i}`, 'overeno', 'kure', 'jina', 20, { typ, bilkovina: null, omacka: null, casMin: null, nakup: [] }),
  );
}

const input = (over: Partial<RotationInput>): RotationInput => ({
  candidates: mains(30), history: [], weekStart: WEEK, days: ['thu'], cooldownDays: 14, seed: 1, ...over,
});

const slugs = (picks: Partial<Record<SlotKey, Recipe>>): string[] => Object.values(picks).map((r) => r!.slug);

describe('weeks with more meals', () => {
  it('plans seven different main dishes', () => {
    const { picks } = pickWeek(input({ days: [...DAYS], allowRepeats: true }));
    expect(new Set(slugs(picks)).size).toBe(7);
  });

  it('plans 28 meals of one category quickly, including the variants for the AI', () => {
    const days = DAYS.flatMap((d): SlotKey[] => [d, `${d}-2`, `${d}-3`, `${d}-4`]);
    const started = performance.now();
    const options = weekOptions(input({ candidates: mains(200), days, allowRepeats: true }), 8);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(options.length).toBeGreaterThan(1);
    for (const o of options) expect(new Set(slugs(o.picks)).size).toBe(28);
  });

  it('plans a category without proteins, sauces and shopping lists', () => {
    const days: SlotKey[] = ['mon', 'sat', 'sat-2'];
    const { picks } = pickWeek(input({ candidates: [...mains(5), ...others('polevka', 3)], category: 'polevka', days }));
    expect(slugs(picks).sort()).toEqual(['polevka-0', 'polevka-1', 'polevka-2']);
  });

  it('repeats the least used recipe only when repeats are allowed', () => {
    const base = input({ candidates: others('polevka', 2), category: 'polevka', days: ['mon', 'tue', 'wed', 'thu'] });
    expect(() => pickWeek(base)).toThrow('No recipe satisfies the rules for wed');
    const all = slugs(pickWeek({ ...base, allowRepeats: true }).picks).sort();
    expect(all).toEqual(['polevka-0', 'polevka-0', 'polevka-1', 'polevka-1']);
  });

  it('fails for a category without recipes', () => {
    expect(() => pickWeek(input({ category: 'salat', allowRepeats: true }))).toThrow('No recipe satisfies the rules');
  });

  it('plans new recipes only on the chosen days', () => {
    const candidates = [makeRecipe('new', 'novinka', 'kure', 'jina', 20), makeRecipe('old', 'overeno', 'ryba', 'jina', 20)];
    const picked = (novinkyDays: RotationInput['novinkyDays']) =>
      Array.from({ length: 40 }, (_, seed) => slugs(pickWeek(input({ candidates, novinkyDays, novinky: 'often', seed })).picks)[0]);
    expect(picked(undefined)).not.toContain('new');
    expect(picked(['thu'])).toContain('new');
  });

  it('samples the variants of a large collection instead of listing millions', () => {
    const started = performance.now();
    const options = weekOptions(input({ candidates: others('polevka', 150), category: 'polevka', days: ['mon', 'tue', 'wed'] }), 8);
    expect(options.length).toBe(8);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('meal keys', () => {
  it('sorts keys and resolves their dates', () => {
    expect(sortKeys(['sat-2', 'mon', 'sat', 'mon-3'])).toEqual(['mon', 'mon-3', 'sat', 'sat-2']);
    expect(dateOfDay(WEEK, 'sat-2')).toBe('2027-01-09');
  });

  it('reads the meals from the settings', () => {
    expect(mealSlots({ cookDays: ['thu', 'sat'], meals: null }).map((m) => [m.key, m.category])).toEqual([
      ['thu', 'hlavni-jidlo'],
      ['sat', 'hlavni-jidlo'],
    ]);
    const meals = [
      { day: 'sat' as const, category: 'polevka' as const },
      { day: 'mon' as const, category: 'hlavni-jidlo' as const },
      { day: 'sat' as const, category: 'hlavni-jidlo' as const },
    ];
    expect(mealSlots({ cookDays: ['mon', 'sat'], meals }).map((m) => [m.key, m.category])).toEqual([
      ['mon', 'hlavni-jidlo'],
      ['sat', 'polevka'],
      ['sat-2', 'hlavni-jidlo'],
    ]);
  });

  it('labels and targets a meal only when the day has more of them', () => {
    const items = [
      { day: 'thu' as const, slot: 1, category: 'hlavni-jidlo' as const },
      { day: 'sat' as const, slot: 1, category: 'polevka' as const },
      { day: 'sat' as const, slot: 2, category: 'hlavni-jidlo' as const },
    ];
    expect(items.map((i) => targetOf(i, items))).toEqual(['thu', 'sat-1', 'sat-2']);
    expect(items.map((i) => mealLabel(i, items))).toEqual([null, 'polévka', 'hlavní jídlo']);
    expect(itemsForTarget(items, 'sat')).toHaveLength(2);
    expect(itemsForTarget(items, 'sat-2')).toEqual([items[2]]);
    expect(itemsForTarget(items, 'thu-1')).toEqual([items[0]]);
    expect((['all', 'thu', 'sat', 'sat-1'] as ActionTarget[]).map((t) => targetLabelCs(items, t))).toEqual([
      'čtvrtek a sobota', 'čtvrtek', 'sobota', 'sobota (polévka)',
    ]);
  });

  it('signs links to one meal and keeps links to a day', () => {
    const key = 'test-link-signing-key-0123456789abcdef';
    for (const target of ['all', 'sat', 'sat-1', 'sat-4'] as ActionTarget[]) {
      const token = signToken({ kind: 'cart', planId: '00000000-0000-4000-8000-000000000000', target, nonce: newNonce(), exp: 2_000_000_000 }, key);
      const v = verifyToken(token, key, 1_800_000_000_000);
      expect(v.ok && v.payload.target).toBe(target);
    }
  });
});

describe('sending a week ahead', () => {
  const ahead = { sendDay: 'sun' as const, sendHour: 18, sendMinute: 0, cookDays: [...DAYS], pausedUntil: null };

  it('sends on Sunday for the next week, also over the turn of the year', () => {
    expect(sendsWeekAhead(ahead)).toBe(true);
    expect(sendDateFor('2026-12-28', ahead)).toBe('2026-12-27');
    expect(isSendDue(pragueToUtc('2027-01-03', 17, 59), ahead)).toMatchObject({ due: false, weekStart: WEEK, reason: 'not yet time' });
    expect(isSendDue(pragueToUtc('2027-01-03', 18), ahead)).toMatchObject({ due: true, weekStart: WEEK });
    expect(isSendDue(pragueToUtc('2026-12-27', 18), ahead)).toMatchObject({ due: true, weekStart: '2026-12-28' });
  });

  it('keeps sending before the first meal of the same week when it can', () => {
    const now = { ...ahead, sendDay: 'tue' as const, cookDays: ['thu' as const, 'sat' as const] };
    expect(sendsWeekAhead(now)).toBe(false);
    expect(isSendDue(pragueToUtc('2026-12-29', 18), now)).toMatchObject({ due: true, weekStart: '2026-12-28' });
  });

  it('catches up until the first meal when the send day was missed', () => {
    const s = { ...ahead, sendDay: 'fri' as const, cookDays: ['wed' as const] };
    expect(isSendDue(pragueToUtc('2027-01-05', 9), s)).toMatchObject({ due: true, weekStart: WEEK });
    expect(windowClosed(pragueToUtc('2027-01-05', 9), s)).toBe(false);
    expect(windowClosed(pragueToUtc('2027-01-06', 9), s)).toBe(true);
  });

  it('a pause is decided by the planned week', () => {
    const paused = { ...ahead, pausedUntil: '2027-01-10' };
    expect(isSendDue(pragueToUtc('2027-01-03', 18), paused).due).toBe(false);
    expect(isSendDue(pragueToUtc('2027-01-10', 18), paused)).toMatchObject({ due: true, weekStart: '2027-01-11' });
  });
});
