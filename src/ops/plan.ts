import { isBeingSent, nextBatch, plannedDays, type EmailBatch } from '../core/batch.js';
import type { RotationResult } from '../core/rotation.js';
import { addDays, dateOfDay, joinCs, sortDays } from '../core/week.js';
import {
  CATEGORY_CS, DEFAULT_CATEGORY, RECIPE_TYP,
  type Day, type HistoryEntry, type NewPlanItem, type Plan, type Recipe, type RecipeTyp, type Settings, type SlotKey,
} from '../types.js';
import { alert } from './alerts.js';
import { categoryInput, chooseWeek } from './choose.js';
import {
  activeWeek, currentItems, currentSlots, mealSlots, itemKey, nextTargetWeek, recipesBySlug, takeMeal, todayPrague, upcomingPlans, usable, type MealSlot,
} from './common.js';
import { sendPlanEmail } from './email.js';
import type { Deps, DraftItem, PlanPreview, TickOutcome, WeekPlanView } from './types.js';

const MAX_PREVIEW_WEEKS = 12;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function newPlanItem(meal: Pick<MealSlot, 'day' | 'slot' | 'category'>, date: string, r: Recipe): NewPlanItem {
  return {
    day: meal.day,
    date,
    category: meal.category,
    slot: meal.slot,
    recipeSlug: r.slug,
    recipeTitle: r.title,
    bilkovina: r.bilkovina,
    omacka: r.omacka,
    stav: r.stav,
  };
}

function emptyPlanItem({ day, slot, category }: MealSlot, date: string): NewPlanItem {
  return { day, date, category, slot, recipeSlug: null, recipeTitle: null, bilkovina: null, omacka: null, stav: null };
}

/** Gives the queued requests to the meals of a week in order; unknown slugs are dropped. */
export function applyQueue(
  queue: string[],
  slots: MealSlot[],
  bySlug: Map<string, Recipe>,
  /** Categories planned in the whole week; a request for one of them waits when this email has no such meal. */
  planned: ReadonlySet<RecipeTyp> = new Set(slots.map((s) => s.category)),
): { keep: Partial<Record<SlotKey, Recipe>>; rest: string[]; log: string[] } {
  const free = [...slots];
  const keep: Partial<Record<SlotKey, Recipe>> = {};
  const rest: string[] = [];
  const log: string[] = [];
  for (const slug of queue) {
    if (free.length === 0) {
      rest.push(slug);
      continue;
    }
    const recipe = bySlug.get(slug);
    if (!recipe) {
      log.push(`queued recipe ${slug} not found, skipped`);
      continue;
    }
    const meal = takeMeal(recipe, free, planned);
    if (meal) keep[meal.key] = recipe;
    else rest.push(slug);
  }
  return { keep, rest, log };
}

interface WeekDraft {
  items: DraftItem[];
  relaxed: RotationResult['relaxed'];
  log: string[];
  /** Requests left for later weeks. */
  rest: string[];
  /** Categories left out because they have no usable recipe. */
  skipped: RecipeTyp[];
  /** Meals left without a dish. */
  unfilled: MealSlot[];
}

/** Fills the meals of a week, or only those on `days`: requests first, then each category by its own rules. */
async function planWeek(
  deps: Deps,
  { settings, candidates, history, weekStart, queue, seed, days, plans = [] }: {
    settings: Settings;
    candidates: Recipe[];
    history: HistoryEntry[];
    weekStart: string;
    queue: string[];
    seed: number;
    days?: readonly Day[];
    /** Parts of the week that are already out; their dishes count as picked, so the week stays varied. */
    plans?: Plan[];
  },
): Promise<WeekDraft> {
  const bySlug = new Map(candidates.map((r) => [r.slug, r]));
  const week = mealSlots(settings);
  const slots = days ? week.filter((s) => days.includes(s.day)) : week;
  const queued = applyQueue(queue, slots, bySlug, new Set(week.map((s) => s.category)));
  const earlier = plans.filter((p) => p.status === 'sent').flatMap(currentItems);
  const categories = RECIPE_TYP.filter((c) => slots.some((s) => s.category === c));
  const skipped: RecipeTyp[] = [];

  const results = await Promise.all(
    categories.map(async (category): Promise<RotationResult> => {
      const own = slots.filter((s) => s.category === category);
      const open = own.filter((s) => !queued.keep[s.key]).map((s) => s.key);
      if (open.length === 0) return { picks: {}, relaxed: [], log: [] };
      const keep: Partial<Record<SlotKey, Recipe>> = {};
      for (const item of earlier) {
        const recipe = bySlug.get(item.recipeSlug);
        if (recipe && item.category === category) keep[itemKey(item)] = recipe;
      }
      for (const { key } of own) {
        const recipe = queued.keep[key];
        if (recipe) keep[key] = recipe;
      }
      const input = categoryInput(settings, category, bySlug, { history, weekStart, days: open, keep, seed, allowRepeats: true });
      if (categories.length > 1 && !input.candidates.some((r) => usable(r, settings, category))) {
        skipped.push(category);
        return { picks: {}, relaxed: [], log: [`no usable recipe for ${category}, its meals are left out`] };
      }
      return chooseWeek(deps, input, bySlug, settings.householdNote);
    }),
  );

  const picks: Partial<Record<SlotKey, Recipe>> = Object.assign({}, queued.keep, ...results.map((r) => r.picks));
  const items = slots.flatMap(({ key, day, slot, category }): DraftItem[] => {
    const recipe = picks[key];
    return recipe ? [{ day, date: dateOfDay(weekStart, day), category, slot, recipe }] : [];
  });
  if (items.length === 0) throw new Error('No recipe satisfies the rules for this week');
  return {
    items,
    relaxed: results.flatMap((r) => r.relaxed),
    log: [...queued.log, ...results.flatMap((r) => r.log)],
    rest: queued.rest,
    skipped,
    unfilled: slots.filter((s) => !picks[s.key]),
  };
}

