import { describe, expect, it } from 'vitest';
import { addToCart } from '../../src/ops/cart.js';
import { recordCookedMeal } from '../../src/ops/cooked.js';
import { setNextMeals } from '../../src/ops/nextMeals.js';
import { getWeekPlan, previewPlan } from '../../src/ops/plan.js';
import { rerollDay } from '../../src/ops/reroll.js';
import { setSchedule } from '../../src/ops/schedule.js';
import { runTick } from '../../src/ops/tick.js';
import {
  BILKOVINA, DAYS, DEFAULT_ALLOWED_BILKOVINA, OMACKA,
  type Day, type MealChoiceRequest, type PlanItem, type PlannedMeal, type Recipe, type RecipeTyp,
} from '../../src/types.js';
import { makeDeps, makeRecipe, type FakeEnv } from '../helpers/fakes.js';

const actor = { kind: 'mcp' as const, id: 'test' };
const NOW = '2026-11-03T17:30:00Z'; // Tue 18:30 Prague
const WEEK = '2026-11-02';

function mains(n: number): Recipe[] {
  return Array.from({ length: n }, (_, i) =>
    makeRecipe(
      `main-${i}`, 'overeno', DEFAULT_ALLOWED_BILKOVINA[i % DEFAULT_ALLOWED_BILKOVINA.length]!, OMACKA[i % OMACKA.length]!, 20,
    ),
  );
}

function others(typ: RecipeTyp, n: number, over: Partial<Recipe> = {}): Recipe[] {
  return Array.from({ length: n }, (_, i) =>
    makeRecipe(`${typ}-${i}`, 'overeno', 'kure', 'jina', 20, { typ, bilkovina: null, omacka: null, casMin: null, ...over }),
  );
}

const main = (day: Day): PlannedMeal => ({ day, category: 'hlavni-jidlo' });
const soup = (day: Day): PlannedMeal => ({ day, category: 'polevka' });

/** Saves the meals straight into the settings, so a test can also start from a week that setSchedule would refuse. */
function plan(env: FakeEnv, meals: PlannedMeal[]): void {
  env.repo.settings.meals = meals;
  env.repo.settings.cookDays = DAYS.filter((d) => meals.some((m) => m.day === d));
}

async function send(env: FakeEnv): Promise<void> {
  expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
}

async function current(env: FakeEnv, week = WEEK): Promise<PlanItem[]> {
  return (await env.repo.getPlanByWeek(week))!.items
    .filter((i) => i.replacedBy === null)
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || a.slot - b.slot);
}

const bySlot = (items: PlanItem[]): Record<string, string | null> =>
  Object.fromEntries(items.map((i) => [`${i.day}-${i.slot}`, i.recipeSlug]));

