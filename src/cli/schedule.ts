import { userInfo } from 'node:os';
import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { getSchedule, pause, resume, setSchedule } from '../ops/index.js';
import { parseDay } from '../core/week.js';
import type { Actor, SchedulePatch, ScheduleView } from '../ops/types.js';
import { weekMeals } from '../ops/describe.js';
import { BILKOVINA, RECIPE_TYP, type Bilkovina, type Day, type PlannedMeal, type RecipeTyp } from '../types.js';
import { parseIntOption } from './plan.js';

export function cliActor(): Actor {
  return { kind: 'cli', id: userInfo().username };
}

function day(s: string): Day {
  const d = parseDay(s);
  if (d === null) throw new Error(`Unknown day "${s}"`);
  return d;
}

export function parseSend(value: string): { sendDay: Day; sendHour: number; sendMinute: number } {
  const parts = value.trim().split(/\s+/);
  const m = parts.length === 2 ? /^(\d{1,2})(?::(\d{2}))?$/.exec(parts[1]!) : null;
  if (!m) throw new Error(`Invalid --send value "${value}" (expected "<day> <HH[:MM]>")`);
  const sendDay = day(parts[0]!);
  const sendHour = Number(m[1]);
  if (sendHour > 23) throw new Error(`Invalid hour "${m[1]}"`);
  const sendMinute = m[2] === undefined ? 0 : Number(m[2]);
  if (sendMinute > 59) throw new Error(`Invalid minute "${m[2]}"`);
  return { sendDay, sendHour, sendMinute };
}

/** "3" or "3 18:00": days before the first meal and the time of the email. */
export function parseSendBefore(value: string): Pick<SchedulePatch, 'sendDaysBefore' | 'sendHour' | 'sendMinute'> {
  const m = /^([1-7])(?:\s+([01]?\d|2[0-3])(?::([0-5]\d))?)?$/.exec(value.trim());
  if (!m) throw new Error(`Invalid --send-before value "${value}" (expected "<days 1-7> [HH[:MM]]")`);
  return {
    sendDaysBefore: Number(m[1]),
    ...(m[2] === undefined ? {} : { sendHour: Number(m[2]), sendMinute: Number(m[3] ?? 0) }),
  };
}

function category(s: string): RecipeTyp {
  const typ = RECIPE_TYP.find((t) => t === s);
  if (typ === undefined) throw new Error(`Unknown category "${s}" (one of ${RECIPE_TYP.join(', ')})`);
  return typ;
}

function protein(s: string): Bilkovina {
  const b = BILKOVINA.find((x) => x === s);
  if (b === undefined) throw new Error(`Unknown protein "${s}" (one of ${BILKOVINA.join(', ')})`);
  return b;
}

function parseMeals(value: string): PlannedMeal[] {
  return splitList(value).flatMap((entry) => {
    const m = /^(\S+)\s+([^\s+]+(?:\+[^\s+]+)*)$/.exec(entry);
    if (!m) throw new Error(`Invalid --meals entry "${entry}" (expected "<day> <category>[+<category>]")`);
    const mealDay = day(m[1]!);
    return m[2]!.split('+').map((c) => ({ day: mealDay, category: category(c) }));
  });
}

function printView(v: ScheduleView): void {
  console.log(`summary: ${v.summary}`);
  console.log(`nextSendAt: ${v.nextSendAt ?? '-'}`);
  console.log(`cookDays: ${v.cookDays.join(', ')}`);
  console.log(`meals: ${weekMeals(v)}`);
  console.log(`sendDaysBefore: ${v.sendDaysBefore ?? '-'}`);
  console.log(`mealsPerEmail: ${v.mealsPerEmail ?? '-'}`);
  console.log(`cooldownDays: ${v.cooldownDays}`);
  console.log(`recipients: ${v.recipients.join(', ')}`);
  console.log(`pausedUntil: ${v.pausedUntil ?? '-'}`);
  console.log(`excludedBilkovina: ${v.excludedBilkovina.join(', ') || '-'}`);
  console.log(`novinky: ${v.novinky}`);
  console.log(`novinkyDays: ${v.novinkyDays.join(', ')}`);
  console.log(`weekdayMaxMinutes: ${v.weekdayMaxMinutes ?? '-'}`);
  console.log(`householdNote: ${v.householdNote || '-'}`);
  console.log(`nextMeals: ${v.nextMeals.join(', ') || '-'}`);
}

