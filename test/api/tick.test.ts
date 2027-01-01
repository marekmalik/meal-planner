import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDeps, type FakeEnv } from '../helpers/fakes.js';

let env: FakeEnv;
const secrets = {
  supabaseUrl: 'x',
  supabaseSecretKey: 'x',
  tokenEncKey: 'x',
  smtpUser: 'x',
  smtpAppPassword: 'x',
  tickSecret: 'tick-secret-value',
  cronSecret: 'cron-secret-value',
};

vi.mock('../../src/deps.js', () => ({
  createDeps: () => ({ ...env.deps, secrets }),
}));

const { GET, POST } = await import('../../api/tick.js');

const req = (auth?: string, query = '') =>
  new Request(`https://mp.example.com/api/tick${query}`, { headers: auth ? { Authorization: auth } : {} });

describe('api/tick', () => {
  beforeEach(() => {
    env = makeDeps({ now: '2026-11-03T10:00:00Z' });
  });

  it('rejects a missing or wrong secret', async () => {
    expect((await GET(req())).status).toBe(401);
    const res = await GET(req('Bearer nope'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(env.repo.heartbeats).toEqual([]);
  });

  it('accepts TICK_SECRET as pg_cron', async () => {
    const res = await POST(req('Bearer tick-secret-value'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: 'not_due', reason: 'not yet time' });
    expect(env.repo.heartbeats).toEqual(['pg_cron']);
  });

  it('accepts CRON_SECRET as vercel and ignores force', async () => {
    const res = await GET(req('Bearer cron-secret-value', '?force=1'));
    expect(res.status).toBe(200);
    expect((await res.json()).kind).toBe('not_due');
    expect(env.repo.heartbeats).toEqual(['vercel']);
    expect(env.mailer.sent).toHaveLength(0);
  });

  it('honours force with TICK_SECRET', async () => {
    const res = await GET(req('Bearer tick-secret-value', '?force=1'));
    expect((await res.json()).kind).toBe('sent');
    expect(env.mailer.sent).toHaveLength(1);
  });
});
