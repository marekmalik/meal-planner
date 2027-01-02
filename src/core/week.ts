import { DAYS, type Day, type Settings, type SlotKey } from '../types.js';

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

export function dayOfKey(key: SlotKey): Day {
  return key.slice(0, 3) as Day;
}

/** Order of the meal within its day, from 1. */
export function slotOfKey(key: SlotKey): number {
  return key.length === 3 ? 1 : Number(key.slice(4));
}

/** Key of a meal inside one plan: the bare day for the first meal of the day. */
export function slotKey(day: Day, slot: number): SlotKey {
  return slot === 1 ? day : `${day}-${slot}`;
}

export function dateOfDay(weekStart: string, key: SlotKey): string {
  return addDays(weekStart, DAYS.indexOf(dayOfKey(key)));
}

export function sortDays(days: Day[]): Day[] {
  return DAYS.filter((d) => days.includes(d));
}

/** Unique keys by day, then by order within the day. */
export function sortKeys<K extends SlotKey>(keys: readonly K[]): K[] {
  return [...new Set(keys)].sort(
    (a, b) => DAYS.indexOf(dayOfKey(a)) - DAYS.indexOf(dayOfKey(b)) || slotOfKey(a) - slotOfKey(b),
  );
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

type SendSettings = Pick<Settings, 'sendDay' | 'cookDays'> & Partial<Pick<Settings, 'sendDaysBefore'>>;

/** Weekday of the weekly email: the fixed one, or the one that is sendDaysBefore days before the first meal of the week. */
export function sendDayOf(s: SendSettings): Day {
  if (s.sendDaysBefore == null) return s.sendDay;
  return DAYS[(DAYS.indexOf(sortDays(s.cookDays)[0]!) - s.sendDaysBefore + 7) % 7]!;
}

/** False when the email goes out in the week it plans; true when it goes out the week before. */
export function sendsWeekAhead(s: SendSettings): boolean {
  return DAYS.indexOf(sendDayOf(s)) >= DAYS.indexOf(sortDays(s.cookDays)[0]!);
}

/** Day the email about the given week goes out. */
export function sendDateFor(weekStart: string, s: SendSettings): string {
  return dateOfDay(sendsWeekAhead(s) ? addDays(weekStart, -7) : weekStart, sendDayOf(s));
}

export function isSendDue(
  now: Date,
  s: SendSettings & Pick<Settings, 'sendHour' | 'sendMinute' | 'pausedUntil'>,
): { due: boolean; weekStart: string; reason: string } {
  const today = pragueParts(now);
  const ahead = sendsWeekAhead(s);
  let weekStart = weekStartOf(today.date);
  let firstCook = dateOfDay(weekStart, sortDays(s.cookDays)[0]!);
  if (ahead && today.date >= firstCook) {
    weekStart = addDays(weekStart, 7);
    firstCook = addDays(firstCook, 7);
  }
  const sendDate = sendDateFor(weekStart, s);
  // Sent a week ahead, the email leaves before the paused week ends, so the planned week decides.
  if (s.pausedUntil && (ahead ? weekStart : today.date) <= s.pausedUntil) {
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

export function windowClosed(now: Date, s: SendSettings): boolean {
  const today = pragueParts(now);
  const weekStart = weekStartOf(today.date);
  const firstCook = dateOfDay(weekStart, sortDays(s.cookDays)[0]!);
  return today.date >= firstCook && sendDateFor(weekStart, s) < firstCook;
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

/** "a, b a c" */
export function joinCs(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} a ${parts[parts.length - 1]}`;
}
