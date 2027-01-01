import { addDays, DAY_CS, dateOfDay, dayOfKey, joinCs, pragueParts, slotKey, slotOfKey, sortDays, weekStartOf } from '../core/week.js';
import { rotationReady } from '../recipes/schema.js';
import {
  CATEGORY_CS, DAYS, DEFAULT_CATEGORY,
  type ActionTarget, type Day, type Plan, type PlanItem, type Recipe, type RecipeTyp, type Settings, type SlotKey,
} from '../types.js';
import type { Deps } from './types.js';

/** One meal the settings ask for. */
export interface MealSlot {
  key: SlotKey;
  day: Day;
  /** Order within the day, from 1. */
  slot: number;
  category: RecipeTyp;
}

/** Every meal of a week, sorted by day and order within the day. */
export function mealSlots(settings: Pick<Settings, 'cookDays' | 'meals'>): MealSlot[] {
  const meals = settings.meals ?? settings.cookDays.map((day) => ({ day, category: DEFAULT_CATEGORY }));
  return DAYS.flatMap((day) =>
    meals
      .filter((m) => m.day === day)
      .map((m, i) => ({ key: slotKey(day, i + 1), day, slot: i + 1, category: m.category })),
  );
}

/** Recipes the weekly plan may pick for a category; the allowed proteins limit main dishes only. */
export function plannable(r: Recipe, settings: Pick<Settings, 'allowedBilkovina'>, category: RecipeTyp = DEFAULT_CATEGORY): boolean {
  if (category !== DEFAULT_CATEGORY) return rotationReady(r, category);
  return rotationReady(r) && r.bilkovina !== null && settings.allowedBilkovina.includes(r.bilkovina);
}

export function todayPrague(deps: Deps): string {
  return pragueParts(deps.now()).date;
}

/** Week the next email is about: the current week until its first cooking day (unless already sent), else next week. */
export function targetWeekStart(deps: Deps, settings: Settings, plan?: Plan | null): string {
  const today = todayPrague(deps);
  const w = weekStartOf(today);
  const firstCook = sortDays(settings.cookDays)[0]!;
  if (today >= dateOfDay(w, firstCook) || (plan && plan.weekStart === w && plan.status === 'sent')) {
    return addDays(w, 7);
  }
  return w;
}

export async function recipesBySlug(deps: Deps): Promise<Map<string, Recipe>> {
  const list = await deps.recipes.list();
  return new Map(list.map((r) => [r.slug, r]));
}

/** A current plan item that holds a recipe. */
export type CookedItem = PlanItem & { recipeSlug: string; recipeTitle: string };

/** Every current (not replaced) slot, including days where nothing was cooked, sorted by day. */
export function currentSlots(plan: Plan): PlanItem[] {
  return plan.items
    .filter((i) => i.replacedBy === null)
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || a.slot - b.slot);
}

/** Current slots that hold a recipe; cleared days are left out. */
export function currentItems(plan: Plan): CookedItem[] {
  return currentSlots(plan).filter((i): i is CookedItem => i.recipeSlug !== null && i.recipeTitle !== null);
}

export function itemKey(item: Pick<PlanItem, 'day' | 'slot'>): SlotKey {
  return slotKey(item.day, item.slot);
}

/** Items a target covers: `all`, a bare day (every meal of it) or one meal such as `sat-2`. */
export function itemsForTarget<T extends Pick<PlanItem, 'day' | 'slot'>>(items: T[], target: ActionTarget): T[] {
  if (target === 'all') return items;
  const day = dayOfKey(target);
  return items.filter((i) => i.day === day && (target === day || i.slot === slotOfKey(target)));
}

/** Target of one meal's buttons; the bare day when it is the only meal of the day. */
export function targetOf(item: Pick<PlanItem, 'day' | 'slot'>, items: Pick<PlanItem, 'day' | 'slot'>[]): SlotKey {
  return items.filter((i) => i.day === item.day).length > 1 ? `${item.day}-${item.slot}` : item.day;
}

/** Czech category name to show next to a meal; null for a main dish that is the only meal of its day. */
export function mealLabel(
  item: Pick<PlanItem, 'day' | 'category'>,
  items: Pick<PlanItem, 'day' | 'category'>[],
): string | null {
  const alone = items.filter((i) => i.day === item.day).length <= 1;
  return alone && item.category === DEFAULT_CATEGORY ? null : CATEGORY_CS[item.category];
}

/** "čtvrtek a sobota", or "sobota (polévka)" when the target is one of several meals of a day. */
export function targetLabelCs(items: Pick<PlanItem, 'day' | 'slot' | 'category'>[], target: ActionTarget): string {
  const covered = itemsForTarget(items, target);
  if (target === 'all') return joinCs([...new Set(covered.map((i) => DAY_CS[i.day]))]);
  const label = covered.length === 1 ? mealLabel(covered[0]!, items) : null;
  return label === null ? DAY_CS[dayOfKey(target)] : `${DAY_CS[dayOfKey(target)]} (${label})`;
}

export function recipeUrl(deps: Deps, r: Recipe): string {
  return `https://github.com/${deps.config.recipesRepo}/blob/main/${r.path}`;
}

export function recipientsFor(deps: Deps, settings: Settings): string[] {
  return deps.config.recipientsOverride ?? settings.recipients;
}

export function capitalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}
