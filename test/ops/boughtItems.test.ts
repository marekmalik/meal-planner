import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { addPantryItem, addProducts, addToCart, pantryItems } from '../../src/ops/cart.js';
import { runTick } from '../../src/ops/tick.js';
import { makeDeps, nakup } from '../helpers/fakes.js';

const actor = { kind: 'link' as const, id: 'abcd1234' };

/** A sent plan whose every recipe buys one item of its own and a lemon, and has salt marked as a staple. */
async function sentEnv() {
  const recipes = makeDeps().recipes.recipes.map((r) => ({
    ...r,
    nakup: [nakup(`suroviny ${r.slug}`), nakup('citron'), nakup('sůl', { spiz: true })],
  }));
  const env = makeDeps({ now: '2026-11-03T17:30:00Z', recipes });
  expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
  return env;
}

type Env = Awaited<ReturnType<typeof sentEnv>>;

async function thuSlug(env: Env): Promise<string> {
  const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
  return plan.items.find((i) => i.day === 'thu')!.recipeSlug!;
}

const addedIds = (env: Env): number[] => env.rohlik.added.flat().map((a) => a.productId);

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

describe('recording bought items', () => {
  it('records what the cart button added, with the product, and no pantry item', async () => {
    const env = await sentEnv();
    const own = `suroviny ${await thuSlug(env)}`;
    await addToCart(env.deps, { target: 'thu', actor });
    expect([...env.repo.bought.keys()].sort()).toEqual(['citron', own].sort());
    expect(env.repo.bought.get(own)).toMatchObject({ query: own, productId: env.rohlik.productIdFor(own), productName: own });
    expect(env.repo.bought.get('citron')).toMatchObject({ productId: env.rohlik.productIdFor('citron'), productName: 'citron' });
  });

  it('records nothing when the cart call fails', async () => {
    const env = await sentEnv();
    env.rohlik.failAdd = new Error('cart down');
    const res = await addToCart(env.deps, { target: 'thu', actor });
    expect(res.failed).toBe(2);
    expect(env.repo.bought.size).toBe(0);
  });

  it('does not fail the shopping when the record fails', async () => {
    const env = await sentEnv();
    env.repo.recordBought = async () => {
      throw new Error('db down');
    };
    const res = await addToCart(env.deps, { target: 'thu', actor });
    expect(res.added).toBe(2);
    const items = [{ query: 'kmín', productId: 7, quantity: 1, productName: 'Kmín celý' }];
    expect(await addProducts(env.deps, { items, actor })).toEqual({ added: items });
    expect(env.rohlik.added).toHaveLength(2);
    expect(consoleError.mock.calls).toEqual([
      ['cart: bought items not recorded:', 'db down'],
      ['cart: bought items not recorded:', 'db down'],
    ]);
  });

  it('records one-off products without remembering the choice', async () => {
    const env = makeDeps();
    const items = [{ query: ' kmín ', productId: 7, quantity: 1, productName: 'Kmín celý' }];
    await addProducts(env.deps, { items, actor, remember: false });
    expect([...env.repo.bought.keys()]).toEqual(['kmín']);
    expect(env.repo.bought.get('kmín')).toMatchObject({ query: 'kmín', productId: 7, productName: 'Kmín celý' });
    expect(env.repo.prefs.size).toBe(0);
  });
});

describe('the current pantry list', () => {
  it.each(['citron', 'citrony'])('skips an unmarked item when the list has %s', async (name) => {
    const env = await sentEnv();
    env.recipes.pantryList = `# Spíž\n\n- ${name}\n`;
    const res = await addToCart(env.deps, { target: 'thu', actor });
    expect(res.lines.find((l) => l.item.dotaz === 'citron')!.status).toBe('skipped_pantry');
    expect(res.added).toBe(1);
    expect(addedIds(env)).toEqual([env.rohlik.productIdFor(`suroviny ${await thuSlug(env)}`)]);
    expect(env.repo.bought.has('citron')).toBe(false);
  });

  it('offers the skipped item as a staple and buys it on request', async () => {
    const env = await sentEnv();
    env.recipes.pantryList = '# Spíž\n\n- citrony\n';
    expect(await pantryItems(env.deps, { target: 'thu' })).toEqual(['citron', 'sůl']);
    const line = await addPantryItem(env.deps, { target: 'thu', dotaz: 'citron', actor });
    expect(line.status).toBe('added');
    expect(addedIds(env)).toEqual([env.rohlik.productIdFor('citron')]);
  });

  it('still skips a marked item that is not on the list', async () => {
    const env = await sentEnv();
    env.recipes.pantryList = '# Spíž\n\n- citron\n';
    const res = await addToCart(env.deps, { target: 'thu', actor });
    expect(res.lines.find((l) => l.item.dotaz === 'sůl')!.status).toBe('skipped_pantry');
  });

  it('goes by the marks alone when there is no list or it cannot be read', async () => {
    const env = await sentEnv();
    const statuses = async () =>
      (await addToCart(env.deps, { target: 'thu', actor })).lines.map((l) => [l.item.dotaz, l.status]);
    const expected = [
      [`suroviny ${await thuSlug(env)}`, 'added'],
      ['citron', 'added'],
      ['sůl', 'skipped_pantry'],
    ];
    env.recipes.pantryList = null;
    expect(await statuses()).toEqual(expected);
    expect(consoleError).not.toHaveBeenCalled();

    env.recipes.pantry = async () => {
      throw new Error('github down');
    };
    expect(await statuses()).toEqual(expected);
    expect(consoleError).toHaveBeenCalledWith('cart: pantry list failed:', 'github down');
  });
});
