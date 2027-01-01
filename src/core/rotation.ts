import { WEEKEND, type Day, type HistoryEntry, type NovinkyMode, type Recipe } from '../types.js';
import { addDays, dateOfDay, diffDays, sortDays } from './week.js';

export interface RotationInput {
  candidates: Recipe[];                     // all recipes; filtered inside
  history: HistoryEntry[];                  // current items of sent plans, any age
  weekStart: string;
  days: Day[];                              // days to fill (excluding days in keep)
  keep?: Partial<Record<Day, Recipe>>;      // days that stay (reroll)
  exclude?: Partial<Record<Day, string[]>>; // slugs forbidden for a day (earlier picks)
  cooldownDays: number;
  seed: number;
  novinky?: NovinkyMode;                    // absent = 'sometimes'
}

export interface RotationResult {
  picks: Partial<Record<Day, Recipe>>;      // only days from `days`
  relaxed: { day: Day; cooldownUsed: number }[];
  log: string[];
}

export function eligible(r: Recipe): boolean {
  return (
    r.typ === 'hlavni-jidlo' &&
    (r.stav === 'overeno' || r.stav === 'novinka') &&
    r.bilkovina !== null &&
    r.omacka !== null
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

export interface WeekOption {
  picks: Partial<Record<Day, Recipe>>;      // exactly the days of input.days
  score: number;                            // sum of per-day scores
  relaxed: { day: Day; cooldownUsed: number }[];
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
  firstDay: Day | undefined;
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
  novinkaAllowed: boolean,
  taken: Taken,
  excluded: Set<string>,
): Recipe[] {
  return candidates.filter(
    (r) =>
      eligible(r) &&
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

  const allDays = sortDays([...new Set([...input.days, ...(Object.keys(input.keep ?? {}) as Day[])])]);
  const firstDay = allDays[0];
  let previous: HistoryEntry | null = null;
  if (firstDay !== undefined) {
    const firstDate = dateOfDay(weekStart, firstDay);
    for (const h of history) {
      if (h.date < firstDate && (previous === null || h.date > previous.date)) previous = h;
    }
  }
  return { history, lastWeekBilkovina, lastWeekOmacka, previous, firstDay };
}

function scoreRecipe(r: Recipe, day: Day, cookDate: string, ctx: ScoreContext): number {
  let score = 0;
  if (ctx.lastWeekBilkovina.has(r.bilkovina!)) score -= 15;
  if (ctx.lastWeekOmacka.has(r.omacka!)) score -= 10;
  if (WEEKDAYS.includes(day) && r.casMin !== null && r.casMin > 45) score -= 30;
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

export function pickWeek(input: RotationInput): RotationResult {
  const { candidates, history, weekStart, cooldownDays } = input;
  const rng = mulberry32(input.seed);
  const mode = input.novinky ?? 'sometimes';
  const picks: Partial<Record<Day, Recipe>> = {};
  const relaxed: { day: Day; cooldownUsed: number }[] = [];
  const log: string[] = [];

  const taken = emptyTaken();
  let takenNovinka = false;
  const take = (r: Recipe): void => {
    addTaken(taken, r);
    if (r.stav === 'novinka') takenNovinka = true;
  };
  for (const r of Object.values(input.keep ?? {})) {
    if (r) take(r);
  }

  const ctx = scoreContext(input);

  for (const day of sortDays(input.days)) {
    const cookDate = dateOfDay(weekStart, day);

    let novinkaAllowed = false;
    if (WEEKEND.includes(day)) {
      // rng() is drawn for every weekend day so the random sequence stays stable.
      const roll = rng();
      novinkaAllowed = novinkaAllowedByMode(mode, roll, history, cookDate) && !takenNovinka;
    }

    const excluded = new Set(input.exclude?.[day] ?? []);
    const base = baseFilter(candidates, novinkaAllowed, taken, excluded);
    let { pool, usedLevel } = cooldownPool(base, history, cookDate, cooldownDays);
    if (pool.length === 0) {
      // Too few allowed dishes: drop the distinct protein/sauce rule rather than fail; slugs stay unique.
      const slugsOnly: Taken = { slugs: taken.slugs, bilkovina: new Set(), omacka: new Set() };
      const relaxedBase = baseFilter(candidates, novinkaAllowed, slugsOnly, excluded);
      ({ pool, usedLevel } = cooldownPool(relaxedBase, history, cookDate, cooldownDays));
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

export function weekOptions(input: RotationInput, limit: number): WeekOption[] {
  const { candidates, history, weekStart, cooldownDays } = input;
  const rng = mulberry32(input.seed);
  const mode = input.novinky ?? 'sometimes';
  const days = sortDays(input.days);

  const keepTaken = emptyTaken();
  let keepHasNovinka = false;
  for (const r of Object.values(input.keep ?? {})) {
    if (!r) continue;
    addTaken(keepTaken, r);
    if (r.stav === 'novinka') keepHasNovinka = true;
  }

  const ctx = scoreContext(input);

  const perDay: { day: Day; scored: { r: Recipe; score: number }[] }[] = [];
  const relaxed: { day: Day; cooldownUsed: number }[] = [];
  for (const day of days) {
    const cookDate = dateOfDay(weekStart, day);
    let novinkaAllowed = false;
    if (WEEKEND.includes(day)) {
      const roll = rng();
      novinkaAllowed = novinkaAllowedByMode(mode, roll, history, cookDate) && !keepHasNovinka;
    }
    const excluded = new Set(input.exclude?.[day] ?? []);
    const base = baseFilter(candidates, novinkaAllowed, keepTaken, excluded);
    const { pool, usedLevel } = cooldownPool(base, history, cookDate, cooldownDays);
    if (pool.length === 0) return [];
    if (usedLevel !== cooldownDays) relaxed.push({ day, cooldownUsed: usedLevel });
    perDay.push({ day, scored: pool.map((r) => ({ r, score: scoreRecipe(r, day, cookDate, ctx) })) });
  }

  const options: { option: WeekOption; key: string }[] = [];
  const chosen: { r: Recipe; score: number }[] = [];
  const walk = (i: number): void => {
    if (i === perDay.length) {
      const picks: Partial<Record<Day, Recipe>> = {};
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
          c.r.bilkovina === r.bilkovina ||
          c.r.omacka === r.omacka ||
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
