import { createClient } from '@supabase/supabase-js';
import { mergePlans } from '../core/batch.js';
import {
  BILKOVINA,
  DAYS,
  DEFAULT_CATEGORY,
  DEFAULT_WEEKDAY_MAX_MINUTES,
  NOVINKY_MODES,
  RECIPE_TYP,
  WEEKEND,
  type ActionKind,
  type ActionRow,
  type ActionTarget,
  type AuditEntry,
  type Bilkovina,
  type BoughtItem,
  type Day,
  type HistoryEntry,
  type NewPlanItem,
  type NovinkyMode,
  type Omacka,
  type Plan,
  type PlanItem,
  type PlanStatus,
  type PlannedMeal,
  type RecipeStav,
  type RecipeTyp,
  type Repo,
  type Settings,
} from '../types.js';
import { decryptSecret, encryptSecret } from './crypto.js';

interface SettingsRow {
  id: number;
  send_day: string;
  send_hour: number;
  send_minute: number;
  cook_days: string[];
  cooldown_days: number;
  recipients: string[];
  paused_until: string | null;
  last_alert_at: string | null;
  // Read only until the excluded_proteins migration is applied.
  allowed_bilkovina?: string[];
  novinky: string;
  next_meals: string[];
  // Missing until the schedule_defaults migration is applied.
  send_days_before?: number | null;
  // Missing until the meals_per_email migration is applied.
  meals_per_email?: number | null;
  // Missing until the excluded_proteins migration is applied.
  excluded_bilkovina?: string[];
  // Missing until the flexible_meals migration is applied.
  meals?: unknown;
  novinky_days?: string[];
  weekday_max_minutes?: number | null;
  household_note?: string;
}

interface BoughtRow {
  query: string;
  product_id: number | string;
  product_name: string;
  bought_at: string;
  keeps: boolean | null;
  offers: number;
  in_pantry_at: string | null;
}

function boughtFromRow(row: BoughtRow): BoughtItem {
  return {
    query: row.query,
    productId: Number(row.product_id),
    productName: row.product_name,
    boughtAt: row.bought_at,
    keeps: row.keeps,
    offers: row.offers,
    inPantryAt: row.in_pantry_at,
  };
}

interface PlanRow {
  id: string;
  week_start: string;
  // Missing until the meals_per_email migration is applied.
  part?: number;
  status: string;
  email_message_id: string | null;
  created_at: string;
  updated_at: string;
}

interface PlanItemRow {
  id: string;
  plan_id: string;
  day: string;
  date: string;
  recipe_slug: string | null;
  recipe_title: string | null;
  bilkovina: string | null;
  omacka: string | null;
  // Missing until the flexible_meals migration is applied.
  category?: RecipeTyp;
  slot?: number;
  stav: string | null;
  replaced_by: string | null;
  created_at: string;
}

interface ActionDbRow {
  nonce: string;
  kind: string;
  plan_id: string;
  target: string;
  created_at: string;
  used_at: string | null;
  result: unknown;
}

const PLAN_COLUMNS = '*';
const ACTION_COLUMNS = 'nonce, kind, plan_id, target, created_at, used_at, result';

function fail(operation: string, error: { message: string }): never {
  throw new Error(`${operation}: ${error.message}`);
}

function isoTs(value: string): string {
  return new Date(value).toISOString();
}

function isoTsOrNull(value: string | null): string | null {
  return value === null ? null : isoTs(value);
}

/** Postgres dates arrive as YYYY-MM-DD already; slice guards against a timestamp form. */
function isoDate(value: string): string {
  return value.slice(0, 10);
}

function sortDays(days: string[]): Day[] {
  return DAYS.filter((d) => days.includes(d));
}

function mealsFromRow(value: unknown): PlannedMeal[] | null {
  if (!Array.isArray(value)) return null;
  const meals = (value as Partial<PlannedMeal>[]).filter(
    (m): m is PlannedMeal => DAYS.includes(m?.day as Day) && RECIPE_TYP.includes(m?.category as RecipeTyp),
  );
  return meals.length > 0 ? meals.map(({ day, category }) => ({ day, category })) : null;
}

