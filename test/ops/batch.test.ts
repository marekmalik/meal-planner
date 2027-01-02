import { describe, expect, it } from 'vitest';
import { addToCart, sentPlan } from '../../src/ops/cart.js';
import { recordCookedMeal } from '../../src/ops/cooked.js';
import { setNextMeals } from '../../src/ops/nextMeals.js';
import { getWeekPlan, previewPlan } from '../../src/ops/plan.js';
import { rerollDay } from '../../src/ops/reroll.js';
import { getSchedule, pause, setSchedule } from '../../src/ops/schedule.js';
import { runTick } from '../../src/ops/tick.js';
import { BILKOVINA, DAYS, OMACKA, type Day, type Recipe } from '../../src/types.js';
import { makeDeps, makeRecipe, type FakeEnv } from '../helpers/fakes.js';

const actor = { kind: 'mcp' as const, id: 'marek' };
const WEEK = '2026-11-02';
const NEXT = '2026-11-09';
const recipes: Recipe[] = Array.from({ length: 30 }, (_, i) =>
  makeRecipe(`main-${i}`, 'overeno', BILKOVINA[i % BILKOVINA.length]!, OMACKA[i % OMACKA.length]!, 20));

function setup(now: string, over: Partial<FakeEnv['repo']['settings']> = {}): FakeEnv {
  const env = makeDeps({ now, recipes });
  Object.assign(env.repo.settings, { cookDays: [...DAYS], mealsPerEmail: 2, sendDaysBefore: 3, ...over });
  return env;
}

const at = (env: FakeEnv, iso: string): void => void (env.clock.now = new Date(iso));
const tick = (env: FakeEnv) => runTick(env.deps, { source: 'pg_cron' });

/** Every sent email as "week: days". */
function sentParts(env: FakeEnv): string[] {
  return [...env.repo.plans.values()].filter((p) => p.status === 'sent').map((p) => `${p.weekStart} ${p.items.filter((i) => !i.replacedBy).map((i) => i.day).join('+')}`);
}

async function run(env: FakeEnv, from: string, hours: number): Promise<void> {
  const start = Date.parse(from);
  for (let h = 0; h < hours; h++) {
    env.clock.now = new Date(start + h * 3600_000);
    await tick(env);
  }
}

