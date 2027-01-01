import { describe, expect, it, vi } from 'vitest';
import { pickWeek, type RotationInput } from '../../src/core/rotation.js';
import { chooseWeek } from '../../src/ops/choose.js';
import { plannable } from '../../src/ops/common.js';
import { rerollDay } from '../../src/ops/reroll.js';
import { runTick } from '../../src/ops/tick.js';
import { DEFAULT_ALLOWED_BILKOVINA, type HistoryEntry, type MealChoiceRequest, type MealChooser } from '../../src/types.js';
import { makeDeps, samplePool } from '../helpers/fakes.js';

const pool = samplePool();
const bySlug = new Map(pool.map((r) => [r.slug, r]));
const lastSat: HistoryEntry = {
  date: '2026-10-31',
  day: 'sat',
  recipeSlug: 'creamy-garlic-chicken',
  bilkovina: 'kure',
  omacka: 'smetanova',
  stav: 'overeno',
};
const input = (over: Partial<RotationInput> = {}): RotationInput => ({
  candidates: pool.filter((r) => plannable(r, { allowedBilkovina: [...DEFAULT_ALLOWED_BILKOVINA] })),
  history: [lastSat],
  weekStart: '2026-11-02',
  days: ['thu', 'sat'],
  cooldownDays: 14,
  seed: 7,
  ...over,
});
const chooser = (impl: (req: MealChoiceRequest) => Promise<{ index: number; reason: string }>) => {
  const choose = vi.fn(impl);
  return { mealChooser: { choose } as MealChooser, choose };
};

describe('chooseWeek', () => {
  it('uses the rules without a chooser', async () => {
    const { deps } = makeDeps();
    expect(await chooseWeek(deps, input(), bySlug)).toEqual(pickWeek(input()));
  });

  it('plans the option the chooser picks and logs the reason', async () => {
    const env = makeDeps();
    const { mealChooser, choose } = chooser(async (req) => ({ index: req.options.length - 1, reason: 'more variety' }));
    const res = await chooseWeek({ ...env.deps, mealChooser }, input(), bySlug);
    const req = choose.mock.calls[0]![0];
    const last = req.options.at(-1)!;
    expect(res.picks.thu!.title).toBe(last.dishes[0]!.title);
    expect(res.picks.sat!.title).toBe(last.dishes[1]!.title);
    expect(res.log.at(-1)).toBe('ai: more variety');
    expect(req.previous?.title).toBe(bySlug.get('creamy-garlic-chicken')!.title);
    expect(req.recent).toHaveLength(1);
    expect(req.fixed).toEqual([]);
    expect(req.options.length).toBeGreaterThan(1);
    expect(req.options.length).toBeLessThanOrEqual(8);
    expect(last.dishes[0]!.ingredients).not.toContain('sůl');
  });

  it('falls back to the rules when the chooser fails or answers out of range', async () => {
    const env = makeDeps();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = chooser(async () => {
      throw new Error('quota');
    });
    expect(await chooseWeek({ ...env.deps, mealChooser: failing.mealChooser }, input(), bySlug)).toEqual(pickWeek(input()));
    const outOfRange = chooser(async () => ({ index: 99, reason: '' }));
    expect(await chooseWeek({ ...env.deps, mealChooser: outOfRange.mealChooser }, input(), bySlug)).toEqual(pickWeek(input()));
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('a reroll sends the kept day as fixed', async () => {
    const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
    const { mealChooser, choose } = chooser(async () => ({ index: 0, reason: 'ok' }));
    await rerollDay({ ...env.deps, mealChooser }, { day: 'sat', actor: { kind: 'cli', id: 't' } });
    const req = choose.mock.calls[0]![0];
    expect(req.fixed.map((d) => d.day)).toEqual(['thu']);
    expect(req.options.every((o) => o.dishes.length === 1 && o.dishes[0]!.day === 'sat')).toBe(true);
  });
});