describe('planning any meals of a week', () => {
  it('plans five main dishes and two soups and sends one email', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(20), ...others('polevka', 5)] });
    plan(env, [main('wed'), main('thu'), soup('thu'), main('fri'), main('sat'), soup('sat'), main('sun')]);
    await send(env);
    const items = await current(env);
    expect(items).toHaveLength(7);
    for (const i of items) expect(i.recipeSlug!.startsWith(i.category === 'polevka' ? 'polevka-' : 'main-')).toBe(true);
    const dishes = items.filter((i) => i.category === 'hlavni-jidlo').map((i) => i.recipeSlug);
    expect(dishes).toHaveLength(5);
    expect(new Set(dishes).size).toBe(5);
    expect(env.mailer.sent).toHaveLength(1);
  });

  it('orders the meals of a day and numbers them', async () => {
    const env = makeDeps({
      now: NOW,
      recipes: [...mains(10), ...others('polevka', 2), ...others('salat', 2), ...others('snidane-a-svacina', 2)],
    });
    const s = await setSchedule(env.deps, {
      patch: {
        meals: [
          main('sun'), { day: 'sat', category: 'salat' }, main('sat'), main('sun'), soup('sat'), { day: 'sat', category: 'snidane-a-svacina' },
        ],
      },
      actor,
    });
    expect(s.cookDays).toEqual(['sat', 'sun']);
    expect(s.shortages).toBeUndefined();
    expect(s.summary).toContain(
      'úterý 18:00, jídla: sobota snídaně a svačina + polévka + hlavní jídlo + salát, neděle 2× hlavní jídlo, povoleno',
    );
    await send(env);
    const items = await current(env);
    expect(items.map((i) => [i.day, i.slot, i.category])).toEqual([
      ['sat', 1, 'snidane-a-svacina'],
      ['sat', 2, 'polevka'],
      ['sat', 3, 'hlavni-jidlo'],
      ['sat', 4, 'salat'],
      ['sun', 1, 'hlavni-jidlo'],
      ['sun', 2, 'hlavni-jidlo'],
    ]);
    expect(items[4]!.recipeSlug).not.toBe(items[5]!.recipeSlug);
  });

  it('fills saved breakfasts and snacks from the two categories they were split into', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('snidane', 1), ...others('svacina', 1), ...others('dezert', 3)] });
    plan(env, [main('thu'), { day: 'sat', category: 'snidane-a-svacina' }, { day: 'sun', category: 'snidane-a-svacina' }]);
    await send(env);
    const items = (await current(env)).filter((i) => i.category === 'snidane-a-svacina');
    expect(items.map((i) => i.recipeSlug).sort()).toEqual(['snidane-0', 'svacina-0']);
  });

  it('gives a requested breakfast to a saved breakfast and snack meal', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('snidane', 4)] });
    plan(env, [main('thu'), { day: 'sat', category: 'snidane-a-svacina' }]);
    await setNextMeals(env.deps, { slugs: ['snidane-2'], actor });
    await send(env);
    expect(bySlot(await current(env))['sat-1']).toBe('snidane-2');
  });

  it('plans the new categories in the order of the day', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('snidane', 2), ...others('priloha', 2), ...others('dezert', 2)] });
    await setSchedule(env.deps, {
      patch: { meals: (['dezert', 'priloha', 'hlavni-jidlo', 'snidane'] as const).map((category) => ({ day: 'sat' as const, category })) },
      actor,
    });
    await send(env);
    expect((await current(env)).map((i) => i.category)).toEqual(['snidane', 'hlavni-jidlo', 'priloha', 'dezert']);
  });

  it('refuses the old breakfast category together with the new ones', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('snidane', 2), ...others('svacina', 2)] });
    await expect(
      setSchedule(env.deps, { patch: { meals: [{ day: 'sat', category: 'snidane-a-svacina' }, { day: 'sun', category: 'svacina' }] }, actor }),
    ).rejects.toThrow('Plan either snidane-a-svacina, or snidane and svacina, not both');
  });

  it('sends the next week on Sunday over the turn of the year', async () => {
    const env = makeDeps({ now: '2027-01-03T17:30:00Z', recipes: mains(30) });
    env.repo.settings.sendDay = 'sun';
    env.repo.settings.cookDays = [...DAYS];
    expect(await runTick(env.deps, { source: 'pg_cron' })).toMatchObject({ kind: 'sent', weekStart: '2027-01-04' });
    expect(await current(env, '2027-01-04')).toHaveLength(7);
    expect(await runTick(env.deps, { source: 'pg_cron' })).toEqual({ kind: 'already_sent', weekStart: '2027-01-04' });
    expect(env.mailer.sent).toHaveLength(1);
    const [next] = await previewPlan(env.deps, {});
    expect(next!.weekStart).toBe('2027-01-11');
    env.clock.now = new Date('2027-01-04T09:00:00Z');
    expect((await getWeekPlan(env.deps, {})).weekStart).toBe('2027-01-04');
  });

  it('repeats the only recipe of a category and reports the shortage', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('polevka', 1)] });
    const s = await setSchedule(env.deps, { patch: { meals: [main('thu'), soup('thu'), soup('fri'), soup('sat')] }, actor });
    expect(s.shortages).toEqual([{ category: 'polevka', meals: 3, recipes: 1 }]);
    await send(env);
    const soups = (await current(env)).filter((i) => i.category === 'polevka');
    expect(soups.map((i) => i.recipeSlug)).toEqual(['polevka-0', 'polevka-0', 'polevka-0']);
  });

  it('refuses a category without recipes and keeps the settings', async () => {
    const env = makeDeps({ now: NOW, recipes: mains(5) });
    const before = structuredClone(env.repo.settings);
    await expect(setSchedule(env.deps, { patch: { meals: [main('thu'), soup('thu')] }, actor })).rejects.toMatchObject({
      code: 'invalid',
      message: 'No usable recipe in category polevka',
    });
    expect(env.repo.settings).toEqual(before);
  });

  it('does not skip the current week when a change moves the email to the week before', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z', recipes: mains(9) });
    Object.assign(env.repo.settings, { sendDay: 'wed', cookDays: ['sat', 'sun'] });
    const changed = await setSchedule(env.deps, { patch: { cookDays: ['mon', 'sat', 'sun'] }, actor });
    expect(changed.thisWeekUnplanned).toBe(true);
    expect((await runTick(env.deps, { source: 'pg_cron' })).kind).toBe('not_due');
    expect(env.repo.plans.size).toBe(0);
    expect(env.mailer.sent).toHaveLength(0);

    const back = await setSchedule(env.deps, { patch: { cookDays: ['sat', 'sun'] }, actor });
    expect(back.thisWeekUnplanned).toBeUndefined();
    env.clock.now = new Date('2026-11-04T17:30:00Z');
    expect(await runTick(env.deps, { source: 'pg_cron' })).toMatchObject({ kind: 'sent', weekStart: WEEK });
  });

  it('still reports a failed plan that was sent a week ahead and ran out of time', async () => {
    const env = makeDeps({ now: '2027-01-03T17:30:00Z', recipes: mains(9) });
    Object.assign(env.repo.settings, { sendDay: 'sun', cookDays: [...DAYS] });
    const { plan: claimed } = await env.repo.claimPlan('2027-01-04');
    await env.repo.setPlanStatus(claimed.id, 'failed');
    env.clock.now = new Date('2027-01-04T08:00:00Z');
    expect(await runTick(env.deps, { source: 'pg_cron' })).toMatchObject({ kind: 'skipped', weekStart: '2027-01-04' });
    expect(env.mailer.sent).toHaveLength(1);
  });

  it('keeps links to one meal when the other meal of the day was cleared', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('polevka', 2)] });
    plan(env, [soup('tue'), main('tue'), main('sat')]);
    env.repo.settings.sendDay = 'mon';
    env.clock.now = new Date('2026-11-02T17:30:00Z');
    await send(env);
    env.clock.now = new Date(NOW);
    await recordCookedMeal(env.deps, { date: '2026-11-03', slug: null, category: 'polevka', actor });
    env.repo.actions.clear();
    await rerollDay(env.deps, { day: 'sat', actor });
    expect([...env.repo.actions.values()].map((a) => `${a.kind} ${a.target}`)).toContain('reroll tue-2');
  });

  it('leaves out a category that has only new recipes when new recipes are switched off', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(5), ...others('polevka', 2, { stav: 'novinka' })] });
    plan(env, [soup('thu'), main('thu')]);
    env.repo.settings.novinky = 'none';
    await send(env);
    expect((await current(env)).map((i) => i.category)).toEqual(['hlavni-jidlo']);
    await expect(setSchedule(env.deps, { patch: { meals: [soup('thu'), main('thu')] }, actor })).rejects.toMatchObject({
      code: 'invalid',
      message: 'No usable recipe in category polevka',
    });
  });

  it('sends the email without a category that lost all its recipes and alerts', async () => {
    const env = makeDeps({ now: NOW, recipes: mains(5) });
    plan(env, [soup('thu'), main('thu'), main('sat')]);
    await send(env);
    expect((await current(env)).map((i) => [i.day, i.slot, i.category])).toEqual([
      ['thu', 2, 'hlavni-jidlo'],
      ['sat', 1, 'hlavni-jidlo'],
    ]);
    expect(env.mailer.sent).toHaveLength(2);
    expect(env.mailer.sent[1]).toMatchObject({
      to: ['alerts@example.com'],
      text: 'V receptech není nic použitelného pro: polévka. E-mail odešel bez těchto jídel.',
    });
    expect(env.mailer.sent[1]!.subject).toContain('jídelníček bez některých jídel');
  });

  it('plans 28 meals with a chooser in under two seconds', async () => {
    const pool = Array.from({ length: 200 }, (_, i) =>
      makeRecipe(`main-${i}`, 'overeno', BILKOVINA[i % BILKOVINA.length]!, OMACKA[i % OMACKA.length]!, 20),
    );
    const env = makeDeps({ now: '2026-11-01T17:30:00Z', recipes: pool });
    env.repo.settings.sendDay = 'sun';
    plan(env, DAYS.flatMap((d) => [main(d), main(d), main(d), main(d)]));
    const requests: MealChoiceRequest[] = [];
    env.deps.mealChooser = {
      choose: async (request) => {
        requests.push(request);
        return { index: 0, reason: 'ok' };
      },
    };
    const started = performance.now();
    await send(env);
    expect(performance.now() - started).toBeLessThan(2000);
    const items = await current(env);
    expect(items).toHaveLength(28);
    expect(new Set(items.map((i) => i.recipeSlug)).size).toBe(28);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ category: 'hlavni-jidlo', weekdayMaxMinutes: 45 });
    expect(requests[0]).not.toHaveProperty('householdNote');
  });
});

