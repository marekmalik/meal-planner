import { pickWeek, weekOptions, type RotationInput, type RotationResult } from '../core/rotation.js';
import { addDays, dateOfDay, dayOfKey, sortKeys } from '../core/week.js';
import {
  DEFAULT_CATEGORY, categoryAccepts,
  type HistoryEntry, type MealDish, type Recipe, type RecipeTyp, type Settings, type SlotKey,
} from '../types.js';
import { plannable } from './common.js';
import type { Deps } from './types.js';

const MAX_OPTIONS = 8;
const RECENT_DAYS = 28;

function dish(r: Recipe, day: SlotKey, date: string): MealDish {
  return {
    day: dayOfKey(day),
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

/** Rotation input for one category: its recipes, its history and the household's rules. */
export function categoryInput(
  settings: Settings,
  category: RecipeTyp,
  bySlug: Map<string, Recipe>,
  rest: Pick<RotationInput, 'history' | 'weekStart' | 'days' | 'keep' | 'exclude' | 'seed' | 'allowRepeats'>,
): RotationInput {
  return {
    ...rest,
    category,
    candidates: [...bySlug.values()].filter((r) => plannable(r, settings, category)),
    history: rest.history.filter((h) => categoryAccepts(category, h.category ?? DEFAULT_CATEGORY) || categoryAccepts(category, bySlug.get(h.recipeSlug)?.typ ?? null)),
    cooldownDays: settings.cooldownDays,
    novinky: settings.novinky,
    novinkyDays: settings.novinkyDays,
    weekdayMaxMinutes: settings.weekdayMaxMinutes,
  };
}

/**
 * The rules list the valid week variants and the AI picks the most varied one; without a chooser,
 * with fewer than two variants, or on any AI failure the rules pick as before.
 */
export async function chooseWeek(
  deps: Deps,
  input: RotationInput,
  bySlug: Map<string, Recipe>,
  householdNote = '',
): Promise<RotationResult> {
  if (!deps.mealChooser) return pickWeek(input);
  const options = weekOptions(input, MAX_OPTIONS);
  if (options.length < 2) return pickWeek(input);

  const { weekStart, history } = input;
  const days = sortKeys(input.days);
  const keep = input.keep ?? {};
  const allDays = sortKeys([...days, ...(Object.keys(keep) as SlotKey[])]);
  const firstDate = dateOfDay(weekStart, allDays[0]!);
  const recentFrom = addDays(weekStart, -RECENT_DAYS);
  const sorted = [...history].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const recent = sorted
    .filter((h) => h.date >= recentFrom && h.date < weekStart)
    .map((h) => historyDish(h, bySlug))
    .filter((d): d is MealDish => d !== null);
  const before = sorted.filter((h) => h.date < firstDate);
  const previous = before.length > 0 ? historyDish(before[before.length - 1]!, bySlug) : null;
  const fixed = (Object.entries(keep) as [SlotKey, Recipe | undefined][])
    .filter((e): e is [SlotKey, Recipe] => e[1] !== undefined)
    .map(([day, r]) => dish(r, day, dateOfDay(weekStart, day)));

  try {
    const choice = await deps.mealChooser.choose({
      weekStart,
      category: input.category,
      weekdayMaxMinutes: input.weekdayMaxMinutes ?? null,
      ...(householdNote !== '' ? { householdNote } : {}),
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
