import { describe, expect, it, vi } from 'vitest';
import { addProducts, cartCandidates, getRohlikCart } from '../../src/ops/cart.js';
import { runTick } from '../../src/ops/tick.js';
import { OpError } from '../../src/ops/types.js';
import { makeDeps, makeRecipe } from '../helpers/fakes.js';

const actor = { kind: 'mcp' as const, id: 'marek' };

async function sentEnv() {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
  return env;
}

describe('cartCandidates', () => {
  it('lists the non-pantry items with candidates and a suggestion', async () => {
    const env = await sentEnv();
    const view = await cartCandidates(env.deps, { target: 'all' });
    expect(view.weekStart).toBe('2026-11-02');
    expect(view.target).toBe('all');
    expect(view.items).toHaveLength(2);
    for (const item of view.items) {
      expect(item.pantry).toBe(false);
      expect(item.searchFailed).toBe(false);
      const id = env.rohlik.productIdFor(item.query);
      expect(item.candidates.map((c) => c.productId)).toEqual([id]);
      expect(item.suggestion).toEqual({ productId: id, quantity: 1 });
    }
    expect(new Set(view.items.map((i) => i.key)).size).toBe(2);
    expect(env.rohlik.added).toHaveLength(0);
    expect(env.rohlik.closed).toBe(1);
  });

  it('includes the pantry items flagged when asked', async () => {
    const env = await sentEnv();
    const view = await cartCandidates(env.deps, { target: 'all', includePantry: true });
    const pantry = view.items.filter((i) => i.pantry);
    expect(pantry).toHaveLength(2);
    expect(pantry.every((i) => i.query === 'sůl' && i.candidates.length > 0)).toBe(true);
    expect(view.items).toHaveLength(4);
  });

  it('never calls the picker', async () => {
    const env = await sentEnv();
    const pick = vi.fn();
    env.deps.picker = { pick };
    await cartCandidates(env.deps, { target: 'thu', includePantry: true });
    expect(pick).toHaveBeenCalledTimes(0);
  });
});

describe('addProducts', () => {
  it('adds the products, saves prefs and writes the audit row', async () => {
    const env = await sentEnv();
    const items = [
      { query: 'Citron', productId: 7, productName: 'Citrony', quantity: 2 },
      { query: 'česnek', productId: 8, productName: 'Česnek', quantity: 1 },
    ];
    const res = await addProducts(env.deps, { items, actor });
    expect(res.added).toEqual(items);
    expect(env.rohlik.added).toEqual([[{ productId: 7, quantity: 2 }, { productId: 8, quantity: 1 }]]);
    expect(env.repo.prefs.get('citron')).toEqual({ productId: 7, productName: 'Citrony' });
    expect(env.repo.prefs.get('česnek')).toEqual({ productId: 8, productName: 'Česnek' });
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'add_products', ok: true, actor: 'mcp:marek' });
    expect(env.rohlik.closed).toBe(1);
  });

  it('rejects an invalid quantity without adding anything', async () => {
    const env = await sentEnv();
    const err = await addProducts(env.deps, {
      items: [{ query: 'citron', productId: 7, productName: 'Citrony', quantity: 11 }],
      actor,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpError);
    expect((err as OpError).code).toBe('invalid');
    expect(env.rohlik.added).toHaveLength(0);
    expect(env.repo.prefs.size).toBe(0);
  });
});

describe('getRohlikCart', () => {
  it('returns what was added', async () => {
    const env = await sentEnv();
    await addProducts(env.deps, {
      items: [
        { query: 'citron', productId: 7, productName: 'Citrony', quantity: 2 },
        { query: 'citron bio', productId: 7, productName: 'Citrony', quantity: 1 },
      ],
      actor,
    });
    const cart = await getRohlikCart(env.deps);
    expect(cart).toEqual({
      items: [{ productId: 7, productName: 'P7', quantity: 3, textualAmount: null, priceCzk: null }],
      totalPriceCzk: null,
    });
  });
});

describe('one-off shopping', () => {
  const pancakes = () => ({
    ...makeRecipe('palacinky', 'overeno', 'vejce', 'bez-omacky', 30),
    typ: 'snidane-a-svacina' as const,
    path: 'recepty/snidane-a-svaciny/palacinky.md',
  });

  it('lists candidates for any recipe without touching the plan or settings', async () => {
    const env = await sentEnv();
    env.recipes.recipes.push(pancakes());
    const plansBefore = structuredClone([...env.repo.plans.values()]);
    const settingsBefore = await env.repo.getSettings();
    const view = await cartCandidates(env.deps, { recipes: ['palacinky'] });
    expect(view).toMatchObject({ source: 'recipes', weekStart: null, target: null });
    expect(view.items.map((i) => i.query)).toEqual(['suroviny palacinky']);
    expect(view.items[0]!.recipeSlug).toBe('palacinky');
    expect(view.pantryNotSearched).toEqual(['sůl']);
    expect((await cartCandidates(env.deps, { recipes: ['palacinky'], includePantry: true })).pantryNotSearched).toEqual([]);
    expect([...env.repo.plans.values()]).toEqual(plansBefore);
    expect(await env.repo.getSettings()).toEqual(settingsBefore);
  });

  it('works without any sent plan, also for free items', async () => {
    const env = makeDeps();
    const view = await cartCandidates(env.deps, { items: [{ query: 'hladká mouka', amount: 250, unit: 'g' }, { query: 'vejce' }] });
    expect(view.source).toBe('items');
    expect(view.items.map((i) => [i.query, i.amount, i.unit, i.preferBio])).toEqual([
      ['hladká mouka', 250, 'g', true],
      ['vejce', null, null, true],
    ]);
    expect(view.items[0]!.candidates.length).toBeGreaterThan(0);
  });

  it('rejects zero or several sources, unknown recipes and recipes without a shopping list', async () => {
    const env = makeDeps();
    env.recipes.recipes.push({ ...pancakes(), slug: 'bez-nakupu', nakup: [] });
    await expect(cartCandidates(env.deps, {})).rejects.toMatchObject({ code: 'invalid' });
    await expect(cartCandidates(env.deps, { target: 'thu', recipes: ['x'] })).rejects.toMatchObject({ code: 'invalid' });
    await expect(cartCandidates(env.deps, { recipes: ['nope'] })).rejects.toMatchObject({ code: 'not_found' });
    await expect(cartCandidates(env.deps, { recipes: ['bez-nakupu'] })).rejects.toThrow(/pass its ingredients as items/);
    await expect(cartCandidates(env.deps, { items: [{ query: ' ' }] })).rejects.toBeInstanceOf(OpError);
  });

  it('addProducts with remember=false leaves the remembered choices alone', async () => {
    const env = makeDeps();
    await addProducts(env.deps, { items: [{ query: 'Mouka', productId: 5, productName: 'Mouka', quantity: 1 }], actor, remember: false });
    expect(env.rohlik.added).toHaveLength(1);
    expect(env.repo.prefs.size).toBe(0);
  });
});
