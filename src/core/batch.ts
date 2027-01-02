// Emails that plan a few meals at a time: which days the next one covers and when it goes out.
import { DAYS, type Day, type Plan, type Settings } from '../types.js';
import { addDays, dateOfDay, pragueParts, sortDays, weekStartOf } from './week.js';

/** Days ahead when a household asks for a few meals at a time and has not said how early the email should come. */
export const DEFAULT_SEND_DAYS_BEFORE = 3;

const MAX_WEEKS = 11;

const CLAIM_TIMEOUT_MS = 15 * 60_000;

/** A claim older than the timeout belongs to a run that died; `claimPlan` takes it over. */
export function isBeingSent(plan: Plan, now: Date): boolean {
  return plan.status === 'sending' && now.getTime() - Date.parse(plan.updatedAt) < CLAIM_TIMEOUT_MS;
}

export interface EmailBatch {
  /** Monday of the week the days belong to; a batch never crosses into the next week. */
  weekStart: string;
  days: Day[];
  /** Key of the plan within its week: the number of the first day, 1 = Monday. */
  part: number;
  sendDate: string;
}

export type BatchSettings = Pick<Settings, 'cookDays' | 'meals' | 'mealsPerEmail' | 'sendDaysBefore' | 'pausedUntil'>;

/** Days that already have a sent plan, also those where the dish was later cleared. */
export function plannedDays(plans: Plan[]): Set<Day> {
  return new Set(plans.filter((p) => p.status === 'sent').flatMap((p) => p.items.map((i) => i.day)));
}

/**
 * The next days without a plan, enough of them for `mealsPerEmail` meals. Meals of one day stay together and each week
 * starts anew. It looks only at what has been planned, so a change of the settings neither repeats nor loses a day.
 */
export function nextBatch(s: BatchSettings, today: string, plans: Plan[]): EmailBatch | null {
  const wanted = s.mealsPerEmail ?? Infinity;
  for (let k = 0; k < MAX_WEEKS; k++) {
    const weekStart = addDays(weekStartOf(today), 7 * k);
    const planned = plannedDays(plans.filter((p) => p.weekStart === weekStart));
    const open = sortDays(s.cookDays).filter((day) => {
      const date = dateOfDay(weekStart, day);
      return date > today && !planned.has(day) && (s.pausedUntil === null || date > s.pausedUntil);
    });
    const days: Day[] = [];
    let meals = 0;
    for (const day of open) {
      if (meals >= wanted) break;
      days.push(day);
      meals += s.meals ? s.meals.filter((m) => m.day === day).length : 1;
    }
    const first = days[0];
    if (first === undefined) continue;
    const before = s.sendDaysBefore ?? DEFAULT_SEND_DAYS_BEFORE;
    return { weekStart, days, part: DAYS.indexOf(first) + 1, sendDate: addDays(dateOfDay(weekStart, first), -before) };
  }
  return null;
}

export function isBatchDue(now: Date, s: Pick<Settings, 'sendHour' | 'sendMinute'>, batch: EmailBatch): boolean {
  const today = pragueParts(now);
  if (today.date !== batch.sendDate) return today.date > batch.sendDate;
  return today.hour * 60 + today.minute >= s.sendHour * 60 + s.sendMinute;
}

/** One view of a week that was sent in parts; a week with one plan stays as it is. */
export function mergePlans(plans: Plan[]): Plan | null {
  if (plans.length <= 1) return plans[0] ?? null;
  const sent = plans.filter((p) => p.status === 'sent');
  const shown = sent.length > 0 ? sent : plans;
  return { ...shown.at(-1)!, items: shown.flatMap((p) => p.items) };
}
