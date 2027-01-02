import { addDays } from '../core/week.js';
import type { RotationResult } from '../core/rotation.js';
import type { Recipe, RecipeTyp, SlotKey } from '../types.js';
import { audited } from './audit.js';
import { categoryInput, chooseWeek } from './choose.js';
import { activeWeek, currentItems, itemKey, itemsForTarget, recipesBySlug, todayPrague } from './common.js';
import { sendPlanEmail } from './email.js';
import { getWeekPlan, newPlanItem } from './plan.js';
import { OpError, type Actor, type Deps, type WeekPlanView } from './types.js';

export async function rerollDay(
  deps: Deps,
  { day, category, weekStart, actor }: { day: SlotKey; category?: RecipeTyp; weekStart?: string; actor: Actor },
): Promise<WeekPlanView> {
  const params = { day, weekStart, ...(category !== undefined ? { category } : {}) };
  return audited(deps, actor, 'reroll_day', params, async () => {
    const today = todayPrague(deps);
    const ws = weekStart ?? (await activeWeek(deps, day));
    const plan = await deps.repo.getPlanByWeek(ws);
    if (!plan || plan.status !== 'sent') throw new OpError('no_plan', `No sent plan for week ${ws}`);
    const current = currentItems(plan);
    const covered = itemsForTarget(current, day).filter((i) => category === undefined || i.category === category);
    const item = covered[0];
    if (!item) throw new OpError('invalid', `${day} is not a cooking day in this plan`);
    if (covered.length > 1) {
      const meals = covered.map((i) => `${i.day}-${i.slot} ${i.category}`).join(', ');
      throw new OpError('invalid', `${day} has more meals: ${meals}; say which one`);
    }
    if (item.date < today) throw new OpError('invalid', `${day} has already passed`);

    const key = itemKey(item);
    const bySlug = await recipesBySlug(deps);
    const exclude: Partial<Record<SlotKey, string[]>> = {
      [key]: plan.items.flatMap((i) => (itemKey(i) === key && i.recipeSlug !== null ? [i.recipeSlug] : [])),
    };
    const keep: Partial<Record<SlotKey, Recipe>> = {};
    for (const other of current) {
      if (other.id === item.id || other.category !== item.category) continue;
      const r = bySlug.get(other.recipeSlug);
      if (r) keep[itemKey(other)] = r;
    }
    const settings = await deps.repo.getSettings();
    const history = await deps.repo.history(addDays(ws, -120));
    const input = categoryInput(settings, item.category, bySlug, {
      history, weekStart: ws, days: [key], keep, exclude, seed: deps.seed(),
    });
    let res: RotationResult;
    try {
      res = await chooseWeek(deps, input, bySlug, settings.householdNote);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('No recipe satisfies the rules')) {
        throw new OpError('invalid', `No other recipe is left for ${day}`);
      }
      throw err;
    }
    const picked = res.picks[key];
    if (!picked) throw new Error(`No recipe picked for ${day}`);
    try {
      await deps.repo.replacePlanItem(item.id, newPlanItem(item, item.date, picked));
    } catch (err) {
      if (err instanceof Error && err.message.includes('already_replaced')) {
        throw new OpError('conflict', 'This day was already changed');
      }
      throw err;
    }

    const reloaded = await deps.repo.getPlan(item.planId);
    if (!reloaded) throw new Error(`Plan ${item.planId} disappeared`);
    await sendPlanEmail(deps, reloaded, { isUpdate: true, changedKey: key });
    return getWeekPlan(deps, { weekStart: ws });
  });
}
