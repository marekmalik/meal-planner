import {
  DEFAULT_CATEGORY, DEFAULT_WEEKDAY_MAX_MINUTES, WEEKEND, categoryAccepts,
  type Day, type HistoryEntry, type NovinkyMode, type Recipe, type RecipeTyp, type SlotKey,
} from '../types.js';
import { addDays, dateOfDay, dayOfKey, diffDays, sortKeys } from './week.js';

export interface RotationInput {
  candidates: Recipe[];                         // all recipes; filtered inside
  category?: RecipeTyp;                         // absent = main dish; the rules see one category at a time
  history: HistoryEntry[];                      // current items of sent plans, any age
  weekStart: string;
  days: SlotKey[];                              // meals to fill (excluding those in keep)
  keep?: Partial<Record<SlotKey, Recipe>>;      // meals that stay (reroll)
  exclude?: Partial<Record<SlotKey, string[]>>; // slugs forbidden for a meal (earlier picks)
  cooldownDays: number;
  seed: number;
  novinky?: NovinkyMode;                        // absent = 'sometimes'
  novinkyDays?: readonly Day[];                 // absent = weekend
  weekdayMaxMinutes?: number | null;            // absent = 45, null = no limit
  allowRepeats?: boolean;                       // with too few recipes repeat one within the week instead of failing
}

export interface RotationResult {
  picks: Partial<Record<SlotKey, Recipe>>;      // only meals from `days`
  relaxed: { day: SlotKey; cooldownUsed: number }[];
  log: string[];
}

