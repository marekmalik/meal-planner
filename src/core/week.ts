import { DAYS, type Day, type Settings } from '../types.js';

export const TZ = 'Europe/Prague';

const pragueFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function rawPragueParts(d: Date): { y: number; mo: number; da: number; h: number; mi: number; s: number } {
  const parts: Record<string, string> = {};
  for (const p of pragueFormatter.formatToParts(d)) parts[p.type] = p.value;
  return {
    y: Number(parts.year),
    mo: Number(parts.month),
    da: Number(parts.day),
    h: Number(parts.hour) % 24,
    mi: Number(parts.minute),
    s: Number(parts.second),
  };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function parseDate(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.split('-').map(Number);
  return { y: y!, m: m!, d: d! };
}

function toUtcMs(date: string): number {
  const { y, m, d } = parseDate(date);
  return Date.UTC(y, m - 1, d);
}

function fromUtcMs(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

const DAY_MS = 86_400_000;

export function pragueParts(d: Date): { date: string; day: Day; hour: number; minute: number } {
  const p = rawPragueParts(d);
  const date = `${p.y}-${pad(p.mo)}-${pad(p.da)}`;
  return { date, day: dayOf(date), hour: p.h, minute: p.mi };
}

export function addDays(date: string, n: number): string {
  return fromUtcMs(toUtcMs(date) + n * DAY_MS);
}

export function diffDays(a: string, b: string): number {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / DAY_MS);
}

export function dayOf(date: string): Day {
  const js = new Date(toUtcMs(date)).getUTCDay();
  return DAYS[(js + 6) % 7]!;
}

export function weekStartOf(date: string): string {
  return addDays(date, -DAYS.indexOf(dayOf(date)));
}

export function dateOfDay(weekStart: string, day: Day): string {
  return addDays(weekStart, DAYS.indexOf(day));
}

export function sortDays(days: Day[]): Day[] {
  return DAYS.filter((d) => days.includes(d));
}

/** Prague offset from UTC in ms at the given instant. */
function offsetAt(ms: number): number {
  const p = rawPragueParts(new Date(ms));
  return Date.UTC(p.y, p.mo - 1, p.da, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

export function pragueToUtc(date: string, hour: number, minute = 0, second = 0): Date {
  const { y, m, d } = parseDate(date);
  const asUtc = Date.UTC(y, m - 1, d, hour, minute, second);
  const first = asUtc - offsetAt(asUtc);
  // Near a DST transition the offset at the guess may differ from the offset at the result.
  const secondOffset = offsetAt(first);
  return new Date(asUtc - secondOffset);
}

export function isSendDue(
  now: Date,
  s: Pick<Settings, 'sendDay' | 'sendHour' | 'sendMinute' | 'cookDays' | 'pausedUntil'>,
): { due: boolean; weekStart: string; reason: string } {
  const today = pragueParts(now);
  const weekStart = weekStartOf(today.date);
  const sendDate = dateOfDay(weekStart, s.sendDay);
  const firstCook = dateOfDay(weekStart, sortDays(s.cookDays)[0]!);
  if (s.pausedUntil && today.date <= s.pausedUntil) {
    return { due: false, weekStart, reason: `paused until ${s.pausedUntil}` };
  }
  if (today.date < sendDate || (today.date === sendDate && today.hour * 60 + today.minute < s.sendHour * 60 + s.sendMinute)) {
    return { due: false, weekStart, reason: 'not yet time' };
  }
  if (today.date >= firstCook) {
    return { due: false, weekStart, reason: 'send window closed' };
  }
  return { due: true, weekStart, reason: 'due' };
}

export function windowClosed(now: Date, s: Pick<Settings, 'sendDay' | 'sendHour' | 'cookDays'>): boolean {
  const today = pragueParts(now);
  const weekStart = weekStartOf(today.date);
  const sendDate = dateOfDay(weekStart, s.sendDay);
  const firstCook = dateOfDay(weekStart, sortDays(s.cookDays)[0]!);
  return today.date >= firstCook && sendDate < firstCook;
}

export function linkExpiry(weekStart: string): Date {
  return pragueToUtc(dateOfDay(weekStart, 'sun'), 23, 59, 59);
}

export const DAY_CS: Record<Day, string> = {
  mon: 'pondělí',
  tue: 'úterý',
  wed: 'středa',
  thu: 'čtvrtek',
  fri: 'pátek',
  sat: 'sobota',
  sun: 'neděle',
};

export const DAY_CS_SHORT: Record<Day, string> = {
  mon: 'po',
  tue: 'út',
  wed: 'st',
  thu: 'čt',
  fri: 'pá',
  sat: 'so',
  sun: 'ne',
};

const EN_NAMES: Record<Day, string> = {
  mon: 'monday',
  tue: 'tuesday',
  wed: 'wednesday',
  thu: 'thursday',
  fri: 'friday',
  sat: 'saturday',
  sun: 'sunday',
};

function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '');
}

const DAY_ALIASES = new Map<string, Day>();
for (const d of DAYS) {
  DAY_ALIASES.set(d, d);
  DAY_ALIASES.set(EN_NAMES[d], d);
  DAY_ALIASES.set(stripDiacritics(DAY_CS_SHORT[d]), d);
  DAY_ALIASES.set(stripDiacritics(DAY_CS[d]), d);
}

export function parseDay(s: string): Day | null {
  const key = stripDiacritics(s.trim().toLowerCase());
  return DAY_ALIASES.get(key) ?? null;
}

const MONTHS_GEN_CS = [
  'ledna',
  'února',
  'března',
  'dubna',
  'května',
  'června',
  'července',
  'srpna',
  'září',
  'října',
  'listopadu',
  'prosince',
];

export function formatDateCs(date: string): string {
  const { m, d } = parseDate(date);
  return `${d}. ${MONTHS_GEN_CS[m - 1]}`;
}
