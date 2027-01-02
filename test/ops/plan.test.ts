import { describe, expect, it } from 'vitest';
import { previewPlan, sendWeek } from '../../src/ops/plan.js';
import { BILKOVINA } from '../../src/types.js';
import { makeDeps, type FakeEnv } from '../helpers/fakes.js';

const NOW = '2026-11-03T17:30:00Z'; // Tue 18:30 Prague
const WEEK = '2026-11-02';

/** A sent plan last week that cooked chana-masala on Saturday, so it is in cooldown. */
function cookedLastWeek(env: FakeEnv, slug: string): void {
  env.repo.plans.set('prev', {
    id: 'prev',
    weekStart: '2026-10-26',
    createdAt: '2026-10-27T17:00:00Z',
    updatedAt: '2026-10-27T17:00:00Z',
    status: 'sent',
    emailMessageId: '<prev@test>',
    items: [
      {
        id: 'prev-sat',
        planId: 'prev',
        day: 'sat',
        date: '2026-10-31',
        category: 'hlavni-jidlo',
        slot: 1,
        recipeSlug: slug,
        recipeTitle: slug,
        bilkovina: 'lusteniny',
        omacka: 'kokosova',
        stav: 'novinka',
        replacedBy: null,
        createdAt: '2026-10-27T17:00:00Z',
      },
    ],
  });
}

async function items(env: FakeEnv) {
  const plan = (await env.repo.getPlanByWeek(WEEK))!;
  return Object.fromEntries(plan.items.map((i) => [i.day, i]));
}

describe('sendWeek with requested meals', () => {
  it('puts the queued recipe on Thursday despite cooldown and protein, fills Saturday by the rules', async () => {
    const env = makeDeps({ now: NOW });
    cookedLastWeek(env, 'chana-masala');
    env.repo.settings.nextMeals = ['chana-masala'];
    const out = await sendWeek(env.deps, WEEK, { force: false });
    expect(out.kind).toBe('sent');
    const { thu, sat } = await items(env);
    expect(thu!.recipeSlug).toBe('chana-masala');
    expect(sat!.recipeSlug).not.toBe('chana-masala');
    expect(env.repo.settings.nextMeals).toEqual([]);
  });

  it('keeps every cook day from the queue, skips unknown slugs and stores the rest', async () => {
    const env = makeDeps({ now: NOW });
    env.repo.settings.nextMeals = ['chana-masala', 'gone', 'kremove-rajcatove-testoviny', 'creamy-garlic-chicken'];
    const out = await sendWeek(env.deps, WEEK, { force: false });
    expect(out.kind).toBe('sent');
    const { thu, sat } = await items(env);
    expect(thu!.recipeSlug).toBe('chana-masala');
    expect(sat!.recipeSlug).toBe('kremove-rajcatove-testoviny');
    expect(env.repo.settings.nextMeals).toEqual(['creamy-garlic-chicken']);
  });

  it('leaves the queue alone when it is empty', async () => {
    const env = makeDeps({ now: NOW });
    const out = await sendWeek(env.deps, WEEK, { force: false });
    expect(out.kind).toBe('sent');
    expect(env.repo.settings.nextMeals).toEqual([]);
  });
});

describe('previewPlan', () => {
  it('never picks an excluded protein', async () => {
    const env = makeDeps({ now: NOW });
    env.repo.settings.excludedBilkovina = BILKOVINA.filter((b) => b !== 'bez-masa' && b !== 'lusteniny');
    const previews = await previewPlan(env.deps, { weekStart: WEEK, weeks: 2 });
    const picked = previews.flatMap((p) => p.items.map((i) => i.recipe.bilkovina));
    expect(picked).toHaveLength(4);
    expect(picked.every((b) => b === 'bez-masa' || b === 'lusteniny')).toBe(true);
  });

  it('consumes the queue week by week without writing it', async () => {
    const env = makeDeps({ now: NOW });
    env.repo.settings.nextMeals = ['chana-masala', 'kremove-rajcatove-testoviny', 'creamy-garlic-chicken'];
    const previews = await previewPlan(env.deps, { weekStart: WEEK, weeks: 2 });
    expect(previews[0]!.items.map((i) => i.recipe.slug)).toEqual(['chana-masala', 'kremove-rajcatove-testoviny']);
    expect(previews[1]!.items[0]!.recipe.slug).toBe('creamy-garlic-chicken');
    expect(previews[1]!.items[1]!.recipe.slug).not.toBe('creamy-garlic-chicken');
    expect(env.repo.settings.nextMeals).toEqual(['chana-masala', 'kremove-rajcatove-testoviny', 'creamy-garlic-chicken']);
  });
});
