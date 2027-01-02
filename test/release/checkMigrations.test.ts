import { describe, expect, it } from 'vitest';

// @ts-expect-error a plain script without types
const { findConflicts, removedNames } = await import('../../scripts/check-migrations.mjs');

describe('removedNames', () => {
  it.each([
    ['drop table if exists public.plans;', ['plans']],
    ['alter table public.settings drop column if exists cook_days;', ['cook_days']],
    ['drop function public.claim_plan(date);', ['claim_plan']],
    ['alter table public.settings rename column cook_days to days;', ['cook_days']],
    ['alter table settings rename cook_days to days;', ['cook_days']],
    ['alter table public.plans rename to weeks;', ['plans']],
    ['ALTER TABLE "public"."plans" DROP COLUMN "note", drop column week;', ['note', 'week']],
  ])('finds what is taken away in %s', (sql, names) => {
    expect(removedNames(sql).sort()).toEqual([...names].sort());
  });

  it.each([
    'alter table public.plan_items alter column recipe_slug drop not null;',
    'alter table public.plans drop constraint plans_week_start_key;',
    'alter table public.plans rename constraint a to b;',
    'alter table public.settings add column meals jsonb;',
    '-- drop table public.plans;',
    'create function f() returns void language sql as $$ drop table plans; $$;',
  ])('takes nothing away in %s', (sql) => {
    expect(removedNames(sql)).toEqual([]);
  });
});

describe('findConflicts', () => {
  const sql = 'alter table public.settings drop column cook_days;';

  it('reports a removal the released code still uses', () => {
    expect(findConflicts([{ file: 'a.sql', sql }], () => true)).toEqual([{ file: 'a.sql', names: ['cook_days'] }]);
  });

  it('allows a removal the released code no longer uses', () => {
    expect(findConflicts([{ file: 'a.sql', sql }], () => false)).toEqual([]);
  });

  it('allows a migration that says why it is safe', () => {
    const explained = `-- safe for the released version: a view keeps the old name\n${sql}`;
    expect(findConflicts([{ file: 'a.sql', sql: explained }], () => true)).toEqual([]);
  });
});
