import { describe, expect, it } from 'vitest';
import { recordCookedMeal } from '../../src/ops/cooked.js';
import { getWeekPlan, previewPlan } from '../../src/ops/plan.js';
import { runTick } from '../../src/ops/tick.js';
import { makeDeps, makeRecipe } from '../helpers/fakes.js';

const actor = { kind: 'cli' as const, id: 'test' };
const THU = '2026-11-05';

/** Sent plan for week 2026-11-02, then the clock moves to fri 2026-11-06 so thu is past. */
async function pastEnv() {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  const out = await runTick(env.deps, { source: 'manual' });
  expect(out.kind).toBe('sent');
  env.clock.now = new Date('2026-11-06T18:00:00Z');
  return env;
}

async function thuSlug(env: Awaited<ReturnType<typeof pastEnv>>) {
  const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
  return plan.items.find((i) => i.day === 'thu' && i.replacedBy === null)!.recipeSlug;
}

async function otherSlug(env: Awaited<ReturnType<typeof pastEnv>>, ...not: (string | null)[]) {
  return (await env.recipes.list()).map((r) => r.slug).find((s) => !not.includes(s))!;
}

describe('recordCookedMeal', () => {
  it('replaces a past day with another recipe without sending email', async () => {
    const env = await pastEnv();
    const old = await thuSlug(env);
    const next = await otherSlug(env, old);

    const r = await recordCookedMeal(env.deps, { date: THU, slug: next, actor });
    expect(r).toMatchObject({ date: THU, day: 'thu', weekStart: '2026-11-02', changed: true });
    expect(r.previous?.slug).toBe(old);
    expect(r.now?.slug).toBe(next);

    const hist = (await env.repo.history('2026-10-01')).filter((h) => h.date === THU);
    expect(hist.map((h) => h.recipeSlug)).toEqual([next]);
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'record_cooked_meal', ok: true });
  });

  it('clears a day with slug null and can record a recipe on it again', async () => {
    const env = await pastEnv();
    const old = await thuSlug(env);

    const r = await recordCookedMeal(env.deps, { date: THU, slug: null, actor });
    expect(r).toMatchObject({ changed: true, now: null });
    expect(r.previous?.slug).toBe(old);
    expect((await env.repo.history('2026-10-01')).some((h) => h.date === THU)).toBe(false);
    const view = await getWeekPlan(env.deps, { weekStart: '2026-11-02' });
    expect(view.empty).toContainEqual({ day: 'thu', date: THU });
    expect(view.current.some((c) => c.item.day === 'thu')).toBe(false);
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'record_no_meal', ok: true });
    expect(env.mailer.sent).toHaveLength(1);

    const next = await otherSlug(env, old);
    const r2 = await recordCookedMeal(env.deps, { date: THU, slug: next, actor });
    expect(r2).toMatchObject({ changed: true, previous: null });
    expect(r2.now?.slug).toBe(next);
    const hist = (await env.repo.history('2026-10-01')).filter((h) => h.date === THU);
    expect(hist.map((h) => h.recipeSlug)).toEqual([next]);
  });

  it('reports no change when the slot already holds that recipe', async () => {
    const env = await pastEnv();
    const old = await thuSlug(env);
    const before = (await env.repo.getPlanByWeek('2026-11-02'))!.items.length;

    const r = await recordCookedMeal(env.deps, { date: THU, slug: old, actor });
    expect(r.changed).toBe(false);
    expect(r.previous?.slug).toBe(old);
    expect(r.now?.slug).toBe(old);
    expect((await env.repo.getPlanByWeek('2026-11-02'))!.items).toHaveLength(before);
  });

  it('rejects a future date', async () => {
    const env = await pastEnv();
    const slug = await otherSlug(env);
    await expect(recordCookedMeal(env.deps, { date: '2026-11-07', slug, actor })).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('rejects a date without a planned slot and lists the planned days', async () => {
    const env = await pastEnv();
    const slug = await otherSlug(env);
    await expect(recordCookedMeal(env.deps, { date: '2026-11-06', slug, actor })).rejects.toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('thu 2026-11-05'),
    });
  });

  it('rejects a week without a plan', async () => {
    const env = await pastEnv();
    const slug = await otherSlug(env);
    await expect(recordCookedMeal(env.deps, { date: '2026-10-29', slug, actor })).rejects.toMatchObject({
      code: 'no_plan',
    });
  });

  it('rejects an unknown recipe', async () => {
    const env = await pastEnv();
    await expect(recordCookedMeal(env.deps, { date: THU, slug: 'neexistuje', actor })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('a dish that was not cooked is free for the next plans', () => {
  // Three rotation-ready recipes with distinct protein and sauce: a week plans two, one stays unused.
  const pool = () => [
    makeRecipe('a-kure', 'overeno', 'kure', 'smetanova', 30),
    makeRecipe('b-hovezi', 'overeno', 'hovezi', 'rajcatova', 30),
    makeRecipe('c-veprove', 'overeno', 'veprove', 'kokosova', 30),
  ];

  async function smallEnv() {
    const env = makeDeps({ now: '2026-11-03T17:30:00Z', recipes: pool() });
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
    env.clock.now = new Date('2026-11-06T18:00:00Z');
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    const thu = plan.items.find((i) => i.day === 'thu')!.recipeSlug!;
    const sat = plan.items.find((i) => i.day === 'sat')!.recipeSlug!;
    const unused = pool().map((r) => r.slug).find((s) => s !== thu && s !== sat)!;
    return { env, thu, unused };
  }

  async function nextWeek(env: ReturnType<typeof makeDeps>) {
    const [week] = await previewPlan(env.deps, { weekStart: '2026-11-09' });
    return { slugs: week!.items.map((i) => i.recipe.slug), relaxed: week!.relaxed };
  }

  it('without a correction the planned dish is in cooldown', async () => {
    const { env } = await smallEnv();
    const next = await nextWeek(env);
    expect(next.relaxed.length).toBeGreaterThan(0);
    expect(next.relaxed.every((r) => r.cooldownUsed < 14)).toBe(true);
    expect(next.slugs).toHaveLength(2);
  });

  it('after record_no_meal the planned dish can be planned again within the cooldown', async () => {
    const { env, thu, unused } = await smallEnv();
    await recordCookedMeal(env.deps, { date: THU, slug: null, actor });
    const next = await nextWeek(env);
    expect(next.relaxed).toEqual([]);
    expect(next.slugs.sort()).toEqual([thu, unused].sort());
  });

  it('after record_cooked_meal the planned dish is free and the cooked one is in cooldown', async () => {
    const { env, thu, unused } = await smallEnv();
    await recordCookedMeal(env.deps, { date: THU, slug: unused, actor });
    const next = await nextWeek(env);
    expect(next.slugs).toContain(thu);
    // The one full-cooldown pick is the originally planned dish; the other day had to relax.
    expect(next.relaxed).toHaveLength(1);
  });
});
