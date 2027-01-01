import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fakeDeps = { config: { appUrl: 'https://app.example', recipesRepo: 'owner/recipes' } };

vi.mock('../../src/deps.js', () => ({ createDeps: vi.fn(() => fakeDeps) }));
vi.mock('../../src/ops/index.js', () => ({
  previewPlan: vi.fn(),
  runTick: vi.fn(),
  getSchedule: vi.fn(),
  setSchedule: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  getHistory: vi.fn(),
}));

import * as ops from '../../src/ops/index.js';
import { registerHistory } from '../../src/cli/history.js';
import { registerPlan } from '../../src/cli/plan.js';
import { registerSchedule } from '../../src/cli/schedule.js';
import { registerSend } from '../../src/cli/send.js';

const view = {
  sendDay: 'wed',
  sendHour: 19,
  sendMinute: 0,
  cookDays: ['thu', 'sat'],
  meals: null,
  novinkyDays: ['sat', 'sun'],
  weekdayMaxMinutes: 45,
  householdNote: '',
  cooldownDays: 21,
  recipients: ['a@example.com'],
  pausedUntil: null,
  lastAlertAt: null,
  allowedBilkovina: ['kure', 'hovezi'],
  novinky: 'sometimes',
  nextMeals: [],
  summary: 'středa 19:00, vaří se čtvrtek a sobota',
  nextSendAt: '2026-10-28T18:00:00.000Z',
};

function program(): Command {
  const p = new Command('mp').exitOverride();
  registerPlan(p);
  registerSend(p);
  registerSchedule(p);
  registerHistory(p);
  return p;
}

async function run(...args: string[]): Promise<void> {
  await program().parseAsync(args, { from: 'user' });
}

let logs: string[];
beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    logs.push(a.join(' '));
  });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('schedule set', () => {
  it('parses --send "st 19:00"', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--send', 'st 19:00');
    expect(ops.setSchedule).toHaveBeenCalledWith(fakeDeps, {
      patch: { sendDay: 'wed', sendHour: 19, sendMinute: 0 },
      actor: { kind: 'cli', id: expect.any(String) },
    });
    expect(logs).toContain(view.summary);
  });

  it('parses minutes in --send "út 18:30"', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--send', 'út 18:30');
    expect(ops.setSchedule).toHaveBeenCalledWith(fakeDeps, {
      patch: { sendDay: 'tue', sendHour: 18, sendMinute: 30 },
      actor: { kind: 'cli', id: expect.any(String) },
    });
  });

  it('rejects an invalid minute', async () => {
    await expect(run('schedule', 'set', '--send', 'st 19:75')).rejects.toThrow('Invalid minute "75"');
    expect(ops.setSchedule).not.toHaveBeenCalled();
  });

  it('rejects an unknown day', async () => {
    await expect(run('schedule', 'set', '--cook', 'čt,xx')).rejects.toThrow('Unknown day "xx"');
  });

  it('parses cook days, cooldown and recipients', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--cook', 'čtvrtek, so', '--cooldown', '14', '--recipients', 'a@x.cz, b@x.cz');
    expect(vi.mocked(ops.setSchedule).mock.calls[0]![1].patch).toEqual({
      cookDays: ['thu', 'sat'],
      cooldownDays: 14,
      recipients: ['a@x.cz', 'b@x.cz'],
    });
  });

  it('requires at least one option', async () => {
    await expect(run('schedule', 'set')).rejects.toThrow(/At least one/);
  });
});

describe('schedule show/pause/resume', () => {
  it('shows the schedule', async () => {
    vi.mocked(ops.getSchedule).mockResolvedValue(view as never);
    await run('schedule', 'show');
    expect(logs).toContain(`summary: ${view.summary}`);
    expect(logs).toContain('cookDays: thu, sat');
  });

  it('pauses for n weeks', async () => {
    vi.mocked(ops.pause).mockResolvedValue({ ...view, pausedUntil: '2026-11-08' } as never);
    await run('schedule', 'pause', '2');
    expect(ops.pause).toHaveBeenCalledWith(fakeDeps, { weeks: 2, actor: { kind: 'cli', id: expect.any(String) } });
  });

  it('resumes', async () => {
    vi.mocked(ops.resume).mockResolvedValue(view as never);
    await run('schedule', 'resume');
    expect(ops.resume).toHaveBeenCalledWith(fakeDeps, { actor: { kind: 'cli', id: expect.any(String) } });
  });
});

describe('send', () => {
  it('passes force: true', async () => {
    vi.mocked(ops.runTick).mockResolvedValue({ kind: 'sent', weekStart: '2026-10-26', planId: 'p1' });
    await run('send', '--force');
    expect(ops.runTick).toHaveBeenCalledWith(fakeDeps, { source: 'manual', force: true });
    expect(logs).toEqual(['Outcome: sent', 'weekStart: 2026-10-26']);
    expect(process.exitCode).toBeUndefined();
  });

  it('sets exit code 1 on failure', async () => {
    vi.mocked(ops.runTick).mockResolvedValue({ kind: 'failed', error: 'boom' });
    await run('send');
    expect(ops.runTick).toHaveBeenCalledWith(fakeDeps, { source: 'manual', force: false });
    expect(logs).toEqual(['Outcome: failed', 'error: boom']);
    expect(process.exitCode).toBe(1);
  });
});

describe('plan', () => {
  it('prints weeks, items and relaxed notes', async () => {
    vi.mocked(ops.previewPlan).mockResolvedValue([
      {
        weekStart: '2026-10-26',
        items: [
          {
            day: 'thu',
            date: '2026-10-29',
            recipe: { title: 'Kuře', bilkovina: 'kure', omacka: 'smetanova', casMin: 20, stav: 'overeno' },
          },
        ],
        relaxed: [{ day: 'thu', cooldownUsed: 14 }],
        log: ['cooldown relaxed to 14 days for thu', 'thu: kure (score 3)'],
      },
    ] as never);
    await run('plan', '--weeks', '2');
    expect(ops.previewPlan).toHaveBeenCalledWith(fakeDeps, { weeks: 2 });
    expect(logs).toEqual([
      'Week 2026-10-26',
      '  thu 2026-10-29  Kuře  (kure/smetanova, 20 min, overeno)',
      '  note: cooldown relaxed to 14 days for thu',
    ]);
  });

  it('rejects more than 12 weeks', async () => {
    await expect(run('plan', '--weeks', '13')).rejects.toThrow('--weeks must be an integer between 1 and 12');
  });
});

describe('history', () => {
  it('prints weeks and marks replaced items', async () => {
    vi.mocked(ops.getHistory).mockResolvedValue([
      {
        weekStart: '2026-10-19',
        status: 'sent',
        items: [
          { day: 'thu', date: '2026-10-22', category: 'hlavni-jidlo', slot: 1, recipeSlug: 'a', recipeTitle: 'Staré', replaced: true },
          { day: 'thu', date: '2026-10-22', category: 'hlavni-jidlo', slot: 1, recipeSlug: 'b', recipeTitle: 'Nové', replaced: false },
        ],
      },
    ]);
    await run('history');
    expect(ops.getHistory).toHaveBeenCalledWith(fakeDeps, { weeks: 8 });
    expect(logs).toEqual(['2026-10-19 [sent]', '  thu 2026-10-22 ~~Staré~~ (replaced)', '  thu 2026-10-22 Nové']);
  });
});
