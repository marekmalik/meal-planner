import {
  addDays, DAY_CS, dateOfDay, formatDateCs, joinCs, pragueToUtc, sendDateFor, sendDayOf, sendsWeekAhead, sortDays, weekStartOf,
} from '../core/week.js';
import {
  BILKOVINA, BILKOVINA_CS, CATEGORY_CS, DAYS, DEFAULT_CATEGORY, DEFAULT_WEEKDAY_MAX_MINUTES, LEGACY_BREAKFAST, MAX_MEALS_PER_DAY,
  MAX_MEALS_PER_WEEK, NOVINKY_MODES, RECIPE_TYP, WEEKEND, categoryAccepts,
  type Day, type NovinkyMode, type PlannedMeal, type RecipeTyp, type Settings,
} from '../types.js';
import { DEFAULT_SEND_DAYS_BEFORE } from '../core/batch.js';
import { audited } from './audit.js';
import { mealSlots, nextTargetWeek, todayPrague, upcomingBatch, usable } from './common.js';
import { OpError, type Actor, type Deps, type SchedulePatch, type ScheduleView } from './types.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NEXT_SEND_WEEKS = 10;
const NOVINKY_CS: Record<NovinkyMode, string> = { none: 'žádné', sometimes: 'občas', often: 'častěji' };

/** Order of the categories within a day. */
const DAY_ORDER: readonly RecipeTyp[] = [
  'snidane-a-svacina', 'snidane', 'svacina', 'polevka', 'hlavni-jidlo', 'svatky', 'priloha', 'salat', 'dezert', 'peceni', 'napoj', 'zavarenina',
];
const MAX_NOTE_LENGTH = 500;

export function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Sorts the meals of a week; `meals` is null when the week is just one main dish on each cooking day. */
function normalizeMeals(meals: PlannedMeal[]): { meals: PlannedMeal[] | null; cookDays: Day[] } {
  const sorted = meals
    .map(({ day, category }) => ({ day, category }))
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || DAY_ORDER.indexOf(a.category) - DAY_ORDER.indexOf(b.category));
  const cookDays = sortDays(sorted.map((m) => m.day));
  const simple = cookDays.length === sorted.length && sorted.every((m) => m.category === DEFAULT_CATEGORY);
  return { meals: simple ? null : sorted, cookDays };
}

/** "pondělí polévka + hlavní jídlo, úterý 2× hlavní jídlo" */
function mealsCs(s: Settings): string {
  const slots = mealSlots(s);
  return sortDays(s.cookDays)
    .map((day) => {
      const categories = slots.filter((m) => m.day === day).map((m) => m.category);
      const names = [...new Set(categories)].map((c) => {
        const count = categories.filter((x) => x === c).length;
        return count > 1 ? `${count}× ${CATEGORY_CS[c]}` : CATEGORY_CS[c];
      });
      return `${DAY_CS[day]} ${names.join(' + ')}`;
    })
    .join(', ');
}

function daysCs(n: number): string {
  if (n === 1) return '1 den';
  return `${n} ${n < 5 ? 'dny' : 'dní'}`;
}

/** "1 jídlo", "2 jídla", "5 jídel" */
function mealCountCs(n: number): string {
  if (n === 1) return '1 jídlo';
  return `${n} ${n < 5 ? 'jídla' : 'jídel'}`;
}

