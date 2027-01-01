import { weekStartOf } from '../core/week.js';
import { audited } from './audit.js';
import { currentItems, todayPrague } from './common.js';
import { sendPlanEmail } from './email.js';
import { newPlanItem } from './plan.js';
import { OpError, type Actor, type Deps, type NextMealsResult } from './types.js';

const MAX_NEXT_MEALS = 6;

export async function setNextMeals(
  deps: Deps,
  { slugs, actor }: { slugs: string[]; actor: Actor },
): Promise<NextMealsResult> {
  return audited(deps, actor, 'set_next_meals', { slugs }, async () => {
    if (slugs.length > MAX_NEXT_MEALS) throw new OpError('invalid', `At most ${MAX_NEXT_MEALS} recipes`);
    const bySlug = new Map((await deps.recipes.list()).map((r) => [r.slug, r]));
    for (const slug of slugs) {
      if (!bySlug.has(slug)) throw new OpError('not_found', `Unknown recipe ${slug}`);
    }

    const today = todayPrague(deps);
    const plan = await deps.repo.getPlanByWeek(weekStartOf(today));
    const open = plan && plan.status === 'sent' ? currentItems(plan).filter((i) => i.date >= today) : [];

    const applied: NextMealsResult['applied'] = [];
    let changed = false;
    let next = 0;
    for (const item of open) {
      if (next >= slugs.length) break;
      const recipe = bySlug.get(slugs[next++]!)!;
      applied.push({ day: item.day, date: item.date, slug: recipe.slug, title: recipe.title });
      if (item.recipeSlug === recipe.slug) continue;
      try {
        await deps.repo.replacePlanItem(item.id, newPlanItem(item.day, item.date, recipe));
      } catch (err) {
        if (err instanceof Error && err.message.includes('already_replaced')) {
          throw new OpError('conflict', 'This day was already changed');
        }
        throw err;
      }
      changed = true;
    }

    if (changed && plan) {
      const reloaded = await deps.repo.getPlan(plan.id);
      if (!reloaded) throw new Error(`Plan ${plan.id} disappeared`);
      await sendPlanEmail(deps, reloaded, { isUpdate: true });
    }

    const rest = slugs.slice(next);
    await deps.repo.updateSettings({ nextMeals: rest });
    return {
      applied,
      queued: rest.map((slug) => ({ slug, title: bySlug.get(slug)!.title })),
    };
  });
}
