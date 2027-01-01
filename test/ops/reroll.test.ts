import { describe, expect, it } from 'vitest';
import { rerollDay } from '../../src/ops/reroll.js';
import { runTick } from '../../src/ops/tick.js';
import { OpError } from '../../src/ops/types.js';
import { makeDeps } from '../helpers/fakes.js';

const actor = { kind: 'cli' as const, id: 'test' };

async function sentEnv() {
  const env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  const out = await runTick(env.deps, { source: 'manual' });
  expect(out.kind).toBe('sent');
  return env;
}

describe('rerollDay', () => {
  it('changes only the requested day and threads the update email', async () => {
    const env = await sentEnv();
    const before = (await env.repo.getPlanByWeek('2026-11-02'))!;
    const thu0 = before.items.find((i) => i.day === 'thu')!.recipeSlug;
    const sat0 = before.items.find((i) => i.day === 'sat')!.recipeSlug;

    const view = await rerollDay(env.deps, { day: 'thu', actor });
    const thu1 = view.current.find((c) => c.item.day === 'thu')!.item.recipeSlug;
    expect(thu1).not.toBe(thu0);
    expect(view.current.find((c) => c.item.day === 'sat')!.item.recipeSlug).toBe(sat0);
    expect(env.mailer.sent).toHaveLength(2);
    expect(env.mailer.sent[1]!.inReplyTo).toBe('<msg-1@test>');
    expect(env.repo.audits.at(-1)).toMatchObject({ actor: 'cli:test', tool: 'reroll_day', ok: true });

    const view2 = await rerollDay(env.deps, { day: 'thu', actor });
    const thu2 = view2.current.find((c) => c.item.day === 'thu')!.item.recipeSlug;
    expect([thu0, thu1]).not.toContain(thu2);
    expect(view2.current.find((c) => c.item.day === 'sat')!.item.recipeSlug).toBe(sat0);
  });

  it('rejects a day that is not in the plan', async () => {
    const env = await sentEnv();
    await expect(rerollDay(env.deps, { day: 'mon', actor })).rejects.toBeInstanceOf(OpError);
  });

  it('rejects when there is no sent plan', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    await expect(rerollDay(env.deps, { day: 'thu', actor })).rejects.toMatchObject({ code: 'no_plan' });
  });
});
