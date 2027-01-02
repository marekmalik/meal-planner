import { describe, expect, it } from 'vitest';
import {
  addDays,
  dateOfDay,
  dayOf,
  formatDateCs,
  isSendDue,
  linkExpiry,
  parseDay,
  pragueParts,
  pragueToUtc,
  sendDateFor,
  sendDayOf,
  sendsWeekAhead,
  sortDays,
  weekStartOf,
  windowClosed,
} from '../../src/core/week.js';
import type { Day } from '../../src/types.js';

const defaults = { sendDay: 'tue' as Day, sendHour: 18, sendMinute: 0, cookDays: ['thu', 'sat'] as Day[], pausedUntil: null };

describe('week', () => {
  it('pragueToUtc handles DST transitions', () => {
    // Fall back: 02:30 occurs twice on 2026-10-25; the result must map back to 02:30 Prague.
    const fall = pragueToUtc('2026-10-25', 2, 30);
    expect(fall.toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(pragueParts(fall)).toMatchObject({ date: '2026-10-25', hour: 2, minute: 30 });
    // Spring forward: 03:00 CEST right after the jump.
    expect(pragueToUtc('2026-03-29', 3, 0).toISOString()).toBe('2026-03-29T01:00:00.000Z');
    expect(pragueToUtc('2026-07-01', 12).toISOString()).toBe('2026-07-01T10:00:00.000Z');
    expect(pragueToUtc('2026-01-15', 12).toISOString()).toBe('2026-01-15T11:00:00.000Z');
  });

  it('computes weeks and days', () => {
    expect(weekStartOf('2026-10-25')).toBe('2026-10-19');
    expect(weekStartOf('2026-10-19')).toBe('2026-10-19');
    expect(dayOf('2026-10-29')).toBe('thu');
    expect(dateOfDay('2026-10-26', 'sat')).toBe('2026-10-31');
    expect(sortDays(['sat', 'thu', 'sat'])).toEqual(['thu', 'sat']);
    expect(linkExpiry('2026-10-26').toISOString()).toBe('2026-11-01T22:59:59.000Z');
  });

  it('isSendDue follows the send window', () => {
    const at = (date: string, h: number, m = 0) => isSendDue(pragueToUtc(date, h, m), defaults);
    expect(at('2026-10-27', 17, 59).due).toBe(false);
    expect(at('2026-10-27', 18, 0)).toEqual({ due: true, weekStart: '2026-10-26', reason: 'due' });
    expect(at('2026-10-28', 23, 0).due).toBe(true);
    const thu = at('2026-10-29', 8, 0);
    expect(thu.due).toBe(false);
    expect(thu.reason).toBe('send window closed');
    const half = (h: number, m: number) => isSendDue(pragueToUtc('2026-10-27', h, m), { ...defaults, sendMinute: 30 }).due;
    expect(half(18, 29)).toBe(false);
    expect(half(18, 30)).toBe(true);
    expect(half(19, 5)).toBe(true);
    const paused = isSendDue(pragueToUtc('2026-10-27', 19), { ...defaults, pausedUntil: '2026-11-01' });
    expect(paused).toEqual({ due: false, weekStart: '2026-10-26', reason: 'paused until 2026-11-01' });
  });

  it.each<[Day, number, Day, boolean]>([
    ['mon', 3, 'fri', true],
    ['mon', 1, 'sun', true],
    ['mon', 7, 'mon', true],
    ['thu', 3, 'mon', false],
    ['thu', 4, 'sun', true],
    ['sun', 6, 'mon', false],
    ['sun', 7, 'sun', true],
  ])('first meal on %s and %i days before sends on %s', (first, sendDaysBefore, day, ahead) => {
    const s = { ...defaults, sendDaysBefore, cookDays: [first] };
    expect(sendDayOf(s)).toBe(day);
    expect(sendsWeekAhead(s)).toBe(ahead);
    expect(sendDateFor('2026-11-09', s)).toBe(addDays(dateOfDay('2026-11-09', first), -sendDaysBefore));
  });

  it('a fixed day wins when no number of days is set', () => {
    expect(sendDayOf({ ...defaults, sendDaysBefore: null })).toBe('tue');
  });

  it('windowClosed', () => {
    expect(windowClosed(pragueToUtc('2026-10-29', 8), defaults)).toBe(true);
    expect(windowClosed(pragueToUtc('2026-10-28', 8), defaults)).toBe(false);
  });

  it('parseDay accepts Czech and English input', () => {
    for (const s of ['čt', 'ct', 'Čtvrtek', 'thu', 'thursday', ' ctvrtek ']) expect(parseDay(s)).toBe('thu');
    expect(parseDay('út')).toBe('tue');
    expect(parseDay('pa')).toBe('fri');
    expect(parseDay('xx')).toBeNull();
  });

  it('formatDateCs', () => {
    expect(formatDateCs('2026-10-29')).toBe('29. října');
    expect(formatDateCs('2026-01-05')).toBe('5. ledna');
  });
});
