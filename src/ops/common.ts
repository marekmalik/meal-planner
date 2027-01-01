import { addDays, dateOfDay, pragueParts, sortDays, weekStartOf } from '../core/week.js';
import { rotationReady } from '../recipes/schema.js';
import { DAYS, type Plan, type PlanItem, type Recipe, type Settings } from '../types.js';
import type { Deps } from './types.js';

/** Recipes the weekly plan may pick: complete for rotation and with an allowed protein. */
export function plannable(r: Recipe, settings: Pick<Settings, 'allowedBilkovina'>): boolean {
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
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day));
}

/** Current slots that hold a recipe; cleared days are left out. */
export function currentItems(plan: Plan): CookedItem[] {
  return currentSlots(plan).filter((i): i is CookedItem => i.recipeSlug !== null && i.recipeTitle !== null);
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