/** What the allowed list held before households could exclude proteins; nobody chose it, so it excludes nothing. */
const ORIGINAL_ALLOWED = ['kure', 'hovezi', 'veprove', 'ryba', 'morske-plody', 'kruta', 'kachna', 'husa', 'kralik'];

/** Excluded proteins of a settings row; before the migration they follow from the allowed list by the same rules as in it. */
export function excludedFromRow(r: Pick<SettingsRow, 'excluded_bilkovina' | 'allowed_bilkovina'>): Bilkovina[] {
  if (r.excluded_bilkovina) return BILKOVINA.filter((b) => r.excluded_bilkovina!.includes(b));
  const allowed = new Set(r.allowed_bilkovina ?? ORIGINAL_ALLOWED);
  if (allowed.size === ORIGINAL_ALLOWED.length && ORIGINAL_ALLOWED.every((b) => allowed.has(b))) return [];
  return BILKOVINA.filter((b) => !allowed.has(b) && !(b === 'syr' && allowed.has('bez-masa')));
}

function settingsFromRow(r: SettingsRow): Settings {
  const meals = mealsFromRow(r.meals);
  return {
    sendDay: r.send_day as Day,
    sendDaysBefore: r.send_days_before ?? null,
    mealsPerEmail: r.meals_per_email ?? null,
    sendHour: r.send_hour,
    sendMinute: r.send_minute,
    cookDays: sortDays(meals ? meals.map((m) => m.day) : r.cook_days),
    meals,
    cooldownDays: r.cooldown_days,
    recipients: r.recipients,
    pausedUntil: r.paused_until === null ? null : isoDate(r.paused_until),
    lastAlertAt: isoTsOrNull(r.last_alert_at),
    excludedBilkovina: excludedFromRow(r),
    novinky: (NOVINKY_MODES as readonly string[]).includes(r.novinky) ? (r.novinky as NovinkyMode) : 'sometimes',
    novinkyDays: r.novinky_days ? sortDays(r.novinky_days) : [...WEEKEND],
    weekdayMaxMinutes: r.weekday_max_minutes === undefined ? DEFAULT_WEEKDAY_MAX_MINUTES : r.weekday_max_minutes,
    householdNote: r.household_note ?? '',
    nextMeals: r.next_meals,
  };
}

function settingsToRow(patch: Partial<Settings>): Partial<SettingsRow> {
  const row: Partial<SettingsRow> = {};
  if (patch.sendDay !== undefined) row.send_day = patch.sendDay;
  if (patch.sendDaysBefore !== undefined) row.send_days_before = patch.sendDaysBefore;
  if (patch.mealsPerEmail !== undefined) row.meals_per_email = patch.mealsPerEmail;
  if (patch.sendHour !== undefined) row.send_hour = patch.sendHour;
  if (patch.sendMinute !== undefined) row.send_minute = patch.sendMinute;
  if (patch.cookDays !== undefined) row.cook_days = sortDays(patch.cookDays);
  if (patch.cooldownDays !== undefined) row.cooldown_days = patch.cooldownDays;
  if (patch.recipients !== undefined) row.recipients = patch.recipients;
  if (patch.pausedUntil !== undefined) row.paused_until = patch.pausedUntil;
  if (patch.lastAlertAt !== undefined) row.last_alert_at = patch.lastAlertAt;
  if (patch.excludedBilkovina !== undefined) row.excluded_bilkovina = patch.excludedBilkovina;
  if (patch.novinky !== undefined) row.novinky = patch.novinky;
  if (patch.meals !== undefined) row.meals = patch.meals;
  if (patch.novinkyDays !== undefined) row.novinky_days = sortDays(patch.novinkyDays);
  if (patch.weekdayMaxMinutes !== undefined) row.weekday_max_minutes = patch.weekdayMaxMinutes;
  if (patch.householdNote !== undefined) row.household_note = patch.householdNote;
  if (patch.nextMeals !== undefined) row.next_meals = patch.nextMeals;
  return row;
}

function itemFromRow(r: PlanItemRow): PlanItem {
  return {
    id: r.id,
    planId: r.plan_id,
    day: r.day as Day,
    date: isoDate(r.date),
    category: r.category ?? DEFAULT_CATEGORY,
    slot: r.slot ?? 1,
    recipeSlug: r.recipe_slug,
    recipeTitle: r.recipe_title,
    bilkovina: r.bilkovina as Bilkovina | null,
    omacka: r.omacka as Omacka | null,
    stav: r.stav as RecipeStav | null,
    replacedBy: r.replaced_by,
    createdAt: isoTs(r.created_at),
  };
}