async function view(deps: Deps, s: Settings): Promise<ScheduleView> {
  const today = todayPrague(deps);
  const now = deps.now();
  const sendDay = DAY_CS[sendDayOf(s)];
  let summary = s.sendDaysBefore === null ? sendDay : `${daysCs(s.sendDaysBefore)} před prvním jídlem (${sendDay})`;
  if (s.mealsPerEmail !== null) {
    summary = `vždy na ${mealCountCs(s.mealsPerEmail)}, ${daysCs(s.sendDaysBefore ?? DEFAULT_SEND_DAYS_BEFORE)} před prvním z nich v`;
  }
  summary += ` ${formatTime(s.sendHour, s.sendMinute)}`;
  if (s.mealsPerEmail === null && sendsWeekAhead(s)) summary += ' na další týden';
  summary += s.meals === null ? `, vaří se ${joinCs(sortDays(s.cookDays).map((d) => DAY_CS[d]))}` : `, jídla: ${mealsCs(s)}`;
  if (s.pausedUntil && s.pausedUntil >= today) summary += `, pozastaveno do ${formatDateCs(s.pausedUntil)}`;
  summary += s.excludedBilkovina.length === 0 ? ', všechny bílkoviny' : `, vynechané bílkoviny: ${s.excludedBilkovina.map((b) => BILKOVINA_CS[b]).join(', ')}`;
  summary += `, novinky: ${NOVINKY_CS[s.novinky]}`;
  const novinkyDays = sortDays(s.novinkyDays);
  if (novinkyDays.join() !== WEEKEND.join()) summary += `, dny pro novinky: ${joinCs(novinkyDays.map((d) => DAY_CS[d]))}`;
  if (s.weekdayMaxMinutes === null) summary += ', ve všední den bez omezení času';
  else if (s.weekdayMaxMinutes !== DEFAULT_WEEKDAY_MAX_MINUTES) summary += `, ve všední den do ${s.weekdayMaxMinutes} minut`;
  if (s.householdNote !== '') summary += `, poznámka: ${s.householdNote}`;
  if (s.nextMeals.length > 0) summary += `, na přání: ${s.nextMeals.join(', ')}`;

  if (s.mealsPerEmail !== null) {
    const batch = await upcomingBatch(deps, s);
    const at = batch && pragueToUtc(batch.sendDate, s.sendHour, s.sendMinute);
    // An email that is already due goes out with the next check.
    return { ...s, summary, nextSendAt: at && (at > now ? at : now).toISOString() };
  }
  let nextSendAt: string | null = null;
  const thisWeek = weekStartOf(today);
  for (let k = 0; k <= NEXT_SEND_WEEKS; k++) {
    const ws = addDays(thisWeek, 7 * k);
    const at = pragueToUtc(sendDateFor(ws, s), s.sendHour, s.sendMinute);
    if (at.getTime() >= now.getTime() && (s.pausedUntil === null || ws > s.pausedUntil)) {
      nextSendAt = at.toISOString();
      break;
    }
  }
  return { ...s, summary, nextSendAt };
}

export async function getSchedule(deps: Deps): Promise<ScheduleView> {
  return view(deps, await deps.repo.getSettings());
}

function invalid(message: string): never {
  throw new OpError('invalid', message);
}

function uniqueDays(days: Day[]): boolean {
  return days.length >= 1 && new Set(days).size === days.length && days.every((d) => DAYS.includes(d));
}

/** Refuses a category without usable recipes; returns those with fewer recipes than meals a week. */
async function findShortages(deps: Deps, next: Settings): Promise<NonNullable<ScheduleView['shortages']>> {
  const recipes = await deps.recipes.list();
  const slots = mealSlots(next);
  return RECIPE_TYP.flatMap((category) => {
    const meals = slots.filter((m) => m.category === category).length;
    if (meals === 0) return [];
    const count = recipes.filter((r) => usable(r, next, category)).length;
    if (count === 0) invalid(`No usable recipe in category ${category}`);
    return count < meals ? [{ category, meals, recipes: count }] : [];
  });
}

/** True when the first email sent a week ahead comes too late for the current week and no plan of it was sent. */
async function leavesThisWeekOut(deps: Deps, s: Settings): Promise<boolean> {
  const today = todayPrague(deps);
  const week = weekStartOf(today);
  if (!sendsWeekAhead(s) || today < dateOfDay(week, sortDays(s.cookDays)[0]!)) return false;
  return (await deps.repo.getPlanByWeek(week))?.status !== 'sent';
}

