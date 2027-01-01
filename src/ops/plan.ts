import type { RotationResult } from '../core/rotation.js';
import { addDays, dateOfDay, sortDays, weekStartOf } from '../core/week.js';
import type { Day, HistoryEntry, NewPlanItem, Recipe } from '../types.js';
import { alert } from './alerts.js';
import { chooseWeek } from './choose.js';
import { currentItems, currentSlots, plannable, recipesBySlug, targetWeekStart, todayPrague } from './common.js';
import { sendPlanEmail } from './email.js';
import type { Deps, DraftItem, PlanPreview, TickOutcome, WeekPlanView } from './types.js';

const MAX_PREVIEW_WEEKS = 12;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function newPlanItem(day: NewPlanItem['day'], date: string, r: Recipe): NewPlanItem {
  return {
    day,
    date,
    recipeSlug: r.slug,
    recipeTitle: r.title,
    bilkovina: r.bilkovina,
    omacka: r.omacka,
    stav: r.stav,
  };
}

/** Fills the cook days in order from the head of the queued requests; unknown slugs are dropped. */
export function applyQueue(
  queue: string[],
  days: Day[],
  bySlug: Map<string, Recipe>,
): { keep: Partial<Record<Day, Recipe>>; rest: string[]; log: string[] } {
  const rest = [...queue];
  const keep: Partial<Record<Day, Recipe>> = {};
  const log: string[] = [];
  for (const day of sortDays(days)) {
    while (rest.length > 0) {
      const slug = rest.shift()!;
      const recipe = bySlug.get(slug);
      if (recipe) {
        keep[day] = recipe;
        break;
      }
      log.push(`queued recipe ${slug} not found, skipped`);
    }
  }
  return { keep, rest, log };
}

export async function previewPlan(
  deps: Deps,
  { weekStart, weeks = 1 }: { weekStart?: string; weeks?: number },
): Promise<PlanPreview[]> {
  const settings = await deps.repo.getSettings();
  const start =
    weekStart ?? targetWeekStart(deps, settings, await deps.repo.getPlanByWeek(weekStartOf(todayPrague(deps))));
  const candidates = await deps.recipes.list();
  const bySlug = new Map(candidates.map((r) => [r.slug, r]));
  const history: HistoryEntry[] = [...(await deps.repo.history(addDays(start, -120)))];
  const out: PlanPreview[] = [];
  const count = Math.min(weeks, MAX_PREVIEW_WEEKS);
  const baseSeed = deps.seed();
  const allowed = candidates.filter((r) => plannable(r, settings));
  let queue = [...settings.nextMeals];
  for (let i = 0; i < count; i++) {
    const wk = addDays(start, 7 * i);
    const queued = applyQueue(queue, settings.cookDays, bySlug);
    queue = queued.rest;
    const open = settings.cookDays.filter((d) => !queued.keep[d]);
    // Later weeks are a forecast anyway; asking the AI only for the first keeps the free daily quota.
    const res: RotationResult =
      open.length === 0
        ? { picks: {}, relaxed: [], log: [] }
        : await chooseWeek(
            i === 0 ? deps : { ...deps, mealChooser: undefined },
            {
              candidates: allowed,
              history,
              weekStart: wk,
              days: open,
              keep: queued.keep,
              cooldownDays: settings.cooldownDays,
              novinky: settings.novinky,
              seed: baseSeed + i,
            },
            bySlug,
          );
    const items: DraftItem[] = [];
    for (const day of settings.cookDays) {
      const recipe = queued.keep[day] ?? res.picks[day];
      if (!recipe) continue;
      const date = dateOfDay(wk, day);
      items.push({ day, date, recipe });
      history.push({
        date,
        day,
        recipeSlug: recipe.slug,
        bilkovina: recipe.bilkovina,
        omacka: recipe.omacka,
        stav: recipe.stav,
      });
    }
    out.push({ weekStart: wk, items, relaxed: res.relaxed, log: [...queued.log, ...res.log] });
  }
  return out;
}

export async function getWeekPlan(deps: Deps, { weekStart }: { weekStart?: string }): Promise<WeekPlanView> {
  const ws = weekStart ?? weekStartOf(todayPrague(deps));
  const plan = await deps.repo.getPlanByWeek(ws);
  if (!plan) return { weekStart: ws, plan: null, current: [], empty: [] };
  const bySlug = await recipesBySlug(deps);
  return {
    weekStart: ws,
    plan,
    current: currentItems(plan).map((item) => ({ item, recipe: bySlug.get(item.recipeSlug) ?? null })),
    empty: currentSlots(plan)
      .filter((i) => i.recipeSlug === null)
      .map((i) => ({ day: i.day, date: i.date })),
  };
}

export async function sendWeek(deps: Deps, weekStart: string, opts: { force: boolean }): Promise<TickOutcome> {
  const { plan, claimed } = await deps.repo.claimPlan(weekStart);
  if (!claimed) {
    if (plan.status === 'sent' && opts.force) {
      // Resend keeps the original emailMessageId so later updates thread under the first email.
      await sendPlanEmail(deps, plan, { isUpdate: true });
      return { kind: 'sent', weekStart, planId: plan.id };
    }
    if (plan.status === 'sent') return { kind: 'already_sent', weekStart };
    if (plan.status === 'skipped') return { kind: 'skipped', weekStart, reason: 'plan was skipped' };
    return { kind: 'busy', weekStart };
  }
  try {
    const candidates = await deps.recipes.list();
    const settings = await deps.repo.getSettings();
    const history = await deps.repo.history(addDays(weekStart, -120));
    const bySlug = new Map(candidates.map((r) => [r.slug, r]));
    const queued = applyQueue(settings.nextMeals, settings.cookDays, bySlug);
    for (const line of queued.log) console.warn(line);
    const open = settings.cookDays.filter((d) => !queued.keep[d]);
    const res: RotationResult =
      open.length === 0
        ? { picks: {}, relaxed: [], log: [] }
        : await chooseWeek(
            deps,
            {
              candidates: candidates.filter((r) => plannable(r, settings)),
              history,
              weekStart,
              days: open,
              keep: queued.keep,
              cooldownDays: settings.cooldownDays,
              novinky: settings.novinky,
              seed: deps.seed(),
            },
            bySlug,
          );
    const items: NewPlanItem[] = [];
    for (const day of sortDays(settings.cookDays)) {
      const r = queued.keep[day] ?? res.picks[day];
      if (r) items.push(newPlanItem(day, dateOfDay(weekStart, day), r));
    }
    await deps.repo.addPlanItems(plan.id, items);
    const rest = queued.rest;
    if (rest.length !== settings.nextMeals.length) await deps.repo.updateSettings({ nextMeals: rest });
    const reloaded = await deps.repo.getPlan(plan.id);
    if (!reloaded) throw new Error(`Plan ${plan.id} disappeared`);
    const messageId = await sendPlanEmail(deps, reloaded, { isUpdate: false });
    await deps.repo.setPlanStatus(plan.id, 'sent', messageId);
    return { kind: 'sent', weekStart, planId: plan.id };
  } catch (err) {
    const message = errorMessage(err);
    try {
      await deps.repo.setPlanStatus(plan.id, 'failed');
    } catch (e) {
      console.error('setPlanStatus failed:', errorMessage(e));
    }
    await alert(deps, 'odeslání jídelníčku', message);
    return { kind: 'failed', error: message };
  }
}
