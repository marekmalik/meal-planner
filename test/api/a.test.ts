import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linkExpiry } from '../../src/core/week.js';
import { signToken } from '../../src/links/token.js';
import { runTick } from '../../src/ops/tick.js';
import type { ActionKind, ActionTarget } from '../../src/types.js';
import { makeDeps, TEST_CONFIG, type FakeEnv } from '../helpers/fakes.js';

let env: FakeEnv;

vi.mock('../../src/deps.js', () => ({
  createDeps: () => ({ ...env.deps, secrets: {} }),
}));

const { GET, POST, PUT } = await import('../../api/a.js');

function tokenFor(kind: ActionKind, target: ActionTarget, key = TEST_CONFIG.linkSigningKey): string {
  const action = [...env.repo.actions.values()].find((a) => a.kind === kind && a.target === target)!;
  return signToken(
    {
      kind,
      planId: action.planId,
      target,
      nonce: action.nonce,
      exp: Math.floor(linkExpiry('2026-11-02').getTime() / 1000),
    },
    key,
  );
}

const url = (token: string, query = '') => `https://mp.example.com/api/a?token=${token}${query}`;

describe('api/a', () => {
  beforeEach(async () => {
    env = makeDeps({ now: '2026-11-03T17:30:00Z' });
    expect((await runTick(env.deps, { source: 'manual' })).kind).toBe('sent');
  });

  it('GET shows a confirm form', async () => {
    const res = await GET(new Request(url(tokenFor('cart', 'all'))));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('method="post"');
    expect(html).toContain('čtvrtek a sobota');
    expect(env.rohlik.added).toHaveLength(0);
  });

  it('POST performs a cart action once; again=1 repeats it', async () => {
    const token = tokenFor('cart', 'thu');
    const first = await POST(new Request(url(token), { method: 'POST' }));
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('Hotovo, suroviny jsou v košíku');
    expect(env.rohlik.added).toHaveLength(1);

    const second = await POST(new Request(url(token), { method: 'POST' }));
    expect(await second.text()).toContain('Tyhle suroviny už jsou v košíku.');
    expect(env.rohlik.added).toHaveLength(1);

    const again = await POST(new Request(url(token, '&again=1'), { method: 'POST' }));
    expect(again.status).toBe(200);
    expect(env.rohlik.added).toHaveLength(2);
  });

  it('adds one pantry item after the cart action, once', async () => {
    const token = tokenFor('cart', 'thu');
    const pantry = url(token, `&pantry=${encodeURIComponent('sůl')}`);
    const early = await POST(new Request(pantry, { method: 'POST' }));
    expect(early.status).toBe(409);
    expect(env.rohlik.added).toHaveLength(0);

    const cart = await (await POST(new Request(url(token), { method: 'POST' }))).text();
    expect(cart).toContain(`/a/${token}?pantry=s%C5%AFl`);
    expect(env.rohlik.added).toHaveLength(1);

    const first = await POST(new Request(pantry, { method: 'POST' }));
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain('Přidáno do košíku');
    expect(html).toContain('>Přidáno<');
    expect(env.rohlik.added).toHaveLength(2);
    expect(env.rohlik.added[1]).toHaveLength(1);
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'add_pantry_item', ok: true });

    const second = await POST(new Request(pantry, { method: 'POST' }));
    expect(second.status).toBe(200);
    expect(env.rohlik.added).toHaveLength(2);

    const revisit = await (await GET(new Request(url(token)))).text();
    expect(revisit).toContain('Tyhle suroviny už jsou v košíku.');
    expect(revisit).toContain('>Přidáno<');
  });

  it('rejects a pantry query that is not in the recipe', async () => {
    const token = tokenFor('cart', 'thu');
    await POST(new Request(url(token), { method: 'POST' }));
    const res = await POST(new Request(url(token, '&pantry=kaviar'), { method: 'POST' }));
    expect(res.status).toBe(404);
    expect(env.rohlik.added).toHaveLength(1);
  });

  it('POST rerolls a day and reports the change', async () => {
    const token = tokenFor('reroll', 'sat');
    const res = await POST(new Request(url(token), { method: 'POST' }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Na sobota je nově');
    expect(env.mailer.sent).toHaveLength(2);
    const second = await POST(new Request(url(token), { method: 'POST' }));
    expect(await second.text()).toContain('Tenhle recept už byl vyměněn.');
  });

  it('reads the token from the path', async () => {
    const res = await GET(new Request(`https://mp.example.com/a/${tokenFor('reroll', 'thu')}`));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('method="post"');
  });

  it('rejects a forged token', async () => {
    const forged = tokenFor('cart', 'thu', 'another-signing-key-0123456789abcdefgh');
    const res = await POST(new Request(url(forged), { method: 'POST' }));
    expect(res.status).toBe(403);
    expect(env.rohlik.added).toHaveLength(0);
  });

  it('releases the action on an OpError', async () => {
    const plan = (await env.repo.getPlanByWeek('2026-11-02'))!;
    const slug = plan.items.find((i) => i.day === 'thu')!.recipeSlug;
    env.recipes.recipes = env.recipes.recipes.map((r) => (r.slug === slug ? { ...r, nakup: [] } : r));
    const token = tokenFor('cart', 'thu');
    const res = await POST(new Request(url(token), { method: 'POST' }));
    expect(res.status).toBe(409);
    const action = [...env.repo.actions.values()].find((a) => a.kind === 'cart' && a.target === 'thu')!;
    expect(action.usedAt).toBeNull();
  });

  it('rejects other methods', async () => {
    const res = await PUT(new Request(url(tokenFor('cart', 'thu')), { method: 'PUT' }));
    expect(res.status).toBe(405);
  });
});
