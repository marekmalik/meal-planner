import { describe, expect, it } from 'vitest';
import { getSchedule, pause, resume, setSchedule } from '../../src/ops/schedule.js';
import { BILKOVINA, DAYS } from '../../src/types.js';
import { makeDeps } from '../helpers/fakes.js';

const actor = { kind: 'mcp' as const, id: 'marek' };
const PREFS = ', všechny bílkoviny, novinky: občas';

describe('schedule', () => {
  it('renders the Czech summary and the next send time', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const s = await getSchedule(env.deps);
    expect(s.summary).toBe(`úterý 18:00, vaří se čtvrtek a sobota${PREFS}`);
    expect(s.nextSendAt).toBe('2026-11-03T17:00:00.000Z');
  });

  it('plans the next week when the send day is not before the first meal', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const s = await setSchedule(env.deps, { patch: { sendDay: 'fri' }, actor });
    expect(s.summary.startsWith('pátek 18:00 na další týden, vaří se čtvrtek a sobota')).toBe(true);
    expect(s.nextSendAt).toBe('2026-11-06T17:00:00.000Z');
  });

  it('rejects a bad hour', async () => {
    const env = makeDeps();
    await expect(setSchedule(env.deps, { patch: { sendHour: 24 }, actor })).rejects.toMatchObject({ code: 'invalid' });
    await expect(setSchedule(env.deps, { patch: { sendHour: 7.5 }, actor })).rejects.toMatchObject({ code: 'invalid' });
    await expect(setSchedule(env.deps, { patch: { sendMinute: 60 }, actor })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('applies a valid patch', async () => {
    const env = makeDeps();
    const s = await setSchedule(env.deps, { patch: { sendDay: 'mon', sendHour: 9, cookDays: ['sat', 'wed', 'fri'] }, actor });
    expect(s.cookDays).toEqual(['wed', 'fri', 'sat']);
    expect(s.summary).toBe(`pondělí 09:00, vaří se středa, pátek a sobota${PREFS}`);
  });

  it('pause(1) pauses through the Sunday of the target week', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const s = await pause(env.deps, { weeks: 1, actor });
    expect(s.pausedUntil).toBe('2026-11-08');
    expect(s.summary).toBe(`úterý 18:00, vaří se čtvrtek a sobota, pozastaveno do 8. listopadu${PREFS}`);
    expect(s.nextSendAt).toBe('2026-11-10T17:00:00.000Z');
    const r = await resume(env.deps, { actor });
    expect(r.pausedUntil).toBeNull();
  });

  it('pause targets next week after the first cooking day', async () => {
    const env = makeDeps({ now: '2026-11-05T10:00:00Z' });
    const s = await pause(env.deps, { weeks: 2, actor });
    expect(s.pausedUntil).toBe('2026-11-22');
  });

  it('saves excluded proteins in BILKOVINA order and the novinky mode', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    env.repo.settings.nextMeals = ['chana-masala', 'creamy-garlic-chicken'];
    const s = await setSchedule(env.deps, { patch: { excludedBilkovina: ['bez-masa', 'kure', 'syr'], novinky: 'often' }, actor });
    expect(s.excludedBilkovina).toEqual(['kure', 'syr', 'bez-masa']);
    expect(s.novinky).toBe('often');
    expect(s.summary).toBe(
      'úterý 18:00, vaří se čtvrtek a sobota, vynechané bílkoviny: kuře, sýr, bez výrazné bílkoviny, novinky: častěji, na přání: chana-masala, creamy-garlic-chicken',
    );
  });

  it('allows every protein again with an empty list', async () => {
    const env = makeDeps();
    env.repo.settings.excludedBilkovina = ['veprove'];
    const s = await setSchedule(env.deps, { patch: { excludedBilkovina: [] }, actor });
    expect(s.excludedBilkovina).toEqual([]);
    expect(s.summary).toContain('všechny bílkoviny');
  });

  it('rejects a duplicate, unknown or complete protein list and an unknown mode', async () => {
    const env = makeDeps();
    await expect(setSchedule(env.deps, { patch: { excludedBilkovina: [...BILKOVINA] }, actor })).rejects.toMatchObject({ code: 'invalid' });
    await expect(setSchedule(env.deps, { patch: { excludedBilkovina: ['kure', 'kure'] }, actor })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      setSchedule(env.deps, { patch: { excludedBilkovina: ['kure', 'jednorozec' as never] }, actor }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(setSchedule(env.deps, { patch: { novinky: 'always' as never }, actor })).rejects.toMatchObject({ code: 'invalid' });
    expect(env.repo.settings.excludedBilkovina).toEqual([]);
  });

  it('sends the email a number of days before the first meal until a fixed day is set again', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const before = await setSchedule(env.deps, { patch: { sendDaysBefore: 3, cookDays: [...DAYS] }, actor });
    expect(before.summary.startsWith('3 dny před prvním jídlem (pátek) 18:00 na další týden, vaří se pondělí')).toBe(true);
    expect(before.nextSendAt).toBe('2026-11-06T17:00:00.000Z');
    const moved = await setSchedule(env.deps, { patch: { cookDays: ['sat'] }, actor });
    expect(moved.summary.startsWith('3 dny před prvním jídlem (středa) 18:00, vaří se sobota')).toBe(true);
    const fixed = await setSchedule(env.deps, { patch: { sendDay: 'tue' }, actor });
    expect(fixed.sendDaysBefore).toBeNull();
    expect(fixed.summary.startsWith('úterý 18:00, vaří se sobota')).toBe(true);
  });

  it('rejects a wrong number of days and both ways at once', async () => {
    const env = makeDeps();
    for (const patch of [{ sendDaysBefore: 0 }, { sendDaysBefore: 8 }, { sendDaysBefore: 1.5 }, { sendDaysBefore: 2, sendDay: 'mon' as const }]) {
      await expect(setSchedule(env.deps, { patch, actor })).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});
