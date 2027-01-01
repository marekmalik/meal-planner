// Short English names of meals for the MCP tools and the command line.
import { parseDay } from '../core/week.js';
import { DEFAULT_CATEGORY, type Day, type RecipeTyp, type Settings, type SlotKey } from '../types.js';
import { mealSlots } from './common.js';

type Named = { day: Day; slot?: number; category?: RecipeTyp };

/** "sat", or "sat-2 hlavni-jidlo" when the day has more meals or the meal is not a main dish. */
export function mealName(meal: Named, all: readonly Named[]): string {
  const category = meal.category ?? DEFAULT_CATEGORY;
  if (all.filter((m) => m.day === meal.day).length > 1) return `${meal.day}-${meal.slot ?? 1} ${category}`;
  return category === DEFAULT_CATEGORY ? meal.day : `${meal.day} ${category}`;
}

/** "mon polevka + hlavni-jidlo, tue 2× hlavni-jidlo" */
export function weekMeals(s: Pick<Settings, 'cookDays' | 'meals'>): string {
  const days = new Map<Day, Map<RecipeTyp, number>>();
  for (const { day, category } of mealSlots(s)) {
    const counts = days.get(day) ?? new Map<RecipeTyp, number>();
    counts.set(category, (counts.get(category) ?? 0) + 1);
    days.set(day, counts);
  }
  return [...days]
    .map(([day, counts]) => `${day} ${[...counts].map(([category, n]) => (n > 1 ? `${n}× ${category}` : category)).join(' + ')}`)
    .join(', ');
}

/** "sat", "sat-2", "sobota 2", "čt 1", "Thursday-3"; null when it is not a day with an optional number 1–4. */
export function parseSlotKey(value: string): SlotKey | null {
  const m = /^(.*?)[\s-]*([1-4])?$/u.exec(value.trim());
  const day = m ? parseDay(m[1]!) : null;
  if (!m || !day) return null;
  return m[2] === undefined ? day : `${day}-${Number(m[2])}`;
}