describe('a day with two meals', () => {
  /** Sent week: thu main dish, sat soup and main dish. */
  async function sentEnv(soups = 4): Promise<FakeEnv> {
    const env = makeDeps({ now: NOW, recipes: [...mains(12), ...others('polevka', soups), ...others('salat', 1)] });
    plan(env, [main('thu'), soup('sat'), main('sat')]);
    await send(env);
    return env;
  }

  it('asks which meal to reroll', async () => {
    const env = await sentEnv();
    await expect(rerollDay(env.deps, { day: 'sat', actor })).rejects.toMatchObject({
      code: 'invalid',
      message: 'sat has more meals: sat-1 polevka, sat-2 hlavni-jidlo; say which one',
    });
    expect(env.mailer.sent).toHaveLength(1);
  });

  it.each([
    ['sat-2', { day: 'sat-2' as const }, { slot: 2, category: 'hlavni-jidlo' }],
    ['sat-1', { day: 'sat' as const, category: 'polevka' as const }, { slot: 1, category: 'polevka' }],
  ])('rerolls only %s', async (key, args, kept) => {
    const env = await sentEnv();
    const before = await current(env);
    await rerollDay(env.deps, { ...args, actor });
    const after = await current(env);
    const [was, is] = [bySlot(before), bySlot(after)];
    expect(Object.keys(is)).toEqual(Object.keys(was));
    expect(Object.keys(is).filter((k) => is[k] !== was[k])).toEqual([key]);
    expect(after.find((i) => `${i.day}-${i.slot}` === key)).toMatchObject(kept);
    expect(is[key]!.startsWith(kept.category === 'polevka' ? 'polevka-' : 'main-')).toBe(true);
    expect(env.mailer.sent).toHaveLength(2);
  });

  it('says when no other recipe is left', async () => {
    const env = await sentEnv(1);
    await expect(rerollDay(env.deps, { day: 'sat-1', actor })).rejects.toMatchObject({
      code: 'invalid',
      message: 'No other recipe is left for sat-1',
    });
  });

  it('asks which meal was cooked and keeps its category and slot, also when cleared', async () => {
    const env = await sentEnv();
    env.clock.now = new Date('2026-11-08T10:00:00Z');
    const date = '2026-11-07';
    await expect(recordCookedMeal(env.deps, { date, slug: null, actor })).rejects.toMatchObject({
      code: 'invalid',
      message: `${date} has more meals: sat-1 polevka, sat-2 hlavni-jidlo; say which one`,
    });
    await expect(recordCookedMeal(env.deps, { date, slug: null, category: 'salat', actor })).rejects.toMatchObject({
      code: 'not_found',
      message: `No planned meal on ${date}; planned: thu 2026-11-05, sat ${date} polevka, sat ${date} hlavni-jidlo`,
    });

    const cleared = await recordCookedMeal(env.deps, { date, slug: null, category: 'polevka', actor });
    expect(cleared).toMatchObject({ category: 'polevka', now: null, changed: true });
    expect((await getWeekPlan(env.deps, { weekStart: WEEK })).empty).toEqual([{ day: 'sat', date, category: 'polevka', slot: 1 }]);

    const corrected = await recordCookedMeal(env.deps, { date, slug: 'salat-0', slot: 2, actor });
    expect(corrected).toMatchObject({ category: 'hlavni-jidlo', now: { slug: 'salat-0' }, changed: true });
    expect((await current(env)).filter((i) => i.day === 'sat').map((i) => [i.slot, i.category, i.recipeSlug])).toEqual([
      [1, 'polevka', null],
      [2, 'hlavni-jidlo', 'salat-0'],
    ]);
    expect(env.repo.audits.at(-1)!.params).toEqual({ date, slug: 'salat-0', slot: 2 });
  });

  it('gives a requested soup to the soup and keeps the second one waiting', async () => {
    const env = await sentEnv();
    const before = bySlot(await current(env));
    const [a, b] = ['polevka-0', 'polevka-1', 'polevka-2'].filter((s) => s !== before['sat-1']) as [string, string];
    const res = await setNextMeals(env.deps, { slugs: [a, b], actor });
    expect(res.applied).toEqual([{ day: 'sat', date: '2026-11-07', category: 'polevka', slug: a, title: `Recept ${a}` }]);
    expect(res.queued.map((q) => q.slug)).toEqual([b]);
    expect(env.repo.settings.nextMeals).toEqual([b]);
    expect(bySlot(await current(env))).toEqual({ ...before, 'sat-1': a });
    expect(env.mailer.sent).toHaveLength(2);
  });

  it('gives a requested salad to the first main dish when no salads are planned', async () => {
    const env = await sentEnv();
    const before = bySlot(await current(env));
    const res = await setNextMeals(env.deps, { slugs: ['salat-0'], actor });
    expect(res.applied.map((x) => [x.day, x.category, x.slug])).toEqual([['thu', 'hlavni-jidlo', 'salat-0']]);
    expect(bySlot(await current(env))).toEqual({ ...before, 'thu-1': 'salat-0' });
  });

  it('uses the same rules for requests waiting for the weekly email', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(12), ...others('polevka', 4), ...others('salat', 1)] });
    plan(env, [main('thu'), soup('sat'), main('sat')]);
    env.repo.settings.nextMeals = ['polevka-2', 'polevka-3', 'salat-0'];
    await send(env);
    expect(bySlot(await current(env))).toMatchObject({ 'thu-1': 'salat-0', 'sat-1': 'polevka-2' });
    expect(env.repo.settings.nextMeals).toEqual(['polevka-3']);
  });
});

describe('meals without a shopping list', () => {
  it('fills the cart for the whole week and leaves the drink without a cart link', async () => {
    const env = makeDeps({ now: NOW, recipes: [...mains(6), ...others('napoj', 2, { nakup: [] })] });
    plan(env, [main('thu'), main('sat'), { day: 'sat', category: 'napoj' }]);
    await send(env);
    const targets = (kind: string) => [...env.repo.actions.values()].filter((a) => a.kind === kind).map((a) => a.target);
    expect(targets('cart')).toEqual(['thu', 'sat-1', 'all']);
    expect(targets('reroll')).toEqual(['thu', 'sat-1', 'sat-2']);

    const cart = await addToCart(env.deps, { target: 'all', actor });
    expect(cart.added).toBe(2);
    expect(cart.lines.every((l) => l.recipeSlug.startsWith('main-'))).toBe(true);
    await expect(addToCart(env.deps, { target: 'sat-2', actor })).rejects.toMatchObject({ code: 'invalid' });
  });
});