/** The plain first main dish of a day leaves category and slot to the column defaults. */
function isDefaultMeal(item: NewPlanItem): boolean {
  return (item.category ?? DEFAULT_CATEGORY) === DEFAULT_CATEGORY && (item.slot ?? 1) === 1;
}

function itemToRow(planId: string, item: NewPlanItem, withMeal: boolean) {
  return {
    plan_id: planId,
    day: item.day,
    date: item.date,
    recipe_slug: item.recipeSlug,
    recipe_title: item.recipeTitle,
    bilkovina: item.bilkovina,
    omacka: item.omacka,
    stav: item.stav,
    ...(withMeal ? { category: item.category ?? DEFAULT_CATEGORY, slot: item.slot ?? 1 } : {}),
  };
}

function planFromRow(r: PlanRow, items: PlanItem[]): Plan {
  return {
    id: r.id,
    weekStart: isoDate(r.week_start),
    ...(r.part ? { part: r.part } : {}),
    createdAt: isoTs(r.created_at),
    updatedAt: isoTs(r.updated_at),
    status: r.status as PlanStatus,
    emailMessageId: r.email_message_id,
    items,
  };
}

function actionFromRow(r: ActionDbRow): ActionRow {
  return {
    nonce: r.nonce,
    kind: r.kind as ActionKind,
    planId: r.plan_id,
    target: r.target as ActionTarget,
    createdAt: isoTs(r.created_at),
    usedAt: isoTsOrNull(r.used_at),
    result: r.result,
  };
}