describe('a few meals at a time', () => {
  it('plans every day of two weeks exactly once, each part three days ahead', async () => {
    const env = setup('2026-10-30T16:00:00Z', {});
    env.repo.settings.pausedUntil = '2026-11-01';
    await run(env, '2026-10-30T16:30:00Z', 24 * 14);
    const parts = ['mon+tue', 'wed+thu', 'fri+sat', 'sun'];
    expect(sentParts(env).slice(0, 8)).toEqual([...parts.map((p) => `${WEEK} ${p}`), ...parts.map((p) => `${NEXT} ${p}`)]);
    expect(env.mailer.sent.length).toBe(sentParts(env).length);
    const first = [...env.repo.plans.values()];
    expect(first.slice(0, 4).map((p) => p.createdAt.slice(0, 13))).toEqual(['2026-10-30T17', '2026-11-01T17', '2026-11-03T17', '2026-11-05T17']);
    const dishes = first.filter((p) => p.weekStart === WEEK).flatMap((p) => p.items.map((i) => i.bilkovina));
    expect(new Set(dishes).size).toBe(7);
  });

  it('sends its own heading and only its own meals', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    expect((await tick(env)).kind).toBe('sent');
    expect(env.mailer.sent[0]!.text).toContain('Jídelníček: ');
    expect(env.mailer.sent[0]!.text).not.toContain('Jídelníček na týden');
    expect(sentParts(env)).toEqual([`${WEEK} tue+wed`]);
  });

  it('a switch in the middle of a planned week neither repeats nor loses a day', async () => {
    const env = setup('2026-10-30T18:00:00Z', { mealsPerEmail: null });
    await tick(env);
    expect(sentParts(env)).toEqual([`${WEEK} ${DAYS.join('+')}`]);
    at(env, '2026-11-04T12:00:00Z');
    await setSchedule(env.deps, { patch: { mealsPerEmail: 2 }, actor });
    await run(env, '2026-11-04T12:00:00Z', 72);
    expect(sentParts(env).slice(1)).toEqual([`${NEXT} mon+tue`]);
  });

  it('a switch back to the weekly email plans the rest of both weeks once', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env); // tue+wed
    await setSchedule(env.deps, { patch: { sendDay: 'fri' }, actor });
    expect(env.repo.settings).toMatchObject({ mealsPerEmail: null, sendDaysBefore: null, sendDay: 'fri' });
    await run(env, '2026-11-02T12:05:00Z', 24 * 6);
    expect(sentParts(env)).toEqual([`${WEEK} tue+wed`, `${WEEK} thu+fri+sat+sun`, `${NEXT} ${DAYS.join('+')}`]);
  });

  it('fills only the missing days when parts of the next week are already out', async () => {
    const env = setup('2026-11-06T18:00:00Z', { cookDays: ['mon', 'tue', 'wed', 'thu'] });
    await tick(env);
    expect(sentParts(env)).toEqual([`${NEXT} mon+tue`]);
    await setSchedule(env.deps, { patch: { mealsPerEmail: null }, actor });
    at(env, '2026-11-06T18:10:00Z');
    await tick(env);
    await tick(env);
    expect(sentParts(env)).toEqual([`${NEXT} mon+tue`, `${NEXT} wed+thu`]);
  });

  it('tries a failed part again without repeating it', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    const send = env.mailer.send;
    env.mailer.send = async () => { throw new Error('smtp down'); };
    expect((await tick(env)).kind).toBe('failed');
    env.mailer.send = send;
    expect((await tick(env)).kind).toBe('sent');
    expect(sentParts(env)).toEqual([`${WEEK} tue+wed`]);
  });

  it.each(['sending', 'sent'] as const)('steps back when another run has the same days %s, and sends them once', async (status) => {
    for (const mealsPerEmail of [2, null]) {
      const env = setup('2026-10-30T18:00:00Z', { mealsPerEmail });
      env.repo.settings.pausedUntil = '2026-11-01';
      const claim = env.repo.claimPlan.bind(env.repo);
      env.repo.claimPlan = async (weekStart, part) => {
        env.repo.claimPlan = claim;
        const other = (await claim(WEEK, 2)).plan; // the other run claims Tuesday after this one read the plans
        if (status === 'sent') {
          await env.repo.addPlanItems(other.id, [{ day: 'tue', date: '2026-11-03', recipeSlug: 'main-9', recipeTitle: 'x', bilkovina: null, omacka: null, stav: 'overeno' }]);
          await env.repo.setPlanStatus(other.id, 'sent', 'other');
        }
        return claim(weekStart, part);
      };
      expect((await tick(env)).kind).toBe('busy');
      expect(env.mailer.sent).toHaveLength(0);
      at(env, '2026-10-30T18:20:00Z');
      expect((await tick(env)).kind).toBe('sent');
      const days = [...env.repo.plans.values()].filter((p) => p.status === 'sent').flatMap((p) => p.items.map((i) => i.day));
      expect(new Set(days).size).toBe(days.length);
      expect(env.mailer.sent).toHaveLength(1);
    }
  });

  it('respects a pause and says when the next email comes', async () => {
    const env = setup('2026-11-04T12:00:00Z');
    const paused = await pause(env.deps, { weeks: 1, actor });
    expect(paused.pausedUntil).toBe('2026-11-08');
    expect(paused.nextSendAt).toBe('2026-11-06T17:00:00.000Z');
    expect((await tick(env)).kind).toBe('not_due');
    at(env, '2026-11-06T17:05:00Z');
    await tick(env);
    expect(sentParts(env)).toEqual([`${NEXT} mon+tue`]);
    expect((await getSchedule(env.deps)).nextSendAt).toBe('2026-11-08T17:00:00.000Z');
  });

  it('rerolls a meal by an update of its own email', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env);
    await tick(env); // thu+fri is due from Monday evening
    at(env, '2026-11-02T17:05:00Z');
    await tick(env);
    expect(sentParts(env)).toEqual([`${WEEK} tue+wed`, `${WEEK} thu+fri`]);
    const view = await rerollDay(env.deps, { day: 'wed', actor });
    expect(view.current.map((c) => c.item.day)).toEqual(['tue', 'wed', 'thu', 'fri']);
    expect(new Set(view.current.map((c) => c.item.recipeSlug)).size).toBe(4);
    expect(env.mailer.sent).toHaveLength(3);
    expect(env.mailer.sent[2]!.inReplyTo).toBe('<msg-1@test>');
    expect(env.mailer.sent[2]!.text).not.toContain('Čtvrtek');
  });

  it('gives a requested meal to a part that is out, or keeps it for the next one', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env);
    const r = await setNextMeals(env.deps, { slugs: ['main-20', 'main-21', 'main-22'], actor });
    expect(r.applied.map((a) => a.day)).toEqual(['tue', 'wed']);
    expect(r.queued.map((q) => q.slug)).toEqual(['main-22']);
    expect(env.mailer.sent).toHaveLength(2);
    at(env, '2026-11-02T17:05:00Z');
    await tick(env);
    expect((await getWeekPlan(env.deps, {})).current.map((c) => c.item.recipeSlug).slice(0, 3)).toEqual(['main-20', 'main-21', 'main-22']);
  });

  it('keeps a requested soup waiting when this part has no soup', async () => {
    const soup = makeRecipe('soup', 'overeno', 'kure', 'jina', 20, { typ: 'polevka', bilkovina: null, omacka: null });
    const env = makeDeps({ now: '2026-11-02T12:00:00Z', recipes: [...recipes, soup] });
    const main = (day: Day) => ({ day, category: 'hlavni-jidlo' as const });
    Object.assign(env.repo.settings, {
      mealsPerEmail: 1, sendDaysBefore: 1, nextMeals: ['soup'], cookDays: ['tue', 'thu'],
      meals: [main('tue'), { day: 'thu', category: 'polevka' }],
    });
    at(env, '2026-11-02T17:05:00Z');
    await tick(env);
    expect(env.repo.settings.nextMeals).toEqual(['soup']);
    at(env, '2026-11-04T17:05:00Z');
    await tick(env);
    expect(env.repo.settings.nextMeals).toEqual([]);
    expect(sentParts(env)).toEqual([`${WEEK} tue`, `${WEEK} thu`]);
  });

  it('does not try a meal without recipes again and again', async () => {
    const env = makeDeps({ now: '2026-11-02T17:05:00Z', recipes });
    Object.assign(env.repo.settings, {
      mealsPerEmail: 2, sendDaysBefore: 3, cookDays: ['wed', 'thu', 'fri', 'sat'],
      meals: [
        { day: 'wed', category: 'hlavni-jidlo' }, { day: 'thu', category: 'salat' },
        { day: 'fri', category: 'hlavni-jidlo' }, { day: 'sat', category: 'hlavni-jidlo' },
      ],
    });
    await tick(env);
    await tick(env);
    expect(sentParts(env)).toEqual([`${WEEK} wed+thu`]);
    expect((await getWeekPlan(env.deps, {})).empty.map((e) => e.day)).toEqual(['thu']);
  });

  it('buys only the meals of one email', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env);
    at(env, '2026-11-02T17:05:00Z');
    await tick(env);
    const [first, second] = [...env.repo.plans.values()];
    expect((await sentPlan(env.deps, {}, 'all')).id).toBe(second!.id);
    expect((await sentPlan(env.deps, { planId: first!.id }, 'all')).id).toBe(first!.id);
    expect((await sentPlan(env.deps, { weekStart: WEEK }, 'all')).items).toHaveLength(4);
    const result = await addToCart(env.deps, { target: 'all', planId: first!.id, actor });
    expect(new Set(result.lines.map((l) => l.recipeSlug))).toEqual(new Set(first!.items.map((i) => i.recipeSlug)));
  });

  it('previews the days without a plan first', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env);
    const [week, next] = await previewPlan(env.deps, { weeks: 2 });
    expect(week!.items.map((i) => i.day)).toEqual(['thu', 'fri', 'sat', 'sun']);
    expect(next!.items).toHaveLength(7);
  });

  it('corrects a cooked meal in any part', async () => {
    const env = setup('2026-11-02T12:00:00Z');
    await tick(env);
    at(env, '2026-11-02T17:05:00Z');
    await tick(env);
    at(env, '2026-11-05T12:00:00Z');
    expect((await recordCookedMeal(env.deps, { date: '2026-11-03', slug: 'main-25', actor })).changed).toBe(true);
    expect((await recordCookedMeal(env.deps, { date: '2026-11-05', slug: null, actor })).now).toBeNull();
  });
});

describe('the setting', () => {
  it('starts three days ahead, keeps another number and describes itself', async () => {
    const env = makeDeps({ now: '2026-11-03T10:00:00Z' });
    const s = await setSchedule(env.deps, { patch: { mealsPerEmail: 2 }, actor });
    expect(s).toMatchObject({ mealsPerEmail: 2, sendDaysBefore: 3, cookDays: ['thu', 'sat'] });
    expect(s.summary.startsWith('vždy na 2 jídla, 3 dny před prvním z nich v 18:00, vaří se čtvrtek a sobota')).toBe(true);
    expect((await setSchedule(env.deps, { patch: { sendDaysBefore: 1 }, actor })).summary).toContain('1 den před');
    expect((await setSchedule(env.deps, { patch: { mealsPerEmail: 5 }, actor })).summary).toContain('vždy na 5 jídel, 1 den před');
  });

  it('rejects a wrong number and a fixed day with it', async () => {
    const env = makeDeps();
    for (const patch of [{ mealsPerEmail: 0 }, { mealsPerEmail: 29 }, { mealsPerEmail: 1.5 }, { mealsPerEmail: 2, sendDay: 'mon' as const }]) {
      await expect(setSchedule(env.deps, { patch, actor })).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});
