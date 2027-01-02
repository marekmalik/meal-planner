import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyConnectToken } from '../../src/links/connectToken.js';
import { SECRET_NAME } from '../../src/rohlik/auth.js';
import { runTick } from '../../src/ops/tick.js';
import { DAYS } from '../../src/types.js';
import { makeDeps } from '../helpers/fakes.js';

const DUE = '2026-11-03T17:30:00Z'; // Tue 18:30 Prague
const NOT_DUE = '2026-11-03T10:00:00Z'; // Tue 11:00 Prague
const CLOSED = '2026-11-05T10:00:00Z'; // Thu, first cooking day

describe('runTick', () => {
  it('returns not_due before the send hour', async () => {
    const env = makeDeps({ now: NOT_DUE });
    const out = await runTick(env.deps, { source: 'pg_cron' });
    expect(out).toEqual({ kind: 'not_due', reason: 'not yet time' });
    expect(env.mailer.sent).toHaveLength(0);
    expect(env.repo.heartbeats).toEqual(['pg_cron']);
  });

  it('sends the plan once when due', async () => {
    const env = makeDeps({ now: DUE });
    const out = await runTick(env.deps, { source: 'pg_cron' });
    expect(out.kind).toBe('sent');
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.mailer.sent[0]!.to).toEqual(['a@example.com', 'b@example.com']);
    expect(env.mailer.sent[0]!.inReplyTo).toBeNull();
    const plan = await env.repo.getPlanByWeek('2026-11-02');
    expect(plan?.status).toBe('sent');
    expect(plan?.emailMessageId).toBe('<msg-1@test>');
    expect(plan?.items.map((i) => i.day)).toEqual(['thu', 'sat']);
    expect(env.repo.actions.size).toBe(5);

    const again = await runTick(env.deps, { source: 'vercel' });
    expect(again).toEqual({ kind: 'already_sent', weekStart: '2026-11-02' });
    expect(env.mailer.sent).toHaveLength(1);
  });

  it('respects RECIPIENTS_OVERRIDE', async () => {
    const env = makeDeps({ now: DUE, config: { recipientsOverride: ['test@example.com'] } });
    await runTick(env.deps, { source: 'pg_cron' });
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.mailer.sent[0]!.to).toEqual(['test@example.com']);
  });

  it('marks the plan failed and alerts at most once per 24 h', async () => {
    const env = makeDeps({ now: DUE });
    const alerts: string[] = [];
    env.mailer.send = async (msg) => {
      if (msg.to.includes('alerts@example.com')) {
        alerts.push(msg.subject);
        return { messageId: '<alert@test>' };
      }
      throw new Error('smtp down');
    };
    const out = await runTick(env.deps, { source: 'pg_cron' });
    expect(out).toEqual({ kind: 'failed', error: 'smtp down' });
    expect((await env.repo.getPlanByWeek('2026-11-02'))?.status).toBe('failed');
    expect(alerts).toEqual(['Jídelníček – problém: odeslání jídelníčku']);
    expect(env.repo.settings.lastAlertAt).toBe(new Date(DUE).toISOString());

    env.clock.now = new Date('2026-11-03T18:30:00Z');
    expect((await runTick(env.deps, { source: 'pg_cron' })).kind).toBe('failed');
    expect(alerts).toHaveLength(1);
  });

  it('skips the week and alerts when the window closed without a plan', async () => {
    const env = makeDeps({ now: CLOSED });
    const out = await runTick(env.deps, { source: 'pg_cron' });
    expect(out.kind).toBe('skipped');
    expect((await env.repo.getPlanByWeek('2026-11-02'))?.status).toBe('skipped');
    expect(env.mailer.sent).toHaveLength(1);
    expect(env.mailer.sent[0]!.to).toEqual(['alerts@example.com']);
    expect(env.mailer.sent[0]!.subject).toBe('Jídelníček – problém: jídelníček nebyl odeslán');
  });

  it('with the defaults of a new installation sends the whole next week on Friday', async () => {
    const env = makeDeps({ now: '2026-11-06T16:30:00Z' }); // Fri 17:30 Prague
    Object.assign(env.repo.settings, { sendDaysBefore: 3, cookDays: [...DAYS] });
    expect((await runTick(env.deps, { source: 'pg_cron' })).kind).toBe('not_due');
    env.clock.now = new Date('2026-11-06T17:05:00Z');
    expect((await runTick(env.deps, { source: 'pg_cron' })).kind).toBe('sent');
    expect((await env.repo.getPlanByWeek('2026-11-09'))?.items.map((i) => i.day)).toEqual([...DAYS]);
    expect((await runTick(env.deps, { source: 'pg_cron' })).kind).toBe('already_sent');
    expect(env.mailer.sent).toHaveLength(1);
  });

  describe('Rohlík token alerts', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('emails a reconnect link when the Rohlík login expired', async () => {
      const env = makeDeps({ now: NOT_DUE });
      const old = new Date(Date.now() - 3 * 86400_000).toISOString();
      env.repo.secrets.set(SECRET_NAME, {
        value: JSON.stringify({ clientId: 'c', accessToken: 'a', refreshToken: 'r', expiresAt: old, obtainedAt: old }),
        version: 1,
      });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })));
      await runTick(env.deps, { source: 'pg_cron' });
      const mail = env.mailer.sent.find((m) => m.to.includes('alerts@example.com'))!;
      expect(mail.subject).toBe('Jídelníček – problém: Rohlík token');
      const link = /https:\/\/mp\.example\.com\/rohlik\/connect\?t=[\w.-]+/.exec(mail.text ?? '')![0];
      expect(mail.html).toContain('Připojit Rohlík znovu');
      expect(verifyConnectToken(new URL(link).searchParams.get('t')!, env.deps.config.linkSigningKey, env.deps.now().getTime())).toBe(true);
    });

    it('emails a reconnect link when Rohlík is not connected', async () => {
      const env = makeDeps({ now: NOT_DUE });
      env.repo.secrets.delete(SECRET_NAME);
      await runTick(env.deps, { source: 'pg_cron' });
      const mail = env.mailer.sent.find((m) => m.to.includes('alerts@example.com'))!;
      expect(mail.subject).toBe('Jídelníček – problém: Rohlík není připojený');
      expect(mail.text).toContain('reconnect_rohlik');
      expect(mail.text).not.toContain('/rohlik/connect');
    });
  });
});
