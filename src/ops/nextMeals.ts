import { addDays, sendsWeekAhead, weekStartOf } from '../core/week.js';
import type { Recipe } from '../types.js';
import { audited } from './audit.js';
import { currentItems, mealSlots, takeMeal, todayPrague } from './common.js';
import { sendPlanEmail } from './email.js';
import { newPlanItem } from './plan.js';
import { OpError, type Actor, type Deps, type NextMealsResult } from './types.js';

const MIN_LIMIT = 6;

export async function setNextMeals(
  deps: Deps,
  { slugs, actor }: { slugs: string[]; actor: Actor },
): Promise<NextMealsResult> {
  return audited(deps, actor, 'set_next_meals', { slugs }, async () => {
    const settings = await deps.repo.getSettings();
    const slots = mealSlots(settings);
    const limit = Math.max(MIN_LIMIT, slots.length);
    if (slugs.length > limit) throw new OpError('invalid', `At most ${limit} recipes`);
    const bySlug = new Map((await deps.recipes.list()).map((r) => [r.slug, r]));
    for (const slug of slugs) {
      if (!bySlug.has(slug)) throw new OpError('not_found', `Unknown recipe ${slug}`);
    }

    const today = todayPrague(deps);
    const thisWeek = weekStartOf(today);
    const planned = new Set(slots.map((m) => m.category));
    const applied: NextMealsResult['applied'] = [];
    let waiting = slugs;
    for (const week of settings.mealsPerEmail !== null || sendsWeekAhead(settings) ? [thisWeek, addDays(thisWeek, 7)] : [thisWeek]) {
      const plan = await deps.repo.getPlanByWeek(week);
      if (!plan || plan.status !== 'sent') continue;
      const open = currentItems(plan).filter((i) => i.date >= today);
      const free = [...open];
      const requested = new Map<string, Recipe>();
      const left: string[] = [];
      for (const slug of waiting) {
        const recipe = bySlug.get(slug)!;
        const item = takeMeal(recipe, free, planned);
        if (item) requested.set(item.id, recipe);
        else left.push(slug);
      }
      waiting = left;

      const changed = new Set<string>();
      for (const item of open) {
        const recipe = requested.get(item.id);
        if (!recipe) continue;
        applied.push({ day: item.day, date: item.date, category: item.category, slug: recipe.slug, title: recipe.title });
        if (item.recipeSlug === recipe.slug) continue;
        try {
          await deps.repo.replacePlanItem(item.id, newPlanItem(item, item.date, recipe));
        } catch (err) {
          if (err instanceof Error && err.message.includes('already_replaced')) {
            throw new OpError('conflict', 'This day was already changed');
          }
          throw err;
        }
        changed.add(item.planId);
      }

      for (const planId of changed) {
        const reloaded = await deps.repo.getPlan(planId);
        if (!reloaded) throw new Error(`Plan ${planId} disappeared`);
        await sendPlanEmail(deps, reloaded, { isUpdate: true });
      }
    }

    await deps.repo.updateSettings({ nextMeals: waiting });
    return {
      applied,
      queued: waiting.map((slug) => ({ slug, title: bySlug.get(slug)!.title })),
    };
  });
}
