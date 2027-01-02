import { describe, expect, it } from 'vitest';
import { mergePlans, nextBatch, type BatchSettings } from '../../src/core/batch.js';
import { DAYS, type Day, type Plan, type PlanItem } from '../../src/types.js';

const MON = '2026-11-02';
const settings: BatchSettings = { cookDays: [...DAYS], meals: null, mealsPerEmail: 2, sendDaysBefore: 3, pausedUntil: null };

function plan(weekStart: string, days: Day[], over: Partial<Plan> = {}): Plan {
  return {
    id: `${weekStart}-${days.join()}`, weekStart, createdAt: '', updatedAt: '', status: 'sent', emailMessageId: null,
    items: days.map((day) => ({ day, id: day, recipeSlug: day }) as PlanItem), ...over,
  };
}

describe('nextBatch', () => {
  it('takes the next meals without a plan, never today', () => {
    expect(nextBatch(settings, MON, [])).toEqual({ weekStart: MON, days: ['tue', 'wed'], part: 2, sendDate: '2026-10-31' });
    expect(nextBatch(settings, MON, [plan(MON, ['tue', 'wed'])])?.days).toEqual(['thu', 'fri']);
  });

  it('ends at the end of the week and starts the next one anew', () => {
    const sent = [plan(MON, ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'])];
    expect(nextBatch(settings, '2026-11-05', sent)?.days).toEqual(['sun']);
    sent.push(plan(MON, ['sun']));
    expect(nextBatch(settings, '2026-11-05', sent)).toEqual({ weekStart: '2026-11-09', days: ['mon', 'tue'], part: 1, sendDate: '2026-11-06' });
  });

  it('keeps the meals of one day together', () => {
    const meals = [
      { day: 'tue' as const, category: 'hlavni-jidlo' as const },
      { day: 'wed' as const, category: 'polevka' as const }, { day: 'wed' as const, category: 'hlavni-jidlo' as const },
      { day: 'fri' as const, category: 'hlavni-jidlo' as const },
    ];
    const s = { ...settings, meals, cookDays: ['tue', 'wed', 'fri'] as Day[] };
    expect(nextBatch(s, MON, [])?.days).toEqual(['tue', 'wed']);
    expect(nextBatch({ ...s, mealsPerEmail: 1 }, '2026-11-03', [])?.days).toEqual(['wed']);
  });

  it('leaves out paused days and plans that were not sent', () => {
    expect(nextBatch({ ...settings, pausedUntil: '2026-11-08' }, MON, [])).toMatchObject({ weekStart: '2026-11-09', days: ['mon', 'tue'] });
    expect(nextBatch(settings, MON, [plan(MON, ['tue'], { status: 'failed' })])?.days).toEqual(['tue', 'wed']);
  });
});

describe('mergePlans', () => {
  it('keeps a single plan and joins sent parts', () => {
    const one = plan(MON, ['thu'], { status: 'failed' });
    expect(mergePlans([])).toBeNull();
    expect(mergePlans([one])).toBe(one);
    const merged = mergePlans([plan(MON, ['mon']), one, plan(MON, ['tue'])]);
    expect(merged?.status).toBe('sent');
    expect(merged?.items.map((i) => i.day)).toEqual(['mon', 'tue']);
  });
});