export async function previewPlan(
  deps: Deps,
  { weekStart, weeks = 1 }: { weekStart?: string; weeks?: number },
): Promise<PlanPreview[]> {
  const settings = await deps.repo.getSettings();
  const start = weekStart ?? (await nextTargetWeek(deps, settings));
  const candidates = await deps.recipes.list();
  const history: HistoryEntry[] = [...(await deps.repo.history(addDays(start, -120)))];
  const out: PlanPreview[] = [];
  const count = Math.min(weeks, MAX_PREVIEW_WEEKS);
  const baseSeed = deps.seed();
  let queue = [...settings.nextMeals];
  // A few meals at a time: the first week may already be planned in part.
  const plans = settings.mealsPerEmail !== null && weekStart === undefined ? await upcomingPlans(deps) : [];
  const open = plans.length > 0 ? nextBatch({ ...settings, mealsPerEmail: null }, todayPrague(deps), plans) : null;
  for (let i = 0; i < count; i++) {
    const wk = addDays(start, 7 * i);
    // Later weeks are a forecast anyway; asking the AI only for the first keeps the free daily quota.
    const { items, relaxed, log, rest } = await planWeek(i === 0 ? deps : { ...deps, mealChooser: undefined }, {
      settings, candidates, history, weekStart: wk, queue, seed: baseSeed + i,
      ...(open?.weekStart === wk ? { days: open.days, plans: plans.filter((p) => p.weekStart === wk) } : {}),
    });
    queue = rest;
    for (const { day, date, category, recipe } of items) {
      history.push({
        date,
        day,
        category,
        recipeSlug: recipe.slug,
        bilkovina: recipe.bilkovina,
        omacka: recipe.omacka,
        stav: recipe.stav,
      });
    }
    out.push({ weekStart: wk, items, relaxed, log });
  }
  return out;
}

export async function getWeekPlan(deps: Deps, { weekStart }: { weekStart?: string }): Promise<WeekPlanView> {
  const ws = weekStart ?? (await activeWeek(deps));
  const plan = await deps.repo.getPlanByWeek(ws);
  if (!plan) return { weekStart: ws, plan: null, current: [], empty: [] };
  const bySlug = await recipesBySlug(deps);
  return {
    weekStart: ws,
    plan,
    current: currentItems(plan).map((item) => ({ item, recipe: bySlug.get(item.recipeSlug) ?? null })),
    empty: currentSlots(plan)
      .filter((i) => i.recipeSlug === null)
      .map((i) => ({
        day: i.day,
        date: i.date,
        ...(i.category === DEFAULT_CATEGORY && i.slot === 1 ? {} : { category: i.category, slot: i.slot }),
      })),
  };
}

/** Sends the plan of a week, or only of the days in `batch`. */
export async function sendWeek(
  deps: Deps,
  weekStart: string,
  opts: { force: boolean; batch?: EmailBatch },
): Promise<TickOutcome> {
  const parts = (await deps.repo.getPlansByWeek(weekStart)).filter((p) => p.part && p.status === 'sent');
  let days = opts.batch?.days;
  if (!days && parts.length > 0) {
    // The week began a few meals at a time, so the weekly email gets only the rest of it.
    const planned = plannedDays(parts);
    days = sortDays((await deps.repo.getSettings()).cookDays).filter((d) => !planned.has(d));
    if (days.length === 0) return { kind: 'already_sent', weekStart };
  }
  const { plan, claimed } = await deps.repo.claimPlan(weekStart, opts.batch?.part);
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
    const others = (await deps.repo.getPlansByWeek(weekStart)).filter((p) => p.id !== plan.id);
    // Parts of a week are claimed separately, so another run may have taken the same days since they were read.
    const taken = plannedDays(others);
    if (others.some((p) => isBeingSent(p, deps.now())) || (days ?? settings.cookDays).some((d) => taken.has(d))) {
      await deps.repo.setPlanStatus(plan.id, 'failed'); // a failed plan can be claimed again by the next run
      return { kind: 'busy', weekStart };
    }
    const history = await deps.repo.history(addDays(weekStart, -120));
    const earlier = opts.batch ? others : parts;
    const { items, log, rest, skipped, unfilled } = await planWeek(deps, {
      settings, candidates, history, weekStart, queue: settings.nextMeals, seed: deps.seed(), days, plans: earlier,
    });
    for (const line of log.filter((l) => l.startsWith('queued recipe '))) console.warn(line);
    await deps.repo.addPlanItems(plan.id, [
      ...items.map((i) => newPlanItem(i, i.date, i.recipe)),
      // An empty meal marks its day as planned, otherwise the next email would try the day again.
      ...(opts.batch ? unfilled : []).map((m) => emptyPlanItem(m, dateOfDay(weekStart, m.day))),
    ]);
    if (rest.length !== settings.nextMeals.length) await deps.repo.updateSettings({ nextMeals: rest });
    const reloaded = await deps.repo.getPlan(plan.id);
    if (!reloaded) throw new Error(`Plan ${plan.id} disappeared`);
    const messageId = await sendPlanEmail(deps, reloaded, { isUpdate: false });
    await deps.repo.setPlanStatus(plan.id, 'sent', messageId);
    if (skipped.length > 0) {
      await alert(
        deps,
        'jídelníček bez některých jídel',
        `V receptech není nic použitelného pro: ${joinCs(skipped.map((c) => CATEGORY_CS[c]))}. E-mail odešel bez těchto jídel.`,
      );
    }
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
