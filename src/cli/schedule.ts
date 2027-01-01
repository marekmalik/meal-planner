import { userInfo } from 'node:os';
import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { getSchedule, pause, resume, setSchedule } from '../ops/index.js';
import { parseDay } from '../core/week.js';
import type { Actor, SchedulePatch, ScheduleView } from '../ops/types.js';
import type { Day } from '../types.js';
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

function printView(v: ScheduleView): void {
  console.log(`summary: ${v.summary}`);
  console.log(`nextSendAt: ${v.nextSendAt ?? '-'}`);
  console.log(`cookDays: ${v.cookDays.join(', ')}`);
  console.log(`cooldownDays: ${v.cooldownDays}`);
  console.log(`recipients: ${v.recipients.join(', ')}`);
  console.log(`pausedUntil: ${v.pausedUntil ?? '-'}`);
  console.log(`allowedBilkovina: ${v.allowedBilkovina.join(', ')}`);
  console.log(`novinky: ${v.novinky}`);
  console.log(`nextMeals: ${v.nextMeals.join(', ') || '-'}`);
}

interface SetOptions {
  send?: string;
  cook?: string;
  cooldown?: string;
  recipients?: string;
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
    .option('--cook <days>', 'comma-separated cooking days')
    .option('--cooldown <n>', 'cooldown in days')
    .option('--recipients <emails>', 'comma-separated recipient emails')
    .action(async (opts: SetOptions) => {
      const patch: SchedulePatch = {};
      if (opts.send !== undefined) Object.assign(patch, parseSend(opts.send));
      if (opts.cook !== undefined) patch.cookDays = splitList(opts.cook).map(day);
      if (opts.cooldown !== undefined) patch.cooldownDays = parseIntOption(opts.cooldown, '--cooldown', 0);
      if (opts.recipients !== undefined) patch.recipients = splitList(opts.recipients);
      if (Object.keys(patch).length === 0) {
        throw new Error('At least one of --send, --cook, --cooldown, --recipients is required');
      }
      const view = await setSchedule(createDeps(), { patch, actor: cliActor() });
      console.log(view.summary);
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