export async function setSchedule(
  deps: Deps,
  { patch, actor }: { patch: SchedulePatch; actor: Actor },
): Promise<ScheduleView> {
  return audited(deps, actor, 'set_schedule', patch, async () => {
    if (patch.sendHour !== undefined && (!Number.isInteger(patch.sendHour) || patch.sendHour < 0 || patch.sendHour > 23)) {
      invalid('sendHour must be an integer 0–23');
    }
    if (
      patch.sendMinute !== undefined &&
      (!Number.isInteger(patch.sendMinute) || patch.sendMinute < 0 || patch.sendMinute > 59)
    ) {
      invalid('sendMinute must be an integer 0–59');
    }
    if (patch.sendDay !== undefined && patch.sendDaysBefore !== undefined) invalid('Pass either sendDay or sendDaysBefore');
    if (
      patch.sendDaysBefore !== undefined &&
      (!Number.isInteger(patch.sendDaysBefore) || patch.sendDaysBefore < 1 || patch.sendDaysBefore > 7)
    ) {
      invalid('sendDaysBefore must be an integer 1–7');
    }
    if (patch.mealsPerEmail != null) {
      if (!Number.isInteger(patch.mealsPerEmail) || patch.mealsPerEmail < 1 || patch.mealsPerEmail > MAX_MEALS_PER_WEEK) {
        invalid(`mealsPerEmail must be null or an integer 1–${MAX_MEALS_PER_WEEK}`);
      }
      if (patch.sendDay !== undefined) invalid('A few meals at a time go out a number of days before, not on a fixed day');
    }
    if (patch.meals !== undefined && patch.cookDays !== undefined) invalid('Pass either meals or cookDays');
    if (patch.cookDays !== undefined && !uniqueDays(patch.cookDays)) invalid('cookDays must be 1–7 unique valid days');
    if (patch.meals !== undefined) {
      const meals = patch.meals;
      if (
        meals.length < 1 ||
        meals.length > MAX_MEALS_PER_WEEK ||
        !meals.every((m) => DAYS.includes(m.day) && RECIPE_TYP.includes(m.category))
      ) {
        invalid(`meals must be 1–${MAX_MEALS_PER_WEEK} meals with a valid day and category`);
      }
      if (DAYS.some((day) => meals.filter((m) => m.day === day).length > MAX_MEALS_PER_DAY)) {
        invalid(`At most ${MAX_MEALS_PER_DAY} meals a day`);
      }
      // Both would pick from the same recipes, so a week could get one dish twice.
      if (
        meals.some((m) => m.category === LEGACY_BREAKFAST) &&
        meals.some((m) => m.category !== LEGACY_BREAKFAST && categoryAccepts(LEGACY_BREAKFAST, m.category))
      ) {
        invalid(`Plan either ${LEGACY_BREAKFAST}, or snidane and svacina, not both`);
      }
    }
    if (patch.novinkyDays !== undefined && !uniqueDays(patch.novinkyDays)) invalid('novinkyDays must be 1–7 unique valid days');
    if (
      patch.weekdayMaxMinutes !== undefined &&
      patch.weekdayMaxMinutes !== null &&
      (!Number.isInteger(patch.weekdayMaxMinutes) || patch.weekdayMaxMinutes < 5 || patch.weekdayMaxMinutes > 600)
    ) {
      invalid('weekdayMaxMinutes must be null or an integer 5–600');
    }
    if (
      patch.householdNote !== undefined &&
      (typeof patch.householdNote !== 'string' || patch.householdNote.trim().length > MAX_NOTE_LENGTH)
    ) {
      invalid(`householdNote must be a text of at most ${MAX_NOTE_LENGTH} characters`);
    }
    if (
      patch.cooldownDays !== undefined &&
      (!Number.isInteger(patch.cooldownDays) || patch.cooldownDays < 0 || patch.cooldownDays > 60)
    ) {
      invalid('cooldownDays must be an integer 0–60');
    }
    if (patch.recipients !== undefined) {
      if (patch.recipients.length === 0 || !patch.recipients.every((r) => EMAIL_RE.test(r))) {
        invalid('recipients must be a non-empty list of email addresses');
      }
    }
    if (patch.excludedBilkovina !== undefined) {
      const list = patch.excludedBilkovina;
      if (
        new Set(list).size !== list.length ||
        !list.every((b) => (BILKOVINA as readonly string[]).includes(b))
      ) {
        invalid('excludedBilkovina must be a list of unique valid proteins');
      }
      if (list.length === BILKOVINA.length) invalid('At least one protein must stay allowed');
    }
    if (patch.novinky !== undefined && !(NOVINKY_MODES as readonly string[]).includes(patch.novinky)) {
      invalid(`novinky must be one of ${NOVINKY_MODES.join(', ')}`);
    }
    const current = await deps.repo.getSettings();
    const update: Partial<Settings> = {};
    if (patch.sendDay !== undefined) Object.assign(update, { sendDay: patch.sendDay, sendDaysBefore: null, mealsPerEmail: null });
    if (patch.sendDaysBefore !== undefined) update.sendDaysBefore = patch.sendDaysBefore;
    if (patch.mealsPerEmail !== undefined) {
      update.mealsPerEmail = patch.mealsPerEmail;
      if (patch.mealsPerEmail !== null) update.sendDaysBefore ??= current.sendDaysBefore ?? DEFAULT_SEND_DAYS_BEFORE;
    }
    if (patch.sendHour !== undefined) update.sendHour = patch.sendHour;
    if (patch.sendMinute !== undefined) update.sendMinute = patch.sendMinute;
    const wanted =
      patch.meals ??
      (patch.cookDays && [
        ...patch.cookDays.map((day) => ({ day, category: DEFAULT_CATEGORY })),
        ...mealSlots(current).filter((m) => m.category !== DEFAULT_CATEGORY),
      ]);
    if (wanted) Object.assign(update, normalizeMeals(wanted));
    if (patch.cooldownDays !== undefined) update.cooldownDays = patch.cooldownDays;
    if (patch.recipients !== undefined) update.recipients = patch.recipients;
    if (patch.excludedBilkovina !== undefined) {
      update.excludedBilkovina = [...patch.excludedBilkovina].sort((a, b) => BILKOVINA.indexOf(a) - BILKOVINA.indexOf(b));
    }
    if (patch.novinky !== undefined) update.novinky = patch.novinky;
    if (patch.novinkyDays !== undefined) update.novinkyDays = sortDays(patch.novinkyDays);
    if (patch.weekdayMaxMinutes !== undefined) update.weekdayMaxMinutes = patch.weekdayMaxMinutes;
    if (patch.householdNote !== undefined) update.householdNote = patch.householdNote.trim();

    const shortages = wanted ? await findShortages(deps, { ...current, ...update }) : [];
    const saved = await view(deps, await deps.repo.updateSettings(update));
    const unplanned =
      saved.mealsPerEmail === null && (current.mealsPerEmail !== null || !sendsWeekAhead(current)) && (await leavesThisWeekOut(deps, saved));
    return {
      ...saved,
      ...(shortages.length > 0 ? { shortages } : {}),
      ...(unplanned ? { thisWeekUnplanned: true as const } : {}),
    };
  });
}

export async function pause(deps: Deps, { weeks, actor }: { weeks: number; actor: Actor }): Promise<ScheduleView> {
  return audited(deps, actor, 'pause', { weeks }, async () => {
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 8) invalid('weeks must be an integer 1–8');
    const settings = await deps.repo.getSettings();
    const pausedUntil = addDays(await nextTargetWeek(deps, settings), 7 * weeks - 1);
    return view(deps, await deps.repo.updateSettings({ pausedUntil }));
  });
}

export async function resume(deps: Deps, { actor }: { actor: Actor }): Promise<ScheduleView> {
  return audited(deps, actor, 'resume', {}, async () => view(deps, await deps.repo.updateSettings({ pausedUntil: null })));
}
