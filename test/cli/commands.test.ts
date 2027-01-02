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
  sendDaysBefore: null,
  mealsPerEmail: null,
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
  excludedBilkovina: ['veprove', 'vejce'],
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

  it('parses --meals, --novinky-days, --weekday-max none and an empty --note', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue({ ...view, shortages: [{ category: 'polevka', meals: 2, recipes: 1 }] } as never);
    await run(
      'schedule', 'set',
      '--meals', 'po polevka+hlavni-jidlo, čt hlavni-jidlo',
      '--novinky-days', 'pá, so',
      '--weekday-max', 'none',
      '--note', '',
    );
    expect(vi.mocked(ops.setSchedule).mock.calls[0]![1].patch).toEqual({
      meals: [
        { day: 'mon', category: 'polevka' },
        { day: 'mon', category: 'hlavni-jidlo' },
        { day: 'thu', category: 'hlavni-jidlo' },
      ],
      novinkyDays: ['fri', 'sat'],
      weekdayMaxMinutes: null,
      householdNote: '',
    });
    expect(logs).toEqual([view.summary, 'warning: 1 usable polevka recipes for 2 meals a week']);
  });

  it('parses --send-before with and without a time', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--send-before', '3');
    await run('schedule', 'set', '--send-before', '2 7:30');
    expect(vi.mocked(ops.setSchedule).mock.calls.map((c) => c[1].patch)).toEqual([
      { sendDaysBefore: 3 },
      { sendDaysBefore: 2, sendHour: 7, sendMinute: 30 },
    ]);
    await expect(run('schedule', 'set', '--send-before', '8')).rejects.toThrow('Invalid --send-before value "8"');
  });

  it('parses --meals-per-email, where week means one email for the week', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--meals-per-email', '2', '--send-before', '1');
    await run('schedule', 'set', '--meals-per-email', 'week');
    expect(vi.mocked(ops.setSchedule).mock.calls.map((c) => c[1].patch)).toEqual([
      { sendDaysBefore: 1, mealsPerEmail: 2 },
      { mealsPerEmail: null },
    ]);
    await expect(run('schedule', 'set', '--meals-per-email', '29')).rejects.toThrow('--meals-per-email');
  });

  it('parses --exclude-proteins, where none allows every protein', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue(view as never);
    await run('schedule', 'set', '--exclude-proteins', 'veprove, vejce');
    await run('schedule', 'set', '--exclude-proteins', 'none');
    expect(vi.mocked(ops.setSchedule).mock.calls.map((c) => c[1].patch)).toEqual([
      { excludedBilkovina: ['veprove', 'vejce'] },
      { excludedBilkovina: [] },
    ]);
    await expect(run('schedule', 'set', '--exclude-proteins', 'pork')).rejects.toThrow('Unknown protein "pork"');
  });

  it('rejects a malformed --meals entry and an unknown category', async () => {
    await expect(run('schedule', 'set', '--meals', 'po')).rejects.toThrow(
      'Invalid --meals entry "po" (expected "<day> <category>[+<category>]")',
    );
    await expect(run('schedule', 'set', '--meals', 'po pizza')).rejects.toThrow(
      'Unknown category "pizza" (one of hlavni-jidlo, polevka, snidane-a-svacina, salat, napoj, snidane, svacina, priloha, dezert, peceni, svatky, zavarenina)',
    );
    expect(ops.setSchedule).not.toHaveBeenCalled();
  });
});

describe('schedule show/pause/resume', () => {
  it('shows the schedule', async () => {
    vi.mocked(ops.getSchedule).mockResolvedValue(view as never);
    await run('schedule', 'show');
    expect(logs).toContain(`summary: ${view.summary}`);
    expect(logs).toContain('cookDays: thu, sat');
    expect(logs).toContain('excludedBilkovina: veprove, vejce');
  });

  it('shows the meals, new recipe days, weekday limit and note', async () => {
    vi.mocked(ops.getSchedule).mockResolvedValue({ ...view, weekdayMaxMinutes: null } as never);
    await run('schedule', 'show');
    expect(logs).toContain('meals: thu hlavni-jidlo, sat hlavni-jidlo');
    expect(logs).toContain('novinkyDays: sat, sun');
    expect(logs).toContain('weekdayMaxMinutes: -');
    expect(logs).toContain('householdNote: -');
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

  it('prints a soup without protein, sauce and time', async () => {
    vi.mocked(ops.previewPlan).mockResolvedValue([
      {
        weekStart: '2026-10-26',
        items: [
          {
            day: 'sat',
            date: '2026-10-31',
            category: 'polevka',
            slot: 1,
            recipe: { title: 'Vývar', bilkovina: null, omacka: null, casMin: null, stav: 'overeno' },
          },
        ],
        relaxed: [],
        log: [],
      },
    ] as never);
    await run('plan');
    expect(logs).toEqual(['Week 2026-10-26', '  sat polevka 2026-10-31  Vývar  (overeno)']);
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
