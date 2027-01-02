import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countOffers, pantryOffers } from '../../src/ops/pantryOffers.js';
import { sendPlanEmail } from '../../src/ops/email.js';
import { rerollDay } from '../../src/ops/reroll.js';
import { runTick } from '../../src/ops/tick.js';
import type { PantryCandidate } from '../../src/types.js';
import { makeDeps } from '../helpers/fakes.js';

const LIST = '# Spíž\n\n- sůl\n';

/** A household with a list and the AI on; every named ingredient was bought, delivered and keeps unless said otherwise. */
async function household(names: string[], keeps: (name: string) => boolean = () => true) {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  env.recipes.pantryList = LIST;
  const asked: PantryCandidate[][] = [];
  env.deps.pantryJudge = {
    async judge(items) {
      asked.push(items);
      return new Map(items.map((i) => [i.key, keeps(i.ingredient)]));
    },
  };
  let id = 1;
  const buy = async (name: string, delivered = true) => {
    await env.repo.recordBought([{ query: name, productId: id, productName: `Výrobek ${name}` }]);
    if (delivered) env.rohlik.history.add(id);
    id += 1;
    env.clock.now = new Date(env.clock.now.getTime() + 1000);
  };
  for (const name of names) await buy(name);
  const offered = async () => (await pantryOffers(env.deps)).map((o) => o.name);
  return { ...env, asked, buy, offered };
}

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('pantryOffers', () => {
  it('offers delivered ingredients that keep, newest first, and asks the AI about each only once', async () => {
    const env = await household(['garam masala', 'kuřecí prsa', 'kimchi'], (n) => n !== 'kuřecí prsa');
    await env.buy('worcesterská omáčka', false);
    expect(await env.offered()).toEqual(['kimchi', 'garam masala']);
    expect(env.asked[0]!.map((i) => i.ingredient)).toEqual(['kimchi', 'kuřecí prsa', 'garam masala']);
    expect(env.asked[0]![0]!.product).toBe('Výrobek kimchi');
    expect(await env.offered()).toEqual(['kimchi', 'garam masala']);
    expect(env.asked).toHaveLength(1);
    expect(env.rohlik.closed).toBe(2);
  });

  it('leaves out what is on the list in any word form and joins the forms of one ingredient', async () => {
    const env = await household(['citrony', 'kari pasta', 'pasta kari']);
    env.recipes.pantryList = `${LIST}- citron\n`;
    expect(await env.offered()).toEqual(['pasta kari']);
  });

  it('stops after two emails and starts again when it is bought again', async () => {
    const env = await household(['garam masala']);
    for (const expected of [['garam masala'], ['garam masala'], []]) {
      const offers = await pantryOffers(env.deps);
      expect(offers.map((o) => o.name)).toEqual(expected);
      await countOffers(env.deps, offers);
    }
    await env.buy('garam masala');
    expect(await env.offered()).toEqual(['garam masala']);
  });

  it('offers an ingredient taken off the list only after it is bought again', async () => {
    const env = await household(['garam masala']);
    await env.repo.updateBought('garam masala', { inPantryAt: '2026-11-03T18:00:00Z' });
    expect(await env.offered()).toEqual([]);
    await env.buy('garam masala');
    expect(await env.offered()).toEqual(['garam masala']);
  });

  it('offers at most six and skips names that cannot stand in the list', async () => {
    const env = await household(['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'med | 1 ks', 'med (květový)', 'x'.repeat(61)]);
    expect(await env.offered()).toEqual(['g7', 'f6', 'e5', 'd4', 'c3', 'b2']);
  });

  it('asks nobody without a list, with an empty list or without the AI', async () => {
    const env = await household(['garam masala']);
    const rohlik = vi.spyOn(env.deps, 'rohlik');
    for (const list of [null, '# Spíž\n']) {
      env.recipes.pantryList = list;
      expect(await env.offered()).toEqual([]);
    }
    env.recipes.pantryList = LIST;
    delete env.deps.pantryJudge;
    expect(await env.offered()).toEqual([]);
    expect(rohlik).not.toHaveBeenCalled();
    expect(env.asked).toEqual([]);
  });

  it('survives a failure of every source', async () => {
    const env = await household(['garam masala', 'kimchi']);
    await env.repo.updateBought('kimchi', { keeps: true });
    env.deps.pantryJudge = { judge: async () => Promise.reject(new Error('AI down')) };
    expect(await env.offered()).toEqual(['kimchi']);

    const broken = [
      () => vi.spyOn(env.repo, 'listBought').mockRejectedValue(new Error('no table')),
      () => vi.spyOn(env.recipes, 'pantry').mockRejectedValue(new Error('GitHub down')),
      () => vi.spyOn(env.deps, 'rohlik').mockRejectedValue(new Error('Rohlík down')),
    ];
    for (const breakIt of broken) {
      const spy = breakIt();
      expect(await env.offered()).toEqual([]);
      spy.mockRestore();
    }
  });

  it('gives up on a slow answer', async () => {
    const env = await household(['garam masala']);
    env.deps.pantryJudge = { judge: () => new Promise(() => {}) };
    expect(await pantryOffers(env.deps, 20)).toEqual([]);
  });
});

describe('the offer in the weekly email', () => {
  it('has a link that remembers what was offered, and counts the email', async () => {
    const env = await household(['garam masala', 'kimchi']);
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
    const mail = env.mailer.sent[0]!;
    expect(mail.text).toContain('Nově doma: kimchi, garam masala');
    const action = [...env.repo.actions.values()].find((a) => a.kind === 'pantry')!;
    expect(action).toMatchObject({ target: 'all', usedAt: null, result: { offered: ['kimchi', 'garam masala'] } });
    expect([...env.repo.bought.values()].map((b) => b.offers)).toEqual([1, 1]);
  });

  it('is not in the email about a swapped dish', async () => {
    const env = await household(['garam masala']);
    await runTick(env.deps, { source: 'manual' });
    await rerollDay(env.deps, { day: 'sat', weekStart: '2026-11-02', actor: { kind: 'cli', id: 't' } });
    expect(env.mailer.sent).toHaveLength(2);
    expect(env.mailer.sent[1]!.text).not.toContain('Nově doma');
    expect(env.repo.bought.get('garam masala')!.offers).toBe(1);
  });

  it('is left out when its link cannot be saved, and a failed count does not fail the email', async () => {
    const env = await household(['garam masala']);
    const create = env.repo.createAction.bind(env.repo);
    vi.spyOn(env.repo, 'createAction').mockImplementation(async (a) => {
      if (a.kind === 'pantry') throw new Error('violates check constraint');
      await create(a);
    });
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
    expect(env.mailer.sent[0]!.text).not.toContain('Nově doma');
    expect(env.repo.bought.get('garam masala')!.offers).toBe(0);

    vi.mocked(env.repo.createAction).mockRestore();
    vi.spyOn(env.repo, 'updateBought').mockRejectedValue(new Error('db down'));
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    await expect(sendPlanEmail(env.deps, plan, { isUpdate: false })).resolves.toContain('@test');
    expect(env.mailer.sent[1]!.text).toContain('Nově doma');
  });

  it('is not counted when the email does not go out', async () => {
    const env = await household(['garam masala']);
    env.mailer.failWith = new Error('SMTP down');
    await runTick(env.deps, { source: 'manual' });
    expect(env.repo.bought.get('garam masala')!.offers).toBe(0);
  });
});
