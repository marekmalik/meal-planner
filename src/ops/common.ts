import {
  addDays, DAY_CS, dateOfDay, dayOfKey, joinCs, pragueParts, sendsWeekAhead, slotKey, slotOfKey, sortDays, weekStartOf,
} from '../core/week.js';
import { nextBatch, type EmailBatch } from '../core/batch.js';
import { rotationReady } from '../recipes/schema.js';
import {
  CATEGORY_CS, DAYS, DEFAULT_CATEGORY, categoryAccepts,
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

/** Recipes the weekly plan may pick for a category; excluded proteins limit main dishes only. */
export function plannable(r: Recipe, settings: Pick<Settings, 'excludedBilkovina'>, category: RecipeTyp = DEFAULT_CATEGORY): boolean {
  if (category !== DEFAULT_CATEGORY) return rotationReady(r, category);
  return rotationReady(r) && r.bilkovina !== null && !settings.excludedBilkovina.includes(r.bilkovina);
}

/** Recipes the plan can really use: new ones count only while new recipes are planned at all. */
export function usable(r: Recipe, settings: Pick<Settings, 'excludedBilkovina' | 'novinky'>, category: RecipeTyp): boolean {
  return plannable(r, settings, category) && (settings.novinky !== 'none' || r.stav !== 'novinka');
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

/** Every plan of this and the next week; no email plans further ahead. */
export async function upcomingPlans(deps: Deps): Promise<Plan[]> {
  const week = weekStartOf(todayPrague(deps));
  const [current, next] = await Promise.all([deps.repo.getPlansByWeek(week), deps.repo.getPlansByWeek(addDays(week, 7))]);
  return [...current, ...next];
}

/** The days the next email covers when the plan comes a few meals at a time. */
export async function upcomingBatch(deps: Deps, settings: Settings): Promise<EmailBatch | null> {
  return nextBatch(settings, todayPrague(deps), await upcomingPlans(deps));
}

/** Week the next email will plan: as targetWeekStart, one week on when an email sent a week ahead is already out. */
export async function nextTargetWeek(deps: Deps, settings: Settings): Promise<string> {
  const current = weekStartOf(todayPrague(deps));
  if (settings.mealsPerEmail !== null) return (await upcomingBatch(deps, settings))?.weekStart ?? addDays(current, 7);
  const target = targetWeekStart(deps, settings, await deps.repo.getPlanByWeek(current));
  if (target === current || !sendsWeekAhead(settings)) return target;
  const plan = await deps.repo.getPlanByWeek(target);
  return plan?.status === 'sent' ? addDays(target, 7) : target;
}

/** Week a request without a week is about: this week, or the next one when its email is out and this week has no such meal left. */
export async function activeWeek(deps: Deps, target?: ActionTarget): Promise<string> {
  const today = todayPrague(deps);
  const current = weekStartOf(today);
  const settings = await deps.repo.getSettings();
  if (settings.mealsPerEmail === null && !sendsWeekAhead(settings)) return current;
  const next = addDays(current, 7);
  if ((await deps.repo.getPlanByWeek(next))?.status !== 'sent') return current;
  const plan = await deps.repo.getPlanByWeek(current);
  const last = plan?.status === 'sent' ? itemsForTarget(currentSlots(plan), target ?? 'all').at(-1)?.date : undefined;
  const over = last === undefined || (target === 'all' ? last <= today : last < today);
  return over ? next : current;
}

/**
 * Takes the meal a requested recipe goes to out of `free`: the first one of its own category. A category that is
 * not planned at all falls back to the first main dish, then to any meal. Null = wait for a later week.
 */
export function takeMeal<T extends { category: RecipeTyp }>(recipe: Recipe, free: T[], planned: ReadonlySet<RecipeTyp>): T | null {
  let i = free.findIndex((m) => categoryAccepts(m.category, recipe.typ));
  if (i < 0 && ![...planned].some((c) => categoryAccepts(c, recipe.typ))) {
    i = Math.max(0, free.findIndex((m) => m.category === DEFAULT_CATEGORY));
  }
  return i < 0 ? null : (free.splice(i, 1)[0] ?? null);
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
