import { addDays, weekStartOf } from '../core/week.js';
import { todayPrague } from './common.js';
import { OpError, type Deps, type HistoryWeek } from './types.js';

export async function getHistory(deps: Deps, { weeks }: { weeks: number }): Promise<HistoryWeek[]> {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 52) throw new OpError('invalid', 'weeks must be an integer 1–52');
  const since = addDays(weekStartOf(todayPrague(deps)), -7 * (weeks - 1));
  const plans = await deps.repo.listPlans(since);
  return plans.map((p) => ({
    weekStart: p.weekStart,
    status: p.status,
    items: p.items.map((i) => ({
      day: i.day,
      date: i.date,
      category: i.category,
      slot: i.slot,
      recipeSlug: i.recipeSlug,
      recipeTitle: i.recipeTitle,
      replaced: i.replacedBy !== null,
    })),
  }));
}