interface SetOptions {
  send?: string;
  sendBefore?: string;
  mealsPerEmail?: string;
  cook?: string;
  meals?: string;
  novinkyDays?: string;
  weekdayMax?: string;
  note?: string;
  cooldown?: string;
  recipients?: string;
  excludeProteins?: string;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function registerSchedule(program: Command): void {
  const schedule = program.command('schedule').description('Show or change the sending schedule');

  schedule
    .command('show')
    .description('Show the current schedule')
    .action(async () => {
      printView(await getSchedule(createDeps()));
    });

  schedule
    .command('set')
    .description('Change the schedule')
    .option('--send <when>', 'send day and hour, e.g. "út 18" or "tue 18:00"')
    .option('--send-before <days>', 'send the email this many days (1-7) before the first meal, e.g. "3" or "3 18:00"')
    .option('--meals-per-email <count>', 'plan only this many meals per email (1-28), or "week" for the whole week')
    .option('--cook <days>', 'comma-separated cooking days')
    .option('--meals <list>', 'whole week, e.g. "po polevka+hlavni-jidlo, čt hlavni-jidlo"')
    .option('--novinky-days <days>', 'comma-separated days for new recipes')
    .option('--weekday-max <minutes>', 'longest preparation from Monday to Friday (5-600), or "none"')
    .option('--note <text>', 'household note for the AI meal chooser, an empty string removes it')
    .option('--cooldown <n>', 'cooldown in days')
    .option('--recipients <emails>', 'comma-separated recipient emails')
    .option('--exclude-proteins <list>', 'main proteins never planned, e.g. "veprove, vejce"; replaces the whole list, "none" allows every protein')
    .action(async (opts: SetOptions) => {
      const patch: SchedulePatch = {};
      if (opts.send !== undefined) Object.assign(patch, parseSend(opts.send));
      if (opts.sendBefore !== undefined) Object.assign(patch, parseSendBefore(opts.sendBefore));
      if (opts.mealsPerEmail !== undefined) {
        patch.mealsPerEmail = opts.mealsPerEmail === 'week' ? null : parseIntOption(opts.mealsPerEmail, '--meals-per-email', 1, 28);
      }
      if (opts.cook !== undefined) patch.cookDays = splitList(opts.cook).map(day);
      if (opts.meals !== undefined) patch.meals = parseMeals(opts.meals);
      if (opts.novinkyDays !== undefined) patch.novinkyDays = splitList(opts.novinkyDays).map(day);
      if (opts.weekdayMax !== undefined) {
        patch.weekdayMaxMinutes = opts.weekdayMax === 'none' ? null : parseIntOption(opts.weekdayMax, '--weekday-max', 5, 600);
      }
      if (opts.note !== undefined) patch.householdNote = opts.note;
      if (opts.cooldown !== undefined) patch.cooldownDays = parseIntOption(opts.cooldown, '--cooldown', 0);
      if (opts.recipients !== undefined) patch.recipients = splitList(opts.recipients);
      if (opts.excludeProteins !== undefined) {
        patch.excludedBilkovina = opts.excludeProteins === 'none' ? [] : splitList(opts.excludeProteins).map(protein);
      }
      if (Object.keys(patch).length === 0) {
        throw new Error('At least one of --send, --send-before, --meals-per-email, --cook, --meals, --novinky-days, --weekday-max, --note, --cooldown, --recipients, --exclude-proteins is required');
      }
      const view = await setSchedule(createDeps(), { patch, actor: cliActor() });
      console.log(view.summary);
      if (view.thisWeekUnplanned) console.log('warning: this week has no plan and will not get one');
      for (const s of view.shortages ?? []) {
        console.log(`warning: ${s.recipes} usable ${s.category} recipes for ${s.meals} meals a week`);
      }
    });

  schedule
    .command('pause <weeks>')
    .description('Pause sending for the given number of weeks')
    .action(async (weeks: string) => {
      const view = await pause(createDeps(), { weeks: parseIntOption(weeks, 'weeks', 1), actor: cliActor() });
      console.log(view.summary);
      console.log(`pausedUntil: ${view.pausedUntil ?? '-'}`);
    });

  schedule
    .command('resume')
    .description('Resume sending')
    .action(async () => {
      const view = await resume(createDeps(), { actor: cliActor() });
      console.log(view.summary);
    });
}
