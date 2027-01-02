import { describe, expect, it } from 'vitest';
import { addToCart, pantryItems } from '../../src/ops/cart.js';
import { runTick } from '../../src/ops/tick.js';
import { OpError } from '../../src/ops/types.js';
import { makeDeps, nakup } from '../helpers/fakes.js';

const actor = { kind: 'link' as const, id: 'abcd1234' };

async function sentEnv() {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
  return env;
}

describe('addToCart', () => {
  it('adds non-pantry items, skips pantry ones and saves prefs', async () => {
    const env = await sentEnv();
    const res = await addToCart(env.deps, { target: 'all', actor });
    // two recipes, each with one own item and pantry salt (unit-less items are not merged)
    expect(res.added).toBe(2);
    expect(res.pantry).toBe(2);
    expect(res.lines.filter((l) => l.item.dotaz === 'sůl').every((l) => l.status === 'skipped_pantry')).toBe(true);
    expect(env.rohlik.added).toHaveLength(1);
    expect(env.rohlik.added[0]).toHaveLength(2);
    expect(env.rohlik.closed).toBe(1);
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    for (const item of plan.items) {
      const q = `suroviny ${item.recipeSlug}`;
      expect(env.repo.prefs.get(q)?.productId).toBe(env.rohlik.productIdFor(q));
    }
    expect(env.repo.prefs.has('sůl')).toBe(false);
  });

  it('marks lines add_failed when the cart call fails', async () => {
    const env = await sentEnv();
    env.rohlik.failAdd = new Error('cart down');
    const res = await addToCart(env.deps, { target: 'thu', actor });
    const own = res.lines.filter((l) => !l.item.spiz);
    expect(own).toHaveLength(1);
    expect(own[0]!.status).toBe('add_failed');
    expect(own[0]!.note).toBe('cart down');
    expect(res.added).toBe(0);
    expect(res.failed).toBe(1);
    expect(env.repo.prefs.size).toBe(0);
  });

  it('rejects a recipe without nakup', async () => {
    const env = await sentEnv();
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    const slug = plan.items.find((i) => i.day === 'thu')!.recipeSlug;
    env.recipes.recipes = env.recipes.recipes.map((r) => (r.slug === slug ? { ...r, nakup: [] } : r));
    const err = await addToCart(env.deps, { target: 'thu', actor }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpError);
    expect((err as OpError).code).toBe('invalid');
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'add_to_cart', ok: false });
  });
});

describe('pantryItems', () => {
  it('offers a staple once when recipes order its words differently', async () => {
    const env = await sentEnv();
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    const names = ['černý pepř', 'pepř černý'];
    const all = await env.deps.recipes.list();
    plan.items.forEach((item, i) => {
      all.find((r) => r.slug === item.recipeSlug)!.nakup = [nakup(names[i]!, { spiz: true })];
    });
    env.deps.recipes.list = async () => all;
    expect(await pantryItems(env.deps, { target: 'all' })).toEqual(['černý pepř']);
  });
});
