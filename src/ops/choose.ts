import { pickWeek, weekOptions, type RotationInput, type RotationResult } from '../core/rotation.js';
import { addDays, dateOfDay, sortDays } from '../core/week.js';
import type { Day, HistoryEntry, MealDish, Recipe } from '../types.js';
import type { Deps } from './types.js';

const MAX_OPTIONS = 8;
const RECENT_DAYS = 28;

function dish(r: Recipe, day: Day, date: string): MealDish {
  return {
    day,
    date,
    title: r.title,
    bilkovina: r.bilkovina,
    omacka: r.omacka,
    priprava: r.priprava,
    kuchyne: r.kuchyne,
    casMin: r.casMin,
    stitky: r.stitky,
    ingredients: r.nakup.filter((n) => !n.spiz).map((n) => n.dotaz),
    novinka: r.stav === 'novinka',
  };
}

function historyDish(h: HistoryEntry, bySlug: Map<string, Recipe>): MealDish | null {
  const r = bySlug.get(h.recipeSlug);
  return r ? dish(r, h.day, h.date) : null;
}

/**
 * The rules list the valid week variants and the AI picks the most varied one; without a chooser,
 * with fewer than two variants, or on any AI failure the rules pick as before.
 */
export async function chooseWeek(deps: Deps, input: RotationInput, bySlug: Map<string, Recipe>): Promise<RotationResult> {
  if (!deps.mealChooser) return pickWeek(input);
  const options = weekOptions(input, MAX_OPTIONS);
  if (options.length < 2) return pickWeek(input);

  const { weekStart, history } = input;
  const days = sortDays(input.days);
  const keep = input.keep ?? {};
  const allDays = sortDays([...new Set([...days, ...(Object.keys(keep) as Day[])])]);
  const firstDate = dateOfDay(weekStart, allDays[0]!);
  const recentFrom = addDays(weekStart, -RECENT_DAYS);
  const sorted = [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const recent = sorted
    .filter((h) => h.date >= recentFrom && h.date < weekStart)
    .map((h) => historyDish(h, bySlug))
    .filter((d): d is MealDish => d !== null);
  const before = sorted.filter((h) => h.date < firstDate);
  const previous = before.length > 0 ? historyDish(before[before.length - 1]!, bySlug) : null;
  const fixed = (Object.entries(keep) as [Day, Recipe | undefined][])
    .filter((e): e is [Day, Recipe] => e[1] !== undefined)
    .map(([day, r]) => dish(r, day, dateOfDay(weekStart, day)));

  try {
    const choice = await deps.mealChooser.choose({
      weekStart,
      options: options.map((o, index) => ({
        index,
        dishes: days.map((d) => dish(o.picks[d]!, d, dateOfDay(weekStart, d))),
      })),
      fixed,
      recent,
      previous,
    });
    const option = options[choice.index];
    if (!option) throw new Error(`unknown option ${choice.index}`);
    const log = [
      ...option.relaxed.map((r) => `cooldown relaxed to ${r.cooldownUsed} days for ${r.day}`),
      ...days.map((d) => `${d}: ${option.picks[d]!.slug} (option ${choice.index + 1}/${options.length}, score ${option.score})`),
      `ai: ${choice.reason}`,
    ];
    return { picks: option.picks, relaxed: option.relaxed, log };
  } catch (err) {
    console.warn('AI meal chooser failed, using rules:', err instanceof Error ? err.message : err);
    return pickWeek(input);
  }
}
