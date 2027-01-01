import { describe, expect, it } from 'vitest';
import { setNextMeals } from '../../src/ops/nextMeals.js';
import { runTick } from '../../src/ops/tick.js';
import { makeDeps } from '../helpers/fakes.js';

const actor = { kind: 'mcp' as const, id: 'marek' };
const WEEK = '2026-11-02';

async function sentEnv() {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  const out = await runTick(env.deps, { source: 'manual' });
  expect(out.kind).toBe('sent');
  const plan = (await env.repo.getPlanByWeek(WEEK))!;
  const current = plan.items.map((i) => i.recipeSlug);
  const others = env.recipes.recipes.map((r) => r.slug).filter((s) => !current.includes(s));
  return { env, current, others };
}

async function currentSlugs(env: Awaited<ReturnType<typeof sentEnv>>['env']) {
  const plan = (await env.repo.getPlanByWeek(WEEK))!;
  return Object.fromEntries(plan.items.filter((i) => i.replacedBy === null).map((i) => [i.day, i.recipeSlug]));
}

describe('setNextMeals', () => {
  it('replaces the open slots of the sent week, sends one update email and queues the rest', async () => {
    const { env, others } = await sentEnv();
    const [a, b, c] = others as [string, string, string];
    const res = await setNextMeals(env.deps, { slugs: [a, b, c], actor });
    expect(await currentSlugs(env)).toEqual({ thu: a, sat: b });
    expect(res.applied.map((x) => [x.day, x.date, x.slug])).toEqual([
      ['thu', '2026-11-05', a],
      ['sat', '2026-11-07', b],
    ]);
    expect(res.queued).toEqual([{ slug: c, title: `Recept ${c}` }]);
    expect(env.repo.settings.nextMeals).toEqual([c]);
    expect(env.mailer.sent).toHaveLength(2);
    expect(env.mailer.sent[1]!.inReplyTo).toBe('<msg-1@test>');
    expect(env.repo.audits.at(-1)).toMatchObject({ actor: 'mcp:marek', tool: 'set_next_meals', ok: true });
  });

  it('skips days that have passed', async () => {
    const { env, current, others } = await sentEnv();
    env.clock.now = new Date('2026-11-06T10:00:00Z');
    const [a, b] = others as [string, string];
    const res = await setNextMeals(env.deps, { slugs: [a, b], actor });
    expect(await currentSlugs(env)).toEqual({ thu: current[0], sat: a });
    expect(res.applied.map((x) => x.day)).toEqual(['sat']);
    expect(env.repo.settings.nextMeals).toEqual([b]);
    expect(env.mailer.sent).toHaveLength(2);
  });

  it('does not email when the requested recipe is already planned', async () => {
    const { env, current } = await sentEnv();
    const res = await setNextMeals(env.deps, { slugs: [current[0]!], actor });
    expect(res.applied.map((x) => x.slug)).toEqual([current[0]]);
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.repo.settings.nextMeals).toEqual([]);
  });

  it('rejects an unknown slug without changing anything', async () => {
    const { env, others } = await sentEnv();
    env.repo.settings.nextMeals = ['chana-masala'];
    const before = await currentSlugs(env);
    await expect(setNextMeals(env.deps, { slugs: [others[0]!, 'nope'], actor })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Unknown recipe nope',
    });
    expect(await currentSlugs(env)).toEqual(before);
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.repo.settings.nextMeals).toEqual(['chana-masala']);
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'set_next_meals', ok: false });
  });

  it('clears the queue with an empty list', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    env.repo.settings.nextMeals = ['chana-masala'];
    const res = await setNextMeals(env.deps, { slugs: [], actor });
    expect(res).toEqual({ applied: [], queued: [] });
    expect(env.repo.settings.nextMeals).toEqual([]);
    expect(env.mailer.sent).toHaveLength(0);
  });

  it('queues everything when the current week has no sent plan', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const res = await setNextMeals(env.deps, { slugs: ['chana-masala', 'creamy-garlic-chicken'], actor });
    expect(res.applied).toEqual([]);
    expect(env.repo.settings.nextMeals).toEqual(['chana-masala', 'creamy-garlic-chicken']);
  });

  it('rejects more than six recipes', async () => {
    const env = makeDeps();
    const slugs = env.recipes.recipes.slice(0, 7).map((r) => r.slug);
    await expect(setNextMeals(env.deps, { slugs, actor })).rejects.toMatchObject({ code: 'invalid' });
  });
});