export function eligible(r: Recipe, category: RecipeTyp = DEFAULT_CATEGORY): boolean {
  return (
    categoryAccepts(category, r.typ) &&
    (r.stav === 'overeno' || r.stav === 'novinka') &&
    // Only main dishes have to carry a protein and a sauce.
    (category !== DEFAULT_CATEGORY || (r.bilkovina !== null && r.omacka !== null))
  );
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WEEKDAYS: readonly Day[] = ['mon', 'tue', 'wed', 'thu', 'fri'];

/** Above this many meals of one category the variants are sampled, because listing every combination explodes. */
const MAX_LISTED_MEALS = 3;
/** The same limit for large recipe collections. */
const MAX_LISTED_COMBINATIONS = 1_000_000;

export interface WeekOption {
  picks: Partial<Record<SlotKey, Recipe>>;      // exactly the meals of input.days
  score: number;                                // sum of per-meal scores
  relaxed: { day: SlotKey; cooldownUsed: number }[];
}

interface Taken {
  slugs: Set<string>;
  bilkovina: Set<string>;
  omacka: Set<string>;
}

interface ScoreContext {
  history: HistoryEntry[];
  lastWeekBilkovina: Set<string>;
  lastWeekOmacka: Set<string>;
  /** Last dish before the week's first cooking day; only that day is scored against it. */
  previous: HistoryEntry | null;
  firstDay: SlotKey | undefined;
  weekdayMaxMinutes: number | null;
}

function emptyTaken(): Taken {
  return { slugs: new Set(), bilkovina: new Set(), omacka: new Set() };
}

function addTaken(taken: Taken, r: Recipe): void {
  taken.slugs.add(r.slug);
  if (r.bilkovina !== null) taken.bilkovina.add(r.bilkovina);
  if (r.omacka !== null) taken.omacka.add(r.omacka);
}

function hasRecentNovinka(history: HistoryEntry[], cookDate: string, days: number): boolean {
  return history.some((h) => {
    if (h.stav !== 'novinka') return false;
    const diff = diffDays(cookDate, h.date);
    return diff >= 0 && diff < days;
  });
}

function novinkaAllowedByMode(
  mode: NovinkyMode,
  roll: number,
  history: HistoryEntry[],
  cookDate: string,
): boolean {
  switch (mode) {
    case 'none':
      return false;
    case 'sometimes':
      return roll < 0.35 && !hasRecentNovinka(history, cookDate, 14);
    case 'often':
      return roll < 0.7 && !hasRecentNovinka(history, cookDate, 7);
  }
}

function baseFilter(
  candidates: Recipe[],
  category: RecipeTyp,
  novinkaAllowed: boolean,
  taken: Taken,
  excluded: Set<string>,
): Recipe[] {
  return candidates.filter(
    (r) =>
      eligible(r, category) &&
      (novinkaAllowed || r.stav !== 'novinka') &&
      !taken.slugs.has(r.slug) &&
      !excluded.has(r.slug) &&
      !taken.bilkovina.has(r.bilkovina!) &&
      !taken.omacka.has(r.omacka!),
  );
}

function cooldownLevels(cooldownDays: number): number[] {
  return [...new Set([cooldownDays, 7, 0].filter((v) => v <= cooldownDays))].sort((a, b) => b - a);
}

function cooldownPool(
  base: Recipe[],
  history: HistoryEntry[],
  cookDate: string,
  cooldownDays: number,
): { pool: Recipe[]; usedLevel: number } {
  let pool: Recipe[] = [];
  let usedLevel = cooldownDays;
  for (const c of cooldownLevels(cooldownDays)) {
    pool = base.filter(
      (r) =>
        !history.some((h) => {
          if (h.recipeSlug !== r.slug) return false;
          if (h.date > cookDate) return true;
          const diff = diffDays(cookDate, h.date);
          return diff >= 0 && diff < c;
        }),
    );
    usedLevel = c;
    if (pool.length > 0) break;
  }
  return { pool, usedLevel };
}

function scoreContext(input: RotationInput): ScoreContext {
  const { history, weekStart } = input;
  const lastWeekStart = addDays(weekStart, -7);
  const lastWeek = history.filter((h) => h.date >= lastWeekStart && h.date < weekStart);
  const lastWeekBilkovina = new Set(lastWeek.map((h) => h.bilkovina).filter((b) => b !== null));
  const lastWeekOmacka = new Set(lastWeek.map((h) => h.omacka).filter((o) => o !== null));

  const allDays = sortKeys([...input.days, ...(Object.keys(input.keep ?? {}) as SlotKey[])]);
  const firstDay = allDays[0];
  let previous: HistoryEntry | null = null;
  if (firstDay !== undefined) {
    const firstDate = dateOfDay(weekStart, firstDay);
    for (const h of history) {
      if (h.date < firstDate && (previous === null || h.date > previous.date)) previous = h;
    }
  }
  const weekdayMaxMinutes = input.weekdayMaxMinutes === undefined ? DEFAULT_WEEKDAY_MAX_MINUTES : input.weekdayMaxMinutes;
  return { history, lastWeekBilkovina, lastWeekOmacka, previous, firstDay, weekdayMaxMinutes };
}

function scoreRecipe(r: Recipe, day: SlotKey, cookDate: string, ctx: ScoreContext): number {
  let score = 0;
  if (ctx.lastWeekBilkovina.has(r.bilkovina!)) score -= 15;
  if (ctx.lastWeekOmacka.has(r.omacka!)) score -= 10;
  if (ctx.weekdayMaxMinutes !== null && WEEKDAYS.includes(dayOfKey(day)) && r.casMin !== null && r.casMin > ctx.weekdayMaxMinutes) {
    score -= 30;
  }
  if (day === ctx.firstDay && ctx.previous !== null) {
    if (ctx.previous.bilkovina !== null && ctx.previous.bilkovina === r.bilkovina) score -= 40;
    if (ctx.previous.omacka !== null && ctx.previous.omacka === r.omacka) score -= 25;
  }
  let latest: string | null = null;
  for (const h of ctx.history) {
    if (h.recipeSlug === r.slug && h.date <= cookDate && (latest === null || h.date > latest)) {
      latest = h.date;
    }
  }
  score += latest === null ? 60 : Math.min(60, diffDays(cookDate, latest));
  return score;
}

/** The entries that `cost` rates lowest. */
function cheapest(pool: Recipe[], cost: (r: Recipe) => number): Recipe[] {
  const min = Math.min(...pool.map(cost));
  return pool.filter((r) => cost(r) === min);
}

export function pickWeek(input: RotationInput): RotationResult {
  const { candidates, history, weekStart, cooldownDays } = input;
  const category = input.category ?? DEFAULT_CATEGORY;
  const novinkyDays = input.novinkyDays ?? WEEKEND;
  const rng = mulberry32(input.seed);
  const mode = input.novinky ?? 'sometimes';
  const picks: Partial<Record<SlotKey, Recipe>> = {};
  const relaxed: { day: SlotKey; cooldownUsed: number }[] = [];
  const log: string[] = [];

  const taken = emptyTaken();
  const used: Recipe[] = [];
  let takenNovinka = false;
  const take = (r: Recipe): void => {
    addTaken(taken, r);
    used.push(r);
    if (r.stav === 'novinka') takenNovinka = true;
  };
  const sameTraits = (r: Recipe): number =>
    used.reduce(
      (n, u) =>
        n + (r.bilkovina !== null && u.bilkovina === r.bilkovina ? 1 : 0) + (r.omacka !== null && u.omacka === r.omacka ? 1 : 0),
      0,
    );
  const timesUsed = (r: Recipe): number => used.filter((u) => u.slug === r.slug).length;
  for (const r of Object.values(input.keep ?? {})) {
    if (r) take(r);
  }

  const ctx = scoreContext(input);

  const days = sortKeys(input.days);
  const manyMeals = days.length + Object.keys(input.keep ?? {}).length > MAX_LISTED_MEALS;
  for (const day of days) {
    const cookDate = dateOfDay(weekStart, day);

    let novinkaAllowed = false;
    if (novinkyDays.includes(dayOfKey(day))) {
      // rng() is drawn for every such day so the random sequence stays stable.
      const roll = rng();
      novinkaAllowed = novinkaAllowedByMode(mode, roll, history, cookDate) && !takenNovinka;
    }

    const excluded = new Set(input.exclude?.[day] ?? []);
    const base = baseFilter(candidates, category, novinkaAllowed, taken, excluded);
    let { pool, usedLevel } = cooldownPool(base, history, cookDate, cooldownDays);
    if (pool.length === 0) {
      // Too few allowed dishes: drop the distinct protein/sauce rule rather than fail; slugs stay unique.
      const slugsOnly: Taken = { slugs: taken.slugs, bilkovina: new Set(), omacka: new Set() };
      const relaxedBase = baseFilter(candidates, category, novinkaAllowed, slugsOnly, excluded);
      ({ pool, usedLevel } = cooldownPool(relaxedBase, history, cookDate, cooldownDays));
      if (pool.length > 0 && manyMeals) pool = cheapest(pool, sameTraits);
      if (pool.length === 0 && input.allowRepeats && mode !== 'none' && !novinkaAllowed) {
        // Better a new recipe on an ordinary day than no meal.
        ({ pool, usedLevel } = cooldownPool(
          baseFilter(candidates, category, true, slugsOnly, excluded), history, cookDate, cooldownDays,
        ));
      }
      if (pool.length === 0 && input.allowRepeats) {
        // Every recipe is already in this week: repeat the one used least.
        ({ pool, usedLevel } = cooldownPool(
          baseFilter(candidates, category, mode !== 'none', emptyTaken(), excluded), history, cookDate, cooldownDays,
        ));
        if (pool.length > 0) pool = cheapest(pool, timesUsed);
      }
      if (pool.length === 0) {
        throw new Error(`No recipe satisfies the rules for ${day}`);
      }
      log.push(`hard rules relaxed for ${day}`);
    }
    if (usedLevel !== cooldownDays) {
      relaxed.push({ day, cooldownUsed: usedLevel });
      log.push(`cooldown relaxed to ${usedLevel} days for ${day}`);
    }

    const scored = pool.map((r) => ({ r, score: scoreRecipe(r, day, cookDate, ctx) }));
    scored.sort((a, b) => b.score - a.score || (a.r.slug < b.r.slug ? -1 : a.r.slug > b.r.slug ? 1 : 0));
    const top = scored.slice(0, Math.min(3, scored.length));
    const minTop = Math.min(...top.map((t) => t.score));
    const weights = top.map((t) => t.score - minTop + 1);
    const total = weights.reduce((a, b) => a + b, 0);
    let roll = rng() * total;
    let chosen = top[top.length - 1]!;
    for (let i = 0; i < top.length; i++) {
      roll -= weights[i]!;
      if (roll < 0) {
        chosen = top[i]!;
        break;
      }
    }
    log.push(`${day}: ${chosen.r.slug} (score ${chosen.score})`);
    picks[day] = chosen.r;
    take(chosen.r);
  }

  return { picks, relaxed, log };
}

/** Distinct weeks drawn by the rules with different seeds, best score first. */
function sampledOptions(input: RotationInput, limit: number): WeekOption[] {
  const ctx = scoreContext(input);
  const days = sortKeys(input.days);
  const found = new Map<string, WeekOption>();
  for (let i = 0; i < limit * 3 && found.size < limit; i++) {
    let result: RotationResult;
    try {
      result = pickWeek({ ...input, seed: input.seed + i * 7919 });
    } catch {
      return [];
    }
    const { picks, relaxed } = result;
    const score = days.reduce((sum, day) => sum + scoreRecipe(picks[day]!, day, dateOfDay(input.weekStart, day), ctx), 0);
    found.set(days.map((day) => picks[day]!.slug).join('|'), { picks, score, relaxed });
  }
  return [...found]
    .sort(([ka, a], [kb, b]) => b.score - a.score || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([, option]) => option);
}

export function weekOptions(input: RotationInput, limit: number): WeekOption[] {
  const { candidates, history, weekStart, cooldownDays } = input;
  const days = sortKeys(input.days);
  if (days.length > MAX_LISTED_MEALS) return sampledOptions(input, Math.max(1, limit));
  const category = input.category ?? DEFAULT_CATEGORY;
  const novinkyDays = input.novinkyDays ?? WEEKEND;
  const rng = mulberry32(input.seed);
  const mode = input.novinky ?? 'sometimes';

  const keepTaken = emptyTaken();
  let keepHasNovinka = false;
  for (const r of Object.values(input.keep ?? {})) {
    if (!r) continue;
    addTaken(keepTaken, r);
    if (r.stav === 'novinka') keepHasNovinka = true;
  }

  const ctx = scoreContext(input);

  const perDay: { day: SlotKey; scored: { r: Recipe; score: number }[] }[] = [];
  const relaxed: { day: SlotKey; cooldownUsed: number }[] = [];
  for (const day of days) {
    const cookDate = dateOfDay(weekStart, day);
    let novinkaAllowed = false;
    if (novinkyDays.includes(dayOfKey(day))) {
      const roll = rng();
      novinkaAllowed = novinkaAllowedByMode(mode, roll, history, cookDate) && !keepHasNovinka;
    }
    const excluded = new Set(input.exclude?.[day] ?? []);
    const base = baseFilter(candidates, category, novinkaAllowed, keepTaken, excluded);
    const { pool, usedLevel } = cooldownPool(base, history, cookDate, cooldownDays);
    if (pool.length === 0) return [];
    if (usedLevel !== cooldownDays) relaxed.push({ day, cooldownUsed: usedLevel });
    perDay.push({ day, scored: pool.map((r) => ({ r, score: scoreRecipe(r, day, cookDate, ctx) })) });
  }

  if (perDay.reduce((n, d) => n * d.scored.length, 1) > MAX_LISTED_COMBINATIONS) return sampledOptions(input, Math.max(1, limit));

  const options: { option: WeekOption; key: string }[] = [];
  const chosen: { r: Recipe; score: number }[] = [];
  const walk = (i: number): void => {
    if (i === perDay.length) {
      const picks: Partial<Record<SlotKey, Recipe>> = {};
      let score = 0;
      perDay.forEach((d, j) => {
        picks[d.day] = chosen[j]!.r;
        score += chosen[j]!.score;
      });
      options.push({
        option: { picks, score, relaxed: relaxed.map((x) => ({ ...x })) },
        key: chosen.map((c) => c.r.slug).join('|'),
      });
      return;
    }
    for (const s of perDay[i]!.scored) {
      const r = s.r;
      const conflict = chosen.some(
        (c) =>
          c.r.slug === r.slug ||
          (r.bilkovina !== null && c.r.bilkovina === r.bilkovina) ||
          (r.omacka !== null && c.r.omacka === r.omacka) ||
          (c.r.stav === 'novinka' && r.stav === 'novinka'),
      );
      if (conflict) continue;
      chosen.push(s);
      walk(i + 1);
      chosen.pop();
    }
  };
  walk(0);

  options.sort((a, b) => b.option.score - a.option.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return options.slice(0, Math.max(1, limit)).map((o) => o.option);
}
