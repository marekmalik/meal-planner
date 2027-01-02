import { randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRepo } from '../../src/db/repo.js';
import type { NewPlanItem, Repo } from '../../src/types.js';

const url = process.env.SUPABASE_TEST_URL;
const secretKey = process.env.SUPABASE_TEST_SECRET_KEY;
const suite = url && secretKey ? describe : describe.skip;

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

function item(day: NewPlanItem['day'], date: string, slug: string): NewPlanItem {
  return { day, date, recipeSlug: slug, recipeTitle: slug, bilkovina: 'kure', omacka: 'smetanova', stav: 'overeno' };
}

suite('Supabase repo (integration)', () => {
  // Created in beforeAll: describe.skip still runs this callback, where the env values are missing.
  let repo: Repo;
  let admin: SupabaseClient;

  beforeAll(() => {
    repo = createRepo({ url: url!, secretKey: secretKey!, encKey: randomBytes(32).toString('base64') });
    admin = createClient(url!, secretKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  });

  beforeEach(async () => {
    const deletes: [string, string, string][] = [
      ['actions', 'nonce', ''],
      ['plan_items', 'id', NIL_UUID],
      ['plans', 'id', NIL_UUID],
      ['product_prefs', 'query', ''],
      ['bought_items', 'query', ''],
      ['heartbeat', 'source', ''],
      ['secrets_kv', 'name', ''],
      ['audit_log', 'id', '0'],
    ];
    // plan_items reference each other via replaced_by, so clear that link first.
    const unlink = await admin.from('plan_items').update({ replaced_by: null }).neq('id', NIL_UUID);
    if (unlink.error) throw new Error(unlink.error.message);
    for (const [table, column, sentinel] of deletes) {
      const { error } = await admin.from(table).delete().neq(column, sentinel);
      if (error) throw new Error(`${table}: ${error.message}`);
    }
  });

  it('getSettings returns the defaults', async () => {
    const s = await repo.getSettings();
    expect(s).toEqual({
      sendDay: 'tue',
      sendDaysBefore: 3,
      mealsPerEmail: null,
      sendHour: 18,
      sendMinute: 0,
      cookDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      meals: null,
      novinkyDays: ['sat', 'sun'],
      weekdayMaxMinutes: 45,
      householdNote: '',
      cooldownDays: 14,
      recipients: [],
      pausedUntil: null,
      lastAlertAt: null,
      excludedBilkovina: [],
      novinky: 'sometimes',
      nextMeals: [],
    });
  });

  it('saves and clears excluded proteins', async () => {
    expect((await repo.updateSettings({ excludedBilkovina: ['veprove', 'vejce'] })).excludedBilkovina).toEqual(['veprove', 'vejce']);
    expect((await repo.updateSettings({ excludedBilkovina: [] })).excludedBilkovina).toEqual([]);
  });

  it('claimPlan claims once and reclaims a failed plan', async () => {
    const first = await repo.claimPlan('2026-11-02');
    expect(first.claimed).toBe(true);
    expect(first.plan.weekStart).toBe('2026-11-02');
    expect(first.plan.status).toBe('sending');
    expect(first.plan.items).toEqual([]);

    const second = await repo.claimPlan('2026-11-02');
    expect(second.claimed).toBe(false);
    expect(second.plan.id).toBe(first.plan.id);

    await repo.addPlanItems(first.plan.id, [item('thu', '2026-11-05', 'a')]);
    await repo.setPlanStatus(first.plan.id, 'failed', 'msg-1');
    const third = await repo.claimPlan('2026-11-02');
    expect(third.claimed).toBe(true);
    expect(third.plan.status).toBe('sending');
    expect(third.plan.emailMessageId).toBeNull();
    expect(third.plan.items).toEqual([]);
  });

  it('claims each part of a week on its own and reads the week as one plan', async () => {
    const whole = await repo.claimPlan('2026-12-14');
    expect(whole.plan.part).toBeUndefined();
    await repo.setPlanStatus(whole.plan.id, 'failed');

    const first = await repo.claimPlan('2026-12-14', 1);
    const second = await repo.claimPlan('2026-12-14', 3);
    expect([first.claimed, second.claimed]).toEqual([true, true]);
    expect((await repo.claimPlan('2026-12-14', 3)).claimed).toBe(false);
    expect(new Set([whole.plan.id, first.plan.id, second.plan.id]).size).toBe(3);

    await repo.addPlanItems(second.plan.id, [item('wed', '2026-12-16', 'b')]);
    await repo.addPlanItems(first.plan.id, [item('mon', '2026-12-14', 'a')]);
    await repo.setPlanStatus(first.plan.id, 'sent');
    await repo.setPlanStatus(second.plan.id, 'sent');

    expect((await repo.getPlansByWeek('2026-12-14')).map((p) => p.part)).toEqual([undefined, 1, 3]);
    const week = await repo.getPlanByWeek('2026-12-14');
    expect(week?.status).toBe('sent');
    expect(week?.items.map((i) => i.recipeSlug)).toEqual(['a', 'b']);
    expect((await repo.history('2026-12-01')).map((h) => h.recipeSlug).sort()).toEqual(['a', 'b']);
  });

  it('claim_plan without a part still claims the whole week', async () => {
    const { data, error } = await admin.rpc('claim_plan', { p_week_start: '2026-12-21' }).single();
    expect(error).toBeNull();
    expect(data).toMatchObject({ claimed: true, plan: { week_start: '2026-12-21', part: 0 } });
    expect((await repo.claimPlan('2026-12-21')).claimed).toBe(false);
  });

  it('saves and clears the meals per email', async () => {
    expect((await repo.updateSettings({ mealsPerEmail: 2 })).mealsPerEmail).toBe(2);
    expect((await repo.updateSettings({ mealsPerEmail: null })).mealsPerEmail).toBeNull();
  });

  it('replacePlanItem fails the second time with already_replaced', async () => {
    const { plan } = await repo.claimPlan('2026-11-09');
    const [old] = await repo.addPlanItems(plan.id, [item('thu', '2026-11-12', 'a')]);
    const replacement = await repo.replacePlanItem(old!.id, item('thu', '2026-11-12', 'b'));
    expect(replacement.recipeSlug).toBe('b');
    expect(replacement.planId).toBe(plan.id);
    await expect(repo.replacePlanItem(old!.id, item('thu', '2026-11-12', 'c'))).rejects.toThrow(
      /^already_replaced$/,
    );

    const reloaded = await repo.getPlan(plan.id);
    expect(reloaded!.items.map((i) => i.recipeSlug)).toEqual(['a', 'b']);
    expect(reloaded!.items[0]!.replacedBy).toBe(replacement.id);
  });

  it('history returns only current items of sent plans', async () => {
    const sent = (await repo.claimPlan('2026-11-16')).plan;
    const [old] = await repo.addPlanItems(sent.id, [
      item('thu', '2026-11-19', 'old'),
      item('sat', '2026-11-21', 'kept'),
    ]);
    await repo.replacePlanItem(old!.id, item('thu', '2026-11-19', 'new'));
    await repo.setPlanStatus(sent.id, 'sent', 'msg-2');

    const failed = (await repo.claimPlan('2026-11-23')).plan;
    await repo.addPlanItems(failed.id, [item('thu', '2026-11-26', 'failed-one')]);
    await repo.setPlanStatus(failed.id, 'failed');

    const h = await repo.history('2026-11-01');
    expect(h.map((e) => e.recipeSlug)).toEqual(['new', 'kept']);
    expect(h[0]).toEqual({
      date: '2026-11-19',
      day: 'thu',
      recipeSlug: 'new',
      bilkovina: 'kure',
      omacka: 'smetanova',
      stav: 'overeno',
    });
    expect(await repo.history('2026-11-20')).toHaveLength(1);
  });

  it('stores the meals of the week and the other planning settings', async () => {
    const before = await repo.getSettings();
    try {
      const meals = [
        { day: 'mon' as const, category: 'polevka' as const },
        { day: 'mon' as const, category: 'hlavni-jidlo' as const },
        { day: 'sun' as const, category: 'hlavni-jidlo' as const },
      ];
      const saved = await repo.updateSettings({
        meals, cookDays: ['mon', 'sun'], novinkyDays: ['sun', 'fri'], weekdayMaxMinutes: null, householdNote: 'bez hub',
      });
      expect(saved).toMatchObject({
        meals, cookDays: ['mon', 'sun'], novinkyDays: ['fri', 'sun'], weekdayMaxMinutes: null, householdNote: 'bez hub',
      });
      expect(await repo.getSettings()).toEqual(saved);
    } finally {
      await repo.updateSettings(before);
    }
    expect(await repo.getSettings()).toEqual(before);
  });

  it('keeps several meals of a day apart and a replacement in its slot', async () => {
    const { plan } = await repo.claimPlan('2026-12-07');
    const [soup, main] = await repo.addPlanItems(plan.id, [
      { ...item('sat', '2026-12-12', 'soup'), category: 'polevka', slot: 1 },
      { ...item('sat', '2026-12-12', 'main'), category: 'hlavni-jidlo', slot: 2 },
    ]);
    expect([soup, main].map((i) => [i!.category, i!.slot])).toEqual([['polevka', 1], ['hlavni-jidlo', 2]]);
    // Without category and slot, as the previous version of the app sends it.
    const other = await repo.replacePlanItem(soup!.id, item('sat', '2026-12-12', 'other-soup'));
    expect([other.category, other.slot]).toEqual(['polevka', 1]);
    await repo.setPlanStatus(plan.id, 'sent');
    const h = await repo.history('2026-12-01');
    expect(h.map((e) => [e.recipeSlug, e.category ?? 'hlavni-jidlo']).sort()).toEqual([['main', 'hlavni-jidlo'], ['other-soup', 'polevka']]);
  });

  it('claimAction lets exactly one concurrent caller win', async () => {
    const { plan } = await repo.claimPlan('2026-11-30');
    await repo.createAction({ nonce: 'n1', kind: 'cart', planId: plan.id, target: 'all' });
    const results = await Promise.all([repo.claimAction('n1'), repo.claimAction('n1')]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await repo.claimAction('missing')).toBeNull();
  });

  it('accepts the pantry link and keeps what it offered', async () => {
    const { plan } = await repo.claimPlan('2026-12-07');
    await repo.createAction({ nonce: 'n-pantry', kind: 'pantry', planId: plan.id, target: 'all' });
    await repo.finishAction('n-pantry', { offered: ['kmín'] });
    expect(await repo.getAction('n-pantry')).toMatchObject({ kind: 'pantry', usedAt: null, result: { offered: ['kmín'] } });
  });

  it('buying an ingredient again resets its offers and keeps the verdict', async () => {
    await repo.recordBought([]);
    await repo.recordBought([
      { query: 'kmín', productId: 1, productName: 'Kmín' },
      { query: 'kmín', productId: 2, productName: 'Kmín celý' },
      { query: 'med', productId: 3, productName: 'Med' },
    ]);
    const find = async (query: string) => (await repo.listBought()).find((b) => b.query === query);
    expect(await find('kmín')).toMatchObject({ productId: 2, productName: 'Kmín celý', keeps: null, offers: 0, inPantryAt: null });

    await repo.updateBought('kmín', { keeps: true, offers: 2, inPantryAt: '2026-12-07T10:00:00Z' });
    await repo.updateBought('med', {});
    expect(await find('kmín')).toMatchObject({ keeps: true, offers: 2 });
    expect((await find('kmín'))!.inPantryAt).not.toBeNull();

    await repo.recordBought([{ query: 'kmín', productId: 5, productName: 'Kmín mletý' }]);
    expect(await find('kmín')).toMatchObject({ productId: 5, keeps: true, offers: 0, inPantryAt: null });
    expect((await repo.listBought())[0]!.query).toBe('kmín');
  });

  it('putSecret is compare-and-swap', async () => {
    expect(await repo.putSecret('rohlik', 'v1-value', null)).toBe(true);
    expect(await repo.putSecret('rohlik', 'other', null)).toBe(false);
    expect(await repo.putSecret('rohlik', 'v2-value', 1)).toBe(true);
    expect(await repo.putSecret('rohlik', 'stale', 1)).toBe(false);
    expect(await repo.getSecret('rohlik')).toEqual({ value: 'v2-value', version: 2 });
    expect(await repo.getSecret('missing')).toBeNull();
  });
});
