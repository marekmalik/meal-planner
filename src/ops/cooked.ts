import { weekStartOf } from '../core/week.js';
import type { NewPlanItem, RecipeTyp } from '../types.js';
import { audited } from './audit.js';
import { currentSlots, todayPrague } from './common.js';
import { newPlanItem } from './plan.js';
import { OpError, type Actor, type CookedCorrection, type Deps } from './types.js';

/** Rewrites (or clears, with slug null) the slot of a past cooking day to what was actually cooked. No email. */
export async function recordCookedMeal(
  deps: Deps,
  { date, slug, category, slot: slotNumber, actor }: {
    date: string;
    slug: string | null;
    category?: RecipeTyp;
    slot?: number;
    actor: Actor;
  },
): Promise<CookedCorrection> {
  const params = {
    date,
    slug,
    ...(category !== undefined ? { category } : {}),
    ...(slotNumber !== undefined ? { slot: slotNumber } : {}),
  };
  return audited(deps, actor, slug === null ? 'record_no_meal' : 'record_cooked_meal', params, async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new OpError('invalid', 'date must be YYYY-MM-DD');
    const today = todayPrague(deps);
    if (date > today) {
      throw new OpError('invalid', `${date} is in the future; use reroll_day or set_next_meals to change upcoming days`);
    }
    const ws = weekStartOf(date);
    const plan = await deps.repo.getPlanByWeek(ws);
    if (!plan || plan.status !== 'sent') throw new OpError('no_plan', `No sent plan for week ${ws}`);

    const slots = currentSlots(plan);
    const matching = slots.filter(
      (i) =>
        i.date === date &&
        (category === undefined || i.category === category) &&
        (slotNumber === undefined || i.slot === slotNumber),
    );
    const slot = matching[0];
    if (!slot) {
      const planned = slots.map((s) => {
        const several = slots.filter((o) => o.day === s.day).length > 1;
        return `${s.day} ${s.date}${several ? ` ${s.category}` : ''}`;
      });
      throw new OpError('not_found', `No planned meal on ${date}; planned: ${planned.join(', ') || 'none'}`);
    }
    if (matching.length > 1) {
      const meals = matching.map((s) => `${s.day}-${s.slot} ${s.category}`).join(', ');
      throw new OpError('invalid', `${date} has more meals: ${meals}; say which one`);
    }
    const previous = slot.recipeSlug !== null ? { slug: slot.recipeSlug, title: slot.recipeTitle ?? slot.recipeSlug } : null;

    let next: NewPlanItem;
    let now: CookedCorrection['now'];
    if (slug !== null) {
      const recipe = await deps.recipes.get(slug);
      if (!recipe) throw new OpError('not_found', `Unknown recipe ${slug}`);
      next = newPlanItem(slot, date, recipe);
      now = { slug: recipe.slug, title: recipe.title };
    } else {
      next = {
        day: slot.day, date, category: slot.category, slot: slot.slot,
        recipeSlug: null, recipeTitle: null, bilkovina: null, omacka: null, stav: null,
      };
      now = null;
    }

    if (slot.recipeSlug === slug) {
      return { date, day: slot.day, category: slot.category, weekStart: ws, previous, now, changed: false };
    }

    try {
      await deps.repo.replacePlanItem(slot.id, next);
    } catch (err) {
      if (err instanceof Error && err.message.includes('already_replaced')) {
        throw new OpError('conflict', 'This day was already changed');
      }
      throw err;
    }
    return { date, day: slot.day, category: slot.category, weekStart: ws, previous, now, changed: true };
  });
}
