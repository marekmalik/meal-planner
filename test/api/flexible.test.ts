import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linkExpiry } from '../../src/core/week.js';
import { signToken } from '../../src/links/token.js';
import { runTick } from '../../src/ops/tick.js';
import type { ActionKind, ActionTarget, RecipeTyp } from '../../src/types.js';
import { makeDeps, makeRecipe, samplePool, TEST_CONFIG, type FakeEnv } from '../helpers/fakes.js';

let env: FakeEnv;

vi.mock('../../src/deps.js', () => ({
  createDeps: () => ({ ...env.deps, secrets: {} }),
}));

const { GET, POST } = await import('../../api/a.js');

function request(kind: ActionKind, target: ActionTarget, method = 'GET'): Request {
  const action = [...env.repo.actions.values()].find((a) => a.kind === kind && a.target === target)!;
  const exp = Math.floor(linkExpiry('2026-11-02').getTime() / 1000);
  const token = signToken({ kind, planId: action.planId, target, nonce: action.nonce, exp }, TEST_CONFIG.linkSigningKey);
  return new Request(`https://mp.example.com/a/${token}`, { method });
}

const other = (slug: string, typ: RecipeTyp, nakup = true) =>
  makeRecipe(slug, 'overeno', 'kure', 'jina', 20, { typ, bilkovina: null, omacka: null, ...(nakup ? {} : { nakup: [] }) });

describe('e-mail links of a day with more meals', () => {
  beforeEach(async () => {
    env = makeDeps({
      now: '2026-11-03T17:30:00Z',
      recipes: [...samplePool(), other('soup-a', 'polevka'), other('soup-b', 'polevka'), other('tea', 'napoj', false)],
    });
    Object.assign(env.repo.settings, {
      meals: [
        { day: 'thu', category: 'hlavni-jidlo' },
        { day: 'sat', category: 'polevka' },
        { day: 'sat', category: 'hlavni-jidlo' },
        { day: 'sat', category: 'napoj' },
      ],
    });
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
  });

  const current = async () => {
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    return Object.fromEntries(plan.items.filter((i) => i.replacedBy === null).map((i) => [`${i.day}-${i.slot}`, i.recipeSlug]));
  };

  it('links each meal and leaves the drink without a cart button', async () => {
    const links = [...env.repo.actions.values()].map((a) => `${a.kind} ${a.target}`);
    expect(links).toEqual([
      'cart thu', 'reroll thu', 'cart sat-1', 'reroll sat-1', 'cart sat-2', 'reroll sat-2', 'reroll sat-3', 'cart all',
    ]);
  });

  it('names the meal on the confirm page', async () => {
    expect(await (await GET(request('reroll', 'sat-1'))).text()).toContain('sobota (polévka)');
    expect(await (await GET(request('cart', 'thu'))).text()).toContain('suroviny na čtvrtek:');
    expect(await (await GET(request('cart', 'all'))).text()).toContain('čtvrtek a sobota');
  });

  it('swaps only the soup', async () => {
    const before = await current();
    const res = await POST(request('reroll', 'sat-1', 'POST'));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Na sobota (polévka) je nově');
    const after = await current();
    expect(after['sat-1']).toBe(before['sat-1'] === 'soup-a' ? 'soup-b' : 'soup-a');
    expect({ ...after, 'sat-1': null }).toEqual({ ...before, 'sat-1': null });
  });

  it('explains that there is nothing else to pick', async () => {
    const res = await POST(request('reroll', 'sat-3', 'POST'));
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('není z čeho vybírat');
  });

  it('shops for one meal and for the whole week without the drink', async () => {
    expect((await POST(request('cart', 'sat-1', 'POST'))).status).toBe(200);
    expect(env.rohlik.added[0]).toHaveLength(1);
    expect((await POST(request('cart', 'all', 'POST'))).status).toBe(200);
    expect(env.rohlik.added[1]).toHaveLength(3);
  });
});