export function createRepo(opts: { url: string; secretKey: string; encKey: string }): Repo {
  const db = createClient(opts.url, opts.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const now = () => new Date().toISOString();

  async function loadItems(operation: string, planIds: string[]): Promise<Map<string, PlanItem[]>> {
    const byPlan = new Map<string, PlanItem[]>();
    if (planIds.length === 0) return byPlan;
    const { data, error } = await db
      .from('plan_items')
      .select('*')
      .in('plan_id', planIds)
      .order('created_at', { ascending: true });
    if (error) fail(operation, error);
    for (const row of (data ?? []) as PlanItemRow[]) {
      const list = byPlan.get(row.plan_id) ?? [];
      list.push(itemFromRow(row));
      byPlan.set(row.plan_id, list);
    }
    return byPlan;
  }

  async function withItems(operation: string, row: PlanRow | null): Promise<Plan | null> {
    if (!row) return null;
    const items = await loadItems(operation, [row.id]);
    return planFromRow(row, items.get(row.id) ?? []);
  }

  return {
    async getSettings() {
      const { data, error } = await db.from('settings').select('*').eq('id', 1).maybeSingle();
      if (error) fail('getSettings', error);
      if (!data) throw new Error('getSettings: settings row missing');
      return settingsFromRow(data as SettingsRow);
    },

    async updateSettings(patch) {
      const row = settingsToRow(patch);
      if (Object.keys(row).length === 0) return this.getSettings();
      const cleared = (['meals', 'send_days_before', 'meals_per_email'] as const).filter((column) => row[column] === null);
      if (cleared.length > 0) {
        // Clearing a column that is not there yet changes nothing, so the rest can be saved before its migration too.
        const { data: current, error: readError } = await db.from('settings').select('*').eq('id', 1).maybeSingle();
        if (readError) fail('updateSettings', readError);
        for (const column of cleared) if (current && !(column in current)) delete row[column];
      }
      const { data, error } = await db.from('settings').update(row).eq('id', 1).select('*').maybeSingle();
      if (error) fail('updateSettings', error);
      if (!data) throw new Error('updateSettings: settings row missing');
      return settingsFromRow(data as SettingsRow);
    },

    async heartbeat(source) {
      const { error } = await db.from('heartbeat').upsert({ source, at: now() });
      if (error) fail('heartbeat', error);
    },

    async getPlanByWeek(weekStart) {
      return mergePlans(await this.getPlansByWeek(weekStart));
    },

    async getPlansByWeek(weekStart) {
      const { data, error } = await db
        .from('plans')
        .select(PLAN_COLUMNS)
        .eq('week_start', weekStart)
        .order('created_at', { ascending: true });
      if (error) fail('getPlansByWeek', error);
      const rows = (data ?? []) as PlanRow[];
      const items = await loadItems('getPlansByWeek', rows.map((r) => r.id));
      return rows.map((r) => planFromRow(r, items.get(r.id) ?? []));
    },

    async getPlan(planId) {
      const { data, error } = await db.from('plans').select(PLAN_COLUMNS).eq('id', planId).maybeSingle();
      if (error) fail('getPlan', error);
      return withItems('getPlan', data as PlanRow | null);
    },

    async claimPlan(weekStart, part = 0) {
      // A whole week needs no part, so it can be claimed before the migration too.
      const { data, error } = await db.rpc('claim_plan', { p_week_start: weekStart, ...(part > 0 ? { p_part: part } : {}) }).single();
      if (error) fail('claimPlan', error);
      const result = data as { plan: PlanRow; claimed: boolean };
      const plan = (await withItems('claimPlan', result.plan)) as Plan;
      return { plan, claimed: result.claimed };
    },

    async addPlanItems(planId, items) {
      if (items.length === 0) return [];
      const withMeal = !items.every(isDefaultMeal);
      const { data, error } = await db
        .from('plan_items')
        .insert(items.map((i) => itemToRow(planId, i, withMeal)))
        .select('*');
      if (error) fail('addPlanItems', error);
      return ((data ?? []) as PlanItemRow[]).map(itemFromRow);
    },

    async replacePlanItem(oldItemId, item) {
      const { data: old, error: oldError } = await db
        .from('plan_items')
        .select('plan_id')
        .eq('id', oldItemId)
        .maybeSingle();
      if (oldError) fail('replacePlanItem', oldError);
      if (!old) throw new Error('replacePlanItem: item not found');
      const { data, error } = await db.rpc('replace_plan_item', {
        p_old: oldItemId,
        p_new: itemToRow((old as { plan_id: string }).plan_id, item, !isDefaultMeal(item)),
      });
      if (error) {
        if (error.message.includes('already_replaced')) throw new Error('already_replaced');
        fail('replacePlanItem', error);
      }
      return itemFromRow(data as PlanItemRow);
    },

    async setPlanStatus(planId, status, emailMessageId) {
      const patch: Record<string, unknown> = { status, updated_at: now() };
      if (emailMessageId !== undefined) patch.email_message_id = emailMessageId;
      const { error } = await db.from('plans').update(patch).eq('id', planId);
      if (error) fail('setPlanStatus', error);
    },

    async history(sinceDate) {
      const { data, error } = await db
        .from('plan_items')
        .select('*, plans!inner(status)')
        .is('replaced_by', null)
        .not('recipe_slug', 'is', null)
        .gte('date', sinceDate)
        .eq('plans.status', 'sent')
        .order('date', { ascending: true });
      if (error) fail('history', error);
      return ((data ?? []) as unknown as PlanItemRow[]).map(
        (r): HistoryEntry => ({
          date: isoDate(r.date),
          day: r.day as Day,
          ...(r.category && r.category !== DEFAULT_CATEGORY ? { category: r.category } : {}),
          recipeSlug: r.recipe_slug!,
          bilkovina: r.bilkovina as Bilkovina | null,
          omacka: r.omacka as Omacka | null,
          stav: r.stav as RecipeStav | null,
        }),
      );
    },

    async listPlans(sinceWeekStart) {
      const { data, error } = await db
        .from('plans')
        .select(PLAN_COLUMNS)
        .gte('week_start', sinceWeekStart)
        .order('week_start', { ascending: false });
      if (error) fail('listPlans', error);
      const rows = (data ?? []) as PlanRow[];
      const items = await loadItems(
        'listPlans',
        rows.map((r) => r.id),
      );
      return rows.map((r) => planFromRow(r, items.get(r.id) ?? []));
    },

    async createAction(a) {
      const { error } = await db
        .from('actions')
        .insert({ nonce: a.nonce, kind: a.kind, plan_id: a.planId, target: a.target });
      if (error) fail('createAction', error);
    },

    async getAction(nonce) {
      const { data, error } = await db.from('actions').select(ACTION_COLUMNS).eq('nonce', nonce).maybeSingle();
      if (error) fail('getAction', error);
      return data ? actionFromRow(data as ActionDbRow) : null;
    },

    async claimAction(nonce) {
      const { data, error } = await db
        .from('actions')
        .update({ used_at: now() })
        .eq('nonce', nonce)
        .is('used_at', null)
        .select(ACTION_COLUMNS);
      if (error) fail('claimAction', error);
      const row = (data ?? [])[0] as ActionDbRow | undefined;
      return row ? actionFromRow(row) : null;
    },

    async releaseAction(nonce) {
      const { error } = await db.from('actions').update({ used_at: null }).eq('nonce', nonce);
      if (error) fail('releaseAction', error);
    },

    async finishAction(nonce, result) {
      const { error } = await db.from('actions').update({ result }).eq('nonce', nonce);
      if (error) fail('finishAction', error);
    },

    async getProductPrefs(queries) {
      const prefs = new Map<string, number>();
      if (queries.length === 0) return prefs;
      const { data, error } = await db.from('product_prefs').select('query, product_id').in('query', queries);
      if (error) fail('getProductPrefs', error);
      for (const row of (data ?? []) as { query: string; product_id: number | string }[]) {
        prefs.set(row.query, Number(row.product_id));
      }
      return prefs;
    },

    async setProductPref(query, productId, productName) {
      const { error } = await db
        .from('product_prefs')
        .upsert({ query, product_id: productId, product_name: productName, updated_at: now() });
      if (error) fail('setProductPref', error);
    },

    async recordBought(items) {
      if (items.length === 0) return;
      const bought_at = now();
      const rows = [...new Map(items.map((i) => [i.query, i])).values()].map((i) => ({
        query: i.query, product_id: i.productId, product_name: i.productName, bought_at, offers: 0, in_pantry_at: null,
      }));
      const { error } = await db.from('bought_items').upsert(rows);
      if (error) fail('recordBought', error);
    },

    async listBought() {
      const { data, error } = await db.from('bought_items').select('*').order('bought_at', { ascending: false });
      if (error) fail('listBought', error);
      return ((data ?? []) as BoughtRow[]).map(boughtFromRow);
    },

    async updateBought(query, patch) {
      const row: Partial<BoughtRow> = {
        ...(patch.keeps !== undefined ? { keeps: patch.keeps } : {}),
        ...(patch.offers !== undefined ? { offers: patch.offers } : {}),
        ...(patch.inPantryAt !== undefined ? { in_pantry_at: patch.inPantryAt } : {}),
      };
      if (Object.keys(row).length === 0) return;
      const { error } = await db.from('bought_items').update(row).eq('query', query);
      if (error) fail('updateBought', error);
    },

    async getSecret(name) {
      const { data, error } = await db.from('secrets_kv').select('ciphertext, version').eq('name', name).maybeSingle();
      if (error) fail('getSecret', error);
      if (!data) return null;
      const row = data as { ciphertext: string; version: number };
      return { value: decryptSecret(row.ciphertext, opts.encKey), version: row.version };
    },

    async putSecret(name, value, expectedVersion) {
      const ciphertext = encryptSecret(value, opts.encKey);
      if (expectedVersion === null) {
        const { error } = await db.from('secrets_kv').insert({ name, ciphertext, version: 1, updated_at: now() });
        if (error) {
          if (error.code === '23505') return false;
          fail('putSecret', error);
        }
        return true;
      }
      const { data, error } = await db
        .from('secrets_kv')
        .update({ ciphertext, version: expectedVersion + 1, updated_at: now() })
        .eq('name', name)
        .eq('version', expectedVersion)
        .select('name');
      if (error) fail('putSecret', error);
      return (data ?? []).length > 0;
    },

    async audit(entry: AuditEntry) {
      const { error } = await db.from('audit_log').insert({
        actor: entry.actor,
        tool: entry.tool,
        params: entry.params,
        ok: entry.ok,
        result: entry.result,
      });
      if (error) fail('audit', error);
    },
  };
}
