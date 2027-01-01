import { addDays, weekStartOf } from '../core/week.js';
import type { Day, Recipe } from '../types.js';
import { audited } from './audit.js';
import { chooseWeek } from './choose.js';
import { currentItems, plannable, todayPrague } from './common.js';
import { sendPlanEmail } from './email.js';
import { getWeekPlan, newPlanItem } from './plan.js';
import { OpError, type Actor, type Deps, type WeekPlanView } from './types.js';

export async function rerollDay(
  deps: Deps,
  { day, weekStart, actor }: { day: Day; weekStart?: string; actor: Actor },
): Promise<WeekPlanView> {
  return audited(deps, actor, 'reroll_day', { day, weekStart }, async () => {
    const today = todayPrague(deps);
    const ws = weekStart ?? weekStartOf(today);
    const plan = await deps.repo.getPlanByWeek(ws);
    if (!plan || plan.status !== 'sent') throw new OpError('no_plan', `No sent plan for week ${ws}`);
    const current = currentItems(plan);
    const item = current.find((i) => i.day === day);
    if (!item) throw new OpError('invalid', `${day} is not a cooking day in this plan`);
    if (item.date < today) throw new OpError('invalid', `${day} has already passed`);

    const candidates = await deps.recipes.list();
    const bySlug = new Map(candidates.map((r) => [r.slug, r]));
    const exclude: Partial<Record<Day, string[]>> = {
      [day]: plan.items.flatMap((i) => (i.day === day && i.recipeSlug !== null ? [i.recipeSlug] : [])),
    };
    const keep: Partial<Record<Day, Recipe>> = {};
    for (const other of current) {
      if (other.day === day) continue;
      const r = bySlug.get(other.recipeSlug);
      if (r) keep[other.day] = r;
    }
    const settings = await deps.repo.getSettings();
    const history = await deps.repo.history(addDays(ws, -120));
    const res = await chooseWeek(
      deps,
      {
        candidates: candidates.filter((r) => plannable(r, settings)),
        history,
        weekStart: ws,
        days: [day],
        keep,
        exclude,
        cooldownDays: settings.cooldownDays,
        novinky: settings.novinky,
        seed: deps.seed(),
      },
      bySlug,
    );
    const picked = res.picks[day];
    if (!picked) throw new Error(`No recipe picked for ${day}`);
    try {
      await deps.repo.replacePlanItem(item.id, newPlanItem(day, item.date, picked));
    } catch (err) {
      if (err instanceof Error && err.message.includes('already_replaced')) {
        throw new OpError('conflict', 'This day was already changed');
      }
      throw err;
    }

    const reloaded = await deps.repo.getPlan(plan.id);
    if (!reloaded) throw new Error(`Plan ${plan.id} disappeared`);
    await sendPlanEmail(deps, reloaded, { isUpdate: true, changedDay: day });
    return getWeekPlan(deps, { weekStart: ws });
  });
}
